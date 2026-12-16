'use strict';

const PLANS = Object.freeze({
  monthly: Object.freeze({ amountSubunits: 40000, label: 'KSh 400 per month' }),
  yearly: Object.freeze({ amountSubunits: 300000, label: 'KSh 3,000 per year' })
});

function secret() { return String(process.env.PAYSTACK_SECRET_KEY || '').trim(); }
function testMode() { return /^sk_test_[A-Za-z0-9]+$/.test(secret()); }
function enabled() {
  if (process.env.PAYSTACK_OPERATOR_BILLING_ENABLED !== 'true') return false;
  if (testMode()) return process.env.VERCEL_ENV !== 'production';
  return /^sk_live_[A-Za-z0-9]+$/.test(secret()) &&
    process.env.VERCEL_ENV === 'production' &&
    process.env.PAYSTACK_LIVE_BILLING_ENABLED === 'true';
}
function siteUrl() {
  try {
    const url = new URL(String(process.env.SITE_URL || ''));
    return url.protocol === 'https:' ? url.origin : '';
  } catch { return ''; }
}
function checkoutUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && url.hostname === 'checkout.paystack.com' ? url.toString() : '';
  } catch { return ''; }
}
async function paystack(path, options = {}) {
  const key = secret();
  if (!key) return { ok: false, status: 503, data: null };
  let response;
  try {
    response = await fetch(`https://api.paystack.co${path}`, {
      method: options.method || 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(12000)
    });
  } catch { return { ok: false, status: 502, data: null }; }
  let data = null;
  try { data = await response.json(); } catch {}
  return { ok: response.ok && data?.status === true, status: response.status, data };
}
async function initialize({ email, amountSubunits, reference, callbackUrl, metadata }) {
  return paystack('/transaction/initialize', { method: 'POST', body: { email, amount: amountSubunits, currency: 'KES', reference, callback_url: callbackUrl, metadata } });
}
async function verify(reference) {
  return paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
}
function validVerifiedTransaction(data, payment) {
  return !!data && data.status === 'success' &&
    String(data.reference || '') === String(payment.paystack_reference || payment.reference || '') &&
    Number.isSafeInteger(Number(data.amount)) && Number(data.amount) === Number(payment.amount_subunits) &&
    String(data.currency || '').toUpperCase() === 'KES';
}

module.exports = { PLANS, secret, testMode, enabled, siteUrl, checkoutUrl, initialize, verify, validVerifiedTransaction };
