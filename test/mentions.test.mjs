import test from 'node:test';
import assert from 'node:assert/strict';
import { mentions } from '../lib/mentions.mjs';

const members = [{ id: 'a', name: 'alice' }, { id: 'b', name: 'json' }, { id: 'c', name: 'alice2' }];
test('没有点名或只有邮箱时不调用模型', () => {
  assert.deepEqual(mentions('普通讨论 test@alice.com', members), []);
});
test('按完整姓名点名，去重且支持多人和中文标点', () => {
  assert.deepEqual(mentions('@alice2 @json，请看 @json', members), ['c', 'b']);
  assert.deepEqual(mentions('@alice 的 Codex 请回答', members), ['a']);
});
test('未知点名给出错误，避免用户以为已经呼叫', () => {
  assert.throws(() => mentions('@nobody 请回答', members), /未找到/);
});
