'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const checkout = require('../server/api/operator/billing/checkout');
const verify = require('../server/api/operator/billing/verify');
const webhook = require('../server/api/operator/billing/webhook');
const paystack = require('../server/api/operator/billing/_paystack');

function responseRecorder() { return { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
const oldEnv = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY, PAYSTACK_SECRET_KEY: process.env.PAYSTACK_SECRET_KEY, PAYSTACK_OPERATOR_BILLING_ENABLED: process.env.PAYSTACK_OPERATOR_BILLING_ENABLED, PAYSTACK_LIVE_BILLING_ENABLED: process.env.PAYSTACK_LIVE_BILLING_ENABLED, VERCEL_ENV: process.env.VERCEL_ENV, SITE_URL: process.env.SITE_URL };
const uid = '11111111-1111-4111-8111-111111111111';
const token = 'operator-session-token-long-enough';
function env() { process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'public-anon-test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-test'; process.env.PAYSTACK_SECRET_KEY = 'sk_test_mockonly'; process.env.PAYSTACK_OPERATOR_BILLING_ENABLED = 'true'; delete process.env.PAYSTACK_LIVE_BILLING_ENABLED; delete process.env.VERCEL_ENV; process.env.SITE_URL = 'https://synthnet.example'; }
function restore() { for (const [key, value] of Object.entries(oldEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
function jsonResponse(data, status = 200) { return { ok: status >= 200 && status < 300, status, async json() { return data; } }; }

test('Paystack is default-off, production test keys are rejected, and production live billing needs both explicit gates', { concurrency: false }, () => {
  env();
  try {
    delete process.env.PAYSTACK_OPERATOR_BILLING_ENABLED;
    assert.equal(paystack.enabled(), false);
    process.env.PAYSTACK_OPERATOR_BILLING_ENABLED = 'true';
    process.env.VERCEL_ENV = 'production';
    assert.equal(paystack.enabled(), false, 'a test key must not be accepted in production');
    process.env.PAYSTACK_SECRET_KEY = 'sk_live_examplekey';
    assert.equal(paystack.enabled(), false, 'live key alone is not sufficient');
    process.env.PAYSTACK_LIVE_BILLING_ENABLED = 'true';
    assert.equal(paystack.enabled(), true, 'production live billing requires both flags and a live key');
    process.env.PAYSTACK_OPERATOR_BILLING_ENABLED = 'false';
    assert.equal(paystack.enabled(), false, 'the operator billing flag remains an independent off switch');
  } finally { restore(); }
});

test('Paystack return keeps its reference for retry until server verification succeeds', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/account.js'), 'utf8');
  const start = source.indexOf('async function completePaystackCallback(session) {');
  const end = source.indexOf('\n  document.querySelectorAll', start);
  assert.ok(start >= 0 && end > start, 'Paystack callback handler should remain identifiable');
  const handler = source.slice(start, end);
  const verify = handler.indexOf("await request('/api/operator/billing/verify'");
  const pending = handler.indexOf("if (result.status !== 'success')");
  const pendingReturn = handler.indexOf('return;', pending);
  const clear = handler.indexOf("history.replaceState({}, document.title, '/account')");
  assert.ok(verify >= 0 && pending > verify && pendingReturn > pending && pendingReturn < clear && clear > pendingReturn,
    'the URL reference must be cleared only after server-confirmed success');
  assert.match(handler, /catch \(error\) \{[\s\S]*?refresh shortly to try again/,
    'verification errors should tell the operator they can retry');
});

 test('checkout uses server-fixed KES prices, reserves an operator-owned payment, and only returns an allowlisted Paystack URL', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = []; const idempotencyKey = '22222222-2222-4222-8222-222222222222';
  global.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ url: String(url), options, body });
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: uid, email: 'owner@example.test' });
    if (String(url).endsWith('/rest/v1/rpc/reserve_operator_subscription_payment')) return jsonResponse([{ operator_user_id: uid, paystack_reference: `synthnet_courtney_${'a'.repeat(36)}`, amount_subunits: 40000, currency: 'KES', billing_interval: 'monthly', status: 'initialized', authorization_url: null }]);
    if (String(url).endsWith('/transaction/initialize')) return jsonResponse({ status: true, data: { authorization_url: 'https://checkout.paystack.com/mock-ref', reference: body.reference } });
    if (String(url).includes('/rest/v1/operator_payments?')) return jsonResponse(null, 204);
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    const res = responseRecorder();
    await checkout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { billingInterval: 'monthly', idempotencyKey } }, res);
    assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { authorizationUrl: 'https://checkout.paystack.com/mock-ref', reference: `synthnet_courtney_${'a'.repeat(36)}`, reused: false });
    const init = calls.find((x) => x.url.endsWith('/transaction/initialize'));
    assert.equal(init.body.amount, 40000); assert.equal(init.body.currency, 'KES'); assert.equal(init.body.email, 'owner@example.test'); assert.equal(init.body.metadata.operator_user_id, uid);
    assert.equal(calls.find((x) => x.url.endsWith('/rest/v1/rpc/reserve_operator_subscription_payment')).body.p_idempotency_key, idempotencyKey);
    assert.equal(calls.at(-1).options.method, 'PATCH'); assert.equal(calls.at(-1).body.authorization_url, 'https://checkout.paystack.com/mock-ref');
  } finally { global.fetch = original; restore(); }
});

test('checkout rejects unrecognized plans before reserving or contacting Paystack', { concurrency: false }, async () => {
  env(); const original = global.fetch; let calls = 0; global.fetch = async (url) => { calls++; return String(url).endsWith('/auth/v1/user') ? jsonResponse({ id: uid, email: 'owner@example.test' }) : jsonResponse({}); };
  try { const res = responseRecorder(); await checkout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { billingInterval: 'monthly_custom', idempotencyKey: '22222222-2222-4222-8222-222222222222', amount: 1 } }, res); assert.equal(res.statusCode, 400); assert.equal(calls, 1); }
  finally { global.fetch = original; restore(); }
});

test('billing routes refuse live Paystack keys before making any provider or database request', { concurrency: false }, async () => {
  env(); const original = global.fetch; let calls = 0; process.env.PAYSTACK_SECRET_KEY = 'sk_live_never-use-this'; global.fetch = async () => { calls++; throw new Error('unexpected request'); };
  try { const res = responseRecorder(); await checkout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { billingInterval: 'monthly', idempotencyKey: '22222222-2222-4222-8222-222222222222' } }, res); assert.equal(res.statusCode, 503); assert.deepEqual(res.body, { error: 'billing_service_not_configured' }); assert.equal(calls, 0); }
  finally { global.fetch = original; restore(); }
});

test('verification and webhook routes also refuse live keys before accessing Supabase or Paystack', { concurrency: false }, async () => {
  env(); const original = global.fetch; let calls = 0; process.env.PAYSTACK_SECRET_KEY = 'sk_live_never-use-this'; global.fetch = async () => { calls++; throw new Error('unexpected request'); };
  try {
    const checked = responseRecorder(); await verify({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { reference: `synthnet_courtney_${'d'.repeat(36)}` } }, checked);
    const hooked = responseRecorder(); await webhook({ method: 'POST', headers: {}, body: Buffer.from('{}') }, hooked);
    assert.equal(checked.statusCode, 503); assert.equal(hooked.statusCode, 503); assert.equal(calls, 0);
    assert.deepEqual(webhook.config, { api: { bodyParser: false } });
  } finally { global.fetch = original; restore(); }
});

test('browser return verifies exact reference, amount, currency and status before atomic fulfillment', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = []; const reference = `synthnet_courtney_${'b'.repeat(36)}`;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options, body: options.body && JSON.parse(options.body) });
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: uid, email: 'owner@example.test' });
    if (String(url).includes('/rest/v1/operator_payments?')) return jsonResponse([{ paystack_reference: reference, amount_subunits: 300000, currency: 'KES', billing_interval: 'yearly', status: 'pending' }]);
    if (String(url).includes('/transaction/verify/')) return jsonResponse({ status: true, data: { status: 'success', reference, amount: 300000, currency: 'KES', paid_at: '2026-12-12T10:00:00Z' } });
    if (String(url).endsWith('/rest/v1/rpc/fulfill_paystack_courtney_subscription')) return jsonResponse(true);
    throw new Error(`unexpected fetch ${url}`);
  };
  try { const res = responseRecorder(); await verify({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { reference } }, res); assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { status: 'success', billingInterval: 'yearly' }); const rpc = calls.at(-1); assert.match(rpc.url, /fulfill_paystack_courtney_subscription/); assert.equal(rpc.body.p_amount_subunits, 300000); assert.equal(rpc.body.p_currency, 'KES'); }
  finally { global.fetch = original; restore(); }
});

test('Paystack webhook rejects an invalid signature and fulfills only after valid raw-body signature and transaction verification', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = []; const reference = `synthnet_courtney_${'c'.repeat(36)}`;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options, body: options.body && JSON.parse(options.body) });
    if (String(url).includes('/rest/v1/operator_payments?')) return jsonResponse([{ paystack_reference: reference, amount_subunits: 40000, currency: 'KES', status: 'pending' }]);
    if (String(url).includes('/transaction/verify/')) return jsonResponse({ status: true, data: { status: 'success', reference, amount: 40000, currency: 'KES' } });
    if (String(url).endsWith('/rest/v1/rpc/fulfill_paystack_courtney_subscription')) return jsonResponse(true);
    throw new Error(`unexpected fetch ${url}`);
  };
  const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference } }));
  const signature = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex');
  try {
    const bad = responseRecorder(); await webhook({ method: 'POST', headers: { 'x-paystack-signature': '0'.repeat(128) }, body: raw }, bad); assert.equal(bad.statusCode, 401); assert.equal(calls.length, 0);
    const good = responseRecorder(); await webhook({ method: 'POST', headers: { 'x-paystack-signature': signature }, body: raw }, good); assert.equal(good.statusCode, 200); assert.deepEqual(good.body, { received: true }); assert.equal(calls.length, 3); assert.equal(calls[2].body.p_reference, reference);
  } finally { global.fetch = original; restore(); }
});
