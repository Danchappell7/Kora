-- ============================================================
-- KANBO — database updates 0068 to 0069 in ONE paste.
-- Made by scripts/bundle-migrations.mjs from: 0068_new_people.sql, 0069_crm_paid.sql.
-- Don't edit this file: change the migration files, then run
--   node scripts/bundle-migrations.mjs 0068 0069
--
-- Paste ALL of it into the Supabase SQL editor and press Run. It runs as one:
-- if anything stops it, nothing has changed. It's safe to run again.
-- The last result is ONE row: every column says true and "not true" says none.
-- ============================================================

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

-- ============================================================
-- CHECK: one row. Every column true, and "not true" = none.
-- ============================================================
with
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
  )
select
  (select bool_and(e.value = 'true'::jsonb) from v0068 v, jsonb_each(to_jsonb(v)) e) as "0068",
  (select bool_and(e.value = 'true'::jsonb) from v0069 v, jsonb_each(to_jsonb(v)) e) as "0069",
  (select coalesce(string_agg(k, ', '), 'none') from (
    select '0068 ' || e.key as k from v0068 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
    union all
    select '0069 ' || e.key as k from v0069 v, jsonb_each(to_jsonb(v)) e where e.value is distinct from 'true'::jsonb
  ) m) as "not true";
