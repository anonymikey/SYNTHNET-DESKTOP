'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');
const { clientIp, checkLimits, setRetryAfter } = require('../_rate-limit');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

module.exports = async function approve(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const token = bearer(req);
  if (!token) return json(res, 401, { error: 'sign_in_required' });
  const user = await db.verifyUser(token);
  if (!user) return json(res, 401, { error: 'sign_in_required' });
  const ip = clientIp(req);
  if (!ip) return json(res, 503, { error: 'account_service_not_configured' });
  const limits = await checkLimits([
    { scope: 'device_approve_ip', subject: ip, limit: 30, windowSeconds: 3600 },
    { scope: 'device_approve_user', subject: user.id, limit: 12, windowSeconds: 900 }
  ]);
  if (!limits.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, 429, { error: 'try_again_later' }); }
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const code = String(body.pairingCode || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-HJ-NP-Z2-9]{12}$/.test(code)) return json(res, 400, { error: 'invalid_or_expired_code' });

  const now = new Date().toISOString();
  const path = `/rest/v1/desktop_link_requests?pairing_code_sha256=eq.${sha256(code)}&status=eq.pending&expires_at=gt.${encodeURIComponent(now)}`;
  const updated = await db.call(path, {
    method: 'PATCH', service: true, prefer: 'return=representation',
    body: { status: 'approved', approved_operator_user_id: user.id, approved_at: now }
  });
  const request = Array.isArray(updated.data) ? updated.data[0] : null;
  if (!updated.ok || !request) return json(res, updated.ok ? 404 : 503, { error: updated.ok ? 'invalid_or_expired_code' : 'could_not_approve_device' });
  return json(res, 200, { ok: true, displayName: request.display_name });
};

module.exports._test = { sha256 };
