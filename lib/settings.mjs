import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/** 中心地址只接受纯HTTP(S)源，不把账号、路径或邀请密钥误存成服务器配置。 */
export function hubOrigin(value, allowEmpty = true) {
  if (allowEmpty && value === '') return '';
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw new Error('请填写有效的会议中心地址');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('会议中心地址格式不正确，例如 http://meeting.example.invalid:4319'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('会议中心只填写服务器地址和端口，请勿粘贴会议邀请链接或账号密码');
  return url.origin;
}

/** 本机单项中心设置，空值明确表示继续使用本机建房。 */
export class HubSettings {
  constructor(directory, initial = '') {
    this.file = join(directory, 'settings.json'); this.url = hubOrigin(initial);
    try { this.url = hubOrigin(JSON.parse(readFileSync(this.file, 'utf8')).hubURL); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('会议中心配置无法读取，请保留设置文件后检查'); }
  }

  /** 原子保存用户明确选择的中心，不影响已加入会议及其分支。 */
  save(value) {
    const url = hubOrigin(value); writeFileSync(`${this.file}.tmp`, JSON.stringify({ hubURL: url }), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file); this.url = url; return { hubURL: url };
  }
}
