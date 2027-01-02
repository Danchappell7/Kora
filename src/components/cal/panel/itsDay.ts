/* KANBO — Calendar: a day of a series under the id it has by now. Google names the days of a series after the time each was meant for, so a series
   that's moved as a whole (by hand here, in another window, or in Google itself) has other ids, and what was typed in one of them is looked for by
   its day. (Pure.) */
import type { ExternalEvent } from "../../../data/types";
import { dayAt, daysFrom, weekStartOf } from "../../../lib/cal/days";
import { othersIn } from "../../../lib/cal/people";
import { parseRepeat } from "../../../lib/cal/repeat";
import { eventCalendarKey } from "../../../lib/calendars";

export const startDay = (e: Pick<ExternalEvent, "allDay" | "start">, zone: string): string => (e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), zone));
/** the day its series has it on: one that was moved by itself is still that day's */
function ownDay(e: ExternalEvent, zone: string): string {
  const t = e.provider === "google" && e.series ? /_(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(e.ref ?? "") : null;
  return !t ? startDay(e, zone) : t[4] ? dayAt(Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5]), zone) : `${t[1]}-${t[2]}-${t[3]}`;
}
/** It's on one day of its week, its month or its year, and goes to another: how far off it may be and still be this one and not the next. (Three days
 *  in a week it could be either, so it has to be the same week) */
function near(rule: string | null | undefined, day: string, other: string, zone: string): boolean {
  const r = parseRepeat(rule, day, zone), off = Math.abs(daysFrom(day, other)); if (!r || r.fixed || r.every === "day" || (r.on?.length ?? 1) > 1) return false;
  return r.every === "week" ? off <= 2 || (off === 3 && weekStartOf(day) === weekStartOf(other)) : off <= (r.every === "month" ? 13 : 180);
}
/** which one it is among those of its name: a series, or one by itself, in its calendar */
export const sign = (e: ExternalEvent): string => `${eventCalendarKey(e)}|${e.series ?? e.ref}`;
/** the others of its name in its account, as they are now */
export const named = (e: ExternalEvent, events: readonly ExternalEvent[]): string[] => [...new Set(events.filter((x) => x.connectionId === e.connectionId && x.title === e.title && sign(x) !== sign(e)).map(sign))];
/** Which of these it is. none: it isn't there any more; many: nobody can tell. (Of its own account only, and only what's been read.) beside: what else
 *  of its name there was before: that isn't it. Not known, only an id can say that one came out of the other */
export function itsDay(e: ExternalEvent, events: readonly ExternalEvent[], zone: string, beside?: readonly string[]): ExternalEvent | "none" | "many" {
  // (it began to repeat since: the series is called what it was called)
  const series = e.series ?? e.ref, key = eventCalendarKey(e), day = ownDay(e, zone), all = events.filter((x) => x.id !== e.id && x.series && eventCalendarKey(x) === key), own = all.filter((x) => x.series === series), one = (some: ExternalEvent[]) => (some.length > 1 ? "many" : some[0]);
  if (!series) return "none";
  const there = one(own.filter((x) => ownDay(x, zone) === day)); if (there) return there;
  const who = (x: ExternalEvent) => othersIn(x).map((p) => p.email.toLowerCase()).sort().join(), fresh = (x: ExternalEvent) => !!beside && !beside.includes(sign(x)), alike = (x: ExternalEvent) => x.title === e.title && who(x) === who(e);
  // somebody has put it in another calendar of the same account. Google calls it there what it called it here; Outlook doesn't, so it's the one that's new there and just like it
  const moved = one(events.filter((x) => x.id !== e.id && x.connectionId === e.connectionId && eventCalendarKey(x) !== key && x.canEdit !== false && (x.provider === "google" ? x.ref === e.ref : fresh(x) && alike(x) && x.start === e.start && x.end === e.end))); if (moved) return moved;
  // Those from some day on are a series of their own now: it's called the same, the same people are in it, and the old one has ended, as far as it's been read.
  // (That's so, too, when this one was deleted and another of its name is on that day. So it's one that wasn't there before; or Google's own, whose id says what it was cut from)
  const ended = !!e.series && !own.some((x) => ownDay(x, zone) >= day), cut = (x: ExternalEvent) => x.provider === "google" && x.series!.startsWith(`${series}_R`);
  const split = ended && one(all.filter((x) => x.series !== series && ownDay(x, zone) === day && alike(x) && (cut(x) || fresh(x)))); if (split) return split;
  return one(own.filter((x) => near(e.repeat, day, ownDay(x, zone), zone))) ?? "none";
}
