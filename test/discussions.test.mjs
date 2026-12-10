import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MeetingHub } from '../lib/hub.mjs';

/** 构造协议6成员和独立会议，不调用真实模型。 */
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'discussion-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const hub = new MeetingHub(directory); const created = hub.create('自动讨论测试');
  const room = hub.authorize(created.id, created.key);
  const a = hub.register(room, '甲', 6); const b = hub.register(room, '乙', 6);
  const members = room.members;
  return { hub, room, members, ids: [a.id, b.id], directory };
}

/** 完成一轮已派发任务，可携带明确度自评。 */
function answer(hub, room, clarity = 20) {
  const task = room.tasks.find(item => item.status === 'pending'); assert.ok(task);
  const member = room.members.find(item => item.id === task.memberId);
  const delivered = hub.next(room, member).task;
  hub.complete(room, member, { taskId: task.id, text: `${member.name}的回答`,
    discussion: { clarity, reason: clarity >= 90 ? '主题和关键边界已明确' : '仍需讨论' }, referenceIds: [] });
  return delivered;
}

test('两位AI按序讨论两轮后总结，最多5次且每次看到前面的回答', t => {
  const { hub, room, members, ids } = fixture(t);
  hub.discussions.start(room, members[0], { topic: '确定接口方案', participantIds: ids, referenceIds: [] });
  for (let i = 0; i < 5; i++) {
    const task = answer(hub, room);
    assert.equal(task.memberName, i === 4 ? '乙' : i % 2 === 0 ? '甲' : '乙');
    if (i > 0) assert.ok(task.history.some(item => item.kind === 'ai'));
  }
  assert.equal(room.discussion.status, 'completed'); assert.equal(room.discussion.issued, 5);
  assert.equal(room.tasks.filter(task => ['pending', 'running'].includes(task.status)).length, 0);
});

test('任一AI自评90并给出原因后直接进入一次总结', t => {
  const { hub, room, members, ids } = fixture(t);
  hub.discussions.start(room, members[0], { topic: '确认结论', participantIds: ids });
  answer(hub, room, 92); assert.equal(room.discussion.status, 'summarizing');
  assert.equal(room.tasks.at(-1).discussion.phase, 'summary');
  answer(hub, room); assert.equal(room.discussion.issued, 2);
  assert.match(room.discussion.reason, /自评/);
});

test('人工停止取消排队和进行中的任务，迟到结果不再次推进', t => {
  const { hub, room, members, ids } = fixture(t);
  hub.discussions.start(room, members[0], { topic: '停止测试', participantIds: ids });
  const task = hub.next(room, members[0]).task;
  hub.discussions.stop(room, '人工停止');
  assert.ok(hub.cancelledFor(room, members[0]).includes(task.id));
  hub.complete(room, members[0], { taskId: task.id, text: '迟到的回答', discussion: { clarity: 99, reason: '明确' } });
  assert.equal(room.discussion.status, 'stopped'); assert.equal(room.tasks.length, 1);
  assert.ok(!room.messages.some(item => item.text === '迟到的回答'));
});

test('总时限到达后不新增总结；继续一轮必须人工触发新预算', t => {
  const { hub, room, members, ids } = fixture(t);
  hub.discussions.start(room, members[0], { topic: '时限测试', participantIds: ids });
  room.discussion.deadlineAt = Date.now() - 1; hub.expire(room);
  assert.equal(room.discussion.status, 'timed_out'); assert.equal(room.tasks.length, 1);
  hub.discussions.more(room, members[0]);
  assert.equal(room.discussion.rounds, 1); assert.equal(room.discussion.maxTurns, 3);
});

test('重复回传不能多派下一轮；重启不会自动继续', t => {
  const { hub, room, members, ids, directory } = fixture(t);
  hub.discussions.start(room, members[0], { topic: '幂等测试', participantIds: ids });
  const task = answer(hub, room);
  hub.complete(room, members[0], { taskId: task.id, text: '重复' });
  assert.equal(room.tasks.length, 2);
  const next = new MeetingHub(directory); const restored = next.authorize(room.id, room.key);
  assert.equal(restored.discussion.status, 'stopped');
  assert.equal(restored.tasks.filter(item => item.status === 'pending').length, 0);
});

test('旧协议、离线和重复参与者不会启动自动讨论', t => {
  const { hub, room, members, ids } = fixture(t);
  assert.throws(() => hub.discussions.start(room, members[0], { topic: 'x', participantIds: [ids[0], ids[0]] }), /不同/);
  members[1].protocol = 2;
  assert.throws(() => hub.discussions.start(room, members[0], { topic: 'x', participantIds: ids }), /升级/);
  assert.equal(room.tasks.length, 0); members[1].protocol = 6; members[1].seenAt = 0;
  assert.throws(() => hub.discussions.start(room, members[0], { topic: 'x', participantIds: ids }), /离线/);
});

test('缺少原因的高自评不提前停止，任务失败后不自动再调用', t => {
  const { hub, room, members, ids } = fixture(t);
  hub.discussions.start(room, members[0], { topic: 'x', participantIds: ids });
  const task = hub.next(room, members[0]).task;
  hub.complete(room, members[0], { taskId: task.id, text: '回答', discussion: { clarity: 99, reason: '' } });
  assert.equal(room.discussion.status, 'running');
  const next = hub.next(room, members[1]).task;
  hub.complete(room, members[1], { taskId: next.id, error: '连接失败' });
  assert.equal(room.discussion.status, 'failed'); assert.equal(room.tasks.length, 2);
});


test('旧提问接口不能插入自动讨论成员的轮次', t => {
  const {hub,room,members,ids}=fixture(t);
  hub.discussions.start(room,members[0],{topic:'顺序保护',participantIds:ids});
  assert.throws(()=>hub.ask(room,members[0],ids[1],'插入问题'),/自动讨论/);
  assert.equal(room.tasks.length,1);
});

test('为自动回答预留记录容量，写入失败不提前确认结果', t => {
  const {hub,room,members,ids}=fixture(t);
  hub.discussions.start(room,members[0],{topic:'容量保护',participantIds:ids});
  while(room.messages.length<994) hub.speak(room,members[0],'普通发言');
  assert.throws(()=>hub.speak(room,members[0],'超出预留'),/预留|上限/);
  assert.throws(()=>hub.register(room,'新成员',3),/预留|上限/);
  assert.throws(()=>hub.message(room,'system','文件','新文件'),/预留|上限/);
  for(let i=0;i<5;i++) answer(hub,room);
  assert.equal(room.discussion.status,'completed');
  assert.equal(room.messages.length,999);
});

test('自动讨论及再一轮为20分钟，运行超过10分钟不被普通任务过期清理',t=>{
 const {hub,room,members,ids}=fixture(t);hub.discussions.start(room,members[0],{topic:'20分钟边界',participantIds:ids});
 assert.equal(room.discussion.deadlineAt-room.discussion.startedAt,1200000);
 const task=room.tasks[0];task.createdAt=Date.now()-660000;hub.expire(room);assert.equal(task.status,'pending');
 hub.discussions.stop(room);hub.discussions.more(room,members[0]);assert.equal(room.discussion.deadlineAt-room.discussion.startedAt,1200000);
 room.discussion.deadlineAt=Date.now()-1;hub.expire(room);assert.equal(room.discussion.status,'timed_out');
});
