/* ============================================================
   KANBO — Calendar: what there is, as blocks to draw (pure).
   An event is where its times say. A task is on its due day: at its
   due time, as long as it's meant to take; with no time, in the row
   above. One that's in your plan for today is where the plan has it.
   ============================================================ */
import type { ExternalEvent, Task } from "../../data/types";
import { calendarKey, eventCalendarKey, eventColour, shownCalendar, underCalendar } from "../calendars";
import { minuteOf } from "../../components/dnd/weekSlots";
import { durOf, isPlaced } from "../../components/views/planCanvas";
import { addDays, dayAt, instantOf } from "./days";
import type { Cal, EventBlock, TaskBlock } from "./types";

/** a whole-day event's first and last day (the providers say the day after the last) */
export function eventDays(e: Pick<ExternalEvent, "start" | "end">): { first: string; last: string } {
  const first = e.start.slice(0, 10), after = e.end.slice(0, 10), last = after > first ? addDays(after, -1) : first;
  return { first, last };
}

/** the calendar an event is changed in, whichever it's shown in */
export const calendarOf = (e: ExternalEvent, cals: Map<string, Cal>): Cal | undefined => cals.get(eventCalendarKey(e)) ?? cals.get(calendarKey(e.connectionId ?? e.provider, "primary"));
/** hidden: one that's in several calendars is shown in the first that isn't */
export function eventBlock(e: ExternalEvent, zone: string, cals: Map<string, Cal>, hidden?: ReadonlySet<string>): EventBlock | null {
  const own = eventCalendarKey(e), key = (hidden && shownCalendar(e, hidden)) ?? own, cal = key === own ? calendarOf(e, cals) : cals.get(key);
  let start: number, end: number;
  if (e.allDay) { const d = eventDays(e); start = instantOf(d.first, 0, zone); end = instantOf(addDays(d.last, 1), 0, zone); }
  else { start = Date.parse(e.start); end = Date.parse(e.end); }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { kind: "event", id: e.id, title: e.title, color: e.ownColor ? eventColour(e) : cal?.color || eventColour(e), start, end: Math.max(end, start), allDay: e.allDay, movable: !!e.canEdit, event: key === own ? e : underCalendar(e, cal), cal: cal?.key ?? key };
}

/** `mayChange`: whoever looks at it may (somebody who's only a guest there may not); `me`: whose it is needn't be said of your own. */
export function taskBlock(t: Task, zone: string, today: string, color: string, mayChange: boolean, me?: string, /** the zone its own time is in, when the days are looked at in another one */ home = zone): TaskBlock | null {
  const placed = isPlaced(t) && t.status !== "done", day = placed ? today : t.dueDate?.slice(0, 10);
  if (!day) return null;
  const minute = placed ? t.scheduled! : minuteOf(t.dueTime), done = t.status === "done";
  const base = { kind: "task" as const, id: t.id, title: t.title, color, task: t, done, movable: mayChange && !done, ...(mayChange ? {} : { fixed: true as const }), ...(me && t.assigneeId && t.assigneeId !== me ? { who: t.assigneeId } : {}) };
  if (minute == null) return { ...base, allDay: true, start: instantOf(day, 0, zone), end: instantOf(addDays(day, 1), 0, zone) };
  const start = instantOf(day, minute, home);
  return { ...base, allDay: false, start, end: start + Math.max(5, durOf(t)) * 60_000 };
}
/** the days a block is on, in a zone (something that ends at midnight isn't on the next day) */
export const blockDays = (b: { start: number; end: number }, zone: string): { first: string; last: string } => ({ first: dayAt(b.start, zone), last: dayAt(Math.max(b.start, b.end - 1), zone) });
