/* ============================================================
   KANBO CRM: what sits around a record (notes, tasks, files, calls,
   comments, changes, interactions), read through the store's side cache
   and changed at once here, saved behind, put back if the save fails.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import type { LoadState } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { useCrm, useSide, useWrong } from "../../data/store";
import { pageGoing } from "../../../lib/pageGoing";
import { deleteSettled, deleteWaits, finishDeletes } from "../ask/later";

export type What = "notes" | "comments" | "tasks" | "files" | "calls" | "interactions" | "changes" | "entries";

/** The sentence for anything the CRM throws (its own errors are written for people already). */
export function sayError(e: unknown): string {
  const x = e as { name?: string; message?: string } | null;
  if (x?.name === "CrmError" && x.message) return x.message;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You're offline. Try again when you're back online.";
  return "That didn't save. Try again.";
}

/** Is it in already? A save whose answer never came, or that the phone cut off, may well have got there, and the server can't tell a second one from it.
 *  It's theirs, on this record, with exactly this start. Throws when nobody can say: then nothing is logged either. */
export async function loggedAlready(crm: { backend: CrmBackend; me: { id: Id } }, recordId: Id, kind: Interaction["kind"], at: string, like: (i: Interaction) => boolean = () => true): Promise<Interaction | null> {
  const then = Date.parse(at);
  return (await crm.backend.interactions({ recordIds: [recordId], kinds: [kind], before: new Date(then + 1).toISOString(), limit: some() })).find((i) => i.userId === crm.me.id && i.kind === kind && Date.parse(i.at) === then && like(i)) ?? null;
}
/** …and the call's own page (CrmCall) to it. */
export const pageOfCall = async (crm: { backend: CrmBackend }, recordId: Id, interactionId: Id): Promise<Id | undefined> => (await crm.backend.calls({ recordId, limit: some() })).find((c) => c.interactionId === interactionId)?.id;
/** (A number nobody asked with before. The app answers a question it knows with what it has kept when the signal is poor (data/copy.ts), which would be from before the save.) */
const some = (): number => 100 + Math.floor(Math.random() * 400);

/* A dialog that made something tells the screens behind it, whether or not the server's own ping reaches this tab. */
type Poke = { what: What; recordIds: Id[] };
const pokes = new Set<(p: Poke) => void>();
export function poke(what: What, recordIds: Id[]): void { for (const f of [...pokes]) f({ what, recordIds }); }

export interface Side<T> { data: T | undefined; state: LoadState; error: string | null; reload(): void; set(fn: (d: T | undefined) => T | undefined): void }

/** Something around one record (or, with null, around all of them). */
export function useAround<T>(what: What, recordId: Id | null, load: (b: CrmBackend) => Promise<T>, extra = ""): Side<T> {
  const side = useSide<T>(`rec:${what}:${recordId ?? "all"}:${extra}`, load, recordId ? { recordId, what } : { what });
  const reload = side.reload;
  useEffect(() => {
    const f = (p: Poke) => { if (p.what === what && (!recordId || !p.recordIds.length || p.recordIds.includes(recordId))) reload(); };
    pokes.add(f);
    return () => { pokes.delete(f); };
  }, [what, recordId, reload]);
  return side;
}

/** Change a cached list at once, save behind, and put it back with a message if the save fails. */
export function useQuickSave(): <T, R>(side: Pick<Side<T[]>, "set" | "reload">, change: (list: T[]) => T[], save: () => Promise<R>, settle?: (list: T[], saved: R) => T[]) => Promise<R | undefined> {
  const toast = useToast();
  const t = useRef(toast); t.current = toast;
  return useCallback(async (side, change, save, settle) => {
    side.set((d) => (d ? change(d) : d));
    try {
      const saved = await save();
      if (settle) side.set((d) => (d ? settle(d, saved) : d));
      return saved;
    } catch (e) {
      side.reload();
      t.current.error(sayError(e));
      return undefined;
    }
  }, []);
}

/* ---------------- deleting with a way back ---------------- */

// hidden everywhere at once while its Undo is on screen; it stays hidden once it's really gone
let gone: ReadonlySet<string> = new Set();
const goneSubs = new Set<() => void>();
const setGone = (next: ReadonlySet<string>) => { gone = next; for (const f of [...goneSubs]) f(); };
const subscribeGone = (cb: () => void) => { goneSubs.add(cb); return () => { goneSubs.delete(cb); }; };
/** Things deleted here whose Undo may still be on screen: leave them out of lists. */
export function useGone(): ReadonlySet<string> { return useSyncExternalStore(subscribeGone, () => gone, () => gone); }
export function useWithoutGone<T extends { id: string }>(list: T[] | undefined): T[] | undefined {
  const g = useGone();
  return useMemo(() => (list && g.size ? list.filter((x) => !g.has(x.id)) : list), [list, g]);
}

const hide = (id: string) => setGone(new Set([...gone, id]));
const back = (id: string) => { const n = new Set(gone); n.delete(id); setGone(n); };

/* What's asked for as a page closes usually gets there, not always. So whatever is still waiting for its Undo then is written down, and the
   next visit finishes it. (If it did get there, it simply isn't there to delete.) */
const LEFT = {
  activity: (b: CrmBackend, id: Id) => b.deleteActivity(id), call: (b: CrmBackend, id: Id) => b.deleteCall(id), note: (b: CrmBackend, id: Id) => b.deleteNote(id),
  comment: (b: CrmBackend, id: Id) => b.deleteComment(id), task: (b: CrmBackend, id: Id) => b.deleteTask(id), file: (b: CrmBackend, id: Id) => b.deleteFile(id),
};
type Kind = keyof typeof LEFT;
const leftAt = (kind: Kind, crm: { workspaceId: Id; me: { id: Id } }) => `${kind}:${crm.workspaceId}:${crm.me.id}`;
/** A delete that waits, for the next visit to finish if the page closes first. `settled`: undone, deleted, or it couldn't be and they've been told. */
export const leftBehind = (kind: Kind, crm: { workspaceId: Id; me: { id: Id } }) => ({ waits: (id: Id) => deleteWaits(leftAt(kind, crm), id), settled: (id: Id) => deleteSettled(leftAt(kind, crm), id) });
/** Finishes what the last visit left, as the CRM opens. */
export function useFinishDeletes(): void {
  const { backend, workspaceId, me } = useCrm(), mine = me.id;
  useEffect(() => { for (const kind of Object.keys(LEFT) as Kind[]) void finishDeletes(leftAt(kind, { workspaceId, me: { id: mine } }), (id) => LEFT[kind](backend, id), { hide, back }); }, [backend, workspaceId, mine]);
}

/** Take it off the screen now; delete it for real when its Undo goes. `left`: what it is, for the next visit to finish if the page closes first. */
export function useDeleteWithUndo(): (q: { id: string; message: string; commit(): Promise<unknown>; left?: [kind: Kind, id: Id]; undone?(): void; done?(): void }) => void {
  const toast = useToast(), crm = useCrm();
  const now = useRef({ toast, crm }); now.current = { toast, crm };
  return useCallback(({ id, message, commit, left, undone, done }) => {
    const rest = left ? leftBehind(left[0], now.current.crm) : null, settled = () => { if (left) rest?.settled(left[1]); };
    hide(id); if (left) rest?.waits(left[1]);
    now.current.toast.action(message, "Undo", () => { settled(); back(id); undone?.(); }, {
      onExpire: () => { commit().then(() => { settled(); done?.(); }, (e) => { if (!pageGoing()) settled(); back(id); now.current.toast.error(sayError(e)); }); },
    });
  }, []);
}

/* ---------------- lists that come in pages ---------------- */

export interface Paged<T> {
  items: T[]; done: boolean; state: LoadState; error: string | null; busy: boolean; more(): void; retry(): void; reload(): void;
  /** the first page, as it is this minute; not there until it's read */ live: T[] | undefined;
  /** an older page that didn't come */ olderError: string | null;
  /** a newer copy of one that's here, in its place at once; `fresh`: or one that has just been made */ put(x: T, fresh?: boolean): void;
}
type Dated = { id: string | number; at: string };
type Page<T> = { items: T[]; done: boolean };
const ms = (at: string) => new Date(at).getTime();
/** To read on from something, itself included, since others may have the same moment. (What's in hand already isn't added twice.) */
export const justAfter = (at: string): string => new Date(ms(at) + 1).toISOString();
/** The most one question brings back. */
const MOST = 1000;

/** A newest-first list read a page at a time. The first page stays live; older ones are kept as they were read.
 *  `at`: what it's in order of, when that isn't its `at`. `open`: how the first page is read, when it isn't simply the newest `size`. */
export function usePaged<T extends { id: string | number }>(what: What, recordId: Id | null, extra: string, size: number, load: (b: CrmBackend, before: T | null, limit: number) => Promise<T[]>,
  { at = (x) => (x as unknown as Dated).at, open }: { at?(x: T): string; open?(b: CrmBackend, size: number): Promise<Page<T>> } = {}): Paged<T> {
  const { backend } = useCrm();
  const how = useRef({ load, at, open }); how.current = { load, at, open };
  const key = `${what}:${recordId ?? "all"}:${extra}`;
  const first = useAround<Page<T>>(what, recordId, async (b) => {
    if (how.current.open) return how.current.open(b, size);
    const items = await how.current.load(b, null, size);
    return { items, done: items.length < size };
  }, `p${size}:${extra}`);
  const live = first.data?.items, liveDone = !!first.data?.done;
  const [older, setOlder] = useWrong<{ key: string; items: T[]; done: boolean; error: string | null }>({ key, items: [], done: false, error: null }, "That didn’t load. Try again.");
  const [busy, setBusy] = useState<string | null>(null);
  const mine = older.key === key ? older : { key, items: [] as T[], done: false, error: null };
  const mineRef = useRef(mine); mineRef.current = mine;
  const byNewest = useCallback((a: T, b: T) => ms(how.current.at(b)) - ms(how.current.at(a)) || (typeof a.id === "number" && typeof b.id === "number" ? b.id - a.id : 0), []);
  const items = useMemo(() => {
    if (!mine.items.length) return live ?? [];
    const by = new Map<string | number, T>();
    for (const x of mine.items) by.set(x.id, x);
    for (const x of live ?? []) by.set(x.id, x);
    return [...by.values()].sort(byNewest);
  }, [live, mine.items, byNewest]);
  const done = mine.done || (liveDone && !mine.items.length);
  const itemsRef = useRef(items); itemsRef.current = items;

  // What's new pushes others off the end of the live page. Once older ones have been read under it, those would be in neither.
  const was = useRef<{ key: string; items: T[] }>({ key, items: [] });
  useLayoutEffect(() => {
    const old = was.current;
    was.current = { key, items: live ?? [] };
    if (old.key !== key || !old.items.length || !live?.length) return;
    const there = new Set(live.map((x) => x.id)), end = ms(how.current.at(live[live.length - 1]));
    const off = old.items.filter((x) => !there.has(x.id) && ms(how.current.at(x)) <= end);
    // (this page is all there is by now; or all of it is new, and nobody knows how many came in between: then it's read on from here again)
    const again = liveDone || !old.items.some((x) => there.has(x.id));
    if (!off.length && !again) return;
    setOlder((o) => {
      if (o.key !== key || (!o.items.length && !o.done)) return o;
      return again ? { key, items: [], done: false, error: null } : { ...o, items: [...off, ...o.items.filter((x) => !off.some((y) => y.id === x.id))] };
    });
  }, [key, live, liveDone]);

  const busyRef = useRef<string | null>(null), keyRef = useRef(key); keyRef.current = key;
  const more = useCallback(() => {
    const last = itemsRef.current[itemsRef.current.length - 1];
    if (busyRef.current === key || !last || mineRef.current.done) return;
    busyRef.current = key;
    setBusy(key);
    const fresh = (page: T[]) => { const seen = new Set([...mineRef.current.items, ...itemsRef.current].map((x) => x.id)); return page.filter((x) => !seen.has(x.id)); };
    void (async () => {
      let page = await how.current.load(backend, last, size), asked = size;
      // (a whole page of what's here already: that many share the last one's moment)
      if (page.length >= size && size < MOST && !fresh(page).length) page = await how.current.load(backend, last, asked = MOST);
      return { page, asked };
    })().then(
      // (still nothing new means the server can't go further back)
      ({ page, asked }) => { if (keyRef.current === key) { const add = fresh(page); setOlder((o) => ({ key, items: [...(o.key === key ? o.items : []), ...add], done: page.length < asked || !add.length, error: null })); } },
      (e) => { if (keyRef.current === key) setOlder((o) => ({ key, items: o.key === key ? o.items : [], done: false, error: sayError(e) })); },
    ).finally(() => { if (busyRef.current === key) { busyRef.current = null; setBusy(null); } });
  }, [backend, key, size]);
  const retry = useCallback(() => { if (mineRef.current.error) more(); else first.reload(); }, [first, more]);
  const setFirst = first.set;
  const put = useCallback((x: T, fresh = false) => {
    const is = (y: T) => y.id === x.id, when = (y: T) => ms(how.current.at(y));
    setFirst((d) => {
      if (!d) return d;
      const rest = d.items.filter((y) => !is(y)), last = rest[rest.length - 1];
      // (one from further back than this page goes isn't put on it: it would look as though all in between had been read)
      return rest.length < d.items.length || (fresh && (d.done || !last || when(x) >= when(last))) ? { ...d, items: [x, ...rest].sort(byNewest) } : d;
    });
    setOlder((o) => (o.key === key && o.items.some(is) ? { ...o, items: o.items.map((y) => (is(y) ? x : y)) } : o));
  }, [key, setFirst, byNewest]);
  return { items, live, done, state: first.state, error: first.error ?? mine.error, olderError: mine.error, busy: busy === key, more, retry, reload: first.reload, put };
}

/** The first page of a record's email, meetings and calls: everything still to come and, under it, the newest that have happened.
 *  They're given out latest first, so a diary booked months ahead would fill a page with the meetings furthest off, and leave out both
 *  the very next one and all there has been. One question is enough for most. */
export async function toNowAndBack(b: Pick<CrmBackend, "interactions">, q: { recordIds?: Id[]; kinds?: Interaction["kind"][] }, size: number): Promise<Page<Interaction>> {
  const now = Date.now(), found = new Map<Id, Interaction>();
  for (let before: string | undefined, limit = size; ; limit = limit < 200 ? 200 : 500) {
    const page = await b.interactions({ ...q, before, limit }), had = found.size;
    for (const i of page) found.set(i.id, i);
    const items = [...found.values()], done = page.length < limit || found.size === had;
    if (done || items.filter((i) => ms(i.at) <= now).length >= Math.min(size, 20)) return { items, done };
    before = page[page.length - 1].at;
  }
}

/* ---------------- looking through more than is here ---------------- */

/** The words of a search a moment after typing stops: what's here answers at once, these go to the server. */
export function useSettled(words: string, wait = 250): string {
  const [settled, setSettled] = useState(words);
  useEffect(() => { const t = window.setTimeout(() => setSettled(words), wait); return () => window.clearTimeout(t); }, [words, wait]);
  return settled;
}

/** What's about the records a search names, since a note or a call needn't say who it's about. */
export async function aboutNamed<T>(b: CrmBackend, q: string, read: (recordId: Id) => Promise<T[]>): Promise<T[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const named = (await b.search(q, { limit: 10 })).filter((r) => words.every((w) => r.name.toLowerCase().includes(w)));
  return (await Promise.all(named.map((r) => read(r.id)))).flat();
}
