-- Undo 0066 (getting in). Links that were sent let people join only by their own address again, as before; whoever has
-- joined stays. Kanbo forgets what Apple needs to hear when an account that signs in with Apple is deleted, so
-- take "Continue with Apple" off first (DEPLOYMENT.md, Step 28).
begin;
set local lock_timeout = '3s';
drop function if exists public.claim_invite(text);
drop function if exists public.invite_claim_info(text);
drop function if exists public.apple_orphans(int);
drop table if exists public.invite_claims;
drop table if exists public.apple_grants;
-- 0066's policy on workspace_members stays. It's stricter than 0042's and needs nothing that goes: without it,
-- whoever signs up with an invited address could read the row of the person who joined with that invitation.
-- 0041's own version again
create or replace function public.invite_member(p_ws uuid, p_email text, p_name text default '', p_role text default 'member')
returns public.workspace_members
language plpgsql security definer set search_path = public as $$
declare
  caller text := public.ws_role(p_ws);
  e text := lower(btrim(p_email));
  existing public.workspace_members;
  row public.workspace_members;
begin
  if caller not in ('owner', 'admin') then raise exception 'not authorized'; end if;
  if p_role not in ('admin', 'member', 'guest') then raise exception 'invalid role'; end if;
  if p_role = 'admin' and caller <> 'owner' then raise exception 'only the owner can add admins'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email'; end if;
  select * into existing from public.workspace_members where workspace_id = p_ws and lower(email) = e;
  if existing.id is not null and existing.status = 'active' then
    raise exception 'already a member — change their role from the team list';
  end if;
  insert into public.workspace_members (workspace_id, email, name, role, status)
  values (p_ws, e, coalesce(p_name, ''), p_role, 'invited')
  on conflict (workspace_id, email) do update set role = excluded.role, name = excluded.name
    where public.workspace_members.status = 'invited'
  returning * into row;
  return row;
end; $$;
delete from public.schema_migrations where version = '0066';
commit;
