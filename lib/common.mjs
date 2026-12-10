import { randomBytes } from 'node:crypto';

/** 创建不可猜测的房间、成员或消息标识。 */
export function token() { return randomBytes(24).toString('base64url'); }

/** 校验输入文本；字段名用于中文错误提示。 */
export function text(value, field, max = 2000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`请填写${field}`);
  if (value.length > max) throw new Error(`${field}不能超过 ${max} 个字符`);
  return value.trim();
}

/** 发起有超时限制、禁止重定向的 JSON 请求，避免连接器永久等待。 */
export async function request(base, path, secret, body, identity = null) {
  const url = new URL(path, base); let response;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'X-Meeting-Connector': 'codex-context-v1',
        ...(identity ? { 'X-Meeting-Member': identity.memberId, 'X-Meeting-Secret': identity.memberSecret } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
  } catch (error) { throw networkFailure(url.origin, error); }
  let result;
  try { result = await response.json(); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error(`会议地址 ${url.origin} 返回的不是有效的会议数据，请检查邀请地址或代理设置（HTTP ${response.status}）`);
    throw networkFailure(url.origin, error);
  }
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new Error(`会议地址 ${url.origin} 返回的不是有效的会议数据（HTTP ${response.status}）`);
  if (!response.ok) {
    const error = new Error(result.error || `会议服务返回 ${response.status}`);
    error.status = response.status; if (typeof result.code === 'string') error.code = result.code; throw error;
  }
  return result;
}

/** 提取嵌套连接错误码，不回传可能含邀请密钥的底层URL或报错正文。 */
function networkCode(error) {
  const queue = [error];
  for (let index = 0; index < queue.length && index < 12; index++) {
    const current = queue[index];
    if (!current || typeof current !== 'object') continue;
    if (typeof current.code === 'string' && /^[A-Z][A-Z0-9_]{1,49}$/.test(current.code)) return current.code;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') return 'TIMEOUT';
    if (current.cause) queue.push(current.cause);
    if (Array.isArray(current.errors)) queue.push(...current.errors.slice(0, 8));
  }
  return 'NETWORK_ERROR';
}

/** 说明连接器与浏览器的访问路径不同，只提示排查方向而不推断唯一根因。 */
function networkFailure(origin, cause) {
  const code = networkCode(cause);
  const hints = {
    ECONNREFUSED: '目标拒绝了连接，请确认发起人的连接器仍在线、邀请端口正确，并检查防火墙。',
    EHOSTUNREACH: '连接器无法到达该地址。若浏览器能打开，请检查这台Mac的“隐私与安全性→本地网络”权限，以及VPN或代理路由。',
    ENETUNREACH: '当前网络无法到达会议地址，请检查局域网、VPN或代理路由。',
    EPERM: '系统拒绝了连接，请检查这台Mac的本地网络权限及网络过滤软件。',
    EACCES: '系统拒绝了连接，请检查这台Mac的本地网络权限及网络过滤软件。',
    TIMEOUT: '连接超时，请确认邀请地址、发起人在线状态和局域网连接。',
  };
  const error = new Error(`本机连接器无法连接会议服务 ${origin} [${code}]。${hints[code] || '浏览器能打开网页不代表连接器也能访问，请检查本地网络权限、VPN或代理设置。'}`);
  error.code = code; return error;
}

/** 解析邀请链接；实验版只连接显式输入的 HTTP(S) 会议地址。 */
export function invitation(value) {
  let url;
  try { url = new URL(text(value, '邀请链接', 2000)); }
  catch { throw new Error('邀请链接格式不正确，请粘贴完整链接'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('邀请链接必须是没有用户名和密码的 HTTP(S) 地址');
  const room = url.pathname.match(/^\/room\/([\w-]+)$/)?.[1];
  const secret = new URLSearchParams(url.hash.slice(1)).get('key');
  if (!room || !secret || secret.length < 20) throw new Error('邀请链接缺少房间号或邀请密钥');
  return { base: url.origin, room, secret };
}
