'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PUBLIC_KEY = fs.readFileSync(path.join(__dirname, 'operator-entitlement-public-key.pem'), 'utf8');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const b64urlDecode = (value) => Buffer.from(value, 'base64url');

function verifyEntitlementToken(token, {
  publicKey = PUBLIC_KEY,
  now = Date.now(),
  expectedInstallationId,
  expectedOperatorId
} = {}) {
  if (typeof token !== 'string' || token.length > 8192) throw new Error('invalid_entitlement_token');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('invalid_entitlement_token');
  let header, claims;
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8'));
    claims = JSON.parse(b64urlDecode(parts[1]).toString('utf8'));
  } catch { throw new Error('invalid_entitlement_token'); }
  if (header?.alg !== 'EdDSA' || header?.typ !== 'JWT' || header?.kid !== 'operator-entitlement-v1') throw new Error('invalid_entitlement_token');
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, b64urlDecode(parts[2])); } catch {}
  if (!valid) throw new Error('invalid_entitlement_signature');
  const iatMs = Number(claims.iat) * 1000;
  const expMs = Number(claims.exp) * 1000;
  const serverMs = Date.parse(claims.serverTime);
  if (claims.iss !== 'synthnet-account' || claims.aud !== 'synthnet-desktop' || claims.service !== 'courtney_access' ||
      !UUID_RE.test(String(claims.sub || '')) || !UUID_RE.test(String(claims.installationId || '')) ||
      !['active', 'inactive', 'none'].includes(claims.status) || !Number.isFinite(iatMs) || !Number.isFinite(expMs) ||
      !Number.isFinite(serverMs) || iatMs > now + 5 * 60_000 || expMs <= now || Math.abs(serverMs - iatMs) > 5 * 60_000 ||
      (expectedInstallationId && claims.installationId !== expectedInstallationId) ||
      (expectedOperatorId && claims.sub !== expectedOperatorId)) throw new Error('invalid_entitlement_claims');
  if (claims.currentPeriodEnd !== null && claims.currentPeriodEnd !== undefined && !Number.isFinite(Date.parse(claims.currentPeriodEnd))) throw new Error('invalid_entitlement_claims');
  if (claims.offlineGraceUntil !== null && claims.offlineGraceUntil !== undefined && !Number.isFinite(Date.parse(claims.offlineGraceUntil))) throw new Error('invalid_entitlement_claims');
  return Object.freeze({ ...claims, _verified: true });
}

function canStartManagedTransaction(entitlement, { online, now = Date.now() } = {}) {
  if (online !== true || !entitlement?._verified || entitlement.status !== 'active') return false;
  const end = Date.parse(entitlement.currentPeriodEnd || '');
  return Number.isFinite(end) && now < end;
}

function canFinishPendingManagedTransaction(entitlement, { online, createdAt, now = Date.now() } = {}) {
  if (!entitlement?._verified || !Number.isFinite(Date.parse(createdAt || ''))) return false;
  const started = Date.parse(createdAt);
  const periodStart = Date.parse(entitlement.currentPeriodStart || '');
  const periodEnd = Date.parse(entitlement.currentPeriodEnd || '');
  const syncedAt = Number(entitlement.iat) * 1000;
  const graceEnd = Date.parse(entitlement.offlineGraceUntil || '');
  const periodValid = Number.isFinite(periodStart) && Number.isFinite(periodEnd) &&
    started >= periodStart && started < periodEnd && started <= syncedAt && started <= now;
  if (!periodValid || !['active', 'inactive'].includes(entitlement.status)) return false;
  if (online === true) return true;
  return online === false && Number.isFinite(graceEnd) && now <= graceEnd &&
    graceEnd <= Number(entitlement.exp) * 1000;
}

module.exports = { verifyEntitlementToken, canStartManagedTransaction, canFinishPendingManagedTransaction, PUBLIC_KEY };
