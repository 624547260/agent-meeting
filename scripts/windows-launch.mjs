import { readFile, mkdir, lstat } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { dataDirectory, openLocal } from './app/lib/platform.mjs';
import { switchConnector } from './app/lib/launcher.mjs';
const resources = dirname(fileURLToPath(import.meta.url));

/** 后台运行包内服务，保留用户状态和日志，不要求安装Node。 */
function startServer(directory) {
  const log = openSync(join(directory, 'connector.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [join(resources, 'app', 'server.mjs')], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log],
      env: { ...process.env, MEETING_DATA_DIR: directory } });
    child.on('error', () => {}); child.unref();
  } finally { closeSync(log); }
}

/** 外层PowerShell已持有系统互斥锁，本层沿用Mac的版本检查和空闲升级逻辑。 */
async function launch() {
  if (process.platform !== 'win32') throw new Error('此启动器只能在Windows运行');
  const port = Number(process.env.MEETING_PORT || 4319);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本机连接端口无效');
  const directory = dataDirectory();
  const metadata = JSON.parse(await readFile(join(resources, 'app/package.json'), 'utf8'));
  if (metadata?.name !== 'codex-meeting-experiment') throw new Error('连接器安装包不完整，请完整解压后重试');
  await mkdir(directory, { recursive: true });
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('本机数据目录不能是符号链接');
  process.env.MEETING_HUB_URL ||= '';
  await switchConnector({ base: `http://127.0.0.1:${port}`, targetVersion: metadata.version,
    startServer: () => startServer(directory), openPage: url => openLocal(url, 'page') });
}
launch().catch(error => { console.error(error?.message || '启动失败，请稍后重试'); process.exitCode = 1; });
