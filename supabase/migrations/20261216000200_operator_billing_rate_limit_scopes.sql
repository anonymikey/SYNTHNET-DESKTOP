-- Add authenticated operator-billing scopes to the shared abuse-control limiter.
-- Prerequisite: 20261214120000_operator_abuse_controls.sql.

alter table public.operator_api_rate_limit_buckets
  drop constraint if exists operator_api_rate_limit_buckets_scope_check;

alter table public.operator_api_rate_limit_buckets
  add constraint operator_api_rate_limit_buckets_scope_check check (scope in (
    'auth_link_ip', 'auth_link_email', 'auth_link_email_day',
    'auth_verify_ip', 'auth_verify_token',
    'device_start_ip', 'device_start_verifier',
    'device_approve_ip', 'device_approve_user',
    'device_poll_ip', 'device_poll_verifier',
    'courtney_operator_billing_start', 'courtney_operator_billing_status'
  ));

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
       'device_poll_ip', 'device_poll_verifier',
       'courtney_operator_billing_start', 'courtney_operator_billing_status'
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

revoke all on function public.consume_operator_api_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_operator_api_rate_limit(text, text, integer, integer) to service_role;
