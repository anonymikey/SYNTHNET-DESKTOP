'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { readJson, json, method } = require('../_http');
const { clientIp, checkLimits, setRetryAfter } = require('../_rate-limit');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function pairingCode() {
  const bytes = crypto.randomBytes(12);
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

module.exports = async function start(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const verifier = String(body.verifier || '').toLowerCase();
  const displayName = String(body.displayName || '').trim();
  if (!/^[0-9a-f]{64}$/.test(verifier) || !displayName || displayName.length > 80 || /[\x00-\x1f\x7f]/.test(displayName))
    return json(res, 400, { error: 'invalid_request' });
  const ip = clientIp(req);
  if (!ip) return json(res, 503, { error: 'account_service_not_configured' });
  const limits = await checkLimits([
    { scope: 'device_start_ip', subject: ip, limit: 20, windowSeconds: 3600 },
    { scope: 'device_start_verifier', subject: verifier, limit: 5, windowSeconds: 900 }
  ]);
  if (!limits.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, 429, { error: 'try_again_later' }); }

  const id = crypto.randomUUID();
  const code = pairingCode();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const saved = await db.call('/rest/v1/rpc/create_operator_device_link_request', {
    method: 'POST', service: true,
    body: { p_id: id, p_pairing_code_hash: sha256(code), p_verifier_hash: sha256(verifier), p_display_name: displayName, p_expires_at: expiresAt }
  });
  if (!saved.ok) return json(res, 503, { error: 'could_not_start_link' });
  const site = String(process.env.SITE_URL || 'https://synthnetdesktop.anonymiketech.space').replace(/\/+$/, '');
  return json(res, 201, { requestId: id, pairingCode: code, expiresAt, approvalUrl: `${site}/account` });
};

module.exports._test = { pairingCode, sha256 };
