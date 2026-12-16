'use strict';
const crypto = require('node:crypto');
const { CREDENTIAL_RE, UUID_RE } = require('./secure-operator-store');
const { verifyEntitlementToken } = require('./managed-entitlement');

const DEFAULT_SITE_URL = 'https://synthnetdesktop.anonymiketech.space';
const PAIRING_CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('device_link_cancelled'));
    const timer = setTimeout(done, ms);
    function done() { signal?.removeEventListener('abort', abort); resolve(); }
    function abort() { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('device_link_cancelled')); }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function postJson(fetchImpl, url, body, signal, timeoutMs = 12000, credential = '') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abortParent = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortParent, { once: true });
  try {
    const response = await fetchImpl(url, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
      body: JSON.stringify(body), signal: controller.signal, cache: 'no-store', redirect: 'error'
    });
    let data = null; try { data = await response.json(); } catch {}
    return { status: response.status, ok: response.ok, data };
  } catch {
    if (signal?.aborted) throw new Error('device_link_cancelled');
    throw new Error('account_service_unavailable');
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abortParent);
  }
}

function createDeviceLinkClient({
  fetchImpl = globalThis.fetch,
  siteUrl = DEFAULT_SITE_URL,
  randomBytes = crypto.randomBytes,
  now = Date.now,
  sleep = delay,
  pollIntervalMs = 2000,
  verifyEntitlement = verifyEntitlementToken
} = {}) {
  const origin = new URL(siteUrl);
  if (origin.protocol !== 'https:') throw new Error('account_site_must_use_https');
  const base = origin.origin;

  async function begin(displayName = 'SYNTHNET Desktop') {
    const verifier = randomBytes(32).toString('hex');
    const result = await postJson(fetchImpl, `${base}/api/operator/device-link/start`, { verifier, displayName });
    if (!result.ok || result.status !== 201) throw new Error(result.status >= 500 || result.status === 429 ? 'account_service_unavailable' : 'could_not_start_device_link');
    const body = result.data || {};
    const expiresAtMs = Date.parse(body.expiresAt);
    const expectedApproval = `${base}/account`;
    if (!UUID_RE.test(String(body.requestId || '')) || !PAIRING_CODE_RE.test(String(body.pairingCode || '')) ||
        !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 12 * 60 * 1000 || body.approvalUrl !== expectedApproval)
      throw new Error('invalid_account_service_response');
    return Object.freeze({ requestId: body.requestId, verifier, pairingCode: body.pairingCode, expiresAt: expiresAtMs, approvalUrl: expectedApproval });
  }

  async function revokeCredential(installationId, credential) {
    if (!UUID_RE.test(String(installationId || '')) || !CREDENTIAL_RE.test(String(credential || ''))) return false;
    const result = await postJson(fetchImpl, `${base}/api/operator/device-link/revoke`, { installationId }, undefined, 12000, credential);
    return result.ok && result.data?.ok === true;
  }

  async function syncEntitlement(store) {
    const record = store?.load();
    if (!record || !CREDENTIAL_RE.test(String(record.credential || '')) || !UUID_RE.test(String(record.installationId || '')) || !UUID_RE.test(String(record.operatorId || '')))
      throw new Error('operator_credential_missing');
    const result = await postJson(fetchImpl, `${base}/api/operator/entitlement/sync`, {}, undefined, 12000, record.credential);
    if (!result.ok) {
      if (result.status >= 500 || result.status === 429) throw new Error('account_service_unavailable');
      if (result.status === 401 || result.status === 403) throw new Error('installation_not_active');
      throw new Error('could_not_sync_entitlement');
    }
    const claims = verifyEntitlement(String(result.data?.token || ''), {
      expectedInstallationId: record.installationId, expectedOperatorId: record.operatorId
    });
    store.saveEntitlement(result.data.token);
    return claims;
  }

  async function waitForApproval(link, { store, signal, onStatus = () => {} } = {}) {
    if (!store || !UUID_RE.test(String(link?.requestId || '')) || !/^[0-9a-f]{64}$/.test(String(link?.verifier || '')) || !Number.isFinite(Number(link?.expiresAt)))
      throw new Error('invalid_device_link_state');
    let failures = 0;
    while (now() < link.expiresAt) {
      if (signal?.aborted) throw new Error('device_link_cancelled');
      try {
        const result = await postJson(fetchImpl, `${base}/api/operator/device-link/poll`, { requestId: link.requestId, verifier: link.verifier }, signal);
        if (!result.ok) {
          if (result.status === 429 || result.status >= 500) throw new Error('account_service_unavailable');
          throw new Error('device_link_rejected');
        }
        const status = result.data?.status;
        if (status === 'pending') { failures = 0; onStatus('pending'); await sleep(pollIntervalMs, signal); continue; }
        if (status === 'expired') throw new Error('device_link_expired');
        if (status === 'cancelled' || status === 'consumed') throw new Error('device_link_no_longer_available');
        if (status !== 'linked') throw new Error('invalid_account_service_response');
        const credential = String(result.data.desktopCredential || '');
        const installationId = String(result.data.installationId || '');
        const operatorId = String(result.data.operatorId || '');
        if (!CREDENTIAL_RE.test(credential) || !UUID_RE.test(installationId) || !UUID_RE.test(operatorId))
          throw new Error('invalid_account_service_response');
        try { store.save({ credential, installationId, operatorId }); }
        catch {
          try { await revokeCredential(installationId, credential); } catch {}
          throw new Error('secure_storage_failed');
        }
        onStatus('linked');
        return Object.freeze({ installationId, operatorId });
      } catch (error) {
        if (signal?.aborted || error.message === 'device_link_cancelled') throw new Error('device_link_cancelled');
        if (error.message !== 'account_service_unavailable') throw error;
        failures++;
        onStatus('temporarily-unavailable');
        const waitMs = Math.min(15000, pollIntervalMs * (2 ** Math.min(failures, 3)));
        await sleep(waitMs, signal);
      }
    }
    throw new Error('device_link_expired');
  }

  return Object.freeze({ begin, waitForApproval, revokeCredential, syncEntitlement });
}

module.exports = { createDeviceLinkClient, DEFAULT_SITE_URL, PAIRING_CODE_RE, delay, postJson };
