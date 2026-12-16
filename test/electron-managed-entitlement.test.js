'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyEntitlementToken, canStartManagedTransaction, canFinishPendingManagedTransaction } = require('../electron/managed-entitlement');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const operatorId = '11111111-1111-4111-8111-111111111111';
const installationId = '22222222-2222-4222-8222-222222222222';
const now = Date.parse('2026-12-12T12:00:00.000Z');
function token(overrides = {}) {
  const claims = { iss: 'synthnet-account', aud: 'synthnet-desktop', sub: operatorId, installationId, service: 'courtney_access', status: 'active', billingInterval: 'monthly', currentPeriodStart: '2026-12-01T00:00:00.000Z', currentPeriodEnd: '2026-12-13T00:00:00.000Z', offlineGraceUntil: '2026-12-17T00:00:00.000Z', serverTime: new Date(now).toISOString(), iat: Math.floor(now / 1000), exp: Math.floor(Date.parse('2026-12-17T00:00:00.000Z') / 1000), ...overrides };
  const head = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: 'operator-entitlement-v1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const input = `${head}.${body}`;
  return `${input}.${crypto.sign(null, Buffer.from(input), privatePem).toString('base64url')}`;
}
function verified(tokenValue = token(), extra = {}) { return verifyEntitlementToken(tokenValue, { publicKey: publicPem, now, expectedInstallationId: installationId, expectedOperatorId: operatorId, ...extra }); }

test('valid Ed25519 token verifies and is installation/operator bound', () => { assert.equal(verified()._verified, true); assert.throws(() => verified(token(), { expectedInstallationId: '33333333-3333-4333-8333-333333333333' }), /invalid_entitlement_claims/); });
test('tampered claims and invalid signatures are rejected', () => { const original = token(); const [h, p, s] = original.split('.'); const altered = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), status: 'inactive' })).toString('base64url')}.${s}`; assert.throws(() => verified(altered), /invalid_entitlement_signature/); assert.throws(() => verified(`${h}.${p}.${Buffer.alloc(64, 3).toString('base64url')}`), /invalid_entitlement_signature/); });
test('online new transactions require currently active subscription and period boundary', () => { const e = verified(); assert.equal(canStartManagedTransaction(e, { online: true, now }), true); assert.equal(canStartManagedTransaction(e, { online: false, now }), false); assert.equal(canStartManagedTransaction(e, { online: true, now: Date.parse(e.currentPeriodEnd) }), false); assert.equal(canStartManagedTransaction(verified(token({ status: 'inactive' })), { online: true, now }), false); });
test('offline can only finish a pre-existing pending transaction within four-day grace', () => {
  const e = verified(); const createdAt = '2026-12-12T11:00:00.000Z';
  assert.equal(canFinishPendingManagedTransaction(e, { online: false, createdAt, now }), true);
  assert.equal(canFinishPendingManagedTransaction(e, { online: false, createdAt: '2026-12-12T13:00:00.000Z', now }), false);
  assert.equal(canFinishPendingManagedTransaction(e, { online: false, createdAt, now: Date.parse(e.offlineGraceUntil) + 1 }), false);
  assert.equal(canFinishPendingManagedTransaction(e, { online: false, createdAt: 'invalid', now }), false);
});
test('online pending completion only allows operations created during the signed paid period', () => {
  const inactive = verified(token({ status: 'inactive' }));
  assert.equal(canFinishPendingManagedTransaction(inactive, { online: true, createdAt: '2026-12-12T11:00:00.000Z', now }), true);
  assert.equal(canFinishPendingManagedTransaction(inactive, { online: true, createdAt: '2026-11-30T23:59:59.000Z', now }), false);
  assert.equal(canFinishPendingManagedTransaction(inactive, { online: true, createdAt: '2026-12-13T00:00:00.000Z', now }), false);
  assert.equal(canFinishPendingManagedTransaction(inactive, { online: true, createdAt: '2026-12-12T12:01:00.000Z', now }), false);
  assert.equal(canFinishPendingManagedTransaction(inactive, { online: undefined, createdAt: '2026-12-12T11:00:00.000Z', now }), false);
});
