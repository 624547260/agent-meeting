/** 校验显式引用，仅允许本房间已存在的消息，不接收客户端伪造原文。 */
export function referenceIds(messages, value = [], limit = 10) {
  if (!Array.isArray(value)) throw new Error('引用消息必须是ID数组');
  if (value.length > limit) throw new Error(`一次最多引用${limit}条消息`);
  const known = new Set((messages || []).map(item => item.id));
  for (const id of value) {
    if (typeof id !== 'string' || !known.has(id)) throw new Error('引用消息不存在或不属于本场会议');
  }
  return [...new Set(value)];
}

/** 展开完整引用链，以已访问集合限制旧数据中的循环，保留原作者与原文。 */
export function referenceChain(messages, ids = []) {
  const known = new Map((messages || []).map(item => [item.id, item]));
  const queue = [...ids]; const visited = new Set(); const result = [];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]; if (visited.has(id)) continue;
    const message = known.get(id);
    if (!message) throw new Error('引用链中存在无法找到的原消息');
    visited.add(id); result.push(record(message));
    if (visited.size > 1000) throw new Error('引用链过长，请缩小引用范围');
    queue.push(...(Array.isArray(message.referenceIds) ? message.referenceIds : []));
  }
  return result;
}

/** 将一条消息投影为可共享记录，不包含任务凭据等内部字段。 */
function record(message) {
  return { id: message.id, author: message.author || '成员', kind: message.kind || 'human',
    text: typeof message.text === 'string' ? message.text : '', createdAt: message.createdAt || null,
    referenceIds: Array.isArray(message.referenceIds) ? [...message.referenceIds] : [],
    fileReferences: Array.isArray(message.fileReferences) ? message.fileReferences.filter(file => file && typeof file === 'object').map(file => ({
      id: file.id, name: file.name, sha256: file.sha256, author: file.author || '', kind: file.kind || 'upload',
      revision: file.revision || null, publicationId: file.publicationId || null })) : [] };
}

/** 按完整消息选择内联内容，超预算的原文只标记省略，不截坏JSON。 */
function withinBudget(messages, budget) {
  let used = 0; const included = []; const omitted = [];
  for (const item of messages) {
    const size = JSON.stringify(item).length;
    if (used + size > budget) { omitted.push(item.id); continue; }
    included.push(item); used += size;
  }
  return { included, omitted };
}

/** 保留完整档案，并提供明确标注的摘录索引和可检索消息ID。 */
export function contextPacket(history = [], ids = []) {
  if (!Array.isArray(history) || history.length > 1000) throw new Error('会议上下文数量异常');
  const messages = history.map(record); const chain = referenceChain(messages, ids);
  const recent = withinBudget(messages.slice(-30).reverse(), 60000);
  const references = withinBudget(chain, 120000);
  const older = messages.slice(0, Math.max(0, messages.length - 30));
  const excerpts = older.slice(-100).map(item => ({ id: item.id, author: item.author,
    kind: item.kind, excerpt: item.text.slice(0, 160), originalChars: item.text.length,
    referenceIds: item.referenceIds, fileReferences: item.fileReferences, isExcerpt: true }));
  return { archive: { messages, selectedReferenceIds: [...ids], referenceChainIds: chain.map(item => item.id) },
    preview: { recentMessages: recent.included.reverse(), references: references.included,
      omittedRecentIds: recent.omitted, omittedReferenceIds: references.omitted,
      historyExcerpts: excerpts, olderMessageCount: older.length, excerptOmittedCount: Math.max(0, older.length - excerpts.length),
      notice: 'historyExcerpts是摘录索引而非完整总结；省略的原文和完整引用链均在本轮本机上下文档案中，需逐字判断时先读取原文。' } };
}
