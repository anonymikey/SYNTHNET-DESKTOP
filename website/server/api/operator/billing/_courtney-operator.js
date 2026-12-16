'use strict';

const PLANS = Object.freeze({
  monthly: Object.freeze({ amountKes: 400, amountSubunits: 40000 }),
  yearly: Object.freeze({ amountKes: 3000, amountSubunits: 300000 })
});
const BASE_URL = 'https://courtneytech.xyz/api';

function accountId() {
  const raw = String(process.env.COURTNEY_OPERATOR_BILLING_ACCOUNT_ID || '').trim();
  if (!/^\d{1,12}$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
function credentialsReady() {
  return !!String(process.env.COURTNEY_OPERATOR_BILLING_API_KEY || '').trim() &&
    !!String(process.env.COURTNEY_OPERATOR_BILLING_API_SECRET || '').trim();
}
function enabled() {
  return process.env.COURTNEY_OPERATOR_BILLING_ENABLED === 'true' && credentialsReady() && accountId() > 0;
}
function normalizePhone(value) {
  const raw = String(value || '').trim().replace(/[\s()+-]/g, '');
  if (/^0[17]\d{8}$/.test(raw)) return `254${raw.slice(1)}`;
  if (/^254[17]\d{8}$/.test(raw)) return raw;
  if (/^[17]\d{8}$/.test(raw)) return `254${raw}`;
  return '';
}
function checkoutId(data) {
  const value = data?.checkoutRequestId ?? data?.checkout_request_id;
  return typeof value === 'string' && /^[A-Za-z0-9_-]{5,160}$/.test(value) ? value : '';
}
function transactionId(data) {
  const value = data?.transactionId ?? data?.transaction_id;
  return typeof value === 'string' && value.length >= 1 && value.length <= 160 && /^[A-Za-z0-9._:-]+$/.test(value) ? value : '';
}
function base36Reference() {
  return `SN${require('node:crypto').randomBytes(5).toString('hex').toUpperCase()}`;
}
async function request(route, { method = 'GET', body, allowDisabled = false } = {}) {
  if (!credentialsReady() || (!allowDisabled && !enabled())) return { ok: false, status: 503, data: null, transportError: false };
  let response;
  try {
    response = await fetch(`${BASE_URL}${route}`, {
      method,
      headers: {
        'X-API-Key': String(process.env.COURTNEY_OPERATOR_BILLING_API_KEY).trim(),
        'X-API-Secret': String(process.env.COURTNEY_OPERATOR_BILLING_API_SECRET).trim(),
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
      redirect: 'error'
    });
  } catch {
    return { ok: false, status: 0, data: null, transportError: true };
  }
  let data = null;
  try { data = await response.json(); } catch {}
  return { ok: response.ok, status: response.status, data, transportError: false };
}
function confirmedPayment(data, payment) {
  if (!data || data.success !== true || String(data.status || '').toLowerCase() !== 'completed') return false;
  const checkout = data.checkoutRequestId ?? data.checkout_request_id;
  const providerTransaction = data.transactionId ?? data.transaction_id;
  const amount = Number(data.amountKes ?? data.amount_kes);
  const receipt = String(data.mpesaReceipt ?? data.mpesa_receipt ?? '').trim();
  const reference = String(data.accountReference ?? data.account_reference ?? '');
  return String(checkout || '') === String(payment.courtney_checkout_request_id || '') &&
    String(providerTransaction || '') === String(payment.courtney_transaction_id || '') &&
    reference === String(payment.merchant_reference || '') &&
    Number.isSafeInteger(amount) && amount * 100 === Number(payment.amount_subunits) &&
    /^[A-Za-z0-9]{6,24}$/.test(receipt);
}
function cleanProviderStatus(data) {
  const status = String(data?.status || '').toLowerCase();
  return ['pending', 'completed', 'cancelled', 'failed'].includes(status) ? status : '';
}
function dbRow(response) { return Array.isArray(response?.data) ? response.data[0] : response?.data; }
function openStatus(status) { return ['ready', 'initiating', 'pending', 'unknown'].includes(status); }

module.exports = {
  PLANS, accountId, credentialsReady, enabled, normalizePhone, checkoutId, transactionId,
  base36Reference, request, confirmedPayment, cleanProviderStatus, dbRow, openStatus
};
