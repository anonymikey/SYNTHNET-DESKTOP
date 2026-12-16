'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../server/api/operator/_supabase');
const flow = require('../server/api/operator/courtney/_transactions');

const token = 'T'.repeat(43);
const installationId = '22222222-2222-4222-8222-222222222222';
const operatorId = '11111111-1111-4111-8111-111111111111';
const mappingId = '44444444-4444-4444-8444-444444444444';
const transactionId = '33333333-3333-4333-8333-333333333333';
const idempotencyKey = '55555555-5555-4555-8555-555555555555';
const originalCall = db.call;
const originalFetch = global.fetch;
const oldEnv = { enabled: process.env.MANAGED_COURTNEY_ENABLED, key: process.env.COURTNEYTECH_API_KEY, secret: process.env.COURTNEYTECH_API_SECRET, base: process.env.COURTNEYTECH_BASE_URL, url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY, service: process.env.SUPABASE_SERVICE_ROLE_KEY };
let record, created, initCalls, providerMode, pollClaim;
function reset() {
  process.env.MANAGED_COURTNEY_ENABLED = 'true'; process.env.COURTNEYTECH_API_KEY = 'mock-key'; process.env.COURTNEYTECH_API_SECRET = 'mock-secret'; process.env.COURTNEYTECH_BASE_URL = 'https://courtney-mock.test/api';
  process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'test-anon'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service';
  created = false; initCalls = 0; providerMode = 'pending'; pollClaim = true;
  record = { id: transactionId, operator_user_id: operatorId, installation_id: installationId, payout_mapping_id: mappingId, payment_account_id: 42,
    package_id: 'evening', package_minutes: 300, package_amount_kes: 25, customer_phone: '254712345678', provider_reference: 'SN1234567890',
    checkout_request_id: null, provider_transaction_id: null, status: 'reserved', provider_status: null, provider_amount_kes: null,
    provider_receipt: null, local_voucher_code: null, created_at: new Date().toISOString() };
  db.call = async (path, options = {}) => {
    if (path.startsWith('/rest/v1/operator_installations?')) return { ok: true, data: [{ id: installationId, operator_user_id: operatorId }] };
    if (path.startsWith('/rest/v1/operator_subscriptions?')) return { ok: true, data: [{ id: 'subscription' }] };
    if (path.startsWith('/rest/v1/operator_payout_account_mappings?')) return { ok: true, data: [{ id: mappingId, payment_account_id: 42 }] };
    if (path.startsWith('/rest/v1/managed_courtney_transactions?')) return { ok: true, data: [record] };
    if (path.endsWith('/rpc/reserve_managed_courtney_transaction')) {
      if (created) return { ok: true, data: [{ transaction_id: transactionId, transaction_status: record.status, is_new: false }] };
      created = true; Object.assign(record, { id: options.body.p_id, idempotency_key: options.body.p_idempotency_key, status: 'reserved',
        package_id: options.body.p_package_id, package_minutes: options.body.p_package_minutes, package_amount_kes: options.body.p_package_amount_kes,
        customer_phone: options.body.p_customer_phone, provider_reference: options.body.p_provider_reference });
      return { ok: true, data: [{ transaction_id: record.id, transaction_status: 'reserved', is_new: true }] };
    }
    if (path.endsWith('/rpc/claim_managed_courtney_initiation')) { if (record.status !== 'reserved') return { ok: true, data: false }; record.status = 'initiating'; return { ok: true, data: true }; }
    if (path.endsWith('/rpc/claim_managed_courtney_status_poll')) return { ok: true, data: pollClaim };
    if (path.endsWith('/rpc/transition_managed_courtney_transaction')) {
      const b = options.body; record.status = b.p_next_status; record.provider_status = b.p_provider_status || record.provider_status;
      if (b.p_checkout_request_id) record.checkout_request_id = b.p_checkout_request_id;
      if (b.p_provider_amount_kes != null) record.provider_amount_kes = b.p_provider_amount_kes;
      if (b.p_provider_receipt) record.provider_receipt = b.p_provider_receipt;
      if (b.p_provider_transaction_id) record.provider_transaction_id = b.p_provider_transaction_id;
      if (b.p_local_voucher_code) record.local_voucher_code = b.p_local_voucher_code;
      return { ok: true, data: true };
    }
    throw new Error(`unexpected db path: ${path}`);
  };
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body || '{}');
    if (url.endsWith('/v2/stkpush')) {
      initCalls++;
      assert.equal(body.payment_account_id, 42, 'the API resolves destination server-side');
      assert.equal(body.phone, '254712345678');
      if (providerMode === 'throw-init') throw new Error('network timeout after possible dispatch');
      return { ok: true, status: 200, async json() { return { success: true, checkoutRequestId: 'checkout-1' }; } };
    }
    if (url.endsWith('/v2/status')) return { ok: true, status: 200, async json() {
      return { success: true, status: 'completed', amountKes: providerMode === 'amount-mismatch' ? 99 : 25, transactionId: 'provider-tx', mpesaReceipt: 'QW123' };
    } };
    throw new Error(`unexpected provider request ${url}`);
  };
}
function req() { return { headers: { authorization: `Bearer ${token}` } }; }
function input(overrides = {}) { return { idempotencyKey, packageId: 'evening', minutes: 300, amountKes: 25, phone: '0712345678', ...overrides }; }
function restore() {
  db.call = originalCall; global.fetch = originalFetch;
  for (const [name, value] of Object.entries({ MANAGED_COURTNEY_ENABLED: oldEnv.enabled, COURTNEYTECH_API_KEY: oldEnv.key, COURTNEYTECH_API_SECRET: oldEnv.secret, COURTNEYTECH_BASE_URL: oldEnv.base, SUPABASE_URL: oldEnv.url, SUPABASE_ANON_KEY: oldEnv.anon, SUPABASE_SERVICE_ROLE_KEY: oldEnv.service })) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

test('managed STK initiation uses the server payout mapping and duplicate idempotency key never prompts twice', { concurrency: false }, async () => {
  reset();
  try {
    const first = await flow.start(req(), input({ paymentAccountId: 999 }));
    assert.equal(first.status, 201); assert.equal(first.body.status, 'pending'); assert.equal(first.body.checkoutRequestId, 'checkout-1'); assert.equal(initCalls, 1);
    const duplicate = await flow.start(req(), input({ paymentAccountId: 999 }));
    assert.equal(duplicate.status, 200); assert.equal(duplicate.body.reused, true); assert.equal(duplicate.body.status, 'pending'); assert.equal(initCalls, 1);
  } finally { restore(); }
});

test('ambiguous STK timeout is durable and recovery never retries initialization blindly', { concurrency: false }, async () => {
  reset(); providerMode = 'throw-init';
  try {
    const first = await flow.start(req(), input());
    assert.equal(first.status, 202); assert.equal(first.body.status, 'unknown'); assert.equal(first.body.recoveryRequired, true); assert.equal(initCalls, 1);
    const retry = await flow.start(req(), input());
    assert.equal(retry.status, 200); assert.equal(retry.body.status, 'unknown'); assert.equal(retry.body.recoveryRequired, true); assert.equal(initCalls, 1);
    const status = await flow.status(req(), { transactionId });
    assert.equal(status.status, 200); assert.equal(status.body.status, 'unknown'); assert.equal(status.body.recoveryRequired, true);
  } finally { restore(); }
});

test('status fulfillment requires server-confirmed amount and fulfillment acknowledgment is idempotent', { concurrency: false }, async () => {
  reset();
  try {
    await flow.start(req(), input());
    const status = await flow.status(req(), { transactionId });
    assert.equal(status.body.status, 'paid'); assert.equal(status.body.receipt, 'QW123');
    const ack = await flow.acknowledgeFulfillment(req(), { transactionId, voucherCode: 'SYN-ABC-123' });
    const duplicate = await flow.acknowledgeFulfillment(req(), { transactionId, voucherCode: 'SYN-ABC-123' });
    assert.deepEqual(ack, { status: 200, body: { ok: true, alreadyFulfilled: false } });
    assert.deepEqual(duplicate, { status: 200, body: { ok: true, alreadyFulfilled: true } });
  } finally { restore(); }
});

test('provider amount mismatch does not mark paid or permit voucher acknowledgment', { concurrency: false }, async () => {
  reset(); providerMode = 'amount-mismatch';
  try {
    await flow.start(req(), input());
    const status = await flow.status(req(), { transactionId });
    assert.equal(status.status, 409); assert.equal(status.body.error, 'provider_result_not_verifiable'); assert.equal(record.status, 'pending');
    const ack = await flow.acknowledgeFulfillment(req(), { transactionId, voucherCode: 'SYN-ABC-123' });
    assert.equal(ack.status, 409); assert.equal(ack.body.error, 'payment_not_verified');
  } finally { restore(); }
});

test('managed Courtney remains disabled by default even when caller submits a transaction', { concurrency: false }, async () => {
  reset(); process.env.MANAGED_COURTNEY_ENABLED = 'false';
  try { const result = await flow.start(req(), input()); assert.equal(result.status, 503); assert.equal(result.body.error, 'managed_courtney_disabled'); assert.equal(initCalls, 0); }
  finally { restore(); }
});
