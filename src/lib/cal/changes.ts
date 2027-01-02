/* ============================================================
   KANBO — Calendar: what a change does to the events on the page
   (pure): shown before Google or Outlook has answered, and dropped
   again when they refuse. A change to a whole series moves each of its
   days by as much as the one that was changed: days by days, and the
   clock to the same minute, so that a change of the clocks moves none
   (or as far as that one went, where it stood at a time of its own).
   ============================================================ */
import type { EventAnswer, EventPerson, ExternalEvent } from "../../data/types";
import { addDays, addMonths, dayAt, daysFrom, instantOf, isZone, minuteAt, weekdayOf } from "./days";
import type { Cal, EventInput, Which } from "./types";

export type Change = (events: ExternalEvent[]) => ExternalEvent[];
type When = EventInput["when"];

/** an event's times, as it keeps them (a whole-day one ends the day after its last) */
export const timesOf = (w: When): Pick<ExternalEvent, "start" | "end" | "allDay"> & { tz?: string } =>
  "day" in w ? { start: w.day, end: addDays(w.endDay < w.day ? w.day : w.endDay, 1), allDay: true } : { start: w.start, end: w.end, allDay: false, tz: w.tz };

/** the guests after they were chosen again: an answer already given stays, and whoever's new hasn't said */
function people(was: EventPerson[], now: NonNullable<EventInput["people"]>): EventPerson[] {
  const had = new Map(was.map((p) => [p.email.toLowerCase(), p])), host = was.filter((p) => p.organizer && !now.some((n) => n.email.toLowerCase() === p.email.toLowerCase()));
  return [...host, ...now.map((n): EventPerson => {
    const { optional: _o, ...old } = had.get(n.email.toLowerCase()) ?? { email: n.email.toLowerCase(), name: n.name ?? "", rsvp: "asked" as const };
    return { ...old, ...(n.optional ? { optional: true } : {}) };
  })];
}

/** An event as it is once these fields are changed. */
export function shownAs(e: ExternalEvent, p: Partial<EventInput>): ExternalEvent {
  const out: ExternalEvent = { ...e };
  const put = <K extends keyof ExternalEvent>(k: K, v: ExternalEvent[K] | undefined) => { if (v === undefined) delete out[k]; else out[k] = v; };
  if (p.title !== undefined) out.title = p.title || "(no title)";
  if (p.when) Object.assign(out, timesOf(p.when));
  if (p.location !== undefined) put("location", p.location || undefined);
  if (p.description !== undefined) put("description", p.description || undefined);
  if (p.people) put("attendees", people(e.attendees ?? [], p.people));
  if (p.meet === false) delete out.join;   // (a new one has its address from Google or Outlook)
  if (p.free !== undefined) put("free", p.free || undefined);
  if (p.privacy) put("privacy", p.privacy === "default" ? undefined : p.privacy);
  if (p.kind) put("kind", p.kind === "event" ? undefined : p.kind);
  if (p.reminders !== undefined) out.reminders = p.reminders;
  if (p.repeat !== undefined) out.repeat = p.repeat;
  if (p.color) { out.color = p.color; out.ownColor = true; } else if (p.color === null) { delete out.color; delete out.ownColor; }
  return out;
}

/** An event that isn't there yet, as it will be. */
export const newEvent = (id: string, cal: Cal, e: EventInput): ExternalEvent => shownAs(
  { id, title: e.title, start: "", end: "", allDay: false, provider: cal.provider, connectionId: cal.connectionId, calendarId: cal.calendarId, calendarName: cal.name, color: cal.color, canEdit: true, canInvite: true, reminders: null },
  { ...e, ...(e.color ? {} : { color: undefined }) });

const dayOf = (e: ExternalEvent, z: string) => (e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), z));
/** Another day of the same series as this change leaves it, when the one that was changed goes from `from` to `to`. `few`: it's on several
 *  days of the week, and only the ones on the day that was moved go to another (Tuesdays to Wednesday, and the Thursdays stay). `monthly`:
 *  always on the same day of the month, and the 10th of March goes to the 10th of April with the others. */
function along(o: ExternalEvent, from: ExternalEvent, to: When, zone: string, few: boolean, monthly = false): When {
  const moved = (z: string, day: string) => {
    const on = dayOf(o, z), was = dayOf(from, z); if (few && weekdayOf(on) !== weekdayOf(was)) return on;
    return monthly && was.slice(8) === day.slice(8) ? addMonths(on, (+day.slice(0, 4) - +was.slice(0, 4)) * 12 + +day.slice(5, 7) - +was.slice(5, 7)) : addDays(on, daysFrom(was, day));
  };
  if ("day" in to) { const first = moved(zone, to.day); return { day: first, endDay: addDays(first, daysFrom(to.day, to.endDay)) }; }
  const z = isZone(to.tz) ? to.tz : zone, s = Date.parse(to.start);
  if (from.moved && !from.allDay && !o.allDay) {
    const at = (ms: number) => daysFrom("1970-01-01", dayAt(ms, z)) * 1440 + minuteAt(ms, z), f = Date.parse(from.start), was = Date.parse(o.start), m = at(was) + at(s) - at(f), start = instantOf(addDays("1970-01-01", Math.floor(m / 1440)), m - Math.floor(m / 1440) * 1440, z);
    const own = Date.parse(o.end) - was, long = own + Date.parse(to.end) - s - (Date.parse(from.end) - f); return { start: new Date(start).toISOString(), end: new Date(start + (long > 0 ? long : own)).toISOString(), tz: to.tz };
  }
  const day = moved(z, dayAt(s, z)), start = instantOf(day, minuteAt(s, z), z);
  return { start: new Date(start).toISOString(), end: new Date(start + Date.parse(to.end) - s).toISOString(), tz: to.tz };
}
/** The same asked for once more, a while after: the day it was asked with has gone to another time by itself since (`now`). The series still goes to
 *  the time it was asked to go to, so that day goes as far from where it stands as it was to go then. */
export const asAsked = (e: ExternalEvent, now: ExternalEvent, to: When, zone: string): When => (e.start !== now.start && (e.moved || now.moved) ? along(now, { ...e, moved: true }, to, zone, false) : to);
const startOf = (e: ExternalEvent) => Date.parse(e.start);
const seriesOf = (e: ExternalEvent) => e.series ?? e.id;
/** the ones a change is for, out of those on the page */
function meant(e: ExternalEvent, which: Which = "this"): (x: ExternalEvent) => boolean {
  if (which === "this" || !e.series) return (x) => x.id === e.id;
  return (x) => x.id === e.id || (seriesOf(x) === e.series && x.connectionId === e.connectionId && x.calendarId === e.calendarId && (which === "all" || startOf(x) >= startOf(e)));
}

/** `seen`: everything there was on the page, where it's done to some of it. Which days a series is on can't be seen in one month */
export function changing(e: ExternalEvent, p: Partial<EventInput>, which: Which | undefined, zone: string, seen?: ExternalEvent[]): Change {
  const is = meant(e, which);
  return (all) => {
    const days = p.when && which !== "this" ? [...new Set((seen ?? all).filter(is).map((x) => dayOf(x, zone)))].sort() : [], few = days.some((d, i) => i > 0 && daysFrom(days[i - 1], d) < 7) && new Set(days.map(weekdayOf)).size < 7, monthly = days.length > 1 && days.every((d) => d.slice(8) === days[0].slice(8));
    // (one of a series that went by itself stands at a time of its own, as Google and Outlook say of it afterwards)
    if (p.when && (which ?? "this") === "this") return all.map((x) => (is(x) ? { ...shownAs(x, p), ...(x.series ? { moved: true as const } : {}) } : x));
    return all.map((x) => (is(x) ? shownAs(x, x.id === e.id || !p.when ? p : { ...p, when: along(x, e, p.when, zone, few, monthly) }) : x));
  };
}
export function removing(e: ExternalEvent, which?: Which): Change {
  const is = meant(e, which);
  return (all) => all.filter((x) => !is(x));
}
export function answering(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, which?: Which): Change {
  const is = meant(e, which);
  return (all) => all.map((x) => (is(x) ? { ...x, mine: a, ...(x.attendees ? { attendees: x.attendees.map((p) => { if (!p.self) return p; const { declined: _d, ...rest } = p; return { ...rest, rsvp: a, ...(a === "no" ? { declined: true as const } : {}) }; }) } : {}) } : x));
}
/** into another calendar: its name and colour with it */
export const inCalendar = (e: ExternalEvent, c: Cal): ExternalEvent => ({ ...e, provider: c.provider, connectionId: c.connectionId, calendarId: c.calendarId, calendarName: c.name, ...(e.ownColor ? {} : { color: c.color }) });
export function movingTo(e: ExternalEvent, c: Cal, which?: Which): Change {
  const is = meant(e, which);
  return (all) => all.map((x) => (is(x) ? inCalendar(x, c) : x));
}
