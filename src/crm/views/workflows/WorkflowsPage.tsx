/* KANBO CRM — Automations › Workflows: the list, or one workflow. */
import { Button, EmptyState } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmPage } from "../../kit";
import { go } from "../../router";
import { levelOf } from "./access";
import { WorkflowList } from "./WorkflowList";
import { WorkflowView } from "./WorkflowView";
import "./workflows.css";

export interface WorkflowsPageProps { route: Extract<CrmRoute, { page: "workflows" }> }
export function WorkflowsPage({ route }: WorkflowsPageProps): JSX.Element {
  const crm = useCrm();
  if (!route.id) return <WorkflowList />;
  const wf = crm.workflows.find((w) => w.id === route.id && levelOf(w, crm) > 0);
  if (!wf) {
    return <CrmPage title="Workflow" crumbs={[{ label: "Workflows", to: { page: "workflows" } }]}><EmptyState title="That workflow isn't here" body="It may have been deleted, or it isn't shared with you. Whoever made it, or an admin, can share it." action={<Button onClick={() => go({ page: "workflows" })}>See all workflows</Button>} /></CrmPage>;
  }
  return <WorkflowView key={wf.id} wf={wf} route={route} />;
}
export default WorkflowsPage;
