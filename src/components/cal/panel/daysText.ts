/* KANBO — Calendar: these days as plain text, to put in a message: "Tuesday 5 January", and under it "09:00 to 09:30  Team standup". */
import { addDays, clock, dayAt, dayFull, instantOf, minuteAt } from "../../../lib/cal/days";
import type { Block } from "../../../lib/cal/types";
import { zoneName } from "../../../lib/cal/words";
import { byDay, rowTime } from "../grid/DayRows";

/** what's somebody's own and stands: not what's only being made or offered, not others' busy times, and nothing that was said no to */
export const standing = (blocks: Block[]): Block[] => blocks.filter((b) => (b.kind === "event" && b.event.mine !== "no") || b.kind === "task");
/** when, for somebody who sees only this line: what ends on another day says which */
function whenOn(b: Block, day: string, zone: string, twelve: boolean): string {
  const [a, z] = rowTime(b, day, zone, twelve), last = dayAt(Math.max(b.start, b.end - 1), zone);
  return !z ? a : last === day ? `${a} to ${z}` : `${a} until ${last < addDays(day, 7) ? dayFull(last).split(" ")[0] : dayFull(last)} ${clock(minuteAt(b.end, zone), twelve)}`;
}
/** nothing on any of them: nothing. look: the zone they're looked at in, which whoever reads it can't know */
export function daysText(blocks: Block[], days: string[], zone: string, twelve: boolean, look?: string | null): string {
  const on = byDay(standing(blocks), days, zone), out = days.flatMap((d) => {
    // (whole days first, also those of something longer; then from when it's on that day)
    const from = instantOf(d, 0, zone), at = (b: Block) => (rowTime(b, d, zone, twelve)[0] === "All day" ? -Infinity : Math.max(b.start, from)), list = (on.get(d) ?? []).map((b) => ({ b, n: at(b) })).sort((a, b) => (a.n === b.n ? 0 : a.n - b.n)).map((x) => x.b); if (!list.length) return [];
    return [[dayFull(d), ...list.map((b) => `${whenOn(b, d, zone, twelve)}  ${b.title.trim() || "No title"}`)].join("\n")];
  });
  return out.length && look ? [`Times as they are in ${zoneName(look)}`, ...out].join("\n\n") : out.join("\n\n");
}
