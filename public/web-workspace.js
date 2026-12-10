/* 中心浏览器适配：共享数据直连中心，原始Codex背景只在Mac连接器中处理。 */
const webUI = { rooms: [], openingBinding: false };

/** 只接受当前中心的完整邀请，防止把密钥发送到其他站点。 */
function webInvite(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请粘贴完整会议邀请链接'); }
  const id = url.pathname.match(/^\/room\/([\w-]{1,100})$/)?.[1];
  const key = new URLSearchParams(url.hash.slice(1)).get('key');
  if (url.origin !== location.origin || url.username || url.password || !id || !key || key.length < 20 || key.length > 200)
    throw new Error('邀请不完整或属于其他会议中心，请在对应中心打开');
  return { id, key, invite: `${url.origin}/room/${id}#key=${encodeURIComponent(key)}` };
}

/** 本地保存仅此浏览器获知的会议，不读取其他人的会议列表。 */
function saveWebRooms() {
  if (!writeStored('meeting-web-rooms', JSON.stringify(webUI.rooms)))
    notice('浏览器无法保存会议列表，请复制邀请链接留存，当前页面仍可使用。');
}

/** 加载历史时重新校验邀请，损坏或跨中心的记录不参与请求。 */
function loadWebRooms() {
  let saved;
  try { saved = JSON.parse(readStored('meeting-web-rooms', '[]')); } catch { saved = []; }
  if (!Array.isArray(saved)) saved = [];
  const rooms = new Map();
  for (const item of saved.slice(0, 100)) {
    try { const parsed = webInvite(item.invite); const { guest, ...record } = item; rooms.set(parsed.id, { ...record, ...parsed, title: String(item.title || '会议').slice(0, 120) }); }
    catch { /* 无效的本地记录不扩大房间访问权限。 */ }
  }
  webUI.rooms = [...rooms.values()];
}

/** 更新已持有邀请的本地条目，刷新不会再次建房。 */
function rememberWebRoom(invite, title = '会议') {
  const parsed = webInvite(invite); let room = webUI.rooms.find(item => item.id === parsed.id);
  if (room) Object.assign(room, parsed, title ? { title } : {});
  else {
    if (webUI.rooms.length >= 100) throw new Error('本浏览器最多保留100场会议，请先从列表移除旧会议');
    room = { ...parsed, title }; webUI.rooms.push(room);
  }
  saveWebRooms(); return room;
}

/** 当前页面只访问已保存邀请对应的中心房间。 */
function webRoom(id) {
  const room = webUI.rooms.find(item => item.id === id);
  if (!room) throw new Error('请先选择会议或通过邀请加入');
  return room;
}

/** 参会资格结束后移除本浏览器入口，保留中心数据且不影响其他会议。 */
async function forgetWebRoom(id) {
  if (typeof id !== 'string' || !id) return;
  webUI.rooms = webUI.rooms.filter(room => room.id !== id); saveWebRooms();
  state.connections = (state.connections || []).filter(room => room.id !== id);
  if (state.active === id) await webHome();
  else renderRoomList();
  if (state.drafts) delete state.drafts[id];
}

/** 中心请求只发送房间授权，不发送任何Mac私有凭据。 */
async function webRequest(id, action = '', body) {
  const room = webRoom(id); const invite = webInvite(room.invite);
  return webFetch(invite, action, body, room.session?.token);
}

/** 对已校验邀请执行同源请求，可在保存新邀请前先验证授权。 */
async function webFetch(invite, action = '', body, session = '') {
  const response = await fetch(`/api/rooms/${invite.id}${action ? `/${action}` : ''}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${invite.key}`, 'Content-Type': 'application/json', ...(session ? { 'X-Meeting-Session': session } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(65000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '会议操作失败，请重试'), { code: result.code, status: response.status });
  return result;
}

/** 网页写操作只能使用经Mac上下文确认的身份；不能临时自建昵称身份。 */
async function webAction(id, action, payload) {
  const room = webRoom(id);
  if (!room.session?.token) throw new Error('请先携带Codex上下文入会');
  try { return await webRequest(id, action, { ...payload, session: room.session.token }); }
  catch (error) {
    if ((error.code === 'ROOM_GONE' || error.message.includes('绑定身份已失效'))) await forgetWebRoom(id);
    throw error;
  }
}

/** 轮询原浏览器的票据，成功后自动使用Codex账号身份进入聊天室。 */
async function claimWebBinding(id) {
  const room = webRoom(id); if (!room.pendingBinding) return;
  try {
    const result = await webFetch(webInvite(room.invite), 'binding-status', room.pendingBinding);
    if (!result.ready) return;
    room.session = { token: result.session, name: result.name, memberId: result.memberId };
    delete room.pendingBinding; delete room.ownerClaim; saveWebRooms();
  } catch (error) {
    if (['BINDING_EXPIRED', 'BINDING_INVALID'].includes(error.code) || room.pendingBinding?.expiresAt <= Date.now()) {
      delete room.pendingBinding; saveWebRooms();
    }
    if (state.active === id) notice(error.message || '暂时无法确认本机连接，网络恢复后会自动重试');
  }
}

/** 只在明确点击后打开本机过渡页，claim始终不离开原浏览器。 */
async function openWebBinding(event) {
  event?.preventDefault(); const id = state.active;
  if (!id || webUI.openingBinding || state.snapshot?.viewer?.online) return;
  webUI.openingBinding = true;
  const popup = window.open('about:blank', '_blank'); if (popup) popup.opener = null;
  try {
    const room = webRoom(id);
    if (!room.pendingBinding || room.pendingBinding.expiresAt <= Date.now()) {
      room.pendingBinding = await webFetch(webInvite(room.invite), 'binding-start', { ownerClaim: room.ownerClaim }); saveWebRooms();
    }
    const params = new URLSearchParams({ invite: room.invite, ticket: room.pendingBinding.ticket });
    const target = `http://127.0.0.1:4319/#${params}`;
    $('web-open-local').href = target; $('web-open-local').hidden = false;
    if (popup) popup.location.replace(target); else notice('浏览器拦截了新标签，请点击“打开本机选择页”继续');
  } catch (error) { if (popup) popup.close(); notice(error.message || '连接未完成，请重试'); }
  finally { webUI.openingBinding = false; if (state.active === id) updateWebControls(); }
}

/** 为已有聊天组件适配共享中心，保留统一的引用、文件及讨论操作。 */
async function webLocal(path, body) {
  if (path === 'status') return { version: '0.11.0', hubURL: location.origin, addresses: [],
    connections: webUI.rooms.map(room => ({ id: room.id, title: room.title, invite: room.invite, name: room.session?.name || '', contextBound: !!room.session })) };
  if (path.startsWith('state?')) {
    const id = new URLSearchParams(path.split('?')[1]).get('id'); await claimWebBinding(id);
    let result;
    try { result = await webRequest(id); }
    catch (error) {
      if (!(error.code === 'ROOM_GONE' || error.message.includes('绑定身份已失效'))) throw error;
      await forgetWebRoom(id); throw error;
    }
    const room = webRoom(id); room.title = result.title || '会议';
    if (result.viewer && room.session) {
      room.session.name = result.viewer.name;
      const connection = state.connections.find(item => item.id === id);
      if (connection) { connection.name = result.viewer.name; connection.contextBound = true; }
    }
    saveWebRooms(); return result;
  }
  if (path === 'action') return webAction(body.id, body.action, body.payload || {});
  if (path === 'upload') return webAction(body.id, 'files', { name: body.name, base64: body.base64, kind: 'upload' });
  if (path === 'leave') {
    webUI.rooms = webUI.rooms.filter(room => room.id !== body.id); saveWebRooms(); return { ok: true };
  }
  throw new Error('此操作需要在自己的电脑连接器中完成');
}

/** 中心文件直接下载；凭据只放请求头，不放文件URL。 */
async function webAttachment(meta) {
  const room = webRoom(state.active); const invite = webInvite(room.invite);
  if (!state.snapshot?.viewer?.online || !room.session?.token) throw new Error('请先恢复本机Codex连接后访问文件');
  const response = await fetch(`/api/rooms/${invite.id}/files/${encodeURIComponent(meta.id)}`, {
    headers: { Authorization: `Bearer ${invite.key}`, 'X-Meeting-Session': room.session.token }, signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) { const error = await response.json(); throw new Error(error.error || '下载失败'); }
  return response.blob();
}

/** 无会议时仍显示工作台，既不重定向，也不自动创建空房。 */
async function webHome() {
  saveMeetingDraft(); state.view++; state.polling = null; state.active = null; state.snapshot = null;
  removeStored('meeting-active'); history.replaceState(null, '', '/');
  $('setup').hidden = true; $('remote').hidden = true; $('meeting').hidden = false; $('messages').replaceChildren();
  renderMeeting({ title: '同桌会议', members: [], messages: [], files: [], discussion: null });
  renderConnections((await webLocal('status')).connections); notice();
}

/** 创建成功立即打开气泡聊天，保留当前页面，不经过邀请中转。 */
async function createWebRoom(event) {
  event.preventDefault(); const button = $('web-create-confirm');
  if (button.disabled) return; button.disabled = true; feedback('web-create-error');
  try {
    const response = await fetch('/api/hub/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: $('web-new-title').value.trim() }), signal: AbortSignal.timeout(15000) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || '创建失败');
    const room = rememberWebRoom(result.invite, $('web-new-title').value.trim());
    if (result.ownerClaim) { room.ownerClaim = result.ownerClaim; saveWebRooms(); }
    $('web-new-dialog').close(); $('web-new-title').value = ''; await openMeeting(room.id);
  } catch (error) { feedback('web-create-error', error.message || '创建失败，请重试'); }
  finally { button.disabled = false; }
}

/** 邀请只导入当前中心，验证可读后再保留到侧栏。 */
async function joinWebInvite(event) {
  event.preventDefault(); const invite = $('web-invite-url').value.trim();
  await operation(event.currentTarget, async () => {
    const parsed = webInvite(invite); const snapshot = await webFetch(parsed);
    const room = rememberWebRoom(invite, snapshot.title || '会议');
    $('web-invite-dialog').close(); await openMeeting(room.id);
  }, 'web-invite-error');
}

/** 根据当前会议生成明确的本机连接入口，不主动请求或探测localhost。 */
function updateWebControls() {
  const active = !!state.active; const viewer = state.snapshot?.viewer; const bound = !!viewer;
  const writable = bound && viewer.online && !state.composing; const link = $('connect-codex');
  const protocol = state.snapshot?.members?.find(member => member.id === viewer?.memberId)?.protocol || 0;
  const discussing = ['running', 'summarizing'].includes(state.snapshot?.discussion?.status);
  link.hidden = !active; $('web-empty').hidden = active; $('messages').hidden = !bound;
  $('web-binding').hidden = !active || bound; $('speak-form').hidden = !bound;
  $('web-offline').hidden = !bound || !!viewer.online;
  $('dissolve-room').hidden = !bound || state.snapshot?.ownerMemberId !== viewer.memberId;
  $('dissolve-room').disabled = !writable;
  if (!bound) { $('details').hidden = true; $('discussion-status').hidden = true; }
  $('speech').disabled = !writable;
  for (const id of ['send-message', 'discussion-start', 'discussion-more', 'discussion-stop', 'upload-button', 'mention-button', 'clear-references'])
    $(id).disabled = !writable || id === 'send-message' && !$('speech').value.trim() || id === 'discussion-start' && discussing;
  for (const id of ['copy-invite', 'export', 'files-toggle', 'members-toggle']) $(id).disabled = !bound;
  for (const button of document.querySelectorAll('#meeting-files button, #members button, .cite-button')) {
    button.disabled = !writable || Number(button.dataset?.connectorProtocol || 0) > protocol;
    if (button.dataset?.connectorProtocol) button.title = protocol < 6 ? '请升级0.11.0连接器后打开本机文件位置' : '在本机Finder或资源管理器中定位文件';
  }
  $('open-folder').disabled = !writable || protocol < 6;
  $('open-folder').title = protocol < 6 ? '请升级0.11.0连接器后打开本机会议目录' : '打开本机会议文件夹';
  if (active) {
    const room = webRoom(state.active);
    link.textContent = bound ? viewer.online ? `${viewer.name} · 已参会` : '恢复本机连接' : '携带Codex入会';
    $('web-binding-status').textContent = room.pendingBinding ? '正在等待你在本机确认对话，完成后会自动进入。' : '选择一段已有Codex对话后再进入，昵称直接来自当前Codex账号。';
  }
  if (viewer) {
    const connection = state.connections.find(item => item.id === state.active); if (connection) connection.name = viewer.name;
    $('my-avatar').textContent = viewer.name.slice(0, 1);
  }
}

/** 按当前电脑平台筛选下载；移动设备和无法识别的平台保留两种安装包。 */
function updateWebDownloads() {
  const browser = typeof navigator === 'object' && navigator ? navigator : {};
  const platform = String(browser.userAgentData?.platform || browser.platform || '');
  const agent = String(browser.userAgent || '');
  const mobile = /Android|iPhone|iPad|iPod/i.test(agent) || /Mac/i.test(platform) && Number(browser.maxTouchPoints) > 1;
  let selected = null;
  if (!mobile && /Windows|Win32|Win64/i.test(`${platform} ${agent}`)) selected = 'windows';
  else if (!mobile && /macOS|MacIntel|MacPPC|Macintosh|Mac OS X/i.test(`${platform} ${agent}`)) selected = 'mac';
  for (const link of document.querySelectorAll('#web-download a')) {
    const target = link.getAttribute('href');
    link.hidden = !!selected && target !== `/download/${selected}`;
  }
}

/** 直接初始化中心工作台，并恢复本浏览器已授权的会议。 */
async function initWebWorkspace() {
  state.web = true; loadWebRooms(); $('setup').hidden = true; $('remote').hidden = true; $('meeting').hidden = false;
  $('status').textContent = '会议中心'; $('status-dot').className = 'online';
  $('web-invite-button').hidden = false; $('web-download').hidden = false;
  updateWebDownloads();
  $('open-folder').hidden = false; $('open-folder').title = '打开本机会议文件夹'; $('leave').textContent = '从本浏览器列表移除';
  $('web-create-form').onsubmit = createWebRoom; $('web-invite-form').onsubmit = joinWebInvite;
  $('web-empty-new').onclick = () => $('web-new-dialog').showModal();
  $('web-invite-button').onclick = () => $('web-invite-dialog').showModal();
  document.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => $(button.dataset.close).close(); });
  $('connect-codex').onclick = openWebBinding; $('web-bind-start').onclick = openWebBinding;
  const incoming = location.pathname.startsWith('/room/') ? location.href : null;
  if (incoming) {
    try {
      const parsed = webInvite(incoming); const snapshot = await webFetch(parsed);
      const room = rememberWebRoom(incoming, snapshot.title || '会议'); await openMeeting(room.id);
    } catch (error) { await webHome(); notice(error.message || '邀请无法打开，请核对完整链接'); }
    return;
  }
  const active = readStored('meeting-active'); const room = webUI.rooms.find(item => item.id === active) || webUI.rooms[0];
  if (room) await openMeeting(room.id); else await webHome();
}

