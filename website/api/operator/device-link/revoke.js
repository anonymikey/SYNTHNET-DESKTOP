'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
module.exports = async function revokeDevice(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const credential = bearer(req);
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) return json(res, 401, { error: 'sign_in_required' });
  let body;
  try { body = await readJson(req); } catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { error: e.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const id = String(body.installationId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return json(res, 400, { error: 'invalid_installation' });
  const credentialHash = sha256(credential);
  const query = `/rest/v1/operator_installations?id=eq.${encodeURIComponent(id)}&credential_sha256=eq.${credentialHash}&revoked_at=is.null&select=id`;
  const found = await db.call(query, { service: true });
  if (!found.ok) return json(res, 503, { error: 'could_not_revoke_installation' });
  if (!Array.isArray(found.data) || !found.data.length) return json(res, 200, { ok: true });
  const revoked = await db.call(`/rest/v1/operator_installations?id=eq.${encodeURIComponent(id)}&credential_sha256=eq.${credentialHash}&revoked_at=is.null`, {
    method: 'PATCH', service: true, prefer: 'return=minimal', body: { revoked_at: new Date().toISOString() }
  });
  if (!revoked.ok) return json(res, 503, { error: 'could_not_revoke_installation' });
  return json(res, 200, { ok: true });
};
module.exports._test = { sha256 };
