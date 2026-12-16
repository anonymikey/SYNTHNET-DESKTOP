'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const requestLink = require('../server/api/operator/auth/request-link');
const verifyLink = require('../server/api/operator/auth/verify-link');
const session = require('../server/api/operator/auth/session');
const refresh = require('../server/api/operator/auth/refresh');
const signOut = require('../server/api/operator/auth/sign-out');
function responseRecorder() { return { headers: {}, statusCode: 200, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
const previous = { url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY, service: process.env.SUPABASE_SERVICE_ROLE_KEY, site: process.env.SITE_URL };
function env() { process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'public-anon-test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-test'; process.env.SITE_URL = 'https://synthnet.example'; }
function restore() { for (const [key, value] of Object.entries({ SUPABASE_URL: previous.url, SUPABASE_ANON_KEY: previous.anon, SUPABASE_SERVICE_ROLE_KEY: previous.service, SITE_URL: previous.site })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }

test('email sign-in link is requested server-side with a fixed HTTPS callback and generic response', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); let call;
  global.fetch = async (url, options) => { call = { url, options, body: JSON.parse(options.body) }; return { ok: true, status: 200, async json() { return url.includes('consume_operator_api_rate_limit') ? [{ allowed: true, retry_after_seconds: 120 }] : {}; } }; };
  try {
    const res = responseRecorder(); await requestLink({ method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.10' }, body: { email: ' Person@Example.com ' } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.ok, true); assert.match(res.body.message, /If this address/);
    assert.equal(call.body.email, 'person@example.com'); assert.equal(call.body.create_user, true); assert.match(call.url, /redirect_to=https%3A%2F%2Fsynthnet.example%2Faccount/);
    assert.equal(call.options.headers.Authorization, 'Bearer public-anon-test'); assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
  } finally { global.fetch = fetch; restore(); }
});

test('magic-link verification returns only the operator session fields needed by the browser', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); let call;
  global.fetch = async (url, options) => { call = { url, body: JSON.parse(options.body) }; return { ok: true, status: 200, async json() { return url.includes('consume_operator_api_rate_limit') ? [{ allowed: true, retry_after_seconds: 120 }] : { access_token: 'access-secret', refresh_token: 'refresh-secret', expires_in: 3600, user: { id: 'user-1', email: 'operator@example.test', app_metadata: { role: 'admin' } }, provider_token: 'must-not-return' }; } }; };
  try {
    const res = responseRecorder(); await verifyLink({ method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.10' }, body: { tokenHash: 'h'.repeat(32), type: 'magiclink' } }, res);
    assert.equal(res.statusCode, 200); assert.equal(call.url, 'https://test-project.supabase.co/auth/v1/verify'); assert.deepEqual(call.body, { token_hash: 'h'.repeat(32), type: 'magiclink' });
    assert.deepEqual(res.body, { accessToken: 'access-secret', refreshToken: 'refresh-secret', expiresIn: 3600, user: { id: 'user-1', email: 'operator@example.test' } });
  } finally { global.fetch = fetch; restore(); }
});

test('email throttling preserves generic responses while verification throttling returns Retry-After', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); const calls = [];
  global.fetch = async (url, options) => {
    calls.push(url);
    return { ok: true, status: 200, async json() {
      if (url.includes('consume_operator_api_rate_limit')) {
        const scope = JSON.parse(options.body).p_scope;
        return [{ allowed: !['auth_link_email', 'auth_link_email_day', 'auth_verify_token'].includes(scope), retry_after_seconds: 77 }];
      }
      return {};
    } };
  };
  try {
    const headers = { 'x-vercel-forwarded-for': '203.0.113.10' };
    const link = responseRecorder(); await requestLink({ method: 'POST', headers, body: { email: 'person@example.test' } }, link);
    assert.equal(link.statusCode, 200); assert.match(link.body.message, /If this address/); assert.equal(calls.some((url) => url.includes('/auth/v1/otp?')), false);
    calls.length = 0;
    const verify = responseRecorder(); await verifyLink({ method: 'POST', headers, body: { tokenHash: 'h'.repeat(32), type: 'magiclink' } }, verify);
    assert.equal(verify.statusCode, 429); assert.equal(verify.headers['Retry-After'], '77'); assert.equal(calls.some((url) => url.endsWith('/auth/v1/verify')), false);
  } finally { global.fetch = fetch; restore(); }
});

test('public email-link endpoints fail closed without a trusted Vercel client IP', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); let calls = 0; global.fetch = async () => { calls++; throw new Error('unexpected'); };
  try {
    const link = responseRecorder(); await requestLink({ method: 'POST', headers: {}, body: { email: 'person@example.test' } }, link);
    const verify = responseRecorder(); await verifyLink({ method: 'POST', headers: {}, body: { tokenHash: 'h'.repeat(32), type: 'magiclink' } }, verify);
    assert.equal(link.statusCode, 503); assert.equal(verify.statusCode, 503); assert.equal(calls, 0);
  } finally { global.fetch = fetch; restore(); }
});

test('session endpoint verifies bearer with Supabase Auth and returns no privileged metadata', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); let call;
  global.fetch = async (url, options) => { call = { url, options }; return { ok: true, status: 200, async json() { return { id: 'user-1', email: 'operator@example.test', app_metadata: { role: 'service_role' } }; } }; };
  try {
    const res = responseRecorder(); await session({ method: 'GET', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx' } }, res);
    assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { user: { id: 'user-1', email: 'operator@example.test' } }); assert.equal(call.options.headers.Authorization, 'Bearer abcdefghijklmnopqrstuvwx');
  } finally { global.fetch = fetch; restore(); }
});

test('refresh rotates tokens and sign-out always returns a safe response', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); const urls = [];
  global.fetch = async (url, options) => { urls.push({ url, options }); return { ok: true, status: 200, async json() { return url.includes('/token?') ? { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, user: { id: 'user-1', email: 'operator@example.test' } } : {}; } }; };
  try {
    const refreshed = responseRecorder(); await refresh({ method: 'POST', headers: {}, body: { refreshToken: 'refresh-token-value-1234567890' } }, refreshed);
    assert.equal(refreshed.statusCode, 200); assert.equal(refreshed.body.accessToken, 'new-access'); assert.match(urls[0].url, /grant_type=refresh_token/);
    const out = responseRecorder(); await signOut({ method: 'POST', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx' } }, out); assert.deepEqual(out.body, { ok: true }); assert.ok(urls.some((x) => x.url.endsWith('/auth/v1/logout')));
  } finally { global.fetch = fetch; restore(); }
});

test('email auth methods are enforced and missing Supabase configuration fails closed', { concurrency: false }, async () => {
  const fetch = global.fetch; env(); let calls = 0; global.fetch = async () => { calls++; throw new Error('unexpected'); };
  try {
    const wrong = responseRecorder(); await requestLink({ method: 'GET', headers: {} }, wrong); assert.equal(wrong.statusCode, 405);
    delete process.env.SUPABASE_ANON_KEY; const unconfigured = responseRecorder(); await session({ method: 'GET', headers: {} }, unconfigured); assert.equal(unconfigured.statusCode, 503); assert.deepEqual(unconfigured.body, { error: 'account_service_not_configured' }); assert.equal(calls, 0);
  } finally { global.fetch = fetch; restore(); }
});
