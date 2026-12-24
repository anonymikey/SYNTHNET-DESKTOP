const { app, BrowserWindow, Tray, Menu, dialog, nativeImage, shell, clipboard, safeStorage, ipcMain } = require('electron');
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const { execFile } = require('child_process');
const updater = require('./updater');
const remoteUi = require('../src/remote-ui');
const { isAllowedExternalUrl } = require('./external-links');
const { createSecureOperatorStore } = require('./secure-operator-store');
const { createDataBackupManager } = require('./data-backups');
const { createDeviceLinkClient } = require('./device-link');
const { canStartManagedTransaction } = require('./managed-entitlement');
const { runSecureStorageSmoke } = require('./secure-storage-smoke');

if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setAppUserModelId('com.synthnet.hotspot');

// Data lives in %APPDATA%\SYNTHNET\data (survives updates). Must be set BEFORE loading server modules.
const DATA_DIR = path.join(app.getPath('userData'), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const dataBackupManager = createDataBackupManager({ userDataDir: app.getPath('userData'), dataDir: DATA_DIR, safeStorage });
process.env.SYNTHNET_DATA = DATA_DIR;
const ENV_FILE = path.join(DATA_DIR, '.env');
const ICON = path.join(__dirname, '..', 'build', 'icon.png');
const WEBSITE_URL = 'https://synthnetdesktop.anonymiketech.space';
const DEVELOPER_EMAIL = 'anonymiketech@gmail.com';

let win = null, tray = null, quitting = false, port = 80, updateTimer = null;
let operatorStore = null, activeLinkController = null, linkStarting = false;
const UPDATE_MARKER = () => path.join(app.getPath('userData'), '.last-update-notified');
const RUNNING_VERSION_MARKER = () => path.join(app.getPath('userData'), '.last-running-version');

function bootstrapEnv() {
  if (!fs.existsSync(ENV_FILE)) {
    const tpl = fs.readFileSync(path.join(__dirname, '..', 'config', 'env.template'), 'utf8');
    fs.writeFileSync(ENV_FILE, tpl.replace('ADMIN_TOKEN=change-me-please', 'ADMIN_TOKEN=' + crypto.randomBytes(24).toString('hex')), { mode: 0o600 });
  }
  try { fs.chmodSync(ENV_FILE, 0o600); } catch { /* Windows ACLs govern access on Windows. */ }
  require('dotenv').config({ path: ENV_FILE });
}

const isAdmin = () => new Promise((res) => execFile('fsutil', ['dirty', 'query', process.env.SystemDrive || 'C:'], { windowsHide: true }, (e) => res(!e)));

function ensureFirewall(p) {
  const name = 'SYNTHNET HTTP';
  execFile('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`], { windowsHide: true }, () =>
    execFile('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${name}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${p}`, 'profile=any'], { windowsHide: true }, () => {}));
}

function openInNotepad(f) { execFile('notepad.exe', [f]); }

function openProductWebsite() {
  const version = app.getVersion();
  const marker = path.join(app.getPath('userData'), '.last-website-version');
  let previous = '';
  try { previous = fs.readFileSync(marker, 'utf8').trim(); } catch {}
  const isNewVersion = previous !== version;
  const query = isNewVersion ? `/release?version=${encodeURIComponent(version)}&from=installer&appVersion=${encodeURIComponent(version)}` : `/?from=app&appVersion=${encodeURIComponent(version)}#download`;
  try { fs.writeFileSync(marker, version); } catch {}
  shell.openExternal(`${WEBSITE_URL}${query}`).catch(() => {});
}

function readLastNotifiedVersion() { try { return fs.readFileSync(UPDATE_MARKER(), 'utf8').trim(); } catch { return ''; } }
function rememberNotifiedVersion(version) { try { fs.writeFileSync(UPDATE_MARKER(), String(version)); } catch {} }
function readPreviousRunningVersion() { try { return fs.readFileSync(RUNNING_VERSION_MARKER(), 'utf8').trim(); } catch { return ''; } }
function rememberRunningVersion(version) { try { fs.writeFileSync(RUNNING_VERSION_MARKER(), String(version)); } catch {} }
function openReleasePage(version) { shell.openExternal(`${WEBSITE_URL}/release?version=${encodeURIComponent(version)}&from=update`).catch(() => {}); }
function openStatusPage() { shell.openExternal(`${WEBSITE_URL}/status?from=app&appVersion=${encodeURIComponent(app.getVersion())}&platform=${encodeURIComponent(process.platform)}&arch=${encodeURIComponent(process.arch)}`).catch(() => {}); }
function openApprovedExternal(url) { if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {}); }

async function createManualDataBackup() {
  const result = dataBackupManager.createSnapshot({ reason: 'manual', toVersion: app.getVersion() });
  await dialog.showMessageBox(win || undefined, {
    type: result.ok ? 'info' : 'error', title: result.ok ? 'Recovery backup created' : 'Recovery backup failed',
    message: result.ok ? (result.skipped === 'empty' ? 'There is no operator data to back up yet.' : 'An encrypted local recovery point was created.') : 'SYNTHNET could not create a recovery backup.',
    detail: result.ok ? (result.snapshotId ? `${result.fileCount} files were protected. Backup ID: ${result.snapshotId}\nBackups are stored in this Windows user profile and are protected by Windows secure storage.` : '') : `No plaintext backup was written. Error: ${result.error}`,
    buttons: ['OK'], noLink: true
  });
}

async function restoreDataBackup() {
  const selection = await dialog.showOpenDialog(win || undefined, {
    title: 'Select a SYNTHNET recovery backup', defaultPath: dataBackupManager.backupDir,
    properties: ['openDirectory'], buttonLabel: 'Inspect backup'
  });
  if (selection.canceled || !selection.filePaths?.[0]) return;
  const inspection = dataBackupManager.inspectPath(selection.filePaths[0]);
  if (!inspection.ok) {
    await dialog.showMessageBox(win || undefined, { type: 'error', title: 'Backup could not be verified', message: 'SYNTHNET will not restore this folder.', detail: 'Choose a valid recovery snapshot created by this installation. The current operator data has not been changed.', buttons: ['OK'], noLink: true });
    return;
  }
  const confirmation = await dialog.showMessageBox(win || undefined, {
    type: 'warning', title: 'Restore SYNTHNET data?',
    message: `Restore ${inspection.fileCount} files from ${inspection.snapshotId}?`,
    detail: `This replaces the current local operator data on the next restart. The snapshot is associated with app v${inspection.toVersion || 'unknown'}; restoring it does not downgrade the installed app. A separate encrypted pre-restore recovery point will be created first. Backups can only be decrypted by Windows for the same user profile that created them. Close other SYNTHNET instances before continuing.`,
    buttons: ['Continue to restore', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true
  });
  if (confirmation.response !== 0) return;
  const queued = dataBackupManager.queueRestore(inspection.snapshotId);
  if (!queued.ok) {
    await dialog.showMessageBox(win || undefined, { type: 'error', title: 'Restore could not be queued', message: 'The current data was not changed.', detail: queued.error, buttons: ['OK'], noLink: true });
    return;
  }
  const restart = await dialog.showMessageBox(win || undefined, {
    type: 'warning', title: 'Restart to restore data',
    message: 'The verified recovery point is queued and will be restored before SYNTHNET services start.',
    detail: 'Choose Restart now to apply it. If you choose Later, the restore remains queued and will run the next time SYNTHNET starts.',
    buttons: ['Restart now', 'Later'], defaultId: 1, cancelId: 1, noLink: true
  });
  if (restart.response === 0) { app.relaunch(); app.exit(0); }
}

function accountErrorMessage(error) {
  if (error?.message === 'secure_storage_unavailable' || error?.message === 'secure_storage_failed') return 'SYNTHNET could not safely protect the operator credential on this computer. No credential was kept. Check Windows account protection and try again.';
  if (error?.message === 'device_link_expired') return 'This pairing code expired. Start a new link and approve it within 10 minutes.';
  if (error?.message === 'device_link_cancelled') return 'The device-link attempt was cancelled. Any unused code will expire automatically.';
  if (error?.message === 'account_service_unavailable') return 'SYNTHNET could not reach the account service. Check the connection and try again.';
  if (error?.message === 'device_link_no_longer_available') return 'This pairing request is no longer available. Start a new link.';
  return 'SYNTHNET could not complete the account action. Please try again.';
}

async function startOperatorLink() {
  if (linkStarting || activeLinkController) return;
  linkStarting = true;
  showWindow();
  try {
    if (!operatorStore || !operatorStore.isAvailable()) throw new Error('secure_storage_unavailable');
    const existing = operatorStore.load();
    if (existing) {
      await dialog.showMessageBox(win || undefined, { type: 'info', title: 'SYNTHNET operator account', message: 'This desktop is already linked.', detail: 'Use Manage operator account to review linked desktops, or unlink this desktop before connecting another account.', buttons: ['OK'], noLink: true });
      return;
    }
    const client = createDeviceLinkClient();
    const displayName = `SYNTHNET Desktop (${process.platform} ${process.arch})`;
    const link = await client.begin(displayName);
    const choice = await dialog.showMessageBox(win || undefined, {
      type: 'info', title: 'Link SYNTHNET Desktop', message: `Pairing code: ${link.pairingCode}`,
      detail: `The code has a 10-minute expiry. Choose Continue to copy it and open the secure SYNTHNET account page. Sign in there, paste the code, and approve this desktop. Your password is entered only on the website.`,
      buttons: ['Copy code and open account', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true
    });
    if (choice.response !== 0) return;
    clipboard.writeText(link.pairingCode);
    const accountUrl = `${WEBSITE_URL}/account`;
    if (link.approvalUrl !== accountUrl || !isAllowedExternalUrl(accountUrl)) throw new Error('invalid_account_service_response');
    await shell.openExternal(accountUrl);
    const controller = new AbortController(); activeLinkController = controller;
    setCancelLinkEnabled(true);
    tray?.setToolTip('SYNTHNET — waiting for account approval');
    const result = await client.waitForApproval(link, {
      store: operatorStore, signal: controller.signal,
      onStatus: (status) => { if (status === 'temporarily-unavailable') tray?.setToolTip('SYNTHNET — account service unavailable; retrying'); }
    });
    tray?.setToolTip('SYNTHNET hotspot manager');
    await dialog.showMessageBox(win || undefined, { type: 'info', title: 'Desktop linked', message: 'This desktop is linked to your SYNTHNET operator account.', detail: 'The installation credential is protected using Windows secure storage. You can review or revoke this desktop from your operator account page.', buttons: ['Open account', 'Done'], defaultId: 1, cancelId: 1, noLink: true }).then((r) => { if (r.response === 0) openApprovedExternal(accountUrl); });
    void result;
  } catch (error) {
    tray?.setToolTip('SYNTHNET hotspot manager');
    if (!quitting) await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Operator account', message: 'Account action not completed', detail: accountErrorMessage(error), buttons: ['OK'], noLink: true }).catch(() => {});
  } finally {
    activeLinkController = null; linkStarting = false;
    setCancelLinkEnabled(false);
    tray?.setToolTip('SYNTHNET hotspot manager');
  }
}

function cancelOperatorLink() { activeLinkController?.abort(); }
function setCancelLinkEnabled(enabled) {
  const item = Menu.getApplicationMenu()?.getMenuItemById('cancel-operator-link');
  if (item) item.enabled = enabled;
  notifyDesktopState();
}

async function unlinkOperatorAccount() {
  showWindow();
  let record;
  try { record = operatorStore?.load(); }
  catch {
    await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Operator account', message: 'This computer cannot unlock its saved account credential.', detail: 'For safety, SYNTHNET did not delete or use the file. Sign in to the operator account page from another trusted device and revoke this desktop there.', buttons: ['Open account', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true }).then((r) => { if (r.response === 0) openApprovedExternal(`${WEBSITE_URL}/account`); });
    return;
  }
  if (!record) { await dialog.showMessageBox(win || undefined, { type: 'info', title: 'Operator account', message: 'This desktop is not linked.', buttons: ['OK'], noLink: true }); return; }
  const choice = await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Unlink this desktop?', message: 'This will revoke this desktop’s access to the operator account.', detail: 'Existing service settings and local hotspot data are not deleted. You can link this desktop again later.', buttons: ['Unlink desktop', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
  if (choice.response !== 0) return;
  try {
    const client = createDeviceLinkClient();
    const revoked = await client.revokeCredential(record.installationId, record.credential);
    if (!revoked) throw new Error('account_service_unavailable');
    operatorStore.remove();
    notifyDesktopState();
    await dialog.showMessageBox(win || undefined, { type: 'info', title: 'Desktop unlinked', message: 'This desktop has been unlinked and its server credential revoked.', buttons: ['OK'], noLink: true });
  } catch (error) {
    await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Could not unlink desktop', message: 'The server could not confirm revocation, so the credential was kept safely on this computer.', detail: accountErrorMessage(error), buttons: ['Open account', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true }).then((r) => { if (r.response === 0) openApprovedExternal(`${WEBSITE_URL}/account`); });
  }
}

function openOperatorAccount() { openApprovedExternal(`${WEBSITE_URL}/account`); }

async function syncManagedAccess() {
  showWindow();
  try {
    const claims = await createDeviceLinkClient().syncEntitlement(operatorStore);
    const active = canStartManagedTransaction(claims, { online: true });
    const until = claims.currentPeriodEnd ? new Date(claims.currentPeriodEnd).toLocaleString() : 'not available';
    await dialog.showMessageBox(win || undefined, {
      type: active ? 'info' : 'warning', title: 'Managed Courtney access',
      message: active ? 'Courtney access subscription is active.' : 'Courtney access is not active.',
      detail: `Subscription period end: ${until}. This status is installation-scoped. SMS is billed separately. No payment or customer transaction was started.`,
      buttons: ['OK'], noLink: true
    });
  } catch (error) {
    const message = error?.message === 'operator_credential_missing' ? 'Link this desktop to your operator account first.'
      : error?.message === 'installation_not_active' ? 'This desktop is not active. Sign in to your operator account to review or relink it.'
      : error?.message === 'account_service_unavailable' ? 'The account service could not be reached. Check your connection and try again.'
      : 'SYNTHNET could not verify managed access. No cached status was changed.';
    await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Managed access status unavailable', message, buttons: ['OK'], noLink: true });
  }
}

async function checkForUpdates({ force = false } = {}) {
  try {
    const release = await updater.fetchLatestRelease(`${WEBSITE_URL}/api/latest`);
    if (!release?.version) throw new Error('Release metadata unavailable.');
    if (!updater.shouldPrompt(release, app.getVersion(), readLastNotifiedVersion(), force)) {
      if (force && release?.version && updater.compareVersions(release.version, app.getVersion()) <= 0) {
        await dialog.showMessageBox(win || undefined, { type: 'info', title: 'SYNTHNET is up to date', message: `You are running the latest release, v${app.getVersion()}.`, detail: 'SYNTHNET will continue checking for new releases in the background.', buttons: ['OK'], noLink: true });
      }
      return false;
    }
    const isNewNotification = readLastNotifiedVersion() !== release.version;
    if (isNewNotification) {
      require('../src/events').emit({ category: 'updates', level: 'info', title: `SYNTHNET v${release.version} is ready`, message: 'Review the release notes in Updates & data safety and choose whether to download it. The app will not download or install the update automatically.', meta: { releaseVersion: release.version }, dedupeKey: 'update-ready:' + release.version, dedupeMs: updater.DEFAULT_INTERVAL_MS, dedupeMode: 'skip' });
    }
    const title = `SYNTHNET v${release.version} is ready`;
    const body = 'Review the release notes and choose whether to download this version. SYNTHNET will not download or install it automatically. Your settings, packages, payment records, and notifications remain in the local SYNTHNET data folder during the update.';
    const choice = await dialog.showMessageBox(win || undefined, { type: 'info', title: 'SYNTHNET update available', message: title, detail: body, buttons: ['Review update', 'Later'], defaultId: 0, cancelId: 1, noLink: true });
    rememberNotifiedVersion(release.version);
    if (choice.response === 0) openReleasePage(release.version);
    return true;
  } catch {
    if (force) await dialog.showMessageBox(win || undefined, { type: 'warning', title: 'Update check unavailable', message: 'SYNTHNET could not check for a newer release.', detail: 'Check your internet connection and try again. Your installed app and local operator data are unchanged.', buttons: ['OK'], noLink: true }).catch(() => {});
    return false;
  }
}

function startUpdateChecker() {
  clearInterval(updateTimer);
  // Check shortly after the dashboard opens so an administrator is told about a new release immediately.
  setTimeout(() => checkForUpdates(), 1500);
  updateTimer = setInterval(() => checkForUpdates(), updater.DEFAULT_INTERVAL_MS);
  updateTimer.unref();
}

function showPostUpdateCongratulations(previousVersion) {
  if (!previousVersion || updater.compareVersions(app.getVersion(), previousVersion) <= 0) return;
  setTimeout(() => dialog.showMessageBox(win || undefined, {
    type: 'info', title: `Congratulations — SYNTHNET v${app.getVersion()} is ready`,
    message: 'Your SYNTHNET update completed successfully.',
    detail: `You upgraded from v${previousVersion} to v${app.getVersion()}. Your local settings, packages, payment records, notification history, and operator data were kept safe in the SYNTHNET application data folder. Enjoy the new release!`,
    buttons: ['Continue'], noLink: true
  }).catch(() => {}), 1800);
}

function desktopState() {
  let linked = false, locked = false;
  try {
    if (!operatorStore || !operatorStore.isAvailable()) locked = true;
    else linked = Boolean(operatorStore.load());
  } catch { locked = true; }
  return { available: true, version: app.getVersion(), linked, locked, linking: Boolean(linkStarting || activeLinkController) };
}

function notifyDesktopState() {
  try { if (win && !win.isDestroyed()) win.webContents.send('synthnet-desktop-state-changed', desktopState()); } catch { /* window not ready */ }
}

async function confirmQuitFromDashboard() {
  showWindow();
  const choice = await dialog.showMessageBox(win || undefined, {
    type: 'warning', title: 'Quit SYNTHNET?',
    message: 'Quit SYNTHNET and stop the hotspot?',
    detail: 'Connected customers will lose internet access until the hotspot starts again.',
    buttons: ['Quit and stop hotspot', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true
  });
  if (choice.response === 0) await quit();
}

// Fixed list: dashboard buttons can only call these actions, never arbitrary shell or file access.
const DESKTOP_ACTIONS = Object.freeze({
  'file.settings': () => openInNotepad(ENV_FILE),
  'file.portal': () => openInNotepad(path.join(DATA_DIR, 'portal.json')),
  'file.dataFolder': () => shell.openPath(DATA_DIR),
  'file.backup': () => createManualDataBackup(),
  'file.restore': () => restoreDataBackup(),
  'file.backupsFolder': () => shell.openPath(dataBackupManager.backupDir),
  'file.quit': () => confirmQuitFromDashboard(),
  'view.reload': () => { setTimeout(() => { try { win?.webContents.reload(); } catch { /* window closed */ } }, 150); },
  'view.devtools': () => { win?.webContents.toggleDevTools(); },
  'account.link': () => startOperatorLink(),
  'account.sync': () => syncManagedAccess(),
  'account.cancelLink': () => cancelOperatorLink(),
  'account.manage': () => openOperatorAccount(),
  'account.unlink': () => unlinkOperatorAccount(),
  'help.website': () => openApprovedExternal(`${WEBSITE_URL}/?from=app#download`),
  'help.isp': () => openApprovedExternal(`${WEBSITE_URL}/isp?from=desktop-menu`),
  'help.status': () => openStatusPage(),
  'help.updates': () => checkForUpdates({ force: true }),
  'help.contact': () => openApprovedExternal(`mailto:${DEVELOPER_EMAIL}?subject=SYNTHNET%20feature%20request%20or%20support`),
  'help.previewPortal': () => shell.openExternal(`http://localhost:${port}/login`)
});
const DESKTOP_ACTION_NAMES = Object.freeze(Object.keys(DESKTOP_ACTIONS));

function isDashboardSender(event) {
  if (!win || event.sender !== win.webContents) return false;
  try { return String(event.senderFrame?.url || '').startsWith(`http://localhost:${port}/`); } catch { return false; }
}

function registerDesktopBridge() {
  ipcMain.handle('synthnet-desktop-state', (event) => {
    if (!isDashboardSender(event)) throw new Error('unavailable');
    return desktopState();
  });
  ipcMain.handle('synthnet-desktop-action', async (event, action) => {
    if (!isDashboardSender(event)) return { ok: false, error: 'unavailable' };
    if (typeof action !== 'string' || !DESKTOP_ACTION_NAMES.includes(action)) return { ok: false, error: 'unknown_action' };
    try {
      await DESKTOP_ACTIONS[action]();
      return { ok: true };
    } catch {
      return { ok: false, error: 'action_failed' };
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 720, title: 'SYNTHNET', backgroundColor: '#020617', icon: ICON,
    autoHideMenuBar: true, // File, View, Account and Help are in the dashboard; press Alt to show the native menu bar.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.js') }
  });
  const url = `http://localhost:${port}/admin#t=${encodeURIComponent(process.env.ADMIN_TOKEN)}`;
  const load = () => win.loadURL(url).catch(() => {});
  win.webContents.on('did-fail-load', () => setTimeout(load, 1500));
  win.webContents.setWindowOpenHandler(({ url }) => { openApprovedExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(`http://localhost:${port}/`)) { e.preventDefault(); openApprovedExternal(u); } });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  load();
}

function showWindow() { if (!win) return createWindow(); win.show(); win.focus(); }

function buildMenus() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Edit settings (.env)', click: () => openInNotepad(ENV_FILE) },
      { label: 'Edit portal page, prices, till (portal.json)', click: () => openInNotepad(path.join(DATA_DIR, 'portal.json')) },
      { label: 'Open data folder', click: () => shell.openPath(DATA_DIR) },
      { type: 'separator' },
      { label: 'Create encrypted recovery backup now', click: createManualDataBackup },
      { label: 'Restore from recovery backup…', click: restoreDataBackup },
      { label: 'Open recovery backups folder', click: () => shell.openPath(dataBackupManager.backupDir) },
      { type: 'separator' },
      { label: 'Quit SYNTHNET (stops hotspot)', click: () => quit() }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] },
    { label: 'Account', submenu: [
      { label: 'Link this desktop…', click: startOperatorLink },
      { label: 'Refresh managed access status', click: syncManagedAccess },
      { label: 'Cancel linking request', id: 'cancel-operator-link', enabled: false, click: cancelOperatorLink },
      { label: 'Manage operator account', click: openOperatorAccount },
      { label: 'Unlink this desktop…', click: unlinkOperatorAccount }
    ] },
    { label: 'Help', submenu: [
      { label: 'Open SYNTHNET website', click: () => openApprovedExternal(`${WEBSITE_URL}/?from=app#download`) },
      { label: 'Explore ISP Network (premium)', click: () => openApprovedExternal(`${WEBSITE_URL}/isp?from=desktop-menu`) },
      { label: 'Open system performance and status', click: openStatusPage },
      { label: 'Check for updates', click: () => checkForUpdates({ force: true }) },
      { label: 'Contact developer / request a feature', click: () => openApprovedExternal(`mailto:${DEVELOPER_EMAIL}?subject=SYNTHNET%20feature%20request%20or%20support`) },
      { label: 'Preview guest portal in browser', click: () => shell.openExternal(`http://localhost:${port}/login`) }
    ] }
  ]));
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('SYNTHNET hotspot manager');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open dashboard', click: showWindow }, { label: 'Quit (stops hotspot)', click: () => quit() }]));
  tray.on('click', showWindow);
}

async function quit() {
  if (quitting) return; quitting = true;
  activeLinkController?.abort();
  clearInterval(updateTimer);
  remoteUi.stop();
  try {
    await require('../src/gate').stop();
    // If the hotspot kept running without the gate, unpaid users would get free internet.
    if (String(process.env.STOP_HOTSPOT_ON_EXIT || 'true').toLowerCase() !== 'false') await require('../src/hotspot').run('stop');
  } catch {}
  app.exit(0);
}
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quit(); } });
app.on('window-all-closed', () => {});
app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  if (process.argv.includes('--secure-storage-smoke')) {
    const resultPath = path.join(app.getPath('userData'), 'secure-storage-smoke-result.json');
    let result;
    try {
      const smokePath = path.join(app.getPath('temp'), `synthnet-secure-storage-smoke-${process.pid}`, 'operator-credential.enc');
      result = runSecureStorageSmoke({ safeStorage, filePath: smokePath, platform: process.platform, arch: process.arch });
    } catch (error) {
      result = { ok: false, platform: process.platform, arch: process.arch, error: String(error?.message || 'secure_storage_smoke_failed') };
    }
    try { fs.mkdirSync(path.dirname(resultPath), { recursive: true }); fs.writeFileSync(resultPath, JSON.stringify({ ...result, testedAt: new Date().toISOString() }, null, 2)); } catch {}
    if (result.ok) dialog.showMessageBoxSync({ type: 'info', title: 'SYNTHNET secure-storage smoke test', message: 'PASS — Electron secure storage passed on Windows x64.', detail: `Backend: ${result.backend}\nThe synthetic credential and entitlement were encrypted, read back, and removed. No hotspot services were started.\nResult: ${resultPath}` });
    else dialog.showErrorBox('SYNTHNET secure-storage smoke test', `FAIL — ${result.error || 'secure_storage_smoke_failed'}\nPlatform: ${result.platform}/${result.arch}\nResult: ${resultPath}`);
    return app.exit(result.ok ? 0 : 1);
  }
  if (process.platform === 'win32' && !(await isAdmin())) {
    dialog.showErrorBox('Administrator required', 'SYNTHNET controls the Windows hotspot and network filter.\nRight-click SYNTHNET and choose "Run as administrator".');
    return app.exit(1);
  }
  const pendingRestore = dataBackupManager.processPendingRestore();
  if (pendingRestore && !pendingRestore.ok) {
    dialog.showErrorBox('SYNTHNET data restore failed', `No app services were started. Error: ${pendingRestore.error}\n${pendingRestore.fatal ? 'The previous data folder could not be put back automatically. Do not delete any .data-before-restore-* folders; contact support before retrying.' : 'The restore request was removed and the existing data was left unchanged.'}`);
    return app.exit(1);
  }
  if (pendingRestore?.ok) dialog.showMessageBoxSync({ type: 'info', title: 'SYNTHNET data restored', message: 'The selected recovery point was restored before app services started.', detail: `${pendingRestore.fileCount} files were restored.${pendingRestore.preRestoreSnapshotId ? `\nPre-restore recovery point: ${pendingRestore.preRestoreSnapshotId}` : ''}${pendingRestore.cleanupWarning ? '\nThe old data folder could not be removed; it remains in the SYNTHNET user-data folder.' : ''}` });
  const previousRunningVersion = readPreviousRunningVersion();
  if (previousRunningVersion && updater.compareVersions(app.getVersion(), previousRunningVersion) > 0) {
    const backup = dataBackupManager.createSnapshot({ reason: 'version-update', fromVersion: previousRunningVersion, toVersion: app.getVersion() });
    if (!backup.ok) {
      dialog.showErrorBox('SYNTHNET update paused for data safety', `SYNTHNET could not create the required encrypted recovery point before starting v${app.getVersion()}. No app services were started and the existing data was not intentionally changed.\n\nError: ${backup.error}\n\nCheck that Windows secure storage is available and that the disk has free space, then try launching SYNTHNET again.`);
      return app.exit(1);
    }
  }
  bootstrapEnv();
  operatorStore = createSecureOperatorStore({ safeStorage, filePath: path.join(DATA_DIR, 'operator-credential.enc'), platform: process.platform });
  const server = require('../server');
  server.configureManagedCourtney({ operatorStore, deviceLinkClient: createDeviceLinkClient() });
  port = server.PORT;
  try { await server.start(); }
  catch (e) {
    dialog.showErrorBox('Cannot start portal on port ' + port,
      (e.code === 'EADDRINUSE' ? `Port ${port} is already in use (IIS, Skype or another SYNTHNET?). Stop it, or set PORT=8080 in:\n${ENV_FILE}` : e.message));
    return app.exit(1);
  }
  ensureFirewall(port);
  buildMenus();
  registerDesktopBridge();
  createWindow();
  openProductWebsite();
  showPostUpdateCongratulations(previousRunningVersion);
  startUpdateChecker();
  remoteUi.start();   // automatic dashboard/portal UI refresh; keeps the installed version and local data

  // ORDER MATTERS: the gate must be filtering BEFORE the hotspot exists, so no device ever gets a free-internet moment.
  const gate = require('../src/gate'), hotspot = require('../src/hotspot'), guard = require('../src/guard');
  const g = await gate.start();
  console.log('[gate]', g.active ? 'ACTIVE' : 'OFF: ' + g.reason);
  guard.start(gate, hotspot);                                           // watchdog: gate down => hotspot stopped
  let startupSucceeded = true;
  if (!g.active && guard.required()) {
    startupSucceeded = false;
    dialog.showMessageBox({ type: 'warning', title: 'Hotspot NOT started',
      message: 'The internet gate could not start, so the hotspot was not started (it would give free internet).', detail: g.reason });
  } else if (String(process.env.AUTO_START_HOTSPOT || 'true').toLowerCase() !== 'false') {
    const result = await hotspot.run('apply');
    console.log('[hotspot]', result.ok ? result.message : 'FAILED: ' + result.message);
    startupSucceeded = Boolean(result.ok);
    if (!result.ok) {
      const profile = result.internetProfile ? `\nWindows internet profile: ${result.internetProfile} (${result.connectivity || 'connectivity unknown'}).` : '';
      const status = result.tetheringStatus ? `\nWindows tethering status: ${result.tetheringStatus}.` : '';
      await dialog.showMessageBox(win || undefined, {
        type: 'warning', title: 'Windows Mobile Hotspot did not start',
        message: 'SYNTHNET could not start the hotspot. The dashboard is running; check the Internet gate status panel as well.',
        detail: `${result.message || 'Windows returned no diagnostic message.'}${status}${profile}\n\nIf this followed a Windows Update, wait for Wi-Fi and the internet connection to reconnect, then select Start hotspot in Network controls. If it continues, check Settings > Network & internet > Mobile hotspot and share the exact Windows status shown here.`,
        buttons: ['OK'], noLink: true
      });
    }
  }
  if (startupSucceeded) rememberRunningVersion(app.getVersion());
});
