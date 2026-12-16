'use strict';
const fs = require('node:fs');
const path = require('node:path');

const CREDENTIAL_RE = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createSecureOperatorStore({ safeStorage, filePath, platform = process.platform, fsImpl = fs }) {
  if (!safeStorage || !filePath) throw new TypeError('safeStorage and filePath are required');
  const isAvailable = () => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
      return true;
    } catch { return false; }
  };
  function validate(record) {
    if (!record || !CREDENTIAL_RE.test(String(record.credential || '')) || !UUID_RE.test(String(record.installationId || '')) || !UUID_RE.test(String(record.operatorId || '')))
      throw new Error('invalid_operator_credential_record');
    const entitlementToken = record.entitlementToken == null ? null : String(record.entitlementToken);
    if (entitlementToken !== null && (entitlementToken.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(entitlementToken)))
      throw new Error('invalid_operator_credential_record');
    return { version: 2, credential: record.credential, installationId: record.installationId, operatorId: record.operatorId, entitlementToken };
  }
  function save(record) {
    if (!isAvailable()) throw new Error('secure_storage_unavailable');
    const payload = JSON.stringify(validate(record));
    const encrypted = safeStorage.encryptString(payload);
    if (!Buffer.isBuffer(encrypted) || encrypted.length < 1) throw new Error('secure_storage_failed');
    const directory = path.dirname(filePath);
    fsImpl.mkdirSync(directory, { recursive: true });
    const temporary = `${filePath}.${process.pid}.tmp`;
    try {
      fsImpl.writeFileSync(temporary, encrypted, { mode: 0o600 });
      try { fsImpl.chmodSync(temporary, 0o600); } catch {}
      fsImpl.renameSync(temporary, filePath);
      try { fsImpl.chmodSync(filePath, 0o600); } catch {}
    } catch (error) {
      try { fsImpl.unlinkSync(temporary); } catch {}
      throw error;
    }
  }
  function load() {
    if (!fsImpl.existsSync(filePath)) return null;
    if (!isAvailable()) throw new Error('secure_storage_unavailable');
    const encrypted = fsImpl.readFileSync(filePath);
    const plaintext = safeStorage.decryptString(encrypted);
    let parsed;
    try { parsed = JSON.parse(plaintext); } catch { throw new Error('operator_credential_corrupt'); }
    if (parsed?.version !== 1 && parsed?.version !== 2) throw new Error('operator_credential_corrupt');
    return validate(parsed);
  }
  function saveEntitlement(token) {
    const record = load();
    if (!record) throw new Error('operator_credential_missing');
    save({ ...record, entitlementToken: token });
  }
  function remove() {
    try { fsImpl.unlinkSync(filePath); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  return Object.freeze({ isAvailable, save, load, saveEntitlement, remove, filePath });
}

module.exports = { createSecureOperatorStore, CREDENTIAL_RE, UUID_RE };
