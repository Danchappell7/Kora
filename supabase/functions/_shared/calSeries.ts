// ============================================================
// KANBO — a change to a whole series, or to one of its days and the ones after:
// when it then starts and how it repeats. Said once for Google and Outlook.
// Pure.
// ============================================================
import { addDays, addMonths, dayNumber, zonedTime } from "./crm/time.ts";
import { clockOf, firstDay, WriteError, wrong, type Wanted, type When } from "./calEvent.ts";
import { countBefore, dayIn, days, moveRule, writeRule, type Rule } from "./calRepeat.ts";

/** A series as it is. rule null: it has one, that Kanbo can't work with. */
export interface Series { first: When; rule: Rule | null }
/** The one that was being looked at: the day it falls on by the rule, and when it is (it may have been moved by itself). */
export interface Spot { day: string; when: When }
/** rule undefined: leave it as it is; null: once. `out`: where the days left out of the series are then. `here`: when the one looked at is then. */
export interface Plan { when: When; rule: Rule | null | undefined; out: (gone: string[]) => string[]; here: When }
/** an event that's in no series */
export const alone = (when: When, rule?: Rule): Plan => ({ when, rule, out: (gone) => gone, here: when });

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
/** One that was moved by itself goes from `was` to `to`. Where its own place in the series goes then: as far as it does, and as much longer. */
function asFar(to: When, was: When, own: When): When {
  const by = dayNumber(firstDay(was)) - dayNumber(firstDay(own));
  if (to.allDay || was.allDay || own.allDay) {
    const day = addDays(firstDay(to), -by), long = (w: When) => (w.allDay ? dayNumber(w.endDay) - dayNumber(w.day) : 0);
    return !to.allDay ? onDay(to, day) : { allDay: true, day, endDay: addDays(day, was.allDay && own.allDay ? Math.max(0, long(to) - long(was) + long(own)) : long(to)) };
  }
  // (on the clock, where each is: a night the clocks change in moves nothing)
  const minutes = (ms: number, tz: string) => { const c = clockOf(ms, tz); return dayNumber(c.day) * 1440 + +c.time.slice(0, 2) * 60 + +c.time.slice(3, 5); };
  const at = minutes(to.start, to.tz) - minutes(was.start, own.tz) + minutes(own.start, own.tz), day = Math.floor(at / 1440), m = at - day * 1440, long = to.end - to.start - (was.end - was.start) + (own.end - own.start);
  const start = zonedTime(addDays("1970-01-01", day), `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, to.tz).getTime();
  return { allDay: false, start, end: start + (long > 0 ? long : own.end - own.start), tz: to.tz };
}
const same = (a: When, b: When) => JSON.stringify(a) === JSON.stringify(b);
/** Whether its days are others afterwards: at another hour, or by another rule. (What belongs to one of them alone hangs on when that was.) */
export function moves(s: Series, to: Pick<Plan, "when" | "rule">): boolean {
  const start = (w: When) => (w.allDay ? w.day : `${w.start} ${w.tz}`), said = (r: Rule) => writeRule(r, { allDay: true, tz: "UTC" });
  return to.rule !== null && (start(s.first) !== start(to.when) || (!!to.rule && (!s.rule || said(s.rule) !== said(to.rule))));
}
/** The days left out of a series, each where it goes to; never the one that was chosen, nor one that another day goes to. */
const leaves = (s: Series, goes: (day: string) => string | undefined, chosen: string) => (gone: string[]): string[] => {
  const out = new Set(gone), there = new Set<string | undefined>([chosen, undefined]), last = [...gone].sort().pop();
  if (s.rule && last) for (const d of days(s.rule, firstDay(s.first), addDays(last, 7))) if (!out.has(d)) there.add(goes(d));
  return [...new Set(gone.map(goes))].filter((d): d is string => !there.has(d)).sort();
};
/** By a rule that was chosen: from month to month each in its own one, by any other on the day it was. */
function chosenRule(was: Rule | null, now: Rule, from: string, to: string): (day: string) => string | undefined {
  const one = (r: Rule) => (r.byMonthDay?.length ?? 1) === 1 && (!r.byDay || !!r.bySetPos || (r.byDay.length === 1 && !!r.byDay[0].nth)) && (r.byMonth?.length ?? 1) === 1;
  if (!was || was.freq !== now.freq || !/^(MONTH|YEAR)LY$/.test(now.freq) || !one(was) || !one(now)) return (d) => d;
  const first = (d: string) => `${d.slice(0, 8)}01`, by = (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + +to.slice(5, 7) - +from.slice(5, 7);
  const own = now.freq === "YEARLY" ? +(now.byMonth?.[0] ?? to.slice(5, 7)) : 0;
  return (d) => { const m = addMonths(first(d), by); return dayIn(now, own ? addMonths(`${m.slice(0, 4)}-01-01`, own - 1) : m, to); };
}
const cant = (who: string): never => { throw new WriteError("no", `This repeats in a way Kanbo can't change. Change it in ${who}.`); };

/** null: neither its time nor how it repeats changes. */
export function planAll(s: Series, spot: Spot, w: Wanted, who: string): Plan | null {
  if (!w.when && w.repeat === undefined) return null;
  if (w.repeat === null) return { ...alone(w.when ?? spot.when), rule: null };
  const own = onDay(s.first, spot.day), now = !w.when ? own : same(spot.when, own) ? w.when : asFar(w.when, spot.when, own), to = firstDay(now), by = dayNumber(to) - dayNumber(spot.day);
  if (w.repeat) { const at = aligned(w.repeat, onDay(now, addDays(firstDay(s.first), by))); return { ...at, out: leaves(s, chosenRule(s.rule, w.repeat, spot.day, to), to), here: w.when ? now : at.when }; }
  if (!s.rule) return by ? cant(who) : { when: onDay(now, firstDay(s.first)), rule: undefined, out: (gone) => gone, here: now };
  const next = moveRule(s.rule, firstDay(s.first), spot.day, to);
  if (!next) return wrong("The others can't go with it: they'd fall on days this doesn't repeat on. Change how it repeats instead.");
  return { when: onDay(now, next.start), rule: next.rule, out: leaves(s, next.goes, to), here: now };
}

/** This one and the ones after become a series of their own. `before`: the rule the old one keeps; null: this is its first, so it's all of them. */
export function planFollowing(s: Series, spot: Spot, w: Wanted, who: string): { before: Rule; next: Plan } | null {
  if (spot.day <= firstDay(s.first)) return null;
  if (!s.rule) return cant(who);
  const { count, ...open } = s.rule, before = { ...open, until: addDays(spot.day, -1) };
  const rest: Rule = count ? { ...s.rule, count: Math.max(1, count - countBefore(s.rule, firstDay(s.first), spot.day)) } : s.rule;
  const from: Series = { first: onDay(s.first, spot.day), rule: rest };
  // (a day that was moved by itself goes back among the others when only its name changes)
  return { before, next: planAll(from, spot, w, who) ?? alone(from.first, rest) };
}
