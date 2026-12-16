'use strict';
const db = require('../../_supabase');
const { readJson, json, method, bearer } = require('../../_http');
const { checkLimits, setRetryAfter } = require('../../_rate-limit');
const courtney = require('../_courtney-operator');

function rateLimited(res, limits) {
  if (!limits.ok) { setRetryAfter(res, limits.retryAfter); return json(res, 503, { error: 'billing_service_unavailable' }); }
  if (!limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, 429, { error: 'billing_rate_limited' }); }
  return null;
}
module.exports = async function checkout(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true }) || !courtney.enabled()) return json(res, 503, { error: 'courtney_billing_unavailable' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  const limits = await checkLimits([{ scope: 'courtney_operator_billing_start', subject: user.id, limit: 4, windowSeconds: 300 }]);
  const limited = rateLimited(res, limits); if (limited) return limited;
  let body;
  try { body = await readJson(req, 4096); } catch { return json(res, 400, { error: 'invalid_request' }); }
  const interval = String(body.billingInterval || '');
  const plan = courtney.PLANS[interval];
  const phone = courtney.normalizePhone(body.phone);
  const idempotencyKey = String(body.idempotencyKey || '').toLowerCase();
  if (!plan || !phone || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(idempotencyKey))
    return json(res, 400, { error: 'invalid_billing_request' });

  const reservedResponse = await db.call('/rest/v1/rpc/reserve_courtney_operator_subscription_payment', {
    method: 'POST', service: true,
    body: {
      p_operator_user_id: user.id,
      p_idempotency_key: idempotencyKey,
      p_merchant_reference: courtney.base36Reference(),
      p_billing_interval: interval,
      p_merchant_payment_account_id: courtney.accountId()
    }
  });
  const payment = courtney.dbRow(reservedResponse);
  if (!reservedResponse.ok || !payment?.idempotency_key || payment.operator_user_id !== user.id)
    return json(res, reservedResponse.status === 409 ? 409 : 503, { error: reservedResponse.data?.message?.includes('another subscription checkout') ? 'another_checkout_open' : 'could_not_reserve_payment' });
  if (payment.billing_interval !== interval || Number(payment.amount_subunits) !== plan.amountSubunits)
    return json(res, 409, { error: 'checkout_key_already_used' });
  if (!Number.isSafeInteger(Number(payment.merchant_payment_account_id)) || Number(payment.merchant_payment_account_id) <= 0)
    return json(res, 503, { error: 'courtney_billing_unavailable' });
  if (payment.status === 'success') return json(res, 200, { status: 'success', idempotencyKey: payment.idempotency_key, billingInterval: interval });
  if (payment.status === 'failed' || payment.status === 'cancelled') return json(res, 409, { status: payment.status, error: 'payment_not_available' });
  if (payment.status === 'pending' || payment.status === 'unknown' || payment.status === 'initiating') {
    return json(res, 200, { status: payment.status, idempotencyKey: payment.idempotency_key, billingInterval: interval, recoveryRequired: payment.status === 'unknown' || payment.status === 'initiating' });
  }

  const claim = await db.call('/rest/v1/rpc/claim_courtney_operator_subscription_initiation', {
    method: 'POST', service: true, body: { p_operator_user_id: user.id, p_idempotency_key: payment.idempotency_key }
  });
  if (!claim.ok) return json(res, 503, { error: 'payment_recovery_required' });
  if (claim.data !== true) return json(res, 202, { status: payment.status, idempotencyKey: payment.idempotency_key, recoveryRequired: true });

  const initialized = await courtney.request('/v2/stkpush', {
    method: 'POST',
    body: {
      payment_account_id: Number(payment.merchant_payment_account_id),
      phone,
      amount: plan.amountKes,
      reference: payment.merchant_reference,
      description: 'SYNTHNET fee'
    }
  });
  const checkoutRequestId = courtney.checkoutId(initialized.data);
  const providerTransactionId = courtney.transactionId(initialized.data);
  if (!initialized.ok || initialized.data?.success !== true || !checkoutRequestId || !providerTransactionId) {
    // A timeout, 5xx, or malformed success can mean Courtney accepted the STK prompt. Never send a duplicate.
    const definitiveRejection = !initialized.transportError && [400, 401, 402, 403, 404].includes(initialized.status) && initialized.data?.success === false;
    await db.call('/rest/v1/rpc/transition_courtney_operator_subscription_payment', {
      method: 'POST', service: true,
      body: { p_operator_user_id: user.id, p_idempotency_key: payment.idempotency_key, p_next_status: definitiveRejection ? 'failed' : 'unknown' }
    });
    return json(res, definitiveRejection ? 502 : 202, { status: definitiveRejection ? 'failed' : 'unknown', idempotencyKey: payment.idempotency_key, error: definitiveRejection ? 'courtney_rejected_checkout' : 'payment_recovery_required', recoveryRequired: !definitiveRejection });
  }

  const recorded = await db.call('/rest/v1/rpc/record_courtney_operator_subscription_checkout', {
    method: 'POST', service: true,
    body: { p_operator_user_id: user.id, p_idempotency_key: payment.idempotency_key, p_checkout_request_id: checkoutRequestId, p_transaction_id: providerTransactionId }
  });
  if (!recorded.ok || recorded.data !== true) {
    await db.call('/rest/v1/rpc/transition_courtney_operator_subscription_payment', {
      method: 'POST', service: true,
      body: { p_operator_user_id: user.id, p_idempotency_key: payment.idempotency_key, p_next_status: 'unknown' }
    });
    return json(res, 202, { status: 'unknown', idempotencyKey: payment.idempotency_key, error: 'payment_recovery_required', recoveryRequired: true });
  }
  return json(res, 201, { status: 'pending', idempotencyKey: payment.idempotency_key, billingInterval: interval });
};
