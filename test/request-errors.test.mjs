import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { request } from '../lib/common.mjs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { Connector } from '../lib/connector.mjs';

test('连接器访问会议失败时显示目标与底层错误码，但不泄露邀请密钥', async () => {
  const server = http.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`; await new Promise(resolve => server.close(resolve));
  await assert.rejects(request(base, '/api/rooms/private-room', 'private-invite-secret'), error => {
    assert.match(error.message, /ECONNREFUSED/); assert.ok(error.message.includes(base));
    assert.doesNotMatch(error.message, /private-room|private-invite-secret/); return true;
  });
});

test('目标网页可达但不是会议JSON时明确提示，不误报连接失败', async t => {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>proxy</html>'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  await assert.rejects(request(`http://127.0.0.1:${server.address().port}`, '/api/rooms/test', 'secret'), /不是有效的会议数据/);
});

test('系统拒绝局域网连接时提示检查权限，但不宣称已确定根因', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: new Error('unreachable', { cause: Object.assign(new Error(), { code: 'EHOSTUNREACH' }) }) });
  });
  await assert.rejects(request('http://192.0.2.2:4319', '/api/rooms/test', 'secret'), error => {
    assert.match(error.message, /EHOSTUNREACH/); assert.match(error.message, /本地网络/); return true;
  });
});

test('入会读取会议失败时不启动分叉，错误标明失败步骤', async t => {
  const rpc = new EventEmitter(); let started = false;
  rpc.start = async () => { started = true; }; rpc.close = () => {};
  const connector = new Connector(rpc); t.after(() => connector.close());
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'EHOSTUNREACH' }) }); });
  await assert.rejects(connector.join({ invite: 'http://192.0.2.2:4319/room/test#key=private-invite-secret-long',
    name: '测试人', threadId: 'synthetic-thread', cwd: tmpdir() }), /读取会议信息失败.*EHOSTUNREACH/s);
  assert.equal(started, false);
});
