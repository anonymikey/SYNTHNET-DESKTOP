'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../src/festive.js');

const at = (year, month, day) => new Date(year, month - 1, day, 12, 0, 0).getTime();

test('website festive seasons run in the same order as the desktop app', () => {
  assert.equal(F.resolveSeason(at(2026, 12, 14)), null);
  assert.deepEqual(F.resolveSeason(at(2026, 12, 15)), { id: 'christmas', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 25)), { id: 'christmas', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 26)), { id: 'boxing', year: 2026 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 27)), { id: 'countdown', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2026, 12, 31)), { id: 'countdown', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2027, 1, 1)), { id: 'newyear', year: 2027 });
  assert.deepEqual(F.resolveSeason(at(2027, 1, 21)), { id: 'newyear', year: 2027 });
  assert.equal(F.resolveSeason(at(2027, 1, 22)), null);
});

test('website festive messages are festive, plain, and use the season year', () => {
  const christmas = F.contentFor({ id: 'christmas', year: 2026 });
  assert.equal(christmas.title, 'Merry Christmas!');
  assert.match(christmas.eyebrow, /2026/);
  const boxing = F.contentFor({ id: 'boxing', year: 2026 });
  assert.equal(boxing.title, 'Happy Boxing Day!');
  assert.match(boxing.eyebrow, /26 DECEMBER 2026/);
  const countdown = F.contentFor({ id: 'countdown', year: 2027 });
  assert.match(countdown.message, /2026 is almost complete/);
  assert.match(countdown.eyebrow, /COUNTDOWN TO 2027/);
  const newyear = F.contentFor({ id: 'newyear', year: 2027 });
  assert.match(newyear.title, /Happy New Year/);
  assert.match(newyear.eyebrow, /2027/);
});

test('public pages load the festive theme and greeting script', () => {
  const src = path.join(__dirname, '../src');
  for (const file of ['index.html', 'policy.html', 'terms.html', 'sharing.html', 'status.html', 'release.html', 'isp-coming-soon.html']) {
    const html = fs.readFileSync(path.join(src, file), 'utf8');
    assert.match(html, /href="\/festive\.css"/, `${file} must load festive.css`);
    assert.match(html, /src="\/festive\.js"/, `${file} must load festive.js`);
  }
  const css = fs.readFileSync(path.join(src, 'festive.css'), 'utf8');
  assert.match(css, /html\[data-season="christmas"\]/);
  assert.match(css, /html\[data-season="newyear"\]/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  const js = fs.readFileSync(path.join(src, 'festive.js'), 'utf8');
  assert.match(js, /textContent/, 'greeting text must use textContent');
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^'"]*content/);
});
