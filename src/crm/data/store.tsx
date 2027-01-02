/* ============================================================
   KANBO CRM — the React side of the store: the provider and the
   hooks every screen uses. The work is in engine.ts (optimistic
   changes, the save queue, realtime, caches); this file only
   subscribes to it, as narrowly as it can.

   <CrmProvider workspaceId backend>     loads the workspace, then shows children
   useCrm()            the model and `act`   (re-renders when the model changes)
   useRows(src)        every row of an object or a list, streaming in
   useRecord(id)       one record            (re-renders when that record changes)
   useRow(src, rowId)  one row, live         (a memoised table row can use this)
   useRecordNames(ids) records behind links, missing ones fetched in one batch
   useLookups()        evalCtx() for a filter, a sort, groups or a sum over all the rows, and whether everything they look up is here
   useWaiting(ids)     how many of those are still on their way
   useSide(key, load)  anything around a record (notes, tasks, files…), cached
   useWrong()          why something was refused, for as long as that's so
   ============================================================ */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { CrmEntry, CrmRecord, Id, Row } from "../../../supabase/functions/_shared/crm/types";
import type { Crm, LoadState, Src } from "../contracts";
import { Button, EmptyState } from "../../components/primitives";
import { useToast } from "../../components/Toast";
import type { Read } from "../../lib/pullToRefresh";
import { CrmError, type Boot, type CrmBackend } from "./backend";
import type { Closing } from "./closing";
import { CrmEngine, type Lookups, type RowsSnapshot, type SideSnapshot, type SideWatch } from "./engine";

const EngineContext = createContext<CrmEngine | null>(null);

export interface CrmProviderProps {
  workspaceId: Id; backend: CrmBackend; children: ReactNode;
  /** shown while the workspace loads (default: a quiet line for screen readers) */
  loading?: ReactNode;
  /** shown when it can't: error.code is NOT_READY before 0062 is in, CRM_FORBIDDEN for guests (default: the message and a Retry) */
  failed?: (error: CrmError, retry: () => void) => ReactNode;
  /** whether the team's CRM has closed while it's open here (closing.ts) */
  closing?: Closing;
  /** a boot already in hand (tests): children show on the first render */
  boot?: Boot;
  /** the engine itself, for tests that need to reach in */
  engineRef?: (engine: CrmEngine) => void;
}

export function CrmProvider({ workspaceId, backend, children, loading, failed, closing, boot, engineRef }: CrmProviderProps) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const engine = useMemo(() => {
    const e = new CrmEngine(workspaceId, backend, {
      error: (m) => toastRef.current.error(m),
      success: (m) => toastRef.current.success(m),
      note: (m) => toastRef.current.toast(m),
      action: (m, label, run, opts) => toastRef.current.action(m, label, run, opts),
    }, boot);
    engineRef?.(e);
    return e;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, backend]);
  engine.closing = closing;
  useEffect(() => { engine.start(); return () => engine.stop(); }, [engine]);
  // (open again: what couldn't be read meanwhile, or was only what was there before, is read now)
  useEffect(() => closing?.reopened(() => engine.resync()), [engine, closing]);
  const status = useSyncExternalStore(engine.onStatus, engine.status, engine.status);
  if (status.state === "ready") return <EngineContext.Provider value={engine}>{children}</EngineContext.Provider>;
  if (status.state === "loading") return <>{loading ?? <p className="sr-only" role="status">Loading your CRM</p>}</>;
  const retry = () => { void engine.reloadModel(); };
  return <>{failed ? failed(status.error, retry) : (
    <EmptyState title={status.error.code === "NOT_READY" ? "The CRM is almost ready" : status.error.code === "CRM_FORBIDDEN" ? "You don't have access" : "The CRM didn't load"}
      body={status.error.message} action={status.error.code === "CRM_FORBIDDEN" ? undefined : <Button onClick={retry}>Try again</Button>} />
  )}</>;
}

/** The engine: for hooks in this folder and tests. Screens use useCrm(). */
export function useEngine(): CrmEngine {
  const e = useContext(EngineContext);
  if (!e) throw new Error("useCrm must be used within CrmProvider");
  return e;
}

/** Everything on the page is read again (somebody pulled it down). True: Kanbo has answered. */
export function useRefresh(): () => Promise<Read> { const e = useEngine(); return useCallback(() => e.refresh(), [e]); }

export function useCrm(): Crm {
  const e = useEngine();
  return useSyncExternalStore(e.onModel, e.crm, e.crm);
}

/** Every row of an object, or of a list (each entry with its record). Rows stream in as pages land; a row keeps its
 *  identity until its own record or entry changes, so memoised row components don't re-render for a neighbour's edit. */
export function useRows(src: Src): { rows: Row[]; state: LoadState; loaded: number; retry(): void } {
  const e = useEngine();
  const key = src.listId ? `l:${src.listId}` : `o:${src.objectId}`;
  const sub = useCallback((cb: () => void) => e.onRows(key, cb), [e, key]);
  const get = useCallback((): RowsSnapshot => e.rows(key), [e, key]);
  return useSyncExternalStore(sub, get, get);
}

/** For working something out over all the rows (a filter, a sort, groups, a sum, Find): do it with `look.ctx`, then ask `look.state()`. While that's
 *  "loading", some of the linked records, tasks or lists it needs are still on their way: the answer is part of one, and nothing may act on it as if it
 *  were all of it. "error": they didn't come, and `look.retry()` asks again. Draws again when that changes. One cell on its own uses crm.evalCtx(). */
export function useLookups(): Lookups {
  const e = useEngine(), base = e.evalCtx();
  const look = useMemo(() => e.lookups(base), [e, base]);
  useSyncExternalStore(e.onLookups, look.state, look.state);
  return look;
}

/** One record, kept up to date. Loads it if it isn't here yet; `state` is "error" when it's gone or not yours to see. */
export function useRecord(id: Id | null): { record: CrmRecord | undefined; state: LoadState; /** no answer came: it may well be there */ unsure?: boolean } {
  const e = useEngine();
  const sub = useCallback((cb: () => void) => (id ? e.onRecord(id, cb) : () => {}), [e, id]);
  const get = useCallback(() => (id ? e.recordState(id) : NONE), [e, id]);
  const snap = useSyncExternalStore(sub, get, get);
  useEffect(() => { if (id) e.want([id]); }, [e, id]);
  return snap;
}
const NONE: { record: CrmRecord | undefined; state: LoadState } = { record: undefined, state: "ready" };
/** Asks once more for a record no answer came for. */
export function useLookAgain(): (id: Id) => void { const e = useEngine(); return useCallback((id: Id) => e.lookFor(id), [e]); }

/** One row by its record id (or, in a list, its entry id): re-renders only when that row changes. */
export function useRow(src: Src, rowId: Id): Row | undefined {
  const e = useEngine();
  const list = !!src.listId;
  const sub = useCallback((cb: () => void) => e.onRow(list, rowId, cb), [e, list, rowId]);
  const get = useCallback(() => e.row(list, rowId), [e, list, rowId]);
  return useSyncExternalStore(sub, get, get);
}

/** Records behind links, by id. Missing ones are fetched together; ones that don't exist (or aren't yours to see) stay absent. */
export function useRecordNames(ids: Id[]): Map<Id, CrmRecord> {
  const e = useEngine();
  const key = ids.join(",");
  const last = useRef<{ key: string; recs: (CrmRecord | undefined)[]; map: Map<Id, CrmRecord> } | null>(null);
  const sub = useCallback((cb: () => void) => {
    const offs = (key ? key.split(",") : []).map((id) => e.onRecord(id, cb));
    return () => offs.forEach((f) => f());
  }, [e, key]);
  const get = useCallback(() => {
    const list = key ? key.split(",") : [];
    const recs = list.map((id) => e.peek(id));
    const l = last.current;
    if (l && l.key === key && l.recs.length === recs.length && l.recs.every((r, i) => r === recs[i])) return l.map;
    const map = new Map<Id, CrmRecord>();
    list.forEach((id, i) => { const r = recs[i]; if (r) map.set(id, r); });
    last.current = { key, recs, map };
    return map;
  }, [e, key]);
  const map = useSyncExternalStore(sub, get, get);
  useEffect(() => { if (key) e.want(key.split(",")); }, [e, key]);
  return map;
}

/** How many of these are still on their way. What useRecordNames hasn't got by then was deleted, or isn't theirs to see. */
export function useWaiting(ids: Id[]): number {
  const e = useEngine();
  const key = ids.join(",");
  const sub = useCallback((cb: () => void) => { const offs = (key ? key.split(",") : []).map((id) => e.onRecord(id, cb)); return () => offs.forEach((f) => f()); }, [e, key]);
  const get = useCallback(() => (key ? key.split(",") : []).filter((id) => e.recordState(id).state === "loading").length, [e, key]);
  return useSyncExternalStore(sub, get, get);
}

/** Entries of one record in every list it's in (the side panel's "Lists"), live. */
export function useEntriesOf(recordId: Id): { entries: CrmEntry[]; state: LoadState } {
  const e = useEngine();
  const sub = useCallback((cb: () => void) => e.onEntriesOf(recordId, cb), [e, recordId]);
  const get = useCallback(() => e.entriesOf(recordId), [e, recordId]);
  const snap = useSyncExternalStore(sub, get, get);
  useEffect(() => { e.wantEntriesOf(recordId); }, [e, recordId]);
  return snap;
}

/** Anything loaded around a record or a page: cached by `key`, shared by everyone using that key, refreshed when what it
 *  shows changes. watch.recordId: refresh when something around that record changes · watch.what narrows it: "notes",
 *  "comments", "tasks", "files", "interactions", "calls", "changes" (the record's own values), "notices", "automation";
 *  several with commas. Without recordId, any record's counts. `set` changes the cached copy at once (then save behind it). */
export function useSide<T>(key: string, load: (b: CrmBackend) => Promise<T>, watch?: SideWatch): { data: T | undefined; state: LoadState; error: string | null; reload(): void; set(fn: (d: T | undefined) => T | undefined): void } {
  const e = useEngine();
  const loadRef = useRef(load);
  loadRef.current = load;
  const recordId = watch?.recordId, what = watch?.what;
  const sub = useCallback((cb: () => void) => e.onSide(key, cb, (b) => loadRef.current(b), recordId || what ? { recordId, what } : undefined), [e, key, recordId, what]);
  const get = useCallback(() => e.side(key), [e, key]);
  const snap = useSyncExternalStore(sub, get, get) as SideSnapshot<T>;
  const reload = useCallback(() => { e.reloadSide(key); }, [e, key]);
  const set = useCallback((fn: (d: T | undefined) => T | undefined) => { e.setSide(key, fn as (d: unknown) => unknown); }, [e, key]);
  return useMemo(() => ({ data: snap.data, state: snap.state, error: snap.error, reload, set }), [snap, reload, set]);
}

type Kept<T> = [T, Dispatch<SetStateAction<T>>];
/** What went wrong, kept beside a form until it's tried again. It's useState, but for one thing: that the team doesn't have the CRM any more isn't
 *  said for longer than it's so. Then that goes, and whatever else was said stays; or, where something didn't load, `instead` says it. */
export function useWrong(start?: null, instead?: string): Kept<string | null>;
export function useWrong<T>(start: T | (() => T), instead?: string): Kept<T>;
export function useWrong<T>(start: T | (() => T) = null as T, instead = ""): Kept<T> {
  const closing = useContext(EngineContext)?.closing, kept = useState(start), [, set] = kept;
  useEffect(() => closing?.reopened((said) => set((v) => without(v, said, instead) as T)), [closing, set, instead]);
  return kept;
}
/** In several (one for each field, say) each goes on its own; a thing that was nothing but its `text` goes with it. What doesn't say it stays the very same. */
function without(v: unknown, said: string, instead: string): unknown {
  if (typeof v === "string") return v.includes(said) ? v.replace(said, instead).trim() || null : v;
  if (Array.isArray(v)) { const all = v.map((x: unknown) => without(x, said, instead)); return all.some((x, i) => x !== v[i]) ? all : v; }
  if (!v || Object.getPrototypeOf(v) !== Object.prototype) return v;
  const was = Object.entries(v), now = was.map(([k, x]) => [k, without(x, said, instead)] as const), gone = now.filter(([, x], i) => x === null && was[i]![1] !== null);
  if (gone.some(([k]) => k === "text")) return null;
  return now.some(([, x], i) => x !== was[i]![1]) ? Object.fromEntries(now.filter((x) => !gone.includes(x))) : v;
}

/** A record's rows re-render on their own; this counts renders in tests and gives `now` a gentle tick for relative times. */
export function useNow(everyMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), everyMs); return () => clearInterval(t); }, [everyMs]);
  return now;
}
