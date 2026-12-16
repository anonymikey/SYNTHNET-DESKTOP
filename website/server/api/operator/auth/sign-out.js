'use strict';
const db = require('../_supabase');
const { json, method, bearer } = require('../_http');

module.exports = async function signOut(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready()) return json(res, 503, { error: 'account_service_not_configured' });
  const token = bearer(req);
  if (token) await db.call('/auth/v1/logout', { method: 'POST', accessToken: token });
  return json(res, 200, { ok: true });
};
