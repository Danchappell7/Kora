-- Undo 0070 (booking links). The links stop working at once and go, with the list of who booked. What was booked stays in
-- the calendars it's in, but the guests' own links to move or cancel it stop too.
begin;
set local lock_timeout = '3s';
drop trigger if exists trg_book_account on public.calendar_connections;
drop trigger if exists trg_book_account_goes on public.calendar_connections;
drop table if exists public.bookings;
do $u$ declare f text; begin
  -- (book_state takes a row of the table, so it goes first)
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell', 'book_code', 'book_address',
                                'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo',
                                'book_busy', 'book_lost', 'book_account', 'book_live', 'book_open', 'book_when', 'book_unsure', 'book_holds', 'book_stays', 'book_leave', 'book_account_goes', 'book_go', 'book_keep', 'book_follow') loop
    execute format('drop function if exists %s', f);
  end loop;
end $u$;
drop table if exists public.booking_links;
delete from public.activity where kind = 'booking';
drop index if exists public.activity_booking_ref_idx;
drop function if exists public.booking_link_check();
-- the Inbox's count, as 0065 has it
do $inbox$ begin
  if to_regprocedure('public.inbox_unread_for(uuid)') is null then return; end if;
  execute $old$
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
                  when a.kind in ('integration', 'email_dropped') then true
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
$old$;
  -- (0069 has a word in it too: what's in a closed CRM isn't counted)
  if to_regprocedure('public.paid_crm_attach()') is not null then perform public.paid_crm_attach(); end if;
end $inbox$;
delete from public.schema_migrations where version = '0070';
commit;
