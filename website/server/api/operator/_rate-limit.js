'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const db = require('./_supabase');

function clientIp(req) {
  const vercelIp = String(req?.headers?.['x-vercel-forwarded-for'] || '').split(',')[0].trim();
  const raw = vercelIp || (process.env.NODE_ENV === 'production' ? '' : String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim());
  if (!raw || raw.length > 64 || net.isIP(raw) === 0) return '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function subjectHash(scope, value) {
  const key = db.config().serviceKey;
  if (!key || !scope || !value) return '';
  return crypto.createHmac('sha256', key).update(`${scope}\0${String(value).trim().toLowerCase()}`).digest('hex');
}

async function checkLimits(limits) {
  if (!Array.isArray(limits) || !limits.length || !db.ready({ service: true })) return { ok: false, allowed: false, retryAfter: 60 };
  const results = await Promise.all(limits.map(async ({ scope, subject, limit, windowSeconds }) => {
    const hash = subjectHash(scope, subject);
    if (!hash) return { ok: false, allowed: false, retry_after_seconds: 60 };
    const response = await db.call('/rest/v1/rpc/consume_operator_api_rate_limit', {
      method: 'POST', service: true,
      body: { p_scope: scope, p_subject_hash: hash, p_limit: limit, p_window_seconds: windowSeconds }
    });
    const row = Array.isArray(response.data) ? response.data[0] : response.data;
    return response.ok && row && typeof row.allowed === 'boolean'
      ? { ok: true, allowed: row.allowed, retry_after_seconds: Number(row.retry_after_seconds) || 1 }
      : { ok: false, allowed: false, retry_after_seconds: 60 };
  }));
  const failure = results.find((result) => !result.ok);
  if (failure) return { ok: false, allowed: false, retryAfter: Math.max(1, failure.retry_after_seconds) };
  const denied = results.filter((result) => !result.allowed);
  return { ok: true, allowed: denied.length === 0, retryAfter: Math.max(1, ...denied.map((item) => item.retry_after_seconds)) };
}

function setRetryAfter(res, seconds) {
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(seconds || 1))));
}

module.exports = { clientIp, subjectHash, checkLimits, setRetryAfter };
