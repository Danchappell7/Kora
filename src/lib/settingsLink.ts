/* A link that opens Kanbo's settings at one section: /today?settings=notifications (the CRM's "Your account" and
   "Notification settings", src/crm/shell/leave.ts). */
import type { SettingsSection } from "../components/SettingsModal";

const SECTIONS: Record<SettingsSection, true> = {
  profile: true, appearance: true, notifications: true, calendar: true, email: true, developers: true,
  workspace: true, reports: true, billing: true, tags: true, shortcuts: true, data: true, account: true,
};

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

/** The section the address asks for. Null: none, or not one of ours. */
export function takeSettingsLink(): SettingsSection | null {
  const asked = take("settings");
  return asked !== null && Object.prototype.hasOwnProperty.call(SECTIONS, asked) ? (asked as SettingsSection) : null;
}

/** …and the workspace it's about: /today?settings=reports&ws=<id> (the email about a report, 0064). Null: whichever they're in. */
export const takeSettingsWorkspace = (): string | null => take("ws") || null;

/** /today?workspace=new: the CRM's "Create a workspace in Kanbo" (src/crm/CrmApp.tsx). Kanbo's New workspace window. */
export const takeNewWorkspaceLink = (): boolean => take("workspace") === "new";
