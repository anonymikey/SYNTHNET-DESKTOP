'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../server/api/operator/_supabase');
const checkout = require('../server/api/operator/billing/courtney/checkout');
const status = require('../server/api/operator/billing/courtney/status');
const courtney = require('../server/api/operator/billing/_courtney-operator');

const root = path.join(__dirname, '..', '..');
const operatorId = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';
const merchantReference = 'SN1234567890';
const token = 'operator-session-token-long-enough';
const originalCall = db.call;
const originalVerifyUser = db.verifyUser;
const originalFetch = global.fetch;
const envNames = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'COURTNEY_OPERATOR_BILLING_ENABLED', 'COURTNEY_OPERATOR_BILLING_API_KEY', 'COURTNEY_OPERATOR_BILLING_API_SECRET', 'COURTNEY_OPERATOR_BILLING_ACCOUNT_ID'];
const oldEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
let payment, calls, providerCalls, providerMode, rateAllowed;
function responseRecorder() { return { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
function jsonResponse(data, statusCode = 200) { return { ok: statusCode >= 200 && statusCode < 300, status: statusCode, async json() { return data; } }; }
function reset() {
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-test';
  process.env.COURTNEY_OPERATOR_BILLING_ENABLED = 'true';
  process.env.COURTNEY_OPERATOR_BILLING_API_KEY = 'courtney-key-test';
  process.env.COURTNEY_OPERATOR_BILLING_API_SECRET = 'courtney-secret-test';
  process.env.COURTNEY_OPERATOR_BILLING_ACCOUNT_ID = '98765';
  payment = {
    operator_user_id: operatorId, idempotency_key: key, merchant_reference: merchantReference,
    merchant_payment_account_id: 98765, billing_interval: 'monthly', amount_subunits: 40000,
    status: 'ready', courtney_checkout_request_id: null, courtney_transaction_id: null,
    mpesa_receipt: null, updated_at: new Date().toISOString(), last_status_checked_at: null
  };
  calls = []; providerCalls = []; providerMode = 'success'; rateAllowed = true;
  db.verifyUser = async (accessToken) => accessToken === token ? { id: operatorId, email: 'owner@example.test' } : null;
  db.call = async (url, options = {}) => {
    const body = options.body || {};
    calls.push({ url: String(url), options, body });
    if (String(url).endsWith('/auth/v1/user')) return { ok: true, status: 200, data: { id: operatorId, email: 'owner@example.test' } };
    if (String(url).endsWith('/rpc/consume_operator_api_rate_limit')) return { ok: true, status: 200, data: [{ allowed: rateAllowed, retry_after_seconds: 5 }] };
    if (String(url).endsWith('/rpc/reserve_courtney_operator_subscription_payment')) {
      if (payment.status === 'ready' && body.p_idempotency_key === key) return { ok: true, status: 200, data: [payment] };
      return { ok: true, status: 200, data: [payment] };
    }
    if (String(url).endsWith('/rpc/claim_courtney_operator_subscription_initiation')) {
      if (payment.status !== 'ready') return { ok: true, status: 200, data: false };
      payment.status = 'initiating'; return { ok: true, status: 200, data: true };
    }
    if (String(url).endsWith('/rpc/record_courtney_operator_subscription_checkout')) {
      payment.status = 'pending'; payment.courtney_checkout_request_id = body.p_checkout_request_id; payment.courtney_transaction_id = body.p_transaction_id;
      return { ok: true, status: 200, data: true };
    }
    if (String(url).endsWith('/rpc/transition_courtney_operator_subscription_payment')) {
      payment.status = body.p_next_status; payment.updated_at = new Date().toISOString(); return { ok: true, status: 200, data: true };
    }
    if (String(url).endsWith('/rpc/claim_courtney_operator_subscription_status_check')) return { ok: true, status: 200, data: true };
    if (String(url).includes('/rest/v1/courtney_operator_billing_payments?')) return { ok: true, status: 200, data: [payment] };
    if (String(url).endsWith('/rpc/fulfill_courtney_operator_subscription')) { payment.status = 'success'; payment.mpesa_receipt = body.p_receipt; return { ok: true, status: 200, data: true }; }
    throw new Error(`unexpected database request ${url}`);
  };
  global.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    providerCalls.push({ url: String(url), options, body });
    if (String(url).endsWith('/v2/stkpush')) {
      if (providerMode === 'timeout') throw new Error('timeout after possible dispatch');
      if (providerMode === 'reject') return jsonResponse({ success: false, message: 'wallet balance unavailable' }, 402);
      const id = providerMode === 'snake_case' ? { checkout_request_id: 'ws_CO_checkout1', transaction_id: 'provider-tx-1' } : { checkoutRequestId: 'ws_CO_checkout1', transactionId: 'provider-tx-1' };
      return jsonResponse({ success: true, ...id });
    }
    if (String(url).endsWith('/v2/status')) {
      const checked = {
        success: true, status: providerMode === 'pending' ? 'pending' : 'completed',
        checkoutRequestId: 'ws_CO_checkout1', transactionId: 'provider-tx-1',
        amountKes: providerMode === 'amount_mismatch' ? 399 : 400,
        accountReference: merchantReference, mpesaReceipt: 'QJK7AL12PO'
      };
      if (providerMode === 'wrong_checkout') checked.checkoutRequestId = 'ws_CO_other';
      if (providerMode === 'wrong_transaction') checked.transactionId = 'provider-tx-other';
      if (providerMode === 'wrong_reference') checked.accountReference = 'SNWRONG12345';
      if (providerMode === 'bad_receipt') checked.mpesaReceipt = '!!!';
      return jsonResponse(checked);
    }
    throw new Error(`unexpected CourtneyTech request ${url}`);
  };
}
function req(body = {}) { return { method: 'POST', headers: { authorization: `Bearer ${token}` }, body }; }
function restore() {
  db.call = originalCall; db.verifyUser = originalVerifyUser; global.fetch = originalFetch;
  for (const name of envNames) { if (oldEnv[name] === undefined) delete process.env[name]; else process.env[name] = oldEnv[name]; }
}

test('CourtneyTech subscription checkout uses fixed KES prices and SYNTHNET account ID, never operator payout mapping', { concurrency: false }, async () => {
  reset();
  try {
    const res = responseRecorder();
    await checkout(req({ billingInterval: 'monthly', phone: '0712345678', idempotencyKey: key }), res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, { status: 'pending', idempotencyKey: key, billingInterval: 'monthly' });
    assert.equal(providerCalls.length, 1);
    assert.equal(providerCalls[0].url, 'https://courtneytech.xyz/api/v2/stkpush');
    assert.equal(providerCalls[0].options.headers['X-API-Key'], 'courtney-key-test');
    assert.equal(providerCalls[0].options.headers['X-API-Secret'], 'courtney-secret-test');
    assert.deepEqual(providerCalls[0].body, { payment_account_id: 98765, phone: '254712345678', amount: 400, reference: merchantReference, description: 'SYNTHNET fee' });
    const reserved = calls.find((call) => call.url.endsWith('/rpc/reserve_courtney_operator_subscription_payment'));
    assert.equal(reserved.body.p_merchant_payment_account_id, 98765);
    assert.equal(calls.some((call) => call.url.includes('operator_payout_account_mappings')), false);
    assert.equal(calls.at(-1).body.p_checkout_request_id, 'ws_CO_checkout1');
  } finally { restore(); }
});

test('CourtneyTech checkout accepts documented snake_case ID aliases and fixed annual amount', { concurrency: false }, async () => {
  reset(); payment.billing_interval = 'yearly'; payment.amount_subunits = 300000; process.env.COURTNEY_OPERATOR_BILLING_ACCOUNT_ID = '123'; providerMode = 'snake_case';
  try {
    const res = responseRecorder();
    await checkout(req({ billingInterval: 'yearly', phone: '+254 712 345 678', idempotencyKey: key }), res);
    assert.equal(res.statusCode, 201); assert.equal(providerCalls[0].body.amount, 3000);
    assert.equal(providerCalls[0].body.payment_account_id, 98765, 'a retry uses the payment row’s snapshotted SYNTHNET destination, not the new environment value');
    assert.equal(payment.courtney_checkout_request_id, 'ws_CO_checkout1'); assert.equal(payment.courtney_transaction_id, 'provider-tx-1');
  } finally { restore(); }
});

test('ambiguous STK timeout is retained as unknown and a repeated checkout never sends a second prompt', { concurrency: false }, async () => {
  reset(); providerMode = 'timeout';
  try {
    const first = responseRecorder(); await checkout(req({ billingInterval: 'monthly', phone: '0712345678', idempotencyKey: key }), first);
    assert.equal(first.statusCode, 202); assert.equal(first.body.status, 'unknown'); assert.equal(payment.status, 'unknown');
    providerMode = 'success';
    const retry = responseRecorder(); await checkout(req({ billingInterval: 'monthly', phone: '0712345678', idempotencyKey: key }), retry);
    assert.equal(retry.statusCode, 200); assert.equal(retry.body.status, 'unknown'); assert.equal(providerCalls.length, 1);
  } finally { restore(); }
});

test('definitive CourtneyTech rejection is terminal and does not activate access', { concurrency: false }, async () => {
  reset(); providerMode = 'reject';
  try {
    const res = responseRecorder(); await checkout(req({ billingInterval: 'monthly', phone: '0712345678', idempotencyKey: key }), res);
    assert.equal(res.statusCode, 502); assert.equal(res.body.status, 'failed'); assert.equal(payment.status, 'failed');
    assert.equal(calls.some((call) => call.url.endsWith('/rpc/fulfill_courtney_operator_subscription')), false);
  } finally { restore(); }
});

test('verified CourtneyTech status requires matching checkout, transaction, amount, merchant reference, and receipt before fulfillment', { concurrency: false }, async () => {
  reset(); payment.status = 'pending'; payment.courtney_checkout_request_id = 'ws_CO_checkout1'; payment.courtney_transaction_id = 'provider-tx-1'; providerMode = 'success';
  try {
    const res = responseRecorder(); await status(req({ idempotencyKey: key }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.status, 'success'); assert.equal(res.body.receipt, 'QJK7AL12PO');
    const fulfilled = calls.find((call) => call.url.endsWith('/rpc/fulfill_courtney_operator_subscription'));
    assert.equal(fulfilled.body.p_amount_subunits, 40000); assert.equal(fulfilled.body.p_currency, 'KES');
    assert.equal(fulfilled.body.p_checkout_request_id, 'ws_CO_checkout1'); assert.equal(fulfilled.body.p_transaction_id, 'provider-tx-1');
  } finally { restore(); }
});

test('provider identity, amount, reference, or receipt mismatch never activates subscription', { concurrency: false }, async () => {
  for (const mode of ['amount_mismatch', 'wrong_checkout', 'wrong_transaction', 'wrong_reference', 'bad_receipt']) {
    reset(); payment.status = 'pending'; payment.courtney_checkout_request_id = 'ws_CO_checkout1'; payment.courtney_transaction_id = 'provider-tx-1'; providerMode = mode;
    try {
      const res = responseRecorder(); await status(req({ idempotencyKey: key }), res);
      assert.equal(res.statusCode, 409); assert.equal(res.body.error, 'provider_result_not_verifiable');
      assert.equal(calls.some((call) => call.url.endsWith('/rpc/fulfill_courtney_operator_subscription')), false);
    } finally { restore(); }
  }
});

test('pending provider state stays pending and no status poll initializes a new STK', { concurrency: false }, async () => {
  reset(); payment.status = 'pending'; payment.courtney_checkout_request_id = 'ws_CO_checkout1'; payment.courtney_transaction_id = 'provider-tx-1'; providerMode = 'pending';
  try {
    const res = responseRecorder(); await status(req({ idempotencyKey: key }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.status, 'pending');
    assert.equal(providerCalls.length, 1); assert.equal(providerCalls[0].url.endsWith('/v2/status'), true);
  } finally { restore(); }
});

test('Courtney status rejects a cross-owner row and rate-limits before contacting the provider', { concurrency: false }, async () => {
  reset(); payment.status = 'pending'; payment.courtney_checkout_request_id = 'ws_CO_checkout1'; payment.courtney_transaction_id = 'provider-tx-1';
  try {
    payment.operator_user_id = '33333333-3333-4333-8333-333333333333';
    const owner = responseRecorder(); await status(req({ idempotencyKey: key }), owner);
    assert.equal(owner.statusCode, 404); assert.equal(providerCalls.length, 0);

    reset(); rateAllowed = false;
    const limited = responseRecorder(); await status(req({ idempotencyKey: key }), limited);
    assert.equal(limited.statusCode, 429); assert.equal(limited.headers['Retry-After'], '5'); assert.equal(providerCalls.length, 0);
  } finally { restore(); }
});

test('new Courtney checkout is off by default unless the explicit feature flag and server configuration are present', { concurrency: false }, async () => {
  reset(); process.env.COURTNEY_OPERATOR_BILLING_ENABLED = 'false'; let databaseCalls = 0; db.call = async () => { databaseCalls++; throw new Error('unexpected'); };
  try {
    const res = responseRecorder(); await checkout(req({ billingInterval: 'monthly', phone: '0712345678', idempotencyKey: key }), res);
    assert.equal(res.statusCode, 503); assert.equal(res.body.error, 'courtney_billing_unavailable'); assert.equal(databaseCalls, 0); assert.equal(providerCalls.length, 0);
  } finally { restore(); }
});

test('Courtney API secrets remain server-side and UI keeps Paystack selectable only when explicitly enabled', () => {
  const html = fs.readFileSync(path.join(root, 'website/src/account.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'website/src/account.js'), 'utf8');
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261216000100_courtney_operator_billing.sql'), 'utf8');
  const rateMigration = fs.readFileSync(path.join(root, 'supabase/migrations/20261216000200_operator_billing_rate_limit_scopes.sql'), 'utf8');
  assert.match(html, /id="billingProviderCourtney"/); assert.match(html, /id="billingProviderPaystack"[^>]*disabled/);
  assert.match(html, /id="paystackBillingHint"/); assert.match(html, /id="paystackBillingSummary"/);
  assert.doesNotMatch(html, /Unavailable until SYNTHNET enables live Paystack billing|Paystack remains unavailable until its live account is approved/);
  assert.match(script, /billingAvailabilityState === 'ready' && billingProviders\.paystack/);
  assert.match(script, /classList\.toggle\('is-unavailable', !paystackAvailable\)/);
  assert.match(script, /paystackHint\.textContent = 'Availability could not be checked\. Refresh to retry\.'/);
  assert.match(script, /billingAvailabilityState = 'error'/);
  assert.match(script, /\/api\/operator\/billing\/courtney\/checkout/); assert.match(script, /\/api\/operator\/billing\/courtney\/status/);
  assert.doesNotMatch(script, /COURTNEY_OPERATOR_BILLING_API_(?:KEY|SECRET)|payment_account_id\s*:/);
  assert.match(migration, /courtney_operator_billing_payments/); assert.match(migration, /courtney_access_billing/);
  assert.match(migration, /revoke all on public\.courtney_operator_billing_payments from anon, authenticated/);
  assert.match(rateMigration, /courtney_operator_billing_start/); assert.match(rateMigration, /courtney_operator_billing_status/);
});
