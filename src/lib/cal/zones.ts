/* ============================================================
   KANBO — Calendar: the same things, as another zone's clock has
   them (pure). What counts is the moment: an hour that's looked at
   in Tokyo is the same hour. Whole days have no moment, and stay on
   their day.
   ============================================================ */
import { madeTitle } from "./draft";
import { dayAt, dayFull, instantOf, minuteAt, offsetAt, weekdayShort } from "./days";
import type { Draft, Spot } from "./types";
import { zoneName } from "./words";

/** a place on the days, where the same moment is on the days of another zone */
export function spotIn<S extends { day: string; minute: number | null; at?: number }>(s: S, from: string, to: string): S {
  if (from === to || s.minute == null) return s;
  const { at: _, ...rest } = s, t = s.at ?? instantOf(s.day, s.minute, from), day = dayAt(t, to), minute = minuteAt(t, to);
  // (the second of an hour that comes twice there says so itself)
  return { ...rest, day, minute, ...(instantOf(day, minute, to) !== t ? { at: t } : {}) } as S;
}
/** something new that's being made. Its time by the clock it was begun on stays the one that's saved; the words in its title that said it have done their part, or they'd be read by the other clock */
export function draftIn(d: Draft, from: string, to: string, today: string): Draft {
  if (from === to) return d;
  const { read: _, ...more } = d.more ?? {}, f = more.form;
  return { ...d, clock: to, title: d.more?.read ? madeTitle(d, today) : d.title, spot: spotIn(d.spot, from, to), more: { ...more, form: { ...f, zone: f?.zone ?? from, tz: f?.tz ?? from } } };
}
/** the day in `home` on which this time of its clock falls on `day` as `zone` counts it */
export function dayFor(day: string, minute: number, zone: string, home: string): string {
  if (zone === home) return day;
  const t = instantOf(day, minute, home), on = dayAt(t, zone);
  return on === day ? day : dayAt(instantOf(day, minute, home) + (on < day ? 1 : -1) * 86_400_000, home);
}
/** the same clock all year, whatever it's called: nobody who goes from one to the other has to hear of it */
export const sameClock = (a: string, b: string, now: number): boolean => a === b || [0, 91, 182, 273].every((n) => offsetAt(now + n * 86_400_000, a) === offsetAt(now + n * 86_400_000, b));

/** the night the clocks change in one of two zones, their hours stand otherwise to each other from then on. For hours written beside days:
 *  the ones they're right for, when that isn't all of them, and that in words */
export function zoneTurn(of: string, zone: string, days: string[], on: string): { short: string; say: string } | null {
  const noon = (d: string) => instantOf(d, 720, zone), apart = (d: string) => offsetAt(noon(d), of) - offsetAt(noon(d), zone), here = apart(on), i = days.indexOf(on);
  const after = days.findIndex((d, k) => k > i && apart(d) !== here), before = days.findIndex((d) => apart(d) === here);
  if (after < 0 && before <= 0) return null;
  const turned = after > 0 ? days[after] : days[before - 1], more = apart(turned) - here, hours = Math.abs(more) / 60, much = hours === 1 ? "an hour" : hours === 0.5 ? "half an hour" : `${hours} hours`;
  return after > 0 ? { short: `to ${weekdayShort(days[after - 1])}`, say: `From ${dayFull(days[after])} it’s ${much} ${more > 0 ? "later" : "earlier"} in ${zoneName(of)} than these hours say` }
    : { short: `from ${weekdayShort(days[before])}`, say: `Until ${dayFull(days[before - 1])} it’s ${much} ${more > 0 ? "later" : "earlier"} in ${zoneName(of)} than these hours say` };
}
