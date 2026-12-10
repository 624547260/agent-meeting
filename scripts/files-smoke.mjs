import { readFile, writeFile, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRpc } from '../lib/rpc.mjs';
import { Connector } from '../lib/connector.mjs';

/** 调用隔离的V2验收服务，不操作仍在运行的旧会议。 */
async function api(port, path, data) {
  const response = await fetch(`http://127.0.0.1:${port}/api/local/${path}`, {
    method: data ? 'POST' : 'GET', headers: { 'X-Meeting-Local': '1', 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(65000),
  });
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
}

/** 为第二位成员创建独立原始对话，避免拿同一背景冒充上下文隔离测试。 */
async function guestSource(project) {
  const rpc = new CodexRpc(); const helper = new Connector(rpc);
  try {
    await rpc.start();
    const source = await rpc.call('thread/start', { cwd: project, sandbox: 'read-only', approvalPolicy: 'never',
      config: { mcp_servers: rpc.disabledServers, 'features.apps': false, 'features.plugins': false } });
    await helper.answer({ threadId: source.thread.id }, '这是会议软件的合成背景测试。你的独有背景代号是白桦51。仅回复已记住，不调用工具。');
    return source.thread.id;
  } finally { helper.close(); }
}

/** 等待指定成员的最终回答，报告失败而非吞掉错误。 */
async function waitFor(port, id, author, after = 0) {
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const room = await api(port, `state?id=${id}`);
    const result = room.messages.find(item => item.author === author && item.kind === 'ai' && item.createdAt > after);
    const failure = room.messages.find(item => item.author === author && item.text.startsWith('本轮未完成：') && item.createdAt > after);
    if (failure) throw new Error(failure.text);
    if (result) return { room, answer: result.text };
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
  throw new Error('模型回答验收超时');
}

/** 验证不同原对话、同步上传、真实输出及双连接器下载。 */
async function run() {
  const data = JSON.parse(await readFile('.data/v2-smoke.json', 'utf8'));
  const guestProject = await mkdtemp(join(tmpdir(), 'meeting-v2-guest-project-'));
  const source = await guestSource(guestProject);
  const guest = await api(4322, 'join', { invite: data.room.invite, name: '验收乙', threadId: source, cwd: guestProject });
  const uploaded = await api(4321, 'upload', { id: data.member.id, name: '验收资料.md',
    base64: Buffer.from('# 会议资料\n\n公开文件编号：海棠73。\n结论：用日志时间线进行核验。').toString('base64') });
  await api(4321, 'action', { id: data.member.id, action: 'chat', payload: { text: '这是普通发言，不点名任何Codex。' } });
  await api(4321, 'action', { id: data.member.id, action: 'chat', payload: { text: '@验收乙 请只回答入会前你的原对话中独有的背景代号，再读取会议附件验收资料.md，回答公开文件编号。明确区分自己的背景和附件，不要使用其他成员的背景代号。' } });
  const checked = await waitFor(4322, guest.id, '验收乙 的 Codex');
  if (!checked.answer.includes('白桦51') || !checked.answer.includes('海棠73')) throw new Error(`独立背景或附件读取失败：${checked.answer}`);
  console.log(JSON.stringify({ stage: 'independent-context-and-upload', pass: true, answer: checked.answer }));
  const after = Date.now();
  await api(4322, 'action', { id: guest.id, action: 'chat', payload: { text: '@验收甲 请依据验收资料.md输出四个可下载文件：会议纪要.docx、会议纪要.pdf、会议纪要.md、流程图.png。纪要正文简短，含公开文件编号和结论；PNG用静态SVG描述“资料→核验→结论”的简洁流程图。用结构化files产物输出，不要自行写转换脚本。' } });
  const output = await waitFor(4321, data.member.id, '验收甲 的 Codex', after);
  const extensions = output.room.files.filter(file => file.kind === 'output').map(file => file.name.split('.').pop());
  if (!['docx', 'pdf', 'md', 'png'].every(ext => extensions.includes(ext))) throw new Error(`输出文件不完整：${output.answer}`);
  await new Promise(resolve => setTimeout(resolve, 2500));
  const sync = await readdir('/tmp/codex-meeting-v2-guest-files/' + output.room.id + '/outputs');
  if (sync.length < 4) throw new Error('第二连接器尚未收到全部输出');
  await writeFile('.data/v2-smoke.json', JSON.stringify({ ...data, guest, guestProject, uploaded }));
  console.log(JSON.stringify({ stage: 'documents-and-sync', files: extensions, guestCopies: sync.length, pass: true }));
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
