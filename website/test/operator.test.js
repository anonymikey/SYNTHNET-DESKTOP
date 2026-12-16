'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const start = require('../server/api/operator/device-link/start');
const approve = require('../server/api/operator/device-link/approve');
const poll = require('../server/api/operator/device-link/poll');

function responseRecorder() {
  return { headers: {}, statusCode: 200, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
const prevEnv = { url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY, service: process.env.SUPABASE_SERVICE_ROLE_KEY, site: process.env.SITE_URL };
function setTestEnv() { process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'test-anon'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role'; process.env.SITE_URL = 'https://synthnet.example'; }
function restoreEnv() { for (const [key, value] of Object.entries({ SUPABASE_URL: prevEnv.url, SUPABASE_ANON_KEY: prevEnv.anon, SUPABASE_SERVICE_ROLE_KEY: prevEnv.service, SITE_URL: prevEnv.site })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
const verifier = 'a'.repeat(64);


test('device-link start stores only hashes and returns a short-lived code', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); let saved;
  global.fetch = async (url, options) => { saved = { url, options, body: JSON.parse(options.body) }; return { ok: true, status: 200, async json() { return url.includes('create_operator_device_link_request') ? [{ request_id: saved.body.p_id }] : [{ allowed: true, retry_after_seconds: 60 }]; } }; };
  try {
    const res = responseRecorder(); await start({ method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.10' }, body: { verifier, displayName: 'Operator PC' } }, res);
    assert.equal(res.statusCode, 201); assert.equal(res.body.status, undefined);
    assert.match(res.body.pairingCode, /^[A-HJ-NP-Z2-9]{12}$/); assert.equal(res.body.approvalUrl, 'https://synthnet.example/account');
    assert.equal(saved.url, 'https://test-project.supabase.co/rest/v1/rpc/create_operator_device_link_request');
    assert.equal(saved.body.p_verifier_hash, require('node:crypto').createHash('sha256').update(verifier).digest('hex'));
    assert.equal(JSON.stringify(saved.body).includes(verifier), false); assert.equal(JSON.stringify(saved.body).includes(res.body.pairingCode), false);
    assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
    assert.ok(Date.parse(res.body.expiresAt) > Date.now());
  } finally { global.fetch = previousFetch; restoreEnv(); }
});

test('device-link start rejects malformed proof before making a network request', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); let calls = 0; global.fetch = async () => { calls++; throw new Error('must not call'); };
  try { const res = responseRecorder(); await start({ method: 'POST', headers: {}, body: { verifier: 'not-a-verifier', displayName: 'PC' } }, res); assert.equal(res.statusCode, 400); assert.equal(calls, 0); }
  finally { global.fetch = previousFetch; restoreEnv(); }
});

test('device-link start rate limits before creating a request and requires a trusted client IP', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); const calls = [];
  global.fetch = async (url, options) => {
    calls.push(url);
    return { ok: true, status: 200, async json() { return [{ allowed: false, retry_after_seconds: 45 }]; } };
  };
  try {
    const throttled = responseRecorder(); await start({ method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.10' }, body: { verifier, displayName: 'PC' } }, throttled);
    assert.equal(throttled.statusCode, 429); assert.equal(throttled.headers['Retry-After'], '45'); assert.equal(calls.some((url) => url.includes('create_operator_device_link_request')), false);
    calls.length = 0;
    const noIp = responseRecorder(); await start({ method: 'POST', headers: {}, body: { verifier, displayName: 'PC' } }, noIp);
    assert.equal(noIp.statusCode, 503); assert.equal(calls.length, 0);
  } finally { global.fetch = previousFetch; restoreEnv(); }
});

test('device-link approval requires a verified Supabase user and stores the user id', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith('/auth/v1/user')) return { ok: true, status: 200, async json() { return { id: 'operator-user-1', email: 'operator@example.test' }; } };
    if (url.includes('consume_operator_api_rate_limit')) return { ok: true, status: 200, async json() { return [{ allowed: true, retry_after_seconds: 60 }]; } };
    return { ok: true, status: 200, async json() { return [{ display_name: 'Operator PC' }]; } };
  };
  try {
    const res = responseRecorder(); await approve({ method: 'POST', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx', 'x-vercel-forwarded-for': '203.0.113.10' }, body: { pairingCode: 'ABCDEFGHJKLM' } }, res);
    assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { ok: true, displayName: 'Operator PC' });
    const update = calls.at(-1); assert.equal(calls.length, 4); assert.match(update.url, /status=eq\.pending/); assert.equal(update.body.approved_operator_user_id, 'operator-user-1');
    assert.equal(update.options.headers.Authorization, 'Bearer test-service-role');
  } finally { global.fetch = previousFetch; restoreEnv(); }
});

test('device-link approval rejects an invalid or expired code without revealing account data', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); global.fetch = async (url) => url.endsWith('/auth/v1/user') ? { ok: true, status: 200, async json() { return { id: 'operator-user-1' }; } } : { ok: true, status: 200, async json() { return url.includes('consume_operator_api_rate_limit') ? [{ allowed: true, retry_after_seconds: 60 }] : []; } };
  try { const res = responseRecorder(); await approve({ method: 'POST', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx', 'x-vercel-forwarded-for': '203.0.113.10' }, body: { pairingCode: 'ZZZZZZZZZZZZ' } }, res); assert.equal(res.statusCode, 404); assert.deepEqual(res.body, { error: 'invalid_or_expired_code' }); }
  finally { global.fetch = previousFetch; restoreEnv(); }
});

test('desktop exchange issues credential once and submits only its hash to atomic RPC', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.includes('consume_operator_api_rate_limit')) return { ok: true, status: 200, async json() { return [{ allowed: true, retry_after_seconds: 60 }]; } };
    if (url.includes('/rest/v1/desktop_link_requests?')) return { ok: true, status: 200, async json() { return [{ id: '11111111-1111-4111-8111-111111111111', status: 'approved', verifier_sha256: require('node:crypto').createHash('sha256').update(verifier).digest('hex'), expires_at: new Date(Date.now() + 60000).toISOString() }]; } };
    return { ok: true, status: 200, async json() { return [{ installation_id: '22222222-2222-4222-8222-222222222222', operator_user_id: 'operator-user-1', display_name: 'Operator PC' }]; } };
  };
  try {
    const res = responseRecorder(); await poll({ method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.10' }, body: { requestId: '11111111-1111-4111-8111-111111111111', verifier } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.status, 'linked'); assert.match(res.body.desktopCredential, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(res.body.installationId, '22222222-2222-4222-8222-222222222222');
    const completion = calls.at(-1); assert.equal(completion.url, 'https://test-project.supabase.co/rest/v1/rpc/complete_desktop_link');
    assert.equal(completion.body.p_credential_sha256, require('node:crypto').createHash('sha256').update(res.body.desktopCredential).digest('hex'));
    assert.equal(JSON.stringify(completion.body).includes(res.body.desktopCredential), false);
  } finally { global.fetch = previousFetch; restoreEnv(); }
});

test('device-link endpoints reject methods and require Supabase bearer identity for approval', { concurrency: false }, async () => {
  const previousFetch = global.fetch; setTestEnv(); let calls = 0; global.fetch = async () => { calls++; throw new Error('must not call'); };
  try {
    const wrongMethod = responseRecorder(); await start({ method: 'GET', headers: {} }, wrongMethod); assert.equal(wrongMethod.statusCode, 405); assert.equal(wrongMethod.headers.Allow, 'POST');
    const noAuth = responseRecorder(); await approve({ method: 'POST', headers: {}, body: { pairingCode: 'ABCDEFGHJKLM' } }, noAuth); assert.equal(noAuth.statusCode, 401); assert.equal(calls, 0);
  } finally { global.fetch = previousFetch; restoreEnv(); }
});
