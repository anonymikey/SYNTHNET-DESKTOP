'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { json, method } = require('../_http');
const paystack = require('./_paystack');

async function rawBody(req, maxBytes = 65536) {
  if (Buffer.isBuffer(req.body)) return req.body.length <= maxBytes ? req.body : null;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.length <= maxBytes ? req.rawBody : null;
  if (typeof req.body === 'string') { const value = Buffer.from(req.body); return value.length <= maxBytes ? value : null; }
  let chunks = []; let size = 0;
  try {
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += bytes.length; if (size > maxBytes) return null; chunks.push(bytes);
    }
  } catch { return null; }
  return Buffer.concat(chunks, size);
}

module.exports = async function webhook(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true }) || !paystack.enabled()) return json(res, 503, { error: 'billing_service_not_configured' });
  const bytes = await rawBody(req);
  const signature = String(req.headers?.['x-paystack-signature'] || '').toLowerCase();
  if (!bytes || !/^[a-f0-9]{128}$/.test(signature)) return json(res, 400, { error: 'invalid_webhook' });
  const expected = crypto.createHmac('sha512', paystack.secret()).update(bytes).digest();
  const supplied = Buffer.from(signature, 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return json(res, 401, { error: 'invalid_signature' });
  let event;
  try { event = JSON.parse(bytes.toString('utf8')); } catch { return json(res, 400, { error: 'invalid_webhook' }); }
  if (event?.event !== 'charge.success') return json(res, 200, { received: true });
  const reference = String(event?.data?.reference || '');
  if (!/^synthnet_courtney_[a-f0-9]{36}$/.test(reference)) return json(res, 200, { received: true });

  const paymentResult = await db.call(`/rest/v1/operator_payments?paystack_reference=eq.${encodeURIComponent(reference)}&service_code=eq.courtney_access&select=paystack_reference,amount_subunits,currency,status&limit=1`, { service: true });
  if (!paymentResult.ok) return json(res, 503, { error: 'payment_lookup_failed' });
  const payment = paymentResult.data?.[0];
  if (!payment || payment.status === 'success') return json(res, 200, { received: true });

  const result = await paystack.verify(reference);
  const transaction = result.data?.data;
  if (!result.ok || !paystack.validVerifiedTransaction(transaction, payment)) return json(res, 503, { error: 'payment_verification_pending' });
  const fulfilled = await db.call('/rest/v1/rpc/fulfill_paystack_courtney_subscription', {
    method: 'POST', service: true, body: {
      p_reference: reference,
      p_amount_subunits: Number(transaction.amount),
      p_currency: String(transaction.currency).toUpperCase(),
      p_paid_status: String(transaction.status),
      p_paid_at: transaction.paid_at || transaction.transaction_date || new Date().toISOString()
    }
  });
  if (!fulfilled.ok || fulfilled.data !== true) return json(res, 503, { error: 'payment_fulfillment_pending' });
  return json(res, 200, { received: true });
};

module.exports.config = { api: { bodyParser: false } };
module.exports.rawBody = rawBody;
