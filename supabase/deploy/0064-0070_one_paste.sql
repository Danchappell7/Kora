-- ============================================================
-- KANBO — database updates 0064 to 0070 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0064_report_block.sql, 0065_phone_app.sql, 0066_getting_in.sql, 0067_leaving.sql, 0068_new_people.sql, 0069_crm_paid.sql, 0070_booking.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0064 0070
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

-- >>>>>>>>>> 0064_report_block.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0064 · Report and block
--
--   1. Reports (public.content_reports): anyone can report a person, a task, a comment, a file, a project, its
--      documents and updates, a record, note or comment in the CRM, an AI answer, or something else they came
--      across. The database copies what it said at that moment, so a report still says something once the original
--      is changed or gone. It goes to the workspace's
--      owner and admins (never to the person it's about) and to Kanbo's own admins, or to Kanbo's only, as the
--      reporter chose. The person it's about isn't told, unless they're the only one who looks after Kanbo itself.
--   2. Blocks (public.user_blocks): what someone says to you stops reaching you: their mentions, comments and
--      kudos, in the Inbox, by email and by push, in the CRM too. Work you share still does: tasks they assign to
--      you, approvals they ask you for. Only you can see who you've blocked.
--   3. A workspace's owner and admins can remove a comment or a file somebody else added to one of its tasks.
--      The workspace's history says who removed whose.
--   4. When someone agreed to the Terms and to AI (public.user_agreements), for their own eyes only.
--
-- Kanbo shows none of this until the file has run. It needs 0048 (the notice queue) and gets on with everything
-- after it in any order: 0058's project access still decides who can see a task. Running it twice changes nothing.
-- Undo: supabase/rollback/0064_report_block_undo.sql
-- ============================================================


do $pre$ begin
  if to_regclass('public.schema_migrations') is null
     or not exists (select 1 from public.schema_migrations where version = '0048') then
    raise exception '0064 needs Kanbo''s earlier database updates first (0048 adds the notice queue).';
  end if;
end $pre$;

-- ---------- 1. blocks ----------
create table if not exists public.user_blocks (
  blocker_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  blocked_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint user_blocks_not_yourself check (blocker_id <> blocked_id)
);
create index if not exists user_blocks_blocked_idx on public.user_blocks (blocked_id);
alter table public.user_blocks enable row level security;
revoke all on table public.user_blocks from public, anon, authenticated;
grant select, delete on table public.user_blocks to authenticated;
grant insert (blocked_id) on table public.user_blocks to authenticated;
drop policy if exists "blocks: your own" on public.user_blocks;
create policy "blocks: your own" on public.user_blocks for select to authenticated using (blocker_id = (select auth.uid()));
drop policy if exists "blocks: someone you work with" on public.user_blocks;
create policy "blocks: someone you work with" on public.user_blocks for insert to authenticated
  with check (blocker_id = (select auth.uid()) and public.shares_workspace(blocked_id));
drop policy if exists "blocks: take one back" on public.user_blocks;
create policy "blocks: take one back" on public.user_blocks for delete to authenticated using (blocker_id = (select auth.uid()));

-- Internal: has this person blocked that one?
create or replace function public.has_blocked(p_person uuid, p_other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_blocks b where b.blocker_id = p_person and b.blocked_id = p_other);
$$;

-- Whose comment a notice is about. One that came by email or from Slack is written by the server, with nobody
-- signed in, so the comment itself says so, just before the triggers that tell people (they run in name order).
create or replace function public.rb_comment_by() returns trigger language plpgsql set search_path = public as $$
begin
  perform set_config('kanbo.comment_by', coalesce(new.user_id::text, ''), true);
  return null;
end; $$;
drop trigger if exists trg_a_comment_by on public.comments;
create trigger trg_a_comment_by after insert on public.comments for each row execute function public.rb_comment_by();

-- The Inbox: nothing from someone you've blocked that is only talk.
create or replace function public.rb_activity_gate() returns trigger
language plpgsql security definer set search_path = public as $$
declare who uuid := auth.uid();
begin
  if new.kind in ('comment', 'mention') then who := coalesce(public.kanbo_uuid(current_setting('kanbo.comment_by', true)), who); end if;
  if public.has_blocked(new.user_id, who) then return null; end if;    -- (the comment itself is saved all the same)
  return new;
exception when others then
  raise warning 'block not looked at: %', sqlerrm;
  return new;
end; $$;
drop trigger if exists trg_blocked_activity on public.activity;
create trigger trg_blocked_activity before insert on public.activity for each row
  when (new.kind in ('comment', 'mention', 'doc_mention', 'kudos') or (new.kind = 'update' and new.meta ->> 'update_event' = 'comment'))
  execute function public.rb_activity_gate();

-- Email and push: every one of them is written down here before it goes (supabase/functions/_shared/notifyQueue.ts),
-- and one that can't be written down isn't sent.
create or replace function public.rb_queue_gate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.has_blocked(new.user_id, new.actor_id) then return null; end if;
  return new;
end; $$;
drop trigger if exists trg_blocked_queue on public.notify_queue;
create trigger trg_blocked_queue before insert on public.notify_queue for each row
  when (new.kind in ('comment', 'mention', 'kudos') and new.actor_id is not null) execute function public.rb_queue_gate();

-- Blocking someone also takes back what was waiting to be sent to you from them (held for the night, say), and what they
-- said before counts as read, so the daily email doesn't bring it up. A notice of the CRM's waits in the queue without a
-- name, and one that's read is never sent (crm_svc_notices_out). An Inbox row knows who it's from by their name alone.
create or replace function public.rb_block_made() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.notify_queue q where q.user_id = new.blocker_id and q.actor_id = new.blocked_id
     and q.sent_at is null and q.kind in ('comment', 'mention', 'kudos');
  begin
    if to_regclass('public.crm_notices') is not null then
      execute 'update public.crm_notices n set read_at = now() where n.user_id = $1 and n.actor = $2 and n.read_at is null and n.kind in (''mention'', ''reply'')' using new.blocker_id, new.blocked_id;
    end if;
    update public.activity a set read_at = now() where a.user_id = new.blocker_id and a.read_at is null and a.detail = public.kanbo_person_name(new.blocked_id)
       and (a.kind in ('comment', 'mention', 'doc_mention', 'kudos') or (a.kind = 'update' and a.meta ->> 'update_event' = 'comment'));
  exception when others then
    raise warning 'blocked, but what they said before still counts as new: %', sqlerrm;
  end;
  return null;
end; $$;
drop trigger if exists trg_block_made on public.user_blocks;
create trigger trg_block_made after insert on public.user_blocks for each row execute function public.rb_block_made();

-- The CRM's own notices: mentions and replies.
create or replace function public.rb_crm_notice_gate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.has_blocked(new.user_id, new.actor) then return null; end if;
  return new;
end; $$;
do $crm$ begin
  if to_regclass('public.crm_notices') is not null then
    drop trigger if exists crm_b_blocked on public.crm_notices;
    create trigger crm_b_blocked before insert on public.crm_notices for each row
      when (new.kind in ('mention', 'reply') and new.actor is not null) execute function public.rb_crm_notice_gate();
  end if;
end $crm$;

-- ---------- 2. reports ----------
create table if not exists public.content_reports (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  workspace_id   uuid references public.workspaces (id) on delete set null,      -- none: something of your own space
  workspace_name text not null default '',
  reporter_id    uuid references auth.users (id) on delete set null,
  subject_type   text not null,
  subject_id     uuid,
  subject_user   uuid references auth.users (id) on delete set null,             -- whose it is
  subject_name   text not null default '',                                       -- as they were called then
  project_id     uuid,                                                           -- the project it was in: not every admin may open every one (0058)
  title          text not null default '',                                       -- where: the task, the CRM's record
  link           text,                                                           -- a path in Kanbo
  excerpt        text not null default '',                                       -- what it said when it was reported
  reason         text not null,
  note           text,
  only_kanbo     boolean not null default false,
  team_done_at   timestamptz,
  team_done_by   uuid references auth.users (id) on delete set null,
  kanbo_done_at  timestamptz,
  kanbo_done_by  uuid references auth.users (id) on delete set null
);
alter table public.content_reports add column if not exists project_id uuid;
alter table public.content_reports drop constraint if exists content_reports_shape;
alter table public.content_reports add constraint content_reports_shape check (
  subject_type in ('person', 'task', 'comment', 'file', 'project', 'doc', 'update', 'update_comment', 'crm_record', 'crm_note', 'crm_comment', 'crm_file', 'ai_answer', 'other')
  and reason in ('rude', 'sexual', 'threat', 'spam', 'private', 'wrong', 'other')
  and length(excerpt) <= 4000 and length(title) <= 300 and length(subject_name) <= 200 and length(workspace_name) <= 200
  and (note is null or length(note) <= 2000) and (link is null or (link like '/%' and length(link) <= 300)));
create index if not exists content_reports_ws_idx on public.content_reports (workspace_id, created_at desc);
create index if not exists content_reports_new_idx on public.content_reports (created_at desc);
create index if not exists content_reports_reporter_idx on public.content_reports (reporter_id, created_at desc);
create index if not exists content_reports_about_idx on public.content_reports (subject_user) where subject_user is not null;
alter table public.content_reports enable row level security;
revoke all on table public.content_reports from public, anon, authenticated;     -- (only through the functions below)

-- Internal: who in the workspace hears of it: its owner and admins, but not whoever sent it, nor the person it's about.
create or replace function public.rb_team(p_report uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select s.x from public.content_reports r
   cross join lateral (select m.user_id as x from public.workspace_members m where m.workspace_id = r.workspace_id and m.status = 'active' and m.role in ('owner', 'admin')
                       union select w.owner_id from public.workspaces w where w.id = r.workspace_id) s
   where r.id = p_report and not r.only_kanbo and s.x is not null and s.x is distinct from r.reporter_id and s.x is distinct from r.subject_user;
$$;
-- Internal: the only one who looks after Kanbo itself? Then what's about them reaches them all the same: a report always
-- reaches somebody. With another one there, it goes to the other.
create or replace function public.rb_only_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = p_user and p.is_admin and not coalesce(p.suspended, false))
     and not exists (select 1 from public.profiles p where p.id <> p_user and p.is_admin and not coalesce(p.suspended, false));
$$;

-- Internal: one email about a report, through the notice queue, exactly as written here. Ten an hour each; past that one
-- more, when the hour is over, says that others are waiting. A threat always goes.
create or replace function public.rb_mail(p_user uuid, p_report uuid, p_subject text, p_lines text[], p_button text, p_path text, p_now boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  site constant text := 'https://www.kanbo.co.uk'; many boolean; key text;
  safe text[] := array(select replace(replace(replace(x, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') from unnest(p_lines) with ordinality u(x, n) order by n);
  head text := replace(replace(replace(p_subject, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
begin
  many := not coalesce(p_now, false) and (select count(*) from public.notify_queue q where q.user_id = p_user and q.event_key like 'report:%' and q.created_at > now() - interval '1 hour') >= 10;
  if many then
    p_subject := 'More reports are waiting'; safe := array['Several more came in within the hour.']; p_lines := safe; p_button := 'Open the reports'; head := p_subject;
  end if;
  key := case when many then 'report:more:' || to_char(now(), 'YYYYMMDDHH24') || ':' || md5(p_path) else 'report:' || p_report end;
  insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, title, deliver_after, payload)
  values (p_user, 'email', 'digest', key, key, left(p_subject, 500), now() + case when many then interval '1 hour' else interval '0' end, jsonb_build_object(
    'v', 1, 'line', left(p_subject, 200), 'url', p_path,
    'email', jsonb_build_object(
      'subject', left(regexp_replace(p_subject, '[[:cntrl:]]+', ' ', 'g'), 180),
      'text', p_subject || E'\n\n' || array_to_string(p_lines, E'\n') || E'\n\n' || p_button || ': ' || site || p_path,
      'html', '<div style="font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#232529;max-width:520px;margin:0 auto;padding:24px">'
        || '<p style="margin:0 0 12px;font-size:18px;font-weight:600">' || head || '</p><p style="margin:0 0 20px">' || array_to_string(safe, '<br>') || '</p>'
        || '<p style="margin:0"><a href="' || site || replace(p_path, '&', '&amp;') || '" style="display:inline-block;background:#7655f8;color:#ffffff;text-decoration:none;border-radius:8px;padding:10px 16px">' || p_button || '</a></p></div>')))
  on conflict (user_id, channel, event_key) do nothing;
end; $$;

-- Internal: who hears that there's a report. The words reported aren't in the notice or the email: only what kind of
-- thing, where, and why. A report is never lost to a notice that fails.
create or replace function public.rb_tell(p_report uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.content_reports; what text; why text; also text; u uuid; n integer := 0;
begin
  select * into r from public.content_reports where id = p_report;
  what := case r.subject_type when 'person' then 'A person' when 'task' then 'A task' when 'comment' then 'A comment' when 'file' then 'A file'
    when 'project' then 'A project' when 'doc' then 'A document' when 'update' then 'A project update' when 'update_comment' then 'A comment on an update'
    when 'crm_record' then 'A record in the CRM' when 'crm_note' then 'A note in the CRM' when 'crm_comment' then 'A comment in the CRM'
    when 'crm_file' then 'A file in the CRM' when 'ai_answer' then 'An AI answer' else 'Something' end;
  why := case r.reason when 'rude' then 'Rude, hateful or bullying' when 'sexual' then 'Sexual or violent' when 'threat' then 'A threat, or someone could get hurt'
    when 'spam' then 'Spam or a scam' when 'private' then 'Shares something private' when 'wrong' then 'Wrong or misleading' else 'Something else' end;
  for u in select public.rb_team(r.id) loop
    n := n + 1;
    insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
    values (u, null, what, 'report', why, jsonb_build_object('report_id', r.id, 'workspace_id', r.workspace_id));
    perform public.rb_mail(u, r.id, what || ' was reported in ' || r.workspace_name, array['Reason: ' || why, 'Open the report to see what it says, who reported it, and what you can do.'], 'Open the report', '/today?settings=reports&ws=' || r.workspace_id, r.reason = 'threat');
  end loop;
  -- Kanbo's own admins: whether somebody else is on it already
  also := case when r.workspace_id is null then 'Only Kanbo has it.'
               when r.only_kanbo then 'Sent to Kanbo only: the workspace''s admins don''t see it.'
               when n > 0 then 'The workspace''s admins have it too.'
               when exists (select 1 from public.workspaces w where w.id = r.workspace_id and w.owner_id = r.reporter_id)
                 or exists (select 1 from public.workspace_members m where m.workspace_id = r.workspace_id and m.user_id = r.reporter_id and m.status = 'active' and m.role in ('owner', 'admin')) then 'It comes from the person who runs the workspace.'
               else 'Nobody else has it: it''s about the only person who runs the workspace.' end;
  for u in select p.id from public.profiles p where p.is_admin and not coalesce(p.suspended, false) and p.id is distinct from r.reporter_id
              and (p.id is distinct from r.subject_user or public.rb_only_admin(p.id)) loop
    perform public.rb_mail(u, r.id, what || ' was reported' || case when r.workspace_name <> '' then ' in ' || r.workspace_name else '' end,
      array['Reason: ' || why, also], 'Open the report', '/admin#reports', r.reason = 'threat');
  end loop;
exception when others then
  raise warning 'report %: not everyone was told (%)', p_report, sqlerrm;
end; $$;

-- Would Kanbo's own copy of a report about this person reach that person? The window says so before anything is sent.
create or replace function public.report_reaches(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.uid() is not null and public.shares_workspace(p_user) and public.rb_only_admin(p_user), false);
$$;

-- Report something. What it says, whose it is and where are read here, never taken from the caller (an AI answer and
-- "something else" are only on their screen, so those come as p_text). The answer: the report's id, and how many of the
-- people who run the workspace have it now ("team"), so nobody is told more than is so.
create or replace function public.report_content(p_type text, p_id uuid, p_reason text, p_note text default null,
  p_only_kanbo boolean default false, p_workspace uuid default null, p_text text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); ws uuid; whose uuid; upd uuid; proj uuid; says text; place text; path text; made uuid; ok boolean := false;
  told text := nullif(btrim(left(coalesce(p_note, ''), 2000)), ''); kanbo_only boolean := coalesce(p_only_kanbo, false);
begin
  if me is null or not public.can_act() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_type = 'task' then
    select true, t.workspace_id, t.user_id, concat_ws(E'\n\n', t.title, nullif(btrim(t.description), '')), t.title, '/?task=' || t.id, public.kanbo_uuid(t.project_id)
      into ok, ws, whose, says, place, path, proj from public.tasks t where t.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'comment' then
    select true, t.workspace_id, c.user_id, c.body, t.title, '/?task=' || t.id, public.kanbo_uuid(t.project_id) into ok, ws, whose, says, place, path, proj
      from public.comments c join public.tasks t on t.id = c.task_id where c.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'file' then
    select true, t.workspace_id, a.user_id, a.name, t.title, '/?task=' || t.id, public.kanbo_uuid(t.project_id) into ok, ws, whose, says, place, path, proj
      from public.attachments a join public.tasks t on t.id = a.task_id where a.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'person' then
    if p_id is distinct from me and public.shares_workspace(p_id) then
      select true, m.workspace_id into ok, ws from public.workspace_members m
       where m.user_id = p_id and m.status = 'active' and public.is_member(m.workspace_id)
       order by (m.workspace_id is not distinct from p_workspace) desc, m.created_at limit 1;
      whose := p_id; says := '';
    end if;
  elsif p_type = 'project' then
    select true, p.workspace_id, p.user_id, concat_ws(E'\n\n', p.name, nullif(btrim(p.description), '')), p.name, '/p/' || p.id, p.id
      into ok, ws, whose, says, place, path, proj from public.projects p where p.id = p_id and public.can_see_project(p.id);
  elsif p_type = 'doc' then
    select true, d.workspace_id, d.created_by, concat_ws(E'\n\n', nullif(d.title, ''), public.kanbo_doc_plain_text(d.body)), coalesce(nullif(d.title, ''), 'A document'), '/p/' || d.project_id || '/docs/' || d.id, d.project_id
      into ok, ws, whose, says, place, path, proj from public.project_docs d where d.id = p_id and public.can_see_project(d.project_id);
  elsif p_type in ('update', 'update_comment') then
    if p_type = 'update' then
      select u.id, u.user_id, u.summary into upd, whose, says from public.status_updates u where u.id = p_id;
    elsif to_regclass('public.status_update_comments') is not null then
      execute 'select c.update_id, c.user_id, c.body from public.status_update_comments c where c.id = $1' into upd, whose, says using p_id;
    end if;
    select true, p.workspace_id, p.name, '/p/' || p.id || '/updates', p.id into ok, ws, place, path, proj
      from public.status_updates u join public.projects p on p.id = public.kanbo_uuid(u.project_id) where u.id = upd and public.can_see_project(p.id);
  elsif p_type = 'crm_record' then
    select true, r.workspace_id, r.created_by, r.name, r.name, public.crm_record_path(r.id) into ok, ws, whose, says, place, path
      from public.crm_records r where r.id = p_id and public.crm_record_level(r.id) >= 1;
  elsif p_type = 'crm_comment' then
    select true, c.workspace_id, c.created_by, c.body, r.name, public.crm_record_path(r.id, 'comments') into ok, ws, whose, says, place, path
      from public.crm_comments c join public.crm_records r on r.id = c.record_id
     where c.id = p_id and public.crm_record_level(r.id) >= 1 and (c.list_id is null or public.crm_list_level(c.list_id) >= 1);
  elsif p_type = 'crm_file' then
    select true, f.workspace_id, f.created_by, concat_ws(E'\n', f.name, f.url), r.name, public.crm_record_path(r.id, 'files') into ok, ws, whose, says, place, path
      from public.crm_files f join public.crm_records r on r.id = f.record_id where f.id = p_id and public.crm_record_level(r.id) >= 1;
  elsif p_type = 'crm_note' then
    select true, n.workspace_id, n.created_by, concat_ws(E'\n\n', nullif(n.title, ''), n.text), coalesce(nullif(n.title, ''), 'A note'), '/crm/notes/' || n.id
      into ok, ws, whose, says, place, path from public.crm_notes n
     where n.id = p_id and case when n.record_id is null then n.workspace_id in (select public.crm_my_workspaces()) else public.crm_record_level(n.record_id) >= 1 end;
  elsif p_type in ('ai_answer', 'other') then
    ok := p_workspace is null or public.is_member(p_workspace);
    ws := p_workspace; says := coalesce(p_text, '');
    if p_type = 'other' and told is null then raise exception 'say what it is' using errcode = '22023'; end if;
  else
    raise exception 'unknown kind of report' using errcode = '22023';
  end if;
  if ok is not true then raise exception 'not found' using errcode = 'P0002'; end if;
  if whose = me and p_type not in ('task', 'project', 'doc', 'crm_record', 'crm_note') then raise exception 'that is your own' using errcode = '22023'; end if;   -- (others write in those too)

  says := left(coalesce(says, ''), 4000);
  -- The very same report again (pressed twice, say) is the one that's there. Anything new, a note, another reason, other people
  -- to tell, another workspace, or what it says by now, is a report of its own: nothing written for one lot of people ever ends
  -- up in front of others, and whoever should hear of it does.
  select x.id into made from public.content_reports x
   where x.reporter_id = me and x.subject_type = p_type and x.subject_id is not distinct from p_id and x.workspace_id is not distinct from ws
     and x.only_kanbo = kanbo_only and x.reason = p_reason and x.excerpt = says and (told is null or x.note = told)
     and x.kanbo_done_at is null and x.team_done_at is null and x.created_at > now() - interval '30 days' order by x.created_at desc limit 1;
  if made is not null then return jsonb_build_object('id', made, 'team', (select count(*) from public.rb_team(made))); end if;
  if (select count(*) from public.content_reports x where x.reporter_id = me and x.created_at > now() - interval '1 day') >= 30 then
    raise exception 'too many reports today' using errcode = '54000';
  end if;
  delete from public.content_reports x where x.kanbo_done_at < now() - interval '1 year';     -- kept for a year once dealt with
  insert into public.content_reports (workspace_id, workspace_name, reporter_id, subject_type, subject_id, subject_user, subject_name, project_id, title, link, excerpt, reason, note, only_kanbo)
  values (ws, left(coalesce((select w.name from public.workspaces w where w.id = ws), ''), 200), me, p_type, p_id, whose,
          left(case when whose is null then '' else public.kanbo_person_name(whose) end, 200), proj, left(coalesce(place, ''), 300), path, says, p_reason, told, kanbo_only)
  returning id into made;
  perform public.rb_tell(made);
  return jsonb_build_object('id', made, 'team', (select count(*) from public.rb_team(made)));
end; $$;

-- Internal: is it still where it was? Null when that can't be said. (One question at a time: a table that isn't here is never asked.)
create or replace function public.rb_there(p_type text, p_id uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if p_id is null then return null;
  elsif p_type = 'comment' then return exists (select 1 from public.comments x where x.id = p_id);
  elsif p_type = 'file' then return exists (select 1 from public.attachments x where x.id = p_id);
  elsif p_type = 'task' then return exists (select 1 from public.tasks x where x.id = p_id);
  elsif p_type = 'project' then return exists (select 1 from public.projects x where x.id = p_id);
  elsif p_type = 'doc' then return exists (select 1 from public.project_docs x where x.id = p_id);
  elsif p_type = 'update' then return exists (select 1 from public.status_updates x where x.id = p_id);
  elsif p_type = 'crm_record' then return exists (select 1 from public.crm_records x where x.id = p_id);
  elsif p_type = 'crm_note' then return exists (select 1 from public.crm_notes x where x.id = p_id);
  elsif p_type = 'crm_comment' then return exists (select 1 from public.crm_comments x where x.id = p_id);
  elsif p_type = 'crm_file' then return exists (select 1 from public.crm_files x where x.id = p_id);
  end if;
  return null;
end; $$;

-- What was reported in a workspace: for its owner and admins, open ones first. Not what's about themselves, and not
-- what the reporter sent to Kanbo only. "shut": it's in a project this one of them may not open (0058), so there's no
-- link. The words are there all the same: the reporter sent them these, and was told so.
create or replace function public.workspace_reports(p_workspace uuid)
returns table (id uuid, created_at timestamptz, subject_type text, subject_id uuid, subject_user uuid, subject_name text, title text, link text,
  excerpt text, reason text, note text, reporter_name text, done_at timestamptz, done_by text, still_there boolean, shut boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.ws_role(p_workspace) not in ('owner', 'admin') then raise exception 'not authorized' using errcode = '42501'; end if;
  return query select r.id, r.created_at, r.subject_type, r.subject_id, r.subject_user, r.subject_name, r.title, case when not r.is_shut then r.link end, r.excerpt, r.reason, r.note,
      case when r.reporter_id is null then '' else public.kanbo_person_name(r.reporter_id) end, r.team_done_at,
      case when r.team_done_by is null then '' else public.kanbo_person_name(r.team_done_by) end,
      public.rb_there(r.subject_type, r.subject_id), r.is_shut
    from (select c.*, exists (select 1 from public.projects p where p.id = c.project_id) and not public.can_see_project(c.project_id) as is_shut from public.content_reports c) r
   where r.workspace_id = p_workspace and not r.only_kanbo and r.subject_user is distinct from auth.uid()
   order by (r.team_done_at is null) desc, r.created_at desc limit 200;
end; $$;
create or replace function public.workspace_report_done(p_id uuid, p_done boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.content_reports r set team_done_at = case when p_done then now() end, team_done_by = case when p_done then auth.uid() end
   where r.id = p_id and not r.only_kanbo and r.subject_user is distinct from auth.uid() and public.ws_role(r.workspace_id) in ('owner', 'admin');
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end; $$;

-- Every report, for Kanbo's own admins: one about themselves only if there's no other admin to look at it.
create or replace function public.admin_reports() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  return coalesce((select json_agg(row_to_json(x)) from (
    select r.id, r.created_at, r.workspace_id, r.workspace_name, r.subject_type, r.subject_user, r.subject_name, su.email as subject_email, r.title, r.excerpt, r.reason, r.note,
           r.only_kanbo, r.reporter_id, case when r.reporter_id is null then '' else public.kanbo_person_name(r.reporter_id) end as reporter_name, ru.email as reporter_email,
           r.team_done_at, r.kanbo_done_at as done_at
      from public.content_reports r left join auth.users su on su.id = r.subject_user left join auth.users ru on ru.id = r.reporter_id
     where r.subject_user is distinct from auth.uid() or public.rb_only_admin(auth.uid())
     order by (r.kanbo_done_at is null) desc, r.created_at desc limit 300) x), '[]'::json);
end; $$;
create or replace function public.admin_report_done(p_id uuid, p_done boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  update public.content_reports r set kanbo_done_at = case when p_done then now() end, kanbo_done_by = case when p_done then auth.uid() end
   where r.id = p_id and (r.subject_user is distinct from auth.uid() or public.rb_only_admin(auth.uid()));
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  perform public.admin_log(case when p_done then 'Dealt with a report' else 'Reopened a report' end, p_id::text, null);
end; $$;

-- ---------- 3. a workspace's owner and admins can remove a comment or a file ----------
-- (the tasks they can see decide: the inner select follows the task's own rules)
drop policy if exists "owners and admins remove comments" on public.comments;
create policy "owners and admins remove comments" on public.comments for delete to authenticated
  using (exists (select 1 from public.tasks t where t.id = comments.task_id and t.workspace_id is not null and public.ws_role(t.workspace_id) in ('owner', 'admin')));
drop policy if exists "owners and admins remove attachments" on public.attachments;
create policy "owners and admins remove attachments" on public.attachments for delete to authenticated
  using (exists (select 1 from public.tasks t where t.id = attachments.task_id and t.workspace_id is not null and public.ws_role(t.workspace_id) in ('owner', 'admin')));
drop policy if exists "owners and admins remove task-files" on storage.objects;
create policy "owners and admins remove task-files" on storage.objects for delete to authenticated
  using (bucket_id = 'task-files' and exists (
    select 1 from public.attachments a join public.tasks t on t.id = a.task_id
     where a.path = storage.objects.name and split_part(a.path, '/', 2) = a.task_id::text
       and t.workspace_id is not null and public.ws_role(t.workspace_id) in ('owner', 'admin')));

-- The history says so: who, whose, on which task. Only when it's taken off by hand (depth 1), not when a task goes
-- and takes everything on it along.
create or replace function public.rb_removed_by() returns trigger
language plpgsql security definer set search_path = public as $$
declare t record; mailed boolean;
begin
  if pg_trigger_depth() > 1 or auth.uid() is null or old.user_id is null or old.user_id = auth.uid() then return null; end if;
  -- (what came with an email from outside is kept under a teammate's name, but it was never theirs: 0060)
  if tg_table_name = 'attachments' and to_regclass('public.task_emails') is not null then
    execute 'select exists (select 1 from public.task_emails e where $1 = any (e.attachment_ids))' into mailed using old.id;
    if mailed then return null; end if;
  end if;
  select x.id, x.workspace_id, x.title into t from public.tasks x where x.id = old.task_id;
  if t.workspace_id is not null then
    perform public.audit_log(t.workspace_id, tg_argv[0], 'task', t.id::text, t.title, jsonb_build_object('whose', left(public.kanbo_person_name(old.user_id), 200)));
  end if;
  return null;
exception when others then
  raise warning 'history skipped (%): %', tg_argv[0], sqlerrm;
  return null;
end; $$;
drop trigger if exists trg_comment_removed_by on public.comments;
create trigger trg_comment_removed_by after delete on public.comments for each row execute function public.rb_removed_by('comment.removed');
drop trigger if exists trg_file_removed_by on public.attachments;
create trigger trg_file_removed_by after delete on public.attachments for each row execute function public.rb_removed_by('file.removed');

-- ---------- 4. what someone agreed to, and when ----------
-- A table of its own: teammates can read a person's profile, and this is nobody's business but theirs.
create table if not exists public.user_agreements (
  user_id   uuid not null references auth.users (id) on delete cascade,
  what      text not null check (what in ('terms', 'ai')),
  version   text not null check (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  agreed_at timestamptz not null default now(),
  primary key (user_id, what)
);
alter table public.user_agreements enable row level security;
revoke all on table public.user_agreements from public, anon, authenticated;
grant select on table public.user_agreements to authenticated;
drop policy if exists "agreements: your own" on public.user_agreements;
create policy "agreements: your own" on public.user_agreements for select to authenticated using (user_id = (select auth.uid()));

-- p_what 'terms' or 'ai'; the version is the date of the words they saw, and the first time counts. The AI's can be taken
-- back (no version). Only this writes there: a date somebody could put in by hand would mean nothing.
create or replace function public.agree_to(p_what text, p_version text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_what is null or p_what not in ('terms', 'ai') or (p_version is null and p_what = 'terms') or p_version !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'unknown' using errcode = '22023'; end if;
  if p_version is null then delete from public.user_agreements a where a.user_id = me and a.what = p_what; return null; end if;
  insert into public.user_agreements as a (user_id, what, version) values (me, p_what, p_version)
  on conflict (user_id, what) do update set version = excluded.version, agreed_at = now() where a.version is distinct from excluded.version;
  return (select a.agreed_at from public.user_agreements a where a.user_id = me and a.what = p_what);
end; $$;

-- ---------- 5. who may call what ----------
do $grants$ declare f text; begin
  foreach f in array array['public.has_blocked(uuid,uuid)', 'public.rb_comment_by()', 'public.rb_activity_gate()', 'public.rb_queue_gate()', 'public.rb_block_made()',
    'public.rb_crm_notice_gate()', 'public.rb_mail(uuid,uuid,text,text[],text,text,boolean)', 'public.rb_team(uuid)', 'public.rb_only_admin(uuid)', 'public.rb_tell(uuid)', 'public.rb_there(text,uuid)', 'public.rb_removed_by()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['public.report_content(text,uuid,text,text,boolean,uuid,text)', 'public.report_reaches(uuid)', 'public.workspace_reports(uuid)', 'public.workspace_report_done(uuid,boolean)',
    'public.admin_reports()', 'public.admin_report_done(uuid,boolean)', 'public.agree_to(text,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $grants$;

insert into public.schema_migrations (version) values ('0064') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0064') as recorded,
--   (select bool_and(c.relrowsecurity) and count(*) = 3 from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('user_blocks', 'content_reports', 'user_agreements')) as rls_on,
--   not has_table_privilege('authenticated', 'public.content_reports', 'select,insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.user_agreements', 'insert,update,delete')
--     and not has_table_privilege('anon', 'public.user_blocks', 'select,insert,update,delete') as closed,
--   (select count(*) = 6 from pg_trigger where not tgisinternal and tgname in ('trg_a_comment_by', 'trg_blocked_activity', 'trg_blocked_queue', 'trg_block_made', 'trg_comment_removed_by', 'trg_file_removed_by')) as gates_on,
--   (to_regclass('public.crm_notices') is null or exists (select 1 from pg_trigger where tgname = 'crm_b_blocked')) as crm_gate_on,
--   (select count(*) = 3 from pg_policies where policyname in ('owners and admins remove comments', 'owners and admins remove attachments', 'owners and admins remove task-files')) as admins_can_remove,
--   exists (select 1 from public.profiles where is_admin and not coalesce(suspended, false)) as somebody_hears;
-- <<<<<<<<<< end of 0064_report_block.sql <<<<<<<<<<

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

-- >>>>>>>>>> 0067_leaving.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0067 · Leaving
--
-- When somebody deletes their account, what they made for a team stays with the team (0042). Until now it kept their
-- name, and their files stayed in storage for good. From now on:
--
--   1. What stays says "Former member" in place of their name: comments, histories, the bin, other people's Inbox and
--      notices that are still to go. Nothing anybody typed is changed, and nobody else is renamed: a notice only says
--      a name, so one that somebody else in the receiver's teams has or had too is left as it is.
--   2. If they ask for it (public.account_leaving.content), their comments and the files they added go too, from the
--      bin as well. If that can't be done the account stays, so nobody is told that something is gone when it isn't.
--      Nothing else in here ever stops a deletion.
--   3. Files that nothing points at any more join 0047's queue, and storage_cleanup_next() at last gives the server
--      what's in it: theirs, and those of what was deleted from the bin. Each is looked at again just before.
--   4. Two things that were wrong before: a reaction no longer puts the name of whoever reacted on somebody else's
--      comment (the ones that had it get their writer's name back), and a report that has been dealt with goes a year
--      later, as the privacy policy says (0064 only did that when somebody sent another one).
--   4. Two deletions that Postgres could refuse now work: see the end of before_user_delete_0067.
--
-- It works from the moment it has run, whichever way an account is deleted. The website says so, and offers the tick,
-- once the functions are renewed (DEPLOYMENT.md, Step 29). It needs 0042 and 0047 and gets on with everything after
-- them in any order: what isn't there is left out. Running it twice changes nothing.
-- Undo: supabase/rollback/0067_leaving_undo.sql
-- ============================================================

-- the triggers lock auth.users and audit_events for a moment: rather give up than hold everybody up
set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null
     or (select count(*) from public.schema_migrations where version in ('0042', '0047')) < 2 then
    raise exception '0067 needs Kanbo''s earlier database updates first (0042 and 0047).';
  end if;
end $pre$;

-- ---------- 1. what the server writes down ----------
-- Just before it deletes the account: do their comments and files go too? Gone with the account.
create table if not exists public.account_leaving (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  content  boolean not null default false,
  asked_at timestamptz not null default now()
);
-- Emails and meetings in the CRM say who was on them, and there can be many thousands: done afterwards, a part at a
-- time (leaving_names_next). A row goes as soon as its last part is done.
create table if not exists public.leaving_names (
  person     uuid primary key,                       -- (their account is gone)
  addresses  text[] not null,
  workspaces uuid[] not null,
  after      uuid,                                   -- done up to this one
  asked_at   timestamptz not null default now()
);
do $rls$ declare t text; begin
  foreach t in array array['account_leaving', 'leaving_names'] loop
    execute format('alter table public.%I enable row level security', t);      -- no policies: only the server
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $rls$;
-- when a file was last tried: not again within the hour
alter table public.storage_cleanup add column if not exists tried_at timestamptz;
-- 0042 hands a project update to the workspace's owner, and before 0051 no other column says whose words it is: without
-- this it would read as the owner's own
alter table public.status_updates add column if not exists author_gone boolean not null default false;

-- ---------- 2. whose name is it ----------
-- What this person is called, and was called when the database wrote something down for them.
create or replace function public.leaving_names_of(p_user uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct q.n), '{}') from (
    select public.kanbo_person_name(p_user) as n
    union all select u.email::text from auth.users u where u.id = p_user
    union all select btrim(m.name) from public.workspace_members m where m.user_id = p_user
       and not exists (select 1 from public.profiles p where p.id = p_user and btrim(coalesce(p.first_name, '') || coalesce(p.last_name, '')) <> '')
    union all select e.actor_name from public.task_events e where e.actor_id = p_user
    union all select c.author_name from public.comments c where c.user_id = p_user
    union all select a.actor_name from public.audit_events a where a.actor_id = p_user) q
   where btrim(q.n) <> '' and q.n not in ('Kanbo', 'Someone', 'Former member');
$$;

-- The workspaces where somebody else has this name, or had it when they did something there.
create or replace function public.leaving_namesakes(p_user uuid, p_name text) returns uuid[]
language sql stable security definer set search_path = public as $$
  with other as materialized (
    select p.id from public.profiles p where lower(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, ''))) = lower(btrim(p_name))
    union select m.user_id from public.workspace_members m where lower(btrim(m.name)) = lower(btrim(p_name))
    union select a.actor_id from public.audit_events a where a.actor_name = p_name
    union select e.actor_id from public.task_events e where e.actor_name = p_name)
  , o as materialized (select id from other where id is not null and id <> p_user)
  select coalesce(array_agg(distinct q.w), '{}') from (
    select m.workspace_id as w from public.workspace_members m where m.user_id in (select id from o)
    union all select w.id from public.workspaces w where w.owner_id in (select id from o)
    union all select a.workspace_id from public.audit_events a where a.actor_id in (select id from o) or a.target_id in (select id::text from o)
    union all select t.workspace_id from public.comments c join public.tasks t on t.id = c.task_id where c.user_id in (select id from o)
    union all select t.workspace_id from public.task_events e join public.tasks t on t.id = e.task_id where e.actor_id in (select id from o)) q
   where q.w is not null;
$$;

-- "Ada Lee mentioned you" → "Former member mentioned you". Null when it doesn't begin with one of the names.
create or replace function public.leaving_say(p_text text, p_names text[]) returns text
language sql immutable set search_path = public as $$
  select 'Former member' || substr(p_text, length(n) + 1) from unnest(p_names) n
   where left(p_text, length(n)) = n and substr(p_text, length(n) + 1, 1) in ('', ' ')
   order by length(n) desc limit 1;
$$;

-- A bin entry's snapshot without their name; with p_content without their comments and files too. p_mailed: files that
-- came with somebody else's email, which are kept under a teammate's name but were never theirs (0060).
create or replace function public.leaving_snapshot(p_snap jsonb, p_user uuid, p_content boolean, p_mailed uuid[] default '{}') returns jsonb
language plpgsql stable set search_path = public as $$
declare s jsonb := p_snap; me text := p_user::text; gone text[] := '{}';
begin
  if jsonb_typeof(s -> 'task_events') = 'array' then
    s := jsonb_set(s, '{task_events}', coalesce((select jsonb_agg(case when x.v ->> 'actor_id' = me then x.v || '{"actor_name": "Former member"}' else x.v end order by x.n)
      from jsonb_array_elements(s -> 'task_events') with ordinality x(v, n)), '[]'::jsonb));
  end if;
  if jsonb_typeof(s -> 'comments') = 'array' then
    s := jsonb_set(s, '{comments}', coalesce((select jsonb_agg(case when x.v ->> 'user_id' = me then x.v || '{"author_name": "Former member"}' else x.v end order by x.n)
      from jsonb_array_elements(s -> 'comments') with ordinality x(v, n) where not p_content or x.v ->> 'user_id' is distinct from me), '[]'::jsonb));
  end if;
  if not p_content then return s; end if;
  if jsonb_typeof(s -> 'attachments') = 'array' then
    gone := array(select x ->> 'id' from jsonb_array_elements(s -> 'attachments') x
                   where x ->> 'user_id' = me and split_part(x ->> 'path', '/', 1) = me and not (public.kanbo_uuid(x ->> 'id') = any (p_mailed)));
    s := jsonb_set(s, '{attachments}', coalesce((select jsonb_agg(x.v order by x.n)
      from jsonb_array_elements(s -> 'attachments') with ordinality x(v, n) where not (coalesce(x.v ->> 'id', '') = any (gone))), '[]'::jsonb));
  end if;
  if jsonb_typeof(s -> 'tasks') = 'array' then      -- (a cover that isn't there any more would stop the restore)
    s := jsonb_set(s, '{tasks}', coalesce((select jsonb_agg(x.v
        || case when x.v ->> 'cover_attachment_id' = any (gone) then '{"cover_attachment_id": null}'::jsonb else '{}'::jsonb end
        || case when exists (select 1 from jsonb_array_elements(coalesce(p_snap -> 'comments', '[]'::jsonb)) c where c ->> 'task_id' = x.v ->> 'id' and c ->> 'user_id' = me)
                then jsonb_build_object('comments', (select count(*) from jsonb_array_elements(s -> 'comments') c where c ->> 'task_id' = x.v ->> 'id')) else '{}'::jsonb end order by x.n)
      from jsonb_array_elements(s -> 'tasks') with ordinality x(v, n)), '[]'::jsonb));
  end if;
  return s;
end; $$;

-- The workspaces that go with them: theirs, with nobody to pass them to (0042's rule: an admin or a member, never a guest).
create or replace function public.leaving_going(p_user uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(w.id), '{}') from public.workspaces w where w.owner_id = p_user and not exists (
    select 1 from public.workspace_members m where m.workspace_id = w.id and m.status = 'active' and m.user_id is not null and m.user_id <> p_user and m.role <> 'guest');
$$;

-- ---------- 3. their comments and files, when they asked for that ----------
-- As if they had deleted each one by hand, with one difference: in the CRM a comment takes its replies along, and here
-- what others wrote stays, under the first of theirs. Only in the workspaces that stay: the rest goes anyway, and a row
-- that was changed here could get in the way of it. Raises when it can't.
create or replace function public.leaving_content(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare mailed uuid[] := '{}'; touched uuid[]; going uuid[] := public.leaving_going(p_user);
begin
  if to_regclass('public.task_emails') is not null then
    execute 'select coalesce(array_agg(x), ''{}'') from public.task_emails e, unnest(e.attachment_ids) x where e.sender_user_id is distinct from $1' into mailed using p_user;
  end if;
  -- the bin first: what's restored later comes back without them
  update public.trash t set snapshot = q.s,
         summary = case when jsonb_typeof(t.summary -> 'counts') = 'object' then jsonb_set(t.summary, '{counts}', (t.summary -> 'counts')
           || jsonb_build_object('comments', jsonb_array_length(coalesce(q.s -> 'comments', '[]'::jsonb)), 'attachments', jsonb_array_length(coalesce(q.s -> 'attachments', '[]'::jsonb)))) else t.summary end
    from (select x.id, public.leaving_snapshot(x.snapshot, p_user, true, mailed) as s from public.trash x
           where x.workspace_id is not null and not (x.workspace_id = any (going)) and position(p_user::text in x.snapshot::text) > 0) q
   where q.id = t.id;

  touched := array(select distinct c.task_id from public.comments c join public.tasks t on t.id = c.task_id
                    where c.user_id = p_user and t.workspace_id is not null and not (t.workspace_id = any (going)));
  delete from public.comments c where c.user_id = p_user and c.task_id = any (touched);      -- (replies stay, as comments of their own: 0040)
  update public.tasks t set comments = q.n
    from (select x.id, (select count(*) from public.comments c where c.task_id = x.id) as n from unnest(touched) x(id)) q
   where t.id = q.id and t.comments is distinct from q.n;
  -- (one they were left when somebody else went is in that person's folder: it isn't theirs)
  delete from public.attachments a using public.tasks t where t.id = a.task_id and t.workspace_id is not null and not (t.workspace_id = any (going))
     and a.user_id = p_user and split_part(a.path, '/', 1) = p_user::text and not (a.id = any (mailed));

  if to_regclass('public.status_update_comments') is not null then
    execute 'delete from public.status_update_comments c where c.user_id = $1' using p_user;
  end if;
  if to_regclass('public.crm_comments') is not null then
    execute $q$
      with heads as (select distinct on (c.thread_id) c.thread_id as was, c.id as now_, r.resolved_at
                       from public.crm_comments c join public.crm_comments r on r.id = c.thread_id
                      where r.created_by = $1 and c.created_by is distinct from $1 and not (c.workspace_id = any ($2)) order by c.thread_id, c.created_at, c.id)
      update public.crm_comments c set thread_id = nullif(h.now_, c.id), resolved_at = case when c.id = h.now_ then h.resolved_at else c.resolved_at end
        from heads h where c.thread_id = h.was and c.created_by is distinct from $1 $q$ using p_user, going;
    execute 'delete from public.crm_comments c where c.created_by = $1' using p_user;
  end if;
  if to_regclass('public.crm_files') is not null then
    execute 'delete from public.crm_files f where f.created_by = $1' using p_user;
  end if;
end; $$;

-- SERVICE ROLE ONLY. The deletion failed, and it was asked to take the comments and files: was that why? Tries that
-- part alone and takes it all back.
create or replace function public.leaving_content_ok(p_user uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('lock_timeout', '2s', true);
  perform public.leaving_content(p_user);
  raise exception using errcode = 'KB067';
exception when sqlstate 'KB067' then return true;
  when others then return false;
end; $$;

-- ---------- 4. files ----------
-- Which of these stored files does something still point at? A thing in the bin counts.
create or replace function public.storage_in_use(p_bucket text, p_paths text[]) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare used text[] := '{}'; more text[];
begin
  if coalesce(cardinality(p_paths), 0) = 0 then return used; end if;
  if p_bucket = 'task-files' then
    used := array(select a.path from public.attachments a where a.path = any (p_paths)
                  union select e ->> 'path' from public.trash t
                    cross join lateral jsonb_array_elements(case when jsonb_typeof(t.snapshot -> 'attachments') = 'array' then t.snapshot -> 'attachments' else '[]'::jsonb end) e
                   where t.restored_at is null and e ->> 'path' = any (p_paths));
    if to_regclass('public.task_emails') is not null then
      execute 'select array(select distinct x from public.task_emails e, unnest(e.attachment_paths) x where x = any ($1))' into more using p_paths;
    end if;
  elsif p_bucket = 'crm-files' and to_regclass('public.crm_files') is not null then
    execute 'select array(select f.path from public.crm_files f where f.path = any ($1))' into more using p_paths;
  elsif p_bucket = 'crm-mail' and to_regclass('public.crm_outbox') is not null then
    execute 'select array(select distinct f ->> ''path'' from public.crm_outbox o, jsonb_array_elements(o.attachments) f where f ->> ''path'' = any ($1))' into more using p_paths;
  elsif p_bucket = 'campaign-images' then
    -- (a picture has no row of its own: as long as its workspace is there, or a campaign or brand anywhere names it)
    used := array(select x from unnest(p_paths) x where exists (select 1 from public.workspaces w where w.id::text = split_part(x, '/', 1)));
    if to_regclass('public.mkt_campaigns') is not null then
      execute $q$select array(select x from unnest($1) x
        where exists (select 1 from public.mkt_campaigns c where position(x in concat(c.html, c.design::text, c.frozen::text)) > 0)
           or exists (select 1 from public.mkt_brands b where position(x in concat(b.logo_url, b.theme::text)) > 0))$q$ into more using p_paths;
    end if;
  end if;
  return used || coalesce(more, '{}');
end; $$;

-- ---------- 5. before the account goes ----------
-- Fires before 0042's, 0047's and 0048's (triggers fire by name): after those nobody knows any more whose a comment was.
create or replace function public.before_user_delete_0067() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  me text := old.id::text; began timestamptz := clock_timestamp();
  tick boolean := false; email_ text; names text[] := '{}'; teams uuid[] := '{}'; desks uuid[] := '{}'; going uuid[] := '{}'; mates uuid[] := '{}'; more uuid[]; ok uuid[]; shut uuid[]; addrs text[];
  part record; n text; k text; was text[] := '{}';
  before constant text[] := array['lock_timeout', 'request.jwt.claims', 'request.jwt.claim.sub', 'request.jwt.claim.role', 'request.jwt.claim.email'];
begin
  -- As the server, whoever is deleting them: under a signed-in admin the comments' own trigger would put the writer
  -- back. And waiting for a lock no longer than a second: the account goes either way.
  foreach k in array before loop was := was || coalesce(current_setting(k, true), ''); end loop;
  foreach k in array before loop perform set_config(k, case k when 'lock_timeout' then '1s' else '' end, true); end loop;

  begin
    -- (what was asked for a while ago, and came to nothing, doesn't count)
    tick := coalesce((select a.content from public.account_leaving a where a.user_id = old.id and a.asked_at > now() - interval '10 minutes'), false);
    email_ := case when old.email_confirmed_at is not null then nullif(lower(btrim(old.email)), '') end;
    names := public.leaving_names_of(old.id);
    going := public.leaving_going(old.id);
    teams := array(select w.id from public.workspaces w where w.owner_id = old.id
                   union select m.workspace_id from public.workspace_members m where m.user_id = old.id and m.status = 'active'
                   except select unnest(going));
    -- where they were on the team, and not a guest: a client's emails are the team's, and so is the client's name there
    desks := array(select w.id from public.workspaces w where w.owner_id = old.id
                   union select m.workspace_id from public.workspace_members m where m.user_id = old.id and m.status = 'active' and m.role <> 'guest'
                   union select a.workspace_id from public.audit_events a where a.target_kind = 'member' and a.target_id = me and a.action = 'member.removed' and a.detail ->> 'role' <> 'guest'
                   except select unnest(going));
    -- and the teams they had left, or been taken off, before: as long as something there is theirs or about them
    teams := array(select unnest(teams) union select unnest(desks) union select q.w from (
        select a.workspace_id as w from public.audit_events a where a.actor_id = old.id or (a.target_kind = 'member' and a.target_id = me)
        union all select t.workspace_id from public.comments c join public.tasks t on t.id = c.task_id where c.user_id = old.id
        union all select t.workspace_id from public.task_events e join public.tasks t on t.id = e.task_id where e.actor_id = old.id
        union all select t.workspace_id from public.tasks t where t.user_id = old.id or t.assignee_id = me) q where q.w is not null and not (q.w = any (going)));
    mates := array(select m.user_id from public.workspace_members m where m.workspace_id = any (teams) and m.status = 'active' and m.user_id is not null and m.user_id <> old.id
                   union select w.owner_id from public.workspaces w where w.id = any (teams) and w.owner_id <> old.id);
  exception when others then
    if tick then raise; end if;
    raise warning 'leaving: not everything could be looked up (%)', sqlstate;
  end;

  -- files that may be nobody's in a moment: afterwards the ones that are still somebody's come off again
  begin
    insert into public.storage_cleanup (bucket, path, reason, queued_at)
    select distinct 'task-files', q.path, 'account', now() from (
      select a.path from public.attachments a join public.tasks t on t.id = a.task_id
       where a.user_id = old.id or (t.workspace_id is null and t.user_id = old.id) or t.workspace_id = any (going)
      union all
      select e ->> 'path' from public.trash t
        cross join lateral jsonb_array_elements(case when jsonb_typeof(t.snapshot -> 'attachments') = 'array' then t.snapshot -> 'attachments' else '[]'::jsonb end) e
       where t.restored_at is null and ((t.workspace_id is null and t.user_id = old.id) or t.workspace_id = any (going) or e ->> 'user_id' = me)) q
     where coalesce(q.path, '') <> ''
    on conflict (bucket, path) do nothing;
  exception when others then
    raise warning 'leaving: files weren''t queued (%)', sqlstate;
  end;
  -- what storage has itself: files whose row went long ago, those put on an email that was never sent, and pictures
  begin
    if to_regclass('storage.objects') is not null then
      insert into public.storage_cleanup (bucket, path, reason, queued_at)
      select o.bucket_id, o.name, 'account', now() from storage.objects o
       where (o.bucket_id = 'task-files' and split_part(o.name, '/', 1) = me)
          or (o.bucket_id = 'crm-mail' and (split_part(o.name, '/', 2) = me or split_part(o.name, '/', 1) = any (going::text[])))
          or (o.bucket_id in ('crm-files', 'campaign-images') and split_part(o.name, '/', 1) = any (going::text[]))
      on conflict (bucket, path) do nothing;
    end if;
  exception when others then
    raise warning 'leaving: storage wasn''t looked through (%)', sqlstate;
  end;

  -- what they ticked: it goes, or they stay (nothing catches this one)
  if tick then perform public.leaving_content(old.id); end if;

  -- Their name, wherever their id is beside it. One part at a time: if one can't be done the others still are, and
  -- what has no table here is left out. Supabase gives a deletion ten seconds, so past six no other part is begun.
  -- Each also empties every column that names them, which the foreign keys would do a moment later: changing a row
  -- twice in one go makes Postgres look again whether its workspace is there, and one that goes with them isn't.
  -- $1 who, $2 their names, $3 the teams that stay, $4 their address, $5 who's in those teams, $6 the workspaces that go
  for part in select * from (values
    ('comments', 'comments', 'update public.comments set author_name = ''Former member'', user_id = null where user_id = $1'),
    -- (somebody else's that got their name through a reaction, before this)
    ('comments by others', 'comments', $q$update public.comments c set author_name = public.kanbo_person_name(c.user_id) from public.tasks t
       where t.id = c.task_id and t.workspace_id = any ($3) and c.user_id <> $1 and c.author_name = any ($2) and public.kanbo_person_name(c.user_id) <> c.author_name$q$),
    ('updates', 'status_updates', 'update public.status_updates set author_gone = true where user_id = $1'),
    ('update comments', 'status_update_comments', 'update public.status_update_comments set author_name = ''Former member'', user_id = null where user_id = $1'),
    ('task history', 'task_events', 'update public.task_events set actor_name = ''Former member'', actor_id = null where actor_id = $1'),
    ('history', 'audit_events', 'update public.audit_events set actor_name = ''Former member'', actor_id = null where actor_id = $1'),
    -- (their address only: an invitation they took up may have been somebody else's, and one that's still open is nobody's yet)
    ('history about them', 'audit_events', $q$update public.audit_events a set target_title = 'Former member', detail = a.detail - 'email', actor_id = nullif(a.actor_id, $1)
       where a.target_kind = 'member' and (a.target_id = $1::text or (lower(btrim(a.detail ->> 'email')) = $4
         and not exists (select 1 from auth.users u where u.id::text = a.target_id)
         and not exists (select 1 from public.workspace_members m where m.workspace_id = a.workspace_id and m.user_id is null and lower(btrim(m.email)) = $4)))$q$),
    ('bin', 'trash', 'update public.trash set deleted_by_name = ''Former member'', deleted_by = null, restored_by = nullif(restored_by, $1) where deleted_by = $1'),
    ('bin contents', 'trash', 'update public.trash t set snapshot = public.leaving_snapshot(t.snapshot, $1, false), deleted_by = nullif(t.deleted_by, $1), restored_by = nullif(t.restored_by, $1) where position($1::text in t.snapshot::text) > 0'),
    -- (one that has gone out is only there so that it isn't sent twice; one that waits is written again from what's left)
    ('notices to send', 'notify_queue', $q$update public.notify_queue q set actor_name = 'Former member', actor_id = null, payload = case when q.sent_at is not null then '{}'::jsonb
         else (q.payload - 'push' - 'email' - 'line') || jsonb_strip_nulls(jsonb_build_object('line', public.leaving_say(q.payload ->> 'line', $2))) end where q.actor_id = $1$q$),
    ('crm notices', 'crm_notices', $q$update public.crm_notices n set title = coalesce(public.leaving_say(n.title, $2), case when n.kind in ('mention', 'reply', 'shared', 'assigned', 'email_request')
         then regexp_replace(n.title, '^.+?( (?:mentioned you|replied on|shared|assigned|gave you a task|handed|asked to read an email).*)$', 'Former member\1') else n.title end) where n.actor = $1$q$),
    ('webhooks', 'webhook_outbox', $q$update public.webhook_outbox o set payload = o.payload
         || case when o.payload #>> '{comment,user_id}' = $1::text then jsonb_build_object('comment', (o.payload -> 'comment') || '{"author_name": "Former member"}') else '{}' end
         || case when o.payload #>> '{kudos,from_user}' = $1::text then '{"from_name": "Former member"}'::jsonb else '{}' end
         || case when o.payload #>> '{kudos,to_user}' = $1::text then '{"to_name": "Former member"}'::jsonb else '{}' end
         || case when coalesce(o.payload #>> '{status_update,author_id}', o.payload #>> '{status_update,user_id}') = $1::text then '{"author_name": "Former member"}'::jsonb else '{}' end
         || case when o.payload #>> '{member,user_id}' = $1::text then jsonb_build_object('member', ((o.payload -> 'member') - 'email') || '{"name": "Former member"}') else '{}' end
       where o.workspace_id = any ($3) and position($1::text in o.payload::text) > 0$q$),
    ('webhooks of what goes', 'webhook_outbox', 'delete from public.webhook_outbox where workspace_id = any ($6)'),
    ('workflow runs', 'crm_workflow_runs', $q$update public.crm_workflow_runs r set trigger = jsonb_set(r.trigger, '{actor}', (r.trigger -> 'actor') || '{"name": "Former member", "email": ""}')
       where r.workspace_id = any ($3) and r.trigger #>> '{actor,id}' = $1::text$q$),
    ('meetings', 'meetings', $q$update public.meetings m set presenter_id = nullif(m.presenter_id, $1), started_by = nullif(m.started_by, $1), ended_by = nullif(m.ended_by, $1), agenda = (select jsonb_agg(case when x.v ->> 'personId' = $1::text then x.v || '{"title": "Former member"}'
           when jsonb_typeof(x.v -> 'risks') = 'array' then jsonb_set(x.v, '{risks}', coalesce((select jsonb_agg(case when r.v ->> 'memberId' = $1::text
               then r.v || jsonb_build_object('title', regexp_replace(r.v ->> 'title', '^.+( is (?:off this week|over capacity|near capacity))$', 'Former member\1')) else r.v end order by r.n)
             from jsonb_array_elements(x.v -> 'risks') with ordinality r(v, n)), '[]'::jsonb)) else x.v end order by x.n) from jsonb_array_elements(m.agenda) with ordinality x(v, n))
       where position($1::text in m.agenda::text) > 0$q$),
    ('slack', 'slack_link_requests', 'update public.slack_link_requests set slack_user_name = null, slack_email = null, used_by = nullif(used_by, $1) where used_by = $1 or lower(btrim(slack_email)) = $4'),
    ('email on tasks', 'task_emails', 'update public.task_emails set from_name = ''Former member'', from_address = case when kind = ''outbound'' then from_address end, sender_user_id = null where sender_user_id = $1'),
    ('email log', 'email_inbound_log', 'update public.email_inbound_log set from_address = null where lower(btrim(from_address)) = $4'),
    ('email in the inbox', 'task_emails', $q$update public.activity a set detail = 'Former member', meta = a.meta - 'from' where a.user_id = any ($5) and a.kind in ('email', 'email_held') and lower(btrim(a.meta ->> 'from')) = $4$q$),
    ('handovers', 'workspace_handovers', 'update public.workspace_handovers set email = ''former.member@account.invalid'', new_owner = nullif(new_owner, $1), provisioned_by = nullif(provisioned_by, $1) where done_at is not null and email = $4'),
    ('admin log', 'admin_audit', 'update public.admin_audit set actor_email = ''Former member'', actor_id = null where actor_id = $1'),
    ('access requests', 'access_requests', 'delete from public.access_requests where lower(btrim(email)) = $4')
  ) p(what, tbl, q) loop
    if to_regclass('public.' || part.tbl) is null then continue; end if;
    if clock_timestamp() > began + interval '6 seconds' then raise warning 'leaving: no time left for %', part.what; continue; end if;
    begin
      execute part.q using old.id, names, teams, email_, mates, going;
    exception when others then
      raise warning 'leaving: a name stayed in % (%)', part.what, sqlstate;
    end;
  end loop;

  -- where there's only the name: not in a workspace where somebody else has it or had it, and not for anybody who's in
  -- such a workspace
  foreach n in array names loop
    exit when clock_timestamp() > began + interval '6 seconds';
    begin
      shut := public.leaving_namesakes(old.id, n);
      ok := array(select u from unnest(mates) u
                   where not exists (select 1 from public.workspace_members m where m.user_id = u and m.status = 'active' and m.workspace_id = any (shut))
                     and not exists (select 1 from public.workspaces w where w.owner_id = u and w.id = any (shut)));
      update public.activity a set detail = 'Former member'
       where a.user_id = any (ok) and a.detail in (n, left(n, 200)) and a.kind in ('assigned', 'mention', 'comment', 'approval', 'doc_mention', 'kudos', 'update', 'meeting');
      update public.audit_events a set detail = a.detail || jsonb_build_object(case when a.detail ->> 'whose' = left(n, 200) then 'whose' else 'deleted_by' end, 'Former member')
       where a.workspace_id = any (teams) and not (a.workspace_id = any (shut)) and left(n, 200) in (a.detail ->> 'whose', a.detail ->> 'deleted_by');
      if to_regclass('public.crm_notices') is not null then
        execute 'update public.crm_notices c set title = replace(c.title, $2, '' handed Former member’s work over to you'')
                  where c.user_id = any ($1) and c.kind = ''assigned'' and right(c.title, length($2)) = $2' using ok, ' handed ' || n || '’s work over to you';
      end if;
    exception when others then
      raise warning 'leaving: a name stayed in the inbox (%)', sqlstate;
    end;
  end loop;

  -- the CRM's emails and meetings, by their addresses: not one that a teammate has too
  begin
    if to_regclass('public.crm_interactions') is not null then
      execute 'select array(select distinct i.workspace_id from public.crm_interactions i where i.user_id = $1 and not (i.workspace_id = any ($2)))' into more using old.id, going;
      desks := array(select unnest(desks) union select unnest(more));
    end if;
    if to_regclass('public.crm_interactions') is not null and cardinality(desks) > 0 then
      addrs := array(select x.a from (select email_ as a union select lower(btrim(b.address)) from public.crm_mailboxes b where b.user_id = old.id) x
        where coalesce(x.a, '') <> '' and not exists (select 1 from auth.users u where u.id <> old.id and lower(btrim(u.email)) = x.a)
          and not exists (select 1 from public.crm_mailboxes b where b.user_id <> old.id and lower(btrim(b.address)) = x.a));
      if cardinality(addrs) > 0 then
        insert into public.leaving_names (person, addresses, workspaces) values (old.id, addrs, desks) on conflict (person) do nothing;
        if clock_timestamp() < began + interval '3 seconds' then perform public.leaving_names_next(3000); end if;      -- (all of it, where there's little)
      end if;
    end if;
  exception when others then
    raise warning 'leaving: a name stayed in the CRM''s emails (%)', sqlstate;
  end;

  -- Two things that could stop a deletion before this, and needn't. A row that names them twice (who made it, who
  -- changed it last) is emptied by its foreign keys one column after the other, and at the second Postgres refuses when
  -- the row's workspace or project has just gone: so both at once, which comes to the same. And a comment in the CRM on
  -- something in a list was emptied of them, its list and its place there: at once too, in a workspace that goes.
  for part in select f.conrelid::regclass::text as tbl, string_agg(format('%1$I = nullif(%1$I, $1)', a.attname), ', ') as empties, string_agg(format('%I = $1', a.attname), ' or ') as theirs
                from pg_constraint f join pg_attribute a on a.attrelid = f.conrelid and a.attnum = f.conkey[1]
               where f.contype = 'f' and f.confdeltype = 'n' and f.confrelid = 'auth.users'::regclass and cardinality(f.conkey) = 1 and f.connamespace = 'public'::regnamespace
               group by f.conrelid having count(*) > 1 loop
    exit when clock_timestamp() > began + interval '6 seconds';
    begin
      execute format('update %s set %s where %s', part.tbl, part.empties, part.theirs) using old.id;
    exception when others then
      raise warning 'leaving: % is emptied on the way (%)', part.tbl, sqlstate;
    end;
  end loop;
  begin
    if to_regclass('public.crm_comments') is not null and cardinality(going) > 0 then
      update public.crm_comments c set created_by = null, entry_id = null, list_id = null where c.created_by = old.id and c.workspace_id = any (going);
    end if;
  exception when others then
    raise warning 'leaving: comments in the CRM are emptied on the way (%)', sqlstate;
  end;

  for i in 1 .. cardinality(before) loop perform set_config(before[i], coalesce(nullif(was[i], ''), case when i = 1 then '0' else '' end), true); end loop;
  return old;
end; $$;

-- At the very end, when everything that goes with them has gone (a workspace's tasks go later than the workspace, so
-- this waits for the commit): a file that something still points at isn't to go.
create or replace function public.after_user_delete_0067() returns trigger
language plpgsql security definer set search_path = public as $$
declare b text;
begin
  begin
    for b in select distinct c.bucket from public.storage_cleanup c where c.reason = 'account' and c.queued_at = now() loop
      delete from public.storage_cleanup c using unnest(public.storage_in_use(b, array(select x.path from public.storage_cleanup x where x.bucket = b and x.reason = 'account' and x.queued_at = now()))) u(path)
       where c.bucket = b and c.path = u.path and c.reason = 'account' and c.queued_at = now();
    end loop;
    -- (and what was found by its workspace, when the workspace is still there after all)
    delete from public.storage_cleanup c where c.reason = 'account' and c.queued_at = now() and c.bucket in ('crm-files', 'campaign-images')
       and exists (select 1 from public.workspaces w where w.id::text = split_part(c.path, '/', 1));
  exception when others then
    raise warning 'leaving: files weren''t looked at again, so they stay (%)', sqlstate;
    delete from public.storage_cleanup c where c.reason = 'account' and c.queued_at = now();
  end;
  return null;
exception when others then return null;      -- (each is looked at again before it goes)
end; $$;

drop trigger if exists trg_before_user_0067 on auth.users;
create trigger trg_before_user_0067 before delete on auth.users for each row execute function public.before_user_delete_0067();
drop trigger if exists trg_after_user_0067 on auth.users;
create constraint trigger trg_after_user_0067 after delete on auth.users deferrable initially deferred for each row execute function public.after_user_delete_0067();

-- What the deletion itself writes into each team's history (0047's member.removed) says no name either.
create or replace function public.leaving_unnamed() returns trigger language plpgsql set search_path = public as $$
begin
  new.target_title := 'Former member'; new.detail := new.detail - 'email';
  return new;
end; $$;
drop trigger if exists trg_audit_leaving on public.audit_events;
create trigger trg_audit_leaving before insert on public.audit_events for each row
  when (new.action = 'member.removed' and new.detail ->> 'account_deleted' = 'true') execute function public.leaving_unnamed();

-- ---------- 6. what's left for afterwards ----------
-- SERVICE ROLE ONLY. The next stored files to remove, each looked at again just now: least tried first, then oldest.
-- Not again within the hour, and after ten tries not at all: storage_cleanup_done says how many those are. The ones
-- of Email in Kanbo have a tidy-up of their own (0060).
create or replace function public.storage_cleanup_next(p_limit int default 200) returns table (bucket text, path text)
language plpgsql security definer set search_path = public as $$
declare b text; got jsonb; mine text[]; used text[];
begin
  with due as (
    select c.bucket as b, c.path as p from public.storage_cleanup c
     where c.bucket in ('task-files', 'crm-files', 'crm-mail', 'campaign-images') and c.reason <> 'email' and c.attempts < 10
       and (c.tried_at is null or c.tried_at < now() - interval '1 hour')
     order by c.attempts, c.queued_at, c.path limit least(greatest(coalesce(p_limit, 200), 0), 1000) for update of c skip locked
  ), took as (
    update public.storage_cleanup c set attempts = c.attempts + 1, tried_at = now() from due where c.bucket = due.b and c.path = due.p returning c.bucket as b, c.path as p
  ) select coalesce(jsonb_object_agg(q.b, q.ps), '{}'::jsonb) into got from (select took.b, jsonb_agg(took.p) as ps from took group by took.b) q;
  for b in select jsonb_object_keys(got) loop
    mine := array(select jsonb_array_elements_text(got -> b));
    used := public.storage_in_use(b, mine);
    delete from public.storage_cleanup c where c.bucket = b and c.path = any (used);      -- (whatever has it queues it again when it goes)
    return query select b, x from unnest(mine) x where not (x = any (used));
  end loop;
end; $$;
-- SERVICE ROLE ONLY. These are gone (or, with p_error, they aren't). The answer: how many have been given up on, in all.
create or replace function public.storage_cleanup_done(p_bucket text, p_paths text[], p_error text default null) returns integer
language plpgsql security definer set search_path = public as $$
begin
  if p_error is null then delete from public.storage_cleanup c where c.bucket = p_bucket and c.path = any (p_paths);
  else update public.storage_cleanup c set last_error = left(p_error, 200) where c.bucket = p_bucket and c.path = any (p_paths); end if;
  return (select count(*) from public.storage_cleanup c where c.attempts >= 10 and c.reason <> 'email');
end; $$;

-- SERVICE ROLE ONLY. The next part of the CRM's emails and meetings. True: there's more. One with a protected address
-- keeps the address, which is how it's known to be protected (0062); nobody but its owner reads more than that.
-- An address is left alone where the team has it in its CRM (there it's their contact), and everywhere once somebody
-- else has it: this may run days after the deletion, and never looks at what came after it.
create or replace function public.leaving_names_next(p_limit int default 3000) returns boolean
language plpgsql security definer set search_path = public as $$
declare l public.leaving_names; last_ uuid; n integer; free jsonb;
begin
  if to_regclass('public.crm_interactions') is null then delete from public.leaving_names; return false; end if;
  select * into l from public.leaving_names x order by x.asked_at, x.person limit 1 for update skip locked;
  if l.person is null then return false; end if;
  select jsonb_object_agg(q.w, q.a) into free from (
    select w::text as w, jsonb_agg(a) as a from unnest(l.workspaces) w, unnest(l.addresses) a
     where not exists (select 1 from auth.users u where u.id <> l.person and lower(btrim(u.email)) = a)
       and not exists (select 1 from public.crm_mailboxes b where b.user_id <> l.person and lower(btrim(b.address)) = a)
       and not exists (select 1 from public.crm_unique k where k.workspace_id = w and k.value = a) group by w) q;
  if free is null then
    delete from public.leaving_names x where x.person = l.person;
    return exists (select 1 from public.leaving_names);
  end if;
  select count(*), (array_agg(q.id order by q.id desc))[1] into n, last_
    from (select i.id from public.crm_interactions i where l.after is null or i.id > l.after order by i.id limit greatest(coalesce(p_limit, 3000), 1)) q;
  update public.crm_interactions i set user_id = nullif(i.user_id, l.person), participants = (select jsonb_agg(case when free -> i.workspace_id::text ? lower(btrim(p.x ->> 'email'))
           then p.x || case when i.protected then '{"name": "Former member"}'::jsonb else '{"name": "Former member", "email": ""}'::jsonb end else p.x end order by p.n)
         from jsonb_array_elements(i.participants) with ordinality p(x, n))
   where (l.after is null or i.id > l.after) and i.id <= last_ and i.created_at <= l.asked_at and free ? i.workspace_id::text
     and exists (select 1 from jsonb_array_elements(i.participants) p where free -> i.workspace_id::text ? lower(btrim(p ->> 'email')));
  if n < greatest(coalesce(p_limit, 3000), 1) then delete from public.leaving_names x where x.person = l.person;
  else update public.leaving_names x set after = last_ where x.person = l.person; end if;
  return exists (select 1 from public.leaving_names);
end; $$;

-- SERVICE ROLE ONLY. A report goes a year after it was dealt with, by the team or by Kanbo, and with it the line about it
-- in the inboxes of whoever looks after such things.
create or replace function public.leaving_reports() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer := 0;
begin
  if to_regclass('public.content_reports') is null then return 0; end if;
  execute $q$with gone as (delete from public.content_reports r where greatest(r.team_done_at, r.kanbo_done_at) < now() - interval '1 year' returning r.id),
    lines as (delete from public.activity a using gone g where a.kind = 'report' and a.meta ->> 'report_id' = g.id::text)
    select count(*) from gone$q$ into n;
  return n;
end; $$;

-- ---------- 7. a comment keeps its writer's name ----------
-- 0041's put the name of whoever touched a comment on it, so somebody's thumbs-up put theirs on a colleague's words. 0058
-- has it right, and isn't in everywhere yet: this is 0058's, word for word, where it's missing.
do $c$ begin
  if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'comment_author_from_profile' and p.prosrc like '%old.user_id is distinct from auth.uid()%') then
    execute $fn$
create or replace function public.comment_author_from_profile() returns trigger
language plpgsql security definer set search_path = public as $b$
declare n text;
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'UPDATE' then
    new.task_id := old.task_id;
    if not (new.user_id is null and not exists (select 1 from auth.users u where u.id = old.user_id)) then
      new.user_id := old.user_id;
    end if;
    if old.user_id is distinct from auth.uid() then
      new.author_name := old.author_name;
      return new;
    end if;
  end if;
  select nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '')
    into n from public.profiles p where p.id = auth.uid();
  new.author_name := coalesce(n, (select email from auth.users where id = auth.uid()), 'Someone');
  return new;
end; $b$ $fn$;
  end if;
end $c$;
-- the ones that carry a teammate's name get their writer's back
update public.comments c set author_name = public.kanbo_person_name(c.user_id) from public.tasks t
 where t.id = c.task_id and t.workspace_id is not null and c.user_id is not null and public.kanbo_person_name(c.user_id) <> c.author_name
   and exists (select 1 from public.workspace_members m where m.workspace_id = t.workspace_id and m.user_id <> c.user_id and public.kanbo_person_name(m.user_id) = c.author_name);

-- ---------- 8. who may call what ----------
do $grants$ declare f text; begin
  foreach f in array array['public.leaving_names_of(uuid)', 'public.leaving_namesakes(uuid,text)', 'public.leaving_say(text,text[])', 'public.leaving_snapshot(jsonb,uuid,boolean,uuid[])', 'public.leaving_going(uuid)',
    'public.leaving_content(uuid)', 'public.storage_in_use(text,text[])', 'public.before_user_delete_0067()', 'public.after_user_delete_0067()', 'public.leaving_unnamed()',
    'public.leaving_content_ok(uuid)', 'public.storage_cleanup_next(int)', 'public.storage_cleanup_done(text,text[],text)', 'public.leaving_names_next(int)', 'public.leaving_reports()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  begin
    foreach f in array array['public.leaving_content_ok(uuid)', 'public.storage_cleanup_next(int)', 'public.storage_cleanup_done(text,text[],text)', 'public.leaving_names_next(int)', 'public.leaving_reports()'] loop
      execute format('grant execute on function %s to service_role', f);
    end loop;
    grant select, insert, update, delete on public.account_leaving, public.leaving_names to service_role;
  exception when undefined_object then null; end;
end $grants$;

insert into public.schema_migrations (version) values ('0067') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0067') as recorded,
--   (select count(*) = 2 from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgname in ('trg_before_user_0067', 'trg_after_user_0067'))
--     and exists (select 1 from pg_trigger t where t.tgrelid = 'public.audit_events'::regclass and t.tgname = 'trg_audit_leaving') as at_the_deletion,
--   (select min(t.tgname::text collate "C") = 'trg_before_user_0067' from pg_trigger t
--     where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal and t.tgtype & 11 = 11) as before_the_others,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('account_leaving', 'leaving_names'))
--     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('account_leaving', 'leaving_names'))
--     and not has_table_privilege('authenticated', 'public.account_leaving', 'select,insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.leaving_names', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.account_leaving', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.leaving_names', 'select,insert,update,delete') as closed,
--   (select count(*) = 15 and bool_and(not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
--      from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'leaving\_%' or p.proname like 'storage\_cleanup\_%' or p.proname in ('storage_in_use', 'before_user_delete_0067', 'after_user_delete_0067'))) as server_only,
--   (select p.prosrc like '%old.user_id is distinct from auth.uid()%' from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'comment_author_from_profile') as comments_keep_their_writer,
--   (select count(*) = 0 from public.storage_cleanup_next(0)) as files_queue;
-- <<<<<<<<<< end of 0067_leaving.sql <<<<<<<<<<

-- >>>>>>>>>> 0068_new_people.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0068 · New people
--
-- Until now a new account waited until Kanbo's admin approved it (0026). Now there's a switch for that in /admin, "New
-- people": "I approve each one", as it has always been, or "Start straight away". Running this changes nothing for
-- anybody who's approved (what it does change is under 6): the switch is off until the admin turns it.
--
--   1. Switched on, whoever makes an account by themselves works at once, as soon as their address is confirmed.
--      Whoever waited already comes in the next time they open Kanbo. Somebody suspended, or refused before, still
--      waits: also with a new account on the same address, and also when their company's domain or an old request is
--      approved (that part holds with the switch off too). Switched off again, those who are in stay in.
--   2. They're marked as "came by themselves" (door_people) until the admin approves them, or somebody's team that
--      the admin knows invites them. An invitation is as good as an approval (0042), so one from a person with the mark
--      passes the mark on, or anybody could approve their own second account. It lets nobody in once whoever made it is
--      suspended or gone, or the switch is off. It puts nobody in a team who had an account before it was made, or whom
--      the admin has approved: they're asked first (the link in the email). Nor is anybody made the owner of a team
--      that way before they're approved.
--   3. Until then what costs money or reaches strangers is closed or small, decided here: the AI, Google and Outlook,
--      connecting other apps, sending email, public forms, campaigns, a few invitations a day, a few emails and notices
--      on the phone, and how much they can write and keep. Each refusal is a sentence for the person, with the code KB068.
--   4. A brake: after so many new accounts in a day (100 at first) the waiting room is back until tomorrow. One mailbox
--      counts once and gets one account, and one company's domain can't use up more than a quarter.
--   5. door_open(): the one thing anybody may ask without signing in. It answers yes or no.
--   6. With the switch off too: an account that waits, or is suspended, keeps at most 200 MB of files and writes nothing
--      but its own profile, its request and its yes to the Terms; and nobody's name is longer than 120 characters.
--
-- It needs 0064 to 0067 (Step 30) and gets on with every other update in any order: what isn't there is left out, and is
-- caught up with when the admin opens the page (door_attach). It replaces no function of an earlier file, so running one
-- of them again takes nothing of this away; the lists in /admin only get their long names cut (section 7). Running it
-- twice changes nothing.
-- Undo: supabase/rollback/0068_new_people_undo.sql
-- ============================================================

-- the triggers lock auth.users and a few busy tables for a moment: rather give up than hold everybody up
set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null or (select count(*) from public.schema_migrations where version in ('0064', '0065', '0066', '0067')) < 4 then
    raise exception 'Do Step 30 first. Nothing has changed.';
  end if;
end $pre$;

-- ---------- 1. what's written down ----------
create table if not exists public.door (
  id          boolean primary key default true check (id),
  open        boolean not null default false,                                      -- "Start straight away"
  daily_limit integer not null default 100 check (daily_limit between 1 and 10000),
  changed_at  timestamptz
);
insert into public.door default values on conflict (id) do nothing;

-- who came by themselves ("self"), or on the invitation of somebody who did ("invited", via them)
create table if not exists public.door_people (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  address     text not null,                                                       -- their mailbox, as door_key
  how         text not null check (how in ('self', 'invited')),
  via         uuid,
  came_at     timestamptz not null default now(),
  approved_at timestamptz                                                          -- null: nobody has approved them yet
);
create index if not exists door_people_via_idx on public.door_people (via) where approved_at is null;
create index if not exists door_people_address_idx on public.door_people (address) where approved_at is null;

-- who came on a day, one line for a mailbox (door_key), however many accounts it makes or deletes. Not tied to the
-- account, so that deleting one doesn't make room for another. house: their company's domain, as a hash too
create table if not exists public.door_came (day date not null, address text not null, house text, primary key (day, address));

-- the invitations that somebody with the mark made: how many in a day, and that they don't count as an approval
create table if not exists public.door_invited (
  member_id uuid primary key,                                                      -- (the row may go; this stays)
  user_id   uuid not null,
  who       text not null,                                                         -- their mailbox: a new account isn't a new day
  at        timestamptz not null default now(),
  ok        boolean not null default false                                         -- they've been approved since
);
create index if not exists door_invited_who_idx on public.door_invited (who, at);
-- the emails that went out with them: to whom, and who asked. Never an address, only what it comes to (door_key)
create table if not exists public.door_mails (address text not null, who text not null, at timestamptz not null default now());
create index if not exists door_mails_address_idx on public.door_mails (address, at);
-- the emails about tasks, comments and the like that somebody with the mark made Kanbo send, and the notices on phones
create table if not exists public.door_notices (who text not null, to_user uuid not null, channel text not null, what text not null, at timestamptz not null default now(), primary key (who, to_user, channel, what));
-- how much somebody with the mark wrote on a day: rows, and characters in them
create table if not exists public.door_written (who text not null, day date not null, n integer not null, bytes bigint not null, primary key (who, day));

-- the addresses of accounts that were suspended, turned down or had their access taken away, as door_key: it outlives the account
create table if not exists public.door_refused (address text primary key, at timestamptz not null default now());

do $rls$ declare t text; begin
  foreach t in array array['door', 'door_people', 'door_came', 'door_invited', 'door_mails', 'door_notices', 'door_written', 'door_refused'] loop
    execute format('alter table public.%I enable row level security', t);          -- no policies: only the server
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $rls$;

-- ---------- 2. small questions ----------
-- An address as the post office sees it: a second account at ada+2@ or, at Gmail, a.da@ is the same person.
create or replace function public.door_address(p text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when d in ('gmail.com', 'googlemail.com') then replace(l, '.', '') || '@gmail.com' else l || '@' || d end
    from (select split_part(split_part(lower(btrim(p)), '@', 1), '+', 1) as l, split_part(lower(btrim(p)), '@', 2) as d) x;
$$;
create or replace function public.door_key(p text) returns text
language sql immutable set search_path = pg_catalog, public as $$ select encode(sha256(convert_to(public.door_address(p), 'UTF8')), 'hex'); $$;

-- The company whose domain an address is at (anything.firm.example and firm.example are one), as a hash. Null at the
-- public ones, where everybody is. Both lists are spelt out: with a pattern, a domain of somebody's own would pass for one.
create or replace function public.door_house(p text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when h = '' or h = any (string_to_array('gmail.com googlemail.com icloud.com me.com mac.com appleid.com outlook.com hotmail.com live.com msn.com '
      || 'yahoo.com ymail.com rocketmail.com aol.com mail.com proton.me protonmail.com protonmail.ch pm.me fastmail.com fastmail.fm hey.com zoho.com zohomail.com gmx.com gmx.net gmx.de gmx.at gmx.ch '
      || 'hotmail.co.uk live.co.uk yahoo.co.uk outlook.fr hotmail.fr live.fr yahoo.fr outlook.de hotmail.de live.de yahoo.de outlook.it hotmail.it live.it yahoo.it outlook.es hotmail.es yahoo.es '
      || 'outlook.ie yahoo.ie live.ie live.nl hotmail.nl hotmail.be outlook.be live.be yahoo.ca hotmail.ca live.ca outlook.pt live.com.pt outlook.dk hotmail.dk live.dk hotmail.se live.se yahoo.se hotmail.no live.no yahoo.no yahoo.gr yahoo.pl yahoo.ro '
      || 'outlook.com.au hotmail.com.au live.com.au yahoo.com.au yahoo.co.nz outlook.com.br hotmail.com.br yahoo.com.br yahoo.com.mx yahoo.com.ar hotmail.com.ar yahoo.co.in yahoo.in outlook.in yahoo.co.jp yahoo.com.sg yahoo.com.hk yahoo.com.tw yahoo.com.ph yahoo.com.my yahoo.co.id yahoo.com.vn yahoo.co.za hotmail.co.za outlook.com.tr hotmail.com.tr yahoo.com.tr '
      || 'btinternet.com sky.com talktalk.net virginmedia.com ntlworld.com blueyonder.co.uk tiscali.co.uk aol.co.uk comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net '
      || 'web.de t-online.de freenet.de orange.fr wanadoo.fr free.fr laposte.net sfr.fr libero.it virgilio.it alice.it tiscali.it yandex.com yandex.ru mail.ru qq.com 163.com 126.com naver.com', ' ')) then null
         else encode(sha256(convert_to('house ' || h, 'UTF8')), 'hex') end
    from (select array_to_string(l[greatest(1, n - case when array_to_string(l[n - 1:n], '.') = any (string_to_array(
                   'co.uk org.uk me.uk ltd.uk plc.uk net.uk ac.uk gov.uk sch.uk nhs.uk com.au net.au org.au edu.au gov.au id.au co.nz org.nz net.nz ac.nz govt.nz co.za org.za ac.za co.in net.in org.in ac.in '
                || 'com.br net.br org.br com.mx org.mx com.ar com.co com.pe com.ec com.uy com.ve com.tr org.tr com.sg edu.sg com.hk org.hk com.my com.cn net.cn org.cn com.tw org.tw co.jp ne.jp or.jp ac.jp co.kr or.kr co.il org.il '
                || 'co.id co.th com.ph com.vn com.pk com.bd com.np com.lk com.sa com.eg com.ng com.gh co.ke co.tz co.ug com.kw com.qa com.pl net.pl org.pl com.pt com.es com.gr com.cy com.mt com.ua co.at or.at com.ru', ' ')) then 2 else 1 end):n], '.') as h
            from (select l, cardinality(l) as n from (select string_to_array(split_part(lower(btrim(p)), '@', 2), '.') as l) a) b) c;
$$;

-- the day as the admin knows it
create or replace function public.door_today() returns date
language sql stable set search_path = pg_catalog as $$ select (now() at time zone 'Europe/London')::date; $$;

create or replace function public.door_newcomer(p_user uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.door_people where user_id = p_user and approved_at is null);
$$;

-- Somebody Kanbo knows: approved, not suspended, and without the mark.
create or replace function public.door_known(p_user uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = p_user and p.approved and not p.suspended
                    and not exists (select 1 from public.door_people n where n.user_id = p.id and n.approved_at is null));
$$;

create or replace function public.door_full() returns boolean
language sql security definer stable set search_path = public as $$
  select (select count(*) from public.door_came where day = public.door_today()) >= (select daily_limit from public.door);
$$;

-- Said no to before: suspended, taken out or turned down (now, or an account of this address that's gone). Asking again
-- doesn't undo that.
create or replace function public.door_was_refused(p_address text) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.door_refused where address = public.door_key(p_address));
$$;

-- Does this invitation count as an approval? Its workspace's owner is in good standing and hasn't got the mark, and
-- nor had whoever made it (they may have handed the workspace to somebody else since).
create or replace function public.door_invite_stands(p_member uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
                   left join public.profiles o on o.id = w.owner_id
                  where m.id = p_member and coalesce(o.approved, true) and not coalesce(o.suspended, false)
                    and not public.door_newcomer(w.owner_id)
                    and not exists (select 1 from public.door_invited i where i.member_id = m.id and not i.ok));
$$;

-- SERVICE ROLE ONLY. What invite-member asks before it writes an approval down, as it always has: only whether this comes
-- from somebody with the mark. (A team whose owner is suspended goes on inviting people, as it did before 0068.)
create or replace function public.door_invite_known(p_member uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select not exists (select 1 from public.workspace_members m join public.workspaces w on w.id = m.workspace_id where m.id = p_member and public.door_newcomer(w.owner_id))
     and not exists (select 1 from public.door_invited i where i.member_id = p_member and not i.ok);
$$;

-- Is there an invitation for them that counts as an approval (made after p_after)?
create or replace function public.door_vouched(p_user uuid, p_address text, p_after timestamptz default '-infinity') returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
                  where w.owner_id <> p_user and m.created_at > p_after and public.door_invite_stands(m.id)
                    and ((m.user_id = p_user and m.status = 'active') or (m.user_id is null and m.status = 'invited' and lower(btrim(m.email)) = lower(btrim(p_address)))));
$$;

-- Somebody with the mark can bring people in while the switch is on and their own account is there, in and not suspended.
create or replace function public.door_host_ok(p_user uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce((select d.open from public.door d), false) and exists (select 1 from public.profiles p where p.id = p_user and p.approved and not p.suspended);
$$;

-- Whose invitation brings them in, when that's somebody with the mark and there's nothing better (null otherwise). Of
-- several, one whose maker is in good standing (door_host_ok).
create or replace function public.door_host(p_user uuid, p_address text) returns uuid
language sql security definer stable set search_path = public as $$
  select x.host from (
    select coalesce(i.user_id, w.owner_id) as host from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
        left join public.door_invited i on i.member_id = m.id and not i.ok
     where w.owner_id <> p_user and (i.user_id is not null or public.door_newcomer(w.owner_id))
       and ((m.user_id = p_user and m.status = 'active') or (m.user_id is null and m.status = 'invited' and lower(btrim(m.email)) = lower(btrim(p_address))))
       and not exists (select 1 from public.access_requests r where r.status = 'approved' and lower(btrim(r.email)) = lower(btrim(p_address)))
       and not exists (select 1 from public.approved_domains d where lower(d.domain) = split_part(lower(btrim(p_address)), '@', 2))
       and not public.door_vouched(p_user, p_address)) x
   order by public.door_host_ok(x.host) desc limit 1;
$$;
-- What a closed thing says. Everything here is read by the person who pressed the button.
create or replace function public.door_say(p_what text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case p_what
    when 'ai' then 'Kanbo’s AI opens once we’ve approved your account.'
    when 'mailbox' then 'Connecting Google or Outlook opens once we’ve approved your account.'
    when 'apps' then 'Connecting other apps opens once we’ve approved your account.'
    when 'send' then 'Sending email from Kanbo opens once we’ve approved your account.'
    when 'form' then 'Public links to forms open once we’ve approved your account.'
    when 'invite_later' then 'You can invite people once we’ve approved your account.'
    when 'invite_day' then 'A new account can invite 5 people a day. Carry on tomorrow, or have your account approved first.'
    when 'mail_day' then 'A new account can send 10 invitation emails a day. Carry on tomorrow. If they haven’t got a Kanbo account yet, you can also copy the link from the team page and send it yourself.'
    when 'mail_address' then 'We’ve sent that address two invitations this month, which is as many as a new account may. If they haven’t got a Kanbo account yet, copy the link from the team page and send it yourself. If they have, ask for your own account to be approved in Settings, under Account: then you can send it again.'
    when 'write_day' then 'That’s as much as a new account can add in a day. Carry on tomorrow, or have your account approved first.'
    when 'write_big' then 'That’s more than a new account can save in one place. Make it shorter or split it up, or have your account approved first.'
    when 'mail_all' then 'Kanbo has sent as many invitations for new accounts as it may today. Try again tomorrow. If they haven’t got a Kanbo account yet, you can also copy the link from the team page and send it yourself.'
    when 'owner' then 'They can be made the owner once we’ve approved their account. They can ask for that in Settings, under Account.'
  end || case when p_what in ('mail_day', 'mail_address', 'mail_all', 'owner') then '' else ' You can ask for that in Settings, under Account.' end;
$$;

-- ---------- 3. coming in ----------
-- One more today? With p_sure they're counted whatever the limits say (somebody invited). A mailbox counts once a day.
create or replace function public.door_count(p_address text, p_sure boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare k text := public.door_key(p_address); h text := public.door_house(p_address); d date := public.door_today(); most integer := (select daily_limit from public.door);
begin
  perform pg_advisory_xact_lock(hashtext('kanbo-door-count'));
  if exists (select 1 from public.door_came where day = d and address = k) then return true; end if;
  if not p_sure and (public.door_full() or (select count(*) from public.door_came where day = d and house = h) >= ceil(most / 4.0)) then return false; end if;
  delete from public.door_came where day < d - 7; delete from public.door_written where day < d - 7;
  insert into public.door_came (day, address, house) values (d, k, h);
  return true;
end; $$;

-- Has this mailbox another account that nobody has approved yet? Then this one waits for the admin.
create or replace function public.door_twin(p_user uuid, p_address text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('kanbo-door-count'));     -- (two at the same moment)
  return exists (select 1 from public.door_people where address = public.door_key(p_address) and approved_at is null and user_id <> p_user);
end; $$;

-- Lets this account in if the switch is on and nothing is against it. True when they're in.
create or replace function public.door_let_in(p_user uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare e text; p record;
begin
  select u.email into e from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  if coalesce(btrim(e), '') = '' then return false; end if;
  -- (two tabs at once: the second waits here, and finds them in)
  perform 1 from auth.users where id = p_user for no key update;
  select approved, suspended into p from public.profiles where id = p_user for no key update;
  if p.suspended then return false; end if;
  if p.approved then return true; end if;
  if not (select d.open from public.door d) or public.access_revoked(p_user) or public.door_was_refused(e) then return false; end if;
  if public.door_twin(p_user, e) or not public.door_count(e, false) then return false; end if;
  insert into public.door_people (user_id, address, how) values (p_user, public.door_key(e), 'self')
  on conflict (user_id) do update set address = excluded.address, approved_at = null, came_at = now();
  perform set_config('kanbo.trusted', 'on', true);
  insert into public.profiles (id, email, approved) values (p_user, e, true) on conflict (id) do update set approved = true;
  perform set_config('kanbo.trusted', 'off', true);
  return true;
end; $$;

-- As the address is confirmed: at once with Google, Apple or a password while "Confirm email" is off, otherwise when
-- they press the link. Never stops a sign-up: whoever it fails for waits, as before.
create or replace function public.door_on_confirm() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email_confirmed_at is null or (tg_op = 'UPDATE' and old.email_confirmed_at is not null) then return null; end if;
  begin
    perform public.door_let_in(new.id);
  exception when others then
    raise warning 'door_on_confirm skipped: %', sqlerrm;
  end;
  return null;
end; $$;
-- (its name sorts after 0042's on_auth_user_invite_approval: an invitation comes first)
drop trigger if exists on_auth_user_new_people on auth.users;
create trigger on_auth_user_new_people after insert or update of email_confirmed_at on auth.users
  for each row execute function public.door_on_confirm();

-- The waiting page asks this: whoever waited before the switch was turned, or since yesterday's brake, comes in by it.
create or replace function public.door_knock() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  return auth.uid() is not null and public.door_let_in(auth.uid());
end; $$;

-- ---------- 4. the mark comes and goes ----------
-- Approved: the mark goes, from them and from whoever they had invited.
create or replace function public.door_approve(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.door_people set approved_at = now() where (user_id = p_user or via = p_user) and approved_at is null;
  update public.door_invited set ok = true where user_id = p_user and not ok;
end; $$;

-- Whatever lets an account in (an approved domain, an old request that was approved, an invitation): not somebody who was
-- suspended or had their access taken away, though the account is a new one. Only the admin's Approve lifts that, or an
-- invitation made since by a team the admin knows. And an invitation from somebody with the mark brings in nobody while
-- the switch is off or its maker is suspended, gone or waiting; nor somebody who was refused, nor a second account of a
-- mailbox that has one waiting to be approved.
-- (Its name sorts after trg_profile_auto_approve, 0026, which is where the domain and the request are looked at.)
create or replace function public.door_before_approved() returns trigger
language plpgsql security definer set search_path = public as $$
declare e text; host uuid;
begin
  if not new.approved or (tg_op = 'UPDATE' and old.approved) or public.is_admin() then return new; end if;
  -- (the admin by hand in the SQL editor, or a function that has asked who may: approve-access, invite-member)
  if tg_op = 'UPDATE' and auth.uid() is null and coalesce(current_setting('kanbo.trusted', true), '') <> 'on' then return new; end if;
  select lower(btrim(u.email)) into e from auth.users u where u.id = new.id;
  if coalesce(e, '') = '' then return new; end if;
  if exists (select 1 from public.door_refused r where r.address = public.door_key(e) and not public.door_vouched(new.id, e, r.at)) then
    new.approved := false;
  elsif not public.door_newcomer(new.id) then
    host := public.door_host(new.id, e);
    if host is not null and (not public.door_host_ok(host) or public.door_was_refused(e) or public.door_twin(new.id, e)) then new.approved := false; end if;
  end if;
  return new;
end; $$;
drop trigger if exists trg_profile_door on public.profiles;
create trigger trg_profile_door before insert or update of approved on public.profiles
  for each row execute function public.door_before_approved();

-- Somebody was let in by another way than the one above. By the admin: approved. By an invitation from somebody with the
-- mark, and nothing better: marked too. As "invited" when they needed it: its email made their account (Supabase writes
-- that down, invited_at), or the day had no more room. Whoever made the account themselves and would have come in without
-- it counts as anybody who comes by themselves, and may invite as they may.
create or replace function public.door_on_approved() returns trigger
language plpgsql security definer set search_path = public as $$
declare e text; host uuid; alone boolean;
begin
  select lower(btrim(u.email)), (to_jsonb(u) ->> 'invited_at') is null into e, alone from auth.users u where u.id = new.id;
  if not new.approved then
    if tg_op = 'UPDATE' and old.approved and e <> '' and public.is_admin() then
      insert into public.door_refused (address) values (public.door_key(e)) on conflict (address) do update set at = now();
    end if;
    return null;
  end if;
  if public.is_admin() then                                        -- (also when they were in already: that's "Approve")
    delete from public.door_refused where address = public.door_key(e);
    perform public.door_approve(new.id);
    return null;
  end if;
  if tg_op = 'UPDATE' and old.approved then return null; end if;
  delete from public.door_refused where address = public.door_key(e);      -- (a team the admin knows has vouched for them since)
  if public.door_newcomer(new.id) then return null; end if;
  host := public.door_host(new.id, e);
  if host is not null then
    alone := alone and public.door_count(e, false);
    insert into public.door_people (user_id, address, how, via) values (new.id, public.door_key(e), case when alone then 'self' else 'invited' end, case when not alone then host end)
    on conflict (user_id) do update set address = excluded.address, how = excluded.how, via = excluded.via, approved_at = null, came_at = now();
    perform public.door_count(e, true);
  end if;
  return null;
end; $$;
drop trigger if exists trg_door_approved on public.profiles;
create trigger trg_door_approved after insert or update of approved on public.profiles
  for each row execute function public.door_on_approved();

create or replace function public.door_on_suspended() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text := (select public.door_key(u.email) from auth.users u where u.id = new.id and u.email <> '');
begin
  if k is null or new.suspended is not distinct from old.suspended then return null; end if;
  if new.suspended then insert into public.door_refused (address) values (k) on conflict (address) do update set at = now();
  else delete from public.door_refused where address = k; end if;
  return null;
end; $$;
drop trigger if exists trg_door_suspended on public.profiles;
create trigger trg_door_suspended after update of suspended on public.profiles
  for each row execute function public.door_on_suspended();

-- A request for access that gets approved (the admin's list, or an invitation by somebody they know) and a domain that
-- does: whoever is in already loses the mark. A request approved now (one from before doesn't count) also lifts a refusal,
-- unless that account is there and suspended still. One that's declined turns somebody down only when there's a confirmed
-- account with exactly that address, not approved yet: anybody can file a request with somebody else's address in it.
create or replace function public.door_on_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' then
    if tg_op = 'INSERT' or old.status is distinct from 'approved' then
      delete from public.door_refused where address = public.door_key(new.email)
         and not exists (select 1 from auth.users u join public.profiles p on p.id = u.id where p.suspended and lower(btrim(u.email)) = lower(btrim(new.email)));
    end if;
    perform public.door_approve(u.id) from auth.users u join public.door_people d on d.user_id = u.id and d.approved_at is null
      where lower(btrim(u.email)) = lower(btrim(new.email)) and u.email_confirmed_at is not null;
  elsif new.status = 'declined' and (tg_op = 'INSERT' or old.status is distinct from 'declined') then
    insert into public.door_refused (address) select distinct public.door_key(u.email) from auth.users u
      where lower(btrim(u.email)) = lower(btrim(new.email)) and u.email_confirmed_at is not null and not public.door_known(u.id)
    on conflict (address) do update set at = now();
  end if;
  return null;
end; $$;
drop trigger if exists trg_door_request on public.access_requests;
create trigger trg_door_request after insert or update of status on public.access_requests
  for each row execute function public.door_on_request();

create or replace function public.door_on_domain() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.door_approve(u.id) from auth.users u join public.door_people d on d.user_id = u.id and d.approved_at is null
    where split_part(lower(btrim(u.email)), '@', 2) = lower(new.domain) and u.email_confirmed_at is not null;
  return null;
end; $$;
drop trigger if exists trg_door_domain on public.approved_domains;
create trigger trg_door_domain after insert on public.approved_domains for each row execute function public.door_on_domain();

-- Joining a team on an invitation that counts as an approval is one, and lifts a refusal. Not with one that was there
-- before whoever it's for was refused.
-- (Its name sorts before 0057's trg_member_handover, which may make them the workspace's owner.)
create or replace function public.door_on_joined() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'invited' and new.status = 'active' and new.user_id is not null and public.door_newcomer(new.user_id) and public.door_invite_stands(new.id)
     and not exists (select 1 from public.door_refused r where r.address = public.door_key(new.email) and r.at >= new.created_at) then
    delete from public.door_refused where address = public.door_key(new.email);
    perform public.door_approve(new.user_id);
  end if;
  return null;
end; $$;
drop trigger if exists trg_door_joined on public.workspace_members;
create trigger trg_door_joined after update of status on public.workspace_members
  for each row execute function public.door_on_joined();

-- Nobody is put in a newcomer's team without being asked who had an account before the invitation was made, approved,
-- marked or waiting; nor anybody the admin knows, or who has blocked them. claim_invites (0042), which runs as Kanbo
-- opens, leaves such an invitation alone: it waits for the link in the email, which asks (claim_invite, 0066). Only an
-- account made since, so perhaps because of it, joins by itself as always. Which of the two is at work is told from
-- pg_context: neither function is this file's to change.
-- Whatever goes wrong in here, they join as always.
create or replace function public.door_before_joined() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); host uuid; owner_ uuid; at_work text;
begin
  begin
    if me is null or new.user_id is distinct from me then return new; end if;
    select coalesce(i.user_id, w.owner_id), w.owner_id into host, owner_ from public.workspaces w left join public.door_invited i on i.member_id = new.id and not i.ok
     where w.id = new.workspace_id and (i.user_id is not null or public.door_newcomer(w.owner_id));
    if host is null or host = me then return new; end if;                               -- (from somebody the admin knows)
    if public.door_known(me) or public.has_blocked(me, host) or public.has_blocked(me, owner_)
       or not exists (select 1 from auth.users u where u.id = me and u.created_at >= new.created_at) then
      get diagnostics at_work = pg_context;
      if at_work !~ '\mclaim_invite\(text\)' then return null; end if;
    end if;
  exception when others then
    raise warning 'door_before_joined skipped: %', sqlerrm;
  end;
  return new;
end; $$;
drop trigger if exists trg_door_ask on public.workspace_members;
create trigger trg_door_ask before update of status on public.workspace_members
  for each row when (old.status = 'invited' and new.status = 'active') execute function public.door_before_joined();

-- "Make owner" (transfer_ownership, 0027) doesn't ask whoever it's about, and an owner can't leave. So nobody is made one who
-- has the mark, nor by somebody with the mark one who waits. Between people the admin knows it's as it was, and so are an
-- account that goes (its team passes to the next, 0042) and a team the admin sets up for somebody (0057).
create or replace function public.door_before_owner() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); at_work text;
begin
  if me is null or new.owner_id = me or public.door_known(new.owner_id) or not (public.door_newcomer(new.owner_id) or public.door_newcomer(me)) then return new; end if;
  get diagnostics at_work = pg_context;
  if at_work ~ '\mtransfer_ownership\(uuid,uuid\)' then perform public.door_refuse('owner'); end if;
  return new;
end; $$;
drop trigger if exists trg_door_owner on public.workspaces;
create trigger trg_door_owner before update of owner_id on public.workspaces
  for each row when (new.owner_id is distinct from old.owner_id) execute function public.door_before_owner();

-- ---------- 5. what stays closed or small ----------
create or replace function public.door_refuse(p_what text) returns void
language plpgsql immutable set search_path = public as $$
begin
  raise exception '%', public.door_say(p_what) using errcode = 'KB068';
end; $$;

-- Five invitations a day, each written down; none for somebody who was invited by a newcomer themselves, or one address
-- could bring in the next for ever.
create or replace function public.door_on_invite() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); mine record;
begin
  if new.status <> 'invited' or me is null or not public.door_newcomer(me) then return null; end if;
  select how, address into mine from public.door_people where user_id = me;
  if mine.how = 'invited' then perform public.door_refuse('invite_later'); end if;
  perform pg_advisory_xact_lock(hashtext('kanbo-door-invite'), hashtext(mine.address));
  if (select count(*) from public.door_invited where who = mine.address and (at at time zone 'Europe/London')::date = public.door_today()) >= 5 then
    perform public.door_refuse('invite_day');
  end if;
  insert into public.door_invited (member_id, user_id, who) values (new.id, me, mine.address) on conflict (member_id) do nothing;
  return null;
end; $$;
drop trigger if exists trg_door_invite on public.workspace_members;
create trigger trg_door_invite after insert on public.workspace_members for each row execute function public.door_on_invite();

-- SERVICE ROLE ONLY. May invite-member send this invitation's email? Null: yes, and it's written down. Otherwise what to
-- say. Ten a day for one person, two a month for one address whoever asks, two hundred a day for all of them.
create or replace function public.door_invite_mail(p_user uuid, p_member uuid) returns text
language plpgsql security definer set search_path = public as $$
declare k text; mine record;
begin
  if not public.door_newcomer(p_user) then return null; end if;
  select how, address into mine from public.door_people where user_id = p_user;
  if mine.how = 'invited' then return public.door_say('invite_later'); end if;
  select public.door_key(m.email) into k from public.workspace_members m where m.id = p_member;
  if k is null then return public.door_say('mail_all'); end if;
  perform pg_advisory_xact_lock(hashtext('kanbo-door-mail'));
  delete from public.door_mails where at < now() - interval '60 days';
  if (select count(*) from public.door_mails where address = k and at > now() - interval '30 days') >= 2 then return public.door_say('mail_address'); end if;
  if (select count(*) from public.door_mails where who = mine.address and at > now() - interval '24 hours') >= 10 then return public.door_say('mail_day'); end if;
  if (select count(*) from public.door_mails where at > now() - interval '24 hours') >= 200 then return public.door_say('mail_all'); end if;
  insert into public.door_mails (address, who) values (k, mine.address);
  return null;
end; $$;

-- Emails and notices on the phone about what somebody with the mark did (a task, a comment, an approval, kudos, an
-- update, the CRM, something they reported). Emails: thirty a day, and five to one person; on the phone: thirty a day to
-- one person. The number to one person doesn't hold when that person was in the team before they came and the team's owner
-- is somebody the admin knows. Above it there's the Inbox, and nobody is told. Every one is written in notify_queue before
-- it goes, and one that can't be written there isn't sent (supabase/functions/_shared/notifyQueue.ts; 0064's blocks work by
-- that too), so this holds whichever function sends it. Whatever goes wrong in here lets it through. Asking Kanbo's admins
-- for the CRM (0069) doesn't count, nor do they ever miss one: that has its own limit.
create or replace function public.door_on_notice() returns trigger
language plpgsql security definer set search_path = public as $$
declare doer uuid := new.actor_id; ws uuid; report uuid; mine record; known boolean; n integer; n_to integer;
begin
  begin
    if new.event_key like 'crm-ask:%' and exists (select 1 from public.profiles p where p.id = new.user_id and p.is_admin) then return new; end if;
    if new.event_key like 'report:%' then                                                        -- (0064: the key says which)
      report := public.kanbo_uuid(substr(new.event_key, 8));
      if report is null then return new; end if;                                                 -- ("More reports are waiting", once an hour)
      select r.reporter_id, r.workspace_id into doer, ws from public.content_reports r where r.id = report;
    elsif new.bundle_key like 'crm:%' and to_regclass('public.crm_notices') is not null then     -- (its rows don't say who)
      execute 'select n.actor, n.workspace_id from public.crm_notices n where n.id = $1' into doer, ws using (new.payload -> 'crm' ->> 'noticeId')::uuid;
      doer := coalesce(doer, (select w.owner_id from public.workspaces w where w.id = ws));      -- (a workflow's: the owner's)
    end if;
    if doer is null or doer = new.user_id then return new; end if;
    select p.address, p.came_at into mine from public.door_people p where p.user_id = doer and p.approved_at is null;
    if not found then return new; end if;
    if report is not null then
      -- a threat goes at once, whatever the hour had (rb_mail). Not theirs: past ten in an hour it waits with the others
      if (select count(*) from public.notify_queue q where q.user_id = new.user_id and q.event_key like 'report:%' and q.created_at > now() - interval '1 hour') >= 10 then
        perform public.rb_mail(new.user_id, report, new.title, '{}', '', new.payload ->> 'url', false);
        return null;
      end if;
      if exists (select 1 from public.profiles p where p.id = new.user_id and p.is_admin) then return new; end if;     -- (Kanbo's own admin hears of every one)
    end if;
    ws := coalesce(ws, (select t.workspace_id from public.tasks t where t.id = new.task_id),
                   (select p.workspace_id from public.projects p where new.bundle_key = 'update:' || p.id));
    known := exists (select 1 from public.workspaces w where w.id = ws and not public.door_newcomer(w.owner_id)
                        and (w.owner_id = new.user_id or exists (select 1 from public.workspace_members m where m.workspace_id = w.id and m.user_id = new.user_id and m.status = 'active' and m.created_at < mine.came_at)));
    perform pg_advisory_xact_lock(hashtext('kanbo-door-notice'), hashtext(mine.address));
    if exists (select 1 from public.door_notices where who = mine.address and to_user = new.user_id and channel = new.channel and what = new.event_key) then return new; end if;
    delete from public.door_notices where at < now() - interval '3 days';
    select count(*), count(*) filter (where to_user = new.user_id) into n, n_to from public.door_notices
     where who = mine.address and channel = new.channel and (at at time zone 'Europe/London')::date = public.door_today();
    if (new.channel = 'email' and (n >= 30 or (n_to >= 5 and not known))) or (new.channel <> 'email' and n_to >= 30 and not known) then return null; end if;
    insert into public.door_notices (who, to_user, channel, what) values (mine.address, new.user_id, new.channel, new.event_key);
  exception when others then
    raise warning 'door_on_notice skipped: %', sqlerrm;
  end;
  return new;
end; $$;

-- SERVICE ROLE ONLY. For the functions, before they do something that costs money or reaches somebody outside: null, or
-- what to say instead.
create or replace function public.door_stop(p_user uuid, p_what text) returns text
language sql security definer stable set search_path = public as $$
  select case when public.door_newcomer(p_user) then public.door_say(p_what) end;
$$;

-- The same at the table itself, whichever way it's reached. Arguments: what it is, the column that says who (none: whoever
-- is signed in), and the column that has to be filled in or ticked for it to count (none: always).
create or replace function public.door_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new); who uuid; col text := coalesce(tg_argv[2], '');
begin
  if col <> '' then
    if coalesce(r ->> col, 'false') in ('', 'false') then return new; end if;
    if tg_op = 'UPDATE' and to_jsonb(old) ->> col is not distinct from r ->> col then return new; end if;
  end if;
  if tg_table_name = 'oauth_states' and r ->> 'provider' like 'photo:%' then return new; end if;       -- (a picture, not a mailbox)
  if tg_argv[0] = 'campaigns' then
    select w.owner_id into who from public.workspaces w where w.id = (r ->> 'workspace_id')::uuid;
    if public.door_newcomer(who) then
      raise exception 'This workspace’s owner came by themselves. Approve them first, under New people.' using errcode = 'KB068';
    end if;
    return new;
  end if;
  who := coalesce((r ->> nullif(tg_argv[1], ''))::uuid, auth.uid());
  if who is not null and public.door_newcomer(who) then perform public.door_refuse(tg_argv[0]); end if;
  return new;
end; $$;

-- What they write: no row over 200 KB, and at most 5,000 rows and 50 MB a day, across every table in the list below. An
-- update counts only for what it adds. What the database writes alongside (the history of a task, the older versions of a
-- document) counts in bytes and not in rows, so that bringing in 2,000 tasks is 2,000. For everybody else this is one look
-- at door_people by its key for each statement, without a lock, and whatever goes wrong in here stops nobody.
create or replace function public.door_on_rows() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); k text; n_ integer; most bigint; most_was bigint := 0; size_ bigint; size_was bigint := 0; all_n integer := 0; all_bytes bigint := 0;
begin
  if me is null then return null; end if;
  begin
    select p.address into k from public.door_people p where p.user_id = me and p.approved_at is null;
    if k is null then return null; end if;
    select count(*), max(octet_length(f::text)), sum(octet_length(f::text)) into n_, most, size_ from fresh f;
    if n_ = 0 then return null; end if;
    if tg_op = 'UPDATE' then
      select max(octet_length(s::text)), sum(octet_length(s::text)) into most_was, size_was from stale s;
    end if;
    if tg_op = 'UPDATE' or tg_argv[0] <> 'rows' or pg_trigger_depth() > 1 then n_ := 0; end if;
    size_ := greatest(size_ - size_was, 0);
    if n_ > 0 or size_ > 0 then
      insert into public.door_written as w (who, day, n, bytes) values (k, public.door_today(), n_, size_)
      on conflict (who, day) do update set n = w.n + excluded.n, bytes = w.bytes + excluded.bytes returning w.n, w.bytes into all_n, all_bytes;
    end if;
  exception when others then
    raise warning 'door_on_rows skipped: %', sqlerrm;
    return null;
  end;
  -- (one that's bigger already may be worked on: a tick or a date adds a few characters)
  if tg_argv[0] <> 'along' and most > 200 * 1024 and most > most_was + 1024 then perform public.door_refuse('write_big'); end if;
  if (n_ > 0 and all_n > 5000) or (size_ > 0 and all_bytes > 50 * 1048576) then perform public.door_refuse('write_day'); end if;
  return null;
end; $$;

-- Where they can write much. 'rows': each row counts. 'size': one each, but it can grow. 'along': the database's own.
-- (Left out: the bin, where a whole project is one row, and what only a closed thing fills.)
create or replace function public.door_tables() returns table (tbl text, how text)
language sql immutable set search_path = pg_catalog as $$
  select t, 'rows' from unnest(array['tasks', 'subtasks', 'comments', 'attachments', 'activity', 'projects', 'sections', 'project_docs', 'tags', 'custom_field_defs', 'saved_views', 'saved_searches',
      'task_templates', 'automation_rules', 'forms', 'goals', 'goal_checkins', 'portfolios', 'portfolio_updates', 'status_updates', 'status_update_comments', 'approvals', 'approval_reviewers', 'kudos',
      'meetings', 'meeting_items', 'sessions', 'workspaces', 'workspace_members',
      'crm_records', 'crm_entries', 'crm_notes', 'crm_comments', 'crm_calls', 'crm_chats', 'crm_files', 'crm_interactions', 'crm_lists', 'crm_objects', 'crm_attributes', 'crm_activity_kinds', 'crm_views',
      'crm_dashboards', 'crm_reports', 'crm_workflows', 'crm_sequences', 'crm_rules', 'crm_prompts', 'crm_email_templates', 'crm_call_templates', 'crm_note_templates', 'crm_imports']) t
  union all select t, 'size' from unnest(array['profiles', 'crm_settings', 'crm_ai_profiles']) t
  union all select t, 'along' from unnest(array['task_events', 'project_doc_versions', 'audit_events', 'crm_changes', 'crm_workflow_versions']) t;
$$;

-- Puts the guard on every table that's there and hasn't got it: later updates bring more of them.
create or replace function public.door_attach() returns integer
language plpgsql security definer set search_path = public set lock_timeout = '3s' as $$
declare g record; n integer := 0;
begin
  for g in select * from (values
      ('oauth_states', 'mailbox', 'user_id', '', ''),                               -- before Google is ever opened
      ('calendar_connections', 'mailbox', 'user_id', '', ''),
      ('mail_accounts', 'mailbox', 'user_id', '', ''),
      ('api_keys', 'apps', 'user_id', '', ''),
      ('webhooks', 'apps', 'created_by', '', ''),
      ('mcp_oauth_grants', 'apps', 'user_id', '', ''),
      ('slack_user_links', 'apps', 'user_id', '', ''),
      ('workspace_integrations', 'apps', '', 'slack_webhook_url', '_slack'),
      ('workspace_integrations', 'apps', '', 'notion_token', '_notion'),
      ('forms', 'form', '', 'public_enabled', ''),
      ('email_workspace_settings', 'send', '', 'outbound_on', ''),
      ('email_senders', 'send', 'user_id', '', ''),
      ('mkt_settings', 'campaigns', '', 'enabled', '')) v (tbl, what, who, col, tail)
  loop
    continue when to_regclass('public.' || g.tbl) is null
      or exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.' || g.tbl) and t.tgname = 'trg_door_guard' || g.tail);
    continue when g.col <> '' and not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.' || g.tbl) and a.attname = g.col and not a.attisdropped);
    execute format('create trigger %I before insert%s on public.%I for each row execute function public.door_guard(%L, %L, %L)',
      'trg_door_guard' || g.tail, case when g.col = '' then '' else ' or update' end, g.tbl, g.what, g.who, g.col);
    n := n + 1;
  end loop;
  for g in select d.tbl, d.how from public.door_tables() d where to_regclass('public.' || d.tbl) is not null
              and not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.' || d.tbl) and t.tgname = 'trg_door_rows') loop
    execute format('create trigger trg_door_rows after insert on public.%I referencing new table as fresh for each statement execute function public.door_on_rows(%L)', g.tbl, g.how);
    execute format('create trigger trg_door_rows_grown after update on public.%I referencing old table as stale new table as fresh for each statement execute function public.door_on_rows(%L)', g.tbl, g.how);
    n := n + 1;
  end loop;
  -- (last of the queue's own, so that one 0058 or 0064 holds back isn't counted)
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.notify_queue'::regclass and t.tgname = 'trg_z_door_notice') then
    create trigger trg_z_door_notice before insert on public.notify_queue for each row execute function public.door_on_notice();
    n := n + 1;
  end if;
  return n;
end; $$;
select public.door_attach();

-- Somebody who waits to be approved, or is suspended, writes only what the waiting page needs: their own profile, a request
-- for access, their yes to the Terms (agree_to) and the word that deletes them. Nearly every table asks can_act() already,
-- itself or through what it belongs to; these didn't, for a new row or a changed one. Nobody who's in notices: it's one look
-- at their own profile for a statement. The switch makes no difference to it.
do $rows$ declare t text; begin
  foreach t in array array['activity', 'saved_searches', 'sessions', 'workspaces', 'workspace_members', 'comments', 'attachments', 'user_blocks'] loop
    continue when exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'new people: change');
    execute format('create policy "new people: add" on public.%I as restrictive for insert to authenticated with check ((select public.can_act()))', t);
    execute format('create policy "new people: change" on public.%I as restrictive for update to authenticated using (true) with check ((select public.can_act()))', t);
  end loop;
end $rows$;

-- A name is as long as a name. (One that's longer today stays until it's written again.) And the profile of somebody who
-- waits can't be used to keep things in.
create or replace function public.door_on_name() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.first_name := left(new.first_name, 120); new.last_name := left(new.last_name, 120);
  return new;
end; $$;
drop trigger if exists trg_door_name on public.profiles;
create trigger trg_door_name before insert or update of first_name, last_name on public.profiles
  for each row when (length(new.first_name) > 120 or length(new.last_name) > 120) execute function public.door_on_name();
create or replace function public.door_on_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.door_refuse('write_big');
  return new;
end; $$;
drop trigger if exists trg_door_profile on public.profiles;
create trigger trg_door_profile before update on public.profiles
  for each row when ((not new.approved or new.suspended) and pg_column_size(new.*) > 204800 and pg_column_size(new.*) > pg_column_size(old.*)) execute function public.door_on_profile();

-- Files: 200 MB in all, until they're approved, and fewer than 2,000. Would p_size more be too much? The file at p_name
-- itself isn't counted: it's being replaced.
create or replace function public.door_files_over(p_user uuid, p_bucket text default null, p_name text default null, p_size numeric default 0) returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce(sum(case when o.metadata ->> 'size' ~ '^\d{1,15}$' then (o.metadata ->> 'size')::numeric else 0 end), 0) + greatest(p_size, 1) > 200 * 1048576 or count(*) >= 2000
    from storage.objects o
   where (o.owner = p_user or to_jsonb(o) ->> 'owner_id' = p_user::text)               -- (the newer column's name)
     and (o.bucket_id, o.name) is distinct from (p_bucket, p_name);
$$;

-- At the files' own table, because the rule below isn't asked about everything: with a signed upload link Storage asks it
-- when the link is made, and then writes as itself. The row still says whose it is. Storage writes one as a try before it
-- takes the file (with contentLength), and the real one after it (with size); refused there, it throws the bytes away.
-- Everybody is held to it but those Kanbo knows (door_known): also somebody who waits or is suspended. An account that's gone
-- keeps nothing more, though its links still work for two hours. What has no owner is the server's.
-- Nobody known is ever stopped: whatever goes wrong in here lets the file through.
create or replace function public.door_on_file() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb; was jsonb; who uuid; size_ numeric; gone boolean := false; over boolean := false;
begin
  begin
    r := to_jsonb(new);
    who := coalesce(r ->> 'owner_id', r ->> 'owner')::uuid;
    if who is null or public.door_known(who) then return new; end if;
    size_ := coalesce(substring(r #>> '{metadata,size}' from '^\d{1,15}$'), substring(r #>> '{metadata,contentLength}' from '^\d{1,15}$'), '0')::numeric;
    if tg_op = 'UPDATE' then                                                        -- (renamed, or looked at: not more than it was)
      was := to_jsonb(old);
      if coalesce(was ->> 'owner_id', was ->> 'owner')::uuid = who and size_ <= coalesce(substring(was #>> '{metadata,size}' from '^\d{1,15}$'), '0')::numeric then return new; end if;
    end if;
    gone := not exists (select 1 from public.profiles p where p.id = who) and not exists (select 1 from auth.users u where u.id = who);
    if not gone then
      if tg_op = 'UPDATE' then over := public.door_files_over(who, old.bucket_id, old.name, size_);
      else
        begin perform pg_advisory_xact_lock(hashtext('kanbo-door-files'), hashtext(who::text)); exception when lock_not_available then null; end;
        over := public.door_files_over(who, new.bucket_id, new.name, size_);
      end if;
    end if;
  exception when others then
    raise warning 'door_on_file skipped: %', sqlerrm;
    return new;
  end;
  -- (this code, and these words, are what Storage answers and the pages look for: src/lib/newPeople.ts, fileError)
  if gone then raise exception 'new row violates row-level security policy: that account is gone' using errcode = '42501'; end if;
  if over then raise exception 'new row violates row-level security policy: a new account can keep 200 MB of files' using errcode = '42501'; end if;
  return new;
end; $$;
-- Supabase lets the SQL editor make a trigger on this table, which isn't ours. Should that ever change, the rest of this
-- file still goes in, VERIFY says every_upload isn't true, and the rule below is what's left.
do $file$ begin
  if not exists (select 1 from pg_trigger where tgrelid = 'storage.objects'::regclass and tgname = 'trg_door_file') then
    create trigger trg_door_file before insert or update on storage.objects for each row execute function public.door_on_file();
  end if;
exception when lock_not_available then raise;
  when others then raise warning '0068: no trigger on storage.objects (%)', sqlerrm;
end $file$;

create or replace function public.door_files_ok() returns boolean
language plpgsql security definer stable set search_path = public as $$
begin
  return auth.uid() is null or public.door_known(auth.uid())
      or (exists (select 1 from auth.users u where u.id = auth.uid()) and not public.door_files_over(auth.uid()));
end; $$;
drop policy if exists "new people: files" on storage.objects;
create policy "new people: files" on storage.objects as restrictive for insert to authenticated with check (public.door_files_ok());

-- ---------- 6. what the pages ask ----------
-- PUBLIC on purpose. Does a new account work at once, right now? Nothing else: not why, not how many.
create or replace function public.door_open() returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce((select d.open from public.door d), false) and not public.door_full();
$$;

-- Have I got the mark, and have I asked to be approved?
create or replace function public.my_door() returns jsonb
language sql security definer stable set search_path = public as $$
  select case when public.door_newcomer(auth.uid())
    then jsonb_build_object('new', true, 'asked', exists (select 1 from public.access_requests r join auth.users u on lower(btrim(u.email)) = lower(btrim(r.email))
                                                           where u.id = auth.uid() and r.status = 'pending'))
    else jsonb_build_object('new', false, 'asked', false) end;
$$;

-- ---------- 7. the admin ----------
-- The switch first. The list of people comes after it and on its own: if that can't be read ("no_list"), the page still shows
-- the switch and can turn it off.
create or replace function public.admin_door() returns jsonb
language plpgsql security definer set search_path = public as $$
declare d public.door; said jsonb;
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  begin perform public.door_attach(); exception when others then raise warning 'door_attach: %', sqlerrm; end;       -- (a busy moment: next time)
  select * into d from public.door;
  said := jsonb_build_object('open', d.open, 'limit', d.daily_limit, 'full', public.door_full(), 'today', (select count(*) from public.door_came where day = public.door_today()));
  begin
    return said || jsonb_build_object(
    'waiting', (select count(*) from public.profiles p join auth.users u on u.id = p.id
                 where not p.approved and not p.suspended and u.email_confirmed_at is not null),
    'total', (select count(*) from public.door_people n join public.profiles p on p.id = n.user_id where n.approved_at is null and p.approved and not p.suspended),
    'people', coalesce((select jsonb_agg(to_jsonb(x) order by x.asked desc, x.came_at desc) from (
      select n.user_id as id, btrim(coalesce(left(p.first_name, 120), '') || ' ' || coalesce(left(p.last_name, 120), '')) as name, u.email, n.came_at, n.how,
             (select v.email from auth.users v where v.id = n.via) as via,
             (select count(*) from public.door_people b join public.profiles bp on bp.id = b.user_id where b.via = n.user_id and b.approved_at is null and bp.approved and not bp.suspended) as brought,
             exists (select 1 from public.access_requests r where r.status = 'pending' and lower(btrim(r.email)) = lower(btrim(u.email))) as asked
        from public.door_people n join public.profiles p on p.id = n.user_id join auth.users u on u.id = n.user_id
       where n.approved_at is null and p.approved and not p.suspended
       order by asked desc, n.came_at desc limit 200) x), '[]'::jsonb));
  exception when query_canceled or others then                                          -- (query_canceled: it took too long)
    raise warning 'admin_door, the list: %', sqlerrm;
    return said || '{"waiting": 0, "total": 0, "people": [], "no_list": true}';
  end;
end; $$;

-- Null leaves that one as it is. What's set stands, whatever the page can be told about it.
create or replace function public.admin_door_set(p_open boolean default null, p_limit integer default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d public.door;
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  if p_limit is not null and p_limit not between 1 and 10000 then raise exception 'Choose a number between 1 and 10,000.' using errcode = 'KB068'; end if;
  update public.door set open = coalesce(p_open, open), daily_limit = coalesce(p_limit, daily_limit), changed_at = now() returning * into d;
  begin
    perform public.admin_log('new_people', 'new people', case when d.open then 'Start straight away, at most ' || d.daily_limit || ' a day' else 'I approve each one' end);
    return public.admin_door();
  exception when query_canceled or others then
    raise warning 'admin_door_set, after it: %', sqlerrm;
    return jsonb_build_object('open', d.open, 'limit', d.daily_limit, 'full', false, 'today', 0, 'waiting', 0, 'total', 0, 'people', '[]'::jsonb, 'no_list', true);
  end;
end; $$;

-- The other lists in /admin (0029, 0030, 0032, 0064) give names as well, and one person's shouldn't be able to stop them.
do $names$ declare f record; was text; now_ text; begin
  for f in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_accounts', 'admin_account_detail', 'admin_billing', 'admin_workspaces', 'admin_reports') loop
    was := pg_get_functiondef(f.oid);
    now_ := regexp_replace(was, '(?<!left\()coalesce\((p|prof)\.(first_name|last_name),''''\)', 'left(coalesce(\1.\2,''''), 120)', 'g');
    now_ := regexp_replace(now_, '(?<!left\()public\.kanbo_person_name\(r\.reporter_id\) end as reporter_name', 'left(public.kanbo_person_name(r.reporter_id), 120) end as reporter_name', 'g');
    if now_ <> was then execute now_; end if;
  end loop;
end $names$;

-- ---------- 8. who was refused before today ----------
-- Once: from here on it's written down as it happens. Suspended, or their access taken away; a request that was declined
-- and not approved since, where there's a confirmed account with exactly that address that isn't approved; and whoever was
-- suspended and is gone, whom only the admin's log still knows. Each with the time it happened, not today's, because an
-- invitation made since by a team the admin knows still counts: by the log, or for a declined request when it was made
-- (nothing says when it was declined).
do $before$ begin
  if exists (select 1 from public.schema_migrations where version = '0068') then return; end if;
  insert into public.door_refused (address, at)
  select public.door_key(q.email), max(coalesce(q.at, now())) from (
    select u.email::text as email,
           case when p.suspended or public.access_revoked(u.id)
                  then (select max(l.created_at) from public.admin_audit l where (l.target = u.id::text or lower(btrim(l.target)) = lower(btrim(u.email)))
                           and case when p.suspended then l.action = 'suspend' and l.detail = 'Suspended' else l.action = 'approve' and l.detail = 'Revoked access' end)
                else (select max(r.created_at) from public.access_requests r where r.status = 'declined' and lower(btrim(r.email)) = lower(btrim(u.email))) end as at
      from auth.users u join public.profiles p on p.id = u.id
     where p.suspended or (not p.approved and public.access_revoked(u.id))
        or (not p.approved and u.email_confirmed_at is not null
            and exists (select 1 from public.access_requests r where r.status = 'declined' and lower(btrim(r.email)) = lower(btrim(u.email))
                           and not exists (select 1 from public.access_requests y where y.status = 'approved' and lower(btrim(y.email)) = lower(btrim(r.email)) and y.created_at >= r.created_at)))
    union all
    select a.target, a.at from (select distinct on (lower(btrim(l.target))) lower(btrim(l.target)) as target, l.detail, l.created_at as at from public.admin_audit l
                           where l.target like '%@%' and ((l.action = 'suspend' and l.detail in ('Suspended', 'Unsuspended')) or (l.action = 'approve' and l.detail = 'Approved access'))
                           order by lower(btrim(l.target)), l.created_at desc, l.id desc) a
     where a.detail = 'Suspended' and not exists (select 1 from auth.users u where lower(btrim(u.email)) = a.target)) q
   where coalesce(btrim(q.email), '') <> ''
   group by 1
  on conflict (address) do nothing;
end $before$;

-- ---------- 9. who may call what ----------
do $grants$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set')) loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  grant execute on function public.door_open() to anon, authenticated;
  grant execute on function public.door_knock(), public.my_door(), public.door_files_ok(), public.admin_door(), public.admin_door_set(boolean, integer) to authenticated;
  begin
    grant execute on function public.door_open(), public.door_stop(uuid, text), public.door_invite_mail(uuid, uuid), public.door_invite_known(uuid) to service_role;
    grant select, insert, update, delete on public.door, public.door_people, public.door_came, public.door_invited, public.door_mails, public.door_notices, public.door_written, public.door_refused to service_role;
  exception when undefined_object then null; end;
end $grants$;

insert into public.schema_migrations (version) values ('0068') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0068') as recorded,
--   (select count(*) = 1 from public.door) as one_switch,
--   (select bool_and(c.relrowsecurity) and count(*) = 8 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('door', 'door_people', 'door_came', 'door_invited', 'door_mails', 'door_notices', 'door_written', 'door_refused'))
--     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename like 'door%')
--     and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name in ('door', 'door_people', 'door_came', 'door_invited', 'door_mails', 'door_notices', 'door_written', 'door_refused') and grantee in ('anon', 'authenticated', 'PUBLIC')) as closed,
--   (select array_agg(p.proname::text order by p.proname) = array['door_open'] from pg_proc p where p.pronamespace = 'public'::regnamespace
--     and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set')) and has_function_privilege('anon', p.oid, 'execute')) as one_public_question,
--   (select array_agg(p.proname::text order by p.proname) = array['admin_door', 'admin_door_set', 'door_files_ok', 'door_knock', 'door_open', 'my_door'] from pg_proc p where p.pronamespace = 'public'::regnamespace
--     and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set')) and has_function_privilege('authenticated', p.oid, 'execute')) as signed_in_only,
--   (select count(*) = 12 from pg_trigger t where t.tgenabled in ('O', 'A') and (t.tgrelid, t.tgname) in (('public.workspace_members'::regclass, 'trg_door_ask'), ('public.workspaces'::regclass, 'trg_door_owner'), ('public.profiles'::regclass, 'trg_door_name'), ('public.profiles'::regclass, 'trg_door_profile'), ('auth.users'::regclass, 'on_auth_user_new_people'), ('public.profiles'::regclass, 'trg_profile_door'), ('public.profiles'::regclass, 'trg_door_approved'), ('public.profiles'::regclass, 'trg_door_suspended'),
--     ('public.access_requests'::regclass, 'trg_door_request'), ('public.approved_domains'::regclass, 'trg_door_domain'), ('public.workspace_members'::regclass, 'trg_door_joined'), ('public.workspace_members'::regclass, 'trg_door_invite'))) as at_the_door,
--   (select count(*) >= 10 from pg_trigger t where t.tgname like 'trg\_door\_guard%') and exists (select 1 from pg_trigger t where t.tgrelid = 'public.notify_queue'::regclass and t.tgname = 'trg_z_door_notice') as guards,
--   (select bool_and((select count(*) from pg_trigger t where t.tgrelid = to_regclass('public.' || d.tbl) and t.tgname in ('trg_door_rows', 'trg_door_rows_grown') and t.tgenabled in ('O', 'A')) = 2)
--     from public.door_tables() d where to_regclass('public.' || d.tbl) is not null) as how_much,
--   (select count(*) = 16 from pg_policies where schemaname = 'public' and policyname in ('new people: add', 'new people: change') and permissive = 'RESTRICTIVE' and with_check like '%can_act()%') as only_once_approved,
--   not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_accounts', 'admin_account_detail', 'admin_billing', 'admin_workspaces', 'admin_reports')
--     and (p.prosrc ~ '(?<!left\()coalesce\((p|prof)\.(first_name|last_name),' or p.prosrc like '%else public.kanbo_person_name(r.reporter_id)%')) as short_names,
--   exists (select 1 from pg_trigger t where t.tgrelid = 'storage.objects'::regclass and t.tgname = 'trg_door_file' and t.tgenabled in ('O', 'A')) as every_upload,
--   exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'new people: files' and permissive = 'RESTRICTIVE') as files;
-- <<<<<<<<<< end of 0068_new_people.sql <<<<<<<<<<

-- >>>>>>>>>> 0069_crm_paid.sql >>>>>>>>>>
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
-- <<<<<<<<<< end of 0069_crm_paid.sql <<<<<<<<<<

-- >>>>>>>>>> 0070_booking.sql >>>>>>>>>>
-- ============================================================
-- KANBO · 0070 · Booking links
--
-- Somebody shares a link, and whoever has it picks a time that's free in their calendar. Every week ("weekly": days and
-- hours) or once ("once": times they drew themselves).
--
--   1. booking_links: what somebody offers. Theirs alone: nobody else in a team sees or changes them. Needs a connected
--      calendar that Kanbo may add to. Somebody who waits for approval, or came by themselves (0068), can't make one.
--   2. bookings: who took which time. Only their owner reads them, and only the server writes them. A guest's own link to
--      move or cancel is kept as what it comes to (SHA-256), never as it is. Half a year after the meeting the guest's
--      name, address and words are blanked, and the lines about it in the Inbox go (book_forget, which the morning run of
--      `daily-reminders` asks for).
--   3. book_*: what the function `book` asks, with the service key. A time is held for three minutes while the event is
--      made, under a lock for each owner: of two people at the same moment, one gets it. The limits are here as well, so
--      that the link can't be used to send strangers email: three bookings and six emails a day for an address, three moves for a
--      booking, fifty bookings a day for a link.
--      A hold whose event may or may not have been made (no answer came) is never just forgotten: the function looks the event
--      up by the id it was given beforehand (the hold's own, without dashes) and then books it or lets the time go (book_holds).
--   4. The calendar has the last word on when a meeting is, and whether: its owner may move or delete it there, which nobody
--      tells Kanbo. Before a booking is shown, moved or counted the function looks, and writes down what it finds (book_at).
--      Until then it counts as busy where it was last seen. There's one way to cancel one from here, for its guest and its owner:
--      what they want is kept (book_leave), the next look asks the calendar to take it out (book_go) and it's cancelled when it's
--      gone from there (book_cancel). So whatever fails in between, the look after that goes on from it: the same person cancelled
--      it, and its owner hears once. As long as it isn't gone it stands (book_stays); that ends when the meeting is at another time,
--      or when whoever wanted it thinks better of it (book_keep). Both of them may want it, each for themselves.
--      One that its owner has made to repeat is the one day it was booked for (`series`, `day_at`), and nothing of it is changed
--      from here. One that Kanbo's own calendar page puts in another calendar by copying it is followed (book_follow).
--   5. A calendar that counts as busy is kept with its account's provider and address. An account that's disconnected closes
--      the links it counts for, and opens them by itself when it's connected again (trg_book_account). So it is with the account
--      that a link's bookings go in, and with the bookings in it: the same person's same account gets them back.
--   6. The Inbox's count (inbox_unread_for, from 0065) counts bookings too. That function is written anew here, where 0065 has
--      been run. So if 0065 is ever run again, or for the first time after this, run this file again after it.
--
-- It sleeps until the function is there (DEPLOYMENT.md, Step 32): until then the website shows nothing of it. It needs
-- 0011, 0041, 0045 and 0047 and no other. Deleting an account takes its links and bookings with it. Running it twice changes nothing.
-- Undo: supabase/rollback/0070_booking_undo.sql
-- ============================================================

set local lock_timeout = '3s';

do $pre$ begin
  if to_regclass('public.schema_migrations') is null or to_regprocedure('public.can_act()') is null or to_regclass('public.calendar_connections') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'calendar_connections' and column_name = 'selected_calendars')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'activity' and column_name = 'meta') then
    raise exception '0070 needs 0011, 0041, 0045 and 0047 first. Nothing has changed.';
  end if;
end $pre$;

-- ---------- 1. what's offered ----------
create table if not exists public.booking_links (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code          text not null default '',                                          -- the end of its address: made here, or a name they chose
  kind          text not null default 'weekly' check (kind in ('weekly', 'once')),
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  note          text not null default '' check (char_length(note) <= 2000),
  is_on         boolean not null default true,
  zone          text not null,
  lengths       integer[] not null default '{30}',                                 -- minutes
  hours         jsonb not null default '{}'::jsonb,                                -- weekly: {"1": [[540, 720], [780, 1020]]}, 0 = Sunday, minutes from midnight in `zone`
  offers        jsonb not null default '[]'::jsonb,                                -- once: [{"start": "…", "end": "…"}]
  notice        integer not null default 240 check (notice between 0 and 43200),   -- how soon at the earliest, in minutes
  ahead         integer not null default 60 check (ahead between 1 and 365),       -- how far ahead, in days
  gap_before    integer not null default 0 check (gap_before between 0 and 240),
  gap_after     integer not null default 0 check (gap_after between 0 and 240),
  day_max       integer check (day_max between 1 and 50),
  busy          jsonb not null default '[]'::jsonb,                                -- [{"connection", "calendar", "provider", "email", "name"}]: what counts as busy, besides the one it goes in ("missing": that calendar can't be seen in its account)
  connection_id uuid references public.calendar_connections (id) on delete set null,
  calendar_id   text check (char_length(calendar_id) <= 1024),
  account_provider text, account_email text,                                       -- whose calendar that was, while its account isn't connected
  place_kind    text not null default 'none' check (place_kind in ('video', 'place', 'none')),
  place         text not null default '' check (char_length(place) <= 300),
  question      text not null default '' check (char_length(question) <= 200),
  question_must boolean not null default false,
  until         date,                                                              -- its last day, in `zone`
  one_use       boolean not null default false,
  trouble       text check (trouble in ('calendar', 'gone', 'reconnect', 'writing', 'call')),   -- why it takes no bookings, as the server found it
  trouble_at    timestamptz,                                                       -- 'writing' and 'call': since when. They close it for an hour, then it may try again
  told_at       timestamptz,                                                       -- when its owner was last told of that in the Inbox: once a day
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists booking_links_code_key on public.booking_links (code);
create index if not exists booking_links_user_idx on public.booking_links (user_id);
create index if not exists booking_links_connection_idx on public.booking_links (connection_id);

create table if not exists public.bookings (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  link_id       uuid references public.booking_links (id) on delete set null,       -- (the link may go; the meeting stays)
  secret        text,                                                              -- what the guest's own link comes to
  state         text not null default 'held' check (state in ('held', 'booked', 'cancelled')),
  title         text not null,
  zone          text not null,                                                     -- its link's, when it was booked or moved: where its times are told in, also when the link has gone
  starts_at     timestamptz not null,
  ends_at       timestamptz not null check (ends_at > starts_at),
  guest_name    text not null default '' check (char_length(guest_name) <= 80),
  guest_email   text not null default '' check (char_length(guest_email) <= 254),
  guest_key     text not null default '',                                          -- their mailbox as it's counted (book_address), as a hash
  guest_zone    text not null default '' check (char_length(guest_zone) <= 64),
  note          text not null default '' check (char_length(note) <= 1000),
  question      text not null default '',                                          -- as it was asked
  answer        text not null default '' check (char_length(answer) <= 1000),
  place         text not null default '',
  join_url      text not null default '',
  connection_id uuid references public.calendar_connections (id) on delete set null,
  calendar_id   text,
  account_provider text, account_email text,                                       -- as in booking_links
  event_ref     text,
  moves         uuid,                                                              -- held: the booking that's being moved here
  moved         integer not null default 0,
  via           uuid,                                                              -- the held row its last move came by: a second "done" for that one is no surprise
  mails         timestamptz[] not null default '{}',                               -- when its guest was last written to (what's older than a day is dropped)
  checked_at    timestamptz,                                                       -- when the calendar was last asked about it
  unsure        boolean not null default false,                                    -- held: the event was asked for, and nobody knows yet whether it's there
  unseen        boolean not null default false,                                    -- its event can't be found, and nothing says it was deleted
  nowhere_at    timestamptz,                                                       -- since when its event is there by its id, and in no calendar (Outlook)
  leaving       text check (leaving in ('guest', 'owner', 'both')),                -- who wants it cancelled, while its event isn't out of the calendar for certain: that's tried with every look
  going_at      timestamptz,                                                       -- …and when that was last asked of the calendar, as long as nobody has seen since that it's still there: it may have been done
  wants_out     text check (wants_out in ('trying', 'wants', 'repeats')),          -- what its owner was last told of its guest wanting to cancel: that Kanbo tries again, or that it's theirs to do
  series        text check (series in ('first', 'day')),                           -- its event repeats now, and this is one day of it: the first one, or another
  day_at        timestamptz,                                                       -- …the one that began then, before it was moved by itself
  cancelled_by  text check (cancelled_by in ('guest', 'owner', 'both')),
  reason        text not null default '' check (char_length(reason) <= 500),       -- why its owner wants it cancelled: for the guest to read
  guest_reason  text not null default '' check (char_length(guest_reason) <= 500), -- …and why its guest does
  created_at    timestamptz not null default now(),
  touched_at    timestamptz not null default now()
);
create unique index if not exists bookings_secret_key on public.bookings (secret) where secret is not null;
create index if not exists bookings_user_idx on public.bookings (user_id, starts_at);
create index if not exists bookings_link_idx on public.bookings (link_id, starts_at);
create index if not exists bookings_guest_idx on public.bookings (guest_key, created_at);
create index if not exists bookings_connection_idx on public.bookings (connection_id);
create index if not exists activity_booking_ref_idx on public.activity ((meta ->> 'booking_id')) where kind = 'booking';

alter table public.booking_links enable row level security;
alter table public.bookings enable row level security;
drop policy if exists "booking links: own" on public.booking_links;
create policy "booking links: own" on public.booking_links for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "booking links: add" on public.booking_links;
create policy "booking links: add" on public.booking_links for insert to authenticated with check (user_id = (select auth.uid()) and (select public.can_act()));
drop policy if exists "booking links: change" on public.booking_links;
create policy "booking links: change" on public.booking_links for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and (select public.can_act()));
drop policy if exists "booking links: delete" on public.booking_links;
create policy "booking links: delete" on public.booking_links for delete to authenticated using (user_id = (select auth.uid()));
drop policy if exists "bookings: own" on public.bookings;
create policy "bookings: own" on public.bookings for select to authenticated using (user_id = (select auth.uid()));
revoke all on table public.booking_links, public.bookings from public, anon, authenticated;
grant select, insert, update, delete on public.booking_links to authenticated;
-- (not `secret` and `guest_key`: nobody has a use for them)
grant select (id, user_id, link_id, state, title, starts_at, ends_at, guest_name, guest_email, guest_zone, note, question, answer, place, join_url, moved, cancelled_by, reason, guest_reason, created_at, unseen, wants_out, leaving, series) on public.bookings to authenticated;

-- ---------- 2. what a link may say ----------
-- 14 characters out of 32 (70 bits), without the ones people mix up
create or replace function public.book_code() returns text
language sql volatile set search_path = pg_catalog as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz023456789', get_byte(h, i) % 32 + 1, 1), '')
    from (select sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')) as h) x, generate_series(0, 13) i;
$$;

-- An address as the post office sees it (ada+2@ is ada@, and Gmail has no dots), as a hash.
create or replace function public.book_address(p text) returns text
language sql immutable set search_path = pg_catalog as $$
  select encode(sha256(convert_to(case when d in ('gmail.com', 'googlemail.com') then replace(l, '.', '') || '@gmail.com' else l || '@' || d end, 'UTF8')), 'hex')
    from (select split_part(split_part(lower(btrim(p)), '@', 1), '+', 1) as l, split_part(lower(btrim(p)), '@', 2) as d) x;
$$;

-- What counts as busy, as it's kept: with its account's provider and address. An account that was disconnected and connected again has a
-- new id, and is known by those two.
create or replace function public.book_busy(p_user uuid, p_busy jsonb) returns jsonb
language sql security definer stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('connection', coalesce(c.id::text, b ->> 'connection'), 'calendar', b ->> 'calendar',
           'provider', coalesce(c.provider, left(b ->> 'provider', 20)), 'email', coalesce(c.account_email, left(b ->> 'email', 320)),
           'name', left(coalesce((select s ->> 'name' from jsonb_array_elements(case when jsonb_typeof(c.selected_calendars) = 'array' then c.selected_calendars else '[]'::jsonb end) s where s ->> 'id' = b ->> 'calendar' limit 1), b ->> 'name'), 200),
           'missing', case when c.id is not null and b ->> 'missing' = 'true' then true end)) order by i), '[]'::jsonb)
    from jsonb_array_elements(p_busy) with ordinality x(b, i)
    left join lateral (select * from public.calendar_connections k where k.user_id = p_user
                         and (k.id::text = b ->> 'connection' or (k.provider = b ->> 'provider' and lower(k.account_email) = lower(b ->> 'email') and k.account_email <> ''))
                        order by (k.id::text = b ->> 'connection') desc limit 1) c on true;
$$;
-- Is the account of one of them not connected (any more)?
create or replace function public.book_lost(p_user uuid, p_busy jsonb) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from jsonb_array_elements(p_busy) b where not exists (select 1 from public.calendar_connections c where c.user_id = p_user and c.id::text = b ->> 'connection'));
$$;

-- Everything the website checks too, in the same words: what's in here is read by whoever makes the link.
create or replace function public.booking_link_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); k text; v jsonb; s jsonb; shut boolean := false;
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id; new.created_at := old.created_at; new.kind := old.kind;
    if me is distinct from old.user_id then return new; end if;                     -- (the server noting a trouble, the calendar was disconnected, or its owner's account is being deleted)
    new.trouble := null; new.trouble_at := null; new.told_at := old.told_at;        -- (they've just looked at it: the server says if it's still there)
    new.account_provider := case when new.connection_id is null then old.account_provider end; new.account_email := case when new.connection_id is null then old.account_email end;
  elsif me is not null then
    new.user_id := me; new.trouble := null; new.trouble_at := null; new.told_at := null; new.created_at := now(); new.account_provider := null; new.account_email := null;
  end if;
  new.updated_at := now();
  if to_regprocedure('public.door_newcomer(uuid)') is not null then
    execute 'select public.door_newcomer($1)' into shut using new.user_id;
    if shut and (tg_op = 'INSERT' or new.is_on) then
      raise exception 'Booking links open once we’ve approved your account. You can ask for that in Settings, under Account.' using errcode = 'KB068';
    end if;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('kanbo-book-links'), hashtext(new.user_id::text));
    if (select count(*) from public.booking_links where user_id = new.user_id) >= 50 then
      raise exception 'You have 50 booking links, which is as many as there can be. Delete one you don’t use any more.' using errcode = 'KB070';
    end if;
  end if;

  new.code := lower(btrim(new.code));
  if new.code = '' then new.code := public.book_code();
  elsif (tg_op = 'INSERT' or new.code <> old.code) and (new.code !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(new.code) not between 3 and 40) then
    raise exception 'An address has 3 to 40 letters, numbers and dashes.' using errcode = 'KB070';
  elsif new.code = any (array['demo', 'new', 'kanbo', 'admin', 'help', 'support', 'book', 'booking', 'bookings', 'login', 'settings', 'security', 'billing']) then
    raise exception 'That address is taken. Try another one.' using errcode = 'KB070';
  end if;

  begin
    if new.zone !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' or char_length(new.zone) > 64 then raise exception 'zone'; end if;
    perform now() at time zone new.zone;
  exception when others then
    raise exception 'Choose a time zone.' using errcode = 'KB070';
  end;
  if coalesce(cardinality(new.lengths), 0) not between 1 and 6 or exists (select 1 from unnest(new.lengths) n where n is null or n not between 5 and 720) then
    raise exception 'Choose how long it takes: 5 minutes to 12 hours, and at most six to choose from.' using errcode = 'KB070';
  end if;

  if new.kind = 'weekly' then
    new.offers := '[]'::jsonb;
    if jsonb_typeof(new.hours) <> 'object' then raise exception 'Choose at least one day.' using errcode = 'KB070'; end if;
    for k, v in select * from jsonb_each(new.hours) loop
      if k !~ '^[0-6]$' or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 8 then raise exception 'Those hours don’t work. Look at them once more.' using errcode = 'KB070'; end if;
      for s in select * from jsonb_array_elements(v) loop
        if jsonb_typeof(s) <> 'array' or jsonb_array_length(s) <> 2 or (s ->> 0) !~ '^\d{1,4}$' or (s ->> 1) !~ '^\d{1,4}$' or (s ->> 0)::int >= (s ->> 1)::int or (s ->> 1)::int > 1440 then
          raise exception 'Those hours don’t work: each has to end after it begins.' using errcode = 'KB070';
        end if;
      end loop;
    end loop;
    if not exists (select 1 from jsonb_each(new.hours) h where jsonb_array_length(h.value) > 0) then raise exception 'Choose at least one day.' using errcode = 'KB070'; end if;
  else
    new.hours := '{}'::jsonb;
    if jsonb_typeof(new.offers) <> 'array' or jsonb_array_length(new.offers) = 0 then raise exception 'Choose at least one time.' using errcode = 'KB070'; end if;
    if jsonb_array_length(new.offers) > 100 then raise exception 'That’s more than 100 times. Take some away.' using errcode = 'KB070'; end if;
    for s in select * from jsonb_array_elements(new.offers) loop
      begin
        if (s ->> 'end')::timestamptz <= (s ->> 'start')::timestamptz or (s ->> 'end')::timestamptz - (s ->> 'start')::timestamptz > interval '24 hours'
           or not isfinite((s ->> 'start')::timestamptz) or s ->> 'start' is null or s ->> 'end' is null then raise exception 'offer'; end if;
      exception when others then
        raise exception 'Those times don’t work: each has to end after it begins.' using errcode = 'KB070';
      end;
    end loop;
  end if;

  if jsonb_typeof(new.busy) <> 'array' or jsonb_array_length(new.busy) > 50
     or exists (select 1 from jsonb_array_elements(new.busy) b where coalesce(b ->> 'connection', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' or coalesce(char_length(b ->> 'calendar'), 0) not between 1 and 1024) then
    raise exception 'Choose again which calendars count as busy.' using errcode = 'KB070';
  end if;
  -- (One whose account isn't connected stays in the list and keeps the link closed: whoever leaves it out does that in the form, which
  -- names it. Without an address it's nobody's they ever had.)
  new.busy := public.book_busy(new.user_id, new.busy);
  if public.book_lost(new.user_id, new.busy) then
    if exists (select 1 from jsonb_array_elements(new.busy) b where coalesce(b ->> 'provider', '') = '') then raise exception 'Choose again which calendars count as busy.' using errcode = 'KB070'; end if;
    if tg_op = 'INSERT' and me is not null then raise exception 'One of the calendars that count as busy isn’t connected any more. Look at which ones are ticked.' using errcode = 'KB070'; end if;
    new.trouble := 'gone';
  elsif me is not null and exists (select 1 from jsonb_array_elements(new.busy) b where b ->> 'missing' = 'true') then new.trouble := 'calendar'; end if;
  -- (only one of their own: the server would refuse it as well)
  if new.connection_id is not null and (coalesce(new.calendar_id, '') = '' or not exists (select 1 from public.calendar_connections c where c.id = new.connection_id and c.user_id = new.user_id)) then
    raise exception 'Choose the calendar that bookings go in.' using errcode = 'KB070';
  end if;
  if new.connection_id is null and (tg_op = 'INSERT' or new.is_on) then
    raise exception 'Choose the calendar that bookings go in.' using errcode = 'KB070';
  end if;
  new.place := btrim(new.place);
  if new.place_kind <> 'place' then new.place := '';
  elsif new.place = '' then raise exception 'Say where it is, or choose “No place”.' using errcode = 'KB070'; end if;
  new.title := btrim(new.title); new.note := btrim(new.note); new.question := btrim(new.question);
  if new.question = '' then new.question_must := false; end if;
  return new;
end; $$;
drop trigger if exists trg_booking_link_check on public.booking_links;
create trigger trg_booking_link_check before insert or update on public.booking_links for each row execute function public.booking_link_check();

-- An account that's disconnected closes the links its calendars count for; one that comes back opens them, and has its bookings again. So
-- its provider and address are written down before it goes. Never in the way of either.
create or replace function public.book_account_goes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(old.account_email, '') <> '' then
    update public.booking_links set account_provider = old.provider, account_email = old.account_email where connection_id = old.id and user_id = old.user_id;
    update public.bookings set account_provider = old.provider, account_email = old.account_email where connection_id = old.id and user_id = old.user_id;
  end if;
  return old;
exception when others then
  raise warning 'book_account_goes skipped: %', sqlerrm; return old;
end; $$;
drop trigger if exists trg_book_account_goes on public.calendar_connections;
create trigger trg_book_account_goes before delete on public.calendar_connections for each row execute function public.book_account_goes();
create or replace function public.book_account() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    update public.booking_links l set trouble = 'gone' where l.user_id = old.user_id and l.trouble is distinct from 'gone' and public.book_lost(l.user_id, l.busy);
  elsif tg_op = 'UPDATE' then
    -- (its owner has been at Google or Outlook again and said what Kanbo may do: whether events can be added is open again)
    update public.booking_links l set trouble = null, trouble_at = null where l.user_id = new.user_id and l.connection_id = new.id and l.trouble = 'writing';
  else
    if coalesce(new.account_email, '') <> '' then
      update public.booking_links l set connection_id = new.id, account_provider = null, account_email = null, trouble = case when l.trouble = 'gone' then 'gone' end
       where l.user_id = new.user_id and l.connection_id is null and l.account_provider = new.provider and lower(l.account_email) = lower(new.account_email);
      update public.bookings b set connection_id = new.id, account_provider = null, account_email = null, checked_at = null
       where b.user_id = new.user_id and b.connection_id is null and b.account_provider = new.provider and lower(b.account_email) = lower(new.account_email);
    end if;
    update public.booking_links l set busy = public.book_busy(l.user_id, l.busy),
           trouble = case when public.book_lost(l.user_id, public.book_busy(l.user_id, l.busy)) then 'gone' when l.trouble = 'gone' then null else l.trouble end
     where l.user_id = new.user_id and public.book_lost(l.user_id, l.busy);
  end if;
  return null;
exception when others then
  raise warning 'book_account skipped: %', sqlerrm; return null;
end; $$;
drop trigger if exists trg_book_account on public.calendar_connections;
create trigger trg_book_account after insert or delete or update of scope on public.calendar_connections for each row execute function public.book_account();

-- ---------- 3. what the server asks (service role only) ----------
-- Is a time taken by this row? A hold is for three minutes, and for ten when nobody knows whether its event was made.
create or replace function public.book_live(p_state text, p_unsure boolean, p_touched timestamptz) returns boolean
language sql stable set search_path = pg_catalog as $$ select p_state = 'booked' or (p_state = 'held' and p_touched > now() - case when p_unsure then interval '10 minutes' else interval '3 minutes' end); $$;
-- Has its event to be looked up? A hold nobody knows about, or that was never finished (the function was stopped halfway). Not with every visitor.
create or replace function public.book_open(p_state text, p_unsure boolean, p_touched timestamptz, p_checked timestamptz) returns boolean
language sql stable set search_path = pg_catalog as $$
  select p_state = 'held' and (p_unsure or p_touched <= now() - interval '3 minutes')
     and (p_checked is null or p_checked < now() - case when p_touched > now() - interval '1 hour' then interval '20 seconds' else interval '10 minutes' end);
$$;

-- Takes this link bookings now? 'ok', or 'off', 'ended', 'used'.
create or replace function public.book_state(l public.booking_links, p_except uuid default null) returns text
language plpgsql security definer stable set search_path = public as $$
declare fine boolean; shut boolean := false;
begin
  select p.approved is not false and p.suspended is not true into fine from public.profiles p where p.id = l.user_id;
  if to_regprocedure('public.door_newcomer(uuid)') is not null then execute 'select public.door_newcomer($1)' into shut using l.user_id; end if;
  if not l.is_on or not coalesce(fine, true) or shut or l.connection_id is null or public.book_lost(l.user_id, l.busy) then return 'off'; end if;
  -- (an event was refused: nobody can book for an hour, or until its owner has changed something)
  if l.trouble in ('call', 'writing') and l.trouble_at > now() - interval '1 hour' and p_except is null then return 'off'; end if;
  if l.one_use and exists (select 1 from public.bookings b where b.link_id = l.id and b.id is distinct from p_except
                             and public.book_live(b.state, b.unsure, b.touched_at) and (b.moves is null or b.moves is distinct from p_except)) then return 'used'; end if;
  if l.until is not null and (now() at time zone l.zone)::date > l.until then return 'ended'; end if;
  if l.kind = 'once' and not exists (select 1 from jsonb_array_elements(l.offers) o where (o ->> 'end')::timestamptz > now()) then return 'ended'; end if;
  return 'ok';
end; $$;

-- A link by its address, with whose it is, and whether there are holds to look up; or by its id, for somebody who has booked already.
create or replace function public.book_page(p_code text default null, p_link uuid default null, p_except uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select to_jsonb(l) || jsonb_build_object('state', public.book_state(l, p_except),
           'open', exists (select 1 from public.bookings b where b.link_id = l.id and b.connection_id is not null and public.book_open(b.state, b.unsure, b.touched_at, b.checked_at)), 'owner', jsonb_build_object(
           'name', coalesce(nullif(btrim(left(p.first_name, 60)), ''), ''), 'photo', case when p.avatar_url ~ '^https://' then p.avatar_url end))
    from public.booking_links l left join public.profiles p on p.id = l.user_id
   where (p_code is not null and l.code = lower(p_code)) or (p_link is not null and l.id = p_link);
$$;

-- What's been taken between two moments. `live`: every meeting of its owner's, over all their links, where it was last seen. `fresh`:
-- just now, so a calendar may not show it yet; of any other that no calendar shows, the function asks where it is. `taken`: how many this
-- link has on a day.
create or replace function public.book_taken(p_link uuid, p_from timestamptz, p_to timestamptz, p_except uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select jsonb_build_object(
    'live', coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'start', b.starts_at, 'end', b.ends_at, 'fresh', b.touched_at > now() - interval '10 minutes', 'leaving', b.leaving is not null)), '[]'::jsonb),
    'taken', coalesce(jsonb_agg(b.starts_at) filter (where b.link_id = l.id), '[]'::jsonb))
    from public.booking_links l join public.bookings b on b.user_id = l.user_id
   where l.id = p_link and b.ends_at > p_from and b.starts_at < p_to and b.id is distinct from p_except
     and (p_except is null or b.moves is distinct from p_except)                     -- (nor where that one is on its way to: book_hold says so)
     and public.book_live(b.state, b.unsure, b.touched_at);
$$;

-- What's half a year old: who it was, what they wrote, and the Inbox lines that say so. That there was a booking stays.
create or replace function public.book_forget(p_user uuid default null) returns integer
language sql security definer set search_path = public as $$
  with old as (
    update public.bookings set guest_name = '', guest_email = '', guest_key = '', guest_zone = '', note = '', answer = '', reason = '', guest_reason = ''
     where ends_at < now() - interval '180 days' and (guest_email <> '' or guest_key <> '') and (p_user is null or user_id = p_user) returning id),
  told as (delete from public.activity a using old where a.kind = 'booking' and a.meta ->> 'booking_id' = old.id::text)
  select count(*)::int from old;
$$;

-- How many emails about bookings an address has had in a day: each booking, move and cancellation is one.
create or replace function public.book_mails(p_key text) returns integer
language sql security definer stable set search_path = public as $$
  select count(*)::int from public.bookings b, unnest(b.mails) m where b.guest_key = p_key and p_key <> '' and m > now() - interval '1 day';
$$;
create or replace function public.book_mailed(p timestamptz[]) returns timestamptz[]
language sql stable set search_path = pg_catalog as $$ select array(select m from unnest(p) m where m > now() - interval '1 day') || now(); $$;

-- Holds a time while its event is made: {"id": …}, or {"no": …} with why: off, ended, used (the link), taken (the time),
-- full (the day), many (this address, or the link, today), often (moved as often as it can be), busy (this booking is being
-- moved already), mine (this very booking was asked for before: book_mine says how it went).
create or replace function public.book_hold(p_link uuid, p_start timestamptz, p_end timestamptz, p_day_from timestamptz, p_day_to timestamptz, p_guest jsonb, p_moves uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.booking_links; was public.bookings; st text; made uuid; g text;
begin
  select * into l from public.booking_links where id = p_link;
  if not found then return '{"no": "off"}'; end if;
  perform pg_advisory_xact_lock(hashtext('kanbo-book'), hashtext(l.user_id::text));
  select * into l from public.booking_links where id = p_link;                       -- (as it is now that it's our turn)
  if not found then return '{"no": "off"}'; end if;
  if p_start <= now() or p_end <= p_start then return '{"no": "taken"}'; end if;
  -- (an older hold isn't taken away here: its event may be there. The function looks, see book_holds. What can't be looked up any more goes)
  delete from public.bookings where user_id = l.user_id and state = 'held' and touched_at <= now() - interval '10 minutes' and (connection_id is null or ends_at < now());
  perform public.book_forget(l.user_id);
  if p_moves is null and exists (select 1 from public.bookings where secret = p_guest ->> 'secret') then return '{"no": "mine"}'; end if;

  if p_moves is not null then
    select * into was from public.bookings where id = p_moves and link_id = l.id and state = 'booked';
    if not found then return '{"no": "gone"}'; end if;
    if was.moved >= 3 then return '{"no": "often"}'; end if;
    -- (somebody has cancelled it since the function looked)
    if was.leaving is not null then return '{"no": "busy"}'; end if;
    if exists (select 1 from public.bookings b where b.moves = p_moves and public.book_live(b.state, b.unsure, b.touched_at)) then return '{"no": "busy"}'; end if;
  end if;
  st := public.book_state(l, p_moves);
  if st <> 'ok' then return jsonb_build_object('no', st); end if;

  g := case when p_moves is null then public.book_address(p_guest ->> 'email') else was.guest_key end;
  perform pg_advisory_xact_lock(hashtext('kanbo-book-guest'), hashtext(g));
  if public.book_mails(g) >= 6 then return '{"no": "many"}'; end if;
  if p_moves is null then
    if (select count(*) from public.bookings where guest_key = g and moves is null and created_at > now() - interval '1 day') >= 3 then return '{"no": "many"}'; end if;
    if (select count(*) from public.bookings where link_id = l.id and moves is null and created_at > now() - interval '1 day') >= 50 then return '{"no": "many"}'; end if;
  end if;

  if exists (select 1 from public.bookings b where b.user_id = l.user_id and b.id is distinct from p_moves and public.book_live(b.state, b.unsure, b.touched_at)
               and b.ends_at > p_start - make_interval(mins => l.gap_before) and b.starts_at < p_end + make_interval(mins => l.gap_after)) then return '{"no": "taken"}'; end if;
  if l.day_max is not null and (select count(*) from public.bookings b where b.link_id = l.id and b.id is distinct from p_moves and public.book_live(b.state, b.unsure, b.touched_at)
                                   and b.starts_at >= p_day_from and b.starts_at < p_day_to) >= l.day_max then return '{"no": "full"}'; end if;

  insert into public.bookings (user_id, link_id, secret, title, zone, starts_at, ends_at, guest_name, guest_email, guest_key, guest_zone, note, question, answer, place, connection_id, calendar_id, moves)
  values (l.user_id, l.id, case when p_moves is null then p_guest ->> 'secret' end, l.title, l.zone, p_start, p_end,
          case when p_moves is null then coalesce(p_guest ->> 'name', '') else '' end, case when p_moves is null then lower(btrim(p_guest ->> 'email')) else '' end, case when p_moves is null then g else '' end,
          coalesce(p_guest ->> 'zone', ''), case when p_moves is null then coalesce(p_guest ->> 'note', '') else '' end, case when p_moves is null then l.question else '' end,
          case when p_moves is null then coalesce(p_guest ->> 'answer', '') else '' end, l.place, l.connection_id, l.calendar_id, p_moves)
  returning id into made;
  return jsonb_build_object('id', made);
end; $$;

-- A moment in words, in this zone. The zone is named unless it's `p_own`, where whoever reads it is.
create or replace function public.book_when(p_at timestamptz, p_zone text, p_own text) returns text
language sql stable set search_path = pg_catalog as $$
  select to_char(p_at at time zone p_zone, 'FMDy FMDD FMMon, HH24:MI') || case when p_zone = p_own then '' else ' (' || case
    when p_zone in ('UTC', 'GMT', 'Etc/UTC', 'Etc/GMT') then 'UTC'
    when p_zone ~ '^Etc/GMT[+-][0-9]+$' then 'UTC' || translate(substr(p_zone, 8), '+-', '−+')                -- (they count the other way round)
    else replace(regexp_replace(p_zone, '^.*/', ''), '_', ' ') || ' time' end || ')' end;
$$;
-- A line in its owner's Inbox: Google and Outlook write to the guests of an event, not to whoever's calendar it's in. It never stops a
-- booking. The words are for the morning email; the page says the time where its reader is, from the moment beside them. Why is what the
-- guest wrote, as long as they want to cancel.
create or replace function public.book_tell(p_id uuid, p_what text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings; own text; w text; who text; why text;
begin
  select * into b from public.bookings where id = p_id;
  if not found then return; end if;
  why := left(b.guest_reason, 200);
  select nullif(to_jsonb(p) -> 'notify_prefs' ->> 'timezone', '') into own from public.profiles p where p.id = b.user_id;
  w := public.book_when(b.starts_at, b.zone, own);
  who := case when char_length(b.guest_name) > 40 then left(b.guest_name, 39) || '…' else b.guest_name end;
  insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
  values (b.user_id, null, b.title, 'booking', who || case p_what when 'booked' then ' booked ' || w when 'moved' then ' moved it to ' || w
            when 'trying' then ' wants to cancel ' || w || '. Your calendar didn’t say that it’s gone, so it’s still on. Kanbo will try again, or delete it there yourself.' || case when why <> '' then ' They wrote: ' || why else '' end
            when 'repeats' then ' wants to cancel ' || w || '. It’s a repeating meeting now, which Kanbo leaves to you: delete that day in your calendar.' || case when why <> '' then ' They wrote: ' || why else '' end
            when 'kept' then ' wants to keep ' || w || ' after all.'
            when 'wants' then ' wants to cancel ' || w || '. Kanbo can’t change your calendar just now: delete it there.' || case when why <> '' then ' They wrote: ' || why else '' end
            else ' cancelled ' || w || case when why <> '' then ': ' || why else '' end end,
          jsonb_build_object('booking_id', b.id, 'event', p_what, 'at', to_char(b.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'who', who) || case when why <> '' then jsonb_build_object('why', why) else '{}'::jsonb end);
exception when others then
  raise warning 'book_tell skipped: %', sqlerrm;
end; $$;

-- The event is there: the time is theirs. Asked twice (the first answer was lost) it's true twice. False: the hold was over and somebody
-- else has had the time since (or the one booking there is).
create or replace function public.book_done(p_id uuid, p_ref text, p_join text default '') returns boolean
language plpgsql security definer set search_path = public as $$
declare h public.bookings;
begin
  select * into h from public.bookings where id = p_id and state = 'held' for update;
  if not found then return exists (select 1 from public.bookings where state = 'booked' and ((id = p_id and event_ref = p_ref) or via = p_id)); end if;
  if not public.book_live(h.state, h.unsure, h.touched_at) and exists (select 1 from public.bookings b left join public.booking_links l on l.id = b.link_id
       where b.user_id = h.user_id and b.id <> h.id and b.id is distinct from h.moves and b.moves is null and b.touched_at > h.touched_at and public.book_live(b.state, b.unsure, b.touched_at)
         and ((b.starts_at < h.ends_at and b.ends_at > h.starts_at) or (h.moves is null and l.one_use and b.link_id = h.link_id))) then return false; end if;
  if h.moves is null then
    update public.bookings set state = 'booked', unsure = false, checked_at = null, event_ref = p_ref, join_url = coalesce(p_join, ''), mails = public.book_mailed(mails), touched_at = now() where id = p_id;
    -- (so this calendar does take events)
    update public.booking_links set trouble = null, trouble_at = null where user_id = h.user_id and connection_id = h.connection_id and calendar_id = h.calendar_id and trouble = 'writing';
    perform public.book_tell(p_id, 'booked');
    return true;
  end if;
  delete from public.bookings where id = p_id;
  update public.bookings set starts_at = h.starts_at, ends_at = h.ends_at, zone = h.zone, guest_zone = coalesce(nullif(h.guest_zone, ''), guest_zone), moved = moved + 1, via = p_id, mails = public.book_mailed(mails), event_ref = coalesce(nullif(p_ref, ''), event_ref),
         leaving = null, going_at = null, wants_out = null, reason = '', guest_reason = '',   -- (as with any other time: book_at)
         join_url = coalesce(nullif(p_join, ''), join_url), touched_at = now() where id = h.moves and state = 'booked';
  if not found then return false; end if;
  perform public.book_tell(h.moves, 'moved');
  return true;
end; $$;
-- The event couldn't be made, or has just been taken back: the time is free again, and nobody was ever booked (also when that had been
-- written down, and only the answer was lost). p_held: only if it's still held, for one that was looked up and isn't there.
create or replace function public.book_release(p_id uuid, p_held boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.bookings where id = p_id and (state = 'held' or (not p_held and state = 'booked' and moved = 0 and created_at > now() - interval '10 minutes'));
  if found then delete from public.activity where kind = 'booking' and meta ->> 'booking_id' = p_id::text; end if;
end; $$;

-- The calendars of an account that Kanbo knows of: where to look for an event its owner has put in another one.
create or replace function public.book_cals(p_link uuid, p_connection uuid) returns jsonb
language sql security definer stable set search_path = public as $$
  select coalesce(jsonb_agg(distinct x.cal) filter (where x.cal <> ''), '[]'::jsonb) from (
    select b ->> 'calendar' as cal from public.booking_links l, jsonb_array_elements(l.busy) b where l.id = p_link and b ->> 'connection' = p_connection::text
    union all select l.calendar_id from public.booking_links l where l.id = p_link and l.connection_id = p_connection
    union all select s ->> 'id' from public.calendar_connections c, jsonb_array_elements(case when jsonb_typeof(c.selected_calendars) = 'array' then c.selected_calendars else '[]'::jsonb end) s where c.id = p_connection) x;
$$;

-- No answer came: the event may be there or not. The time stays held a while longer, and the event is looked up (book_holds).
create or replace function public.book_unsure(p_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.bookings set unsure = true, touched_at = now(), checked_at = now() where id = p_id and state = 'held';
$$;
-- The holds whose event has to be looked up: of a link, of somebody, of a guest (by their own link), or those that move a booking. They're
-- marked as looked at, so that two visitors don't both do it; a guest who asks about their own isn't kept waiting for that.
create or replace function public.book_holds(p_link uuid default null, p_user uuid default null, p_secret text default null, p_booking uuid default null) returns jsonb
language sql security definer set search_path = public as $$
  with due as (
    update public.bookings b set checked_at = now()
     where b.id in (select x.id from public.bookings x where x.state = 'held' and x.connection_id is not null and x.ends_at > now() - interval '1 day'
                       and (((x.link_id = p_link or x.user_id = p_user) and public.book_open(x.state, x.unsure, x.touched_at, x.checked_at))
                         or ((x.secret = p_secret or x.moves = p_booking) and public.book_open(x.state, x.unsure, x.touched_at, null)))
                     order by x.touched_at limit 12 for update skip locked)
    returning b.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'user_id', d.user_id, 'starts_at', d.starts_at, 'ends_at', d.ends_at, 'connection_id', d.connection_id, 'calendar_id', d.calendar_id,
           'age', extract(epoch from now() - d.touched_at)::int,
           'moves', (select jsonb_build_object('id', w.id, 'connection_id', w.connection_id, 'calendar_id', w.calendar_id, 'event_ref', w.event_ref, 'zone', w.zone, 'starts_at', w.starts_at, 'series', w.series, 'day_at', w.day_at, 'cals', public.book_cals(w.link_id, w.connection_id))
                       from public.bookings w where w.id = d.moves and w.state = 'booked'), 'moving', d.moves is not null)), '[]'::jsonb)
    from due d;
$$;

-- How a booking went that somebody asks for again, by the key their page made up for it (which is their own link): held, unsure (look it
-- up: book_holds), booked, cancelled, or null when there's none.
create or replace function public.book_mine(p_secret text) returns text
language sql security definer stable set search_path = public as $$
  select case when public.book_open(state, unsure, touched_at, null) then 'unsure' else state end from public.bookings where secret = p_secret;
$$;

-- Bookings to come that the calendar hasn't been asked about for ten minutes: of a link, or of somebody.
create or replace function public.book_due(p_link uuid default null, p_user uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select coalesce(jsonb_agg(x.r), '[]'::jsonb) from (
    select jsonb_build_object('id', b.id, 'user_id', b.user_id, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'connection_id', b.connection_id, 'calendar_id', b.calendar_id, 'event_ref', b.event_ref, 'unseen', b.unseen, 'nowhere_at', b.nowhere_at,
                              'leaving', b.leaving, 'reason', b.reason, 'guest_reason', b.guest_reason, 'series', b.series, 'day_at', b.day_at, 'fresh', b.touched_at > now() - interval '10 minutes',
                              'zone', b.zone, 'cals', public.book_cals(b.link_id, b.connection_id)) as r
      from public.bookings b
     where b.state = 'booked' and b.ends_at > now() and b.connection_id is not null and b.event_ref is not null and (b.checked_at is null or b.checked_at < now() - interval '10 minutes')
       and (b.link_id = p_link or b.user_id = p_user)
     order by b.leaving is null, b.starts_at limit 500) x;
$$;
-- Where the calendar has it now. p_was: where it was when that was asked, so that a move in between isn't written over; p_ref: the event that
-- was asked about, which another may have taken the place of (book_follow). p_unseen: it couldn't be found anywhere, or could (null: that
-- can't be said). p_nowhere: it's there by its id, and in none of the calendars. p_series: it repeats, and p_day is its day, the first of
-- them or not ('': it doesn't; null: that can't be said).
-- At another time, whoever wanted to cancel it wanted that of another meeting: their wish is over.
create or replace function public.book_at(p_id uuid, p_was timestamptz, p_start timestamptz, p_end timestamptz, p_calendar text default null, p_unseen boolean default null, p_nowhere boolean default false,
                                          p_ref text default null, p_series text default null, p_day timestamptz default null) returns void
language sql security definer set search_path = public as $$
  update public.bookings b set starts_at = p_start, ends_at = p_end, calendar_id = coalesce(p_calendar, calendar_id), unseen = coalesce(p_unseen, unseen),
         nowhere_at = case when p_unseen is null then nowhere_at when p_nowhere then coalesce(nowhere_at, now()) end, checked_at = now(),
         series = case when p_series is null then series else nullif(p_series, '') end, day_at = case when p_series is null then day_at when p_series <> '' then p_day end,
         leaving = case when not x.over then leaving end, going_at = case when not x.over then going_at end, wants_out = case when not x.over then wants_out end,
         reason = case when x.over then '' else reason end, guest_reason = case when x.over then '' else guest_reason end
    from (select p_start <> c.starts_at or p_end <> c.ends_at as over from public.bookings c where c.id = p_id) x
   where b.id = p_id and b.state = 'booked' and b.starts_at = p_was and (p_ref is null or b.event_ref = p_ref);
$$;
-- Kanbo's own calendar page has put a copy of an event in another calendar, and takes the old one away now: the booking that was the old one
-- (p_ref) is the copy, for this person and in an account of theirs. p_join: the copy's call, which is a new one. p_series, p_day: as in
-- book_at, for one day of a series that's a meeting by itself now, and for the way back from that, when the old one wouldn't go.
create or replace function public.book_follow(p_user uuid, p_booking uuid, p_ref text, p_to_connection uuid, p_to_calendar text, p_to_ref text, p_join text default '',
                                              p_series text default null, p_day timestamptz default null) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_ref, '') = '' or coalesce(p_to_ref, '') = '' or coalesce(p_to_calendar, '') = '' or not exists (select 1 from public.calendar_connections c where c.id = p_to_connection and c.user_id = p_user) then return false; end if;
  update public.bookings b set connection_id = p_to_connection, calendar_id = p_to_calendar, event_ref = p_to_ref, account_provider = null, account_email = null, checked_at = null, unseen = false, nowhere_at = null,
         join_url = case when b.join_url = '' then '' else coalesce(nullif(p_join, ''), b.join_url) end, touched_at = now(),
         series = case when p_series is null then b.series else nullif(p_series, '') end, day_at = case when p_series is null then b.day_at when p_series <> '' then p_day end
   where b.id = p_booking and b.user_id = p_user and b.state = 'booked' and b.event_ref = p_ref;
  return found;
end; $$;

-- The picture of whoever a link is, or a booking is with: its address has their account in it, so the function hands it out instead.
create or replace function public.book_photo(p_code text default null, p_booking uuid default null) returns text
language sql security definer stable set search_path = public as $$
  select p.avatar_url from public.profiles p
   where p.id = coalesce((select l.user_id from public.booking_links l where l.code = lower(p_code)), (select b.user_id from public.bookings b where b.id = p_booking and b.state <> 'held'));
$$;

-- One booking: by the guest's own link, or its owner's by its id. With its link as it is now (book_page), if that's still there.
create or replace function public.book_see(p_secret text default null, p_id uuid default null, p_user uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select to_jsonb(b) - 'secret' - 'guest_key' || jsonb_build_object('link', public.book_page(null, b.link_id, b.id), 'cals', public.book_cals(b.link_id, b.connection_id),
           'open', exists (select 1 from public.bookings h where h.moves = b.id and public.book_open(h.state, h.unsure, h.touched_at, null)), 'owner', jsonb_build_object(
           'name', coalesce(nullif(btrim(left(p.first_name, 60)), ''), ''), 'photo', case when p.avatar_url ~ '^https://' then p.avatar_url end))
    from public.bookings b left join public.profiles p on p.id = b.user_id
   where b.state <> 'held' and ((p_secret is not null and b.secret = p_secret) or (p_id is not null and b.id = p_id and b.user_id = p_user));
$$;

-- It's out of the calendar. Whoever wanted that here cancelled it, and nobody did: then its owner has, in the calendar itself. Of a guest's
-- the owner hears. p_ref: the event that's gone; if the booking is another one by now (book_follow) it stands. False: it wasn't cancelled.
create or replace function public.book_cancel(p_id uuid, p_ref text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  update public.bookings set state = 'cancelled', cancelled_by = coalesce(leaving, 'owner'), leaving = null, going_at = null, wants_out = null, mails = public.book_mailed(mails), touched_at = now()
   where id = p_id and state = 'booked' and (p_ref is null or event_ref = p_ref) returning cancelled_by into who;
  if not found then return exists (select 1 from public.bookings where id = p_id and state = 'cancelled'); end if;
  if who <> 'owner' then perform public.book_tell(p_id, 'cancelled'); end if;
  return true;
end; $$;
-- Somebody wants it cancelled: that's kept before the calendar is asked, and nobody is told anything yet. Whoever joins the other's wish makes
-- it both's. p_was: when it is, as they saw it. Null: it's at another time by now, or cancelled. Else what there is to know of it now, as with book_stays.
create or replace function public.book_leave(p_id uuid, p_was timestamptz, p_by text, p_why text default '') returns jsonb
language sql security definer set search_path = public as $$
  update public.bookings set leaving = case when coalesce(leaving, p_by) = p_by then p_by else 'both' end,
         reason = case when p_by = 'owner' then coalesce(nullif(left(p_why, 500), ''), reason) else reason end, guest_reason = case when p_by = 'guest' then coalesce(nullif(left(p_why, 500), ''), guest_reason) else guest_reason end
   where id = p_id and state = 'booked' and starts_at = p_was
  returning jsonb_build_object('leaving', leaving, 'wants_out', wants_out, 'reason', reason, 'guest_reason', guest_reason);
$$;
-- A look is about to take it out: may it? Not when that's been taken back or it's been moved since, or when another look is at it.
create or replace function public.book_go(p_id uuid, p_was timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.bookings set going_at = now() where id = p_id and state = 'booked' and leaving is not null and starts_at = p_was and (going_at is null or going_at < now() - interval '1 minute');
  return found;
end; $$;
-- It's still there, or that can't be told. 'trying': it's tried again with the next look. 'wants': it can't be done from here, so the guest's
-- wish is its owner's to see to; their own stays. 'repeats': it's one day of a series now, of which nothing is done from here. The owner hears
-- what the guest wants, unless they've been told as much already. p_going, from the look that asked the calendar (book_go): it may have been
-- done all the same, and then the wish stays whose it is until that's known; or it's there for certain. Null, from any other look: as it
-- was.
create or replace function public.book_stays(p_id uuid, p_what text, p_going boolean default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.bookings; news boolean; open boolean; steps constant text[] := array['trying', 'wants', 'repeats'];
begin
  select * into b from public.bookings where id = p_id and state = 'booked' for update;
  if not found then return '{}'; end if;
  open := coalesce(p_going, b.going_at is not null) and p_what <> 'repeats';
  news := b.leaving in ('guest', 'both') and array_position(steps, p_what) > coalesce(array_position(steps, b.wants_out), 0);
  update public.bookings set going_at = case when p_going then now() when open then going_at end, checked_at = now(), wants_out = case when news then p_what else wants_out end,
         leaving = case when p_what = 'trying' or open then leaving when p_what = 'wants' and leaving in ('owner', 'both') then 'owner' end, reason = case when p_what = 'repeats' then '' else reason end
   where id = p_id returning * into b;
  if news then perform public.book_tell(p_id, p_what); end if;
  return jsonb_build_object('leaving', b.leaving, 'wants_out', b.wants_out, 'reason', b.reason, 'guest_reason', b.guest_reason);
end; $$;
-- Whoever wanted to cancel it keeps it after all; the other's wish stands. Of a guest's its owner hears, if they've been told that they wanted
-- to. False: too late for now, since the calendar is being asked at this moment; or it was, and it may be gone: until it's been seen there
-- since (p_there).
create or replace function public.book_keep(p_id uuid, p_by text, p_there boolean default false) returns boolean
language plpgsql security definer set search_path = public as $$
declare b public.bookings;
begin
  select * into b from public.bookings where id = p_id and state = 'booked' and (leaving in (p_by, 'both') or (p_by = 'guest' and wants_out is not null)) for update;
  if not found then return true; end if;
  if b.going_at > now() - interval '1 minute' or (b.going_at is not null and not p_there) then return false; end if;
  update public.bookings set leaving = case when leaving = 'both' then case p_by when 'guest' then 'owner' else 'guest' end when leaving <> p_by then leaving end, going_at = null,
         reason = case when p_by = 'owner' then '' else reason end, guest_reason = case when p_by = 'guest' then '' else guest_reason end, wants_out = case when p_by = 'owner' then wants_out end
   where id = p_id;
  if p_by = 'guest' and b.wants_out is not null then perform public.book_tell(p_id, 'kept'); end if;
  return true;
end; $$;

-- Why the link takes no bookings, for its owner's list; null once it does again. p_missing: which of the calendars that count as busy can't
-- be seen in their account, [{connection, calendar}]. That an event was refused ('writing', 'call') isn't forgotten for an hour because
-- times can be read: its owner saves the link, or an event was really made (book_done). Of that they hear in the Inbox, for each link once
-- a day, since it's they who have to do something.
create or replace function public.book_trouble(p_link uuid, p_what text, p_missing jsonb default '[]'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l public.booking_links; what text := p_what; cal text;
begin
  select * into l from public.booking_links where id = p_link for update;
  if not found then return; end if;
  if public.book_lost(l.user_id, l.busy) then what := 'gone';
  elsif l.trouble in ('writing', 'call') and l.trouble_at > now() - interval '1 hour' and coalesce(p_what, '') not in ('writing', 'call') then what := l.trouble; end if;
  update public.booking_links set trouble = what, trouble_at = case when p_what in ('writing', 'call') then now() when what in ('writing', 'call') then l.trouble_at end,
         busy = coalesce((select jsonb_agg(case when p_missing @> jsonb_build_array(jsonb_build_object('connection', b -> 'connection', 'calendar', b -> 'calendar')) then b || '{"missing": true}' else b - 'missing' end order by i)
                            from jsonb_array_elements(l.busy) with ordinality x(b, i)), '[]'::jsonb),
         told_at = case when p_what in ('writing', 'call') and what = p_what and coalesce(l.told_at < now() - interval '1 day', true) then now() else l.told_at end
   where id = p_link;
  if p_what in ('writing', 'call') and what = p_what and coalesce(l.told_at < now() - interval '1 day', true) then
    select left(coalesce((select s ->> 'name' from jsonb_array_elements(case when jsonb_typeof(c.selected_calendars) = 'array' then c.selected_calendars else '[]'::jsonb end) s where s ->> 'id' = l.calendar_id limit 1), nullif(c.account_email, ''), 'Your calendar'), 60)
      into cal from public.calendar_connections c where c.id = l.connection_id;
    begin
    insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
    values (l.user_id, null, l.title, 'booking', 'No bookings for an hour: ' || coalesce(cal, 'your calendar') || case what when 'call' then ' can’t make a video call. Open the link and choose a place, or none.'
              else ' didn’t take a meeting from Kanbo. Let Kanbo change it in Settings, under Calendar, or open the link and choose another one.' end, jsonb_build_object('link_id', l.id, 'event', 'closed'));
    exception when others then raise warning 'book_trouble: not told: %', sqlerrm; end;
  end if;
end; $$;

-- ---------- 4. the Inbox's count ----------
-- As 0065 has it, and bookings with it. Only where 0065 has been run: what's read from there is of no use without it.
do $inbox$ begin
  if to_regprocedure('public.inbox_unread_for(uuid)') is null then return; end if;
  execute $new$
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
                  when a.kind in ('integration', 'email_dropped', 'booking') then true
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
$new$;
  -- (0069 has a word in it too: what's in a closed CRM isn't counted)
  if to_regprocedure('public.paid_crm_attach()') is not null then perform public.paid_crm_attach(); end if;
end $inbox$;

do $grants$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
                                'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo',
                                'book_busy', 'book_lost', 'book_account', 'book_live', 'book_open', 'book_when', 'book_unsure', 'book_holds', 'book_stays', 'book_leave', 'book_account_goes', 'book_go', 'book_keep', 'book_follow') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  grant select, insert, update, delete on public.booking_links, public.bookings to service_role;
end $grants$;

insert into public.schema_migrations (version) values ('0070') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0070') as recorded,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('booking_links', 'bookings')) as own_rows_only,
--   (select count(*) = 5 and bool_and(coalesce(qual, with_check) like '%auth.uid()%') from pg_policies where schemaname = 'public' and tablename in ('booking_links', 'bookings')) as rules,
--   not has_table_privilege('authenticated', 'public.bookings', 'insert, update, delete') and not has_column_privilege('authenticated', 'public.bookings', 'secret', 'select')
--     and not has_table_privilege('anon', 'public.booking_links', 'select') and not has_table_privilege('anon', 'public.bookings', 'select') as server_writes_bookings,
--   exists (select 1 from pg_trigger t where t.tgrelid = 'public.booking_links'::regclass and t.tgname = 'trg_booking_link_check' and t.tgenabled in ('O', 'A'))
--     and exists (select 1 from pg_trigger t where t.tgrelid = 'public.calendar_connections'::regclass and t.tgname = 'trg_book_account' and t.tgenabled in ('O', 'A'))
--     and exists (select 1 from pg_trigger t where t.tgrelid = 'public.calendar_connections'::regclass and t.tgname = 'trg_book_account_goes' and t.tgenabled in ('O', 'A')) as checked,
--   not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.inbox_unread_for(uuid)') and p.prosrc not like '%''booking''%') as in_the_inbox_count,
--   (select count(*) = 35 and not bool_or(has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
--     where p.pronamespace = 'public'::regnamespace and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
--       'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo',
--       'book_busy', 'book_lost', 'book_account', 'book_live', 'book_open', 'book_when', 'book_unsure', 'book_holds', 'book_stays', 'book_leave', 'book_account_goes', 'book_go', 'book_keep', 'book_follow')) as server_only;
-- <<<<<<<<<< end of 0070_booking.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0064 as (
    select
      exists (select 1 from public.schema_migrations where version = '0064') as recorded,
      (select bool_and(c.relrowsecurity) and count(*) = 3 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('user_blocks', 'content_reports', 'user_agreements')) as rls_on,
      not has_table_privilege('authenticated', 'public.content_reports', 'select,insert,update,delete')
        and not has_table_privilege('authenticated', 'public.user_agreements', 'insert,update,delete')
        and not has_table_privilege('anon', 'public.user_blocks', 'select,insert,update,delete') as closed,
      (select count(*) = 6 from pg_trigger where not tgisinternal and tgname in ('trg_a_comment_by', 'trg_blocked_activity', 'trg_blocked_queue', 'trg_block_made', 'trg_comment_removed_by', 'trg_file_removed_by')) as gates_on,
      (to_regclass('public.crm_notices') is null or exists (select 1 from pg_trigger where tgname = 'crm_b_blocked')) as crm_gate_on,
      (select count(*) = 3 from pg_policies where policyname in ('owners and admins remove comments', 'owners and admins remove attachments', 'owners and admins remove task-files')) as admins_can_remove,
      exists (select 1 from public.profiles where is_admin and not coalesce(suspended, false)) as somebody_hears
  ),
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
  ),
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
  ),
  v0067 as (
    select
      exists (select 1 from public.schema_migrations where version = '0067') as recorded,
      (select count(*) = 2 from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgname in ('trg_before_user_0067', 'trg_after_user_0067'))
        and exists (select 1 from pg_trigger t where t.tgrelid = 'public.audit_events'::regclass and t.tgname = 'trg_audit_leaving') as at_the_deletion,
      (select min(t.tgname::text collate "C") = 'trg_before_user_0067' from pg_trigger t
        where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal and t.tgtype & 11 = 11) as before_the_others,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('account_leaving', 'leaving_names'))
        and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('account_leaving', 'leaving_names'))
        and not has_table_privilege('authenticated', 'public.account_leaving', 'select,insert,update,delete')
        and not has_table_privilege('authenticated', 'public.leaving_names', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.account_leaving', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.leaving_names', 'select,insert,update,delete') as closed,
      (select count(*) = 15 and bool_and(not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
         from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'leaving\_%' or p.proname like 'storage\_cleanup\_%' or p.proname in ('storage_in_use', 'before_user_delete_0067', 'after_user_delete_0067'))) as server_only,
      (select p.prosrc like '%old.user_id is distinct from auth.uid()%' from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'comment_author_from_profile') as comments_keep_their_writer,
      (select count(*) = 0 from public.storage_cleanup_next(0)) as files_queue
  ),
  v0068 as (
    select
      exists (select 1 from public.schema_migrations where version = '0068') as recorded,
      (select count(*) = 1 from public.door) as one_switch,
      (select bool_and(c.relrowsecurity) and count(*) = 8 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('door', 'door_people', 'door_came', 'door_invited', 'door_mails', 'door_notices', 'door_written', 'door_refused'))
        and not exists (select 1 from pg_policies where schemaname = 'public' and tablename like 'door%')
        and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name in ('door', 'door_people', 'door_came', 'door_invited', 'door_mails', 'door_notices', 'door_written', 'door_refused') and grantee in ('anon', 'authenticated', 'PUBLIC')) as closed,
      (select array_agg(p.proname::text order by p.proname) = array['door_open'] from pg_proc p where p.pronamespace = 'public'::regnamespace
        and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set')) and has_function_privilege('anon', p.oid, 'execute')) as one_public_question,
      (select array_agg(p.proname::text order by p.proname) = array['admin_door', 'admin_door_set', 'door_files_ok', 'door_knock', 'door_open', 'my_door'] from pg_proc p where p.pronamespace = 'public'::regnamespace
        and (p.proname like 'door\_%' or p.proname in ('my_door', 'admin_door', 'admin_door_set')) and has_function_privilege('authenticated', p.oid, 'execute')) as signed_in_only,
      (select count(*) = 12 from pg_trigger t where t.tgenabled in ('O', 'A') and (t.tgrelid, t.tgname) in (('public.workspace_members'::regclass, 'trg_door_ask'), ('public.workspaces'::regclass, 'trg_door_owner'), ('public.profiles'::regclass, 'trg_door_name'), ('public.profiles'::regclass, 'trg_door_profile'), ('auth.users'::regclass, 'on_auth_user_new_people'), ('public.profiles'::regclass, 'trg_profile_door'), ('public.profiles'::regclass, 'trg_door_approved'), ('public.profiles'::regclass, 'trg_door_suspended'),
        ('public.access_requests'::regclass, 'trg_door_request'), ('public.approved_domains'::regclass, 'trg_door_domain'), ('public.workspace_members'::regclass, 'trg_door_joined'), ('public.workspace_members'::regclass, 'trg_door_invite'))) as at_the_door,
      (select count(*) >= 10 from pg_trigger t where t.tgname like 'trg\_door\_guard%') and exists (select 1 from pg_trigger t where t.tgrelid = 'public.notify_queue'::regclass and t.tgname = 'trg_z_door_notice') as guards,
      (select bool_and((select count(*) from pg_trigger t where t.tgrelid = to_regclass('public.' || d.tbl) and t.tgname in ('trg_door_rows', 'trg_door_rows_grown') and t.tgenabled in ('O', 'A')) = 2)
        from public.door_tables() d where to_regclass('public.' || d.tbl) is not null) as how_much,
      (select count(*) = 16 from pg_policies where schemaname = 'public' and policyname in ('new people: add', 'new people: change') and permissive = 'RESTRICTIVE' and with_check like '%can_act()%') as only_once_approved,
      not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_accounts', 'admin_account_detail', 'admin_billing', 'admin_workspaces', 'admin_reports')
        and (p.prosrc ~ '(?<!left\()coalesce\((p|prof)\.(first_name|last_name),' or p.prosrc like '%else public.kanbo_person_name(r.reporter_id)%')) as short_names,
      exists (select 1 from pg_trigger t where t.tgrelid = 'storage.objects'::regclass and t.tgname = 'trg_door_file' and t.tgenabled in ('O', 'A')) as every_upload,
      exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'new people: files' and permissive = 'RESTRICTIVE') as files
  ),
  v0069 as (
    select
      exists (select 1 from public.schema_migrations where version = '0069') as recorded,
      (select count(*) = 1 from public.paid_crm) as one_switch,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('paid_crm', 'paid_crm_teams'))
        and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('paid_crm', 'paid_crm_teams'))
        and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name ~ '^paid_(crm|mkt)' and grantee in ('anon', 'authenticated', 'PUBLIC')) as closed,
      (select count(*) = 9 from information_schema.views where table_schema = 'public' and table_name like 'paid\_crm\_%') as open_teams_first,
      (select p.prosrc like '%public.crm_is_open(p_ws)%' from pg_proc p where p.oid = to_regprocedure('public.crm_role_of(uuid,uuid)')) as the_lock,
      (select bool_and(coalesce(public.paid_crm_place_ok(x.fn, x.becomes), true)) from public.paid_crm_places() x) as works_by_itself,
      (select count(*) = 2 from pg_trigger t where t.tgname = 'paid_crm_claim' and t.tgenabled = 'O') as off_at_once,
      (select count(*) = 2 from information_schema.columns where table_schema = 'public' and (table_name, column_name) in (('crm_settings', 'reopened_at'), ('crm_mailboxes', 'unread_since'))) as reads_first,
      not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team'))
        and has_function_privilege('anon', p.oid, 'execute')) as not_for_visitors,
      (select array_agg(p.proname::text order by p.proname) = array['admin_crm', 'admin_crm_paid', 'admin_crm_team', 'crm_ask', 'my_crm'] from pg_proc p where p.pronamespace = 'public'::regnamespace
        and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team')) and has_function_privilege('authenticated', p.oid, 'execute')) as signed_in_only
  ),
  v0070 as (
    select
      exists (select 1 from public.schema_migrations where version = '0070') as recorded,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('booking_links', 'bookings')) as own_rows_only,
      (select count(*) = 5 and bool_and(coalesce(qual, with_check) like '%auth.uid()%') from pg_policies where schemaname = 'public' and tablename in ('booking_links', 'bookings')) as rules,
      not has_table_privilege('authenticated', 'public.bookings', 'insert, update, delete') and not has_column_privilege('authenticated', 'public.bookings', 'secret', 'select')
        and not has_table_privilege('anon', 'public.booking_links', 'select') and not has_table_privilege('anon', 'public.bookings', 'select') as server_writes_bookings,
      exists (select 1 from pg_trigger t where t.tgrelid = 'public.booking_links'::regclass and t.tgname = 'trg_booking_link_check' and t.tgenabled in ('O', 'A'))
        and exists (select 1 from pg_trigger t where t.tgrelid = 'public.calendar_connections'::regclass and t.tgname = 'trg_book_account' and t.tgenabled in ('O', 'A'))
        and exists (select 1 from pg_trigger t where t.tgrelid = 'public.calendar_connections'::regclass and t.tgname = 'trg_book_account_goes' and t.tgenabled in ('O', 'A')) as checked,
      not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.inbox_unread_for(uuid)') and p.prosrc not like '%''booking''%') as in_the_inbox_count,
      (select count(*) = 35 and not bool_or(has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
          'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo',
          'book_busy', 'book_lost', 'book_account', 'book_live', 'book_open', 'book_when', 'book_unsure', 'book_holds', 'book_stays', 'book_leave', 'book_account_goes', 'book_go', 'book_keep', 'book_follow')) as server_only
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0064 v, jsonb_each(to_jsonb(v)) e) as "0064",
  (select bool_and(e.value = 'true'::jsonb) from v0065 v, jsonb_each(to_jsonb(v)) e) as "0065",
  (select bool_and(e.value = 'true'::jsonb) from v0066 v, jsonb_each(to_jsonb(v)) e) as "0066",
  (select bool_and(e.value = 'true'::jsonb) from v0067 v, jsonb_each(to_jsonb(v)) e) as "0067",
  (select bool_and(e.value = 'true'::jsonb) from v0068 v, jsonb_each(to_jsonb(v)) e) as "0068",
  (select bool_and(e.value = 'true'::jsonb) from v0069 v, jsonb_each(to_jsonb(v)) e) as "0069",
  (select bool_and(e.value = 'true'::jsonb) from v0070 v, jsonb_each(to_jsonb(v)) e) as "0070",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0064 ' || e.key as k from v0064 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0065 ' || e.key as k from v0065 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0066 ' || e.key as k from v0066 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0067 ' || e.key as k from v0067 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0068 ' || e.key as k from v0068 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0069 ' || e.key as k from v0069 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0070 ' || e.key as k from v0070 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
