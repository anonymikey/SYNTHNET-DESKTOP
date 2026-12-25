'use strict';

/* Desktop controls: File, View, Account and Help inside the dashboard.
   In the desktop app, this page uses the small window.synthDesktop bridge from electron/preload.js.
   In a normal browser there is no bridge, so desktop-only buttons stay off and a clear note is shown. */
(() => {
  const root = typeof window !== 'undefined' ? window : null;
  const bridge = root && root.synthDesktop && root.synthDesktop.available === true && typeof root.synthDesktop.run === 'function'
    ? root.synthDesktop : null;

  if (typeof document === 'undefined') return;

  const ERROR_TEXT = {
    unavailable: 'The desktop app is not available here.',
    unknown_action: 'That control is not available in this version of the desktop app.',
    action_failed: 'That control did not complete. Try again.'
  };

  const section = document.getElementById('desktopSection');
  const buttons = [...document.querySelectorAll('[data-desktop-action]')];
  const browserNotes = [...document.querySelectorAll('.desktop-browser-note')];
  const accountState = document.getElementById('operatorAccountState');
  const accountDetail = document.getElementById('operatorAccountDetail');
  const bridgeBadge = document.getElementById('desktopBridgeBadge');
  const actionMsg = document.getElementById('desktopActionMsg');

  function buttonFor(action) {
    return buttons.find((button) => button.dataset.desktopAction === action) || null;
  }

  function setVisible(button, visible) {
    if (button) button.hidden = !visible;
  }

  function setBadge(text, mode) {
    if (!bridgeBadge) return;
    bridgeBadge.textContent = text;
    bridgeBadge.className = `desktop-mode-badge ${mode}`;
  }

  function setPill(text, mode) {
    if (!accountState) return;
    accountState.textContent = text;
    accountState.className = `account-pill ${mode}`;
  }

  function showError(text) {
    if (!actionMsg) return;
    actionMsg.textContent = text;
    actionMsg.className = 'desktop-action-msg is-error';
  }

  function clearError() {
    if (!actionMsg) return;
    actionMsg.textContent = '';
    actionMsg.className = 'desktop-action-msg';
  }

  function browserMode() {
    setBadge('Browser view', 'is-browser');
    browserNotes.forEach((note) => { note.hidden = false; });
    setPill('Desktop app only', 'is-browser');
    if (accountDetail) accountDetail.textContent = 'Open the SYNTHNET desktop app to see or change this desktop’s account link. Account controls are off in a browser.';
    for (const button of buttons) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.title = 'Open the SYNTHNET desktop app to use this control.';
    }
  }

  function renderState(state) {
    const s = state || {};
    const linked = !!s.linked, locked = !!s.locked, linking = !!s.linking;
    if (linking) setPill('Linking…', 'is-linking');
    else if (locked) setPill('Credential locked', 'is-warn');
    else if (linked) setPill('Linked', 'is-on');
    else setPill('Not linked', 'is-off');

    if (accountDetail) {
      accountDetail.textContent = linking
        ? 'A linking request is open. Finish approving it in your browser, or cancel the request here.'
        : locked
          ? 'SYNTHNET cannot unlock the saved account credential on this computer. Sign in to the account page from another trusted device to review it.'
          : linked
            ? 'This desktop is linked to your SYNTHNET operator account. The installation credential is stored in Windows secure storage.'
            : 'Link this desktop to your SYNTHNET operator account. Your password is entered only on the SYNTHNET website.';
    }
    setVisible(buttonFor('account.link'), !linked && !linking && !locked);
    setVisible(buttonFor('account.cancelLink'), linking);
    setVisible(buttonFor('account.unlink'), linked && !linking);
    setVisible(buttonFor('account.sync'), true);
    setVisible(buttonFor('account.manage'), true);
  }

  async function refreshState() {
    if (!bridge || typeof bridge.getState !== 'function') return;
    try { renderState(await bridge.getState()); }
    catch {
      setPill('Status unavailable', 'is-warn');
      if (accountDetail) accountDetail.textContent = 'SYNTHNET could not read the account status from the desktop app. Try again in a moment.';
    }
  }

  if (!bridge) {
    browserMode();
    if (section) section.classList.add('is-browser');
    return;
  }

  setBadge('Desktop app', 'is-desktop');
  browserNotes.forEach((note) => { note.hidden = true; });

  for (const button of buttons) {
    button.addEventListener('click', async () => {
      if (!bridge || button.disabled) return;
      const action = button.dataset.desktopAction;
      if (!action) return;
      clearError();
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      try {
        const result = await bridge.run(action);
        if (result && result.ok === false) showError(ERROR_TEXT[result.error] || ERROR_TEXT.action_failed);
        if (action.startsWith('account.')) await refreshState();
      } catch {
        showError(ERROR_TEXT.action_failed);
      } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    });
  }

  if (typeof bridge.onStateChange === 'function') {
    bridge.onStateChange((state) => renderState(state));
  }
  if (root.SynthAdmin && Array.isArray(root.SynthAdmin.onStart)) root.SynthAdmin.onStart.push(refreshState);
  root.addEventListener('focus', () => refreshState());
  refreshState();
})();
