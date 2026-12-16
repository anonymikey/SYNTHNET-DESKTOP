'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');
const paystack = require('./_paystack');

module.exports = async function checkout(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true }) || !paystack.enabled() || !paystack.siteUrl()) return json(res, 503, { error: 'billing_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email || '')) return json(res, 401, { error: 'sign_in_required' });
  let body;
  try { body = await readJson(req, 4096); } catch { return json(res, 400, { error: 'invalid_request' }); }
  const interval = String(body.billingInterval || '');
  const plan = paystack.PLANS[interval];
  const idempotencyKey = String(body.idempotencyKey || '').toLowerCase();
  if (!plan || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(idempotencyKey)) return json(res, 400, { error: 'invalid_billing_request' });

  const reference = `synthnet_courtney_${crypto.randomBytes(18).toString('hex')}`;
  const reservation = await db.call('/rest/v1/rpc/reserve_operator_subscription_payment', {
    method: 'POST', service: true, body: {
      p_operator_user_id: user.id,
      p_idempotency_key: idempotencyKey,
      p_reference: reference,
      p_billing_interval: interval
    }
  });
  const reserved = reservation.data && (Array.isArray(reservation.data) ? reservation.data[0] : reservation.data);
  if (!reservation.ok || !reserved || reserved.operator_user_id && reserved.operator_user_id !== user.id) return json(res, 503, { error: 'could_not_start_checkout' });
  if (reserved.billing_interval !== interval || Number(reserved.amount_subunits) !== plan.amountSubunits) return json(res, 409, { error: 'checkout_key_already_used' });
  if (reserved.authorization_url) {
    const existingUrl = paystack.checkoutUrl(reserved.authorization_url);
    if (!existingUrl) return json(res, 503, { error: 'could_not_start_checkout' });
    return json(res, 200, { authorizationUrl: existingUrl, reference: reserved.paystack_reference, reused: true });
  }
  if (!['initialized', 'pending'].includes(reserved.status)) return json(res, 409, { error: 'checkout_not_available' });

  const initialized = await paystack.initialize({
    email: user.email,
    amountSubunits: plan.amountSubunits,
    reference: reserved.paystack_reference,
    callbackUrl: `${paystack.siteUrl()}/account`,
    metadata: { service_code: 'courtney_access', billing_interval: interval, operator_user_id: user.id }
  });
  const data = initialized.data?.data;
  const authorizationUrl = paystack.checkoutUrl(data?.authorization_url);
  if (!initialized.ok || !authorizationUrl || String(data?.reference || '') !== String(reserved.paystack_reference)) return json(res, 502, { error: 'checkout_initialization_failed' });

  const saved = await db.call(`/rest/v1/operator_payments?paystack_reference=eq.${encodeURIComponent(reserved.paystack_reference)}&operator_user_id=eq.${encodeURIComponent(user.id)}&status=neq.success`, {
    method: 'PATCH', service: true, prefer: 'return=minimal', body: { status: 'pending', authorization_url: authorizationUrl, updated_at: new Date().toISOString() }
  });
  if (!saved.ok) return json(res, 503, { error: 'checkout_not_saved' });
  return json(res, 200, { authorizationUrl, reference: reserved.paystack_reference, reused: false });
};
