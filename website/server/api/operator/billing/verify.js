'use strict';
const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');
const paystack = require('./_paystack');

module.exports = async function verify(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true }) || !paystack.enabled()) return json(res, 503, { error: 'billing_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  let body;
  try { body = await readJson(req, 2048); } catch { return json(res, 400, { error: 'invalid_request' }); }
  const reference = String(body.reference || '').trim();
  if (!/^synthnet_courtney_[a-f0-9]{36}$/.test(reference)) return json(res, 400, { error: 'invalid_reference' });
  const paymentResult = await db.call(`/rest/v1/operator_payments?operator_user_id=eq.${encodeURIComponent(user.id)}&paystack_reference=eq.${encodeURIComponent(reference)}&service_code=eq.courtney_access&select=paystack_reference,amount_subunits,currency,billing_interval,status&limit=1`, { service: true });
  const payment = paymentResult.data?.[0];
  if (!paymentResult.ok) return json(res, 503, { error: 'could_not_verify_payment' });
  if (!payment) return json(res, 404, { error: 'payment_not_found' });
  if (payment.status === 'success') return json(res, 200, { status: 'success', billingInterval: payment.billing_interval });

  const result = await paystack.verify(reference);
  const transaction = result.data?.data;
  if (!result.ok || !paystack.validVerifiedTransaction(transaction, payment)) {
    if (transaction && ['failed', 'abandoned', 'reversed'].includes(String(transaction.status || '').toLowerCase())) {
      await db.call(`/rest/v1/operator_payments?paystack_reference=eq.${encodeURIComponent(reference)}&operator_user_id=eq.${encodeURIComponent(user.id)}&status=in.(initialized,pending)`, { method: 'PATCH', service: true, prefer: 'return=minimal', body: { status: 'failed', updated_at: new Date().toISOString() } });
      return json(res, 409, { status: 'failed', error: 'payment_not_successful' });
    }
    return json(res, 409, { status: 'pending', error: 'payment_not_confirmed' });
  }
  const fulfilled = await db.call('/rest/v1/rpc/fulfill_paystack_courtney_subscription', {
    method: 'POST', service: true, body: {
      p_reference: reference,
      p_amount_subunits: Number(transaction.amount),
      p_currency: String(transaction.currency).toUpperCase(),
      p_paid_status: String(transaction.status),
      p_paid_at: transaction.paid_at || transaction.transaction_date || new Date().toISOString()
    }
  });
  if (!fulfilled.ok || fulfilled.data !== true) return json(res, 503, { error: 'payment_recording_pending' });
  return json(res, 200, { status: 'success', billingInterval: payment.billing_interval });
};
