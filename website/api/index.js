'use strict';

// Vercel's standalone project builder deploys each supported file under api/
// as a separate function. Keep route implementations in ../server/api and
// dispatch all public /api/* URLs through this one function.
const routes = new Map([
  ['download', require('../server/api/download')],
  ['latest', require('../server/api/latest')],
  ['releases', require('../server/api/releases')],
  ['status', require('../server/api/status')],
  ['waitlist', require('../server/api/waitlist')],
  ['operator/admin/email-templates', require('../server/api/operator/admin/email-templates')],
  ['operator/admin/payout-accounts', require('../server/api/operator/admin/payout-accounts')],
  ['operator/auth/refresh', require('../server/api/operator/auth/refresh')],
  ['operator/auth/request-link', require('../server/api/operator/auth/request-link')],
  ['operator/auth/session', require('../server/api/operator/auth/session')],
  ['operator/auth/sign-out', require('../server/api/operator/auth/sign-out')],
  ['operator/auth/verify-link', require('../server/api/operator/auth/verify-link')],
  ['operator/billing/checkout', require('../server/api/operator/billing/checkout')],
  ['operator/billing/courtney/checkout', require('../server/api/operator/billing/courtney/checkout')],
  ['operator/billing/courtney/status', require('../server/api/operator/billing/courtney/status')],
  ['operator/billing/status', require('../server/api/operator/billing/status')],
  ['operator/billing/verify', require('../server/api/operator/billing/verify')],
  ['operator/billing/webhook', require('../server/api/operator/billing/webhook')],
  ['operator/courtney/transactions/fulfill', require('../server/api/operator/courtney/transactions/fulfill')],
  ['operator/courtney/transactions/start', require('../server/api/operator/courtney/transactions/start')],
  ['operator/courtney/transactions/status', require('../server/api/operator/courtney/transactions/status')],
  ['operator/device-link/approve', require('../server/api/operator/device-link/approve')],
  ['operator/device-link/poll', require('../server/api/operator/device-link/poll')],
  ['operator/device-link/revoke', require('../server/api/operator/device-link/revoke')],
  ['operator/device-link/start', require('../server/api/operator/device-link/start')],
  ['operator/entitlement/sync', require('../server/api/operator/entitlement/sync')],
  ['operator/installations', require('../server/api/operator/installations')],
  ['operator/installations/revoke', require('../server/api/operator/installations/revoke')],
  ['operator/maintenance/cleanup', require('../server/api/operator/maintenance/cleanup')],
  ['operator/payout-account', require('../server/api/operator/payout-account')],
]);

function routeFor(req) {
  const value = req && req.query && req.query.__synthnet_route;
  if (typeof value !== 'string') return '';
  return value.replace(/^\/+|\/+$/g, '');
}

module.exports = async function apiRouter(req, res) {
  const route = routes.get(routeFor(req));
  if (!route) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(404).json({ error: 'not_found' });
  }
  return route(req, res);
};

// Handlers parse their own bodies. This also preserves the Paystack webhook's
// raw-byte signature verification instead of parsing JSON before validation.
module.exports.config = { api: { bodyParser: false } };
module.exports._test = { routeFor, routes: [...routes.keys()] };
