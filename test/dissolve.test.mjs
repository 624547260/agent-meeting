import test from 'node:test';import assert from 'node:assert/strict';
import{mkdtemp,readFile,writeFile,access,rm,mkdir,symlink}from'node:fs/promises';import{join}from'node:path';import{tmpdir}from'node:os';
import{MeetingHub}from'../lib/hub.mjs';import{FileStore}from'../lib/files.mjs';import{Dissolutions}from'../lib/dissolutions.mjs';import{publish}from'../lib/meeting-files.mjs';
/** 删除测试限定在本例临时目录，不使用真实会议或共享文件。 */
async function setup(t){const dir=await mkdtemp(join(tmpdir(),'dissolve-'));t.after(()=>rm(dir,{recursive:true,force:true}));const hub=new MeetingHub(join(dir,'data')),store=new FileStore(join(dir,'files'));const a=hub.create('待解散'),b=hub.create('必须保留');const room=hub.authorize(a.id,a.key),other=hub.authorize(b.id,b.key);for(const name of ['创建者','参会者'])hub.register(room,name,6,true);room.ownerMemberId=room.members[0].id;hub.save();return{dir,hub,store,room,other,service:new Dissolutions(hub,store)};}
test('仅创建者可解散，删除记录/文件/应用备份且原链接失效，其他会议不变',async t=>{
 const{dir,hub,store,room,other,service}=await setup(t);const[o,m]=room.members;
 await store.put(room.id,{name:'delete.txt'},Buffer.from('删除'));await store.put(other.id,{name:'keep.txt'},Buffer.from('保留'));
 const backup=join(dir,'data','rooms-before-0.7.1.json');await writeFile(backup,JSON.stringify(hub.rooms));await writeFile(join(dir,'data','unrelated.json'),'{}');
 await assert.rejects(service.start(room,m),/创建者|权限/);assert.equal(room.deleting,undefined);
 hub.discussions.start(room,o,{topic:'待取消',participantIds:room.members.map(x=>x.id)});
 await service.start(room,o);assert.ok(!hub.rooms[room.id]);assert.ok(hub.rooms[other.id]);assert.ok(room.tasks.every(x=>!['pending','running'].includes(x.status)));
 await assert.rejects(access(join(store.root,room.id)));await access(join(store.root,other.id));
 assert.ok(!JSON.parse(await readFile(hub.file))[room.id]);assert.ok(!JSON.parse(await readFile(backup))[room.id]);assert.ok(JSON.parse(await readFile(backup))[other.id]);
 assert.throws(()=>hub.authorize(room.id,room.key),e=>e.code==='ROOM_GONE');
});
test('删除失败保持封禁，重启后可继续清理，不能重新发布任务',async t=>{
 const{hub,store,room,service,dir}=await setup(t);const original=store.removeRoom.bind(store);store.removeRoom=async()=>{throw Error('模拟磁盘错误');};
 await assert.rejects(service.start(room,room.members[0]),/清理|磁盘/);assert.ok(room.deleting);assert.throws(()=>hub.authorize(room.id,room.key),e=>e.code==='ROOM_GONE');
 store.removeRoom=original;const restored=new MeetingHub(join(dir,'data'));await new Dissolutions(restored,store).resume();assert.ok(!restored.rooms[room.id]);
});
test('解散等待已开始的上传收敛，迟到上传不能复活文件或共享记录',async t=>{
 const{hub,store,room,service}=await setup(t);let release,entered;const wait=new Promise(r=>release=r),ready=new Promise(r=>entered=r);const put=store.put.bind(store);store.put=async(...args)=>{entered();await wait;return put(...args);};
 const uploading=publish(hub,store,room,room.members[0],{name:'late.txt',base64:'YQ=='});const rejected=assert.rejects(uploading,/解散|失效|移除/);await ready;
 const deleted=service.start(room,room.members[0]);release();await rejected;await deleted;await assert.rejects(access(join(store.root,room.id)));assert.ok(!hub.rooms[room.id]);
});
test('删除拒绝非法ID及符号链接，不会访问其他区域',async t=>{
 const{dir,store}=await setup(t);await assert.rejects(store.removeRoom('../outside'),/标识/);const outside=join(dir,'outside');await mkdir(outside);await writeFile(join(outside,'keep'),'keep');await mkdir(store.root,{recursive:true});await symlink(outside,join(store.root,'linked'));await assert.rejects(store.removeRoom('linked'),/符号链接/);await access(join(outside,'keep'));
});
test('两场会议同时解散不竞争同一个部署备份，不留下残留或误删第三场',async t=>{
 const{hub,store,room,other,service,dir}=await setup(t);hub.register(other,'另一创建者',4,true);other.ownerMemberId=other.members[0].id;const keep=hub.create('第三场保留');hub.save();
 const backup=join(dir,'data','rooms-before-parallel.json');await writeFile(backup,JSON.stringify(hub.rooms));
 await Promise.all([service.start(room,room.members[0]),service.start(other,other.members[0])]);
 const saved=JSON.parse(await readFile(backup));assert.deepEqual(Object.keys(saved),[keep.id]);assert.deepEqual(Object.keys(hub.rooms),[keep.id]);
});
test('配置的旧版本应用归档也清理对应会议，保留同备份中其他会议',async t=>{
 const{hub,store,room,other,dir}=await setup(t);const backupRoot=join(dir,'backups');const legacy=join(backupRoot,'before-v0.5');await mkdir(legacy,{recursive:true});await writeFile(join(legacy,'rooms.json'),JSON.stringify(hub.rooms));
 await new Dissolutions(hub,store,{backupDirectory:backupRoot}).start(room,room.members[0]);const saved=JSON.parse(await readFile(join(legacy,'rooms.json')));assert.ok(!saved[room.id]);assert.ok(saved[other.id]);
});
