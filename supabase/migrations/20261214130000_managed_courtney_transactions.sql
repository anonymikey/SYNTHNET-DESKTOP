-- Durable, server-validated managed Courtney transactions. Disabled until central-use terms and sandbox behavior are approved.
-- Apply after 20261212170000_operator_payout_account_onboarding.sql and 20261214120000_operator_abuse_controls.sql.

create table if not exists public.managed_courtney_transactions (
  id uuid primary key,
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  installation_id uuid not null references public.operator_installations(id) on delete cascade,
  idempotency_key uuid not null,
  payout_mapping_id uuid not null references public.operator_payout_account_mappings(id),
  payment_account_id bigint not null check (payment_account_id > 0),
  package_id text not null check (char_length(package_id) between 1 and 80),
  package_minutes integer not null check (package_minutes between 1 and 525600),
  package_amount_kes integer not null check (package_amount_kes between 1 and 1000000),
  customer_phone text not null check (customer_phone ~ '^254[0-9]{9}$'),
  provider_reference text not null unique check (char_length(provider_reference) between 1 and 12),
  checkout_request_id text,
  provider_transaction_id text,
  status text not null check (status in ('reserved', 'initiating', 'pending', 'unknown', 'paid', 'failed', 'cancelled', 'fulfilled')),
  provider_status text,
  provider_amount_kes integer,
  provider_receipt text,
  local_voucher_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  initiated_at timestamptz,
  last_checked_at timestamptz,
  paid_at timestamptz,
  fulfilled_at timestamptz,
  unique (installation_id, idempotency_key),
  check (status not in ('pending', 'paid', 'fulfilled') or checkout_request_id is not null),
  check (status not in ('paid', 'fulfilled') or (provider_amount_kes = package_amount_kes and paid_at is not null)),
  check (status <> 'fulfilled' or (local_voucher_code is not null and fulfilled_at is not null))
);
create index if not exists managed_courtney_operator_recent_idx
  on public.managed_courtney_transactions(operator_user_id, created_at desc);
create index if not exists managed_courtney_recovery_idx
  on public.managed_courtney_transactions(status, updated_at)
  where status in ('initiating', 'unknown', 'pending', 'paid');

alter table public.managed_courtney_transactions enable row level security;
alter table public.managed_courtney_transactions force row level security;
revoke all on public.managed_courtney_transactions from public, anon, authenticated, service_role;
grant select on public.managed_courtney_transactions to service_role;

do $block$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    raise exception 'service_role role required';
  end if;
end;
$block$;

create or replace function public.reserve_managed_courtney_transaction(
  p_id uuid, p_operator_user_id uuid, p_installation_id uuid, p_idempotency_key uuid,
  p_payout_mapping_id uuid, p_payment_account_id bigint, p_package_id text,
  p_package_minutes integer, p_package_amount_kes integer, p_customer_phone text,
  p_provider_reference text
)
returns table (transaction_id uuid, transaction_status text, is_new boolean, stored_payment_account_id bigint)
language plpgsql security definer set search_path = ''
as $function$
declare
  v_row public.managed_courtney_transactions%rowtype;
begin
  if p_id is null or p_operator_user_id is null or p_installation_id is null or p_idempotency_key is null
     or p_payout_mapping_id is null or p_payment_account_id <= 0
     or p_package_id is null or pg_catalog.char_length(p_package_id) not between 1 and 80
     or p_package_minutes not between 1 and 525600 or p_package_amount_kes not between 1 and 1000000
     or p_customer_phone !~ '^254[0-9]{9}$' or p_provider_reference is null
     or pg_catalog.char_length(p_provider_reference) not between 1 and 12 then
    raise exception 'invalid managed Courtney transaction';
  end if;
  if not exists (
    select 1 from public.operator_installations i
    where i.id = p_installation_id and i.operator_user_id = p_operator_user_id and i.revoked_at is null
  ) then raise exception 'installation is not active'; end if;
  select t.* into v_row from public.managed_courtney_transactions t
  where t.installation_id = p_installation_id and t.idempotency_key = p_idempotency_key for update;
  if found then
    return query select v_row.id, v_row.status, false, v_row.payment_account_id;
    return;
  end if;
  if not exists (
    select 1 from public.operator_subscriptions s
    where s.operator_user_id = p_operator_user_id and s.service_code = 'courtney_access'
      and s.status = 'active' and s.current_period_end > pg_catalog.clock_timestamp()
  ) then raise exception 'active Courtney access required'; end if;
  if not exists (
    select 1 from public.operator_payout_account_mappings m
    where m.id = p_payout_mapping_id and m.operator_user_id = p_operator_user_id
      and m.payment_account_id = p_payment_account_id and m.status = 'active'
  ) then raise exception 'active payout mapping required'; end if;

  insert into public.managed_courtney_transactions as t (
    id, operator_user_id, installation_id, idempotency_key, payout_mapping_id, payment_account_id,
    package_id, package_minutes, package_amount_kes, customer_phone, provider_reference, status
  ) values (
    p_id, p_operator_user_id, p_installation_id, p_idempotency_key, p_payout_mapping_id, p_payment_account_id,
    p_package_id, p_package_minutes, p_package_amount_kes, p_customer_phone, p_provider_reference, 'reserved'
  ) on conflict (installation_id, idempotency_key) do nothing;

  select t.* into v_row from public.managed_courtney_transactions t
  where t.installation_id = p_installation_id and t.idempotency_key = p_idempotency_key for update;
  return query select v_row.id, v_row.status, v_row.id = p_id, v_row.payment_account_id;
end;
$function$;

create or replace function public.claim_managed_courtney_initiation(p_transaction_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare v_count integer;
begin
  update public.managed_courtney_transactions
     set status = 'initiating', initiated_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
   where id = p_transaction_id and status = 'reserved';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.transition_managed_courtney_transaction(
  p_transaction_id uuid, p_next_status text, p_checkout_request_id text default null,
  p_provider_transaction_id text default null, p_provider_status text default null,
  p_provider_amount_kes integer default null, p_provider_receipt text default null,
  p_local_voucher_code text default null
)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare v_count integer;
begin
  if p_next_status not in ('pending', 'unknown', 'paid', 'failed', 'cancelled', 'fulfilled') then
    raise exception 'invalid managed Courtney state';
  end if;
  if p_next_status in ('paid', 'fulfilled') and p_provider_amount_kes is null then
    raise exception 'verified provider amount required';
  end if;
  if p_next_status = 'fulfilled' and (p_local_voucher_code is null or p_local_voucher_code = '') then
    raise exception 'local voucher acknowledgement required';
  end if;
  update public.managed_courtney_transactions t
     set status = p_next_status,
         checkout_request_id = coalesce(p_checkout_request_id, t.checkout_request_id),
         provider_transaction_id = coalesce(p_provider_transaction_id, t.provider_transaction_id),
         provider_status = coalesce(p_provider_status, t.provider_status),
         provider_amount_kes = coalesce(p_provider_amount_kes, t.provider_amount_kes),
         provider_receipt = coalesce(p_provider_receipt, t.provider_receipt),
         local_voucher_code = coalesce(p_local_voucher_code, t.local_voucher_code),
         paid_at = case when p_next_status in ('paid','fulfilled') then coalesce(t.paid_at, pg_catalog.clock_timestamp()) else t.paid_at end,
         fulfilled_at = case when p_next_status = 'fulfilled' then coalesce(t.fulfilled_at, pg_catalog.clock_timestamp()) else t.fulfilled_at end,
         updated_at = pg_catalog.clock_timestamp()
   where t.id = p_transaction_id and (
     (t.status = 'initiating' and p_next_status in ('pending','unknown','failed')) or
     (t.status = 'pending' and p_next_status in ('pending','paid','failed','cancelled','unknown')) or
     (t.status = 'unknown' and p_next_status in ('pending','paid','failed','cancelled','unknown')) or
     (t.status = 'paid' and p_next_status = 'fulfilled')
   ) and (p_next_status not in ('paid','fulfilled') or p_provider_amount_kes = t.package_amount_kes);
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

create or replace function public.claim_managed_courtney_status_poll(p_transaction_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare v_count integer;
begin
  update public.managed_courtney_transactions
     set last_checked_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
   where id = p_transaction_id and status in ('pending','unknown')
     and checkout_request_id is not null
     and (last_checked_at is null or last_checked_at <= pg_catalog.clock_timestamp() - interval '5 seconds');
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$function$;

revoke all on function public.reserve_managed_courtney_transaction(uuid,uuid,uuid,uuid,uuid,bigint,text,integer,integer,text,text) from public, anon, authenticated;
revoke all on function public.claim_managed_courtney_initiation(uuid) from public, anon, authenticated;
revoke all on function public.transition_managed_courtney_transaction(uuid,text,text,text,text,integer,text,text) from public, anon, authenticated;
revoke all on function public.claim_managed_courtney_status_poll(uuid) from public, anon, authenticated;
grant execute on function public.reserve_managed_courtney_transaction(uuid,uuid,uuid,uuid,uuid,bigint,text,integer,integer,text,text) to service_role;
grant execute on function public.claim_managed_courtney_initiation(uuid) to service_role;
grant execute on function public.transition_managed_courtney_transaction(uuid,text,text,text,text,integer,text,text) to service_role;
grant execute on function public.claim_managed_courtney_status_poll(uuid) to service_role;
