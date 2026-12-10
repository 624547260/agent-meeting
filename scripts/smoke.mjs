import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRpc } from '../lib/rpc.mjs';
import { Connector } from '../lib/connector.mjs';

/** 真实模型端到端实验；只创建合成对话和临时资料，不读取用户业务代码。 */
async function smoke() {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-meeting-smoke-'));
  await writeFile(join(cwd, 'meeting-note.txt'), '本地资料校验值：松果47。\n', 'utf8');
  const rpc = new CodexRpc(); const helper = new Connector(rpc);
  try {
    await rpc.start();
    const base = await rpc.call('thread/start', { cwd, sandbox: 'read-only', approvalPolicy: 'never',
      config: { mcp_servers: rpc.disabledServers, 'features.apps': false, 'features.plugins': false, 'features.multi_agent': false } });
    const seed = await helper.answer({ threadId: base.thread.id }, '这是一段会议软件的合成测试对话。请记住会议代号是青松29，仅回复“已记住”，不调用任何工具。');
    console.log(JSON.stringify({ stage: 'seed', confirmed: seed.includes('已记住') }));
    const created = await api('create', { title: '实验验收：上下文与本机资料', base: 'http://127.0.0.1:4319' });
    const member = await api('join', { invite: created.invite, name: '实验验证员', threadId: base.thread.id, cwd });
    const state = await api(`state?id=${member.id}`);
    await api('action', { id: member.id, action: 'ask', payload: { targetId: state.members[0].id,
      question: '请说出原对话里约定的会议代号，再读取当前工作目录的 meeting-note.txt，说出文件中的校验值。只回复这两个值，不访问其他文件。' } });
    console.log(JSON.stringify({ stage: 'fork-and-dispatch', distinctThread: member.threadId !== base.thread.id, localConnection: member.id }));
    await waitForAnswer(member.id);
  } finally { helper.close(); }
}

/** 本机接口封装，检查状态码，避免把失败响应误判为通过。 */
async function api(path, data) {
  const response = await fetch(`http://127.0.0.1:4319/api/local/${path}`, {
    method: data ? 'POST' : 'GET', headers: { 'X-Meeting-Local': '1', 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(65000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '实验请求失败');
  return result;
}

/** 等待本轮共享回答；仅报告合成测试值，不打印私有对话。 */
async function waitForAnswer(id) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const state = await api(`state?id=${id}`);
    const answer = state.messages.find(item => item.kind === 'ai');
    const failed = state.messages.find(item => item.text.startsWith('本轮未完成：'));
    if (failed) throw new Error(failed.text);
    if (answer) {
      const context = answer.text.includes('青松29'); const file = answer.text.includes('松果47');
      console.log(JSON.stringify({ stage: 'answer', inheritedContext: context, readLocalFile: file, answer: answer.text }));
      if (!context || !file) throw new Error('上下文或本机文件验证未通过');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1800));
  }
  throw new Error('实验等待回答超时');
}

smoke().catch(error => { console.error(error.message); process.exitCode = 1; });
