'use strict';

const db = require('../_supabase');
const { json, method, bearer } = require('../_http');
const security = require('../_payout-security');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Owner-only gate for the email template builder. The templates themselves live
// in the browser and are pasted into the Supabase dashboard; nothing is stored
// on the server.
module.exports = async function adminEmailTemplates(req, res) {
  if (req.method !== 'GET') return method(res, 'GET');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const token = bearer(req);
  if (!token) return json(res, 401, { error: 'sign_in_required' });
  const user = await db.verifyUser(token);
  if (!user || !UUID_RE.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  if (!process.env.OPERATOR_ADMIN_EMAILS) return json(res, 503, { error: 'operator_admin_not_configured' });
  if (!security.isAdmin(user.email)) return json(res, 403, { error: 'operator_admin_required' });
  return json(res, 200, { ok: true });
};
