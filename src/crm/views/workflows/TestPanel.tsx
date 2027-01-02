/* ============================================================
   KANBO CRM — test a draft: choose what it starts with, and see what
   each step would do. Nothing is saved or sent (dryRun.ts).
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmEntry, CrmRecord, FilterGroup, Id, RunField, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { matches } from "../../../../supabase/functions/_shared/crm/filter";
import { blockTitle, outcomesOf, TRIGGERS } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, Icon, IconButton } from "../../../components/primitives";
import { useCrm, useRecord, useWrong } from "../../data/store";
import { RecordPicker } from "../../kit";
import { dryRun, testTrigger, type DryRun } from "./dryRun";
import { subtree } from "./graph";
import { useSlack } from "./hooks";
import { useKinds } from "./MoreFields";
import { PickField } from "./Picker";
import { AnswerFields, cleaned, type Answers } from "./Questions";
import { questionsOf } from "./questionsOf";
import { StepList } from "./RunSteps";
import { took } from "./stats";
import { SAMPLE_BODY } from "./sample";
import { sampleOf } from "./Webhook";

export interface TestResult extends DryRun { graph: WorkflowGraph }
/** the record each workflow was last tested on, while the app is open */
const lastOn = new Map<Id, Id>();
const NO_RECORD = new Set(["schedule", "webhook"]);
const TEXTS: Record<string, Record<string, string>> = {
  note_created: { title: "Catch-up call", text: "Keen to go ahead, and asked for a start date in March." },
  task_created: { title: "Send the proposal" },
  activity_logged: { title: "Site visit", text: "Walked round with their team. They want a quote this week." },
  call_logged: { title: "Intro call", outcome: "Interested", text: "Spoke for ten minutes. Wants prices for two sites." },
};

export function TestPanel({ graph, workflowId, problemCount, result, onResult, at, onPick, onClose, onShowProblems, onSetUp, startWith }: { onSetUp(id: string | null): void;
  graph: WorkflowGraph; workflowId: Id; problemCount: number; result: TestResult | null; onResult(r: TestResult | null): void;
  at: number | null; onPick(i: number | null): void; onClose(): void; onShowProblems(): void;
  /** a run's own data to try the draft on */ startWith?: Record<string, unknown> | null;
}) {
  const crm = useCrm();
  const type = graph.trigger.type, config = graph.trigger.config;
  const listId = type.startsWith("entry_") && typeof config.listId === "string" ? config.listId : null;
  const seedId = (startWith?.record as { $record?: Id } | undefined)?.$record ?? lastOn.get(workflowId) ?? null;
  const [recordId, setRecordId] = useState<Id | null>(seedId);
  const [picking, setPicking] = useState(false);
  const pickRef = useRef<HTMLButtonElement>(null);
  const { record } = useRecord(recordId);
  const [body, setBody] = useState(() => JSON.stringify(startWith?.body ?? sampleOf(graph)?.body ?? SAMPLE_BODY, null, 2));
  const [texts, setTexts] = useState<Record<string, string>>(() => ({ ...(TEXTS[type] ?? {}) }));
  const asks = type === "manual" ? questionsOf(config) : [], [answers, setAnswers] = useState<Answers>(() => (startWith?.answers as Answers | undefined) ?? {});
  const kindSide = useKinds(type === "activity_logged"), kind = kindSide.data?.find((k) => k.id === config.kindId);
  const details: RunField[] = (kind?.attributes ?? []).map((a) => ({ id: a.id, label: a.title, type: a.type === "url" ? "text" : a.type, options: a.options?.map((o) => ({ id: o.id, title: o.title })) })), [values, setValues] = useState<Answers>({});
  const approvals = useMemo(() => (graph.first ? subtree(graph, graph.first) : []).map((id) => graph.blocks[id]).filter((b) => b.type === "approval"), [graph]), [replies, setReplies] = useState<Record<string, string>>({});
  const slack = useSlack(graph);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useWrong(null, "That didn’t work. Try again.");
  const signal = useRef({ cancelled: false });
  useEffect(() => () => { signal.current.cancelled = true; }, []);

  // a list's entries, by the record in each
  const [entries, setEntries] = useState<{ entry: CrmEntry; record: CrmRecord }[] | null>(null);
  useEffect(() => {
    if (!listId) return;
    let off = false;
    setEntries(null);
    (async () => {
      const all = (await crm.backend.entries(listId)).slice(0, 500), by = new Map((await crm.backend.recordsById([...new Set(all.map((e) => e.recordId))])).map((r) => [r.id, r]));
      if (!off) setEntries(all.flatMap((entry) => { const r = by.get(entry.recordId); return r ? [{ entry, record: r }] : []; }));
    })().catch((e: Error) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [listId, crm.backend]);
  const objectIds = useMemo(() => {
    const o = typeof config.objectId === "string" && config.objectId ? config.objectId : null;
    return o ? [o] : crm.objects.filter((x) => x.enabled).map((x) => x.id);
  }, [config.objectId, crm.objects]);
  // something to press Run on at once: the latest record the trigger would take, or the list's first
  const objectId = objectIds.length === 1 && !listId && !NO_RECORD.has(type) && type !== "manual" ? objectIds[0] : null;
  useEffect(() => {
    if (recordId || (!objectId && !entries?.length)) return;
    if (entries?.length) { setRecordId(entries[0].record.id); return; }
    let off = false;
    crm.backend.search("", { objectIds: [objectId!], limit: 25 }).then((rows) => {
      const ctx = crm.evalCtx(), fit = rows.find((r) => matches({ record: r, entry: null }, config.filter as FilterGroup | null, ctx)) ?? rows[0];
      if (!off && fit) setRecordId((was) => was ?? fit.id);
    }, () => { /* they can choose one */ });
    return () => { off = true; };
  }, [objectId, entries]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = record && (listId || objectIds.includes(record.objectId)) ? record : undefined;
  const entry = listId ? entries?.find((e) => e.record.id === recordId) : undefined;
  const wantsRecord = !NO_RECORD.has(type);
  const ready = !wantsRecord || type === "manual" || (listId ? !!entry : !!chosen);
  const what = listId ? crm.list(listId)?.name.toLowerCase() : objectIds.length === 1 ? crm.object(objectIds[0])?.singular.toLowerCase() : "record";

  const run = async () => {
    setError(null);
    let data: unknown;
    if (type === "webhook") { try { data = JSON.parse(body); } catch { setError("That isn't valid JSON. Check the commas and quotes."); return; } }
    setBusy(true); onResult(null); onPick(null);
    signal.current.cancelled = true;
    const mine = (signal.current = { cancelled: false });
    try {
      if (recordId) lastOn.set(workflowId, recordId);
      const { trigger, pretend } = testTrigger(graph, crm, { record: entry?.record ?? chosen ?? null, entry: entry?.entry ?? null, body: data, query: sampleOf(graph)?.query, texts, answers: cleaned(asks, answers), values: cleaned(details, values) });
      const got = await dryRun({ graph, crm, workflowId, trigger, entry: entry?.entry ?? null, pretend, signal: mine, replies, slack });
      if (!mine.cancelled) onResult({ ...got, graph });
    } catch (e) { if (!mine.cancelled) setError(e instanceof Error && e.message ? e.message : "The test didn't finish. Try again."); }
    finally { if (!mine.cancelled) setBusy(false); }
  };

  const r = result?.run;
  return (
    <>
      <div className="kcw-panel-head">
        <span className="kcw-ico" data-tone="work"><Icon name="play" size={16} sw={1.75} /></span>
        <div><b className="kcw-step-h">Test</b><span className="kcw-panel-kind">Nothing is saved or sent</span></div>
        <IconButton icon="x" label="Close the test" onClick={onClose} />
      </div>
      <div className="kcw-panel-body">
        {!graph.first ? <p className="kcw-note" data-strong="">Add a first step, then test it here.</p> : (
          <>
            <p className="kcw-note">Try the draft on real data. Each step says what it would do.</p>
            {wantsRecord && (
              <div className="kcw-f">
                <span className="kcw-f-label">Try it on{type === "manual" && <em>Optional</em>}</span>
                {listId ? (
                  <PickField label="Try it on" shown={entry?.record.name} prompt={entries ? `Choose from ${crm.list(listId)?.name ?? "the list"}` : "Loading the list…"} disabled={!entries} placeholder="Search the list" empty="This list is empty. Add a record to it first."
                    options={(entries ?? []).map((e) => ({ id: e.record.id, label: e.record.name || "No name", on: e.record.id === recordId }))} onPick={(id) => { setRecordId(id); onResult(null); }} />
                ) : (
                  <>
                    <button ref={pickRef} type="button" className="kcw-pick" data-empty={!chosen || undefined} aria-haspopup="dialog" aria-expanded={picking} aria-label={`Try it on: ${chosen?.name ?? `Choose a ${what}`}`} onClick={() => setPicking(true)}><span className="kcw-pick-t">{chosen ? chosen.name || "No name" : `Choose a ${what}`}</span><Icon name="chevronDown" size={14} sw={1.75} /></button>
                    <RecordPicker objectIds={objectIds} value={chosen ? [chosen.id] : []} onChange={(ids) => { setRecordId(ids[0] ?? null); setPicking(false); onResult(null); }} anchorRef={pickRef as never} open={picking} onClose={() => setPicking(false)} />
                  </>
                )}
              </div>
            )}
            {type === "webhook" && (
              <label className="kcw-f"><span className="kcw-f-label">Data received</span><textarea className="kcw-in" data-mono="" rows={8} value={body} spellCheck={false} onChange={(e) => setBody(e.target.value)} /></label>
            )}
            {asks.length > 0 && <AnswerFields asks={asks} value={answers} onChange={setAnswers} />}
            {details.length > 0 && <AnswerFields asks={details} value={values} onChange={setValues} />}
            {Object.keys(TEXTS[type] ?? {}).map((k) => (
              <label key={k} className="kcw-f"><span className="kcw-f-label">{TRIGGERS[type].outputs.find((o) => o.key === k)?.label ?? k}</span>
                {k === "text" ? <textarea className="kcw-in" rows={3} value={texts[k] ?? ""} onChange={(e) => setTexts({ ...texts, [k]: e.target.value })} /> : <input className="kcw-in" value={texts[k] ?? ""} onChange={(e) => setTexts({ ...texts, [k]: e.target.value })} />}
              </label>
            ))}
            {approvals.map((b) => {
              const all = outcomesOf(b).filter((o) => o.id !== "error" && o.id !== "next"), on = all.find((o) => o.id === replies[b.id]) ?? all[0];
              return <div key={b.id} className="kcw-f"><span className="kcw-f-label">When it asks “{blockTitle(b)}”, answer</span><PickField label={`Answer to ${blockTitle(b)}`} shown={on.label} prompt="Choose an answer" options={all.map((o) => ({ id: o.id, label: o.label, on: o.id === on.id }))} onPick={(id) => { setReplies({ ...replies, [b.id]: id }); onResult(null); }} /></div>;
            })}
            {problemCount > 0 && <p className="kcw-bad">{problemCount === 1 ? "One thing still needs setting up" : `${problemCount} things still need setting up`}, so the test may stop early. <button type="button" className="kcw-link" onClick={onShowProblems}>Show me</button></p>}
            <Button variant="primary" icon="play" full loading={busy} disabled={!ready} onClick={() => void run()}>{r ? "Test again" : "Run the test"}</Button>
            {error && <p className="kcw-bad" data-tone="signal" role="alert">{error}</p>}
            {result && r && (
              <div className="kcw-sub" role="status">
                <h3>{r.status === "done" ? "It reached the end" : r.status === "stopped" ? "It stopped at a filter" : r.status === "failed" ? "It would fail" : "What happened"}</h3>
                {!result.starts && <p className="kcw-bad">This one doesn't match the trigger's conditions, so it wouldn't start the workflow. The test ran the steps anyway.</p>}
                {r.status === "failed" && r.error && !r.steps.some((s) => s.error === r.error) && <p className="kcw-bad" data-tone="signal">{r.error}</p>}
                <StepList graph={result.graph} run={r} at={at} onPick={onPick} notes={result.notes} read={result.reader.read} onSetUp={onSetUp} />
                {r.finishedAt && Date.parse(r.finishedAt) - Date.parse(r.startedAt) > 60_000 && <p className="kcw-note">For real, this would take about {took(r.startedAt, r.finishedAt)} with its waits.</p>}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
