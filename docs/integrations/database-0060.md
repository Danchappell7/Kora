# Database update 0060: email in Kanbo

Migration file: `supabase/migrations/0060_email.sql` (the commented source). It
needs 0042, 0043, 0046 and 0047, works with or without 0048–0058 (and with 0058's
Project access switch off or on) and with or without 0059, and is safe to run
more than once. The undo is `supabase/rollback/0060_email_undo.sql`. What it's for,
and the owner's steps, are in [email.md](email.md) and DEPLOYMENT.md Step 21.

**Running it changes nothing anyone can see.** It adds nine tables, its own
functions, one trigger on its own table (`trg_task_emails_notice` on
`task_emails`) and one on `public.workspaces` (`trg_email_workspace_since`, which
notes in `email_workspace_settings` when each new business was made). It changes
no existing table, column, policy, trigger or function; the PGlite suite snapshots
every one of them before and after and checks they're identical (the workspaces
trigger is checked on its own). Businesses already there get their day noted
once: their created date, but never before their owner's account was made nor
after now. Everything stays hidden until
`email_config.enabled` and `email_config.ready_at` are both set, and `ready_at`
is set only by a correctly signed email to `hello@reply.kanbo.co.uk`.

## Who reads what

- `task_emails` and `email_conversations`: one SELECT policy each,
  `can_see_task(task_id)`. 0058 redefines `can_see_task` (with `create or
  replace`) to follow the project rank, so these follow Project access whichever
  of 0058 and 0060 runs first, with no code of their own. A task in the bin has no
  row, so its thread is hidden; a restore (same id) brings it back. One exception:
  an emailed reply that couldn't be confirmed (`kind = 'reply'`, `status = 'held'`)
  is readable only by its author until they post it.
- Nobody writes either table directly: every write is one of the functions.
- The other seven tables (`email_config`, `email_workspace_settings`,
  `email_prefs`, `email_tokens`, `email_senders`, `email_inbound_log`,
  `email_suppressions`): RLS on, no policies, no grants. Tokens are never readable
  by a client.

## Functions

Signed in (each checks `can_act()` and the switch): `email_status`,
`email_my_settings`, `email_regenerate_address`, `email_set_place`,
`email_set_replies`, `email_remove_sender`, `email_confirm_sender`,
`email_business_settings`, `email_set_outbound`, `email_task_rights`,
`email_decide_held`, `email_decide_reply`, `email_delete_message`. Their arguments,
answers and error texts are the contract in EMAIL-PLAN §9.2 (and the app's
`src/lib/emailContract.ts`).

Service role only (the edge functions): `email_mark_ready`, `email_resolve`,
`email_kanbo_user`, `email_reply_address`, `email_claim_inbound`,
`email_finish_inbound`, `email_find_thread_task`, `email_reply_duplicate`,
`email_record_message`, `email_set_attachments`, `email_take_pending`,
`email_prepare_send`, `email_finish_send`, `email_mark_bounced`,
`email_add_sender`, `email_note_dropped`, `email_housekeeping`,
`email_cleanup_done`, `email_settings_json`, and the person checks
`email_user_can_see_task`, `email_user_can_comment`, `email_send_block`,
`email_user_can_add_to`. The person checks call 0058's `user_can_see_task` /
`user_project_rank` when they're there and 0043's rule when they aren't; the
check is made on each call, so 0058 arriving later is picked up at once.

The service functions refuse with `email: <code>` (`off`, `business_off`,
`not_allowed`, `not_found`, `busy`, `invalid` (the fields as JSON in the detail),
`suppressed` (the address in the detail), `rate_limited` (seconds in the detail),
`already`, `too_many`); email-send turns them into the contract's answers.

## Notes beyond the contract

- `task_emails.attempt_at` (private, unused by the app): when a send was last
  tried. A `sending` row younger than 2 minutes is `busy`; one older than an hour
  becomes `failed` with an Inbox note (`failure: 'stuck'`).
- `email_prepare_send` also answers `body` (the stored text), so a retry sends
  exactly what was stored, whatever the retry says.
- `email_task_rights` answers `sendBlock: "personal"` for a Personal task the
  caller can see (the contract allows it).

## Switches

- Everything off: `update public.email_config set enabled = false;`
- Only emailing outsiders off: `update public.email_config set outbound_enabled = false;`
- One business: `insert into public.email_workspace_settings (workspace_id, blocked)
  values ('<id>', true) on conflict (workspace_id) do update set blocked = true, outbound_on = false;`
- More mail a day (after a paid Resend plan): `update public.email_config set daily_send_cap = 1000;`

## VERIFY

The select at the end of the file; all eleven columns `true`:
`recorded, config_row, rls_on, threads_readable_only, held_reply_private,
private_tables, rpcs_signed_in_only, service_only, realtime, notice_trigger,
business_since`.
