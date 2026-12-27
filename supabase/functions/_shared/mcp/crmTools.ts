// ============================================================
// KANBO — MCP: the CRM's tools (0062).
//
// Eleven, each calling the REST API's own CRM endpoints through the pipeline
// (env.api), like the tools in tools.ts: who may see and change what, limits,
// idempotency and history are the API's. Nothing here deletes: a record or a
// list entry is removed in Kanbo, by the person.
//
// They're listed only when the CRM is there for this person (crmReady, asked
// once per tools/list). Called anyway, they answer in the API's own words:
// "The CRM isn't switched on."
//
// Answers are small: empty values are left out, an option is its title, a
// person "Name <email>", a linked record its id and name. Text that had to be
// cut ends with a mark, and saving a value that ends with it is refused, so a
// shortened copy can't replace the whole.
// ============================================================
import { CURSOR_MAX } from "../api/crmFilter.ts";
import { crmOn } from "../api/crmHandlers.ts";
import type { ApiPrincipal, UserDb } from "../api/types.ts";
import type { JsonSchema } from "./jsonSchema.ts";
import { ADD, arr, type ApiAnswer, CHANGE, faultOf, fittedPage, IDEMPOTENCY, input, label, LIMIT, MAX_JSON_CHARS, type McpTool, nstr, obj, PAGE_FIELDS, pageLimit, pathId, READ, s, size, type ToolEnv, ToolFault } from "./tools.ts";
import { cut, DETAIL_TEXT_MAX, LIST_TEXT_MAX } from "./text.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** Is there a CRM this person can see something in? False before migration 0062, for guests, and when it can't be told. */
export async function crmReady(db: UserDb, p: ApiPrincipal): Promise<boolean> {
  try {
    return await db.withUser({ userId: p.userId, workspaceId: p.workspaceId, readOnly: true }, async (tx) =>
      (await crmOn(tx)) && (await tx.query<{ some: boolean }>(`select exists (select 1 from public.crm_objects o where o.enabled) as some`))[0]?.some === true);
  } catch { return false; }
}

/* ------------------------------------------------------------ asking */

/** The API's words, with this tool's argument names. */
async function ask(p: Promise<ApiAnswer>): Promise<Any> {
  const a = await p;
  if (a.status < 400) return a.body;
  const f = a.body?.error?.details?.fields;
  if (f?.workspace) { f.workspaceId = f.workspace; delete f.workspace; }
  if (f?.match) { f.matchOn = f.match; delete f.match; }
  if (f?.q) { f.query = f.q; delete f.q; }
  if (f?.record) { f.recordId = f.record; delete f.record; }
  throw faultOf(a);
}
const at = (ref: unknown) => encodeURIComponent(String(ref).trim().toLowerCase());

/* ------------------------------------------------------------ small answers */

export const CUT_MARK = " [cut short]";
const clip = (t: string, max: number) => { const c = cut(t, max); return c.truncated ? `${c.text}${CUT_MARK}` : c.text; };
/** A name on one line; the mark says when it was longer. */
const named = (v: unknown) => { const t = label(v); return String(v ?? "").replace(/\s+/g, " ").trim().length > t.length ? `${t}${CUT_MARK}` : t; };
const personText = (p: Any): string | null => (p ? (p.name && p.email ? `${label(p.name)} <${p.email}>` : label(p.name ?? p.email ?? p.id)) : null);

/** One value of a record, as short as it can be said. undefined: nothing there. */
export function valueView(v: Any, textMax: number, links: number): unknown {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "string") return clip(v, textMax);
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) { const l = v.slice(0, links).map((x) => valueView(x, textMax, links)).filter((x) => x !== undefined); return l.length ? l : undefined; }
  if ("full" in v) return named(v.full) || undefined;
  if ("title" in v) return label(v.title ?? v.id);
  if ("objectSlug" in v) return { id: v.id, name: v.name === null ? null : label(v.name) };
  if ("email" in v) return personText(v);
  if ("kind" in v) return { at: v.at, kind: v.kind, with: personText(v.person) };
  return named(["line1", "city", "region", "postcode", "country"].map((k) => v[k]).filter(Boolean).join(", ")) || undefined;
}
export function valuesView(values: Record<string, unknown>, textMax: number, links: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values ?? {})) { const x = valueView(v, textMax, links); if (x !== undefined) out[k] = x; }
  return out;
}
/** How many there are in all, for each field that shows only some: a model that sent the short list back would drop the rest. */
function cutCounts(r: Any, links: number): { counts?: Record<string, number> } {
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(r.values ?? {})) if (Array.isArray(v) && v.length > links) counts[k] = r.moreLinks?.[k] ?? v.length;
  return Object.keys(counts).length ? { counts } : {};
}
const recordView = (r: Any, textMax = LIST_TEXT_MAX, links = 5) => ({ id: r.id, kind: r.objectSlug, name: label(r.name), url: r.url, workspaceId: r.workspaceId, updatedAt: r.updatedAt, values: valuesView(r.values, textMax, links), ...cutCounts(r, links) });
const entryView = (e: Any, textMax = LIST_TEXT_MAX) => ({ entryId: e.id, list: { id: e.listId, slug: e.listSlug, name: label(e.listName) }, record: { id: e.record.id, kind: e.record.objectSlug, name: label(e.record.name), url: e.record.url }, addedAt: e.createdAt, values: valuesView(e.values, textMax, 5), ...cutCounts(e, 5) });
/** The stages that mean a deal is over, whatever a team calls them. */
const ends = (options: Any[]) => Object.fromEntries((["won", "lost"] as const).map((k) => [k, options.filter((o) => o.outcome === k).slice(0, 40).map((o) => label(o.title))] as const).filter(([, l]) => l.length));
const fieldView = (a: Any) => ({
  slug: a.slug, title: label(a.title), type: a.type, ...(a.multi ? { several: true } : {}), ...(a.required ? { required: true } : {}), ...(a.unique ? { unique: true } : {}), ...(a.readOnly ? { readOnly: true } : {}),
  ...(a.options ? { options: a.options.slice(0, 40).map((o: Any) => label(o.title)), ...(a.options.length > 40 ? { moreOptions: a.options.length - 40 } : {}), ...ends(a.options) } : {}), ...(a.objects ? { linksTo: a.objects } : {}), ...(a.currency ? { currency: a.currency } : {}), ...(a.percent ? { percent: true } : {}),
});
const noteView = (n: Any, max: number) => { const t = cut(n.text ?? "", max); return { id: n.id, title: label(n.title), text: t.text, textTruncated: t.truncated, createdAt: n.createdAt }; };
/** Of two long lists only what differs, or the change is lost among what stayed. */
const unlike = (x: Any, y: Any): Any => {
  if (!Array.isArray(x) || !Array.isArray(y) || Math.max(x.length, y.length) <= 5) return x;
  const other = new Set(y.map((v) => JSON.stringify(v)));
  return x.filter((v) => !other.has(JSON.stringify(v)));
};
const activityView = (a: Any, max: number) => {
  const t = cut(a.text ?? "", max);
  return {
    type: a.type, at: a.at, by: personText(a.by), ...(a.title ? { title: label(a.title) } : {}), ...(t.text ? { text: t.text, textTruncated: t.truncated } : {}), ...(a.list ? { list: label(a.list.name) } : {}), ...(a.outcome ? { outcome: label(a.outcome) } : {}),
    ...(a.changes?.length ? { changes: a.changes.slice(0, 12).map((c: Any) => ({ field: c.attribute, from: valueView(unlike(c.from, c.to), 100, 5) ?? null, to: valueView(unlike(c.to, c.from), 100, 5) ?? null })) } : {}),
    ...(a.participants?.length ? { with: a.participants.slice(0, 6).map(personText) } : {}),
  };
};

/* ------------------------------------------------------------ schemas */

const WORKSPACE = s("A workspace id from list_workspaces. Only needed when the person has a CRM in more than one.", { maxLength: 64 });
const KIND = s("The kind of record: its slug from list_crm_objects, such as people, companies or deals.", { maxLength: 100 });
const RECORD_ID = s("The record's id, from find_crm_records.", { maxLength: 64 });
const LONG_CURSOR = s("nextCursor from the previous page. Leave it out for the first page.", { maxLength: CURSOR_MAX });
const free = (description: string): JsonSchema => ({ type: "object", description, additionalProperties: true });
const VALUES = free("Field slugs and their new values, like {\"job_title\": \"Buyer\", \"owner\": \"me\"}. Options and stages by title; people by email, or \"me\"; linked records by id or a unique value such as an email or domain; dates as YYYY-MM-DD; a percent field as a fraction (0.2 is 20%); null clears one. A field holding several takes {\"add\": [...], \"remove\": [...]} to change some, or a list, which replaces everything there.");
const FILTER = free("Conditions that must all hold, by field slug: {\"stage\": [\"Lead\", \"In progress\"], \"value\": {\"gte\": 1000}}. Closing in December: {\"close_date\": {\"gte\": \"2026-12-01\", \"lte\": \"2026-12-31\"}}. A list means any of these. Operators: eq, not, in, not_in, gt, gte, lt, lte, contains, starts_with, empty (true or false). People by email or \"me\", linked records by id, email or domain, dates as YYYY-MM-DD. Also $name, $created_at, $updated_at, $created_by, $list (records in that list, by its slug), and $or with a list of filters.");
const SORT = s("A field slug, or $name, $created_at or $updated_at; put - in front for highest or latest first. Default -$created_at.", { maxLength: 200 });
const VALUES_OUT = free("The fields that have a value, by slug. Empty ones are left out.");
const COUNTS = free("How many values there are in all, for fields where only some are shown. Change those with add and remove, not a list.");
const RECORD_VIEW = obj({
  id: { type: "string" }, kind: { type: "string" }, name: { type: "string" }, url: nstr("Opens the record in Kanbo."), workspaceId: { type: "string" }, updatedAt: nstr("ISO 8601"),
  values: VALUES_OUT, counts: COUNTS,
}, ["id", "kind", "name", "url", "values"]);
const ENTRY_VIEW = obj({
  entryId: { type: "string" }, list: obj({ id: { type: "string" }, slug: { type: "string" }, name: { type: "string" } }, ["id", "slug", "name"]),
  record: obj({ id: { type: "string" }, kind: nstr("Its kind."), name: { type: "string" }, url: nstr("Opens the record in Kanbo.") }, ["id", "name"]), addedAt: nstr("ISO 8601"), values: VALUES_OUT, counts: COUNTS,
}, ["entryId", "list", "record", "values"]);
const FIELD_VIEW = obj({
  slug: { type: "string" }, title: { type: "string" }, type: { type: "string" }, several: { type: "boolean" }, required: { type: "boolean" }, unique: { type: "boolean" }, readOnly: { type: "boolean" },
  options: arr({ type: "string" }), moreOptions: { type: "integer", description: "How many options aren't shown." }, won: arr({ type: "string" }, "The stages that count as won."), lost: arr({ type: "string" }, "The stages that count as lost."), percent: { type: "boolean", description: "A percentage, kept as a fraction: 0.2 is 20%." }, linksTo: arr({ type: "string" }), currency: { type: "string" },
}, ["slug", "title", "type"]);
const NOTE_VIEW = obj({ id: { type: "string" }, title: { type: "string" }, text: { type: "string" }, textTruncated: { type: "boolean" }, createdAt: nstr("ISO 8601") }, ["id", "title", "text", "textTruncated"]);
const ACTIVITY_VIEW = obj({ type: { type: "string" }, at: nstr("ISO 8601"), by: nstr("Who did it."), title: { type: "string" }, text: { type: "string" }, textTruncated: { type: "boolean" }, list: { type: "string" }, outcome: { type: "string" }, changes: arr({ type: "object" }), with: arr({ type: ["string", "null"] }) }, ["type", "at", "by"]);
const TASK_VIEW = obj({ id: { type: "string" }, title: { type: "string" }, dueDate: nstr("YYYY-MM-DD"), assignee: nstr("Who has it."), url: nstr("Opens the task in Kanbo.") }, ["id", "title"]);
const OBJECT_VIEW = obj({ slug: { type: "string" }, name: { type: "string" }, workspaceId: { type: "string" }, access: { type: "string", enum: ["read", "write"] }, fields: arr(FIELD_VIEW) }, ["slug", "name", "access"]);
const LIST_VIEW = obj({ id: { type: "string" }, slug: { type: "string" }, name: { type: "string" }, holds: nstr("The kind of record in it."), access: { type: "string", enum: ["read", "write"] }, entries: { type: "integer" }, url: nstr("Opens the list in Kanbo."), fields: arr(FIELD_VIEW) }, ["id", "slug", "name", "access"]);

const MATCH_VIEW = obj({
  type: { type: "string" }, id: { type: "string" }, title: nstr("Its title or subject."), snippet: nstr("The part with the words in it."), at: nstr("ISO 8601"), by: nstr("Who wrote it, or whose email or meeting it is."),
  records: arr(obj({ id: { type: "string" }, kind: nstr("Its kind."), name: { type: "string" }, url: nstr("Opens the record in Kanbo.") }, ["id", "name"]), "What it's about."),
}, ["type", "id", "title", "snippet", "at", "by", "records"]);
const FIGURE = { type: ["number", "null"], description: "null: nothing to work it out from." } as JsonSchema;

const objectView = (o: Any) => ({ slug: o.slug, name: label(o.plural), workspaceId: o.workspaceId, access: o.access, fields: (o.attributes ?? []).map(fieldView) });
const listView = (l: Any) => ({ id: l.id, slug: l.slug, name: label(l.name), holds: l.objectSlug, access: l.access, entries: l.entryCount, url: l.url, fields: (l.attributes ?? []).map(fieldView) });

/** Over the size cap, the options go first and then the fields; each is still there when one is asked for. */
function fitFields<T extends { fields?: Any[] }>(all: T[]): { items: T[]; shortened: boolean } {
  if (size(all) <= MAX_JSON_CHARS) return { items: all, shortened: false };
  const lean = all.map((o) => ({ ...o, fields: (o.fields ?? []).map(({ options: _o, ...f }) => f) }));
  return { items: size(lean) <= MAX_JSON_CHARS ? lean : all.map(({ fields: _f, ...o }) => o as T), shortened: true };
}

/** A value copied from an answer that was cut short would replace the whole with the part. */
function refuseCut(values: unknown): void {
  const has = (v: unknown): boolean => (typeof v === "string" ? v.trimEnd().endsWith(CUT_MARK.trim()) : Array.isArray(v) ? v.some(has) : !!v && typeof v === "object" ? Object.values(v).some(has) : false);
  if (has(values)) throw new ToolFault("One of these values is a shortened copy, and saving it would lose the rest, so nothing was changed. Read the record with get_crm_record first, or send only the fields that change.");
}

const refs = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(refs) : v && typeof v === "object" ? ["add", "id", "email"].flatMap((k) => refs((v as Record<string, unknown>)[k])) : []);
/**
 * Giving a record to somebody else puts it in their notifications, so it counts against the same budget as
 * assigning a task. Only asked about when a value could be a person at all; if the fields can't be read, it counts.
 */
async function spendReach(env: ToolEnv, a: Any, where: "objects" | "lists"): Promise<void> {
  const some = Object.entries(a.values ?? {}).filter(([, v]) => refs(v).some((x) => /@|^[0-9a-f-]{36}$/i.test(x.trim()) && x.trim().toLowerCase() !== env.principal.userId.toLowerCase())).map(([k]) => k);
  if (!env.spend || !some.length) return;
  const r = await env.api("GET", `/crm/${where}`, { query: { workspace: a.workspaceId, include: "attributes" } });
  if (r.status < 400 && !(r.body.data as Any[]).some((o) => (o.attributes ?? []).some((f: Any) => f.type === "user" && (some.includes(f.slug) || some.includes(f.id))))) return;
  await env.spend("reach");
}

/** The list's or kind's page of rows, as small views. */
const page = (env: ToolEnv, a: Any, path: string, view: (r: Any) => unknown, key: string, extra: Record<string, unknown> = {}) =>
  fittedPage(Number(pageLimit(a)), (limit) => ask(env.api("GET", path, { query: { workspace: a.workspaceId, q: a.query, filter: a.filter ? JSON.stringify(a.filter) : undefined, sort: a.sort, cursor: a.cursor, limit: String(limit) } })), view,
    (rows, nextCursor, hasMore) => ({ ...extra, [key]: rows, nextCursor, hasMore }));
const count = (n: number, more: boolean, one: string, many = `${one}s`) => `${n}${more ? " or more" : ""} ${n === 1 && !more ? one : many}`;

/* ------------------------------------------------------------ the tools */

export const CRM_TOOLS: readonly McpTool[] = [
  {
    name: "list_crm_objects",
    title: "List kinds of CRM record",
    description: "Lists the kinds of record in the person's CRM (people, companies, deals and any of their own) with each one's fields: slug, type, the options it allows, and which are required or unique. Read it before filtering or saving records. Changes nothing.",
    inputSchema: input({ object: KIND, workspaceId: WORKSPACE }),
    outputSchema: obj({ objects: arr(OBJECT_VIEW), shortened: { type: "boolean", description: "True when options or fields were left out to keep this small. Give object to see one in full." } }, ["objects", "shortened"]),
    annotations: { title: "List kinds of CRM record", ...READ },
    write: false,
    routes: [["GET", "/crm/objects"], ["GET", "/crm/objects/:object"]],
    async run(a, env) {
      const all: Any[] = a.object
        ? [await ask(env.api("GET", `/crm/objects/${at(a.object)}`, { query: { workspace: a.workspaceId } }))]
        : (await ask(env.api("GET", "/crm/objects", { query: { workspace: a.workspaceId, include: "attributes" } }))).data;
      const { items, shortened } = fitFields(all.map(objectView));
      return { structured: { objects: items, shortened }, summary: `${count(items.length, false, "kind")} of record.` };
    },
  },
  {
    name: "find_crm_records",
    title: "Find CRM records",
    description: "Finds records in the CRM by words (a name, an email address, a phone number, a domain), by conditions on their fields, or both: \"who is Priya\" is query, \"which deals close this month\" is object deals with a filter on the close date. Without object it searches every kind of record, best match first, and needs query. list_crm_objects has the field slugs. Changes nothing.",
    inputSchema: input({ object: KIND, query: s("Words to look for.", { maxLength: 200 }), filter: FILTER, sort: SORT, limit: LIMIT, cursor: LONG_CURSOR, workspaceId: WORKSPACE }),
    outputSchema: obj({ records: arr(RECORD_VIEW), ...PAGE_FIELDS }, ["records", "nextCursor", "hasMore"]),
    annotations: { title: "Find CRM records", ...READ },
    write: false,
    routes: [["GET", "/crm/search"], ["GET", "/crm/objects/:object/records"]],
    async run(a, env) {
      if (!a.object) {
        if (a.filter || a.sort || a.cursor) throw new ToolFault("Say which kind of record with object to use a filter, a sort or a cursor. list_crm_objects lists them.");
        if (!a.query?.trim()) throw new ToolFault("Give query, some words to look for, or object, a kind of record to list.");
      }
      const out = await page(env, a, a.object ? `/crm/objects/${at(a.object)}/records` : "/crm/search", (r) => recordView(r), "records"), n = (out.records as unknown[]).length;
      return { structured: out, summary: n ? `Found ${count(n, out.hasMore === true, "record")}.` : "Found no records." };
    },
  },
  {
    name: "get_crm_record",
    title: "Open a CRM record",
    description: "Opens one record: all its values and links, the lists it's in, its open tasks, its newest notes and what happened on it lately (emails and meetings as far as their owner shares them, calls, comments, changes). Give part to page through only its notes, with more of their text, or only its activity. Changes nothing.",
    inputSchema: input({ recordId: RECORD_ID, part: { type: "string", enum: ["notes", "activity"], description: "Only this part, page by page." }, limit: LIMIT, cursor: LONG_CURSOR }, ["recordId"]),
    outputSchema: obj({
      record: RECORD_VIEW, lists: arr(ENTRY_VIEW), tasks: arr(TASK_VIEW), notes: arr(NOTE_VIEW), activity: arr(ACTIVITY_VIEW),
      moreNotes: { type: "boolean", description: "There are older notes: use part notes." }, moreActivity: { type: "boolean", description: "There is older activity: use part activity." }, ...PAGE_FIELDS,
    }),
    annotations: { title: "Open a CRM record", ...READ },
    write: false,
    routes: [["GET", "/crm/records/:id"], ["GET", "/crm/records/:id/entries"], ["GET", "/crm/records/:id/tasks"], ["GET", "/crm/records/:id/notes"], ["GET", "/crm/records/:id/activity"]],
    async run(a, env) {
      const base = `/crm/records/${pathId(a.recordId)}`;
      if (a.part) {
        const max = a.part === "notes" ? DETAIL_TEXT_MAX : 1_000;
        const out = await fittedPage(Number(a.limit ?? (a.part === "notes" ? 5 : 20)), (limit) => ask(env.api("GET", `${base}/${a.part}`, { query: { limit: String(limit), cursor: a.cursor } })),
          (x: Any) => (a.part === "notes" ? noteView(x, max) : activityView(x, max)), (rows, nextCursor, hasMore) => ({ [a.part]: rows, nextCursor, hasMore }));
        return { structured: out };
      }
      if (a.cursor) throw new ToolFault("Give part, notes or activity, with a cursor.");
      const r = await ask(env.api("GET", base));
      const [lists, tasks, notes, activity] = [await ask(env.api("GET", `${base}/entries`)), await ask(env.api("GET", `${base}/tasks`)), await ask(env.api("GET", `${base}/notes`, { query: { limit: "5" } })), await ask(env.api("GET", `${base}/activity`, { query: { limit: "15" } }))];
      const build = (text: number, some: number) => ({
        record: recordView(r, text, text === DETAIL_TEXT_MAX ? 25 : 10), lists: lists.data.slice(0, some).map((e: Any) => entryView(e)),
        tasks: tasks.data.slice(0, some).map((t: Any) => ({ id: t.id, title: label(t.title), dueDate: t.dueDate, assignee: personText(t.assignee), url: t.url })),
        notes: notes.data.slice(0, some).map((n: Any) => noteView(n, Math.min(text, 1_000))), activity: activity.data.slice(0, some).map((x: Any) => activityView(x, 300)),
        moreNotes: notes.hasMore || notes.data.length > some, moreActivity: activity.hasMore || activity.data.length > some,
      });
      let out = build(DETAIL_TEXT_MAX, 20);
      for (const [text, some] of [[1_000, 10], [LIST_TEXT_MAX, 5], [LIST_TEXT_MAX, 2]]) if (size(out) > MAX_JSON_CHARS) out = build(text, some);
      return { structured: out, summary: `${label(r.name)} (${r.objectSlug}).` };
    },
  },
  {
    name: "save_crm_record",
    title: "Create or update a CRM record",
    description: "Creates one record, or changes the fields you send on one. Give recordId to change that record; object to create one; or object and matchOn (a unique field, such as email_addresses for people or domains for companies) to update the record that has that value and create it only if there's none. To move a deal to Won, find it and change its stage field. For several people, call it once for each, with matchOn so nobody is added twice; a new person is linked to the company of their email address, so leave company out unless it's another one. It can't delete a record.",
    inputSchema: input({ recordId: RECORD_ID, object: KIND, matchOn: s("A unique field's slug. Its value has to be in values.", { maxLength: 100 }), values: VALUES, workspaceId: WORKSPACE, idempotencyKey: IDEMPOTENCY }, ["values"]),
    outputSchema: obj({ record: RECORD_VIEW, outcome: { type: "string", enum: ["created", "updated"] } }, ["record", "outcome"]),
    annotations: { title: "Create or update a CRM record", ...CHANGE },
    write: true,
    routes: [["GET", "/crm/objects"], ["PATCH", "/crm/records/:id"], ["POST", "/crm/objects/:object/records"], ["POST", "/crm/objects/:object/records/upsert"]],
    async run(a, env) {
      refuseCut(a.values);
      if (a.recordId && (a.object || a.matchOn)) throw new ToolFault("Give recordId to change a record, or object to create one, not both. Nothing was changed.");
      if (!a.recordId && !a.object) throw new ToolFault("Give recordId to change a record, or object to create one. Nothing was changed.");
      await spendReach(env, a, "objects");
      const query = { workspace: a.workspaceId }, o = a.object ? `/crm/objects/${at(a.object)}/records` : "";
      const r = a.recordId ? await ask(env.api("PATCH", `/crm/records/${pathId(a.recordId)}`, { body: { values: a.values } }))
        : a.matchOn ? await ask(env.api("POST", `${o}/upsert`, { query, body: { match: a.matchOn, values: a.values }, idempotencyKey: a.idempotencyKey }))
        : await ask(env.api("POST", o, { query, body: { values: a.values }, idempotencyKey: a.idempotencyKey }));
      const outcome = a.recordId ? "updated" : r.outcome ?? "created";
      return { structured: { record: recordView(r, 1_000, 10), outcome }, summary: `${outcome === "created" ? "Created" : "Updated"} ${label(r.name)} (${r.id}).` };
    },
  },
  {
    name: "add_crm_note",
    title: "Add a CRM note",
    description: "Adds one note to a record, as the person. Everyone who can see the record can read it. It doesn't change the record's fields or any note already there.",
    inputSchema: input({ recordId: RECORD_ID, title: s("A short title.", { maxLength: 500 }), text: s("The note.", { minLength: 1, maxLength: 50_000 }), idempotencyKey: IDEMPOTENCY }, ["recordId", "text"]),
    outputSchema: obj({ note: NOTE_VIEW, recordId: { type: "string" } }, ["note", "recordId"]),
    annotations: { title: "Add a CRM note", ...ADD },
    write: true,
    routes: [["POST", "/crm/records/:id/notes"]],
    async run(a, env) {
      const n = await ask(env.api("POST", `/crm/records/${pathId(a.recordId)}/notes`, { body: { text: a.text, ...(a.title ? { title: a.title } : {}) }, idempotencyKey: a.idempotencyKey }));
      return { structured: { note: noteView(n, LIST_TEXT_MAX), recordId: n.recordId }, summary: `Added a note to record ${n.recordId}.` };
    },
  },
  {
    name: "list_crm_lists",
    title: "List CRM lists",
    description: "Without list, shows the CRM's lists: what kind of record each holds, how many are in it, and its fields. With list, shows who or what is in that one, with their fields there, and can filter them: by the list's own field slugs, or the record's as record.job_title. Changes nothing.",
    inputSchema: input({ list: s("A list's slug or id, to see what's in it.", { maxLength: 200 }), query: s("Words to look for in the records in it.", { maxLength: 200 }), filter: FILTER, sort: SORT, limit: LIMIT, cursor: LONG_CURSOR, workspaceId: WORKSPACE }),
    outputSchema: obj({ lists: arr(LIST_VIEW), shortened: { type: "boolean" }, list: LIST_VIEW, entries: arr(ENTRY_VIEW), ...PAGE_FIELDS }),
    annotations: { title: "List CRM lists", ...READ },
    write: false,
    routes: [["GET", "/crm/lists"], ["GET", "/crm/lists/:list"], ["GET", "/crm/lists/:list/entries"]],
    async run(a, env) {
      if (!a.list) {
        if (a.query || a.filter || a.sort || a.cursor) throw new ToolFault("Say which list with list to look inside it.");
        const all = (await ask(env.api("GET", "/crm/lists", { query: { workspace: a.workspaceId, include: "attributes" } }))).data as Any[], { items, shortened } = fitFields(all.map(listView));
        return { structured: { lists: items, shortened }, summary: items.length ? `${count(items.length, false, "list")}.` : "There are no lists yet. People make them in Kanbo." };
      }
      const path = `/crm/lists/${at(a.list)}`, l = await ask(env.api("GET", path, { query: { workspace: a.workspaceId } })), { fields: _f, ...about } = listView(l);
      const out = await page(env, a, `${path}/entries`, (e) => entryView(e), "entries", { list: about });
      return { structured: out, summary: `${count((out.entries as unknown[]).length, out.hasMore === true, "entry", "entries")} from ${label(l.name)}.` };
    },
  },
  {
    name: "save_crm_list_entry",
    title: "Add to or move within a CRM list",
    description: "Puts one record in a list, or changes its fields there, such as moving it to another step. Give list and recordId (a record that's already in the list is updated, not added twice), or entryId from list_crm_lists. This is for a list's own fields; a deal's stage is on the deal, with save_crm_record. It can't take anything out of a list.",
    inputSchema: input({
      list: s("The list's slug or id.", { maxLength: 200 }), recordId: RECORD_ID, entryId: s("An entry already in a list.", { maxLength: 64 }), values: VALUES,
      again: { type: "boolean", description: "true adds the record even if it's already in the list. Default false." }, workspaceId: WORKSPACE, idempotencyKey: IDEMPOTENCY,
    }),
    outputSchema: obj({ entry: ENTRY_VIEW, outcome: { type: "string", enum: ["created", "updated"] } }, ["entry", "outcome"]),
    annotations: { title: "Add to or move within a CRM list", ...CHANGE },
    write: true,
    routes: [["GET", "/crm/lists"], ["PATCH", "/crm/entries/:id"], ["POST", "/crm/lists/:list/entries"]],
    async run(a, env) {
      refuseCut(a.values);
      if (a.entryId ? a.list || a.recordId : !a.list || !a.recordId) throw new ToolFault("Give list and recordId, or entryId on its own. Nothing was changed.");
      if (a.entryId && !a.values) throw new ToolFault("Give the values to change. Nothing was changed.");
      await spendReach(env, a, "lists");
      const e = a.entryId ? await ask(env.api("PATCH", `/crm/entries/${pathId(a.entryId)}`, { body: { values: a.values } }))
        : await ask(env.api("POST", `/crm/lists/${at(a.list)}/entries`, { query: { workspace: a.workspaceId }, body: { recordId: a.recordId, values: a.values ?? {}, once: a.again !== true }, idempotencyKey: a.idempotencyKey }));
      const outcome = a.entryId ? "updated" : e.outcome;
      return { structured: { entry: entryView(e), outcome }, summary: `${outcome === "created" ? `Added ${label(e.record.name)} to` : `Updated ${label(e.record.name)} in`} ${label(e.listName)}.` };
    },
  },
  {
    name: "search_crm_activity",
    title: "Search CRM notes, emails, calls and meetings",
    description: "Finds what was written, said or planned about the CRM's records, by words: notes, comments, tasks, calls, other activity, emails and meetings, newest first, each with the records it's about. For \"what did we agree with Acme about price\", look for price here with Acme's recordId; to find Acme itself, use find_crm_records. Emails are found by their subject and meetings by their title, since Kanbo doesn't keep an email's text, and only as far as their owner shares them. Changes nothing.",
    inputSchema: input({
      query: s("Words to look for. One or two telling ones work better than a sentence.", { minLength: 1, maxLength: 200 }), types: { type: "array", items: { type: "string", enum: ["note", "comment", "task", "call", "activity", "email", "meeting"] }, maxItems: 7, description: "Only these. Leave it out for all." },
      recordId: s("Only what's about this record: its id, from find_crm_records.", { maxLength: 64 }), limit: { ...LIMIT, maximum: 50 }, workspaceId: WORKSPACE,
    }, ["query"]),
    outputSchema: obj({ matches: arr(MATCH_VIEW), more: { type: "boolean", description: "There may be older ones: use more particular words, types or recordId." } }, ["matches", "more"]),
    annotations: { title: "Search CRM notes, emails, calls and meetings", ...READ },
    write: false,
    routes: [["GET", "/crm/search/activity"]],
    async run(a, env) {
      const limit = Math.min(50, Number(a.limit ?? 20)), r = await ask(env.api("GET", "/crm/search/activity", { query: { workspace: a.workspaceId, q: a.query, types: a.types?.length ? a.types.join(",") : undefined, record: a.recordId ? pathId(a.recordId) : undefined, limit: String(limit) } }));
      const view = (text: number, links: number) => (r.data as Any[]).map((h) => ({ type: h.type, id: h.id, title: h.title ? label(h.title) : null, snippet: h.snippet ? cut(h.snippet, text).text : null, at: h.at, by: personText(h.by), records: h.records.slice(0, links).map((x: Any) => ({ id: x.id, kind: x.objectSlug, name: label(x.name), url: x.url })) }));
      let matches = view(300, 5);
      if (size(matches) > MAX_JSON_CHARS) matches = view(120, 1);
      return { structured: { matches, more: r.data.length >= limit }, summary: matches.length ? `Found ${count(matches.length, r.data.length >= limit, "match", "matches")}.` : "Found nothing with those words." };
    },
  },
  {
    name: "crm_report",
    title: "Count, sum or average in the CRM",
    description: "Works out one figure over the CRM's records: how many there are, or the sum, average, smallest or largest of a number field, in all or for each stage, owner, month and so on. Use it instead of adding up pages of records. \"Pipeline by stage\" is object deals, measure sum, of value, by stage. \"New companies each month\" is object companies, by $created_at, every month. A list works too, with its own field slugs, or the record's as record.value. Changes nothing.",
    inputSchema: input({
      object: KIND, list: s("Or a list's slug or id. Give this or object.", { maxLength: 200 }), measure: { type: "string", enum: ["count", "sum", "avg", "min", "max"], description: "What to work out. Default count." }, of: s("The slug of the number, currency or rating field to work it out from. Not for count.", { maxLength: 200 }),
      by: s("A figure for each of these: a field's slug, $created_at or $created_by.", { maxLength: 200 }), every: { type: "string", enum: ["day", "week", "month", "quarter", "year"], description: "How to split a date given in by. Default month." }, filter: FILTER, workspaceId: WORKSPACE,
    }),
    outputSchema: obj({
      measure: { type: "string" }, of: nstr("The field."), by: nstr("What each group is."), every: nstr("How dates are split."), currency: nstr("The figures are money, in this."), percent: { type: "boolean", description: "The figures are fractions: 0.2 is 20%." },
      total: FIGURE, rows: { type: "integer", description: "How many records or entries it's from." }, groups: arr(obj({ label: { type: "string" }, value: FIGURE }, ["label", "value"]), "With by: the 50 largest, or every period in order."),
    }, ["measure", "total", "rows", "groups"]),
    annotations: { title: "Count, sum or average in the CRM", ...READ },
    write: false,
    routes: [["GET", "/crm/report"]],
    async run(a, env) {
      const ref = (v: unknown) => (v ? String(v).trim() : undefined);
      const r = await ask(env.api("GET", "/crm/report", { query: { workspace: a.workspaceId, object: ref(a.object)?.toLowerCase(), list: ref(a.list)?.toLowerCase(), measure: a.measure, of: ref(a.of), by: ref(a.by), every: a.every, filter: a.filter ? JSON.stringify(a.filter) : undefined } }));
      // (days over years: the newest are the ones asked about)
      const all = (r.groups as Any[]).map((g) => ({ label: label(g.label), value: g.value })), groups = r.every ? all.slice(-400) : all;
      const { measure, of, by, every, currency, percent, total, rows } = r;
      return { structured: { measure, of, by, every, currency, percent, total, rows, groups }, summary: total === null ? "There's nothing to work it out from." : `${measure} ${total}${currency ? ` ${currency}` : ""}, from ${rows}.${all.length > groups.length ? " Only the newest 400 periods are shown." : ""}` };
    },
  },
  {
    name: "add_crm_comment",
    title: "Comment on a CRM record",
    description: "Adds one comment to a record, as the person, to talk to teammates about it. Everybody who can see the record can read it, and the people in mentions are notified. For something worth keeping, such as what was said on a call, add_crm_note fits better. It can't change or delete a comment.",
    inputSchema: input({
      recordId: RECORD_ID, text: s("The comment.", { minLength: 1, maxLength: 20_000 }), mentions: arr({ type: "string" }, "Teammates to notify, by email or id from list_members."), replyTo: s("The id of the comment it answers.", { maxLength: 64 }), idempotencyKey: IDEMPOTENCY,
    }, ["recordId", "text"]),
    outputSchema: obj({ comment: obj({ id: { type: "string" }, text: { type: "string" }, textTruncated: { type: "boolean" }, createdAt: nstr("ISO 8601") }, ["id", "text", "textTruncated"]), recordId: { type: "string" }, mentioned: { type: "integer", description: "How many people it mentions: only those who can see the record." } }, ["comment", "recordId", "mentioned"]),
    annotations: { title: "Comment on a CRM record", ...ADD },
    write: true,
    routes: [["POST", "/crm/records/:id/comments"]],
    async run(a, env) {
      await env.spend?.("reach");
      const c = await ask(env.api("POST", `/crm/records/${pathId(a.recordId)}/comments`, { body: { text: a.text, ...(a.mentions?.length ? { mentions: a.mentions } : {}), ...(a.replyTo ? { replyTo: a.replyTo } : {}) }, idempotencyKey: a.idempotencyKey })), t = cut(c.text, LIST_TEXT_MAX);
      return { structured: { comment: { id: c.id, text: t.text, textTruncated: t.truncated, createdAt: c.createdAt }, recordId: c.recordId, mentioned: c.mentions.length }, summary: `Commented on record ${c.recordId}.` };
    },
  },
  {
    name: "add_crm_task",
    title: "Add a task about CRM records",
    description: "Creates one Kanbo task linked to one or more CRM records, so it shows on each of them: \"remind me to call Priya on Tuesday\", with Priya's record. It's the person's own unless assignee says whose, and whoever gets it is notified. Afterwards it's an ordinary task: update_task and complete_task change it. For a task that isn't about a record, use add_task.",
    inputSchema: input({
      title: s("What to do.", { minLength: 1, maxLength: 500 }), recordIds: arr({ type: "string" }, "The records it's about: ids from find_crm_records."), dueDate: s("YYYY-MM-DD.", { maxLength: 10 }), assignee: s("Who does it: \"me\", or a teammate's email or id from list_members.", { maxLength: 320 }), workspaceId: WORKSPACE, idempotencyKey: IDEMPOTENCY,
    }, ["title", "recordIds"]),
    outputSchema: obj({ task: TASK_VIEW, records: arr(obj({ id: { type: "string" }, kind: nstr("Its kind."), name: { type: "string" } }, ["id", "name"])) }, ["task", "records"]),
    annotations: { title: "Add a task about CRM records", ...ADD },
    write: true,
    routes: [["POST", "/crm/tasks"]],
    async run(a, env) {
      if (!a.recordIds.length) throw new ToolFault("Give at least one record in recordIds, or use add_task for a task that isn't about one. Nothing was added.");
      if (a.assignee && a.assignee.trim().toLowerCase() !== "me" && a.assignee.trim().toLowerCase() !== env.principal.userId.toLowerCase()) await env.spend?.("reach");
      const t = await ask(env.api("POST", "/crm/tasks", { query: { workspace: a.workspaceId }, body: { title: a.title, recordIds: a.recordIds, ...(a.dueDate ? { dueDate: a.dueDate } : {}), ...(a.assignee ? { assignee: a.assignee } : {}) }, idempotencyKey: a.idempotencyKey }));
      return { structured: { task: { id: t.id, title: label(t.title), dueDate: t.dueDate, assignee: personText(t.assignee), url: t.url }, records: t.records.slice(0, 20).map((r: Any) => ({ id: r.id, kind: r.objectSlug, name: label(r.name) })) }, summary: `Added “${label(t.title)}” (${t.id}).` };
    },
  },
];

const BY_NAME = new Map(CRM_TOOLS.map((t) => [t.name, t]));
export const crmToolNamed = (name: string) => BY_NAME.get(name);
export const crmToolsFor = (access: "read" | "write"): McpTool[] => CRM_TOOLS.filter((t) => access === "write" || !t.write);
