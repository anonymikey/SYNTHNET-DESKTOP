'use strict';
const db = require('../_supabase');
const { readJson, json, method } = require('../_http');
const { clientIp, checkLimits, setRetryAfter } = require('../_rate-limit');

const genericResponse = (res) => json(res, 200, { ok: true, message: 'If this address can receive SYNTHNET sign-in mail, a secure link will arrive shortly.' });

module.exports = async function requestLink(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const ip = clientIp(req);
  if (!ip) return json(res, 503, { error: 'account_service_not_configured' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'enter_valid_email' });
  const ipLimit = await checkLimits([{ scope: 'auth_link_ip', subject: ip, limit: 20, windowSeconds: 3600 }]);
  if (!ipLimit.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!ipLimit.allowed) { setRetryAfter(res, ipLimit.retryAfter); return json(res, 429, { error: 'try_again_later' }); }
  const emailLimit = await checkLimits([
    { scope: 'auth_link_email', subject: email, limit: 3, windowSeconds: 900 },
    { scope: 'auth_link_email_day', subject: email, limit: 10, windowSeconds: 86400 }
  ]);
  if (!emailLimit.ok) return json(res, 503, { error: 'account_service_unavailable' });
  if (!emailLimit.allowed) return genericResponse(res);
  let site;
  try { site = new URL(process.env.SITE_URL || 'https://synthnetdesktop.anonymiketech.space'); } catch { return json(res, 503, { error: 'account_service_not_configured' }); }
  if (site.protocol !== 'https:' || /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i.test(site.hostname)) site = new URL('https://synthnetdesktop.anonymiketech.space');
  const redirectTo = `${site.origin}/account`;
  const result = await db.call(`/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
    method: 'POST', body: { email, create_user: true }
  });
  if (!result.ok) return result.status === 429 ? genericResponse(res) : json(res, 502, { error: 'could_not_send_sign_in_link' });
  return genericResponse(res);
};
