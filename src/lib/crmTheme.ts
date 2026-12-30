/* ============================================================
   KANBO — light or dark, for each area.
   Both open light until someone picks light, dark or system: Kanbo's
   choice is "kanbo-app-theme", the CRM's "kanbo-crm-theme"; changing one
   never changes the other. public/theme-init.js paints by the same
   two rules before React mounts, so neither flashes the other's colours.
   Until 30 December 2026 Kanbo opened dark, and "kanbo-theme" kept
   "dark" for everybody who came by, picked or not. So of what's in
   there only "system" still counts: "dark" may be nobody's choice.
   ============================================================ */
export type ThemeName = "light" | "dark";
/** What someone picked; "system" is whatever this device is set to. */
export type ThemeChoice = ThemeName | "system";
export const THEME_KEY = "kanbo-app-theme", CRM_THEME_KEY = "kanbo-crm-theme";

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };

const deviceTheme = (): ThemeName => { try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch { return "light"; } };
const choiceOf = (s: string | null): ThemeChoice => (s === "dark" || s === "system" ? s : "light");
/** The CRM's choice: light until they pick. */
export const crmThemeChoice = (): ThemeChoice => choiceOf(read(CRM_THEME_KEY));
/** Kanbo's, likewise. */
export const kanboThemeChoice = (): ThemeChoice => choiceOf(read(THEME_KEY) ?? (read("kanbo-theme") === "system" ? "system" : null));
/** …and what that is now. */
export const themeOf = (c: ThemeChoice): ThemeName => (c === "system" ? deviceTheme() : c);
export const crmTheme = (): ThemeName => themeOf(crmThemeChoice());
export const kanboTheme = (): ThemeName => themeOf(kanboThemeChoice());
/** Only when they pick: what nobody chose is never kept. */
export function saveTheme(key: typeof THEME_KEY | typeof CRM_THEME_KEY, t: ThemeChoice): void {
  try { localStorage.setItem(key, t); } catch { /* private mode: only this page remembers */ }
}
export const paintTheme = (t: ThemeName): void => document.documentElement.setAttribute("data-theme", t);
