/* A mailbox's calendar, the small part every page has: that one is wanted (said on the window as a mailbox joins without
   its own), and which mailbox somebody is at Google for, so the page they come back to can look for it. */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

const KEY = "kanbo-crm-calendar-for", GOOD_FOR = 30 * 60_000;
export const OFFER = "kanbo-crm-calendar";
export const offerCalendar = (mailboxId: Id): void => { window.dispatchEvent(new CustomEvent<Id>(OFFER, { detail: mailboxId })); };

export function setCalendarTrip(mailboxId: Id | null, now = Date.now()): void {
  try { if (mailboxId) localStorage.setItem(KEY, JSON.stringify([mailboxId, now])); else localStorage.removeItem(KEY); } catch { /* private window: the next check of the mailbox finds it */ }
}
export function calendarTrip(now = Date.now()): Id | null {
  try {
    const [id, at] = JSON.parse(localStorage.getItem(KEY) ?? "[]") as [unknown, unknown];
    return typeof id === "string" && typeof at === "number" && now - at >= 0 && now - at < GOOD_FOR ? id : null;
  } catch { return null; }
}
