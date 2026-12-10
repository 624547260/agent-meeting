import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingHub } from '../lib/hub.mjs';

/** 创建三个支持接话协议的合成成员。 */
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'selective-')); t.after(() => rmSync(dir,{recursive:true,force:true}));
  const hub = new MeetingHub(dir), created = hub.create('合成接话测试'), room = hub.authorize(created.id,created.key);
  for (const name of ['甲','乙','丙']) hub.register(room,name,6);
  const ids=room.members.map(m=>m.id); return {hub,room,ids};
}
/** 回传本批成员的结构化判断。 */
function finish(hub,room,id,reply=true,clarity=10) {
  const member=room.members.find(m=>m.id===id),task=hub.next(room,member).task; assert.ok(task);
  hub.complete(room,member,{taskId:task.id,text:reply?'来自自己背景的回答':'',discussion:{shouldReply:reply,relevanceReason:reply?'原对话明确涉及此问题':'不属于自己的背景',clarity,reason:'测试依据'}}); return task;
}
test('三人同时领取同一历史批次，整批完成前不推进，跳过不发空消息',t=>{
  const {hub,room,ids}=setup(t);hub.discussions.start(room,room.members[0],{topic:'分析各自问题',participantIds:ids});
  assert.equal(room.tasks.length,3);assert.ok(room.tasks.every(t=>t.discussion.selective));
  const anchor=room.tasks[0].contextUntilId;assert.ok(room.tasks.every(t=>t.contextUntilId===anchor));
  finish(hub,room,ids[0],false);finish(hub,room,ids[1]);assert.equal(room.tasks.length,3);
  finish(hub,room,ids[2]);assert.equal(room.tasks.length,6);assert.ok(!room.messages.some(m=>m.kind==='ai'&&!m.text));
  for(const id of ids) finish(hub,room,id,false);
  assert.equal(room.tasks.length,7);finish(hub,room,ids[2]);assert.equal(room.discussion.status,'completed');
});
test('全员无相关背景时停止，不发布无关回答或重复调用；重复补传幂等',t=>{
  const {hub,room,ids}=setup(t);hub.discussions.start(room,room.members[0],{topic:'陌生问题',participantIds:ids});
  const first=finish(hub,room,ids[0],false);finish(hub,room,ids[1],false);finish(hub,room,ids[2],false);
  assert.equal(room.discussion.status,'completed');assert.equal(room.tasks.length,3);assert.equal(room.messages.filter(m=>m.kind==='ai').length,0);
  hub.complete(room,room.members[0],{taskId:first.id,text:'迟到重复'});assert.equal(room.tasks.length,3);
});
test('明确点名只派给选中成员，90%等待同批完成，人工停止取消全批',t=>{
  const {hub,room,ids}=setup(t);hub.discussions.start(room,room.members[0],{topic:'@甲 @乙 请讨论',participantIds:ids});
  assert.equal(room.tasks.length,2);assert.ok(room.tasks.every(t=>!t.discussion.selective));
  finish(hub,room,ids[0],true,95);assert.equal(room.tasks.length,2);finish(hub,room,ids[1]);
  assert.equal(room.tasks.length,3);assert.equal(room.tasks.at(-1).discussion.phase,'summary');
  hub.discussions.stop(room);assert.ok(!room.tasks.some(t=>['pending','running'].includes(t.status)));
});
