import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meetingPermissions, toml } from '../lib/permissions.mjs';
import { CodexRpc } from '../lib/rpc.mjs';

test('macOS实际允许原项目和outputs写入，拒绝邻接目录及替换共享目录', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'meeting-permission-test-')));
  const project = join(base, 'project'); const shared = join(base, 'shared');
  for (const directory of [project, shared, join(shared, 'outputs'), join(shared, 'uploads'), join(base, 'outside')]) await mkdir(directory);
  await writeFile(join(base, 'outside', 'secret.txt'), '不应读到');
  const permission = meetingPermissions(project, shared, 'test');
  const args = Object.entries(permission.config).flatMap(([key, value]) => ['-c', `${key}=${toml(value)}`]);
  const rpc = new CodexRpc(args);
  t.after(async () => { rpc.close(); await rm(base, { recursive: true, force: true }); });
  await rpc.start();
  for (const path of [join(project, 'ok'), join(shared, 'outputs', 'ok')]) {
    const result = await rpc.call('command/exec', { command: ['/usr/bin/touch', path], cwd: project, permissionProfile: permission.profile });
    assert.equal(result.exitCode, 0, result.stderr);
  }
  for (const command of [['/bin/cat', join(base, 'outside', 'secret.txt')],
    ['/usr/bin/touch', join(base, 'outside', 'bad')], ['/bin/mv', join(shared, 'outputs'), join(shared, 'renamed')]]) {
    const result = await rpc.call('command/exec', { command, cwd: project, permissionProfile: permission.profile });
    assert.notEqual(result.exitCode, 0);
  }
});
