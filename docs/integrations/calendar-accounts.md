# Calendar accounts: several accounts, chosen calendars

People can connect **several calendar accounts** (a work Google account, a
personal Google account and an Outlook account, say). Inside each account they
choose **which calendars** Kanbo shows, not just the main one, and each
calendar keeps its own colour.

Where people find it: **Settings › Calendar & integrations › Connected
calendars**.

- There's one row per account, showing the email, the provider and "n calendars shown", with a dot in each shown calendar's colour.
- **Choose calendars** opens the account's own list. Each calendar has a tick box, a colour swatch, its name and a *Primary* badge on the main one. Each tick saves straight away, up to 25 calendars per account. Choosing none is allowed: the account stays connected but shows nothing. The tick boxes stay usable while a save is in progress, so keyboard and screen-reader focus stays on the box just pressed. A tick made meanwhile is saved straight after, and the latest choice wins. Only the 25-calendar limit disables boxes.
- Under each account it says what Kanbo may do with it: "Kanbo can add and change events here." or "Kanbo can only read this account.", with **Let Kanbo change this calendar**. That goes to Google or Microsoft and back, and the account keeps its place and its chosen calendars.
- **Disconnect** removes that account only.
- **Add Google account** and **Add Outlook account** are always there. Google and Microsoft always ask *which* account, so adding a second account of the same kind is just another click.
- If an account can't be read any more (access withdrawn, password changed), its row says so and has **Sign in again**, which keeps the account's place and its chosen calendars. A calendar that failed to load once says so too, and Kanbo tries again on the next sync.

What uses the calendars:

| Where | What changes |
|---|---|
| **Today** (the canvas) | Meetings from every shown calendar, in every account. Each has a thin left edge in its calendar's colour; hover shows the calendar's name, and screen readers hear it. |
| **Plan my day / auto-scheduling** | Busy time includes every shown calendar, so nothing is planned over a personal appointment from another account. |
| **Calendar** | Every shown calendar, in its own colour. One can be hidden **on this device only**: it's a "not right now" switch, and Settings decides what's connected. Events can be added, moved, changed, answered and deleted where the account lets Kanbo and the calendar is the person's to change. |

The same meeting in two shown calendars (a work invite copied to a personal
calendar, or a shared team calendar) shows **once**. Kanbo matches the
meeting's calendar ID and its start time, and shows the copy most can be done
with: in an account's own main calendar, one they made, then one they may
change, then an invitation they can answer; then one in another calendar.
The event says which other calendars it's in (`also`, `"<connection>|<calendar>"`).
In Calendar it goes when **all** of them are hidden; until then it has the name
and colour of the first that isn't.

Colours are the provider's own, with two exceptions. Two calendars that would
share a colour, in the same account or across accounts, get different ones
from Kanbo's palette. And every colour is re-toned to the theme's lightness,
like project colours, so it reads in light and dark mode. The colour is never
the only cue: the calendar's name is in the legend, the hover text and the
screen-reader text.

A calendar's colour is saved with the choice, so the Settings swatch, the
legend chip and the event edges always match, and adding or changing another
account never moves it. An account connected before 0045 has no saved choice
yet. The first time the app lists that person's accounts, the function saves
it as "just the primary calendar", in the colour Settings shows for it,
oldest account first. Settings still says *"Main calendar shown"*. Until that
save works (for example, the provider can't be reached), the account's swatch
and its events share one stand-in colour.

## What's stored, and where

`calendar_connections` (migration 0011, extended by **0045**):

| Column | Meaning |
|---|---|
| `id` | The connection's id. The app uses it to refer to one account. |
| `user_id`, `provider`, `account_email` | Unique per account: `(user_id, provider, lower(account_email))`. Before 0045 this was one row per provider. |
| `access_token`, `refresh_token`, `expires_at`, `scope` | OAuth tokens. They are **server-side only**. |
| `selected_calendars` | `[{id, name, color, primary}]`, at most 25. `NULL` means "the primary calendar only", which is what every connection made before 0045 has. The function saves `NULL` as `[the primary]` the first time it lists the person's accounts: the same calendar, now with a fixed colour. |

Both `calendar_connections` and `oauth_states` keep RLS on with **no
policies**, and 0045 also revokes every grant to `anon` and `authenticated`.
Only the `calendar` Edge Function (service role) reads or writes them. The
browser only ever sees a connection's id, provider, account email and its
calendar list or choice. Tokens never leave the server: not in responses, and
not in the function's logs.

## The `calendar` function

| Call | What it does |
|---|---|
| `GET ?action=connect&provider=google\|microsoft&finish=app` | The consent URL. With `upgrade=<connection id>` it goes straight to that account, to let Kanbo do more with it: the same row is renewed. It always shows the account chooser: Google `prompt=select_account consent`, Microsoft `prompt=select_account`. |
| `GET ?action=finish&state=…&code=…` | Saves the account, with what it was allowed (`canWrite`: Google lets people leave a box unticked). The same account again (any case) refreshes its tokens and keeps its id and calendar choice. A new account starts on its primary calendar, in a colour no other account uses. |
| `GET ?action=list` | `{ connections: [{ id, provider, accountEmail, selectedCalendars, canWrite }], multi, writes }`, with `canWrite` for each calendar too. It also returns the old field names (`account_email`, `created_at`) for apps from before this change. An account still on `NULL` is saved as `[its primary]` here, within 5 s per account, or left for next time. |
| `GET ?action=calendars&connection=<id>` | That account's calendars (Google `calendarList`, Microsoft `/me/calendars`) with id, name, colour, primary, access role and whether each is shown. |
| `POST { action: "select", connection, calendarIds }` | Saves the choice. Every id must be in the provider's own list, at most 25. Names and colours come from the provider, never from the request. |
| `GET ?action=events&start=…&end=…` | Every account × every shown calendar (or the primary), fetched in parallel: 6 at a time, 8 s per call, at most 60 calendars. Each event is tagged with `connectionId`, `calendarId`, `calendarName` and `color`. A failing account or calendar goes into `warnings`; the others still arrive. A busy calendar is read page by page (250 events each, four pages at most); one with still more comes with a warning that has `cut: true`. Each account's token is refreshed once and shared by its calendars. |
| `POST { action: "disconnect", connection }` | Removes that one account. `provider` on its own (the old way) removes every account of that provider. |

### Changing events

All are `POST`, for the person who's signed in, on an account of their own:

| `action` | What else is sent | What comes back |
|---|---|---|
| `create` | `connection, calendar, event, tell, key, tried` | `{ event }` |
| `made` | `connection, key, tried` | `{ event }`, or `null`: it isn't there |
| `change` | `connection, calendar, ref, etag, event, which, tell, anyway, back` | `{ event, series, before }` |
| `move` | `connection, calendar, ref, etag, to: { connection, calendar }, which, tell, anyway` | `{ event, series }` |
| `delete` | `connection, calendar, ref, etag, which, tell, note` | `{ ok }` |
| `answer` | `connection, calendar, ref, answer, which, tell, note` | `{ ok, event }` |
| `event` | `connection, calendar, ref` | `{ event }`, with how it repeats |
| `busy` | `connection, emails, from, to` | `{ people: [{ email, shown, busy }] }` |

- `which` is `this`, `following` or `all`. `series: true` says more than one event is different now, so the page reads its days again.
- `tell: true` emails the guests. Google can be told not to. **Outlook always tells them.** For an `answer` it's whoever asked who is told, and they are unless `tell` is `false`.
- `key` is the page's own id for a new event, and belongs to the form it's filled in with. When no answer came and it's asked for again, it goes under the same key, and the one that's there comes back. In other words by then, or for another calendar, `tried` names the calendars it was sent to before: what was made there gets the last words, or goes to the last calendar, so there's one in the end.
- `made` only looks: the page asks it about a new event whose answer never came, before it says that it isn't there. It works while writing is switched off too.
- `before` is the way back from a change: the event or series it was written to (`id`), what it wrote over (`put`, in Google's or Outlook's own fields, however long) and what it left there (`left`, from their own answer). The page sends it with an Undo as `back`. The event is read first, and only where every one of those fields is still what the change left is `put` written, with the version just read: the same call, a reminder by email, "tentative", the series' old first day. One of them differs, and nothing is written (`changed`). Times are compared as the moment and the zone, a rule by its days, people by their addresses, so a guest's answer since then doesn't stand in the way, and it stays. Only the fields a change can touch are taken. What somebody types keeps its limits.
- No `before` in the answer: the change can't be taken back from here, and the page says so at once. That's "this one and the ones after", "doesn't repeat" for all of a series, a call that Outlook adds, and a whole series that goes to other days or another time and had days of its own (left out, deleted, moved or changed by themselves). Were there none then and is there one by the time of the Undo, it's refused as `changed`. (In Outlook a whole series of another length counts as moved.)
- `anyway: true` says that somebody knows that days changed by themselves go back to the series' own time and words (`changed_days`, below).
- `note` goes along where there's a place for it: with an answer, with a cancellation in Outlook, and when an invitation is deleted in Outlook (it's declined with the note first). Google has none for a deletion, so the page doesn't ask for one there.
- An invitation is the person's own when the guest's address is the account's, or the calendar is the account's main one. In somebody else's calendar an event is shown with *their* answer, and an `answer` is refused (`no`).
- When the list that says which calendars are theirs to change can't be read, they all count as open: Google or Outlook refuses by itself, and the event goes back.
- Somebody else's meeting can't be changed or ended from a day on: `change` and `delete` with `following` are refused there (`no`).
- An `answer` and a `move` are for `this` or `all`, not for `following`.
- `etag` is the version the page had. If somebody has changed the event since, nothing is changed and the answer's `reason` is `changed`. An Undo isn't held to it: it looks at the fields.
- A refusal comes with words to show and a `reason`: `changed`, `gone`, `no` (it isn't theirs to change), `reconnect` (Kanbo may only read, or the sign-in has run out: an access token refused before its time is renewed once first), `unavailable`, `wrong`, `not_yet` or `changed_days`.
- `changed_days` (409, with `count`): nothing was done yet. A whole series to another account, and "this and the ones after", make a series anew, and a whole series at another time or by another rule (in Outlook of another length too) goes to other days: days that were changed by themselves would lose that. The page shows the words and asks; going on sends the same with `anyway: true`. A long series isn't read for ever: when it can't be told, the words say so.
- Somebody who hasn't been let in yet can't change anything (`reason: "not_yet"`).

Kanbo changes an event with "this and the ones after" by ending the old series the day
before and starting a new one; if the second part fails the first is put back. When no answer
comes, the second part is looked up by its id: there, it's done; certainly not, the first is put
back; and when that can't be told either, nothing is put back and the words say what may be there
twice. The same care goes for an event that's made in another calendar and taken away here: the
copy only goes again when the old one is certainly still there. Days that were
deleted from the series stay deleted, also when all of a series goes to another time: each goes where
the same one in the row goes, by days for a daily or weekly rule and by its month for a monthly or
yearly one. The one that was carried is always there, also where a deleted one would have been. Google has them in the series' rule. In Outlook they're taken out of it one by one,
forty at most: Microsoft's rules for calendars (MS-OXOCAL 3.1.4.7.3.5) say that another pattern
takes the exceptions with it, and Graph's pages don't say more. A series moves as far as the chosen
day does, from where that one stood: one at a time of its own takes the others along by as much as
it's moved, and the question says so. An event goes
to another account, or to another calendar where the provider can't move it, by being made
there and deleted here: its video call gets a new link and its guests are asked again. All
its guests go along, and whether they see each other. What can't go along is refused before
anything is done: a booked room, files (but for Google to Google), a guest whose address isn't
shown, and Outlook notes longer than Google takes.

On the page a change shows at once, and is put back, with the reason, when it's refused. A
deletion waits for as long as its message offers Undo, so that Undo is a real one. It goes with the
message, and at once when the page is closed or out of sight (another tab, another app: its message
goes too, and ⌘Z says that it has gone), before somebody signs out, here or on all devices, and
before an account is disconnected (`src/lib/cal/book.ts`). When the page is closed while a change of
the same event is still on its way, it goes without the version, which is another by then. It also
goes before its series is changed, moved or deleted as a whole, or from a day on: its day has
another id afterwards. "Doesn't repeat" for all of a series has no Undo, and the question says so. Nor has anything else whose answer comes without a `before`: the message says that it can't be taken back from here, and ⌘Z stops there. When something newer is done to a series, the message of what was done to it before goes; ⌘Z still has that, in its order. A deletion that's refused brings back what was typed in the event and not saved.
Several days of one series changed or deleted together with "all" or "the ones after" go as one, from the earliest. When no answer came, the page
reads its days again, since it may have been done.

Kanbo asks Google for `calendar.readonly` (to list calendars and read them) and
`calendar.events` (to change what's in them), and Microsoft for `Calendars.ReadWrite`.
What was given is kept in `calendar_connections.scope`. An account connected before this
only reads until its person presses **Let Kanbo change this calendar**.
Microsoft's request now also includes `User.Read`, so `/me`
can name the account (see below), and the standard sign-in scope `profile`, so
the id_token carries the sign-in name. `User.Read` is already in the Azure
app's API permissions (CALENDAR_SETUP.md, step 3.4), and `profile`, like
`openid` and `email`, needs no setting, so Outlook's
consent screen also lists reading the person's profile. The client ids and the
redirect URL are the same. What to add in Google Cloud and in Azure is in
CALENDAR_SETUP.md, under "Changing events from Kanbo".

### Which account was connected

Accounts are told apart by their address, so the function has to know it
before it saves anything. In order, it uses:

1. the `email` claim of the id_token the code exchange returns (we ask for
   `openid email`);
2. the provider's profile: Google `userinfo`, or Microsoft `/me` (`mail`,
   then `userPrincipalName`);
3. for Microsoft, the id_token's `preferred_username` (the sign-in name,
   which `profile` asks for).

If none of them names the account, **nothing is saved**, and the app says
*"Couldn't tell which Google account that was, so it wasn't connected. Please
try again."* (or Outlook). An empty address never matches an existing account,
so an account that can't be named can't overwrite another one's tokens. A row
saved without an address by the old function (likely for Outlook, whose `/me`
needed `User.Read`) learns it at its next token refresh when the provider
sends an id_token with it (Google does), so adding that account again is
recognised. If it doesn't, adding that account again lists it twice, and
disconnecting the unnamed row ("Outlook account") tidies it up.

One limit to know about: an Outlook calendar that **someone else** shared with
the account can appear in the list. Reading it needs Microsoft's
`Calendars.Read.Shared`, which Kanbo doesn't ask for. If someone ticks one,
it shows as "Couldn't load …" and everything else carries on. To support those
calendars later, add `Calendars.Read.Shared` to the Azure app and to the
function's Microsoft scope, and people reconnect.

## Order of deployment, and what happens in between

Deploy the updated **function first**, then run **0045**. The old function
saves connections with `ON CONFLICT (user_id, provider)`, and 0045 removes
that rule, so with 0045 in place and the old function still live, *connecting*
a calendar fails until the new function is deployed. Lists and events keep
working either way.

| Function | Database | What people get |
|---|---|---|
| old | before 0045 | Today's behaviour: one account per provider, primary calendar. |
| **new** | before 0045 | It still works. One account per provider (a second one replaces the first, and the app says so). Primary calendars only. "Choose calendars" isn't offered, and Settings says adding a second account of the same kind replaces the first. |
| **new** | **0045** | Everything above. |
| old | 0045 | Avoid: connecting fails. Deploy the function. |

The app copes with all of these. Against an old function it shows each
account's main calendar with no chooser. If the function can't be reached,
Settings shows nothing connected rather than an error.

## Demo mode

The demo has two example accounts:

- `daniel@foundrise.example` (Google): Work, Launch team, Interviews, and Holidays in the United Kingdom, which isn't ticked.
- `daniel.okai@outlook.com` (Outlook): Calendar, Family, and Birthdays, which isn't ticked.

Each calendar has its own colour and there's a believable month of meetings:
some repeat, some want an answer, one is over three days (`src/data/demoWeek.ts`).
Adding, moving, changing, answering and deleting work for the session, in memory
(`src/data/demoBook.ts`), and so do ticking, unticking and disconnecting. Maya's and
Theo's busy times can be seen. Today's
illustrative day is coloured by the same calendars. *Add Google account* in
the demo explains that connecting needs a Kanbo account.

## Tests

- `supabase/functions/_shared/calendars.test.ts`: provider lists, colours, validation, timeouts, de-duplication.
- `supabase/functions/_shared/calendar.functions.test.ts`: the whole function under a stubbed Deno. It covers several accounts, choosing, events with one broken, slow or revoked account, the behaviour before 0045, and checks that no token reaches a response or the logs. It also covers which account was connected (id_token, profile, an unnamed account refused, a blank row never matched), and that an account from before 0045 shows one colour in Settings and on its events, and keeps it.
- `supabase/functions/_shared/cal{Accounts,Event,Keeps,Read,Repeat,Write}.test.ts`: what's sent to a pretend Google and a pretend Outlook for each change, field by field, and refusals. `supabase/functions/calendar/write.test.ts`: the actions through the function, half a permission, more allowed later, a busy month.
- `src/lib/cal/{book,changes,useCalendar}.test.*`: changes shown at once, put back, one after the other, late answers, deletions. `src/data/demoBook.test.ts`: the demo.
- `src/components/integrations/CalendarAccountsPanel.test.tsx` (including ticks made while a save is in flight), `src/lib/calendars.test.ts`, `src/data/demoCalendars.test.ts`, the CalendarView, PlanView and planCanvas cases, and `store.test.ts` ("several accounts and a choice of calendars").
- Database: the PGlite replay runs 0045 twice on the real migration history, with legacy rows. It also runs on 0011 alone with a hand-made table that has no primary key, and on an empty database. It checks RLS and grants, uniqueness per account, the selection's shape and the 25 limit, and that re-running 0011/0043/0044 afterwards doesn't bring the old rule back.
