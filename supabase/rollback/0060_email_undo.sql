-- ============================================================
-- KANBO — undo 0060 (email in Kanbo).
--
-- Only if 0060 itself is broken: the everyday switch-off is
--   update public.email_config set enabled = false;
-- This drops 0060's tables (and with them every routing address, every
-- email kept on a task and the inbound log), its functions and its two
-- triggers (one on task_emails, one on workspaces),
-- takes its two tables out of the realtime publication, and forgets 0060 in
-- schema_migrations. It touches nothing else: comments and tasks made from
-- email stay (they're ordinary comments and tasks), and so do Inbox rows and
-- files. Every address people were given stops working at once. Running
-- 0060 again afterwards starts it fresh (switched off until the hello@ test
-- email arrives again). Safe to run again.
-- ============================================================

do $pub$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_emails') then
    alter publication supabase_realtime drop table public.task_emails;
  end if;
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'email_conversations') then
    alter publication supabase_realtime drop table public.email_conversations;
  end if;
end $pub$;

drop trigger if exists trg_task_emails_notice on public.task_emails;
drop trigger if exists trg_email_workspace_since on public.workspaces;

-- the functions first (two of them take a task_emails row)
drop function if exists public.email_status();
drop function if exists public.email_my_settings();
drop function if exists public.email_regenerate_address();
drop function if exists public.email_set_place(uuid, text);
drop function if exists public.email_set_replies(boolean);
drop function if exists public.email_remove_sender(uuid);
drop function if exists public.email_confirm_sender(text);
drop function if exists public.email_business_settings(uuid);
drop function if exists public.email_set_outbound(uuid, boolean);
drop function if exists public.email_task_rights(uuid);
drop function if exists public.email_decide_held(uuid, boolean);
drop function if exists public.email_decide_reply(uuid, boolean);
drop function if exists public.email_delete_message(uuid);
drop function if exists public.email_mark_ready(text);
drop function if exists public.email_resolve(text);
drop function if exists public.email_kanbo_user(text);
drop function if exists public.email_reply_address(uuid, uuid);
drop function if exists public.email_claim_inbound(text, text);
drop function if exists public.email_finish_inbound(text, text, text, text, uuid, uuid, text);
drop function if exists public.email_find_thread_task(uuid, text[]);
drop function if exists public.email_reply_duplicate(uuid, uuid, text);
drop function if exists public.email_record_message(jsonb);
drop function if exists public.email_set_attachments(uuid, uuid[], text[], jsonb);
drop function if exists public.email_take_pending(uuid, uuid);
drop function if exists public.email_prepare_send(uuid, uuid, uuid, text[], text[], text, text, uuid);
drop function if exists public.email_finish_send(uuid, text, boolean, text);
drop function if exists public.email_mark_bounced(text, text, text, boolean, text[]);
drop function if exists public.email_add_sender(uuid, text);
drop function if exists public.email_note_dropped(uuid, text, uuid, text);
drop function if exists public.email_housekeeping();
drop function if exists public.email_cleanup_done(text[]);
drop function if exists public.email_user_can_see_task(uuid, uuid);
drop function if exists public.email_user_can_comment(uuid, uuid);
drop function if exists public.email_send_block(uuid, uuid);
drop function if exists public.email_user_can_add_to(uuid, uuid, text);
drop function if exists public.email_settings_json(uuid);
drop function if exists public.email_business_json(uuid);
drop function if exists public.email_business_since(uuid);
drop function if exists public.email_trg_workspace_since();
drop function if exists public.email_task_token(uuid);
drop function if exists public.email_guard();
drop function if exists public.email_cap(text, integer, integer);
drop function if exists public.email_gone_for_good(uuid);
drop function if exists public.email_person_name(uuid);
drop function if exists public.email_trg_notice();
drop function if exists public.email_new_token();
drop function if exists public.email_domain();
drop function if exists public.email_on();
do $typed$
begin
  if to_regclass('public.task_emails') is not null then
    drop function if exists public.email_send_answer(public.task_emails, boolean);
    drop function if exists public.email_failed_note(public.task_emails, text);
  end if;
end $typed$;
drop function if exists public.email_safe_name(text, text);
drop function if exists public.email_msgid_ok(text);
drop function if exists public.email_addr_ok(text);

drop table if exists public.task_emails;
drop table if exists public.email_tokens;
drop table if exists public.email_conversations;
drop table if exists public.email_senders;
drop table if exists public.email_prefs;
drop table if exists public.email_workspace_settings;
drop table if exists public.email_inbound_log;
drop table if exists public.email_suppressions;
drop table if exists public.email_config;

delete from public.schema_migrations where version = '0060';

-- ============================================================
-- VERIFY (every column should be true):
--
-- select
--   not exists (select 1 from public.schema_migrations where version = '0060')                      as forgotten,
--   to_regclass('public.task_emails') is null and to_regclass('public.email_tokens') is null
--     and to_regclass('public.email_config') is null                                                as tables_gone,
--   not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--                where n.nspname = 'public' and p.proname like 'email\_%')                           as functions_gone,
--   not exists (select 1 from pg_trigger where tgname in ('trg_email_workspace_since', 'trg_task_emails_notice')) as triggers_gone;
-- ============================================================
