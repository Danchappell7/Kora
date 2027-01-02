-- Undo 0069 (the CRM is the paid part). Every team has the CRM again and there's no switch any more; who it was opened for, who
-- asked and the notes go. A team that was closed comes back as it does when it's opened in /admin: what fell due meanwhile
-- doesn't go out in one rush. Nothing in any CRM is deleted. Running it twice is fine.
begin;
set local lock_timeout = '3s';
do $u$ declare x record; said text; f text; v text; begin
  if to_regprocedure('public.paid_crm_wake_all()') is not null then
    if to_regclass('public.crm_objects') is not null then perform public.paid_crm_wake_all(); end if;      -- (none: 0062 was undone first)
    -- what it changed in earlier updates, as their own files left it
    for x in select * from public.paid_crm_places() loop
      continue when public.paid_crm_place_ok(x.fn, x.becomes) is distinct from true;
      said := pg_get_functiondef(to_regprocedure('public.' || x.fn));
      execute replace(said, x.becomes, x.was);
    end loop;
  end if;
  if to_regprocedure('public.crm_role_of(uuid,uuid)') is not null then
    said := pg_get_functiondef('public.crm_role_of(uuid,uuid)'::regprocedure);
    if position('public.crm_is_open(p_ws)' in said) > 0 then execute regexp_replace(said, '\n\s*and public\.crm_is_open\(p_ws\)', ''); end if;
  end if;
  for v in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and c.relname ~ '^paid_(crm|mkt)_' order by c.relname = 'paid_crm_open' loop
    execute format('drop view public.%I', v);                                       -- (the one the others look in goes last)
  end loop;
  foreach v in array array['crm_outbox', 'crm_workflow_runs'] loop if to_regclass('public.' || v) is not null then execute format('drop trigger if exists paid_crm_claim on public.%I', v); end if; end loop;
  -- (the worker does without these two: then it's as it was before 0069)
  alter table if exists public.crm_settings drop column if exists reopened_at;
  alter table if exists public.crm_mailboxes drop column if exists unread_since;
  drop table if exists public.paid_crm_teams, public.paid_crm;
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'paid\_crm\_%' or p.proname in ('my_crm', 'crm_ask', 'crm_is_open', 'crm_team_role', 'admin_crm', 'admin_crm_paid', 'admin_crm_team')) loop
    execute format('drop function %s', f);
  end loop;
end $u$;
delete from public.schema_migrations where version = '0069';
commit;
