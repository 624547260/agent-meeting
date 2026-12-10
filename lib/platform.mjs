import path from 'node:path';
import { homedir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

/** 本机配置放入系统用户数据目录，不随便携包覆盖；可显式指定隔离测试目录。 */
export function dataDirectory(platform = process.platform, env = process.env, home = homedir()) {
  const paths = platform === 'win32' ? path.win32 : path;
  const directory = env.MEETING_DATA_DIR || (platform === 'win32'
    ? paths.join(env.LOCALAPPDATA || paths.join(home, 'AppData', 'Local'), 'CodexMeetingExperiment')
    : paths.join(home, 'Library', 'Application Support', 'CodexMeetingExperiment'));
  if (!paths.isAbsolute(directory)) throw new Error('本机数据目录必须是绝对路径');
  return directory;
}

/** 根据平台返回固定打开程序；不将路径和URL插入shell脚本。 */
export function openCommand(target, kind, platform = process.platform) {
  if (typeof target !== 'string' || !target || !['page', 'folder', 'reveal'].includes(kind)) throw new Error('打开目标无效');
  if (kind === 'page' && !/^http:\/\/127\.0\.0\.1:\d{4,5}\/?$/.test(target)) throw new Error('本机页面地址无效');
  if (kind !== 'page' && !(platform === 'win32' ? path.win32 : path).isAbsolute(target)) throw new Error('文件位置地址无效');
  if (platform === 'win32') {
    if (kind === 'reveal') return { binary: 'explorer.exe', args: ['/select,', target] };
    return kind === 'folder' ? { binary: 'explorer.exe', args: [target] }
      : { binary: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', target] };
  }
  return { binary: '/usr/bin/open', args: kind === 'reveal' ? ['-R', target] : [target] };
}

/** 等待系统确认打开操作，失败提示用户且不改变会议内容。 */
export async function openLocal(target, kind) {
  const command = openCommand(target, kind);
  try {
    if (process.platform === 'win32' && kind !== 'page') await openExplorer(command);
    else await exec(command.binary, command.args, { windowsHide: true, timeout: 10000 });
  }
  catch { throw new Error(kind !== 'page' ? '无法打开会议文件位置，请检查系统文件管理器' : `无法自动打开浏览器，请手动访问 ${target}`); }
}

/** Explorer可能交由已有进程后退出，按成功启动确认，不把其退出码1误报为失败。 */
function openExplorer(command) {
  return new Promise((resolve, reject) => {
    const child = spawn(command.binary, command.args, { windowsHide: true, stdio: 'ignore' });
    child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); });
  });
}
