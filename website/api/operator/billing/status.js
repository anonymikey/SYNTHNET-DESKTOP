'use strict';
const db = require('../_supabase');
const { json, method, bearer } = require('../_http');
const paystack = require('./_paystack');
const courtney = require('./_courtney-operator');

module.exports = async function status(req, res) {
  if (req.method !== 'GET') return method(res, 'GET');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const user = await db.verifyUser(bearer(req));
  if (!user || !/^[0-9a-f-]{36}$/i.test(user.id)) return json(res, 401, { error: 'sign_in_required' });
  const result = await db.call(`/rest/v1/operator_subscriptions?operator_user_id=eq.${encodeURIComponent(user.id)}&service_code=eq.courtney_access&select=billing_interval,status,current_period_start,current_period_end,offline_grace_until,updated_at&order=updated_at.desc&limit=1`, { service: true });
  if (!result.ok || !Array.isArray(result.data)) return json(res, 503, { error: 'could_not_load_subscription' });
  const row = result.data[0];
  return json(res, 200, {
    subscription: row ? {
      service: 'courtney_access', billingInterval: row.billing_interval, status: row.status,
      currentPeriodStart: row.current_period_start, currentPeriodEnd: row.current_period_end,
      offlineGraceUntil: row.offline_grace_until
    } : null,
    providers: { courtneytech: courtney.enabled(), paystack: paystack.enabled() }
  });
};
