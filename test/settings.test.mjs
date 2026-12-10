import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HubSettings, hubOrigin } from '../lib/settings.mjs';

test('中心配置只接受纯服务器源，拒绝凭据和包含密钥的邀请链接', () => {
  for (const value of [null, 'file:///tmp', 'http://user:password@example.com', 'http://example.com/room/a#key=secret', 'http://example.com/?token=secret'])
    assert.throws(() => hubOrigin(value));
  assert.equal(hubOrigin('http://meeting.example.invalid:4319/'), 'http://meeting.example.invalid:4319');
});

test('中心配置重启恢复，清空配置不会被启动默认值覆盖', t => {
  const directory = mkdtempSync(join(tmpdir(), 'meeting-settings-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const settings = new HubSettings(directory, 'http://meeting.example.invalid:4319'); settings.save('http://127.0.0.1:4321');
  assert.equal(new HubSettings(directory).url, 'http://127.0.0.1:4321'); settings.save('');
  assert.equal(new HubSettings(directory, 'http://meeting.example.invalid:4319').url, '');
});
