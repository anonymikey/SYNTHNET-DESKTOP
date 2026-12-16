-- Atomic, one-time desktop linking exchange. Apply after 20261212090000_operator_managed_services.sql.
-- The desktop credential is provided only at exchange time; the database receives its SHA-256 hash.

create or replace function public.complete_desktop_link(
  p_request_id uuid,
  p_verifier_sha256 text,
  p_credential_sha256 text
)
returns table (
  installation_id uuid,
  operator_user_id uuid,
  display_name text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operator_user_id uuid;
  v_display_name text;
  v_installation_id uuid;
begin
  if p_verifier_sha256 !~ '^[0-9a-f]{64}$' or p_credential_sha256 !~ '^[0-9a-f]{64}$' then
    return;
  end if;

  update public.desktop_link_requests as r
     set status = 'consumed', consumed_at = pg_catalog.now()
   where r.id = p_request_id
     and r.verifier_sha256 = p_verifier_sha256
     and r.status = 'approved'
     and r.expires_at > pg_catalog.now()
  returning r.approved_operator_user_id, r.display_name
       into v_operator_user_id, v_display_name;

  if v_operator_user_id is null then
    return;
  end if;

  insert into public.operator_installations (
    operator_user_id, display_name, credential_sha256
  ) values (
    v_operator_user_id, v_display_name, p_credential_sha256
  ) returning id into v_installation_id;

  return query select v_installation_id, v_operator_user_id, v_display_name;
end;
$$;

revoke all on function public.complete_desktop_link(uuid, text, text) from public, anon, authenticated;
grant execute on function public.complete_desktop_link(uuid, text, text) to service_role;
