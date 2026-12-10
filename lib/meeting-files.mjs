import { request, token } from './common.mjs';
import { FileStore, MAX_FILE, digest } from './files.mjs';
import { buildArtifact, extractText } from './artifacts.mjs';
import { writeFile, lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requiredDocuments, fileReference } from './file-context.mjs';

const roomQueues = new WeakMap();

/** 解散等待本场已受理上传完成，失败的上传也必须退出队列后再删目录。 */
export async function drainRoom(room) {
  if (!room || typeof room !== 'object') throw new Error('会议不可用');
  await (roomQueues.get(room) || Promise.resolve()).catch(() => {});
}

/** 服务端文件发布，文件元信息和共享记录只包含明确上传或输出的文件。 */
export async function publish(hub, store, room, member, data) {
  const previous = roomQueues.get(room) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => publishOne(hub, store, room, member, data));
  roomQueues.set(room, next.catch(() => {}));
  return next;
}

/** 按房间串行检查容量和提交元数据，避免并发上传突破上限。 */
async function publishOne(hub, store, room, member, data) {
  if (member?.revokedAt || room.deleting) throw Object.assign(new Error('参会身份已退出、移除或会议已解散'), { code: 'MEMBER_REMOVED' });
  if (typeof data.base64 !== 'string' || data.base64.length > Math.ceil(MAX_FILE / 3) * 4 + 4)
    throw new Error('附件缺少内容或超过20 MB');
  const bytes = Buffer.from(data.base64, 'base64');
  const prior = publicationRetry(room, member, data);
  if (prior) return prior;
  const versions = (room.files || []).filter(file => file.name === data.name && file.author === member.name);
  const latest = versions.at(-1);
  const known = !data.publicationId && latest?.sha256 === data.sha256 ? latest : null;
  if (known) return known;
  if (room.files.length >= 1000) throw new Error('单场会议最多1000个文件，请新建会议');
  if (room.messages.length >= 1000) throw new Error('会议发言已达上限，请新建会议');
  if ((room.files || []).reduce((size, file) => size + file.size, 0) + bytes.length > 200 * 1024 * 1024)
    throw new Error('本场会议文件总量已达200 MB，请新建会议');
  const saved = await store.put(room.id, data, bytes);
  if (member?.revokedAt || room.deleting) throw Object.assign(new Error('参会身份已退出、移除或会议已解散'), { code: 'MEMBER_REMOVED' });
  const existing = !data.publicationId && latest?.sha256 === saved.sha256 ? latest : null;
  if (existing) return existing;
  const meta = { ...saved, author: member.name, createdAt: Date.now(), revision: versions.length + 1,
    ...(data.publicationId ? { publicationId: data.publicationId } : {}) };
  hub.humanCapacity(room);
  hub.message(room, 'system', '会议文件', `${member.name}${meta.kind === 'output' ? '生成' : '上传'}了文件：${meta.name}`);
  room.files.push(meta);
  hub.save(); return meta;
}

/** 稳定发布编号区分断线重试与重新修订，旧请求重放不回退当前正文。 */
function publicationRetry(room, member, data) {
  if (data.publicationId === undefined) return null;
  if (typeof data.publicationId !== 'string' || !/^[\w-]{20,100}$/.test(data.publicationId)) throw new Error('文件发布编号无效');
  const prior = (room.files || []).find(file => file.author === member.name && file.publicationId === data.publicationId);
  if (prior && (prior.name !== data.name || prior.sha256 !== data.sha256)) throw new Error('文件发布编号对应的内容发生冲突');
  return prior || null;
}

/** 本机同步管理；只接收服务器列出的会议文件，内容通过哈希校验。 */
export class MeetingFiles {
  constructor(root, persist = async () => {}) {
    this.store = new FileStore(root); this.known = new Map(); this.published = new Set(); this.persist = persist;
  }

  /** 用房间密钥下载，拒绝重定向且限制响应长度。 */
  async download(connection, meta) {
    const response = await fetch(`${connection.base}/api/rooms/${connection.room}/files/${meta.id}`, {
      headers: { Authorization: `Bearer ${connection.secret}`, 'X-Meeting-Member': connection.memberId,
        'X-Meeting-Secret': connection.memberSecret, 'X-Meeting-Connector': 'codex-context-v1' }, redirect: 'error', signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw new Error('附件下载失败，请稍后重试');
    if (Number(response.headers.get('content-length')) > MAX_FILE) throw new Error('远端文件超过20 MB');
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_FILE) { await response.body.cancel().catch(() => {}); throw new Error('远端文件超过20 MB'); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** 单文件同步失败向上报告，不将不完整文件交给模型。 */
  async sync(connection, files = []) {
    if (!Array.isArray(files) || files.length > 1000) throw new Error('会议文件列表异常');
    for (const meta of files) {
      const key = `${connection.room}/${meta.id}/${meta.name}`;
      if (this.known.has(key)) continue;
      await this.syncOne(connection, meta); this.known.set(key, true); this.published.add(key);
    }
  }

  /** 先使用正确本机副本，缺失才从服务端拉取；文档提取结果单独放在会议tmp内。 */
  async syncOne(connection, meta) {
    const path = await this.ensureLocalFile(connection, meta);
    let extracted;
    try { extracted = await extractText(path); }
    catch (error) { extracted = `[无法提取这份文件的文字：${error.message}。原文件仍可下载，请勿假定已经读到正文。]`; }
    if (extracted) await writeFile(join(await this.store.folder(connection.room, 'tmp'), `${meta.id}.txt`), extracted, { mode: 0o600 });
  }

  /** 定位前只同步和校验所选文件，无需等待文档文字提取。 */
  async ensureLocalFile(connection, meta) {
    try { await this.store.read(connection.room, meta); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await this.store.put(connection.room, meta, await this.download(connection, meta));
    }
    return this.store.path(connection.room, meta);
  }

  /** 发布前先保存到当前会议目录，传输字段不含原项目路径。 */
  async upload(connection, input, bytes) {
    const saved = await this.store.put(connection.room, input, bytes);
    connection.pendingUploads ||= [];
    let pending = connection.pendingUploads.find(item => item.id === saved.id && item.name === saved.name);
    if (pending && input.sourceFile === true) pending.sourceFile = true;
    if (!pending) {
      pending = { ...saved, ...(input.sourceFile === true ? { sourceFile: true } : {}) };
      connection.pendingUploads.push(pending);
    }
    pending.publicationId ||= input.publicationId || token();
    await this.persist();
    try {
      const result = await request(connection.base, `/api/rooms/${connection.room}/files`, connection.secret, {
        ...saved, publicationId: pending.publicationId, base64: bytes.toString('base64'), memberId: connection.memberId,
        memberSecret: connection.memberSecret, protocol: 3,
      });
      connection.pendingUploads = connection.pendingUploads.filter(item => item.id !== saved.id || item.name !== saved.name);
      if (input.sourceFile === true) {
        connection.outputSourceVersions ||= {};
        connection.outputSourceVersions[saved.name] = saved.sha256;
      }
      this.published.add(`${connection.room}/${saved.id}/${saved.name}`); await this.persist(); return result;
    } catch (error) {
      const refused = error.status >= 400 && error.status < 500;
      if (refused) {
        connection.pendingUploads = connection.pendingUploads.filter(item => item.id !== saved.id || item.name !== saved.name);
        await this.persist();
      }
      const pending = new Error(`已保存到本机，${refused ? '服务器拒绝发布' : '等待网络恢复后发布'}：${saved.name}（${error.message}）`);
      pending.localSaved = true; pending.permanent = refused;
      if (error.code) pending.code = error.code; throw pending;
    }
  }

  /** 从本机待传清单补交产物或上传文件，保留失败项供下次重试。 */
  async flushUploads(connection) {
    for (const meta of [...(connection.pendingUploads || [])])
      await this.upload(connection, meta, await this.store.read(connection.room, meta));
  }

  /** 旧版升级首次运行前记录已有直接文件，避免历史草稿覆盖现行共享版本。 */
  async captureSourceBaseline(connection) {
    if (!connection.needsSourceBaseline) return;
    const folder = await this.store.folder(connection.room, 'outputs');
    const names = (await readdir(folder)).filter(name => !name.startsWith('.') && !/^[a-f0-9]{40}-/.test(name));
    if (names.length > 100) throw new Error('历史直接文件超过100项，请整理后继续');
    connection.outputSourceVersions ||= {};
    for (const name of names) {
      const path = join(folder, name), info = await lstat(path);
      if (info.isFile() && !info.isSymbolicLink() && info.size <= MAX_FILE)
        connection.outputSourceVersions[name] = digest(await readFile(path));
    }
    delete connection.needsSourceBaseline; await this.persist();
  }

  /** 将模型结构化回复转成真实文件，单个产物失败不丢失其他回答。 */
  async outputs(connection, raw, selective = false) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { text: raw }; }
    if (selective && (parsed?.discussion?.shouldReply !== true || typeof parsed.discussion.relevanceReason !== 'string' || !parsed.discussion.relevanceReason.trim()))
      return { text: '', files: [], discussion: { shouldReply: false, clarity: 0, reason: '', relevanceReason: '' } };
    if (typeof parsed.answer !== 'string' || !Array.isArray(parsed.files)) return { text: raw };
    const errors = []; const published = [];
    if (parsed.files.length > 8) errors.push('一次最多生成8个文件，其余文件请分轮请求。');
    for (const item of parsed.files.slice(0, 8)) {
      try {
        const built = await buildArtifact(item, await this.store.folder(connection.room, 'tmp'));
        published.push(await this.upload(connection, { name: built.name, kind: 'output' }, built.bytes));
      } catch (error) { if (!error.localSaved || error.permanent) errors.push(error.localSaved ? error.message : `文件未生成：${error.message}`); }
    }
    await this.publishDirectory(connection, published, errors);
    const waitingNote = connection.pendingUploads?.length ? `文件已保存在本机，等待网络恢复后发布：${connection.pendingUploads.map(file => file.name).join('、')}` : '';
    return { text: [parsed.answer, ...errors, waitingNote, ...published.map(item => `已生成文件：${item.name}`)].filter(Boolean).join('\n\n') || '已处理本轮请求。',
      referenceIds: Array.isArray(parsed.referenceIds) ? parsed.referenceIds : [], discussion: parsed.discussion || null,
      expectedFiles: [...published, ...(connection.pendingUploads || [])].map(fileReference), fileFailures: errors, waitingNote };
  }

  /** 仅发布模型明确放入outputs的普通文件，不递归扫描或同步原项目文件。 */
  async publishDirectory(connection, published, errors) {
    const directory = await this.store.folder(connection.room, 'outputs');
    const names = await readdir(directory);
    const candidates = names.filter(item => !item.startsWith('.') && !/^[a-f0-9]{40}-/.test(item));
    if (candidates.length > 100) { errors.push('直接产物超过100项，请整理或拆分后再继续讨论'); return; }
    connection.outputSourceVersions ||= {};
    for (const name of candidates) {
      const path = join(directory, name); const info = await lstat(path);
      if (info.isDirectory()) continue;
      if (!info.isFile() || info.isSymbolicLink()) { errors.push(`${name}不是可共享的普通文件`); continue; }
      if (info.size > MAX_FILE) { errors.push(`${name}超过20 MB限制，未发布`); continue; }
      try {
        const bytes = await readFile(path);
        const meta = await this.store.put(connection.room, { name, kind: 'output' }, bytes);
        if (connection.outputSourceVersions[name] === meta.sha256) continue;
        published.push(await this.upload(connection, { name, kind: 'output', sourceFile: true }, bytes));
      }
      catch (error) { if (!error.localSaved || error.permanent) errors.push(`${name}：${error.message}`); }
    }
  }

  /** 从已校验本机副本载入正文，失败或正文不完整就停止，不用文件名替代内容。 */
  async readContext(connection, files = [], references = []) {
    const documents = [], fileReads = []; let characters = 0;
    for (const meta of requiredDocuments(files, references)) {
      await this.store.read(connection.room, meta);
      const path = await this.store.path(connection.room, meta);
      let content;
      try { content = await extractText(path); }
      catch (error) { throw new Error(`文档“${meta.name}”文字读取失败：${error.message}`); }
      if (!content?.trim() || content.startsWith('[此PDF没有可提取文字'))
        throw new Error(`文档“${meta.name}”没有可读取正文，请提供文字版或识别后的文档`);
      characters += content.length;
      if (content.length >= 150000 || characters > 180000)
        throw new Error(`文档“${meta.name}”正文过长，请拆分文档后重试，未静默截断`);
      const reference = fileReference(meta);
      documents.push({ ...reference, author: meta.author || '', content,
        referenced: references.some(file => file?.id === meta.id && file.name === meta.name && file.sha256 === meta.sha256) });
      fileReads.push({ ...reference, characters: content.length });
    }
    return { documents, fileReads };
  }

  /** 提供模型可读取的附件清单，只列本轮授权共享的文件。 */
  async manifest(connection, files = []) {
    const result = [];
    for (const meta of files) {
      const path = await this.store.path(connection.room, meta);
      result.push({ name: meta.name, path, author: meta.author, kind: meta.kind,
        extractedText: ['.pdf', '.docx', '.md', '.txt', '.csv', '.json', '.log'].some(ext => meta.name.toLowerCase().endsWith(ext))
          ? join(await this.store.folder(connection.room, 'tmp'), `${meta.id}.txt`) : null });
    }
    return result;
  }
}
