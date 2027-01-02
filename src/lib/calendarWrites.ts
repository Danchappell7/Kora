/* ============================================================
   KANBO — whether the calendar function in use asks people to let
   Kanbo change their calendars. The privacy policy says one of two
   things, and the one that's true is the function's to know: it goes
   live when the owner renews the functions, not when the website does.
   No answer is the first of the two, which is how it was before.
   ============================================================ */
import { askAbout, openQuestion } from "./openQuestion";

export const loadCalendarWrites = (deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> => askAbout("calendar", (says) => says.writes === true, deps);
const writes = openQuestion(() => loadCalendarWrites());
/** True once Kanbo can be allowed to change events. False until that's certain. */
export const useCalendarWrites = writes.useAnswer;
/** For tests: as if this had just been answered (null: not asked yet). */
export const resetCalendarWrites = writes.reset;
