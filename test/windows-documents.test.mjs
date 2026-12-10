import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const helper = fileURLToPath(new URL('../native/windows-tools/document.mjs', import.meta.url));

// 使用实际转换库验证中文往返和二进制签名，不能只模拟成功返回。
test('Windows文档工具生成中文Word/PDF/PNG并提取正文', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'meeting-windows-doc-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'source.md');
  await writeFile(input, '# 跨平台会议\n\n结论：Windows和Mac共同评审。\n\n## 下一步\n\n核验接口及日志。');
  const env = { ...process.env, MEETING_DOCUMENT_FONT: fileURLToPath(new URL('../native/windows-tools/NotoSansCJKsc-Regular.otf', import.meta.url)) };
  for (const format of ['docx', 'pdf']) {
    const output = join(directory, `会议纪要.${format}`);
    await exec(process.execPath, [helper, format, input, output], { env });
    const { stdout } = await exec(process.execPath, [helper, `${format}-text`, output], { env });
    assert.match(stdout, /Windows和Mac共同评审/);
    const bytes = await readFile(output);
    assert.ok(format === 'docx' ? bytes.subarray(0, 2).toString() === 'PK' : bytes.subarray(0, 5).toString() === '%PDF-');
  }
  const svg = join(directory, 'image.svg'), png = join(directory, 'image.png');
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200"><text x="20" y="60" font-size="28">跨平台会议</text></svg>');
  await exec(process.execPath, [helper, 'png', svg, png], { env });
  assert.equal((await readFile(png)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await writeFile(svg, '<svg><image href="file:///secret"/></svg>');
  await assert.rejects(exec(process.execPath, [helper, 'png', svg, png], { env }), /外部资源|活动内容/);
});
