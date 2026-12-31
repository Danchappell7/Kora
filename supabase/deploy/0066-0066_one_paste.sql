-- ============================================================
-- KANBO — database update 0066 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0066_getting_in.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0066 0066
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

-- >>>>>>>>>> 0066_getting_in.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0066 · Getting in
--
--   1. An invitation can be accepted with the account somebody is in (public.invite_claims). The email carries a
--      secret of its own, used once and good for seven days: whoever opens the link while signed in joins with that
--      account, whatever its address. Joining does what claim_invites (0042) does and no more. Invitations accepted
--      by their own address work as they always have.
--   2. Sign in with Apple (public.apple_grants): what Apple needs to hear from us when an account is deleted.
--      apple_orphans gives the ones nobody signs in with any more, to try again.
--   3. A member's row keeps the address they were invited at, and from now on their account can have another one. So
--      two things that went by the row's address go by the account: who may read a row (the policy from 0042), and
--      who is a member already when somebody is invited (invite_member, 0041).
--
-- Only the server reads the two tables, and only the secret's digest is kept. Nobody notices anything until the
-- functions are renewed. It needs 0042, 0046 and 0047 and gets on with everything after them in any order. Running it
-- twice changes nothing. If 0041 or 0042 is ever run again, run this once more after it.
-- Undo: supabase/rollback/0066_getting_in_undo.sql
-- ============================================================

-- both the new table and the policy lock workspace_members for a moment: rather give up than hold everybody up
set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null
     or (select count(*) from public.schema_migrations where version in ('0042', '0046', '0047')) < 3 then
    raise exception '0066 needs Kanbo''s earlier database updates first (0042, 0046 and 0047).';
  end if;
end $pre$;

-- ---------- 1. invitations that go with the person ----------
create table if not exists public.invite_claims (
  member_id  uuid primary key references public.workspace_members (id) on delete cascade,   -- withdrawn: gone with it
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),                     -- sha-256 of the 43 characters in the link
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at    timestamptz,
  used_by    uuid
);
alter table public.invite_claims enable row level security;      -- no policies: only the functions below
revoke all on table public.invite_claims from public, anon, authenticated;

-- What this link is for the person asking. Changes nothing. One answer, "gone", for every link that can't be used:
-- it never says why. "mine": it was sent to the caller's own address, so there's nothing to ask them.
create or replace function public.invite_claim_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := auth.uid(); my_email text := public.my_confirmed_email();
  c public.invite_claims; m public.workspace_members; w public.workspaces;
begin
  if coalesce(my_email, '') = '' then return jsonb_build_object('status', 'unconfirmed'); end if;
  if exists (select 1 from public.profiles p where p.id = me and p.suspended) then return jsonb_build_object('status', 'blocked'); end if;
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then return jsonb_build_object('status', 'gone'); end if;
  select x.* into c from public.invite_claims x where x.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if c.member_id is null then return jsonb_build_object('status', 'gone'); end if;
  select x.* into m from public.workspace_members x where x.id = c.member_id;
  select x.* into w from public.workspaces x where x.id = m.workspace_id;
  if w.owner_id = me or exists (select 1 from public.workspace_members x
                                 where x.workspace_id = w.id and x.user_id = me and x.status = 'active') then
    return jsonb_build_object('status', 'member', 'workspace_id', w.id, 'workspace', w.name, 'mine', lower(btrim(m.email)) = my_email);
  end if;
  -- (the last line: they were invited at their own address as well. They come in by that one, as always. With both
  -- they'd be in the team twice, and taking one away would leave them in)
  if c.used_at is not null or c.expires_at <= now() or m.status <> 'invited' or m.user_id is not null
     or (lower(btrim(m.email)) <> my_email and exists (select 1 from public.workspace_members x
          where x.workspace_id = w.id and x.status = 'invited' and x.user_id is null and lower(btrim(x.email)) = my_email)) then
    return jsonb_build_object('status', 'gone');
  end if;
  return jsonb_build_object('status', 'open', 'workspace', w.name, 'email', m.email, 'mine', lower(btrim(m.email)) = my_email);
end; $$;

-- Joining with it. What follows the update is claim_invites' own (0042): if one changes, so must the other.
create or replace function public.claim_invite(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); look jsonb; m public.workspace_members; who text := public.kanbo_person_name(me);
begin
  -- two people with one link: the second waits here, and is then told what's true by that time
  select x.* into m from public.workspace_members x
   where x.id = (select c.member_id from public.invite_claims c where c.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'))
     for update;
  look := public.invite_claim_info(p_token);
  if look ->> 'status' <> 'open' then return look; end if;

  -- (somebody else's invitation: the name on the row was theirs too. Every later line in the history goes by it)
  update public.workspace_members
     set user_id = me, status = 'active', name = case when (look ->> 'mine')::boolean then name when who like '%@%' then '' else who end
   where id = m.id and status = 'invited' and user_id is null;
  update public.invite_claims set used_at = now(), used_by = me where member_id = m.id;

  -- What 0046 and 0047 have just written about it gives the row's address as this person's, which it needn't be.
  -- Webhooks and the history get the person, without any address.
  who := split_part(who, '@', 1);
  update public.webhook_outbox o set payload = o.payload #- '{member,email}'
   where o.workspace_id = m.workspace_id and o.event = 'member.joined' and o.resource_id = m.id::text and o.created_at = now();
  update public.audit_events a
     set detail = a.detail - 'email', target_title = who, actor_name = case when a.actor_id = me then who else a.actor_name end
   where a.workspace_id = m.workspace_id and a.target_kind = 'member' and a.target_id = me::text and a.created_at = now();

  -- an invite from a workspace whose owner is in good standing lets you in (never lifts a suspension or an admin's
  -- revocation: not this account's, and not that of the account the invitation was for)
  if not public.access_revoked(me)
     and not exists (select 1 from auth.users u left join public.profiles p on p.id = u.id
                      where lower(btrim(u.email)) = lower(btrim(m.email)) and (coalesce(p.suspended, false) or public.access_revoked(u.id)))
     and exists (select 1 from public.workspaces w left join public.profiles o on o.id = w.owner_id
                  where w.id = m.workspace_id and coalesce(o.approved, true) and not coalesce(o.suspended, false)) then
    perform set_config('kanbo.trusted', 'on', true);
    update public.profiles set approved = true where id = me and not approved and not suspended;
    perform set_config('kanbo.trusted', 'off', true);
  end if;
  return jsonb_build_object('status', 'joined', 'workspace_id', m.workspace_id, 'workspace', look ->> 'workspace');
end; $$;

-- ---------- 2. Sign in with Apple ----------
create table if not exists public.apple_grants (
  sub           text not null check (char_length(sub) between 1 and 255),     -- Apple's id for the person
  client_id     text not null check (char_length(client_id) between 1 and 255),   -- the website's or the app's
  refresh_token text not null check (char_length(refresh_token) between 1 and 4096),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  tried_at      timestamptz,                                                  -- when Apple was last asked to end it
  primary key (sub, client_id)
);
alter table public.apple_grants enable row level security;       -- no policies: only the server
revoke all on table public.apple_grants from public, anon, authenticated;

-- SERVICE ROLE ONLY. The ones nobody in Kanbo signs in with: an account that's gone, or a sign-in that was never
-- finished. A day old, because the website's is kept a moment before Supabase knows the person. The ones never tried,
-- or longest ago, come first.
create or replace function public.apple_orphans(p_limit int default 20) returns table (sub text, client_id text, refresh_token text)
language sql security definer set search_path = public as $$
  with old as (
    select g.sub as s, g.client_id as c from public.apple_grants g
     where g.updated_at < now() - interval '1 day'
       and not exists (select 1 from auth.identities i where i.provider = 'apple' and i.identity_data ->> 'sub' = g.sub)
     order by g.tried_at nulls first, g.updated_at
     limit least(greatest(coalesce(p_limit, 20), 0), 100) for update of g skip locked
  )
  update public.apple_grants g set tried_at = now() from old where g.sub = old.s and g.client_id = old.c
  returning g.sub, g.client_id, g.refresh_token;
$$;

-- ---------- 3. by the account, not by the row's address ----------
-- 0042's, except the third line: an invitation is yours to read by its address only for as long as nobody has it.
drop policy if exists "see members of my workspaces" on public.workspace_members;
create policy "see members of my workspaces" on public.workspace_members
  for select using (
    public.is_member(workspace_id)
    or user_id = auth.uid()
    or (user_id is null and lower(email) = (select public.my_confirmed_email()))
    or exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid())
  );

-- 0041's, and two things more. It knows somebody who's in already with an account of this address, whatever address
-- their invitation went to: they would have been in the team twice. And where somebody else joined with the invitation
-- to this address (a colleague it was forwarded to), their row takes their own address, so that whoever it was meant for
-- can still be invited.
create or replace function public.invite_member(p_ws uuid, p_email text, p_name text default '', p_role text default 'member')
returns public.workspace_members
language plpgsql security definer set search_path = public as $$
declare
  caller text := public.ws_role(p_ws);
  e text := lower(btrim(p_email));
  existing public.workspace_members;
  row public.workspace_members;
  theirs text;
begin
  if caller not in ('owner', 'admin') then raise exception 'not authorized'; end if;
  if p_role not in ('admin', 'member', 'guest') then raise exception 'invalid role'; end if;
  if p_role = 'admin' and caller <> 'owner' then raise exception 'only the owner can add admins'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email'; end if;
  select * into existing from public.workspace_members where workspace_id = p_ws and lower(email) = e;
  if existing.status = 'active' then
    select lower(btrim(u.email)) into theirs from auth.users u where u.id = existing.user_id;
    if theirs <> e and not exists (select 1 from public.workspace_members x where x.workspace_id = p_ws and lower(btrim(x.email)) = theirs) then
      update public.workspace_members set email = theirs where id = existing.id;
      existing := null;
    end if;
  end if;
  if (existing.id is not null and existing.status = 'active')
     or exists (select 1 from public.workspace_members m join auth.users u on u.id = m.user_id
                 where m.workspace_id = p_ws and m.status = 'active' and lower(btrim(u.email)) = e) then
    raise exception 'already a member — change their role from the team list';
  end if;
  insert into public.workspace_members (workspace_id, email, name, role, status)
  values (p_ws, e, coalesce(p_name, ''), p_role, 'invited')
  on conflict (workspace_id, email) do update set role = excluded.role, name = excluded.name
    where public.workspace_members.status = 'invited'
  returning * into row;
  return row;
end; $$;

-- ---------- 4. who may call what ----------
do $grants$ declare f text; begin
  foreach f in array array['public.invite_claim_info(text)', 'public.claim_invite(text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  revoke execute on function public.apple_orphans(int) from public, anon, authenticated;
  begin
    grant execute on function public.apple_orphans(int) to service_role;
    grant select, insert, update, delete on public.invite_claims, public.apple_grants to service_role;
  exception when undefined_object then null; end;
end $grants$;

insert into public.schema_migrations (version) values ('0066') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0066') as recorded,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('invite_claims', 'apple_grants'))
--     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('invite_claims', 'apple_grants'))
--     and not has_table_privilege('authenticated', 'public.invite_claims', 'select,insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.apple_grants', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.invite_claims', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.apple_grants', 'select,insert,update,delete') as closed,
--   has_function_privilege('authenticated', 'public.claim_invite(text)', 'execute')
--     and has_function_privilege('authenticated', 'public.invite_claim_info(text)', 'execute')
--     and not has_function_privilege('anon', 'public.claim_invite(text)', 'execute')
--     and not has_function_privilege('anon', 'public.invite_claim_info(text)', 'execute') as signed_in_only,
--   not has_function_privilege('authenticated', 'public.apple_orphans(int)', 'execute')
--     and (select count(*) = 0 from public.apple_orphans(0)) as server_only,
--   exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'workspace_members'
--     and policyname = 'see members of my workspaces' and qual ilike '%user_id is null%') as by_the_account;
-- <<<<<<<<<< end of 0066_getting_in.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0066 as (
    select
      exists (select 1 from public.schema_migrations where version = '0066') as recorded,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('invite_claims', 'apple_grants'))
        and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('invite_claims', 'apple_grants'))
        and not has_table_privilege('authenticated', 'public.invite_claims', 'select,insert,update,delete')
        and not has_table_privilege('authenticated', 'public.apple_grants', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.invite_claims', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.apple_grants', 'select,insert,update,delete') as closed,
      has_function_privilege('authenticated', 'public.claim_invite(text)', 'execute')
        and has_function_privilege('authenticated', 'public.invite_claim_info(text)', 'execute')
        and not has_function_privilege('anon', 'public.claim_invite(text)', 'execute')
        and not has_function_privilege('anon', 'public.invite_claim_info(text)', 'execute') as signed_in_only,
      not has_function_privilege('authenticated', 'public.apple_orphans(int)', 'execute')
        and (select count(*) = 0 from public.apple_orphans(0)) as server_only,
      exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'workspace_members'
        and policyname = 'see members of my workspaces' and qual ilike '%user_id is null%') as by_the_account
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0066 v, jsonb_each(to_jsonb(v)) e) as "0066",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0066 ' || e.key as k from v0066 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
