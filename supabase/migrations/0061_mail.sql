-- ============================================================
-- KANBO — Mail in Kanbo (2026-12-01).
--
-- Your own mailboxes (Gmail now, Outlook next) inside Kanbo: a Mail page
-- with your views, threads, reading pane, reply and compose.
--
-- Kanbo never stores your mail. The `mail` edge function reads the mailbox
-- from Google each time you open it, with the account's token. This file adds
-- only where those tokens live:
--
--   mail_accounts: one row per connected mailbox (person, provider, address,
--     tokens). Row-level security is ON with NO policies, and anon /
--     authenticated have no rights on it: only the `mail` function
--     (service role) reads or writes it, so tokens never reach a browser.
--     The same rule as calendar_connections (0011).
--
-- It changes no existing table, column, policy or function. Safe to run
-- twice. Undo: supabase/rollback/0061_mail_undo.sql.
-- ============================================================

begin;

do $$
begin
  if to_regclass('public.schema_migrations') is null then
    raise exception 'Run Kanbo''s earlier database updates first (0042 adds schema_migrations).';
  end if;
end $$;

create table if not exists public.mail_accounts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  provider      text not null check (provider in ('google', 'microsoft')),
  account_email text not null check (length(btrim(account_email)) between 3 and 320),
  access_token  text not null,
  refresh_token text,
  expires_at    timestamptz,
  scope         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- one row per mailbox: the same address connected again refreshes its tokens
create unique index if not exists mail_accounts_one_per_address
  on public.mail_accounts (user_id, provider, lower(btrim(account_email)));

alter table public.mail_accounts enable row level security;
-- intentionally NO policies: service role only
revoke all on table public.mail_accounts from anon, authenticated;

insert into public.schema_migrations (version) values ('0061') on conflict (version) do nothing;

commit;

-- VERIFY (paste on its own; every column should be true):
-- select
--   exists (select 1 from public.schema_migrations where version = '0061')                    as recorded,
--   (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
--     where n.nspname = 'public' and c.relname = 'mail_accounts')                              as rls_on,
--   not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_accounts') as no_policies,
--   not has_table_privilege('anon', 'public.mail_accounts', 'select,insert,update,delete')
--     and not has_table_privilege('authenticated', 'public.mail_accounts', 'select,insert,update,delete') as service_only,
--   exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'mail_accounts_one_per_address') as one_per_address;
