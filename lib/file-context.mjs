import { extname } from 'node:path';
import { resolveFileReferences } from './file-references.mjs';

/** 文本文档按作者和文件名选择当前版本，旧版本仍留在文件列表供追溯。 */
export function latestDocuments(files = []) {
  if (!Array.isArray(files) || files.length > 1000) throw new Error('会议文件列表异常');
  const latest = new Map();
  for (const file of files) {
    if (!file || typeof file.name !== 'string') throw new Error('会议文件元信息不完整');
    if (!['.md', '.txt', '.csv', '.json', '.log', '.docx', '.pdf'].includes(extname(file.name).toLowerCase())) continue;
    latest.set(`${file.author || ''}\u0000${file.name}`, file);
  }
  return [...latest.values()];
}

/** 当前正文之外保留显式引用的历史正文，避免新版本替换用户所指内容。 */
export function requiredDocuments(files = [], references = []) {
  const pinned = resolveFileReferences(files, references, 1000);
  const selected = pinned.map(ref => files.find(file => file.id === ref.id && file.name === ref.name && file.sha256 === ref.sha256 && (file.author || '') === ref.author));
  const documents = latestDocuments(files), known = new Set(documents.map(file => `${file.id}/${file.name}/${file.sha256}/${file.author || ''}`));
  for (const file of selected) {
    if (!latestDocuments([file]).length) continue;
    const key = `${file.id}/${file.name}/${file.sha256}/${file.author || ''}`;
    if (!known.has(key)) { documents.push(file); known.add(key); }
  }
  return documents;
}

/** 只保存公开文件标识和版本，不把本机路径或原项目内容作为回执。 */
export function fileReference(file) {
  if (!file || typeof file.id !== 'string' || typeof file.name !== 'string' || typeof file.sha256 !== 'string')
    throw new Error('会议文件版本不完整');
  return { id: file.id, name: file.name, sha256: file.sha256 };
}

/** 完成回合前核对全部正文回执及新产物，防止未就绪的文件被当作已读。 */
export function fileBarrierReason(room, task, body) {
  if (body.fileBlocked) return String(body.error || '文件读取失败，讨论已暂停').slice(0, 500);
  if (body.error) return '';
  if (Array.isArray(body.fileFailures) && body.fileFailures.length)
    return `文件生成或发布失败：${body.fileFailures.map(value => String(value).slice(0, 150)).join('；')}`.slice(0, 500);
  const outputs = body.expectedFiles;
  if (outputs !== undefined && (!Array.isArray(outputs) || outputs.length > 100)) return '生成文件清单异常';
  for (const file of outputs || []) {
    if (!room.files?.some(saved => saved.id === file?.id && saved.name === file?.name && saved.sha256 === file?.sha256))
      return '本轮生成的文件尚未成功发布，讨论已暂停';
  }
  if (!task.filePolicy) return '';
  const reads = Array.isArray(body.fileReads) ? body.fileReads : [];
  for (const file of requiredDocuments(task.files || [], task.fileReferences || [])) {
    if (!reads.some(read => read?.id === file.id && read.name === file.name && read.sha256 === file.sha256
      && Number.isInteger(read.characters) && read.characters > 0 && read.characters < 150000))
      return `缺少文档“${file.name}”对应版本的正文载入回执，讨论已暂停`;
  }
  return '';
}
