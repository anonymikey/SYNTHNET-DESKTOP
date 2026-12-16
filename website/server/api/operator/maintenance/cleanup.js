'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { json, method } = require('../_http');

function authorized(req) {
  const secret = String(process.env.CRON_SECRET || '');
  const header = String(req.headers?.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!secret || !match) return false;
  const expected = Buffer.from(secret);
  const received = Buffer.from(match[1]);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

module.exports = async function cleanup(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return method(res, 'GET, POST');
  if (!authorized(req)) return json(res, 401, { error: 'not_authorized' });
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const result = await db.call('/rest/v1/rpc/cleanup_operator_abuse_data', {
    method: 'POST', service: true, body: { p_batch_size: 500 }
  });
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!result.ok || !row) return json(res, 503, { error: 'cleanup_unavailable' });
  return json(res, 200, {
    ok: true,
    deletedPairingRequests: Number(row.deleted_pairing_requests) || 0,
    deletedRateLimitBuckets: Number(row.deleted_rate_limit_buckets) || 0
  });
};
