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
  assert.match(routes, /\/admin\/desktop\.js/);
  assert.ok(pkg.build.files.includes('admin-ui/**'));
});

test('festive message ideas are editable and reuse the existing opt-out-safe broadcast flow', () => {
  const html = read('admin-ui/index.html');
  const script = read('admin-ui/admin.js');
  const content = read('docs/DESKTOP-POLICY-TERMS-FAQ.md');
  assert.match(html, /id="festiveMessagesSection"/);
  assert.match(html, /id="festiveTemplate"/);
  assert.match(html, /id="festiveMessage"/);
  assert.match(script, /Keep your loved ones connected this season/);
  assert.match(script, /festiveUseSms/);
  assert.match(script, /composer\.dispatchEvent\(new Event\('input'/);
  const festiveCode = script.slice(script.indexOf('/* ---------- Festive operator messages ---------- */'), script.indexOf('/* ---------- First-run operator tour ---------- */'));
  assert.doesNotMatch(festiveCode, /bcSend|\/sms\/broadcast/);
  assert.match(html, /Do not message/);
  assert.match(html, /Replace every bracketed prompt with your real offer, price, and end date/);
  assert.match(content, /does not create artwork or send anything by itself/);
});

test('desktop policy, terms and FAQ are clearly drafts and describe verified data/recovery limits', () => {
  const html = read('admin-ui/index.html');
  const content = read('docs/DESKTOP-POLICY-TERMS-FAQ.md');
  assert.match(html, /id="helpSection"/);
  assert.match(html, /not an approved legal contract/);
  assert.match(html, /does not implement a click-through acceptance flow/);
  assert.match(content, /%APPDATA%\\SYNTHNET\\data/);
  assert.match(content, /not cloud backups/);
  assert.match(content, /KSh 400 per month or KSh 3,000 per year/);
  assert.match(content, /SMS is not included/);
  assert.match(content, /not automatically renew/);
});

test('v3 tour targets exist, highlights operator account and desktop controls, and remains replayable', () => {
  const html = read('admin-ui/index.html');
  const script = read('admin-ui/admin.js');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const targets = [...script.matchAll(/\{ target: '#([^']+)'/g)].map((match) => match[1]);
  assert.ok(targets.length >= 12, 'the v3 tour should cover operator account, desktop controls and operator areas');
  for (const target of targets) assert.ok(ids.has(target), `tour target #${target} must exist`);
  assert.match(script, /synthnetAdminTour\.v3/);
  assert.match(script, /localStorage\.getItem\(TOUR_COMPLETION_KEY\) !== 'done'/);
  assert.match(script, /completed \? 'Replay tour' : 'Start tour'/);
  assert.match(html, /id="tourBtn"/);
  assert.match(html, /id="tourSpotlight"/);
  assert.match(html, /id="tourDots"/);
  assert.match(script, /#operatorAccountCard/);
  assert.match(script, /#desktopMenus/);
  assert.match(script, /Protect local data during upgrades/);
  assert.match(script, /Recover from Windows hotspot delays/);
  assert.match(script, /ArrowRight/);
  assert.match(script, /ArrowLeft/);
  assert.match(script, /SYNTHNET v0\.0\.7 TOUR/);
});
