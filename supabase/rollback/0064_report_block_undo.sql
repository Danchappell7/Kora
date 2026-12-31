-- Undo 0064 (Report and block). Every report and every block goes with it, and so does the record of who agreed to
-- which Terms and when: keep a copy of those first if they may be asked for. People's comments, files and tasks
-- aren't touched.
begin;
drop policy if exists "owners and admins remove comments" on public.comments;
drop policy if exists "owners and admins remove attachments" on public.attachments;
drop policy if exists "owners and admins remove task-files" on storage.objects;
drop trigger if exists trg_a_comment_by on public.comments;
drop trigger if exists trg_comment_removed_by on public.comments;
drop trigger if exists trg_file_removed_by on public.attachments;
drop trigger if exists trg_blocked_activity on public.activity;
drop trigger if exists trg_blocked_queue on public.notify_queue;
drop trigger if exists trg_profile_agreed on public.profiles;
do $crm$ begin
  if to_regclass('public.crm_notices') is not null then drop trigger if exists crm_b_blocked on public.crm_notices; end if;
end $crm$;
drop function if exists public.report_content(text, uuid, text, text, boolean, uuid, text);
drop function if exists public.workspace_reports(uuid);
drop function if exists public.workspace_report_done(uuid, boolean);
drop function if exists public.admin_reports();
drop function if exists public.admin_report_done(uuid, boolean);
drop function if exists public.agree_to(text, text);
drop function if exists public.rb_there(text, uuid);
drop function if exists public.rb_tell(uuid);
drop function if exists public.rb_mail(uuid, uuid, text, text[], text, text);
drop table if exists public.content_reports;
drop table if exists public.user_blocks;
drop function if exists public.rb_comment_by();
drop function if exists public.rb_activity_gate();
drop function if exists public.rb_queue_gate();
drop function if exists public.rb_block_made();
drop function if exists public.rb_crm_notice_gate();
drop function if exists public.rb_removed_by();
drop function if exists public.rb_agreed_guard();
drop function if exists public.has_blocked(uuid, uuid);
alter table public.profiles drop column if exists terms_version, drop column if exists terms_accepted_at,
  drop column if exists ai_consent_version, drop column if exists ai_consent_at;
delete from public.activity where kind = 'report';
delete from public.notify_queue where event_key like 'report:%' and sent_at is null;
delete from public.schema_migrations where version = '0064';
commit;
