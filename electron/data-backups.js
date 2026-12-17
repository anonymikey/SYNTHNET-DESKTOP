'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SNAPSHOT_ID = /^backup-\d{14}-[a-f0-9]{8}$/;
const FORMAT_VERSION = 1;
const MAGIC = Buffer.from('SNBK1');

function createDataBackupManager({ userDataDir, dataDir, safeStorage, fsImpl = fs, now = Date.now, retain = 5 }) {
  if (!userDataDir || !dataDir || !safeStorage) throw new TypeError('userDataDir, dataDir and safeStorage are required');
  const backupDir = path.join(userDataDir, 'backups');
  const restoreRequestPath = path.join(userDataDir, '.restore-request.json');

  function encryptionAvailable() {
    try { return safeStorage.isEncryptionAvailable() && typeof safeStorage.encryptString === 'function' && typeof safeStorage.decryptString === 'function'; }
    catch { return false; }
  }

  function hasData() {
    if (!fsImpl.existsSync(dataDir)) return false;
    return walkFiles(dataDir).length > 0;
  }

  function walkFiles(root) {
    const files = [];
    if (!fsImpl.existsSync(root)) return files;
    function visit(directory) {
      for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const absolute = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) throw new Error('backup_symlink_unsupported');
        if (entry.isDirectory()) visit(absolute);
        else if (entry.isFile()) files.push(absolute);
        else throw new Error('backup_unsupported_file_type');
      }
    }
    visit(root);
    return files;
  }

  function relativePath(root, absolute) {
    const value = path.relative(root, absolute).split(path.sep).join('/');
    safeRelativePath(value);
    return value;
  }

  function safeRelativePath(value) {
    if (typeof value !== 'string' || !value || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) throw new Error('backup_invalid_path');
    const parts = value.replace(/\\/g, '/').split('/');
    if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('backup_invalid_path');
    return parts;
  }

  function resolvedInside(root, relative) {
    const target = path.resolve(root, ...safeRelativePath(relative));
    const rel = path.relative(path.resolve(root), target);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('backup_invalid_path');
    return target;
  }

  function wrapKey(key) {
    if (!encryptionAvailable()) throw new Error('backup_secure_storage_unavailable');
    const encrypted = safeStorage.encryptString(key.toString('base64'));
    if (!Buffer.isBuffer(encrypted) || encrypted.length < 1) throw new Error('backup_key_encryption_failed');
    return encrypted.toString('base64');
  }

  function unwrapKey(wrapped) {
    if (!encryptionAvailable()) throw new Error('backup_secure_storage_unavailable');
    const encrypted = Buffer.from(String(wrapped || ''), 'base64');
    if (!encrypted.length) throw new Error('backup_metadata_invalid');
    const decoded = Buffer.from(safeStorage.decryptString(encrypted), 'base64');
    if (decoded.length !== 32) throw new Error('backup_metadata_invalid');
    return decoded;
  }

  function metadataMac(metadata, key) {
    const { metadataHmac, ...unsigned } = metadata;
    return crypto.createHmac('sha256', key).update(JSON.stringify(unsigned)).digest('hex');
  }

  function encryptFile(input, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
  }

  function decryptFile(input, key) {
    if (!Buffer.isBuffer(input) || input.length < MAGIC.length + 12 + 16 || !input.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('backup_payload_invalid');
    const ivStart = MAGIC.length, tagStart = ivStart + 12, bodyStart = tagStart + 16;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, input.subarray(ivStart, tagStart));
    decipher.setAuthTag(input.subarray(tagStart, bodyStart));
    return Buffer.concat([decipher.update(input.subarray(bodyStart)), decipher.final()]);
  }

  function metadataPath(directory) { return path.join(directory, 'metadata.json'); }

  function readMetadata(directory) {
    const metadata = JSON.parse(fsImpl.readFileSync(metadataPath(directory), 'utf8'));
    if (metadata?.formatVersion !== FORMAT_VERSION || !SNAPSHOT_ID.test(String(metadata.snapshotId || '')) || !Array.isArray(metadata.files) || typeof metadata.wrappedKey !== 'string' || !/^[a-f0-9]{64}$/.test(String(metadata.metadataHmac || ''))) throw new Error('backup_metadata_invalid');
    const seen = new Set();
    for (const entry of metadata.files) {
      safeRelativePath(entry.path);
      if (seen.has(entry.path) || !/^payload\/\d{6}\.bin$/.test(String(entry.payload || '')) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(String(entry.sha256 || ''))) throw new Error('backup_metadata_invalid');
      seen.add(entry.path);
    }
    return metadata;
  }

  function verifySnapshotDirectory(directory) {
    const metadata = readMetadata(directory);
    const key = unwrapKey(metadata.wrappedKey);
    const expectedMac = Buffer.from(metadataMac(metadata, key), 'hex');
    const actualMac = Buffer.from(metadata.metadataHmac, 'hex');
    if (actualMac.length !== expectedMac.length || !crypto.timingSafeEqual(actualMac, expectedMac)) throw new Error('backup_integrity_check_failed');
    let totalBytes = 0;
    for (const entry of metadata.files) {
      const payloadPath = resolvedInside(directory, entry.payload);
      const clear = decryptFile(fsImpl.readFileSync(payloadPath), key);
      const hash = crypto.createHash('sha256').update(clear).digest('hex');
      if (clear.length !== entry.size || hash !== entry.sha256) throw new Error('backup_integrity_check_failed');
      totalBytes += clear.length;
    }
    if (metadata.fileCount !== metadata.files.length || metadata.totalBytes !== totalBytes) throw new Error('backup_metadata_invalid');
    return { metadata, key };
  }

  function listDirectories() {
    if (!fsImpl.existsSync(backupDir)) return [];
    return fsImpl.readdirSync(backupDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && SNAPSHOT_ID.test(entry.name))
      .map((entry) => path.join(backupDir, entry.name));
  }

  function snapshotPath(snapshotId) {
    if (!SNAPSHOT_ID.test(String(snapshotId || ''))) throw new Error('backup_not_found');
    return path.join(backupDir, snapshotId);
  }

  function inspectSnapshot(snapshotId) {
    try {
      const directory = snapshotPath(snapshotId);
      const { metadata } = verifySnapshotDirectory(directory);
      return { ok: true, ...metadata };
    } catch (error) { return { ok: false, error: error.message === 'backup_not_found' ? error.message : 'backup_invalid' }; }
  }

  function list() {
    return listDirectories().map((directory) => {
      const id = path.basename(directory), result = inspectSnapshot(id);
      return result.ok ? result : { snapshotId: id, ok: false, error: result.error };
    }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function prune(preserveIds = []) {
    const keep = new Set(preserveIds);
    const records = listDirectories().map((directory) => {
      try { return { directory, metadata: verifySnapshotDirectory(directory).metadata }; } catch { return null; }
    }).filter(Boolean).sort((a, b) => String(b.metadata.createdAt).localeCompare(String(a.metadata.createdAt)));
    let kept = 0;
    for (const record of records) {
      if (keep.has(record.metadata.snapshotId) || kept < Math.max(1, retain)) { kept++; continue; }
      fsImpl.rmSync(record.directory, { recursive: true, force: true });
    }
  }

  function createSnapshot({ reason = 'manual', fromVersion = '', toVersion = '', preserveSnapshotId = '' } = {}) {
    try {
      const files = walkFiles(dataDir);
      if (!files.length) return { ok: true, skipped: 'empty' };
      if (!encryptionAvailable()) throw new Error('backup_secure_storage_unavailable');
      fsImpl.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
      if (reason === 'version-update') {
        const existing = listDirectories().find((directory) => {
          try {
            const metadata = readMetadata(directory);
            return metadata.reason === reason && metadata.fromVersion === fromVersion && metadata.toVersion === toVersion && inspectSnapshot(metadata.snapshotId).ok;
          } catch { return false; }
        });
        if (existing) return { ok: true, skipped: 'already-created', snapshotId: path.basename(existing) };
      }
      const timestamp = new Date(now()).toISOString().replace(/\D/g, '').slice(0, 14);
      const snapshotId = `backup-${timestamp}-${crypto.randomBytes(4).toString('hex')}`;
      const stage = path.join(backupDir, `.${snapshotId}.partial`);
      const destination = snapshotPath(snapshotId);
      const key = crypto.randomBytes(32);
      const entries = [];
      let totalBytes = 0;
      try {
        fsImpl.mkdirSync(path.join(stage, 'payload'), { recursive: true, mode: 0o700 });
        for (let index = 0; index < files.length; index++) {
          const source = files[index], clear = fsImpl.readFileSync(source);
          const payload = `payload/${String(index).padStart(6, '0')}.bin`;
          fsImpl.writeFileSync(resolvedInside(stage, payload), encryptFile(clear, key), { mode: 0o600, flag: 'wx' });
          entries.push({ path: relativePath(dataDir, source), payload, size: clear.length, sha256: crypto.createHash('sha256').update(clear).digest('hex') });
          totalBytes += clear.length;
        }
        const metadata = {
          formatVersion: FORMAT_VERSION,
          snapshotId,
          createdAt: new Date(now()).toISOString(),
          reason,
          fromVersion: String(fromVersion || ''),
          toVersion: String(toVersion || ''),
          fileCount: entries.length,
          totalBytes,
          wrappedKey: wrapKey(key),
          files: entries
        };
        metadata.metadataHmac = metadataMac(metadata, key);
        fsImpl.writeFileSync(metadataPath(stage), JSON.stringify(metadata, null, 2), { mode: 0o600, flag: 'wx' });
        verifySnapshotDirectory(stage);
        fsImpl.renameSync(stage, destination);
        prune(preserveSnapshotId ? [preserveSnapshotId] : []);
        return { ok: true, snapshotId, createdAt: metadata.createdAt, fileCount: entries.length, totalBytes };
      } catch (error) {
        fsImpl.rmSync(stage, { recursive: true, force: true });
        throw error;
      }
    } catch (error) { return { ok: false, error: error.message || 'backup_failed' }; }
  }

  function inspectPath(selectedPath) {
    try {
      const candidate = path.resolve(selectedPath);
      const expectedParent = path.resolve(backupDir);
      if (path.dirname(candidate) !== expectedParent) return { ok: false, error: 'backup_not_found' };
      return inspectSnapshot(path.basename(candidate));
    } catch { return { ok: false, error: 'backup_not_found' }; }
  }

  function queueRestore(snapshotId) {
    const inspection = inspectSnapshot(snapshotId);
    if (!inspection.ok) return inspection;
    try {
      const temporary = `${restoreRequestPath}.${process.pid}.tmp`;
      fsImpl.writeFileSync(temporary, JSON.stringify({ formatVersion: FORMAT_VERSION, snapshotId, requestedAt: new Date(now()).toISOString() }), { mode: 0o600 });
      fsImpl.renameSync(temporary, restoreRequestPath);
      return { ok: true, snapshotId };
    } catch (error) { return { ok: false, error: error.message || 'restore_request_failed' }; }
  }

  function restoreSnapshot(snapshotId) {
    const snapshot = snapshotPath(snapshotId);
    const { metadata, key } = verifySnapshotDirectory(snapshot);
    const restoreStage = path.join(userDataDir, `.data-restore-${crypto.randomBytes(6).toString('hex')}`);
    fsImpl.mkdirSync(restoreStage, { recursive: true, mode: 0o700 });
    try {
      for (const entry of metadata.files) {
        const destination = resolvedInside(restoreStage, entry.path);
        fsImpl.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
        const clear = decryptFile(fsImpl.readFileSync(resolvedInside(snapshot, entry.payload)), key);
        fsImpl.writeFileSync(destination, clear, { mode: 0o600, flag: 'wx' });
      }
      const stagedFiles = walkFiles(restoreStage);
      if (stagedFiles.length !== metadata.fileCount) throw new Error('backup_integrity_check_failed');
      for (const file of stagedFiles) {
        const relative = relativePath(restoreStage, file);
        const entry = metadata.files.find((item) => item.path === relative);
        if (!entry || fsImpl.statSync(file).size !== entry.size || crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex') !== entry.sha256) throw new Error('backup_integrity_check_failed');
      }
      const preRestore = createSnapshot({ reason: 'pre-restore', fromVersion: '', toVersion: '', preserveSnapshotId: snapshotId });
      if (!preRestore.ok) throw new Error(`pre_restore_backup_failed:${preRestore.error}`);
      const previous = path.join(userDataDir, `.data-before-restore-${crypto.randomBytes(6).toString('hex')}`);
      let movedCurrent = false;
      try {
        if (fsImpl.existsSync(dataDir)) { fsImpl.renameSync(dataDir, previous); movedCurrent = true; }
        fsImpl.renameSync(restoreStage, dataDir);
      } catch (error) {
        if (movedCurrent && !fsImpl.existsSync(dataDir) && fsImpl.existsSync(previous)) {
          try { fsImpl.renameSync(previous, dataDir); }
          catch (rollbackError) {
            const fatal = new Error('restore_rollback_failed');
            fatal.cause = error; fatal.rollbackError = rollbackError; fatal.fatalRestore = true;
            throw fatal;
          }
        }
        throw error;
      }
      let cleanupWarning = false;
      if (movedCurrent) {
        try { fsImpl.rmSync(previous, { recursive: true, force: true }); } catch { cleanupWarning = true; }
      }
      return { ok: true, snapshotId, createdAt: metadata.createdAt, fileCount: metadata.fileCount, preRestoreSnapshotId: preRestore.snapshotId || null, cleanupWarning };
    } catch (error) {
      try { fsImpl.rmSync(restoreStage, { recursive: true, force: true }); } catch {}
      throw error;
    }
  }

  function processPendingRestore() {
    if (!fsImpl.existsSync(restoreRequestPath)) return null;
    let request;
    try {
      request = JSON.parse(fsImpl.readFileSync(restoreRequestPath, 'utf8'));
      if (request?.formatVersion !== FORMAT_VERSION || !SNAPSHOT_ID.test(String(request.snapshotId || ''))) throw new Error('restore_request_invalid');
      const result = restoreSnapshot(request.snapshotId);
      fsImpl.unlinkSync(restoreRequestPath);
      return result;
    } catch (error) {
      if (!error.fatalRestore) { try { fsImpl.unlinkSync(restoreRequestPath); } catch {} }
      return { ok: false, fatal: Boolean(error.fatalRestore), error: error.message || 'restore_failed' };
    }
  }

  return Object.freeze({ backupDir, hasData, createSnapshot, list, inspectPath, queueRestore, processPendingRestore });
}

module.exports = { createDataBackupManager, SNAPSHOT_ID, FORMAT_VERSION };
