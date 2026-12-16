'use strict';
const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');

module.exports = async function revokeInstallation(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const id = String(body.installationId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return json(res, 400, { error: 'invalid_installation' });
  const result = await db.call(`/rest/v1/operator_installations?id=eq.${encodeURIComponent(id)}&operator_user_id=eq.${encodeURIComponent(user.id)}&revoked_at=is.null`, {
    method: 'PATCH', service: true, prefer: 'return=minimal', body: { revoked_at: new Date().toISOString() }
  });
  if (!result.ok) return json(res, 503, { error: 'could_not_revoke_installation' });
  return json(res, 200, { ok: true });
};
