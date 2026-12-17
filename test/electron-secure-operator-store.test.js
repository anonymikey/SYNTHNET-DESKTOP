'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecureOperatorStore } = require('../electron/secure-operator-store');
const { runSecureStorageSmoke } = require('../electron/secure-storage-smoke');
const credential = 'A'.repeat(43);
const installationId = '22222222-2222-4222-8222-222222222222';
const operatorId = '11111111-1111-4111-8111-111111111111';

function safeStorage({ available = true, backend = 'DPAPI' } = {}) {
  const key = Buffer.alloc(32, 7);
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString(text) {
      const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(data) {
      const input = Buffer.from(data); const decipher = crypto.createDecipheriv('aes-256-gcm', key, input.subarray(0, 12));
      decipher.setAuthTag(input.subarray(12, 28)); return Buffer.concat([decipher.update(input.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
}
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synthnet-operator-store-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'operator-credential.enc');
  const store = createSecureOperatorStore({ safeStorage: safeStorage(options), filePath, platform: options.platform || 'win32' });
  return { store, filePath };
}

test('secure store writes opaque ciphertext and round-trips the scoped credential', (t) => {
  const { store, filePath } = fixture(t); const record = { credential, installationId, operatorId };
  assert.equal(store.isAvailable(), true); store.save(record);
  const bytes = fs.readFileSync(filePath); assert.ok(Buffer.isBuffer(bytes)); assert.equal(bytes.includes(Buffer.from(credential)), false);
  assert.deepEqual(store.load(), { version: 2, ...record, entitlementToken: null });
  if (process.platform !== 'win32') assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
});

test('secure store replaces the credential atomically and removes it on unlink', (t) => {
  const { store, filePath } = fixture(t); const second = 'B'.repeat(43);
  store.save({ credential, installationId, operatorId }); store.save({ credential: second, installationId, operatorId });
  assert.equal(store.load().credential, second); assert.equal(store.remove(), true); assert.equal(store.load(), null); assert.equal(store.remove(), false); assert.equal(fs.existsSync(filePath), false);
});

test('store persists signed entitlement tokens only inside encrypted bytes and upgrades legacy records', (t) => {
  const { store, filePath } = fixture(t);
  store.save({ credential, installationId, operatorId });
  const token = 'a'.repeat(16) + '.' + 'b'.repeat(16) + '.' + 'c'.repeat(16);
  store.saveEntitlement(token);
  assert.equal(store.load().entitlementToken, token);
  assert.equal(fs.readFileSync(filePath).includes(Buffer.from(token)), false);
  const legacy = JSON.stringify({ version: 1, credential, installationId, operatorId });
  fs.writeFileSync(filePath, safeStorage().encryptString(legacy));
  assert.deepEqual(store.load(), { version: 2, credential, installationId, operatorId, entitlementToken: null });
});

test('store fails closed without encryption and rejects Linux basic_text fallback', (t) => {
  const unavailable = fixture(t, { available: false }); assert.equal(unavailable.store.isAvailable(), false);
  assert.throws(() => unavailable.store.save({ credential, installationId, operatorId }), /secure_storage_unavailable/);
  const linux = fixture(t, { platform: 'linux', backend: 'basic_text' }); assert.equal(linux.store.isAvailable(), false);
  assert.throws(() => linux.store.save({ credential, installationId, operatorId }), /secure_storage_unavailable/);
});

test('corrupt ciphertext and malformed records are rejected without returning credentials', (t) => {
  const { store, filePath } = fixture(t); fs.writeFileSync(filePath, Buffer.from('not-valid-ciphertext'));
  assert.throws(() => store.load());
  assert.throws(() => store.save({ credential: 'plain', installationId, operatorId }), /invalid_operator_credential_record/);
});

test('Windows x64 smoke routine exercises credential and entitlement storage then deletes synthetic data', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synthnet-secure-smoke-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const encryptedFile = path.join(dir, 'run', 'operator-credential.enc');
  const result = runSecureStorageSmoke({ safeStorage: safeStorage(), filePath: encryptedFile, platform: 'win32', arch: 'x64' });
  assert.equal(result.ok, true); assert.equal(result.backend, 'DPAPI');
  assert.deepEqual(result.checks, ['available', 'credential-encrypt-decrypt', 'opaque-file', 'entitlement-encrypt-decrypt', 'remove', 'backup-aes-gcm-dpapi-round-trip', 'backup-metadata-and-payload-integrity', 'pre-restore-snapshot']);
  assert.equal(fs.existsSync(encryptedFile), false); assert.throws(() => runSecureStorageSmoke({ safeStorage: safeStorage(), filePath: encryptedFile, platform: 'linux', arch: 'x64' }), /smoke_requires_windows_x64/);
});
