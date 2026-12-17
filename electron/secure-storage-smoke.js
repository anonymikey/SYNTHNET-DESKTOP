'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createSecureOperatorStore } = require('./secure-operator-store');
const { createDataBackupManager } = require('./data-backups');

const SYNTHETIC_CREDENTIAL = 'S'.repeat(43);
const SYNTHETIC_INSTALLATION = '22222222-2222-4222-8222-222222222222';
const SYNTHETIC_OPERATOR = '11111111-1111-4111-8111-111111111111';
const SYNTHETIC_ENTITLEMENT = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c2ludGhldGlj';

function runSecureStorageSmoke({ safeStorage, filePath, platform = process.platform, arch = process.arch, fsImpl = fs }) {
  if (platform !== 'win32' || arch !== 'x64') throw new Error('smoke_requires_windows_x64');
  const store = createSecureOperatorStore({ safeStorage, filePath, platform, fsImpl });
  if (!store.isAvailable()) throw new Error('electron_secure_storage_unavailable');
  const backupUserData = path.join(path.dirname(filePath), `backup-smoke-${process.pid}`);
  const backupData = path.join(backupUserData, 'data');
  const source = { credential: SYNTHETIC_CREDENTIAL, installationId: SYNTHETIC_INSTALLATION, operatorId: SYNTHETIC_OPERATOR };
  try {
    store.save(source);
    const first = store.load();
    if (!first || first.credential !== source.credential || first.installationId !== source.installationId || first.operatorId !== source.operatorId)
      throw new Error('secure_storage_round_trip_failed');
    const encrypted = fsImpl.readFileSync(filePath);
    if (encrypted.includes(Buffer.from(SYNTHETIC_CREDENTIAL))) throw new Error('secure_storage_plaintext_detected');
    store.saveEntitlement(SYNTHETIC_ENTITLEMENT);
    const second = store.load();
    if (second?.entitlementToken !== SYNTHETIC_ENTITLEMENT) throw new Error('secure_storage_entitlement_round_trip_failed');
    const withEntitlement = fsImpl.readFileSync(filePath);
    if (withEntitlement.includes(Buffer.from(SYNTHETIC_CREDENTIAL)) || withEntitlement.includes(Buffer.from(SYNTHETIC_ENTITLEMENT)))
      throw new Error('secure_storage_plaintext_detected');
    if (!store.remove() || fsImpl.existsSync(filePath)) throw new Error('secure_storage_remove_failed');
    fsImpl.mkdirSync(backupData, { recursive: true });
    const syntheticSecret = 'SYNTHETIC_BACKUP_SECRET_DO_NOT_USE';
    const dataFile = path.join(backupData, 'synthetic.json');
    fsImpl.writeFileSync(dataFile, JSON.stringify({ secret: syntheticSecret, value: 'before-update' }));
    const backupManager = createDataBackupManager({ userDataDir: backupUserData, dataDir: backupData, safeStorage, fsImpl });
    const snapshot = backupManager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' });
    if (!snapshot.ok || !snapshot.snapshotId) throw new Error(`backup_smoke_create_failed:${snapshot.error || snapshot.skipped || 'missing_snapshot'}`);
    const snapshotDir = path.join(backupManager.backupDir, snapshot.snapshotId);
    const payload = fsImpl.readFileSync(path.join(snapshotDir, 'payload', '000000.bin'));
    const metadata = fsImpl.readFileSync(path.join(snapshotDir, 'metadata.json'));
    if (payload.includes(Buffer.from(syntheticSecret)) || metadata.includes(Buffer.from(syntheticSecret))) throw new Error('backup_smoke_plaintext_detected');
    if (!backupManager.inspectPath(snapshotDir).ok) throw new Error('backup_smoke_integrity_failed');
    fsImpl.writeFileSync(dataFile, JSON.stringify({ secret: 'changed', value: 'after-update' }));
    if (!backupManager.queueRestore(snapshot.snapshotId).ok) throw new Error('backup_smoke_restore_queue_failed');
    const restored = backupManager.processPendingRestore();
    if (!restored?.ok || JSON.parse(fsImpl.readFileSync(dataFile, 'utf8')).secret !== syntheticSecret) throw new Error('backup_smoke_restore_failed');
    const checks = ['available', 'credential-encrypt-decrypt', 'opaque-file', 'entitlement-encrypt-decrypt', 'remove', 'backup-aes-gcm-dpapi-round-trip', 'backup-metadata-and-payload-integrity', 'pre-restore-snapshot'];
    return { ok: true, platform, arch, backend: safeStorage.getSelectedStorageBackend?.() || 'unknown', checks };
  } finally {
    try { fsImpl.unlinkSync(filePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { fsImpl.rmSync(backupUserData, { recursive: true, force: true }); } catch {}
    try { fsImpl.rmdirSync(path.dirname(filePath)); } catch {}
  }
}

module.exports = { runSecureStorageSmoke };
