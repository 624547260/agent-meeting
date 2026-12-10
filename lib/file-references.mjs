/** 文件引用固定到房间中保存的作者、正文哈希和发布版本，不携带本机路径。 */
export function publicFileReference(file) {
  if (!file || typeof file.id !== 'string' || typeof file.name !== 'string' || typeof file.sha256 !== 'string')
    throw new Error('引用文件元信息不完整');
  return { id: file.id, name: file.name, sha256: file.sha256, author: file.author || '', kind: file.kind || 'upload',
    revision: file.revision || null, publicationId: file.publicationId || null };
}

/** 同一内容的不同发布版本仍拥有独立引用标识。 */
export function fileReferenceKey(file) {
  const ref = publicFileReference(file);
  return JSON.stringify([ref.id, ref.name, ref.sha256, ref.author, ref.kind, ref.revision, ref.publicationId]);
}

/** 只从本会议元数据解析引用，拒绝客户端提供路径、伪造正文或引用外部文件。 */
export function resolveFileReferences(files, values = [], limit = 10) {
  if (!Array.isArray(files) || !Array.isArray(values) || values.length > limit) throw new Error(`一次最多引用${limit}个文件`);
  const known = new Map(files.map(file => [fileReferenceKey(file), file]));
  const result = new Map();
  for (const value of values) {
    const key = fileReferenceKey(value), file = known.get(key);
    if (!file) throw new Error('引用文件不存在、不属于本场会议或版本已失效');
    result.set(key, publicFileReference(file));
  }
  return [...result.values()];
}
