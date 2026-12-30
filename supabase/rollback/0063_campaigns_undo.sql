-- Undo 0063 (Campaigns). DELETES, in every workspace, everybody in Campaigns, what each of them agreed to and said no to, every
-- campaign and its report: export first (Campaigns > Contacts > Download, and again for the people who’ve unsubscribed).
-- EVERY LINK IN EVERY EMAIL EVER SENT STOPS WORKING, unsubscribing too, and for good: what signs them is deleted here, and running
-- 0063 again makes a new one. People have to be able to unsubscribe for as long as the emails are in their inboxes, so if anything
-- real has been sent, don't run this: switch Campaigns off in /admin instead, which stops all sending and keeps the links.
-- Whoever said no to everything stays on the CRM's list of people not to email. A no to a brand's newsletters goes with the rest.
-- The CRM and the rest of Kanbo are untouched. Run it before undoing 0062 (the CRM).
-- Pictures: the bucket goes when it's empty. If anyone added one, empty "campaign-images" in Storage first (SQL can't delete stored
-- files), or leave it: it's public, so the pictures in emails that were sent go on showing.
-- At Amazon the sending domains stay as they are: take them away there. The two functions can stay deployed; they find nothing.
-- If it says "canceling statement due to lock timeout" or "deadlock detected", nothing was changed: run it again.
begin;
set local lock_timeout = '2s';

-- the job of every minute (supabase/schedules/campaigns.sql), which would have nothing left to call
do $$
begin
  if to_regclass('cron.job') is not null then execute 'select cron.unschedule(''kanbo-campaigns'') from cron.job j where j.jobname = ''kanbo-campaigns'''; end if;
end $$;

-- Its functions, with its triggers on the CRM's tables and the rule for who may add a picture; the mark on the CRM's settings, which says that it's on;
-- then its tables. All at once or not at all, and let go of while waiting: nobody signing in or saving queues behind this
do $$
declare r record; stop_ timestamptz := clock_timestamp() + interval '5 seconds';
begin
  perform set_config('lock_timeout', '100ms', true);
  loop
    begin
      for r in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\_%' loop
        execute format('drop function if exists %s cascade', r.sig);
      end loop;
      alter table if exists public.crm_settings drop column if exists campaigns;
      for r in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\_%' loop
        execute format('drop table if exists public.%I cascade', r.relname);
      end loop;
      exit;
    exception when lock_not_available then
      if clock_timestamp() > stop_ then raise exception 'canceling statement due to lock timeout' using errcode = '55P03'; end if;
      perform pg_sleep(0.05);
    end;
  end loop;
end $$;
set local lock_timeout = '2s';
do $$
begin
  if not exists (select 1 from storage.objects where bucket_id = 'campaign-images') then delete from storage.buckets where id = 'campaign-images'; end if;
exception when others then
  raise notice 'The empty bucket "campaign-images" is still there: remove it in Storage.';
end $$;

-- closing a workspace, or deleting an account, has eight seconds again, like everything else
alter function public.delete_workspace(uuid) reset statement_timeout;
alter function public.admin_close_workspace(uuid) reset statement_timeout;
alter function public.admin_delete_user(uuid) reset statement_timeout;

delete from public.schema_migrations where version = '0063';
commit;
