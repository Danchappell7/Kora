// ============================================================
// KANBO — public API v1: the CRM (0062).
//
// Everything runs as the key's person through asUser(): row-level security
// decides what is read, and every write goes through the same crm_* functions
// the app calls (they check access, required and unique values, two-way links
// and history). So a kind of record or a list somebody can't see in Kanbo
// isn't here for them either, a guest has no CRM at all, and a team key stays
// in its workspace (the functions ask api_scope_ok, and every query below
// names the workspace too).
//
// Before migration 0062 there are no crm_* tables: every endpoint then
// answers 404 "The CRM isn't switched on".
//
// Values speak slugs (crmValues.ts), filters and pages are SQL (crmFilter.ts).
// ============================================================
import { evaluateFormula } from "../crm/formula.ts";
import { historyIndex } from "../crm/report.ts";
import { normalizeValue, parseDomain, parseEmail } from "../crm/values.ts";
import type { EvalCtx } from "../crm/evalTypes.ts";
import type { Change, Comms, CrmObject, CrmRecord, Row as EvalRow, Value, Values } from "../crm/types.ts";
import { ApiFail, asUser, badQuery, etagFor, etagMatches, forbidden, invalid, keyWorkspace, list, notFound, ok, OUTSIDE_WORKSPACE, pgFailure, preconditionFailed, Sql } from "./core.ts";
import { attrField, decodePage, encodePage, ENTRY_FIELDS, filterSql, type Field, pageSql, parseSort, RECORD_FIELDS, wordsSql } from "./crmFilter.ts";
import { type Attribute, attributeOut, isList, LINKS_MANY, LINKS_ONE, type Lookups, type Names, personOut, type PersonRef, plain, pointedAt, type RecordRef, valueOut, valuesIn, valuesOut } from "./crmValues.ts";
import type { RouteContext } from "./router.ts";
import { isoDate, isoTime, taskUrl } from "./serialise.ts";
import type { Tx } from "./types.ts";
import { cleanText, cursorKeySql, decodeCursor, encodeCursor, type FieldErrors, isUuid, oneLine, parseBool, parsePageQuery, queryFingerprint, unknownParams } from "./validate.ts";

type Row = Record<string, unknown>;
export const CRM_OFF = "The CRM isn't switched on.";
export const CRM_GUESTS = "The CRM is for the team's owners, admins and members, so there's nothing in it for guests.";
/** (the phone app says this too, so nothing in it about paying) */
export const CRM_CLOSED = "The CRM isn't switched on for this workspace.";
export const CRM_NOT_STARTED = "The CRM isn't set up in this workspace yet. Open CRM in Kanbo once and it's ready.";

export const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
export const j = <T>(v: unknown, or: T): T => (v === null || v === undefined ? or : typeof v === "string" ? JSON.parse(v) as T : v as T);
export const uuids = (q: Sql, ids: Iterable<string>) => `(select (jsonb_array_elements_text(${q.p(JSON.stringify([...ids]))}::text::jsonb))::uuid)`;

/* ============================================================ errors */

const CODES: Record<string, [number, "forbidden" | "not_found" | "conflict" | "validation_failed"]> = {
  CRM_FORBIDDEN: [403, "forbidden"], CRM_NOT_FOUND: [404, "not_found"], CRM_UNIQUE: [409, "conflict"], CRM_REQUIRED: [422, "validation_failed"],
  CRM_RULE: [422, "validation_failed"], CRM_INVALID: [422, "validation_failed"], CRM_LIMIT: [422, "validation_failed"], CRM_READONLY: [422, "validation_failed"],
};
/** A crm_* function's refusal ("CRM_UNIQUE Jane already has …", with the attribute in DETAIL) as the API's; null for anything else. */
export function crmFailure(e: unknown, slugOf: (attributeId: string) => string | undefined): ApiFail | null {
  const m = /^(CRM_[A-Z_]+) ([\s\S]+)$/.exec(String((e as { message?: unknown })?.message ?? "")), to = m && CODES[m[1]];
  if (!m || !to) return null;
  let d: Row = {};
  try { d = JSON.parse(String((e as { detail?: unknown })?.detail ?? "{}")) as Row; } catch { /* no detail */ }
  const slug = d.attributeId ? slugOf(String(d.attributeId)) : undefined, message = m[2].replace(/’/g, "'");
  const details = {
    ...(to[0] === 422 || slug ? { fields: { [slug ? `values.${slug}` : /^A picture /.test(message) ? "logoUrl" : "values"]: message } } : {}),
    // who has the value already, so a sync can update that one
    ...(m[1] === "CRM_UNIQUE" && isUuid(d.recordId) ? { recordId: d.recordId } : {}),
  };
  return new ApiFail(to[0], to[1], message, Object.keys(details).length ? details : undefined);
}

/* ============================================================ the workspace's CRM */

export interface Obj { id: string; slug: string; singular: string; plural: string; kind: string; enabled: boolean; icon: string; color: string; write: boolean }
export interface ListRow { id: string; objectId: string; slug: string; name: string; write: boolean; createdBy: string | null; createdAt: string }

/** One request's view of a workspace's CRM, as the key's person sees it. */
export class Crm {
  objects: Obj[] = [];
  attrs: Attribute[] = [];
  currency = "GBP";
  tz: string | undefined;
  private people: Map<string, PersonRef> | null = null;
  constructor(readonly ctx: RouteContext, readonly tx: Tx, readonly ws: string) {}

  get me() { return this.ctx.principal.userId; }
  slugOf = (attributeId: string) => this.attrs.find((a) => a.id === attributeId)?.slug;
  object = (id: string) => this.objects.find((o) => o.id === id);
  ofObject(id: string) { return this.attrs.filter((a) => a.objectId === id); }
  ofList(id: string) { return this.attrs.filter((a) => a.listId === id); }

  async load(): Promise<this> {
    const objs = await this.tx.query(`select o.id::text as id, o.slug, o.singular, o.plural, o.kind, o.enabled, o.icon, o.color, o.id in (select public.crm_writable_objects()) as write,
        (select c.currency from public.crm_settings c where c.workspace_id = o.workspace_id) as currency
      from public.crm_objects o where o.workspace_id = $1::uuid order by o.position, o.id`, [this.ws]);
    this.objects = objs.map((r) => ({ id: String(r.id), slug: String(r.slug), singular: String(r.singular), plural: String(r.plural), kind: String(r.kind), enabled: r.enabled === true, icon: String(r.icon ?? ""), color: String(r.color ?? ""), write: r.write === true }));
    if (objs[0]?.currency) this.currency = String(objs[0].currency);
    this.attrs = (await this.tx.query(`select a.id::text as id, a.object_id::text as object_id, a.list_id::text as list_id, a.slug, a.title, a.description, a.type, a.config, a.multi, a.required, a."unique", a.system, a.archived, a.position
      from public.crm_attributes a where a.workspace_id = $1::uuid order by a.position, a.id`, [this.ws])).map((r) => ({
      id: String(r.id), workspaceId: this.ws, objectId: s(r.object_id), listId: s(r.list_id), slug: String(r.slug), title: String(r.title), description: String(r.description ?? ""),
      type: r.type as Attribute["type"], config: j(r.config, {}), multi: r.multi === true, required: r.required === true, unique: r.unique === true, system: r.system === true,
      archived: r.archived === true, defaultValue: null, position: Number(r.position),
    }));
    return this;
  }

  /** One writer at a time, as the crm_* functions do (the same lock): what's read next is still so when it's changed. */
  async lock() { await this.tx.query(`select pg_advisory_xact_lock(hashtextextended('kanbo-crm:' || $1::text, 62))`, [this.ws]); }

  objectBy(ref: string): Obj {
    const k = ref.trim().toLowerCase(), o = this.objects.find((x) => x.enabled && (x.slug === k || x.id === k));
    if (o) return o;
    throw new ApiFail(404, "not_found", `There's no kind of record called "${ref.slice(0, 60)}" here. ${this.kinds()}`);
  }
  private kinds() { const l = this.objects.filter((o) => o.enabled).map((o) => o.slug); return l.length ? `Use one of: ${l.slice(0, 40).join(", ")}.` : "You can't see any kind of record in this workspace."; }

  async members(): Promise<Map<string, PersonRef>> {
    if (this.people) return this.people;
    const rs = await this.tx.query(`select m.user_id::text as id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), nullif(m.name, ''), nullif(p.email, ''), m.email) as name, coalesce(nullif(p.email, ''), m.email) as email, m.role
      from public.workspace_members m left join public.profiles p on p.id = m.user_id where m.workspace_id = $1::uuid and m.user_id is not null and m.status = 'active'`, [this.ws]);
    this.people = new Map(rs.map((r) => [String(r.id), { id: String(r.id), name: s(r.name), email: s(r.email) }]));
    return this.people;
  }

  /** The person's own time zone: their days, weeks and months. */
  async zone(): Promise<string> {
    return this.tz ?? (this.tz = (await this.tx.query<{ tz: string | null }>(`select to_jsonb(p) -> 'notify_prefs' ->> 'timezone' as tz from public.profiles p where p.id = $1::uuid`, [this.me]))[0]?.tz ?? "Europe/London");
  }

  /** The records with these ids the person can see. */
  async records(ids: Iterable<string>): Promise<CrmRecord[]> {
    const want = [...new Set(ids)].filter(isUuid);
    if (!want.length) return [];
    const q = new Sql();
    return (await this.tx.query(`select ${RECORD} from public.crm_records r where r.workspace_id = ${q.p(this.ws)}::uuid and r.id in ${uuids(q, want)}`, q.params)).map(recordOf);
  }
  async record(id: string): Promise<CrmRecord | null> { return (await this.records([id]))[0] ?? null; }

  /* ---------- what a request names ---------- */

  readonly look: Lookups & { list(ref: string): Promise<{ id: string } | null> } = {
    person: async (ref) => {
      if (/^(\$me|me)$/i.test(ref)) return { id: this.me };
      const m = await this.members(), k = ref.toLowerCase(), mail = parseEmail(ref)?.email;
      return m.get(k) ?? (mail ? [...m.values()].find((p) => p.email?.toLowerCase() === mail) : undefined) ?? null;
    },
    record: async (ref, attr) => {
      const objs = (attr.config.objects ?? []).map((i) => this.object(i)).filter((o): o is Obj => !!o);
      return this.find(ref, objs, attr.title);
    },
    list: async (ref) => {
      const l = await this.listBy(ref);
      return l ? { id: l.id } : null;
    },
  };

  /** A record by id, or by a value of a unique attribute (an email address, a domain, your own reference). */
  async find(sent: string, objs: Obj[], title: string): Promise<{ id: string } | { error: string }> {
    const ref = plain(sent);
    const names = objs.map((o) => o.plural).join(" or ") || "records";
    const byId: boolean = isUuid(ref);
    if (byId) {
      const r = await this.record(ref.toLowerCase());
      return r && (!objs.length || objs.some((o) => o.id === r.objectId)) ? { id: r.id } : { error: `${title}: there's no record with the id ${ref} in ${names}.` };
    }
    const q = new Sql(), any: string[] = [], by: string[] = [];
    for (const o of objs) {
      for (const a of this.ofObject(o.id)) {
        if (!a.unique || a.archived) continue;
        by.push(a.title.toLowerCase());
        const v = a.type === "email" ? parseEmail(ref)?.email : a.type === "domain" ? (ref.includes("@") ? null : parseDomain(ref)) : (() => { const n = normalizeValue({ ...a, multi: false }, ref); return n.ok ? n.value : null; })();
        if (v === null || v === undefined) continue;
        any.push(`(r.object_id = ${q.p(o.id)}::uuid and r."values" @> ${q.p(JSON.stringify({ [a.id]: isList(a) ? [v] : v }))}::text::jsonb)`);
      }
    }
    const hits = any.length ? await this.tx.query(`select r.id::text as id from public.crm_records r where r.workspace_id = ${q.p(this.ws)}::uuid and (${any.join(" or ")}) limit 2`, q.params) : [];
    if (hits.length === 1) return { id: String(hits[0].id) };
    const how = by.length ? `a record's id or its ${[...new Set(by)].join(" or ")}` : "a record's id";
    return { error: hits.length ? `${title}: more than one of ${names} matches "${ref.slice(0, 80)}". Use the record's id.` : `${title}: nothing in ${names} matches "${ref.slice(0, 80)}". Use ${how}.` };
  }

  async lists(where = "true", params: unknown[] = []): Promise<(ListRow & { entries: number })[]> {
    return (await this.tx.query(`select l.id::text as id, l.object_id::text as object_id, l.slug, l.name, l.created_by::text as created_by, l.created_at, l.id in (select public.crm_writable_lists()) as write,
        (select count(*) from public.crm_entries e where e.list_id = l.id)::int as entries
      from public.crm_lists l where l.workspace_id = $1::uuid and not l.archived and ${where} order by l.position, l.id`, [this.ws, ...params]))
      .map((r) => ({ id: String(r.id), objectId: String(r.object_id), slug: String(r.slug), name: String(r.name), write: r.write === true, createdBy: s(r.created_by), createdAt: isoTime(r.created_at)!, entries: Number(r.entries) }));
  }
  async listBy(ref: string) {
    const k = plain(ref).toLowerCase();
    return (await (isUuid(k) ? this.lists("l.id = $2::uuid", [k]) : this.lists("l.slug = $2::text", [k])))[0] ?? null;
  }
  async needList(ref: string) {
    const l = await this.listBy(ref);
    if (l && this.object(l.objectId)) return l;
    const all = await this.lists();
    throw new ApiFail(404, "not_found", `There's no list called "${ref.slice(0, 60)}" here.${all.length ? ` Use one of: ${all.slice(0, 40).map((x) => x.slug).join(", ")}.` : ""}`);
  }

  /* ---------- answers ---------- */

  url = (path: string) => { const b = this.ctx.appUrl.replace(/\/+$/, ""); return /^https?:\/\//i.test(b) ? `${b}${path}` : null; };
  recordUrl(objectId: string, id: string) { const o = this.object(objectId); return o ? this.url(`/crm/o/${encodeURIComponent(o.slug)}/${id}`) : null; }
  ref(r: CrmRecord): RecordRef { return { id: r.id, objectSlug: this.object(r.objectId)?.slug ?? null, name: r.name }; }

  /** Names for everything these rows point at, looked up together. */
  async names(rows: EvalRow[], cap: number, more: { people?: Iterable<string>; records?: Iterable<string> } = {}): Promise<(row: EvalRow | null) => Names> {
    const people = new Set<string>(more.people ?? []), links = new Set<string>(more.records ?? []);
    for (const r of rows) {
      pointedAt(this.ofObject(r.record.objectId), r.record.values, r.record.comms, cap, people, links);
      if (r.entry) pointedAt(this.ofList(r.entry.listId), r.entry.values, r.record.comms, cap, people, links);
    }
    const known = new Map<string, CrmRecord>(rows.map((r) => [r.record.id, r.record]));
    for (const r of await this.records([...links].filter((i) => !known.has(i)))) known.set(r.id, r);
    const formulas = await this.formulas(rows, known, links);
    const m = people.size || formulas ? await this.members() : new Map<string, PersonRef>();
    return (row) => ({
      person: (id) => m.get(id),
      record: (id) => { const r = known.get(id); return r ? this.ref(r) : undefined; },
      formula: formulas && row ? (a) => formulas(row, a) : undefined,
      currency: this.currency,
    });
  }

  /**
   * Formula attributes, worked out by the app's own engine. A formula can reach through links, so the records it
   * asks for are loaded and it's tried again; one that needs more than a page's worth of them stays empty.
   */
  private async formulas(rows: EvalRow[], known: Map<string, CrmRecord>, asked: Set<string>) {
    const mine = (r: EvalRow) => [...this.ofObject(r.record.objectId), ...(r.entry ? this.ofList(r.entry.listId) : [])].filter((a) => a.type === "formula" && !a.archived);
    const all = new Map(rows.flatMap(mine).map((a) => [a.id, a]));
    if (!all.size) return null;
    const members = await this.members(), now = new Date(), tz = await this.zone();
    // formulas about time in a stage need the stage's history
    let history: ReturnType<typeof historyIndex> | null = null, cut = false;
    if ([...all.values()].some((a) => /timespentin|stagesince/i.test(a.config.expr ?? ""))) {
      const q = new Sql(), status = this.attrs.filter((a) => a.type === "status").map((a) => a.id);
      const rs = await this.tx.query(`select c.id::text as id, c.record_id::text as record_id, c.entry_id::text as entry_id, c.list_id::text as list_id, c.attribute_id::text as attribute_id, c.object_id::text as object_id, c.kind, c.old_value, c.new_value, c.actor::text as actor, c.source, c.at
        from public.crm_changes c where c.workspace_id = ${q.p(this.ws)}::uuid and c.record_id in ${uuids(q, rows.map((r) => r.record.id))} and (c.attribute_id in ${uuids(q, status)} or c.kind in ('created', 'entry_added')) order by c.id limit 5001`, q.params);
      cut = rs.length > 5000;
      history = historyIndex(rs.map((c): Change => ({ id: Number(c.id), workspaceId: this.ws, objectId: String(c.object_id), recordId: String(c.record_id), entryId: s(c.entry_id), listId: s(c.list_id), attributeId: s(c.attribute_id), kind: c.kind as Change["kind"], old: c.old_value as Value | null, new: c.new_value as Value | null, actor: s(c.actor), source: c.source as Change["source"], at: isoTime(c.at)! })), now);
    }
    let missing = new Set<string>();
    const ctx: EvalCtx = {
      attrs: new Map(this.attrs.map((a) => [a.id, a])), objects: new Map(this.objects.map((o) => [o.id, o as unknown as CrmObject])),
      record: (id) => { const r = known.get(id); if (!r && !asked.has(id)) missing.add(id); return r; },
      me: this.me, now, tz, currency: this.currency, memberName: (id) => members.get(id)?.name ?? undefined,
      members: [...members.values()].map((p) => ({ id: p.id, name: p.name ?? "", email: p.email ?? "" })), ...(history ?? {}),
    };
    for (const id of known.keys()) asked.add(id);
    for (let round = 0; round < 4 && known.size < 2000; round++) {
      missing = new Set();
      for (const r of rows) for (const a of mine(r)) evaluateFormula(a, r, ctx);
      if (!missing.size) break;
      const next = [...missing].slice(0, 2000 - known.size);
      for (const r of await this.records(next)) known.set(r.id, r);
      for (const id of next) asked.add(id);
    }
    return (row: EvalRow, a: Attribute): Value | null => {
      if (cut && /timespentin|stagesince/i.test(a.config.expr ?? "")) return null;
      missing = new Set();
      const v = evaluateFormula(a, row, ctx);
      return missing.size ? null : v;                             // part of it is missing: no answer beats a wrong one
    };
  }

  recordOut(r: CrmRecord, names: Names, cap = LINKS_ONE) {
    const { values, moreLinks } = valuesOut(this.ofObject(r.objectId), r.values, r.comms, names, cap);
    return {
      object: "crm_record" as const, id: r.id, workspaceId: r.workspaceId, objectSlug: this.object(r.objectId)?.slug ?? "", name: r.name, values, moreLinks, logoUrl: r.logoUrl,
      createdAt: r.createdAt, createdBy: r.createdBy, createdSource: r.createdSource, updatedAt: r.updatedAt, url: this.recordUrl(r.objectId, r.id),
    };
  }
  entryOut(row: EvalRow, l: ListRow, names: Names, cap = LINKS_ONE) {
    const e = row.entry!, { values, moreLinks } = valuesOut(this.ofList(l.id), e.values, row.record.comms, names, cap);
    return {
      object: "crm_entry" as const, id: e.id, workspaceId: e.workspaceId, listId: l.id, listSlug: l.slug, listName: l.name, recordId: e.recordId,
      record: { ...this.ref(row.record), url: this.recordUrl(row.record.objectId, row.record.id) }, values, moreLinks,
      createdAt: e.createdAt, createdBy: e.createdBy, updatedAt: e.updatedAt, url: this.url(`/crm/l/${l.id}`),
    };
  }
  async oneRecord(id: string) {
    const r = await this.record(id);
    if (!r) throw notFound("Record");
    const row = { record: r, entry: null };
    return this.recordOut(r, (await this.names([row], LINKS_ONE))(row));
  }
  async oneEntry(id: string) {
    const q = new Sql();
    const [r] = await this.tx.query(`select ${ENTRY}, ${RECORD} from public.crm_entries e join public.crm_records r on r.id = e.record_id where e.workspace_id = ${q.p(this.ws)}::uuid and e.id = ${q.p(id)}::uuid`, q.params);
    const l = r ? await this.listBy(String(r.e_list_id)) : null;
    if (!r || !l) throw notFound("List entry");
    const row = { record: recordOf(r), entry: entryOf(r) };
    return this.entryOut(row, l, (await this.names([row], LINKS_ONE))(row));
  }
  objectOut(o: Obj) {
    return { object: "crm_object" as const, id: o.id, workspaceId: this.ws, slug: o.slug, singular: o.singular, plural: o.plural, kind: o.kind, access: o.write ? "write" : "read", url: this.url(`/crm/o/${encodeURIComponent(o.slug)}`) };
  }
  listOut(l: ListRow & { entries: number }) {
    return { object: "crm_list" as const, id: l.id, workspaceId: this.ws, slug: l.slug, name: l.name, objectSlug: this.object(l.objectId)?.slug ?? null, access: l.write && this.object(l.objectId) ? "write" : "read", entryCount: l.entries, createdAt: l.createdAt, createdBy: l.createdBy, url: this.url(`/crm/l/${l.id}`) };
  }
  attributesOut(attrs: Attribute[]) { return attrs.filter((a) => !a.archived).map((a) => attributeOut(a, (id) => this.object(id)?.slug, this.currency)); }
}

const RECORD = `r.id::text as id, r.workspace_id::text as workspace_id, r.object_id::text as object_id, r.name, r."values", r.comms, r.logo_url, r.created_at, r.created_by::text as created_by, r.created_source, r.updated_at`;
const ENTRY = `e.id::text as e_id, e.workspace_id::text as e_workspace_id, e.list_id::text as e_list_id, e.record_id::text as e_record_id, e."values" as e_values, e.position as e_position, e.created_at as e_created_at, e.created_by::text as e_created_by, e.updated_at as e_updated_at`;
const recordOf = (r: Row): CrmRecord => ({
  id: String(r.id), workspaceId: String(r.workspace_id), objectId: String(r.object_id), name: String(r.name ?? ""), values: j<Values>(r.values, {}), comms: j<Comms | null>(r.comms, null),
  logoUrl: s(r.logo_url), createdAt: isoTime(r.created_at)!, createdBy: s(r.created_by), createdSource: String(r.created_source ?? "person") as CrmRecord["createdSource"], updatedAt: isoTime(r.updated_at)!,
});
const entryOf = (r: Row): NonNullable<EvalRow["entry"]> => ({
  id: String(r.e_id), workspaceId: String(r.e_workspace_id), listId: String(r.e_list_id), recordId: String(r.e_record_id), values: j<Values>(r.e_values, {}), position: Number(r.e_position ?? 0),
  createdAt: isoTime(r.e_created_at)!, createdBy: s(r.e_created_by), updatedAt: isoTime(r.e_updated_at)!,
});

/* ============================================================ opening it */

/** Is 0062 here? Asked first in every request, so nothing below meets a missing table. */
export async function crmOn(tx: Tx): Promise<boolean> {
  return (await tx.query<{ there: boolean }>(`select to_regclass('public.crm_objects') is not null and to_regprocedure('public.crm_my_workspaces()') is not null as there`))[0]?.there === true;
}

/** What a request says about where: a workspace, or something that lives in one. */
type Where = { workspace?: string } | { table: "crm_records" | "crm_entries" | "crm_lists" | "crm_objects" | "crm_notes" | "crm_comments" | "crm_attributes"; id: string; what: string };

/** Why there's no CRM here for somebody: they're a guest, or theirs is closed (0069; my_crm names the teams they're on). `ws` null: in any of theirs. */
async function noCrm(tx: Tx, ws: string | null): Promise<ApiFail> {
  if (!(await tx.query<{ there: boolean }>("select to_regprocedure('public.my_crm()') is not null as there"))[0]?.there) return forbidden(CRM_GUESTS);
  const [r] = await tx.query<{ shut: boolean }>("select exists (select 1 from jsonb_array_elements(public.my_crm() -> 'teams') t where t ->> 'open' = 'false' and ($1::text is null or t ->> 'id' = $1::text)) as shut", [ws]);
  return forbidden(r?.shut ? CRM_CLOSED : CRM_GUESTS);
}

async function resolve(ctx: RouteContext, tx: Tx, at: Where): Promise<string> {
  const pinned = keyWorkspace(ctx.principal);
  const mine = (await tx.query(`select w.id::text as id, w.name from public.crm_my_workspaces() m(id) join public.workspaces w on w.id = m.id order by w.created_at, w.id`)).map((r) => ({ id: String(r.id), name: String(r.name ?? "") }));
  if ("table" in at) {
    // RLS says whether the person can see it; the name of the table is one of the seven above
    const [r] = await tx.query(`select x.workspace_id::text as ws from public.${at.table} x where x.id = $1::uuid and ($2::uuid is null or x.workspace_id = $2::uuid)`, [at.id, pinned]);
    if (r && mine.some((w) => w.id === r.ws)) return String(r.ws);
    throw mine.length ? notFound(at.what) : await noCrm(tx, pinned);
  }
  const given = at.workspace?.trim().toLowerCase();
  if (given !== undefined && given !== "" && !isUuid(given)) throw badQuery({ workspace: "Use a workspace id (GET /workspaces lists them)." });
  if (pinned && given && given !== pinned) throw forbidden(OUTSIDE_WORKSPACE);
  const want = pinned ?? (given || null);
  if (want) {
    if (mine.some((w) => w.id === want)) return want;
    const seen = await tx.query(`select 1 from public.workspaces w where w.id = $1::uuid`, [want]);
    throw seen.length ? await noCrm(tx, want) : notFound("Workspace");
  }
  if (!mine.length) throw await noCrm(tx, null);
  if (mine.length === 1) return mine[0].id;
  const started = (await tx.query(`select distinct o.workspace_id::text as ws from public.crm_objects o`)).map((r) => String(r.ws));
  const live = mine.filter((w) => started.includes(w.id));
  if (live.length === 1) return live[0].id;
  if (!live.length) throw new ApiFail(404, "not_found", CRM_NOT_STARTED);
  throw badQuery({ workspace: `You have more than one workspace with a CRM. Say which: ${live.slice(0, 20).map((w) => `${w.id} (${oneLine(w.name).slice(0, 60)})`).join(", ")}.` });
}

/** Run work on one workspace's CRM as the key's person, with the CRM's own refusals turned into the API's. */
export async function inCrm<T>(ctx: RouteContext, at: Where, fn: (crm: Crm) => Promise<T>): Promise<T> {
  let crm: Crm | null = null;
  try {
    return await asUser(ctx, async (tx) => {
      if (!(await crmOn(tx))) throw new ApiFail(404, "not_found", CRM_OFF);
      crm = await new Crm(ctx, tx, await resolve(ctx, tx, at)).load();
      if (!crm.objects.length) {
        // nothing set up, or nothing this person may see
        throw new ApiFail(404, "not_found", (await tx.query(`select 1 from public.crm_settings c where c.workspace_id = $1::uuid`, [crm.ws])).length ? "You can't see any kind of record in this workspace's CRM." : CRM_NOT_STARTED);
      }
      return await fn(crm);
    });
  } catch (e) {
    if (e instanceof ApiFail) throw e;
    const f = crmFailure(e, (id) => crm?.slugOf(id));
    if (f) throw f;
    // a value the database refused by its own rule: say so rather than answer 500
    if (pgFailure(e) === null && /^P0001$/.test(String((e as { code?: unknown })?.code ?? ""))) throw new ApiFail(422, "validation_failed", "Kanbo couldn't save that.");
    throw e;
  }
}

/* ============================================================ requests */

export const idOf = (ctx: RouteContext, what: string): string => {
  const id = ctx.params.id ?? "";
  if (!isUuid(id)) throw notFound(what);
  return id.toLowerCase();
};
export const noQuery = (ctx: RouteContext, allowed: string[] = []) => {
  const extra = unknownParams(ctx.url.searchParams, allowed);
  if (extra.length) throw badQuery(Object.fromEntries(extra.map((k) => [k, "Unknown query parameter."])));
};
export const workspaceOf = (ctx: RouteContext) => ctx.url.searchParams.get("workspace") ?? undefined;
/** Where an `/objects/:object` path points: a slug needs the workspace, an id says it. */
export const atRef = (ctx: RouteContext, table: "crm_objects" | "crm_lists", ref: string, what: string): Where =>
  isUuid(ref) && !workspaceOf(ctx) ? { table, id: ref.toLowerCase(), what } : { workspace: workspaceOf(ctx) };
export function bodyOf(ctx: RouteContext, allowed: string[]): Record<string, unknown> {
  const b = ctx.body ?? {}, extra = Object.keys(b).filter((k) => !allowed.includes(k));
  if (extra.length) throw invalid(Object.fromEntries(extra.map((k) => [k, `Unknown field. This takes ${allowed.join(", ")}.${allowed.includes("values") ? " Attributes go inside values." : ""}`])));
  return b;
}
export const stop = (fields: FieldErrors) => { if (Object.keys(fields).length) throw invalid(fields); };
function logoOf(b: Record<string, unknown>, fields: FieldErrors): { logoUrl?: string | null } {
  if (b.logoUrl === undefined) return {};
  if (b.logoUrl === null || b.logoUrl === "") return { logoUrl: null };
  if (typeof b.logoUrl === "string" && b.logoUrl.length <= 2000 && /^https:\/\/[^\s\p{C}<>"]+$/iu.test(b.logoUrl.trim())) return { logoUrl: b.logoUrl.trim() };
  fields.logoUrl = "Use an https web address.";
  return {};
}
/** If-Match: the caller's copy (its ETag) must still be current. The workspace's writer lock is held from here on. */
async function current(ctx: RouteContext, crm: Crm, what: string, read: () => Promise<unknown>, always: boolean) {
  const match = ctx.req.headers.get("if-match");
  if (match === null && !always) return;
  await crm.lock();
  if (match !== null && !etagMatches(match, await etagFor(await read()))) throw preconditionFailed(what);
}
const changesList = (v: unknown) => !!v && typeof v === "object" && Object.values(v as object).some((x) => !!x && typeof x === "object" && !Array.isArray(x) && ("add" in x || "remove" in x));
const saved = async (ctx: RouteContext, body: { id: string }, status: number, path: string, extra: Record<string, unknown> = {}) =>
  ok(ctx, { ...body, ...extra }, status, { ...(status === 201 ? { Location: `${ctx.apiBase}/crm/${path}/${body.id}` } : {}), ETag: await etagFor(body) });

/* ============================================================ objects */

/** ?include=attributes: each one with its attributes, in one request. */
const withAttributes = (ctx: RouteContext): boolean => {
  noQuery(ctx, ["workspace", "include"]);
  const v = ctx.url.searchParams.get("include");
  if (v !== null && v !== "" && v !== "attributes") throw badQuery({ include: "Use attributes, or leave it out." });
  return v === "attributes";
};
export async function listObjects(ctx: RouteContext): Promise<Response> {
  const full = withAttributes(ctx);
  return ok(ctx, list(await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => crm.objects.filter((o) => o.enabled).map((o) => ({ ...crm.objectOut(o), ...(full ? { attributes: crm.attributesOut(crm.ofObject(o.id)) } : {}) }))), null));
}
export async function getObject(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const ref = ctx.params.object ?? "";
  return ok(ctx, await inCrm(ctx, atRef(ctx, "crm_objects", ref, "Object"), async (crm) => {
    const o = crm.objectBy(ref);
    return { ...crm.objectOut(o), attributes: crm.attributesOut(crm.ofObject(o.id)) };
  }));
}

/* ============================================================ records */

const PAGE_PARAMS = ["workspace", "filter", "sort"];
export function filterOf(raw: string | undefined): unknown {
  if (raw === undefined || raw.trim() === "") return undefined;
  if (raw.length > 8000) throw badQuery({ filter: "Keep the filter under 8,000 characters." });
  try {
    const f: unknown = JSON.parse(raw);
    if (f !== null) return f;                                      // "null" is a mistake, not a wish for everything
  } catch { /* said below */ }
  throw badQuery({ filter: "Send the filter as JSON, like {\"stage\":\"Lead\"} (URL-encoded)." });
}
export const finder = (fields: Map<string, Field>, attrs: Attribute[]) => (name: string): Field | string => {
  const f = fields.get(name);
  if (f) return f;
  const a = attrs.find((x) => !x.archived && x.slug === name.replace(/^record\./, ""));
  if (a?.type === "formula") return `${a.title} is a formula, and those can't be filtered or sorted by here.`;
  const all = [...fields.keys()];
  return `There's nothing called "${name.slice(0, 60)}" to filter or sort by. Use one of: ${all.slice(0, 80).join(", ")}${all.length > 80 ? " and more" : ""}.`;
};

/** A page of records, or of a list's entries: the filter, the words, the order and the cursor in one statement. */
export async function pageOf(crm: Crm, o: { from: string; where: string; q: Sql; id: string; select: string; fields: Map<string, Field>; attrs: Attribute[]; words?: string }, pq: { limit: number; cursor?: string; extra: Record<string, string> }, tag: string) {
  const { q } = o, errors: FieldErrors = {}, find = finder(o.fields, o.attrs);
  const filter = filterOf(pq.extra.filter), where = [o.where];
  const f = await filterSql(q, filter, find, crm.look, errors);
  if (f) where.push(f);
  if (o.words) where.push(wordsSql(q, o.words, o.attrs));
  const sort = parseSort(pq.extra.sort ?? "-$created_at", find);
  if (typeof sort === "string") errors.sort = sort;
  if (Object.keys(errors).length || typeof sort === "string") throw badQuery(errors);
  const fp = await queryFingerprint({ r: tag, filter: filter === undefined ? undefined : JSON.stringify(filter), q: o.words, sort: sort.key });
  const cur = pq.cursor ? decodePage(pq.cursor) : null;
  const stale = badQuery({ cursor: "This cursor is for a different list. Use the nextCursor from the same request, or leave it out to start again." });
  if (pq.cursor && (!cur || cur.f !== fp || cur.s !== sort.key)) throw stale;
  const p = pageSql(q, sort, o.id, cur);
  if (!p) throw stale;
  const rows = await crm.tx.query(`select ${o.select}, ${p.select} from ${o.from} where ${where.filter(Boolean).join(" and ")}${p.after} order by ${p.order} limit ${q.p(pq.limit + 1)}::int`, q.params);
  const page = rows.slice(0, pq.limit), last = page[page.length - 1], idCol = o.id === "e.id" ? "e_id" : "id";
  return { page, next: rows.length > pq.limit ? encodePage({ s: sort.key, k: s(last._sk), i: String(last[idCol]), f: fp }) : null };
}

export async function listRecords(ctx: RouteContext): Promise<Response> {
  const pq = parsePageQuery(ctx.url.searchParams, [...PAGE_PARAMS, "q"]);
  if (!pq.ok) throw badQuery(pq.fields);
  const words = pq.value.extra.q ? cleanText(pq.value.extra.q) : undefined, ref = ctx.params.object ?? "";
  if (words && words.length > 200) throw badQuery({ q: "Keep it under 200 characters." });
  return ok(ctx, await inCrm(ctx, atRef(ctx, "crm_objects", ref, "Object"), async (crm) => {
    const o = crm.objectBy(ref), q = new Sql(), attrs = crm.ofObject(o.id);
    const { page, next } = await pageOf(crm, {
      from: "public.crm_records r", where: `r.object_id = ${q.p(o.id)}::uuid and r.workspace_id = ${q.p(crm.ws)}::uuid`, q, id: "r.id", select: RECORD, attrs, words,
      fields: fieldMap(RECORD_FIELDS, attrs.map((a) => [a.slug, a, 'r."values"'])),
    }, pq.value, `crm:${o.id}`);
    const rows = page.map((r) => ({ record: recordOf(r), entry: null })), names = await crm.names(rows, LINKS_MANY);
    return list(rows.map((r) => crm.recordOut(r.record, names(r), LINKS_MANY)), next);
  }));
}
export function fieldMap(built: readonly Field[], attrs: [string, Attribute, string][]): Map<string, Field> {
  const m = new Map(built.map((f) => [f.name, f]));
  for (const [name, a, from] of attrs) { const f = a.archived ? null : attrField(a, name, from); if (f && !m.has(name)) m.set(name, f); }
  return m;
}

export async function getRecord(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record");
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, (crm) => crm.oneRecord(id)));
}

const save = async (crm: Crm, o: Obj, row: Record<string, unknown>): Promise<string> => {
  const [r] = await crm.tx.query(`select public.crm_save_records($1::uuid, $2::uuid, $3::text::jsonb, 'api') -> 'saved' -> 0 ->> 'id' as id`, [crm.ws, o.id, JSON.stringify([row])]);
  return String(r.id);
};
const mayWrite = (o: Obj) => { if (!o.write) throw forbidden(`You can see ${o.plural} but not change them.`); };

export async function createRecord(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["values", "logoUrl"]), ref = ctx.params.object ?? "";
  const out = await inCrm(ctx, atRef(ctx, "crm_objects", ref, "Object"), async (crm) => {
    const o = crm.objectBy(ref);
    mayWrite(o);
    const { values, fields } = await valuesIn(crm.ofObject(o.id), b.values, crm.look, { current: {} }, o.singular.toLowerCase()), logo = logoOf(b, fields);
    stop(fields);
    if (!Object.values(values).some((v) => v !== null)) throw invalid({ values: `Give the ${o.singular.toLowerCase()} at least one value.` });
    return crm.oneRecord(await save(crm, o, { values, ...logo }));
  });
  return saved(ctx, out, 201, "records");
}

export async function updateRecord(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record"), b = bodyOf(ctx, ["values", "logoUrl"]);
  if (b.values === undefined && b.logoUrl === undefined) throw invalid({ values: "Send the values to change." });
  const out = await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    await current(ctx, crm, "record", () => crm.oneRecord(id), changesList(b.values));
    const r = await crm.record(id), o = r && crm.object(r.objectId);
    if (!r || !o) throw notFound("Record");
    mayWrite(o);
    const { values, fields } = await valuesIn(crm.ofObject(o.id), b.values, crm.look, { current: r.values as Record<string, unknown> }, o.singular.toLowerCase()), logo = logoOf(b, fields);
    stop(fields);
    if (Object.keys(values).length || "logoUrl" in logo) await save(crm, o, { id, values, ...logo });
    return crm.oneRecord(id);
  });
  return saved(ctx, out, 200, "records");
}

/** Create or update: matched on a unique attribute (an email address, a domain, your own reference). */
export async function upsertRecord(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["match", "values", "logoUrl"]), ref = ctx.params.object ?? "";
  const { record, outcome } = await inCrm(ctx, atRef(ctx, "crm_objects", ref, "Object"), async (crm) => {
    const o = crm.objectBy(ref), attrs = crm.ofObject(o.id), keys = attrs.filter((a) => a.unique && !a.archived);
    mayWrite(o);
    const say = keys.length ? `Use one of: ${keys.map((a) => a.slug).join(", ")}.` : `${o.plural} have no unique attribute to match on, so create and change them by id.`;
    if (typeof b.match !== "string" || !b.match) throw invalid({ match: `Say which unique attribute to match on. ${say}` });
    const by = keys.find((a) => a.slug === b.match || a.id === b.match);
    if (!by) throw invalid({ match: `"${b.match.slice(0, 60)}" isn't an attribute with unique values. ${say}` });
    const { values, fields } = await valuesIn(attrs, b.values, crm.look, { current: null }, o.singular.toLowerCase()), logo = logoOf(b, fields);
    if (!fields[`values.${by.slug}`] && (values[by.id] === undefined || values[by.id] === null)) fields[`values.${by.slug}`] = `Give ${by.title}: it's what this is matched on.`;
    stop(fields);
    const row = { values, ...logo };
    const [r] = await crm.tx.query(`select x -> 0 as r from public.crm_upsert_records($1::uuid, $2::uuid, $3::text, 'both', $4::text::jsonb, 'api') x`, [crm.ws, o.id, by.id, JSON.stringify([row])]);
    const got = j<{ id: string | null; outcome: string; error?: string }>(r?.r, { id: null, outcome: "failed" });
    if (got.outcome === "failed" || !got.id) {
      // it says why in a sentence; saving it the plain way says which attribute too (and this is all undone)
      await save(crm, o, got.id ? { id: got.id, ...row } : row);
      throw invalid({ values: (got.error ?? "Kanbo couldn't save this.").replace(/’/g, "'") });
    }
    return { record: await crm.oneRecord(got.id), outcome: got.outcome as "created" | "updated" };
  });
  return saved(ctx, record, outcome === "created" ? 201 : 200, "records", { outcome });
}

export async function deleteRecord(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record");
  await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    await current(ctx, crm, "record", () => crm.oneRecord(id), false);
    await crm.tx.query(`select public.crm_delete_records($1::uuid, array[$2::uuid])`, [crm.ws, id]);
  });
  return ok(ctx, null, 204);
}

/* ============================================================ search */

export async function searchRecords(ctx: RouteContext): Promise<Response> {
  const pq = parsePageQuery(ctx.url.searchParams, ["workspace", "q", "objects"]);
  if (!pq.ok) throw badQuery(pq.fields);
  if (pq.value.cursor) throw badQuery({ cursor: "A search has one page: the best matches first. Narrow the words, or list an object with q to page through." });
  const words = cleanText(pq.value.extra.q ?? "").trim();
  if (!words) throw badQuery({ q: "Say what to look for." });
  if (words.length > 200) throw badQuery({ q: "Keep it under 200 characters." });
  return ok(ctx, await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => {
    const q = new Sql(), objs = (pq.value.extra.objects ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => crm.objectBy(x).id);
    // the rows come best match first; numbering them keeps that order
    const rs = await crm.tx.query(`select ${RECORD} from (select x.*, row_number() over () as n from public.crm_search(${q.p(crm.ws)}::uuid, ${q.p(words)}::text, ${objs.length ? `array${uuids(q, objs)}` : "null::uuid[]"}, ${q.p(pq.value.limit)}::int) x) r order by r.n`, q.params);
    const rows = rs.map((r) => ({ record: recordOf(r), entry: null })), names = await crm.names(rows, LINKS_MANY);
    return list(rows.map((r) => crm.recordOut(r.record, names(r), LINKS_MANY)), null);
  }));
}

/* ============================================================ lists */

export async function listLists(ctx: RouteContext): Promise<Response> {
  const full = withAttributes(ctx);
  return ok(ctx, list(await inCrm(ctx, { workspace: workspaceOf(ctx) }, async (crm) => (await crm.lists()).filter((l) => crm.object(l.objectId)).map((l) => ({ ...crm.listOut(l), ...(full ? { attributes: crm.attributesOut(crm.ofList(l.id)) } : {}) }))), null));
}
export async function getList(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const ref = ctx.params.list ?? "";
  return ok(ctx, await inCrm(ctx, atRef(ctx, "crm_lists", ref, "List"), async (crm) => {
    const l = await crm.needList(ref);
    return { ...crm.listOut(l), attributes: crm.attributesOut(crm.ofList(l.id)) };
  }));
}

export async function listEntries(ctx: RouteContext): Promise<Response> {
  const pq = parsePageQuery(ctx.url.searchParams, [...PAGE_PARAMS, "q"]);
  if (!pq.ok) throw badQuery(pq.fields);
  const ref = ctx.params.list ?? "", words = pq.value.extra.q ? cleanText(pq.value.extra.q) : undefined;
  if (words && words.length > 200) throw badQuery({ q: "Keep it under 200 characters." });
  return ok(ctx, await inCrm(ctx, atRef(ctx, "crm_lists", ref, "List"), async (crm) => {
    const l = await crm.needList(ref), q = new Sql(), own = crm.ofList(l.id), theirs = crm.ofObject(l.objectId);
    const { page, next } = await pageOf(crm, {
      from: "public.crm_entries e join public.crm_records r on r.id = e.record_id", where: `e.list_id = ${q.p(l.id)}::uuid and e.workspace_id = ${q.p(crm.ws)}::uuid`, q, id: "e.id", select: `${ENTRY}, ${RECORD}`,
      attrs: [...own, ...theirs], words, fields: fieldMap(ENTRY_FIELDS, [...own.map((a): [string, Attribute, string] => [a.slug, a, 'e."values"']), ...theirs.map((a): [string, Attribute, string] => [`record.${a.slug}`, a, 'r."values"'])]),
    }, pq.value, `crml:${l.id}`);
    const rows = page.map((r) => ({ record: recordOf(r), entry: entryOf(r) })), names = await crm.names(rows, LINKS_MANY);
    return list(rows.map((r) => crm.entryOut(r, l, names(r), LINKS_MANY)), next);
  }));
}

/** A record's places in the lists the person can see. */
export async function listRecordEntries(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record");
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const rs = await crm.tx.query(`select ${ENTRY}, ${RECORD} from public.crm_entries e join public.crm_records r on r.id = e.record_id where e.workspace_id = $1::uuid and e.record_id = $2::uuid order by e.created_at desc, e.id desc limit 200`, [crm.ws, id]);
    const rows = rs.map((r) => ({ record: recordOf(r), entry: entryOf(r) })), ls = new Map((rows.length ? await crm.lists() : []).map((l) => [l.id, l])), names = await crm.names(rows, LINKS_MANY);
    return list(rows.filter((r) => ls.has(r.entry.listId)).map((r) => crm.entryOut(r, ls.get(r.entry.listId)!, names(r), LINKS_MANY)), null);
  }));
}

export const listWrite = (l: ListRow) => { if (!l.write) throw forbidden(`You can see ${l.name} but not change it.`); };
const saveEntry = async (crm: Crm, l: ListRow, row: Record<string, unknown>): Promise<string> =>
  String((await crm.tx.query(`select public.crm_save_entries($1::uuid, $2::text::jsonb, 'api') -> 0 ->> 'id' as id`, [l.id, JSON.stringify([row])]))[0].id);

/** Adds a record to a list. With `once`, a record that's there already is updated in place instead of added again. */
export async function addEntry(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["workspace"]);
  const b = bodyOf(ctx, ["recordId", "values", "once"]), ref = ctx.params.list ?? "";
  if (b.once !== undefined && typeof b.once !== "boolean") throw invalid({ once: "Use true or false." });
  if (!isUuid(b.recordId)) throw invalid({ recordId: "Give the record's id." });
  const recordId = b.recordId.toLowerCase();
  const { entry, outcome } = await inCrm(ctx, atRef(ctx, "crm_lists", ref, "List"), async (crm) => {
    const l = await crm.needList(ref);
    listWrite(l);
    const r = await crm.record(recordId);
    if (!r || r.objectId !== l.objectId) throw invalid({ recordId: `There's no record with that id in ${crm.object(l.objectId)?.plural ?? "this list's kind of record"}, which is what this list holds.` });
    let had: Row | undefined;
    if (b.once) {
      await crm.lock();
      [had] = await crm.tx.query(`select e.id::text as id, e."values" from public.crm_entries e where e.list_id = $1::uuid and e.record_id = $2::uuid order by e.created_at desc, e.id desc limit 1`, [l.id, recordId]);
    }
    const { values, fields } = await valuesIn(crm.ofList(l.id), b.values, crm.look, { current: j(had?.values, {}) }, "list");
    stop(fields);
    if (had) {
      if (Object.keys(values).length) await saveEntry(crm, l, { id: had.id, values });
      return { entry: await crm.oneEntry(String(had.id)), outcome: "updated" };
    }
    return { entry: await crm.oneEntry(await saveEntry(crm, l, { recordId, values })), outcome: "created" };
  });
  return saved(ctx, entry, outcome === "created" ? 201 : 200, "entries", { outcome });
}

export async function getEntry(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "List entry");
  return ok(ctx, await inCrm(ctx, { table: "crm_entries", id, what: "List entry" }, (crm) => crm.oneEntry(id)));
}
async function entryToChange(ctx: RouteContext, crm: Crm, id: string, always: boolean) {
  await current(ctx, crm, "list entry", () => crm.oneEntry(id), always);
  const [e] = await crm.tx.query(`select e.list_id::text as list_id, e."values" from public.crm_entries e where e.id = $1::uuid and e.workspace_id = $2::uuid`, [id, crm.ws]);
  const l = e ? await crm.listBy(String(e.list_id)) : null;
  if (!e || !l) throw notFound("List entry");
  listWrite(l);
  return { l, values: j<Record<string, unknown>>(e.values, {}) };
}
export async function updateEntry(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "List entry"), b = bodyOf(ctx, ["values"]);
  if (b.values === undefined) throw invalid({ values: "Send the values to change." });
  const out = await inCrm(ctx, { table: "crm_entries", id, what: "List entry" }, async (crm) => {
    const { l, values: now } = await entryToChange(ctx, crm, id, changesList(b.values));
    const { values, fields } = await valuesIn(crm.ofList(l.id), b.values, crm.look, { current: now }, "list");
    stop(fields);
    if (Object.keys(values).length) await saveEntry(crm, l, { id, values });
    return crm.oneEntry(id);
  });
  return saved(ctx, out, 200, "entries");
}
export async function removeEntry(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "List entry");
  await inCrm(ctx, { table: "crm_entries", id, what: "List entry" }, async (crm) => {
    const { l } = await entryToChange(ctx, crm, id, false);
    await crm.tx.query(`select public.crm_delete_entries($1::uuid, array[$2::uuid])`, [l.id, id]);
  });
  return ok(ctx, null, 204);
}

/* ============================================================ notes */

const NOTE_LINES = 2000;
/** Its words with the records in them called by name, as far as the key's owner may know them; "a record" is all that's kept. */
export const NOTE = `n.id::text as id, n.workspace_id::text as workspace_id, n.record_id::text as record_id, n.title, public.crm_note_said(n.workspace_id, n.body, n.text) as text, n.pinned, n.created_by::text as created_by, n.created_at, n.updated_at`;
export const noteOut = (r: Row) => ({
  object: "crm_note" as const, id: String(r.id), workspaceId: String(r.workspace_id), recordId: s(r.record_id), title: String(r.title ?? ""), text: String(r.text ?? ""), pinned: r.pinned === true,
  createdBy: s(r.created_by), createdAt: isoTime(r.created_at)!, updatedAt: isoTime(r.updated_at)!,
});
export async function listNotes(ctx: RouteContext): Promise<Response> {
  const id = idOf(ctx, "Record"), pq = parsePageQuery(ctx.url.searchParams);
  if (!pq.ok) throw badQuery(pq.fields);
  const fp = await queryFingerprint({ r: "crm-notes", id }), cur = pq.value.cursor ? decodeCursor(pq.value.cursor) : null;
  if (pq.value.cursor && (!cur || cur.m !== "n" || cur.f !== fp)) throw badQuery({ cursor: "This cursor is for a different list. Leave it out to start again." });
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const q = new Sql(), rec = `${q.p(id)}::uuid`;
    const rs = await crm.tx.query(`select ${NOTE}, ${cursorKeySql("n.created_at")} as _ck from public.crm_notes n where n.workspace_id = ${q.p(crm.ws)}::uuid and (n.record_id = ${rec} or n.linked_ids @> array[${rec}])
      ${cur ? `and (n.created_at, n.id) < ((${q.p(cur.k)}::text || 'Z')::timestamptz, ${q.p(cur.i)}::uuid)` : ""} order by n.created_at desc, n.id desc limit ${q.p(pq.value.limit + 1)}::int`, q.params);
    const page = rs.slice(0, pq.value.limit), last = page[page.length - 1];
    return list(page.map(noteOut), rs.length > pq.value.limit ? encodeCursor({ m: "n", k: String(last._ck), i: String(last.id), f: fp }) : null);
  }));
}
export async function addNote(ctx: RouteContext): Promise<Response> {
  noQuery(ctx);
  const id = idOf(ctx, "Record"), b = bodyOf(ctx, ["title", "text"]), fields: FieldErrors = {};
  if (b.title !== undefined && b.title !== null && typeof b.title !== "string") fields.title = "Use text.";
  if (b.text !== undefined && b.text !== null && typeof b.text !== "string") fields.text = "Use text.";
  const title = oneLine(plain(typeof b.title === "string" ? b.title : "")).trim(), text = plain(typeof b.text === "string" ? b.text : "");
  if (title.length > 500) fields.title = "Keep the title under 500 characters.";
  if (text.length > 50_000) fields.text = "Keep a note under 50,000 characters.";
  if (!title && !text && !Object.keys(fields).length) fields.text = "Write something: a title, some text or both.";
  stop(fields);
  const out = await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const r = await crm.record(id), o = r && crm.object(r.objectId);
    if (!o) throw notFound("Record");
    if (!o.write) throw forbidden(`You can see ${o.plural} but not add notes to them.`);
    // the note editor's own document: a paragraph for each line, and in a very long note the rest in the last one
    const all = text.split("\n"), lines = all.length > NOTE_LINES ? [...all.slice(0, NOTE_LINES - 1), all.slice(NOTE_LINES - 1).join("\n")] : all;
    const key = Array.from(crypto.getRandomValues(new Uint8Array(3))).map((x) => x.toString(16).padStart(2, "0")).join("");
    const body = text ? lines.map((line, i) => ({ id: `b${key}${i.toString(36).padStart(4, "0")}`, type: "p", spans: line ? [{ text: line }] : [] })) : null;
    const [n] = await crm.tx.query(`insert into public.crm_notes as n (workspace_id, record_id, title, text, body, created_by) values ($1::uuid, $2::uuid, $3::text, $4::text, $5::text::jsonb, $6::uuid) returning ${NOTE}`,
      [crm.ws, id, title, text, body ? JSON.stringify(body) : null, crm.me]);
    return noteOut(n);
  });
  return ok(ctx, out, 201);
}

/* ============================================================ activity and tasks */

interface Item { at: string; key: string; out: Record<string, unknown> }
const PIECE = 400, CHANGE_LINKS = 10;
/**
 * What has happened on a record, newest first: emails and meetings (as much as their owner shares), calls, notes,
 * comments and changes. What one save changed is one line. The page ends between two moments,
 * never in the middle of one, so nothing is lost or said twice.
 */
export async function listActivity(ctx: RouteContext): Promise<Response> {
  const id = idOf(ctx, "Record"), pq = parsePageQuery(ctx.url.searchParams);
  if (!pq.ok) throw badQuery(pq.fields);
  const fp = await queryFingerprint({ r: "crm-activity", id }), cur = pq.value.cursor ? decodeCursor(pq.value.cursor) : null, limit = pq.value.limit;
  if (pq.value.cursor && (!cur || cur.m !== "a" || cur.f !== fp)) throw badQuery({ cursor: "This cursor is for a different list. Leave it out to start again." });
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const before = cur ? cur.k : null, key = (c: string) => cursorKeySql(c), n = Math.min(PIECE, limit + 1);
    const attr = new Map(crm.attrs.map((a) => [a.id, a]));
    // up to now: the next meeting is on the record itself
    const upTo = (c: string, p: number) => `${c} < coalesce(($${p}::text || 'Z')::timestamptz, now() + interval '1 second')`;
    // one save writes a line for each attribute, microseconds apart: the same transaction is the same moment (and after
    // the database is restored from a copy, when every row can share one, lines within two seconds)
    const [changes, notes, comments, contacts] = [
      await crm.tx.query(`select c.id::text as id, c.entry_id::text as entry_id, c.list_id::text as list_id, c.attribute_id::text as attribute_id, c.kind, c.old_value, c.new_value, c.actor::text as actor, c.source, ${key("c.moment")} as _k
        from (select x.*, max(x.at) over (partition by x.save) as moment
                from (select y.*, sum(case when y.tx is distinct from y.prev_tx or y.at - y.prev_at > interval '2 seconds' then 1 else 0 end) over (order by y.id) as save
                        from (select h.*, h.xmin::text as tx, lag(h.xmin::text) over (order by h.id) as prev_tx, lag(h.at) over (order by h.id) as prev_at
                                from public.crm_changes h where h.record_id = $1::uuid and h.workspace_id = $2::uuid) y) x) c
       where ${upTo("c.moment", 3)} order by c.moment desc, c.id desc limit ${PIECE}`, [id, crm.ws, before]),
      await crm.tx.query(`select ${NOTE}, ${key("n.created_at")} as _k from public.crm_notes n where n.workspace_id = $2::uuid and (n.record_id = $1::uuid or n.linked_ids @> array[$1::uuid]) and ${upTo("n.created_at", 3)} order by n.created_at desc limit $4::int`, [id, crm.ws, before, n]),
      await crm.tx.query(`select m.id::text as id, m.body, m.created_by::text as created_by, ${key("m.created_at")} as _k from public.crm_comments m where m.workspace_id = $2::uuid and m.record_id = $1::uuid and ${upTo("m.created_at", 3)} order by m.created_at desc limit $4::int`, [id, crm.ws, before, n]),
      await crm.tx.query(`select x.v, ${key("(x.v ->> 'at')::timestamptz")} as _k from jsonb_array_elements(public.crm_interactions($2::uuid, array[$1::uuid], null, coalesce(($3::text || 'Z')::timestamptz, now() + interval '1 second'), $4::int)) x(v)`, [id, crm.ws, before, n]),
    ];
    // how far back every source is known: a source cut short may have more at its last moment
    const sources: [Row[], number][] = [[changes, PIECE], [notes, n], [comments, n], [contacts, n]];
    let floor = "";
    for (const [rs, max] of sources) if (rs.length >= max) { const last = String(rs[rs.length - 1]._k); if (last > floor) floor = last; }
    const more = floor !== "", inside = (k: string) => k > floor;
    let keep: (k: string) => boolean = inside;
    if (more && !sources.some(([rs]) => rs.some((r) => inside(String(r._k))))) keep = (k) => k >= floor;       // one moment fills a whole piece

    // a long list of links says only what was taken away and what was added, as the history itself does past 100
    for (const c of changes) {
      if (attr.get(String(c.attribute_id))?.type !== "record") continue;
      const was = j<unknown>(c.old_value, null), now = j<unknown>(c.new_value, null), a = Array.isArray(was) ? was : [], b = Array.isArray(now) ? now : [];
      if (Math.max(a.length, b.length) <= CHANGE_LINKS) continue;
      const [had, has] = [new Set(a), new Set(b)];
      c.old_value = a.filter((x) => !has.has(x)); c.new_value = b.filter((x) => !had.has(x));
    }
    const people = new Set<string>(), links = new Set<string>(), listNames = new Map((changes.some((c) => c.list_id) ? await crm.lists() : []).map((l) => [l.id, l.name]));
    for (const c of changes) {
      if (c.actor) people.add(String(c.actor));
      const a = attr.get(String(c.attribute_id));
      if (a) for (const v of [c.old_value, c.new_value]) pointedAt([{ ...a, archived: false }], { [a.id]: v }, null, CHANGE_LINKS, people, links);
    }
    for (const r of [...notes, ...comments]) if (r.created_by) people.add(String(r.created_by));
    for (const r of contacts) { const u = j<Row>(r.v, {}).user_id; if (u) people.add(String(u)); }
    const names = (await crm.names([], CHANGE_LINKS, { people, records: links }))(null), by = (u: unknown) => personOut(s(u), names);

    const items: Item[] = [], groups = new Map<string, Record<string, unknown>>();
    const line = (type: string, id: string, at: string, o: Record<string, unknown>) => ({ object: "crm_activity", id, type, at: isoTime(`${at}Z`), by: null, source: null, title: null, text: null, changes: [], list: null, entryId: null, direction: null, outcome: null, participants: [], ...o });
    const TYPES: Record<string, string> = { created: "created", restored: "restored", deleted: "deleted", merged: "merged", value: "changed", entry_added: "added_to_list", entry_removed: "removed_from_list" };
    for (const c of changes) {
      const k = String(c._k), a = attr.get(String(c.attribute_id));
      if (!keep(k) || (c.kind === "value" && !a)) continue;
      const change = a ? { attribute: a.slug, title: a.title, from: valueOut({ ...a, archived: false }, c.old_value, null, names, CHANGE_LINKS), to: valueOut({ ...a, archived: false }, c.new_value, null, names, CHANGE_LINKS) } : null;
      const g = `${k}|${c.kind}|${c.actor}|${c.source}|${c.entry_id}`, had = change ? groups.get(g) : undefined;
      if (had) { (had.changes as unknown[]).push(change); continue; }
      const out: Record<string, unknown> = line(TYPES[String(c.kind)] ?? "changed", `change_${c.id}`, k, { by: by(c.actor), source: s(c.source), changes: change ? [change] : [], list: c.list_id ? { id: String(c.list_id), name: listNames.get(String(c.list_id)) ?? null } : null, entryId: s(c.entry_id) });
      if (change) groups.set(g, out);
      items.push({ at: k, key: `c${String(c.id).padStart(20, "0")}`, out });
    }
    for (const r of notes) if (keep(String(r._k))) items.push({ at: String(r._k), key: `n${r.id}`, out: line("note", String(r.id), String(r._k), { by: by(r.created_by), title: r.title || null, text: r.text || null }) });
    for (const r of comments) if (keep(String(r._k))) items.push({ at: String(r._k), key: `m${r.id}`, out: line("comment", String(r.id), String(r._k), { by: by(r.created_by), text: r.body }) });
    for (const r of contacts) {
      if (!keep(String(r._k))) continue;
      const v = j<Row>(r.v, {});
      items.push({ at: String(r._k), key: `i${v.id}`, out: line(v.kind === "other" ? "activity" : String(v.kind), String(v.id), String(r._k), { by: by(v.user_id), title: v.title ?? null, text: v.body ?? null, direction: v.direction ?? null, outcome: v.outcome ?? null, participants: j<Row[]>(v.participants, []).slice(0, 20).map((p) => ({ name: s(p.name) || null, email: s(p.email) })) }) });
    }
    items.sort((x, y) => (x.at === y.at ? (x.key < y.key ? 1 : -1) : x.at < y.at ? 1 : -1));
    let end = Math.min(limit, items.length);
    while (end > 0 && end < items.length && items[end].at === items[end - 1].at) end++;
    const last = items[end - 1]?.at ?? floor, next = end < items.length || more;
    return list(items.slice(0, end).map((x) => x.out), next && last ? encodeCursor({ m: "a", k: last, i: id, f: fp }) : null);
  }));
}

export async function listRecordTasks(ctx: RouteContext): Promise<Response> {
  noQuery(ctx, ["done"]);
  const id = idOf(ctx, "Record"), done = parseBool(ctx.url.searchParams.get("done"));
  if (done === null) throw badQuery({ done: "Use true to include finished tasks, or false." });
  return ok(ctx, await inCrm(ctx, { table: "crm_records", id, what: "Record" }, async (crm) => {
    const [r] = await crm.tx.query(`select public.crm_tasks($1::uuid, $2::uuid, false, $3::boolean) as t`, [crm.ws, id, done]), ts = j<Row[]>(r?.t, []).slice(0, 200);
    const m = ts.some((t) => t.assignee_id) ? await crm.members() : new Map<string, PersonRef>(), names: Names = { person: (i) => m.get(i), record: () => undefined };
    return list(ts.map((t) => ({ object: "crm_task", id: String(t.id), title: String(t.title ?? ""), done: t.done === true, dueDate: isoDate(t.due_date), assignee: personOut(s(t.assignee_id), names), projectId: s(t.project_id), url: taskUrl(String(t.id), { appUrl: ctx.appUrl }) })), null);
  }));
}
