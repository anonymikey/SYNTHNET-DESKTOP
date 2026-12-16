'use strict';
const db = require('../_supabase');
const { readJson, json, method } = require('../_http');

module.exports = async function refresh(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready()) return json(res, 503, { error: 'account_service_not_configured' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const refreshToken = String(body.refreshToken || '').trim();
  if (!/^[A-Za-z0-9._~-]{20,4096}$/.test(refreshToken)) return json(res, 400, { error: 'invalid_session' });
  const result = await db.call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
  if (!result.ok || !result.data?.access_token || !result.data?.refresh_token || !result.data?.user?.id)
    return json(res, 401, { error: 'session_expired' });
  return json(res, 200, {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token,
    expiresIn: Number(result.data.expires_in) || 3600,
    user: { id: result.data.user.id, email: String(result.data.user.email || '') }
  });
};
