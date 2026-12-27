/* KANBO CRM — who may do what to a workflow. Never set: everyone on the team may change it. */
import type { Access, Level, Workflow } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";

export const EVERYONE: Access = { workspace: 2, members: {} };
/** 0 can't see it · 1 can look and run it · 2 can change and publish it · 3 can delete it and say who else may */
export function levelOf(w: Pick<Workflow, "access" | "createdBy">, crm: Pick<Crm, "me" | "isAdmin">): Level {
  if (crm.me.role === "guest") return 0;
  if (crm.isAdmin || w.createdBy === crm.me.id) return 3;
  const a = w.access ?? EVERYONE;
  return Math.max(a.workspace, a.members[crm.me.id] ?? 0) as Level;
}
/** On and off. One that uses something they can't see may be working as it should, so only those it belongs to stop it. */
export const mayTurn = (level: Level, away: boolean): boolean => level >= (away ? 3 : 2);
export const LOOK_ONLY = "You can look at this workflow and run it. Changing it takes edit access: ask whoever made it, or an admin.";
export const NOT_SEEN = "This workflow uses something you can't see, so you can look at it but not change it. If it needs changing, ask an admin.";
