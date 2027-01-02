-- Undo 0070 (booking links). The links stop working at once and go, with the list of who booked. What was booked stays in
-- the calendars it's in, but the guests' own links to move or cancel it stop too.
begin;
set local lock_timeout = '3s';
drop table if exists public.bookings;
do $u$ declare f text; begin
  -- (book_state takes a row of the table, so it goes first)
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('book_state', 'book_page', 'book_taken', 'book_hold', 'book_done', 'book_release', 'book_see', 'book_cancel', 'book_trouble', 'book_tell', 'book_code', 'book_address',
                                'book_forget', 'book_mails', 'book_mailed', 'book_mine', 'book_due', 'book_at', 'book_cals', 'book_photo') loop
    execute format('drop function if exists %s', f);
  end loop;
end $u$;
drop table if exists public.booking_links;
delete from public.activity where kind = 'booking';
drop index if exists public.activity_booking_ref_idx;
drop function if exists public.booking_link_check();
delete from public.schema_migrations where version = '0070';
commit;
