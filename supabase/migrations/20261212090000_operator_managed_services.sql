-- SYNTHNET Desktop managed services — initial account and billing schema.
-- Apply only to a dedicated Supabase project after reviewing this migration.
-- No production data or provider secrets belong in this schema.

create table if not exists public.operator_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.operator_installations (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  credential_sha256 text not null unique check (credential_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index if not exists operator_installations_owner_idx
  on public.operator_installations(operator_user_id) where revoked_at is null;

create table if not exists public.desktop_link_requests (
  id uuid primary key default gen_random_uuid(),
  pairing_code_sha256 text not null unique check (pairing_code_sha256 ~ '^[0-9a-f]{64}$'),
  verifier_sha256 text not null check (verifier_sha256 ~ '^[0-9a-f]{64}$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  status text not null default 'pending' check (status in ('pending', 'approved', 'consumed', 'cancelled')),
  approved_operator_user_id uuid references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  consumed_at timestamptz,
  check ((status = 'pending' and approved_operator_user_id is null and approved_at is null and consumed_at is null)
      or (status = 'approved' and approved_operator_user_id is not null and approved_at is not null and consumed_at is null)
      or (status = 'consumed' and approved_operator_user_id is not null and approved_at is not null and consumed_at is not null)
      or status = 'cancelled')
);
create index if not exists desktop_link_requests_expiry_idx
  on public.desktop_link_requests(expires_at) where status in ('pending', 'approved');

create table if not exists public.operator_subscriptions (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  service_code text not null check (service_code = 'courtney_access'),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  status text not null check (status in ('pending', 'active', 'past_due', 'expired', 'cancelled')),
  amount_subunits bigint not null check (amount_subunits > 0),
  currency text not null default 'KES' check (currency = 'KES'),
  current_period_start timestamptz,
  current_period_end timestamptz,
  offline_grace_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (current_period_end is null or current_period_start is null or current_period_end > current_period_start)
);
create unique index if not exists operator_one_active_subscription_idx
  on public.operator_subscriptions(operator_user_id, service_code) where status = 'active';

create table if not exists public.operator_payments (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  service_code text not null check (service_code in ('courtney_access', 'sms_credit')),
  provider text not null default 'paystack' check (provider = 'paystack'),
  paystack_reference text not null unique,
  idempotency_key text not null unique,
  amount_subunits bigint not null check (amount_subunits > 0),
  currency text not null default 'KES' check (currency = 'KES'),
  status text not null check (status in ('initialized', 'pending', 'success', 'failed', 'reversed', 'refunded')),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists operator_payments_owner_time_idx
  on public.operator_payments(operator_user_id, created_at desc);

create table if not exists public.operator_sms_wallets (
  operator_user_id uuid primary key references auth.users(id) on delete cascade,
  balance_subunits bigint not null default 0 check (balance_subunits >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.operator_sms_ledger (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  entry_type text not null check (entry_type in ('top_up', 'usage', 'refund', 'adjustment')),
  units bigint not null default 0 check (units >= 0),
  amount_subunits bigint not null check (amount_subunits > 0),
  price_subunits_per_unit integer,
  idempotency_key text not null unique,
  provider_reference text,
  created_at timestamptz not null default now(),
  check ((entry_type = 'usage' and units > 0 and price_subunits_per_unit > 0)
      or (entry_type <> 'usage' and price_subunits_per_unit is null))
);
create index if not exists operator_sms_ledger_owner_time_idx
  on public.operator_sms_ledger(operator_user_id, created_at desc);

create table if not exists public.provider_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('paystack', 'courtneytech')),
  external_event_id text not null,
  payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
  processing_status text not null default 'received' check (processing_status in ('received', 'processed', 'ignored', 'failed')),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, external_event_id)
);

-- Sensitive account, token, payment, wallet, ledger, and webhook records are accessed
-- only by authenticated server-side functions using a narrowly configured service role.
-- No anon/authenticated policies are created for these tables.
alter table public.operator_profiles enable row level security;
alter table public.operator_profiles force row level security;
alter table public.operator_installations enable row level security;
alter table public.operator_installations force row level security;
alter table public.desktop_link_requests enable row level security;
alter table public.desktop_link_requests force row level security;
alter table public.operator_subscriptions enable row level security;
alter table public.operator_subscriptions force row level security;
alter table public.operator_payments enable row level security;
alter table public.operator_payments force row level security;
alter table public.operator_sms_wallets enable row level security;
alter table public.operator_sms_wallets force row level security;
alter table public.operator_sms_ledger enable row level security;
alter table public.operator_sms_ledger force row level security;
alter table public.provider_webhook_events enable row level security;
alter table public.provider_webhook_events force row level security;

revoke all on public.operator_profiles from anon, authenticated;
revoke all on public.operator_installations from anon, authenticated;
revoke all on public.desktop_link_requests from anon, authenticated;
revoke all on public.operator_subscriptions from anon, authenticated;
revoke all on public.operator_payments from anon, authenticated;
revoke all on public.operator_sms_wallets from anon, authenticated;
revoke all on public.operator_sms_ledger from anon, authenticated;
revoke all on public.provider_webhook_events from anon, authenticated;

grant all on public.operator_profiles to service_role;
grant all on public.operator_installations to service_role;
grant all on public.desktop_link_requests to service_role;
grant all on public.operator_subscriptions to service_role;
grant all on public.operator_payments to service_role;
grant all on public.operator_sms_wallets to service_role;
grant all on public.operator_sms_ledger to service_role;
grant all on public.provider_webhook_events to service_role;
