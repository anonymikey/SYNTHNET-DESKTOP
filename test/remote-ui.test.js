'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRemoteUi, validateManifest, ALLOWED } = require('../src/remote-ui');
const { buildManifest } = require('../scripts/sync-desktop-ui');

const BASE = 'https://synthnetdesktop.anonymiketech.space/desktop-ui/';
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'synthnet-ui-'));

function makePackage(label = 'v1', overrides = {}) {
  const files = {}, content = {};
  for (const [kind, names] of Object.entries(ALLOWED)) for (const name of names) {
    const key = `${kind}/${name}`;
    content[key] = Buffer.from(overrides[key] ?? `/* ${label} ${key} */\n`);
    files[key] = { sha256: sha(content[key]), bytes: content[key].length };
  }
  return { manifest: { format: 1, files }, content };
}

function fakeFetch(pkg, options = {}) {
  return async (url) => {
    if (options.offline) throw new Error('offline');
    if (url === BASE + 'manifest.json') {
      if (options.manifest) return { ok: true, status: 200, async json() { return options.manifest; } };
      return { ok: true, status: 200, async json() { return pkg.manifest; } };
    }
    const key = url.startsWith(BASE) ? url.slice(BASE.length) : '';
    if (options.corrupt === key) { const bad = Buffer.from('tampered'); return { ok: true, status: 200, async arrayBuffer() { return bad; } }; }
    if (options.missing === key || !pkg.content[key]) return { ok: false, status: 404, async arrayBuffer() { return Buffer.alloc(0); } };
    return { ok: true, status: 200, async arrayBuffer() { return pkg.content[key]; } };
  };
}

test('remote UI downloads, verifies, and serves the published UI files', async (t) => {
  const cacheDir = tempDir(); t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const pkg = makePackage('first');
  const ui = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(pkg) });
  const result = await ui.refresh();
  assert.equal(result.ok, true); assert.equal(result.updated, true);
  assert.ok(ui.current());
  for (const [kind, names] of Object.entries(ALLOWED)) for (const name of names) {
    const file = ui.resolve(kind, name);
    assert.ok(file, `${kind}/${name} should resolve from cache`);
    assert.deepEqual(fs.readFileSync(file), pkg.content[`${kind}/${name}`]);
  }
  assert.equal(ui.resolve('admin', '../server.js'), null);
  const again = await ui.refresh();
  assert.equal(again.ok, true); assert.equal(again.updated, false); assert.equal(again.unchanged, true);
});

test('a bad or offline update keeps the previous working UI', async (t) => {
  const cacheDir = tempDir(); t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const first = makePackage('first');
  await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(first) }).refresh();

  const second = makePackage('second');
  const tampered = await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(second, { corrupt: 'admin/admin.js' }) }).refresh();
  assert.equal(tampered.ok, false); assert.equal(tampered.error, 'file_integrity_failed');
  let ui = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(first) });
  assert.deepEqual(fs.readFileSync(ui.resolve('admin', 'admin.js')), first.content['admin/admin.js']);
  assert.deepEqual(fs.readFileSync(ui.resolve('portal', 'portal.js')), first.content['portal/portal.js']);

  const offline = await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(second, { offline: true }) }).refresh();
  assert.equal(offline.ok, false); assert.equal(offline.error, 'network_unavailable');
  ui = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(first) });
  assert.deepEqual(fs.readFileSync(ui.resolve('admin', 'index.html')), first.content['admin/index.html']);

  const missing = await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(second, { missing: 'portal/index.html' }) }).refresh();
  assert.equal(missing.ok, false); assert.equal(missing.error, 'file_unavailable');
  ui = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(first) });
  assert.deepEqual(fs.readFileSync(ui.resolve('portal', 'index.html')), first.content['portal/index.html']);
});

test('a valid new package replaces the cached UI', async (t) => {
  const cacheDir = tempDir(); t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const first = makePackage('first'), second = makePackage('second');
  await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(first) }).refresh();
  const result = await createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(second) }).refresh();
  assert.equal(result.ok, true); assert.equal(result.updated, true);
  const ui = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(second) });
  assert.deepEqual(fs.readFileSync(ui.resolve('portal', 'portal.js')), second.content['portal/portal.js']);
  const versions = fs.readdirSync(path.join(cacheDir, 'v'));
  assert.equal(versions.length, 1, 'old cached version should be pruned');
});

test('manifest validation rejects unknown, missing, oversized, and unsafe entries', () => {
  const pkg = makePackage('valid');
  assert.ok(validateManifest(pkg.manifest));
  const clone = () => JSON.parse(JSON.stringify(pkg.manifest));
  const extra = clone(); extra.files['admin/../../server.js'] = { sha256: 'a'.repeat(64), bytes: 10 };
  assert.equal(validateManifest(extra), null);
  const missing = clone(); delete missing.files['admin/index.html'];
  assert.equal(validateManifest(missing), null);
  const badHash = clone(); badHash.files['admin/index.html'].sha256 = 'not-a-hash';
  assert.equal(validateManifest(badHash), null);
  const tooBig = clone(); tooBig.files['admin/index.html'].bytes = 50 * 1024 * 1024;
  assert.equal(validateManifest(tooBig), null);
  assert.equal(validateManifest({ format: 2, files: pkg.manifest.files }), null);
});

test('updates refuse insecure non-local sources and can be disabled', async (t) => {
  const cacheDir = tempDir(); t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const pkg = makePackage('first');
  const insecure = createRemoteUi({ cacheDir, baseUrl: 'http://example.com/desktop-ui/', fetchImpl: fakeFetch(pkg) });
  const result = await insecure.refresh();
  assert.equal(result.ok, false); assert.equal(result.error, 'unsafe_base_url');
  assert.equal(insecure.resolve('admin', 'index.html'), null);
  const disabled = createRemoteUi({ cacheDir, baseUrl: BASE, fetchImpl: fakeFetch(pkg), enabled: false });
  assert.equal((await disabled.refresh()).skipped, 'disabled');
  assert.equal(disabled.start(), false);
});

test('website copy of the desktop UI matches the app files and manifest', () => {
  const root = path.join(__dirname, '..');
  const out = path.join(root, 'website', 'src', 'desktop-ui');
  const { manifest, contents } = buildManifest();
  const published = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(published, manifest, 'run npm run sync:desktop-ui after changing UI files');
  for (const [key, data] of Object.entries(contents)) {
    const file = path.join(out, ...key.split('/'));
    assert.ok(fs.existsSync(file), `missing ${key} in website/src/desktop-ui`);
    assert.deepEqual(fs.readFileSync(file), data, `${key} in website/src/desktop-ui is stale; run npm run sync:desktop-ui`);
  }
});
