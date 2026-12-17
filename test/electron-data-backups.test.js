'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDataBackupManager } = require('../electron/data-backups');

function safeStorage({ available = true } = {}) {
  const key = Buffer.alloc(32, 19);
  return {
    isEncryptionAvailable: () => available,
    encryptString(text) {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decryptString(input) {
      const bytes = Buffer.from(input), decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
}
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synthnet-data-backups-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, 'user-data'), dataDir = path.join(userDataDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  let time = Date.parse('2026-12-16T12:00:00.000Z');
  const manager = createDataBackupManager({ userDataDir, dataDir, safeStorage: options.safeStorage || safeStorage(), now: () => time, retain: options.retain ?? 5 });
  return { root, userDataDir, dataDir, manager, advance: (ms) => { time += ms; } };
}

 test('empty data creates no backup and reports a safe skip', (t) => {
  const { manager } = fixture(t);
  assert.deepEqual(manager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' }), { ok: true, skipped: 'empty' });
  assert.equal(manager.list().length, 0);
});

test('version snapshots encrypt every file, verify integrity, and deduplicate the same transition', (t) => {
  const { dataDir, manager } = fixture(t);
  fs.writeFileSync(path.join(dataDir, '.env'), 'ADMIN_TOKEN=private-token');
  fs.mkdirSync(path.join(dataDir, 'theme-images'));
  fs.writeFileSync(path.join(dataDir, 'theme-images', 'theme.txt'), 'synthetic theme content');
  const first = manager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' });
  assert.equal(first.ok, true);
  assert.equal(first.fileCount, 2);
  const backupBytes = fs.readFileSync(path.join(manager.backupDir, first.snapshotId, 'payload', '000000.bin'));
  assert.equal(backupBytes.includes(Buffer.from('private-token')), false);
  const metadataText = fs.readFileSync(path.join(manager.backupDir, first.snapshotId, 'metadata.json'), 'utf8');
  assert.equal(metadataText.includes('private-token'), false);
  const repeated = manager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' });
  assert.equal(repeated.snapshotId, first.snapshotId);
  assert.equal(repeated.skipped, 'already-created');
  assert.equal(manager.list().filter((snapshot) => snapshot.ok).length, 1);
});

test('corrupted ciphertext is rejected without modifying current data', (t) => {
  const { dataDir, manager } = fixture(t);
  fs.writeFileSync(path.join(dataDir, 'portal.json'), '{"brand":"before"}');
  const snapshot = manager.createSnapshot({ reason: 'manual', toVersion: '0.0.6' });
  const payloadPath = path.join(manager.backupDir, snapshot.snapshotId, 'payload', '000000.bin');
  const payload = fs.readFileSync(payloadPath); payload[payload.length - 1] ^= 0xff; fs.writeFileSync(payloadPath, payload);
  assert.equal(manager.inspectPath(path.join(manager.backupDir, snapshot.snapshotId)).ok, false);
  assert.equal(manager.queueRestore(snapshot.snapshotId).ok, false);
  assert.equal(fs.readFileSync(path.join(dataDir, 'portal.json'), 'utf8'), '{"brand":"before"}');
});

test('metadata edits are rejected before they can redirect a restored file', (t) => {
  const { dataDir, manager } = fixture(t);
  fs.writeFileSync(path.join(dataDir, 'portal.json'), '{"brand":"saved"}');
  const snapshot = manager.createSnapshot({ reason: 'manual', toVersion: '0.0.6' });
  const metadataPath = path.join(manager.backupDir, snapshot.snapshotId, 'metadata.json');
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  metadata.files[0].path = 'redirected.json';
  fs.writeFileSync(metadataPath, JSON.stringify(metadata));
  assert.equal(manager.inspectPath(path.join(manager.backupDir, snapshot.snapshotId)).ok, false);
  const traversalSnapshot = manager.createSnapshot({ reason: 'manual', toVersion: '0.0.6' });
  const traversalMetadataPath = path.join(manager.backupDir, traversalSnapshot.snapshotId, 'metadata.json');
  const traversalMetadata = JSON.parse(fs.readFileSync(traversalMetadataPath, 'utf8'));
  traversalMetadata.files[0].path = '../../outside.json';
  fs.writeFileSync(traversalMetadataPath, JSON.stringify(traversalMetadata));
  assert.equal(manager.inspectPath(path.join(manager.backupDir, traversalSnapshot.snapshotId)).ok, false);
  assert.equal(manager.queueRestore(traversalSnapshot.snapshotId).ok, false);
  assert.equal(fs.existsSync(path.join(path.dirname(dataDir), 'outside.json')), false);
  assert.equal(fs.readFileSync(path.join(dataDir, 'portal.json'), 'utf8'), '{"brand":"saved"}');
});

test('restore verifies before replacing data and creates an encrypted pre-restore recovery point', (t) => {
  const { dataDir, manager } = fixture(t);
  fs.writeFileSync(path.join(dataDir, 'portal.json'), '{"brand":"saved"}');
  fs.mkdirSync(path.join(dataDir, 'nested'));
  fs.writeFileSync(path.join(dataDir, 'nested', '.env'), 'PROVIDER_SECRET=old');
  const snapshot = manager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' });
  assert.equal(manager.queueRestore(snapshot.snapshotId).ok, true);
  fs.writeFileSync(path.join(dataDir, 'portal.json'), '{"brand":"changed"}');
  fs.writeFileSync(path.join(dataDir, 'extra.json'), '{"temporary":true}');

  const restored = manager.processPendingRestore();
  assert.equal(restored.ok, true);
  assert.equal(restored.snapshotId, snapshot.snapshotId);
  assert.equal(fs.readFileSync(path.join(dataDir, 'portal.json'), 'utf8'), '{"brand":"saved"}');
  assert.equal(fs.readFileSync(path.join(dataDir, 'nested', '.env'), 'utf8'), 'PROVIDER_SECRET=old');
  assert.equal(fs.existsSync(path.join(dataDir, 'extra.json')), false);
  assert.equal(manager.inspectPath(path.join(manager.backupDir, restored.preRestoreSnapshotId)).ok, true);
  assert.equal(fs.existsSync(path.join(path.dirname(dataDir), '.restore-request.json')), false);
});

test('failed restore rollback is fatal and keeps the request plus old data for recovery', (t) => {
  const { userDataDir, dataDir } = fixture(t);
  fs.writeFileSync(path.join(dataDir, 'portal.json'), '{"brand":"before"}');
  const managerForCreation = createDataBackupManager({ userDataDir, dataDir, safeStorage: safeStorage() });
  const snapshot = managerForCreation.createSnapshot({ reason: 'manual', toVersion: '0.0.6' });
  assert.equal(managerForCreation.queueRestore(snapshot.snapshotId).ok, true);
  let injectFailure = true;
  const failingFs = new Proxy(fs, { get(target, property) {
    if (property === 'renameSync') return (source, destination) => {
      const sourceName = path.basename(source);
      if (injectFailure && destination === dataDir && (sourceName.startsWith('.data-restore-') || sourceName.startsWith('.data-before-restore-'))) throw new Error('injected_rename_failure');
      return target.renameSync(source, destination);
    };
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const manager = createDataBackupManager({ userDataDir, dataDir, safeStorage: safeStorage(), fsImpl: failingFs });
  const result = manager.processPendingRestore();
  assert.equal(result.ok, false);
  assert.equal(result.fatal, true);
  assert.equal(result.error, 'restore_rollback_failed');
  assert.equal(fs.existsSync(path.join(userDataDir, '.restore-request.json')), true);
  const preserved = fs.readdirSync(userDataDir).find((name) => name.startsWith('.data-before-restore-'));
  assert.ok(preserved);
  assert.equal(fs.readFileSync(path.join(userDataDir, preserved, 'portal.json'), 'utf8'), '{"brand":"before"}');
  injectFailure = false;
  fs.renameSync(path.join(userDataDir, preserved), dataDir);
});

test('retention prunes older verified snapshots but keeps the newest limit', (t) => {
  const { dataDir, manager, advance } = fixture(t, { retain: 2 });
  const ids = [];
  for (let index = 0; index < 3; index++) {
    fs.writeFileSync(path.join(dataDir, 'record.json'), JSON.stringify({ index }));
    ids.push(manager.createSnapshot({ reason: 'manual', toVersion: '0.0.6' }).snapshotId);
    advance(1000);
  }
  assert.equal(manager.list().filter((snapshot) => snapshot.ok).length, 2);
  assert.equal(manager.inspectPath(path.join(manager.backupDir, ids[0])).ok, false);
  assert.equal(manager.inspectPath(path.join(manager.backupDir, ids[1])).ok, true);
  assert.equal(manager.inspectPath(path.join(manager.backupDir, ids[2])).ok, true);
});

test('backup creation fails closed when OS-backed encryption is unavailable', (t) => {
  const { dataDir, manager } = fixture(t, { safeStorage: safeStorage({ available: false }) });
  fs.writeFileSync(path.join(dataDir, '.env'), 'PROVIDER_SECRET=never-plaintext');
  const result = manager.createSnapshot({ reason: 'version-update', fromVersion: '0.0.5', toVersion: '0.0.6' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'backup_secure_storage_unavailable');
  assert.equal(fs.existsSync(manager.backupDir), false);
});
