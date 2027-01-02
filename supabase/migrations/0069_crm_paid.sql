-- ============================================================
-- KANBO · 0069 · The CRM is the paid part
--
-- Everything in Kanbo is free but the CRM (and its Campaigns). There's a second switch in /admin for that, "CRM". Off, as it
-- arrives, every team has the CRM as before, and nothing changes for anybody. On, only the teams Kanbo's admin opens it for
-- have it: for good, or as a trial until the end of a day (UTC).
--
--   1. crm_is_open(team) is the one rule, and crm_role_of (0062) asks it: who may use a team's CRM. Every policy, every
--      function of the CRM and of Campaigns hangs on that one, so for a closed team all of them answer as they do to
--      somebody who isn't on the team.
--   2. What works by itself isn't somebody who left. The few functions of 0062, 0063 and 0065 that hand out work, or that
--      take "nobody" for "has left", are told the difference (paid_crm_places). What looks for due work among everybody's
--      (the crm and campaigns functions, each minute) looks in views that hold only the open teams' (paid_crm_outbox and the
--      rest), so however many teams are closed, no open one waits behind them.
--   3. Closing a team deletes nothing and marks nothing. Opened again, what fell due or piled up meanwhile neither goes out
--      nor runs by itself (paid_crm_wake).
--   4. A team's owner or admin can ask for it (crm_ask): Kanbo's admins get one email a day for each team.
--   5. Turning the switch on, a team that has a CRM keeps it. Turned off and on again, only those with a record of their own
--      are added: meanwhile everybody could open an empty one just by looking.
--
-- It needs 0062 (Step 24) and 0068 (Step 31). Running 0062 again takes the lock out (crm_role_of is made anew there): /admin
-- says so, and running this again puts it back. What 0063 and 0065 bring is caught up with when the admin opens the page.
-- Running this twice changes nothing.
-- Undo: supabase/rollback/0069_crm_paid_undo.sql
-- ============================================================
begin;
set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null or not exists (select 1 from public.schema_migrations where version = '0068') then
    raise exception 'Run 0068 (new people) first. Nothing has changed.';
  end if;
  if to_regprocedure('public.crm_role_of(uuid,uuid)') is null then raise exception 'Run 0062 (the CRM) first. Nothing has changed.'; end if;
end $pre$;

-- ---------- 1. what's written down ----------
-- (not called crm_…: 0062 counts its own tables and functions by that name)
create table if not exists public.paid_crm (
  id         boolean primary key default true check (id),
  paid       boolean not null default false,                                      -- only the teams below that are open
  since      timestamptz,                                                         -- when it was turned on last
  first_on   timestamptz                                                          -- and the very first time
);
insert into public.paid_crm default values on conflict (id) do nothing;

create table if not exists public.paid_crm_teams (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  state        text check (state in ('on', 'trial', 'off')),                       -- null: nobody has decided, they've only asked
  until        date,                                                               -- the last day of a trial
  note         text not null default '' check (length(note) <= 500),
  set_at       timestamptz,
  closed_at    timestamptz,                                                        -- since when it's closed, where that isn't the switch or the end of a trial
  asked        date,                                                               -- the day somebody of the team last asked, UTC
  asked_at     timestamptz,
  asked_by     uuid references auth.users (id) on delete set null,
  words        text not null default '' check (length(words) <= 500),
  check ((state is not distinct from 'trial') = (until is not null))
);

do $rls$ declare t text; begin
  foreach t in array array['paid_crm', 'paid_crm_teams'] loop
    execute format('alter table public.%I enable row level security', t);          -- no policies: only the functions below
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $rls$;

-- What somebody wrote when they asked goes with their account (0067 takes their name and address off the email about it).
create or replace function public.paid_crm_asker_gone() returns trigger
language plpgsql security definer set search_path = public as $$ begin new.words := ''; return new; end; $$;
drop trigger if exists paid_crm_asker_gone on public.paid_crm_teams;
create trigger paid_crm_asker_gone before update of asked_by on public.paid_crm_teams for each row when (old.asked_by is not null and new.asked_by is null) execute function public.paid_crm_asker_gone();

-- ---------- 2. the rule ----------
create or replace function public.paid_crm_today() returns date
language sql stable set search_path = pg_catalog as $$ select (now() at time zone 'UTC')::date; $$;

-- The teams it's open for, once the switch is on. (Nobody has decided about one: it isn't among them.)
create or replace view public.paid_crm_open with (security_invoker = true) as
  select t.workspace_id from public.paid_crm_teams t where t.state = 'on' or (t.state = 'trial' and t.until >= (now() at time zone 'UTC')::date);

-- May this team use the CRM?
create or replace function public.crm_is_open(p_ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not coalesce((select s.paid from public.paid_crm s), false)
      or exists (select 1 from public.paid_crm_open o where o.workspace_id = p_ws);
$$;

-- Who somebody is on a team, whether its CRM is open or not: what crm_role_of was until now.
create or replace function public.crm_team_role(p_user uuid, p_ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when r.role in ('owner', 'admin', 'member') then r.role end
    from (select coalesce(
            (select m.role from public.workspace_members m where m.workspace_id = p_ws and m.user_id = p_user and m.status = 'active' limit 1),
            (select 'owner' from public.workspaces w where w.id = p_ws and w.owner_id = p_user)) as role) r
   where p_user is not null
     and not exists (select 1 from public.profiles p where p.id = p_user and (coalesce(p.suspended, false) or not coalesce(p.approved, true)));
$$;

-- 0062's own, and its last line. Nothing else is different.
create or replace function public.crm_role_of(p_user uuid, p_ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when r.role in ('owner', 'admin', 'member') then r.role end
    from (select coalesce(
            (select m.role from public.workspace_members m where m.workspace_id = p_ws and m.user_id = p_user and m.status = 'active' limit 1),
            (select 'owner' from public.workspaces w where w.id = p_ws and w.owner_id = p_user)) as role) r
   where p_user is not null
     and not exists (select 1 from public.profiles p where p.id = p_user and (coalesce(p.suspended, false) or not coalesce(p.approved, true)))
     and public.crm_is_open(p_ws);
$$;

-- ---------- 3. what works by itself ----------
-- Where the crm function looks for everybody's due work while the switch is on: the same rows, but a closed team's aren't
-- there. (Views, so that the database itself leaves them out before it counts to a limit. Only for the server.)
create or replace view public.paid_crm_outbox with (security_invoker = true) as
  select x.id, x.workspace_id, x.mailbox_id, x.kind, x.status, x.send_at, x.claimed_at, x.created_at from public.crm_outbox x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_enrollments with (security_invoker = true) as
  select x.* from public.crm_enrollments x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_events with (security_invoker = true) as
  select x.id, x.workspace_id, x.claimed_at from public.crm_events x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_workflow_runs with (security_invoker = true) as
  select x.id, x.workspace_id, x.status, x.resume_at, x.claimed_at, x.started_at from public.crm_workflow_runs x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_workflows with (security_invoker = true) as
  select x.id, x.workspace_id, x.enabled, x.published, x.updated_at from public.crm_workflows x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_mailboxes with (security_invoker = true) as
  select x.id, x.workspace_id, x.enabled, x.last_sync_at, x.progress from public.crm_mailboxes x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_mailbox_state with (security_invoker = true) as
  select x.mailbox_id, x.state, x.updated_at from public.crm_mailbox_state x join public.crm_mailboxes m on m.id = x.mailbox_id where m.workspace_id in (select o.workspace_id from public.paid_crm_open o);
create or replace view public.paid_crm_records with (security_invoker = true) as
  select x.id, x.workspace_id, x.comms from public.crm_records x where x.workspace_id in (select o.workspace_id from public.paid_crm_open o);

-- Off means off at once: an email and a workflow's run ask as they're taken, in the statement that takes them (and a run once
-- more with each thing it writes down as it goes), so what a worker had already listed stays where it is. A sequence's step is
-- an email like the others. It's here rather than in the worker's own "where" because people's own requests take them too.
-- What isn't the work itself goes through: somebody who deletes their account goes from who started a run (0067), and a
-- record that's deleted from the email that was about it.
create or replace function public.paid_crm_claim() returns trigger
language plpgsql security definer set search_path = public as $$
declare aside constant text[] := array['trigger', 'record_id', 'enrollment_id'];
begin
  if public.crm_is_open(new.workspace_id) or to_jsonb(new) - aside = to_jsonb(old) - aside then return new; end if;
  return null;
end; $$;
drop trigger if exists paid_crm_claim on public.crm_outbox;
create trigger paid_crm_claim before update on public.crm_outbox for each row when (new.status = 'sending') execute function public.paid_crm_claim();
drop trigger if exists paid_crm_claim on public.crm_workflow_runs;
create trigger paid_crm_claim before update on public.crm_workflow_runs for each row when (new.status = 'running') execute function public.paid_crm_claim();

-- Where to look for what's due in one of those tables: in the table itself, or, while the switch is on, in its view above.
create or replace function public.paid_crm_from(p_table text) returns text
language sql stable security definer set search_path = public as $$
  select case when coalesce((select s.paid from public.paid_crm s), false) and to_regclass('public.' || quote_ident('paid_' || p_table)) is not null then 'paid_' || p_table else p_table end;
$$;

-- A closed team's own webhooks wait: what was on its way is put off a day at a time, without using up one of its goes, so
-- that the minute's work is for the others. (Opening the team brings it back at once: paid_crm_wake.)
create or replace function public.paid_crm_park() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not coalesce((select s.paid from public.paid_crm s), false) then return; end if;
  update public.webhook_deliveries x set next_attempt_at = now() + interval '1 day', updated_at = now() where x.id in (
    select y.id from public.webhook_deliveries y join public.webhooks h on h.id = y.webhook_id
     where y.state = 'pending' and y.next_attempt_at <= now() and (y.lease_until is null or y.lease_until <= now()) and y.event = any (public.crm_webhook_names())
       and h.workspace_id is not null and h.workspace_id not in (select o.workspace_id from public.paid_crm_open o)
     limit 5000 for update of y skip locked);
end; $$;

-- Of these tasks, those of a team whose CRM is closed: a reminder of one of the CRM's own opens it in Kanbo then.
create or replace function public.paid_crm_shut(p_tasks uuid[]) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(t.id), '{}') from public.tasks t
   where t.id = any (p_tasks) and t.workspace_id in (select x.w from (select distinct y.workspace_id as w from public.tasks y where y.id = any (p_tasks) offset 0) x where not public.crm_is_open(x.w));
$$;

-- The places in earlier updates that ask about a team by themselves: the function, what it says, and what it says from here on.
create or replace function public.paid_crm_places() returns table (fn text, was text, becomes text)
language sql immutable set search_path = pg_catalog as $$
  values
    -- 0062. A task made in the CRM is an ordinary task: the team still gets its reminders, and guests still don't
    ('crm_svc_tasks_for(uuid[],uuid[])', 'public.crm_role_of(u.id, w.workspace_id) is null as kept', 'public.crm_team_role(u.id, w.workspace_id) is null as kept'),
    -- a closed team's workflows stay switched on, and whoever published them hasn't left
    ('crm_svc_lost_workflows(integer)', 'where w.enabled and w.published is not null', 'where w.enabled and w.published is not null and public.crm_is_open(w.workspace_id)'),
    ('crm_svc_to_look_up(uuid,integer)', 'where s.look_ups and (', 'where s.look_ups and public.crm_is_open(s.workspace_id) and ('),
    -- webhooks wait where they are
    ('webhook_claim_deliveries(integer,integer)', 'and (h.active or d.event = ''ping'')', 'and (h.active or d.event = ''ping'') and (h.workspace_id is null or not (d.event = any (public.crm_webhook_names())) or public.crm_is_open(h.workspace_id))'),
    ('crm_webhook_feed(integer)', 'if not exists (select 1 from public.crm_webhook_queue) then', 'perform public.paid_crm_park();
  if not exists (select 1 from public.crm_webhook_queue) then'),
    ('crm_webhook_feed(integer)', 'from public.crm_webhook_queue x order by x.id', 'from public.crm_webhook_queue x where not coalesce((select s.paid from public.paid_crm s), false) or x.workspace_id in (select o.workspace_id from public.paid_crm_open o) order by x.id'),
    ('crm_webhook_check(uuid[])', 'else update public.webhook_deliveries x set state = ''failed''', 'elsif not public.crm_is_open(d.workspace_id) then update public.webhook_deliveries x set lease_until = null, attempt = greatest(x.attempt - 1, 0), next_attempt_at = now() + interval ''1 day'', updated_at = now() where x.id = d.id;
    else update public.webhook_deliveries x set state = ''failed'''),
    -- 0063. Nothing is sent, nobody new comes in, and nobody is told that something stopped. (Opens, clicks, bounces and a no still count.)
    ('mkt_svc_prepare(integer,timestamptz)', 's.workspace_id = x.workspace_id and s.enabled where x.id = p_campaign', 's.workspace_id = x.workspace_id and s.enabled and public.crm_is_open(x.workspace_id) where x.id = p_campaign'),
    ('mkt_svc_claim(uuid,uuid,integer,timestamptz)', 'o.workspace_id = x.workspace_id and o.enabled join', 'o.workspace_id = x.workspace_id and o.enabled and public.crm_is_open(x.workspace_id) join'),
    ('mkt_svc_tick(timestamptz)', 's.workspace_id = c.workspace_id and s.enabled where', 's.workspace_id = c.workspace_id and s.enabled and public.crm_is_open(c.workspace_id) where'),
    -- (nor is anybody written off because its time ran out, or called finished)
    ('mkt_svc_tick(timestamptz)', 'where x.status in (''sending'', ''paused'') or x.id in (select s.campaign_id from public.mkt_sends s where s.status = ''sending'' and s.claimed_at < late) order by x.id', 'where (x.status in (''sending'', ''paused'') or x.id in (select s.campaign_id from public.mkt_sends s where s.status = ''sending'' and s.claimed_at < late)) and public.crm_is_open(x.workspace_id) order by x.id'),
    ('mkt_svc_stopped()', 'o.workspace_id = x.workspace_id and o.enabled)', 'o.workspace_id = x.workspace_id and o.enabled and public.crm_is_open(x.workspace_id))'),
    ('mkt_svc_door(text,jsonb,timestamptz)', 'select x.enabled and b.archived_at is null into on_', 'select x.enabled and public.crm_is_open(x.workspace_id) and b.archived_at is null into on_'),
    -- somebody's Canva stays connected
    ('mkt_svc_clean(timestamptz)', 'where public.crm_role_of(k.user_id, k.workspace_id) is null', 'where public.crm_team_role(k.user_id, k.workspace_id) is null'),
    -- 0065. The number on the app's icon doesn't count what they can't open
    ('inbox_unread_for(uuid)', 'public.user_ws_role($1, n.workspace_id) <> ''''none'''' limit 500', 'public.user_ws_role($1, n.workspace_id) <> ''''none'''' and public.crm_is_open(n.workspace_id) limit 500');
$$;

-- Is a place as it should be? Null: that function isn't here (yet).
create or replace function public.paid_crm_place_ok(p_fn text, p_becomes text) returns boolean
language sql stable set search_path = pg_catalog, public as $$
  select position(p_becomes in p.prosrc) > 0 from pg_proc p where p.oid = to_regprocedure('public.' || p_fn);
$$;
-- Puts them in wherever they aren't: a later update brings more of them, and one that's run again brings its own back.
create or replace function public.paid_crm_attach() returns void
language plpgsql security definer set search_path = public as $$
declare x record; said text; t text;
begin
  -- the views of section 3 for Campaigns (0063), where that's here. (A domain of nobody's any more is still looked at: it's being let go of.)
  foreach t in array array['mkt_campaigns', 'mkt_domains'] loop
    continue when to_regclass('public.' || t) is null or to_regclass('public.paid_' || t) is not null;
    execute format('create view public.%I with (security_invoker = true) as select x.* from public.%I x where x.workspace_id is null or x.workspace_id in (select o.workspace_id from public.paid_crm_open o)', 'paid_' || t, t);
    execute format('revoke all on table public.%I from public, anon, authenticated', 'paid_' || t);
    begin execute format('grant select on public.%I to service_role', 'paid_' || t); exception when undefined_object then null; end;
  end loop;
  for x in select * from public.paid_crm_places() loop
    if public.paid_crm_place_ok(x.fn, x.becomes) is distinct from false then continue; end if;
    said := pg_get_functiondef(to_regprocedure('public.' || x.fn));
    if position(x.was in said) = 0 then raise warning '0069: % isn''t as it was, so it''s left alone', x.fn; continue; end if;
    execute replace(said, x.was, x.becomes);
  end loop;
end; $$;
select public.paid_crm_attach();

-- ---------- 4. opening again ----------
-- When a team was last opened again. What its mailboxes and calendars find from before then is filed without setting off a
-- workflow (serverSync.ts). Null: it has never been closed.
alter table public.crm_settings add column if not exists reopened_at timestamptz;
-- …and a mailbox that hasn't been read since, nor its calendar: no step of a sequence goes from it until both have been, so
-- that whoever has answered or booked meanwhile is out first. The sync empties this.
alter table public.crm_mailboxes add column if not exists unread_since timestamptz;

-- Since when a team's CRM is closed. Null: it's open.
create or replace function public.paid_crm_closed_since(p_ws uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select case when not public.crm_is_open(p_ws) then greatest(s.since, coalesce(t.closed_at, (t.until + 1)::timestamp at time zone 'UTC')) end
    from public.paid_crm s left join public.paid_crm_teams t on t.workspace_id = p_ws;
$$;

-- The teams that have a CRM (`crm`), with a record of their own in it (`used`), or Campaigns (`mails`), which can be had
-- without ever opening the rest.
create or replace function public.paid_crm_having() returns table (id uuid, crm boolean, used boolean, mails boolean)
language plpgsql stable security definer set search_path = public as $$
declare m uuid[] := '{}';
begin
  if to_regclass('public.mkt_settings') is not null then execute 'select coalesce(array_agg(m.workspace_id), ''{}'') from public.mkt_settings m where m.enabled' into m; end if;
  return query select o.workspace_id, true, exists (select 1 from public.crm_records r where r.workspace_id = o.workspace_id), o.workspace_id = any (m) from (select distinct x.workspace_id from public.crm_objects x) o
    union all select w, false, false, true from unnest(m) w where not exists (select 1 from public.crm_objects x where x.workspace_id = w);
end; $$;

-- A team's CRM is opened again after having been closed since p_since. Nothing that waited goes or runs by itself:
-- · a campaign that still has people to go to is paused, for a person to let go, and has as much longer for it as it was closed;
-- · the steps of a sequence are each as far off as they were the day it closed, and written afresh;
-- · a workflow's wait that ended meanwhile ends as much later; what was still to run didn't, and says so where "Try again" is;
--   what had only happened (events) starts nothing, and nor does a schedule's moment that has passed;
-- · an email somebody wrote for a moment that has passed isn't sent, and says so, with its text, where "Try again" is;
-- · the team's own webhooks do go out, in order: they keep another service's copy right. (What's older than two weeks is gone.)
-- Closed for less than an hour, all but the campaigns goes on as if nothing had been, once the mailboxes have been read.
create or replace function public.paid_crm_wake(p_ws uuid, p_since timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare shut interval := now() - p_since; again uuid[];
begin
  if p_since is null then return; end if;
  delete from public.crm_webhook_queue q where q.workspace_id = p_ws and q.at < now() - interval '14 days';
  update public.webhook_deliveries x set next_attempt_at = least(x.next_attempt_at, o.created_at) from public.webhooks h, public.webhook_outbox o
   where h.workspace_id = p_ws and h.active and x.webhook_id = h.id and o.id = x.outbox_id and x.state = 'pending' and x.next_attempt_at > now() and x.event = any (public.crm_webhook_names());
  if to_regclass('public.mkt_campaigns') is not null then
    execute $q$update public.mkt_campaigns x set stop_at = x.stop_at + $2 where x.workspace_id = $1 and x.stop_at is not null and (x.status in ('sending', 'paused') or x.status = 'scheduled' and x.send_at < now())$q$ using p_ws, shut;
    execute $q$update public.mkt_campaigns x set status = 'paused', paused_why = 'LATE', totals_at = null, updated_at = now() where x.workspace_id = $1 and (x.status = 'scheduled' and x.send_at < now()
      or x.status = 'sending' and exists (select 1 from public.mkt_sends s where s.campaign_id = x.id and (s.status = 'queued' or s.status = 'sending' and s.claimed_at > now() - interval '10 minutes')))$q$ using p_ws;
  end if;
  update public.crm_settings s set reopened_at = now() where s.workspace_id = p_ws;
  update public.crm_mailboxes m set unread_since = now() where m.workspace_id = p_ws;
  if shut < interval '1 hour' then return; end if;
  update public.crm_enrollments e set next_at = e.next_at + shut where e.workspace_id = p_ws and e.status = 'active' and e.next_at is not null;
  with gone as (delete from public.crm_outbox o where o.workspace_id = p_ws and o.kind = 'sequence' and o.status = 'queued' returning o.enrollment_id)
  select array_agg(g.enrollment_id) into again from gone g;
  update public.crm_enrollments e set next_at = now() where e.id = any (again) and e.status = 'active' and e.next_at is null;
  update public.crm_outbox o set status = 'failed', error = case when o.status = 'queued' then 'This was to go while your team’s CRM was closed, so it wasn’t sent. Press Try again if it still should be.'
                                                                 else 'Kanbo couldn''t tell whether this was sent. Look in your Sent folder before trying again.' end        -- (cut off as it closed)
   where o.workspace_id = p_ws and o.kind <> 'sequence' and (o.status = 'queued' and o.send_at < now() or o.status = 'sending');
  update public.crm_workflow_runs r set resume_at = r.resume_at + shut where r.workspace_id = p_ws and r.status = 'waiting' and r.resume_at < now();
  update public.crm_workflow_runs r set status = 'failed', finished_at = now(), claimed_at = null, error = 'This was still to run when your team’s CRM was closed, so it didn’t finish. Try again if it still should.'
   where r.workspace_id = p_ws and r.status in ('queued', 'running');
  delete from public.crm_events e where e.workspace_id = p_ws;
  update public.crm_workflows w set updated_at = now() where w.workspace_id = p_ws and w.enabled and w.published #>> '{trigger,type}' = 'schedule';      -- (a schedule never looks back further than that)
end; $$;
-- …and every team that's closed, as the switch is turned off.
create or replace function public.paid_crm_wake_all() returns void
language plpgsql security definer set search_path = public as $$
declare x record;
begin
  for x in select h.id, public.paid_crm_closed_since(h.id) as since from public.paid_crm_having() h(id) loop
    perform public.paid_crm_wake(x.id, x.since);
  end loop;
end; $$;

-- ---------- 5. what the pages ask ----------
-- ("asked" only while the request waits for an answer.)
create or replace function public.my_crm() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('paid', s.paid, 'teams', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'open', public.crm_is_open(w.id), 'until', case when s.paid then t.until end, 'asked', case when t.set_at is null or t.asked_at > t.set_at then t.asked end) order by w.created_at, w.id)
      from public.workspaces w left join public.paid_crm_teams t on t.workspace_id = w.id
     where (w.owner_id = auth.uid() or w.id in (select m.workspace_id from public.workspace_members m where m.user_id = auth.uid() and m.status = 'active'))
       and public.crm_team_role(auth.uid(), w.id) is not null), '[]'::jsonb))
    from public.paid_crm s;
$$;

-- Internal: one email to one of Kanbo's admins, the way a report's goes (0064's rb_mail). Ten an hour each; past that one more,
-- when the hour is over, says that others are waiting. p_from: who it's about, so that what's in it goes with their account (0067).
create or replace function public.paid_crm_mail(p_user uuid, p_from uuid, p_key text, p_subject text, p_lines text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  link constant text := 'https://www.kanbo.co.uk/admin'; many boolean; safe text[]; head text;
begin
  many := (select count(*) from public.notify_queue q where q.user_id = p_user and q.event_key like 'crm-ask:%' and q.created_at > now() - interval '1 hour') >= 10;
  if many then p_subject := 'More teams asked for the CRM'; p_lines := array['Several more came in within the hour.']; p_from := null; p_key := 'more:' || to_char(now(), 'YYYYMMDDHH24'); end if;
  safe := array(select replace(replace(replace(x, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') from unnest(p_lines) with ordinality u(x, n) order by n);
  head := replace(replace(replace(p_subject, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  insert into public.notify_queue (user_id, actor_id, channel, kind, event_key, bundle_key, title, deliver_after, payload)
  values (p_user, p_from, 'email', 'digest', 'crm-ask:' || p_key, 'crm-ask:' || p_key, left(p_subject, 500), now() + case when many then interval '1 hour' else interval '0' end, jsonb_build_object(
    'v', 1, 'line', left(p_subject, 200), 'url', '/admin',
    'email', jsonb_build_object(
      'subject', left(regexp_replace(p_subject, '[[:cntrl:]]+', ' ', 'g'), 180),
      'text', p_subject || E'\n\n' || array_to_string(p_lines, E'\n') || E'\n\nOpen the list: ' || link,
      'html', '<div style="font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#232529;max-width:520px;margin:0 auto;padding:24px">'
        || '<p style="margin:0 0 12px;font-size:18px;font-weight:600">' || head || '</p><p style="margin:0 0 20px">' || array_to_string(safe, '<br>') || '</p>'
        || '<p style="margin:0"><a href="' || link || '" style="display:inline-block;background:#7655f8;color:#ffffff;text-decoration:none;border-radius:8px;padding:10px 16px">Open the list</a></p></div>')))
  on conflict (user_id, channel, event_key) do nothing;
end; $$;

-- An owner or admin asks for their team. Once a day somebody hears of it; asked again the same day, the new words are kept.
-- (KB068: the sentence is for the person, as 0068's are.)
create or replace function public.crm_ask(p_ws uuid, p_words text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); said text := btrim(coalesce(p_words, '')); today date := public.paid_crm_today(); before date; team text; who text; u uuid;
begin
  if public.crm_team_role(me, p_ws) is null or public.crm_team_role(me, p_ws) not in ('owner', 'admin') then
    raise exception 'Only an owner or admin of the team can ask for the CRM.' using errcode = 'KB068'; end if;
  if public.crm_is_open(p_ws) then raise exception 'Your team has the CRM already.' using errcode = 'KB068'; end if;
  if length(said) > 500 then raise exception 'Say it in 500 characters or fewer.' using errcode = 'KB068'; end if;
  insert into public.paid_crm_teams (workspace_id) values (p_ws) on conflict (workspace_id) do nothing;
  select t.asked into before from public.paid_crm_teams t where t.workspace_id = p_ws for update;
  update public.paid_crm_teams t set asked = today, asked_at = now(), asked_by = me, words = said where t.workspace_id = p_ws;
  if before is distinct from today then
    begin                                                                          -- (an ask is never lost to an email that fails)
      select left(w.name, 120) into team from public.workspaces w where w.id = p_ws;
      select concat_ws(', ', nullif(btrim(left(coalesce(p.first_name, ''), 120) || ' ' || left(coalesce(p.last_name, ''), 120)), ''), a.email) into who
        from auth.users a left join public.profiles p on p.id = a.id where a.id = me;
      for u in select p.id from public.profiles p where p.is_admin and not coalesce(p.suspended, false) loop
        perform public.paid_crm_mail(u, me, p_ws || ':' || today, team || ' asked for the CRM', array_remove(array['Asked by ' || who, 'What it’s for: ' || nullif(said, '')], null));
      end loop;
    exception when others then raise warning 'crm_ask %: the admins weren''t told (%)', p_ws, sqlerrm; end;
  end if;
  return jsonb_build_object('ok', true, 'asked', today);
end; $$;

-- ---------- 6. the admin ----------
-- Those waiting for an answer first, then those with a CRM, then the rest (500 at most: "total" says how many there are).
-- p_find: only the teams with this in their name.
create or replace function public.admin_crm(p_find text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare part text := lower(btrim(coalesce(p_find, '')));
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  begin perform public.paid_crm_attach(); exception when others then raise warning 'paid_crm_attach: %', sqlerrm; end;       -- (a busy moment: next time)
  return (select jsonb_build_object('paid', s.paid, 'since', s.since, 'before', s.first_on is not null,
      'holds', coalesce((select p.prosrc like '%public.crm_is_open(p_ws)%' from pg_proc p where p.oid = to_regprocedure('public.crm_role_of(uuid,uuid)')), false),
      'total', (select count(*) from public.workspaces v where position(part in lower(v.name)) > 0),
      'teams', coalesce((select jsonb_agg(to_jsonb(x) - 'has' - 'asked_at' - 'created_at' order by x.asked_at desc nulls last, x.has desc, x.created_at desc, x.id) from (
        select w.id, left(w.name, 120) as name, (select a.email from auth.users a where a.id = w.owner_id) as owner,
               (select count(*) from public.workspace_members m where m.workspace_id = w.id and m.status = 'active' and m.role in ('owner', 'admin', 'member')) as people,
               (select count(*) from public.crm_records r where r.workspace_id = w.id) as records,
               coalesce(t.state, 'none') as state, t.until, coalesce(t.note, '') as note, t.asked, (select a.email from auth.users a where a.id = t.asked_by) as asked_by, coalesce(t.words, '') as words, t.set_at,
               w.asked_at is not null as waiting, w.has, w.asked_at, w.created_at
          from (select v.id, v.name, v.owner_id, v.created_at, case when k.set_at is null or k.asked_at > k.set_at then k.asked_at end as asked_at,
                       v.id in (select h.id from public.paid_crm_having() h) as has
                  from public.workspaces v left join public.paid_crm_teams k on k.workspace_id = v.id
                 where position(part in lower(v.name)) > 0
                 order by 5 desc nulls last, 6 desc, 4 desc, 1 limit 500) w
          left join public.paid_crm_teams t on t.workspace_id = w.id) x), '[]'::jsonb))
    from public.paid_crm s);
end; $$;

create or replace function public.admin_crm_paid(p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare was boolean; again boolean;
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  if p_on is null then raise exception 'Say on or off.' using errcode = 'KB068'; end if;
  select s.paid, s.first_on is not null into was, again from public.paid_crm s for update;
  if was is distinct from p_on then
    if p_on then
      perform public.paid_crm_attach();
      -- whoever has a CRM by now keeps it, unless it was decided otherwise. Once it has been paid before, an empty one doesn't
      -- count: whoever only looked at the page while the switch was off has one
      insert into public.paid_crm_teams as t (workspace_id, state, note, set_at)
      select h.id, 'on', case when h.crm and not again then 'Had it before it was paid' when h.used then 'Had records in it when the switch was turned on'
                              when again then 'Had Campaigns when the switch was turned on' else 'Had Campaigns before the CRM was paid' end, now()
        from public.paid_crm_having() h where not again or h.used or h.mails
      on conflict (workspace_id) do update set state = 'on', note = excluded.note, set_at = excluded.set_at where t.state is null;
    else perform public.paid_crm_wake_all(); end if;
    update public.paid_crm set paid = p_on, since = case when p_on then now() end, first_on = case when p_on then coalesce(first_on, now()) else first_on end;
    perform public.admin_log('crm_paid', 'the CRM', case when p_on then 'Only teams it''s opened for' else 'Every team has it' end);
  end if;
  return public.admin_crm();
end; $$;

-- p_note: null leaves it as it is.
create or replace function public.admin_crm_team(p_ws uuid, p_state text, p_until date default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare team text; since_ timestamptz; said text := btrim(p_note); day date := case when p_state = 'trial' then p_until end;
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  if p_state is null or p_state not in ('on', 'trial', 'off') then raise exception 'Choose On, Trial or Off.' using errcode = 'KB068'; end if;
  if p_state = 'trial' and (day is null or not isfinite(day) or day < public.paid_crm_today()) then raise exception 'Choose the last day of the trial: today or later.' using errcode = 'KB068'; end if;
  if length(said) > 500 then raise exception 'A note can be 500 characters at most.' using errcode = 'KB068'; end if;
  perform 1 from public.paid_crm for update;                                       -- (one decision at a time, and not while the switch is being turned)
  select left(w.name, 120) into team from public.workspaces w where w.id = p_ws;
  if not found then raise exception 'That team isn’t here any more.' using errcode = 'KB068'; end if;
  since_ := public.paid_crm_closed_since(p_ws);
  insert into public.paid_crm_teams as t (workspace_id, state, until, note, set_at, closed_at)
  values (p_ws, p_state, day, coalesce(said, ''), now(), case when p_state = 'off' then coalesce(since_, now()) end)
  on conflict (workspace_id) do update set state = excluded.state, until = excluded.until, note = coalesce(said, t.note), set_at = now(), closed_at = excluded.closed_at;
  if p_state <> 'off' then perform public.paid_crm_wake(p_ws, since_); end if;
  perform public.admin_log('crm_team', team, case p_state when 'on' then 'CRM on' when 'off' then 'CRM off' else 'CRM on trial until ' || day end);
  return public.admin_crm();
end; $$;

-- ---------- 7. who may call what ----------
do $grants$ declare f text; begin
  for f in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and c.relname ~ '^paid_(crm|mkt)_' loop
    execute format('revoke all on table public.%I from public, anon, authenticated', f);
    begin execute format('grant select on public.%I to service_role', f); exception when undefined_object then null; end;
  end loop;
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team')) loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  grant execute on function public.my_crm(), public.crm_ask(uuid, text), public.admin_crm(text), public.admin_crm_paid(boolean), public.admin_crm_team(uuid, text, date, text) to authenticated;
  begin
    grant execute on function public.crm_is_open(uuid), public.crm_team_role(uuid, uuid), public.paid_crm_from(text), public.paid_crm_shut(uuid[]) to service_role;
    grant select, insert, update, delete on public.paid_crm, public.paid_crm_teams to service_role;
  exception when undefined_object then null; end;
end $grants$;

insert into public.schema_migrations (version) values ('0069') on conflict (version) do nothing;

commit;

-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0069') as recorded,
--   (select count(*) = 1 from public.paid_crm) as one_switch,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('paid_crm', 'paid_crm_teams'))
--     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('paid_crm', 'paid_crm_teams'))
--     and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name ~ '^paid_(crm|mkt)' and grantee in ('anon', 'authenticated', 'PUBLIC')) as closed,
--   (select count(*) = 9 from information_schema.views where table_schema = 'public' and table_name like 'paid\_crm\_%') as open_teams_first,
--   (select p.prosrc like '%public.crm_is_open(p_ws)%' from pg_proc p where p.oid = to_regprocedure('public.crm_role_of(uuid,uuid)')) as the_lock,
--   (select bool_and(coalesce(public.paid_crm_place_ok(x.fn, x.becomes), true)) from public.paid_crm_places() x) as works_by_itself,
--   (select count(*) = 2 from pg_trigger t where t.tgname = 'paid_crm_claim' and t.tgenabled = 'O') as off_at_once,
--   (select count(*) = 2 from information_schema.columns where table_schema = 'public' and (table_name, column_name) in (('crm_settings', 'reopened_at'), ('crm_mailboxes', 'unread_since'))) as reads_first,
--   not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team'))
--     and has_function_privilege('anon', p.oid, 'execute')) as not_for_visitors,
--   (select array_agg(p.proname::text order by p.proname) = array['admin_crm', 'admin_crm_paid', 'admin_crm_team', 'crm_ask', 'my_crm'] from pg_proc p where p.pronamespace = 'public'::regnamespace
--     and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team')) and has_function_privilege('authenticated', p.oid, 'execute')) as signed_in_only;
