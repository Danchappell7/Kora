/* ============================================================
   KANBO CRM — Campaigns: files of people on their way in. It lives
   outside the page, so looking at something else doesn't stop it. What's
   left of it is kept in this browser, so a reload carries it on; the
   database says how far each file has got, so a piece whose answer was
   lost never goes in twice, and none is ever passed over.
   One file at a time, and one tab at a time.
   ============================================================ */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ImportCounts, ImportRow, NewSource } from "../../../../supabase/functions/_shared/campaigns/types";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { num } from "../../../../supabase/functions/_shared/campaigns/words";
import { Button, IconButton, Meter } from "../../../components/primitives";
import type { Crm } from "../../contracts";
import { CrmError, newUuid, type CrmBackend } from "../../data/backend";
import { useCrm } from "../../data/store";
import { CrmLink, useCrmRoute } from "../../router";
import "./people.css";

/** One part of a file (its noes, its people…): a source of its own in the database. */
export interface JobPart { source: NewSource; /** null: not made there yet */ id: number | null; /** it was asked for: it may be there without our having heard */ asked?: boolean; total: number; done: number; /** how far anything has ever been sent */ sent: number; counts: ImportCounts }
export interface ImportJob {
  id: string; ws: Id; me: Id; file: string; /** started, and last got somewhere (ms) */ at: number; touched: number; parts: JobPart[];
  /** asleep: it stopped long ago, so it's asked about; stuck: it can't go on by itself; back: taken back */ state: "waiting" | "running" | "stopped" | "asleep" | "stuck" | "done" | "back";
  /** what's in its way. While it's running, it tries again by itself */ why: string | null;
  /** in this browser, for after a reload */ kept: boolean; /** another tab has it */ elsewhere: boolean;
  /** who and what in the file was left out, in words */ left?: string[];
}
/** What a list is called that somebody typed in, rather than a file: its proof says so. */
export const TYPED = "Typed list of ";
export const doneOf = (j: Pick<ImportJob, "parts">): number => j.parts.reduce((n, p) => n + p.done, 0);
export const totalOf = (j: Pick<ImportJob, "parts">): number => j.parts.reduce((n, p) => n + p.total, 0);
/** It hasn't come to an end. */
export const isLive = (j: ImportJob): boolean => j.state !== "done" && j.state !== "back";

export interface Keep { /** false: there's no room, or this browser won't */ put(key: string, value: unknown): Promise<boolean>; get<T>(key: string): Promise<T | undefined>; all<T>(prefix: string): Promise<T[]>; drop(prefix: string): Promise<void> }
/** Does the work while no other tab does; `busy` when one has it, and then it waits its turn. */
export type Lock = (name: string, work: () => Promise<void>, busy: () => void) => Promise<void>;

/** rows a call: the most the database takes, and the fewest worth sending. (What a browser keeps is cut to it: change it, and rename the store.) */
export const PIECE = 2000, SMALLEST = 50;
const AGAIN = 15_000, LATER = 60_000, HANGS = 90_000, LOOK = 2000, DAY = 86_400_000, WEEK = 7 * DAY, NONE: ImportCounts = { added: 0, updated: 0, agreed: 0, saidNo: 0, forgotten: 0, notAnAddressOrTwice: 0 };
const tooLong = (e: unknown) => e instanceof CrmError && e.code === "UNKNOWN" && /too long/.test(e.message);
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong.");
const flat = (t: string) => t.replace(/\s+/g, " ").trim(), isHeld = (j: ImportJob | undefined) => !!j && ["stopped", "asleep", "stuck"].includes(j.state);
/** An answer that never comes is as good as a lost one. (The database gives up long before this.) */
const inTime = <T,>(p: Promise<T>, ms = HANGS): Promise<T> => new Promise((ok, no) => { const t = setTimeout(() => no(new CrmError("OFFLINE", "There was no answer.")), ms); void p.then(ok, no).finally(() => clearTimeout(t)); });

export function makeImports(keep: Keep, lock: Lock) {
  let jobs: ImportJob[] = [], leaving = false;
  const subs = new Set<() => void>(), rows = new Map<string, ImportRow[]>(), to = new Map<string, CrmBackend>(), busy = new Set<string>(), holds = new Set<string>(), nudges = new Set<() => void>(), work = new Map<string, Promise<void>>();
  const get = (id: string) => jobs.find((j) => j.id === id), slotOf = (j: Pick<ImportJob, "ws" | "me">) => `${j.ws}:${j.me}`;
  const headKey = (j: ImportJob) => `${slotOf(j)}/head/${j.id}`, rowsKey = (j: ImportJob, part?: number, n?: number) => `${slotOf(j)}/rows/${j.id}/${part === undefined ? "" : `${part}/`}${n === undefined ? "" : String(n).padStart(6, "0")}`;
  const show = (next: ImportJob[]) => { jobs = next; ask(); subs.forEach((f) => f()); };
  const set = (id: string, patch: Partial<ImportJob>) => show(jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  const setPart = (id: string, n: number, patch: Partial<JobPart>) => set(id, { touched: Date.now(), parts: get(id)!.parts.map((p, i) => (i === n ? { ...p, ...patch } : p)) });
  const save = async (id: string) => { const j = get(id); if (j?.kept) await keep.put(headKey(j), j); };
  const going = (id: string) => get(id)?.state === "running";
  const nudge = () => [...nudges].forEach((f) => f());
  /** Waits, or until the connection's back or somebody presses. */
  const pause = (ms: number) => new Promise<void>((done) => { const end = () => { clearTimeout(t); nudges.delete(end); done(); }, t = setTimeout(end, ms); nudges.add(end); });

  // closing the tab halfway asks first
  const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
  function ask() {
    const on = jobs.some((j) => !j.elsewhere && (j.state === "running" || j.state === "waiting"));
    if (on === leaving || typeof window === "undefined") return;
    leaving = on;
    if (on) { window.addEventListener("beforeunload", warn); window.addEventListener("online", nudge); } else { window.removeEventListener("beforeunload", warn); window.removeEventListener("online", nudge); }
  }

  /** Asks till there's an answer; null when somebody stopped it meanwhile. already: what the last try did, if it got there after all; lost: there's been one before this. */
  async function steadily<T>(id: string, call: () => Promise<T>, o: { fewer?: boolean; lost?: boolean; already?: () => Promise<T | undefined> } = {}): Promise<T | null> {
    for (let lost = !!o.lost; ; ) {
      if (!going(id)) return null;
      try {
        const v = (lost && o.already ? await inTime(o.already()) : undefined) ?? await inTime(call());
        if (get(id)?.why) set(id, { why: null });
        return v;
      } catch (e) {
        if (!going(id)) return null;
        const code = e instanceof CrmError ? e.code : "OFFLINE";
        if (o.fewer && tooLong(e)) throw e;
        if (!["OFFLINE", "UNKNOWN", "CRM_CONFLICT", "CRM_LIMIT"].includes(code)) throw e;
        lost = true;
        set(id, { why: code === "OFFLINE" ? "Kanbo can’t be reached. It goes on by itself once it can." : code === "CRM_LIMIT" ? `${said(e)} It tries again in a minute.` : "Kanbo is slow to answer just now. It keeps trying by itself." });
        await pause(code === "CRM_LIMIT" ? LATER : AGAIN);
      }
    }
  }
  /** The source for one part. One that was made though we never heard is found again: a second, empty one would hold up every send.
      It has to be the same in everything: in one for another brand, these people would have agreed to something they never saw. */
  const makeSource = (id: string, b: CrmBackend, s: NewSource, lost: boolean): Promise<number | null> => steadily(id, () => b.mktNewSource(s), {
    lost,
    already: async () => {
      const j = get(id)!, ours = new Set(jobs.flatMap((x) => x.parts.map((p) => p.id)));
      return (await b.mktSetup()).sources.find((x) => x.kind === "file" && !x.offAt && x.rowsDone === 0 && x.createdBy === j.me && Date.parse(x.createdAt) > j.at - DAY && !ours.has(x.id)
        && x.means === s.means && x.brandId === s.brandId && x.audienceId === (s.audienceId ?? null) && x.basis === s.basis && x.dated === s.dated && x.rowsTotal === s.rowsTotal && flat(x.name) === flat(s.name) && flat(x.told) === flat(s.told))?.id;
    },
  });
  async function sendPart(id: string, n: number, b: CrmBackend): Promise<boolean> {
    let p = get(id)!.parts[n]!, size = PIECE, good = 0, odd = 0;
    if (p.id === null) {
      if (!p.asked) { setPart(id, n, { asked: true }); await save(id); }                   // kept first: a page that goes now never hears the answer
      const made = await makeSource(id, b, p.source, !!p.asked);
      if (made === null) return false;
      setPart(id, n, { id: made }); await save(id);
    }
    for (p = get(id)!.parts[n]!; p.done < p.total; p = get(id)!.parts[n]!) {
      const { done, id: source } = p, j = get(id)!, key = rowsKey(j, n, Math.floor(done / PIECE)), chunk = rows.get(key) ?? await keep.get<ImportRow[]>(key), piece = chunk?.slice(done % PIECE, (done % PIECE) + size);
      if (!piece?.length) throw new Error("The rest of the file isn’t in this browser any more. Take the import back, then import the file again.");
      const end = done + piece.length;
      if (end > p.sent) setPart(id, n, { sent: end });
      let a;
      try { a = await steadily(id, () => b.mktImport(source!, done, piece), { fewer: piece.length > SMALLEST }); }
      catch (e) { if (!tooLong(e)) throw e; size = Math.max(SMALLEST, piece.length >> 1); good = 0; continue; }       // it undid the lot: fewer at a time will go in
      if (a === null) return false;
      if ("goOnFrom" in a) {
        // an answer that got lost: it did go in. Past what we ever sent there's nothing it could have, and rows would be passed over
        if (a.goOnFrom > Math.max(p.sent, end) || a.goOnFrom < 0 || ++odd > 5) throw new Error("The database and this browser don’t agree on how much of the file is in. Take the import back, then import the file again.");
        setPart(id, n, { done: a.goOnFrom });
      } else {
        const got = a, was = p.counts;
        odd = 0;
        setPart(id, n, { done: end, counts: Object.fromEntries((Object.keys(NONE) as (keyof ImportCounts)[]).map((k) => [k, was[k] + (got[k] ?? 0)])) as unknown as ImportCounts });
        if (size < PIECE && ++good >= 8) { size = Math.min(PIECE, size * 2); good = 0; }
      }
      await save(id);
    }
    return going(id);
  }
  async function send(id: string): Promise<void> {
    const j = get(id)!, b = to.get(slotOf(j))!;
    set(id, { state: "running", why: null });
    try {
      for (let n = 0; n < j.parts.length; n++) if (!(await sendPart(id, n, b))) return void await save(id);
      // answers that were lost never said how many: the database knows
      const setup = await inTime(b.mktSetup(), 8000).catch(() => null);
      set(id, { state: "done", why: null, touched: Date.now(), parts: get(id)!.parts.map((p) => ({ ...p, counts: { ...p.counts, ...setup?.sources.find((s) => s.id === p.id)?.counts } })) });
      await free(get(id)!);
    } catch (e) {
      const gone = e instanceof CrmError && e.code === "CRM_NOT_FOUND";
      set(id, gone ? { state: "back", why: "Somebody took it back, so the rest didn’t come in." } : { state: "stuck", why: said(e) });
      if (gone) await free(get(id)!);
    }
    await save(id);
  }
  /** The rows have done their work. */
  const free = async (j: ImportJob) => { const all = rowsKey(j); for (const k of rows.keys()) if (k.startsWith(all)) rows.delete(k); await keep.drop(all); };

  // files with only noes in them go first
  const next = (slot: string) => jobs.filter((j) => slotOf(j) === slot && j.state === "waiting").sort((a, b) => Number(a.parts.some((p) => p.source.means === "people")) - Number(b.parts.some((p) => p.source.means === "people")) || a.at - b.at)[0];
  /** What's kept is the truth: another tab may have got on with it. */
  async function read(slot: string, mine: boolean): Promise<void> {
    const heads = await keep.all<ImportJob>(`${slot}/head/`), now = Date.now(), here = new Map(jobs.map((j) => [j.id, j]));
    for (const h of heads) {
      if (now - h.touched > (isLive(h) ? WEEK : DAY)) { void keep.drop(headKey(h)); void keep.drop(rowsKey(h)); here.delete(h.id); continue; }
      const had = here.get(h.id);
      if (mine && had && !had.elsewhere && had.touched >= h.touched) continue;                // this tab's own, and no staler than what's kept
      const cut = h.state === "running" || h.state === "waiting" || h.state === "stuck";       // it was on its way when that page went
      here.set(h.id, { ...h, elsewhere: !mine && isLive(h), state: !cut || !mine ? h.state : now - h.touched < DAY ? "waiting" : "asleep" });
    }
    show([...here.values()].map((j) => (slotOf(j) === slot && mine && j.elsewhere ? { ...j, elsewhere: false } : j)).sort((a, b) => a.at - b.at));
  }
  /** The next one; and once there's none, whatever was put in line in a tab that has closed since. */
  const nextOrLeft = async (slot: string) => next(slot) ?? (await read(slot, true), next(slot));
  const lockOf = (slot: string) => `kanbo-campaigns-import:${slot}`;
  /** Nobody else is at it: this tab has the lock, or can have it now. Not at all while another tab does. */
  const alone = (slot: string, what: () => Promise<void>) => holds.has(slot) ? what() : new Promise<void>((ok, no) => {
    let late = false;
    void lock(lockOf(slot), async () => { if (!late) await what(); }, () => { late = true; no(new CrmError("CRM_CONFLICT", "Another tab is importing. Do it there, or once that tab has finished.")); }).then(ok, no);
  });
  /** What's kept of it, when another tab has got further than this one knows. */
  const further = async (j: ImportJob): Promise<ImportJob | null> => { const h = j.kept ? await keep.get<ImportJob>(headKey(j)) : undefined; return h && h.touched > (get(j.id) ?? j).touched ? h : null; };
  async function run(slot: string): Promise<void> {
    if (busy.has(slot) || !to.has(slot)) return;
    busy.add(slot);
    let look: ReturnType<typeof setInterval> | undefined;
    try {
      await lock(lockOf(slot), async () => {
        clearInterval(look); holds.add(slot);
        if (look !== undefined) await read(slot, true);
        for (let j = await nextOrLeft(slot); j; j = await nextOrLeft(slot)) { const w = send(j.id); work.set(j.id, w); await w; work.delete(j.id); }
        holds.delete(slot);
      }, () => { look = setInterval(() => void read(slot, false), LOOK); void read(slot, false); });
    } finally { clearInterval(look); busy.delete(slot); holds.delete(slot); }
    if (next(slot)) await run(slot);
  }

  const woken = new Set<string>();
  const stop = (id: string): void => { const j = get(id); if (j && (j.state === "running" || j.state === "waiting" || j.state === "asleep")) { set(id, { state: "stopped", why: null, touched: Date.now() }); nudge(); void save(id); } };
  return {
    on: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    all: () => jobs,
    /** Somebody is here: what was cut off goes on. */
    async wake(crm: Pick<Crm, "backend" | "workspaceId" | "me">): Promise<void> {
      const slot = slotOf({ ws: crm.workspaceId, me: crm.me.id });
      to.set(slot, crm.backend);
      if (!woken.has(slot)) { woken.add(slot); await read(slot, true); }
      void run(slot);
    },
    /** Starts it, or puts it in line behind the ones that are on their way. */
    async start(crm: Pick<Crm, "backend" | "workspaceId" | "me">, file: string, parts: { source: NewSource; rows: ImportRow[] }[], left: string[] = []): Promise<string> {
      const now = Date.now(), j: ImportJob = { id: newUuid(), ws: crm.workspaceId, me: crm.me.id, file, at: now, touched: now, state: "waiting", why: null, kept: false, elsewhere: false, left, parts: parts.map((p) => ({ source: { ...p.source, rowsTotal: p.rows.length }, id: null, total: p.rows.length, done: 0, sent: 0, counts: NONE })) };
      to.set(slotOf(j), crm.backend); woken.add(slotOf(j));
      const chunks = parts.flatMap((p, n) => Array.from({ length: Math.ceil(p.rows.length / PIECE) }, (_, i) => [rowsKey(j, n, i), p.rows.slice(i * PIECE, (i + 1) * PIECE)] as const));
      for (const [k, r] of chunks) rows.set(k, r);
      show([...jobs, j]);
      // kept before the first piece goes: from then on a reload finds all of it
      const kept = await inTime((async () => { for (const [k, r] of chunks) if (!(await keep.put(k, r))) return false; return true; })(), 20_000).catch(() => false);
      if (kept) { set(j.id, { kept: true }); await save(j.id); } else void keep.drop(rowsKey(j));
      void run(slotOf(j));
      return j.id;
    },
    stop,
    /** On with it: after a stop, or now rather than in a while. */
    async carryOn(id: string): Promise<void> {
      const j = get(id);
      if (j?.state === "running") return nudge();
      if (!j || !isHeld(j)) return;
      const more = await further(j);
      if (!isHeld(get(id))) return;                                           // pressed twice
      set(id, more && !isLive(more) ? more : { parts: (more ?? j).parts, state: "waiting", why: null, touched: Date.now() });
      void run(slotOf(j));
    },
    /** Every part of it: the yeses it gave go again, and the people and the noes stay. How many yeses that was. (Whoever isn't an admin can only take back what isn't all in, and that's all there is in the way.) */
    async takeBack(id: string): Promise<number> {
      const j = get(id);
      if (!j) return 0;
      if (!isHeld(j)) stop(id);
      await work.get(id);                                                     // the piece on its way lands first
      const slot = slotOf(j), b = to.get(slot)!;
      let n = 0;
      const undo = async () => {
        const { parts } = await further(j) ?? get(id) ?? j;                    // another tab may have made more of it than this one knows
        let some = false, no: CrmError | null = null;
        for (const p of parts) if (p.id !== null) try { n += await b.mktUndoSource(p.id); some = true; } catch (e) { if (e instanceof CrmError && e.code === "CRM_FORBIDDEN" && p.done >= p.total) no = e; else if (!(e instanceof CrmError && e.code === "CRM_NOT_FOUND")) throw e; }
        if (no && !some) throw no;
        set(id, { parts, state: "back", why: null, touched: Date.now() });
        await free(j); await save(id);
      };
      await (isLive(j) && j.kept ? alone(slot, undo) : undo());
      return n;
    },
    /** Seen. */
    forget(id: string): void { const j = get(id); if (!j || isLive(j)) return; show(jobs.filter((x) => x !== j)); void keep.drop(headKey(j)); void free(j); },
  };
}
export type Imports = ReturnType<typeof makeImports>;

/* ------------------------------ this browser's ------------------------------ */
const inBrowser: Keep = {
  put: async (key, value) => (await store("readwrite", (s) => s.put(value, key))) !== undefined,
  get: <T,>(key: string) => store("readonly", (s) => s.get(key) as IDBRequest<T | undefined>),
  all: async <T,>(prefix: string) => (await store("readonly", (s) => s.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)) as IDBRequest<T[]>)) ?? [],
  drop: async (prefix) => { await store("readwrite", (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`))); },
};
/** undefined: private browsing, no room, or a browser that never answers. The import works, it just can't be carried on after a reload. */
function store<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return inTime(new Promise<T | undefined>((done) => {
    try {
      if (typeof indexedDB === "undefined") return done(undefined);
      const open = indexedDB.open("kanbo-campaigns-import", 1);
      open.onupgradeneeded = () => { open.result.createObjectStore("kept"); };
      open.onerror = open.onblocked = () => done(undefined);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const t = db.transaction("kept", mode), r = work(t.objectStore("kept"));
          t.oncomplete = () => { db.close(); done(r.result); };
          t.onabort = t.onerror = () => { db.close(); done(undefined); };
        } catch { db.close(); done(undefined); }
      };
    } catch { done(undefined); }
  }), 10_000).catch(() => undefined);
}
const oneTab: Lock = async (name, work, busy) => {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return work();                                                  // an old browser: two tabs then take turns, and the database keeps count
  const mine = await locks.request(name, { ifAvailable: true }, async (l) => { if (l) await work(); return !!l; });
  if (!mine) { busy(); await locks.request(name, work); }
};
export const imports = makeImports(inBrowser, oneTab);

/** This person's imports in this workspace, oldest first. */
export function useImports(of: Imports = imports): ImportJob[] {
  const crm = useCrm(), ws = crm.workspaceId, me = crm.me.id, all = useSyncExternalStore(of.on, of.all, of.all), at = useRef(crm);
  at.current = crm;
  useEffect(() => { void of.wake(at.current); }, [of, ws, me]);
  return useMemo(() => all.filter((j) => j.ws === ws && j.me === me), [all, ws, me]);
}

/* ------------------------------ the line that says so on every page of Campaigns ------------------------------ */
export const importPath = { page: "campaigns" as const, tab: "contacts" as const, id: "import" };
/** Where it's got to, in a line. */
export function sayJob(j: ImportJob): string {
  const done = num(doneOf(j)), total = num(totalOf(j));
  switch (j.state) {
    case "waiting": return `${j.file} is next.`;
    case "running": return j.why ? `${j.file}: ${done} of ${total} are in. ${j.why}` : `Importing ${j.file}: ${done} of ${total}.`;
    case "stopped": return `${j.file} is stopped, with ${done} of ${total} in.`;
    case "asleep": return `${j.file} stopped halfway, with ${done} of ${total} in.`;
    case "stuck": return `${j.file} stopped, with ${done} of ${total} in. ${j.why ?? ""}`.trim();
    case "back": return `${j.file} was taken back.`;
    default: return `${j.file} is in.`;
  }
}
let strips: symbol[] = [];
const stripsOn = new Set<() => void>(), stripsAre = (next: symbol[]) => { strips = next; stripsOn.forEach((f) => f()); }, hearStrips = (f: () => void) => { stripsOn.add(f); return () => { stripsOn.delete(f); }; };
/** At the top of a page of Campaigns. Says nothing when there's nothing to say, on the page that says it all, or when there's one on the page already. */
export function ImportStrip({ reload, of = imports }: { reload(): void; of?: Imports }): JSX.Element | null {
  const jobs = useImports(of), route = useCrmRoute(), over = jobs.filter((j) => !isLive(j)).length, was = useRef(over), again = useRef(reload);
  const [me] = useState(() => Symbol("strip")), first = useSyncExternalStore(hearStrips, () => strips[0] === me, () => false);
  useLayoutEffect(() => { stripsAre([...strips, me]); return () => stripsAre(strips.filter((x) => x !== me)); }, [me]);
  again.current = reload;
  useEffect(() => { if (over > was.current) again.current(); was.current = over; }, [over]);                    // the lists and their counts are out of date now
  if (!first || (route.page === "campaigns" && route.tab === "contacts" && route.id === "import")) return null;
  const now = jobs.find((j) => j.state === "running") ?? jobs.find((j) => isLive(j) && j.state !== "waiting") ?? jobs.find(isLive) ?? jobs[jobs.length - 1];
  if (!now) return null;
  const live = isLive(now), waiting = jobs.filter((j) => j !== now && j.state === "waiting").length, held = isHeld(now);
  return (
    <div className="kcm-p-strip" data-tone={held ? "warn" : undefined}>
      <p role={now.state === "stuck" ? "alert" : undefined}>{sayJob(now)}{waiting ? ` ${num(waiting)} more ${waiting === 1 ? "file is" : "files are"} waiting.` : ""}{now.elsewhere ? " Another tab has it." : ""}</p>
      {/* a figure that moves every second isn't read out: only that it's begun, stopped or ended */}
      <span className="kck-sr" role="status">{live ? (held ? "" : `Importing ${now.file}. ${now.why ?? ""}`.trim()) : sayJob(now)}</span>
      {now.state === "running" && <Meter value={doneOf(now)} max={totalOf(now)} tone="accent" width={96} label={`${now.file}, so far`} />}
      <CrmLink to={importPath} className="kck-link">{live ? (held ? "See to it" : "See it") : "See what happened"}</CrmLink>
      {held && !now.elsewhere && now.state !== "stuck" && <Button size="sm" onClick={() => void of.carryOn(now.id)}>Carry on</Button>}
      {!live && <IconButton icon="x" size="sm" label="Close" onClick={() => { of.forget(now.id); window.setTimeout(() => { if (document.activeElement === document.body) document.getElementById("main")?.focus({ preventScroll: true }); }, 100); }} />}
    </div>
  );
}
