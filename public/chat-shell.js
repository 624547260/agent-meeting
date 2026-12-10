/* 会议导航和气泡视觉，外部正文始终通过文本节点展示。 */
/** 固定图标名映射为矢量节点，不将外部消息作为HTML解释。 */
function shellIcon(name) {
  const ns = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path'); path.setAttribute('d', shellIcons[name] || shellIcons.chat);
  svg.append(path); return svg;
}

/** 显示当前身份的左右气泡；Codex回答始终标识为AI。 */
function messageBubble(message, type) {
  const connection = state.connections.find(item => item.id === state.active);
  const own = type === 'human' && message.author === connection?.name;
  const item = element('article', '', `message ${type}${own ? ' self' : ''}`); item.dataset.id = message.id;
  if (type !== 'system') item.append(messageAvatar(message, type));
  const main = element('div', '', 'msg-main'); const meta = element('div', '', 'meta message-meta');
  meta.append(element('strong', message.author || '成员'));
  if (type === 'ai') meta.append(element('span', 'CODEX', 'ai-tag'));
  if (message.discussionPhase === 'summary') meta.append(element('span', '讨论总结', 'ai-tag'));
  const date = new Date(message.createdAt); const time = Number.isFinite(date.getTime())
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
  meta.append(element('time', time));
  const bubble = element('div', '', 'bubble'); bubble.append(referenceLinks(message), element('div', message.text || '', 'message-body'));
  if (message.fileReferences?.length) bubble.append(fileReferenceLinks(message));
  if (Array.isArray(message.fileReads) && message.fileReads.length) {
    const reads = element('details', '', 'file-read-receipts'); reads.append(element('summary', `本轮已载入 ${message.fileReads.length} 份文档正文`));
    for (const file of message.fileReads) reads.append(element('div', `${file.name || '文档'} · 版本 ${String(file.sha256 || '').slice(0, 10)} · ${file.characters || 0} 字符`));
    bubble.append(reads);
  }
  main.append(meta, bubble, messageActions(message)); item.append(main); return item;
}

/** 用姓名首字或机器人图标区分消息来源，不读取私人头像。 */
function messageAvatar(message, type) {
  const avatar = element('div', type === 'ai' ? '' : (message.author || '成员').slice(0, 1), `avatar${type === 'ai' ? ' ai' : ''}`);
  if (type === 'ai') avatar.append(shellIcon('bot'));
  return avatar;
}

/** 消息操作使用真实ID，复制失败给出可操作提示。 */
function messageActions(message) {
  const actions = element('div', '', 'message-actions');
  const cite = element('button', '', 'cite-button'); cite.type = 'button'; cite.append(shellIcon('quote'), document.createTextNode('引用'));
  cite.onclick = () => citeMessage(message.id);
  const copy = element('button'); copy.type = 'button'; copy.append(shellIcon('copy'), document.createTextNode('复制'));
  copy.onclick = () => safe(async () => {
    try { await navigator.clipboard.writeText(message.text || ''); feedback('compose-feedback', '消息已复制'); }
    catch { feedback('compose-feedback', '浏览器未允许复制，请选择消息正文后手动复制'); }
  });
  actions.append(cite, copy); return actions;
}

/** 根据真实本机连接渲染列表，搜索不改变当前会议。 */
function renderRoomList() {
  const list = $('room-list'); const query = $('meeting-search').value.trim().toLowerCase(); list.replaceChildren();
  const connections = state.connections.filter(item => `${item.title || ''} ${item.name || ''}`.toLowerCase().includes(query));
  for (const connection of connections) {
    const button = element('button', '', `room${connection.id === state.active ? ' active' : ''}`);
    button.type = 'button'; button.dataset.connection = connection.id;
    const avatar = element('span', '', 'room-icon'); avatar.append(shellIcon('chat'));
    const info = element('span', '', 'room-info'); const title = element('div'); title.append(element('strong', connection.title || '未命名会议'));
    const current = state.connections.find(item => item.id === state.active);
    const member = connection.invite === current?.invite ? state.snapshot?.members?.find(item => item.name === connection.name) : null;
    const summary = window.MEETING_WEB && !connection.contextBound ? '待携带Codex入会' : `${connection.name || '成员'} · ${member?.busy ? 'Codex正在回答' : '已加入会议'}`;
    info.append(title, element('p', summary));
    button.append(avatar, info); button.onclick = () => safe(() => openMeeting(connection.id)); list.append(button);
  }
  if (!connections.length) list.append(element('p', query ? '没有匹配的会议' : '还没有会议，点击上方 + 加入或创建。', 'aside-note list-empty'));
  $('connection-count').textContent = String(state.connections.length);
}

/** 同步头部与导航；轮询不覆盖用户选择的文件标签。 */
function renderShell() {
  document.body.classList.toggle('in-meeting', !!state.active); renderRoomList();
  const connection = state.connections.find(item => item.id === state.active);
  $('my-avatar').textContent = (connection?.name || readStored('meeting-name') || '同').slice(0, 1);
  $('header-count').textContent = state.snapshot?.members?.length ? `${state.snapshot.members.length} 位` : '';
  $('file-count').textContent = String(state.snapshot?.files?.length || 0); updateComposer();
  if (state.web) updateWebControls();
}

/** 上传与发送锁定期间，轮询不得重新启用发送或开始讨论。 */
function updateComposer() {
  $('send-message').disabled = !!state.composing || !state.snapshot || !$('speech').value.trim();
  const active = ['running', 'summarizing'].includes(state.snapshot?.discussion?.status);
  $('discussion-start').disabled = !!state.composing || !state.snapshot || active;
}

/** 成员与文件共用可收起侧栏，小屏使用浮层。 */
function showDetails(tab = 'members') {
  const files = tab === 'files'; const details = $('details'); details.hidden = false; details.classList.add('open');
  $('members-panel').hidden = files; $('files-panel').hidden = !files;
  $('tab-files').classList.toggle('active', files); $('tab-members').classList.toggle('active', !files);
}

/** 图标按钮和会议导航只连接现有真实动作，不创建模拟数据。 */
function initShell() {
  document.querySelectorAll('[data-icon]').forEach(node => node.replaceWith(shellIcon(node.dataset.icon)));
  $('new-meeting').onclick = () => state.web ? $('web-new-dialog').showModal() : safe(home);
  $('meeting-search').oninput = renderRoomList;
  $('files-toggle').onclick = () => showDetails('files'); $('tab-files').onclick = () => showDetails('files');
  $('tab-members').onclick = () => showDetails('members');
  $('members-toggle').onclick = () => {
    if (!$('details').hidden && !$('members-panel').hidden) $('details').hidden = true;
    else showDetails('members');
  };
  $('close-details').onclick = () => { $('details').hidden = true; $('details').classList.remove('open'); };
  $('mention-button').onclick = () => {
    const input = $('speech'); input.focus(); input.setRangeText('@', input.selectionStart, input.selectionEnd, 'end'); mentionCandidates();
  };
  $('clear-references').onclick = resetReferences;
  $('dissolve-room').onclick = () => safe(dissolveMeeting);
  $('speech').addEventListener('input', () => { updateComposer(); if (state.web) updateWebControls(); });
  $('hub-save').onclick = () => safe(saveHubSettings);
}

/** 显示已验证的中心地址；中心优先，本机建房仍可显式选择。 */
function renderHubSettings(status) {
  const hubURL = status.hubURL || ''; $('hub-url').value = hubURL;
  $('hub-open').hidden = !hubURL;
  if (hubURL) $('hub-open').href = hubURL;
  const local = status.addresses?.length ? status.addresses : [`http://127.0.0.1:${location.port || 4319}`];
  $('address').replaceChildren();
  for (const address of [...new Set([...(hubURL ? [hubURL] : []), ...local])]) {
    const option = element('option', `${address}${address === hubURL ? '（会议中心）' : '（本机建房）'}`);
    option.value = address; $('address').append(option);
  }
}

/** 配置只保存于本机连接器，新建房间才使用新中心地址。 */
async function saveHubSettings() {
  const button = $('hub-save'); button.disabled = true;
  try {
    await local('hub', { hubURL: $('hub-url').value.trim() });
    renderHubSettings(await local('status')); notice('会议中心已保存。新会议使用所选地址，已有会议不受影响。');
  } finally { button.disabled = false; }
}
const shellIcons = {chat:'M21 11.5a8.4 8.4 0 0 1-8.5 8.3H6l-4 2v-7a8.1 8.1 0 0 1-1-3.3A8.4 8.4 0 0 1 9.5 3h3a8.4 8.4 0 0 1 8.5 8.5Z M7 10h8 M7 14h5',folder:'M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z M3 8h18',search:'M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',plus:'M12 5v14 M5 12h14',users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 4a4 4 0 0 1 0 7 M22 21v-2a4 4 0 0 0-3-4',panel:'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M15 3v18',close:'M6 6l12 12 M6 18 18 6',at:'M16 8v6a2 2 0 0 0 4 0v-2a8 8 0 1 0-3 6 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',paperclip:'M9 17 17 9a3 3 0 0 0-4-4l-9 9a5 5 0 0 0 7 7L21 11 M7 15l8-8',quote:'M5 5h6v7H7c0 3 1 4 3 5 M15 5h6v7h-4c0 3 1 4 3 5',play:'M8 4l12 8-12 8V4Z',send:'m3 3 19 9-19 9 4-9-4-9Z M7 12h15',pin:'m8 3 11 11 M10 5l-5 5-1 5 5-1 5-5 M5 15l-3 6',bot:'M7 7h10a3 3 0 0 1 3 3v8H4v-8a3 3 0 0 1 3-3 M12 3v4 M8 11v2 M16 11v2 M9 16h6 M1 11v4 M23 11v4',branch:'M6 3v12a4 4 0 0 0 4 4h3 M6 7h8a4 4 0 0 0 4-4 M15 19a3 3 0 1 0 6 0 3 3 0 0 0-6 0 M3 3a3 3 0 1 0 6 0 3 3 0 0 0-6 0',download:'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5','user-plus':'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 8v6 M17 11h6',copy:'M8 8h12v13H8V8Z M16 8V3H3v13h5'};
