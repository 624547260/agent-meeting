import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileStore, validName } from '../lib/files.mjs';

test('拒绝穿越、隐藏文件、可执行文件及不支持格式', () => {
  for (const name of ['../a.md', '/tmp/a.pdf', '.env', 'a.sh', 'a.html', 'a\\b.md'])
    assert.throws(() => validName(name));
  assert.equal(validName('会议纪要.docx'), '会议纪要.docx');
});

test('文件保存后可校验读取，哈希不匹配与软链接均拒绝', async t => {
  const base = await mkdtemp(join(tmpdir(), 'meeting-files-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const store = new FileStore(base); const bytes = Buffer.from('会议测试资料');
  const meta = await store.put('room-a', { name: '资料.md', kind: 'upload' }, bytes);
  assert.deepEqual(await store.read('room-a', meta), bytes);
  await assert.rejects(store.put('room-a', { ...meta, sha256: 'bad' }, bytes), /校验/);
  const folder = await store.folder('room-b', 'uploads');
  await symlink(await store.path('room-a', meta), join(folder, `${meta.id}-${meta.name}`));
  await assert.rejects(store.read('room-b', meta), /符号链接/);
});

test('空文件与伪装图片不会被当作有效附件', async t => {
  const base = await mkdtemp(join(tmpdir(), 'meeting-files-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const store = new FileStore(base);
  await assert.rejects(store.put('room', { name: '空.md' }, Buffer.alloc(0)), /空文件/);
  await assert.rejects(store.put('room', { name: '假.png' }, Buffer.from('not png')), /格式/);
});
