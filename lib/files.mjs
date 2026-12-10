import { mkdir, lstat, realpath, open, rename, unlink, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, extname, join, resolve, relative, isAbsolute } from 'node:path';

export const MAX_FILE = 20 * 1024 * 1024;
export const TYPES = { '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json',
  '.csv': 'text/csv', '.log': 'text/plain', '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

/** 文件名不接受路径、隐藏文件或执行内容，限制长度以兼容 Mac 文件系统。 */
export function validName(value) {
  if (typeof value !== 'string' || !value || value.length > 100 || /[\\/\x00-\x1f<>:"|?*]/.test(value)
    || /[. ]$/.test(value) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
    || value.startsWith('.') || basename(value) !== value || !TYPES[extname(value).toLowerCase()])
    throw new Error('文件名无效或格式不支持，请使用文档、文本或图片文件');
  return value;
}

/** 使用内容哈希校验同步完整性。 */
export function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

/** SVG 只接受静态绘图，不允许引用本地文件、脚本或外部资源。 */
export function safeSvg(value) {
  if (typeof value !== 'string' || !/<svg[\s>]/i.test(value) ||
    /<!|<\s*(?:script|foreignObject|iframe|image|use|style|a)(?:\s|>)/i.test(value) ||
    /\b(?:href|on\w+)\s*=|url\s*\(|@import/i.test(value)) throw new Error('SVG 包含不支持的外部资源或活动内容');
  return value;
}

/** 校验常用二进制格式，避免文件扩展名伪装。 */
function validateBytes(name, bytes) {
  const extension = extname(name).toLowerCase();
  const header = bytes.subarray(0, 16);
  const valid = { '.png': header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    '.jpg': header[0] === 255 && header[1] === 216, '.jpeg': header[0] === 255 && header[1] === 216,
    '.pdf': header.toString().startsWith('%PDF-'), '.docx': header[0] === 80 && header[1] === 75,
    '.webp': header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP' };
  if (valid[extension] === false) throw new Error('附件内容与文件格式不一致');
  if (extension === '.svg') safeSvg(bytes.toString('utf8'));
}

/** 会议文件存储：所有路径由内部房间ID和文件元信息构造，不接受任意路径。 */
export class FileStore {
  constructor(root) { this.root = resolve(root); }

  /** 获取真实且不经过符号链接的会议子目录。 */
  async folder(roomId, kind = '') {
    if (!/^[\w-]{1,100}$/.test(roomId) || !['', 'uploads', 'outputs', 'tmp'].includes(kind))
      throw new Error('会议文件目录标识无效');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if ((await lstat(this.root)).isSymbolicLink()) throw new Error('会议根目录不能是符号链接');
    const room = join(this.root, roomId); await mkdir(room, { recursive: true, mode: 0o700 });
    if ((await lstat(room)).isSymbolicLink()) throw new Error('会议目录不能是符号链接');
    const target = kind ? join(room, kind) : room;
    await mkdir(target, { recursive: true, mode: 0o700 });
    if ((await lstat(target)).isSymbolicLink()) throw new Error('会议子目录不能是符号链接');
    const actual = await realpath(target); const base = await realpath(this.root);
    if (!insideDirectory(base, actual)) throw new Error('文件目录超出会议区域');
    return actual;
  }

  /** 只删除已授权会议ID对应的目录，不创建目录，也不跟随根或会议符号链接。 */
  async removeRoom(roomId) {
    if (typeof roomId !== 'string' || !/^[\w-]{1,100}$/.test(roomId)) throw new Error('会议文件目录标识无效');
    const root = await lstat(this.root).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!root) return;
    if (root.isSymbolicLink() || !root.isDirectory()) throw new Error('会议根目录不能是符号链接或文件');
    const path = join(this.root, roomId);
    const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!info) return;
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('会议目录不能是符号链接或文件');
    const actual = await realpath(path), base = await realpath(this.root);
    if (!insideDirectory(base, actual)) throw new Error('会议目录超出共享文件区域');
    await rm(path, { recursive: true, force: true });
  }

  /** 生成内部路径，文件ID不得携带路径分隔符。 */
  async path(roomId, meta) {
    validName(meta?.name);
    if (!/^[a-f0-9]{32,64}$/.test(meta?.id || '')) throw new Error('会议文件ID无效');
    return join(await this.folder(roomId, meta.kind === 'output' ? 'outputs' : 'uploads'), `${meta.id}-${meta.name}`);
  }

  /** 原子保存并校验文件，同步重试复用同一个内容ID。 */
  async put(roomId, input, bytes) {
    const name = validName(input?.name);
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('不能上传空文件');
    if (bytes.length > MAX_FILE) throw new Error('单个文件不能超过 20 MB');
    validateBytes(name, bytes); const sha256 = digest(bytes);
    if (input.sha256 && input.sha256 !== sha256) throw new Error('文件完整性校验失败');
    const meta = { id: sha256.slice(0, 40), name, sha256, size: bytes.length,
      mime: TYPES[extname(name).toLowerCase()], kind: input.kind === 'output' ? 'output' : 'upload' };
    const target = await this.path(roomId, meta);
    try { await this.read(roomId, meta); return meta; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(bytes); } finally { await file.close(); }
    try { await rename(temporary, target); } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
    return meta;
  }

  /** 不跟随符号链接读取，下载前再次检查大小与内容哈希。 */
  async read(roomId, meta) {
    const path = await this.path(roomId, meta); const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('会议文件不能是符号链接或目录');
    if (info.size > MAX_FILE) throw new Error('文件超过 20 MB 限制');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await file.readFile();
      if (meta.sha256 && digest(bytes) !== meta.sha256) throw new Error('本机文件校验失败，请重新同步');
      return bytes;
    } finally { await file.close(); }
  }
}

/** 使用当前系统路径规则校验真实子目录，兼容Windows盘符和反斜杠。 */
function insideDirectory(base, target) {
  if (!base || !target) return false;
  const path = relative(base, target);
  return !!path && path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(path);
}
