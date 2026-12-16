'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sync = require('../server/api/operator/entitlement/sync');
const { verifyEntitlementToken } = require('../../electron/managed-entitlement');

const userId = '11111111-1111-4111-8111-111111111111';
const installationId = '22222222-2222-4222-8222-222222222222';
const credential = 'D'.repeat(43);
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
function recorder() { return { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } }; }
const savedEnv = {};
const names = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'OPERATOR_ENTITLEMENT_PRIVATE_KEY'];
function setEnv() { process.env.SUPABASE_URL = 'https://test-project.supabase.co'; process.env.SUPABASE_ANON_KEY = 'test-anon'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service'; process.env.OPERATOR_ENTITLEMENT_PRIVATE_KEY = privatePem; }
function restoreEnv() { for (const name of names) { if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name]; } }
for (const n of names) savedEnv[n] = process.env[n];

function mockDb({ installation = [{ id: installationId, operator_user_id: userId }], subscription = [] } = {}) {
  const original = global.fetch; const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/operator_installations?')) return { ok: true, status: 200, async json() { return installation; } };
    if (String(url).includes('/operator_subscriptions?')) return { ok: true, status: 200, async json() { return subscription; } };
    return { ok: true, status: 204, async json() { return null; } };
  };
  return { calls, restore: () => { global.fetch = original; } };
}

 test('sync signs active entitlement bound to the installation and does not expose bearer or hash', { concurrency: false }, async () => {
  setEnv(); const mock = mockDb({ subscription: [{ status: 'active', billing_interval: 'monthly', current_period_start: new Date(Date.now() - 1000).toISOString(), current_period_end: new Date(Date.now() + 86400000).toISOString(), offline_grace_until: new Date(Date.now() + 5 * 86400000).toISOString() }] });
  try {
    const res = recorder(); await sync({ method: 'POST', headers: { authorization: `Bearer ${credential}` } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
    const claims = verifyEntitlementToken(res.body.token, { publicKey: publicPem, expectedInstallationId: installationId, expectedOperatorId: userId });
    assert.equal(claims.status, 'active'); assert.equal(claims.service, 'courtney_access');
    assert.equal(mock.calls.length, 3); assert.ok(mock.calls.every((c) => !c.url.includes(credential)));
    assert.match(mock.calls[0].url, new RegExp(crypto.createHash('sha256').update(credential).digest('hex')));
    assert.equal(JSON.stringify(res.body).includes(credential), false);
  } finally { mock.restore(); restoreEnv(); }
});

test('revoked or unknown installation cannot obtain an entitlement', { concurrency: false }, async () => {
  setEnv(); const mock = mockDb({ installation: [] });
  try { const res = recorder(); await sync({ method: 'POST', headers: { authorization: `Bearer ${credential}` } }, res); assert.equal(res.statusCode, 401); assert.deepEqual(res.body, { error: 'installation_not_active' }); assert.equal(mock.calls.length, 1); }
  finally { mock.restore(); restoreEnv(); }
});

test('expired subscription signs an inactive entitlement rather than authorizing new use', { concurrency: false }, async () => {
  setEnv(); const mock = mockDb({ subscription: [{ status: 'active', billing_interval: 'yearly', current_period_start: '2025-01-01T00:00:00.000Z', current_period_end: '2025-12-31T00:00:00.000Z', offline_grace_until: '2026-01-04T00:00:00.000Z' }] });
  try { const res = recorder(); await sync({ method: 'POST', headers: { authorization: `Bearer ${credential}` } }, res); assert.equal(res.statusCode, 200); const claims = verifyEntitlementToken(res.body.token, { publicKey: publicPem, expectedInstallationId: installationId, expectedOperatorId: userId }); assert.equal(claims.status, 'inactive'); }
  finally { mock.restore(); restoreEnv(); }
});

test('missing signing key fails closed', { concurrency: false }, async () => {
  setEnv(); delete process.env.OPERATOR_ENTITLEMENT_PRIVATE_KEY;
  try { const res = recorder(); await sync({ method: 'POST', headers: { authorization: `Bearer ${credential}` } }, res); assert.equal(res.statusCode, 503); assert.deepEqual(res.body, { error: 'entitlement_signing_not_configured' }); }
  finally { restoreEnv(); }
});
