/* ============================================================
   KANBO — before a meeting: several tabs of Kanbo, and one that looks
   after it. The one in front takes it over (a browser lets hidden tabs
   look at the clock only once a minute); when it's closed the next one
   has it. Web Locks where there are any, which a browser lets go of by
   itself however a tab ends; where not (or where it refuses them), a
   claim in localStorage that has to be renewed. And the store itself:
   what can't be written there stays in this tab, which then is alone.
   ============================================================ */
import { TABS } from "./soon";

const own = new Map<string, unknown>();
/** Into the browser's store; and where that's full or blocked, into this page. Says whether it's in the store, where the other tabs see it. */
export function put(key: string, x: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(x)); own.delete(key); return true; } catch { own.set(key, x); return false; }
}
/** In this page only. */
export const putOwn = (key: string, x: unknown): void => { own.set(key, x); };
const stored = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } };
/** What's in the store, and what only this page has: whichever is newer (`at`), or both together where nothing has a time. */
export function get<T extends object>(key: string): T | null {
  const there = stored(key), a = there && typeof there === "object" ? there as T & { at?: number } : null, b = own.get(key) as T & { at?: number } | undefined;
  if (!a || !b) return b ?? a;
  return typeof b.at === "number" ? ((a.at ?? 0) > b.at ? a : b) : { ...a, ...b };
}
/** Out of both. */
export const drop = (key: string): void => { own.delete(key); try { localStorage.removeItem(key); } catch { /* blocked: it isn't there either */ } };
/** They've gone, or somebody else has come: nothing stays in the page. */
export const dropOwn = (): void => own.clear();

export interface Tabs {
  /** this tab looks after it */
  mine(): boolean;
  /** the tabs that are in front, by name */
  front(): Promise<string[]>;
  /** it came to the front, or left it; or it's time to renew the claim */
  look(): void;
  stop(): void;
}
export const inFront = (): boolean => document.visibilityState !== "hidden";

/** This tab's own name, the same after a reload. It's out of the store while the page is open: a tab that's duplicated copies the store, and must not have the name too. */
const NAME = "kanbo-soon-tab";
export function tabName(): { name: string; stop(): void } {
  const take = () => { try { const n = sessionStorage.getItem(NAME); sessionStorage.removeItem(NAME); return n; } catch { return null; } };
  const name = take() || Math.random().toString(36).slice(2, 12), leave = () => { try { sessionStorage.setItem(NAME, name); } catch { /* a new one, then */ } }, back = () => { take(); };
  window.addEventListener("pagehide", leave); window.addEventListener("pageshow", back);
  return { name, stop: () => { window.removeEventListener("pagehide", leave); window.removeEventListener("pageshow", back); } };
}

export function tabsFor(uid: string, tab: string, taken: () => void): Tabs {
  if (typeof navigator === "undefined" || !navigator.locks) return byClaims(uid, tab, taken);
  let over = false;
  let way = byLocks(uid, tab, taken, () => { if (over) return; way.stop(); way = byClaims(uid, tab, taken); });
  return { mine: () => way.mine(), front: () => way.front(), look: () => way.look(), stop: () => { over = true; way.stop(); } };
}

/** `refused`: this browser gives out no locks here (its storage is blocked). */
function byLocks(uid: string, tab: string, taken: () => void, refused: () => void): Tabs {
  const LEAD = `kanbo-soon:${uid}`, FRONT = `kanbo-soon-front:${uid}:`, locks = navigator.locks;
  let over = false, leads = false, turn = 0, wait: AbortController | null = null, free: (() => void) | null = null;
  let front: (() => void) | null = null, fronting = false;
  const take = (steal: boolean) => {
    const at = ++turn; let had = false;
    wait?.abort(); wait = steal ? null : new AbortController();
    locks.request(LEAD, steal ? { steal: true } : { signal: wait!.signal }, () => {
      if (over || at !== turn) return undefined;
      had = leads = true; taken();
      return new Promise<void>((done) => { free = done; });
    }).catch((e: unknown) => {
      // (AbortError: another tab came to the front and has it, or this wait was given up. InvalidStateError: the page is going)
      if (!over && !["AbortError", "InvalidStateError"].includes((e as Error | null)?.name ?? "")) refused();
    }).then(() => {
      if (at !== turn) return;
      leads = false; free = null;
      if (had && !over) take(false);   // (in the line again, for when that one is closed)
    });
  };
  const look = () => {
    if (over) return;
    if (!inFront()) { front?.(); return; }
    if (!leads) take(true);
    if (fronting) return;
    fronting = true; let had = false;
    locks.request(FRONT + tab, () => { if (over || !inFront()) return undefined; had = true; return new Promise<void>((done) => { front = done; }); }).catch(() => {}).then(() => { front = null; fronting = false; if (had) look(); });
  };
  if (inFront()) look(); else take(false);
  let was = inFront();
  return {
    mine: () => leads,
    front: async () => ((await locks.query()).held ?? []).flatMap((l) => (l.name?.startsWith(FRONT) ? [l.name.slice(FRONT.length)] : [])),
    look: () => { if (inFront() !== was) { was = inFront(); look(); } },
    stop: () => { over = true; leads = false; wait?.abort(); free?.(); front?.(); },
  };
}

/** A tab in front renews its word every few seconds, one that isn't once a minute at best. */
const AGAIN = 10_000, FRONT_GONE = 45_000, LEAD_GONE = 150_000;
interface Claim { lead: string; at: number; front: Record<string, number> }

function byClaims(uid: string, tab: string, taken: () => void): Tabs {
  const KEY = TABS + uid;
  const read = (): Claim => { const c = get<Claim>(KEY); return c && typeof c.lead === "string" && c.front && typeof c.front === "object" ? { ...c, front: { ...c.front } } : { lead: "", at: 0, front: {} }; };
  const write = (c: Claim) => put(KEY, c);   // (blocked: then every tab is alone, and looks after itself)
  let was = false, leads = false;
  const look = () => {
    const c = read(), now = Date.now(), here = inFront(), came = here && !was; was = here;
    const old = (at: number | undefined, ms: number) => !(now - (at ?? 0) < ms);
    for (const [t, at] of Object.entries(c.front)) if (old(at, FRONT_GONE)) delete c.front[t];
    const lead = came || !c.lead || old(c.at, LEAD_GONE) || c.lead === tab, had = leads && c.lead === tab;
    const changed = (lead && (c.lead !== tab || old(c.at, AGAIN))) || here !== (tab in c.front) || (here && old(c.front[tab], AGAIN));
    leads = lead;
    if (here) c.front[tab] = now; else delete c.front[tab];
    if (lead) { c.lead = tab; c.at = now; }
    if (changed) write(c);
    if (lead && !had) taken();
  };
  const leave = () => { const c = read(); delete c.front[tab]; if (c.lead === tab) { c.lead = ""; c.at = 0; } if (c.lead || Object.keys(c.front).length) write(c); else drop(KEY); leads = false; was = false; };
  window.addEventListener("pagehide", leave);
  look();
  return {
    mine: () => leads && read().lead === tab,
    front: async () => Object.entries(read().front).filter(([, at]) => Date.now() - at < FRONT_GONE).map(([t]) => t),
    look,
    stop: () => { window.removeEventListener("pagehide", leave); leave(); },
  };
}
