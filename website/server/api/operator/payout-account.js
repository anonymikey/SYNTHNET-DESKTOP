'use strict';

const crypto = require('node:crypto');
const db = require('./_supabase');
const { readJson, json, method, bearer } = require('./_http');
const security = require('./_payout-security');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NOTICE_VERSION = 'payout-setup-v1';

async function signedIn(req) {
  const token = bearer(req);
  if (!token) return null;
  const user = await db.verifyUser(token);
  return user && UUID_RE.test(user.id) ? user : null;
}

module.exports = async function payoutAccount(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return method(res, 'GET, POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const accessToken = bearer(req);
  const user = await signedIn(req);
  if (!user) return json(res, 401, { error: 'sign_in_required' });

  if (req.method === 'GET') {
    const [requestResult, mappingResult] = await Promise.all([
      db.call(`/rest/v1/operator_payout_account_requests?operator_user_id=eq.${encodeURIComponent(user.id)}&select=id,account_type,masked_identifier,status,review_note,created_at,updated_at&order=created_at.desc&limit=1`, { service: true }),
      db.call(`/rest/v1/operator_payout_account_mappings?operator_user_id=eq.${encodeURIComponent(user.id)}&status=eq.active&select=account_type,masked_label,activated_at&limit=1`, { service: true })
    ]);
    if (!requestResult.ok || !Array.isArray(requestResult.data) || !mappingResult.ok || !Array.isArray(mappingResult.data)) {
      return json(res, 503, { error: 'could_not_load_payout_setup' });
    }
    const request = requestResult.data[0];
    const mapping = mappingResult.data[0];
    return json(res, 200, {
      request: request ? {
        id: request.id, accountType: request.account_type, maskedIdentifier: request.masked_identifier,
        status: request.status, reviewNote: request.review_note || '', createdAt: request.created_at, updatedAt: request.updated_at
      } : null,
      mapping: mapping ? { configured: true, accountType: mapping.account_type, maskedLabel: mapping.masked_label, activatedAt: mapping.activated_at } : { configured: false }
    });
  }

  if (!security.encryptionKey()) return json(res, 503, { error: 'payout_encryption_not_configured' });
  let body;
  try { body = await readJson(req, 4096); }
  catch (error) { return json(res, error.message === 'body_too_large' ? 413 : 400, { error: error.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  if (body.dataUseAcknowledged !== true) return json(res, 400, { error: 'data_use_acknowledgement_required' });
  if (body.noticeVersion !== NOTICE_VERSION) return json(res, 400, { error: 'notice_version_not_supported' });
  const normalized = security.normalizeSubmission(body, user.email);
  if (normalized.error) return json(res, 400, { error: normalized.error });

  const requestId = crypto.randomUUID();
  let encrypted;
  try { encrypted = security.encryptDetails(user.id, requestId, normalized.details); }
  catch { return json(res, 503, { error: 'payout_encryption_not_configured' }); }
  const created = await db.call('/rest/v1/rpc/create_operator_payout_account_request', {
    method: 'POST', accessToken, service: false,
    body: {
      p_id: requestId, p_operator_user_id: user.id, p_account_type: normalized.accountType,
      p_masked_identifier: normalized.maskedIdentifier,
      p_details_ciphertext: encrypted.details_ciphertext,
      p_details_nonce: encrypted.details_nonce,
      p_details_tag: encrypted.details_tag,
      p_notice_version: NOTICE_VERSION,
      p_data_use_acknowledged: body.dataUseAcknowledged === true
    }
  });
  if (!created.ok) {
    const message = String(created.data?.message || '');
    if (/operator identity mismatch/i.test(message)) return json(res, 403, { error: 'operator_identity_mismatch' });
    if (created.status === 409 || created.data?.code === '23505') return json(res, 409, { error: 'payout_request_already_pending' });
    if (/active Courtney access required/i.test(message)) return json(res, 403, { error: 'active_courtney_subscription_required' });
    return json(res, 503, { error: 'could_not_submit_payout_request' });
  }
  return json(res, 201, { request: { id: requestId, status: 'pending', accountType: normalized.accountType, maskedIdentifier: normalized.maskedIdentifier } });
};

module.exports.config = { api: { bodyParser: { sizeLimit: '8kb' } } };
module.exports._test = { signedIn, UUID_RE, NOTICE_VERSION };
