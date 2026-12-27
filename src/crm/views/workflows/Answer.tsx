/* KANBO CRM — a run that's waiting for somebody's choice: the question, who was asked, and the choices for whoever was. */
import { useState } from "react";
import type { WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { Button } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { MemberChip, RelTime } from "../../kit";

export function Answer({ run, onAnswered }: { run: WorkflowRun; onAnswered(): void }) {
  const crm = useCrm(), toast = useToast(), q = run.waitingFor;
  const [busy, setBusy] = useState<string | null>(null);
  if (!q || run.status !== "waiting") return null;
  const mine = q.askedIds.includes(crm.me.id);
  const answer = async (id: string, label: string) => {
    setBusy(id);
    try { await crm.backend.answerRun(run.id, q.blockId, id); toast.success(`Answered “${label}”. The workflow carries on.`); } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "Your answer didn't go through. Try again."); } finally { setBusy(null); onAnswered(); }
  };
  return (
    <section className="kcw-ask" aria-label="Waiting for an answer">
      <b>{q.question}</b>
      {mine ? <div className="kcw-act">{q.choices.map((c, i) => <Button key={c.id} size="sm" variant={i === 0 ? "primary" : "secondary"} loading={busy === c.id} disabled={busy !== null} onClick={() => void answer(c.id, c.label)}>{c.label}</Button>)}</div>
        : <p className="kcw-note">The choices are {q.choices.map((c) => `“${c.label}”`).join(", ")}. Only the people asked can answer.</p>}
      <p className="kcw-ask-who"><span>Asked</span>{q.askedIds.map((id) => <MemberChip key={id} id={id} size={18} />)}{q.until && <span>until <RelTime iso={q.until} mode="date" /></span>}</p>
    </section>
  );
}
