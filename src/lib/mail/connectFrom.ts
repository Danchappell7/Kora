/* Google sends people back to Kanbo's own address after they connect a mailbox or a calendar. When they set off from somewhere
   else in Kanbo (the CRM), that place leaves its address here first, and the page they come back to takes them there.
   Kept in localStorage because the way out and the way back can be different tabs. */
type Trip = "mail" | "calendar";
const KEY: Record<Trip, string> = { mail: "kanbo-mail-connect-from", calendar: "kanbo-calendar-connect-from" };
const GOOD_FOR = 30 * 60_000;

/** Only our own pages, and only the CRM's: never an address from anywhere else. */
const ours = (path: unknown): path is string => typeof path === "string" && /^\/crm(?:[/?#]|$)/.test(path) && path.length < 500;

export function noteConnectFrom(path: string, now = Date.now(), trip: Trip = "mail"): void {
  if (!ours(path)) return;
  try { localStorage.setItem(KEY[trip], JSON.stringify({ path, at: now })); } catch { /* private window: they finish in Kanbo */ }
}

/** What was noted, once: null when nothing was, or too long ago to mean this trip. */
function take(key: string, now: number): { path?: unknown; id?: unknown } | null {
  try {
    const raw = localStorage.getItem(key);
    localStorage.removeItem(key);
    const v = raw ? (JSON.parse(raw) as { path?: unknown; id?: unknown; at?: unknown }) : null;
    return v && typeof v.at === "number" && now - v.at >= 0 && now - v.at < GOOD_FOR ? v : null;
  } catch { return null; }
}

/** Where they set off from, once: null when it was Kanbo itself. */
export function takeConnectFrom(now = Date.now(), trip: Trip = "mail"): string | null {
  const path = take(KEY[trip], now)?.path;
  return ours(path) ? path : null;
}

/* "Let Kanbo change this calendar" goes the same way, for an account that's connected already. Which one is noted too, so that
   the page they come back to says what came of it rather than "connected". Any other trip to a calendar forgets it. */
const MORE = "kanbo-calendar-more";
export function noteMore(connectionId?: string, now = Date.now()): void {
  try { if (connectionId) localStorage.setItem(MORE, JSON.stringify({ id: connectionId, at: now })); else localStorage.removeItem(MORE); } catch { /* private window: it says "connected" */ }
}
/** The account Kanbo asked to do more with, once. */
export function takeMore(now = Date.now()): string | null {
  const id = take(MORE, now)?.id;
  return typeof id === "string" && id ? id : null;
}
