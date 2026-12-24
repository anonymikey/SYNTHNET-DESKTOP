'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const F = require('../admin-ui/festive.js');
const at = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0).getTime();

test('festive popup runs Christmas, Boxing Day, countdown, and New Year on the right days', () => {
  assert.equal(F.resolveSeason(at(2026, 11, 14)), null);
  assert.equal(F.resolveSeason(at(2026, 12, 14)), null);
  assert.deepEqual(F.resolveSeason(at(2026, 12, 15)), { id: 'christmas', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 25)), { id: 'christmas', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 26)), { id: 'boxing', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 27)), { id: 'countdown', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 31)), { id: 'countdown', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2027, 1, 1)), { id: 'newyear', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2027, 1, 21)), { id: 'newyear', year: 2027 });
  assert.equal(F.resolveSeason(at(2027, 1, 22)), null);
  assert.equal(F.resolveSeason(at(2026, 10, 25)), null);
});

test('festive phases appear in order and New Year lasts three weeks', () => {
  const order = [at(2026, 12, 20), at(2026, 12, 26), at(2026, 12, 29), at(2027, 1, 2)].map((ms) => F.resolveSeason(ms).id);
  assert.deepEqual(order, ['christmas', 'boxing', 'countdown', 'newyear']);
  for (let day = 1; day <= 21; day++) assert.equal(F.resolveSeason(at(2027, 1, day)).id, 'newyear', `January ${day}`);
  assert.equal(F.resolveSeason(at(2027, 1, 22)), null);
});

test('festive greetings have complete, distinct content for every phase', () => {
  const xmas = F.contentFor({ id: 'christmas', year: 2026 });
  const boxing = F.contentFor({ id: 'boxing', year: 2026 });
  const countdown = F.contentFor({ id: 'countdown', year: 2027 });
  const ny = F.contentFor({ id: 'newyear', year: 2027 });
  assert.match(xmas.eyebrow, /2026/);
  assert.match(xmas.title, /Merry Christmas/);
  assert.match(xmas.message, /community/);
  assert.match(xmas.foot, /Heri ya Krismasi/);
  assert.equal(xmas.cta, 'Continue to dashboard');
  assert.match(boxing.eyebrow, /26 DECEMBER 2026/);
  assert.match(boxing.title, /Happy Boxing Day/);
  assert.match(boxing.message, /giving back/);
  assert.match(boxing.foot, /Heri ya Siku ya Ndondi/);
  assert.match(countdown.eyebrow, /COUNTDOWN TO 2027/);
  assert.match(countdown.title, /almost here/i);
  assert.match(countdown.message, /2026 is almost complete/);
  assert.match(countdown.message, /2027/);
  assert.match(countdown.foot, /Heri ya Mwaka Mpya 2027/);
  assert.match(ny.eyebrow, /2027/);
  assert.match(ny.title, /Happy New Year/);
  assert.match(ny.message, /new connections/i);
  assert.match(ny.message, /2027/);
  assert.match(ny.foot, /Heri ya Mwaka Mpya 2027/);
  assert.equal(new Set([xmas.title, boxing.title, countdown.title, ny.title]).size, 4);
  assert.match(F.dayKey(new Date(2026, 11, 24, 10)), /^2026-12-24$/);
});

test('desktop dashboard loads the festive popup and publishes it with automatic UI updates', () => {
  const html = read('admin-ui/index.html');
  assert.match(html, /<script src="\/admin\/festive\.js"><\/script>/);
  assert.match(read('src/admin.js'), /router\.get\('\/admin\/festive\.js', \(_req, res\) => sendAdminUi\(res, 'festive\.js'\)\)/);
  const { ALLOWED } = require('../src/remote-ui');
  assert.ok(ALLOWED.admin.includes('festive.js'));
  const script = read('admin-ui/festive.js');
  assert.match(script, /prefers-reduced-motion/);
  assert.match(script, /localStorage/);
  assert.match(script, /role', 'dialog'/);
  assert.match(script, /synthnet\.festive\.v1/);
  assert.match(script, /tourOverlay/);
  assert.match(script, /SynthAdmin\.onStart/);
  const siteIndex = read('website/src/desktop-ui/admin/index.html');
  assert.match(siteIndex, /\/admin\/festive\.js/);
  assert.ok(fs.existsSync(path.join(root, 'website', 'src', 'desktop-ui', 'admin', 'festive.js')));
});
