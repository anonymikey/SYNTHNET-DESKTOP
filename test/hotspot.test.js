'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHotspotRunner, parsePowerShellResult } = require('../src/hotspot');

function fakeExecFile(reply) {
  const calls = [];
  const execFileImpl = (...args) => { calls.push(args); const callback = args.at(-1); callback(reply.error || null, reply.stdout || '', reply.stderr || ''); };
  return { calls, execFileImpl };
}

test('hotspot runner calls Windows PowerShell safely and returns native status diagnostics', async () => {
  const reply = { stdout: 'noise\n{"ok":false,"message":"Start failed: WiFiDeviceOff","tetheringStatus":"WiFiDeviceOff","internetProfile":"Ethernet","connectivity":"InternetAccess"}\n' };
  const fake = fakeExecFile(reply);
  const run = createHotspotRunner({ execFileImpl: fake.execFileImpl, platform: 'win32', scriptPath: 'C:\\app\\set-hotspot.ps1' });
  const result = await run('apply', { ssid: 'SYNTHNET_TEST', password: 'test-password-1' });
  assert.equal(result.tetheringStatus, 'WiFiDeviceOff');
  assert.equal(result.internetProfile, 'Ethernet');
  const [executable, args, options] = fake.calls[0];
  assert.equal(executable, 'powershell.exe');
  assert.ok(args.includes('-NonInteractive'));
  assert.ok(args.includes('C:\\app\\set-hotspot.ps1'));
  assert.equal(options.windowsHide, true);
  assert.equal(options.timeout, 90000);
  assert.equal(args[args.indexOf('-Password') + 1], 'test-password-1');
  assert.ok(!args.includes('-Command'));
});

test('runner rejects unsafe hotspot settings before invoking PowerShell', async () => {
  const fake = fakeExecFile({ stdout: '{"ok":true}' });
  const run = createHotspotRunner({ execFileImpl: fake.execFileImpl, platform: 'win32' });
  const result = await run('apply', { ssid: '-bad', password: '12345678' });
  assert.equal(result.ok, false);
  assert.match(result.message, /SSID/);
  assert.equal(fake.calls.length, 0);
});

test('runner reports unsupported platforms without starting a process', async () => {
  const fake = fakeExecFile({ stdout: '{"ok":true}' });
  const run = createHotspotRunner({ execFileImpl: fake.execFileImpl, platform: 'linux' });
  const result = await run('start');
  assert.equal(result.ok, false);
  assert.match(result.message, /Windows/);
  assert.equal(fake.calls.length, 0);
});

test('malformed or empty PowerShell output retains stdout, stderr, and process errors', () => {
  const result = parsePowerShellResult('native API failure detail', 'PowerShell warning', new Error('exit code 1'));
  assert.equal(result.ok, false);
  assert.match(result.message, /native API failure detail/);
  assert.match(result.message, /PowerShell warning/);
  assert.match(result.message, /exit code 1/);
});

test('parser handles a BOM and JSON after PowerShell informational output', () => {
  assert.deepEqual(parsePowerShellResult('\uFEFFStarting WinRT...\n{"ok":true,"state":"On"}\n', '', null), { ok: true, state: 'On' });
});
