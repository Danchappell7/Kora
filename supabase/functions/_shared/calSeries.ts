// ============================================================
// KANBO — a change to a whole series, or to one of its days and the ones after:
// when it then starts and how it repeats. Said once for Google and Outlook.
// Pure.
// ============================================================
import { addDays, dayNumber, zonedTime } from "./crm/time.ts";
import { clockOf, firstDay, WriteError, wrong, type Wanted, type When } from "./calEvent.ts";
import { countBefore, days, moveRule, weekdayOf, type Rule } from "./calRepeat.ts";

/** A series as it is. rule null: it has one, that Kanbo can't work with. */
export interface Series { first: When; rule: Rule | null }
/** The one that was being looked at: the day it falls on by the rule, and when it is (it may have been moved by itself). */
export interface Spot { day: string; when: When }
/** rule undefined: leave it as it is; null: once. `moved`: where a day left out of the series goes to. */
export interface Plan { when: When; rule: Rule | null | undefined; moved: (day: string) => string }

/** The same hours on another day. */
export function onDay(w: When, day: string): When {
  if (w.allDay) return { allDay: true, day, endDay: addDays(day, dayNumber(w.endDay) - dayNumber(w.day)) };
  const start = zonedTime(day, clockOf(w.start, w.tz).time, w.tz).getTime();
  return { allDay: false, start, end: start + (w.end - w.start), tz: w.tz };
}
/** A new rule starts on the first day it has: "every Monday", begun on a Friday, begins on the Monday. */
export function aligned(rule: Rule, when: When): { when: When; rule: Rule } {
  for (const day of days(rule, firstDay(when), addDays(firstDay(when), 366 * 9))) return { when: day === firstDay(when) ? when : onDay(when, day), rule };
  return wrong("It would stop repeating before it starts. Choose a later end.");
}
const cant = (who: string): never => { throw new WriteError("no", `This repeats in a way Kanbo can't change. Change it in ${who}.`); };

/** null: neither its time nor how it repeats changes. */
export function planAll(s: Series, spot: Spot, w: Wanted, who: string): Plan | null {
  if (!w.when && w.repeat === undefined) return null;
  const now = w.when ?? spot.when, to = firstDay(now), by = dayNumber(to) - dayNumber(spot.day), stay = (d: string) => d;
  if (w.repeat === null) return { when: now, rule: null, moved: stay };
  if (w.repeat) return { ...aligned(w.repeat, onDay(w.when ?? s.first, addDays(firstDay(s.first), w.when ? by : 0))), moved: stay };
  if (!s.rule) return by ? cant(who) : { when: onDay(now, firstDay(s.first)), rule: undefined, moved: stay };
  const next = moveRule(s.rule, firstDay(s.first), spot.day, to);
  if (!next) return wrong("The others can't go with it: they'd fall on days this doesn't repeat on. Change how it repeats instead.");
  const gone = weekdayOf(spot.day), several = s.rule.freq === "WEEKLY" && (s.rule.byDay?.length ?? 1) > 1;
  return { when: onDay(now, next.start), rule: next.rule, moved: (d) => (!several || weekdayOf(d) === gone ? addDays(d, by) : d) };
}

/** This one and the ones after become a series of their own. `before`: the rule the old one keeps; null: this is its first, so it's all of them. */
export function planFollowing(s: Series, spot: Spot, w: Wanted, who: string): { before: Rule; next: Plan } | null {
  if (spot.day <= firstDay(s.first)) return null;
  if (!s.rule) return cant(who);
  const { count, ...open } = s.rule, before = { ...open, until: addDays(spot.day, -1) };
  const rest: Rule = count ? { ...s.rule, count: Math.max(1, count - countBefore(s.rule, firstDay(s.first), spot.day)) } : s.rule;
  const from: Series = { first: onDay(s.first, spot.day), rule: rest };
  // (a day that was moved by itself goes back among the others when only its name changes)
  return { before, next: planAll(from, spot, w, who) ?? { when: from.first, rule: rest, moved: (d) => d } };
}
