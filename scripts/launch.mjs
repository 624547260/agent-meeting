import { readFile, chmod, mkdir, lstat } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { switchConnector } from './app/lib/launcher.mjs';

const exec = promisify(execFile);
const resources = dirname(fileURLToPath(import.meta.url));

/** 只启动包内当前Node与固定服务文件，日志使用原应用数据目录。 */
function startServer(directory) {
  const log = openSync(join(directory, 'connector.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [join(resources, 'app/server.mjs')], { detached: true,
      stdio: ['ignore', log, log], env: process.env });
    child.on('error', () => {}); child.unref();
  } finally { closeSync(log); }
}

/** 原生App统一入口，版本来自同一个安装包，保留已有账号、会议与分支。 */
async function launch() {
  const port = Number(process.env.MEETING_PORT || 4319);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本机连接端口无效');
  const directory = process.env.MEETING_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'CodexMeetingExperiment');
  const metadata = JSON.parse(await readFile(join(resources, 'app/package.json'), 'utf8'));
  if (metadata?.name !== 'codex-meeting-experiment') throw new Error('连接器安装包不完整，请重新解压');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('启动数据目录不能是符号链接');
  await chmod(directory, 0o700);
  await switchConnector({ base: `http://127.0.0.1:${port}`, targetVersion: metadata.version,
    startServer: () => startServer(directory), openPage: url => exec('/usr/bin/open', [url]) });
}

launch().catch(error => { console.error(error?.message || '启动未完成，请稍后重试'); process.exitCode = 1; });
