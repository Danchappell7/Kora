// ============================================================
// KANBO — of all the events that say somebody's words, the few worth showing.
// Used by the search itself (calSearch.ts) and by the page, for what it has
// already (src/lib/cal/find.ts): one rule, so nothing comes and goes when the
// answer arrives. Pure.
// ============================================================

/** as much of an event as is needed for it */
export interface Found { id: string; title: string; start: string; end: string; series?: string; allDay?: boolean }
export const startsAt = (e: Found) => Date.parse(e.start) || 0;
/** (one that's on just now isn't.) A whole day is a date and no hour: it's over by somebody's own date, `today`; where that isn't known, once
 *  that day is over everywhere, which is twelve hours after Greenwich. */
export function isOver(e: Found, now: number, today?: string): boolean {
  if (!e.allDay) return (Date.parse(e.end) || 0) <= now;
  const start = e.start.slice(0, 10), after = e.end.slice(0, 10);   // (the day after its last one)
  return today ? (after > start ? after <= today : start < today) : (Date.parse(after) || 0) + 12 * 3_600_000 <= now;
}
/** The nearest ones, whether they've been or are to come, in order of time; and whether any were left out. */
export function nearest<T extends Found>(list: T[], most: number, now: number): { list: T[]; more: boolean } {
  const byTime = (a: T, b: T) => startsAt(a) - startsAt(b);
  if (list.length <= most) return { list: [...list].sort(byTime), more: false };
  const far = (e: T) => Math.abs(startsAt(e) - now);
  return { list: [...list].sort((a, b) => far(a) - far(b)).slice(0, most).sort(byTime), more: true };
}
/** Of a repeating event the last one that has been and the next two, not fifty of the same. One of them that was given a name of its own counts by itself. */
export function fewRepeats<T extends Found>(list: T[], now: number, today?: string): T[] {
  const last = new Map<string, T>(), next = new Map<string, T[]>(), name = (e: T) => `${e.series}|${e.title}`;
  for (const e of [...list].sort((a, b) => startsAt(a) - startsAt(b))) {
    if (!e.series) continue;
    if (isOver(e, now, today)) last.set(name(e), e); else next.set(name(e), [...(next.get(name(e)) ?? []), e].slice(0, 2));
  }
  return list.filter((e) => !e.series || last.get(name(e)) === e || (next.get(name(e)) ?? []).includes(e));
}
