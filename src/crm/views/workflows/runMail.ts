/* KANBO CRM — what became of the emails in a run. "Send email" puts an email in the outbox, where it waits its turn (5 minutes
   apart, 12 an hour), so a run is over before its email has gone. Its line here says where the email has really got to. */
import { useEffect, useMemo } from "react";
import type { Id, OutboxItem, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { useSide } from "../../data/store";
import { whenLabel } from "../email/lib";

type Step = WorkflowRun["steps"][number];
/** the email this step put in the outbox */
export const emailOf = (g: WorkflowGraph, s: Step): Id | null => {
  const id = g.blocks[s.blockId]?.type === "send_email" && s.ok ? (s.output as { email?: unknown } | undefined)?.email : null;
  return typeof id === "string" && id ? id : null;
};
/** Where an email has got to, in a line. `bad`: it didn't go. */
export function mailLine(o: OutboxItem, now = new Date()): { text: string; bad: boolean } {
  const time = (iso: string) => whenLabel(iso, now).replace(/^today, /, "");
  if (o.status === "sent") return { text: `Sent ${time(o.sentAt ?? o.sendAt)}`, bad: false };
  if (o.status === "sending") return { text: "Going now", bad: false };
  if (o.status === "queued") { const at = time(o.sendAt); return { text: Date.parse(o.sendAt) - now.getTime() < 60_000 ? "Queued, going shortly" : `Queued, due ${/^\d/.test(at) ? "about " : ""}${at}`, bad: false }; }
  const why = o.error?.replace(/^Not sent: /, "");
  return { text: `Not sent: ${why || (o.status === "cancelled" ? "it was stopped in the outbox." : "something went wrong.")}`, bad: o.status === "failed" || !!why };
}
/** The outbox's word on every email in a run, by its id, kept fresh while one waits. Empty for those this person can't see. */
export function useRunMail(g: WorkflowGraph, run: WorkflowRun, /** a test sends nothing */ off: boolean): Map<Id, OutboxItem> {
  const key = off ? "" : run.steps.map((s) => emailOf(g, s)).filter(Boolean).join();
  const { data, reload } = useSide<OutboxItem[]>(`workflow-mail:${key}`, async (b) => (key ? b.outbox({ ids: key.split(","), limit: key.split(",").length }) : []), { what: "automation" });
  const waiting = !!data?.some((o) => o.status === "queued" || o.status === "sending");
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => { if (document.visibilityState !== "hidden") reload(); }, 15_000);
    return () => window.clearInterval(t);
  }, [waiting, reload]);
  return useMemo(() => new Map((data ?? []).map((o) => [o.id, o])), [data]);
}
