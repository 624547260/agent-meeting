/* 引用和人工授权讨论入口；保留唯一的聊天文字输入框。 */
const discussionUI = { references: [], fileReferences: [], roomId: null, starting: false };

/** 切换房间时清理草稿引用，防止把另一场会议的引用带入。 */
function resetReferences() {
  discussionUI.references = []; discussionUI.fileReferences = []; discussionUI.roomId = state.active; renderDraftReferences();
}

/** 添加真实消息ID，多选引用不自行触发任何模型。 */
function citeMessage(id) {
  if (discussionUI.roomId !== state.active) resetReferences();
  if (!state.snapshot?.messages?.some(item => item.id === id)) return;
  if (discussionUI.references.includes(id)) { $('speech').focus(); return; }
  if (discussionUI.references.length >= 10) { feedback('compose-feedback', '一次最多引用10条发言'); return; }
  discussionUI.references.push(id); renderDraftReferences(); $('speech').focus();
}

/** 显示待发送引用，作者和摘录仅用于预览，实际原文由服务器按ID取得。 */
function renderDraftReferences() {
  const list = $('draft-references'); list.replaceChildren();
  for (const id of discussionUI.references) {
    const message = state.snapshot?.messages?.find(item => item.id === id);
    if (!message) continue;
    const chip = element('button', `${message.author}：${message.text.slice(0, 55)} ×`, 'reference-chip');
    chip.type = 'button'; chip.title = '取消这条引用';
    chip.onclick = () => { discussionUI.references = discussionUI.references.filter(item => item !== id); renderDraftReferences(); };
    list.append(chip);
  }
  for (const file of discussionUI.fileReferences || []) {
    const chip = element('button', `文件：${file.name} · v${file.revision || 1} · ${String(file.sha256).slice(0, 8)} ×`, 'reference-chip');
    chip.type = 'button'; chip.title = '取消这个文件引用';
    chip.onclick = () => { discussionUI.fileReferences = discussionUI.fileReferences.filter(item => fileReferenceKeyUI(item) !== fileReferenceKeyUI(file)); renderDraftReferences(); };
    list.append(chip);
  }
  list.hidden = !discussionUI.references.length && !discussionUI.fileReferences?.length;
}

/** 把已保存引用显示为可定位原文的链接，不复制成没有归属的正文。 */
function referenceLinks(message) {
  const list = element('div', '', 'reference-links');
  for (const id of message.referenceIds || []) {
    const original = state.snapshot?.messages?.find(item => item.id === id);
    if (!original) continue;
    const link = element('button', `引用 ${original.author}：${original.text.slice(0, 70)}`);
    link.type = 'button'; link.title = '查看原消息及其引用'; link.onclick = () => locateMessage(id); list.append(link);
  }
  return list;
}

/** 定位原消息，原消息自身的引用仍可继续点击回溯。 */
function locateMessage(id) {
  const item = [...$('messages').children].find(node => node.dataset.id === id);
  if (!item) { feedback('compose-feedback', '当前页面尚未加载这条原消息，请刷新后重试'); return; }
  item.scrollIntoView({ behavior: 'smooth', block: 'center' }); item.classList.add('reference-focus');
  setTimeout(() => item.classList.remove('reference-focus'), 1800);
}

/** 用聊天框中的主题打开成员选择，不引入第二个聊天输入框。 */
function chooseDiscussion() {
  const topic = $('speech').value.trim();
  if (!topic) { feedback('compose-feedback', '请先在聊天框写下讨论主题，再点击开始讨论'); $('speech').focus(); return; }
  if (state.snapshot?.discussion && ['running', 'summarizing'].includes(state.snapshot.discussion.status)) return;
  $('discussion-topic-preview').textContent = topic; $('discussion-members').replaceChildren(); feedback('discussion-error');
  for (const member of state.snapshot?.members || []) {
    const label = element('label', '', 'discussion-member'); const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.value = member.id;
    checkbox.disabled = !member.online || member.busy || member.protocol < 6; checkbox.checked = !checkbox.disabled;
    checkbox.onchange = discussionBudget;
    label.append(checkbox, element('span', member.name), element('small', member.protocol < 6 ? '文件引用需升级0.11' : !member.online ? '离线' : member.busy ? '回答中' : '可参与'));
    $('discussion-members').append(label);
  }
  discussionBudget(); $('discussion-dialog').showModal();
}

/** 显示具体调用上限和总结者，顺序与候选列表一致。 */
function discussionBudget() {
  const selected = [...$('discussion-members').querySelectorAll('input:checked')];
  const names = selected.map(input => state.snapshot.members.find(item => item.id === input.value)?.name || '成员');
  $('discussion-budget').textContent = `${names.join(names.length === 2 ? ' ↔ ' : '、') || '请选择参与者'}；${names.length === 2 ? '两人轮流接话' : '按各自背景判断，相关成员可同时回答'}；2轮，最多${names.length * 2 + 1}次模型调用（含判断与总结），总时限20分钟。`;
  $('discussion-confirm').disabled = names.length < 2;
}

/** 人工确认后开始；主题、成员和引用一起提交。 */
async function startDiscussion() {
  if (discussionUI.starting) return; discussionUI.starting = true;
  const id = state.active; const text = $('speech').value; const topic = text.trim(); const referenceIds = [...discussionUI.references];
  const fileReferences = [...(discussionUI.fileReferences || [])];
  await operation($('discussion-dialog'), async () => {
    const participantIds = [...$('discussion-members').querySelectorAll('input:checked')].map(input => input.value);
    await local('action', { id, action: 'discussion-start', payload: {
      topic, participantIds, referenceIds, fileReferences,
    } });
    $('discussion-dialog').close();
    clearSubmittedDraft(id, { text, references: referenceIds, fileReferences });
    if (state.active !== id) return;
    feedback('compose-feedback'); await refresh();
  }, 'discussion-error');
  discussionUI.starting = false; discussionBudget();
}

/** 停止或继续均来自人工按钮，不从消息内容或模型输出自动触发。 */
async function discussionAction(action) {
  const button = $(action === 'discussion-stop' ? 'discussion-stop' : 'discussion-more');
  button.disabled = true;
  try {
    await local('action', { id: state.active, action, payload: {} }); await refresh();
  } catch (error) { feedback('compose-feedback', error.message); }
  finally { button.disabled = false; }
}

/** 展示进度与AI自评，额度未用完时也不会自动开启下一场讨论。 */
function renderDiscussion(current) {
  if (discussionUI.roomId !== state.active) resetReferences();
  const active = current && ['running', 'summarizing'].includes(current.status);
  $('discussion-start').disabled = !!active; $('discussion-stop').hidden = !active;
  $('discussion-more').hidden = !current || !!active; $('discussion-status').hidden = !current;
  if (!current) return;
  const labels = { running: '正在讨论', summarizing: '正在总结', completed: '本轮结束', stopped: '已停止', failed: '因错误停止', timed_out: '达到总时限', blocked_files: '文件未就绪，讨论已暂停' };
  const member = (current.currentMemberIds || [current.currentMemberId]).map(id => state.snapshot.members.find(item => item.id === id)?.name).filter(Boolean).join('、') || '成员';
  $('discussion-progress').textContent = `${labels[current.status] || current.status} · ${active ? `${member} · ` : ''}已处理${current.completed}次 / 最多${current.maxTurns}次调用`;
  const files = (current.fileProgress || []).map(progress => {
    const name = state.snapshot.members.find(item => item.id === progress.memberId)?.name || '成员';
    return `${name}：${progress.detail || (progress.phase === 'reading' ? '正在读取文档正文' : '正在发布文件')}`;
  }).join('；');
  $('discussion-reason').textContent = files || current.reason || (current.mode === 'selective' ? '相关成员可同时回答，文件就绪且整批结束后再继续。' : '两人轮流接话，文件就绪后再继续。');
  const assessment = current.lastAssessment;
  $('discussion-assessment').textContent = assessment ? `${assessment.name}自评明确度 ${assessment.clarity}%：${assessment.reason}（自评不是结论正确率）` : '';
  discussionClock();
}

/** 本地倒计时只展示进度，实际超时由服务器独立执行。 */
function discussionClock() {
  const current = state.snapshot?.discussion;
  if (!current || !['running', 'summarizing'].includes(current.status)) { $('discussion-clock').textContent = ''; return; }
  const seconds = Math.max(0, Math.ceil((current.deadlineAt - Date.now()) / 1000));
  $('discussion-clock').textContent = `剩余 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · 最多还可完成${Math.max(0, current.maxTurns - current.completed)}次`;
}

/** 初始化引用草稿和人工讨论按钮。 */
function initDiscussionUI() {
  $('discussion-start').onclick = chooseDiscussion;
  $('discussion-confirm').onclick = startDiscussion; $('discussion-cancel').onclick = () => $('discussion-dialog').close();
  $('discussion-stop').onclick = () => discussionAction('discussion-stop');
  $('discussion-more').onclick = () => discussionAction('discussion-more');
  setInterval(discussionClock, 1000);
}
