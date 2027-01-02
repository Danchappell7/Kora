/* ============================================================
   KANBO — Calendar: the events between two days, from the accounts
   somebody has connected, and everything that can be done to them.
   What's known is kept by month in lib/cal/book, and read again every
   five minutes and whenever somebody comes back to the page. With a
   calendar function from before writing it only reads.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { CalendarConnection, CalendarWarning, ExternalEvent } from "../../data/types";
import { CALENDAR_CHANGED, calendarKey, calendarLegend, eventCalendarKey } from "../calendars";
import { reportError } from "../monitoring";
import { calApi } from "./api";
import { atSignOut } from "./atSignOut";
import { lookIn } from "./find";
import { AGAIN_MS, CalBook, OLD_MS } from "./book";
import { addMonths, monthOf } from "./days";
import type { Cal, CalAccount, CalendarData } from "./types";

export function accountsOf(connections: CalendarConnection[], events: ExternalEvent[], warnings: CalendarWarning[]): CalAccount[] {
  const legend = calendarLegend(connections, events);
  return connections.map((c) => ({
    id: c.id, provider: c.provider, email: c.accountEmail, canWrite: c.canWrite === true, mayAsk: c.canWrite === false,
    warning: warnings.find((w) => w.connectionId === c.id && !w.calendarId)?.reason,
    calendars: legend.filter((l) => l.key.startsWith(c.id + "|")).map((l) => {
      const calendarId = l.key.slice(c.id.length + 1), chosen = c.selectedCalendars?.find((x) => calendarKey(c.id, x.id) === l.key);
      return { key: l.key, connectionId: c.id, calendarId, name: l.name, color: l.color, provider: c.provider, accountEmail: c.accountEmail, primary: chosen ? chosen.primary : calendarId === "primary", canWrite: c.canWrite === true && chosen?.canWrite !== false };
    }),
  }));
}

let kept: CalBook | null = null;
atSignOut(async () => { await kept?.finish(); });
lookIn(() => kept?.events ?? []);
const book = () => (kept ??= new CalBook(calApi, () => window.dispatchEvent(new Event(CALENDAR_CHANGED)), (e) => reportError(e, { op: "calendar" })));
/** Nothing kept (for tests, which begin with an empty one). */
export const forgetCalendar = () => { kept = null; };

/** Addresses anybody can have say nothing about whose colleague somebody is. */
const ANYONES = /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|yahoo)\./;
const placeOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();
/** whose calendars are asked when somebody is busy: an account at their own place first */
export const askedFirst = (accounts: CalAccount[], email: string): CalAccount[] => {
  const place = placeOf(email), near = (a: CalAccount) => (place && !ANYONES.test(place) && placeOf(a.email) === place ? 0 : ANYONES.test(placeOf(a.email)) ? 2 : 1);
  return [...accounts].sort((a, b) => near(a) - near(b));
};

/** An event may be changed where its calendar may (Outlook doesn't say so with the event). */
const allowed = (e: ExternalEvent, c: Cal | undefined): ExternalEvent => (c?.canWrite === false && (e.canEdit || e.canInvite) ? { ...e, canEdit: false, canInvite: false } : e);

export function useCalendar(from: string, to: string, zone: string, connections: CalendarConnection[]): CalendarData {
  const b = book(), v = useSyncExternalStore(b.subscribe, b.version);
  const wanted = useMemo(() => { const out: string[] = []; for (let m = monthOf(from) + "-01"; m <= to; m = addMonths(m, 1)) out.push(monthOf(m)); return out; }, [from, to]);
  useEffect(() => { b.open(zone, connections); b.want(wanted); }, [b, zone, connections, wanted]);
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") b.renew(AGAIN_MS); }, back = () => b.renew(0);
    const t = setInterval(() => { if (document.visibilityState === "visible") b.renew(OLD_MS); }, 60_000);
    document.addEventListener("visibilitychange", look); window.addEventListener("online", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); window.removeEventListener("online", back); };
  }, [b]);
  const raw = b.events, warnings = useMemo(() => b.warnings, [b, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useMemo(() => accountsOf(connections, raw, warnings), [connections, raw, warnings]);
  const cals = useMemo(() => new Map(accounts.flatMap((a) => a.calendars).map((c) => [c.key, c])), [accounts]);
  b.cals = cals;
  // (a calendar function that can write says of every account whether it may)
  const writes = b.writes = connections.some((c) => c.canWrite !== undefined);
  const events = useMemo(() => raw.map((e) => allowed(e, cals.get(eventCalendarKey(e)))), [raw, cals]);
  const into = useCallback((key: string): Cal => { const c = b.cals.get(key); if (!c) throw new Error("That calendar isn't here any more. Choose another."); return c; }, [b]);
  const latest = useRef(accounts); latest.current = accounts;
  return {
    accounts, events, warnings, writes,
    loading: connections.length > 0 && wanted.some((m) => !b.has(m)), syncing: b.syncing,
    refresh: useCallback(() => b.refresh(), [b]), also: useCallback((months: string[]) => b.also(months), [b]), looked: b.looked,
    create: useCallback(async (key, e, how, form) => b.create(into(key), e, how, form), [b, into]),
    made: useCallback((key, to) => b.madeFor(key, to), [b]),
    change: useCallback((e, patch, how) => b.change(e, patch, how), [b]),
    moveTo: useCallback(async (e, key, how) => b.moveTo(e, into(key), how), [b, into]),
    remove: useCallback((e, how) => b.remove(e, how), [b]),
    answer: useCallback((e, a, how) => b.answer(e, a, how), [b]),
    details: useCallback((e) => b.details(e), [b]),
    busy: useCallback<CalendarData["busy"]>(async (emails, start, end) => {
      const got = new Map<string, Awaited<ReturnType<CalendarData["busy"]>>[number]>(), asked = new Map<string, number>();
      let failed: unknown;
      // each is asked of one account, and of the next one only where the first may not see them
      for (let round = 0; b.writes && round < Math.min(3, latest.current.length); round++) {
        const by = new Map<string, string[]>();
        for (const email of new Set(emails.map((x) => x.trim().toLowerCase()))) if (!got.get(email)?.shown) { const a = askedFirst(latest.current, email)[round]; if (a) by.set(a.id, [...(by.get(a.id) ?? []), email]); }
        await Promise.all([...by].flatMap(([id, list]) => Array.from({ length: Math.ceil(list.length / 20) }, (_, i) => list.slice(i * 20, i * 20 + 20)).map(async (some) => {
          try { for (const p of await calApi.busy(id, some, start, end)) { got.set(p.email, p); asked.set(p.email, 1); } } catch (e) { failed = e; }
        })));
      }
      if (failed && !asked.size) throw failed;
      return emails.map((email) => got.get(email.trim().toLowerCase()) ?? { email, shown: false, busy: [] });
    }, [b]),
    allowWriting: useCallback(async (id) => {
      const a = latest.current.find((x) => x.id === id); if (!a) throw new Error("That account isn't connected any more.");
      if (await calApi.allow(a)) window.dispatchEvent(new Event(CALENDAR_CHANGED));
    }, []),
  };
}
