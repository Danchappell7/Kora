-- Undo 0065 (the phone app). Every phone stops getting notices and its widget and buttons stop working, until the
-- file has run again and the app has been opened. Tasks, comments and people's own settings aren't touched.
begin;
drop function if exists public.save_app_device(uuid, text, text, text, text, text, text, boolean);
drop function if exists public.remove_app_device(uuid);
drop function if exists public.app_device_key(uuid);
drop function if exists public.verify_device_key(text);
drop function if exists public.forget_device_key(text);
drop function if exists public.app_devices_to_push(uuid);
drop function if exists public.inbox_unread_for(uuid);
drop function if exists public.save_my_zone(text);
drop function if exists public.session_alive(uuid, uuid);
-- 0050's own version again, without the phones
create or replace function public.api_idempotency_commit(p_key_id uuid, p_idem_key text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  update public.api_idempotency i set committed_at = coalesce(i.committed_at, now())
   where i.key_id = p_key_id and i.idem_key = p_idem_key and i.status = 0
     and (exists (select 1 from public.api_keys k where k.id = p_key_id and k.user_id = auth.uid())
          or exists (select 1 from public.mcp_oauth_grants g where g.id = p_key_id and g.user_id = auth.uid()));
end; $$;
drop table if exists public.app_devices;
drop table if exists public.device_zones;
drop index if exists public.tasks_due_time_idx;
delete from public.schema_migrations where version = '0065';
commit;
