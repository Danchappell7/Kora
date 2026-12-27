# Mail in Kanbo (database update 0061)

Your own mailboxes inside Kanbo. **Mail** sits under Inbox in the sidebar
(G M; on a phone it's in More).

## What it does

- **Views** on the left: Important (Gmail's Primary inbox), News (Promotions),
  Notifications (Updates, Forums and Social), then any views of your own, then
  All (the whole inbox), Starred, Sent, Drafts, Spam and Bin. Unread counts come
  from Gmail.
- **Your own views** ("Investor updates"): **New view** › a name and a Gmail
  search, e.g. `from:@fund.vc OR subject:"investor update"`. Saved on this
  device, per mailbox.
- **Threads** in the middle, newest first, grouped Today / Yesterday / This week
  / Earlier, with search ("Search all mail" from Important and All).
- **Reading pane** on the right: every message of the thread (earlier ones
  folded), attachments to download, Reply / Reply all, Open in Gmail,
  Archive / Delete / Spam / Star / Mark unread, and **Make a task**: a task
  in your current workspace with the sender, the text and a link back to the
  email. Where the CRM is on and you may add people to it, **Add to CRM** opens
  the sender there, or a new person with their name and address filled in.
- **Compose** with the round button or C. Plain text, sent from the mailbox
  you're in, under its Gmail "send mail as" name.
- **Keys** (never while typing): J/K move, Enter opens, E archive, # delete,
  ! spam, U unread, S star, R reply, A reply all, C compose, / search, Esc closes.
- **Several mailboxes**: switch at the top of the views. Add one from Mail
  (**Add a mailbox**) or Settings › Calendar & integrations › Mail accounts.
- **Mail and calendar go together**: connecting a mailbox offers that account's
  calendar if it isn't in Kanbo, and connecting a Google calendar offers its
  mail. Each mailbox row in Settings shows whether its calendar is in too.

## Privacy and safety

- Kanbo never stores mail. The `mail` function reads Gmail each time you open
  something, with the account's token.
- Tokens live in `mail_accounts`, which only the server can read (no policies,
  no rights for signed-in people or anon), like calendar_connections.
- An email's HTML is shown in a sandboxed frame with a strict
  Content-Security-Policy: no scripts, forms or plugins, no external styles,
  and **no remote images until you press Show images** (they're how senders
  track opens). Links open in a new tab with no referrer.
- Replies get their In-Reply-To and References from Gmail on the server, never
  from the browser. Headers are one line each (no header injection), at most 50
  recipients.
- Disconnecting deletes Kanbo's copy of the tokens. It doesn't revoke Google's
  grant, because Google revokes per app, which would also cut off that account's
  calendar. To remove Kanbo entirely: <https://myaccount.google.com/permissions>.

## Who sees Mail

Google lets only the app's listed test users (up to 100) connect Gmail until it
has reviewed the Gmail permission (`gmail.modify`, a "restricted" scope: the
review includes a yearly third-party security assessment). Until then Mail shows
for Kanbo's admin, for anyone who has connected a mailbox, and in the demo; it
stays out of everyone else's sidebar, ⌘K and G M. Test users are asked by Google
to sign in again every 7 days. After Google's review, show it to everyone by
setting `mailOn` to true for all signed-in people in App.tsx.

## Not yet

Outlook mail (Microsoft Graph), Snoozed, Waiting on, Assigned to me / by me,
attachments in compose, rich-text compose, and one inbox across all mailboxes.

## Setup

DEPLOYMENT.md › Step 22.
