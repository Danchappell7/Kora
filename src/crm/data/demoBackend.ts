/* ============================================================
   KANBO CRM — the demo's backend: the whole of CrmBackend in memory,
   keeping the same rules as the real database (demoDb.ts) and running
   its automations where you can see them (demoAutomation.ts). Tests
   and demo mode use it. Nothing is sent anywhere, and a reload starts
   afresh.
   ============================================================ */
import type { Can } from "../../../supabase/functions/_shared/campaigns/types";
import type {
  Attribute, Change, CrmCall, CrmComment, CrmEntry, CrmList, CrmMailbox, CrmNote, CrmObject, CrmRecord, CrmTask, Enrollment, CrmView, Dashboard, Favorite, Id, Interaction,
  Access, Member, OptOut, OutboxItem, RecordForm, Report, Rule, Sequence, SequenceSettings, ViewConfig, Workflow, WorkflowGraph,
} from "../../../supabase/functions/_shared/crm/types";
import { DEFAULT_SEQUENCE_SETTINGS, nextSendTime, nextWindow, validateSequence } from "../../../supabase/functions/_shared/crm/sequence";
import { nextDueDateFrom, parseLocalDay } from "../../../supabase/functions/_shared/recurrence";
import { fold } from "../../../supabase/functions/_shared/crm/values";
import { checkAnswers, entryRef, questionsOf, recordRef, validateGraph } from "../../../supabase/functions/_shared/crm/workflow";
import { CrmError, NoteChanged, WorkflowChanged, type Boot, type CrmBackend, type LiveEvent, type ThreadMessage } from "./backend";
import { DemoAutomation } from "./demoAutomation";
import { buildSampleData, demoTeam } from "./demoData";
import { DemoDb, LIMITS, uniqueKey } from "./demoDb";
import { emptySpace, newId, seedModel, type Space } from "./demoState";
import { nameRank, nearness } from "./near";
import { withBody, withNames } from "./noteText";
import { addedBy, demoLog, demoProjects, demoWave3, isProtected, keepVersion, noted, wave3State, workflowLevel } from "./demoWave3";
import { campaignsState, canCampaign, demoCampaigns, follow, workCampaigns, type CampaignsState } from "./demoCampaigns";
import { buildSampleCampaigns } from "./demoCampaignsSample";
import type { Everything } from "./wave3";

export interface DemoOptions {
  /** "sample" (default): the agency workspace · "empty": just the standard objects, as a new workspace has */
  data?: "sample" | "empty";
  /** no timers: emails, sequences and workflows move only when tick() is called (tests) */
  quiet?: boolean;
  /** how long each call takes, in ms (default 0 in tests, a short beat in the demo) */
  latency?: number;
  now?: () => Date;
  /** who you are in this workspace (default: the demo's own role) */
  role?: Member["role"];
  /** false: the edge function isn't deployed yet */
  functions?: boolean;
  /** false: it's there, without a key for AI */
  ai?: boolean;
  /** false: Campaigns isn't switched on · "write", "send": you're somebody who may only do that there (missing: on, and by your role) */
  campaigns?: false | Can;
}

export interface DemoBackend extends CrmBackend {
  /** boot() without waiting (tests) */
  bootSync(workspaceId: Id): Boot;
  /** the next call to this method fails with this (tests) */
  failNext(method: keyof CrmBackend, error?: Error): void;
  /** the next call to this method waits: let it go with release(), or make it fail (tests) */
  hold(method: keyof CrmBackend): { release(): void; fail(error?: Error): void; reached: Promise<void> };
  /** run whatever is due: workflows, sequence steps, emails (and what falls due within `aheadMs`) */
  tick(aheadMs?: number): Promise<void>;
  /** act as if someone else's change arrived */
  emitLive(e: LiveEvent): void;
  recordByName(name: string): CrmRecord;
  /** the data itself, for looking at (tests) */
  readonly space: Space;
  /** every workspace opened so far: Kanbo's own sample shows their tasks (demoInKanbo.ts) */
  opened(): { s: Space; db: DemoDb }[];
}

const pick = <T extends object>(o: Partial<T>, not: string[]): Partial<T> => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && !not.includes(k))) as Partial<T>;
const slug = (t: string, taken: Set<string>): string => {
  const base = t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "field";
  let s = base;
  for (let n = 2; taken.has(s); n++) s = `${base}_${n}`;
  return s;
};
const sameAccess = (a: Access, b: Access): boolean => a.workspace === b.workspace && [...new Set([...Object.keys(a.members), ...Object.keys(b.members)])].every((k) => a.members[k] === b.members[k]);
/** newest first; of two from the same moment, the one that came in last */
const newest = <T,>(xs: Iterable<T>, by: (x: T) => string): T[] => [...xs].reverse().sort((a, b) => (by(a) < by(b) ? 1 : by(a) > by(b) ? -1 : 0));
/** Every word of a search is in there somewhere. */
const says = (q: string | undefined, ...parts: string[]): boolean => { const all = parts.join("\n").toLowerCase(); return (q ?? "").trim().toLowerCase().split(/\s+/).every((w) => all.includes(w)); };
/** How many notes or calls come back: the ones asked for by id, or all there are on a record, unless there's a limit. */
const atMost = (q: { ids?: Id[]; recordId?: Id; limit?: number }): number => q.limit ?? (q.ids || q.recordId ? Infinity : 200);
const byPosition = <T extends { position: number }>(xs: Iterable<T>): T[] => [...xs].sort((a, b) => a.position - b.position);
const computed = (t: Attribute["type"]) => t === "formula" || t === "interaction" || t === "strength";
/** What New record asks for: only what's there and can be typed, and what has to be filled is never hidden. */
const cleanForm = (f: RecordForm | null | undefined, attrs: Attribute[]): RecordForm | null => {
  if (!f) return null;
  const by = new Map(attrs.filter((a) => !a.archived && !computed(a.type)).map((a) => [a.id, a])), seen = new Set<Id>();
  return { attrs: f.attrs.filter((x) => by.has(x.id) && !seen.has(x.id) && !!seen.add(x.id)).slice(0, 200).map((x) => ({ id: x.id, ...(x.hidden && !by.get(x.id)!.required ? { hidden: true } : {}) })) };
};
/** People named in a note's body. */
const mentionsIn = (body: unknown): Set<Id> => {
  const out = new Set<Id>();
  const look = (x: unknown): void => { if (Array.isArray(x)) x.forEach(look); else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) if (k === "mention" && typeof v === "string") out.add(v); else look(v); };
  look(body);
  return out;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NEEDS_SETUP = "Email, AI and automations switch on once setup is finished.";

export function createDemoBackend(opts: DemoOptions = {}): DemoBackend {
  const clock = opts.now ?? (() => new Date());
  const latency = opts.latency ?? (opts.quiet ? 0 : 90);
  const spaces = new Map<Id, { s: Space; db: DemoDb; auto: DemoAutomation }>();
  const listeners = new Map<Id, Set<(e: LiveEvent) => void>>();
  let current: Id | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const emitTo = (ws: Id) => (e: LiveEvent) => { const cbs = [...(listeners.get(ws) ?? [])]; if (cbs.length) setTimeout(() => cbs.forEach((cb) => cb(e)), 0); };
  const open = (ws: Id) => {
    const had = spaces.get(ws);
    if (had) return had;
    const team = demoTeam(ws, opts.role);
    const s = emptySpace(ws, team.me, team.members);
    seedModel(s);
    const emit = emitTo(ws);
    const db: DemoDb = new DemoDb(s, emit, (e) => auto.happened(e), clock);
    const auto: DemoAutomation = new DemoAutomation(db, s, emit, { sendDelayMs: opts.quiet ? 0 : 2500, replies: !opts.quiet });
    if (opts.data !== "empty" && team.sample) buildSampleData(s, clock());
    const x = { s, db, auto };
    spaces.set(ws, x);
    return x;
  };
  const here = () => { if (!current) throw new CrmError("NOT_READY", "Open a workspace first."); return spaces.get(current)!; };
  const find = <T,>(m: Map<Id, T>, id: Id, what: string): T => { const x = m.get(id); if (!x) throw new CrmError("CRM_NOT_FOUND", `That ${what} isn't there any more.`); return x; };
  const must = (text: string | undefined, what: string, code: "CRM_REQUIRED" | "CRM_INVALID" = "CRM_REQUIRED"): string => { const t = (text ?? "").trim(); if (!t) throw new CrmError(code, `Give the ${what} a name.`); return t; };
  const needFunctions = (words = NEEDS_SETUP) => { if (opts.functions === false) throw new CrmError("NOT_READY", words); };
  const sampleCampaigns = (s: Space) => (opts.data !== "empty" && demoTeam(s.ws).sample ? (st: CampaignsState) => buildSampleCampaigns(s, st, clock()) : undefined);
  const emit = (e: LiveEvent) => emitTo(current!)(e);
  const schema = () => emit({ type: "schema" });
  /** A mailbox as this person gets it: what's its owner's business stays with them, but for the signature of one they may send from (0062, crm_my_mailboxes). */
  const boxFor = (b: CrmMailbox, me: Id): CrmMailbox => b.userId === me ? b : { ...b, blockList: [], sendAs: [], olderTo: null, error: null,
    ...(b.senders?.includes(me) ? { signatures: (b.signatures ?? []).filter((x) => x.id === b.defaultSignature) } : { signature: "", signatures: [], defaultSignature: null }) };
  const side = (recordIds: Id[], what: "notes" | "comments" | "tasks" | "files" | "interactions" | "calls") => emit({ type: "record_side", recordIds, what });
  /** save a plain row: the parts Kanbo keeps are pinned */
  const put = <T extends { id: Id }>(m: Map<Id, T>, patch: Partial<T> & { id?: Id }, fresh: () => T): T => {
    const old = patch.id ? m.get(patch.id) : undefined;
    if (patch.id && !old) throw new CrmError("CRM_NOT_FOUND", "That isn't there any more, or you can't change it.");
    const row = { ...(old ?? fresh()), ...pick<T>(patch, ["id", "workspaceId", "createdBy", "createdAt", "updatedAt", "userId"]) } as T;
    if ("updatedAt" in row) (row as { updatedAt: string }).updatedAt = here().db.stamp();
    m.set(row.id, row);
    return row;
  };
  const gone = (what: string) => new CrmError("CRM_NOT_FOUND", `That ${what} isn't there any more, or you can't change it.`);
  /** one that's there, and that this person may change; the same words for both, as the database has them */
  const mayEdit = <T,>(m: Map<Id, T>, id: Id | undefined, what: string, may: (x: T) => boolean): void => { const x = id ? m.get(id) : undefined; if (id && (!x || !may(x))) throw gone(what); };
  /** Whoever may change one may change what's in it; who can see it takes full access. */
  const mayShare = <T extends { access?: Access }>(m: Map<Id, T>, x: { id?: Id; access?: Access }, level: (x: T) => number): void => {
    const was = x.id ? m.get(x.id) : undefined;
    if (was?.access && x.access !== undefined && !sameAccess(was.access, x.access) && level(was) < 3) throw new CrmError("CRM_FORBIDDEN", "You need full access to change who can see this.");
  };
  /** One they can't see is gone as far as they know; one they can see but not delete says so. */
  const drop = <T,>(m: Map<Id, T>, id: Id, what: string, may: (x: T) => boolean, seen: (x: T) => boolean = () => true): T | null => {
    const x = m.get(id);
    if (!x || !seen(x)) return null;
    if (!may(x)) throw new CrmError("CRM_FORBIDDEN", `You can't delete this ${what}. Ask whoever made it, or a workspace admin.`);
    m.delete(id);
    return x;
  };
  const isAdmin = () => { const r = here().s.me.role; return r === "owner" || r === "admin"; };
  const own = (x: { createdBy: Id | null }) => x.createdBy === here().s.me.id;
  /** dashboards and sequences: whoever made one looks after it */
  const shared = (x: { access: Access; createdBy: Id | null } | undefined): number => (!x ? 0 : own(x) ? 3 : here().db.level(x));
  /** what this person has on a record's object (0: they can't see it) */
  const onRecord = (id: Id | null | undefined): number => { const { s, db } = here(), r = id ? s.records.get(id) : undefined; return r ? db.level(s.objects.get(r.objectId)) : 0; };
  const onAny = (ids: Id[], level: number): boolean => ids.some((id) => onRecord(id) >= level);
  const keeper = (a: Access | undefined): Access => ({ workspace: a?.workspace ?? 2, members: { ...a?.members, [here().s.me.id]: 3 } });
  const visibleRecords = (ids: Iterable<Id>) => { const { s, db } = here(); return [...ids].filter((id) => { const r = s.records.get(id); return !!r && db.level(s.objects.get(r.objectId)) > 0; }); };

  const bootSync = (ws: Id): Boot => {
    current = ws;
    const { s, db } = open(ws), me = s.me;
    if (me.role === "guest") throw new CrmError("CRM_FORBIDDEN", "The CRM is for the team in this workspace, not for guests.");
    const objects = byPosition(s.objects.values()).filter((o) => db.level(o) > 0), lists = byPosition(s.lists.values()).filter((l) => db.level(l) > 0 && db.level(s.objects.get(l.objectId)) > 0);
    const seen = new Set([...objects, ...lists].map((x) => x.id));
    return structuredClone({
      workspaceId: ws, me, members: s.members, settings: s.settings, objects, lists,
      attributes: byPosition(s.attributes.values()).filter((a) => seen.has((a.listId ?? a.objectId)!)),
      views: byPosition(s.views.values()).filter((v) => seen.has((v.listId ?? v.objectId)!) && (!v.personal || v.createdBy === me.id)),
      rules: [...s.rules.values()].filter((r) => seen.has(r.objectId)), favorites: byPosition(s.favorites.values()).filter((f) => f.userId === me.id),
      dashboards: byPosition(s.dashboards.values()).filter((d) => accessible(d.access)), sequences: newest(s.sequences.values(), (q) => q.createdAt).filter((q) => accessible(q.access)),
      workflows: newest(s.workflows.values(), (w) => w.createdAt).filter((w) => workflowLevel(s, db, w) > 0),
      mailboxes: [...s.mailboxes.values()].map((b) => boxFor(b, me.id)),
      unread: [...s.notices.values()].filter((n) => n.userId === me.id && !n.readAt).length, functions: opts.functions !== false, ai: opts.functions !== false && opts.ai !== false, campaigns: !!canCampaign(s, campaignsState(s, sampleCampaigns(s)), opts.campaigns),
    });
    function accessible(a: { workspace: number; members: Record<Id, number> }) { return me.role === "owner" || me.role === "admin" || Math.max(a.workspace, a.members[me.id] ?? 0) > 0; }
  };

  const threadOf = (i: Interaction): ThreadMessage[] => {
    const { s, auto } = here();
    const box = i.mailboxId ? s.mailboxes.get(i.mailboxId) : undefined;
    const us = { name: s.members.find((m) => m.id === i.userId)?.name ?? "Kanbo", email: box?.address ?? "" };
    const them = i.participants.find((p) => p.email !== us.email) ?? { name: "Someone", email: "someone@example.com" };
    const lines = s.threads.get(i.id) ?? [{ from: i.direction === "out" ? "us" as const : "them" as const, text: "An example message from the demo.", hoursAfter: 0 }];
    const last = Math.max(...lines.map((l) => l.hoursAfter));
    void auto;
    return lines.map((l, n) => {
      const from = l.from === "us" ? us : { name: them.name, email: them.email }, to = l.from === "us" ? { name: them.name, email: them.email } : us;
      return { id: `${i.id}:${n}`, from, to: [to], cc: i.participants.filter((p) => p.role === "cc").map(({ name, email }) => ({ name, email })), at: new Date(Date.parse(i.at) - (last - l.hoursAfter) * 3_600_000).toISOString(), subject: (n ? "Re: " : "") + (i.title ?? "").replace(/^Re: /, ""), html: null, text: l.text, attachments: [] };
    });
  };
  /** what the viewer may see of someone else's email or meeting */
  const shown = (i: Interaction): Interaction => ({ protected: false, ...asShared(i), recordIds: visibleRecords(i.recordIds), ...(i.manualIds ? { manualIds: visibleRecords(i.manualIds) } : {}) });
  const asShared = (i: Interaction): Interaction => {
    const { s } = here();
    if (i.userId === s.me.id || i.kind === "call" || i.kind === "other") return i;
    if (isProtected(s, i)) return { ...i, protected: true, share: "metadata", title: null, body: null, place: null, joinUrl: null, shareWith: [] };
    if (i.shareWith?.includes(s.me.id)) return { ...i, share: "full", shareWith: [] };
    const box = i.mailboxId ? s.mailboxes.get(i.mailboxId) : undefined;
    const share = box?.shareWith.includes(s.me.id) ? "full" as const : i.share;
    return { ...i, share, title: share === "metadata" ? null : i.title };
  };

  /** A note with the records in it called by name, as far as this person may know (nobody: as far as the whole team may). */
  const called = (n: CrmNote, who?: Member | null): CrmNote => withNames(withBody(n), (id) => {
    const { s, db } = here(), r = s.records.get(s.merged.get(id) ?? id), o = r && s.objects.get(r.objectId);
    return o && (who === null ? o.access.workspace > 0 : db.level(o, who) > 0) ? r.name || "No name" : undefined;
  });

  const wave3 = demoWave3({ here, emit, needFunctions, shown, visible: visibleRecords, called });
  const impl: CrmBackend = {
    ...wave3,
    ...demoCampaigns({ here, fill: sampleCampaigns, as: () => opts.campaigns, needFunctions, clock }),
    // (Campaigns looks at who's on that list as somebody comes off it, however briefly they were there: 0063's trigger)
    async removeOptOut(email) { const { s } = here(), look = () => follow(s, campaignsState(s, sampleCampaigns(s))); look(); await wave3.removeOptOut(email); look(); },
    kind: "demo",
    async boot(ws) { return bootSync(ws); },
    subscribe(ws, cb) {
      const set = listeners.get(ws) ?? new Set();
      set.add(cb); listeners.set(ws, set);
      if (!opts.quiet && !timer) timer = setInterval(() => { const x = current && spaces.get(current); if (x) { void x.auto.work(); workCampaigns(x.s, clock(), 16); } }, 1200);
      return () => { set.delete(cb); if (![...listeners.values()].some((x) => x.size) && timer) { clearInterval(timer); timer = null; } };
    },

    /* ---------- records and entries ---------- */
    async records(objectId, onPage) {
      const { s, db } = here();
      if (!db.level(s.objects.get(objectId))) return [];
      const rows = [...s.records.values()].filter((r) => r.objectId === objectId).sort((a, b) => (a.id < b.id ? -1 : 1));
      for (let i = 0; onPage && i < rows.length; i += 1000) onPage(rows.slice(i, i + 1000));
      return rows;
    },
    async recordsById(ids) { const { s } = here(); return visibleRecords(new Set(ids)).map((id) => s.records.get(id)!); },
    async entries(listId, onPage) {
      const { s, db } = here();
      if (!db.level(s.lists.get(listId))) return [];
      const rows = [...s.entries.values()].filter((e) => e.listId === listId);
      if (onPage && rows.length) onPage(rows);
      return rows;
    },
    async entriesOfRecord(recordId) { const { s, db } = here(); return [...s.entries.values()].filter((e) => e.recordId === recordId && db.level(s.lists.get(e.listId)) > 0); },
    async saveRecords(objectId, rows, source) {
      const { s, db } = here(), out = db.saveRecords(objectId, rows, source ?? "person");
      // somebody forgotten, added again by hand: they're not kept away any more
      if ((source ?? "person") === "person" && wave3State(s).forgotten.size) for (const r of out.saved) for (const a of db.attrsOf({ objectId })) if (a.type === "email") for (const e of [r.values[a.id] ?? []].flat()) wave3State(s).forgotten.delete(String(e).toLowerCase());
      return out;
    },
    async upsertRecords(objectId, match, mode, rows, source, importId) {
      const { s, db } = here(), i = importId ? wave3State(s).imports.get(importId) : undefined;
      if (importId && (!i || i.kind !== "records" || i.createdBy !== s.me.id)) throw new CrmError("CRM_NOT_FOUND", "That import isn't there any more.");
      if (i && (i.status === "done" || i.status === "undone")) throw new CrmError("CRM_INVALID", "This import is over. Start a new one.");
      if (i?.status === "draft") wave3State(s).imports.set(i.id, { ...i, status: "running" });
      const out = db.upsert(objectId, match, mode, rows, source);
      if (importId) for (const r of out) if (r.outcome === "created" && r.id) addedBy(s, importId, r.id, objectId);
      return out;
    },
    async deleteRecords(ids) { here().db.deleteRecords(ids); },
    async mergeRecords(keep, drop, values) { const out = here().db.merge(keep, drop, values); here().auto.refreshComms([keep]); return here().s.records.get(keep) ?? out; },
    async saveEntries(listId, rows, source) { return here().db.saveEntries(listId, rows, source ?? "person"); },
    async deleteEntries(ids) { here().db.deleteEntries(ids); },
    async search(q, o = {}) {
      // an address with everything around it: only the part that names the site is looked for
      const { s, db } = here(), words = fold(q).trim().split(/\s+/).filter(Boolean).map((w) => (/^(https?:\/\/|www\.)|^[a-z0-9-]+(\.[a-z0-9-]+)+\//.test(w) ? w.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "") || w : w));
      const objects = new Set(o.objectIds?.length ? o.objectIds : [...s.objects.values()].filter((x) => x.enabled).map((x) => x.id));
      if (o.near) return [...s.records.values()].flatMap((r) => { const far = objects.has(r.objectId) && db.level(s.objects.get(r.objectId)) > 0 ? nearness(r.name, q) : null; return far === null ? [] : [{ r, far }]; })
        .sort((a, b) => a.far - b.far || a.r.name.length - b.r.name.length || (a.r.name < b.r.name ? -1 : 1)).slice(0, o.limit ?? 20).map((x) => x.r);
      if (!words.length) return newest([...s.records.values()].filter((r) => objects.has(r.objectId) && db.level(s.objects.get(r.objectId)) > 0), (r) => r.updatedAt).slice(0, o.limit ?? 20);
      if (UUID.test(q.trim())) return visibleRecords([q.trim().toLowerCase()]).map((id) => s.records.get(id)!).filter((r) => objects.has(r.objectId));
      const fields = new Map<Id, Attribute[]>(), more = new Map<Id, Attribute[]>();
      for (const a of s.attributes.values()) if (a.objectId && !a.archived) {
        const into = ["email", "domain", "phone"].includes(a.type) ? fields : ["text", "url", "location"].includes(a.type) || a.unique ? more : null;
        into?.set(a.objectId, [...(into.get(a.objectId) ?? []), a]);
      }
      const words_ = (r: CrmRecord, attrs: Attribute[] = []) => fold(attrs.flatMap((a) => { const v = r.values[a.id]; return v == null ? [] : Array.isArray(v) ? v : typeof v === "object" ? Object.values(v) : [String(v)]; }).join(" "));
      const hits: { r: CrmRecord; score: number; rank: number }[] = [];
      for (const r of s.records.values()) {
        if (!objects.has(r.objectId) || !db.level(s.objects.get(r.objectId))) continue;
        const name = fold(r.name), other = words_(r, fields.get(r.objectId)), text = words_(r, more.get(r.objectId)).slice(0, 2000);
        let score = 0;
        for (const w of words) { const at = name === w ? 100 : name.startsWith(w) ? 60 : name.includes(` ${w}`) ? 40 : name.includes(w) ? 20 : other.includes(w) ? 10 : text.includes(w) ? 1 : -1; if (at < 0) { score = -1; break; } score += at; }
        const rank = nameRank(r.name, words.join(" "));
        if (score > 0 || rank < 5) hits.push({ r, score, rank });
      }
      return hits.sort((a, b) => a.rank - b.rank || b.score - a.score || (a.r.name < b.r.name ? -1 : 1)).slice(0, o.limit ?? 20).map((h) => h.r);
    },

    /* ---------- the model ---------- */
    async saveObject(o) {
      const { s, db } = here();
      if (o.id) {
        const old = db.object(o.id, 3), attrs = db.attrsOf({ objectId: o.id });
        if (o.plural !== undefined) must(o.plural, "object", "CRM_INVALID");
        const of = (id: Id, types: Attribute["type"][], message: string) => { const a = attrs.find((x) => x.id === id && !x.archived); if (!a || a.multi || !types.includes(a.type)) throw new CrmError("CRM_INVALID", message, { attributeId: id }); };
        if (o.nameAttribute && old.kind !== "custom") throw new CrmError("CRM_INVALID", `${old.plural} are always called by their name.`);
        if (o.nameAttribute) of(o.nameAttribute, ["text", "email", "domain", "select"], "Records can be called by a text, email, domain or select attribute that holds one value.");
        if (o.pictureAttribute) of(o.pictureAttribute, ["url"], "A picture comes from a web address attribute.");
        const out = put<CrmObject>(s.objects, { ...pick(o, ["slug", "kind"]), id: o.id, ...(o.form !== undefined ? { form: cleanForm(o.form, attrs) } : {}) }, () => { throw new CrmError("CRM_NOT_FOUND", "That object isn't there any more."); });
        if ((old.nameAttribute ?? null) !== (out.nameAttribute ?? null)) db.rename(o.id);
        schema();
        return out;
      }
      db.admin("create objects");
      const plural = must(o.plural ?? o.singular, "object", "CRM_INVALID"), singular = o.singular?.trim() || plural, id = newId();
      const row: CrmObject = { id, workspaceId: s.ws, slug: slug(o.slug || plural, new Set([...s.objects.values()].map((x) => x.slug))), singular, plural, icon: o.icon ?? "grid", color: o.color ?? "grey", kind: "custom", enabled: true, position: s.objects.size, access: o.access ?? { workspace: 2, members: {} }, page: null };
      if (s.objects.size >= 50) throw new CrmError("CRM_LIMIT", "You can have up to 50 objects.");
      s.objects.set(id, row);
      const name: Attribute = { id: newId(), workspaceId: s.ws, objectId: id, listId: null, slug: "name", title: "Name", description: "", type: "text", config: {}, multi: false, required: false, unique: false, system: true, archived: false, defaultValue: null, position: 0 };
      s.attributes.set(name.id, name);
      addView(s, { objectId: id }, `All ${plural.toLowerCase()}`, "table", { columns: [{ col: { attr: "$name" } }, { col: { attr: "$created_at" } }], filter: null, sorts: [{ col: { attr: "$created_at" }, dir: "desc" }], groupBy: null }, 0);
      schema();
      return row;
    },
    async deleteObject(id) {
      const { s, db } = here(), o = db.object(id);
      db.admin(`delete ${o.plural}`);
      if (o.kind === "standard") throw new CrmError("CRM_INVALID", `${o.plural} comes with Kanbo, so it can't be deleted. Switch it off instead.`);
      const ids = [...s.records.values()].filter((r) => r.objectId === id).map((r) => r.id);
      db.deleteRecords(ids);
      for (const l of [...s.lists.values()]) if (l.objectId === id) dropList(s, l.id);
      for (const a of [...s.attributes.values()]) {
        if (a.objectId === id) { s.attributes.delete(a.id); continue; }
        // links to it from elsewhere: one that only led here goes, one that leads to several kinds lets go of this one
        if (a.type !== "record" || !a.config.objects?.includes(id)) continue;
        if (a.config.inverse || a.config.objects.length === 1) s.attributes.delete(a.id);
        else s.attributes.set(a.id, { ...a, config: { ...a.config, objects: a.config.objects.filter((x) => x !== id) } });
      }
      for (const v of [...s.views.values()]) if (v.objectId === id) s.views.delete(v.id);
      s.objects.delete(id);
      schema();
    },
    async saveAttribute(a, inverse) {
      const { s, db } = here();
      const old = a.id ? find(s.attributes, a.id, "attribute") : null;
      const owner = old ?? a;
      if (owner.listId) db.list(owner.listId, 3); else if (owner.objectId) db.object(owner.objectId, 3); else throw new CrmError("CRM_INVALID", "Choose what the attribute belongs to.");
      if (a.title !== undefined || !old) must(a.title, "attribute", "CRM_INVALID");
      if ((a.type ?? old?.type) === "formula" && (!old || a.config) && !(a.config?.expr ?? old?.config.expr ?? "").trim()) throw new CrmError("CRM_INVALID", "Write the formula first.");
      const options = a.config?.options;
      if (options && options.length > LIMITS.options) throw new CrmError("CRM_LIMIT", `An attribute can have up to ${LIMITS.options.toLocaleString("en-GB")} options.`);
      if (options && new Set(options.map((o) => o.title.trim().toLowerCase())).size !== options.length) throw new CrmError("CRM_INVALID", "Two options have the same name.");
      const make = (x: Partial<Attribute>, sibs: Attribute[]): Attribute => ({
        id: newId(), workspaceId: s.ws, objectId: x.objectId ?? null, listId: x.listId ?? null, slug: slug(x.slug || x.title!, new Set(sibs.map((y) => y.slug))), title: x.title!.trim(), description: x.description ?? "",
        type: x.type ?? "text", config: x.config ?? {}, multi: !!x.multi, required: !!x.required, unique: !!x.unique && !x.listId, system: false, archived: false, defaultValue: x.defaultValue ?? null, position: x.position ?? Math.max(-1, ...sibs.map((y) => y.position)) + 1,
      });
      if (old) {
        const rows = [...(old.listId ? s.entries : s.records).values()] as (CrmRecord | CrmEntry)[], held = rows.filter((r) => old.id in r.values);
        const bad = (message: string, code: "CRM_INVALID" | "CRM_UNIQUE" = "CRM_INVALID"): never => { throw new CrmError(code, message, { attributeId: old.id }); };
        const retyped = !!a.type && a.type !== old.type;
        if (retyped && (old.system || computed(old.type) || a.type === "interaction" || a.type === "strength" || old.config.inverse || held.length)) bad("An attribute with values in it can't change type. Make a new one instead.");
        if (a.archived && old.system && old.slug === "name") bad("The name can't be archived.");
        const next: Attribute = { ...old, ...(retyped ? { defaultValue: null, unique: false, multi: false } : {}), ...pick<Attribute>(a, ["id", "workspaceId", "objectId", "listId", "slug", "system"]), title: a.title?.trim() || old.title };
        if (retyped && !a.config) next.config = {};
        if (a.config) next.config = retyped ? { ...a.config } : { ...old.config, ...a.config, ...(old.config.inverse ? { objects: old.config.objects, inverse: old.config.inverse } : {}) };
        if (next.unique && (old.listId || !["text", "number", "email", "phone", "domain", "url"].includes(next.type))) bad("Only text, numbers, emails, phones, domains and web addresses on an object can be unique.");
        if (options && !retyped) {
          // an option taken out while records still use it is archived instead, so nothing they hold is lost
          const used = new Set(held.flatMap((r) => { const v = r.values[old.id]; return Array.isArray(v) ? v : [v]; }).map(String));
          next.config = { ...next.config, options: [...options, ...(old.config.options ?? []).filter((o) => used.has(o.id) && !options.some((x) => x.id === o.id)).map((o) => ({ ...o, archived: true }))] };
        }
        const several = held.filter((r) => Array.isArray(r.values[old.id]) && (r.values[old.id] as string[]).length > 1).length;
        if (next.multi !== old.multi && !retyped && !next.multi && several) bad(`${several} ${several === 1 ? "record has" : "records have"} more than one ${next.title}. Leave one on each first.`);
        if (next.unique && !old.unique) {
          const seen = new Map<string, string>();
          for (const r of held as CrmRecord[]) for (const x of [r.values[old.id]].flat()) { const k = uniqueKey(String(x)), who = seen.get(k); if (who !== undefined) bad(`${next.title} “${String(x)}” is on more than one record (“${who}” and “${r.name}”). Sort those out first.`, "CRM_UNIQUE"); seen.set(k, r.name); }
        }
        if (next.multi !== old.multi && !retyped && old.type !== "record") {
          for (const r of held) { const v = r.values[old.id]; (old.listId ? s.entries : s.records).set(r.id, { ...r, values: { ...r.values, [old.id]: next.multi ? [v].flat() : [v].flat()[0] }, updatedAt: db.stamp() } as never); }
        }
        s.attributes.set(old.id, next);
        const out = [next];
        if (inverse && next.objectId && next.type === "record" && !next.config.inverse) out.push(pair(next, inverse));
        schema();
        return out.map((x) => s.attributes.get(x.id)!);
      }
      const siblings = db.attrsOf(a.listId ? { listId: a.listId } : { objectId: a.objectId! });
      if (computed(a.type ?? "text") && a.type !== "formula") throw new CrmError("CRM_INVALID", "Choose a type for this attribute.");
      if (siblings.length >= LIMITS.attributes) throw new CrmError("CRM_LIMIT", `That's ${LIMITS.attributes} attributes, the most there can be. Delete one you don't use first.`);
      const mine = make(a, siblings);
      s.attributes.set(mine.id, mine);
      const out = [mine];
      if (inverse && mine.objectId) try { out.push(pair(mine, inverse)); } catch (e) { s.attributes.delete(mine.id); throw e; }
      schema();
      return out.map((x) => s.attributes.get(x.id)!);

      /** The other end of a relationship: made with it, or added to a one-way link that already has values. */
      function pair(near: Attribute, inv: { title: string; multi: boolean; objectId: Id }): Attribute {
        db.object(inv.objectId, 3);
        const far = make({ objectId: inv.objectId, title: must(inv.title, "attribute on the other side"), type: "record", multi: inv.multi, config: { objects: [near.objectId!], inverse: near.id } }, db.attrsOf({ objectId: inv.objectId }));
        const theirs = new Map<Id, Id[]>();
        for (const r of s.records.values()) if (r.objectId === near.objectId) for (const x of (r.values[near.id] as Id[] | undefined) ?? []) theirs.set(x, [...(theirs.get(x) ?? []), r.id]);
        if (!far.multi && [...theirs.values()].some((x) => x.length > 1)) throw new CrmError("CRM_INVALID", `Some records are linked from more than one place, so ${far.title} has to hold several.`, { attributeId: near.id });
        s.attributes.set(near.id, { ...near, config: { ...near.config, objects: [inv.objectId], inverse: far.id } });
        s.attributes.set(far.id, far);
        for (const [id, ids] of theirs) { const r = s.records.get(id); if (r) s.records.set(id, { ...r, values: { ...r.values, [far.id]: ids }, updatedAt: db.stamp() }); }
        return far;
      }
    },
    async deleteAttribute(id) {
      const { s, db } = here(), a = find(s.attributes, id, "attribute");
      if (a.listId) db.list(a.listId, 3); else db.object(a.objectId!, 3);
      const far = a.config.inverse ? s.attributes.get(a.config.inverse) : undefined;
      if (a.system) throw new CrmError("CRM_INVALID", `${a.title} comes with Kanbo, so it can't be deleted. Archive it instead.`, { attributeId: a.id });
      if (far?.system) throw new CrmError("CRM_INVALID", `${far.title} on the other side comes with Kanbo, so this link can't be deleted. Archive it instead.`, { attributeId: a.id });
      const gone = [a.id, ...(a.config.inverse ? [a.config.inverse] : [])];
      for (const g of gone) {
        const x = s.attributes.get(g);
        s.attributes.delete(g);
        for (const m of x?.listId ? [s.entries] : [s.records]) for (const [rid, r] of m as Map<Id, CrmRecord>) if (g in r.values) { const { [g]: _drop, ...values } = r.values; m.set(rid, { ...r, values } as never); }
      }
      const without = (f: RecordForm | null | undefined) => (f ? { attrs: f.attrs.filter((x) => !gone.includes(x.id)) } : f);
      for (const l of [...s.lists.values()]) if (l.form) s.lists.set(l.id, { ...l, form: without(l.form) });
      for (const o of [...s.objects.values()]) {
        const named = !!o.nameAttribute && gone.includes(o.nameAttribute), pictured = !!o.pictureAttribute && gone.includes(o.pictureAttribute);
        if (o.form || named || pictured) s.objects.set(o.id, { ...o, ...(o.form ? { form: without(o.form) } : {}), ...(named ? { nameAttribute: null } : {}), ...(pictured ? { pictureAttribute: null } : {}) });
        if (named) db.rename(o.id);
      }
      schema();
    },
    async reorderAttributes(ids) {
      const { s, db } = here(), first = ids.map((id) => s.attributes.get(id)).find(Boolean);
      if (!first) return;
      if (first.listId) db.list(first.listId, 3); else db.object(first.objectId!, 3);
      const all = db.attrsOf(first.listId ? { listId: first.listId } : { objectId: first.objectId! }), at = (a: Attribute) => { const i = ids.indexOf(a.id); return i < 0 ? Infinity : i; };
      all.sort((a, b) => (at(a) === at(b) ? a.position - b.position : at(a) - at(b))).forEach((a, position) => s.attributes.set(a.id, { ...a, position }));
      schema();
    },
    async saveList(l, attributes) {
      const { s, db } = here();
      if (l.id) { db.list(l.id, 3); if (l.name !== undefined) must(l.name, "list", "CRM_INVALID"); const out = put<CrmList>(s.lists, { ...pick(l, ["objectId", "slug"]), id: l.id, ...(l.form !== undefined ? { form: cleanForm(l.form, db.attrsOf({ listId: l.id })) } : {}) }, () => { throw new CrmError("CRM_NOT_FOUND", "That list isn't there any more."); }); schema(); return out; }
      const o = db.object(l.objectId ?? "", 2), name = must(l.name, "list", "CRM_INVALID"), id = newId();
      const row: CrmList = { id, workspaceId: s.ws, objectId: o.id, name, slug: slug(name, new Set([...s.lists.values()].map((x) => x.slug))), icon: l.icon ?? "list", color: l.color ?? "grey", position: s.lists.size, archived: false, access: l.access ?? { workspace: 2, members: {} }, createdBy: s.me.id, createdAt: db.stamp() };
      if (db.level(row) < 3) row.access = { ...row.access, members: { ...row.access.members, [s.me.id]: 3 } };
      s.lists.set(id, row);
      const taken = new Set<string>();
      (attributes ?? []).forEach((a, position) => { const sl = slug(a.slug || a.title || "field", taken); taken.add(sl); const x: Attribute = { id: newId(), workspaceId: s.ws, objectId: null, listId: id, slug: sl, title: a.title?.trim() || "Untitled", description: a.description ?? "", type: a.type ?? "text", config: a.config ?? {}, multi: !!a.multi, required: !!a.required, unique: false, system: false, archived: false, defaultValue: a.defaultValue ?? null, position }; s.attributes.set(x.id, x); });
      const cols = db.attrsOf({ listId: id }), stage = cols.find((a) => a.type === "status");
      const look: ViewConfig = { columns: [{ col: { attr: "$name" } }, ...cols.map((a) => ({ col: { attr: a.id } }))], filter: null, sorts: [], groupBy: null };
      if (stage) addView(s, { listId: id }, "Board", "board", { ...look, groupBy: { attr: stage.id }, timeInStage: true }, 0);
      addView(s, { listId: id }, "Table", "table", look, 1);
      schema();
      return row;
    },
    async duplicateList(id, name) {
      const { s, db } = here(), old = db.list(id), nid = newId();
      const row: CrmList = { ...old, id: nid, name: must(name, "list", "CRM_INVALID"), slug: slug(name, new Set([...s.lists.values()].map((x) => x.slug))), position: s.lists.size, archived: false, createdBy: s.me.id, createdAt: db.stamp() };
      if (db.level(row) < 3) row.access = { ...row.access, members: { ...row.access.members, [s.me.id]: 3 } };
      s.lists.set(nid, row);
      const ids = new Map<Id, Id>();
      for (const a of db.attrsOf({ listId: id })) { const x = { ...structuredClone(a), id: newId(), listId: nid }; ids.set(a.id, x.id); s.attributes.set(x.id, x); }
      const swap = <T,>(v: T): T => { let t = JSON.stringify(v); for (const [a, b] of ids) t = t.split(a).join(b); return JSON.parse(t) as T; };
      for (const v of byPosition([...s.views.values()].filter((x) => x.listId === id && !x.personal))) { const x: CrmView = { ...v, id: newId(), listId: nid, config: swap(v.config), createdBy: s.me.id }; s.views.set(x.id, x); }
      schema();
      return row;
    },
    async deleteList(id) { const { s, db } = here(); db.list(id, 3); dropList(s, id); schema(); },
    async saveView(v) {
      const { s, db } = here(), old = v.id ? find(s.views, v.id, "view") : null, src = old ?? v;
      const level = src.listId ? db.level(s.lists.get(src.listId)) : db.level(s.objects.get(src.objectId ?? ""));
      if (!level) throw new CrmError("CRM_NOT_FOUND", "That list or object isn't there any more.");
      if (old && (old.personal ? !own(old) : level < 2)) throw gone("view");
      if (!old && !v.personal && level < 2) throw new CrmError("CRM_FORBIDDEN", "You can only save this view for yourself.");
      if (!old || v.name !== undefined) must(v.name, "view");
      const siblings = [...s.views.values()].filter((x) => (src.listId ? x.listId === src.listId : x.objectId === src.objectId));
      const out = put<CrmView>(s.views, v, () => ({ id: newId(), workspaceId: s.ws, objectId: v.listId ? null : v.objectId ?? null, listId: v.listId ?? null, name: "", kind: "table", config: { columns: [], filter: null, sorts: [], groupBy: null }, position: Math.max(-1, ...siblings.map((x) => x.position)) + 1, personal: false, createdBy: s.me.id }));
      schema();
      return out;
    },
    async deleteView(id) {
      const { s, db } = here(), v = s.views.get(id);
      if (!v || (v.personal && !own(v))) return;
      const on = v.listId ? db.level(s.lists.get(v.listId)) : db.level(s.objects.get(v.objectId ?? ""));
      if (!on) return;
      if (!v.personal && on < 2) throw new CrmError("CRM_FORBIDDEN", "You can't delete this view. Ask whoever made it, or a workspace admin.");
      if (!v.personal && ![...s.views.values()].some((x) => x.id !== id && !x.personal && x.objectId === v.objectId && x.listId === v.listId)) throw new CrmError("CRM_INVALID", "Keep at least one view for everyone. Create another, then delete this one.");
      s.views.delete(id); schema();
    },
    async saveRule(r) {
      const { s, db } = here();
      if (r.id) mayEdit(s.rules, r.id, "rule", (x) => db.level(s.objects.get(x.objectId)) === 3); else db.object(r.objectId ?? "", 3);
      const about = r.attributeId ? s.attributes.get(r.attributeId) : undefined;
      if ((!r.id || r.attributeId !== undefined) && (!about || about.objectId !== (r.id ? s.rules.get(r.id)!.objectId : r.objectId))) throw new CrmError("CRM_INVALID", "Choose which attribute the rule is about.");
      if (!r.id || r.name !== undefined) must(r.name, "rule");
      const out = put<Rule>(s.rules, r, () => ({ id: newId(), workspaceId: s.ws, objectId: r.objectId!, name: "", enabled: true, when: null, attributeId: r.attributeId!, must: "filled", values: [] }));
      schema();
      return out;
    },
    async deleteRule(id) { const { s, db } = here(), on = (x: Rule) => db.level(s.objects.get(x.objectId)); if (drop(s.rules, id, "rule", (x) => on(x) === 3, (x) => on(x) > 0)) schema(); },
    async saveSettings(x) { const { s, db } = here(); db.admin("change these settings");
      if (x.currency !== undefined && !/^[A-Z]{3}$/.test(x.currency)) throw new CrmError("CRM_INVALID", "Something there is empty, too long, or doesn't fit. Check it and try again.");
      const lower = (xs: string[]) => [...new Set(xs.map((y) => y.trim().toLowerCase()).filter(Boolean))];
      s.settings = { ...s.settings, ...pick(x, ["workspaceId"]), ...(x.blockList ? { blockList: lower(x.blockList) } : {}), ...(x.protectedList ? { protectedList: lower(x.protectedList) } : {}) };
      schema(); return s.settings;
    },

    /* ---------- around a record ---------- */
    async changes(q) {
      const { s, db } = here(), seen = new Set([...s.objects.values(), ...s.lists.values()].filter((x) => db.level(x) > 0).map((x) => x.id));
      const out: Change[] = [];
      for (let i = s.changes.length - 1; i >= 0 && out.length < (q.limit ?? 200); i--) {
        const c = s.changes[i]!;
        if (!seen.has(c.objectId) || (c.listId && !seen.has(c.listId))) continue;
        if ((q.recordId && c.recordId !== q.recordId) || (q.listId && c.listId !== q.listId) || (q.objectId && c.objectId !== q.objectId) || (q.attributeId && c.attributeId !== q.attributeId) || (q.since && c.at < q.since) || (q.before && c.id >= q.before)) continue;
        out.push(c);
      }
      return out;
    },
    async interactions(q) {
      const { s } = here(), want = q.recordIds && new Set(visibleRecords(q.recordIds));
      return newest(s.interactions.values(), (i) => i.at).filter((i) => (i.userId === s.me.id || !i.recordIds.length || onAny(i.recordIds, 1)) && (!want || i.recordIds.some((r) => want.has(r))) && (!q.kinds?.length || q.kinds.includes(i.kind)) && (!q.before || i.at < q.before)).filter((i, n, all) => n < (q.limit ?? 50) || i.at === all[(q.limit ?? 50) - 1]?.at).map(shown);   // (all from one moment together, so `before` steps over none)
    },
    async everything(what, told) {
      const { s } = here(), on = (xs: Iterable<{ recordId: Id }>) => [...new Set([...xs].map((x) => x.recordId))];
      const whole: { [K in keyof Everything]: () => Promise<Everything[K][]> } = {
        notes: () => impl.notes({ limit: Infinity }), calls: () => impl.calls({ limit: Infinity }), interactions: () => impl.interactions({ limit: Infinity }), tasks: () => impl.tasks({ includeDone: true }), enrollments: () => impl.enrollments({}),
        comments: async () => (await Promise.all(on(s.comments.values()).map((id) => impl.comments(id)))).flat(), files: async () => (await Promise.all(on(s.files.values()).map((id) => impl.files(id)))).flat(),
        optOuts: async () => { const out: OptOut[] = []; for (;;) { const page = await impl.optOuts({ limit: 500, before: out[out.length - 1]?.at }); out.push(...page); if (page.length < 500) return out; } },
      };
      const rows = await whole[what]();
      for (let i = 0; i < rows.length; i += 1000) told?.(Math.min(1000, rows.length - i));
      return rows;
    },
    async logActivity(a) { const { s, auto } = here(); return demoLog(s, auto, a); },
    async notes(q) {
      return newest(here().s.notes.values(), (n) => n.updatedAt).filter((n) => (!q.ids || q.ids.includes(n.id)) && (!q.recordId || n.recordId === q.recordId || n.linkedIds.includes(q.recordId)) && (!q.interactionId || n.interactionId === q.interactionId) && (!q.pinned || n.pinned) && (!q.userId || n.createdBy === q.userId)
        && (!q.before || n.updatedAt < q.before) && says(q.q, n.title, q.q ? called(n).text : "") && (!n.recordId || visibleRecords([n.recordId]).length)).sort((a, b) => Number(b.pinned && !!q.recordId) - Number(a.pinned && !!q.recordId)).slice(0, atMost(q)).map((n) => called(n));
    },
    async saveNote({ basedOn, newId: chosen, ...n }) {
      const { s, db } = here(), there = s.notes.get(n.id ?? chosen ?? "");
      mayEdit(s.notes, n.id, "note", (x) => !x.recordId || onRecord(x.recordId) >= 2);
      if (there && (!n.id || (basedOn && there.updatedAt !== basedOn))) throw new NoteChanged(called(there));
      if (n.recordId) db.record(n.recordId, 2);
      const was = n.id ? mentionsIn(find(s.notes, n.id, "note").body) : new Set<Id>();
      const isNew = !n.id, at = db.stamp();
      const out = put<CrmNote>(s.notes, n, () => ({ id: chosen ?? newId(), workspaceId: s.ws, recordId: null, linkedIds: [], title: "", body: [], text: "", pinned: false, interactionId: null, createdBy: s.me.id, createdAt: at, updatedAt: at }));
      side([out.recordId, ...out.linkedIds].filter((x): x is Id => !!x), "notes");
      const about = out.recordId ? s.objects.get(s.records.get(out.recordId)?.objectId ?? "") : null;
      for (const u of n.body === undefined ? [] : mentionsIn(out.body)) {
        const m = s.members.find((x) => x.id === u);
        if (was.has(u) || u === out.createdBy || u === s.me.id || !m || m.role === "guest" || (about !== null && !db.level(about, m))) continue;
        db.notice({ userId: u, kind: "mention", title: `${s.me.name} mentioned you in a note`, body: called(out, m).text.slice(0, 200), link: `/crm/notes/${out.id}` });
      }
      // (a workflow's words go anywhere: it hears only the names the whole team may know)
      if (isNew && out.recordId) db.event({ type: "note_created", recordIds: [out.recordId], data: { title: out.title, text: called(out, null).text }, actor: s.me.id, depth: 0 });
      return called(out);
    },
    async deleteNote(id) { const { s } = here(), n = drop(s.notes, id, "note", (x) => (x.recordId ? onRecord(x.recordId) >= 2 : own(x) || isAdmin()), (x) => !x.recordId || onRecord(x.recordId) > 0); if (n) side([n.recordId, ...n.linkedIds].filter((x): x is Id => !!x), "notes"); },
    async comments(recordId) { const { s, db } = here(); return !onRecord(recordId) ? [] : [...s.comments.values()].filter((c) => c.recordId === recordId && (!c.entryId || db.level(s.lists.get(s.entries.get(c.entryId)?.listId ?? "")) > 0)).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); },
    async saveComment(c) {
      const { s, db } = here(), old = c.id ? find(s.comments, c.id, "comment") : null;
      const r = db.record((old ?? c).recordId ?? "", 1);
      const entry = !old && c.entryId ? s.entries.get(c.entryId) : undefined;
      if (!old && c.entryId && (!entry || entry.recordId !== r.id || !db.level(s.lists.get(entry.listId)))) throw new CrmError("CRM_NOT_FOUND", "That entry isn't in the list any more.");
      if ((!old || c.body !== undefined) && !(c.body ?? "").trim()) throw new CrmError("CRM_REQUIRED", "Write something first.");
      if (old && c.body !== undefined && c.body !== old.body && old.createdBy !== s.me.id) throw new CrmError("CRM_FORBIDDEN", "You can only edit your own comments.");
      // each person's reactions are their own to give and take
      const mineOnly = (now: Record<string, Id[]>): Record<string, Id[]> => Object.fromEntries([...new Set([...Object.keys(old?.reactions ?? {}), ...Object.keys(now)])].flatMap((k) => { const ids = [...(old?.reactions[k] ?? []).filter((x) => x !== s.me.id), ...(now[k]?.includes(s.me.id) ? [s.me.id] : [])]; return ids.length ? [[k, ids]] : []; }));
      const out = put<CrmComment>(s.comments, { ...c, ...(c.reactions ? { reactions: mineOnly(c.reactions) } : {}), ...(old && c.body !== undefined && c.body !== old.body ? { editedAt: db.stamp() } : {}) }, () => ({ id: newId(), workspaceId: s.ws, recordId: r.id, entryId: null, threadId: null, body: "", mentions: [], reactions: {}, resolvedAt: null, createdBy: s.me.id, createdAt: db.stamp(), editedAt: null }));
      for (const u of out.mentions) if (u !== s.me.id && !old?.mentions.includes(u)) db.notice({ userId: u, kind: "mention", title: `${s.me.name} mentioned you on ${r.name}`, body: out.body.slice(0, 200), link: `${db.link(r)}/comments#${out.id}` });
      const parent = !old && out.threadId ? s.comments.get(out.threadId) : undefined;
      if (parent?.createdBy && parent.createdBy !== s.me.id && !out.mentions.includes(parent.createdBy)) db.notice({ userId: parent.createdBy, kind: "reply", title: `${s.me.name} replied on ${r.name}`, body: out.body.slice(0, 200), link: `${db.link(r)}/comments#${out.id}` });
      side([r.id], "comments");
      return out;
    },
    async deleteComment(id) {
      const { s, db } = here(), c = s.comments.get(id);
      if (!c || !onRecord(c.recordId)) return;
      void db;
      if (!own(c) && onRecord(c.recordId) < 3) throw new CrmError("CRM_FORBIDDEN", "You can't delete this comment. Ask whoever made it, or a workspace admin.");
      for (const x of [...s.comments.values()]) if (x.id === id || x.threadId === id) s.comments.delete(x.id);
      side([c.recordId], "comments");
    },
    async tasks(q) {
      const { s, db } = here(), today = db.today(), week = new Date(Date.parse(today) + 7 * 86_400_000).toISOString().slice(0, 10);
      const due = (d: string | null) => !q.due || (q.due === "none" ? !d : !!d && (q.due === "overdue" ? d < today : q.due === "today" ? d === today : d >= today && d <= week));
      // everyone on the team reads every task; what it's linked to shows only where they can open it
      return [...s.tasks.values()].filter((t) => (!q.recordId || (t.recordIds.includes(q.recordId) && onRecord(q.recordId) > 0)) && (!q.mine || t.assigneeId === s.me.id) && (q.includeDone || !t.done) && (!q.assigneeId || t.assigneeId === q.assigneeId) && (!q.ids || q.ids.includes(t.id)) && due(t.dueDate))
        .sort((a, b) => Number(a.done) - Number(b.done) || ((a.dueDate ?? "9999") < (b.dueDate ?? "9999") ? -1 : (a.dueDate ?? "9999") > (b.dueDate ?? "9999") ? 1 : a.createdAt < b.createdAt ? -1 : 1)).map((t) => ({ recurrence: "none" as const, ...t, recordIds: visibleRecords(t.recordIds) }));
    },
    async saveTask(t) {
      const { s, db } = here(), old = t.id ? find(s.tasks, t.id, "task") : null;
      if ((!old || t.title !== undefined) && !(t.title ?? "").trim()) throw new CrmError("CRM_REQUIRED", "Write what there is to do.");
      (t.recordIds ?? []).forEach((id) => db.record(id, 1));
      if (t.assigneeId && !s.members.some((m) => m.id === t.assigneeId && m.role !== "guest")) throw new CrmError("CRM_INVALID", "Give the task to a teammate in this workspace.");
      // links they can't see stay where they are
      if (old && t.recordIds) t = { ...t, recordIds: [...new Set([...t.recordIds, ...old.recordIds.filter((id) => !onRecord(id))])] };
      const next: CrmTask = { ...(old ?? { id: newId(), title: "", done: false, dueDate: null, assigneeId: s.me.id, createdBy: s.me.id, createdAt: db.stamp(), completedAt: null, projectId: "p-crm", recordIds: [], recurrence: "none" }), ...pick(t, ["id"]) };
      next.completedAt = next.done ? old?.completedAt ?? db.today() : null;
      s.tasks.set(next.id, next);
      if (next.assigneeId && next.assigneeId !== s.me.id && next.assigneeId !== old?.assigneeId) db.notice({ userId: next.assigneeId, kind: "assigned", title: `${s.me.name} gave you a task`, body: next.title, link: `/crm/tasks/${next.id}` });
      if (old && !old.done && next.done && next.recurrence && next.recurrence !== "none") {
        const today = parseLocalDay(db.today())!, dueDate = nextDueDateFrom(next.dueDate, next.recurrence, today);
        if (![...s.tasks.values()].some((x) => x.id !== next.id && !x.done && x.title === next.title && x.recurrence === next.recurrence && (x.dueDate ?? "") >= dueDate)) { const id = newId(); s.tasks.set(id, { ...next, id, done: false, completedAt: null, dueDate, createdAt: db.stamp() }); }
      }
      side([...new Set([...(old?.recordIds ?? []), ...next.recordIds])], "tasks");
      if (!old && next.recordIds.length) db.event({ type: "task_created", recordIds: next.recordIds, data: { title: next.title, due: next.dueDate }, actor: s.me.id, depth: 0 });
      return { ...next, recordIds: visibleRecords(next.recordIds) };
    },
    async deleteTask(id) { const { s } = here(), t = find(s.tasks, id, "task"); s.tasks.delete(id); if (t) side(t.recordIds, "tasks"); },
    async files(recordId) { const { s } = here(); return newest([...s.files.values()].filter((f) => f.recordId === recordId && onRecord(recordId) > 0), (f) => f.createdAt); },
    async uploadFile(recordId, file, noteId) {
      const { s, db } = here();
      db.record(recordId, 2);
      if (file.size > 25 * 1024 * 1024) throw new CrmError("CRM_LIMIT", `${file.name} is over 25 MB, the most a file can be.`);
      const id = newId(), row = { id, workspaceId: s.ws, recordId, name: file.name, path: `${s.ws}/${recordId}/${id}-${file.name}`, mime: file.type || "application/octet-stream", size: file.size, createdBy: s.me.id, createdAt: db.stamp(), noteId: noteId ?? null };
      s.files.set(id, row); s.blobs.set(id, file); side([recordId], "files");
      return row;
    },
    async fileUrl(f) { if (f.url) return f.url; const b = here().s.blobs.get(f.id) ?? new Blob([`Example file from the demo: ${f.name}`], { type: "text/plain" }); return URL.createObjectURL(b); },
    async deleteFile(id) { const { s } = here(), f = drop(s.files, id, "file", (x) => onRecord(x.recordId) >= 2, (x) => onRecord(x.recordId) > 0); if (f) s.blobs.delete(id); if (f) side([f.recordId], "files"); },
    async calls(q) { const { s } = here(); return newest([...s.calls.values()].map((c) => noted(s, c)), (c) => c.at).filter((c) => (own(c) || onAny(c.recordIds, 1)) && (!q.recordId || c.recordIds.includes(q.recordId)) && (!q.userId || c.createdBy === q.userId) && (!q.since || c.at >= q.since) && (!q.before || c.at < q.before) && (!q.ids || q.ids.includes(c.id)) && says(q.q, c.title, c.notes ?? "", c.summary, c.transcript)).slice(0, atMost(q)); },
    async saveCall(c) {
      const { s, db } = here(), old = c.id ? s.calls.get(c.id) : undefined;
      mayEdit(s.calls, c.id, "call", (x) => own(x) || onAny(x.recordIds, 2));
      (c.recordIds ?? []).forEach((id) => { if (!old?.recordIds.includes(id)) db.record(id, 2); });
      if (!old || c.title !== undefined) must(c.title, "call");
      const out = put<CrmCall>(s.calls, c, () => ({ id: newId(), workspaceId: s.ws, title: "", at: clock().toISOString(), durationMin: null, recordIds: [], interactionId: null, transcript: "", summary: "", actions: [], createdBy: s.me.id, createdAt: db.stamp() }));
      side(out.recordIds, "calls");
      return noted(s, out);
    },
    async deleteCall(id) { const { s } = here(), c = drop(s.calls, id, "call", (x) => own(x) || onAny(x.recordIds, 2), (x) => own(x) || onAny(x.recordIds, 1)); if (c) side(c.recordIds, "calls"); },

    /* ---------- personal ---------- */
    async saveFavorite(f) {
      const { s } = here(), had = [...s.favorites.values()].find((x) => x.userId === s.me.id && x.kind === f.kind && x.refId === f.refId);
      mayEdit(s.favorites, f.id, "favourite", (x) => x.userId === s.me.id);
      if (!f.id && f.kind === "record" && !onRecord(f.refId)) throw new CrmError("CRM_NOT_FOUND", "That isn't here any more.");
      return put<Favorite>(s.favorites, { ...f, id: f.id ?? had?.id }, () => ({ id: newId(), workspaceId: s.ws, userId: s.me.id, kind: f.kind ?? "record", refId: f.refId ?? "", folder: null, position: s.favorites.size }));
    },
    async deleteFavorite(id) { const { s } = here(); if (s.favorites.get(id)?.userId === s.me.id) s.favorites.delete(id); },
    async notices(q = {}) { const { s } = here(); return newest([...s.notices.values()].filter((n) => n.userId === s.me.id), (n) => n.createdAt).slice(0, q.limit ?? 100); },
    async markNoticesRead(ids) { const { s, db } = here(), at = db.stamp(); for (const n of s.notices.values()) if (n.userId === s.me.id && !n.readAt && (ids === "all" || ids.includes(n.id))) s.notices.set(n.id, { ...n, readAt: at }); },

    /* ---------- reports ---------- */
    async saveDashboard(d) { const { s } = here(); mayEdit(s.dashboards, d.id, "dashboard", (x) => shared(x) >= 2); mayShare(s.dashboards, d, shared); if (!d.id || d.name !== undefined) must(d.name, "dashboard"); const out = put<Dashboard>(s.dashboards, d.id ? d : { ...d, access: keeper(d.access) }, () => ({ id: newId(), workspaceId: s.ws, name: "", position: s.dashboards.size, access: { workspace: 2, members: {} }, createdBy: s.me.id })); schema(); return out; },
    async deleteDashboard(id) { const { s } = here(); if (!drop(s.dashboards, id, "dashboard", (x) => shared(x) === 3, (x) => shared(x) > 0)) return; for (const r of [...s.reports.values()]) if (r.dashboardId === id) s.reports.delete(r.id); schema(); },
    async reports(dashboardId) { return !shared(here().s.dashboards.get(dashboardId)) ? [] : [...here().s.reports.values()].filter((r) => r.dashboardId === dashboardId).sort((a, b) => a.layout.position - b.layout.position); },
    async saveReport(r) {
      const { s } = here();
      mayEdit(s.reports, r.id, "report", (x) => shared(s.dashboards.get(x.dashboardId)) >= 2);
      if (!r.id) { const on = shared(s.dashboards.get(r.dashboardId ?? "")); if (!on) throw new CrmError("CRM_NOT_FOUND", "That dashboard isn't here any more."); if (on < 2) throw new CrmError("CRM_FORBIDDEN", "You can see this dashboard but not change it."); }
      if (!r.id || r.name !== undefined) must(r.name, "report"); return put<Report>(s.reports, r, () => ({ id: newId(), workspaceId: s.ws, dashboardId: r.dashboardId ?? "", name: "", type: "insight", config: { source: {}, filter: null, metric: { fn: "count" }, chart: "bar" }, layout: { w: 1, h: 1, position: [...s.reports.values()].filter((x) => x.dashboardId === r.dashboardId).length } })); },
    async deleteReport(id) { const { s } = here(), on = (x: Report) => shared(s.dashboards.get(x.dashboardId)); drop(s.reports, id, "report", (x) => on(x) >= 2, (x) => on(x) > 0); },

    /* ---------- templates ---------- */
    async emailTemplates() { const { s } = here(); return [...s.emailTemplates.values()].filter((t) => t.shared || t.createdBy === s.me.id).sort((a, b) => (a.name < b.name ? -1 : 1)); },
    async saveEmailTemplate(t) { const { s, db } = here(); mayEdit(s.emailTemplates, t.id, "template", (x) => own(x) || (x.shared && isAdmin())); if (!t.id || t.name !== undefined) must(t.name, "template"); return put(s.emailTemplates, t, () => ({ id: newId(), workspaceId: s.ws, name: "", subject: "", body: "", shared: true, createdBy: s.me.id, updatedAt: db.stamp() })); },
    async deleteEmailTemplate(id) { drop(here().s.emailTemplates, id, "template", (x) => own(x) || isAdmin(), (x) => x.shared || own(x)); },
    async noteTemplates() { return [...here().s.noteTemplates.values()].sort((a, b) => (a.name < b.name ? -1 : 1)); },
    async saveNoteTemplate(t) { const { s } = here(); mayEdit(s.noteTemplates, t.id, "template", (x) => own(x) || isAdmin()); if (!t.id || t.name !== undefined) must(t.name, "template"); return put(s.noteTemplates, t, () => ({ id: newId(), workspaceId: s.ws, name: "", title: "", body: [], createdBy: s.me.id })); },
    async deleteNoteTemplate(id) { drop(here().s.noteTemplates, id, "template", (x) => own(x) || isAdmin()); },

    /* ---------- email ---------- */
    async mailAccounts() { needFunctions(); return here().s.mailAccounts; },
    async saveMailbox(m) {
      needFunctions();
      const { s, auto } = here(), account = s.mailAccounts.find((a) => a.id === m.mailAccountId), old = m.id ? s.mailboxes.get(m.id) : [...s.mailboxes.values()].find((x) => x.mailAccountId === m.mailAccountId && x.userId === s.me.id);
      if (!account) throw new CrmError("CRM_NOT_FOUND", "That mailbox isn't connected to Kanbo Mail any more. Connect it there first.");
      if (old && old.userId !== s.me.id) throw new CrmError("CRM_FORBIDDEN", "Only its owner can change this mailbox.");
      const { removeFiled, ...kept } = m;
      const out = put<CrmMailbox>(s.mailboxes, { ...kept, id: old?.id }, () => ({ id: newId(), workspaceId: s.ws, userId: s.me.id, mailAccountId: account.id, calendarId: "primary", address: account.address, share: "subject", shareWith: [], signature: "", enabled: true, lastSyncAt: clock().toISOString(), error: null, progress: 100 }));
      if (removeFiled && out.blockList?.length) {
        const kept_out = (e: string) => out.blockList!.some((b) => e.toLowerCase() === b.toLowerCase() || e.toLowerCase().endsWith(`@${b.toLowerCase()}`));
        const hit = [...s.interactions.values()].filter((i) => i.mailboxId === out.id && i.participants.some((p) => kept_out(p.email)));
        hit.forEach((i) => { s.interactions.delete(i.id); s.threads.delete(i.id); });
        auto.refreshComms(hit.flatMap((i) => i.recordIds)); side([...new Set(hit.flatMap((i) => i.recordIds))], "interactions");
      }
      schema();
      return out;
    },
    async removeMailbox(id, deleteHistory) {
      needFunctions();
      const { s, auto } = here(), box = s.mailboxes.get(id);
      if (box && box.userId !== s.me.id && !isAdmin()) throw new CrmError("CRM_FORBIDDEN", "Only its owner or an admin can take a mailbox out of the CRM.");
      s.mailboxes.delete(id);
      for (const e of [...s.enrollments.values()]) if (e.mailboxId === id) s.enrollments.set(e.id, { ...e, mailboxId: null, ...(e.status === "active" || e.status === "paused" ? { status: "exited" as const, nextAt: null, endedAt: clock().toISOString() } : {}) });
      for (const o of [...s.outbox.values()]) if (o.mailboxId === id) s.outbox.delete(o.id);
      if (deleteHistory) { const hit = [...s.interactions.values()].filter((i) => i.mailboxId === id); hit.forEach((i) => s.interactions.delete(i.id)); auto.refreshComms(hit.flatMap((i) => i.recordIds)); }
      schema();
    },
    async syncMailbox(id) { needFunctions(); const { s } = here(), was = find(s.mailboxes, id, "mailbox"); if (was.userId !== s.me.id && !isAdmin()) throw new CrmError("CRM_FORBIDDEN", "You can only check your own mailbox."); if (!was.enabled) throw new CrmError("CRM_INVALID", `${was.address} is paused. Switch it on first.`); const m = { ...was, lastSyncAt: clock().toISOString(), progress: 100, error: null }; s.mailboxes.set(id, m); schema(); return boxFor(m, s.me.id); },
    async thread(id) {
      needFunctions();
      const i = shown(find(here().s.interactions, id, "email"));
      if (i.userId !== here().s.me.id && i.share !== "full") throw new CrmError("CRM_FORBIDDEN", `${here().db.memberName(i.userId)} hasn't shared this email's text. You can ask them to.`);
      return threadOf(i);
    },
    async shareInteraction(id, share, shareWith) { needFunctions(); const { s } = here(), i = find(s.interactions, id, "email"); if (i.userId !== s.me.id) throw new CrmError("CRM_FORBIDDEN", "Only the person whose mailbox it is can share it."); if (isProtected(s, i)) throw new CrmError("CRM_INVALID", "This is with a protected address, so it can't be shared. An admin can change the list in Settings."); if ((shareWith?.length ?? 0) > 50) throw new CrmError("CRM_LIMIT", "You can share one email with up to 50 people."); if (shareWith?.some((u) => !s.members.some((m) => m.id === u && m.role !== "guest"))) throw new CrmError("CRM_INVALID", "Choose people on the team."); s.interactions.set(id, { ...i, share, ...(shareWith ? { shareWith } : {}) }); side(i.recordIds, "interactions"); },
    async requestAccess(id) { needFunctions(); const { s, db } = here(), i = find(s.interactions, id, "email"); const day = new Date(clock().getTime() - 86_400_000).toISOString(); if (isProtected(s, i)) throw new CrmError("CRM_FORBIDDEN", "This is with a protected address, so only its owner can open it."); if ([...s.notices.values()].some((n) => n.action?.kind === "email_access" && n.action.interactionId === id && n.action.userId === s.me.id && n.createdAt > day)) return; if (i.userId) db.notice({ userId: i.userId, kind: "email_request", title: `${s.me.name} asked to read an email`, link: `/crm/emails?open=${id}`, action: { kind: "email_access", interactionId: id, userId: s.me.id, state: "open" } }); },
    async sendEmail(m) { needFunctions(); return here().auto.queueEmail(m, "single"); },
    async sendMass(m, recordIds) {
      needFunctions();
      const { s, auto, db } = here();
      if (!recordIds.length) throw new CrmError("CRM_INVALID", "Choose some people first.");
      if (recordIds.length > 50) throw new CrmError("CRM_LIMIT", "One email can go to up to 50 people at a time.");
      const ready = recordIds.map((id) => { const r = db.record(id), a = db.attrsOf({ objectId: r.objectId }).find((x) => x.type === "email"); return { r, email: ((a && r.values[a.id]) as string[] | string | undefined) }; })
        .map(({ r, email }) => ({ r, email: Array.isArray(email) ? email[0] : email })).filter((x) => x.email && !s.unsubscribes.has(x.email));
      if (!ready.length) throw new CrmError("CRM_INVALID", "None of these people has an email address you can write to.");
      return ready.map(({ r, email }, i) => auto.queueEmail({ ...m, to: [email!], recordId: r.id, sendAt: m.sendAt ?? new Date(clock().getTime() + i * 800).toISOString() }, "mass"));
    },
    async outbox(q = {}) { const { s } = here(); return newest(s.outbox.values(), (o) => o.sendAt).filter((o) => mayOutbox(o) && (!q.mine || o.userId === s.me.id) && (!q.recordId || o.recordId === q.recordId) && (!q.ids || q.ids.includes(o.id))).slice(0, q.limit ?? 100); },
    async cancelEmail(id) { needFunctions(); const { s } = here(), o = sending(id); if (o.status === "cancelled") return; if (o.status !== "queued" && o.status !== "failed") throw new CrmError("CRM_INVALID", "It has already gone."); const { html: _html, attachments: _files, ...rest } = o; s.outbox.set(id, { ...rest, subject: "", body: "", status: "cancelled" }); emit({ type: "automation" }); },
    async retryEmail(id) { needFunctions(); const { s } = here(), o = sending(id); if (o.status !== "failed") throw new CrmError("CRM_INVALID", o.status === "sent" ? "It has already gone." : "Only an email that didn't go can be tried again."); if (o.userId !== s.me.id && !(o.kind === "sequence" && o.enrollmentId)) throw new CrmError("CRM_FORBIDDEN", "Only the person who wrote it can send it again."); s.outbox.set(id, { ...o, status: "queued", error: null, sendAt: clock().toISOString() }); emit({ type: "automation" }); },

    /* ---------- sequences ---------- */
    async saveSequence(q) { const { s, db } = here(); mayEdit(s.sequences, q.id, "sequence", (x) => shared(x) >= 2); mayShare(s.sequences, q, shared); if (!q.id || q.name !== undefined) must(q.name, "sequence"); const at = db.stamp(); const out = put<Sequence>(s.sequences, pick(q.id ? q : { ...q, access: keeper(q.access) }, ["published"]) as Partial<Sequence> & { id?: Id }, () => ({ id: newId(), workspaceId: s.ws, name: "", access: { workspace: 2, members: {} }, steps: [], settings: { ...DEFAULT_SEQUENCE_SETTINGS } as SequenceSettings, published: null, enabled: false, createdBy: s.me.id, createdAt: at, updatedAt: at })); schema(); return out; },
    async publishSequence(id) {
      const { s, db } = here(), q = find(s.sequences, id, "sequence");
      if (!shared(q)) throw new CrmError("CRM_NOT_FOUND", "That sequence isn't there any more.");
      if (shared(q) < 2) throw new CrmError("CRM_FORBIDDEN", "You can see this sequence but not publish it.");
      const wrong = validateSequence(q.steps, q.settings)[0];
      if (wrong) throw new CrmError("CRM_INVALID", wrong.message);
      const out: Sequence = { ...q, published: { steps: structuredClone(q.steps), settings: { ...q.settings }, version: (q.published?.version ?? 0) + 1 }, enabled: true, updatedAt: db.stamp() };
      s.sequences.set(id, out); schema();
      return out;
    },
    async deleteSequence(id) { const { s } = here(); if (!drop(s.sequences, id, "sequence", (x) => shared(x) === 3, (x) => shared(x) > 0)) return; for (const e of [...s.enrollments.values()]) if (e.sequenceId === id) s.enrollments.delete(e.id); schema(); },
    async enrollments(q) { return newest(here().s.enrollments.values(), (e) => e.createdAt).filter((e) => (!q.sequenceId || e.sequenceId === q.sequenceId) && (!q.recordId || e.recordId === q.recordId) && shared(here().s.sequences.get(e.sequenceId)) > 0 && onRecord(e.recordId) > 0); },
    async enroll(sequenceId, recordIds, mailboxId) { needFunctions(); return here().auto.enroll(sequenceId, recordIds, mailboxId); },
    async updateEnrollment(id, to) {
      needFunctions();
      const { s } = here(), e = s.enrollments.get(id), q = e && s.sequences.get(e.sequenceId), now = clock(), bad = (m: string) => new CrmError("CRM_INVALID", m);
      if (!e || !q || shared(q) < 1 || onRecord(e.recordId) < 1) throw new CrmError("CRM_NOT_FOUND", "That person isn't in the sequence any more.");
      const box = e.mailboxId ? s.mailboxes.get(e.mailboxId) : undefined;
      if (e.userId !== s.me.id && !(to !== "active" && box?.userId === s.me.id) && shared(q) < 2 && !isAdmin()) throw new CrmError("CRM_FORBIDDEN", "You can see this sequence but not change who's in it.");
      let out: Enrollment = e;
      if (to === "exited") { if (e.status === "active" || e.status === "paused") out = { ...e, status: "exited", nextAt: null, endedAt: now.toISOString() }; }
      else if (to === "paused") {
        if (e.status !== "active") throw bad("Only someone who's active can be paused.");
        out = { ...e, status: "paused", nextAt: null };
      } else if (e.status !== "active" || e.awayUntil) {      // still waiting for them to be back: "Send anyway"
        if (e.status !== "active" && e.status !== "paused" && e.status !== "failed") throw bad("They've already finished this sequence.");
        if (!q.published || !q.enabled) throw bad("This sequence is switched off. Switch it on first.");
        if (s.unsubscribes.has(e.email)) throw bad("They unsubscribed, so they can't carry on.");
        if (!box) throw bad("The mailbox this was sent from isn't in the CRM any more. Enrol them again from another one.");
        const plan = q.published, last = [...s.outbox.values()].filter((o) => o.enrollmentId === id && o.status === "sent").map((o) => o.sentAt ?? o.createdAt).sort().pop();
        const next = e.status === "failed" ? nextWindow(now, plan.settings) : nextSendTime(new Date(last ?? e.createdAt), plan.steps[e.step]?.delayDays ?? 0, plan.settings, now);
        out = { ...e, status: "active", error: null, endedAt: null, awayUntil: null, nextAt: next.toISOString(), version: plan.version };
      }
      if (out === e) return e;
      if (to !== "active") for (const [k, o] of [...s.outbox]) if (o.enrollmentId === id && o.status === "queued") s.outbox.delete(k);
      s.enrollments.set(id, out); emit({ type: "automation" });
      return out;
    },

    /* ---------- workflows ---------- */
    async saveWorkflow({ basedOn, ...w }) { const { s, db } = here(); mayEdit(s.workflows, w.id, "workflow", (x) => workflowLevel(s, db, x) >= 2); const kept = w.id ? s.workflows.get(w.id) : undefined; if (kept && basedOn && kept.updatedAt !== basedOn) throw new WorkflowChanged({ ...kept }); if (kept && Object.keys(w).length === 1) return { ...kept }; mayShare(s.workflows, w, (x) => workflowLevel(s, db, x)); if (!w.id || w.name !== undefined) must(w.name, "workflow"); const at = db.stamp(); const out = put<Workflow>(s.workflows, pick(w.id ? w : { ...w, access: keeper(w.access) }, ["published", "version"]) as Partial<Workflow> & { id?: Id }, () => ({ id: newId(), workspaceId: s.ws, name: "", description: "", draft: { trigger: { type: "manual", config: {} }, first: null, blocks: {} } as WorkflowGraph, published: null, version: 0, enabled: false, alertOnFailure: true, createdBy: s.me.id, createdAt: at, updatedAt: at })); schema(); return out; },
    async publishWorkflow(id) {
      const { s, db } = here(), w = mayFlow(id, 1);
      if (workflowLevel(s, db, w) < 2) throw new CrmError("CRM_FORBIDDEN", "You can see this workflow but not publish it.");
      const wrong = validateGraph(w.draft, { attributes: [...s.attributes.values()], objects: [...s.objects.values()], lists: [...s.lists.values()], sequences: [...s.sequences.values()], mailboxes: [...s.mailboxes.values()], members: s.members, projects: demoProjects(s) })[0];
      if (wrong) throw new CrmError("CRM_INVALID", wrong.message);
      const out: Workflow = { ...w, published: structuredClone(w.draft), version: w.version + 1, enabled: true, updatedAt: db.stamp() };
      s.workflows.set(id, out); keepVersion(s, out, s.me.id); schema();
      return out;
    },
    async deleteWorkflow(id) { const { s, db } = here(); if (!drop(s.workflows, id, "workflow", (x) => workflowLevel(s, db, x) === 3, (x) => workflowLevel(s, db, x) > 0)) return; wave3State(s).versions.delete(id); s.hooks.delete(id); for (const r of [...s.runs.values()]) if (r.workflowId === id) s.runs.delete(r.id); schema(); },
    async runs(workflowId, limit = 50) { const { s, db } = here(), w = s.workflows.get(workflowId); if (!w || !workflowLevel(s, db, w)) return []; return newest([...here().s.runs.values()].filter((r) => r.workflowId === workflowId), (r) => r.startedAt).slice(0, limit); },
    async seesRuns() { const { s, db } = here(); return [...s.objects.values(), ...s.lists.values()].every((x) => db.level(x) > 0); },
    async runWorkflow(id, on) {
      needFunctions();
      const { s, db, auto } = here(), w = mayFlow(id, 1);
      if (!w.published) throw new CrmError("CRM_INVALID", `Publish ${w.name} before running it.`);
      if (!w.enabled) throw new CrmError("CRM_INVALID", `${w.name} is paused. Turn it on, then run it.`);
      const said = checkAnswers(questionsOf(w.published), on.answers, s.members.filter((m) => m.role !== "guest"));
      if (!said.ok) throw new CrmError("CRM_INVALID", said.error);
      const base = { at: clock().toISOString(), actor: { id: s.me.id, name: s.me.name, email: s.me.email }, depth: 0, answers: said.answers };
      const type = w.published.trigger.type, config = w.published.trigger.config as { objectId?: Id; listId?: Id }, chosen = (on.entryIds?.length ?? 0) + (on.recordIds?.length ?? 0);
      if (chosen > 250) throw new CrmError("CRM_LIMIT", "Run it on up to 250 at a time.");
      // it writes as Kanbo, so running it on a record takes the right to change that record
      for (const e of on.entryIds ?? []) {
        const x = find(s.entries, e, "list entry"), l = find(s.lists, x.listId, "list");
        db.record(x.recordId, 2);
        if (db.level(l) < 2) throw new CrmError("CRM_FORBIDDEN", "You can see this list but not change it, so you can't run a workflow on it.");
        if (config.listId && x.listId !== config.listId) throw new CrmError("CRM_INVALID", "This workflow is for another list.");
      }
      for (const r of on.recordIds ?? []) { const x = db.record(r, 2); if (config.objectId && x.objectId !== config.objectId) throw new CrmError("CRM_INVALID", "This workflow is for another kind of record."); }
      if (!chosen && !["manual", "schedule", "webhook"].includes(type)) throw new CrmError("CRM_INVALID", "Choose what to run it on.");
      const triggers: Record<string, unknown>[] = [
        ...(on.entryIds ?? []).flatMap((e) => { const x = s.entries.get(e), r = x && s.records.get(x.recordId); return x && r ? [{ ...base, entry: entryRef(x, r.name), record: recordRef(r) }] : []; }),
        ...(on.recordIds ?? []).flatMap((r) => { const x = s.records.get(r); return x ? [{ ...base, record: recordRef(x) }] : []; }),
      ];
      if (!triggers.length && !on.entryIds?.length && !on.recordIds?.length) triggers.push(base);
      for (const t of triggers) void auto.start(w, t);
      return { started: triggers.length };
    },
    async cancelRun(id) { needFunctions(); const { s, auto } = here(), r = find(s.runs, id, "run"); mayFlow(r.workflowId, 2); if (!r.finishedAt) s.runs.set(id, { ...r, status: "cancelled", resumeAt: null, waitingFor: null, finishedAt: clock().toISOString() }); auto.closeQuestion(id, "cancelled"); emit({ type: "automation" }); },
    async runsGoing(workflowId) { needFunctions(); mayFlow(workflowId, 2); return [...here().s.runs.values()].filter((r) => r.workflowId === workflowId && !r.finishedAt).length; },
    async cancelRuns(workflowId) {
      needFunctions(); mayFlow(workflowId, 2);
      const { s, auto } = here(), going = [...s.runs.values()].filter((r) => r.workflowId === workflowId && !r.finishedAt);
      for (const r of going) { s.runs.set(r.id, { ...r, status: "cancelled", resumeAt: null, waitingFor: null, finishedAt: clock().toISOString() }); auto.closeQuestion(r.id, "cancelled"); }
      emit({ type: "automation" });
      return going.length;
    },
    async webhookUrl(id, rotate) { needFunctions(); const { s } = here(); mayFlow(id, 2); if (rotate || !s.hooks.has(id)) s.hooks.set(id, newId().replace(/-/g, "")); return `https://demo.kanbo.example/functions/v1/crm/hook/${s.hooks.get(id)!}`; },

    /* ---------- AI and enrichment ---------- */
    async summarizeRecord(id, refresh) { needFunctions(); const { s, auto, db } = here(), r = db.record(id), had = s.summaries.get(id); if (had && !refresh) return had; const out = { text: auto.summary(r), at: clock().toISOString() }; s.summaries.set(id, out); return out; },
    async fillAttribute(attributeId, targets) {
      needFunctions();
      const { s, db, auto } = here(), a = find(s.attributes, attributeId, "attribute");
      let done = 0, failed = 0;
      for (const t of targets) try {
        const r = db.record(t.recordId, 2), v = auto.aiValue(a, r);
        if (a.listId) { const e = t.entryId ?? [...s.entries.values()].find((x) => x.listId === a.listId && x.recordId === r.id)?.id; if (!e) throw new CrmError("CRM_NOT_FOUND", "Not in the list."); db.saveEntries(a.listId, [{ id: e, values: { [a.id]: v } }], "ai"); }
        else db.saveRecords(r.objectId, [{ id: r.id, values: { [a.id]: v } }], "ai");
        done++;
      } catch { failed++; }
      return { done, failed };
    },
    async enrich(ids) { needFunctions(); return here().auto.enrich(ids); },
    async draftEmail(q) { needFunctions(); return here().auto.draftEmail(q); },
    async summarizeCall(id, templateId) { needFunctions(); const { s, auto } = here(), c = find(s.calls, id, "call"), template = templateId ? wave3State(s).callTemplates.get(templateId) : undefined; mayEdit(s.calls, id, "call", (x) => own(x) || onAny(x.recordIds, 2)); if (templateId && !template) throw new CrmError("CRM_NOT_FOUND", "That template isn't there any more."); const out = { ...c, ...auto.summarizeCall(c, template) }; s.calls.set(id, out); side(c.recordIds, "calls"); return out; },
    async ask(messages, opts) { needFunctions(); return here().auto.ask(messages, opts?.context ?? null); },
  };

  /** as the outbox's policy has it: the sender's, their own mailbox's, and one shared with them in full while it waits */
  function mayOutbox(o: OutboxItem): boolean { const { s } = here(), b = s.mailboxes.get(o.mailboxId), me = s.me.id; return o.userId === me || b?.userId === me || (["queued", "sending", "failed"].includes(o.status) && !!b?.shareWith.includes(me)); }
  function sending(id: Id): OutboxItem { const { s } = here(), o = s.outbox.get(id); if (!o) throw new CrmError("CRM_NOT_FOUND", "That email isn't in the outbox any more."); if (o.userId !== s.me.id && !isAdmin() && s.mailboxes.get(o.mailboxId)?.userId !== s.me.id) throw new CrmError("CRM_FORBIDDEN", "Only the person sending it can change it."); return o; }
  function mayFlow(id: Id, level: 1 | 2 | 3): Workflow {
    const { s, db } = here(), w = s.workflows.get(id), mine = w ? workflowLevel(s, db, w) : 0;
    if (!w || !mine) throw new CrmError("CRM_NOT_FOUND", "That workflow isn't there any more, or isn't shared with you.");
    if (mine < level) throw new CrmError("CRM_FORBIDDEN", level === 3 ? "Only people with full access to this workflow can do that." : "You can see this workflow but not change it.");
    return w;
  }
  function addView(s: Space, of: { objectId?: Id; listId?: Id }, name: string, kind: CrmView["kind"], config: ViewConfig, position: number): void {
    const id = newId();
    s.views.set(id, { id, workspaceId: s.ws, objectId: of.objectId ?? null, listId: of.listId ?? null, name, kind, config, position, personal: false, createdBy: s.me.id });
  }
  function dropList(s: Space, id: Id): void {
    s.lists.delete(id);
    for (const m of [s.entries, s.attributes, s.views] as Map<Id, { listId?: Id | null }>[]) for (const [k, v] of m) if (v.listId === id) m.delete(k);
    for (const [k, f] of s.favorites) if (f.kind === "list" && f.refId === id) s.favorites.delete(k);
  }
  /* every call takes a beat, and tests can hold one back or make it fail */
  const gates = new Map<string, { wait?: Promise<void>; error?: Error; reached?: () => void }[]>();
  const gate = (m: string, g: { wait?: Promise<void>; error?: Error; reached?: () => void }) => { gates.set(m, [...(gates.get(m) ?? []), g]); };
  const lost = () => new CrmError("UNKNOWN", "That didn't save. Try again.");
  const backend = { kind: "demo" } as Record<string, unknown>;
  for (const name of Object.keys(impl) as (keyof CrmBackend)[]) {
    if (name === "kind") continue;
    if (name === "subscribe") { backend[name] = impl.subscribe; continue; }
    const fn = impl[name] as (...a: unknown[]) => Promise<unknown>;
    backend[name] = async (...args: unknown[]) => {
      const g = gates.get(name)?.shift();
      if (latency) await new Promise((r) => setTimeout(r, latency));
      g?.reached?.();
      if (g?.wait) await g.wait;
      if (g?.error) throw g.error;
      return fn(...args);
    };
  }
  return Object.defineProperty(Object.assign(backend, {
    bootSync,
    failNext: (m: string, error: Error = lost()) => gate(m, { error }),
    hold: (m: string) => {
      let release!: () => void, fail!: (e: Error) => void, reached!: () => void;
      const wait = new Promise<void>((ok, no) => { release = ok; fail = no; });
      wait.catch(() => {});
      const there = new Promise<void>((ok) => { reached = ok; });
      gate(m, { wait, reached });
      return { release, fail: (e: Error = lost()) => fail(e), reached: there };
    },
    tick: async (aheadMs = 0) => { const at = new Date(clock().getTime() + aheadMs); await here().auto.work(at); workCampaigns(here().s, at); },
    emitLive: (e: LiveEvent) => emit(e),
    opened: () => [...spaces.values()],
    recordByName: (name: string) => { const r = [...here().s.records.values()].find((x) => x.name === name); if (!r) throw new Error(`No demo record called “${name}”.`); return r; },
  }), "space", { get: () => here().s, enumerable: true }) as unknown as DemoBackend;
}
