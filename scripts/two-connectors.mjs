import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 调用指定连接器的本机接口；两个连接器使用独立服务进程。 */
async function api(port, path, data) {
  const response = await fetch(`http://127.0.0.1:${port}/api/local/${path}`, {
    method: data ? 'POST' : 'GET', headers: { 'X-Meeting-Local': '1', 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(65000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '连接器请求失败');
  return result;
}

/** 从合成测试线程分出两个会议分身，通过局域网地址连接同一会议。 */
async function run() {
  const source = JSON.parse(await readFile(new URL('../.data/smoke-metadata.json', import.meta.url), 'utf8'));
  const status = await api(4319, 'status');
  const base = status.addresses[0] || 'http://127.0.0.1:4319';
  const room = await api(4319, 'create', { title: '双连接器试验会议', base });
  const cwd = await mkdtemp(join(tmpdir(), 'meeting-second-'));
  await writeFile(join(cwd, 'meeting-note.txt'), '第二位参会人的本机资料编号：银杏63。');
  const first = await api(4319, 'join', { invite: room.invite, name: '参会人甲', threadId: source.threadId, cwd: source.cwd });
  const second = await api(4320, 'join', { invite: room.invite, name: '参会人乙', threadId: source.threadId, cwd });
  await api(4319, 'action', { id: first.id, action: 'speak', payload: { text: '本轮共享约定：评审编号是海风82。' } });
  const shared = await api(4320, `state?id=${second.id}`);
  const target = shared.members.find(member => member.name === '参会人乙');
  await api(4319, 'action', { id: first.id, action: 'ask', payload: { targetId: target.id,
    question: '原对话里约定的会议代号是什么？这场会议共享发言里的评审编号是什么？再读取你当前目录的 meeting-note.txt，回复其中的资料编号。只回复三个值，不读其他文件。' } });
  await writeFile(new URL('../.data/two-connectors.json', import.meta.url), JSON.stringify({ first, second, invite: room.invite }));
  console.log(JSON.stringify({ stage: 'joined', members: shared.members.length, sharedSpeech: shared.messages.some(item => item.text.includes('海风82')) }));
  await wait(second.id);
}

/** 检查第二套连接器从自己的目录读取资料，并接收到第一位成员的共享发言。 */
async function wait(id) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const room = await api(4320, `state?id=${id}`);
    const answer = room.messages.find(item => item.kind === 'ai');
    const failure = room.messages.find(item => item.text.startsWith('本轮未完成：'));
    if (failure) throw new Error(failure.text);
    if (answer) {
      const pass = ['青松29', '海风82', '银杏63'].every(value => answer.text.includes(value));
      console.log(JSON.stringify({ stage: 'cross-connector-answer', pass, answer: answer.text }));
      if (!pass) throw new Error('跨连接器回答未包含全部校验值');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1800));
  }
  throw new Error('跨连接器回答超时');
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
