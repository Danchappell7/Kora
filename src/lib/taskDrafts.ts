/* ============================================================
   KANBO — where the task panel keeps text between visits (this tab's
   sessionStorage): unsent comment drafts and title/description edits
   that couldn't be saved. Its own module so sign-out can forget them
   (clearTaskDrafts) without loading the task panel's code.
   ============================================================ */

/** unsent comment drafts: `kanbo-draft:<user>:<task>` */
export const DRAFT_PREFIX = "kanbo-draft:";
/** title/description text that couldn't be saved: `kanbo-unsaved:<user>:<task>:<field>` */
export const UNSAVED_PREFIX = "kanbo-unsaved:";

/** what isn't saved in the calendar (components/cal/panel/unsaved) */
export const calendarDrafts = (user: string): string => `${UNSAVED_PREFIX}${user}:calendar`;
const forgetters = new Set<() => void>();
/** What's kept in memory too goes with it. The calendar says so when it's first opened, so that signing out doesn't fetch it. */
export const onForgetDrafts = (f: () => void): void => { forgetters.add(f); };

/** What an event says is private, and somebody else signs in at this desk: what others left unsaved in the calendar goes. (Their own stays: the
 *  session may only have run out.) */
export function clearOthersCalendar(user: string): void {
  try {
    const mine = calendarDrafts(user), keys = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i));
    for (const k of keys) if (k?.startsWith(UNSAVED_PREFIX) && k.endsWith(":calendar") && k !== mine) sessionStorage.removeItem(k);
  } catch { /* storage blocked */ }
}

/** Forget every unsent comment draft and unsaved edit in this tab (call on sign-out). */
export function clearTaskDrafts(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith(DRAFT_PREFIX) || k.startsWith(UNSAVED_PREFIX))) doomed.push(k);
    }
    doomed.forEach((k) => sessionStorage.removeItem(k));
  } catch { /* storage blocked */ }
  for (const f of forgetters) try { f(); } catch { /* signing out goes on */ }
}
