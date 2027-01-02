/* A link that opens Kanbo's settings at one section: /today?settings=notifications (the CRM's "Your account" and
   "Notification settings", src/crm/shell/leave.ts). */
import type { SettingsSection } from "../components/SettingsModal";

const SECTIONS: Record<SettingsSection, true> = {
  profile: true, appearance: true, notifications: true, calendar: true, email: true, developers: true,
  workspace: true, reports: true, billing: true, tags: true, shortcuts: true, data: true, account: true,
};

const KEPT = "kanbo:settings-link", KEPT_MS = 30 * 60_000;
/** Opened signed out: kept in this tab, as signing in with Google comes back to the home page (Root, before the sign-in page). */
export function rememberSettingsLink(now = Date.now()): void {
  try {
    const q = new URL(window.location.href).searchParams, settings = q.get("settings");
    if (settings) sessionStorage.setItem(KEPT, JSON.stringify({ settings, ws: q.get("ws"), at: now }));
  } catch { /* storage blocked: the address still says it, unless they sign in with Google */ }
}
function kept(now = Date.now()): { settings: string; ws: string | null } | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as { settings?: unknown; ws?: unknown; at?: unknown } | null;
    sessionStorage.removeItem(KEPT);
    return k && typeof k.settings === "string" && now - Number(k.at) < KEPT_MS ? { settings: k.settings, ws: typeof k.ws === "string" ? k.ws : null } : null;
  } catch { return null; }
}

/** What the address asks for by this name, taken off the address so a reload doesn't ask again. */
function take(name: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const url = new URL(window.location.href), asked = url.searchParams.get(name);
    if (asked === null) return null;
    url.searchParams.delete(name);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    return asked;
  } catch {
    return null;
  }
}

/** The section the address asks for (or asked for before they signed in), and the workspace it's about:
 *  /today?settings=reports&ws=<id>, the email about a report (0064). Null: none, or not one of ours. */
export function takeSettingsLink(): { section: SettingsSection; workspace: string | null } | null {
  const before = kept(), here = take("settings"), asked = here ?? before?.settings ?? null;
  if (asked === null || !Object.prototype.hasOwnProperty.call(SECTIONS, asked)) return null;
  return { section: asked as SettingsSection, workspace: (here !== null ? take("ws") : before?.ws) || null };
}

/** /today?workspace=new: the CRM's "Create a workspace in Kanbo" (src/crm/CrmApp.tsx). Kanbo's New workspace window. */
export const takeNewWorkspaceLink = (): boolean => take("workspace") === "new";
/** /?focus=1: the phone's notice that the focus time is over, pressed. The focus page. */
export const takeFocusLink = (): boolean => take("focus") === "1";

/** /calendar?event=<id>&day=2027-01-05: the word before a meeting, pressed. The Calendar at that event (at that day, if it isn't there any more). */
export interface EventLink { event: string; day: string | null; /** its name, where it's known: for when it isn't there any more */ title?: string }
/** What the Calendar is asked to open, from anywhere in Kanbo (the command menu): something new, its field for a date, times to share, a booking
 *  link, a teammate's times, or just a day. */
export type CalWish = { do: "new" | "date" | "share" | "link" | "mates" } | { do: "day"; day: string; /** the whole month was meant: this is its first day */ month?: true };
export function eventLinkOf(pathname: string, q: URLSearchParams): EventLink | null {
  const event = q.get("event"), day = q.get("day");
  return event && /^\/calendar\/?$/.test(pathname) ? { event, day: day && /^\d{4}-\d\d-\d\d$/.test(day) ? day : null } : null;
}
export function takeEventLink(): EventLink | null {
  const asked = typeof window === "undefined" ? null : eventLinkOf(window.location.pathname, new URLSearchParams(window.location.search));
  if (asked) { take("event"); take("day"); }
  return asked;
}
