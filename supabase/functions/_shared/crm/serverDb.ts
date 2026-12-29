// ============================================================
// KANBO CRM server — the database, as the `crm` function sees it.
//
// Two connections: `admin` (service role) for Kanbo's own work, and `mine`,
// the signed-in person's own, whose reads the database checks (RLS). Records,
// entries and tasks are written only through the crm_* functions: as the
// person when it's their request, else through the crm_svc_* twins with who
// it's for. Pure of Deno and of supabase-js: anything with from() and rpc().
// ============================================================
import { historyIndex, type StageHistory, type Visit } from "./report.ts";
import { localDay, validDay } from "./time.ts";
import type { TokenCtx } from "./tokens.ts";
import type {
  Access, Attribute, Change, CrmEntry, CrmErrorCode, CrmList, CrmNote, CrmObject, CrmRecord, CrmSettings, CrmTask, Id, Interaction, Level, Member, Row, Source, Values, NoticeAction,
} from "./types.ts";
import { readWhen } from "./values.ts";

/** The slice of a supabase-js client used here. */
// deno-lint-ignore no-explicit-any
export interface Sb { from(table: string): any; rpc(fn: string, args?: Record<string, unknown>): any; storage?: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: { message?: string } | null }> } } }

export type ErrorCode = CrmErrorCode | "NOT_READY" | "UNKNOWN" | "RECONNECT" | "LIMIT" | "NO_AI" | "UNAUTHORIZED" | "UNAVAILABLE";
/** What a person is told: a code for the app and a plain sentence. */
export class CrmFail extends Error {
  /** the database's own code for what went wrong ("no answer" when it didn't give one): for the log, and for whether it's worth asking again */
  why?: string;
  constructor(readonly code: ErrorCode, message: string, readonly detail?: Record<string, unknown>) { super(message); this.name = "CrmFail"; }
}
/** What went wrong, for the log: codes only, never anyone's words. */
export const nameOf = (e: unknown): string | undefined => (e instanceof CrmFail ? (e.why ? `${e.code}, ${e.why}` : e.code) : e instanceof Error ? e.name : undefined);
/** The database had it and wouldn't take what's in it: asking again won't help. (Not when it couldn't be reached or was busy, or two were saving the same
 *  thing at once, 23505, or something had just been deleted, 23503: those may come right) */
export const refused = (e: unknown): boolean => e instanceof CrmFail && e.code === "UNKNOWN" && /^(22...|23502|23514|54...|PGRST102)$/.test(e.why ?? "");
export const forbidden = (m = "You don't have access to that.") => new CrmFail("CRM_FORBIDDEN", m);
export const notFound = (m = "That isn't there any more.") => new CrmFail("CRM_NOT_FOUND", m);
export const invalid = (m: string) => new CrmFail("CRM_INVALID", m);

type DbError = { code?: string; message?: string; details?: string | null } | null | undefined;
const WORDS: Partial<Record<CrmErrorCode, string>> = {
  CRM_FORBIDDEN: "You don't have access to that.", CRM_NOT_FOUND: "That isn't there any more.", CRM_UNIQUE: "Another record already has that value.",
  CRM_REQUIRED: "A required value is missing.", CRM_RULE: "A rule stopped that change.", CRM_INVALID: "One of those values isn't right.",
  CRM_LIMIT: "That's over the limit.", CRM_READONLY: "That can't be changed.",
};
/** A database error → CrmFail. The database's own sentence is kept when it wrote one for people. */
export function dbFail(e: DbError): CrmFail {
  const msg = String(e?.message ?? "");
  const m = /^(CRM_[A-Z_]+)\s*:?\s*([\s\S]*)$/.exec(msg);
  if (m && m[1] in WORDS) {
    let detail: Record<string, unknown> | undefined;
    try { detail = e?.details ? JSON.parse(e.details) as Record<string, unknown> : undefined; } catch { /* no detail */ }
    const code = m[1] as CrmErrorCode;
    const said = m[2].trim();
    return new CrmFail(code, said.includes(" ") ? said : WORDS[code]!, detail);
  }
  if (missingSchema(e)) return new CrmFail("NOT_READY", "The CRM isn't set up yet. Run Kanbo's database update 0062 first.");
  if (e?.code === "42501") return forbidden();
  const fail = new CrmFail("UNKNOWN", "Something went wrong. Try again.");
  fail.why = /^\w{1,30}$/.test(e?.code ?? "") ? e!.code! : "no answer";
  return fail;
}
export const missingSchema = (e: DbError) => !!e && (e.code === "42P01" || e.code === "42883" || e.code === "PGRST202" || e.code === "PGRST205" || /does not exist|schema cache|could not find the function/i.test(e.message ?? ""));

// ---------- rows ⇄ types ----------
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const RENAMED: Record<string, Record<string, string>> = {
  crm_changes: { old_value: "old", new_value: "new" },
  crm_rules: { when_filter: "when" },
  crm_outbox: { to_addrs: "to", cc_addrs: "cc", bcc_addrs: "bcc" },
};
/** A table's row (snake_case, or already a type's shape) → the type. Only the top level: jsonb is already in the app's shape. */
// deno-lint-ignore no-explicit-any
export function fromRow<T = any>(table: string, row: Record<string, unknown>): T {
  const names = RENAMED[table] ?? {};
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [names[k] ?? camel(k), v])) as T;
}
export function toRow(table: string, value: Record<string, unknown>): Record<string, unknown> {
  const back = Object.fromEntries(Object.entries(RENAMED[table] ?? {}).map(([k, v]) => [v, k]));
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [back[k] ?? snake(k), v]));
}

type Reply<T> = { data: T | null; error: DbError };
/** Run a query; throw its error as CrmFail. */
export async function run<T>(q: PromiseLike<Reply<T>>): Promise<T | null> {
  const { data, error } = await q;
  if (error) throw dbFail(error);
  return data;
}
/** Several rows, as types. */
export const many = async <T>(table: string, q: PromiseLike<Reply<Record<string, unknown>[]>>): Promise<T[]> => (await run(q) ?? []).map((r) => fromRow<T>(table, r));
export const fromRows = <T>(table: string, rows: readonly Record<string, unknown>[]): T[] => rows.map((r) => fromRow<T>(table, r));
export const one = async <T>(table: string, q: PromiseLike<Reply<Record<string, unknown>>>): Promise<T | null> => { const r = await run(q); return r ? fromRow<T>(table, r) : null; };

const PAGE = 1000;
/** Every row of a query, page by page (`build` makes the query afresh, in a fixed order). */
export async function allRows<T>(table: string, build: () => { range(a: number, b: number): PromiseLike<Reply<Record<string, unknown>[]>> }, max = 60_000): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; at < max; at += PAGE) {
    const rows = await run(build().range(at, at + PAGE - 1)) ?? [];
    for (const r of rows) out.push(fromRow<T>(table, r));
    if (rows.length < PAGE) break;
  }
  return out;
}
/** A list of ids in pieces small enough for a request's address. */
export function chunks<T>(xs: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}
/** How many characters of a request's address a list may take. The answer to one of 15,000 never arrives (it repeats the address, and that's too much
 *  for the way back); one of 7,000 does. */
const ADDRESS = 6_000;
/** The same for words, which can be long (email addresses, the ids Google and Outlook give): at most `size`, and as few as it takes to keep the address short. */
export function wordChunks(xs: readonly string[], size = 100): string[][] {
  const out: string[][] = [];
  let part: string[] = [], n = 0;
  for (const x of xs) {
    const long = new URLSearchParams({ x }).toString().length + 9;         // as it's written there, with its comma, and quotes in case
    if (part.length && (part.length >= size || n + long > ADDRESS)) { out.push(part); part = []; n = 0; }
    part.push(x); n += long;
  }
  if (part.length) out.push(part);
  return out;
}
/** Work through ids in pieces, a few pieces at a time. */
export async function inParts<T>(xs: readonly T[], size: number, fn: (part: T[]) => Promise<void>, at = 6): Promise<void> {
  const queue = chunks(xs, size);
  await Promise.all(Array.from({ length: Math.min(at, queue.length) }, async () => { for (let p = queue.shift(); p; p = queue.shift()) await fn(p); }));
}
export const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
export const isId = (v: unknown): v is Id => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** The same id every time for the same words: a second attempt finds the first one's row instead of making another. */
export async function stableId(...parts: string[]): Promise<Id> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\u0000")))).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// ---------- the workspace ----------
export interface Model {
  workspaceId: Id; settings: CrmSettings;
  objects: CrmObject[]; attributes: Attribute[]; lists: CrmList[]; members: Member[];
}
const DEFAULT_SETTINGS = (workspaceId: Id): CrmSettings => ({ workspaceId, recordCreation: "selective", createCompanies: true, protectedList: [], blockList: [], unsubscribeText: "", postalAddress: "", currency: "GBP" });

export async function loadMembers(admin: Sb, ws: Id): Promise<Member[]> {
  const rows = await run<Record<string, unknown>[]>(admin.from("workspace_members").select("user_id,email,name,role").eq("workspace_id", ws).eq("status", "active")) ?? [];
  const ids = rows.map((r) => r.user_id).filter(isId);
  const profiles = new Map<string, Record<string, unknown>>();
  for (const part of chunks(ids, 100)) for (const p of await run<Record<string, unknown>[]>(admin.from("profiles").select("id,first_name,last_name,email,avatar_url,approved,suspended").in("id", part)) ?? []) profiles.set(String(p.id), p);
  return rows.flatMap((r) => {
    if (!isId(r.user_id)) return [];
    const p = profiles.get(r.user_id);
    if (p && (p.suspended === true || p.approved === false)) return [];
    const email = String(p?.email || r.email || "").toLowerCase();
    const name = `${p?.first_name ?? ""} ${p?.last_name ?? ""}`.trim() || String(r.name ?? "").trim() || email.split("@")[0];
    return [{ id: r.user_id, name, email, avatarUrl: (p?.avatar_url as string | null) ?? null, role: r.role as Member["role"] }];
  });
}

export async function loadModel(admin: Sb, ws: Id): Promise<Model> {
  const [settings, objects, attributes, lists, members] = await Promise.all([
    one<CrmSettings>("crm_settings", admin.from("crm_settings").select("*").eq("workspace_id", ws).maybeSingle()),
    many<CrmObject>("crm_objects", admin.from("crm_objects").select("*").eq("workspace_id", ws).order("position")),
    allRows<Attribute>("crm_attributes", () => admin.from("crm_attributes").select("*").eq("workspace_id", ws).order("id")),
    many<CrmList>("crm_lists", admin.from("crm_lists").select("*").eq("workspace_id", ws).order("position")),
    loadMembers(admin, ws),
  ]);
  return { workspaceId: ws, settings: { ...DEFAULT_SETTINGS(ws), ...(settings ?? {}) }, objects, attributes: attributes.sort((a, b) => a.position - b.position), lists, members };
}

/** crm_level(), for work done in someone's name: 0 none · 1 read · 2 write · 3 full. */
export function levelOf(model: Pick<Model, "members">, userId: Id | null, access: Access | null | undefined): Level {
  const m = model.members.find((x) => x.id === userId);
  if (!m || m.role === "guest") return 0;
  if (m.role === "owner" || m.role === "admin") return 3;
  return Math.max(0, Math.min(3, Math.max(Number(access?.workspace ?? 0), Number(access?.members?.[m.id] ?? 0)))) as Level;
}
export const isAdminOf = (model: Pick<Model, "members">, userId: Id | null) => ["owner", "admin"].includes(model.members.find((x) => x.id === userId)?.role ?? "");

/** Whose tasks may be spoken of: those in the CRM's own project, in none, and in any other the whole team can open. A private one's
 *  (0058) are left out. Asks only about the other projects, so usually nothing. */
export async function sharedTasks<T extends { project_id?: unknown }>(db: Sb, model: Pick<Model, "settings">, rows: readonly T[]): Promise<T[]> {
  const own = (model.settings as { tasksProjectId?: string | null }).tasksProjectId, of = (t: T) => (t.project_id ? String(t.project_id) : null);
  const open = new Set<string>();
  await inParts(unique(rows.map(of).filter((p): p is string => p !== own && isId(p))), 100, async (part) => {
    for (const p of await run<{ id: string; visibility?: string | null }[]>(db.from("projects").select("*").in("id", part)) ?? []) if ((p.visibility ?? "workspace") === "workspace") open.add(p.id);
  });
  return rows.filter((t) => { const p = of(t); return !p || p === own || open.has(p); });
}

/** The attribute that holds this kind of value on an object: the seeded one if it's there, else the first. */
export function attrOf(model: Pick<Model, "attributes">, objectId: Id, type: Attribute["type"], slug?: string): Attribute | undefined {
  const all = model.attributes.filter((a) => a.objectId === objectId && !a.archived && a.type === type);
  return (slug ? all.find((a) => a.slug === slug) : undefined) ?? all[0];
}
export const objectBySlug = (model: Pick<Model, "objects">, slug: string) => model.objects.find((o) => o.slug === slug);

// ---------- reading values ----------
/** A day someone typed ("2026-04-03", "3/4", "Friday", "tomorrow at 3"), read as the rest of the CRM reads one, or null. */
export const readDay = (typed: string, now: Date, tz: string): string | null => {
  const s = typed.trim(), got = validDay(s) ? { date: s } : readWhen(s, now, tz);
  return got ? got.date ?? localDay(got.at!, tz) : null;
};
const wanted = () => ({ records: new Set<Id>(), entries: new Set<Id>(), lists: new Set<Id>(), changes: new Set<Id>(), about: new Set<Id>(), tasks: new Set<Id>() });
/** the most changes looked back over at once: the latest ones, as on the reports page */
export const CHANGES_MAX = 50_000;
export interface Looked { items: Change[]; capped: boolean }
type NextTask = { id: Id; title: string; dueDate: string | null };
/** An evaluation context that fetches what it's asked for. `read(fn)` runs `fn`, loads whatever it reached for that
 *  wasn't there, and runs it again until nothing is missing. Reads are limited to what `actor` may see. */
export class LiveCtx implements TokenCtx {
  attrs: Map<Id, Attribute>; objects: Map<Id, CrmObject>;
  me: Id | null; now: Date; tz: string; currency: string;
  members: Member[];
  private records = new Map<Id, CrmRecord | null>();
  private entryCache = new Map<Id, CrmEntry | null>();
  private listIds = new Map<Id, Id[]>();
  /** what has moved and when, worked out as reports and the table do it: record by record, or an attribute's all at once */
  private past = new Map<Id, StageHistory>();
  private every = new Map<Id, StageHistory>();
  private looked = new Map<string, Promise<Looked>>();
  private next = new Map<Id, NextTask | null>();
  private allNext = false;
  private want = wanted();

  constructor(readonly db: Sb, readonly model: Model, private actor: Id | null, now: Date, tz = "Europe/London", private asService = true) {
    this.attrs = new Map(model.attributes.map((a) => [a.id, a]));
    this.objects = new Map(model.objects.map((o) => [o.id, o]));
    this.me = actor; this.now = now; this.tz = tz; this.currency = model.settings.currency; this.members = model.members;
  }
  /** may the actor read this object? (Kanbo itself reads all; a person's own connection is checked by the database) */
  canRead(objectId: Id): boolean { return !this.asService || this.actor === null || levelOf(this.model, this.actor, this.objects.get(objectId)?.access) >= 1; }
  /** may the actor read this list? The records in it are asked about as well. */
  canReadList(listId: Id): boolean {
    if (!this.asService || this.actor === null) return true;
    const l = this.model.lists.find((x) => x.id === listId);
    return !!l && levelOf(this.model, this.actor, l.access) >= 1 && this.canRead(l.objectId);
  }
  memberName(id: Id) { return this.members.find((m) => m.id === id)?.name; }
  listName(id: Id) { return this.model.lists.find((l) => l.id === id)?.name; }
  record(id: Id): CrmRecord | undefined {
    const r = this.records.get(id);
    if (r === undefined && isId(id)) this.want.records.add(id);
    return r ?? undefined;
  }
  entry(id: Id): CrmEntry | undefined {
    const e = this.entryCache.get(id);
    if (e === undefined && isId(id)) this.want.entries.add(id);
    return e ?? undefined;
  }
  listIdsOf(recordId: Id): Id[] {
    const l = this.listIds.get(recordId);
    if (!l) this.want.lists.add(recordId);
    return l ?? [];
  }
  private pastOf(row: Row, attributeId: Id): StageHistory | null {
    const h = this.every.get(attributeId) ?? this.past.get(row.record.id);
    if (!h) { this.want.changes.add(row.record.id); this.want.about.add(attributeId); }
    return h ?? null;
  }
  was(row: Row, attributeId: Id, optionIds: string[], from: Date | null, to: Date | null): boolean { return this.pastOf(row, attributeId)?.was(row, attributeId, optionIds, from, to) ?? false; }
  stageSince(row: Row, attributeId: Id): string | null { return this.pastOf(row, attributeId)?.stageSince(row, attributeId) ?? null; }
  stageTime(row: Row, attributeId: Id, optionIds: string[]): number | null { return this.pastOf(row, attributeId)?.stageTime(row, attributeId, optionIds) ?? null; }
  /** every stay in the attribute's options, oldest first, the one it's in open-ended */
  visits(row: Row, attributeId: Id): Visit[] { return this.pastOf(row, attributeId)?.visits(row, attributeId) ?? []; }
  /** The changes a report looks back over: one attribute's, or every one in an object. Newest first is how they're read, so what's left out is the oldest. */
  changesOf(by: { attributeId: Id } | { objectId: Id }): Promise<Looked> {
    const [column, id] = "attributeId" in by ? ["attribute_id", by.attributeId] : ["object_id", by.objectId], key = `${column}:${id}`;
    const read = async (): Promise<Looked> => {
      const items: Change[] = [];
      for (let before: number | null = null; ;) {
        const q = this.db.from("crm_changes").select("id,record_id,entry_id,attribute_id,old_value,new_value,at").eq("workspace_id", this.model.workspaceId).eq(column, id).not("attribute_id", "is", null);
        const page: Change[] = await many<Change>("crm_changes", (before === null ? q : q.lt("id", before)).order("id", { ascending: false }).limit(PAGE));
        items.push(...page);
        if (page.length < PAGE) return { items, capped: false };
        if (items.length >= CHANGES_MAX) return { items, capped: true };
        before = page[page.length - 1].id;
      }
    };
    if (!this.looked.has(key)) this.looked.set(key, read());
    return this.looked.get(key)!;
  }
  /** the open task that's due first, from the workspace's CRM project (other projects may be private) */
  nextTaskOf(recordId: Id): NextTask | null {
    const t = this.next.get(recordId);
    if (t === undefined && !this.allNext && isId(recordId)) this.want.tasks.add(recordId);
    return t ?? null;
  }
  nextTask(recordId: Id): string | null { const t = this.nextTaskOf(recordId); return t ? t.dueDate ?? t.title : null; }
  /** asked for, and it isn't there for them */
  closed(id: Id): boolean { return this.records.get(id) === null; }
  put(...rs: CrmRecord[]) { for (const r of rs) this.records.set(r.id, r); }
  putEntries(...es: CrmEntry[]) { for (const e of es) { this.entryCache.set(e.id, e); this.listIds.delete(e.recordId); } }
  drop(...ids: Id[]) { this.allNext = false; this.every.clear(); this.looked.clear(); for (const id of ids) { this.records.delete(id); this.entryCache.delete(id); this.listIds.delete(id); this.past.delete(id); this.next.delete(id); } }

  async loadRecords(ids: Id[]): Promise<void> {
    const need = unique(ids.filter((id) => isId(id) && !this.records.has(id)));
    await inParts(need, 100, async (part) => {
      const rows = await many<CrmRecord>("crm_records", this.db.from("crm_records").select("*").eq("workspace_id", this.model.workspaceId).in("id", part));
      const got = new Map(rows.map((r) => [r.id, r]));
      for (const id of part) { const r = got.get(id); this.records.set(id, r && this.canRead(r.objectId) ? r : null); }
    });
  }
  private async loadNext(ids: Id[]): Promise<void> {
    type Open = NextTask & { at: string };
    // wherever in Kanbo they are, as on the record's page: a workflow can put them in any project
    const tasks = () => this.db.from("tasks").select("id,title,due_date,created_at,project_id").eq("workspace_id", this.model.workspaceId).is("archived_at", null).neq("status", "done");
    const open = new Map<Id, Open>(), links: { taskId: Id; recordId: Id }[] = [];
    const keep = async (rows: Record<string, unknown>[] | null) => { for (const t of await sharedTasks(this.db, this.model, rows ?? [])) open.set(String(t.id), { id: String(t.id), title: String(t.title ?? ""), dueDate: t.due_date ? String(t.due_date).slice(0, 10) : null, at: String(t.created_at) }); };
    const linked = (by: "task_id" | "record_id", part: Id[]) => allRows<{ taskId: Id; recordId: Id }>("crm_task_links", () => this.db.from("crm_task_links").select("task_id,record_id").in(by, part).order("task_id").order("record_id"));
    // looking through an object or a list: every open task once, instead of asking about each record
    const all = ids.length > 300;
    if (all) {
      for (let at = 0; ; at += PAGE) { const rows = await run<Record<string, unknown>[]>(tasks().order("id").range(at, at + PAGE - 1)) ?? []; await keep(rows); if (rows.length < PAGE) break; }
      await inParts([...open.keys()], 100, async (part) => { links.push(...await linked("task_id", part)); });
    } else await inParts(ids, 100, async (part) => {
      const got = await linked("record_id", part);
      for (const some of chunks(unique(got.map((l) => l.taskId)), 100)) await keep(await run(tasks().in("id", some)));
      links.push(...got);
    });
    const first = new Map<Id, Open>(), when = (t: Open) => `${t.dueDate ?? "9999"} ${t.at}`;
    for (const l of links) { const t = open.get(l.taskId), had = first.get(l.recordId); if (t && (!had || when(t) < when(had))) first.set(l.recordId, t); }
    for (const id of all ? first.keys() : ids) { const t = first.get(id); this.next.set(id, t ? { id: t.id, title: t.title, dueDate: t.dueDate } : null); }
    this.allNext ||= all;
  }
  private async load(): Promise<boolean> {
    const w = this.want;
    const any = w.records.size + w.entries.size + w.lists.size + w.changes.size + w.tasks.size > 0;
    this.want = wanted();
    if (!any) return false;
    if (w.entries.size) for (const part of chunks([...w.entries], 100)) {
      const rows = await many<CrmEntry>("crm_entries", this.db.from("crm_entries").select("*").eq("workspace_id", this.model.workspaceId).in("id", part));
      for (const id of part) this.entryCache.set(id, null);
      for (const e of rows) if (this.canReadList(e.listId)) this.entryCache.set(e.id, e);
    }
    if (w.records.size) await this.loadRecords([...w.records]);
    if (w.lists.size) await inParts([...w.lists], 100, async (part) => {
      const rows = await many<{ recordId: Id; listId: Id }>("crm_entries", this.db.from("crm_entries").select("record_id,list_id").eq("workspace_id", this.model.workspaceId).in("record_id", part));
      for (const id of part) this.listIds.set(id, unique(rows.filter((r) => r.recordId === id && this.canReadList(r.listId)).map((r) => r.listId)));
    });
    // looking through a whole object or list, or a report has read it already: the history of what's asked about once, instead of each record's (unless that's more than is read at once)
    for (const id of w.about) if (w.changes.size >= PAGE || this.looked.has(`attribute_id:${id}`)) { const all = await this.changesOf({ attributeId: id }); if (!all.capped) { this.every.set(id, historyIndex(all.items, this.now)); w.about.delete(id); } }
    if (w.about.size) await inParts([...w.changes], 50, async (part) => {
      const h = historyIndex(await allRows<Change>("crm_changes", () => this.db.from("crm_changes").select("*").eq("workspace_id", this.model.workspaceId).in("record_id", part).order("id", { ascending: true })), this.now);
      for (const id of part) this.past.set(id, h);
    });
    if (w.tasks.size) await this.loadNext([...w.tasks]);
    return true;
  }
  /** Run `fn` with everything it looks at loaded. It may run several times, so it must only read. */
  async read<T>(fn: (ctx: TokenCtx) => T): Promise<T> {
    for (let i = 0; ; i++) {
      this.want = wanted();
      const out = fn(this);
      if (i >= 8 || !(await this.load())) return out;
    }
  }
}

/** What everyone who can open one object's records may see, read as Kanbo: for an answer that's kept and shown to them all. Records
 *  from an object that isn't open to the whole team aren't there, in a formula neither; nor are the tasks of a private project,
 *  the CRM's own included (without its id, sharedTasks goes by who can open it, as for any other). `used` is what it gave away, so the answer can be kept from whoever can't open all of that any more. */
export class TeamCtx extends LiveCtx {
  readonly used = { objects: new Set<Id>(), records: new Set<Id>(), lists: new Set<Id>(), tasks: new Set<Id>() };
  private constructor(db: Sb, model: Model, now: Date, private about: { objectId: Id; listId?: Id | null }) { super(db, model, null, now); }
  static async of(db: Sb, model: Model, now: Date, about: { objectId: Id; listId?: Id | null }): Promise<TeamCtx> {
    return new TeamCtx(db, { ...model, settings: { ...model.settings, ...{ tasksProjectId: null } } }, now, about);
  }
  override canRead(objectId: Id): boolean { return objectId === this.about.objectId || (this.objects.get(objectId)?.access.workspace ?? 0) >= 1; }
  override canReadList(listId: Id): boolean {
    const l = this.model.lists.find((x) => x.id === listId);
    return !!l && (l.id === this.about.listId || l.access.workspace >= 1) && this.canRead(l.objectId);
  }
  override record(id: Id): CrmRecord | undefined {
    const r = super.record(id);
    if (r) { this.used.objects.add(r.objectId); this.used.records.add(r.id); }
    return r;
  }
  override entry(id: Id): CrmEntry | undefined { const e = super.entry(id); if (e) this.used.lists.add(e.listId); return e; }
  override listIdsOf(recordId: Id): Id[] { const ids = super.listIdsOf(recordId); for (const id of ids) this.used.lists.add(id); return ids; }
  override nextTaskOf(recordId: Id): NextTask | null {
    const t = super.nextTaskOf(recordId);
    if (t) this.used.tasks.add(t.id);
    return t;
  }
}

/** the most an object holds (0062 stops there), so nothing is left out of a count or a search */
export const POOL_MAX = 50_000;
/** Every record of an object, newest first, a page at a time: for looking through them all without holding them all. */
export async function eachPage<T>(table: string, build: () => { range(a: number, b: number): PromiseLike<Reply<Record<string, unknown>[]>> }, look: (rows: T[]) => Promise<void>, max = POOL_MAX): Promise<void> {
  for (let at = 0; at < max; at += PAGE) {
    const rows = await run(build().range(at, at + PAGE - 1)) ?? [];
    await look(rows.map((r) => fromRow<T>(table, r)));
    if (rows.length < PAGE) return;
  }
}
/** Every record of an object (or the first `max`), newest first. */
export const recordsOf = (db: Sb, ws: Id, objectId: Id, max = POOL_MAX) =>
  allRows<CrmRecord>("crm_records", () => db.from("crm_records").select("*").eq("workspace_id", ws).eq("object_id", objectId).order("created_at", { ascending: false }).order("id"), max);
export const entriesOf = (db: Sb, ws: Id, listId: Id, max = POOL_MAX) =>
  allRows<CrmEntry>("crm_entries", () => db.from("crm_entries").select("*").eq("workspace_id", ws).eq("list_id", listId).order("position").order("id"), max);

/** Records that hold any of these values in a multi or single attribute stored as text (emails, domains). */
export async function recordsWith(db: Sb, ws: Id, attr: Attribute, values: string[]): Promise<Map<string, CrmRecord>> {
  const out = new Map<string, CrmRecord>();
  // the unique index answers this exactly, whoever's record it is
  for (const part of wordChunks(unique(values))) {
    const hits = await run<{ value: string; record_id: Id }[]>(db.from("crm_unique").select("value,record_id").eq("attribute_id", attr.id).in("value", part)) ?? [];
    if (!hits.length) continue;
    const recs = await many<CrmRecord>("crm_records", db.from("crm_records").select("*").eq("workspace_id", ws).in("id", unique(hits.map((h) => h.record_id))));
    const byId = new Map(recs.map((r) => [r.id, r]));
    for (const h of hits) { const r = byId.get(h.record_id); if (r) out.set(h.value, r); }
  }
  return out;
}

// ---------- writing ----------
/** `create`: make it under that id (a second try with the same id changes nothing twice) */
export type RowPatch = { id?: Id; values: Values; logoUrl?: string | null; create?: true };
export type EntryPatch = { id?: Id; recordId?: Id; values?: Values; position?: number; create?: true };
/** projectId: for a new one, another of Kanbo's projects that the actor can add tasks to; without it, the CRM's */
export type TaskPatch = { id?: Id; title?: string; done?: boolean; dueDate?: string | null; assigneeId?: Id | null; recordIds?: Id[]; projectId?: Id };
/** Changes to records, entries, tasks and the timeline, in someone's name. */
export interface Writer {
  saveRecords(objectId: Id, rows: RowPatch[], source: Source): Promise<{ saved: CrmRecord[]; related: CrmRecord[] }>;
  upsertRecords(objectId: Id, match: Id | null, mode: "create" | "update" | "both", rows: { values: Values; matchValue?: string }[], source: Source): Promise<{ row: number; id: Id | null; outcome: string; error?: string }[]>;
  saveEntries(listId: Id, rows: EntryPatch[], source: Source): Promise<CrmEntry[]>;
  deleteEntries(listId: Id, ids: Id[]): Promise<void>;
  saveTask(t: TaskPatch): Promise<CrmTask>;
  /** only for Kanbo's own notes (the twin is all there is) */
  saveNote(n: { id?: Id; recordId: Id; title: string; body: unknown; text: string }): Promise<CrmNote>;
  logActivity(a: { kind: "call" | "other"; at: string; title: string; body: string; outcome: string | null; recordIds: Id[] }): Promise<Interaction>;
}
/** `who`: null for the person's own connection (the plain functions); else who Kanbo is acting for, and the workflow's run that's doing it. */
export function writer(db: Sb, ws: Id, who: { actor: Id | null; depth: number; run?: Id } | null): Writer {
  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.rpc(who ? fn.replace(/^crm_/, "crm_svc_") : fn, who ? { ...args, p_actor: who.actor, p_depth: who.depth, ...(who.run ? { p_run: who.run } : {}) } : args);
    if (error) throw dbFail(error);
    return data as T;
  };
  const records = (v: unknown) => (Array.isArray(v) ? v : []).map((r) => fromRow<CrmRecord>("crm_records", r));
  return {
    async saveRecords(objectId, rows, source) {
      const saved: CrmRecord[] = [], related: CrmRecord[] = [];
      for (const part of chunks(rows, 200)) {
        const got = await call<{ saved?: unknown; related?: unknown }>("crm_save_records", { p_ws: ws, p_object: objectId, p_rows: part, p_source: source });
        saved.push(...records(got?.saved)); related.push(...records(got?.related));
      }
      return { saved, related };
    },
    async upsertRecords(objectId, match, mode, rows, source) {
      const got = await call<{ row: number; id: Id | null; outcome: string; error?: string }[]>("crm_upsert_records", { p_ws: ws, p_object: objectId, p_match: match, p_mode: mode, p_rows: rows, p_source: source });
      return got ?? [];
    },
    async saveEntries(listId, rows, source) {
      const got = await call<unknown>("crm_save_entries", { p_list: listId, p_rows: rows, p_source: source });
      const list = Array.isArray(got) ? got : (got as { saved?: unknown[] } | null)?.saved ?? [];
      return list.map((e) => fromRow<CrmEntry>("crm_entries", e as Record<string, unknown>));
    },
    async deleteEntries(listId, ids) { await call("crm_delete_entries", { p_list: listId, p_ids: ids }); },
    async saveTask(t) { return fromRow<CrmTask>("tasks", await call<Record<string, unknown>>("crm_save_task", { p_ws: ws, p_task: t })); },
    async saveNote(n) { return fromRow<CrmNote>("crm_notes", await call<Record<string, unknown>>("crm_save_note", { p_ws: ws, p_note: n })); },
    async logActivity(a) { return fromRow<Interaction>("crm_interactions", await call<Record<string, unknown>>("crm_log_activity", { p_ws: ws, p_activity: a })); },
  };
}

/** Tell people inside the CRM. Best effort: a notice never stops the work it's about. */
export async function notice(admin: Sb, ws: Id, rows: { userId: Id; kind: "workflow" | "sequence" | "email_request" | "assigned"; title: string; body?: string; link: string; actor?: Id | null; id?: Id; action?: NoticeAction }[]): Promise<void> {
  if (!rows.length) return;
  const { error } = await admin.from("crm_notices").upsert(rows.map((r) => ({
    ...(r.id ? { id: r.id } : { id: crypto.randomUUID() }), workspace_id: ws, user_id: r.userId, kind: r.kind, title: r.title.slice(0, 300), body: (r.body ?? "").slice(0, 2000), link: r.link, actor: r.actor ?? null, ...(r.action ? { action: r.action } : {}),
  })), { onConflict: "id", ignoreDuplicates: true });
  if (error) console.warn("[crm] notice not saved:", error.code ?? "error");
}
export const recordLink = (model: Pick<Model, "objects">, r: Pick<CrmRecord, "id" | "objectId">) => `/crm/o/${model.objects.find((o) => o.id === r.objectId)?.slug ?? "record"}/${r.id}`;
