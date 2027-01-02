/* ============================================================
   KANBO CRM — the store. No React in here: store.tsx subscribes.

   Everything answers at once. A change is laid over the rows on
   screen (layer.ts), saved behind, and lifted off again with a toast
   if the save fails. Saves to the same record go one after another,
   in the order they were made; saves to different records don't wait
   for each other. Realtime events land underneath, so they can't
   touch a cell that's still being saved.
   ============================================================ */
import type {
  Attribute, Change, CrmEntry, CrmList, CrmObject, CrmRecord, CrmTask, CrmView, Favorite, Id, IsoTime, Level, Member, Row, Source, Value, Values,
} from "../../../supabase/functions/_shared/crm/types";
import type { EvalCtx as FullCtx } from "../../../supabase/functions/_shared/crm/evalTypes";
import { addMove } from "../../../supabase/functions/_shared/crm/time";
import { loadAppearance } from "../../lib/appearance";
import { isNative } from "../../lib/native";
import type { Read } from "../../lib/pullToRefresh";
import { pushUndo, undoPlace } from "../../lib/undoStack";
import type { Crm, CrmActions, EvalCtx, LoadState, OneChange, Src } from "../contracts";
import { CrmError, CrmShut, newUuid, notInCopy, type Boot, type CrmBackend, type EntryPatch, type LiveEvent, type RecordPatch } from "./backend";
import type { Closing, LostCell } from "./closing";
import { copyShown, copyUp, isChange } from "./copy";
import { Layer } from "./layer";
import { fromBoth, holdsSeveral, onto } from "./several";

export interface Notify {
  error(message: string): void;
  success(message: string): void;
  /** neither good news nor bad */
  note?(message: string): void;
  action(message: string, label: string, run: () => void, opts?: { ms?: number; onExpire?: () => void; key?: string; place?: number }): void;
}
export type EngineStatus = { state: "loading" } | { state: "ready" } | { state: "error"; error: CrmError };
export interface RowsSnapshot { rows: Row[]; state: LoadState; loaded: number; retry(): void }
/** evalCtx() for working something out over many rows, keeping note of what was looked up. `state()`, asked afterwards: "loading" while some of it (linked
 *  records, tasks, lists, a status's past) is still on its way, so the answer is only part of one; "error" when it didn't come. */
export interface Lookups { base: EvalCtx; ctx: EvalCtx; state(): LoadState; retry(): void }
export interface RecordSnapshot { record: CrmRecord | undefined; state: LoadState; /** no answer came: whether it's there, nobody can say */ unsure?: boolean }
export interface SideSnapshot<T = unknown> { data: T | undefined; state: LoadState; error: string | null }
export interface SideWatch { recordId?: Id; what?: string }
/** Backends may take a third argument: told when the live connection came back after a gap (reads everything again). */
export interface LiveOptions { onReconnect?: () => void }
type LiveBackend = Omit<CrmBackend, "subscribe"> & { subscribe(ws: Id, cb: (e: LiveEvent) => void, opts?: LiveOptions): () => void };

/** What evalCtx() gives beyond the contract: the engine uses it where it's there (_shared/crm/evalTypes.ts). */
export type CtxExtras = Required<Pick<FullCtx, "stageTime" | "listName" | "members" | "findRecord" | "closed">>;

/** The most rows one save may carry (crm_save_records). Longer saves go in pieces, in order. */
export const SAVE_CHUNK = 500;
const IDS_CHUNK = 100;
/** How many of those are asked for at once: Kanbo itself shares the database's connections. */
const ID_LANES = 4;
/** A list missing more records than this reads its object's own pages (1,000 at a time) instead of asking by id. So does a filter, sort or sum that looks up more. */
const BY_ID_MOST = 2000;
/** Back after this long away, everything is read again. */
export const AWAY_MS = 5 * 60_000;
/** Back after this long, only how it's set up is. */
export const LOOK_AGAIN_MS = 60_000;
const SIDE_FRESH_MS = 15_000;
const MAX_SIDES = 300;
const CELL_UNDO_MS = 60_000;
/** With a table of more than this many rows on the screen, what arrives is shown together: this long apart, then twice as long each time, up to the
 *  most. Whatever is worked out over the table goes through all of it again. */
const MANY_ROWS = 2000, BEAT_MS = 250, BEAT_MOST_MS = 2000;

/** Writes that change the model: a screen calling them on crm.backend directly still gets the model read again. */
const MODEL_WRITES = new Set<string>([
  "saveObject", "deleteObject", "saveAttribute", "deleteAttribute", "reorderAttributes", "saveList", "duplicateList", "deleteList", "saveView", "deleteView",
  "saveRule", "deleteRule", "saveSettings", "saveFavorite", "deleteFavorite", "saveDashboard", "deleteDashboard", "saveSequence", "publishSequence", "deleteSequence",
  "saveWorkflow", "publishWorkflow", "deleteWorkflow", "saveMailbox", "removeMailbox", "syncMailbox",
  "markNoticesUnread", "deleteNotices", "answerNotice", "restoreVersion", "handOver", "forgetPerson", "olderEmail",
] satisfies (keyof CrmBackend)[]);

const noop = () => {};
const isNew = (r: { id?: Id; create?: boolean }) => !r.id || !!r.create;
/** Everything new gets its id here, once: a save that's tried again is the same record, never a second one. */
const named = <T extends { id?: Id; create?: boolean }>(rows: T[]): T[] => (rows.some((r) => !r.id) ? rows.map((r) => (r.id ? r : { ...r, id: newUuid(), create: true })) : rows);
/** The caller may ignore a failure (it's been told in a toast): `void act.setValue(…)` mustn't raise "unhandled rejection". */
const quietly = <T,>(p: Promise<T>): Promise<T> => { p.catch(noop); return p; };
const chunk = <T,>(xs: T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A name or a place is the same one whatever order its parts are in: the database keeps them in its own. */
const partsOf = (v: Value | null | undefined): unknown => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).filter(([, x]) => x != null && x !== "").sort(([a], [b]) => (a < b ? -1 : 1)) : v);
const idsOf = (v: unknown): Id[] => (Array.isArray(v) ? (v as Id[]) : typeof v === "string" && v ? [v] : []);
const isTemp = (id: Id) => id.startsWith("tmp-");
/** What a look that found nothing gives back: no rows, no words, no counts, or no. */
const isNothing = (v: unknown): boolean => v === "" || v === false || (Array.isArray(v) ? !v.length : !!v && Object.getPrototypeOf(v) === Object.prototype && !Object.keys(v).length);
/** A relationship to things that are all switched off. "Nobody sees it in the CRM" goes for the links to it too, so everything does without it as it
 *  does without an archived attribute, and has it back when they're switched on again. */
const switchedOff = (a: Attribute, object: (id: Id) => CrmObject | undefined): boolean => a.type === "record" && !!a.config.objects?.length && a.config.objects.every((id) => object(id)?.enabled === false);

export function toCrmError(e: unknown): CrmError {
  if (e instanceof CrmError) return e;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return new CrmError("OFFLINE", "You're offline. Check your connection and try again.");
  return new CrmError("UNKNOWN", "Something went wrong and that wasn't saved. Try again.");
}

interface Table { key: string; kind: "object" | "list"; id: Id; state: LoadState; loading: Promise<Read> | null; /** something changed while it was loading: once more when it's done */ again?: boolean; ids: Set<Id>; order: Id[]; pos: Map<Id, number> | null; rows: Row[]; full: boolean; dirty: Set<Id>; snap: RowsSnapshot | null; retry: () => void }
/** How a read went, from its error: nothing answered, or Kanbo did and something went wrong there. */
const unread = (e: unknown): Read => (toCrmError(e).code === "OFFLINE" ? false : "partly");
/** …and of several together: the worst of them. */
const worst = (all: Read[]): Read => ([false, "late", "partly"] as const).find((r) => all.includes(r)) ?? true;
interface Side { key: string; data: unknown; has: boolean; error: string | null; snap: SideSnapshot; subs: Map<() => void, SideWatch | undefined>; load: (b: CrmBackend) => Promise<unknown>; seq: number; busy: boolean; at: number; timer: ReturnType<typeof setTimeout> | null; used: number }
type Move = Pick<Change, "at" | "old" | "new">;
interface History { attr: Attribute; state: LoadState; seq?: number; /** read at least once, so what's missing is really missing */ known?: true; rows: Map<Id, Move[]>; /** moves seen here while it's being read: the answer may be from before them */ since?: [Id, Move][] }
interface WaitingDelete { kind: "record" | "entry"; listId: Id | null; ids: Id[] }
type LeftDelete = WaitingDelete & { at: number };
/** (lib/crmLocal.ts keeps this one through a sign-out: it's ids alone, under the person whose deletes they are) */
const leftKey = (ws: Id, me: Id) => `kanbo-crm-deletes:${ws}:${me}`;
/** A save on its way: what it's for (an object, or a list), its rows (a new one is to be made under `as`), and what's sent, once each id is one the database knows. */
interface Unanswered { kind: "record" | "entry"; of: Id; source?: Source; rows: { id: Id; temp: boolean; as?: Id }[]; send(settled: (id: Id) => Id): (RecordPatch & EntryPatch)[] }
/** Deletes a closed tab didn't get to send are sent within a day; after that nobody expects them. */
const LEFT_MS = 24 * 3_600_000;
/** What one save adds to and takes from the other side of its links, where that side holds several. */
type FarSums = Map<string, { far: Id; inv: Id; off: Set<Id>; on: Set<Id> }>;
type Saved = CrmRecord | CrmEntry;
/** A cell that wasn't taken back, because somebody has changed it since. */
interface LeftAlone { attr: Attribute; recordId: Id; entryId: Id | null }
/** A change on its way back: what the database wrote for it (null while it's still being saved), and what has to be left alone. */
interface TakingBack { wrote: Saved[] | null; saving: Promise<Saved[]>; left: LeftAlone[] }
const failed = (p: Promise<unknown>): Promise<boolean> => p.then(() => false, () => true);
/** What's needed to try a save again: its rows, what each held when it was made (in the database, and on the screen; null for a new one and for a move, which
 *  go again whole), and this person's own saves that were on their way by then, or hadn't got there as far as anyone here knew (it may be only the answer
 *  that was lost): what those left in a cell isn't somebody else's. */
interface Attempt { kind: "record" | "entry"; of: Id; rows: (RecordPatch & EntryPatch)[]; held: (Values[] | null)[]; before: Unanswered[]; lost: Attempt[] }
/** A change that didn't get there. `cells`: those not saved again since. `dropped`: nothing of it was left to offer on return (its first message may still be up). */
interface Unsaved { cells: Set<string>; tried: Attempt | null; again: (rows: (RecordPatch & EntryPatch)[]) => void; dropped?: boolean }
/** One save's worth of records: what lies over the screen while it's on its way. */
interface RecordOp { op: number; objectId: Id; rows: { id: Id; temp: boolean; /** the id a new one is made under */ as?: Id; values: Values; from?: Values; logoUrl?: string | null }[]; touched: Set<Id>; waits: Id[] }

export class CrmEngine {
  private keys = new Map<string, Set<() => void>>();
  private depth = 0;
  private pendingKeys = new Set<string>();
  private _status: EngineStatus = { state: "loading" };
  private boot: Boot | null = null;
  private _crm: Crm | null = null;
  private records: Layer<CrmRecord>;
  private entries: Layer<CrmEntry>;
  private tables = new Map<string, Table>();
  /** record → its entries in the lists loaded so far */
  private entriesByRecord = new Map<Id, Set<Id>>();
  private recordRows = new Map<Id, Row>();
  private entryRows = new Map<Id, Row>();
  /** ids that lead to another: a record made here had one until it was saved, one that was merged away has the kept one's. Both keep working */
  private alias = new Map<Id, Id>();
  /** the other way round: the ids that lead to this one */
  private tempOf = new Map<Id, Id[]>();
  /** of those, the ones that were merged: records of their own once, so what's asked of them isn't always meant for the one that was kept */
  private merged = new Set<Id>();
  /** records that weren't there, asked whether they were merged; true once that's been answered */
  private traced = new Map<Id, boolean>();
  private tails = new Map<Id, Promise<unknown>>();
  private opSeq = 0;
  private wanted = new Set<Id>();
  private asked = new Set<Id>();
  private absent = new Set<Id>();
  private wantTimer: Promise<void> | null = null;
  /** what filters, sorts and sums have looked up that isn't here: about to be asked for, and how many of each object there have been */
  private sought: Id[] = [];
  private lookedUp = new Map<Id, number>();
  /** asked for and not answered yet: ids of records, and of statuses (for their past), "tasks" and "lists". And the ones no answer came for */
  private coming = new Set<string>();
  private noAnswer = new Set<string>();
  private listsDue = new Set<Id>();
  private listsRead = false;
  /** what's here already and the screen hears of at the next beat */
  private due = new Set<string>();
  private beat: { at: number; ms: number; timer: ReturnType<typeof setTimeout> | null } = { at: 0, ms: BEAT_MS, timer: null };
  private recSnaps = new Map<Id, RecordSnapshot>();
  private entrySnaps = new Map<Id, { entries: CrmEntry[]; state: LoadState }>();
  private entriesAsked = new Map<Id, LoadState>();
  private sides = new Map<string, Side>();
  // what filters, sorts and formulas have looked up: a change to one of these means working them out again
  private ctx: EvalCtx | null = null;
  private ctxAt = 0;
  private linked = new Set<Id>();
  private linksMoved = false;
  /** linked records as they're shown now, by the id they were looked up with */
  private found = new Map<Id, CrmRecord>();
  private histories = new Map<Id, History>();
  private tasks: { state: LoadState | "stale"; byRecord: Map<Id, CrmTask[]> } | null = null;
  private listsLoaded = false;
  private pendingDeletes = new Set<() => Promise<void>>();
  /** every delete asked for that the database hasn't answered yet, still behind its Undo or on its way */
  private deletes = new Set<WaitingDelete>();
  /** every change to a record or a place in a list that the database hasn't answered yet, in the order they were made */
  private unanswered = new Set<Unanswered>();
  private inFlight = new Set<Promise<unknown>>();
  private unsubscribe: (() => void) | null = null;
  private schemaTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private hiddenAt = 0;
  private modelSeq = 0;
  private stopped = false;
  /** a page of rows read for the first time is being put down: nothing changed, it only got here */
  private landing = false;
  private idLanes = 0;
  private idQueue: (() => void)[] = [];
  readonly backend: CrmBackend;

  /** Whether the team's CRM has closed while it's open here (0069: closing.ts). */
  closing?: Closing;
  private raw: CrmBackend;

  constructor(readonly workspaceId: Id, backend: CrmBackend, private notify: Notify, boot?: Boot) {
    const raw = this.raw = this.heard(backend);
    this.records = this.recordLayer();
    this.entries = this.entryLayer();
    this.backend = this.watched(raw);
    if (boot) this.setBoot(boot);
  }

  /* ============================== subscriptions ============================== */
  private on(key: string, cb: () => void): () => void {
    let set = this.keys.get(key);
    if (!set) this.keys.set(key, set = new Set());
    set.add(cb);
    return () => { set!.delete(cb); if (!set!.size && this.keys.get(key) === set) this.keys.delete(key); };
  }
  /** Changes inside `fn` reach the screen together. */
  private tx<T>(fn: () => T): T {
    this.depth++;
    try { return fn(); } finally {
      if (--this.depth === 0) this.flushKeys();
    }
  }
  /** tx, for what this person has just done: a table that goes by it (a linked record's name, the lists something is in) shows it now, not at the next beat */
  private mine<T>(fn: () => T): T { return this.tx(() => { try { return fn(); } finally { if (this.linksMoved) this.tell(); } }); }
  /** tx, for rows that are only being read */
  private land(fn: () => void): void { const was = this.landing; this.landing = true; try { this.tx(fn); } finally { this.landing = was; } }
  /** tx, for what comes in a stream: with a big table on the screen it's told of at the next beat, with whatever else has come by then. So one of
   *  50,000 isn't sorted 50 times on its way in, nor once for each company its filter goes by. Whoever draws sooner sees it as it is. */
  private later(fn: () => void, now = false): void {
    const told = this.pendingKeys;
    this.pendingKeys = this.due; this.depth++;
    try { fn(); } finally { this.depth--; this.pendingKeys = told; }
    this.tellSoon(now);
  }
  private tellSoon(now = false): void {
    const b = this.beat;
    if (!this.due.size && !this.linksMoved) return;
    if (![...this.tables.values()].some((t) => t.ids.size > MANY_ROWS && this.keys.has(t.key))) { this.tell(); return; }
    const wait = now ? 0 : b.at + b.ms - Date.now();
    if (wait <= 0) this.getReady(); else b.timer ??= setTimeout(this.getReady, wait);
  }
  /** Its rows are put in order first and the screen is told straight after, so that neither holds things up for long. */
  private getReady = (): void => {
    const b = this.beat, since = Date.now() - b.at;
    if (b.timer) clearTimeout(b.timer);
    b.ms = since > b.ms * 2 ? BEAT_MS : Math.min(b.ms * 2, BEAT_MOST_MS); // (quiet for a while: this is something new)
    b.at += since;
    for (const t of this.tables.values()) if (t.full && this.keys.has(t.key)) this.buildRows(t);
    b.timer = setTimeout(this.tell, 0);
  };
  private tell = (): void => {
    if (this.beat.timer) { clearTimeout(this.beat.timer); this.beat.timer = null; }
    if (this.linksMoved) { this.linksMoved = false; for (const t of this.tables.values()) { t.snap = null; this.due.add(t.key); } }
    const due = [...this.due]; this.due.clear();
    this.tx(() => due.forEach((k) => this.pendingKeys.add(k)));
  };
  /** Something a filter, a sort or a sum looked up has come, or changed: whoever draws next works it out again, and every table does at the next beat. */
  private relink(): void { this.linksMoved = true; this.ctx = null; }
  private emit(key: string): void { this.pendingKeys.add(key); if (this.depth === 0) this.flushKeys(); }
  private flushKeys(): void {
    if (this.linksMoved) this.tellSoon();
    const keys = [...this.pendingKeys];
    this.pendingKeys.clear();
    const cbs = new Set<() => void>();
    for (const k of keys) this.keys.get(k)?.forEach((cb) => cbs.add(cb));
    cbs.forEach((cb) => cb());
  }

  onStatus = (cb: () => void): (() => void) => this.on("status", cb);
  status = (): EngineStatus => this._status;
  onModel = (cb: () => void): (() => void) => this.on("model", cb);
  crm = (): Crm => { if (!this._crm) throw new Error("The CRM hasn't loaded yet."); return this._crm; };

  /* ============================== start, stop, and coming back ============================== */
  start(): void {
    if (this.unsubscribe) return;
    this.stopped = false;
    if (!this.boot) void this.reloadModel(); else this.sendLeftDeletes();
    this.unsubscribe = (this.raw as LiveBackend).subscribe(this.workspaceId, this.receive, { onReconnect: this.resyncNow });
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.resyncNow);
      window.addEventListener("pagehide", this.leaving);
      document.addEventListener("visibilitychange", this.visibility);
    }
  }
  stop(): void {
    this.stopped = true;
    this.commitDeletes();
    this.unsubscribe?.(); this.unsubscribe = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.leaving);
      window.removeEventListener("online", this.resyncNow);
      document.removeEventListener("visibilitychange", this.visibility);
    }
    if (this.schemaTimer) { clearTimeout(this.schemaTimer); this.schemaTimer = null; }
    for (const t of this.staleTimers.values()) clearTimeout(t);
    this.staleTimers.clear();
    for (const s of this.sides.values()) if (s.timer) { clearTimeout(s.timer); s.timer = null; }
  }
  /** Leaving with an Undo still on offer: what was deleted stays deleted. */
  private commitDeletes = () => { for (const commit of [...this.pendingDeletes]) void commit().catch(noop); };
  /** The tab is closing, and it won't wait for an ordinary request. What the database hasn't confirmed deleting is written
   *  down, sent in a way that outlives the page where the backend can, and sent again at the next opening if it never got
   *  there. (Not only what's behind an Undo: the toast hears the page close first, and sends those the ordinary way.) */
  private leaving = () => {
    this.sendUnanswered();
    const waiting = [...this.deletes].map((d) => ({ ...d, ids: this.own(d.ids).filter((id) => !isTemp(id)) })).filter((d) => d.ids.length);
    if (waiting.length) {
      const at = Date.now();
      this.leftDeletes((had) => [...had, ...waiting.map((d) => ({ ...d, at }))]);
      for (const d of waiting) this.raw.deleteOnLeave?.(d.kind, d.listId, d.ids);
    }
    this.commitDeletes();
  };
  /** What was being saved goes once more, the same way. One request for each object or list and each record in it once, with the last that
   *  was said of it: two of them could arrive in either order. (Arriving twice does no harm: what's there already isn't a change.) */
  private sendUnanswered(): void {
    if (!this.raw.saveOnLeave || !this.unanswered.size) return;
    const made = new Map([...this.unanswered].flatMap((s) => s.rows.flatMap((r) => (r.temp && r.as ? [[r.id, r.as] as const] : []))));
    const sets = new Map<string, { save: Unanswered; rows: Map<Id, RecordPatch & EntryPatch> }>();
    for (const save of this.unanswered) {
      const key = `${save.kind}:${save.of}:${save.source ?? ""}`, { rows } = sets.get(key) ?? { rows: new Map<Id, RecordPatch & EntryPatch>() };
      sets.set(key, { save, rows });
      let sent: (RecordPatch & EntryPatch)[];
      try { sent = save.send((id) => made.get(this.real(id)) ?? this.settled(id)); } catch { continue; } // about something that was never made
      for (const r of sent) {
        const had = rows.get(r.id!), one: RecordPatch & EntryPatch = { ...had, ...r, ...(had ? { values: { ...had.values, ...r.values } } : {}) };
        if (one.create) delete one.from; else if (had?.from) one.from = { ...had.from, ...r.from, ...Object.fromEntries(Object.entries(had.from).filter(([k]) => r.values && k in r.values).map(([k, f]) => [k, fromBoth(f, had.values?.[k], r.from?.[k], r.values[k])])) };
        rows.set(r.id!, one);
      }
    }
    for (const { save, rows } of sets.values()) for (const part of chunk([...rows.values()], SAVE_CHUNK)) this.raw.saveOnLeave(save.kind, save.of, part, save.source);
  }
  private leftDeletes(change: (had: LeftDelete[]) => LeftDelete[]): void {
    if (!this.boot) return;
    const key = leftKey(this.workspaceId, this.boot.me.id);
    try {
      const raw = localStorage.getItem(key), kept = JSON.parse(raw ?? "[]") as LeftDelete[];
      const next = change(Array.isArray(kept) ? kept.filter((d) => Array.isArray(d?.ids)) : []);
      if (next.length) localStorage.setItem(key, JSON.stringify(next)); else if (raw !== null) localStorage.removeItem(key);
    } catch { /* storage blocked: the request sent as the page went is all there is */ }
  }
  private sendLeftDeletes(): void {
    const left: LeftDelete[] = [];
    this.leftDeletes((had) => { left.push(...had.filter((d) => Date.now() - d.at < LEFT_MS)); return left; });
    for (const d of left) void quietly(this.removeNow(d.kind, d.listId, d.ids));
  }
  private resyncNow = () => { this.resync(); void this.offerUnsaved(); };
  private visibility = () => {
    if (document.visibilityState === "hidden") { this.hiddenAt = Date.now(); return; }
    const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
    // (after a shorter while only how it's set up is read, and with it what's theirs to see: a browser lets a hidden tab's connection sleep)
    if (away >= AWAY_MS) this.resync(); else if (away >= LOOK_AGAIN_MS) void this.reloadModel();
    this.hiddenAt = 0;
  };

  /** Read everything on screen again: after a dropped connection, or a long time in another tab. What's there stays until
   *  the new answers arrive, and changes still being saved stay on top. */
  resync(): void { void this.readAll(); }
  /** …and when somebody asks for it, by pulling the page down. True: Kanbo has answered all of it. */
  async refresh(): Promise<Read> {
    const how = await this.readAll();
    return how !== false && copyUp() ? (copyShown() === null ? "late" : false) : how;    // (what the phone has is no answer)
  }
  private reads = new Map<string, { last: Promise<Read>; told: Promise<Read>; tell: ((how: Read) => void)[] }>();
  /** A read that's begun again before it was answered is as good as the one that came after it. Whoever asked first is told first: what they do next may build on it. */
  private noteRead(key: string, p: Promise<Read>): Promise<Read> {
    const tell = this.reads.get(key)?.tell ?? [], told = new Promise<Read>((done) => { tell.push(done); });
    this.reads.set(key, { last: p, told, tell });
    // (an answer nobody could make sense of is told too: a pulled-down page would wait for ever)
    void p.catch((e: unknown): Read => unread(e)).then((how) => { if (this.reads.get(key)?.last !== p) return; this.reads.delete(key); for (const done of tell) done(how); });
    return told;
  }
  private async readAll(): Promise<Read> {
    if (this._status.state !== "ready") return this.reloadModel();
    // (they're writing, and the team's CRM may have closed while they were away: then everything would be read as empty, and their words go with it)
    if (this.closing && await this.closing.closed()) return "partly";
    const going: Promise<Read>[] = [this.reloadModel()];
    this.absent.clear(); this.asked.clear(); this.traced.clear();
    if (this.noAnswer.size) this.lookUpAgain();
    // (one that's still loading may have read its first pages before the gap: it goes again when it's done)
    for (const t of this.tables.values()) if (t.loading || t.state !== "loading") going.push(this.loadTable(t, true).then((how) => t.loading ?? how));
    for (const h of [...this.histories.values()]) { this.loadHistory(h.attr); going.push(this.reads.get(`h:${h.attr.id}`)?.told ?? Promise.resolve<Read>(true)); }
    if (this.tasks) going.push(this.loadTasks());
    if (this.listsLoaded) going.push(this.loadLists());
    // the lists a record is in: those on screen now, the rest when they're next looked at
    for (const id of [...this.entriesAsked.keys()]) { this.entriesAsked.delete(id); if (this.keys.has(`er:${id}`)) { this.wantEntriesOf(id); const p = this.reads.get(`er:${id}`)?.told; if (p) going.push(p); } }
    going.push(this.lookAgain());
    for (const s of this.sides.values()) { s.at = 0; if (s.subs.size) going.push(this.runSide(s)); }
    const how = worst(await Promise.all(going));
    return how === true && this.noAnswer.size ? "partly" : how;      // (what a filter or a column looks up, and couldn't)
  }
  /** Records seen on their own or through links, whose object isn't loaded as a table: the ones on screen are read again. */
  private lookAgain(): Promise<Read> { return this.fetchRecords([...this.recSnaps.keys()].map((id) => this.real(id)).filter((id) => !isTemp(id) && this.keys.has(`r:${id}`))); }

  /* ============================== the model ============================== */
  /** True: there was an answer. */
  reloadModel(): Promise<Read> { return this.noteRead("model", this.readModel()); }
  private async readModel(): Promise<Read> {
    if (this.stopped) return false; // they've moved to another workspace: this one is over
    const seq = ++this.modelSeq, began = ++this.clock, had = new Set(this.boot?.workflows.map((w) => w.id));
    if (this._status.state === "error") { this._status = { state: "loading" }; this.emit("status"); }
    try {
      const boot = await this.raw.boot(this.workspaceId);
      if (seq !== this.modelSeq || this.stopped) return true;
      // (a workflow somebody saved while this was being read is here already)
      const flows = new Map(this.boot?.workflows.map((w) => [w.id, w]));
      const made = [...flows.values()].filter((w) => !had.has(w.id) && !boot.workflows.some((x) => x.id === w.id));
      // …and so is a star put on or taken off since it was asked for, and what was read of the notices
      for (const [k, x] of this.stars) if (x.at < began) this.stars.delete(k);
      const sure = this.unreadSure > began && !!this.boot;
      this.setBoot({ ...boot, workflows: [...made, ...boot.workflows.map((w) => { const h = flows.get(w.id); return h && h.updatedAt > w.updatedAt ? h : w; })],
        favorites: [...this.stars.values()].reduce((all, x) => starred(all, x), boot.favorites), unread: sure ? this.boot!.unread : boot.unread });
      if (!sure && this.unreadMoved > began) this.scheduleModel(250); // (was it counted in this answer or not? the next one knows)
      return true;
    } catch (e) {
      const error = toCrmError(e);
      if (seq !== this.modelSeq || this.stopped || (this.boot && error.code !== "CRM_FORBIDDEN")) return unread(error); // what's on screen still stands
      if (this.boot && this.closing && (await this.closing.stays() || seq !== this.modelSeq || this.stopped)) return unread(error);
      const lost = !!this.boot;
      this._status = { state: "error", error };
      this.emit("status");
      if (lost) this.forgetAll();
      return unread(error);
    }
  }
  private clock = 0;
  /** What was last done with each star, and when: no end to it while it's being saved. */
  private stars = new Map<string, Star>();
  /** When the unread count last moved here, and when it was last said outright rather than counted up or down. */
  private unreadMoved = 0;
  private unreadSure = 0;
  private setUnread(n: number, sure: boolean): void { this.unreadMoved = ++this.clock; if (sure) this.unreadSure = this.clock; this.patchBoot({ unread: n }); }
  /** Taken out of the workspace, or made a guest, while it was open: nothing of it stays. */
  private forgetAll(): void {
    this.boot = null; this._crm = null; this.ctx = null;
    this.records = this.recordLayer(); this.entries = this.entryLayer();
    for (const t of this.staleTimers.values()) clearTimeout(t);
    for (const s of this.sides.values()) { s.seq++; if (s.timer) clearTimeout(s.timer); }
    for (const m of [this.tables, this.staleTimers, this.sides, this.entriesByRecord, this.recordRows, this.entryRows, this.recSnaps, this.entrySnaps, this.entriesAsked, this.histories, this.found, this.lookedUp]) m.clear();
    for (const s of [this.wanted, this.asked, this.absent, this.traced, this.linked, this.pendingDeletes, this.deletes, this.coming, this.noAnswer]) s.clear();
    this.stars.clear(); this.tasks = null; this.listsLoaded = this.listsRead = this.linksMoved = false; this.sought = []; this.due.clear();
  }
  private recordLayer(): Layer<CrmRecord> { return new Layer<CrmRecord>((id, before, after) => this.recordShown(id, before, after), (before, after) => this.learnHistory(before, after, null), () => ++this.clock); }
  private entryLayer(): Layer<CrmEntry> { return new Layer<CrmEntry>((id, before, after) => this.entryShown(id, before, after), (before, after) => this.learnHistory(before, after, after.listId), () => ++this.clock); }

  private setBoot(came: Boot): void {
    // in the phone app: no Campaigns (that's work for a large screen), and the AI only after their yes
    const next = isNative() ? { ...came, campaigns: false, aiThere: came.ai, ai: came.ai && loadAppearance().ai !== false } : came, prev = this.boot;
    // parts that didn't change keep their identity
    const boot = { ...next };
    let changed = !prev;
    if (prev) for (const k of Object.keys(next) as (keyof Boot)[]) {
      if (same(prev[k], next[k])) (boot as Record<string, unknown>)[k] = prev[k]; else changed = true;
    }
    this.tx(() => {
      if (changed) {
        this.boot = boot; this._crm = this.buildCrm(boot);
        // (a notice, a star or a workflow being edited is nothing to a filter: a big table isn't worked out again for each)
        if (!prev || (["me", "members", "objects", "attributes", "lists", "settings"] as const).some((k) => boot[k] !== prev[k])) this.ctx = null;
        for (const t of [...this.tables.values()]) {
          const there = t.kind === "object" ? boot.objects.some((o) => o.id === t.id) : boot.lists.some((l) => l.id === t.id);
          if (!there) { this.tables.delete(t.key); this.pendingKeys.add(t.key); }
          else { t.snap = null; this.pendingKeys.add(t.key); }
        }
        if (prev) this.shut(prev, boot);
        this.emit("model");
        // an object they've been given: what "wasn't there" a moment ago may be now
        if (prev && boot.objects.some((o) => !prev.objects.some((p) => p.id === o.id))) { this.absent.clear(); this.asked.clear(); this.traced.clear(); this.lookAgain(); }
      }
      if (this._status.state !== "ready") { this._status = { state: "ready" }; this.emit("status"); }
    });
    if (!prev && this.unsubscribe) this.sendLeftDeletes();
  }
  /** An object or a list was deleted, or isn't theirs to open any more: what was read of it goes from the screen, wherever it was linked. */
  private shut(prev: Boot, next: Boot): void {
    const lost = (had: { id: Id }[], has: { id: Id }[]) => { const still = new Set(has.map((x) => x.id)); return new Set(had.filter((x) => !still.has(x.id)).map((x) => x.id)); };
    const objects = lost(prev.objects, next.objects), lists = lost(prev.lists, next.lists);
    if (!objects.size && !lists.size) return;
    // what was worked out from them (a report, a page's emails and files) is asked for again where it's on screen, and forgotten where it isn't
    for (const s of [...this.sides.values()]) if (s.subs.size) this.runSide(s, true); else { if (s.timer) clearTimeout(s.timer); s.seq++; this.sides.delete(s.key); }
    if (lists.size) for (const id of [...this.entries.baseIds()]) if (lists.has(this.entries.server(id)!.listId)) this.entries.drop(id, false);
    if (!objects.size) return;
    for (const id of [...this.records.baseIds()]) if (objects.has(this.records.server(id)!.objectId)) { this.dropRecord(id, false); this.absent.add(id); this.emit(`r:${id}`); }
  }
  private patchBoot(p: Partial<Boot>): void { if (this.boot) this.setBoot({ ...this.boot, ...p }); }

  private buildCrm(boot: Boot): Crm {
    const byPosition = <T extends { position: number }>(xs: T[]) => [...xs].sort((a, b) => a.position - b.position);
    const objects = byPosition(boot.objects), lists = byPosition(boot.lists), views = byPosition(boot.views);
    const objectById = new Map(objects.map((o) => [o.id, o])), objectBySlug = new Map(objects.map((o) => [o.slug, o]));
    const listById = new Map(lists.map((l) => [l.id, l])), attrById = new Map(boot.attributes.map((a) => [a.id, a]));
    const memberById = new Map(boot.members.map((m) => [m.id, m]));
    const attrs = new Map<string, Attribute[]>(), viewsFor = new Map<string, CrmView[]>();
    // a relationship is there while something it can lead to is: with all of that switched off, or not this person's to open, there's nothing to show,
    // count, link or ask for, on any page, table, form or picker. (`attributes` and `attr` still have it, for settings.)
    const leads = (a: Attribute) => a.type !== "record" || !a.config.objects?.length || a.config.objects.some((id) => objectById.get(id)?.enabled);
    for (const a of byPosition(boot.attributes)) if (!a.archived && leads(a)) push(attrs, a.listId ?? a.objectId ?? "", a);
    for (const v of views) if (!v.personal || v.createdBy === boot.me.id) push(viewsFor, v.listId ?? v.objectId ?? "", v);
    const isAdmin = boot.me.role === "owner" || boot.me.role === "admin";
    const levelOf = (thing: CrmObject | CrmList | undefined): Level => {
      if (isAdmin) return 3;
      if (!thing || boot.me.role === "guest") return 0;
      return Math.max(thing.access?.workspace ?? 0, thing.access?.members?.[boot.me.id] ?? 0) as Level;
    };
    const none: never[] = [];
    return {
      ...boot, objects, lists, views,
      backend: this.backend, isAdmin,
      object: (k) => objectById.get(k) ?? objectBySlug.get(k),
      list: (id) => listById.get(id),
      attr: (id) => attrById.get(id),
      attrsOf: (src) => {
        const s = src as { objectId?: Id; listId?: Id };
        const own = s.objectId ? attrs.get(s.objectId) : undefined, list = s.listId ? attrs.get(s.listId) : undefined;
        return own && list ? [...own, ...list] : own ?? list ?? none;
      },
      viewsOf: (src) => viewsFor.get(src.listId ?? src.objectId ?? "") ?? none,
      member: (id) => (id ? memberById.get(id) : undefined),
      level: (src) => levelOf(src.listId ? listById.get(src.listId) : src.objectId ? objectById.get(src.objectId) : undefined),
      peek: (id) => this.peek(id),
      evalCtx: () => this.evalCtx(),
      act: this.act,
    };
  }

  /** Everything that's asked, by this or by a screen: what's refused may be refused because the team's CRM has closed since. */
  private heard(raw: CrmBackend): CrmBackend {
    const fns = new Map<string, unknown>();
    return new Proxy(raw, {
      get: (target, key) => {
        const v = Reflect.get(target, key) as unknown;
        // (an opening that's refused has a page of its own, and what's sent as the page goes isn't answered)
        if (typeof v !== "function" || typeof key !== "string" || ["boot", "subscribe", "deleteOnLeave", "saveOnLeave"].includes(key)) return v;
        const had = fns.get(key);
        if (had) return had;
        const change = isChange(key), f = (...args: unknown[]) => {
          // (nothing would come back of it but emptiness, and what's on the screen has to stay)
          const shut = change ? null : this.closing?.shut();
          if (shut) return Promise.reject(shut);
          const since = Date.now(), call = (Reflect.get(target, key) as (...a: unknown[]) => unknown).apply(target, args);
          return call instanceof Promise && this.closing ? call.then((v: unknown) => (!change && isNothing(v) ? this.believed(v, since) : v), (e: unknown) => this.why(e, change)) : call;
        };
        fns.set(key, f);
        return f;
      },
    });
  }
  private async believed(nothing: unknown, since: number): Promise<unknown> { const shut = await this.closing?.empty(since); if (shut) throw shut; return nothing; }
  private async why(e: unknown, change: boolean): Promise<never> { throw e instanceof CrmError && this.closing ? await this.closing.refused(e, change) : e; }
  /** Values that were refused because of it have gone from where they were typed: the page shows them. */
  private lostTo(e: CrmError, kind: "record" | "entry", of: Id, rows: (RecordPatch & EntryPatch)[]): void {
    if (!(e instanceof CrmShut) || !this.closing) return;
    const now = new Date().toISOString(), none = { workspaceId: this.workspaceId, values: {}, createdAt: now, createdBy: this.boot?.me.id ?? null, updatedAt: now };
    const record = (id: Id | undefined, objectId: Id, values: Values): CrmRecord => (id && this.peek(id)) || { ...none, id: id ?? "", objectId, name: this.displayName(this.attrsFor(objectId), values, ""), comms: null, logoUrl: null, createdSource: "person" };
    this.closing.lost(rows.flatMap((r) => {
      const values = r.values ?? {}, entry = kind === "entry" && r.id ? this.entries.get(this.real(r.id)) : undefined;
      const rec = kind === "record" ? record(r.id, of, values) : record(r.recordId ?? entry?.recordId, this._crm?.list(of)?.objectId ?? "", {});
      const row: Row = kind === "record" ? { record: { ...rec, values: { ...rec.values, ...this.over(rec.values, r) } }, entry: null }
        : { record: rec, entry: { ...none, id: r.id ?? "", listId: of, recordId: rec.id, position: 0, ...entry, values: { ...entry?.values, ...this.over(entry?.values ?? {}, r) } } };
      return Object.keys(values).map((attributeId): LostCell => ({ attributeId, row }));
    }));
  }
  /** crm.backend: the backend, plus the little that has to follow from a direct call. */
  private watched(raw: CrmBackend): CrmBackend {
    const fns = new Map<string, unknown>();
    return new Proxy(raw, {
      get: (target, key) => {
        const v = Reflect.get(target, key) as unknown;
        if (typeof v !== "function" || typeof key !== "string") return v;
        const had = fns.get(key);
        if (had) return had;
        const f = (...given: unknown[]) => {
          // what was begun on a record before it was merged (a note, a comment, a file) is about the one that was kept; a delete never is
          const args = this.merged.size && key !== "deleteRecords" && key !== "mergedInto" ? given.map((x) => this.asKept(x)) : given;
          const call = (Reflect.get(target, key) as (...a: unknown[]) => unknown).apply(target, args);
          if (!(call instanceof Promise)) return call;
          return call.then((r) => { this.afterDirect(key, args, r); return r; });
        };
        fns.set(key, f);
        return f;
      },
    });
  }
  private afterDirect(key: string, args: unknown[], result: unknown): void {
    // (saving a sequence or a workflow with only its id is looking at what's there, which their editors do before every save)
    if ((key === "saveSequence" || key === "saveWorkflow") && Object.keys((args[0] as object | undefined) ?? {}).join() === "id") return;
    if (MODEL_WRITES.has(key)) {
      this.scheduleModel(0);
      // called by another attribute from now on: every record of it has a new name
      const o = key === "saveObject" ? (args[0] as Partial<CrmObject>) : null;
      if (o?.id && o.nameAttribute !== undefined) this.refreshTableSoon(`o:${o.id}`);
      if (key === "deleteAttribute") for (const x of this.boot?.objects ?? []) if (x.nameAttribute === args[0]) this.refreshTableSoon(`o:${x.id}`);
      return;
    }
    if (key === "markNoticesRead" && this.boot) {
      const ids = args[0];
      this.setUnread(ids === "all" ? 0 : Math.max(0, this.boot.unread - (ids as Id[]).length), ids === "all");
      this.touchSides(null, "notices");
    } else if (key === "saveRecords") {
      const r = result as { saved: CrmRecord[]; related: CrmRecord[] };
      this.tx(() => { r.saved.forEach((x) => this.records.put(x, true)); r.related.forEach((x) => this.records.put(x)); });
    } else if (key === "saveEntries") {
      this.tx(() => (result as CrmEntry[]).forEach((x) => this.entries.put(x, true)));
    } else if (key === "upsertRecords") {
      this.refreshTableSoon(`o:${args[0] as Id}`);
    } else if (key === "deleteRecords") {
      this.tx(() => (args[0] as Id[]).forEach((id) => this.deleted(id)));
    } else if (key === "deleteEntries") {
      this.tx(() => (args[0] as Id[]).forEach((id) => this.entries.drop(id)));
    } else if (key === "recordsById" || key === "search") {
      this.land(() => (result as CrmRecord[]).forEach((x) => this.records.put(x)));      // (read, not changed: nobody's history has to be asked for again)
    }
  }
  private scheduleModel(ms: number): void {
    if (this.stopped) return;
    if (this.schemaTimer) clearTimeout(this.schemaTimer);
    this.schemaTimer = setTimeout(() => { this.schemaTimer = null; void this.reloadModel(); }, ms);
  }
  private refreshTableSoon(key: string): void {
    const t = this.tables.get(key);
    if (!t) return;
    clearTimeout(this.staleTimers.get(key));
    this.staleTimers.set(key, setTimeout(() => { this.staleTimers.delete(key); void this.loadTable(t, true); }, 800));
  }

  /* ============================== rows ============================== */
  onRows(key: string, cb: () => void): () => void {
    const off = this.on(key, cb);
    this.ensureTable(key);
    return off;
  }
  rows(key: string): RowsSnapshot {
    const t = this.tables.get(key) ?? this.table(key);
    if (t.snap && !t.full && !t.dirty.size) return t.snap;
    this.buildRows(t);
    return t.snap = { rows: t.rows, state: t.state, loaded: t.rows.length, retry: t.retry };
  }
  onRow(list: boolean, id: Id, cb: () => void): () => void {
    if (!list) return this.onRecord(id, cb);
    const offs = [this.on(`e:${id}`, cb)];
    const e = this.entries.get(id);
    if (e) offs.push(this.on(`r:${e.recordId}`, cb));
    return () => offs.forEach((f) => f());
  }
  row(list: boolean, id: Id): Row | undefined { return list ? this.entryRow(id) : this.recordRow(this.real(id)); }

  private table(key: string): Table {
    const t: Table = {
      key, kind: key.startsWith("l:") ? "list" : "object", id: key.slice(2), state: "loading", loading: null,
      ids: new Set(), order: [], pos: new Map(), rows: [], full: true, dirty: new Set(), snap: null, retry: () => { void this.loadTable(t); },
    };
    // what's already here from links, search or realtime (a list's entries come with their records)
    if (t.kind === "object") { for (const id of this.records.baseIds()) if (this.records.get(id)?.objectId === t.id) t.ids.add(id); }
    else for (const id of this.entries.baseIds()) if (this.entries.get(id)?.listId === t.id) t.ids.add(id);
    this.tables.set(key, t);
    return t;
  }
  private ensureTable(key: string): void {
    const t = this.tables.get(key) ?? this.table(key);
    if (t.state === "loading" && !t.loading) void this.loadTable(t);
  }
  /** Loads (or reads again, `quiet`: with what's there staying up). Rows stream in as pages arrive. */
  private loadTable(t: Table, quiet = false): Promise<Read> {
    if (t.loading) { if (quiet) t.again = true; return t.loading; }
    if (!quiet) { t.state = "loading"; t.snap = null; this.emit(t.key); }
    const run = async (): Promise<Read> => {
      let how: Read = true;
      const seen = new Set<Id>();
      // rows made while the pages were on their way aren't "missing" from them
      const before = new Set([...t.ids].filter((id) => !isTemp(id)));
      // (not what went since another table began to be read: that one's pages may still have it)
      const began = ++this.clock;
      this.tableReads.add(began);
      if (quiet) (t.kind === "object" ? this.records : this.entries).forgive(Math.min(...this.tableReads));
      // (nothing of it on the screen yet: at once)
      const land = (put: () => void) => this.later(() => this.land(() => { put(); if (!quiet) this.markFull(t); }), !quiet && !t.rows.length);
      t.again = false;
      try {
        if (t.kind === "object") {
          const page = (rows: CrmRecord[]) => land(() => { for (const r of rows) { seen.add(r.id); this.records.put(r); } });
          page(await this.raw.records(t.id, page));
        } else {
          const waits: Promise<Read>[] = [], left = new Set<Id>(), objectId = this.boot?.lists.find((l) => l.id === t.id)?.objectId;
          let byId = 0;
          const missingOf = (ids: Iterable<Id>) => [...new Set(ids)].filter((id) => !this.records.server(id) && !this.asked.has(id));
          const page = (rows: CrmEntry[]) => {
            land(() => { for (const r of rows) { seen.add(r.id); this.entries.put(r); } });
            const missing = missingOf(rows.map((r) => r.recordId)).filter((id) => !left.has(id));
            if (objectId && byId + missing.length > BY_ID_MOST) {
              const o = this.tables.get(`o:${objectId}`) ?? this.table(`o:${objectId}`);
              if (!left.size) waits.push(this.loadTable(o, o.state === "ready"));
              missing.forEach((id) => left.add(id));
            } else if (missing.length) { byId += missing.length; waits.push(this.fetchRecords(missing)); }
          };
          page(await this.raw.entries(t.id, page));
          how = worst(await Promise.all(waits));
          if (left.size) how = worst([how, await this.fetchRecords(missingOf(left))]); // made since, or its pages didn't come
        }
        this.later(() => {
          const gone = [...before].filter((id) => !seen.has(id));
          if (t.kind === "object") this.wentAway(gone, false); else for (const id of gone) this.entries.drop(id, false);
          t.state = "ready"; this.markFull(t);
        }, true);
      } catch (e) {
        this.tableReads.delete(began); t.loading = null;
        if (quiet && t.state === "ready") {
          // (what changed meanwhile asked for a reading of its own, and this one wasn't it)
          if (t.again && !this.stopped && this.tables.get(t.key) === t) void this.loadTable(t, true);
          return unread(e);
        }
        t.state = "error"; t.snap = null; this.emit(t.key);
        console.warn("[crm] rows didn't load", toCrmError(e).code);
        return unread(e);
      }
      this.tableReads.delete(began);
      t.loading = null;
      if (t.again && !this.stopped && this.tables.get(t.key) === t) void this.loadTable(t, true);
      return how;
    };
    return t.loading = run();
  }
  /** When each reading of a table that's still under way began. */
  private tableReads = new Set<number>();
  private markFull(t: Table): void { t.full = true; t.snap = null; this.emit(t.key); }

  private recordRow(id: Id): Row | undefined {
    const record = this.records.get(id);
    if (!record) return undefined;
    const had = this.recordRows.get(id);
    if (had && had.record === record) return had;
    const row = { record, entry: null };
    this.recordRows.set(id, row);
    return row;
  }
  private entryRow(id: Id): Row | undefined {
    const entry = this.entries.get(id), record = entry && this.records.get(this.real(entry.recordId));
    if (!entry || !record) return undefined;
    const had = this.entryRows.get(id);
    if (had && had.record === record && had.entry === entry) return had;
    const row = { record, entry };
    this.entryRows.set(id, row);
    return row;
  }
  private buildRows(t: Table): void {
    const rowOf = (id: Id) => (t.kind === "object" ? this.recordRow(id) : this.entryRow(id));
    if (!t.full) {
      // one row changed: a new array with that row swapped, everyone else as they were
      const rows = t.rows.slice();
      for (const id of t.dirty) {
        const at = (t.pos ??= new Map(t.rows.map((r, i) => [t.kind === "object" ? r.record.id : r.entry!.id, i]))).get(id), row = rowOf(id);
        if (at === undefined || !row) { t.full = true; break; }
        if (t.kind === "list" && row.entry!.position !== t.rows[at]!.entry!.position) { t.full = true; break; }
        rows[at] = row;
      }
      if (!t.full) { t.rows = rows; t.dirty.clear(); return; }
    }
    const rows: Row[] = [];
    for (const id of t.ids) { const r = rowOf(id); if (r) rows.push(r); }
    if (t.kind === "object") rows.sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : a.record.createdAt > b.record.createdAt ? -1 : a.record.id < b.record.id ? -1 : 1));
    else rows.sort((a, b) => a.entry!.position - b.entry!.position || (a.entry!.createdAt < b.entry!.createdAt ? 1 : a.entry!.createdAt > b.entry!.createdAt ? -1 : a.entry!.id < b.entry!.id ? -1 : 1));
    t.rows = rows; t.pos = null;
    t.full = false; t.dirty.clear();
  }
  private touchRow(key: string, id: Id, membership: boolean): void {
    const t = this.tables.get(key);
    if (!t) return;
    if (membership) t.full = true; else t.dirty.add(id);
    t.snap = null;
    this.emit(key);
  }

  private recordShown(id: Id, before: CrmRecord | undefined, after: CrmRecord | undefined): void {
    this.tx(() => {
      const objectId = (after ?? before)!.objectId, came = !before || !after;
      const t = this.tables.get(`o:${objectId}`);
      if (t && after) t.ids.add(id);
      this.touchRow(`o:${objectId}`, id, came);
      if (!after) this.recordRows.delete(id);
      for (const eid of this.entriesByRecord.get(id) ?? []) {
        const e = this.entries.get(eid);
        if (e) this.touchRow(`l:${e.listId}`, eid, came);
      }
      if (this.linked.has(id)) { this.relink(); this.found.clear(); }
      if (after) { this.absent.delete(id); this.traced.delete(id); this.settle([id]); }
      this.emit(`r:${id}`);
      for (const tmp of this.tempOf.get(id) ?? []) this.emit(`r:${tmp}`);
      if (!this.landing) this.touchSides([id], "changes");
      if (before && after) {
        // an email or meeting was filed on it: those aren't in the live feed themselves
        if (!same(before.comms, after.comms)) this.touchSides([id], "interactions");
      }
    });
  }
  private entryShown(id: Id, before: CrmEntry | undefined, after: CrmEntry | undefined): void {
    this.tx(() => {
      const e = (after ?? before)!, came = !before || !after;
      const t = this.tables.get(`l:${e.listId}`);
      if (t && after) t.ids.add(id);
      // (its record was merged into another: it's that one's place in the list now, and doesn't go when the first one does)
      if (before && before.recordId !== e.recordId) { this.entriesByRecord.get(before.recordId)?.delete(id); this.entrySnaps.delete(before.recordId); this.emit(`er:${before.recordId}`); }
      const mine = this.entriesByRecord.get(e.recordId) ?? new Set<Id>();
      if (after) mine.add(id); else mine.delete(id);
      this.entriesByRecord.set(e.recordId, mine);
      if (!after) this.entryRows.delete(id);
      this.touchRow(`l:${e.listId}`, id, came);
      if (came && this.listsLoaded) this.relink();
      this.entrySnaps.delete(e.recordId);
      this.emit(`e:${id}`); this.emit(`er:${e.recordId}`);
      if (!this.landing) this.touchSides([e.recordId], "changes");
    });
  }
  private dropRecord(id: Id, forGood = true): void {
    // (its places in lists aren't gone for good until we hear so: after a merge they're the other one's)
    for (const eid of [...(this.entriesByRecord.get(id) ?? [])]) this.entries.drop(eid, false);
    this.records.drop(id, forGood);
  }
  /** We deleted it: no need to wonder whether it was merged. */
  private deleted(id: Id): void { this.traced.set(id, true); this.dropRecord(id); }

  /* ============================== records that were merged ============================== */
  /** One id leads to another from here on, and so does every id that led to it. */
  private leads(from: Id, to: Id): void {
    if (from === to || this.alias.get(from) === to) return;
    for (const id of [from, ...(this.tempOf.get(from) ?? [])]) { this.alias.set(id, to); push(this.tempOf, to, id); }
    this.tempOf.delete(from);
  }
  /** One record is part of another now: whatever was showing it, or was begun on it, goes on with the one that was kept. */
  private mergedAway(old: Id, kept: Id): void {
    const places = this.entriesByRecord.get(old);
    [old, ...(this.tempOf.get(old) ?? [])].forEach((id) => this.merged.add(id));
    this.leads(old, kept);
    this.records.drop(old);
    if (places?.size) {
      this.entriesByRecord.set(kept, new Set([...(this.entriesByRecord.get(kept) ?? []), ...places]));
      for (const eid of places) { const e = this.entries.get(eid); if (e) this.touchRow(`l:${e.listId}`, eid, true); }
    }
    this.entriesByRecord.delete(old);
    for (const id of this.tempOf.get(kept) ?? []) { this.recSnaps.delete(id); this.emit(`r:${id}`); }
    for (const id of [old, kept]) { this.entrySnaps.delete(id); this.emit(`er:${id}`); }
    this.entriesAsked.delete(kept);
    if (this.keys.has(`er:${kept}`) || this.keys.has(`er:${old}`)) this.wantEntriesOf(kept);
    this.sidesOver(old, kept);
    for (const what of ["changes", "notes", "comments", "tasks", "files", "calls", "interactions"]) this.touchSides([kept], what);
  }
  /** What had been read around the one that went (its notes, comments, tasks) is the kept one's now. Shown at once, so that a note somebody is
   *  writing on it stays open, and read again as soon as it's looked at. */
  private sidesOver(old: Id, kept: Id): void {
    for (const s of [...this.sides.values()]) {
      if (!s.has || !s.key.includes(old)) continue;
      const to = this.sideOf(s.key.split(old).join(kept)), has = (l: unknown): l is { id: unknown }[] => Array.isArray(l) && l.every((x) => !!x && typeof x === "object" && "id" in x);
      if (to.has && has(to.data) && has(s.data)) { const seen = new Set(to.data.map((x) => x.id)); to.data = [...to.data, ...s.data.filter((x) => !seen.has(x.id))]; }
      else if (!to.has) to.data = s.data;
      to.has = true; to.at = 0; to.snap = { data: to.data, state: "ready", error: null };
      this.emitSide(to);
    }
  }
  /** Records that aren't there: were they merged? The ones that were lead to the record that was kept from now on, wherever their id is still
   *  held (an address, a link in a note, a page that's open). If the server can't say, they're simply gone. */
  private async trace(ids: Id[]): Promise<void> {
    ids.forEach((id) => { if (!this.traced.has(id)) this.traced.set(id, false); });
    const into: [Id, Id][] = [], rows: CrmRecord[] = [];
    try {
      for (const part of chunk(ids, SAVE_CHUNK)) into.push(...Object.entries(await this.raw.mergedInto(part)));
      const far = [...new Set(into.map(([, kept]) => this.real(kept)))].filter((id) => !this.records.server(id));
      for (const part of chunk(far, IDS_CHUNK)) rows.push(...await this.raw.recordsById(part));
    } catch { /* asked again when the connection's back */ }
    this.land(() => {
      ids.forEach((id) => this.traced.set(id, true));
      rows.forEach((r) => this.records.put(r));
      for (const [id, kept] of into) if (this.records.server(this.real(kept))) this.mergedAway(id, this.real(kept));
    });
  }
  /** Somebody deleted these, or merged them. What nobody has open just goes. What somebody has open stays up for the moment it takes to ask, so
   *  that it turns into the record that was kept, and what they were writing on it isn't lost. */
  private wentAway(ids: Id[], forGood = true): void {
    const open = new Set(ids.filter((id) => this.records.server(id) && [id, ...(this.tempOf.get(id) ?? [])].some((x) => this.keys.has(`r:${x}`))));
    for (const id of ids) if (!open.has(id)) this.dropRecord(id, forGood);
    if (open.size) void this.trace([...open]).then(() => this.tx(() => open.forEach((id) => { if (!this.merged.has(id)) { this.dropRecord(id, forGood); this.absent.add(id); this.emit(`r:${id}`); } })));
  }
  /** What a call on a record that has been merged is about now: the one that was kept. */
  private asKept(x: unknown): unknown {
    if (typeof x === "string") return this.merged.has(x) ? this.real(x) : x;
    if (Array.isArray(x)) {
      const now = x.map((v) => this.asKept(v));
      return now.some((v, i) => v !== x[i]) ? now.filter((v, i) => typeof v !== "string" || now.indexOf(v) === i) : x;
    }
    if (!x || Object.getPrototypeOf(x) !== Object.prototype) return x;
    const had = Object.entries(x), now = had.map(([k, v]) => [k, this.asKept(v)] as const);
    return now.some(([, v], i) => v !== had[i]![1]) ? Object.fromEntries(now) : x;
  }
  /** What there is to delete: what these lead to now, and never the record one of them was merged into. */
  private own(ids: Id[]): Id[] { return ids.filter((id) => !this.merged.has(id)).map((id) => this.real(id)); }

  /* ============================== single records ============================== */
  private real(id: Id): Id { return this.alias.get(id) ?? id; }
  peek(id: Id): CrmRecord | undefined { return this.records.get(this.real(id)); }
  onRecord(id: Id, cb: () => void): () => void {
    const a = this.on(`r:${id}`, cb), r = this.real(id), b = r !== id ? this.on(`r:${r}`, cb) : noop;
    return () => { a(); b(); };
  }
  recordState(id: Id): RecordSnapshot {
    const record = this.peek(id), rid = this.real(id);
    // (one that went while we were here may have been merged: it's looked into before it's said to be gone)
    const gone = this.absent.has(rid) || (this.records.isGone(rid) && (isTemp(rid) || !!this.traced.get(rid))) || !!this.records.server(rid);
    const state: LoadState = record ? "ready" : gone ? "error" : "loading", unsure = state === "error" && this.noAnswer.has(rid);
    const had = this.recSnaps.get(id);
    if (had && had.record === record && had.state === state && !!had.unsure === unsure) return had;
    const snap: RecordSnapshot = unsure ? { record, state, unsure } : { record, state };
    this.recSnaps.set(id, snap);
    return snap;
  }
  /** No answer came for it: ask once more. */
  lookFor(id: Id): void { const r = this.real(id); this.tx(() => { this.absent.delete(r); this.noAnswer.delete(r); this.emit(`r:${r}`); }); this.want([r]); }
  /** These records are needed: fetch the ones that aren't here, all in one go at the end of this turn. */
  want(ids: Iterable<Id>): void {
    for (const raw of ids) {
      const id = this.real(raw);
      if (!id || isTemp(id) || this.records.server(id)) continue;
      // (one that went while we were here is only looked for if somebody opens it)
      if (this.records.isGone(id) ? this.traced.has(id) || !this.keys.has(`r:${id}`) : this.asked.has(id)) continue;
      this.wanted.add(id);
    }
    if (this.wanted.size) this.askSoon();
  }
  private askSoon(): void {
    this.wantTimer ??= Promise.resolve().then(async () => {
      this.wantTimer = null;
      const batch = [...this.wanted], sought = this.sought;
      this.wanted.clear(); this.sought = [];
      await Promise.all([this.fetchRecords(batch), this.lookUp(sought)]);
    });
  }
  /** `want`, for what a filter, a sort or a sum looked up: there can be thousands at once, and none of them has to be on screen by itself. */
  private seek(raw: Id): void {
    const id = this.real(raw);
    if (!id || this.coming.has(id) || isTemp(id) || this.records.server(id)) return;
    if (this.records.isGone(id) ? this.traced.has(id) || !this.keys.has(`r:${id}`) : this.asked.has(id)) return;
    this.coming.add(id); this.sought.push(id);
    this.askSoon();
  }
  /** By id while there aren't many; past a couple of thousand of one object, that object's own pages, as its table reads them. */
  private async lookUp(ids: Id[]): Promise<void> {
    if (!ids.length) return;
    this.emit("lookups");
    const todo = new Set(ids.filter((id) => !this.asked.has(id)));
    const pages = (todo.size > IDS_CHUNK ? [...this.objectsOf(todo)] : []).map(async ([objectId, mine]) => {
      const t = this.tables.get(`o:${objectId}`) ?? this.table(`o:${objectId}`), n = (this.lookedUp.get(objectId) ?? 0) + mine.length;
      this.lookedUp.set(objectId, n);
      if (n <= BY_ID_MOST || t.state === "ready") return;
      mine.forEach((id) => todo.delete(id));
      await this.loadTable(t);
      const left = mine.filter((id) => !this.records.server(id));
      if (t.state !== "error") return this.fetchRecords(left); // made since, merged, or not theirs to see
      this.settle(left, true);
      if (!this.keys.has(t.key)) t.state = "loading"; // (nobody has it open: whoever opens it starts afresh)
    });
    if (todo.size) { await this.fetchRecords([...todo], true); if (![...this.tables.values()].some((t) => t.loading)) this.tellSoon(true); }
    await Promise.all(pages);
  }
  /** Which object each of these belongs to, going by what links to them in the tables that are here. One that only an attribute for several objects links to isn't said. */
  private objectsOf(ids: Set<Id>): Map<Id, Id[]> {
    const crm = this.crm(), out = new Map<Id, Id[]>(), left = new Set(ids);
    for (const t of this.tables.values()) {
      const src = t.kind === "object" ? { objectId: t.id } : { objectId: crm.list(t.id)?.objectId, listId: t.id };
      for (const a of crm.attrsOf(src as Src)) {
        const to = a.type === "record" && a.config.objects?.length === 1 ? a.config.objects[0]! : null;
        if (to && crm.object(to)) for (const r of t.rows) for (const raw of idsOf((a.listId ? r.entry : r.record)?.values[a.id])) { const id = this.real(raw); if (left.delete(id)) push(out, to, id); }
        if (!left.size) return out;
      }
    }
    return out;
  }
  /** These have been answered, one way or another. */
  private settle(ids: Iterable<string>, failed = false): void {
    let any = false;
    for (const id of ids) { if (!failed) this.noAnswer.delete(id); if (this.coming.delete(id)) { any = true; if (failed) this.noAnswer.add(id); } }
    if (any) this.emit("lookups");
  }
  onLookups = (cb: () => void): (() => void) => this.on("lookups", cb);
  /** What no answer came for is looked up once more, by whoever still needs it. */
  private lookUpAgain(): void { this.tx(() => { this.noAnswer.clear(); this.relink(); this.emit("ctx"); this.emit("lookups"); }); }
  /** One for each thing that's worked out, and a new one for each evalCtx(). */
  lookups(base: EvalCtx): Lookups {
    const b = base as EvalCtx & CtxExtras, missed = new Set<string>();
    const ctx: EvalCtx & CtxExtras = {
      ...b,
      record: (id) => { const r = b.record(id); if (!r) missed.add(this.real(id)); return r; },
      listIdsOf: (id) => { missed.add("lists"); return b.listIdsOf!(id); },
      nextTask: (id) => { missed.add("tasks"); return b.nextTask!(id); },
      nextTaskOf: (id) => { missed.add("tasks"); return b.nextTaskOf!(id); },
      was: (row, attr, ...rest) => { missed.add(attr); return b.was!(row, attr, ...rest); },
      stageTime: (row, attr, options) => { missed.add(attr); return b.stageTime(row, attr, options); },
      stageSince: (row, attr) => { missed.add(attr); return b.stageSince!(row, attr); },
    };
    const state = (): LoadState => {
      let at: LoadState = "ready";
      if (this.coming.size || this.noAnswer.size) for (const id of missed) { if (this.coming.has(id)) return "loading"; if (this.noAnswer.has(id)) at = "error"; }
      return at;
    };
    return { base, ctx, state, retry: () => this.lookUpAgain() };
  }
  /** No answer came for these. Forget we asked, so the next look (or coming back online) tries again. */
  private unheard(ids: Id[]): void {
    ids.forEach((id) => this.asked.delete(id));
    this.tx(() => { ids.forEach((id) => { if (!this.records.server(id)) { this.absent.add(id); this.emit(`r:${id}`); } }); this.settle(ids, true); });
  }
  private async fetchRecords(ids: Id[], soon = false): Promise<Read> {
    const todo = [...new Set(ids)];
    todo.forEach((id) => { this.asked.add(id); this.coming.add(id); });
    return worst(await Promise.all(chunk(todo, IDS_CHUNK).map(async (part): Promise<Read> => {
      if (this.idLanes >= ID_LANES) await new Promise<void>((go) => { this.idQueue.push(go); }); else this.idLanes++;
      try {
        const went = new Set(part.filter((id) => this.records.isGone(id))); // seen deleted, and asked for since: if it's there, it was put back
        const rows = await this.raw.recordsById(part);
        const put = () => { for (const r of rows) this.records.put(r, went.has(r.id)); this.settle(there); };
        const there = new Set(rows.map((r) => r.id)), unsaid = new Set(notInCopy.get(rows)), lost = part.filter((id) => !there.has(id) && !unsaid.has(id));
        if (soon) this.later(() => this.land(put)); else this.land(put);
        if (unsaid.size) this.unheard([...unsaid]);
        if (!lost.length) return true;
        await this.trace(lost);
        this.land(() => {
          for (const id of lost) if (!this.merged.has(id) && !this.absent.has(id)) { if (this.records.server(id)) this.dropRecord(id, false); this.absent.add(id); this.emit(`r:${id}`); }
          if (lost.some((id) => this.linked.has(id))) { this.relink(); this.emit("ctx"); } // a group of theirs is called something else from now on
          this.settle(lost);
        });
        return true;
      } catch (e) {
        this.unheard(part);
        return unread(e);
      } finally { const go = this.idQueue.shift(); if (go) go(); else this.idLanes--; } // its place goes straight to the next one
    })));
  }

  /** Entries that were here before they were asked for, and aren't in the answer: taken off their list meanwhile. */
  private missing(before: Id[], rows: CrmEntry[]): void {
    const there = new Set(rows.map((r) => r.id));
    for (const e of before) if (!there.has(e) && !this.entries.pending(e)) this.entries.drop(e, false);
  }
  onEntriesOf(recordId: Id, cb: () => void): () => void { return this.on(`er:${this.real(recordId)}`, cb); }
  wantEntriesOf(recordId: Id): void {
    const id = this.real(recordId);
    if (isTemp(id) || this.entriesAsked.has(id)) return;
    this.entriesAsked.set(id, "loading");
    const before = [...(this.entriesByRecord.get(id) ?? [])].filter((e) => !isTemp(e));
    void this.noteRead(`er:${id}`, this.raw.entriesOfRecord(id).then(
      (rows): Read => { this.land(() => { rows.forEach((r) => this.entries.put(r)); this.missing(before, rows); this.entriesAsked.set(id, "ready"); this.entrySnaps.delete(id); this.emit(`er:${id}`); }); return true; },
      (e) => { this.entriesAsked.set(id, "error"); this.entrySnaps.delete(id); this.emit(`er:${id}`); setTimeout(() => this.entriesAsked.delete(id), 5000); return unread(e); },
    ));
  }
  entriesOf(recordId: Id): { entries: CrmEntry[]; state: LoadState } {
    const id = this.real(recordId), had = this.entrySnaps.get(id);
    if (had) return had;
    const entries = [...(this.entriesByRecord.get(id) ?? [])].map((e) => this.entries.get(e)).filter((e): e is CrmEntry => !!e).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    const snap = { entries, state: this.entriesAsked.get(id) ?? "loading" as LoadState };
    this.entrySnaps.set(id, snap);
    return snap;
  }

  /* ============================== side data ============================== */
  onSide(key: string, cb: () => void, load: (b: CrmBackend) => Promise<unknown>, watch?: SideWatch): () => void {
    const s = this.sideOf(key);
    s.load = load; s.subs.set(cb, watch); s.used = Date.now();
    if (!s.busy && (!s.has || s.at === 0 || Date.now() - s.at > SIDE_FRESH_MS)) this.runSide(s);
    return () => { s.subs.delete(cb); s.used = Date.now(); };
  }
  side(key: string): SideSnapshot { return this.sideOf(key).snap; }
  private sideOf(key: string): Side {
    let s = this.sides.get(key);
    if (!s) {
      s = { key, data: undefined, has: false, error: null, snap: { data: undefined, state: "loading", error: null }, subs: new Map(), load: async () => undefined, seq: 0, busy: false, at: 0, timer: null, used: Date.now() };
      this.sides.set(key, s);
      if (this.sides.size > MAX_SIDES) {
        const old = [...this.sides.values()].filter((x) => !x.subs.size && x !== s).sort((a, b) => a.used - b.used).slice(0, MAX_SIDES / 4);
        old.forEach((x) => { if (x.timer) clearTimeout(x.timer); this.sides.delete(x.key); });
      }
    }
    return s;
  }
  reloadSide(key: string): void { this.runSide(this.sideOf(key)); }
  setSide(key: string, fn: (d: unknown) => unknown): void {
    const s = this.sideOf(key);
    s.data = fn(s.data); s.has = s.data !== undefined; s.error = null;
    s.seq++; s.busy = false; // an answer already on its way was asked for before this change
    s.snap = { data: s.data, state: s.has ? "ready" : "loading", error: null };
    this.emitSide(s);
  }
  /** `strict`: what's there stays only if the answer still has it (somebody has lost something, and it may be this) */
  private runSide(s: Side, strict = false): Promise<Read> {
    const seq = ++s.seq;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    s.busy = true;
    if (!s.has && s.snap.state === "error") { s.snap = { data: undefined, state: "loading", error: null }; this.emitSide(s); }
    let p: Promise<unknown>;
    try { p = s.load(this.backend); } catch (e) { p = Promise.reject(e); }
    return this.noteRead(`side:${s.key}`, p.then((data): Read => {
      if (seq !== s.seq) return true;
      s.busy = false; s.at = Date.now(); s.error = null;
      const still = s.has && same(s.data, data);
      if (still && s.snap.state === "ready" && !s.snap.error) return true;
      if (!still) s.data = data;
      s.has = true; s.snap = { data: s.data, state: "ready", error: null };
      this.emitSide(s);
      return true;
    }, (e: unknown) => {
      if (seq !== s.seq) return unread(e);
      s.busy = false;
      if (strict) { s.data = undefined; s.has = false; }
      const message = e instanceof CrmError ? e.message : "This didn't load. Try again.";
      s.error = message; s.snap = { data: s.data, state: s.has ? "ready" : "error", error: message };
      this.emitSide(s);
      return unread(e);
    }));
  }
  private emitSide(s: Side): void { [...s.subs.keys()].forEach((cb) => cb()); }
  /** Something changed: whoever shows it reads it again (a burst of changes, once). ids null: whichever record. */
  private touchSides(ids: Id[] | null, what: string): void {
    for (const s of this.sides.values()) {
      if (!s.has && !s.subs.size) continue;
      let hit = false;
      for (const w of s.subs.values()) {
        if (!w) continue;
        const whats = w.what?.split(",").map((x) => x.trim());
        if (whats && !whats.includes(what)) continue;
        if (!whats && (what === "notices" || what === "automation")) continue;
        if (w.recordId && ids && !ids.includes(this.real(w.recordId))) continue;
        if (!w.recordId && !whats) continue;
        hit = true; break;
      }
      if (!s.subs.size) { s.at = 0; continue; }
      if (hit && !s.timer) s.timer = setTimeout(() => { s.timer = null; this.runSide(s); }, 120);
    }
  }

  /* ============================== realtime ============================== */
  receive = (e: LiveEvent): void => {
    this.tx(() => {
      switch (e.type) {
        case "records":
          this.later(() => { for (const r of e.upserted) this.records.put(r); this.wentAway(e.deleted); });
          break;
        case "entries": {
          const missing: Id[] = [];
          this.later(() => {
            for (const r of e.upserted) { this.entries.put(r); if (!this.records.server(r.recordId)) missing.push(r.recordId); }
            for (const id of e.deleted) this.entries.drop(id);
          });
          if (missing.length && this.tables.has(`l:${e.listId}`)) void this.fetchRecords(missing);
          break;
        }
        case "schema": this.scheduleModel(250); break;
        case "workflow": {
          const all = this.boot?.workflows ?? [], had = all.find((w) => w.id === e.workflow.id);
          if (!had) this.patchBoot({ workflows: [e.workflow, ...all] });
          else if (had.updatedAt < e.workflow.updatedAt) this.patchBoot({ workflows: all.map((w) => (w === had ? e.workflow : w)) });
          break;
        }
        case "record_side":
          this.touchSides(e.recordIds.length ? e.recordIds : null, e.what);
          if (e.what === "tasks" && this.tasks) this.loadTasks();
          break;
        case "notice":
          if (this.boot && !e.notice.readAt) this.setUnread(this.boot.unread + 1, false);
          this.touchSides(null, "notices");
          break;
        case "unread":
          this.setUnread(e.unread, true);
          this.touchSides(null, "notices");
          break;
        case "automation": this.touchSides(null, "automation"); break;
        case "doubt": void (e.refused ? this.closing?.refused(e.refused, false) : this.closing?.empty(Date.now())); break;
      }
    });
  };

  /* ============================== what filters and formulas look things up in ============================== */
  evalCtx(): EvalCtx {
    const boot = this.boot!;
    if (this.ctx && Date.now() - this.ctxAt < 60_000) return this.ctx;
    this.ctxAt = Date.now();
    // (one to what this person can't open goes on counting: a shared view's filter gives them the rows it gives everyone)
    const attrs = this.ctx?.attrs ?? new Map(boot.attributes.map((a) => [a.id, switchedOff(a, (id) => this._crm?.object(id)) ? { ...a, archived: true } : a]));
    const members = new Map(boot.members.map((m) => [m.id, m.name]));
    const names = new Map<Id, Map<string, Id>>();
    const ctx: EvalCtx & CtxExtras = {
      attrs, objects: new Map(boot.objects.map((o) => [o.id, o])),
      record: (id) => {
        const had = this.found.get(id);
        if (had) return had;
        this.linked.add(this.real(id));
        const r = this.peek(id);
        if (r) this.found.set(id, r); else this.seek(id);
        return r;
      },
      me: boot.me.id, now: new Date(), tz: timeZone(), currency: boot.settings.currency || "GBP",
      memberName: (id) => members.get(id),
      listIdsOf: (recordId) => {
        if (!this.listsLoaded) this.loadLists();
        const out = new Set<Id>();
        for (const eid of this.entriesByRecord.get(this.real(recordId)) ?? []) { const e = this.entries.get(eid); if (e) out.add(e.listId); }
        return [...out];
      },
      nextTask: (recordId) => {
        if (!this.tasks) this.loadTasks();
        const t = this.tasks?.byRecord.get(this.real(recordId))?.[0];
        return t ? t.dueDate ?? t.title : null;
      },
      nextTaskOf: (recordId) => { const t = this.nextTaskOf(recordId); return t ? { title: t.title, dueDate: t.dueDate } : null; },
      was: (row, attributeId, optionIds, from, to) => this.stays(row, attributeId)
        .some((v) => v.ids.some((i) => optionIds.includes(i)) && (!to || v.from <= to.getTime()) && (!from || v.to >= from.getTime())),
      stageTime: (row, attributeId, optionIds) => {
        if (!this.historyOf(attributeId)?.known) return null; // asked again when it is
        return this.stays(row, attributeId).reduce((ms, v) => ms + (v.ids.some((i) => optionIds.includes(i)) ? Math.max(0, Math.min(v.to, Date.now()) - v.from) : 0), 0);
      },
      members: boot.members,
      listName: (id) => this._crm?.list(id)?.name,
      closed: (id) => { const at = this.real(id); return this.absent.has(at) && !this.coming.has(at) && !this.noAnswer.has(at); },
      findRecord: (text, objectIds) => this.findNamed(text, objectIds, names),
      stageSince: (row, attributeId) => {
        if (this.valueOf(row, attributeId) == null) return null;
        const inList = !!this.boot?.attributes.find((a) => a.id === attributeId)?.listId;
        const h = this.historyOf(attributeId);
        if (!h?.known) return null; // the day it was added would be a wrong answer, not an early one
        const past = h.rows.get(this.historyKey(row, attributeId)), last = past?.[past.length - 1];
        if (!last) return inList && row.entry ? row.entry.createdAt : row.record.createdAt;
        return same(last.new, this.valueOf(row, attributeId)) ? last.at : new Date().toISOString(); // moved a moment ago, still saving
      },
    };
    return this.ctx = ctx;
  }
  /** Every stay of a row in an attribute's options, oldest first, the current one open-ended (and as shown, saved or not). */
  private stays(row: Row, attributeId: Id): { ids: string[]; from: number; to: number }[] {
    const past = this.historyOf(attributeId)?.rows.get(this.historyKey(row, attributeId)) ?? [], now = this.valueOf(row, attributeId);
    const out: { ids: string[]; from: number; to: number }[] = [];
    let at = Date.parse(this.isListAttr(attributeId) && row.entry ? row.entry.createdAt : row.record.createdAt), v: Value | null = past.length ? past[0]!.old : now;
    const leave = (t: number) => { const ids = idsOf(v); if (ids.length && t > at) out.push({ ids, from: at, to: t }); at = t; };
    for (const c of past) { leave(Date.parse(c.at)); v = c.new; }
    if (!same(v, now)) { leave(Date.now()); v = now; }
    leave(Infinity);
    return out;
  }
  /** The record a typed name, address or domain means, among those here. */
  private findNamed(text: string, objectIds: Id[], names: Map<Id, Map<string, Id>>): Id | undefined {
    const want = text.trim().toLowerCase();
    if (!want) return undefined;
    for (const o of objectIds.length ? objectIds : this.boot?.objects.map((x) => x.id) ?? []) {
      let index = names.get(o);
      if (!index) {
        names.set(o, index = new Map());
        const by = this.attrsFor(o).filter((a) => !a.archived && ["email", "domain"].includes(a.type));
        for (const id of this.tables.get(`o:${o}`)?.ids ?? this.records.baseIds()) {
          const r = this.records.get(id);
          if (r?.objectId !== o) continue;
          for (const k of [r.name, ...by.flatMap((a) => idsOf(r.values[a.id]))]) { const key = k.trim().toLowerCase(); if (key && !index.has(key)) index.set(key, id); }
        }
      }
      const id = index.get(want);
      if (id && this.records.get(id)) return id;
    }
    return undefined;
  }
  private isListAttr(id: Id): boolean { return !!this._crm?.attr(id)?.listId; }
  private valueOf(row: Row, id: Id): Value | null { return (this.isListAttr(id) ? row.entry?.values[id] : row.record.values[id]) ?? null; }
  private historyKey(row: Row, id: Id): Id { return this.isListAttr(id) && row.entry ? row.entry.id : row.record.id; }

  private historyOf(attributeId: Id): History | undefined {
    const h = this.histories.get(attributeId);
    if (h) return h;
    const attr = this._crm?.attr(attributeId);
    return attr ? this.loadHistory(attr) : undefined;
  }
  /** Every change of one status, for "time in stage" and "was": read once, then kept up as changes arrive. */
  private loadHistory(attr: Attribute): History {
    const h: History = this.histories.get(attr.id) ?? { attr, state: "loading", rows: new Map() };
    h.state = "loading"; h.since = [];
    const seq = h.seq = (h.seq ?? 0) + 1;
    this.histories.set(attr.id, h);
    this.reading(attr.id, !h.known);
    void this.noteRead(`h:${attr.id}`, (async (): Promise<Read> => {
      const all: Change[] = [];
      try {
        const q = { ...(attr.listId ? { listId: attr.listId } : { objectId: attr.objectId! }), attributeId: attr.id, limit: 1000 };
        let before: number | undefined;
        for (let i = 0; i < 60; i++) {
          const page = await this.raw.changes({ ...q, ...(before ? { before } : {}) });
          all.push(...page);
          if (page.length < q.limit) break;
          before = Math.min(...page.map((c) => c.id));
        }
      } catch (e) { if (seq === h.seq) { h.state = "error"; this.histories.delete(attr.id); this.settle([attr.id], true); } return unread(e); }
      if (seq !== h.seq) return true;
      h.rows = new Map();
      for (const c of all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))) if (c.attributeId === attr.id) moved(h.rows, attr.listId ? c.entryId ?? c.recordId : c.recordId, { at: c.at, old: c.old, new: c.new });
      for (const id of new Set(h.since!.map(([x]) => x))) {
        const past = h.rows.get(id), last = past?.[past.length - 1], mine = h.since!.filter(([x]) => x === id).map(([, m]) => m);
        mine.slice(last ? mine.map((m) => same(m.new, last.new)).lastIndexOf(true) + 1 : 0).forEach((m) => moved(h.rows, id, m)); // (up to there they're in it)
      }
      h.since = undefined;
      const first = !h.known;
      h.state = "ready"; h.known = true;
      this.arrived(first, attr.id);
      return true;
    })());
    return h;
  }
  /** One of the things filters and formulas look things up in is being read, for the first time: until it's here, what they say isn't the whole answer. */
  private reading(what: string, first: boolean): void {
    if (!first || this.coming.has(what)) return;
    this.noAnswer.delete(what); this.coming.add(what);
    void Promise.resolve().then(() => this.emit("lookups")); // (asked for while something is being drawn)
  }
  /** Something filters, sorts and formulas look things up in is here. `first`: whoever shows a value from it was waiting,
   *  row or no row, so everything using useCrm() draws again. */
  private arrived(first: boolean, what: string): void {
    this.tx(() => {
      this.relink(); this.emit("ctx"); this.settle([what]);
      if (first && this._crm) { this._crm = { ...this._crm }; this.emit("model"); }
    });
  }
  private learnHistory(before: CrmRecord | CrmEntry | undefined, after: CrmRecord | CrmEntry, listId: Id | null): void {
    if (!before || !this.histories.size) return;
    for (const h of this.histories.values()) {
      if (listId ? h.attr.listId !== listId : h.attr.listId || h.attr.objectId !== (after as CrmRecord).objectId) continue;
      const from = before.values[h.attr.id] ?? null, to = after.values[h.attr.id] ?? null;
      if (from !== to) { const m = { at: after.updatedAt, old: from, new: to }; h.since?.push([after.id, m]); moved(h.rows, after.id, m); this.relink(); }
    }
  }
  private tasksSeq = 0;
  private loadTasks(): Promise<Read> {
    const first = !this.tasks || this.coming.has("tasks"), seq = ++this.tasksSeq;
    this.tasks = { state: "loading", byRecord: this.tasks?.byRecord ?? new Map() };
    this.reading("tasks", first);
    return this.noteRead("tasks", this.raw.tasks({}).then((tasks): Read => {
      if (seq !== this.tasksSeq) return true; // asked again since: the later answer is the one
      const byRecord = new Map<Id, CrmTask[]>();
      for (const t of tasks.filter((x) => !x.done).sort((a, b) => ((a.dueDate ?? "9999") < (b.dueDate ?? "9999") ? -1 : 1))) for (const r of t.recordIds) push(byRecord, r, t);
      this.tasks = { state: "ready", byRecord };
      this.arrived(first, "tasks");
      return true;
    }).catch((e: unknown) => { if (seq === this.tasksSeq) { this.tasks = null; this.settle(["tasks"], true); } return unread(e); }));
  }
  /** The open task due soonest on a record ("Next task" columns): undefined until tasks have loaded. */
  nextTaskOf(recordId: Id): CrmTask | undefined { if (!this.tasks) this.loadTasks(); return this.tasks?.byRecord.get(this.real(recordId))?.[0]; }
  private loadLists(): Promise<Read> {
    this.listsLoaded = true;
    const all: Promise<Read>[] = [];
    for (const l of this.boot?.lists ?? []) if (!l.archived) {
      if (this.tables.get(`l:${l.id}`)?.state === "ready") continue;
      const before = [...this.entries.baseIds()].filter((e) => !isTemp(e) && this.entries.get(e)?.listId === l.id);
      this.listsDue.add(l.id);
      const answered = () => { this.listsDue.delete(l.id); if (this.listsDue.size) return; this.listsRead ||= this.listsLoaded; this.settle(["lists"], !this.listsLoaded); };
      all.push(this.raw.entries(l.id).then((rows): Read => { this.land(() => { rows.forEach((r) => this.entries.put(r)); this.missing(before, rows); this.relink(); this.emit("ctx"); answered(); }); return true; }, (e) => { this.listsLoaded = false; answered(); return unread(e); })); // asked for again at the next look
    }
    this.reading("lists", !!this.listsDue.size && !this.listsRead);
    return Promise.all(all).then(worst);
  }

  /* ============================== changes ============================== */
  /** Runs after every earlier save touching any of these records has finished, whether it worked or not. */
  private enqueue<T>(ids: Id[], run: () => Promise<T>): Promise<T> {
    const keys = [...new Set(ids)];
    const before = keys.map((id) => this.tails.get(id)).filter(Boolean);
    const p = before.length ? Promise.all(before).then(run) : (async () => run())();
    const tail = p.then(noop, noop);
    keys.forEach((id) => this.tails.set(id, tail));
    this.inFlight.add(tail);
    void tail.then(() => { this.inFlight.delete(tail); keys.forEach((id) => { if (this.tails.get(id) === tail) this.tails.delete(id); }); });
    return p;
  }
  private attrsFor(objectId: Id): Attribute[] { return this.boot?.attributes.filter((a) => a.objectId === objectId) ?? []; }
  private newId(): Id { return `tmp-${Date.now().toString(36)}-${(++this.opSeq).toString(36)}`; }
  private defaults(attrs: Attribute[]): Values {
    const out: Values = {};
    for (const a of attrs) {
      const d = a.defaultValue;
      if (a.archived || d == null) continue;
      if (typeof d === "object" && !Array.isArray(d) && "token" in d) out[a.id] = d.token === "me" ? (a.multi ? [this.boot!.me.id] : this.boot!.me.id) : new Date().toLocaleDateString("en-CA");
      else out[a.id] = d as Value;
    }
    return out;
  }
  private displayName(attrs: Attribute[], values: Values, was: string): string {
    const by = this.boot?.objects.find((o) => o.id === attrs[0]?.objectId)?.nameAttribute;
    const a = attrs.find((x) => x.id === by && !x.archived) ?? attrs.find((x) => x.slug === "name");
    if (!a || !(a.id in values)) return was;
    const v = values[a.id];
    if (a.type === "select") return a.config.options?.find((o) => o.id === v)?.title ?? "";
    return typeof v === "string" ? v : v && typeof v === "object" && "full" in v ? v.full : was;
  }

  /** What a change to a two-way link does on the other side, shown at once: the other record gains or loses this one,
   *  and a record that can only be in one place leaves the place it was. */
  private echo(op: RecordOp, attr: Attribute, id: Id, before: Id[], after: Id[], sums: FarSums): void {
    const inv = attr.config.inverse ? this._crm?.attr(attr.config.inverse) : undefined;
    if (attr.type !== "record" || !inv) return;
    if (inv.multi) {
      // two thousand people put in one company change that company once, not two thousand times
      const sum = (far: Id) => { const k = `${far} ${inv.id}`; let s = sums.get(k); if (!s) sums.set(k, s = { far, inv: inv.id, off: new Set(), on: new Set() }); return s; };
      for (const far of before) if (!after.includes(far)) sum(far).off.add(id);
      for (const far of after) if (!before.includes(far)) sum(far).on.add(id);
      return;
    }
    const on = (target: Id, a: Attribute, fn: (ids: Id[]) => Id[]) => {
      op.touched.add(target);
      this.records.patch(target, op.op, (r) => { const next = fn(idsOf(r.values[a.id])); return { ...r, values: { ...r.values, [a.id]: next.length ? next : null } }; });
    };
    for (const far of before) if (!after.includes(far)) on(far, inv, (ids) => ids.filter((x) => x !== id));
    for (const far of after) if (!before.includes(far)) {
      for (const other of idsOf(this.records.get(far)?.values[inv.id])) if (other !== id) on(other, attr, (ids) => ids.filter((x) => x !== far));
      on(far, inv, () => [id]);
    }
  }
  private echoAll(op: RecordOp, sums: FarSums): void {
    for (const { far, inv, off, on } of sums.values()) {
      op.touched.add(far);
      this.records.patch(far, op.op, (r) => { const next = [...idsOf(r.values[inv]).filter((x) => !off.has(x) && !on.has(x)), ...on]; return { ...r, values: { ...r.values, [inv]: next.length ? next : null } }; });
    }
  }

  /** Two people can be in a cell that holds several at once: each change to one goes with what it began from, so that both stay (several.ts). */
  private begun<T extends { id?: Id; create?: boolean; values?: Values; from?: Values }>(rows: T[], attrs: Attribute[], shown: (id: Id) => Values | undefined): T[] {
    const many = new Set(attrs.filter(holdsSeveral).map((a) => a.id));
    return rows.map((r) => {
      const keys = isNew(r) ? [] : Object.keys(r.values ?? {}).filter((k) => many.has(k) && !(r.from && k in r.from)), had = keys.length ? shown(r.id!) : undefined;
      return had ? { ...r, from: { ...r.from, ...Object.fromEntries(keys.map((k) => [k, had[k] ?? null])) } } : r;
    });
  }
  /** What a change makes of a row as it is now. */
  private over(now: Values, r: { values?: Values; from?: Values }): Values {
    const out = { ...r.values }, real = (v: Value | null | undefined) => (Array.isArray(v) ? v.map((x) => this.real(x)) : v ?? null);
    for (const [k, from] of Object.entries(r.from ?? {})) if (k in out) out[k] = onto(now[k], real(from), real(out[k]));
    return out;
  }
  /** What was put in a cell that holds several, as the database wrote it: an address typed in capitals comes back without them. */
  private asWritten(mine: Value | null, is: Value | null | undefined): Value | null {
    return is === undefined || idsOf(mine).every((x) => idsOf(is).includes(this.real(x))) ? mine : is;
  }
  private layRecords(objectId: Id, rows: RecordPatch[]): RecordOp {
    const op: RecordOp = { op: ++this.opSeq, objectId, rows: [], touched: new Set(), waits: [] };
    try { this.layInto(op, rows); } catch (e) { this.liftRecords(op); throw e; }
    return op;
  }
  private layInto(op: RecordOp, rows: RecordPatch[]): void {
    const objectId = op.objectId;
    const attrs = this.attrsFor(objectId), byId = new Map(attrs.map((a) => [a.id, a]));
    const now = new Date().toISOString(), sums: FarSums = new Map();
    for (const row of rows) {
      const temp = isNew(row), id = temp ? this.newId() : this.real(row.id!);
      const before = this.records.get(id);
      const values: Values = temp ? { ...this.defaults(attrs), ...row.values } : this.over(before?.values ?? {}, row);
      op.rows.push({ id, temp, as: row.id, values: row.values, ...(row.from && !temp ? { from: row.from } : {}), ...(row.logoUrl !== undefined ? { logoUrl: row.logoUrl } : {}) });
      op.touched.add(id);
      if (temp) {
        this.records.put({ id, workspaceId: this.workspaceId, objectId, name: this.displayName(attrs, values, ""), values, comms: null, logoUrl: row.logoUrl ?? null, createdAt: now, createdBy: this.boot?.me.id ?? null, createdSource: "person", updatedAt: now });
      } else {
        this.records.patch(id, op.op, (r) => ({ ...r, values: { ...r.values, ...this.over(r.values, row) }, name: this.displayName(attrs, values, r.name), logoUrl: row.logoUrl !== undefined ? row.logoUrl : r.logoUrl }));
      }
      for (const [aid, v] of Object.entries(values)) {
        const a = byId.get(aid);
        if (a?.type !== "record") continue;
        // a link to a record that's still being created waits for its real id
        for (const far of idsOf(v)) if (isTemp(this.real(far))) op.waits.push(this.real(far));
        this.echo(op, a, id, idsOf(before?.values[aid]), idsOf(v).map((x) => this.real(x)), sums);
      }
    }
    this.echoAll(op, sums);
  }
  /** Getting a save ready went wrong before anything was sent. That's ours, not theirs, but they still have to be told. */
  private unprepared(e: unknown): CrmError {
    console.error("[crm] a save couldn't be prepared", e);
    const err = toCrmError(e);
    this.notify.error(err.message);
    return err;
  }
  private liftRecords(op: RecordOp): void {
    this.records.unpatch(this.reals(op.touched), op.op);
    for (const r of op.rows) if (r.temp) this.dropRecord(r.id);
  }
  /** These ids, and the ones they've since been given. */
  private reals(ids: Iterable<Id>): Set<Id> { const out = new Set<Id>(); for (const id of ids) { out.add(id); out.add(this.real(id)); } return out; }
  private settled(id: Id): Id {
    const r = this.real(id);
    if (isTemp(r)) throw new CrmError("CRM_NOT_FOUND", "That record wasn't created, so this change couldn't be saved.");
    return r;
  }
  private payload(op: RecordOp, settled = (id: Id) => this.settled(id)): RecordPatch[] {
    const byId = new Map(this.attrsFor(op.objectId).map((a) => [a.id, a]));
    return op.rows.map((r) => {
      const values: Values = {}, from: Values = {}, link = (k: Id) => byId.get(k)?.type === "record";
      for (const [k, v] of Object.entries(r.values)) values[k] = link(k) && v != null ? idsOf(v).map(settled) : v;
      for (const [k, v] of Object.entries(r.from ?? {})) from[k] = link(k) ? idsOf(v).map((x) => this.real(x)).filter((x) => !isTemp(x)) : v;
      return { ...(r.temp ? { id: r.as, create: true } : { id: settled(r.id) }), values, ...(r.from ? { from } : {}), ...(r.logoUrl !== undefined ? { logoUrl: r.logoUrl } : {}) };
    });
  }
  private becomes(temp: Id, real: Id): void {
    this.leads(temp, real);
    // saves already waiting on the record under its first id stay in line
    const tail = this.tails.get(temp);
    if (tail && !this.tails.has(real)) { this.tails.set(real, tail); void tail.then(() => { if (this.tails.get(real) === tail) this.tails.delete(real); }); }
  }

  /** `ifSaved`: it takes back a change that's still on its way. If that one isn't saved after all, there's nothing to take back. */
  private async saveRecords(objectId: Id, given: RecordPatch[], opts: { source?: Source; quiet?: boolean; again?: (rows: RecordPatch[]) => void; ifSaved?: Promise<unknown> } = {}): Promise<CrmRecord[]> {
    if (!given.length) return [];
    const ops: RecordOp[] = [];
    let rows: RecordPatch[], tried: Attempt;
    try {
      rows = this.begun(named(given), this.attrsFor(objectId), (id) => this.peek(id)?.values);
      tried = this.attempt("record", objectId, rows);
      this.mine(() => { for (const part of chunk(rows, SAVE_CHUNK)) ops.push(this.layRecords(objectId, part)); });
    } catch (e) { this.mine(() => ops.forEach((op) => this.liftRecords(op))); throw this.unprepared(e); }
    let failure: CrmError | null = null, done = 0;
    let prior: Promise<unknown> = Promise.resolve();
    const runs = ops.map((op) => {
      const first = op === ops[0], waiting = this.sending({ kind: "record", of: objectId, source: opts.source, rows: op.rows, send: (settled) => this.payload(op, settled) });
      const after = prior;
      const run = this.enqueue([...op.rows.map((r) => r.id), ...op.waits], async () => {
        if (!first) await after;
        if (failure) throw failure;
        if (opts.ifSaved && await failed(opts.ifSaved)) return { saved: [], related: [] };
        return this.raw.saveRecords(objectId, this.payload(op), opts.source);
      }).then((res) => {
        this.tx(() => {
          op.rows.forEach((r, i) => {
            const saved = res.saved[i];
            if (!saved) return;
            if (r.temp) { this.becomes(r.id, saved.id); this.records.move(r.id, saved.id); this.records.put(saved, true); this.moveSubscribers(r.id); this.records.drop(r.id); }
          });
          res.saved.forEach((r) => this.records.put(r, true));
          res.related.forEach((r) => this.records.put(r));
          this.records.unpatch(this.reals(op.touched), op.op);
        });
        done += op.rows.length;
        if (res.saved.length) this.redone(op.rows);
        return res.saved;
      }, (e: unknown) => {
        failure ??= toCrmError(e);
        this.mine(() => this.liftRecords(op));
        throw failure;
      }).finally(waiting);
      prior = run.catch(noop);
      return run;
    });
    try {
      const saved = (await Promise.all(runs.map((r) => r.catch(() => null)))).filter((x): x is CrmRecord[] => !!x).flat();
      if (failure) throw failure;
      return saved;
    } catch (e) {
      const err = toCrmError(e);
      this.refused(err);
      if (!opts.quiet) this.lostTo(err, "record", objectId, rows);
      if (!opts.quiet) this.complain(err, opts.again ?? ((left) => { void quietly(this.saveRecords(objectId, left, opts)); }), done ? `${done.toLocaleString("en-GB")} of ${rows.length.toLocaleString("en-GB")} saved. ` : "", tried);
      throw err;
    }
  }
  /** A save is on its way, until what this returns is called. */
  private sending(s: Unanswered): () => void { this.unanswered.add(s); return () => { this.unanswered.delete(s); }; }
  /** Whoever watches a new record by its first id hears about it under its real one too. */
  private moveSubscribers(temp: Id): void { this.recSnaps.delete(temp); this.emit(`r:${temp}`); }

  /** Not theirs to change: perhaps no longer theirs to see. Ask what they may do now. */
  private refused(e: CrmError): void { if (e.code === "CRM_FORBIDDEN" && !(e instanceof CrmShut)) this.scheduleModel(0); }
  private complain(e: CrmError, again: Unsaved["again"], lead = "", tried: Attempt | null = null): void {
    if (e.code !== "OFFLINE") { this.notify.error(lead + e.message); return; }
    const one: Unsaved = { again, tried, cells: new Set(tried?.rows.flatMap((r) => (isNew(r) || r.position !== undefined || r.logoUrl !== undefined ? [""] : this.cells(r)))) };
    this.unsaved.add(one);
    const off = typeof navigator !== "undefined" && navigator.onLine === false;
    this.notify.action(`${lead}${off ? "You're offline" : "Kanbo couldn't be reached"}, so that wasn't saved.`, "Try again", () => this.saveAgain([one]), off ? { key: "crm-unsaved" } : {}); // (the offer made on return takes its place)
  }
  private attempt(kind: Attempt["kind"], of: Id, rows: (RecordPatch | EntryPatch)[]): Attempt {
    const layer = this.layerOf(kind);
    return { kind, of, rows: rows as Attempt["rows"], before: [...this.unanswered], lost: [...this.unsaved].flatMap((u) => u.tried ?? []), held: (rows as Attempt["rows"]).map((r) => {
      if (isNew(r)) return null;
      const id = this.real(r.id!), had = [layer.server(id), layer.get(id)].flatMap((x) => (x ? [x.values] : []));
      return had.length ? had : null;
    }) };
  }
  /** What the database holds now of what these would change. (Coming back online reads everything again as well, but in its own time.) */
  private async lookNow(tried: Attempt[]): Promise<void> {
    const records = new Set<Id>(), places = new Map<Id, Set<Id>>();
    for (const { kind, of, rows, held } of tried) rows.forEach((r, i) => {
      const id = this.real(r.id!);
      if (!held[i] || isTemp(id)) return;
      if (kind === "record") { records.add(id); return; }
      const at = this.entries.server(id)?.recordId;
      if (at) places.set(of, (places.get(of) ?? new Set<Id>()).add(at));
    });
    for (const part of chunk([...records], IDS_CHUNK)) { const rows = await this.raw.recordsById(part); this.land(() => rows.forEach((r) => this.records.put(r))); }
    for (const [list, ids] of places) {
      const rows = ids.size > 10 ? await this.raw.entries(list) : (await Promise.all([...ids].map((id) => this.raw.entriesOfRecord(id)))).flat();
      this.land(() => rows.forEach((e) => this.entries.put(e)));
    }
  }
  /** Of a change that didn't get there, what's still to be saved: a cell somebody else has changed since stays theirs, as it does for Undo (takenBack),
   *  one that holds several takes both, and what's there already needs no saving. */
  private stillToSave({ kind, rows, held, before, lost }: Attempt, left: LeftAlone[]): Attempt["rows"] {
    // (a link is the same one however it's written, "id" or ["id"], and under its first id too)
    const alike = (a: Attribute | undefined, x: Value | null | undefined, y: Value | null) => (a?.type === "record" ? same(idsOf(x).map((v) => this.real(v)), idsOf(y).map((v) => this.real(v))) : same(partsOf(x), partsOf(y))), own = new Map<Id, Values[]>();
    for (const s of before) if (s.kind === kind) { try { for (const r of s.send((id) => this.real(id))) if (r.values) push(own, this.real(r.id!), r.values); } catch { /* about something that isn't there any more */ } }
    for (const x of lost) if (x.kind === kind) for (const r of x.rows) if (r.id && r.values) push(own, this.real(r.id), r.values);
    return rows.flatMap((r, i) => {
      const id = r.id && this.real(r.id), now = id && held[i] ? this.layerOf(kind).get(id) : undefined;
      if (!id || !now || !Object.keys(r.values ?? {}).length) return [r]; // (it's gone: the database says so, as it would have)
      const values: Values = {}, from: Values = {}, mine = [...held[i]!, ...(own.get(id) ?? [])], alone = left.length;
      for (const [k, v] of Object.entries(r.values)) {
        const cur = now.values[k] ?? null, many = !!r.from && k in r.from, attr = this._crm?.attr(k);
        if (alike(attr, this.over({ [k]: cur }, { values: { [k]: v }, ...(many ? { from: { [k]: r.from![k] ?? null } } : {}) })[k], cur)) continue;
        if (!attr || many || mine.some((h) => alike(attr, h[k], cur))) { values[k] = v; if (many) from[k] = r.from![k] ?? null; }
        else left.push({ attr, recordId: kind === "record" ? r.id! : (now as CrmEntry).recordId, entryId: kind === "record" ? null : r.id! });
      }
      if (r.position !== undefined && left.length > alone) return []; // (a card somebody else has moved to another stage since: its place was among the cards of the stage it was put in)
      return Object.keys(values).length || r.logoUrl !== undefined || r.position !== undefined ? [{ ...r, values, ...(r.from ? { from } : {}) }] : [];
    });
  }
  /** "Try again", and "Save it now": each once, all of them by how things stand now, and one line about what was left alone. */
  private saveAgain(these: Unsaved[]): void {
    const go = these.filter((u) => this.unsaved.delete(u) || u.dropped), tried = go.flatMap((u) => u.tried ?? []);
    go.forEach((u) => { u.dropped = false; });
    const save = () => {
      const all: LeftAlone[] = [], todo = go.map((u) => ({ u, rows: u.tried && this.stillToSave(u.tried, all) }));
      // (one cell changed twice is one cell, and it isn't left alone if the later of the two is saved)
      const told = new Set(todo.flatMap(({ rows }) => (rows ?? []).flatMap((r) => this.cells(r))));
      const left = all.filter((l) => { const [cell] = this.cells({ id: l.entryId ?? l.recordId, values: { [l.attr.id]: null } }); return !told.has(cell!) && !!told.add(cell!); });
      for (const { u, rows } of todo) if (!rows || rows.length) u.again(rows ?? []);
      if (left.length) void this.leftAlone(left, tried.flatMap((x) => x.rows));
    };
    if (!tried.some((x) => x.held.some(Boolean))) { save(); return; }
    // (couldn't look: it's still not saved, and still theirs to try, unless they've been signed out or it isn't theirs any more)
    const unseen = (e: unknown) => {
      const err = toCrmError(e);
      if (err.code === "CRM_FORBIDDEN") { this.refused(err); this.notify.error(err.message); } else for (const u of go) this.complain(new CrmError("OFFLINE", ""), u.again, "", u.tried);
    };
    const run: Promise<unknown> = this.lookNow(tried).then(save, unseen).catch(noop).finally(() => this.inFlight.delete(run));
    this.inFlight.add(run);
  }
  /** What didn't get there while the connection was gone: that message has long left the screen, so it's offered once more now that it can be saved. */
  private unsaved = new Set<Unsaved>();
  private cells(r: { id?: Id; values?: Values }): string[] { return Object.keys(r.values ?? {}).map((k) => `${this.real(r.id!)} ${k}`); }
  /** Changed again since, and saved: the change that didn't get there isn't offered any more (it would put the older one back over it). */
  private redone(rows: { id?: Id; values?: Values }[]): void {
    if (!this.unsaved.size) return;
    const now = rows.flatMap((r) => this.cells(r));
    for (const u of this.unsaved) if (u.cells.size) { now.forEach((c) => u.cells.delete(c)); if (!u.cells.size) this.unsaved.delete(u); }
  }
  private offered: Unsaved[] = [];
  private offers = 0;
  private async offerUnsaved(): Promise<void> {
    if (!this.unsaved.size) return;
    const turn = ++this.offers, looked = await this.lookNow([...this.unsaved].flatMap((u) => u.tried ?? [])).then(() => true, () => false); // (if it can't be, it is on the click)
    if (turn !== this.offers || this.stopped) return;
    const all = this.offered = [...this.unsaved], due = all.filter((u) => !looked || !u.tried || this.stillToSave(u.tried, []).length).length, one = due === 1;
    // others have changed all of it since, or it's there after all: nothing to offer
    if (!due) { all.forEach((u) => { this.unsaved.delete(u); u.dropped = true; }); return; }
    this.notify.action(one ? "You're back online. A change you made wasn't saved." : `You're back online. ${due} changes you made weren't saved.`, one ? "Save it now" : "Save them now",
      () => this.saveAgain(all), { ms: 60_000, key: "crm-unsaved", onExpire: () => { if (this.offered === all) all.forEach((u) => this.unsaved.delete(u)); } }); // (not when a newer offer has taken this one's place)
  }

  /* ---------- one change, one ⌘Z ---------- */
  /** Of what a change put in a row, what can still be taken back: a teammate's change to the same cell since then stays, and so does
   *  what they've added to one that holds several. */
  private takenBack({ was, put }: { was: Values; put: Values }, attrs: Map<Id, Attribute>, now: Values | undefined, wrote: Values | undefined, left: (a: Attribute) => void): { values: Values; from: Values } {
    const values: Values = {}, from: Values = {};
    for (const [k, old] of Object.entries(was)) {
      if (same(old, put[k])) continue; // it changed nothing here
      const a = attrs.get(k), done = wrote ? wrote[k] ?? null : put[k] ?? null, cur = now ? now[k] ?? null : done;
      if (holdsSeveral(a)) {
        const mine = this.asWritten(put[k] ?? null, wrote ? done : undefined);
        if (!same(this.over({ [k]: cur }, { values: { [k]: old }, from: { [k]: mine } })[k], cur)) { values[k] = old; from[k] = mine; continue; }
      } else if (same(cur, done)) { values[k] = old; continue; }
      if (a) left(a);
    }
    return { values, from };
  }
  /** How to put records back as they are now (their own values, and whatever a moved link took away from elsewhere). Answers whether there was anything left to put back. */
  private undoRecords(objectId: Id, rows: RecordPatch[]): (t: TakingBack) => boolean {
    const attrs = new Map(this.attrsFor(objectId).map((a) => [a.id, a]));
    const olds = rows.map((r) => {
      if (isNew(r)) return null;
      const rec = this.peek(r.id!);
      return { id: r.id!, was: Object.fromEntries(Object.keys(r.values).map((k) => [k, rec?.values[k] ?? null])), put: this.over(rec?.values ?? {}, r), ...(r.logoUrl !== undefined ? { logoUrl: rec?.logoUrl ?? null } : {}) };
    });
    const far = new Map<Id, { id: Id; inv: Id; held: Id[]; to: Id }[]>(); // object → the records that were moved here, and where they were
    for (const r of rows) for (const [k, v] of Object.entries(r.values)) {
      const a = attrs.get(k), inv = a?.type === "record" && a.config.inverse ? this._crm?.attr(a.config.inverse) : undefined;
      if (!inv?.objectId || inv.multi) continue;
      for (const id of idsOf(v)) {
        const held = idsOf(this.peek(id)?.values[inv.id]);
        if (held.length && (isNew(r) || !held.includes(this.real(r.id!)))) push(far, inv.objectId, { id, inv: inv.id, held, to: r.id! });
      }
    }
    return ({ wrote, saving, left }) => {
      const is = new Map(wrote?.map((r) => [r.id, r.values])), made = olds.includes(null);
      const put = olds.flatMap((o): RecordPatch[] => {
        if (!o) return [];
        const back = this.takenBack(o, attrs, this.peek(o.id)?.values, is.get(this.real(o.id)), (attr) => left.push({ attr, recordId: o.id, entryId: null }));
        return Object.keys(back.values).length || "logoUrl" in o ? [{ id: o.id, ...back, ...("logoUrl" in o ? { logoUrl: o.logoUrl } : {}) }] : [];
      });
      // (someone who's been moved on again since stays where they are)
      const moved = [...far].flatMap(([o, xs]) => { const mine = xs.filter((x) => made || idsOf(this.peek(x.id)?.values[x.inv]).includes(this.real(x.to))); return mine.length ? [[o, mine.map((x) => ({ id: x.id, values: { [x.inv]: x.held } }))] as const] : []; });
      void quietly((async () => {
        if (put.length) await this.saveRecords(objectId, put, { ifSaved: saving });
        for (const [o, patches] of moved) await this.saveRecords(o, patches, { ifSaved: saving });
        if (made) await this.removeNow("record", null, (await saving).filter((_, i) => !olds[i]).map((r) => r.id));
      })());
      return made || !!put.length || !!moved.length;
    };
  }
  /** The same for a list's entries, and where they stood in it. */
  private undoEntries(listId: Id, rows: EntryPatch[]): (t: TakingBack) => boolean {
    const attrs = new Map((this.boot?.attributes ?? []).filter((a) => a.listId === listId).map((a) => [a.id, a])), shown = (id: Id) => this.entries.get(this.real(id));
    const olds = rows.flatMap((r) => {
      const e = isNew(r) ? undefined : shown(r.id!);
      return e ? [{ id: r.id!, recordId: e.recordId, was: Object.fromEntries(Object.keys(r.values ?? {}).map((k) => [k, e.values[k] ?? null])), put: this.over(e.values, r), at: e.position, to: r.position }] : [];
    });
    return ({ wrote, saving, left }) => {
      const is = new Map(wrote?.map((e) => [e.id, e.values]));
      const put = olds.flatMap((o): EntryPatch[] => {
        const e = shown(o.id), back = this.takenBack(o, attrs, e?.values, is.get(this.real(o.id)), (attr) => left.push({ attr, recordId: o.recordId, entryId: o.id }));
        const place = o.to !== undefined && o.to !== o.at && (!e || e.position === o.to);
        return Object.keys(back.values).length || place ? [{ id: o.id, ...back, ...(place ? { position: o.at } : {}) }] : [];
      });
      if (put.length) void quietly(this.saveEntries(listId, put, { ifSaved: saving }));
      return !!put.length;
    };
  }
  /** Saves that are one thing to whoever made them: a cell, a paste, a card moved. ⌘Z takes it back from the moment it shows, however slow
   *  the connection (or it would take back the change before it), and it goes with the change if that isn't saved. */
  private asOne(label: string, change: OneChange, ms = CELL_UNDO_MS) {
    const place = undoPlace(), again = (part: OneChange) => { this.asOne(label, part, ms); };
    let todo: { back: (t: TakingBack) => boolean; save: () => Promise<Saved[]> }[];
    try {
      todo = [
        ...(change.records ?? []).filter((x) => x.rows.length).map(({ objectId, rows: given, source }) => {
          const rows = this.begun(named(given), this.attrsFor(objectId), (id) => this.peek(id)?.values);
          return { back: this.undoRecords(objectId, rows), save: () => this.saveRecords(objectId, rows, { source, again: (left) => again({ records: [{ objectId, rows: left, source }] }) }) };
        }),
        ...(change.entries ?? []).filter((x) => x.rows.length).map(({ listId, rows: given }) => {
          const rows = this.begun(named(given), this.boot?.attributes.filter((a) => a.listId === listId) ?? [], (id) => this.entries.get(this.real(id))?.values);
          return { back: this.undoEntries(listId, rows), save: () => this.saveEntries(listId, rows, { again: (left) => again({ entries: [{ listId, rows: left }] }) }) };
        }),
      ];
    } catch (e) { throw this.unprepared(e); }
    const parts = todo.map(({ back, save }) => ({ back, saving: save(), wrote: null as Saved[] | null, failed: false }));
    let done = false;
    const undo = (): void | false => {
      off();
      if (done) return;
      done = true;
      const left: LeftAlone[] = [], any = parts.map((p) => !p.failed && p.back({ wrote: p.wrote, saving: p.saving, left })).includes(true);
      if (left.length) void this.leftAlone(left, [...(change.records ?? []), ...(change.entries ?? [])].flatMap((x): (RecordPatch | EntryPatch)[] => x.rows));
      return any ? undefined : false;
    };
    const off = pushUndo(label, undo, ms, place);
    for (const p of parts) p.saving.then((x) => { p.wrote = x; }, () => { p.failed = true; if (parts.every((q) => q.failed)) off(); });
    return { saving: parts.map((p) => p.saving), undone: () => done, undo, off, place };
  }
  /** What couldn't be taken back, or saved after all, and whose change it would have thrown away. `whole`: all that was asked for. */
  private async leftAlone(left: LeftAlone[], whole: (RecordPatch | EntryPatch)[]): Promise<void> {
    const [one] = left, say = (m: string) => this.notify.note?.(m);
    if (left.length > 1) { say(`${left.length.toLocaleString("en-GB")} of them have changed since, so they were left alone.`); return; }
    const { attr, recordId, entryId } = one!;
    const last = await this.raw.changes({ recordId: this.real(recordId), attributeId: attr.id, limit: 20 }).then((cs) => cs.find((c) => !entryId || c.entryId === this.real(entryId)), () => undefined);
    const who = last?.source === "person" && last.actor !== this.boot?.me.id ? this.boot?.members.find((m) => m.id === last.actor)?.name.split(" ")[0] : undefined;
    const what = whole.length > 1 ? `${attr.title} on ${this.peek(recordId)?.name || "one of them"}` : attr.title;
    say(who ? `${who} has changed ${what} since, so it was left alone.` : `${what} has changed since, so it was left alone.`);
  }

  /** A save with a message of its own, and an Undo on it. */
  private async saveTold(objectId: Id, given: RecordPatch[], source?: Source): Promise<CrmRecord[]> {
    if (!given.length) return [];
    const object = this._crm?.object(objectId), attrs = this.attrsFor(objectId), created = given.every(isNew), one = (object?.singular ?? "record").toLowerCase();
    const said = (names: string[]) => `${created ? "Added" : "Updated"} ${names.length === 1 ? names[0] || one : `${names.length.toLocaleString("en-GB")} ${(object?.plural ?? "records").toLowerCase()}`}`;
    const { saving, undone, undo, off, place } = this.asOne(said(given.map((r) => (isNew(r) ? this.displayName(attrs, r.values, "") : this.peek(r.id!)?.name ?? ""))), { records: [{ objectId, rows: given, source }] });
    const saved = await saving[0] as CrmRecord[];
    // (what was added is taken away again only while its message is up: after that people have begun to work on it)
    if (!undone()) this.notify.action(said(saved.map((r) => r.name)), "Undo", undo, { place, ...(created ? { onExpire: off } : {}) });
    return saved;
  }

  private async setValue(row: Row, attributeId: Id, value: Value | null): Promise<void> {
    const attr = this._crm?.attr(attributeId);
    if (!attr) throw new CrmError("CRM_NOT_FOUND", "That attribute isn't there any more.");
    if (attr.listId && !row.entry) throw new CrmError("CRM_INVALID", `${attr.title} belongs to a list, and this record isn't in it here.`);
    const id = attr.listId ? row.entry!.id : row.record.id, now = (attr.listId ? this.entries.get(this.real(id)) : this.peek(id))?.values ?? {}, shown = (attr.listId ? row.entry! : row.record).values;
    // of several, they chose from what their row said, which may be a moment behind
    const next = holdsSeveral(attr) ? this.over(now, { values: { [attributeId]: value }, from: { [attributeId]: shown[attributeId] ?? null } })[attributeId] ?? null : value;
    if (same(now[attributeId], next)) return;
    const rows = [{ id, values: { [attributeId]: next } }];
    await this.asOne(attr.title, attr.listId ? { entries: [{ listId: attr.listId, rows }] } : { records: [{ objectId: row.record.objectId, rows }] }).saving[0];
  }

  /* ---------- entries ---------- */
  private async saveEntries(listId: Id, given: EntryPatch[], opts: { again?: (rows: EntryPatch[]) => void; ifSaved?: Promise<unknown> } = {}): Promise<CrmEntry[]> {
    if (!given.length) return [];
    let rows: EntryPatch[];
    try { rows = named(given); } catch (e) { throw this.unprepared(e); }
    const out: CrmEntry[] = [];
    const attrs = this.boot?.attributes.filter((a) => a.listId === listId) ?? [];
    rows = this.begun(rows, attrs, (id) => this.entries.get(this.real(id))?.values);
    const now = new Date().toISOString(), tried = this.attempt("entry", listId, rows);
    // new entries go last, as the database puts them
    let last = 0;
    for (const id of this.tables.get(`l:${listId}`)?.ids ?? []) { const e = this.entries.get(id); if (e && e.position > last) last = e.position; }
    const parts = this.mine(() => chunk(rows, SAVE_CHUNK).map((part) => {
      const op = ++this.opSeq;
      return { op, rows: part.map((r) => {
        const temp = isNew(r), id = temp ? this.newId() : this.real(r.id!);
        const recordId = r.recordId ? this.real(r.recordId) : undefined;
        if (temp) this.entries.put({ id, workspaceId: this.workspaceId, listId, recordId: recordId ?? "", values: { ...this.defaults(attrs), ...r.values }, position: r.position ?? (last += 1024), createdAt: now, createdBy: this.boot?.me.id ?? null, updatedAt: now });
        else this.entries.patch(id, op, (e) => ({ ...e, values: { ...e.values, ...this.over(e.values, r) }, position: r.position ?? e.position }));
        return { id, temp, as: r.id, recordId, patch: r };
      }) };
    }));
    const patches = (part: typeof parts[number], settled = (id: Id) => this.settled(id)) => part.rows.map((r): EntryPatch => ({ ...r.patch, ...(r.temp ? {} : { id: settled(r.id) }), ...(r.recordId ? { recordId: settled(r.recordId) } : {}) }));
    const waiting = parts.map((part) => this.sending({ kind: "entry", of: listId, rows: part.rows, send: (settled) => patches(part, settled) as (RecordPatch & EntryPatch)[] }));
    let failure: CrmError | null = null;
    for (const [n, part] of parts.entries()) {
      try {
        if (failure) throw failure;
        const saved = await this.enqueue([...part.rows.map((r) => r.id), ...part.rows.map((r) => r.recordId).filter((x): x is Id => !!x && isTemp(x))], async () => (opts.ifSaved && await failed(opts.ifSaved) ? [] : this.raw.saveEntries(listId, patches(part))));
        this.tx(() => {
          part.rows.forEach((r, i) => { if (r.temp && saved[i]) { this.becomes(r.id, saved[i]!.id); this.entries.move(r.id, saved[i]!.id); this.entries.put(saved[i]!, true); this.entries.drop(r.id); } });
          saved.forEach((e) => this.entries.put(e, true));
          this.entries.unpatch(this.reals(part.rows.map((r) => r.id)), part.op);
        });
        out.push(...saved);
        if (saved.length) this.redone(part.rows.map((r) => ({ id: r.id, values: r.patch.values })));
      } catch (e) {
        failure = toCrmError(e);
        this.mine(() => {
          this.entries.unpatch(this.reals(part.rows.map((r) => r.id)), part.op);
          part.rows.forEach((r) => { if (r.temp) this.entries.drop(r.id); });
        });
        if (n === parts.length - 1) break;
      } finally { waiting[n]!(); }
    }
    if (failure) {
      this.refused(failure);
      this.lostTo(failure, "entry", listId, rows as (RecordPatch & EntryPatch)[]);
      this.complain(failure, opts.again ?? ((left) => { void quietly(this.saveEntries(listId, left)); }), out.length ? `${out.length.toLocaleString("en-GB")} of ${rows.length.toLocaleString("en-GB")} saved. ` : "", tried);
      throw failure;
    }
    return out;
  }

  /* ---------- deleting: gone from the screen now, from the database once Undo has passed ---------- */
  private layerOf(kind: "record" | "entry"): Layer<CrmRecord> | Layer<CrmEntry> { return kind === "record" ? this.records : this.entries; }
  private async removeNow(kind: "record" | "entry", listId: Id | null, ids: Id[], op = ++this.opSeq, waiting: WaitingDelete = { kind, listId, ids }): Promise<void> {
    const layer = this.layerOf(kind);
    this.deletes.add(waiting);
    this.mine(() => this.own(ids).forEach((id) => layer.hide(id, op)));
    // answered, one way or the other: a copy written down as the page closed isn't needed
    const answered = () => { const now = new Set(ids.map((id) => this.real(id))); this.leftDeletes((had) => had.filter((d) => d.kind !== kind || !d.ids.every((id) => now.has(id)))); };
    try {
      await this.enqueue(ids.map((id) => this.real(id)), async () => {
        const real = ids.filter((id) => !this.merged.has(id)).map((id) => this.settled(id));
        if (kind === "record") for (const part of chunk(real, SAVE_CHUNK)) await this.raw.deleteRecords(part);
        else for (const part of chunk(real, SAVE_CHUNK)) await this.raw.deleteEntries(part);
      });
      answered();
      this.tx(() => this.own(ids).forEach((id) => (kind === "record" ? this.deleted(id) : this.entries.drop(id))));
    } catch (e) {
      const err = toCrmError(e);
      if (err.code !== "OFFLINE") answered();
      this.refused(err);
      this.mine(() => ids.forEach((id) => layer.unhide(this.real(id), op)));
      this.complain(err, () => { void quietly(this.removeNow(kind, listId, ids)); });
      throw err;
    } finally { this.deletes.delete(waiting); }
  }
  private removeLater(kind: "record" | "entry", listId: Id | null, given: Id[]): void {
    const ids = [...new Set(this.own(given))].filter((id) => this.layerOf(kind).get(id) || kind === "record");
    if (!ids.length) return;
    const op = ++this.opSeq, layer = this.layerOf(kind);
    const one = kind === "record" ? this.records.get(ids[0]!) : undefined;
    const object = one && this._crm?.object(one.objectId);
    const n = ids.length.toLocaleString("en-GB");
    const message = kind === "record"
      ? `Deleted ${ids.length === 1 ? one?.name || (object?.singular ?? "record").toLowerCase() : `${n} ${(object?.plural ?? "records").toLowerCase()}`}`
      : `Removed ${ids.length === 1 ? this.records.get(this.entries.get(ids[0]!)?.recordId ?? "")?.name || "it" : `${n} entries`} from ${(listId && this._crm?.list(listId)?.name) || "the list"}`;
    this.mine(() => ids.forEach((id) => layer.hide(id, op)));
    const waiting: WaitingDelete = { kind, listId, ids };
    const commit = async () => { if (!this.pendingDeletes.delete(commit)) return; await quietly(this.removeNow(kind, listId, ids, op, waiting)); };
    this.pendingDeletes.add(commit); this.deletes.add(waiting);
    this.notify.action(message, "Undo", () => {
      if (!this.pendingDeletes.delete(commit)) return;
      this.deletes.delete(waiting);
      this.mine(() => ids.forEach((id) => layer.unhide(this.real(id), op)));
    }, { onExpire: () => { void commit().catch(noop); } });
  }

  private async mergeRecords(keepId: Id, dropId: Id, values: Values): Promise<CrmRecord> {
    const keep = this.real(keepId), dropped = this.real(dropId);
    try {
      const merged = await this.enqueue([keep, dropped], () => this.raw.mergeRecords(this.settled(keep), this.settled(dropped), values));
      this.mine(() => {
        this.records.put(merged, true);
        this.mergedAway(dropped, keep); // its page now shows the one that was kept
      });
      return merged;
    } catch (e) { const err = toCrmError(e); this.notify.error(err.message); throw err; }
  }

  private async model<T>(fn: (b: CrmBackend) => Promise<T>): Promise<T> {
    let out: T;
    try { out = await fn(this.raw); } catch (e) { const err = toCrmError(e); this.refused(err); this.notify.error(err.message); throw err; }
    if (this.schemaTimer) { clearTimeout(this.schemaTimer); this.schemaTimer = null; }
    await this.reloadModel();
    return out;
  }

  private async toggleFavorite(kind: Favorite["kind"], refId: Id): Promise<void> {
    const boot = this.boot!;
    const had = boot.favorites.find((f) => f.kind === kind && f.refId === refId);
    const key = `fav:${kind}:${refId}`;
    const show = (fav: Favorite | null, at: number): Star => { const x = { kind, refId, fav, at }; this.stars.set(key, x); if (this.boot) this.patchBoot({ favorites: starred(this.boot.favorites, x) }); return x; };
    const temp: Favorite | null = had ? null : { id: this.newId(), workspaceId: this.workspaceId, userId: boot.me.id, kind, refId, folder: null, position: Math.max(0, ...boot.favorites.map((f) => f.position)) + 1 };
    const mine = show(temp, Infinity), latest = () => this.stars.get(key) === mine; // (they may have pressed it again since)
    try {
      const saved = await this.enqueue([key], async () => (temp ? this.raw.saveFavorite({ kind, refId, folder: null, position: temp.position }) : (await this.raw.deleteFavorite(this.settled(had!.id)), null)));
      if (temp && saved) this.alias.set(temp.id, saved.id);
      if (latest()) show(saved, ++this.clock);
    } catch (e) { const err = toCrmError(e); if (latest()) show(had ?? null, ++this.clock); this.notify.error(err.message); throw err; }
  }

  readonly act: CrmActions = {
    saveRecords: (objectId, rows, opts) => quietly(opts?.undo ? this.saveTold(objectId, rows, opts.source) : this.saveRecords(objectId, rows, opts)),
    asOne: (label, change, ms) => {
      const { saving, undone, undo, place } = this.asOne(label, change, ms);
      const saved = Promise.allSettled(saving).then((xs) => { const n = xs.filter((x) => x.status === "fulfilled").length; return undone() ? "undone" as const : !n ? "none" as const : n < xs.length ? "some" as const : "all" as const; });
      return { saved, undo: () => { undo(); }, place };
    },
    setValue: (row, attributeId, value) => quietly(this.setValue(row, attributeId, value)),
    deleteRecords: (ids) => { this.removeLater("record", null, ids); return Promise.resolve(); },
    mergeRecords: (keep, drop, values) => quietly(this.mergeRecords(keep, drop, values)),
    saveEntries: (listId, rows) => quietly(this.saveEntries(listId, rows)),
    deleteEntries: (listId, ids) => { this.removeLater("entry", listId, ids); return Promise.resolve(); },
    model: (fn) => quietly(this.model(fn)),
    toggleFavorite: (kind, refId) => quietly(this.toggleFavorite(kind, refId)),
  };

  /** Commit deletes waiting behind an Undo, and wait for every save (tests; before signing out). */
  async flush(): Promise<void> {
    await Promise.all([...this.pendingDeletes].map((commit) => commit().catch(noop)));
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }
  /** A member by id, for messages. */
  member(id: Id | null): Member | undefined { return this._crm?.member(id); }
}

interface Star { kind: Favorite["kind"]; refId: Id; fav: Favorite | null; at: number }
/** The stars with this one as it is now, in its old place if it had one. */
function starred(all: Favorite[], { kind, refId, fav }: Star): Favorite[] {
  const at = all.findIndex((f) => f.kind === kind && f.refId === refId);
  return at < 0 ? (fav ? [...all, fav] : all) : all.flatMap((f, i) => (i !== at ? [f] : fav ? [fav] : []));
}
/** A move in a row's history (one taken straight back leaves nothing: time.ts). */
function moved(rows: Map<Id, Move[]>, id: Id, m: Move): void { const past = rows.get(id); if (past) addMove(past, m); else rows.set(id, [m]); }
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void { const xs = map.get(key); if (xs) xs.push(value); else map.set(key, [value]); }
let zone = "";
/** This browser's time zone, or London where it can't be told. */
export function timeZone(): string {
  if (!zone) { try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London"; } catch { zone = "Europe/London"; } }
  return zone;
}
export type { Src };
