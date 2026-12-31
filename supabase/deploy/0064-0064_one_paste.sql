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
--      reporter chose. The person it's about isn't told.
--   2. Blocks (public.user_blocks): what someone says to you stops reaching you: their mentions, comments and
--      kudos, in the Inbox, by email and by push, in the CRM too. Work you share still does: tasks they assign to
--      you, approvals they ask you for. Only you can see who you've blocked.
--   3. A workspace's owner and admins can remove a comment or a file somebody else added to one of its tasks.
--      The workspace's history says who removed whose.
--   4. When someone agreed to the Terms and to AI (profiles.terms_version, ai_consent_version, and since when).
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
  when (new.kind in ('comment', 'mention', 'doc_mention', 'kudos') or (new.kind = 'update' and new.meta ->> 'event' = 'comment'))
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

-- Blocking someone also takes back what was waiting to be sent to you from them (held for the night, say).
create or replace function public.rb_block_made() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.notify_queue q where q.user_id = new.blocker_id and q.actor_id = new.blocked_id
     and q.sent_at is null and q.kind in ('comment', 'mention', 'kudos');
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

-- Internal: one email about a report, through the notice queue, exactly as written here. At most ten an hour each.
create or replace function public.rb_mail(p_user uuid, p_report uuid, p_subject text, p_lines text[], p_button text, p_path text)
returns void language plpgsql security definer set search_path = public as $$
declare
  site constant text := 'https://www.kanbo.co.uk';
  safe text[] := array(select replace(replace(replace(x, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') from unnest(p_lines) with ordinality u(x, n) order by n);
  head text := replace(replace(replace(p_subject, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
begin
  if (select count(*) from public.notify_queue q where q.user_id = p_user and q.event_key like 'report:%' and q.created_at > now() - interval '1 hour') >= 10 then return; end if;
  insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, title, payload)
  values (p_user, 'email', 'digest', 'report:' || p_report, 'report:' || p_report, left(p_subject, 500), jsonb_build_object(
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
declare r public.content_reports; what text; why text; u uuid;
begin
  select * into r from public.content_reports where id = p_report;
  what := case r.subject_type when 'person' then 'A person' when 'task' then 'A task' when 'comment' then 'A comment' when 'file' then 'A file'
    when 'project' then 'A project' when 'doc' then 'A document' when 'update' then 'A project update' when 'update_comment' then 'A comment on an update'
    when 'crm_record' then 'A record in the CRM' when 'crm_note' then 'A note in the CRM' when 'crm_comment' then 'A comment in the CRM'
    when 'crm_file' then 'A file in the CRM' when 'ai_answer' then 'An AI answer' else 'Something' end;
  why := case r.reason when 'rude' then 'Rude, hateful or bullying' when 'sexual' then 'Sexual or violent' when 'threat' then 'A threat, or someone could get hurt'
    when 'spam' then 'Spam or a scam' when 'private' then 'Shares something private' when 'wrong' then 'Wrong or misleading' else 'Something else' end;
  if r.workspace_id is not null and not r.only_kanbo then
    for u in select s.x from (select m.user_id as x from public.workspace_members m where m.workspace_id = r.workspace_id and m.status = 'active' and m.role in ('owner', 'admin')
                              union select w.owner_id from public.workspaces w where w.id = r.workspace_id) s
              where s.x is not null and s.x is distinct from r.reporter_id and s.x is distinct from r.subject_user loop
      insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
      values (u, null, what, 'report', why, jsonb_build_object('report_id', r.id, 'workspace_id', r.workspace_id));
      perform public.rb_mail(u, r.id, what || ' was reported in ' || r.workspace_name, array['Reason: ' || why, 'Open the report to see what it says, who reported it, and what you can do.'], 'Open the report', '/today?settings=reports&ws=' || r.workspace_id);
    end loop;
  end if;
  for u in select p.id from public.profiles p where p.is_admin and not coalesce(p.suspended, false) and p.id is distinct from r.reporter_id loop      -- (a report always reaches somebody)
    perform public.rb_mail(u, r.id, what || ' was reported' || case when r.workspace_name <> '' then ' in ' || r.workspace_name else '' end,
      array['Reason: ' || why, case when r.only_kanbo then 'Sent to Kanbo only: the workspace''s admins don''t see it.' else 'The workspace''s admins have it too.' end], 'Open the report', '/admin#reports');
  end loop;
exception when others then
  raise warning 'report %: not everyone was told (%)', p_report, sqlerrm;
end; $$;

-- Report something. What it says, whose it is and where are read here, never taken from the caller (an AI answer and
-- "something else" are only on their screen, so those come as p_text). The answer is the report's id.
create or replace function public.report_content(p_type text, p_id uuid, p_reason text, p_note text default null,
  p_only_kanbo boolean default false, p_workspace uuid default null, p_text text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); ws uuid; whose uuid; upd uuid; says text; place text; path text; was uuid; made uuid; ok boolean := false;
  told text := nullif(btrim(left(coalesce(p_note, ''), 2000)), '');
begin
  if me is null or not public.can_act() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_type = 'task' then
    select true, t.workspace_id, t.user_id, concat_ws(E'\n\n', t.title, nullif(btrim(t.description), '')), t.title, '/?task=' || t.id
      into ok, ws, whose, says, place, path from public.tasks t where t.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'comment' then
    select true, t.workspace_id, c.user_id, c.body, t.title, '/?task=' || t.id into ok, ws, whose, says, place, path
      from public.comments c join public.tasks t on t.id = c.task_id where c.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'file' then
    select true, t.workspace_id, a.user_id, a.name, t.title, '/?task=' || t.id into ok, ws, whose, says, place, path
      from public.attachments a join public.tasks t on t.id = a.task_id where a.id = p_id and public.can_see_task(t.id);
  elsif p_type = 'person' then
    if p_id is distinct from me and public.shares_workspace(p_id) then
      select true, m.workspace_id into ok, ws from public.workspace_members m
       where m.user_id = p_id and m.status = 'active' and public.is_member(m.workspace_id)
       order by (m.workspace_id is not distinct from p_workspace) desc, m.created_at limit 1;
      whose := p_id; says := '';
    end if;
  elsif p_type = 'project' then
    select true, p.workspace_id, p.user_id, concat_ws(E'\n\n', p.name, nullif(btrim(p.description), '')), p.name, '/p/' || p.id
      into ok, ws, whose, says, place, path from public.projects p where p.id = p_id and public.can_see_project(p.id);
  elsif p_type = 'doc' then
    select true, d.workspace_id, d.created_by, concat_ws(E'\n\n', nullif(d.title, ''), public.kanbo_doc_plain_text(d.body)), coalesce(nullif(d.title, ''), 'A document'), '/p/' || d.project_id || '/docs/' || d.id
      into ok, ws, whose, says, place, path from public.project_docs d where d.id = p_id and public.can_see_project(d.project_id);
  elsif p_type in ('update', 'update_comment') then
    if p_type = 'update' then
      select u.id, u.user_id, u.summary into upd, whose, says from public.status_updates u where u.id = p_id;
    elsif to_regclass('public.status_update_comments') is not null then
      execute 'select c.update_id, c.user_id, c.body from public.status_update_comments c where c.id = $1' into upd, whose, says using p_id;
    end if;
    select true, p.workspace_id, p.name, '/p/' || p.id || '/updates' into ok, ws, place, path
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

  -- the same thing again, by the same person, before anyone looked: what they say about it now
  if p_id is not null then
    select x.id into was from public.content_reports x where x.reporter_id = me and x.subject_type = p_type and x.subject_id = p_id
       and x.kanbo_done_at is null and x.team_done_at is null and x.created_at > now() - interval '30 days' order by x.created_at desc limit 1;
    if was is not null then
      update public.content_reports x set reason = p_reason, note = coalesce(told, x.note), only_kanbo = x.only_kanbo and coalesce(p_only_kanbo, false) where x.id = was;
      return was;
    end if;
  end if;
  if (select count(*) from public.content_reports x where x.reporter_id = me and x.created_at > now() - interval '1 day') >= 30 then
    raise exception 'too many reports today' using errcode = '54000';
  end if;
  delete from public.content_reports x where x.kanbo_done_at < now() - interval '1 year';     -- kept for a year once dealt with
  insert into public.content_reports (workspace_id, workspace_name, reporter_id, subject_type, subject_id, subject_user, subject_name, title, link, excerpt, reason, note, only_kanbo)
  values (ws, left(coalesce((select w.name from public.workspaces w where w.id = ws), ''), 200), me, p_type, p_id, whose,
          left(case when whose is null then '' else public.kanbo_person_name(whose) end, 200), left(coalesce(place, ''), 300), path, left(coalesce(says, ''), 4000), p_reason, told, coalesce(p_only_kanbo, false))
  returning id into made;
  perform public.rb_tell(made);
  return made;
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
-- what the reporter sent to Kanbo only.
create or replace function public.workspace_reports(p_workspace uuid)
returns table (id uuid, created_at timestamptz, subject_type text, subject_id uuid, subject_user uuid, subject_name text, title text, link text,
  excerpt text, reason text, note text, reporter_name text, done_at timestamptz, done_by text, still_there boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.ws_role(p_workspace) not in ('owner', 'admin') then raise exception 'not authorized' using errcode = '42501'; end if;
  return query select r.id, r.created_at, r.subject_type, r.subject_id, r.subject_user, r.subject_name, r.title, r.link, r.excerpt, r.reason, r.note,
      case when r.reporter_id is null then '' else public.kanbo_person_name(r.reporter_id) end, r.team_done_at,
      case when r.team_done_by is null then '' else public.kanbo_person_name(r.team_done_by) end,
      public.rb_there(r.subject_type, r.subject_id)
    from public.content_reports r where r.workspace_id = p_workspace and not r.only_kanbo and r.subject_user is distinct from auth.uid()
   order by (r.team_done_at is null) desc, r.created_at desc limit 200;
end; $$;
create or replace function public.workspace_report_done(p_id uuid, p_done boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.content_reports r set team_done_at = case when p_done then now() end, team_done_by = case when p_done then auth.uid() end
   where r.id = p_id and not r.only_kanbo and r.subject_user is distinct from auth.uid() and public.ws_role(r.workspace_id) in ('owner', 'admin');
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end; $$;

-- Every report, for Kanbo's own admins.
create or replace function public.admin_reports() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  return coalesce((select json_agg(row_to_json(x)) from (
    select r.id, r.created_at, r.workspace_id, r.workspace_name, r.subject_type, r.subject_user, r.subject_name, su.email as subject_email, r.title, r.excerpt, r.reason, r.note,
           r.only_kanbo, r.reporter_id, case when r.reporter_id is null then '' else public.kanbo_person_name(r.reporter_id) end as reporter_name, ru.email as reporter_email,
           r.team_done_at, r.kanbo_done_at as done_at
      from public.content_reports r left join auth.users su on su.id = r.subject_user left join auth.users ru on ru.id = r.reporter_id
     order by (r.kanbo_done_at is null) desc, r.created_at desc limit 300) x), '[]'::json);
end; $$;
create or replace function public.admin_report_done(p_id uuid, p_done boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  update public.content_reports r set kanbo_done_at = case when p_done then now() end, kanbo_done_by = case when p_done then auth.uid() end where r.id = p_id;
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
declare t record;
begin
  if pg_trigger_depth() > 1 or auth.uid() is null or old.user_id is null or old.user_id = auth.uid() then return null; end if;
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
alter table public.profiles add column if not exists terms_version      text;
alter table public.profiles add column if not exists terms_accepted_at  timestamptz;
alter table public.profiles add column if not exists ai_consent_version text;
alter table public.profiles add column if not exists ai_consent_at      timestamptz;

-- p_what 'terms' or 'ai'; the version is the date of the words they saw. The AI's can be taken back (no version).
create or replace function public.agree_to(p_what text, p_version text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); at timestamptz := now();
begin
  if me is null then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_what not in ('terms', 'ai') or (p_version is null and p_what = 'terms') or p_version !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'unknown' using errcode = '22023'; end if;
  perform set_config('kanbo.agreeing', 'on', true);
  if p_what = 'terms' then
    update public.profiles p set terms_version = p_version, terms_accepted_at = at where p.id = me and p.terms_version is distinct from p_version;
  else
    update public.profiles p set ai_consent_version = p_version, ai_consent_at = case when p_version is not null then at end where p.id = me and p.ai_consent_version is distinct from p_version;
  end if;
  perform set_config('kanbo.agreeing', '', true);
  return (select case p_what when 'terms' then p.terms_accepted_at else p.ai_consent_at end from public.profiles p where p.id = me);
end; $$;
-- (a person may change their own profile, but not these by hand: the date would mean nothing)
create or replace function public.rb_agreed_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('kanbo.agreeing', true), '') = 'on' or auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.terms_version := null; new.terms_accepted_at := null; new.ai_consent_version := null; new.ai_consent_at := null;
  else
    new.terms_version := old.terms_version; new.terms_accepted_at := old.terms_accepted_at;
    new.ai_consent_version := old.ai_consent_version; new.ai_consent_at := old.ai_consent_at;
  end if;
  return new;
end; $$;
drop trigger if exists trg_profile_agreed on public.profiles;
create trigger trg_profile_agreed before insert or update on public.profiles for each row execute function public.rb_agreed_guard();

-- ---------- 5. who may call what ----------
do $grants$ declare f text; begin
  foreach f in array array['public.has_blocked(uuid,uuid)', 'public.rb_comment_by()', 'public.rb_activity_gate()', 'public.rb_queue_gate()', 'public.rb_block_made()',
    'public.rb_crm_notice_gate()', 'public.rb_mail(uuid,uuid,text,text[],text,text)', 'public.rb_tell(uuid)', 'public.rb_there(text,uuid)', 'public.rb_removed_by()', 'public.rb_agreed_guard()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['public.report_content(text,uuid,text,text,boolean,uuid,text)', 'public.workspace_reports(uuid)', 'public.workspace_report_done(uuid,boolean)',
    'public.admin_reports()', 'public.admin_report_done(uuid,boolean)', 'public.agree_to(text,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $grants$;

insert into public.schema_migrations (version) values ('0064') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0064') as recorded,
--   (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('user_blocks', 'content_reports')) as rls_on,
--   not has_table_privilege('authenticated', 'public.content_reports', 'select,insert,update,delete')
--     and not has_table_privilege('anon', 'public.user_blocks', 'select,insert,update,delete') as closed,
--   (select count(*) = 6 from pg_trigger where not tgisinternal and tgname in ('trg_a_comment_by', 'trg_blocked_activity', 'trg_blocked_queue', 'trg_block_made', 'trg_comment_removed_by', 'trg_profile_agreed')) as gates_on,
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
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('user_blocks', 'content_reports')) as rls_on,
      not has_table_privilege('authenticated', 'public.content_reports', 'select,insert,update,delete')
        and not has_table_privilege('anon', 'public.user_blocks', 'select,insert,update,delete') as closed,
      (select count(*) = 6 from pg_trigger where not tgisinternal and tgname in ('trg_a_comment_by', 'trg_blocked_activity', 'trg_blocked_queue', 'trg_block_made', 'trg_comment_removed_by', 'trg_profile_agreed')) as gates_on,
      (to_regclass('public.crm_notices') is null or exists (select 1 from pg_trigger where tgname = 'crm_b_blocked')) as crm_gate_on,
      (select count(*) = 3 from pg_policies where policyname in ('owners and admins remove comments', 'owners and admins remove attachments', 'owners and admins remove task-files')) as admins_can_remove,
      exists (select 1 from public.profiles where is_admin and not coalesce(suspended, false)) as somebody_hears
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0064 v, jsonb_each(to_jsonb(v)) e) as "0064",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0064 ' || e.key as k from v0064 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
