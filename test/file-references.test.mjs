import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingHub } from '../lib/hub.mjs';
import { MeetingFiles } from '../lib/meeting-files.mjs';
import { contextPacket } from '../lib/references.mjs';
import { openCommand } from '../lib/platform.mjs';
import { Connector } from '../lib/connector.mjs';

/** 文件和会议全部使用临时目录，元信息来自真实文件存储。 */
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'meeting-file-reference-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hub = new MeetingHub(join(directory, 'hub')), created = hub.create('文件引用验收');
  const room = hub.authorize(created.id, created.key); for (const name of ['甲', '乙']) hub.register(room, name, 6);
  const files = new MeetingFiles(join(directory, 'shared')), connection = { room: room.id };
  const old = { ...await files.store.put(room.id, { name: '约定.md', kind: 'output' }, Buffer.from('旧版编号：OLD-731')), author: '甲', revision: 1 };
  const latest = { ...await files.store.put(room.id, { name: '约定.md', kind: 'output' }, Buffer.from('新版编号：NEW-952')), author: '甲', revision: 2 };
  room.files.push(old, latest); return { hub, room, files, connection, old, latest };
}

test('文件引用锁定所选旧版本，正文输入同时保留最新和被引用版本', async t => {
  const { hub, room, files, connection, old } = await fixture(t);
  const sent = hub.chat(room, room.members[0], '@乙 只核对引用的旧版', [], [old]);
  assert.equal(sent.message.fileReferences[0].sha256, old.sha256);
  const task = hub.next(room, room.members[1]).task;
  assert.equal(task.fileReferences[0].sha256, old.sha256);
  const ready = await files.readContext(connection, task.files, task.fileReferences);
  assert.ok(ready.documents.some(file => file.content.includes('OLD-731') && file.referenced));
  assert.ok(ready.documents.some(file => file.content.includes('NEW-952')));
});

test('引用含文件的原消息会沿引用链保留文件版本，不能仅留下文件名', async t => {
  const { hub, room, old } = await fixture(t);
  const first = hub.chat(room, room.members[0], '请看这份版本', [], [old]).message;
  const second = hub.chat(room, room.members[0], '接着这条讨论', [first.id]).message;
  const current = hub.chat(room, room.members[0], '@乙 请回应上述引用', [second.id]).message;
  const task = hub.next(room, room.members[1]).task;
  assert.ok(task.fileReferences.some(file => file.sha256 === old.sha256));
  const packet = contextPacket(room.messages, [current.id]);
  assert.equal(packet.archive.messages.find(message => message.id === first.id).fileReferences[0].sha256, old.sha256);
});

test('伪造文件版本或跨会议文件引用在发布消息之前被拒绝', async t => {
  const { hub, room, old } = await fixture(t); const before = room.messages.length;
  assert.throws(() => hub.chat(room, room.members[0], '@乙 请看', [], [{ ...old, sha256: 'f'.repeat(64) }]), /引用|文件|版本/);
  assert.equal(room.messages.length, before); assert.equal(room.tasks.length, 0);
});

test('Mac与Windows打开位置均选择具体文件，路径不经过shell解释', () => {
  assert.deepEqual(openCommand('/tmp/会议 & 资料/约定.md', 'reveal', 'darwin'), { binary: '/usr/bin/open', args: ['-R', '/tmp/会议 & 资料/约定.md'] });
  assert.deepEqual(openCommand('C:\\会议 & 资料\\约定.md', 'reveal', 'win32'), { binary: 'explorer.exe', args: ['/select,', 'C:\\会议 & 资料\\约定.md'] });
  assert.throws(() => openCommand('../private.md', 'reveal', 'darwin'), /地址|无效/);
});

test('本机位置查询仅接受本机连接中存在的会议文件，不接受任意路径', async t => {
  const { files, connection, room, old } = await fixture(t);
  const connector = Object.create(Connector.prototype); connector.files = files;
  connector.connection = () => connection; connector.action = async () => ({ files: room.files });
  const location = await connector.fileLocation('local-id', old);
  assert.equal(location.kind, 'reveal'); assert.equal(location.path, await files.store.path(room.id, old));
  await assert.rejects(connector.fileLocation('local-id', { ...old, name: '../../secret.md' }), /文件|引用|版本/);
});

test('近期上下文含文件引用时，对旧连接器的提问在入队前提示升级', async t => {
  const { hub, room, old } = await fixture(t);
  hub.chat(room, room.members[0], '先引用文件，不呼叫AI', [], [old]);
  room.members[1].protocol = 5;
  const count = room.messages.length;
  assert.throws(() => hub.chat(room, room.members[0], '@乙 请继续讨论'), /升级.*0.11/);
  assert.equal(room.tasks.length, 0); assert.equal(room.messages.length, count);
});
