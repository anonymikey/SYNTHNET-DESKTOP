const { execFile } = require('child_process');
const path = require('path');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'set-hotspot.ps1');

const defaults = () => ({
  ssid: process.env.HOTSPOT_SSID || 'SYNTHNET_VOUCHER_HOTSPOT',
  password: process.env.HOTSPOT_PASSWORD || '12345678'
});

// Args go through execFile (no shell), and are validated, so nothing here can inject commands.
const okText = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max &&
  /^[\x20-\x7E]+$/.test(s) && !s.startsWith('-');

function parsePowerShellResult(stdout, stderr, error) {
  const lines = String(stdout || '').replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      const result = JSON.parse(lines[index]);
      if (result && typeof result === 'object' && !Array.isArray(result)) return result;
    } catch {}
  }
  const details = [String(stderr || '').trim(), String(stdout || '').trim(), error?.message].filter(Boolean);
  return { ok: false, message: (details.join('\n') || 'PowerShell returned no diagnostic output.').slice(0, 800) };
}

function createHotspotRunner({ execFileImpl = execFile, platform = process.platform, scriptPath = SCRIPT, timeoutMs = 90000 } = {}) {
  return function run(action, opts = {}) {
    return new Promise((resolve) => {
      if (platform !== 'win32') return resolve({ ok: false, message: 'Hotspot control only works on Windows.' });
      const d = defaults();
      const ssid = opts.ssid || d.ssid, password = opts.password || d.password;
      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Action', action];
      if (action === 'apply') {
        if (!okText(ssid, 1, 32)) return resolve({ ok: false, message: 'SSID must be 1-32 plain characters and not start with "-".' });
        if (!okText(password, 8, 63)) return resolve({ ok: false, message: 'Password must be 8-63 plain characters and not start with "-".' });
        args.push('-Ssid', ssid, '-Password', password);
      }
      execFileImpl('powershell.exe', args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
        resolve(parsePowerShellResult(stdout, stderr, error));
      });
    });
  };
}

const run = createHotspotRunner();
module.exports = { run, defaults, parsePowerShellResult, createHotspotRunner };

// CLI:  node src/hotspot.js apply | start | stop | status
if (require.main === module) {
  require('dotenv').config();
  const action = process.argv[2] || 'status';
  run(action).then((result) => { console.log(result); process.exit(result.ok ? 0 : 1); });
}
