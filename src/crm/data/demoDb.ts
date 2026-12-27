/* ============================================================
   KANBO CRM demo — the rules the real database keeps (0062), done in
   memory: values must fit their type, required and unique hold, rules
   hold, both sides of a relationship stay in step, every change is in
   the history, and people without access are turned away. Saves are
   all or nothing: a failure part-way puts everything back.
   ============================================================ */
import { matches } from "../../../supabase/functions/_shared/crm/filter";
import { addMove } from "../../../supabase/functions/_shared/crm/time";
import type {
  Access, Attribute, Change, CrmEntry, CrmList, CrmNotice, CrmObject, CrmRecord, Id, IsoTime, Level, LocationValue, Member, NameValue, Row, Source, Value, Values,
} from "../../../supabase/functions/_shared/crm/types";
import type { EvalCtx } from "../contracts";
import { CrmError, type EntryPatch, type LiveEvent, type RecordPatch, type UpsertResult } from "./backend";
import { newId, type Space } from "./demoState";
import { holdsSeveral, onto } from "./several";

export const LIMITS = { records: 50_000, attributes: 200, options: 5_000, save: 500, text: 20_000 } as const;
/** Everyone's domains: an address there says nothing about a company. */
export const PUBLIC_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "live.co.uk", "msn.com", "icloud.com", "me.com", "mac.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "aol.com", "btinternet.com", "sky.com", "proton.me", "protonmail.com", "gmx.com", "zoho.com", "fastmail.com"]);

/** What happened, for workflows. */
export type DemoEvent =
  | { type: "record_created" | "record_updated"; record: CrmRecord; actor: Id | null; depth: number }
  | { type: "value_changed"; record: CrmRecord; attributeId: Id; old: Value | null; new: Value | null; actor: Id | null; depth: number }
  | { type: "entry_added" | "entry_updated"; entry: CrmEntry; record: CrmRecord; attributeId?: Id; old?: Value | null; new?: Value | null; actor: Id | null; depth: number }
  | { type: "note_created" | "task_created" | "call_logged" | "activity_logged"; recordIds: Id[]; data: Record<string, unknown>; actor: Id | null; depth: number };

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const blank = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
/** What a unique value is told apart by: AB-1 and ab-1 are one (0062: crm_key). */
export const uniqueKey = (x: string): string => x.trim().toLowerCase();
const quote = (s: string) => `“${s.length > 60 ? s.slice(0, 57) + "…" : s}”`;

/** Saves by a person, or in a person's name, have to keep required fields and rules; what Kanbo works out itself doesn't. */
const STRICT: Source[] = ["person", "import", "workflow", "ai", "api", "form"];

export class DemoDb {
  /** how deep in workflows causing workflows this change is */
  depth = 0;
  private open = 0;
  private touched = { records: new Map<Id, Id>(), gone: new Map<Id, Id>(), entries: new Map<Id, Id>(), entriesGone: new Map<Id, Id>(), events: [] as DemoEvent[], notices: [] as CrmNotice[] };
  private last = 0;

  constructor(readonly s: Space, private emit: (e: LiveEvent) => void, private happened: (e: DemoEvent) => void, readonly clock: () => Date) {}

  /** Never the same moment twice, and always six digits, so a later save reads as later when compared as text. */
  stamp(): IsoTime {
    const us = this.last = Math.max(this.last + 1, this.clock().getTime() * 1000);
    return `${new Date(Math.floor(us / 1000)).toISOString().slice(0, -1)}${String(us % 1000).padStart(3, "0")}Z`;
  }
  today(): string { return this.clock().toLocaleDateString("en-CA"); }

  /* ------------------------------ access ------------------------------ */
  level(o: { access: Access } | undefined, me: Member | undefined = this.s.me): Level {
    if (!me) return 0;
    if (me.role === "owner" || me.role === "admin") return 3;
    if (!o || me.role === "guest") return 0;
    return Math.max(o.access.workspace, o.access.members[me.id] ?? 0) as Level;
  }
  object(id: Id, need: Level = 1): CrmObject {
    const o = this.s.objects.get(id), level = this.level(o);
    if (!o || !level) throw new CrmError("CRM_NOT_FOUND", "That object isn't there any more, or isn't shared with you.");
    if (level < need) throw new CrmError("CRM_FORBIDDEN", need === 3 ? `Only people with full access to ${o.plural} can change its settings.` : `You can look at ${o.plural} but not change them. Ask an admin for access.`);
    return o;
  }
  list(id: Id, need: Level = 1): CrmList {
    const l = this.s.lists.get(id), level = this.level(l);
    if (!l || !level) throw new CrmError("CRM_NOT_FOUND", "That list isn't there any more, or isn't shared with you.");
    if (level < need) throw new CrmError("CRM_FORBIDDEN", need === 3 ? `Only people with full access to ${l.name} can change its settings.` : `You can look at ${l.name} but not change it. Ask an admin for access.`);
    return l;
  }
  admin(what: string): void {
    if (this.s.me.role !== "owner" && this.s.me.role !== "admin") throw new CrmError("CRM_FORBIDDEN", `Only workspace admins can ${what}.`);
  }
  record(id: Id, need: Level = 1): CrmRecord {
    const r = this.s.records.get(id);
    if (!r || !this.level(this.s.objects.get(r.objectId))) throw new CrmError("CRM_NOT_FOUND", "That record isn't there any more, or isn't shared with you.", { recordId: id });
    this.object(r.objectId, need);
    return r;
  }
  attrsOf(o: { objectId?: Id; listId?: Id }): Attribute[] {
    return [...this.s.attributes.values()].filter((a) => (o.listId ? a.listId === o.listId : a.objectId === o.objectId)).sort((a, b) => a.position - b.position);
  }
  bySlug(objectId: Id, slug: string): Attribute | undefined { return this.attrsOf({ objectId }).find((a) => a.slug === slug); }

  ctx(): EvalCtx {
    const s = this.s, names = new Map(s.members.map((m) => [m.id, m.name]));
    const past = (row: Row, attributeId: Id): Change[] => { const out: Change[] = []; for (const c of s.changes) if (c.attributeId === attributeId && c.recordId === row.record.id && (!row.entry || !c.entryId || c.entryId === row.entry.id)) addMove(out, c); return out; };
    return {
      attrs: s.attributes, objects: s.objects, record: (id) => s.records.get(id), me: s.me.id, now: this.clock(), tz: "Europe/London", currency: s.settings.currency,
      memberName: (id) => names.get(id),
      listIdsOf: (id) => [...s.entries.values()].filter((e) => e.recordId === id).map((e) => e.listId),
      was: (row, attributeId, options) => options.includes(String((row.entry?.values[attributeId] ?? row.record.values[attributeId]) ?? ""))
        || past(row, attributeId).some((c) => options.includes(String(c.new)) || options.includes(String(c.old))),
      stageSince: (row, attributeId) => {
        const of = s.attributes.get(attributeId)?.listId ? row.entry : row.record;
        if (!of || blank(of.values[attributeId])) return null;
        const moves = past(row, attributeId);
        return moves[moves.length - 1]?.at ?? of.createdAt;
      },
    };
  }

  /* ------------------------------ all or nothing ------------------------------ */
  tx<T>(fn: () => T): T {
    if (this.open) return fn();
    const s = this.s;
    const before = { records: new Map(s.records), entries: new Map(s.entries), notes: new Map(s.notes), comments: new Map(s.comments), files: new Map(s.files), tasks: new Map(s.tasks), calls: new Map(s.calls), interactions: new Map(s.interactions), notices: new Map(s.notices), favorites: new Map(s.favorites), enrollments: new Map(s.enrollments), changes: s.changes.slice(), seq: s.changeSeq };
    this.open++;
    let out: T;
    try { out = fn(); } catch (e) {
      Object.assign(s, { records: before.records, entries: before.entries, notes: before.notes, comments: before.comments, files: before.files, tasks: before.tasks, calls: before.calls, interactions: before.interactions, notices: before.notices, favorites: before.favorites, enrollments: before.enrollments });
      s.changes = before.changes; s.changeSeq = before.seq;
      this.reset();
      throw e;
    } finally { this.open--; }
    this.publish();
    return out;
  }
  private reset() { const t = this.touched; t.records.clear(); t.gone.clear(); t.entries.clear(); t.entriesGone.clear(); t.events = []; t.notices = []; }
  private publish(): void {
    const t = this.touched, s = this.s;
    const by = <V,>(m: Map<Id, Id>, get: (id: Id) => V | undefined) => { const out = new Map<Id, V[]>(); for (const [id, of] of m) { const v = get(id); if (v !== undefined) out.set(of, [...(out.get(of) ?? []), v]); } return out; };
    const up = by(t.records, (id) => s.records.get(id)), gone = by(t.gone, (id) => id), eup = by(t.entries, (id) => s.entries.get(id)), egone = by(t.entriesGone, (id) => id);
    const { events, notices } = t;
    this.reset();
    for (const o of new Set([...up.keys(), ...gone.keys()])) this.emit({ type: "records", objectId: o, upserted: up.get(o) ?? [], deleted: gone.get(o) ?? [] });
    for (const l of new Set([...eup.keys(), ...egone.keys()])) this.emit({ type: "entries", listId: l, upserted: eup.get(l) ?? [], deleted: egone.get(l) ?? [] });
    for (const n of notices) if (n.userId === s.me.id) this.emit({ type: "notice", notice: n });
    for (const e of events) this.happened(e);
  }
  private put(r: CrmRecord): void {
    this.s.records.set(r.id, r); this.touched.records.set(r.id, r.objectId);
    for (const [a, held] of this.holders) if (a in r.values) this.holds(held, r.id, r.values[a]);
  }
  /** Who has had each value of an attribute that's looked things up by. Only ever added to: owner() checks it's still so. */
  private holders = new Map<Id, Map<string, Set<Id>>>();
  private holds(held: Map<string, Set<Id>>, id: Id, v: unknown): void { for (const x of list(typeof v === "number" ? String(v) : v)) { const k = uniqueKey(x), had = held.get(k); if (had) had.add(id); else held.set(k, new Set([id])); } }
  private putEntry(e: CrmEntry): void { this.s.entries.set(e.id, e); this.touched.entries.set(e.id, e.listId); }
  event(e: DemoEvent): void { if (this.open) this.touched.events.push(e); else this.happened(e); }

  change(c: Partial<Change> & Pick<Change, "objectId" | "recordId" | "kind">): void {
    this.s.changes.push({ id: ++this.s.changeSeq, workspaceId: this.s.ws, entryId: null, listId: null, attributeId: null, old: null, new: null, actor: this.s.me.id, source: "person", at: this.stamp(), ...c });
  }
  notice(n: Pick<CrmNotice, "userId" | "kind" | "title"> & Partial<CrmNotice>): void {
    const x: CrmNotice = { id: newId(), workspaceId: this.s.ws, body: "", link: "/crm", actor: this.s.me.id, readAt: null, createdAt: this.stamp(), ...n };
    this.s.notices.set(x.id, x);
    if (this.open) this.touched.notices.push(x); else if (x.userId === this.s.me.id) this.emit({ type: "notice", notice: x });
  }
  link(r: CrmRecord): string { return `/crm/o/${this.s.objects.get(r.objectId)?.slug ?? ""}/${r.id}`; }

  /* ------------------------------ one value ------------------------------ */
  /** The value as it's kept, or an error that names the attribute. */
  canon(a: Attribute, raw: unknown, at: { recordId?: Id; row?: number } = {}, had?: Value | null): Value | null {
    const no = (message: string, code: "CRM_INVALID" | "CRM_READONLY" = "CRM_INVALID"): never => { throw new CrmError(code, message, { attributeId: a.id, ...at }); };
    if (a.type === "formula" || a.type === "interaction" || a.type === "strength") return no(`${a.title} is worked out by Kanbo, so it can't be changed by hand.`, "CRM_READONLY");
    if (blank(raw)) return null;
    const many = (one: (v: unknown) => string): Value | null => {
      const xs = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((x) => !blank(x)).map(one))];
      if (!xs.length) return null;
      if (a.multi) return xs;
      if (xs.length > 1) return no(`${a.title} holds one value.`);
      return xs[0]!;
    };
    const text = (v: unknown): string => (typeof v === "string" ? v.trim() : no(`${a.title} must be text.`));
    switch (a.type) {
      case "text": { const t = text(raw); return t.length > LIMITS.text ? no(`${a.title} is too long.`) : t || null; }
      case "url": { const t = text(raw); return !t ? null : /^(https?:\/\/)?[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(t) ? t : no(`${a.title}: ${quote(t)} isn't a web address.`); }
      case "number": case "currency": return typeof raw === "number" && Number.isFinite(raw) ? raw : no(`${a.title} must be a number.`);
      case "rating": return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 5 ? raw || null : no(`${a.title} must be from 1 to 5.`);
      case "checkbox": return typeof raw === "boolean" ? raw : no(`${a.title} must be yes or no.`);
      case "date": { const d = String(raw); return /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? d : no(`${a.title} must be a date.`); }
      case "timestamp": { const t = Date.parse(String(raw)); return Number.isNaN(t) ? no(`${a.title} must be a date and time.`) : new Date(t).toISOString(); }
      case "name": {
        const n = raw as Partial<NameValue>;
        if (typeof raw !== "object" || Array.isArray(raw)) return no(`${a.title} must be a name.`);
        const first = (n.first ?? "").trim(), last = (n.last ?? "").trim(), full = (n.full ?? "").trim() || `${first} ${last}`.trim();
        return full ? { first, last, full } : null;
      }
      case "location": {
        if (typeof raw !== "object" || Array.isArray(raw)) return no(`${a.title} must be a place.`);
        const out: LocationValue = {};
        for (const k of ["line1", "city", "region", "postcode", "country"] as const) { const v = ((raw as LocationValue)[k] ?? "").trim(); if (v) out[k] = k === "country" ? v.toUpperCase() : v; }
        if (out.country && !/^[A-Z]{2}$/.test(out.country)) return no(`${a.title}: that country isn't one Kanbo knows.`);
        return Object.keys(out).length ? out : null;
      }
      case "select": case "status": return many((v) => (a.config.options ?? []).some((o) => o.id === v) ? String(v) : no(`${a.title}: that option isn't there any more.`));
      case "user": return many((v) => (this.s.members.some((m) => m.id === v && m.role !== "guest") ? String(v) : no(`${a.title} must be someone in this workspace.`)));
      case "email": return many((v) => { const t = text(v).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : no(`${a.title}: ${quote(t)} isn't an email address.`); });
      case "phone": return many((v) => { const t = text(v).replace(/[\s().-]/g, ""); return /^\+\d{6,15}$/.test(t) ? t : no(`${a.title}: ${quote(text(v))} isn't a phone number. Include the country code, like +44.`); });
      case "domain": return many((v) => { const t = text(v).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, ""); return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(t) ? t : no(`${a.title}: ${quote(text(v))} isn't a website address, like acme.example.`); });
      case "record": {
        const ids = [...new Set(list(raw))];
        for (const id of ids) {
          // one that was already there stays; a new one has to be there, of the right kind, and something they can open: the same words for all three
          const r = this.s.records.get(id);
          if (!list(had).includes(id) && (!r || (a.config.objects?.length && !a.config.objects.includes(r.objectId)) || !this.level(this.s.objects.get(r.objectId)))) no(`${a.title} links to a record that isn't there, or can't be linked.`);
        }
        if (!a.multi && ids.length > 1) no(`${a.title} links to one record.`);
        return ids.length ? ids : null;
      }
      default: return no(`${a.title} can't be saved.`);
    }
  }
  private defaultOf(a: Attribute): Value | null {
    const d = a.defaultValue;
    if (d === null || d === undefined) return null;
    if (typeof d === "object" && !Array.isArray(d) && "token" in d) return d.token === "me" ? (a.multi ? [this.s.me.id] : this.s.me.id) : a.type === "timestamp" ? this.clock().toISOString() : this.today();
    return d as Value;
  }
  nameOf(objectId: Id, values: Values): string {
    const attrs = this.attrsOf({ objectId }), o = this.s.objects.get(objectId), by = o?.kind === "custom" && o.nameAttribute ? attrs.find((a) => a.id === o.nameAttribute && !a.archived) : undefined;
    if (by) { const x = list(values[by.id])[0], label = by.type === "select" ? by.config.options?.find((y) => y.id === x)?.title : x; if (label) return label; }
    const v = values[attrs.find((a) => a.slug === "name")?.id ?? ""];
    const name = typeof v === "string" ? v : v && typeof v === "object" && "full" in v ? v.full : "";
    if (name) return name;
    // without a name, the thing that identifies it: an address, a domain, an ID
    for (const a of attrs) if (["email", "domain", "phone"].includes(a.type) || (a.unique && a.type === "text")) { const x = list(values[a.id])[0]; if (x) return x; }
    return "";
  }

  /** What an object's records are called by has changed: no history, and nothing that sets off a workflow. */
  rename(objectId: Id): void {
    this.tx(() => { for (const r of [...this.s.records.values()]) if (r.objectId === objectId) { const name = this.nameOf(objectId, r.values); if (name !== r.name) this.put({ ...r, name, updatedAt: this.stamp() }); } });
  }

  /* ------------------------------ records ------------------------------ */
  saveRecords(objectId: Id, rows: RecordPatch[], source: Source = "person", actor: Id | null = this.s.me.id): { saved: CrmRecord[]; related: CrmRecord[] } {
    if (rows.length > LIMITS.save) throw new CrmError("CRM_LIMIT", `Save up to ${LIMITS.save} at a time.`);
    return this.tx(() => {
      const object = this.object(objectId, 2);
      const attrs = this.attrsOf({ objectId }), byId = new Map(attrs.map((a) => [a.id, a]));
      const saved: Id[] = [], related = new Set<Id>();
      rows.forEach((row, i) => {
        if (row.create && row.id && this.s.records.has(row.id)) throw new CrmError("CRM_INVALID", "That record already exists.", { row: i });
        const old = row.id && !row.create ? this.record(row.id, 2) : undefined;
        if (old && old.objectId !== objectId) throw new CrmError("CRM_INVALID", `That record isn't in ${object.plural}.`, { recordId: old.id, row: i });
        const id = old?.id ?? row.id ?? newId(), at = { ...(old ? { recordId: id } : {}), row: i };
        if (!old && this.s.records.size >= LIMITS.records && [...this.s.records.values()].filter((r) => r.objectId === objectId).length >= LIMITS.records) throw new CrmError("CRM_LIMIT", `${object.plural} is full: 50,000 records is the most it can hold.`);
        const patch: Values = {};
        for (const [k, v] of Object.entries(row.values)) {
          const a = byId.get(k);
          if (!a) throw new CrmError("CRM_INVALID", "One of those attributes isn't there any more. Reload and try again.", { attributeId: k, ...at });
          if (a.archived && !same(old?.values[k] ?? null, v)) throw new CrmError("CRM_READONLY", `${a.title} is archived. Restore it in settings to use it.`, { attributeId: k, ...at });
          patch[k] = this.canon(a, old && row.from && k in row.from && holdsSeveral(a) ? onto(old.values[k], row.from[k], v ?? null) : v, at, old?.values[k]);
        }
        const strict = STRICT.includes(source);
        if (!old) for (const a of attrs) if (!a.archived && !(a.id in patch)) { const d = this.defaultOf(a); if (d !== null) patch[a.id] = d; }
        const values: Values = { ...(old?.values ?? {}) };
        for (const [k, v] of Object.entries(patch)) if (v === null) delete values[k]; else values[k] = v;
        if (strict) for (const a of attrs) if (a.required && !a.archived && !this.shut(a) && blank(values[a.id]) && (!old || a.id in patch)) throw new CrmError("CRM_REQUIRED", `${a.title} is required.`, { attributeId: a.id, ...at });
        const now = this.stamp();
        const rec: CrmRecord = {
          ...(old ?? { id, workspaceId: this.s.ws, objectId, comms: null, logoUrl: null, createdAt: now, createdBy: actor, createdSource: source, name: "" }),
          values, name: this.nameOf(objectId, values), ...(row.logoUrl !== undefined ? { logoUrl: row.logoUrl } : {}), updatedAt: now,
        };
        this.unique(rec, attrs, patch, at);
        this.put(rec);
        if (!old) this.change({ objectId, recordId: id, kind: "created", actor, source, at: now });
        const moved: { a: Attribute; old: Value | null; new: Value | null }[] = [];
        for (const [k, v] of Object.entries(patch)) {
          const was = old?.values[k] ?? null;
          if (same(was, v)) continue;
          moved.push({ a: byId.get(k)!, old: was, new: v ?? null });
          this.change({ objectId, recordId: id, kind: "value", attributeId: k, old: was, new: v ?? null, actor, source, at: now });
        }
        for (const m of moved) if (m.a.type === "record") this.mirror(m.a, id, list(m.old), list(m.new), actor, source).forEach((x) => related.add(x));
        // (someone saved with a company, or with none on purpose, keeps to that)
        if (!old && object.slug === "people" && !((this.bySlug(objectId, "company")?.id ?? "") in patch)) this.joinCompany(id, actor, source).forEach((x) => related.add(x));
        if (strict) this.rules(this.s.records.get(id)!, old, moved.map((m) => m.a.id), at);
        if (source !== "import") for (const m of moved) if (m.a.type === "user") for (const u of list(m.new)) if (!list(m.old).includes(u) && u !== actor) this.notice({ userId: u, kind: "assigned", title: `${this.memberName(actor)} assigned ${rec.name || "a record"} to you`, body: m.a.title, link: this.link(rec), actor });
        const fresh = this.s.records.get(id)!;
        if (!old) this.event({ type: "record_created", record: fresh, actor, depth: this.depth });
        else if (moved.length) this.event({ type: "record_updated", record: fresh, actor, depth: this.depth });
        for (const m of moved) this.event({ type: "value_changed", record: fresh, attributeId: m.a.id, old: m.old, new: m.new, actor, depth: this.depth });
        saved.push(id);
      });
      return { saved: saved.map((id) => this.s.records.get(id)!), related: [...related].filter((id) => !saved.includes(id)).map((id) => this.s.records.get(id)!).filter(Boolean) };
    });
  }
  memberName(id: Id | null): string { return this.s.members.find((m) => m.id === id)?.name ?? "Kanbo"; }

  private unique(rec: CrmRecord, attrs: Attribute[], patch: Values, at: { recordId?: Id; row?: number }): void {
    for (const a of attrs) {
      if (!a.unique || a.archived || !(a.id in patch)) continue;
      const mine = list(typeof patch[a.id] === "number" ? String(patch[a.id]) : patch[a.id]);
      if (!mine.length) continue;
      const clash = this.owner(a, mine, rec.id);
      if (clash) throw new CrmError("CRM_UNIQUE", `${a.title}: ${quote(clash.value)} is already on ${clash.record.name || "another record"}.`, { attributeId: a.id, recordId: clash.record.id, ...(at.row !== undefined ? { row: at.row } : {}) });
    }
  }
  /** Who already has one of these values, however it's typed. */
  owner(a: Attribute, values: string[], not?: Id): { record: CrmRecord; value: string } | null {
    let held = this.holders.get(a.id);
    if (!held) { this.holders.set(a.id, held = new Map()); for (const r of this.s.records.values()) if (r.objectId === a.objectId) this.holds(held, r.id, r.values[a.id]); }
    for (const value of values) for (const id of held.get(uniqueKey(value)) ?? []) {
      const record = id === not ? undefined : this.s.records.get(id), v = record?.values[a.id];
      if (record && list(typeof v === "number" ? String(v) : v).some((x) => uniqueKey(x) === uniqueKey(value))) return { record, value };
    }
    return null;
  }
  /** A relationship to things that are all switched off: on no page or form, so nobody can be asked for it (0062: crm_shut). */
  private shut(a: Attribute): boolean { return a.type === "record" && !!a.config.objects?.length && !a.config.objects.some((id) => this.s.objects.get(id)?.enabled); }
  /** A change is refused only for what it breaks: a record already short of something can still be edited elsewhere. */
  private rules(rec: CrmRecord, before: CrmRecord | undefined, touched: Id[], at: { row?: number }): void {
    const ctx = this.ctx();
    for (const rule of this.s.rules.values()) {
      const a = this.s.attributes.get(rule.attributeId);
      if (!rule.enabled || rule.objectId !== rec.objectId || !a || a.archived || this.shut(a)) continue;
      const broken = (r: CrmRecord) => {
        if (!matches({ record: r, entry: null }, rule.when, ctx)) return false;
        const v = r.values[a.id];
        return rule.must === "filled" ? blank(v) : rule.must === "empty" ? !blank(v) && v !== false : !list(v).length || !list(v).every((x) => rule.values.includes(x));
      };
      if (!broken(rec) || (before && !touched.includes(a.id) && broken(before))) continue;
      const need = rule.must === "filled" ? "needs a value" : rule.must === "empty" ? "has to be empty" : "can't have this value";
      throw new CrmError("CRM_RULE", `${a.title} ${need} (${rule.name}).`, { attributeId: a.id, ...(before ? { recordId: rec.id } : {}), ...(at.row !== undefined ? { row: at.row } : {}) });
    }
  }

  /** The other side of a two-way link: gains or loses this record; one that can only be in one place moves. */
  private mirror(a: Attribute, id: Id, was: Id[], now: Id[], actor: Id | null, source: Source): Id[] {
    const inv = a.config.inverse ? this.s.attributes.get(a.config.inverse) : undefined;
    if (!inv) return [];
    const out = new Set<Id>();
    const set = (rid: Id, attr: Attribute, ids: Id[]) => {
      const r = this.s.records.get(rid);
      if (!r || same(list(r.values[attr.id]), ids)) return;
      const old = r.values[attr.id] ?? null, values = { ...r.values };
      if (ids.length) values[attr.id] = ids; else delete values[attr.id];
      const at = this.stamp();
      this.put({ ...r, values, updatedAt: at });
      this.change({ objectId: r.objectId, recordId: rid, kind: "value", attributeId: attr.id, old, new: ids.length ? ids : null, actor, source, at });
      out.add(rid);
    };
    const held = (rid: Id, attr: Attribute) => list(this.s.records.get(rid)?.values[attr.id]);
    for (const far of was) if (!now.includes(far)) set(far, inv, held(far, inv).filter((x) => x !== id));
    for (const far of now) if (!was.includes(far)) {
      const has = held(far, inv);
      if (!inv.multi) for (const other of has) if (other !== id) set(other, a, held(other, a).filter((x) => x !== far));
      set(far, inv, inv.multi ? [...has.filter((x) => x !== id), id] : [id]);
    }
    return [...out];
  }

  /** A new person at a company's own address joins that company, or brings it with them. */
  private joinCompany(personId: Id, actor: Id | null, source: Source): Id[] {
    const person = this.s.records.get(personId)!;
    const emails = this.bySlug(person.objectId, "email_addresses"), company = this.bySlug(person.objectId, "company");
    const companies = [...this.s.objects.values()].find((o) => o.slug === "companies"), domains = companies && this.bySlug(companies.id, "domains");
    if (!emails || !company || !companies || !domains || !blank(person.values[company.id])) return [];
    const hosts = list(person.values[emails.id]).map((e) => e.split("@")[1]!).filter((d) => d && !PUBLIC_DOMAINS.has(d));
    if (!hosts.length) return [];
    // the address's own domain first, then the ones it's part of
    let target = this.owner(domains, hosts.flatMap((d) => { const p = d.split("."); return p.slice(0, -1).map((_, i) => p.slice(i).join(".")); }))?.record.id;
    if (!target) {
      if (!this.s.settings.createCompanies) return [];
      const nameAttr = this.bySlug(companies.id, "name");
      const label = hosts[0]!.split(".")[0]!.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      target = this.saveRecords(companies.id, [{ values: { ...(nameAttr ? { [nameAttr.id]: label } : {}), [domains.id]: [hosts[0]!] } }], "system", actor).saved[0]!.id;
    }
    const fresh = this.s.records.get(personId)!, at = this.stamp();
    this.put({ ...fresh, values: { ...fresh.values, [company.id]: [target] }, updatedAt: at });
    this.change({ objectId: person.objectId, recordId: personId, kind: "value", attributeId: company.id, old: null, new: [target], actor, source, at });
    return [target, ...this.mirror(company, personId, [], [target], actor, source)];
  }

  upsert(objectId: Id, match: Id | "$record_id" | null, mode: "create" | "update" | "both", rows: { values: Values; matchValue?: string }[], source: Source = "import"): UpsertResult[] {
    this.object(objectId, 2);
    const attr = match && match !== "$record_id" ? this.s.attributes.get(match) : null;
    if (match && match !== "$record_id" && (!attr || attr.objectId !== objectId || !attr.unique)) throw new CrmError("CRM_INVALID", "Rows can only be matched on a unique attribute.", { attributeId: match });
    return rows.map((row, i): UpsertResult => {
      try {
        let id: Id | undefined;
        if (match === "$record_id") id = row.matchValue && this.s.records.get(row.matchValue)?.objectId === objectId ? row.matchValue : undefined;
        else if (attr) { const v = this.canon(attr, row.matchValue ?? row.values[attr.id] ?? null, { row: i }); const vals = list(typeof v === "number" ? String(v) : v); id = vals.length ? this.owner(attr, vals)?.record.id : undefined; }
        if (id && mode === "create") return { row: i, id, outcome: "skipped", error: "It's already here." };
        if (!id && mode === "update") return { row: i, id: null, outcome: "skipped", error: "Nothing here matches this row." };
        const values = { ...row.values };
        if (attr && !(attr.id in values) && row.matchValue) values[attr.id] = row.matchValue;
        // what it was matched on, when it can hold several, gains the new ones and keeps the ones it had
        if (id && attr?.multi && !blank(values[attr.id])) values[attr.id] = [...new Set([...list(this.s.records.get(id)!.values[attr.id]), ...list(this.canon(attr, values[attr.id]!, { row: i }))])];
        const { saved } = this.saveRecords(objectId, [{ ...(id ? { id } : {}), values }], source);
        return { row: i, id: saved[0]!.id, outcome: id ? "updated" : "created" };
      } catch (e) { return { row: i, id: null, outcome: "failed", error: e instanceof CrmError ? e.message : "This row couldn't be saved.", ...(e instanceof CrmError && e.detail?.attributeId ? { attributeId: e.detail.attributeId } : {}) }; }
    });
  }

  deleteRecords(ids: Id[], kind: "deleted" | "merged" = "deleted"): void {
    this.tx(() => {
      const s = this.s, gone = new Set(ids), was = new Map(ids.flatMap((id) => { const r = s.records.get(id); return r ? [[id, r] as const] : []; }));
      for (const id of ids) {
        const r = s.records.get(id);
        if (!r) continue;
        this.object(r.objectId, 2);
        s.records.delete(id); this.touched.records.delete(id); this.touched.gone.set(id, r.objectId);
      }
      // its history goes with it; one line stays, to say what was deleted
      s.changes = s.changes.filter((c) => !gone.has(c.recordId));
      if (kind === "deleted") for (const [id, r] of was) this.change({ objectId: r.objectId, recordId: id, kind, old: r.name });
      // links to it go, on whatever side they're kept
      const links = [...s.attributes.values()].filter((a) => a.type === "record");
      for (const r of [...s.records.values()]) {
        let values: Values | null = null;
        for (const a of links) { const v = r.values[a.id]; if (a.objectId === r.objectId && Array.isArray(v) && v.some((x) => gone.has(x))) { values ??= { ...r.values }; const left = v.filter((x) => !gone.has(x)); if (left.length) values[a.id] = left; else delete values[a.id]; } }
        if (values) this.put({ ...r, values, updatedAt: this.stamp() });
      }
      for (const e of [...s.entries.values()]) if (gone.has(e.recordId)) { s.entries.delete(e.id); this.touched.entries.delete(e.id); this.touched.entriesGone.set(e.id, e.listId); }
      for (const [id, n] of s.notes) if (n.recordId && gone.has(n.recordId)) s.notes.delete(id);
      for (const [id, c] of s.comments) if (gone.has(c.recordId)) s.comments.delete(id);
      for (const [id, f] of s.files) if (gone.has(f.recordId)) s.files.delete(id);
      for (const [id, f] of s.favorites) if (f.kind === "record" && gone.has(f.refId)) s.favorites.delete(id);
      for (const [id, e] of s.enrollments) if (gone.has(e.recordId)) s.enrollments.delete(id);
      for (const m of [s.tasks, s.calls, s.interactions] as Map<Id, { recordIds: Id[] }>[]) for (const [id, t] of m) if (t.recordIds.some((x) => gone.has(x))) m.set(id, { ...t, recordIds: t.recordIds.filter((x) => !gone.has(x)) });
    });
  }

  merge(keepId: Id, dropId: Id, values: Values): CrmRecord {
    return this.tx(() => {
      const keep = this.record(keepId, 2), drop = this.record(dropId, 2), s = this.s;
      if (keepId === dropId) throw new CrmError("CRM_INVALID", "Choose two different records to merge.");
      if (keep.objectId !== drop.objectId) throw new CrmError("CRM_INVALID", "Only two records of the same kind can be merged.");
      const attrs = this.attrsOf({ objectId: keep.objectId }).filter((a) => !["formula", "interaction", "strength"].includes(a.type));
      const next: Values = {};
      for (const a of attrs) {
        if (a.id in values) next[a.id] = values[a.id];
        else if (a.multi) { const both = [...new Set([...list(keep.values[a.id]), ...list(drop.values[a.id])])].filter((x) => x !== keepId && x !== dropId); if (both.length) next[a.id] = both; }
        else if (blank(keep.values[a.id]) && !blank(drop.values[a.id]) && !list(drop.values[a.id]).includes(keepId)) next[a.id] = drop.values[a.id];
      }
      // everything around the dropped record moves across before it goes
      const move = <T extends { recordId: Id | null }>(m: Map<Id, T>) => { for (const [id, x] of m) if (x.recordId === dropId) m.set(id, { ...x, recordId: keepId }); };
      move(s.notes); move(s.comments); move(s.files); move(s.enrollments);
      for (const m of [s.tasks, s.calls, s.interactions] as Map<Id, { recordIds: Id[] }>[]) for (const [id, t] of m) if (t.recordIds.includes(dropId)) m.set(id, { ...t, recordIds: [...new Set(t.recordIds.map((x) => (x === dropId ? keepId : x)))] });
      for (const e of [...s.entries.values()]) if (e.recordId === dropId) this.putEntry({ ...e, recordId: keepId, updatedAt: this.stamp() });
      s.changes = s.changes.map((c) => (c.recordId === dropId && c.entryId ? { ...c, recordId: keepId } : c));
      const links = [...s.attributes.values()].filter((a) => a.type === "record" && !a.config.inverse);
      for (const r of [...s.records.values()]) for (const a of links) { const v = r.values[a.id]; if (a.objectId === r.objectId && Array.isArray(v) && v.includes(dropId)) this.put({ ...r, values: { ...r.values, [a.id]: [...new Set(v.map((x) => (x === dropId ? keepId : x)))] }, updatedAt: this.stamp() }); }
      this.deleteRecords([dropId], "merged");
      if (drop.logoUrl && !keep.logoUrl) this.put({ ...s.records.get(keepId)!, logoUrl: drop.logoUrl });
      const out = this.saveRecords(keep.objectId, [{ id: keepId, values: next }], "merge").saved[0]!;
      this.change({ objectId: keep.objectId, recordId: keepId, kind: "merged", old: drop.name, new: keep.name, source: "merge" });
      for (const [id, into] of s.merged) if (into === dropId) s.merged.set(id, keepId);
      s.merged.set(dropId, keepId);
      return out;
    });
  }

  /* ------------------------------ entries ------------------------------ */
  saveEntries(listId: Id, rows: EntryPatch[], source: Source = "person", actor: Id | null = this.s.me.id): CrmEntry[] {
    if (rows.length > LIMITS.save) throw new CrmError("CRM_LIMIT", `Save up to ${LIMITS.save} at a time.`);
    return this.tx(() => {
      const l = this.list(listId, 2), attrs = this.attrsOf({ listId }), byId = new Map(attrs.map((a) => [a.id, a]));
      // (no spread: a list can hold 50,000)
      let last = 0;
      for (const e of this.s.entries.values()) if (e.listId === listId && e.position > last) last = e.position;
      return rows.map((row, i) => {
        const old = row.id ? this.s.entries.get(row.id) : undefined;
        if (row.create && old) throw new CrmError("CRM_INVALID", "That entry already exists.", { row: i });
        if (row.id && !row.create && old?.listId !== listId) throw new CrmError("CRM_NOT_FOUND", `That entry isn't in ${l.name} any more.`, { row: i });
        const record = this.record(old?.recordId ?? row.recordId ?? "");
        if (record.objectId !== l.objectId) throw new CrmError("CRM_NOT_FOUND", `That record isn't here any more, or isn't one of ${this.s.objects.get(l.objectId)?.plural}.`, { recordId: record.id, row: i });
        const patch: Values = {};
        for (const [k, v] of Object.entries(row.values ?? {})) {
          const a = byId.get(k);
          if (!a) throw new CrmError("CRM_INVALID", "One of those attributes isn't in this list any more. Reload and try again.", { attributeId: k, row: i });
          if (a.archived && !same(old?.values[k] ?? null, v)) throw new CrmError("CRM_READONLY", `${a.title} is archived. Restore it in settings to use it.`, { attributeId: k, recordId: record.id, row: i });
          patch[k] = this.canon(a, old && row.from && k in row.from && holdsSeveral(a) ? onto(old.values[k], row.from[k], v ?? null) : v, { recordId: record.id, row: i }, old?.values[k]);
        }
        if (!old) for (const a of attrs) if (!a.archived && !(a.id in patch)) { const d = this.defaultOf(a); if (d !== null) patch[a.id] = d; }
        const values: Values = { ...(old?.values ?? {}) };
        for (const [k, v] of Object.entries(patch)) if (v === null) delete values[k]; else values[k] = v;
        if (STRICT.includes(source)) for (const a of attrs) if (a.required && !a.archived && !this.shut(a) && blank(values[a.id]) && (!old || a.id in patch)) throw new CrmError("CRM_REQUIRED", `${a.title} is required.`, { attributeId: a.id, recordId: record.id, row: i });
        const now = this.stamp();
        const e: CrmEntry = { ...(old ?? { id: row.id ?? newId(), workspaceId: this.s.ws, listId, recordId: record.id, createdAt: now, createdBy: actor }), values, position: row.position ?? old?.position ?? (last += 1024), updatedAt: now };
        this.putEntry(e);
        const base = { objectId: record.objectId, recordId: record.id, entryId: e.id, listId, actor, source, at: now };
        if (!old) { this.change({ ...base, kind: "entry_added" }); this.event({ type: "entry_added", entry: e, record, actor, depth: this.depth }); }
        for (const [k, v] of Object.entries(patch)) {
          const was = old?.values[k] ?? null;
          if (same(was, v)) continue;
          this.change({ ...base, kind: "value", attributeId: k, old: was, new: v ?? null });
          if (old) this.event({ type: "entry_updated", entry: e, record, attributeId: k, old: was, new: v, actor, depth: this.depth });
          const a = byId.get(k)!;
          if (a.type === "user" && source !== "import") for (const u of list(v)) if (!list(was).includes(u) && u !== actor) this.notice({ userId: u, kind: "assigned", title: `${this.memberName(actor)} assigned ${record.name || "a record"} to you`, body: `${a.title} in ${l.name}`, link: `/crm/l/${listId}`, actor });
        }
        return e;
      });
    });
  }
  deleteEntries(ids: Id[]): void {
    this.tx(() => {
      for (const id of ids) {
        const e = this.s.entries.get(id);
        if (!e) continue;
        this.list(e.listId, 2);
        this.s.entries.delete(id); this.touched.entries.delete(id); this.touched.entriesGone.set(id, e.listId);
        const r = this.s.records.get(e.recordId);
        if (r) this.change({ objectId: r.objectId, recordId: r.id, entryId: id, listId: e.listId, kind: "entry_removed" });
      }
    });
  }

  /** Kanbo's own writes to a record (comms, a photo): no history, no rules. */
  writeQuiet(id: Id, patch: Partial<Pick<CrmRecord, "comms" | "logoUrl">>): void {
    this.tx(() => { const r = this.s.records.get(id); if (r) this.put({ ...r, ...patch, updatedAt: this.stamp() }); });
  }
}
