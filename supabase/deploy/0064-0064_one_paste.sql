-- ============================================================
-- KANBO — database update 0064 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0064_report_block.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0064 0064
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
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0064 v, jsonb_each(to_jsonb(v)) e) as "0064",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0064 ' || e.key as k from v0064 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
