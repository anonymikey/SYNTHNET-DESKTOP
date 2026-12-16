'use strict';

async function readJson(req, maxBytes = 8192) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body) > maxBytes) throw new Error('body_too_large');
    return JSON.parse(req.body || '{}');
  }
  let raw = '';
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    if (Buffer.byteLength(raw) > maxBytes) throw new Error('body_too_large');
  }
  return JSON.parse(raw || '{}');
}

function json(res, status, body) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  return res.status(status).json(body);
}

function method(res, allowed) {
  res.setHeader('Allow', allowed);
  return json(res, 405, { error: 'method_not_allowed' });
}

function bearer(req) {
  const value = String(req.headers?.authorization || '');
  const match = /^Bearer\s+([A-Za-z0-9._~-]{20,8192})$/i.exec(value);
  return match ? match[1] : '';
}

module.exports = { readJson, json, method, bearer };
