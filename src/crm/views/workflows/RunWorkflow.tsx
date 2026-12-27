/* ============================================================
   KANBO CRM — run a workflow on the records you have in hand: from a
   record, or from what's ticked in a table or board.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Id, Workflow } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, blockTitle } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, EmptyState, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Src } from "../../contracts";
import { useCrm } from "../../data/store";
import { go } from "../../router";
import { levelOf } from "./access";
import { AnswerFields, asksOf, cleaned, missing, type Answers } from "./Questions";
import { useWorkflowActions } from "./actions";
import { blankGraph, blockSummary, iconOf, runnableOn, toneOf, UNNAMED } from "./catalog";
import { subtree } from "./graph";
import { SETUP_NOTE } from "./words";
import "./workflows.css";

export interface RunWorkflowProps { recordIds?: Id[]; entryIds?: Id[]; src: Src; onClose(): void }
const PLAN = 8;
/** how many the server starts in one go */
const AT_ONCE = 250;

export function RunWorkflow({ recordIds, entryIds, src, onClose }: RunWorkflowProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), act = useWorkflowActions();
  const objectId = src.objectId ?? crm.list(src.listId ?? "")?.objectId, object = crm.object(objectId ?? "");
  const n = entryIds?.length || recordIds?.length || 0;
  const can = useMemo(() => crm.workflows.filter((w) => w.published && levelOf(w, crm) > 0 && runnableOn(w.published, entryIds?.length ? src : { objectId: objectId ?? "" }, objectId)).sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(a.published!.trigger.type === "manual") - Number(b.published!.trigger.type === "manual") || a.name.localeCompare(b.name)), [crm.workflows, crm.me, src, objectId, entryIds]);
  const [id, setId] = useState<Id | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wf: Workflow | undefined = can.find((w) => w.id === id) ?? can.find((w) => w.enabled);
  const things = `${n.toLocaleString("en-GB")} ${(n === 1 ? object?.singular : object?.plural)?.toLowerCase() ?? (n === 1 ? "record" : "records")}`;
  const g = wf?.published ?? null, steps = g?.first ? subtree(g, g.first) : [];

  const asks = asksOf(wf), [answers, setAnswers] = useState<Answers>({}), [tried, setTried] = useState(false), [bad, setBad] = useState<string[]>([]);
  const far = useRef<{ id: Id | null; sent: number; started: number }>({ id: null, sent: 0, started: 0 }), gone = useRef(false), [done, setDone] = useState(0);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  const run = async () => {
    if (!wf || busy) return;
    if (asks.length) { setTried(true); if (missing(asks, answers).length || asks.some((q) => bad.includes(q.id))) return; }
    setBusy(true); setError(null);
    // a big selection goes a part at a time; pressing Run again after a failure carries on with the rest
    const onEntries = wf.published!.trigger.type === "entry_action" || !recordIds?.length, all = (onEntries ? entryIds : recordIds) ?? [];
    let { sent, started } = far.current.id === wf.id ? far.current : { sent: 0, started: 0 };
    try {
      for (; sent < all.length; sent += AT_ONCE) {
        if (all.length > AT_ONCE) setDone(started);
        const part = all.slice(sent, sent + AT_ONCE);
        started += (await crm.backend.runWorkflow(wf.id, { ...(onEntries ? { entryIds: part } : { recordIds: part }), ...(asks.length ? { answers: cleaned(asks, answers) } : {}) })).started;
        far.current = { id: wf.id, sent: sent + AT_ONCE, started };
        if (gone.current && sent + AT_ONCE < all.length) return void toast.toast(`Stopped. ${wf.name} started on ${started.toLocaleString("en-GB")} of ${things}.`);     // closed part of the way
      }
      if (!started) { far.current = { id: wf.id, sent: 0, started: 0 }; setError("It didn't start. The records may be gone, or the workflow is off."); setBusy(false); return; }
      toast.action(`${wf.name} is running on ${n === 1 ? (recordIds?.[0] && crm.peek(recordIds[0])?.name) || things : started === n ? things : started.toLocaleString("en-GB")}.`, "See runs", () => go({ page: "workflows", id: wf.id, tab: "runs" }));
      onClose();
    } catch (e) {
      const why = e instanceof Error && e.message ? e.message : "It didn't start. Try again.";
      setError(started ? `${started.toLocaleString("en-GB")} of ${n.toLocaleString("en-GB")} started, then it stopped: ${why} Press Run to carry on with the rest.` : why); setBusy(false);
    }
  };
  const make = async () => {
    const draft = src.listId && entryIds?.length ? blankGraph("entry_action", { listId: src.listId }) : blankGraph("record_action", objectId ? { objectId } : {});
    if (await act.create({ name: UNNAMED, draft })) onClose();
  };

  return (
    <Sheet open onClose={onClose} label="Run a workflow" title={n ? `Run a workflow on ${(n === 1 && recordIds?.[0] && crm.peek(recordIds[0])?.name) || things}` : "Run a workflow"} width={480}
      footer={can.length > 0 ? <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" icon="play" loading={busy} disabled={!wf?.enabled || !crm.functions || !n} onClick={() => void run()}>{n > 1 ? `Run on ${n.toLocaleString("en-GB")}` : "Run"}</Button></> : undefined}>
      <div className="kcw-dialog">
        {!crm.functions && <p className="kcw-bad">{SETUP_NOTE}</p>}
        {can.length === 0 ? (
          <EmptyState size="sm" title="Nothing to run here yet" body={`Make a workflow with the trigger “Run from a record”${object ? ` for ${object.plural.toLowerCase()}` : ""}, publish it, and it shows up here.`} action={<Button variant="primary" loading={act.busy === "new"} onClick={() => void make()}>Make one</Button>} />
        ) : (
          <>
            <div className="kcw-choice" role="radiogroup" aria-label="Workflow">
              {can.map((w) => (
                <button key={w.id} type="button" role="radio" aria-checked={w.id === wf?.id} disabled={!w.enabled || busy} onClick={() => { setId(w.id); setError(null); setTried(false); }}
                  onKeyDown={(e) => { const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0; if (!d) return; e.preventDefault(); const on = can.filter((x) => x.enabled), next = on[(on.findIndex((x) => x.id === w.id) + d + on.length) % on.length]; setId(next.id); const all = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button"); all?.[can.indexOf(next)]?.focus(); }}>
                  <span className="kcw-ico" data-tone="trigger"><Icon name={iconOf(w.published!.trigger.type)} size={16} sw={1.75} /></span>
                  <span><b>{w.name}</b>{(!w.enabled || w.description) && <small>{w.enabled ? w.description : "It's off. Turn it on from its page first."}</small>}</span>
                  {w.id === wf?.id ? <Icon name="check" size={16} sw={2} /> : <span />}
                </button>
              ))}
            </div>
            {asks.length > 0 && <section className="kcw-sub"><h3>It asks first</h3><AnswerFields focus={id === null} key={wf!.id} asks={asks} value={answers} onChange={setAnswers} tried={tried} onInvalid={(q, x) => setBad((was) => (x ? [...new Set([...was, q])] : was.filter((y) => y !== q)))} />{n > 1 && <p className="kcw-note">Every run gets the same answers.</p>}</section>}
            {g && (
              <section className="kcw-sub">
                <h3>What it does</h3>
                {steps.length ? (
                  <ol className="kcw-plan">
                    {steps.slice(0, PLAN).map((b) => { const x = g.blocks[b], sum = blockSummary(x, g, crm); return <li key={b}><span className="kcw-ico" data-size="sm" data-tone={toneOf(x.type)}><Icon name={iconOf(x.type)} size={14} sw={1.75} /></span><span title={sum}>{blockTitle(x)}{sum && blockTitle(x) === BLOCKS[x.type]?.title ? `: ${sum}` : ""}</span></li>; })}
                    {steps.length > PLAN && <li><span /><span className="kcw-quiet">and {steps.length - PLAN} more</span></li>}
                  </ol>
                ) : <p className="kcw-note">It has no steps.</p>}
                {n > 1 && <p className="kcw-note">It runs once for each, so you can see every result under Runs.{n > AT_ONCE && ` It starts ${AT_ONCE} at a time, so keep this open until they've all started.`}</p>}
              </section>
            )}
            {busy && n > AT_ONCE && <p className="kcw-note" role="status">{done.toLocaleString("en-GB")} of {n.toLocaleString("en-GB")} started…</p>}
            {error && <p className="kcw-bad" data-tone="signal" role="alert">{error}</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
export default RunWorkflow;
