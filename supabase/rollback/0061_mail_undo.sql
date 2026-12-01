-- Undo 0061 (Mail in Kanbo). Disconnects every mailbox: their tokens are
-- deleted with the table. Nobody's mail is touched (Kanbo never stored it).
begin;
drop table if exists public.mail_accounts;
delete from public.oauth_states where provider like 'mail:%';
delete from public.schema_migrations where version = '0061';
commit;
