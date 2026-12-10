import test from 'node:test';import assert from 'node:assert/strict';
import {Connector} from '../lib/connector.mjs';import {MeetingFiles} from '../lib/meeting-files.mjs';
test('不相关判断不生成或发布模型误带的文件，也不输出占位回复',async()=>{
 const files=Object.create(MeetingFiles.prototype);files.publishDirectory=()=>{throw Error('不能发布');};
 const result=await files.outputs({},JSON.stringify({answer:'不该发布',files:[{format:'md',content:'不能生成'}],discussion:{shouldReply:false}}),true);
 assert.equal(result.text,'');assert.equal(result.discussion.shouldReply,false);
});
test('撤销连接中断当前回合，取消持久化重连但保留原分支记录本体',async()=>{
 const connector=Object.create(Connector.prototype),c={id:'test',threadId:'original-fork',currentTaskId:'task',pendingResult:{text:'不能补传'}};
 connector.connections=new Map([[c.id,c]]);let cancelled=false,persisted=false;
 connector.handleCancellation=async(value,ids)=>{cancelled=value===c&&ids.includes('task');};connector.persist=async()=>{persisted=true;};
 await connector.detachRemoved(c);assert.ok(cancelled&&persisted);assert.equal(connector.connections.size,0);assert.equal(c.threadId,'original-fork');assert.equal(c.pendingResult,null);
});

test('附件写盘期间撤销身份，不得继续发布元信息或共享消息',async()=>{
 const {publish}=await import('../lib/meeting-files.mjs');let release,started;
 const reached=new Promise(r=>started=r),gate=new Promise(r=>release=r);
 const store={put:async()=>{started();await gate;return{id:'file',name:'test.txt'};}};
 const member={name:'合成成员'},room={id:'room',files:[],messages:[]};let published=false;
 const hub={humanCapacity(){},message(){published=true;},save(){}};
 const result=publish(hub,store,room,member,{name:'test.txt',base64:'YQ=='});
 await reached;member.revokedAt=Date.now();release();await assert.rejects(result,/退出|移除/);
 assert.equal(published,false);assert.equal(room.files.length,0);
});
test('本机主动退出允许中断当前任务，待传文件保留本机但不再自动补交',async()=>{
 const connector=Object.create(Connector.prototype),c={id:'busy',threadId:'fork',busy:true,currentTaskId:'task',pendingUploads:[{id:'saved-locally'}]};
 connector.connections=new Map([[c.id,c]]);connector.persist=async()=>{};connector.action=async(id,action)=>{assert.equal(action,'member-exit');};let interrupted=false;connector.handleCancellation=async()=>{interrupted=true;};
 await connector.leave(c.id);assert.ok(interrupted);assert.equal(connector.connections.size,0);assert.equal(c.pendingUploads.length,1);
});
test('中心解散失效码令连接器中断本轮并停止持久化重连',async()=>{
 const connector=Object.create(Connector.prototype),c={id:'dissolved',currentTaskId:'live-task',busy:true};connector.connections=new Map([[c.id,c]]);connector.persist=async()=>{};
 connector.action=async()=>{throw Object.assign(new Error('会议已解散'),{code:'ROOM_GONE'});};let interrupted=false;connector.handleCancellation=async()=>{interrupted=true;};
 await connector.tick(c);assert.ok(interrupted);assert.equal(connector.connections.size,0);
});
test('解散首次中断失败仍保留运行时重试，持久化和本机列表先移除',async()=>{
 const {EventEmitter}=await import('node:events');const rpc=new EventEmitter();rpc.close=()=>{};let calls=0;rpc.call=async()=>{calls++;if(calls===1)throw Error('瞬时RPC错误');return{};};
 const connector=new Connector(rpc);connector.persist=async()=>{};const c={id:'retry-interrupt',threadId:'fork',currentTaskId:'running',currentTurnId:'turn'};connector.connections.set(c.id,c);
 try{await connector.detachRemoved(c);assert.equal(connector.list().length,0);assert.equal(connector.connections.size,1);await connector.tick(c);assert.equal(calls,2);assert.equal(connector.connections.size,0);}finally{connector.close();}
});
