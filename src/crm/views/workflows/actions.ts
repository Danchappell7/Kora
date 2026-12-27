/* KANBO CRM — what can be done to a whole workflow, from its page or its row in the list. */
import { useCallback, useState } from "react";
import type { Id, Value, Workflow, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { blankGraph } from "./catalog";
import { leaveNotes } from "./Describe";
import { SETUP_NOTE } from "./words";

/** made a moment ago in this tab: its page opens on the trigger */
const fresh = new Set<Id>();
export const isFresh = (id: Id): boolean => fresh.has(id);
export const seenFresh = (id: Id): void => { fresh.delete(id); };

export function useWorkflowActions() {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  // act.model says what went wrong itself
  const during = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | null> => { setBusy(key); try { return await fn(); } catch { return null; } finally { setBusy(null); } }, []);

  const create = useCallback(async (w: { name: string; description?: string; draft?: WorkflowGraph; /** drafted from a description: what to check in it */ notes?: string[] }, key = "new") => {
    const made = await during(key, () => crm.act.model((b) => b.saveWorkflow({ name: w.name, description: w.description ?? "", draft: w.draft ?? blankGraph() })));
    if (made) { if (w.notes) leaveNotes(made.id, w.notes); else fresh.add(made.id); go({ page: "workflows", id: made.id }); }
    return made;
  }, [crm.act, during]);
  const duplicate = useCallback(async (w: Workflow, draft: WorkflowGraph = w.draft) => {
    const made = await create({ name: `${w.name} copy`, description: w.description, draft }, w.id);
    if (made) toast.success("Copied. The copy is a draft until you publish it.");
  }, [create, toast]);
  const whyNot = useCallback((e: unknown, or: string) => { toast.error(e instanceof Error && e.message ? e.message : or); return null; }, [toast]);
  /** stops every run that's going, and says how many that was. Null: it didn't work, and it said why */
  const stopGoing = useCallback(async (w: Workflow): Promise<number | null> => {
    setBusy(w.id);
    try { return await crm.backend.cancelRuns(w.id); } catch (e) { return whyNot(e, "The runs weren't cancelled. Try again."); } finally { setBusy(null); }
  }, [crm, whyNot]);
  const setOn = useCallback(async (w: Workflow, on: boolean) => {
    if (!(await during(w.id, () => crm.act.model((b) => b.saveWorkflow({ id: w.id, enabled: on }))))) return;
    if (on) return void toast.toast(crm.functions ? `“${w.name}” is on.` : `“${w.name}” is on. ${SETUP_NOTE}`);
    // off stops new runs. One that's in a wait, or waiting for an answer, would still go on to send its email next week
    const n = crm.functions ? await crm.backend.runsGoing(w.id).catch(() => null) : 0, one = n === 1;
    if (n === null) return void toast.toast(`“${w.name}” is off, so nothing new starts. A run that's already going carries on: you'll find it under Runs.`);
    if (!n) return void toast.toast(`“${w.name}” is off. Nothing new starts until you turn it on.`);
    const stop = await confirm({
      title: `${count(n)} ${one ? "is" : "are"} still going`, danger: true, action: one ? "Cancel it too" : "Cancel them too", cancel: one ? "Let it finish" : "Let them finish",
      body: `“${w.name}” is off, so nothing new starts. ${one ? "This one" : "These"} started before that, and will still do the steps that are left, such as an email after a wait. Cancelling doesn't undo what's already done.`,
    });
    if (!stop) return void toast.toast(`“${w.name}” is off. ${count(n)} ${one ? "carries on until it's" : "carry on until they're"} done.`);
    const gone = await stopGoing(w);
    if (gone !== null) toast.success(`“${w.name}” is off, and ${count(gone)} ${gone === 1 ? "was" : "were"} cancelled.`);
  }, [crm, during, toast, confirm, stopGoing]);
  /** every run that's still going, however many there are. Says whether there are none left */
  const cancelAll = useCallback(async (w: Workflow): Promise<boolean> => {
    const n = await crm.backend.runsGoing(w.id).catch((e) => whyNot(e, "That didn't work. Try again.")), one = n === 1;
    if (!n) { if (n === 0) toast.toast("Nothing is going any more."); return n === 0; }
    if (!(await confirm({
      title: one ? "Cancel the run that's going?" : `Cancel all ${n.toLocaleString("en-GB")} runs that are going?`, danger: true, action: one ? "Cancel the run" : "Cancel them all", cancel: one ? "Keep it going" : "Keep them going",
      body: `${one ? "It stops where it is. What it has" : "Each stops where it is. What they've"} already done stays done.${w.enabled ? " The workflow stays on, so new ones can still start." : ""}`,
    }))) return false;
    const gone = await stopGoing(w);
    if (gone !== null) toast.success(`${count(gone)} cancelled.`);
    return gone !== null;
  }, [crm, confirm, toast, stopGoing, whyNot]);
  const remove = useCallback(async (w: Workflow): Promise<boolean> => {
    if (!(await confirm({ title: `Delete “${w.name}”?`, body: `${w.published && w.enabled ? "It's on, and stops at once. " : ""}Its steps and the history of its runs go too. This can't be undone.`, action: "Delete workflow", danger: true }))) return false;
    const ok = await during(w.id, async () => { await crm.act.model((b) => b.deleteWorkflow(w.id)); return true; });
    if (ok) toast.success(`“${w.name}” deleted.`);
    return !!ok;
  }, [crm, confirm, during, toast]);
  /** says whether it started */
  const runNow = useCallback(async (w: Workflow, answers?: Record<string, Value>): Promise<boolean> => {
    setBusy(w.id);
    try {
      const { started } = await crm.backend.runWorkflow(w.id, answers ? { answers } : {});
      if (started) { toast.success(`“${w.name}” is running.`); go({ page: "workflows", id: w.id, tab: "runs" }); return true; }
      toast.error("It didn't start. Check it's on, then try again.");
    } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "It didn't start. Try again."); } finally { setBusy(null); }
    return false;
  }, [crm, toast]);
  const starred = useCallback((id: Id) => crm.favorites.some((f) => f.kind === "workflow" && f.refId === id), [crm.favorites]);
  const star = useCallback((id: Id) => { crm.act.toggleFavorite("workflow", id).catch(() => { /* it said so */ }); }, [crm]);
  return { busy, create, duplicate, setOn, cancelAll, remove, runNow, starred, star };
}
const count = (n: number) => (n === 1 ? "1 run" : `${n.toLocaleString("en-GB")} runs`);
