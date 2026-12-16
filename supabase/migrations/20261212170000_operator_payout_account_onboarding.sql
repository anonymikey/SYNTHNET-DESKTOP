-- Operator payout-account onboarding for SYNTHNET-managed Courtney payments.
-- The website server encrypts raw payout details before they reach this schema.
-- Apply only after review; no live provider calls are made by this migration.

create table if not exists public.operator_payout_account_requests (
  id uuid primary key,
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  account_type text not null check (account_type in ('till', 'paybill', 'bank_paybill')),
  masked_identifier text not null check (char_length(masked_identifier) between 4 and 16),
  details_ciphertext text,
  details_nonce text,
  details_tag text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  data_use_acknowledged boolean not null default true check (data_use_acknowledged is true),
  consented_at timestamptz not null default now(),
  notice_version text not null check (char_length(notice_version) between 1 and 32),
  review_note text check (review_note is null or char_length(review_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  unique (id, operator_user_id, account_type),
  check (
    (status = 'pending' and details_ciphertext is not null and details_nonce is not null and details_tag is not null and reviewed_at is null and reviewed_by is null)
    or
    (status in ('approved', 'rejected') and details_ciphertext is null and details_nonce is null and details_tag is null and reviewed_at is not null)
  )
);
create unique index if not exists operator_one_pending_payout_request_idx
  on public.operator_payout_account_requests(operator_user_id) where status = 'pending';
create index if not exists operator_payout_request_queue_idx
  on public.operator_payout_account_requests(created_at) where status = 'pending';

create table if not exists public.operator_payout_account_mappings (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  payment_account_id bigint not null check (payment_account_id > 0),
  account_type text not null check (account_type in ('till', 'paybill', 'bank_paybill')),
  masked_label text not null check (char_length(masked_label) between 4 and 120),
  status text not null check (status in ('active', 'superseded')),
  source_request_id uuid not null unique,
  activated_at timestamptz not null default now(),
  activated_by uuid references auth.users(id) on delete set null,
  superseded_at timestamptz,
  foreign key (source_request_id, operator_user_id, account_type)
    references public.operator_payout_account_requests(id, operator_user_id, account_type) on delete cascade
);
create unique index if not exists operator_one_active_payout_mapping_idx
  on public.operator_payout_account_mappings(operator_user_id) where status = 'active';
create unique index if not exists operator_unique_active_payment_account_id_idx
  on public.operator_payout_account_mappings(payment_account_id) where status = 'active';
create index if not exists operator_payout_mapping_history_idx
  on public.operator_payout_account_mappings(operator_user_id, activated_at desc);

create table if not exists public.operator_payout_account_audit (
  id uuid primary key default gen_random_uuid(),
  operator_user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid references public.operator_payout_account_requests(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  event_type text not null check (event_type in ('request_submitted', 'request_approved', 'request_rejected')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists operator_payout_audit_owner_time_idx
  on public.operator_payout_account_audit(operator_user_id, created_at desc);

alter table public.operator_payout_account_requests enable row level security;
alter table public.operator_payout_account_requests force row level security;
alter table public.operator_payout_account_mappings enable row level security;
alter table public.operator_payout_account_mappings force row level security;
alter table public.operator_payout_account_audit enable row level security;
alter table public.operator_payout_account_audit force row level security;

revoke all on public.operator_payout_account_requests from anon, authenticated, service_role;
revoke all on public.operator_payout_account_mappings from anon, authenticated, service_role;
revoke all on public.operator_payout_account_audit from anon, authenticated, service_role;
grant select on public.operator_payout_account_requests to service_role;
grant select on public.operator_payout_account_mappings to service_role;
grant select on public.operator_payout_account_audit to service_role;

create or replace function public.create_operator_payout_account_request(
  p_id uuid,
  p_operator_user_id uuid,
  p_account_type text,
  p_masked_identifier text,
  p_details_ciphertext text,
  p_details_nonce text,
  p_details_tag text,
  p_notice_version text,
  p_data_use_acknowledged boolean
)
returns table (request_id uuid, request_status text, submitted_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_created_at timestamptz;
begin
  if auth.uid() is null or auth.uid() is distinct from p_operator_user_id then
    raise exception 'operator identity mismatch';
  end if;

  if p_id is null or p_operator_user_id is null
     or p_account_type not in ('till', 'paybill', 'bank_paybill')
     or p_masked_identifier is null or char_length(p_masked_identifier) not between 4 and 16
     or p_details_ciphertext is null or p_details_ciphertext = ''
     or p_details_nonce is null or p_details_tag is null
     or p_notice_version is null or char_length(p_notice_version) not between 1 and 32
     or p_data_use_acknowledged is distinct from true then
    raise exception 'invalid payout account request';
  end if;

  if not exists (
    select 1 from public.operator_subscriptions as s
    where s.operator_user_id = p_operator_user_id
      and s.service_code = 'courtney_access'
      and s.status = 'active'
      and s.current_period_end > pg_catalog.now()
  ) then
    raise exception 'active Courtney access required';
  end if;

  insert into public.operator_payout_account_requests (
    id, operator_user_id, account_type, masked_identifier,
    details_ciphertext, details_nonce, details_tag, data_use_acknowledged, notice_version
  ) values (
    p_id, p_operator_user_id, p_account_type, p_masked_identifier,
    p_details_ciphertext, p_details_nonce, p_details_tag, p_data_use_acknowledged, p_notice_version
  ) returning created_at into v_created_at;

  insert into public.operator_payout_account_audit (
    operator_user_id, request_id, actor_user_id, event_type, metadata
  ) values (
    p_operator_user_id, p_id, p_operator_user_id, 'request_submitted',
    pg_catalog.jsonb_build_object('account_type', p_account_type, 'notice_version', p_notice_version)
  );

  return query select p_id, 'pending'::text, v_created_at;
end;
$function$;

create or replace function public.review_operator_payout_account_request(
  p_request_id uuid,
  p_admin_user_id uuid,
  p_approve boolean,
  p_payment_account_id bigint default null,
  p_masked_label text default null,
  p_review_note text default null
)
returns table (request_id uuid, request_status text, mapping_id uuid)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request public.operator_payout_account_requests%rowtype;
  v_mapping_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if p_request_id is null or p_admin_user_id is null or p_approve is null
     or (p_review_note is not null and char_length(p_review_note) > 500) then
    raise exception 'invalid payout account review';
  end if;

  select r.* into v_request
  from public.operator_payout_account_requests as r
  where r.id = p_request_id and r.status = 'pending'
  for update;
  if not found then raise exception 'payout request is not pending'; end if;

  if p_approve then
    if p_payment_account_id is null or p_payment_account_id <= 0
       or p_masked_label is null or char_length(p_masked_label) not between 4 and 120 then
      raise exception 'valid Courtney account mapping required';
    end if;

    update public.operator_payout_account_mappings
       set status = 'superseded', superseded_at = v_now
     where operator_user_id = v_request.operator_user_id and status = 'active';

    insert into public.operator_payout_account_mappings (
      operator_user_id, payment_account_id, account_type, masked_label,
      status, source_request_id, activated_at, activated_by
    ) values (
      v_request.operator_user_id, p_payment_account_id, v_request.account_type,
      p_masked_label, 'active', v_request.id, v_now, p_admin_user_id
    ) returning id into v_mapping_id;

    update public.operator_payout_account_requests
       set status = 'approved', details_ciphertext = null, details_nonce = null,
           details_tag = null, review_note = nullif(pg_catalog.btrim(p_review_note), ''),
           reviewed_at = v_now, reviewed_by = p_admin_user_id, updated_at = v_now
     where id = v_request.id;

    insert into public.operator_payout_account_audit (
      operator_user_id, request_id, actor_user_id, event_type, metadata
    ) values (
      v_request.operator_user_id, v_request.id, p_admin_user_id, 'request_approved',
      pg_catalog.jsonb_build_object(
        'account_type', v_request.account_type,
        'payment_account_id', p_payment_account_id,
        'masked_identifier', v_request.masked_identifier,
        'mapping_id', v_mapping_id
      )
    );

    return query select v_request.id, 'approved'::text, v_mapping_id;
  else
    update public.operator_payout_account_requests
       set status = 'rejected', details_ciphertext = null, details_nonce = null,
           details_tag = null, review_note = nullif(pg_catalog.btrim(p_review_note), ''),
           reviewed_at = v_now, reviewed_by = p_admin_user_id, updated_at = v_now
     where id = v_request.id;

    insert into public.operator_payout_account_audit (
      operator_user_id, request_id, actor_user_id, event_type, metadata
    ) values (
      v_request.operator_user_id, v_request.id, p_admin_user_id, 'request_rejected',
      pg_catalog.jsonb_build_object('account_type', v_request.account_type)
    );

    return query select v_request.id, 'rejected'::text, null::uuid;
  end if;
end;
$function$;

revoke all on function public.create_operator_payout_account_request(uuid, uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.review_operator_payout_account_request(uuid, uuid, boolean, bigint, text, text) from public, anon, authenticated;
revoke all on function public.review_operator_payout_account_request(uuid, uuid, boolean, bigint, text, text) from service_role;
grant execute on function public.create_operator_payout_account_request(uuid, uuid, text, text, text, text, text, text, boolean) to authenticated;
grant execute on function public.review_operator_payout_account_request(uuid, uuid, boolean, bigint, text, text) to service_role;
