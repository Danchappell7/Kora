/* ============================================================
   KANBO — Calendar: how somebody likes it. Kept on this device, for
   each account; everything has a default, and anything odd in the
   store is left out.
   ============================================================ */
import { useCallback, useEffect, useState } from "react";
import { isDay, isZone, localZone } from "./days";
import type { CalView } from "./types";

export interface CalPrefs {
  view: CalView;
  /** how many days the day grid shows (7 = a week, from the day it starts on) */
  days: number;
  /** 0 Sunday · 1 Monday · 6 Saturday */
  startsOn: 0 | 1 | 6;
  weekends: boolean;
  weekNumbers: boolean;
  /** events you've said no to */
  declined: boolean;
  /** tasks on the calendar */
  tasks: boolean;
  /** the day grid's density: pixels for an hour */
  hourPx: number;
  twelve: boolean;
  /** zones beside your own, at most three, and what somebody calls them ("New York office") */
  zones: string[];
  zoneNames: Record<string, string>;
  /** the zone their days stay in, whatever the computer's is (null: the computer's) */
  home: string | null;
  /** the zone the computer was in last time */
  seenZone: string | null;
  /** the calendar new events go in */
  defaultCal: string | null;
  /** what the last thing made was */
  makes: "event" | "task";
  /** a new event's length */
  length: number;
  side: boolean;
  /** the all-day row shows everything */
  allDayOpen: boolean;
  /** calendars hidden for now are in lib/calendars (HIDDEN_CALENDARS_KEY), as before */
  /** teammates whose busy times stay beside yours */
  beside: string[];
  /** the panel at the right stays open, where there's room for three (panel/fit) */
  detail: boolean;
  /** colours of somebody's own for calendars, by key: on this device, and only in Kanbo */
  colors: Record<string, string>;
  /** parts of the left panel that are folded away */
  folded: string[];
}
export const HOUR_MIN = 28, HOUR_MAX = 120, ZONES_MAX = 3;
export const DEFAULTS: CalPrefs = {
  view: "days", days: 7, startsOn: 1, weekends: true, weekNumbers: false, declined: false, tasks: true, hourPx: 48, twelve: false, zones: [], zoneNames: {}, home: null, seenZone: null,
  defaultCal: null, makes: "event", length: 30, side: true, allDayOpen: false, beside: [], detail: true, colors: {}, folded: [],
};
export const prefsKey = (uid: string | undefined) => `kanbo-cal-prefs:${uid || "local"}`;

export function cleanPrefs(raw: unknown): CalPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, d = DEFAULTS;
  const bool = (k: keyof CalPrefs) => (typeof r[k] === "boolean" ? r[k] as boolean : d[k] as boolean);
  const num = (k: keyof CalPrefs, lo: number, hi: number) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? Math.min(hi, Math.max(lo, Math.round(r[k] as number))) : d[k] as number);
  const list = (k: keyof CalPrefs, ok: (x: string) => boolean, most: number) => (Array.isArray(r[k]) ? [...new Set((r[k] as unknown[]).filter((x): x is string => typeof x === "string" && ok(x)))].slice(0, most) : []);
  return {
    view: r.view === "month" || r.view === "list" ? r.view : "days", days: num("days", 1, 14), startsOn: r.startsOn === 0 || r.startsOn === 6 ? r.startsOn : 1,
    weekends: bool("weekends"), weekNumbers: bool("weekNumbers"), declined: bool("declined"), tasks: bool("tasks"), hourPx: num("hourPx", HOUR_MIN, HOUR_MAX), twelve: bool("twelve"),
    zones: list("zones", isZone, ZONES_MAX), home: isZone(r.home) ? r.home : null, seenZone: isZone(r.seenZone) ? r.seenZone : null,
    zoneNames: Object.fromEntries(Object.entries(r.zoneNames && typeof r.zoneNames === "object" ? r.zoneNames : {}).filter(([z, n]) => typeof n === "string" && n.trim() && isZone(z)).slice(0, 40).map(([z, n]) => [z, (n as string).trim().slice(0, 40)])),
    defaultCal: typeof r.defaultCal === "string" ? r.defaultCal.slice(0, 600) : null, makes: r.makes === "task" ? "task" : "event",
    length: num("length", 5, 24 * 60), side: bool("side"), allDayOpen: bool("allDayOpen"), beside: list("beside", (x) => /^[^\s@]+@[^\s@]+$/.test(x), 20),
    detail: bool("detail"), folded: list("folded", (x) => x.length < 600, 60),
    colors: Object.fromEntries(Object.entries(r.colors && typeof r.colors === "object" ? r.colors : {}).filter(([k, v]) => k.length < 600 && typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)).slice(0, 200)) as Record<string, string>,
  };
}
export function readPrefs(uid: string | undefined): CalPrefs { try { return cleanPrefs(JSON.parse(localStorage.getItem(prefsKey(uid)) ?? "null")); } catch { return DEFAULTS; } }

/** the zone somebody's days are in */
export const homeZone = (uid: string | undefined): string => readPrefs(uid).home ?? localZone();

export function useCalPrefs(uid: string | undefined): [CalPrefs, (p: Partial<CalPrefs>) => void] {
  const [prefs, setPrefs] = useState(() => readPrefs(uid));
  useEffect(() => { setPrefs(readPrefs(uid)); }, [uid]);
  const change = useCallback((p: Partial<CalPrefs>) => setPrefs((was) => {
    const next = cleanPrefs({ ...was, ...p });
    try { localStorage.setItem(prefsKey(uid), JSON.stringify(next)); } catch { /* private mode: for this visit */ }
    return next;
  }), [uid]);
  return [prefs, change];
}
/** the day somebody was looking at (this tab only: a new visit begins today) */
export const readAnchor = (): string | null => { try { const d = sessionStorage.getItem("kanbo-cal-day"); return isDay(d) ? d : null; } catch { return null; } };
export const keepAnchor = (day: string, today: string) => { try { if (day === today) sessionStorage.removeItem("kanbo-cal-day"); else sessionStorage.setItem("kanbo-cal-day", day); } catch { /* */ } };
