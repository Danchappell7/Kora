# Deploying Kanbo

This is the checklist for putting Kanbo live for whole teams. Work through the
**Rollout runbook** from top to bottom. Each step has a link that opens the
right page, and any SQL or Terminal command is in its own box so you can copy
it in one go.

- **Supabase project:** `htnchiljplrnjkwimgla`
- **App:** <https://www.kanbo.co.uk>
- **Time needed:** about 45 minutes, plus a quick test the next morning (step 5),
  and about 20 minutes for the integrations (step 11).

Everything below fails safe. If a step hasn't been done yet, that feature
stays switched off; nothing else breaks. For example, until migration 0042 has
run, the new limits are simply skipped, and if an email can't be sent through
Resend, password reset uses Supabase's own email instead.

---

## Before you start

1. **The new app must be live.** Make sure the latest `main` shows **Ready** on
   Vercel: <https://vercel.com/danchappell7-gmailcoms-projects/kora/deployments>.
   The new emails link to a "Set your password" page that only exists in the
   new app. To check it, open
   <https://www.kanbo.co.uk/?token_hash=test&type=recovery>. You should see
   Kanbo's set-password screen, not the normal home page. (If you press
   Continue it will say the link isn't valid. That's expected for this test.)
2. **Create a Supabase access token** for the Terminal commands at
   <https://supabase.com/dashboard/account/tokens> (**Generate new token**,
   name it "Kanbo deploy"). Wherever a command below says `<token>`, paste
   this token instead. Treat it like a password.
3. **Open Terminal in the project folder** and fetch the latest code:

```bash
cd ~/Downloads/kora-app && git pull
```

---

## Rollout runbook

### Step 1: Back up the database

1. **Be on the Pro plan.** The Free plan pauses the project when it's quiet
   (that's what took Kanbo offline on 29 September) and has no backups. You
   can upgrade here: <https://supabase.com/dashboard/org/_/billing>
2. **Confirm there's a recent backup:**
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/database/backups/scheduled>.
   You should see one dated today or yesterday. If you've only just upgraded,
   wait for the first daily backup to appear before carrying on.

### Step 2: Check migrations 0036–0041 are applied

As of 30 September these are all live, so this is just a check. Open the SQL
editor at <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>,
paste the query below and press **Run**. Every row should say `ok`.

```sql
select check_name, case when ok then 'ok' else 'MISSING' end as status
from (values
  ('0036 recurrence options', exists (select 1 from pg_constraint where conname = 'tasks_recurrence_check' and pg_get_constraintdef(oid) like '%weekdays%')),
  ('0037 notification settings', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'notify_prefs')),
  ('0038 task history', to_regclass('public.task_events') is not null),
  ('0039 project archive', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'projects' and column_name = 'archived_at')),
  ('0040 comment threads', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name = 'parent_id')),
  ('0041 security hardening', to_regclass('public.approved_domains') is not null
                              and to_regprocedure('public.can_act()') is not null
                              and exists (select 1 from pg_trigger where tgname = 'trg_before_user_delete'))
) as t(check_name, ok);
```

If a row says `MISSING`, open that file in `supabase/migrations/`, copy the
whole file into a new SQL editor tab and press **Run**. They're all safe to
re-run, **except `0026_access_requests.sql`. Never re-run 0026 as it is**,
because it would approve everyone who is waiting.

### Step 3: Email sending and secrets

**3a. Check the sending domain in Resend.** Open <https://resend.com/domains>.
`kanbo.co.uk` should say **Verified**. If it doesn't, Resend will only deliver
to your own address, and colleagues will never get invite or reset emails.
Add the DNS records Resend shows at GoDaddy, then wait for it to verify.

**3b. Generate a cron secret.** This is a long random password that only the
daily reminder job knows. Run the command below and copy what it prints. You'll
paste it twice: once in 3c and once in step 5.

```bash
openssl rand -hex 32
```

**3c. Set the secrets.** Go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>,
choose **Add new secret** for each row, then **Save**. Some may already be
there. If so, just check the value.

| Name | Value | Notes |
|---|---|---|
| `RESEND_API_KEY` | `re_…` from <https://resend.com/api-keys> | Probably already set |
| `REMINDER_FROM` | `Kanbo <no-reply@kanbo.co.uk>` | Must use the verified domain from 3a |
| `APP_URL` | `https://www.kanbo.co.uk` | No slash at the end |
| `ANTHROPIC_API_KEY` | `sk-ant-…` from <https://console.anthropic.com/settings/keys> | Powers the AI features. Do Step 30 before you add it: see "The Terms, the AI and old versions of the phone app" below |
| `CRON_SECRET` | the string from 3b | **New.** Guards the daily reminder email |
| `ADMIN_NOTIFY_EMAIL` | e.g. `danchappell7@gmail.com` | Optional. Who gets "new access request" emails. Every platform admin gets them anyway; separate several addresses with commas |
| `AI_DAILY_LIMIT` | `200` | Optional. AI requests per person per day (UK time). Default 200 |
| `APPLE_SIGNIN_KEY` | the key's ID, a dot, and the `.p8` file as base64 | Optional. For Sign in with Apple; Step 28 makes it for you |

You don't need to set `SUPABASE_URL` or the Supabase keys. Supabase adds
those automatically.

### Step 4: Deploy the edge functions

Run each command below in Terminal, one at a time, replacing `<token>` with
the token from "Before you start". Each one ends with **Deployed Function**.
The flags matter: `--no-verify-jwt` goes **only** on `request-access`,
`reset-password`, `daily-reminders` and `calendar`, the functions that are
called without a signed-in user. The same settings are recorded in
`supabase/config.toml`.

`invite-member` is new. It emails people when a team owner or admin invites
them.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy invite-member --project-ref htnchiljplrnjkwimgla
```

`ai-assist` now has per-person daily limits and blocks unapproved or
suspended accounts.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy ai-assist --project-ref htnchiljplrnjkwimgla
```

`approve-access` handles admin approvals. It now sends link-scanner-safe
"set your password" emails.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy approve-access --project-ref htnchiljplrnjkwimgla
```

`notify` sends assignment, mention and comment emails.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy notify --project-ref htnchiljplrnjkwimgla
```

`delete-account` is redeployed so the live copy matches the code.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy delete-account --no-verify-jwt --project-ref htnchiljplrnjkwimgla
```

`request-access` backs the public "request early access" form, so it runs
**without** a JWT check.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy request-access --project-ref htnchiljplrnjkwimgla --no-verify-jwt
```

`reset-password` backs the public "Forgot password?" form, so it also runs
**without** a JWT check.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy reset-password --project-ref htnchiljplrnjkwimgla --no-verify-jwt
```

`daily-reminders` is called by the scheduled job using `CRON_SECRET`, so it
runs **without** a JWT check.

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy daily-reminders --project-ref htnchiljplrnjkwimgla --no-verify-jwt
```

Only deploy `calendar` if you've set up Google or Microsoft calendar
connections (see `CALENDAR_SETUP.md`). It also runs **without** a JWT check.
It works with the app as it is today: connecting a calendar behaves exactly as
before. It also has a safer way to finish connecting, which the app will start
using in a later update (see **Calendar sync** under Reference).

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy calendar --project-ref htnchiljplrnjkwimgla --no-verify-jwt
```

To check it worked, open
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions>. Each
function above should show an update from a few minutes ago. Then run this
command. It should print `401`, which means strangers can't trigger the
reminder emails:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://htnchiljplrnjkwimgla.supabase.co/functions/v1/daily-reminders
```

### Step 5: Schedule the daily reminder email

Do each part in the SQL editor
(<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>). Paste
one box, press **Run**, then do the next.

**5a. Switch on the scheduler.** These are safe to run even if they're already
on. (You can also do this at
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/database/extensions>
by switching on `pg_cron` and `pg_net`.)

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
```

**5b. Remove any old reminder job.** An old job doesn't send the secret, so it
would now fail every day.

```sql
select cron.unschedule(jobid) from cron.job where command ilike '%daily-reminders%';
```

> **After 0048 (Step 14):** this also removes the notification drain and the
> daily digest, which call `daily-reminders` too. If you ever run 5b again,
> run Step 14's schedule box again straight afterwards.

**5c. Store the cron secret in the Vault.** Replace
`PASTE-THE-CRON-SECRET-HERE` with the string from step 3b, keeping the quotes.

```sql
delete from vault.secrets where name = 'kanbo_cron_secret';
select vault.create_secret('PASTE-THE-CRON-SECRET-HERE', 'kanbo_cron_secret', 'x-cron-secret header for the daily-reminders function');
```

**5d. Schedule the job.** The scheduler runs on UTC, so `30 6 * * *` means
07:30 in UK summer time and 06:30 in winter. Use `30 7 * * *` if you'd rather
send at 07:30 during the winter.

```sql
select cron.schedule(
  'kanbo-daily-reminders',
  '30 6 * * *',
  $$
  select net.http_post(
    url := 'https://htnchiljplrnjkwimgla.supabase.co/functions/v1/daily-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'kanbo_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
```

**5e. Check it the morning after.** Run the query below. The latest `status`
should be `succeeded`. You can also see the job at
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/integrations/cron/jobs>.

```sql
select start_time, status, return_message
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'kanbo-daily-reminders')
order by start_time desc limit 5;
```

Then open the function's logs at
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/daily-reminders/logs>.
A good run returns something like `{"sent":12,"skipped":1,"failed":0,…}`. A
`401` means the Vault secret and the `CRON_SECRET` secret don't match. Redo 5c
with the exact same string. (If you haven't kept it, make a new one: 3b, 3c, then 5c.)

### Step 6: Run migration 0042

In a new SQL editor tab
(<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>), paste
the whole of `supabase/migrations/0042_rollout_hardening.sql` and press
**Run**. It's safe to re-run. It adds:

- the tables the functions use for limits: one reset or request email per
  address per minute, the daily AI allowance, and one reminder email per
  person per day
- the remaining security fixes

### Step 7: Turn on "Confirm email"

Do these parts **in this order**. Without 7a, confirmation emails never
arrive and new people can't get in.

**7a. Send Supabase's own emails through Resend (custom SMTP).** Go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/smtp>,
switch on **Enable custom SMTP** and fill in:

| Field | Value |
|---|---|
| Sender email | `no-reply@kanbo.co.uk` |
| Sender name | `Kanbo` |
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | a Resend API key. Create one called "Supabase SMTP" at <https://resend.com/api-keys> |

**7b. Raise the sign-in limits for shared office networks.** A whole office
often shares one internet address, so on Monday morning everyone can look like
the same person. Go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/rate-limits>
and set:

| Setting | Value |
|---|---|
| Emails sent per hour | `100` |
| Sign-ups and sign-ins (per 5 min, per IP) | `150` |
| Token verifications (per 5 min, per IP) | `150` |
| Token refreshes (per 5 min, per IP) | `1800` |

**7c. Make email links last 24 hours.** Go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/providers>,
open **Email** and set **Email OTP Expiration** to `86400`. This is the longest
Supabase allows. If someone's link does expire, **Sign in → Forgot password?**
sends them a fresh one.

**7d. Make Supabase's own emails safe from link scanners (recommended).**
Company email filters such as Microsoft Safe Links open links before the person
does, which uses up one-time links. Kanbo's own emails already avoid this. To
make Supabase's built-in emails do the same, go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/templates>
and replace the message body of these three templates. Do **Confirm signup**
before 7e: once "Confirm email" is on, it's the email every new colleague
gets, and without this change their company's mail filter can use up the
link before they click it.

For **Confirm signup**:

```html
<h2>Confirm your email for Kanbo</h2>
<p>Press the button below to confirm your email address and finish signing up.</p>
<p><a href="{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=email">Confirm your email</a></p>
<p>If you didn't sign up for Kanbo, you can ignore this email.</p>
```

For **Reset password**:

```html
<h2>Reset your Kanbo password</h2>
<p>Press the button below to choose a new password. You'll be signed straight in.</p>
<p><a href="{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=recovery">Set a new password</a></p>
<p>If you didn't ask for this, you can ignore this email. Your password won't change.</p>
```

For **Invite user**, which is only used if you invite someone from the
Supabase dashboard:

```html
<h2>You've been invited to Kanbo</h2>
<p>Accept the invite, choose a password and you'll go straight in.</p>
<p><a href="{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=invite">Accept invite &amp; set password</a></p>
```

While you're in Authentication, open **URL Configuration** at
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/url-configuration>.
**Site URL** should be `https://www.kanbo.co.uk`, and **Redirect URLs** should
include `https://www.kanbo.co.uk/**` and `https://kanbo.co.uk/**`.

**7e. Turn it on.** Go to
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/providers>,
open **Email**, switch on **Confirm email** and press **Save**. Then sign up
with a spare address. You should get a confirmation email within a minute, and
the sign-up screen should tell you to check your inbox.

### Step 8: Approve your company's email domain

Anyone who signs up with an approved domain gets in straight away, with no
waiting for approval.

The easiest way: go to <https://www.kanbo.co.uk/admin>, open **Approved
domains** and add your company's domain (for example `yourcompany.co.uk`).

Or use the SQL editor. Change the domain first:

```sql
insert into public.approved_domains (domain) values ('yourcompany.co.uk') on conflict (domain) do nothing;
```

Then let in anyone from those domains who signed up earlier and is still
waiting:

```sql
update public.profiles set approved = true
where approved = false and not suspended
  and split_part(lower(email), '@', 2) in (select domain from public.approved_domains);
```

### Step 9: Final check

Paste this into the SQL editor and press **Run**. Every row should say `ok`.
Anything else tells you which step to revisit.

```sql
create or replace function pg_temp.kanbo_n(q text) returns bigint language plpgsql as $f$
declare r bigint;
begin
  execute q into r;
  return r;
exception when others then
  return null;  -- table / schema not there yet
end $f$;

select check_name,
       case when ok then 'ok' else 'CHECK: ' || fix end as status,
       detail
from (values
  ('Migrations 0036–0041',
     to_regclass('public.approved_domains') is not null and to_regclass('public.task_events') is not null,
     'step 2', ''),
  ('Migration 0042 recorded',
     coalesce(pg_temp.kanbo_n('select count(*) from public.schema_migrations where version = ''0042''') > 0, false),
     'step 6', ''),
  ('Throttle table (rate_limits)',
     pg_temp.kanbo_n('select count(*) from public.rate_limits') is not null,
     'step 6', coalesce(pg_temp.kanbo_n('select count(*) from public.rate_limits')::text || ' rows', '')),
  ('AI allowance table (ai_usage)',
     pg_temp.kanbo_n('select count(*) from public.ai_usage') is not null,
     'step 6', coalesce(pg_temp.kanbo_n('select coalesce(sum(calls),0) from public.ai_usage where day = current_date')::text || ' AI calls today', '')),
  ('Team tags (tags.workspace_id)',
     exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tags' and column_name = 'workspace_id'),
     'step 6', ''),
  ('Daily reminder job scheduled',
     coalesce(pg_temp.kanbo_n('select count(*) from cron.job where jobname = ''kanbo-daily-reminders'' and active') = 1, false),
     'step 5d', ''),
  ('No old reminder jobs left',
     coalesce(pg_temp.kanbo_n('select count(*) from cron.job where command ilike ''%daily-reminders%'' and jobname is distinct from ''kanbo-daily-reminders''') = 0, true),
     'step 5b', ''),
  ('Cron secret stored in Vault',
     coalesce(pg_temp.kanbo_n('select count(*) from vault.decrypted_secrets where name = ''kanbo_cron_secret'' and length(decrypted_secret) >= 32') = 1, false),
     'step 5c', ''),
  ('Approved company domains',
     (select count(*) from public.approved_domains) > 0,
     'step 8', (select string_agg(domain, ', ') from public.approved_domains)),
  ('Nobody on an approved domain stuck waiting',
     not exists (select 1 from public.profiles p where p.approved = false and not p.suspended
                   and split_part(lower(p.email), '@', 2) in (select domain from public.approved_domains)),
     'step 8 (second query)', ''),
  ('Platform admins (get access-request emails)',
     exists (select 1 from public.profiles where is_admin and not suspended),
     'mark an admin in /admin', (select string_agg(email, ', ') from public.profiles where is_admin and not suspended))
) as t(check_name, ok, fix, detail);
```

The secrets, the SMTP settings and the "Confirm email" switch can't be seen
from SQL. Step 10 tests those.

### Step 10: Five-minute smoke test

1. **Invite:** in Kanbo, go to **Team → Invite** and invite a personal email
   address. An email titled "*Your name* invited you to *workspace name* on
   Kanbo" should arrive. Its button should open the set-password screen, and after choosing
   a password you should land in the workspace.
2. **Password reset:** sign out, then choose **Sign in → Forgot password?**.
   One email should arrive and its link should work. Press the send button
   twice quickly: you should still get only one email.
3. **Request access:** signed out, use the landing page's request form with
   another address. The admins should receive "New early-access request".
4. **Sign up on your company domain:** in a private window, sign up with an
   address on a domain from step 8. A "Confirm your email" email should
   arrive. Its button should open Kanbo with a **Continue** button, and after
   pressing it you should be signed straight in, with no waiting for approval.
5. **AI:** go to **Analytics**, type a question in the **Ask Kanbo** box and
   press **Ask**. You should get an answer. The next day,
   `select * from public.ai_usage order by day desc limit 10;` shows usage per
   person.
6. If anything misbehaves, the function's logs say why:
   `https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/<function-name>/logs`
   (for example `…/functions/invite-member/logs`).

### Step 11: Integrations (database updates 0043 and 0044)

Slack, the calendar feed, push notifications and the installable app, public
request forms, team templates and plans that follow you. Each one stays
switched off (or says it isn't switched on yet) until its part below is done,
so you can do them in any order and nothing else breaks meanwhile. Team
templates need nothing.

The details, checks and troubleshooting for each are in
`docs/integrations/`: [database-0043.md](docs/integrations/database-0043.md),
[database-0044.md](docs/integrations/database-0044.md),
[slack.md](docs/integrations/slack.md),
[calendar-feed.md](docs/integrations/calendar-feed.md),
[push.md](docs/integrations/push.md),
[public-forms.md](docs/integrations/public-forms.md) and
[plans-and-templates.md](docs/integrations/plans-and-templates.md).

**11a. Run 0043, then 0044.** In a new SQL editor tab
(<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>), paste
the whole of `supabase/migrations/0043_integrations_push_forms_plans.sql` and
press **Run**, then the same for `0044_push_device_cap.sql`. Both are safe to
re-run. Check them with the queries in database-0043.md and database-0044.md
(every column `true`).

**11b. Push keys (once).** Make a VAPID key pair and give it to the edge
functions, without the private key ever appearing on screen. This writes the
pair to `~/.kanbo-vapid.env` (readable only by you; never put it in the
`kora-app` folder), sets the three secrets, and copies the **public** key to
the clipboard for 11c. Run it again later and it reuses the same pair.

```bash
read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && N="$(command -v node || echo "$HOME/.kora-tools/node-v20.18.1-darwin-arm64/bin/node")" && F="$HOME/.kanbo-vapid.env" && { [ -f "$F" ] || KANBO_VAPID_FILE="$F" "$N" -e 'const c=require("crypto"),fs=require("fs"),f=process.env.KANBO_VAPID_FILE;const j=c.generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"});const pub=Buffer.concat([Buffer.from([4]),Buffer.from(j.x,"base64url"),Buffer.from(j.y,"base64url")]).toString("base64url");fs.writeFileSync(f,"VAPID_PUBLIC_KEY="+pub+"\nVAPID_PRIVATE_KEY="+j.d+"\nVAPID_SUBJECT=mailto:hello@kanbo.co.uk\n",{mode:0o600,flag:"wx"});console.log("Made a new key pair (kept in "+f+")")'; } && supabase secrets set --env-file "$F" --project-ref htnchiljplrnjkwimgla && grep '^VAPID_PUBLIC_KEY=' "$F" | cut -d= -f2- | tr -d '\n' | pbcopy && echo "Push keys set. The PUBLIC key is on your clipboard."; unset SUPABASE_ACCESS_TOKEN
```

**11c. The public key in Vercel.** At
<https://vercel.com/danchappell7-gmailcoms-projects/kora/settings/environment-variables>
add `VITE_VAPID_PUBLIC_KEY`, paste the public key from 11b as its value, tick
Production and Preview, and **Save**. The next deploy builds it in. (To copy
it again: `grep '^VAPID_PUBLIC_KEY=' ~/.kanbo-vapid.env | cut -d= -f2- | tr -d '\n' | pbcopy`.)

**11d. Deploy the functions.** Four are new and two changed. `slack-post` and
`notify` keep the JWT check; `slack-standup` (pg_cron), `ics-feed` (calendar
apps), `public-form` (signed-out visitors) and `daily-reminders` (pg_cron)
run without it, as `supabase/config.toml` records. From the project folder,
once the new code is in it:

```bash
read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && { [ -f supabase/functions/slack-post/index.ts ] || { echo "The new code isn't in this folder yet."; false; }; } && R=htnchiljplrnjkwimgla && supabase functions deploy slack-post --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy slack-standup --no-verify-jwt --project-ref $R --use-api && supabase functions deploy ics-feed --no-verify-jwt --project-ref $R --use-api && supabase functions deploy public-form --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && echo "All six functions deployed."; unset SUPABASE_ACCESS_TOKEN
```

Then check they answer: `ics-feed` should say `204`, `public-form`
`{"ok":true}` and `slack-standup` `401` (strangers can't trigger it):

```bash
curl -s -o /dev/null -w "ics-feed: %{http_code}\n" "https://htnchiljplrnjkwimgla.supabase.co/functions/v1/ics-feed?ping=1"; curl -s -w "  (public-form)\n" "https://htnchiljplrnjkwimgla.supabase.co/functions/v1/public-form?ping"; curl -s -o /dev/null -w "slack-standup: %{http_code}\n" -X POST "https://htnchiljplrnjkwimgla.supabase.co/functions/v1/slack-standup"
```

**11e. Schedule the daily Slack stand-up.** It reuses step 5's scheduler and
Vault secret. In the SQL editor:

```sql
do $check$ begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') or not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise exception 'Switch on pg_cron and pg_net first (step 5a)';
  end if;
  if not exists (select 1 from vault.secrets where name = 'kanbo_cron_secret') then
    raise exception 'Store the cron secret in the Vault first (step 5c)';
  end if;
end $check$;

select cron.unschedule(jobid) from cron.job where jobname = 'kanbo-slack-standup';

select cron.schedule(
  'kanbo-slack-standup',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := 'https://htnchiljplrnjkwimgla.supabase.co/functions/v1/slack-standup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'kanbo_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
```

The function works in UK time itself and only posts on weekdays, at each
workspace's chosen time. Check it after 15 minutes with the query in slack.md
(step 2c): the latest `status` should be `succeeded`.

**11f. Connect a Slack channel.** Each team workspace's owner or admin makes an
Incoming Webhook at <https://api.slack.com/apps> and pastes it in **Settings ›
Calendar & integrations › Slack** (slack.md, step 3, has the clicks).

### Step 12: The Kanbo API, webhooks and Notion (database update 0046)

People make API keys and webhooks in **Settings › Developers**; owners and
admins connect Notion in **Settings › Calendar & integrations**. Until these
steps are done the panels say they aren't switched on yet and the app works
as before. The details are in [docs/api/README.md](docs/api/README.md) (the
REST API), [docs/api/webhooks.md](docs/api/webhooks.md),
[docs/integrations/notion.md](docs/integrations/notion.md) and
[docs/integrations/database-0046.md](docs/integrations/database-0046.md).

1. **Run 0046** in the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>):
   the whole of `supabase/migrations/0046_api_webhooks_notion.sql`. It needs
   0042 and is safe to re-run. 0041 and 0042 put its "api key scope"
   policies back themselves if they're ever re-run; if anything else removes
   one, team keys answer 503 until 0046 is run again. Check it with the
   query in database-0046.md (every column `true`).
2. **Deploy the three functions** (no new secrets: `SUPABASE_DB_URL`,
   `CRON_SECRET` and `APP_URL` are already there). `api` and
   `webhook-dispatch` run without the gateway's JWT check; `notion` keeps it:

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && R=htnchiljplrnjkwimgla && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notion --project-ref $R --use-api && echo done; unset SUPABASE_ACCESS_TOKEN
   ```

3. **Put the anon key in the Vault** as `kanbo_anon_key` (the scheduled Notion
   sync needs it to pass the gateway), then **schedule** `kanbo-webhook-dispatch`
   (every minute), `kanbo-notion-sync` (every 10 minutes) and
   `kanbo-api-housekeeping` (daily), and add `kanbo_functions_url` so webhooks go
   out within seconds. The SQL is in docs/api/webhooks.md ("Running it"),
   notion.md (step 2) and database-0046.md ("Daily tidy-up").
4. **Check**: `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1/openapi.json`
   answers with the API description; make a key in Settings › Developers and
   `curl -H "Authorization: Bearer <key>" https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1/me`
   answers `{"object":"user",…}`.

### Step 13: Recycle bin, history, approvals, docs, the AI planner and health (database update 0047)

Deleted tasks and projects now wait 30 days in **Projects › Recycle bin**;
owners and admins see **Settings › Workspace › History**; tasks can ask for
**approval**; every project has **Docs**; and "Plan it with Kanbo" drafts a
project. Until step 13a has run, those screens say they aren't switched on
yet and everything else works as before. The details are in
[docs/integrations/database-0047.md](docs/integrations/database-0047.md).

1. **Run 0047** (needs 0043 and 0046; safe to re-run). Copy it from Terminal
   with `pbcopy < ~/Downloads/kora-app/supabase/migrations/0047_bin_history_approvals_docs.sql`,
   paste it into the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>) and
   press **Run**. Check it with the VERIFY query in database-0047.md (every
   column `true`). It also makes `sign_in_hints()` for the Google sign-in hint,
   so there's nothing extra to paste for that.
2. **Deploy five functions** (no new secrets). `ai-assist` (the planner) and
   `notify` (approval emails and push) keep the gateway's JWT check; `health`,
   `api` and `webhook-dispatch` run without it. `api` and `webhook-dispatch`
   must go out with 0047: they now know the `approval.requested` /
   `approval.decided` webhook events, and an older dispatcher can't send them.

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && R=htnchiljplrnjkwimgla && supabase functions deploy ai-assist --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy health --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && echo "All five functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```

   Check: <https://htnchiljplrnjkwimgla.supabase.co/functions/v1/health>
   answers `"ok":true` with `"schema":"0047"`.
3. **Uptime monitor.** `.github/workflows/uptime.yml` starts running every 10
   minutes as soon as this release is on `main`, and GitHub emails whoever last
   changed it when a check fails three times in a row. Deploy `health` (13.2)
   first, or set the repository variable `UPTIME_SKIP_HEALTH=true` until it's
   deployed. The heartbeat issue is opt-in (`UPTIME_HEARTBEAT_ISSUE=true`).
4. **Sign in with Google comes only after Step 7e** (Confirm email ON). The app
   keeps the button hidden while Supabase reports Confirm email off, even with
   `VITE_ENABLE_GOOGLE=true` and the provider set: otherwise a stranger who
   signed up with a colleague's address first would keep a password into the
   account that colleague later fills through Google. Look through
   Authentication › Users for unrecognised company addresses made while it was
   off. Steps: [docs/integrations/google-sign-in.md](docs/integrations/google-sign-in.md).
   (`supabase/sql/sign_in_hints.sql` is the same SQL as 0047 section 14, kept
   to put just that function back if ever needed.)
5. **Error monitoring.** Set `VITE_SENTRY_DSN` (and optionally
   `VITE_SENTRY_TRACES_RATE`) on Vercel; see the table below. People are
   identified to Sentry only by a salted hash of their id.

### Step 14: The UX wave (database update 0048)

A guided first run (a three-minute tour, "Get set up" on Today, a sample
project), universal search, calmer notifications (bundles, a daily digest,
quiet hours, thread snoozes), saved views shared with your team, drag to plan,
board covers and shared WIP limits, a template library, live presence and
co-editing in docs, and momentum (your streak, the week's wins, kudos). Until
14.1 has run the app works as before: each feature keeps to this device or
says it isn't switched on yet. The details are in
[docs/integrations/database-0048.md](docs/integrations/database-0048.md),
[notifications.md](docs/integrations/notifications.md) and
[presence.md](docs/integrations/presence.md).

1. **Run 0048** (needs 0047; safe to re-run). Copy it from Terminal with
   `pbcopy < ~/Downloads/kora-app/supabase/migrations/0048_ux_wave.sql`, paste
   it into the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>) and
   press **Run**. Check it with the VERIFY query in database-0048.md (every
   column `true`; `live_presence` is the one that turns live presence on).
   Run it **last**: if 0046 or 0047 is ever run again, run 0048 again straight
   afterwards.
2. **Deploy four functions** (no new secrets). `notify` keeps the gateway's
   JWT check; `daily-reminders`, `api` and `webhook-dispatch` run without it.
   `notify` and `daily-reminders` hold, bundle and send notifications through
   0048's queue (and `notify` now sends kudos by push and email); `api` and
   `webhook-dispatch` know the new `kudos.given` webhook event.

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && R=htnchiljplrnjkwimgla && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && echo "All four functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
3. **Schedule the notification drain and the daily digest.** Paste the box in
   [notifications.md › Owner steps › 2](docs/integrations/notifications.md)
   into the SQL editor and press **Run**: every minute the drain sends what
   bundling and quiet hours held back; every 15 minutes the digest goes to
   whoever's time it is. Both reuse the `kanbo_cron_secret` Vault secret from
   Step 5c (the box stops with a clear message if it's missing). The 07:30
   `kanbo-daily-reminders` job stays as it is. Check them a few minutes later
   with notifications.md › 3.

### Step 15: Kanbo for Slack (database update 0049)

The Kanbo Slack app: `/kanbo Send the brief fri 3pm #launch @sana` adds a task
from any channel (read like Quick capture), **More actions › Create a Kanbo
task** turns a message into a task with a link back to it, Kanbo links
pasted in Slack show a preview with **Complete** and **Open**, and the app's
Home tab lists what's due. Everyone links their own Kanbo account first, and
Kanbo always acts with that person's own access. Until these steps are done
the app works as before (Settings says the Slack app "isn't switched on
yet"). Everything, with copy boxes, is in
[docs/integrations/slack-app.md](docs/integrations/slack-app.md); the app
itself is made from
[docs/integrations/slack-app-manifest.json](docs/integrations/slack-app-manifest.json).

1. **Create the app in Slack** from the manifest and install it
   (slack-app.md › Owner steps › 1).
2. **Set its two secrets** (`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`) with
   the hidden-prompt command in slack-app.md › 2. Never paste them anywhere
   else.
3. **Run 0049** (needs 0043; works with or without 0048; safe to re-run):

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && supabase db query --linked -f supabase/migrations/0049_slack_app.sql && echo "0049 applied."; unset SUPABASE_ACCESS_TOKEN
   ```
4. **Deploy three functions**: `slack-app` (new; no JWT check: Slack signs its
   requests), and `api` and `webhook-dispatch` again so tasks made from Slack
   carry `slackPermalink` in the API and webhooks. Then press **Retry** next
   to the Request URL on the Slack app's **Event Subscriptions** page.

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && cd ~/Downloads/kora-app && R=htnchiljplrnjkwimgla && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && echo "All three functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
5. **Link yourself and choose the workspace**: type `/kanbo` in Slack, follow
   the link, then **Settings › Calendar & integrations › Kanbo for Slack ›
   Adds tasks to**. Only an owner or admin of the Slack workspace (Slack says
   so, and has in the last 24 hours) who also runs the Kanbo workspace can
   choose, and they can change it whoever chose first. If Settings says Slack
   last confirmed it over a day ago, open the Kanbo app's **Home** tab in
   Slack, then **Check again** (slack-app.md › Owner steps › 5).

### Step 16: Connect your AI (database update 0050)

Lets Claude, ChatGPT, Cursor and people's own agents read and manage Kanbo as
the signed-in person, with exactly the same permissions as the app: paste
`https://www.kanbo.co.uk/mcp`, sign in, press **Allow**. Until these steps are
done the app works as before (**Settings › Developers › Connect your AI** says it
isn't switched on yet). Everything, including what each AI app needs, is in
[docs/integrations/mcp.md](docs/integrations/mcp.md). No new secrets.

Steps 1 and 2 run from `~/Downloads/kora-app`. If the new code isn't in that folder they
say "The new code isn't in this folder yet." and stop before asking for your token.

1. **Run 0050** (needs 0046; works with or without 0047, 0048 and 0049; safe to re-run):

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0050_mcp_oauth.sql ] && [ -f supabase/functions/mcp/index.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && supabase db query --linked -f supabase/migrations/0050_mcp_oauth.sql; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Deploy five functions**: `mcp` (new; no JWT check: callers send an API key or
   an OAuth token, which it checks itself), and `api`, `webhook-dispatch`, `notion`
   and `slack-app` again, because they share `_shared/api/db.ts`, which had a fault
   that broke JSON parameters on the live driver (`POST /tasks`, `?status=` filters and
   more; see `_shared/api/pgTypes.ts`). The `api` deploy is what fixes those.

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0050_mcp_oauth.sql ] && [ -f supabase/functions/mcp/index.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notion --project-ref $R --use-api && echo "All five functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
3. **Push the website** (`vercel.json` proxies `/mcp` and `/oauth/*` to the
   function and serves the discovery documents).
4. **Check it from your terminal**. It adds one test app entry, which tidies itself
   away after 30 days. Three `ok` lines, then `HTTP/2 401` and a `www-authenticate` line
   naming `resource_metadata`, then `register 201`:

   ```bash
   B=https://www.kanbo.co.uk; for p in .well-known/oauth-protected-resource/mcp .well-known/oauth-protected-resource .well-known/oauth-authorization-server; do curl -s "$B/$p" | grep -qE '"(issuer|resource)": *"https://www.kanbo.co.uk' && echo "ok  /$p" || echo "BAD /$p"; done; curl -si -X POST "$B/mcp" -H 'Content-Type: application/json' -d '{}' | grep -iE '^HTTP|^www-authenticate'; curl -s -o /dev/null -w 'register %{http_code}\n' -X POST "$B/oauth/register" -H 'Content-Type: application/json' -d '{"client_name":"Kanbo live check","redirect_uris":["https://www.kanbo.co.uk/"]}'
   ```
   `register 201` is the one line that proves the database and the driver work end to
   end: a 503 there means no AI app can connect, whatever the other lines say.
5. **Check which address the function sees**. Registration limits rely on Supabase's
   edge saying who called (`cf-connecting-ip`), which can only be seen on a deployed
   function. Make one more test entry straight at the function:

   ```bash
   curl -s -o /dev/null -w 'direct %{http_code}\n' -X POST https://htnchiljplrnjkwimgla.supabase.co/functions/v1/mcp/oauth/register -H 'Content-Type: application/json' -H 'x-vercel-forwarded-for: 192.0.2.1' -d '{"client_name":"Kanbo live check","redirect_uris":["https://www.kanbo.co.uk/"]}'
   ```
   Then in the [SQL editor](https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new):

   ```sql
   select key, count from public.rate_limits where key like 'kanbo:mcp:register:p:%' order by last_at desc limit 5;
   ```
   You want two rows, one for each way in. One row means the function can't tell callers
   apart, and none means it can't see an address at all. Nothing is broken in either case, but
   the per-address limit is weaker until that's looked at.
6. **Connect an AI app**: Settings › Developers › Connect your AI has the steps for each one.

### Step 17–19 in one go (the shortest way)

This does all of Steps 17, 18 and 19 below: thirteen functions, then database
updates 0051 to 0058 in ONE paste. It's safe whether or not you've already done
Steps 17–18 (each update is safe to run again). Project access (0058) starts
**off** in every business, so nobody sees any change until you switch it on
for a business (step 4 here).

1. **Deploy the thirteen functions** (no new secrets, no new schedule). It runs
   from `~/Downloads/kora-app` and stops with "The new code isn't in this folder
   yet." (before asking for your token) if the folder doesn't have it.

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/deploy/0051-0058_one_paste.sql ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-standup --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy ai-assist --project-ref $R --use-api && supabase functions deploy slack-post --project-ref $R --use-api && supabase functions deploy invite-member --project-ref $R --use-api && supabase functions deploy public-form --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notion --project-ref $R --use-api && supabase functions deploy ics-feed --no-verify-jwt --project-ref $R --use-api && echo "All thirteen functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Run the eight database updates in one paste.** Copy the file:

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/deploy/0051-0058_one_paste.sql
   ```

   Open the SQL editor (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>),
   paste, and press **Run**. If Supabase warns about "destructive operations", choose
   **Run this query**: the drops are the files replacing their own older rules, and no
   table is dropped. The result is one row: columns 0051 to 0058 all say `true` and
   "not true" says `none`. It runs as one, so if it stops with an error nothing has
   changed: send the message to whoever is helping you. It's safe to run again.

   The file is made from the eight migration files by `node scripts/bundle-migrations.mjs 0051 0058`
   (a test fails if it falls out of step with them).

   **If the CRM is already on (Step 24), run its paste once more after this**, in the
   same way: `pbcopy < ~/Downloads/kora-app/supabase/deploy/crm_one_paste.sql`. It
   gives the new tables the rule that keeps the CRM from guests, and it
   tells update days (0053) that the CRM's own project, **CRM tasks**, needs none:
   without it you'd be emailed every week to post an update there. It's safe to run
   again, while people are working too.
3. **Reload the app** and look for what Steps 17.3, 18.3 and 19.3 describe: as the
   business's owner, Settings › Workspace shows **Project access**, switched **off**.
4. **Switching it on for a business** is done in the app, one business at a time,
   when you're ready: Step 19.4 has the order (guests first, the Notion check, then
   which projects to make Members only or Private). Step 19.5 is the rollback.

### Step 17–18 in one go (the short way)

This does all of Step 17 and Step 18 below: ten functions, then database updates
0051 to 0057 in ONE paste. Read the two steps if you want to know what each part
switches on.

1. **Deploy the ten functions** (no new secrets, no new schedule). It runs from
   `~/Downloads/kora-app` and stops with "The new code isn't in this folder yet."
   (before asking for your token) if the folder doesn't have it.

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/deploy/0051-0057_one_paste.sql ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-standup --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy ai-assist --project-ref $R --use-api && supabase functions deploy slack-post --project-ref $R --use-api && supabase functions deploy invite-member --project-ref $R --use-api && echo "All ten functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Run the seven database updates in one paste.** Copy the file:

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/deploy/0051-0057_one_paste.sql
   ```

   Open the SQL editor (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>),
   paste, and press **Run**. If Supabase warns about "destructive operations", choose
   **Run this query**: the drops are the files replacing their own older rules, and no
   table is dropped. The result is one row: columns 0051 to 0057 all say `true` and
   "not true" says `none`. It runs as one, so if it stops with an error nothing has
   changed: send the message to whoever is helping you. It's safe to run again.

   The file is made from the seven migration files by `node scripts/bundle-migrations.mjs 0051 0057`
   (a test fails if it falls out of step with them).

   **If the CRM is already on (Step 24), run its paste once more after this**, in the
   same way: `pbcopy < ~/Downloads/kora-app/supabase/deploy/crm_one_paste.sql`. It
   gives the new tables the rule that keeps the CRM from guests, and it
   tells update days (0053) that the CRM's own project, **CRM tasks**, needs none:
   without it you'd be emailed every week to post an update there. It's safe to run
   again, while people are working too.
3. **Reload the app** and look for what Step 17.3 and Step 18.3 describe.

### Step 17: Goals 2.0, update days and update conversations (database updates 0051–0054)

Goal owners, quarters, check-ins and leadership-only goals (0052); update days,
"Ask for an update" and honest status (0053); replies, reactions, "Seen by", Asks
that name people, and portfolio pages (0054). 0051 (wave 1: guests can't read a
team's goals or portfolios) comes first. The details are in
[database-0052.md](docs/integrations/database-0052.md),
[database-0053.md](docs/integrations/database-0053.md) and
[database-0054.md](docs/integrations/database-0054.md).

The website can go out before any of this. Until each file has run, the app
keeps to what the database has: goals work as before (anyone who writes edits
and deletes them), Ask for an update isn't offered, an update's Asks are kept in
its words without naming anyone, replies and portfolio updates say they aren't
switched on yet, and webhooks offer only the events the database takes.

**Do it in this order.** The functions first, then the four files, oldest first.
Any number of days can pass between the steps; nothing breaks while you wait.

1. **Deploy the functions** (no new secrets, no new schedule). They're safe to
   deploy now, before the files: what's new in them waits for the database
   (`notify` answers "not found" for update asks until 0053, and the update-day
   reminders skip until then), and everything else works as before. They must go
   **before** 0054: after it, endpoints can subscribe to `status_update.posted`,
   which the old `webhook-dispatch` can't build, so every delivery of it fails
   and 20 failures in a row switch the endpoint off; and the old `ai-assist`
   can't draft portfolio updates (the app falls back to its own draft).
   - `notify`, `daily-reminders`: update asks, Ask notices, update-day reminders
     and the digest's "Your project updates" (a held one is checked again before
     it goes).
   - `ai-assist`: section-by-section status drafts and portfolio drafts.
   - `webhook-dispatch`, `api`, `mcp`: the `status_update.posted` event and the
     On hold status.
   - `slack-post`, `slack-standup`, `slack-app`: On hold in Slack.
   - `invite-member`: wave 1's guest wording (if it hasn't gone out yet).

   It runs from `~/Downloads/kora-app` and stops with "The new code isn't in this
   folder yet." (before asking for your token) if the folder doesn't have it.

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0054_update_conversation.sql ] && [ -f supabase/functions/_shared/updateReminders.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-standup --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy ai-assist --project-ref $R --use-api && supabase functions deploy slack-post --project-ref $R --use-api && supabase functions deploy invite-member --project-ref $R --use-api && echo "All ten functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Run 0051, 0052, 0053 and 0054, in that order**, each in the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>):
   copy one with `pbcopy < ~/Downloads/kora-app/supabase/migrations/0051_guest_leadership_lock.sql`
   (then `0052_goals_v2.sql`, `0053_update_rhythm.sql`, `0054_update_conversation.sql`),
   paste, press **Run** ("Success. No rows returned"), then run the VERIFY query
   at the end of that file (every column `true`) before the next one. Each is
   safe to run again. 0052 and 0054 stop with a clear message if 0051 isn't in.
   Run 0053 before 0054: 0054 works without it, but update days, Ask for an
   update and On hold come with 0053.
3. **Reload the app** (a tab left open keeps what it learnt about the database
   until it reloads) and check: a goal's panel has an owner and a quarter;
   Settings › Workspace › Project updates has an update day; an update has
   Reply; and Settings › Developers › Webhooks lists "Project update posted".

If 0041, 0046, 0047 or 0048 is ever run again, run the files after it again too,
in order (each file's "Running other files again" table says why).

### Step 18: Shared availability, meetings and rolling Kanbo out (database updates 0055, 0056 and 0057)

Each person's week, time off and team-wide rates (0055); Run meeting with its
recap (0056); and the welcome card, Workspace health, the rollout plan and
/admin › Provision a business (0057). Business packs need no
database change. The details are in
[database-0055.md](docs/integrations/database-0055.md),
[database-0056.md](docs/integrations/database-0056.md) and
[database-0057.md](docs/integrations/database-0057.md).

The website can go out before any of this. Until each file has run, the app
keeps to what the database has: capacities stay on each device and nobody
shows as off, a meeting runs on the presenter's screen only (no recap), and
activity, the rollout plan and provisioning say they aren't switched on yet.

**Do it after Step 17, in this order.** Any number of days can pass between the
steps; nothing breaks while you wait.

1. **Deploy daily-reminders** (no new secrets, no new schedule), even if Step 17
   already deployed it: this one words a meeting's recap in the daily digest
   and follows each person's "update" email switch for it. It's safe before
   0056 (there are no recaps until then).

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0057_adoption_health.sql ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && supabase functions deploy daily-reminders --no-verify-jwt --project-ref htnchiljplrnjkwimgla --use-api && echo "daily-reminders deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Run 0055, 0056 and 0057, in that order**, each in the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>):
   copy one with `pbcopy < ~/Downloads/kora-app/supabase/migrations/0055_shared_availability.sql`
   (then `0056_meetings.sql`, `0057_adoption_health.sql`), paste, press **Run**
   ("Success. No rows returned"), then run the VERIFY query at the end of that
   file (every column `true`) before the next one. Each is safe to run again,
   and each stops with a clear message if a file it needs isn't in.
3. **Reload the app** and check what each file switched on (Run meeting,
   Workspace health and Provision a business show before the files too, so
   look for the words that go away):
   - 0055: Team › People › your profile has "Working week" and "Time off",
     without "Shared hours and time off aren't switched on yet".
   - 0056: Team › Pulse › Run meeting's start sheet no longer says "Shared
     meetings aren't switched on yet"; in the room the dot says "Live", not
     "On your screen only".
   - 0057: Team › People › Workspace health (owners and admins) shows "… active
     in the last 7 days" with a seven-day strip, not "Not switched on yet.";
     /admin › Adoption by workspace lists your workspaces, not "Not switched
     on yet: run migration 0057."

If 0041, 0042 or 0048 is ever run again, nothing here needs running again (each
file's "Running other files again" table says why).

### Step 19: Project access (database update 0058)

Who can see each project: a per-business switch, **Project access**, that lets a
project be Whole workspace, Members only or Private, and shows guests only the
projects they're added to and those projects' people. Emails, push notices, the
digest, Slack, webhooks, public forms, the API and Claude/ChatGPT follow it too.
The details, the rank table and the rollback are in
[database-0058.md](docs/integrations/database-0058.md).

The website can go out before any of this, and running 0058 changes nothing
anyone can see: every business starts with the switch **off**, and while it's
off every person reads and writes exactly what they do today. Nothing changes
until you turn it on for a business, and turning it off again puts everything
back at once, with nothing lost.

**Do it after Step 18, in this order.** Any number of days can pass between the
steps; nothing breaks while you wait.

1. **Deploy the twelve functions** (no new secrets, no new schedule). They're
   safe now, before 0058: until it's in they fall back to today's rule, and
   with it in and the switch off they answer as today too. **Don't switch
   Project access on for any business until this step is done:** the old
   functions don't know about it, so they'd still post, unfurl and email
   Members only and Private work.
   - `notify`, `daily-reminders`: emails, push notices and the digest name only
     work the person can see (an update about a project in the bin counts as
     the Inbox shows it: with the switch off, as today).
   - `slack-post`, `slack-standup`, `slack-app`: only Whole workspace projects
     are posted, stood up or unfurled with their titles (a private one is a
     count, "+3 tasks in private projects", or "A private Kanbo project").
     Where it's switched on, a stand-up or Radar post from a Kanbo tab opened
     before the website update (whose text lists every task it saw) is
     refused with "Reload Kanbo to post to Slack." The `/kanbo` command and its
     form offer only projects the person can add tasks to (a `#name` of one
     they can only view or comment on says so and adds nothing, rather than
     filing the task in their Personal list), and Home has no Complete on a
     task they can only view or comment on.
   - `public-form`: a private project's form shows the form's name, never the
     project's.
   - `invite-member`: a guest's invite says they'll see only the projects
     they're added to (to read, or to comment too, as each one says).
   - `api`, `mcp`: no writes into a project you can only view, and no
     assigning someone who can't see it. A sub-task moved to another project
     on its own becomes a task of its own there (as in the app); `my_day`
     lists only the approvals you can still decide. A move refused for Notion
     links says whose they are (the task's, or one of its sub-tasks').
   - `notion`: a Notion page whose Owner can't see the project comes in
     unassigned (the sync no longer stops on it, nor rolls back its run); and
     where it's switched on, a synced task moved to another project stops
     syncing until it's moved back (also when the sync was set up by an admin
     who isn't on that project: it's never copied back as a new task), and
     whoever set a sync up, it never brings back a task deleted or unlinked
     in Kanbo (as with the switch off). Nor is one Notion page ever two
     projects' tasks: a page that's another database's here, dragged in
     Notion into a synced or imported database, isn't taken in there (a
     first run and an import included) and drops out of a preview for anyone
     who can't see its task, and the sync it left stops writing to it until
     it's moved back. A
     database that syncs with a project you can't see can't be previewed or
     imported by you, nor its sync taken over (nor once that sync is removed,
     or when it was imported into such a project, nor while that project or
     its imported tasks are in the bin, nor once the project is deleted for
     good; a task that has left the workspace counts only once none of the
     database's tasks is still here).
     With the switch off, a page's Owner is assigned and every database
     previews and imports as today (a page dragged between two synced
     databases can come in, and both syncs then write to it, as today).
     Where it's switched on, Notion is for Whole workspace projects: an
     import into a Members only or Private project, and a page linked to one
     of its tasks, are refused with "Members only and Private projects don't
     connect to Notion yet", before Notion is asked anything (the database
     refuses them too), and a new project made by an import is Whole
     workspace.
   - `ics-feed`: a calendar names a project only where the task really is in
     it.
   - `webhook-dispatch`: an endpoint follows whoever last set its address
     (switch on or off); if they leave, become a guest or delete their account
     it's switched off, and whoever switches it back on takes the address on
     as theirs.
   - `daily-reminders` also asks again, twice, before giving up on someone's
     due list when a lookup fails (it runs once a day).

   It runs from `~/Downloads/kora-app` and stops with "The new code isn't in this
   folder yet." (before asking for your token) if the folder doesn't have it.

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0058_project_access.sql ] && [ -f supabase/functions/_shared/projectAccess.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-standup --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-post --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy public-form --no-verify-jwt --project-ref $R --use-api && supabase functions deploy invite-member --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notion --project-ref $R --use-api && supabase functions deploy ics-feed --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && echo "All twelve functions deployed."; unset SUPABASE_ACCESS_TOKEN
   ```
2. **Run 0058** in the SQL editor
   (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>), after
   Step 18's files: copy it with
   `pbcopy < ~/Downloads/kora-app/supabase/migrations/0058_project_access.sql`,
   paste, press **Run** ("Success. No rows returned"), then run the VERIFY query
   at the end of the file: every column `true`. It's commented out in the file;
   this copies it ready to run:
   `sed -n '/^-- select$/,/;$/p' ~/Downloads/kora-app/supabase/migrations/0058_project_access.sql | sed 's/^-- \{0,1\}//' | pbcopy`.
   If it stops with "0058 needs …", run the file it names first, then 0058
   again. It's safe to run again: it keeps everyone's projects and settings,
   and adds nobody back. What it changes that you may notice: a project still
   owned by someone who has left that business becomes the business owner's
   (so inviting that person back, even as a guest, doesn't hand them their old
   projects; from then on that happens whenever someone is removed or leaves,
   and the Remove step on Team › People says so); a bin entry's "Sub-task of"
   or project line goes where it named another business's (or another
   person's) work; and a task from a Members only or Private project that's
   been deleted (or has moved to another business) comes back from the bin
   only with its project, even with the switch off. Admin › Delete user now
   deletes someone who has commented in a business (before, it failed for
   them; their comments stay, under their name), reacting to a comment no
   longer puts your name on it, nobody can change a business project's id
   any more (the app never does), and a business project can't be given to
   someone who isn't in that business (About › Owner offers only its people
   anyway). From now on Team ›
   People asks before making someone a guest (or an admin a member) and names
   what they'd lose: made a guest, their "Can edit" project roles become "Can
   comment", whatever the switch says, and stay so if they're made a member
   again.
3. **Reload the app** and check: Settings › Workspace (as the business's owner)
   shows **Project access** with the switch **off** and "When you turn it on:"
   saying what would change for each guest. Admins and members don't see it.
   Every project, lock-free, reads as before.
   **Notion check, before turning it on:** Notion is for Whole workspace
   projects while it's on, so the switch won't go on while a Members only or
   Private project still has a Notion sync or tasks with Notion links (it
   says how many and where). The preview lists them under "Members only and
   Private projects don't connect to Notion yet". For each: remove its sync in
   Settings › Notion and the Notion links on its tasks (the task's Notion
   section › Unlink), or make the project Whole workspace. The same list, in the
   SQL editor: `select * from public.pa_notion_blockers('<workspace id>');`
   (no rows: ready).
4. **Turn it on for one business first.** Pick the one with the fewest guests.
   A day or so before, ask everyone in it to reload Kanbo (or close and reopen
   the app) on every computer and phone they use: a tab left open since before
   the website update keeps the old screens, which don't know which projects are
   private (its Slack stand-up and Radar posts are refused until it's
   reloaded, and the reasons its Prioritise saves on tasks are dropped; switching
   on clears the older ones from the tasks too, and each person's own stay in
   their plan). In each guest's projects, open About › Contributors and tick them (a guest is
   added as a commenter), until the preview names every guest with the projects
   they should keep, and no longer says a guest has open tasks they won't see
   (the preview names them: add the guest to that project, or hand the task
   on). If a project is already Members only or Private, the preview names who'd
   lose it. If it lists Members only or Private projects that still connect
   to Notion, clear them first (step 3's Notion check): "Turn it on" stays
   unavailable until they're gone. Choose "New projects start as" and whether
   members may make projects private, then switch it on and confirm. (Switching on also frees any
   sub-task that was moved to another project on its own: it stays where it is,
   as a task of its own. One that's in the bin with its old parent becomes a bin
   entry of its own, in its own project.) Then mark that business's
   HR, finance and leadership projects Members only or Private (About › People &
   access › Manage); it asks before anyone loses access and names them. Check
   it as a guest would (or ask one): they see only their projects. Each
   person's profile on Team › People lists the projects they're on. A project
   with a Notion sync or tasks with Notion links can't be made Members only or
   Private while it's on ("Members only and Private projects don't connect to
   Notion yet. Remove this project's Notion sync and page links first."):
   remove them first, in Settings › Notion and on its tasks. Nor does a task
   with Notion links move into one (the move is undone and says why). Live doc editing is checked when someone opens the doc and when
   their sign-in token refreshes, so someone taken off a project (or left out
   when it's narrowed) could keep receiving that doc's live edits for up to an
   hour with a client other than Kanbo; if that matters for a business, shorten
   the access-token (JWT) expiry in Supabase's auth settings first. From now on,
   inviting a guest (Team › People › Invite people, role Guest) asks "Projects
   they can see" (inviting the same person again adds to their projects), and
   a project's People & access lists the pending invites that bring it, for
   anyone who manages that project to take off. Do the other businesses on
   later days, one at a time.
5. **Rollback, if you need it.** Switch Project access off in Settings ›
   Workspace: instant, and the people, visibility and settings are kept for next
   time. If the app can't be reached, in the SQL editor:
   `select id, name from public.workspaces where project_access;` lists the
   businesses that are on; then
   `update public.workspaces set project_access = false where id = '<workspace id>';`
   (or `update public.workspaces set project_access = false where project_access;`
   for every business). The full undo, only if 0058 itself is broken, is
   `pbcopy < ~/Downloads/kora-app/supabase/rollback/0058_project_access_undo.sql`
   (paste, **Run**), then its VERIFY query, every column `true`:
   `sed -n '/^-- select$/,/;$/p' ~/Downloads/kora-app/supabase/rollback/0058_project_access_undo.sql | sed 's/^-- \{0,1\}//' | pbcopy`.
   It keeps the data, and while it's out nobody can change a project's
   visibility from the app or the API, nor move a Members only or Private
   project out of its business. Running 0058 again after it puts
   everything back; anyone added to a Members only or Private project while it
   was out is added again in About › People & access, and an owner changed
   while it was out isn't put back (check the Owner in About of each Members
   only and Private project).

If 0025, 0041, 0042, 0043, 0046, 0047 or 0048 is ever run again, nothing more
is needed: each puts project access back itself (0052 to 0056 too).

### Step 21: Email in Kanbo (database update 0060)

People get a private Kanbo email address: forward or BCC an email there and it
becomes a task. Kanbo's emails about a task can be answered by email, and the
reply becomes a comment. Once a business's owner allows it, people can email
others from a team task, and replies come back onto the task. **Nothing changes
for anyone until step 8's test email arrives, and emailing people outside Kanbo
stays off in every business until its owner switches it on.** Doing Steps 17–19
first is best, but this works either way. Everything is in
[docs/integrations/email.md](docs/integrations/email.md).

1. **Make a separate Resend team for replies.** Open <https://resend.com> and sign
   in. Click your team's name at the top left › **Create team** › name it
   `Kanbo replies` › create. Check the top left now says **Kanbo replies**: steps
   2–5 all happen inside this team. (Its own team means its key can never read or
   send Kanbo's sign-in emails.)
2. **Add the reply domain.** In the Kanbo replies team: **Domains › Add domain** ›
   type `reply.kanbo.co.uk` (the same region as your main team's `kanbo.co.uk`) ›
   **Add**. On its page turn **Receiving** on. Resend lists about four DNS records:
   a TXT (DKIM), an MX and a TXT for `send.reply`, and an MX for `reply`.
3. **Add those records at GoDaddy.** Open kanbo.co.uk's DNS page
   (<https://dcc.godaddy.com/control/portfolio/kanbo.co.uk/settings?tab=dns>) and
   choose **Add New Record** for each one. Copy Type, Name, Value and Priority
   exactly. In **Name**, GoDaddy wants only the part before `.kanbo.co.uk` (for
   example `resend._domainkey.reply`, `send.reply`, `reply`). **Don't change or
   delete any record that's already there.** Back in Resend press **Verify DNS
   records** and wait until sending and receiving both say **Verified** (minutes,
   sometimes a few hours).
4. **Make the webhook.** Still in Kanbo replies: **Webhooks › Add webhook**.
   Endpoint `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/email-inbound`.
   Events: **email.received**, **email.bounced**, **email.complained** › **Add**.
   Open it and copy the **Signing secret** (starts `whsec_`).
5. **Make the API key.** Still in Kanbo replies: **API Keys › Create API key**.
   Name `Kanbo replies`, permission **Full access** › **Add**. Copy it (starts
   `re_`; it's shown once).
6. **One Terminal paste.** It asks for your Supabase token, the signing secret and
   the key (nothing shows as you paste). It checks the key belongs to the Kanbo
   replies team, saves the two secrets and deploys four functions. Safe to run
   again. If it stops with a message, nothing has changed.

   ```zsh
   cd ~/Downloads/kora-app && { [ -f supabase/migrations/0060_email.sql ] && [ -f supabase/functions/email-inbound/index.ts ] || { echo "The new code isn't in this folder yet (run: git checkout main && git pull). Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && read -s "WH?Paste the Kanbo replies signing secret (whsec_…), then press Enter: " && echo && read -s "RK?Paste the Kanbo replies API key (re_…), then press Enter: " && echo && case "$WH" in whsec_*) ;; *) echo "That isn't a signing secret (it starts with whsec_). Nothing has changed."; false;; esac && case "$RK" in re_*) ;; *) echo "That isn't a Resend API key (it starts with re_). Nothing has changed."; false;; esac && { D=$(curl -sS -K <(printf 'header = "Authorization: Bearer %s"\n' "$RK") https://api.resend.com/domains) || { echo "Couldn't reach Resend to check the key (is the internet on?). Nothing has changed."; false; }; } && if printf %s "$D" | grep -q '"name": *"kanbo\.co\.uk"'; then echo "That key is from your main Resend team. Make it inside the Kanbo replies team (step 5). Nothing has changed."; false; elif printf %s "$D" | grep -q '"name": *"reply\.kanbo\.co\.uk"'; then :; else echo "That key can't see reply.kanbo.co.uk. Check steps 1, 2 and 5. Nothing has changed."; false; fi && R=htnchiljplrnjkwimgla && supabase secrets set --env-file <(printf 'RESEND_WEBHOOK_SECRET=%s\nRESEND_REPLY_KEY=%s\n' "$WH" "$RK") --project-ref $R && supabase functions deploy email-inbound --no-verify-jwt --project-ref $R --use-api && supabase functions deploy email-send --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && echo "Two secrets saved and four functions deployed. Now do step 7."; unset SUPABASE_ACCESS_TOKEN WH RK D
   ```
7. **Run database update 0060.** Copy the file:

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/migrations/0060_email.sql
   ```

   Open the SQL editor (<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>),
   paste, and press **Run** (if Supabase warns about "destructive operations",
   choose **Run this query**: the drops are the file replacing its own policies).
   Then copy its check, paste it into a new query and **Run**:

   ```bash
   sed -n '/^-- select$/,/;$/p' ~/Downloads/kora-app/supabase/migrations/0060_email.sql | sed 's/^-- \{0,1\}//' | pbcopy
   ```

   The answer is one row and all eleven columns say `true` (`recorded`, `config_row`,
   `rls_on`, `threads_readable_only`, `held_reply_private`, `private_tables`,
   `rpcs_signed_in_only`, `service_only`, `realtime`, `notice_trigger`,
   `business_since`). It's safe to run again.

   **If the CRM is already on (Step 24), run its paste once more after this**, in the
   same way: `pbcopy < ~/Downloads/kora-app/supabase/deploy/crm_one_paste.sql`. It
   gives the new tables the rule that keeps the CRM from guests. It's safe to run again.
8. **Switch it on with a test email.** From your Gmail account, send any email to
   `hello@reply.kanbo.co.uk`. After a minute, reload Kanbo: **Settings › Email**
   shows your own Kanbo address. (Only mail to hello@ switches it on. In the SQL
   editor, `select ready_at from public.email_config;` shows when it arrived.)
9. **Try it.** From Gmail, forward an email to your Kanbo address: a task appears
   in your chosen place. Reply to a Kanbo notification email: the reply appears as
   your comment. In **Settings › Email**, switch on "Let people in {your business}
   email people outside Kanbo"; then in a team task, **Email › Email someone** to
   another address of yours, and reply to it: the reply appears on the task.
10. **To switch off** (SQL editor):
    - everything: `update public.email_config set enabled = false;` (`true` to switch back on)
    - only emailing outsiders: `update public.email_config set outbound_enabled = false;`
    - one business: `insert into public.email_workspace_settings (workspace_id, blocked) values ('<business id>', true) on conflict (workspace_id) do update set blocked = true, outbound_on = false;`
    - more mail a day once the Kanbo replies team is on a paid Resend plan: `update public.email_config set daily_send_cap = 1000;`
    - full removal: `pbcopy < ~/Downloads/kora-app/supabase/rollback/0060_email_undo.sql` (paste, **Run**).

    Mail that arrived while everything was off is listed by
    `select created_at, address, from_address from public.email_inbound_log where reason = 'off' order by created_at desc;`
    (ask the sender to send it again).

### Step 22: Mail in Kanbo (database update 0061)

Your Gmail inside Kanbo: a **Mail** place in the sidebar with your views
(Important, News, Notifications, your own like "Investor updates", All, Sent,
Drafts, Spam, Bin), threads, a reading pane, reply and compose. Add several
mailboxes; adding one offers its calendar, and adding a calendar offers its
mail. Kanbo never keeps a copy of your mail: it reads it from Google when you
open it. **Until Google reviews Kanbo, Mail shows only for you (Kanbo's admin)
and anyone who has connected a mailbox**, because Google lets only the test
users you list connect Gmail. Everything is in
[docs/integrations/mail.md](docs/integrations/mail.md).

1. **Switch on the Gmail API** for the Kanbo project: open
   <https://console.cloud.google.com/apis/library/gmail.googleapis.com>, check
   the project picker at the top says **Kanbo**, press **Enable**.
2. **Add the Gmail permission** to Kanbo's consent screen: open
   <https://console.cloud.google.com/auth/scopes> › **Add or remove scopes** ›
   type `gmail.modify` in the filter › tick
   `https://www.googleapis.com/auth/gmail.modify` › **Update** › **Save**.
3. **Make sure you're a test user**: open
   <https://console.cloud.google.com/auth/audience> › **Test users**. If your
   Gmail addresses aren't listed, **Add users**, add them, **Save**.
4. **Add Mail's return address**: open
   <https://console.cloud.google.com/auth/clients> › click Kanbo's web client ›
   under **Authorised redirect URIs** › **Add URI** › paste
   `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/mail/callback` ›
   **Save**. (Keep the calendar's one that's already there.)
5. **Run the database update.** This copies it:

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/migrations/0061_mail.sql
   ```

   Paste it into <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>
   and press **Run**. Then copy the check, paste it into a new query and
   **Run**: one row, five columns, all `true`.

   ```bash
   sed -n '/^-- select$/,/;$/p' ~/Downloads/kora-app/supabase/migrations/0061_mail.sql | sed 's/^-- \{0,1\}//' | pbcopy
   ```

6. **Deploy the two functions.** Paste this into Terminal. It asks for your
   Supabase token (nothing shows while you paste; never paste it into a chat):

   ```bash
   cd ~/Downloads/kora-app && [ -f supabase/functions/mail/index.ts ] || { echo "The new code isn't in this folder yet (run: git checkout main && git pull). Nothing has changed."; false; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && supabase functions deploy mail --no-verify-jwt --project-ref htnchiljplrnjkwimgla --use-api && supabase functions deploy calendar --no-verify-jwt --project-ref htnchiljplrnjkwimgla --use-api && echo "Mail and calendar deployed. Now do step 7."; unset SUPABASE_ACCESS_TOKEN
   ```

7. **Connect Gmail.** Reload <https://www.kanbo.co.uk/mail> › **Connect Gmail** ›
   pick your account. Google says it hasn't verified Kanbo: choose
   **Continue** (it's your own app), tick the Gmail box, **Continue**. You land
   on Mail with your inbox. If that account's calendar isn't in Kanbo yet,
   Kanbo offers to add it. Add more mailboxes from Mail's **Add a mailbox** or
   **Settings › Calendar & integrations › Mail accounts**.
8. **Good to know while Kanbo is in Google's testing mode:** Google asks every
   test user to sign in again every 7 days (Mail then says "Reconnect it"), and
   only listed test users (up to 100) can connect. Opening Mail to every Kanbo
   customer needs Google's review of the Gmail permission, which includes a
   yearly third-party security assessment.
9. **To switch off:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0061_mail_undo.sql`,
   paste, **Run**. Every mailbox is disconnected; nobody's mail is touched.

### Step 23: Photos and faces on meetings (no database update)

Everyone in Kanbo gets a face. Anyone signed in without a photo is asked for
one: upload it, use the photo on the Google account they sign in with, or use
their LinkedIn photo (they sign in to LinkedIn once). A new account (made in
the last two days) can't put it off; anyone else can for a day. Calendar
meetings with teammates in them show their faces (up to three, then "+N"),
on Today, in Month and in the agenda. Kanbo never looks anyone up: only a
person's own sign-ins, with their say-so. Upload works without any of this;
the steps add the Google and LinkedIn buttons and the faces.

1. **Faces on meetings and the Google photo button: deploy two functions.**
   Paste into Terminal (it asks for a Supabase token: Kora › Danchappell7's
   Project › Edge Functions read and write):

   ```bash
   cd ~/Downloads/kora-app && git pull -q && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && supabase functions deploy calendar --no-verify-jwt --project-ref htnchiljplrnjkwimgla --use-api && supabase functions deploy profile-photo --no-verify-jwt --project-ref htnchiljplrnjkwimgla --use-api && echo "Calendar and photos deployed."; unset SUPABASE_ACCESS_TOKEN
   ```

2. **LinkedIn (optional, for the "Use my LinkedIn photo" button).**
   1. Open <https://www.linkedin.com/developers/apps/new>. App name `Kanbo`,
      LinkedIn Page: your company page (LinkedIn requires one), privacy policy
      `https://www.kanbo.co.uk/privacy`, a logo, tick the terms, **Create app**.
   2. **Products** tab › **Sign In with LinkedIn using OpenID Connect** ›
      **Request access** (granted straight away).
   3. **Auth** tab › **Authorized redirect URLs for your app** › add
      `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/profile-photo/callback` › **Update**.
   4. Still on **Auth**, copy the **Client ID**, then reveal and copy the
      **Primary Client Secret**. Paste this into Terminal; it asks for the
      token, the ID and the secret (nothing shows while you paste):

   ```bash
   read -s "SUPABASE_ACCESS_TOKEN?Supabase token: " && echo && export SUPABASE_ACCESS_TOKEN && read -s "LI?LinkedIn Client ID: " && echo && read -s "LS?LinkedIn Primary Client Secret: " && echo && supabase secrets set --env-file <(printf 'LINKEDIN_CLIENT_ID=%s\nLINKEDIN_CLIENT_SECRET=%s\n' "$LI" "$LS") --project-ref htnchiljplrnjkwimgla && echo "LinkedIn is on."; unset SUPABASE_ACCESS_TOKEN LI LS
   ```

3. **Check:** reload Kanbo. Anyone without a photo sees **Add your photo**;
   meetings with teammates show their faces once those teammates have photos
   (initials until then).

### Step 24: Kanbo CRM (database update 0062)

A full CRM at <https://www.kanbo.co.uk/crm>, for everyone in a workspace except
guests: companies, people, deals and your own objects, lists, boards, email and
calendar on every record, sequences, workflows, reports, Ask Kanbo, import and
export. The website already has it. Until step 2 runs, only Kanbo's own admin
sees **CRM** in the sidebar, and it opens a page saying it isn't switched on yet.
Two pastes switch it on for everyone. Nothing new is needed from Google, and
there are no new secrets. Everything is in
[docs/integrations/crm.md](docs/integrations/crm.md).

1. **Deploy eight functions** (about two minutes): `crm` itself (email, calendar,
   AI and automations), and seven you already have, which now know about the CRM:
   `api`, `mcp` and `slack-app` (your own tools, Claude, ChatGPT and Slack),
   `webhook-dispatch`, `notify` and `daily-reminders` (CRM notices by email and on
   your phone), and `ics-feed` (so a guest's calendar never shows the CRM's tasks).
   Nothing changes for anyone until step 2. Have your Supabase token ready: if
   you haven't kept one, make it at
   <https://supabase.com/dashboard/account/tokens> (**Generate new token**; if it
   asks what for: Kora › Danchappell7's Project › Edge Functions, read and write;
   copy it). Then paste this into Terminal. It asks for the token (nothing shows while
   you paste it; never paste it into a chat):

   ```bash
   cd ~/Downloads/kora-app && { [ -f supabase/functions/crm/index.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy crm --no-verify-jwt --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy webhook-dispatch --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy ics-feed --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notify --project-ref $R --use-api && echo "Step 1 is done. Now step 2."; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **Step 1 is done**. If it stops before that, run it again: what's
   already deployed is simply deployed once more.
2. **Run the database update.** This copies it (the update, its every-minute
   job and a check, in one):

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/deploy/crm_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>,
   paste, press **Run**. If Supabase asks "Potential issue detected", press
   **Run this query**: the file clears its own old copies before making new
   ones. You get one row: `0062` **true**, `crm` **true**, `not true` **none**.
   If it says `canceling statement due to lock timeout`, somebody was saving at
   that moment and nothing has changed: wait a minute and run it again. Anything
   else: nothing is broken; send me what it says. It's safe to run again.

   **Then start its every-minute job.** Open
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/integrations/cron/jobs>,
   find **kanbo-crm**, and switch **Active** off and then on again. Supabase's
   scheduler (pg_cron before 1.6.8) doesn't notice a job that arrives in an update
   as big as this one until something small changes it. Without this, the CRM only
   reads email and sends what's due while somebody has it open. Two minutes later,
   click **kanbo-crm**: there's a new line every minute, each **5 rows**. Do it each
   time you run this step.
3. **Open <https://www.kanbo.co.uk/crm>** and follow **Set up your CRM** on Home:
   connect your email (the Gmail you use in Mail is already there to pick),
   bring in a file from Attio or a spreadsheet, and add your first company. If
   something above didn't take, a line at the top of the CRM tells you, and
   nobody else, which step to do (so does **System status** in `/admin`).
4. **If teammates will connect Gmail, add them at Google first**: open
   <https://console.cloud.google.com/auth/audience> › **Test users** ›
   **Add users** › add their Gmail addresses › **Save**. Until Google reviews
   Kanbo, only the people listed there can connect (up to 100), and Google asks
   them to sign in again every 7 days. The CRM tells anyone else to ask you
   first. Teammates without Gmail connected can use everything else.
5. **Good to know:** if Claude or ChatGPT is connected to Kanbo, disconnect it
   there and connect it again to see the CRM tools. If you do Steps 17–19 or 21
   after this one, run step 2 here once more when they're in (they say so too).
6. **To switch off:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0062_crm_undo.sql`,
   paste, **Run**. This deletes everything kept in the CRM, so export it first:
   **CRM** › **Settings** › **Data** › Full backup › **Make a backup**. Kanbo's
   tasks and projects stay, the **CRM tasks** project among them. Guests still
   can't see that one.

---

### Step 25: Campaigns (database update 0063)

Newsletters and offers to thousands of people at once, in the CRM at
<https://www.kanbo.co.uk/crm/campaigns>: import contacts with what they agreed to,
design an email, choose who gets it, send it or pick a time, and see who opened it.
The emails go out through Amazon's email service (SES). **Nobody sees Campaigns, and
nothing is sent, until you switch it on for their workspace in step 8.** Three things
before that do touch the rest of Kanbo: the bigger database just below, step 2, which
also renews two functions you have already, and step 6, which also starts the CRM's
own every-minute job. Keep to this order, because each step needs the one before it.

**What you need first**

- **An Amazon (AWS) account that may send to anybody.** Sign in, open
  <https://eu-west-2.console.aws.amazon.com/ses/home?region=eu-west-2>, and check
  that the top right says **Europe (London)**. Then:
  - **Get set up** › **Request production access** › **Marketing**. Until Amazon
    says yes, a new account can only send to test addresses. The first answer
    comes within four days, and you can't change what you wrote before that. You
    can do the steps below while you wait.
  - If Amazon asks for a domain of yours on the way, give it `kanbo.co.uk`, and not
    the one you'll send from in step 9: Kanbo turns down a domain that was set up at
    Amazon by hand.
  - **Pricing plan** › **Cancel plan**, if it names a plan. New accounts start on
    one that costs more, and Kanbo doesn't need it.
  - Once Amazon has said yes, ask for 100,000 emails a day: open
    <https://eu-west-2.console.aws.amazon.com/servicequotas/home/services/ses/quotas>,
    choose **Sending quota**, and ask for an increase.
- **A second domain, only for the links in the emails.** Then a newsletter that
  spam filters dislike can't harm kanbo.co.uk. Buy it where you bought
  kanbo.co.uk, and switch on auto-renew: if it runs out, every link in every email
  already sent stops working, **Unsubscribe** too. Below it's called `example.com`.
- **A bigger database.** Open
  <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/settings/infrastructure>
  and choose **Small** as the compute size. All of Kanbo is away for about two
  minutes, so pick a quiet moment. The restart also starts the CRM's every-minute
  job (step 6 says what that does), so do it on the same day as the steps.
- **Supabase's Spend Cap off**, at <https://supabase.com/dashboard/org/_/billing>.
  With it on, nothing more can be saved anywhere in Kanbo once the database has
  filled 8 GB. Supabase can't warn you about costs, so put a reminder in your
  calendar to look at <https://supabase.com/dashboard/org/_/usage> once a month.

**The steps**

1. **Run the database update.** First check that the website's new version is
   there: <https://www.kanbo.co.uk/admin#campaigns> has a **Campaigns** panel that
   says "It isn't set up yet, and nobody can see it." If there's no such panel,
   stop here, because the new version isn't live yet. Then paste this into
   Terminal. It fetches the new files and copies the update, and it shows nothing
   when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0063-0063_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>,
   paste, press **Run**. If Supabase asks "Potential issue detected", press
   **Run this query**. You get one row: `0063` **true**, `not true` **none**.
   - `canceling statement due to lock timeout` or `deadlock detected`: somebody
     was saving at that moment, and nothing has changed. Wait a minute and run it
     again.
   - `Run 0062 (the CRM) first.`: do Step 24 first.
   - Anything else: send me what it says. It's safe to run again.
2. **Deploy four functions.** Two are new: `campaigns` sends the emails, and
   `campaign-events` answers the links in them and hears from Amazon which ones
   bounced. Two you have already, `crm` and `mail`: their new versions make sure that
   an email somebody writes in Kanbo never goes twice when the line to Google drops
   halfway. Have your Supabase token ready: if you haven't kept one, make it at
   <https://supabase.com/dashboard/account/tokens> (**Generate new token**; if it
   asks what for: Kora › Danchappell7's Project › Edge Functions, read and write;
   copy it). Then paste this into Terminal. It asks for the token (nothing shows
   while you paste it; never paste it into a chat):

   ```bash
   cd ~/Downloads/kora-app && git pull -q && { [ -f supabase/functions/campaigns/index.ts ] && [ -f supabase/functions/campaign-events/index.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy campaigns --no-verify-jwt --project-ref $R --use-api && supabase functions deploy campaign-events --no-verify-jwt --project-ref $R --use-api && supabase functions deploy crm --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mail --no-verify-jwt --project-ref $R --use-api && echo "All four are in. Now look at the address below."; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **All four are in**. If it stops before that, run it again. Then open
   <https://www.kanbo.co.uk/e/ping>. The page has one word on it: **Kanbo**. If you see
   Kanbo's own website instead, its new version isn't live yet. If you see anything
   else, paste the command again.
3. **Give the links their own address.** It's your second domain with `go.` in
   front of it.
   1. Open <https://vercel.com/danchappell7-gmailcoms-projects/kora/settings/domains>
      › **Add Existing** (or **Add Domain**) › type `go.example.com`, with your own
      domain after `go.` › leave it on **Production**, with no redirect › add it.
   2. Vercel shows you a record: a type (CNAME), a name (`go`) and a value. Add it
      where you bought the domain. At GoDaddy that's
      <https://dcc.godaddy.com/control/portfolio> › the new domain › **DNS** ›
      **Add New Record**.
   3. Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>
      › **Add new secret** › name `CAMPAIGN_LINK_HOST`, value `go.example.com`
      (yours, without `https://`) › **Save**.
   4. Open `https://go.example.com/e/ping` (yours). It says **Kanbo**. If it
      doesn't open, the record hasn't been found yet: that takes minutes, sometimes
      a few hours. Without `/e/ping` the address goes to www.kanbo.co.uk, and
      that's right.

   From now on keep three things in Vercel switched off, because each of them stops
   the Unsubscribe button in people's mail apps: **Attack Mode** and **Bot
   Protection** (both under **Firewall**), and **Pause production deployments** (in
   your team's **Settings** › **Billing** › **Spend Management**).
4. **Let Amazon make Kanbo's key.** One file does it all.
   1. At <https://www.kanbo.co.uk/admin#campaigns> press **Copy** beside "Where
      Amazon sends its news". There's a secret in that address, so keep it to
      yourself.
   2. Open <https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2#/stacks/create>.
      The top right says **Europe (London)**. If it doesn't, choose it there.
   3. **Choose an existing template** › **Upload a template file** › **Choose
      file**. In the window that opens press Cmd+Shift+G, paste
      `~/Downloads/kora-app/supabase/deploy/campaigns_amazon.yaml`, press Enter ›
      **Open** › **Next**.
   4. Stack name: `kanbo-campaigns`. **EventsAddress**: paste the address you
      copied. **KeyNumber**: leave it at 1. **Next**.
   5. At the bottom, tick the box that says it may create IAM resources (that's
      the key) › **Next** › **Submit**.

   After a minute or two it says **CREATE_COMPLETE**, in green. If it goes red,
   nothing is left half made: the **Events** tab says why, on the first red line.
   Delete the stack, put that right, and start again. "Unable to get mapping for
   ChooseLondonTopRight" means that it wasn't started in London.
5. **Put the key into Supabase.** On the same page open **Outputs** › the link
   beside **TheKey** › the one whose name starts with `KeyForKanbo` › **Retrieve
   secret value**. It shows two names, each with a value. Add both at
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>,
   under the same names, `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY` ›
   **Save**. Copy them straight from one page to the other, never into a chat or
   an email: whoever has them can send email as Kanbo. Nothing has to be deployed
   again. Now press **Check again** in `/admin`: "Amazon's key works" is green.

   If somebody may have seen the key, open the stack again › **Update** › **Use
   existing template** › make **KeyNumber** one higher, and do this step again
   straight away. The old key stops at once.
6. **Start the every-minute job.** Without it nothing goes out by itself. **The
   same paste starts the CRM's own job, kanbo-crm, if it isn't running yet** (Step
   24.2). From then on the CRM reads email and sends what's due by itself, day and
   night, and that includes what has been waiting. If you don't want that yet, stop
   here.

   ```bash
   pbcopy < ~/Downloads/kora-app/supabase/schedules/campaigns.sql
   ```

   Paste it into <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>
   and press **Run**. It says **Success. No rows returned**. (`Run 0063 (Campaigns)
   first.` means that step 1 isn't in.) Two minutes later open
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/integrations/cron/jobs>:
   **kanbo-campaigns** and **kanbo-crm** are both in the list, and when you click
   one there's a new line every minute. If **kanbo-campaigns** isn't there, do Steps
   5a and 5c, then this one again.
7. **Try everything.** In `/admin`, under **Campaigns**, press **Try everything**.
   It takes up to two minutes. These four turn green: "Amazon's key works",
   "Amazon lets us write to everybody" (only after Amazon's yes), "What Kanbo needs
   at Amazon is there" and "The address for links answers". A line that isn't green
   says what to do. Two things can't be right yet, and that's fine: "Amazon tells
   us what bounces" waits for step 9, and until step 8 the panel says that the
   every-minute job has never run, even though step 6 is done.
8. **Switch it on for your own workspace first.** In the same panel, under
   **Everybody else**, press **Turn it on** beside your workspace. Fill in "Emails a
   month the price includes". "Where the month stops" fills itself in, a fifth more, and
   you can change it: nothing more goes out after that until the next month, so a
   mistake can't run up a bill at Amazon. Press **Turn it on**. The owners and admins
   there now have **Campaigns** in the CRM's menu (if it isn't there, reload the page).
   Two minutes later "Going out" says that the job has just run.
9. **Add the domain it sends from.** In that workspace open
   <https://www.kanbo.co.uk/crm/campaigns/settings> › **Sending domains** › **Add a
   domain** › type `hello@news.kanbo.co.uk` › **Get its records**. Add each of them
   at GoDaddy, as in Step 21.3: in **Name** only the part before `.kanbo.co.uk`. The
   page looks again by itself, and says **Ready** within minutes, or sometimes a few
   hours. Don't use `send.kanbo.co.uk` or `reply.kanbo.co.uk`, which belong to
   Resend. If Kanbo says that the domain is already set up somewhere else, and you
   set it up at Amazon by hand, delete it there under **Identities** and add it here
   again.
10. **Try everything again.** Now `/admin` says **Everything works**. Then send
    yourself one: add a brand in the same Settings, press **New campaign**, design
    it, and choose **Send a test**. Look at it on your phone and press every link.
    **Unsubscribe** opens a page that says the link is from a test email and that
    nothing changes.
11. **Then a customer.** Do step 8 for their workspace, with the numbers you've
    agreed. Their owner or an admin does step 9 with the address their newsletters
    already come from, and **Copy it all for whoever looks after it** makes the
    message for the person who runs their website. "Before the first campaign" in
    their Settings lists the rest. It matters most that they import everybody who has
    unsubscribed before: Kanbo won't send until they have, or say that nobody ever
    has. A new domain starts at 1,000 emails a day, and that grows by itself on
    every good day. Only if it has already sent more than that from somewhere else,
    raise it in `/admin`, with **Daily limit** beside the domain.

**Canva, if you want it**

People who design their emails in Canva can bring them in from the first day, with a
file, and nothing has to be set up for that. In Canva they open the design › **Share** ›
**Download** › **HTML and images** (for a picture, **PNG**), and drop the file into a
campaign. A free Canva account is enough. The steps below add a shorter way: each person
connects their own Canva, chooses a design from a list in Kanbo, and gets its latest
version with one press after changing it. Kanbo only asks to look, so it can't change
anything in their Canva. You can do this at any time after step 8 above, and nothing
else waits for it.

1. **Make the app at Canva.** Use a Canva account whose email address belongs to Kanbo,
   because Canva looks at that later. Switch on two-step sign-in there first
   (<https://www.canva.com/help/login-verification/>): without it Canva doesn't let you.
   Then open <https://www.canva.com/developers/apps> › **Create an app** › **Anyone on
   Canva** (that can't be changed later) › name it `Kanbo`.
2. **Say what it may do.** In the app open **Outside Canva** › **Start integrating**. You
   come to **Configuration**:
   - **Integration methods**: switch on **Canva REST APIs**, and nothing else.
   - **Scopes**: tick **Read** beside `design:meta`, `design:content` and `profile`. Leave
     every **Write** empty.
   - **Return navigation**: leave it off.
3. **Give it the way back to Kanbo.** Open **Outside Canva** › **Redirect URLs**, and paste
   this into **URL 1**. It has to be the same to the letter:

   ```
   https://htnchiljplrnjkwimgla.supabase.co/functions/v1/campaigns/callback
   ```

4. **Put three secrets into Supabase**, at
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets> ›
   **Add new secret**, in this order:
   - `CANVA_ONLY_FOR`: the email address you sign in to Kanbo with. For more people, put
     commas between. Until Canva has approved Kanbo it may turn away everybody who isn't
     in your own Canva team, so until then nobody else is offered it.
   - `CANVA_CLIENT_ID`: the **Client ID** in Canva, under **Outside Canva** ›
     **Configuration** › **Credentials**. It starts with `OC-`.
   - `CANVA_CLIENT_SECRET`: press **Generate secret** in the same place. Canva shows it
     only once. Copy it straight across, and never into a chat, an email or a file.

   Nothing has to be deployed again. Press **Check again** in `/admin`: "People can connect
   their Canva" is green. It stands in the same list and isn't counted, because nothing
   that's sent needs it.
5. **Try it.** Open <https://www.kanbo.co.uk/crm/campaigns> › **New campaign** › **Choose
   from Canva** › **Connect to Canva**. Canva opens in a tab of its own and asks whether
   Kanbo may look at your designs. Say yes, and the first tab shows them. Choose one, and
   it's in your campaign. If Canva shows an error instead, look again at the address you
   pasted in number 3, letter by letter, and then at the scopes in number 2.
6. **Send it to Canva for approval.** In the app fill in the pages under **Release**, then
   press **Submit** under **Release** › **App status**. Canva wants to see:
   - a listing: a sentence and a short description, an icon (512 x 512, not see-through), a
     picture (2400 x 1800), and links to Kanbo's terms, its privacy page and a page with
     help that opens without signing in. Under **Behavior** choose **Outside Canva** ›
     **Start on a page**, and give it that page with help. Not "Start with Canva
     authorization": Kanbo turns away whoever doesn't start at its own button.
   - a login to Kanbo to test with, in a workspace of its own that has Campaigns and
     nobody's real contacts. Add its email address to `CANVA_ONLY_FOR`.
   - a short video of it, and answers to some questions. Canva asks for both in the ticket
     that it opens.
   - who's behind Kanbo. Everybody can see the name, email address, phone number and address
     you give there.

   While they look, nothing in the app can be changed. Count on six to ten weeks.
   Meanwhile customers bring their designs in as files.
7. **When Canva has said yes**, press **Release app** under **Release** › **App status**, and
   delete the secret `CANVA_ONLY_FOR`. From then on everybody who has Campaigns can connect
   their own Canva.

To take it away again, delete `CANVA_CLIENT_ID` and `CANVA_CLIENT_SECRET`. Nobody is offered
it any more, what they've brought in stays, and files still come in.

**What can go wrong without a sound**

| What happens | Where you see it |
|---|---|
| The every-minute job stops, so nothing goes out by itself | At the top of every Campaigns page; in `/admin`, under "Going out" and in **System status** |
| Amazon's news about bounces doesn't reach Kanbo | "Amazon tells us what bounces", when you press **Try everything**. A big campaign also stops by itself after the first 1,000 people, says "We can't see what's bouncing", and you get an email |
| Something in Vercel blocks the links, or their domain has run out | "The address for links answers" in `/admin`. Nobody can send a new campaign until it's right |
| One of a brand's DNS records is taken out, often by whoever makes a new website | Kanbo looks once a day. It stops sending from that domain, and emails the owners and admins there |
| Amazon stops our account, or its daily limit is used up | You get an email, and "Going out" says until when nothing goes out |
| A campaign stops by itself: too many bounces or spam reports, or the month is used up | Whoever scheduled it gets an email, and so do the owners and admins there. When only you can let it go on, you get one too. It's also on its own page, and in `/admin` under that workspace |
| Amazon's Essentials plan is on, which costs more | "Amazon's key works" in `/admin` names the plan |
| The database has filled 8 GB with the Spend Cap on | Nothing in Kanbo tells you before it happens. So keep the Spend Cap off |
| Canva doesn't take our keys any more: a new secret was made there, or Canva found the old one in a public place and switched it off | "People can connect their Canva" in `/admin`. "Everything works" stays, because sending goes on. Files from Canva still come in. After a new secret everybody connects their Canva once more |
| The address in Canva's **Redirect URLs**, or a scope, isn't quite right | Nowhere in Kanbo: `/admin` stays green, and it's Canva's own page that shows an error to whoever connects. So try it yourself after every change there |
| All of Kanbo together has had 4,500 files from Canva in a day (Canva stops at 5,000) | Nothing tells you. People read that they can bring in a file instead, or go on the next day |
| Canva has said yes, and `CANVA_ONLY_FOR` is still there, so nobody else is offered it | "People can connect their Canva" in `/admin` says so |

**After Supabase has been down**, check that nobody's unsubscribe was lost. Kanbo
keeps trying for almost two minutes, and then only writes it in its log, which
Supabase keeps for seven days.

1. Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/campaign-events/logs>,
   choose the time it was down, and search for `AN UNSUBSCRIBE WAS NEVER SAVED`. If
   it finds nothing, you're done.
2. Each line it finds ends with two numbers, like `(campaign 12, contact 3456)`. For
   each line, run this in the SQL editor with its own two numbers. Doing it twice
   does no harm.

   ```sql
   select public.mkt_svc_unsubscribe(12, 3456, 'one_click');
   ```

**When something needs a hand.** Each of these is run in the SQL editor, with the
workspace's own id in place of `THE-ID`. This finds it:

```sql
select id, name from public.workspaces order by name;
```

- **Somebody misuses a customer's login.** Turn Campaigns off for that workspace in
  `/admin` first: suspending the person, or taking them out of the workspace, doesn't
  stop what they've already scheduled. Then stop the links in what has gone out from
  there in the last seven days. A link that was pressed in the last few minutes may
  work once more, and **Unsubscribe** goes on working.

  ```sql
  update public.mkt_links set off_at = now() where off_at is null and campaign_id in (
    select id from public.mkt_campaigns
    where workspace_id = 'THE-ID' and started_at > now() - interval '7 days');
  ```

- **Two of a customer's campaigns stopped for bounces or spam reports in a week, and
  they've put it right.** Nothing more of theirs can go for seven days. If one of the
  two is still stopped, press **Let it go on** in `/admin`. If both are over, this lets
  the next one go. Keep the line with `status` in it: without that, their drafts would
  never be stopped for bad addresses again.

  ```sql
  update public.mkt_campaigns set let_go = 2
  where workspace_id = 'THE-ID' and let_go < 2
    and status in ('sent', 'cancelled')
    and finished_at > now() - interval '7 days';
  ```

- **A customer can't add their own domain, because somebody else typed it in and never
  proved it.** Make sure whose it is, then run this with the domain in place of
  `news.acme.example`. After that delete it at Amazon, under **Identities**, and the
  right customer can add it.

  ```sql
  update public.mkt_brands set domain_id = null, from_email = null
  where domain_id in (select id from public.mkt_domains where domain = 'news.acme.example');
  update public.mkt_domains set workspace_id = null where domain = 'news.acme.example';
  ```

- **A workspace has closed.** Its pictures stay in Supabase › **Storage** ›
  `campaign-images`, in the folder named after its id, until you delete that folder.

**To switch off:**

- One workspace: `/admin` › **Campaigns** › **Change** beside it › **Turn it off**,
  twice. Nothing goes out any more, not even what's scheduled or on its way. Their
  people, campaigns and results stay, and the links in what they've sent go on
  working. A campaign that was half sent carries on when you turn it back on, and
  nobody can stop it while it's off. So if it shouldn't go on, somebody there
  presses **Stop for good** on its own page before you turn it off.
- Everybody at once, or when `/admin` won't open (SQL editor):
  `update public.mkt_settings set enabled = false;` Later, turn each one back on in
  `/admin`.
- Full removal, **only if no real campaign has ever gone out**:
  `pbcopy < ~/Downloads/kora-app/supabase/rollback/0063_campaigns_undo.sql`, paste,
  **Run**. It deletes everything in Campaigns (to keep the people, press **Download**
  in **Contacts** first), and every link in every email ever sent stops for good,
  **Unsubscribe** too. To remove the CRM as well (Step 24.6), do this one first.

### Step 26: Report and Block (database update 0064)

*(Steps 26 to 29 can be done in one go: Step 30.)*

People can report what somebody wrote, a file, a person or something the AI wrote,
and they can block a teammate. Apple and Google both ask for this before they take
the phone app. **Nobody sees any of it until you've run this update.** It can go
before or after Step 25, and there's no secret to add.

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0064_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0064` **true**, `not true` **none**. (If it stops with an
   error, nothing has changed: wait a minute and run it again, or send me what it
   says.)
2. **Look at it.** Reload <https://www.kanbo.co.uk> and open a task where somebody
   else has commented: under their comment it now says **Report**.
3. **Renew two functions, the next time you have a Supabase token ready** (Step 25,
   number 2, says how to get one). Everything above works without this. It makes the
   daily email say what was reported and why, and it closes a small gap: without it,
   somebody who knows how to read what a website's server answers could work out that
   a person has blocked them.

   ```bash
   cd ~/Downloads/kora-app && git pull -q && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && echo "Both are in"; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **Both are in**. If it stops before that, run it again.

**Where the reports go**

- The workspace's owner and admins get a line in their Inbox and an email, and find
  the report under **Settings › Reports**. **Open** takes them to where it was, and
  there they can now remove anybody's comment or file on a task. The workspace's
  history says who removed whose.
- You get an email too, and find every report under
  <https://www.kanbo.co.uk/admin#reports>. Some were sent to Kanbo only, because
  they're about somebody who runs the workspace: nobody there knows about those, so
  they're yours to deal with.
- The emails say what kind of thing it was, in which workspace and why. They never
  say what it said, or anybody's name.
- The person it's about isn't told. The one exception is you: if somebody reports you
  and nobody else looks after Kanbo, you see it, and the window tells them so.
- Look at them within a day. The app stores expect a quick answer.

**What Block does.** The other person's comments, mentions and kudos stop reaching
whoever blocked them: Inbox, email, phone and CRM. In shared work their comments are
folded away. Tasks they assign and approvals they ask for still arrive. Only the
person who blocked sees it, under **Settings › Account**. The person they blocked
isn't told.

**To undo:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0064_report_block_undo.sql`,
paste, **Run**. It deletes every report and every block, and the record of who agreed
to the Terms and when. (If you ever run the update again after that, everybody starts
with nobody blocked.)

### Step 27: What the phone app needs from the server (database update 0065)

The database side of the phone app: which phones a person is signed in on, a key for
each of them that can tick off, move and add tasks and answer a comment and nothing
else, and the time zone somebody is in. **Nothing changes for anybody until numbers 1
and 2 are both done.** From then on a task that has a time (15:00) also sends its
person a notification at that time, on every device where they switched notifications
on. Settings › Notifications says when: at the time, 10, 30 or 60 minutes before, or
never.

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0065-0065_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0065` **true**, `not true` **none**. (If `not true` says
   `ends_with_the_sign_in`, that's fine too: Supabase kept one shortcut to itself, and
   Kanbo makes that check on its own.) Have you done Step 32 already and do you run this
   one again? Then run Step 32's number 1 again after it: otherwise bookings aren't counted
   on the app's icon.
2. **Renew six functions.** They need a Supabase token (Step 25, number 2, says how to
   get one):

   ```bash
   cd ~/Downloads/kora-app && git pull -q && { [ -f supabase/functions/device/index.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy notify --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && supabase functions deploy device --no-verify-jwt --project-ref $R --use-api && supabase functions deploy calendar --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mail --no-verify-jwt --project-ref $R --use-api && supabase functions deploy profile-photo --no-verify-jwt --project-ref $R --use-api && echo "All six are in"; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **All six are in**. If it stops before that, run it again.
3. **Let the app sign people in with Google.** Open
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/url-configuration>,
   under **Redirect URLs** press **Add URL**, paste exactly this and save:

   ```
   uk.co.kanbo.app://open
   ```

Notifications on the phones themselves also need a key from Apple and one from
Google. Those come once the two accounts are open.

**To undo:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0065_phone_app_undo.sql`,
paste, **Run**. Phones get no notifications any more, their widgets and buttons stop
working until the update is back and Kanbo is opened there once, and tasks no longer
ring at their time. No task or comment is touched.

### Step 28: Sign in with Apple, and invitations that move with the person (database update 0066)

Two things. **A** can be done now: somebody who was invited at one address can join
with the account they already have at another one, by opening the link in their
invitation while they're signed in. **B** waits for the Apple developer account:
**Continue with Apple** beside Google, on the website and in the app. Signing in with
a password, a Google account or an email link doesn't change with either, and nobody
sees an Apple button until the last switch in B is on.

**A. Now**

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0066-0066_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0066` **true**, `not true` **none**. (If it stops with an
   error, nothing has changed: wait a minute and run it again, or send me what it
   says.)
2. **Renew five functions.** They need a Supabase token (Step 25, number 2, says how to
   get one). The first puts the new link in invitations. The other four make the API,
   Slack, Notion and your AI know somebody by the address of their account, not by the
   one they were invited at:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && { [ -f supabase/functions/_shared/inviteClaim.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy invite-member --project-ref $R --use-api && supabase functions deploy api --no-verify-jwt --project-ref $R --use-api && supabase functions deploy mcp --no-verify-jwt --project-ref $R --use-api && supabase functions deploy slack-app --no-verify-jwt --project-ref $R --use-api && supabase functions deploy notion --project-ref $R --use-api && echo "All five are in"; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **All five are in**. If it stops before that, run it again.

An invitation that was sent before this has no such link. To give somebody one, send
theirs again from the team page.

**B. Once the Apple developer account is open**

1. **Send me the Team ID.** It's on <https://developer.apple.com/account>, under
   **Membership details**: ten letters and numbers. It isn't a secret. It has to be in
   the code before number 6.
2. **The app's own entry.** Open
   <https://developer.apple.com/account/resources/identifiers/list> and choose
   `uk.co.kanbo.app` (if it isn't there: **+** › **App IDs** › **App**, with exactly that
   as the Bundle ID). Tick **Sign in with Apple**, then **Save**.
3. **The website's entry.** On the same page: **+** › **Services IDs** › **Continue**.
   Description `Kanbo`, Identifier `uk.co.kanbo.web`, then **Register**. Open it again,
   tick **Sign in with Apple** and press **Configure**:
   - Primary App ID: `uk.co.kanbo.app`
   - Domains: `htnchiljplrnjkwimgla.supabase.co`
   - Return URLs: `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/apple/callback`

   Then **Done**, **Continue**, **Save**.
4. **A key.** Open <https://developer.apple.com/account/resources/authkeys/list>, press
   **+**, call it `Kanbo sign in`, tick **Sign in with Apple**, press **Configure** and
   choose `uk.co.kanbo.app`. Then **Continue**, **Register** and **Download**. Apple gives
   you the file once only. Leave it in Downloads until number 5 is done, then keep it
   somewhere safe, and never send it to anybody.
5. **Put the key in Supabase.** This copies it in the form Kanbo reads, and says which
   key it was. It should be the one you just made:

   ```bash
   f=$(command ls -t ~/Downloads/AuthKey_*.p8(N) /dev/null | grep p8 | head -1); [ -f "$f" ] || { echo "There's no AuthKey file in Downloads. Nothing was copied."; false; } && k=${${f:t:r}#AuthKey_} && k=${k[1,10]} && { printf '%s.' "$k"; base64 < "$f" | tr -d '\n'; } | pbcopy && echo "Copied: key $k"
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>,
   **Add new secret**, Name `APPLE_SIGNIN_KEY`, paste as the Value, **Save**. Then copy
   something else, so that the key isn't left on your clipboard.
6. **Three functions.** The first is new. The other two end somebody's Apple sign-in
   when they delete their Kanbo account, which Apple asks for:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && { grep -Eq 'team: "[A-Z0-9]{10}"' supabase/functions/_shared/appIds.ts || { echo "The Team ID isn't in the code yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy apple --no-verify-jwt --project-ref $R --use-api && supabase functions deploy delete-account --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && echo "All three are in"; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **All three are in**. Then open
   <https://htnchiljplrnjkwimgla.supabase.co/functions/v1/apple?action=check>. It asks
   Apple whether it takes the key, and should say `"website":"right"` and `"app":"right"`.
   If one says `"wrong"`, or you see `"ready":false`, the key or the Team ID isn't right:
   stop here and send me what it says. (`"no answer"`: wait a minute and load it again.)
7. **Let Apple pass our emails on.** People can hide their address from us. Apple then
   gives us one of its own, and passes on only what comes from an address it knows.
   Open <https://developer.apple.com/account/resources/services/list>, and beside **Sign in
   with Apple for Email Communication** press **Configure**, then **+**. Under Domains
   paste this, then **Next**, **Register**:

   ```
   kanbo.co.uk, send.kanbo.co.uk
   ```

   Both should get a green tick. The second is the one Resend sends from: if yours has
   another name at <https://resend.com/domains>, use that one.
8. **The last switch.** Open
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/providers>:
   - Switch **Allow manual linking** on and save. It lets people connect Apple to the
     account they have.
   - Open **Apple**, switch it on, put this under **Client IDs** and save. Leave the
     secret key empty: Kanbo doesn't use that part.

     ```
     uk.co.kanbo.web,uk.co.kanbo.app
     ```
9. **Look at it.** Open <https://www.kanbo.co.uk> in a private window. **Continue with
   Apple** is under the Google button. To connect your own account, sign in as you
   always do and go to **Settings › Account**. (If you press the button in the private
   window with another address than Kanbo knows, you get a new, empty account.)

**To undo:** first switch **Apple** off again under
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/providers>. The button
goes. Whoever only ever used Apple can still get in with **Forgot password?** and the
address their account has. Somebody who hid their address from us sees it under
**Settings › Profile**: ask them to add a password under **Settings › Account** before you
switch Apple off. That's all it takes for B.

To take out A as well: `pbcopy < ~/Downloads/kora-app/supabase/rollback/0066_getting_in_undo.sql`,
paste, **Run**. Links in invitations that are already out go back to working for their
own address only, and whoever has joined stays. Kanbo also forgets what it needs to end
an Apple sign-in, so don't run it while people still use Apple.

### Step 29: What stays when somebody deletes their account (database update 0067)

Work that somebody made for a team stays with the team when they delete their account.
Until now their name stayed on it, and their files stayed in storage for good. After
this step:

- What stays says **Former member** in place of their name: comments, the history, the
  bin and other people's Inbox. (An Inbox notice keeps the name when somebody else in
  the team is called the same: it says a name and nothing more, so it could be theirs.)
- A tick box under **Settings › Account › Delete account**, off unless they tick it:
  **Also delete my comments and the files I added**.
- Files that nobody can reach any more are removed. That includes what was deleted from
  the bin and has waited since: 500 a day, after the morning reminders.
- Google is told to end Kanbo's access to the mailbox and calendar they had connected.
- A client who was a guest stays a contact of the team: its CRM emails with them keep
  their name.

It's for accounts deleted from now on. What says a name from before keeps it. Two
small faults go with it: a reaction put the name of whoever reacted on a colleague's
comment (those comments get their writer's name back), and a report that has been dealt
with now really goes a year later, as the privacy policy says.

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0067-0067_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0067` **true**, `not true` **none**. (If it stops with an
   error, nothing has changed: wait a minute and run it again, or send me what it
   says.) From here on names go. The website says so, and shows the tick box, after
   number 2.
2. **Renew two functions.** They need a Supabase token (Step 25, number 2, says how to
   get one). The first deletes accounts. The second removes the files that are left,
   every morning:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && { [ -f supabase/functions/_shared/leaving.ts ] || { echo "The new code isn't in this folder yet. Nothing has changed."; false; }; } && read -s "SUPABASE_ACCESS_TOKEN?Paste your Supabase token, then press Enter: " && echo && export SUPABASE_ACCESS_TOKEN && R=htnchiljplrnjkwimgla && supabase functions deploy delete-account --no-verify-jwt --project-ref $R --use-api && supabase functions deploy daily-reminders --no-verify-jwt --project-ref $R --use-api && echo "Both are in"; unset SUPABASE_ACCESS_TOKEN
   ```

   It ends with **Both are in**. If it stops before that, run it again.
3. **Look at it.** Open
   <https://htnchiljplrnjkwimgla.supabase.co/functions/v1/delete-account?action=about>.
   It should say `"names":true,"content":true`. Asking deletes nothing. Then open
   **Settings › Account › Delete account**: the tick box is there. Close it again.

**To undo:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0067_leaving_undo.sql`, paste,
**Run**. The tick box goes by itself within a few minutes, and names stay again. What
already says Former member stays that way, and what was deleted stays deleted. The two
functions can stay as they are.

### Step 30: Steps 26, 27, 28 A and 29 in one go

*(Steps 30, 31 and 32 can be done in one go: Step 33.)*

Everything above that only waits for you, in two goes of a minute or so each. It
switches on **Report** and **Block**, joining a team with the account somebody already
has, and what stays when somebody leaves, and it gets the server ready for the phone
app. Each of those steps says what it does and how to undo it. Have you done one of them
already? Then this does no harm: what's there already stays as it is.

1. **Run the four database updates.** Paste this into Terminal. It fetches the new files
   and copies the updates, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0067_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0064`, `0065`, `0066` and `0067` **true**, `not true`
   **none**. (If `not true` says `0065 ends_with_the_sign_in`, that's fine too. If it
   stops with an error, nothing has changed: wait a minute and run it again, or send me
   what it says. After Step 32, this one comes with Step 32's number 1 again, as in
   Step 27.)
2. **Make a Supabase token.** Open <https://supabase.com/dashboard/account/tokens> and
   press **Generate new token**. Name `Kanbo`, expires in **7 days**, for the project
   **Danchappell7's Project**, and under Permissions **Edge Functions: Read and write**.
   Copy it. Don't send it to anybody, me included.
3. **Renew the functions.** Paste this into Terminal, press Enter, paste the token when
   it asks (nothing shows while you do) and press Enter again:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh
   ```

   It counts them, one line each, and ends with **All 14 are in.** If it stops before
   that, it says why: run the same line again.
4. **Look at it.** Reload <https://www.kanbo.co.uk>. Under somebody else's comment it
   now says **Report**, and **Settings › Account › Delete account** has a tick box.

### Step 31: New people can start straight away, and the CRM as the paid part (database updates 0068 and 0069)

**Do Step 30 first:** without it this update stops with "Do Step 30 first. Nothing has changed."

This step puts in two switches, both in /admin. They have nothing to do with each other.
Nothing changes for anybody you've approved until you turn one.

**The first switch: New people.** Today a new account waits until you approve it. Apple
doesn't take an app that ends there. The switch is under **/admin › New people**: **I
approve each one**, as now, or **Start straight away**. It arrives on **I approve each
one**.

Three things hold from the start, with the switch off too. Somebody you suspended can't come
back by deleting their account and making it again, also when their company's domain or an
old request is approved. An account that waits, or that you've suspended, can only write its
own name, its request and its yes to the Terms, and keeps at most 200 MB of files. And a
name is at most 120 characters.

With **Start straight away**:

- The website says **Create an account** where it says **Request access** now, and
  nobody sees the waiting page. Whoever makes an account and confirms their email
  address, or comes with Google or Apple, has a space of their own at once. People who
  are waiting already come in when they next open Kanbo.
- Until you approve them, what costs money or reaches other people stays closed, and
  Kanbo says so: the AI, campaigns, connecting Google or Outlook, sending email, Slack,
  Notion, API keys and webhooks, and public links to forms. They can invite five people
  a day, and keep 200 MB of files. What they do sends at most 30 emails a day, and five
  to any one person, and at most 30 notices a day to one person's phone; after that it's
  only in the Inbox. They can add 5,000 things or 50 MB a day, with nothing over 200 KB in
  one place: bringing in 2,000 tasks works.
- Nobody who had an account before a new person invited them is put in that person's team,
  whether you've approved them or they're still waiting: they get the email, and join by
  its button when they say yes. The same goes for anybody you've approved, whenever they
  made their account. Anybody else who makes an account after the invitation joins at once,
  as long as the switch is on and you haven't suspended whoever invited them. If the
  invitation's email made their account, or the day was full already, they can't invite
  others until you approve them.
- **Make owner** doesn't work for somebody new until you've approved them. (When an owner
  deletes their account, the team passes to the next person in it, as today.)
- Google lets 100 people in all connect to Kanbo until it has reviewed it, so those
  places stay yours to give.
- People you or your teams invite come in as they do today, with nothing closed.
- Whoever you suspended stays out, with a second account on the same address too, until
  you press **Approve**. So does somebody you turned down, if they had an account when you
  did: a request with somebody else's address in it shuts nobody out. An invitation from a team you know also lets
  them back in; one from somebody you haven't approved doesn't. (Somebody who hides their
  address with Apple can't be recognised.)
- To keep somebody out, suspend them: a deleted address can sign up again.
- **A brake:** after 100 new accounts in a day, new people wait for you again until
  midnight, and /admin says so. You can set another number. One mailbox counts once a day,
  and its second account waits until you've approved the first. One company's domain can use
  up a quarter of the number; more people from it wait. Somebody with four domains of their
  own can still use up a day: suspend them, and raise the number.

**The second switch: the CRM.** It's under **/admin › CRM**: **Every team has it**, as now,
or **Only the teams I choose**. It arrives on **Every team has it**. Kanbo itself (tasks,
projects, calendar, mail) stays free either way. With **Only the teams I choose**:

- Teams that have a CRM on the day you turn it keep it, with the note "Had it before it
  was paid". So do teams you've given Campaigns. Every other team hasn't got it until you
  open it for them.
- If you turn it off and on again later, every team stays as you chose it. Of the teams
  that began a CRM meanwhile, only those with records in it, or with Campaigns, keep it, and
  the note says so: having looked at it isn't enough.
- With more than 20 teams there's a box to find one by its name. The list shows 500 at
  most, and says when there are more: the box finds those too.
- For each team you choose **On**, **Trial** until the end of a day you pick (UTC), or
  **Off**, and you can keep a note. Nobody else sees the note, and the admin log keeps
  what you did.
- An owner or admin of a team without it can ask for it, with a line about why. You get an
  email, one a day for each team at most, and that team comes first in the list. You
  agree the price with them yourself: Kanbo shows no price and takes no money.
- Closing a team deletes nothing. Nobody on that team can open the CRM, and it stands
  still within seconds: no sequence, email, workflow or campaign goes out (only what is being
  sent at that moment still does), no mailbox is read into it, and what its own webhooks tell
  other services waits, for two weeks at most. Tasks made in it stay ordinary tasks: reminders of
  them open in Kanbo, and so do links in reminders sent before. Somebody who unsubscribes is
  still taken off, and files they deleted are still cleared away.
- Opening it again, after a day or a month, sends nothing that had piled up:
  - A campaign that was going out or should have gone by now, and a welcome email with
    people still in line for it, is paused until somebody in the team who may send lets it
    go on. It has as much longer for that as the team was closed.
  - Its mailboxes and calendars are read from where they were. The people and companies
    found there from before you opened it set off no workflow. What comes in after that does.
  - The steps of a sequence are as far off as they were the day it closed, and none goes
    before its mailbox and calendar have been read: whoever has answered or booked meanwhile
    is out of it first. If one of them has to be connected again, the steps wait, and its
    owner is told after an hour.
  - An email somebody had set for a moment that has passed isn't sent: it says so, with
    **Try again**. One for later goes when it was going to.
  - A workflow that was still to run, or was in the middle, with its AI steps and calls,
    doesn't go on: its run says so, with **Try again from the failed step**. What happened
    just before it closed, or a time in its schedule that passed, starts nothing. A wait that
    would have ended meanwhile is as far off as it was; a longer one ends when it was going to.
  - Its webhooks tell other services what had been waiting, in order, and whom its
    mailboxes found.
  - Closed for less than an hour, the emails and workflows that were waiting do go, a little
    late. Campaigns are paused, and the mailboxes are read first, as above.
- To give a team without the CRM their data, open it for them for a day: the export is in
  the CRM's own settings. (What was under way goes on that day too, so they may want to
  pause it first.) Kanbo's own export (tasks and projects) works for everybody.

Now the steps:

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0068-0069_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0068` **true**, `0069` **true**, `not true` **none**. (If it
   stops with an error, nothing has changed: wait a minute and run it again, or send me
   what it says. If `not true` says **0068 every_upload**, the rest is in, but the 200 MB can be got round:
   send me that, and leave the switch where it is.)
2. **Renew nine functions.** Paste this into Terminal, press Enter, paste a Supabase
   token when it asks (Step 30, number 2, says how to get one) and press Enter again:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh ai-assist calendar mail crm api mcp device daily-reminders invite-member
   ```

   It ends with **All 9 are in.** If it stops before that, run it again. The first switch
   can't be turned on before this. Don't turn the second one before it either: a team
   you close would still have some of what's under way sent.
3. **Let the confirmation emails through.** Open
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/auth/rate-limits>. The
   **emails per hour** start at 30, and after that nobody gets the email that lets them
   in. Put in **100** and save.
4. **Let new people in, when you want it.** Open <https://www.kanbo.co.uk/admin>. Under **New
   people**, press **Start straight away**. Then open the website in a private window:
   the button at the top says **Create an account**.
5. **Look in now and then.** The same place lists who came by themselves, those who
   asked for approval first. **Approve** opens everything to them, and to whoever they
   invited: it says how many. **Suspend** closes the account.

6. **Make the CRM the paid part, when you want it.** In the same place, under **CRM**, press
   **Only the teams I choose**. Look down the list: every team with a CRM says **On**.
   Change what should be different, and do it there again whenever you agree something with a
   team. Kanbo doesn't write to them when you do, so tell them yourself.

**To turn them off:** press **I approve each one**: whoever is in stays in, and new people
wait again. Press **Every team has it**: everybody has the CRM again, and what you
chose for each team is kept for the next time.

If you ever run 0026, 0041 or 0042 again, nothing of this needs to be run again. **If you
run the CRM's own paste again (Step 24), run this step's paste again straight after it:** it
takes the lock off the CRM, and /admin › CRM says so until you have. If you
switch on email from tasks (0060) or campaigns (0063) later, open /admin once
afterwards: that closes them to new people, and campaigns to teams without the CRM.

**To undo:** the second part first:
`pbcopy < ~/Downloads/kora-app/supabase/rollback/0069_crm_paid_undo.sql`, paste, **Run**.
Every team has the CRM again, and what you chose for each is gone. Then, if you want
the first part out too, `pbcopy < ~/Downloads/kora-app/supabase/rollback/0068_new_people_undo.sql`,
paste, **Run**. That switch goes, everything is as before, and whoever came by themselves
and wasn't approved waits again. The nine functions can stay as they are.

### Step 32: Booking links (database update 0070)

*(Steps 30, 31 and 32 can be done in one go: Step 33.)*

**First see whether it's time.** This only works with the version of Kanbo that may change
people's calendars. Until that version is out Kanbo only reads them, whatever you press
here or at Google. To see which one you have, paste this into Terminal:

```bash
cd ~/Downloads/kora-app && git pull -q && grep -c "CAL_WRITES: boolean = true" supabase/functions/_shared/calWrites.ts
```

- It says **1**: go on.
- It says **0**: stop here. Nothing is wrong and nothing is lost, but everything below would
  lead nowhere: nobody would be offered a link to make. Ask me for the version that may
  change calendars, and begin again when I've said that it's on the website. It's not a
  setting for you to change.

In the Calendar, everybody can make a link where somebody else picks a time that's free:
**Share times**, for times drawn on the calendar once, or a **Booking link**, for the same
hours every week. Whoever gets the link needs no account. What they pick goes into the
calendar, they get the invitation from Google or Outlook, and the Inbox says so. Until
this step is done, Kanbo shows nothing of it.

Kanbo has to be allowed to change calendars first: that's **Changing events from Kanbo** in
[CALENDAR_SETUP.md](CALENDAR_SETUP.md). Its numbers 1 and 2 say where Google's and
Microsoft's permission for that is looked after
(<https://console.cloud.google.com/auth/scopes> and <https://portal.azure.com>). Without it
nobody is offered a link to make, and this step does no harm.

1. **Run the database update.** Paste this into Terminal. It fetches the new files and
   copies the update, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0070-0070_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0070` **true**, `not true` **none**. (If it stops with an
   error, nothing has changed: send me what it says.)
2. **Put three functions in.** Paste this into Terminal, press Enter, paste a Supabase
   token when it asks (Step 30, number 2, says how to get one) and press Enter again:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh calendar book daily-reminders
   ```

   It ends with **All 3 are in.** If it stops before that, run it again. Then open
   <https://htnchiljplrnjkwimgla.supabase.co/functions/v1/calendar?action=about>:
   it says `"writes":true`. If it says `"writes":false`, the functions are still the older
   ones: do this number again.
3. **Try it.** Open <https://www.kanbo.co.uk/calendar>. Under **Booking links**, press
   **Booking link**, then **Make the link** and **See the page**. Book a time with another
   email address of yours: it's in your calendar, and the invitation has a link to move or
   cancel it. (Does it say **Let Kanbo change this calendar**? Press that first: Google or
   Outlook asks you once for each account. Is there nothing to press under **Booking
   links**? Look at the address in number 2 again. If that says `"writes":true`, it's Google's
   or Microsoft's permission that's missing: **Changing events from Kanbo**, numbers 1 and 2.)

Somebody who waits for your approval, or came by themselves and hasn't been approved
yet (Step 31), can't make one. One email address can book three times a day and gets at
most six emails a day from booking or moving, a booking can be moved three times, and
one link takes fifty bookings a day. One network (an office, a home) can book ten times a
day with each link, a hundred times in all, and take about a fifth of any one week of a link
(more where only a few meetings fit in it). Move or delete a booked meeting in Google or
Outlook itself, and Kanbo follows (an event that Outlook still keeps among its deleted ones
may take some minutes longer). Half a year after a meeting, Kanbo forgets who booked
it, in the Inbox too: `daily-reminders` sees to that every morning.

**To undo:** `pbcopy < ~/Downloads/kora-app/supabase/rollback/0070_booking_undo.sql`,
paste, **Run**. The links stop working and go. What was booked stays in the calendars.

### Step 33: Steps 30, 31 and 32 in one go

Everything above that only waits for you, in two goes of a minute or so each. Each of
those steps says what it does and how to undo it. The two switches of Step 31 arrive turned
off: new people still wait for you, and every team still has the CRM, until you turn them
in /admin (Step 31, numbers 3 to 6). Have you done one of these steps already? Then this
does no harm: what's there already stays as it is.

1. **Run the seven database updates.** Paste this into Terminal. It fetches the new files
   and copies the updates, and it shows nothing when it has worked:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && pbcopy < ~/Downloads/kora-app/supabase/deploy/0064-0070_one_paste.sql
   ```

   Open <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/sql/new>, paste,
   press **Run**. If Supabase asks "Potential issue detected", press **Run this
   query**. You get one row: `0064` to `0070`, each **true**, and `not true` **none**. (If
   `not true` says `0065 ends_with_the_sign_in`, that's fine too. If it says
   `0068 every_upload`, the rest is in, but send me that before you let new people start
   straight away. If it stops with an error, nothing has changed: wait a minute and run it
   again, or send me what it says.)
2. **Make a Supabase token.** Open <https://supabase.com/dashboard/account/tokens> and
   press **Generate new token**. Name `Kanbo`, expires in **7 days**, for the project
   **Danchappell7's Project**, and under Permissions **Edge Functions: Read and write**.
   Copy it. Don't send it to anybody, me included.
3. **Put the functions in.** Paste this into Terminal, press Enter, paste the token when
   it asks (nothing shows while you do) and press Enter again:

   ```bash
   cd ~/Downloads/kora-app && git pull -q && bash scripts/renew-functions.sh all
   ```

   It counts them, one line each, and ends with **All 15 are in.** If it stops before
   that, it says why: run the same line again.
4. **Let Kanbo change your calendars.** Open <https://www.kanbo.co.uk/calendar> and reload
   it. On the left, under each of your accounts, press **Let Kanbo change this calendar**.
   Google or Outlook asks you, once for each account. Google says first that it hasn't
   verified this app: choose **Advanced**, then the link at the bottom, **Go to
   htnchiljplrnjkwimgla.supabase.co (unsafe)**. That's Kanbo's own server. If there are
   boxes to tick, tick them all. Then drag a meeting of your own to another time: it has
   moved in Google too.
5. **Look at the rest.** Under somebody else's comment it now says **Report**, and in the
   Calendar, on the left, there's **Booking link** (Step 32, number 3, tries one out).

---

## Reference

### Which functions check for a signed-in user

This matches `supabase/config.toml`. Deploy the "no" rows with
`--no-verify-jwt`.

| Function | Gateway JWT check | Who calls it |
|---|---|---|
| `ai-assist`, `approve-access`, `create-checkout`, `customer-portal`, `email-send`, `invite-member`, `notify`, `slack-post` | yes | the signed-in app (`notify` `{kind:"drain"}` also takes the service-role key or `x-cron-secret`; `email-send` needs 0060) |
| `notion` | yes | the signed-in app; pg_cron every 10 minutes with the anon key (Vault `kanbo_anon_key`) and `x-cron-secret` |
| `health` | no | GitHub Actions uptime (every 10 min) and /admin › System status; answers ok/timings only, no data (needs 0047) |
| `api` | no | scripts and tools with a Kanbo API key (`kanbo_sk_…` / `kanbo_pk_…`), checked against its SHA-256; every query runs as the key's user under RLS |
| `webhook-dispatch` | no | pg_cron every minute, and the database right after a change, with `x-cron-secret` (anyone else gets 401) |
| `request-access`, `reset-password` | no | signed-out forms (throttled per email and per network) |
| `daily-reminders`, `slack-standup` | no | pg_cron with `x-cron-secret` (anyone else gets 401). Since 0048 `daily-reminders` has three jobs: the 07:30 due list, `{"mode":"drain"}` every minute and `{"mode":"digest"}` every 15 minutes |
| `delete-account` | no | the signed-in app: deleting checks the person's own token itself. The public pages ask it what a deletion does (`?action=about`) before anybody is signed in |
| `ics-feed` | no | calendar apps, with the person's private feed token |
| `public-form` | no | signed-out visitors to a public request form (token, honeypot and limits) |
| `book` | no | whoever has a booking link: the free times, and booking, moving or cancelling one (limits for each network, address and link; a guest's own link is checked against its SHA-256). Cancelling from the app checks the person's own token (needs 0070) |
| `calendar` | no | Google/Microsoft redirect back without a JWT. Every other action checks the user itself |
| `crm` | no | the signed-in app (it checks the person's own token and that they're on the workspace's team), pg_cron every minute with `x-cron-secret`, webhook addresses with a secret in them, and unsubscribe links (needs 0062) |
| `campaigns` | no | the signed-in app and `/admin` (it checks the person's own token and what they may do there), pg_cron every minute with `x-cron-secret`, Canva's redirect back without a JWT, and another system that brings people in, with a key of its own (`kmk_…`, checked against its SHA-256) (needs 0063) |
| `campaign-events` | no | whoever gets a campaign: every link in it comes here through `/e/` (`vercel.json`), signed, and so does a mail app's own Unsubscribe button. Also Amazon's bounces and spam reports, checked by a secret address, the topic and Amazon's signature (needs 0063) |
| `stripe-webhook` | no | Stripe, checked by signature |
| `metrics` | no | an external dashboard with `METRICS_TOKEN` |
| `slack-app` | no | Slack (the Kanbo Slack app), checked by the app's signing secret; acts only for linked people, as them, under RLS (needs 0049) |
| `profile-photo` | no | LinkedIn redirects back without a JWT. Every other action checks the user itself |
| `device` | no | the phone app's widget, share sheet and the buttons on its notifications, with a key of that phone's own (`kanbo_dk_…`, checked against its SHA-256); it can add, tick, move and answer, as that person, under RLS (needs 0065) |
| `apple` | no | Apple's page sends people back here with a form and without a JWT, and they go on to the website or the app. The iPhone app's own request is checked by the person's token (needs 0066) |
| `email-inbound` | no | Resend (the "Kanbo replies" team's webhook), checked by its Svix signature (`RESEND_WEBHOOK_SECRET`); acts only for the person an address belongs to, as them, under RLS (needs 0060) |

### The Terms, the AI and old versions of the phone app

**The Terms, once for everybody.** Kanbo can ask everybody to agree to the Terms the
next time they sign in or open it. Nobody is asked yet. When the text is settled and
on the website, put its date in `src/lib/termsVersion.ts` (`ASKED_SINCE`), and release
the website; the phone app has it from its next version. It needs Step 26.
A later date asks everybody again.

**When an old phone app has to be updated.** The app reads the lowest version that
still works from `public/app-version.json`, one number for each phone. Raise a number
only once the new version is in that phone's store for everybody: every older app is
shut out from then on, until it's updated. Putting the number back lets them in again.

**Before you ever add an AI key,** do Step 30. From then on the server refuses the
phone app for anybody who hasn't said yes to the AI there. Nothing changes on the
website.

### Vercel (the app)

These are set under Project → Settings → Environment Variables at
<https://vercel.com/danchappell7-gmailcoms-projects/kora/settings/environment-variables>.
The app redeploys automatically on every push to `main`.

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://htnchiljplrnjkwimgla.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | the project's anon key |
| `VITE_SENTRY_DSN` | optional, for error monitoring (Sentry › kanbo-web › Client Keys) |
| `VITE_SENTRY_TRACES_RATE` | optional, 0–1: how many page loads are timed (default 0.1 in production, 0.5 in previews; 0 = off) |
| `VITE_APP_ENV` | optional. Leave unset (it falls back to Vercel's environment), or set `production` for **Production only**: set for every environment, previews would report to Sentry as production |
| `VITE_BILLING_ENABLED` | leave unset to keep billing off |
| `VITE_DISABLE_SIGNUP` | set to `true` for invite-only |
| `VITE_ENABLE_GOOGLE` | `true` once the Google provider is configured in Supabase **and** Step 7e (Confirm email) is done; the button stays hidden until Supabase reports both |
| `VITE_GOOGLE_HD` | optional: a company domain for Google's account chooser (`yourcompany.co.uk`), or `off`. Unset = the one auto-approved domain, from `sign_in_hints()` (0047) |
| `VITE_VAPID_PUBLIC_KEY` | the **public** VAPID key (step 11b). Push stays hidden without it |

### Billing (Stripe), when you switch it on

1. In Stripe, create a monthly **Personal** price and a per-seat **Team**
   price, and copy both `price_…` IDs.
2. Add the secrets `STRIPE_SECRET_KEY`, `STRIPE_PRICE_PERSONAL`,
   `STRIPE_PRICE_TEAM` and `STRIPE_WEBHOOK_SECRET` at
   <https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>.
3. Deploy the three billing functions:

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy create-checkout --project-ref htnchiljplrnjkwimgla
```

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy customer-portal --project-ref htnchiljplrnjkwimgla
```

```bash
SUPABASE_ACCESS_TOKEN=<token> supabase functions deploy stripe-webhook --project-ref htnchiljplrnjkwimgla --no-verify-jwt
```

4. In Stripe, go to **Developers → Webhooks** and add
   `https://htnchiljplrnjkwimgla.supabase.co/functions/v1/stripe-webhook` for
   `checkout.session.completed`, `customer.subscription.updated` and
   `customer.subscription.deleted`.
5. Set `VITE_BILLING_ENABLED=true` in Vercel and redeploy.

### Calendar sync

The Google and Microsoft set-up is in `CALENDAR_SETUP.md`. Deploy `calendar`
with `--no-verify-jwt` (step 4). The Google/Microsoft redirect URL is
`https://htnchiljplrnjkwimgla.supabase.co/functions/v1/calendar/callback`.

The old way of connecting could let someone connect a colleague's calendar
to their own account by sending them the Google approval link. Switch it off
once the app update that finishes calendar connections itself is live. You
can tell the update is in when `grep -n "finishInApp: true" src/App.tsx` and
`grep -n "=== \"finish\"" src/App.tsx`, run in the project folder, both
print a line, and connecting a calendar on www.kanbo.co.uk shows "Google
calendar connected" (or "Outlook calendar connected"), with the provider's
name. The old way says just "Calendar connected". Then add this secret at
<https://supabase.com/dashboard/project/htnchiljplrnjkwimgla/functions/secrets>:

| Name | Value |
|---|---|
| `CALENDAR_APP_FINISH_ONLY` | `true` |

Don't add it before that app update is live, or connecting a calendar will
fail with "Couldn't connect that calendar".

**Several accounts and chosen calendars (0045).** People can connect more
than one Google or Outlook account and choose which calendars Kanbo shows
from each. Deploy the updated `calendar` function **first**, then run
`supabase/migrations/0045_multi_calendar.sql`: the old function can't save a
connection once 0045 has dropped the one-per-provider rule. No Google Cloud
change is needed. Outlook now also asks for `User.Read`, which the Azure app's
API permissions already list (CALENDAR_SETUP.md), and the standard sign-in
scope `profile`. Details, and what happens in between, are in
[calendar-accounts.md](docs/integrations/calendar-accounts.md).

**Changing events from Kanbo.** The Calendar page needs the updated `calendar` function and
one more permission from each account (Google's `calendar.events`, Microsoft's
`Calendars.ReadWrite`). The order, and where to press, are in `CALENDAR_SETUP.md` under
"Changing events from Kanbo". It needs the version of Kanbo that may change calendars: how to
see whether you have it is at the top there. There's no database update. The site and the function can go
out in either order: an older function is read from as before, and the page offers nothing
it can't do. To go back, deploy the older function: accounts that were allowed to write go
on being read.

### Local development

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm run dev
```

Checks before pushing: `npx tsc --noEmit -p .`, `npx vitest run` and
`npx vite build`. If the Supabase values in `.env` are left blank, the app
runs in demo mode.
