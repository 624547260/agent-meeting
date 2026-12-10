import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Connector } from '../lib/connector.mjs';
import { MeetingFiles } from '../lib/meeting-files.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('任务已领取后即使附件同步失败，也进入可回报结果的执行流程', async t => {
  const rpc = new EventEmitter(); rpc.close = () => {};
  const connector = new Connector(rpc); t.after(() => connector.close());
  const connection = { id: 'test', busy: false }; let executed = false;
  connector.action = async () => ({ task: { id: 'task' }, files: [{ id: 'file' }] });
  connector.files.sync = async () => { throw new Error('附件下载失败'); };
  connector.run = async () => { executed = true; };
  await connector.tick(connection);
  assert.equal(executed, true);
});

test('单个文档不能提取文字时记录原因，不阻断会议及其他文件同步', async t => {
  const base = await mkdtemp(join(tmpdir(), 'meeting-unreadable-file-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const files = new MeetingFiles(base); const connection = { room: 'test-room' };
  const meta = await files.store.put(connection.room, { name: '无法解析.pdf' }, Buffer.from('%PDF-broken'));
  await files.sync(connection, [meta]);
  const extracted = await readFile(join(await files.store.folder(connection.room, 'tmp'), `${meta.id}.txt`), 'utf8');
  assert.match(extracted, /无法提取|提取失败/);
});

test('停止信号实际调用正确回合的interrupt，重复信号不重复调用', async t => {
  const rpc = new EventEmitter(); rpc.start = async () => {}; rpc.close = () => {};
  let interrupts = 0;
  rpc.call = async (method, params) => {
    if (method === 'turn/start') {
      queueMicrotask(() => rpc.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } }));
      return { turn: { id: 'turn' } };
    }
    if (method === 'turn/interrupt') {
      interrupts++; assert.equal(params.threadId, 'thread'); assert.equal(params.turnId, 'turn');
      rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'interrupted' } } });
    }
    return {};
  };
  const connector = new Connector(rpc); t.after(() => connector.close());
  const connection = { threadId: 'thread', currentTaskId: 'task' };
  const answer = assert.rejects(connector.answer(connection, '不会调用真实模型'), /取消|失败/);
  await new Promise(resolve => setImmediate(resolve));
  await connector.handleCancellation(connection, ['task']);
  await connector.handleCancellation(connection, ['task']); await answer;
  assert.equal(interrupts, 1);
});


test('即使会议网络断开，本机仍按讨论截止时间中断回合', async t => {
  const rpc=new EventEmitter();rpc.start=async()=>{};rpc.close=()=>{};
  let interrupted=0;
  rpc.call=async(method)=>{
    if(method==='turn/start')return {turn:{id:'local-deadline-turn'}};
    if(method==='turn/interrupt')interrupted++;
    return {};
  };
  const connector=new Connector(rpc);t.after(()=>connector.close());
  const connection={threadId:'local-thread',currentTaskId:'deadline-task'};
  await assert.rejects(connector.answer(connection,'合成测试',Date.now()+25),/总时限/);
  assert.equal(interrupted,1);
  assert.ok(connector.cancelled(connection));
});


test('旧回合截止后迟到失败不得清空新回合ID', async t => {
  const rpc=new EventEmitter();rpc.start=async()=>{};rpc.close=()=>{};let rejectStart;
  rpc.call=async method=>method==='turn/start'?new Promise((resolve,reject)=>{rejectStart=reject;}):{};
  const connector=new Connector(rpc);t.after(()=>connector.close());
  const connection={threadId:'thread',currentTaskId:'old'};
  await assert.rejects(connector.answer(connection,'旧任务',Date.now()+20),/总时限/);
  connection.currentTaskId='new';connection.currentTurnId='new-turn';
  rejectStart(new Error('旧请求迟到失败'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(connection.currentTurnId,'new-turn');
});

test('自动讨论回合不会在旧8分钟提前中断，20分钟硬截止仍会中断',async t=>{
 const rpc=new EventEmitter();rpc.start=async()=>{};rpc.close=()=>{};let interrupted=0;
 rpc.call=async method=>{if(method==='turn/start')return{turn:{id:'twenty-minute'}};if(method==='turn/interrupt')interrupted++;return{};};
 const connector=new Connector(rpc);t.after(()=>connector.close());
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const pending=assert.rejects(connector.answer({threadId:'synthetic',currentTaskId:'twenty'},'合成时限测试',Date.now()+1200000),/总时限/);
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(480001);assert.equal(interrupted,0);
 t.mock.timers.tick(719999);await pending;assert.equal(interrupted,1);
});

test('升级停止先禁止新轮询，在途同步或回答时拒绝停止并恢复接任务',async t=>{
 const rpc=new EventEmitter();rpc.close=()=>{};const connector=new Connector(rpc);t.after(()=>connector.close());const c={id:'stop-race',controlInFlight:true,busy:false};connector.connections.set(c.id,c);
 assert.throws(()=>connector.prepareStop(),/同步|等待/);assert.equal(connector.stopping,false);c.controlInFlight=false;connector.prepareStop();let received=false;connector.action=async()=>{received=true;return{task:{id:'late'}};};await connector.tick(c);connector.poll();assert.equal(received,false);
});
