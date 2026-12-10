import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { MeetingHub } from './lib/hub.mjs';
import { CodexRpc } from './lib/rpc.mjs';
import { Connector } from './lib/connector.mjs';
import { FileStore } from './lib/files.mjs';
import { publish } from './lib/meeting-files.mjs';
import { dataDirectory, openLocal } from './lib/platform.mjs';
import { request as meetingRequest } from './lib/common.mjs';
import { HubSettings, hubOrigin } from './lib/settings.mjs';
import { Bindings } from './lib/bindings.mjs';
import { Dissolutions } from './lib/dissolutions.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.MEETING_PORT || 4319);
const hubMode = process.env.MEETING_MODE === 'hub';
const publicURL = hubMode ? hubOrigin(process.env.MEETING_PUBLIC_URL, false) : '';
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('会议端口必须在 1024～65535 之间');
const directory = dataDirectory();
const hub = new MeetingHub(directory);
const bindings = new Bindings(hub);
const filesDirectory = process.env.MEETING_FILES_DIR || join(homedir(), 'Documents', '同桌会议');
const fileStore = new FileStore(filesDirectory);
const dissolutions = new Dissolutions(hub, fileStore, { backupDirectory: hubMode ? (process.env.MEETING_BACKUP_DIR || null) : null });
const connector = hubMode ? null : new Connector(new CodexRpc(), { filesDirectory, stateDirectory: directory });
const settings = hubMode ? null : new HubSettings(directory, process.env.MEETING_HUB_URL || '');

/** 获取可用于局域网邀请的 IPv4 地址，不自动发送给任何外部服务。 */
function addresses() {
  return Object.values(networkInterfaces()).flat().filter(item => item && !item.internal && item.family === 'IPv4')
    .map(item => `http://${item.address}:${port}`);
}

/** JSON 回应不缓存；敏感密钥不会出现在请求路径和访问日志中。 */
function json(response, result, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(result));
}

/** 限制请求体大小并拒绝非法 JSON。 */
async function body(request) {
  let content = '';
  for await (const chunk of request) {
    content += chunk;
    if (Buffer.byteLength(content) > 29 * 1024 * 1024) throw new Error('提交内容过大，单个附件上限20 MB');
  }
  try {
    const value = content ? JSON.parse(content) : {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid object');
    return value;
  }
  catch { throw new Error('提交内容不是有效的 JSON'); }
}

/** 本机控制接口仅允许回环地址和同源自定义请求头，防止远端读取本机线程。 */
function localOnly(request) {
  const host = new URL(`http://${request.headers.host || 'invalid'}`).hostname;
  const address = request.socket.remoteAddress;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  if (!loopback.includes(address) || !['127.0.0.1', 'localhost', '[::1]'].includes(host))
    throw new Error('本机连接器接口只能从这台电脑 的 localhost 页面访问');
  if (request.headers['x-meeting-local'] !== '1') throw new Error('缺少本机页面验证头');
  const origin = request.headers.origin;
  if (origin && origin !== `http://${request.headers.host}`) throw new Error('不允许其他网站操作本机连接器');
}

/** 本机操作路由：创建、列出私有对话、加入和转发会议操作。 */
async function localRoute(request, url) {
  localOnly(request);
  if (request.method === 'GET') return localGet(url);
  if (request.method !== 'POST') throw new Error('不支持这种请求方式');
  const data = await body(request);
  if (url.pathname === '/api/local/hub') return settings.save(data.hubURL);
  if (url.pathname === '/api/local/create') {
    if (settings.url && data.base === settings.url)
      return meetingRequest(settings.url, '/api/hub/rooms', '', { title: data.title });
    const allowed = [`http://127.0.0.1:${port}`, ...addresses()];
    if (!allowed.includes(data.base)) throw new Error('请选择这台电脑 的局域网地址');
    const room = hub.create(data.title, { managed: true });
    return { invite: `${data.base}/room/${room.id}#key=${room.key}`, ownerClaim: room.ownerClaim };
  }
  if (url.pathname === '/api/local/join') return connector.join(data);
  if (url.pathname === '/api/local/bind') return connector.bind(data);
  if (url.pathname === '/api/local/leave') return connector.leave(data.id);
  if (url.pathname === '/api/local/upload') {
    const connection = connector.connection(data.id);
    return connector.files.upload(connection, { name: data.name, kind: 'upload' }, Buffer.from(data.base64 || '', 'base64'));
  }
  if (url.pathname === '/api/local/open-folder') {
    const location = await connector.fileLocation(data.id, data.fileReference || null);
    await openLocal(location.path, location.kind); return { ok: true };
  }
  if (url.pathname === '/api/local/stop') {
    connector.prepareStop();
    setTimeout(() => shutdown(), 200); return { ok: true };
  }
  if (url.pathname === '/api/local/action') {
    if (!['speak', 'ask', 'chat', 'discussion-start', 'discussion-stop', 'discussion-more'].includes(data.action)) throw new Error('会议操作无效');
    return connector.action(data.id, data.action, data.payload || {});
  }
  throw new Error('本机接口不存在');
}

/** 本机只读查询；列表查询和状态查询分开，避免轮询重复扫描所有对话。 */
async function localGet(url) {
  if (url.pathname === '/api/local/status') return { version: '0.11.0',
    addresses: addresses(), hubURL: settings.url, connections: connector.list(), dataDirectory: directory };
  if (url.pathname === '/api/local/threads') return connector.threads(url.searchParams.get('q') || '', url.searchParams.get('cursor'));
  if (url.pathname === '/api/local/account') return connector.account().then(identity => ({ name: identity.name, type: identity.type }));
  if (url.pathname === '/api/local/state') return connector.action(url.searchParams.get('id'), '');
  throw new Error('本机查询接口不存在');
}

/** 中心只公开健康状态和建房入口；不公开会议列表或任何Mac本机资源。 */
async function hubRoute(request, url) {
  if (!hubMode) throw new Error('当前不是会议中心');
  if (request.method === 'GET' && url.pathname === '/api/hub/status') return { mode: 'hub', version: '0.11.0' };
  if (request.method !== 'POST' || url.pathname !== '/api/hub/rooms') throw new Error('会议中心接口不存在');
  if (!(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new Error('建房请求必须使用JSON');
  if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}` && request.headers.origin !== `https://${request.headers.host}`)
    throw new Error('不允许其他网站创建会议');
  const data = await body(request); const room = hub.create(data.title, { managed: true });
  return { invite: `${publicURL}/room/${room.id}#key=${room.key}`, ownerClaim: room.ownerClaim };
}

/** 中心只分发管理员明确配置的平台包，不接受下载路径参数。 */
async function downloadPackage(response, platform) {
  const path = platform === 'windows' ? process.env.MEETING_WINDOWS_PACKAGE : process.env.MEETING_MAC_PACKAGE;
  const info = path ? await stat(path).catch(() => null) : null;
  if (!hubMode || !info?.isFile()) throw new Error(`${platform === 'windows' ? 'Windows' : 'Mac'}连接器安装包暂未就绪，请联系发起人`);
  response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': info.size,
    'Content-Disposition': `attachment; filename="Tongzhuo-Codex-${platform === 'windows' ? 'Windows' : 'Mac'}.zip"`, 'Cache-Control': 'no-store' });
  await pipeline(createReadStream(path), response);
}

/** 共享接口只按房间授权，不提供本机文件、会话列表或任意命令执行能力。 */
async function roomRoute(request, url) {
  const match = url.pathname.match(/^\/api\/rooms\/([\w-]+)(?:\/([a-z-]+))?$/);
  if (!match) throw new Error('会议接口不存在');
  const secret = request.headers.authorization?.replace(/^Bearer /, '');
  const room = hub.authorize(match[1], secret);
  hub.expire(room);
  const action = match[2];
  if (request.method === 'GET' && !action) return roomSnapshot(request, room);
  if (request.method !== 'POST') throw new Error('不支持这种会议请求方式');
  const data = await body(request);
  if (action === 'web-join' || data.guestId) throw new Error('网页访客入口已取消，请携带Codex上下文入会');
  if (action?.startsWith('binding-') && !hubMode) throw new Error('请在统一会议中心发起入会');
  if (action === 'binding-start') return bindings.start(room, data.ownerClaim);
  if (action === 'binding-status') return bindings.status(room, data);
  if (action === 'binding-check') { nativeTransport(request); bindings.pending(room, data.ticket); return { valid: true }; }
  if (action === 'members') {
    nativeTransport(request);
    if (data.contextBound !== true) throw new Error('请升级本机连接器并先确认原对话上下文');
    return hub.register(room, data.name, data.protocol, true);
  }
  const member = roomActor(request, room, action, data);
  if (action === 'room-dissolve') return dissolutions.start(room, member);
  if (action === 'member-exit') return hub.removeMember(room, member, member.id);
  if (action === 'member-remove') return hub.removeMember(room, member, data.targetId);
  if (action === 'binding-complete') return bindings.finish(room, member, data);
  if (action === 'poll') return hub.next(room, member);
  if (action === 'heartbeat') return hub.heartbeat(room, member, data);
  if (action === 'discussion-start') return hub.discussions.start(room, member, data);
  if (action === 'discussion-stop') return hub.discussions.stop(room, `${member.name}手动停止`);
  if (action === 'discussion-more') return hub.discussions.more(room, member);
  if (action === 'files') return publish(hub, fileStore, room, member, data);
  if (action === 'speak') return hub.speak(room, member, data.text);
  if (action === 'chat') return hub.chat(room, member, data.text, data.referenceIds || [], data.fileReferences || []);
  if (action === 'ask') return hub.ask(room, member, data.targetId, data.question);
  if (action === 'complete') return hub.complete(room, member, data);
  if (action === 'leave') { member.seenAt = 0; hub.save(); return { ok: true }; }
  throw new Error('会议操作不存在');
}

/** 中心未绑定只提供标题等入会元信息，不提供聊天记录、成员或附件。 */
function roomSnapshot(request, room) {
  const session = request.headers['x-meeting-session'];
  if (session) return { ...hub.snapshot(room), viewer: bindings.viewer(room, session) };
  if (request.headers['x-meeting-member']) {
    nativeTransport(request);
    hub.worker(room, request.headers['x-meeting-member'], request.headers['x-meeting-secret']); return hub.snapshot(room);
  }
  return { id: room.id, title: room.title, protocol: 3, requiresBinding: true };
}

/** 网页会话只能代表已绑定的本人，不能领取模型任务或替连接器保持在线。 */
function roomActor(request, room, action, data) {
  if (data.session) {
    if (!hubMode || !['chat', 'files', 'discussion-start', 'discussion-stop', 'discussion-more', 'member-exit', 'member-remove', 'room-dissolve'].includes(action))
      throw new Error('网页身份不能执行Codex连接器操作');
    return bindings.actor(room, data.session);
  }
  nativeTransport(request); return hub.worker(room, data.memberId, data.memberSecret, data.protocol);
}

/** 原生协议不接受浏览器调用；此标记区分协议，不冒充远程可信执行证明。 */
function nativeTransport(request) {
  if (request.headers.origin || request.headers['sec-fetch-site'] ||
      request.headers['x-meeting-connector'] !== 'codex-context-v1')
    throw new Error('此步骤只能由已选择原对话的本机Codex连接器完成，请升级并使用过渡页');
}

/** 附件访问也执行入会与在线校验，不能绕过聊天入口直接读取文件。 */
function fileAccess(request, room) {
  if (request.headers['x-meeting-session']) { bindings.actor(room, request.headers['x-meeting-session']); return; }
  if (!request.headers['x-meeting-member']) throw new Error('请先携带Codex上下文入会后访问文件');
  nativeTransport(request);
  hub.worker(room, request.headers['x-meeting-member'], request.headers['x-meeting-secret']);
}

/** 经过本机身份或房间密钥校验后下载附件，不接受客户端传入文件路径。 */
async function downloadRoute(request, url, response) {
  let store = fileStore; let room; let meta;
  if (url.pathname === '/api/local/file') {
    localOnly(request);
    const connection = connector.connection(url.searchParams.get('id'));
    room = await connector.action(connection.id, '');
    meta = (room.files || []).find(item => item.id === url.searchParams.get('fileId'));
    store = connector.files.store;
    if (meta) await connector.files.sync(connection, [meta]);
  } else {
    const match = url.pathname.match(/^\/api\/rooms\/([\w-]+)\/files\/([a-f0-9]+)$/);
    if (!match) throw new Error('文件接口不存在');
    room = hub.authorize(match[1], request.headers.authorization?.replace(/^Bearer /, ''));
    fileAccess(request, room);
    meta = (room.files || []).find(item => item.id === match[2]);
  }
  if (!meta) throw new Error('会议文件不存在');
  const bytes = await store.read(room.id, meta);
  response.writeHead(200, { 'Content-Type': meta.mime, 'Content-Length': bytes.length,
    'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(meta.name)}` });
  response.end(bytes);
}

/** 只服务明确列出的前端文件，避免路径穿越和源码下载。 */
async function staticRoute(url, response) {
  const files = { '/': 'index.html', '/app.js': 'app.js', '/files-ui.js': 'files-ui.js',
    '/discussion-ui.js': 'discussion-ui.js', '/chat-shell.js': 'chat-shell.js', '/web-workspace.js': 'web-workspace.js', '/connector-ui.js': 'connector-ui.js', '/style.css': 'style.css' };
  const file = url.pathname === '/' || url.pathname.startsWith('/room/') ? hubMode ? 'index.html' : 'connector.html' : files[url.pathname];
  if (!file) { response.writeHead(404); response.end('页面不存在'); return; }
  const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
  response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
  response.end(await readFile(join(root, 'public', file)));
}

/** 统一处理请求与错误，不向客户端回传堆栈或登录信息。 */
async function handle(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/runtime-config.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(`window.MEETING_WEB=${hubMode};`); return;
    }
    if (request.method === 'GET' && ['/download/mac', '/download/windows'].includes(url.pathname))
      return await downloadPackage(response, url.pathname.endsWith('/windows') ? 'windows' : 'mac');
    if (hubMode && url.pathname.startsWith('/api/local/')) throw new Error('会议中心不提供本机Codex、目录或控制接口，请在自己的电脑打开连接器');
    if (url.pathname.startsWith('/api/hub/')) return json(response, await hubRoute(request, url));
    if (request.method === 'GET' && (url.pathname === '/api/local/file' || /\/files\/[a-f0-9]+$/.test(url.pathname)))
      return await downloadRoute(request, url, response);
    if (url.pathname.startsWith('/api/local/')) return json(response, await localRoute(request, url));
    if (url.pathname.startsWith('/api/rooms/')) return json(response, await roomRoute(request, url));
    if (request.method !== 'GET') throw new Error('不支持这种请求方式');
    await staticRoute(url, response);
  } catch (error) {
    if (!response.headersSent) json(response, { error: error.message || '请求未完成，请重试',
      ...(typeof error.code === 'string' && (error.code.startsWith('BINDING_') || ['MEMBER_REMOVED', 'ROOM_GONE'].includes(error.code)) ? { code: error.code } : {}) }, 400);
    else response.end();
  }
}

const server = http.createServer(handle);
server.requestTimeout = 20000; server.headersTimeout = 15000;
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，请使用已打开的连接器或更换端口。` : error.message);
  connector?.close(); process.exit(1);
});
server.listen(port, '0.0.0.0', () => console.log(`${hubMode ? '同桌会议中心' : 'Codex 会议实验版'}：${hubMode ? publicURL : `http://127.0.0.1:${port}`}`));
const expiryTimer = setInterval(() => {
  for (const room of Object.values(hub.rooms)) hub.expire(room);
  void dissolutions.resume();
}, 1000);
expiryTimer.unref();

/** 退出时停止自有服务，保留本机记录供下次查看。 */
function shutdown() {
  clearInterval(expiryTimer); connector?.close(); server.close(); setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
