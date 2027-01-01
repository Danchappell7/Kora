/* ============================================================
   KANBO CRM — a workflow's runs: the list, filtered; one run drawn on the
   canvas with the paths it took; and each step's input, output and error.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Id, Value, Workflow, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { isEntryRef, isRecordRef, outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, EmptyState, IconButton, Segmented } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { Skeleton, useConfirm } from "../../kit";
import { go } from "../../router";
import { levelOf } from "./access";
import { useWorkflowActions } from "./actions";
import { Ago } from "./Ago";
import { Answer } from "./Answer";
import { Canvas, type CanvasHandle } from "./Canvas";
import { cardFor, loopFoot } from "./catalog";
import { byActivity, useKindNames, useProjectNames } from "./MoreFields";
import { makeReader } from "./dryRun";
import { ONE_PANE } from "../../../lib/breakpoints";
import { useNarrow } from "./hooks";
import { StepList, runMarks, when } from "./RunSteps";
import { SidePanel } from "./SidePanel";
import { held, isLive, KEPT_HELP, KEPT_LABEL, onlyKept, RUN_HELP, RUN_LABEL, took, type RunStatus } from "./stats";
import { questionsOf } from "./questionsOf";
import { graphOfRun, useSeesRuns, useVersions } from "./useVersions";
import { SETUP_NOTE } from "./words";

type Show = "all" | "live" | "failed" | "done";
const SHOW: { value: Show; label: string }[] = [{ value: "all", label: "All" }, { value: "live", label: "Going" }, { value: "failed", label: "Failed" }, { value: "done", label: "Finished" }];
const fits = (s: RunStatus, f: Show) => f === "all" || (f === "live" ? isLive(s) : f === "failed" ? s === "failed" : s === "done" || s === "stopped" || s === "cancelled");
const PAGE = 50, RETRY_MS = 7 * 86_400_000;
/** What was answered last time, as the server takes it: an option and a teammate by id, though a run keeps their words. */
const answered = (r: WorkflowRun, g: WorkflowGraph): { answers?: Record<string, Value> } => {
  const said = r.trigger.answers as Record<string, unknown> | undefined;
  if (!said || typeof said !== "object") return {};
  return { answers: Object.fromEntries(questionsOf(g.trigger.config).flatMap((q) => { const v = said[q.id]; if (v === undefined) return []; return [[q.id, (q.type === "select" ? q.options?.find((o) => o.title === v)?.id ?? v : v && typeof v === "object" && "id" in v ? (v as { id: string }).id : v) as Value]]; })) };
};

export const runSubject = (r: WorkflowRun): string => {
  const x = r.trigger.entry ?? r.trigger.record;
  if (isRecordRef(x) || isEntryRef(x)) return x.name || "A record";
  if ("body" in r.trigger) { const b = r.trigger.body as Record<string, unknown> | null; const n = b && typeof b === "object" ? b.name ?? b.email ?? b.company ?? b.title : null; return typeof n === "string" && n ? n : "Data received"; }
  const who = r.trigger.actor as { name?: string } | undefined;
  return who?.name ? `Run by ${who.name}` : r.trigger.type === "schedule" ? "On its schedule" : "On its own";
};

export function RunsView({ wf, runId, onTestWith, onSetUp }: { /** from a step in a run to its settings in the editor */ onSetUp?(id: string | null): void; wf: Workflow; runId?: Id; onTestWith?(trigger: Record<string, unknown>): void }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), narrow = useNarrow(ONE_PANE), act = useWorkflowActions(), canEdit = levelOf(wf, crm) > 1;
  const [limit, setLimit] = useState(PAGE);
  const limitRef = useRef(limit); limitRef.current = limit;
  const side = useSide<WorkflowRun[]>(`workflow-runs:${wf.id}`, (b) => b.runs(wf.id, limitRef.current), { what: "automation" });
  const runs = side.data;
  const [show, setShow] = useState<Show>("all");
  const [at, setAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<CanvasHandle>(null);
  useEffect(() => { if (limit > PAGE) side.reload(); }, [limit]); // eslint-disable-line react-hooks/exhaustive-deps

  // nothing tells the page about a run: look again, often while one's going, now and then for new ones and for a colleague's answer
  const going = !!runs?.some((r) => r.status === "queued" || r.status === "running"), asking = !!runs?.some((r) => r.status === "waiting" && r.waitingFor);
  const reload = side.reload, every = going ? 4000 : asking ? 8000 : wf.enabled || runs?.some((r) => isLive(r.status)) ? 20_000 : 0;
  useEffect(() => {
    if (!every) return;
    const look = () => { if (document.visibilityState !== "hidden") reload(); };
    const t = window.setInterval(look, every);
    document.addEventListener("visibilitychange", look);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [every, reload]);

  const list = useMemo(() => (runs ?? []).filter((r) => fits(r.status, show)), [runs, show]);
  const run = runs?.find((r) => r.id === runId) ?? (narrow || runId ? undefined : list[0]);
  const open = useCallback((id?: Id) => go({ page: "workflows", id: wf.id, tab: "runs", ...(id ? { runId: id } : {}) }, { replace: !narrow || !id }), [wf.id, narrow]);
  // a failed run opens on the step that failed: that's what they came to see
  useEffect(() => { setAt(run?.status === "failed" ? (() => { let i = run.steps.length - 1; while (i >= 0 && run.steps[i].ok) i--; return i < 0 ? null : i; })() : null); }, [run?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // a run is drawn on the version it ran; one that isn't kept any more on what's live now, and it says so
  const versions = useVersions(wf), seesRuns = useSeesRuns();
  const { graph, exact } = useMemo(() => graphOfRun(wf, run?.version ?? wf.version, versions.data), [wf, run?.version, versions.data]);
  const older = !!run && !exact && versions.state !== "loading";
  const drawn = useMemo(() => (run ? runMarks(graph, run) : null), [graph, run]);
  const reader = useMemo(() => makeReader(crm), [run?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const kinds = useKindNames(byActivity(graph)), projects = useProjectNames(graph);
  const card = useCallback((id: string | null) => cardFor(id, graph, crm), [graph, crm, kinds, projects]);  // eslint-disable-line react-hooks/exhaustive-deps -- a kind's name, or a project's, once it's read
  const foot = useCallback((id: string) => loopFoot(id, graph, crm), [graph, crm]);
  const pickNode = useCallback((id: string | null | undefined) => {
    if (!run || id === undefined) return setAt(null);
    if (id === null) return setAt(-1);
    let i = -1;
    run.steps.forEach((s, n) => { if (s.blockId === id && (i < 0 || !s.ok)) i = n; });   // its first time, or the one that failed
    setAt(i < 0 ? null : i);
  }, [run]);
  const pickStep = (i: number | null) => { setAt(i); if (i !== null && run) canvas.current?.reveal(i < 0 ? null : run.steps[i].blockId); };

  const cancel = async (r: WorkflowRun) => {
    if (!(await confirm({ title: "Cancel this run?", body: "It stops where it is. What it has already done stays done.", action: "Cancel the run", cancel: "Keep it going", danger: true }))) return;
    side.set((d) => d?.map((x) => (x.id === r.id ? { ...x, status: "cancelled", resumeAt: null } : x)));
    try { await crm.backend.cancelRun(r.id); toast.success("Run cancelled."); } catch (e) { toast.error((e as Error).message); }
    reload();
  };
  const cancelAll = async () => {
    if (await act.cancelAll(wf)) side.set((d) => d?.map((x) => (isLive(x.status) ? { ...x, status: "cancelled", resumeAt: null, waitingFor: null } : x)));
    reload();
  };
  /** the same run, from the step that failed, with what the earlier steps gave */
  const carryOn = async (r: WorkflowRun) => {
    setBusy(true);
    try { const next = await crm.backend.retryRun(r.id); toast.success("Trying again from the step that failed."); setShow("all"); side.set((d) => (d && !d.some((x) => x.id === next.id) ? [next, ...d] : d)); open(next.id); }
    catch (e) { toast.error(e instanceof Error && e.message ? e.message : "It didn't start. Try again."); } finally { setBusy(false); reload(); }
  };
  const again = async (r: WorkflowRun) => {
    const entry = r.trigger.entry, record = r.trigger.record;
    setBusy(true);
    try {
      const { started } = await crm.backend.runWorkflow(wf.id, { ...(isEntryRef(entry) ? { entryIds: [entry.$entry] } : isRecordRef(record) ? { recordIds: [record.$record] } : {}), ...answered(r, wf.published ?? wf.draft) });
      if (started) { toast.success("Running it again now."); setShow("all"); open(); } else toast.error("It didn't start. The record may be gone, or the workflow is off.");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); reload(); }
  };

  if (side.state === "error" && !runs) return <div className="kcw-page"><EmptyState title="The runs didn't load" body={side.error} action={<Button onClick={reload}>Try again</Button>} /></div>;
  if (!runs) return <div className="kcw-page"><Skeleton rows={8} label="Loading the runs" /></div>;
  if (!runs.length) {
    // theirs may be somebody else's to see: "no runs yet" would make a workflow that works look like one that doesn't
    const hidden = !!wf.published && seesRuns === false && versions.data?.find((v) => v.version === wf.version)?.publishedBy !== crm.me.id;
    return (
      <div className="kcw-page">
        <EmptyState title={hidden ? "No runs you can see" : "No runs yet"} body={hidden ? "A run keeps what it read, which can come from an object or list you can't see. Admins can open them, and so can whoever published this workflow." : !crm.functions ? SETUP_NOTE : !wf.published ? "Publish the workflow and turn it on. Each time it runs, you'll see every step here." : !wf.enabled ? "The workflow is off. Turn it on, and each run shows here step by step." : "It's on and waiting. The next time its trigger happens, the run shows here."}
          action={<Button onClick={() => go({ page: "workflows", id: wf.id })}>Back to the editor</Button>} />
      </div>
    );
  }
  const webhook = "body" in (run?.trigger ?? {});
  const retried = run && runs.find((r) => r.retryOf === run.id);
  const canCarryOn = !!run && run.status === "failed" && canEdit && !retried && run.steps.some((s) => !s.ok) && Date.now() - Date.parse(run.finishedAt ?? run.startedAt) < RETRY_MS;
  const cant = !crm.functions ? SETUP_NOTE : !wf.enabled || !wf.published ? "Turn the workflow on first" : undefined;
  const selected = at === null ? undefined : at < 0 ? null : run?.steps[at]?.blockId;
  return (
    <div className="kcw-work" data-detail={run && narrow ? "" : undefined}>
      <section className="kcw-runs" aria-label="Runs">
        <div className="kcw-runs-bar">
          <Segmented options={SHOW} value={show} onChange={setShow} ariaLabel="Show runs" />
          <span style={{ flex: 1 }} />
          <IconButton icon="refresh" size="sm" label="Check for new runs" onClick={reload} />
        </div>
        {show === "live" && list.length > 0 && (canEdit || !wf.enabled) && (
          <div className="kcw-runs-bar">
            <p className="kcw-note">{wf.enabled ? "" : "The workflow is off. These started before that, and finish unless they're cancelled."}</p>
            {canEdit && <Button size="sm" icon="x" loading={act.busy === wf.id} onClick={() => void cancelAll()}>Cancel all</Button>}
          </div>
        )}
        <ul className="kcw-runs-list">
          {list.map((r) => {
            const bad = r.steps.find((s) => !s.ok);
            return (
              <li key={r.id}>
                <button type="button" className="kcw-run" aria-current={r.id === run?.id || undefined} onClick={() => open(r.id)}>
                  <span className="kcw-run-name"><span className="kcw-dot" data-status={r.status} /><span>{runSubject(r)}</span></span>
                  <span className="kcw-run-when"><Ago iso={r.startedAt} /></span>
                  <span className="kcw-run-sub" data-bad={r.status === "failed" || undefined}>{onlyKept(r) ? `${KEPT_LABEL}, nothing ran` : RUN_LABEL[r.status]}{onlyKept(r) ? "" : r.status === "failed" ? `: ${r.error ?? bad?.error ?? "a step went wrong"}` : r.status === "waiting" && r.waitingFor ? <>: {r.waitingFor.askedIds.includes(crm.me.id) ? "for your answer" : "for an answer"}</> : r.status === "waiting" && r.resumeAt ? <>{held(r) ? ": next try " : " until "}{when(r.resumeAt)}</> : r.note ? ", with a note" : r.finishedAt ? `, took ${took(r.startedAt, r.finishedAt)}` : ""}</span>
                </button>
              </li>
            );
          })}
          {!list.length && <li className="kcw-none">{show === "failed" ? "Nothing has failed." : show === "live" ? "Nothing is going right now." : "No runs like this."}</li>}
          {runs.length >= limit && <li style={{ padding: 8 }}><Button size="sm" full variant="ghost" onClick={() => setLimit((n) => n + PAGE)}>Show older runs</Button></li>}
          {runs.length < limit && list.length > 0 && <li className="kcw-runs-end">Finished runs are kept for 30 days.</li>}
        </ul>
      </section>
      {run && drawn ? (
        <>
          <Canvas key={run.id} ref={canvas} graph={graph} outcomes={outcomesOf} readOnly card={card} loopFoot={foot} marks={drawn.marks} taken={drawn.taken} selected={selected} onSelect={pickNode} label={`Run for ${runSubject(run)}`} />
          <SidePanel label="This run" sheet={false} onClose={() => open()}>
            <div className="kcw-panel-head">
              <IconButton icon="arrowLeft" className="kcw-back" label="All runs" onClick={() => open()} />
              <div><b className="kcw-step-h">{runSubject(run)}</b><span className="kcw-panel-kind"><span className="kcw-dot" data-status={run.status} style={{ display: "inline-block", marginRight: 6 }} />{onlyKept(run) ? KEPT_LABEL : RUN_LABEL[run.status]}, <Ago iso={run.startedAt} /></span></div>
            </div>
            <div className="kcw-panel-body">
              <p className="kcw-note">{onlyKept(run) ? KEPT_HELP : run.status === "waiting" && run.waitingFor ? "It's waiting for someone to choose. The first answer decides." : held(run) ? "A step couldn't finish yet, so Kanbo tries it again by itself. The steps before it aren't done twice." : RUN_HELP[run.status]}{run.status === "waiting" && !run.waitingFor && run.resumeAt ? <> Next {held(run) ? "try" : "step"}: {when(run.resumeAt)}.</> : null}</p>
              {run.status === "failed" && run.error && !run.steps.some((s) => s.error === run.error) && <p className="kcw-bad" data-tone="signal" role="alert">{run.error}</p>}
              {run.note && <p className="kcw-bad">{run.note}</p>}
              <Answer run={run} onAnswered={reload} />
              {run.retryOf && <p className="kcw-note">This carries on from <button type="button" className="kcw-link" onClick={() => open(run.retryOf!)}>a run that failed</button>. The steps before that point weren't done again.</p>}
              {retried && <p className="kcw-note">It was tried again: <button type="button" className="kcw-link" onClick={() => open(retried.id)}>see that run</button>.</p>}
              {onlyKept(run) ? null : older ? <p className="kcw-bad">This run used version {run.version}, which isn't kept any more. The canvas shows version {wf.version}, so some steps may differ.</p> : run.version !== wf.version && <p className="kcw-note">This ran on version {run.version}, shown here. Version {wf.version} is the latest.</p>}
              <div className="kcw-act">
                {canEdit && isLive(run.status) && <Button size="sm" icon="x" onClick={() => void cancel(run)}>Cancel the run</Button>}
                {canCarryOn && <Button size="sm" variant="primary" icon="play" loading={busy} disabled={!!cant} title={cant} onClick={() => void carryOn(run)}>Try again from the failed step</Button>}
                {!isLive(run.status) && !webhook && <Button size="sm" icon="refresh" loading={busy && !canCarryOn} disabled={!!cant || busy} title={cant} onClick={() => void again(run)}>{canCarryOn ? "Run it all again" : "Run again"}</Button>}
                {onTestWith && <Button size="sm" variant="ghost" icon="pulse" onClick={() => onTestWith(run.trigger)}>Test the draft with this</Button>}
              </div>
              {canCarryOn && !!cant && <p className="kcw-note">{cant}, then you can try again from here.</p>}
              <div className="kcw-sub"><h3>Steps</h3><StepList graph={graph} run={run} at={at} onPick={pickStep} read={reader.read} onSetUp={onSetUp} onRetry={canCarryOn && !cant && !busy ? () => void carryOn(run) : undefined} /></div>
            </div>
          </SidePanel>
        </>
      ) : !narrow && <div className="kcw-canvas" data-readonly=""><p className="kcw-none">{runId ? "That run isn't here any more. Choose another." : "Choose a run to see what each step did."}</p></div>}
    </div>
  );
}
