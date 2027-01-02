/* KANBO CRM — back to Kanbo, without a reload when nothing on the page would be lost (entryChunks.ts). */
import { switchArea } from "../../entryChunks";
import { isSupabaseConfigured } from "../../lib/supabase";
import { mayLeave } from "../router";
import { kanboHref } from "./prefs";

/** One of Kanbo's own settings: Kanbo opens at Today with that section on top (App.tsx reads ?settings=). */
export type KanboSettings = "profile" | "notifications" | "calendar" /* and integrations: Slack is there */;
export const openKanboSettings = (section: KanboSettings): void => leaveForKanbo(`/today?settings=${section}`);

export function leaveForKanbo(to: string = kanboHref()): void {
  if (mayLeave()) switchArea(to);
}
const taskInKanbo = (id: string) => `/?task=${encodeURIComponent(id)}`;
/** A link to one of the CRM's tasks, where the team's CRM is closed (0069): the task is still theirs, in Kanbo. */
export const goOnToTask = (id: string): void => switchArea(taskInKanbo(id), true);
/** A task in Kanbo, in a tab of its own. (The sample is only in this page, so there it opens here: a new tab wouldn't have it.) */
export function openTaskInKanbo(id: string): void {
  const to = taskInKanbo(id);
  if (isSupabaseConfigured) window.open(to, "_blank", "noopener");
  else leaveForKanbo(to);
}
