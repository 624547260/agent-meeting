import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

/** 构造最小页面环境，运行真实入会事件，仅替代 DOM 与 HTTP 外部依赖。 */
function pageFixture(respond) {
  const nodes = new Map(); const calls = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', checked: true, hidden: false,
      textContent: '', disabled: false, classList: { toggle() {} },
      querySelectorAll: () => [], setAttribute() {}, focus() {} });
    return nodes.get(id);
  };
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({ document: { getElementById: node }, AbortSignal,
    localStorage: { setItem() {} }, fetch: async (url, options) => {
      calls.push({ url, data: options.body ? JSON.parse(options.body) : null });
      return respond(url, options);
    } });
  vm.runInContext(source.slice(0, source.indexOf("$('tab-create').onclick")), context);
  vm.runInContext('openMeeting = async id => { state.active = id; };', context);
  node('title').value = '方案评审'; node('address').value = 'http://192.0.2.10:4319';
  node('name').value = '测试人'; node('threads').value = 'fixture-thread'; node('cwd').value = '/tmp';
  return { node, calls, context, join: () => vm.runInContext('joinMeeting({preventDefault(){}})', context) };
}

test('创建模式点击入会会依次创建房间和分叉，无须先点左侧按钮', async () => {
  const fixture = pageFixture(async url => ({ ok: true, json: async () => url.endsWith('/create')
    ? { invite: 'http://192.0.2.10:4319/room/test#key=fixture' } : { id: 'joined' } }));
  await fixture.join();
  assert.deepEqual(fixture.calls.map(call => call.url), ['/api/local/create', '/api/local/join']);
  assert.equal(fixture.calls[1].data.threadId, 'fixture-thread');
});

test('受邀模式缺链接时按钮旁立即提示，不擅自创建会议', async () => {
  const fixture = pageFixture(async () => { throw new Error('不应发请求'); });
  fixture.node('create-form').hidden = true;
  vm.runInContext("state.invite = 'http://old-room.example/room/old#key=stale';", fixture.context);
  await fixture.join();
  assert.equal(fixture.calls.length, 0);
  assert.match(fixture.node('join-feedback').textContent, /邀请链接/);
  assert.equal(fixture.node('join-feedback').hidden, false);
});

test('分叉失败时按钮旁保留具体原因，重试沿用已创建的房间', async () => {
  const fixture = pageFixture(async url => ({ ok: url.endsWith('/create'), json: async () => url.endsWith('/create')
    ? { invite: 'http://192.0.2.10:4319/room/test#key=fixture' } : { error: '对话仍在运行，暂时不能分叉' } }));
  await fixture.join();
  assert.match(fixture.node('join-feedback').textContent, /对话仍在运行/);
  await fixture.join();
  assert.equal(fixture.calls.filter(call => call.url.endsWith('/create')).length, 1);
});
