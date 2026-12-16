'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { canStartManagedTransaction, canFinishPendingManagedTransaction, verifyEntitlementToken } = require('../electron/managed-entitlement');

function createManagedCourtneyClient({ operatorStore, deviceLinkClient, vouchers, filePath, siteUrl = 'https://synthnetdesktop.anonymiketech.space', fetchImpl = globalThis.fetch, now = Date.now }) {
  if (!operatorStore || !deviceLinkClient || !vouchers || !filePath) throw new TypeError('managed Courtney dependencies required');
  const load = () => { try { const data = JSON.parse(fs.readFileSync(filePath, 'utf8')); return Array.isArray(data) ? data : []; } catch { return []; } };
  const save = (rows) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(rows, null, 2), { mode: 0o600 });
    try { fs.chmodSync(temp, 0o600); } catch {}
    fs.renameSync(temp, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  };
  const endpoint = (name) => `${new URL(siteUrl).origin}/api/operator/courtney/transactions/${name}`;
  async function request(name, body, credential) {
    const response = await fetchImpl(endpoint(name), {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${credential}` },
      body: JSON.stringify(body), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    let data = null; try { data = await response.json(); } catch {}
    return { ok: response.ok, status: response.status, data };
  }
  function bound(row, caller) {
    return !!(caller && ((row.ip && row.ip === caller.ip) || (row.mac && caller.mac && row.mac === caller.mac)));
  }
  async function verifiedEntitlement({ refresh = false } = {}) {
    const record = operatorStore.load();
    if (!record) throw new Error('operator_credential_missing');
    let claims;
    if (refresh) {
      claims = await deviceLinkClient.syncEntitlement(operatorStore);
    } else {
      if (!record.entitlementToken) throw new Error('managed_entitlement_missing');
      claims = verifyEntitlementToken(record.entitlementToken, { expectedInstallationId: record.installationId, expectedOperatorId: record.operatorId, now: now() });
    }
    return { record, claims };
  }
  async function start({ tier, phone, ip, mac, deviceType }) {
    const { record, claims } = await verifiedEntitlement({ refresh: true });
    if (!canStartManagedTransaction(claims, { online: true, now: now() })) throw new Error('managed_courtney_access_inactive');
    const rows = load();
    const existing = rows.find((row) => row.status !== 'failed' && row.status !== 'cancelled' &&
      row.phone === phone && row.packageId === tier.id && now() - row.createdAtMs < 120000 && bound(row, { ip, mac }));
    const entry = existing || {
      idempotencyKey: crypto.randomUUID(), packageId: String(tier.id), tierName: String(tier.name || tier.id), minutes: Number(tier.minutes),
      amountKes: Number(tier.priceKsh), phone: String(phone), ip: String(ip || ''), mac: String(mac || ''),
      deviceType: deviceType === 'other' ? 'other' : 'mobile', createdAtMs: now(), createdAt: new Date(now()).toISOString(), status: 'reserved'
    };
    if (!existing) { rows.push(entry); save(rows); }
    let response;
    try {
      response = await request('start', {
        idempotencyKey: entry.idempotencyKey, packageId: entry.packageId,
        minutes: entry.minutes, amountKes: entry.amountKes, phone: entry.phone
      }, record.credential);
    } catch { throw new Error('account_service_unavailable'); }
    if (!response.data?.transactionId) throw new Error(response.data?.error || 'managed_transaction_unavailable');
    Object.assign(entry, { transactionId: response.data.transactionId, reference: response.data.reference || null,
      status: response.data.status, checkoutRequestId: response.data.checkoutRequestId || null, updatedAt: new Date(now()).toISOString() });
    save(rows);
    return { ok: true, id: entry.transactionId, ref: entry.reference, amount: entry.amountKes, tier: entry.packageId, status: entry.status, resumed: !!existing };
  }
  async function status(transactionId, caller) {
    const rows = load();
    const entry = rows.find((row) => row.transactionId === transactionId);
    if (!entry || !bound(entry, caller)) return { status: 'unknown', message: 'Payment not found.' };
    let auth;
    try { auth = await verifiedEntitlement({ refresh: true }); }
    catch {
      try { auth = await verifiedEntitlement({ refresh: false }); }
      catch { return { status: entry.status || 'pending', recoveryRequired: true, message: 'The saved payment is safe. Reconnect to verify it before activation.' }; }
    }
    if (!canFinishPendingManagedTransaction(auth.claims, { online: true, createdAt: entry.createdAt, now: now() }))
      return { status: entry.status || 'pending', recoveryRequired: true, message: 'This payment cannot be verified under the current access/grace window. Contact the operator; do not pay again.' };
    let result;
    try { result = await request('status', { transactionId: entry.transactionId }, auth.record.credential); }
    catch { return { status: entry.status || 'pending', recoveryRequired: true, message: 'The saved payment is safe. Reconnect to verify it before activation.' }; }
    if (!result.data) return { status: entry.status || 'pending', recoveryRequired: true, message: 'Payment status is temporarily unavailable.' };
    const providerState = String(result.data.status || 'unknown');
    Object.assign(entry, { status: providerState, checkoutRequestId: result.data.checkoutRequestId || entry.checkoutRequestId, updatedAt: new Date(now()).toISOString() });
    if (providerState === 'paid' || providerState === 'fulfilled') {
      const [voucherCode] = await vouchers.create({ tier: entry.packageId, minutes: entry.minutes, count: 1, phone: entry.phone, managedTransactionId: entry.transactionId });
      entry.voucherCode = voucherCode;
      save(rows); // Persist local fulfillment before acknowledging it to the server.
      let ack;
      try { ack = await request('fulfill', { transactionId: entry.transactionId, voucherCode }, auth.record.credential); }
      catch { return { status: 'paid', receipt: result.data.receipt || '', voucher: voucherCode, recoveryRequired: true, message: 'Payment verified. Access is saved and will be completed automatically when the account service returns.' }; }
      if (!ack.ok) return { status: 'paid', receipt: result.data.receipt || '', voucher: voucherCode, recoveryRequired: true, message: 'Payment verified. Access is saved and will be completed automatically when the account service returns.' };
      entry.status = 'fulfilled'; save(rows);
      return { status: 'success', receipt: result.data.receipt || '', voucher: voucherCode };
    }
    save(rows);
    if (providerState === 'failed' || providerState === 'cancelled') return { status: 'failed', message: 'The provider did not complete this payment.' };
    if (result.data.recoveryRequired) return { status: providerState, recoveryRequired: true, message: 'The provider outcome is ambiguous. Do not pay again; contact the operator to reconcile this reference.' };
    return { status: 'pending', elapsedMs: now() - entry.createdAtMs };
  }
  return Object.freeze({ start, status, hasTransaction: (id) => load().some((row) => row.transactionId === id), filePath });
}
module.exports = { createManagedCourtneyClient };
