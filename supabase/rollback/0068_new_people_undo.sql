-- Undo 0068 (new people). Every new account waits for the admin again, and there's no switch any more. Whoever came by
-- themselves, or was invited by somebody who did, and hasn't been approved goes back to the waiting page: without this
-- update nothing would keep the AI, Google and the rest closed for them. Approve the ones you want to keep first, in /admin
-- under New people. Their work is kept either way. What it knew about refused addresses goes too.
begin;
set local lock_timeout = '3s';
drop trigger if exists on_auth_user_new_people on auth.users;
drop trigger if exists trg_profile_door on public.profiles;
drop trigger if exists trg_door_approved on public.profiles;
drop trigger if exists trg_door_suspended on public.profiles;
drop trigger if exists trg_door_request on public.access_requests;
drop trigger if exists trg_door_domain on public.approved_domains;
drop trigger if exists trg_door_joined on public.workspace_members;
drop trigger if exists trg_door_invite on public.workspace_members;
drop trigger if exists trg_door_ask on public.workspace_members;
drop trigger if exists trg_door_owner on public.workspaces;
drop trigger if exists trg_door_name on public.profiles;
drop trigger if exists trg_door_profile on public.profiles;
drop policy if exists "new people: files" on storage.objects;
do $u$ declare t record; f text; was text; now_ text; begin
  if to_regclass('public.notify_queue') is not null then drop trigger if exists trg_z_door_notice on public.notify_queue; end if;
  begin
    drop trigger if exists trg_door_file on storage.objects;
  exception when insufficient_privilege then
    -- (Supabase won't let it go: it stays there and does nothing)
    create or replace function public.door_on_file() returns trigger language plpgsql set search_path = public as $f$ begin return new; end; $f$;
  end;
  for t in select c.relname, g.tgname from pg_trigger g join pg_class c on c.oid = g.tgrelid where g.tgname like 'trg\_door\_guard%' or g.tgname like 'trg\_door\_rows%' loop
    execute format('drop trigger %I on public.%I', t.tgname, t.relname);
  end loop;
  for t in select p.tablename from pg_policies p where p.schemaname = 'public' and p.policyname = 'new people: change' loop
    execute format('drop policy "new people: change" on public.%I', t.tablename);
    execute format('drop policy if exists "new people: add" on public.%I', t.tablename);
  end loop;
  -- the lists in /admin, as their own files left them
  for t in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_accounts', 'admin_account_detail', 'admin_billing', 'admin_workspaces', 'admin_reports') loop
    was := pg_get_functiondef(t.oid);
    now_ := regexp_replace(was, 'left\((coalesce\((?:p|prof)\.(?:first_name|last_name),''''\)|public\.kanbo_person_name\(r\.reporter_id\)), 120\)', '\1', 'g');
    if now_ <> was then execute now_; end if;
  end loop;
  if to_regclass('public.door_people') is not null then
    update public.profiles p set approved = false from public.door_people n where n.user_id = p.id and n.approved_at is null and not p.is_admin;
  end if;
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set'))
              and not exists (select 1 from pg_trigger g where g.tgfoid = p.oid) loop
    execute format('drop function %s', f);
  end loop;
end $u$;
drop table if exists public.door_people, public.door_came, public.door_invited, public.door_mails, public.door_notices, public.door_written, public.door_refused, public.door;
delete from public.schema_migrations where version = '0068';
commit;
