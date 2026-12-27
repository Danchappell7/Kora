# Kanbo API v1

Read and change your Kanbo tasks, projects, sections and comments, and your
team's [CRM](#the-crm), from your own tools and scripts. JSON over HTTPS, one API key per tool.

```
https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1
```

Connecting an AI app (Claude, ChatGPT, Cursor, your own agent)? Use the MCP
server instead, at `https://www.kanbo.co.uk/mcp`: paste the address, sign in,
press Allow. See [docs/integrations/mcp.md](../integrations/mcp.md). It runs on
this API, with the same keys and the same permissions.

The full reference, with every field and an example for every endpoint, is in
the app (**Settings › Developers › API reference**) and as an OpenAPI 3.1
document at [`/v1/openapi.json`](https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1/openapi.json)
(no key needed). Import that into Postman, Insomnia or a code generator.

## Quick start

1. In Kanbo, open **Settings › Developers** and choose **Create key**.
   Give it a name ("Zapier", "Reporting script"), choose where it works and
   whether it may change things, and press **Create key**.
2. Copy the key straight away. Kanbo keeps only a fingerprint of it, so it
   can't be shown again (if you lose it, revoke it and make another).
3. Try it:

```sh
export KANBO_API_KEY="kanbo_sk_…"            # your key
BASE=https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1

# who am I?
curl -H "Authorization: Bearer $KANBO_API_KEY" "$BASE/me"

# my open tasks, due this month
curl -H "Authorization: Bearer $KANBO_API_KEY" \
  "$BASE/tasks?assignee=me&status=todo,progress&due_before=2026-10-31"

# add a task to a project (the Idempotency-Key makes a retry safe)
curl -X POST "$BASE/tasks" \
  -H "Authorization: Bearer $KANBO_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"title": "Write the launch blog post", "projectId": "2b7e9c1d-…", "dueDate": "2026-10-16", "assigneeId": "me"}'

# move it on, then finish it
curl -X PATCH "$BASE/tasks/5e6f7a8b-…" -H "Authorization: Bearer $KANBO_API_KEY" \
  -H "Content-Type: application/json" -d '{"status": "review"}'
curl -X POST "$BASE/tasks/5e6f7a8b-…/complete" -H "Authorization: Bearer $KANBO_API_KEY"

# leave a comment
curl -X POST "$BASE/tasks/5e6f7a8b-…/comments" -H "Authorization: Bearer $KANBO_API_KEY" \
  -H "Content-Type: application/json" -d '{"body": "Draft is in the doc."}'
```

## Keys

| | `kanbo_sk_…` read & write | `kanbo_pk_…` read-only |
|---|---|---|
| GET requests | yes | yes |
| POST, PATCH, DELETE | yes | no (403) |

- **Personal key**: acts as you everywhere you can work: your Personal list
  and every workspace you're in.
- **Team key** (workspace owners and admins only): acts as you, but only
  inside that one workspace. Anything else answers 403 / 404. It stops
  working if you stop being an owner or admin there. Should the database
  rules that keep it there ever be missing (during maintenance), team keys
  answer 503 until they're back; personal keys carry on.
- Optional expiry (7 days to a year). Revoke a key at any time in
  Settings › Developers; it stops working at once. Owners and admins can see
  and revoke every team key in their workspace.
- A suspended or not-yet-approved account's keys stop working at once.
- Up to 25 live keys per person and 50 team keys per workspace.
- Both kinds are secrets. Use them from servers and scripts only. The API
  doesn't answer browsers' cross-origin (CORS) checks on purpose: a key in a
  web page can be read by anyone who opens it.

## Permissions

Every request runs **as the key's owner, with exactly their access** —
the same rules as the app, enforced by the database:

- You see what you can see in Kanbo; anything else is `404 not_found`.
- Guests can read and comment, but not create or edit (`403 forbidden`).
- Permanently deleting a task (`DELETE /tasks/{id}?hard=true`) is for
  workspace owners and admins (and you, for your own personal tasks). A plain
  `DELETE` archives instead, and `PATCH {"archived": false}` restores.
- A task always lives in its project's workspace; its assignee must be a
  member there (personal tasks: only you).
- **Project access** (once a workspace's owner switches it on, database update
  0058): a project is Whole workspace, Members only or Private, and you see,
  comment on or edit it as your role on it allows. A project you can't see is
  `404 not_found`; one you can see but not change answers
  `403 forbidden` "You can see this project but can't change it." (a task in
  it: "You can see this task but can't comment on it." when you can only
  view). An assignee must be able to see the task's project
  (`422 validation_failed`, "That person can't see this project."). Guests
  see only the projects they're on, and only those projects' people in
  `/members`. A sub-task moved to another project on its own (`PATCH` with
  `projectId`) becomes a task of its own there (`parentId: null` in the
  answer), as in the app; a task moved with its sub-tasks hands you any whose
  assignee can't see the new project, with no plan of theirs on it.

## Endpoints

| Method | Path | What |
|---|---|---|
| GET | `/me` | The key's owner and the key |
| GET | `/workspaces` | Workspaces you can reach, with your role |
| GET | `/members?workspace=` | A workspace's members (use `userId` as `assigneeId`) |
| GET | `/projects?workspace=&include_archived=` | Projects (`workspace=personal` for personal ones) |
| POST | `/projects` | Create a project |
| GET / PATCH | `/projects/{id}` | Read / update (name, emoji, colour, description, status, archived). Each project has `visibility` (`workspace`, `members` or `private`; `POST /projects` may set it, else the workspace's default); it's changed in Kanbo, not here |
| GET | `/sections?project=` | A project's sections, in board order |
| POST | `/sections` | Add a section |
| GET | `/tasks` | List and filter tasks (below) |
| POST | `/tasks` | Create a task (or a sub-task with `parentId`) |
| GET | `/tasks/{id}` | A task, with `subtaskIds` and `dependencyIds` |
| PATCH | `/tasks/{id}` | Update title, description, status, priority, dates, assignee, project, section, tags, estimate, archived |
| POST | `/tasks/{id}/complete` | Mark done (safe to repeat) |
| DELETE | `/tasks/{id}` | Archive (`?hard=true`: delete for good) |
| GET / POST | `/tasks/{id}/comments` | Read / add comments (`parentId` to reply) |
| | `/crm/…` | People, companies, deals, lists, notes and activity: see [The CRM](#the-crm) |
| GET | `/openapi.json` | The OpenAPI document (no key) |

Webhook management endpoints (`/webhooks…`) are described in
[webhooks.md](webhooks.md).

### Shapes

Field names are camelCase; dates are `YYYY-MM-DD`, times are ISO 8601 UTC
(`2026-10-05T09:30:00.000Z`); a missing value is `null`, never left out.
Every resource has an `object` field (`"task"`, `"project"`, …) and a `url`
that opens it in Kanbo. Tasks in someone's Personal list have
`workspaceId: null` and `projectId: "p-personal"`. A write to one task answers
with the task exactly as `GET /tasks/{id}` shows it (with `subtaskIds` and
`dependencyIds`) and its new `ETag`. Webhook payloads use the same shapes
(without `subtaskIds` / `dependencyIds`). A task made from a Slack message
with the Kanbo Slack app carries that message's link as `slackPermalink`
(read-only; `null` otherwise).

### Filtering tasks

| Parameter | Example | Meaning |
|---|---|---|
| `workspace` | `8f1c…` / `personal` | One workspace, or your Personal list |
| `project`, `section` | `2b7e…` | In this project / section |
| `assignee` | `me`, `none`, a user id | Assigned to |
| `parent` | a task id / `none` | Its sub-tasks / top-level only |
| `status` | `todo,progress` | One or more statuses |
| `due_before`, `due_after` | `2026-10-31` | Due on or before / on or after |
| `updated_since` | `2026-10-05T09:00:00Z` | Changed at or after (switches the order, see below) |
| `include_archived` | `true` | Include archived tasks |
| `q` | `launch` | Words in the title or description |
| `limit`, `cursor` | `100` | Paging |

Unknown parameters are refused (`400`), so a typo can't silently widen a query.

## The CRM

`/crm/…` reaches the CRM in your workspace with the same keys. You get what the
key's owner has in Kanbo: kinds of record they can't open aren't there, ones they
can only read can't be changed (`403`), and guests have no CRM (`403`). Until the
CRM is switched on, every one of these answers `404`, "The CRM isn't switched on."

| Method | Path | What |
|---|---|---|
| GET | `/crm/objects` | The kinds of record: `people`, `companies`, `deals` and your own (`include=attributes` for their attributes too) |
| GET | `/crm/objects/{object}` | One kind, with its attributes: slugs, types, options, which are required or unique |
| GET / POST | `/crm/objects/{object}/records` | List and filter records / create one |
| POST | `/crm/objects/{object}/records/upsert` | Create or update, matched on a unique attribute |
| GET / PATCH / DELETE | `/crm/records/{id}` | Read / change / delete a record (deleting can't be undone here) |
| GET | `/crm/records/{id}/entries` | The lists it's in |
| GET | `/crm/records/{id}/values/{attribute}` | What one attribute was: each change, from what to what, who by and when |
| GET / POST | `/crm/records/{id}/notes` | Read / add notes |
| GET | `/crm/notes` | Every note you can read, newest first |
| GET / DELETE | `/crm/notes/{id}` | Read / delete a note |
| GET / POST | `/crm/records/{id}/comments` | Read / write comments (`mentions` tells people, `replyTo` answers one) |
| DELETE | `/crm/comments/{id}` | Delete a comment |
| GET | `/crm/records/{id}/activity` | What happened: emails, meetings, calls, notes, comments, changes |
| GET | `/crm/records/{id}/tasks` | Its open tasks (`done=true` for finished ones too) |
| GET / POST | `/crm/tasks` | Tasks about records (by `record`, `assignee`, `due`, `done`) / create one linked to up to 100 records |
| GET | `/crm/search?q=` | Every kind of record at once, best match first (`objects=people,companies` for some) |
| GET | `/crm/search/activity?q=` | Notes, comments, tasks, calls, emails and meetings by their words |
| GET | `/crm/report` | A count, sum, average, smallest or largest, in all or for each of something |
| GET | `/crm/lists`, `/crm/lists/{list}` | The lists / one, with its own attributes |
| GET / POST | `/crm/lists/{list}/entries` | Who is in a list / add a record, or with `once: true` add or update it |
| GET / PATCH / DELETE | `/crm/entries/{id}` | Read / change / remove an entry (the record stays) |
| GET | `/crm/entries/{id}/values/{attribute}` | What one of the list's attributes was, like the steps somebody has been through |

And to set it up, for people with full access in Kanbo (kinds of record: the
workspace's owner and admins):

| Method | Path | What |
|---|---|---|
| POST | `/crm/objects` | Create a kind of record |
| POST | `/crm/lists` | Create a list, with its attributes if you like |
| POST | `/crm/objects/{object}/attributes`, `/crm/lists/{list}/attributes` | Add an attribute |
| GET / PATCH | `/crm/attributes/{id}` | Read / rename, change or archive one |
| POST | `/crm/attributes/{id}/options` | Add an option, or a stage |
| PATCH | `/crm/attributes/{id}/options/{option}` | Rename, change or archive one |

`{object}` and `{list}` are a slug or an id. If you have a CRM in more than one
workspace, add `?workspace=<id>` to the paths that use one.

### Example: a website form

Somebody fills in the form on your site. Add them (or update them, if you know
that address already), then put them in the "Web enquiries" list, whose own
attribute here is a "Step":

```sh
# 1. add the person, or update the one with this email address
curl -X POST "$BASE/crm/objects/people/records/upsert" \
  -H "Authorization: Bearer $KANBO_API_KEY" -H "Content-Type: application/json" \
  -d '{"match": "email_addresses", "values": {"email_addresses": ["priya@acme.com"], "name": "Priya Shah", "job_title": "Buyer"}}'
# → 201 {"object": "crm_record", "id": "4a5b6c7d-…", "name": "Priya Shah", …, "outcome": "created"}

# 2. put them in the list; once: true means filling it in twice doesn't add them twice
curl -X POST "$BASE/crm/lists/web_enquiries/entries" \
  -H "Authorization: Bearer $KANBO_API_KEY" -H "Content-Type: application/json" \
  -d '{"recordId": "4a5b6c7d-…", "values": {"step": "New"}, "once": true}'

# 3. keep what they wrote
curl -X POST "$BASE/crm/records/4a5b6c7d-…/notes" \
  -H "Authorization: Bearer $KANBO_API_KEY" -H "Content-Type: application/json" \
  -d '{"title": "Website form", "text": "Could you call me about a studio in March?"}'
```

Call this from your server, never from the page itself: anyone can read a key in a
web page. `GET /crm/lists` has your lists' slugs, and `GET /crm/lists/{list}` a
list's attributes. If somebody comes back, `"step": "New"` puts them back to New;
leave `values` out to keep them where they are.

### Values

Attributes are keyed by slug in `values`. In a write, send only the ones you mean.

| Type | You get | You send |
|---|---|---|
| `text`, `email`, `phone`, `domain`, `url` | `"acme.com"` | The same (tidied: `https://www.acme.com/about` is kept as the domain `acme.com`) |
| `number`, `currency` | `1200.5` | A number. A percentage is a fraction: `0.2` is 20% |
| `rating` | `4` | 1 to 5 |
| `checkbox` | `true` | `true` or `false` |
| `date` | `"2026-12-31"` | The same |
| `timestamp` | `"2026-12-31T09:00:00.000Z"` | ISO 8601 with its zone |
| `select`, `status` | `{ "id": "won", "title": "Won" }` | The title or the id |
| `name` | `{ "first", "last", "full" }` | A full name, or `{ "first", "last" }` |
| `location` | `{ "line1", "city", "region", "postcode", "country" }` | The same, any of them |
| `user` | `{ "id", "name", "email" }` | An email address, an id, or `"me"` |
| `record` | `{ "id", "objectSlug", "name" }` | An id, or a unique value such as an email address or a domain |
| `formula`, `interaction`, `strength` | Kanbo works these out | Nothing: they're read-only |

- An attribute with `multi: true` holds a list, and is `[]` when it's empty; any
  other is `null`. `null` or `[]` clears one.
- A list you send **replaces** what's there. To change part of it, send
  `{"add": [...], "remove": [...]}`.
- What you get can be sent back as it is, with two exceptions. Leave out the
  read-only attributes (`readOnly: true` on the attribute). And a record shows up to
  100 links per attribute, and 20 in a page of records; when there are more,
  `moreLinks` has the full count, like `{"team": 340}`. Sending that shortened list
  back would drop the rest, so use `add` and `remove`.
- A linked record you can't see has `name: null`. So has a teammate who has left. Either
  can stay where it is, but can't be newly chosen.
- Text can be up to 50,000 characters. Control characters are taken out.
- In an upsert, the matched attribute gains the values you send and keeps its others.

### Setting it up

```sh
# an attribute with options
curl -X POST "$BASE/crm/objects/companies/attributes" \
  -H "Authorization: Bearer $KANBO_API_KEY" -H "Content-Type: application/json" \
  -d '{"title": "Tier", "type": "select", "options": ["Gold", {"title": "Silver", "color": "blue"}]}'

# a list with steps of its own
curl -X POST "$BASE/crm/lists" \
  -H "Authorization: Bearer $KANBO_API_KEY" -H "Content-Type: application/json" \
  -d '{"name": "Renewals", "object": "companies", "attributes": [{"title": "Step", "type": "status", "options": ["To do", {"title": "Renewed", "outcome": "won"}]}]}'
```

- `type` is one of the types above, apart from the three Kanbo works out. A `status`
  needs its `options`, a `record` the `objects` it links to; with `inverse:
  {"title": …}` the link shows from the other side too. A `currency` takes `currency`,
  a `number` can be a `percent`. `multi`, `required` and `unique` are true or false.
- An attribute's slug and type stay as they were made.
- Nothing is lost by a change: a renamed option keeps its id and shows its new title
  everywhere, and one you archive stays on the records that have it.
- Deleting an attribute, an option, a list or a kind of record is only in Kanbo, and so
  is choosing who can see what. Writing a formula is too.
- Options are added one at a time. If two people add one at once, both stay.

### Comments and tasks

- A comment is plain text, written by the key's owner. Everybody who can see the record
  can read it; one with an `entryId` is only for people who can see that list. People in
  `mentions` are told, unless they can't see the record.
- You can delete your own comments, and with full access to the record anybody's. Notes and
  comments can't be changed here, only in Kanbo.
- `POST /crm/tasks` makes an ordinary Kanbo task: change it with
  [`/tasks/{id}`](#endpoints). It's yours unless you give an `assignee`.

### Figures

```sh
# the value of open deals, by stage
curl -G "$BASE/crm/report" -H "Authorization: Bearer $KANBO_API_KEY" \
  --data-urlencode 'object=deals' --data-urlencode 'measure=sum' --data-urlencode 'of=value' \
  --data-urlencode 'by=stage' --data-urlencode 'filter={"stage": {"not_in": ["Won", "Lost"]}}'
# → {"object": "crm_report", "total": 48200, "currency": "GBP", "rows": 31, "groups": [{"key": "lead", "label": "Lead", "value": 12700}, …]}
```

- `measure` is `count` (the default), `sum`, `avg`, `min` or `max`; all but a count need
  `of`, a number, currency or rating attribute.
- `by` is an attribute, `$created_at` or `$created_by`. For a date, `every` splits it by
  `day`, `week`, `month` (the default), `quarter` or `year`, in your own time zone. For
  anything else you get the 50 largest, and what's left as "Other".
- It's worked out from what the key's owner can see, up to 50,000 at once. Formulas and
  what Kanbo works out (the last interaction) can't be used.

### Filters, sorts and pages

`GET /crm/objects/{object}/records` and `/crm/lists/{list}/entries` take `filter`
(JSON, URL-encoded), `sort`, `q`, `limit` and `cursor`. It's all worked out in the
database, so ask for what you need instead of reading everything.

```sh
# open deals worth 1000 or more, highest first
curl -G "$BASE/crm/objects/deals/records" -H "Authorization: Bearer $KANBO_API_KEY" \
  --data-urlencode 'filter={"stage": ["Lead", "In progress"], "value": {"gte": 1000}}' \
  --data-urlencode 'sort=-value'
```

- A value on its own means equal, a list means any of these, `null` means empty.
- Operators: `eq`, `not`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `contains`,
  `starts_with`, `empty`. Several on one attribute must all hold.
- All conditions must hold. For either, `{"$or": [{…}, {…}]}`; `$and` works too.
- Besides attributes: `$name`, `$id`, `$created_at`, `$updated_at`, `$created_by`,
  and `$list` (records in a list, by its slug).
- In a list, slugs are the list's own; the record's have `record.` in front:
  `{"step": "New", "record.job_title": {"contains": "buyer"}}`.
- `sort` is one slug, `$name`, `$created_at` or `$updated_at`; `-` in front for
  descending; empty values come last. The default is `-$created_at`.
- Up to 20 conditions, and 50 values in a list. Formulas can't be filtered or sorted by.

### When something's wrong

Errors name the attribute and say what it takes:

```json
{ "error": { "code": "validation_failed", "status": 422, "message": "Some fields need attention.",
  "details": { "fields": { "values.stage": "\"Leed\" isn't one of the stages for Stage. Use one of: Lead, In progress, Won, Lost." } } } }
```

A value another record already has in a unique attribute is a `409 conflict`, with
that record's id in `details.recordId`.

## Pagination

Lists look like `{ "object": "list", "data": [...], "nextCursor": "…", "hasMore": true }`.
Pass `nextCursor` back as `?cursor=` with the **same filters**; `limit` is
1–100 (default 50). Tasks come newest first; projects, members and comments
oldest first.

```js
let cursor = null, all = [];
do {
  const url = new URL(`${BASE}/tasks`);
  url.searchParams.set("workspace", workspaceId);
  url.searchParams.set("limit", "100");
  if (cursor) url.searchParams.set("cursor", cursor);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.KANBO_API_KEY}` } });
  const page = await res.json();
  all.push(...page.data);
  cursor = page.nextCursor;
} while (cursor);
```

### Keeping a copy in sync

`GET /tasks?updated_since=<time>` returns tasks changed at or after that time,
**oldest change first**, so you can page through and remember the last
`updatedAt` you saw. Ask again from a minute or so before it (changes made in
one transaction share a time) and skip ids you already have. Deleted tasks
don't appear in lists: use the `task.deleted` webhook to hear about them, or
`include_archived=true` to see archived ones.

When you write back, send the task's last `ETag` as `If-Match` (see
[Safe edits](#safe-edits-if-match)) so you never overwrite something someone
changed in Kanbo after you read it.

## Errors

```json
{ "error": { "code": "validation_failed", "message": "Some fields need attention.", "status": 422,
             "requestId": "req_4f9a1c2b7d3e8a60", "details": { "fields": { "dueDate": "Use a date like 2026-10-31, or null." } } } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `bad_request` / `invalid_body` | A bad query parameter or cursor; the body isn't a JSON object |
| 401 | `unauthorized` | No key, or it's revoked, expired or its owner can't use Kanbo |
| 403 | `forbidden` | Read-only key writing; team key outside its workspace; not allowed (e.g. a guest editing) |
| 404 | `not_found` | Doesn't exist, or you can't see it |
| 405 | `method_not_allowed` | Wrong method (see the `Allow` header) |
| 409 | `idempotency_in_progress` / `conflict` | The first request with this Idempotency-Key is still running; or (`conflict`, `details.idempotency: "applied"`) it was carried out but its answer was lost |
| 412 | `precondition_failed` | `If-Match` didn't match: it changed since you read it |
| 413 | `payload_too_large` | Body over 64 KB |
| 415 | `unsupported_media_type` | Send `Content-Type: application/json` |
| 422 | `validation_failed` / `idempotency_mismatch` | A field isn't valid (`details.fields`); an Idempotency-Key reused for a different request |
| 429 | `rate_limited` | Over the rate limit; wait `Retry-After` seconds |
| 500 / 503 | `internal` | Kanbo's side; retry after `Retry-After` (a 503 for a team key can mean team keys are paused during maintenance). Quote the `requestId` to support |

Messages are written for people, so you can show them as they are. Fields
you can't set (`id`, `updatedAt`, `createdBy`…) and unknown fields are refused
with a 422 that names them (and suggests `dueDate` if you sent `due_date`).

## Limits

| | |
|---|---|
| Requests | 120 a minute per key (`X-RateLimit-Limit`, `X-RateLimit-Remaining`; `Retry-After` on a 429) |
| Body | 64 KB |
| Title / description | 500 / 20 000 characters |
| Comment | 10 000 characters |
| Project name / section name | 120 characters |
| Tags per task | 20 (each up to 40 characters) |
| Page size | 100 |

## Idempotency (safe retries)

Send `Idempotency-Key: <any unique string, a UUID is ideal>` on a POST. If the
same key comes again within 24 hours (a retry after a timeout, say), Kanbo
returns the first answer again, with `Idempotent-Replayed: true`, instead of
creating a second task. The same key with a different body is a `422
idempotency_mismatch`; while the first is still running, `409
idempotency_in_progress` (wait for `Retry-After`). Keys are per API key.

The work and the "this key is done" mark are saved in one transaction, so a
request that went through is **never** run twice, whatever fails afterwards:

- A failure on Kanbo's side (5xx) where nothing was saved isn't remembered,
  so the retry runs.
- In the rare case the work was saved but Kanbo couldn't keep its answer, a
  retry gets `409 conflict` with `details.idempotency: "applied"`: look the
  result up (for example `GET /tasks?updated_since=…`) instead of sending it
  with a new key.
- A request that never finished (its server stopped) holds the key for 10
  minutes; after that the retry runs.
- A replayed `POST /webhooks` or `POST /webhooks/:id/rotate-secret` answer
  carries `"secret": null`: a signing secret is shown only once and is never
  kept with the stored answer. If you lost it, rotate the secret.

## Caching

GET answers carry a weak `ETag`. Send it back as `If-None-Match` and you get a
bodyless `304 Not Modified` if nothing changed.

## Safe edits (If-Match)

`PATCH /tasks/{id}`, `POST /tasks/{id}/complete`, `DELETE /tasks/{id}`,
`PATCH /projects/{id}`, and `PATCH` and `DELETE` on `/crm/records/{id}` and
`/crm/entries/{id}` take an optional `If-Match` header: the `ETag` from
`GET`, or from your last write's answer (writes answer with the new one). The
write only goes ahead if the task, project, record or entry hasn't changed since; otherwise
it's `412 precondition_failed` and nothing is written. GET it again, merge, and
retry with the new `ETag`. `If-Match: *` just means "it must exist".

```sh
ETAG=$(curl -sI -H "Authorization: Bearer $KANBO_API_KEY" "$BASE/tasks/5e6f7a8b-…" | grep -i '^etag:' | cut -d' ' -f2- | tr -d '\r')
curl -X PATCH "$BASE/tasks/5e6f7a8b-…" -H "Authorization: Bearer $KANBO_API_KEY" \
  -H "Content-Type: application/json" -H "If-Match: $ETAG" -d '{"tags": ["design", "Launch"]}'
```

Any change to what `GET` shows counts (a new sub-task or comment count, a
renamed tag), so a 412 now and then is normal for a busy task. Without
`If-Match` a write simply goes ahead, as before.

## Webhooks

To hear about changes as they happen instead of polling, add a webhook in
**Settings › Developers › Webhooks** (or with the `/webhooks` endpoints). Each
delivery is signed; see [webhooks.md](webhooks.md) for events, payloads,
signature checks and retries. They cover tasks, projects and comments; for the CRM,
sort by `-$updated_at`, or filter on `$updated_at`, to see what changed.

## Good to know

- A project's automations run for API changes exactly as in the app: "When a
  task is created" rules on `POST /tasks` (sub-tasks too), "status changed"
  rules whenever a `PATCH` changes the status, and "task completed" rules when
  it becomes done (also `POST /tasks/{id}/complete`). Rules win over values in
  the same request, as in the app. A value a rule names that the task can't
  take (someone outside the workspace, another project's section, a tag from
  elsewhere, an unknown tag name) is skipped, never guessed.
- Completing a repeating task makes its next occurrence, in the same
  transaction, as completing it in the app does (`POST /tasks/{id}/complete`, or
  a `PATCH` to `done`): same work and people, sub-tasks and an unticked checklist,
  and dates moved on. The answer then has `nextOccurrence: { id, dueDate }`. If an
  open occurrence is already due on or after that date, none is made, so completing
  it again changes nothing. Reopening a task doesn't take its next occurrence back.
- When a `PATCH` or a rule changes a task's assignee, the old assignee's plan goes
  with it: its slot, "on today" and My-tasks section are cleared, as in the app.
- Moving a task to a project in another workspace takes its sub-tasks with
  it, clears the section and hands it to you if its assignee isn't in the new
  workspace, as the app does. Because the task, its sub-tasks and their
  comments leave the workspace, only the people who made all of them, or that
  workspace's owners and admins, may move it out (`403` otherwise). Moving
  between projects of the same workspace is open to every member.
- `tags` take tag ids, built-in tags (`design`, `eng`, `research`, `writing`,
  `ops`, `bug`) or labels; a new label is made in the task's workspace.
- A comment posted through the API reaches the task's people (its creator,
  assignee and followers) in their Inbox, as in the app; @mentions aren't
  parsed from the text, and no emails are sent for it.

---

## For the Kanbo owner: switching it on

Needs migration 0046 (`docs/integrations/database-0046.md`). No new secrets:
the function uses the built-in `SUPABASE_DB_URL` / `SUPABASE_URL` and the
existing `APP_URL`.

1. Deploy the function (its gateway JWT check is off in `supabase/config.toml`;
   it checks Kanbo keys itself):

   ```sh
   supabase functions deploy api --no-verify-jwt --project-ref htnchiljplrnjkwimgla
   ```

2. Check it answers (no key needed):

   ```sh
   curl https://htnchiljplrnjkwimgla.supabase.co/functions/v1/api/v1/openapi.json | head -c 200
   ```

3. In Kanbo, make a read-only key in Settings › Developers and run
   `curl -H "Authorization: Bearer <key>" …/api/v1/me`. Then revoke it.

How it's built: `supabase/functions/api/index.ts` wires the database into
`_shared/api/pipeline.ts` (authentication, rate limits, idempotency, ETags,
errors), `routes.ts` / `handlers.ts` (the endpoints), `validate.ts` (every
input) and `openapi.ts` (the document). Every read and write runs in a
transaction **as the key's owner** (`SET LOCAL ROLE authenticated` with their
id as `auth.uid()`), so row-level security decides exactly as it does in the
app; a team key's transaction is also pinned to its workspace (restrictive
"api key scope" policies), every handler filters by that workspace itself
as well, and team keys are refused (503) whenever a policy is missing, so a
team key never runs unscoped. The service
role is used only to check keys, count requests and store idempotent answers.
Tested with vitest and a PGlite replay of every migration answering real
requests (198 attack and legit cases), plus a replay of the key scope failing
closed: 0041 / 0042 run again, a policy missing, and every policy gone with
verification bypassed (65 cases).
