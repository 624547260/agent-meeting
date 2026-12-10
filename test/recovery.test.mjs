import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connector } from '../lib/connector.mjs';
import { MeetingFiles, publish } from '../lib/meeting-files.mjs';

/** 在临时目录测试，不调用模型、不使用真实会议数据。 */
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'meeting-recovery-'));
  t.after(() => rm(path, { recursive: true, force: true })); return path;
}

/** 可关闭的协议替身，仅用于验证队列恢复，不模拟模型行为。 */
function fakeRpc() { const rpc = new EventEmitter(); rpc.close = () => {}; return rpc; }

test('完成回传断线后保存在本机，重启只补交结果而不重新调用模型', async t => {
  const base = await directory(t); const options = { stateDirectory: base, filesDirectory: join(base, 'files') };
  const connector = new Connector(fakeRpc(), options); t.after(() => connector.close());
  const connection = { id: 'test', room: 'test-room', cwd: base, shared: join(base, 'files', 'test-room') }; connector.connections.set(connection.id, connection);
  connector.files.sync = async () => {}; connector.files.manifest = async () => [];
  connector.resume = async () => {}; connector.answer = async () => '已完成的回答';
  connector.files.outputs = async text => ({ text: '已完成的回答' });
  connector.action = async () => { throw new Error('暂时断线'); };
  await connector.run(connection, { id: 'task', context: [] });
  assert.equal(connection.pendingResult.text, '已完成的回答');
  assert.ok((await readFile(join(base, 'connections.json'), 'utf8')).includes('已完成的回答'));
  const restored = new Connector(fakeRpc(), options); t.after(() => restored.close());
  let delivered = 0; restored.action = async (id, action) => { if (action === 'complete') delivered++; return { ok: true }; };
  const saved = restored.connection('test'); await restored.tick(saved);
  assert.equal(delivered, 1); assert.equal(saved.pendingResult, null);
});

test('产物上传失败保留待传文件，恢复后补传，不重复生成', async t => {
  const base = await directory(t); const files = new MeetingFiles(base);
  const connection = { room: 'room', base: 'http://example.invalid', secret: 'test' };
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('断线'); });
  const result = await files.outputs(connection, JSON.stringify({ answer: '完成', files: [{ name: '结果', format: 'md', content: '# 已生成' }] }));
  assert.match(result.text, /等待网络恢复/); assert.equal(connection.pendingUploads.length, 1);
  t.mock.method(globalThis, 'fetch', async (url, options) => ({ ok: true, json: async () => JSON.parse(options.body) }));
  await files.flushUploads(connection); assert.equal(connection.pendingUploads.length, 0);
});

test('上传者本机也会提取自己刚上传的文档，不误用已发布缓存跳过提取', async t => {
  const base = await directory(t); const files = new MeetingFiles(base);
  const connection = { room: 'room', base: 'http://example.invalid', secret: 'test' };
  t.mock.method(globalThis, 'fetch', async (url, options) => ({ ok: true, json: async () => JSON.parse(options.body) }));
  const meta = await files.upload(connection, { name: '自己的资料.md' }, Buffer.from('自己上传的资料正文'));
  await files.sync(connection, [meta]);
  const value = await readFile(join(await files.store.folder(connection.room, 'tmp'), `${meta.id}.txt`), 'utf8');
  assert.equal(value, '自己上传的资料正文');
});

test('100个哈希副本不遮住新直接产物，相同旧产物不在每轮重新发布', async t => {
  const base = await directory(t); const files = new MeetingFiles(base);
  const connection = { room: 'room', base: 'http://example.invalid', secret: 'test' };
  const output = await files.store.folder(connection.room, 'outputs');
  for (let i = 0; i < 100; i++) await writeFile(join(output, `${String(i).padStart(40, '0')}-旧.md`), '旧');
  await writeFile(join(output, '直接发布.md'), '新会议产物');
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => { uploads++; return { ok: true, json: async () => JSON.parse(options.body) }; });
  const first = await files.outputs(connection, JSON.stringify({ answer: '完成', files: [] }));
  assert.match(first.text, /直接发布.md/);
  const second = await files.outputs(connection, JSON.stringify({ answer: '普通回答', files: [] }));
  assert.equal(uploads, 1); assert.equal(second.text, '普通回答');
});

test('并发本机持久化不发生临时文件竞争', async t => {
  const base = await directory(t); const connector = new Connector(fakeRpc(), { stateDirectory: base });
  t.after(() => connector.close());
  await Promise.all(Array.from({ length: 12 }, () => connector.persist()));
  assert.deepEqual(JSON.parse(await readFile(join(base, 'connections.json'), 'utf8')), []);
});

test('并发上传不会突破房间200MB上限', async () => {
  const room = { id: 'room', files: [{ name: '已占用.md', size: 199 * 1024 * 1024 }], messages: [] };
  const hub = { humanCapacity() {}, message() {}, save() {} };
  const store = { put: async (id, data, bytes) => ({ name: data.name, size: bytes.length, id: data.name }) };
  const bytes = Buffer.alloc(1024 * 1024, 'a');
  const results = await Promise.allSettled(['甲.md', '乙.md'].map(name => publish(hub, store, room, { name: '成员' }, { name, base64: bytes.toString('base64') })));
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(room.files.reduce((sum, file) => sum + file.size, 0), 200 * 1024 * 1024);
});
