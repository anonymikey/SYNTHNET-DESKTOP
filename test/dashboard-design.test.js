'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('redesigned dashboard navigation points to existing sections and preserves operator controls', () => {
  const html = read('admin-ui/index.html');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const links = [...html.matchAll(/<a\b[^>]*data-dashboard-link[^>]*href="#([^"]+)"/g)].map((match) => match[1]);
  assert.ok(links.length >= 8, 'desktop rail should expose the main operator work areas');
  assert.equal(new Set(links).size, links.length, 'navigation destinations should be unique');
  for (const target of links) assert.ok(ids.has(target), `navigation target #${target} must exist`);
  for (const id of ['gate', 'networkStatusSection', 'statAuth', 'statSeen', 'statHot', 'statGate', 'clientsSection', 'vouchersSection', 'paymentsSection', 'smsSection', 'hotspotSection', 'portalConfigSection', 'portalThemeSection', 'outageSection', 'updatesSection', 'courtneyCredentialsForm', 'adminTokenForm', 'tierRows', 'payList', 'vList']) {
    assert.ok(ids.has(id), `existing operator control #${id} must remain in the dashboard`);
  }
  const heroAt = html.indexOf('class="control-room-hero"');
  const statusAt = html.indexOf('id="networkStatusSection"');
  const supportAt = html.indexOf('class="support-card');
  assert.ok(heroAt >= 0 && heroAt < statusAt && statusAt < supportAt, 'network status should appear directly beneath the hero before promotional content');
  assert.match(html, /id="app" class="hidden/, 'dashboard must remain hidden behind the current token gate until authenticated');
  assert.match(html, /dashboard-redesign\.css/);
  assert.match(html, /dashboard-shell\.js/);
});

test('dashboard redesign preserves local data identity and adds no UI-owned persistence', () => {
  const pkg = JSON.parse(read('package.json'));
  const electron = read('electron/main.js');
  const shell = read('admin-ui/dashboard-shell.js');
  const css = read('admin-ui/dashboard-redesign.css');
  assert.equal(pkg.build.appId, 'com.synthnet.hotspot');
  assert.equal(pkg.build.productName, 'SYNTHNET');
  assert.match(electron, /const DATA_DIR = path\.join\(app\.getPath\('userData'\), 'data'\);/);
  assert.match(electron, /process\.env\.SYNTHNET_DATA = DATA_DIR;/);
  assert.doesNotMatch(shell, /\b(?:localStorage|sessionStorage|indexedDB|fetch)\b/);
  assert.match(css, /@media \(max-width: 1040px\)/);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*min-width: 0; max-width: 100%; box-sizing: border-box;/, 'narrow screens must constrain form controls to the viewport');
  assert.match(css, /prefers-reduced-motion/);
});

test('dashboard assets are served through local admin routes and remain packaged', () => {
  const routes = read('src/admin.js');
  const pkg = JSON.parse(read('package.json'));
  assert.match(routes, /\/admin\/dashboard-redesign\.css/);
  assert.match(routes, /\/admin\/dashboard-shell\.js/);
  assert.ok(pkg.build.files.includes('admin-ui/**'));
});
