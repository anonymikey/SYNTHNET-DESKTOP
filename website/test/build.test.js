'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
function publicFiles(directory) {
  return fs.readdirSync(directory).flatMap((name) => { const file = path.join(directory, name); return fs.statSync(file).isDirectory() ? publicFiles(file) : [file]; });
}

test('build creates the deployable static site', () => {
  execFileSync(process.execPath, ['build.js'], { cwd: root, stdio: 'pipe', env: { ...process.env, ISP_ENABLED: 'false', SUPABASE_SERVICE_ROLE_KEY: 'test-server-role-key-never-public' } });
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.equal((html.match(/href="\/account"/g) || []).length, 2); assert.match(html, /class="nav-cta nav-account" href="\/account">Operator account/); assert.match(html, /id="features"/); assert.match(html, /Courtney Tech/); assert.match(html, /SMS\.OTS/); assert.match(html, /id="download"/); assert.match(html, /src="\/app\.js"/); assert.doesNotMatch(html, /<script(?![^>]+src)/i); assert.doesNotMatch(html, / on[a-z]+=/i);
  assert.match(html, /class="ticker" role="region" aria-label="SYNTHNET features"/); assert.match(html, /ticker-group" aria-hidden="true"/); assert.match(html, /WINDOWS DESKTOP/); assert.match(html, /COURTNEY TECH PAYMENTS/); assert.match(html, /DATA RECOVERY/); assert.match(html, /href="#ticker-wifi"/);
  assert.doesNotMatch(html.slice(html.indexOf('class="ticker"'), html.indexOf('<section class="section shell stats"')), /Paystack/);
  const siteCss = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8'); assert.match(siteCss, /@keyframes ticker-drift-right/); assert.match(siteCss, /ticker-drift-right[^}]*infinite/); assert.match(siteCss, /:focus-within[^}]*animation-play-state:paused/); assert.match(siteCss, /@media\(prefers-reduced-motion:reduce\)\{\.ticker\{overflow-x:auto\}/);
  assert.ok(fs.existsSync(path.join(root, 'public/manus-routes.json'))); assert.ok(fs.existsSync(path.join(root, 'public/favicon.svg'))); assert.ok(fs.existsSync(path.join(root, 'public/status.html'))); assert.ok(fs.existsSync(path.join(root, 'public/status.js'))); assert.ok(fs.existsSync(path.join(root, 'public/isp.html'))); assert.ok(!fs.existsSync(path.join(root, 'public/isp.js'))); assert.ok(!fs.existsSync(path.join(root, 'public/isp.css')));
  const sourceArtwork = fs.readFileSync(path.join(root, 'src/assets/synthnet-release-artwork.png'));
  const publicArtwork = fs.readFileSync(path.join(root, 'public/assets/synthnet-release-artwork.png'));
  assert.deepEqual(publicArtwork, sourceArtwork);
  const account = fs.readFileSync(path.join(root, 'public/account.html'), 'utf8'); assert.match(account, /name="robots" content="noindex, nofollow"/); assert.match(account, /src="\/account\.js"/); assert.match(account, /KSh 400/); assert.match(account, /KSh 3,000/); assert.match(account, /SMS usage is separate/); assert.doesNotMatch(account, /SUPABASE_SERVICE_ROLE_KEY|test-server-role-key-never-public/); assert.ok(fs.existsSync(path.join(root, 'public/account.js'))); assert.ok(fs.existsSync(path.join(root, 'public/account.css')));
  for (const file of publicFiles(path.join(root, 'public'))) { const data = fs.readFileSync(file, 'utf8'); assert.doesNotMatch(data, /test-server-role-key-never-public/); assert.doesNotMatch(data, /SUPABASE_SERVICE_ROLE_KEY/); }
  const isp = fs.readFileSync(path.join(root, 'public/isp.html'), 'utf8'); assert.match(isp, /ISP Network/); assert.match(isp, /coming soon/i); assert.match(isp, /Access is currently closed/); assert.match(isp, /isp-waitlist-form/); assert.match(isp, /src="\/waitlist\.js"/); assert.doesNotMatch(isp, /MikroTik HotSpot/); assert.doesNotMatch(isp, /src="\/isp\.js"/);
  const routes = fs.readFileSync(path.join(root, 'public/manus-routes.json'), 'utf8'); assert.match(routes, /"\/status"/); assert.match(routes, /"\/isp"/);
  assert.ok(fs.existsSync(path.join(root, 'public/desktop-ui/manifest.json')), 'desktop UI manifest must be published for automatic UI updates');
  assert.ok(fs.existsSync(path.join(root, 'public/desktop-ui/admin/index.html')));
  assert.ok(fs.existsSync(path.join(root, 'public/desktop-ui/admin/festive.js')), 'seasonal greeting popup must be published with the dashboard UI');
  assert.ok(fs.existsSync(path.join(root, 'public/desktop-ui/admin/desktop.js')), 'dashboard desktop controls bridge script must be published with the dashboard UI');
  assert.ok(fs.existsSync(path.join(root, 'public/desktop-ui/portal/index.html')));
});
