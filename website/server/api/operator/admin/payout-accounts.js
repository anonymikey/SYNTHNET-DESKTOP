'use strict';

const db = require('../_supabase');
const { readJson, json, method, bearer } = require('../_http');
const security = require('../_payout-security');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function adminUser(req) {
  const token = bearer(req);
  if (!token) return { error: 'sign_in_required' };
  const user = await db.verifyUser(token);
  if (!user || !UUID_RE.test(user.id)) return { error: 'sign_in_required' };
  if (!process.env.OPERATOR_ADMIN_EMAILS) return { error: 'operator_admin_not_configured', status: 503 };
  if (!security.isAdmin(user.email)) return { error: 'operator_admin_required', status: 403 };
  return { user };
}

function maskedLabel(accountType, maskedIdentifier) {
  const label = accountType === 'till' ? 'M-Pesa till' : accountType === 'paybill' ? 'Paybill' : 'Bank account';
  return `${label} ${maskedIdentifier}`;
}

module.exports = async function adminPayoutAccounts(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return method(res, 'GET, POST');
  if (!db.ready({ service: true })) return json(res, 503, { error: 'account_service_not_configured' });
  const auth = await adminUser(req);
  if (auth.error) return json(res, auth.status || 401, { error: auth.error });

  if (req.method === 'GET') {
    if (!security.encryptionKey()) return json(res, 503, { error: 'payout_encryption_not_configured' });
    const result = await db.call('/rest/v1/operator_payout_account_requests?status=eq.pending&select=id,operator_user_id,account_type,masked_identifier,details_ciphertext,details_nonce,details_tag,created_at&order=created_at.asc&limit=50', { service: true });
    if (!result.ok || !Array.isArray(result.data)) return json(res, 503, { error: 'could_not_load_payout_requests' });
    try {
      const requests = result.data.map((row) => {
        const details = security.decryptDetails(row.operator_user_id, row.id, row);
        return {
          id: row.id, operatorUserId: row.operator_user_id, operatorEmail: details.operatorEmail,
          accountType: row.account_type, maskedIdentifier: row.masked_identifier,
          details: Object.fromEntries(Object.entries(details).filter(([key]) => key !== 'operatorEmail')),
          createdAt: row.created_at
        };
      });
      return json(res, 200, { requests });
    } catch {
      return json(res, 503, { error: 'could_not_decrypt_payout_requests' });
    }
  }

  let body;
  try { body = await readJson(req, 4096); }
  catch (error) { return json(res, error.message === 'body_too_large' ? 413 : 400, { error: error.message === 'body_too_large' ? 'request_too_large' : 'invalid_json' }); }
  const requestId = String(body.requestId || '');
  const action = String(body.action || '');
  if (!UUID_RE.test(requestId) || !['approve', 'reject'].includes(action)) return json(res, 400, { error: 'invalid_payout_review' });
  const reviewNote = String(body.reviewNote || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  let paymentAccountId = null;
  let displayLabel = null;
  if (action === 'approve') {
    const rawId = String(body.paymentAccountId || '');
    if (body.confirmCourtneySetup !== true || !/^\d{1,19}$/.test(rawId)) return json(res, 400, { error: 'confirm_courtney_account_setup' });
    try { paymentAccountId = BigInt(rawId); } catch { return json(res, 400, { error: 'invalid_payment_account_id' }); }
    if (paymentAccountId <= 0n || paymentAccountId > 9223372036854775807n) return json(res, 400, { error: 'invalid_payment_account_id' });
    paymentAccountId = paymentAccountId.toString();
    const pending = await db.call(`/rest/v1/operator_payout_account_requests?id=eq.${encodeURIComponent(requestId)}&status=eq.pending&select=account_type,masked_identifier&limit=1`, { service: true });
    if (!pending.ok) return json(res, 503, { error: 'could_not_load_payout_request' });
    if (!Array.isArray(pending.data) || !pending.data[0]) return json(res, 404, { error: 'payout_request_not_pending' });
    displayLabel = maskedLabel(pending.data[0].account_type, pending.data[0].masked_identifier);
  }

  const result = await db.call('/rest/v1/rpc/review_operator_payout_account_request', {
    method: 'POST', service: true,
    body: {
      p_request_id: requestId, p_admin_user_id: auth.user.id, p_approve: action === 'approve',
      p_payment_account_id: paymentAccountId, p_masked_label: displayLabel, p_review_note: reviewNote || null
    }
  });
  if (!result.ok) {
    const message = String(result.data?.message || '');
    if (result.status === 409 || result.data?.code === '23505' || /already exists|duplicate key/i.test(message)) return json(res, 409, { error: 'payment_account_id_already_mapped' });
    if (/not pending/i.test(message)) return json(res, 409, { error: 'payout_request_not_pending' });
    return json(res, 503, { error: 'could_not_review_payout_request' });
  }
  return json(res, 200, { ok: true, status: action === 'approve' ? 'approved' : 'rejected' });
};

module.exports.config = { api: { bodyParser: { sizeLimit: '8kb' } } };
module.exports._test = { adminUser, maskedLabel, UUID_RE };
