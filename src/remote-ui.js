'use strict';

// Automatic UI updates for the dashboard and guest portal.
// The desktop app downloads the small UI file set (HTML, CSS, JS) from the SYNTHNET website,
// checks every file against the published SHA-256 manifest, and keeps a verified local copy.
// The local server serves that copy when it is valid and falls back to the bundled files otherwise.
// The app version stays the same; only these UI files can change without a new installer.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_BASE_URL = 'https://synthnetdesktop.anonymiketech.space/desktop-ui/';
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MANIFEST_FORMAT = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const ALLOWED = {
  admin: ['index.html', 'admin.js', 'greeting.js', 'insights.js', 'sms.js', 'sound.js', 'tv.js', 'notifications.js', 'dashboard-redesign.css', 'dashboard-shell.js', 'desktop.js', 'festive.js'],
  portal: ['index.html', 'portal.js', 'greeting.js', 'paypopup.js', 'connectsound.js']
};
const ALLOWED_PATHS = new Set(Object.entries(ALLOWED).flatMap(([kind, names]) => names.map((name) => `${kind}/${name}`)));
const BUNDLED_DIRS = { admin: path.join(__dirname, '..', 'admin-ui'), portal: path.join(__dirname, '..', 'public') };

function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || manifest.format !== MANIFEST_FORMAT) return null;
  const files = manifest.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return null;
  const keys = Object.keys(files);
  if (keys.length !== ALLOWED_PATHS.size) return null;
  const out = {};
  for (const key of ALLOWED_PATHS) {
    const entry = files[key];
    if (!entry || typeof entry !== 'object') return null;
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) return null;
    if (!Number.isInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > MAX_FILE_BYTES) return null;
    out[key] = { sha256: entry.sha256, bytes: entry.bytes };
  }
  return out;
}

function manifestId(files) {
  const canonical = Object.keys(files).sort().map((key) => `${key}:${files[key].sha256}:${files[key].bytes}`).join('\n');
  return sha256(Buffer.from(canonical)).slice(0, 16);
}

function safeBaseUrl(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '') + '/';
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

function createRemoteUi({ cacheDir, baseUrl, fetchImpl, enabled, now = Date.now, timeoutMs = 10000 } = {}) {
  const getCacheDir = () => cacheDir || path.join(require('./config').DATA_DIR, 'ui-cache');
  const isEnabled = () => (enabled !== undefined ? Boolean(enabled) : String(process.env.SYNTHNET_UI_UPDATES || 'true').toLowerCase() !== 'false');
  const getBaseUrl = () => safeBaseUrl(baseUrl || process.env.SYNTHNET_UI_URL || DEFAULT_BASE_URL);
  let timer = null;

  function readCurrent(root) {
    const pointer = readJson(path.join(root, 'current.json'));
    if (!pointer || pointer.format !== MANIFEST_FORMAT || !/^[a-f0-9]{16}$/.test(String(pointer.id || ''))) return null;
    const files = validateManifest({ format: MANIFEST_FORMAT, files: pointer.files });
    if (!files || manifestId(files) !== pointer.id) return null;
    if (!fs.existsSync(path.join(root, 'v', pointer.id))) return null;
    return { id: pointer.id, files, appliedAt: pointer.appliedAt || '' };
  }

  function current() {
    const found = readCurrent(getCacheDir());
    return found ? { id: found.id, appliedAt: found.appliedAt } : null;
  }

  function resolve(kind, name) {
    const key = `${kind}/${name}`;
    if (!ALLOWED_PATHS.has(key)) return null;
    const root = getCacheDir();
    const cached = readCurrent(root);
    if (!cached) return null;
    const entry = cached.files[key];
    const file = path.join(root, 'v', cached.id, kind, name);
    try {
      const buffer = fs.readFileSync(file);
      if (buffer.length !== entry.bytes || sha256(buffer) !== entry.sha256) return null;
      return file;
    } catch { return null; }
  }

  function prune(root, keepId) {
    try {
      for (const entry of fs.readdirSync(path.join(root, 'v'))) {
        if (entry !== keepId) fs.rmSync(path.join(root, 'v', entry), { recursive: true, force: true });
      }
    } catch { /* old cache cleanup is best effort */ }
    try {
      for (const entry of fs.readdirSync(root)) {
        if (/^\.(staging|current)-/.test(entry)) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  }

  async function refresh() {
    if (!isEnabled()) return { ok: false, skipped: 'disabled' };
    const base = getBaseUrl();
    if (!base) return { ok: false, error: 'unsafe_base_url' };
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') return { ok: false, error: 'fetch_unavailable' };
    const request = (url) => doFetch(url, { headers: { accept: '*/*', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });

    let manifest;
    try {
      const response = await request(base + 'manifest.json');
      if (!response || !response.ok) return { ok: false, error: 'manifest_unavailable' };
      manifest = await response.json();
    } catch { return { ok: false, error: 'network_unavailable' }; }
    const files = validateManifest(manifest);
    if (!files) return { ok: false, error: 'manifest_invalid' };

    const id = manifestId(files);
    const root = getCacheDir();
    const cached = readCurrent(root);
    if (cached && cached.id === id) return { ok: true, updated: false, unchanged: true, id };

    const staging = path.join(root, `.staging-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    const discard = (result) => { try { fs.rmSync(staging, { recursive: true, force: true }); } catch {} return result; };
    try {
      for (const [key, entry] of Object.entries(files)) {
        const response = await request(base + key);
        if (!response || !response.ok) return discard({ ok: false, error: 'file_unavailable', file: key });
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length !== entry.bytes || sha256(buffer) !== entry.sha256) return discard({ ok: false, error: 'file_integrity_failed', file: key });
        const dest = path.join(staging, ...key.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buffer, { mode: 0o644 });
      }
      const finalDir = path.join(root, 'v', id);
      fs.mkdirSync(path.join(root, 'v'), { recursive: true });
      if (fs.existsSync(finalDir)) fs.rmSync(staging, { recursive: true, force: true });
      else {
        try { fs.renameSync(staging, finalDir); }
        catch (error) {
          if (fs.existsSync(finalDir)) fs.rmSync(staging, { recursive: true, force: true });
          else throw error;
        }
      }
      const pointer = { format: MANIFEST_FORMAT, id, appliedAt: new Date(now()).toISOString(), files };
      const temporary = path.join(root, `.current-${process.pid}.json`);
      fs.writeFileSync(temporary, JSON.stringify(pointer));
      fs.renameSync(temporary, path.join(root, 'current.json'));
      prune(root, id);
      return { ok: true, updated: true, id };
    } catch {
      return discard({ ok: false, error: 'apply_failed' });
    }
  }

  function start({ intervalMs } = {}) {
    if (!isEnabled()) return false;
    const ms = Number(intervalMs || process.env.SYNTHNET_UI_INTERVAL_MS) || DEFAULT_INTERVAL_MS;
    stop();
    refresh().catch(() => {});
    timer = setInterval(() => { refresh().catch(() => {}); }, ms);
    if (timer.unref) timer.unref();
    return true;
  }

  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { refresh, resolve, current, start, stop, isEnabled, baseUrl: getBaseUrl, cacheDir: getCacheDir };
}

function bundledPath(kind, name) {
  if (!ALLOWED_PATHS.has(`${kind}/${name}`)) return null;
  return path.join(BUNDLED_DIRS[kind], name);
}

const defaultUi = createRemoteUi();

module.exports = {
  createRemoteUi, validateManifest, manifestId, safeBaseUrl, bundledPath,
  ALLOWED, DEFAULT_BASE_URL, DEFAULT_INTERVAL_MS, MANIFEST_FORMAT,
  refresh: defaultUi.refresh, resolve: defaultUi.resolve, current: defaultUi.current,
  start: defaultUi.start, stop: defaultUi.stop, isEnabled: defaultUi.isEnabled, baseUrl: defaultUi.baseUrl
};
