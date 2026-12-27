/* KANBO CRM — a workflow's published versions, newest first: shared by its runs (each drawn on its own) and its settings. */
import type { Id, Workflow, WorkflowGraph, WorkflowVersion } from "../../../../supabase/functions/_shared/crm/types";
import { useCrm, useSide } from "../../data/store";

export const versionsKey = (id: Id, version: number) => `workflow-versions:${id}:${version}`;
/** Publishing makes the next number, which is a new list to fetch. */
export const useVersions = (wf: Workflow) => useSide<WorkflowVersion[]>(versionsKey(wf.id, wf.version), async (b) => (wf.version ? [...await b.workflowVersions(wf.id)].sort((x, y) => y.version - x.version) : []));

/** Does this person see everyone's runs? False: "none" may only mean "none for you to see". Undefined while it isn't known. */
export function useSeesRuns(): boolean | undefined {
  // asked again when an object or a list comes into their view, or goes from it
  const crm = useCrm(), side = useSide<boolean>(`workflow-runs-seen:${crm.objects.length}:${crm.lists.length}`, (b) => (crm.isAdmin ? Promise.resolve(true) : b.seesRuns()));
  return crm.isAdmin ? true : side.state === "error" ? false : side.data;
}
/** The steps a run went through: its own version's. `exact` is false when that one isn't kept any more. */
export function graphOfRun(wf: Workflow, version: number, versions: WorkflowVersion[] | undefined): { graph: WorkflowGraph; exact: boolean } {
  if (wf.published && version === wf.version) return { graph: wf.published, exact: true };
  const kept = versions?.find((v) => v.version === version);
  return kept ? { graph: kept.graph, exact: true } : { graph: wf.published ?? wf.draft, exact: false };
}
