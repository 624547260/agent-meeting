/* 文件与@候选交互；此脚本先定义函数，由主页面完成初始化。 */
const fileUI = { signature: '', active: '', urls: [], candidates: [], index: 0, start: -1 };

/** 文件引用只保存公开标识和版本，显示名或本机路径不能替代真实引用。 */
function fileReferenceUI(meta) {
  if (!meta || typeof meta.id !== 'string' || typeof meta.name !== 'string' || typeof meta.sha256 !== 'string') throw new Error('文件引用信息不完整，请刷新文件列表');
  return { id: meta.id, name: meta.name, sha256: meta.sha256, author: meta.author || '', kind: meta.kind || 'upload',
    revision: meta.revision || null, publicationId: meta.publicationId || null };
}

/** 同名不同版本可分别引用，不按文件名互相覆盖。 */
function fileReferenceKeyUI(meta) { return JSON.stringify(Object.values(fileReferenceUI(meta))); }

/** 从文件卡片添加到统一输入框，可与消息引用一起发送。 */
function citeFileReference(meta) {
  const key = fileReferenceKeyUI(meta);
  if (!state.snapshot?.files?.some(file => fileReferenceKeyUI(file) === key)) throw new Error('文件版本不在本场会议中，请刷新');
  if (discussionUI.roomId !== state.active) resetReferences();
  discussionUI.fileReferences ||= [];
  if (discussionUI.fileReferences.some(file => fileReferenceKeyUI(file) === key)) { $('speech').focus(); return; }
  if (discussionUI.fileReferences.length >= 10) { feedback('compose-feedback', '一次最多引用10个文件'); return; }
  discussionUI.fileReferences.push(fileReferenceUI(meta)); renderDraftReferences(); $('speech').focus();
}

/** 消息中的文件引用仍下载原版本，不自动跳转成同名最新版本。 */
function fileReferenceLinks(message) {
  const list = element('div', '', 'reference-links');
  for (const ref of message.fileReferences || []) {
    if (!ref?.name || !ref.sha256) continue;
    const file = state.snapshot?.files?.find(meta => fileReferenceKeyUI(meta) === fileReferenceKeyUI(ref));
    const link = element('button', `引用文件：${ref.name} · v${ref.revision || 1} · ${ref.sha256.slice(0, 8)}`, 'cite-button');
    link.type = 'button'; link.title = '下载引用时的文件版本'; link.disabled = !file;
    if (file) link.onclick = () => safe(() => downloadFile(file));
    list.append(link);
  }
  return list;
}

/** H5通过本机短暂过渡页打开自己的副本，不把本机路径上传到中心。 */
function openFileLocation(meta = null) {
  if (!state.web) return local('open-folder', { id: state.active, fileReference: meta ? fileReferenceUI(meta) : null });
  const viewer = state.snapshot?.viewer;
  if (!viewer?.online) throw new Error('请先恢复这台电脑的连接器');
  const member = state.snapshot.members.find(item => item.id === viewer.memberId);
  if ((member?.protocol || 0) < 6) throw new Error('打开本机文件位置需要升级到0.11.0连接器');
  const connection = state.connections.find(item => item.id === state.active);
  if (!connection?.invite) throw new Error('请先选择已加入的会议');
  const params = new URLSearchParams({ open: meta ? 'file' : 'folder', invite: connection.invite, memberId: viewer.memberId });
  if (meta) params.set('fileReference', JSON.stringify(fileReferenceUI(meta)));
  const popup = window.open(`http://127.0.0.1:4319/#${params}`, '_blank');
  if (popup) popup.opener = null;
  else throw new Error('浏览器拦截了本机过渡页，请允许此站点打开新标签后重试');
}

/** 根据光标前的@文字过滤成员，不从模型回答触发点名。 */
function mentionCandidates() {
  const input = $('speech'); const before = input.value.slice(0, input.selectionStart);
  const match = before.match(/(^|[\s，。；：、！？])@([^@\n]*)$/u);
  const menu = $('mention-menu'); menu.replaceChildren(); fileUI.index = 0;
  if (!match) { menu.hidden = true; fileUI.start = -1; return; }
  const query = match[2].toLowerCase(); fileUI.start = before.lastIndexOf('@');
  fileUI.candidates = (state.snapshot?.members || []).filter(item => item.name.toLowerCase().startsWith(query));
  for (const member of fileUI.candidates) {
    const button = element('button', `@${member.name}${member.busy ? ' · 回答中' : member.online ? '' : ' · 离线'}`);
    button.type = 'button'; button.onmousedown = event => { event.preventDefault(); insertMention(member.name); };
    menu.append(button);
  }
  menu.hidden = !fileUI.candidates.length; highlightMention();
}

/** 在当前光标处插入完整姓名，也支持从成员列表快速点名。 */
function insertMention(name) {
  const input = $('speech'); const end = input.selectionStart ?? input.value.length;
  const start = !$('mention-menu').hidden && fileUI.start >= 0 ? fileUI.start : end;
  const prefix = start > 0 && !/[\s，。；：、！？]$/u.test(input.value.slice(0, start)) ? ' ' : '';
  const value = `${prefix}@${name} `;
  input.setRangeText(value, start, end, 'end'); input.focus(); $('mention-menu').hidden = true;
  updateComposer();
}

/** 用键盘高亮候选，状态只影响当前输入框。 */
function highlightMention() {
  [...$('mention-menu').children].forEach((node, index) => node.classList.toggle('selected', index === fileUI.index));
}

/** 候选打开时回车选人；其余时候回车发送，Shift加回车换行。 */
function chatKey(event) {
  if (event.isComposing) return;
  const menu = $('mention-menu'); const count = fileUI.candidates.length;
  if (!menu.hidden && count && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) {
    event.preventDefault();
    if (event.key === 'Escape') { menu.hidden = true; return; }
    if (event.key === 'Enter') { insertMention(fileUI.candidates[fileUI.index].name); return; }
    fileUI.index = (fileUI.index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    highlightMention(); return;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault(); if (!$('speak-form').querySelector('button[type="submit"]').disabled) $('speak-form').requestSubmit();
  }
}

/** 用浏览器文件读取API编码，避免把二进制内容误当UTF8。 */
function base64File(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('无法读取这个文件，请重新选择')); reader.readAsDataURL(file);
  });
}

/** 明确选择的文件才上传；上传本身不会呼叫模型。 */
async function uploadFiles() {
  const selected = [...$('upload-input').files];
  const id = state.active;
  if (!id || !selected.length) return;
  if (selected.length > 10) { feedback('compose-feedback', '一次最多选择10个文件'); return; }
  await operation($('speak-form'), async () => {
    for (const file of selected) {
      if (!file.size || file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 是空文件或超过20 MB`);
      if (state.active === id) feedback('compose-feedback', `正在上传：${file.name}…`);
      await local('upload', { id, name: file.name, base64: await base64File(file) });
    }
    if (state.active === id) feedback('compose-feedback', '文件已共享。需要讨论时，在输入框 @ 对应 Codex。');
    $('upload-input').value = ''; await refresh();
  }, 'compose-feedback');
}

/** 下载经过当前本机参会身份授权的副本，不公开任意本机路径。 */
async function attachmentBlob(meta) {
  if (state.web) return webAttachment(meta);
  const response = await fetch(`/api/local/file?${new URLSearchParams({ id: state.active, fileId: meta.id })}`, {
    headers: { 'X-Meeting-Local': '1' }, signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) { const error = await response.json(); throw new Error(error.error || '下载失败'); }
  return response.blob();
}

/** 文档下载为原格式，图片提供安全的栅格缩略图。 */
async function downloadFile(meta) {
  const blob = await attachmentBlob(meta); const url = URL.createObjectURL(blob);
  const link = element('a'); link.href = url; link.download = meta.name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 文件列表只在变化时重画，避免轮询重复下载所有缩略图。 */
function renderFiles(files) {
  const signature = JSON.stringify(files.map(item => [item.id, item.name, item.revision, item.publicationId]));
  if (fileUI.signature === signature && fileUI.active === state.active) return;
  fileUI.signature = signature; fileUI.active = state.active;
  fileUI.urls.forEach(url => URL.revokeObjectURL(url)); fileUI.urls = [];
  const list = $('meeting-files'); list.replaceChildren();
  if (!files.length) list.append(element('p', '还没有文件，可以上传资料或 @ Codex 生成。', 'hint'));
  for (const meta of files) {
    const card = element('div', '', 'file-card');
    card.append(element('strong', meta.name), element('small', `${meta.author || '成员'} · v${meta.revision || 1} · ${((Number(meta.size) || 0) / 1024).toFixed(1)} KB`));
    const actions = element('div', '', 'file-actions');
    const button = element('button', '下载'); button.type = 'button'; button.onclick = () => safe(() => downloadFile(meta));
    const cite = element('button', '引用'); cite.type = 'button'; cite.onclick = () => safe(() => citeFileReference(meta));
    const reveal = element('button', '打开所在位置'); reveal.type = 'button'; reveal.dataset.connectorProtocol = '6';
    reveal.title = '在本机Finder或资源管理器中定位这份会议文件'; reveal.onclick = () => safe(() => openFileLocation(meta));
    actions.append(button, cite, reveal); card.append(actions); list.append(card);
    if (['image/png', 'image/jpeg', 'image/webp'].includes(meta.mime)) void previewImage(meta, card);
  }
}

/** 图片异步预览失败时显示说明，不阻塞聊天。 */
async function previewImage(meta, card) {
  try {
    const blob = await attachmentBlob(meta); if (!card.isConnected) return;
    const url = URL.createObjectURL(blob); fileUI.urls.push(url);
    const image = element('img'); image.src = url; image.alt = meta.name; card.prepend(image);
  } catch { card.append(element('small', '预览暂不可用，仍可重试下载')); }
}

/** 注册单一聊天输入框的交互及文件入口。 */
function initChatUI() {
  $('speech').oninput = mentionCandidates; $('speech').onkeydown = chatKey;
  $('upload-button').onclick = () => $('upload-input').click(); $('upload-input').onchange = uploadFiles;
  $('open-folder').onclick = () => safe(() => openFileLocation());
}
