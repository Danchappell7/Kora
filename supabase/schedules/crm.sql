-- KANBO CRM: its clock. Every minute the `crm` function reads new email and meetings, sends what's due, and carries on
-- the workflows and sequences that were waiting. (While someone has the CRM open it does this by itself: this is for when
-- nobody has.) One job, five small requests: Supabase gives each about two seconds of work, so email, reading mailboxes,
-- what starts a workflow, workflows under way and tidying up never wait for one another. It asks for nothing until a workspace has opened the CRM. Safe to run again. If the scheduler or its secret
-- isn't set up (DEPLOYMENT.md, step 5), it's left out and everything else still works; the check says so.
do $clock$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regnamespace('net') is null or to_regclass('vault.secrets') is null then
    raise notice 'The CRM''s every-minute job was left out: pg_cron, pg_net or the Vault is off.';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'kanbo_cron_secret') then
    raise notice 'The CRM''s every-minute job was left out: the Vault has no kanbo_cron_secret (DEPLOYMENT.md, step 5c).';
    return;
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'kanbo-crm';
  perform cron.schedule('kanbo-crm', '* * * * *', $job$
  select net.http_post(
    url := 'https://htnchiljplrnjkwimgla.supabase.co/functions/v1/crm?action=tick&part=' || part,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'kanbo_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  from unnest(array['email', 'sync', 'workflows', 'runs', 'upkeep']) as part
  where exists (select 1 from public.crm_settings);
  $job$);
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
--   coalesce(pg_temp.kanbo_n('select count(*) from cron.job where jobname = ''kanbo-crm'' and active'), 0) = 1 as every_minute_job;
