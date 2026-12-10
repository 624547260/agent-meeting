import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

/** 执行真实浏览器适配函数，只替代存储与HTTP边界。 */
function fixture() {
  const storage = new Map(); const requests = [];
  const context = vm.createContext({ URL, URLSearchParams, AbortSignal, location: { origin: 'http://hub.example:4319' },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    notice() {}, fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ title: '已授权会议' }) }; } });
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'); const start = app.indexOf('/** 安全读取');
  if (start >= 0) vm.runInContext(app.slice(start, app.indexOf('/** 显示可读错误')), context);
  vm.runInContext(readFileSync(new URL('../public/web-workspace.js', import.meta.url), 'utf8'), context);
  return { storage, requests, context, run: code => vm.runInContext(code, context) };
}

test('网页仅导入当前中心的完整邀请，不导入跨站或缺少密钥的地址', () => {
  const f = fixture();
  assert.throws(() => f.run("webInvite('http://other.example/room/a#key=12345678901234567890')"), /其他会议中心/);
  assert.throws(() => f.run("webInvite('http://hub.example:4319/room/a')"), /不完整/);
  assert.equal(f.run("webInvite('http://hub.example:4319/room/a#key=12345678901234567890').id"), 'a');
});

test('导入错误密钥失败，不覆盖已保存的正确邀请', async () => {
  const f = fixture(); const original = 'http://hub.example:4319/room/a#key=12345678901234567890';
  f.run(`rememberWebRoom('${original}','主题')`);
  f.context.fetch = async () => ({ ok: false, json: async () => ({ error: '邀请无效' }) });
  f.context.$ = () => ({ value: 'http://hub.example:4319/room/a#key=wrong-secret-1234567890' });
  f.context.operation = async (form, action) => action();
  await assert.rejects(f.run('joinWebInvite({preventDefault(){},currentTarget:{}})'), /邀请无效/);
  assert.equal(f.run('webUI.rooms[0].invite'), original);
  assert.equal(JSON.parse(f.storage.get('meeting-web-rooms'))[0].invite, original);
});

test('浏览器禁止本地存储时仍可初始化并在当前页保留会议', () => {
  const f = fixture();
  f.context.localStorage = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); } };
  assert.doesNotThrow(() => f.run('loadWebRooms()'));
  f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','当前页会议')");
  assert.equal(f.run('webUI.rooms.length'), 1);
});

test('绑定期间临时断网不丢失claim，恢复后仍可继续自动入会', async () => {
  const f = fixture(); f.context.state = { active: 'a' };
  f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','主题');webUI.rooms[0].pendingBinding={ticket:'ticket',claim:'claim',expiresAt:Date.now()+60000};");
  f.context.fetch = async () => { throw new TypeError('fetch failed'); };
  await f.run("claimWebBinding('a')");
  assert.equal(f.run('webUI.rooms[0].pendingBinding.claim'), 'claim');
});

test('刷新恢复此浏览器已授权的会议并去重，损坏存储不崩溃', () => {
  const f = fixture(); f.storage.set('meeting-web-rooms', 'bad-json'); f.run('loadWebRooms()');
  assert.equal(f.run('webUI.rooms.length'), 0);
  f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','主题');rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','新主题');loadWebRooms()");
  assert.equal(f.run('webUI.rooms.length'), 1); assert.equal(f.run('webUI.rooms[0].title'), '新主题');
});

test('网页共享请求只用同源房间接口，密钥在请求头且不请求本机私有接口', async () => {
  const f = fixture(); f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','主题')");
  await f.run("webLocal('state?id=a')");
  assert.equal(f.requests[0].url, '/api/rooms/a');
  assert.equal(f.requests[0].options.headers.Authorization, 'Bearer 12345678901234567890');
  assert.doesNotMatch(f.requests[0].url, /123456|localhost|api\/local/);
});

test('退出从收藏和持久化列表移除，保留其他会议，重新打开邀请可再次加入', async () => {
  const f=fixture();f.context.state={active:'b',connections:[{id:'a'},{id:'b'}],drafts:{a:{text:'旧草稿'},b:{text:'保留'}}};f.context.renderRoomList=()=>{};
  f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','退出会议');rememberWebRoom('http://hub.example:4319/room/b#key=12345678901234567890','保留会议')");
  await f.run("forgetWebRoom('a')");f.run('loadWebRooms()');assert.equal(f.run('webUI.rooms.length'),1);assert.equal(f.run('webUI.rooms[0].id'),'b');assert.equal(f.context.state.active,'b');assert.equal(f.context.state.drafts.a,undefined);
  f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','重新入会')");assert.equal(f.run('webUI.rooms.length'),2);assert.equal(f.run("webRoom('a').session"),undefined);
});
test('本机退出导致网页身份失效时移除左侧会议并回首页，临时网络失败不移除',async()=>{
 const f=fixture();f.context.state={active:'a',connections:[{id:'a'}],drafts:{}};let returned=false;
 f.context.renderRoomList=()=>{};f.context.webHome=async()=>{returned=true;f.context.state.active=null;};
 f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','会议');webRoom('a').session={token:'test'}");
 f.context.fetch=async()=>{throw new TypeError('fetch failed');};await assert.rejects(f.run("webLocal('state?id=a')"),/fetch failed/);assert.equal(f.run('webUI.rooms.length'),1);
 f.context.fetch=async()=>({ok:false,json:async()=>({error:'Codex绑定身份已失效，请重新连接'})});
 await assert.rejects(f.run("webLocal('state?id=a')"),/已失效/);assert.equal(f.run('webUI.rooms.length'),0);assert.ok(returned);
});
test('会议解散的明确失效码会清理收藏，不能作为临时离线保留',async()=>{
 const f=fixture();f.context.state={active:'a',connections:[{id:'a'}],drafts:{}};f.context.renderRoomList=()=>{};f.context.webHome=async()=>{f.context.state.active=null;};
 f.run("rememberWebRoom('http://hub.example:4319/room/a#key=12345678901234567890','解散测试');webRoom('a').session={token:'test'}");
 f.context.fetch=async()=>({ok:false,json:async()=>({error:'会议已解散',code:'ROOM_GONE'})});await assert.rejects(f.run("webLocal('state?id=a')"),/已解散/);assert.equal(f.run('webUI.rooms.length'),0);assert.equal(f.context.state.active,null);
});

test('下载入口按Windows/Mac识别，移动设备与未知平台保留两种选择', () => {
  for (const [navigator, expected] of [
    [{ userAgentData: { platform: 'Windows' } }, 'windows'],
    [{ platform: 'Win32', userAgent: 'Mozilla/5.0 Windows NT 10.0' }, 'windows'],
    [{ userAgentData: { platform: 'macOS' } }, 'mac'],
    [{ platform: 'MacIntel', userAgent: 'Mozilla/5.0 Macintosh', maxTouchPoints: 0 }, 'mac'],
    [{ platform: 'MacIntel', userAgent: 'Mozilla/5.0 Macintosh', maxTouchPoints: 5 }, null],
    [{ platform: 'Linux arm', userAgent: 'Mozilla/5.0 Android' }, null],
    [{}, null],
  ]) {
    const f = fixture(); f.context.navigator = navigator;
    const links = ['windows', 'mac'].map(platform => ({ hidden: false, getAttribute: () => `/download/${platform}` }));
    f.context.document = { querySelectorAll: () => links };
    f.run('updateWebDownloads()');
    assert.deepEqual(links.map(link => link.hidden), expected === 'windows' ? [false, true] : expected === 'mac' ? [true, false] : [false, false]);
  }
});
