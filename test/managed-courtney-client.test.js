'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createManagedCourtneyClient } = require('../src/managed-courtney');
const operatorId = '11111111-1111-4111-8111-111111111111';
const installationId = '22222222-2222-4222-8222-222222222222';
const transactionId = '33333333-3333-4333-8333-333333333333';
const entitlement = { _verified: true, status: 'active', currentPeriodStart: '2026-12-01T00:00:00.000Z', currentPeriodEnd: '2030-01-01T00:00:00.000Z', offlineGraceUntil: '2030-01-05T00:00:00.000Z', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 };
function fixture(t, { sync = async () => ({ ...entitlement, iat: Math.floor(Date.now() / 1000) + 1 }), fetchImpl } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synthnet-managed-client-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'transactions.json');
  const operatorStore = { load: () => ({ credential: 'A'.repeat(43), installationId, operatorId, entitlementToken: null }) };
  const deviceLinkClient = { syncEntitlement: sync };
  const made = [];
  const vouchers = { async create(input) { made.push(input); return ['SYN-ABC-123']; } };
  const client = createManagedCourtneyClient({ operatorStore, deviceLinkClient, vouchers, filePath, siteUrl: 'https://example.test', fetchImpl, now: Date.now });
  return { client, filePath, made };
}
const args = { tier: { id: '1h', name: '1 Hour', priceKsh: 5, minutes: 60 }, phone: '254712345678', ip: '10.0.0.2', mac: 'aa:bb:cc:dd:ee:ff', deviceType: 'mobile' };

test('new managed transaction refuses offline start before writing a payment request', { concurrency: false }, async (t) => {
  let calls = 0;
  const { client, filePath } = fixture(t, { sync: async () => { throw new Error('account_service_unavailable'); }, fetchImpl: async () => { calls++; throw new Error('unexpected'); } });
  await assert.rejects(client.start(args), /account_service_unavailable/);
  assert.equal(calls, 0); assert.equal(fs.existsSync(filePath), false);
});

test('a lost start response preserves the same idempotency key for safe retry', { concurrency: false }, async (t) => {
  const payloads = []; let call = 0;
  const { client, filePath } = fixture(t, { fetchImpl: async (_url, options) => {
    payloads.push(JSON.parse(options.body)); call++;
    if (call === 1) throw new Error('connection dropped after request');
    return { ok: true, status: 201, async json() { return { transactionId, status: 'pending', reference: 'SN123', createdAt: new Date().toISOString() }; } };
  } });
  await assert.rejects(client.start(args), /account_service_unavailable/);
  assert.equal(fs.existsSync(filePath), true);
  const result = await client.start(args);
  assert.equal(result.id, transactionId); assert.equal(payloads.length, 2);
  assert.equal(payloads[0].idempotencyKey, payloads[1].idempotencyKey);
});

test('verified paid result is journaled before server acknowledgment and fulfillment retries reuse one voucher key', { concurrency: false }, async (t) => {
  let failAck = true; const ackPayloads = [];
  const { client, made } = fixture(t, { fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/start')) return { ok: true, status: 201, async json() { return { transactionId, status: 'pending', createdAt: new Date().toISOString() }; } };
    if (url.endsWith('/status')) return { ok: true, status: 200, async json() { return { transactionId, status: 'paid', receipt: 'RCP1' }; } };
    if (url.endsWith('/fulfill')) { ackPayloads.push(body); if (failAck) { failAck = false; throw new Error('temporary network loss'); } return { ok: true, status: 200, async json() { return { ok: true }; } }; }
    throw new Error('unexpected endpoint');
  } });
  const started = await client.start(args); assert.equal(started.id, transactionId);
  const first = await client.status(transactionId, { ip: args.ip, mac: args.mac });
  assert.equal(first.status, 'paid'); assert.equal(first.recoveryRequired, true); assert.equal(first.voucher, 'SYN-ABC-123');
  const second = await client.status(transactionId, { ip: args.ip, mac: args.mac });
  assert.equal(second.status, 'success'); assert.equal(second.voucher, 'SYN-ABC-123');
  assert.equal(made.length, 2); assert.equal(made[0].managedTransactionId, transactionId); assert.deepEqual(ackPayloads[0], ackPayloads[1]);
});

test('customer IP or MAC ownership is required to poll a local managed transaction', { concurrency: false }, async (t) => {
  const { client } = fixture(t, { fetchImpl: async (_url, options) => ({ ok: true, status: 201, async json() { return { transactionId, status: 'pending', createdAt: new Date().toISOString() }; } }) });
  await client.start(args);
  const result = await client.status(transactionId, { ip: '10.0.0.9', mac: 'aa:bb:cc:dd:ee:00' });
  assert.equal(result.status, 'unknown');
});
