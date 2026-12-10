import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceIds, referenceChain, contextPacket } from '../lib/references.mjs';

const messages = [{ id: 'a', author: '甲', kind: 'human', text: '原始问题', referenceIds: [] },
  { id: 'b', author: '乙的Codex', kind: 'ai', text: '回应原始问题', referenceIds: ['a'] },
  { id: 'c', author: '甲', kind: 'human', text: '继续引用', referenceIds: ['b'] }];

test('引用仅接受本房间已有消息，去重且限制数量', () => {
  assert.deepEqual(referenceIds(messages, ['b', 'b']), ['b']);
  assert.throws(() => referenceIds(messages, ['other-room']), /不存在/);
  assert.throws(() => referenceIds(messages, 'a'), /数组/);
  assert.throws(() => referenceIds(messages, Array(11).fill('a')), /10/);
});

test('多层引用保留每个原作者与原文且不会重复展开', () => {
  assert.deepEqual(referenceChain(messages, ['c', 'a']).map(item => item.id), ['c', 'a', 'b']);
  const chain = referenceChain(messages, ['c']);
  assert.equal(chain.find(item => item.id === 'a').text, '原始问题');
});

test('长消息不破坏JSON，所有未内联原文都明确标记并保留完整档案', () => {
  const history = [...messages, { id: 'long', author: '乙', kind: 'human', text: '长'.repeat(70000), referenceIds: ['c'] }];
  const packet = contextPacket(history, ['long']);
  assert.equal(packet.archive.messages.at(-1).text.length, 70000);
  assert.ok(packet.preview.omittedRecentIds.includes('long'));
  assert.ok(packet.preview.references.some(item => item.id === 'long' && item.text.length === 70000));
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(packet.preview)));
});
