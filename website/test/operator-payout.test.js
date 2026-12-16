'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const payout = require('../server/api/operator/payout-account');
const adminPayout = require('../server/api/operator/admin/payout-accounts');
const security = require('../server/api/operator/_payout-security');

function responseRecorder() { return { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
function jsonResponse(data, status = 200) { return { ok: status >= 200 && status < 300, status, async json() { return data; } }; }
const previousEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'OPERATOR_PAYOUT_DATA_KEY', 'OPERATOR_ADMIN_EMAILS'].map((name) => [name, process.env[name]]));
const operatorId = '11111111-1111-4111-8111-111111111111';
const adminId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const token = 'operator-session-token-long-enough';
const encryptionKey = crypto.randomBytes(32).toString('base64');
function env() {
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'public-anon-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-test';
  process.env.OPERATOR_PAYOUT_DATA_KEY = encryptionKey;
  process.env.OPERATOR_ADMIN_EMAILS = 'owner@example.test';
}
function restore() { for (const [name, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }

test('displayed payout consent and submission use the server-supported notice version', () => {
  const html = fs.readFileSync(require.resolve('../src/account.html'), 'utf8');
  const client = fs.readFileSync(require.resolve('../src/account.js'), 'utf8');
  const version = payout._test.NOTICE_VERSION;
  assert.match(html, new RegExp(`data-notice-version="${version}"`));
  assert.match(html, /I authorize SYNTHNET to use these details to set up my payout destination with Courtney Tech/);
  assert.match(client, /noticeVersion: \$\('payoutForm'\)\.dataset\.noticeVersion/);
});


test('payout details are authenticated-encrypted and bound to operator plus request', { concurrency: false }, () => {
  env();
  try {
    const encrypted = security.encryptDetails(operatorId, requestId, { bankAccountNumber: '123456789' });
    assert.equal(JSON.stringify(encrypted).includes('123456789'), false);
    assert.deepEqual(security.decryptDetails(operatorId, requestId, encrypted), { bankAccountNumber: '123456789' });
    assert.throws(() => security.decryptDetails(operatorId, '44444444-4444-4444-8444-444444444444', encrypted));
    assert.throws(() => security.decryptDetails(operatorId, requestId, { ...encrypted, details_tag: Buffer.alloc(16).toString('base64') }));
  } finally { restore(); }
});

test('operator payout submission requires an active paid session and stores only ciphertext', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; const calls = [];
  global.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ url: String(url), options, body });
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: operatorId, email: 'operator@example.test' });
    if (String(url).endsWith('/rpc/create_operator_payout_account_request')) return jsonResponse([{ request_id: requestId, request_status: 'pending' }]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const res = responseRecorder();
    await payout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { accountType: 'till', businessName: 'Example Shop', tillNumber: '4930086', dataUseAcknowledged: true, noticeVersion: 'payout-setup-v1' } }, res);
    assert.equal(res.statusCode, 201); assert.equal(res.body.request.status, 'pending');
    const rpc = calls.find((call) => call.url.endsWith('/rpc/create_operator_payout_account_request'));
    assert.ok(rpc); assert.equal(rpc.body.p_operator_user_id, operatorId); assert.equal(rpc.body.p_account_type, 'till');
    assert.equal(rpc.body.p_notice_version, 'payout-setup-v1'); assert.equal(rpc.body.p_data_use_acknowledged, true);
    assert.equal(rpc.options.headers.Authorization, `Bearer ${token}`); assert.equal(rpc.options.headers.apikey, 'public-anon-test');
    assert.equal(rpc.body.p_details_ciphertext.includes('4930086'), false);
    assert.equal(rpc.body.tillNumber, undefined); assert.equal(rpc.body.businessName, undefined);
    assert.equal(JSON.stringify(res.body).includes('4930086'), false);
    const encrypted = { details_ciphertext: rpc.body.p_details_ciphertext, details_nonce: rpc.body.p_details_nonce, details_tag: rpc.body.p_details_tag };
    assert.equal(security.decryptDetails(operatorId, rpc.body.p_id, encrypted).tillNumber, '4930086');
  } finally { global.fetch = previousFetch; restore(); }
});

test('operator payout submission fails closed when encryption key is missing or details are malformed', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; let calls = 0;
  global.fetch = async (url) => { calls++; return String(url).endsWith('/auth/v1/user') ? jsonResponse({ id: operatorId, email: 'operator@example.test' }) : jsonResponse({}); };
  try {
    delete process.env.OPERATOR_PAYOUT_DATA_KEY;
    const noKey = responseRecorder(); await payout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { accountType: 'till', businessName: 'Example Shop', tillNumber: '4930086' } }, noKey);
    assert.equal(noKey.statusCode, 503); assert.equal(calls, 1);
    process.env.OPERATOR_PAYOUT_DATA_KEY = encryptionKey;
    const invalid = responseRecorder(); await payout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { accountType: 'till', businessName: 'Example Shop', tillNumber: 'bad', dataUseAcknowledged: true, noticeVersion: 'payout-setup-v1' } }, invalid);
    assert.equal(invalid.statusCode, 400); assert.equal(invalid.body.error, 'enter_valid_till_details'); assert.equal(calls, 2);
  } finally { global.fetch = previousFetch; restore(); }
});

test('payout detail collection requires explicit acknowledgment before touching the database', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; const calls = [];
  global.fetch = async (url) => { calls.push(String(url)); return jsonResponse({ id: operatorId, email: 'operator@example.test' }); };
  try {
    const res = responseRecorder();
    await payout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { accountType: 'till', businessName: 'Example Shop', tillNumber: '4930086' } }, res);
    assert.equal(res.statusCode, 400); assert.equal(res.body.error, 'data_use_acknowledgement_required'); assert.equal(calls.length, 1);
  } finally { global.fetch = previousFetch; restore(); }
});

test('payout detail collection rejects a stale or mismatched notice version', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; let calls = 0;
  global.fetch = async (url) => { calls++; return String(url).endsWith('/auth/v1/user') ? jsonResponse({ id: operatorId, email: 'operator@example.test' }) : jsonResponse({}); };
  try {
    const res = responseRecorder();
    await payout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { accountType: 'till', businessName: 'Example Shop', tillNumber: '4930086', dataUseAcknowledged: true, noticeVersion: 'old-copy' } }, res);
    assert.equal(res.statusCode, 400); assert.equal(res.body.error, 'notice_version_not_supported'); assert.equal(calls, 1);
  } finally { global.fetch = previousFetch; restore(); }
});

test('operator status returns only masked setup status and never the provider account ID or full details', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: operatorId, email: 'operator@example.test' });
    if (String(url).includes('/operator_payout_account_requests?')) return jsonResponse([{ id: requestId, account_type: 'bank_paybill', masked_identifier: '••••6789', status: 'pending', details_ciphertext: 'do-not-return' }]);
    if (String(url).includes('/operator_payout_account_mappings?')) return jsonResponse([{ account_type: 'till', masked_label: 'M-Pesa till ••••0086', payment_account_id: 83123 }]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const res = responseRecorder(); await payout({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.request.maskedIdentifier, '••••6789');
    assert.equal(res.body.mapping.maskedLabel, 'M-Pesa till ••••0086');
    assert.equal(JSON.stringify(res.body).includes('83123'), false); assert.equal(JSON.stringify(res.body).includes('do-not-return'), false);
    assert.ok(calls.every((call) => call.options.headers.Authorization === 'Bearer server-only-test' || call.options.headers.Authorization === `Bearer ${token}`));
  } finally { global.fetch = previousFetch; restore(); }
});

test('admin payout queue requires the configured allowlisted email and decrypts only pending requests', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; const calls = [];
  const encrypted = security.encryptDetails(operatorId, requestId, { operatorEmail: 'operator@example.test', accountType: 'bank_paybill', bankName: 'Example Bank', accountName: 'Example Operator', bankAccountNumber: '123456789' });
  global.fetch = async (url, options = {}) => {
    calls.push(String(url));
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: adminId, email: 'owner@example.test' });
    return jsonResponse([{ id: requestId, operator_user_id: operatorId, account_type: 'bank_paybill', masked_identifier: '••••6789', created_at: '2026-12-12T10:00:00Z', ...encrypted }]);
  };
  try {
    const res = responseRecorder(); await adminPayout({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.requests[0].operatorEmail, 'operator@example.test');
    assert.equal(res.body.requests[0].details.bankAccountNumber, '123456789');
    process.env.OPERATOR_ADMIN_EMAILS = 'someone-else@example.test';
    const denied = responseRecorder(); await adminPayout({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, denied);
    assert.equal(denied.statusCode, 403); assert.equal(denied.body.error, 'operator_admin_required');
  } finally { global.fetch = previousFetch; restore(); }
});

test('admin approval requires explicit Courtney confirmation and saves the ID only through the server RPC', { concurrency: false }, async () => {
  env(); const previousFetch = global.fetch; const calls = [];
  global.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ url: String(url), body, options });
    if (String(url).endsWith('/auth/v1/user')) return jsonResponse({ id: adminId, email: 'owner@example.test' });
    if (String(url).includes('/operator_payout_account_requests?')) return jsonResponse([{ account_type: 'till', masked_identifier: '••••0086' }]);
    if (String(url).endsWith('/rpc/review_operator_payout_account_request')) return jsonResponse([{ request_id: requestId, request_status: 'approved', mapping_id: '55555555-5555-4555-8555-555555555555' }]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const unconfirmed = responseRecorder(); await adminPayout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { requestId, action: 'approve', paymentAccountId: '83123', confirmCourtneySetup: false } }, unconfirmed);
    assert.equal(unconfirmed.statusCode, 400); assert.equal(calls.length, 1);
    const approved = responseRecorder(); await adminPayout({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { requestId, action: 'approve', paymentAccountId: '9223372036854775807', confirmCourtneySetup: true } }, approved);
    assert.equal(approved.statusCode, 200); assert.deepEqual(approved.body, { ok: true, status: 'approved' });
    const rpc = calls.at(-1); assert.equal(rpc.body.p_admin_user_id, adminId); assert.equal(rpc.body.p_payment_account_id, '9223372036854775807'); assert.equal(rpc.body.p_masked_label, 'M-Pesa till ••••0086');
    assert.equal(JSON.stringify(approved.body).includes('9223372036854775807'), false);
  } finally { global.fetch = previousFetch; restore(); }
});
