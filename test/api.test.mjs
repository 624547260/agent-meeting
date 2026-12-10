import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import http from 'node:http';

/** 原始 HTTP 请求用于验证 Host，Node fetch 会自行替换 Host 头。 */
function foreignHost() {
  return new Promise((resolve, reject) => {
    const request = http.get('http://127.0.0.1:14329/api/local/status', {
      headers: { 'X-Meeting-Local': '1', Host: 'attacker.example:14329' },
    }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
}

/** 独立子进程验证真实 HTTP 权限边界，不调用模型。 */
test('HTTP 接口拒绝跨站控制、远端 Host、凭据缺失及源码读取', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'meeting-http-test-'));
  const child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env,
    MEETING_PORT: '14329', MEETING_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { child.kill(); await once(child, 'exit'); rmSync(directory, { recursive: true, force: true }); });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('测试服务启动失败'); })]);
  const base = 'http://127.0.0.1:14329';
  assert.equal((await fetch(`${base}/api/local/status`)).status, 400);
  assert.equal((await fetch(`${base}/api/local/status`, { headers: { 'X-Meeting-Local': '1', Origin: 'https://untrusted.example' } })).status, 400);
  assert.equal(await foreignHost(), 400);
  assert.equal((await fetch(`${base}/server.mjs`)).status, 404);
  assert.equal((await fetch(`${base}/api/rooms/missing`)).status, 400);
  const response = await fetch(`${base}/api/local/status`, { headers: { 'X-Meeting-Local': '1' } });
  assert.equal(response.status, 200); assert.equal((await response.json()).version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
  const page = await fetch(base); assert.equal(page.status, 200);
  assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  assert.ok(page.headers.get('content-security-policy').includes("img-src 'self' blob:"));
});
