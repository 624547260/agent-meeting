/* 本机只提供一次性上下文选择与授权，不提供独立聊天室。 */
const connectorState = { invite: '', ticket: '', threads: [], cursor: null, existing: null, loading: false, binding: false };
const node = id => document.getElementById(id);

/** 本机请求保留同源验证，错误只展示可读信息。 */
async function connectorCall(path, body) {
  const response = await fetch(`/api/local/${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Meeting-Local': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || '本机连接未完成，请重试');
  return result;
}

/** 统一显示错误，不向页面插入HTML或完整账号邮箱。 */
function connectorError(error = null) {
  node('connector-error').textContent = error?.message || ''; node('connector-error').hidden = !error;
}

/** 分页查询只在本机进行，列表不发送给会议服务器。 */
async function connectorThreads(more = false) {
  if (connectorState.loading || connectorState.binding) return;
  connectorState.loading = true; node('connector-search-button').disabled = true; connectorError();
  try {
    const query = new URLSearchParams({ q: node('connector-search').value });
    if (more && connectorState.cursor) query.set('cursor', connectorState.cursor);
    const result = await connectorCall(`threads?${query}`);
    connectorState.threads = more ? [...connectorState.threads, ...(result.threads || [])] : result.threads || [];
    connectorState.cursor = result.cursor; node('connector-more').hidden = !result.cursor;
    const list = node('connector-threads'); list.replaceChildren();
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = connectorState.threads.length ? '请选择参会的原对话' : '没有匹配对话，请换个关键词'; list.append(empty);
    for (const thread of connectorState.threads) { const option = document.createElement('option'); option.value = thread.id; option.textContent = thread.title; list.append(option); }
  } catch (error) { connectorError(error); }
  finally { connectorState.loading = false; node('connector-search-button').disabled = false; }
}

/** 选中已有对话时自动使用它的原项目，仍允许明确修改项目位置。 */
function connectorChoose() {
  const thread = connectorState.threads.find(item => item.id === node('connector-threads').value);
  node('connector-cwd').value = thread?.cwd || '';
}

/** 同一过渡页只提交一次；成功后留存的是Codex分支，关闭的是临时标签。 */
async function connectorBind(existing = false) {
  if (connectorState.binding) return;
  if (!connectorState.invite || !connectorState.ticket) { connectorError(new Error('请从会议工作台发起入会')); return; }
  connectorState.binding = true; connectorError();
  node('connector-bind').disabled = true; node('connector-resume').disabled = true;
  node('connector-status').textContent = '正在确认账号与上下文，并接入会议…';
  try {
    const body = { invite: connectorState.invite, ticket: connectorState.ticket };
    if (existing && connectorState.existing) body.existingId = connectorState.existing.id;
    else {
      if (!node('connector-consent').checked || !node('connector-threads').value || !node('connector-cwd').value.trim())
        throw new Error('请选择原对话、确认原项目并勾选参会授权');
      body.threadId = node('connector-threads').value; body.cwd = node('connector-cwd').value;
    }
    await connectorCall('bind', body); connectorCompleted();
  } catch (error) { connectorError(error); node('connector-status').textContent = '连接未完成，选择内容已保留，可重试。'; }
  finally { connectorState.binding = false; node('connector-bind').disabled = false; node('connector-resume').disabled = false; }
}

/** 浏览器允许时自动关闭；拒绝关闭时只显示已完成说明，不进入本地聊天。 */
function connectorCompleted(title = '已接入会议', description = '原来的会议页面会自动进入。若浏览器没有自动关闭此页，现在可以关闭它。') {
  node('connector-form').hidden = true; node('connector-existing').hidden = true;
  node('connector-done').hidden = false; node('connector-status').textContent = title;
  node('connector-done-title').textContent = title; node('connector-done-description').textContent = description;
  history.replaceState(null, '', '/'); window.close();
}

/** 只选择当前电脑已保存且与网页身份一致的连接，再请求打开授权文件位置。 */
async function connectorOpenLocation(params, status) {
  const action = params.get('open'), invite = params.get('invite'), memberId = params.get('memberId');
  if (!['file', 'folder'].includes(action) || !invite || !memberId) throw new Error('打开位置的信息不完整，请从会议文件列表重试');
  const connection = (Array.isArray(status?.connections) ? status.connections : []).find(item => item.invite === invite && item.memberId === memberId);
  if (!connection) throw new Error('这台电脑没有对应的参会身份，请先携带本机Codex入会或升级连接器');
  let fileReference = null;
  if (action === 'file') {
    try { fileReference = JSON.parse(params.get('fileReference') || ''); }
    catch { throw new Error('文件版本信息无效，请从文件列表重试'); }
    if (!fileReference || typeof fileReference !== 'object' || typeof fileReference.id !== 'string') throw new Error('文件版本信息无效');
  }
  node('connector-title').textContent = '打开本机会议文件';
  node('connector-status').textContent = '正在同步并定位本机副本…';
  await connectorCall('open-folder', { id: connection.id, fileReference });
  connectorCompleted(action === 'file' ? '已打开文件所在位置' : '已打开本机会议文件夹', '请在Finder或资源管理器中查看；这页现在可以关闭。');
}

/** 本机保存的凭据只允许退出自己的连接，不能移除别人的身份。 */
function connectorManage(connections = []) {
  const section = node('connector-management'), list = node('connector-connections');
  if (!Array.isArray(connections)) return;
  section.hidden = false; list.replaceChildren();
  if (!connections.length) { list.textContent = '暂无本机参会连接'; return; }
  for (const connection of connections) {
    const row = document.createElement('div'); row.className = 'connector-connection';
    const label = document.createElement('span'); label.textContent = `${connection.title || '会议'} · ${connection.name || '已有身份'}`;
    const exit = document.createElement('button'); exit.type = 'button'; exit.textContent = '退出此身份'; exit.disabled = false;
    exit.onclick = () => connectorExit(connection, exit); row.append(label, exit); list.append(row);
  }
}

/** 退出旧身份也通过中心验证成员凭据，失败时保留原连接供重试。 */
async function connectorExit(connection, button) {
  if (!connection?.id || !button || button.disabled) return;
  if (!confirm(`退出“${connection.title}”中的“${connection.name}”？进行中的相关讨论将停止，历史、文件和Codex分支保留。`)) return;
  button.disabled = true; connectorError();
  try { await connectorCall('leave', { id: connection.id }); connectorManage((await connectorCall('status')).connections || []); }
  catch (error) { connectorError(error); button.disabled = false; }
}

/** 读取已登录账号作为身份；无身份信息时明确阻止，不要求手填昵称。 */
async function connectorInit() {
  const status = await connectorCall('status'); const params = new URLSearchParams(location.hash.slice(1));
  connectorState.invite = params.get('invite') || ''; connectorState.ticket = params.get('ticket') || '';
  node('connector-status').textContent = '本机连接器已启动';
  const center = node('connector-center'); center.hidden = !status.hubURL;
  if (status.hubURL) center.href = status.hubURL;
  if (params.has('open')) { await connectorOpenLocation(params, status); return; }
  if (!connectorState.invite || !connectorState.ticket) {
    connectorManage(status.connections || []);
    node('connector-title').textContent = '连接器已就绪';
    node('connector-description').textContent = '请回到会议工作台，选择会议后点击“携带Codex入会”。这台电脑的连接器需要保持运行。'; return;
  }
  const account = await connectorCall('account'); node('connector-name').textContent = account.name;
  node('connector-account').hidden = false;
  connectorState.existing = (status.connections || []).find(item => item.invite === connectorState.invite);
  node('connector-existing').hidden = !connectorState.existing; node('connector-form').hidden = false;
  await connectorThreads();
}

node('connector-form').onsubmit = event => { event.preventDefault(); void connectorBind(); };
node('connector-resume').onclick = () => connectorBind(true);
node('connector-search-button').onclick = () => connectorThreads(); node('connector-more').onclick = () => connectorThreads(true);
node('connector-threads').onchange = connectorChoose;
node('connector-search').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); void connectorThreads(); } };
node('connector-close').onclick = () => window.close();
void connectorInit().catch(connectorError);
