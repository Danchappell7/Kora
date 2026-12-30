# Kanbo CRM (database update 0062)

A full CRM inside Kanbo, at **/crm**. **CRM** is in Kanbo's sidebar (G K); **Back
to Kanbo** is at the foot of the CRM's own. Everyone in a workspace has it except
guests. It opens in light mode; the workspace menu (top left) switches it, and
Kanbo keeps its own setting.

## What it does

- **Companies, People, Deals**, and any objects of your own, with every kind of
  attribute, two-way links, formulas and AI attributes.
- **Lists** for a process (a pipeline, hiring, renewals): a record can be in many,
  with details that belong to that list.
- **Tables and boards**, with views of your own or for everyone.
- **A page for each record**: details, history, emails, meetings, calls, notes,
  tasks, files, comments.
- **Email and calendar**: every conversation and meeting on the right record, new
  contacts made from them, writing, scheduling, up to 50 people at once,
  sequences that stop when someone replies.
- **Workflows**, **reports**, **Ask Kanbo**, **import** and **export**.
- **Campaigns**, where Kanbo has switched it on: newsletters and offers to thousands of
  people at once ([below](#campaigns)).

CRM tasks are ordinary Kanbo tasks, in a project called **CRM tasks**, so they're in
My tasks too. Everyone in the workspace can read them, as with Kanbo's other shared
tasks; guests can't. Which records a task is about shows only to people who can
open those records.

## Switching it on

[DEPLOYMENT.md, Step 24](../../DEPLOYMENT.md): first one paste for the functions
(`crm`, and `api`, `mcp`, `slack-app`, `webhook-dispatch`, `notify`, `daily-reminders`
and `ics-feed`, which now know about it), then one for the database and its every-minute
job. Until the database part has run nothing changes for anyone, and only Kanbo's own
admin sees the link. If a part is missing, or the every-minute job is turned away, a line
at the top of the CRM tells that admin which step to do. It reuses what's already there:

| It needs | Which is |
|---|---|
| Gmail and Google Calendar | the mailboxes and calendars connected in Kanbo Mail and Calendar (Steps 22 and 23). No new permission from Google |
| AI | `ANTHROPIC_API_KEY`, as `ai-assist` uses, within the same daily limit |
| Workflows that email the team | `RESEND_API_KEY` and `REMINDER_FROM`, as Kanbo's own emails use (Step 3) |
| The every-minute job | pg_cron with the Vault secret `kanbo_cron_secret` and the function secret `CRON_SECRET` (Step 5) |

Without the function, records, lists, boards, notes, tasks, reports and import all
work; email, AI and automations say they'll switch on once setup is finished.

## Who sees what

- **Objects and lists**: the whole workspace, or chosen people, each with read,
  read and write, or full access. Owners and admins always have full access.
- **Email and meetings**: each person decides for their own mailbox. Teammates see
  who and when, the subject too, or can open the email. One conversation can be
  shared, or kept back, on its own.
- **What's stored from an email**: who, when and its subject. Never what it says:
  that's read from Google each time someone allowed to opens it.
- **A block list** keeps addresses and domains out of the CRM altogether.
- **Workflows, sequences and AI** work with what the person behind them can see.

## Limits

50,000 records per object; 200 attributes per object; files up to 25 MB. Per
mailbox: 12 automatic emails an hour, 200 a day, five minutes apart.

## Campaigns

Newsletters and offers from your own address, in your own look. It's there once Kanbo
has switched it on for your workspace ([DEPLOYMENT.md, Step 25](../../DEPLOYMENT.md),
database update 0063): **Campaigns** is then in the CRM's sidebar (G M). Owners and
admins have it, and choose in its **Settings** who else may write, or write and send.
Nobody else sees it.

Before the first one, in **Settings**:

1. **Add a domain**: type the address your newsletters come from. Kanbo shows the DNS
   records it needs, and **Copy it all for whoever looks after it** makes the message for
   the person who runs your website. They're mostly found within minutes, and can take a
   few hours.
2. **Add a brand**: its name, its look, and your company's name and address, which go at
   the foot of every email.
3. **Import everybody who has unsubscribed**, from the place you sent from before. Nothing
   can be sent until they're in, or you say that nobody ever has.

Then, each time:

- **Contacts**: **Import contacts** takes CSV and Excel files of the people who agreed,
  with how and when they did. No import ever brings back somebody who has unsubscribed.
  They're kept apart from the CRM's own People.
- **Audiences**: groups to send to, or to leave out. Rules fill themselves ("clicked
  something in the last 90 days"); a list is filled by you.
- **New campaign**: start from a layout, from scratch, from pasted HTML or from an earlier
  one. The list beside the email says what's still to choose: from, to, subject, design
  and when.
- **Send a test** puts it in your own inbox. **Send…** then shows how many people get it,
  and who's left out and why, before anything goes. For two minutes after that you can
  still stop it.
- **Its page** shows who opened, clicked and unsubscribed, and can send it again to those
  who missed it. Go by clicks: opens are an estimate.

Good to know:

- **Unsubscribe** is at the foot of every email, and works at once. If somebody asks you
  instead, use **Unsubscribe people…** in Contacts.
- **How many**: your workspace has a number of emails a month, shown in Settings. A new
  domain starts at 1,000 a day, which grows by itself on every good day, so a big
  campaign can take several days at first.
- **It stops by itself** when too many addresses don't work, or too many people report it
  as spam. Whoever scheduled it gets an email about it, and so do the owners and admins.
  Its page says why, and what to do.
- **Your booking system or shop** can add people by itself: **Connect another system**, in
  Settings.

## The connector and the API

Claude and ChatGPT can use the CRM through Kanbo's connector
([mcp.md](mcp.md#the-crms-tools)), and your own tools through the API
([docs/api](../api/README.md#the-crm)), always as the person who connected them.
They can't reach Campaigns.

- **The connector** finds and saves records, lists and notes, finds what was written or
  said, works out figures, comments, and makes tasks about records. People who connected
  before the CRM was switched on refresh the connection in Claude or ChatGPT to see its
  tools ([how](mcp.md#the-crms-tools)).
- **The API** does the same and more: comments, an attribute's past values, and setting up
  attributes, options, lists and kinds of record.
- **Webhooks** ([docs/api/webhooks.md](../api/webhooks.md#the-crms-events)) tell your own
  tools when a record or a list entry is added, changed or removed, or a note is added.
  Choose the events, and which kinds of record and lists, in Settings › Developers ›
  Webhooks. They carry ids, never names or values, and only for what the person who set
  the address up can still open. They need the `webhook-dispatch` function deployed with
  this release.

## Switching it off

Where Campaigns is in (0063), its own undo comes first, at the end of Step 25. Then
`supabase/rollback/0062_crm_undo.sql` deletes everything kept in the CRM and puts
the rest of the database back as it was. Export first: CRM › Settings › Data › Full
backup › **Make a backup**. Tasks stay in Kanbo, in the project they were in, which
guests still can't see. The link goes from everyone's sidebar the next time they open Kanbo.
