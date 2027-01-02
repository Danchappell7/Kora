/* ============================================================
   KANBO CRM — what was last read, kept on this phone (in the app only:
   CrmApp.tsx puts it round the real backend). The CRM opens with it at
   once, and reads everything afresh behind it. Without a signal, or
   when nothing answers, it's there to read, and the page says from when
   it is (shell/Shell.tsx). Nothing is saved through it: a change needs
   Kanbo itself. Signing out forgets all of it (lib/crmLocal.ts).
   ============================================================ */
import type { CrmEntry, CrmRecord, Id } from "../../../supabase/functions/_shared/crm/types";
import { CrmError, notInCopy, type Boot, type CrmBackend, type LiveEvent } from "./backend";
import { keeper, type Kept, type Line, type Shelf } from "./copyShelf";
import { cantReach, offline } from "./remoteRows";

type Call = keyof CrmBackend;
/** The questions whose answers are kept, each under what was asked. (Not: searching, the text of emails, what's read whole for an
 *  export, who was merged into whom. Without a connection those say that they need one.) */
const KEPT: ReadonlySet<string> = new Set<Call>(["interactions", "interaction", "notes", "comments", "entryComments", "commentCounts", "entriesOfRecord", "tasks", "changes", "files", "calls", "notices", "reports", "activityCounts",
  "activityKinds", "taskProjects", "emailTemplates", "noteTemplates", "callTemplates", "enrollments", "outbox", "prompts", "mailAccounts", "workflowVersions", "runs", "seesRuns"]);
/** What gives no answer to wait for. (The compiler asks for a new one of these to be named here.) */
type Passing = { [K in Call]-?: NonNullable<CrmBackend[K]> extends (...a: never[]) => Promise<unknown> ? never : K }[Call];
const PASSING: Record<Exclude<Passing, "subscribe">, true> = { kind: true, deleteOnLeave: true, saveOnLeave: true };
/** Of what isn't kept, these only look. All the rest changes something. */
const LOOKS = /^(search|everything|thread|fileUrl|duplicates|optOuts|mergedInto|chats?$|imports?$|aiProfile|activityRecords)/;
/** Is it asked to change something, or only to look? (For a refusal: closing.ts. What Campaigns and the AI read, and what's done without anybody asking, isn't somebody's change either.) */
const ANSWERED_HERE: ReadonlySet<string> = new Set<Call>(["boot", "records", "entries", "recordsById", "subscribe"]);
const ALSO_LOOKS = /^(mkt(Setup|Contacts?|Campaigns?|Report|ReportPeople|Count|Check|Pump|Canva(Design|Designs|File|Export)?)|attachmentUrl|sendAsAddresses|runsGoing|wouldUndo|ownedBy|forgottenAmong|markNoticesRead|summarizeRecord)$/;
export const isChange = (call: string): boolean => !(ANSWERED_HERE.has(call) || KEPT.has(call) || call in PASSING || LOOKS.test(call) || ALSO_LOOKS.test(call));
/** Everything an opening has to have: one kept by an older version of the app, without something this one reads, isn't used. (Named by the compiler, too.) */
type Needed = { [K in keyof Boot]-?: object extends Pick<Boot, K> ? never : K }[keyof Boot];
const NEEDED: Record<Needed, true> = { workspaceId: true, me: true, members: true, settings: true, objects: true, attributes: true, lists: true, views: true, rules: true, favorites: true, dashboards: true, sequences: true, workflows: true,
  mailboxes: true, unread: true, functions: true, ai: true };

/** With nothing on the screen yet, and a copy to put there: this long is all the real answer gets first. */
export const QUICK_MS = 250;
/** Anything else may take this long before what's kept goes up: longer on a line that's always slow, and just after something was saved. */
export const SLOW_MS = 3000;
const SLOW_MOST_MS = 10_000, AFTER_SAVING_MS = 15_000, SAVED_LATELY_MS = 60_000;
/** Nothing answers: Kanbo is tried again after this many seconds, and at once when the phone says there's a connection. */
const TRY_AFTER = [5, 10, 20, 40, 60];
const DAY = 86_400_000;

/* ------------------------------ what the page says about it ------------------------------ */
/** While nothing answers: the time of the oldest thing on the page that came from here. Null: there's nothing to say. */
let shownFrom: number | null = null;
const heard = new Set<() => void>();
const show = (at: number | null) => { if (at === shownFrom) return; shownFrom = at; heard.forEach((f) => f()); };
export const copyShown = (): number | null => shownFrom;
export const onCopyShown = (f: () => void): (() => void) => { heard.add(f); return () => { heard.delete(f); }; };
let turn: () => void = () => {};
let old: () => boolean = () => false;
/** Is any of what's on the screen from here, and its real answer still to come? (Also on a slow line, where the page says nothing about it.) */
export const copyUp = (): boolean => old();
/** Another page: how old the last one's notes and emails were doesn't count any more. */
export const copyPageTurned = (): void => turn();

/** One question, written down: the same one asked tomorrow is the same. (Home asks for the meetings of the coming week. So a time that's
 *  still to come, and any time in a report, is so many days from today.) */
export function questionOf(call: string, args: unknown[], now = Date.now()): string {
  const today = new Date(now).setHours(0, 0, 0, 0);
  return `${call}|${JSON.stringify(args, (_, v: unknown) => {
    if (typeof v === "function") return undefined;
    if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) return v;
    const t = Date.parse(v);
    return t > now - 5 * 60_000 || call === "activityCounts" ? `day ${Math.floor((t - today) / DAY)}` : v;
  })}`;
}

/* ------------------------------ asking ------------------------------ */
type Timer = ReturnType<typeof setTimeout>;
interface Asked { start: number; /** the last sign of an answer to it */ beat: number; /** what's kept went up instead */ late: boolean }
const asked = (): Asked => ({ start: Date.now(), beat: 0, late: false });
const BOOT = "boot|", TABLE = "table|", BY_ID = "byId|";
const recordTable = (r: CrmRecord) => `r:${r.objectId}`, entryTable = (e: CrmEntry) => `e:${e.listId}`;
const codeOf = (e: unknown) => (e instanceof CrmError ? e.code : null);
/** No answer came. (Opening is so many questions at once that Kanbo being unwell shows there first.) */
const lost = (k: string, e: unknown) => codeOf(e) === "OFFLINE" || (k === BOOT && codeOf(e) === "UNKNOWN");
/** Null: nothing at all has come of it for so long. */
const inTime = <T>(answer: Promise<T>, q: Asked, ms: number) => new Promise<{ v: T } | null>((done, fail) => {
  let t: Timer;
  const see = () => { const left = Math.max(q.start, q.beat) + ms - Date.now(); if (left > 0) t = setTimeout(see, left); else done(null); };
  see();
  answer.then((v) => { clearTimeout(t); done({ v }); }, (e: unknown) => { clearTimeout(t); fail(e); });
});

/** `raw`, with what it last said kept under `who` (a person and a workspace). `still`: are they signed in as they were? */
export function withCopy(raw: CrmBackend, who: string, shelf: Shelf, still: () => boolean = () => true): CrmBackend {
  const copy = keeper(who, shelf, still);
  let workspace: Id | null = null, onReconnect: (() => void) | undefined;
  /** how it's set up: as Kanbo last said it, or as it was kept */
  let model: Kept<Boot> | null = null;
  /** The last opening, over or not. What Kanbo says then (who's asking, which workflows are on) is needed for all the rest. */
  let opening: Promise<unknown> | null = null, opened = false, openedAt = 0;
  /** away: nothing answers, since `awayFrom`. lied: the phone said there's no connection, and an answer came all the same. */
  let away = false, awayFrom = 0, tries = 0, wasBack = 0, trying: Timer | null = null, lied = false;
  /** While what's on the screen is read afresh: what Kanbo said after this needn't be asked again. */
  let mending: number | null = null;
  /** how long an answer takes, and when something was last saved */
  let usual = 0, saved = 0;
  /** stale: whose answer on the screen came from here, and from when it is. asking: being asked now. real: when Kanbo last answered it */
  const stale = new Map<string, number>(), asking = new Map<string, { q: Asked; p: Promise<unknown> }>(), real = new Map<string, number>();
  const off = () => offline() && !lied;
  const say = () => show(away && stale.size ? Math.min(...stale.values()) : null);
  const turned = () => { for (const k of [...stale.keys()]) if (k !== BOOT && !k.startsWith(TABLE)) stale.delete(k); say(); };

  /* ---------- is Kanbo there? ---------- */
  const stopTrying = () => { if (trying) clearTimeout(trying); trying = null; };
  const tryLater = () => { if (workspace) trying ??= setTimeout(() => { trying = null; if (away) tryNow(); }, TRY_AFTER[Math.min(tries++, TRY_AFTER.length - 1)]! * 1000); };
  const tryNow = (atOnce = false) => {
    stopTrying();
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (!hidden && workspace && (atOnce || !asking.has(BOOT) || Date.now() - openedAt >= 15_000)) open().catch(() => {});
    tryLater(); // (a question may never be answered at all; the first answer ends the trying)
  };
  const gone = () => { if (!away) { away = true; awayFrom = Date.now(); if (awayFrom - wasBack > 2 * 60_000) tries = 0; } tryLater(); say(); };
  /** What's on the screen from here is read afresh. */
  const mend = (since: number) => {
    mending = since;
    try { onReconnect?.(); } catch (e) { setTimeout(() => { throw e; }); } finally { mending = null; }
    for (const k of [...stale.keys()]) if (!asking.has(k)) stale.delete(k); // (nobody has it on the screen any more)
    say();
  };
  /** An answer came, whatever it was to. `late`: what's kept is up in its place. */
  const answers = (late = false) => {
    const was = away;
    if (offline()) lied = true;
    if (was) { away = false; wasBack = Date.now(); stopTrying(); }
    if (was && (late || stale.size)) mend(awayFrom); else if (late) mend(0); else say();
  };
  if (typeof window !== "undefined") {
    // (the screens hear it too, and are given what's kept: they read it all afresh once Kanbo has answered)
    window.addEventListener("online", () => { if (away) setTimeout(() => { if (away) tryNow(true); }); });
    window.addEventListener("offline", () => { lied = false; });
    document.addEventListener("visibilitychange", () => { if (away && document.visibilityState !== "hidden") tryNow(true); });
  }

  /** The real question. `sign`: some of the answer is here, and the rest is coming. */
  function ask<T>(k: string, go: (sign: () => void) => Promise<T>, q: Asked): Promise<T> {
    const sign = () => { if (!q.beat) usual = Math.max(Date.now() - q.start, usual / 2); q.beat = Date.now(); };
    const landed = () => { if (asking.get(k)?.q === q) asking.delete(k); };
    const run = async () => { if (k !== BOOT && !opened) await ready(); return go(sign); };
    const p = run().then((v) => { landed(); sign(); if (!k.startsWith(BY_ID)) real.set(k, Date.now()); stale.delete(k); answers(q.late); return v; }, (e: unknown) => { landed(); throw e; });
    asking.set(k, { q, p });
    return p;
  }
  function open(q = asked()): Promise<Boot> {
    openedAt = Date.now();
    const p = ask(BOOT, () => raw.boot(workspace!).then(bootCame), q);
    opening = p.catch((e: unknown) => {
      if (codeOf(e) !== "CRM_FORBIDDEN") return;
      // not theirs to open any more: nothing of it stays here, and a page that's open on what was kept hears it
      const tell = away || stale.has(BOOT);
      copy.forget(); model = null; stale.clear(); real.clear(); away = false; stopTrying(); say();
      if (tell) onReconnect?.();
    });
    return p;
  }
  /** Nothing else is asked before Kanbo has been opened, or couldn't be. */
  const ready = async (): Promise<void> => { if (!opening && workspace) open().catch(() => {}); await opening; };
  /** How it's set up now. What they can't open any more goes from this phone too. */
  function bootCame(b: Boot): Boot {
    const swap = (had?: Boot) => {
      const less = had ? [...had.objects.filter((o) => !b.objects.some((x) => x.id === o.id)).map((o) => `r:${o.id}`), ...had.lists.filter((l) => !b.lists.some((x) => x.id === l.id)).map((l) => `e:${l.id}`)] : [];
      if (less.length) copy.dropTables(less);
      copy.keep(BOOT, b);
    };
    if (model) swap(model.v); else void copy.answer<Boot>(BOOT).then((c) => { if (model?.v === b) swap(c?.v); }); // (the phone's storage holds nothing up)
    model = { at: Date.now(), v: b }; opened = true;
    return b;
  }
  const keptModel = async (): Promise<Kept<Boot> | null> => {
    const c = model ?? await copy.answer<Boot>(BOOT);
    return (model ??= c && Object.keys(NEEDED).every((x) => x in c.v) ? c : null);
  };

  const quick = (k: string) => (k === BOOT || k.startsWith(TABLE)) && !real.has(k);
  const patience = () => (Date.now() - saved < SAVED_LATELY_MS ? AFTER_SAVING_MS : Math.min(SLOW_MOST_MS, Math.max(SLOW_MS, usual * 2)));

  /** The real answer; or what was kept of it, when there's no other for now. */
  async function answered<T>(k: string, start: (q: Asked) => Promise<T>, kept: () => Promise<Kept<T> | null>): Promise<T> {
    if (mending !== null) {
      const now = asking.get(k);
      if (now && now.q.start > saved) { now.q.late = false; return now.p as Promise<T>; }
      if ((real.get(k) ?? 0) > Math.max(saved, mending)) { const c = await kept(); if (c) return c.v; }
    }
    const fromHere = async () => { const c = await kept(); if (c) { stale.set(k, c.at); say(); } return c; };
    // nobody answers, or it's only being opened: at once
    if (off() || (mending === null && (away || (!!opening && !opened && k !== BOOT)))) {
      const c = await fromHere();
      if (c) { if (off()) gone(); return c.v; }
      if (off()) throw cantReach();
    }
    const q = asked(), answer = start(q), long = inTime(answer, q, patience());
    let came = false;
    answer.then(() => { came = true; }, () => {});
    long.catch(() => {});
    /** what's kept is up. When nothing comes of the question for longer still, Kanbo is taken for away */
    const watch = () => { long.then((x) => { if (!x) gone(); }, (e: unknown) => { if (lost(k, e)) gone(); }); };
    try {
      if (stale.has(k)) { watch(); return await answer; } // (what's kept is on the screen already: only the real answer is worth having)
      const first = await (quick(k) ? inTime(answer, q, QUICK_MS) : long);
      if (first) return first.v;
    } catch (e) {
      if (codeOf(e) === "CRM_NOT_FOUND") copy.drop(k);
      const c = lost(k, e) ? await fromHere() : null;
      if (!c) throw e;
      gone();
      return c.v;
    }
    q.late = true;
    const c = await fromHere();
    if (c && !came) { watch(); return c.v; }
    if (c) { stale.delete(k); say(); } // (the real one came while this was being looked for)
    q.late = false;
    return answer;
  }

  const rowsOf = <T extends Line>(key: string, home: (r: T) => string, read: (onPage: (rows: T[]) => void) => Promise<T[]>, onPage?: (rows: T[]) => void): Promise<T[]> => {
    const k = TABLE + key, came = new Map<Id, T>();
    return answered<T[]>(k, (q) => ask(k, async (sign) => { const asked = copy.now(), rows = await read((page) => { sign(); for (const r of page) came.set(r.id, r); onPage?.(page); }); copy.keepTable(key, rows, asked); return rows; }, q),
      // (some of its pages may have come before the rest got lost: those are newer)
      async () => { const c = await copy.table<T>(key, home); return c && { at: c.at, v: came.size ? [...new Map([...c.v, ...came.values()].map((r) => [r.id, r])).values()] : c.v }; });
  };

  type Any = (...a: never[]) => unknown;
  const own: Partial<Record<Call, Any>> = {
    boot: (ws: Id) => { workspace = ws; return answered<Boot>(BOOT, open, keptModel); },
    records: (objectId: Id, onPage?: (rows: CrmRecord[]) => void) => rowsOf<CrmRecord>(`r:${objectId}`, recordTable, (page) => raw.records(objectId, page), onPage),
    entries: (listId: Id, onPage?: (rows: CrmEntry[]) => void) => rowsOf<CrmEntry>(`e:${listId}`, entryTable, (page) => raw.entries(listId, page), onPage),
    recordsById: (ids: Id[]) => {
      const k = BY_ID + ids.join();
      return answered<CrmRecord[]>(k, (q) => ask(k, async () => { const rows = await raw.recordsById(ids); copy.keepRows(rows, recordTable); return rows; }, q), async () => {
        const c = await copy.byIds(ids, (model?.v.objects ?? []).map((o) => `r:${o.id}`));
        if (c?.v.not.length) notInCopy.set(c.v.rows, c.v.not);
        return c && { at: c.at, v: c.v.rows };
      });
    },
    subscribe: (ws: Id, cb: (e: LiveEvent) => void, opts: { onReconnect?: () => void } = {}) => {
      onReconnect = opts.onReconnect; turn = turned; old = () => stale.size > 0;
      const stop = (raw.subscribe as (w: Id, c: (e: LiveEvent) => void, o: object) => () => void)(ws, (e) => {
        if (e.type === "records") { copy.keepRows(e.upserted, recordTable); copy.dropRows(e.deleted); } else if (e.type === "entries") { copy.keepRows(e.upserted, entryTable); copy.dropRows(e.deleted); }
        cb(e);
      }, { ...opts, onReconnect: () => { if (away) tryNow(true); else opts.onReconnect?.(); } });
      return () => { onReconnect = undefined; stopTrying(); away = false; stale.clear(); real.clear(); say(); stop(); };
    },
  };
  /** What a change gave back is newer than what's kept. */
  const changed = (call: string, args: unknown[], r: unknown) => {
    saved = Date.now();
    if (call === "saveRecords") { const x = r as { saved: CrmRecord[]; related: CrmRecord[] }; copy.keepRows([...x.saved, ...x.related], recordTable); }
    else if (call === "saveEntries") copy.keepRows(r as CrmEntry[], entryTable);
    else if (call === "mergeRecords") { copy.keepRows([r as CrmRecord], recordTable); copy.dropRows([args[1] as Id]); }
    else if (call === "deleteRecords" || call === "deleteEntries") copy.dropRows(args[0] as Id[]);
  };
  const made = new Map<string, Any>();
  return new Proxy(raw, { get: (target, name) => {
    const v = Reflect.get(target, name) as unknown;
    if (typeof v !== "function" || typeof name !== "string") return v;
    const had = made.get(name);
    if (had) return had;
    const go = (...a: unknown[]) => (v as (...x: unknown[]) => Promise<unknown>).apply(target, a);
    const f: Any = own[name as Call] ?? (name in PASSING ? go
      : KEPT.has(name) ? (...a: unknown[]) => { const k = questionOf(name, a); return answered(k, (q) => ask(k, async () => { const x = await go(...a); copy.keep(k, x); return x; }, q), () => copy.answer(k)); }
        // all the rest needs Kanbo itself, and hears at once when there's no connection. (Sent at once, too: a delete may be on its way as the page closes)
        : (...a: unknown[]) => (off() ? Promise.reject(cantReach()) : (opened ? go(...a) : ready().then(() => go(...a))).then((x) => { if (!LOOKS.test(name)) changed(name, a, x); answers(); return x; })));
    made.set(name, f);
    return f;
  } });
}
