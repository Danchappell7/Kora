/* ============================================================
   KANBO CRM — one workflow: its header (saved, test, on or off, publish)
   and its three pages, the editor, its runs and its settings. The draft
   lives here, so undo survives a look at the runs.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Workflow } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton, Pill, Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { CrmRoute, MenuItem } from "../../contracts";
import { useCrm } from "../../data/store";
import { CrmPage, Menu, useConfirm } from "../../kit";
import { crmPath, go } from "../../router";
import { levelOf, LOOK_ONLY, mayTurn, NOT_SEEN } from "./access";
import { asksOf, AskSheet } from "./Questions";
import { isFresh, seenFresh, useWorkflowActions } from "./actions";
import { hasUnseen, problemsOf, suggestName, UNNAMED } from "./catalog";
import { DraftNotes, takeNotes } from "./Describe";
import { Editor } from "./Editor";
import { countChanges } from "./graph";
import { useSlack } from "./hooks";
import { RunsView } from "./RunsView";
import { SettingsView } from "./SettingsView";
import { hasChanges, STATE_LABEL, stateOf } from "./stats";
import { Switch } from "./Switch";
import { byActivity, useKindNames, useProjectNames } from "./MoreFields";
import { useDraft } from "./useDraft";
import { SETUP_NOTE } from "./words";

type Tab = "editor" | "runs" | "settings";
const FINE: ReturnType<typeof problemsOf> = { list: [], byBlock: new Map() };
export function WorkflowView({ wf, route }: { wf: Workflow; route: Extract<CrmRoute, { page: "workflows" }> }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), act = useWorkflowActions();
  const level = levelOf(wf, crm), away = useMemo(() => hasUnseen(wf, crm), [wf, crm]), readOnly = level < 2 || away;
  const draft = useDraft(wf, readOnly);
  const tab: Tab = route.tab ?? "editor";
  const kinds = useKindNames(byActivity(draft.value) || byActivity(wf.published)), slack = useSlack(draft.value), projects = useProjectNames(draft.value, wf.published);
  const problems = useMemo(() => (away ? FINE : problemsOf(draft.value, crm, kinds, slack, projects)), [draft.value, crm, kinds, slack, projects, away]);
  const [testing, setTesting] = useState(false);
  const [testWith, setTestWith] = useState<Record<string, unknown> | null>(null);
  const [issues, setIssues] = useState(false);
  const [setUp, setSetUp] = useState<{ id: string | null } | null>(null);     // the step a run's error is about
  const [publishing, setPublishing] = useState(false);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const [start] = useState(() => isFresh(wf.id));
  useEffect(() => { if (start) seenFresh(wf.id); }, [start, wf.id]);
  /** a draft made from a description: what Kanbo says to check. Null: none, or put away */
  const [notes, setNotes] = useState<string[] | null>(null);
  useEffect(() => { const n = takeNotes(wf.id); if (n) setNotes(n); }, [wf.id]);

  const state = stateOf(wf), changed = hasChanges({ ...wf, draft: draft.value });
  const toTab = (id: string) => go({ page: "workflows", id: wf.id, ...(id === "editor" ? {} : { tab: id as Tab }) });
  const onTesting = useCallback((on: boolean) => { setTesting(on); if (!on) setTestWith(null); }, []);

  // the button that was pressed goes once it's on; carry on from the switch that takes its place
  const keepFocus = () => { window.setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>(".kck-page-actions .kcw-switch")?.focus(); }, 60); };
  const publish = async () => {
    const n = problems.list.length;
    if (n) {
      toast.error(n === 1 ? `Not published yet. ${problems.list[0].message}` : `Not published yet. ${n} things still need finishing.`);
      setTesting(false); if (tab !== "editor") toTab("editor");
      setIssues(true);
      return;
    }
    const wasOn = state === "on";
    setPublishing(true);
    try {
      if (!(await draft.flush(true))) return toast.error(draft.met() ? "Someone else just changed this workflow, so nothing was published. Look it over first." : "Your last changes didn't save, so nothing was published. Try again.");
      // never named: say what it does, so it can be found in the list
      const named = wf.name === UNNAMED && name.trim() === UNNAMED ? suggestName(draft.value, crm) : null;
      const p = await crm.act.model(async (b) => { const x = await b.publishWorkflow(wf.id); return x.enabled && !named ? x : b.saveWorkflow({ id: wf.id, enabled: true, ...(named ? { name: named } : {}) }); });
      toast.success(!crm.functions ? `Published. ${SETUP_NOTE}` : wasOn ? `Version ${p.version} is live.` : `“${p.name}” is live and on.${named ? " Change its name at the top." : ""}`);
    } catch { /* act.model said why */ } finally { setPublishing(false); }
  };
  const discard = async () => {
    if (!wf.published) return;
    if (!(await confirm({ title: "Go back to the live version?", body: `The draft becomes version ${wf.version} again. You can undo this while the page is open.`, action: "Discard the draft", danger: true }))) return;
    draft.set(structuredClone(wf.published), "discarding the draft");
    toast.toast(`Back to version ${wf.version}.`);
  };
  const remove = async () => { if (await act.remove(wf)) go({ page: "workflows" }, { replace: true }); };

  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(wf.name);
  useEffect(() => { setName(wf.name); }, [wf.name]);
  const saveName = () => { const t = name.trim(); if (!t) return setName(wf.name); if (t !== wf.name) crm.act.model((b) => b.saveWorkflow({ id: wf.id, name: t })).catch(() => { /* it said so */ }); };

  const byHand = !!wf.published && (wf.published.trigger.type === "manual" || wf.published.trigger.type === "schedule");
  const n = wf.published && changed ? countChanges(wf.published, draft.value) : 0;
  // pressing Run is the only thing that starts it, so it isn't left in the menu; with changes to publish, that button comes first
  const runs = byHand && wf.published!.trigger.type === "manual" && state === "on" && crm.functions && !(changed && !readOnly);
  const runIt = () => { if (asksOf(wf).length) setAsking(true); else void act.runNow(wf); };
  const items: MenuItem[] = [
    ...(byHand && !runs ? [{ id: "run", label: "Run now", icon: "play" as const, disabled: !wf.enabled || !crm.functions, hint: !crm.functions ? "After setup" : !wf.enabled ? "Turn it on first" : undefined, onSelect: runIt }] : []),
    { id: "star", label: act.starred(wf.id) ? "Remove from favourites" : "Add to favourites", icon: "star", onSelect: () => act.star(wf.id) },
    ...(away ? [] : [{ id: "copy", label: "Duplicate", icon: "copy" as const, onSelect: () => void act.duplicate(wf, draft.value) }]),
    ...(readOnly ? [] : [
      ...(changed ? [{ id: "discard", label: `Go back to version ${wf.version}`, icon: "undo" as const, onSelect: () => void discard() }] : []),
    ]),
    ...(level === 3 ? [
      { id: "d", label: "", divider: true },
      { id: "delete", label: "Delete", icon: "trash" as const, danger: true, onSelect: () => void remove() },
    ] : []),
  ];

  return (
    <CrmPage fill crumbs={[{ label: "Workflows", to: { page: "workflows" } }]}
      title={<input className="kcw-title-in" aria-label="Workflow name" value={name} size={Math.min(48, Math.max(12, name.length + 1))} maxLength={120} readOnly={readOnly} onChange={(e) => setName(e.target.value)} onBlur={saveName}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setName(wf.name); const el = e.currentTarget; window.setTimeout(() => el.blur(), 0); } }} />}
      actions={<>
        {!readOnly && <span className="kcw-saved" role="status" data-tone={draft.state === "failed" ? "bad" : "ok"}>{draft.state === "failed" ? <>Not saved. <button type="button" onClick={() => void draft.flush()}>Try again</button></> : draft.state === "saving" ? "Saving…" : "Saved"}</span>}
        {state === "draft" ? <Pill tone="neutral">Draft</Pill> : (
          <span className="kcw-status" title={`Version ${wf.version}`}><Switch on={state === "on"} label={`${wf.name} is ${STATE_LABEL[state].toLowerCase()}`} disabled={!mayTurn(level, away) || act.busy === wf.id} onChange={(on) => void act.setOn(wf, on)} /><span className="kcw-hide-sm">{STATE_LABEL[state]}</span></span>
        )}
        {!away && <Button size="sm" icon="play" aria-pressed={testing && tab === "editor"} onClick={() => { if (tab !== "editor") { toTab("editor"); setTesting(true); } else onTesting(!testing); }}>Test</Button>}
        {!readOnly && (state === "draft" || changed || state === "off") && (
          <Button size="sm" variant="primary" loading={publishing} title={n ? `${n} ${n === 1 ? "step differs" : "steps differ"} from version ${wf.version}` : undefined}
            onClick={() => void Promise.resolve(state === "off" && !changed ? act.setOn(wf, true) : publish()).then(keepFocus)}>{state === "on" ? "Publish changes" : state === "off" && !changed ? "Turn on" : "Publish and turn on"}</Button>
        )}
        {runs && <Button size="sm" variant="primary" loading={act.busy === wf.id} onClick={runIt}>Run now</Button>}
        <IconButton ref={more} icon="more" label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
        <Menu open={menu} anchorRef={more} onClose={() => setMenu(false)} items={items} align="end" label="Workflow" />
      </>}
      toolbar={<Tabs size="sm" mode="nav" label="Workflow" value={tab} onChange={toTab} items={[
        { id: "editor", label: "Editor", href: crmPath({ page: "workflows", id: wf.id }) },
        { id: "runs", label: "Runs", href: crmPath({ page: "workflows", id: wf.id, tab: "runs" }) },
        { id: "settings", label: "Settings", href: crmPath({ page: "workflows", id: wf.id, tab: "settings" }) },
      ]} />}>
      <div className="kcw-shell">
        {asking && <AskSheet wf={wf} onClose={() => setAsking(false)} onRun={(a) => act.runNow(wf, a)} />}
        {!crm.functions && tab === "editor" && <div className="kcw-banner"><Icon name="alert" size={14} sw={1.75} /><span>{SETUP_NOTE} You can build, test and publish now; it starts running then.</span></div>}
        {readOnly && tab !== "runs" && <div className="kcw-banner"><Icon name="eye" size={14} sw={1.75} /><span>{away ? NOT_SEEN : LOOK_ONLY}</span>{!away && <Button size="sm" icon="copy" loading={act.busy === wf.id} onClick={() => void act.duplicate(wf, draft.value)}>Make my own copy</Button>}</div>}
        {notes && tab === "editor" && <DraftNotes name={wf.name} notes={notes} onClose={() => setNotes(null)} />}
        {draft.state === "failed" && !draft.theirs && <div className="kcw-banner" data-tone="bad" role="alert"><Icon name="alert" size={14} sw={1.75} /><span>{draft.error} Your changes are safe on this page.</span><Button size="sm" onClick={() => void draft.flush()}>Try again</Button></div>}
        {draft.rescued && <div className="kcw-banner" role="alert"><span>Some changes from last time didn't save. Bring them back?</span><Button size="sm" variant="primary" onClick={() => draft.recover(true)}>Bring them back</Button><Button size="sm" variant="ghost" onClick={() => draft.recover(false)}>Leave them</Button></div>}
        {draft.theirs && <div className="kcw-banner" role="alert"><span>Someone else changed this workflow while you were editing.</span><Button size="sm" variant="primary" onClick={() => draft.choose("mine")}>Keep mine</Button><Button size="sm" onClick={() => draft.choose("theirs")}>Use theirs</Button></div>}
        {tab === "runs" ? <RunsView wf={wf} runId={route.runId} onSetUp={readOnly ? undefined : (id) => { setSetUp({ id }); onTesting(false); toTab("editor"); }} onTestWith={away ? undefined : (t) => { setTestWith(t); setTesting(true); toTab("editor"); }} />
          : tab === "settings" ? <SettingsView wf={wf} draft={draft} level={level} readOnly={readOnly} onDiscard={() => void discard()} onDelete={() => void remove()} />
            : <Editor wf={wf} draft={draft} readOnly={readOnly} problems={problems} testing={testing} onTesting={onTesting} testWith={testWith} issues={issues} onIssues={setIssues} onNotes={(d) => { setNotes(d.notes); if (wf.name === UNNAMED && d.name.trim()) crm.act.model((b) => b.saveWorkflow({ id: wf.id, name: d.name.trim().slice(0, 120) })).catch(() => { /* it said so */ }); }} startOpen={start} openAt={setUp} onOpened={() => setSetUp(null)} />}
      </div>
    </CrmPage>
  );
}
