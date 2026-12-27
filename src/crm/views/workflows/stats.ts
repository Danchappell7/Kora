/* KANBO CRM — what a workflow has been doing, from its runs. Pure. */
import type { Workflow, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { sameGraph } from "./graph";

export type RunStatus = WorkflowRun["status"];
export const RUN_LABEL: Record<RunStatus, string> = { queued: "Queued", running: "Running", waiting: "Waiting", done: "Done", stopped: "Stopped", failed: "Failed", cancelled: "Cancelled" };
export const RUN_HELP: Record<RunStatus, string> = {
  queued: "It starts in a moment.", running: "It's working through its steps.", waiting: "It's paused at a delay and carries on by itself.", done: "Every step ran.",
  stopped: "A filter ended it early, as it was set up to.", failed: "A step went wrong and the run ended there.", cancelled: "Someone cancelled it.",
};
export const isLive = (s: RunStatus) => s === "queued" || s === "running" || s === "waiting";
/** Not a run: a request that came to a webhook's address before it was on, kept to set the steps up with. */
export const onlyKept = (r: WorkflowRun): boolean => r.trigger.sample === true;
export const KEPT_LABEL = "Received", KEPT_HELP = "The workflow wasn't on when this arrived, so nothing ran. Its fields are kept for setting up the steps.";

/** Put off because a step couldn't get through (the AI was busy, say), not because of a delay in the workflow: a delay leaves its own step waiting. */
export const held = (r: WorkflowRun): boolean => r.status === "waiting" && !r.waitingFor && !r.steps.some((s) => s.outcome === "waiting");

export interface WorkflowStats { last: WorkflowRun | null; week: number; failed: number; days: number[] /* 7, today last */; more: boolean }
const DAY = 86_400_000;
export function workflowStats(all: WorkflowRun[], now: Date, limit: number): WorkflowStats {
  const runs = all.filter((r) => !onlyKept(r));
  const end = new Date(now); end.setHours(24, 0, 0, 0);
  const days = [0, 0, 0, 0, 0, 0, 0];
  let week = 0, failed = 0, last: WorkflowRun | null = null;
  for (const r of runs) {
    if (!last || r.startedAt > last.startedAt) last = r;
    const ago = Math.floor((end.getTime() - Date.parse(r.startedAt)) / DAY);
    if (ago >= 0 && ago < 7) { days[6 - ago]++; week++; if (r.status === "failed") failed++; }
  }
  return { last, week, failed, days, more: all.length >= limit && week === runs.length };
}

export type WorkflowState = "draft" | "on" | "off";
export const stateOf = (w: Workflow): WorkflowState => (!w.published ? "draft" : w.enabled ? "on" : "off");
export const hasChanges = (w: Workflow) => !!w.published && !sameGraph(w.draft, w.published);
export const STATE_LABEL: Record<WorkflowState, string> = { draft: "Draft", on: "On", off: "Off" };

/** "12s", "3 min", "2 h 5 min": how long a run took. */
export function took(from: string, to: string | null): string {
  if (!to) return "";
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 1) return "under 1s";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.round(h / 24);
  return `${d} ${d === 1 ? "day" : "days"}`;
}
