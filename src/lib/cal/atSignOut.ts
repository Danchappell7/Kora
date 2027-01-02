/* ============================================================
   KANBO — Calendar: what has to go before somebody signs out,
   or disconnects an account: a deletion whose Undo is still offered,
   and changes on their way. Afterwards Google and Outlook can't be
   told any more.
   By itself, so that signing out doesn't fetch the calendar.
   ============================================================ */
let finish: (() => Promise<void>) | null = null;
/** useCalendar says how */
export const atSignOut = (f: () => Promise<void>): void => { finish = f; };
const forgets = new Set<() => void>();
/** …and what's only kept in memory, and goes at once */
export const forgetAtSignOut = (f: () => void): void => { forgets.add(f); };
/** what didn't come in its time isn't waited for a second time ("Sign out of all devices" comes through here twice) */
let late = false;
/** Sends it, and waits for the answers, but not for ever. */
export async function finishCalendar(ms = 5000): Promise<void> {
  forgets.forEach((f) => f());
  if (!finish) return;
  let t: ReturnType<typeof setTimeout> | undefined;
  const all = finish().finally(() => { late = false; }); all.catch(() => undefined);
  try { await Promise.race([all, new Promise<void>((r) => { t = setTimeout(() => { late = true; r(); }, late ? 0 : ms); })]); } catch { /* signing out goes on */ } finally { clearTimeout(t); }
}
