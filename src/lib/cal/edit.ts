/* ============================================================
   KANBO — Calendar: where something goes when it's moved or made
   longer (pure). Events keep their length and the minute the clock
   shows, also over a change of the clocks. A task goes to another
   due day or time; one that's in today's plan is moved in the plan.
   ============================================================ */
import type { ExternalEvent, Task } from "../../data/types";
import { weekPatch as dueOn } from "../../components/dnd/weekSlots";
import { isPlaced } from "../../components/views/planCanvas";
import { addDays, DAY_MIN, dayAt, daysFrom, instantOf, minuteAt } from "./days";
import { eventDays } from "./blocks";
import { byOf, instantLike, type By } from "./hit";
import type { EventInput, Spot } from "./types";

type When = EventInput["when"];

const timed = (start: number, end: number, zone: string): When => ({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), tz: zone });
/** how an event's time is said when it stays as it is (what Undo puts back) */
export function whenOf(e: ExternalEvent, zone: string): When {
  if (e.allDay) { const d = eventDays(e); return { day: d.first, endDay: d.last }; }
  return timed(Date.parse(e.start), Date.parse(e.end), e.tz ?? zone);
}
export function movedWhen(e: ExternalEvent, move: By, zone: string, length = 30): When {
  const by = byOf(e, move);
  if (e.allDay) {
    const d = eventDays(e), first = addDays(d.first, by.days);
    if (by.minute == null) return { day: first, endDay: addDays(d.last, by.days) };
    const start = instantOf(first, by.minute, zone);
    return timed(start, start + length * 60_000, zone);
  }
  const s = Date.parse(e.start), day = addDays(dayAt(s, zone), by.days);
  if (by.minute === null) return { day, endDay: day };
  const start = instantLike(day, minuteAt(s, zone) + by.minutes, zone, s);
  return timed(start, start + (Date.parse(e.end) - s), e.tz ?? zone);
}
export function spotWhen(spot: Spot, zone: string, tz = zone): When {
  if (spot.minute == null) return { day: spot.day, endDay: addDays(spot.day, Math.max(1, spot.days ?? 1) - 1) };
  const start = spot.at ?? instantOf(spot.day, spot.minute, zone);
  return timed(start, start + spot.length * 60_000, tz);
}
/** a task due on another day; one that also has a start keeps its length, so the start goes along (and is never after the day it's due) */
function weekPatch(t: Task, day: string, minute: number | null): Partial<Task> | null {
  const p = dueOn(t, day, minute), was = t.dueDate?.slice(0, 10), start = t.startDate?.slice(0, 10);
  if (!p?.dueDate || !start) return p;
  if (was) return { ...p, startDate: addDays(start, daysFrom(was, p.dueDate)) };
  return start > p.dueDate ? { ...p, startDate: p.dueDate } : p;
}
/** null: nothing would change */
export function movedTask(t: Task, day: string, minute: number | null, today: string): Partial<Task> | null {
  // (moved with others it may go past midnight)
  if (minute != null && (minute < 0 || minute >= DAY_MIN)) return movedTask(t, addDays(day, Math.floor(minute / DAY_MIN)), ((minute % DAY_MIN) + DAY_MIN) % DAY_MIN, today);
  if (!isPlaced(t)) return weekPatch(t, day, minute);
  // (without a time a task is drawn on the day it's due: in today's row it's due today)
  if (day === today) return minute == null ? { scheduled: null, ...weekPatch(t, day, null) } : minute === t.scheduled ? null : { scheduled: minute };
  return { planToday: false, scheduled: null, ...weekPatch(t, day, minute) };
}
/** where a task stands now: its day and minute on the calendar */
export function taskSpot(t: Task, today: string): { day: string; minute: number | null } | null {
  if (isPlaced(t) && t.status !== "done") return { day: today, minute: t.scheduled! };
  const m = /^(\d{1,2}):(\d{2})/.exec(t.dueTime ?? "");
  return t.dueDate ? { day: t.dueDate.slice(0, 10), minute: m ? +m[1] * 60 + +m[2] : null } : null;
}
