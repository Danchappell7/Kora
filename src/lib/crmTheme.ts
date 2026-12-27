/* ============================================================
   KANBO — light or dark, for each area.
   Kanbo's own choice is "kanbo-theme" (light, dark or system; dark
   until someone picks: App.tsx). The CRM has its own,
   "kanbo-crm-theme" (light, dark or system; light until someone
   picks); changing one never changes the other. public/theme-init.js paints by the same two rules before
   React mounts, so neither flashes the other's colours.
   ============================================================ */
export type ThemeName = "light" | "dark";
/** What someone picked; "system" is whatever this device is set to. */
export type CrmThemeChoice = ThemeName | "system";
export const CRM_THEME_KEY = "kanbo-crm-theme";

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };

const deviceTheme = (): ThemeName => { try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch { return "light"; } };
/** The CRM's choice: light until they pick. */
export function crmThemeChoice(): CrmThemeChoice {
  const s = read(CRM_THEME_KEY);
  return s === "dark" || s === "system" ? s : "light";
}
/** …and what that is now. */
export const themeOf = (c: CrmThemeChoice): ThemeName => (c === "system" ? deviceTheme() : c);
export const crmTheme = (): ThemeName => themeOf(crmThemeChoice());
export function saveCrmTheme(t: CrmThemeChoice): void {
  try { localStorage.setItem(CRM_THEME_KEY, t); } catch { /* private mode: only this page remembers */ }
}
/** Kanbo's, worked out as App.tsx does. */
export function kanboTheme(): ThemeName {
  const s = read("kanbo-theme");
  if (s === "light") return "light";
  if (s !== "system") return "dark";
  return deviceTheme();
}
export const paintTheme = (t: ThemeName): void => document.documentElement.setAttribute("data-theme", t);
