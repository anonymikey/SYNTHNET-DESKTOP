'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const phone = (value) => {
  const raw = String(value || '').replace(/[\s()+-]/g, '');
  if (/^0[17][0-9]{8}$/.test(raw)) return `254${raw.slice(1)}`;
  if (/^254[17][0-9]{8}$/.test(raw)) return raw;
  if (/^[17][0-9]{8}$/.test(raw)) return `254${raw}`;
  return '';
};
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const ref = () => `SN${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
const enabled = () => process.env.MANAGED_COURTNEY_ENABLED === 'true' && !!(process.env.COURTNEYTECH_API_KEY && process.env.COURTNEYTECH_API_SECRET);

async function installation(req) {
  const token = String(req.headers?.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]{43})$/i)?.[1] || '';
  if (!token || !db.ready({ service: true })) return null;
  const credentialHash = sha256(token);
  const result = await db.call(`/rest/v1/operator_installations?credential_sha256=eq.${credentialHash}&revoked_at=is.null&select=id,operator_user_id`, { service: true });
  const record = Array.isArray(result.data) ? result.data[0] : null;
  return result.ok && record?.id && record?.operator_user_id ? record : null;
}

async function operatorConfig(ownerId) {
  const [subscriptions, mappings] = await Promise.all([
    db.call(`/rest/v1/operator_subscriptions?operator_user_id=eq.${ownerId}&service_code=eq.courtney_access&status=eq.active&current_period_end=gt.${encodeURIComponent(new Date().toISOString())}&select=id&limit=1`, { service: true }),
    db.call(`/rest/v1/operator_payout_account_mappings?operator_user_id=eq.${ownerId}&status=eq.active&select=id,payment_account_id&limit=1`, { service: true })
  ]);
  const subscription = Array.isArray(subscriptions.data) ? subscriptions.data[0] : null;
  const mapping = Array.isArray(mappings.data) ? mappings.data[0] : null;
  return { ok: subscriptions.ok && mappings.ok, subscription, mapping };
}

async function provider(method, route, body) {
  const base = String(process.env.COURTNEYTECH_BASE_URL || 'https://courtneytech.xyz/api').replace(/\/+$/, '');
  const response = await fetch(`${base}${route}`, {
    method, headers: {
      'X-API-Key': process.env.COURTNEYTECH_API_KEY,
      'X-API-Secret': process.env.COURTNEYTECH_API_SECRET,
      'Content-Type': 'application/json', Accept: 'application/json'
    }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000), redirect: 'error'
  });
  let data = null; try { data = await response.json(); } catch {}
  return { ok: response.ok, status: response.status, data };
}

async function rpc(name, body) {
  return db.call(`/rest/v1/rpc/${name}`, { method: 'POST', service: true, body });
}
function row(response) { return Array.isArray(response.data) ? response.data[0] : response.data; }
function safeTransaction(record) {
  return {
    transactionId: record.id, status: record.status, reference: record.provider_reference,
    checkoutRequestId: record.checkout_request_id || null, packageId: record.package_id,
    amountKes: record.package_amount_kes, createdAt: record.created_at,
    receipt: record.provider_receipt || null, voucherCode: record.local_voucher_code || null
  };
}

async function start(req, input) {
  if (!enabled()) return { status: 503, body: { error: 'managed_courtney_disabled' } };
  const install = await installation(req);
  if (!install) return { status: 401, body: { error: 'installation_not_active' } };
  const idempotencyKey = String(input.idempotencyKey || '');
  const packageId = String(input.packageId || '').trim();
  const minutes = Number(input.minutes), amountKes = Number(input.amountKes), msisdn = phone(input.phone);
  if (!uuid.test(idempotencyKey) || packageId.length < 1 || packageId.length > 80 ||
      !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600 ||
      !Number.isSafeInteger(amountKes) || amountKes < 1 || amountKes > 1000000 || !msisdn)
    return { status: 400, body: { error: 'invalid_transaction_request' } };
  const config = await operatorConfig(install.operator_user_id);
  if (!config.ok) return { status: 503, body: { error: 'managed_service_unavailable' } };
  if (!config.subscription) return { status: 403, body: { error: 'courtney_access_inactive' } };
  if (!config.mapping || !Number.isSafeInteger(Number(config.mapping.payment_account_id)) || Number(config.mapping.payment_account_id) <= 0)
    return { status: 409, body: { error: 'payout_account_not_configured' } };

  const transactionId = crypto.randomUUID();
  const reserve = await rpc('reserve_managed_courtney_transaction', {
    p_id: transactionId, p_operator_user_id: install.operator_user_id, p_installation_id: install.id,
    p_idempotency_key: idempotencyKey, p_payout_mapping_id: config.mapping.id,
    p_payment_account_id: Number(config.mapping.payment_account_id), p_package_id: packageId,
    p_package_minutes: minutes, p_package_amount_kes: amountKes, p_customer_phone: msisdn, p_provider_reference: ref()
  });
  const reserved = row(reserve);
  if (!reserve.ok || !reserved?.transaction_id) return { status: 503, body: { error: 'transaction_reservation_failed' } };
  let snapshot = null;
  if (!reserved.is_new) {
    const existing = await findTransaction(reserved.transaction_id, install.id);
    if (!existing) return { status: 503, body: { error: 'transaction_recovery_unavailable' } };
    if (existing.status !== 'reserved')
      return { status: 200, body: { ...safeTransaction(existing), reused: true, recoveryRequired: existing.status === 'unknown' || existing.status === 'initiating' } };
    snapshot = existing; // No provider call can have occurred until the atomic claim changes this to `initiating`.
  }

  const claim = await rpc('claim_managed_courtney_initiation', { p_transaction_id: reserved.transaction_id });
  if (!claim.ok) return { status: 503, body: { error: 'transaction_recovery_required', transactionId: reserved.transaction_id } };
  if (claim.data !== true) {
    const current = await findTransaction(reserved.transaction_id, install.id);
    return { status: 202, body: { ...(current ? safeTransaction(current) : { transactionId: reserved.transaction_id }), recoveryRequired: true } };
  }
  snapshot = snapshot || await findTransaction(reserved.transaction_id, install.id);
  if (!snapshot) return { status: 503, body: { error: 'transaction_recovery_required', transactionId: reserved.transaction_id } };
  try {
    const init = await provider('POST', '/v2/stkpush', {
      payment_account_id: Number(snapshot.payment_account_id), phone: snapshot.customer_phone,
      amount: Number(snapshot.package_amount_kes), reference: snapshot.provider_reference, description: 'SYNTHNET WiFi'
    });
    const checkout = init.data?.checkoutRequestId || init.data?.checkout_request_id;
    if (!init.ok || init.data?.success !== true || typeof checkout !== 'string' || !checkout || checkout.length > 160) {
      await rpc('transition_managed_courtney_transaction', {
        p_transaction_id: snapshot.id, p_next_status: 'unknown', p_provider_status: `init_http_${init.status}`.slice(0, 80)
      });
      return { status: 202, body: { ...safeTransaction(snapshot), status: 'unknown', recoveryRequired: true } };
    }
    const transitioned = await rpc('transition_managed_courtney_transaction', {
      p_transaction_id: snapshot.id, p_next_status: 'pending', p_checkout_request_id: checkout, p_provider_status: 'pending'
    });
    if (!transitioned.ok || transitioned.data !== true) return { status: 202, body: { ...safeTransaction(snapshot), status: 'initiating', recoveryRequired: true } };
    return { status: 201, body: { ...safeTransaction(snapshot), status: 'pending', checkoutRequestId: checkout } };
  } catch {
    await rpc('transition_managed_courtney_transaction', { p_transaction_id: snapshot.id, p_next_status: 'unknown', p_provider_status: 'init_transport_unknown' });
    return { status: 202, body: { ...safeTransaction(snapshot), status: 'unknown', recoveryRequired: true } };
  }
}

async function findTransaction(transactionId, installationId) {
  const result = await db.call(`/rest/v1/managed_courtney_transactions?id=eq.${encodeURIComponent(transactionId)}&installation_id=eq.${encodeURIComponent(installationId)}&select=id,operator_user_id,installation_id,payout_mapping_id,payment_account_id,package_id,package_minutes,package_amount_kes,customer_phone,provider_reference,checkout_request_id,provider_transaction_id,status,provider_status,provider_amount_kes,provider_receipt,local_voucher_code,created_at`, { service: true });
  const record = Array.isArray(result.data) ? result.data[0] : null;
  return result.ok ? record : null;
}

async function status(req, input) {
  if (!enabled()) return { status: 503, body: { error: 'managed_courtney_disabled' } };
  const install = await installation(req);
  if (!install) return { status: 401, body: { error: 'installation_not_active' } };
  const id = String(input.transactionId || '');
  if (!uuid.test(id)) return { status: 400, body: { error: 'invalid_transaction_id' } };
  const record = await findTransaction(id, install.id);
  if (!record) return { status: 404, body: { error: 'transaction_not_found' } };
  if (record.status === 'initiating' || (record.status === 'unknown' && !record.checkout_request_id))
    return { status: 200, body: { ...safeTransaction(record), recoveryRequired: true } };
  if (!['pending', 'unknown'].includes(record.status)) return { status: 200, body: safeTransaction(record) };
  const claim = await rpc('claim_managed_courtney_status_poll', { p_transaction_id: id });
  if (!claim.ok) return { status: 503, body: { error: 'transaction_recovery_unavailable' } };
  if (claim.data !== true) return { status: 200, body: safeTransaction(record) };
  let checked;
  try { checked = await provider('POST', '/v2/status', { checkout_request_id: record.checkout_request_id }); }
  catch { return { status: 200, body: { ...safeTransaction(record), status: 'pending', transientProviderError: true } }; }
  const data = checked.data || {};
  if (!checked.ok || data.success === false) return { status: 200, body: { ...safeTransaction(record), status: 'pending', transientProviderError: true } };
  const outcome = String(data.status || '').toLowerCase();
  if (outcome === 'completed') {
    const paidAmount = Number(data.amountKes);
    if (!Number.isSafeInteger(paidAmount) || paidAmount !== Number(record.package_amount_kes))
      return { status: 409, body: { ...safeTransaction(record), status: 'unknown', error: 'provider_result_not_verifiable', recoveryRequired: true } };
    const transition = await rpc('transition_managed_courtney_transaction', {
      p_transaction_id: id, p_next_status: 'paid', p_provider_status: outcome,
      p_provider_transaction_id: String(data.transactionId || data.transaction_id || '').slice(0, 160) || null,
      p_provider_amount_kes: paidAmount, p_provider_receipt: String(data.mpesaReceipt || data.mpesa_receipt || '').slice(0, 80) || null
    });
    if (!transition.ok) return { status: 503, body: { error: 'transaction_recovery_unavailable' } };
    const paid = await findTransaction(id, install.id);
    return { status: 200, body: safeTransaction(paid || record) };
  }
  if (outcome === 'failed' || outcome === 'cancelled') {
    const transition = await rpc('transition_managed_courtney_transaction', { p_transaction_id: id, p_next_status: outcome, p_provider_status: outcome });
    if (!transition.ok) return { status: 503, body: { error: 'transaction_recovery_unavailable' } };
    return { status: 200, body: { ...safeTransaction(record), status: outcome } };
  }
  return { status: 200, body: { ...safeTransaction(record), status: 'pending' } };
}

async function acknowledgeFulfillment(req, input) {
  if (!enabled()) return { status: 503, body: { error: 'managed_courtney_disabled' } };
  const install = await installation(req);
  if (!install) return { status: 401, body: { error: 'installation_not_active' } };
  const id = String(input.transactionId || ''), code = String(input.voucherCode || '').trim().toUpperCase();
  if (!uuid.test(id) || !/^[A-Z0-9-]{1,40}$/.test(code)) return { status: 400, body: { error: 'invalid_fulfillment_acknowledgment' } };
  const record = await findTransaction(id, install.id);
  if (!record) return { status: 404, body: { error: 'transaction_not_found' } };
  if (record.status === 'fulfilled') return record.local_voucher_code === code
    ? { status: 200, body: { ok: true, alreadyFulfilled: true } }
    : { status: 409, body: { error: 'transaction_already_fulfilled' } };
  if (record.status !== 'paid') return { status: 409, body: { error: 'payment_not_verified' } };
  const result = await rpc('transition_managed_courtney_transaction', {
    p_transaction_id: id, p_next_status: 'fulfilled', p_provider_amount_kes: record.provider_amount_kes,
    p_local_voucher_code: code
  });
  if (!result.ok || result.data !== true) return { status: 503, body: { error: 'fulfillment_acknowledgment_failed' } };
  return { status: 200, body: { ok: true, alreadyFulfilled: false } };
}

module.exports = { enabled, phone, installation, start, status, acknowledgeFulfillment, _test: { operatorConfig, findTransaction, safeTransaction, ref } };
