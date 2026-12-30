-- KANBO CRM: Campaigns' clock. Every minute it asks the `campaigns` function to look what's due, and to go on with what's on its
-- way. (While somebody watches one go out, their page asks as well: this is for all the rest of the time. Without it a scheduled
-- campaign never leaves.) One small request, and none at all until a workspace has Campaigns switched on. Between three and four
-- at night it also clears away who was sent what more than two years ago; what a campaign came to stays. Safe to run again.
--
-- Paste it by itself, and last: after 0063 says yes to everything, and after both functions, campaigns and campaign-events, are
-- there. Never in one paste with a database update, because a change to pg_cron's list makes it read every job again, and an
-- update that fails would take this with it.
-- So this also starts any other job on that list that pg_cron hadn't read yet. If "kanbo-crm" has never run (DEPLOYMENT.md, the
-- CRM's step), it may begin the minute after this: ask first if that isn't wanted.
-- If the scheduler or its secret isn't set up (DEPLOYMENT.md, step 5), it's left out, and the check says so.
do $clock$
begin
  if to_regprocedure('public.mkt_svc_clock_tick(timestamptz)') is null then raise exception 'Run 0063 (Campaigns) first.'; end if;
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regnamespace('net') is null or to_regclass('vault.secrets') is null then
    raise notice 'Campaigns'' every-minute job was left out: pg_cron, pg_net or the Vault is off.';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'kanbo_cron_secret') then
    raise notice 'Campaigns'' every-minute job was left out: the Vault has no kanbo_cron_secret (DEPLOYMENT.md, step 5c).';
    return;
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'kanbo-campaigns';
  perform cron.schedule('kanbo-campaigns', '* * * * *', 'select public.mkt_svc_clock_tick()');
end $clock$;

-- counts something that may not exist here (null when it can't): the check below uses it
create or replace function pg_temp.kanbo_n(q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute q into n;
  return n;
exception when others then
  return null;
end $$;

-- VERIFY
-- select
--   coalesce(pg_temp.kanbo_n('select count(*) from cron.job where jobname = ''kanbo-campaigns'' and active'), 0) = 1 as every_minute_job;
