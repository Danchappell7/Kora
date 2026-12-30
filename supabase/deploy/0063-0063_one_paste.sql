-- ============================================================
-- KANBO — database update 0063 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0063_campaigns.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0063 0063
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

-- >>>>>>>>>> 0063_campaigns.sql >>>>>>>>>>
-- ============================================================
-- KANBO — Campaigns (2026-12-29).
--
-- Marketing email to many people, inside the CRM at /crm/campaigns: brands
-- and the domains they send from, people and what each has agreed to, files
-- and other systems that bring them in, audiences, campaigns, what
-- happened to every email, and people's own Canva, to bring designs from.
-- The shapes the app gets are supabase/functions/_shared/campaigns/types.ts.
--
-- The rules this file keeps, whoever writes (a person, a file, another
-- system, the every-minute job, two of them at once):
--   1. A no is never turned into a yes by a file, a list, another system or
--      a person here. Only the person can, on the page every email links to.
--      It's theirs and not the address's: it follows them to a new one, and
--      a code of it stays when they're forgotten.
--   2. Nobody gets a campaign twice: one row each (mkt_sends), taken once,
--      before their email is handed over. Nobody can tell? It isn't retried.
--   3. Who may be written to is said in one place, mkt_why(). The number
--      shown, the people written down as it starts and the last look before
--      each email all ask it.
--   4. A rule that's unfinished, or about something that's gone, is an
--      error: never quietly nobody, and never quietly everybody.
--   5. The app calls functions, and each asks mkt_gate() first. The one table
--      it reads is mkt_settings, for whether Campaigns is on. mkt_svc_* is
--      for the edge functions (service role only).
--
-- Locks, always in this order and never the other way round: crm_lock(),
-- mkt_lock() (who has said what), the worker's row, a campaign's row, its
-- people's rows. Whoever only stamps a contact passes over a row in use.
--
-- It's off in every workspace until Kanbo's own admin switches it on
-- (/admin), and nothing is ever sent before the two edge functions and
-- supabase/schedules/campaigns.sql are there as well.
--
-- Needs 0001-0050, 0061 and 0062. Safe to run twice, while everybody's
-- working: the key that signs the links in people's inboxes is made once and
-- kept. What it changes of Kanbo's own, and nothing else:
--   crm_forgotten: a trigger, so that forgetting somebody in the CRM forgets
--     them here too. crm_unsubscribes: two, so that whoever goes on the CRM's
--     list has said no here as well, at every address they've had, and an
--     admin who takes them off it doesn't undo what they said to a newsletter.
--   crm_settings: a column, campaigns, which says that it's on here. Always
--     worked out, whoever writes the row.
--   delete_workspace(), admin_close_workspace(), admin_delete_user(): a
--     minute, not 8 seconds.
--   storage: one public bucket for pictures, and who may add to it.
-- If it says "canceling statement due to lock timeout" or "deadlock
-- detected", something else was using a table it needs: nothing was changed,
-- so run it again.
-- Undo: supabase/rollback/0063_campaigns_undo.sql, before 0062's.
-- ============================================================


set local lock_timeout = '2s';
do $$
declare ours text := (select string_agg(format('public.%I', c.relname), ', ') from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%'); stop_ timestamptz := clock_timestamp() + interval '4 seconds';
begin
  if to_regclass('public.crm_forgotten') is null or to_regprocedure('public.crm_role_of(uuid,uuid)') is null then raise exception 'Run 0062 (the CRM) first.'; end if;
  -- Run again: its tables all at once or not at all, and let go of while waiting. One by one, this and somebody unsubscribing would each hold what the other needs
  while ours is not null loop
    begin
      perform set_config('lock_timeout', '100ms', true);
      drop policy if exists "campaign images add" on storage.objects;      -- (section 9 makes it)
      execute 'lock table ' || ours || ' in access exclusive mode nowait'; exit;
    exception when lock_not_available then
      if clock_timestamp() > stop_ then raise exception 'canceling statement due to lock timeout' using errcode = '55P03'; end if;
      perform pg_sleep(0.05);
    end;
  end loop;
  perform set_config('lock_timeout', '2s', true);
end $$;

-- ============================================================ 1. tables
create table if not exists public.mkt_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  enabled boolean not null default false,                                        -- only Kanbo's own admin
  monthly_allowance integer not null default 0 check (monthly_allowance >= 0),   -- what the price includes
  hard_cap integer not null default 0 check (hard_cap >= monthly_allowance),     -- where the month stops. Never null: 0 sends nothing
  one_company boolean not null default true,                                     -- true: a no to one brand is a no to all of them
  writers uuid[] not null default '{}', senders uuid[] not null default '{}',    -- besides owners and admins: who may see contacts and write; who may also send and export
  tenant text unique,                                                            -- its name at Amazon, 'ws-' and 12 hex digits
  tests_day date, tests integer not null default 0, updated_at timestamptz not null default now());
create table if not exists public.mkt_domains (
  id integer generated always as identity primary key,
  workspace_id uuid references public.workspaces (id) on delete set null,        -- null: that workspace has closed, and the domain is still set up at Amazon
  domain text not null unique check (domain = lower(domain)), state text not null default 'waiting' check (state in ('waiting', 'ready', 'broken')),
  made_at timestamptz,                                                           -- when WE made it at Amazon. Null: we haven't, so "already exists" is a stranger's
  records jsonb not null default '[]', link_host text, cap_floor integer not null default 1000 check (cap_floor >= 0),
  checked_at timestamptz, created_at timestamptz not null default now());
create index if not exists mkt_domains_ws on public.mkt_domains (workspace_id);
create table if not exists public.mkt_brands (
  id integer generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain_id integer references public.mkt_domains (id) on delete set null, name text not null check (length(btrim(name)) between 1 and 100),
  from_name text not null default '' check (octet_length(from_name) <= 45),      -- (what fits in one encoded word of a From line)
  from_email text, reply_to text, logo_url text, theme jsonb not null default '{}',
  company text not null default '', company_no text not null default '', registered_office text not null default '', postal_address text not null default '', privacy_url text,
  add_utm boolean not null default true, open_tracking boolean not null default true,
  none_said_no_at timestamptz, none_said_no_by uuid references auth.users (id) on delete set null,      -- an admin's word that nobody has ever said no to this brand. Without it, or a finished file of those who did, nothing goes
  archived_at timestamptz, created_by uuid references auth.users (id) on delete set null, created_at timestamptz not null default now());
create index if not exists mkt_brands_ws on public.mkt_brands (workspace_id);
create index if not exists mkt_brands_domain on public.mkt_brands (domain_id);
create table if not exists public.mkt_fields (
  workspace_id uuid not null references public.workspaces (id) on delete cascade, key text not null check (key ~ '^[a-z][a-z0-9_]{0,40}$' and key not in ('email', 'first_name', 'last_name')),
  label text not null check (length(btrim(label)) between 1 and 80), type text not null check (type in ('text', 'number', 'date', 'checkbox')), created_at timestamptz not null default clock_timestamp(), primary key (workspace_id, key));
create table if not exists public.mkt_audiences (
  id integer generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200), kind text not null check (kind in ('list', 'rules')),
  rules jsonb check (pg_column_size(rules) <= 65536), created_by uuid references auth.users (id) on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists mkt_audiences_ws on public.mkt_audiences (workspace_id);
create table if not exists public.mkt_sources (                                  -- each file, each other system, and "by hand": where a yes or a no came from
  id integer generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade,
  brand_id integer references public.mkt_brands (id), audience_id integer references public.mkt_audiences (id) on delete set null,      -- a list everybody in it is put on
  kind text not null check (kind in ('file', 'door', 'hand')), means text not null default 'people' check (means in ('people', 'said_no', 'never', 'seen')),
  name text not null check (length(btrim(name)) between 1 and 200), basis text check (basis in ('consent', 'soft_opt_in', 'company')),   -- null: not sure, so nobody is subscribed
  told text not null default '' check (length(told) <= 2000), dated date,        -- what they were told; the date for rows that bring none
  rows_total integer, rows_done integer not null default 0,                      -- a file: half of one is worse than none, so it holds things up until it's all in (mkt_half_in)
  secret_hash text unique, off_at timestamptz, last_at timestamptz, new_day date, new_count integer not null default 0,
  counts jsonb not null default '{}', created_by uuid references auth.users (id) on delete set null, created_at timestamptz not null default now(),
  check (kind <> 'door' or secret_hash is not null), check (kind <> 'file' or rows_total is not null), check (means in ('never', 'seen') or brand_id is not null));
create index if not exists mkt_sources_ws on public.mkt_sources (workspace_id, id desc);
create index if not exists mkt_sources_brand on public.mkt_sources (brand_id);
create index if not exists mkt_sources_audience on public.mkt_sources (audience_id) where audience_id is not null;
create table if not exists public.mkt_campaigns (
  id integer generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade,
  brand_id integer references public.mkt_brands (id), kind text not null default 'once' check (kind in ('once', 'welcome', 'template')),
  name text not null check (length(btrim(name)) between 1 and 200), subject text not null default '' check (length(subject) <= 300), preview text not null default '' check (length(preview) <= 300),
  audience jsonb not null default '{"include": [], "exclude": []}' check (jsonb_typeof(audience) = 'object' and pg_column_size(audience) <= 65536),
  most integer check (most > 0),                                                 -- "at most this many, the most engaged first": the first weeks on a new domain
  design jsonb check (pg_column_size(design) <= 1000000), html text check (length(html) <= 1000000),      -- one or the other
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled')),
  send_at timestamptz, stop_at timestamptz, expected integer,                    -- expected: how many the person was told when they pressed
  frozen jsonb,                                                                  -- {from, replyTo, subject, html, text, slots, audience}: all a send needs, from the moment it's scheduled
  counts jsonb not null default '{}',                                            -- who was left out as it started, by why
  taken integer not null default 0, reporting integer not null default 0, dead integer not null default 0, refused integer not null default 0, complaints integer not null default 0,
  let_go smallint not null default 0 check (let_go between 0 and 2),             -- "carry on" after a stop: 1 a workspace admin, 2 Kanbo's own
  canary_at timestamptz, canary_back_at timestamptz, wait_until timestamptz, paused_why text,   -- wait_until: today's limit is used up, so it carries on tomorrow at the same hour
  totals jsonb, totals_at timestamptz, report jsonb, cleaned_at timestamptz,     -- cleaned_at: two years on, who got it is deleted, and `totals` and `report` are all that's left
  scheduled_by uuid references auth.users (id) on delete set null, started_at timestamptz, finished_at timestamptz,
  told_of timestamptz,                                                           -- its updated_at when its people were emailed that it had stopped by itself. Letting it go on moves that, so the next time is told too
  created_by uuid references auth.users (id) on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (status = 'draft' or kind = 'template' or (brand_id is not null and frozen is not null)));
create index if not exists mkt_campaigns_ws on public.mkt_campaigns (workspace_id, id desc);
create index if not exists mkt_campaigns_brand on public.mkt_campaigns (brand_id);
create unique index if not exists mkt_campaigns_welcome on public.mkt_campaigns (brand_id) where kind = 'welcome' and status in ('sending', 'paused');
create index if not exists mkt_campaigns_busy on public.mkt_campaigns (status) where status in ('scheduled', 'sending', 'paused');
create table if not exists public.mkt_links (
  campaign_id integer not null references public.mkt_campaigns (id) on delete cascade, n smallint not null, url text not null check (url ~* '^(https?://|mailto:|tel:)'),
  off_at timestamptz, primary key (campaign_id, n));                             -- off_at: Kanbo's admin has stopped it
create table if not exists public.mkt_contacts (
  id bigint generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null check (email = lower(email) and octet_length(email) = length(email) and length(email) between 3 and 320),       -- plain ASCII: Amazon refuses the rest
  first_name text not null default '' check (length(first_name) <= 100), last_name text not null default '' check (length(last_name) <= 100),
  attrs jsonb not null default '{}' check (jsonb_typeof(attrs) = 'object' and pg_column_size(attrs) <= 262144),
  state text not null default 'ok' check (state in ('ok', 'bounced', 'complained', 'blocked')), soft_bounces smallint not null default 0, no_tracking boolean not null default false,
  let_back boolean not null default false,                                       -- they bounced or reported spam, and may be written to again: Amazon has still to be asked to stop holding them back
  moved_to bigint,                                                               -- the same person's address now: nothing goes to this one, and a no given here is theirs there
  source_id integer, last_sent_at timestamptz, last_open_at timestamptz, last_click_at timestamptz, created_at timestamptz not null default now()) with (fillfactor = 85);
create unique index if not exists mkt_contacts_email on public.mkt_contacts (workspace_id, email);
create index if not exists mkt_contacts_walk on public.mkt_contacts (workspace_id, id);
create index if not exists mkt_contacts_moved on public.mkt_contacts (moved_to) where moved_to is not null;
create index if not exists mkt_contacts_let_back on public.mkt_contacts (id) where let_back;
create table if not exists public.mkt_consents (
  contact_id bigint not null references public.mkt_contacts (id) on delete cascade, brand_id integer not null references public.mkt_brands (id) on delete cascade,
  source_id integer, status text not null check (status in ('subscribed', 'unsubscribed')),
  how text not null check (how in ('import', 'door', 'hand', 'page', 'one_click', 'reply', 'complaint')),
  agreed_at timestamptz, at timestamptz not null default now(), primary key (contact_id, brand_id));      -- agreed_at: when THEY did, null = not known; at: when we heard
create index if not exists mkt_consents_brand on public.mkt_consents (brand_id);
create table if not exists public.mkt_audience_members (
  audience_id integer not null references public.mkt_audiences (id) on delete cascade, contact_id bigint not null references public.mkt_contacts (id) on delete cascade, primary key (audience_id, contact_id));
create index if not exists mkt_audience_members_contact on public.mkt_audience_members (contact_id);
create table if not exists public.mkt_sends (
  contact_id bigint not null,                                                    -- no foreign key: the numbers stay when a person is forgotten
  campaign_id integer not null references public.mkt_campaigns (id) on delete cascade,
  opens integer not null default 0, clicks integer not null default 0, turn smallint not null default 0, tries smallint not null default 0,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped', 'unsure')),
  batch uuid, claimed_at timestamptz, again_at timestamptz, sent_at timestamptz, opened_at timestamptz, clicked_at timestamptz, unsubscribed_at timestamptz, bounced_at timestamptz, complained_at timestamptz,
  bounce text check (bounce in ('dead', 'refused', 'soft', 'held')), error text, primary key (campaign_id, contact_id))
  with (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02);
create index if not exists mkt_sends_next on public.mkt_sends (campaign_id, turn, contact_id) where status = 'queued';
create index if not exists mkt_sends_open on public.mkt_sends (claimed_at) where status = 'sending';
create table if not exists public.mkt_clicks (
  campaign_id integer not null references public.mkt_campaigns (id) on delete cascade, contact_id bigint not null, n smallint not null,
  at timestamptz not null, times integer not null default 1, machine boolean not null default false, primary key (campaign_id, contact_id, n));
create table if not exists public.mkt_days (domain_id integer not null references public.mkt_domains (id) on delete cascade, day date not null, sent integer not null default 0, healthy boolean not null default true, primary key (domain_id, day));
create table if not exists public.mkt_usage (workspace_id uuid not null references public.workspaces (id) on delete cascade, month date not null, sent integer not null default 0, primary key (workspace_id, month));
create table if not exists public.mkt_worker (id smallint primary key default 1 check (id = 1), token uuid, lease_until timestamptz, wait_until timestamptz, wait_why text, last_campaign integer not null default 0, batches uuid[] not null default '{}',      -- the last sixty lots that were asked for
  ticked_at timestamptz, last_event_at timestamptz, told_at timestamptz, amazon jsonb,                                      -- told_at: when the owner was last emailed about a wait; amazon: its last GetAccount
  link_key text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),                       -- signs every link in every email ever sent: made once, never changed, and gone with this table
  events_key text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));
insert into public.mkt_worker (id) values (1) on conflict do nothing;
create table if not exists public.mkt_log (                                      -- only ever added to; never an address in it
  id bigint generated always as identity primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade, at timestamptz not null default now(), by uuid,
  what text not null check (length(what) <= 40), contact_id bigint, brand_id integer, campaign_id integer, detail jsonb not null default '{}');
create index if not exists mkt_log_ws on public.mkt_log (workspace_id, at desc);
create index if not exists mkt_log_contact on public.mkt_log (contact_id) where contact_id is not null;
create table if not exists public.mkt_canva (                                    -- somebody's own Canva, in one workspace: what it lets us in with, and the sign-in that's under way. The function locks both tokens with a key the database hasn't got
  workspace_id uuid not null references public.workspaces (id) on delete cascade, user_id uuid not null references auth.users (id) on delete cascade,
  state text unique, verifier text, asked_at timestamptz,                         -- the sign-in: used once, within ten minutes, by whoever began it
  access_token text, refresh_token text, expires_at timestamptz, canva_user text, name text,
  pair uuid not null default gen_random_uuid(), lease_until timestamptz,          -- pair: another one with every new pair of tokens, so nothing that's saved late undoes what somebody else has done since. The lease: whoever's renewing them, because a refresh token works once
  updated_at timestamptz not null default now(), primary key (workspace_id, user_id));
create index if not exists mkt_canva_user on public.mkt_canva (user_id);

-- ============================================================ 2. who may
create or replace function public.mkt_can(p_ws uuid) returns text language sql stable security definer set search_path = public as $$
  select case when public.crm_admin(p_ws) then 'admin' when auth.uid() = any (s.senders) then 'send' when auth.uid() = any (s.writers) then 'write' end
    from public.mkt_settings s where s.workspace_id = p_ws and s.enabled and public.crm_in(p_ws);
$$;
create or replace function public.mkt_my_workspaces() returns setof uuid language sql stable security definer set search_path = public as $$
  select s.workspace_id from public.mkt_settings s where s.enabled and s.workspace_id in (select public.crm_my_workspaces()) and public.mkt_can(s.workspace_id) is not null;
$$;
create or replace function public.mkt_gate(p_ws uuid, p_need text default 'write') returns void language plpgsql stable security definer set search_path = public as $$
declare can text := public.mkt_can(p_ws);
begin
  if can is null then
    -- (whether it's on is only for the people of that workspace)
    if coalesce(public.crm_in(p_ws), false) and not exists (select 1 from public.mkt_settings s where s.workspace_id = p_ws and s.enabled) then perform public.crm_fail('CRM_FORBIDDEN', 'Campaigns isn’t switched on here.'); end if;
    perform public.crm_fail('CRM_FORBIDDEN', 'Campaigns isn’t open to you in this workspace. Ask an owner or admin.');
  end if;
  if array_position('{write,send,admin}', can) < array_position('{write,send,admin}', p_need) then
    perform public.crm_fail('CRM_FORBIDDEN', case p_need when 'admin' then 'Only an owner or admin can do that.' else 'You can write campaigns here, but not send or export. Ask an owner or admin.' end); end if;
end; $$;
create or replace function public.mkt_lock(p_ws uuid) returns void language sql set search_path = public as $$
  select pg_advisory_xact_lock(hashtextextended('kanbo-mkt:' || p_ws::text, 63));
$$;
create or replace function public.mkt_note(p_ws uuid, p_what text, p_campaign integer default null, p_brand integer default null, p_contact bigint default null, p_detail jsonb default '{}', p_by uuid default auth.uid()) returns void language sql security definer set search_path = public as $$
  insert into public.mkt_log (workspace_id, at, by, what, campaign_id, brand_id, contact_id, detail) values (p_ws, clock_timestamp(), p_by, p_what, p_campaign, p_brand, p_contact, p_detail);
$$;
/* A name as it's kept. */
create or replace function public.mkt_name(p text, p_what text, p_most integer) returns text language plpgsql stable set search_path = public as $$
declare t text := btrim(regexp_replace(coalesce(p, ''), '[[:space:][:cntrl:]]+', ' ', 'g'));
begin
  if t = '' then perform public.crm_fail('CRM_REQUIRED', 'Give the ' || p_what || ' a name.'); end if;
  if length(t) > p_most then perform public.crm_fail('CRM_INVALID', 'Keep the ' || p_what || '’s name under ' || p_most || ' letters.'); end if;
  return t;
end; $$;


-- ============================================================ 3. who gets it
create or replace function public.mkt_email(p text) returns text language plpgsql immutable strict set search_path = public as $$
declare e text := public.crm_email(p);      -- (asked once: that's most of the work of a file)
begin
  return case when octet_length(e) = length(e) and e !~ '@placeholder\.email$' then e end;
end; $$;
/* These three have no "set search_path", on purpose: that way Postgres writes them into the query, instead of calling each 75,000 times for one count.
   They only use what's built in, and nothing runs with more rights because of them. */
create or replace function public.mkt_trim(p text) returns text language sql immutable as $$
  select btrim(p, E' \t\n\r\f\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
$$;
/* Lower case without accents: fold() of the app's values.ts, letter for letter, and quicker for a text in plain ones. */
create or replace function public.mkt_fold(p text) returns text language sql immutable as $$
  select case when octet_length(coalesce(p, '')) = length(coalesce(p, '')) then lower(coalesce(p, ''))
              else replace(replace(replace(translate(regexp_replace(normalize(lower(p), NFKD), '[\u0300-\u036F]', '', 'g'), 'øłđı', 'oldi'), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe') end;
$$;
/* Why somebody can't be written to for a brand: 'ok' when they can. From their contact (moved_to, state), what they've said to it (status, how, at) and
   the CRM's list of people not to email (reason, at). Nobody gets past that list except by saying yes themselves, afterwards. */
create or replace function public.mkt_why(p_moved bigint, p_state text, p_said text, p_how text, p_at timestamptz, p_off text, p_off_at timestamptz) returns text language sql immutable as $$
  select case when p_moved is not null then 'moved' when p_state <> 'ok' then p_state
              when p_off_at is not null and (p_said = 'subscribed' and p_how = 'page' and p_at > p_off_at) is not true then case when p_off in ('bounce', 'bounced') then 'bounced' else 'unsubscribed' end
              when p_said = 'subscribed' then 'ok' when p_said is null then 'never_agreed' else 'unsubscribed' end;
$$;
/* One line of somebody's words, as it's kept: an accent in one piece with its letter, so that "Müller" is found however the file wrote it. */
create or replace function public.mkt_line(p text) returns text language sql immutable set search_path = public as $$
  select public.mkt_trim(regexp_replace(normalize(coalesce(p, '')), '[[:space:][:cntrl:]]+', ' ', 'g'));
$$;
/* A column's value as it's kept. Null: there's nothing there, or it isn't one. */
create or replace function public.mkt_value(p_type text, p jsonb) returns jsonb language plpgsql immutable set search_path = public as $$
declare t text := case when jsonb_typeof(p) in ('string', 'number', 'boolean') then public.mkt_trim(left(p #>> '{}', 5000)) end;
begin
  if coalesce(t, '') = '' then return null; end if;
  if p_type = 'text' then return to_jsonb(left(normalize(t), 500)); end if;
  if p_type = 'date' then return case when public.crm_is_day(left(t, 10)) and t !~ '^0' and substr(t, 11, 1) in ('', 'T', ' ') then to_jsonb(left(t, 10)) end; end if;      -- (the year 1 is how some systems write "never")
  if p_type = 'checkbox' then return case when lower(t) in ('true', 'yes', 'y', '1', 'on') then 'true'::jsonb when lower(t) in ('false', 'no', 'n', '0', 'off') then 'false'::jsonb end; end if;
  t := regexp_replace(t, '[,[:space:]]', '', 'g');
  return case when t ~ '^-?[0-9]{1,15}(\.[0-9]+)?$' then to_jsonb(trim_scale(round(t::numeric, 6))) end;
end; $$;

/* Rules, {join, items: [{field, op, value}]}, as a condition on mkt_contacts c that's always true or false. It means what rules.ts means (campaigns.pglite.test.ts
   asks both), and one that's unfinished, or about something that's gone, is an error: on the "leave out" side, "matches nobody" would write to those people. */
create or replace function public.mkt_where(p_ws uuid, p jsonb, p_now timestamptz default now()) returns text language plpgsql stable security definer set search_path = public as $$
declare parts text[] := '{}'; x jsonb; f text; o text; v text; t text; col text; cond text; sign text; today date := (p_now at time zone 'Europe/London')::date;
begin
  if coalesce(p ->> 'join', '') not in ('and', 'or') or not (case when jsonb_typeof(p -> 'items') = 'array' then jsonb_array_length(p -> 'items') between 1 and 20 else false end) then
    perform public.crm_fail('CRM_INVALID', 'Those rules can’t be read.'); end if;
  for x in select e.x from jsonb_array_elements(p -> 'items') with ordinality e(x, n) order by e.n loop
    f := x ->> 'field'; o := coalesce(x ->> 'op', ''); v := case when jsonb_typeof(x -> 'value') = 'string' then x ->> 'value' else '' end; t := null; cond := null;
    sign := case o when 'is' then '=' when 'gte' then '>=' when 'lte' then '<=' end;
    if f in ('email', 'first_name', 'last_name') then t := 'text'; col := 'c.' || f;
    elsif f in ('$opened', '$clicked', '$added') then t := 'days'; col := case f when '$opened' then 'c.last_open_at' when '$clicked' then 'c.last_click_at' else 'c.created_at' end;
    elsif f = '$campaign' then t := 'campaign';
    else select k.type, format('(c.attrs ->> %L)', k.key) into t, col from public.mkt_fields k where k.workspace_id = p_ws and k.key = f; end if;
    if t is null then perform public.crm_fail('CRM_INVALID', 'A rule is about something that isn’t here any more.'); end if;

    if t = 'days' then
      if o in ('within', 'not_within') and v ~ '^[1-9][0-9]{0,2}$' then cond := format('%scoalesce(%s > %L::timestamptz, false)', case o when 'not_within' then 'not ' else '' end, col, p_now - make_interval(hours => 24 * v::integer)); end if;
    elsif t = 'campaign' then
      if v ~ '^[1-9][0-9]{0,8}$' and o in ('got', 'not_got', 'opened', 'not_opened', 'clicked', 'not_clicked') then
        -- (two years on, who got it is deleted: that isn't "nobody got it")
        if not exists (select 1 from public.mkt_campaigns k where k.id = v::integer and k.workspace_id = p_ws and k.cleaned_at is null) then perform public.crm_fail('CRM_INVALID', 'A rule is about something that isn’t here any more.'); end if;
        -- (or to an address they had before, unless it came back from there: they've had it all the same)
        cond := format('%1$s(exists (select 1 from public.mkt_sends s where s.campaign_id = %2$s and s.contact_id = c.id and %3$s) or c.id in (with recursive h(id) as (
            select o.moved_to from public.mkt_contacts o join public.mkt_sends s on s.contact_id = o.id where o.moved_to is not null and s.campaign_id = %2$s and s.bounced_at is null and %3$s
            union select o.moved_to from h join public.mkt_contacts o on o.id = h.id where o.moved_to is not null) select h.id from h))', case o when 'not_got' then 'not ' else '' end, v,
          case o when 'opened' then 's.opened_at is not null' when 'clicked' then 's.clicked_at is not null'
                 when 'not_opened' then 's.status = ''sent'' and s.bounced_at is null and s.unsubscribed_at is null and s.opened_at is null'
                 when 'not_clicked' then 's.status = ''sent'' and s.bounced_at is null and s.unsubscribed_at is null and s.clicked_at is null'
                 else 's.status in (''sending'', ''sent'', ''unsure'')' end); end if;       -- "got it" is anybody it may have reached
    elsif o in ('empty', 'not_empty') and t <> 'checkbox' then cond := format('coalesce(%s, '''') %s ''''', col, case o when 'empty' then '=' else '<>' end);
    elsif t = 'text' then
      if public.mkt_trim(v) <> '' and length(v) <= 200 and o in ('contains', 'not_contains', 'is', 'is_not') then
        col := format('public.mkt_fold(%s)', col); v := public.mkt_fold(normalize(public.mkt_trim(v)));      -- (what's kept has no spaces round it)
        cond := case o when 'is' then format('%s = %L', col, v) when 'is_not' then format('%s <> %L', col, v) else format('position(%L in %s) %s 0', v, col, case o when 'contains' then '>' else '=' end) end; end if;
    elsif t = 'number' then
      if sign is not null and v ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' then cond := format('coalesce(case when jsonb_typeof(c.attrs -> %L) = ''number'' then (c.attrs ->> %L)::numeric %s %L::numeric end, false)', f, f, sign, v); end if;
    elsif t = 'checkbox' then
      if o = 'is' and v in ('true', 'false') then cond := format('coalesce(%s, '''') %s ''true''', col, case v when 'true' then '=' else '<>' end); end if;
    else
      -- (a day that isn't one is nothing there. Only the last few of a month need looking at twice)
      col := format('(case when %1$s ~ ''^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'' and %1$s !~ ''^0'' and (right(%1$s, 2) < ''29'' or public.crm_is_day(%1$s)) then %1$s end collate "C")', col);
      if o in ('within', 'not_within') and v ~ '^[1-9][0-9]{0,2}$' then cond := format('%scoalesce(%s between %L and %L, false)', case o when 'not_within' then 'not ' else '' end, col, (today - v::integer)::text, today::text);
      elsif o = 'next' and v ~ '^[1-9][0-9]{0,2}$' then cond := format('coalesce(%s between %L and %L, false)', col, today::text, (today + v::integer)::text);
      elsif sign is not null and public.crm_is_day(v) and v !~ '^0' then cond := format('coalesce(%s %s %L, false)', col, sign, v); end if;
    end if;
    if cond is null then perform public.crm_fail('CRM_INVALID', 'One of the rules isn’t finished.'); end if;
    parts := parts || ('(' || cond || ')');
  end loop;
  return '(' || array_to_string(parts, case p ->> 'join' when 'or' then ' or ' else ' and ' end) || ')';
end; $$;
/* {include, exclude: [{"everyone": true} | {"audience": id} | {"rules": {…}}]} → everybody in it, with whose turn it is and why they can't be written to ('ok':
   they can). The page's count and the sending both run THIS, so they can't disagree. $1 the workspace, $2 the brand.
   Whoever runs it has "set enable_nestloop = off". Postgres can't guess how many people a rule finds: from five of them it made one person, and then read the CRM's whole
   list again for each of 12,000. (That's why they're in a "case" as well: of that it expects half.) And "set jit = off": compiling many rules takes longer than running them */
create or replace function public.mkt_people_sql(p_ws uuid, p_audience jsonb, p_now timestamptz default now()) returns text language plpgsql stable security definer set search_path = public as $$
declare side text; x jsonb; a public.mkt_audiences; parts text[]; sides text[] := '{}'; seen text := 'greatest(c.last_open_at, c.last_click_at)';
begin
  foreach side in array '{include,exclude}'::text[] loop
    parts := '{}';
    if coalesce(jsonb_typeof(p_audience -> side), 'null') not in ('array', 'null') or (case when jsonb_typeof(p_audience -> side) = 'array' then jsonb_array_length(p_audience -> side) else 0 end) > 50 then perform public.crm_fail('CRM_INVALID', 'That audience can’t be read.'); end if;
    for x in select e from jsonb_array_elements(case when jsonb_typeof(p_audience -> side) = 'array' then p_audience -> side else '[]' end) e loop
      if x -> 'everyone' = 'true' then parts := parts || 'true'::text;
      elsif jsonb_typeof(x -> 'rules') = 'object' then parts := parts || public.mkt_where(p_ws, x -> 'rules', p_now);
      elsif jsonb_typeof(x -> 'audience') = 'number' and x ->> 'audience' ~ '^[1-9][0-9]{0,8}$' then
        select y.* into a from public.mkt_audiences y where y.id = (x ->> 'audience')::integer and y.workspace_id = p_ws;
        if not found then perform public.crm_fail('CRM_NOT_FOUND', 'One of those audiences isn’t here any more.'); end if;      -- never quietly nobody (or, on the "leave out" side, everybody)
        parts := parts || case a.kind when 'rules' then public.mkt_where(p_ws, a.rules, p_now) else format('exists (select 1 from public.mkt_audience_members m where m.audience_id = %s and m.contact_id = c.id)', a.id) end;
      else perform public.crm_fail('CRM_INVALID', 'That audience can’t be read.'); end if;
    end loop;
    sides := sides || case when cardinality(parts) = 0 then 'false' else '(' || array_to_string(parts, ' or ') || ')' end;
  end loop;
  return format('select c.id, (case when %1$s > %2$L::timestamptz then 0 when %1$s > %3$L::timestamptz then 1 when %1$s is not null then 2 else 3 end)::smallint as turn,', seen, p_now - interval '30 days', p_now - interval '90 days')
    || ' public.mkt_why(c.moved_to, c.state, k.status, k.how, k.at, u.reason, u.at) as why'
    || ' from public.mkt_contacts c left join public.mkt_consents k on k.contact_id = c.id and k.brand_id = $2 left join public.crm_unsubscribes u on u.workspace_id = $1 and u.email = c.email'
    || ' where c.workspace_id = $1 and case when ' || sides[1] || ' and not ' || sides[2] || ' then true else false end';
end; $$;
/* The audience as it is now: rule audiences written out, so that editing one later can't change who a scheduled campaign goes to. Lists stay lists. */
create or replace function public.mkt_freeze(p_ws uuid, p_audience jsonb) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_object_agg(side, (select coalesce(jsonb_agg(case when a.kind = 'rules' then jsonb_build_object('rules', a.rules, 'name', a.name) else e.x end order by e.n), '[]')
      from jsonb_array_elements(case when jsonb_typeof(p_audience -> side) = 'array' then p_audience -> side else '[]' end) with ordinality e(x, n)
      left join public.mkt_audiences a on a.workspace_id = p_ws and a.id = case when e.x ->> 'audience' ~ '^[0-9]{1,9}$' then (e.x ->> 'audience')::integer end)) from unnest('{include,exclude}'::text[]) side;
$$;
/* What this From domain may send in a day: 1.5 times its best healthy day of the last 90 (after a bad one, half of it, and up again from there); never under the floor. */
create or replace function public.mkt_cap(p_domain integer, p_day date) returns integer language sql stable security definer set search_path = public as $$
  with d as (select x.day, x.sent, x.healthy from public.mkt_days x where x.domain_id = p_domain and x.sent > 0 and x.day < p_day and x.day >= p_day - 90),
       bad as (select max(day) as day from d where not healthy)
  select greatest((select o.cap_floor from public.mkt_domains o where o.id = p_domain),
    case when bad.day is not null and bad.day = (select max(day) from d) then (select d.sent / 2 from d where d.day = bad.day)
         else floor(coalesce((select max(d.sent) from d where bad.day is null or d.day > bad.day), 0) * 1.5)::integer end) from bad;
$$;
/* How many emails are still to go in what's scheduled or part way (for one domain: in what's going out now). */
create or replace function public.mkt_waiting(p_ws uuid, p_domain integer default null) returns integer language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when x.started_at is null or not exists (select 1 from public.mkt_sends s where s.campaign_id = x.id) then coalesce(least(x.expected, x.most), 0)
                           else (select count(*) from public.mkt_sends s where s.campaign_id = x.id and s.status = 'queued') end), 0)::integer
    from public.mkt_campaigns x join public.mkt_brands b on b.id = x.brand_id
   where x.workspace_id = p_ws and x.kind = 'once' and x.status in ('scheduled', 'sending', 'paused') and (p_domain is null or (b.domain_id = p_domain and x.status = 'sending'));
$$;
create or replace function public.mkt_sent(p_ws uuid, p_now timestamptz default now()) returns integer language sql stable security definer set search_path = public as $$
  select coalesce((select u.sent from public.mkt_usage u where u.workspace_id = p_ws and u.month = date_trunc('month', p_now at time zone 'UTC')::date), 0);
$$;
/* A CountAnswer. What's left is what's left for THIS one: less what other campaigns are still going to send. */
create or replace function public.mkt_count(p_ws uuid, p_brand integer, p_audience jsonb) returns jsonb language plpgsql stable security definer set search_path = public set enable_nestloop = off set jit = off as $$
declare got jsonb; dom integer; day_ date := (now() at time zone 'UTC')::date;
begin
  perform public.mkt_gate(p_ws);
  select b.domain_id into dom from public.mkt_brands b where b.id = p_brand and b.workspace_id = p_ws;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  execute 'select coalesce(jsonb_object_agg(why, n), ''{}'') from (select why, count(*) as n from (' || public.mkt_people_sql(p_ws, p_audience) || ') p group by why) z' into got using p_ws, p_brand;
  return jsonb_build_object('get', coalesce((got ->> 'ok')::integer, 0), 'out', got - 'ok',
    'leftThisMonth', (select greatest(0, s.hard_cap - public.mkt_sent(p_ws) - public.mkt_waiting(p_ws)) from public.mkt_settings s where s.workspace_id = p_ws),
    'leftToday', case when dom is null then 0 else greatest(0, public.mkt_cap(dom, day_) - coalesce((select y.sent from public.mkt_days y where y.domain_id = dom and y.day = day_), 0) - public.mkt_waiting(p_ws, dom)) end);
end; $$;


-- ============================================================ 4. what people have said, and bringing them in
/* These, and every other address of the same people: one that changed points at the newer one, and a no goes along that line both ways. */
create or replace function public.mkt_same(p_contacts bigint[]) returns bigint[] language sql stable security definer set search_path = public as $$
  with recursive s(id) as (select unnest(p_contacts) union select x.id from s cross join lateral (
      select c.moved_to from public.mkt_contacts c where c.id = s.id and c.moved_to is not null union all select c.id from public.mkt_contacts c where c.moved_to = s.id) x(id))
  select coalesce(array_agg(s.id), '{}') from s;
$$;
/* They've said no: to these brands (null: to every one, or with separate companies each of them to those they've had to do with: their page names each brand they've answered, and mustn't tell them who else there is),
   whichever of their addresses it came from. Gives back whose answer that changed.
   What they'd agreed to before goes in the log, because we may be asked one day why we wrote to them. */
create or replace function public.mkt_no(p_ws uuid, p_contacts bigint[], p_brands integer[], p_how text, p_source integer default null, p_campaign integer default null, p_by uuid default null, p_at timestamptz default now()) returns bigint[]
language plpgsql security definer set search_path = public as $$
declare them bigint[] := public.mkt_same(p_contacts); had jsonb; changed bigint[]; theirs boolean := p_brands is null and not (select s.one_company from public.mkt_settings s where s.workspace_id = p_ws);
begin
  select jsonb_object_agg(k.contact_id || ':' || k.brand_id, jsonb_strip_nulls(jsonb_build_object('source', k.source_id, 'agreedAt', k.agreed_at, 'at', k.at))) into had
    from public.mkt_consents k where k.contact_id = any (them) and k.status = 'subscribed' and (p_brands is null or k.brand_id = any (p_brands));
  with said as (
    insert into public.mkt_consents as k (contact_id, brand_id, source_id, status, how, at)
    select c.id, b.id, p_source, 'unsubscribed', p_how, p_at from public.mkt_contacts c cross join lateral (select case when theirs then public.mkt_same(array[c.id]) end as ids) one join public.mkt_brands b on b.workspace_id = p_ws and (p_brands is null or b.id = any (p_brands))
     where c.id = any (them) and c.workspace_id = p_ws and (theirs is not true or exists (select 1 from public.mkt_consents x where x.contact_id = any (one.ids) and x.brand_id = b.id)) order by c.id, b.id
    on conflict (contact_id, brand_id) do update set status = 'unsubscribed', how = excluded.how, source_id = excluded.source_id, at = excluded.at where k.status = 'subscribed'
    returning k.contact_id, k.brand_id
  ), wrote as (                                                                  -- (a file of 20,000 noes is its own record: only what it changed is written down)
    insert into public.mkt_log (workspace_id, at, by, what, contact_id, brand_id, campaign_id, detail)
    select p_ws, p_at, p_by, 'said no', y.contact_id, y.brand_id, p_campaign, jsonb_strip_nulls(jsonb_build_object('how', p_how, 'source', p_source, 'had', had -> (y.contact_id || ':' || y.brand_id)))
      from said y where p_how not in ('import', 'door') or had ? (y.contact_id || ':' || y.brand_id))
  select array_agg(distinct y.contact_id) into changed from said y;
  return coalesce(changed, '{}');
end; $$;
/* Somebody's address has changed, says the system that told us. Every no they gave comes along, with their lists and what's known about them; a yes doesn't,
   because whoever tells us brings their own. The old address stops. */
create or replace function public.mkt_moved(p_ws uuid, p_old bigint, p_new bigint) returns void language plpgsql security definer set search_path = public as $$
declare them bigint[] := public.mkt_same(array[p_old, p_new]); o public.mkt_contacts; worst text;
begin
  update public.mkt_contacts c set moved_to = null where c.id = p_new and c.moved_to is not null;       -- (back to an address they had before)
  update public.mkt_contacts c set moved_to = p_new where c.id = p_old returning c.* into o;
  insert into public.mkt_consents as k (contact_id, brand_id, source_id, status, how, at)
  select t.id, n.brand_id, n.source_id, 'unsubscribed', n.how, n.at from unnest(them) t(id)
         cross join (select distinct on (x.brand_id) x.* from public.mkt_consents x where x.contact_id = any (them) and x.status = 'unsubscribed' order by x.brand_id, x.at desc) n order by 1, 2
  on conflict (contact_id, brand_id) do update set status = 'unsubscribed', how = excluded.how, source_id = excluded.source_id, at = excluded.at
     where k.status = 'subscribed' and not (k.how = 'page' and k.at > excluded.at);                     -- (unless they've since said yes themselves)
  -- (so does being on the CRM's list, whichever of their addresses it has: mkt_trg_listed makes it a no at all of them)
  insert into public.crm_unsubscribes (workspace_id, email, reason, at) select p_ws, (select c.email from public.mkt_contacts c where c.id = p_new), u.reason, max(u.at) over () from public.mkt_contacts c join public.crm_unsubscribes u on u.workspace_id = p_ws and u.email = c.email
   where c.id = any (them) and coalesce(u.reason, 'link') not in ('bounce', 'bounced') order by coalesce(u.reason, 'link') = 'hand', u.at desc limit 1
  on conflict (workspace_id, email) do update set reason = excluded.reason, at = excluded.at where crm_unsubscribes.reason in ('bounce', 'bounced');
  select min(c.state) into worst from public.mkt_contacts c where c.id = any (them) and c.state in ('blocked', 'complained');                -- (blocked first: that one isn't theirs to undo, and it outlasts a bounce that's put right)
  update public.mkt_contacts c set state = worst where c.id = any (them) and c.state not in ('blocked', worst);
  insert into public.mkt_audience_members (audience_id, contact_id) select m.audience_id, p_new from public.mkt_audience_members m where m.contact_id = p_old on conflict do nothing;
  delete from public.mkt_audience_members m where m.contact_id = p_old;
  update public.mkt_contacts c set first_name = coalesce(nullif(c.first_name, ''), o.first_name), last_name = coalesce(nullif(c.last_name, ''), o.last_name), attrs = o.attrs || c.attrs, no_tracking = c.no_tracking or o.no_tracking,
         last_open_at = greatest(c.last_open_at, o.last_open_at), last_click_at = greatest(c.last_click_at, o.last_click_at) where c.id = p_new;
  -- a campaign that's part way: their turn goes along to the new address, unless that has its own. And whoever has had it at one of theirs doesn't get it at another
  update public.mkt_sends s set contact_id = p_new from public.mkt_campaigns x where x.workspace_id = p_ws and x.status in ('sending', 'paused') and s.campaign_id = x.id and s.contact_id = p_old and s.status = 'queued'
     and not exists (select 1 from public.mkt_sends y where y.campaign_id = x.id and y.contact_id = p_new);
  delete from public.mkt_sends s using public.mkt_campaigns x where x.workspace_id = p_ws and x.status in ('sending', 'paused') and s.campaign_id = x.id and s.status = 'queued' and (s.contact_id = p_old or (s.contact_id = p_new
     and exists (select 1 from public.mkt_sends y where y.campaign_id = x.id and y.contact_id = any (them) and y.contact_id <> p_new and y.status in ('sending', 'sent', 'unsure') and y.bounced_at is null)));
  perform public.mkt_note(p_ws, 'changed address', p_contact => p_new);
end; $$;

/* The one way in, for a file, another system or by hand: up to 2,000 rows {email, first, last, attrs, at, no, was}. What the rows mean is the source's.
   No row can lift a no, bring back somebody forgotten, or empty a cell. A no for an address we don't have makes the contact, so that the next file can't miss it.
   p_room: how many new people it may still make (null: any number); whoever says no goes in all the same. There's an end to both, for a system that has gone wrong: all of Kanbo is on one disk. Gives back ImportCounts, and for a door how many of those
   added said no to nothing (newcomers) and how many there was no room for (notTaken). */
create or replace function public.mkt_put(p_source public.mkt_sources, p_rows jsonb, p_room integer default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare ws uuid := p_source.workspace_id; how_ text := case p_source.kind when 'file' then 'import' else p_source.kind end; key text; every boolean; types jsonb; total integer; r record;
        good jsonb; found_ integer; forgotten_ integer; here_ integer := 0; newcomers integer; made integer; known integer; extra integer; ids bigint[]; changed bigint[]; fresh bigint[] := '{}';
begin
  total := case when jsonb_typeof(p_rows) = 'array' then jsonb_array_length(p_rows) end;
  if total is null then perform public.crm_fail('CRM_INVALID', 'Those rows can’t be read.'); end if;
  if total > 2000 then perform public.crm_fail('CRM_LIMIT', 'Send up to 2,000 rows at a time.'); end if;
  perform public.mkt_lock(ws);
  select k.secret into key from public.crm_forget_keys k where k.workspace_id = ws;
  select coalesce((select s.one_company from public.mkt_settings s where s.workspace_id = ws), true) into every;
  select coalesce(jsonb_object_agg(f.key, f.type), '{}') into types from public.mkt_fields f where f.workspace_id = ws;

  -- each address once, as its last row has it (and a no in any of them counts, and every address they had before), with whether we have them, and whether they asked to be forgotten: there, or at one they had before
  with given as materialized (select public.mkt_email(e.x ->> 'email') as email, public.mkt_email(e.x ->> 'was') as was, e.x, e.n from jsonb_array_elements(p_rows) with ordinality e(x, n)
  ), one as materialized (
    select distinct on (g.email) g.email, g.x, g.n, p_source.means = 'said_no' or bool_or(coalesce(g.x ->> 'no', '') = 'true') over w as no, array_remove(array_agg(nullif(g.was, g.email)) over w, null) as was
      from given g where g.email is not null window w as (partition by g.email) order by g.email, g.n desc
  ), all_ as (
    select o.email, o.no, o.was, c.id, f.code is not null as gone, h.had is not null as had, h.opt_out, row_number() over (partition by c.id is null and not o.no order by o.n) as nth,
           left(public.mkt_line(o.x ->> 'first'), 100) as first, left(public.mkt_line(o.x ->> 'last'), 100) as last,
           (select coalesce(jsonb_object_agg(a.key, a.v), '{}') from (select a.key, public.mkt_value(types ->> a.key, a.value) as v from jsonb_each(case when jsonb_typeof(o.x -> 'attrs') = 'object' then o.x -> 'attrs' else '{}' end) a where types ? a.key) a where a.v is not null) as attrs,
           case when i.at is null then p_source.dated::timestamptz else least(i.at::timestamptz, now()) end as at
      from one o cross join lateral (select case when y !~ '^0' then y end as at from public.crm_iso(o.x ->> 'at') y) i left join public.mkt_contacts c on c.workspace_id = ws and c.email = o.email
      left join public.crm_forgotten f on key is not null and f.workspace_id = ws and f.code = encode(sha256(convert_to(key || o.email, 'UTF8')), 'hex')
      left join lateral (select true as had, y.opt_out from unnest(o.was) x join public.crm_forgotten y on y.workspace_id = ws and y.code = encode(sha256(convert_to(key || x, 'UTF8')), 'hex') order by y.opt_out limit 1) h on key is not null
  ) select coalesce(jsonb_agg(to_jsonb(a) order by a.email), '[]'), count(*) into good, found_ from all_ a;

  -- somebody forgotten isn't made again. That they said no stays: with the code, or on the CRM's list when it's their newer address we've been given
  select count(*) into forgotten_ from jsonb_array_elements(good) g(x) where (g.x ->> 'gone')::boolean or ((g.x ->> 'had')::boolean and g.x ->> 'id' is null);
  if forgotten_ > 0 then
    update public.crm_forgotten f set opt_out = 'hand' where f.workspace_id = ws and f.opt_out is null
       and f.code in (select encode(sha256(convert_to(key || (g.x ->> 'email'), 'UTF8')), 'hex') from jsonb_array_elements(good) g(x) where (g.x ->> 'gone')::boolean and ((g.x ->> 'no')::boolean or p_source.means = 'never')); end if;
  insert into public.crm_unsubscribes (workspace_id, email, reason) select ws, g.x ->> 'email', g.x ->> 'opt_out' from jsonb_array_elements(good) g(x) where not (g.x ->> 'gone')::boolean and g.x ->> 'opt_out' is not null
  on conflict (workspace_id, email) do update set reason = excluded.reason, at = excluded.at where crm_unsubscribes.reason in ('bounce', 'bounced');
  insert into public.crm_unsubscribes (workspace_id, email, reason, at) select distinct on (g.x ->> 'email') ws, g.x ->> 'email', u.reason, max(u.at) over (partition by g.x ->> 'email') from jsonb_array_elements(good) g(x) cross join jsonb_array_elements_text(g.x -> 'was') w(x) join public.crm_unsubscribes u on u.workspace_id = ws and u.email = w.x
   where not (g.x ->> 'gone')::boolean and coalesce(u.reason, 'link') not in ('bounce', 'bounced') order by g.x ->> 'email', coalesce(u.reason, 'link') = 'hand', u.at desc      -- (their own word first: the hand's can be undone by an admin. As of the last of them, whoever's that was: a yes from before it doesn't count)
  on conflict (workspace_id, email) do update set reason = excluded.reason, at = excluded.at where crm_unsubscribes.reason in ('bounce', 'bounced');
  if exists (select 1 from jsonb_array_elements(good) g(x) where g.x ->> 'id' is null or g.x -> 'was' <> '[]') then here_ := (select count(*) from public.mkt_contacts c where c.workspace_id = ws); end if;
  select count(*) filter (where g.late), jsonb_agg(g.x) filter (where not g.late) into extra, good
    from (select e.x, e.x ->> 'id' is null and case when p_source.means = 'never' or (e.x ->> 'no')::boolean then here_ >= 1000000 else here_ >= 500000 or (e.x ->> 'nth')::integer > coalesce(p_room, 2000) end as late from jsonb_array_elements(good) e(x)
           where not (e.x ->> 'gone')::boolean and (e.x ->> 'id' is not null or (not (e.x ->> 'had')::boolean and p_source.means <> 'seen'))) g;
  if extra > 0 and p_room is null then perform public.crm_fail('CRM_LIMIT', 'There’s room for 500,000 people here, and that many are in. Ask Kanbo if you need more.'); end if;
  good := coalesce(good, '[]');
  select count(*) into newcomers from jsonb_array_elements(good) g(x) where g.x ->> 'id' is null and not (g.x ->> 'no')::boolean;

  -- who they are
  insert into public.mkt_contacts (workspace_id, email, first_name, last_name, attrs, source_id)
  select ws, g.email, g.first, g.last, g.attrs, p_source.id from jsonb_to_recordset(good) as g(id bigint, email text, first text, last text, attrs jsonb) where g.id is null order by g.email
  on conflict (workspace_id, email) do nothing;
  get diagnostics made = row_count;
  known := jsonb_array_length(good) - made;
  update public.mkt_contacts c set first_name = n.first, last_name = n.last, attrs = n.attrs, last_click_at = n.clicked
    from (select k.id, coalesce(nullif(g.first, ''), k.first_name) as first, coalesce(nullif(g.last, ''), k.last_name) as last, k.attrs || g.attrs as attrs,
                 greatest(k.last_click_at, case when p_source.means = 'seen' then g.at end) as clicked
            from jsonb_to_recordset(good) as g(id bigint, first text, last text, attrs jsonb, at timestamptz) join public.mkt_contacts k on k.id = g.id) n
   where c.id = n.id and (c.first_name, c.last_name, c.attrs, c.last_click_at) is distinct from (n.first, n.last, n.attrs, n.clicked);       -- (a nightly sync of 75,000 people who haven't changed writes nothing)
  select coalesce(jsonb_agg(g.x || jsonb_build_object('id', c.id) order by c.id), '[]'), coalesce(array_agg(c.id order by c.id), '{}') into good, ids from jsonb_array_elements(good) g(x) join public.mkt_contacts c on c.workspace_id = ws and c.email = g.x ->> 'email';
  -- (an address they had before that nobody here has heard of is kept with them: the list of who has unsubscribed may come after, and have them under that one. Not one that was forgotten)
  insert into public.mkt_contacts (workspace_id, email, source_id, moved_to) select distinct on (w.x) ws, w.x, p_source.id, (g.x ->> 'id')::bigint from jsonb_array_elements(good) g(x) cross join jsonb_array_elements_text(g.x -> 'was') w(x)
   where here_ < 500000 and not exists (select 1 from public.crm_forgotten f where f.workspace_id = ws and f.code = encode(sha256(convert_to(key || w.x, 'UTF8')), 'hex')) order by w.x, (g.x ->> 'id')::bigint on conflict (workspace_id, email) do nothing;
  if p_source.means = 'never' then update public.mkt_contacts c set state = 'blocked' where c.id = any (public.mkt_same(ids)) and c.state <> 'blocked'; end if;      -- (whatever else is wrong with it: a bounce, or a spam report, may be put right one day)

  -- an address that changed. (Once: told every night, it would undo what they've since said themselves)
  for r in select distinct (g.x ->> 'id')::bigint as id, o.id as old_ from jsonb_array_elements(good) g(x) cross join jsonb_array_elements_text(g.x -> 'was') w(x) join public.mkt_contacts o on o.workspace_id = ws and o.email = w.x where o.moved_to is distinct from (g.x ->> 'id')::bigint order by 1, 2 loop
    perform public.mkt_moved(ws, r.old_, r.id);
  end loop;

  -- what they've said: the noes first, so that a yes never gets past one
  changed := public.mkt_no(ws, array(select (g.x ->> 'id')::bigint from jsonb_array_elements(good) g(x) where (g.x ->> 'no')::boolean), case when not every and p_source.brand_id is not null then array[p_source.brand_id] end, how_, p_source.id, null, auth.uid());
  if p_source.means = 'people' and p_source.basis is not null then
    with say as (
      insert into public.mkt_consents (contact_id, brand_id, source_id, status, how, agreed_at)
      select q.id, p_source.brand_id, p_source.id, case when q.no then 'unsubscribed' else 'subscribed' end, how_, case when not q.no then q.at end from (
        -- (one company: whoever has said no to one of its brands has said no to a new one too. When they come back to one of them, it's to that one)
        select g.id, g.at, every and exists (select 1 from public.mkt_consents n where n.contact_id = g.id and n.status = 'unsubscribed') as no
          from jsonb_to_recordset(good) as g(id bigint, at timestamptz, no boolean) join public.mkt_contacts c on c.id = g.id and c.moved_to is null where not g.no) q order by q.id
      on conflict (contact_id, brand_id) do nothing returning contact_id, status)
    select coalesce(array_agg(s.contact_id), '{}') into fresh from say s where s.status = 'subscribed'; end if;
  if p_source.audience_id is not null and p_source.means in ('people', 'said_no') then insert into public.mkt_audience_members (audience_id, contact_id) select p_source.audience_id, x from unnest(ids) x on conflict do nothing; end if;
  if p_source.kind <> 'file' and cardinality(fresh) > 0 then                     -- the brand's welcome email: whoever has just agreed, once ever. Never a file: those are the people you already had
    insert into public.mkt_sends (campaign_id, contact_id) select w.id, x from unnest(fresh) x join public.mkt_campaigns w on w.brand_id = p_source.brand_id and w.kind = 'welcome' and w.status in ('sending', 'paused') on conflict do nothing; end if;
  return jsonb_build_object('added', made, 'updated', known, 'agreed', cardinality(fresh), 'saidNo', (select count(*) from jsonb_array_elements(good) g(x) where (g.x ->> 'no')::boolean and (g.x ->> 'id')::bigint = any (changed)), 'forgotten', forgotten_, 'notAnAddressOrTwice', total - found_)
      || jsonb_build_object('newcomers', newcomers, 'notTaken', extra);
end; $$;

create or replace function public.mkt_import(p_ws uuid, p_source integer, p_from integer, p_rows jsonb) returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare s public.mkt_sources; got jsonb;
begin
  perform public.mkt_gate(p_ws);
  perform public.mkt_lock(p_ws);                                                 -- before looking: the same piece twice at once would find, both times, that it isn't in yet
  select x.* into s from public.mkt_sources x where x.id = p_source and x.workspace_id = p_ws and x.kind in ('file', 'hand') and x.off_at is null for update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
  if s.kind = 'file' and p_from is distinct from s.rows_done then return jsonb_build_object('goOnFrom', s.rows_done); end if;                     -- twice, or a piece missing: it says where it was
  got := public.mkt_put(s, p_rows) - '{newcomers,notTaken}'::text[];
  update public.mkt_sources x set last_at = now(), rows_done = x.rows_done + jsonb_array_length(p_rows), counts = (select jsonb_object_agg(k, coalesce((x.counts ->> k)::integer, 0) + (got ->> k)::integer) from jsonb_object_keys(got) k) where x.id = s.id;
  return got;
end; $$;
/* The name of a file that isn't all in yet, while nothing may go for this brand: one of its own; or one of people who mustn't be written to, whichever brand they told, and with p_brand null
   only one of those. Null: there's none. Asked when a campaign is scheduled, as its people are written down, when somebody carries on, and before each batch. */
create or replace function public.mkt_half_in(p_ws uuid, p_brand integer default null) returns text language sql stable security definer set search_path = public as $$
  select s.name from public.mkt_sources s where s.workspace_id = p_ws and s.kind = 'file' and s.off_at is null and s.rows_done < s.rows_total
     and (s.means in ('said_no', 'never') or (p_brand is not null and coalesce(s.brand_id, p_brand) = p_brand)) order by s.id limit 1;
$$;
/* "That was the wrong file": the yeses it gave go again. The people stay, and so does every no. It's for an admin; but somebody whose own file got stuck half way can take that back themselves. */
create or replace function public.mkt_undo_source(p_ws uuid, p_source integer) returns integer language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare n integer; brand integer;
begin
  perform public.mkt_gate(p_ws, case when exists (select 1 from public.mkt_sources s where s.id = p_source and s.workspace_id = p_ws and s.kind = 'file' and s.rows_done < s.rows_total and s.created_by = auth.uid()) then 'write' else 'admin' end);
  perform public.mkt_lock(p_ws);
  update public.mkt_sources s set off_at = now() where s.id = p_source and s.workspace_id = p_ws and s.off_at is null returning s.brand_id into brand;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That import isn’t here any more.'); end if;
  delete from public.mkt_consents k where k.source_id = p_source and k.brand_id = brand and k.status = 'subscribed';
  get diagnostics n = row_count;
  perform public.mkt_note(p_ws, 'took back an import', p_brand => brand, p_detail => jsonb_build_object('source', p_source, 'people', n));
  return n;
end; $$;
/* A NewSource: a file, or somebody typed in. Its rows come afterwards, through mkt_import. */
create or replace function public.mkt_new_source(p_ws uuid, p jsonb) returns integer language plpgsql security definer set search_path = public as $$
declare kind_ text := p ->> 'kind'; means_ text := coalesce(p ->> 'means', 'people'); title text; brand integer; list integer; rows_ integer; told_ text := btrim(coalesce(p ->> 'told', '')); made integer;
begin
  perform public.mkt_gate(p_ws);
  if kind_ is null or kind_ not in ('file', 'hand') or means_ not in ('people', 'said_no', 'never', 'seen') or coalesce(p ->> 'basis', 'consent') not in ('consent', 'soft_opt_in', 'company') then perform public.crm_fail('CRM_INVALID', 'That import can’t be read. Start it again.'); end if;
  title := public.mkt_name(p ->> 'name', case kind_ when 'file' then 'file' else 'list' end, 200);
  if p ->> 'brandId' is not null then
    select b.id into brand from public.mkt_brands b where b.id = (p ->> 'brandId')::integer and b.workspace_id = p_ws and b.archived_at is null;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  elsif means_ in ('people', 'said_no') then perform public.crm_fail('CRM_INVALID', 'Choose the brand they’re for.'); end if;
  if p ->> 'audienceId' is not null then
    select a.id into list from public.mkt_audiences a where a.id = (p ->> 'audienceId')::integer and a.workspace_id = p_ws and a.kind = 'list';
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if; end if;
  if p ->> 'dated' is not null and not (public.crm_is_day(p ->> 'dated') and p ->> 'dated' <= ((now() + interval '14 hours') at time zone 'UTC')::date::text) then perform public.crm_fail('CRM_INVALID', 'Choose a day that has been.'); end if;
  if length(told_) > 2000 then perform public.crm_fail('CRM_INVALID', 'Keep what they were told under 2,000 letters.'); end if;
  if kind_ = 'file' then
    if coalesce(p ->> 'rowsTotal', '') !~ '^[1-9][0-9]{0,6}$' then perform public.crm_fail('CRM_INVALID', 'There’s nobody in that file.'); end if;
    rows_ := (p ->> 'rowsTotal')::integer; end if;
  insert into public.mkt_sources (workspace_id, brand_id, audience_id, kind, means, name, basis, told, dated, rows_total, created_by)
  values (p_ws, brand, list, kind_, means_, title, case means_ when 'people' then p ->> 'basis' end, told_, (p ->> 'dated')::date, rows_, auth.uid()) returning id into made;
  return made;
end; $$;
/* Another system may add people, with a secret that's shown once: only its code is kept. */
create or replace function public.mkt_new_door(p_ws uuid, p_brand integer, p_name text, p_basis text, p_told text) returns jsonb language plpgsql security definer set search_path = public as $$
declare title text; secret text; told_ text := btrim(coalesce(p_told, '')); made integer;
begin
  perform public.mkt_gate(p_ws, 'admin');
  title := public.mkt_name(p_name, 'system', 200);
  if not exists (select 1 from public.mkt_brands b where b.id = p_brand and b.workspace_id = p_ws and b.archived_at is null) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  if p_basis is null or p_basis not in ('consent', 'soft_opt_in', 'company') then perform public.crm_fail('CRM_INVALID', 'Say why these people may be written to.'); end if;
  if length(told_) > 2000 then perform public.crm_fail('CRM_INVALID', 'Keep what they were told under 2,000 letters.'); end if;
  secret := 'kmk_' || left(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), 40);
  insert into public.mkt_sources (workspace_id, brand_id, kind, name, basis, told, secret_hash, created_by) values (p_ws, p_brand, 'door', title, p_basis, told_, encode(sha256(convert_to(secret, 'UTF8')), 'hex'), auth.uid()) returning id into made;
  perform public.mkt_note(p_ws, 'let a system in', p_brand => p_brand, p_detail => jsonb_build_object('source', made));
  return jsonb_build_object('id', made, 'secret', secret);
end; $$;
create or replace function public.mkt_door_off(p_ws uuid, p_source integer) returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.mkt_gate(p_ws, 'admin');
  update public.mkt_sources s set off_at = coalesce(s.off_at, now()) where s.id = p_source and s.workspace_id = p_ws and s.kind = 'door';
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That isn’t here any more.'); end if;
  perform public.mkt_note(p_ws, 'shut a system out', p_detail => jsonb_build_object('source', p_source));
end; $$;
/* For the function at that door. p_secret_hash: sha256 of the whole secret, in hex. A secret that isn't one: CRM_FORBIDDEN. At most 2,000 new people a day; past that, or while
   Campaigns is off, a no still goes in and so does what's said of people we have, but nobody new does.
   Gives back how many rows weren't an address (or came twice). Null: some weren't taken, so the other system should send the lot again tomorrow. Twice is fine. */
create or replace function public.mkt_svc_door(p_secret_hash text, p_rows jsonb, p_now timestamptz default now()) returns integer language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare s public.mkt_sources; got jsonb; day_ date := (p_now at time zone 'UTC')::date; on_ boolean;
begin
  select x.* into s from public.mkt_sources x where x.secret_hash = lower(p_secret_hash) and x.kind = 'door';
  if found then
    perform public.mkt_lock(s.workspace_id);
    select x.* into s from public.mkt_sources x where x.id = s.id and x.off_at is null for update; end if;
  if not found then perform public.crm_fail('CRM_FORBIDDEN', 'That key isn’t one of Kanbo’s, or it has been turned off.'); end if;
  if s.new_day is distinct from day_ then s.new_day := day_; s.new_count := 0; end if;
  select x.enabled and b.archived_at is null into on_ from public.mkt_settings x join public.mkt_brands b on b.id = s.brand_id where x.workspace_id = s.workspace_id;
  got := public.mkt_put(s, p_rows, case when on_ then greatest(0, 2000 - s.new_count) else 0 end);
  -- (every night brings the same people, so only what's new is added up)
  update public.mkt_sources x set last_at = p_now, new_day = s.new_day, new_count = s.new_count + (got ->> 'newcomers')::integer,
         counts = (select jsonb_object_agg(k, coalesce((x.counts ->> k)::integer, 0) + (got ->> k)::integer) from unnest('{added,agreed,saidNo}'::text[]) k) where x.id = s.id;
  return case when (got ->> 'notTaken')::integer = 0 then (got ->> 'notAnAddressOrTwice')::integer end;
end; $$;
/* They've said no, somebody here has heard: to one brand (or, for one company, to every one), or with p_brand null to every email, the CRM's too. What isn't an address is left out: gives back how many were written down,
   and the page finds the others by asking again. (An accent in one: a campaign can't go there, but the CRM's emails can.) */
create or replace function public.mkt_say_no(p_ws uuid, p_emails text[], p_brand integer) returns integer language plpgsql security definer set search_path = public as $$
declare good text[]; s public.mkt_sources;
begin
  perform public.mkt_gate(p_ws);
  if cardinality(coalesce(p_emails, '{}')) > 1000 then perform public.crm_fail('CRM_LIMIT', 'Add up to 1,000 addresses at a time.'); end if;
  if p_brand is not null and not exists (select 1 from public.mkt_brands b where b.id = p_brand and b.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  good := array(select distinct e from unnest(p_emails) x cross join lateral (select case when p_brand is null then public.crm_email(x) else public.mkt_email(x) end as e) y where e is not null order by e);
  if p_brand is null and cardinality(good) > 0 then perform public.crm_svc_add_opt_outs(p_ws => p_ws, p_emails => good, p_actor => auth.uid(), p_depth => 0); end if;      -- (first: it takes the CRM's lock)
  s.workspace_id := p_ws; s.kind := 'hand'; s.means := 'said_no'; s.brand_id := p_brand;
  perform public.mkt_put(s, (select coalesce(jsonb_agg(jsonb_build_object('email', x)), '[]') from unnest(good) x));
  return cardinality(good);
end; $$;

-- ---------- forgetting ----------
/* Somebody the CRM (or mkt_forget) forgets goes from here too, with every address they've had. That they'd said no to anything stays with their codes, and
   counts if the address ever comes back. No address is in the log, so its lines about them only lose who they're about. */
create or replace function public.mkt_trg_forgotten() returns trigger language plpgsql security definer set search_path = public as $$
declare key text; them bigint[]; emails text[]; no_ boolean;
begin
  if tg_op = 'UPDATE' and new.at is not distinct from old.at then return null; end if;                  -- (not somebody forgotten again: us, below)
  select k.secret into key from public.crm_forget_keys k where k.workspace_id = new.workspace_id;
  if not exists (select 1 from public.mkt_contacts c where c.workspace_id = new.workspace_id) then return null; end if;
  perform public.mkt_lock(new.workspace_id);
  them := public.mkt_same(array(select c.id from public.mkt_contacts c where c.workspace_id = new.workspace_id and encode(sha256(convert_to(key || c.email, 'UTF8')), 'hex') = new.code));
  if cardinality(them) = 0 then return null; end if;
  emails := array(select c.email from public.mkt_contacts c where c.id = any (them));
  no_ := exists (select 1 from public.mkt_consents k where k.contact_id = any (them) and k.status = 'unsubscribed') or exists (select 1 from public.mkt_contacts c where c.id = any (them) and c.state in ('complained', 'blocked'))
      or exists (select 1 from public.crm_unsubscribes u where u.workspace_id = new.workspace_id and u.email = any (emails) and coalesce(u.reason, 'link') not in ('bounce', 'bounced'));
  delete from public.mkt_contacts c where c.id = any (them);                     -- first: the rows below come back to this trigger, and find nobody
  update public.mkt_log l set contact_id = null where l.contact_id = any (them);
  insert into public.crm_forgotten as f (workspace_id, code, opt_out) select new.workspace_id, encode(sha256(convert_to(key || x, 'UTF8')), 'hex'), case when no_ then 'link' end from unnest(emails) x
  on conflict (workspace_id, code) do update set opt_out = coalesce(f.opt_out, excluded.opt_out) where f.opt_out is null and excluded.opt_out is not null;
  delete from public.crm_unsubscribes u where u.workspace_id = new.workspace_id and u.email = any (emails);
  return null;
end; $$;
/* The CRM's list of people not to email. Whoever goes on it has said no to every brand, at every address they've had. (The list itself stops the one address, and only until a yes they give on their page: for most people that's
   enough. And this looks before the row goes in, because for somebody who's on it already there's nothing after.)
   An admin takes somebody off it ("they replied that they'd like to hear from us after all"): that's the CRM's to allow. A newsletter is another thing, and only the person can say yes to that again, so what the list said is kept here. */
create or replace function public.mkt_trg_listed() returns trigger language plpgsql security definer set search_path = public as $$
declare u public.crm_unsubscribes; them bigint[];
begin
  if tg_op = 'DELETE' then u := old; else u := new; end if;
  if tg_op = 'DELETE' and not exists (select 1 from public.workspaces w where w.id = u.workspace_id) then return u; end if;
  if coalesce(u.reason, 'link') in ('bounce', 'bounced') then                    -- (off it: the address works after all. They wrote to us from it, or somebody here says so)
    if tg_op = 'DELETE' then update public.mkt_contacts c set state = 'ok', soft_bounces = 0, let_back = true where c.workspace_id = u.workspace_id and c.email = u.email and c.state in ('ok', 'bounced'); end if;
    return u; end if;
  them := public.mkt_same(array(select c.id from public.mkt_contacts c where c.workspace_id = u.workspace_id and c.email = u.email));
  -- (every brand, but for those they've said yes to themselves since. No mkt_lock() here: the CRM may have rows of its list by now, and whoever has the lock may be waiting for one)
  if tg_op = 'DELETE' or cardinality(them) > 1 or exists (select 1 from public.crm_unsubscribes o join public.mkt_consents k on k.contact_id = any (them) and k.status = 'subscribed' and k.how = 'page' and k.at > o.at
              where o.workspace_id = u.workspace_id and o.email = u.email) then
    perform public.mkt_no(u.workspace_id, them, array(select b.id from public.mkt_brands b where b.workspace_id = u.workspace_id
        and not exists (select 1 from public.mkt_consents k where k.contact_id = any (them) and k.brand_id = b.id and k.status = 'subscribed' and k.how = 'page' and k.at > u.at)
        and (coalesce((select o.one_company from public.mkt_settings o where o.workspace_id = u.workspace_id), true) or exists (select 1 from public.mkt_consents k where k.contact_id = any (them) and k.brand_id = b.id))),
      case u.reason when 'reply' then 'reply' when 'hand' then 'hand' else 'page' end, p_by => u."by", p_at => u.at); end if;
  return u;
end; $$;
/* Whether Campaigns is on here, marked on the settings the CRM's pages read as they open and are told about at once: a page asks about Campaigns only where it's marked, so nobody without it waits for one
   answer more. Always worked out, whoever writes the row. Only a mark: who may do what is mkt_can()'s to say. */
create or replace function public.mkt_trg_mark() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'mkt_settings' then update public.crm_settings s set updated_at = clock_timestamp() where s.workspace_id = new.workspace_id; return null; end if;
  new.campaigns := exists (select 1 from public.mkt_settings s where s.workspace_id = new.workspace_id and s.enabled);
  return new;
end; $$;
/* Somebody asks to be forgotten, and they're only here. A person in the CRM is forgotten there, where it takes their emails, meetings and notes as well (and this comes along). */
create or replace function public.mkt_forget(p_ws uuid, p_contact bigint) returns void language plpgsql security definer set search_path = public as $$
declare them bigint[]; named text;
begin
  perform public.mkt_gate(p_ws, 'admin');
  perform public.crm_lock(p_ws);
  perform public.mkt_lock(p_ws);
  if not exists (select 1 from public.mkt_contacts c where c.id = p_contact and c.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That person isn’t here any more.'); end if;
  them := public.mkt_same(array[p_contact]);
  select r.name into named from public.mkt_contacts c join public.crm_objects o on o.workspace_id = p_ws and o.slug = 'people' and o.kind = 'standard' join public.crm_attributes a on a.object_id = o.id and a.type = 'email'
         join public.crm_records r on r.object_id = o.id and r."values" @> jsonb_build_object(a.id::text, case when a.multi then jsonb_build_array(c.email) else to_jsonb(c.email) end) where c.id = any (them) limit 1;
  if found then perform public.crm_fail('CRM_RULE', 'They’re in the CRM too' || case when btrim(coalesce(named, '')) <> '' then ', as ' || public.crm_quote(named) else '' end || '. Forget them there, and they’re forgotten here as well.'); end if;
  insert into public.crm_forget_keys (workspace_id, secret) values (p_ws, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict do nothing;
  insert into public.crm_forgotten (workspace_id, code) select p_ws, public.crm_forget_code(p_ws, c.email) from public.mkt_contacts c where c.id = p_contact on conflict (workspace_id, code) do update set at = excluded.at;
  perform public.mkt_note(p_ws, 'forgot somebody');
end; $$;


-- ============================================================ 5. what the pages read and save: the shapes are types.ts's
/* Rows of ContactRow, in the order they're asked for. */
create or replace function public.mkt_people(p_ws uuid, p_contacts bigint[]) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'email', c.email, 'firstName', c.first_name, 'lastName', c.last_name, 'attrs', c.attrs,
           'state', case when c.moved_to is not null then 'moved' when c.state = 'ok' and u.reason in ('bounce', 'bounced') then 'bounced' else c.state end, 'brands', k.said,
           'stopped', u.email is not null and coalesce(u.reason, 'link') not in ('bounce', 'bounced') and (k.own > u.at) is not true, 'noTracking', c.no_tracking,
           'lastSentAt', c.last_sent_at, 'lastOpenAt', c.last_open_at, 'lastClickAt', c.last_click_at, 'createdAt', c.created_at) order by i.n), '[]')
    from unnest(p_contacts) with ordinality i(id, n) join public.mkt_contacts c on c.id = i.id and c.workspace_id = p_ws
    left join public.crm_unsubscribes u on u.workspace_id = p_ws and u.email = c.email
    cross join lateral (select coalesce(jsonb_object_agg(x.brand_id, x.status), '{}') as said, max(x.at) filter (where x.status = 'subscribed' and x.how = 'page') as own from public.mkt_consents x where x.contact_id = c.id) k;
$$;
/* A ContactsAsk as " from … where …" on mkt_contacts c. $1 is the workspace. */
create or replace function public.mkt_ask_sql(p_ws uuid, p_ask jsonb) returns text language plpgsql stable security definer set search_path = public as $$
declare w text := ''; word text; a public.mkt_audiences; brand integer := (p_ask ->> 'brandId')::integer; show text := coalesce(p_ask ->> 'show', 'all');
        off_ text := '(u.email is not null and coalesce(u.reason, ''link'') not in (''bounce'', ''bounced'') and not exists (select 1 from public.mkt_consents y where y.contact_id = c.id and y.status = ''subscribed'' and y.how = ''page'' and y.at > u.at))';
        said text := 'exists (select 1 from public.mkt_consents k join public.mkt_brands b on b.id = k.brand_id and b.archived_at is null where k.contact_id = c.id and %s)';
begin
  if brand is not null and not exists (select 1 from public.mkt_brands b where b.id = brand and b.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  if show not in ('all', 'can_get', 'said_no', 'never_said', 'cant_reach') then perform public.crm_fail('CRM_INVALID', 'That can’t be shown.'); end if;
  for word in select distinct x from regexp_split_to_table(public.mkt_fold(normalize(public.mkt_trim(left(p_ask ->> 'find', 200)))), '[[:space:]]+') x where x <> '' limit 8 loop      -- every word, anywhere in their address or name
    w := w || format(' and position(%L in c.email || '' '' || public.mkt_fold(c.first_name || '' '' || c.last_name)) > 0', word);
  end loop;
  if jsonb_typeof(p_ask -> 'audience') = 'number' then
    select x.* into a from public.mkt_audiences x where x.id = (p_ask ->> 'audience')::integer and x.workspace_id = p_ws;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That audience isn’t here any more.'); end if;
    w := w || ' and ' || case a.kind when 'rules' then public.mkt_where(p_ws, a.rules) else format('exists (select 1 from public.mkt_audience_members m where m.audience_id = %s and m.contact_id = c.id)', a.id) end;
  end if;
  if jsonb_typeof(p_ask -> 'rules') = 'object' then w := w || ' and ' || public.mkt_where(p_ws, p_ask -> 'rules'); end if;
  if w <> '' then w := ' and case when true' || w || ' then true else false end'; end if;                                        -- (why: see mkt_people_sql)
  w := w || case when show = 'all' then ''
                 when show = 'cant_reach' then ' and (c.moved_to is not null or c.state <> ''ok'' or coalesce(u.reason in (''bounce'', ''bounced''), false))'
                 when brand is not null then format(' and public.mkt_why(%s, k.status, k.how, k.at, u.reason, u.at) = %L', case show when 'can_get' then 'c.moved_to, c.state' else 'null, ''ok''' end, case show when 'can_get' then 'ok' when 'said_no' then 'unsubscribed' else 'never_agreed' end)
                 when show = 'can_get' then ' and ' || format(said, 'public.mkt_why(c.moved_to, c.state, k.status, k.how, k.at, u.reason, u.at) = ''ok''')
                 when show = 'said_no' then ' and (' || off_ || ' or ' || format(said, 'k.status = ''unsubscribed''') || ')'
                 else ' and not ' || off_ || ' and not ' || format(said, 'true') end;
  return ' from public.mkt_contacts c' || case when show <> 'all' then ' left join public.crm_unsubscribes u on u.workspace_id = $1 and u.email = c.email' else '' end
      || case when show in ('can_get', 'said_no', 'never_said') and brand is not null then format(' left join public.mkt_consents k on k.contact_id = c.id and k.brand_id = %s', brand) else '' end || ' where c.workspace_id = $1' || w;
end; $$;
/* A ContactsPage: newest first, 100 at most. By number, because a file's thousands were all made at one moment. */
create or replace function public.mkt_contacts_page(p_ws uuid, p_ask jsonb) returns jsonb language plpgsql stable security definer set search_path = public set jit = off as $$
declare q text; ids bigint[]; total integer; most integer := least(greatest(coalesce((p_ask ->> 'limit')::integer, 100), 1), 100); after_ bigint := (p_ask ->> 'after')::bigint;
begin
  perform public.mkt_gate(p_ws);
  q := public.mkt_ask_sql(p_ws, coalesce(p_ask, '{}'));
  if after_ is null then execute 'select count(*), (array_agg(c.id order by c.id desc))[1:$2]' || q into total, ids using p_ws, most;
  else execute 'select array(select c.id' || q || ' and c.id < $3 order by c.id desc limit $2)' into ids using p_ws, most, after_; end if;
  return jsonb_build_object('rows', public.mkt_people(p_ws, ids), 'total', total);
end; $$;
/* A download: everybody, or everybody who said no. 5,000 a call. (Everybody once, where they're written to now; a no is worth having at each address it was said at.) */
create or replace function public.mkt_export_contacts(p_ws uuid, p_what text, p_after bigint) returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '30s' set jit = off as $$
declare ids bigint[];
begin
  perform public.mkt_gate(p_ws, 'send');
  if p_what is null or p_what not in ('all', 'said_no') then perform public.crm_fail('CRM_INVALID', 'That can’t be downloaded.'); end if;
  execute 'select array(select c.id' || public.mkt_ask_sql(p_ws, jsonb_build_object('show', p_what)) || case p_what when 'all' then ' and c.moved_to is null' else '' end || ' and c.id < $2 order by c.id desc limit 5000)' into ids using p_ws, coalesce(p_after, 9223372036854775807);
  if p_after is null then perform public.mkt_note(p_ws, 'downloaded people', p_detail => jsonb_build_object('what', p_what)); end if;
  return public.mkt_people(p_ws, ids);
end; $$;
create or replace function public.mkt_contact(p_ws uuid, p_id bigint) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mkt_gate(p_ws);
  if not exists (select 1 from public.mkt_contacts c where c.id = p_id and c.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That person isn’t here any more.'); end if;
  return jsonb_build_object('contact', public.mkt_people(p_ws, array[p_id]) -> 0,
    'consents', (select coalesce(jsonb_agg(jsonb_build_object('brandId', k.brand_id, 'status', k.status, 'how', k.how, 'agreedAt', k.agreed_at, 'at', k.at,
        'source', case when s.id is not null then jsonb_build_object('id', s.id, 'name', s.name, 'basis', s.basis, 'told', s.told) end) order by k.brand_id), '[]') from public.mkt_consents k left join public.mkt_sources s on s.id = k.source_id where k.contact_id = p_id),
    'lists', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name) order by a.id), '[]') from public.mkt_audience_members m join public.mkt_audiences a on a.id = m.audience_id where m.contact_id = p_id),
    'campaigns', (select coalesce(jsonb_agg(x.j order by x.id desc), '[]') from (
        select k.id, jsonb_build_object('id', k.id, 'name', k.name, 'status', s.status, 'at', s.sent_at, 'openedAt', s.opened_at, 'clickedAt', s.clicked_at, 'unsubscribedAt', s.unsubscribed_at, 'bouncedAt', s.bounced_at) as j
          from public.mkt_campaigns k cross join lateral (select y.* from public.mkt_sends y where y.campaign_id = k.id and y.contact_id = p_id limit 1) s where k.workspace_id = p_ws order by k.id desc limit 50) x),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'what', x.what, 'by', x.by, 'brandId', x.brand_id) order by x.id desc), '[]') from (select l.* from public.mkt_log l where l.contact_id = p_id and l.workspace_id = p_ws order by l.id desc limit 50) x));
end; $$;
/* Names, columns, and "don't count what they open". An empty or null value takes it out. Never an address, nor what they've said. */
create or replace function public.mkt_save_contact(p_ws uuid, p_id bigint, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare c public.mkt_contacts; f record; v jsonb;
begin
  perform public.mkt_gate(p_ws);
  select x.* into c from public.mkt_contacts x where x.id = p_id and x.workspace_id = p_ws for no key update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That person isn’t here any more.'); end if;
  if jsonb_typeof(p -> 'attrs') = 'object' then
    for f in select k.key, k.label, k.type, p -> 'attrs' -> k.key as given from public.mkt_fields k where k.workspace_id = p_ws and p -> 'attrs' ? k.key loop
      v := public.mkt_value(f.type, f.given);
      if v is null and public.mkt_trim(coalesce(f.given #>> '{}', '')) <> '' then
        perform public.crm_fail('CRM_INVALID', public.crm_quote(f.label) || case f.type when 'number' then ' takes a number.' when 'date' then ' takes a day, like 2026-03-31.' when 'checkbox' then ' takes yes or no.' else ' takes words.' end); end if;
      c.attrs := case when v is null then c.attrs - f.key else c.attrs || jsonb_build_object(f.key, v) end;
    end loop;
  end if;
  update public.mkt_contacts x set attrs = c.attrs, no_tracking = case when jsonb_typeof(p -> 'noTracking') = 'boolean' then (p ->> 'noTracking')::boolean else x.no_tracking end,
         first_name = case when p ? 'firstName' then left(public.mkt_line(p ->> 'firstName'), 100) else x.first_name end,
         last_name = case when p ? 'lastName' then left(public.mkt_line(p ->> 'lastName'), 100) else x.last_name end where x.id = c.id;
end; $$;

-- ---------- setting it up ----------
/* The people who've said no to this brand are in: an admin's word that there are none, or the whole of a file of them, with somebody in it. Each brand's own: brands of one company may each have come from
   a platform with a list of its own, and one of those lists says nothing about the others. Nor does a list of people never to write to: that may be three rivals and somebody's mother. */
create or replace function public.mkt_noes_in(p_brand integer) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select b.none_said_no_at is not null or exists (select 1 from public.mkt_sources s where s.workspace_id = b.workspace_id and s.kind = 'file' and s.off_at is null and s.rows_done >= s.rows_total and s.rows_done > coalesce((s.counts ->> 'notAnAddressOrTwice')::integer, 0)
     and s.means = 'said_no' and s.brand_id = b.id) from public.mkt_brands b where b.id = p_brand), false);
$$;
/* CampaignSetup: everything a page needs, in one go. */
create or replace function public.mkt_setup(p_ws uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public.mkt_settings; w public.mkt_worker;
begin
  -- (off, or not open to them: to somebody who can't use it that's the same)
  if public.mkt_can(p_ws) is null then perform public.crm_fail('CRM_FORBIDDEN', 'Campaigns isn’t switched on here.'); end if;
  select x.* into s from public.mkt_settings x where x.workspace_id = p_ws;
  select x.* into w from public.mkt_worker x where x.id = 1;
  return jsonb_build_object('can', public.mkt_can(p_ws), 'oneCompany', s.one_company,
    'writers', to_jsonb(array(select x from unnest(s.writers) x where public.crm_role_of(x, p_ws) is not null)), 'senders', to_jsonb(array(select x from unnest(s.senders) x where public.crm_role_of(x, p_ws) is not null)),
    'brands', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'logoUrl', b.logo_url,
        'theme', '{"accent": "#1f2937", "ink": "#1f2328", "back": "#f4f4f5", "paper": "#ffffff", "font": "system", "headingFont": "system", "corner": 6}'::jsonb || b.theme,
        'company', b.company, 'companyNo', b.company_no, 'registeredOffice', b.registered_office, 'postalAddress', b.postal_address, 'privacyUrl', b.privacy_url, 'domainId', b.domain_id, 'fromName', b.from_name, 'fromEmail', b.from_email, 'replyTo', b.reply_to,
        'addUtm', b.add_utm, 'openTracking', b.open_tracking, 'noneSaidNoAt', b.none_said_no_at, 'noesIn', public.mkt_noes_in(b.id), 'archivedAt', b.archived_at, 'createdAt', b.created_at) order by b.id), '[]') from public.mkt_brands b where b.workspace_id = p_ws),
    'domains', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'domain', d.domain, 'state', d.state, 'records', d.records, 'checkedAt', d.checked_at, 'createdAt', d.created_at) order by d.id), '[]') from public.mkt_domains d where d.workspace_id = p_ws),
    'fields', (select coalesce(jsonb_agg(jsonb_build_object('key', f.key, 'label', f.label, 'type', f.type) order by f.created_at, f.key), '[]') from public.mkt_fields f where f.workspace_id = p_ws),
    'audiences', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'rules', a.rules, 'people', case a.kind when 'list' then (select count(*) from public.mkt_audience_members m where m.audience_id = a.id) end,
        'createdAt', a.created_at, 'updatedAt', a.updated_at) order by a.id), '[]') from public.mkt_audiences a where a.workspace_id = p_ws),
    'sources', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'means', x.means, 'brandId', x.brand_id, 'audienceId', x.audience_id, 'name', x.name, 'basis', x.basis, 'told', x.told, 'dated', x.dated, 'rowsTotal', x.rows_total, 'rowsDone', x.rows_done,
        'counts', x.counts, 'offAt', x.off_at, 'lastAt', x.last_at, 'createdBy', x.created_by, 'createdAt', x.created_at) order by x.id desc), '[]')
        from (select y.* from public.mkt_sources y where y.workspace_id = p_ws order by coalesce(y.off_at is null and (y.kind = 'door' or y.rows_done < y.rows_total), false) desc, y.id desc limit 100) x),      -- (a door that's open or a file that's half in is never pushed off the end)
    'month', jsonb_build_object('sent', public.mkt_sent(p_ws), 'allowance', s.monthly_allowance, 'stopsAt', s.hard_cap, 'waiting', public.mkt_waiting(p_ws)),
    'contacts', (select count(*) from public.mkt_contacts c where c.workspace_id = p_ws),
    'tickedAt', w.ticked_at, 'waitUntil', case when w.wait_until > now() then w.wait_until end, 'waitWhy', case when w.wait_until > now() then w.wait_why end);
end; $$;
/* Null leaves that part as it is, so that two admins at one moment don't undo each other. */
create or replace function public.mkt_save_people(p_ws uuid, p_writers uuid[], p_senders uuid[], p_one_company boolean) returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.mkt_gate(p_ws, 'admin');
  update public.mkt_settings s set one_company = coalesce(p_one_company, s.one_company), updated_at = now(),
         writers = case when p_writers is null then s.writers else array(select distinct x from unnest(p_writers) x where public.crm_role_of(x, p_ws) is not null) end,
         senders = case when p_senders is null then s.senders else array(select distinct x from unnest(p_senders) x where public.crm_role_of(x, p_ws) is not null) end where s.workspace_id = p_ws;
  perform public.mkt_note(p_ws, 'changed who may use it', p_detail => jsonb_strip_nulls(jsonb_build_object('writers', to_jsonb(p_writers), 'senders', to_jsonb(p_senders), 'oneCompany', p_one_company)));
end; $$;
/* A campaign that's been scheduled, or is part way: what it was made from can't be pulled from under it. */
create or replace function public.mkt_busy(p_brand integer) returns text language sql stable security definer set search_path = public as $$
  select x.name from public.mkt_campaigns x where x.brand_id = p_brand and x.kind = 'once' and x.status in ('scheduled', 'sending', 'paused') order by x.id limit 1;
$$;
/* A BrandPatch as it is: only what's in it changes. */
create or replace function public.mkt_save_brand(p_ws uuid, p_id integer, p jsonb) returns integer language plpgsql security definer set search_path = public as $$
declare b public.mkt_brands; o public.mkt_brands; host text; t text; look jsonb; k text; busy text;
begin
  perform public.mkt_gate(p_ws, 'admin');
  if p_id is not null then
    select x.* into b from public.mkt_brands x where x.id = p_id and x.workspace_id = p_ws for update;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
    o := b;
  elsif (select count(*) from public.mkt_brands x where x.workspace_id = p_ws) >= 100 then perform public.crm_fail('CRM_LIMIT', 'That’s 100 brands, which is the most.');
  else b.from_name := ''; b.theme := '{}'; b.company := ''; b.company_no := ''; b.registered_office := ''; b.postal_address := ''; b.add_utm := true; b.open_tracking := true; end if;
  if p ? 'name' or p_id is null then b.name := public.mkt_name(p ->> 'name', 'brand', 100); end if;
  if p ? 'domainId' then b.domain_id := (p ->> 'domainId')::integer; end if;
  if p ? 'fromName' then b.from_name := public.mkt_line(p ->> 'fromName'); end if;
  if octet_length(b.from_name) > 45 then perform public.crm_fail('CRM_INVALID', 'Keep the name it’s from under 45 letters: phones cut the rest off.'); end if;
  if b.domain_id is not null then
    select d.domain into host from public.mkt_domains d where d.id = b.domain_id and d.workspace_id = p_ws;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That domain isn’t here any more.'); end if; end if;
  if p ? 'fromEmail' then
    t := nullif(btrim(coalesce(p ->> 'fromEmail', '')), ''); b.from_email := public.mkt_email(t);
    if t is not null and b.from_email is null then perform public.crm_fail('CRM_INVALID', case when host is null then 'Choose the domain it’s sent from first.' else 'The address it’s from has to end in @' || host || '.' end); end if; end if;
  if b.from_email is not null and split_part(b.from_email, '@', 2) is distinct from host then perform public.crm_fail('CRM_INVALID', case when host is null then 'Choose the domain it’s sent from first.' else 'The address it’s from has to end in @' || host || '.' end); end if;
  if p ? 'replyTo' then
    t := nullif(btrim(coalesce(p ->> 'replyTo', '')), ''); b.reply_to := public.mkt_email(t);
    if t is not null and b.reply_to is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(t) || ' isn’t an email address.'); end if; end if;
  if p ? 'logoUrl' then
    b.logo_url := nullif(btrim(coalesce(p ->> 'logoUrl', '')), '');
    if b.logo_url !~* '^https?://[^[:space:]"''<>\\]+$' or length(b.logo_url) > 2000 then perform public.crm_fail('CRM_INVALID', 'That logo can’t be used. Upload it again.'); end if; end if;
  if p ? 'privacyUrl' then
    t := nullif(btrim(coalesce(p ->> 'privacyUrl', '')), ''); b.privacy_url := public.crm_url(t);
    if t is not null and b.privacy_url is null then perform public.crm_fail('CRM_INVALID', public.crm_quote(t) || ' isn’t a web address.'); end if; end if;
  if jsonb_typeof(p -> 'theme') = 'object' then
    look := b.theme;
    foreach k in array '{accent,ink,back,paper,font,headingFont,corner}'::text[] loop
      continue when not (p -> 'theme' ? k);
      t := p -> 'theme' ->> k;
      if (case when k in ('accent', 'ink', 'back', 'paper') then t ~* '^#[0-9a-f]{6}$' when k = 'corner' then jsonb_typeof(p -> 'theme' -> k) = 'number' and t ~ '^[0-9]{1,3}$' else t in ('system', 'arial', 'helvetica', 'verdana', 'trebuchet', 'georgia', 'times') end) is not true then
        perform public.crm_fail('CRM_INVALID', 'One of those colours or fonts can’t be used. Choose it again.'); end if;
      look := look || jsonb_build_object(k, p -> 'theme' -> k);
    end loop;
    b.theme := look; end if;
  if p ? 'company' then b.company := left(btrim(coalesce(p ->> 'company', '')), 200); end if;
  if p ? 'companyNo' then b.company_no := left(btrim(coalesce(p ->> 'companyNo', '')), 50); end if;
  if p ? 'registeredOffice' then b.registered_office := left(btrim(coalesce(p ->> 'registeredOffice', '')), 500); end if;
  if p ? 'postalAddress' then b.postal_address := left(btrim(coalesce(p ->> 'postalAddress', '')), 500); end if;
  if jsonb_typeof(p -> 'addUtm') = 'boolean' then b.add_utm := (p ->> 'addUtm')::boolean; end if;
  if jsonb_typeof(p -> 'openTracking') = 'boolean' then b.open_tracking := (p ->> 'openTracking')::boolean; end if;
  if jsonb_typeof(p -> 'noneSaidNo') = 'boolean' and (p ->> 'noneSaidNo')::boolean <> (b.none_said_no_at is not null) then
    b.none_said_no_at := case when (p ->> 'noneSaidNo')::boolean then now() end; b.none_said_no_by := case when (p ->> 'noneSaidNo')::boolean then auth.uid() end; end if;
  if jsonb_typeof(p -> 'archived') = 'boolean' and (p ->> 'archived')::boolean <> (b.archived_at is not null) then b.archived_at := case when (p ->> 'archived')::boolean then now() end; end if;
  if p_id is not null and ((b.archived_at is not null and o.archived_at is null) or b.domain_id is distinct from o.domain_id) then busy := public.mkt_busy(p_id); end if;
  if busy is not null then perform public.crm_fail('CRM_INVALID', public.crm_quote(busy) || ' is still to go out from it. Wait until it has, or stop it first.'); end if;
  if p_id is null then
    insert into public.mkt_brands (workspace_id, name, created_by) values (p_ws, b.name, auth.uid()) returning id into b.id; end if;
  update public.mkt_brands x set name = b.name, domain_id = b.domain_id, from_name = b.from_name, from_email = b.from_email, reply_to = b.reply_to, logo_url = b.logo_url, theme = b.theme, company = b.company, company_no = b.company_no, registered_office = b.registered_office,
         postal_address = b.postal_address, privacy_url = b.privacy_url, add_utm = b.add_utm, open_tracking = b.open_tracking, none_said_no_at = b.none_said_no_at, none_said_no_by = b.none_said_no_by, archived_at = b.archived_at where x.id = b.id;
  if o.none_said_no_at is not null and not public.mkt_noes_in(b.id) then busy := public.mkt_busy(b.id); end if;                                    -- (nothing goes until they're in: that's what the page says)
  if busy is not null then perform public.crm_fail('CRM_INVALID', public.crm_quote(busy) || ' is still to go out, and whoever has unsubscribed would get it. Stop it first, or take it back to a draft.'); end if;
  if (b.none_said_no_at is null) <> (o.none_said_no_at is null) then perform public.mkt_note(p_ws, case when b.none_said_no_at is null then 'took back that nobody has said no' else 'said nobody has said no' end, p_brand => b.id); end if;
  return b.id;
end; $$;
/* A column of their own. Its key is what's in their emails and rules, so it never changes, and neither does its kind. */
create or replace function public.mkt_save_field(p_ws uuid, p_key text, p_label text, p_type text) returns text language plpgsql security definer set search_path = public as $$
declare title text; base text; key_ text := nullif(btrim(coalesce(p_key, '')), ''); i integer := 2;
begin
  perform public.mkt_gate(p_ws);
  title := public.mkt_name(p_label, 'column', 80);
  perform public.mkt_lock(p_ws);
  update public.mkt_fields f set label = title where f.workspace_id = p_ws and f.key = key_;
  if found then return key_; end if;
  if p_type is null or p_type not in ('text', 'number', 'date', 'checkbox') then perform public.crm_fail('CRM_INVALID', 'Choose what kind of column it is.'); end if;
  if (select count(*) from public.mkt_fields f where f.workspace_id = p_ws) >= 100 then perform public.crm_fail('CRM_LIMIT', 'That’s 100 columns, which is the most. Delete one you don’t need first.'); end if;
  if key_ is null then
    base := left(regexp_replace(regexp_replace(public.mkt_fold(title), '[^a-z0-9]+', '_', 'g'), '^[^a-z]+|_+$', '', 'g'), 36); if base = '' then base := 'field'; end if; key_ := base;
    while key_ in ('email', 'first_name', 'last_name') or exists (select 1 from public.mkt_fields f where f.workspace_id = p_ws and f.key = key_) loop key_ := base || '_' || i; i := i + 1; end loop;
  elsif key_ !~ '^[a-z][a-z0-9_]{0,40}$' or key_ in ('email', 'first_name', 'last_name') then perform public.crm_fail('CRM_INVALID', 'That column’s name can’t be used.'); end if;
  insert into public.mkt_fields (workspace_id, key, label, type) values (p_ws, key_, title, p_type);
  return key_;
end; $$;
/* Which rules in this audience ({include, exclude}) are about that field? */
create or replace function public.mkt_uses(p_audience jsonb, p_key text) returns boolean language sql immutable set search_path = public as $$
  select exists (select 1 from jsonb_path_query(p_audience, '$.*[*].rules.items[*].field') f(x) where f.x = to_jsonb(p_key));
$$;
create or replace function public.mkt_delete_field(p_ws uuid, p_key text) returns void language plpgsql security definer set search_path = public set statement_timeout = '60s' as $$
declare title text; used text; tag text := '\{\{[[:space:]]*' || p_key || '[[:space:]]*(\||\}\})';
begin
  perform public.mkt_gate(p_ws);
  perform public.mkt_lock(p_ws);
  select f.label into title from public.mkt_fields f where f.workspace_id = p_ws and f.key = p_key;
  if not found then return; end if;
  select 'the audience ' || public.crm_quote(a.name) into used from public.mkt_audiences a where a.workspace_id = p_ws and jsonb_path_exists(a.rules, '$.items[*] ? (@.field == $k)', jsonb_build_object('k', p_key)) order by a.id limit 1;
  if used is null then
    select case k.kind when 'template' then 'the template ' else 'the campaign ' end || public.crm_quote(k.name) into used from public.mkt_campaigns k
     where k.workspace_id = p_ws and k.status in ('draft', 'scheduled', 'sending', 'paused') and (public.mkt_uses(k.audience, p_key) or public.mkt_uses(k.frozen -> 'audience', p_key) or k.frozen ->> 'slots' ~ tag
       or k.subject ~ tag or k.preview ~ tag or k.html ~ tag or k.design::text ~ tag) order by k.id limit 1; end if;
  if used is not null then perform public.crm_fail('CRM_INVALID', public.crm_quote(title) || ' is used by ' || used || '. Change that first.'); end if;
  delete from public.mkt_fields f where f.workspace_id = p_ws and f.key = p_key;
  update public.mkt_contacts c set attrs = c.attrs - p_key where c.workspace_id = p_ws and c.attrs ? p_key;
  perform public.mkt_note(p_ws, 'deleted a column', p_detail => jsonb_build_object('key', p_key, 'label', title));
end; $$;


-- ---------- audiences ----------
/* A list or rules, and which of the two never changes. Rules are kept as they're read, nothing else that came with them. */
create or replace function public.mkt_save_audience(p_ws uuid, p_id integer, p_name text, p_kind text, p_rules jsonb) returns integer language plpgsql security definer set search_path = public as $$
declare a public.mkt_audiences; title text; kind_ text; kept jsonb;
begin
  perform public.mkt_gate(p_ws);
  if p_id is not null then
    select x.* into a from public.mkt_audiences x where x.id = p_id and x.workspace_id = p_ws for no key update;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That audience isn’t here any more.'); end if;
  elsif (select count(*) from public.mkt_audiences x where x.workspace_id = p_ws) >= 500 then perform public.crm_fail('CRM_LIMIT', 'That’s 500 audiences, which is the most. Delete one you don’t need first.'); end if;
  title := public.mkt_name(p_name, 'audience', 200);
  kind_ := coalesce(a.kind, p_kind);
  if kind_ is null or kind_ not in ('list', 'rules') then perform public.crm_fail('CRM_INVALID', 'Choose a list, or rules.'); end if;
  if kind_ = 'rules' then
    if (case when jsonb_typeof(p_rules -> 'items') = 'array' then jsonb_array_length(p_rules -> 'items') else 0 end) = 0 then perform public.crm_fail('CRM_INVALID', 'Add at least one rule.'); end if;
    perform public.mkt_where(p_ws, p_rules);
    select jsonb_build_object('join', p_rules -> 'join', 'items', jsonb_agg(jsonb_strip_nulls(jsonb_build_object('field', i.x -> 'field', 'op', i.x -> 'op', 'value', i.x -> 'value')) order by i.n)) into kept from jsonb_array_elements(p_rules -> 'items') with ordinality i(x, n);
  end if;
  if p_id is null then insert into public.mkt_audiences (workspace_id, name, kind, rules, created_by) values (p_ws, title, kind_, kept, auth.uid()) returning id into a.id;
  else update public.mkt_audiences x set name = title, rules = kept, updated_at = now() where x.id = a.id; end if;
  return a.id;
end; $$;
create or replace function public.mkt_delete_audience(p_ws uuid, p_id integer) returns void language plpgsql security definer set search_path = public as $$
declare a public.mkt_audiences; used text;
begin
  perform public.mkt_gate(p_ws);
  select x.* into a from public.mkt_audiences x where x.id = p_id and x.workspace_id = p_ws for update;
  if not found then return; end if;
  select k.name into used from public.mkt_campaigns k where k.workspace_id = p_ws and k.status in ('draft', 'scheduled', 'sending', 'paused')
     and (jsonb_path_exists(k.audience, '$.*[*] ? (@.audience == $a)', jsonb_build_object('a', p_id)) or jsonb_path_exists(k.frozen, '$.audience.*[*] ? (@.audience == $a)', jsonb_build_object('a', p_id))) order by k.id limit 1;
  if found then perform public.crm_fail('CRM_INVALID', public.crm_quote(a.name) || ' is used by the campaign ' || public.crm_quote(used) || '. Change that first.'); end if;
  delete from public.mkt_audiences x where x.id = a.id;
  perform public.mkt_note(p_ws, 'deleted an audience', p_detail => jsonb_build_object('name', a.name, 'kind', a.kind));
end; $$;
/* The address somebody has now: the end of the line their old ones point along. */
create or replace function public.mkt_current(p_contact bigint) returns bigint language sql stable security definer set search_path = public as $$
  with recursive s(id, moved_to, n) as (select c.id, c.moved_to, 1 from public.mkt_contacts c where c.id = p_contact
    union all select c.id, c.moved_to, s.n + 1 from s join public.mkt_contacts c on c.id = s.moved_to where s.n < 50) select s.id from s order by s.n desc limit 1;
$$;
/* A list's people, by contact or by address. {added, removed, unknown: the addresses nobody here has}. */
create or replace function public.mkt_audience_change(p_ws uuid, p_id integer, p_add bigint[], p_add_emails text[], p_remove bigint[]) returns jsonb language plpgsql security definer set search_path = public as $$
declare put integer; took integer;
begin
  perform public.mkt_gate(p_ws);
  if coalesce(cardinality(p_add), 0) + coalesce(cardinality(p_add_emails), 0) + coalesce(cardinality(p_remove), 0) > 10000 then perform public.crm_fail('CRM_LIMIT', 'Change up to 10,000 people at a time.'); end if;
  perform 1 from public.mkt_audiences a where a.id = p_id and a.workspace_id = p_ws and a.kind = 'list' for no key update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That list isn’t here any more.'); end if;
  insert into public.mkt_audience_members (audience_id, contact_id)
  select distinct p_id, case when c.moved_to is null then c.id else public.mkt_current(c.id) end from public.mkt_contacts c
   where c.workspace_id = p_ws and (c.id = any (p_add) or c.email in (select public.mkt_email(x) from unnest(p_add_emails) x)) order by 2 on conflict do nothing;
  get diagnostics put = row_count;
  delete from public.mkt_audience_members m where m.audience_id = p_id and m.contact_id = any (p_remove);
  get diagnostics took = row_count;
  if put + took > 0 then update public.mkt_audiences a set updated_at = now() where a.id = p_id; end if;
  return jsonb_build_object('added', put, 'removed', took, 'unknown', (select coalesce(jsonb_agg(x order by n), '[]') from unnest(p_add_emails) with ordinality u(x, n)
    where btrim(coalesce(x, '')) <> '' and not exists (select 1 from public.mkt_contacts c where c.workspace_id = p_ws and c.email = public.mkt_email(x))));
end; $$;

-- ---------- how it's going ----------
/* Everything there is to count about a campaign, in one look at its people: {totals: Totals, hours, links, skipped: who wasn't sent it after all, by why}. */
create or replace function public.mkt_numbers(p_campaign integer) returns jsonb language sql stable security definer set search_path = public as $$
  with k as (select x.started_at as from_ from public.mkt_campaigns x where x.id = p_campaign),
       s as materialized (select x.status, x.opens, x.clicks, x.opened_at, x.clicked_at, x.unsubscribed_at, x.complained_at, x.bounce, x.error from public.mkt_sends x where x.campaign_id = p_campaign),
       o as (select floor(extract(epoch from s.opened_at - k.from_) / 3600)::integer as h, count(*) as n from s, k where s.opened_at is not null group by 1),
       c as (select floor(extract(epoch from s.clicked_at - k.from_) / 3600)::integer as h, count(*) as n from s, k where s.clicked_at is not null group by 1),
       t as (select count(*) as people, count(*) filter (where status = 'queued') as queued, count(*) filter (where status = 'sending') as sending, count(*) filter (where status = 'sent') as sent, count(*) filter (where status = 'skipped') as skipped,
                    count(*) filter (where status = 'failed') as failed, count(*) filter (where status = 'unsure') as unsure, count(opened_at) as opened, count(clicked_at) as clicked, count(unsubscribed_at) as unsubscribed, count(complained_at) as complained,
                    count(*) filter (where bounce = 'dead') as dead, count(*) filter (where bounce = 'refused') as refused, count(*) filter (where bounce = 'soft') as soft, count(*) filter (where bounce = 'held') as held,
                    coalesce(sum(opens), 0) as opens, coalesce(sum(clicks), 0) as clicks from s)
  select jsonb_build_object('totals', (select to_jsonb(t) from t),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('at', k.from_ + make_interval(hours => g.h), 'opened', coalesce(o.n, 0), 'clicked', coalesce(c.n, 0)) order by g.h), '[]') from k
        cross join lateral generate_series(0, least(47, greatest(0, ceil(extract(epoch from now() - k.from_) / 3600)::integer - 1, (select max(o.h) from o), (select max(c.h) from c)))) g(h) left join o on o.h = g.h left join c on c.h = g.h),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('n', l.n, 'url', l.url, 'people', coalesce(m.people, 0), 'clicks', coalesce(m.clicks, 0)) order by l.n), '[]') from public.mkt_links l
        left join (select x.n, count(*) as people, sum(x.times) as clicks from public.mkt_clicks x where x.campaign_id = p_campaign and not x.machine group by x.n) m on m.n = l.n where l.campaign_id = p_campaign),
    'skipped', (select coalesce(jsonb_object_agg(z.why, z.n), '{}') from (select coalesce(s.error, 'gone') as why, count(*) as n from s where s.status = 'skipped' group by 1) z));
$$;
/* Counted when somebody looks, and kept: opens and clicks come in by the thousand, and one row that each of them had to change would hold them all up.
   How old it may be goes by how much work it is and how much still happens. p_budget: how many people to look at in one go, for a page of fifty campaigns.
   (Whoever finds the row in use leaves it: that's the sending, or somebody counting the same.) */
create or replace function public.mkt_fresh(p_campaigns integer[], p_budget integer default 100000) returns void language plpgsql security definer set search_path = public as $$
declare k record; got jsonb; done integer := 0;
begin
  for k in select x.id, coalesce((x.totals ->> 'people')::integer, x.expected, 0) as people from public.mkt_campaigns x
            where x.id = any (p_campaigns) and x.started_at is not null and x.cleaned_at is null and (x.totals is null or x.totals_at is null
              or x.totals_at < now() - case when x.finished_at < now() - interval '14 days' then now() - (x.finished_at + interval '14 days') when x.finished_at < now() - interval '2 days' then interval '10 minutes'
                   when (x.totals ->> 'people')::integer <= 5000 then interval '0' when x.finished_at < now() - interval '15 minutes' then interval '30 seconds' else interval '4 seconds' end) order by x.id desc loop
    exit when done > 0 and done + k.people > p_budget;
    done := done + k.people;
    got := public.mkt_numbers(k.id);
    update public.mkt_campaigns x set totals = got -> 'totals', report = got - 'totals', totals_at = clock_timestamp() where x.id in (select y.id from public.mkt_campaigns y where y.id = k.id for no key update skip locked);
  end loop;
end; $$;
/* A CampaignRow, and the rest of a Campaign. */
create or replace function public.mkt_row(x public.mkt_campaigns) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name, 'brandId', x.brand_id, 'subject', x.subject, 'status', x.status, 'sendAt', x.send_at, 'startedAt', x.started_at, 'finishedAt', x.finished_at, 'pausedWhy', x.paused_why,
    'expected', x.expected, 'totals', x.totals, 'createdBy', x.created_by, 'createdAt', x.created_at, 'updatedAt', x.updated_at, 'audience', x.audience);
$$;
create or replace function public.mkt_whole(x public.mkt_campaigns) returns jsonb language sql stable set search_path = public as $$
  select public.mkt_row(x) || jsonb_build_object('preview', x.preview, 'design', x.design, 'html', x.html, 'most', x.most, 'stopAt', x.stop_at, 'waitUntil', case when x.wait_until > now() then x.wait_until end,
    'letGo', x.let_go, 'counts', x.counts, 'scheduledBy', x.scheduled_by);
$$;
create or replace function public.mkt_campaigns_page(p_ws uuid, p_before integer, p_kind text) returns jsonb language plpgsql security definer set search_path = public as $$
declare ids integer[];
begin
  perform public.mkt_gate(p_ws);
  ids := array(select x.id from public.mkt_campaigns x where x.workspace_id = p_ws and x.kind = coalesce(p_kind, 'once') and (p_before is null or x.id < p_before) order by x.id desc limit 50);
  perform public.mkt_fresh(ids);
  return (select coalesce(jsonb_agg(public.mkt_row(x) order by x.id desc), '[]') from public.mkt_campaigns x where x.id = any (ids));
end; $$;
create or replace function public.mkt_campaign(p_ws uuid, p_id integer) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns;
begin
  perform public.mkt_gate(p_ws);
  perform public.mkt_fresh(array(select x.id from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws));
  select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  return public.mkt_whole(c);
end; $$;

-- ---------- writing one ----------
/* A draft or a template, with only what p has in it changed. p_based_on: its updatedAt when they read it (null: whatever it is now). */
create or replace function public.mkt_save_campaign(p_ws uuid, p_id integer, p jsonb, p_based_on timestamptz) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns; t text;
begin
  perform public.mkt_gate(p_ws);
  if p_id is not null then
    select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws for update;
    if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
    if c.status <> 'draft' then perform public.crm_fail('CRM_INVALID', 'It’s already on its way, so it can’t be changed.'); end if;
    if p_based_on is not null and p_based_on <> c.updated_at then perform public.crm_fail('CRM_CONFLICT', 'Somebody else has changed this since you opened it.'); end if;
  else
    c.kind := coalesce(p ->> 'kind', 'once'); c.subject := ''; c.preview := ''; c.audience := '{"include": [], "exclude": []}';
    if c.kind not in ('once', 'template') then perform public.crm_fail('CRM_INVALID', 'That kind of campaign can’t be made here.'); end if; end if;
  if p ? 'name' or p_id is null then c.name := public.mkt_name(p ->> 'name', 'campaign', 200); end if;
  if p ? 'brandId' then
    c.brand_id := (p ->> 'brandId')::integer;
    if c.brand_id is not null and not exists (select 1 from public.mkt_brands b where b.id = c.brand_id and b.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if; end if;
  foreach t in array '{subject,preview}'::text[] loop
    if length(p ->> t) > 300 then perform public.crm_fail('CRM_INVALID', 'Keep the ' || t || ' under 300 letters.'); end if;
  end loop;
  if p ? 'subject' then c.subject := coalesce(p ->> 'subject', ''); end if;
  if p ? 'preview' then c.preview := coalesce(p ->> 'preview', ''); end if;
  if p ? 'design' then c.design := case jsonb_typeof(p -> 'design') when 'object' then p -> 'design' end; if c.design is not null and not p ? 'html' then c.html := null; end if; end if;       -- one or the other
  if p ? 'html' then c.html := p ->> 'html'; if c.html is not null then c.design := null; end if; end if;
  if length(c.html) > 1000000 or pg_column_size(c.design) > 1000000 then perform public.crm_fail('CRM_INVALID', 'That email is too big to keep. Take something out of it.'); end if;
  if p ? 'audience' then
    c.audience := jsonb_build_object('include', coalesce(nullif(p -> 'audience' -> 'include', 'null'), '[]'), 'exclude', coalesce(nullif(p -> 'audience' -> 'exclude', 'null'), '[]'));
    perform public.mkt_people_sql(p_ws, c.audience);                             -- (a rule that isn't finished is said now, and not on the day)
    if pg_column_size(c.audience) > 65536 then perform public.crm_fail('CRM_INVALID', 'That’s too many people picked one way and another. Make an audience of them first.'); end if; end if;
  if p ? 'most' then
    if p ->> 'most' is not null and not (jsonb_typeof(p -> 'most') = 'number' and p ->> 'most' ~ '^[1-9][0-9]{0,8}$') then perform public.crm_fail('CRM_INVALID', '“At most” has to be a whole number of people.'); end if;
    c.most := (p ->> 'most')::integer; end if;
  if p_id is null then insert into public.mkt_campaigns (workspace_id, kind, name, created_by) values (p_ws, c.kind, c.name, auth.uid()) returning id, updated_at into c.id, c.updated_at; end if;
  update public.mkt_campaigns x set name = c.name, brand_id = c.brand_id, subject = c.subject, preview = c.preview, design = c.design, html = c.html, audience = c.audience, most = c.most,
         updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond') where x.id = c.id returning x.updated_at into c.updated_at;      -- (never the same moment twice: it's how the next save knows)
  return jsonb_build_object('id', c.id, 'updatedAt', c.updated_at);
end; $$;
/* "once": a new draft with the same words, brand and audience. "template": kept to start others from, for nobody yet. */
create or replace function public.mkt_copy_campaign(p_ws uuid, p_id integer, p_kind text) returns integer language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns; made integer;
begin
  perform public.mkt_gate(p_ws);
  if p_kind is null or p_kind not in ('once', 'template') then perform public.crm_fail('CRM_INVALID', 'That kind of campaign can’t be made here.'); end if;
  select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  insert into public.mkt_campaigns (workspace_id, kind, name, brand_id, subject, preview, design, html, audience, most, created_by)
  values (p_ws, p_kind, left(case p_kind when 'template' then c.name else c.name || ' (copy)' end, 200), (select b.id from public.mkt_brands b where b.id = c.brand_id and b.archived_at is null), c.subject, c.preview, c.design, c.html,
          case p_kind when 'template' then '{"include": [], "exclude": []}' else c.audience end, case p_kind when 'once' then c.most end, auth.uid()) returning id into made;
  return made;
end; $$;
create or replace function public.mkt_delete_campaign(p_ws uuid, p_id integer) returns void language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns;
begin
  perform public.mkt_gate(p_ws);
  select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws for update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  if c.status <> 'draft' then perform public.crm_fail('CRM_INVALID', 'Only a draft or a template can be deleted. What was sent stays, with its report.'); end if;
  delete from public.mkt_campaigns x where x.id = c.id;
end; $$;

-- ---------- stopping, and carrying on ----------
/* p_do: draft (nobody has had it: back to being written) | pause | go | cancel. Gives back what it is now. Who may carry on after which stop is words.ts's pausedWords.
   It takes the campaign's row, as every claim of the next fifty does, so once this has answered nobody else is taken. */
create or replace function public.mkt_stop(p_ws uuid, p_id integer, p_do text) returns text language plpgsql security definer set search_path = public set statement_timeout = '60s' as $$
declare c public.mkt_campaigns; written integer; had boolean; now_ timestamptz := clock_timestamp(); did text; half text;
begin
  perform public.mkt_gate(p_ws, 'send');
  select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws for no key update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  select count(*), coalesce(bool_or(s.status in ('sending', 'sent', 'unsure')), false) into written, had from public.mkt_sends s where s.campaign_id = c.id;       -- had: somebody has it, or may

  if p_do = 'draft' then
    if c.status not in ('scheduled', 'paused') or had then
      perform public.crm_fail('CRM_INVALID', case when c.status = 'draft' then 'It’s a draft already.' when c.status in ('sent', 'cancelled') then 'It’s over, so it can’t go back to a draft. Make a copy of it.' else 'It has started, so it can’t go back to a draft. Pause it, or stop it for good.' end); end if;
    delete from public.mkt_sends s where s.campaign_id = c.id;
    delete from public.mkt_links l where l.campaign_id = c.id;
    update public.mkt_campaigns x set status = 'draft', send_at = null, stop_at = null, expected = null, frozen = null, counts = '{}', taken = 0, reporting = 0, dead = 0, refused = 0, complaints = 0, let_go = 0, wait_until = null, canary_at = null, canary_back_at = null, paused_why = null,
           totals = null, totals_at = null, report = null, scheduled_by = null, started_at = null where x.id = c.id;
    did := 'took it back to a draft';
  elsif p_do = 'pause' then
    if c.status not in ('scheduled', 'sending') then perform public.crm_fail('CRM_INVALID', 'It isn’t being sent.'); end if;
    update public.mkt_campaigns x set status = 'paused', paused_why = null where x.id = c.id;
    did := 'paused it';
  elsif p_do = 'go' then
    if c.status <> 'paused' then perform public.crm_fail('CRM_INVALID', 'It isn’t paused.'); end if;
    if c.paused_why in ('EVENTS_DOWN', 'RENDER', 'TENANT_PAUSED', 'SETUP', 'NOT_FOUND', 'CONFIGURATION_SET_NOT_FOUND', 'TEMPLATE_NOT_FOUND', 'INVALID_SENDING_POOL_NAME') or (c.paused_why in ('BOUNCES', 'REFUSED', 'COMPLAINTS') and c.let_go > 0) then
      perform public.crm_fail('CRM_FORBIDDEN', case when c.let_go > 0 then 'It has stopped for this twice, so only Kanbo can let it go on.' else 'Only Kanbo can let this one go on.' end); end if;
    if c.paused_why is not null and c.paused_why not in ('LATE', 'AUDIENCE', 'NOBODY', 'MORE_PEOPLE', 'MONTHLY_CAP') and public.mkt_can(p_ws) <> 'admin' then
      perform public.crm_fail('CRM_FORBIDDEN', 'Only an owner or admin can carry on after it stopped by itself.'); end if;
    if c.paused_why = 'MONTHLY_CAP' and (select s.hard_cap - public.mkt_sent(p_ws) from public.mkt_settings s where s.workspace_id = p_ws) <= 0 then
      perform public.crm_fail('CRM_LIMIT', 'This month’s emails are still used up. Ask Kanbo to raise the limit, or carry on when the next month begins.'); end if;
    if c.paused_why in ('DOMAIN', 'MAIL_FROM_DOMAIN_NOT_VERIFIED') and not exists (select 1 from public.mkt_brands b join public.mkt_domains d on d.id = b.domain_id and d.state = 'ready' where b.id = c.brand_id) then
      perform public.crm_fail('CRM_INVALID', 'Its sending domain isn’t working yet. Check it in Settings first.'); end if;
    if c.stop_at <= now_ then perform public.crm_fail('CRM_INVALID', 'It was only to go out until a time that has passed. ' || case when had then 'Make a copy for whoever hasn’t had it.' else 'Take it back to a draft, or make a copy, and choose again.' end); end if;
    half := public.mkt_half_in(p_ws, case when written = 0 then c.brand_id end);             -- (who gets it is written down? Then only a list of people who mustn't be written to is in its way)
    if half is not null then perform public.crm_fail('CRM_INVALID', public.crm_quote(half) || ' hasn’t finished importing. Go on with it, or take it back, under Contacts first.'); end if;
    if written = 0 then update public.mkt_campaigns x set status = 'scheduled', paused_why = null, send_at = greatest(x.send_at, now_), started_at = null, counts = '{}' where x.id = c.id;
    else update public.mkt_campaigns x set status = 'sending', paused_why = null, started_at = case when had then x.started_at else now_ end, expected = case when x.paused_why = 'MORE_PEOPLE' then written else x.expected end,
                let_go = case when x.paused_why in ('BOUNCES', 'REFUSED', 'COMPLAINTS') then 1 else x.let_go end where x.id = c.id; end if;
    did := 'carried on';
  elsif p_do = 'cancel' then
    if c.status not in ('scheduled', 'sending', 'paused') then perform public.crm_fail('CRM_INVALID', 'There’s nothing left to stop.'); end if;
    update public.mkt_sends s set status = 'skipped', error = 'cancelled' where s.campaign_id = c.id and s.status = 'queued';
    update public.mkt_campaigns x set status = 'cancelled', paused_why = null, finished_at = now_, totals_at = null where x.id = c.id;
    did := 'stopped it for good';
  else perform public.crm_fail('CRM_INVALID', 'That can’t be done with a campaign.'); end if;
  update public.mkt_campaigns x set updated_at = greatest(now_, c.updated_at + interval '1 microsecond') where x.id = c.id returning x.status into c.status;
  perform public.mkt_note(p_ws, did, c.id, c.brand_id, p_detail => jsonb_strip_nulls(jsonb_build_object('why', c.paused_why)));
  return c.status;
end; $$;

-- ---------- what happened ----------
/* A Report. Who was left out is who couldn't be written to as it started, and whoever that was true of by the time it was their turn. */
create or replace function public.mkt_report(p_ws uuid, p_id integer) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns; none jsonb := '{"people": 0, "queued": 0, "sending": 0, "sent": 0, "skipped": 0, "failed": 0, "unsure": 0, "opened": 0, "clicked": 0, "unsubscribed": 0, "complained": 0, "dead": 0, "refused": 0, "soft": 0, "held": 0, "opens": 0, "clicks": 0}';
begin
  perform public.mkt_gate(p_ws);
  perform public.mkt_fresh(array(select x.id from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws));
  select x.* into c from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  return jsonb_build_object('campaign', public.mkt_whole(c), 'totals', coalesce(c.totals, none), 'hours', coalesce(c.report -> 'hours', '[]'),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('n', l.n, 'url', l.url, 'people', coalesce(k.x -> 'people', '0'), 'clicks', coalesce(k.x -> 'clicks', '0'), 'offAt', l.off_at) order by l.n), '[]')
        from public.mkt_links l left join jsonb_array_elements(c.report -> 'links') k(x) on (k.x ->> 'n')::integer = l.n where l.campaign_id = c.id),
    'out', (select coalesce(jsonb_object_agg(z.key, z.n), '{}') from (select e.key, sum(e.value::integer) as n from (select * from jsonb_each_text(c.counts - 'ok') union all select * from jsonb_each_text(c.report -> 'skipped')) e group by e.key) z));
end; $$;
/* ReportPerson[], by contact: who had it, opened it, and so on. More than 100 at once is taking them away, so it needs the right to, and it's written down. */
create or replace function public.mkt_report_people(p_ws uuid, p_id integer, p_what text, p_after bigint, p_limit integer) returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare most integer := least(greatest(coalesce(p_limit, 100), 1), 5000); at_ text; is_ text; got jsonb;
begin
  perform public.mkt_gate(p_ws, case when most > 100 then 'send' else 'write' end);
  if not exists (select 1 from public.mkt_campaigns x where x.id = p_id and x.workspace_id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That campaign isn’t here any more.'); end if;
  at_ := case p_what when 'opened' then 's.opened_at' when 'clicked' then 's.clicked_at' when 'bounced' then 's.bounced_at' when 'unsubscribed' then 's.unsubscribed_at' when 'complained' then 's.complained_at' else 'coalesce(s.sent_at, s.claimed_at)' end;
  is_ := case when p_what in ('sent', 'failed', 'unsure', 'skipped') then format('s.status = %L', p_what) when p_what in ('opened', 'clicked', 'bounced', 'unsubscribed', 'complained') then at_ || ' is not null'
              when p_what in ('not_opened', 'not_clicked') then format('s.status = ''sent'' and s.bounced_at is null and s.unsubscribed_at is null and s.%s is null', case p_what when 'not_opened' then 'opened_at' else 'clicked_at' end) end;
  if is_ is null then perform public.crm_fail('CRM_INVALID', 'That can’t be shown.'); end if;
  execute 'select coalesce(jsonb_agg(jsonb_build_object(''contactId'', x.contact_id, ''email'', c.email, ''firstName'', coalesce(c.first_name, ''''), ''lastName'', coalesce(c.last_name, ''''), ''at'', x.at_, ''detail'', '
       || case when p_what = 'clicked' then '(select string_agg(l.url, '' '' order by k.at, k.n) from public.mkt_clicks k join public.mkt_links l on l.campaign_id = k.campaign_id and l.n = k.n where k.campaign_id = $1 and k.contact_id = x.contact_id and not k.machine)'
               when p_what in ('bounced', 'failed', 'unsure', 'skipped') then 'x.error' else 'null' end
       || ') order by x.contact_id), ''[]'') from (select s.contact_id, ' || at_ || ' as at_, s.error from public.mkt_sends s where s.campaign_id = $1 and s.contact_id > $2 and ' || is_ || ' order by s.contact_id limit $3) x left join public.mkt_contacts c on c.id = x.contact_id'
    into got using p_id, coalesce(p_after, 0), most;
  if most > 100 and p_after is null then perform public.mkt_note(p_ws, 'downloaded a report', p_id, p_detail => jsonb_build_object('what', p_what)); end if;
  return got;
end; $$;

-- ---------- Kanbo's own admin, from /admin ----------
create or replace function public.mkt_admin_only() returns void language plpgsql stable security definer set search_path = public as $$
begin if not public.is_admin() then perform public.crm_fail('CRM_FORBIDDEN', 'That’s for Kanbo’s own admin.'); end if; end; $$;
/* An AdminState. A domain whose workspace has closed is still set up at Amazon, and nobody else can use it until it's let go of. */
create or replace function public.mkt_admin_state() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w public.mkt_worker; day_ date := (now() at time zone 'UTC')::date;
begin
  perform public.mkt_admin_only();
  select x.* into w from public.mkt_worker x where x.id = 1;
  return jsonb_build_object('tickedAt', w.ticked_at, 'lastEventAt', w.last_event_at, 'waitUntil', case when w.wait_until > now() then w.wait_until end, 'waitWhy', case when w.wait_until > now() then w.wait_why end, 'workspaces', (
    with d as (select x.workspace_id, jsonb_agg(jsonb_build_object('id', x.id, 'domain', x.domain, 'state', x.state, 'sentToday', coalesce(y.sent, 0), 'limitToday', public.mkt_cap(x.id, day_), 'floor', x.cap_floor, 'left', x.workspace_id is null) order by x.id) as list
                 from public.mkt_domains x left join public.mkt_days y on y.domain_id = x.id and y.day = day_ group by x.workspace_id),
         n as (select c.workspace_id, count(*) as people from public.mkt_contacts c group by c.workspace_id),
         p as (select c.workspace_id, jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'why', c.paused_why, 'people', coalesce((c.totals ->> 'people')::integer, c.expected, 0), 'sent', c.taken, 'letGo', c.let_go) order by c.id) as list
                 from public.mkt_campaigns c where c.status = 'paused' and c.paused_why is not null group by c.workspace_id)
    select coalesce(jsonb_agg(z.j order by z.id is null, z.off_, z.name, z.id), '[]') from (
      select o.id, o.name, coalesce(s.enabled, false) is not true as off_, jsonb_build_object('workspaceId', o.id, 'name', o.name, 'enabled', coalesce(s.enabled, false), 'allowance', coalesce(s.monthly_allowance, 0), 'stopsAt', coalesce(s.hard_cap, 0),
             'sentThisMonth', public.mkt_sent(o.id), 'contacts', coalesce(n.people, 0), 'domains', coalesce(d.list, '[]'), 'paused', coalesce(p.list, '[]')) as j
        from public.workspaces o left join public.mkt_settings s on s.workspace_id = o.id left join d on d.workspace_id = o.id left join n on n.workspace_id = o.id left join p on p.workspace_id = o.id
      union all select null, 'Closed', true, jsonb_build_object('workspaceId', null, 'name', 'Closed', 'enabled', false, 'allowance', 0, 'stopsAt', 0, 'sentThisMonth', 0, 'contacts', 0, 'domains', d.list, 'paused', '[]'::jsonb) from d where d.workspace_id is null) z));
end; $$;
create or replace function public.mkt_admin_set(p_ws uuid, p_enabled boolean, p_allowance integer, p_hard_cap integer) returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.mkt_admin_only();
  if not exists (select 1 from public.workspaces w where w.id = p_ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That workspace isn’t here any more.'); end if;
  if p_enabled is null or p_allowance is null or p_hard_cap is null or p_allowance < 0 or p_hard_cap > 100000000 then perform public.crm_fail('CRM_INVALID', 'Say how many emails a month it has, and where the month stops.'); end if;
  if p_enabled and p_hard_cap <= 0 then perform public.crm_fail('CRM_INVALID', 'Say where the month stops: it’s your Amazon bill.'); end if;
  if p_hard_cap < p_allowance then perform public.crm_fail('CRM_INVALID', 'The month can’t stop before what’s included has been sent.'); end if;
  insert into public.mkt_settings as x (workspace_id, enabled, monthly_allowance, hard_cap, tenant) values (p_ws, p_enabled, p_allowance, p_hard_cap, 'ws-' || left(replace(gen_random_uuid()::text, '-', ''), 12))
  on conflict (workspace_id) do update set enabled = excluded.enabled, monthly_allowance = excluded.monthly_allowance, hard_cap = excluded.hard_cap, tenant = coalesce(x.tenant, excluded.tenant), updated_at = now();
  perform public.admin_log('campaigns', p_ws::text, case when p_enabled then 'On, ' || p_allowance || ' a month, stops at ' || p_hard_cap else 'Off' end);
end; $$;
/* One that stopped by itself goes on. After bounces or spam reports it isn't stopped for those again; after anything else it still is. After EVENTS_DOWN the test address is written to once more, and it stops again if nothing comes back of that. */
create or replace function public.mkt_admin_go(p_campaign integer) returns void language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare c public.mkt_campaigns; written integer; had boolean; now_ timestamptz := clock_timestamp();
begin
  perform public.mkt_admin_only();
  select x.* into c from public.mkt_campaigns x where x.id = p_campaign for no key update;
  if not found or c.status <> 'paused' or c.paused_why is null then perform public.crm_fail('CRM_INVALID', 'It isn’t stopped any more.'); end if;
  if c.stop_at <= now_ then perform public.crm_fail('CRM_INVALID', 'It was only to go out until a time that has passed, so it can’t go on. They can make a copy.'); end if;
  select count(*), coalesce(bool_or(s.status in ('sending', 'sent', 'unsure')), false) into written, had from public.mkt_sends s where s.campaign_id = c.id;
  update public.mkt_campaigns x set status = case when written = 0 then 'scheduled' else 'sending' end, send_at = case when written = 0 then greatest(x.send_at, now_) else x.send_at end, started_at = case when had then x.started_at when written > 0 then now_ end,
         let_go = case when c.paused_why in ('BOUNCES', 'REFUSED', 'COMPLAINTS') then 2 else x.let_go end, paused_why = null, canary_at = case when x.canary_back_at is null then null else x.canary_at end, expected = case when c.paused_why = 'MORE_PEOPLE' then written else x.expected end, updated_at = greatest(now_, x.updated_at + interval '1 microsecond') where x.id = c.id;
  perform public.admin_log('campaigns', c.id::text, 'Let it go on after ' || c.paused_why);
  perform public.mkt_note(c.workspace_id, 'Kanbo let it go on', c.id, c.brand_id, p_detail => jsonb_build_object('why', c.paused_why));
end; $$;
/* p_floor: how many a domain may always send in a day. Null: lets go of one whose workspace has closed (take it away at Amazon first). */
create or replace function public.mkt_admin_domain(p_domain integer, p_floor integer) returns void language plpgsql security definer set search_path = public as $$
declare d public.mkt_domains;
begin
  perform public.mkt_admin_only();
  select x.* into d from public.mkt_domains x where x.id = p_domain for update;
  if not found then perform public.crm_fail('CRM_NOT_FOUND', 'That domain isn’t here any more.'); end if;
  if p_floor is null then
    if d.workspace_id is not null then perform public.crm_fail('CRM_INVALID', 'A workspace still has that domain. It’s taken away in its own Settings.'); end if;
    delete from public.mkt_domains x where x.id = d.id;
  else
    if p_floor not between 0 and 10000000 then perform public.crm_fail('CRM_INVALID', 'Give a number of emails a day.'); end if;
    update public.mkt_domains x set cap_floor = p_floor where x.id = d.id; end if;
  perform public.admin_log('campaigns', d.domain, case when p_floor is null then 'Let go of the domain' else 'May always send ' || p_floor || ' a day' end);
end; $$;

-- ============================================================ 6. sending (the service key only)
/* Whoever sends takes the worker's row, then the campaign's, then its people's: always in that order, so two of them can wait for one another but never both.

   Whose mail service tells us that somebody pressed "spam": spam reports are counted against these alone. */
create or replace function public.mkt_tells(p_email text) returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_email ~ '@(outlook|hotmail|live|msn|yahoo|aol)\.(com|[a-z]{2}|com?\.[a-z]{2})$', false);
$$;
/* What Amazon or a mail service says about an email, without any address that's in it. */
create or replace function public.mkt_said(p text) returns text language sql immutable set search_path = public as $$
  select left(regexp_replace(p, '[^[:space:]<>"(),;:]*@[^[:space:]<>"''(),;:]*', '…', 'g'), 200);
$$;
/* From here on nobody can change it. p_frozen: a Frozen; who it goes to is written in here, from the campaign itself. */
create or replace function public.mkt_svc_schedule(p_campaign integer, p_by uuid, p_based_on timestamptz, p_frozen jsonb, p_links text[], p_expected integer, p_send_at timestamptz, p_stop_at timestamptz, p_now timestamptz default now()) returns void
language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns; half text;
begin
  select x.* into c from public.mkt_campaigns x join public.mkt_settings s on s.workspace_id = x.workspace_id and s.enabled join public.mkt_brands b on b.id = x.brand_id and b.archived_at is null join public.mkt_domains d on d.id = b.domain_id and d.state = 'ready'
   where x.id = p_campaign and x.kind in ('once', 'welcome') and (public.crm_role_of(p_by, x.workspace_id) in ('owner', 'admin') or (public.crm_role_of(p_by, x.workspace_id) is not null and p_by = any (s.senders))) for no key update of x for share of b;
  if not found then perform public.crm_fail('CRM_FORBIDDEN', 'That can’t be sent: Campaigns is off, the brand’s domain isn’t ready, or you can’t send here.'); end if;
  if c.status <> 'draft' then perform public.crm_fail('CRM_INVALID', 'It’s already on its way.'); end if;
  if c.updated_at is distinct from p_based_on then perform public.crm_fail('CRM_CONFLICT', 'Somebody changed it while you were looking. Check it again.'); end if;
  if c.kind = 'once' and (p_send_at is null or p_stop_at is null or p_send_at < p_now + interval '110 seconds' or p_stop_at <= p_send_at) then perform public.crm_fail('CRM_INVALID', 'Pick a time that’s still to come.'); end if;
  if c.kind = 'once' and p_expected is null then perform public.crm_fail('CRM_INVALID', 'Count who gets it first.'); end if;                      -- (it's what stops it when there turn out to be far more)
  half := public.mkt_half_in(c.workspace_id, c.brand_id);
  if half is not null then perform public.crm_fail('CRM_INVALID', public.crm_quote(half) || ' hasn’t finished importing. Go on with it, or take it back, under Contacts first.'); end if;
  if not public.mkt_noes_in(c.brand_id) then perform public.crm_fail('CRM_INVALID', 'Import the list of who has unsubscribed from this brand first, or say in Settings that nobody has.'); end if;
  if c.kind = 'once' then perform public.mkt_people_sql(c.workspace_id, c.audience, p_now); end if;                                                -- an audience or a rule that's gone is said to a person now, not on the day
  delete from public.mkt_links l where l.campaign_id = c.id;
  insert into public.mkt_links (campaign_id, n, url) select c.id, u.n, u.url from unnest(p_links) with ordinality u(url, n);
  update public.mkt_campaigns x set status = case c.kind when 'once' then 'scheduled' else 'sending' end, frozen = p_frozen || jsonb_build_object('audience', public.mkt_freeze(c.workspace_id, c.audience)), send_at = p_send_at, stop_at = p_stop_at,
         started_at = case c.kind when 'welcome' then p_now end, expected = p_expected, scheduled_by = p_by, updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond') where x.id = c.id;
  perform public.mkt_note(c.workspace_id, 'scheduled', c.id, c.brand_id, null, jsonb_build_object('sendAt', p_send_at, 'people', p_expected), p_by);
end; $$;
/* A scheduled one that's due: everybody in it, in ONE statement and so at one moment. Far more people than they were told, or hours late: it waits for a person. */
create or replace function public.mkt_svc_prepare(p_campaign integer, p_now timestamptz default now()) returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '60s' set enable_nestloop = off set jit = off as $$
declare c public.mkt_campaigns; got jsonb := '{}'; n integer := 0; why_ text; said text;
begin
  select x.* into c from public.mkt_campaigns x join public.mkt_settings s on s.workspace_id = x.workspace_id and s.enabled where x.id = p_campaign and x.status = 'scheduled' and x.send_at <= p_now for no key update of x;
  if not found then return null; end if;
  if p_now > c.send_at + interval '2 hours' or c.stop_at <= p_now then why_ := 'LATE';
  elsif public.mkt_half_in(c.workspace_id, c.brand_id) is not null then return null;                                                               -- (somebody is importing a file, and those who've unsubscribed may be further down it: it leaves once that's in)
  else
    begin
      execute 'with p as materialized (' || public.mkt_people_sql(c.workspace_id, c.frozen -> 'audience', p_now) || '), put as (insert into public.mkt_sends (campaign_id, contact_id, turn) select $3, p.id, p.turn from p where p.why = ''ok'' order by p.turn, p.id limit $4 on conflict do nothing)'
           || ' select coalesce(jsonb_object_agg(why, n), ''{}'') from (select why, count(*) as n from p group by why) z' into got using c.workspace_id, c.brand_id, c.id, c.most;
      n := least(coalesce((got ->> 'ok')::integer, 0), c.most);
      why_ := case when n = 0 then 'NOBODY' when n > c.expected * 1.2 + 500 then 'MORE_PEOPLE' end;
    exception when others then                                                   -- (something it was for has gone: it waits, it doesn't fail every minute for ever. A busy database is tried again)
      if left(sqlstate, 2) in ('40', '53', '55', '57', '58', 'XX') then raise; end if;
      why_ := 'AUDIENCE'; said := sqlerrm;
    end;
  end if;
  if n > 1000 then analyze public.mkt_sends; end if;                             -- 50,000 new rows nobody has counted: see mkt_svc_claim
  update public.mkt_campaigns x set status = case when why_ is null then 'sending' else 'paused' end, paused_why = why_, counts = got, started_at = case when n > 0 then p_now end, totals = null, totals_at = null where x.id = c.id;
  perform public.mkt_fresh(array[c.id]);
  return jsonb_strip_nulls(jsonb_build_object('status', case when why_ is null then 'sending' else 'paused' end, 'why', why_, 'error', said)) || jsonb_build_object('counts', got);
end; $$;
create or replace function public.mkt_svc_lease(p_token uuid, p_seconds integer, p_now timestamptz default now()) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.mkt_worker w set token = case when p_seconds > 0 then p_token end, lease_until = p_now + make_interval(secs => greatest(0, least(p_seconds, 300)))
   where w.id = 1 and (w.token = p_token or (p_seconds > 0 and (w.token is null or w.lease_until <= p_now) and coalesce(w.wait_until, '-infinity') <= p_now));
  return found;
end; $$;
/* Nothing goes until then: Amazon says slow down, or stop. For whoever holds the lease. */
create or replace function public.mkt_svc_wait(p_until timestamptz, p_why text) returns void language sql security definer set search_path = public as $$
  update public.mkt_worker set wait_until = p_until, wait_why = left(p_why, 200), token = null, lease_until = null where id = 1;
$$;
/* The next few, for whoever holds the lease. p_batch is made by the worker BEFORE it asks: asking again with the same one gives the same people, so an answer lost on the way costs nobody their email.
   Each is looked at once more here, as their email is about to go: whoever has said no since is left out.
   canary: no bounce has come back to us yet, so this run sends the test address one for this campaign. */
create or replace function public.mkt_svc_claim(p_token uuid, p_batch uuid, p_limit integer, p_now timestamptz default now()) returns jsonb language plpgsql security definer set search_path = public as $$
declare w record; c record; room integer; got jsonb; missed integer; n integer; near integer; rows_ tid[]; ids bigint[]; month_ date := date_trunc('month', p_now at time zone 'UTC')::date; day_ date := (p_now at time zone 'UTC')::date;
begin
  select x.last_campaign, x.batches into w from public.mkt_worker x where x.id = 1 and x.token = p_token and x.lease_until > p_now for update;
  if not found then return jsonb_build_object('mine', false); end if;
  select jsonb_agg(jsonb_build_object('id', k.id, 'email', k.email, 'first', k.first_name, 'last', k.last_name, 'attrs', k.attrs, 'no_tracking', k.no_tracking) order by s.turn, s.contact_id) into got
    from public.mkt_sends s join public.mkt_contacts k on k.id = s.contact_id where s.campaign_id = w.last_campaign and s.status = 'sending' and s.batch = p_batch;
  if got is not null then return jsonb_build_object('mine', true, 'done', false, 'campaign', w.last_campaign, 'rows', got, 'skipped', 0, 'canary', (select x.canary_back_at is null from public.mkt_campaigns x where x.id = w.last_campaign)); end if;
  if p_batch = any (w.batches) then return jsonb_build_object('mine', true, 'done', false, 'campaign', w.last_campaign, 'rows', '[]'::jsonb, 'skipped', 0, 'canary', false); end if;       -- (asked long ago and only here now: what became of them is written down, and nobody waits for this answer)

  -- each campaign in its turn. (Taking its row is what makes "pause" mean that nobody else gets it)
  select x.id, x.workspace_id, x.brand_id, x.taken, x.canary_back_at, x.started_at, x.stop_at, b.domain_id, o.hard_cap into c
    from public.mkt_campaigns x join public.mkt_settings o on o.workspace_id = x.workspace_id and o.enabled join public.mkt_brands b on b.id = x.brand_id and b.archived_at is null join public.mkt_domains d on d.id = b.domain_id and d.state = 'ready'
   where x.status = 'sending' and coalesce(x.stop_at, 'infinity') > p_now and coalesce(x.wait_until, '-infinity') <= p_now
     and (x.taken < 1000 or x.canary_back_at is not null or x.canary_at is null)      -- no second thousand until a bounce has come back to us. (Let go on by Kanbo after that: one person, with a new test)
     and exists (select 1 from public.mkt_sends s where s.campaign_id = x.id and s.status = 'queued' and coalesce(s.again_at, '-infinity') <= p_now)
     and public.mkt_half_in(x.workspace_id) is null                              -- a list of people who've unsubscribed is coming in: whoever is next may be further down it
   order by x.kind <> 'welcome', x.id <= w.last_campaign, x.id limit 1 for no key update of x;
  if not found then return jsonb_build_object('mine', true, 'done', true); end if;
  update public.mkt_worker set last_campaign = c.id, batches = (p_batch || batches)[1:60] where id = 1;
  insert into public.mkt_usage (workspace_id, month) values (c.workspace_id, month_) on conflict do nothing;
  insert into public.mkt_days (domain_id, day) values (c.domain_id, day_) on conflict do nothing;
  select c.hard_cap - u.sent into room from public.mkt_usage u where u.workspace_id = c.workspace_id and u.month = month_ for update;
  if room <= 0 then update public.mkt_campaigns set status = 'paused', paused_why = 'MONTHLY_CAP', totals_at = null where id = c.id; return jsonb_build_object('mine', true, 'done', false, 'campaign', c.id, 'rows', '[]'::jsonb, 'skipped', 0, 'canary', false); end if;
  select least(room, public.mkt_cap(c.domain_id, day_) - y.sent) into room from public.mkt_days y where y.domain_id = c.domain_id and y.day = day_ for update;
  if room <= 0 then                                                              -- the next day, at the hour it began, and not at midnight. (One that began late at night: at midnight, because by that hour it would be the day after. And two hours before it has to stop, or its last day would begin as it ends)
    update public.mkt_campaigns set wait_until = greatest(least(p_now + make_interval(secs => 86400 - (extract(epoch from p_now - c.started_at)::bigint % 86400)), c.stop_at - interval '2 hours'), (day_ + 1)::timestamp at time zone 'UTC') where id = c.id;
    return jsonb_build_object('mine', true, 'done', false, 'campaign', c.id, 'rows', '[]'::jsonb, 'skipped', 0, 'canary', false); end if;
  -- (the rows by where they lie, then the people by number: with 50,000 rows just written and nothing counted yet, Postgres guesses wrongly at any join on mkt_sends, and a claim took 0.8 s instead of 3 ms)
  select array_agg(d.at_), array_agg(d.contact_id) into rows_, ids from (
    select s.ctid as at_, s.contact_id from public.mkt_sends s where s.campaign_id = c.id and s.status = 'queued' and coalesce(s.again_at, '-infinity') <= p_now order by s.turn, s.contact_id
     limit greatest(1, least(p_limit, 50, room, case when c.canary_back_at is null then 1000 - c.taken end)) for update skip locked) d;
  with seen as materialized (
    select d.id, d.n, k.email, k.first_name, k.last_name, k.attrs, k.no_tracking, case when k.id is null then 'gone' else nullif(public.mkt_why(k.moved_to, k.state, a.status, a.how, a.at, u.reason, u.at), 'ok') end as why
      from unnest(ids) with ordinality d(id, n) left join public.mkt_contacts k on k.id = d.id left join public.mkt_consents a on a.contact_id = d.id and a.brand_id = c.brand_id left join public.crm_unsubscribes u on u.workspace_id = c.workspace_id and u.email = k.email
  ), put as (
    update public.mkt_sends s set status = case when q.why is null then 'sending' else 'skipped' end, error = q.why, batch = case when q.why is null then p_batch end, claimed_at = p_now
      from seen q where s.ctid = any (rows_) and s.contact_id = q.id and s.status = 'queued' returning s.contact_id)
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'email', q.email, 'first', q.first_name, 'last', q.last_name, 'attrs', q.attrs, 'no_tracking', q.no_tracking) order by q.n) filter (where q.why is null), '[]'),
         count(*) filter (where q.why is not null), count(*) filter (where q.why is null), count(*) filter (where q.why is null and public.mkt_tells(q.email))
    into got, missed, n, near from put p join seen q on q.id = p.contact_id;
  update public.mkt_usage u set sent = u.sent + n where u.workspace_id = c.workspace_id and u.month = month_;
  update public.mkt_days y set sent = y.sent + n where y.domain_id = c.domain_id and y.day = day_;
  update public.mkt_campaigns x set taken = x.taken + n, reporting = x.reporting + near, canary_at = case when n > 0 then coalesce(x.canary_at, p_now) else x.canary_at end where x.id = c.id;
  return jsonb_build_object('mine', true, 'done', false, 'campaign', c.id, 'rows', got, 'skipped', missed, 'canary', c.canary_back_at is null and n > 0);
end; $$;
/* What Amazon said of this batch: [{id, status: sent | failed | queued, error, again}]. Safe to say twice. Whoever wasn't sent it doesn't count towards the month or the day. */
create or replace function public.mkt_svc_result(p_campaign integer, p_batch uuid, p_rows jsonb, p_now timestamptz default now()) returns integer language plpgsql security definer set search_path = public as $$
declare c record; ids bigint[]; went bigint[]; not_ bigint[]; at_ timestamptz;
begin
  select x.id, x.workspace_id, x.status, b.domain_id into c from public.mkt_campaigns x join public.mkt_brands b on b.id = x.brand_id where x.id = p_campaign for no key update of x;
  if not found then return 0; end if;
  ids := array(select r.id from jsonb_to_recordset(p_rows) as r(id bigint, status text) where r.status in ('sent', 'failed', 'queued'));      -- (anything else is no answer: they become "unsure", and nobody is sent it twice)
  perform 1 from public.mkt_sends s where s.campaign_id = c.id and s.contact_id = any (ids) order by s.contact_id for update;        -- (first, so that somebody opening it this very moment can't move the row from under what follows)
  with said as (
    select r.id, s.at_, s.claimed_at, coalesce(r.again, false) as again, public.mkt_said(r.error) as error,
           case when r.status <> 'queued' then r.status when c.status = 'cancelled' then 'skipped' when coalesce(r.again, false) and s.tries >= 2 then 'failed' else 'queued' end as status
      from jsonb_to_recordset(p_rows) as r(id bigint, status text, error text, again boolean) cross join lateral (select x.tries, x.claimed_at, x.ctid as at_ from public.mkt_sends x where x.campaign_id = c.id and x.contact_id = r.id limit 1) s where r.id = any (ids)
  ), put as (
    update public.mkt_sends s set status = q.status, error = case when q.status = 'skipped' then 'cancelled' else q.error end, sent_at = case when q.status = 'sent' then p_now end, tries = s.tries + q.again::integer,
           again_at = case when q.status = 'queued' and q.again then p_now + interval '5 minutes' end, batch = null, claimed_at = case when q.status <> 'queued' then s.claimed_at end
      from said q where s.ctid = q.at_ and s.contact_id = q.id and s.batch = p_batch and s.status in ('sending', 'unsure') returning q.id, q.status, q.claimed_at)
  select coalesce(array_agg(p.id) filter (where p.status = 'sent'), '{}'), coalesce(array_agg(p.id) filter (where p.status <> 'sent'), '{}'), min(p.claimed_at) into went, not_, at_ from put p;
  if cardinality(not_) > 0 then
    update public.mkt_usage u set sent = u.sent - cardinality(not_) where u.workspace_id = c.workspace_id and u.month = date_trunc('month', at_ at time zone 'UTC')::date;
    update public.mkt_days y set sent = y.sent - cardinality(not_) where y.domain_id = c.domain_id and y.day = (at_ at time zone 'UTC')::date;
    update public.mkt_campaigns x set taken = x.taken - cardinality(not_), reporting = greatest(0, x.reporting - (select count(*) from public.mkt_contacts k where k.id = any (not_) and public.mkt_tells(k.email))) where x.id = c.id;
    -- (it had been called finished, and somebody's turn is still to come after all)
    if c.status = 'sent' and exists (select 1 from public.mkt_sends s where s.campaign_id = c.id and s.status = 'queued') then update public.mkt_campaigns x set status = 'sending', finished_at = null where x.id = c.id; end if;
  end if;
  update public.mkt_contacts k set last_sent_at = p_now where k.id in (select y.id from public.mkt_contacts y where y.id = any (went) for no key update skip locked);      -- (an import may be holding some of them: it isn't worth stopping for)
  return cardinality(went) + cardinality(not_);
end; $$;
/* Every minute, before anything else. What it answers is what the function does next: {due: scheduled ones whose time has come, open: something is going out}. */
create or replace function public.mkt_svc_tick(p_now timestamptz default now()) returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare k record; over_ integer[] := '{}'; late timestamptz := p_now - interval '10 minutes'; left_ boolean;
begin
  update public.mkt_worker set ticked_at = p_now where id = 1;
  for k in select x.id, x.kind, x.status, x.stop_at, x.started_at, x.taken, x.canary_at, x.canary_back_at from public.mkt_campaigns x
            where x.status in ('sending', 'paused') or x.id in (select s.campaign_id from public.mkt_sends s where s.status = 'sending' and s.claimed_at < late) order by x.id for no key update of x loop
    update public.mkt_sends s set status = 'unsure', error = 'no_answer' where s.campaign_id = k.id and s.status = 'sending' and s.claimed_at < late;
    continue when k.status not in ('sending', 'paused') or k.started_at is null;
    left_ := exists (select 1 from public.mkt_sends s where s.campaign_id = k.id and s.status in ('queued', 'sending'));
    if left_ and k.stop_at <= p_now then
      if k.taken = 0 then                                                        -- not one of them could go: that's for a person to look at, not a campaign that's been sent
        update public.mkt_campaigns x set status = 'paused', paused_why = 'LATE' where x.id = k.id and x.status = 'sending';
        continue; end if;
      update public.mkt_sends s set status = 'skipped', error = 'too_late', claimed_at = p_now where s.campaign_id = k.id and s.status = 'queued';
      left_ := exists (select 1 from public.mkt_sends s where s.campaign_id = k.id and s.status = 'sending'); end if;
    if not left_ and k.kind = 'once' and (k.status = 'sending' or k.stop_at <= p_now) then
      update public.mkt_campaigns x set status = 'sent', paused_why = null, finished_at = p_now, totals_at = null where x.id = k.id;
      over_ := over_ || k.id;
    elsif k.status = 'sending' and k.canary_at < p_now - interval '30 minutes' and k.canary_back_at is null and k.taken >= 1000 then
      update public.mkt_campaigns x set status = 'paused', paused_why = 'EVENTS_DOWN', totals_at = null where x.id = k.id; end if;
  end loop;
  perform public.mkt_fresh(over_, 1000000);
  return jsonb_build_object('due', (select coalesce(jsonb_agg(c.id order by c.send_at, c.id), '[]') from public.mkt_campaigns c join public.mkt_settings s on s.workspace_id = c.workspace_id and s.enabled where c.status = 'scheduled' and c.send_at <= p_now),
                            'open', exists (select 1 from public.mkt_campaigns c join public.mkt_settings s on s.workspace_id = c.workspace_id and s.enabled where c.status = 'sending'));
end; $$;
/* Those that have stopped by themselves, for the email about it: each of them once, until somebody has touched it and it stops again. Marked before that email goes, because one that's lost is better than one a minute all night. */
create or replace function public.mkt_svc_stopped() returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '30s' as $$
declare ids integer[];
begin
  with s as (select x.id from public.mkt_campaigns x where x.status = 'paused' and x.paused_why is not null and x.told_of is distinct from x.updated_at
              and exists (select 1 from public.mkt_settings o where o.workspace_id = x.workspace_id and o.enabled) order by x.id limit 10 for no key update skip locked),
       t as (update public.mkt_campaigns x set told_of = x.updated_at from s where x.id = s.id returning x.id)
  select array_agg(t.id) into ids from t;
  perform public.mkt_fresh(ids);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'workspace', x.workspace_id, 'name', x.name, 'why', x.paused_why, 'letGo', x.let_go, 'expected', x.expected, 'totals', x.totals, 'by', x.scheduled_by) order by x.id), '[]') from public.mkt_campaigns x where x.id = any (ids));
end; $$;
/* Test emails: 100 a day, and they count towards the month. False: that's too many, or the month is used up. */
create or replace function public.mkt_svc_test(p_ws uuid, p_count integer, p_now timestamptz default now()) returns boolean language plpgsql security definer set search_path = public as $$
declare s public.mkt_settings; today date := (p_now at time zone 'UTC')::date;
begin
  select x.* into s from public.mkt_settings x where x.workspace_id = p_ws and x.enabled for no key update;
  if not found or coalesce(p_count, 0) < 1 then return false; end if;
  if s.tests_day is distinct from today then s.tests := 0; end if;
  if s.tests + p_count > 100 or p_count > s.hard_cap then return false; end if;
  insert into public.mkt_usage as u (workspace_id, month, sent) values (p_ws, date_trunc('month', today)::date, p_count)      -- (what's left is looked at in the month's own row, once it's ours: a campaign may be taking the last of it this very moment)
  on conflict (workspace_id, month) do update set sent = u.sent + excluded.sent where u.sent + excluded.sent <= s.hard_cap;
  if not found then return false; end if;
  update public.mkt_settings x set tests_day = today, tests = s.tests + p_count where x.workspace_id = p_ws;
  return true;
end; $$;

-- ============================================================ 7. what comes back (the service key only)
/* p_kind: dead | refused | soft | held (bounces, by sns.ts's bounceKind) | complaint | reject | render. The same one twice changes nothing.
   Contact 0 is the test address: that its bounce came back means that everybody's do. */
create or replace function public.mkt_svc_event(p_campaign integer, p_contact bigint, p_kind text, p_detail text, p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public as $$
declare c public.mkt_campaigns; k public.mkt_contacts; them bigint[]; bad integer; why_ text;
begin
  select x.* into c from public.mkt_campaigns x where x.id = p_campaign;
  if found and p_contact <> 0 then perform public.mkt_lock(c.workspace_id); end if;                     -- (before any row: somebody may be unsubscribing and reporting it in one press)
  update public.mkt_worker set last_event_at = p_now where id = 1;
  select x.* into c from public.mkt_campaigns x where x.id = p_campaign for no key update;
  if not found then return; end if;
  if p_contact = 0 then update public.mkt_campaigns x set canary_back_at = p_now where x.id = c.id and x.canary_back_at is null; return; end if;
  if p_kind = 'complaint' then update public.mkt_sends s set complained_at = p_now, status = 'sent', sent_at = coalesce(s.sent_at, s.claimed_at, p_now) where s.campaign_id = c.id and s.contact_id = p_contact and s.complained_at is null;
  elsif p_kind in ('reject', 'render') then update public.mkt_sends s set status = 'failed', error = public.mkt_said(p_detail), sent_at = null, claimed_at = coalesce(s.claimed_at, s.sent_at) where s.campaign_id = c.id and s.contact_id = p_contact and s.status in ('sending', 'sent', 'unsure');
  else update public.mkt_sends s set bounced_at = p_now, bounce = p_kind, error = public.mkt_said(p_detail), status = 'sent', sent_at = coalesce(s.sent_at, s.claimed_at, p_now) where s.campaign_id = c.id and s.contact_id = p_contact and s.bounced_at is null; end if;
  if not found then return; end if;

  -- what it means for them. Seven that couldn't be delivered in a row, with nothing opened in between, is an address that's gone. And one Amazon holds back is one that nothing reaches:
  -- that isn't 'blocked', which is for good and goes along to their next address, however they came to be on Amazon's list and whatever they've said since. (Nor is it anything new while Amazon hasn't
  -- been asked yet to let them back: they'd lose the yes they've just given)
  update public.mkt_contacts x set soft_bounces = x.soft_bounces + (p_kind = 'soft')::integer, let_back = x.let_back and p_kind <> 'dead',
         state = case when x.state in ('blocked', 'complained') or (p_kind = 'held' and x.let_back) then x.state when p_kind in ('dead', 'held') or (p_kind = 'soft' and x.soft_bounces >= 6) then 'bounced' else x.state end
   where x.id = p_contact returning x.* into k;
  if p_kind = 'dead' and k.id is not null then insert into public.crm_unsubscribes (workspace_id, email, reason, at) values (c.workspace_id, k.email, 'bounce', p_now) on conflict do nothing; end if;
  if p_kind = 'complaint' and k.id is not null then                              -- "this is spam" is a no to all of it, at every address they've had, and to the CRM's own emails
    them := public.mkt_same(array[k.id]);
    update public.mkt_contacts x set state = 'complained', let_back = false where x.id = any (them) and x.state <> 'blocked';
    perform public.mkt_no(c.workspace_id, them, null, 'complaint', null, c.id, null, p_now);
    insert into public.crm_unsubscribes (workspace_id, email, reason, at) select c.workspace_id, x.email, 'unsubscribed', p_now from public.mkt_contacts x where x.id = any (them) order by x.email
    on conflict (workspace_id, email) do update set reason = excluded.reason, at = excluded.at;
    perform public.mkt_note(c.workspace_id, 'complained', c.id, null, k.id, p_by => null); end if;

  -- and for everybody whose turn is still to come. (words.ts says these numbers to people)
  if p_kind not in ('dead', 'refused', 'complaint', 'render') then return; end if;
  update public.mkt_campaigns x set dead = x.dead + (p_kind = 'dead')::integer, refused = x.refused + (p_kind = 'refused')::integer, complaints = x.complaints + (p_kind = 'complaint' and public.mkt_tells(k.email))::integer where x.id = c.id returning x.* into c;
  bad := c.dead + c.refused;
  why_ := case when p_kind = 'render' then 'RENDER' when c.let_go = 2 then null
               when c.complaints >= case c.let_go when 0 then 5 else 10 end and c.complaints > c.reporting * case c.let_go when 0 then 0.001 else 0.003 end then 'COMPLAINTS'
               when c.let_go = 0 and c.refused >= 20 and c.refused > c.taken * 0.01 then 'REFUSED'
               when bad >= case c.let_go when 0 then 20 else 50 end and bad > c.taken * case c.let_go when 0 then 0.02 else 0.05 end then case when c.refused > c.dead then 'REFUSED' else 'BOUNCES' end end;
  if why_ is null then return; end if;
  update public.mkt_campaigns x set status = 'paused', paused_why = why_, totals_at = null where x.id = c.id and x.status = 'sending';
  if why_ <> 'RENDER' then
    update public.mkt_days y set healthy = false from public.mkt_brands b where b.id = c.brand_id and y.domain_id = b.domain_id and y.day = (select max(z.day) from public.mkt_days z where z.domain_id = b.domain_id and z.sent > 0); end if;
end; $$;
create or replace function public.mkt_svc_opened(p_campaign integer, p_contact bigint, p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.mkt_contacts k where k.id = p_contact and not k.no_tracking) then return; end if;                      -- (a test, somebody who has gone, or who asked not to be counted)
  update public.mkt_sends s set opens = s.opens + 1, opened_at = coalesce(s.opened_at, p_now), status = case when s.status = 'unsure' then 'sent' else s.status end, sent_at = coalesce(s.sent_at, s.claimed_at, p_now)
   where s.campaign_id = p_campaign and s.contact_id = p_contact and s.status in ('sending', 'sent', 'unsure') and s.opens < 1000;
  if found then update public.mkt_contacts k set last_open_at = p_now, soft_bounces = 0 where k.id = p_contact and (k.last_open_at is null or k.last_open_at < p_now - interval '1 hour'); end if;
end; $$;
/* Where the link goes; null: it's gone, or was stopped. p_count: false for a HEAD. */
create or replace function public.mkt_svc_clicked(p_campaign integer, p_contact bigint, p_n smallint, p_count boolean, p_now timestamptz default now()) returns text language plpgsql security definer set search_path = public as $$
declare to_ text; auto boolean; went timestamptz;
begin
  select l.url into to_ from public.mkt_links l where l.campaign_id = p_campaign and l.n = p_n and l.off_at is null;
  if to_ is null or p_count is not true or not exists (select 1 from public.mkt_contacts k where k.id = p_contact and not k.no_tracking) then return to_; end if;
  select coalesce(s.sent_at, s.claimed_at) into went from public.mkt_sends s where s.campaign_id = p_campaign and s.contact_id = p_contact and s.status in ('sending', 'sent', 'unsure');
  if not found then return to_; end if;
  -- a machine that looks at every link before the person does: within ten seconds of its arriving, or a third link in five seconds
  auto := coalesce(p_now < went + interval '10 seconds', false) or (select count(*) >= 2 from public.mkt_clicks k where k.campaign_id = p_campaign and k.contact_id = p_contact and k.n <> p_n and k.at > p_now - interval '5 seconds');
  insert into public.mkt_clicks as k (campaign_id, contact_id, n, at, machine) values (p_campaign, p_contact, p_n, p_now, auto) on conflict (campaign_id, contact_id, n) do update set times = least(k.times + 1, 1000), machine = k.machine and excluded.machine;
  if not auto then
    update public.mkt_sends s set clicks = s.clicks + 1, clicked_at = coalesce(s.clicked_at, p_now), status = case when s.status = 'unsure' then 'sent' else s.status end, sent_at = coalesce(s.sent_at, s.claimed_at, p_now)
     where s.campaign_id = p_campaign and s.contact_id = p_contact and s.clicks < 1000;
    update public.mkt_contacts k set last_click_at = p_now, soft_bounces = 0 where k.id = p_contact and (k.last_click_at is null or k.last_click_at < p_now - interval '1 hour');
  end if;
  return to_;
end; $$;

-- ---------- the page every email links to ----------
/* p_campaign 0: their own link, that came in no email. p_scope: one_click (a mail app's button) and brand (the page's) mean the same: p_brand when they chose one, or else the brand
   that wrote to them, or every brand of one company; all: the CRM's emails as well. Twice, or when they've gone, is fine: nothing will be sent. */
create or replace function public.mkt_svc_unsubscribe(p_campaign integer, p_contact bigint, p_scope text, p_now timestamptz default now(), p_brand integer default null) returns void language plpgsql security definer set search_path = public as $$
declare ws uuid; wrote integer; every boolean; them bigint[]; emails text[]; brands integer[];
begin
  select c.workspace_id into ws from public.mkt_contacts c where c.id = p_contact;
  if not found then return; end if;
  if p_brand is not null and not exists (select 1 from public.mkt_brands b where b.id = p_brand and b.workspace_id = ws) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  if exists (select 1 from public.mkt_campaigns x where x.id = p_campaign and x.workspace_id <> ws) then return; end if;
  select x.brand_id into wrote from public.mkt_campaigns x where x.id = p_campaign;
  every := coalesce((select s.one_company from public.mkt_settings s where s.workspace_id = ws), true);
  if p_scope = 'all' then perform public.crm_lock(ws); end if;
  perform public.mkt_lock(ws);
  them := public.mkt_same(array[p_contact]);
  if p_scope = 'all' then brands := case when not every then array(select k.brand_id from public.mkt_consents k where k.contact_id = any (them) union select wrote where wrote is not null) end;
  else brands := case when p_brand is not null then array[p_brand] when not every and wrote is not null then array[wrote] end; end if;
  perform public.mkt_no(ws, them, brands, case p_scope when 'one_click' then 'one_click' else 'page' end, null, nullif(p_campaign, 0), null, p_now);
  if p_scope = 'all' then                                                        -- the CRM's list covers whatever brand there is or will be. (The row first, so that it says they did it themselves; then the CRM stops what was on its way to them)
    emails := array(select c.email from public.mkt_contacts c where c.id = any (them) order by c.email);
    insert into public.crm_unsubscribes (workspace_id, email, reason, at) select ws, x, 'link', p_now from unnest(emails) x on conflict (workspace_id, email) do update set reason = 'link', at = excluded.at where coalesce(crm_unsubscribes.reason, 'link') not in ('link', 'unsubscribed');
    perform public.crm_svc_add_opt_outs(p_ws => ws, p_emails => emails, p_actor => null, p_depth => 0); end if;
  update public.mkt_sends s set unsubscribed_at = p_now, status = case when s.status = 'unsure' then 'sent' else s.status end, sent_at = coalesce(s.sent_at, s.claimed_at, p_now)
   where s.campaign_id = p_campaign and s.contact_id = p_contact and s.unsubscribed_at is null and s.status in ('sending', 'sent', 'unsure');
end; $$;
/* They'd like to hear from a brand again: the one yes that gets past a no, because it's their own. Their address evidently works, too. */
create or replace function public.mkt_svc_back(p_campaign integer, p_contact bigint, p_brand integer, p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public as $$
declare ws uuid; brand integer; them bigint;
begin
  select c.workspace_id into ws from public.mkt_contacts c where c.id = p_contact;
  if not found then return; end if;
  brand := coalesce(p_brand, (select x.brand_id from public.mkt_campaigns x where x.id = p_campaign and x.workspace_id = ws));
  if brand is null then return; end if;
  if not exists (select 1 from public.mkt_brands b where b.id = brand and b.workspace_id = ws and b.archived_at is null) then perform public.crm_fail('CRM_NOT_FOUND', 'That brand isn’t here any more.'); end if;
  perform public.mkt_lock(ws);
  them := public.mkt_current(p_contact);
  if (select count(*) from public.mkt_log l where l.contact_id = them and l.what = 'said yes again' and l.at > p_now - interval '1 day') >= 20 then perform public.crm_fail('CRM_LIMIT', 'That’s enough changes for a day.'); end if;      -- (a script pressing it all night. A no always goes in)
  insert into public.mkt_consents as k (contact_id, brand_id, source_id, status, how, agreed_at, at) values (them, brand, null, 'subscribed', 'page', p_now, p_now)
  on conflict (contact_id, brand_id) do update set status = 'subscribed', how = 'page', source_id = null, agreed_at = excluded.agreed_at, at = excluded.at;
  update public.mkt_contacts c set state = 'ok', soft_bounces = 0, let_back = true where c.id = them and c.state in ('bounced', 'complained');
  delete from public.crm_unsubscribes u using public.mkt_contacts c where c.id = them and u.workspace_id = ws and u.email = c.email and u.reason in ('bounce', 'bounced');
  perform public.mkt_note(ws, 'said yes again', nullif(p_campaign, 0), brand, them, p_by => null);
end; $$;
/* Who a link is for, as little of it as the page needs: enough of the address to know it's theirs, and with separate companies only the brands they know. Null: nobody's there any more. */
create or replace function public.mkt_svc_who(p_campaign integer, p_contact bigint) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare k public.mkt_contacts; ws uuid; addr text; wrote integer; every boolean; u public.crm_unsubscribes;
begin
  if p_contact <> 0 then
    select c.email into addr from public.mkt_contacts c where c.id = p_contact;
    if not found then return null; end if;
    select c.* into k from public.mkt_contacts c where c.id = public.mkt_current(p_contact);      -- (how things stand is how they stand at the address they have now. Whoever reads the old one's email isn't told of it)
    ws := k.workspace_id;
    select x.* into u from public.crm_unsubscribes x where x.workspace_id = ws and x.email = k.email; end if;
  select x.workspace_id, x.brand_id into ws, wrote from public.mkt_campaigns x where x.id = p_campaign and (ws is null or x.workspace_id = ws);
  ws := coalesce(ws, k.workspace_id);
  if ws is null then return null; end if;
  every := coalesce((select s.one_company from public.mkt_settings s where s.workspace_id = ws), true);
  return jsonb_build_object('test', p_contact = 0, 'email', left(addr, 1) || '•••' || substr(addr, position('@' in addr)), 'company', (select w.name from public.workspaces w where w.id = ws),
    'brand', (select jsonb_build_object('id', b.id, 'name', b.name, 'logoUrl', b.logo_url) from public.mkt_brands b where b.id = wrote),
    'brands', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'on', p_contact = 0 or public.mkt_why(null, k.state, a.status, a.how, a.at, u.reason, u.at) = 'ok') order by b.id), '[]')
        from public.mkt_brands b left join public.mkt_consents a on a.contact_id = k.id and a.brand_id = b.id where b.workspace_id = ws and b.archived_at is null and (every or b.id = wrote or a.brand_id is not null)),
    'oneCompany', every, 'stopped', u.email is not null and coalesce(u.reason, 'link') not in ('bounce', 'bounced'));
end; $$;

-- ---------- the clock, and tidying up ----------
/* Two years after a campaign finished, who got it goes, 5,000 people at a time. What it came to stays. Gives back how many went.
   And every time: the Canva of whoever isn't in the workspace any more, and sign-ins there that nobody finished. */
create or replace function public.mkt_svc_clean(p_now timestamptz default now()) returns integer language plpgsql security definer set search_path = public set statement_timeout = '60s' as $$
declare c public.mkt_campaigns; got jsonb; ids bigint[];
begin
  delete from public.mkt_canva k where public.crm_role_of(k.user_id, k.workspace_id) is null or (k.refresh_token is null and coalesce(k.asked_at, k.updated_at) < p_now - interval '1 day');
  update public.mkt_canva k set state = null, verifier = null, asked_at = null where k.asked_at < p_now - interval '1 day';
  select x.* into c from public.mkt_campaigns x where x.finished_at < p_now - interval '24 months' and (x.cleaned_at is null or exists (select 1 from public.mkt_sends s where s.campaign_id = x.id)) order by x.id limit 1 for no key update skip locked;
  if not found then return 0; end if;
  if c.cleaned_at is null then
    got := public.mkt_numbers(c.id);
    update public.mkt_campaigns x set totals = got -> 'totals', report = got - 'totals', totals_at = p_now, cleaned_at = p_now where x.id = c.id; end if;
  ids := array(select s.contact_id from public.mkt_sends s where s.campaign_id = c.id order by s.contact_id limit 5000);
  delete from public.mkt_clicks k where k.campaign_id = c.id and k.contact_id = any (ids);
  delete from public.mkt_sends s where s.campaign_id = c.id and s.contact_id = any (ids);
  return cardinality(ids);
end; $$;
/* What the every-minute job runs (supabase/schedules/campaigns.sql): it asks the campaigns function to look what's due, and nothing at all while no workspace has Campaigns on.
   Between three and four at night it first clears up after itself, whether it's on or off: 5,000 people's rows a minute, and that is never in the way of what's due. */
create or replace function public.mkt_svc_clock_tick(p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public as $$
begin
  if extract(hour from p_now at time zone 'UTC') = 3 then
    begin perform public.mkt_svc_clean(p_now); exception when query_canceled or others then raise warning 'Campaigns: what’s older than two years is still there. %', sqlerrm; end; end if;      -- (one that took too long isn't among "others")
  if not exists (select 1 from public.mkt_settings s where s.enabled) then update public.mkt_worker set ticked_at = p_now where id = 1; return; end if;      -- (/admin says whether the clock runs before anybody has it)
  perform net.http_post(url := 'https://htnchiljplrnjkwimgla.supabase.co/functions/v1/campaigns?action=tick',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select d.decrypted_secret from vault.decrypted_secrets d where d.name = 'kanbo_cron_secret')), body := '{}'::jsonb, timeout_milliseconds := 60000);
end; $$;

-- ============================================================ 8. rights: a page reads one table (is Campaigns on here?); everything else goes through a function
do $$
declare t text; old record; f record;
  asked constant text[] := '{mkt_my_workspaces,mkt_setup,mkt_save_people,mkt_save_brand,mkt_save_field,mkt_delete_field,mkt_contacts_page,mkt_contact,mkt_save_contact,mkt_say_no,mkt_forget,mkt_export_contacts,mkt_new_source,mkt_import,mkt_undo_source,mkt_new_door,mkt_door_off,mkt_save_audience,mkt_delete_audience,mkt_audience_change,mkt_count,mkt_campaigns_page,mkt_campaign,mkt_save_campaign,mkt_copy_campaign,mkt_delete_campaign,mkt_stop,mkt_report,mkt_report_people,mkt_admin_state,mkt_admin_set,mkt_admin_go,mkt_admin_domain}';
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    for old in select policyname from pg_policies where schemaname = 'public' and tablename = t loop execute format('drop policy %I on public.%I', old.policyname, t); end loop;
  end loop;
  grant select on public.mkt_settings to authenticated;
  create policy "mkt read" on public.mkt_settings for select to authenticated using (workspace_id in (select public.mkt_my_workspaces()));
  -- (whoever isn't in that list may not be called by a person: a new helper is closed until somebody opens it)
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    if f.proname = any (asked) then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
-- closing a workspace takes its people, and everything they were sent, with it: more than eight seconds' work for a big one. (So does deleting the account of the only person in it)
alter function public.delete_workspace(uuid) set statement_timeout = '60s';
alter function public.admin_close_workspace(uuid) set statement_timeout = '60s';
alter function public.admin_delete_user(uuid) set statement_timeout = '60s';

-- The triggers, near the end because everybody in the CRM waits for its three tables until this is done; in the order the CRM takes them itself. Only what isn't there yet, so running this again stops nobody.
do $$
declare r record;
begin
  for r in select x.* from (values ('crm_forgotten', 'mkt_forgotten', 'after insert or update', 'mkt_trg_forgotten'), ('crm_unsubscribes', 'mkt_listed', 'before insert', 'mkt_trg_listed'), ('crm_unsubscribes', 'mkt_let_back', 'after delete', 'mkt_trg_listed'),
      ('mkt_settings', 'mkt_mark', 'after insert or update of enabled, writers, senders', 'mkt_trg_mark'), ('crm_settings', 'mkt_mark', 'before insert or update', 'mkt_trg_mark')) x(tbl, name, moment, fn)
     where not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.' || x.tbl) and t.tgname = x.name) loop
    if r.tbl = 'crm_settings' then alter table public.crm_settings add column if not exists campaigns boolean not null default false; end if;
    execute format('create trigger %I %s on public.%I for each row execute function public.%I()', r.name, r.moment, r.tbl, r.fn);
  end loop;
end $$;

-- ============================================================ 9. pictures: anybody with the address sees one, and nobody can list them. Last, because it's Kanbo's files that wait for it
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('campaign-images', 'campaign-images', true, 5242880, '{image/png,image/jpeg,image/gif}')
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "campaign images add" on storage.objects;
create policy "campaign images add" on storage.objects for insert to authenticated
  with check (bucket_id = 'campaign-images' and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif)$' and split_part(name, '/', 1) in (select w::text from public.mkt_my_workspaces() w));

insert into public.schema_migrations (version) values ('0063') on conflict (version) do nothing;


-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0063') as recorded,
--   (select count(*) = 18 and bool_and(c.relrowsecurity) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%') as rls_on_every_table,
--   (select bool_and(not has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate') and not has_table_privilege('authenticated', c.oid, 'insert,update,delete,truncate')
--       and (c.relname = 'mkt_settings' or not has_table_privilege('authenticated', c.oid, 'select'))) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%') as tables_closed,
--   (select count(*) > 60 and bool_and(not has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('service_role', p.oid, 'execute')
--       and (coalesce(p.proconfig::text like '%search_path=public%', false) or p.proname in ('mkt_trim', 'mkt_fold', 'mkt_why'))
--       and not (p.proname ~ '^mkt_(svc_|trg_|gate|lock|note|put|no$|where|people|numbers|fresh|admin_only)' and has_function_privilege('authenticated', p.oid, 'execute')))
--      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\_%') as functions_closed,
--   (select count(*) = 5 from pg_trigger t where t.tgenabled <> 'D' and ((t.tgrelid = 'public.crm_forgotten'::regclass and t.tgname = 'mkt_forgotten') or (t.tgrelid = 'public.crm_unsubscribes'::regclass and t.tgname in ('mkt_listed', 'mkt_let_back'))
--       or (t.tgrelid in ('public.crm_settings'::regclass, 'public.mkt_settings'::regclass) and t.tgname = 'mkt_mark'))) as the_crm_reaches_it,
--   (select count(*) = 1 and bool_and(length(w.link_key) = 64 and length(w.events_key) = 64) from public.mkt_worker w) as its_keys_are_made,
--   exists (select 1 from storage.buckets b where b.id = 'campaign-images' and b.public and b.file_size_limit = 5242880)
--     and exists (select 1 from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname = 'campaign images add' and p.cmd = 'INSERT') as pictures;
-- <<<<<<<<<< end of 0063_campaigns.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0063 as (
    select
      exists (select 1 from public.schema_migrations where version = '0063') as recorded,
      (select count(*) = 18 and bool_and(c.relrowsecurity) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%') as rls_on_every_table,
      (select bool_and(not has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate') and not has_table_privilege('authenticated', c.oid, 'insert,update,delete,truncate')
          and (c.relname = 'mkt_settings' or not has_table_privilege('authenticated', c.oid, 'select'))) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%') as tables_closed,
      (select count(*) > 60 and bool_and(not has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('service_role', p.oid, 'execute')
          and (coalesce(p.proconfig::text like '%search_path=public%', false) or p.proname in ('mkt_trim', 'mkt_fold', 'mkt_why'))
          and not (p.proname ~ '^mkt_(svc_|trg_|gate|lock|note|put|no$|where|people|numbers|fresh|admin_only)' and has_function_privilege('authenticated', p.oid, 'execute')))
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\_%') as functions_closed,
      (select count(*) = 5 from pg_trigger t where t.tgenabled <> 'D' and ((t.tgrelid = 'public.crm_forgotten'::regclass and t.tgname = 'mkt_forgotten') or (t.tgrelid = 'public.crm_unsubscribes'::regclass and t.tgname in ('mkt_listed', 'mkt_let_back'))
          or (t.tgrelid in ('public.crm_settings'::regclass, 'public.mkt_settings'::regclass) and t.tgname = 'mkt_mark'))) as the_crm_reaches_it,
      (select count(*) = 1 and bool_and(length(w.link_key) = 64 and length(w.events_key) = 64) from public.mkt_worker w) as its_keys_are_made,
      exists (select 1 from storage.buckets b where b.id = 'campaign-images' and b.public and b.file_size_limit = 5242880)
        and exists (select 1 from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname = 'campaign images add' and p.cmd = 'INSERT') as pictures
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0063 v, jsonb_each(to_jsonb(v)) e) as "0063",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0063 ' || e.key as k from v0063 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
