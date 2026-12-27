/* ============================================================
   KANBO CRM — the import that's running. It lives outside the page, so
   leaving it (or opening a record) doesn't stop it, and coming back finds
   it where it is. What's left of it is also kept in this browser while it
   runs, so one cut off by a reload or a closed tab can be carried on; how
   far it got is kept with the past imports, for any browser.
   ============================================================ */
import { useSyncExternalStore } from "react";
import type { CrmImport, Id, ImportKind } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import { runActivity, type ActivityJob, type ActivityResult } from "./activity";
import { addedIn, madeAll, planFor, printOf, type Made } from "./drafts";
import { ImportControl, run, type Checked, type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type ImportResult, type Plan, type RunProgress } from "./engine";
import { keepChoices, settled } from "./source";

/** What's fixed when the import starts: the model may change under the page while it runs. */
export interface Job { env: ImportEnv; table: FileTable; plan: Plan; checked: Checked; options: ImportOptions; columns: ColumnPlan[]; firstRow: number }
/** An import carried on: the rows before these are in already. */
export interface Before {
  rows: number; counts: CrmImport["counts"]; links: number; made?: Made; /** the whole file, for telling it again */ print: { rows: number; print: string } | null;
  /** how many of the next rows went in as well, on their way when it was cut off: they're counted here, not when they're met again */ redo?: number;
}
/** What an import did in all, the part before it was carried on too. */
export interface Whole { created: number; updated: number; skipped: number; failed: number; /** records made to link to */ links: number }
interface Common { /** once it's over */ whole?: Whole; id: number; workspaceId: Id; /** in the past imports; null when it couldn't be kept there */ importId: Id | null; before: Before | null; listName: string | null; name: string; control: ImportControl; progress: RunProgress | null; paused: boolean }
export type ActiveRecords = Common & { kind: "records"; job: Job; result: ImportResult | null };
export type ActiveActivity = Common & { kind: "notes" | "tasks"; job: ActivityJob; result: ActivityResult | null };
export type ActiveImport = ActiveRecords | ActiveActivity;

let now: ActiveImport | null = null, watching = 0, ids = 0;
const subs = new Set<() => void>();
const set = (next: ActiveImport | null) => { now = next; subs.forEach((f) => f()); };
const on = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** The import running in this workspace, or the one that just finished and nobody has seen. */
export function useActiveImport(workspaceId: Id): ActiveImport | null {
  const a = useSyncExternalStore(on, () => now, () => null);
  return a?.workspaceId === workspaceId ? a : null;
}
/** The page is showing it: no need to say it's finished. */
export function watchImport(): () => void {
  watching++;
  // React mounts twice in development: only a real goodbye counts
  return () => { watching--; setTimeout(() => { if (!watching && now?.result) set(null); }, 0); };
}
export function clearImport(): void { if (now && !now.result) now.control.stop(); set(null); }

const askBeforeClosing = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };

interface More { importId: Id | null; before?: Before | null; listName: string | null; name: string }
type Tally = { created: number; updated: number; skipped: number; failed: number; links: number; made?: Made };
const noTally = { created: 0, updated: 0, skipped: 0, failed: 0 };
/** Carrying on, with what the database knows went in before: the page may have closed before it heard about the last of it. */
export async function caughtUp(crm: Pick<Crm, "backend">, importId: Id | null, b: Before | null): Promise<Before | null> {
  if (!b || !importId) return b;
  const all = await Promise.race([crm.backend.imports().catch(() => null), new Promise<null>((r) => { setTimeout(() => r(null), 8000); })]), i = all?.find((x) => x.id === importId);
  if (!i) return b;
  const is = addedIn(i, { created: b.counts.created, links: b.links });
  return { ...b, links: is.links, counts: { ...b.counts, created: is.created }, redo: is.created - b.counts.created };
}
/** The rows met again that went in before: about records that are here, from the first one on. */
function metAgain(rows: Checked["rows"], redo: number): { n: number; as: "skipped" | "updated" }[] {
  const out: { n: number; as: "skipped" | "updated" }[] = [];
  for (const r of rows) { if (out.length >= redo) break; if (r.recordId && !r.recordId.startsWith("row:") && (r.outcome === "skip" || r.outcome === "update")) out.push({ n: r.n, as: r.outcome === "skip" ? "skipped" : "updated" }); }
  return out;
}
/** What a run made besides records: its new attributes, and options for ones that were there. */
export const madeBy = (plan: Plan, made: ReadonlyMap<string, Id>): Made => ({ attributes: made.size, options: [...plan.lanes, ...plan.through].reduce((n, l) => n + (l.isNew ? 0 : l.newOptions.size), 0) });

export function startImport(crm: Crm, job: Job, more: More & { onAway(r: ImportResult): void }): void {
  const { env, plan, checked, options, table, columns } = job, again = metAgain(checked.rows, more.before?.redo ?? 0);
  begin<ImportResult>(crm, more, { kind: "records", job, result: null }, {
    table, columns, options, objectId: env.object.id, listId: env.listId, firstRow: job.firstRow,
    columnsAt: (p) => settled(columns, p.made), made: (p) => madeBy(plan, p.made),
    run: (control, onProgress) => run({ backend: crm.backend, env, plan, checked, options, control, importId: more.importId ?? undefined, model: (fn) => crm.act.model(fn), onProgress }),
    once: (t, through) => { const out = { ...t }; for (const r of again) if (r.n <= through && out[r.as]) out[r.as]--; return out; },
    broke: (fatal) => ({ created: [], updated: [], skipped: 0, failures: [], linksCreated: 0, linksUpdated: 0, entries: 0, stopped: false, left: checked.rows.length, fatal, made: new Map() }),
    tally: (r) => ({ created: r.created.length, updated: r.updated.length, skipped: r.skipped, failed: new Set(r.failures.filter((f) => !f.leftOut).map((f) => f.n)).size, links: r.linksCreated, made: madeBy(plan, r.made) }),
    well: (r) => keepChoices(env.listId ?? env.object.id, table.headers, columns, r.made, options),
    onAway: more.onAway,
  });
}
export function startActivityImport(crm: Crm, job: ActivityJob, more: Omit<More, "listName"> & { importId: Id; onAway(r: ActivityResult): void }): void {
  const { table, columns, options, checked } = job;
  begin<ActivityResult>(crm, { ...more, listName: null }, { kind: job.kind, job, result: null }, {
    table, columns, options, objectId: null, listId: null, firstRow: job.firstRow,
    columnsAt: () => columns,
    run: (control, onProgress) => runActivity({ backend: crm.backend, job, importId: more.importId, control, onProgress }),
    broke: (fatal) => ({ created: 0, skipped: 0, failures: [], stopped: false, left: checked.rows.length, fatal }),
    tally: (r) => ({ ...noTally, created: r.created, skipped: r.skipped, failed: new Set(r.failures.filter((f) => !f.leftOut).map((f) => f.n)).size, links: 0 }),
    onAway: more.onAway,
  });
}

interface Work<R> {
  table: FileTable; columns: unknown[]; options: unknown; objectId: Id | null; listId: Id | null; firstRow: number;
  columnsAt(p: RunProgress): unknown[]; made?(p: RunProgress): Made;
  run(control: ImportControl, onProgress: (p: RunProgress) => void): Promise<R>;
  broke(why: string): R; tally(r: R): Tally; /** without the rows that were counted before */ once?(t: Tally, through: number): Tally; /** it reached the end */ well?(r: R): void; onAway(r: R): void;
}
/** how long before it tries again by itself */
const AGAIN = 15000;
function begin<R extends { left: number; stopped: boolean; fatal: string | null }>(crm: Crm, more: More, what: { kind: ImportKind; job: Job | ActivityJob; result: null }, w: Work<R>): void {
  if (now && !now.result) return;
  const id = ++ids, control = new ImportControl(), { importId, before = null } = more;
  const mine = (patch: Partial<Common> & { result?: R }) => { if (now?.id === id) set({ ...now, ...patch } as ActiveImport); };
  control.onChange = () => mine({ paused: control.paused });
  set({ id, workspaceId: crm.workspaceId, importId, before, listName: more.listName, name: more.name, control, progress: null, paused: false, ...what } as ActiveImport);
  // the connection is back, or the server is: carry on by itself, unless someone paused it or has to look first
  const back = () => { if (control.paused && now?.id === id && now.progress?.trouble && !now.progress.unsure) control.resume(); };
  let again: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("online", back);
  window.addEventListener("beforeunload", askBeforeClosing);

  // ---- how far it's got, with the past imports: every couple of seconds, one at a time, and once at the end ----
  const { table } = w, whole = before?.rows ?? 0, total = whole + table.rows.length;
  const once = (t: Tally, through: number) => w.once?.(t, through) ?? t;
  const inAll = (t: Tally): Whole => { const b = before?.counts ?? noTally; return { created: b.created + t.created, updated: b.updated + t.updated, skipped: b.skipped + t.skipped, failed: b.failed + t.failed, links: (before?.links ?? 0) + t.links }; };
  const tell = (status: "running" | "done", { links, ...counts }: Whole, made: Made | undefined, through: number, columns: unknown[]): Promise<CrmImport | null> => {
    const plan = planFor(table, { step: 3, columns, options: w.options, through: through < 0 ? whole - 1 : whole + through, links, made: madeAll(before?.made, made) });
    if (before?.print) Object.assign(plan, before.print);
    return crm.backend.saveImport({ id: importId!, status, counts: { rows: total, ...counts }, plan }).catch(() => null);
  };
  let telling: Promise<unknown> | null = importId ? tell("running", inAll({ ...noTally, links: 0 }), undefined, -1, w.columns) : null, told = Date.now();
  void telling?.then(() => { telling = null; });

  const slot = slotOf(crm.workspaceId, crm.me.id);
  const kept = keepLeft(slot, { at: new Date().toISOString(), kind: what.kind, importId, name: more.name, objectId: w.objectId ?? "", listId: w.listId, headers: table.headers, rows: table.rows, nums: table.rows.map((_, i) => table.nums?.[i] ?? i + w.firstRow), columns: w.columns as ColumnPlan[], options: w.options as ImportOptions, before, whole: before?.print ?? { rows: table.rows.length, print: printOf(table) } });
  let last: RunProgress | null = null;
  void w.run(control, (progress) => {
    last = progress;
    mine({ progress });
    if (progress.trouble && !progress.unsure) { clearTimeout(again); again = setTimeout(back, AGAIN); }
    if (progress.phase !== "links" && progress.phase !== "rows") return;
    const { links, made, ...counts } = once({ created: progress.created, updated: progress.updated, skipped: progress.skipped, failed: progress.failed, links: progress.links ?? 0, made: w.made?.(progress) }, progress.through);
    void kept.then(() => keepProgress(slot, { through: progress.through, columns: w.columnsAt(progress) as ColumnPlan[], counts, links, made }));
    if (importId && progress.phase === "rows" && !telling && Date.now() - told > 2000) { told = Date.now(); telling = tell("running", inAll({ ...counts, links }), made, progress.through, w.columnsAt(progress)).then(() => { telling = null; }); }
  })
    .catch((e): R => w.broke(e instanceof Error && e.message ? e.message : "The import stopped."))
    .then(async (r) => {
      clearTimeout(again);
      window.removeEventListener("online", back);
      window.removeEventListener("beforeunload", askBeforeClosing);
      if (!r.fatal && !r.stopped) w.well?.(r);
      await kept;
      if (!r.left) await forgetLeft(slot);
      const through = r.left ? last?.through ?? -1 : table.rows.length - 1, t = once(w.tally(r), through);
      let all = inAll(t);
      // what it made can be deleted from here at once, so the list has to know it's finished
      if (importId) {
        await telling;
        const columns = last ? w.columnsAt(last) : w.columns, status = r.left ? "running" : "done", kept_ = await tell(status, all, t.made, through, columns);
        // an answer that never came, before the connection was back: those rows were sent again, and looked as if they'd been here
        const is = kept_ && addedIn(kept_, all), missed = is ? is.created - all.created : 0;
        if (is && (missed || is.links !== all.links)) { all = { ...all, ...is, updated: Math.max(0, all.updated - missed) }; await tell(status, all, t.made, through, columns); }
      }
      mine({ result: r, whole: all });
      if (now?.id === id && !watching) w.onAway(r);
    });
}

/* ------------------------------------------- what's left, in this browser */

export interface Left {
  at: string; /** missing: records */ kind?: ImportKind; importId?: Id | null; name: string; objectId: Id; listId: Id | null; headers: string[]; rows: string[][]; nums: number[]; columns: ColumnPlan[]; options: ImportOptions; before?: Before | null; /** the whole file, for knowing it again */ whole?: { rows: number; print: string };
  /** rows of the file already dealt with */ done: number; total: number; counts?: Omit<CrmImport["counts"], "rows">; links?: number; made?: Made;
}
interface Progress { through: number; columns: ColumnPlan[]; counts?: Omit<CrmImport["counts"], "rows">; links?: number; made?: Made }
const DB = "kanbo-crm-import", WEEK = 7 * 86400000;
const slotOf = (ws: Id, me: Id) => `${ws}:${me}`;

function store<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((done) => {
    try {
      if (typeof indexedDB === "undefined") return done(undefined);
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore("left"); };
      open.onerror = open.onblocked = () => done(undefined);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const t = db.transaction("left", mode), r = work(t.objectStore("left"));
          t.oncomplete = () => { db.close(); done(r ? r.result : undefined); };
          t.onabort = t.onerror = () => { db.close(); done(undefined); };
        } catch { db.close(); done(undefined); }
      };
    } catch { done(undefined); }      // private browsing, or no room: the import works, it just can't be picked up later
  });
}
const keepLeft = (slot: string, left: Omit<Left, "done" | "total">) => store("readwrite", (s) => { s.put(left, slot); s.delete(`${slot}:at`); });
const keepProgress = (slot: string, p: Progress) => store("readwrite", (s) => { s.put(p, `${slot}:at`); });
const forgetLeft = (slot: string) => store("readwrite", (s) => { s.delete(slot); s.delete(`${slot}:at`); });
export const forgetImport = (ws: Id, me: Id): Promise<unknown> => forgetLeft(slotOf(ws, me));
/** An import that never finished, with only the rows it hadn't got to. */
export async function unfinishedImport(ws: Id, me: Id): Promise<Left | null> {
  const slot = slotOf(ws, me), left = await store<Omit<Left, "done" | "total">>("readonly", (s) => s.get(slot));
  if (!left) return null;
  if (Date.now() - Date.parse(left.at) > WEEK) { await forgetLeft(slot); return null; }
  const p = await store<Progress>("readonly", (s) => s.get(`${slot}:at`)), from = (p?.through ?? -1) + 1;
  if (from >= left.rows.length) { await forgetLeft(slot); return null; }
  return { ...left, columns: p?.columns ?? left.columns, rows: left.rows.slice(from), nums: left.nums.slice(from), done: from, total: left.rows.length, counts: p?.counts, links: p?.links, made: p?.made };
}
/** Carrying on from what's left: what the earlier part did, so the import's counts stay whole. */
export const beforeOf = (l: Left): Before => {
  const b = l.before?.counts, c = l.counts;
  return { rows: (l.before?.rows ?? 0) + l.done, links: (l.before?.links ?? 0) + (l.links ?? 0), made: madeAll(l.before?.made, l.made), print: l.whole ?? null, counts: { rows: 0, created: (b?.created ?? 0) + (c?.created ?? 0), updated: (b?.updated ?? 0) + (c?.updated ?? 0), skipped: (b?.skipped ?? 0) + (c?.skipped ?? 0), failed: (b?.failed ?? 0) + (c?.failed ?? 0) } };
};
