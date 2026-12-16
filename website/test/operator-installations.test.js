'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const list = require('../server/api/operator/installations');
const revokeOwner = require('../server/api/operator/installations/revoke');
const revokeDevice = require('../server/api/operator/device-link/revoke');
function responseRecorder() { return { headers: {}, statusCode: 200, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
const previous = { url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY, service: process.env.SUPABASE_SERVICE_ROLE_KEY };
function env() { process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'public-anon-test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-test'; }
function restore() { for (const [name, value] of Object.entries({ SUPABASE_URL: previous.url, SUPABASE_ANON_KEY: previous.anon, SUPABASE_SERVICE_ROLE_KEY: previous.service })) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
const userId = '11111111-1111-4111-8111-111111111111'; const installationId = '22222222-2222-4222-8222-222222222222'; const desktopToken = 'D'.repeat(43);

test('installation list is filtered to the verified operator and returns safe metadata', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = [];
  global.fetch = async (url, options) => { calls.push({ url, options }); return url.endsWith('/auth/v1/user') ? { ok: true, status: 200, async json() { return { id: userId, email: 'operator@test' }; } } : { ok: true, status: 200, async json() { return [{ id: installationId, display_name: 'SYNTHNET Desktop', created_at: '2026-12-12T10:00:00Z', revoked_at: null, credential_sha256: 'must-not-return' }]; } }; };
  try { const res = responseRecorder(); await list({ method: 'GET', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx' } }, res); assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { installations: [{ id: installationId, displayName: 'SYNTHNET Desktop', createdAt: '2026-12-12T10:00:00Z', revoked: false }] }); assert.match(calls[1].url, new RegExp(`operator_user_id=eq\\.${userId}`)); assert.equal(JSON.stringify(res.body).includes('must-not-return'), false); } finally { global.fetch = original; restore(); }
});

test('owner revocation filters by authenticated user and returns no account/provider data', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = [];
  global.fetch = async (url, options) => { calls.push({ url, options, body: options.body && JSON.parse(options.body) }); return url.endsWith('/auth/v1/user') ? { ok: true, status: 200, async json() { return { id: userId }; } } : { ok: true, status: 204, async json() { return null; } }; };
  try { const res = responseRecorder(); await revokeOwner({ method: 'POST', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwx' }, body: { installationId } }, res); assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { ok: true }); assert.match(calls[1].url, new RegExp(`operator_user_id=eq\\.${userId}`)); assert.match(calls[1].url, /revoked_at=is\.null/); assert.equal(calls[1].body.revoked_at.length > 0, true); } finally { global.fetch = original; restore(); }
});

test('desktop revocation hashes the credential and never places it in the database query or response', { concurrency: false }, async () => {
  env(); const original = global.fetch; const calls = [];
  global.fetch = async (url, options) => { calls.push({ url, options, body: options.body && JSON.parse(options.body) }); return url.includes('&select=id') ? { ok: true, status: 200, async json() { return [{ id: installationId }]; } } : { ok: true, status: 204, async json() { return null; } }; };
  try { const res = responseRecorder(); await revokeDevice({ method: 'POST', headers: { authorization: `Bearer ${desktopToken}` }, body: { installationId } }, res); assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { ok: true }); assert.equal(calls.length, 2); assert.ok(calls.every((call) => !call.url.includes(desktopToken))); assert.equal(calls[0].url.includes(require('node:crypto').createHash('sha256').update(desktopToken).digest('hex')), true); assert.equal(JSON.stringify(res.body).includes(desktopToken), false); } finally { global.fetch = original; restore(); }
});
