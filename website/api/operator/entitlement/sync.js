'use strict';
const crypto = require('node:crypto');
const db = require('../_supabase');
const { json, method, bearer } = require('../_http');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const b64url = (value) => Buffer.from(value).toString('base64url');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function signEntitlement(claims, privateKey) {
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: 'operator-entitlement-v1' }));
  const payload = b64url(JSON.stringify(claims));
  const input = `${header}.${payload}`;
  const signature = crypto.sign(null, Buffer.from(input), privateKey).toString('base64url');
  return `${input}.${signature}`;
}

module.exports = async function syncEntitlement(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const credential = bearer(req);
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) return json(res, 401, { error: 'sign_in_required' });
  let privateKey;
  try { privateKey = crypto.createPrivateKey(String(process.env.OPERATOR_ENTITLEMENT_PRIVATE_KEY || '')); }
  catch { return json(res, 503, { error: 'entitlement_signing_not_configured' }); }
  if (privateKey.asymmetricKeyType !== 'ed25519') return json(res, 503, { error: 'entitlement_signing_not_configured' });

  const installationResult = await db.call(
    `/rest/v1/operator_installations?credential_sha256=eq.${sha256(credential)}&revoked_at=is.null&select=id,operator_user_id&limit=1`,
    { service: true }
  );
  if (!installationResult.ok || !Array.isArray(installationResult.data)) return json(res, 503, { error: 'could_not_load_installation' });
  const installation = installationResult.data[0];
  if (!installation || !UUID_RE.test(String(installation.id)) || !UUID_RE.test(String(installation.operator_user_id)))
    return json(res, 401, { error: 'installation_not_active' });

  const subscriptionResult = await db.call(
    `/rest/v1/operator_subscriptions?operator_user_id=eq.${encodeURIComponent(installation.operator_user_id)}&service_code=eq.courtney_access&select=billing_interval,status,current_period_start,current_period_end,offline_grace_until&order=updated_at.desc&limit=1`,
    { service: true }
  );
  if (!subscriptionResult.ok || !Array.isArray(subscriptionResult.data)) return json(res, 503, { error: 'could_not_load_entitlement' });

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const row = subscriptionResult.data[0] || null;
  const periodEndMs = row?.current_period_end ? Date.parse(row.current_period_end) : NaN;
  const graceMs = row?.offline_grace_until ? Date.parse(row.offline_grace_until) : NaN;
  const isActive = row?.status === 'active' && Number.isFinite(periodEndMs) && periodEndMs > nowMs;
  const status = isActive ? 'active' : row ? 'inactive' : 'none';
  const claims = {
    iss: 'synthnet-account', aud: 'synthnet-desktop',
    sub: installation.operator_user_id, installationId: installation.id,
    service: 'courtney_access', status,
    billingInterval: row?.billing_interval || null,
    currentPeriodStart: row?.current_period_start || null,
    currentPeriodEnd: row?.current_period_end || null,
    offlineGraceUntil: Number.isFinite(graceMs) ? new Date(graceMs).toISOString() : null,
    serverTime: now,
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor((Number.isFinite(graceMs) && graceMs > nowMs ? graceMs : nowMs + 5 * 60_000) / 1000)
  };
  let token;
  try { token = signEntitlement(claims, privateKey); }
  catch { return json(res, 503, { error: 'entitlement_signing_not_configured' }); }

  await db.call(`/rest/v1/operator_installations?id=eq.${encodeURIComponent(installation.id)}&revoked_at=is.null`, {
    method: 'PATCH', service: true, prefer: 'return=minimal', body: { last_seen_at: now }
  });
  return json(res, 200, { token });
};
module.exports._test = { signEntitlement, sha256 };
