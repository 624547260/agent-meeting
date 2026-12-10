import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 启动不含Codex的隔离中心或Mac连接器，状态与文件均放临时目录。 */
async function service(t, port, extra = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'central-hub-test-'));
  const child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env,
    MEETING_PORT: String(port), MEETING_DATA_DIR: join(directory, 'data'), MEETING_FILES_DIR: join(directory, 'files'),
    CODEX_BIN: '/does-not-exist', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { const ended = once(child, 'exit'); child.kill(); await ended; await rm(directory, { recursive: true, force: true }); });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('中心测试服务启动失败'); })]);
  return `http://127.0.0.1:${port}`;
}

test('中心无需Codex即可建房，拒绝跨站创建及全部本机控制接口', async t => {
  const base = await service(t, 14330, { MEETING_MODE: 'hub', MEETING_PUBLIC_URL: 'http://meeting.example.invalid:4319' });
  const health = await (await fetch(base + '/api/hub/status')).json(); assert.equal(health.mode, 'hub');
  const page = await (await fetch(base)).text(); assert.match(page, /web-workspace.js/);
  const headers = { 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/api/local/status', { headers: { 'X-Meeting-Local': '1' } })).status, 400);
  assert.equal((await fetch(base + '/api/hub/rooms', { method: 'POST', headers: { ...headers, Origin: 'https://evil.example' }, body: '{"title":"跨站"}' })).status, 400);
  assert.equal((await fetch(base + '/api/hub/rooms', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"title":"跨站"}' })).status, 400);
  const created = await (await fetch(base + '/api/hub/rooms', { method: 'POST', headers, body: '{"title":"中心测试"}' })).json();
  assert.ok(created.invite.startsWith('http://meeting.example.invalid:4319/room/'));
  const invite = new URL(created.invite); const room = invite.pathname.split('/').pop();
  assert.equal((await fetch(base + '/api/rooms/' + room)).status, 400);
  const state = await (await fetch(base + '/api/rooms/' + room, { headers: { Authorization: 'Bearer ' + invite.hash.slice(5) } })).json();
  assert.equal(state.title, '中心测试'); assert.equal(state.protocol, 3); assert.equal(state.key, undefined);
  const authorization = { ...headers, Authorization: 'Bearer ' + invite.hash.slice(5) };
  assert.equal((await fetch(base + '/api/rooms/' + room + '/members', { method: 'POST', headers: { ...authorization, Origin: base }, body: '{"name":"网页伪造","protocol":3,"contextBound":true}' })).status, 400);
  assert.equal(state.requiresBinding, true); assert.equal(state.messages, undefined);
  assert.equal((await fetch(base + '/api/rooms/' + room + '/web-join', { method: 'POST', headers: authorization, body: '{"name":"网页人类"}' })).status, 400);
  const ticket = await (await fetch(base + '/api/rooms/' + room + '/binding-start', { method: 'POST', headers: authorization, body: '{}' })).json();
  const nativeHeaders = { ...authorization, 'X-Meeting-Connector': 'codex-context-v1' };
  const member = await (await fetch(base + '/api/rooms/' + room + '/members', { method: 'POST', headers: nativeHeaders, body: '{"name":"账号成员","protocol":3,"contextBound":true}' })).json();
  await fetch(base + '/api/rooms/' + room + '/binding-complete', { method: 'POST', headers: nativeHeaders, body: JSON.stringify({ ticket: ticket.ticket, contextBound: true, name: '账号成员', memberId: member.id, memberSecret: member.secret }) });
  const claimed = await (await fetch(base + '/api/rooms/' + room + '/binding-status', { method: 'POST', headers: authorization, body: JSON.stringify(ticket) })).json();
  assert.ok(claimed.session); const identity = { session: claimed.session };
  for (const action of ['poll', 'complete', 'heartbeat', 'leave'])
    assert.equal((await fetch(base + '/api/rooms/' + room + '/' + action, { method: 'POST', headers: authorization, body: JSON.stringify(identity) })).status, 400);
  const chatted = await (await fetch(base + '/api/rooms/' + room + '/chat', { method: 'POST', headers: authorization, body: JSON.stringify({ ...identity, text: '网页直接发言' }) })).json();
  assert.equal(chatted.message.author, '账号成员'); assert.equal(chatted.called, 0);
  const sessionHeaders = { ...authorization, 'X-Meeting-Session': claimed.session };
  const entered = await (await fetch(base + '/api/rooms/' + room, { headers: sessionHeaders })).json();
  assert.equal(entered.viewer.name, '账号成员'); assert.ok(entered.messages.length > 0);
  await fetch(base + '/api/rooms/' + room + '/leave', { method: 'POST', headers: nativeHeaders, body: JSON.stringify({ memberId: member.id, memberSecret: member.secret }) });
  const offline = await (await fetch(base + '/api/rooms/' + room, { headers: sessionHeaders })).json();
  assert.equal(offline.viewer.online, false); assert.ok(offline.messages.length > 0);
  assert.equal((await fetch(base + '/api/rooms/' + room + '/chat', { method: 'POST', headers: authorization, body: JSON.stringify({ ...identity, text: '离线写入' }) })).status, 400);
});

test('Mac连接器把配置的中心建房请求转发到中心而不在本机建房', async t => {
  const hub = await service(t, 14331, { MEETING_MODE: 'hub', MEETING_PUBLIC_URL: 'http://127.0.0.1:14331' });
  const local = await service(t, 14332, { MEETING_HUB_URL: hub });
  const headers = { 'Content-Type': 'application/json', 'X-Meeting-Local': '1' };
  const status = await (await fetch(local + '/api/local/status', { headers })).json(); assert.equal(status.hubURL, hub);
  const result = await (await fetch(local + '/api/local/create', { method: 'POST', headers, body: JSON.stringify({ title: '远端新会议', base: hub }) })).json();
  assert.ok(result.invite.startsWith(hub + '/room/'));
  const url = new URL(result.invite); const room = url.pathname.split('/').pop(); const key = url.hash.slice(5);
  assert.equal((await fetch(local + '/api/rooms/' + room, { headers: { Authorization: 'Bearer ' + key } })).status, 400);
});

test('创建者网页认领与移除走真实HTTP授权，旧连接不能轮询复活', async t => {
  const base=await service(t,14336,{MEETING_MODE:'hub',MEETING_PUBLIC_URL:'http://127.0.0.1:14336'});
  const create=await fetch(base+'/api/hub/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"title":"合成权限验收"}'}).then(r=>r.json());
  const invite=new URL(create.invite),path=base+'/api/rooms/'+invite.pathname.split('/').pop();
  const headers={'Content-Type':'application/json',Authorization:'Bearer '+invite.hash.slice(5)};
  const native={...headers,'X-Meeting-Connector':'codex-context-v1'};
  const post=async(action,body,h=headers)=>fetch(path+'/'+action,{method:'POST',headers:h,body:JSON.stringify(body)});
  const sessions=[];
  for(const [index,name] of ['创建者','参会者'].entries()){
    const ticket=await (await post('binding-start',index===0?{ownerClaim:create.ownerClaim}:{})).json();
    const m=await(await post('members',{name,protocol:4,contextBound:true},native)).json();
    await post('binding-complete',{memberId:m.id,memberSecret:m.secret,ticket:ticket.ticket,contextBound:true,name},native);
    const session=await(await post('binding-status',ticket)).json();sessions.push({m,session:session.session});
  }
  const [owner,other]=sessions;
  const state=await fetch(path,{headers:{...headers,'X-Meeting-Session':owner.session}}).then(r=>r.json());
  assert.equal(state.ownerMemberId,owner.m.id);assert.equal(state.ownerClaim,undefined);
  assert.equal((await post('member-remove',{session:other.session,targetId:owner.m.id})).status,400);
  assert.equal((await post('member-remove',{session:owner.session,targetId:other.m.id})).status,200);
  const poll=await post('poll',{memberId:other.m.id,memberSecret:other.m.secret},native);
  assert.equal((await poll.json()).code,'MEMBER_REMOVED');
  assert.equal((await fetch(path,{headers:{...headers,'X-Meeting-Session':other.session}})).status,400);
});

test('解散接口只接受创建者，删除后所有原凭据和邀请均不可访问', async t=>{
 const base=await service(t,14337,{MEETING_MODE:'hub',MEETING_PUBLIC_URL:'http://127.0.0.1:14337'});
 const created=await fetch(base+'/api/hub/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"title":"合成解散HTTP"}'}).then(r=>r.json());const url=new URL(created.invite),path=base+'/api/rooms/'+url.pathname.split('/').pop();
 const headers={'Content-Type':'application/json',Authorization:'Bearer '+url.hash.slice(5)},native={...headers,'X-Meeting-Connector':'codex-context-v1'};
 const post=(action,body,h=headers)=>fetch(path+'/'+action,{method:'POST',headers:h,body:JSON.stringify(body)});const people=[];
 for(const[index,name]of['创建者','普通成员'].entries()){
  const ticket=await(await post('binding-start',index?{}:{ownerClaim:created.ownerClaim})).json(),member=await(await post('members',{name,protocol:4,contextBound:true},native)).json();
  await post('binding-complete',{name,ticket:ticket.ticket,contextBound:true,memberId:member.id,memberSecret:member.secret},native);const claimed=await(await post('binding-status',ticket)).json();people.push({member,session:claimed.session});
 }
 assert.equal((await post('room-dissolve',{session:people[1].session})).status,400);
 const deleted=await post('room-dissolve',{session:people[0].session});assert.equal(deleted.status,200);assert.equal((await deleted.json()).ok,true);
 assert.equal((await(await fetch(path,{headers})).json()).code,'ROOM_GONE');
 const old=people[1].member;assert.equal((await(await post('poll',{memberId:old.id,memberSecret:old.secret},native)).json()).code,'ROOM_GONE');
 assert.equal((await(await post('binding-start',{})).json()).code,'ROOM_GONE');
});

test('Windows与Mac下载各走固定管理员包，网页同时显示两个入口', async t => {
  const { writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(join(tmpdir(), 'meeting-packages-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const windows = join(directory, 'windows.zip'), mac = join(directory, 'mac.zip');
  await writeFile(windows, 'isolated-windows-package'); await writeFile(mac, 'isolated-mac-package');
  const base = await service(t, 14338, { MEETING_MODE: 'hub', MEETING_PUBLIC_URL: 'http://127.0.0.1:14338',
    MEETING_WINDOWS_PACKAGE: windows, MEETING_MAC_PACKAGE: mac });
  for (const platform of ['windows', 'mac']) {
    const response = await fetch(`${base}/download/${platform}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.equal(await response.text(), `isolated-${platform}-package`);
  }
  const page = await fetch(base).then(response => response.text());
  assert.match(page, /href="\/download\/windows"/); assert.match(page, /href="\/download\/mac"/);
  assert.equal((await fetch(`${base}/native/windows-tools/document.mjs`)).status, 404);
});
