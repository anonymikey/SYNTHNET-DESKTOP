'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceLinkClient } = require('../electron/device-link');
const linkId = '11111111-1111-4111-8111-111111111111';
const installId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';
const secret = 'Z'.repeat(43);
const verifier = 'a'.repeat(64);
const siteUrl = 'https://synthnet.example';
const response = (status, data) => ({ status, ok: status >= 200 && status < 300, async json() { return data; } });
const fakeLink = { requestId: linkId, verifier, pairingCode: 'ABCDEFGHJKLM', expiresAt: Date.now() + 60000, approvalUrl: `${siteUrl}/account` };

test('begin creates a fresh verifier and accepts only the exact trusted account URL', async () => {
  let request;
  const client = createDeviceLinkClient({ siteUrl, randomBytes: () => Buffer.alloc(32, 1), fetchImpl: async (url, options) => {
    request = { url, body: JSON.parse(options.body) }; return response(201, { requestId: linkId, pairingCode: 'ABCDEFGHJKLM', expiresAt: new Date(Date.now() + 60000).toISOString(), approvalUrl: `${siteUrl}/account` });
  } });
  const result = await client.begin('SYNTHNET Desktop (Windows x64)');
  assert.equal(request.url, `${siteUrl}/api/operator/device-link/start`); assert.equal(request.body.verifier, '01'.repeat(32));
  assert.equal(request.body.displayName, 'SYNTHNET Desktop (Windows x64)'); assert.equal(result.pairingCode, 'ABCDEFGHJKLM');
  assert.equal('desktopCredential' in result, false); assert.equal(result.approvalUrl, `${siteUrl}/account`);
});

test('begin rejects a server-controlled or malformed approval URL', async () => {
  const client = createDeviceLinkClient({ siteUrl, fetchImpl: async () => response(201, { requestId: linkId, pairingCode: 'ABCDEFGHJKLM', expiresAt: new Date(Date.now() + 60000).toISOString(), approvalUrl: 'https://attacker.example/account' }) });
  await assert.rejects(client.begin(), /invalid_account_service_response/);
});

test('approved link stores the opaque credential and returns only non-secret installation metadata', async () => {
  const calls = []; const stored = []; let index = 0;
  const client = createDeviceLinkClient({ siteUrl, pollIntervalMs: 1, sleep: async () => {}, fetchImpl: async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), headers: options.headers });
    index++; return index === 1 ? response(200, { status: 'pending' }) : response(200, { status: 'linked', installationId: installId, operatorId: userId, desktopCredential: secret });
  } });
  const result = await client.waitForApproval(fakeLink, { store: { save: (record) => stored.push(record) } });
  assert.deepEqual(result, { installationId: installId, operatorId: userId }); assert.deepEqual(stored, [{ credential: secret, installationId: installId, operatorId: userId }]);
  assert.equal(calls.every((call) => call.url.endsWith('/poll')), true); assert.equal(calls.some((call) => JSON.stringify(call.body).includes(secret)), false);
});

test('cancelled link stops without exposing the verifier or credential', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  const client = createDeviceLinkClient({ siteUrl, fetchImpl: async () => { calls++; return response(200, { status: 'pending' }); } });
  await assert.rejects(client.waitForApproval(fakeLink, { store: { save() {} }, signal: controller.signal }), /device_link_cancelled/); assert.equal(calls, 0);
});

test('expiration is enforced locally', async () => {
  const client = createDeviceLinkClient({ siteUrl, now: () => Date.now(), fetchImpl: async () => { throw new Error('must not call'); } });
  await assert.rejects(client.waitForApproval({ ...fakeLink, expiresAt: Date.now() - 1 }, { store: { save() {} } }), /device_link_expired/);
});

test('storage failure triggers best-effort remote revocation using a bearer header only', async () => {
  let revoke;
  const client = createDeviceLinkClient({ siteUrl, fetchImpl: async (url, options) => {
    if (url.endsWith('/poll')) return response(200, { status: 'linked', installationId: installId, operatorId: userId, desktopCredential: secret });
    revoke = { url, body: JSON.parse(options.body), headers: options.headers }; return response(200, { ok: true });
  } });
  await assert.rejects(client.waitForApproval(fakeLink, { store: { save() { throw new Error('disk failed'); } } }), /secure_storage_failed/);
  assert.equal(revoke.url, `${siteUrl}/api/operator/device-link/revoke`); assert.deepEqual(revoke.body, { installationId: installId });
  assert.equal(revoke.headers.authorization, `Bearer ${secret}`); assert.equal(JSON.stringify(revoke.body).includes(secret), false);
});

test('entitlement sync verifies installation binding before encrypted caching', async () => {
  let request, saved = '';
  const expectedClaims = { status: 'active', _verified: true };
  const client = createDeviceLinkClient({ siteUrl, verifyEntitlement: (token, expected) => {
    assert.equal(token, 'header.payload.signature'); assert.deepEqual(expected, { expectedInstallationId: installId, expectedOperatorId: userId }); return expectedClaims;
  }, fetchImpl: async (url, options) => { request = { url, options }; return response(200, { token: 'header.payload.signature' }); } });
  const claims = await client.syncEntitlement({ load: () => ({ credential: secret, installationId: installId, operatorId: userId }), saveEntitlement: (token) => { saved = token; } });
  assert.equal(request.url, `${siteUrl}/api/operator/entitlement/sync`); assert.equal(request.options.headers.authorization, `Bearer ${secret}`);
  assert.equal(JSON.parse(request.options.body).credential, undefined); assert.equal(saved, 'header.payload.signature'); assert.equal(claims, expectedClaims);
});

test('invalid entitlement token is not cached', async () => {
  let writes = 0;
  const client = createDeviceLinkClient({ siteUrl, verifyEntitlement: () => { throw new Error('invalid_entitlement_signature'); }, fetchImpl: async () => response(200, { token: 'forged' }) });
  await assert.rejects(client.syncEntitlement({ load: () => ({ credential: secret, installationId: installId, operatorId: userId }), saveEntitlement: () => { writes++; } }), /invalid_entitlement_signature/);
  assert.equal(writes, 0);
});
