import test from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { validName } from '../lib/files.mjs';
import { meetingPermissions } from '../lib/permissions.mjs';

// Windows 附件需能在每台成员电脑保存，不能让中心接受后再于同步阶段失败。
test('跨平台共享文件拒绝Windows保留名、流和非法字符', () => {
  for (const value of ['CON.md', 'nul.txt', 'COM1.pdf', 'LPT9.docx', 'a:b.md', 'a?.pdf', 'a|b.md', 'a"b.md', 'a<.md'])
    assert.throws(() => validName(value), /文件名/);
  assert.equal(validName('会议资料（确认版）.md'), '会议资料（确认版）.md');
});

test('Windows权限接受盘符目录并使用Windows分隔符，拒绝磁盘根目录', () => {
  const permission = meetingPermissions('C:\\work\\project', 'C:\\Users\\测试\\Documents\\同桌会议\\room', 'windows', win32);
  const filesystem = permission.config.permissions[permission.profile].filesystem;
  assert.equal(filesystem['C:\\work\\project'], 'write');
  assert.equal(filesystem['C:\\Users\\测试\\Documents\\同桌会议\\room\\outputs'], 'write');
  for (const project of ['C:\\', 'C:relative', '\\relative'])
    assert.throws(() => meetingPermissions(project, 'C:\\meetings', 'windows', win32), /目录/);
});

test('Windows数据目录使用LocalAppData，打开文件夹不经shell拼接', async () => {
  const platform = await import('../lib/platform.mjs');
  const env = { LOCALAPPDATA: 'C:\\Users\\测试用户\\AppData\\Local' };
  assert.equal(platform.dataDirectory('win32', env, 'C:\\Users\\测试用户'), 'C:\\Users\\测试用户\\AppData\\Local\\CodexMeetingExperiment');
  assert.deepEqual(platform.openCommand('C:\\Users\\测试用户\\Documents\\会议 & 资料', 'folder', 'win32'),
    { binary: 'explorer.exe', args: ['C:\\Users\\测试用户\\Documents\\会议 & 资料'] });
  assert.throws(() => platform.openCommand('https://evil.example', 'page', 'win32'), /地址/);
});

test('Windows定位优先显式exe或桌面内置exe，不执行npm的cmd脚本', async () => {
  const { windowsCodex } = await import('../lib/windows-codex.mjs');
  const executable = 'C:\\Program Files\\Codex\\resources\\codex.exe';
  assert.equal(windowsCodex({ env: { CODEX_BIN: executable }, exists: p => p === executable, discover: () => '' }), executable);
  assert.equal(windowsCodex({ env: {}, exists: p => p === executable, discover: () => executable }), executable);
  assert.throws(() => windowsCodex({ env: { CODEX_BIN: 'C:\\npm\\codex.cmd' }, exists: () => true, discover: () => '' }), /exe/);
  assert.throws(() => windowsCodex({ env: {}, exists: () => false, discover: () => '' }), /Codex/);
});
