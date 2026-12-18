'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/release.js'), 'utf8');
const latestStable = { version: '0.0.7', tag: 'v0.0.7', name: 'SYNTHNET Desktop v0.0.7', publishedAt: '2026-12-18T00:00:00Z', prerelease: false, installer: { name: 'SYNTHNET-Setup-0.0.7.exe' }, notes: 'Latest stable.' };
const olderStable = { version: '0.0.6', tag: 'v0.0.6', name: 'SYNTHNET Desktop v0.0.6', publishedAt: '2026-12-17T00:00:00Z', prerelease: false, installer: { name: 'SYNTHNET-Setup-0.0.6.exe' }, notes: 'Previous build.' };
const newerPrerelease = { version: '0.0.8-rc.1', tag: 'v0.0.8-rc.1', name: 'SYNTHNET Desktop preview', publishedAt: '2026-12-19T00:00:00Z', prerelease: true, installer: { name: 'SYNTHNET-Setup-0.0.8-rc.1.exe' }, notes: 'Preview build.' };

async function renderPage(search, releases) {
  const root = { innerHTML: '' };
  const year = { textContent: '' };
  const document = { querySelector(selector) { return selector === '#release-detail' ? root : selector === '#year' ? year : null; } };
  const fetch = async () => ({ ok: true, json: async () => ({ releases }) });
  vm.runInNewContext(source, { document, location: { search }, fetch, URLSearchParams, Intl, Date, Number, String, Error, Array, Object, encodeURIComponent }, { filename: 'website/src/release.js' });
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
  return root.innerHTML;
}

test('older release detail warns it is unsupported and links to the newest stable installer', async () => {
  const html = await renderPage('?version=0.0.6', [newerPrerelease, latestStable, olderStable]);
  assert.match(html, /Archived release — no longer maintained/);
  assert.match(html, /may be unsafe or miss important security fixes/);
  assert.match(html, /Always choose the newest stable release/);
  assert.match(html, /href="\/release\?version=0\.0\.7">v0\.0\.7/);
  assert.match(html, /Windows 10/);
  assert.match(html, /Windows 11/);
  assert.match(html, />x64</);
});

test('newest stable detail is not labeled archived even if a newer prerelease exists', async () => {
  const html = await renderPage('?version=0.0.7', [newerPrerelease, latestStable, olderStable]);
  assert.doesNotMatch(html, /release-archive-notice/);
  assert.match(html, /LATEST STABLE/);
  assert.match(html, /Windows 10/);
  assert.match(html, /Windows 11/);
});

test('prerelease detail warns operators to use the newest stable release', async () => {
  const html = await renderPage('?version=0.0.8-rc.1', [newerPrerelease, latestStable, olderStable]);
  assert.match(html, /Pre-release build/);
  assert.match(html, /may be incomplete or unstable/);
  assert.match(html, /href="\/release\?version=0\.0\.7">v0\.0\.7/);
});
