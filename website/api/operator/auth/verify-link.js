'use strict';
const db = require('../_supabase');
const { readJson, json, method } = require('../_http');
const { clientIp, checkLimits, setRetryAfter } = require('../_rate-limit');

module.exports = async function verifyLink(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const ip = clientIp(req);
  if (!ip) return json(res, 503, { error: 'account_service_not_configured' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const tokenHash = String(body.tokenHash || '').trim();
  const type = String(body.type || 'magiclink');
  if (!/^[A-Za-z0-9_-]{20,512}$/.test(tokenHash) || !['magiclink', 'email', 'signup'].includes(type)) return json(res, 400, { error: 'invalid_sign_in_link' });
  const limits = await checkLimits([
    { scope: 'auth_verify_ip', subject: ip, limit: 60, windowSeconds: 3600 },
    { scope: 'auth_verify_token', subject: tokenHash, limit: 5, windowSeconds: 600 }
  ]);
  if (!limits.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!limits.allowed) { setRetryAfter(res, limits.retryAfter); return json(res, 429, { error: 'try_again_later' }); }
  const result = await db.call('/auth/v1/verify', { method: 'POST', body: { token_hash: tokenHash, type } });
  if (!result.ok || !result.data?.access_token || !result.data?.refresh_token || !result.data?.user?.id)
    return json(res, 401, { error: 'sign_in_link_expired_or_invalid' });
  return json(res, 200, {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token,
    expiresIn: Number(result.data.expires_in) || 3600,
    user: { id: result.data.user.id, email: String(result.data.user.email || '') }
  });
};
