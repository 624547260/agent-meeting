import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

/** 仅替代浏览器和网络边界，执行生产页面的数据切换逻辑。 */
function fixture() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', hidden: false, textContent: '',
      children: [], append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = [...children]; }, focus() {},
      setRangeText(value) { this.value += value; },
      querySelectorAll: () => [], classList: { toggle() {} } });
    return nodes.get(id);
  };
  const context = vm.createContext({ document: { getElementById: node, createElement: () => node(Symbol()) }, AbortSignal,
    localStorage: { setItem() {} } });
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf("$('tab-create').onclick")), context);
  vm.runInContext(`var rendered = []; var requests = []; var resets = 0;
    local = () => new Promise(resolve => requests.push(resolve));
    var actualRenderMeeting = renderMeeting;
    renderMeeting = room => rendered.push(room.title);
    var discussionUI = {references:['old-ref']};
    resetReferences = () => {resets++;discussionUI.references=[];};
    state.active = 'old';`, context);
  return { context, node, run: code => vm.runInContext(code, context) };
}

test('旧会议轮询迟到不能覆盖切换后的会议', async () => {
  const f = fixture(); const first = f.run('refresh()');
  f.run("state.active='new'; state.snapshot=null; requests[0]({title:'旧会议'});");
  await first;
  assert.equal(f.run('state.snapshot'), null);
  assert.equal(f.run('rendered.length'), 0);
});

test('恢复会议草稿后，加载到原消息时重新显示保留的引用', () => {
  const f = fixture();
  const source = readFileSync(new URL('../public/discussion-ui.js', import.meta.url), 'utf8');
  const render = source.slice(source.indexOf('function renderDraftReferences()'), source.indexOf('/** 把已保存引用'));
  vm.runInContext(render, f.context);
  f.run(`renderMembers=()=>{};renderMessages=()=>{};renderFiles=()=>{};renderDiscussion=()=>{};renderShell=()=>{};
    state.snapshot=null;state.drafts.old={text:'草稿',references:['quote']};restoreMeetingDraft('old');
    state.snapshot={title:'会议',members:[],messages:[{id:'quote',author:'甲',text:'被引用原文'}],files:[]};
    actualRenderMeeting(state.snapshot);`);
  assert.equal(f.node('draft-references').children.length, 1);
  assert.match(f.node('draft-references').children[0].textContent, /被引用原文/);
});

test('按钮插入@姓名后立即更新发送可用状态', () => {
  const f = fixture();
  vm.runInContext(readFileSync(new URL('../public/files-ui.js', import.meta.url), 'utf8'), f.context);
  const shell = readFileSync(new URL('../public/chat-shell.js', import.meta.url), 'utf8');
  vm.runInContext(shell, f.context);
  f.node('send-message').disabled = true; f.node('mention-menu').hidden = true;
  f.run('state.snapshot={};');
  f.run("insertMention('甲')");
  assert.equal(f.node('send-message').disabled, false);
});

test('新会议刷新不被旧会议在途请求阻塞', async () => {
  const f = fixture(); const first = f.run('refresh()');
  f.run("state.active='new'"); const second = f.run('refresh()');
  assert.equal(f.run('requests.length'), 2);
  f.run("requests[1]({title:'新会议'});requests[0]({title:'旧会议'});");
  await Promise.all([first, second]);
  assert.equal(f.run('state.snapshot.title'), '新会议');
});

test('发送期间切换会议不会清空新会议草稿与引用', async () => {
  const f = fixture(); f.node('speech').value = '旧会议问题';
  f.run('refresh = async () => {};');
  const sent = f.run("sendAction({preventDefault(){},currentTarget:document.getElementById('speak-form')})");
  f.run("state.active='new';discussionUI.references=['new-ref'];");
  f.node('speech').value = '新会议草稿'; f.run('requests[0]({ok:true})'); await sent;
  assert.equal(f.node('speech').value, '新会议草稿');
  assert.equal(f.run('discussionUI.references[0]'), 'new-ref');
});

test('新会议状态未返回时，先清除旧成员文件和停止入口', async () => {
  const f = fixture();
  f.run(`var openingStates=[];renderMeeting=room=>openingStates.push(room);
    renderDraftReferences=()=>{};renderShell=()=>{};
    state.snapshot={title:'旧会议',discussion:{status:'running'}};`);
  const opened = f.run("openMeeting('new')");
  f.run("requests[0]({connections:[{id:'new',name:'甲',title:'新会议'}]})");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.run('openingStates.length'), 1);
  assert.equal(f.run('openingStates[0].discussion'), null);
  assert.equal(f.run('openingStates[0].members.length'), 0);
  assert.equal(f.run('openingStates[0].files.length'), 0);
  f.run("requests[1]({title:'新会议'})"); await opened;
});

test('网页从邀请房间切换会议时同步地址，刷新不会返回旧会议', async () => {
  const f = fixture(); f.context.URL = URL;
  f.run(`state.web=true;var lastURL='/room/old#key=old';var history={replaceState(a,b,url){lastURL=url;}};
    renderDraftReferences=()=>{};renderShell=()=>{};`);
  const opened = f.run("openMeeting('new')");
  f.run("requests[0]({connections:[{id:'new',name:'甲',title:'新会议',invite:'http://hub.example/room/new#key=12345678901234567890'}]})");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.run('lastURL'), '/room/new#key=12345678901234567890');
  f.run("requests[1]({title:'新会议'})"); await opened;
});
