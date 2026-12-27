-- ============================================================
-- KANBO — database update 0062 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0062_crm.sql, schedules/crm.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0062 0062 --then crm
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

-- >>>>>>>>>> 0062_crm.sql >>>>>>>>>>
-- ============================================================
-- KANBO — CRM (2026-12-26).
--
-- A CRM inside Kanbo, at /crm, for everyone in a workspace except guests:
-- objects (People, Companies, Deals, your own), their attributes and
-- records, lists, views, history, notes, comments, files, calls, email and
-- calendar interactions, sequences, workflows, reports and notices.
-- The shapes are supabase/functions/_shared/crm/types.ts, in snake_case.
--
-- The rules this file keeps, whoever writes (the app, an import, the API,
-- a workflow, two people at once):
--   1. Values match their attribute's type and are stored in one canonical
--      form. Required, unique and rules hold.
--   2. Both sides of a relationship agree; a "one" side moves, never doubles.
--   3. Every value change is in crm_changes.
--   4. Access: crm_level() is 0 none, 1 read, 2 write, 3 full. Workspace
--      owners and admins have 3. Guests, people outside the workspace,
--      suspended or unapproved people and anon have 0, always.
--   5. Records, entries, history and the model change only through the
--      crm_* functions below. Clients can only read those tables.
--   6. An interaction's title is never told below its owner's share level:
--      clients read interactions only through crm_interactions().
--
-- Every function has a twin, crm_svc_<name>, for the edge functions
-- (service role only), with two more arguments: p_actor (who it's for, null:
-- Kanbo itself) and p_depth (how many workflow steps led here).
--
-- Locks: every write to a workspace's records, entries or model takes one
-- lock per workspace first (crm_lock), so two saves at once queue up and can
-- neither break a relationship or a unique value nor deadlock.
--
-- Needs 0001-0050 and 0061 (Mail). Runs before or after 0051-0060. Safe to run twice, while everybody's working: run it again
-- after 0053, 0054, 0058 or 0060, so that nobody's asked for updates on the CRM's tasks, and what the others add is kept from guests too.
-- What it changes of Kanbo's own, and nothing else:
--   tasks, projects, sections, status_updates, trash, forms, goals, automation_rules, custom_field_defs, approvals and
--     kudos: one read rule each, which hides the workspace's "CRM tasks" project from its guests (section 17). Nobody else
--     is asked anything more: a CRM task is an ordinary task, and the whole team reads it. The same for project_members,
--     email_conversations, task_emails and the comments, reactions and views of status updates, where 0051-0060 have run.
--   list_webhook_deliveries(): one line, so a CRM event's delivery is only for whoever manages the endpoint.
--   webhooks: they may also listen for the CRM's seven events (webhook_event_names() and webhooks_shape), and the log of one
--     that does is only for whoever manages it (webhook_can_see()). Run 0046-0048 again and this has to run again after.
--   webhook_deliveries: an index, so its nightly clean-up stays quick.
--   storage.objects: rules for the CRM's own two buckets. supabase_realtime: some of the CRM's tables (section 15).
-- If it says "canceling statement due to lock timeout", something else was
-- using a table it needs: nothing was changed, so run it again.
-- Undo: supabase/rollback/0062_crm_undo.sql.
-- ============================================================


-- never make sign-ins or anyone's saves queue behind this for longer than a moment
set local lock_timeout = '2s';

do $$
begin
  if to_regclass('public.schema_migrations') is null then
    raise exception 'Run Kanbo''s earlier database updates first (0042 adds schema_migrations).';
  end if;
  if to_regprocedure('public.api_scope_ok(uuid)') is null or to_regclass('public.trash') is null then
    raise exception 'Run Kanbo''s earlier database updates first (0046 and 0047).';
  end if;
  if to_regclass('public.mail_accounts') is null then
    raise exception 'Run 0061 (Mail in Kanbo) first.';
  end if;
end $$;

-- Nothing waits behind this file for longer than a moment. The first time, it waits, holding nothing, until nobody is in the
-- tables of Kanbo's that it changes; the CRM's own are nobody's yet, and Kanbo's come last (section 17). Run again, it leaves
-- alone what's already as it should be: each part that changes tables goes through crm_once(), which remembers the part's text
-- and what the tables were like when all of it had run (in a comment on crm_rpcs(), written at the end), and passes it over while
-- neither has changed. If one has, every table this file touches is taken first, all at once or not at all, and kept to the end.
-- One by one, somebody opening a task would hold tasks while they waited for crm_settings, and this would be waiting for tasks.
create or replace function pg_temp.crm_take(p_keep boolean) returns void language plpgsql as $$
declare stop_ timestamptz := clock_timestamp() + interval '4 seconds';
  tables text := current_setting('kanbo.crm_tables') || coalesce((select string_agg(format(', public.%I', c.relname), '' order by c.relname)
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%'), '');
begin
  loop
    begin
      perform set_config('lock_timeout', '100ms', true);
      drop policy if exists "crm files read" on storage.objects;
      create policy "crm files read" on storage.objects for select to authenticated using (false);     -- (section 17 has the real one)
      execute 'lock table ' || tables || ' in access exclusive mode nowait';
      exit when p_keep;
      raise exception 'quiet' using errcode = 'KB000';                -- (and with that, everything is let go of)
    exception when lock_not_available then
      if clock_timestamp() > stop_ then raise exception 'canceling statement due to lock timeout' using errcode = '55P03'; end if;
      perform pg_sleep(0.05);
    when sqlstate 'KB000' then exit;
    end;
  end loop;
  perform set_config('lock_timeout', '2s', true);
end; $$;
-- (the CRM's tables with everything on them, and its rules on Kanbo's own)
create or replace function pg_temp.crm_shape() returns text language sql stable set search_path = pg_catalog as $$
  with t as (select c.oid, c.relname, c.relrowsecurity, c.relacl from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%')
  select md5(string_agg(x, E'\n' order by x collate "C")) from (
    select concat_ws(' ', 'table', t.relname, t.relrowsecurity, t.relacl) from t
    union all select concat_ws(' ', 'column', t.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attacl, pg_get_expr(d.adbin, d.adrelid))
      from t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
    union all select concat_ws(' ', 'index', pg_get_indexdef(i.indexrelid), i.indisvalid) from t join pg_index i on i.indrelid = t.oid
    union all select concat_ws(' ', 'constraint', t.relname, k.conname, pg_get_constraintdef(k.oid)) from t join pg_constraint k on k.conrelid = t.oid
    union all select concat_ws(' ', 'trigger', pg_get_triggerdef(g.oid), g.tgenabled) from t join pg_trigger g on g.tgrelid = t.oid and not g.tgisinternal
    union all select concat_ws(' ', 'rule', p.polrelid::regclass, p.polname, p.polcmd, p.polpermissive, p.polroles, pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
      from pg_policy p where p.polrelid in (select t.oid from t) or p.polname like 'crm %') s(x);
$$;
create or replace function pg_temp.crm_once(p_part text, p_sql text, p_due boolean default false) returns void language plpgsql as $$
declare had jsonb := nullif(current_setting('kanbo.crm_had'), '')::jsonb;              -- (null: the CRM isn't here yet)
begin
  perform set_config('kanbo.crm_parts', (current_setting('kanbo.crm_parts')::jsonb || jsonb_build_object(p_part, md5(p_sql)))::text, true);
  if current_setting('kanbo.crm_held') = '' then
    if not p_due and had ->> p_part = md5(p_sql) then return; end if;
    if had is not null or p_part = 'kanbo' then perform pg_temp.crm_take(true); perform set_config('kanbo.crm_held', 'yes', true); end if;
  end if;
  execute p_sql;
end; $$;
do $$
declare had text := '';
begin
  perform set_config('kanbo.crm_tables', (select string_agg(x, ', ' order by i) from unnest(array['public.tasks', 'public.projects', 'public.sections', 'public.status_updates', 'public.trash', 'public.forms', 'public.goals',
    'public.automation_rules', 'public.custom_field_defs', 'public.approvals', 'public.kudos', 'public.webhooks', 'public.project_members', 'public.email_conversations', 'public.task_emails', 'public.status_update_comments',
    'public.status_update_reactions', 'public.status_update_views']) with ordinality q(x, i) where to_regclass(x) is not null), true);
  if to_regclass('public.crm_settings') is null then perform pg_temp.crm_take(false);
  else
    begin
      had := coalesce(substring(obj_description(to_regprocedure('public.crm_rpcs()'), 'pg_proc') from '\{.*\}'), '{}');
      if had::jsonb ->> 'shape' is distinct from pg_temp.crm_shape() then had := '{}'; end if;
    exception when invalid_text_representation then had := '{}';
    end;
  end if;
  perform set_config('kanbo.crm_had', had, true), set_config('kanbo.crm_parts', '{}', true), set_config('kanbo.crm_held', '', true);
end $$;

-- ============================================================ 1. tables

/* What two names are compared by: no accents, punctuation, spaces or company endings, so "The Harbour & Vale Co." and "Harbour and
   Vale Ltd" are one, as in the app (closeName in src/crm/views/record/duplicates.ts). Never nothing: "The Group" is "thegroup".
   (up here because crm_search_index keeps it) */
create or replace function public.crm_bare(p text) returns text language plpgsql immutable set search_path = public as $$
declare t text := lower(coalesce(p, '')); b text;
begin
  if octet_length(t) > length(t) then t := regexp_replace(normalize(t, nfkd), '[\u0300-\u036f]', '', 'g'); end if;
  b := regexp_replace(replace(t, '&', ' and '), '[^[:alnum:]]+', ' ', 'g');
  return coalesce(nullif(regexp_replace(b, '\m(ltd|limited|inc|incorporated|llc|llp|plc|gmbh|corp|corporation|co|company|group|holdings|the|sa|bv|ag|pty)\M| ', '', 'g'), ''),
                  nullif(replace(b, ' ', ''), ''), btrim(t));
end; $$;

select pg_temp.crm_once('tables', $part$
create table if not exists public.crm_settings (
  workspace_id     uuid primary key references public.workspaces (id) on delete cascade,
  record_creation  text not null default 'selective' check (record_creation in ('none', 'selective', 'all')),
  create_companies boolean not null default true,
  protected_list   text[] not null default '{}' check (cardinality(protected_list) <= 2000),
  block_list       text[] not null default '{}' check (cardinality(block_list) <= 2000),
  unsubscribe_text text not null default 'Not interested? Unsubscribe' check (length(unsubscribe_text) <= 500),
  postal_address   text not null default '' check (length(postal_address) <= 500),
  currency         text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  tasks_project_id uuid,                                  -- the "CRM tasks" project its tasks live in (made on first use)
  past_project_ids uuid[] not null default '{}',          -- the ones before it, if anyone deleted it: what's in the bin is still the CRM's
  ai_background    text not null default '' check (length(ai_background) <= 4000),      -- what the business does, for Ask and AI attributes
  ai_web           boolean not null default false,        -- may the AI look things up on the web (off until an admin says so)
  ai_web_daily     integer not null default 50 check (ai_web_daily between 1 and 500),
  look_ups         boolean not null default true,         -- fill in companies from their own websites
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table if not exists public.crm_objects (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  slug         text not null check (slug ~ '^[a-z0-9_]{1,64}$'),
  singular     text not null check (length(btrim(singular)) between 1 and 60),
  plural       text not null check (length(btrim(plural)) between 1 and 60),
  icon         text not null default 'grid' check (length(icon) <= 60),
  color        text not null default 'grey',
  kind         text not null default 'custom' check (kind in ('standard', 'custom')),
  enabled      boolean not null default true,
  position     double precision not null default 0,
  access       jsonb not null default '{"workspace": 2, "members": {}}',
  page         jsonb check (page is null or pg_column_size(page) <= 65536),
  form         jsonb check (form is null or (jsonb_typeof(form) = 'object' and pg_column_size(form) <= 32768)),     -- what New record asks: {"attrs": [{"id", "hidden"}]}
  name_attribute    uuid,                                 -- which attribute a record is called by, and which holds its picture (checked where they're saved)
  picture_attribute uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, slug)
);

create table if not exists public.crm_lists (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  object_id    uuid not null references public.crm_objects (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 100),
  slug         text not null check (slug ~ '^[a-z0-9_]{1,64}$'),
  icon         text not null default 'list' check (length(icon) <= 60),
  color        text not null default 'grey',
  position     double precision not null default 0,
  archived     boolean not null default false,
  access       jsonb not null default '{"workspace": 2, "members": {}}',
  form         jsonb check (form is null or (jsonb_typeof(form) = 'object' and pg_column_size(form) <= 32768)),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, slug)
);
create index if not exists crm_lists_object_idx on public.crm_lists (object_id);

create table if not exists public.crm_attributes (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  object_id     uuid references public.crm_objects (id) on delete cascade,
  list_id       uuid references public.crm_lists (id) on delete cascade,
  slug          text not null check (slug ~ '^[a-z0-9_]{1,64}$'),
  title         text not null check (length(btrim(title)) between 1 and 100),
  description   text not null default '' check (length(description) <= 1000),
  type          text not null check (type in ('text', 'number', 'currency', 'checkbox', 'date', 'timestamp', 'rating', 'select', 'status',
                  'name', 'email', 'phone', 'domain', 'url', 'location', 'user', 'record', 'formula', 'interaction', 'strength')),
  config        jsonb not null default '{}',
  multi         boolean not null default false,
  required      boolean not null default false,
  "unique"      boolean not null default false,
  system        boolean not null default false,
  archived      boolean not null default false,
  default_value jsonb,
  position      double precision not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((object_id is null) <> (list_id is null))
);
create unique index if not exists crm_attributes_object_slug on public.crm_attributes (object_id, slug) where object_id is not null;
create unique index if not exists crm_attributes_list_slug on public.crm_attributes (list_id, slug) where list_id is not null;
create index if not exists crm_attributes_ws_idx on public.crm_attributes (workspace_id);

create table if not exists public.crm_records (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  object_id      uuid not null references public.crm_objects (id) on delete cascade,
  name           text not null default '',
  "values"       jsonb not null default '{}',
  comms          jsonb,
  logo_url       text,
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users (id) on delete set null,
  created_source text not null default 'person',
  updated_at     timestamptz not null default now()
);
create index if not exists crm_records_object_id_idx on public.crm_records (object_id, id);
create index if not exists crm_records_object_new_idx on public.crm_records (object_id, created_at, id);
create index if not exists crm_records_object_changed_idx on public.crm_records (object_id, updated_at);
create index if not exists crm_records_ws_changed_idx on public.crm_records (workspace_id, updated_at desc);
create index if not exists crm_records_next_idx on public.crm_records (((comms -> 'next') ->> 'at')) where ((comms -> 'next') ->> 'at') is not null;
create index if not exists crm_records_values_gin on public.crm_records using gin ("values" jsonb_path_ops);
create index if not exists crm_records_look_up_idx on public.crm_records (object_id, created_at desc) where logo_url is null;

-- service only: what crm_search looks through (name, emails, domains, phones), kept narrow so a scan is quick
create table if not exists public.crm_search_index (
  record_id    uuid primary key references public.crm_records (id) on delete cascade,
  workspace_id uuid not null,
  object_id    uuid not null,
  name         text not null default '',
  keys         text not null default '',
  more         text not null default '',                  -- job titles, towns, web addresses and unique values: ranked below names and keys
  bare         text generated always as (public.crm_bare(name)) stored
);
create index if not exists crm_search_index_ws_idx on public.crm_search_index (workspace_id, object_id);
create index if not exists crm_search_index_bare_idx on public.crm_search_index using hash (bare);          -- the same name again (crm_find_duplicates)

-- service only: when Kanbo last looked a company up, how it went and when to try again: {"tries", "at", "next"}
create table if not exists public.crm_enrich_state (
  record_id    uuid primary key references public.crm_records (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  state        jsonb not null default '{}' check (jsonb_typeof(state) = 'object' and pg_column_size(state) <= 4096),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_enrich_state_ws_idx on public.crm_enrich_state (workspace_id, updated_at);

-- service only: one row per value of a unique attribute, so the index itself refuses a second holder
create table if not exists public.crm_unique (
  attribute_id uuid not null references public.crm_attributes (id) on delete cascade,
  value        text not null,
  record_id    uuid not null references public.crm_records (id) on delete cascade,
  workspace_id uuid not null,
  primary key (attribute_id, value)
);
create index if not exists crm_unique_record_idx on public.crm_unique (record_id);

create table if not exists public.crm_entries (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  list_id      uuid not null references public.crm_lists (id) on delete cascade,
  record_id    uuid not null references public.crm_records (id) on delete cascade,
  "values"     jsonb not null default '{}',
  position     double precision not null default 0,
  created_at   timestamptz not null default now(),
  created_by   uuid references auth.users (id) on delete set null,
  updated_at   timestamptz not null default now()
);
create index if not exists crm_entries_list_idx on public.crm_entries (list_id, position, id);
create index if not exists crm_entries_list_id_idx on public.crm_entries (list_id, id);
create index if not exists crm_entries_record_idx on public.crm_entries (record_id);
create index if not exists crm_entries_ws_changed_idx on public.crm_entries (workspace_id, updated_at desc);
create index if not exists crm_entries_values_gin on public.crm_entries using gin ("values" jsonb_path_ops);

create table if not exists public.crm_views (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  object_id    uuid references public.crm_objects (id) on delete cascade,
  list_id      uuid references public.crm_lists (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 100),
  kind         text not null default 'table' check (kind in ('table', 'board')),
  config       jsonb not null default '{}' check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 131072),
  position     double precision not null default 0,
  personal     boolean not null default false,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check ((object_id is null) <> (list_id is null))
);
create index if not exists crm_views_ws_idx on public.crm_views (workspace_id);
create index if not exists crm_views_object_idx on public.crm_views (object_id);
create index if not exists crm_views_list_idx on public.crm_views (list_id);

-- history: never edited. No key to crm_records: "deleted" outlives the record.
create table if not exists public.crm_changes (
  id           bigint generated by default as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  object_id    uuid not null references public.crm_objects (id) on delete cascade,
  record_id    uuid not null,
  entry_id     uuid,
  list_id      uuid references public.crm_lists (id) on delete cascade,
  attribute_id uuid references public.crm_attributes (id) on delete cascade,
  kind         text not null check (kind in ('created', 'value', 'deleted', 'restored', 'merged', 'entry_added', 'entry_removed')),
  old_value    jsonb,
  new_value    jsonb,
  actor        uuid,
  source       text not null default 'person',
  at           timestamptz not null default now()
);
create index if not exists crm_changes_record_idx on public.crm_changes (record_id, id desc);
create index if not exists crm_changes_entry_idx on public.crm_changes (entry_id, id desc) where entry_id is not null;
create index if not exists crm_changes_attr_idx on public.crm_changes (workspace_id, attribute_id, at);
create index if not exists crm_changes_object_idx on public.crm_changes (object_id, id desc);
create index if not exists crm_changes_list_idx on public.crm_changes (list_id, id desc) where list_id is not null;
create index if not exists crm_changes_attribute_idx on public.crm_changes (attribute_id) where attribute_id is not null;

create table if not exists public.crm_rules (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  object_id    uuid not null references public.crm_objects (id) on delete cascade,
  name         text not null default '' check (length(name) <= 200),
  enabled      boolean not null default true,
  when_filter  jsonb check (when_filter is null or (jsonb_typeof(when_filter) in ('object', 'null') and pg_column_size(when_filter) <= 65536)),
  attribute_id uuid not null references public.crm_attributes (id) on delete cascade,
  must         text not null default 'filled' check (must in ('filled', 'empty', 'one_of')),
  "values"     text[] not null default '{}' check (cardinality("values") <= 500 and pg_column_size("values") <= 131072),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_rules_object_idx on public.crm_rules (object_id);
create index if not exists crm_rules_attribute_idx on public.crm_rules (attribute_id);
create index if not exists crm_rules_ws_idx on public.crm_rules (workspace_id);

-- a workspace's own kinds of activity, logged by hand as "other": {"attributes": [{"id", "title", "type", "options", "required"}]}
create table if not exists public.crm_activity_kinds (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 60),
  icon         text not null default 'activity' check (length(icon) <= 60),
  color        text not null default 'grey',
  attributes   jsonb not null default '[]' check (jsonb_typeof(attributes) = 'array' and jsonb_array_length(attributes) <= 10 and pg_column_size(attributes) <= 32768),
  position     integer not null default 0,
  archived     boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists crm_activity_kinds_name on public.crm_activity_kinds (workspace_id, lower(name));

create table if not exists public.crm_interactions (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind         text not null check (kind in ('email', 'meeting', 'call', 'other')),
  direction    text check (direction in ('in', 'out')),
  at           timestamptz not null,
  ends_at      timestamptz,
  title        text,
  body         text,                                      -- a logged call's or activity's notes; NEVER an email's text
  outcome      text,
  user_id      uuid references auth.users (id) on delete set null,
  share        text not null default 'metadata' check (share in ('metadata', 'subject', 'full')),
  thread_id    text,
  mailbox_id   uuid,
  participants jsonb not null default '[]' check (jsonb_typeof(participants) = 'array'),
  external_id  text,                                      -- service only: the sync's own key, once per workspace (say "<mailbox id>:<message id>")
  protected    boolean not null default false,            -- with a protected address: who and when, and no more, for everyone but its owner
  share_with   uuid[] not null default '{}' check (cardinality(share_with) <= 50),      -- people its owner shared this one with in full
  join_url     text check (join_url is null or (join_url ~ '^https://[^\s<>"]+$' and length(join_url) <= 2000)),
  place        text check (length(place) <= 500),
  kind_id      uuid references public.crm_activity_kinds (id) on delete set null,
  kind_values  jsonb not null default '{}' check (jsonb_typeof(kind_values) = 'object' and pg_column_size(kind_values) <= 32768),
  created_at   timestamptz not null default now()
);
create index if not exists crm_interactions_kind_id_idx on public.crm_interactions (kind_id) where kind_id is not null;
create unique index if not exists crm_interactions_external on public.crm_interactions (workspace_id, external_id);
create index if not exists crm_interactions_ws_at_idx on public.crm_interactions (workspace_id, at desc);
create index if not exists crm_interactions_mailbox_idx on public.crm_interactions (mailbox_id, at desc) where mailbox_id is not null;
create index if not exists crm_interactions_thread_idx on public.crm_interactions (workspace_id, thread_id) where thread_id is not null;

create table if not exists public.crm_interaction_records (
  interaction_id uuid not null references public.crm_interactions (id) on delete cascade,
  record_id      uuid not null references public.crm_records (id) on delete cascade,
  by_hand        boolean not null default false,          -- a person put it there: the next sync leaves it
  removed        boolean not null default false,          -- a person took it off: the row stays so the sync knows. EVERY READ adds "not removed"
  primary key (interaction_id, record_id)
);
create index if not exists crm_interaction_records_record_idx on public.crm_interaction_records (record_id, interaction_id);

create table if not exists public.crm_notes (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  record_id      uuid references public.crm_records (id) on delete cascade,
  linked_ids     uuid[] not null default '{}' check (cardinality(linked_ids) <= 100),
  title          text not null default '' check (length(title) <= 500),
  body           jsonb,
  text           text not null default '' check (length(text) <= 500000),
  pinned         boolean not null default false,
  interaction_id uuid references public.crm_interactions (id) on delete set null,
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists crm_notes_record_idx on public.crm_notes (record_id, created_at desc);
create index if not exists crm_notes_ws_idx on public.crm_notes (workspace_id, updated_at desc);
create index if not exists crm_notes_interaction_idx on public.crm_notes (interaction_id) where interaction_id is not null;
create index if not exists crm_notes_linked_gin on public.crm_notes using gin (linked_ids);

create table if not exists public.crm_comments (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  record_id    uuid not null references public.crm_records (id) on delete cascade,
  entry_id     uuid references public.crm_entries (id) on delete set null,
  list_id      uuid references public.crm_lists (id) on delete cascade,        -- the list its entry is, or was, in: only for people who can see that list
  thread_id    uuid references public.crm_comments (id) on delete cascade,
  body         text not null check (length(btrim(body)) between 1 and 20000),
  mentions     uuid[] not null default '{}' check (cardinality(mentions) <= 50),
  reactions    jsonb not null default '{}' check (jsonb_typeof(reactions) = 'object' and pg_column_size(reactions) <= 16384),
  resolved_at  timestamptz,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  edited_at    timestamptz
);
create index if not exists crm_comments_record_idx on public.crm_comments (record_id, created_at);
create index if not exists crm_comments_thread_idx on public.crm_comments (thread_id) where thread_id is not null;
create index if not exists crm_comments_entry_idx on public.crm_comments (entry_id) where entry_id is not null;
create index if not exists crm_comments_ws_idx on public.crm_comments (workspace_id);
create index if not exists crm_comments_list_idx on public.crm_comments (list_id) where list_id is not null;

create table if not exists public.crm_files (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  record_id    uuid not null references public.crm_records (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 300),
  path         text not null default '' check (length(path) <= 1000),
  url          text check (url is null or (url ~ '^https://[^\s<>"]+$' and length(url) <= 2000)),
  note_id      uuid references public.crm_notes (id) on delete cascade,        -- a picture in a note: not listed with the record's files
  mime         text not null default '' check (length(mime) <= 200),
  size         bigint not null default 0 check (size >= 0 and size <= 26214400),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  check ((path <> '') <> (url is not null))                                    -- a stored file, or a link
);
create unique index if not exists crm_files_path_key on public.crm_files (path) where path <> '';
create index if not exists crm_files_note_idx on public.crm_files (note_id) where note_id is not null;
create index if not exists crm_files_record_idx on public.crm_files (record_id, created_at desc);
create index if not exists crm_files_ws_idx on public.crm_files (workspace_id);

create table if not exists public.crm_calls (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  title          text not null default '' check (length(title) <= 500),
  at             timestamptz not null default now(),
  duration_min   integer check (duration_min between 0 and 10080),
  record_ids     uuid[] not null default '{}' check (cardinality(record_ids) <= 100),
  interaction_id uuid references public.crm_interactions (id) on delete set null,
  transcript     text not null default '' check (length(transcript) <= 2000000),
  summary        text not null default '' check (length(summary) <= 100000),
  notes          text not null default '' check (length(notes) <= 50000),         -- what was typed when it was logged: its activity's words, which crm_trg_call() keeps here too
  actions        text[] not null default '{}' check (cardinality(actions) <= 200 and pg_column_size(actions) <= 262144),
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists crm_calls_ws_idx on public.crm_calls (workspace_id, at desc);
create index if not exists crm_calls_interaction_idx on public.crm_calls (interaction_id) where interaction_id is not null;
create index if not exists crm_calls_records_gin on public.crm_calls using gin (record_ids);

-- (no foreign key to tasks: a task that goes to Kanbo's bin and comes back is still about the same records)
create table if not exists public.crm_task_links (
  task_id   uuid not null,
  record_id uuid not null references public.crm_records (id) on delete cascade,
  primary key (task_id, record_id)
);
create index if not exists crm_task_links_record_idx on public.crm_task_links (record_id, task_id);

create table if not exists public.crm_mailboxes (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  mail_account_id uuid references public.mail_accounts (id) on delete set null,
  calendar_id     text,
  address         text not null check (length(address) <= 320),
  share           text not null default 'metadata' check (share in ('metadata', 'subject', 'full')),
  share_with      uuid[] not null default '{}',
  signature       text not null default '' check (length(signature) <= 20000),
  signatures      jsonb not null default '[]' check (jsonb_typeof(signatures) = 'array' and jsonb_array_length(signatures) <= 10 and pg_column_size(signatures) <= 1048576),
  default_signature text check (length(default_signature) <= 100),
  send_as         jsonb not null default '[]' check (jsonb_typeof(send_as) = 'array' and pg_column_size(send_as) <= 65536),
  block_list      text[] not null default '{}' check (cardinality(block_list) <= 500),  -- its owner's business, like its signatures, send_as, older_to and error: nobody is granted those (section 13)
  senders         uuid[] not null default '{}' check (cardinality(senders) <= 50),      -- teammates who may enrol people from it
  older_to        date,                                                                 -- how far back its owner asked for
  enabled         boolean not null default true,
  last_sync_at    timestamptz,
  error           text,
  progress        integer not null default 0 check (progress between 0 and 100),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists crm_mailboxes_one on public.crm_mailboxes (workspace_id, user_id, lower(address));
create index if not exists crm_mailboxes_user_idx on public.crm_mailboxes (user_id);
create index if not exists crm_mailboxes_account_idx on public.crm_mailboxes (mail_account_id);
-- service only: where a mailbox's sync got to (cursors, page tokens), and who's syncing it now
create table if not exists public.crm_mailbox_state (
  mailbox_id  uuid primary key references public.crm_mailboxes (id) on delete cascade,
  state       jsonb not null default '{}',
  lease_until timestamptz,
  updated_at  timestamptz not null default now()
);

create table if not exists public.crm_email_templates (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  subject      text not null default '' check (length(subject) <= 1000),
  body         text not null default '' check (length(body) <= 100000),
  html         text check (octet_length(html) <= 204800),
  shared       boolean not null default true,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_email_templates_ws_idx on public.crm_email_templates (workspace_id);

create table if not exists public.crm_note_templates (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  title        text not null default '' check (length(title) <= 500),
  body         jsonb,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_note_templates_ws_idx on public.crm_note_templates (workspace_id);

create table if not exists public.crm_call_templates (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 120),
  prompt       text not null default '' check (length(prompt) <= 4000),
  position     integer not null default 0,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_call_templates_ws_idx on public.crm_call_templates (workspace_id);

create table if not exists public.crm_sequences (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  access       jsonb not null default '{"workspace": 2, "members": {}}',
  steps        jsonb not null default '[]' check (jsonb_typeof(steps) = 'array' and pg_column_size(steps) <= 1048576),
  settings     jsonb not null default '{"from": "09:00", "to": "17:00", "timezone": "Europe/London", "businessDays": true, "exitOnMeeting": true}'
                 check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 16384),
  published    jsonb,
  enabled      boolean not null default false,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_sequences_ws_idx on public.crm_sequences (workspace_id);

create table if not exists public.crm_enrollments (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  sequence_id  uuid not null references public.crm_sequences (id) on delete cascade,
  record_id    uuid not null references public.crm_records (id) on delete cascade,
  email        text not null,
  user_id      uuid not null references auth.users (id) on delete cascade,
  mailbox_id   uuid references public.crm_mailboxes (id) on delete set null,             -- none: it's been taken out of the CRM, and what came of this stays
  status       text not null default 'active' check (status in ('active', 'paused', 'finished', 'replied', 'meeting', 'unsubscribed', 'bounced', 'exited', 'failed')),
  step         integer not null default 0 check (step >= 0),
  next_at      timestamptz,
  version      integer not null default 1,
  thread_id    text,
  created_at   timestamptz not null default now(),
  ended_at     timestamptz,
  away_until   date,                                      -- an automatic reply said so: nothing goes before then
  error        text
);
-- a person is in a sequence once at a time
create unique index if not exists crm_enrollments_one on public.crm_enrollments (sequence_id, record_id) where status in ('active', 'paused');
create index if not exists crm_enrollments_due_idx on public.crm_enrollments (next_at) where status = 'active';
create index if not exists crm_enrollments_record_idx on public.crm_enrollments (record_id);
create index if not exists crm_enrollments_mailbox_idx on public.crm_enrollments (mailbox_id);
create index if not exists crm_enrollments_ws_idx on public.crm_enrollments (workspace_id);

create table if not exists public.crm_outbox (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  mailbox_id    uuid not null references public.crm_mailboxes (id) on delete cascade,
  kind          text not null default 'single' check (kind in ('single', 'mass', 'sequence')),
  to_addrs      text[] not null default '{}',
  cc_addrs      text[] not null default '{}',
  bcc_addrs     text[] not null default '{}',
  subject       text not null default '',
  body          text not null default '',
  html          text check (octet_length(html) <= 512000),                              -- body, html and attachments are cleared once it's sent or cancelled
  attachments   jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 20 and pg_column_size(attachments) <= 65536),
  from_address  text check (length(from_address) <= 320),
  signature_id  text check (length(signature_id) <= 100),                               -- which of the mailbox's signatures (none: its usual one; '': no signature)
  protected     boolean not null default false,                                         -- to a protected address: only the sender and the mailbox's owner read it
  record_id     uuid references public.crm_records (id) on delete set null,
  enrollment_id uuid references public.crm_enrollments (id) on delete set null,
  thread_id     text,
  status        text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  send_at       timestamptz not null default now(),
  sent_at       timestamptz,
  error         text,
  attempts      integer not null default 0,
  claimed_at    timestamptz,                             -- when it went to "sending", so one left behind can be picked up again
  message_id    text,                                    -- the provider's id once sent
  created_at    timestamptz not null default now()
);
create index if not exists crm_outbox_due_idx on public.crm_outbox (send_at) where status = 'queued';
create index if not exists crm_outbox_mailbox_idx on public.crm_outbox (mailbox_id, sent_at);
create index if not exists crm_outbox_ws_idx on public.crm_outbox (workspace_id, created_at desc);
create index if not exists crm_outbox_record_idx on public.crm_outbox (record_id) where record_id is not null;
create index if not exists crm_outbox_enrollment_idx on public.crm_outbox (enrollment_id) where enrollment_id is not null;

create table if not exists public.crm_workflows (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  description  text not null default '' check (length(description) <= 2000),
  draft        jsonb not null default '{"trigger": {"type": "manual", "config": {}}, "first": null, "blocks": {}}'
                 check (jsonb_typeof(draft) = 'object' and pg_column_size(draft) <= 1048576),
  published    jsonb,
  version      integer not null default 0,
  enabled      boolean not null default false,
  access       jsonb not null default '{"workspace": 2, "members": {}}',
  alert_on_failure boolean not null default true,         -- tell whoever published it when a run fails
  published_by uuid references auth.users (id) on delete set null,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_workflows_ws_idx on public.crm_workflows (workspace_id);
create index if not exists crm_workflows_live_idx on public.crm_workflows (workspace_id, ((published -> 'trigger') ->> 'type')) where enabled and published is not null;

create table if not exists public.crm_workflow_runs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  workflow_id  uuid not null references public.crm_workflows (id) on delete cascade,
  version      integer not null default 0,
  status       text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'done', 'stopped', 'failed', 'cancelled')),
  trigger      jsonb not null default '{}',
  steps        jsonb not null default '[]',
  resume_at    timestamptz,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  error        text,
  state        jsonb not null default '{}',               -- the engine's place in it (where it is, loops, values), nothing a screen needs
  depth        integer not null default 0,
  claimed_at   timestamptz,
  published_by uuid,                                      -- who published the version it ran: they may read it, whoever publishes next may not
  retry_of     uuid,                                      -- the failed run this one carries on from
  waiting_for  jsonb check (waiting_for is null or (jsonb_typeof(waiting_for) = 'object' and pg_column_size(waiting_for) <= 16384)),      -- an approval's question
  note         text                                       -- what whoever looks at it should know: it was the fifth in a row, and would have started another
);
create unique index if not exists crm_workflow_runs_retry on public.crm_workflow_runs (retry_of) where retry_of is not null;      -- a failed run is tried again once
create index if not exists crm_workflow_runs_workflow_idx on public.crm_workflow_runs (workflow_id, started_at desc);
create index if not exists crm_workflow_runs_due_idx on public.crm_workflow_runs (status, resume_at) where status in ('queued', 'running', 'waiting');
create index if not exists crm_workflow_runs_ws_idx on public.crm_workflow_runs (workspace_id, finished_at);

-- service only: what happened, for the workflows it matches (one row per workflow)
create table if not exists public.crm_events (
  id           bigint generated by default as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  workflow_id  uuid not null references public.crm_workflows (id) on delete cascade,
  type         text not null,
  object_id    uuid,
  list_id      uuid,
  record_id    uuid,
  entry_id     uuid,
  attribute_id uuid,
  payload      jsonb not null default '{}',               -- {old, new, attributes, noteId, taskId, interactionId, callId…}
  actor        uuid,
  source       text not null default 'person',
  depth        integer not null default 0,
  run_id       uuid,                                      -- the workflow's run that did it
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  attempts     integer not null default 0
);
create index if not exists crm_events_queue_idx on public.crm_events (workspace_id, id);
create index if not exists crm_events_workflow_idx on public.crm_events (workflow_id);

-- service only: a webhook trigger's secret
create table if not exists public.crm_hooks (
  workflow_id  uuid primary key references public.crm_workflows (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  secret       text not null unique check (length(secret) >= 24),
  created_at   timestamptz not null default now()
);
create index if not exists crm_hooks_ws_idx on public.crm_hooks (workspace_id);

-- service only: the values of a web request step's headers (API keys). The workflow only says that one is set. host is the
-- address it was typed for: sent there and nowhere else.
create table if not exists public.crm_workflow_secrets (
  workflow_id  uuid not null references public.crm_workflows (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  block        text not null check (length(block) between 1 and 100),
  name         text not null check (name = lower(name) and length(name) between 1 and 200),
  value        text not null check (length(value) between 1 and 8000),
  host         text not null default '' check (length(host) <= 300),
  updated_at   timestamptz not null default now(),
  primary key (workflow_id, block, name, host)            -- (the published step and a draft that asks somewhere else keep one each)
);
-- the value is kept just before its workflow's row is written, a new one's too
alter table public.crm_workflow_secrets drop constraint if exists crm_workflow_secrets_workflow_id_fkey;
alter table public.crm_workflow_secrets add constraint crm_workflow_secrets_workflow_id_fkey foreign key (workflow_id) references public.crm_workflows (id) on delete cascade deferrable initially deferred;
create index if not exists crm_workflow_secrets_ws_idx on public.crm_workflow_secrets (workspace_id);

-- what each published version was, for runs to be drawn on and to put back
create table if not exists public.crm_workflow_versions (
  workflow_id  uuid not null references public.crm_workflows (id) on delete cascade,
  version      integer not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  graph        jsonb not null check (jsonb_typeof(graph) = 'object' and pg_column_size(graph) <= 1048576),
  published_by uuid,
  published_at timestamptz not null default now(),
  note         text not null default '' check (length(note) <= 500),
  primary key (workflow_id, version)
);
create index if not exists crm_workflow_versions_ws_idx on public.crm_workflow_versions (workspace_id);

-- service only: crm_summary() gives one, to somebody who can still open everything it was made from
create table if not exists public.crm_summaries (
  record_id    uuid primary key references public.crm_records (id) on delete cascade,
  text         text not null default '',
  made_from    jsonb not null default '{}',               -- the ids of it all: see crm_opens_all()
  at           timestamptz not null default now()
);

create table if not exists public.crm_dashboards (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  position     double precision not null default 0,
  access       jsonb not null default '{"workspace": 2, "members": {}}',
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_dashboards_ws_idx on public.crm_dashboards (workspace_id);

create table if not exists public.crm_reports (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  dashboard_id uuid not null references public.crm_dashboards (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 200),
  type         text not null check (type in ('insight', 'historical', 'funnel', 'time_in_stage', 'stage_changed')),
  config       jsonb not null default '{}' check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 131072),
  layout       jsonb not null default '{"w": 1, "h": 1, "position": 0}' check (jsonb_typeof(layout) = 'object' and pg_column_size(layout) <= 4096),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_reports_dashboard_idx on public.crm_reports (dashboard_id);
create index if not exists crm_reports_ws_idx on public.crm_reports (workspace_id);

create table if not exists public.crm_favorites (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  kind         text not null check (kind in ('record', 'list', 'view', 'note', 'dashboard', 'workflow', 'sequence')),
  ref_id       uuid not null,
  folder       text check (folder is null or length(btrim(folder)) between 1 and 100),
  position     double precision not null default 0,
  created_at   timestamptz not null default now(),
  unique (user_id, kind, ref_id)
);
create index if not exists crm_favorites_ref_idx on public.crm_favorites (ref_id);
create index if not exists crm_favorites_ws_idx on public.crm_favorites (workspace_id);

create table if not exists public.crm_notices (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  kind         text not null check (kind in ('mention', 'reply', 'assigned', 'shared', 'workflow', 'sequence', 'import', 'email_request')),
  title        text not null,
  body         text not null default '',
  link         text not null default '/crm',
  actor        uuid,
  action       jsonb check (action is null or (jsonb_typeof(action) = 'object' and pg_column_size(action) <= 8192)),        -- something to answer right there
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists crm_notices_user_idx on public.crm_notices (user_id, workspace_id, created_at desc);
create index if not exists crm_notices_unread_idx on public.crm_notices (user_id, workspace_id) where read_at is null;
create index if not exists crm_notices_ws_idx on public.crm_notices (workspace_id);

create table if not exists public.crm_unsubscribes (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email        text not null check (email = lower(btrim(email)) and length(email) between 3 and 320),
  at           timestamptz not null default now(),
  reason       text check (reason in ('link', 'reply', 'bounce', 'hand', 'unsubscribed', 'bounced')),       -- (none, and "unsubscribed", read as link; "bounced" as bounce)
  by           uuid,                                      -- who added it by hand
  primary key (workspace_id, email)
);

-- ---------- Ask ----------
-- a chat with Ask is its own person's: admins can't see it either
create table if not exists public.crm_chats (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title        text not null default 'New chat' check (length(btrim(title)) between 1 and 80),
  turns        jsonb not null default '[]' check (jsonb_typeof(turns) = 'array' and jsonb_array_length(turns) <= 200 and octet_length(turns::text) <= 524288),
  context      jsonb check (context is null or (jsonb_typeof(context) = 'object' and pg_column_size(context) <= 16384)),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_chats_user_idx on public.crm_chats (user_id, workspace_id, updated_at desc);
create index if not exists crm_chats_ws_idx on public.crm_chats (workspace_id);

create table if not exists public.crm_prompts (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title        text not null check (length(btrim(title)) between 1 and 120),
  text         text not null check (length(btrim(text)) between 1 and 4000),
  shared       boolean not null default false,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_prompts_ws_idx on public.crm_prompts (workspace_id);

create table if not exists public.crm_ai_profiles (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text         text not null default '' check (length(text) <= 2000),
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists crm_ai_profiles_user_idx on public.crm_ai_profiles (user_id);

-- service only: how many times the AI looked something up on the web that day
create table if not exists public.crm_research (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day          date not null,
  used         integer not null default 0 check (used >= 0),
  primary key (workspace_id, day)
);

-- ---------- imports, duplicates, forgetting ----------
create table if not exists public.crm_imports (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind         text not null default 'records' check (kind in ('records', 'notes', 'tasks')),
  name         text not null default '' check (length(name) <= 200),
  object_id    uuid references public.crm_objects (id) on delete set null,
  list_id      uuid references public.crm_lists (id) on delete set null,
  status       text not null default 'draft' check (status in ('draft', 'running', 'done', 'undone')),
  plan         jsonb check (plan is null or pg_column_size(plan) <= 262144),            -- the screen's own: never the file's rows
  counts       jsonb not null default '{}' check (jsonb_typeof(counts) = 'object' and pg_column_size(counts) <= 4096),
  made         jsonb not null default '{}',            -- how many it has added, counted here as they go in: by object, or "notes" or "tasks". The page may be closed before it hears.
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz,
  undone_at    timestamptz
);
create index if not exists crm_imports_ws_idx on public.crm_imports (workspace_id, created_at desc);
create index if not exists crm_imports_object_idx on public.crm_imports (object_id) where object_id is not null;
create index if not exists crm_imports_list_idx on public.crm_imports (list_id) where list_id is not null;

-- service only: what an import made, so it can be taken back
create table if not exists public.crm_import_items (
  import_id    uuid not null references public.crm_imports (id) on delete cascade,
  what         text not null check (what in ('record', 'note', 'task')),
  ref_id       uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  at           timestamptz not null default clock_timestamp(),
  kept         boolean not null default false,            -- an undo left it, as someone had changed it since
  primary key (import_id, what, ref_id)
);
create index if not exists crm_import_items_ws_idx on public.crm_import_items (workspace_id);
create index if not exists crm_import_items_ref_idx on public.crm_import_items (ref_id);

-- service only: pairs somebody said aren't the same
create table if not exists public.crm_not_duplicates (
  a            uuid not null references public.crm_records (id) on delete cascade,
  b            uuid not null references public.crm_records (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  by           uuid,
  at           timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);
create index if not exists crm_not_duplicates_b_idx on public.crm_not_duplicates (b);
create index if not exists crm_not_duplicates_ws_idx on public.crm_not_duplicates (workspace_id);

-- service only: where a record went when it was merged into another, so its old address and every old link still lead somewhere
create table if not exists public.crm_merged (
  id           uuid primary key,                          -- the one that's no longer there
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  into_id      uuid not null references public.crm_records (id) on delete cascade,
  at           timestamptz not null default now()
);
create index if not exists crm_merged_into_idx on public.crm_merged (into_id);
create index if not exists crm_merged_ws_idx on public.crm_merged (workspace_id);

-- service only: people someone asked to be forgotten, as a code nobody can read an address out of, and the secret it's made with
create table if not exists public.crm_forgotten (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code         text not null check (length(code) = 64),
  at           timestamptz not null default now(),
  opt_out      text check (opt_out in ('link', 'reply', 'hand', 'unsubscribed')),      -- they'd opted out of email too, and still have if they're ever added again
  primary key (workspace_id, code)
);
create table if not exists public.crm_forget_keys (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  secret       text not null check (length(secret) >= 32)
);
$part$);

-- ============================================================ 2. small helpers

-- One of the codes in types.ts, then a sentence for people; DETAIL is {"attributeId", "recordId", "row"}.
create or replace function public.crm_fail(p_code text, p_message text, p_detail jsonb default null)
returns void language plpgsql set search_path = public as $$
begin
  raise exception '%', p_code || ' ' || p_message
    using errcode = case p_code when 'CRM_FORBIDDEN' then '42501' else 'P0001' end,
          detail = coalesce(jsonb_strip_nulls(p_detail), '{}'::jsonb)::text;
end; $$;

create or replace function public.crm_detail(p_attribute uuid default null, p_record uuid default null, p_row integer default null)
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_strip_nulls(jsonb_build_object('attributeId', p_attribute, 'recordId', p_record, 'row', p_row));
$$;

create or replace function public.crm_uuid(p text) returns uuid language sql immutable set search_path = public as $$
  select case when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid end;
$$;

-- The app sends camelCase, the tables are snake_case: either works as the keys of an argument.
create or replace function public.crm_snake(p jsonb) returns jsonb language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p) = 'object' then
    coalesce((select jsonb_object_agg(lower(regexp_replace(e.key, '([A-Z])', '_\1', 'g')), e.value) from jsonb_each(p) e), '{}'::jsonb)
  else '{}'::jsonb end;
$$;

create or replace function public.crm_slug(p_title text, p_taken text[] default '{}') returns text
language plpgsql immutable set search_path = public as $$
declare base text; i integer := 2;
begin
  base := lower(coalesce(p_title, ''));
  base := translate(base, 'àáâãäåāçćčďèéêëēęěìíîïīłñńňòóôõöøōřśšșțťùúûüūůýÿžźż', 'aaaaaaacccdeeeeeeeiiiiilnnnooooooorsssttuuuuuuyyzzz');
  base := regexp_replace(replace(regexp_replace(base, '[''’]', '', 'g'), '&', ' and '), '[^a-z0-9]+', '_', 'g');
  base := rtrim(left(btrim(base, '_'), 48), '_');
  if base = '' then base := 'field'; end if;
  if base ~ '^[0-9]' then base := 'n_' || base; end if;
  if not (base = any (p_taken)) then return base; end if;
  while (base || '_' || i) = any (p_taken) loop i := i + 1; end loop;
  return base || '_' || i;
end; $$;

/* Lower case, without accents: "José" is found by "jose". */
create or replace function public.crm_fold(p text) returns text language sql immutable set search_path = public as $$
  select translate(lower(coalesce(p, '')), 'àáâãäåāçćčďèéêëēęěìíîïīłñńňòóôõöøōřśšșțťùúûüūůýÿžźż', 'aaaaaaacccdeeeeeeeiiiiilnnnooooooorsssttuuuuuuyyzzz');
$$;

create or replace function public.crm_color(p text) returns text language sql immutable set search_path = public as $$
  select case when p in ('grey', 'blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'violet') then p else 'grey' end;
$$;

-- Mail providers anyone can have an address at: never somebody's company.
create or replace function public.crm_public_domain(p text) returns boolean language sql immutable set search_path = public as $$
  select lower(coalesce(p, '')) ~ '^(gmail|googlemail|outlook|hotmail|live|msn|windowslive|passport|yahoo|ymail|rocketmail|aol|aim|icloud|me|mac|proton|protonmail|pm|gmx|web|mail|email|fastmail|hey|zoho|zohomail|tutanota|tuta|tutamail|yandex|ya|inbox|list|bk|rambler|qq|163|126|139|sina|foxmail|naver|daum|hanmail|kakao|rediffmail|libero|virgilio|tiscali|alice|tin|orange|wanadoo|free|sfr|laposte|neuf|t-online|freenet|arcor|btinternet|btopenworld|btconnect|virginmedia|virgin|sky|talktalk|ntlworld|blueyonder|plusnet|o2|comcast|verizon|att|sbcglobal|bellsouth|cox|charter|earthlink|juno|optonline|shaw|rogers|sympatico|telus|bigpond|optusnet|xtra|mailinator|guerrillamail|yopmail|duck|privaterelay\.appleid|users\.noreply\.github)\.(com|co\.uk|co|net|org|uk|fr|de|it|es|ca|com\.au|net\.au|com\.br|co\.in|in|co\.jp|jp|ie|nl|be|at|ch|se|no|dk|fi|pl|pt|ru|me|eu|ch|cn|com\.cn|co\.kr|kr|co\.nz|us|info|com\.mx|com\.ar|com\.sg|com\.hk|ne\.jp|co\.za|io)$';
$$;

-- ---------- who's asking ----------
-- The crm_svc_* twins say who they act for here, for the length of their call: {"depth", "trusted", "source", "run"}.
-- Only they set it (a signed-in person has no way to), and crm_ctx_close puts back what was there.
create or replace function public.crm_ctx() returns jsonb language sql stable set search_path = public as $$
  select coalesce(nullif(current_setting('kanbo.crm_ctx', true), '')::jsonb, '{}'::jsonb);
$$;
create or replace function public.crm_trusted() returns boolean language sql stable set search_path = public as $$
  select coalesce((public.crm_ctx() ->> 'trusted')::boolean, false);
$$;
create or replace function public.crm_depth() returns integer language sql stable set search_path = public as $$
  select coalesce((public.crm_ctx() ->> 'depth')::integer, 0);
$$;

-- Acting for a person by hand (Ask, filling a cell, sending their email), their own access is checked. Acting
-- by itself (nobody named, a workflow or sequence step, a sync), Kanbo may do what the workspace set up.
create or replace function public.crm_ctx_open(p_actor uuid, p_depth integer, p_source text, p_run uuid default null) returns jsonb
language plpgsql set search_path = public as $$
declare prev jsonb;
begin
  prev := jsonb_build_object('ctx', coalesce(current_setting('kanbo.crm_ctx', true), ''),
                             'claims', coalesce(current_setting('request.jwt.claims', true), ''));
  perform set_config('kanbo.crm_ctx', jsonb_build_object(
    'depth', greatest(coalesce(p_depth, 0), 0), 'source', p_source, 'run', p_run,
    'trusted', p_actor is null or coalesce(p_depth, 0) > 0
               or coalesce(p_source, '') in ('email', 'calendar', 'workflow', 'sequence', 'system'))::text, true);
  perform set_config('request.jwt.claims', case when p_actor is null then ''
    else jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text end, true);
  return prev;
end; $$;
create or replace function public.crm_ctx_close(p_prev jsonb) returns void
language plpgsql set search_path = public as $$
begin
  perform set_config('kanbo.crm_ctx', p_prev ->> 'ctx', true);
  perform set_config('request.jwt.claims', p_prev ->> 'claims', true);
end; $$;

-- What a save says it came from. A person's own call can't claim to be Kanbo, a workflow or a sync.
create or replace function public.crm_source(p text) returns text language sql stable set search_path = public as $$
  select case when public.crm_ctx() ? 'depth' then
                case when p in ('person', 'import', 'email', 'calendar', 'workflow', 'sequence', 'enrichment', 'ai', 'api', 'merge', 'system', 'form') then p else 'system' end
              when p in ('person', 'import', 'ai', 'api') then p else 'person' end;
$$;
-- "Checked by the database when a person, import, workflow or the API saves": not when Kanbo files an email.
create or replace function public.crm_strict(p_source text) returns boolean language sql immutable set search_path = public as $$
  select p_source in ('person', 'import', 'workflow', 'ai', 'api', 'form');
$$;

create or replace function public.crm_lvl(p text) returns integer language sql immutable set search_path = public as $$
  select case p when '1' then 1 when '2' then 2 when '3' then 3 else 0 end;
$$;
-- 'owner' | 'admin' | 'member', else null (guests, invited, outside, suspended, unapproved)
create or replace function public.crm_role_of(p_user uuid, p_ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when r.role in ('owner', 'admin', 'member') then r.role end
    from (select coalesce(
            (select m.role from public.workspace_members m where m.workspace_id = p_ws and m.user_id = p_user and m.status = 'active' limit 1),
            (select 'owner' from public.workspaces w where w.id = p_ws and w.owner_id = p_user)) as role) r
   where p_user is not null
     and not exists (select 1 from public.profiles p where p.id = p_user and (coalesce(p.suspended, false) or not coalesce(p.approved, true)));
$$;
create or replace function public.crm_level_of(p_user uuid, p_ws uuid, p_access jsonb) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select case when r.role in ('owner', 'admin') then 3
           else greatest(public.crm_lvl(p_access ->> 'workspace'), public.crm_lvl((p_access -> 'members') ->> p_user::text)) end
    from (select public.crm_role_of(p_user, p_ws) as role) r where r.role is not null), 0);
$$;
/* 0 none, 1 read, 2 read and write, 3 full. */
create or replace function public.crm_level(ws uuid, access jsonb) returns integer
language sql stable security definer set search_path = public as $$
  select case when public.crm_trusted() then 3
              when not public.api_scope_ok(ws) then 0
              else public.crm_level_of(auth.uid(), ws, access) end;
$$;
/* In this workspace's CRM at all: an active owner, admin or member. */
create or replace function public.crm_in(p_ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.crm_trusted() or (public.api_scope_ok(p_ws) and public.crm_role_of(auth.uid(), p_ws) is not null);
$$;
create or replace function public.crm_admin(p_ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.crm_trusted() or (public.api_scope_ok(p_ws) and coalesce(public.crm_role_of(auth.uid(), p_ws) in ('owner', 'admin'), false));
$$;

-- ---------- sets for row-level security ----------
-- Policies say "object_id in (select crm_readable_objects())": worked out once for a query, however many rows it reads.
create or replace function public.crm_my_workspaces() returns setof uuid
language sql stable security definer set search_path = public as $$
  select x.id from (
    select m.workspace_id as id from public.workspace_members m where m.user_id = auth.uid() and m.status = 'active'
    union
    select w.id from public.workspaces w where w.owner_id = auth.uid()) x
  where auth.uid() is not null and public.api_scope_ok(x.id) and public.crm_role_of(auth.uid(), x.id) is not null;
$$;
create or replace function public.crm_objects_at(p_level integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select o.id from public.crm_objects o
   where o.workspace_id in (select public.crm_my_workspaces()) and public.crm_level_of(auth.uid(), o.workspace_id, o.access) >= p_level;
$$;
create or replace function public.crm_lists_at(p_level integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select l.id from public.crm_lists l
   where l.workspace_id in (select public.crm_my_workspaces()) and l.object_id in (select public.crm_objects_at(1))
     and public.crm_level_of(auth.uid(), l.workspace_id, l.access) >= p_level;
$$;
create or replace function public.crm_readable_objects() returns setof uuid
language sql stable security definer set search_path = public as $$ select public.crm_objects_at(1); $$;
create or replace function public.crm_writable_objects() returns setof uuid
language sql stable security definer set search_path = public as $$ select public.crm_objects_at(2); $$;
create or replace function public.crm_readable_lists() returns setof uuid
language sql stable security definer set search_path = public as $$ select public.crm_lists_at(1); $$;
create or replace function public.crm_writable_lists() returns setof uuid
language sql stable security definer set search_path = public as $$ select public.crm_lists_at(2); $$;
/* Can they read every object and every list there? A workflow's runs can hold what's in any of them. */
create or replace function public.crm_open_workspaces() returns setof uuid
language sql stable security definer set search_path = public as $$
  select w.id from (select public.crm_my_workspaces() as id) w
   where not exists (select 1 from public.crm_objects o where o.workspace_id = w.id and public.crm_level_of(auth.uid(), w.id, o.access) < 1)
     and not exists (select 1 from public.crm_lists l where l.workspace_id = w.id and l.id not in (select public.crm_readable_lists()));
$$;
/* The "CRM tasks" projects, past ones too, of the workspaces the caller is a guest in: the CRM isn't for guests, its tasks included.
   (rows 1, cost 1: Kanbo's own policies ask it. Left to guess a thousand, Postgres reads every task to show a page of comments.) */
create or replace function public.crm_guest_hidden_projects() returns setof text
language sql stable security definer cost 1 rows 1 set search_path = public as $$
  select unnest(s.past_project_ids || s.tasks_project_id)::text
    from public.crm_settings s join public.workspace_members m on m.workspace_id = s.workspace_id
   where m.user_id = auth.uid() and m.status = 'active' and m.role = 'guest' and s.tasks_project_id is not null;
$$;

-- ---------- one thing at a time ----------
create or replace function public.crm_object_level(p_object uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select public.crm_level(o.workspace_id, o.access) from public.crm_objects o where o.id = p_object), 0);
$$;
create or replace function public.crm_list_level(p_list uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select case when public.crm_level(o.workspace_id, o.access) < 1 then 0 else public.crm_level(l.workspace_id, l.access) end
    from public.crm_lists l join public.crm_objects o on o.id = l.object_id where l.id = p_list), 0);
$$;
create or replace function public.crm_record_level(p_record uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select public.crm_level(o.workspace_id, o.access)
    from public.crm_records r join public.crm_objects o on o.id = r.object_id where r.id = p_record), 0);
$$;
/* The same question about somebody else: may they be told about this record? */
create or replace function public.crm_record_level_of(p_user uuid, p_record uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select public.crm_level_of(p_user, o.workspace_id, o.access)
    from public.crm_records r join public.crm_objects o on o.id = r.object_id where r.id = p_record), 0);
$$;
create or replace function public.crm_list_level_of(p_user uuid, p_list uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select case when public.crm_level_of(p_user, o.workspace_id, o.access) < 1 then 0 else public.crm_level_of(p_user, l.workspace_id, l.access) end
    from public.crm_lists l join public.crm_objects o on o.id = l.object_id where l.id = p_list), 0);
$$;
/* Of these records, the ones in this workspace the caller has at least this level on, in the order given. */
create or replace function public.crm_allowed(p_ws uuid, p_ids uuid[], p_level integer) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(x.id order by x.n), '{}')
    from (select u.id, min(u.n) as n from unnest(p_ids) with ordinality u(id, n) group by u.id) x
    join public.crm_records r on r.id = x.id and r.workspace_id = p_ws
   where r.object_id in (select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= p_level);
$$;

/* One writer at a time per workspace: see the note at the top. */
create or replace function public.crm_lock(p_ws uuid) returns void language sql set search_path = public as $$
  select pg_advisory_xact_lock(hashtextextended('kanbo-crm:' || p_ws::text, 62));
$$;

create or replace function public.crm_person(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '') from public.profiles p where p.id = p_user),
                  (select btrim(m.name) from public.workspace_members m where m.user_id = p_user and btrim(m.name) <> '' order by m.created_at limit 1),
                  (select nullif(p.email, '') from public.profiles p where p.id = p_user), 'Someone');
$$;

create or replace function public.crm_record_path(p_record uuid, p_tab text default null) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select '/crm/o/' || o.slug || '/' || r.id::text || coalesce('/' || p_tab, '')
    from public.crm_records r join public.crm_objects o on o.id = r.object_id where r.id = p_record), '/crm');
$$;

/* A notice for one person, unless it's their own doing or they're not in the CRM. */
create or replace function public.crm_notify(p_ws uuid, p_user uuid, p_kind text, p_title text, p_body text, p_link text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or p_user is not distinct from auth.uid() or public.crm_ctx() ? 'quiet' or public.crm_role_of(p_user, p_ws) is null then return; end if;
  insert into public.crm_notices (workspace_id, user_id, kind, title, body, link, actor)
  values (p_ws, p_user, p_kind, left(p_title, 300), left(coalesce(p_body, ''), 500), p_link, auth.uid());
end; $$;

/* Access as it's stored: levels 0-3, and only people who are in this CRM. p_keep always has full access (whoever made it). */
create or replace function public.crm_clean_access(p_ws uuid, p_access jsonb, p_keep uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'workspace', case when p_access ->> 'workspace' in ('0', '1', '2', '3') then (p_access ->> 'workspace')::integer else 2 end,
    'members', coalesce((select jsonb_object_agg(e.key, public.crm_lvl(e.value #>> '{}'))
                  from jsonb_each(case when jsonb_typeof(p_access -> 'members') = 'object' then p_access -> 'members' else '{}'::jsonb end) e
                 where public.crm_uuid(e.key) is not null and public.crm_lvl(e.value #>> '{}') > 0
                   and public.crm_role_of(public.crm_uuid(e.key), p_ws) is not null), '{}'::jsonb)
               || case when p_keep is null then '{}'::jsonb else jsonb_build_object(p_keep::text, 3) end);
$$;

/* Tell the people a list, object, sequence or dashboard was just shared with. */
create or replace function public.crm_tell_shared(p_ws uuid, p_old jsonb, p_new jsonb, p_what text, p_link text) returns void
language plpgsql security definer set search_path = public as $$
declare u text;
begin
  if auth.uid() is null then return; end if;
  for u in select k from jsonb_object_keys(coalesce(p_new -> 'members', '{}'::jsonb)) k
            where public.crm_lvl((p_new -> 'members') ->> k) > greatest(public.crm_lvl((coalesce(p_old, '{}'::jsonb) -> 'members') ->> k), public.crm_lvl(coalesce(p_old, '{}'::jsonb) ->> 'workspace')) loop
    perform public.crm_notify(p_ws, public.crm_uuid(u), 'shared', public.crm_person(auth.uid()) || ' shared ' || p_what || ' with you',
      case public.crm_lvl((p_new -> 'members') ->> u) when 3 then 'You have full access.' when 2 then 'You can edit it.' else 'You can see it.' end, p_link);
  end loop;
end; $$;

-- ============================================================ 3. values

/* Is it a real day? ("2026-02-30" isn't) */
create or replace function public.crm_is_day(p text) returns boolean language sql immutable set search_path = public as $$
  select case when p !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' or p ~ '^0000' then false
    else right(p, 2)::integer <= case substr(p, 6, 2)
      when '02' then case when (left(p, 4)::integer % 4 = 0 and left(p, 4)::integer % 100 <> 0) or left(p, 4)::integer % 400 = 0 then 29 else 28 end
      when '04' then 30 when '06' then 30 when '09' then 30 when '11' then 30 else 31 end end;
$$;
/* Any ISO date and time → "2026-12-26T09:30:00.000Z", as JavaScript writes it. Null when it isn't one. */
create or replace function public.crm_iso(p text) returns text language plpgsql stable set search_path = public as $$
declare t text := btrim(coalesce(p, ''));
begin
  if t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?( ?(Z|z|[+-][0-9]{2}(:?[0-9]{2})?))?)?$' or not public.crm_is_day(left(t, 10)) then return null; end if;
  if length(t) = 10 then t := t || 'T00:00:00Z'; elsif t !~ '(Z|z|[+-][0-9]{2}(:?[0-9]{2})?)$' then t := t || 'Z'; end if;
  return to_char((t::timestamptz) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
exception when others then return null;
end; $$;
create or replace function public.crm_host(p text) returns text language sql immutable set search_path = public as $$
  select case when length(h) between 3 and 253
               and h ~ '^([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+([a-z][a-z0-9-]{0,61}[a-z0-9]|xn--[a-z0-9-]+)$' then h end
    from (select rtrim(lower(btrim(coalesce(p, ''))), '.') as h) x;
$$;
create or replace function public.crm_email(p text) returns text language sql immutable set search_path = public as $$
  select case when position('@' in e) > 1 and length(split_part(e, '@', 1)) <= 64 and e ~ '^[^[:space:]@"(),:;<>\[\]\\]+@[^@]+$'
               and split_part(e, '@', 1) !~ '^\.|\.$|\.\.' and public.crm_host(split_part(e, '@', 2)) is not null
              then split_part(e, '@', 1) || '@' || public.crm_host(split_part(e, '@', 2)) end
    from (select lower(regexp_replace(btrim(coalesce(p, '')), '^mailto:', '', 'i')) as e) x;
$$;
create or replace function public.crm_domain(p text) returns text language sql immutable set search_path = public as $$
  select public.crm_host(regexp_replace(regexp_replace(regexp_replace(split_part(split_part(split_part(
           regexp_replace(lower(btrim(coalesce(p, ''))), '^([a-z][a-z0-9+.-]*:)?//', ''), '/', 1), '?', 1), '#', 1), '^.*@', ''), ':[0-9]+$', ''), '^www[0-9]?\.(?=.+\.)', ''));
$$;
create or replace function public.crm_phone(p text) returns text language sql immutable set search_path = public as $$
  select case when t ~ '^\+[1-9][0-9]{6,14}$' then t end
    from (select regexp_replace(regexp_replace(regexp_replace(btrim(coalesce(p, '')), '\(0\)', '', 'g'), '[[:space:]().\-]', '', 'g'), '^00', '+') as t) x;
$$;
create or replace function public.crm_url(p text) returns text language plpgsql immutable set search_path = public as $$
declare t text := btrim(coalesce(p, '')); m text[]; port text;
begin
  if t = '' or length(t) > 2000 or t ~ '[[:space:][:cntrl:]<>"]' then return null; end if;
  if t !~ '^[A-Za-z][A-Za-z0-9+.-]*://' then
    if t ~ '^[A-Za-z][A-Za-z0-9+.-]*:($|[^0-9])' then return null; end if;           -- javascript:, data:, mailto:
    t := 'https://' || regexp_replace(t, '^//', '');
  end if;
  m := regexp_match(t, '^(https?)://([^/?#]+)(.*)$', 'i');
  if m is null or position('@' in m[2]) > 0 then return null; end if;
  port := coalesce(substring(m[2] from ':[0-9]{1,5}$'), '');
  if public.crm_host(left(m[2], length(m[2]) - length(port))) is null then return null; end if;
  return lower(m[1]) || '://' || public.crm_host(left(m[2], length(m[2]) - length(port))) || port || case when m[3] = '/' then '' else m[3] end;
end; $$;

create or replace function public.crm_quote(p text) returns text language sql immutable set search_path = public as $$
  select '“' || case when length(coalesce(p, '')) > 40 then left(p, 39) || '…' else coalesce(p, '') end || '”';
$$;

/* Which types can hold several values. (A record link is always an array, even when only one is allowed.) */
create or replace function public.crm_can_multi(p_type text) returns boolean language sql immutable set search_path = public as $$
  select p_type in ('select', 'user', 'email', 'phone', 'domain', 'record');
$$;
create or replace function public.crm_can_unique(p_type text) returns boolean language sql immutable set search_path = public as $$
  select p_type in ('text', 'number', 'email', 'phone', 'domain', 'url');
$$;
create or replace function public.crm_computed(p_type text) returns boolean language sql immutable set search_path = public as $$
  select p_type in ('formula', 'interaction', 'strength');
$$;

/* A relationship to things that are all switched off. Nobody sees those, so no page or form has it, and nobody can be asked for it: like an archived one. */
create or replace function public.crm_shut(p_type text, p_config jsonb) returns boolean language sql stable set search_path = public as $$
  select p_type = 'record' and coalesce(jsonb_array_length(p_config -> 'objects'), 0) > 0
     and not exists (select 1 from public.crm_objects o where o.enabled and o.id in (select public.crm_uuid(x) from jsonb_array_elements_text(p_config -> 'objects') x));
$$;

/* A stored value as a list of texts: ids, addresses, or the one thing. */
create or replace function public.crm_texts(p jsonb) returns text[] language sql immutable set search_path = public as $$
  select case jsonb_typeof(p) when 'array' then array(select jsonb_array_elements_text(p)) when 'null' then '{}'::text[]
              when 'object' then array[coalesce(p ->> 'full', p::text)] else case when p is null then '{}'::text[] else array[p #>> '{}'] end end;
$$;
create or replace function public.crm_ids(p jsonb) returns uuid[] language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p) = 'array' then array(select e.x::uuid from jsonb_array_elements_text(p) with ordinality e(x, n) where e.x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' order by e.n) else '{}'::uuid[] end;
$$;

/* The one gate every value goes through: checks it against its attribute and returns the canonical form, or SQL null
   when it's empty. p_old is what's there now (a teammate who has left, an archived option or a linked record the
   caller can't see may stay, but not be newly chosen). p_objects: the objects the caller can read. */
create or replace function public.crm_value(a public.crm_attributes, v jsonb, p_old jsonb, p_objects uuid[], p_record uuid default null, p_row integer default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  k text := jsonb_typeof(v); s text; n numeric; items text[]; outs text[] := '{}'; x text; c text; o jsonb; had text[]; j jsonb;
  bad jsonb := public.crm_detail(a.id, p_record, p_row);
begin
  if v is null or k = 'null' then return null; end if;
  if public.crm_computed(a.type) then
    perform public.crm_fail('CRM_READONLY', a.title || ' is worked out by Kanbo, so it can’t be edited.', bad);
  end if;
  if a.type in ('text', 'url', 'number', 'currency', 'rating', 'checkbox', 'date', 'timestamp') and k in ('array', 'object') then
    if k = 'array' and jsonb_array_length(v) = 0 then return null; end if;
    if k = 'array' and jsonb_array_length(v) = 1 and jsonb_typeof(v -> 0) not in ('array', 'object') then
      return public.crm_value(a, v -> 0, p_old, p_objects, p_record, p_row);
    end if;
    perform public.crm_fail('CRM_INVALID', a.title || ' takes one value.', bad);
  end if;
  s := case when k in ('string', 'number', 'boolean') then v #>> '{}' end;
  if k = 'string' and btrim(s, E' \t\r\n') = '' then return null; end if;

  case a.type
  when 'text' then
    s := btrim(regexp_replace(s, E'\r\n?', E'\n', 'g'), E' \t\n');
    if length(s) > 50000 then perform public.crm_fail('CRM_INVALID', a.title || ' is too long. Keep it under 50,000 characters.', bad); end if;
    return to_jsonb(s);

  when 'number', 'currency' then
    if k = 'boolean' or (k = 'string' and btrim(s) !~ '^[+-]?([0-9]{1,30}(\.[0-9]{0,30})?|\.[0-9]{1,30})([eE][+-]?[0-9]{1,2})?$') then
      perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || case a.type when 'currency' then ' isn’t an amount.' else ' isn’t a number.' end, bad);
    end if;
    n := btrim(s)::numeric;
    if abs(n) >= 1e15 then perform public.crm_fail('CRM_INVALID', a.title || ' is too large a number.', bad); end if;
    return to_jsonb(trim_scale(round(n, 12)));

  when 'rating' then
    if k = 'boolean' or btrim(s) !~ '^[0-5](\.0+)?$' then perform public.crm_fail('CRM_INVALID', 'A rating is a whole number from 1 to 5.', bad); end if;
    n := trunc(btrim(s)::numeric);
    return case when n = 0 then null else to_jsonb(n::integer) end;

  when 'checkbox' then
    if k = 'boolean' then return v; end if;
    if lower(btrim(s)) in ('true', 'false') then return to_jsonb(lower(btrim(s)) = 'true'); end if;
    perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || ' isn’t yes or no.', bad);

  when 'date' then
    s := btrim(s);
    if public.crm_is_day(left(s, 10)) and (length(s) = 10 or public.crm_iso(s) is not null) then return to_jsonb(left(s, 10)); end if;
    perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || ' isn’t a date. Use the form 2026-04-03.', bad);

  when 'timestamp' then
    x := public.crm_iso(s);
    if x is not null then return to_jsonb(x); end if;
    perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || ' isn’t a date and time.', bad);

  when 'url' then
    x := public.crm_url(s);
    if x is not null then return to_jsonb(x); end if;
    perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || ' isn’t a web address.', bad);

  when 'name' then
    if k = 'object' then
      j := jsonb_build_object(
        'first', left(btrim(regexp_replace(case when jsonb_typeof(v -> 'first') = 'string' then v ->> 'first' else '' end, '[[:space:]]+', ' ', 'g')), 200),
        'last', left(btrim(regexp_replace(case when jsonb_typeof(v -> 'last') = 'string' then v ->> 'last' else '' end, '[[:space:]]+', ' ', 'g')), 200),
        'full', left(btrim(regexp_replace(case when jsonb_typeof(v -> 'full') = 'string' then v ->> 'full' else '' end, '[[:space:]]+', ' ', 'g')), 400));
      if j ->> 'full' = '' then j := j || jsonb_build_object('full', btrim((j ->> 'first') || ' ' || (j ->> 'last'))); end if;
      if j ->> 'full' = '' then return null; end if;
      if j ->> 'first' = '' and j ->> 'last' = '' then return public.crm_value(a, j -> 'full', p_old, p_objects, p_record, p_row); end if;
      return j;
    elsif k = 'string' then
      s := left(btrim(regexp_replace(s, '[[:space:]]+', ' ', 'g')), 400);
      return jsonb_build_object('full', s, 'last', case when position(' ' in s) > 0 then regexp_replace(s, '^.* ', '') else '' end,
                                'first', case when position(' ' in s) > 0 then regexp_replace(s, ' [^ ]*$', '') else s end);
    end if;
    perform public.crm_fail('CRM_INVALID', a.title || ' takes a name.', bad);

  when 'location' then
    if k <> 'object' then perform public.crm_fail('CRM_INVALID', a.title || ' takes a place.', bad); end if;
    j := '{}';
    foreach x in array array['line1', 'city', 'region', 'postcode', 'country'] loop
      if v ? x and jsonb_typeof(v -> x) not in ('string', 'null') then perform public.crm_fail('CRM_INVALID', a.title || ' takes a place.', bad); end if;
      s := left(btrim(regexp_replace(coalesce(v ->> x, ''), '[[:space:]]+', ' ', 'g')), 300);
      if s <> '' then
        if x = 'country' then
          if s !~* '^[a-z]{2}$' then perform public.crm_fail('CRM_INVALID', public.crm_quote(s) || ' isn’t a two-letter country code.', bad); end if;
          s := upper(s);
        end if;
        j := j || jsonb_build_object(x, s);
      end if;
    end loop;
    return nullif(j, '{}'::jsonb);
  else null;
  end case;

  -- the rest are one or several texts: options, people, records, addresses
  if k = 'array' then
    if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) not in ('string', 'null')) then
      perform public.crm_fail('CRM_INVALID', a.title || ' has a value that isn’t text.', bad);
    end if;
    items := array(select btrim(e.x) from jsonb_array_elements_text(v) with ordinality e(x, n) where btrim(coalesce(e.x, '')) <> '' order by e.n);
  elsif k = 'string' then items := array[btrim(s)];
  else perform public.crm_fail('CRM_INVALID', a.title || ' has a value that isn’t text.', bad); end if;
  if cardinality(items) > (case when a.type = 'record' then 10000 else 200 end) then
    perform public.crm_fail('CRM_LIMIT', a.title || ' has too many values.', bad);
  end if;
  had := public.crm_texts(p_old);

  if a.type = 'record' then
    outs := array(select lower(i.x) from unnest(items) with ordinality i(x, n) group by lower(i.x) order by min(i.n));
    select i.x into x from unnest(outs) i(x) where public.crm_uuid(i.x) is null limit 1;
    if x is not null then perform public.crm_fail('CRM_INVALID', a.title || ' links to a record that doesn’t exist.', bad); end if;
    if not a.multi and cardinality(outs) > 1 then
      perform public.crm_fail('CRM_INVALID', a.title || ' takes one record, and this has ' || cardinality(outs) || '.', bad);
    end if;
    select i.x into x from unnest(outs) i(x)
     where not (i.x = any (had)) and not exists (
       select 1 from public.crm_records r where r.id = i.x::uuid and r.workspace_id = a.workspace_id and r.object_id = any (p_objects)
          and (coalesce(jsonb_array_length(a.config -> 'objects'), 0) = 0 or (a.config -> 'objects') ? r.object_id::text)) limit 1;
    if x is not null then perform public.crm_fail('CRM_INVALID', a.title || ' links to a record that isn’t there, or can’t be linked.', bad); end if;
    return case when cardinality(outs) = 0 then null else to_jsonb(outs) end;
  end if;

  foreach x in array items loop
    if a.type in ('select', 'status') then
      select e into o from jsonb_array_elements(coalesce(a.config -> 'options', '[]'::jsonb)) e where e ->> 'id' = x limit 1;
      if o is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(x) || ' isn’t one of the options for ' || a.title || '.', bad); end if;
      if coalesce((o ->> 'archived')::boolean, false) and not (x = any (had)) then
        perform public.crm_fail('CRM_INVALID', public.crm_quote(o ->> 'title') || ' is archived. Restore it in settings to use it.', bad);
      end if;
      c := x;
    elsif a.type = 'user' then
      c := lower(x);
      if not (c = any (had)) and (public.crm_uuid(c) is null or public.crm_role_of(public.crm_uuid(c), a.workspace_id) is null) then
        perform public.crm_fail('CRM_INVALID', a.title || ' takes a teammate in this workspace.', bad);
      end if;
    elsif a.type = 'email' then
      c := public.crm_email(x);
      if c is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(x) || ' isn’t an email address.', bad); end if;
    elsif a.type = 'phone' then
      c := public.crm_phone(x);
      if c is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(x) || ' isn’t a phone number with its country code, like +44 20 7946 0000.', bad); end if;
    elsif a.type = 'domain' then
      c := public.crm_domain(x);
      if c is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(x) || ' isn’t a website address, like acme.com.', bad); end if;
    end if;
    if not (c = any (outs)) then outs := outs || c; end if;
  end loop;
  if cardinality(outs) = 0 then return null; end if;
  if a.multi and a.type <> 'status' then return to_jsonb(outs); end if;
  if cardinality(outs) > 1 then
    perform public.crm_fail('CRM_INVALID', a.title || ' takes one value, and this has ' || cardinality(outs) || '.', bad);
  end if;
  return to_jsonb(outs[1]);
end; $$;

/* A new record's or entry's starting value: a real one, or a token worked out now. */
create or replace function public.crm_default(a public.crm_attributes, p_objects uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d jsonb := a.default_value;
begin
  if d is null or jsonb_typeof(d) = 'null' or public.crm_computed(a.type) then return null; end if;
  if jsonb_typeof(d) = 'object' and d ? 'token' then
    d := case when d ->> 'token' = 'me' and a.type = 'user' then to_jsonb(auth.uid()::text)
              when d ->> 'token' = 'today' and a.type = 'date' then to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD'))
              when d ->> 'token' = 'today' and a.type = 'timestamp' then to_jsonb(now()) end;
  end if;
  if d is null then return null; end if;
  -- a default that no longer fits (its option went, its teammate left) is no default: never a reason to refuse a record
  begin return public.crm_value(a, d, null, p_objects); exception when raise_exception or insufficient_privilege then return null; end;
end; $$;

create or replace function public.crm_put(p_values jsonb, p_key text, p_value jsonb) returns jsonb language sql immutable set search_path = public as $$
  select case when p_value is null then p_values - p_key else p_values || jsonb_build_object(p_key, p_value) end;
$$;

/* The key a unique attribute's value takes in crm_unique: AB-1 and ab-1 are one, as Settings has it (clashes in attributeModel.ts).
   The value itself is kept as it was typed. */
create or replace function public.crm_key(p text) returns text language sql immutable set search_path = public as $$
  select case when octet_length(x) > 1000 then 'md5:' || md5(x) else x end from lower(btrim(p)) x;
$$;
create or replace function public.crm_keys(p jsonb) returns text[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct public.crm_key(t.x)), '{}') from unnest(public.crm_texts(p)) t(x);
$$;

-- ============================================================ 4. rules, history, events

/* Does a record match a filter? The same answers as the app's own (filter.ts), over the object's own attributes:
   and/or groups inside each other; text without case or accents; days in UTC; null for a condition nobody has
   finished, which counts for nothing. An operator it doesn't know, a deleted attribute, one Kanbo works out, and a
   column reached through a relationship match nothing, so a rule built on one stays quiet. */
create or replace function public.crm_num(p text) returns numeric language sql immutable set search_path = public as $$
  select case when replace(btrim(p), ',', '') ~ '^[+-]?([0-9]{1,30}(\.[0-9]{1,30})?|\.[0-9]{1,30})$' then replace(btrim(p), ',', '')::numeric end;
$$;
/* A day, or a moment to the minute, as text that sorts. */
create or replace function public.crm_when(p text, p_days boolean) returns text language sql stable set search_path = public as $$
  select case when lower(btrim(p)) in ('today', '$today') then to_char(now() at time zone 'UTC', 'YYYY-MM-DD')
              when public.crm_is_day(btrim(p)) then btrim(p)
              when p_days then left(public.crm_iso(p), 10) else left(public.crm_iso(p), 16) end;
$$;
create or replace function public.crm_match(p_filter jsonb, p_values jsonb, p_name text, p_me uuid, p_deep integer default 0) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  e jsonb; hit boolean; seen boolean := false; k text; op text; a public.crm_attributes; t text; v jsonb; w jsonb; rg jsonb; vs text[]; ws text[]; ns numeric[]; n numeric; lo text; hi text; d text; today date; yes boolean;
begin
  if p_filter is null or jsonb_typeof(p_filter) = 'null' then return null; end if;
  if jsonb_typeof(p_filter) <> 'object' or p_deep > 10 then return false; end if;
  if p_filter ? 'items' then
    if jsonb_typeof(p_filter -> 'items') <> 'array' then return null; end if;
    for e in select x from jsonb_array_elements(p_filter -> 'items') x loop
      hit := public.crm_match(e, p_values, p_name, p_me, p_deep + 1);
      if hit is null then continue; end if;
      seen := true;
      if p_filter ->> 'join' = 'or' and hit then return true; end if;
      if p_filter ->> 'join' is distinct from 'or' and not hit then return false; end if;
    end loop;
    return case when seen then p_filter ->> 'join' is distinct from 'or' end;
  end if;

  if jsonb_typeof(p_filter -> 'col') is distinct from 'object' or jsonb_typeof(p_filter #> '{col,attr}') is distinct from 'string' then return false; end if;
  if jsonb_typeof(p_filter #> '{col,via}') = 'array' and jsonb_array_length(p_filter #> '{col,via}') > 0 then return false; end if;
  k := p_filter #>> '{col,attr}'; op := coalesce(p_filter ->> 'op', ''); w := p_filter -> 'value';
  if op not in ('is', 'is_not', 'any_of', 'none_of', 'all_of', 'empty', 'not_empty', 'contains', 'not_contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'before', 'after', 'on', 'between', 'within', 'was') then return false; end if;
  if k = '$name' then t := 'text'; v := to_jsonb(nullif(p_name, ''));
  else
    select x.* into a from public.crm_attributes x where x.id = public.crm_uuid(k);
    if a.id is null or public.crm_computed(a.type) then return false; end if;
    t := a.type; v := nullif(p_values -> k, 'null'::jsonb);
  end if;
  if op in ('empty', 'not_empty') then return (case when t = 'checkbox' then v is distinct from 'true'::jsonb else v is null end) = (op = 'empty'); end if;

  ws := array(select x from unnest(case when jsonb_typeof(w) = 'object' then array[coalesce(w ->> 'token', w ->> 'id', '')] else public.crm_texts(w) end) x where btrim(x) <> '');
  vs := public.crm_texts(v);

  if t = 'checkbox' then
    if cardinality(ws) = 0 then return null; end if;
    return (v is not distinct from 'true'::jsonb) = ((lower(ws[1]) in ('true', 'yes', '1', 'on')) <> (op in ('is_not', 'none_of')));

  elsif t in ('number', 'currency', 'rating') then
    n := case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric end;
    if op = 'between' then
      ns := case when jsonb_typeof(w) = 'object' then array[public.crm_num(coalesce(w ->> 'from', w ->> 'min')), public.crm_num(coalesce(w ->> 'to', w ->> 'max'))]
                 when jsonb_typeof(w) = 'array' then array[public.crm_num(w ->> 0), public.crm_num(w ->> 1)] else array[public.crm_num(w #>> '{}'), null] end;
      if ns[1] is null and ns[2] is null then return null; end if;
      if ns[1] > ns[2] then ns := array[ns[2], ns[1]]; end if;
      return coalesce(n >= coalesce(ns[1], n) and n <= coalesce(ns[2], n), false);
    end if;
    ns := array(select public.crm_num(x) from unnest(ws) x where public.crm_num(x) is not null);
    if cardinality(ns) = 0 then return null; end if;
    return case when op in ('is', 'any_of', 'all_of', 'on') then coalesce(n = any (ns), false) when op in ('is_not', 'none_of') then not coalesce(n = any (ns), false)
                when op in ('gt', 'after') then coalesce(n > ns[1], false) when op = 'gte' then coalesce(n >= ns[1], false) when op in ('lt', 'before') then coalesce(n < ns[1], false) when op = 'lte' then coalesce(n <= ns[1], false)
                when op = 'contains' then exists (select 1 from unnest(ns) x where position(trim_scale(x)::text in v #>> '{}') > 0) when op = 'not_contains' then not exists (select 1 from unnest(ns) x where position(trim_scale(x)::text in v #>> '{}') > 0)
                else false end;

  elsif t in ('date', 'timestamp') then
    if op in ('within', 'between') then
      rg := case when jsonb_typeof(p_filter -> 'range') = 'object' then p_filter -> 'range' when jsonb_typeof(w) = 'object' then w end;
      if rg ? 'unit' then
        if coalesce(rg ->> 'unit', '') not in ('day', 'week', 'month', 'quarter', 'year') then return false; end if;
        today := (now() at time zone 'UTC')::date; n := least(greatest(coalesce(round(public.crm_num(rg ->> 'n')), 0), 0), 10000);
        if rg ->> 'dir' = 'last' then lo := to_char(today - (n || case when rg ->> 'unit' = 'quarter' then ' months' else ' ' || (rg ->> 'unit') || 's' end)::interval * case when rg ->> 'unit' = 'quarter' then 3 else 1 end, 'YYYY-MM-DD'); hi := to_char(today, 'YYYY-MM-DD');
        elsif rg ->> 'dir' = 'next' then lo := to_char(today, 'YYYY-MM-DD'); hi := to_char(today + (n || case when rg ->> 'unit' = 'quarter' then ' months' else ' ' || (rg ->> 'unit') || 's' end)::interval * case when rg ->> 'unit' = 'quarter' then 3 else 1 end, 'YYYY-MM-DD');
        elsif rg ->> 'dir' = 'previous' then lo := to_char(date_trunc(rg ->> 'unit', today::timestamp) - greatest(n, 1)::double precision * case when rg ->> 'unit' = 'quarter' then interval '3 months' else ('1 ' || (rg ->> 'unit'))::interval end, 'YYYY-MM-DD'); hi := to_char(date_trunc(rg ->> 'unit', today::timestamp) - interval '1 day', 'YYYY-MM-DD');
        else lo := to_char(date_trunc(rg ->> 'unit', today::timestamp), 'YYYY-MM-DD'); hi := to_char(date_trunc(rg ->> 'unit', today::timestamp) + case when rg ->> 'unit' = 'quarter' then interval '3 months' else ('1 ' || (rg ->> 'unit'))::interval end - interval '1 day', 'YYYY-MM-DD'); end if;
      elsif rg is not null then lo := public.crm_when(rg ->> 'from', true); hi := public.crm_when(rg ->> 'to', true);
      elsif op = 'within' then return null;
      else lo := public.crm_when(ws[1], true); hi := public.crm_when(ws[2], true); end if;
      if lo is null and hi is null then return null; end if;
      if lo > hi then d := lo; lo := hi; hi := d; end if;
      return coalesce(left(vs[1], 10) >= coalesce(lo, '0') and left(vs[1], 10) <= coalesce(hi, '9999-99-99'), false);
    end if;
    d := public.crm_when(ws[1], t = 'date');
    if d is null then return null; end if;
    k := left(vs[1], length(d));
    return case when op in ('is', 'any_of', 'on') then coalesce(k = d, false) when op in ('is_not', 'none_of') then not coalesce(k = d, false) when op in ('before', 'lt') then coalesce(k < d, false)
                when op in ('after', 'gt') then coalesce(k > d, false) when op = 'gte' then coalesce(k >= d, false) when op = 'lte' then coalesce(k <= d, false) else false end;

  elsif t in ('select', 'status', 'user', 'record') and op not in ('contains', 'not_contains', 'starts_with', 'ends_with') then
    if t = 'user' then ws := array(select coalesce(case when lower(x) in ('$me', 'me') then p_me::text else lower(x) end, '-') from unnest(ws) x);
    elsif t = 'record' then ws := array(select lower(x) from unnest(ws) x);
    else ws := array(select coalesce((select o ->> 'id' from jsonb_array_elements(coalesce(a.config -> 'options', '[]'::jsonb)) o where o ->> 'id' = x or public.crm_fold(o ->> 'title') = public.crm_fold(btrim(x)) order by o ->> 'id' = x desc limit 1), x) from unnest(ws) x); end if;
    if cardinality(ws) = 0 then return null; end if;
    return case when op in ('is', 'any_of', 'was') then vs && ws when op in ('is_not', 'none_of') then not (vs && ws) when op = 'all_of' then vs @> ws else false end;
  end if;

  -- words: what a person would read there, against what was typed
  if op in ('gt', 'gte', 'lt', 'lte', 'between') then return false; end if;
  if cardinality(ws) = 0 then return null; end if;
  if op in ('before', 'after', 'on', 'within', 'was') then return false; end if;
  yes := op in ('is', 'is_not', 'any_of', 'none_of', 'all_of');
  if t in ('select', 'status') then vs := array(select o ->> 'title' from jsonb_array_elements(coalesce(a.config -> 'options', '[]'::jsonb)) o where o ->> 'id' = any (vs));
  elsif t = 'user' then vs := array(select public.crm_person(public.crm_uuid(x)) from unnest(vs) x);
  elsif t = 'record' then vs := array(select r.name from public.crm_records r where r.id = any (public.crm_ids(v)));
  elsif t = 'location' then vs := case when v is null then '{}' when yes then array_remove(array[v ->> 'city', v ->> 'country', concat_ws(', ', v ->> 'city', v ->> 'country')], null) else array[concat_ws(', ', v ->> 'line1', v ->> 'line2', v ->> 'city', v ->> 'region', v ->> 'postcode', v ->> 'country')] end;
  elsif t = 'phone' then                                         -- "07700" and "+44 7700" both find +447700…
    vs := array(select regexp_replace(x, '[^0-9]', '', 'g') from unnest(vs) x);
    ws := array(select q.y from (select case when x ~ '^\s*(\+|00)' then regexp_replace(regexp_replace(x, '[^0-9]', '', 'g'), '^00', '')
                                             when yes then regexp_replace(regexp_replace(x, '[^0-9]', '', 'g'), '^0', '44') else regexp_replace(regexp_replace(x, '[^0-9]', '', 'g'), '^0+', '') end as y,
                                        not yes and op = 'starts_with' and x !~ '^\s*(\+|00)' as home from unnest(ws) x) p(y, home) cross join lateral (select p.y union all select '44' || p.y where p.home) q(y) where p.y <> '');
    if cardinality(ws) = 0 then return op in ('is_not', 'none_of', 'not_contains'); end if;
  elsif t = 'url' then
    vs := array(select regexp_replace(regexp_replace(x, '^https?://(www\.)?', '', 'i'), '/$', '') from unnest(vs) x); ws := array(select regexp_replace(regexp_replace(btrim(x), '^https?://(www\.)?', '', 'i'), '/$', '') from unnest(ws) x);
  elsif t = 'domain' then ws := array(select regexp_replace(regexp_replace(regexp_replace(btrim(x), '^(https?://)?([^@/]*@)?(www\.)?', '', 'i'), '[/?#].*$', ''), '\.$', '') from unnest(ws) x);
  elsif t = 'email' and yes then ws := array(select regexp_replace(btrim(x), '^mailto:', '', 'i') from unnest(ws) x); end if;
  vs := array(select btrim(public.crm_fold(x)) from unnest(vs) x where x is not null); ws := array(select btrim(public.crm_fold(x)) from unnest(ws) x where btrim(x) <> '');
  if cardinality(ws) = 0 then return null; end if;
  return case when op in ('is', 'any_of') then vs && ws when op in ('is_not', 'none_of') then not (vs && ws) when op = 'all_of' then vs @> ws
              when op = 'contains' then exists (select 1 from unnest(vs) x, unnest(ws) y where position(y in x) > 0) when op = 'not_contains' then not exists (select 1 from unnest(vs) x, unnest(ws) y where position(y in x) > 0)
              when op = 'starts_with' then exists (select 1 from unnest(vs) x, unnest(ws) y where left(x, length(y)) = y) else exists (select 1 from unnest(vs) x, unnest(ws) y where right(x, length(y)) = y) end;
end; $$;

create or replace function public.crm_rule_broken(ru public.crm_rules, p_values jsonb, p_name text) returns boolean
language sql stable set search_path = public as $$
  select case when not coalesce(public.crm_match(ru.when_filter, p_values, p_name, auth.uid()), true) then false
    else case ru.must
      when 'filled' then not (p_values ? ru.attribute_id::text)
      when 'empty' then p_values ? ru.attribute_id::text and p_values -> ru.attribute_id::text is distinct from 'false'::jsonb
      else not (p_values ? ru.attribute_id::text) or not (public.crm_texts(p_values -> ru.attribute_id::text) <@ ru."values") end end;
$$;

/* Required attributes and rules, for one record about to have p_new. An edit is refused only for what it breaks:
   a record that was already short of something can still be edited elsewhere. p_touched: the attributes that changed. */
create or replace function public.crm_enforce(p_object uuid, p_record uuid, p_old jsonb, p_new jsonb, p_name text, p_new_record boolean, p_touched uuid[], p_row integer)
returns void language plpgsql stable security definer set search_path = public as $$
declare a record; ru public.crm_rules;
begin
  select x.id, x.title into a from public.crm_attributes x
   where x.object_id = p_object and x.required and not x.archived and not public.crm_computed(x.type) and not (p_new ? x.id::text)
     and (p_new_record or x.id = any (p_touched)) and not public.crm_shut(x.type, x.config) order by x.position limit 1;
  if found then
    perform public.crm_fail('CRM_REQUIRED', a.title || ' is required.', public.crm_detail(a.id, case when p_new_record then null else p_record end, p_row));
  end if;
  for ru in select x.* from public.crm_rules x join public.crm_attributes y on y.id = x.attribute_id and not y.archived and not public.crm_shut(y.type, y.config)
             where x.object_id = p_object and x.enabled order by x.created_at, x.id loop
    if public.crm_rule_broken(ru, p_new, p_name)
       and (p_new_record or ru.attribute_id = any (p_touched) or p_old is null or not public.crm_rule_broken(ru, p_old, p_name)) then
      select x.title into a from public.crm_attributes x where x.id = ru.attribute_id;
      perform public.crm_fail('CRM_RULE', case ru.must when 'filled' then a.title || ' needs a value' when 'empty' then a.title || ' has to be empty' else a.title || ' can’t have this value' end
        || case when btrim(ru.name) = '' then '.' else ' (' || btrim(ru.name) || ').' end, public.crm_detail(ru.attribute_id, case when p_new_record then null else p_record end, p_row));
    end if;
  end loop;
end; $$;

/* One line of history. A link list longer than 100 keeps only what was taken away (old) and added (new). */
create or replace function public.crm_log(p_ws uuid, p_object uuid, p_record uuid, p_entry uuid, p_list uuid, p_attribute uuid, p_kind text, p_old jsonb, p_new jsonb, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare o jsonb := p_old; n jsonb := p_new;
begin
  if jsonb_typeof(coalesce(o, '[]')) = 'array' and jsonb_typeof(coalesce(n, '[]')) = 'array'
     and greatest(jsonb_array_length(coalesce(o, '[]')), jsonb_array_length(coalesce(n, '[]'))) > 100 then
    -- (as sets: comparing each with each is minutes of work for a company of a few thousand)
    o := (select jsonb_agg(q.x) from (select x from jsonb_array_elements(coalesce(p_old, '[]')) x except select x from jsonb_array_elements(coalesce(p_new, '[]')) x) q);
    n := (select jsonb_agg(q.x) from (select x from jsonb_array_elements(coalesce(p_new, '[]')) x except select x from jsonb_array_elements(coalesce(p_old, '[]')) x) q);
  end if;
  insert into public.crm_changes (workspace_id, object_id, record_id, entry_id, list_id, attribute_id, kind, old_value, new_value, actor, source, at)
  values (p_ws, p_object, p_record, p_entry, p_list, p_attribute, p_kind, o, n, auth.uid(), p_source, clock_timestamp());
end; $$;

/* Where a change with no source of its own came from. */
create or replace function public.crm_from() returns text language sql stable set search_path = public as $$
  select case when public.crm_ctx() ? 'depth' then coalesce(nullif(public.crm_ctx() ->> 'source', ''), case when public.crm_trusted() then 'system' else 'person' end) else 'person' end;
$$;

/* Something happened: one row for every published, switched-on workflow it starts. Workflows starting workflows stop
   at depth 5: what the fifth run would have started is noted too, with that run's own ID, for the server to say so on it.
   The object, list and attribute are matched here; a trigger's own filter is checked when it runs. Whoever
   published the workflow has to be able to read what it happened to, now: a run tells them what's in it. */
create or replace function public.crm_emit(p_ws uuid, p_type text, p_object uuid, p_list uuid, p_record uuid, p_entry uuid, p_attribute uuid, p_payload jsonb, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare run uuid := public.crm_uuid(public.crm_ctx() ->> 'run');
begin
  if public.crm_depth() > 5 or (public.crm_depth() = 5 and run is null) or public.crm_ctx() ? 'quiet' then return; end if;
  insert into public.crm_events (workspace_id, workflow_id, type, object_id, list_id, record_id, entry_id, attribute_id, payload, actor, source, depth, run_id)
  select p_ws, w.id, p_type, p_object, p_list, p_record, p_entry, p_attribute, coalesce(p_payload, '{}'::jsonb), auth.uid(), p_source, public.crm_depth(), run
    from public.crm_workflows w
    cross join lateral (select coalesce((w.published -> 'trigger') -> 'config', '{}'::jsonb) as c) t
   where w.workspace_id = p_ws and w.enabled and w.published is not null and (w.published -> 'trigger') ->> 'type' = p_type
     and public.crm_role_of(w.published_by, p_ws) is not null          -- it runs as whoever published it: nothing waits for someone who's left
     and case when p_type in ('record_created', 'record_updated') then t.c ->> 'objectId' = p_object::text
              when p_type = 'value_changed' then t.c ->> 'objectId' = p_object::text and t.c ->> 'attributeId' = p_attribute::text
              when p_type = 'activity_logged' then coalesce(t.c ->> 'kindId', '') in ('', coalesce(p_payload ->> 'kindId', '')) and coalesce(t.c ->> 'objectId', '') in ('', p_object::text)
              when p_type = 'entry_added' then t.c ->> 'listId' = p_list::text
              when p_type = 'entry_updated' then t.c ->> 'listId' = p_list::text and coalesce(t.c ->> 'attributeId', '') = coalesce(p_attribute::text, '')
              else coalesce(t.c ->> 'objectId', '') in ('', p_object::text) end
     and (p_object is null or exists (select 1 from public.crm_objects o where o.id = p_object and public.crm_level_of(w.published_by, p_ws, o.access) >= 1))
     and (p_list is null or exists (select 1 from public.crm_lists l where l.id = p_list and public.crm_level_of(w.published_by, p_ws, l.access) >= 1));
end; $$;
create or replace function public.crm_has_workflows(p_ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.crm_workflows w where w.workspace_id = p_ws and w.enabled and w.published is not null);
$$;

-- ============================================================ 5. saving records

/* A record's display name: the attribute its object is called by (p_by), else its Name, else its first email address or website. */
drop function if exists public.crm_label(public.crm_attributes[], jsonb);
create or replace function public.crm_label(p_attrs public.crm_attributes[], p_values jsonb, p_by uuid default null) returns text
language sql immutable set search_path = public as $$
  select coalesce((select left(t.x, 500) from (
    select case a.type when 'name' then (p_values -> a.id::text) ->> 'full'
                       when 'select' then (select o.x ->> 'title' from jsonb_array_elements(a.config -> 'options') o(x) where o.x ->> 'id' = (public.crm_texts(p_values -> a.id::text))[1] limit 1)
                       else (public.crm_texts(p_values -> a.id::text))[1] end as x,
           case when a.id = p_by then -1 when a.slug = 'name' then 0 when a.type = 'name' then 1 when a.type = 'email' then 2 else 3 end as k, a.position as p
      from unnest(p_attrs) a where (a.id = p_by or a.slug = 'name' or a.type in ('name', 'email', 'domain')) and not a.archived and not public.crm_computed(a.type)) t
    where coalesce(btrim(t.x), '') <> '' order by t.k, t.p limit 1), '');
$$;
/* What else finds it: emails, domains, phone numbers. */
create or replace function public.crm_find_keys(p_attrs public.crm_attributes[], p_values jsonb) returns text
language sql immutable set search_path = public as $$
  select left(coalesce(public.crm_fold(string_agg(x.t, ' ')), ''), 4000)
    from unnest(p_attrs) a cross join lateral unnest(public.crm_texts(p_values -> a.id::text)) x(t)
   where a.type in ('email', 'domain', 'phone') and not a.archived;
$$;

/* Write one side of a link on a record someone didn't edit directly: values, history, events. False: nothing to change. */
/* What else a record is found by: job titles and other text, web addresses, towns, and whatever has to be unique. */
create or replace function public.crm_find_more(p_attrs public.crm_attributes[], p_values jsonb) returns text
language sql immutable set search_path = public as $$
  select left(coalesce(public.crm_fold(string_agg(x.t, ' ' order by a.position, a.id, x.n)), ''), 2000)
    from unnest(p_attrs) a
    cross join lateral (
      select left(case when a.type = 'url' then regexp_replace(e.v #>> '{}', '^https?://(www\.)?', '') when jsonb_typeof(e.v) = 'object' then (select string_agg(o.value, ' ' order by o.key) from jsonb_each_text(e.v) o where coalesce(o.value, '') <> '') else e.v #>> '{}' end, 500) as t, e.n
        from jsonb_array_elements(case jsonb_typeof(p_values -> a.id::text) when 'array' then p_values -> a.id::text when 'null' then '[]'::jsonb else case when p_values ? a.id::text then jsonb_build_array(p_values -> a.id::text) else '[]'::jsonb end end) with ordinality e(v, n)) x
   where (a.type in ('text', 'url', 'location') or (a."unique" and a.type not in ('email', 'domain', 'phone', 'name'))) and not a.archived and x.t <> '';
$$;
create or replace function public.crm_set_link(p_record uuid, b public.crm_attributes, p_ids uuid[], p_source text, p_events boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare r record; n jsonb;
begin
  select x.id, x.workspace_id, x.object_id, x."values" -> b.id::text as v into r from public.crm_records x where x.id = p_record for update;
  if not found then return false; end if;
  n := case when cardinality(p_ids) = 0 then null else to_jsonb(p_ids::text[]) end;
  if n is not distinct from r.v then return false; end if;
  update public.crm_records x set "values" = public.crm_put(x."values", b.id::text, n), updated_at = clock_timestamp() where x.id = p_record;
  perform public.crm_log(r.workspace_id, r.object_id, r.id, null, null, b.id, 'value', r.v, n, p_source);
  if p_events then
    perform public.crm_emit(r.workspace_id, 'value_changed', r.object_id, null, r.id, null, b.id, jsonb_build_object('old', r.v, 'new', n), p_source);
    perform public.crm_emit(r.workspace_id, 'record_updated', r.object_id, null, r.id, null, null, jsonb_build_object('attributes', jsonb_build_array(b.id)), p_source);
  end if;
  return true;
end; $$;
create or replace function public.crm_links(p_record uuid, p_attribute uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select public.crm_ids((select r."values" -> p_attribute::text from public.crm_records r where r.id = p_record));
$$;

/* p_record's attribute a went from p_old to p_new: make the other side (attribute b) agree. A "one" side moves: whoever
   had it lets go. Returns every (record, attribute) it changed, flat: record, attribute, record, attribute… */
create or replace function public.crm_sync_links(a public.crm_attributes, b public.crm_attributes, p_record uuid, p_old uuid[], p_new uuid[], p_source text, p_events boolean)
returns uuid[] language plpgsql security definer set search_path = public as $$
declare y uuid; z uuid; cur uuid[]; zc uuid[]; done uuid[] := '{}';
begin
  for y in select x from unnest(p_old) x where not (x = any (p_new)) order by x loop
    cur := public.crm_links(y, b.id);
    if p_record = any (cur) and public.crm_set_link(y, b, array_remove(cur, p_record), p_source, p_events) then done := done || y || b.id; end if;
  end loop;
  for y in select x from unnest(p_new) x where not (x = any (p_old)) order by x loop
    cur := public.crm_links(y, b.id);
    if p_record = any (cur) then continue; end if;
    if not b.multi then
      foreach z in array cur loop
        zc := public.crm_links(z, a.id);
        if y = any (zc) and public.crm_set_link(z, a, array_remove(zc, y), p_source, p_events) then done := done || z || a.id; end if;
      end loop;
      cur := '{}';
    end if;
    if public.crm_set_link(y, b, cur || p_record, p_source, p_events) then done := done || y || b.id; end if;
  end loop;
  return done;
end; $$;

/* The company of a new person's email address: the one with that domain (or a domain above it), or, when the
   workspace says so, a new one. Never for a mail provider's domain. Null when there's nothing to link. */
create or replace function public.crm_company_for(p_ws uuid, p_people uuid, p_emails text[], p_source text) returns uuid
language plpgsql security definer set search_path = public as $$
declare comp public.crm_objects; dom public.crm_attributes; nam public.crm_attributes; e text; h text; t text; hit uuid; own boolean; s public.crm_settings; made record;
begin
  select o.* into comp from public.crm_objects o where o.workspace_id = p_ws and o.slug = 'companies' and o.enabled;
  if not found or public.crm_level(comp.workspace_id, comp.access) < 1 then return null; end if;
  select x.* into dom from public.crm_attributes x where x.object_id = comp.id and x.slug = 'domains' and x.type = 'domain' and x."unique" and not x.archived;
  if not found then return null; end if;
  select x.* into s from public.crm_settings x where x.workspace_id = p_ws;
  foreach e in array p_emails loop
    h := public.crm_host(split_part(e, '@', 2));
    if h is null or public.crm_public_domain(h) then continue; end if;
    t := h;
    loop
      select u.record_id into hit from public.crm_unique u where u.attribute_id = dom.id and u.value = t;
      if found then return hit; end if;
      exit when array_length(string_to_array(t, '.'), 1) <= 2;
      t := substr(t, position('.' in t) + 1);
    end loop;
    if coalesce(s.create_companies, false) and public.crm_level(comp.workspace_id, comp.access) >= 2
       and not (h = any (coalesce(s.block_list, '{}'))) then
      select x.* into nam from public.crm_attributes x where x.object_id = comp.id and x.slug = 'name' and x.type = 'text' and not x.archived;
      begin
        select * into made from public.crm_apply(p_ws, comp.id, jsonb_build_array(jsonb_build_object('values',
          jsonb_build_object(dom.id::text, case when dom.multi then jsonb_build_array(h) else to_jsonb(h) end)
          || case when nam.id is null then '{}'::jsonb else jsonb_build_object(nam.id::text, public.crm_name_of_host(h)) end)), p_source, true, null);
        return made.o_saved[1];
      exception when raise_exception then return null;      -- companies need more than a domain here (a required attribute, a rule): leave the person without one
      end;
    end if;
  end loop;
  return null;
end; $$;
/* "mail.blue-river.co.uk" → "Blue River" */
create or replace function public.crm_name_of_host(p text) returns text language sql immutable set search_path = public as $$
  select initcap(replace(case when n >= 3 and s[n - 1] in ('co', 'com', 'org', 'net', 'ac', 'gov', 'ltd', 'plc', 'me') and length(s[n]) = 2 then s[n - 2] else s[greatest(n - 1, 1)] end, '-', ' '))
    from (select string_to_array(p, '.') as s, array_length(string_to_array(p, '.'), 1) as n) x;
$$;

/* A link to several records, saved by someone who can't open all of them: the ones they can't see stay. They couldn't have
   meant to take them off, and taking them off would change the hidden record too. */
create or replace function public.crm_keep_unseen(p_ws uuid, p_old jsonb, p_new jsonb, p_objects uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when cardinality(h.ids) = 0 then p_new else to_jsonb(public.crm_texts(p_new) || h.ids) end
    from (select coalesce(array_agg(o.x order by o.n), '{}') as ids from unnest(public.crm_texts(p_old)) with ordinality o(x, n)
           where not (o.x = any (public.crm_texts(p_new)))
             and exists (select 1 from public.crm_records r where r.id = public.crm_uuid(o.x) and r.workspace_id = p_ws and not (r.object_id = any (p_objects)))) h;
$$;

/* Two people can be in a cell that holds several (options, teammates, links, addresses) at once. So a change to one that says
   what the cell held when it was begun (p_from) is what was added and what was taken away, put on top of what's there now:
   nobody's choice is lost to somebody else's. Things stay in the order they're in, new ones last, unless the order is what was
   changed ("Make main"): then it's theirs, with what's come in meanwhile after it. src/crm/data/several.ts is the same. */
create or replace function public.crm_onto(p_now jsonb, p_from jsonb, p_to jsonb) returns jsonb language plpgsql immutable set search_path = public as $$
declare n text[] := public.crm_texts(p_now); f text[] := public.crm_texts(p_from); t text[] := public.crm_texts(p_to); done text[];
begin
  if n = f then return p_to; end if;
  if t = array(select q.x from unnest(f) with ordinality q(x, i) where q.x = any (t) order by q.i) || array(select q.x from unnest(t) with ordinality q(x, i) where not (q.x = any (f)) order by q.i) then
    done := array(select q.x from unnest(n) with ordinality q(x, i) where not (q.x = any (f)) or q.x = any (t) order by q.i)
         || array(select q.x from unnest(t) with ordinality q(x, i) where not (q.x = any (f)) and not (q.x = any (n)) order by q.i);
  else
    done := array(select q.x from unnest(t) with ordinality q(x, i) where not (q.x = any (f)) or q.x = any (n) order by q.i)
         || array(select q.x from unnest(n) with ordinality q(x, i) where not (q.x = any (f)) and not (q.x = any (t)) order by q.i);
  end if;
  return case when cardinality(done) > 0 then to_jsonb(done) end;
end; $$;

/* The heart of it: create and change records of one object, all or nothing. Every caller has checked nothing: access,
   types, required, unique, rules, links, history, notices and events are all done here. p_rows: [{id?, values, from?, logoUrl?,
   create?}] (create: true makes a new record under the id given, to bring one back or to name it before saving; from: what a
   cell that holds several said when the change to it was begun, see crm_onto).
   p_row: the row number to report when the caller is going through its own rows one at a time. p_also: values (by
   attribute) that count as already there, for a merge. */
create or replace function public.crm_apply(p_ws uuid, p_object uuid, p_rows jsonb, p_source text, p_check_limit boolean, p_row integer, p_also jsonb default null, out o_saved uuid[], out o_related uuid[])
language plpgsql security definer set search_path = public as $$
declare
  obj public.crm_objects; attrs public.crm_attributes[]; a public.crm_attributes; b public.crm_attributes;
  keys text[]; readable uuid[]; checked boolean := public.crm_strict(p_source); flows boolean; actor uuid := auth.uid();
  rw jsonb; i integer; at integer; patch jsonb; k text; rid uuid; r public.crm_records; fresh boolean; ov jsonb; nv jsonb; before jsonb; vals jsonb; label text; logo text;
  c_attr public.crm_attributes[]; c_old jsonb[]; c_new jsonb[]; j integer; touched uuid[]; news integer := 0;
  company public.crm_attributes; mail public.crm_attributes; found_co uuid;
  far uuid[] := '{}';                                   -- (record, attribute) pairs changed on the other side of a link
  d_attr uuid[] := '{}'; d_far uuid[] := '{}';          -- links whose other side holds many: written once per record, at the end
  u_attr uuid[] := '{}'; u_val text[] := '{}'; u_rec uuid[] := '{}'; u_row integer[] := '{}';
  n_user uuid[] := '{}'; n_rec uuid[] := '{}'; n_title text[] := '{}';
  cur uuid[]; nxt uuid[]; x record; y uuid; back timestamptz; addrs text[];
begin
  o_saved := '{}'; o_related := '{}';
  if jsonb_typeof(p_rows) is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'There’s nothing to save.'); end if;
  if jsonb_array_length(p_rows) > 500 then perform public.crm_fail('CRM_LIMIT', 'Save up to 500 records at a time.'); end if;
  select o.* into obj from public.crm_objects o where o.id = p_object and o.workspace_id = p_ws;
  if not found or public.crm_level(obj.workspace_id, obj.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of record isn’t here any more.'); end if;
  if public.crm_level(obj.workspace_id, obj.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see ' || obj.plural || ' but not change them.'); end if;
  perform public.crm_lock(p_ws);

  select array_agg(t order by t.position, t.id) into attrs from public.crm_attributes t where t.object_id = p_object;
  attrs := coalesce(attrs, '{}');
  keys := array(select t.id::text from unnest(attrs) t);
  readable := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  flows := public.crm_has_workflows(p_ws);
  if obj.slug = 'people' then
    select t.* into company from unnest(attrs) t where t.slug = 'company' and t.type = 'record' and not t.archived;
    select t.* into mail from unnest(attrs) t where t.type = 'email' and not t.archived order by t.position limit 1;
  end if;

  for rw, i in select e.v, (e.n - 1)::integer from jsonb_array_elements(p_rows) with ordinality e(v, n) loop
    at := coalesce(p_row, i);
    if jsonb_typeof(rw) <> 'object' or jsonb_typeof(coalesce(rw -> 'values', '{}'::jsonb)) <> 'object' then
      perform public.crm_fail('CRM_INVALID', 'This row isn’t a record.', public.crm_detail(null, null, at));
    end if;
    patch := coalesce(rw -> 'values', '{}'::jsonb);
    if nullif(rw ->> 'id', '') is not null and public.crm_uuid(rw ->> 'id') is null then
      perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.', public.crm_detail(null, null, at));
    end if;
    rid := public.crm_uuid(rw ->> 'id');
    fresh := rid is null or coalesce(rw -> 'create' = 'true'::jsonb, false);
    if fresh then
      r := null; rid := coalesce(rid, gen_random_uuid()); before := '{}'; news := news + 1;
      if exists (select 1 from public.crm_records t where t.id = rid) then
        perform public.crm_fail('CRM_INVALID', 'That record already exists.', public.crm_detail(null, null, at));
      end if;
    else
      select t.* into r from public.crm_records t where t.id = rid and t.object_id = p_object and t.workspace_id = p_ws for update;
      if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.', public.crm_detail(null, rid, at)); end if;
      before := r."values";
    end if;
    select q into k from jsonb_object_keys(patch) q where not (q = any (keys)) limit 1;
    if found then perform public.crm_fail('CRM_INVALID', 'One of these attributes isn’t part of ' || obj.plural || ' any more.', public.crm_detail(public.crm_uuid(k), case when fresh then null else rid end, at)); end if;

    -- the new values, one attribute at a time
    vals := before; c_attr := '{}'; c_old := '{}'; c_new := '{}'; touched := '{}';
    foreach a in array attrs loop
      k := a.id::text; ov := before -> k;
      if patch ? k then
        if a.archived and patch -> k is distinct from coalesce(ov, 'null'::jsonb) then
          perform public.crm_fail('CRM_READONLY', a.title || ' is archived. Restore it in settings to use it.', public.crm_detail(a.id, case when fresh then null else rid end, at));
        end if;
        nv := case when not fresh and a.multi and a.type <> 'status' and rw -> 'from' ? k then public.crm_onto(ov, rw -> 'from' -> k, patch -> k) else patch -> k end;
        nv := public.crm_value(a, nv, case when p_also ? k then to_jsonb(public.crm_texts(ov) || public.crm_texts(p_also -> k)) else ov end,
                               readable, case when fresh then null else rid end, at);
        if a.type = 'record' and a.multi and ov is not null then nv := public.crm_keep_unseen(p_ws, ov, nv, readable); end if;
        if a.archived then nv := ov; end if;
      elsif fresh and not a.archived then nv := public.crm_default(a, readable);
      else continue; end if;
      if nv is distinct from ov then
        vals := public.crm_put(vals, k, nv);
        c_attr := array_append(c_attr, a); c_old := array_append(c_old, ov); c_new := array_append(c_new, nv); touched := touched || a.id;
      end if;
    end loop;
    if fresh and company.id is not null and mail.id is not null and not (vals ? company.id::text) and not (patch ? company.id::text) and vals ? mail.id::text then
      found_co := public.crm_company_for(p_ws, p_object, public.crm_texts(vals -> mail.id::text), p_source);
      if found_co is not null then
        nv := to_jsonb(array[found_co::text]);
        vals := public.crm_put(vals, company.id::text, nv);
        c_attr := array_append(c_attr, company); c_old := array_append(c_old, null::jsonb); c_new := array_append(c_new, nv); touched := touched || company.id;
        far := far || found_co || company.id;
      end if;
    end if;
    label := case when fresh or cardinality(c_attr) > 0 then public.crm_label(attrs, vals, obj.name_attribute) else r.name end;
    -- someone who asked to be forgotten isn't brought back by a file, the API or a workflow; a person adding them by hand knows they're back
    if checked and exists (select 1 from public.crm_forgotten f where f.workspace_id = p_ws) then
      addrs := array(select t.x from generate_subscripts(c_attr, 1) g cross join lateral unnest(public.crm_texts(c_new[g])) t(x) where (c_attr[g]).type = 'email' and not (t.x = any (public.crm_texts(c_old[g]))));
      if cardinality(addrs) > 0 then
        if p_source in ('person', 'form') then perform public.crm_unforget(p_ws, addrs);
        elsif exists (select 1 from public.crm_svc_forgotten(p_ws, addrs)) then
          perform public.crm_fail('CRM_RULE', 'This person asked to be forgotten. If they’re back, add them by hand.', public.crm_detail(null, null, at));
        end if;
      end if;
    end if;
    if checked then perform public.crm_enforce(p_object, rid, case when fresh then null else before end, vals, label, fresh, touched, at); end if;

    logo := case when fresh then null else r.logo_url end;
    if rw ? 'logoUrl' or rw ? 'logo_url' then
      logo := nullif(btrim(coalesce(rw ->> 'logoUrl', rw ->> 'logo_url', '')), '');
      if logo is not null and (public.crm_url(logo) is null or logo !~* '^https://') then perform public.crm_fail('CRM_INVALID', 'A picture needs a web address starting https://.', public.crm_detail(null, null, at)); end if;
    end if;

    -- the row itself
    if fresh then
      back := null;
      if rw ->> 'id' is not null then
        select max(h.at) into back from public.crm_changes h where h.record_id = rid and h.workspace_id = p_ws and h.object_id = p_object and h.kind = 'deleted';
      end if;
      insert into public.crm_records (id, workspace_id, object_id, name, "values", logo_url, created_at, created_by, created_source, updated_at)
      values (rid, p_ws, p_object, label, vals, logo, clock_timestamp(), actor, p_source, clock_timestamp());
      perform public.crm_log(p_ws, p_object, rid, null, null, null, case when back is null then 'created' else 'restored' end, null, null, p_source);
    elsif cardinality(c_attr) > 0 or logo is distinct from r.logo_url then
      update public.crm_records t set "values" = vals, name = label, logo_url = logo, updated_at = clock_timestamp() where t.id = rid;
    end if;
    if fresh or cardinality(c_attr) > 0 then
      insert into public.crm_search_index (record_id, workspace_id, object_id, name, keys, more)
      values (rid, p_ws, p_object, public.crm_fold(label), public.crm_find_keys(attrs, vals), public.crm_find_more(attrs, vals))
      on conflict (record_id) do update set name = excluded.name, keys = excluded.keys, more = excluded.more
        where (crm_search_index.name, crm_search_index.keys, crm_search_index.more) is distinct from (excluded.name, excluded.keys, excluded.more);
    end if;

    -- history, unique values, links, notices, events
    for j in 1 .. cardinality(c_attr) loop
      a := c_attr[j]; ov := c_old[j]; nv := c_new[j];
      perform public.crm_log(p_ws, p_object, rid, null, null, a.id, 'value', ov, nv, p_source);
      if a."unique" then
        delete from public.crm_unique t where t.attribute_id = a.id and t.record_id = rid and not (t.value = any (public.crm_keys(nv)));
        for k in select q from unnest(public.crm_keys(nv)) q where not (q = any (public.crm_keys(ov))) loop
          u_attr := array_append(u_attr, a.id); u_val := array_append(u_val, k); u_rec := array_append(u_rec, rid); u_row := array_append(u_row, at);
        end loop;
      end if;
      if a.type = 'user' and p_source <> 'import' then
        for y in select q::uuid from unnest(public.crm_texts(nv)) q where not (q = any (public.crm_texts(ov))) loop
          n_user := array_append(n_user, y); n_rec := array_append(n_rec, rid); n_title := array_append(n_title, a.title);
        end loop;
      end if;
      if a.type = 'record' and public.crm_uuid(a.config ->> 'inverse') is not null then
        select t.* into b from public.crm_attributes t where t.id = (a.config ->> 'inverse')::uuid;
        if found then
          cur := public.crm_ids(ov); nxt := public.crm_ids(nv);
          if b.multi and b.object_id <> p_object then
            for y in select q from unnest(cur || nxt) q where (q = any (cur)) <> (q = any (nxt)) loop
              d_attr := array_append(d_attr, a.id); d_far := array_append(d_far, y);
            end loop;
          else far := far || public.crm_sync_links(a, b, rid, cur, nxt, p_source, flows); end if;
        end if;
      end if;
      if flows and not fresh then
        perform public.crm_emit(p_ws, 'value_changed', p_object, null, rid, null, a.id, jsonb_build_object('old', ov, 'new', nv), p_source);
      end if;
    end loop;
    if flows and fresh then perform public.crm_emit(p_ws, 'record_created', p_object, null, rid, null, null, null, p_source);
    elsif flows and cardinality(c_attr) > 0 then
      perform public.crm_emit(p_ws, 'record_updated', p_object, null, rid, null, null, jsonb_build_object('attributes', to_jsonb(touched)), p_source);
    end if;
    o_saved := array_append(o_saved, rid);
  end loop;

  if p_check_limit and news > 0 and (select count(*) from public.crm_records t where t.object_id = p_object) > 50000 then
    perform public.crm_fail('CRM_LIMIT', obj.plural || ' can hold up to 50,000 records.');
  end if;

  -- links whose other side holds many ("Company › Team" while importing people): each far record once
  for x in select distinct q.aid, q.y from unnest(d_attr, d_far) q(aid, y) order by q.aid, q.y loop
    select t.* into a from public.crm_attributes t where t.id = x.aid;
    select t.* into b from public.crm_attributes t where t.id = (a.config ->> 'inverse')::uuid;
    cur := public.crm_links(x.y, b.id);
    nxt := array(select t.id from public.crm_records t where t.id = any (o_saved) and (t."values" -> a.id::text) ? x.y::text order by array_position(o_saved, t.id));
    nxt := array(select q from unnest(cur) with ordinality c(q, n) where not (q = any (o_saved)) or q = any (nxt) order by n)
           || array(select q from unnest(nxt) with ordinality c(q, n) where not (q = any (cur)) order by n);
    if public.crm_set_link(x.y, b, nxt, p_source, flows) then far := far || x.y || b.id; end if;
  end loop;

  -- unique values last, when everyone here has let go of what they gave up, and always in the same order
  for x in select q.aid, q.val, q.rec, q.rw from unnest(u_attr, u_val, u_rec, u_row) q(aid, val, rec, rw) order by q.aid, q.val, q.rw loop
    -- (a later row for the same record may have changed it again)
    select t.* into a from public.crm_attributes t where t.id = x.aid;
    if not exists (select 1 from public.crm_records t where t.id = x.rec and x.val = any (public.crm_keys(t."values" -> x.aid::text))) then continue; end if;
    insert into public.crm_unique (attribute_id, value, record_id, workspace_id) values (x.aid, x.val, x.rec, p_ws) on conflict (attribute_id, value) do nothing;
    if not found then
      select t.record_id into y from public.crm_unique t where t.attribute_id = x.aid and t.value = x.val;
      if y is distinct from x.rec then
        perform public.crm_fail('CRM_UNIQUE', a.title || ' ' || public.crm_quote((select u.w from public.crm_records mine cross join lateral unnest(public.crm_texts(mine."values" -> x.aid::text)) u(w) where mine.id = x.rec and public.crm_key(u.w) = x.val limit 1)) || ' is already used by ' ||
          coalesce(nullif((select t.name from public.crm_records t where t.id = y), ''), 'another record') || '.', public.crm_detail(x.aid, y, x.rw));
      end if;
    end if;
  end loop;

  -- what a link took from (or gave to) other records mustn't break their required attributes or rules. When the caller
  -- can't open that record, they're told so and no more: not its attributes' names, a rule's, or which record it is
  if checked and cardinality(far) > 0 then
    for x in select r2.id, r2.object_id, r2."values" as v, r2.name, array_agg(distinct q.aid) as aids
               from (select far[2 * g - 1] as rec, far[2 * g] as aid from generate_series(1, cardinality(far) / 2) g) q
               join public.crm_records r2 on r2.id = q.rec group by r2.id order by r2.id loop
      if x.object_id = any (readable) then perform public.crm_enforce(x.object_id, x.id, x.v, x.v, x.name, false, x.aids, null);
      else
        begin
          perform public.crm_enforce(x.object_id, x.id, x.v, x.v, x.name, false, x.aids, null);
          continue;
        exception when raise_exception then null; end;
        perform public.crm_fail('CRM_RULE', 'This changes a link that a record you can’t open depends on. Ask a workspace admin to change it.');
      end if;
    end loop;
  end if;
  o_related := array(select distinct far[2 * g - 1] from generate_series(1, cardinality(far) / 2) g where not (far[2 * g - 1] = any (o_saved)));

  -- one notice per person and attribute, however many records this call gave them
  for x in select q.u, q.t, count(distinct q.r) as n, min(q.r::text)::uuid as one from unnest(n_user, n_rec, n_title) q(u, r, t) group by q.u, q.t loop
    if public.crm_level_of(x.u, p_ws, obj.access) < 1 then continue; end if;
    label := case when x.n = 1 then coalesce(nullif((select t.name from public.crm_records t where t.id = x.one), ''), 'a ' || lower(obj.singular)) else x.n || ' ' || lower(obj.plural) end;
    perform public.crm_notify(p_ws, x.u, 'assigned',
      case when actor is null then label || case when x.n = 1 then ' was assigned to you' else ' were assigned to you' end else public.crm_person(actor) || ' assigned ' || label || ' to you' end,
      x.t, case when x.n = 1 then '/crm/o/' || obj.slug || '/' || x.one else '/crm/o/' || obj.slug end);
  end loop;
end; $$;

create or replace function public.crm_gate(p_ws uuid) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_ws is null or not public.crm_in(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'The CRM is for this workspace’s own team.'); end if;
end; $$;
/* These records as rows, in this order, leaving out any the caller can't read. */
create or replace function public.crm_rows(p_ws uuid, p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by i.n), '[]'::jsonb)
    from unnest(public.crm_allowed(p_ws, p_ids, 1)) with ordinality i(id, n) join public.crm_records r on r.id = i.id;
$$;

create or replace function public.crm_save_records(p_ws uuid, p_object uuid, p_rows jsonb, p_source text default 'person') returns jsonb
language plpgsql security definer set search_path = public as $$
declare done record;
begin
  perform public.crm_gate(p_ws);
  select * into done from public.crm_apply(p_ws, p_object, p_rows, public.crm_source(p_source), true, null);
  return jsonb_build_object('saved', public.crm_rows(p_ws, done.o_saved), 'related', public.crm_rows(p_ws, done.o_related));
end; $$;

/* Row by row: find the record by a unique attribute (its id or slug), or "$record_id"; null always creates. A matching
   attribute that holds several values gains the new ones instead of losing its old ones. p_import: the caller's own import
   (crm_save_import), which then knows what these rows made, so it can be taken back. */
drop function if exists public.crm_upsert_records(uuid, uuid, text, text, jsonb, text);
drop function if exists public.crm_svc_upsert_records(uuid, uuid, text, text, jsonb, text, uuid, integer);
create or replace function public.crm_upsert_records(p_ws uuid, p_object uuid, p_match text, p_mode text, p_rows jsonb, p_source text default 'import', p_import uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  obj public.crm_objects; a public.crm_attributes; rw jsonb; i integer; vals jsonb; mv jsonb; hit uuid; out_rows jsonb[] := '{}'; done record; msg text; why text; found_keys text[];
  src text := public.crm_source(p_source); began timestamptz; new_ uuid[]; made_ uuid[] := '{}';
begin
  perform public.crm_gate(p_ws);
  if jsonb_typeof(p_rows) is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'There’s nothing to save.'); end if;
  if jsonb_array_length(p_rows) > 200 then perform public.crm_fail('CRM_LIMIT', 'Send up to 200 rows at a time.'); end if;
  if coalesce(p_mode, '') not in ('create', 'update', 'both') then perform public.crm_fail('CRM_INVALID', 'Choose whether to create, update or both.'); end if;
  select o.* into obj from public.crm_objects o where o.id = p_object and o.workspace_id = p_ws;
  if not found or public.crm_level(obj.workspace_id, obj.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of record isn’t here any more.'); end if;
  if public.crm_level(obj.workspace_id, obj.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see ' || obj.plural || ' but not change them.'); end if;
  if nullif(p_match, '') is not null and p_match <> '$record_id' then
    select t.* into a from public.crm_attributes t where t.object_id = p_object and (t.id::text = p_match or t.slug = p_match) and not t.archived;
    if not found or not a."unique" then perform public.crm_fail('CRM_INVALID', 'Match on an attribute where every value is unique.', public.crm_detail(a.id)); end if;
  end if;
  perform public.crm_lock(p_ws);
  if p_import is not null then perform public.crm_running_import(p_ws, p_import, 'records'); end if;
  if p_mode <> 'update' and (select count(*) from public.crm_records t where t.object_id = p_object) + jsonb_array_length(p_rows) > 50000 then
    perform public.crm_fail('CRM_LIMIT', obj.plural || ' can hold up to 50,000 records.');
  end if;

  for rw, i in select e.v, (e.n - 1)::integer from jsonb_array_elements(p_rows) with ordinality e(v, n) loop
    hit := null;
    begin
      vals := case when jsonb_typeof(rw -> 'values') = 'object' then rw -> 'values' else '{}'::jsonb end;
      mv := coalesce(nullif(rw -> 'matchValue', 'null'::jsonb), nullif(rw -> 'match_value', 'null'::jsonb));
      if p_match = '$record_id' then
        select t.id into hit from public.crm_records t where t.id = public.crm_uuid(btrim(coalesce(mv, rw -> 'id') #>> '{}')) and t.object_id = p_object;
      elsif a.id is not null then
        if mv is null then mv := vals -> a.id::text; end if;
        if jsonb_typeof(mv) = 'string' and btrim(mv #>> '{}') = '' then mv := null; end if;
        if mv is not null then
          found_keys := public.crm_keys(public.crm_value(a, mv, null, '{}', null, i));
          select u.record_id into hit from public.crm_unique u where u.attribute_id = a.id and u.value = any (found_keys) order by array_position(found_keys, u.value) limit 1;
          if not (vals ? a.id::text) then vals := vals || jsonb_build_object(a.id::text, mv); end if;
        end if;
      end if;
      if hit is null and p_mode = 'update' then
        out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', null, 'outcome', 'skipped', 'error', 'Nothing here matches this row.')); continue;
      elsif hit is not null and p_mode = 'create' then
        out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', hit, 'outcome', 'skipped', 'error', 'It’s already here.')); continue;
      end if;
      if hit is not null and a.multi and vals ? a.id::text then
        vals := vals || jsonb_build_object(a.id::text, to_jsonb(
          public.crm_texts((select t."values" -> a.id::text from public.crm_records t where t.id = hit)) || public.crm_texts(vals -> a.id::text)));
      end if;
      began := clock_timestamp();
      select * into done from public.crm_apply(p_ws, p_object, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', hit)) || jsonb_build_object('values', vals)
        || case when rw ? 'logoUrl' then jsonb_build_object('logoUrl', rw -> 'logoUrl') else '{}'::jsonb end), src, false, i);
      if src = 'import' then                  -- what another import, still going, made: undoing that one leaves it, now it has this one's in it
        update public.crm_import_items x set kept = true from public.crm_imports j
         where x.ref_id = any (done.o_saved || done.o_related) and x.what = 'record' and not x.kept and x.import_id is distinct from p_import and j.id = x.import_id and j.status in ('draft', 'running');
      end if;
      if p_import is not null then            -- the row's own record, and a company made for its email address on the way
        with x as (insert into public.crm_import_items (import_id, what, ref_id, workspace_id)
        select p_import, 'record', t.id, p_ws from public.crm_records t where t.id = any (done.o_related || case when hit is null then done.o_saved else '{}' end) and t.created_at >= began on conflict do nothing returning ref_id)
        select coalesce(array_agg(x.ref_id), '{}') into new_ from x;
        made_ := made_ || new_;
      end if;
      out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', done.o_saved[1], 'outcome', case when hit is null then 'created' else 'updated' end));
    exception when others then
      get stacked diagnostics msg = message_text, why = pg_exception_detail;
      out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', hit, 'outcome', 'failed',
        'error', case when msg like 'CRM\_%' then regexp_replace(msg, '^CRM_[A-Z]+ ', '') else 'Kanbo couldn’t save this row.' end)
        || case when msg like 'CRM\_%' and why like '{%' then jsonb_strip_nulls(jsonb_build_object('attributeId', why::jsonb -> 'attributeId')) else '{}'::jsonb end);
    end;
  end loop;
  if cardinality(made_) > 0 then
    update public.crm_imports y set made = y.made || (select coalesce(jsonb_object_agg(g.k, g.n + coalesce((y.made ->> g.k)::integer, 0)), '{}'::jsonb)
      from (select t.object_id::text k, count(*)::integer n from public.crm_records t where t.id = any (made_) group by 1) g) where y.id = p_import;
  end if;
  return to_jsonb(out_rows);
end; $$;

/* Take these records out of every link that points at them, on records and entries. p_keep takes their place in
   one-way links (a merge); two-way ones are linked again by whoever saves p_keep. */
create or replace function public.crm_unlink(p_ws uuid, p_ids uuid[], p_keep uuid, p_source text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.crm_attributes; x record; nxt uuid[]; one_way boolean; hits uuid[]; few boolean := cardinality(p_ids) <= 100;
begin
  for b in select t.* from public.crm_attributes t where t.workspace_id = p_ws and t.type = 'record' order by t.id loop
    one_way := p_keep is not null and public.crm_uuid(b.config ->> 'inverse') is null;
    -- a few: straight from the index. Many (a whole object): one pass over what has this link.
    if b.object_id is not null then
      if few then
        hits := array(select distinct r.id from unnest(p_ids) d(id) join public.crm_records r on r."values" @> jsonb_build_object(b.id::text, jsonb_build_array(d.id::text)) where r.object_id = b.object_id);
      else
        hits := array(select distinct r.id from public.crm_records r cross join lateral unnest(public.crm_ids(r."values" -> b.id::text)) y(id) join unnest(p_ids) d(id) on d.id = y.id where r.object_id = b.object_id and r."values" ? b.id::text);
      end if;
      for x in select r.id, r."values" -> b.id::text as v from public.crm_records r join unnest(hits) h(id) on h.id = r.id
                where not exists (select 1 from unnest(p_ids) d(id) where d.id = r.id) order by r.id loop
        nxt := array(select q.y from (select case when d.id is not null then p_keep else i.y end as y, min(i.n) as n
                                        from unnest(public.crm_ids(x.v)) with ordinality i(y, n) left join unnest(p_ids) d(id) on d.id = i.y
                                       where d.id is null or (one_way and p_keep <> x.id) group by 1) q order by q.n);          -- (never linked to itself)
        perform public.crm_set_link(x.id, b, nxt, p_source, false);
      end loop;
    else
      if few then
        hits := array(select distinct e.id from unnest(p_ids) d(id) join public.crm_entries e on e."values" @> jsonb_build_object(b.id::text, jsonb_build_array(d.id::text)) where e.list_id = b.list_id);
      else
        hits := array(select distinct e.id from public.crm_entries e cross join lateral unnest(public.crm_ids(e."values" -> b.id::text)) y(id) join unnest(p_ids) d(id) on d.id = y.id where e.list_id = b.list_id and e."values" ? b.id::text);
      end if;
      for x in select e.id, e.record_id, l.object_id, e."values" -> b.id::text as v from public.crm_entries e join unnest(hits) h(id) on h.id = e.id join public.crm_lists l on l.id = e.list_id
                where p_keep is not null or not exists (select 1 from unnest(p_ids) d(id) where d.id = e.record_id) order by e.id loop
        nxt := array(select q.y from (select case when d.id is not null then p_keep else i.y end as y, min(i.n) as n
                                        from unnest(public.crm_ids(x.v)) with ordinality i(y, n) left join unnest(p_ids) d(id) on d.id = i.y
                                       where d.id is null or one_way group by 1) q order by q.n);
        update public.crm_entries e set "values" = public.crm_put(e."values", b.id::text, case when cardinality(nxt) = 0 then null else to_jsonb(nxt) end), updated_at = clock_timestamp() where e.id = x.id;
        perform public.crm_log(p_ws, x.object_id, x.record_id, x.id, b.list_id, b.id, 'value', x.v, case when cardinality(nxt) = 0 then null else to_jsonb(nxt) end, p_source);
      end loop;
    end if;
  end loop;
end; $$;

/* Before records go: what's queued to be sent about them isn't, and calls and notes stop naming them. */
create or replace function public.crm_let_go(p_ws uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.crm_outbox o set status = 'cancelled', error = 'Not sent: the record was deleted first.', body = '', html = null, attachments = '[]' from unnest(p_ids) d(id) where o.record_id = d.id and o.status = 'queued';
  update public.crm_calls c set record_ids = array(select u.x from unnest(c.record_ids) with ordinality u(x, n) where not exists (select 1 from unnest(p_ids) d(id) where d.id = u.x) order by u.n)
   where c.workspace_id = p_ws and exists (select 1 from unnest(c.record_ids) u(x) join unnest(p_ids) d(id) on d.id = u.x);
  update public.crm_notes c set linked_ids = array(select u.x from unnest(c.linked_ids) with ordinality u(x, n) where not exists (select 1 from unnest(p_ids) d(id) where d.id = u.x) order by u.n)
   where c.workspace_id = p_ws and c.linked_ids <> '{}' and exists (select 1 from unnest(c.linked_ids) u(x) join unnest(p_ids) d(id) on d.id = u.x);
end; $$;

/* Gone for good, with their entries, notes, comments, files' rows and history (personal data goes with the person).
   One line stays: what was deleted, by whom, when. Kanbo tasks stay, without the link. */
create or replace function public.crm_delete_records(p_ws uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare ids uuid[]; seen uuid[]; ints uuid[];
begin
  perform public.crm_gate(p_ws);
  if cardinality(coalesce(p_ids, '{}')) > 5000 then perform public.crm_fail('CRM_LIMIT', 'Delete up to 5,000 records at a time.'); end if;
  perform public.crm_lock(p_ws);
  seen := public.crm_allowed(p_ws, p_ids, 1);
  ids := public.crm_allowed(p_ws, p_ids, 2);
  if cardinality(seen) > cardinality(ids) then
    perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not delete them.', public.crm_detail(null, (select x from unnest(seen) x where not (x = any (ids)) limit 1)));
  end if;
  if cardinality(ids) = 0 then return; end if;
  perform public.crm_unlink(p_ws, ids, null, 'system');
  ints := array(select distinct l.interaction_id from public.crm_interaction_records l where l.record_id = any (ids));
  perform public.crm_let_go(p_ws, ids);
  delete from public.crm_changes h where h.record_id = any (ids);
  insert into public.crm_changes (workspace_id, object_id, record_id, kind, old_value, actor, source, at)
  select p_ws, r.object_id, r.id, 'deleted', to_jsonb(r.name), auth.uid(), public.crm_from(), clock_timestamp()
    from public.crm_records r where r.id = any (ids) order by r.id;
  delete from public.crm_records r where r.id = any (ids);
  delete from public.crm_interactions i where i.id = any (ints) and not exists (select 1 from public.crm_interaction_records l where l.interaction_id = i.id);
end; $$;

create or replace function public.crm_merge_comms(a jsonb, b jsonb) returns jsonb language sql stable set search_path = public as $$
  select case when a is null then b when b is null then a else
    coalesce((select jsonb_object_agg(k, case
        when a -> k is null then b -> k when b -> k is null then a -> k
        when k like 'last%' then case when (b -> k ->> 'at')::timestamptz > (a -> k ->> 'at')::timestamptz then b -> k else a -> k end
        when k = 'next' and (a -> k ->> 'at')::timestamptz < now() then b -> k
        when k in ('strength', 'strongest') then case when coalesce((b ->> 'strength')::numeric, 0) > coalesce((a ->> 'strength')::numeric, 0) then b -> k else a -> k end
        else case when (b -> k ->> 'at')::timestamptz < (a -> k ->> 'at')::timestamptz then b -> k else a -> k end end)
      from (select jsonb_object_keys(a) as k union select jsonb_object_keys(b)) x), '{}'::jsonb) end;
$$;

/* Two records become one. p_values are the answers someone chose; anything not mentioned keeps p_keep's value, takes
   p_drop's where it had none, and joins the two where several are allowed. Everything around p_drop moves over. */
create or replace function public.crm_merge_records(p_keep uuid, p_drop uuid, p_values jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k public.crm_records; d public.crm_records; a public.crm_attributes; ws uuid; patch jsonb := '{}'; v jsonb; done record; aids uuid[] := '{}'; lvl integer; prev jsonb;
begin
  select r.workspace_id into ws from public.crm_records r where r.id = p_keep;
  lvl := least(public.crm_record_level(p_keep), public.crm_record_level(p_drop));
  if ws is null or lvl < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  if lvl < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not change them.'); end if;
  if p_keep = p_drop then perform public.crm_fail('CRM_INVALID', 'Choose two different records.'); end if;
  perform public.crm_lock(ws);
  select r.* into k from public.crm_records r where r.id = p_keep for update;
  select r.* into d from public.crm_records r where r.id = p_drop for update;
  if k.id is null or d.id is null then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  if k.object_id <> d.object_id then perform public.crm_fail('CRM_INVALID', 'Only two records of the same kind can be merged.'); end if;

  -- chosen values first (an unknown attribute is refused by crm_apply), then what the two of them have
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into patch
    from jsonb_each(case when jsonb_typeof(p_values) = 'object' then p_values else '{}'::jsonb end) e
   where not exists (select 1 from public.crm_attributes t where t.id::text = e.key and t.object_id = k.object_id and (t.archived or public.crm_computed(t.type)));
  for a in select t.* from public.crm_attributes t where t.object_id = k.object_id and not t.archived and not public.crm_computed(t.type) loop
    if patch ? a.id::text then
      v := patch -> a.id::text;
    elsif not (d."values" ? a.id::text) then continue;
    elsif not (k."values" ? a.id::text) then v := d."values" -> a.id::text;
    elsif a.multi then
      v := to_jsonb(public.crm_texts(k."values" -> a.id::text) || array(select x from unnest(public.crm_texts(d."values" -> a.id::text)) x where not (x = any (public.crm_texts(k."values" -> a.id::text)))));
    else continue; end if;
    if a.type = 'record' and jsonb_typeof(v) = 'array' then       -- never linked to itself
      v := (select jsonb_agg(x) from jsonb_array_elements(v) x where x not in (to_jsonb(p_keep::text), to_jsonb(p_drop::text)));
    end if;
    patch := patch || jsonb_build_object(a.id::text, v); aids := aids || a.id;
  end loop;

  delete from public.crm_unique u where u.record_id = p_drop;
  perform public.crm_unlink(ws, array[p_drop], p_keep, 'merge');
  select * into done from public.crm_apply(ws, k.object_id, jsonb_build_array(jsonb_build_object('id', p_keep, 'values', patch)), 'merge', false, null, d."values");
  if not public.crm_trusted() then
    select r.* into k from public.crm_records r where r.id = p_keep;
    perform public.crm_enforce(k.object_id, k.id, k."values", k."values", k.name, false,
      array(select x from unnest(aids) x where p_values ? x::text), null);
  end if;

  prev := public.crm_ctx_open(auth.uid(), public.crm_depth(), 'system');        -- comments and files don't change record by hand, but do here
  update public.crm_records r set comms = public.crm_merge_comms(r.comms, d.comms), logo_url = coalesce(r.logo_url, d.logo_url),
         created_at = least(r.created_at, d.created_at), updated_at = clock_timestamp() where r.id = p_keep;
  update public.crm_entries e set record_id = p_keep, updated_at = clock_timestamp() where e.record_id = p_drop;
  update public.crm_changes h set record_id = p_keep where h.record_id = p_drop and h.entry_id is not null;
  update public.crm_notes n set record_id = p_keep where n.record_id = p_drop;
  update public.crm_notes n set linked_ids = array(select distinct case when x = p_drop then p_keep else x end from unnest(n.linked_ids) x) where n.linked_ids @> array[p_drop];
  update public.crm_comments c set record_id = p_keep where c.record_id = p_drop;
  update public.crm_files f set record_id = p_keep where f.record_id = p_drop;
  update public.crm_calls c set record_ids = array(select distinct case when x = p_drop then p_keep else x end from unnest(c.record_ids) x) where c.record_ids @> array[p_drop];
  insert into public.crm_interaction_records (interaction_id, record_id, by_hand, removed) select l.interaction_id, p_keep, l.by_hand, l.removed from public.crm_interaction_records l where l.record_id = p_drop
    on conflict (interaction_id, record_id) do update set by_hand = crm_interaction_records.by_hand or excluded.by_hand, removed = crm_interaction_records.removed and excluded.removed;
  insert into public.crm_task_links (task_id, record_id) select l.task_id, p_keep from public.crm_task_links l where l.record_id = p_drop on conflict do nothing;
  update public.crm_enrollments e set status = 'exited', ended_at = now(), next_at = null
   where e.record_id = p_drop and e.status in ('active', 'paused')
     and exists (select 1 from public.crm_enrollments q where q.sequence_id = e.sequence_id and q.record_id = p_keep and q.status in ('active', 'paused'));
  update public.crm_enrollments e set record_id = p_keep where e.record_id = p_drop;
  update public.crm_outbox o set record_id = p_keep where o.record_id = p_drop;
  update public.crm_events e set record_id = p_keep where e.record_id = p_drop;
  update public.crm_favorites f set ref_id = p_keep where f.kind = 'record' and f.ref_id = p_drop
     and not exists (select 1 from public.crm_favorites q where q.user_id = f.user_id and q.kind = 'record' and q.ref_id = p_keep);
  update public.crm_notices n set link = replace(n.link, p_drop::text, p_keep::text) where n.workspace_id = ws and position(p_drop::text in n.link) > 0;
  delete from public.crm_summaries s where s.record_id = p_keep;             -- it was about one of the two
  delete from public.crm_changes h where h.record_id = p_drop;
  -- its address leads to the kept one from now on, and so does that of whatever had been merged into it
  update public.crm_merged m set into_id = p_keep where m.into_id = p_drop;
  insert into public.crm_merged (id, workspace_id, into_id) values (p_drop, ws, p_keep) on conflict (id) do update set into_id = excluded.into_id, at = now();
  delete from public.crm_records r where r.id = p_drop;
  perform public.crm_ctx_close(prev);
  perform public.crm_log(ws, k.object_id, p_keep, null, null, null, 'merged', to_jsonb(d.name), to_jsonb(k.name), 'merge');
  perform public.crm_webhook_put(ws, 'record.deleted', p_drop, k.object_id, p_drop, null, null, auth.uid(), 'merge', p_keep);
  return (select to_jsonb(r) from public.crm_records r where r.id = p_keep);
end; $$;

/* Of these records, which aren't here any more because they were merged: {the old id: the id of the one that was kept}. Only for
   those the caller can open: one that was never here, was deleted, or was merged into something they can't see is simply not named. */
create or replace function public.crm_merged_into(p_ws uuid, p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  if coalesce(cardinality(p_ids), 0) > 500 then perform public.crm_fail('CRM_LIMIT', 'Ask about up to 500 records at a time.'); end if;
  return coalesce((select jsonb_object_agg(m.id, m.into_id) from public.crm_merged m join public.crm_records r on r.id = m.into_id
                    where m.workspace_id = p_ws and m.id = any (p_ids) and r.object_id in (select public.crm_readable_objects())), '{}'::jsonb);
end; $$;

-- ============================================================ 6. lists' entries

create or replace function public.crm_save_entries(p_list uuid, p_rows jsonb, p_source text default 'person') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  l public.crm_lists; obj public.crm_objects; attrs public.crm_attributes[]; a public.crm_attributes; keys text[]; readable uuid[]; src text := public.crm_source(p_source);
  flows boolean; rw jsonb; i integer; patch jsonb; k text; eid uuid; rec uuid; e public.crm_entries; fresh boolean; before jsonb; vals jsonb; ov jsonb; nv jsonb; top double precision; pos double precision;
  c_attr uuid[]; c_old jsonb[]; c_new jsonb[]; j integer; ids uuid[] := '{}'; missing record; x record;
  n_user uuid[] := '{}'; n_rec uuid[] := '{}'; n_title text[] := '{}'; label text;
begin
  select t.* into l from public.crm_lists t where t.id = p_list;
  if not found or public.crm_list_level(p_list) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
  if public.crm_list_level(p_list) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this list but not change it.'); end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'There’s nothing to save.'); end if;
  if jsonb_array_length(p_rows) > 500 then perform public.crm_fail('CRM_LIMIT', 'Save up to 500 entries at a time.'); end if;
  perform public.crm_lock(l.workspace_id);
  select o.* into obj from public.crm_objects o where o.id = l.object_id;
  select array_agg(t order by t.position, t.id) into attrs from public.crm_attributes t where t.list_id = p_list;
  attrs := coalesce(attrs, '{}');
  keys := array(select t.id::text from unnest(attrs) t);
  readable := array(select o.id from public.crm_objects o where o.workspace_id = l.workspace_id and public.crm_level(o.workspace_id, o.access) >= 1);
  flows := public.crm_has_workflows(l.workspace_id);
  select coalesce(max(t.position), 0) into top from public.crm_entries t where t.list_id = p_list;

  for rw, i in select q.v, (q.n - 1)::integer from jsonb_array_elements(p_rows) with ordinality q(v, n) loop
    if jsonb_typeof(rw) <> 'object' or jsonb_typeof(coalesce(nullif(rw -> 'values', 'null'::jsonb), '{}'::jsonb)) <> 'object' then
      perform public.crm_fail('CRM_INVALID', 'This row isn’t a list entry.', public.crm_detail(null, null, i));
    end if;
    patch := coalesce(nullif(rw -> 'values', 'null'::jsonb), '{}'::jsonb);
    eid := public.crm_uuid(rw ->> 'id');
    if nullif(rw ->> 'id', '') is not null and eid is null then perform public.crm_fail('CRM_NOT_FOUND', 'That entry isn’t in the list any more.', public.crm_detail(null, null, i)); end if;
    rec := public.crm_uuid(coalesce(rw ->> 'recordId', rw ->> 'record_id'));
    fresh := eid is null or coalesce(rw -> 'create' = 'true'::jsonb, false);
    if fresh then
      if rec is null or not exists (select 1 from public.crm_records r where r.id = rec and r.object_id = l.object_id and r.workspace_id = l.workspace_id) then
        perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more, or isn’t one of ' || obj.plural || '.', public.crm_detail(null, rec, i));
      end if;
      if eid is not null and exists (select 1 from public.crm_entries t where t.id = eid) then perform public.crm_fail('CRM_INVALID', 'That entry already exists.', public.crm_detail(null, rec, i)); end if;
      e := null; before := '{}'; eid := coalesce(eid, gen_random_uuid());
    else
      select t.* into e from public.crm_entries t where t.id = eid and t.list_id = p_list for update;
      if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That entry isn’t in the list any more.', public.crm_detail(null, rec, i)); end if;
      rec := e.record_id; before := e."values";
    end if;
    select q into k from jsonb_object_keys(patch) q where not (q = any (keys)) limit 1;
    if found then perform public.crm_fail('CRM_INVALID', 'One of these attributes isn’t part of ' || l.name || ' any more.', public.crm_detail(public.crm_uuid(k), rec, i)); end if;

    vals := before; c_attr := '{}'; c_old := '{}'; c_new := '{}';
    foreach a in array attrs loop
      k := a.id::text; ov := before -> k;
      if patch ? k then
        if a.archived and patch -> k is distinct from coalesce(ov, 'null'::jsonb) then
          perform public.crm_fail('CRM_READONLY', a.title || ' is archived. Restore it in settings to use it.', public.crm_detail(a.id, rec, i));
        end if;
        nv := case when not fresh and a.multi and a.type <> 'status' and rw -> 'from' ? k then public.crm_onto(ov, rw -> 'from' -> k, patch -> k) else patch -> k end;
        nv := public.crm_value(a, nv, ov, readable, rec, i);
        if a.type = 'record' and a.multi and ov is not null then nv := public.crm_keep_unseen(l.workspace_id, ov, nv, readable); end if;
        if a.archived then nv := ov; end if;
      elsif fresh and not a.archived then nv := public.crm_default(a, readable);
      else continue; end if;
      if nv is distinct from ov then
        vals := public.crm_put(vals, k, nv);
        c_attr := array_append(c_attr, a.id); c_old := array_append(c_old, ov); c_new := array_append(c_new, nv);
        if a.type = 'user' and src <> 'import' then
          for x in select q::uuid as u from unnest(public.crm_texts(nv)) q where not (q = any (public.crm_texts(ov))) loop
            n_user := array_append(n_user, x.u); n_rec := array_append(n_rec, rec); n_title := array_append(n_title, a.title);
          end loop;
        end if;
      end if;
    end loop;
    if public.crm_strict(src) then
      select t.id, t.title into missing from unnest(attrs) t
       where t.required and not t.archived and not public.crm_computed(t.type) and not (vals ? t.id::text) and (fresh or t.id = any (c_attr)) and not public.crm_shut(t.type, t.config) order by t.position limit 1;
      if found then perform public.crm_fail('CRM_REQUIRED', missing.title || ' is required.', public.crm_detail(missing.id, rec, i)); end if;
    end if;
    pos := case when jsonb_typeof(rw -> 'position') = 'number' then (rw ->> 'position')::double precision end;

    if fresh then
      if pos is null then top := top + 1024; pos := top; end if;
      insert into public.crm_entries (id, workspace_id, list_id, record_id, "values", position, created_at, created_by, updated_at)
      values (eid, l.workspace_id, p_list, rec, vals, pos, clock_timestamp(), auth.uid(), clock_timestamp());
      perform public.crm_log(l.workspace_id, l.object_id, rec, eid, p_list, null, 'entry_added', null, null, src);
    elsif cardinality(c_attr) > 0 or (pos is not null and pos is distinct from e.position) then
      update public.crm_entries t set "values" = vals, position = coalesce(pos, t.position), updated_at = clock_timestamp() where t.id = eid;
    end if;
    for j in 1 .. cardinality(c_attr) loop
      perform public.crm_log(l.workspace_id, l.object_id, rec, eid, p_list, c_attr[j], 'value', c_old[j], c_new[j], src);
      if flows and not fresh then
        perform public.crm_emit(l.workspace_id, 'entry_updated', l.object_id, p_list, rec, eid, c_attr[j], jsonb_build_object('old', c_old[j], 'new', c_new[j], 'attributes', to_jsonb(c_attr)), src);
      end if;
    end loop;
    if flows and fresh then perform public.crm_emit(l.workspace_id, 'entry_added', l.object_id, p_list, rec, eid, null, null, src);
    elsif flows and cardinality(c_attr) > 0 then
      perform public.crm_emit(l.workspace_id, 'entry_updated', l.object_id, p_list, rec, eid, null, jsonb_build_object('old', c_old[1], 'new', c_new[1], 'attributes', to_jsonb(c_attr)), src);
    end if;
    ids := array_append(ids, eid);
  end loop;
  if (select count(*) from public.crm_entries t where t.list_id = p_list) > 50000 then perform public.crm_fail('CRM_LIMIT', 'A list can hold up to 50,000 entries.'); end if;

  for x in select q.u, q.t, count(distinct q.r) as n, min(q.r::text)::uuid as one from unnest(n_user, n_rec, n_title) q(u, r, t) group by q.u, q.t loop
    if least(public.crm_level_of(x.u, l.workspace_id, l.access), public.crm_level_of(x.u, l.workspace_id, obj.access)) < 1 then continue; end if;
    label := case when x.n = 1 then coalesce(nullif((select t.name from public.crm_records t where t.id = x.one), ''), 'a ' || lower(obj.singular)) else x.n || ' ' || lower(obj.plural) end;
    perform public.crm_notify(l.workspace_id, x.u, 'assigned',
      case when auth.uid() is null then label || case when x.n = 1 then ' was assigned to you' else ' were assigned to you' end else public.crm_person(auth.uid()) || ' assigned ' || label || ' to you' end,
      x.t || ' in ' || l.name, '/crm/l/' || p_list);
  end loop;
  return coalesce((select jsonb_agg(to_jsonb(t) order by q.n) from unnest(ids) with ordinality q(id, n) join public.crm_entries t on t.id = q.id), '[]'::jsonb);
end; $$;

create or replace function public.crm_delete_entries(p_list uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare l public.crm_lists;
begin
  select t.* into l from public.crm_lists t where t.id = p_list;
  if not found or public.crm_list_level(p_list) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
  if public.crm_list_level(p_list) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this list but not change it.'); end if;
  if cardinality(coalesce(p_ids, '{}')) > 5000 then perform public.crm_fail('CRM_LIMIT', 'Remove up to 5,000 at a time.'); end if;
  perform public.crm_lock(l.workspace_id);
  insert into public.crm_changes (workspace_id, object_id, record_id, entry_id, list_id, kind, actor, source, at)
  select l.workspace_id, l.object_id, e.record_id, e.id, l.id, 'entry_removed', auth.uid(), case when auth.uid() is null then 'system' else 'person' end, clock_timestamp()
    from public.crm_entries e where e.list_id = p_list and e.id = any (p_ids) order by e.id;
  delete from public.crm_entries e where e.list_id = p_list and e.id = any (p_ids);
end; $$;

-- ============================================================ 7. the model: objects, attributes, lists

create or replace function public.crm_view_config(p_columns text[], p_sort text default null) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'columns', coalesce((select jsonb_agg(jsonb_build_object('col', jsonb_build_object('attr', c.x)) order by c.n) from unnest(p_columns) with ordinality c(x, n)), '[]'::jsonb),
    'filter', null, 'groupBy', null,
    'sorts', case when p_sort is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('col', jsonb_build_object('attr', p_sort), 'dir', 'desc')) end);
$$;

/* What an attribute may keep in its config, by type: nothing unknown, options with ids, titles and colours. p_old carries
   what only the database may set (a relationship's two ends, which part of the emails and meetings it shows). */
create or replace function public.crm_clean_config(p_ws uuid, p_type text, p_config jsonb, p_old jsonb, p_owner uuid, p_attribute uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb := case when jsonb_typeof(p_config) = 'object' then p_config else '{}'::jsonb end; r jsonb := '{}'; o jsonb; t jsonb; opts jsonb[] := '{}'; ids text[] := '{}'; names text[] := '{}'; oid text; title text; cur text;
  bad jsonb := public.crm_detail(p_attribute);
begin
  if p_type in ('select', 'status') then
    if jsonb_typeof(coalesce(c -> 'options', '[]'::jsonb)) <> 'array' then perform public.crm_fail('CRM_INVALID', 'The options aren’t a list.', bad); end if;
    if jsonb_array_length(coalesce(c -> 'options', '[]'::jsonb)) > 5000 then perform public.crm_fail('CRM_LIMIT', 'An attribute can have up to 5,000 options.', bad); end if;
    ids := array(select e ->> 'id' from jsonb_array_elements(coalesce(c -> 'options', '[]'::jsonb)) e where e ->> 'id' is not null);
    if cardinality(ids) <> (select count(distinct x) from unnest(ids) x) then perform public.crm_fail('CRM_INVALID', 'Two options have the same ID.', bad); end if;
    for o in select e from jsonb_array_elements(coalesce(c -> 'options', '[]'::jsonb)) e loop
      title := left(btrim(regexp_replace(coalesce(o ->> 'title', ''), '[[:space:]]+', ' ', 'g')), 200);
      if title = '' then perform public.crm_fail('CRM_INVALID', 'An option needs a name.', bad); end if;
      oid := o ->> 'id';
      if oid is null then oid := replace(public.crm_slug(title, ids), '_', '-'); if oid = any (ids) then oid := oid || '-' || substr(md5(random()::text), 1, 6); end if; ids := ids || oid; end if;
      if oid !~ '^[A-Za-z0-9_.:-]{1,64}$' then perform public.crm_fail('CRM_INVALID', 'An option has an ID Kanbo can’t use.', bad); end if;
      if not coalesce(o -> 'archived' = 'true'::jsonb, false) then
        if lower(title) = any (names) then perform public.crm_fail('CRM_INVALID', 'Two options are called ' || public.crm_quote(title) || '.', bad); end if;
        names := names || lower(title);
      end if;
      t := jsonb_build_object('id', oid, 'title', title, 'color', public.crm_color(o ->> 'color'));
      if o -> 'archived' = 'true'::jsonb then t := t || '{"archived": true}'::jsonb; end if;
      if p_type = 'status' then
        if jsonb_typeof(o -> 'targetDays') = 'number' and (o ->> 'targetDays')::numeric between 0 and 3650 then t := t || jsonb_build_object('targetDays', (o ->> 'targetDays')::numeric); end if;
        if o -> 'celebrate' = 'true'::jsonb then t := t || '{"celebrate": true}'::jsonb; end if;
        if o ->> 'outcome' in ('open', 'won', 'lost') then t := t || jsonb_build_object('outcome', o ->> 'outcome'); end if;
      end if;
      opts := array_append(opts, t);
    end loop;
    r := r || jsonb_build_object('options', to_jsonb(opts));
  end if;
  if p_type in ('number', 'currency', 'formula') then
    if c -> 'decimals' in ('0'::jsonb, '1'::jsonb, '2'::jsonb) then r := r || jsonb_build_object('decimals', c -> 'decimals'); end if;
    if jsonb_typeof(c -> 'grouping') = 'boolean' then r := r || jsonb_build_object('grouping', c -> 'grouping'); end if;
    if jsonb_typeof(c -> 'percent') = 'boolean' and p_type <> 'currency' then r := r || jsonb_build_object('percent', c -> 'percent'); end if;
  end if;
  if p_type in ('currency', 'formula') then
    cur := upper(coalesce(c ->> 'currency', p_old ->> 'currency', (select s.currency from public.crm_settings s where s.workspace_id = p_ws), 'GBP'));
    if cur !~ '^[A-Z]{3}$' then perform public.crm_fail('CRM_INVALID', 'Choose a currency, like GBP.', bad); end if;
    if p_type = 'currency' or c ? 'currency' then r := r || jsonb_build_object('currency', cur); end if;
    if c ->> 'display' in ('symbol', 'narrow', 'code', 'name') then r := r || jsonb_build_object('display', c ->> 'display'); end if;
  end if;
  if p_type in ('date', 'timestamp', 'interaction', 'formula') and jsonb_typeof(c -> 'relative') = 'boolean' then r := r || jsonb_build_object('relative', c -> 'relative'); end if;
  if p_type = 'formula' then
    if btrim(coalesce(c ->> 'expr', '')) = '' then perform public.crm_fail('CRM_INVALID', 'Write the formula first.', bad); end if;
    if length(c ->> 'expr') > 10000 then perform public.crm_fail('CRM_INVALID', 'This formula is too long.', bad); end if;
    r := r || jsonb_build_object('expr', c ->> 'expr') || case when c ->> 'output' in ('text', 'number', 'currency', 'checkbox', 'date', 'timestamp') then jsonb_build_object('output', c ->> 'output') else '{}'::jsonb end;
  end if;
  if p_type = 'record' then
    if public.crm_uuid(p_old ->> 'inverse') is not null then r := r || jsonb_build_object('objects', p_old -> 'objects', 'inverse', p_old -> 'inverse');   -- a relationship's ends don't move
    else
      if jsonb_typeof(c -> 'objects') = 'array' and exists (select 1 from jsonb_array_elements_text(c -> 'objects') x
           where not exists (select 1 from public.crm_objects ob where ob.id = public.crm_uuid(x) and ob.workspace_id = p_ws and (public.crm_level(ob.workspace_id, ob.access) >= 1 or coalesce(p_old -> 'objects', '[]'::jsonb) ? x))) then
        perform public.crm_fail('CRM_INVALID', 'Choose which kind of record it links to.', bad);
      end if;
      r := r || jsonb_build_object('objects', coalesce((select jsonb_agg(distinct lower(x)) from jsonb_array_elements_text(case when jsonb_typeof(c -> 'objects') = 'array' then c -> 'objects' else '[]'::jsonb end) x), '[]'::jsonb), 'inverse', null);
    end if;
  end if;
  if p_type in ('interaction', 'strength') then r := r || jsonb_strip_nulls(jsonb_build_object('comms', p_old -> 'comms')); end if;
  if jsonb_typeof(c -> 'ai') = 'object' and p_type in ('text', 'number', 'checkbox', 'select') then
    if coalesce(c #>> '{ai,kind}', '') not in ('summarize', 'classify', 'research', 'prompt') or length(coalesce(c #>> '{ai,prompt}', '')) > 10000 then
      perform public.crm_fail('CRM_INVALID', 'The AI settings for this attribute aren’t complete.', bad);
    end if;
    r := r || jsonb_build_object('ai', jsonb_build_object('kind', c #>> '{ai,kind}', 'prompt', coalesce(c #>> '{ai,prompt}', ''), 'inputs',
      coalesce((select jsonb_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(c #> '{ai,inputs}') = 'array' then c #> '{ai,inputs}' else '[]'::jsonb end) x
                 where x like '$%' or exists (select 1 from public.crm_attributes at where at.id = public.crm_uuid(x) and at.workspace_id = p_ws)), '[]'::jsonb)));
  end if;
  if c ->> 'enrich' in ('name', 'description', 'categories', 'primary_location', 'linkedin', 'twitter', 'facebook', 'instagram', 'employee_range', 'foundation_date', 'job_title', 'logo') then
    r := r || jsonb_build_object('enrich', c ->> 'enrich');
  end if;
  if pg_column_size(r) > 2097152 then perform public.crm_fail('CRM_LIMIT', 'This attribute has too much in it.', bad); end if;
  return r;
end; $$;

/* Create an attribute (p has no id) or change one. Called with the workspace locked and the caller's access checked. */
create or replace function public.crm_put_attribute(p_ws uuid, p_object uuid, p_list uuid, p jsonb) returns public.crm_attributes
language plpgsql security definer set search_path = public as $$
declare
  q jsonb := public.crm_snake(p); a public.crm_attributes; old public.crm_attributes; fresh boolean; n integer; t text; readable uuid[]; dup record; kept jsonb; used text[];
begin
  a.id := public.crm_uuid(q ->> 'id'); fresh := a.id is null;
  if not fresh then
    select x.* into old from public.crm_attributes x where x.id = a.id and x.workspace_id = p_ws;
    if not found or old.object_id is distinct from p_object or old.list_id is distinct from p_list then perform public.crm_fail('CRM_NOT_FOUND', 'That attribute isn’t here any more.'); end if;
    a := old;
  else
    a.id := gen_random_uuid(); a.workspace_id := p_ws; a.object_id := p_object; a.list_id := p_list; a.description := ''; a.multi := false; a.required := false; a."unique" := false;
    a.system := false; a.archived := false; a.config := '{}'; a.created_at := now(); a.type := q ->> 'type';
    select count(*), coalesce(max(x.position), -1) + 1 into n, a.position from public.crm_attributes x where x.object_id is not distinct from p_object and x.list_id is not distinct from p_list;
    if n >= 200 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 200 attributes here.'); end if;
    if a.type is null or a.type not in ('text', 'number', 'currency', 'checkbox', 'date', 'timestamp', 'rating', 'select', 'status', 'name', 'email', 'phone', 'domain', 'url', 'location', 'user', 'record', 'formula') then
      perform public.crm_fail('CRM_INVALID', 'Choose a type for this attribute.');
    end if;
  end if;
  if q ? 'title' or fresh then
    a.title := left(btrim(regexp_replace(coalesce(q ->> 'title', ''), '[[:space:]]+', ' ', 'g')), 100);
    if a.title = '' then perform public.crm_fail('CRM_INVALID', 'Give the attribute a name.', public.crm_detail(old.id)); end if;
  end if;
  if fresh then
    a.slug := public.crm_slug(coalesce(nullif(btrim(q ->> 'slug'), ''), a.title), array(select x.slug from public.crm_attributes x where x.object_id is not distinct from p_object and x.list_id is not distinct from p_list));
  end if;
  if q ? 'description' then a.description := left(coalesce(q ->> 'description', ''), 1000); end if;
  if not fresh and q ? 'type' and q ->> 'type' is distinct from old.type then
    if old.system or public.crm_computed(old.type) or q ->> 'type' in ('interaction', 'strength') or public.crm_uuid(old.config ->> 'inverse') is not null
       or exists (select 1 from public.crm_records r where r.object_id = p_object and r."values" ? a.id::text) or exists (select 1 from public.crm_entries e where e.list_id = p_list and e."values" ? a.id::text) then
      perform public.crm_fail('CRM_INVALID', 'An attribute with values in it can’t change type. Make a new one instead.', public.crm_detail(a.id));
    end if;
    a.type := q ->> 'type';
    if a.type not in ('text', 'number', 'currency', 'checkbox', 'date', 'timestamp', 'rating', 'select', 'status', 'name', 'email', 'phone', 'domain', 'url', 'location', 'user', 'record', 'formula') then perform public.crm_fail('CRM_INVALID', 'Choose a type for this attribute.', public.crm_detail(a.id)); end if;
    a.default_value := null; a."unique" := false; a.multi := false;
  end if;
  if q ? 'config' or fresh or a.type is distinct from old.type then
    a.config := public.crm_clean_config(p_ws, a.type, q -> 'config', case when fresh then '{}'::jsonb else old.config end, coalesce(p_object, p_list), case when fresh then null else a.id end);
    -- an option taken out while records still use it is archived instead, so nothing they hold is lost
    if not fresh and a.type in ('select', 'status') and old.type = a.type then
      select jsonb_agg(o) into kept from jsonb_array_elements(coalesce(old.config -> 'options', '[]'::jsonb)) o
       where not exists (select 1 from jsonb_array_elements(a.config -> 'options') w where w ->> 'id' = o ->> 'id');
      if kept is not null then       -- what's in use, read once however many options went
        used := array(select distinct x.v from (select r."values" -> a.id::text as v from public.crm_records r where r.object_id = p_object and r."values" ? a.id::text
                                                union all select e."values" -> a.id::text from public.crm_entries e where e.list_id = p_list and e."values" ? a.id::text) u
                       cross join lateral unnest(public.crm_texts(u.v)) x(v));
        kept := (select jsonb_agg(o || '{"archived": true}'::jsonb) from jsonb_array_elements(kept) o where o ->> 'id' = any (used));
      end if;
      if kept is not null then a.config := a.config || jsonb_build_object('options', (a.config -> 'options') || kept); end if;
    end if;
  end if;
  if q ? 'multi' then a.multi := coalesce(q -> 'multi' = 'true'::jsonb, false) and public.crm_can_multi(a.type); end if;
  if q ? 'required' then a.required := coalesce(q -> 'required' = 'true'::jsonb, false) and not public.crm_computed(a.type); end if;
  if q ? 'unique' then
    a."unique" := coalesce(q -> 'unique' = 'true'::jsonb, false);
    if a."unique" and (p_object is null or not public.crm_can_unique(a.type)) then perform public.crm_fail('CRM_INVALID', 'Only text, numbers, emails, phones, domains and web addresses on an object can be unique.', public.crm_detail(old.id)); end if;
  end if;
  if q ? 'archived' then
    a.archived := coalesce(q -> 'archived' = 'true'::jsonb, false);
    if a.archived and old.system and a.slug = 'name' then perform public.crm_fail('CRM_INVALID', 'The name can’t be archived.', public.crm_detail(a.id)); end if;
  end if;
  if jsonb_typeof(q -> 'position') = 'number' then a.position := (q ->> 'position')::double precision; end if;
  a.updated_at := clock_timestamp();
  if q ? 'default_value' then
    a.default_value := nullif(q -> 'default_value', 'null'::jsonb);
    if a.default_value is not null then
      if public.crm_computed(a.type) then a.default_value := null;
      elsif jsonb_typeof(a.default_value) = 'object' and a.default_value ? 'token' then
        if not ((a.default_value ->> 'token' = 'me' and a.type = 'user') or (a.default_value ->> 'token' = 'today' and a.type in ('date', 'timestamp'))) then
          perform public.crm_fail('CRM_INVALID', 'That starting value doesn’t fit this attribute.', public.crm_detail(old.id));
        end if;
        a.default_value := jsonb_build_object('token', a.default_value ->> 'token');
      else
        readable := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
        a.default_value := public.crm_value(a, a.default_value, null, readable);
      end if;
    end if;
  end if;

  if fresh then
    insert into public.crm_attributes select (a).*;
    return a;
  end if;

  -- one ↔ several: the stored shape changes with it
  if a.multi is distinct from old.multi and a.type = old.type then
    if not a.multi then
      select count(*) into n from public.crm_records r where r.object_id = p_object and jsonb_typeof(r."values" -> a.id::text) = 'array' and jsonb_array_length(r."values" -> a.id::text) > 1;
      if n = 0 then select count(*) into n from public.crm_entries e where e.list_id = p_list and jsonb_typeof(e."values" -> a.id::text) = 'array' and jsonb_array_length(e."values" -> a.id::text) > 1; end if;
      if n > 0 then perform public.crm_fail('CRM_INVALID', n || case when n = 1 then ' record has' else ' records have' end || ' more than one ' || a.title || '. Leave one on each first.', public.crm_detail(a.id)); end if;
    end if;
    if a.type <> 'record' then
      update public.crm_records r set updated_at = clock_timestamp(), "values" = r."values" || jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(r."values" -> a.id::text) else r."values" -> a.id::text -> 0 end)
       where r.object_id = p_object and r."values" ? a.id::text and (jsonb_typeof(r."values" -> a.id::text) = 'array') <> a.multi;
      update public.crm_entries e set updated_at = clock_timestamp(), "values" = e."values" || jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(e."values" -> a.id::text) else e."values" -> a.id::text -> 0 end)
       where e.list_id = p_list and e."values" ? a.id::text and (jsonb_typeof(e."values" -> a.id::text) = 'array') <> a.multi;
      if a.default_value is not null and not q ? 'default_value' and not (jsonb_typeof(a.default_value) = 'object' and a.default_value ? 'token') and (jsonb_typeof(a.default_value) = 'array') <> a.multi then
        a.default_value := case when a.multi then jsonb_build_array(a.default_value) else a.default_value -> 0 end;
      end if;
    end if;
  end if;
  if a."unique" and not old."unique" then
    select min(z.typed) as typed, min(z.name) as one, max(z.name) as two into dup from (select r.name, u.key, u.typed from public.crm_records r
        cross join lateral (select public.crm_key(t.x) as key, min(t.x) as typed from unnest(public.crm_texts(r."values" -> a.id::text)) t(x) group by 1) u where r.object_id = p_object) z
     group by z.key having count(*) > 1 limit 1;
    if found then perform public.crm_fail('CRM_UNIQUE', a.title || ' ' || public.crm_quote(dup.typed) || ' is on more than one record (' || public.crm_quote(dup.one) || ' and ' || public.crm_quote(dup.two) || '). Sort those out first.', public.crm_detail(a.id)); end if;
    insert into public.crm_unique (attribute_id, value, record_id, workspace_id)
    select a.id, u.key, r.id, p_ws from public.crm_records r cross join lateral unnest(public.crm_keys(r."values" -> a.id::text)) u(key) where r.object_id = p_object on conflict do nothing;
  elsif old."unique" and not a."unique" then
    delete from public.crm_unique u where u.attribute_id = a.id;
  end if;
  update public.crm_attributes x set title = a.title, description = a.description, type = a.type, config = a.config, multi = a.multi, required = a.required, "unique" = a."unique",
         archived = a.archived, default_value = a.default_value, position = a.position, updated_at = a.updated_at where x.id = a.id;
  perform public.crm_follow_attribute(p_object, p_list, a.id, a.config -> 'options' is distinct from old.config -> 'options');
  return a;
end; $$;

/* The other end of a relationship: made with it, or added to a one-way link that already has values. */
create or replace function public.crm_pair(p_ws uuid, a public.crm_attributes, p_inverse jsonb) returns public.crm_attributes
language plpgsql security definer set search_path = public as $$
declare i jsonb := public.crm_snake(p_inverse); far public.crm_objects; b public.crm_attributes; clash text;
begin
  if a.type <> 'record' or a.object_id is null then perform public.crm_fail('CRM_INVALID', 'Only a link between two objects can go both ways.'); end if;
  select o.* into far from public.crm_objects o where o.id = public.crm_uuid(i ->> 'object_id') and o.workspace_id = p_ws;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'Choose which kind of record it links to.'); end if;
  if public.crm_level(far.workspace_id, far.access) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || far.plural || ' to add a two-way link to it.'); end if;
  if jsonb_array_length(coalesce(a.config -> 'objects', '[]'::jsonb)) > 0 and a.config -> 'objects' <> jsonb_build_array(far.id) then
    perform public.crm_fail('CRM_INVALID', 'A two-way link joins two kinds of record. This one allows others too.', public.crm_detail(a.id));
  end if;
  b := public.crm_put_attribute(p_ws, far.id, null, jsonb_build_object('title', i ->> 'title', 'type', 'record', 'multi', coalesce(i -> 'multi', 'true'::jsonb), 'config', jsonb_build_object('objects', jsonb_build_array(a.object_id))));
  a.config := a.config || jsonb_build_object('objects', jsonb_build_array(far.id), 'inverse', b.id);
  b.config := b.config || jsonb_build_object('inverse', a.id);
  update public.crm_attributes x set config = a.config where x.id = a.id;
  update public.crm_attributes x set config = b.config where x.id = b.id;
  if not b.multi then
    select r2.name into clash from public.crm_records r cross join lateral unnest(public.crm_ids(r."values" -> a.id::text)) y(id) join public.crm_records r2 on r2.id = y.id
     where r.object_id = a.object_id and r."values" ? a.id::text group by r2.id, r2.name having count(*) > 1 limit 1;
    if found then perform public.crm_fail('CRM_INVALID', public.crm_quote(clash) || ' is linked from more than one record, so the other side has to allow several.', public.crm_detail(a.id)); end if;
  end if;
  update public.crm_records r2 set "values" = r2."values" || jsonb_build_object(b.id::text, z.ids), updated_at = clock_timestamp()
    from (select y.id, to_jsonb(array_agg(r.id::text order by r.created_at, r.id)) as ids from public.crm_records r cross join lateral unnest(public.crm_ids(r."values" -> a.id::text)) y(id)
           where r.object_id = a.object_id and r."values" ? a.id::text group by y.id) z where r2.id = z.id and r2.object_id = far.id;
  return b;
end; $$;

create or replace function public.crm_save_attribute(p_ws uuid, p_attribute jsonb, p_inverse jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_attribute); a public.crm_attributes; b public.crm_attributes; o uuid; l uuid;
begin
  perform public.crm_gate(p_ws);
  if public.crm_uuid(q ->> 'id') is not null then
    select x.object_id, x.list_id into o, l from public.crm_attributes x where x.id = public.crm_uuid(q ->> 'id') and x.workspace_id = p_ws;
  else
    select x.id into o from public.crm_objects x where x.id = public.crm_uuid(q ->> 'object_id') and x.workspace_id = p_ws;
    select x.id into l from public.crm_lists x where x.id = public.crm_uuid(q ->> 'list_id') and x.workspace_id = p_ws;
  end if;
  if (o is null) = (l is null) then perform public.crm_fail('CRM_NOT_FOUND', 'That attribute isn’t here any more.'); end if;
  if coalesce(case when o is not null then public.crm_object_level(o) else public.crm_list_level(l) end, 0) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That attribute isn’t here any more.'); end if;
  if (case when o is not null then public.crm_object_level(o) else public.crm_list_level(l) end) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access here to change its attributes.'); end if;
  perform public.crm_lock(p_ws);
  a := public.crm_put_attribute(p_ws, o, l, q);
  if p_inverse is not null and jsonb_typeof(p_inverse) = 'object' and public.crm_uuid(a.config ->> 'inverse') is null then
    b := public.crm_pair(p_ws, a, p_inverse);
  end if;
  return (select jsonb_agg(to_jsonb(x) order by (x.id = a.id) desc) from public.crm_attributes x where x.id in (a.id, b.id));
end; $$;

create or replace function public.crm_delete_attribute(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a public.crm_attributes; b public.crm_attributes; lvl integer; x uuid;
begin
  select t.* into a from public.crm_attributes t where t.id = p_id;
  lvl := case when a.id is null then 0 when a.object_id is not null then public.crm_object_level(a.object_id) else public.crm_list_level(a.list_id) end;
  if lvl < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That attribute isn’t here any more.'); end if;
  if lvl < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access here to delete its attributes.'); end if;
  if a.system then perform public.crm_fail('CRM_INVALID', a.title || ' comes with Kanbo, so it can’t be deleted. Archive it instead.', public.crm_detail(a.id)); end if;
  perform public.crm_lock(a.workspace_id);
  select t.* into b from public.crm_attributes t where t.id = public.crm_uuid(a.config ->> 'inverse');
  if b.id is not null and b.id <> a.id then
    if b.system then perform public.crm_fail('CRM_INVALID', b.title || ' on the other side comes with Kanbo, so this link can’t be deleted. Archive it instead.', public.crm_detail(a.id)); end if;
    if public.crm_object_level(b.object_id) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'This link goes both ways, and you need full access to the other side too.', public.crm_detail(a.id)); end if;
  end if;
  foreach x in array array_remove(array[a.id, b.id], null) loop
    update public.crm_records r set "values" = r."values" - x::text, updated_at = clock_timestamp() where r.workspace_id = a.workspace_id and r."values" ? x::text;
    update public.crm_entries e set "values" = e."values" - x::text, updated_at = clock_timestamp() where e.workspace_id = a.workspace_id and e."values" ? x::text;
  end loop;
  delete from public.crm_attributes t where t.id in (a.id, b.id);
  perform public.crm_follow_attribute(a.object_id, a.list_id, a.id, false);
  if b.id is not null then perform public.crm_follow_attribute(b.object_id, b.list_id, b.id, false); end if;
end; $$;

create or replace function public.crm_reorder_attributes(p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare o uuid; l uuid; ws uuid; n integer;
begin
  select min(a.object_id::text)::uuid, min(a.list_id::text)::uuid, min(a.workspace_id::text)::uuid, count(distinct coalesce(a.object_id, a.list_id)) into o, l, ws, n from public.crm_attributes a where a.id = any (p_ids);
  if coalesce(n, 0) = 0 or coalesce(case when o is not null then public.crm_object_level(o) else public.crm_list_level(l) end, 0) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'Those attributes aren’t here any more.'); end if;
  if n > 1 then perform public.crm_fail('CRM_INVALID', 'Reorder one object’s or list’s attributes at a time.'); end if;
  if (case when o is not null then public.crm_object_level(o) else public.crm_list_level(l) end) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access here to change its attributes.'); end if;
  perform public.crm_lock(ws);
  update public.crm_attributes a set position = q.n - 1, updated_at = clock_timestamp()
    from (select z.id, row_number() over (order by array_position(p_ids, z.id) nulls last, z.position, z.id) as n
            from public.crm_attributes z where z.object_id is not distinct from o and z.list_id is not distinct from l) q
   where a.id = q.id and a.position is distinct from (q.n - 1)::double precision;
end; $$;

create or replace function public.crm_save_object(p_ws uuid, p_object jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_object); o public.crm_objects; old public.crm_objects; a public.crm_attributes; fresh boolean; n integer;
begin
  perform public.crm_gate(p_ws);
  fresh := public.crm_uuid(q ->> 'id') is null;
  if fresh then
    if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Ask a workspace owner or admin to add an object.'); end if;
    perform public.crm_lock(p_ws);
    if (select count(*) from public.crm_objects x where x.workspace_id = p_ws) >= 50 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 50 objects.'); end if;
    o.id := gen_random_uuid(); o.workspace_id := p_ws; o.kind := 'custom'; o.enabled := true; o.icon := 'grid'; o.color := 'grey'; o.created_at := now();
    o.access := public.crm_clean_access(p_ws, q -> 'access', null);
    select coalesce(max(x.position), -1) + 1 into o.position from public.crm_objects x where x.workspace_id = p_ws;
  else
    select x.* into old from public.crm_objects x where x.id = public.crm_uuid(q ->> 'id') and x.workspace_id = p_ws;
    if not found or public.crm_level(old.workspace_id, old.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That object isn’t here any more.'); end if;
    if public.crm_level(old.workspace_id, old.access) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || old.plural || ' to change it.'); end if;
    perform public.crm_lock(p_ws);
    select x.* into old from public.crm_objects x where x.id = old.id;                -- as it is now: someone else's change may have been ahead of us
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That object isn’t here any more.'); end if;
    if public.crm_level(old.workspace_id, old.access) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || old.plural || ' to change it.'); end if;
    o := old;
    if q ? 'access' then o.access := public.crm_clean_access(p_ws, q -> 'access', null); end if;
  end if;
  if q ? 'singular' then o.singular := left(btrim(q ->> 'singular'), 60); end if;
  if q ? 'plural' then o.plural := left(btrim(q ->> 'plural'), 60); end if;
  o.singular := coalesce(nullif(o.singular, ''), o.plural); o.plural := coalesce(nullif(o.plural, ''), o.singular);
  if coalesce(o.singular, '') = '' then perform public.crm_fail('CRM_INVALID', 'Give the object a name.'); end if;
  if q ->> 'icon' ~ '^[A-Za-z0-9_-]{1,60}$' then o.icon := q ->> 'icon'; end if;
  if q ? 'color' then o.color := public.crm_color(q ->> 'color'); end if;
  if jsonb_typeof(q -> 'enabled') = 'boolean' then o.enabled := (q -> 'enabled')::boolean; end if;
  if jsonb_typeof(q -> 'position') = 'number' then o.position := (q ->> 'position')::double precision; end if;
  if q ? 'page' then
    o.page := nullif(q -> 'page', 'null'::jsonb);
    if o.page is not null and (jsonb_typeof(o.page) <> 'object' or pg_column_size(o.page) > 65536) then perform public.crm_fail('CRM_INVALID', 'That page layout can’t be saved.'); end if;
  end if;
  if not fresh then                                          -- (a new object has no attributes of its own to choose from yet)
    if q ? 'form' then o.form := public.crm_clean_form(o.id, null, q -> 'form'); end if;
    if q ? 'name_attribute' and public.crm_uuid(q ->> 'name_attribute') is distinct from old.name_attribute then
      o.name_attribute := public.crm_uuid(q ->> 'name_attribute');
      if o.name_attribute is not null or nullif(q ->> 'name_attribute', '') is not null then
        if o.kind = 'standard' then perform public.crm_fail('CRM_INVALID', o.plural || ' are always called by their Name.'); end if;
        if not exists (select 1 from public.crm_attributes x where x.id = o.name_attribute and x.object_id = o.id and public.crm_names_it(x)) then
          perform public.crm_fail('CRM_INVALID', 'Choose a text, email, web address or select attribute that holds one value.', public.crm_detail(o.name_attribute));
        end if;
      end if;
      select count(*) into n from public.crm_records r where r.object_id = o.id;
      if n > 20000 then perform public.crm_fail('CRM_LIMIT', 'There are over 20,000 ' || o.plural || ', too many to rename at once.'); end if;
    end if;
    if q ? 'picture_attribute' and public.crm_uuid(q ->> 'picture_attribute') is distinct from old.picture_attribute then
      o.picture_attribute := public.crm_uuid(q ->> 'picture_attribute');
      if nullif(q ->> 'picture_attribute', '') is not null and not exists (select 1 from public.crm_attributes x where x.id = o.picture_attribute and x.object_id = o.id and public.crm_pictures_it(x)) then
        perform public.crm_fail('CRM_INVALID', 'Choose an attribute that holds a web address.', public.crm_detail(o.picture_attribute));
      end if;
    end if;
  end if;
  o.updated_at := clock_timestamp();
  if fresh then
    o.slug := public.crm_slug(coalesce(nullif(q ->> 'slug', ''), o.plural), array(select x.slug from public.crm_objects x where x.workspace_id = p_ws));
    insert into public.crm_objects select (o).*;
    a := public.crm_put_attribute(p_ws, o.id, null, '{"title": "Name", "slug": "name", "type": "text"}'::jsonb);
    update public.crm_attributes x set system = true where x.id = a.id;
    insert into public.crm_views (workspace_id, object_id, name, kind, config, created_by)
    values (p_ws, o.id, left('All ' || lower(o.plural), 100), 'table', public.crm_view_config(array['$name', '$created_at'], '$created_at'), auth.uid());
  else
    update public.crm_objects x set singular = o.singular, plural = o.plural, icon = o.icon, color = o.color, enabled = o.enabled, position = o.position, access = o.access, page = o.page,
           form = o.form, name_attribute = o.name_attribute, picture_attribute = o.picture_attribute, updated_at = o.updated_at where x.id = o.id;
    if o.name_attribute is distinct from old.name_attribute then perform public.crm_rename_records(o.id); end if;
  end if;
  perform public.crm_tell_shared(p_ws, case when fresh then null else old.access end, o.access, o.plural, '/crm/o/' || o.slug);
  return (select to_jsonb(x) from public.crm_objects x where x.id = o.id);
end; $$;

create or replace function public.crm_delete_object(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o public.crm_objects; b record; ids uuid[];
begin
  select x.* into o from public.crm_objects x where x.id = p_id;
  if not found or public.crm_level(o.workspace_id, o.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That object isn’t here any more.'); end if;
  if not public.crm_admin(o.workspace_id) then perform public.crm_fail('CRM_FORBIDDEN', 'Ask a workspace owner or admin to delete ' || o.plural || '.'); end if;
  if o.kind = 'standard' then perform public.crm_fail('CRM_INVALID', o.plural || ' comes with Kanbo, so it can’t be deleted. Switch it off instead.'); end if;
  perform public.crm_lock(o.workspace_id);
  -- the links to it from everywhere else: a relationship's other end goes, a one-way link lets go of these records
  for b in select x.id, public.crm_uuid(x.config ->> 'inverse') as inv, x.object_id, x.list_id from public.crm_attributes x
            where x.workspace_id = o.workspace_id and x.type = 'record' and x.config -> 'objects' ? p_id::text and x.object_id is distinct from p_id loop
    if b.inv is not null or (select jsonb_array_length(x.config -> 'objects') from public.crm_attributes x where x.id = b.id) = 1 then
      update public.crm_records r set "values" = r."values" - b.id::text, updated_at = clock_timestamp() where r.object_id = b.object_id and r."values" ? b.id::text;
      update public.crm_entries e set "values" = e."values" - b.id::text, updated_at = clock_timestamp() where e.list_id = b.list_id and e."values" ? b.id::text;
      delete from public.crm_attributes x where x.id = b.id;
      perform public.crm_follow_attribute(b.object_id, b.list_id, b.id, false);
    else
      update public.crm_attributes x set config = x.config || jsonb_build_object('objects', (x.config -> 'objects') - p_id::text) where x.id = b.id;
    end if;
  end loop;
  ids := array(select r.id from public.crm_records r where r.object_id = p_id);
  if cardinality(ids) > 0 then
    if exists (select 1 from public.crm_attributes x where x.workspace_id = o.workspace_id and x.type = 'record' and x.object_id is distinct from p_id and coalesce(jsonb_array_length(x.config -> 'objects'), 0) <> 1) then
      perform public.crm_unlink(o.workspace_id, ids, null, 'system');
    end if;
    perform public.crm_let_go(o.workspace_id, ids);
  end if;
  delete from public.crm_objects x where x.id = p_id;
  delete from public.crm_interactions i where i.workspace_id = o.workspace_id and not exists (select 1 from public.crm_interaction_records l where l.interaction_id = i.id);
end; $$;

create or replace function public.crm_save_list(p_ws uuid, p_list jsonb, p_attributes jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q jsonb := public.crm_snake(p_list); l public.crm_lists; old public.crm_lists; obj public.crm_objects; fresh boolean; e jsonb; a public.crm_attributes; cols text[] := array['$name']; stage uuid; me uuid := auth.uid();
begin
  perform public.crm_gate(p_ws);
  fresh := public.crm_uuid(q ->> 'id') is null;
  if fresh then
    select o.* into obj from public.crm_objects o where o.id = public.crm_uuid(q ->> 'object_id') and o.workspace_id = p_ws;
    if not found or public.crm_level(obj.workspace_id, obj.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'Choose what the list holds.'); end if;
    if public.crm_level(obj.workspace_id, obj.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see ' || obj.plural || ' but not make lists of them.'); end if;
    perform public.crm_lock(p_ws);
    if (select count(*) from public.crm_lists x where x.workspace_id = p_ws) >= 500 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 500 lists.'); end if;
    l.id := gen_random_uuid(); l.workspace_id := p_ws; l.object_id := obj.id; l.icon := 'list'; l.color := 'grey'; l.archived := false; l.created_by := me; l.created_at := now();
    l.access := public.crm_clean_access(p_ws, q -> 'access', case when public.crm_role_of(me, p_ws) is null then null else me end);
    select coalesce(max(x.position), -1) + 1 into l.position from public.crm_lists x where x.workspace_id = p_ws;
  else
    select x.* into old from public.crm_lists x where x.id = public.crm_uuid(q ->> 'id') and x.workspace_id = p_ws;
    if not found or public.crm_list_level(old.id) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
    if public.crm_list_level(old.id) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || old.name || ' to change it.'); end if;
    perform public.crm_lock(p_ws);
    select x.* into old from public.crm_lists x where x.id = old.id;                  -- as it is now: someone else's change may have been ahead of us
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
    if public.crm_list_level(old.id) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || old.name || ' to change it.'); end if;
    l := old;
    if q ? 'access' then l.access := public.crm_clean_access(p_ws, q -> 'access', null); end if;
    if q ? 'object_id' and public.crm_uuid(q ->> 'object_id') is distinct from old.object_id then perform public.crm_fail('CRM_INVALID', 'A list keeps to one kind of record.'); end if;
  end if;
  if q ? 'name' or fresh then
    l.name := left(btrim(regexp_replace(coalesce(q ->> 'name', ''), '[[:space:]]+', ' ', 'g')), 100);
    if l.name = '' then perform public.crm_fail('CRM_INVALID', 'Give the list a name.'); end if;
  end if;
  if q ->> 'icon' ~ '^[A-Za-z0-9_-]{1,60}$' then l.icon := q ->> 'icon'; end if;
  if q ? 'color' then l.color := public.crm_color(q ->> 'color'); end if;
  if jsonb_typeof(q -> 'archived') = 'boolean' then l.archived := (q -> 'archived')::boolean; end if;
  if jsonb_typeof(q -> 'position') = 'number' then l.position := (q ->> 'position')::double precision; end if;
  if q ? 'form' and not fresh then l.form := public.crm_clean_form(null, l.id, q -> 'form'); end if;
  l.updated_at := clock_timestamp();
  if fresh then
    l.slug := public.crm_slug(l.name, array(select x.slug from public.crm_lists x where x.workspace_id = p_ws));
    insert into public.crm_lists select (l).*;
  else
    update public.crm_lists x set name = l.name, icon = l.icon, color = l.color, archived = l.archived, position = l.position, access = l.access, form = l.form, updated_at = l.updated_at where x.id = l.id;
  end if;
  if jsonb_typeof(p_attributes) = 'array' then
    if jsonb_array_length(p_attributes) > 200 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 200 attributes here.'); end if;
    for e in select x from jsonb_array_elements(p_attributes) x loop
      if public.crm_uuid(public.crm_snake(e) ->> 'id') is not null and not exists (select 1 from public.crm_attributes x where x.id = public.crm_uuid(public.crm_snake(e) ->> 'id') and x.list_id = l.id) then
        e := e - 'id';                                     -- an id made up by the app: this is a new one
      end if;
      a := public.crm_put_attribute(p_ws, null, l.id, e);
      cols := cols || a.id::text;
      if a.type = 'status' and stage is null then stage := a.id; end if;
    end loop;
  end if;
  if fresh then
    if stage is not null then
      insert into public.crm_views (workspace_id, list_id, name, kind, config, position, created_by)
      values (p_ws, l.id, 'Board', 'board', public.crm_view_config(cols) || jsonb_build_object('groupBy', jsonb_build_object('attr', stage), 'timeInStage', true), 0, me);
    end if;
    insert into public.crm_views (workspace_id, list_id, name, kind, config, position, created_by)
    values (p_ws, l.id, 'Table', 'table', public.crm_view_config(cols), 1, me);
  end if;
  perform public.crm_tell_shared(p_ws, case when fresh then null else old.access end, l.access, l.name, '/crm/l/' || l.id);
  return (select to_jsonb(x) from public.crm_lists x where x.id = l.id);
end; $$;

/* The same set-up (attributes, shared views, access) with nothing in it. */
create or replace function public.crm_duplicate_list(p_id uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.crm_lists; a record; v record; map jsonb := '{}'; cfg text; k record; n uuid := gen_random_uuid(); me uuid := auth.uid();
begin
  select x.* into l from public.crm_lists x where x.id = p_id;
  if not found or public.crm_list_level(p_id) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
  if public.crm_object_level(l.object_id) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can’t make lists of these records.'); end if;
  if btrim(coalesce(p_name, '')) = '' then perform public.crm_fail('CRM_INVALID', 'Give the list a name.'); end if;
  perform public.crm_lock(l.workspace_id);
  if (select count(*) from public.crm_lists x where x.workspace_id = l.workspace_id) >= 500 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 500 lists.'); end if;
  insert into public.crm_lists (id, workspace_id, object_id, name, slug, icon, color, position, access, created_by)
  values (n, l.workspace_id, l.object_id, left(btrim(p_name), 100), public.crm_slug(p_name, array(select x.slug from public.crm_lists x where x.workspace_id = l.workspace_id)), l.icon, l.color,
          (select max(x.position) + 1 from public.crm_lists x where x.workspace_id = l.workspace_id), public.crm_clean_access(l.workspace_id, l.access, case when public.crm_role_of(me, l.workspace_id) is null then null else me end), me);
  for a in select x.*, gen_random_uuid() as new_id from public.crm_attributes x where x.list_id = p_id order by x.position, x.id loop
    map := map || jsonb_build_object(a.id::text, a.new_id);
    insert into public.crm_attributes (id, workspace_id, list_id, slug, title, description, type, config, multi, required, system, archived, default_value, position)
    values (a.new_id, l.workspace_id, n, a.slug, a.title, a.description, a.type, a.config, a.multi, a.required, a.system, a.archived, a.default_value, a.position);
  end loop;
  for v in select x.* from public.crm_views x where x.list_id = p_id and not x.personal order by x.position, x.id loop
    cfg := v.config::text;
    for k in select e.key, e.value from jsonb_each_text(map) e loop cfg := replace(cfg, k.key, k.value); end loop;
    insert into public.crm_views (workspace_id, list_id, name, kind, config, position, created_by) values (l.workspace_id, n, v.name, v.kind, cfg::jsonb, v.position, me);
  end loop;
  for k in select e.key, e.value from jsonb_each_text(map) e loop
    update public.crm_attributes x set config = replace(x.config::text, k.key, k.value)::jsonb where x.list_id = n and x.config::text like '%' || k.key || '%';
    l.form := replace(l.form::text, k.key, k.value)::jsonb;
  end loop;
  update public.crm_lists x set form = l.form where x.id = n and l.form is not null;
  return (select to_jsonb(x) from public.crm_lists x where x.id = n);
end; $$;

create or replace function public.crm_delete_list(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l public.crm_lists;
begin
  select x.* into l from public.crm_lists x where x.id = p_id;
  if not found or public.crm_list_level(p_id) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
  if public.crm_list_level(p_id) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to ' || l.name || ' to delete it.'); end if;
  perform public.crm_lock(l.workspace_id);
  delete from public.crm_lists x where x.id = p_id;
end; $$;

-- ============================================================ 8. search, interactions, activity

/* A list goes: what was said on its entries stays on the records if everyone could see the list, and goes with it if not. */
create or replace function public.crm_trg_list_gone() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(public.crm_num(old.access ->> 'workspace'), 0) >= 1 then update public.crm_comments c set list_id = null where c.list_id = old.id; end if;
  return old;
end; $$;

/* How many slips it is from what somebody typed to this word: a letter missing, added or wrong, or two swapped. One is forgiven
   from four letters and two from eight (null: more than that), and from five letters it may be only the beginning of the word so far.
   Shorter ones have to be right. The same rule is in src/crm/data/near.ts. */
create or replace function public.crm_slips(p_typed text, p_word text) returns integer
language plpgsql immutable set search_path = public as $$
declare n integer := length(p_typed); most integer := case when n < 4 then 0 when n < 8 then 1 else 2 end;
  a text[]; b text[]; m integer; older integer[]; old integer[]; new integer[]; x integer; best integer;
begin
  if n < 4 then return case when starts_with(p_word, p_typed) then 0 end; end if;
  if length(p_word) < n - most or (n < 5 and length(p_word) > n + most) then return null; end if;
  a := string_to_array(p_typed, null); b := string_to_array(left(p_word, n + most), null); m := cardinality(b);
  old := array(select g from generate_series(0, m) g);                                   -- old[j + 1]: from the letters typed so far to the word's first j
  for i in 1 .. n loop
    new := array_fill(most + 1, array[m + 1]); new[1] := i; best := i;
    for j in greatest(1, i - most) .. least(m, i + most) loop
      x := least(old[j + 1] + 1, new[j] + 1, old[j] + case when a[i] = b[j] then 0 else 1 end);
      if i > 1 and j > 1 and a[i] = b[j - 1] and a[i - 1] = b[j] then x := least(x, older[j - 1] + 1); end if;
      new[j + 1] := x; best := least(best, x);
    end loop;
    if best > most then return null; end if;
    older := old; old := new;
  end loop;
  x := case when n < 5 then old[m + 1] else (select min(v) from unnest(old) v) end;
  return case when x <= most then x end;
end; $$;

/* Records by name, email, website or phone, then by web address, job title, town or any unique value, best match first: its own
   name (all of it, how it starts, then anywhere in it) before any address, whatever kind of record it is. Every word has to be
   there; "&" and "and" are one word in a name. A record's own id finds it. A pasted web address is tidied first: with a path it's that page ("linkedin.com/in/jane")
   or the company whose site it is, never everyone on that site. Nothing typed: the latest changed.
   With p_near, the ones that doesn't find instead: names a slip or two from what was typed (crm_slips), closest first. */
drop function if exists public.crm_search(uuid, text, uuid[], integer);
drop function if exists public.crm_svc_search(uuid, text, uuid[], integer, uuid, integer, uuid);
create or replace function public.crm_search(p_ws uuid, p_q text, p_objects uuid[] default null, p_limit integer default 20, p_near boolean default false) returns setof public.crm_records
language plpgsql stable security definer set search_path = public as $$
declare q text := btrim(regexp_replace(public.crm_fold(left(p_q, 500)), '[[:space:]]+', ' ', 'g')); words text[]; objs uuid[]; digits text; page text; n integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  marks constant text := '-_/&@()[],.;:|"''’'; gaps constant text := repeat(' ', length(marks)); longest text; also boolean; said text; starts text[];
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and o.enabled and public.crm_level(o.workspace_id, o.access) >= 1
                  and (p_objects is null or cardinality(p_objects) = 0 or o.id = any (p_objects)));
  if p_near then
    words := array(select distinct left(w, 40) from unnest(string_to_array(translate(q, marks, gaps), ' ')) w where w <> '' limit 8);
    longest := (select w from unnest(words) w order by length(w) desc, w limit 1);
    if coalesce(length(longest), 0) < 4 then return; end if;
    return query
      with near as materialized (
        -- a slip leaves out one letter at most, so a name that hasn't nearly all the letters of the longest word can't be it: that leaves few to look at properly
        select i.record_id, length(i.name) as len, string_to_array(translate(i.name, marks, gaps), ' ') as parts from public.crm_search_index i
         where i.workspace_id = p_ws and i.object_id = any (objs) and length(translate(longest, i.name, '')) <= case when length(longest) < 8 then 1 else 2 end
           and exists (select 1 from unnest(words) w where position(w in i.name) = 0)),
      close as materialized (
        select t.w as typed, d.w as part, public.crm_slips(t.w, d.w) * 2 + case when left(t.w, 1) = left(d.w, 1) then 0 else 1 end as far         -- the first letter is the one people get right
          from unnest(words) t(w) cross join (select distinct x.w from near c cross join lateral unnest(c.parts) x(w) where x.w <> '') d
         where length(translate(t.w, d.w, '')) <= case when length(t.w) < 4 then 0 when length(t.w) < 8 then 1 else 2 end)
      select r.* from (
        select y.record_id, y.len, sum(y.far) as far
          from (select c.record_id, c.len, k.typed, min(k.far) as far from near c cross join lateral unnest(c.parts) x(w) join close k on k.part = x.w and k.far is not null group by 1, 2, 3) y
         group by y.record_id, y.len having count(*) = cardinality(words) order by 3, 2, 1 limit n) h
      join public.crm_records r on r.id = h.record_id order by h.far, h.len, r.name, r.id;
    return;
  end if;
  if q = '' then
    return query select r.* from unnest(objs) o(id) cross join lateral (select x.* from public.crm_records x where x.object_id = o.id order by x.updated_at desc limit n) r order by r.updated_at desc, r.id limit n;
    return;
  end if;
  if public.crm_uuid(q) is not null then
    return query select r.* from public.crm_records r where r.id = public.crm_uuid(q) and r.workspace_id = p_ws and r.object_id = any (objs);
    return;
  end if;
  if q ~ '^(https?://)?([a-z0-9_-]+\.)+[a-z][a-z0-9-]+(:[0-9]+)?([/?#].*)?$' and q !~ '@' then
    q := regexp_replace(q, '^(https?://)?(www\.)?', '');
    page := rtrim(regexp_replace(q, '[?#].*$', ''), '/');
    q := regexp_replace(q, '[:/?#].*$', '');
    if page = q then page := null; end if;
  end if;
  words := string_to_array(q, ' ');
  digits := case when q ~ '^[+0-9() .-]+$' then regexp_replace(regexp_replace(q, '[^0-9]', '', 'g'), '^0+', '') else '' end;
  also := q ~ '&|\mand\M' and regexp_replace(q, '&|\mand\M| ', '', 'g') <> '';
  said := case when also then btrim(regexp_replace(q, ' ?& ?', ' and ', 'g')) else q end;
  starts := array(select ' ' || w || case when w = 'and' then ' ' else '' end from unnest(string_to_array(said, ' ')) w where w <> '');           -- each word, as the start of one in a name
  return query
    select r.* from (
      select i.record_id, case when page is not null and position(page in i.more) > 0 then 0 when s.name = said then 0 when left(s.name, length(said)) = said then 1 when position(' ' || said in ' ' || s.name) > 0 then 2
                               when position(said in s.name) > 0 and position('@' in s.name) = 0 then 3                                         -- (someone without a name is called by their email address)
                               when cardinality(starts) > 1 and not exists (select 1 from unnest(starts) w where position(w in ' ' || s.name || ' ') = 0) then 4
                               when cardinality(words) > 1 and position('@' in i.name) = 0 and not exists (select 1 from unnest(words) w where position(w in i.name) = 0) then 5
                               when ' ' || i.keys like '% ' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%' then 6
                               when not exists (select 1 from unnest(words) w where position(w in i.name) = 0 and position(w in i.keys) = 0) or (length(digits) >= 4 and position(digits in i.keys) > 0) then 7 else 8 end as rank, length(i.name) as len
        from public.crm_search_index i cross join lateral (select case when also then replace(replace(replace(i.name, ' &', '&'), '& ', '&'), '&', ' and ') else i.name end as name) s
       where i.workspace_id = p_ws and i.object_id = any (objs)
         and (not exists (select 1 from unnest(words) w where position(w in i.name) = 0 and position(w in i.keys) = 0 and (page is not null or position(w in i.more) = 0))
              or (also and (position('&' in i.name) > 0 or position(' and ' in i.name) > 0) and not exists (select 1 from unnest(starts) w where position(w in ' ' || s.name || ' ') = 0))
              or (page is not null and position(page in i.more) > 0)
              or (length(digits) >= 4 and position(digits in i.keys) > 0))
       order by 2, 3, 1 limit n) h
    join public.crm_records r on r.id = h.record_id order by h.rank, h.len, r.name, r.id;
end; $$;

/* An address and every domain it's under, as a list of addresses and domains might name it: "a@x.y.com" is a@x.y.com, x.y.com,
   y.com and com. crm_list_key is the other side, one line of such a list. Together they are listed() in sync.ts. */
create or replace function public.crm_address_keys(p_email text) returns text[] language sql immutable set search_path = public as $$
  select case when position('@' in e) > 1 then e || array(select array_to_string(d[i:], '.') from generate_series(1, cardinality(d)) i) else '{}'::text[] end
    from (select e, string_to_array(substring(e from '[^@]*$'), '.') as d from (select lower(btrim(coalesce(substring(p_email from '<([^<>]+)>'), p_email, ''))) as e) x) y;
$$;
create or replace function public.crm_list_key(p text) returns text language sql immutable set search_path = public as $$
  select regexp_replace(regexp_replace(regexp_replace(lower(btrim(coalesce(p, ''))), '^\*?[@.]', ''), '^https?://(www\.)?', ''), '/.*$', '');
$$;
create or replace function public.crm_listed(p_list text[], p_emails text[]) returns boolean language sql immutable set search_path = public as $$
  select coalesce(cardinality(p_list), 0) > 0 and exists (select 1 from unnest(p_emails) e cross join lateral unnest(public.crm_address_keys(e)) k where k in (select public.crm_list_key(y) from unnest(p_list) y));
$$;

/* How much of an interaction this person may see. Its owner sees all of it. With a protected address, everyone else, admins
   and workflows too, gets who and when. Then the people its mailbox, or its owner, gave it to in full; then what it's shared as. */
create or replace function public.crm_seen(p_user uuid, p_owner uuid, p_mailbox uuid, p_share text, p_protected boolean default false, p_share_with uuid[] default '{}') returns text
language sql stable security definer set search_path = public as $$
  select case when p_owner = p_user then 'full'
              when p_protected then 'metadata'
              when public.crm_trusted() or p_user = any (p_share_with) then 'full'
              when p_mailbox is not null and exists (select 1 from public.crm_mailboxes b where b.id = p_mailbox and p_user = any (b.share_with)) then 'full'
              else p_share end;
$$;

/* One interaction as the caller may see it. A title, a place and the link to join are null below "subject"; a body and a custom
   kind's answers below "full". record_ids are only those they can read (p_objects). For someone else's, "share" is what the
   caller gets; only its owner is told who else it was shared with. */
create or replace function public.crm_interaction_json(i public.crm_interactions, p_objects uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
      'id', i.id, 'workspace_id', i.workspace_id, 'kind', i.kind, 'direction', i.direction, 'at', i.at, 'ends_at', i.ends_at,
      'title', case when s.seen <> 'metadata' then i.title end, 'body', case when s.seen = 'full' then i.body end, 'outcome', case when s.seen <> 'metadata' then i.outcome end,
      'user_id', i.user_id, 'share', case when i.user_id = auth.uid() then i.share else s.seen end, 'thread_id', i.thread_id, 'mailbox_id', i.mailbox_id, 'participants', i.participants,
      'protected', i.protected, 'join_url', case when s.seen <> 'metadata' then i.join_url end, 'place', case when s.seen <> 'metadata' then i.place end,
      'kind_id', case when s.seen <> 'metadata' then i.kind_id end, 'kind_values', case when s.seen = 'full' then i.kind_values else '{}'::jsonb end,
      'record_ids', l.every, 'manual_ids', l.by_hand, 'created_at', i.created_at)
    || case when i.user_id = auth.uid() then jsonb_build_object('share_with', to_jsonb(i.share_with)) else '{}'::jsonb end
    from (select public.crm_seen(auth.uid(), i.user_id, i.mailbox_id, i.share, i.protected, i.share_with) as seen) s
    cross join lateral (select coalesce(jsonb_agg(x.record_id order by x.record_id), '[]'::jsonb) as every, coalesce(jsonb_agg(x.record_id order by x.record_id) filter (where x.by_hand), '[]'::jsonb) as by_hand
                          from public.crm_interaction_records x join public.crm_records r on r.id = x.record_id where x.interaction_id = i.id and not x.removed and r.object_id = any (p_objects)) l;
$$;

/* The timeline's emails, meetings, calls and other activity, newest first. Ask again from the last one's moment for the ones
   before it: all that share that moment come together, however many that is, so none falls between two pages. */
create or replace function public.crm_interactions(p_ws uuid, p_records uuid[] default null, p_kinds text[] default null, p_before timestamptz default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare objs uuid[]; n integer := least(greatest(coalesce(p_limit, 50), 1), 500); recs uuid[]; out_rows jsonb;
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  recs := case when p_records is null then null else public.crm_allowed(p_ws, p_records, 1) end;
  select coalesce(jsonb_agg(public.crm_interaction_json(i, objs) order by i.at desc, i.id desc), '[]'::jsonb) into out_rows
    from (select x.* from public.crm_interactions x
           where x.workspace_id = p_ws and (p_kinds is null or cardinality(p_kinds) = 0 or x.kind = any (p_kinds)) and (p_before is null or x.at < p_before)
             and case when recs is not null then exists (select 1 from public.crm_interaction_records l where l.interaction_id = x.id and l.record_id = any (recs) and not l.removed)
                      else exists (select 1 from public.crm_interaction_records l join public.crm_records r on r.id = l.record_id where l.interaction_id = x.id and not l.removed and r.object_id = any (objs)) end
           order by x.at desc fetch first (n) rows with ties) i;
  return out_rows;
end; $$;

/* A time zone's name, or UTC when there's no such place. */
create or replace function public.crm_zone(p_zone text) returns text language plpgsql stable set search_path = public as $$
begin perform now() at time zone p_zone; return coalesce(p_zone, 'UTC'); exception when invalid_parameter_value then return 'UTC'; end; $$;
/* How many emails, meetings, calls and other activity there have been: what a report of them counts, whatever their number.
   p_by: day, week, month, quarter or year (one of them; its first day), user, kind, direction. The days are p_zone's and p_until
   is counted too; what's still to come hasn't happened yet. The same ones as above: each is on a record they can open. */
create or replace function public.crm_activity_counts(p_ws uuid, p_by text[] default '{}', p_since date default null, p_until date default null, p_zone text default 'UTC', p_users text[] default null) returns jsonb
language plpgsql stable security definer set search_path = public set plan_cache_mode = force_custom_plan as $$
declare objs uuid[]; zone text := public.crm_zone(p_zone); out_rows jsonb; part text := (select b from unnest(p_by) b where b in ('day', 'week', 'month', 'quarter', 'year') limit 1);
  lo timestamptz := coalesce(p_since::timestamp at time zone zone, '-infinity'); hi timestamptz := least((p_until + 1)::timestamp at time zone zone, now());
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) into out_rows from (
    select date_trunc(part, x.at at time zone zone)::date as day, case when 'user' = any (p_by) then x.user_id end as user_id, case when 'kind' = any (p_by) then x.kind end as kind,
           case when 'direction' = any (p_by) then x.direction end as direction, count(*) as n
      from public.crm_interactions x
     where x.workspace_id = p_ws and x.at >= lo and x.at < hi and (p_users is null or coalesce(x.user_id::text, '') = any (p_users))
       and exists (select 1 from public.crm_interaction_records l join public.crm_records r on r.id = l.record_id where l.interaction_id = x.id and not l.removed and r.object_id = any (objs))
     group by 1, 2, 3, 4) q;
  return out_rows;
end; $$;
/* The records behind some of them: those they can open, the latest first. '' is nobody, or no direction. */
create or replace function public.crm_activity_records(p_ws uuid, p_since date default null, p_until date default null, p_zone text default 'UTC', p_users text[] default null, p_kinds text[] default null, p_directions text[] default null, p_limit integer default 5000) returns jsonb
language plpgsql stable security definer set search_path = public set plan_cache_mode = force_custom_plan as $$
declare objs uuid[]; zone text := public.crm_zone(p_zone); out_rows jsonb; n integer := least(greatest(coalesce(p_limit, 5000), 1), 5000);
  lo timestamptz := coalesce(p_since::timestamp at time zone zone, '-infinity'); hi timestamptz := least((p_until + 1)::timestamp at time zone zone, now());
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  select coalesce(jsonb_agg(q.record_id order by q.last desc, q.record_id), '[]'::jsonb) into out_rows from (
    select l.record_id, max(x.at) as last
      from public.crm_interactions x join public.crm_interaction_records l on l.interaction_id = x.id and not l.removed join public.crm_records r on r.id = l.record_id and r.object_id = any (objs)
     where x.workspace_id = p_ws and x.at >= lo and x.at < hi and (p_users is null or coalesce(x.user_id::text, '') = any (p_users))
       and (p_kinds is null or x.kind = any (p_kinds)) and (p_directions is null or coalesce(x.direction, '') = any (p_directions))
     group by 1 order by 2 desc, 1 limit n) q;
  return out_rows;
end; $$;

/* The one the caller means, if it's theirs or on a record they can read; else it isn't there. */
create or replace function public.crm_find_interaction(p_ws uuid, p_id uuid) returns public.crm_interactions
language plpgsql stable security definer set search_path = public as $$
declare i public.crm_interactions;
begin
  select x.* into i from public.crm_interactions x where x.id = p_id and x.workspace_id = p_ws
     and (x.user_id = auth.uid() or exists (select 1 from public.crm_interaction_records l join public.crm_records r on r.id = l.record_id join public.crm_objects o on o.id = r.object_id
            where l.interaction_id = x.id and not l.removed and public.crm_level(o.workspace_id, o.access) >= 1));
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That isn’t there any more, or isn’t shared with you.'); end if;
  return i;
end; $$;
create or replace function public.crm_interaction(p_ws uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  return public.crm_interaction_json(public.crm_find_interaction(p_ws, p_id), array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1));
end; $$;

/* What someone wrote anywhere in the CRM, newest first: notes, comments, tasks, calls (their summary and transcript too) and hand-logged
   activity by their words; emails and meetings by title, and only one the caller may know, so a hidden subject is never found.
   Every word has to be there. It has to be about a record they can read; notes and tasks about none are the team's.
   "call" is a call on the Calls page (its id); anything else logged by hand is "activity" (the interaction's id). */
create or replace function public.crm_search_activity(p_ws uuid, p_q text, p_what text[] default null, p_record uuid default null, p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = public set plan_cache_mode = force_custom_plan as $$
declare
  terms text[] := (string_to_array(btrim(regexp_replace(left(coalesce(p_q, ''), 200), '[[:space:]]+', ' ', 'g')), ' '))[1:12]; pats text[]; first text; n integer := least(greatest(coalesce(p_limit, 20), 1), 50); me uuid := auth.uid();
  objs uuid[]; lists uuid[]; boxes uuid[]; naming uuid[] := '{}'; trusted boolean := public.crm_trusted(); proj text; ours boolean; hits jsonb; every boolean := coalesce(cardinality(p_what), 0) = 0;
begin
  perform public.crm_gate(p_ws);
  if coalesce(terms[1], '') = '' then return '[]'::jsonb; end if;
  pats := array(select '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%' from unnest(terms) w);
  first := (select p from unnest(pats) p order by length(p) desc limit 1);          -- the longest word is the one the text indexes look for
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  if p_record is not null and cardinality(public.crm_allowed(p_ws, array[p_record], 1)) = 0 then return '[]'::jsonb; end if;
  lists := array(select l.id from public.crm_lists l where l.workspace_id = p_ws and l.object_id = any (objs) and public.crm_level(l.workspace_id, l.access) >= 1);
  boxes := array(select b.id from public.crm_mailboxes b where b.workspace_id = p_ws and me = any (b.share_with));
  select s.tasks_project_id::text into proj from public.crm_settings s where s.workspace_id = p_ws;
  ours := public.crm_project_ok(p_ws, proj, 1);                -- somebody may have made it private
  -- a note keeps "a record" for one that's named in it: it's found by that record's name too, by those who may open it
  if every or 'note' = any (p_what) then
    naming := array(select distinct x.id from public.crm_notes x cross join lateral jsonb_path_query(x.body, 'lax $[*].spans[*].href') h
        cross join lateral (select public.crm_uuid(substring(h #>> '{}' from '^/crm/o/[^/]+/([^/]+)$')) as id) l left join public.crm_merged m on m.id = l.id join public.crm_records r on r.id = coalesce(m.into_id, l.id)
      where x.workspace_id = p_ws and x.text ilike '%a record%' and r.object_id = any (objs) and r.name ilike any (pats));
  end if;
  with h as (
    (select 'note' as what, x.id, coalesce(nullif(x.title, ''), 'Untitled note') as title, public.crm_note_says(p_ws, me, x.body, x.text) as words, x.updated_at as at, x.created_by as who, x.record_id || x.linked_ids as recs
       from public.crm_notes x
      where (every or 'note' = any (p_what)) and x.workspace_id = p_ws and (x.title ilike first or x.text ilike first or x.id = any (naming)) and (x.title || ' ' || public.crm_note_says(p_ws, me, x.body, x.text)) ilike all (pats)
        and (x.record_id is null or exists (select 1 from public.crm_records r where r.id = x.record_id and r.object_id = any (objs))) and (p_record is null or x.record_id = p_record or p_record = any (x.linked_ids))
      order by x.updated_at desc limit n)
    union all
    (select 'comment', x.id, 'Comment on ' || coalesce(nullif(r.name, ''), 'a record'), x.body, x.created_at, x.created_by, array[x.record_id]
       from public.crm_comments x join public.crm_records r on r.id = x.record_id
      where (every or 'comment' = any (p_what)) and x.workspace_id = p_ws and x.body ilike all (pats) and r.object_id = any (objs) and (x.list_id is null or x.list_id = any (lists)) and (p_record is null or x.record_id = p_record)
      order by x.created_at desc limit n)
    union all
    (select 'task', x.id, x.title, '', x.created_at, public.crm_uuid(x.assignee_id), array(select l.record_id from public.crm_task_links l where l.task_id = x.id)
       from public.tasks x
      where (every or 'task' = any (p_what)) and x.workspace_id = p_ws and x.archived_at is null and x.title ilike all (pats)
        and case when p_record is not null then exists (select 1 from public.crm_task_links l where l.task_id = x.id and l.record_id = p_record)
                 else x.project_id = proj or exists (select 1 from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = x.id and r.object_id = any (objs)) end
        and case when x.project_id = proj then ours else public.crm_project_ok(p_ws, x.project_id, 1) end
      order by x.created_at desc limit n)
    union all
    (select 'call', x.id, x.title, btrim(concat_ws(' ', nullif(x.notes, ''), nullif(x.summary, ''), x.transcript)), x.at, x.created_by, x.record_ids
       from public.crm_calls x
      where (every or 'call' = any (p_what)) and x.workspace_id = p_ws and (x.title ilike first or x.notes ilike first or x.summary ilike first or x.transcript ilike first) and (x.title || ' ' || x.notes || ' ' || x.summary || ' ' || x.transcript) ilike all (pats)
        and exists (select 1 from public.crm_records r where r.id = any (x.record_ids) and r.object_id = any (objs)) and (p_record is null or p_record = any (x.record_ids))
      order by x.at desc limit n)
    union all
    (select case when x.kind in ('email', 'meeting') then x.kind else 'activity' end, x.id, x.title, case when f.whole then coalesce(x.body, '') else '' end, x.at, x.user_id,
            array(select l.record_id from public.crm_interaction_records l where l.interaction_id = x.id and not l.removed)
       from public.crm_interactions x
      -- what's written in it is found, and quoted, only for those who have it in full (as crm_seen() says)
      cross join lateral (select x.kind not in ('email', 'meeting') and (x.user_id = me or trusted or x.share = 'full' or me = any (x.share_with) or x.mailbox_id = any (boxes)) as whole) f
      where (every or (case when x.kind in ('email', 'meeting') then x.kind else 'activity' end) = any (p_what)) and x.workspace_id = p_ws
        and (case when f.whole then x.title || ' ' || coalesce(x.body, '') else x.title end) ilike all (pats)
        and not (x.kind = 'call' and exists (select 1 from public.crm_calls c where c.interaction_id = x.id))        -- it's on the Calls page, and found there
        -- crm_seen() is "subject" or more, written out so that 200,000 of them needn't each call it
        and (x.user_id = me or (not x.protected and (trusted or x.share in ('subject', 'full') or me = any (x.share_with) or x.mailbox_id = any (boxes))))
        and exists (select 1 from public.crm_interaction_records l join public.crm_records r on r.id = l.record_id where l.interaction_id = x.id and not l.removed and r.object_id = any (objs) and (p_record is null or l.record_id = p_record))
      order by x.at desc, x.id limit n)
  )
  select jsonb_agg(jsonb_build_object('what', y.what, 'id', y.id, 'title', y.title, 'snippet', btrim(substring(y.words from greatest(position(lower(terms[1]) in lower(y.words)) - 40, 1) for 160)), 'at', y.at, 'user_id', y.who,
           'record_ids', coalesce((select jsonb_agg(r.id order by r.id) from public.crm_records r where r.id = any (y.recs) and r.object_id = any (objs)), '[]'::jsonb)) order by y.at desc, y.id) into hits
    from (select * from h order by h.at desc, h.id limit n) y;
  return coalesce(hits, '[]'::jsonb);
end; $$;

/* First, last and next contact, with one more interaction in them. (The mail and calendar sync sets the lot, with strength.) */
create or replace function public.crm_touch_comms(p_records uuid[], p_at timestamptz, p_user uuid, p_kind text) returns void
language plpgsql security definer set search_path = public as $$
declare pt jsonb := jsonb_build_object('at', public.crm_iso(p_at::text), 'userId', p_user, 'kind', p_kind);
begin
  update public.crm_records r set comms = public.crm_merge_comms(r.comms, case when p_at > now() then jsonb_build_object('next', pt) else jsonb_build_object('first', pt, 'last', pt) end), updated_at = clock_timestamp()
   where r.id = any (p_records);
end; $$;

/* These records' first, last and next contact again, from what's on them now: something was changed, unlinked or deleted.
   As commsFrom() in strength.ts, but for the strength itself, which the next sync works out. */
create or replace function public.crm_refresh_comms(p_records uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  with p as materialized (
    select l.record_id, i.at, i.kind, i.at > now() as ahead, jsonb_build_object('at', public.crm_iso(i.at::text), 'userId', i.user_id, 'kind', i.kind) as pt
      from public.crm_interaction_records l join public.crm_interactions i on i.id = l.interaction_id where l.record_id = any (p_records) and not l.removed
  ), c as (
    select p.record_id, jsonb_strip_nulls(jsonb_build_object(
        'first', (array_agg(pt order by at) filter (where not ahead))[1], 'last', (array_agg(pt order by at desc) filter (where not ahead))[1], 'next', (array_agg(pt order by at) filter (where ahead and kind <> 'email'))[1],
        'firstEmail', (array_agg(pt order by at) filter (where not ahead and kind = 'email'))[1], 'lastEmail', (array_agg(pt order by at desc) filter (where not ahead and kind = 'email'))[1],
        'firstMeeting', (array_agg(pt order by at) filter (where not ahead and kind = 'meeting'))[1], 'lastMeeting', (array_agg(pt order by at desc) filter (where not ahead and kind = 'meeting'))[1],
        'nextMeeting', (array_agg(pt order by at) filter (where ahead and kind = 'meeting'))[1])) as points
      from p group by p.record_id
  )
  update public.crm_records r set comms = x.comms, updated_at = clock_timestamp()
    from (select y.id, case when c.points is null then null else c.points || jsonb_strip_nulls(jsonb_build_object('strength', y.comms -> 'strength', 'strongest', y.comms -> 'strongest')) end as comms
            from public.crm_records y left join c on c.record_id = y.id where y.id = any (p_records)) x
   where r.id = x.id and r.comms is distinct from x.comms;
end; $$;

/* What someone answered for a custom kind of activity, by its attributes' ids. What an attribute that's gone held (p_old) stays. */
create or replace function public.crm_kind_values(p_kind public.crm_activity_kinds, p_values jsonb, p_old jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb; v jsonb; k text; out_values jsonb := coalesce(p_old, '{}'::jsonb);
begin
  for a in select x from jsonb_array_elements(p_kind.attributes) x loop
    k := a ->> 'id'; v := case when jsonb_typeof(p_values) = 'object' then nullif(p_values -> k, 'null'::jsonb) end;
    if jsonb_typeof(v) = 'string' then v := nullif(to_jsonb(btrim(v #>> '{}')), '""'::jsonb); end if;
    if v is null then
      if a -> 'required' = 'true'::jsonb then perform public.crm_fail('CRM_REQUIRED', (a ->> 'title') || ' is required.'); end if;
      out_values := out_values - k; continue;
    end if;
    v := case a ->> 'type'
      when 'number' then case when jsonb_typeof(v) = 'number' then v when public.crm_num(v #>> '{}') is not null then to_jsonb(public.crm_num(v #>> '{}')) end
      when 'checkbox' then case when jsonb_typeof(v) = 'boolean' then v end
      when 'date' then case when public.crm_is_day(left(v #>> '{}', 10)) then to_jsonb(left(v #>> '{}', 10)) end
      when 'select' then case when exists (select 1 from jsonb_array_elements(coalesce(a -> 'options', '[]'::jsonb)) o where o -> 'id' = v) then v end
      when 'url' then to_jsonb(public.crm_url(v #>> '{}'))
      else case when jsonb_typeof(v) in ('string', 'number') then to_jsonb(left(v #>> '{}', 5000)) end end;
    if v is null then perform public.crm_fail('CRM_INVALID', 'Check ' || (a ->> 'title') || ': that value doesn’t fit.'); end if;
    out_values := out_values || jsonb_build_object(k, v);
  end loop;
  return out_values;
end; $$;

/* Teammates, as an interaction's participants. */
create or replace function public.crm_team_people(p_ws uuid, p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[] := array(select distinct x from unnest(p_ids) x);
begin
  if cardinality(ids) > 20 then perform public.crm_fail('CRM_LIMIT', 'Add up to 20 teammates.'); end if;
  if exists (select 1 from unnest(ids) x where public.crm_role_of(x, p_ws) is null) then perform public.crm_fail('CRM_INVALID', 'Choose teammates in this workspace.'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('email', lower(coalesce((select nullif(p.email, '') from public.profiles p where p.id = x), (select m.email from public.workspace_members m where m.user_id = x and m.workspace_id = p_ws limit 1), '')),
                                                       'name', public.crm_person(x)) order by public.crm_person(x), x) from unnest(ids) x), '[]'::jsonb);
end; $$;

/* A call, a meeting that wasn't in a calendar, or anything else someone writes down:
   {kind, at, endsAt, title, body, outcome, place, kindId, kindValues, participantIds, recordIds}. */
create or replace function public.crm_log_activity(p_ws uuid, p_activity jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_activity); ids uuid[]; every uuid[]; i public.crm_interactions; x uuid; k public.crm_activity_kinds; starts timestamptz; ends timestamptz;
begin
  perform public.crm_gate(p_ws);
  ids := array(select distinct y from unnest(public.crm_ids(q -> 'record_ids')) y);
  if cardinality(ids) = 0 then perform public.crm_fail('CRM_INVALID', 'Choose who or what this is about.'); end if;
  if cardinality(ids) > 100 then perform public.crm_fail('CRM_LIMIT', 'Log an activity on up to 100 records at a time.'); end if;
  if cardinality(public.crm_allowed(p_ws, ids, 1)) < cardinality(ids) then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  if cardinality(public.crm_allowed(p_ws, ids, 2)) < cardinality(ids) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not add to them.'); end if;
  if coalesce(q ->> 'kind', '') not in ('call', 'meeting', 'other') then perform public.crm_fail('CRM_INVALID', 'Choose a call, a meeting or another activity.'); end if;
  if btrim(coalesce(q ->> 'title', '')) = '' then perform public.crm_fail('CRM_REQUIRED', 'Give it a title.'); end if;
  if public.crm_iso(coalesce(q ->> 'at', now()::text)) is null then perform public.crm_fail('CRM_INVALID', 'Choose when it happened.'); end if;
  starts := public.crm_iso(coalesce(q ->> 'at', now()::text))::timestamptz;
  if nullif(q ->> 'ends_at', '') is not null then
    ends := public.crm_iso(q ->> 'ends_at')::timestamptz;
    if ends is null or ends < starts then perform public.crm_fail('CRM_INVALID', 'It has to end after it starts.'); end if;
  end if;
  if q ->> 'kind' = 'other' and nullif(q ->> 'kind_id', '') is not null then
    select y.* into k from public.crm_activity_kinds y where y.id = public.crm_uuid(q ->> 'kind_id') and y.workspace_id = p_ws and not y.archived;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of activity isn’t here any more.'); end if;
  end if;
  perform public.crm_lock(p_ws);
  -- on the people's companies too, where the caller can see them
  every := public.crm_allowed(p_ws, ids || array(select y from public.crm_records r join public.crm_attributes a on a.object_id = r.object_id and a.type = 'record' and a.slug = 'company' and not a.archived
                                                  cross join lateral unnest(public.crm_ids(r."values" -> a.id::text)) y where r.id = any (ids)), 1);
  insert into public.crm_interactions (workspace_id, kind, at, ends_at, title, body, outcome, place, kind_id, kind_values, participants, user_id, share)
  values (p_ws, q ->> 'kind', starts, ends, left(btrim(q ->> 'title'), 500), nullif(left(btrim(coalesce(q ->> 'body', '')), 50000), ''), nullif(left(btrim(coalesce(q ->> 'outcome', '')), 200), ''),
          nullif(left(btrim(coalesce(q ->> 'place', '')), 500), ''), k.id, case when k.id is null then '{}'::jsonb else public.crm_kind_values(k, q -> 'kind_values') end,
          public.crm_team_people(p_ws, public.crm_ids(q -> 'participant_ids')), auth.uid(), 'full')
  returning * into i;
  insert into public.crm_interaction_records (interaction_id, record_id, by_hand) select i.id, y, y = any (ids) from unnest(every) y;
  perform public.crm_refresh_comms(every);
  foreach x in array ids loop
    perform public.crm_emit(p_ws, case i.kind when 'call' then 'call_logged' else 'activity_logged' end, (select r.object_id from public.crm_records r where r.id = x), null, x, null, null,
      jsonb_build_object('title', i.title, 'text', i.body, 'interactionId', i.id)
        || case i.kind when 'call' then jsonb_build_object('outcome', i.outcome) else jsonb_build_object('kind', i.kind, 'kindId', i.kind_id, 'values', i.kind_values) end, public.crm_from());
  end loop;
  return public.crm_interaction(p_ws, i.id);
end; $$;

/* Something logged by hand, for changing: by whoever logged it, or an admin. What came from a mailbox or a calendar is changed there. */
create or replace function public.crm_hand_logged(p_ws uuid, p_id uuid) returns public.crm_interactions
language plpgsql security definer set search_path = public as $$
declare i public.crm_interactions;
begin
  perform public.crm_gate(p_ws);
  perform public.crm_lock(p_ws);
  i := public.crm_find_interaction(p_ws, p_id);
  if i.mailbox_id is not null or i.external_id is not null then perform public.crm_fail('CRM_READONLY', 'This came from a mailbox or calendar, so it’s changed there.'); end if;
  if i.user_id is distinct from auth.uid() and not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Only whoever logged this, or an admin, can change it.'); end if;
  return i;
end; $$;
/* {at, endsAt, title, body, outcome, place, kindValues, participantIds}: only what's given changes; participantIds is everyone who was
   there, not only who's new. A call on the Calls page follows its title and time. */
create or replace function public.crm_save_activity(p_ws uuid, p_id uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_patch); i public.crm_interactions; was public.crm_interactions; k public.crm_activity_kinds;
begin
  was := public.crm_hand_logged(p_ws, p_id); i := was;
  if q ? 'title' then
    i.title := left(btrim(coalesce(q ->> 'title', '')), 500);
    if i.title = '' then perform public.crm_fail('CRM_REQUIRED', 'Give it a title.'); end if;
  end if;
  if q ? 'at' then
    if public.crm_iso(q ->> 'at') is null then perform public.crm_fail('CRM_INVALID', 'Choose when it happened.'); end if;
    i.at := public.crm_iso(q ->> 'at')::timestamptz;
    if not (q ? 'ends_at') then i.ends_at := i.ends_at + (i.at - was.at); end if;            -- moved, not made longer
  end if;
  if q ? 'ends_at' then
    i.ends_at := public.crm_iso(q ->> 'ends_at')::timestamptz;
    if i.ends_at is null and nullif(q ->> 'ends_at', '') is not null then perform public.crm_fail('CRM_INVALID', 'Choose when it ended.'); end if;
  end if;
  if i.ends_at < i.at then perform public.crm_fail('CRM_INVALID', 'It has to end after it starts.'); end if;
  if q ? 'body' then i.body := nullif(left(btrim(coalesce(q ->> 'body', '')), 50000), ''); end if;
  if q ? 'outcome' then i.outcome := nullif(left(btrim(coalesce(q ->> 'outcome', '')), 200), ''); end if;
  if q ? 'place' then i.place := nullif(left(btrim(coalesce(q ->> 'place', '')), 500), ''); end if;
  if q ? 'kind_values' and i.kind_id is not null then
    select y.* into k from public.crm_activity_kinds y where y.id = i.kind_id;
    i.kind_values := public.crm_kind_values(k, q -> 'kind_values', i.kind_values);
  end if;
  if q ? 'participant_ids' then i.participants := public.crm_team_people(p_ws, public.crm_ids(q -> 'participant_ids')); end if;
  update public.crm_interactions x set at = i.at, ends_at = i.ends_at, title = i.title, body = i.body, outcome = i.outcome, place = i.place, kind_values = i.kind_values, participants = i.participants where x.id = i.id;
  if (i.title, i.at, i.ends_at, i.body) is distinct from (was.title, was.at, was.ends_at, was.body) then      -- (its words follow by themselves: crm_trg_call)
    update public.crm_calls c set title = i.title, at = i.at,
           duration_min = case when i.ends_at is distinct from was.ends_at and i.ends_at is not null then least(round(extract(epoch from i.ends_at - i.at) / 60)::integer, 10080) else c.duration_min end where c.interaction_id = i.id;
  end if;
  if i.at is distinct from was.at then perform public.crm_refresh_comms(array(select l.record_id from public.crm_interaction_records l where l.interaction_id = i.id and not l.removed)); end if;
  return public.crm_interaction(p_ws, i.id);
end; $$;
create or replace function public.crm_delete_activity(p_ws uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i public.crm_interactions := public.crm_hand_logged(p_ws, p_id); recs uuid[];
begin
  recs := array(select l.record_id from public.crm_interaction_records l where l.interaction_id = i.id and not l.removed);
  delete from public.crm_calls c where c.interaction_id = i.id;                -- the call it is goes with it, transcript and all
  delete from public.crm_interactions x where x.id = i.id;
  perform public.crm_refresh_comms(recs);
end; $$;

/* Put an email, a meeting or anything else on records by hand, or take it off. The next sync leaves both as they are. */
create or replace function public.crm_link_interaction(p_ws uuid, p_id uuid, p_add uuid[], p_remove uuid[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i public.crm_interactions; plus uuid[] := array(select distinct x from unnest(p_add) x where not (x = any (coalesce(p_remove, '{}')))); less uuid[] := array(select distinct x from unnest(p_remove) x); named uuid[];
begin
  perform public.crm_gate(p_ws);
  named := plus || less;
  if cardinality(named) > 200 then perform public.crm_fail('CRM_LIMIT', 'Change up to 200 records at a time.'); end if;
  perform public.crm_lock(p_ws);
  i := public.crm_find_interaction(p_ws, p_id);
  if cardinality(public.crm_allowed(p_ws, named, 1)) < cardinality(named) then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  if cardinality(public.crm_allowed(p_ws, named, 2)) < cardinality(named) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not change what’s on them.'); end if;
  insert into public.crm_interaction_records (interaction_id, record_id, by_hand) select i.id, x, true from unnest(plus) x
    on conflict (interaction_id, record_id) do update set by_hand = true, removed = false;
  update public.crm_interaction_records l set removed = true, by_hand = true where l.interaction_id = i.id and l.record_id = any (less);
  if (select count(*) from public.crm_interaction_records l where l.interaction_id = i.id and not l.removed) > 200 then perform public.crm_fail('CRM_LIMIT', 'One email or meeting can be on up to 200 records.'); end if;
  perform public.crm_refresh_comms(named);
  return public.crm_interaction_json(i, array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1));
end; $$;

/* Yes or no to someone who asked to see an email or a meeting, from the notice itself. Yes gives them this one in full, and
   tells them; no tells nobody. */
create or replace function public.crm_answer_access(p_notice uuid, p_allow boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n public.crm_notices; i public.crm_interactions; who uuid; what text; path text;
begin
  select x.* into n from public.crm_notices x where x.id = p_notice and x.user_id = auth.uid() for update;
  if not found or not public.crm_in(n.workspace_id) then perform public.crm_fail('CRM_NOT_FOUND', 'That notification isn’t here any more.'); end if;
  if n.action ->> 'kind' is distinct from 'email_access' then perform public.crm_fail('CRM_INVALID', 'There’s nothing to answer here.'); end if;
  if n.action ->> 'state' is distinct from 'open' then return to_jsonb(n); end if;
  who := public.crm_uuid(n.action ->> 'userId');
  if coalesce(p_allow, false) then
    select x.* into i from public.crm_interactions x where x.id = public.crm_uuid(n.action ->> 'interactionId') and x.workspace_id = n.workspace_id and x.user_id = auth.uid() for update;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That email isn’t here any more.'); end if;
    if i.protected then perform public.crm_fail('CRM_FORBIDDEN', 'This is with a protected address, so only its owner can open it.'); end if;
    if public.crm_role_of(who, n.workspace_id) is null then perform public.crm_fail('CRM_INVALID', 'They aren’t on the team any more.'); end if;
    if not (who = any (i.share_with)) then
      if cardinality(i.share_with) >= 50 then perform public.crm_fail('CRM_LIMIT', 'You can share one email with up to 50 people.'); end if;
      update public.crm_interactions x set share_with = x.share_with || who where x.id = i.id;
      what := case i.kind when 'email' then 'an email' when 'meeting' then 'a meeting' else 'something' end;
      path := case when i.kind = 'email' then '/crm/emails?open=' || i.id else coalesce((select public.crm_record_path(l.record_id, 'meetings') from public.crm_interaction_records l
                where l.interaction_id = i.id and not l.removed and public.crm_record_level_of(who, l.record_id) >= 1 order by l.by_hand desc, l.record_id limit 1), '/crm') end;
      perform public.crm_notify(n.workspace_id, who, 'shared', public.crm_person(auth.uid()) || ' shared ' || what || ' with you', '', path);
    end if;
  end if;
  update public.crm_notices x set action = x.action || jsonb_build_object('by', n.user_id, 'choice', case when coalesce(p_allow, false) then 'allow' else 'decline' end,
      'state', case when coalesce(p_allow, false) then 'allowed' else 'declined' end), read_at = coalesce(x.read_at, clock_timestamp())
   where x.id = n.id returning * into n;
  return to_jsonb(n);
end; $$;

/* A workspace's own kinds of activity: {id?, name, icon, color, attributes: [{id, title, type, options, required}], position, archived}. */
create or replace function public.crm_save_activity_kind(p_ws uuid, p_kind jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_kind); k public.crm_activity_kinds; fresh boolean; a jsonb; o jsonb; opts jsonb; attrs jsonb := '[]'; label text; key text;
begin
  perform public.crm_gate(p_ws);
  if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Only an admin can change the kinds of activity.'); end if;
  perform public.crm_lock(p_ws);
  select x.* into k from public.crm_activity_kinds x where x.id = public.crm_uuid(q ->> 'id');
  fresh := not found;
  if not fresh and k.workspace_id <> p_ws then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of activity isn’t here any more.'); end if;
  if fresh and (select count(*) from public.crm_activity_kinds x where x.workspace_id = p_ws) >= 30 then perform public.crm_fail('CRM_LIMIT', 'You can have up to 30 kinds of activity.'); end if;
  if fresh then
    k.id := coalesce(public.crm_uuid(q ->> 'id'), gen_random_uuid()); k.workspace_id := p_ws; k.icon := 'activity'; k.color := 'grey'; k.attributes := '[]'; k.archived := false;
    k.position := (select coalesce(max(x.position) + 1, 0) from public.crm_activity_kinds x where x.workspace_id = p_ws);
  end if;
  if fresh or q ? 'name' then
    k.name := left(btrim(regexp_replace(coalesce(q ->> 'name', ''), '[[:space:]]+', ' ', 'g')), 60);
    if k.name = '' then perform public.crm_fail('CRM_REQUIRED', 'Give the kind of activity a name.'); end if;
    if exists (select 1 from public.crm_activity_kinds x where x.workspace_id = p_ws and x.id <> k.id and lower(x.name) = lower(k.name)) then perform public.crm_fail('CRM_UNIQUE', 'There’s already a kind called ' || k.name || '.'); end if;
  end if;
  if q ? 'icon' then k.icon := left(coalesce(nullif(btrim(q ->> 'icon'), ''), 'activity'), 60); end if;
  if q ? 'color' then k.color := public.crm_color(q ->> 'color'); end if;
  if jsonb_typeof(q -> 'archived') = 'boolean' then k.archived := (q ->> 'archived')::boolean; end if;
  if jsonb_typeof(q -> 'position') = 'number' then k.position := least(greatest((q ->> 'position')::numeric, 0), 1000)::integer; end if;
  if jsonb_typeof(q -> 'attributes') = 'array' then
    if jsonb_array_length(q -> 'attributes') > 10 then perform public.crm_fail('CRM_LIMIT', 'A kind of activity can have up to ten fields.'); end if;
    for a in select x from jsonb_array_elements(q -> 'attributes') x loop
      label := left(btrim(coalesce(a ->> 'title', '')), 60); key := coalesce(substring(a ->> 'id' from '^[A-Za-z0-9_-]{1,64}$'), gen_random_uuid()::text);
      if label = '' then perform public.crm_fail('CRM_REQUIRED', 'Give every field a name.'); end if;
      if coalesce(a ->> 'type', '') not in ('text', 'number', 'date', 'checkbox', 'select', 'url') then perform public.crm_fail('CRM_INVALID', 'Choose what kind of field ' || label || ' is.'); end if;
      if exists (select 1 from jsonb_array_elements(attrs) y where y ->> 'id' = key) then perform public.crm_fail('CRM_INVALID', 'Two fields have the same ID.'); end if;
      opts := '[]';
      if a ->> 'type' = 'select' then
        for o in select x from jsonb_array_elements(case when jsonb_typeof(a -> 'options') = 'array' then a -> 'options' else '[]'::jsonb end) x where btrim(coalesce(x ->> 'title', '')) <> '' limit 50 loop
          opts := opts || jsonb_build_object('id', coalesce(substring(o ->> 'id' from '^[A-Za-z0-9_-]{1,64}$'), gen_random_uuid()::text), 'title', left(btrim(o ->> 'title'), 60));
        end loop;
        if opts = '[]'::jsonb then perform public.crm_fail('CRM_INVALID', 'Give ' || label || ' something to choose from.'); end if;
      end if;
      attrs := attrs || (jsonb_build_object('id', key, 'title', label, 'type', a ->> 'type') || case when a ->> 'type' = 'select' then jsonb_build_object('options', opts) else '{}'::jsonb end
                         || case when a -> 'required' = 'true'::jsonb then '{"required": true}'::jsonb else '{}'::jsonb end);
    end loop;
    k.attributes := attrs;
  end if;
  insert into public.crm_activity_kinds (id, workspace_id, name, icon, color, attributes, position, archived) values (k.id, p_ws, k.name, k.icon, k.color, k.attributes, k.position, k.archived)
    on conflict (id) do update set name = excluded.name, icon = excluded.icon, color = excluded.color, attributes = excluded.attributes, position = excluded.position, archived = excluded.archived returning * into k;
  return to_jsonb(k);
end; $$;
/* Put away once something was logged with it, else gone. */
create or replace function public.crm_delete_activity_kind(p_ws uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Only an admin can change the kinds of activity.'); end if;
  perform public.crm_lock(p_ws);
  if not exists (select 1 from public.crm_activity_kinds k where k.id = p_id and k.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of activity isn’t here any more.'); end if;
  if exists (select 1 from public.crm_interactions i where i.kind_id = p_id) then update public.crm_activity_kinds k set archived = true where k.id = p_id;
  else delete from public.crm_activity_kinds k where k.id = p_id; end if;
end; $$;

-- ============================================================ 9. tasks: Kanbo's own, in the workspace's "CRM tasks" project

/* 0058's private projects, when they're there: may the caller see (1) or change (3) work in this project? */
create or replace function public.crm_project_ok(p_ws uuid, p_project text, p_rank integer) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare ok boolean;
begin
  if public.crm_trusted() or to_regprocedure('public.pa_rank(uuid,text)') is null then return true; end if;
  execute 'select coalesce(public.pa_rank($1, $2), 0) >= $3' into ok using p_ws, p_project, p_rank;
  return ok;
end; $$;

/* The caller's own rank on one of the workspace's projects, 1 to 3 as above; 0 when it isn't there, is archived, or isn't theirs
   to know of. Theirs even while Kanbo is writing for them: publishing a workflow last month isn't being on its project today. */
create or replace function public.crm_project_rank(p_ws uuid, p_project uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare n integer := 3;
begin
  if not exists (select 1 from public.projects x where x.id = p_project and x.workspace_id = p_ws and x.archived_at is null) then return 0; end if;
  if to_regprocedure('public.pa_rank(uuid,text)') is not null then execute 'select coalesce(public.pa_rank($1, $2), 0)' into n using p_ws, p_project::text; end if;
  return n;
end; $$;
/* Kanbo's other projects that the caller can add a task to: where a workflow's tasks may go instead of the CRM's own. */
create or replace function public.crm_projects(p_ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'emoji', x.emoji) order by lower(x.name), x.id) from public.projects x
     where x.workspace_id = p_ws and x.archived_at is null and x.id is distinct from (select s.tasks_project_id from public.crm_settings s where s.workspace_id = p_ws)
       and public.crm_project_rank(p_ws, x.id) >= 3), '[]'::jsonb);
end; $$;

/* The project CRM tasks live in: an ordinary one, shared with the workspace, made when the first task is. If someone
   archived it, it comes back; if they deleted it, there's a new one. */
create or replace function public.crm_task_project(p_ws uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare p uuid; o uuid; cols text; vals text;
begin
  insert into public.crm_settings (workspace_id) values (p_ws) on conflict do nothing;
  select s.tasks_project_id into p from public.crm_settings s where s.workspace_id = p_ws for update;
  if p is not null and exists (select 1 from public.projects x where x.id = p and x.workspace_id = p_ws) then
    update public.projects x set archived_at = null where x.id = p and x.archived_at is not null;
    return p;
  end if;
  select w.owner_id into o from public.workspaces w where w.id = p_ws;       -- the workspace's owner has it, so it outlives whoever happened to be first
  p := gen_random_uuid();
  -- (where 0058 and 0053 have run: the whole team's, and nobody's asked for an update on it. On one made before 0053, section 17 sets that)
  select string_agg(', ' || x.col, ''), string_agg(', ' || quote_literal(x.val), '') into cols, vals
    from (values ('visibility', 'workspace'), ('update_rhythm', '{"cadence": "never", "weekday": 5}')) x(col, val)
   where exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'projects' and c.column_name = x.col);
  execute format('insert into public.projects (id, user_id, owner_id, name, emoji, color, workspace_id, description%s) values ($1, $2, $2, ''CRM tasks'', ''🤝'', ''oklch(0.74 0.14 230)'', $3, $4%s)', cols, vals)
    using p, coalesce(o, auth.uid()), p_ws, 'Tasks from the CRM. Each one is linked to the people, companies or deals it’s about.';
  update public.crm_settings s set tasks_project_id = p, past_project_ids = array_remove(s.past_project_ids || s.tasks_project_id, null) where s.workspace_id = p_ws;
  return p;
end; $$;

create or replace function public.crm_task_json(t public.tasks, p_objects uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', t.id, 'title', t.title, 'done', t.status = 'done', 'due_date', t.due_date, 'assignee_id', public.crm_uuid(t.assignee_id), 'created_by', t.user_id,
    'created_at', t.created_at, 'completed_at', t.completed_at, 'project_id', t.project_id, 'recurrence', coalesce(t.recurrence, 'none'),
    'record_ids', coalesce((select jsonb_agg(l.record_id order by r.created_at, r.id) from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = t.id and r.object_id = any (p_objects)), '[]'::jsonb));
$$;

/* What day it is where this person is (Kanbo's own notification settings know), else in London. */
create or replace function public.crm_today(p_user uuid) returns date
language plpgsql stable security definer set search_path = public as $$
begin
  return (now() at time zone coalesce((select nullif(p.notify_prefs ->> 'timezone', '') from public.profiles p where p.id = p_user), 'Europe/London'))::date;
exception when invalid_parameter_value then return (now() at time zone 'Europe/London')::date;        -- a place there isn't
end; $$;
/* The CRM's tasks: those in its project, which the whole team reads, and any linked to a record the caller can read.
   What each is about is told only as far as they can open it (crm_task_json). Open ones first, soonest due.
   With p_after (the last one's id; all noughts to begin) every one can be read, a page of 1,000 at a time, in order of id. */
create or replace function public.crm_tasks(p_ws uuid, p_record uuid default null, p_mine boolean default false, p_done boolean default false, p_assignee uuid default null, p_due text default null, p_after uuid default null, p_ids uuid[] default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare objs uuid[]; proj text; ours boolean; me text := auth.uid()::text; today date := public.crm_today(auth.uid());
begin
  perform public.crm_gate(p_ws);
  if p_due is not null and p_due not in ('overdue', 'today', 'week', 'none') then perform public.crm_fail('CRM_INVALID', 'Choose when they’re due: overdue, today, this week or no date.'); end if;
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  select s.tasks_project_id::text into proj from public.crm_settings s where s.workspace_id = p_ws;
  ours := public.crm_project_ok(p_ws, proj, 1);                -- somebody may have made it private
  return coalesce((select jsonb_agg(public.crm_task_json(x.t, objs) order by x.n) from (
    select t, row_number() over (order by case when p_after is not null then t.id end, t.status = 'done', case when t.status = 'done' then t.completed_at end desc nulls last, t.due_date nulls last, t.created_at, t.id) as n
      from public.tasks t
     where t.workspace_id = p_ws and (p_after is null or t.id > p_after) and t.archived_at is null and (coalesce(p_done, false) or t.status <> 'done') and (not coalesce(p_mine, false) or t.assignee_id = me)
       and (p_assignee is null or t.assignee_id = p_assignee::text) and (p_ids is null or t.id = any (p_ids))
       and case p_due when 'overdue' then t.due_date < today when 'today' then t.due_date = today when 'week' then t.due_date between today and today + 7 when 'none' then t.due_date is null else true end
       and case when p_record is not null then exists (select 1 from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = t.id and l.record_id = p_record and r.object_id = any (objs))
                else t.project_id = proj or exists (select 1 from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = t.id and r.object_id = any (objs)) end
       and case when t.project_id = proj then ours else public.crm_project_ok(p_ws, t.project_id, 1) end
     order by 2 limit case when p_after is null then 2000 else 1000 end) x), '[]'::jsonb);
end; $$;

/* The next date of a repeating task, after today. A monthly one keeps to its day (p_day), or the month's last. */
create or replace function public.crm_next_due(p_due date, p_recurrence text, p_day integer default null) returns date
language plpgsql stable set search_path = public as $$
declare base date := coalesce(p_due, current_date); d date := base; i integer := 0; first date := date_trunc('month', base)::date; day integer := coalesce(p_day, extract(day from base)::integer);
begin
  loop
    i := i + 1;
    d := case p_recurrence when 'daily' then base + i when 'weekly' then base + 7 * i when 'biweekly' then base + 14 * i
                           when 'monthly' then least((first + make_interval(months => i))::date + day - 1, (first + make_interval(months => i + 1))::date - 1) when 'weekdays' then base + i else base + i end;
    exit when i > 4000 or (d > current_date and (p_recurrence <> 'weekdays' or extract(isodow from d) < 6));
  end loop;
  return d;
end; $$;

/* {id?, title, done, dueDate, assigneeId, recordIds, recurrence}: only what's given changes. Ticking off a repeating task makes the next one, as Kanbo does.
   A new one can go in another of Kanbo's projects (projectId) that whoever it's written for can add tasks to; it's about the same records there. */
create or replace function public.crm_save_task(p_ws uuid, p_task jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q jsonb := public.crm_snake(p_task); t public.tasks; old public.tasks; fresh boolean; ids uuid[]; had uuid[]; hidden uuid[]; objs uuid[]; me uuid := auth.uid(); who uuid; nxt uuid; due date; x uuid; proj text; day date; moved integer;
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  fresh := nullif(q ->> 'id', '') is null;
  perform public.crm_lock(p_ws);
  select s.tasks_project_id::text into proj from public.crm_settings s where s.workspace_id = p_ws;
  if not fresh then
    select x1.* into old from public.tasks x1 where x1.id = public.crm_uuid(q ->> 'id') and x1.workspace_id = p_ws for update;
    -- (or their own: one their workflow put in another project, about no record)
    if not found or not (old.project_id is not distinct from proj or coalesce(old.user_id = me, false) or exists (select 1 from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = old.id and r.object_id = any (objs)))
       or not public.crm_project_ok(p_ws, old.project_id, 1) then perform public.crm_fail('CRM_NOT_FOUND', 'That task isn’t here any more.'); end if;
    if not public.crm_project_ok(p_ws, old.project_id, 3) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this task but not change it.'); end if;
    t := old;
  end if;
  if q ? 'title' or fresh then
    t.title := left(btrim(regexp_replace(coalesce(q ->> 'title', ''), '[[:space:]]+', ' ', 'g')), 500);
    if t.title = '' then perform public.crm_fail('CRM_REQUIRED', 'Write what there is to do.'); end if;
  end if;
  if q ? 'due_date' then
    if jsonb_typeof(q -> 'due_date') = 'null' or q ->> 'due_date' = '' then t.due_date := null;
    elsif public.crm_is_day(left(q ->> 'due_date', 10)) then t.due_date := left(q ->> 'due_date', 10)::date;
    else perform public.crm_fail('CRM_INVALID', 'Choose a due date, like 2026-04-03.'); end if;
  end if;
  if q ? 'assignee_id' or fresh then
    if q ? 'assignee_id' and (jsonb_typeof(q -> 'assignee_id') = 'null' or q ->> 'assignee_id' = '') then t.assignee_id := '';
    else
      who := case when q ? 'assignee_id' then public.crm_uuid(q ->> 'assignee_id') else me end;
      if q ? 'assignee_id' and (who is null or (public.crm_role_of(who, p_ws) is null and who::text is distinct from old.assignee_id)) then perform public.crm_fail('CRM_INVALID', 'Give the task to a teammate in this workspace.'); end if;
      t.assignee_id := coalesce(who::text, '');
    end if;
  end if;
  if q ? 'recurrence' then
    t.recurrence := coalesce(nullif(q ->> 'recurrence', ''), 'none');
    if t.recurrence not in ('none', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthly') then perform public.crm_fail('CRM_INVALID', 'Choose how often it repeats.'); end if;
  end if;
  if q ? 'record_ids' then
    ids := array(select distinct y from unnest(public.crm_ids(q -> 'record_ids')) y);
    if cardinality(ids) > 100 then perform public.crm_fail('CRM_LIMIT', 'Link a task to up to 100 records.'); end if;
    if cardinality(public.crm_allowed(p_ws, ids, 1)) < cardinality(ids) then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  end if;

  if fresh then
    x := public.crm_uuid(q ->> 'project_id');
    if nullif(q ->> 'project_id', '') is null or x = public.crm_uuid(proj) then t.project_id := public.crm_task_project(p_ws)::text;
    else
      case when public.crm_project_rank(p_ws, x) >= 3 then t.project_id := x::text;
           when public.crm_project_rank(p_ws, x) >= 1 then perform public.crm_fail('CRM_FORBIDDEN', case when public.crm_trusted() then 'Whoever published this workflow can’t add tasks to that project any more.' else 'You can see that project but not add tasks to it.' end);
           else perform public.crm_fail('CRM_NOT_FOUND', 'The project for this task isn’t there any more.'); end case;
    end if;
    insert into public.tasks (user_id, title, status, completed_at, project_id, assignee_id, due_date, workspace_id, recurrence)
    values (coalesce(me, (select w.owner_id from public.workspaces w where w.id = p_ws)), t.title, case when q -> 'done' = 'true'::jsonb then 'done' else 'todo' end, case when q -> 'done' = 'true'::jsonb then current_date end,
            t.project_id, t.assignee_id, t.due_date, p_ws, coalesce(t.recurrence, 'none'))
    returning * into t;
  else
    if q ? 'done' and (q -> 'done' = 'true'::jsonb) <> (old.status = 'done') then
      t.status := case when q -> 'done' = 'true'::jsonb then 'done' else 'todo' end;
      t.completed_at := case when t.status = 'done' then current_date end;
    end if;
    if (t.title, t.due_date, t.assignee_id, t.status, t.completed_at, t.recurrence) is distinct from (old.title, old.due_date, old.assignee_id, old.status, old.completed_at, old.recurrence) then
      update public.tasks y set title = t.title, due_date = t.due_date, assignee_id = t.assignee_id, status = t.status, completed_at = t.completed_at, recurrence = t.recurrence,
             plan_today = case when t.assignee_id is distinct from old.assignee_id then false else y.plan_today end, scheduled = case when t.assignee_id is distinct from old.assignee_id then null else y.scheduled end,
             my_section_id = case when t.assignee_id is distinct from old.assignee_id then null else y.my_section_id end
       where y.id = old.id returning * into t;
    end if;
  end if;
  had := array(select l.record_id from public.crm_task_links l where l.task_id = t.id);
  if q ? 'record_ids' then
    hidden := array(select y from unnest(had) y where not (y = any (public.crm_allowed(p_ws, had, 1))));       -- links the caller can't see stay
    delete from public.crm_task_links l where l.task_id = t.id and not (l.record_id = any (ids || hidden));
    insert into public.crm_task_links (task_id, record_id) select t.id, y from unnest(ids) y on conflict do nothing;
  end if;

  if not fresh and t.status = 'done' and old.status <> 'done' and coalesce(t.recurrence, 'none') <> 'none' then
    -- as Kanbo's recurrence.ts: a monthly task due on the 31st goes 31 Jan, 28 Feb, 31 Mar. original_due_date remembers the
    -- day while a short month has it on its last; a date somebody moved to mid-month is the new day
    day := case when t.original_due_date is not null and extract(day from t.due_date + 1) = 1 and extract(day from t.original_due_date) >= extract(day from t.due_date) then t.original_due_date else t.due_date end;
    due := public.crm_next_due(t.due_date, t.recurrence, extract(day from day)::integer);
    moved := due - coalesce(t.due_date, current_date);
    if not exists (select 1 from public.tasks y where y.id <> t.id and y.status <> 'done' and y.archived_at is null and y.parent_id is not distinct from t.parent_id and y.title = t.title
                      and y.project_id = t.project_id and y.recurrence = t.recurrence and y.due_date >= due) then
      insert into public.tasks (user_id, title, description, status, priority, project_id, section_id, assignee_id, workspace_id, due_date, start_date, original_due_date, due_time, tags, focus_min, energy, dur, followers, collaborators, custom, effort_hours, is_milestone, recurrence, parent_id)
      values (coalesce(me, t.user_id), t.title, t.description, 'todo', t.priority, t.project_id, t.section_id, t.assignee_id, p_ws, due, t.start_date + moved, case when t.recurrence = 'monthly' then day end, t.due_time, t.tags, t.focus_min, t.energy, t.dur,
              t.followers, t.collaborators, t.custom, t.effort_hours, t.is_milestone, t.recurrence, t.parent_id) returning id into nxt;
      insert into public.crm_task_links (task_id, record_id) select nxt, l.record_id from public.crm_task_links l where l.task_id = t.id;
      insert into public.subtasks (task_id, title, done, position) select nxt, c.title, false, c.position from public.subtasks c where c.task_id = t.id;
      -- its sub-tasks again, to do; one that repeats by itself makes its own next
      with recursive kid as (
        select c.id, gen_random_uuid() as new_id, nxt as new_parent, 1 as deep from public.tasks c where c.parent_id = t.id and c.archived_at is null and coalesce(c.recurrence, 'none') = 'none'
        union all
        select c.id, gen_random_uuid(), k.new_id, k.deep + 1 from kid k join public.tasks c on c.parent_id = k.id where c.archived_at is null and coalesce(c.recurrence, 'none') = 'none' and k.deep < 20
      ), made as (
        insert into public.tasks (id, parent_id, user_id, title, description, status, priority, project_id, section_id, assignee_id, workspace_id, due_date, start_date, due_time, tags, focus_min, energy, dur, followers, collaborators, custom, effort_hours, is_milestone, position)
        select k.new_id, k.new_parent, coalesce(me, c.user_id), c.title, c.description, 'todo', c.priority, c.project_id, c.section_id, c.assignee_id, c.workspace_id, c.due_date + moved, c.start_date + moved, c.due_time, c.tags, c.focus_min, c.energy, c.dur,
               c.followers, c.collaborators, c.custom, c.effort_hours, c.is_milestone, c.position
          from kid k join public.tasks c on c.id = k.id order by k.deep, c.position, c.id
      )
      insert into public.crm_task_links (task_id, record_id) select k.new_id, l.record_id from kid k join public.crm_task_links l on l.task_id = k.id;
    end if;
  end if;
  if t.assignee_id <> '' and t.assignee_id is distinct from old.assignee_id and t.status <> 'done' then
    perform public.crm_notify(p_ws, public.crm_uuid(t.assignee_id), 'assigned', case when me is null then 'You have a new task' else public.crm_person(me) || ' gave you a task' end, t.title, '/crm/tasks/' || t.id);
  end if;
  if fresh then
    foreach x in array coalesce(ids, '{}') loop
      perform public.crm_emit(p_ws, 'task_created', (select r.object_id from public.crm_records r where r.id = x), null, x, null, null, jsonb_build_object('title', t.title, 'due', t.due_date, 'taskId', t.id), public.crm_from());
    end loop;
    if cardinality(coalesce(ids, '{}')) = 0 then perform public.crm_emit(p_ws, 'task_created', null, null, null, null, null, jsonb_build_object('title', t.title, 'due', t.due_date, 'taskId', t.id), public.crm_from()); end if;
  end if;
  return public.crm_task_json(t, objs);
end; $$;

/* Kanbo makes a repeating task's next one itself when it's ticked off there: this keeps it about the same records. */
create or replace function public.crm_carry_links(p_ws uuid, p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a public.tasks; b public.tasks;
begin
  perform public.crm_gate(p_ws);
  select x.* into a from public.tasks x where x.id = p_from and x.workspace_id = p_ws;
  select x.* into b from public.tasks x where x.id = p_to and x.workspace_id = p_ws;
  if a.id is null or b.id is null or not public.crm_project_ok(p_ws, a.project_id, 1) or not public.crm_project_ok(p_ws, b.project_id, 1) then
    perform public.crm_fail('CRM_NOT_FOUND', 'That task isn’t here any more.');
  end if;
  if not public.crm_project_ok(p_ws, b.project_id, 3) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this task but not change it.'); end if;
  if a.id = b.id or coalesce(a.recurrence, 'none') = 'none' or a.recurrence is distinct from b.recurrence or a.project_id is distinct from b.project_id then
    perform public.crm_fail('CRM_INVALID', 'That isn’t the next one of this task.');
  end if;
  insert into public.crm_task_links (task_id, record_id) select b.id, l.record_id from public.crm_task_links l where l.task_id = a.id on conflict do nothing;
end; $$;

/* To Kanbo's bin, where it can be brought back. */
create or replace function public.crm_delete_task(p_ws uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t public.tasks; objs uuid[];
begin
  perform public.crm_gate(p_ws);
  objs := array(select o.id from public.crm_objects o where o.workspace_id = p_ws and public.crm_level(o.workspace_id, o.access) >= 1);
  select x.* into t from public.tasks x where x.id = p_id and x.workspace_id = p_ws;
  if not found or not public.crm_project_ok(p_ws, t.project_id, 1)
     or not (t.project_id = (select s.tasks_project_id::text from public.crm_settings s where s.workspace_id = p_ws)
             or exists (select 1 from public.crm_task_links l join public.crm_records r on r.id = l.record_id where l.task_id = p_id and r.object_id = any (objs))) then
    perform public.crm_fail('CRM_NOT_FOUND', 'That task isn’t here any more.');
  end if;
  if not public.crm_project_ok(p_ws, t.project_id, 3) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this task but not delete it.'); end if;
  delete from public.tasks x where x.id = p_id;
end; $$;

-- ---------- what the AI wrote about a record ----------
/* Can the caller still open everything this was made from? {objects, records, lists, notes, tasks, and the emails, meetings and
   calls under how much of them was used: metadata, subject, full}, each a list of ids. What has gone since is something nobody
   can open: an answer made from it may still tell of it. */
create or replace function public.crm_opens_all(p_ws uuid, p_record uuid, p_from jsonb) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[];
begin
  if jsonb_typeof(p_from) is distinct from 'object' or public.crm_record_level(p_record) < 1 then return false; end if;
  if exists (select 1 from unnest(public.crm_ids(p_from -> 'objects')) x where public.crm_object_level(x) < 1) then return false; end if;
  if exists (select 1 from unnest(public.crm_ids(p_from -> 'lists')) x where public.crm_list_level(x) < 1) then return false; end if;
  ids := array(select distinct x from unnest(public.crm_ids(p_from -> 'records')) x);
  if cardinality(public.crm_allowed(p_ws, ids, 1)) < cardinality(ids) then return false; end if;
  if exists (select 1 from unnest(public.crm_ids(p_from -> 'notes')) x where not exists (select 1 from public.crm_notes n where n.id = x and n.record_id = p_record)) then return false; end if;
  if exists (select 1 from unnest(public.crm_ids(p_from -> 'tasks')) x where not exists (select 1 from public.tasks t where t.id = x and t.workspace_id = p_ws and t.archived_at is null and public.crm_project_ok(p_ws, t.project_id, 1))) then return false; end if;
  return not exists (
    select 1 from (values ('metadata', 1), ('subject', 2), ('full', 3)) v(part, need) cross join lateral unnest(public.crm_ids(p_from -> v.part)) x(id)
      left join public.crm_interaction_records l on l.interaction_id = x.id and l.record_id = p_record and not l.removed left join public.crm_interactions i on i.id = l.interaction_id
     where i.id is null or case public.crm_seen(auth.uid(), i.user_id, i.mailbox_id, i.share, i.protected, i.share_with) when 'full' then 3 when 'subject' then 2 else 1 end < v.need);
end; $$;
/* The summary at the top of a record, {text, at}. Null: there's none, or it was made from something the caller can't open now. */
create or replace function public.crm_summary(p_record uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('text', s.text, 'at', s.at) from public.crm_summaries s join public.crm_records r on r.id = s.record_id
   where s.record_id = p_record and s.text <> '' and public.crm_opens_all(r.workspace_id, r.id, s.made_from);
$$;
/* For the edge function: keep what the AI wrote from what it read at p_at. Not when some of that has gone meanwhile, or
   somebody was forgotten since: it could be about them. (The ten seconds are for two clocks, and for a forgetting that was
   still being saved: longer, and the company's page would have no summary right after.) */
create or replace function public.crm_save_summary(p_record uuid, p_text text, p_from jsonb, p_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare ws uuid := (select r.workspace_id from public.crm_records r where r.id = p_record); prev jsonb;
begin
  if ws is null then return; end if;
  perform public.crm_lock(ws);
  prev := public.crm_ctx_open(null, 0, 'system');
  delete from public.crm_summaries s where s.record_id = p_record;
  insert into public.crm_summaries (record_id, text, made_from, at) select p_record, left(p_text, 20000), p_from, p_at
   where public.crm_opens_all(ws, p_record, p_from)
     and not exists (select 1 from public.crm_changes h where h.workspace_id = ws and h.attribute_id is null and h.at > p_at - interval '10 seconds' and h.kind = 'deleted' and h.source = 'system');
  perform public.crm_ctx_close(prev);
end; $$;

-- ============================================================ 10. publishing

/* The outbox's id for one person's one email of a sequence: stableId("sequence-step", …) in serverDb.ts, to the letter. */
create or replace function public.crm_step_key(p_enrollment uuid, p_step text) returns uuid language sql immutable set search_path = public as $$
  select encode(set_byte(set_byte(q.h, 6, (get_byte(q.h, 6) & 15) | 80), 8, (get_byte(q.h, 8) & 63) | 128), 'hex')::uuid
    from (select substring(sha256(convert_to('sequence-step', 'UTF8') || '\x00'::bytea || convert_to(p_enrollment::text, 'UTF8') || '\x00'::bytea || convert_to(p_step, 'UTF8')) from 1 for 16) as h) q;
$$;

/* The draft goes live, for whoever is part-way too: each carries on with the first email that was still coming to them,
   wherever it is now. If none of those is left, whatever has taken their place; if nothing has, they've finished. Nobody misses
   one that was coming, and nobody gets one twice: the server steps over an email that's in the outbox as sent already.
   "version" is what the person sending has agreed to: only the publisher's own people move to the new one. Anybody else's
   wait until they say so (serverSequences.ts), as nobody changes what goes out in a colleague's name. */
create or replace function public.crm_publish_sequence(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.crm_sequences; st jsonb; n integer := 0; f text; t text; was text[]; now_ text[]; v integer;
begin
  select x.* into s from public.crm_sequences x where x.id = p_id for update;
  if not found or public.crm_level(s.workspace_id, s.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That sequence isn’t here any more.'); end if;
  if public.crm_level(s.workspace_id, s.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this sequence but not publish it.'); end if;
  if jsonb_array_length(s.steps) = 0 then perform public.crm_fail('CRM_INVALID', 'Add a first email.'); end if;
  if jsonb_array_length(s.steps) > 50 then perform public.crm_fail('CRM_LIMIT', 'A sequence can have up to 50 emails.'); end if;
  for st in select x from jsonb_array_elements(s.steps) x loop
    n := n + 1;
    if btrim(coalesce(st ->> 'body', '')) = '' then perform public.crm_fail('CRM_INVALID', 'Email ' || n || ' has no text.'); end if;
    if length(st ->> 'body') > 200000 then perform public.crm_fail('CRM_INVALID', 'Email ' || n || ' is too long to send. Keep it under 200,000 characters.'); end if;
    if btrim(coalesce(st ->> 'subject', '')) = '' and (n = 1 or st -> 'reply' is distinct from 'true'::jsonb) then perform public.crm_fail('CRM_INVALID', 'Email ' || n || ' needs a subject.'); end if;
    if btrim(coalesce(st ->> 'id', '')) = '' or coalesce(st ->> 'delayDays', '') !~ '^[0-9]{1,3}$' then perform public.crm_fail('CRM_INVALID', 'Choose how long to wait before email ' || n || '.'); end if;
    -- (each email is known by its id: of two with the same one, nobody would get the second)
    if (select count(*) from jsonb_array_elements(s.steps) y where y ->> 'id' = st ->> 'id') > 1 then perform public.crm_fail('CRM_INVALID', 'Email ' || n || ' is there twice. Delete one of them and add it again.'); end if;
  end loop;
  f := s.settings ->> 'from'; t := s.settings ->> 'to';
  if coalesce(f, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(t, '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' or t <= f then perform public.crm_fail('CRM_INVALID', 'Choose when emails can go, like 09:00 to 17:00.'); end if;
  if not exists (select 1 from pg_timezone_names z where z.name = s.settings ->> 'timezone') then perform public.crm_fail('CRM_INVALID', 'Choose a time zone.'); end if;
  v := coalesce((s.published ->> 'version')::integer, 0) + 1;
  was := array(select e.x ->> 'id' from jsonb_array_elements(coalesce(s.published -> 'steps', '[]'::jsonb)) with ordinality e(x, i) order by e.i);
  now_ := array(select e.x ->> 'id' from jsonb_array_elements(s.steps) with ordinality e(x, i) order by e.i);
  if s.published is not null then       -- (step counts from 0, arrays from 1; "failed" is here because it can be carried on)
    -- as they are now, and as they stay until this is done: one of them may be going out this second
    perform 1 from public.crm_enrollments e where e.sequence_id = p_id and e.status in ('active', 'paused', 'failed') order by e.id for update;
    perform 1 from public.crm_outbox b join public.crm_enrollments e on e.id = b.enrollment_id where e.sequence_id = p_id and b.status in ('queued', 'sending') order by b.id for update of b;
    with here as materialized (        -- where everyone is, and which emails have gone to them
      select e.id, e.step, array(select b.id from public.crm_outbox b where b.enrollment_id = e.id and b.status in ('sending', 'sent')) as went
        from public.crm_enrollments e where e.sequence_id = p_id and e.status in ('active', 'paused', 'failed')),
    place as materialized (
      select h.id, h.step as old_step, public.crm_step_key(h.id, was[h.step + 1]) = any (h.went) as going,
             -- the first of the old ones still to come (the one they're at is the server's to move on from, sent or not)
             (select min(array_position(now_, w.id)) from unnest(was) with ordinality w(id, i) where w.i > h.step
                 and (w.i = h.step + 1 or cardinality(h.went) = 0 or not (public.crm_step_key(h.id, w.id) = any (h.went)))) as nxt,
             -- after the last they've had, wherever that is now
             coalesce((select max(array_position(now_, w.id)) from unnest(was) with ordinality w(id, i) where w.i <= h.step or (cardinality(h.went) > 0 and public.crm_step_key(h.id, w.id) = any (h.went))), 0) as after
        from here h),
    n as materialized (select q.*, was[q.old_step + 1] is distinct from now_[q.step + 1] as other
                         from (select p.id, p.old_step, p.going, coalesce(p.nxt - 1, greatest(p.after, least(p.old_step, cardinality(now_)))) as step from place p) q),
    gone as (delete from public.crm_outbox b using n where b.enrollment_id = n.id and b.status = 'queued' and n.other)
    -- (what was waiting to go is replaced now; after one that has just gone, the next keeps its distance)
    update public.crm_enrollments e set version = case when e.user_id = auth.uid() then v else e.version end, step = n.step,
           next_at = case when e.next_at is null and e.status = 'active' and n.other
                          then clock_timestamp() + case when n.going then make_interval(days => coalesce((s.steps -> n.step ->> 'delayDays')::integer, 0)) else interval '0' end else e.next_at end
      from n where e.id = n.id;
  end if;
  update public.crm_sequences x set published = jsonb_build_object('steps', s.steps, 'settings', s.settings, 'version', v), enabled = true, updated_at = clock_timestamp()
   where x.id = p_id returning * into s;
  return to_jsonb(s);
end; $$;

/* A workflow acts as Kanbo, not as a person, so whoever publishes one needs to be able to edit everything it names:
   nobody can reach through it to records they can't. Only a mailbox's owner publishes a workflow that sends from it, even
   one that already did: anyone in the team can edit a draft, so what it now says may be somebody else's words. */
create or replace function public.crm_publish_workflow(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.crm_workflows; g jsonb; x uuid; b record; n integer; ty text;
begin
  select y.* into w from public.crm_workflows y where y.id = p_id for update;
  if not found or public.crm_level(w.workspace_id, w.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That workflow isn’t here any more.'); end if;
  if public.crm_level(w.workspace_id, w.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this workflow but not publish it.'); end if;
  g := w.draft; ty := (g -> 'trigger') ->> 'type';
  if ty is null or ty not in ('record_created', 'record_updated', 'value_changed', 'record_action', 'entry_added', 'entry_updated', 'entry_action', 'note_created', 'task_created', 'call_logged', 'activity_logged', 'webhook', 'manual', 'schedule') then
    perform public.crm_fail('CRM_INVALID', 'Choose what starts this workflow.');
  end if;
  if jsonb_typeof(g -> 'blocks') is distinct from 'object' or g ->> 'first' is null or not (g -> 'blocks') ? (g ->> 'first') then perform public.crm_fail('CRM_INVALID', 'Add a first step.'); end if;
  select count(*) into n from jsonb_object_keys(g -> 'blocks');
  if n > 200 then perform public.crm_fail('CRM_LIMIT', 'A workflow can have up to 200 steps.'); end if;
  for b in select e.key, e.value from jsonb_each(g -> 'blocks') e loop
    if coalesce(b.value ->> 'type', '') !~ '^[a-z_]{2,40}$' then perform public.crm_fail('CRM_INVALID', 'One of the steps isn’t set up.'); end if;
    if exists (select 1 from jsonb_each_text(case when jsonb_typeof(b.value -> 'next') = 'object' then b.value -> 'next' else '{}'::jsonb end) t where t.value is not null and not (g -> 'blocks') ? t.value) then
      perform public.crm_fail('CRM_INVALID', 'A step it leads to is missing. Delete the link or add the step again.');
    end if;
  end loop;
  -- what it may reach is checked below by the ids written in it, so each has to be written as one: not worked out while it
  -- runs ({{…}}), nor spelled another way. (An upsert may match on "$record_id"; an empty one isn't set yet.)
  for b in select x.what, x.k, x.c -> x.k as v from (select null::text as what, (g -> 'trigger') -> 'config' as c union all select coalesce(nullif(btrim(e.value ->> 'title'), ''), upper(left(e.value ->> 'type', 1)) || replace(substr(e.value ->> 'type', 2), '_', ' ')), e.value -> 'config' from jsonb_each(g -> 'blocks') e) y
             cross join lateral (select y.what, k, case when jsonb_typeof(y.c) = 'object' then y.c else '{}'::jsonb end as c from unnest(array['objectId', 'listId', 'attributeId', 'matchId', 'mailboxId', 'sequenceId', 'projectId']) k) x loop
    if b.v is null or jsonb_typeof(b.v) = 'null' or b.v = '""'::jsonb or (b.k = 'matchId' and b.v = '"$record_id"'::jsonb) then continue; end if;
    if jsonb_typeof(b.v) <> 'string' or public.crm_uuid(b.v #>> '{}') is null then
      perform public.crm_fail('CRM_INVALID', case b.k when 'objectId' then 'The object' when 'listId' then 'The list' when 'mailboxId' then 'The mailbox' when 'sequenceId' then 'The sequence' when 'projectId' then 'The project' else 'The attribute' end
        || case when b.what is null then ' that starts this workflow' else ' in ' || public.crm_quote(b.what) end || ' has to be chosen, not worked out from another step.');
    end if;
    -- (a task goes only where whoever publishes this could add it by hand; asked again each time it runs)
    if b.k = 'projectId' then case public.crm_project_rank(w.workspace_id, public.crm_uuid(b.v #>> '{}'))
      when 3 then null;
      when 0 then perform public.crm_fail('CRM_INVALID', 'The project in ' || public.crm_quote(coalesce(b.what, 'the trigger')) || ' isn’t there any more, or isn’t shared with you. Choose another.');
      else perform public.crm_fail('CRM_FORBIDDEN', 'You can see the project in ' || public.crm_quote(coalesce(b.what, 'the trigger')) || ' but not add tasks to it. Choose another, or ask someone who can to publish this.'); end case;
    end if;
  end loop;
  for x in select distinct lower(m[1])::uuid from regexp_matches(g::text, '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})', 'g') m loop
    if exists (select 1 from public.crm_objects o where o.id = x and (o.workspace_id <> w.workspace_id or public.crm_object_level(o.id) < 2))
       or exists (select 1 from public.crm_lists l where l.id = x and (l.workspace_id <> w.workspace_id or public.crm_list_level(l.id) < 2))
       or exists (select 1 from public.crm_attributes a where a.id = x and (a.workspace_id <> w.workspace_id or (case when a.object_id is not null then public.crm_object_level(a.object_id) else public.crm_list_level(a.list_id) end) < 2))
       or exists (select 1 from public.crm_records r where r.id = x and (r.workspace_id <> w.workspace_id or public.crm_record_level(r.id) < 2))
       or exists (select 1 from public.crm_sequences s where s.id = x and (s.workspace_id <> w.workspace_id or public.crm_level(s.workspace_id, s.access) < 2))
       or exists (select 1 from public.crm_mailboxes m where m.id = x and (m.workspace_id <> w.workspace_id or (m.user_id is distinct from auth.uid() and not public.crm_trusted()))) then
      perform public.crm_fail('CRM_FORBIDDEN', 'This workflow uses something you can’t edit (an object, a list, a sequence or someone else’s mailbox). Ask a person who can to publish it.');
    end if;
  end loop;
  update public.crm_workflows y set published = g, version = y.version + 1, enabled = true, published_by = auth.uid(), updated_at = clock_timestamp() where y.id = p_id returning * into w;
  insert into public.crm_workflow_versions (workflow_id, version, workspace_id, graph, published_by, published_at) values (p_id, w.version, w.workspace_id, w.published, auth.uid(), w.updated_at)
  on conflict (workflow_id, version) do update set graph = excluded.graph, published_by = excluded.published_by, published_at = excluded.published_at;
  delete from public.crm_workflow_versions v where v.workflow_id = p_id and v.version <= w.version - 100;         -- the last hundred
  return to_jsonb(w);
end; $$;

/* An earlier version, back in the draft. Nothing that's live changes until it's published, with publishing's own checks. */
create or replace function public.crm_restore_version(p_id uuid, p_version integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.crm_workflows; g jsonb;
begin
  select y.* into w from public.crm_workflows y where y.id = p_id for update;
  if not found or public.crm_level(w.workspace_id, w.access) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That workflow isn’t here any more.'); end if;
  if public.crm_level(w.workspace_id, w.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this workflow but not change it.'); end if;
  select v.graph into g from public.crm_workflow_versions v where v.workflow_id = p_id and v.version = p_version;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That version isn’t kept any more.'); end if;
  update public.crm_workflows y set draft = g, updated_at = clock_timestamp() where y.id = p_id returning * into w;
  return to_jsonb(w);
end; $$;

-- ============================================================ 11. what a new workspace starts with

-- crm_seed:begin (written by scripts/crm-seed-sql.mjs from supabase/functions/_shared/crm/seed.ts: change that, then run the script)
create or replace function public.crm_seed() returns jsonb language sql immutable set search_path = public as $seed$ select $json$[
{"slug":"companies","singular":"Company","plural":"Companies","icon":"briefcase","color":"blue","enabled":true, "attributes": [
  {"slug":"name","title":"Name","type":"text","config":{"enrich":"name"}},
  {"slug":"domains","title":"Domains","type":"domain","multi":true,"unique":true,"description":"The company's website addresses. Kanbo uses them to match people and emails to the company."},
  {"slug":"description","title":"Description","type":"text","config":{"enrich":"description"}},
  {"slug":"team","title":"Team","type":"record","multi":true,"config":{"objects":["people"],"inverse":"people.company"},"description":"The people who work there."},
  {"slug":"categories","title":"Categories","type":"select","multi":true,"config":{"options":[{"id":"software","title":"Software","color":"violet"},{"id":"health-fitness","title":"Health & fitness","color":"green"},{"id":"retail","title":"Retail","color":"orange"},{"id":"finance","title":"Finance","color":"blue"},{"id":"media","title":"Media","color":"pink"},{"id":"property","title":"Property","color":"teal"},{"id":"hospitality","title":"Hospitality","color":"yellow"},{"id":"professional-services","title":"Professional services","color":"grey"}],"enrich":"categories"}},
  {"slug":"primary_location","title":"Primary location","type":"location","config":{"enrich":"primary_location"}},
  {"slug":"linkedin","title":"LinkedIn","type":"url","config":{"enrich":"linkedin"}},
  {"slug":"twitter","title":"X (Twitter)","type":"url","config":{"enrich":"twitter"}},
  {"slug":"facebook","title":"Facebook","type":"url","config":{"enrich":"facebook"}},
  {"slug":"instagram","title":"Instagram","type":"url","config":{"enrich":"instagram"}},
  {"slug":"employee_range","title":"Employee range","type":"select","config":{"options":[{"id":"1-10","title":"1-10","color":"grey"},{"id":"11-50","title":"11-50","color":"blue"},{"id":"51-250","title":"51-250","color":"teal"},{"id":"251-1k","title":"251-1K","color":"green"},{"id":"1k-5k","title":"1K-5K","color":"yellow"},{"id":"5k-10k","title":"5K-10K","color":"orange"},{"id":"10k-50k","title":"10K-50K","color":"red"},{"id":"50k-100k","title":"50K-100K","color":"pink"},{"id":"100k-plus","title":"100K+","color":"violet"}],"enrich":"employee_range"}},
  {"slug":"estimated_arr","title":"Estimated revenue","type":"select","config":{"options":[{"id":"under-1m","title":"Under £1M","color":"grey"},{"id":"1m-10m","title":"£1M-£10M","color":"blue"},{"id":"10m-50m","title":"£10M-£50M","color":"teal"},{"id":"50m-100m","title":"£50M-£100M","color":"green"},{"id":"100m-250m","title":"£100M-£250M","color":"yellow"},{"id":"250m-500m","title":"£250M-£500M","color":"orange"},{"id":"500m-1b","title":"£500M-£1B","color":"red"},{"id":"1b-10b","title":"£1B-£10B","color":"pink"},{"id":"10b-plus","title":"£10B+","color":"violet"}]}},
  {"slug":"funding_raised","title":"Funding raised","type":"currency","config":{"currency":"GBP","display":"symbol"}},
  {"slug":"foundation_date","title":"Foundation date","type":"date","config":{"enrich":"foundation_date"}},
  {"slug":"owner","title":"Owner","type":"user"},
  {"slug":"associated_deals","title":"Associated deals","type":"record","multi":true,"config":{"objects":["deals"],"inverse":"deals.associated_company"}},
  {"slug":"first_interaction","title":"First interaction","type":"interaction","config":{"comms":"first"}},
  {"slug":"last_interaction","title":"Last interaction","type":"interaction","config":{"comms":"last"}},
  {"slug":"next_interaction","title":"Next interaction","type":"interaction","config":{"comms":"next"}},
  {"slug":"first_email","title":"First email","type":"interaction","config":{"comms":"firstEmail"}},
  {"slug":"last_email","title":"Last email","type":"interaction","config":{"comms":"lastEmail"}},
  {"slug":"first_meeting","title":"First meeting","type":"interaction","config":{"comms":"firstMeeting"}},
  {"slug":"last_meeting","title":"Last meeting","type":"interaction","config":{"comms":"lastMeeting"}},
  {"slug":"next_meeting","title":"Next meeting","type":"interaction","config":{"comms":"nextMeeting"}},
  {"slug":"connection_strength","title":"Connection strength","type":"strength","config":{"comms":"strength"}},
  {"slug":"strongest_connection","title":"Strongest connection","type":"strength","config":{"comms":"strongest"}}],
 "views": [
  {"name":"All companies","kind":"table","columns":["$name","domains","categories","team","owner","connection_strength","last_interaction","employee_range","primary_location"],"sort":["$created_at","desc"]}]},
{"slug":"people","singular":"Person","plural":"People","icon":"user","color":"teal","enabled":true, "attributes": [
  {"slug":"name","title":"Name","type":"name"},
  {"slug":"email_addresses","title":"Email addresses","type":"email","multi":true,"unique":true},
  {"slug":"company","title":"Company","type":"record","config":{"objects":["companies"],"inverse":"companies.team"}},
  {"slug":"job_title","title":"Job title","type":"text","config":{"enrich":"job_title"}},
  {"slug":"phone_numbers","title":"Phone numbers","type":"phone","multi":true},
  {"slug":"description","title":"Description","type":"text","config":{"enrich":"description"}},
  {"slug":"primary_location","title":"Primary location","type":"location","config":{"enrich":"primary_location"}},
  {"slug":"linkedin","title":"LinkedIn","type":"url","config":{"enrich":"linkedin"}},
  {"slug":"twitter","title":"X (Twitter)","type":"url","config":{"enrich":"twitter"}},
  {"slug":"facebook","title":"Facebook","type":"url","config":{"enrich":"facebook"}},
  {"slug":"instagram","title":"Instagram","type":"url","config":{"enrich":"instagram"}},
  {"slug":"owner","title":"Owner","type":"user"},
  {"slug":"associated_deals","title":"Associated deals","type":"record","multi":true,"config":{"objects":["deals"],"inverse":"deals.associated_people"}},
  {"slug":"first_interaction","title":"First interaction","type":"interaction","config":{"comms":"first"}},
  {"slug":"last_interaction","title":"Last interaction","type":"interaction","config":{"comms":"last"}},
  {"slug":"next_interaction","title":"Next interaction","type":"interaction","config":{"comms":"next"}},
  {"slug":"first_email","title":"First email","type":"interaction","config":{"comms":"firstEmail"}},
  {"slug":"last_email","title":"Last email","type":"interaction","config":{"comms":"lastEmail"}},
  {"slug":"first_meeting","title":"First meeting","type":"interaction","config":{"comms":"firstMeeting"}},
  {"slug":"last_meeting","title":"Last meeting","type":"interaction","config":{"comms":"lastMeeting"}},
  {"slug":"next_meeting","title":"Next meeting","type":"interaction","config":{"comms":"nextMeeting"}},
  {"slug":"connection_strength","title":"Connection strength","type":"strength","config":{"comms":"strength"}},
  {"slug":"strongest_connection","title":"Strongest connection","type":"strength","config":{"comms":"strongest"}}],
 "views": [
  {"name":"All people","kind":"table","columns":["$name","email_addresses","company","job_title","connection_strength","last_interaction","phone_numbers","owner"],"sort":["$created_at","desc"]}]},
{"slug":"deals","singular":"Deal","plural":"Deals","icon":"target","color":"violet","enabled":true, "attributes": [
  {"slug":"name","title":"Name","type":"text","required":true},
  {"slug":"stage","title":"Stage","type":"status","required":true,"default":"lead","config":{"options":[{"id":"lead","title":"Lead","color":"grey","targetDays":14,"outcome":"open"},{"id":"in-progress","title":"In progress","color":"blue","targetDays":30,"outcome":"open"},{"id":"won","title":"Won","color":"green","celebrate":true,"outcome":"won"},{"id":"lost","title":"Lost","color":"red","outcome":"lost"}]}},
  {"slug":"owner","title":"Owner","type":"user","required":true,"default":{"token":"me"}},
  {"slug":"value","title":"Value","type":"currency","config":{"currency":"GBP","display":"symbol"}},
  {"slug":"associated_company","title":"Associated company","type":"record","config":{"objects":["companies"],"inverse":"companies.associated_deals"}},
  {"slug":"associated_people","title":"Associated people","type":"record","multi":true,"config":{"objects":["people"],"inverse":"people.associated_deals"}},
  {"slug":"close_date","title":"Expected close","type":"date"}],
 "views": [
  {"name":"Pipeline","kind":"board","groupBy":"stage","columns":["$name","value","associated_company","owner","close_date"],"timeInStage":true},
  {"name":"All deals","kind":"table","columns":["$name","stage","value","associated_company","associated_people","owner","close_date"],"sort":["$created_at","desc"]}]},
{"slug":"users","singular":"User","plural":"Users","icon":"users","color":"orange","enabled":false, "attributes": [
  {"slug":"name","title":"Name","type":"text"},
  {"slug":"user_id","title":"User ID","type":"text","required":true,"unique":true,"description":"The person's ID in your own product."},
  {"slug":"primary_email","title":"Primary email","type":"email","unique":true},
  {"slug":"person","title":"Person","type":"record","config":{"objects":["people"]}},
  {"slug":"workspaces","title":"Workspaces","type":"record","multi":true,"config":{"objects":["workspaces"],"inverse":"workspaces.users"}}],
 "views": [
  {"name":"All users","kind":"table","columns":["$name","user_id","primary_email","person","workspaces"]}]},
{"slug":"workspaces","singular":"Workspace","plural":"Workspaces","icon":"grid","color":"pink","enabled":false, "attributes": [
  {"slug":"name","title":"Name","type":"text"},
  {"slug":"workspace_id","title":"Workspace ID","type":"text","required":true,"unique":true,"description":"The account's ID in your own product."},
  {"slug":"company","title":"Company","type":"record","config":{"objects":["companies"]}},
  {"slug":"users","title":"Users","type":"record","multi":true,"config":{"objects":["users"],"inverse":"users.workspaces"}},
  {"slug":"plan","title":"Plan","type":"select","config":{"options":[{"id":"free","title":"Free","color":"grey"},{"id":"trial","title":"Trial","color":"yellow"},{"id":"paid","title":"Paid","color":"green"}]}}],
 "views": [
  {"name":"All workspaces","kind":"table","columns":["$name","workspace_id","company","plan","users"]}]}
]$json$::jsonb; $seed$;
-- crm_seed:end

/* The first person to open the CRM sets it up; everyone after them (even at the same moment) finds it there. */
create or replace function public.crm_start(p_ws uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare o jsonb; a jsonb; v jsonb; i integer; j integer; ids jsonb := '{}'; attrs jsonb := '{}'; key text; oid uuid; aid uuid; c jsonb; cols text[]; cfg jsonb;
begin
  perform public.crm_gate(p_ws);
  if exists (select 1 from public.crm_objects x where x.workspace_id = p_ws and x.kind = 'standard') then return false; end if;
  perform public.crm_lock(p_ws);
  if exists (select 1 from public.crm_objects x where x.workspace_id = p_ws and x.kind = 'standard') then return false; end if;   -- someone got here while we waited
  insert into public.crm_settings (workspace_id) values (p_ws) on conflict do nothing;
  for o, i in select e.x, e.n::integer from jsonb_array_elements(public.crm_seed()) with ordinality e(x, n) loop
    insert into public.crm_objects (workspace_id, slug, singular, plural, icon, color, kind, enabled, position)
    values (p_ws, o ->> 'slug', o ->> 'singular', o ->> 'plural', o ->> 'icon', o ->> 'color', 'standard', (o ->> 'enabled')::boolean, i - 1) returning id into oid;
    ids := ids || jsonb_build_object(o ->> 'slug', oid);
    for a, j in select e.x, e.n::integer from jsonb_array_elements(o -> 'attributes') with ordinality e(x, n) loop
      insert into public.crm_attributes (workspace_id, object_id, slug, title, description, type, config, multi, required, "unique", system, default_value, position)
      values (p_ws, oid, a ->> 'slug', a ->> 'title', coalesce(a ->> 'description', ''), a ->> 'type', coalesce(a -> 'config', '{}'::jsonb), coalesce((a ->> 'multi')::boolean, false),
              coalesce((a ->> 'required')::boolean, false), coalesce((a ->> 'unique')::boolean, false), true, a -> 'default', j - 1) returning id into aid;
      attrs := attrs || jsonb_build_object((o ->> 'slug') || '.' || (a ->> 'slug'), aid);
    end loop;
  end loop;
  -- slugs in the seed's links become ids
  update public.crm_attributes x set config = x.config
      || jsonb_build_object('objects', (select jsonb_agg(ids -> s) from jsonb_array_elements_text(x.config -> 'objects') s), 'inverse', attrs -> (x.config ->> 'inverse'))
   where x.workspace_id = p_ws and x.type = 'record';
  for o in select e from jsonb_array_elements(public.crm_seed()) e loop
    for v, i in select e.x, e.n::integer from jsonb_array_elements(o -> 'views') with ordinality e(x, n) loop
      cols := array(select case when k like '$%' then k else attrs ->> ((o ->> 'slug') || '.' || k) end from jsonb_array_elements_text(v -> 'columns') with ordinality z(k, n) order by z.n);
      key := v ->> 'groupBy';
      cfg := public.crm_view_config(cols);
      if key is not null then cfg := cfg || jsonb_build_object('groupBy', jsonb_build_object('attr', case when key like '$%' then key else attrs ->> ((o ->> 'slug') || '.' || key) end)); end if;
      if jsonb_typeof(v -> 'sort') = 'array' then
        key := v -> 'sort' ->> 0;
        cfg := cfg || jsonb_build_object('sorts', jsonb_build_array(jsonb_build_object('col', jsonb_build_object('attr', case when key like '$%' then key else attrs ->> ((o ->> 'slug') || '.' || key) end), 'dir', v -> 'sort' ->> 1)));
      end if;
      if v -> 'timeInStage' = 'true'::jsonb then cfg := cfg || '{"timeInStage": true}'::jsonb; end if;
      insert into public.crm_views (workspace_id, object_id, name, kind, config, position) values (p_ws, (ids ->> (o ->> 'slug'))::uuid, v ->> 'name', v ->> 'kind', cfg, i - 1);
    end loop;
  end loop;
  return true;
end; $$;

-- ============================================================ 12. the tables people write directly
-- Views, rules, notes, comments, files, calls, templates, sequences, workflows, dashboards, reports, favourites and
-- settings. The policies (13) say who; crm_a_pin keeps what isn't theirs to set; crm_b_check looks at what they point to.

create or replace function public.crm_trg_pin() returns trigger language plpgsql set search_path = public as $$
declare n jsonb := to_jsonb(new); o jsonb; p jsonb := '{}'; k text; by_hand boolean := current_user in ('authenticated', 'anon');
begin
  -- (when it was last changed: an import says when that was, and a note that has only moved in a merge, or lost its link to
  -- something deleted, is as old as it was)
  if n ? 'updated_at' and (by_hand or tg_op = 'UPDATE' and not (tg_table_name = 'crm_notes' and n - '{record_id,linked_ids}'::text[] = to_jsonb(old) - '{record_id,linked_ids}'::text[])) then
    p := jsonb_build_object('updated_at', clock_timestamp());
  end if;
  if by_hand then
    if tg_op = 'INSERT' then
      foreach k in array array['created_by', 'user_id'] loop if n ? k then p := p || jsonb_build_object(k, auth.uid()); end if; end loop;
      foreach k in array array['published', 'published_by', 'tasks_project_id', 'edited_at', 'resolved_at'] loop if n ? k then p := p || jsonb_build_object(k, null); end if; end loop;
      if n ? 'version' then p := p || '{"version": 0}'::jsonb; end if;
      if n ? 'past_project_ids' then p := p || '{"past_project_ids": []}'::jsonb; end if;
      if n ? 'created_at' then p := p || jsonb_build_object('created_at', clock_timestamp()); end if;
    else
      o := to_jsonb(old);
      foreach k in array array['id', 'workspace_id', 'created_by', 'created_at', 'user_id', 'published', 'published_by', 'version', 'tasks_project_id', 'past_project_ids', 'object_id', 'list_id', 'path', 'url', 'note_id', 'size', 'mime'] loop
        if n ? k then p := p || jsonb_build_object(k, o -> k); end if;
      end loop;
    end if;
  end if;
  if tg_table_name in ('crm_notes', 'crm_note_templates') and pg_column_size(n -> 'body') > 1000000 then
    raise exception 'CRM_LIMIT This note is too long.' using detail = '{}';            -- (this runs as the person, who can't call crm_fail)
  end if;
  new := jsonb_populate_record(new, p);
  return new;
end; $$;

/* Somebody with a name behind them, as against the edge function's own plain writes. */
create or replace function public.crm_named() returns boolean language sql stable set search_path = public as $$
  select auth.uid() is not null and not public.crm_trusted();
$$;

create or replace function public.crm_trg_view() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.workspace_id := case when new.object_id is not null then (select o.workspace_id from public.crm_objects o where o.id = new.object_id) else (select l.workspace_id from public.crm_lists l where l.id = new.list_id) end;
  if new.workspace_id is null or (public.crm_named() and (case when new.object_id is not null then public.crm_object_level(new.object_id) else public.crm_list_level(new.list_id) end) < 1) then
    perform public.crm_fail('CRM_NOT_FOUND', 'What this view is of isn’t here any more.');
  end if;
  if public.crm_named() then
    if new.personal and new.created_by is distinct from auth.uid() then perform public.crm_fail('CRM_FORBIDDEN', 'Only the person who made a view can keep it to themselves.'); end if;
    if not new.personal and (case when new.object_id is not null then public.crm_object_level(new.object_id) else public.crm_list_level(new.list_id) end) < 2 then
      perform public.crm_fail('CRM_FORBIDDEN', 'You can only save this view for yourself.');
    end if;
  end if;
  new.name := left(btrim(new.name), 100);
  if new.name = '' then perform public.crm_fail('CRM_INVALID', 'Give the view a name.'); end if;
  return new;
end; $$;

create or replace function public.crm_trg_rule() returns trigger language plpgsql security definer set search_path = public as $$
declare a public.crm_attributes;
begin
  select o.workspace_id into new.workspace_id from public.crm_objects o where o.id = new.object_id;
  if new.workspace_id is null or (public.crm_named() and public.crm_object_level(new.object_id) < 1) then perform public.crm_fail('CRM_NOT_FOUND', 'That object isn’t here any more.'); end if;
  if public.crm_named() and public.crm_object_level(new.object_id) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access here to change its rules.'); end if;
  select x.* into a from public.crm_attributes x where x.id = new.attribute_id and x.object_id = new.object_id;
  if not found or public.crm_computed(a.type) then perform public.crm_fail('CRM_INVALID', 'Choose which attribute the rule is about.'); end if;
  if new.when_filter = 'null'::jsonb then new.when_filter := null; end if;
  if new.when_filter is not null and jsonb_typeof(new.when_filter -> 'items') is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'The rule’s conditions aren’t complete.'); end if;
  -- (crm_match knows the record's name and its own values. Time in a stage, when it was made and the like would never come true, without a word)
  if (tg_op = 'INSERT' or new.when_filter is distinct from old.when_filter)
     and exists (select 1 from jsonb_path_query(new.when_filter, 'strict $.**.col.attr') x where x #>> '{}' like '$%' and x #>> '{}' <> '$name') then
    perform public.crm_fail('CRM_INVALID', 'A rule can only look at the record’s name and what’s filled in on it.');
  end if;
  if new.must = 'one_of' and cardinality(new."values") = 0 then perform public.crm_fail('CRM_INVALID', 'Choose which values are allowed.'); end if;
  return new;
end; $$;

create or replace function public.crm_trg_note() returns trigger language plpgsql security definer set search_path = public as $$
declare ws uuid; added uuid[];
begin
  if new.record_id is not null then select r.workspace_id into ws from public.crm_records r where r.id = new.record_id; else ws := new.workspace_id; end if;
  if ws is null or (tg_op = 'UPDATE' and ws <> old.workspace_id) then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
  new.workspace_id := ws;
  added := array(select distinct x from unnest(new.linked_ids) x where tg_op = 'INSERT' or not (x = any (old.linked_ids)));
  if public.crm_named() then
    if not public.crm_in(ws) then perform public.crm_fail('CRM_FORBIDDEN', 'The CRM is for this workspace’s own team.'); end if;
    if new.record_id is not null and (tg_op = 'INSERT' or new.record_id is distinct from old.record_id) then
      if public.crm_record_level(new.record_id) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
      if public.crm_record_level(new.record_id) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this record but not add notes to it.'); end if;
    end if;
    if cardinality(public.crm_allowed(ws, added, 1)) < cardinality(added) then perform public.crm_fail('CRM_NOT_FOUND', 'One of the records this note mentions isn’t here any more.'); end if;
    if tg_op = 'UPDATE' then          -- records the person can't see aren't theirs to unlink
      new.linked_ids := new.linked_ids || array(select x from unnest(old.linked_ids) x where not (x = any (new.linked_ids)) and exists (select 1 from public.crm_records r where r.id = x) and public.crm_record_level(x) < 1);
    end if;
  else
    new.linked_ids := array(select x from unnest(new.linked_ids) with ordinality u(x, n) where exists (select 1 from public.crm_records r where r.id = x and r.workspace_id = ws) order by n);
  end if;
  if new.interaction_id is not null and not exists (select 1 from public.crm_interactions i where i.id = new.interaction_id and i.workspace_id = ws) then new.interaction_id := null; end if;
  return new;
end; $$;
/* Who a note's body mentions: every span's "mention", 50 at most. */
create or replace function public.crm_note_mentions(p_body jsonb) returns uuid[] language sql immutable set search_path = public as $$
  select coalesce((select array_agg(x.u) from (select distinct public.crm_uuid(m #>> '{}') as u from jsonb_path_query(p_body, 'strict $.**.mention') m limit 50) x where x.u is not null), '{}');
$$;
/* A note's words, from its body: a line for each block. A record in it is kept as its id and "a record", since not everyone who reads the
   note may open that record: with p_names, {id: name}, it's called by its name there. (noteText.ts is the app's own.) */
create or replace function public.crm_note_words(p_body jsonb, p_names jsonb default '{}') returns text language sql immutable set search_path = public as $$
  select coalesce(string_agg(l.words, E'\n' order by l.n) filter (where l.words <> ''), '') from (
    select b.n, btrim(regexp_replace(string_agg(coalesce(p_names ->> substring(s.x ->> 'href' from '^/crm/o/[^/]+/([^/]+)$'), case when s.x ? 'mention' then regexp_replace(s.x ->> 'text', '^@', '') else s.x ->> 'text' end), '' order by s.n), '[[:space:]]+', ' ', 'g')) as words
      from jsonb_path_query(p_body, 'lax $[*]') with ordinality b(x, n) cross join lateral jsonb_path_query(b.x, 'lax $.spans[*]') with ordinality s(x, n) group by b.n) l;
$$;
/* What a note says to p_user: each record in it by its name if they may open it, else "a record"; one merged since, by the name of the one that
   was kept. With nobody named, for everybody: only the names the whole team may know. */
create or replace function public.crm_note_says(p_ws uuid, p_user uuid, p_body jsonb, p_text text) returns text
language plpgsql stable security definer set search_path = public as $$
declare names jsonb;
begin
  if p_body is null or position('"/crm/o/' in p_body::text) = 0 then return p_text; end if;
  select jsonb_object_agg(l.id, coalesce((select coalesce(nullif(r.name, ''), 'No name') from public.crm_records r join public.crm_objects o on o.id = r.object_id
      where r.workspace_id = p_ws and r.id = coalesce((select m.into_id from public.crm_merged m where m.id = public.crm_uuid(l.id)), public.crm_uuid(l.id))
        and case when p_user is null then public.crm_lvl(o.access ->> 'workspace') else public.crm_level_of(p_user, p_ws, o.access) end >= 1), 'a record')) into names
    from (select distinct substring(h.x #>> '{}' from '^/crm/o/[^/]+/([^/]+)$') as id from jsonb_path_query(p_body, 'lax $[*].spans[*].href') h(x)) l where l.id is not null;
  return case when names is null then p_text else public.crm_note_words(p_body, names) end;
end; $$;
/* The same for whoever is asking: how the API reads one. */
create or replace function public.crm_note_said(p_ws uuid, p_body jsonb, p_text text) returns text language sql stable security definer set search_path = public as $$
  select case when public.crm_in(p_ws) then public.crm_note_says(p_ws, auth.uid(), p_body, p_text) else p_text end;
$$;
/* A new note starts workflows. Someone newly mentioned in one is told once, however often it's saved, if they can read what it's on.
   (An import does neither.) */
create or replace function public.crm_trg_note_made() returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid; was uuid[]; path text := '/crm/notes/' || new.id;
begin
  if public.crm_ctx() ->> 'source' = 'import' then return null; end if;
  if tg_op = 'INSERT' and (auth.uid() is not null or public.crm_ctx() ? 'depth') then
    perform public.crm_emit(new.workspace_id, 'note_created', (select r.object_id from public.crm_records r where r.id = new.record_id), null, new.record_id, null, null,
      jsonb_build_object('title', new.title, 'text', left(public.crm_note_says(new.workspace_id, null, new.body, new.text), 20000), 'noteId', new.id), coalesce(public.crm_ctx() ->> 'source', 'person'));
  end if;
  if auth.uid() is null or new.body is null then return null; end if;
  if tg_op = 'UPDATE' then
    if new.body is not distinct from old.body then return null; end if;
    was := public.crm_note_mentions(old.body);
  end if;
  for u in select x from unnest(public.crm_note_mentions(new.body)) x where not (x = any (coalesce(was, '{}'))) loop
    if (new.record_id is null or public.crm_record_level_of(u, new.record_id) >= 1)
       and not exists (select 1 from public.crm_notices n where n.user_id = u and n.workspace_id = new.workspace_id and n.kind = 'mention' and n.link = path and n.created_at > now() - interval '1 day') then
      perform public.crm_notify(new.workspace_id, u, 'mention', public.crm_person(auth.uid()) || ' mentioned you in a note', left(public.crm_note_says(new.workspace_id, u, new.body, new.text), 200), path);
    end if;
  end loop;
  return null;
end; $$;

create or replace function public.crm_trg_comment() returns trigger language plpgsql security definer set search_path = public as $$
declare ws uuid; root public.crm_comments; r jsonb := '{}'; k text; us jsonb; me text := auth.uid()::text;
begin
  if tg_op = 'UPDATE' and public.crm_named() then
    if (new.record_id, new.entry_id, new.thread_id) is distinct from (old.record_id, old.entry_id, old.thread_id) then perform public.crm_fail('CRM_READONLY', 'A comment stays where it was written.'); end if;
    if (new.body, new.mentions) is distinct from (old.body, old.mentions) and old.created_by is distinct from auth.uid() then perform public.crm_fail('CRM_FORBIDDEN', 'You can only edit your own comments.'); end if;
    -- a reaction is only ever your own: whatever the app sends, other people's stay as they were
    for k in select x from (select jsonb_object_keys(old.reactions) as x union select jsonb_object_keys(new.reactions)) q where length(x) between 1 and 32 order by x limit 50 loop
      us := (select jsonb_agg(u) from jsonb_array_elements(case when jsonb_typeof(old.reactions -> k) = 'array' then old.reactions -> k else '[]'::jsonb end) u where u <> to_jsonb(me));
      if jsonb_typeof(new.reactions -> k) = 'array' and (new.reactions -> k) ? me then us := coalesce(us, '[]'::jsonb) || to_jsonb(me); end if;
      if us is not null then r := r || jsonb_build_object(k, us); end if;
    end loop;
    new.reactions := r;
    new.resolved_at := case when new.resolved_at is null then null when old.resolved_at is not null then old.resolved_at else clock_timestamp() end;
    new.edited_at := case when new.body is distinct from old.body then clock_timestamp() else old.edited_at end;
  end if;
  select x.workspace_id into ws from public.crm_records x where x.id = new.record_id;
  if ws is null or (public.crm_named() and public.crm_record_level(new.record_id) < 1) then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
  new.workspace_id := ws;
  if tg_op = 'UPDATE' and new.list_id is distinct from old.list_id then new.list_id := old.list_id; end if;
  if tg_op = 'INSERT' then
    if public.crm_named() then new.reactions := '{}'; end if;
    new.list_id := (select e.list_id from public.crm_entries e where e.id = new.entry_id);
    if new.entry_id is not null and not exists (select 1 from public.crm_entries e where e.id = new.entry_id and e.record_id = new.record_id and (not public.crm_named() or public.crm_list_level(e.list_id) >= 1)) then
      perform public.crm_fail('CRM_NOT_FOUND', 'That list entry isn’t here any more.');
    end if;
    if new.thread_id is not null then
      select c.* into root from public.crm_comments c where c.id = new.thread_id and c.record_id = new.record_id and (c.list_id is null or not public.crm_named() or public.crm_list_level(c.list_id) >= 1);
      if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That comment isn’t here any more.'); end if;
      new.entry_id := root.entry_id; new.list_id := root.list_id;            -- and is about what the thread is about
      new.thread_id := coalesce(root.thread_id, root.id);                    -- a reply to a reply joins the thread
    end if;
  end if;
  if btrim(new.body) = '' then perform public.crm_fail('CRM_REQUIRED', 'Write something first.'); end if;
  if tg_op = 'INSERT' or new.mentions is distinct from old.mentions then     -- only people who can read the record
    new.mentions := array(select x from unnest(new.mentions) x where public.crm_record_level_of(x, new.record_id) >= 1 and (new.list_id is null or public.crm_list_level_of(x, new.list_id) >= 1) group by x);
  end if;
  return new;
end; $$;
create or replace function public.crm_trg_comment_told() returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid; what text; link text;
begin
  if tg_op = 'UPDATE' and new.mentions is not distinct from old.mentions then return null; end if;
  what := coalesce(nullif((select r.name from public.crm_records r where r.id = new.record_id), ''), 'a record');
  link := public.crm_record_path(new.record_id, 'comments') || '#' || new.id;
  for u in select x from unnest(new.mentions) x where tg_op = 'INSERT' or not (x = any (old.mentions)) loop
    perform public.crm_notify(new.workspace_id, u, 'mention', public.crm_person(new.created_by) || ' mentioned you on ' || what, left(new.body, 200), link);
  end loop;
  if tg_op = 'INSERT' and new.thread_id is not null then
    for u in select distinct c.created_by from public.crm_comments c where (c.id = new.thread_id or c.thread_id = new.thread_id) and c.created_by is not null and c.created_by is distinct from new.created_by and not (c.created_by = any (new.mentions))
                and public.crm_record_level_of(c.created_by, new.record_id) >= 1 and (new.list_id is null or public.crm_list_level_of(c.created_by, new.list_id) >= 1) loop
      perform public.crm_notify(new.workspace_id, u, 'reply', public.crm_person(new.created_by) || ' replied on ' || what, left(new.body, 200), link);
    end loop;
  end if;
  return null;
end; $$;

/* How many open comments each record of an object has, or each entry of a list: {id: number}, none left out. */
create or replace function public.crm_comment_counts(p_ws uuid, p_object uuid default null, p_list uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare lists uuid[];
begin
  perform public.crm_gate(p_ws);
  if (p_object is null) = (p_list is null) then perform public.crm_fail('CRM_INVALID', 'Ask about an object or a list.'); end if;
  if p_list is not null then
    if public.crm_list_level(p_list) < 1 or not exists (select 1 from public.crm_lists l where l.id = p_list and l.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
    return coalesce((select jsonb_object_agg(x.entry_id, x.n) from (select c.entry_id, count(*) as n from public.crm_comments c left join public.crm_comments root on root.id = c.thread_id
      where c.list_id = p_list and c.entry_id is not null and c.resolved_at is null and root.resolved_at is null group by c.entry_id) x), '{}'::jsonb);
  end if;
  if public.crm_object_level(p_object) < 1 or not exists (select 1 from public.crm_objects o where o.id = p_object and o.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That object isn’t here any more.'); end if;
  lists := array(select l.id from public.crm_lists l where l.workspace_id = p_ws and public.crm_list_level(l.id) >= 1);
  return coalesce((select jsonb_object_agg(x.record_id, x.n) from (select c.record_id, count(*) as n from public.crm_comments c join public.crm_records r on r.id = c.record_id left join public.crm_comments root on root.id = c.thread_id
    where c.workspace_id = p_ws and r.object_id = p_object and c.resolved_at is null and root.resolved_at is null and (c.list_id is null or c.list_id = any (lists)) group by c.record_id) x), '{}'::jsonb);
end; $$;

create or replace function public.crm_trg_file() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.record_id is distinct from old.record_id and public.crm_named() then perform public.crm_fail('CRM_READONLY', 'A file stays with its record.'); end if;
  select r.workspace_id into new.workspace_id from public.crm_records r where r.id = new.record_id;
  if new.workspace_id is null or (public.crm_named() and public.crm_record_level(new.record_id) < 1) then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
  if public.crm_named() and public.crm_record_level(new.record_id) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this record but not add files to it.'); end if;
  new.name := left(btrim(regexp_replace(new.name, '[[:cntrl:]]+', ' ', 'g')), 300);
  if new.name = '' then perform public.crm_fail('CRM_REQUIRED', 'Give the file a name.'); end if;
  if tg_op = 'INSERT' and new.url is not null then              -- a link: nothing is stored
    if length(new.url) > 2000 or public.crm_url(new.url) is null or new.url !~* '^https://' then perform public.crm_fail('CRM_INVALID', 'Paste a full web address, starting with https://'); end if;
    new.url := public.crm_url(new.url); new.path := ''; new.size := 0; new.mime := 'text/uri-list'; new.note_id := null;
    return new;
  end if;
  if tg_op = 'INSERT' and new.note_id is not null then          -- a picture in a note, on the same record
    if not exists (select 1 from public.crm_notes n where n.id = new.note_id and n.record_id = new.record_id) then perform public.crm_fail('CRM_NOT_FOUND', 'That note isn’t here any more.'); end if;
    if new.mime !~* '^image/(png|jpe?g|gif|webp)$' then perform public.crm_fail('CRM_INVALID', 'A picture in a note can be a PNG, JPEG, GIF or WebP.'); end if;
    if new.size > 10485760 then perform public.crm_fail('CRM_LIMIT', 'A picture in a note can be up to 10 MB.'); end if;
  end if;
  if tg_op = 'INSERT' and new.path !~ ('^' || new.workspace_id || '/' || new.record_id || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[^/]+$') then
    perform public.crm_fail('CRM_INVALID', 'That file isn’t where this record’s files are kept.');
  end if;
  return new;
end; $$;
/* A file whose row is gone (deleted, or its record was) joins 0047's queue of stored files to remove. */
create or replace function public.crm_trg_file_gone() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.path <> '' then insert into public.storage_cleanup (bucket, path, reason) values ('crm-files', old.path, 'crm') on conflict do nothing; end if;
  return null;
end; $$;

create or replace function public.crm_trg_call() returns trigger language plpgsql security definer set search_path = public as $$
declare added uuid[];
begin
  new.record_ids := array(select x from unnest(new.record_ids) with ordinality u(x, n) group by x order by min(n));
  added := array(select x from unnest(new.record_ids) x where tg_op = 'INSERT' or not (x = any (old.record_ids)));
  if not public.crm_named() then
    new.record_ids := array(select x from unnest(new.record_ids) with ordinality u(x, n) where exists (select 1 from public.crm_records r where r.id = x and r.workspace_id = new.workspace_id) order by n);
  else
    if not public.crm_in(new.workspace_id) then perform public.crm_fail('CRM_FORBIDDEN', 'The CRM is for this workspace’s own team.'); end if;
    if cardinality(public.crm_allowed(new.workspace_id, added, 1)) < cardinality(added) then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
    if cardinality(public.crm_allowed(new.workspace_id, added, 2)) < cardinality(added) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not add calls to them.'); end if;
    if tg_op = 'UPDATE' then          -- records the person can't see aren't theirs to unlink
      new.record_ids := new.record_ids || array(select x from unnest(old.record_ids) x where not (x = any (new.record_ids)) and exists (select 1 from public.crm_records r where r.id = x) and public.crm_record_level(x) < 1);
    end if;
  end if;
  -- (its activity's words are kept here, so a person can only tie it to one they can open)
  if new.interaction_id is not null and not exists (select 1 from public.crm_interactions i where i.id = new.interaction_id and i.workspace_id = new.workspace_id
       and (not public.crm_named() or (tg_op = 'UPDATE' and new.interaction_id = old.interaction_id) or i.user_id = auth.uid()
            or exists (select 1 from public.crm_interaction_records l where l.interaction_id = i.id and not l.removed and public.crm_record_level(l.record_id) >= 1))) then new.interaction_id := null; end if;
  if new.interaction_id is not null then new.notes := left(coalesce((select i.body from public.crm_interactions i where i.id = new.interaction_id and i.share = 'full'), ''), 50000); end if;
  return new;
end; $$;

/* Sequences, workflows and dashboards carry their own access. */
create or replace function public.crm_trg_shared() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.crm_named() then
    if tg_op = 'INSERT' then
      if not public.crm_in(new.workspace_id) then perform public.crm_fail('CRM_FORBIDDEN', 'The CRM is for this workspace’s own team.'); end if;
      new.access := public.crm_clean_access(new.workspace_id, new.access, auth.uid());
    elsif new.access is distinct from old.access then
      if public.crm_level(old.workspace_id, old.access) < 3 then perform public.crm_fail('CRM_FORBIDDEN', 'You need full access to change who can see this.'); end if;
      new.access := public.crm_clean_access(new.workspace_id, new.access, null);
    end if;
    if tg_op = 'UPDATE' and tg_table_name = 'crm_workflows' then           -- it runs as whoever published it: with them gone, or their work handed over, it needs somebody again
      if new.enabled and not old.enabled and new.published is not null and public.crm_role_of(new.published_by, new.workspace_id) is null then
        perform public.crm_fail('CRM_INVALID', 'Whoever published this workflow no longer looks after it. Publish it again to switch it on.');
      end if;
    end if;
  end if;
  return new;
end; $$;
create or replace function public.crm_trg_shared_told() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.crm_tell_shared(new.workspace_id, case when tg_op = 'UPDATE' then old.access end, new.access, new.name, case tg_table_name when 'crm_sequences' then '/crm/sequences/' when 'crm_workflows' then '/crm/workflows/' else '/crm/reports/' end || new.id);
  return null;
end; $$;

/* Who may open something changed. Whoever has just lost it can't be sent its row, so their page is told only that the setup
   moved (everyone on the team may read the settings), and reads what's theirs again. */
create or replace function public.crm_trg_access_moved() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.crm_settings s set updated_at = clock_timestamp() where s.workspace_id = new.workspace_id;
  return null;
end; $$;

create or replace function public.crm_trg_report() returns trigger language plpgsql security definer set search_path = public as $$
declare d public.crm_dashboards;
begin
  select x.* into d from public.crm_dashboards x where x.id = new.dashboard_id;
  if not found or (public.crm_named() and public.crm_level(d.workspace_id, d.access) < 1) or (tg_op = 'UPDATE' and d.workspace_id <> old.workspace_id) then perform public.crm_fail('CRM_NOT_FOUND', 'That dashboard isn’t here any more.'); end if;
  if public.crm_named() and public.crm_level(d.workspace_id, d.access) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this dashboard but not change it.'); end if;
  new.workspace_id := d.workspace_id;
  return new;
end; $$;

create or replace function public.crm_trg_favorite() returns trigger language plpgsql security definer set search_path = public as $$
declare ws uuid;
begin
  ws := case new.kind
    when 'record' then (select r.workspace_id from public.crm_records r where r.id = new.ref_id and public.crm_record_level(r.id) >= 1)
    when 'list' then (select l.workspace_id from public.crm_lists l where l.id = new.ref_id and public.crm_list_level(l.id) >= 1)
    when 'view' then (select v.workspace_id from public.crm_views v where v.id = new.ref_id and (not v.personal or v.created_by = new.user_id) and case when v.object_id is not null then public.crm_object_level(v.object_id) else public.crm_list_level(v.list_id) end >= 1)
    when 'note' then (select n.workspace_id from public.crm_notes n where n.id = new.ref_id and public.crm_in(n.workspace_id) and (n.record_id is null or public.crm_record_level(n.record_id) >= 1))
    when 'dashboard' then (select d.workspace_id from public.crm_dashboards d where d.id = new.ref_id and public.crm_level(d.workspace_id, d.access) >= 1)
    when 'sequence' then (select s.workspace_id from public.crm_sequences s where s.id = new.ref_id and public.crm_level(s.workspace_id, s.access) >= 1)
    when 'workflow' then (select w.workspace_id from public.crm_workflows w where w.id = new.ref_id and public.crm_level(w.workspace_id, w.access) >= 1) end;
  if ws is null and auth.uid() is not null then
    if tg_op = 'UPDATE' and new.ref_id = old.ref_id and new.kind = old.kind then return new; end if;     -- moving one that's gone is harmless
    perform public.crm_fail('CRM_NOT_FOUND', 'That isn’t here any more.');
  end if;
  new.workspace_id := coalesce(ws, new.workspace_id);
  if new.folder is not null and btrim(new.folder) = '' then new.folder := null; end if;
  return new;
end; $$;

/* So many of these in a workspace, and no more. Its arguments: the number, what they're called, and "each" where it's so many for
   each person, so that nobody uses up everybody's (what Kanbo makes itself is nobody's, and isn't counted). */
create or replace function public.crm_trg_few() returns trigger language plpgsql security definer set search_path = public as $$
declare n integer; own boolean := coalesce(tg_argv[2] = 'each', false); who uuid := case when own then (to_jsonb(new) ->> 'created_by')::uuid end;
begin
  if own and who is null then return new; end if;
  execute format('select count(*) from public.%I x where x.workspace_id = $1', tg_table_name) || case when own then ' and x.created_by = $2' else '' end into n using new.workspace_id, who;
  if n >= tg_argv[0]::integer then
    perform public.crm_fail('CRM_LIMIT', case when own then 'You can have up to ' || tg_argv[0] || ' ' || tg_argv[1] || ' here. Delete one first.' else 'A workspace can have ' || tg_argv[0] || ' ' || tg_argv[1] || '. Delete one first.' end);
  end if;
  return new;
end; $$;
/* The last 500 chats a person has here: a new one takes the oldest away. */
create or replace function public.crm_trg_chats_tidy() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.crm_chats c where c.id in (
    select x.id from public.crm_chats x where x.user_id = new.user_id and x.workspace_id = new.workspace_id order by x.updated_at desc, x.id offset 500);
  return null;
end; $$;

/* What's with a protected address is marked as it comes in, whoever files it: an email or meeting that was synced, an email that
   waits to go. (for share: a list being changed right now is waited for, so nothing slips between the two.) */
create or replace function public.crm_trg_protected() returns trigger language plpgsql security definer set search_path = public as $$
declare held text[]; who text[];
begin
  if tg_table_name = 'crm_outbox' then who := new.to_addrs || new.cc_addrs || new.bcc_addrs;
  elsif new.external_id is null or new.kind not in ('email', 'meeting') then return new;
  else who := array(select p ->> 'email' from jsonb_array_elements(new.participants) p); end if;
  select s.protected_list into held from public.crm_settings s where s.workspace_id = new.workspace_id for share;
  if public.crm_listed(held, who) then new.protected := true; elsif tg_table_name = 'crm_outbox' then new.protected := false; end if;
  return new;
end; $$;
/* The list changed: mark everything here again, both ways. */
create or replace function public.crm_trg_protect_again() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.protected_list is not distinct from (case when tg_op = 'UPDATE' then old.protected_list else '{}'::text[] end) then return null; end if;
  with l as materialized (select distinct public.crm_list_key(y) as k from unnest(new.protected_list) y),
  em as materialized (select i.id, lower(btrim(p ->> 'email')) as e from public.crm_interactions i cross join lateral jsonb_array_elements(i.participants) p
                       where i.workspace_id = new.workspace_id and i.external_id is not null and i.kind in ('email', 'meeting')),
  bad as materialized (select distinct d.e from (select distinct em.e from em) d cross join lateral unnest(public.crm_address_keys(d.e)) y(v) join l on l.k = y.v),
  hit as materialized (select distinct em.id from em join bad on bad.e = em.e)
  update public.crm_interactions i set protected = not i.protected
    from (select j.id from public.crm_interactions j left join hit on hit.id = j.id
           where j.workspace_id = new.workspace_id and j.external_id is not null and j.kind in ('email', 'meeting') and j.protected <> (hit.id is not null)) x
   where i.id = x.id;
  update public.crm_outbox b set protected = not b.protected
   where b.workspace_id = new.workspace_id and b.status in ('queued', 'sending', 'failed') and b.protected <> public.crm_listed(new.protected_list, b.to_addrs || b.cc_addrs || b.bcc_addrs);
  return null;
end; $$;

create or replace function public.crm_trg_settings() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.currency := upper(btrim(new.currency));
  new.protected_list := array(select x from (select distinct regexp_replace(lower(btrim(y)), '^@', '') as x from unnest(new.protected_list) y) z where x <> '' order by x);
  new.block_list := array(select x from (select distinct regexp_replace(lower(btrim(y)), '^@', '') as x from unnest(new.block_list) y) z where x <> '' order by x);
  return new;
end; $$;

/* A run belongs to whoever published the version it runs. Once it's over, a webhook's long data isn't kept with it. */
create or replace function public.crm_trg_run() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- (one that carries on from a failed run holds what that run found: only for who could read that too)
    new.published_by := case when new.retry_of is null then (select w.published_by from public.crm_workflows w where w.id = new.workflow_id and w.version = new.version)
                             else (select w.published_by from public.crm_workflows w join public.crm_workflow_runs o on o.id = new.retry_of and o.published_by = w.published_by where w.id = new.workflow_id) end;
  elsif new.status in ('done', 'stopped', 'failed', 'cancelled') and pg_column_size(new.trigger -> 'body') > (case when new.status = 'failed' then 32768 else 4096 end) then      -- (a failed one can be carried on, and needs it)
    new.trigger := new.trigger || jsonb_build_object('body', 'This was too long to keep.');
  end if;
  return new;
end; $$;
/* Runs are kept for 30 days: each new one takes a few old ones away. */
create or replace function public.crm_trg_runs_tidy() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.crm_workflow_runs x where x.id in (
    select r.id from public.crm_workflow_runs r where r.workspace_id in (select m.workspace_id from made m) and r.finished_at < now() - interval '30 days' order by r.finished_at limit 200 for update skip locked);
  return null;
end; $$;
/* A web request step's header values (API keys) don't stay in the workflow, where everyone who can open it would read them:
   each goes to crm_workflow_secrets, for the address it was typed beside, and leaves {"key", "value": "", "secret": true}.
   One made of a value from an earlier step, and the few that are never a secret, stay as they are. */
create or replace function public.crm_url_host(p text) returns text language sql immutable set search_path = public as $$
  select case when h ~ '[{}\s]' then '' else coalesce(regexp_replace(regexp_replace(lower(h), '^.*@', ''), ':443$', ''), '') end
    from (select substring(btrim(coalesce(p, '')) from '^[Hh][Tt][Tt][Pp][Ss]://([^/?#\\]+)') as h) x;
$$;
create or replace function public.crm_hide_headers(p_workflow uuid, p_ws uuid, p_graph jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g jsonb := p_graph; b record; h record; hs jsonb; site text; v text;
begin
  if jsonb_typeof(p_graph -> 'blocks') is distinct from 'object' then return p_graph; end if;
  for b in select e.key, e.value -> 'config' as c from jsonb_each(p_graph -> 'blocks') e where e.value ->> 'type' = 'http_request' and jsonb_typeof((e.value -> 'config') -> 'headers') = 'array' loop
    hs := '[]'; site := public.crm_url_host(b.c ->> 'url');
    for h in select x.value as x from jsonb_array_elements(b.c -> 'headers') with ordinality x(value, n) order by x.n loop
      v := case when jsonb_typeof(h.x) = 'object' then h.x ->> 'value' end;
      if btrim(coalesce(v, '')) = '' or v like '%{{%' or btrim(coalesce(h.x ->> 'key', '')) = ''
         or lower(btrim(h.x ->> 'key')) in ('accept', 'accept-language', 'content-type', 'user-agent') then
        hs := hs || jsonb_build_array(h.x);
      else
        if length(v) > 8000 or length(btrim(h.x ->> 'key')) > 200 then perform public.crm_fail('CRM_LIMIT', 'That header is too long to keep.'); end if;
        insert into public.crm_workflow_secrets (workflow_id, workspace_id, block, name, value, host) values (p_workflow, p_ws, b.key, lower(btrim(h.x ->> 'key')), v, site)
          on conflict (workflow_id, block, name, host) do update set value = excluded.value, updated_at = clock_timestamp();
        hs := hs || jsonb_build_array(jsonb_build_object('key', h.x ->> 'key', 'value', '', 'secret', true));
      end if;
    end loop;
    if hs is distinct from b.c -> 'headers' then g := jsonb_set(g, array['blocks', b.key, 'config', 'headers'], hs); end if;
  end loop;
  return g;
end; $$;
create or replace function public.crm_trg_workflow_secrets() returns trigger language plpgsql security definer set search_path = public as $$
declare b record;
begin
  new.draft := public.crm_hide_headers(new.id, new.workspace_id, new.draft);
  if new.published is null or (tg_op = 'UPDATE' and new.published is not distinct from old.published) then return new; end if;
  new.published := public.crm_hide_headers(new.id, new.workspace_id, new.published);
  if jsonb_typeof(new.published -> 'blocks') is distinct from 'object' then return new; end if;
  -- a value typed for one address is never sent to another
  for b in select btrim(h.x ->> 'key') as name from jsonb_each(new.published -> 'blocks') e,
                  lateral jsonb_array_elements(case when jsonb_typeof((e.value -> 'config') -> 'headers') = 'array' then (e.value -> 'config') -> 'headers' else '[]'::jsonb end) h(x)
            where e.value ->> 'type' = 'http_request' and h.x ->> 'secret' = 'true'
              and not exists (select 1 from public.crm_workflow_secrets s where s.workflow_id = new.id and s.block = e.key and s.name = lower(btrim(h.x ->> 'key'))
                                 and s.host <> '' and s.host = public.crm_url_host((e.value -> 'config') ->> 'url')) limit 1 loop
    perform public.crm_fail('CRM_INVALID', 'Type the value of the header "' || b.name || '" again. It’s only kept for the address it was typed for, and that address has to be written out.');
  end loop;
  delete from public.crm_workflow_secrets s where s.workflow_id = new.id
     and not exists (select 1 from (values (new.published), (new.draft)) g(g), lateral jsonb_each(case when jsonb_typeof(g.g -> 'blocks') = 'object' then g.g -> 'blocks' else '{}'::jsonb end) e
                      where e.key = s.block and s.host = public.crm_url_host((e.value -> 'config') ->> 'url'));
  return new;
end; $$;
-- what's gone stops being anyone's favourite
create or replace function public.crm_trg_unfavourite() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.crm_favorites f using gone g where f.ref_id = g.id;
  return null;
end; $$;
/* An email that has gone, or won't go, keeps who, when and its subject: never its words or the names of its files. */
create or replace function public.crm_trg_mail_gone() returns trigger language plpgsql set search_path = public as $$
begin
  new.body := ''; new.html := null; new.attachments := '[]';
  return new;
end; $$;

-- every trigger, in one part (see the top)
select pg_temp.crm_once('triggers', $part$
do $$
declare r record;
begin
  for r in select * from (values
      ('crm_views', 'crm_trg_view'), ('crm_rules', 'crm_trg_rule'), ('crm_notes', 'crm_trg_note'), ('crm_comments', 'crm_trg_comment'), ('crm_files', 'crm_trg_file'), ('crm_calls', 'crm_trg_call'),
      ('crm_email_templates', null), ('crm_note_templates', null), ('crm_sequences', 'crm_trg_shared'), ('crm_dashboards', 'crm_trg_shared'), ('crm_reports', 'crm_trg_report'), ('crm_workflows', 'crm_trg_shared'),
      ('crm_favorites', 'crm_trg_favorite'), ('crm_settings', 'crm_trg_settings'), ('crm_mailboxes', null), ('crm_call_templates', null), ('crm_chats', null), ('crm_prompts', null), ('crm_ai_profiles', null),
      ('crm_activity_kinds', null)) t(tbl, fn) loop
    execute format('drop trigger if exists crm_a_pin on public.%I', r.tbl);
    execute format('create trigger crm_a_pin before insert or update on public.%I for each row execute function public.crm_trg_pin()', r.tbl);
    execute format('drop trigger if exists crm_b_check on public.%I', r.tbl);
    -- not for what the database does itself: a deleted person, list entry or email is emptied out of these rows by their
    -- foreign keys (inside another trigger, so depth 1), and refusing that would refuse the delete
    if r.fn is not null then execute format('create trigger crm_b_check before insert or update on public.%I for each row when (pg_trigger_depth() = 0) execute function public.%I()', r.tbl, r.fn); end if;
  end loop;
end $$;
drop trigger if exists crm_b_check on public.crm_workflow_runs;
create trigger crm_b_check before insert or update of status on public.crm_workflow_runs for each row execute function public.crm_trg_run();
drop trigger if exists crm_c_tidy on public.crm_workflow_runs;
create trigger crm_c_tidy after insert on public.crm_workflow_runs referencing new table as made for each statement execute function public.crm_trg_runs_tidy();
drop trigger if exists crm_c_secrets on public.crm_workflows;
create trigger crm_c_secrets before insert or update of draft, published on public.crm_workflows for each row execute function public.crm_trg_workflow_secrets();
do $$
declare t text;
begin
  foreach t in array array['crm_records', 'crm_lists', 'crm_views', 'crm_notes', 'crm_dashboards', 'crm_workflows', 'crm_sequences'] loop
    execute format('drop trigger if exists crm_d_unfavourite on public.%I', t);
    execute format('create trigger crm_d_unfavourite after delete on public.%I referencing old table as gone for each statement execute function public.crm_trg_unfavourite()', t);
  end loop;
end $$;
drop trigger if exists crm_c_made on public.crm_notes;
create trigger crm_c_made after insert or update of body on public.crm_notes for each row execute function public.crm_trg_note_made();
drop trigger if exists crm_c_told on public.crm_comments;
create trigger crm_c_told after insert or update of mentions on public.crm_comments for each row execute function public.crm_trg_comment_told();
drop trigger if exists crm_d_list_gone on public.crm_lists;
create trigger crm_d_list_gone before delete on public.crm_lists for each row execute function public.crm_trg_list_gone();
drop trigger if exists crm_b_protected on public.crm_interactions;
create trigger crm_b_protected before insert or update of participants on public.crm_interactions for each row execute function public.crm_trg_protected();
drop trigger if exists crm_b_protected on public.crm_outbox;
create trigger crm_b_protected before insert or update of to_addrs, cc_addrs, bcc_addrs on public.crm_outbox for each row execute function public.crm_trg_protected();
drop trigger if exists crm_c_gone on public.crm_outbox;
create trigger crm_c_gone before update of status on public.crm_outbox for each row when (new.status in ('sent', 'cancelled')) execute function public.crm_trg_mail_gone();
drop trigger if exists crm_c_protect on public.crm_settings;
create trigger crm_c_protect after insert or update of protected_list on public.crm_settings for each row execute function public.crm_trg_protect_again();
drop trigger if exists crm_c_gone on public.crm_files;
create trigger crm_c_gone after delete on public.crm_files for each row execute function public.crm_trg_file_gone();
drop trigger if exists crm_c_told on public.crm_sequences;
create trigger crm_c_told after insert or update of access on public.crm_sequences for each row execute function public.crm_trg_shared_told();
drop trigger if exists crm_c_told on public.crm_dashboards;
create trigger crm_c_told after insert or update of access on public.crm_dashboards for each row execute function public.crm_trg_shared_told();
drop trigger if exists crm_c_told on public.crm_workflows;
create trigger crm_c_told after insert or update of access on public.crm_workflows for each row execute function public.crm_trg_shared_told();
drop trigger if exists crm_c_tidy on public.crm_chats;
create trigger crm_c_tidy after insert on public.crm_chats for each row execute function public.crm_trg_chats_tidy();
do $$
declare t text;
begin
  foreach t in array array['crm_objects', 'crm_lists', 'crm_dashboards', 'crm_sequences', 'crm_workflows'] loop
    execute format('drop trigger if exists crm_d_access on public.%I', t);
    execute format('create trigger crm_d_access after update of access on public.%I for each row when (old.access is distinct from new.access) execute function public.crm_trg_access_moved()', t);
  end loop;
end $$;
do $$
declare r record;
begin
  for r in select * from (values ('crm_prompts', '200', 'saved prompts', 'each'), ('crm_call_templates', '50', 'call templates', 'all'), ('crm_views', '2000', 'views', 'each'), ('crm_email_templates', '500', 'email templates', 'each'),
      ('crm_note_templates', '200', 'note templates', 'each'), ('crm_sequences', '200', 'sequences', 'each'), ('crm_workflows', '200', 'workflows', 'each'), ('crm_dashboards', '200', 'dashboards', 'each')) x(t, most, what, whose) loop
    execute format('drop trigger if exists crm_b_few on public.%I', r.t);
    execute format('create trigger crm_b_few before insert on public.%I for each row execute function public.crm_trg_few(%L, %L, %L)', r.t, r.most, r.what, r.whose);
  end loop;
end $$;
$part$);

-- ============================================================ 13. who can read and write what

create or replace function public.crm_full_objects() returns setof uuid
language sql stable security definer set search_path = public as $$ select public.crm_objects_at(3); $$;
create or replace function public.crm_admin_workspaces() returns setof uuid
language sql stable security definer set search_path = public as $$
  select w.id from (select public.crm_my_workspaces() as id) w where public.crm_role_of(auth.uid(), w.id) in ('owner', 'admin');
$$;
create or replace function public.crm_dashboards_at(p_level integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select d.id from public.crm_dashboards d where d.workspace_id in (select public.crm_my_workspaces()) and public.crm_level_of(auth.uid(), d.workspace_id, d.access) >= p_level;
$$;
create or replace function public.crm_sequences_at(p_level integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select s.id from public.crm_sequences s where s.workspace_id in (select public.crm_my_workspaces()) and public.crm_level_of(auth.uid(), s.workspace_id, s.access) >= p_level;
$$;
create or replace function public.crm_workflows_at(p_level integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select w.id from public.crm_workflows w where w.workspace_id in (select public.crm_my_workspaces()) and public.crm_level_of(auth.uid(), w.workspace_id, w.access) >= p_level;
$$;
/* Mailboxes whose waiting emails the caller may read: theirs, and those shared in full. */
create or replace function public.crm_open_mailboxes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select b.id from public.crm_mailboxes b where b.workspace_id in (select public.crm_my_workspaces()) and (b.user_id = auth.uid() or b.share = 'full' or auth.uid() = any (b.share_with));
$$;

/* What of a mailbox is its owner's business, for its owner: its signatures, the other addresses it may send from, how far back it
   goes and what went wrong. Somebody they let send sequences from it gets the one signature those end with. Rows, by id. */
create or replace function public.crm_my_mailboxes(p_ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  return coalesce((select jsonb_agg(case when b.user_id = auth.uid()
      then jsonb_build_object('id', b.id, 'signature', b.signature, 'signatures', b.signatures, 'default_signature', b.default_signature, 'send_as', b.send_as, 'older_to', b.older_to, 'error', b.error)
      else jsonb_build_object('id', b.id, 'signature', b.signature, 'signatures', jsonb_path_query_array(b.signatures, '$[*] ? (@.id == $usual)', jsonb_build_object('usual', b.default_signature)), 'default_signature', b.default_signature) end)
    from public.crm_mailboxes b where b.workspace_id = p_ws and (b.user_id = auth.uid() or auth.uid() = any (b.senders))), '[]'::jsonb);
end; $$;

/* Does this address of the CRM open for the person this is running as? False: it's gone, or it isn't theirs to see. Null: an
   address this doesn't know. The same rules as the policies below and in section 17. */
create or replace function public.crm_link_opens(p_ws uuid, p_link text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare seg text[] := string_to_array(split_part(split_part(p_link, '#', 1), '?', 1), '/'); a text := nullif(seg[4], ''); b text := nullif(seg[5], ''); i uuid; rec uuid;
begin
  if p_link is null or p_link !~ '^/crm([/?#]|$)' then return null; end if;
  if not exists (select 1 from public.crm_my_workspaces() w where w = p_ws) then return false; end if;
  case coalesce(seg[3], '')
    when 'o' then
      if a is null then return true; end if;
      if b is null then return exists (select 1 from public.crm_objects o where o.workspace_id = p_ws and o.slug = a and o.id in (select public.crm_readable_objects())); end if;
      rec := coalesce((select m.into_id from public.crm_merged m where m.id = public.crm_uuid(b)), public.crm_uuid(b));      -- merged since: its address shows the one that was kept
      if not exists (select 1 from public.crm_records r where r.id = rec and r.workspace_id = p_ws) or public.crm_record_level(rec) < 1 then return false; end if;
      i := public.crm_uuid(split_part(p_link, '#', 2));            -- one comment on it: still there, and not on an entry of a list they can't see
      return i is null or exists (select 1 from public.crm_comments c where c.id = i and c.record_id = rec and (c.list_id is null or public.crm_list_level(c.list_id) >= 1));
    when 'l' then return a is null or (exists (select 1 from public.crm_lists l where l.id = public.crm_uuid(a) and l.workspace_id = p_ws) and public.crm_list_level(public.crm_uuid(a)) >= 1);
    when 'notes' then return a is null or exists (select 1 from public.crm_notes n where n.id = public.crm_uuid(a) and n.workspace_id = p_ws and (n.record_id is null or public.crm_record_level(n.record_id) >= 1));
    when 'calls' then return a is null or exists (select 1 from public.crm_calls c where c.id = public.crm_uuid(a) and c.workspace_id = p_ws
                                                    and (c.created_by = auth.uid() or cardinality(public.crm_allowed(p_ws, c.record_ids, 1)) > 0));
    when 'sequences' then return a is null or exists (select 1 from public.crm_sequences s where s.id = public.crm_uuid(a) and s.workspace_id = p_ws and public.crm_level(p_ws, s.access) >= 1);
    when 'workflows' then return a is null or exists (select 1 from public.crm_workflows w where w.id = public.crm_uuid(a) and w.workspace_id = p_ws and public.crm_level(p_ws, w.access) >= 1);
    when 'reports' then return a is null or exists (select 1 from public.crm_dashboards d where d.id = public.crm_uuid(a) and d.workspace_id = p_ws and public.crm_level(p_ws, d.access) >= 1);
    when 'emails' then
      if p_link !~ '[?&]open=' then return true; end if;
      i := public.crm_uuid(substring(p_link from '[?&]open=([^&#]*)'));
      return exists (select 1 from public.crm_interactions x where x.id = i and x.workspace_id = p_ws and (x.user_id = auth.uid()
        or exists (select 1 from public.crm_interaction_records l where l.interaction_id = x.id and not l.removed and public.crm_record_level(l.record_id) >= 1)));
    when 'tasks' then
      i := public.crm_uuid(a);                                     -- one task: still there, and in a project they can open
      return i is null or exists (select 1 from public.tasks t where t.id = i and t.workspace_id = p_ws and t.archived_at is null and public.crm_project_ok(p_ws, t.project_id, 1));
    when '', 'notifications', 'ask', 'import', 'settings' then return true;
    else return null;
  end case;
end; $$;
/* The tasks that the caller's notices are about and they can still open: the same rule, looked up for all of them at once. */
create or replace function public.crm_noticed_tasks() returns setof uuid
language sql stable security definer set search_path = public as $$
  with mine as materialized (select t.id, t.workspace_id, t.project_id from public.tasks t where t.archived_at is null
      and t.id in (select public.crm_uuid(substring(n.link from 12 for 36)) from public.crm_notices n where n.user_id = auth.uid() and n.link like '/crm/tasks/%'))
  select m.id from mine m join (select d.workspace_id, d.project_id from (select distinct x.workspace_id, x.project_id from mine x) d where public.crm_project_ok(d.workspace_id, d.project_id, 1)) p
      on p.workspace_id = m.workspace_id and p.project_id is not distinct from m.project_id;
$$;

select pg_temp.crm_once('rights', $part$
do $$
declare t text; p record;
begin
  foreach t in array array['crm_settings', 'crm_objects', 'crm_lists', 'crm_attributes', 'crm_records', 'crm_search_index', 'crm_unique', 'crm_entries', 'crm_views', 'crm_changes', 'crm_rules', 'crm_interactions',
      'crm_interaction_records', 'crm_notes', 'crm_comments', 'crm_files', 'crm_calls', 'crm_task_links', 'crm_mailboxes', 'crm_mailbox_state', 'crm_email_templates', 'crm_note_templates', 'crm_sequences', 'crm_enrollments',
      'crm_outbox', 'crm_workflows', 'crm_workflow_runs', 'crm_events', 'crm_hooks', 'crm_summaries', 'crm_dashboards', 'crm_reports', 'crm_favorites', 'crm_notices', 'crm_unsubscribes',
      'crm_activity_kinds', 'crm_call_templates', 'crm_chats', 'crm_prompts', 'crm_ai_profiles', 'crm_imports', 'crm_import_items', 'crm_not_duplicates', 'crm_merged', 'crm_workflow_versions', 'crm_workflow_secrets',
      'crm_forgotten', 'crm_forget_keys', 'crm_research', 'crm_enrich_state'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop execute format('drop policy %I on public.%I', p.policyname, t); end loop;
  end loop;
end $$;

-- (every column of a mailbox but what's its owner's business. They get that from crm_my_mailboxes(), and their keep-out list from saveMailbox)
do $$
begin
  execute format('grant select (%s) on public.crm_mailboxes to authenticated', (select string_agg(quote_ident(a.attname), ', ' order by a.attnum) from pg_attribute a
    where a.attrelid = 'public.crm_mailboxes'::regclass and a.attnum > 0 and not a.attisdropped
      and a.attname <> all ('{block_list,signature,signatures,default_signature,send_as,older_to,error}')));
end $$;
grant select on public.crm_activity_kinds, public.crm_call_templates, public.crm_chats, public.crm_prompts, public.crm_ai_profiles, public.crm_imports, public.crm_workflow_versions to authenticated;
grant insert, update, delete on public.crm_call_templates, public.crm_chats, public.crm_prompts, public.crm_ai_profiles to authenticated;
grant select on public.crm_settings, public.crm_objects, public.crm_lists, public.crm_attributes, public.crm_records, public.crm_entries, public.crm_views, public.crm_changes, public.crm_rules, public.crm_notes, public.crm_comments,
  public.crm_files, public.crm_calls, public.crm_task_links, public.crm_email_templates, public.crm_note_templates, public.crm_sequences, public.crm_enrollments, public.crm_outbox, public.crm_workflows,
  public.crm_workflow_runs, public.crm_dashboards, public.crm_reports, public.crm_favorites, public.crm_notices, public.crm_unsubscribes to authenticated;
grant insert, delete on public.crm_files to authenticated;
grant update (name) on public.crm_files to authenticated;
grant insert, update, delete on public.crm_views, public.crm_rules, public.crm_notes, public.crm_comments, public.crm_calls, public.crm_email_templates, public.crm_note_templates, public.crm_sequences,
  public.crm_workflows, public.crm_dashboards, public.crm_reports, public.crm_favorites to authenticated;
grant insert, update on public.crm_settings to authenticated;
grant update (read_at), delete on public.crm_notices to authenticated;

create policy "crm read" on public.crm_settings for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));
create policy "crm add" on public.crm_settings for insert to authenticated with check (workspace_id in (select public.crm_admin_workspaces()));
create policy "crm edit" on public.crm_settings for update to authenticated using (workspace_id in (select public.crm_admin_workspaces())) with check (workspace_id in (select public.crm_admin_workspaces()));

create policy "crm read" on public.crm_objects for select to authenticated using (id in (select public.crm_readable_objects()));
create policy "crm read" on public.crm_lists for select to authenticated using (id in (select public.crm_readable_lists()));
create policy "crm read" on public.crm_attributes for select to authenticated using (object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists()));
create policy "crm read" on public.crm_records for select to authenticated using (object_id in (select public.crm_readable_objects()));
create policy "crm read" on public.crm_entries for select to authenticated using (list_id in (select public.crm_readable_lists()));
create policy "crm read" on public.crm_changes for select to authenticated using (object_id in (select public.crm_readable_objects()) and (list_id is null or list_id in (select public.crm_readable_lists())));

create policy "crm read" on public.crm_views for select to authenticated
  using ((object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists())) and (not personal or created_by = (select auth.uid())));
create policy "crm add" on public.crm_views for insert to authenticated
  with check (case when personal then created_by = (select auth.uid()) and (object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists()))
                   else object_id in (select public.crm_writable_objects()) or list_id in (select public.crm_writable_lists()) end);
create policy "crm edit" on public.crm_views for update to authenticated
  using (case when personal then created_by = (select auth.uid()) and (object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists()))
              else object_id in (select public.crm_writable_objects()) or list_id in (select public.crm_writable_lists()) end)
  with check (case when personal then created_by = (select auth.uid()) and (object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists()))
                   else object_id in (select public.crm_writable_objects()) or list_id in (select public.crm_writable_lists()) end);
create policy "crm delete" on public.crm_views for delete to authenticated
  using (case when personal then created_by = (select auth.uid()) and (object_id in (select public.crm_readable_objects()) or list_id in (select public.crm_readable_lists()))
              else object_id in (select public.crm_writable_objects()) or list_id in (select public.crm_writable_lists()) end);

create policy "crm read" on public.crm_rules for select to authenticated using (object_id in (select public.crm_readable_objects()));
create policy "crm write" on public.crm_rules for all to authenticated using (object_id in (select public.crm_full_objects())) with check (object_id in (select public.crm_full_objects()));

-- "exists (… from crm_records …)" is itself read under crm_records' own policy: a record you can read
create policy "crm read" on public.crm_notes for select to authenticated
  using (case when record_id is null then workspace_id in (select public.crm_my_workspaces()) else exists (select 1 from public.crm_records r where r.id = record_id) end);
create policy "crm add" on public.crm_notes for insert to authenticated
  with check (created_by = (select auth.uid()) and case when record_id is null then workspace_id in (select public.crm_my_workspaces()) else exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())) end);
create policy "crm edit" on public.crm_notes for update to authenticated
  using (case when record_id is null then workspace_id in (select public.crm_my_workspaces()) else exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())) end)
  with check (case when record_id is null then workspace_id in (select public.crm_my_workspaces()) else exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())) end);
create policy "crm delete" on public.crm_notes for delete to authenticated
  using (case when record_id is null then workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or workspace_id in (select public.crm_admin_workspaces()))
              else exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())) end);

-- (one written on a list's entry is for people who can see that list)
create policy "crm read" on public.crm_comments for select to authenticated using (exists (select 1 from public.crm_records r where r.id = record_id) and (list_id is null or list_id in (select public.crm_readable_lists())));
create policy "crm add" on public.crm_comments for insert to authenticated with check (created_by = (select auth.uid()) and exists (select 1 from public.crm_records r where r.id = record_id));
create policy "crm edit" on public.crm_comments for update to authenticated using (exists (select 1 from public.crm_records r where r.id = record_id) and (list_id is null or list_id in (select public.crm_readable_lists())))
  with check (exists (select 1 from public.crm_records r where r.id = record_id) and (list_id is null or list_id in (select public.crm_readable_lists())));
create policy "crm delete" on public.crm_comments for delete to authenticated
  using ((list_id is null or list_id in (select public.crm_readable_lists())) and ((created_by = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())) or exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_full_objects()))));

create policy "crm read" on public.crm_files for select to authenticated using (exists (select 1 from public.crm_records r where r.id = record_id));
create policy "crm add" on public.crm_files for insert to authenticated with check (created_by = (select auth.uid()) and exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())));
create policy "crm edit" on public.crm_files for update to authenticated
  using (exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())))
  with check (exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())));
create policy "crm delete" on public.crm_files for delete to authenticated using (exists (select 1 from public.crm_records r where r.id = record_id and r.object_id in (select public.crm_writable_objects())));

create policy "crm read" on public.crm_calls for select to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or exists (select 1 from public.crm_records r where r.id = any (record_ids))));
create policy "crm add" on public.crm_calls for insert to authenticated with check (created_by = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm edit" on public.crm_calls for update to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or exists (select 1 from public.crm_records r where r.id = any (record_ids) and r.object_id in (select public.crm_writable_objects()))))
  with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_calls for delete to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or exists (select 1 from public.crm_records r where r.id = any (record_ids) and r.object_id in (select public.crm_writable_objects()))));

create policy "crm read" on public.crm_task_links for select to authenticated using (exists (select 1 from public.crm_records r where r.id = record_id));

create policy "crm read" on public.crm_mailboxes for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));
create policy "crm read" on public.crm_unsubscribes for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));

create policy "crm read" on public.crm_email_templates for select to authenticated using (workspace_id in (select public.crm_my_workspaces()) and (shared or created_by = (select auth.uid())));
create policy "crm add" on public.crm_email_templates for insert to authenticated with check (workspace_id in (select public.crm_my_workspaces()) and created_by = (select auth.uid()));
create policy "crm edit" on public.crm_email_templates for update to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or (shared and workspace_id in (select public.crm_admin_workspaces()))))
  with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_email_templates for delete to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or (shared and workspace_id in (select public.crm_admin_workspaces()))));
create policy "crm read" on public.crm_note_templates for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));
create policy "crm add" on public.crm_note_templates for insert to authenticated with check (workspace_id in (select public.crm_my_workspaces()) and created_by = (select auth.uid()));
create policy "crm edit" on public.crm_note_templates for update to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or workspace_id in (select public.crm_admin_workspaces()))) with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_note_templates for delete to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or workspace_id in (select public.crm_admin_workspaces())));

-- (the second half is for the very moment you make one, before crm_sequences_at() can know of it: you're among its people from the start,
-- until someone takes you off)
create policy "crm read" on public.crm_sequences for select to authenticated using (id in (select public.crm_sequences_at(1)) or ((access -> 'members') ? (select auth.uid())::text and workspace_id in (select public.crm_my_workspaces())));
create policy "crm add" on public.crm_sequences for insert to authenticated with check (created_by = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm edit" on public.crm_sequences for update to authenticated using (id in (select public.crm_sequences_at(2))) with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_sequences for delete to authenticated using (id in (select public.crm_sequences_at(3)));
create policy "crm read" on public.crm_enrollments for select to authenticated
  using (sequence_id in (select public.crm_sequences_at(1)) and exists (select 1 from public.crm_records r where r.id = record_id));

-- What's waiting to go: whoever sends it, the mailbox's owner, and whoever the mailbox is shared with in full, unless it's to a
-- protected address. Once it's sent, only the first two: the email itself (crm_interactions) says who else may know its subject.
create policy "crm read" on public.crm_outbox for select to authenticated
  using ((user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()))
         or mailbox_id in (select b.id from public.crm_mailboxes b where b.user_id = (select auth.uid()))
         or (status in ('queued', 'sending', 'failed') and not protected and mailbox_id in (select public.crm_open_mailboxes())));

create policy "crm read" on public.crm_workflows for select to authenticated using (id in (select public.crm_workflows_at(1)) or ((access -> 'members') ? (select auth.uid())::text and workspace_id in (select public.crm_my_workspaces())));
create policy "crm add" on public.crm_workflows for insert to authenticated with check (created_by = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm edit" on public.crm_workflows for update to authenticated using (id in (select public.crm_workflows_at(2))) with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_workflows for delete to authenticated using (id in (select public.crm_workflows_at(3)));
create policy "crm read" on public.crm_workflow_versions for select to authenticated using (workflow_id in (select public.crm_workflows_at(1)));
-- a run holds what it read, which can be from any object or list: for people who can read them all, and whoever published what ran.
-- A request that only set a workflow up ran nothing, so it holds nothing from the CRM: whoever may change the workflow needs it
create policy "crm read" on public.crm_workflow_runs for select to authenticated
  using (workflow_id in (select public.crm_workflows_at(1))
         and (workspace_id in (select public.crm_open_workspaces())
              or (workspace_id in (select public.crm_my_workspaces()) and published_by = (select auth.uid()))
              or (trigger ->> 'sample' = 'true' and workflow_id in (select public.crm_workflows_at(2)))));

create policy "crm read" on public.crm_dashboards for select to authenticated using (id in (select public.crm_dashboards_at(1)) or ((access -> 'members') ? (select auth.uid())::text and workspace_id in (select public.crm_my_workspaces())));
create policy "crm add" on public.crm_dashboards for insert to authenticated with check (created_by = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm edit" on public.crm_dashboards for update to authenticated using (id in (select public.crm_dashboards_at(2))) with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_dashboards for delete to authenticated using (id in (select public.crm_dashboards_at(3)));
create policy "crm read" on public.crm_reports for select to authenticated using (dashboard_id in (select public.crm_dashboards_at(1)));
create policy "crm write" on public.crm_reports for all to authenticated using (dashboard_id in (select public.crm_dashboards_at(2))) with check (dashboard_id in (select public.crm_dashboards_at(2)));

create policy "crm own" on public.crm_favorites for all to authenticated
  using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())) with check (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
-- (a notice says what something's called, or quotes what was written on it, so it's only there while its person can open that. One
-- that asks something stays until it's answered. What's emailed and pushed asks crm_link_opens(), the same rule for one address: here
-- the usual ones are looked up straight away, so a long list stays quick)
create policy "crm own" on public.crm_notices for select to authenticated using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())
  and case when action ->> 'kind' = 'approval' and action ->> 'state' = 'open' then true
           when link like '/crm/o/%#%' and link ~ '#[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then exists (select 1 from public.crm_comments c where c.id = right(link, 36)::uuid)
           when link like '/crm/o/%/%' then exists (select 1 from public.crm_records r where r.id = substring(link from '^/crm/o/[^/]+/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})')::uuid)
           when link like '/crm/l/%' then substring(link from '^/crm/l/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})')::uuid in (select public.crm_readable_lists())
           when link ~ '^/crm/(sequences|workflows|reports)/' then substring(link from '^/crm/[a-z]+/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})')::uuid
             in (select public.crm_sequences_at(1) union all select public.crm_workflows_at(1) union all select public.crm_dashboards_at(1))
           when link ~ '^/crm/tasks/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' then substring(link from 12 for 36)::uuid in (select public.crm_noticed_tasks())
           when link ~ '^/crm/(o|notes|calls|emails)[/?]' then public.crm_link_opens(workspace_id, link) is distinct from false
           else true end);
create policy "crm read it" on public.crm_notices for update to authenticated
  using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())) with check (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm remove it" on public.crm_notices for delete to authenticated using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));

create policy "crm own" on public.crm_chats for all to authenticated
  using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())) with check (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));
create policy "crm own" on public.crm_ai_profiles for all to authenticated
  using (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces())) with check (user_id = (select auth.uid()) and workspace_id in (select public.crm_my_workspaces()));

create policy "crm read" on public.crm_prompts for select to authenticated using (workspace_id in (select public.crm_my_workspaces()) and (shared or created_by = (select auth.uid())));
create policy "crm add" on public.crm_prompts for insert to authenticated with check (workspace_id in (select public.crm_my_workspaces()) and created_by = (select auth.uid()));
create policy "crm edit" on public.crm_prompts for update to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or (shared and workspace_id in (select public.crm_admin_workspaces()))))
  with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_prompts for delete to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or (shared and workspace_id in (select public.crm_admin_workspaces()))));

create policy "crm read" on public.crm_call_templates for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));
create policy "crm add" on public.crm_call_templates for insert to authenticated with check (workspace_id in (select public.crm_my_workspaces()) and created_by = (select auth.uid()));
create policy "crm edit" on public.crm_call_templates for update to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or workspace_id in (select public.crm_admin_workspaces()))) with check (workspace_id in (select public.crm_my_workspaces()));
create policy "crm delete" on public.crm_call_templates for delete to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or workspace_id in (select public.crm_admin_workspaces())));

create policy "crm read" on public.crm_activity_kinds for select to authenticated using (workspace_id in (select public.crm_my_workspaces()));
create policy "crm read" on public.crm_imports for select to authenticated
  using (workspace_id in (select public.crm_my_workspaces()) and (created_by = (select auth.uid()) or (status <> 'draft' and workspace_id in (select public.crm_admin_workspaces()))));
$part$);

-- (Who may see the CRM's project, among Kanbo's own tables: at the very end, so they're held for a moment only.)

-- ============================================================ 14. files

insert into storage.buckets (id, name, public, file_size_limit) values ('crm-files', 'crm-files', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;

/* The caller's level on a stored file: its record's. After a merge the path still names the old record, so the file's row decides. */
create or replace function public.crm_file_level(p_path text) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select public.crm_record_level(f.record_id) from public.crm_files f where f.path = p_path),
    (select public.crm_record_level(r.id) from public.crm_records r where r.id = public.crm_uuid(split_part(p_path, '/', 2)) and r.workspace_id = public.crm_uuid(split_part(p_path, '/', 1))), 0);
$$;
-- (Who may read, add and take away a file: section 17, with everything else of Kanbo's own.)

-- What's attached to an email, from choosing it until it's sent: <workspace>/<person>/<uuid>-<name>, its own person's and nobody
-- else's. The server sends it and takes it away.
insert into storage.buckets (id, name, public, file_size_limit) values ('crm-mail', 'crm-mail', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

-- ============================================================ 15. live updates

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach t in array array['crm_records', 'crm_entries', 'crm_notices', 'crm_comments', 'crm_notes', 'crm_files', 'crm_attributes', 'crm_objects', 'crm_lists', 'crm_views', 'crm_settings', 'crm_workflows'] loop
    if not exists (select 1 from pg_publication_tables p where p.pubname = 'supabase_realtime' and p.schemaname = 'public' and p.tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ============================================================ 15b. notices by email and push

/* A notice goes out by email and push too, after a short wait: one read meanwhile never does, and several go as one. What's
   put in Kanbo's queue (0048) is only which notice it is, never its words: those are read when it goes, if it may still go
   (crm_svc_notices_out). It's known there by its bundle, 'crm:<workspace>'. Its kind is one the queue has always taken, not a
   new 'crm': 0048, 0053 and 0054 each put the queue's own list of kinds back, and would refuse to run over a row outside it. */
create or replace function public.crm_trg_notice_out() returns trigger language plpgsql security definer set search_path = public as $$
declare way text; wait interval; due timestamptz; n integer;
begin
  if new.read_at is not null or to_regclass('public.notify_queue') is null then return null; end if;
  begin
    foreach way in array array['push', 'email'] loop
      wait := case way when 'push' then interval '2 minutes' else interval '10 minutes' end;
      -- it joins the ones already waiting to go soon; past 50 of them there's nothing more to tell
      select count(*), min(q.deliver_after) filter (where q.deliver_after between now() + interval '30 seconds' and now() + wait) into n, due
        from (select x.deliver_after from public.notify_queue x
               where x.user_id = new.user_id and x.bundle_key = 'crm:' || new.workspace_id and x.created_at > now() - interval '3 days'
                 and x.channel = way and x.sent_at is null and x.claimed_at is null and x.attempts < 5
               order by x.created_at desc limit 50) q;
      if n < 50 then
        -- (the title and line are only for a notify function from before the CRM, which would otherwise say "a task")
        insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, title, payload, deliver_after)
        values (new.user_id, way, 'comment', 'crm:' || new.id, 'crm:' || new.workspace_id, 'your CRM',
                jsonb_build_object('v', 1, 'line', 'There’s something new', 'url', '/crm/notifications', 'crm', jsonb_build_object('noticeId', new.id, 'workspaceId', new.workspace_id, 'kind', new.kind)),
                coalesce(due, now() + wait))
        on conflict do nothing;
      end if;
    end loop;
  exception when others then
    raise warning 'crm: a notice was kept but not queued to send (%)', sqlstate;     -- telling someone never stops the work it's about
  end;
  return null;
end; $$;
select pg_temp.crm_once('notices', $part$
drop trigger if exists crm_c_out on public.crm_notices;
create trigger crm_c_out after insert on public.crm_notices for each row execute function public.crm_trg_notice_out();
$part$);

/* What one person should still be told, with its words: of these notices, or of every one since p_since. Not one that's read,
   deleted or answered, or about something they can't open any more. A title of null: say only that there's something (an
   address this doesn't know, or a question still waiting for them about something they can't open). A comment is told as it
   reads now, and not to someone it no longer mentions.
   An array of {id, workspaceId, workspace, kind, title, body, link, actor, asks, at}, oldest first, 200 at most. */
create or replace function public.crm_svc_notices_out(p_user uuid, p_ids uuid[] default null, p_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare prev jsonb; res jsonb;
begin
  if p_user is null then return '[]'::jsonb; end if;
  prev := public.crm_ctx_open(p_user, 0, null);                 -- as them, with only what they have
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'workspaceId', n.workspace_id, 'workspace', w.name, 'kind', n.kind,
           'title', case when n.opens then n.title end, 'body', case when n.opens then coalesce(left(c.body, 200), n.body) else '' end, 'link', case when n.opens then n.path else '/crm/notifications' end,
           'actor', case when n.actor is null then '' else public.crm_person(n.actor) end, 'asks', coalesce(jsonb_typeof(n.act) = 'object', false), 'at', n.created_at) order by n.created_at, n.id), '[]'::jsonb) into res
    from (select x.*, x.action as act, p.path, public.crm_link_opens(x.workspace_id, p.path) as opens
            from public.crm_notices x
           cross join lateral (select case when x.link = '/crm/emails' and x.action ->> 'kind' = 'email_access' then x.link || '?open=' || (x.action ->> 'interactionId') else x.link end as path) p
           where x.user_id = p_user and x.read_at is null and case when p_ids is null then x.created_at > p_since else x.id = any (p_ids) end
             and x.workspace_id in (select public.crm_my_workspaces())
           order by x.created_at desc limit 200) n
    join public.workspaces w on w.id = n.workspace_id
    left join public.crm_comments c on n.kind in ('mention', 'reply') and c.id = public.crm_uuid(split_part(n.link, '#', 2))
   where (n.opens is distinct from false or (jsonb_typeof(n.act) = 'object' and n.act ->> 'kind' is distinct from 'email_access'))       -- (an email that's gone has nothing left to ask about)
     and coalesce(n.act ->> 'state', 'open') = 'open'
     and (n.kind <> 'mention' or c.id is null or p_user = any (c.mentions));
  perform public.crm_ctx_close(prev);
  return res;
end; $$;

/* Of these tasks, the CRM's own (in its project, or one of its past ones), and for each of these people whether it's kept from
   them: everyone on the team may read it, a guest never (section 13). For Kanbo's own emails, pushes and calendar feed, which
   are written by the server, where no policy stops them. A task that isn't the CRM's has no row. */
create or replace function public.crm_svc_tasks_for(p_users uuid[], p_tasks uuid[]) returns table (user_id uuid, task_id uuid, hidden boolean)
language sql stable security definer set search_path = public as $$
  with own as materialized (
    select t.id, t.workspace_id from public.tasks t join public.crm_settings s on s.workspace_id = t.workspace_id
     where t.id = any (p_tasks) and t.project_id = any ((s.past_project_ids || s.tasks_project_id)::text[])
  ), team as materialized (
    select u.id, w.workspace_id, public.crm_role_of(u.id, w.workspace_id) is null as kept
      from (select distinct x as id from unnest(p_users) x where x is not null) u, (select distinct o.workspace_id from own o) w
  )
  select m.id, o.id, m.kept from own o join team m on m.workspace_id = o.workspace_id;
$$;

-- ============================================================ 15b. CRM webhooks
-- record.created/updated/deleted, entry.added/updated/removed and note.created, sent by Kanbo's own webhooks (0046):
-- the same endpoints, secret, retries and log. A change is put in crm_webhook_queue as it's saved, one line for each
-- record, entry or note a save touched, and only while an endpoint of that workspace listens. The dispatcher passes
-- them on (crm_webhook_feed) to each endpoint whose viewer (who set its address, else who added it) can open what it's
-- about, and asks again just before every sending (crm_webhook_check). Ids only: no names and no values, ever.
-- A task about records is an ordinary Kanbo task, so task.created and the others are Kanbo's own.

select pg_temp.crm_once('webhooks', $part$
-- service only: which objects and lists an endpoint hears about. Empty: every one its viewer can open.
create table if not exists public.crm_webhook_filters (
  webhook_id   uuid primary key references public.webhooks (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  object_ids   uuid[] not null default '{}' check (cardinality(object_ids) <= 100),
  list_ids     uuid[] not null default '{}' check (cardinality(list_ids) <= 100),
  updated_at   timestamptz not null default now()
);
create index if not exists crm_webhook_filters_ws_idx on public.crm_webhook_filters (workspace_id);
-- service only: what has happened and hasn't been handed to the endpoints yet
create table if not exists public.crm_webhook_queue (
  id            bigint generated by default as identity primary key,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  tx            bigint not null,                 -- the save it was part of
  event         text not null check (event in ('record.created', 'record.updated', 'record.deleted', 'entry.added', 'entry.updated', 'entry.removed', 'note.created')),
  subject       uuid not null,                   -- the record, entry or note
  object_id     uuid not null,
  record_id     uuid not null,
  list_id       uuid,
  attribute_ids uuid[] not null default '{}',
  into_id       uuid,                            -- a record that went because it was merged into this one
  actor         uuid,
  source        text not null default 'person',
  at            timestamptz not null default clock_timestamp(),
  unique (tx, subject, event)
);
create index if not exists crm_webhook_queue_ws_idx on public.crm_webhook_queue (workspace_id, at);
do $$
declare t text; p record;
begin
  foreach t in array array['crm_webhook_filters', 'crm_webhook_queue'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop execute format('drop policy %I on public.%I', p.policyname, t); end loop;
  end loop;
end $$;
$part$);

create or replace function public.crm_webhook_names() returns text[] language sql immutable set search_path = public as $$
  select array['record.created', 'record.updated', 'record.deleted', 'entry.added', 'entry.updated', 'entry.removed', 'note.created'];
$$;
/* Whose eyes an endpoint has: whoever set its address (0058), else who added it. */
create or replace function public.crm_webhook_viewer(w public.webhooks) returns uuid language sql stable set search_path = public as $$
  select coalesce(public.crm_uuid(to_jsonb(w) ->> 'url_set_by'), w.created_by);
$$;

/* The CRM events this workspace's endpoints listen for, with a comma round each; '' when none do. Asked once in a
   transaction and remembered (kanbo.crm_webhooks), so a big import with nobody listening pays for one look. */
create or replace function public.crm_webhook_wanted(p_ws uuid) returns text
language plpgsql security definer set search_path = public as $$
declare k text := coalesce(current_setting('kanbo.crm_webhooks', true), ''); v text;
begin
  if left(k, 37) = p_ws::text || ':' then return substr(k, 38); end if;
  select ',' || string_agg(distinct e, ',') || ',' into v
    from public.webhooks w cross join lateral unnest(w.events) e where w.workspace_id = p_ws and w.active and e = any (public.crm_webhook_names());
  perform set_config('kanbo.crm_webhooks', p_ws::text || ':' || coalesce(v, ''), true);
  if v is not null then delete from public.crm_webhook_queue q where q.workspace_id = p_ws and q.at < now() - interval '14 days'; end if;
  return coalesce(v, '');
end; $$;

/* One thing that happened. Several values changed in one save are one event; values given while adding are part of the adding. */
create or replace function public.crm_webhook_put(p_ws uuid, p_event text, p_subject uuid, p_object uuid, p_record uuid, p_list uuid, p_attribute uuid, p_actor uuid, p_source text, p_into uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare wanted text := public.crm_webhook_wanted(p_ws); made text := case p_event when 'record.updated' then 'record.created' when 'entry.updated' then 'entry.added' end;
begin
  if wanted = '' then return; end if;
  -- (an endpoint that hears only of edits still mustn't hear a new record's first values as one)
  if position(',' || p_event || ',' in wanted) = 0
     and not (p_event = 'record.created' and position(',record.updated,' in wanted) > 0)
     and not (p_event = 'entry.added' and position(',entry.updated,' in wanted) > 0) then return; end if;
  if made is not null and exists (select 1 from public.crm_webhook_queue q where q.tx = txid_current() and q.subject = p_subject and q.event = made) then return; end if;
  insert into public.crm_webhook_queue as q (workspace_id, tx, event, subject, object_id, record_id, list_id, attribute_ids, into_id, actor, source)
  values (p_ws, txid_current(), p_event, p_subject, p_object, p_record, p_list, case when p_attribute is null or made is null then '{}' else array[p_attribute] end, p_into, p_actor, coalesce(p_source, 'person'))
  on conflict (tx, subject, event) do update set into_id = coalesce(excluded.into_id, q.into_id),
    attribute_ids = case when excluded.attribute_ids <@ q.attribute_ids then q.attribute_ids else q.attribute_ids || excluded.attribute_ids end;
  perform public.webhook_poke();
exception when others then
  raise warning 'CRM webhook skipped: %', sqlerrm;        -- never in the way of the save itself
end; $$;

create or replace function public.crm_trg_webhook_change() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.crm_webhook_wanted(new.workspace_id) = '' then return null; end if;
  perform public.crm_webhook_put(new.workspace_id,
    case new.kind when 'created' then 'record.created' when 'restored' then 'record.created' when 'deleted' then 'record.deleted' when 'entry_added' then 'entry.added' when 'entry_removed' then 'entry.removed'
      else case when new.entry_id is null then 'record.updated' else 'entry.updated' end end,
    coalesce(new.entry_id, new.record_id), new.object_id, new.record_id, new.list_id, new.attribute_id, new.actor, new.source);
  return null;
end; $$;

create or replace function public.crm_trg_webhook_note() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.crm_webhook_wanted(new.workspace_id) = '' then return null; end if;
  perform public.crm_webhook_put(new.workspace_id, 'note.created', new.id, r.object_id, r.id, null, null, coalesce(auth.uid(), new.created_by), public.crm_from()) from public.crm_records r where r.id = new.record_id;
  return null;
end; $$;
select pg_temp.crm_once('webhook triggers', $part$
create or replace trigger crm_w_change after insert on public.crm_changes for each row
  when (coalesce(current_setting('kanbo.crm_webhooks', true), '') <> new.workspace_id::text || ':') execute function public.crm_trg_webhook_change();
create or replace trigger crm_w_note after insert on public.crm_notes for each row
  when (new.record_id is not null and coalesce(current_setting('kanbo.crm_webhooks', true), '') <> new.workspace_id::text || ':') execute function public.crm_trg_webhook_note();
$part$);

/* May this person be told of it now? They can open its object (and its list), and it's still there, unless its going is the news. */
create or replace function public.crm_webhook_may(p_user uuid, p_ws uuid, p_event text, p jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.crm_objects o where o.id = (p ->> 'object_id')::uuid and o.workspace_id = p_ws and public.crm_level_of(p_user, p_ws, o.access) >= 1)
     and (p_event not like 'entry.%' or exists (select 1 from public.crm_lists l where l.id = (p ->> 'list_id')::uuid and l.workspace_id = p_ws and public.crm_level_of(p_user, p_ws, l.access) >= 1))
     and case when p_event in ('record.created', 'record.updated') then exists (select 1 from public.crm_records r where r.id = (p ->> 'id')::uuid)
              when p_event in ('entry.added', 'entry.updated') then exists (select 1 from public.crm_entries e where e.id = (p ->> 'id')::uuid)
              when p_event = 'note.created' then exists (select 1 from public.crm_notes n where n.id = (p ->> 'id')::uuid and n.record_id = (p ->> 'record_id')::uuid)
              else true end;
$$;

/* The dispatcher's: hand on up to p_limit of what's waiting, each to the endpoints that listen for it and whose viewer may
   know. At most 20,000 wait for one endpoint; what comes after that isn't kept. Returns how many lines were taken.
   Each is a delivery straight away: Kanbo's own events never queue behind an import, what's waiting is counted where it
   waits, and switching an endpoint off ends it with the rest. */
create or replace function public.crm_webhook_feed(p_limit integer default 500) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer; made bigint[];
begin
  if not exists (select 1 from public.crm_webhook_queue) then return 0; end if;
  with taken as (
    delete from public.crm_webhook_queue q where q.id in (select x.id from public.crm_webhook_queue x order by x.id limit greatest(1, least(coalesce(p_limit, 500), 5000)) for update skip locked)
    returning q.*
  ), hooks as materialized (
    select w.id, w.workspace_id, w.events, w.created_at, public.crm_webhook_viewer(w) as viewer, coalesce(f.object_ids, '{}') as object_ids, coalesce(f.list_ids, '{}') as list_ids
      from public.webhooks w left join public.crm_webhook_filters f on f.webhook_id = w.id
     where w.active and w.workspace_id in (select t.workspace_id from taken t) and w.events && public.crm_webhook_names()
       and (select count(*) from (select 1 from public.webhook_deliveries d where d.webhook_id = w.id and d.state = 'pending' limit 20000) c) < 20000
  ), objects as materialized (       -- (each question of access asked once, however many records)
    select h.id as hook, o.id from hooks h join public.crm_objects o on o.workspace_id = h.workspace_id
     where o.id in (select t.object_id from taken t) and public.crm_level_of(h.viewer, h.workspace_id, o.access) >= 1
  ), lists as materialized (
    select h.id as hook, l.id from hooks h join public.crm_lists l on l.workspace_id = h.workspace_id
     where l.id in (select t.list_id from taken t) and public.crm_level_of(h.viewer, h.workspace_id, l.access) >= 1
  ), put as (
    insert into public.webhook_outbox (workspace_id, webhook_id, event, resource_id, payload, created_at, processed_at)
    select t.workspace_id, h.id, t.event, t.subject::text, jsonb_build_object('crm', jsonb_strip_nulls(jsonb_build_object('id', t.subject, 'object_id', t.object_id, 'record_id', t.record_id, 'list_id', t.list_id,
             'attribute_ids', case when t.event like '%.updated' then to_jsonb(t.attribute_ids) end, 'into_id', t.into_id, 'actor', t.actor, 'source', t.source))), t.at, now()
      from taken t join hooks h on h.workspace_id = t.workspace_id and t.event = any (h.events) and h.created_at <= t.at
      join objects o on o.hook = h.id and o.id = t.object_id
     where case when t.list_id is null then h.object_ids = '{}' or t.object_id = any (h.object_ids)
                else (h.list_ids = '{}' or t.list_id = any (h.list_ids)) and exists (select 1 from lists l where l.hook = h.id and l.id = t.list_id) end
     order by t.id returning id
  )
  select (select count(*) from taken), array(select p.id from put p) into n, made;
  -- (due from when it happened, so an endpoint is told in that order)
  insert into public.webhook_deliveries (webhook_id, outbox_id, event, next_attempt_at)
  select o.webhook_id, o.id, o.event, least(o.created_at, now()) from public.webhook_outbox o where o.id = any (made) order by o.id;
  return n;
end; $$;

/* The dispatcher's: of these deliveries, about to be sent, the ones that may still go. What the CRM event is about may have
   been closed to its viewer, or deleted, since: that delivery ends here, without counting against the endpoint. */
create or replace function public.crm_webhook_check(p_deliveries uuid[]) returns setof uuid
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  if cardinality(coalesce(p_deliveries, '{}')) > 1000 then perform public.crm_fail('CRM_LIMIT', 'Check up to 1,000 deliveries at a time.'); end if;
  for d in select x.id, x.event, w.workspace_id, public.crm_webhook_viewer(w) as viewer, o.payload
             from public.webhook_deliveries x join public.webhooks w on w.id = x.webhook_id join public.webhook_outbox o on o.id = x.outbox_id where x.id = any (p_deliveries) loop
    if d.workspace_id is null or not (d.event = any (public.crm_webhook_names())) or public.crm_webhook_may(d.viewer, d.workspace_id, d.event, d.payload -> 'crm') then return next d.id;
    else update public.webhook_deliveries x set state = 'failed', error = 'not sent: no longer visible', next_attempt_at = null, lease_until = null, updated_at = now() where x.id = d.id; end if;
  end loop;
end; $$;

/* Add an endpoint, or change one of yours, with its filters: {id?, url, description, events, active, objectIds, listIds}. What isn't given
   stays as it is. Answers as list_webhooks() does, with object_ids and list_ids; a new one's secret is in the answer, once. */
create or replace function public.crm_save_webhook(p_ws uuid, p_webhook jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_webhook); wid uuid := public.crm_uuid(q ->> 'id'); res jsonb; w public.webhooks; f public.crm_webhook_filters; objs uuid[]; lsts uuid[];
        evs text[] := case when jsonb_typeof(q -> 'events') = 'array' then public.crm_texts(q -> 'events') end;
begin
  perform public.crm_gate(p_ws);
  if wid is null then
    res := public.create_webhook(p_ws, q ->> 'url', evs, q ->> 'description');
    wid := (res ->> 'id')::uuid;
  else
    select x.* into w from public.webhooks x where x.id = wid and x.workspace_id = p_ws for update;
    if not found or not public.webhook_can_manage(w) then perform public.crm_fail('CRM_NOT_FOUND', 'That endpoint isn’t here any more.'); end if;
    res := public.update_webhook(wid, q ->> 'url', evs, (q ->> 'active')::boolean, q ->> 'description');
  end if;
  select x.* into f from public.crm_webhook_filters x where x.webhook_id = wid;
  objs := case when q ? 'object_ids' then array(select distinct x from unnest(public.crm_ids(q -> 'object_ids')) x order by x) else coalesce(f.object_ids, '{}') end;
  lsts := case when q ? 'list_ids' then array(select distinct x from unnest(public.crm_ids(q -> 'list_ids')) x order by x) else coalesce(f.list_ids, '{}') end;
  if greatest(cardinality(objs), cardinality(lsts)) > 100 then perform public.crm_fail('CRM_LIMIT', 'Choose up to 100 objects and 100 lists, or leave it at all of them.'); end if;
  -- (one that was there already may be kept, whatever has happened to it since: dropping it could turn "only this" into "all")
  if exists (select 1 from unnest(objs) x where not (x = any (coalesce(f.object_ids, '{}'))) and not exists (select 1 from public.crm_objects o where o.id = x and o.workspace_id = p_ws and public.crm_level(p_ws, o.access) >= 1)) then
    perform public.crm_fail('CRM_NOT_FOUND', 'One of those objects isn’t here any more.');
  end if;
  if exists (select 1 from unnest(lsts) x where not (x = any (coalesce(f.list_ids, '{}'))) and not exists (select 1 from public.crm_lists l where l.id = x and l.workspace_id = p_ws and public.crm_list_level(l.id) >= 1)) then
    perform public.crm_fail('CRM_NOT_FOUND', 'One of those lists isn’t here any more.');
  end if;
  if objs = '{}' and lsts = '{}' then delete from public.crm_webhook_filters x where x.webhook_id = wid;
  else
    insert into public.crm_webhook_filters (webhook_id, workspace_id, object_ids, list_ids) values (wid, p_ws, objs, lsts)
    on conflict (webhook_id) do update set object_ids = excluded.object_ids, list_ids = excluded.list_ids, updated_at = now();
  end if;
  return res || jsonb_build_object('object_ids', to_jsonb(objs), 'list_ids', to_jsonb(lsts));
end; $$;
/* The filters of the endpoints there you manage: [{webhook_id, object_ids, list_ids}]. One that isn't in it hears of everything, or isn't yours. */
create or replace function public.crm_webhook_filters_of(p_ws uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  return coalesce((select jsonb_agg(jsonb_build_object('webhook_id', f.webhook_id, 'object_ids', to_jsonb(f.object_ids), 'list_ids', to_jsonb(f.list_ids)) order by f.webhook_id)
    from public.crm_webhook_filters f join public.webhooks w on w.id = f.webhook_id where f.workspace_id = p_ws and public.webhook_can_manage(w)), '[]'::jsonb);
end; $$;

-- Finding words in the middle of notes, calls and titles quickly needs pg_trgm, which Supabase has. Without it the search still
-- works, only slower. (The undo leaves the extension: something else may use it.)
do $$
declare ns text; r record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm') then execute format('create extension if not exists %I with schema extensions', 'pg_trgm'); end if;
  select n.nspname into ns from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm';
  for r in select * from (values ('crm_notes', 'title'), ('crm_notes', 'text'), ('crm_calls', 'title'), ('crm_calls', 'notes'), ('crm_calls', 'summary'), ('crm_calls', 'transcript'), ('crm_interactions', 'title')) x(t, c) loop
    -- (asking for one that's there already would still make everybody writing to its table wait)
    if to_regclass(format('public.%I', r.t || '_' || r.c || '_words')) is null then execute format('create index %I on public.%I using gin (%I %I.gin_trgm_ops)', r.t || '_' || r.c || '_words', r.t, r.c, ns); end if;
  end loop;
exception when others then
  raise notice 'Word search will be slower: pg_trgm isn''t available (%).', sqlerrm;
end $$;

-- ============================================================ 15d. imports, duplicates, opt-outs, handing over, forgetting

/* While this is on, what's saved tells nobody and starts nothing: no notices, no workflow events, none of Kanbo's own
   "assigned to you" (0047's switch for the bin). Who did it, and what they may do, stays as it was. */
create or replace function public.crm_ctx_quiet() returns jsonb language plpgsql set search_path = public as $$
declare prev jsonb := jsonb_build_object('ctx', coalesce(current_setting('kanbo.crm_ctx', true), ''), 'restoring', coalesce(current_setting('kanbo.restoring', true), ''));
begin
  perform set_config('kanbo.crm_ctx', (public.crm_ctx() || '{"quiet": true}'::jsonb)::text, true);
  perform set_config('kanbo.restoring', 'on', true);
  return prev;
end; $$;
create or replace function public.crm_ctx_loud(p_prev jsonb) returns void language plpgsql set search_path = public as $$
begin
  perform set_config('kanbo.crm_ctx', p_prev ->> 'ctx', true);
  perform set_config('kanbo.restoring', p_prev ->> 'restoring', true);
end; $$;

-- ---------- what an object asks and is called by ----------
/* What New record asks, as it's kept: attributes this object or list has now and a person can fill in, once each, 200 at most (as many as there can be).
   A required one is never hidden. */
create or replace function public.crm_clean_form(p_object uuid, p_list uuid, p_form jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out_ jsonb;
begin
  if p_form is null or jsonb_typeof(p_form) = 'null' then return null; end if;
  if jsonb_typeof(p_form) <> 'object' or jsonb_typeof(p_form -> 'attrs') is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'That form can’t be saved.'); end if;
  if jsonb_array_length(p_form -> 'attrs') > 200 then perform public.crm_fail('CRM_LIMIT', 'A form can have up to 200 fields.'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id) || case when q.hidden and not q.required then '{"hidden": true}'::jsonb else '{}'::jsonb end order by q.n), '[]'::jsonb) into out_ from (
    select a.id, a.required, min(f.n) as n, bool_or(f.x -> 'hidden' = 'true'::jsonb) as hidden
      from jsonb_array_elements(p_form -> 'attrs') with ordinality f(x, n) join public.crm_attributes a on a.id = public.crm_uuid(f.x ->> 'id')
     where a.object_id is not distinct from p_object and a.list_id is not distinct from p_list and not a.archived and not public.crm_computed(a.type) group by a.id) q;
  return jsonb_build_object('attrs', out_);
end; $$;

/* May this attribute be what an object's records are called by, or hold their picture? */
create or replace function public.crm_names_it(a public.crm_attributes) returns boolean language sql immutable set search_path = public as $$
  select a.type in ('text', 'email', 'domain', 'select') and not a.multi and not a.archived;
$$;
create or replace function public.crm_pictures_it(a public.crm_attributes) returns boolean language sql immutable set search_path = public as $$
  select a.type = 'url' and not a.archived;
$$;

/* Work out every record's name again: what they're called by has changed. Not an edit, so no history and no workflows, but
   open tables see it move. */
create or replace function public.crm_rename_records(p_object uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare o public.crm_objects; attrs public.crm_attributes[]; n integer;
begin
  select x.* into o from public.crm_objects x where x.id = p_object;
  select coalesce(array_agg(a order by a.position, a.id), '{}') into attrs from public.crm_attributes a where a.object_id = p_object;
  update public.crm_records r set name = q.name, updated_at = clock_timestamp()
    from (select x.id, public.crm_label(attrs, x."values", o.name_attribute) as name from public.crm_records x where x.object_id = p_object) q
   where r.id = q.id and r.name is distinct from q.name;
  get diagnostics n = row_count;
  if n > 0 then
    update public.crm_search_index s set name = public.crm_fold(r.name) from public.crm_records r where r.id = s.record_id and s.object_id = p_object and s.name is distinct from public.crm_fold(r.name);
  end if;
  return n;
end; $$;

/* An attribute changed or went: the forms that ask for it, and the object named or pictured by it, follow. */
create or replace function public.crm_follow_attribute(p_object uuid, p_list uuid, p_attribute uuid, p_options_changed boolean) returns void
language plpgsql security definer set search_path = public as $$
declare a public.crm_attributes; o public.crm_objects;
begin
  select x.* into a from public.crm_attributes x where x.id = p_attribute;
  if a.id is null or a.archived then
    update public.crm_objects x set form = public.crm_clean_form(x.id, null, x.form) where x.id = p_object and x.form -> 'attrs' @> jsonb_build_array(jsonb_build_object('id', p_attribute));
    update public.crm_lists x set form = public.crm_clean_form(null, x.id, x.form) where x.id = p_list and x.form -> 'attrs' @> jsonb_build_array(jsonb_build_object('id', p_attribute));
  end if;
  if p_object is null then return; end if;
  select x.* into o from public.crm_objects x where x.id = p_object;
  if o.picture_attribute = p_attribute and (a.id is null or not public.crm_pictures_it(a)) then update public.crm_objects x set picture_attribute = null where x.id = p_object; end if;
  if o.name_attribute = p_attribute then
    if a.id is null or not public.crm_names_it(a) then
      update public.crm_objects x set name_attribute = null where x.id = p_object;
      perform public.crm_rename_records(p_object);
    elsif p_options_changed and a.type = 'select' then perform public.crm_rename_records(p_object); end if;
  end if;
end; $$;

-- ---------- imports ----------
/* {id?, kind, name, objectId, listId, status, plan, counts}: your own, kept as you go. It only moves on: draft, running, done. */
create or replace function public.crm_save_import(p_ws uuid, p_import jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_import); i public.crm_imports; fresh boolean; s text; x uuid; steps text[] := array['draft', 'running', 'done'];
begin
  perform public.crm_gate(p_ws);
  if auth.uid() is null then perform public.crm_fail('CRM_FORBIDDEN', 'An import belongs to a person.'); end if;
  fresh := nullif(q ->> 'id', '') is null;
  if fresh then
    if (select count(*) from public.crm_imports y where y.workspace_id = p_ws and y.created_by = auth.uid() and y.status = 'draft') >= 50 then
      perform public.crm_fail('CRM_LIMIT', 'You have 50 unfinished imports. Delete one first.');
    end if;
    i.id := gen_random_uuid(); i.workspace_id := p_ws; i.kind := 'records'; i.name := ''; i.status := 'draft'; i.counts := '{}'; i.made := '{}'; i.created_by := auth.uid(); i.created_at := clock_timestamp();
    if q ? 'kind' then i.kind := q ->> 'kind'; end if;
    if i.kind is null or i.kind not in ('records', 'notes', 'tasks') then perform public.crm_fail('CRM_INVALID', 'Choose what the file holds: records, notes or tasks.'); end if;
  else
    select y.* into i from public.crm_imports y where y.id = public.crm_uuid(q ->> 'id') and y.workspace_id = p_ws for update;
    if not found or (i.created_by is distinct from auth.uid() and (i.status = 'draft' or not public.crm_admin(p_ws))) then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
    if i.created_by is distinct from auth.uid() then perform public.crm_fail('CRM_FORBIDDEN', 'That import is someone else’s.'); end if;
    if i.status = 'undone' then perform public.crm_fail('CRM_INVALID', 'What this import added has been deleted. Start a new one.'); end if;
  end if;
  if q ? 'status' then
    s := q ->> 'status';
    if s is null or not (s = any (steps)) then perform public.crm_fail('CRM_INVALID', 'An import is a draft, running or done.'); end if;
    if array_position(steps, s) < array_position(steps, i.status) then perform public.crm_fail('CRM_INVALID', 'This import has already started.'); end if;
    if s = 'done' and i.status <> 'done' then i.finished_at := clock_timestamp(); end if;
    i.status := s;
  end if;
  if q ? 'name' then i.name := left(btrim(regexp_replace(coalesce(q ->> 'name', ''), '[[:space:]]+', ' ', 'g')), 200); end if;
  if q ? 'object_id' then
    x := public.crm_uuid(q ->> 'object_id');
    if nullif(q ->> 'object_id', '') is not null and (x is null or not exists (select 1 from public.crm_objects o where o.id = x and o.workspace_id = p_ws and public.crm_object_level(o.id) >= 1)) then
      perform public.crm_fail('CRM_NOT_FOUND', 'That kind of record isn’t here any more.');
    end if;
    i.object_id := x;
  end if;
  if q ? 'list_id' then
    x := public.crm_uuid(q ->> 'list_id');
    if nullif(q ->> 'list_id', '') is not null and (x is null or not exists (select 1 from public.crm_lists l where l.id = x and l.workspace_id = p_ws and public.crm_list_level(l.id) >= 1)) then
      perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.');
    end if;
    i.list_id := x;
  end if;
  if q ? 'plan' then
    i.plan := nullif(q -> 'plan', 'null'::jsonb);
    if pg_column_size(i.plan) > 262144 then perform public.crm_fail('CRM_LIMIT', 'This import’s settings are too long to keep.'); end if;
  end if;
  if q ? 'counts' then          -- whole numbers, and only the five it has
    i.counts := (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(q -> 'counts') = 'object' then q -> 'counts' else '{}'::jsonb end) e
                  where e.key in ('rows', 'created', 'updated', 'skipped', 'failed') and jsonb_typeof(e.value) = 'number' and e.value::text ~ '^[0-9]{1,9}$');
  end if;
  if fresh then insert into public.crm_imports select (i).*;
  else update public.crm_imports y set name = i.name, object_id = i.object_id, list_id = i.list_id, status = i.status, plan = i.plan, counts = i.counts, finished_at = i.finished_at where y.id = i.id; end if;
  return to_jsonb(i);
end; $$;

create or replace function public.crm_delete_import(p_ws uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i public.crm_imports;
begin
  perform public.crm_gate(p_ws);
  select y.* into i from public.crm_imports y where y.id = p_id and y.workspace_id = p_ws for update;
  if not found or (i.created_by is distinct from auth.uid() and (i.status = 'draft' or not public.crm_admin(p_ws))) then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
  if i.created_by is distinct from auth.uid() then perform public.crm_fail('CRM_FORBIDDEN', 'That import is someone else’s.'); end if;
  if i.status <> 'draft' then perform public.crm_fail('CRM_INVALID', 'Only a draft can be deleted.'); end if;
  delete from public.crm_imports y where y.id = p_id;
end; $$;

/* The caller's own import, still going: what it makes is written down against it. */
create or replace function public.crm_running_import(p_ws uuid, p_import uuid, p_kind text) returns void
language plpgsql security definer set search_path = public as $$
declare i public.crm_imports;
begin
  select y.* into i from public.crm_imports y where y.id = p_import and y.workspace_id = p_ws and y.created_by = auth.uid() for update;
  if not found or i.kind <> p_kind then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
  if i.status not in ('draft', 'running') then perform public.crm_fail('CRM_INVALID', 'This import is over. Start a new one.'); end if;
  if i.status = 'draft' then update public.crm_imports y set status = 'running' where y.id = p_import; end if;
end; $$;

/* Notes {recordId, title, text, at?, authorId?} or tasks {recordIds, title, dueDate?, done?, assigneeId?, at?, authorId?},
   each row on its own. Nobody is told and no workflow starts. Only an admin's rows can be in someone else's name. */
create or replace function public.crm_import_activity(p_ws uuid, p_import uuid, p_kind text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare rw jsonb; i integer; q jsonb; ids uuid[]; who uuid; made timestamptz; nid uuid; got jsonb; out_rows jsonb[] := '{}'; msg text; prev jsonb; boss boolean; added integer := 0;
begin
  perform public.crm_gate(p_ws);
  if p_kind is null or p_kind not in ('notes', 'tasks') then perform public.crm_fail('CRM_INVALID', 'Choose notes or tasks.'); end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then perform public.crm_fail('CRM_INVALID', 'There’s nothing to save.'); end if;
  if jsonb_array_length(p_rows) > 200 then perform public.crm_fail('CRM_LIMIT', 'Send up to 200 rows at a time.'); end if;
  perform public.crm_lock(p_ws);
  perform public.crm_running_import(p_ws, p_import, p_kind);
  boss := public.crm_admin(p_ws);
  prev := public.crm_ctx_quiet();
  for rw, i in select e.v, (e.n - 1)::integer from jsonb_array_elements(p_rows) with ordinality e(v, n) loop
    begin
      q := public.crm_snake(rw);
      ids := case when p_kind = 'notes' then array_remove(array[public.crm_uuid(q ->> 'record_id')], null) else array(select distinct y from unnest(public.crm_ids(q -> 'record_ids')) y) end;
      if cardinality(ids) > 100 then perform public.crm_fail('CRM_LIMIT', 'Link a task to up to 100 records.'); end if;
      if (p_kind = 'notes' and cardinality(ids) = 0) or (p_kind = 'tasks' and jsonb_typeof(q -> 'record_ids') = 'array' and jsonb_array_length(q -> 'record_ids') > 0 and cardinality(ids) = 0)
         or cardinality(public.crm_allowed(p_ws, ids, 1)) < cardinality(ids) then perform public.crm_fail('CRM_NOT_FOUND', 'The record this row is about isn’t here.'); end if;
      if cardinality(public.crm_allowed(p_ws, ids, 2)) < cardinality(ids) then perform public.crm_fail('CRM_FORBIDDEN', 'You can see this record but not add to it.'); end if;
      who := auth.uid();
      if boss and nullif(q ->> 'author_id', '') is not null then
        who := public.crm_uuid(q ->> 'author_id');
        if public.crm_role_of(who, p_ws) is null then perform public.crm_fail('CRM_INVALID', 'The person who wrote this isn’t in this workspace’s team.'); end if;
      end if;
      made := clock_timestamp();
      if nullif(btrim(q ->> 'at'), '') is not null then
        if public.crm_iso(q ->> 'at') is null then perform public.crm_fail('CRM_INVALID', 'The date can’t be read. Write it like 2026-04-03.'); end if;
        made := public.crm_iso(q ->> 'at')::timestamptz;
        if made > now() + interval '1 minute' then perform public.crm_fail('CRM_INVALID', 'The date is in the future.'); end if;
        if made < '1970-01-01' then perform public.crm_fail('CRM_INVALID', 'The date is too long ago.'); end if;
      end if;
      if p_kind = 'notes' then
        if btrim(coalesce(q ->> 'title', '')) = '' and btrim(coalesce(q ->> 'text', '')) = '' then perform public.crm_fail('CRM_REQUIRED', 'This note is empty.'); end if;
        if length(q ->> 'text') > 500000 then perform public.crm_fail('CRM_LIMIT', 'This note is too long.'); end if;
        nid := gen_random_uuid();
        insert into public.crm_notes (id, workspace_id, record_id, title, body, text, created_by, created_at, updated_at)
        values (nid, p_ws, ids[1], left(btrim(regexp_replace(coalesce(q ->> 'title', ''), '[[:space:]]+', ' ', 'g')), 500), null, coalesce(q ->> 'text', ''), who, made, made);
      else
        got := public.crm_save_task(p_ws, jsonb_strip_nulls(jsonb_build_object('title', q -> 'title', 'done', q -> 'done', 'due_date', q -> 'due_date', 'assignee_id', q -> 'assignee_id', 'record_ids', to_jsonb(ids))));
        nid := (got ->> 'id')::uuid;
        update public.tasks t set created_at = made, user_id = coalesce(who, t.user_id), completed_at = case when t.status = 'done' then made::date end where t.id = nid;
      end if;
      insert into public.crm_import_items (import_id, what, ref_id, workspace_id) values (p_import, case p_kind when 'notes' then 'note' else 'task' end, nid, p_ws);
      added := added + 1;
      out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', nid, 'outcome', 'created'));
    exception when others then
      get stacked diagnostics msg = message_text;
      out_rows := array_append(out_rows, jsonb_build_object('row', i, 'id', null, 'outcome', 'failed', 'error', case when msg like 'CRM\_%' then regexp_replace(msg, '^CRM_[A-Z]+ ', '') else 'Kanbo couldn’t save this row.' end));
    end;
  end loop;
  perform public.crm_ctx_loud(prev);
  if added > 0 then update public.crm_imports y set made = y.made || jsonb_build_object(p_kind, added + coalesce((y.made ->> p_kind)::integer, 0)) where y.id = p_import; end if;
  return to_jsonb(out_rows);
end; $$;

/* Has anybody touched what an import made since? A record: changed by a person (another import too), or with a note, comment,
   file, call, task, activity, email or sequence of its own. A note or a task: edited, or something added to it. Losing a link
   because the record at the other end went (this undo's own doing, or another's) isn't a change to this one; nor is a link
   a later import gave it, once that has gone again. */
create or replace function public.crm_untouched(it public.crm_import_items, p_done timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select case it.what
    when 'note' then exists (select 1 from public.crm_notes n where n.id = it.ref_id and n.updated_at <= it.at)
    when 'task' then exists (select 1 from public.tasks t where t.id = it.ref_id and t.updated_at <= it.at) and not exists (select 1 from public.comments c where c.task_id = it.ref_id)
                     and not exists (select 1 from public.tasks t where t.parent_id = it.ref_id) and not exists (select 1 from public.subtasks c where c.task_id = it.ref_id)
                     and not exists (select 1 from public.attachments f where f.task_id = it.ref_id) and not exists (select 1 from public.approvals p where p.task_id = it.ref_id)
                     and not exists (select 1 from public.kudos k where k.task_id = it.ref_id)
    else not exists (select 1 from public.crm_changes h where h.record_id = it.ref_id and h.actor is not null and (h.source <> 'import' or h.at > p_done)
                       and not (h.kind = 'value' and h.entry_id is null and h.source in ('system', 'import') and exists (select 1 from public.crm_attributes a where a.id = h.attribute_id and a.type = 'record')
                                and (h.source = 'system' or not exists (select 1 from public.crm_records r where r.id = it.ref_id and r."values" ? h.attribute_id::text))))
     and not exists (select 1 from public.crm_outbox o where o.record_id = it.ref_id)
     and not exists (select 1 from public.crm_notes n where n.record_id = it.ref_id or n.linked_ids @> array[it.ref_id])
     and not exists (select 1 from public.crm_comments c where c.record_id = it.ref_id)
     and not exists (select 1 from public.crm_files f where f.record_id = it.ref_id)
     and not exists (select 1 from public.crm_calls c where c.record_ids @> array[it.ref_id])
     and not exists (select 1 from public.crm_task_links l where l.record_id = it.ref_id)
     and not exists (select 1 from public.crm_enrollments e where e.record_id = it.ref_id)
     and not exists (select 1 from public.crm_interaction_records l join public.crm_interactions x on x.id = l.interaction_id where l.record_id = it.ref_id and x.external_id is null) end;
$$;

/* Of these things an import made, the ones its undo takes: nobody has touched them since, and they're the asker's to delete. */
create or replace function public.crm_undoable(i public.crm_imports, p_ids uuid[]) returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare go uuid[] := array(select x.ref_id from public.crm_import_items x where x.import_id = i.id and x.ref_id = any (p_ids) and not x.kept and public.crm_untouched(x, i.finished_at)
                  and case x.what when 'record' then true
                                  when 'note' then public.crm_record_level((select n.record_id from public.crm_notes n where n.id = x.ref_id)) >= 2
                                  else (select public.crm_project_ok(i.workspace_id, t.project_id, 3) and (public.crm_admin(i.workspace_id) or t.user_id = auth.uid()) from public.tasks t where t.id = x.ref_id) end);
begin
  return case when i.kind = 'records' then public.crm_allowed(i.workspace_id, go, 2) else go end;
end; $$;

/* What crm_undo_import would do now, for the question before it: how many go and how many stay; how many other records (of each
   kind the asker can open) and lists' entries are linked to those that go, which stay without the link; and how many emails and
   meetings are with nobody else here, so go with them. It changes nothing. */
create or replace function public.crm_undo_look(i public.crm_imports) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare go uuid[]; here uuid[] := array(select x.ref_id from public.crm_import_items x where x.import_id = i.id and case x.what
    when 'record' then exists (select 1 from public.crm_records r where r.id = x.ref_id) when 'note' then exists (select 1 from public.crm_notes n where n.id = x.ref_id)
    else exists (select 1 from public.tasks t where t.id = x.ref_id) end);
begin
  go := public.crm_undoable(i, here);
  return (with g as materialized (select u.id from unnest(go) u(id) where i.kind = 'records'),
    a as (select b.id::text as id, b.object_id, b.list_id from public.crm_attributes b where b.workspace_id = i.workspace_id and b.type = 'record'
             and (b.object_id in (select public.crm_readable_objects()) or b.list_id in (select public.crm_readable_lists())))
    select jsonb_build_object('removed', cardinality(go), 'kept', cardinality(here) - cardinality(go),
      'linked', coalesce((select jsonb_agg(jsonb_build_object('object_id', q.object_id, 'count', q.n) order by q.n desc, q.object_id) from (
         select r.object_id, count(distinct r.id) as n from a join public.crm_records r on r.object_id = a.object_id and r."values" ? a.id cross join lateral unnest(public.crm_ids(r."values" -> a.id)) y(id)
          where y.id in (select g.id from g) and r.id not in (select g.id from g) group by r.object_id) q), '[]'),
      'entries', (select count(distinct e.id) from a join public.crm_entries e on e.list_id = a.list_id and e."values" ? a.id cross join lateral unnest(public.crm_ids(e."values" -> a.id)) y(id)
          where y.id in (select g.id from g) and e.record_id not in (select g.id from g)),
      'activity', (select count(*) from (select l.interaction_id as id, count(*) as n from public.crm_interaction_records l join g on g.id = l.record_id group by 1) x
          where x.n = (select count(*) from public.crm_interaction_records l where l.interaction_id = x.id))));
end; $$;

/* Delete what an import made and nobody has touched since; what it updated stays as it is. 500 at a time: again while left is
   over 0. "kept" is all that's stayed so far. (Where everything has to stay it goes on for a couple of seconds at a time.)
   p_look: only says what it would do. */
create or replace function public.crm_undo_import(p_ws uuid, p_id uuid, p_look boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i public.crm_imports; go uuid[]; all_ uuid[]; done_ integer := 0; left_ integer; stop_ timestamptz := clock_timestamp() + interval '2 seconds'; look boolean := coalesce(p_look, false);
begin
  perform public.crm_gate(p_ws);
  if not look then perform public.crm_lock(p_ws); end if;
  select y.* into i from public.crm_imports y where y.id = p_id and y.workspace_id = p_ws for update;
  if not found or (i.created_by is distinct from auth.uid() and (i.status = 'draft' or not public.crm_admin(p_ws))) then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
  if i.status = 'undone' then return jsonb_build_object('removed', 0, 'kept', (select count(*) from public.crm_import_items x where x.import_id = p_id and x.kept), 'left', 0); end if;
  if i.status = 'draft' then perform public.crm_fail('CRM_INVALID', 'This import hasn’t added anything yet.'); end if;
  if coalesce(i.finished_at, i.created_at) < now() - interval '90 days' then perform public.crm_fail('CRM_INVALID', 'This import is over 90 days old, so it can’t be undone.'); end if;
  if i.status = 'running' then                        -- one that stopped half-way: nothing more goes in once this has begun
    i.finished_at := clock_timestamp();
    if not look then update public.crm_imports y set status = 'done', finished_at = i.finished_at where y.id = p_id; end if;
  end if;
  if look then return public.crm_undo_look(i); end if;
  loop
    all_ := array(select x.ref_id from public.crm_import_items x where x.import_id = p_id and not x.kept order by x.ref_id limit 500);
    exit when cardinality(all_) = 0;
    go := public.crm_undoable(i, all_);
    if i.kind = 'records' then perform public.crm_delete_records(p_ws, go);
    elsif i.kind = 'notes' then delete from public.crm_notes n where n.id = any (go) and n.workspace_id = p_ws;
    else delete from public.tasks t where t.id = any (go) and t.workspace_id = p_ws; end if;
    done_ := done_ + cardinality(go);
    -- (what someone had already deleted is neither)
    delete from public.crm_import_items x where x.import_id = p_id and x.ref_id = any (all_) and (x.ref_id = any (go) or not case x.what
      when 'record' then exists (select 1 from public.crm_records r where r.id = x.ref_id) when 'note' then exists (select 1 from public.crm_notes n where n.id = x.ref_id)
      else exists (select 1 from public.tasks t where t.id = x.ref_id) end);
    update public.crm_import_items x set kept = true where x.import_id = p_id and x.ref_id = any (all_);
    exit when done_ > 0 or clock_timestamp() > stop_;
  end loop;
  select count(*) into left_ from public.crm_import_items x where x.import_id = p_id and not x.kept;
  if left_ = 0 then update public.crm_imports y set status = 'undone', undone_at = clock_timestamp() where y.id = p_id; end if;
  return jsonb_build_object('removed', done_, 'kept', (select count(*) from public.crm_import_items x where x.import_id = p_id and x.kept), 'left', left_);
end; $$;

-- ---------- duplicates ----------
/* Records that look like the same one: [{a, b, why, value}]. The same email address, website or phone number, or the same
   name, whatever its case, accents, punctuation and company endings (crm_bare). a is the older; with p_record, a is that one. */
create or replace function public.crm_find_duplicates(p_ws uuid, p_object uuid, p_record uuid default null, p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare n integer := least(greatest(coalesce(p_limit, 100), 1), 500);
begin
  perform public.crm_gate(p_ws);
  if not exists (select 1 from public.crm_objects o where o.id = p_object and o.workspace_id = p_ws) or public.crm_object_level(p_object) < 1 then perform public.crm_fail('CRM_NOT_FOUND', 'That kind of record isn’t here any more.'); end if;
  if p_record is not null then
    if not exists (select 1 from public.crm_records r where r.id = p_record and r.object_id = p_object) then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
    -- one record: straight from the indexes
    return coalesce((select jsonb_agg(jsonb_build_object('a', p_record, 'b', q.b, 'why', q.why, 'value', q.value) order by q.k, q.b) from (
      select distinct on (z.b) z.b, z.why, z.value, z.k from (
        select r.id as b, a.type as why, v.x as value, case a.type when 'email' then 1 when 'domain' then 2 else 3 end as k
          from public.crm_records me join public.crm_attributes a on a.object_id = p_object and a.type in ('email', 'domain', 'phone') and not a.archived
          cross join lateral unnest(public.crm_texts(me."values" -> a.id::text)) v(x)
          join public.crm_attributes a2 on a2.object_id = p_object and a2.type = a.type and not a2.archived
          join public.crm_records r on r."values" @> jsonb_build_object(a2.id::text, case when a2.multi then jsonb_build_array(v.x) else to_jsonb(v.x) end)
         where me.id = p_record and r.object_id = p_object and r.id <> p_record and not (a.type = 'domain' and public.crm_public_domain(v.x))
        union all
        select s.record_id, 'name', r.name, 4 from public.crm_search_index me join public.crm_search_index s on s.object_id = me.object_id and s.bare = me.bare and s.record_id <> me.record_id
          join public.crm_records r on r.id = s.record_id where me.record_id = p_record and me.bare <> '') z
       where not exists (select 1 from public.crm_not_duplicates d where d.a = least(z.b, p_record) and d.b = greatest(z.b, p_record))
       order by z.b, z.k limit 5000) q where q.b is not null limit n), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('a', q.a, 'b', q.b, 'why', q.why, 'value', q.value) order by q.k, q.value, q.b) from (
    with keyed as materialized (
      select r.id, r.created_at, a.type as why, v.x as value, case a.type when 'email' then 1 when 'domain' then 2 else 3 end as k
        from public.crm_attributes a join public.crm_records r on r.object_id = p_object and r."values" ? a.id::text cross join lateral unnest(public.crm_texts(r."values" -> a.id::text)) v(x)
       where a.object_id = p_object and a.type in ('email', 'domain', 'phone') and not a.archived and not (a.type = 'domain' and public.crm_public_domain(v.x))
      union all
      select s.record_id, r.created_at, 'name', s.bare, 4 from public.crm_search_index s join public.crm_records r on r.id = s.record_id where s.workspace_id = p_ws and s.object_id = p_object and s.bare <> ''),
    -- in a group of the same, each beside the oldest; one that isn't the same as that one, beside the next oldest it may be
    oldest as materialized (select x.*, first_value(x.id) over (partition by x.why, x.value order by x.created_at, x.id) as first from keyed x),
    paired as (
      select * from oldest
      union all
      select * from (select distinct on (p.why, p.value, p.id) p.id, p.created_at, p.why, p.value, p.k, y.id as first
        from oldest p join public.crm_not_duplicates n on n.a = least(p.first, p.id) and n.b = greatest(p.first, p.id) join oldest y on y.why = p.why and y.value = p.value
       where (y.created_at, y.id) < (p.created_at, p.id) and not exists (select 1 from public.crm_not_duplicates d where d.a = least(y.id, p.id) and d.b = greatest(y.id, p.id))
       order by p.why, p.value, p.id, y.created_at, y.id) next_)
    select * from (
      select distinct on (least(p.first, p.id), greatest(p.first, p.id)) p.first as a, p.id as b, p.why, case p.why when 'name' then (select r.name from public.crm_records r where r.id = p.first) else p.value end as value, p.k
        from paired p where p.first <> p.id
         and not exists (select 1 from public.crm_not_duplicates d where d.a = least(p.first, p.id) and d.b = greatest(p.first, p.id))
       order by least(p.first, p.id), greatest(p.first, p.id), p.k) z order by z.k, z.value, z.b limit n) q), '[]'::jsonb);
end; $$;

create or replace function public.crm_not_duplicates(p_ws uuid, p_a uuid, p_b uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  if p_a = p_b or cardinality(public.crm_allowed(p_ws, array[p_a, p_b], 1)) < 2 then perform public.crm_fail('CRM_NOT_FOUND', 'One of these records isn’t here any more.'); end if;
  if cardinality(public.crm_allowed(p_ws, array[p_a, p_b], 2)) < 2 then perform public.crm_fail('CRM_FORBIDDEN', 'You can see these records but not change them.'); end if;
  if (select count(distinct r.object_id) from public.crm_records r where r.id in (p_a, p_b)) > 1 then perform public.crm_fail('CRM_INVALID', 'Choose two records of the same kind.'); end if;
  insert into public.crm_not_duplicates (a, b, workspace_id, by) values (least(p_a, p_b), greatest(p_a, p_b), p_ws, auth.uid()) on conflict do nothing;
end; $$;

-- ---------- people who opted out ----------
create or replace function public.crm_opt_outs(p_ws uuid, p_q text default null, p_before timestamptz default null, p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  return coalesce((select jsonb_agg(jsonb_build_object('email', q.email, 'at', q.at, 'by', q.by,
      'reason', case when q.reason in ('reply', 'hand') then q.reason when q.reason in ('bounce', 'bounced') then 'bounce' else 'link' end) order by q.at desc, q.email) from (
    select u.* from public.crm_unsubscribes u
     where u.workspace_id = p_ws and (p_before is null or u.at < p_before) and (btrim(coalesce(p_q, '')) = '' or position(lower(btrim(p_q)) in u.email) > 0)
     order by u.at desc fetch first (least(greatest(coalesce(p_limit, 100), 1), 500)) rows with ties) q), '[]'::jsonb);
end; $$;

/* Don't email these again: how many weren't on the list. What they're in stops, and what's waiting to go to them doesn't. */
create or replace function public.crm_add_opt_outs(p_ws uuid, p_emails text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare good text[]; bad text; n integer;
begin
  perform public.crm_gate(p_ws);
  if cardinality(coalesce(p_emails, '{}')) > 1000 then perform public.crm_fail('CRM_LIMIT', 'Add up to 1,000 at a time.'); end if;
  select x into bad from unnest(p_emails) x where btrim(coalesce(x, '')) <> '' and public.crm_email(x) is null limit 1;
  if found then perform public.crm_fail('CRM_INVALID', public.crm_quote(bad) || ' isn’t an email address.'); end if;
  good := array(select distinct public.crm_email(x) from unnest(p_emails) x where btrim(coalesce(x, '')) <> '');
  perform public.crm_lock(p_ws);
  select count(*) into n from unnest(good) x where not exists (select 1 from public.crm_unsubscribes u where u.workspace_id = p_ws and u.email = x);
  -- (a moment apart, so that a long list can be read a page at a time. One that had only bounced is theirs to keep off now)
  insert into public.crm_unsubscribes (workspace_id, email, reason, by, at)
  select p_ws, q.x, 'hand', auth.uid(), clock_timestamp() - make_interval(secs => q.i / 1000.0) from unnest(good) with ordinality q(x, i)
  on conflict (workspace_id, email) do update set reason = 'hand', by = excluded.by, at = excluded.at where crm_unsubscribes.reason in ('bounce', 'bounced');
  update public.crm_outbox o set status = 'cancelled', error = 'Not sent: they don’t want to be emailed.', body = '', html = null, attachments = '[]' from public.crm_enrollments e
   where o.enrollment_id = e.id and o.status = 'queued' and e.workspace_id = p_ws and lower(e.email) = any (good) and e.status in ('active', 'paused');
  update public.crm_enrollments e set status = 'unsubscribed', ended_at = clock_timestamp(), next_at = null, error = null
   where e.workspace_id = p_ws and lower(e.email) = any (good) and e.status in ('active', 'paused');
  return n;
end; $$;

create or replace function public.crm_remove_opt_out(p_ws uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare u public.crm_unsubscribes;
begin
  perform public.crm_gate(p_ws);
  if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Ask a workspace owner or admin to let someone be emailed again.'); end if;
  select x.* into u from public.crm_unsubscribes x where x.workspace_id = p_ws and x.email = lower(btrim(p_email)) for update;
  if not found then return; end if;
  if coalesce(u.reason, 'link') in ('link', 'unsubscribed') then perform public.crm_fail('CRM_FORBIDDEN', 'They asked not to be emailed, so only they can change that.'); end if;
  delete from public.crm_unsubscribes x where x.workspace_id = p_ws and x.email = u.email;
end; $$;

-- ---------- handing over ----------
/* The records or entries with this person in one of their "user" attributes. */
create or replace function public.crm_held_by(p_ws uuid, p_user uuid, p_entries boolean) returns setof uuid
language sql stable security definer set search_path = public as $$
  select r.id from public.crm_attributes a join public.crm_records r on r.object_id = a.object_id and r."values" @> jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(p_user::text) else to_jsonb(p_user::text) end)
   where not p_entries and a.workspace_id = p_ws and a.type = 'user' and a.object_id is not null
  union
  select e.id from public.crm_attributes a join public.crm_entries e on e.list_id = a.list_id and e."values" @> jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(p_user::text) else to_jsonb(p_user::text) end)
   where p_entries and a.workspace_id = p_ws and a.type = 'user' and a.list_id is not null;
$$;
/* Their open tasks of the CRM's: in its project, or about one of its records. */
create or replace function public.crm_tasks_of(p_ws uuid, p_user uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select t.id from public.tasks t left join public.crm_settings s on s.workspace_id = t.workspace_id
   where t.workspace_id = p_ws and t.assignee_id = p_user::text and t.status <> 'done' and t.archived_at is null
     and (t.project_id = any ((s.past_project_ids || s.tasks_project_id)::text[]) or exists (select 1 from public.crm_task_links l where l.task_id = t.id))
     and public.crm_project_ok(p_ws, t.project_id, 3);
$$;
/* Workflows, sequences, lists or dashboards that are theirs: made by them, shared with them by name, or a workflow that runs as them. */
create or replace function public.crm_things_of(p_ws uuid, p_user uuid, p_what text) returns setof uuid
language sql stable security definer set search_path = public as $$
  select w.id from public.crm_workflows w where p_what = 'workflows' and w.workspace_id = p_ws and (w.created_by = p_user or w.published_by = p_user or (w.access -> 'members') ? p_user::text)
  union all select s.id from public.crm_sequences s where p_what = 'sequences' and s.workspace_id = p_ws and (s.created_by = p_user or (s.access -> 'members') ? p_user::text)
  union all select l.id from public.crm_lists l where p_what = 'lists' and l.workspace_id = p_ws and (l.created_by = p_user or (l.access -> 'members') ? p_user::text)
  union all select d.id from public.crm_dashboards d where p_what = 'dashboards' and d.workspace_id = p_ws and (d.created_by = p_user or (d.access -> 'members') ? p_user::text);
$$;
/* A piece of a setup with somebody else in this person's place, never twice in one list. Not in what keeps them out ("isn't any of"),
   nor what takes them away: with their work handed over, that would say it of whoever has it now. */
create or replace function public.crm_rename_in(p jsonb, p_from text, p_to text) returns jsonb language sql immutable set search_path = public as $$
  select case when p is null or position(p_from in p::text) = 0 then p else case jsonb_typeof(p)
    when 'string' then case when p #>> '{}' = p_from then to_jsonb(p_to) else p end
    when 'array' then (select coalesce(jsonb_agg(public.crm_rename_in(e.x, p_from, p_to) order by e.n), '[]'::jsonb) from jsonb_array_elements(p) with ordinality e(x, n)
      where e.x not in (to_jsonb(p_from), to_jsonb(p_to)) or e.n = (select min(z.n) from jsonb_array_elements(p) with ordinality z(x, n) where z.x in (to_jsonb(p_from), to_jsonb(p_to))))
    when 'object' then case when p ->> 'op' in ('is_not', 'none_of', 'not_contains') or p ->> 'mode' = 'remove' then p
      else (select jsonb_object_agg(e.key, public.crm_rename_in(e.value, p_from, p_to)) from jsonb_each(p) e) end
    else p end end;
$$;
/* Where a person is named in how the CRM is set up, rather than on a record: the steps of a workflow (its draft, what's published, and what
   a run that's still going has ahead of it), what an attribute starts as, a rule, and what a view or a report shows. Somebody else's own
   view is their business. Each with what it belongs to: the object or the list, or the dashboard. */
create or replace function public.crm_named_in(p_ws uuid, p_user uuid) returns table (kind text, id uuid, name text, belongs uuid)
language sql stable security definer set search_path = public as $$
  select 'workflow', w.id, w.name, null::uuid from public.crm_workflows w where w.workspace_id = p_ws
     and (public.crm_rename_in(w.draft, p_user::text, '') is distinct from w.draft or public.crm_rename_in(w.published, p_user::text, '') is distinct from w.published
       or exists (select 1 from public.crm_workflow_runs r where r.workflow_id = w.id and r.status in ('queued', 'running', 'waiting') and public.crm_rename_in(r.state -> 'graph', p_user::text, '') is distinct from r.state -> 'graph'))
  union all select 'default', a.id, a.title, coalesce(a.object_id, a.list_id) from public.crm_attributes a where a.workspace_id = p_ws and a.type = 'user' and public.crm_rename_in(a.default_value, p_user::text, '') is distinct from a.default_value
  union all select 'rule', r.id, r.name, r.object_id from public.crm_rules r where r.workspace_id = p_ws and (p_user::text = any (r."values") or public.crm_rename_in(r.when_filter, p_user::text, '') is distinct from r.when_filter)
  union all select 'view', v.id, v.name, coalesce(v.object_id, v.list_id) from public.crm_views v where v.workspace_id = p_ws and (not v.personal or v.created_by = auth.uid()) and public.crm_rename_in(v.config -> 'filter', p_user::text, '') is distinct from v.config -> 'filter'
  union all select 'report', r.id, r.name, r.dashboard_id from public.crm_reports r where r.workspace_id = p_ws and public.crm_rename_in(r.config -> 'filter', p_user::text, '') is distinct from r.config -> 'filter';
$$;
create or replace function public.crm_owned_count(p_ws uuid, p_user uuid, p_what text) returns integer
language sql stable security definer set search_path = public as $$
  select case p_what when 'records' then (select count(*) from public.crm_held_by(p_ws, p_user, false))
                     when 'entries' then (select count(*) from public.crm_held_by(p_ws, p_user, true))
                     when 'tasks' then (select count(*) from public.crm_tasks_of(p_ws, p_user))
                     when 'enrollments' then (select count(*) from public.crm_enrollments e where e.workspace_id = p_ws and e.user_id = p_user and e.status = 'active')
                     when 'names' then (select count(*) from public.crm_named_in(p_ws, p_user))
                     else (select count(*) from public.crm_things_of(p_ws, p_user, p_what)) end::integer;
$$;

create or replace function public.crm_owned_by(p_ws uuid, p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Ask a workspace owner or admin to hand over someone’s work.'); end if;
  return (select jsonb_agg(jsonb_build_object('what', k, 'count', public.crm_owned_count(p_ws, p_user, k)) || case when k = 'names' then jsonb_build_object('places', (select coalesce(jsonb_agg(
              jsonb_build_object('kind', i.kind, 'id', i.id, 'name', i.name, 'of', i.belongs) order by array_position(array['workflow', 'default', 'rule', 'view', 'report'], i.kind), lower(i.name), i.id), '[]'::jsonb) from public.crm_named_in(p_ws, p_user) i)) else '{}'::jsonb end order by n)
            from unnest(array['records', 'entries', 'tasks', 'workflows', 'sequences', 'enrollments', 'lists', 'dashboards', 'names']) with ordinality u(k, n));
end; $$;

/* Everything (or what's ticked) of one person's becomes another's, 500 things at a time: again while left is over 0. History
   says who did it, from Kanbo; nobody is told record by record. What they were sending stops until somebody carries it on (a
   mailbox can't change hands), and a workflow that ran as them stays off until somebody publishes it as themselves. One that
   only names them carries on as it was, published by whoever published it, with the other's name in it ("names"). */
create or replace function public.crm_hand_over(p_ws uuid, p_from uuid, p_to uuid, p_what text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text; room integer := 500; n integer; left_ integer := 0; moved integer := 0; ids uuid[]; x record; a record; vals jsonb; nv jsonb; prev jsonb; was text := public.crm_person(p_from);
begin
  perform public.crm_gate(p_ws);
  if not public.crm_admin(p_ws) then perform public.crm_fail('CRM_FORBIDDEN', 'Ask a workspace owner or admin to hand over someone’s work.'); end if;
  if p_from is null or p_to is null or p_from = p_to or public.crm_role_of(p_to, p_ws) is null then perform public.crm_fail('CRM_INVALID', 'Choose a teammate to hand over to.'); end if;
  if exists (select 1 from unnest(p_what) w(x) where w.x is null or w.x not in ('records', 'entries', 'tasks', 'workflows', 'sequences', 'enrollments', 'lists', 'dashboards', 'names')) or cardinality(coalesce(p_what, '{}')) = 0 then
    perform public.crm_fail('CRM_INVALID', 'Choose what to hand over.');
  end if;
  perform public.crm_lock(p_ws);
  prev := public.crm_ctx_quiet();
  for k in select distinct w from unnest(p_what) w order by w loop
    exit when room <= 0;
    n := 0;
    if k in ('records', 'entries') then
      ids := array(select h from public.crm_held_by(p_ws, p_from, k = 'entries') h order by h limit room);
      for x in select r.id as rec, null::uuid as entry, r.object_id, null::uuid as list_id, r."values" as v from public.crm_records r where k = 'records' and r.id = any (ids)
               union all select e.record_id, e.id, l.object_id, e.list_id, e."values" from public.crm_entries e join public.crm_lists l on l.id = e.list_id where k = 'entries' and e.id = any (ids) loop
        vals := x.v;
        for a in select t.id from public.crm_attributes t where t.type = 'user' and case when x.list_id is null then t.object_id = x.object_id else t.list_id = x.list_id end order by t.position, t.id loop
          if not (p_from::text = any (public.crm_texts(x.v -> a.id::text))) then continue; end if;
          nv := case when jsonb_typeof(x.v -> a.id::text) = 'array'
                     then (select to_jsonb(array_agg(q.u order by q.n)) from (select case when t.u = p_from::text then p_to::text else t.u end as u, min(t.n) as n from unnest(public.crm_texts(x.v -> a.id::text)) with ordinality t(u, n) group by 1) q)
                     else to_jsonb(p_to::text) end;
          vals := public.crm_put(vals, a.id::text, nv);
          perform public.crm_log(p_ws, x.object_id, x.rec, x.entry, x.list_id, a.id, 'value', x.v -> a.id::text, nv, 'system');
        end loop;
        if x.entry is null then update public.crm_records r set "values" = vals, updated_at = clock_timestamp() where r.id = x.rec;
        else update public.crm_entries e set "values" = vals, updated_at = clock_timestamp() where e.id = x.entry; end if;
        n := n + 1;
      end loop;
    elsif k = 'tasks' then
      update public.tasks t set assignee_id = p_to::text, plan_today = false, scheduled = null, my_section_id = null where t.id in (select h from public.crm_tasks_of(p_ws, p_from) h order by h limit room);
      get diagnostics n = row_count;
    elsif k = 'enrollments' then
      update public.crm_enrollments e set status = 'paused', next_at = null, error = 'Paused: ' || was || '’s work was handed over.'
       where e.id in (select y.id from public.crm_enrollments y where y.workspace_id = p_ws and y.user_id = p_from and y.status = 'active' order by y.id limit room);
      get diagnostics n = row_count;
    elsif k = 'names' then
      for x in select i.kind, i.id from public.crm_named_in(p_ws, p_from) i order by i.kind, i.id limit room loop
        if x.kind = 'workflow' then
          update public.crm_workflow_versions v set graph = public.crm_rename_in(v.graph, p_from::text, p_to::text) from public.crm_workflows w where w.id = x.id and v.workflow_id = w.id and v.version = w.version;
          update public.crm_workflows w set draft = public.crm_rename_in(w.draft, p_from::text, p_to::text), published = public.crm_rename_in(w.published, p_from::text, p_to::text) where w.id = x.id;
          update public.crm_workflow_runs r set state = jsonb_set(r.state, '{graph}', public.crm_rename_in(r.state -> 'graph', p_from::text, p_to::text))
           where r.workflow_id = x.id and r.status in ('queued', 'running', 'waiting') and position(p_from::text in (r.state -> 'graph')::text) > 0;
        elsif x.kind = 'default' then update public.crm_attributes t set default_value = public.crm_rename_in(t.default_value, p_from::text, p_to::text) where t.id = x.id;
        elsif x.kind = 'rule' then update public.crm_rules t set when_filter = public.crm_rename_in(t.when_filter, p_from::text, p_to::text), "values" = public.crm_texts(public.crm_rename_in(to_jsonb(t."values"), p_from::text, p_to::text)) where t.id = x.id;
        elsif x.kind = 'view' then update public.crm_views t set config = jsonb_set(t.config, '{filter}', public.crm_rename_in(t.config -> 'filter', p_from::text, p_to::text)) where t.id = x.id;
        else update public.crm_reports t set config = jsonb_set(t.config, '{filter}', public.crm_rename_in(t.config -> 'filter', p_from::text, p_to::text)) where t.id = x.id; end if;
        n := n + 1;
      end loop;
    else
      ids := array(select h from public.crm_things_of(p_ws, p_from, k) h order by h limit room);
      if k = 'workflows' then
        update public.crm_workflows w set enabled = false, published_by = null where w.id = any (ids) and w.published_by = p_from;
      end if;
      -- their place in who can see it, and whoever made it has full access. (as Kanbo: an update of access by hand is checked and told)
      execute format('update public.%I t set created_by = case when t.created_by = $2 then $3 else t.created_by end, updated_at = clock_timestamp(),
          access = jsonb_set(t.access, ''{members}'', (coalesce(t.access -> ''members'', ''{}''::jsonb) - $2::text)
            || case when t.created_by = $2 or (t.access -> ''members'') ? $2::text then jsonb_build_object($3::text, greatest(case when t.created_by = $2 then 3 else 0 end, public.crm_lvl((t.access -> ''members'') ->> $2::text), public.crm_lvl((t.access -> ''members'') ->> $3::text))) else ''{}''::jsonb end)
        where t.id = any ($1)', 'crm_' || k) using ids, p_from, p_to;
      get diagnostics n = row_count;
    end if;
    room := room - n; moved := moved + n;
  end loop;
  perform public.crm_ctx_loud(prev);
  select coalesce(sum(public.crm_owned_count(p_ws, p_from, q.w)), 0) into left_ from (select distinct w from unnest(p_what) w) q;
  if left_ = 0 and moved > 0 then
    perform public.crm_notify(p_ws, p_to, 'assigned', public.crm_person(auth.uid()) || ' handed ' || was || '’s work over to you', 'You’ll find it in the CRM under your name.', '/crm');
  end if;
  return jsonb_build_object('moved', moved, 'left', left_);
end; $$;

-- ---------- forgetting a person ----------
/* The code an address leaves behind: the same address here gives the same code, and nobody can work one back to the other
   without the workspace's own secret. Null while nobody has been forgotten here. */
create or replace function public.crm_forget_code(p_ws uuid, p_email text) returns text
language sql stable security definer set search_path = public as $$
  select encode(sha256(convert_to(k.secret || lower(btrim(p_email)), 'UTF8')), 'hex') from public.crm_forget_keys k where k.workspace_id = p_ws;
$$;

/* For the edge functions: of these addresses, the ones somebody asked to be forgotten. Emails and meetings with them aren't
   brought in, nor are they made a record, looked up, or (opted_out) sent anything. */
create or replace function public.crm_svc_forgotten(p_ws uuid, p_emails text[]) returns table (email text, opted_out boolean)
language sql stable security definer set search_path = public as $$
  select distinct lower(btrim(x)), f.opt_out is not null from unnest(p_emails) x join public.crm_forgotten f on f.workspace_id = p_ws and f.code = public.crm_forget_code(p_ws, x);
$$;

/* Before somebody adds a person by hand: which of these addresses asked to be forgotten, so the page can ask if they're sure.
   For people who may add people; to anyone else none of them is. */
create or replace function public.crm_forgotten_among(p_ws uuid, p_emails text[]) returns text[]
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_gate(p_ws);
  if coalesce(cardinality(p_emails), 0) > 500 then perform public.crm_fail('CRM_LIMIT', 'Check up to 500 addresses at a time.'); end if;
  if not exists (select 1 from public.crm_objects o where o.workspace_id = p_ws and o.slug = 'people' and o.kind = 'standard' and public.crm_level(o.workspace_id, o.access) >= 2) then return '{}'; end if;
  return coalesce((select array_agg(f.email order by f.email) from public.crm_svc_forgotten(p_ws, p_emails) f), '{}');
end; $$;

/* Somebody added them again by hand: Kanbo stops keeping them away. If they'd opted out of email, they still have. */
create or replace function public.crm_unforget(p_ws uuid, p_emails text[]) returns void
language sql security definer set search_path = public as $$
  with back as (delete from public.crm_forgotten f using unnest(p_emails) x where f.workspace_id = p_ws and f.code = public.crm_forget_code(p_ws, x) returning x as email, f.opt_out, f.at)
  insert into public.crm_unsubscribes (workspace_id, email, reason, at) select distinct on (lower(btrim(b.email))) p_ws, lower(btrim(b.email)), b.opt_out, b.at from back b where b.opt_out is not null
  on conflict (workspace_id, email) do nothing;
$$;

/* Does this say one of these addresses? The whole of it: "ann@acme.com" isn't in "joann@acme.com" nor "ann@acme.com.au".
   (p_text may be JSON as text, where a line break is written \n.) */
create or replace function public.crm_says(p_text text, p_emails text[]) returns boolean language sql immutable set search_path = public as $$
  select exists (select 1 from unnest(p_emails) x where position(x in p_text) > 0
    and regexp_replace(p_text, '\\[nrtbf]', ' ', 'g') ~ ('(^|[^a-z0-9._%+''-])' || regexp_replace(x, '([]*+?^$(){}|\\.[])', '\\\1', 'g') || '($|[^a-z0-9.-]|[.-]($|[^a-z0-9]))'));
$$;

/* p_text without these names and addresses, each of them whole: "Ann" isn't in "Anna", nor "ann@acme.com" in "joann@acme.com". */
create or replace function public.crm_unname(p_text text, p_names text[]) returns text language plpgsql immutable set search_path = public as $$
declare t text := p_text; x text; y text;
begin
  foreach x in array coalesce(p_names, '{}') loop
    if btrim(x) = '' or position(lower(split_part(btrim(x), ' ', 1)) in lower(t)) = 0 then continue; end if;
    y := regexp_replace(regexp_replace(btrim(x), '([]*+?^$(){}|\\.[])', '\\\1', 'g'), '[[:space:]]+', '[[:space:]]+', 'g');
    t := regexp_replace(t, case when position('@' in x) > 0 then '(?<![[:alnum:]._%+''-])' || y || '(?![[:alnum:]-]|\.[[:alnum:]])' else '(?<![[:alnum:]])' || y || '(?![[:alnum:]])' end, '(name removed)', 'gi');
  end loop;
  return t;
end; $$;
/* The same through every text in a piece of JSON. */
create or replace function public.crm_unname_json(p jsonb, p_names text[]) returns jsonb language sql immutable set search_path = public as $$
  select case jsonb_typeof(p) when 'string' then to_jsonb(public.crm_unname(p #>> '{}', p_names))
    when 'array' then (select coalesce(jsonb_agg(public.crm_unname_json(e.x, p_names) order by e.n), '[]'::jsonb) from jsonb_array_elements(p) with ordinality e(x, n))
    when 'object' then (select coalesce(jsonb_object_agg(e.key, public.crm_unname_json(e.value, p_names)), '{}'::jsonb) from jsonb_each(p) e) else p end;
$$;
/* A note's body without the links to these records ("/crm/o/people/<id>"): what the link said, and where it went. */
create or replace function public.crm_unlink_note(p jsonb, p_ids uuid[]) returns jsonb language sql immutable set search_path = public as $$
  select case jsonb_typeof(p)
    when 'array' then (select coalesce(jsonb_agg(public.crm_unlink_note(e.x, p_ids) order by e.n), '[]'::jsonb) from jsonb_array_elements(p) with ordinality e(x, n))
    when 'object' then case when exists (select 1 from unnest(p_ids) i where position(i::text in p ->> 'href') > 0) then (p - 'href') || '{"text": "(name removed)"}'::jsonb
                            else (select coalesce(jsonb_object_agg(e.key, public.crm_unlink_note(e.value, p_ids)), '{}'::jsonb) from jsonb_each(p) e) end
    else p end;
$$;


/* For the edge function's forgetPerson: everything about one person goes for good, and only a code of their address stays, so
   the next sync doesn't bring them back. Counts, and the paths of their stored files for it to delete.
   Their address goes from everywhere. Their name goes from what Kanbo itself wrote or copied: summaries, the titles and words of
   the conversations others were on, notices, runs, history, chats with Ask, links in notes. What the team wrote in its own words
   on other records (a note, a comment, a call, a field, a task) stays as it is, and the page says so. A name of one word, or one
   that somebody else here has too, or a company, is only taken out of what they were on: anywhere else it may be somebody else. */
create or replace function public.crm_forget(p_ws uuid, p_record uuid, p_typed text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.crm_records; people uuid; addrs text[]; team text[]; ints uuid[]; gone uuid[]; paths text[]; notes_ uuid[]; prev jsonb; seen integer;
  me uuid[]; names text[]; short text[]; wide text[]; alike text[]; low text[]; about uuid[]; f_ public.crm_attributes;
begin
  if not coalesce(public.crm_role_of(p_actor, p_ws) in ('owner', 'admin'), false) then perform public.crm_fail('CRM_FORBIDDEN', 'Only an admin can forget a person.'); end if;
  perform public.crm_lock(p_ws);
  select o.id into people from public.crm_objects o where o.workspace_id = p_ws and o.slug = 'people' and o.kind = 'standard';
  select x.* into r from public.crm_records x where x.id = p_record and x.workspace_id = p_ws for update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
  if r.object_id is distinct from people then perform public.crm_fail('CRM_INVALID', 'Only a person can be forgotten.'); end if;
  if lower(btrim(coalesce(p_typed, ''))) <> lower(btrim(r.name)) then perform public.crm_fail('CRM_INVALID', 'Type ' || r.name || ' exactly to confirm.'); end if;
  prev := public.crm_ctx_open(p_actor, 0, 'system');

  team := array(select lower(m.email) from public.workspace_members m where m.workspace_id = p_ws and m.email is not null
                union select lower(p.email) from public.workspace_members m join public.profiles p on p.id = m.user_id where m.workspace_id = p_ws and p.email is not null
                union select lower(b.address) from public.crm_mailboxes b where b.workspace_id = p_ws);
  -- their addresses: the ones they have, and the ones they had before, unless somebody else has that one now. Never a
  -- teammate's own: the team's email would stop being theirs, and stop coming in
  addrs := array(select q.x from (
      select lower(t.x) as x, true as now_ from public.crm_attributes a cross join lateral unnest(public.crm_texts(r."values" -> a.id::text)) t(x) where a.object_id = people and a.type = 'email'
      union select lower(t.x), false from public.crm_changes h join public.crm_attributes a on a.id = h.attribute_id and a.object_id = people and a.type = 'email'
        cross join lateral unnest(public.crm_texts(h.old_value) || public.crm_texts(h.new_value)) t(x) where h.record_id = p_record) q
     where q.x <> '' and not (q.x = any (team)) group by q.x
    having bool_or(q.now_) or not exists (select 1 from public.crm_attributes a join public.crm_records o on o."values" @> jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(q.x) else to_jsonb(q.x) end)
                                           where a.object_id = people and a.type = 'email' and o.object_id = people and o.id <> p_record));
  paths := array(select f.path from public.crm_files f where f.record_id = p_record and f.path <> '');
  notes_ := array(select n.id from public.crm_notes n where n.record_id = p_record);
  me := p_record || array(select m.id from public.crm_merged m where m.into_id = p_record);              -- and the ones that were merged into theirs
  -- the names they have, and had: whole ones ("Ann Lee") and each half of the one they have now
  names := array(select q.x from (select r.name as x union select btrim(v.x ->> 'full') from public.crm_changes h join public.crm_attributes n on n.id = h.attribute_id and n.object_id = people and n.type = 'name'
                                    cross join lateral (values (h.old_value), (h.new_value)) v(x) where h.record_id = p_record) q where length(btrim(q.x)) >= 3 and not (lower(btrim(q.x)) = any (team)) group by q.x order by length(q.x) desc, q.x);
  short := array(select distinct btrim(p.x) from public.crm_attributes n cross join lateral (values (r."values" -> n.id::text ->> 'first'), (r."values" -> n.id::text ->> 'last')) p(x) where n.object_id = people and n.type = 'name' and length(btrim(p.x)) >= 3);
  wide := addrs || array(select x from unnest(names) x where btrim(x) ~ '[[:space:]]' and not exists (select 1 from public.crm_records o join public.crm_objects oo on oo.id = o.object_id
             where o.workspace_id = p_ws and o.id <> p_record and oo.kind = 'standard' and oo.slug in ('people', 'companies') and o.name ilike '%' || regexp_replace(x, '([\\%_])', '\\\1', 'g') || '%' and public.crm_unname(o.name, array[x]) is distinct from o.name));
  alike := array(select '%' || regexp_replace(x, '([\\%_])', '\\\1', 'g') || '%' from unnest(wide) x); low := array(select lower(x) from unnest(wide) x);          -- (to find the few that may say one, quickly)

  -- emails, meetings, calls: gone when nobody else from outside was on them; off the rest
  ints := array(select l.interaction_id from public.crm_interaction_records l where l.record_id = p_record
                union select i.id from public.crm_interactions i where i.workspace_id = p_ws and cardinality(addrs) > 0
                  and exists (select 1 from jsonb_array_elements(i.participants) p where lower(p ->> 'email') = any (addrs)));
  gone := array(select i.id from public.crm_interactions i where i.id = any (ints)
    and not exists (select 1 from jsonb_array_elements(i.participants) p where coalesce(p ->> 'email', '') <> '' and not (lower(p ->> 'email') = any (addrs || team)))
    and not exists (select 1 from public.crm_interaction_records l join public.crm_records q on q.id = l.record_id where l.interaction_id = i.id and not l.removed and l.record_id <> p_record and q.object_id = people));
  seen := cardinality(ints);
  delete from public.crm_interactions i where i.id = any (gone);
  update public.crm_interactions i set participants = (select coalesce(jsonb_agg(p.x order by p.n), '[]'::jsonb) from jsonb_array_elements(i.participants) with ordinality p(x, n)
       where not (lower(coalesce(p.x ->> 'email', '')) = any (addrs)) and not (coalesce(p.x ->> 'email', '') = '' and lower(btrim(coalesce(p.x ->> 'name', ''))) = any (array(select lower(btrim(x)) from unnest(names) x))))
   where i.id = any (ints);
  delete from public.crm_calls c where c.workspace_id = p_ws and c.record_ids @> array[p_record]
    and not exists (select 1 from public.crm_records q where q.id = any (c.record_ids) and q.id <> p_record and q.object_id = people);
  -- what the ones that stay say: not their name, nor half of it, unless somebody else on it is called that (or a company is)
  update public.crm_interactions i set title = public.crm_unname(i.title, w.x), place = left(public.crm_unname(i.place, w.x), 500), outcome = public.crm_unname(i.outcome, w.x), body = public.crm_unname(i.body, w.x), kind_values = public.crm_unname_json(i.kind_values, w.x)
    from (select j.id, addrs || names || array(select s from unnest(short) s where not exists (
              select 1 from (select p ->> 'name' as n from jsonb_array_elements(j.participants) p union all select q.name from public.crm_interaction_records l join public.crm_records q on q.id = l.record_id where l.interaction_id = j.id and l.record_id <> p_record) o
               where public.crm_unname(o.n, array[s]) is distinct from o.n)) as x from public.crm_interactions j where j.id = any (ints)) w
   where i.id = w.id;
  update public.crm_calls c set title = left(public.crm_unname(c.title, w.x), 500), transcript = left(public.crm_unname(c.transcript, w.x), 2000000), summary = left(public.crm_unname(c.summary, w.x), 100000), notes = left(public.crm_unname(c.notes, w.x), 50000), actions = array(select public.crm_unname(y.t, w.x) from unnest(c.actions) with ordinality y(t, n) order by y.n)
    from (select j.id, addrs || names || array(select s from unnest(short) s where not exists (select 1 from public.crm_records q where q.id = any (j.record_ids) and q.id <> p_record and public.crm_unname(q.name, array[s]) is distinct from q.name)) as x
            from public.crm_calls j where j.workspace_id = p_ws and (j.record_ids @> array[p_record] or j.interaction_id = any (ints))) w
   where c.id = w.id;
  update public.crm_interactions i set title = public.crm_unname(i.title, wide) where i.workspace_id = p_ws and i.title ilike any (alike) and public.crm_unname(i.title, wide) is distinct from i.title;

  -- what the AI wrote: the summaries of whatever is linked to them or was on something with them, any other made from theirs or
  -- naming them, and the fields it filled in
  about := array(select q.id from (
      select y.id from public.crm_attributes b cross join lateral unnest(public.crm_ids(r."values" -> b.id::text)) y(id) where b.object_id = people and b.type = 'record'
      union select o.id from public.crm_attributes b join public.crm_records o on o."values" @> jsonb_build_object(b.id::text, jsonb_build_array(p_record::text)) and o.object_id = b.object_id where b.workspace_id = p_ws and b.type = 'record' and b.object_id is not null
      union select e.record_id from public.crm_attributes b join public.crm_entries e on e."values" @> jsonb_build_object(b.id::text, jsonb_build_array(p_record::text)) and e.list_id = b.list_id where b.workspace_id = p_ws and b.type = 'record' and b.list_id is not null
      union select l.record_id from public.crm_interaction_records l where l.interaction_id = any (ints)
      union select x from public.crm_calls c cross join lateral unnest(c.record_ids) x where c.workspace_id = p_ws and c.record_ids @> array[p_record]
      union select n.record_id from public.crm_notes n where n.workspace_id = p_ws and n.linked_ids && me) q where q.id is not null and q.id <> p_record);
  delete from public.crm_summaries s using public.crm_records o where o.id = s.record_id and o.workspace_id = p_ws
     and (s.record_id = any (about) or exists (select 1 from unnest(me) x where position(x::text in s.made_from::text) > 0) or public.crm_unname(s.text, wide || names) is distinct from s.text);
  for f_ in select t.* from public.crm_attributes t where t.workspace_id = p_ws and jsonb_typeof(t.config -> 'ai') = 'object' loop
    if f_.object_id is not null then
      with new_ as (update public.crm_records o set "values" = public.crm_put(o."values", f_.id::text, public.crm_unname_json(o."values" -> f_.id::text, w.x)), updated_at = clock_timestamp()
          from (select q.id, case when q.id = any (about) then wide || names else wide end as x from public.crm_records q where q.object_id = f_.object_id and q.id <> p_record and (q.id = any (about) or q."values" ->> f_.id::text ilike any (alike))) w
          where o.id = w.id and public.crm_unname_json(o."values" -> f_.id::text, w.x) is distinct from o."values" -> f_.id::text returning o.id, o."values")
      update public.crm_search_index i set more = public.crm_find_more(array(select t from public.crm_attributes t where t.object_id = f_.object_id), new_."values") from new_ where i.record_id = new_.id;
    else
      update public.crm_entries e set "values" = public.crm_put(e."values", f_.id::text, public.crm_unname_json(e."values" -> f_.id::text, w.x)), updated_at = clock_timestamp()
        from (select q.id, case when q.record_id = any (about) then wide || names else wide end as x from public.crm_entries q where q.list_id = f_.list_id and q.record_id <> p_record and (q.record_id = any (about) or q."values" ->> f_.id::text ilike any (alike))) w
       where e.id = w.id and public.crm_unname_json(e."values" -> f_.id::text, w.x) is distinct from e."values" -> f_.id::text;
    end if;
  end loop;

  -- what was sent or waits to be; the runs, events and notices that name them
  delete from public.crm_outbox o where o.workspace_id = p_ws and (o.record_id = p_record or o.enrollment_id in (select e.id from public.crm_enrollments e where e.record_id = p_record)
    or (exists (select 1 from unnest(o.to_addrs || o.cc_addrs || o.bcc_addrs) x where lower(x) = any (addrs)) and not exists (select 1 from unnest(o.to_addrs || o.cc_addrs || o.bcc_addrs) x where not (lower(x) = any (addrs || team)))));
  update public.crm_outbox o set to_addrs = array(select x from unnest(o.to_addrs) x where not (lower(x) = any (addrs))), cc_addrs = array(select x from unnest(o.cc_addrs) x where not (lower(x) = any (addrs))),
         bcc_addrs = array(select x from unnest(o.bcc_addrs) x where not (lower(x) = any (addrs)))
   where o.workspace_id = p_ws and exists (select 1 from unnest(o.to_addrs || o.cc_addrs || o.bcc_addrs) x where lower(x) = any (addrs));
  update public.crm_outbox o set subject = left(public.crm_unname(o.subject, wide || names), 1000) where o.workspace_id = p_ws and o.status not in ('queued', 'sending') and o.subject ilike any (alike);
  delete from public.crm_events e where e.record_id = p_record;
  update public.crm_events e set payload = public.crm_unname_json(e.payload, wide) where e.workspace_id = p_ws and e.payload::text ilike any (alike);
  delete from public.crm_workflow_runs w using (select w1.id, lower(w1.trigger::text || w1.steps::text || w1.state::text || coalesce(w1.waiting_for::text, '')) as said from public.crm_workflow_runs w1 where w1.workspace_id = p_ws) q
   where w.id = q.id and (exists (select 1 from unnest(me) x where position(x::text in q.said) > 0) or public.crm_says(q.said, low));
  delete from public.crm_notices n where n.workspace_id = p_ws and (public.crm_uuid(n.action ->> 'interactionId') = any (gone) or exists (select 1 from unnest(me || notes_) x where position(x::text in n.link) > 0)
    or public.crm_unname(n.title || ' ' || n.body, wide) is distinct from n.title || ' ' || n.body);
  delete from public.crm_chats c using (select c1.id, lower(c1.title || ' ' || c1.turns::text || coalesce(c1.context::text, '')) as said from public.crm_chats c1 where c1.workspace_id = p_ws) q
   where c.id = q.id and (exists (select 1 from unnest(me) x where position(x::text in q.said) > 0) or public.crm_says(q.said, low));
  -- notes on other records: the links to them; and their address, wherever it was written
  update public.crm_notes n set body = x.body, text = public.crm_note_words(x.body)
    from (select y.id, public.crm_unlink_note(y.body, me) as body from public.crm_notes y where y.workspace_id = p_ws and exists (select 1 from unnest(me) i where position(i::text in y.body::text) > 0)) x where n.id = x.id;
  if cardinality(addrs) > 0 then
    update public.crm_notes n set title = left(public.crm_unname(n.title, addrs), 500), body = public.crm_unname_json(n.body, addrs), text = left(public.crm_unname(n.text, addrs), 500000)
     where n.workspace_id = p_ws and exists (select 1 from unnest(addrs) x where position(x in lower(n.title || ' ' || n.text || ' ' || coalesce(n.body::text, ''))) > 0);
    update public.crm_comments c set body = left(public.crm_unname(c.body, addrs), 20000) where c.workspace_id = p_ws and exists (select 1 from unnest(addrs) x where position(x in lower(c.body)) > 0);
    -- (a call's notes are its activity's words, so those come first)
    update public.crm_interactions i set body = public.crm_unname(i.body, addrs) where i.workspace_id = p_ws and i.body is not null and exists (select 1 from unnest(addrs) x where position(x in lower(i.body)) > 0);
    update public.crm_calls c set title = left(public.crm_unname(c.title, addrs), 500), transcript = left(public.crm_unname(c.transcript, addrs), 2000000), summary = left(public.crm_unname(c.summary, addrs), 100000), notes = left(public.crm_unname(c.notes, addrs), 50000), actions = array(select public.crm_unname(y.t, addrs) from unnest(c.actions) with ordinality y(t, n) order by y.n)
     where c.workspace_id = p_ws and exists (select 1 from unnest(addrs) x where position(x in lower(c.title || ' ' || c.transcript || ' ' || c.summary || ' ' || c.notes || ' ' || array_to_string(c.actions, ' '))) > 0);
  end if;

  -- the record, with its notes, comments, files' rows, entries, enrolments and summary; one line says that something went, not who
  perform public.crm_unlink(p_ws, array[p_record], null, 'system');
  perform public.crm_let_go(p_ws, array[p_record]);
  delete from public.crm_changes h where h.record_id = any (me);
  -- other records' history: what a field said before, and what was deleted or merged. (A name attribute's own is somebody's own.)
  update public.crm_changes h set old_value = public.crm_unname_json(h.old_value, wide), new_value = public.crm_unname_json(h.new_value, wide)
   where h.workspace_id = p_ws and (h.attribute_id is null or h.attribute_id in (select n.id from public.crm_attributes n where n.workspace_id = p_ws and n.type in ('text', 'email', 'domain', 'url', 'location')))
     and (h.old_value::text ilike any (alike) or h.new_value::text ilike any (alike));
  delete from public.crm_import_items x where x.ref_id = any (notes_ || p_record);
  delete from public.crm_records x where x.id = p_record;
  delete from public.crm_interactions i where i.id = any (ints) and not exists (select 1 from public.crm_interaction_records l where l.interaction_id = i.id);
  insert into public.crm_changes (workspace_id, object_id, record_id, kind, actor, source, at) values (p_ws, people, p_record, 'deleted', p_actor, 'system', clock_timestamp());

  -- their address, as a code
  if cardinality(addrs) > 0 then
    insert into public.crm_forget_keys (workspace_id, secret) values (p_ws, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict do nothing;
    insert into public.crm_forgotten (workspace_id, code, opt_out)
    select p_ws, public.crm_forget_code(p_ws, x), (select coalesce(u.reason, 'link') from public.crm_unsubscribes u where u.workspace_id = p_ws and u.email = x and coalesce(u.reason, 'link') not in ('bounce', 'bounced')) from unnest(addrs) x
    on conflict (workspace_id, code) do update set at = excluded.at, opt_out = coalesce(excluded.opt_out, crm_forgotten.opt_out);
    delete from public.crm_unsubscribes u where u.workspace_id = p_ws and u.email = any (addrs);
    update public.crm_settings s set protected_list = array(select x from unnest(s.protected_list) x where not (x = any (addrs))), block_list = array(select x from unnest(s.block_list) x where not (x = any (addrs)))
     where s.workspace_id = p_ws and s.protected_list || s.block_list && addrs;
    update public.crm_mailboxes b set block_list = array(select x from unnest(b.block_list) x where not (x = any (addrs))) where b.workspace_id = p_ws and b.block_list && addrs;
  end if;
  perform public.crm_ctx_close(prev);
  return jsonb_build_object('emails', seen, 'notes', cardinality(notes_), 'files', cardinality(paths), 'paths', to_jsonb(paths));
end; $$;

-- ---------- looking things up on the web ----------
/* For the edge functions, before they ask: count one more look-up today. How many are left after it; null when they're all
   used, or the workspace hasn't switched it on. */
create or replace function public.crm_use_research(p_ws uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare cap integer; n integer;
begin
  select s.ai_web_daily into cap from public.crm_settings s where s.workspace_id = p_ws and s.ai_web;
  if not found then return null; end if;
  delete from public.crm_research r where r.workspace_id = p_ws and r.day < current_date - 30;
  insert into public.crm_research as r (workspace_id, day, used) values (p_ws, current_date, 1)
  on conflict (workspace_id, day) do update set used = r.used + 1 where r.used < cap returning r.used into n;
  return cap - n;
end; $$;

-- ============================================================ 16. for the edge functions only

/* A note Kanbo writes (a workflow's step, the summary of a call): {recordId, linkedIds, title, body, text, interactionId}. */
create or replace function public.crm_svc_save_note(p_ws uuid, p_note jsonb, p_actor uuid default null, p_depth integer default 0, p_run uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q jsonb := public.crm_snake(p_note); prev jsonb; n public.crm_notes;
begin
  if not exists (select 1 from public.crm_records r where r.id = public.crm_uuid(q ->> 'record_id') and r.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That record isn’t here any more.'); end if;
  prev := public.crm_ctx_open(p_actor, p_depth, case when coalesce(p_depth, 0) > 0 then 'workflow' end, p_run);
  insert into public.crm_notes (id, workspace_id, record_id, linked_ids, title, body, text, interaction_id, created_by)
  values (coalesce(public.crm_uuid(q ->> 'id'), gen_random_uuid()), p_ws, public.crm_uuid(q ->> 'record_id'), public.crm_ids(q -> 'linked_ids'), left(coalesce(q ->> 'title', ''), 500), nullif(q -> 'body', 'null'::jsonb), left(coalesce(q ->> 'text', ''), 500000), public.crm_uuid(q ->> 'interaction_id'), p_actor)
  on conflict (id) do update set title = excluded.title, body = excluded.body, text = excluded.text where crm_notes.workspace_id = p_ws
  returning * into n;
  perform public.crm_ctx_close(prev);
  return to_jsonb(n);
end; $$;

/* What the sync worked out about each record's emails and meetings: [{recordId, comms}]. Not an edit, so it isn't in the
   history, but open tables see it move. Returns how many changed. */
create or replace function public.crm_svc_set_comms(p_ws uuid, p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform public.crm_lock(p_ws);
  update public.crm_records r set comms = nullif(e.x -> 'comms', 'null'::jsonb), updated_at = clock_timestamp()
    from jsonb_array_elements(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) e(x)
   where r.id = public.crm_uuid(coalesce(e.x ->> 'recordId', e.x ->> 'record_id')) and r.workspace_id = p_ws and r.comms is distinct from nullif(e.x -> 'comms', 'null'::jsonb);
  get diagnostics n = row_count;
  return n;
end; $$;

/* Workflows that are on, but whose publisher has left (or can't open any more what sets it off): nothing starts them now, so
   the server switches them off and says so. */
create or replace function public.crm_svc_lost_workflows(p_limit integer default 100) returns table (id uuid, workspace_id uuid, gone boolean)
language sql stable security definer set search_path = public as $$
  select w.id, w.workspace_id, public.crm_role_of(w.published_by, w.workspace_id) is null
    from public.crm_workflows w cross join lateral (select coalesce((w.published -> 'trigger') -> 'config', '{}'::jsonb) as c) t
   where w.enabled and w.published is not null
     and (public.crm_role_of(w.published_by, w.workspace_id) is null
          or exists (select 1 from public.crm_objects o where o.id = public.crm_uuid(t.c ->> 'objectId') and public.crm_level_of(w.published_by, w.workspace_id, o.access) < 1)
          or exists (select 1 from public.crm_lists l join public.crm_objects o on o.id = l.object_id where l.id = public.crm_uuid(t.c ->> 'listId')
                        and least(public.crm_level_of(w.published_by, w.workspace_id, l.access), public.crm_level_of(w.published_by, w.workspace_id, o.access)) < 1))
   order by w.id limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;
/* Finished runs are kept for 30 days. A new run takes a few away; this is for where there are none. */
create or replace function public.crm_svc_tidy_runs(p_limit integer default 1000) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from public.crm_workflow_runs x where x.id in (
    select r.id from public.crm_workflow_runs r where r.finished_at < now() - interval '30 days' limit greatest(1, least(coalesce(p_limit, 1000), 5000)) for update skip locked);
  get diagnostics n = row_count;
  return n;
end; $$;
/* Is the every-minute job there (supabase/schedules/crm.sql), and would the `crm` function let it in? The function asks for
   Kanbo's own admin, with the CRON_SECRET it has: were the two secrets different every call would be turned away, and nothing
   else would say so. "ok", "job" (there isn't one) or "secret". */
create or replace function public.crm_svc_clock(p_secret text) returns text
language plpgsql stable security definer set search_path = public as $$
declare yes boolean;
begin
  if to_regclass('cron.job') is null or to_regclass('vault.decrypted_secrets') is null then return 'job'; end if;
  execute $q$select exists (select 1 from cron.job j where j.jobname = 'kanbo-crm' and coalesce((to_jsonb(j) ->> 'active')::boolean, true))$q$ into yes;
  if not yes then return 'job'; end if;
  execute $q$select exists (select 1 from vault.decrypted_secrets s where s.name = 'kanbo_cron_secret' and btrim(s.decrypted_secret, E' \t\r\n') = $1)$q$ into yes using p_secret;
  return case when yes then 'ok' else 'secret' end;
end; $$;
/* Companies with a web address nobody has looked up yet, newest first, up to p_each a workspace: only where the CRM looks companies up. */
create or replace function public.crm_svc_to_look_up(p_ws uuid default null, p_each integer default 12) returns table (id uuid, workspace_id uuid)
language sql stable security definer set search_path = public as $$
  select r.id, o.workspace_id
    from public.crm_settings s
    join public.crm_objects o on o.workspace_id = s.workspace_id and o.slug = 'companies' and o.kind = 'standard' and o.enabled
    join public.crm_attributes a on a.object_id = o.id and a.slug = 'domains' and not a.archived
    cross join lateral (select x.id from public.crm_records x left join public.crm_enrich_state e on e.record_id = x.id
       where x.object_id = o.id and x.logo_url is null
         and (e.record_id is null or e.state ->> 'next' <= to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'))
         and jsonb_typeof(x."values" -> a.id::text) = 'array' and x."values" -> a.id::text <> '[]'::jsonb
       order by x.created_at desc limit greatest(1, least(coalesce(p_each, 12), 200))) r
   where s.look_ups and (p_ws is null or s.workspace_id = p_ws);
$$;
/* How looking one up went. Again a week later when it found nothing, three times in all. */
create or replace function public.crm_svc_looked_up(p_record uuid, p_found boolean) returns void
language sql security definer set search_path = public as $$
  insert into public.crm_enrich_state as s (record_id, workspace_id, state)
  select r.id, r.workspace_id, jsonb_strip_nulls(jsonb_build_object('at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), 'tries', t.n,
      'next', case when not p_found and t.n < 3 then to_char((now() + interval '7 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') end))
    from public.crm_records r cross join lateral (select coalesce((select (e.state ->> 'tries')::integer from public.crm_enrich_state e where e.record_id = r.id), 0) + 1 as n) t
   where r.id = p_record
  on conflict (record_id) do update set state = excluded.state, updated_at = now();
$$;

/* What people call, each with its twin: crm_svc_<name>(the same arguments, p_actor, p_depth, p_run). */
create or replace function public.crm_rpcs() returns text[] language sql immutable set search_path = public as $$
  select array['crm_start', 'crm_save_records', 'crm_upsert_records', 'crm_delete_records', 'crm_merge_records', 'crm_save_entries', 'crm_delete_entries', 'crm_save_object', 'crm_delete_object', 'crm_save_attribute',
    'crm_delete_attribute', 'crm_reorder_attributes', 'crm_save_list', 'crm_duplicate_list', 'crm_delete_list', 'crm_search', 'crm_interactions', 'crm_interaction', 'crm_activity_counts', 'crm_activity_records', 'crm_log_activity', 'crm_save_activity', 'crm_delete_activity', 'crm_link_interaction',
    'crm_answer_access', 'crm_search_activity', 'crm_comment_counts', 'crm_save_activity_kind', 'crm_delete_activity_kind', 'crm_tasks', 'crm_save_task', 'crm_carry_links', 'crm_delete_task',
    'crm_publish_sequence', 'crm_publish_workflow', 'crm_restore_version',
    'crm_save_import', 'crm_delete_import', 'crm_undo_import', 'crm_import_activity', 'crm_find_duplicates', 'crm_not_duplicates', 'crm_opt_outs', 'crm_add_opt_outs', 'crm_remove_opt_out', 'crm_owned_by', 'crm_hand_over'];
$$;
do $$
declare f record; call text; src text; res text;
begin
  for f in select p.oid, p.proname, p.pronargs, p.proargnames, p.proretset, pg_get_function_arguments(p.oid) as args, pg_get_function_result(p.oid) as res
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (public.crm_rpcs()) loop
    select string_agg(format('%1$I => %1$I', a), ', ' order by n) into call from unnest(f.proargnames[1:f.pronargs]) with ordinality u(a, n);
    src := case when 'p_source' = any (f.proargnames) then 'p_source' else 'case when coalesce(p_depth, 0) > 0 then ''workflow'' end' end;
    execute format('create or replace function public.%I(%s, p_actor uuid default null, p_depth integer default 0, p_run uuid default null) returns %s language plpgsql security definer set search_path = public as $twin$
declare prev jsonb; %s
begin
  prev := public.crm_ctx_open(p_actor, p_depth, %s, p_run);
  %s
  perform public.crm_ctx_close(prev);
  %s
end; $twin$', replace(f.proname, 'crm_', 'crm_svc_'), f.args, f.res,
      case when f.proretset or f.res = 'void' then '' else 'res ' || f.res || ';' end, src,
      case when f.proretset then format('return query select * from public.%I(%s);', f.proname, call) when f.res = 'void' then format('perform public.%I(%s);', f.proname, call) else format('res := public.%I(%s);', f.proname, call) end,
      case when f.proretset or f.res = 'void' then 'return;' else 'return res;' end);
  end loop;
end $$;

-- nobody runs any of it but who it's for
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    -- the calls people make, and the sets their policies ask for (each only ever says what the caller themselves can see)
    if f.proname = any (public.crm_rpcs()) or f.proname in ('crm_my_workspaces', 'crm_admin_workspaces', 'crm_open_workspaces', 'crm_readable_objects', 'crm_writable_objects', 'crm_full_objects',
         'crm_noticed_tasks', 'crm_readable_lists', 'crm_writable_lists', 'crm_dashboards_at', 'crm_sequences_at', 'crm_workflows_at', 'crm_open_mailboxes', 'crm_file_level', 'crm_guest_hidden_projects', 'crm_save_webhook', 'crm_webhook_filters_of', 'crm_forgotten_among', 'crm_merged_into', 'crm_note_said', 'crm_projects', 'crm_summary', 'crm_link_opens', 'crm_my_mailboxes') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- Clearing old webhook events (every night, 0046) looked through every delivery for each event it took out: minutes, now
-- that a CRM's changes are events too.
do $$ begin
  if to_regclass('public.webhook_deliveries_outbox_idx') is null then create index webhook_deliveries_outbox_idx on public.webhook_deliveries (outbox_id); end if;
end $$;

-- Who may open an endpoint's delivery log: 0046's, and one rule more. When it listens for the CRM's events, or has any of
-- them in the log (100 at most are shown), only whoever manages it. Everyone who can write reads the others' logs, and could
-- see in one that something they can't open had changed, and when.
create or replace function public.webhook_can_see(w public.webhooks)
returns boolean language sql security definer stable set search_path = public as $$
  select auth.uid() is not null and (
    (w.workspace_id is null and w.created_by = auth.uid() and public.can_act())
    or (w.workspace_id is not null and public.can_write(w.workspace_id)
        and (public.webhook_can_manage(w)
             or not (w.events && public.crm_webhook_names()
                     or exists (select 1 from (select d.event from public.webhook_deliveries d where d.webhook_id = w.id order by d.created_at desc limit 100) x where x.event = any (public.crm_webhook_names()))))));
$$;
revoke execute on function public.webhook_can_see(public.webhooks) from public, anon, authenticated;


-- ============================================================ 17. Kanbo's own tables: last, and only for a moment

-- (all of them taken at once or not at all, and let go of while waiting: nobody opening a task or a file queues behind this.
-- Run again, it's due when 0054, 0058 or 0060 have brought tables that don't have their rule yet, or 0046-0048 were run again.)
select pg_temp.crm_once('kanbo', $part$
-- the CRM's two buckets (section 14)
drop policy if exists "crm files read" on storage.objects;
create policy "crm files read" on storage.objects for select to authenticated using (bucket_id = 'crm-files' and public.crm_file_level(name) >= 1);
drop policy if exists "crm files add" on storage.objects;
create policy "crm files add" on storage.objects for insert to authenticated
  with check (bucket_id = 'crm-files' and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}-[^/]+$' and public.crm_file_level(name) >= 2);
drop policy if exists "crm files delete" on storage.objects;
create policy "crm files delete" on storage.objects for delete to authenticated using (bucket_id = 'crm-files' and public.crm_file_level(name) >= 2);
drop policy if exists "crm mail read" on storage.objects;
create policy "crm mail read" on storage.objects for select to authenticated
  using (bucket_id = 'crm-mail' and split_part(name, '/', 2) = (select auth.uid())::text and split_part(name, '/', 1) in (select w::text from public.crm_my_workspaces() w));
drop policy if exists "crm mail add" on storage.objects;
create policy "crm mail add" on storage.objects for insert to authenticated
  with check (bucket_id = 'crm-mail' and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[^/]+$'
              and split_part(name, '/', 2) = (select auth.uid())::text and split_part(name, '/', 1) in (select w::text from public.crm_my_workspaces() w));
drop policy if exists "crm mail delete" on storage.objects;
create policy "crm mail delete" on storage.objects for delete to authenticated
  using (bucket_id = 'crm-mail' and split_part(name, '/', 2) = (select auth.uid())::text and split_part(name, '/', 1) in (select w::text from public.crm_my_workspaces() w));

-- What a webhook may listen to (0048's list, with 0054's if that's here,
-- and the seven above), up to 32 at once, the seven for a team's endpoint only.
do $$
declare names text[]; seven text[] := public.crm_webhook_names();
begin
  if not (seven <@ public.webhook_event_names()) then
    names := array(select distinct x from unnest(public.webhook_event_names() || seven) x order by 1);
    execute format('create or replace function public.webhook_event_names() returns text[] language sql immutable as $b$ select %L::text[] $b$', names);
    grant execute on function public.webhook_event_names() to public;
  end if;
  if not exists (select 1 from pg_constraint c where c.conrelid = 'public.webhooks'::regclass and c.conname = 'webhooks_shape' and pg_get_constraintdef(c.oid) like '%record.created%') then
    alter table public.webhooks drop constraint if exists webhooks_shape;
    execute format('alter table public.webhooks add constraint webhooks_shape check (
      public.webhook_url_ok(url)
      and cardinality(events) between 1 and 32 and events <@ public.webhook_event_names()
      and (workspace_id is not null or not (events && %L::text[]))
      and secret ~ ''^whsec_[A-Za-z0-9_-]{43}$''
      and (description is null or length(description) <= 200)
      and (last_error is null or length(last_error) <= 500)
      and (disabled_reason is null or length(disabled_reason) <= 200)
      and failure_count >= 0)', seven);
  end if;
end $$;

-- Kanbo's own tables. Its members read every shared project, guests included, but the CRM isn't for guests: its project,
-- and everything in it, is hidden from them, and from nobody else. A CRM task is an ordinary task of Kanbo's: the whole
-- team reads it. Comments, files, history and an approval's reviewers follow their task's rule. These only ever take away.
-- ("case … is not null" says nothing new: Postgres guesses that "not in (select …)" throws away half the rows, and would
-- give up the index and read every task for each page.)
do $$
declare t text;
begin
  -- (the project's people are 0058's: there when that is)
  foreach t in array array['tasks', 'projects', 'sections', 'status_updates', 'trash', 'forms', 'goals', 'automation_rules', 'custom_field_defs', 'project_members'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "crm project: who may see it" on public.%I', t);
    execute format('create policy "crm project: who may see it" on public.%I as restrictive for select to authenticated using ((case when %s then true end) is not null)', t,
      case t when 'projects' then 'id::text not in (select public.crm_guest_hidden_projects())' when 'project_members' then 'project_id::text not in (select public.crm_guest_hidden_projects())'
             else '(project_id is null or project_id not in (select public.crm_guest_hidden_projects()))' end);
  end loop;
  -- kudos and approvals ask can_see_task(), which knows nothing of the CRM. Only a guest where there's a CRM is asked more.
  -- (0060's emails on tasks and 0054's words under an update are the same, where those are there)
  foreach t in array array['approvals', 'kudos', 'email_conversations', 'task_emails', 'status_update_comments', 'status_update_reactions', 'status_update_views'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "crm project: who may see it" on public.%I', t);
    execute format('create policy "crm project: who may see it" on public.%I as restrictive for select to authenticated using ((case when not exists (select 1 from public.crm_guest_hidden_projects()) or exists (%s) then true end) is not null)', t,
      case when t like 'status%' then 'select 1 from public.status_updates u where u.id = update_id' else 'select 1 from public.tasks t where t.id = task_id' end);
  end loop;
end $$;
$part$, exists (select 1 from unnest(string_to_array(current_setting('kanbo.crm_tables'), ', ')) x where x <> 'public.webhooks'
                  and not exists (select 1 from pg_policy p where p.polrelid = to_regclass(x) and p.polname = 'crm project: who may see it'))
  or not (public.crm_webhook_names() <@ public.webhook_event_names())
  or not exists (select 1 from pg_constraint c where c.conrelid = 'public.webhooks'::regclass and c.conname = 'webhooks_shape' and pg_get_constraintdef(c.oid) like '%record.created%'));

-- 0053 asks each project's owner for an update on the team's update day. Not on the CRM's tasks, a project nobody made: this sets
-- "never" on the ones made before 0053 came. (A day somebody has chosen for it since stays.)
do $$ begin
  if exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'projects' and c.column_name = 'update_rhythm') then
    execute $q$update public.projects p set update_rhythm = '{"cadence": "never", "weekday": 5}' where p.update_rhythm is null and p.id in (select s.tasks_project_id from public.crm_settings s)$q$;
  end if;
end $$;

do $$ begin
  execute format('comment on function public.crm_rpcs() is %L', 'What people may call. The rest is for 0062, when it’s run again: ' || (current_setting('kanbo.crm_parts')::jsonb || jsonb_build_object('shape', pg_temp.crm_shape()))::text);
end $$;
drop function pg_temp.crm_once(text, text, boolean); drop function pg_temp.crm_shape(); drop function pg_temp.crm_take(boolean);
insert into public.schema_migrations (version) values ('0062') on conflict (version) do nothing;



-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0062')                       as recorded,
--   (select count(*) = 52 and bool_and(c.relrowsecurity) from pg_class c
--     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%') as rls_on_every_table,
--   (select bool_and(not has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
--           and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)) from pg_class c
--     where c.relnamespace = 'public'::regnamespace and c.relname in ('crm_unique', 'crm_search_index', 'crm_interactions',
--       'crm_interaction_records', 'crm_mailbox_state', 'crm_events', 'crm_hooks', 'crm_workflow_secrets', 'crm_import_items',
--       'crm_not_duplicates', 'crm_merged', 'crm_summaries', 'crm_forgotten', 'crm_forget_keys', 'crm_research', 'crm_enrich_state', 'crm_webhook_filters', 'crm_webhook_queue')) as service_only,
--   (select bool_and(not has_column_privilege('authenticated', 'public.crm_mailboxes', c, 'select'))
--      from unnest('{block_list,signature,signatures,default_signature,send_as,older_to,error}'::text[]) c) as mailboxes_private,
--   (select bool_and(not has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate')) from pg_class c
--     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%') as anon_has_nothing,
--   (select bool_and(not has_table_privilege('authenticated', c.oid, 'insert,update,delete')) from pg_class c
--     where c.relnamespace = 'public'::regnamespace and c.relname in ('crm_objects', 'crm_attributes', 'crm_lists', 'crm_records',
--       'crm_entries', 'crm_changes', 'crm_task_links', 'crm_mailboxes', 'crm_enrollments', 'crm_outbox', 'crm_workflow_runs',
--       'crm_unsubscribes', 'crm_activity_kinds', 'crm_imports', 'crm_workflow_versions')) as written_by_functions_only,
--   (select bool_and(to_regproc('public.' || r) is not null and to_regproc('public.' || replace(r, 'crm_', 'crm_svc_')) is not null)
--      from unnest(public.crm_rpcs()) r)                                                          as every_function_and_its_twin,
--   not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\_%'
--     and (has_function_privilege('anon', p.oid, 'execute')
--          or (p.proname like 'crm\_svc\_%' and has_function_privilege('authenticated', p.oid, 'execute'))
--          or not coalesce(p.proconfig::text like '%search_path=public%', false)))                 as functions_closed,
--   (select count(*) = 5 from jsonb_array_elements(public.crm_seed()))                             as seed,
--   public.crm_webhook_names() <@ public.webhook_event_names() and exists (select 1 from pg_constraint c where c.conrelid = 'public.webhooks'::regclass
--     and c.conname = 'webhooks_shape' and c.convalidated and pg_get_constraintdef(c.oid) like '%record.created%') as webhooks,
--   exists (select 1 from storage.buckets b where b.id = 'crm-files' and not b.public and b.file_size_limit = 26214400)
--     and exists (select 1 from storage.buckets b where b.id = 'crm-mail' and not b.public and b.file_size_limit = 20971520) as private_files,
--   (select count(*) = 12 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
--     and tablename like 'crm\_%')                                                                 as live_updates,
--   exists (select 1 from pg_trigger where tgrelid = 'public.crm_notices'::regclass and tgname = 'crm_c_out') as notices_go_out,
--   (select count(*) >= 11 from pg_policies where schemaname = 'public' and policyname = 'crm project: who may see it'
--     and permissive = 'RESTRICTIVE' and cmd = 'SELECT')                                          as hidden_from_guests;
-- <<<<<<<<<< end of 0062_crm.sql <<<<<<<<<<

-- >>>>>>>>>> schedules/crm.sql >>>>>>>>>>
-- KANBO CRM: its clock. Every minute the `crm` function reads new email and meetings, sends what's due, and carries on
-- the workflows and sequences that were waiting. (While someone has the CRM open it does this by itself: this is for when
-- nobody has.) One job, five small requests: Supabase gives each about two seconds of work, so email, reading mailboxes,
-- what starts a workflow, workflows under way and tidying up never wait for one another. It asks for nothing until a workspace has opened the CRM. Safe to run again. If the scheduler or its secret
-- isn't set up (DEPLOYMENT.md, step 5), it's left out and everything else still works; the check says so.
do $clock$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regnamespace('net') is null or to_regclass('vault.secrets') is null then
    raise notice 'The CRM''s every-minute job was left out: pg_cron, pg_net or the Vault is off.';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'kanbo_cron_secret') then
    raise notice 'The CRM''s every-minute job was left out: the Vault has no kanbo_cron_secret (DEPLOYMENT.md, step 5c).';
    return;
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'kanbo-crm';
  perform cron.schedule('kanbo-crm', '* * * * *', $job$
  select net.http_post(
    url := 'https://htnchiljplrnjkwimgla.supabase.co/functions/v1/crm?action=tick&part=' || part,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'kanbo_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  from unnest(array['email', 'sync', 'workflows', 'runs', 'upkeep']) as part
  where exists (select 1 from public.crm_settings);
  $job$);
end $clock$;

-- counts something that may not exist here (null when it can't): the check below uses it
create or replace function pg_temp.kanbo_n(q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute q into n;
  return n;
exception when others then
  return null;
end $$;

-- VERIFY
-- select
--   coalesce(pg_temp.kanbo_n('select count(*) from cron.job where jobname = ''kanbo-crm'' and active'), 0) = 1 as every_minute_job;
-- <<<<<<<<<< end of schedules/crm.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0062 as (
    select
      exists (select 1 from public.schema_migrations where version = '0062')                       as recorded,
      (select count(*) = 52 and bool_and(c.relrowsecurity) from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%') as rls_on_every_table,
      (select bool_and(not has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
              and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)) from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname in ('crm_unique', 'crm_search_index', 'crm_interactions',
          'crm_interaction_records', 'crm_mailbox_state', 'crm_events', 'crm_hooks', 'crm_workflow_secrets', 'crm_import_items',
          'crm_not_duplicates', 'crm_merged', 'crm_summaries', 'crm_forgotten', 'crm_forget_keys', 'crm_research', 'crm_enrich_state', 'crm_webhook_filters', 'crm_webhook_queue')) as service_only,
      (select bool_and(not has_column_privilege('authenticated', 'public.crm_mailboxes', c, 'select'))
         from unnest('{block_list,signature,signatures,default_signature,send_as,older_to,error}'::text[]) c) as mailboxes_private,
      (select bool_and(not has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate')) from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\_%') as anon_has_nothing,
      (select bool_and(not has_table_privilege('authenticated', c.oid, 'insert,update,delete')) from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname in ('crm_objects', 'crm_attributes', 'crm_lists', 'crm_records',
          'crm_entries', 'crm_changes', 'crm_task_links', 'crm_mailboxes', 'crm_enrollments', 'crm_outbox', 'crm_workflow_runs',
          'crm_unsubscribes', 'crm_activity_kinds', 'crm_imports', 'crm_workflow_versions')) as written_by_functions_only,
      (select bool_and(to_regproc('public.' || r) is not null and to_regproc('public.' || replace(r, 'crm_', 'crm_svc_')) is not null)
         from unnest(public.crm_rpcs()) r)                                                          as every_function_and_its_twin,
      not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\_%'
        and (has_function_privilege('anon', p.oid, 'execute')
             or (p.proname like 'crm\_svc\_%' and has_function_privilege('authenticated', p.oid, 'execute'))
             or not coalesce(p.proconfig::text like '%search_path=public%', false)))                 as functions_closed,
      (select count(*) = 5 from jsonb_array_elements(public.crm_seed()))                             as seed,
      public.crm_webhook_names() <@ public.webhook_event_names() and exists (select 1 from pg_constraint c where c.conrelid = 'public.webhooks'::regclass
        and c.conname = 'webhooks_shape' and c.convalidated and pg_get_constraintdef(c.oid) like '%record.created%') as webhooks,
      exists (select 1 from storage.buckets b where b.id = 'crm-files' and not b.public and b.file_size_limit = 26214400)
        and exists (select 1 from storage.buckets b where b.id = 'crm-mail' and not b.public and b.file_size_limit = 20971520) as private_files,
      (select count(*) = 12 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
        and tablename like 'crm\_%')                                                                 as live_updates,
      exists (select 1 from pg_trigger where tgrelid = 'public.crm_notices'::regclass and tgname = 'crm_c_out') as notices_go_out,
      (select count(*) >= 11 from pg_policies where schemaname = 'public' and policyname = 'crm project: who may see it'
        and permissive = 'RESTRICTIVE' and cmd = 'SELECT')                                          as hidden_from_guests
  ),
  vcrm as (
    select
      coalesce(pg_temp.kanbo_n('select count(*) from cron.job where jobname = ''kanbo-crm'' and active'), 0) = 1 as every_minute_job
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0062 v, jsonb_each(to_jsonb(v)) e) as "0062",
  (select bool_and(e.value = 'true'::jsonb) from vcrm v, jsonb_each(to_jsonb(v)) e) as "crm",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0062 ' || e.key as k from v0062 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select 'crm ' || e.key as k from vcrm v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
