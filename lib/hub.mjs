import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { token, text } from './common.mjs';
import { mentions } from './mentions.mjs';
import { referenceIds, referenceChain } from './references.mjs';
import { Discussions } from './discussions.mjs';
import { latestDocuments, requiredDocuments, fileBarrierReason } from './file-context.mjs';
import { resolveFileReferences, fileReferenceKey } from './file-references.mjs';

/** 会议服务：只存共享发言，不接收原始私有对话或 Codex 凭据。 */
export class MeetingHub {
  constructor(directory) {
    this.file = join(directory, 'rooms.json'); this.rooms = {};
    this.discussions = new Discussions(this);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try { this.rooms = JSON.parse(readFileSync(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('会议记录无法读取，请保留文件后检查'); }
    for (const room of Object.values(this.rooms)) this.recover(room);
  }

  /** 重启后不重放已派发任务，避免重复模型调用和重复消耗。 */
  recover(room) {
    room.files ||= [];
    this.discussions.recover(room);
    for (const task of room.tasks || []) {
      if (!['pending', 'running'].includes(task.status)) continue;
      task.status = 'failed';
      this.message(room, 'system', '会议助手', '服务已重启，未完成的提问已取消，请重新点名。');
    }
  }

  /** 原子保存共享记录并限制文件权限。 */
  save() {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.rooms), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** 新建会议；标题由本机用户提供。 */
  create(title, options = {}) {
    if (Object.keys(this.rooms).length >= 100) throw new Error('实验版最多保存 100 场会议');
    const room = { id: token(), key: token(), title: text(title, '会议主题', 120),
      createdAt: Date.now(), members: [], messages: [], tasks: [], files: [] };
    if (options?.managed === true) room.ownerClaim = token();
    this.rooms[room.id] = room;
    this.message(room, 'system', '会议助手', '会议已创建。成员选择本机对话加入后，可以点名 Codex 回答。');
    this.save(); return { id: room.id, key: room.key, title: room.title, ...(room.ownerClaim ? { ownerClaim: room.ownerClaim } : {}) };
  }

  /** 校验房间访问密钥，错误时不泄露房间是否存在。 */
  authorize(id, secret) {
    const room = this.rooms[id];
    if (!room || room.deleting || !secret || room.key !== secret)
      throw Object.assign(new Error('邀请链接无效、会议不存在或已解散'), { code: 'ROOM_GONE' });
    return room;
  }

  /** 返回可共享状态，不返回连接器私有密钥和本地对话标识。 */
  snapshot(room) {
    return { id: room.id, title: room.title, createdAt: room.createdAt, protocol: 3, discussion: this.discussionSnapshot(room),
      ownerMemberId: room.ownerMemberId || null,
      members: room.members.filter(member => !member.revokedAt).map(member => ({ id: member.id, name: member.name,
        online: Date.now() - member.seenAt < 12000, protocol: member.protocol || 1,
        busy: room.tasks.some(task => task.memberId === member.id && ['pending', 'running'].includes(task.status)) })),
      messages: room.messages, files: room.files || [] };
  }

  /** 只公开正在执行的文件阶段，保留模型预算与讨论原状态。 */
  discussionSnapshot(room) {
    if (!room.discussion) return null;
    const fileProgress = room.tasks.filter(task => task.status === 'running' && task.discussion?.id === room.discussion.id && task.fileProgress)
      .map(task => ({ memberId: task.memberId, ...task.fileProgress }));
    return { ...room.discussion, fileProgress };
  }

  /** 连接器心跳同时报告文件阶段，不因慢文件处理误判成员离线。 */
  heartbeat(room, member, body = {}) {
    const task = room.tasks.find(item => item.id === body.taskId && item.memberId === member.id && item.status === 'running');
    const progress = body.fileProgress;
    if (task && progress && ['reading', 'publishing', 'answering'].includes(progress.phase)) {
      task.fileProgress = progress.phase === 'answering' ? null : { phase: progress.phase,
        detail: typeof progress.detail === 'string' ? progress.detail.slice(0, 300) : '', updatedAt: Date.now() };
      this.save();
    }
    return { ok: true, files: room.files || [], cancelTaskIds: this.cancelledFor(room, member) };
  }

  /** 登记连接器，姓名不能重复，防止点名时混淆身份。 */
  register(room, name, protocol = 1, contextBound = undefined) {
    this.humanCapacity(room);
    name = text(name, '参会姓名', 40);
    if (/[@\r\n\t]/.test(name)) throw new Error('参会姓名不能包含@、换行或制表符');
    const previous = room.members.find(member => member.name === name && !member.revokedAt);
    if (previous && Date.now() - previous.seenAt < 12000) throw new Error('已有同名成员，请换一个参会姓名');
    if (previous && previous.id === room.ownerMemberId) throw new Error('请恢复已有创建者连接，不能仅凭同名新分支替换创建者');
    if (previous) this.removeMember(room, previous, previous.id);
    if (room.members.filter(member => !member.revokedAt).length >= 12) throw new Error('实验版每场会议最多 12 位成员');
    const member = { id: token(), secret: token(), name, seenAt: Date.now(), protocol: [2, 3, 4, 5, 6].includes(protocol) ? protocol : 1 };
    if (contextBound !== undefined) member.contextBound = contextBound === true;
    room.members.push(member); this.message(room, 'system', '会议助手', `${name} 的 Codex 已加入会议。`);
    this.save(); return { id: member.id, secret: member.secret };
  }

  /** 校验成员私有凭据，刷新心跳；它与邀请密钥彼此独立。 */
  worker(room, id, secret, protocol) {
    const member = room.members.find(item => item.id === id && item.secret === secret);
    if (!member) throw new Error('连接器身份验证失败');
    if (member.revokedAt) throw Object.assign(new Error('连接器身份验证失败：该参会身份已退出或被移除，请重新携带上下文入会'), { code: 'MEMBER_REMOVED' });
    member.seenAt = Date.now();
    if ([2, 3, 4, 5, 6].includes(protocol)) member.protocol = Math.max(member.protocol || 1, protocol);
    return member;
  }

  /** 只允许本人退出或新会议创建者移除；保留墓碑以拒绝旧凭据复活。 */
  removeMember(room, actor, targetId) {
    if (!room?.members?.includes(actor) || actor.revokedAt) throw new Error('参会身份已失效');
    if (typeof targetId !== 'string' || !targetId) throw new Error('请选择要退出或移除的成员');
    if (actor.id !== targetId && room.ownerMemberId !== actor.id) throw new Error('仅本人或会议创建者有权限移除');
    const target = room.members.find(item => item.id === targetId && !item.revokedAt);
    if (!target) throw new Error('成员已退出或不存在');
    if (this.discussions.active(room) && room.discussion.participantIds.includes(targetId))
      this.discussions.stop(room, `${target.name}退出或被移除`);
    target.revokedAt = Date.now(); target.seenAt = 0;
    for (const task of room.tasks) {
      if (task.memberId !== targetId || !['pending', 'running'].includes(task.status)) continue;
      task.status = 'cancelled'; task.cancelRequestedAt = Date.now();
    }
    room.webSessions = (room.webSessions || []).filter(item => item.memberId !== targetId);
    room.bindings = (room.bindings || []).filter(item => item.memberId !== targetId);
    if (room.ownerMemberId === targetId) room.ownerMemberId = null;
    if (room.messages.length < 1000) this.message(room, 'system', '会议助手', `${target.name}${actor.id === targetId ? '已退出会议' : '已被会议创建者移除'}`, [], true);
    this.save(); return { ok: true };
  }

  /** 网页人类身份与Codex连接器分开登记，允许本人使用同名参会昵称。 */
  registerGuest(room, value) {
    const name = text(value, '参会昵称', 40);
    if (/[@\r\n\t]/.test(name)) throw new Error('昵称不能包含@、换行或制表符');
    room.guests ||= [];
    if (room.guests.length >= 100) throw new Error('本场网页参会身份已达上限，请使用已有浏览器身份');
    const guest = { id: token(), secret: token(), name, seenAt: Date.now() };
    room.guests.push(guest); this.save(); return { id: guest.id, secret: guest.secret, name };
  }

  /** 网页凭据只能用于人类操作，不能通过连接器worker验证领取模型任务。 */
  guest(room, id, secret) {
    const guest = (room.guests || []).find(item => item.id === id && item.secret === secret);
    if (!guest) throw new Error('网页参会身份验证失败，请重新设置昵称后重试');
    guest.seenAt = Date.now(); return guest;
  }

  /** 添加有限大小的共享消息；正文只作为文本展示。 */
  message(room, kind, author, content, refs = [], reserved = false) {
    if (!reserved) this.humanCapacity(room);
    if (room.messages.length >= 1000) throw new Error('实验版已达到 1000 条发言上限，请新建会议');
    const selected = referenceIds(room.messages, refs, 50);
    const message = { id: token(), kind, author, text: content.slice(0, 30000), createdAt: Date.now(), referenceIds: selected };
    room.messages.push(message); return message;
  }

  /** 人类发言；通过已登记成员归属姓名。 */
  speak(room, member, content) {
    this.humanCapacity(room);
    const result = this.message(room, 'human', member.name, text(content, '发言内容', 8000));
    this.save(); return result;
  }

  /** 单一聊天入口：校验全部点名后原子派发，没有点名只保存发言。 */
  chat(room, requester, content, refs = [], files = []) {
    this.humanCapacity(room);
    content = text(content, '发言内容', 8000);
    const targets = mentions(content, room.members.filter(member => !member.revokedAt));
    const selected = referenceIds(room.messages, refs);
    const selectedFiles = resolveFileReferences(room.files || [], files);
    if (this.discussions.active(room) && targets.some(id => room.discussion.participantIds.includes(id)))
      throw new Error('被点名成员正在自动讨论，请先停止或等待结束；普通发言仍可发送');
    targets.forEach(id => this.available(room, id));
    if (room.files.length && targets.some(id => room.members.find(item => item.id === id)?.protocol < 2))
      throw new Error('有被点名成员仍在使用旧连接器，请先升级以读取会议文件');
    if (selected.length && targets.some(id => room.members.find(item => item.id === id)?.protocol < 3))
      throw new Error('带引用的提问需要被点名成员升级到0.3版');
    const inherited = this.taskFileReferences(room, { referenceIds: selected, directFileReferences: selectedFiles },
      [...room.messages, { fileReferences: selectedFiles }]);
    if (inherited.length && targets.some(id => room.members.find(item => item.id === id)?.protocol < 6))
      throw new Error('引用文件需要被点名成员升级到0.11.0连接器');
    if (room.messages.length >= 1000) throw new Error('发言已达上限，请新建会议');
    const context = room.messages.slice(-30).map(item => ({ author: item.author, kind: item.kind, text: item.text }));
    const message = this.message(room, 'human', requester.name, content, selected);
    message.fileReferences = selectedFiles;
    for (const memberId of targets) room.tasks.push({ id: token(), memberId, question: content,
      status: 'pending', createdAt: Date.now(), context, files: [...(room.files || [])], referenceIds: selected,
      directFileReferences: selectedFiles, contextUntilId: message.id });
    this.save(); return { message, called: targets.length };
  }

  /** 为已授权自动讨论保留回答和停止提示容量，普通发言不能挤占。 */
  humanCapacity(room) {
    const reserved = this.discussions.active(room) ? room.discussion.maxTurns - room.discussion.completed + 1 : 0;
    if (room.messages.length >= 1000 - reserved)
      throw new Error('记录空间已为自动讨论回答预留或达到上限，请等讨论结束或新建会议');
  }

  /** 点名之前检查在线及忙碌状态，避免多人点名只成功一部分。 */
  available(room, id) {
    const member = room.members.find(item => item.id === id && !item.revokedAt);
    if (!member || Date.now() - member.seenAt >= 12000) throw new Error(`${member?.name || '该成员'}已离线，请先启动连接器`);
    if (room.tasks.some(task => task.memberId === id && ['pending', 'running'].includes(task.status)))
      throw new Error(`${member.name} 的 Codex 正在回答，请等本轮结束`);
    return member;
  }

  /** 点名任务最多排一条；离线成员不创建任务。 */
  ask(room, requester, memberId, question) {
    this.humanCapacity(room);
    if (this.discussions.active(room) && room.discussion.participantIds.includes(memberId))
      throw new Error('该成员正在自动讨论，请先停止或等待结束');
    const member = room.members.find(item => item.id === memberId);
    if (!member || Date.now() - member.seenAt >= 12000) throw new Error('该成员已离线，请先启动它的连接器');
    if (room.tasks.some(task => task.memberId === memberId && ['pending', 'running'].includes(task.status)))
      throw new Error('这个 Codex 正在回答，请等本轮结束');
    question = text(question, '问题', 8000);
    const task = { id: token(), memberId, question, status: 'pending', createdAt: Date.now(),
      context: room.messages.slice(-30).map(item => ({ author: item.author, kind: item.kind, text: item.text })).slice() };
    room.tasks.push(task);
    this.message(room, 'human', requester.name, `@${member.name} 的 Codex\n${question}`);
    this.save(); return { id: task.id };
  }

  /** 连接器取走任务后立即标记，网络重试不会重复分发。 */
  next(room, member) {
    this.expire(room);
    const task = room.tasks.find(item => item.memberId === member.id && item.status === 'pending');
    if (!task) return { task: null, files: room.files || [], cancelTaskIds: this.cancelledFor(room, member) };
    task.files ||= [...(room.files || [])];
    task.fileReferences = this.taskFileReferences(room, task);
    if (task.fileReferences.length && member.protocol < 6) throw new Error('本轮引用了特定文件版本，请升级到0.11.0连接器');
    if (latestDocuments(task.files).length) {
      if (member.protocol < 5) throw new Error('本轮需要读取共享文档，请将连接器升级到0.10.0后继续');
      task.filePolicy = 'full-text-v1';
    }
    task.status = 'running'; task.startedAt = Date.now(); this.save();
    return { task: { id: task.id, question: task.question, context: task.context, title: room.title,
      files: task.files || room.files || [], memberName: member.name, history: this.taskHistory(room, task),
      referenceIds: task.referenceIds || [], discussion: task.discussion || null, filePolicy: task.filePolicy || null,
      fileReferences: task.fileReferences, directFileReferences: task.directFileReferences || [] },
      files: room.files || [], cancelTaskIds: this.cancelledFor(room, member) };
  }

  /** 按创建任务时的时间线锚点返回完整共享历史，不跨会议读取。 */
  taskHistory(room, task) {
    const index = room.messages.findIndex(item => item.id === task.contextUntilId);
    return room.messages.slice(0, index < 0 ? room.messages.length : index + 1);
  }

  /** 直接文件引用、消息引用链及近期上下文均保留对应版本，重复关系只读一次。 */
  taskFileReferences(room, task, history = this.taskHistory(room, task)) {
    const context = [...referenceChain(history, task.referenceIds || []), ...history.slice(-30)];
    const values = [...(task.directFileReferences || []), ...context.flatMap(message => message.fileReferences || [])];
    const unique = new Map(values.map(file => [fileReferenceKey(file), file]));
    return resolveFileReferences(room.files || [], [...unique.values()], 1000);
  }

  /** 只把属于当前成员的取消请求返回给其连接器。 */
  cancelledFor(room, member) {
    return room.tasks.filter(item => item.memberId === member.id && item.status === 'cancelled').map(item => item.id);
  }

  /** 普通点名十分钟过期，自动讨论按自身硬截止清理，避免提前结束。 */
  expire(room) {
    this.discussions.expire(room);
    for (const task of room.tasks) {
      if (!['pending', 'running'].includes(task.status) || Date.now() - task.createdAt < 600000) continue;
      if (task.discussion && Number.isFinite(task.discussion.deadlineAt) && Date.now() < task.discussion.deadlineAt) continue;
      task.status = 'failed';
      this.message(room, 'system', '会议助手', '一次点名已超时取消，可以重新提问。');
      this.save();
    }
  }

  /** 幂等写入结果，重复回传不会产生第二条发言。 */
  complete(room, member, body) {
    this.discussions.expire(room);
    const task = room.tasks.find(item => item.id === body.taskId && item.memberId === member.id);
    if (!task) throw new Error('提问记录不存在');
    if (task.status === 'cancelled') return { ok: true, cancelled: true };
    if (task.resultRecorded || task.status === 'completed') { this.save(); return { ok: true }; }
    if (member.revokedAt) throw new Error('该参会身份已退出或被移除');
    const blocked = fileBarrierReason(room, task, body);
    if (!blocked && this.discussions.skip(room, task, body)) { this.save(); return { ok: true, skipped: true }; }
    const content = text(body.error || body.text || blocked, '回答', 30000);
    const refs = this.answerReferences(room, task, body.referenceIds);
    const message = this.message(room, body.error ? 'system' : 'ai', `${member.name} 的 Codex`, content, refs, !!task.discussion);
    task.status = body.error || blocked ? 'failed' : 'completed'; task.context = []; task.resultRecorded = true;
    message.fileReads = this.readReceipts(task, body.fileReads);
    message.fileReferences = task.directFileReferences || [];
    if (task.discussion) message.discussionId = task.discussion.id;
    if (task.discussion) message.discussionPhase = task.discussion.phase;
    if (blocked) {
      if (task.discussion) this.discussions.stop(room, blocked, 'blocked_files');
      else this.message(room, 'system', '会议文件', blocked);
    } else this.discussions.complete(room, task, message, body.discussion, !!body.error);
    this.save(); return { ok: true };
  }

  /** 回执仅保留任务快照中真实文档的已载入版本，不接受任意文件声明。 */
  readReceipts(task, values) {
    if (!Array.isArray(values)) return [];
    return requiredDocuments(task.files || [], task.fileReferences || []).flatMap(file => {
      const read = values.find(item => item?.id === file.id && item.name === file.name && item.sha256 === file.sha256
        && Number.isInteger(item.characters) && item.characters > 0 && item.characters < 150000);
      return read ? [{ id: file.id, name: file.name, sha256: file.sha256, characters: read.characters }] : [];
    });
  }

  /** AI只能链接本轮实际可见消息，无效ID不伪造原文也不阻断回答补传。 */
  answerReferences(room, task, values) {
    const available = new Set(this.taskHistory(room, task).map(item => item.id));
    const proposed = Array.isArray(values) ? values.slice(0, 20) : [];
    const actual = proposed.filter(id => typeof id === 'string' && available.has(id));
    return [...new Set([...(task.referenceIds || []), ...actual])];
  }
}
