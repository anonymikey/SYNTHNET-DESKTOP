'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');

class Element {
  constructor(id) {
    this.id = id;
    this.hidden = id === 'release-announcement';
    this.textContent = '';
    this.innerHTML = '';
    this.href = '';
    this.attributes = new Map();
    this.listeners = {};
    this.className = '';
    this.classList = { add: () => {}, remove: () => {} };
  }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  dispatch(type, event = {}) { for (const handler of this.listeners[type] || []) handler({ target: this, preventDefault() { this.prevented = true; }, ...event }); }
  focus() { this.ownerDocument.activeElement = this; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  querySelector(selector) { return this.descendants[selector] || null; }
  querySelectorAll(selector) { return selector.startsWith('a[href]') ? this.focusables || [] : []; }
}

 function makePage(release, storage = new Map(), { failHistory = false, releases = [release] } = {}) {
  const ids = [
    'release-state', 'release-history', 'download-button', 'release-link', 'download-metric',
    'current-download-count', 'total-download-count', 'desktop-update-banner', 'desktop-update-title',
    'desktop-update-copy', 'desktop-update-link', 'desktop-update-dismiss', 'release-announcement',
    'release-announcement-version', 'release-announcement-name', 'release-announcement-link',
    'release-announcement-close', 'release-announcement-later', 'year'
  ];
  const nodes = Object.fromEntries(ids.map((id) => [id, new Element(id)]));
  const dialog = new Element('release-announcement-dialog');
  const backdrop = new Element('release-announcement-backdrop');
  const focusables = [nodes['release-announcement-close'], nodes['release-announcement-link'], nodes['release-announcement-later']];
  dialog.focusables = focusables;
  const accountBadgeLinks = [new Element('desktop-account-link'), new Element('mobile-account-link')];
  const accountNewBadges = accountBadgeLinks.map((link) => {
    const badge = new Element('operator-account-new-badge');
    badge.removed = false;
    badge.remove = () => { badge.removed = true; };
    link.descendants = { '.nav-account-new-badge': badge };
    return badge;
  });
  for (const node of [...Object.values(nodes), dialog, backdrop]) node.ownerDocument = null;
  const body = new Element('body');
  body.classList = { values: new Set(), add(name) { this.values.add(name); }, remove(name) { this.values.delete(name); } };
  const document = {
    activeElement: body,
    body,
    listeners: {},
    querySelector(selector) {
      if (selector.startsWith('#')) return nodes[selector.slice(1)] || null;
      if (selector === '.menu-toggle' || selector === '.release-announcement-dialog' || selector === '.release-announcement-backdrop') return null;
      return null;
    },
    querySelectorAll(selector) { return selector === '[data-account-new-link]' ? accountBadgeLinks : []; },
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); },
    dispatch(type, event) { for (const handler of this.listeners[type] || []) handler({ preventDefault() { this.prevented = true; }, ...event }); }
  };
  body.ownerDocument = document;
  for (const node of [...Object.values(nodes), dialog, backdrop]) node.ownerDocument = document;
  nodes['release-announcement'].querySelector = (selector) => selector === '.release-announcement-dialog' ? dialog : selector === '.release-announcement-backdrop' ? backdrop : null;
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); }
  };
  const fetch = async (url) => failHistory && url === '/api/releases' ? ({ ok: false, json: async () => ({}) }) : ({ ok: true, json: async () => url === '/api/latest' ? { release } : { releases } });
  const context = { document, window: { location: { search: '' } }, localStorage, fetch, URLSearchParams, Intl, Date, Number, String, Error, Array, Object, encodeURIComponent };
  vm.runInNewContext(appSource, context, { filename: 'website/src/app.js' });
  return { nodes, dialog, backdrop, document, body, localStorage, storage, focusables, accountBadgeLinks, accountNewBadges };
}

const flushStartup = async () => { await new Promise((resolve) => setImmediate(resolve)); await Promise.resolve(); };

 test('shows live release data safely and remembers dismissal by release version', async () => {
  const storage = new Map();
  const release = { version: '0.0.6', tag: 'v0.0.6', name: '<img src=x onerror=alert(1)>', publishedAt: '2026-12-18T00:00:00Z', installer: { downloads: 4 } };
  const page = makePage(release, storage);
  await flushStartup();
  assert.equal(page.nodes['release-announcement'].hidden, false);
  assert.equal(page.nodes['release-announcement-version'].textContent, 'v0.0.6');
  assert.equal(page.nodes['release-announcement-name'].textContent, release.name);
  assert.equal(page.nodes['release-announcement-name'].innerHTML, '');
  assert.equal(page.nodes['release-announcement-link'].href, '/release?version=0.0.6&from=release-announcement');
  assert.equal(page.document.activeElement, page.nodes['release-announcement-close']);
  assert.equal(page.body.classList.values.has('has-release-announcement'), true);

  page.nodes['release-announcement-later'].dispatch('click');
  assert.equal(page.nodes['release-announcement'].hidden, true);
  assert.equal(storage.get('synthnet:release-announcement:0.0.6'), 'dismissed');
  assert.equal(page.body.classList.values.has('has-release-announcement'), false);

  const sameRelease = makePage(release, storage);
  await flushStartup();
  assert.equal(sameRelease.nodes['release-announcement'].hidden, true);
  const nextRelease = makePage({ ...release, version: '0.0.7', tag: 'v0.0.7' }, storage);
  await flushStartup();
  assert.equal(nextRelease.nodes['release-announcement'].hidden, false);
});

test('Escape dismisses the dialog and Tab remains inside its focus order', async () => {
  const page = makePage({ version: '0.0.6', name: 'SYNTHNET Desktop v0.0.6' });
  await flushStartup();
  page.nodes['release-announcement-later'].focus();
  page.document.dispatch('keydown', { key: 'Tab', shiftKey: false });
  assert.equal(page.document.activeElement, page.nodes['release-announcement-close']);
  page.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(page.nodes['release-announcement'].hidden, true);
  assert.equal(page.storage.get('synthnet:release-announcement:0.0.6'), 'dismissed');
  assert.equal(page.document.activeElement, page.body);
});

test('latest-release announcement does not wait for release-history API availability', async () => {
  const page = makePage({ version: '0.0.6', name: 'SYNTHNET Desktop v0.0.6' }, new Map(), { failHistory: true });
  await flushStartup();
  assert.equal(page.nodes['release-announcement'].hidden, false);
  assert.match(page.nodes['release-announcement-version'].textContent, /0\.0\.6/);
});

test('homepage history warns only on archived v0.0.5 and links back to current v0.0.6', async () => {
  const latest = { version: '0.0.6', tag: 'v0.0.6', name: 'SYNTHNET v0.0.6', publishedAt: '2026-12-18T12:35:07Z', installer: { name: 'SYNTHNET-Setup-0.0.6.exe' }, notes: 'Latest stable.' };
  const old = { version: '0.0.5', tag: 'v0.0.5', name: 'SYNTHNET v0.0.5', publishedAt: '2026-11-10T07:32:06Z', installer: { name: 'SYNTHNET-Setup-0.0.5.exe' }, notes: 'Previous build.' };
  const page = makePage(latest, new Map(), { releases: [latest, old] });
  await flushStartup();
  const html = page.nodes['release-history'].innerHTML;
  const cards = html.split('<article class="release-item">').slice(1);
  assert.equal(cards.length, 2);
  assert.match(cards[0], /LATEST STABLE/);
  assert.doesNotMatch(cards[0], /release-history-notice|no longer maintained|may be unsafe/i);
  assert.match(cards[0], /Windows 10/);
  assert.match(cards[0], /windows-10-icon/);
  assert.match(cards[0], /windows-11-icon/);
  assert.match(cards[1], /ARCHIVED/);
  assert.match(cards[1], /release-history-notice/);
  assert.match(cards[1], /Archived release — no longer maintained/);
  assert.match(cards[1], /no longer maintained by SYNTHNET and may be unsafe/i);
  assert.match(cards[1], /href="\/release\?version=0\.0\.6"/);
});

test('operator account NEW badge disappears after three link interactions and stays dismissed', async () => {
  const storage = new Map();
  const page = makePage({ version: '0.0.7', name: 'SYNTHNET Desktop v0.0.7' }, storage);
  await flushStartup();
  assert.equal(page.accountNewBadges.every((badge) => !badge.removed), true);
  page.accountBadgeLinks[0].dispatch('click');
  page.accountBadgeLinks[1].dispatch('click');
  assert.equal(storage.get('synthnet:operator-account-new:interactions'), '2');
  assert.equal(page.accountNewBadges.every((badge) => !badge.removed), true);
  page.accountBadgeLinks[0].dispatch('click');
  assert.equal(storage.get('synthnet:operator-account-new:interactions'), '3');
  assert.equal(page.accountNewBadges.every((badge) => badge.removed), true);

  const returningPage = makePage({ version: '0.0.7', name: 'SYNTHNET Desktop v0.0.7' }, storage);
  await flushStartup();
  assert.equal(returningPage.accountNewBadges.every((badge) => badge.removed), true);
});

test('homepage dialog has accessible semantics while the app-version banner remains distinct', () => {
  const homepage = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
  assert.match(homepage, /id="release-announcement"/);
  assert.match(homepage, /role="dialog" aria-modal="true" aria-labelledby="release-announcement-heading" aria-describedby="release-announcement-description"/);
  assert.match(homepage, /id="desktop-update-banner"/);
  assert.equal((homepage.match(/data-account-new-link/g) || []).length, 2);
  assert.equal((homepage.match(/class="nav-account-new-badge"/g) || []).length, 2);
  assert.equal((homepage.match(/\/assets\/synthnet-release-artwork\.png/g) || []).length, 2);
  assert.match(homepage, /figure class="showcase-art glass"/);
  assert.match(appSource, /renderDesktopUpdateBanner\(latest\.release\)/);
  assert.match(appSource, /renderReleaseAnnouncement\(latest\.release\)/);
});
