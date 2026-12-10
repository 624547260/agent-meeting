import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 使用当前用户的桌面安装清单定位真正CLI进程，不启动桌面窗口或npm包装脚本。 */
function discoverDesktop() {
  const script = fileURLToPath(new URL('../native/find-codex.ps1', import.meta.url));
  try { return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 128 * 1024 }).trim(); }
  catch { throw new Error('无法识别Windows Codex安装位置，请先打开并登录Codex；也可通过CODEX_BIN指定内置codex.exe'); }
}

/** 显式路径优先，随后定位桌面内置exe；参数可替换仅用于隔离平台边界测试。 */
export function windowsCodex({ env = process.env, exists = existsSync, discover = discoverDesktop } = {}) {
  if (env.CODEX_BIN) {
    if (!/\.exe$/i.test(env.CODEX_BIN) || !exists(env.CODEX_BIN)) throw new Error('CODEX_BIN必须指向存在的codex.exe，不能是cmd脚本');
    return env.CODEX_BIN;
  }
  const candidate = discover();
  if (typeof candidate === 'string' && /^[a-z]:[\\/]/i.test(candidate) && /[\\/]codex(?:-[\w-]+)?\.exe$/i.test(candidate) && exists(candidate)) return candidate;
  throw new Error('没有找到Windows Codex，请先安装并登录独立Codex桌面软件，再重新打开连接器');
}
