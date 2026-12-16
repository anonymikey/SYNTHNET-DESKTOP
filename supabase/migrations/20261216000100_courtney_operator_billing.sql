-- CourtneyTech collection for SYNTHNET operator service fees.
-- Dedicated to SYNTHNET's merchant account; never reads an operator payout mapping.
-- Prerequisites: 20261212090000_operator_managed_services.sql,
-- 20261212110000_courtney_subscription_billing.sql, and
-- 20261214120000_operator_abuse_controls.sql. Apply the rate-scope extension
-- 20261216000200_operator_billing_rate_limit_scopes.sql after this migration.
-- Apply only after reviewing the schema and confirming the Courtney account's sandbox/configuration.

create table if not exists public.courtney_operator_billing_payments (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  service_code text not null default 'courtney_access' check (service_code = 'courtney_access'),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  provider text not null default 'courtneytech' check (provider = 'courtneytech'),
  idempotency_key uuid not null unique,
  merchant_reference text not null unique check (merchant_reference ~ '^SN[A-F0-9]{10}$'),
  merchant_payment_account_id bigint not null check (merchant_payment_account_id > 0),
  amount_subunits bigint not null check (amount_subunits in (40000, 300000)),
  currency text not null default 'KES' check (currency = 'KES'),
  status text not null default 'ready' check (status in ('ready', 'initiating', 'pending', 'unknown', 'success', 'failed', 'cancelled')),
  courtney_checkout_request_id text,
  courtney_transaction_id text,
  mpesa_receipt text,
  last_status_checked_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((billing_interval = 'monthly' and amount_subunits = 40000) or (billing_interval = 'yearly' and amount_subunits = 300000)),
  check ((status = 'success' and courtney_checkout_request_id is not null and courtney_transaction_id is not null and mpesa_receipt is not null and verified_at is not null)
      or status <> 'success')
);

create unique index if not exists courtney_operator_billing_checkout_request_idx
  on public.courtney_operator_billing_payments(courtney_checkout_request_id)
  where courtney_checkout_request_id is not null;
create unique index if not exists courtney_operator_billing_transaction_idx
  on public.courtney_operator_billing_payments(courtney_transaction_id)
  where courtney_transaction_id is not null;
create unique index if not exists courtney_operator_one_open_billing_payment_idx
  on public.courtney_operator_billing_payments(operator_user_id, service_code)
  where status in ('ready', 'initiating', 'pending', 'unknown');
create index if not exists courtney_operator_billing_owner_time_idx
  on public.courtney_operator_billing_payments(operator_user_id, created_at desc);

alter table public.courtney_operator_billing_payments enable row level security;
alter table public.courtney_operator_billing_payments force row level security;
revoke all on public.courtney_operator_billing_payments from anon, authenticated;
grant all on public.courtney_operator_billing_payments to service_role;

create or replace function public.reserve_courtney_operator_subscription_payment(
  p_operator_user_id uuid,
  p_idempotency_key uuid,
  p_merchant_reference text,
  p_billing_interval text,
  p_merchant_payment_account_id bigint
)
returns table (
  operator_user_id uuid,
  idempotency_key uuid,
  merchant_reference text,
  merchant_payment_account_id bigint,
  amount_subunits bigint,
  currency text,
  billing_interval text,
  status text,
  courtney_checkout_request_id text,
  courtney_transaction_id text,
  mpesa_receipt text,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.courtney_operator_billing_payments%rowtype;
  v_amount bigint;
begin
  if p_operator_user_id is null
     or p_idempotency_key is null
     or p_billing_interval is null
     or p_billing_interval not in ('monthly', 'yearly')
     or p_merchant_reference is null
     or p_merchant_reference !~ '^SN[A-F0-9]{10}$'
     or p_merchant_payment_account_id is null
     or p_merchant_payment_account_id <= 0 then
    raise exception 'invalid Courtney operator billing request';
  end if;
  v_amount := case p_billing_interval when 'monthly' then 40000 else 300000 end;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_operator_user_id::text),
    pg_catalog.hashtext('courtney_access_billing')
  );

  select p.* into v_payment
  from public.courtney_operator_billing_payments as p
  where p.idempotency_key = p_idempotency_key
  for update;
  if found then
    if v_payment.operator_user_id <> p_operator_user_id
       or v_payment.service_code <> 'courtney_access'
       or v_payment.provider <> 'courtneytech'
       or v_payment.billing_interval <> p_billing_interval
       or v_payment.amount_subunits <> v_amount then
      raise exception 'idempotency key conflict';
    end if;
    return query select v_payment.operator_user_id, v_payment.idempotency_key,
      v_payment.merchant_reference, v_payment.merchant_payment_account_id,
      v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
      v_payment.status, v_payment.courtney_checkout_request_id,
      v_payment.courtney_transaction_id, v_payment.mpesa_receipt, v_payment.updated_at;
    return;
  end if;

  if exists (
    select 1 from public.operator_payments as p
    where p.operator_user_id = p_operator_user_id
      and p.service_code = 'courtney_access'
      and p.status in ('initialized', 'pending')
  ) then
    raise exception 'another subscription checkout is already open';
  end if;

  select p.* into v_payment
  from public.courtney_operator_billing_payments as p
  where p.operator_user_id = p_operator_user_id
    and p.service_code = 'courtney_access'
    and p.status in ('ready', 'initiating', 'pending', 'unknown')
  order by p.created_at desc
  limit 1
  for update;
  if found then
    if v_payment.billing_interval <> p_billing_interval or v_payment.amount_subunits <> v_amount then
      raise exception 'another subscription checkout is already open';
    end if;
    return query select v_payment.operator_user_id, v_payment.idempotency_key,
      v_payment.merchant_reference, v_payment.merchant_payment_account_id,
      v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
      v_payment.status, v_payment.courtney_checkout_request_id,
      v_payment.courtney_transaction_id, v_payment.mpesa_receipt, v_payment.updated_at;
    return;
  end if;

  insert into public.courtney_operator_billing_payments (
    operator_user_id, billing_interval, idempotency_key, merchant_reference,
    merchant_payment_account_id, amount_subunits, currency, status
  ) values (
    p_operator_user_id, p_billing_interval, p_idempotency_key, p_merchant_reference,
    p_merchant_payment_account_id, v_amount, 'KES', 'ready'
  ) returning * into v_payment;

  return query select v_payment.operator_user_id, v_payment.idempotency_key,
    v_payment.merchant_reference, v_payment.merchant_payment_account_id,
    v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
    v_payment.status, v_payment.courtney_checkout_request_id,
    v_payment.courtney_transaction_id, v_payment.mpesa_receipt, v_payment.updated_at;
end;
$function$;

create or replace function public.claim_courtney_operator_subscription_initiation(
  p_operator_user_id uuid,
  p_idempotency_key uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_count integer;
begin
  update public.courtney_operator_billing_payments
  set status = 'initiating', updated_at = pg_catalog.clock_timestamp()
  where operator_user_id = p_operator_user_id
    and idempotency_key = p_idempotency_key
    and status = 'ready';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.record_courtney_operator_subscription_checkout(
  p_operator_user_id uuid,
  p_idempotency_key uuid,
  p_checkout_request_id text,
  p_transaction_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_count integer;
begin
  if p_checkout_request_id is null or p_checkout_request_id !~ '^[A-Za-z0-9_-]{5,160}$'
     or p_transaction_id is null or p_transaction_id !~ '^[A-Za-z0-9._:-]{1,160}$' then
    return false;
  end if;
  update public.courtney_operator_billing_payments
  set status = 'pending', courtney_checkout_request_id = p_checkout_request_id,
      courtney_transaction_id = p_transaction_id, updated_at = pg_catalog.clock_timestamp()
  where operator_user_id = p_operator_user_id
    and idempotency_key = p_idempotency_key
    and status = 'initiating';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.transition_courtney_operator_subscription_payment(
  p_operator_user_id uuid,
  p_idempotency_key uuid,
  p_next_status text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_count integer;
begin
  if p_next_status not in ('unknown', 'failed', 'cancelled') then return false; end if;
  update public.courtney_operator_billing_payments
  set status = p_next_status, updated_at = pg_catalog.clock_timestamp()
  where operator_user_id = p_operator_user_id
    and idempotency_key = p_idempotency_key
    and status in ('initiating', 'pending', 'unknown');
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.claim_courtney_operator_subscription_status_check(
  p_operator_user_id uuid,
  p_idempotency_key uuid,
  p_min_interval_seconds integer default 5
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_count integer;
begin
  update public.courtney_operator_billing_payments
  set last_status_checked_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
  where operator_user_id = p_operator_user_id
    and idempotency_key = p_idempotency_key
    and status in ('pending', 'unknown')
    and courtney_checkout_request_id is not null
    and courtney_transaction_id is not null
    and (last_status_checked_at is null or last_status_checked_at <= pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => greatest(5, least(coalesce(p_min_interval_seconds, 5), 60))));
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.fulfill_courtney_operator_subscription(
  p_operator_user_id uuid,
  p_idempotency_key uuid,
  p_checkout_request_id text,
  p_transaction_id text,
  p_amount_subunits bigint,
  p_currency text,
  p_paid_status text,
  p_receipt text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.courtney_operator_billing_payments%rowtype;
  v_subscription public.operator_subscriptions%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_period_start timestamptz;
  v_period_end timestamptz;
begin
  select p.* into v_payment
  from public.courtney_operator_billing_payments as p
  where p.operator_user_id = p_operator_user_id
    and p.idempotency_key = p_idempotency_key
  for update;
  if not found then return false; end if;
  if v_payment.service_code <> 'courtney_access'
     or v_payment.provider <> 'courtneytech'
     or v_payment.currency <> 'KES'
     or v_payment.amount_subunits <> coalesce(p_amount_subunits, -1)
     or pg_catalog.upper(coalesce(p_currency, '')) <> 'KES'
     or coalesce(p_paid_status, '') <> 'completed'
     or v_payment.courtney_checkout_request_id <> p_checkout_request_id
     or v_payment.courtney_transaction_id <> p_transaction_id
     or coalesce(p_receipt, '') !~ '^[A-Za-z0-9]{6,24}$' then
    return false;
  end if;
  if v_payment.status = 'success' then return true; end if;
  if v_payment.status <> 'pending' then return false; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_payment.operator_user_id::text),
    pg_catalog.hashtext('courtney_access_subscription')
  );

  update public.courtney_operator_billing_payments
  set status = 'success', mpesa_receipt = p_receipt,
      verified_at = v_now, updated_at = v_now
  where id = v_payment.id;

  select s.* into v_subscription
  from public.operator_subscriptions as s
  where s.operator_user_id = v_payment.operator_user_id
    and s.service_code = 'courtney_access'
  order by (s.status = 'active') desc, s.updated_at desc
  limit 1
  for update;

  if found and v_subscription.status = 'active' and v_subscription.current_period_end > v_now then
    v_period_start := v_subscription.current_period_end;
  else
    v_period_start := v_now;
  end if;
  v_period_end := v_period_start + case v_payment.billing_interval
    when 'monthly' then interval '1 month'
    else interval '1 year'
  end;

  if found then
    update public.operator_subscriptions
    set billing_interval = v_payment.billing_interval,
        status = 'active', amount_subunits = v_payment.amount_subunits,
        currency = 'KES', current_period_start = v_period_start,
        current_period_end = v_period_end,
        offline_grace_until = v_period_end + interval '4 days',
        updated_at = v_now
    where id = v_subscription.id;
  else
    insert into public.operator_subscriptions (
      operator_user_id, service_code, billing_interval, status,
      amount_subunits, currency, current_period_start, current_period_end,
      offline_grace_until, updated_at
    ) values (
      v_payment.operator_user_id, 'courtney_access', v_payment.billing_interval,
      'active', v_payment.amount_subunits, 'KES', v_period_start, v_period_end,
      v_period_end + interval '4 days', v_now
    );
  end if;
  return true;
end;
$function$;

-- Existing Paystack checkout also takes the shared per-operator lock and refuses to overlap an open Courtney checkout.
create or replace function public.reserve_operator_subscription_payment(
  p_operator_user_id uuid,
  p_idempotency_key text,
  p_reference text,
  p_billing_interval text
)
returns table (
  operator_user_id uuid,
  paystack_reference text,
  amount_subunits bigint,
  currency text,
  billing_interval text,
  status text,
  authorization_url text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.operator_payments%rowtype;
  v_amount bigint;
begin
  if p_operator_user_id is null
     or p_billing_interval is null
     or p_billing_interval not in ('monthly', 'yearly')
     or p_idempotency_key is null
     or p_idempotency_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_reference is null
     or p_reference !~ '^synthnet_courtney_[a-f0-9]{36}$' then
    raise exception 'invalid subscription checkout request';
  end if;
  v_amount := case p_billing_interval when 'monthly' then 40000 else 300000 end;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_operator_user_id::text),
    pg_catalog.hashtext('courtney_access_billing')
  );
  if exists (
    select 1 from public.courtney_operator_billing_payments as c
    where c.operator_user_id = p_operator_user_id
      and c.service_code = 'courtney_access'
      and c.status in ('ready', 'initiating', 'pending', 'unknown')
  ) then
    raise exception 'another subscription checkout is already open';
  end if;

  select p.* into v_payment
  from public.operator_payments as p
  where p.idempotency_key = p_idempotency_key
  for update;
  if found then
    if v_payment.operator_user_id <> p_operator_user_id
       or v_payment.service_code <> 'courtney_access'
       or v_payment.provider <> 'paystack'
       or v_payment.billing_interval <> p_billing_interval
       or v_payment.amount_subunits <> v_amount then
      raise exception 'idempotency key conflict';
    end if;
    return query select v_payment.operator_user_id, v_payment.paystack_reference,
      v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
      v_payment.status, v_payment.authorization_url;
    return;
  end if;

  select p.* into v_payment
  from public.operator_payments as p
  where p.operator_user_id = p_operator_user_id
    and p.service_code = 'courtney_access'
    and p.status in ('initialized', 'pending')
  order by p.created_at desc
  limit 1
  for update;
  if found then
    if v_payment.provider <> 'paystack'
       or v_payment.billing_interval <> p_billing_interval
       or v_payment.amount_subunits <> v_amount then
      raise exception 'another subscription checkout is already open';
    end if;
    return query select v_payment.operator_user_id, v_payment.paystack_reference,
      v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
      v_payment.status, v_payment.authorization_url;
    return;
  end if;

  insert into public.operator_payments (
    operator_user_id, service_code, provider, paystack_reference, idempotency_key,
    amount_subunits, currency, status, billing_interval
  ) values (
    p_operator_user_id, 'courtney_access', 'paystack', p_reference, p_idempotency_key,
    v_amount, 'KES', 'initialized', p_billing_interval
  ) on conflict (idempotency_key) do nothing
  returning * into v_payment;
  if not found then
    select p.* into v_payment from public.operator_payments as p
    where p.idempotency_key = p_idempotency_key for update;
    if not found then
      select p.* into v_payment from public.operator_payments as p
      where p.operator_user_id = p_operator_user_id
        and p.service_code = 'courtney_access'
        and p.status in ('initialized', 'pending')
      order by p.created_at desc limit 1 for update;
    end if;
    if not found
       or v_payment.operator_user_id <> p_operator_user_id
       or v_payment.service_code <> 'courtney_access'
       or v_payment.provider <> 'paystack'
       or v_payment.billing_interval <> p_billing_interval
       or v_payment.amount_subunits <> v_amount then
      raise exception 'idempotency key conflict';
    end if;
  end if;
  return query select v_payment.operator_user_id, v_payment.paystack_reference,
    v_payment.amount_subunits, v_payment.currency, v_payment.billing_interval,
    v_payment.status, v_payment.authorization_url;
end;
$function$;

revoke all on function public.reserve_courtney_operator_subscription_payment(uuid, uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.claim_courtney_operator_subscription_initiation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.record_courtney_operator_subscription_checkout(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.transition_courtney_operator_subscription_payment(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_courtney_operator_subscription_status_check(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.fulfill_courtney_operator_subscription(uuid, uuid, text, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.reserve_operator_subscription_payment(uuid, text, text, text) from public, anon, authenticated;

grant execute on function public.reserve_courtney_operator_subscription_payment(uuid, uuid, text, text, bigint) to service_role;
grant execute on function public.claim_courtney_operator_subscription_initiation(uuid, uuid) to service_role;
grant execute on function public.record_courtney_operator_subscription_checkout(uuid, uuid, text, text) to service_role;
grant execute on function public.transition_courtney_operator_subscription_payment(uuid, uuid, text) to service_role;
grant execute on function public.claim_courtney_operator_subscription_status_check(uuid, uuid, integer) to service_role;
grant execute on function public.fulfill_courtney_operator_subscription(uuid, uuid, text, text, bigint, text, text, text) to service_role;
grant execute on function public.reserve_operator_subscription_payment(uuid, text, text, text) to service_role;
