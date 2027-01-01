-- ============================================================
-- KANBO — database updates 0064 to 0067 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0064_report_block.sql, 0065_phone_app.sql, 0066_getting_in.sql, 0067_leaving.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0064 0067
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
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0064 v, jsonb_each(to_jsonb(v)) e) as "0064",
  (select bool_and(e.value = 'true'::jsonb) from v0065 v, jsonb_each(to_jsonb(v)) e) as "0065",
  (select bool_and(e.value = 'true'::jsonb) from v0066 v, jsonb_each(to_jsonb(v)) e) as "0066",
  (select bool_and(e.value = 'true'::jsonb) from v0067 v, jsonb_each(to_jsonb(v)) e) as "0067",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0064 ' || e.key as k from v0064 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0065 ' || e.key as k from v0065 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0066 ' || e.key as k from v0066 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0067 ' || e.key as k from v0067 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
