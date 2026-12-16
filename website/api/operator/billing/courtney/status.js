'use strict';
const db = require('../../_supabase');
const { readJson, json, method, bearer } = require('../../_http');
const { checkLimits, setRetryAfter } = require('../../_rate-limit');
const courtney = require('../_courtney-operator');

module.exports = async function status(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true }) || !courtney.credentialsReady()) return json(res, 503, { error: 'courtney_billing_unavailable' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  const limits = await checkLimits([{ scope: 'courtney_operator_billing_status', subject: user.id, limit: 24, windowSeconds: 120 }]);
  if (!limits.ok || !limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, limits.ok ? 429 : 503, { error: limits.ok ? 'billing_rate_limited' : 'billing_service_unavailable' }); }
  let body;
  try { body = await readJson(req, 2048); } catch { return json(res, 400, { error: 'invalid_request' }); }
  const key = String(body.idempotencyKey || '').toLowerCase();
  if (key && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)) return json(res, 400, { error: 'invalid_billing_request' });
  const paymentFilter = key
    ? `idempotency_key=eq.${encodeURIComponent(key)}`
    : 'status=in.(ready,initiating,pending,unknown)&order=created_at.desc';
  const found = await db.call(`/rest/v1/courtney_operator_billing_payments?operator_user_id=eq.${encodeURIComponent(user.id)}&${paymentFilter}&select=operator_user_id,idempotency_key,billing_interval,amount_subunits,status,merchant_reference,courtney_checkout_request_id,courtney_transaction_id,mpesa_receipt,updated_at,last_status_checked_at&limit=1`, { service: true });
  const payment = found.data?.[0];
  if (!found.ok) return json(res, 503, { error: 'could_not_load_payment' });
  if (!payment || payment.operator_user_id !== user.id) return json(res, 404, { error: 'payment_not_found' });
  if (payment.status === 'success') return json(res, 200, { status: 'success', idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, receipt: payment.mpesa_receipt || null });
  if (['failed', 'cancelled'].includes(payment.status)) return json(res, 200, { status: payment.status, idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval });
  if (!payment.courtney_checkout_request_id || !payment.courtney_transaction_id) {
    const updated = Date.parse(payment.updated_at || '');
    const statusValue = payment.status === 'initiating' && Number.isFinite(updated) && Date.now() - updated > 120000 ? 'unknown' : payment.status;
    if (statusValue === 'unknown' && payment.status !== 'unknown') {
      await db.call('/rest/v1/rpc/transition_courtney_operator_subscription_payment', {
        method: 'POST', service: true,
        body: { p_operator_user_id: user.id, p_idempotency_key: key, p_next_status: 'unknown' }
      });
    }
    return json(res, 200, { status: statusValue, idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, recoveryRequired: true });
  }

  const claimed = await db.call('/rest/v1/rpc/claim_courtney_operator_subscription_status_check', {
    method: 'POST', service: true, body: { p_operator_user_id: user.id, p_idempotency_key: key, p_min_interval_seconds: 5 }
  });
  if (!claimed.ok) return json(res, 503, { error: 'payment_status_unavailable' });
  if (claimed.data !== true) return json(res, 200, { status: 'pending', idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, retryAfterSeconds: 5 });

  const checked = await courtney.request('/v2/status', { method: 'POST', body: { checkout_request_id: payment.courtney_checkout_request_id }, allowDisabled: true });
  if (!checked.ok || checked.data?.success !== true) return json(res, 200, { status: 'pending', idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, transientProviderError: true });
  const providerStatus = courtney.cleanProviderStatus(checked.data);
  if (!providerStatus) return json(res, 200, { status: 'pending', idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, transientProviderError: true });
  const reportedCheckout = checked.data?.checkoutRequestId ?? checked.data?.checkout_request_id;
  const reportedTransaction = checked.data?.transactionId ?? checked.data?.transaction_id;
  if (String(reportedCheckout || '') !== payment.courtney_checkout_request_id || String(reportedTransaction || '') !== payment.courtney_transaction_id)
    return json(res, 409, { status: 'pending', idempotencyKey: payment.idempotency_key, error: 'provider_result_not_verifiable', recoveryRequired: true });
  if (providerStatus === 'pending') return json(res, 200, { status: 'pending', idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval, retryAfterSeconds: 5 });
  if (providerStatus === 'failed' || providerStatus === 'cancelled') {
    const transition = await db.call('/rest/v1/rpc/transition_courtney_operator_subscription_payment', {
      method: 'POST', service: true,
      body: { p_operator_user_id: user.id, p_idempotency_key: key, p_next_status: providerStatus }
    });
    if (!transition.ok) return json(res, 503, { error: 'payment_status_unavailable' });
    return json(res, 200, { status: providerStatus, idempotencyKey: payment.idempotency_key, billingInterval: payment.billing_interval });
  }
  if (!courtney.confirmedPayment(checked.data, payment)) return json(res, 409, { status: 'pending', error: 'provider_result_not_verifiable', recoveryRequired: true });

  const amountKes = Number(checked.data.amountKes ?? checked.data.amount_kes);
  const receipt = String(checked.data.mpesaReceipt ?? checked.data.mpesa_receipt);
  const fulfilled = await db.call('/rest/v1/rpc/fulfill_courtney_operator_subscription', {
    method: 'POST', service: true,
    body: {
      p_operator_user_id: user.id,
      p_idempotency_key: key,
      p_checkout_request_id: payment.courtney_checkout_request_id,
      p_transaction_id: payment.courtney_transaction_id,
      p_amount_subunits: amountKes * 100,
      p_currency: 'KES',
      p_paid_status: 'completed',
      p_receipt: receipt
    }
  });
  if (!fulfilled.ok || fulfilled.data !== true) return json(res, 503, { error: 'payment_recording_pending' });
  return json(res, 200, { status: 'success', billingInterval: payment.billing_interval, receipt });
};
