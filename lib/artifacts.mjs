import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeSvg, validName } from './files.mjs';

const exec = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** 调用固定系统程序，不拼接shell命令；限制时间和标准输出体积。 */
export async function tool(binary, args) {
  try { return await exec(binary, args, { timeout: 60000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }); }
  catch (error) { throw new Error(`文档处理失败：${String(error.stderr || error.message).slice(0, 400)}`); }
}

/** 选择已打包的当前芯片文档工具，不在用户电脑临时编译。 */
export function documentTool() { return join(root, 'bin', `document-tool-${process.arch}`); }

/** Windows转换在受限内存的独立Node进程执行，不调用Office或系统脚本。 */
function windowsDocument(operation, args) {
  return tool(process.execPath, ['--max-old-space-size=384', join(root, 'native', 'windows-tools', 'document.mjs'), operation, ...args]);
}

/** 转义用户内容，禁止文档HTML加载脚本或外部资源。 */
function escape(value) { return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }

/** 将Markdown正文变为简单、可编辑的Word标题与段落。 */
function html(content) {
  const blocks = content.split('\n').map(line => {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) return `<h${heading[1].length}>${escape(heading[2])}</h${heading[1].length}>`;
    return `<p>${escape(line) || '&nbsp;'}</p>`;
  }).join('\n');
  return `<html><head><meta charset="utf-8"><style>body{font-family:'Heiti SC',sans-serif;font-size:12pt}h1{font-size:23pt}h2{font-size:17pt}p{line-height:1.6}</style></head><body>${blocks}</body></html>`;
}

/** 在会议临时目录转换结构化产物，最终结果由文件存储模块校验。 */
export async function buildArtifact(item, temporary) {
  if (!item || typeof item.content !== 'string' || !item.content.trim() || item.content.length > 150000)
    throw new Error('生成文件缺少正文或正文超过限制');
  if (!['md', 'docx', 'pdf', 'png', 'svg'].includes(item.format)) throw new Error('不支持的输出格式');
  const name = validName(`${String(item.name || '会议产物').replace(/\.[^.]+$/, '')}.${item.format}`);
  const directory = await mkdtemp(join(temporary, 'artifact-'));
  const output = join(directory, name);
  if (item.format === 'md') await writeFile(output, item.content, { mode: 0o600 });
  if (item.format === 'svg' || item.format === 'png') await buildImage(item, directory, output);
  if (item.format === 'docx') {
    if (process.platform === 'win32') {
      const input = join(directory, 'source.md'); await writeFile(input, item.content, { mode: 0o600 });
      await windowsDocument('docx', [input, output]);
    } else {
      const input = join(directory, 'source.html'); await writeFile(input, html(item.content), { mode: 0o600 });
      await tool('/usr/bin/textutil', ['-convert', 'docx', '-format', 'html', '-output', output, input]);
    }
  }
  if (item.format === 'pdf') {
    const input = join(directory, 'source.md'); await writeFile(input, item.content, { mode: 0o600 });
    if (process.platform === 'win32') await windowsDocument('pdf', [input, output]);
    else await tool(documentTool(), ['pdf', input, output]);
  }
  return { name, bytes: await readFile(output) };
}

/** 只渲染静态SVG，PNG为真实栅格图片，不将任意HTML交给系统渲染。 */
async function buildImage(item, directory, output) {
  const svg = safeSvg(item.content);
  const input = item.format === 'svg' ? output : join(directory, 'source.svg');
  await writeFile(input, svg, { mode: 0o600 });
  if (item.format === 'png') {
    if (process.platform === 'win32') await windowsDocument('png', [input, output]);
    else await tool('/usr/bin/sips', ['-s', 'format', 'png', input, '--out', output]);
  }
}

/** 为上传文件提取可读文字；不执行文件内任何脚本或宏。 */
export async function extractText(path) {
  const ext = extname(path).toLowerCase();
  if (ext === '.docx') return (await (process.platform === 'win32' ? windowsDocument('docx-text', [path])
    : tool('/usr/bin/textutil', ['-convert', 'txt', '-stdout', path]))).stdout.slice(0, 150000);
  if (ext === '.pdf') return (await (process.platform === 'win32' ? windowsDocument('pdf-text', [path])
    : tool(documentTool(), ['pdf-text', path]))).stdout.slice(0, 150000);
  if (['.md', '.txt', '.json', '.csv', '.log'].includes(ext)) return (await readFile(path, 'utf8')).slice(0, 150000);
  return '';
}

export const OUTPUT_SCHEMA = { type: 'object', additionalProperties: false, required: ['answer', 'files', 'referenceIds', 'discussion'], properties: {
  referenceIds: { type: 'array', items: { type: 'string' } },
  discussion: { type: 'object', additionalProperties: false, required: ['clarity', 'reason', 'shouldReply', 'relevanceReason'], properties: {
    shouldReply: { type: 'boolean' }, relevanceReason: { type: 'string' },
    clarity: { type: 'integer', minimum: 0, maximum: 100 }, reason: { type: 'string' },
  } },
  answer: { type: 'string' }, files: { type: 'array', items: { type: 'object', additionalProperties: false,
    required: ['name', 'format', 'content'], properties: { name: { type: 'string' },
      format: { type: 'string', enum: ['md', 'docx', 'pdf', 'png', 'svg'] }, content: { type: 'string' } } } },
} };
