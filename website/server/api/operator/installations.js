'use strict';
const db = require('./_supabase');
const { json, method, bearer } = require('./_http');

module.exports = async function installations(req, res) {
  if (req.method !== 'GET') return method(res, 'GET');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  const result = await db.call(`/rest/v1/operator_installations?operator_user_id=eq.${encodeURIComponent(user.id)}&select=id,display_name,created_at,revoked_at&order=created_at.desc`, { service: true });
  if (!result.ok || !Array.isArray(result.data)) return json(res, 503, { error: 'could_not_load_installations' });
  const installations = result.data.map((row) => ({ id: String(row.id), displayName: String(row.display_name || ''), createdAt: String(row.created_at || ''), revoked: !!row.revoked_at }));
  return json(res, 200, { installations });
};
