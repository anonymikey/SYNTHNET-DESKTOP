'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261212090000_operator_managed_services.sql'), 'utf8');
const linkMigration = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261212100000_complete_desktop_link.sql'), 'utf8');
const tables = [
  'operator_profiles', 'operator_installations', 'desktop_link_requests',
  'operator_subscriptions', 'operator_payments', 'operator_sms_wallets',
  'operator_sms_ledger', 'provider_webhook_events'
];

test('managed-services tables are RLS-protected and unavailable to public/authenticated SQL clients', () => {
  for (const table of tables) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security;`), `${table} enables RLS`);
    assert.match(migration, new RegExp(`alter table public\\.${table} force row level security;`), `${table} forces RLS`);
    assert.match(migration, new RegExp(`revoke all on public\\.${table} from anon, authenticated;`), `${table} denies direct client access`);
    assert.match(migration, new RegExp(`grant all on public\\.${table} to service_role;`), `${table} is reserved for server-side service access`);
  }
  assert.doesNotMatch(migration, /create policy\\s+[^;]+\\s+on\\s+public\\.(operator_installations|desktop_link_requests|operator_subscriptions|operator_payments|operator_sms_wallets|operator_sms_ledger|provider_webhook_events)/i);
});

test('desktop credentials and pairing proofs are stored only as SHA-256 hashes', () => {
  assert.match(migration, /credential_sha256 text not null unique check \(credential_sha256 ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(migration, /pairing_code_sha256 text not null unique check \(pairing_code_sha256 ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(migration, /verifier_sha256 text not null check \(verifier_sha256 ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.doesNotMatch(migration, /\b(?:raw_)?(?:access|refresh|device)_token\s+text/i);
});

test('operator Paystack, SMS, and webhook records have database idempotency constraints', () => {
  assert.match(migration, /paystack_reference text not null unique/);
  assert.match(migration, /idempotency_key text not null unique/);
  assert.match(migration, /unique \(provider, external_event_id\)/);
  assert.match(migration, /operator_sms_ledger_owner_time_idx/);
});

test('atomic device-link RPC consumes only approved unexpired requests and is service-role-only', () => {
  assert.match(linkMigration, /create or replace function public\.complete_desktop_link\s*\(/i);
  assert.match(linkMigration, /security definer/i);
  assert.match(linkMigration, /set search_path\s*=\s*''/i);
  assert.match(linkMigration, /r\.status\s*=\s*'approved'/i);
  assert.match(linkMigration, /r\.expires_at\s*>\s*pg_catalog\.now\(\)/i);
  assert.match(linkMigration, /set status\s*=\s*'consumed'/i);
  assert.match(linkMigration, /credential_sha256[\s\S]*p_credential_sha256/i);
  assert.match(linkMigration, /revoke all on function public\.complete_desktop_link\(uuid, text, text\) from public, anon, authenticated;/i);
  assert.match(linkMigration, /grant execute on function public\.complete_desktop_link\(uuid, text, text\) to service_role;/i);
});

test('Courtney subscription billing migration reserves owner-bound idempotent payments and atomically activates only verified charges', () => {
  const billing = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261212110000_courtney_subscription_billing.sql'), 'utf8');
  assert.match(billing, /billing_interval text/);
  assert.match(billing, /authorization_url text/);
  assert.match(billing, /operator_one_open_courtney_payment_idx/);
  assert.match(billing, /another subscription checkout is already open/);
  assert.match(billing, /when 'monthly' then 40000 else 300000/);
  assert.match(billing, /create or replace function public\.reserve_operator_subscription_payment\s*\(/i);
  assert.match(billing, /create or replace function public\.fulfill_paystack_courtney_subscription\s*\(/i);
  assert.match(billing, /security definer[\s\S]*set search_path\s*=\s*''/i);
  assert.match(billing, /v_payment\.amount_subunits <> coalesce\(p_amount_subunits, -1\)/i);
  assert.match(billing, /p_paid_status, ''\) <> 'success'/i);
  assert.match(billing, /offline_grace_until\s*=\s*v_period_end \+ interval '4 days'/i);
  assert.match(billing, /revoke all on function public\.reserve_operator_subscription_payment\(uuid, text, text, text\) from public, anon, authenticated;/i);
  assert.match(billing, /grant execute on function public\.reserve_operator_subscription_payment\(uuid, text, text, text\) to service_role;/i);
  assert.match(billing, /revoke all on function public\.fulfill_paystack_courtney_subscription\(text, bigint, text, text, timestamptz\) from public, anon, authenticated;/i);
  assert.match(billing, /grant execute on function public\.fulfill_paystack_courtney_subscription\(text, bigint, text, text, timestamptz\) to service_role;/i);
  assert.doesNotMatch(billing, /sk_(?:live|test)_[A-Za-z0-9]+/);
});
