'use strict';
const { readJson, json, method } = require('../../_http');
const transactions = require('../_transactions');
module.exports = async function fulfill(req, res) {
  if (req.method !== 'POST') return method(res, 'POST');
  let input;
  try { input = await readJson(req, 2048); } catch { return json(res, 400, { error: 'invalid_request' }); }
  try {
    const result = await transactions.acknowledgeFulfillment(req, input || {});
    return json(res, result.status, result.body);
  } catch { return json(res, 503, { error: 'managed_service_unavailable' }); }
};
