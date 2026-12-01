-- ============================================================
-- KANBO — email in Kanbo, phase 1 (2026-12-01).
--
-- Three things, with any email provider (no mailbox sign-in):
--   1. Forward or BCC an email to your private address
--      (task-<token>@reply.kanbo.co.uk) and it becomes a task in the place
--      you chose (a project you can edit, or Personal).
--   2. Kanbo's notice emails about a task can be answered: the reply
--      (to re-<token>@…, one per task and person) becomes your comment.
--   3. Once a business's OWNER switches it on, its people can email someone
--      outside Kanbo from a team task ("Ann Smith via Kanbo",
--      conv-<token>@…), and replies come back onto the task.
--
-- What this file adds (it changes no existing table, column, policy or
-- function; everything below is new; one trigger is on its own table, and one,
-- trg_email_workspace_since, notes when each new business was made, in
-- email_workspace_settings, because workspaces.created_at is the owner's to
-- write):
--   1. tables: email_config (the switches), email_workspace_settings (each
--      business's outbound switch and since when it has existed), email_prefs,
--      email_tokens, email_senders,
--      email_conversations and task_emails (the two a signed-in person reads:
--      rows of tasks they can see, through can_see_task, so they follow 0058
--      whichever of the two runs first), email_inbound_log and
--      email_suppressions.
--   2. who may: version-agnostic person checks (0058's helpers when they're
--      in, 0043's rule when not), the outbound rules and caps.
--   3. client functions (signed in): email_status, email_my_settings,
--      email_regenerate_address, email_set_place, email_set_replies,
--      email_remove_sender, email_confirm_sender, email_business_settings,
--      email_set_outbound, email_task_rights, email_decide_held,
--      email_decide_reply, email_delete_message.
--   4. service functions (the email-inbound, email-send, notify and
--      daily-reminders edge functions; never a signed-in person).
--   5. Inbox notices for mail on a task (trigger on task_emails).
--
-- Live safety: nothing shows and nothing is sent until email_config.enabled
-- AND email_config.ready_at is set, and ready_at is set only by a correctly
-- signed email to hello@<inbound_domain> (DEPLOYMENT.md Step 21.8). Emailing
-- people outside Kanbo then stays off in every business until its owner
-- switches it on. Switch everything off again with
--   update public.email_config set enabled = false;
-- only emailing outsiders with
--   update public.email_config set outbound_enabled = false;
--
-- Needs 0042, 0043, 0046 and 0047. Works with or without 0048–0058 (and with
-- 0058's Project access switch off or on) and with or without 0059.
-- Safe to run again. The undo is supabase/rollback/0060_email_undo.sql.
-- ============================================================

do $pre$
begin
  if to_regclass('public.schema_migrations') is null
     or (select count(*) from public.schema_migrations where version in ('0042', '0043', '0046', '0047')) < 4
     or to_regprocedure('public.can_act()') is null
     or to_regprocedure('public.ws_role(uuid)') is null
     or to_regprocedure('public.can_see_task(uuid)') is null
     or to_regprocedure('public.can_edit_task(uuid)') is null
     or to_regprocedure('public.can_edit_project(uuid)') is null
     or to_regprocedure('public.is_task_audience(uuid,uuid,uuid)') is null
     or to_regprocedure('public.api_rate_hit(text,integer,integer)') is null
     or to_regprocedure('public.user_can_act(uuid)') is null
     or to_regprocedure('public.user_ws_role(uuid,uuid)') is null
     or to_regprocedure('public.notif_on(uuid,text)') is null
     or to_regprocedure('public.kanbo_uuid(text)') is null
     or to_regclass('public.rate_limits') is null or to_regclass('public.trash') is null
     or to_regclass('public.trash_ids') is null or to_regclass('public.storage_cleanup') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'activity' and column_name = 'meta') then
    raise exception '0060 needs 0042, 0043, 0046 and 0047 first: run them, then this file';
  end if;
end $pre$;

-- ---------- 1. tables ----------
-- 1a. the switches (one row; the SQL editor changes it, nobody else)
create table if not exists public.email_config (
  id               boolean primary key default true check (id),
  inbound_domain   text not null default 'reply.kanbo.co.uk' check (inbound_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  enabled          boolean not null default true,
  outbound_enabled boolean not null default true,
  daily_send_cap   integer not null default 90 check (daily_send_cap between 0 and 100000),
  ready_at         timestamptz,
  updated_at       timestamptz not null default now()
);
insert into public.email_config (id) values (true) on conflict (id) do nothing;

-- 1b. each business's "email people outside Kanbo" switch (no row = off)
create table if not exists public.email_workspace_settings (
  workspace_id  uuid primary key references public.workspaces (id) on delete cascade,
  outbound_on   boolean not null default false,
  blocked       boolean not null default false,
  set_by        uuid references auth.users (id) on delete set null,
  set_at        timestamptz,
  first_seen_at timestamptz
);
-- since when the business has existed, for the 7-day rule [O1]: noted by the server (the trigger
-- below), never workspaces.created_at alone, which its owner can write. A business that was already
-- there counts from its created date, but never from before its owner's account was made (a date
-- only the server writes) nor after now: backdating it can't skip the 7 days. Only a missing day is
-- filled, so running this again changes nothing.
alter table public.email_workspace_settings add column if not exists first_seen_at timestamptz;
insert into public.email_workspace_settings (workspace_id, first_seen_at)
select w.id, least(greatest(w.created_at, coalesce(u.created_at, now())), now())
  from public.workspaces w left join auth.users u on u.id = w.owner_id
on conflict (workspace_id) do update set first_seen_at = coalesce(public.email_workspace_settings.first_seen_at, excluded.first_seen_at);

create or replace function public.email_trg_workspace_since() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.email_workspace_settings (workspace_id, first_seen_at) values (new.id, now())
    on conflict (workspace_id) do nothing;
  exception when others then
    null;   -- never stands in the way of making a business (no row: it counts as new when switched on)
  end;
  return null;
end $$;
drop trigger if exists trg_email_workspace_since on public.workspaces;
create trigger trg_email_workspace_since after insert on public.workspaces
  for each row execute function public.email_trg_workspace_since();

-- 1c. a person's place for forwarded mail (null workspace = Personal) and replies switch
create table if not exists public.email_prefs (
  user_id           uuid primary key references auth.users (id) on delete cascade,
  dest_workspace_id uuid,
  dest_project_id   text not null default 'p-personal',
  replies_on        boolean not null default true,
  updated_at        timestamptz not null default now()
);

-- 1d. conversations with people outside Kanbo (task_id has no FK: a thread survives the bin)
create table if not exists public.email_conversations (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid not null,
  workspace_id      uuid not null,
  subject           text not null default '' check (length(subject) <= 300),
  participants      text[] not null default '{}',
  auto_participants text[] not null default '{}',
  created_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  last_message_at   timestamptz,
  constraint email_conversations_people check (cardinality(participants) + cardinality(auto_participants) <= 50)
);
create index if not exists email_conversations_task_idx on public.email_conversations (task_id);

-- 1e. every routing token (never readable by a client)
create table if not exists public.email_tokens (
  token           text primary key check (token ~ '^[0-9a-f]{32}$'),
  id              uuid not null default gen_random_uuid(),   -- names the row without its secret (rate limits)
  kind            text not null check (kind in ('task', 'reply', 'conv')),
  user_id         uuid references auth.users (id) on delete cascade,
  task_id         uuid,
  conversation_id uuid references public.email_conversations (id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  constraint email_tokens_shape check (
    (kind = 'task' and user_id is not null and task_id is null and conversation_id is null)
    or (kind = 'reply' and user_id is not null and task_id is not null and conversation_id is null)
    or (kind = 'conv' and conversation_id is not null))
);
alter table public.email_tokens add column if not exists id uuid not null default gen_random_uuid();
create unique index if not exists email_tokens_id_idx on public.email_tokens (id);
create unique index if not exists email_tokens_task_live_idx on public.email_tokens (user_id) where kind = 'task' and revoked_at is null;
create unique index if not exists email_tokens_reply_idx on public.email_tokens (task_id, user_id) where kind = 'reply';
create unique index if not exists email_tokens_conv_idx on public.email_tokens (conversation_id) where kind = 'conv';

-- 1f. extra addresses a person sends from (verified by a link; max 5)
create table if not exists public.email_senders (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users (id) on delete cascade,
  address        text not null,
  verify_hash    text,
  verify_sent_at timestamptz,
  verified_at    timestamptz,
  created_at     timestamptz not null default now(),
  unique (user_id, address)
);
create unique index if not exists email_senders_verified_idx on public.email_senders (address) where verified_at is not null;

-- 1g. the mail on a task (client-readable: rows of tasks you can see)
create table if not exists public.task_emails (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null,
  conversation_id     uuid references public.email_conversations (id) on delete cascade,
  kind                text not null check (kind in ('original', 'outbound', 'inbound', 'reply')),
  status              text not null check (status in ('shown', 'held', 'sending', 'sent', 'failed', 'bounced')),
  held_reason         text check (held_reason in ('stranger', 'failed_checks', 'unconfirmed', 'looks_automated', 'no_access')),
  from_address        text,
  from_name           text,
  sender_user_id      uuid references auth.users (id) on delete set null,
  to_addresses        text[] not null default '{}',
  cc_addresses        text[] not null default '{}',
  subject             text check (length(subject) <= 300),
  body_text           text check (length(body_text) <= 50000),
  body_truncated      boolean not null default false,
  attachment_ids      uuid[] not null default '{}',
  attachments_pending boolean not null default false,
  skipped_attachments jsonb not null default '[]'::jsonb,
  verified            boolean,
  comment_id          uuid,
  request_id          uuid,
  error               text check (length(error) <= 500),
  held_until          timestamptz,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz,
  -- private to the functions (readable, unused by the app)
  auth                jsonb,
  resend_id           text,
  message_id          text,
  attachment_paths    text[] not null default '{}',
  attempt_at          timestamptz,
  constraint task_emails_held_reason check (held_reason is null or status = 'held')
);
create index if not exists task_emails_task_idx on public.task_emails (task_id, created_at);
create index if not exists task_emails_conv_idx on public.task_emails (conversation_id, created_at);
create unique index if not exists task_emails_resend_once_idx on public.task_emails (resend_id, task_id, kind)
  where resend_id is not null and kind <> 'outbound';
create unique index if not exists task_emails_request_idx on public.task_emails (sender_user_id, request_id) where kind = 'outbound';
create index if not exists task_emails_outbound_resend_idx on public.task_emails (resend_id) where kind = 'outbound';
create index if not exists task_emails_held_idx on public.task_emails (held_until) where status = 'held';
create index if not exists task_emails_sending_idx on public.task_emails (created_at) where status = 'sending';

-- 1h. every delivery from Resend, once per (email, address): idempotency and audit (kept 30 days)
create table if not exists public.email_inbound_log (
  id              bigserial primary key,
  resend_email_id text not null,
  address         text not null,
  status          text not null check (status in ('claimed', 'done', 'dropped', 'held', 'failed')),
  reason          text,
  attempts        integer not null default 1,
  claimed_at      timestamptz,
  done_at         timestamptz,
  user_id         uuid,
  task_id         uuid,
  from_address    text,
  created_at      timestamptz not null default now(),
  unique (resend_email_id, address)
);
create index if not exists email_inbound_log_created_idx on public.email_inbound_log (created_at);

-- 1i. addresses that complained or bounced for good: nothing more is sent to them
create table if not exists public.email_suppressions (
  address    text primary key,
  reason     text not null check (reason in ('complained', 'bounced')),
  created_at timestamptz not null default now()
);

-- RLS on everywhere; a signed-in person reads only the two thread tables, and writes nothing
do $rls$
declare t text;
begin
  foreach t in array array['email_config', 'email_workspace_settings', 'email_prefs', 'email_tokens', 'email_senders',
                           'email_conversations', 'task_emails', 'email_inbound_log', 'email_suppressions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $rls$;
revoke all on sequence public.email_inbound_log_id_seq from public, anon, authenticated;
grant select on public.task_emails, public.email_conversations to authenticated;

drop policy if exists "email threads of tasks you can see" on public.email_conversations;
create policy "email threads of tasks you can see" on public.email_conversations
  for select to authenticated using (public.can_see_task(task_id));
-- a held emailed reply is its author's alone until they post it
drop policy if exists "email on tasks you can see" on public.task_emails;
create policy "email on tasks you can see" on public.task_emails
  for select to authenticated using (public.can_see_task(task_id) and (kind <> 'reply' or status <> 'held' or sender_user_id = auth.uid()));

do $pub$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_emails') then
      alter publication supabase_realtime add table public.task_emails;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'email_conversations') then
      alter publication supabase_realtime add table public.email_conversations;
    end if;
  end if;
end $pub$;

-- ---------- 2. small helpers ----------
create or replace function public.email_on() returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce((select c.enabled and c.ready_at is not null from public.email_config c where c.id), false);
$$;

create or replace function public.email_domain() returns text
language sql security definer stable set search_path = public as $$
  select coalesce((select c.inbound_domain from public.email_config c where c.id), 'reply.kanbo.co.uk');
$$;

create or replace function public.email_new_token() returns text
language sql volatile set search_path = public as $$
  select replace(gen_random_uuid()::text, '-', '');
$$;

-- a strict address: lower case, one @, a dotted domain (the same pattern as emailIn/addresses.ts)
create or replace function public.email_addr_ok(p text) returns boolean
language sql immutable set search_path = public as $$
  select p is not null and length(p) <= 254 and length(split_part(p, '@', 1)) <= 64
     and p ~ '^[a-z0-9_%+''-]+(\.[a-z0-9_%+''-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$';
$$;

create or replace function public.email_msgid_ok(p text) returns boolean
language sql immutable set search_path = public as $$
  select p is not null and p ~ '^<[!-;=?-~]{1,250}>$';
$$;

-- a name that can stand in a From header: NFKC first (full-width and other compatibility forms of
-- @, :// and brackets become the plain ones), then no controls, invisible format characters
-- (bidi, zero-width, soft hyphen, tags…) or look-alikes of @ : / < > ", no addresses, links or
-- "via", at most 40 characters. emailIn/addresses.ts safeName() is the same, character for character.
create or replace function public.email_safe_name(p_text text, p_fallback text) returns text
language plpgsql immutable set search_path = public as $$
declare s text := coalesce(p_text, '');
begin
  begin
    s := normalize(s, nfkc);
  exception when others then
    null;
  end;
  s := regexp_replace(s, '[[:cntrl:]' || U&'\0001-\001F\007F-\009F' || ']', ' ', 'g');
  s := regexp_replace(s, '[' || U&'\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF9-\FFFB\+01D173-\+01D17A\+0E0000-\+0E03FF' || ']', '', 'g');
  s := regexp_replace(s, '[' || U&'\02C2\02C3\2039\203A\2044\2215\2236\2329\232A\27E8\27E9\29F8\3008\3009\201C\201D\201E\201F\02D0\A789' || ']', ' ', 'g');
  s := regexp_replace(s, '://', ' ', 'g');
  s := regexp_replace(s, 'www\.', ' ', 'gi');
  s := regexp_replace(s, '\mvia\M', ' ', 'gi');
  s := regexp_replace(s, '[@"<>;,]', ' ', 'g');
  s := btrim(regexp_replace(s, '\s+', ' ', 'g'));
  s := btrim(left(s, 40));
  return case when s = '' then p_fallback else s end;
end $$;

-- a person's own name (never their email)
create or replace function public.email_person_name(p_user uuid) returns text
language sql security definer stable set search_path = public as $$
  select public.email_safe_name((select nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '')
                                   from public.profiles p where p.id = p_user), 'A Kanbo user');
$$;

-- the task is gone for good: not there, not in the bin on its own, not inside a binned project
create or replace function public.email_gone_for_good(p_task uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select not exists (select 1 from public.tasks where id = p_task)
     and not exists (select 1 from public.trash_ids i join public.trash t on t.id = i.trash_id where i.id = p_task and t.restored_at is null)
     and not exists (select 1 from public.trash t where t.item_id = p_task and t.restored_at is null);
$$;

create or replace function public.email_guard() returns void
language plpgsql security definer stable set search_path = public as $$
begin
  if auth.uid() is null or not public.can_act() then raise exception 'not authorized'; end if;
  if not public.email_on() then raise exception 'email is off'; end if;
end $$;

-- one rate limit; refused => 'email: rate_limited' with the seconds to wait as the detail
create or replace function public.email_cap(p_key text, p_window integer, p_max integer) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if p_max <= 0 then raise exception 'email: rate_limited' using detail = p_window::text; end if;
  select * into r from public.api_rate_hit(p_key, p_window, p_max);
  if not r.allowed then raise exception 'email: rate_limited' using detail = r.retry_after::text; end if;
end $$;

-- ---------- 3. who may (version-agnostic: 0058's helpers when they're in, 0043's rule when not) ----------
create or replace function public.email_user_can_see_task(p_user uuid, p_task uuid) returns boolean
language plpgsql security definer stable set search_path = public as $$
declare t record; ok boolean;
begin
  if p_user is null or p_task is null then return false; end if;
  if to_regprocedure('public.user_can_see_task(uuid,uuid)') is not null then
    execute 'select public.user_can_see_task($1, $2)' into ok using p_user, p_task;
    return coalesce(ok, false);
  end if;
  select tk.workspace_id, tk.user_id into t from public.tasks tk where tk.id = p_task;
  if not found then return false; end if;
  if t.workspace_id is null then return t.user_id = p_user and public.user_can_act(p_user); end if;
  return public.user_ws_role(p_user, t.workspace_id) <> 'none';
end $$;

create or replace function public.email_user_can_comment(p_user uuid, p_task uuid) returns boolean
language plpgsql security definer stable set search_path = public as $$
declare t record; r integer;
begin
  if not public.email_user_can_see_task(p_user, p_task) then return false; end if;
  select tk.workspace_id, tk.project_id into t from public.tasks tk where tk.id = p_task;
  if t.workspace_id is null then return true; end if;
  if to_regprocedure('public.user_project_rank(uuid,uuid,text)') is not null then
    execute 'select public.user_project_rank($1, $2, $3)' into r using p_user, t.workspace_id, t.project_id;
    return coalesce(r, 0) >= 2;
  end if;
  return true;   -- before 0058 everyone who sees a team task comments on it (guests too)
end $$;

-- null: this person may email outsiders from this task; else why not
create or replace function public.email_send_block(p_user uuid, p_task uuid) returns text
language plpgsql security definer stable set search_path = public as $$
declare c public.email_config; t record; s public.email_workspace_settings;
begin
  select * into c from public.email_config where id;
  if not found or not (c.enabled and c.ready_at is not null and c.outbound_enabled) then return 'off'; end if;
  select tk.workspace_id into t from public.tasks tk where tk.id = p_task;
  if not found then return 'not_allowed'; end if;
  if t.workspace_id is null then return 'personal'; end if;
  select * into s from public.email_workspace_settings where workspace_id = t.workspace_id;
  if not found or not s.outbound_on or s.blocked then return 'business_off'; end if;
  if not public.user_can_act(p_user)
     or public.user_ws_role(p_user, t.workspace_id) not in ('owner', 'admin', 'member')
     or not public.email_user_can_comment(p_user, p_task) then
    return 'not_allowed';
  end if;
  return null;
end $$;

-- may this person's forwarded mail become tasks in this place?
create or replace function public.email_user_can_add_to(p_user uuid, p_ws uuid, p_project text) returns boolean
language plpgsql security definer stable set search_path = public as $$
declare pid uuid := public.kanbo_uuid(p_project); r integer;
begin
  if not public.user_can_act(p_user) then return false; end if;
  if p_ws is null then return p_project = 'p-personal'; end if;
  if pid is null then return false; end if;   -- a team place needs a project (until "no project" lands)
  if not exists (select 1 from public.projects p where p.id = pid and p.workspace_id = p_ws and p.archived_at is null) then return false; end if;
  if public.user_ws_role(p_user, p_ws) not in ('owner', 'admin', 'member') then return false; end if;
  if to_regprocedure('public.user_project_rank(uuid,uuid,text)') is not null then
    execute 'select public.user_project_rank($1, $2, $3)' into r using p_user, p_ws, p_project;
    return coalesce(r, 0) >= 3;
  end if;
  return true;
end $$;

-- the Kanbo account this address signs in with (a confirmed one), else null
create or replace function public.email_kanbo_user(p_address text) returns uuid
language sql security definer stable set search_path = public as $$
  select u.id from auth.users u
   where lower(u.email) = lower(btrim(p_address)) and u.email_confirmed_at is not null
   order by u.created_at limit 1;
$$;

-- ---------- 4. settings ----------
create or replace function public.email_task_token(p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare tok text;
begin
  select token into tok from public.email_tokens where kind = 'task' and user_id = p_user and revoked_at is null;
  if tok is null then
    insert into public.email_tokens (token, kind, user_id) values (public.email_new_token(), 'task', p_user) on conflict do nothing;
    select token into tok from public.email_tokens where kind = 'task' and user_id = p_user and revoked_at is null;
  end if;
  return tok;
end $$;

create or replace function public.email_settings_json(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.email_prefs; dom text := public.email_domain();
begin
  insert into public.email_prefs (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into p from public.email_prefs where user_id = p_user;
  return jsonb_build_object(
    'address', 'task-' || public.email_task_token(p_user) || '@' || dom,
    'domain', dom,
    'place', jsonb_build_object('workspaceId', p.dest_workspace_id, 'projectId', p.dest_project_id),
    'placeOk', public.email_user_can_add_to(p_user, p.dest_workspace_id, p.dest_project_id),
    'repliesOn', p.replies_on,
    'accountEmail', coalesce((select lower(u.email) from auth.users u where u.id = p_user), ''),
    'senders', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'address', s.address, 'verified', s.verified_at is not null,
                                                              'sentAt', s.verify_sent_at) order by s.created_at, s.id)
                           from public.email_senders s where s.user_id = p_user), '[]'::jsonb));
end $$;

create or replace function public.email_status() returns jsonb
language plpgsql security definer stable set search_path = public as $$
declare c public.email_config;
begin
  select * into c from public.email_config where id;
  if not found then return jsonb_build_object('on', false, 'enabled', false, 'ready', false, 'outbound', false, 'domain', ''); end if;
  return jsonb_build_object('on', c.enabled and c.ready_at is not null and auth.uid() is not null and public.can_act(),
                            'enabled', c.enabled, 'ready', c.ready_at is not null, 'outbound', c.outbound_enabled,
                            'domain', c.inbound_domain);
end $$;

create or replace function public.email_my_settings() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.email_guard();
  return public.email_settings_json(auth.uid());
end $$;

create or replace function public.email_regenerate_address() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  perform public.email_guard();
  select * into r from public.api_rate_hit('kanbo:email:regen:' || auth.uid(), 86400, 10);
  if not r.allowed then raise exception 'too many'; end if;
  update public.email_tokens set revoked_at = now() where kind = 'task' and user_id = auth.uid() and revoked_at is null;
  insert into public.email_tokens (token, kind, user_id) values (public.email_new_token(), 'task', auth.uid());
  return public.email_settings_json(auth.uid());
end $$;

create or replace function public.email_set_place(p_workspace uuid, p_project text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pid uuid := public.kanbo_uuid(p_project);
begin
  perform public.email_guard();
  if p_workspace is null then
    if p_project is distinct from 'p-personal' then raise exception 'project not found'; end if;
  else
    if pid is null or not exists (select 1 from public.projects p where p.id = pid and p.workspace_id = p_workspace and p.archived_at is null)
       or not public.can_see_project(pid) then
      raise exception 'project not found';
    end if;
    if not public.can_edit_project(pid) or not public.email_user_can_add_to(auth.uid(), p_workspace, p_project) then
      raise exception 'not authorized';
    end if;
  end if;
  insert into public.email_prefs (user_id, dest_workspace_id, dest_project_id, updated_at)
  values (auth.uid(), p_workspace, p_project, now())
  on conflict (user_id) do update set dest_workspace_id = excluded.dest_workspace_id, dest_project_id = excluded.dest_project_id, updated_at = now();
  return public.email_settings_json(auth.uid());
end $$;

create or replace function public.email_set_replies(p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.email_guard();
  insert into public.email_prefs (user_id, replies_on, updated_at) values (auth.uid(), coalesce(p_on, true), now())
  on conflict (user_id) do update set replies_on = excluded.replies_on, updated_at = now();
  return public.email_settings_json(auth.uid());
end $$;

create or replace function public.email_remove_sender(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.email_guard();
  delete from public.email_senders where id = p_id and user_id = auth.uid();
  if not found then raise exception 'not found'; end if;
  return public.email_settings_json(auth.uid());
end $$;

create or replace function public.email_confirm_sender(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.email_senders;
begin
  perform public.email_guard();
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then raise exception 'link not valid'; end if;
  select * into s from public.email_senders
   where user_id = auth.uid() and verified_at is null and verify_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then raise exception 'link not valid'; end if;
  if s.verify_sent_at is null or s.verify_sent_at < now() - interval '24 hours' then raise exception 'link expired'; end if;
  if exists (select 1 from public.email_senders o where o.address = s.address and o.verified_at is not null and o.user_id <> auth.uid())
     or exists (select 1 from auth.users u where lower(u.email) = s.address and u.id <> auth.uid()) then
    raise exception 'already';
  end if;
  update public.email_senders set verified_at = now(), verify_hash = null where id = s.id;
  return jsonb_build_object('ok', true, 'address', s.address);
end $$;

-- ---------- 5. a business's outbound switch ----------
-- since when the business has existed (server-noted; a business with no note counts as new)
create or replace function public.email_business_since(p_workspace uuid) returns timestamptz
language sql security definer stable set search_path = public as $$
  select coalesce((select s.first_seen_at from public.email_workspace_settings s where s.workspace_id = p_workspace), now());
$$;

create or replace function public.email_business_json(p_workspace uuid) returns jsonb
language sql security definer stable set search_path = public as $$
  select jsonb_build_object(
    'workspaceId', w.id,
    'outboundOn', coalesce(s.outbound_on, false) and not coalesce(s.blocked, false),
    'blocked', coalesce(s.blocked, false),
    'canChange', public.ws_role(w.id) = 'owner',
    'oldEnough', public.email_business_since(w.id) <= now() - interval '7 days',
    'sentToday', (select count(*)::int from public.task_emails e join public.email_conversations c on c.id = e.conversation_id
                   where c.workspace_id = w.id and e.kind = 'outbound' and e.status in ('sending', 'sent', 'bounced')
                     and e.created_at > now() - interval '1 day'),
    'dailyCap', 150)
  from public.workspaces w left join public.email_workspace_settings s on s.workspace_id = w.id
  where w.id = p_workspace;
$$;

create or replace function public.email_business_settings(p_workspace uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.email_guard();
  -- the people who could send from it (guests never can): not a guest, not an outsider
  if p_workspace is null or public.ws_role(p_workspace) not in ('owner', 'admin', 'member') then raise exception 'not authorized'; end if;
  insert into public.email_workspace_settings (workspace_id, first_seen_at) values (p_workspace, now()) on conflict (workspace_id) do nothing;
  return public.email_business_json(p_workspace);
end $$;

create or replace function public.email_set_outbound(p_workspace uuid, p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.email_workspace_settings;
begin
  perform public.email_guard();
  if p_workspace is null or public.ws_role(p_workspace) <> 'owner' then raise exception 'not authorized'; end if;
  select * into s from public.email_workspace_settings where workspace_id = p_workspace;
  if coalesce(p_on, false) then
    if coalesce(s.blocked, false) then raise exception 'blocked'; end if;
    if public.email_business_since(p_workspace) > now() - interval '7 days' then raise exception 'too new'; end if;
  end if;
  insert into public.email_workspace_settings (workspace_id, outbound_on, set_by, set_at, first_seen_at)
  values (p_workspace, coalesce(p_on, false), auth.uid(), now(), now())
  on conflict (workspace_id) do update set outbound_on = excluded.outbound_on, set_by = excluded.set_by, set_at = excluded.set_at;
  return public.email_business_json(p_workspace);
end $$;

-- ---------- 6. a task's email: what may I do here, and the held mail ----------
create or replace function public.email_task_rights(p_task uuid) returns jsonb
language plpgsql security definer stable set search_path = public as $$
declare t record; blk text; me uuid := auth.uid(); role text;
begin
  if me is null or not public.can_act() or not public.email_on() then
    return jsonb_build_object('canRead', false, 'canSend', false, 'sendBlock', 'off', 'canDecideHeld', false, 'canDeleteAny', false, 'isBusinessOwner', false);
  end if;
  if p_task is null or not public.can_see_task(p_task) then
    return jsonb_build_object('canRead', false, 'canSend', false, 'sendBlock', 'not_allowed', 'canDecideHeld', false, 'canDeleteAny', false, 'isBusinessOwner', false);
  end if;
  select tk.workspace_id, tk.user_id into t from public.tasks tk where tk.id = p_task;
  blk := public.email_send_block(me, p_task);
  role := case when t.workspace_id is null then 'none' else public.ws_role(t.workspace_id) end;
  return jsonb_build_object(
    'canRead', true,
    'canSend', blk is null,
    'sendBlock', blk,
    'canDecideHeld', public.email_user_can_comment(me, p_task),
    'canDeleteAny', (t.workspace_id is null and t.user_id = me) or role in ('owner', 'admin'),
    'isBusinessOwner', role = 'owner');
end $$;

create or replace function public.email_decide_held(p_message uuid, p_accept boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.task_emails; c public.email_conversations;
begin
  perform public.email_guard();
  select * into e from public.task_emails where id = p_message for update;
  if not found or not public.can_see_task(e.task_id) then raise exception 'not found'; end if;
  if e.kind <> 'inbound' or e.status <> 'held' then raise exception 'not held'; end if;
  if not public.email_user_can_comment(auth.uid(), e.task_id) then raise exception 'not authorized'; end if;
  if not coalesce(p_accept, false) then
    delete from public.task_emails where id = e.id;
    return jsonb_build_object('ok', true, 'status', 'deleted', 'attachmentsPending', false);
  end if;
  update public.task_emails set status = 'shown', held_reason = null, held_until = null where id = e.id;
  select * into c from public.email_conversations where id = e.conversation_id for update;
  if found then
    update public.email_conversations
       set last_message_at = now(),
           participants = case when e.from_address is null or public.email_kanbo_user(e.from_address) is not null
                                    or e.from_address = any (participants)
                                    or cardinality(participants) + cardinality(auto_participants) >= 50
                               then participants else participants || e.from_address end
     where id = c.id;
  end if;
  return jsonb_build_object('ok', true, 'status', 'shown', 'attachmentsPending', e.attachments_pending);
end $$;

create or replace function public.email_decide_reply(p_message uuid, p_post boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.task_emails; r record; cid uuid; me uuid := auth.uid();
begin
  perform public.email_guard();
  select * into e from public.task_emails where id = p_message and kind = 'reply' and status = 'held' and sender_user_id = me for update;
  if not found then raise exception 'not found'; end if;
  if coalesce(p_post, false) then
    if not public.can_see_task(e.task_id) or not public.email_user_can_comment(me, e.task_id) then raise exception 'not authorized'; end if;
    select * into r from public.api_rate_hit('kanbo:email:replies:' || me || ':' || e.task_id, 86400, 10);
    if not r.allowed then raise exception 'too many'; end if;
    insert into public.comments (task_id, user_id, body) values (e.task_id, me, coalesce(e.body_text, '')) returning id into cid;
    update public.tasks t set comments = (select count(*) from public.comments k where k.task_id = t.id)
     where t.id = e.task_id and public.can_edit_task(t.id);
    update public.task_emails set status = 'shown', held_reason = null, held_until = null, comment_id = cid, body_text = null where id = e.id;
  else
    delete from public.task_emails where id = e.id;
  end if;
  update public.activity set read_at = now()
   where user_id = me and kind = 'email_reply_held' and meta ->> 'email_message_id' = e.id::text and read_at is null;
  return jsonb_build_object('ok', true, 'status', case when coalesce(p_post, false) then 'posted' else 'discarded' end, 'commentId', cid);
end $$;

create or replace function public.email_delete_message(p_message uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.task_emails; t record; me uuid := auth.uid(); role text;
begin
  perform public.email_guard();
  select * into e from public.task_emails where id = p_message for update;
  if not found or not public.can_see_task(e.task_id) then raise exception 'not found'; end if;
  if e.kind = 'reply' then raise exception 'not authorized'; end if;
  if e.status = 'sending' then raise exception 'busy'; end if;
  select tk.workspace_id, tk.user_id into t from public.tasks tk where tk.id = e.task_id;
  role := case when t.workspace_id is null then 'none' else public.ws_role(t.workspace_id) end;
  if not (role in ('owner', 'admin') or (t.workspace_id is null and t.user_id = me) or (e.kind = 'outbound' and e.sender_user_id = me)) then
    raise exception 'not authorized';
  end if;
  delete from public.attachments a where a.task_id = e.task_id and a.id = any (e.attachment_ids);
  insert into public.storage_cleanup (bucket, path, reason)
  select 'task-files', p, 'email' from unnest(e.attachment_paths) p
  on conflict (bucket, path) do update set reason = 'email';
  delete from public.task_emails where id = e.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 7. service: routing and recording inbound mail ----------
create or replace function public.email_mark_ready(p_domain text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.email_config;
begin
  update public.email_config set ready_at = now(), updated_at = now()
   where id and ready_at is null and inbound_domain = lower(btrim(coalesce(p_domain, '')));
  select * into c from public.email_config where id;
  return jsonb_build_object('on', public.email_on(), 'enabled', coalesce(c.enabled, false), 'domain', c.inbound_domain);
end $$;

create or replace function public.email_resolve(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k public.email_tokens; c public.email_conversations; p public.email_prefs; uid uuid; tid uuid; ws uuid;
begin
  if p_token is null or lower(p_token) !~ '^[0-9a-f]{32}$' then return null; end if;
  select * into k from public.email_tokens where token = lower(p_token);
  if not found then return null; end if;
  update public.email_tokens set last_used_at = now() where token = k.token;
  uid := k.user_id; tid := k.task_id;
  if k.kind = 'conv' then
    select * into c from public.email_conversations where id = k.conversation_id;
    if not found then return null; end if;
    tid := c.task_id; ws := c.workspace_id;
  elsif k.kind = 'reply' then
    select tk.workspace_id into ws from public.tasks tk where tk.id = tid;
  end if;
  if uid is not null then select * into p from public.email_prefs where user_id = uid; end if;
  return jsonb_build_object(
    'kind', k.kind,
    'tokenId', k.id,
    'userId', uid,
    'ownerCanAct', uid is not null and public.user_can_act(uid),
    'taskId', tid,
    'conversationId', c.id,
    'workspaceId', ws,
    'revoked', k.revoked_at is not null,
    'place', jsonb_build_object('workspaceId', p.dest_workspace_id, 'projectId', coalesce(p.dest_project_id, 'p-personal')),
    'placeOk', uid is not null and public.email_user_can_add_to(uid, p.dest_workspace_id, coalesce(p.dest_project_id, 'p-personal')),
    'repliesOn', coalesce(p.replies_on, true),
    'addresses', case when uid is null then '[]'::jsonb else to_jsonb(array(
                   select lower(u.email) from auth.users u where u.id = uid and u.email is not null
                   union select s.address from public.email_senders s where s.user_id = uid and s.verified_at is not null)) end,
    'participants', to_jsonb(coalesce(c.participants, '{}')),
    'autoParticipants', to_jsonb(coalesce(c.auto_participants, '{}')),
    'starterId', c.created_by);
end $$;

-- the Reply-To for a notice: null unless email is on, the person takes replies and can comment
create or replace function public.email_reply_address(p_user uuid, p_task uuid) returns text
language plpgsql security definer set search_path = public as $$
declare tok text;
begin
  if not public.email_on() or p_user is null or p_task is null then return null; end if;
  if not coalesce((select replies_on from public.email_prefs where user_id = p_user), true) then return null; end if;
  if not public.email_user_can_comment(p_user, p_task) then return null; end if;
  select token into tok from public.email_tokens where kind = 'reply' and task_id = p_task and user_id = p_user;
  if tok is null then
    insert into public.email_tokens (token, kind, user_id, task_id) values (public.email_new_token(), 'reply', p_user, p_task) on conflict do nothing;
    select token into tok from public.email_tokens where kind = 'reply' and task_id = p_task and user_id = p_user;
  end if;
  return 're-' || tok || '@' || public.email_domain();
end $$;

create or replace function public.email_claim_inbound(p_resend_id text, p_address text) returns text
language plpgsql security definer set search_path = public as $$
declare l public.email_inbound_log;
begin
  insert into public.email_inbound_log (resend_email_id, address, status, claimed_at)
  values (p_resend_id, lower(p_address), 'claimed', now())
  on conflict (resend_email_id, address) do nothing;
  if found then return 'new'; end if;
  select * into l from public.email_inbound_log where resend_email_id = p_resend_id and address = lower(p_address) for update;
  if l.status = 'failed' or (l.status = 'claimed' and l.claimed_at < now() - interval '5 minutes') then
    update public.email_inbound_log set status = 'claimed', claimed_at = now(), attempts = attempts + 1 where id = l.id;
    return 'retry';
  end if;
  if l.status = 'claimed' then return 'busy'; end if;
  return 'done';
end $$;

create or replace function public.email_finish_inbound(p_resend_id text, p_address text, p_status text, p_reason text,
                                                       p_user uuid, p_task uuid, p_from text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.email_inbound_log (resend_email_id, address, status, reason, done_at, user_id, task_id, from_address)
  values (p_resend_id, lower(p_address), p_status, left(p_reason, 200), now(), p_user, p_task, left(lower(p_from), 254))
  on conflict (resend_email_id, address) do update
    set status = excluded.status, reason = excluded.reason, done_at = now(),
        user_id = coalesce(excluded.user_id, email_inbound_log.user_id), task_id = coalesce(excluded.task_id, email_inbound_log.task_id),
        from_address = coalesce(excluded.from_address, email_inbound_log.from_address);
end $$;

create or replace function public.email_find_thread_task(p_user uuid, p_ids text[]) returns uuid
language sql security definer stable set search_path = public as $$
  select e.task_id from public.task_emails e
   where e.kind = 'original' and e.sender_user_id = p_user and e.message_id = any (coalesce(p_ids, '{}'))
     and exists (select 1 from public.tasks t where t.id = e.task_id)
   order by e.created_at desc limit 1;
$$;

-- is this the same text the person's last emailed comment on the task had (within a day)?
create or replace function public.email_reply_duplicate(p_user uuid, p_task uuid, p_body text) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.task_emails e left join public.comments c on c.id = e.comment_id
     where e.kind = 'reply' and e.sender_user_id = p_user and e.task_id = p_task and e.created_at > now() - interval '1 day'
       and coalesce(c.body, e.body_text) = p_body);
$$;

create or replace function public.email_record_message(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  rid uuid;
  v_kind text := p ->> 'kind';
  v_status text := coalesce(p ->> 'status', 'shown');
  v_conv uuid := public.kanbo_uuid(p ->> 'conversationId');
  v_task uuid := public.kanbo_uuid(p ->> 'taskId');
  dom text := public.email_domain();
  -- To and Cc as the email had them, without our own addresses: a task- or re- address is one
  -- person's private address, and everyone who can see the task (guests too) reads these columns
  tos text[] := array(select lower(btrim(x)) from jsonb_array_elements_text(coalesce(p -> 'to', '[]')) x
                       where split_part(lower(btrim(x)), '@', 2) <> dom and split_part(lower(btrim(x)), '@', 2) not like '%.' || dom);
  ccs text[] := array(select lower(btrim(x)) from jsonb_array_elements_text(coalesce(p -> 'cc', '[]')) x
                       where split_part(lower(btrim(x)), '@', 2) <> dom and split_part(lower(btrim(x)), '@', 2) not like '%.' || dom);
  c public.email_conversations;
  extra text[];
begin
  if v_kind not in ('original', 'inbound', 'reply') or v_task is null then raise exception 'email: invalid'; end if;
  insert into public.task_emails (task_id, conversation_id, kind, status, held_reason, from_address, from_name, sender_user_id,
                                  to_addresses, cc_addresses, subject, body_text, body_truncated, verified, auth, resend_id, message_id,
                                  comment_id, attachments_pending, held_until)
  values (v_task, v_conv, v_kind, v_status, case when v_status = 'held' then p ->> 'heldReason' end,
          left(lower(p ->> 'fromAddress'), 254), left(p ->> 'fromName', 120), public.kanbo_uuid(p ->> 'senderUserId'),
          tos[1:50], ccs[1:50], left(p ->> 'subject', 300), left(p ->> 'bodyText', 50000), coalesce((p ->> 'bodyTruncated')::boolean, false),
          (p ->> 'verified')::boolean, p -> 'auth', p ->> 'resendId',
          case when public.email_msgid_ok(p ->> 'messageId') then p ->> 'messageId' end,
          public.kanbo_uuid(p ->> 'commentId'), coalesce((p ->> 'attachmentsPending')::boolean, false),
          case when v_status = 'held' then coalesce((p ->> 'heldUntil')::timestamptz, now() + interval '14 days') end)
  on conflict (resend_id, task_id, kind) where resend_id is not null and kind <> 'outbound' do nothing
  returning id into rid;
  if rid is null then
    select e.id into rid from public.task_emails e where e.resend_id = p ->> 'resendId' and e.task_id = v_task and e.kind = v_kind;
    return rid;
  end if;
  if v_kind = 'inbound' and v_status = 'shown' and v_conv is not null then
    select * into c from public.email_conversations where id = v_conv for update;
    extra := '{}';
    if coalesce((p ->> 'verified')::boolean, false) then
      extra := array(select distinct a from unnest(tos || ccs) a
                      where public.email_addr_ok(a) and split_part(a, '@', 2) <> dom and split_part(a, '@', 2) not like '%.' || dom
                        and not (a = any (c.participants)) and not (a = any (c.auto_participants))
                        and a is distinct from lower(p ->> 'fromAddress')
                        and public.email_kanbo_user(a) is null);
      extra := extra[1:greatest(0, 50 - cardinality(c.participants) - cardinality(c.auto_participants))];
    end if;
    update public.email_conversations set last_message_at = now(), auto_participants = auto_participants || coalesce(extra, '{}') where id = v_conv;
  end if;
  return rid;
end $$;

create or replace function public.email_set_attachments(p_message uuid, p_ids uuid[], p_paths text[], p_skipped jsonb) returns void
language sql security definer set search_path = public as $$
  update public.task_emails
     set attachment_ids = attachment_ids || coalesce(p_ids, '{}'),
         attachment_paths = attachment_paths || coalesce(p_paths, '{}'),
         skipped_attachments = skipped_attachments || coalesce(p_skipped, '[]'::jsonb),
         attachments_pending = false
   where id = p_message;
$$;

-- an accepted message's files, for whoever can comment on its task
create or replace function public.email_take_pending(p_user uuid, p_message uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.task_emails; starter uuid; uploader uuid;
begin
  select * into e from public.task_emails where id = p_message;
  if not found or e.kind <> 'inbound' or e.status <> 'shown' or not e.attachments_pending
     or not public.email_user_can_comment(p_user, e.task_id) then
    return null;
  end if;
  select created_by into starter from public.email_conversations where id = e.conversation_id;
  uploader := case when starter is not null and public.email_user_can_comment(starter, e.task_id) then starter
                   else (select t.user_id from public.tasks t where t.id = e.task_id) end;
  return jsonb_build_object('resendId', e.resend_id, 'taskId', e.task_id, 'uploaderId', uploader,
                            'fromAddress', e.from_address, 'conversationId', e.conversation_id);
end $$;

-- an Inbox note about mail that was dropped (never the email's subject; at most 3 a day per reason)
create or replace function public.email_note_dropped(p_user uuid, p_reason text, p_task uuid, p_from text) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if p_user is null or p_reason is null then return; end if;
  select * into r from public.api_rate_hit('kanbo:email:note:' || p_user || ':' || left(p_reason, 40), 86400, 3);
  if not r.allowed then return; end if;
  if p_reason = 'not_your_address' and p_from is not null then
    select * into r from public.api_rate_hit('kanbo:email:note:' || p_user || ':from:' || md5(lower(p_from)), 86400, 1);
    if not r.allowed then return; end if;
  end if;
  insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
  values (p_user, p_task, coalesce((select t.title from public.tasks t where t.id = p_task), ''), 'email_dropped', left(p_reason, 40),
          jsonb_strip_nulls(jsonb_build_object('reason', left(p_reason, 40), 'from', left(lower(p_from), 254))));
end $$;

-- ---------- 8. service: sending ----------
create or replace function public.email_send_answer(e public.task_emails, p_replay boolean) returns jsonb
language plpgsql security definer stable set search_path = public as $$
declare refs text[]; q record; wsname text;
begin
  refs := array(select m from (select x.message_id as m, x.created_at from public.task_emails x
                                where x.conversation_id = e.conversation_id and x.id <> e.id and public.email_msgid_ok(x.message_id)
                                order by x.created_at desc limit 10) z order by z.created_at);
  select x.from_name, x.from_address, x.created_at, x.body_text into q from public.task_emails x
   where x.conversation_id = e.conversation_id and x.id <> e.id and x.created_at <= e.created_at and x.body_text is not null
     and ((x.kind = 'outbound' and x.status = 'sent')
       or (x.kind = 'inbound' and x.status = 'shown' and (coalesce(x.verified, false) or x.sender_user_id is not null)))
   order by x.created_at desc limit 1;
  select public.email_safe_name(w.name, 'their team') into wsname
    from public.email_conversations c join public.workspaces w on w.id = c.workspace_id where c.id = e.conversation_id;
  return jsonb_build_object(
    'messageId', e.id, 'conversationId', e.conversation_id, 'replay', p_replay, 'status', e.status,
    'fromAddress', e.from_address, 'fromName', e.from_name, 'to', to_jsonb(e.to_addresses), 'cc', to_jsonb(e.cc_addresses),
    'subject', e.subject, 'body', e.body_text,
    'inReplyTo', refs[cardinality(refs)], 'references', to_jsonb(refs),
    'quote', case when q.created_at is null then null
                  else jsonb_build_object('name', coalesce(nullif(q.from_name, ''), q.from_address), 'date', q.created_at,
                                          'text', left(q.body_text, 2000)) end,
    'workspaceName', coalesce(wsname, 'their team'));
end $$;

create or replace function public.email_prepare_send(p_user uuid, p_task uuid, p_conversation uuid, p_to text[], p_cc text[],
                                                     p_subject text, p_body text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cfg public.email_config;
  blk text;
  t record;
  conv public.email_conversations;
  e public.task_emails;
  dom text := public.email_domain();
  tos text[]; ccs text[]; rcpt text[];
  a text; k uuid;
  subj text; body text;
  fields jsonb := '{}'::jsonb;
  tok text;
begin
  if p_user is null or p_task is null or p_request_id is null then raise exception 'email: invalid' using detail = '{}'; end if;
  blk := public.email_send_block(p_user, p_task);
  if blk = 'personal' then blk := 'not_allowed'; end if;
  if blk is not null then raise exception 'email: %', blk; end if;
  select * into cfg from public.email_config where id;
  select tk.id, tk.workspace_id into t from public.tasks tk where tk.id = p_task;
  if p_conversation is not null then
    select * into conv from public.email_conversations where id = p_conversation and task_id = p_task for update;
    if not found then raise exception 'email: not_found'; end if;
  end if;

  -- the same draft again: answer what happened, or try the stored message once more
  select * into e from public.task_emails where kind = 'outbound' and sender_user_id = p_user and request_id = p_request_id for update;
  if found then
    if e.task_id <> p_task then raise exception 'email: not_found'; end if;
    if e.status in ('sent', 'bounced') then return public.email_send_answer(e, true); end if;
    if e.status = 'sending' and coalesce(e.attempt_at, e.created_at) > now() - interval '2 minutes' then raise exception 'email: busy'; end if;
    -- trying again sends what was stored, so its people are checked again as for a new message: since it
    -- failed, someone may have left, lost the task (a Private project) or reported an email as spam
    foreach a in array (e.to_addresses || e.cc_addresses) loop
      k := public.email_kanbo_user(a);
      if k is not null and not public.email_user_can_see_task(k, p_task) then
        fields := fields || jsonb_build_object(case when a = any (e.to_addresses) then 'to' else 'cc' end, a || ' has a Kanbo account that can''t see this task');
      end if;
    end loop;
    if fields <> '{}'::jsonb then raise exception 'email: invalid' using detail = fields::text; end if;
    select s.address into a from public.email_suppressions s where s.address = any (e.to_addresses || e.cc_addresses) limit 1;
    if a is not null then raise exception 'email: suppressed' using detail = a; end if;
    update public.task_emails set status = 'sending', error = null, attempt_at = now() where id = e.id returning * into e;
    return public.email_send_answer(e, false);
  end if;

  -- a new message
  tos := array(select distinct lower(btrim(x)) from unnest(coalesce(p_to, '{}')) x where btrim(x) <> '');
  ccs := array(select distinct lower(btrim(x)) from unnest(coalesce(p_cc, '{}')) x where btrim(x) <> '' and not (lower(btrim(x)) = any (tos)));
  rcpt := tos || ccs;
  if cardinality(rcpt) = 0 then fields := fields || jsonb_build_object('to', 'Add at least one address.'); end if;
  if cardinality(rcpt) > 10 then fields := fields || jsonb_build_object('to', 'Send to at most 10 addresses.'); end if;
  foreach a in array rcpt loop
    if not public.email_addr_ok(a) then
      fields := fields || jsonb_build_object(case when a = any (tos) then 'to' else 'cc' end, a || ' isn''t an email address.');
    elsif split_part(a, '@', 2) = dom or split_part(a, '@', 2) like '%.' || dom then
      fields := fields || jsonb_build_object(case when a = any (tos) then 'to' else 'cc' end, a || ' is a Kanbo reply address.');
    else
      k := public.email_kanbo_user(a);
      if k is not null and not public.email_user_can_see_task(k, p_task) then
        fields := fields || jsonb_build_object(case when a = any (tos) then 'to' else 'cc' end, a || ' has a Kanbo account that can''t see this task');
      end if;
    end if;
  end loop;
  if p_conversation is null then
    subj := btrim(regexp_replace(regexp_replace(coalesce(p_subject, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
    if length(subj) < 1 then fields := fields || jsonb_build_object('subject', 'Add a subject.');
    elsif length(subj) > 200 then fields := fields || jsonb_build_object('subject', 'Use at most 200 characters.'); end if;
  else
    subj := left('Re: ' || regexp_replace(conv.subject, '^\s*(re:\s*)+', '', 'i'), 200);
  end if;
  body := btrim(coalesce(p_body, ''));
  if length(body) < 1 then fields := fields || jsonb_build_object('body', 'Write a message.');
  elsif length(body) > 10000 then fields := fields || jsonb_build_object('body', 'Use at most 10000 characters.'); end if;
  if fields <> '{}'::jsonb then raise exception 'email: invalid' using detail = fields::text; end if;
  select s.address into a from public.email_suppressions s where s.address = any (rcpt) limit 1;
  if a is not null then raise exception 'email: suppressed' using detail = a; end if;
  if p_conversation is not null and cardinality(array(select distinct x from unnest(conv.participants || conv.auto_participants || rcpt) x)) > 50 then
    raise exception 'email: invalid' using detail = jsonb_build_object('to', 'This conversation has too many people.')::text;
  end if;

  -- the caps (the first refusal wins; a refusal undoes the others)
  perform public.email_cap('kanbo:email:send:10m:' || p_user, 600, 10);
  perform public.email_cap('kanbo:email:send:day:' || p_user, 86400, 40);
  perform public.email_cap('kanbo:email:send:ws:' || t.workspace_id, 86400, 150);
  if p_conversation is not null then perform public.email_cap('kanbo:email:send:conv:' || p_conversation, 86400, 30); end if;
  perform public.email_cap('kanbo:email:send:platform', 86400, cfg.daily_send_cap);
  foreach a in array rcpt loop
    if p_conversation is null or not (a = any (conv.participants || conv.auto_participants)) then
      perform public.email_cap('kanbo:email:send:new:' || p_user, 86400, 20);
    end if;
  end loop;

  if p_conversation is null then
    insert into public.email_conversations (task_id, workspace_id, subject, participants, created_by)
    values (p_task, t.workspace_id, subj, rcpt, p_user) returning * into conv;
    perform public.email_cap('kanbo:email:send:conv:' || conv.id, 86400, 30);
    insert into public.email_tokens (token, kind, conversation_id) values (public.email_new_token(), 'conv', conv.id);
  else
    update public.email_conversations
       set participants = array(select distinct x from unnest(participants || rcpt) x),
           auto_participants = array(select x from unnest(auto_participants) x where not (x = any (rcpt)))
     where id = conv.id returning * into conv;
  end if;
  select token into tok from public.email_tokens where kind = 'conv' and conversation_id = conv.id;
  insert into public.task_emails (task_id, conversation_id, kind, status, from_address, from_name, sender_user_id,
                                  to_addresses, cc_addresses, subject, body_text, request_id, attempt_at)
  values (p_task, conv.id, 'outbound', 'sending', 'conv-' || tok || '@' || dom, public.email_person_name(p_user), p_user,
          tos, ccs, subj, body, p_request_id, now())
  returning * into e;
  return public.email_send_answer(e, false);
end $$;

create or replace function public.email_failed_note(e public.task_emails, p_failure text) returns void
language sql security definer set search_path = public as $$
  insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
  select e.sender_user_id, e.task_id, coalesce((select t.title from public.tasks t where t.id = e.task_id), ''), 'email_failed',
         left(array_to_string(e.to_addresses || e.cc_addresses, ', '), 500),
         jsonb_build_object('email_message_id', e.id, 'conversation_id', e.conversation_id, 'failure', p_failure)
   where e.sender_user_id is not null;
$$;

create or replace function public.email_finish_send(p_message uuid, p_resend_id text, p_ok boolean, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare e public.task_emails;
begin
  update public.task_emails
     set status = case when p_ok then 'sent' else 'failed' end,
         resend_id = coalesce(p_resend_id, resend_id),
         sent_at = case when p_ok then now() end,
         error = case when p_ok then null else left(coalesce(nullif(p_error, ''), 'send failed'), 500) end
   where id = p_message and kind = 'outbound' and status = 'sending'
  returning * into e;
  if found and not p_ok then perform public.email_failed_note(e, 'send_failed'); end if;
end $$;

create or replace function public.email_mark_bounced(p_resend_id text, p_event text, p_detail text, p_permanent boolean, p_addresses text[])
returns boolean language plpgsql security definer set search_path = public as $$
declare e public.task_emails; complained boolean := p_event = 'complained'; sup text[];
begin
  if p_resend_id is null then return false; end if;
  select * into e from public.task_emails where kind = 'outbound' and resend_id = p_resend_id order by created_at desc limit 1 for update;
  if not found then return false; end if;
  if e.status <> 'bounced' then
    update public.task_emails set status = 'bounced', error = left(coalesce(nullif(p_detail, ''), p_event), 500) where id = e.id returning * into e;
    perform public.email_failed_note(e, case when complained then 'complained' else 'bounced' end);
  end if;
  if complained or coalesce(p_permanent, true) then
    -- only addresses the email went to (a bounce or a complaint names its own recipients, never
    -- anyone else); naming nobody, only an email's one recipient
    sup := case when cardinality(coalesce(p_addresses, '{}')) > 0
                then array(select lower(btrim(x)) from unnest(p_addresses) x where lower(btrim(x)) = any (e.to_addresses || e.cc_addresses))
                when cardinality(e.to_addresses || e.cc_addresses) = 1 then e.to_addresses || e.cc_addresses
                else '{}' end;
  end if;
  insert into public.email_suppressions (address, reason)
  select distinct a, case when complained then 'complained' else 'bounced' end from unnest(coalesce(sup, '{}')) a where public.email_addr_ok(a)
  on conflict (address) do nothing;
  return true;
end $$;

-- a new extra address: the token goes out by email once; only its hash is kept
create or replace function public.email_add_sender(p_user uuid, p_address text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a text := lower(btrim(coalesce(p_address, ''))); s public.email_senders; tok text; cap integer;
begin
  if not public.email_on() then raise exception 'email: off'; end if;
  if not public.user_can_act(p_user) then raise exception 'email: not_allowed'; end if;
  if not public.email_addr_ok(a) then raise exception 'email: invalid' using detail = jsonb_build_object('address', 'That isn''t an email address.')::text; end if;
  if split_part(a, '@', 2) = public.email_domain() or split_part(a, '@', 2) like '%.' || public.email_domain() then
    raise exception 'email: invalid' using detail = jsonb_build_object('address', 'That''s a Kanbo reply address.')::text;
  end if;
  if a = (select lower(u.email) from auth.users u where u.id = p_user) then
    raise exception 'email: invalid' using detail = jsonb_build_object('address', 'That''s already your account''s address.')::text;
  end if;
  if exists (select 1 from auth.users u where lower(u.email) = a and u.id <> p_user)
     or exists (select 1 from public.email_senders o where o.address = a and o.verified_at is not null and o.user_id <> p_user) then
    raise exception 'email: already';
  end if;
  select * into s from public.email_senders where user_id = p_user and address = a;
  if found and s.verified_at is not null then
    return jsonb_build_object('id', s.id, 'address', a, 'token', null);
  end if;
  if not found and (select count(*) from public.email_senders where user_id = p_user) >= 5 then raise exception 'email: too_many'; end if;
  perform public.email_cap('kanbo:email:verify:user:' || p_user, 86400, 5);
  perform public.email_cap('kanbo:email:verify:' || md5(a), 86400, 1);
  select daily_send_cap into cap from public.email_config where id;
  perform public.email_cap('kanbo:email:send:platform', 86400, cap);
  tok := public.email_new_token();
  insert into public.email_senders (user_id, address, verify_hash, verify_sent_at)
  values (p_user, a, encode(sha256(convert_to(tok, 'UTF8')), 'hex'), now())
  on conflict (user_id, address) do update set verify_hash = excluded.verify_hash, verify_sent_at = excluded.verify_sent_at
  returning * into s;
  return jsonb_build_object('id', s.id, 'address', a, 'token', tok);
end $$;

-- ---------- 9. service: housekeeping ----------
create or replace function public.email_housekeeping() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n_held integer; n_stuck integer := 0; n_log integer; n_tok integer; n_gone integer := 0; n_reply integer; n_orphan integer := 0;
  e public.task_emails; x uuid; p text; keep text[];
begin
  delete from public.task_emails where status = 'held' and held_until < now();
  get diagnostics n_held = row_count;
  for e in select * from public.task_emails where kind = 'outbound' and status = 'sending' and coalesce(attempt_at, created_at) < now() - interval '1 hour' for update skip locked loop
    update public.task_emails set status = 'failed', error = 'Kanbo stopped waiting for the send.' where id = e.id;
    perform public.email_failed_note(e, 'stuck');
    n_stuck := n_stuck + 1;
  end loop;
  delete from public.email_inbound_log where created_at < now() - interval '30 days';
  get diagnostics n_log = row_count;
  delete from public.email_tokens
   where (revoked_at is not null and revoked_at < now() - interval '30 days')
      or (kind = 'reply' and coalesce(last_used_at, created_at) < now() - interval '180 days');
  get diagnostics n_tok = row_count;
  -- threads of tasks that are gone for good (a task in the bin, alone or in its project, keeps them)
  for x in select distinct task_id from public.task_emails union select distinct task_id from public.email_conversations loop
    if public.email_gone_for_good(x) then
      insert into public.storage_cleanup (bucket, path, reason)
      select 'task-files', q, 'email' from public.task_emails e2, unnest(e2.attachment_paths) q where e2.task_id = x
      on conflict (bucket, path) do update set reason = 'email';
      delete from public.task_emails where task_id = x;
      delete from public.email_conversations where task_id = x;
      delete from public.email_tokens where kind = 'reply' and task_id = x;
      n_gone := n_gone + 1;
    end if;
  end loop;
  -- an emailed comment someone deleted (on a live task) takes its "via email" row with it
  delete from public.task_emails e2
   where e2.kind = 'reply' and e2.status = 'shown' and e2.comment_id is not null
     and not exists (select 1 from public.comments c where c.id = e2.comment_id)
     and exists (select 1 from public.tasks t where t.id = e2.task_id);
  get diagnostics n_reply = row_count;
  -- files whose attachment row was deleted while the task is live
  for e in select * from public.task_emails e2 where cardinality(e2.attachment_paths) > 0
             and exists (select 1 from public.tasks t where t.id = e2.task_id) loop
    keep := '{}';
    foreach p in array e.attachment_paths loop
      if exists (select 1 from public.attachments a where a.path = p) then
        keep := keep || p;
      else
        insert into public.storage_cleanup (bucket, path, reason) values ('task-files', p, 'email')
        on conflict (bucket, path) do update set reason = 'email';
        n_orphan := n_orphan + 1;
      end if;
    end loop;
    if cardinality(keep) <> cardinality(e.attachment_paths) then
      update public.task_emails set attachment_paths = keep where id = e.id;
    end if;
  end loop;
  return jsonb_build_object('held', n_held, 'stuck', n_stuck, 'log', n_log, 'tokens', n_tok, 'gone', n_gone, 'replies', n_reply,
                            'orphans', n_orphan,
                            'cleanup', to_jsonb(array(select s.path from public.storage_cleanup s
                                                        where s.bucket = 'task-files' and s.reason = 'email'
                                                          and not exists (select 1 from public.attachments a where a.path = s.path)
                                                        order by s.queued_at limit 100)));
end $$;

create or replace function public.email_cleanup_done(p_paths text[]) returns void
language sql security definer set search_path = public as $$
  delete from public.storage_cleanup where bucket = 'task-files' and reason = 'email' and path = any (coalesce(p_paths, '{}'));
$$;

-- ---------- 10. Inbox notices for mail on a task ----------
create or replace function public.email_trg_notice() returns trigger
language plpgsql security definer set search_path = public as $$
declare t record; starter uuid; x text; m uuid; who text; sent integer := 0;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  select tk.id, tk.user_id, tk.workspace_id, tk.title, tk.assignee_id,
         coalesce(tk.followers, '{}') as followers, coalesce(tk.collaborators, '{}') as collaborators
    into t from public.tasks tk where tk.id = new.task_id;
  if t.id is null then return new; end if;
  select c.created_by into starter from public.email_conversations c where c.id = new.conversation_id;
  if new.kind = 'inbound' and new.status = 'shown' then
    who := coalesce(nullif(btrim(new.from_name), ''), new.from_address, 'Someone');
    for x in
      select distinct lower(btrim(v))
        from unnest(array[t.user_id::text, t.assignee_id, starter::text] || t.followers || t.collaborators
                    || array(select o.sender_user_id::text from public.task_emails o
                              where o.conversation_id = new.conversation_id and o.kind = 'outbound' and o.sender_user_id is not null)) v
       where v is not null
    loop
      if x !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
      m := x::uuid;
      if m is not distinct from new.sender_user_id then continue; end if;
      if not public.is_task_audience(t.workspace_id, t.user_id, m) then continue; end if;
      if not public.notif_on(m, 'comment') then continue; end if;
      insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
      values (m, t.id, coalesce(t.title, ''), 'email', left(who, 200),
              jsonb_build_object('email_message_id', new.id, 'conversation_id', new.conversation_id, 'from', new.from_address));
    end loop;
  elsif new.kind = 'inbound' and new.status = 'held' and tg_op = 'INSERT' then
    if starter is not null and public.email_user_can_comment(starter, t.id) then
      insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
      values (starter, t.id, coalesce(t.title, ''), 'email_held', coalesce(new.from_address, ''),
              jsonb_build_object('email_message_id', new.id, 'conversation_id', new.conversation_id, 'from', new.from_address));
    else
      for x in select distinct v from unnest(array[t.assignee_id, t.user_id::text]) v where v is not null loop
        if x !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
        m := x::uuid;
        if not public.email_user_can_comment(m, t.id) then continue; end if;
        insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
        values (m, t.id, coalesce(t.title, ''), 'email_held', coalesce(new.from_address, ''),
                jsonb_build_object('email_message_id', new.id, 'conversation_id', new.conversation_id, 'from', new.from_address));
      end loop;
    end if;
  elsif new.kind = 'reply' and new.status = 'held' and tg_op = 'INSERT' and new.sender_user_id is not null then
    insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
    values (new.sender_user_id, t.id, coalesce(t.title, ''), 'email_reply_held', '', jsonb_build_object('email_message_id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists trg_task_emails_notice on public.task_emails;
create trigger trg_task_emails_notice after insert or update of status on public.task_emails
  for each row execute function public.email_trg_notice();

-- ---------- 11. who may call what ----------
do $grants$
declare f text;
begin
  -- signed-in people (each checks can_act and the switch itself)
  foreach f in array array[
      'public.email_status()', 'public.email_my_settings()', 'public.email_regenerate_address()',
      'public.email_set_place(uuid,text)', 'public.email_set_replies(boolean)', 'public.email_remove_sender(uuid)',
      'public.email_confirm_sender(text)', 'public.email_business_settings(uuid)', 'public.email_set_outbound(uuid,boolean)',
      'public.email_task_rights(uuid)', 'public.email_decide_held(uuid,boolean)', 'public.email_decide_reply(uuid,boolean)',
      'public.email_delete_message(uuid)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- the edge functions only (service role)
  foreach f in array array[
      'public.email_mark_ready(text)', 'public.email_resolve(text)', 'public.email_kanbo_user(text)',
      'public.email_reply_address(uuid,uuid)', 'public.email_claim_inbound(text,text)',
      'public.email_finish_inbound(text,text,text,text,uuid,uuid,text)', 'public.email_find_thread_task(uuid,text[])',
      'public.email_reply_duplicate(uuid,uuid,text)', 'public.email_record_message(jsonb)',
      'public.email_set_attachments(uuid,uuid[],text[],jsonb)', 'public.email_take_pending(uuid,uuid)',
      'public.email_prepare_send(uuid,uuid,uuid,text[],text[],text,text,uuid)', 'public.email_finish_send(uuid,text,boolean,text)',
      'public.email_mark_bounced(text,text,text,boolean,text[])', 'public.email_add_sender(uuid,text)',
      'public.email_note_dropped(uuid,text,uuid,text)', 'public.email_housekeeping()', 'public.email_cleanup_done(text[])',
      'public.email_user_can_see_task(uuid,uuid)', 'public.email_user_can_comment(uuid,uuid)', 'public.email_send_block(uuid,uuid)',
      'public.email_user_can_add_to(uuid,uuid,text)', 'public.email_settings_json(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  -- internal
  foreach f in array array[
      'public.email_on()', 'public.email_domain()', 'public.email_new_token()', 'public.email_person_name(uuid)',
      'public.email_gone_for_good(uuid)', 'public.email_guard()', 'public.email_cap(text,integer,integer)',
      'public.email_task_token(uuid)', 'public.email_business_json(uuid)', 'public.email_send_answer(public.task_emails,boolean)',
      'public.email_failed_note(public.task_emails,text)', 'public.email_trg_notice()',
      'public.email_trg_workspace_since()', 'public.email_business_since(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  -- pure text checks: harmless, but nobody outside needs them
  foreach f in array array['public.email_addr_ok(text)', 'public.email_msgid_ok(text)', 'public.email_safe_name(text,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
  end loop;
end $grants$;

insert into public.schema_migrations (version) values ('0060') on conflict (version) do nothing;

-- ============================================================
-- VERIFY (run after the migration; every column should be true):
--
-- select
--   exists (select 1 from public.schema_migrations where version = '0060')                          as recorded,
--   (select count(*) from public.email_config) = 1                                                  as config_row,
--   (select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname in ('email_config', 'email_workspace_settings', 'email_prefs', 'email_tokens',
--       'email_senders', 'email_conversations', 'task_emails', 'email_inbound_log', 'email_suppressions')
--     having count(*) = 9)                                                                           as rls_on,
--   has_table_privilege('authenticated', 'public.task_emails', 'select')
--     and has_table_privilege('authenticated', 'public.email_conversations', 'select')
--     and not has_table_privilege('authenticated', 'public.task_emails', 'insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.email_conversations', 'insert,update,delete') as threads_readable_only,
--   exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'task_emails'
--             and qual like '%sender_user_id = auth.uid()%')                                         as held_reply_private,
--   not exists (select 1 from unnest(array['email_tokens', 'email_prefs', 'email_senders', 'email_inbound_log', 'email_config',
--                 'email_suppressions', 'email_workspace_settings']) t, unnest(array['anon', 'authenticated']) r
--               where has_table_privilege(r, 'public.' || t, 'select'))                               as private_tables,
--   has_function_privilege('authenticated', 'public.email_status()', 'execute')
--     and not has_function_privilege('anon', 'public.email_status()', 'execute')
--     and has_function_privilege('authenticated', 'public.email_decide_reply(uuid,boolean)', 'execute')
--     and not has_function_privilege('anon', 'public.email_decide_reply(uuid,boolean)', 'execute')     as rpcs_signed_in_only,
--   not has_function_privilege('authenticated', 'public.email_prepare_send(uuid,uuid,uuid,text[],text[],text,text,uuid)', 'execute')
--     and not has_function_privilege('authenticated', 'public.email_reply_address(uuid,uuid)', 'execute')
--     and not has_function_privilege('authenticated', 'public.email_resolve(text)', 'execute')        as service_only,
--   (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
--      and tablename in ('task_emails', 'email_conversations')) = 2                                  as realtime,
--   exists (select 1 from pg_trigger where tgname = 'trg_task_emails_notice' and not tgisinternal)   as notice_trigger,
--   exists (select 1 from pg_trigger where tgname = 'trg_email_workspace_since' and not tgisinternal)
--     and not exists (select 1 from public.workspaces w left join public.email_workspace_settings s on s.workspace_id = w.id
--                      where s.first_seen_at is null)                                              as business_since;
--
-- Email stays switched off until the test email to hello@reply.kanbo.co.uk arrives
-- (DEPLOYMENT.md Step 21.8). select ready_at from public.email_config; shows when it did.
-- ============================================================
