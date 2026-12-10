import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { MeetingFiles } from '../lib/meeting-files.mjs';
import { Connector } from '../lib/connector.mjs';
import { MeetingHub } from '../lib/hub.mjs';

/** 隔离文件与会议，不访问真实用户数据或调用模型。 */
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'meeting-file-gate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, files: new MeetingFiles(join(directory, 'shared')), connection: { room: 'synthetic' } };
}

test('文档正文和哈希版本直接载入输入，同名文件只使用最新版本', async t => {
  const { files, connection } = await fixture(t);
  const old = await files.store.put(connection.room, { name: '约定.md', kind: 'output' }, Buffer.from('旧接口'));
  const latest = await files.store.put(connection.room, { name: '约定.md', kind: 'output' }, Buffer.from('新接口：必须返回状态码'));
  const ready = await files.readContext(connection, [old, latest]);
  assert.equal(ready.documents.length, 1);
  assert.equal(ready.documents[0].content, '新接口：必须返回状态码');
  assert.equal(ready.fileReads[0].sha256, latest.sha256);
  await writeFile(await files.store.path(connection.room, latest), '被篡改');
  await assert.rejects(files.readContext(connection, [latest]), /校验/);
});

test('损坏文档和超长正文停止依赖文件的回合，不把失败提示当正文', async t => {
  const { files, connection } = await fixture(t);
  const broken = await files.store.put(connection.room, { name: '坏文件.pdf' }, Buffer.from('%PDF-broken'));
  await files.sync(connection, [broken]);
  await assert.rejects(files.readContext(connection, [broken]), /文字|文档|PDF/);
  const long = await files.store.put(connection.room, { name: '过长.md' }, Buffer.from('字'.repeat(150001)));
  await assert.rejects(files.readContext(connection, [long]), /过长|拆分|限制/);
});

test('生成文档失败保留回答但设置阻断原因', async t => {
  const { files, connection } = await fixture(t);
  const result = await files.outputs(connection, JSON.stringify({ answer: '阶段结论保留', files: [{ name: '坏产物', format: 'unknown', content: '正文' }] }));
  assert.match(result.text, /阶段结论保留/);
  assert.ok(result.fileFailures.length > 0);
});

test('文件仍在等待发布时不提交完成，防止下一批提前开始', async t => {
  const connector = Object.create(Connector.prototype);
  const connection = { id: 'synthetic', pendingResult: { taskId: 'task', text: '结论' }, pendingUploads: [{ id: 'waiting' }] };
  let delivered = false; connector.action = async () => { delivered = true; }; connector.persist = async () => {};
  await assert.rejects(connector.deliver(connection), /文件|发布|同步/);
  assert.equal(delivered, false); assert.ok(connection.pendingResult);
});

test('新文档无正文回执时保留回答并暂停讨论，不能派发下一位', async t => {
  const { directory } = await fixture(t); const hub = new MeetingHub(join(directory, 'hub'));
  const created = hub.create('文档屏障'), room = hub.authorize(created.id, created.key);
  for (const name of ['甲', '乙']) hub.register(room, name, 6);
  const file = { id: 'a'.repeat(40), name: '约定.md', sha256: 'a'.repeat(64), kind: 'output' };
  room.files.push(file);
  hub.discussions.start(room, room.members[0], { topic: '核对约定', participantIds: room.members.map(m => m.id) });
  const task = hub.next(room, room.members[0]).task;
  hub.complete(room, room.members[0], { taskId: task.id, text: '不能绕过正文读取', fileReads: [] });
  assert.equal(room.discussion.status, 'blocked_files'); assert.equal(room.tasks.length, 1);
  assert.match(room.discussion.reason, /文档|文件|正文/);
});

test('多人整批完成后才派发含新文件的下一批，正文回执记录到共享消息', async t => {
  const { directory } = await fixture(t); const hub = new MeetingHub(join(directory, 'hub'));
  const created = hub.create('并发文档'), room = hub.authorize(created.id, created.key);
  for (const name of ['甲', '乙', '丙']) hub.register(room, name, 6);
  hub.discussions.start(room, room.members[0], { topic: '接口核对', participantIds: room.members.map(m => m.id) });
  const tasks = room.members.map(m => hub.next(room, m).task);
  const file = { id: 'b'.repeat(40), name: '新协议.md', sha256: 'b'.repeat(64), kind: 'output' }; room.files.push(file);
  for (let index = 0; index < 3; index++) {
    hub.complete(room, room.members[index], { taskId: tasks[index].id, text: '本批观点', discussion: { shouldReply: true, relevanceReason: '自己的背景', clarity: 10, reason: '待验证' } });
    assert.equal(room.tasks.length, index === 2 ? 6 : 3);
  }
  const next = hub.next(room, room.members[0]).task; assert.equal(next.files[0].sha256, file.sha256);
  const receipt = { id: file.id, name: file.name, sha256: file.sha256, characters: 20 };
  hub.complete(room, room.members[0], { taskId: next.id, text: '按协议正文回应', fileReads: [receipt], discussion: { shouldReply: true, relevanceReason: '原项目协议' } });
  assert.equal(room.messages.at(-1).fileReads[0].sha256, file.sha256);
});

test('连接器把正文放进模型输入并携带读取版本，允许自主生成会议文档', async t => {
  const { directory, files, connection } = await fixture(t);
  const rpc = new EventEmitter(); rpc.close = () => {};
  const connector = new Connector(rpc, { filesDirectory: join(directory, 'shared') }); t.after(() => connector.close());
  const file = await files.store.put(connection.room, { name: '事实.md' }, Buffer.from('唯一可核对事实：XYZ-731'));
  Object.assign(connection, { id: 'c', shared: join(directory, 'shared', connection.room), cwd: directory });
  connector.connections.set(connection.id, connection); connector.resume = async () => {};
  let prompt = '', delivered; connector.answer = async (c, text) => { prompt = text; return JSON.stringify({ answer: '已核对', files: [] }); };
  connector.action = async (id, action, body) => { if (action === 'complete') delivered = body; return {}; };
  await connector.run(connection, { id: 'task', title: '事实核对', question: '核对XYZ', files: [file] });
  assert.match(prompt, /唯一可核对事实：XYZ-731/);
  assert.doesNotMatch(prompt, /没有文件请求时files为空/);
  assert.equal(delivered.fileReads[0].sha256, file.sha256);
});

test('待传文件重试较慢时仍保持心跳，并能接收停止信号', async t => {
  const rpc = new EventEmitter(); rpc.close = () => {};
  const connector = new Connector(rpc); t.after(() => connector.close());
  const connection = { id: 'slow', controlInFlight: true, pendingResult: { taskId: 'pending', expectedFiles: [{ id: 'doc' }] }, pendingUploads: [{ id: 'doc' }] };
  connector.connections.set(connection.id, connection); connector.persist = async () => {};
  let heartbeats = 0;
  connector.action = async (id, action) => { assert.equal(action, 'heartbeat'); heartbeats++; return { cancelTaskIds: ['pending'] }; };
  connector.poll(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(heartbeats, 1); assert.equal(connection.pendingResult, null); assert.equal(connection.pendingUploads.length, 0);
});

test('旧连接器不能启动需要文件就绪保证的自动讨论', async t => {
  const { directory } = await fixture(t); const hub = new MeetingHub(join(directory, 'hub'));
  const created = hub.create('旧版升级提示'), room = hub.authorize(created.id, created.key);
  hub.register(room, '新版', 5); hub.register(room, '旧版', 4);
  assert.throws(() => hub.discussions.start(room, room.members[0], { topic: '整理约定', participantIds: room.members.map(m => m.id) }), /升级.*0.11/);
  assert.equal(room.tasks.length, 0);
});

test('同名文档A到B再恢复A会发布新版本，不能因旧哈希出现过而跳过', async t => {
  const { directory, files, connection } = await fixture(t);
  Object.assign(connection, { name: '甲', base: 'http://isolated.invalid', memberId: 'member', memberSecret: 'secret', secret: 'room' });
  const { publish } = await import('../lib/meeting-files.mjs');
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('版本恢复'), room = hub.authorize(created.id, created.key);
  const member = { name: '甲' };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const saved = await publish(hub, files.store, room, member, JSON.parse(options.body));
    return { ok: true, json: async () => saved };
  });
  const output = join(await files.store.folder(connection.room, 'outputs'), '约定.md');
  for (const content of ['版本A', '版本B', '版本A']) {
    await writeFile(output, content);
    const result = await files.outputs(connection, JSON.stringify({ answer: '见约定', files: [] }));
    assert.equal(result.fileFailures.length, 0);
  }
  assert.equal(room.files.length, 3);
  assert.equal(room.files.at(-1).revision, 3);
  assert.equal(room.files.at(-1).sha256, room.files[0].sha256);
  const ready = await files.readContext(connection, room.files);
  assert.equal(ready.documents[0].content, '版本A');
});

test('超限直接产物必须阻断，不能静默跳过后继续讨论', async t => {
  const { files, connection } = await fixture(t);
  const { truncate } = await import('node:fs/promises');
  const output = join(await files.store.folder(connection.room, 'outputs'), '过大.md');
  await writeFile(output, '正文'); await truncate(output, 20 * 1024 * 1024 + 1);
  const result = await files.outputs(connection, JSON.stringify({ answer: '已写入资料', files: [] }));
  assert.ok(result.fileFailures.some(reason => /20|过大|限制/.test(reason)));
});

test('结构化产物更新同名文档后，未修改的旧直接文件不能自动覆盖新版本', async t => {
  const { directory, files, connection } = await fixture(t);
  Object.assign(connection, { name: '甲', base: 'http://isolated.invalid' });
  const { publish } = await import('../lib/meeting-files.mjs');
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('防止旧文件覆盖'), room = hub.authorize(created.id, created.key);
  t.mock.method(globalThis, 'fetch', async (url, options) => ({ ok: true, json: async () => publish(hub, files.store, room, { name: '甲' }, JSON.parse(options.body)) }));
  await writeFile(join(await files.store.folder(connection.room, 'outputs'), '约定.md'), '旧直接内容');
  await files.outputs(connection, JSON.stringify({ answer: '第一版', files: [] }));
  await files.outputs(connection, JSON.stringify({ answer: '新版', files: [{ name: '约定', format: 'md', content: '新结构化内容' }] }));
  await files.sync(connection, room.files);
  await files.outputs(connection, JSON.stringify({ answer: '不再修改文档', files: [] }));
  const ready = await files.readContext(connection, room.files);
  assert.equal(ready.documents[0].content, '新结构化内容');
});

test('直接文件断线补传后必须记住来源，不能再覆盖结构化的新版本', async t => {
  const { directory, files, connection } = await fixture(t);
  Object.assign(connection, { name: '甲', base: 'http://isolated.invalid' });
  const { publish } = await import('../lib/meeting-files.mjs');
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('补传缓存'), room = hub.authorize(created.id, created.key);
  await writeFile(join(await files.store.folder(connection.room, 'outputs'), '约定.md'), '旧直接内容');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('断线'); });
  await files.outputs(connection, JSON.stringify({ answer: '先保存', files: [] }));
  assert.equal(connection.pendingUploads.length, 1);
  t.mock.method(globalThis, 'fetch', async (url, options) => ({ ok: true, json: async () => publish(hub, files.store, room, { name: '甲' }, JSON.parse(options.body)) }));
  await files.flushUploads(connection);
  await files.outputs(connection, JSON.stringify({ answer: '改用新版', files: [{ name: '约定', format: 'md', content: '新结构化内容' }] }));
  const ready = await files.readContext(connection, room.files);
  assert.equal(ready.documents[0].content, '新结构化内容');
});

test('发布响应丢失后的旧请求重试不能把当前文档回退，明确恢复旧内容仍可生效', async t => {
  const { directory, files } = await fixture(t);
  const { publish } = await import('../lib/meeting-files.mjs');
  const { digest } = await import('../lib/files.mjs');
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('发布幂等'), room = hub.authorize(created.id, created.key), member = { name: '甲' };
  const send = (content, publicationId) => publish(hub, files.store, room, member, { name: '约定.md', kind: 'output', publicationId,
    sha256: digest(Buffer.from(content)), base64: Buffer.from(content).toString('base64') });
  await send('A', 'publication-aaaaaaaaaaaaaaaaaaaa'); await send('B', 'publication-bbbbbbbbbbbbbbbbbbbb');
  await send('A', 'publication-aaaaaaaaaaaaaaaaaaaa'); assert.equal(room.files.length, 2);
  await send('A', 'publication-cccccccccccccccccccc'); assert.equal(room.files.length, 3);
});

test('从旧连接器升级时先记录历史直接文件基线，不能重新发布旧正文覆盖现行版本', async t => {
  const { directory, files, connection } = await fixture(t);
  Object.assign(connection, { id: 'migration', name: '甲', base: 'http://isolated.invalid' });
  const { publish } = await import('../lib/meeting-files.mjs');
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('旧版升级基线'), room = hub.authorize(created.id, created.key);
  t.mock.method(globalThis, 'fetch', async (url, options) => ({ ok: true, json: async () => publish(hub, files.store, room, { name: '甲' }, JSON.parse(options.body)) }));
  await writeFile(join(await files.store.folder(connection.room, 'outputs'), '约定.md'), '旧直接内容');
  await files.outputs(connection, JSON.stringify({ answer: '旧版第一次发布', files: [] }));
  await files.outputs(connection, JSON.stringify({ answer: '现行版本', files: [{ name: '约定', format: 'md', content: '现行结构化内容' }] }));
  delete connection.outputSourceVersions; connection.needsSourceBaseline = true;
  const connector = Object.create(Connector.prototype); connector.files = files; connector.fileProgress = async () => {};
  await connector.prepareFiles(connection, { id: 'after-upgrade', files: room.files });
  await files.outputs(connection, JSON.stringify({ answer: '升级后继续', files: [] }));
  assert.equal((await files.readContext(connection, room.files)).documents[0].content, '现行结构化内容');
});
