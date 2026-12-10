
/** 只比较本应用的三段发布版本，不将未知服务或开发标签当成可升级版本。 */
function versionParts(value) {
  if (typeof value !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) throw new Error('无法识别连接器版本，请保留原文件后检查');
  return value.split('.').map(Number);
}

/** 同版或新版复用，避免再次打开旧安装包造成降级。 */
function isCurrent(version, target) {
  const a = versionParts(version), b = versionParts(target);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return true;
}

/** 只有明确拒绝连接才视为没有服务，超时或陌生返回不得触发停止和替换。 */
async function readStatus(base) {
  let response;
  try { response = await fetch(`${base}/api/local/status`, { headers: { 'X-Meeting-Local': '1' }, signal: AbortSignal.timeout(1500) }); }
  catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return null;
    throw Object.assign(new Error('本机连接器没有及时响应，未强制停止；请稍后重新打开本App'), { code: 'LOCAL_NETWORK' });
  }
  let status;
  try { status = await response.json(); } catch { throw new Error('本机端口由无法识别的服务占用，未进行升级'); }
  if (!response.ok || !Array.isArray(status?.connections) || !Array.isArray(status.addresses) || typeof status.dataDirectory !== 'string' ||
      status.connections.some(item => typeof item?.busy !== 'boolean')) throw new Error('本机端口由无法识别的服务占用，未进行升级');
  versionParts(status.version); return status;
}

/** 停止接口会再次检查忙碌状态，检查与停止之间新到的回答也不能被强制中断。 */
async function stopPrevious(base) {
  let response, result;
  try {
    response = await fetch(`${base}/api/local/stop`, { method: 'POST', headers: { 'X-Meeting-Local': '1', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) });
    result = await response.json();
  } catch { throw new Error('旧版未确认停止，未启动新版，请稍后重新打开本App'); }
  if (!response.ok || result?.ok !== true) throw new Error(result?.error || '旧版暂时不能停止，请等待回答完成后重新打开本App');
}

/** 停止后等待端口退出，启动后等待目标版本就绪，始终有界等待。 */
async function waitForState(base, target, timeoutMs, exiting = false) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let status;
    try { status = await readStatus(base); }
    catch (error) { if (error.code !== 'LOCAL_NETWORK') throw error; }
    if (exiting && status === null || !exiting && status && isCurrent(status.version, target)) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(100, timeoutMs)));
  }
  throw new Error(exiting ? '旧版仍未退出，未强制结束；请稍后重新打开本App' : '新版连接器未能启动就绪，原参会记录仍保留，请重新打开或查看连接器日志');
}

/** 双击App时完成安全切换；不读写原会议记录和分支文件。 */
export async function switchConnector({ base, targetVersion, startServer, openPage, timeoutMs = 15000 } = {}) {
  if (typeof base !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(base)) throw new Error('本机启动地址无效');
  const port = Number(base.split(':').at(-1));
  if (port < 1024 || port > 65535) throw new Error('本机启动端口无效');
  versionParts(targetVersion);
  if (typeof startServer !== 'function' || typeof openPage !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000)
    throw new Error('连接器启动参数无效');
  const status = await readStatus(base);
  if (status && isCurrent(status.version, targetVersion)) { await openPage(base); return 'reused'; }
  if (status?.connections.some(item => item.busy)) throw new Error('旧连接器正在回答。请等待回答完成后，再打开同一个新版App即可自动升级，无需运行停止脚本。');
  if (status) { await stopPrevious(base); await waitForState(base, targetVersion, timeoutMs, true); }
  await startServer(); await waitForState(base, targetVersion, timeoutMs); await openPage(base);
  return status ? 'upgraded' : 'started';
}

