/* ============================================================
   KANBO — Calendar: times to offer, beside what somebody has already:
   which of them lie over a meeting of their own, and the next hour
   that's still free (pure, but for what's in sight).
   ============================================================ */
import type { ExternalEvent } from "../../../data/types";
import { addDays, dayAt, instantOf, isWeekend } from "../../../lib/cal/days";
import type { Spot } from "../../../lib/cal/types";

export interface Taken { start: number; end: number; title: string }
/** what keeps somebody: not whole days, nor what they said no to or what leaves them free */
export const takenBy = (events: ExternalEvent[]): Taken[] => events.filter((e) => !e.allDay && e.mine !== "no" && !e.free).map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end), title: e.title.trim() })).sort((a, b) => a.start - b.start);

/** "Launch sync is then". Nothing when it's free */
export function clashSays(start: number, end: number, taken: Taken[]): string {
  const over = taken.filter((t) => t.start < end && t.end > start), name = over[0]?.title || "Something else";
  return !over.length ? "" : over.length === 1 ? `${name} is then` : over.length === 2 ? `${name} and ${over[1].title || "something else"} are then` : `${name} and ${over.length - 1} others are then`;
}
export interface Within { zone: string; /** the earliest it may begin */ from: number; /** minutes of a day */ hours: [number, number]; weekends: boolean; length: number; /** whether the days of these moments have been read. Left out: all of them have */ looked?(start: number, end: number): boolean }
/** the next one that's free, on the half hour; the next that fits at all, if everything's full. null: none of these days has been looked at */
export function nextFree(taken: Pick<Taken, "start" | "end">[], { zone, from, hours: [a, z], weekends, length, looked }: Within): Spot | null {
  let any: Spot | null = null; const today = dayAt(from, zone), last = Math.max(a, z - length);
  for (let i = 0; i < 60; i++) {
    const day = addDays(today, i); if (!weekends && isWeekend(day)) continue;
    for (let m = Math.ceil(a / 30) * 30; m <= last; m += 30) {
      const start = instantOf(day, m, zone), end = start + length * 60_000; if (start < from || (looked && !looked(start, end))) continue;
      any ??= { day, minute: m, length };
      if (!taken.some((t) => t.start < end && t.end > start)) return { day, minute: m, length };
    }
  }
  return any;
}
/** the hours of the days that are in sight beside the form, whole ones. Where none are (a month, a phone): a working day's */
export function hoursInSight(): [number, number] {
  const box = document.querySelector<HTMLElement>(".kcg-scroll"), hour = document.querySelector<HTMLElement>(".kcg-canvas")?.getBoundingClientRect().height ?? 0, head = document.querySelector<HTMLElement>(".kcg-head")?.offsetHeight ?? 0;
  const px = hour / 24; if (!box || px < 1 || !box.clientHeight) return [540, 1080];
  const from = Math.ceil(box.scrollTop / px - 0.1), to = Math.min(24, Math.floor((box.scrollTop + box.clientHeight - head) / px + 0.1));
  return to - from >= 2 ? [from * 60, to * 60] : [540, 1080];
}
