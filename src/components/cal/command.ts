/* ============================================================
   KANBO — Calendar: what the command menu (⌘K) has of it: your events
   by their words, a day by its name, and the calendar's own commands.
   The menu draws the rows; App carries out what's picked, by handing
   the page an event (EventLink) or a wish (CalWish).
   ============================================================ */
import { lazy, useMemo, useRef, useState } from "react";
import type { CalendarConnection, ExternalEvent, Member } from "../../data/types";
import { loadHiddenCalendars } from "../../lib/calendars";
import { dayNamed, namedWords, type NamedDay } from "../../lib/cal/dayNamed";
import { dayAt } from "../../lib/cal/days";
import { foundWhen, useFindEvents, type Finding, type FoundEvent } from "../../lib/cal/find";
import { homeZone, readPrefs } from "../../lib/cal/prefs";
import type { CalWish, EventLink } from "../../lib/settingsLink";
import type { Suggestion } from "../CommandPalette";

export interface MenuCalendar {
  connections: CalendarConnection[];
  /** what Today has read of them */
  events: ExternalEvent[];
  /** the menu was opened on the Calendar page: its events come first */
  onPage: boolean;
  onEvent(at: EventLink): void;
  onWish(w: CalWish): void;
}
/** booking links are offered once this has said so (it asks the server, as the page does). When it can't be fetched they aren't, and the menu is there all the same */
export const DeskAsk = lazy(() => import("./booking/DeskAsk").catch((): { default: (p: { me: string; onReady(ready: boolean): void }) => null } => ({ default: () => null })));

/** an account Kanbo may write to, and a calendar in it that's yours to write in */
export const mayMake = (connections: CalendarConnection[]): boolean => connections.some((c) => c.canWrite === true && (!c.selectedCalendars?.length || c.selectedCalendars.some((x) => x.canWrite !== false)));
const WISHES: Record<string, CalWish> = { "cal-new": { do: "new" }, "cal-date": { do: "date" }, "cal-share": { do: "share" }, "cal-link": { do: "link" }, "cal-mates": { do: "mates" } };
/** each only where the page offers it too */
export function commandsOf(c: MenuCalendar, desk: boolean): Suggestion[] {
  const make = mayMake(c.connections), all: (Suggestion | false)[] = [
    make && { id: "cal-new", icon: "calendarPlus", label: "New event", hint: "" },
    { id: "cal-date", icon: "calendar", label: "Go to a date", hint: c.onPage ? "." : "" },
    make && desk && { id: "cal-share", icon: "clock", label: "Share times", hint: "" },
    make && desk && { id: "cal-link", icon: "link", label: "New booking link", hint: "" },
    // (a calendar function that can only read can't ask about anybody else's)
    c.connections.some((x) => x.canWrite !== undefined) && { id: "cal-mates", icon: "users", label: "Show somebody’s times", hint: "" },
  ];
  return all.filter((x): x is Suggestion => !!x);
}
export const wishOf = (id: string): CalWish | undefined => WISHES[id];

/** shown at first, and with "More events" */
export const FIRST = 5, MORE = 20;
export interface EventRow { f: FoundEvent; when: string; link: EventLink }
export interface MenuCalendarRows {
  events: EventRow[];
  /** there are more of them to show here */
  rest: number; onRest(): void;
  asking: boolean;
  /** where the events were looked for (find.ts) */
  reach: Finding["reach"];
  /** a quiet line under them */
  note: string | null;
  day: (NamedDay & { label: string }) | null;
  commands: Suggestion[];
  /** the event that's highlighted: it stays in sight when more arrive */
  hold(id: string | null): void;
  onDesk(ready: boolean): void;
}
const NO_ONE: CalendarConnection[] = [], NONE: ExternalEvent[] = [];
export function useMenuCalendar(c: MenuCalendar | undefined, { open, active, text, me, people }: { open: boolean; active: boolean; text: string; me: string; people: Member[] }): MenuCalendarRows {
  const [all, setAll] = useState<string | null>(null), [desk, setDesk] = useState(false), held = useRef<string | null>(null), least = useRef({ text: "", n: FIRST });
  // (read as the menu opens: what's hidden here, and how somebody likes their clock)
  const here = useMemo(() => ({ hidden: loadHiddenCalendars(), prefs: readPrefs(me), zone: homeZone(me) }), [open, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = useMemo(() => new Map(people.filter((p) => p.email).map((p) => [p.email.toLowerCase(), p.name])), [people]);
  const found = useFindEvents({ text, active: active && !!c, loaded: c?.events ?? NONE, connections: c?.connections ?? NO_ONE, me, names, hidden: here.hidden, colors: here.prefs.colors });
  const today = dayAt(Date.now(), here.zone);
  const rows = useMemo<EventRow[]>(() => found.rows.slice(0, FIRST + MORE).map((f) => ({ f, when: foundWhen(f.e, here.zone, today, here.prefs.twelve), link: { event: f.e.id, day: f.e.allDay ? f.e.start.slice(0, 10) : dayAt(Date.parse(f.e.start), here.zone), title: f.e.title } })), [found.rows, here, today]);
  // the calendars' answer may put others before the one somebody has moved to: as many are shown as it takes to keep it
  const shown = useMemo(() => {
    if (least.current.text !== text) least.current = { text, n: FIRST };
    least.current.n = all === text ? FIRST + MORE : Math.max(least.current.n, rows.findIndex((r) => r.f.e.id === held.current) + 1);
    return rows.slice(0, least.current.n);
  }, [rows, all, text]);
  const rest = rows.length - shown.length, named = useMemo(() => (c && active && text.trim() ? dayNamed(text, today) : null), [c, active, text, today]);
  const some = shown.length > 0, note = found.trouble === "silent" ? (some ? "Your calendars didn’t answer. These are the events Kanbo had already." : "Your calendars didn’t answer, so Kanbo couldn’t look for events there.")
    : found.trouble === "part" ? "Some of your calendars didn’t answer, so there may be more events." : some && !rest && (found.more || found.rows.length > rows.length) ? "There are more events than these. Another word finds the one you mean." : null;
  return {
    events: shown, rest, onRest: () => setAll(text), asking: found.asking, reach: found.reach, note, commands: useMemo(() => (c ? commandsOf(c, desk) : []), [c, desk]),
    day: useMemo(() => named && { ...named, label: `${namedWords(named, today)} in Calendar` }, [named, today]), hold: (id) => { held.current = id; }, onDesk: setDesk,
  };
}
