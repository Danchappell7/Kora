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

/** Where they set off from, once: null when it was Kanbo itself, or too long ago to mean this trip. */
export function takeConnectFrom(now = Date.now(), trip: Trip = "mail"): string | null {
  try {
    const raw = localStorage.getItem(KEY[trip]);
    localStorage.removeItem(KEY[trip]);
    const v = raw ? (JSON.parse(raw) as { path?: unknown; at?: unknown }) : null;
    return v && ours(v.path) && typeof v.at === "number" && now - v.at >= 0 && now - v.at < GOOD_FOR ? v.path : null;
  } catch { return null; }
}
