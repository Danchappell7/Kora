/* ============================================================
   KANBO CRM — the panel beside the canvas: what starts the workflow, or
   one step's name, settings, what happens if it fails, and what later
   steps can use from it.
   ============================================================ */
import { useMemo, useRef, type KeyboardEvent } from "react";
import type { Id, TriggerType, WorkflowBlock, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, TRIGGERS, defaultConfig, goesRound, outcomesOf, type Schedule, type WorkflowProblem } from "../../../../supabase/functions/_shared/crm/workflow";
import { Button, Icon, IconButton, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { go } from "../../router";
import { openKanboSettings } from "../../shell/leave";
import { iconOf, isBlank, PICK_TRIGGERS, shown, SLACK_OFF, toneOf, unseen, wantsFirstStep, WEB_OFF } from "./catalog";
import { Fields, nextTime } from "./Fields";
import { dropPaths, patchBlock } from "./graph";
import { useKindTokens } from "./MoreFields";
import { byTouch, PickerBody, PickField } from "./Picker";
import { valuesAt } from "./values";
import { sampleOf, sampleTokens } from "./Webhook";
import { GOES_ROUND } from "./words";

export interface InspectorProps {
  graph: WorkflowGraph; id: string | null; workflowId: Id; problems: WorkflowProblem[]; readOnly: boolean;
  onChange(g: WorkflowGraph, label: string, tag: string): void;
  onMenu(id: string, anchor: HTMLElement): void; onClose(): void; onDelete(id: string): void;
  /** the picker, for the first step */ onAddFirst?(anchor: HTMLElement): void;
  /** nothing has been chosen to start it yet: the triggers are laid out here */ choosing?: boolean; onChosen?(): void;
}
/** where an admin puts right what a step can't work without */
const turnOn: Record<string, () => void> = { [WEB_OFF]: () => go({ page: "settings", section: "data" }), [SLACK_OFF]: () => openKanboSettings("calendar") };
/** Steps that only decide or wait can't fail in a way worth a path of its own. */
const NEVER_FAILS = new Set(["filter", "if", "switch", "loop", "delay", "delay_until", "random", "approval"]);

/** A new trigger keeps what still makes sense: the same object, the same list, its conditions. */
export function changeTrigger(g: WorkflowGraph, type: TriggerType): WorkflowGraph {
  const was = g.trigger.config, keys = TRIGGERS[type].fields.map((f) => f.key), config = defaultConfig(type);
  for (const k of ["objectId", "listId"]) if (keys.includes(k) && !isBlank(was[k])) { config[k] = was[k]; if (keys.includes("filter") && !isBlank(was.filter)) config.filter = was.filter; }
  if (keys.includes("attributeId") && !isBlank(was.attributeId) && (config.objectId || config.listId)) { config.attributeId = was.attributeId; if (keys.includes("to") && !isBlank(was.to)) config.to = was.to; }
  return { ...g, trigger: { type, config } };
}

export function Inspector({ graph, id, workflowId, problems, readOnly, onChange, onMenu, onClose, onDelete, onAddFirst, choosing, onChosen }: InspectorProps) {
  const crm = useCrm(), toast = useToast();
  const more = useRef<HTMLButtonElement>(null);
  const block = id === null ? null : graph.blocks[id];
  const kinds = useKindTokens((graph.trigger.type as string) === "activity_logged" ? graph.trigger.config : null);
  const tokens = useMemo(() => {
    const all = valuesAt(graph, id ?? "trigger", crm), had = new Set(all.map((t) => t.token));
    return [...all, ...(graph.trigger.type === "webhook" ? sampleTokens(sampleOf(graph)) : []), ...kinds.filter((t) => !had.has(t.token))];
  }, [graph, id, crm, kinds]);
  const mine = problems.filter((p) => p.blockId === (id ?? "trigger"));
  if (id !== null && !block) return null;
  const spec = block ? BLOCKS[block.type] : null, trigger = block ? null : TRIGGERS[graph.trigger.type];
  const config = block ? block.config : graph.trigger.config, fields = spec?.fields ?? trigger?.fields ?? [];
  const loose = mine.filter((p) => !p.field || !fields.some((f) => f.key === p.field && shown(f, fields, config)));
  const outs = [...(spec ?? trigger)?.outputs ?? [], ...(block ? [] : kinds.map((t) => ({ key: t.token, label: graph.trigger.config.kindId ? t.label.split(" › ").pop()! : t.label })))];
  const triggers = PICK_TRIGGERS.map((t) => ({ id: t.type, label: t.title, hint: t.description, group: t.group, icon: iconOf(t.type), tone: "trigger" as const, on: !choosing && t.type === graph.trigger.type }));
  const start = (t: string) => { if (t !== graph.trigger.type) onChange(changeTrigger(graph, t as TriggerType), "changing the trigger", "trigger.type"); };
  const next = !block && graph.trigger.type === "schedule" && !mine.some((p) => p.field) ? nextTime(graph.trigger.config as unknown as Schedule) : "";
  /** a step's new settings; a case or an answer that was taken out takes the steps on its path too */
  const put = (patch: Partial<WorkflowBlock>, label: string, tag: string) => {
    const { graph: g, removed } = dropPaths(patchBlock(graph, block!.id, patch), block!.id, outcomesOf);
    onChange(g, removed ? "taking out a path" : label, removed ? "path" : `${id}.${tag}`);
    if (removed) toast.toast(`That path had ${removed === 1 ? "a step" : `${removed} steps`} on it, gone too. Undo brings ${removed === 1 ? "it" : "them"} back.`);
  };
  const change = (patch: Record<string, unknown>, tag: string) => {
    const next = Object.fromEntries(Object.entries({ ...config, ...patch }).filter(([, v]) => v !== undefined));
    if (block) return put({ config: next }, "changing a step", tag);
    onChange({ ...graph, trigger: { ...graph.trigger, config: next } }, "changing the trigger", `trigger.${tag}`);
  };
  const leaveField = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };

  if (!block && choosing && !readOnly) {
    return (
      <>
        <div className="kcw-panel-head">
          <span className="kcw-ico" data-tone="trigger"><Icon name="zap" size={16} sw={1.75} /></span>
          <div><b className="kcw-step-h">What should start it?</b><span className="kcw-panel-kind">Choose one, then add the steps that follow</span></div>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </div>
        <div className="kcw-panel-body" data-wf-panel="" data-choosing=""><PickerBody label="Triggers" placeholder="Search triggers" options={triggers} onPick={(t) => { start(t); onChosen?.(); }} autoFocus={!byTouch()} /></div>
      </>
    );
  }
  return (
    <>
      <div className="kcw-panel-head">
        <span className="kcw-ico" data-tone={block ? toneOf(block.type) : "trigger"}><Icon name={iconOf(block?.type ?? graph.trigger.type)} size={16} sw={1.75} /></span>
        <div>
          {block ? (
            <input className="kcw-panel-name" aria-label="Step name" value={block.title ?? ""} placeholder={spec?.title ?? "Step"} maxLength={80} readOnly={readOnly} onKeyDown={leaveField}
              onChange={(e) => onChange(patchBlock(graph, block.id, { title: e.target.value }), "renaming a step", `${id}.title`)} />
          ) : <b className="kcw-step-h">What starts it</b>}
          <span className="kcw-panel-kind">{block ? (block.title?.trim() ? spec?.title : spec?.group) ?? "Unknown step" : "Trigger"}</span>
        </div>
        {block && !readOnly && <IconButton ref={more} icon="more" label="More for this step" onClick={(e) => onMenu(block.id, e.currentTarget)} />}
        <IconButton icon="x" label="Close" onClick={onClose} />
      </div>
      <div className="kcw-panel-body" key={id ?? "trigger"} data-wf-panel="">
        <fieldset className="kcw-fields" disabled={readOnly}>
          {!block && (
            <div className="kcw-f">
              <span className="kcw-f-label">Trigger</span>
              <PickField label="Trigger" shown={trigger?.title} prompt="Choose what starts this" icon={<Icon name={iconOf(graph.trigger.type)} size={14} sw={1.75} />} placeholder="Search triggers" disabled={readOnly}
                options={triggers} onPick={start} />
            </div>
          )}
          {(spec ?? trigger)?.description && <p className="kcw-note">{(spec ?? trigger)!.description}</p>}
          {loose.filter((p) => !wantsFirstStep(p)).map((p, i) => <p key={i} className="kcw-bad">{p.message}{turnOn[p.message] && crm.isAdmin && <> <button type="button" className="kcw-link" onClick={turnOn[p.message]}>Open settings</button></>}</p>)}
          {block && goesRound(graph, block.id, crm) && <p className="kcw-bad" role="status">{GOES_ROUND}</p>}
          {unseen(id, graph, crm) ? <p className="kcw-note" data-strong="">It uses something you can't see, so its settings aren't shown.</p>
            : <Fields fields={fields} config={config} onChange={change} graph={graph} tokens={tokens} problems={mine} workflowId={workflowId} readOnly={readOnly} typed={block?.type === "web_research" ? "question" : undefined} />}
          {next && <p className="kcw-note" role="status">Next: {next}. Then on the same pattern, while it's on.</p>}
          {!block && !graph.first && !readOnly && onAddFirst && <div><Button size="sm" variant="primary" icon="plus" onClick={(e) => onAddFirst(e.currentTarget)}>Add the first step</Button></div>}
          {block && !NEVER_FAILS.has(block.type) && (
            <div className="kcw-sub">
              {readOnly ? <p className="kcw-note">{block.continueOnError ? "If it fails, the workflow carries on." : "If it fails, the run ends."}</p> : <Toggle checked={!!block.continueOnError} label="Carry on if this step fails"
                description={block.continueOnError ? "Put steps under “If it fails” to handle it. With none there, the workflow carries on as if it had worked." : "Off: a failure here ends the run, and you'll see why in Runs."}
                onChange={(v) => put({ continueOnError: v || undefined }, "changing what happens if it fails", "err")} />}
            </div>
          )}
        </fieldset>
        {outs.length > 0 && (
          <div className="kcw-sub"><h3>Later steps can use</h3><ul className="kcw-outs">{outs.map((o) => <li key={o.key}>{o.label}</li>)}</ul></div>
        )}
      </div>
      {block && !readOnly && <div className="kcw-panel-foot"><Button size="sm" variant="ghost" icon="trash" onClick={() => onDelete(block.id)}>Delete step</Button></div>}
    </>
  );
}
