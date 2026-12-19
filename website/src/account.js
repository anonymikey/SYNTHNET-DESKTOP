'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const SESSION_KEY = 'synthnet.operator.session.v1';
  const COURTNEY_CHECKOUT_KEY = 'synthnet.operator.courtney.checkout.v1';
  const message = $('accountMessage');
  const say = (text, error = false) => { message.textContent = text; message.classList.toggle('is-error', error); };
  const readSession = () => { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; } };
  const saveSession = (session) => sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, expiresAt: Date.now() + Math.max(60, Number(session.expiresIn) || 3600) * 1000 }));
  const clearSession = () => sessionStorage.removeItem(SESSION_KEY);
  let billingProviders = { courtneytech: false, paystack: false };
  let billingAvailabilityState = 'loading';
  let billingBusy = false;
  let courtneyPollTimer = null;
  const readCourtneyCheckout = () => { try { return JSON.parse(sessionStorage.getItem(COURTNEY_CHECKOUT_KEY) || 'null'); } catch { return null; } };
  const storeCourtneyCheckout = (checkout) => sessionStorage.setItem(COURTNEY_CHECKOUT_KEY, JSON.stringify(checkout));
  const clearCourtneyCheckout = () => sessionStorage.removeItem(COURTNEY_CHECKOUT_KEY);
  function selectedBillingProvider() { return document.querySelector('input[name="operatorBillingProvider"]:checked')?.value || ''; }
  function updateBillingControls() {
    const courtney = $('billingProviderCourtney'), paystack = $('billingProviderPaystack');
    courtney.disabled = !billingProviders.courtneytech;
    const paystackAvailable = billingAvailabilityState === 'ready' && billingProviders.paystack;
    const paystackLabel = paystack.closest('.payment-method');
    const paystackHint = $('paystackBillingHint');
    const paystackSummary = $('paystackBillingSummary');
    paystack.disabled = !paystackAvailable;
    paystackLabel?.classList.toggle('is-unavailable', !paystackAvailable);
    if (billingAvailabilityState === 'loading') {
      paystackHint.textContent = 'Checking availability…';
      paystackSummary.textContent = 'Checking available payment methods…';
    } else if (billingAvailabilityState === 'error') {
      paystackHint.textContent = 'Availability could not be checked. Refresh to retry.';
      paystackSummary.textContent = 'We could not check billing options. Refresh the page to try again.';
    } else if (paystackAvailable) {
      paystackHint.textContent = 'Available for SYNTHNET operator subscription payments.';
      paystackSummary.textContent = 'Paystack checkout is available for your operator subscription.';
    } else {
      paystackHint.textContent = 'Not currently enabled by SYNTHNET.';
      paystackSummary.textContent = 'Paystack checkout is not currently available.';
    }
    if (!billingProviders.courtneytech && billingProviders.paystack) paystack.checked = true;
    else if (billingProviders.courtneytech && !billingProviders.paystack) courtney.checked = true;
    const provider = selectedBillingProvider();
    const useCourtney = provider === 'courtneytech';
    $('courtneyPhoneGroup').hidden = !useCourtney || !billingProviders.courtneytech;
    $('courtneyBillingPhone').disabled = !useCourtney || !billingProviders.courtneytech;
    document.querySelectorAll('.plan-button').forEach((button) => { button.disabled = billingBusy || !billingProviders[provider]; });
  }
  document.querySelectorAll('input[name="operatorBillingProvider"]').forEach((input) => input.addEventListener('change', updateBillingControls));
  updateBillingControls();
  async function request(path, { method = 'GET', body, token } = {}) {
    const response = await fetch(path, { method, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'same-origin' });
    let data = {}; try { data = await response.json(); } catch {}
    if (!response.ok) { const error = new Error(data.error || 'request_failed'); error.status = response.status; throw error; }
    return data;
  }
  function showSignedIn(user) {
    $('signedOut').hidden = true; $('signedIn').hidden = false; $('accountEmail').textContent = user.email || 'SYNTHNET operator';
  }
  function showSignedOut() { $('signedIn').hidden = true; $('signedOut').hidden = false; }
  async function loadInstallations(session) {
    const list = $('installationList'); list.replaceChildren();
    try {
      const result = await request('/api/operator/installations', { token: session.accessToken });
      const installations = Array.isArray(result.installations) ? result.installations : [];
      if (!installations.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'No desktops have been linked yet.'; list.append(empty); return; }
      for (const item of installations) {
        const row = document.createElement('article'); row.className = 'installation-row';
        const details = document.createElement('div'); details.className = 'installation-details';
        const name = document.createElement('strong'); name.textContent = item.displayName || 'SYNTHNET Desktop';
        const date = document.createElement('span'); const parsed = Date.parse(item.createdAt || ''); date.textContent = Number.isFinite(parsed) ? `Linked ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(parsed)}` : 'Linked desktop';
        details.append(name, date);
        const status = document.createElement('span'); status.className = item.revoked ? 'device-status revoked' : 'device-status'; status.textContent = item.revoked ? 'Revoked' : 'Active';
        row.append(details, status);
        if (!item.revoked) {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'quiet-button revoke-device'; button.textContent = 'Revoke';
          button.addEventListener('click', async () => {
            button.disabled = true; button.textContent = 'Revoking…';
            try { await request('/api/operator/installations/revoke', { method: 'POST', token: session.accessToken, body: { installationId: item.id } }); say('Desktop access has been revoked.'); await loadInstallations(session); }
            catch { say('We could not revoke that desktop. Please try again while connected.', true); button.disabled = false; button.textContent = 'Revoke'; }
          });
          row.append(button);
        }
        list.append(row);
      }
    } catch { const error = document.createElement('p'); error.className = 'empty-state'; error.textContent = 'Could not load connected desktops. Try again shortly.'; list.append(error); }
  }
  async function loadSubscription(session) {
    const box = $('subscriptionStatus');
    try {
      const result = await request('/api/operator/billing/status', { token: session.accessToken });
      billingProviders = { courtneytech: result.providers?.courtneytech === true, paystack: result.providers?.paystack === true };
      billingAvailabilityState = 'ready';
      updateBillingControls();
      const sub = result.subscription;
      if (!sub) { box.textContent = 'No active Courtney Tech access subscription. Choose a period below to continue.'; return null; }
      const end = Date.parse(sub.currentPeriodEnd || '');
      const formatted = Number.isFinite(end) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(end) : 'not available';
      if (sub.status === 'active' && end > Date.now()) {
        box.classList.add('is-active'); box.textContent = `Active (${sub.billingInterval === 'yearly' ? 'yearly' : 'monthly'}) through ${formatted}.`;
      } else if (sub.status === 'active') {
        box.classList.add('is-warning'); box.textContent = `The paid period ended ${formatted}. Connect to renew managed service access.`;
      } else {
        box.textContent = `Subscription status: ${String(sub.status || 'inactive')}. Choose a period below to activate access.`;
      }
      return sub;
    } catch {
      billingAvailabilityState = 'error';
      updateBillingControls();
      box.textContent = 'Subscription status is temporarily unavailable. Checkout will still verify payment on the server.';
      return null;
    }
  }
  let payoutSubscriptionActive = false;
  async function loadPayoutSetup(session, subscription) {
    const box = $('payoutStatus'), form = $('payoutForm');
    const end = Date.parse(subscription?.currentPeriodEnd || '');
    payoutSubscriptionActive = subscription?.status === 'active' && Number.isFinite(end) && end > Date.now();
    form.hidden = true; box.classList.remove('is-active', 'is-warning');
    if (!payoutSubscriptionActive) { box.textContent = 'An active Courtney access subscription is required before submitting payout details.'; return; }
    try {
      const result = await request('/api/operator/payout-account', { token: session.accessToken });
      if (result.request?.status === 'pending') {
        box.textContent = `Your ${result.request.accountType.replaceAll('_', ' ')} details (${result.request.maskedIdentifier}) are awaiting SYNTHNET review.`;
        return;
      }
      if (result.mapping?.configured) {
        box.classList.add('is-active'); box.textContent = `Payout destination configured: ${result.mapping.maskedLabel}. You can submit updated details below; the current mapping remains active until an update is approved.`;
        form.hidden = false; return;
      }
      if (result.request?.status === 'rejected') {
        box.classList.add('is-warning'); box.textContent = result.request.reviewNote ? `The previous request was not approved: ${result.request.reviewNote}` : 'The previous request was not approved. Submit corrected payout details to try again.';
      } else box.textContent = 'No payout account is set up yet. Submit the destination where your hotspot customers’ payments should land.';
      form.hidden = false;
    } catch {
      box.classList.add('is-warning'); box.textContent = 'Payout setup is temporarily unavailable. Your account details have not been submitted.';
    }
  }
  function updatePayoutFields() {
    const type = $('payoutAccountType').value;
    const groups = { till: $('payoutTillFields'), paybill: $('payoutPaybillFields'), bank_paybill: $('payoutBankFields') };
    const active = groups[type];
    for (const [key, group] of Object.entries(groups)) {
      group.hidden = group !== active;
      group.querySelectorAll('input').forEach((input) => { input.required = key === type; input.disabled = key !== type; });
    }
  }
  $('payoutAccountType').addEventListener('change', updatePayoutFields);
  $('payoutForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!payoutSubscriptionActive) { say('An active Courtney access subscription is required before submitting payout details.', true); return; }
    const session = readSession();
    if (!session?.accessToken) { say('Sign in again before submitting payout details.', true); return; }
    const type = $('payoutAccountType').value;
    const body = { accountType: type, dataUseAcknowledged: $('payoutConsent').checked, noticeVersion: $('payoutForm').dataset.noticeVersion };
    if (type === 'till') { body.businessName = $('payoutTillBusiness').value; body.tillNumber = $('payoutTillNumber').value; }
    else if (type === 'paybill') { body.businessName = $('payoutPaybillBusiness').value; body.paybillNumber = $('payoutPaybillNumber').value; }
    else if (type === 'bank_paybill') { body.bankName = $('payoutBankName').value; body.accountName = $('payoutAccountName').value; body.bankAccountNumber = $('payoutBankNumber').value; }
    const button = $('submitPayoutRequest'); button.disabled = true; say('Encrypting and submitting your payout details…');
    try {
      await request('/api/operator/payout-account', { method: 'POST', token: session.accessToken, body });
      $('payoutForm').reset(); updatePayoutFields(); $('payoutForm').hidden = true;
      say('Payout details submitted. SYNTHNET will review them and manually set up the matching Courtney account. Check this page for status; no email notification is sent.');
      await loadPayoutSetup(session, { status: 'active', currentPeriodEnd: new Date(Date.now() + 60000).toISOString() });
    } catch (error) {
      const messages = {
        payout_encryption_not_configured: 'Secure payout intake is not configured yet. No details were stored.',
        active_courtney_subscription_required: 'An active Courtney access subscription is required before submitting payout details.',
        payout_request_already_pending: 'A payout setup request is already awaiting review.',
        choose_supported_account_type: 'Choose a supported payout destination type.',
        enter_valid_till_details: 'Enter a valid business name and Till number.',
        enter_valid_paybill_details: 'Enter a valid business name and Paybill number.',
        enter_valid_bank_details: 'Enter a valid bank name, account holder, and account number.'
      };
      say(messages[error.message] || 'We could not submit the payout details. Please try again later.', true);
    } finally { button.disabled = false; }
  });
  async function loadPayoutAdminQueue(session) {
    const panel = $('payoutAdminPanel'), queue = $('payoutAdminQueue');
    panel.hidden = true; queue.replaceChildren();
    try {
      const result = await request('/api/operator/admin/payout-accounts', { token: session.accessToken });
      panel.hidden = false;
      if (!result.requests?.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'No payout setup requests are waiting for review.'; queue.append(empty); return; }
      for (const item of result.requests) {
        const card = document.createElement('article'); card.className = 'payout-admin-request';
        const title = document.createElement('h3'); title.textContent = `${item.operatorEmail} · ${item.accountType.replaceAll('_', ' ')}`; card.append(title);
        const operator = document.createElement('p'); operator.textContent = `Operator account: ${item.operatorUserId}`; card.append(operator);
        const detailNames = { businessName: 'Business name', tillNumber: 'Till number', paybillNumber: 'Paybill number', bankName: 'Bank', accountName: 'Account holder', bankAccountNumber: 'Bank account number' };
        for (const [key, label] of Object.entries(detailNames)) {
          if (!item.details?.[key]) continue;
          const line = document.createElement('p'); line.textContent = `${label}: ${item.details[key]}`; card.append(line);
        }
        const inputId = `courtneyId-${item.id}`;
        const label = document.createElement('label'); label.htmlFor = inputId; label.textContent = 'Courtney payment_account_id'; card.append(label);
        const accountId = document.createElement('input'); accountId.id = inputId; accountId.type = 'text'; accountId.inputMode = 'numeric'; accountId.maxLength = 19; accountId.autocomplete = 'off'; accountId.placeholder = 'Enter the ID from Courtney'; card.append(accountId);
        const confirmLabel = document.createElement('label'); confirmLabel.className = 'payout-consent';
        const confirm = document.createElement('input'); confirm.type = 'checkbox'; confirm.required = true;
        const confirmText = document.createElement('span'); confirmText.textContent = 'I added and verified this exact operator destination in Courtney, and this ID routes to it.';
        confirmLabel.append(confirm, confirmText); card.append(confirmLabel);
        const actions = document.createElement('div'); actions.className = 'payout-admin-actions';
        const approve = document.createElement('button'); approve.type = 'button'; approve.textContent = 'Verify and activate';
        approve.addEventListener('click', async () => {
          if (!confirm.checked || !/^\d{1,19}$/.test(accountId.value.trim())) { say('Confirm the Courtney setup and enter a valid payment account ID.', true); return; }
          approve.disabled = true;
          try { await request('/api/operator/admin/payout-accounts', { method: 'POST', token: session.accessToken, body: { requestId: item.id, action: 'approve', paymentAccountId: accountId.value.trim(), confirmCourtneySetup: true } }); say('Payout destination verified and mapped on the server.'); await loadPayoutAdminQueue(session); await loadPayoutSetup(session, { status: 'active', currentPeriodEnd: new Date(Date.now() + 60000).toISOString() }); }
          catch (error) { say(error.message === 'payment_account_id_already_mapped' ? 'That Courtney account ID is already assigned to another active operator mapping.' : 'We could not save this payout mapping.', true); approve.disabled = false; }
        });
        const reject = document.createElement('button'); reject.type = 'button'; reject.className = 'reject-payout'; reject.textContent = 'Reject request';
        reject.addEventListener('click', async () => {
          reject.disabled = true;
          try { await request('/api/operator/admin/payout-accounts', { method: 'POST', token: session.accessToken, body: { requestId: item.id, action: 'reject', reviewNote: 'Please submit corrected payout details.' } }); say('Payout request rejected; encrypted details were deleted.'); await loadPayoutAdminQueue(session); }
          catch { say('We could not update this payout request.', true); reject.disabled = false; }
        });
        actions.append(approve, reject); card.append(actions); queue.append(card);
      }
    } catch (error) {
      if (error.status === 403 || error.status === 503) return;
      panel.hidden = false; const failed = document.createElement('p'); failed.className = 'empty-state'; failed.textContent = 'The owner review queue is temporarily unavailable.'; queue.append(failed);
    }
  }
  async function loadEmailTemplatesAdmin(session) {
    const panel = $('emailTemplatesPanel');
    if (!panel) return;
    try {
      await request('/api/operator/admin/email-templates', { token: session.accessToken });
      panel.hidden = false;
      window.SYNTHNET_EMAIL_TEMPLATES?.init();
    } catch { panel.hidden = true; }
  }
  async function completePaystackCallback(session) {
    const params = new URLSearchParams(location.search);
    const reference = params.get('reference');
    if (!reference) return;
    say('Confirming your payment with Paystack…');
    try {
      const result = await request('/api/operator/billing/verify', { method: 'POST', token: session.accessToken, body: { reference } });
      if (result.status !== 'success') {
        say('Payment is still being confirmed. Keep this page open or refresh shortly; access is not active until server verification succeeds.');
        return;
      }
      history.replaceState({}, document.title, '/account');
      say('Payment verified. Courtney Tech access is active.');
      const subscription = await loadSubscription(session);
      await loadPayoutSetup(session, subscription);
    } catch (error) {
      say(error.status === 409 ? 'Paystack has not confirmed a successful payment yet. Keep this page open or refresh shortly to try again.' : 'We could not confirm the payment just now. Your payment is not activated until server verification succeeds; refresh shortly to try again.', true);
    }
  }
  function showCourtneyStatus(text, error = false) {
    const box = $('courtneyCheckoutStatus');
    box.hidden = false; box.textContent = text; box.classList.toggle('is-error', error);
    $('courtneyCheckStatus').hidden = false;
  }
  async function checkCourtneyPayment(session, saved = readCourtneyCheckout(), manual = false) {
    if (!session?.accessToken) return;
    if (courtneyPollTimer) { clearTimeout(courtneyPollTimer); courtneyPollTimer = null; }
    const payload = saved?.idempotencyKey ? { idempotencyKey: saved.idempotencyKey } : {};
    try {
      const result = await request('/api/operator/billing/courtney/status', { method: 'POST', token: session.accessToken, body: payload });
      const payment = { idempotencyKey: result.idempotencyKey || saved?.idempotencyKey, billingInterval: result.billingInterval || saved?.billingInterval, startedAt: saved?.startedAt || Date.now() };
      if (payment.idempotencyKey) storeCourtneyCheckout(payment);
      if (result.status === 'success') {
        clearCourtneyCheckout(); $('courtneyCheckStatus').hidden = true;
        showCourtneyStatus(`Payment confirmed${result.receipt ? ` (M-Pesa receipt ${result.receipt})` : ''}. Courtney Tech access is active.`);
        const subscription = await loadSubscription(session); await loadPayoutSetup(session, subscription); return;
      }
      if (result.status === 'failed' || result.status === 'cancelled') {
        clearCourtneyCheckout(); $('courtneyCheckStatus').hidden = true;
        showCourtneyStatus(result.status === 'cancelled' ? 'The M-Pesa request was cancelled. No subscription was activated; you may start a new payment.' : 'The M-Pesa payment failed. No subscription was activated; you may start a new payment.', true);
        return;
      }
      if (result.status === 'unknown' || result.recoveryRequired) {
        showCourtneyStatus('We could not safely confirm this M-Pesa request. Do not pay again yet. Keep this reference and check status again or contact SYNTHNET support.', true);
        return;
      }
      showCourtneyStatus('Waiting for M-Pesa confirmation. Complete the prompt on your phone; access activates only after CourtneyTech confirms payment.');
      if (manual) return;
      const elapsed = Date.now() - Number(payment.startedAt || Date.now());
      if (elapsed < 120000) courtneyPollTimer = setTimeout(() => checkCourtneyPayment(session, payment), 6000);
      else showCourtneyStatus('Payment is still pending. Do not initiate another payment; use Check payment status to safely retry verification.');
    } catch (error) {
      if (error.message === 'payment_not_found') { clearCourtneyCheckout(); $('courtneyCheckStatus').hidden = true; showCourtneyStatus('No open CourtneyTech payment was found. Choose a plan to start one.', true); return; }
      showCourtneyStatus('Status is temporarily unavailable. No new M-Pesa prompt was sent. Try checking status again shortly.', true);
    }
  }
  async function startCourtneyPayment(session, interval) {
    const phone = $('courtneyBillingPhone').value.trim();
    if (!billingProviders.courtneytech) { say('CourtneyTech operator billing is not currently enabled.', true); return; }
    if (!phone) { say('Enter the M-Pesa phone number that should receive the operator-fee prompt.', true); $('courtneyBillingPhone').focus(); return; }
    let saved = readCourtneyCheckout();
    const idempotencyKey = saved?.idempotencyKey || crypto.randomUUID();
    saved = { idempotencyKey, billingInterval: saved?.billingInterval || interval, startedAt: saved?.startedAt || Date.now() };
    storeCourtneyCheckout(saved);
    billingBusy = true; updateBillingControls();
    say('Requesting a secure M-Pesa prompt for your SYNTHNET operator subscription…');
    try {
      const result = await request('/api/operator/billing/courtney/checkout', { method: 'POST', token: session.accessToken, body: { billingInterval: interval, idempotencyKey, phone } });
      saved = { idempotencyKey: result.idempotencyKey || idempotencyKey, billingInterval: result.billingInterval || interval, startedAt: saved.startedAt };
      storeCourtneyCheckout(saved);
      if (result.status === 'success') {
        clearCourtneyCheckout(); showCourtneyStatus('Payment already confirmed. Courtney Tech access is active.');
        const subscription = await loadSubscription(session); await loadPayoutSetup(session, subscription); return;
      }
      if (result.status === 'failed') { clearCourtneyCheckout(); showCourtneyStatus('CourtneyTech rejected the payment request. No access was activated; contact SYNTHNET if this continues.', true); return; }
      if (result.status === 'unknown' || result.recoveryRequired || result.status === 'initiating') {
        showCourtneyStatus('The payment request may have reached CourtneyTech, but its result is not yet safely known. Do not retry or send another payment. Check status or contact SYNTHNET support.', true); return;
      }
      showCourtneyStatus('An M-Pesa prompt was requested. Check your phone and enter your PIN only if the recipient and amount are correct.');
      courtneyPollTimer = setTimeout(() => checkCourtneyPayment(session, readCourtneyCheckout()), 6000);
    } catch (error) {
      if (error.message === 'courtney_rejected_checkout') clearCourtneyCheckout();
      if (error.message === 'another_checkout_open') await checkCourtneyPayment(session, null, true);
      else {
        const messages = {
          courtney_billing_unavailable: 'CourtneyTech operator billing is not configured yet.',
          billing_rate_limited: 'Too many payment checks. Please wait briefly and try again.',
          another_checkout_open: 'An earlier payment is still open. Checking that payment instead of starting another prompt…',
          invalid_billing_request: 'Check the selected plan and M-Pesa number, then try again.',
          courtney_rejected_checkout: 'CourtneyTech rejected the request. No subscription was activated.',
          payment_recovery_required: 'The request may have reached CourtneyTech. Do not start a second payment; check status or contact SYNTHNET support.'
        };
        showCourtneyStatus(messages[error.message] || 'We could not start or confirm the payment. Do not pay twice; check status or try again shortly.', true);
      }
    } finally { billingBusy = false; updateBillingControls(); }
  }
  $('courtneyCheckStatus').addEventListener('click', async () => {
    const session = readSession(); if (!session?.accessToken) { say('Sign in again to check payment status.', true); return; }
    $('courtneyCheckStatus').disabled = true;
    try { await checkCourtneyPayment(session, readCourtneyCheckout(), true); }
    finally { $('courtneyCheckStatus').disabled = false; }
  });
  document.querySelectorAll('.plan-button').forEach((button) => button.addEventListener('click', async () => {
    const session = readSession();
    if (!session?.accessToken) { say('Sign in again before starting checkout.', true); return; }
    const provider = selectedBillingProvider();
    if (provider === 'courtneytech') return startCourtneyPayment(session, button.dataset.interval);
    if (provider !== 'paystack' || !billingProviders.paystack) { say('Choose a payment method that SYNTHNET currently enables.', true); return; }
    billingBusy = true; updateBillingControls(); say('Preparing secure Paystack checkout…');
    try {
      const result = await request('/api/operator/billing/checkout', { method: 'POST', token: session.accessToken, body: { billingInterval: button.dataset.interval, idempotencyKey: crypto.randomUUID() } });
      location.assign(result.authorizationUrl);
    } catch (error) {
      const messages = { billing_service_not_configured: 'Operator billing is not configured on this site yet.', could_not_start_checkout: 'We could not start checkout. Please try again shortly.', checkout_initialization_failed: 'Paystack could not initialize checkout. No access has been activated.' };
      say(messages[error.message] || 'We could not start checkout. Please try again shortly.', true);
    } finally { billingBusy = false; updateBillingControls(); }
  }));
  async function currentSession() {
    let session = readSession();
    if (!session?.accessToken || !session?.refreshToken) return null;
    if (Number(session.expiresAt) < Date.now() + 30000) {
      try { session = await request('/api/operator/auth/refresh', { method: 'POST', body: { refreshToken: session.refreshToken } }); saveSession(session); }
      catch { clearSession(); return null; }
    }
    try { const data = await request('/api/operator/auth/session', { token: session.accessToken }); return { ...session, user: data.user }; }
    catch (e) {
      if (e.status === 401) { clearSession(); return null; }
      throw e;
    }
  }
  async function completeMagicLink() {
    const params = new URLSearchParams(location.search);
    const tokenHash = params.get('token_hash');
    if (tokenHash) {
      const type = params.get('type') || 'magiclink';
      history.replaceState({}, document.title, '/account');
      const session = await request('/api/operator/auth/verify-link', { method: 'POST', body: { tokenHash, type } });
      saveSession(session); return session;
    }
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const accessToken = hash.get('access_token'), refreshToken = hash.get('refresh_token');
    if (accessToken && refreshToken) {
      history.replaceState({}, document.title, '/account');
      const session = { accessToken, refreshToken, expiresIn: Number(hash.get('expires_in')) || 3600 };
      saveSession(session); return session;
    }
    return null;
  }
  $('signInForm').addEventListener('submit', async (event) => {
    event.preventDefault(); const button = $('sendLink'); button.disabled = true; say('Sending your secure sign-in link…');
    try { const result = await request('/api/operator/auth/request-link', { method: 'POST', body: { email: $('email').value.trim() } }); say(`${result.message || 'Check your inbox for your secure sign-in link.'} If you do not see it, check your spam or junk folder.`); }
    catch (e) { say(e.message === 'enter_valid_email' ? 'Enter a valid email address.' : e.message === 'account_service_not_configured' ? 'Operator accounts are not configured on this site yet.' : 'We could not send the link. Please try again shortly.', true); }
    finally { button.disabled = false; }
  });
  $('approveForm').addEventListener('submit', async (event) => {
    event.preventDefault(); const button = $('approveDevice'); button.disabled = true; say('Checking the pairing code…');
    try {
      const session = readSession(); const code = $('pairingCode').value.toUpperCase().replace(/\s+/g, '');
      const result = await request('/api/operator/device-link/approve', { method: 'POST', token: session?.accessToken, body: { pairingCode: code } });
      $('pairingCode').value = ''; say(`${result.displayName} is approved. Return to SYNTHNET Desktop to finish linking.`); await loadInstallations(session);
    } catch (e) { say(e.message === 'sign_in_required' ? 'Your sign-in expired. Sign in again to approve this desktop.' : e.message === 'invalid_or_expired_code' ? 'That code is invalid, already used, or expired. Start a new link in Desktop.' : 'We could not approve that desktop. Please try again.', true); }
    finally { button.disabled = false; }
  });
  $('signOut').addEventListener('click', async () => {
    const session = readSession(); clearSession(); showSignedOut();
    try { if (session?.accessToken) await request('/api/operator/auth/sign-out', { method: 'POST', token: session.accessToken }); } catch {}
    say('You are signed out.');
  });
  async function init() {
    $('year').textContent = String(new Date().getFullYear());
    try {
      const callbackSession = await completeMagicLink();
      const session = await currentSession();
      if (session) {
        saveSession(session); showSignedIn(session.user || {}); if (callbackSession) say('Signed in successfully.');
        const [unused, subscription] = await Promise.all([loadInstallations(session), loadSubscription(session)]);
        await Promise.all([loadPayoutSetup(session, subscription), loadPayoutAdminQueue(session), loadEmailTemplatesAdmin(session)]);
        const savedCourtneyCheckout = readCourtneyCheckout();
        if (savedCourtneyCheckout) await checkCourtneyPayment(session, savedCourtneyCheckout, true);
        await completePaystackCallback(session);
      }
      else showSignedOut();
    } catch { showSignedOut(); say('This sign-in link may have expired. Request a new one to continue.', true); }
  }
  init();
})();
