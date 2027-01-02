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
  (select bool_and(e.value = 'true'::jsonb) from v0070 v, jsonb_each(to_jsonb(v)) e) as "0070",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0070 ' || e.key as k from v0070 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
