-- SYNTHNET Desktop operator Courtney Tech access billing.
-- Review before applying. Requires the account/billing schema from the earlier migration.
-- This migration contains no provider secret and performs no external payment call.

alter table public.operator_payments
  add column if not exists billing_interval text,
  add column if not exists authorization_url text;

alter table public.operator_payments
  add constraint operator_payments_billing_interval_check
  check (
    (service_code = 'courtney_access' and billing_interval in ('monthly', 'yearly'))
    or (service_code = 'sms_credit' and billing_interval is null)
  );

create unique index if not exists operator_one_open_courtney_payment_idx
  on public.operator_payments(operator_user_id, service_code)
  where service_code = 'courtney_access' and status in ('initialized', 'pending');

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

  select p.* into v_payment
  from public.operator_payments as p
  where p.idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_payment.operator_user_id <> p_operator_user_id
       or v_payment.service_code <> 'courtney_access'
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
    if v_payment.billing_interval <> p_billing_interval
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
    select p.* into v_payment
    from public.operator_payments as p
    where p.idempotency_key = p_idempotency_key
    for update;
    if not found then
      select p.* into v_payment
      from public.operator_payments as p
      where p.operator_user_id = p_operator_user_id
        and p.service_code = 'courtney_access'
        and p.status in ('initialized', 'pending')
      order by p.created_at desc
      limit 1
      for update;
    end if;
    if not found
       or v_payment.operator_user_id <> p_operator_user_id
       or v_payment.service_code <> 'courtney_access'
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

create or replace function public.fulfill_paystack_courtney_subscription(
  p_reference text,
  p_amount_subunits bigint,
  p_currency text,
  p_paid_status text,
  p_paid_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.operator_payments%rowtype;
  v_subscription public.operator_subscriptions%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_period_start timestamptz;
  v_period_end timestamptz;
begin
  select p.* into v_payment
  from public.operator_payments as p
  where p.paystack_reference = p_reference
    and p.service_code = 'courtney_access'
  for update;

  if not found then return false; end if;
  if v_payment.currency <> 'KES'
     or v_payment.amount_subunits <> coalesce(p_amount_subunits, -1)
     or coalesce(pg_catalog.upper(p_currency), '') <> v_payment.currency
     or coalesce(p_paid_status, '') <> 'success'
     or v_payment.billing_interval not in ('monthly', 'yearly') then
    return false;
  end if;
  if v_payment.status = 'success' then return true; end if;
  if v_payment.status not in ('initialized', 'pending') then return false; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_payment.operator_user_id::text),
    pg_catalog.hashtext('courtney_access')
  );

  update public.operator_payments
  set status = 'success', verified_at = coalesce(p_paid_at, v_now), updated_at = v_now
  where id = v_payment.id;

  select s.* into v_subscription
  from public.operator_subscriptions as s
  where s.operator_user_id = v_payment.operator_user_id
    and s.service_code = 'courtney_access'
  order by (s.status = 'active') desc, s.updated_at desc
  limit 1
  for update;

  if found and v_subscription.status = 'active'
     and v_subscription.current_period_end > v_now then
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

revoke all on function public.reserve_operator_subscription_payment(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.fulfill_paystack_courtney_subscription(text, bigint, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.reserve_operator_subscription_payment(uuid, text, text, text) to service_role;
grant execute on function public.fulfill_paystack_courtney_subscription(text, bigint, text, text, timestamptz) to service_role;
