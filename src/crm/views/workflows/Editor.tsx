/* ============================================================
   KANBO CRM — the workflow editor: the canvas, the block picker, the
   menu and keys for a step, the list of what still needs doing, the
   panel for whatever is selected, and the test beside it.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { BlockType, Workflow, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, blockTitle, newBlock, outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import { Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import { useToast } from "../../../components/Toast";
import type { MenuItem } from "../../contracts";
import { aiShown } from "../../data/backend";
import { useCrm } from "../../data/store";
import { Menu } from "../../kit";
import { Canvas, type CanvasHandle, type Selection } from "./Canvas";
import { byAi, cardFor, firstToFill, iconOf, loopFoot, PICK_BLOCKS, settle, toneOf, wantsFirstStep, type problemsOf } from "./catalog";
import { byActivity, useKindNames, useProjectNames } from "./MoreFields";
import { clipWords, heldClip, holdClip } from "./clipboard";
import { EditorContext } from "./context";
import { DescribeChange, type Drafted } from "./Describe";
import { allSlots, copyBlock, endOfPath, FIRST, insertBlock, moveBlock, moveSubtree, newBlockId, pasteClip, removeBlock, removeSubtree, sameExactly, sameSlot, slotAfter, slotOf, subtree, targetOf, type Slot } from "./graph";
import { ONE_PANE } from "../../../lib/breakpoints";
import { useNarrow } from "./hooks";
import { Inspector } from "./Inspector";
import { byTouch, Picker, type PickOption } from "./Picker";
import { runMarks } from "./RunSteps";
import { SidePanel } from "./SidePanel";
import { TestPanel, type TestResult } from "./TestPanel";
import type { Draft } from "./useDraft";

const MAC = typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform || navigator.userAgent);
const keyed = (k: string) => (MAC ? `⌘${k}` : `Ctrl+${k}`);
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export interface EditorProps {
  wf: Workflow; draft: Draft; readOnly: boolean; problems: ReturnType<typeof problemsOf>;
  testing: boolean; onTesting(on: boolean): void; testWith: Record<string, unknown> | null;
  issues: boolean; onIssues(open: boolean): void;
  /** just made: start on the trigger */ startOpen?: boolean;
  /** the draft was changed by describing it: what to check */ onNotes?(d: Drafted): void;
  /** come from a run: open this step */ openAt?: { id: string | null } | null; onOpened?(): void;
}
export function Editor({ wf, draft, readOnly, problems, testing, onTesting, testWith, issues, onIssues, onNotes, startOpen, openAt, onOpened }: EditorProps) {
  const crm = useCrm(), toast = useToast(), narrow = useNarrow(ONE_PANE);
  const graph = draft.value, { set, undo, redo } = draft, me = crm.me.id;
  const [selected, setSelected] = useState<Selection>(startOpen ? null : undefined);
  const [panel, setPanel] = useState(!!startOpen);
  // made just now with nothing chosen: the panel asks what starts it, rather than guessing
  const [choosing, setChoosing] = useState(!!startOpen && !graph.first && graph.trigger.type === "record_created" && !graph.trigger.config.objectId);
  const [adding, setAdding] = useState<{ slot: Slot } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const canvas = useRef<CanvasHandle>(null), stage = useRef<HTMLDivElement>(null), panelRef = useRef<HTMLElement>(null);
  const addAnchor = useRef<HTMLElement | null>(null), menuAnchor = useRef<HTMLElement | null>(null), issuesRef = useRef<HTMLButtonElement>(null);
  const graphRef = useRef(graph); graphRef.current = graph;

  const drawn = testing && result && result.graph === graph ? result : null;
  const marks = useMemo(() => (drawn ? runMarks(graph, drawn.run) : null), [drawn, graph]);
  useEffect(() => { if (result && result.graph !== graph) { setResult(null); setStep(null); } }, [graph, result]);
  useEffect(() => { if (!testing) { setResult(null); setStep(null); } }, [testing]);
  // an undo can take away what was selected
  useEffect(() => { if (selected && !graph.blocks[selected]) { setSelected(undefined); setPanel(false); } }, [graph, selected]);

  const kinds = useKindNames(byActivity(graph)), projects = useProjectNames(graph);
  const card = useCallback((id: string | null) => (id === null && choosing ? { ...cardFor(null, graph, crm), title: "Choose a trigger", summary: "What should start it?", icon: "zap" as const, empty: true } : cardFor(id, graph, crm)), [graph, crm, choosing, kinds, projects]);  // eslint-disable-line react-hooks/exhaustive-deps -- a kind's name, or a project's, once it's read
  const foot = useCallback((id: string) => loopFoot(id, graph, crm), [graph, crm]);
  const drawnRef = useRef(drawn); drawnRef.current = drawn;
  const select = useCallback((id: Selection) => {
    setSelected(id);
    const run = drawnRef.current?.run;
    if (run && id !== undefined && !(id !== null && !run.steps.some((s) => s.blockId === id))) { let i = -1; run.steps.forEach((s, n) => { if (s.blockId === id && (i < 0 || !s.ok)) i = n; }); setStep(id === null ? -1 : i < 0 ? null : i); return; }
    if (run && id !== undefined) onTesting(false);   // the test never got here, so there's only its settings to show
    setPanel(id !== undefined);
  }, [onTesting]);
  const focusSoon = (id: string | null) => window.setTimeout(() => { canvas.current?.reveal(id); canvas.current?.focus(id); }, 0);
  /** into the panel: the first setting, or the one a problem is about */
  const openPanel = useCallback((id: string | null, field?: string | null) => {
    onTesting(false); setSelected(id); setPanel(true);
    window.setTimeout(() => {
      const box = document.querySelector<HTMLElement>("[data-wf-panel]");
      const at = field ? box?.querySelector<HTMLElement>(`[data-field="${field}"]`) : null;
      const el = (at ?? box)?.querySelector<HTMLElement>("input:not([disabled]):not([type=hidden]), button:not([disabled]), textarea, [tabindex='0']");
      at?.scrollIntoView?.({ block: "center" }); el?.focus({ preventScroll: !!at }); if (field && el instanceof HTMLInputElement) el.select();
    }, 60);
  }, [onTesting]);

  useEffect(() => { if (openAt) { if (openAt.id === null || graphRef.current.blocks[openAt.id]) { openPanel(openAt.id); window.setTimeout(() => canvas.current?.reveal(openAt.id), 80); } onOpened?.(); } }, [openAt]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- edits ---- */
  const openAdd = useCallback((slot: Slot, anchor: HTMLElement) => { addAnchor.current = anchor; setAdding({ slot }); }, []);
  const addAt = useCallback((slot: Slot) => {
    const all = allSlots(graphRef.current, outcomesOf), i = all.findIndex((s) => sameSlot(s, slot));
    const el = stage.current?.querySelectorAll<HTMLElement>("[data-wf-slot]");
    const btn = el && [...el].find((b) => b.dataset.slot === `${all[i]?.parent ?? ""}|${all[i]?.outcome}`);
    openAdd(slot, btn ?? stage.current!);
  }, [openAdd]);
  const paste = useCallback((slot: Slot) => {
    const clip = heldClip(me);
    if (!clip) return;
    const { graph: g, id } = pasteClip(graphRef.current, slot, clip, outcomesOf);
    set(g, `pasting ${clipWords(clip)}`); setSelected(id); setPanel(!narrow); focusSoon(id);
  }, [set, narrow, me]);
  const add = (type: string) => {
    if (!adding) return;
    if (type === "paste") return paste(adding.slot);
    const b = newBlock(type as BlockType, newBlockId(graph.blocks));
    onTesting(false);
    // straight to the first thing it needs; Escape goes back to the canvas
    const next = settle(insertBlock(graph, adding.slot, b, outcomesOf), b.id, crm), fill = byTouch() ? null : firstToFill(next, b.id, crm) ?? (b.type === "delay" ? "amount" : null);
    set(next, `adding ${BLOCKS[b.type].title.toLowerCase()}`);
    if (fill) { openPanel(b.id, fill); window.setTimeout(() => canvas.current?.reveal(b.id), 0); } else { setSelected(b.id); setPanel(true); focusSoon(b.id); }
  };
  const copy = useCallback((id: string, whole: boolean) => {
    const clip = copyBlock(graphRef.current, id, whole);
    if (clip) { holdClip(clip, me); toast.toast(`Copied ${clipWords(clip)}. Paste it here or in another workflow.`); }
    return !!clip;
  }, [toast, me]);
  const remove = useCallback((id: string, whole: boolean, said = "Deleted") => {
    const g = graphRef.current, b = g.blocks[id], at = slotOf(g, id);
    if (!b || !at) return;
    const { graph: next, removed } = whole ? removeSubtree(g, id) : removeBlock(g, id, outcomesOf);
    const name = blockTitle(b), here = at.parent;
    set(next, `deleting ${name}`); setSelected(here); setPanel((p) => p && !narrow); focusSoon(here);
    if (removed > 1) toast.toast(`${said} “${name}” and the ${removed - 1} ${removed === 2 ? "step" : "steps"} inside it. ${keyed("Z")} brings them back.`);
  }, [set, toast, narrow]);
  const duplicate = useCallback((id: string) => {
    const g = graphRef.current, clip = copyBlock(g, id, false);
    if (!clip) return;
    const out = pasteClip(g, slotAfter(g, id, outcomesOf), clip, outcomesOf);
    set(out.graph, `duplicating ${blockTitle(g.blocks[id])}`); setSelected(out.id); focusSoon(out.id);
  }, [set]);
  const move = useCallback((id: string, to: Slot, alone: boolean) => {
    const g = graphRef.current, next = (alone ? moveBlock : moveSubtree)(g, id, to, outcomesOf);
    if (next !== g) { set(next, `moving ${blockTitle(g.blocks[id])}`); setSelected(id); focusSoon(id); }
  }, [set]);
  /** one place up or down the path, alone */
  const nudge = useCallback((g: WorkflowGraph, id: string, dir: -1 | 1): Slot | null => {
    if (dir < 0) { const at = slotOf(g, id); return at?.parent ? slotOf(g, at.parent) : null; }
    const next = targetOf(g, slotAfter(g, id, outcomesOf));
    return next ? slotAfter(g, next, outcomesOf) : null;
  }, []);
  /** said in words, and drawn: one step to undo */
  const redrawn = useCallback((d: Drafted) => {
    if (sameExactly(d.graph, graphRef.current)) { toast.toast(d.notes[0] ?? "That didn't change anything. Say which step you mean, and what it should do."); return; }
    onTesting(false); setPanel(false); setSelected(undefined); setChoosing(false);
    set(d.graph, "what you described"); onNotes?.(d);
    window.setTimeout(() => { canvas.current?.reveal(null); canvas.current?.focus(null); }, 60);
  }, [set, toast, onTesting, onNotes]);
  const step1 = (id: string, dir: -1 | 1) => { const to = nudge(graphRef.current, id, dir); if (to) move(id, to, true); return !!to; };

  const onKey = useCallback((e: ReactKeyboardEvent<HTMLElement>): boolean => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (readOnly) return false;
    if (mod && k === "z") { if (e.shiftKey) redo(); else undo(); return true; }
    if (mod && k === "y") { redo(); return true; }
    if (mod && k === "v") { if (!heldClip(me)) return false; paste(selected === undefined ? endOfPath(graphRef.current, outcomesOf) : slotAfter(graphRef.current, selected, outcomesOf)); return true; }
    if (!mod && !e.altKey && k === "a") { addAt(selected === undefined ? endOfPath(graphRef.current, outcomesOf) : slotAfter(graphRef.current, selected, outcomesOf)); return true; }
    if (!selected) return false;
    if (mod && k === "c") return copy(selected, e.shiftKey);
    if (mod && k === "x") { if (copy(selected, e.shiftKey)) remove(selected, e.shiftKey, "Cut"); return true; }
    if (mod && k === "d") { duplicate(selected); return true; }
    if (!mod && (k === "delete" || k === "backspace")) { remove(selected, e.shiftKey); return true; }
    if (e.altKey && (k === "arrowup" || k === "arrowdown")) { step1(selected, k === "arrowup" ? -1 : 1); return true; }
    return false;
  }, [readOnly, redo, undo, paste, selected, addAt, copy, remove, duplicate, me]); // eslint-disable-line react-hooks/exhaustive-deps

  // undo works with nothing focused too, just not while typing in a field
  useEffect(() => {
    if (readOnly) return;
    const onDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || typing(e.target) || document.querySelector("[aria-modal='true'], [data-kpop-panel]")) return;
      const k = e.key.toLowerCase();
      if (k === "z") { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) redo(); else undo(); } else if (k === "y") { e.preventDefault(); redo(); }
    };
    document.addEventListener("keydown", onDown, true);
    return () => document.removeEventListener("keydown", onDown, true);
  }, [undo, redo, readOnly]);

  /* ---- the menus ---- */
  const clip = adding ? heldClip(me) : null, withAi = aiShown(crm);
  const options = useMemo<PickOption[]>(() => [
    ...(clip ? [{ id: "paste", label: `Paste ${clipWords(clip)}`, group: "Copied", icon: "copy" as const, tone: "data" as const }] : []),
    ...PICK_BLOCKS.filter((b) => withAi || !byAi(b.type)).map((b) => ({ id: b.type, label: b.title, hint: b.description, group: b.group, keywords: b.keywords, icon: iconOf(b.type), tone: toneOf(b.type) })),
  ], [clip, withAi]);
  const items = useMemo<MenuItem[]>(() => {
    if (!menu || !graph.blocks[menu]) return [];
    const id = menu, under = subtree(graph, id).length - 1, held = heldClip(me);
    const run = (label: string, icon: MenuItem["icon"], onSelect: () => void, hint?: string, more?: Partial<MenuItem>): MenuItem => ({ id: label, label, icon, hint, onSelect, ...more });
    return [
      run("Set up", "settings", () => openPanel(id), "Enter"),
      run("Add a step after", "plus", () => addAt(slotAfter(graph, id, outcomesOf)), "A"),
      { id: "d1", label: "", divider: true },
      run("Duplicate", "copy", () => duplicate(id), keyed("D")),
      run("Copy", "copy", () => { copy(id, false); }, keyed("C")),
      ...(under ? [run("Copy with what follows", "copy", () => { copy(id, true); }, MAC ? "⇧⌘C" : "Ctrl+Shift+C")] : []),
      run("Cut", "copy", () => { if (copy(id, false)) remove(id, false, "Cut"); }, keyed("X")),
      ...(held ? [run(`Paste ${clipWords(held)} after`, "plus", () => paste(slotAfter(graph, id, outcomesOf)), keyed("V"))] : []),
      { id: "d2", label: "", divider: true },
      run("Move up", undefined, () => step1(id, -1), MAC ? "⌥↑" : "Alt+Up", { disabled: !nudge(graph, id, -1) }),
      run("Move down", undefined, () => step1(id, 1), MAC ? "⌥↓" : "Alt+Down", { disabled: !nudge(graph, id, 1) }),
      { id: "d3", label: "", divider: true },
      run("Delete", "trash", () => remove(id, false), "Delete", { danger: true }),
      ...(under ? [run(under === 1 ? "Delete with the step after it" : `Delete with the ${under} steps after it`, "trash", () => remove(id, true), undefined, { danger: true })] : []),
    ];
  }, [menu, graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const onMenu = useCallback((id: string, el: HTMLElement) => { menuAnchor.current = el; setMenu(id); setPanel((p) => p && !narrow); }, [narrow]);
  const setSample = useCallback((s: unknown) => { const g = graphRef.current; set({ ...g, trigger: { ...g.trigger, config: { ...g.trigger.config, sample: s } } }, "keeping the test", "sample"); }, [set]);
  const ctx = useMemo(() => ({ readOnly, live: !!wf.published && wf.enabled && wf.published.trigger.type === "webhook", setSample }), [readOnly, wf.published, wf.enabled, setSample]);
  const n = problems.list.length;
  const pickStep = (i: number | null) => { setStep(i); if (i !== null && drawn) { const id = i < 0 ? null : drawn.run.steps[i].blockId; setSelected(id); if (!narrow) canvas.current?.reveal(id); } };

  return (
    <EditorContext.Provider value={ctx}>
      <div className="kcw-work">
        <div className="kcw-stage" ref={stage}>
          <Canvas ref={canvas} graph={graph} outcomes={outcomesOf} card={card} loopFoot={foot} label={`Steps of ${wf.name}. Arrow keys move between them${readOnly ? "" : ", A adds one after"}.`} readOnly={readOnly}
            selected={selected} onSelect={select} problems={problems.byBlock} marks={marks?.marks} taken={marks?.taken} addingAt={adding?.slot ?? null}
            onAdd={openAdd} onMove={move} onMenu={onMenu} onOpen={openPanel} onKey={onKey}
            tools={!readOnly && (
              <div className="kcw-undo" role="group" aria-label="Undo and redo">
                <IconButton icon="undo" size="sm" disabled={!draft.undoLabel} label={draft.undoLabel ? `Undo ${draft.undoLabel}` : "Nothing to undo"} onClick={undo} />
                <IconButton icon="undo" size="sm" className="kcw-redo" disabled={!draft.redoLabel} label={draft.redoLabel ? `Redo ${draft.redoLabel}` : "Nothing to redo"} onClick={redo} />
              </div>
            )} />
          {!readOnly && !testing && withAi && <DescribeChange graph={graph} onDraft={redrawn} />}
          {n > 0 && !readOnly && !testing && (
            <div className="kcw-issues">
              <button ref={issuesRef} type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-haspopup="dialog" aria-expanded={issues} onClick={() => onIssues(!issues)}><Icon name="alert" size={14} sw={1.75} /><span className="kbtn-label">{n === 1 ? "1 thing to finish" : `${n} things to finish`}</span></button>
              <Popover open={issues} anchorRef={issuesRef} onClose={() => onIssues(false)} role="dialog" label="Before you can publish" align="end">
                <div className="kcw-issues-list">
                  <p className="kcw-picker-group">Before you can publish</p>
                  {problems.list.map((p, i) => {
                    const id = p.blockId === "trigger" ? null : p.blockId, c = card(id);
                    return (
                      <button key={i} type="button" className="kcw-issue" onClick={() => { onIssues(false); canvas.current?.reveal(id); if (wantsFirstStep(p)) window.setTimeout(() => addAt(FIRST), 0); else openPanel(id, p.field); }}>
                        <span className="kcw-ico" data-size="sm" data-tone={c.tone}><Icon name={c.icon} size={14} sw={1.75} /></span>
                        <span><b>{c.title}</b><span>{p.message}</span></span>
                      </button>
                    );
                  })}
                </div>
              </Popover>
            </div>
          )}
        </div>
        {testing ? (
          <SidePanel label="Test" onClose={() => onTesting(false)} innerRef={panelRef}>
            <TestPanel graph={graph} workflowId={wf.id} problemCount={n} result={drawn} onResult={setResult} at={step} onPick={pickStep} onClose={() => onTesting(false)} startWith={testWith}
              onShowProblems={() => { onTesting(false); onIssues(true); }} onSetUp={(id) => openPanel(id)} />
          </SidePanel>
        ) : panel && selected !== undefined ? (
          <SidePanel label={selected === null ? "Trigger" : "Step"} onClose={() => setPanel(false)} innerRef={panelRef} onEscape={() => canvas.current?.focus(selected)}>
            <Inspector choosing={choosing} onChosen={() => { setChoosing(false); if (!byTouch()) window.setTimeout(() => openPanel(null, firstToFill(graphRef.current, null, crm)), 0); }} onAddFirst={(el) => openAdd(FIRST, el)} graph={graph} id={selected} workflowId={wf.id} problems={problems.list} readOnly={readOnly} onChange={set} onMenu={onMenu} onDelete={(id) => remove(id, false)} onClose={() => { setPanel(false); setChoosing(false); canvas.current?.focus(selected); }} />
          </SidePanel>
        ) : null}
        <Picker open={!!adding} anchorRef={addAnchor} onClose={() => setAdding(null)} label="Add a step" placeholder="Search steps" options={options} onPick={add} align="start" />
        <Menu open={!!menu} anchorRef={menuAnchor as never} onClose={() => setMenu(null)} items={items} align="end" label="Step" search={false} />
      </div>
    </EditorContext.Provider>
  );
}
