/* KANBO CRM — what the shell itself knows, for its own parts (sidebar, ⌘K, home): the workspaces this person can
   switch between, the theme, the sidebar, and leaving for Kanbo. */
import { createContext, useContext } from "react";
import type { CrmWorkspace } from "../access";
import type { LostCell } from "../data/closing";
import type { ThemeChoice } from "../../lib/crmTheme";
import type { useSidebarPrefs } from "./prefs";

export interface ShellInfo {
  workspaces: CrmWorkspace[]; workspace: CrmWorkspace; switchWorkspace(id: string): void;
  theme: "light" | "dark"; flipTheme(): void;
  /** what they picked, "system" included */
  themeChoice: ThemeChoice; chooseTheme(c: ThemeChoice): void;
  /** absent where nobody signs in (this device only) */
  signOut?(): void;
  sidebar: ReturnType<typeof useSidebarPrefs>; toggleSidebar(): void;
  /** the sidebar is its rail: they folded it, or a record and Ask are both open and the page needs the room */
  rail?: boolean;
  phone: boolean;
  leave(): void;
  /** the team's CRM has closed (0069) while they were writing in it: this lets it go */
  shut?(): void;
  /** …and what was refused because of it, in the fields it was written in */
  lost?: { cells: LostCell[]; done(): void };
}
export const ShellContext = createContext<ShellInfo | null>(null);
export function useShell(): ShellInfo {
  const v = useContext(ShellContext);
  if (!v) throw new Error("useShell needs the CRM shell around it");
  return v;
}
