import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingHub } from '../lib/hub.mjs';

test('网页人类身份可发言和点名，但不冒充或替换同名Codex连接器', t => {
  const dir = mkdtempSync(join(tmpdir(), 'web-member-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hub = new MeetingHub(dir); const created = hub.create('网页会议'); const room = hub.authorize(created.id, created.key);
  const ai = hub.register(room, 'alice', 3); const registered = hub.registerGuest(room, 'alice');
  const guest = hub.guest(room, registered.id, registered.secret);
  hub.chat(room, guest, '普通发言'); assert.equal(room.tasks.length, 0);
  hub.chat(room, guest, '@alice 回答一次'); assert.equal(room.tasks.length, 1);
  assert.equal(room.tasks[0].memberId, ai.id);
  assert.throws(() => hub.worker(room, guest.id, guest.secret), /身份验证失败/);
  assert.throws(() => hub.guest(room, guest.id, 'bad'), /身份/);
  const shared = JSON.stringify(hub.snapshot(room)); assert.ok(!shared.includes(guest.secret));
});
