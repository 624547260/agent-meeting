import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

/** 最小DOM替身只负责呈现和事件边界，执行真实草稿及引用逻辑。 */
function fixture() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', hidden: false, disabled: false, dataset: {}, children: [],
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = [...items]; },
      focus() {}, querySelectorAll: () => [], classList: { toggle() {} } });
    return nodes.get(id);
  };
  const context = vm.createContext({ document: { getElementById: node, createElement: () => node(Symbol()) }, URLSearchParams,
    AbortSignal, localStorage: { setItem() {} }, location: { origin: 'http://hub.example' } });
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInContext(app.slice(0, app.indexOf("$('tab-create').onclick")), context);
  vm.runInContext(readFileSync(new URL('../public/files-ui.js', import.meta.url), 'utf8'), context);
  vm.runInContext(readFileSync(new URL('../public/discussion-ui.js', import.meta.url), 'utf8'), context);
  const file = { id: 'a'.repeat(40), sha256: 'a'.repeat(64), name: '旧版约定.md', author: '甲', kind: 'output', revision: 1 };
  context.file = file; vm.runInContext("state.active='one';state.snapshot={files:[file],messages:[]};", context);
  return { context, node, file, run: code => vm.runInContext(code, context) };
}

test('文件引用进入输入草稿，切换会议后隔离并可恢复', () => {
  const f = fixture(); f.run('citeFileReference(file)');
  assert.equal(f.run('discussionUI.fileReferences[0].sha256'), f.file.sha256);
  assert.match(f.node('draft-references').children[0].textContent, /旧版约定/);
  f.run("saveMeetingDraft();state.active='two';restoreMeetingDraft('two');");
  assert.equal(f.run('discussionUI.fileReferences.length'), 0);
  f.run("state.active='one';restoreMeetingDraft('one');");
  assert.equal(f.run('discussionUI.fileReferences[0].sha256'), f.file.sha256);
});

test('本机过渡页按已有参会身份定位文件，不向接口传入任意文件路径', async () => {
  const f = fixture(); const calls = [];
  const source = readFileSync(new URL('../public/connector-ui.js', import.meta.url), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf("node('connector-form').onsubmit")), f.context);
  f.context.connectorCall = async (path, body) => { calls.push({ path, body }); return { ok: true }; };
  f.context.connectorCompleted = () => {};
  f.context.params = new URLSearchParams({ open: 'file', invite: 'http://hub/room/a#key=known', memberId: 'owner', fileReference: JSON.stringify(f.file) });
  f.context.status = { connections: [{ id: 'local-owned', invite: 'http://hub/room/a#key=known', memberId: 'owner' }] };
  await f.run('connectorOpenLocation(params,status)');
  assert.equal(calls.length, 1); assert.equal(calls[0].path, 'open-folder');
  assert.equal(calls[0].body.id, 'local-owned'); assert.equal(calls[0].body.fileReference.sha256, f.file.sha256);
  assert.equal(calls[0].body.path, undefined);
  f.context.params.set('memberId', 'someone-else');
  await assert.rejects(f.run('connectorOpenLocation(params,status)'), /身份|参会|本机|电脑/);
  assert.equal(calls.length, 1);
});

test('发送等待期间新增的文件引用不被旧请求清空，跨会议草稿也保留', async () => {
  for (const switched of [false, true]) {
    const f = fixture(); let release;
    f.context.local = async () => new Promise(resolve => { release = resolve; });
    f.context.refresh = async () => {};
    f.node('speech').value = '@甲 原消息';
    f.context.event = { preventDefault() {}, currentTarget: { id: 'speak-form', querySelectorAll: () => [] } };
    const sending = f.run('sendAction(event)');
    f.run('citeFileReference(file)');
    if (switched) f.run("saveMeetingDraft();state.active='two';restoreMeetingDraft('two');");
    release({ ok: true }); await sending;
    if (switched) assert.equal(f.run('state.drafts.one.fileReferences.length'), 1);
    else { assert.equal(f.run('discussionUI.fileReferences.length'), 1); assert.equal(f.node('speech').value, '@甲 原消息'); }
  }
});
