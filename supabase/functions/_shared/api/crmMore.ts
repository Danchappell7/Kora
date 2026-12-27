// ============================================================
// KANBO — public API v1: the rest of the CRM (0062). crmHandlers.ts has
// records, lists and entries; here are notes on their own, comments, what
// an attribute was before, setting up attributes, options, objects and
// lists, tasks about records, finding what was written or said, and
// figures (a count, a sum, an average) by anything.
//
// The same rules: as the key's person under row-level security, writes
// through the crm_* functions the app calls, and what somebody can't see
// is "not found".
// ============================================================
import { runReport } from "../crm/report.ts";
import type { EvalCtx } from "../crm/evalTypes.ts";
import type { AttrOption, AttrType, ColumnRef, CrmObject, Report, Row as EvalRow, Values } from "../crm/types.ts";
import { ApiFail, badQuery, forbidden, invalid, list, notFound, ok, Sql } from "./core.ts";
import { decodePage, encodePage, ENTRY_FIELDS, filterSql, RECORD_FIELDS } from "./crmFilter.ts";
import { type Crm, atRef, bodyOf, fieldMap, filterOf, finder, idOf, inCrm, j, listWrite, type ListRow, NOTE, noQuery, noteOut, type Obj, s, stop, uuids, workspaceOf } from "./crmHandlers.ts";
import { type Attribute, attributeOut, isList, isReadOnly, LINKS_ONE, type Names, personOut, plain, pointedAt, valueOut } from "./crmValues.ts";
import type { RouteContext } from "./router.ts";
import { isoDate, isoTime, taskUrl } from "./serialise.ts";
import { cleanText, cursorKeySql, decodeCursor, encodeCursor, type FieldErrors, isRealDate, isUuid, oneLine, parseBool, parsePageQuery, queryFingerprint } from "./validate.ts";

type Row = Record<string, unknown>;
const staleCursor = () => badQuery({ cursor: "This cursor is for a different list. Leave it out to start again." });
const NONE: Names = { person: () => undefined, record: () => undefined };
/** A teammate by id, email address or "me", or the reason it isn't one. */
const teammate = async (crm: Crm, ref: unknown): Promise<string | null> => (typeof ref === "string" && ref.trim() ? (await crm.look.person(plain(ref).trim()))?.id ?? null : null);
const noSuchPerson = (ref: unknown) => `Nobody in this workspace matches "${String(ref).slice(0, 80)}". Use a teammate's email address or id, or "me".`;

/* ============================================================ notes */

/** Every note the person can read, or one record's with ?record=. Newest first. */
export async function allNotes(ctx: RouteContext): Promise<Response> {
  const pq = parsePageQuery(ctx.url.searchParams, ["workspace"]);
  if (!pq.ok) throw badQuery(pq.fields);
  const cur = pq.value.cursor ? decodeCursor(pq.value.cursor) : null;
  return ok(ctx, await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => {
    const fp = await queryFingerprint({ r: "crm-all-notes", ws: crm.ws });
    if (pq.value.cursor && (!cur || cur.m !== "n" || cur.f !== fp)) throw staleCursor();
    const q = new Sql();
    const rs = await crm.tx.query(`select ${NOTE}, ${cursorKeySql("n.created_at")} as _ck from public.crm_notes n where n.workspace_id = ${q.p(crm.ws)}::uuid
      ${cur ? `and (n.created_at, n.id) < ((${q.p(cur.k)}::text || 'Z')::timestamptz, ${q.p(cur.i)}::uuid)` : ""} order by n.created_at desc, n.id desc limit ${q.p(pq.value.limit + 1)}::int`, q.params);
    const page = rs.slice(0, pq.value.limit), last = page[page.length - 1];
    return list(page.map(noteOut), rs.length > pq.value.limit ? encodeCursor({ m: "n", k: String(last._ck), i: String(last.id), f: fp }) : null);
  }));
}
const oneNote = async (crm: Crm, id: string) => {
  const [n] = await crm.tx.query(`select ${NOTE} from public.crm_notes n where n.id = $1::uuid and n.workspace_id = $2::uuid`, [id, crm.ws]);
  if (!n) throw notFound("Note");
  return noteOut(n);
};
export async function getNote(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Note");
  return ok(ctx, await inCrm(ctx, { table: "crm_notes", id, what: "Note" }, (crm) => oneNote(crm, id)));
}
export async function deleteNote(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Note");
  await inCrm(ctx, { table: "crm_notes", id, what: "Note" }, async (crm) => {
    await oneNote(crm, id);
    // (the policy decides: anyone who can change the record, or for a note about none, whoever wrote it and the admins)
    if (!(await crm.tx.query(`delete from public.crm_notes n where n.id = $1::uuid and n.workspace_id = $2::uuid returning 1`, [id, crm.ws])).length) throw forbidden("You can read this note but not delete it.");
  });
  return ok(ctx, null, 204);
}

/* ============================================================ comments */

const COMMENT = `c.id::text as id, c.workspace_id::text as workspace_id, c.record_id::text as record_id, c.entry_id::text as entry_id, c.thread_id::text as thread_id, c.body, c.mentions::text[] as mentions, c.resolved_at, c.created_by::text as created_by, c.created_at, c.edited_at`;
const commentOut = (r: Row) => ({
  object: "crm_comment" as const, id: String(r.id), workspaceId: String(r.workspace_id), recordId: String(r.record_id), entryId: s(r.entry_id), threadId: s(r.thread_id), text: String(r.body ?? ""),
  mentions: (Array.isArray(r.mentions) ? r.mentions : []).map(String), resolvedAt: r.resolved_at ? isoTime(r.resolved_at) : null, createdBy: s(r.created_by), createdAt: isoTime(r.created_at)!, editedAt: r.edited_at ? isoTime(r.edited_at) : null,
});
export async function listComments(ctx: RouteContext): Promise<Response> {
  const id = idOf(ctx, "Record"), pq = parsePageQuery(ctx.url.searchParams);
  if (!pq.ok) throw badQuery(pq.fields);
  const fp = await queryFingerprint({ r: "crm-comments", id }), cur = pq.value.cursor ? decodeCursor(pq.value.cursor) : null;
  if (pq.value.cursor && (!cur || cur.m !== "c" || cur.f !== fp)) throw staleCursor();
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const q = new Sql();
    // (one written on a list's entry is only there for people who can see that list: the policy's)
    const rs = await crm.tx.query(`select ${COMMENT}, ${cursorKeySql("c.created_at")} as _ck from public.crm_comments c where c.workspace_id = ${q.p(crm.ws)}::uuid and c.record_id = ${q.p(id)}::uuid
      ${cur ? `and (c.created_at, c.id) < ((${q.p(cur.k)}::text || 'Z')::timestamptz, ${q.p(cur.i)}::uuid)` : ""} order by c.created_at desc, c.id desc limit ${q.p(pq.value.limit + 1)}::int`, q.params);
    const page = rs.slice(0, pq.value.limit), last = page[page.length - 1];
    return list(page.map(commentOut), rs.length > pq.value.limit ? encodeCursor({ m: "c", k: String(last._ck), i: String(last.id), f: fp }) : null);
  }));
}
export async function addComment(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record"), b = bodyOf(ctx, ["text", "mentions", "entryId", "replyTo"]), fields: FieldErrors = {};
  const text = typeof b.text === "string" ? plain(b.text).trim() : "";
  if (!text) fields.text = "Write something.";
  else if (text.length > 20_000) fields.text = "Keep a comment under 20,000 characters.";
  for (const k of ["entryId", "replyTo"] as const) if (b[k] !== undefined && b[k] !== null && !isUuid(b[k])) fields[k] = k === "entryId" ? "Give the list entry's id." : "Give the comment's id.";
  const who = b.mentions === undefined || b.mentions === null ? [] : b.mentions;
  if (!Array.isArray(who) || who.length > 50 || who.some((x) => typeof x !== "string")) fields.mentions = "A list of up to 50 teammates, by email address or id.";
  stop(fields);
  const out = await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const r = await crm.record(id);
    if (!r || !crm.object(r.objectId)) throw notFound("Record");
    const people: string[] = [];
    for (const [i, ref] of (who as string[]).entries()) { const p = await teammate(crm, ref); if (p) people.push(p); else fields[`mentions.${i}`] = noSuchPerson(ref); }
    stop(fields);
    // (the database checks the entry and the thread, and leaves out anyone mentioned who can't see this)
    const [c] = await crm.tx.query(`insert into public.crm_comments as c (workspace_id, record_id, entry_id, thread_id, body, mentions, created_by) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
        (select coalesce(array_agg(x::uuid), '{}') from jsonb_array_elements_text($6::text::jsonb) x), $7::uuid) returning ${COMMENT}`,
      [crm.ws, id, b.entryId ?? null, b.replyTo ?? null, text, JSON.stringify([...new Set(people)]), crm.me]);
    return commentOut(c);
  });
  return ok(ctx, out, 201);
}
export async function deleteComment(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Comment");
  await inCrm(ctx, { table: "crm_comments", id, what: "Comment" }, async (crm) => {
    if (!(await crm.tx.query(`delete from public.crm_comments c where c.id = $1::uuid and c.workspace_id = $2::uuid returning 1`, [id, crm.ws])).length) throw forbidden("Only the person who wrote it, or someone with full access to the record, can delete a comment.");
  });
  return ok(ctx, null, 204);
}

/* ============================================================ what an attribute was */

/** An attribute of a record or a list entry through time, newest first: each change, from what to what, who and when. */
const history = (what: "Record" | "List entry", table: "crm_records" | "crm_entries") => async (ctx: RouteContext): Promise<Response> => {
  const id = idOf(ctx, what), ref = (ctx.params.attribute ?? "").trim().toLowerCase(), pq = parsePageQuery(ctx.url.searchParams);
  if (!pq.ok) throw badQuery(pq.fields);
  const fp = await queryFingerprint({ r: "crm-values", id, ref }), cur = pq.value.cursor ? decodePage(pq.value.cursor) : null;
  if (pq.value.cursor && (!cur || cur.s !== "values" || cur.f !== fp || !/^\d{1,18}$/.test(cur.k ?? ""))) throw staleCursor();
  return ok(ctx, await inCrm(ctx, { table, id, what }, async (crm) => {
    const [row] = await crm.tx.query(`select x.${table === "crm_records" ? "object_id" : "list_id"}::text as owner from public.${table} x where x.id = $1::uuid and x.workspace_id = $2::uuid`, [id, crm.ws]);
    if (!row) throw notFound(what);
    const own = (table === "crm_records" ? crm.ofObject(String(row.owner)) : crm.ofList(String(row.owner))), a = own.find((x) => x.slug === ref || x.id === ref);
    if (!a) throw new ApiFail(404, "not_found", `There's no attribute called "${ref.slice(0, 60)}" here. Use one of: ${own.filter((x) => !x.archived && !isReadOnly(x)).slice(0, 80).map((x) => x.slug).join(", ")}.`);
    if (isReadOnly(a)) throw new ApiFail(404, "not_found", `${a.title} is worked out by Kanbo as it's read, so it has no history.`);
    const q = new Sql();
    const rs = await crm.tx.query(`select c.id::text as id, c.old_value::text as old_value, c.new_value::text as new_value, c.actor::text as actor, c.source, c.at from public.crm_changes c
      where c.workspace_id = ${q.p(crm.ws)}::uuid and c.attribute_id = ${q.p(a.id)}::uuid and c.kind = 'value' and ${table === "crm_records" ? `c.record_id = ${q.p(id)}::uuid and c.entry_id is null` : `c.entry_id = ${q.p(id)}::uuid`}
      ${cur ? `and c.id < ${q.p(cur.k)}::bigint` : ""} order by c.id desc limit ${q.p(pq.value.limit + 1)}::int`, q.params);
    const page = rs.slice(0, pq.value.limit), last = page[page.length - 1], live: Attribute = { ...a, archived: false }, people = new Set<string>(), links = new Set<string>();
    for (const c of page) { if (c.actor) people.add(String(c.actor)); for (const k of ["old_value", "new_value"]) pointedAt([live], { [a.id]: c[k] = typeof c[k] === "string" ? JSON.parse(c[k]) : null }, null, LINKS_ONE, people, links); }
    const names = (await crm.names([], LINKS_ONE, { people, records: links }))(null);
    return list(page.map((c) => ({
      object: "crm_value_change", id: `change_${c.id}`, attribute: a.slug, at: isoTime(c.at)!, from: valueOut(live, c.old_value, null, names), to: valueOut(live, c.new_value, null, names), by: personOut(s(c.actor), names), source: String(c.source ?? "person"),
    })), rs.length > pq.value.limit ? encodePage({ s: "values", k: String(last.id), i: id, f: fp }) : null);
  }));
};
export const recordHistory = history("Record", "crm_records");
export const entryHistory = history("List entry", "crm_entries");

/* ============================================================ setting it up: attributes, options, objects and lists */

const TYPES: readonly AttrType[] = ["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record"];
const COLORS = ["grey", "blue", "teal", "green", "yellow", "orange", "red", "pink", "violet"], OUTCOMES = ["open", "won", "lost"];
const OPTION_FIELDS = ["title", "color", "outcome"], ATTRIBUTE_FIELDS = ["title", "slug", "type", "description", "multi", "required", "unique", "options", "objects", "inverse", "currency", "percent"];
const obj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const strange = (v: Row, allowed: string[], at: string, fields: FieldErrors) => { for (const k of Object.keys(v)) if (!allowed.includes(k)) fields[`${at}${k}`] = `Unknown field. This takes ${allowed.join(", ")}.`; };
const title = (v: unknown, at: string, max: number, fields: FieldErrors): string => {
  const t = typeof v === "string" ? oneLine(cleanText(v)).trim() : "";
  if (!t) fields[at] = "Give it a name.";
  else if (t.length > max) fields[at] = `Keep it under ${max} characters.`;
  return t;
};

/** One option from a body: its title, or { title, color?, outcome? }. */
function optionIn(v: unknown, at: string, stage: boolean, fields: FieldErrors): Partial<AttrOption> {
  const o = typeof v === "string" ? { title: v } : obj(v) ? v : null;
  if (!o) { fields[at] = "A title, or { \"title\": … }."; return {}; }
  strange(o, OPTION_FIELDS, `${at}.`, fields);
  if (o.color !== undefined && !COLORS.includes(String(o.color))) fields[`${at}.color`] = `Use one of: ${COLORS.join(", ")}.`;
  if (o.outcome !== undefined && (!stage || !OUTCOMES.includes(String(o.outcome)))) fields[`${at}.outcome`] = stage ? "Use open, won or lost." : "Only a status attribute's stages have an outcome.";
  return { title: title(o.title, `${at}.title`, 200, fields), ...(o.color ? { color: String(o.color) as AttrOption["color"] } : {}), ...(o.outcome ? { outcome: o.outcome as AttrOption["outcome"] } : {}) };
}

/** A new attribute from a body, as crm_save_attribute takes it. `at` goes in front of the names in errors. */
function attributeIn(crm: Crm, b: unknown, fields: FieldErrors, at = ""): { attribute: Row; inverse: Row | null } {
  if (!obj(b)) { fields[at.replace(/\.$/, "") || "body"] = "Send an object with a title and a type."; return { attribute: {}, inverse: null }; }
  strange(b, ATTRIBUTE_FIELDS, at, fields);
  const type = b.type as AttrType, config: Row = {}, out: Row = { title: title(b.title, `${at}title`, 100, fields), type };
  if (b.type === "formula") fields[`${at}type`] = "Formulas are written in Kanbo, where they can be tried on your records.";
  else if (!TYPES.includes(type)) fields[`${at}type`] = `Use one of: ${TYPES.join(", ")}.`;
  if (b.slug !== undefined) { if (typeof b.slug === "string" && /^[a-z][a-z0-9_]{0,47}$/.test(b.slug)) out.slug = b.slug; else fields[`${at}slug`] = "Lower case letters, numbers and _, starting with a letter, up to 48."; }
  common(b, out, fields, at);
  const only = (k: string, types: AttrType[], say: string) => { if (b[k] !== undefined && !types.includes(type)) fields[`${at}${k}`] ??= `Only for ${say}.`; return b[k] !== undefined && types.includes(type); };
  if (only("options", ["select", "status"], "select and status attributes")) {
    if (!Array.isArray(b.options) || b.options.length > 500) fields[`${at}options`] = "A list of up to 500 options. Add more one at a time.";
    else config.options = b.options.map((o, i) => optionIn(o, `${at}options.${i}`, type === "status", fields));
  } else if (type === "status") fields[`${at}options`] ??= "Give a status attribute its stages, in order.";
  if (only("currency", ["currency"], "currency attributes")) currency(b.currency, config, fields, at);
  if (only("percent", ["number"], "number attributes")) flag(b.percent, "percent", config, fields, at);
  let inverse: Row | null = null;
  if (only("objects", ["record"], "record attributes")) {
    const ids = (Array.isArray(b.objects) ? b.objects : [b.objects]).map((x) => crm.objects.find((o) => o.enabled && (o.slug === String(x).toLowerCase() || o.id === String(x).toLowerCase()))?.id);
    if (!ids.length || ids.some((i) => !i)) fields[`${at}objects`] = `Which kinds of record it links to: ${crm.objects.filter((o) => o.enabled).slice(0, 40).map((o) => o.slug).join(", ")}.`;
    else config.objects = ids;
    if (b.inverse !== undefined && b.inverse !== null) {
      if (!obj(b.inverse) || ids.length !== 1) fields[`${at}inverse`] = "For a link to one kind of record: { \"title\": …, \"multi\": true }, the attribute that shows it from the other side.";
      else { strange(b.inverse, ["title", "multi"], `${at}inverse.`, fields); inverse = { objectId: ids[0], title: title(b.inverse.title, `${at}inverse.title`, 100, fields), multi: b.inverse.multi === true }; }
    }
  } else if (type === "record") fields[`${at}objects`] ??= "Say which kinds of record it links to.";
  else if (b.inverse !== undefined) fields[`${at}inverse`] = "Only for record attributes.";
  return { attribute: { ...out, config }, inverse };
}
function flag(v: unknown, k: string, to: Row, fields: FieldErrors, at = "") { if (typeof v === "boolean") to[k] = v; else fields[`${at}${k}`] = "Use true or false."; }
function currency(v: unknown, to: Row, fields: FieldErrors, at = "") { if (typeof v === "string" && /^[A-Za-z]{3}$/.test(v)) to.currency = v.toUpperCase(); else fields[`${at}currency`] = "A currency code, like GBP."; }
/** What a new attribute and a changed one share. */
function common(b: Row, out: Row, fields: FieldErrors, at = "") {
  if (b.description !== undefined) { if (b.description === null || (typeof b.description === "string" && b.description.length <= 1000)) out.description = plain(b.description ?? "").trim(); else fields[`${at}description`] = "Keep it under 1,000 characters."; }
  for (const k of ["multi", "required", "unique"]) if (b[k] !== undefined) flag(b[k], k, out, fields, at);
}

const fullAccess = (what: string) => `You need full access to ${what} to set up its attributes.`;
/** The attribute with what setting it up needs: every option, archived ones too, with its colour. */
function setUp(crm: Crm, a: Attribute) {
  return {
    ...attributeOut(a, (i) => crm.object(i)?.slug, crm.currency), objectSlug: a.objectId ? crm.object(a.objectId)?.slug ?? null : null, listId: a.listId, archived: a.archived,
    options: a.type === "select" || a.type === "status" ? (a.config.options ?? []).map((o) => ({ id: o.id, title: o.title, color: o.color ?? "grey", ...(a.type === "status" ? { outcome: o.outcome ?? "open" } : {}), archived: o.archived === true })) : null,
  };
}
const refreshed = async (crm: Crm, id: string) => { await crm.load(); const a = crm.attrs.find((x) => x.id === id); if (!a) throw notFound("Attribute"); return a; };
const saveAttribute = async (crm: Crm, a: Row, inverse: Row | null = null) =>
  String((await crm.tx.query(`select public.crm_save_attribute($1::uuid, $2::text::jsonb, $3::text::jsonb) -> 0 ->> 'id' as id`, [crm.ws, JSON.stringify(a), inverse && JSON.stringify(inverse)]))[0].id);

const newAttribute = (on: "object" | "list") => async (ctx: RouteContext): Promise<Response> => {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ATTRIBUTE_FIELDS), ref = ctx.params[on] ?? "", fields: FieldErrors = {};
  const out = await inCrm(ctx, atRef(ctx, on === "object" ? "crm_objects" : "crm_lists", ref, on === "object" ? "Object" : "List"), async (crm) => {
    const o: Obj | ListRow = on === "object" ? crm.objectBy(ref) : await crm.needList(ref);
    if (!o.write) throw forbidden(fullAccess("plural" in o ? o.plural : o.name));
    const { attribute, inverse } = attributeIn(crm, b, fields);
    stop(fields);
    return setUp(crm, await refreshed(crm, await saveAttribute(crm, { ...attribute, [on === "object" ? "objectId" : "listId"]: o.id }, inverse)));
  });
  return ok(ctx, out, 201);
};
export const addObjectAttribute = newAttribute("object");
export const addListAttribute = newAttribute("list");

/** The attribute a path names, once this request is the workspace's only writer. */
async function theAttribute(crm: Crm, id: string, lock = false): Promise<Attribute> {
  if (lock) { await crm.lock(); await crm.load(); }
  const a = crm.attrs.find((x) => x.id === id);
  if (!a) throw notFound("Attribute");
  return a;
}
const inAttribute = <T>(ctx: RouteContext, fn: (crm: Crm, id: string) => Promise<T>) => { const id = idOf(ctx, "Attribute"); return inCrm(ctx, { table: "crm_attributes", id, what: "Attribute" }, (crm) => fn(crm, id)); };

export async function getAttribute(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  return ok(ctx, await inAttribute(ctx, async (crm, id) => setUp(crm, await theAttribute(crm, id))));
}
export async function updateAttribute(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const b = bodyOf(ctx, ["title", "description", "multi", "required", "unique", "currency", "percent", "archived"]), fields: FieldErrors = {}, change: Row = {}, config: Row = {};
  if (!Object.keys(b).length) throw invalid({ body: "Send what to change." });
  if (b.title !== undefined) change.title = title(b.title, "title", 100, fields);
  common(b, change, fields);
  if (b.archived !== undefined) flag(b.archived, "archived", change, fields);
  if (b.currency !== undefined) currency(b.currency, config, fields);
  if (b.percent !== undefined) flag(b.percent, "percent", config, fields);
  stop(fields);
  return ok(ctx, await inAttribute(ctx, async (crm, id) => {
    const a = await theAttribute(crm, id, true);
    if (b.currency !== undefined && a.type !== "currency") fields.currency = "Only for currency attributes.";
    if (b.percent !== undefined && a.type !== "number") fields.percent = "Only for number attributes.";
    stop(fields);
    await saveAttribute(crm, { id, ...change, ...(Object.keys(config).length ? { config: { ...a.config, ...config } } : {}) });
    return setUp(crm, await refreshed(crm, id));
  }));
}
/** Options are kept as one list, so one is added or changed with the workspace's writer lock held and the rest as they are now. */
async function changeOptions(ctx: RouteContext, change: (a: Attribute, options: Partial<AttrOption>[]) => Partial<AttrOption>[]) {
  return await inAttribute(ctx, async (crm, id) => {
    const a = await theAttribute(crm, id, true);
    if (a.type !== "select" && a.type !== "status") throw invalid({ title: `${a.title} isn't a select or status attribute, so it has no options.` });
    await saveAttribute(crm, { id, config: { ...a.config, options: change(a, [...(a.config.options ?? [])]) } });
    return setUp(crm, await refreshed(crm, id));
  });
}
export async function addOption(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const b = bodyOf(ctx, OPTION_FIELDS);
  return ok(ctx, await changeOptions(ctx, (a, options) => {
    const fields: FieldErrors = {}, o = optionIn(b, "option", a.type === "status", fields);
    stop(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.replace(/^option\./, ""), v])));
    return [...options, o];
  }), 201);
}
export async function updateOption(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const b = bodyOf(ctx, [...OPTION_FIELDS, "archived"]), ref = plain(ctx.params.option ?? "");
  if (!Object.keys(b).length) throw invalid({ body: "Send what to change." });
  return ok(ctx, await changeOptions(ctx, (a, options) => {
    const i = options.findIndex((o) => o.id === ref);
    if (i < 0) throw notFound("Option");
    const { archived, ...rest } = b, fields: FieldErrors = {}, to: Row = {}, o = optionIn({ title: options[i].title, ...rest }, "option", a.type === "status", fields);
    if (archived !== undefined) flag(archived, "archived", to, fields, "option.");
    stop(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.replace(/^option\./, ""), v])));
    options[i] = { ...options[i], ...o, ...to };
    return options;
  }));
}

export async function createObject(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["singular", "plural"]), fields: FieldErrors = {}, singular = title(b.singular, "singular", 60, fields), plural = title(b.plural, "plural", 60, fields);
  stop(fields);
  return ok(ctx, await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => {
    const id = String((await crm.tx.query(`select public.crm_save_object($1::uuid, $2::text::jsonb) ->> 'id' as id`, [crm.ws, JSON.stringify({ singular, plural })]))[0].id);
    await crm.load();
    return { ...crm.objectOut(crm.object(id)!), attributes: crm.attributesOut(crm.ofObject(id)) };
  }), 201);
}
export async function createList(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["name", "object", "attributes"]), fields: FieldErrors = {}, name = title(b.name, "name", 100, fields);
  if (typeof b.object !== "string" || !b.object.trim()) fields.object = "Say which kind of record it holds, like people.";
  if (b.attributes !== undefined && (!Array.isArray(b.attributes) || b.attributes.length > 50)) fields.attributes = "A list of up to 50 attributes. Add more one at a time.";
  stop(fields);
  return ok(ctx, await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => {
    const o = crm.objectBy(b.object as string), attributes = ((b.attributes ?? []) as unknown[]).map((x, i) => {
      const { attribute, inverse } = attributeIn(crm, x, fields, `attributes.${i}.`);
      if (inverse) fields[`attributes.${i}.inverse`] = "A list's own attributes don't show from the other side.";
      return attribute;
    });
    stop(fields);
    const id = String((await crm.tx.query(`select public.crm_save_list($1::uuid, $2::text::jsonb, $3::text::jsonb) ->> 'id' as id`, [crm.ws, JSON.stringify({ name, objectId: o.id }), JSON.stringify(attributes)]))[0].id);
    await crm.load();
    const l = await crm.needList(id);
    return { ...crm.listOut(l), attributes: crm.attributesOut(crm.ofList(id)) };
  }), 201);
}

/* ============================================================ tasks */

/** Tasks as crm_tasks()/crm_save_task() give them, with who has each and the records it's about. */
async function tasksOut(ctx: RouteContext, crm: Crm, ts: Row[]) {
  const ids = (t: Row) => j<string[]>(t.record_ids, []), recs = new Map((await crm.records(ts.flatMap(ids))).map((r) => [r.id, r])), m = ts.some((t) => t.assignee_id) ? await crm.members() : null;
  const names: Names = { ...NONE, person: (i) => m?.get(i) };
  return ts.map((t) => ({
    object: "crm_task", id: String(t.id), title: String(t.title ?? ""), done: t.done === true, dueDate: isoDate(t.due_date), assignee: personOut(s(t.assignee_id), names), projectId: s(t.project_id),
    records: ids(t).map((i) => recs.get(i)).filter((r) => !!r).map((r) => crm.ref(r!)), url: taskUrl(String(t.id), { appUrl: ctx.appUrl }),
  }));
}
const DUE = ["overdue", "today", "week", "none"], TASKS_MAX = 200;
export async function listTasks(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace", "record", "assignee", "due", "done"]);
  const sp = ctx.url.searchParams, record = sp.get("record"), due = sp.get("due"), who = sp.get("assignee"), done = parseBool(sp.get("done")), bad: FieldErrors = {};
  if (done === null) bad.done = "Use true to include finished tasks, or false.";
  if (due && !DUE.includes(due)) bad.due = `Use one of: ${DUE.join(", ")}.`;
  if (record && !isUuid(record)) bad.record = "Use a record's id.";
  if (Object.keys(bad).length) throw badQuery(bad);
  return ok(ctx, await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => {
    const person = who ? await teammate(crm, who) : null;
    if (who && !person) throw badQuery({ assignee: noSuchPerson(who) });
    if (record && !(await crm.record(record.toLowerCase()))) throw notFound("Record");
    const [r] = await crm.tx.query(`select public.crm_tasks($1::uuid, $2::uuid, false, $3::boolean, $4::uuid, $5::text) as t`, [crm.ws, record?.toLowerCase() || null, done, person, due || null]);
    return list(await tasksOut(ctx, crm, j<Row[]>(r?.t, []).slice(0, TASKS_MAX)), null);
  }));
}
export async function createTask(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["title", "dueDate", "assignee", "recordIds"]), fields: FieldErrors = {}, task: Row = { title: title(b.title, "title", 500, fields) };
  if (b.dueDate !== undefined && b.dueDate !== null) { if (isRealDate(b.dueDate)) task.dueDate = b.dueDate; else fields.dueDate = "Use a date like 2027-01-05."; }
  const recs = b.recordIds ?? [];
  if (!Array.isArray(recs) || recs.length > 100 || recs.some((x) => !isUuid(x))) fields.recordIds = "A list of up to 100 record ids.";
  stop(fields);
  // (a record's id says which workspace, so someone in two needn't)
  const first = (recs as string[])[0]?.toLowerCase(), at = first && !workspaceOf(ctx) ? { table: "crm_records" as const, id: first, what: "Record" } : { workspace: workspaceOf(ctx) };
  return ok(ctx, await inCrm(ctx, at, async (crm) => {
    if (b.assignee !== undefined) {
      task.assigneeId = b.assignee === null ? null : await teammate(crm, b.assignee);
      if (b.assignee !== null && !task.assigneeId) throw invalid({ assignee: noSuchPerson(b.assignee) });
    }
    const [r] = await crm.tx.query(`select public.crm_save_task($1::uuid, $2::text::jsonb) as t`, [crm.ws, JSON.stringify({ ...task, recordIds: recs })]);
    return (await tasksOut(ctx, crm, [j<Row>(r?.t, {})]))[0];
  }), 201);
}

/* ============================================================ finding what was written, said or planned */

const KINDS = ["note", "comment", "task", "call", "activity", "email", "meeting"];
/** Notes, comments, tasks, calls, emails and meetings by their words, newest first (crm_search_activity: what the person can't see isn't there). */
export async function searchActivity(ctx: RouteContext): Promise<Response> {
  const pq = parsePageQuery(ctx.url.searchParams, ["workspace", "q", "types", "record"]);
  if (!pq.ok) throw badQuery(pq.fields);
  const words = cleanText(pq.value.extra.q ?? "").trim(), types = (pq.value.extra.types ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean), record = pq.value.extra.record?.toLowerCase(), bad: FieldErrors = {};
  if (pq.value.cursor) bad.cursor = "This search has one page: the newest matches first. Narrow the words, or give a record.";
  if (!words) bad.q = "Say what to look for."; else if (words.length > 200) bad.q = "Keep it under 200 characters.";
  if (types.some((t) => !KINDS.includes(t))) bad.types = `Use any of: ${KINDS.join(", ")}.`;
  if (record && !isUuid(record)) bad.record = "Use a record's id.";
  if (Object.keys(bad).length) throw badQuery(bad);
  return ok(ctx, await inCrm(ctx, record && !workspaceOf(ctx) ? { table: "crm_records", id: record, what: "Record" } : { workspace: workspaceOf(ctx) }, async (crm) => {
    if (record && !(await crm.record(record))) throw notFound("Record");
    const [r] = await crm.tx.query(`select public.crm_search_activity($1::uuid, $2::text, (select array_agg(x) from jsonb_array_elements_text($3::text::jsonb) x), $4::uuid, $5::int) as h`, [crm.ws, words, JSON.stringify(types), record ?? null, Math.min(pq.value.limit, 50)]);
    const hits = j<Row[]>(r?.h, []), ids = (h: Row) => j<string[]>(h.record_ids, []), recs = new Map((await crm.records(hits.flatMap(ids))).map((x) => [x.id, x])), m = hits.some((h) => h.user_id) ? await crm.members() : null;
    return list(hits.map((h) => ({
      object: "crm_activity_match", type: String(h.what), id: String(h.id), title: s(h.title) || null, snippet: s(h.snippet) || null, at: isoTime(h.at)!, by: personOut(s(h.user_id), { ...NONE, person: (i) => m?.get(i) }),
      records: ids(h).map((i) => recs.get(i)).filter((x) => !!x).slice(0, 20).map((x) => ({ ...crm.ref(x!), url: crm.recordUrl(x!.objectId, x!.id) })),
    })), null);
  }));
}

/* ============================================================ figures */

const MEASURES = ["count", "sum", "avg", "min", "max"] as const, EVERY = ["day", "week", "month", "quarter", "year"] as const;
export const REPORT_ROWS = 50_000;
const ADDS_UP: AttrType[] = ["number", "currency", "rating"];
/**
 * A count, sum, average, smallest or largest, in all or for each of something, worked out by the engine the app's own
 * reports use. The filter runs in the database, and only the one or two attributes it needs are read.
 */
export async function report(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace", "object", "list", "filter", "measure", "of", "by", "every"]);
  const g = (k: string) => ctx.url.searchParams.get(k)?.trim() || undefined, object = g("object"), lst = g("list"), measure = (g("measure") ?? "count") as typeof MEASURES[number], of = g("of"), by = g("by"), every = g("every"), bad: FieldErrors = {};
  if (!object === !lst) bad.object = "Give object, a kind of record, or list, a list, and not both.";
  if (!MEASURES.includes(measure)) bad.measure = `Use one of: ${MEASURES.join(", ")}.`;
  else if (measure === "count" ? of : !of) bad.of = measure === "count" ? "A count is of records, so leave this out." : `Say which number to work out the ${measure} of, by its slug.`;
  if (every && !(EVERY as readonly string[]).includes(every)) bad.every = `Use one of: ${EVERY.join(", ")}.`;
  if (every && !by) bad.every = "Give by, a date, to see it for each period.";
  if (Object.keys(bad).length) throw badQuery(bad);
  const ref = (object ?? lst)!;
  return ok(ctx, await inCrm(ctx, atRef(ctx, object ? "crm_objects" : "crm_lists", ref, object ? "Object" : "List"), async (crm) => {
    const l = lst ? await crm.needList(ref) : null, o = l ? crm.object(l.objectId)! : crm.objectBy(ref), theirs = crm.ofObject(o.id), own = l ? crm.ofList(l.id) : [];
    // (as in a list's filters: its own attributes by slug, the record's as record.<slug>)
    const attrs = new Map<string, { a: Attribute; from: "r" | "e" }>([...theirs.map((a) => [l ? `record.${a.slug}` : a.slug, { a, from: "r" }] as const), ...own.map((a) => [a.slug, { a, from: "e" }] as const)].filter(([, x]) => !x.a.archived).map(([k, x]) => [k, x]));
    const find = (name: string, at: "of" | "by") => {
      const x = attrs.get(name);
      if (x && x.a.type !== "formula" && x.a.type !== "strength" && x.a.type !== "interaction") return x;
      const could = [...attrs].filter(([, y]) => !isReadOnly(y.a) && (at === "by" || ADDS_UP.includes(y.a.type))).map(([k]) => k);
      throw badQuery({ [at]: x ? `${x.a.title} is worked out by Kanbo as it's read, and those can't be used here.` : `There's nothing called "${name.slice(0, 60)}" to use here.${could.length ? ` Use one of: ${could.slice(0, 60).join(", ")}.` : ""}` });
    };
    const num = of ? find(of, "of") : null;
    if (num && !ADDS_UP.includes(num.a.type)) throw badQuery({ of: `${num.a.title} isn't a number.` });
    const pseudo = by === "$created_at" ? (l ? "$entry_created_at" : by) : by === "$created_by" ? (l ? "$entry_created_by" : by) : null, group = by && !pseudo ? find(by, "by") : null;
    const dated = pseudo ? pseudo.endsWith("_at") : !!group && (group.a.type === "date" || group.a.type === "timestamp");
    if (every && !dated) throw badQuery({ every: "Only when by is a date." });

    const q = new Sql(), errors: FieldErrors = {}, all = [...own, ...theirs];
    const f = await filterSql(q, filterOf(g("filter")), finder(l ? fieldMap(ENTRY_FIELDS, [...own.map((a): [string, Attribute, string] => [a.slug, a, 'e."values"']), ...theirs.map((a): [string, Attribute, string] => [`record.${a.slug}`, a, 'r."values"'])])
      : fieldMap(RECORD_FIELDS, theirs.map((a) => [a.slug, a, 'r."values"'])), all), crm.look, errors);
    if (Object.keys(errors).length) throw badQuery(errors);
    const need = (from: "r" | "e") => { const ids = [num, group].filter((x) => x?.from === from).map((x) => x!.a.id); return ids.length ? `jsonb_build_object(${ids.map((i) => `${q.p(i)}::text, ${from}."values" -> ${q.p(i)}::text`).join(", ")})` : "'{}'::jsonb"; };
    const rs = await crm.tx.query(`select r.id::text as id, r.created_at, r.created_by::text as created_by, ${need("r")} as v${l ? `, e.id::text as e_id, e.created_at as e_at, e.created_by::text as e_by, ${need("e")} as ev` : ""}
      from ${l ? "public.crm_entries e join public.crm_records r on r.id = e.record_id" : "public.crm_records r"} where ${l ? `e.list_id = ${q.p(l.id)}::uuid and e.workspace_id` : `r.object_id = ${q.p(o.id)}::uuid and r.workspace_id`} = ${q.p(crm.ws)}::uuid${f ? ` and ${f}` : ""} limit ${REPORT_ROWS + 1}`, q.params);
    if (rs.length > REPORT_ROWS) throw badQuery({ filter: `That's over ${REPORT_ROWS.toLocaleString("en-GB")}. Narrow it with a filter.` });
    const rows = rs.map((r): EvalRow => ({
      record: { id: String(r.id), workspaceId: crm.ws, objectId: o.id, name: "", values: j<Values>(r.v, {}), comms: null, logoUrl: null, createdAt: isoTime(r.created_at)!, createdBy: s(r.created_by), createdSource: "person", updatedAt: isoTime(r.created_at)! },
      entry: l ? { id: String(r.e_id), workspaceId: crm.ws, listId: l.id, recordId: String(r.id), values: j<Values>(r.ev, {}), position: 0, createdAt: isoTime(r.e_at)!, createdBy: s(r.e_by), updatedAt: isoTime(r.e_at)! } : null,
    }));
    // names for what it's grouped by (records: only ones the person can see have one)
    const links = new Set<string>();
    if (group?.a.type === "record") for (const r of rows) pointedAt([group.a], (group.from === "e" ? r.entry! : r.record).values, null, LINKS_ONE, new Set(), links);
    const known = new Map((links.size ? (await crm.tx.query(`select r.id::text as id, r.name, r.object_id::text as object_id from public.crm_records r where r.workspace_id = $1::uuid and r.id in (select x::uuid from jsonb_array_elements_text($2::text::jsonb) x)`, [crm.ws, JSON.stringify([...links])])) : []).map((r) => [String(r.id), r]));
    const members = await crm.members();
    const x: EvalCtx = {
      attrs: new Map(crm.attrs.map((a) => [a.id, a])), objects: new Map(crm.objects.map((y) => [y.id, y as unknown as CrmObject])), me: crm.me, now: new Date(), tz: await crm.zone(), currency: crm.currency, memberName: (i) => members.get(i)?.name ?? members.get(i)?.email ?? undefined,
      record: (i) => { const r = known.get(i); return r ? { id: i, workspaceId: crm.ws, objectId: String(r.object_id), name: String(r.name ?? ""), values: {}, comms: null, logoUrl: null, createdAt: "", createdBy: null, createdSource: "person", updatedAt: "" } : undefined; },
    };
    const col = (y: { a: Attribute } | null): ColumnRef | undefined => (y ? { attr: y.a.id } : undefined);
    const config: Report["config"] = { source: l ? { listId: l.id } : { objectId: o.id }, filter: null, metric: { fn: measure, ...(num ? { col: col(num) } : {}) }, chart: by ? "table" : "number", groupBy: pseudo ? { attr: pseudo as ColumnRef["attr"] } : col(group) ?? null, ...(dated ? { bucket: (every ?? "month") as typeof EVERY[number] } : {}) };
    const got = runReport({ type: "insight", config }, { rows, changes: [] }, x), money = got.format.type === "currency";
    return {
      object: "crm_report", workspaceId: crm.ws, objectSlug: o.slug, listSlug: l?.slug ?? null, measure, of: of ?? null, by: by ?? null, every: dated ? every ?? "month" : null,
      currency: money ? got.format.currency ?? crm.currency : null, percent: got.format.percent === true, total: got.total, rows: rows.length,
      groups: by ? got.categories.map((c, i) => ({ key: c.key || null, label: c.label, value: got.values[0]?.[i] ?? null })) : [],
    };
  }));
}
