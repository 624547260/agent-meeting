/* 中心首页只建房，不操作任何本机私有对话。 */
const hubForm = document.getElementById('hub-create');

/** 人工创建会议，成功后进入带密钥的邀请页；错误保留主题以便重试。 */
async function createHubMeeting(event) {
  event.preventDefault(); const button = document.getElementById('hub-create-button');
  const feedback = document.getElementById('hub-error'); const title = document.getElementById('hub-title').value.trim();
  if (!title) return;
  button.disabled = true; feedback.hidden = true;
  try {
    const response = await fetch('/api/hub/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }), signal: AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!response.ok || typeof result.invite !== 'string') throw new Error(result.error || '创建会议失败，请重试');
    const invite = new URL(result.invite);
    if (invite.origin !== location.origin || !/^\/room\/[\w-]+$/.test(invite.pathname) || !invite.hash.startsWith('#key='))
      throw new Error('服务器返回的会议地址与当前中心不一致，请使用管理员提供的正式中心地址');
    location.href = invite.href;
  } catch (error) { feedback.textContent = error.message || '会议中心暂时无法连接，请重试'; feedback.hidden = false; }
  finally { button.disabled = false; }
}
hubForm.onsubmit = createHubMeeting;
