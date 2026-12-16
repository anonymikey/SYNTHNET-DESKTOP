'use strict';
const db = require('../_supabase');
const { json, method, bearer } = require('../_http');

module.exports = async function session(req, res) {
  if (req.method !== 'GET') return method(res, 'GET');
  if (!db.ready()) return json(res, 503, { error: 'account_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user) return json(res, 401, { error: 'sign_in_required' });
  return json(res, 200, { user });
};
