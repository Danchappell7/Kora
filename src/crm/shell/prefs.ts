/* ============================================================
   KANBO CRM — what this device remembers about the shell: the
   sidebar's width and what's folded away, the theme (the CRM's own,
   light to begin with) and the records you last opened.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { CRM_THEME_KEY, crmThemeChoice, paintTheme, saveCrmTheme, themeOf, type CrmThemeChoice, type ThemeName } from "../../lib/crmTheme";

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* private mode: only this page remembers */ } };

/* ---------------- the sidebar ---------------- */
export const SIDEBAR_MIN = 200, SIDEBAR_MAX = 360, SIDEBAR_DEFAULT = 236;
export interface SidebarPrefs { width: number; collapsed: boolean; closed: string[] }
const SIDEBAR_KEY = "kanbo-crm-sidebar";
export const clampWidth = (w: number): number => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));
export function readSidebar(): SidebarPrefs {
  try {
    const v = JSON.parse(read(SIDEBAR_KEY) ?? "null") as Partial<SidebarPrefs> | null;
    return {
      width: typeof v?.width === "number" && Number.isFinite(v.width) ? clampWidth(v.width) : SIDEBAR_DEFAULT,
      collapsed: v?.collapsed === true,
      closed: Array.isArray(v?.closed) ? v!.closed.filter((x): x is string => typeof x === "string") : [],
    };
  } catch { return { width: SIDEBAR_DEFAULT, collapsed: false, closed: [] }; }
}
export function useSidebarPrefs() {
  const [prefs, setPrefs] = useState(readSidebar);
  useEffect(() => { const t = window.setTimeout(() => write(SIDEBAR_KEY, JSON.stringify(prefs)), 150); return () => window.clearTimeout(t); }, [prefs]);
  // …and on the way out, should they leave before that
  const last = useRef(prefs); last.current = prefs;
  useEffect(() => () => write(SIDEBAR_KEY, JSON.stringify(last.current)), []);
  const patch = useCallback((p: Partial<SidebarPrefs>) => setPrefs((cur) => ({ ...cur, ...p })), []);
  const toggle = useCallback((section: string) => setPrefs((cur) => ({ ...cur, closed: cur.closed.includes(section) ? cur.closed.filter((x) => x !== section) : [...cur.closed, section] })), []);
  return { prefs, patch, toggle };
}

/* ---------------- the theme: the CRM's own, light until someone picks (lib/crmTheme) ---------------- */
export function useCrmTheme(): { theme: ThemeName; choice: CrmThemeChoice; choose(c: CrmThemeChoice): void; flip(): void } {
  const [choice, setChoice] = useState<CrmThemeChoice>(crmThemeChoice);
  const [theme, setTheme] = useState<ThemeName>(() => themeOf(choice));
  useEffect(() => { paintTheme(theme); }, [theme]);
  useEffect(() => {
    setTheme(themeOf(choice));
    if (choice !== "system") return;
    // "Same as this device": as it changes, at dusk say
    let mq: MediaQueryList;
    try { mq = window.matchMedia("(prefers-color-scheme: dark)"); } catch { return; }
    const on = () => setTheme(themeOf("system"));
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, [choice]);
  // changed in another tab: follow
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === CRM_THEME_KEY) setChoice(crmThemeChoice()); };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);
  const choose = useCallback((c: CrmThemeChoice) => { saveCrmTheme(c); setChoice(c); }, []);
  const flip = useCallback(() => choose(theme === "dark" ? "light" : "dark"), [choose, theme]);
  return { theme, choice, choose, flip };
}

/* ---------------- the sidebar's lists, as this person likes them ---------------- */
export type ListOrder = "team" | "mine" | "az";
export interface ListPrefs { listOrder: ListOrder; mine: Id[]; showAll: boolean }
const KEPT_EVENT = "kanbo:crm-kept";
/** (named with the sidebar's own, which signing out leaves be: lib/crmLocal.ts) */
const listsKey = (workspaceId: Id, userId: Id) => `kanbo-crm-sidebar-lists:${workspaceId}:${userId}`;
export function readListPrefs(raw: string | null): ListPrefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<ListPrefs> | null;
    return {
      listOrder: v?.listOrder === "mine" || v?.listOrder === "az" ? v.listOrder : "team",
      mine: Array.isArray(v?.mine) ? v!.mine.filter((x): x is string => typeof x === "string") : [],
      showAll: v?.showAll === true,
    };
  } catch { return { listOrder: "team", mine: [], showAll: false }; }
}
/** Something this person chose, kept on this device: the same everywhere it's used, and in another tab. */
function useKept<T extends object>(key: string, parse: (raw: string | null) => T): [T, (p: Partial<T>) => void] {
  const only = useRef<string | null>(null);                        // private mode: only this page remembers
  const sub = useCallback((cb: () => void) => {
    window.addEventListener(KEPT_EVENT, cb); window.addEventListener("storage", cb);
    return () => { window.removeEventListener(KEPT_EVENT, cb); window.removeEventListener("storage", cb); };
  }, []);
  const raw = useSyncExternalStore(sub, () => read(key) ?? only.current, () => null);
  const kept = useMemo(() => parse(raw), [raw, parse]);
  const patch = useCallback((p: Partial<T>) => {
    only.current = JSON.stringify({ ...parse(read(key) ?? only.current), ...p });
    write(key, only.current);
    window.dispatchEvent(new Event(KEPT_EVENT));
  }, [key, parse]);
  return [kept, patch];
}
export const useListPrefs = (workspaceId: Id, userId: Id) => useKept(listsKey(workspaceId, userId), readListPrefs);

/* ---------------- what's on Home ---------------- */
const readHome = (raw: string | null): { hidden: string[] } => {
  try { const v = JSON.parse(raw ?? "null") as { hidden?: unknown } | null; return { hidden: Array.isArray(v?.hidden) ? v.hidden.filter((x): x is string => typeof x === "string") : [] }; } catch { return { hidden: [] }; }
};
export const useHomeParts = (workspaceId: Id, userId: Id) => useKept(`kanbo-crm-started:parts:${workspaceId}:${userId}`, readHome);   // (beside the first steps put away, which signing out leaves be)

/** The lists in this person's order. `lists` come in the team's; in their own, one they haven't placed yet goes last. */
export function orderLists<T extends { id: Id; name: string }>(lists: T[], p: Pick<ListPrefs, "listOrder" | "mine">): T[] {
  if (p.listOrder === "az") return [...lists].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }));
  if (p.listOrder === "team") return lists;
  const at = new Map(p.mine.map((id, i) => [id, i]));
  return lists.map((l, i) => ({ l, i: at.get(l.id) ?? p.mine.length + i })).sort((a, b) => a.i - b.i).map((x) => x.l);
}
/** Put one before another (null: last), giving the whole order to keep. */
export function placeList(ids: Id[], id: Id, before: Id | null): Id[] {
  if (id === before) return ids;
  const rest = ids.filter((x) => x !== id), i = before ? rest.indexOf(before) : -1;
  rest.splice(i < 0 ? rest.length : i, 0, id);
  return rest;
}

/* ---------------- records you last opened ---------------- */
const RECENT_MAX = 20;
const RECENT_EVENT = "kanbo:crm-recent";
const recentKey = (workspaceId: Id, userId: Id) => `kanbo-crm-recent:${workspaceId}:${userId}`;
const EMPTY: Id[] = [];
const memo = new Map<string, { raw: string | null; ids: Id[] }>();
function recentIds(key: string): Id[] {
  const raw = read(key);
  const had = memo.get(key);
  if (had && had.raw === raw) return had.ids;
  let ids = EMPTY;
  try { const v = JSON.parse(raw ?? "[]"); if (Array.isArray(v)) ids = v.filter((x): x is string => typeof x === "string"); } catch { /* unreadable: start again */ }
  memo.set(key, { raw, ids });
  return ids;
}
export function noteRecent(workspaceId: Id, userId: Id, id: Id): void {
  const key = recentKey(workspaceId, userId);
  const cur = recentIds(key);
  if (cur[0] === id) return;
  write(key, JSON.stringify([id, ...cur.filter((x) => x !== id)].slice(0, RECENT_MAX)));
  window.dispatchEvent(new Event(RECENT_EVENT));
}
export function useRecents(workspaceId: Id, userId: Id): Id[] {
  const key = recentKey(workspaceId, userId);
  const sub = useCallback((cb: () => void) => {
    window.addEventListener(RECENT_EVENT, cb); window.addEventListener("storage", cb);
    return () => { window.removeEventListener(RECENT_EVENT, cb); window.removeEventListener("storage", cb); };
  }, []);
  return useSyncExternalStore(sub, () => recentIds(key), () => EMPTY);
}

/* ---------------- things put away for good ---------------- */
const AWAY_EVENT = "kanbo:crm-away";
const awayHere = new Map<string, string>();                        // private mode: only this page remembers
/** The last one is true once it has been asked back (by Undo, or Help). */
export function usePutAway(key: string): [boolean, () => void, /** Undo */ () => void, boolean] {
  const sub = useCallback((cb: () => void) => { window.addEventListener(AWAY_EVENT, cb); return () => window.removeEventListener(AWAY_EVENT, cb); }, []);
  const v = useSyncExternalStore(sub, () => read(key) ?? awayHere.get(key) ?? null, () => null);
  const put = useCallback((x: string) => { write(key, x); if (read(key) !== x) awayHere.set(key, x); window.dispatchEvent(new Event(AWAY_EVENT)); }, [key]);
  return [v === "1", useCallback(() => put("1"), [put]), useCallback(() => put("0"), [put]), v === "0"];
}
/** Home's first steps, as this person put them away. */
export const startedKey = (workspaceId: Id, userId: Id) => `kanbo-crm-started:${workspaceId}:${userId}`;

/* ---------------- between Kanbo and the CRM ---------------- */
/** Where "Back to Kanbo" goes: the page they came from (entryChunks.ts remembers it as they leave), else Today. */
export function kanboHref(): string {
  try {
    const p = sessionStorage.getItem("kanbo-crm-from");
    if (p && p.startsWith("/") && !p.startsWith("//") && !/^\/crm(\/|$|\?)/.test(p)) return p;
  } catch { /* storage blocked */ }
  return "/today";
}

/* ---------------- a question on its way from ⌘K to the Ask page ---------------- */
const ASK_KEY = "kanbo-crm-ask";
export const ASK_EVENT = "kanbo:crm-ask";
/** ⌘K's "Ask Kanbo “…”": the Ask page takes it as it opens (or at once, if it's already open). */
export function askNext(text: string): void {
  try { sessionStorage.setItem(ASK_KEY, text); } catch { /* storage blocked: the page just opens empty */ }
  window.dispatchEvent(new Event(ASK_EVENT));
}
/** The question waiting to be asked, once. */
export function takeAsk(): string | null {
  try { const t = sessionStorage.getItem(ASK_KEY); if (t) sessionStorage.removeItem(ASK_KEY); return t; } catch { return null; }
}
