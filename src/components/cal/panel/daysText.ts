/* KANBO — Calendar: these days as plain text, to put in a message: "Tuesday 5 January", and under it "09:00 to 09:30  Team standup". */
import { dayFull } from "../../../lib/cal/days";
import type { Block } from "../../../lib/cal/types";
import { zoneName } from "../../../lib/cal/words";
import { byDay, rowTime } from "../grid/DayRows";

/** what's somebody's own and stands: not what's only being made or offered, not others' busy times, and nothing that was said no to */
export const standing = (blocks: Block[]): Block[] => blocks.filter((b) => (b.kind === "event" && b.event.mine !== "no") || b.kind === "task");
/** nothing on any of them: nothing. look: the zone they're looked at in, which whoever reads it can't know */
export function daysText(blocks: Block[], days: string[], zone: string, twelve: boolean, look?: string | null): string {
  const on = byDay(standing(blocks), days, zone), out = days.flatMap((d) => {
    const list = on.get(d) ?? []; if (!list.length) return [];
    return [[dayFull(d), ...list.map((b) => `${rowTime(b, d, zone, twelve).filter(Boolean).join(" to ")}  ${b.title.trim() || "No title"}`)].join("\n")];
  });
  return out.length && look ? [`Times as they are in ${zoneName(look)}`, ...out].join("\n\n") : out.join("\n\n");
}
