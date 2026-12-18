'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const router = require('../api');

function responseRecorder() {
  return {
    headers: {}, statusCode: 200,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('Vercel deploys one API function and route modules stay outside api/', () => {
  const apiDir = path.join(__dirname, '..', 'api');
  const files = fs.readdirSync(apiDir).filter((name) => name.endsWith('.js'));
  assert.deepEqual(files, ['index.js']);
  assert.equal(router.config.api.bodyParser, false);
  assert.equal(router._test.routes.length, 30);
  assert.ok(router._test.routes.includes('operator/billing/courtney/checkout'));
  assert.ok(router._test.routes.includes('operator/maintenance/cleanup'));
});

test('shared API router dispatches the public status endpoint without changing its response', async () => {
  const res = responseRecorder();
  await router({ method: 'GET', headers: {}, query: { __synthnet_route: 'status' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
  assert.equal(res.body.services[0].id, 'website');
});

test('shared API router rejects unknown and malformed route selectors', async () => {
  for (const selector of ['operator/not-a-route', ['status'], '../status', undefined]) {
    const res = responseRecorder();
    await router({ method: 'GET', headers: {}, query: { __synthnet_route: selector } }, res);
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { error: 'not_found' });
  }
});
