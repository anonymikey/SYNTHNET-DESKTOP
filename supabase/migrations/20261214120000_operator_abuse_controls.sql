-- Abuse protection and bounded cleanup for public operator authentication/pairing endpoints.
-- Apply after the existing operator managed-services and payout migrations.

create table if not exists public.operator_api_rate_limit_buckets (
  scope text not null check (scope in (
    'auth_link_ip', 'auth_link_email', 'auth_link_email_day',
    'auth_verify_ip', 'auth_verify_token',
    'device_start_ip', 'device_start_verifier',
    'device_approve_ip', 'device_approve_user',
    'device_poll_ip', 'device_poll_verifier'
  )),
  subject_hash text not null check (subject_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0),
  expires_at timestamptz not null,
  primary key (scope, subject_hash, window_started_at)
);
create index if not exists operator_api_rate_limit_expiry_idx
  on public.operator_api_rate_limit_buckets(expires_at);

alter table public.operator_api_rate_limit_buckets enable row level security;
alter table public.operator_api_rate_limit_buckets force row level security;
revoke all on public.operator_api_rate_limit_buckets from public, anon, authenticated, service_role;

create or replace function public.consume_operator_api_rate_limit(
  p_scope text,
  p_subject_hash text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_window_start timestamptz;
  v_window_end timestamptz;
  v_count integer;
begin
  if p_scope not in (
       'auth_link_ip', 'auth_link_email', 'auth_link_email_day',
       'auth_verify_ip', 'auth_verify_token',
       'device_start_ip', 'device_start_verifier',
       'device_approve_ip', 'device_approve_user',
       'device_poll_ip', 'device_poll_verifier'
     )
     or p_subject_hash is null or p_subject_hash !~ '^[0-9a-f]{64}$'
     or p_limit is null or p_limit < 1 or p_limit > 200
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'invalid rate limit request';
  end if;

  v_window_start := pg_catalog.to_timestamp(
    pg_catalog.floor(pg_catalog.date_part('epoch', v_now) / p_window_seconds) * p_window_seconds
  );
  v_window_end := v_window_start + pg_catalog.make_interval(secs => p_window_seconds);

  insert into public.operator_api_rate_limit_buckets as b (
    scope, subject_hash, window_started_at, request_count, expires_at
  ) values (
    p_scope, p_subject_hash, v_window_start, 1, v_window_end + interval '7 days'
  )
  on conflict (scope, subject_hash, window_started_at) do update
    set request_count = least(b.request_count + 1, p_limit + 1),
        expires_at = excluded.expires_at
  returning request_count into v_count;

  return query select v_count <= p_limit,
    greatest(1, pg_catalog.ceil(pg_catalog.date_part('epoch', (v_window_end - v_now)))::integer);
end;
$function$;

create or replace function public.cleanup_operator_abuse_data(p_batch_size integer default 500)
returns table (deleted_pairing_requests integer, deleted_rate_limit_buckets integer)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_pairing integer := 0;
  v_buckets integer := 0;
begin
  if p_batch_size is null or p_batch_size < 1 or p_batch_size > 5000 then
    raise exception 'invalid cleanup batch size';
  end if;

  with doomed as (
    select r.id
    from public.desktop_link_requests as r
    where r.expires_at < pg_catalog.clock_timestamp() - interval '1 day'
    order by r.expires_at
    limit p_batch_size
    for update skip locked
  ), deleted as (
    delete from public.desktop_link_requests as r
    using doomed as d
    where r.id = d.id
    returning 1
  ) select pg_catalog.count(*)::integer into v_pairing from deleted;

  with doomed as (
    select b.scope, b.subject_hash, b.window_started_at
    from public.operator_api_rate_limit_buckets as b
    where b.expires_at < pg_catalog.clock_timestamp()
    order by b.expires_at
    limit p_batch_size
    for update skip locked
  ), deleted as (
    delete from public.operator_api_rate_limit_buckets as b
    using doomed as d
    where b.scope = d.scope
      and b.subject_hash = d.subject_hash
      and b.window_started_at = d.window_started_at
    returning 1
  ) select pg_catalog.count(*)::integer into v_buckets from deleted;

  return query select v_pairing, v_buckets;
end;
$function$;

revoke all on function public.consume_operator_api_rate_limit(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.cleanup_operator_abuse_data(integer) from public, anon, authenticated;
grant execute on function public.consume_operator_api_rate_limit(text, text, integer, integer) to service_role;
grant execute on function public.cleanup_operator_abuse_data(integer) to service_role;


create or replace function public.create_operator_device_link_request(
  p_id uuid,
  p_pairing_code_hash text,
  p_verifier_hash text,
  p_display_name text,
  p_expires_at timestamptz
)
returns table (request_id uuid)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_id is null
     or p_pairing_code_hash is null or p_pairing_code_hash !~ '^[0-9a-f]{64}$'
     or p_verifier_hash is null or p_verifier_hash !~ '^[0-9a-f]{64}$'
     or p_display_name is null or pg_catalog.char_length(p_display_name) not between 1 and 80
     or p_display_name ~ '[[:cntrl:]]'
     or p_expires_at is null
     or p_expires_at <= pg_catalog.clock_timestamp()
     or p_expires_at > pg_catalog.clock_timestamp() + interval '12 minutes' then
    raise exception 'invalid device link request';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_verifier_hash, 0));
  update public.desktop_link_requests
     set status = 'cancelled'
   where verifier_sha256 = p_verifier_hash
     and status in ('pending', 'approved');

  insert into public.desktop_link_requests (
    id, pairing_code_sha256, verifier_sha256, display_name, expires_at
  ) values (
    p_id, p_pairing_code_hash, p_verifier_hash, p_display_name, p_expires_at
  );

  return query select p_id;
end;
$function$;

revoke all on function public.create_operator_device_link_request(uuid, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_operator_device_link_request(uuid, text, text, text, timestamptz) to service_role;
