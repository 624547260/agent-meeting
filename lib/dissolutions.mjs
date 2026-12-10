import { readdir, lstat, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { drainRoom } from './meeting-files.mjs';

/** 创建者解散中心会议，失败保持封禁并允许后台继续完成删除。 */
export class Dissolutions {
  constructor(hub, store, options = {}) {
    if (!hub?.rooms || !hub.file || typeof store?.removeRoom !== 'function') throw new Error('会议清理服务不可用');
    if (options.backupDirectory && (typeof options.backupDirectory !== 'string' || !isAbsolute(options.backupDirectory))) throw new Error('应用备份目录无效');
    this.backupDirectory = options.backupDirectory || null;
    this.hub = hub; this.store = store; this.jobs = new Map(); this.queue = Promise.resolve();
  }

  /** 先保存停用状态，再等待上传收敛；只接受该会议真实创建者身份。 */
  async start(room, actor) {
    if (!room?.members?.includes(actor) || actor.revokedAt || room.ownerMemberId !== actor.id)
      throw new Error('只有会议创建者有权限解散会议');
    if (this.hub.rooms[room.id] !== room) throw new Error('会议不存在或已解散');
    room.deleting = true;
    this.hub.discussions.stop(room, '创建者解散会议');
    for (const task of room.tasks || []) {
      if (!['pending', 'running'].includes(task.status)) continue;
      task.status = 'cancelled'; task.cancelRequestedAt = Date.now();
    }
    this.hub.save(); return this.run(room);
  }

  /** 同一会议的多次恢复共用删除任务，不重放模型调用。 */
  run(room) {
    if (!room?.id || !room.deleting) return Promise.reject(new Error('会议未进入解散流程'));
    if (this.jobs.has(room.id)) return this.jobs.get(room.id);
    const job = this.queue.catch(() => {}).then(() => this.purge(room)).finally(() => this.jobs.delete(room.id));
    this.queue = job.catch(() => {});
    this.jobs.set(room.id, job); return job;
  }

  /** 已写盘的删除意图在重启和周期检查中恢复，单场失败不阻断其他场。 */
  async resume() {
    const rooms = Object.values(this.hub.rooms).filter(room => room.deleting);
    return Promise.allSettled(rooms.map(room => this.run(room)));
  }

  /** 文件及应用备份均清理成功后才移除主记录；保存失败仍保留封禁对象。 */
  async purge(room) {
    try {
      await drainRoom(room); await this.store.removeRoom(room.id);
      await this.cleanBackups(room.id);
      delete this.hub.rooms[room.id];
      try { this.hub.save(); } catch (error) { this.hub.rooms[room.id] = room; throw error; }
      return { ok: true };
    } catch {
      throw new Error('会议已停用，但服务器数据清理未完成，将自动重试');
    }
  }

  /** 只清理本应用约定的部署备份，不扫描或删除其他用户文件。 */
  async cleanBackups(id) {
    if (!/^[\w-]{1,100}$/.test(id || '')) throw new Error('会议标识无效');
    const directory = dirname(this.hub.file);
    const names = (await readdir(directory)).filter(name => /^rooms-(?:before|backup)[\w.-]*\.json(?:\.tmp)?$/.test(name) || name === 'rooms.json.bak');
    for (const name of names) await this.cleanBackup(join(directory, name), id);
    if (this.backupDirectory) await this.cleanArchives(id);
  }

  /** 只处理明确配置的本应用归档目录，不递归搜索系统或其他项目备份。 */
  async cleanArchives(id) {
    const root = await lstat(this.backupDirectory).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!root) return;
    if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('应用归档不能是符号链接或文件');
    for (const name of await readdir(this.backupDirectory)) {
      if (!/^before-[\w.-]+$/.test(name)) continue;
      const directory = join(this.backupDirectory, name), info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('应用归档子目录无效');
      const path = join(directory, 'rooms.json');
      const file = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (file) await this.cleanBackup(path, id);
    }
  }

  /** 原子重写已知备份，仅移除指定会议，保留其他会议的恢复资料。 */
  async cleanBackup(path, id) {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('会议备份不能是符号链接或目录');
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (!data || typeof data !== 'object') throw new Error('会议备份格式异常');
    const updated = Array.isArray(data) ? data.filter(room => room?.id !== id) : { ...data };
    if (!Array.isArray(updated)) delete updated[id];
    await writeFile(`${path}.tmp`, JSON.stringify(updated), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
}
