/* ============================================================
   KANBO — Calendar: what has to go before somebody signs out: a
   deletion that still has its few seconds, and changes on their way.
   Once the session has ended Google and Outlook can't be told any more.
   By itself, so that signing out doesn't fetch the calendar.
   ============================================================ */
let finish: (() => Promise<void>) | null = null;
/** useCalendar says how */
export const atSignOut = (f: () => Promise<void>): void => { finish = f; };
/** Sends it, and waits for the answers, but not for ever. */
export async function finishCalendar(ms = 5000): Promise<void> {
  if (!finish) return;
  let t: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([finish(), new Promise<void>((r) => { t = setTimeout(r, ms); })]); } catch { /* signing out goes on */ } finally { clearTimeout(t); }
}
