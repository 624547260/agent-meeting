import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingHub } from '../lib/hub.mjs';
import { Bindings } from '../lib/bindings.mjs';
import { accountIdentity } from '../lib/account-identity.mjs';

/** 各检查使用独立会议和原生连接器身份，不调用模型。 */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bound-entry-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hub = new MeetingHub(dir); const created = hub.create('绑定测试'); const room = hub.authorize(created.id, created.key);
  const registered = hub.register(room, '旧昵称', 3); const member = hub.worker(room, registered.id, registered.secret);
  return { hub, room, member, bindings: new Bindings(hub) };
}

test('账号显示名由邮箱生成，不含完整邮箱，API Key不伪造身份', () => {
  const identity = accountIdentity({ account: { type: 'chatgpt', email: 'alice@example.com' } });
  assert.match(identity.name, /^alice·[a-f0-9]{4}$/); assert.ok(!JSON.stringify(identity).includes('example.com'));
  assert.throws(() => accountIdentity({ account: { type: 'apiKey' } }), /账号信息|ChatGPT/);
  assert.throws(() => accountIdentity({ account: null }), /登录/);
});

test('未完成上下文确认不能取得会话；claim不能被别人猜测或跨票据使用', t => {
  const { bindings, room, member } = fixture(t); const ticket = bindings.start(room);
  assert.equal(bindings.status(room, ticket).ready, false);
  assert.throws(() => bindings.finish(room, member, { ticket: ticket.ticket }), /上下文/);
  bindings.finish(room, member, { ticket: ticket.ticket, contextBound: true, name: 'alice·1234' });
  assert.throws(() => bindings.status(room, { ...ticket, claim: 'wrong' }), /票据/);
  const result = bindings.status(room, ticket); assert.ok(result.session); assert.equal(result.name, 'alice·1234');
  assert.equal(bindings.status(room, ticket).session, result.session);
});

test('离线只读会话不会冒充Mac心跳，写操作拒绝，旧guest无法进入', t => {
  const { bindings, room, member, hub } = fixture(t); const ticket = bindings.start(room);
  bindings.finish(room, member, { ticket: ticket.ticket, contextBound: true, name: 'alice·1234' });
  const result = bindings.status(room, ticket); member.seenAt = 0;
  assert.equal(bindings.viewer(room, result.session).online, false); assert.equal(member.seenAt, 0);
  assert.throws(() => bindings.actor(room, result.session), /离线/);
  const guest = hub.registerGuest(room, '旧网页访客'); assert.throws(() => bindings.viewer(room, guest.secret), /绑定|身份/);
});

test('过期票据不能完成绑定，票据不出现在共享快照中', t => {
  const { bindings, room, member, hub } = fixture(t); const ticket = bindings.start(room);
  room.bindings[0].expiresAt = 0;
  assert.throws(() => bindings.finish(room, member, { ticket: ticket.ticket, contextBound: true, name: 'alice·1234' }), /过期/);
  assert.ok(!JSON.stringify(hub.snapshot(room)).includes(ticket.claim));
});
