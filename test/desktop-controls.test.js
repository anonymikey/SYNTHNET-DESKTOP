'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('desktop bridge is fixed, validated, and keeps the renderer locked down', () => {
  const main = read('electron/main.js');
  const preload = read('electron/preload.js');
  assert.match(main, /autoHideMenuBar: true/);
  assert.match(main, /preload: path\.join\(__dirname, 'preload\.js'\)/);
  assert.match(main, /contextIsolation: true, nodeIntegration: false, sandbox: true/);
  assert.match(main, /ipcMain\.handle\('synthnet-desktop-action'/);
  assert.match(main, /ipcMain\.handle\('synthnet-desktop-state'/);
  assert.match(main, /DESKTOP_ACTION_NAMES\.includes\(action\)/);
  assert.match(main, /function isDashboardSender\(event\)/);
  assert.match(main, /event\.sender !== win\.webContents/);
  assert.match(preload, /contextBridge\.exposeInMainWorld\('synthDesktop'/);
  assert.match(preload, /ipcRenderer\.invoke\('synthnet-desktop-action'/);
  assert.doesNotMatch(preload, /require\(['"](?:fs|child_process|path)['"]\)/);
  assert.doesNotMatch(preload, /\b(?:shell|execFile|openExternal|writeFile)\b/);
});

test('dashboard File, View, Account and Help buttons match approved desktop actions', () => {
  const html = read('admin-ui/index.html');
  const main = read('electron/main.js');
  const pageActions = new Set([...html.matchAll(/data-desktop-action="([^"]+)"/g)].map((match) => match[1]));
  const block = main.slice(main.indexOf('const DESKTOP_ACTIONS ='), main.indexOf('const DESKTOP_ACTION_NAMES'));
  const mainActions = new Set([...block.matchAll(/'([a-z]+\.[A-Za-z]+)':/g)].map((match) => match[1]));
  for (const action of pageActions) assert.ok(mainActions.has(action), `missing desktop handler for ${action}`);
  for (const action of mainActions) assert.ok(pageActions.has(action), `dashboard is missing a control for ${action}`);
  for (const group of ['file.', 'view.', 'account.', 'help.']) assert.ok([...pageActions].some((action) => action.startsWith(group)), `dashboard should include ${group} controls`);
  assert.ok(pageActions.size >= 20);
  const desktopHandlers = [...main.matchAll(/^\s*'(file|view|account|help)\.[A-Za-z]+':/gm)].map((match) => match[0]);
  assert.ok(desktopHandlers.length >= 20);
});

test('operator account card is in the dashboard and desktop-only buttons turn off in a browser', () => {
  const html = read('admin-ui/index.html');
  const script = read('admin-ui/desktop.js');
  const routes = read('src/admin.js');
  const { ALLOWED } = require('../src/remote-ui');
  assert.match(html, /id="desktopSection"/);
  assert.match(html, /id="operatorAccountCard"/);
  assert.match(html, /id="operatorAccountState"/);
  assert.match(html, /id="desktopBrowserNote"[^>]*hidden/);
  assert.match(html, /Browser view: these buttons are off/);
  assert.match(html, /data-desktop-action="account\.link"/);
  assert.match(html, /data-desktop-action="account\.unlink"/);
  assert.match(html, /data-dashboard-link href="#operatorAccountCard"/);
  assert.match(script, /synthDesktop/);
  assert.match(script, /button\.disabled = true/);
  assert.match(script, /Desktop app only/);
  assert.match(script, /Open the SYNTHNET desktop app to use this control/);
  assert.match(script, /aria-disabled/);
  assert.match(script, /onStateChange/);
  assert.match(routes, /\/admin\/desktop\.js/);
  assert.ok(ALLOWED.admin.includes('desktop.js'));
});
