'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const { TEMPLATES, IDS } = require('../src/themes');

test('Christmas and New Year remain selectable named portal templates', () => {
  const byId = new Map(TEMPLATES.map((template) => [template.id, template]));
  assert.equal(IDS.size, TEMPLATES.length, 'template IDs must be unique');
  assert.match(byId.get('christmas').name, /Christmas.*Evergreen.*Snowfall/);
  assert.match(byId.get('newyear').name, /New Year.*Midnight Glow/);
  assert.equal(byId.get('christmas').group, 'Holidays');
  assert.equal(byId.get('newyear').group, 'Holidays');
});

test('captive portal displays accessible seasonal welcome copy for the selected seasonal theme', () => {
  const html = read('public/index.html');
  const script = read('public/portal.js');
  for (const id of ['seasonalWelcome', 'seasonalSymbol', 'seasonalEyebrow', 'seasonalTitle', 'seasonalMessage']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /id="seasonalWelcome"[^>]*hidden[^>]*aria-live="polite"/);
  assert.match(script, /christmas:\s*\{[^}]*title:\s*'Merry Christmas'/);
  assert.match(script, /newyear:\s*\{[^}]*title:\s*'Happy New Year'/);
  assert.match(script, /welcome\.hidden = !seasonal/);
  assert.match(script, /seasonalTitle'\)\.textContent = seasonal\.title/);
  assert.match(script, /theme\.customBackground \? 'custom'/, 'an operator photo keeps its existing precedence');
});

test('seasonal portal styles are responsive to animation preference and do not alter portal data', () => {
  const html = read('public/index.html');
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  assert.match(css, /body\[data-theme="christmas"\] #themeBg/);
  assert.match(css, /body\[data-theme="newyear"\] #themeBg/);
  assert.match(css, /body\[data-theme="christmas"\] \.seasonal-welcome/);
  assert.match(css, /body\[data-theme="newyear"\] \.seasonal-welcome/);
  assert.match(css, /body\[data-anim="off"\] \.seasonal-welcome::before/);
  assert.match(css, /prefers-reduced-motion/);
  const portal = JSON.parse(read('config/portal.json'));
  assert.equal(portal.theme.manualTemplate, 'default');
  assert.ok(portal.theme.holidays.some((holiday) => holiday.date === '12-25' && holiday.template === 'christmas'));
  assert.ok(portal.theme.holidays.some((holiday) => holiday.date === '01-01' && holiday.template === 'newyear'));
});
