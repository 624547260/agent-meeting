import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { windowsCodex } from './windows-codex.mjs';

/** 找到本机 Codex，兼容桌面版内置位置和命令行安装。 */
export function codexBinary() {
  if (process.platform === 'win32') return windowsCodex();
  const candidates = [process.env.CODEX_BIN,
    '/Applications/Codex.app/Contents/Resources/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    `${homedir()}/Applications/Codex.app/Contents/Resources/codex`,
    '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
  return candidates.find(value => value && existsSync(value)) || 'codex';
}

/** 管理本机 app-server 的 JSON-RPC 连接，不向会议服务器发送登录凭据。 */
export class CodexRpc extends EventEmitter {
  constructor(configArgs = []) {
    super(); this.pending = new Map(); this.sequence = 0; this.child = null;
    this.ready = null; this.stderr = ''; this.disabledServers = {};
    this.configArgs = configArgs;
  }

  /** 按需启动，多个同时到来的请求共享同一次初始化。 */
  async start() {
    if (!this.ready) this.ready = this.connect().catch(error => { this.ready = null; throw error; });
    return this.ready;
  }

  /** 初始化协议并识别需要在会议分叉中禁用的外部工具服务器。 */
  async connect() {
    this.child = spawn(codexBinary(), ['app-server', '--listen', 'stdio://', ...this.configArgs],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env }, windowsHide: true });
    const child = this.child;
    child.on('error', error => this.fail(new Error(`无法启动 Codex：${error.message}`)));
    child.on('exit', () => this.fail(new Error('Codex 连接已断开，请重试')));
    child.stdin.on('error', () => {});
    child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString()).slice(-3000); });
    createInterface({ input: child.stdout }).on('line', line => this.receive(line));
    await this.call('initialize', { clientInfo: {
      name: 'codex_meeting_experiment', title: 'Codex 会议实验', version: '0.11.0',
    }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized' });
    const result = await this.call('config/read', { includeLayers: false });
    for (const name of Object.keys(result.config?.mcp_servers || {}))
      this.disabledServers[name] = { enabled: false };
  }

  /** 发送协议数据；连接不可用时提供明确错误。 */
  send(message) {
    if (!this.child || this.child.killed || !this.child.stdin.writable)
      throw new Error('Codex 进程尚未就绪');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** 发送带编号和超时清理的请求。 */
  call(method, params = {}, timeout = 45000) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new Error(`Codex 请求超时：${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  /** 分发回复和通知，所有主动提权及外部交互请求一律拒绝。 */
  receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id !== undefined) return this.decline(message);
    if (message.id === undefined) { this.emit('notification', message); return; }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer); this.pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message || 'Codex 请求失败'));
    else waiter.resolve(message.result || {});
  }

  /** 按官方响应类型拒绝审批，未知工具调用返回失败。 */
  decline(message) {
    let result = { success: false, contentItems: [] };
    if (message.method.includes('requestApproval')) result = { decision: 'decline' };
    else if (message.method.includes('requestPermissions')) result = { permissions: {}, scope: 'turn' };
    else if (message.method.includes('requestUserInput')) result = { answers: {} };
    else if (message.method.includes('elicitation')) result = { action: 'decline' };
    this.send({ id: message.id, result });
  }

  /** 进程退出时清理所有等待者，禁止请求一直悬挂。 */
  fail(error) {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear(); this.ready = null;
    this.emit('disconnected', error);
  }

  /** 关闭由本连接器启动的进程，不触碰桌面版的运行进程。 */
  close() { this.child?.kill(); }
}
