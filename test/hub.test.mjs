import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingHub } from '../lib/hub.mjs';
import { invitation } from '../lib/common.mjs';

/** 每个测试使用独立临时目录，结束时清理测试记录。 */
function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'meeting-hub-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const hub = new MeetingHub(path); const created = hub.create('测试会议');
  return { hub, room: hub.authorize(created.id, created.key), path };
}

test('拒绝空主题、无效邀请和错误密钥', t => {
  const { hub, room } = fixture(t);
  assert.throws(() => hub.create('  '), /会议主题/);
  assert.throws(() => hub.authorize(room.id, 'bad'), /无效/);
  assert.throws(() => invitation('https://example.com/room/abc#key=short'), /缺少/);
  assert.throws(() => invitation('file:///room/abc#key=12345678901234567890'), /HTTP/);
});

test('共享状态没有房间密钥、成员凭据、线程号或目录', t => {
  const { hub, room } = fixture(t); const member = hub.register(room, '甲');
  const snapshot = JSON.stringify(hub.snapshot(room));
  assert.ok(!snapshot.includes(member.secret)); assert.ok(!snapshot.includes(room.key));
  assert.ok(!snapshot.includes('threadId')); assert.ok(!snapshot.includes('cwd'));
  assert.throws(() => hub.worker(room, member.id, 'bad'), /验证失败/);
});

test('同一 Codex 不重复排队，任务只派发一次，重复结果不重复发言', t => {
  const { hub, room } = fixture(t); const registered = hub.register(room, '甲');
  const member = hub.worker(room, registered.id, registered.secret);
  hub.speak(room, member, '共享背景：计划编号18');
  const task = hub.ask(room, member, member.id, '你怎么看？');
  assert.throws(() => hub.ask(room, member, member.id, '再问'), /正在回答/);
  assert.equal(hub.next(room, member).task.id, task.id);
  assert.equal(hub.next(room, member).task, null);
  hub.complete(room, member, { taskId: task.id, text: '我的意见' });
  hub.complete(room, member, { taskId: task.id, text: '重复回传' });
  assert.equal(room.messages.filter(item => item.kind === 'ai').length, 1);
});

test('重启取消未完成任务并保留共享记录', t => {
  const { hub, room, path } = fixture(t); const result = hub.register(room, '甲');
  const member = hub.worker(room, result.id, result.secret);
  const task = hub.ask(room, member, member.id, '问题'); hub.next(room, member);
  const restarted = new MeetingHub(path); const restored = restarted.authorize(room.id, room.key);
  assert.equal(restored.tasks.find(item => item.id === task.id).status, 'failed');
  assert.ok(restored.messages.some(item => item.text.includes('服务已重启')));
});

test('离线后允许同名重新加入，但旧私钥失效', t => {
  const { hub, room } = fixture(t); const first = hub.register(room, '甲');
  assert.throws(() => hub.register(room, '甲'), /同名/);
  room.members[0].seenAt = 0; const second = hub.register(room, '甲');
  assert.notEqual(first.id, second.id);
  assert.throws(() => hub.worker(room, first.id, first.secret), /验证失败/);
});

test('单条普通发言不派发模型任务，多人点名派给各自成员', t => {
  const { hub, room } = fixture(t);
  const a = hub.register(room, '甲'); const b = hub.register(room, '乙');
  const member = hub.worker(room, a.id, a.secret);
  hub.chat(room, member, '普通资料'); assert.equal(room.tasks.length, 0);
  hub.chat(room, member, '@甲 @乙 分别回答');
  assert.deepEqual(room.tasks.map(item => item.memberId), [a.id, b.id]);
  assert.equal(room.messages.filter(item => item.text === '@甲 @乙 分别回答').length, 1);
});

test('多人点名中有离线成员时不留下部分发言或部分任务', t => {
  const { hub, room } = fixture(t); const a = hub.register(room, '甲'); hub.register(room, '乙');
  const member = hub.worker(room, a.id, a.secret); room.members[1].seenAt = 0;
  const before = room.messages.length;
  assert.throws(() => hub.chat(room, member, '@甲 @乙 讨论'), /离线/);
  assert.equal(room.messages.length, before); assert.equal(room.tasks.length, 0);
});

test('没有@的引用只保存关系，后续多次引用保留之前的链', t => {
  const { hub, room } = fixture(t); const reg = hub.register(room, '甲', 3); const member = hub.worker(room, reg.id, reg.secret);
  const original = hub.message(room, 'ai', '乙 的 Codex', '先前方案');
  const reply = hub.chat(room, member, '补充背景', [original.id]); assert.equal(room.tasks.length, 0);
  const request = hub.chat(room, member, '@甲 请结合两次引用回应', [reply.message.id]);
  const task = hub.next(room, member).task;
  assert.equal(task.history.find(item => item.id === reply.message.id).referenceIds[0], original.id);
  hub.complete(room, member, { taskId: task.id, text: '回应', referenceIds: ['伪造ID', original.id] });
  const answer = room.messages.at(-1); assert.deepEqual(answer.referenceIds, [request.message.referenceIds[0], original.id]);
});
