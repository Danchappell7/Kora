import { useEffect, useMemo, useState } from "react";
import type { WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { useSlackStatus } from "../../../components/integrations/useSlackStatus";
import { useCrm } from "../../data/store";
import { subtree } from "./graph";
import { PHONE } from "../../../lib/breakpoints";

/** Is a Slack channel connected in Kanbo's settings? Asked only once a step posts there. Null: no step does, or it isn't known. */
export function useSlack(g: WorkflowGraph): boolean | null {
  const crm = useCrm(), posts = useMemo(() => !!g.first && subtree(g, g.first).some((id) => g.blocks[id]?.type === "slack_message"), [g]);
  const { status, reload } = useSlackStatus(posts ? crm.workspaceId : null), on = posts ? status?.connected ?? null : null;
  // connected in another tab, or by an admin just now: look again on the way back here
  useEffect(() => {
    if (on !== false) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [on, reload]);
  return on;
}

/** A phone, or a window as narrow as one: the side panel becomes a sheet. */
export function useNarrow(query = PHONE): boolean {
  const [on, setOn] = useState(() => !!window.matchMedia?.(query)?.matches);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const f = () => setOn(m.matches);
    f();
    m.addEventListener?.("change", f);
    return () => m.removeEventListener?.("change", f);
  }, [query]);
  return on;
}
