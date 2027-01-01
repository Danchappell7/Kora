-- ============================================================
-- KANBO — database update 0067 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0067_leaving.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0067 0067
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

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
  (select bool_and(e.value = 'true'::jsonb) from v0067 v, jsonb_each(to_jsonb(v)) e) as "0067",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0067 ' || e.key as k from v0067 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
