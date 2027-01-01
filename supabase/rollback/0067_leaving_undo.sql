-- Undo 0067 (leaving). From now on what stays when somebody deletes their account keeps their name again, and nobody can
-- have their comments and files deleted with it: the website goes back to saying so by itself within a few minutes.
-- What already says "Former member" stays that way, and what was deleted stays deleted. Files that wait to be removed
-- stay in the queue 0047 made, where nothing takes them out any more. Two things stay as 0067 made them, because they
-- were wrong before: a reaction doesn't put a name on somebody else's comment, and a project update whose writer has
-- gone isn't shown as the workspace owner's (status_updates.author_gone).
begin;
set local lock_timeout = '3s';
drop trigger if exists trg_before_user_0067 on auth.users;
drop trigger if exists trg_after_user_0067 on auth.users;
drop trigger if exists trg_audit_leaving on public.audit_events;
drop function if exists public.before_user_delete_0067();
drop function if exists public.after_user_delete_0067();
drop function if exists public.leaving_unnamed();
drop function if exists public.leaving_content_ok(uuid);
drop function if exists public.leaving_content(uuid);
drop function if exists public.leaving_going(uuid);
drop function if exists public.leaving_snapshot(jsonb, uuid, boolean, uuid[]);
drop function if exists public.leaving_say(text, text[]);
drop function if exists public.leaving_namesakes(uuid, text);
drop function if exists public.leaving_names_of(uuid);
drop function if exists public.leaving_names_next(int);
drop function if exists public.leaving_reports();
drop function if exists public.storage_cleanup_next(int);
drop function if exists public.storage_cleanup_done(text, text[], text);
drop function if exists public.storage_in_use(text, text[]);
drop table if exists public.leaving_names;
drop table if exists public.account_leaving;
alter table public.storage_cleanup drop column if exists tried_at;
delete from public.schema_migrations where version = '0067';
commit;
