import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildArtifact, extractText, tool } from '../lib/artifacts.mjs';
import { safeSvg } from '../lib/files.mjs';

test('生成真实中文Word、PDF、Markdown，文字可再提取', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'meeting-documents-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const content = '# 方案评审会议\n\n结论：先验证日志时序。\n\n## 待办\n\n负责人：张三。';
  for (const format of ['md', 'docx', 'pdf']) {
    const output = await buildArtifact({ name: '会议纪要', format, content }, folder);
    const path = join(folder, output.name); await writeFile(path, output.bytes);
    assert.ok(output.bytes.length > 30);
    assert.ok((await extractText(path)).includes('先验证日志时序'));
    if (format === 'docx') assert.ok((await tool('/usr/bin/unzip', ['-p', path, 'word/document.xml'])).stdout.includes('Heiti SC'));
  }
});

test('PNG为真实图片，SVG拒绝外部引用及活动内容', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'meeting-image-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const output = await buildArtifact({ name: '流程示意图', format: 'png',
    content: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#eff4e5"/><text x="30" y="100" font-size="30">会议流程</text></svg>' }, folder);
  assert.ok(output.bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  assert.throws(() => safeSvg('<svg><script>alert(1)</script></svg>'));
  assert.throws(() => safeSvg('<svg><image href="file:///etc/passwd"/></svg>'));
});
