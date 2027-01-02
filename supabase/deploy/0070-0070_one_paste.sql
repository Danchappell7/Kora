-- ============================================================
-- KANBO — database update 0070 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0070_booking.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0070 0070
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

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
--   4. The calendar has the last word on when a meeting is, and whether: its owner may move or delete it there, which nobody
--      tells Kanbo. Before a booking is shown, moved or counted the function looks, and writes down what it finds (book_at).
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
  busy          jsonb not null default '[]'::jsonb,                                -- [{"connection": "…", "calendar": "…"}]: what counts as busy, besides the one it goes in
  connection_id uuid references public.calendar_connections (id) on delete set null,
  calendar_id   text check (char_length(calendar_id) <= 1024),
  place_kind    text not null default 'none' check (place_kind in ('video', 'place', 'none')),
  place         text not null default '' check (char_length(place) <= 300),
  question      text not null default '' check (char_length(question) <= 200),
  question_must boolean not null default false,
  until         date,                                                              -- its last day, in `zone`
  one_use       boolean not null default false,
  trouble       text check (trouble in ('calendar', 'reconnect', 'writing', 'call')),   -- why it takes no bookings, as the server found it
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
  event_ref     text,
  moves         uuid,                                                              -- held: the booking that's being moved here
  moved         integer not null default 0,
  via           uuid,                                                              -- the held row its last move came by: a second "done" for that one is no surprise
  mails         timestamptz[] not null default '{}',                               -- when its guest was last written to (what's older than a day is dropped)
  checked_at    timestamptz,                                                       -- when the calendar was last asked about it
  cancelled_by  text check (cancelled_by in ('guest', 'owner')),
  reason        text not null default '' check (char_length(reason) <= 500),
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
grant select (id, user_id, link_id, state, title, starts_at, ends_at, guest_name, guest_email, guest_zone, note, question, answer, place, join_url, moved, cancelled_by, reason, created_at) on public.bookings to authenticated;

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

-- Everything the website checks too, in the same words: what's in here is read by whoever makes the link.
create or replace function public.booking_link_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); k text; v jsonb; s jsonb; shut boolean := false;
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id; new.created_at := old.created_at; new.kind := old.kind;
    if me is null then return new; end if;                                          -- (the server noting a trouble, or the calendar was disconnected)
    new.trouble := null;                                                            -- (they've just looked at it: the server says if it's still there)
  elsif me is not null then
    new.user_id := me; new.trouble := null; new.created_at := now();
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
  -- (without those of an account that isn't connected any more: one that can't be read would close the link. Here and not on the page,
  -- which may not know all the accounts yet)
  new.busy := coalesce((select jsonb_agg(b order by i) from jsonb_array_elements(new.busy) with ordinality x(b, i)
                         where exists (select 1 from public.calendar_connections c where c.id = (b ->> 'connection')::uuid and c.user_id = new.user_id)), '[]'::jsonb);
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

-- ---------- 3. what the server asks (service role only) ----------
-- Takes this link bookings now? 'ok', or 'off', 'ended', 'used'.
create or replace function public.book_state(l public.booking_links, p_except uuid default null) returns text
language plpgsql security definer stable set search_path = public as $$
declare fine boolean; shut boolean := false;
begin
  select p.approved is not false and p.suspended is not true into fine from public.profiles p where p.id = l.user_id;
  if to_regprocedure('public.door_newcomer(uuid)') is not null then execute 'select public.door_newcomer($1)' into shut using l.user_id; end if;
  if not l.is_on or not coalesce(fine, true) or shut or l.connection_id is null then return 'off'; end if;
  if l.trouble = 'call' and p_except is null then return 'off'; end if;              -- (nobody can book until its owner has changed it)
  if l.one_use and exists (select 1 from public.bookings b where b.link_id = l.id and b.id is distinct from p_except
                             and (b.state = 'booked' or (b.state = 'held' and b.touched_at > now() - interval '3 minutes'
                                                            and (b.moves is null or b.moves is distinct from p_except)))) then return 'used'; end if;
  if l.until is not null and (now() at time zone l.zone)::date > l.until then return 'ended'; end if;
  if l.kind = 'once' and not exists (select 1 from jsonb_array_elements(l.offers) o where (o ->> 'end')::timestamptz > now()) then return 'ended'; end if;
  return 'ok';
end; $$;

-- A link by its address, with whose it is; or by its id, for somebody who has booked already.
create or replace function public.book_page(p_code text default null, p_link uuid default null, p_except uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select to_jsonb(l) || jsonb_build_object('state', public.book_state(l, p_except), 'owner', jsonb_build_object(
           'name', coalesce(nullif(btrim(left(p.first_name, 60)), ''), ''), 'photo', case when p.avatar_url ~ '^https://' then p.avatar_url end))
    from public.booking_links l left join public.profiles p on p.id = l.user_id
   where (p_code is not null and l.code = lower(p_code)) or (p_link is not null and l.id = p_link);
$$;

-- What's been taken between two moments. `fresh`: just now, by anybody, so a calendar may not show it yet (after ten minutes
-- the calendar's word is enough: whoever deletes an event there gets the time back). `taken`: how many this link has on a day.
create or replace function public.book_taken(p_link uuid, p_from timestamptz, p_to timestamptz, p_except uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select jsonb_build_object(
    'fresh', coalesce(jsonb_agg(jsonb_build_object('start', b.starts_at, 'end', b.ends_at)) filter (where b.touched_at > now() - interval '10 minutes'), '[]'::jsonb),
    'taken', coalesce(jsonb_agg(b.starts_at) filter (where b.link_id = l.id), '[]'::jsonb))
    from public.booking_links l join public.bookings b on b.user_id = l.user_id
   where l.id = p_link and b.ends_at > p_from and b.starts_at < p_to and b.id is distinct from p_except
     and (p_except is null or b.moves is distinct from p_except)                     -- (nor where that one is on its way to: book_hold says so)
     and (b.state = 'booked' or (b.state = 'held' and b.touched_at > now() - interval '3 minutes'));
$$;

-- What's half a year old: who it was, what they wrote, and the Inbox lines that say so. That there was a booking stays.
create or replace function public.book_forget(p_user uuid default null) returns integer
language sql security definer set search_path = public as $$
  with old as (
    update public.bookings set guest_name = '', guest_email = '', guest_key = '', guest_zone = '', note = '', answer = '', reason = ''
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
  delete from public.bookings where user_id = l.user_id and state = 'held' and touched_at <= now() - interval '3 minutes';
  perform public.book_forget(l.user_id);
  if p_moves is null and exists (select 1 from public.bookings where secret = p_guest ->> 'secret') then return '{"no": "mine"}'; end if;

  if p_moves is not null then
    select * into was from public.bookings where id = p_moves and link_id = l.id and state = 'booked';
    if not found then return '{"no": "gone"}'; end if;
    if was.moved >= 3 then return '{"no": "often"}'; end if;
    if exists (select 1 from public.bookings where moves = p_moves) then return '{"no": "busy"}'; end if;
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

  if exists (select 1 from public.bookings b where b.user_id = l.user_id and b.id is distinct from p_moves and b.state in ('held', 'booked') and b.touched_at > now() - interval '10 minutes'
               and b.ends_at > p_start - make_interval(mins => l.gap_before) and b.starts_at < p_end + make_interval(mins => l.gap_after)) then return '{"no": "taken"}'; end if;
  if l.day_max is not null and (select count(*) from public.bookings b where b.link_id = l.id and b.id is distinct from p_moves and b.state in ('held', 'booked')
                                   and b.starts_at >= p_day_from and b.starts_at < p_day_to) >= l.day_max then return '{"no": "full"}'; end if;

  insert into public.bookings (user_id, link_id, secret, title, starts_at, ends_at, guest_name, guest_email, guest_key, guest_zone, note, question, answer, place, connection_id, calendar_id, moves)
  values (l.user_id, l.id, case when p_moves is null then p_guest ->> 'secret' end, l.title, p_start, p_end,
          case when p_moves is null then coalesce(p_guest ->> 'name', '') else '' end, case when p_moves is null then lower(btrim(p_guest ->> 'email')) else '' end, case when p_moves is null then g else '' end,
          coalesce(p_guest ->> 'zone', ''), case when p_moves is null then coalesce(p_guest ->> 'note', '') else '' end, case when p_moves is null then l.question else '' end,
          case when p_moves is null then coalesce(p_guest ->> 'answer', '') else '' end, l.place, l.connection_id, l.calendar_id, p_moves)
  returning id into made;
  return jsonb_build_object('id', made);
end; $$;

-- A line in its owner's Inbox: Google and Outlook write to the guests of an event, not to whoever's calendar it's in. It
-- never stops a booking.
create or replace function public.book_tell(p_id uuid, p_what text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings; z text; w text;
begin
  select * into b from public.bookings where id = p_id;
  if not found then return; end if;
  select l.zone into z from public.booking_links l where l.id = b.link_id;
  w := to_char(b.starts_at at time zone coalesce(z, 'UTC'), 'FMDy FMDD FMMon, HH24:MI') || case when z is null then ' UTC' else '' end;
  insert into public.activity (user_id, task_id, task_title, kind, detail, meta)
  values (b.user_id, null, b.title, 'booking', b.guest_name || case p_what when 'booked' then ' booked ' || w when 'moved' then ' moved it to ' || w else ' cancelled ' || w || case when b.reason <> '' then ': ' || left(b.reason, 200) else '' end end,
          jsonb_build_object('booking_id', b.id, 'event', p_what));
exception when others then
  raise warning 'book_tell skipped: %', sqlerrm;
end; $$;

-- The event is there: the time is theirs. Asked twice (the first answer was lost) it's true twice. False: the three minutes were over
-- and somebody else has been since.
create or replace function public.book_done(p_id uuid, p_ref text, p_join text default '') returns boolean
language plpgsql security definer set search_path = public as $$
declare h public.bookings;
begin
  select * into h from public.bookings where id = p_id and state = 'held' for update;
  if not found then return exists (select 1 from public.bookings where state = 'booked' and ((id = p_id and event_ref = p_ref) or via = p_id)); end if;
  if h.moves is null then
    update public.bookings set state = 'booked', event_ref = p_ref, join_url = coalesce(p_join, ''), mails = public.book_mailed(mails), touched_at = now() where id = p_id;
    perform public.book_tell(p_id, 'booked');
    return true;
  end if;
  delete from public.bookings where id = p_id;
  update public.bookings set starts_at = h.starts_at, ends_at = h.ends_at, guest_zone = coalesce(nullif(h.guest_zone, ''), guest_zone), moved = moved + 1, via = p_id, mails = public.book_mailed(mails), event_ref = coalesce(nullif(p_ref, ''), event_ref),
         join_url = coalesce(nullif(p_join, ''), join_url), touched_at = now() where id = h.moves and state = 'booked';
  if not found then return false; end if;
  perform public.book_tell(h.moves, 'moved');
  return true;
end; $$;
-- The event couldn't be made, or has just been taken back: the time is free again, and nobody was ever booked (also when that had been
-- written down, and only the answer was lost).
create or replace function public.book_release(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.bookings where id = p_id and (state = 'held' or (state = 'booked' and moved = 0 and created_at > now() - interval '10 minutes'));
  if found then delete from public.activity where kind = 'booking' and meta ->> 'booking_id' = p_id::text; end if;
end; $$;

-- How a booking went that somebody asks for again, by the key their page made up for it (which is their own link): held, booked,
-- cancelled, or null when there's none.
create or replace function public.book_mine(p_secret text) returns text
language sql security definer stable set search_path = public as $$
  select state from public.bookings where secret = p_secret and (state <> 'held' or touched_at > now() - interval '3 minutes');
$$;

-- The calendars of an account that Kanbo knows of: where to look for an event its owner has put in another one.
create or replace function public.book_cals(p_link uuid, p_connection uuid) returns jsonb
language sql security definer stable set search_path = public as $$
  select coalesce(jsonb_agg(distinct x.cal) filter (where x.cal <> ''), '[]'::jsonb) from (
    select b ->> 'calendar' as cal from public.booking_links l, jsonb_array_elements(l.busy) b where l.id = p_link and b ->> 'connection' = p_connection::text
    union all select l.calendar_id from public.booking_links l where l.id = p_link and l.connection_id = p_connection
    union all select s ->> 'id' from public.calendar_connections c, jsonb_array_elements(case when jsonb_typeof(c.selected_calendars) = 'array' then c.selected_calendars else '[]'::jsonb end) s where c.id = p_connection) x;
$$;

-- Bookings to come that the calendar hasn't been asked about for ten minutes: of a link, or of somebody.
create or replace function public.book_due(p_link uuid default null, p_user uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select coalesce(jsonb_agg(x.r), '[]'::jsonb) from (
    select jsonb_build_object('id', b.id, 'user_id', b.user_id, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'connection_id', b.connection_id, 'calendar_id', b.calendar_id, 'event_ref', b.event_ref,
                              'zone', coalesce(l.zone, 'UTC'), 'cals', public.book_cals(b.link_id, b.connection_id)) as r
      from public.bookings b left join public.booking_links l on l.id = b.link_id
     where b.state = 'booked' and b.ends_at > now() and b.connection_id is not null and b.event_ref is not null and (b.checked_at is null or b.checked_at < now() - interval '10 minutes')
       and (b.link_id = p_link or b.user_id = p_user)
     order by b.starts_at limit 500) x;
$$;
-- Where the calendar has it now. p_was: where it was when that was asked, so that a move in between isn't written over.
create or replace function public.book_at(p_id uuid, p_was timestamptz, p_start timestamptz, p_end timestamptz, p_calendar text default null) returns void
language sql security definer set search_path = public as $$
  update public.bookings set starts_at = p_start, ends_at = p_end, calendar_id = coalesce(p_calendar, calendar_id), checked_at = now() where id = p_id and state = 'booked' and starts_at = p_was;
$$;

-- The picture of whoever a link is, or a booking is with: its address has their account in it, so the function hands it out instead.
create or replace function public.book_photo(p_code text default null, p_booking uuid default null) returns text
language sql security definer stable set search_path = public as $$
  select p.avatar_url from public.profiles p
   where p.id = coalesce((select l.user_id from public.booking_links l where l.code = lower(p_code)), (select b.user_id from public.bookings b where b.id = p_booking and b.state <> 'held'));
$$;

-- One booking: by the guest's own link, or its owner's by its id. With its link as it is now (book_page), if that's still there.
create or replace function public.book_see(p_secret text default null, p_id uuid default null, p_user uuid default null) returns jsonb
language sql security definer stable set search_path = public as $$
  select to_jsonb(b) - 'secret' - 'guest_key' || jsonb_build_object('link', public.book_page(null, b.link_id, b.id), 'cals', public.book_cals(b.link_id, b.connection_id), 'owner', jsonb_build_object(
           'name', coalesce(nullif(btrim(left(p.first_name, 60)), ''), ''), 'photo', case when p.avatar_url ~ '^https://' then p.avatar_url end))
    from public.bookings b left join public.profiles p on p.id = b.user_id
   where b.state <> 'held' and ((p_secret is not null and b.secret = p_secret) or (p_id is not null and b.id = p_id and b.user_id = p_user));
$$;

create or replace function public.book_cancel(p_id uuid, p_by text, p_reason text default '') returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.bookings set state = 'cancelled', cancelled_by = p_by, reason = left(coalesce(p_reason, ''), 500), mails = public.book_mailed(mails), touched_at = now() where id = p_id and state = 'booked';
  if found and p_by = 'guest' then perform public.book_tell(p_id, 'cancelled'); end if;
end; $$;

-- Why the link takes no bookings, for its owner's list; null once it does again.
create or replace function public.book_trouble(p_link uuid, p_what text) returns void
language sql security definer set search_path = public as $$
  update public.booking_links set trouble = p_what where id = p_link and trouble is distinct from p_what;
$$;

do $grants$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
                                'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo') loop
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
--   exists (select 1 from pg_trigger t where t.tgrelid = 'public.booking_links'::regclass and t.tgname = 'trg_booking_link_check' and t.tgenabled in ('O', 'A')) as checked,
--   (select count(*) = 21 and not bool_or(has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
--     where p.pronamespace = 'public'::regnamespace and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
--       'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo')) as server_only;
-- <<<<<<<<<< end of 0070_booking.sql <<<<<<<<<<

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
  v0070 as (
    select
      exists (select 1 from public.schema_migrations where version = '0070') as recorded,
      (select bool_and(c.relrowsecurity) and count(*) = 2 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('booking_links', 'bookings')) as own_rows_only,
      (select count(*) = 5 and bool_and(coalesce(qual, with_check) like '%auth.uid()%') from pg_policies where schemaname = 'public' and tablename in ('booking_links', 'bookings')) as rules,
      not has_table_privilege('authenticated', 'public.bookings', 'insert, update, delete') and not has_column_privilege('authenticated', 'public.bookings', 'secret', 'select')
        and not has_table_privilege('anon', 'public.booking_links', 'select') and not has_table_privilege('anon', 'public.bookings', 'select') as server_writes_bookings,
      exists (select 1 from pg_trigger t where t.tgrelid = 'public.booking_links'::regclass and t.tgname = 'trg_booking_link_check' and t.tgenabled in ('O', 'A')) as checked,
      (select count(*) = 21 and not bool_or(has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname in ('book_code', 'book_address', 'booking_link_check', 'book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell',
          'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo')) as server_only
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0070 v, jsonb_each(to_jsonb(v)) e) as "0070",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0070 ' || e.key as k from v0070 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
