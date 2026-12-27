-- Undo 0062 (the CRM). DELETES every CRM record, list, note, comment, call and
-- workflow in every workspace: export first (CRM > Settings > Data > Full
-- backup > Make a backup).
-- Kanbo's own data is untouched: tasks made in the CRM stay in their "CRM tasks"
-- project, and mailboxes stay connected to Kanbo Mail. That project becomes an
-- ordinary one, except that guests still can't see it or what's in it: one
-- rule on each of Kanbo's tables, "not for guests: <its id>", is all that's
-- left behind.
-- Webhooks that listened only for the CRM's events are deleted; the others stop hearing them.
-- Files: the rows go, and so does the bucket when it's empty. If anyone added a
-- file, empty the buckets "crm-files" and "crm-mail" in Storage first (SQL can't
-- delete stored files), or leave them: without these policies nobody can open them.
-- Run this before undoing 0061 (a CRM mailbox points at a mail account).
-- If it says "canceling statement due to lock timeout", nothing was changed: run it again.
begin;
set local lock_timeout = '2s';

-- the CRM's job of every minute (supabase/schedules/crm.sql), which would have nothing left to look after
do $$
begin
  if to_regclass('cron.job') is not null then execute 'select cron.unschedule(''kanbo-crm'') from cron.job j where j.jobname = ''kanbo-crm'''; end if;
end $$;

do $$
declare r record;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    for r in select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename like 'crm\_%' loop
      execute format('alter publication supabase_realtime drop table public.%I', r.tablename);
    end loop;
  end if;
end $$;

-- Kanbo's own tables and the CRM's, all of them at once or not at all, and let go of while waiting: nobody signing in, opening
-- a task or a file queues behind this. (Dropping a table that points at another needs that other one for a moment too.)
do $$
declare r record; stop_ timestamptz := clock_timestamp() + interval '5 seconds';
  kanbo text := (select string_agg(x, ', ' order by i) from unnest(array['public.tasks', 'public.projects', 'public.sections', 'public.status_updates', 'public.trash', 'public.forms', 'public.goals', 'public.automation_rules',
    'public.custom_field_defs', 'public.approvals', 'public.kudos', 'public.webhooks', 'public.project_members', 'public.email_conversations', 'public.task_emails', 'public.status_update_comments', 'public.status_update_reactions',
    'public.status_update_views']) with ordinality q(x, i) where to_regclass(x) is not null);
begin
  loop
    begin
      perform set_config('lock_timeout', '100ms', true);
      drop policy if exists "crm files read" on storage.objects;
      drop policy if exists "crm files add" on storage.objects;
      drop policy if exists "crm files delete" on storage.objects;
      drop policy if exists "crm mail read" on storage.objects;
      drop policy if exists "crm mail add" on storage.objects;
      drop policy if exists "crm mail delete" on storage.objects;
      execute 'lock table ' || kanbo || ' in access exclusive mode nowait';
      -- (whose the CRM's projects are, noted while it's still known: the rules at the end need it)
      if to_regclass('public.crm_settings') is not null then
        execute $q$select set_config('kanbo.crm_projects', coalesce((select jsonb_object_agg(p, s.workspace_id) from public.crm_settings s, unnest(s.past_project_ids || s.tasks_project_id) p where p is not null), '{}')::text, true)$q$;
      end if;
      -- the tables with everything on them (policies, triggers, indexes)
      for r in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%' loop
        execute format('drop table if exists public.%I cascade', r.relname);
      end loop;
      exit;
    exception when lock_not_available then
      if clock_timestamp() > stop_ then raise exception 'canceling statement due to lock timeout' using errcode = '55P03'; end if;
      perform pg_sleep(0.05);
    end;
  end loop;
end $$;
set local lock_timeout = '2s';

delete from public.storage_cleanup where bucket in ('crm-files', 'crm-mail') and reason = 'crm';
do $$
declare b text;
begin
  foreach b in array array['crm-files', 'crm-mail'] loop
    begin
      if not exists (select 1 from storage.objects where bucket_id = b) then
        delete from storage.buckets where id = b;
      end if;
    exception when others then
      raise notice 'The empty bucket "%" is still there: remove it in Storage.', b;
    end;
  end loop;
end $$;

-- what was waiting to go out about it, by email and push (Kanbo's own notices stay)
do $$
begin
  if to_regclass('public.notify_queue') is not null then delete from public.notify_queue where bundle_key like 'crm:%'; end if;
end $$;

-- who may open the delivery log of a team's webhook: everyone who can write there, as 0046 has it
create or replace function public.webhook_can_see(w public.webhooks)
returns boolean language sql security definer stable set search_path = public as $$
  select auth.uid() is not null and (
    (w.workspace_id is null and w.created_by = auth.uid() and public.can_act())
    or (w.workspace_id is not null and public.can_write(w.workspace_id)));
$$;
revoke execute on function public.webhook_can_see(public.webhooks) from public, anon, authenticated;

-- Kanbo's own webhooks stop listening for the CRM's events, and one that listened for nothing else goes
do $$
declare seven text[] := array['record.created', 'record.updated', 'record.deleted', 'entry.added', 'entry.updated', 'entry.removed', 'note.created']; names text[];
begin
  delete from public.webhook_outbox where event = any (seven);
  drop index if exists public.webhook_deliveries_outbox_idx;
  delete from public.webhooks where events <@ seven;
  update public.webhooks w set events = array(select e from unnest(w.events) e where not (e = any (seven)) order by e) where w.events && seven;
  names := array(select x from unnest(public.webhook_event_names()) x where not (x = any (seven)) order by x);
  execute format('create or replace function public.webhook_event_names() returns text[] language sql immutable as $b$ select %L::text[] $b$', names);
  alter table public.webhooks drop constraint if exists webhooks_shape;
  alter table public.webhooks add constraint webhooks_shape check (
    public.webhook_url_ok(url)
    and cardinality(events) between 1 and 16 and events <@ public.webhook_event_names()
    and secret ~ '^whsec_[A-Za-z0-9_-]{43}$'
    and (description is null or length(description) <= 200)
    and (last_error is null or length(last_error) <= 500)
    and (disabled_reason is null or length(disabled_reason) <= 200)
    and failure_count >= 0);
end $$;

-- Kanbo's own tables get their rules back, then the functions go. The CRM's projects stay as they are now, though: the team's,
-- and not for guests, who would otherwise find "Chase Harbour about the late payment" in Kanbo the moment this has run.
do $$
declare t text; p record;
begin
  foreach t in array array['tasks', 'projects', 'sections', 'status_updates', 'trash', 'forms', 'goals', 'automation_rules', 'custom_field_defs', 'approvals', 'kudos', 'project_members', 'email_conversations', 'task_emails', 'status_update_comments', 'status_update_reactions', 'status_update_views'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    for p in select x.key as id, x.value as ws from jsonb_each_text(coalesce(nullif(current_setting('kanbo.crm_projects', true), ''), '{}')::jsonb) x loop
      execute format('drop policy if exists %I on public.%I', 'not for guests: ' || p.id, t);
      execute format('create policy %I on public.%I as restrictive for select to authenticated using (%s or (select public.ws_role(%L::uuid)) <> ''guest'')', 'not for guests: ' || p.id, t,
        case when t = 'projects' then format('id::text <> %L', p.id)
             when t in ('approvals', 'kudos', 'email_conversations', 'task_emails') then 'exists (select 1 from public.tasks t where t.id = task_id)'
             when t in ('status_update_comments', 'status_update_reactions', 'status_update_views') then 'exists (select 1 from public.status_updates u where u.id = update_id)'
             else format('project_id::text is distinct from %L', p.id) end, p.ws);
    end loop;
    execute format('drop policy if exists "crm project: who may see it" on public.%I', t);
  end loop;
end $$;
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\_%' loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

delete from public.schema_migrations where version = '0062';
commit;
