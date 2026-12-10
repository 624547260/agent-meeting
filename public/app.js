/* 同桌实验页：所有私有对话操作只发给本机连接器。 */
const $ = id => document.getElementById(id);
const state = { threads: [], cursor: null, invite: '', active: null, snapshot: null, connections: [], polling: null, view: 0, drafts: {} };

/** 安全读取浏览器存储；禁用存储时回退为当前页内存状态。 */
function readStored(key, fallback = '') {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

/** 保存失败不阻断当前操作；调用方可提示用户保留邀请链接。 */
function writeStored(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

/** 删除浏览器记录失败时不影响当前页离开或切换会议。 */
function removeStored(key) {
  try { localStorage.removeItem(key); return true; } catch { return false; }
}

/** 显示可读错误；消息作为纯文本，禁止把模型回复当 HTML 执行。 */
function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }

/** 创建文本节点；样式名只由程序内固定值传入。 */
function element(tag, content = '', className = '') {
  const node = document.createElement(tag); node.textContent = content;
  if (className) node.className = className;
  return node;
}

/** 本机请求必须带自定义头，网页跨站脚本无法直接触发控制操作。 */
async function local(path, body) {
  if (state.web) return webLocal(path, body);
  const response = await fetch(`/api/local/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Meeting-Local': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(65000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '本机请求失败');
  return result;
}

/** 操作期间锁定当前表单，防止反复点击分叉或重复提问。 */
async function operation(form, action, feedbackId = '') {
  if (form.id === 'speak-form') state.composing = true;
  const buttons = [...form.querySelectorAll('button')].filter(button => button.id !== 'discussion-stop');
  buttons.forEach(button => { button.disabled = true; }); notice();
  try { await action(); } catch (error) {
    const message = error.message || '操作失败，请重试';
    notice(message); feedback(feedbackId, message);
  }
  finally {
    buttons.forEach(button => { button.disabled = false; });
    if (form.id === 'speak-form') state.composing = false;
    if (typeof updateComposer === 'function') updateComposer();
    if (state.web) updateWebControls();
  }
}

/** 在触发操作的按钮旁显示进度或错误，避免长页面遮住顶部提示。 */
function feedback(id, message = '') {
  if (!id) return;
  const node = $(id);
  if (!node) return;
  node.textContent = message; node.hidden = !message;
}

/** 切换创建或加入入口，邀请链接保留在用户本机页面内。 */
function tab(joining) {
  $('create-form').hidden = joining; $('invite-form').hidden = !joining;
  $('tab-create').classList.toggle('selected', !joining); $('tab-join').classList.toggle('selected', joining);
  $('join-button').textContent = joining ? '分叉对话并入会 →' : '创建会议并分叉入会 →';
  if (!joining) { state.invite = ''; $('invite').value = ''; }
}

/** 读取分页对话；不打印内容或上传到远端。 */
async function loadThreads(more = false) {
  if (state.loadingThreads) return;
  state.loadingThreads = true; $('threads').disabled = true;
  await operation($('join-form'), async () => {
    const query = new URLSearchParams({ q: $('search').value });
    if (more && state.cursor) query.set('cursor', state.cursor);
    const result = await local(`threads?${query}`);
    state.threads = more ? [...state.threads, ...(result.threads || [])] : result.threads || [];
    state.cursor = result.cursor; $('more').hidden = !state.cursor;
    $('threads').replaceChildren(element('option', state.threads.length ? '请选择一段已有对话' : '没有匹配对话，请换个关键词'));
    $('threads').firstChild.value = '';
    for (const thread of state.threads) {
      const option = element('option', thread.title); option.value = thread.id; $('threads').append(option);
    }
  });
  state.loadingThreads = false; $('threads').disabled = false;
}

/** 用选择的对话原目录填入工作目录，避免依赖用户手工查找。 */
function chooseThread() {
  const thread = state.threads.find(item => item.id === $('threads').value);
  if (thread) $('cwd').value = thread.cwd || '';
}

/** 创建房间后直接填入入会表单，下一步由用户确认分叉。 */
async function create(event) {
  event.preventDefault();
  await operation($('create-form'), async () => {
    const result = await local('create', { title: $('title').value, base: $('address').value });
    state.invite = result.invite; $('invite').value = result.invite; tab(true);
    $('name').focus(); notice('会议已创建。选择右侧的 Codex 对话，再点击「分叉对话并入会」。');
  });
}

/** 用户确认后才分叉原对话，加入时不上传历史记录。 */
async function joinMeeting(event) {
  event.preventDefault();
  await operation($('join-form'), async () => {
    if (!$('consent').checked) throw new Error('请先确认参会授权');
    if (!$('name').value.trim()) throw new Error('请填写参会姓名');
    if (!$('threads').value) throw new Error('请选择一段本机 Codex 对话');
    if (!$('cwd').value.trim()) throw new Error('请填写参会工作目录');
    const invite = await ensureInvite();
    feedback('join-feedback', '正在分叉 Codex 对话并加入会议，请稍候…');
    const result = await local('join', { invite, name: $('name').value,
      threadId: $('threads').value, cwd: $('cwd').value });
    writeStored('meeting-name', $('name').value);
    await openMeeting(result.id);
    feedback('join-feedback');
  }, 'join-feedback');
}

/** 创建模式自动建房；受邀模式必须有链接，失败重试沿用已经创建的房间。 */
async function ensureInvite() {
  const existing = $('invite').value.trim();
  if (existing) return existing;
  if ($('create-form').hidden) throw new Error('请先粘贴同事发来的完整邀请链接');
  if (!$('title').value.trim()) throw new Error('请填写左侧的会议主题');
  if (!$('address').value) throw new Error('请选择左侧的邀请地址');
  feedback('join-feedback', '正在创建会议…');
  const result = await local('create', { title: $('title').value, base: $('address').value });
  state.invite = result.invite; $('invite').value = result.invite; tab(true);
  return result.invite;
}

/** 打开本机已加入的会议，刷新页面时可以恢复视图。 */
async function openMeeting(id) {
  if (!id) throw new Error('请选择有效的会议');
  saveMeetingDraft(); const view = ++state.view;
  const localState = await local('status'); state.connections = localState.connections || [];
  if (view !== state.view) return;
  if (!state.connections.some(item => item.id === id)) throw new Error('本机尚未加入这场会议');
  state.active = id; state.snapshot = null; $('messages').replaceChildren();
  state.polling = null;
  writeStored('meeting-active', id);
  $('setup').hidden = true; $('meeting').hidden = false;
  const connection = state.connections.find(item => item.id === id);
  $('branch-title').textContent = `会议 · ${connection?.title || ''} · ${connection?.name || ''}`;
  $('branch-id').textContent = connection?.threadId || '尚未取得分支编号';
  if (state.web) { const url = new URL(connection.invite); history.replaceState(null, '', url.pathname + url.hash); $('details').hidden = false; $('branch-title').textContent = 'Codex 在你的电脑 上运行'; $('branch-id').textContent = '点击上方“连接我的 Codex”选择原对话'; }
  restoreMeetingDraft(id);
  feedback('compose-feedback'); notice();
  renderMeeting({ title: connection.title, members: [], messages: [], files: [], discussion: null });
  await refresh();
}

/** 切换时保存当前会议的输入与引用，避免其他会议继承草稿。 */
function saveMeetingDraft() {
  if (!state.active) return;
  state.drafts[state.active] = { text: $('speech').value, references: [...discussionUI.references], fileReferences: [...(discussionUI.fileReferences || [])] };
}

/** 只恢复目标会议的本页草稿，不把引用关系跨会议转移。 */
function restoreMeetingDraft(id) {
  const draft = state.drafts[id]; $('speech').value = draft?.text || '';
  discussionUI.roomId = id; discussionUI.references = [...(draft?.references || [])];
  discussionUI.fileReferences = [...(draft?.fileReferences || [])];
  renderDraftReferences(); $('mention-menu').hidden = true;
}

/** 只清理已经成功发送的完整快照，保留等待期间新添的文字、消息或文件引用。 */
function clearSubmittedDraft(id, submitted) {
  const draft = state.active === id ? { text: $('speech').value, references: discussionUI.references,
    fileReferences: discussionUI.fileReferences || [] } : state.drafts[id];
  if (!draft || draft.text !== submitted.text || JSON.stringify(draft.references || []) !== JSON.stringify(submitted.references || [])
    || JSON.stringify(draft.fileReferences || []) !== JSON.stringify(submitted.fileReferences || [])) return;
  if (state.active !== id) { delete state.drafts[id]; return; }
  $('speech').value = ''; resetReferences();
}

/** 更新共享状态，失败时保留已显示记录并提示断线。 */
async function refresh() {
  const id = state.active;
  if (!id || state.polling?.id === id) return;
  const request = { id }; state.polling = request;
  try {
    const result = await local(`state?id=${encodeURIComponent(id)}`);
    if (state.active !== id || state.polling !== request) return;
    state.snapshot = result; renderMeeting(result);
  } catch (error) { if (state.active === id && state.polling === request) notice(error.message); }
  finally { if (state.polling === request) state.polling = null; }
}

/** 渲染会议头与成员，不展示任何人的本地目录或原始对话。 */
function renderMeeting(room) {
  $('meeting-title').textContent = room.title || '未命名会议';
  $('meeting-subtitle').textContent = '通过 @ 点名讨论 · 文件同步到各自的专用会议文件夹';
  $('member-count').textContent = `${room.members?.length || 0} 位`;
  renderMembers(room.members || []); renderMessages(room.messages || []); renderFiles(room.files || []); renderDiscussion(room.discussion);
  renderDraftReferences();
  renderShell();
}

/** 成员状态每轮刷新，保留正在选择的点名对象。 */
function renderMembers(members) {
  $('members').replaceChildren();
  for (const member of members) {
    const row = element('div', '', `member${member.busy ? ' busy' : ''}`);
    const details = element('div'); details.append(element('strong', member.name),
      element('small', member.busy ? 'Codex 正在回答…' : member.online ? '已连接 · 等待点名' : '已离线'));
    row.append(element('div', member.name.slice(0, 1), 'avatar'), details); $('members').append(row);
    const call = element('button', '@'); call.type = 'button'; call.title = `点名 ${member.name}`;
    call.onclick = () => insertMention(member.name); row.append(call);
    if (state.web) memberControls(row, member);
    if (member.protocol < 3) details.append(element('small', '引用与自动讨论需要升级0.3'));
  }
  if (!members.length) $('members').append(element('p', '等待第一位成员加入…', 'hint'));
}

/** 增量显示纯文本发言；用户查看旧记录时不强制滚到底部。 */
function renderMessages(messages) {
  const list = $('messages'); const bottom = list.scrollHeight - list.scrollTop - list.clientHeight < 70;
  const existing = new Set([...list.children].map(node => node.dataset.id));
  for (const message of messages) {
    if (existing.has(message.id)) continue;
    const type = ['human', 'ai', 'system'].includes(message.kind) ? message.kind : 'human';
    list.append(messageBubble(message, type));
  }
  if (bottom) list.scrollTop = list.scrollHeight;
}

/** 共享发言与点名共用本机转发，不让浏览器持有成员私钥。 */
async function sendAction(event) {
  event.preventDefault();
  const id = state.active; const text = $('speech').value;
  if (!id || !text.trim()) return;
  const referenceIds = [...discussionUI.references];
  const fileReferences = [...(discussionUI.fileReferences || [])];
  await operation(event.currentTarget, async () => {
    await local('action', { id, action: 'chat', payload: { text, referenceIds, fileReferences } });
    clearSubmittedDraft(id, { text, references: referenceIds, fileReferences });
    if (state.active !== id) return;
    $('mention-menu').hidden = true; feedback('compose-feedback');
    await refresh();
  }, 'compose-feedback');
}

/** 只展示本人退出和创建者移除，后端仍独立验证权限。 */
function memberControls(row, member) {
  const viewer = state.snapshot?.viewer; if (!viewer?.memberId || !member?.id) return;
  const self = viewer.memberId === member.id;
  if (!self && state.snapshot.ownerMemberId !== viewer.memberId) return;
  const button = element('button', self ? '退出' : '移除'); button.type = 'button'; button.disabled = !viewer.online;
  button.onclick = () => safe(() => changeMember(member, self)); row.append(button);
}

/** 人工确认后撤销参会资格，保留记录、文件和Codex分支。 */
async function changeMember(member, self) {
  if (!member?.id || !state.active) throw new Error('请先选择参会成员');
  if (!confirm(`${self ? '退出' : '移除'}“${member.name}”？相关讨论会停止，历史、文件和Codex分支保留。`)) return;
  const id = state.active;
  await webAction(id, self ? 'member-exit' : 'member-remove', { targetId: member.id });
  if (self) { await forgetWebRoom(id); return; }
  if (state.active === id) await refresh();
}

/** 只有创建者可发起不可恢复的中心删除，确认文案明确保留各自电脑副本。 */
async function dissolveMeeting() {
  const id = state.active, room = state.snapshot;
  if (!id || !room?.viewer || room.ownerMemberId !== room.viewer.memberId) throw new Error('只有会议创建者可解散会议');
  if (!confirm(`永久解散“${room.title || '当前会议'}”？所有人将退出，原邀请失效，服务器记录和共享文件将永久删除，无法恢复。各自电脑原对话、会议分支和已下载副本保留。`)) return;
  const button = $('dissolve-room'); if (!button || button.disabled) return; button.disabled = true;
  try { await webAction(id, 'room-dissolve', {}); await forgetWebRoom(id); notice('会议已解散，服务器记录和共享文件已删除。'); }
  finally { if (state.web) updateWebControls(); }
}

/** 复制失败时保留可手动复制的链接，兼容非安全上下文。 */
async function copyInvite() {
  const status = await local('status');
  const connection = status.connections.find(item => item.id === state.active);
  if (!connection) throw new Error('本机会议连接不存在');
  try { await navigator.clipboard.writeText(connection.invite); notice('邀请链接已复制，发给同一局域网的同事即可。'); }
  catch { notice(`请复制此邀请链接：\n${connection.invite}`); }
}

/** 导出共享记录为 Markdown，不包含原对话背景和本机凭据。 */
function exportRecord() {
  const room = state.snapshot;
  if (!room) throw new Error('暂无可导出的会议记录');
  const lines = [`# ${room.title}`, '', ...room.messages.map(item => `## ${item.author}\n\n${item.text}\n`)];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  const link = element('a'); link.href = url; link.download = '会议记录.md'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 首页显示本机仍然在线的会议入口。 */
async function home() {
  if (state.web) return webHome();
  saveMeetingDraft(); state.view++; state.polling = null;
  state.active = null; removeStored('meeting-active');
  $('setup').hidden = false; $('meeting').hidden = true; notice();
  const result = await local('status'); renderConnections(result.connections || []);
  renderShell();
}

/** 恢复已有连接，避免用户刷新后再次分叉。 */
function renderConnections(connections) {
  state.connections = connections; $('existing').hidden = !connections.length; $('existing-list').replaceChildren();
  for (const connection of connections) {
    const button = element('button', `${connection.name} · 返回已加入的会议`);
    button.addEventListener('click', () => safe(() => openMeeting(connection.id)));
    $('existing-list').append(button);
  }
  renderShell();
}

/** 公共邀请页只引导打开本机连接器，不尝试读取远端电脑。 */
async function remotePage() {
  document.body.classList.add('invitation');
  $('setup').hidden = true; $('remote').hidden = false; $('status').textContent = '会议邀请';
  const invite = location.href;
  $('open-local').href = `http://127.0.0.1:4319/#invite=${encodeURIComponent(invite)}`;
  const secret = new URLSearchParams(location.hash.slice(1)).get('key') || '';
  const id = location.pathname.split('/').pop();
  const response = await fetch(`/api/rooms/${id}`, { headers: { Authorization: `Bearer ${secret}` } });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '邀请不可用');
  $('remote-title').textContent = result.title;
}

/** 初始化本机页面，明确没有局域网时只能单机实验。 */
async function init() {
  if (window.MEETING_WEB) return initWebWorkspace();
  if (location.pathname.startsWith('/room/')) return remotePage();
  const result = await local('status');
  if (!['0.8.1'].includes(result.version)) throw new Error('请停止旧连接器，再启动0.7版应用');
  $('status').textContent = '本机连接器已启动'; $('status-dot').className = 'online';
  renderHubSettings(result);
  renderConnections(result.connections || []); $('name').value = readStored('meeting-name') || '';
  const incoming = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (incoming) {
    const joined = result.connections.find(item => item.invite === incoming);
    history.replaceState(null, '', '/');
    if (joined) { await openMeeting(joined.id); return; }
    $('invite').value = incoming; state.invite = incoming; tab(true);
  }
  const active = readStored('meeting-active');
  if (!incoming && result.connections.some(item => item.id === active)) await openMeeting(active);
  void loadThreads();
}

/** 捕获按钮异步错误，避免静默失败。 */
async function safe(action) { try { await action(); } catch (error) { notice(error.message); } }

$('tab-create').onclick = () => tab(false); $('tab-join').onclick = () => tab(true);
$('create-form').onsubmit = create; $('join-form').onsubmit = joinMeeting;
$('threads').onchange = chooseThread; $('search-button').onclick = () => loadThreads();
$('more').onclick = () => loadThreads(true);
$('search').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); void loadThreads(); } };
$('speak-form').onsubmit = sendAction;
$('copy-invite').onclick = () => safe(copyInvite); $('export').onclick = () => safe(exportRecord);
$('back').onclick = () => safe(home);
$('leave').onclick = () => safe(async () => { await local('leave', { id: state.active }); await home(); });
setInterval(refresh, 2200);
initChatUI();
initDiscussionUI();
initShell();
void safe(init);
