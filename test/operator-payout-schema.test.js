'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261212170000_operator_payout_account_onboarding.sql'), 'utf8');

test('payout onboarding tables force RLS and expose no direct operator SQL access', () => {
  for (const table of ['operator_payout_account_requests', 'operator_payout_account_mappings', 'operator_payout_account_audit']) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(migration, new RegExp(`alter table public\\.${table} force row level security;`));
    assert.match(migration, new RegExp(`revoke all on public\\.${table} from anon, authenticated, service_role;`));
    assert.match(migration, new RegExp(`grant select on public\\.${table} to service_role;`));
  }
  assert.doesNotMatch(migration, /create policy\s+[^;]+\s+on\s+public\.(operator_payout_account_requests|operator_payout_account_mappings|operator_payout_account_audit)/i);
});

test('payout details are stored only in encrypted payload fields and pending requests are unique per operator', () => {
  assert.match(migration, /details_ciphertext text/);
  assert.match(migration, /details_nonce text/);
  assert.match(migration, /details_tag text/);
  assert.match(migration, /data_use_acknowledged boolean not null default true check \(data_use_acknowledged is true\)/);
  assert.match(migration, /operator_one_pending_payout_request_idx/);
  assert.match(migration, /where status = 'pending'/);
  assert.match(migration, /details_ciphertext = null, details_nonce = null,\s+details_tag = null/);
  assert.doesNotMatch(migration, /till_number\s+text|bank_account_number\s+text|paybill_number\s+text/i);
});

test('request creation requires the matching authenticated operator and current paid Courtney subscription', () => {
  assert.match(migration, /create or replace function public\.create_operator_payout_account_request\s*\(/i);
  assert.match(migration, /create or replace function public\.create_operator_payout_account_request\([\s\S]*?security definer\s+set search_path = ''/i);
  assert.match(migration, /s\.service_code = 'courtney_access'[\s\S]*s\.status = 'active'[\s\S]*s\.current_period_end > pg_catalog\.now\(\)/i);
  assert.match(migration, /auth\.uid\(\) is null or auth\.uid\(\) is distinct from p_operator_user_id/i);
  assert.match(migration, /insert into public\.operator_payout_account_requests \([\s\S]*data_use_acknowledged, notice_version[\s\S]*p_data_use_acknowledged, p_notice_version/i);
  assert.match(migration, /'request_submitted'/);
  assert.match(migration, /revoke all on function public\.create_operator_payout_account_request\([^;]+from public, anon, authenticated, service_role;/i);
  assert.match(migration, /grant execute on function public\.create_operator_payout_account_request\([^;]+to authenticated;/i);
});

test('payout approval atomically replaces an old mapping, clears request ciphertext, and audits without full details', () => {
  assert.match(migration, /create or replace function public\.review_operator_payout_account_request\s*\(/i);
  assert.match(migration, /create or replace function public\.review_operator_payout_account_request\([\s\S]*?security definer\s+set search_path = ''/i);
  assert.match(migration, /status = 'superseded', superseded_at = v_now/);
  assert.match(migration, /status = 'approved', details_ciphertext = null, details_nonce = null,[\s\S]*details_tag = null/);
  assert.match(migration, /'request_approved'/);
  assert.match(migration, /'payment_account_id', p_payment_account_id/);
  assert.match(migration, /foreign key \(source_request_id, operator_user_id, account_type\)[\s\S]*references public\.operator_payout_account_requests\(id, operator_user_id, account_type\) on delete cascade/i);
  assert.match(migration, /revoke all on function public\.review_operator_payout_account_request\([^;]+from public, anon, authenticated;/i);
  assert.match(migration, /revoke all on function public\.review_operator_payout_account_request\([^;]+from service_role;/i);
  assert.match(migration, /grant execute on function public\.review_operator_payout_account_request\([^;]+to service_role;/i);
});
