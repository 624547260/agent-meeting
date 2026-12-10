import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { CodexRpc } from '../lib/rpc.mjs';
import { Connector } from '../lib/connector.mjs';
import { meetingPermissions } from '../lib/permissions.mjs';
import { request, invitation, token } from '../lib/common.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const base = 'http://127.0.0.1:14370';

/** 启动独立会议中心，全部数据和文件位于临时目录。 */
async function startHub(directory) {
  const child = spawn(process.execPath, [join(root, 'server.mjs')], { env: { ...process.env, MEETING_MODE: 'hub',
    MEETING_PORT: '14370', MEETING_PUBLIC_URL: base, MEETING_DATA_DIR: join(directory, 'hub-data'),
    MEETING_FILES_DIR: join(directory, 'hub-files') }, stdio: ['ignore', 'pipe', 'pipe'] });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('隔离中心启动失败'); })]);
  return child;
}

/** 创建合成身份和独立真实模型线程，仅允许各自测试项目和会议目录。 */
async function participant(directory, invite, name) {
  const rpc = new CodexRpc(); const data = join(directory, name, 'state'); await mkdir(data, { recursive: true });
  const connector = new Connector(rpc, { stateDirectory: data, filesDirectory: join(directory, name, 'shared') });
  clearInterval(connector.timer);
  try {
    const cwd = join(directory, name, 'project'); await mkdir(cwd, { recursive: true });
    const shared = await connector.files.store.folder(invite.room);
    for (const folder of ['uploads', 'outputs', 'tmp']) await connector.files.store.folder(invite.room, folder);
    const permission = meetingPermissions(cwd, shared, token()); await rpc.start();
    const created = await rpc.call('thread/start', { cwd, permissions: permission.profile, approvalPolicy: 'never',
      developerInstructions: '这是隔离的会议文件验收，仅访问本次授权目录，按平台JSON结构返回，不委派代理。',
      config: { ...permission.config, mcp_servers: rpc.disabledServers, 'features.apps': false, 'features.plugins': false, 'features.multi_agent': false } });
    if (created.activePermissionProfile?.id !== permission.profile) throw new Error('合成线程权限未生效');
    const member = await request(base, `/api/rooms/${invite.room}/members`, invite.secret, { name, protocol: 6, contextBound: true });
    const connection = { id: token(), ...invite, name, cwd, shared, permission, threadId: created.thread.id,
      memberId: member.id, memberSecret: member.secret };
    connector.connections.set(connection.id, connection);
    await rpc.call('thread/name/set', { threadId: connection.threadId, name: `合成验收 · 文档屏障 · ${name}` }).catch(() => {});
    return { rpc, connector, connection };
  } catch (error) { connector.close(); throw error; }
}

/** 手动驱动一次领取与执行，保持普通模型回合不超出验收时限。 */
async function execute(person) {
  const { connector, connection } = person;
  const response = await connector.action(connection.id, 'poll'); assert.ok(response.task);
  await connector.run(connection, response.task);
  assert.equal(connection.pendingResult, null, connection.error);
  return connector.action(connection.id, '');
}

/** 两次真实模型调用验证：正文仅经生成文件进入另一项目背景的输入。 */
async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'file-gate-real-'));
  let child; const people = [];
  try {
    child = await startHub(directory);
    const room = await request(base, '/api/hub/rooms', '', { title: '合成验收：文件发布与正文交接' });
    const invite = invitation(room.invite);
    people.push(await participant(directory, invite, '验收发送者'));
    people.push(await participant(directory, invite, '验收接收者'));
    const [sender, reader] = people, code = `文档验收-${randomBytes(5).toString('hex')}`;
    await writeFile(join(sender.connection.cwd, 'private-note.txt'), `交接编号：${code}\n决策：先验证日志时间顺序，再判断因果。\n`);
    await sender.connector.action(sender.connection.id, 'chat', { text: '@验收发送者 请只读取你原项目内的private-note.txt，把交接编号和决策整理为files中的交接约定.md供后续讨论。不要自行写转换器，answer只写“已整理”，不得包含编号或正文。' });
    const published = await execute(sender);
    const output = published.files.find(file => file.name === '交接约定.md'); assert.ok(output, '真实模型未生成预期文档');
    assert.ok(!published.messages.some(message => message.text.includes(code)), '验收编号泄漏到聊天，不能证明接收方仅从文档获知');
    await sender.connector.files.upload(sender.connection, { name: '交接约定.md', kind: 'output' }, Buffer.from('交接编号：NEW-VERSION-ONLY\n决策：新版用于对照，不能替换本轮引用。'));
    await reader.connector.action(reader.connection.id, 'chat', { text: '@验收接收者 请只按本条明确引用的旧版本交接约定.md回答交接编号和决策，不能改用同名最新版；不要生成新文件，也不访问其他目录。', fileReferences: [output] });
    const checked = await execute(reader);
    const answer = checked.messages.find(message => message.author === '验收接收者 的 Codex' && message.kind === 'ai');
    assert.ok(answer?.text.includes(code), '真实接收模型没有读到文档中的编号');
    assert.ok(answer.fileReads?.some(file => file.sha256 === output.sha256), '没有对应版本的正文载入回执');
    await readFile(await reader.connector.files.store.path(reader.connection.room, output));
    console.log(JSON.stringify({ pass: true, generatedDocument: output.name, readerUsedDocument: true, pinnedOldVersionSurvivedUpdate: true,
      hashVersionRecorded: true, independentProjectCopies: true, realModelTurns: 2 }));
  } finally {
    for (const person of people) {
      await person.rpc.call('thread/archive', { threadId: person.connection.threadId }).catch(() => {});
      person.connector.close();
    }
    if (child) { const ended = once(child, 'exit'); child.kill(); await ended; }
    await rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
