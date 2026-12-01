# Email in Kanbo

People can work with Kanbo from any email account (Gmail, Outlook, anything):

1. **Forward or BCC an email to your private Kanbo address** and it becomes a task
   in the place you chose in **Settings › Email** (a project you can edit, or
   Personal). The email's text is the task's description; its files come too.
2. **Answer Kanbo's notice emails.** A reply to an email about a task (assigned to
   you, a mention, a comment, an approval) becomes your comment on that task. Only
   your new text is added (the quoted email and your signature are cut).
3. **Email people outside Kanbo from a team task**, once the business's owner has
   switched it on (Settings › Email). The email goes as "Ann Smith via Kanbo", and
   replies come back onto the task, under its **Email** section.

There's no sign-in to Gmail or Outlook: Kanbo never reads anyone's mailbox.

## How it works

- Addresses live at `reply.kanbo.co.uk`, a domain of its own in a **separate
  Resend team ("Kanbo replies")** with its own API key. That key can't read
  Kanbo's sign-in emails or send as `kanbo.co.uk`; the main `RESEND_API_KEY` is
  untouched.
- `task-<code>@reply.kanbo.co.uk`: your private "make a task" address. Only mail
  from your account's address, or an extra address you've confirmed (a link is
  emailed to it; at most 5), makes tasks. Regenerating it stops the old one at once.
- `re-<code>@…`: the Reply-To of a notice, one per task and person, given only to
  people who can comment on the task. Someone else replying through it gets
  nowhere.
- `conv-<code>@…`: one per conversation with people outside Kanbo; the From and
  Reply-To of what's sent.
- `hello@reply.kanbo.co.uk`: only for switching it on (DEPLOYMENT.md Step 21.8).
- Resend calls the **email-inbound** function for each email (checked by its Svix
  signature). It fetches the email from Resend and acts **as the person**, through
  the same code as the Kanbo API, so every rule (who can see and change what, Project
  access, automation rules, webhooks) applies. The app sends with **email-send**.

## Is the sender who they say they are?

Email's From line can be forged. Kanbo trusts it only when Resend says **DMARC
passed, or DKIM passed for the sender's own domain** (Gmail, Outlook and most providers
do this). A DMARC verdict that names a domain counts only for that From domain. A bare
"DKIM passed" only says some valid signature was found, from any domain (a forger
signs with their own), so it counts only when the message has one DKIM signature, the
From domain's (or several, every one the From domain's, with a verdict for each); a
signature with no `d=` domain, or two, is nobody's. A message with two From headers is
never trusted. Mail whose DMARC fails is never trusted, whatever DKIM says. Otherwise:

- to your `task-` address: the task goes to **Personal**, without its files;
- a reply to a notice: it **waits in your Inbox** until you press **Post**;
- in a conversation: it shows with "couldn't confirm the sender", and adds nobody.

Mail that fails DMARC outright is dropped (to your addresses) or held (in a
conversation). Strangers writing to a conversation are held for 14 days; anyone
who can comment on the task can accept or delete it (their files arrive only once
it's accepted); held mail from a Kanbo account's address isn't shown as that person.
Out-of-office replies, bounces and mailing lists never post anything.

Someone's own `task-` and `re-` addresses are private: they're left out of the To
and Cc kept on a task, and shown as "[a Kanbo address]" in the text of a forwarded
email, so nobody else who can see the task (a guest included) can read them.

## Limits

- Per person: 15 forwarded tasks per 10 minutes and 50 a day; 60 emailed comments
  an hour and 10 a day on one task.
- Emailing outsiders: per person 10 per 10 minutes and 40 a day, and at most 20 new
  addresses a day; per business 150 a day; per conversation 30 a day; the whole of
  Kanbo `email_config.daily_send_cap` a day (90 to start: under the new Resend team's
  free plan). At most 10 recipients per email; text only, no attachments.
- Text: 20 000 characters into a description, 10 000 into a comment. Files: 10 per
  email, 10 MB each, 25 MB per email, 50 MB a day per conversation; programs,
  scripts, web pages and archives are refused, double extensions included.
- An address that bounces for good, or someone who marks Kanbo's email as spam, is
  never emailed again. A bounce or a spam complaint suppresses only the addresses
  Resend names as bounced or complaining, and only if the email went to them (when it
  names nobody, the email's only recipient, if it had just one), never every
  recipient of an email. Retrying a failed email
  checks its people again: someone who left, lost the task or complained since stops it.
- Mail in, per hour, smallest first: 50 to any one address; 200 across all of one
  person's `task-` and `re-` addresses; 400 across all of one business's conversation
  addresses; then 2 000 across Kanbo (past that Resend is asked to retry). Mail past
  one of the first three is dropped without counting toward the next: its person gets
  an Inbox note ("too_many", at most 3 a day), or for a conversation address a log
  row (at most 20 an hour). Mail to an address that doesn't exist, or to an old
  `task-` address someone replaced, counts toward none of them (an old address leaves
  its person an Inbox note, at most 3 a day). So one leaked address, or one account's
  many, can't hold up everyone's mail.
- A business can switch emailing outsiders on 7 days after it was made. Kanbo notes
  that day itself (`email_workspace_settings.first_seen_at`); the business's own
  created date doesn't count on its own, because its owner can change it. A business
  that was there before 0060 counts from its created date, but never from before its
  owner's account was made.

## Owner steps

DEPLOYMENT.md **Step 21** has the whole set-up (the Resend team, the GoDaddy records,
the webhook, the one Terminal paste, database update 0060, the hello@ test). Until
the test email to hello@ arrives nothing changes for anyone, and emailing outsiders
stays off in every business until its owner switches it on.

## Switching it off

In the SQL editor (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>):

- everything: `update public.email_config set enabled = false;` (`true` to switch back on).
  Notices lose their Reply-To at once, the app hides everything, and incoming mail
  is only logged.
- only emailing outsiders: `update public.email_config set outbound_enabled = false;`
- one business: `insert into public.email_workspace_settings (workspace_id, blocked) values ('<business id>', true) on conflict (workspace_id) do update set blocked = true, outbound_on = false;`
- full removal: `supabase/rollback/0060_email_undo.sql` (see database-0060.md).

Mail that arrived while everything was off is listed by

```sql
select created_at, address, from_address from public.email_inbound_log where reason = 'off' order by created_at desc;
```

(ask the sender to send it again).

## Troubleshooting

- **Settings › Email doesn't show:** `select enabled, ready_at from public.email_config;`.
  `ready_at` empty: the hello@ test hasn't arrived. Check the webhook in the Kanbo
  replies team (Resend › Webhooks: deliveries and their answers) and the
  email-inbound logs in Supabase.
- **The webhook answers 401:** the signing secret saved in Supabase isn't the
  webhook's. Run the Terminal paste in Step 21.6 again.
- **It answers 503:** `RESEND_WEBHOOK_SECRET` isn't set, or Kanbo's hourly cap was
  reached (Resend retries).
- **A forwarded email made no task:** `select status, reason from public.email_inbound_log order by created_at desc limit 20;`
  `not_your_address`: it came from an address that isn't yours (add it in
  Settings › Email); `unconfirmed`: its DMARC failed; `too_many`: a limit (a
  forwarded email that never reached the log was past an hourly one: the person's
  Inbox note says so).
  If genuine mail from someone's own provider keeps landing unconfirmed (in
  Personal, or waiting to be posted), look at `auth` on its row in
  `public.task_emails`: their domain may have no DMARC record, and Resend may not be
  giving the headers as a list (see `emailIn/trust.ts`).
  The person also gets an Inbox note.
- **Notices have no Reply-To:** the person switched replies off, can't comment on
  the task, or email is off. A notify function started before 0060 was run keeps
  sending without one until Supabase restarts it (minutes).
