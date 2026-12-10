import { readFile, writeFile, stat } from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { finished } from 'node:stream/promises';
import { safeSvg } from '../../lib/files.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const fontFile = process.env.MEETING_DOCUMENT_FONT || join(directory, 'NotoSansCJKsc-Regular.otf');
const fontName = 'Noto Sans CJK SC';

/** 输入文件必须存在且不超过会议单文件上限；正文另外限制长度。 */
async function inputFile(path, text = false) {
  if (typeof path !== 'string' || !path) throw new Error('缺少输入文件');
  const info = await stat(path);
  if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new Error('输入文件无效或超过20MB');
  const bytes = await readFile(path);
  if (!text) return bytes;
  const content = bytes.toString('utf8');
  if (!content.trim() || content.length > 150000) throw new Error('文档正文为空或超过限制');
  return content;
}

/** 仅解析基本Markdown标题，正文保持可编辑文本，不执行HTML。 */
function paragraphs(content) {
  return content.split('\n').map(line => {
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    return { text: match ? match[2] : line, level: match ? match[1].length : 0 };
  });
}

/** 使用标准OpenXML生成真实Word，不要求安装Office。 */
async function writeDocx(input, output) {
  const { Document, Paragraph, TextRun, Packer, HeadingLevel } = await import('docx');
  const content = await inputFile(input, true);
  const levels = [undefined, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const doc = new Document({ styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 24 } } } },
    sections: [{ children: paragraphs(content).map(item => new Paragraph({ heading: levels[item.level],
      spacing: { after: item.level ? 180 : 100 }, children: [new TextRun({ text: item.text, font: 'Microsoft YaHei',
        bold: !!item.level, size: item.level === 1 ? 44 : item.level ? 32 : 24 })] })) }] });
  await writeFile(output, await Packer.toBuffer(doc), { mode: 0o600 });
}

/** PDF嵌入随包中文字体，分页上限与Mac一致，不依赖目标电脑字体或Office。 */
async function writePdf(input, output) {
  const { default: PDFDocument } = await import('pdfkit');
  if (!existsSync(fontFile)) throw new Error('中文字体缺失，请重新完整解压连接器');
  const content = await inputFile(input, true);
  const document = new PDFDocument({ size: 'A4', margin: 52, info: { Title: '同桌会议文档' } });
  const stream = createWriteStream(output, { mode: 0o600 });
  const done = finished(stream);
  document.on('error', error => stream.destroy(error)); document.pipe(stream);
  let pages = 1;
  document.on('pageAdded', () => { if (++pages > 80) document.destroy(new Error('PDF超过80页，请拆分')); });
  try {
    document.font(fontFile);
    for (const item of paragraphs(content)) {
      document.fontSize(item.level === 1 ? 23 : item.level ? 16 : 11)
        .text(item.text || ' ', { lineGap: 5, paragraphGap: item.level ? 10 : 5 });
    }
    document.end(); await done;
  } catch (error) { stream.destroy(); await done.catch(() => {}); throw error; }
}

/** 只提取Word纯文字，不转换HTML，不访问文档链接。 */
async function extractDocx(input) {
  const { default: mammoth } = await import('mammoth');
  const result = await mammoth.extractRawText({ buffer: await inputFile(input) });
  return result.value.slice(0, 150000);
}

/** PDF读取只获取文字，关闭脚本求值，扫描件明确提示没有读到正文。 */
async function extractPdf(input) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(await inputFile(input)), isEvalSupported: false,
    useSystemFonts: false, disableFontFace: true });
  try {
    const doc = await loading.promise;
    if (doc.numPages > 200) throw new Error('PDF超过200页，请拆分');
    let content = '';
    for (let index = 1; index <= doc.numPages && content.length < 150000; index++) {
      const page = await doc.getPage(index), text = await page.getTextContent();
      content += text.items.map(item => item.str || '').join(' ') + '\n';
      page.cleanup();
    }
    return content.trim() ? content.slice(0, 150000) : '[此PDF没有可提取文字，可能是扫描件，需要查看页面图片。]';
  } finally { await loading.destroy(); }
}

/** 安全SVG渲染成真实PNG，固定字体和尺寸上限，拒绝链接及活动内容。 */
async function writePng(input, output) {
  const { Resvg } = await import('@resvg/resvg-js');
  const svg = safeSvg(await inputFile(input, true));
  const image = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: [fontFile], defaultFontFamily: fontName } });
  if (image.width < 1 || image.height < 1 || image.width > 4096 || image.height > 4096 || image.width * image.height > 16000000)
    throw new Error('图片尺寸无效或超过4096像素限制');
  await writeFile(output, image.render().asPng(), { mode: 0o600 });
}

/** 工具只暴露固定操作，不接受任意命令，失败由连接器显示友好提示。 */
async function main() {
  const [operation, input, output] = process.argv.slice(2);
  if (operation === 'docx-text' || operation === 'pdf-text') {
    process.stdout.write(operation === 'docx-text' ? await extractDocx(input) : await extractPdf(input)); return;
  }
  if (!output) throw new Error('缺少输出文件');
  if (operation === 'docx') return writeDocx(input, output);
  if (operation === 'pdf') return writePdf(input, output);
  if (operation === 'png') return writePng(input, output);
  throw new Error('未知文档操作');
}
main().catch(error => { console.error(`文档处理失败：${error?.message || '文件无法处理'}`); process.exitCode = 1; });
