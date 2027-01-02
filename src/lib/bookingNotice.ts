/* KANBO — the Inbox's line about a booking (0070): who did what, and when that is for whoever reads it. */
import type { ActivityMeta } from "../data/types";
import { clock, dayAt, dayShort, localZone, minuteAt } from "./cal/days";

/** does whoever is reading say half past two, or 14:30? */
export const twelveHours = (): boolean => { try { return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 === true; } catch { return false; } };

export function bookingSay(b: NonNullable<ActivityMeta["booking"]>, zone = localZone(), twelve = twelveHours()): string {
  const t = Date.parse(b.at), when = `${dayShort(dayAt(t, zone))}, ${clock(minuteAt(t, zone), twelve)}`;
  if (b.event === "booked") return `${b.who} booked ${when}`;
  if (b.event === "moved") return `${b.who} moved it to ${when}`;
  if (b.event === "cancelled") return `${b.who} cancelled ${when}${b.why ? `: ${b.why}` : ""}`;
  if (b.event === "trying") return `${b.who} wants to cancel ${when}. Your calendar didn’t say that it’s gone, so it’s still on. Kanbo will try again, or delete it there yourself.${b.why ? ` They wrote: ${b.why}` : ""}`;
  if (b.event === "repeats") return `${b.who} wants to cancel ${when}. It’s a repeating meeting now, which Kanbo leaves to you: delete that day in your calendar.${b.why ? ` They wrote: ${b.why}` : ""}`;
  if (b.event === "kept") return `${b.who} wants to keep ${when} after all.`;
  return `${b.who} wants to cancel ${when}. Kanbo can’t change your calendar just now: delete it there.${b.why ? ` They wrote: ${b.why}` : ""}`;
}
