'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { readJson, json, method } = require('../_http');
const { clientIp, checkLimits, setRetryAfter } = require('../_rate-limit');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

module.exports = async function poll(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const ip = clientIp(req);
  if (!ip) return json(res, 503, { error: 'account_service_not_configured' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const requestId = String(body.requestId || '');
  const verifier = String(body.verifier || '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(requestId) || !/^[0-9a-f]{64}$/.test(verifier)) return json(res, 400, { error: 'invalid_request' });
  const limits = await checkLimits([
    { scope: 'device_poll_ip', subject: ip, limit: 60, windowSeconds: 60 },
    { scope: 'device_poll_verifier', subject: verifier, limit: 40, windowSeconds: 60 }
  ]);
  if (!limits.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, 429, { error: 'try_again_later' }); }

  const found = await db.call(`/rest/v1/desktop_link_requests?id=eq.${encodeURIComponent(requestId)}&select=id,status,verifier_sha256,expires_at`, { service: true });
  const record = Array.isArray(found.data) ? found.data[0] : null;
  if (!found.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!record || record.verifier_sha256 !== sha256(verifier)) return json(res, 404, { error: 'link_request_not_found' });
  if (Date.parse(record.expires_at) <= Date.now()) return json(res, 200, { status: 'expired' });
  if (record.status === 'pending') return json(res, 200, { status: 'pending' });
  if (record.status === 'consumed' || record.status === 'cancelled') return json(res, 200, { status: record.status });
  if (record.status !== 'approved') return json(res, 503, { error: 'link_state_unavailable' });

  const credential = crypto.randomBytes(32).toString('base64url');
  const completed = await db.call('/rest/v1/rpc/complete_desktop_link', {
    method: 'POST', service: true,
    body: { p_request_id: requestId, p_verifier_sha256: sha256(verifier), p_credential_sha256: sha256(credential) }
  });
  const result = Array.isArray(completed.data) ? completed.data[0] : null;
  if (!completed.ok) return json(res, 503, { error: 'could_not_complete_link' });
  if (!result) return json(res, 200, { status: 'consumed' });
  return json(res, 200, {
    status: 'linked', installationId: result.installation_id,
    operatorId: result.operator_user_id, desktopCredential: credential
  });
};

module.exports._test = { sha256 };
