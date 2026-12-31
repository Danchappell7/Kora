-- ============================================================
-- KANBO — database update 0065 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0065_phone_app.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0065 0065
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

-- >>>>>>>>>> 0065_phone_app.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0065 · The phone app
--
--   1. Phones (public.app_devices): one row for each phone with the app on it, for as long as somebody is signed in
--      there: where Apple or Google deliver its notices, and whether they may show names and titles. Signing out,
--      on that phone or from anywhere, ends it; so does somebody else signing in there.
--   2. The phone's own key (kanbo_dk_…). A widget, a button on a notice and the share sheet run while Kanbo itself is
--      asleep, so they can't use its sign-in. The key goes to the function "device", which can read today's list, add a
--      task, tick one off, move it and comment on it: nothing else. Only its digest is kept here.
--   3. What sending a notice needs: somebody's phones, and the number on the icon (what's unread in every
--      workspace's Inbox and CRM).
--   4. The time zone somebody's device is in (public.device_zones), so a task due at 15:00 rings at their 15:00.
--
-- Nobody but the server reads any of it, and nothing changes until the functions and their keys are in. It needs 0046,
-- 0048 and 0050 and gets on with everything after them in any order. Running it twice changes nothing.
-- If 0046 or 0050 is ever run again, run this once more after it: they write api_idempotency_commit without the
-- phones in it. Undo: supabase/rollback/0065_phone_app_undo.sql
-- ============================================================

-- the tie to auth.sessions locks that table for a moment: rather give up than hold up somebody signing in
set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null
     or (select count(*) from public.schema_migrations where version in ('0046', '0048', '0050')) < 3 then
    raise exception '0065 needs Kanbo''s earlier database updates first (0046, 0048 and 0050).';
  end if;
end $pre$;

-- ---------- 1. phones ----------
create table if not exists public.app_devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  session_id  uuid not null,                                   -- the sign-in it belongs to
  install_id  uuid not null unique,                            -- made by the app; a new one once it's installed again
  platform    text not null check (platform in ('ios', 'android')),
  name        text check (char_length(name) <= 80),            -- "iPhone 17"
  app_version text check (char_length(app_version) <= 40),
  handle      text,                                            -- where Apple or Google deliver. None: notices are off there
  handle_kind text check (handle_kind in ('apns', 'fcm', 'fid')),
  handle_env  text not null default 'production' check (handle_env in ('production', 'sandbox')),   -- sandbox: a build made in Xcode
  details     boolean not null default true,                   -- false: "Something new in your Inbox", no names or titles
  key_hash    text unique,
  key_used_at timestamptz,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz not null default now(),              -- when the app was last opened
  push_ok_at  timestamptz,
  constraint app_devices_address check (
    (handle is null) = (handle_kind is null)
    and (handle is null or case when handle_kind = 'apns' then platform = 'ios' and handle ~ '^[0-9a-f]{64,200}$'
                                else platform = 'android' and handle ~ '^[A-Za-z0-9_:.-]+$' and char_length(handle) between 10 and 1000 end))
);
create unique index if not exists app_devices_handle_key on public.app_devices (handle_kind, handle) where handle is not null;
create index if not exists app_devices_user_idx on public.app_devices (user_id, seen_at desc);
create index if not exists app_devices_session_idx on public.app_devices (session_id);
alter table public.app_devices enable row level security;      -- no policies: only the functions below
revoke all on table public.app_devices from public, anon, authenticated;

-- Signed out: the row goes with the sign-in. (Every function below asks for the sign-in as well, so where this isn't
-- allowed a phone that's signed out is still a phone that's signed out.)
do $tie$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_devices_session_fkey') then
    alter table public.app_devices add constraint app_devices_session_fkey
      foreign key (session_id) references auth.sessions (id) on delete cascade;
  end if;
exception when insufficient_privilege then
  raise notice 'app_devices isn''t tied to auth.sessions (%). Signed-out phones are left out all the same.', sqlerrm;
end $tie$;

create or replace function public.session_alive(p_session uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = p_user and (s.not_after is null or s.not_after > now()));
$$;

-- At every start of the app, and when its address changes. What it's given is what's kept: no address = notices off.
create or replace function public.save_app_device(p_install uuid, p_platform text, p_name text default null, p_version text default null,
  p_handle text default null, p_handle_kind text default null, p_handle_env text default null, p_details boolean default true)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); sess uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid; rid uuid;
begin
  if me is null or sess is null or p_install is null or not public.session_alive(sess, me) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  -- somebody else on this phone, or a new sign-in: a new row, so no old key and no old answers kept for it. An address
  -- belongs to whoever is signed in there now
  delete from public.app_devices d
   where (d.install_id = p_install and (d.user_id <> me or d.session_id <> sess))
      or (d.handle_kind = p_handle_kind and d.handle = p_handle and d.install_id <> p_install);
  -- (somebody still waiting to be let in, or suspended, has none of their own; but the last person's is gone, so not an
  -- error: that would bring it back)
  if not public.can_act() then
    delete from public.app_devices d where d.install_id = p_install;
    return null;
  end if;
  insert into public.app_devices as d (user_id, session_id, install_id, platform, name, app_version, handle, handle_kind, handle_env, details)
  values (me, sess, p_install, p_platform, nullif(left(btrim(p_name), 80), ''), nullif(left(btrim(p_version), 40), ''),
          p_handle, p_handle_kind, coalesce(p_handle_env, 'production'), coalesce(p_details, true))
  on conflict (install_id) do update
     set name = excluded.name, app_version = excluded.app_version, handle = excluded.handle, handle_kind = excluded.handle_kind,
         handle_env = excluded.handle_env, details = excluded.details, seen_at = now()
   where d.user_id = me and d.session_id = sess and d.platform = excluded.platform
  returning d.id into rid;
  if rid is null then raise exception 'unknown phone' using errcode = '22023'; end if;
  -- ten phones, and none that hasn't been opened for nine months (Google gives those up itself)
  delete from public.app_devices d
   where d.user_id = me and d.id <> rid
     and (d.seen_at < now() - interval '270 days' or not public.session_alive(d.session_id, me)
          or d.id in (select x.id from public.app_devices x where x.user_id = me order by x.seen_at desc, x.id offset 10));
  return rid;
end; $$;

-- Signing out on the phone itself. Open to somebody who is suspended too.
create or replace function public.remove_app_device(p_id uuid) returns void
language sql security definer set search_path = public as $$
  delete from public.app_devices where id = p_id and user_id = auth.uid();
$$;

-- ---------- 2. the phone's key ----------
-- Shown once, to the phone it's for; asking again replaces it.
create or replace function public.app_device_key(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare plain text := 'kanbo_dk_' || public.kanbo_random_token(32);
begin
  if auth.uid() is null or not public.can_act() then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.app_devices d set key_hash = public.api_key_digest(plain), key_used_at = null
   where d.id = p_id and d.user_id = auth.uid() and d.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
     and public.session_alive(d.session_id, d.user_id);
  if not found then raise exception 'unknown phone' using errcode = '22023'; end if;
  return plain;
end; $$;

-- SERVICE ROLE ONLY. Whose phone is this? None once it's signed out, its person can't act, or it hasn't been used for 90 days.
create or replace function public.verify_device_key(p_key text) returns table (key_id uuid, user_id uuid)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare d public.app_devices;
begin
  if p_key is null or p_key !~ '^kanbo_dk_[A-Za-z0-9_-]{43}$' then return; end if;
  select x.* into d from public.app_devices x where x.key_hash = public.api_key_digest(p_key);
  if d.id is null or greatest(d.seen_at, d.key_used_at) < now() - interval '90 days'
     or not public.session_alive(d.session_id, d.user_id) or not public.user_can_act(d.user_id) then return; end if;
  if d.key_used_at is null or d.key_used_at < now() - interval '1 hour' then
    update public.app_devices x set key_used_at = now() where x.id = d.id;
  end if;
  key_id := d.id; user_id := d.user_id;
  return next;
end; $$;

-- SERVICE ROLE ONLY. A phone that was signed out without a connection says so later, with the key it had.
create or replace function public.forget_device_key(p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_key is null or p_key !~ '^kanbo_dk_[A-Za-z0-9_-]{43}$' then return false; end if;
  delete from public.app_devices d where d.key_hash = public.api_key_digest(p_key);
  return found;
end; $$;

-- An answer kept for a repeated request (0046, 0050): the phone's row is a third kind of key.
create or replace function public.api_idempotency_commit(p_key_id uuid, p_idem_key text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  update public.api_idempotency i set committed_at = coalesce(i.committed_at, now())
   where i.key_id = p_key_id and i.idem_key = p_idem_key and i.status = 0
     and (exists (select 1 from public.api_keys k where k.id = p_key_id and k.user_id = auth.uid())
          or exists (select 1 from public.mcp_oauth_grants g where g.id = p_key_id and g.user_id = auth.uid())
          or exists (select 1 from public.app_devices d where d.id = p_key_id and d.user_id = auth.uid()));
end; $$;
drop trigger if exists trg_app_device_idempotency on public.app_devices;
create trigger trg_app_device_idempotency after delete on public.app_devices
  for each row execute function public.mcp_idempotency_forget();

-- ---------- 3. sending ----------
-- Internal: what's unread, in every workspace, as the app's own Inbox counts it (src/lib/businesses.ts, inboxEverywhere):
-- not what they did themselves, and nothing about a task or a project they can't see (any more).
create or replace function public.inbox_unread_for(p_user uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare n integer := 0; c integer := 0;
begin
  execute format($q$
    select count(*) from (
      select a.id from public.activity a
       where a.user_id = $1 and a.read_at is null and a.archived_at is null
         and a.kind not in ('created', 'status', 'completed', 'reopened', 'deleted')
         and case when a.task_id is not null then %s
                  when a.kind in ('integration', 'email_dropped') then true
                  when a.kind in ('meeting', 'report') then a.meta ->> 'workspaceId' is not null
                  when a.kind in ('update', 'doc_mention') then exists (
                    select 1 from public.projects p where p.id::text = a.meta ->> 'projectId' and %s)
                  else false end
       limit 500) x $q$,
    -- 0058's rule about closed projects, where it's in
    case when to_regprocedure('public.user_can_see_task(uuid,uuid)') is not null then 'public.user_can_see_task($1, a.task_id)'
         else 'exists (select 1 from public.tasks t where t.id = a.task_id and case when t.workspace_id is null then t.user_id = $1 else public.user_ws_role($1, t.workspace_id) <> ''none'' end)' end,
    case when to_regprocedure('public.user_can_see_project(uuid,uuid)') is not null then 'public.user_can_see_project($1, p.id)'
         else 'case when p.workspace_id is null then p.user_id = $1 else public.user_ws_role($1, p.workspace_id) <> ''none'' end' end)
    into n using p_user;
  if to_regclass('public.crm_notices') is not null then
    execute 'select count(*) from (select 1 from public.crm_notices n where n.user_id = $1 and n.read_at is null and public.user_ws_role($1, n.workspace_id) <> ''none'' limit 500) x'
      into c using p_user;
  end if;
  return least(n + c, 999);
end; $$;

-- SERVICE ROLE ONLY. Where a notice for this person goes, phone by phone.
create or replace function public.app_devices_to_push(p_user uuid)
returns table (id uuid, platform text, handle text, handle_kind text, handle_env text, details boolean, seen_at timestamptz, badge integer)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare unread integer;
begin
  if not public.user_can_act(p_user)
     or not exists (select 1 from public.app_devices d where d.user_id = p_user and d.handle is not null) then return; end if;
  unread := public.inbox_unread_for(p_user);
  return query
    select d.id, d.platform, d.handle, d.handle_kind, d.handle_env, d.details, d.seen_at, unread
      from public.app_devices d
     where d.user_id = p_user and d.handle is not null and d.seen_at > now() - interval '270 days'
       and public.session_alive(d.session_id, p_user)
     order by d.seen_at desc;
end; $$;

-- ---------- 4. somebody's time zone ----------
-- A table of its own: teammates can read a person's profile, and where somebody is today is nobody's business.
create table if not exists public.device_zones (
  user_id uuid primary key references auth.users (id) on delete cascade,
  zone    text not null check (char_length(zone) between 1 and 64),
  seen_at timestamptz not null default now()
);
alter table public.device_zones enable row level security;
revoke all on table public.device_zones from public, anon, authenticated;

-- From the website and the app, when they open and it isn't the one they said last. False: that's no time zone.
create or replace function public.save_my_zone(p_zone text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_act() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_zone is null or p_zone !~ '^[A-Za-z][A-Za-z0-9_+/-]{0,63}$' then return false; end if;
  begin
    perform now() at time zone p_zone;
  exception when others then return false;
  end;
  insert into public.device_zones as z (user_id, zone) values (auth.uid(), p_zone)
  on conflict (user_id) do update set zone = excluded.zone, seen_at = now();
  return true;
end; $$;

-- what's due at a time of day, for the reminder at that time
create index if not exists tasks_due_time_idx on public.tasks (due_date) where due_time is not null and status <> 'done';

-- ---------- 5. who may call what ----------
do $grants$ declare f text; begin
  foreach f in array array['public.save_app_device(uuid,text,text,text,text,text,text,boolean)', 'public.remove_app_device(uuid)',
    'public.app_device_key(uuid)', 'public.save_my_zone(text)', 'public.api_idempotency_commit(uuid,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public.session_alive(uuid,uuid)', 'public.inbox_unread_for(uuid)', 'public.app_devices_to_push(uuid)',
    'public.verify_device_key(text)', 'public.forget_device_key(text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    begin execute format('grant execute on function %s to service_role', f); exception when undefined_object then null; end;
  end loop;
  begin
    grant select, insert, update, delete on public.app_devices, public.device_zones to service_role;
  exception when undefined_object then null; end;
end $grants$;

insert into public.schema_migrations (version) values ('0065') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0065') as recorded,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('app_devices', 'device_zones'))
--     and not has_table_privilege('authenticated', 'public.app_devices', 'select,insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.device_zones', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.app_devices', 'select,insert,update,delete') as closed,
--   exists (select 1 from pg_constraint where conname = 'app_devices_session_fkey' and confdeltype = 'c') as ends_with_the_sign_in,
--   not has_function_privilege('authenticated', 'public.verify_device_key(text)', 'execute')
--     and not has_function_privilege('authenticated', 'public.app_devices_to_push(uuid)', 'execute') as server_only,
--   has_function_privilege('authenticated', 'public.save_app_device(uuid,text,text,text,text,text,text,boolean)', 'execute')
--     and not has_function_privilege('anon', 'public.save_app_device(uuid,text,text,text,text,text,text,boolean)', 'execute') as signed_in_only;
-- <<<<<<<<<< end of 0065_phone_app.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0065 as (
    select
      exists (select 1 from public.schema_migrations where version = '0065') as recorded,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('app_devices', 'device_zones'))
        and not has_table_privilege('authenticated', 'public.app_devices', 'select,insert,update,delete')
        and not has_table_privilege('authenticated', 'public.device_zones', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.app_devices', 'select,insert,update,delete') as closed,
      exists (select 1 from pg_constraint where conname = 'app_devices_session_fkey' and confdeltype = 'c') as ends_with_the_sign_in,
      not has_function_privilege('authenticated', 'public.verify_device_key(text)', 'execute')
        and not has_function_privilege('authenticated', 'public.app_devices_to_push(uuid)', 'execute') as server_only,
      has_function_privilege('authenticated', 'public.save_app_device(uuid,text,text,text,text,text,text,boolean)', 'execute')
        and not has_function_privilege('anon', 'public.save_app_device(uuid,text,text,text,text,text,text,boolean)', 'execute') as signed_in_only
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0065 v, jsonb_each(to_jsonb(v)) e) as "0065",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0065 ' || e.key as k from v0065 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
