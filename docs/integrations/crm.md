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
- **New campaign**: start from a layout, from scratch, from a design made in Canva
  ([below](#bring-in-a-design-from-canva)), from pasted HTML or from an earlier one. The
  list beside the email says what's still to choose: from, to, subject, design and when.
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

### Bring in a design from Canva

What you've made in Canva can be a whole campaign, or a picture in one. A free Canva
account will do. **Choose from Canva** is in **New campaign**, in the list of things to
add, and beside **Choose a picture**. There are two ways:

- **With a file**, which always works. In Canva, open the design and choose **Share**,
  then **Download**. For an email, choose **HTML and images**. For anything else, choose
  **PNG**. Drop the file anywhere on your campaign, just as it is. (A single PNG goes on
  the email itself, where you want the picture.) If your computer has opened the ZIP
  already, drop its folder.
- **By connecting**, once Kanbo has switched it on. Press **Connect to Canva** and say yes
  in the tab that opens. Your designs are then in Kanbo, newest first. It's your own
  Canva: your colleagues don't see it, and connect theirs. Kanbo can look at your designs,
  and can't change anything there. **Disconnect** is under the designs, and in
  **Settings**.

What comes over:

- **An email design** comes in whole, and takes the place of the email that's there. Its
  words stay words, and its buttons work. Each page is an email of its own, so choose one.
- **Anything else**, such as a poster, a post or a slide, comes in as a picture of each
  page you choose, with your own blocks around it. Nothing in it can be pressed and
  nothing moves, so put a button under it. Say what matters most in words too: some people
  don't see pictures at first.
- **Canva Docs and Sheets** can't come in.
- **Your address and the unsubscribe link** are added at the foot of every email, so you
  can take Canva's own out.

**To finish**, beside the email, is what's left to do: where each button goes, what each
picture shows (for people who can't see it), and what's still Canva's sample, such as a
made-up address. Under it, **Already filled in** shows where every other button goes and
what the other pictures show. Look through it before you send, and put right there what's
wrong. Then send yourself a test, and open it on your phone as well. Mail apps
don't have every font, and on some phones columns stay side by side.

**Words that are too small.** On a phone a picture is only as wide as the screen, and its
words shrink with it. When a line that goes right across the design has more than about 50
letters in it, it's too small to read there. Make the words bigger in Canva and bring the
design in again, or take them out and write them under the picture, where they're always
big enough. If a picture looks soft, make the design 1,200 px wide.

**Changing it later.** You change a design in Canva, not here. Press **Edit in Canva**,
beside the email or the picture, and afterwards **Bring in the latest**. With a file,
download it again and drop it on the campaign, or press **Bring in a new file**. When a
colleague made it in their own Canva, ask them to download it for you. Undo brings back
the one before.

What you said a picture shows is kept. When nothing in the design has changed, nothing
changes here either. When anything has, Kanbo asks again where its buttons go, so this
week's class doesn't open last week's page. The old address is under each box, one press
away, and one press at the top of the list gives all those that look the same as before
their old addresses back. When several buttons with the same words go to one page, fill in
the first: under it, one press does the others. An address you put on a button in Canva
itself comes along each time, and Kanbo doesn't ask about it. While you're connected, Kanbo
says when a design has changed in Canva. It never brings anything in by itself.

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
