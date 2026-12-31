/* KANBO CRM — "Report" on what's in it (update 0064). Null until that has run. The window is Kanbo's own, shown by Root. */
import { useContext } from "react";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { askReport, useSafety, type Reported } from "../../lib/safety";
import { useCrm } from "../data/store";
import { ShellContext } from "./ShellContext";

export type ReportIt = (type: Extract<Reported, `crm_${string}`>, id: Id, of: { /** whose it is */ by: Id | null | undefined; /** what it says */ text: string }) => void;

export function useReport(): ReportIt | null {
  const crm = useCrm(), shell = useContext(ShellContext), { on } = useSafety();
  if (!on) return null;
  return (type, id, { by: whose, text }) => {
    const by = whose === crm.me.id ? null : whose;
    askReport({ type, id, text, workspaceId: crm.workspaceId, workspaceName: shell?.workspace.name, userId: by, name: by ? crm.member(by)?.name : undefined });
  };
}
