/* ============================================================
   KANBO CRM — a step's settings as a form. Each setting in the server's
   catalogue names its kind; this file draws one control per kind, and
   lets values come from the trigger or an earlier step wherever they can.
   ============================================================ */
import { createContext, useContext, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Attribute, FilterGroup, Id, RunField, Value, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { wholeToken } from "../../../../supabase/functions/_shared/crm/tokens";
import { checkFormula, FORMULA_DOCS } from "../../../../supabase/functions/_shared/crm/formula";
import {
  COMPARE_LABELS, nextRun, tokenType, type Compare, type CompareOp, type ConfigField, type OutputKind, type Schedule, type SwitchCase, type TokenOption, type WorkflowProblem,
} from "../../../../supabase/functions/_shared/crm/workflow";
import { Icon, IconButton, Segmented, Toggle } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { AttrIcon, DatePicker, FilterEditor, MemberChip, ObjectIcon, OptionPill, ValueField } from "../../kit";
import { attrsFor, filterWords, isBlank, settable, shown, srcOf, textWords, tokenWords } from "./catalog";
import { newBlockId } from "./graph";
import { Headers, type Header } from "./Headers";
import { Choices, DueFromField, KindField, ProjectField, Questions, type Choice, type DueFrom } from "./MoreFields";
import { byTouch, PickField, Picker, type PickOption } from "./Picker";
import { NOTHING, taskOptions, valueOptions } from "./values";
import { ValueText } from "./ValueText";
import { WebhookField } from "./Webhook";

export interface FieldsProps {
  fields: ConfigField[]; config: Record<string, unknown>;
  onChange(patch: Record<string, unknown>, tag: string): void;
  graph: WorkflowGraph; tokens: TokenOption[]; problems: WorkflowProblem[];
  workflowId: Id; readOnly?: boolean;
  /** the field that takes typed words only */ typed?: string;
}

/** The values this step can use, and what to call them, for every text box below. */
interface Values { tokens: TokenOption[]; words(path: string): string; knows(token: string): boolean; disabled?: boolean }
const ValuesHere = createContext<Values>({ tokens: [], words: (p) => p, knows: () => true });
/** what a person reads: a date goes into these written out, not as 2027-01-05 */
const SPOKEN = new Set(["title", "subject", "body", "message", "question", "text"]);
type TextProps = { spoken?: boolean; value: string; onChange(v: string): void; label: string; placeholder?: string; multiline?: boolean };
export function Text({ plain, ...p }: TextProps & { /** typed words only: a value from a step can't go in */ plain?: boolean }) { const here = useContext(ValuesHere); return <ValueText {...p} {...here} tokens={plain ? NONE : here.tokens} />; }
const NONE: TokenOption[] = [];

export function Fields(p: FieldsProps) {
  const crm = useCrm(), { tokens, graph } = p;
  const here = useMemo<Values>(() => {
    const by = new Map(tokens.map((t) => [t.token, t])), steps = new Set(tokens.flatMap((t) => { const [a, b] = t.token.split("."); return a === "steps" ? [b] : []; }));
    return {
      disabled: p.readOnly,
      tokens: tokens.filter((t) => t.kind !== "entry"),
      words: (path) => { const t = by.get(path); return !t ? tokenWords(path, graph) : t.group === "Trigger" || t.label.includes(" › ") ? t.label : `${t.label} (${t.group})`; },
      knows: (token) => {
        const path = wholeToken(token)?.path ?? "";
        if (by.has(path) || /^(trigger\.(actor|body|query)|run)(\.|$)/.test(path)) return true;
        return (!path.startsWith("steps.") || steps.has(path.split(".")[1])) && !!tokenType(graph, token, crm);
      },
    };
  }, [tokens, graph, crm, p.readOnly]);
  return (
    <ValuesHere.Provider value={here}>
      {p.fields.filter((f) => shown(f, p.fields, p.config) && !(f.key === "mode" && p.fields.some((x) => x.kind === "values") && !Object.keys((p.config.values ?? {}) as object).some((id) => crm.attr(id)?.multi))).map((f) => (
        <Field key={f.key} f={f} {...p} src={srcOf(p.graph, withDefaults(p), f.of, crm)} problem={p.problems.find((x) => x.field === f.key)?.message} />
      ))}
    </ValuesHere.Provider>
  );
}
const withDefaults = (p: FieldsProps) => ({ ...Object.fromEntries(p.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default])), ...p.config });

/** halfway through isn't wrong yet, so these are said quietly; an empty value is said on its own row */
const UNFINISHED = /^Finish every condition/, SAID_BESIDE = /^Give “/;

/** Changing what a step is about clears what was chosen inside it. */
function resetsWith(key: string, p: FieldsProps): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const clear = (k: string) => {
    for (const f of p.fields) if (f.of === k && !(f.key in out) && !isBlank(p.config[f.key])) { out[f.key] = f.kind === "values" ? {} : undefined; clear(f.key); }
  };
  clear(key);
  return out;
}

interface OneProps extends FieldsProps { f: ConfigField; src: ReturnType<typeof srcOf>; problem?: string }
function Field(p: OneProps) {
  const { f, config, onChange, tokens, src, problem } = p;
  const crm = useCrm();
  const id = useId(), helpId = `${id}h`;
  const v = config[f.key] ?? undefined;
  const set = (x: unknown) => onChange({ [f.key]: x, ...resetsWith(f.key, p), ...onlyMatch(f.key, x, p, crm.attributes) }, f.key);
  /** another record of the same object keeps the values and conditions chosen for it */
  const sameKind = (next: string) => { const a = tokenType(p.graph, str(v ?? f.default), crm), b = tokenType(p.graph, next, crm); return !!a?.objectId && a.objectId === b?.objectId && a.listId === b?.listId; };
  const wrap = (control: ReactNode, opts: { bare?: boolean; htmlFor?: string } = {}) => (
    <div className="kcw-f" data-field={f.key}>
      {!opts.bare && <label className="kcw-f-label" htmlFor={opts.htmlFor}>{f.label}{!f.required && f.default === undefined && <em>Optional</em>}</label>}
      {control}
      {help && !opts.bare && <p className="kcw-f-help" id={helpId}>{help}</p>}
      {problem && !isBlank(v) && !SAID_BESIDE.test(problem) && (UNFINISHED.test(problem) ? <p className="kcw-f-help">{problem}</p> : <p className="kcw-f-err" role="alert">{problem}</p>)}
    </div>
  );
  // the hourly note is only about hours, and there's nothing to leave empty until the attribute is chosen
  const help = f.key === "time" && p.graph.trigger.config === config ? "" : f.kind === "options" && !config[f.of ?? ""] ? "" : f.kind === "values" && config.matchId ? "" : f.kind === "keyvalue" ? HEADERS_HELP(arr(v) as unknown as Header[]) : f.help;
  const needs = f.of && !src ? NEEDS[f.of] ?? "Choose the record above first." : null;

  // settings that are lists of their own, or that count from something else
  switch (f.key) {
    case "choices": return wrap(<Choices value={arr(v) as unknown as Choice[]} onChange={set} />);
    case "questions": return wrap(<Questions value={arr(v) as unknown as RunField[]} onChange={(x) => set(x.length ? x : undefined)} />);
    case "dueFrom": return wrap(<DueFromField label={f.label} value={v as DueFrom | undefined} onChange={set} attrs={attrsFor(crm, src ?? srcOf(p.graph, withDefaults(p), "record", crm))} />);
    case "taskId": case "task": if (f.kind === "text") {
      const all = taskOptions(tokens), cur = str(v), at = all.find((o) => o.id === cur);
      return wrap(<PickField label={f.label} shown={at?.label ?? (cur ? textWords(cur, p.graph) : "")} icon={<Icon name="tasks" size={14} sw={1.75} />} prompt="Choose a task" options={all.map((o) => ({ ...o, on: o.id === cur }))} onPick={set} empty="Nothing before this step gives a task. Add “Create task” or “Find tasks” first." />);
    } break;
    case "kindId": return wrap(<KindField label={f.label} value={str(v)} onChange={set} />);
  }
  switch (f.kind) {
    case "text": return wrap(<Text spoken={SPOKEN.has(f.key)} value={str(v)} onChange={set} label={f.label} placeholder={sample(f.placeholder, p.graph)} />);
    case "textarea": return wrap(<Text spoken={SPOKEN.has(f.key) && f.label !== "JSON" && !p.fields.some((x) => x.key === "method")} multiline plain={f.key === p.typed} value={str(v)} onChange={set} label={f.label} placeholder={sample(f.placeholder, p.graph)} />);
    case "number": return wrap(<NumberField f={f} value={v} onChange={set} tokens={tokens.filter((t) => t.kind === "number" || t.kind === "json")} graph={p.graph} />);
    case "date": return wrap(<DateField label={f.label} value={str(v)} onChange={set} tokens={tokens.filter((t) => t.kind === "date" || t.kind === "json")} graph={p.graph} />);
    case "toggle": return <div className="kcw-f" data-field={f.key}><Toggle checked={(v ?? f.default) === true} onChange={set} label={f.label} description={f.help || undefined} /></div>;
    case "select": {
      const opts = f.options ?? [], cur = str(v ?? f.default);
      if (opts.length <= 4 && opts.reduce((n, o) => n + o.label.length, 0) <= 34) return wrap(<Segmented options={opts} value={cur} onChange={set} ariaLabel={f.label} />);
      return wrap(<PickField label={f.label} shown={opts.find((o) => o.value === cur)?.label} prompt="Choose one" options={opts.map((o) => ({ id: o.value, label: o.label, on: o.value === cur }))} onPick={set} />);
    }
    case "object": {
      const o = crm.object(str(v));
      return wrap(<Clearable on={!f.required && !!o} label={f.label} onClear={() => set(undefined)}><PickField label={f.label} shown={o?.plural} icon={o && <ObjectIcon icon={o.icon} color={o.color} size={18} />} prompt={f.required ? "Choose an object" : "Any object"} describedBy={helpId}
        options={crm.objects.filter((x) => x.enabled).map((x) => ({ id: x.id, label: x.plural, on: x.id === v, lead: <ObjectIcon icon={x.icon} color={x.color} size={20} /> }))} onPick={set} /></Clearable>);
    }
    case "list": {
      const l = crm.list(str(v));
      return wrap(<PickField label={f.label} shown={l?.name} icon={l && <ObjectIcon icon={l.icon} color={l.color} size={18} />} prompt="Choose a list" empty="There are no lists yet. Make one from Lists in the sidebar."
        options={crm.lists.filter((x) => !x.archived).map((x) => ({ id: x.id, label: x.name, hint: crm.object(x.objectId)?.plural, on: x.id === v, lead: <ObjectIcon icon={x.icon} color={x.color} size={20} /> }))} onPick={set} />);
    }
    case "attribute": {
      const all = attrsFor(crm, src).filter((a) => attrFits(a, f, p));
      const a = all.find((x) => x.id === v) ?? crm.attr(str(v));
      return wrap(<Clearable on={!f.required && !!a} label={f.label} onClear={() => set(undefined)}><PickField label={f.label} shown={a?.title} icon={a && <AttrIcon type={a.type} size={14} />} prompt={needs ?? (f.required ? "Choose an attribute" : "Any attribute")} disabled={!!needs}
        options={all.map((x) => ({ id: x.id, label: x.title, on: x.id === v, lead: <AttrIcon type={x.type} size={16} /> }))} onPick={set}
        empty={f.key === "matchId" ? "This object has no unique attributes." : "Nothing here fits."} /></Clearable>);
    }
    case "options": return wrap(<OptionsField f={f} attr={crm.attr(str(config[f.of ?? ""]))} value={arr(v)} onChange={(x) => set(x.length ? x : undefined)} />);
    case "filter": return wrap(needs || !src ? <p className="kcw-note">{needs ?? "Choose the record above first."}</p>
      : p.readOnly ? <p className="kcw-note" data-strong="">{filterWords(v, crm) || "Everything"}</p>
      : <FilterEditor src={src} value={(v as FilterGroup | undefined) ?? null} onChange={(x) => set(x ?? undefined)} me="whoever publishes this workflow" />);
    case "conditions": return wrap(<Conditions value={arr(v) as unknown as Compare[]} onChange={set} />);
    case "values": return wrap(needs || !src ? <p className="kcw-note">{needs ?? "Choose the record above first."}</p>
      : <ValuesField attrs={attrsFor(crm, src).filter(settable)} value={(v as Record<Id, unknown>) ?? {}} onChange={set} tokens={tokens} graph={p.graph} adding={config.mode === "add" || config.mode === "remove"} always={str(config.matchId) || undefined} clears={p.fields.some((x) => x.key === "matchId" || x.key === "mode") || p.fields.some((x) => x.key === "record" && x.default === "{{trigger.entry}}")} />);
    case "record": case "records": return wrap(<RecordField f={f} value={str(v)} onChange={(x) => onChange({ [f.key]: x, ...(sameKind(x ?? "") ? {} : resetsWith(f.key, p)) }, f.key)} tokens={tokens} graph={p.graph} />);
    case "members": return wrap(<MembersField value={arr(v)} onChange={set} tokens={tokens.filter((t) => t.kind === "user")} label={f.label} everyone={f.key === "to" || f.key === "userIds"} one={f.key === "assigneeId"} />);
    case "mailbox": {
      const m = crm.mailboxes.find((x) => x.id === v);
      return wrap(<>{m && m.userId !== crm.me.id && <p className="kcw-bad">Only {crm.member(m.userId)?.name ?? "its owner"} can publish a workflow that sends from {m.address}.</p>}<PickField label={f.label} shown={m?.address} prompt="Choose a mailbox" describedBy={helpId} empty="No mailbox is connected yet. Connect one in Settings, Email and calendar."
        options={crm.mailboxes.filter((x) => x.enabled).map((x) => ({ id: x.id, label: x.address, hint: crm.member(x.userId)?.name, on: x.id === v }))} onPick={set} /></>);
    }
    case "sequence": {
      const s = crm.sequences.find((x) => x.id === v);
      return wrap(<Clearable on={!f.required && !!s} label={f.label} onClear={() => set(undefined)}><PickField label={f.label} shown={s?.name} prompt={f.required ? "Choose a sequence" : "Every sequence"} empty="There are no sequences yet."
        options={crm.sequences.map((x) => ({ id: x.id, label: x.name, hint: x.published ? undefined : "Not published yet", on: x.id === v }))} onPick={set} /></Clearable>);
    }
    case "project": return wrap(<ProjectField label={f.label} value={str(v)} onChange={set} />);
    case "keyvalue": return wrap(<Headers value={arr(v) as unknown as Header[]} onChange={(x) => set(x.length ? x : undefined)} />);
    case "cases": return wrap(<Cases value={arr(v) as unknown as SwitchCase[]} onChange={set} valueToken={str(config.value)} graph={p.graph} />);
    case "labels": return wrap(<Labels value={arr(v) as unknown as { title: string; description?: string }[]} onChange={set} />);
    case "formula": return wrap(<FormulaField value={str(v)} onChange={set} attrs={attrsFor(crm, srcOf(p.graph, withDefaults(p), "record", crm))} tokens={tokens.filter((t) => !["records", "entries", "entry"].includes(t.kind))} placeholder={f.placeholder} />);
    case "time": if (f.key === "time" && config.every === "hour") {
      const past = Number(str(v ?? f.default).split(":")[1]) || 0;
      return <div className="kcw-f" data-field={f.key}><label className="kcw-f-label" htmlFor={id}>Minutes past the hour</label><input id={id} type="number" min={0} max={59} className="kcw-in" value={past} onChange={(e) => set(`09:${String(Math.min(59, Math.max(0, Math.floor(Number(e.target.value) || 0)))).padStart(2, "0")}`)} /></div>;
    }
      return wrap(<input id={id} type="time" className="kcw-in" value={str(v ?? f.default)} onChange={(e) => set(e.target.value)} aria-describedby={helpId} />, { htmlFor: id });
    case "timezone": {
      const cur = str(v ?? f.default);
      return wrap(<PickField label={f.label} shown={zoneName(cur)} prompt="Choose a time zone" placeholder="Search cities" options={zones().map((z) => ({ id: z, label: zoneName(z), keywords: z, on: z === cur }))} onPick={set} />);
    }
    case "weekdays": return wrap(<Weekdays value={(arr(v ?? f.default) as unknown as number[])} onChange={set} />);
    case "webhook_url": return <WebhookField workflowId={p.workflowId} graph={p.graph} readOnly={p.readOnly} />;
    default: return null;
  }
}
const NEEDS: Record<string, string> = { objectId: "Choose an object first.", listId: "Choose a list first.", attributeId: "Choose an attribute first.", record: "Choose which record first.", records: "Choose the records first." };
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const arr = (v: unknown): string[] => (Array.isArray(v) ? v as string[] : isBlank(v) ? [] : [v as string]);
/** Choosing an object with one unique attribute answers "match on" too: people by email, companies by domain. */
function onlyMatch(key: string, x: unknown, p: FieldsProps, attributes: Attribute[]): Record<string, unknown> {
  if (key !== "objectId" || !p.fields.some((f) => f.key === "matchId") || typeof x !== "string") return {};
  const fits = attributes.filter((a) => a.objectId === x && a.unique && !a.archived).sort((a, b) => a.position - b.position);
  return fits[0] ? { matchId: fits[0].id } : {};
}
/** "Mon 28 Dec at 09:00", where the schedule is. */
export function nextTime(s: Schedule): string {
  const zone = s.timezone || "Europe/London", at = nextRun(s, zone, new Date());
  if (!at) return "";
  const opts = { timeZone: zone } as const;
  return `${at.toLocaleDateString("en-GB", { ...opts, weekday: "short", day: "numeric", month: "short" })} at ${at.toLocaleTimeString("en-GB", { ...opts, hour: "2-digit", minute: "2-digit" })}`;
}
const press = (how = "") => `${byTouch() ? "Tap { }" : "Press {"} ${how === "choose" ? "to choose" : "for"} a value`;
/** A placeholder's tokens as words, so an example reads as one. */
const sample = (t: string | undefined, g: WorkflowGraph) => (!t || wholeToken(t) || t.includes("…}") || t.includes("…."))
  ? t && (t.includes("{{") ? press("choose") : t) : t.replace(/\{\{([^{}]*)\}\}/g, (_m, path: string) => `‹${tokenWords(path.trim(), g)}›`);
const attrFits = (a: Attribute, f: ConfigField, p: FieldsProps): boolean => {
  if (f.key === "matchId") return a.unique;
  if (f.of === "records") return ["number", "currency", "rating"].includes(a.type);
  return p.fields.some((x) => x.kind === "options" && x.of === f.key) ? !["interaction", "strength", "formula"].includes(a.type) : true;
};
function Clearable({ on, label, onClear, children }: { on: boolean; label: string; onClear(): void; children: ReactNode }) {
  return on ? <div className="kcw-val">{<div>{children}</div>}<IconButton icon="x" size="md" label={`Clear ${label.toLowerCase()}`} onClick={onClear} /></div> : <>{children}</>;
}

/* ---------- a value from a token, as a chip ---------- */
export function TokenChip({ token, graph, onRemove }: { token: string; graph: WorkflowGraph; onRemove?(): void }) {
  const here = useContext(ValuesHere), t = wholeToken(token), words = token === NOTHING ? "Nothing (clears it)" : !t ? token : here.tokens.length ? here.words(t.path) : tokenWords(t.path, graph);
  return <span className="kcw-tok" title={words}><span>{words}</span>{onRemove && <button type="button" aria-label={`Remove ${words}`} onClick={onRemove}><Icon name="x" size={12} sw={2} /></button>}</span>;
}
/** The small button that opens the values a setting could take from earlier steps. */
function TokenButton({ tokens, onPick, label, extra }: { tokens: TokenOption[]; onPick(token: string): void; label: string; extra?: PickOption[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button" className="kcw-braces" data-alone="" title="Use a value from an earlier step" aria-label={`Use a value from an earlier step for ${label}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{"{ }"}</button>
      <Picker open={open} anchorRef={ref} onClose={() => setOpen(false)} align="end" label={`Values for ${label}`} placeholder="Search values" options={[...(extra ?? []), ...valueOptions(tokens)]} onPick={onPick} empty="No earlier step gives a value that fits here." />
    </>
  );
}

function NumberField({ f, value, onChange, tokens, graph }: { f: ConfigField; value: unknown; onChange(v: unknown): void; tokens: TokenOption[]; graph: WorkflowGraph }) {
  const cur = value ?? f.default;
  // what's typed ("1.", "-") and what it came to: an undo or a teammate's change shows through
  const [typed, setTyped] = useState<{ text: string; as: unknown } | null>(null);
  const type = (text: string) => { const n = Number(text.replace(/[−–]/g, "-").replace(/,/g, "")), as = text.trim() === "" ? undefined : Number.isFinite(n) ? n : text; setTyped({ text, as }); onChange(as); };
  if (typeof cur === "string" && wholeToken(cur)) return <div><TokenChip token={cur} graph={graph} onRemove={() => onChange(f.default)} /></div>;
  return (
    <div className="kcw-val">
      <input className="kcw-in" type="text" inputMode="decimal" aria-label={f.label} value={typed && typed.as === value ? typed.text : str(cur)} placeholder={f.placeholder} onChange={(e) => type(e.target.value)} onBlur={() => setTyped(null)} />
      {tokens.length > 0 && <TokenButton tokens={tokens} label={f.label} onPick={onChange} />}
    </div>
  );
}

function DateField({ label, value, onChange, tokens, graph }: { label: string; value: string; onChange(v: unknown): void; tokens: TokenOption[]; graph: WorkflowGraph }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  if (wholeToken(value)) return <div><TokenChip token={value} graph={graph} onRemove={() => onChange(undefined)} /></div>;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : value;
  return (
    <div className="kcw-val">
      <button ref={ref} type="button" className="kcw-pick" data-empty={!value || undefined} aria-label={`${label}: ${day || "Choose a date"}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><span className="kcw-pick-t">{day || "Choose a date"}</span><Icon name="calendar" size={14} sw={1.75} /></button>
      <DatePicker open={open} anchorRef={ref as never} onClose={() => setOpen(false)} value={value || null} onChange={(v) => onChange(v ?? undefined)} label={label} clearable />
      <TokenButton tokens={tokens} label={label} onPick={onChange} />
    </div>
  );
}

function RecordField({ f, value, onChange, tokens, graph }: { f: ConfigField; value: string; onChange(v: string | undefined): void; tokens: TokenOption[]; graph: WorkflowGraph }) {
  const fits: OutputKind[] = f.kind === "records" ? ["records", "entries", "json"] : ["record", "entry"];
  const opts = tokens.filter((t) => fits.includes(t.kind));
  const cur = opts.find((t) => `{{${t.token}}}` === value);
  const t = wholeToken(value);
  return (
    <Clearable on={!f.required && !!value} label={f.label} onClear={() => onChange("")}>
      <PickField label={f.label} shown={cur ? (cur.group === "Trigger" ? `${cur.label} from the trigger` : `${cur.label} (${cur.group})`) : t ? tokenWords(t.path, graph) : ""} icon={<span className="kcw-ico" data-size="sm" data-tone="records">{f.kind === "records" ? <Icon name="layers" size={14} sw={1.75} /> : <AttrIcon type="record" size={14} />}</span>}
        prompt={f.kind === "records" ? "Choose where they come from" : "Choose a record"} placeholder="Search earlier steps" options={valueOptions(opts, value)} onPick={onChange}
        empty={f.kind === "records" ? "Add “Find records” before this step, then choose it here." : "Nothing before this step gives a record. Add “Find records” or “Create record” first."} />
    </Clearable>
  );
}

/** People, and values that name one (the deal's owner, who did it), in one list. */
function MembersField({ value, onChange, tokens, label, everyone, one }: { /** only one can be chosen */ one?: boolean; value: string[]; onChange(v: string[]): void; tokens: TokenOption[]; label: string; everyone: boolean }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const { words, disabled } = useContext(ValuesHere), team = crm.members.filter((m) => m.role !== "guest"), all = team.length > 1 && team.every((m) => value.includes(m.id));
  const options: PickOption[] = [
    ...tokens.map((t) => ({ id: `{{${t.token}}}`, label: words(t.token).replace(/ \(person\)$/, ""), group: "From this workflow", keywords: `${t.label} ${t.group}`, hint: t.group === "Trigger" ? undefined : t.group, icon: "user" as const, tone: "records" as const, on: value.includes(`{{${t.token}}}`) })),
    ...(everyone && team.length > 1 ? [{ id: "$all", label: "Everyone", hint: `All ${team.length} teammates here now`, group: "People", keywords: "team all", icon: "users" as const, tone: "work" as const, on: all }] : []),
    ...team.map((m) => ({ id: m.id, label: m.name, hint: m.email, group: "People", lead: <MemberChip id={m.id} size={20} nameless />, on: value.includes(m.id) })),
  ];
  const pick = (id: string) => {
    if (id === "$all") return onChange(all ? value.filter((x) => x.includes("{{")) : [...new Set([...value, ...team.map((m) => m.id)])]);
    if (one) setOpen(false);
    onChange(value.includes(id) ? value.filter((x) => x !== id) : one ? [id] : [...value, id]);
  };
  return (
    <div className="kcw-chips kcw-people">
      {value.map((x) => (x.includes("{{") ? <TokenChip key={x} token={x} graph={NO_GRAPH} onRemove={disabled ? undefined : () => pick(x)} /> : <MemberChip key={x} id={x} size={20} onRemove={disabled ? undefined : () => pick(x)} />))}
      {disabled ? !value.length && <p className="kcw-note">Nobody chosen.</p> : <button ref={ref} type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-haspopup="dialog" aria-expanded={open} aria-label={`Choose people for ${label}`} onClick={() => setOpen(true)}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">{one ? (value.length ? "Change" : "Choose a person") : value.length ? "Add" : "Choose people"}</span></button>}
      <Picker multi={!one} open={open} anchorRef={ref} onClose={() => setOpen(false)} label={label} placeholder="Search people and values" options={options} onPick={pick} />
    </div>
  );
}
const NO_GRAPH: WorkflowGraph = { trigger: { type: "manual", config: {} }, first: null, blocks: {} };

const HEADERS_HELP = (all: Header[]) => (all.some((h) => h.secret) ? "Saved values are hidden, and a new one is used straight away. They're kept for this address only: change the address and you type them again."
  : "Once saved, a value you type here is hidden from everyone. One made from an earlier step isn't.");
const ONE_VALUE = new Set<Attribute["type"]>(["number", "currency", "rating", "date", "timestamp"]);
function OptionsField({ f, attr, value, onChange }: { f: ConfigField; attr: Attribute | undefined; value: string[]; onChange(v: string[]): void }) {
  const crm = useCrm();
  if (!attr) return <p className="kcw-note">Choose an attribute first.</p>;
  if (attr.type === "checkbox") {
    return <Segmented options={[{ value: "", label: "Either" }, { value: "Yes", label: "Ticked" }, { value: "No", label: "Unticked" }]} value={value[0] ?? ""} onChange={(x) => onChange(x ? [x] : [])} ariaLabel={f.label} />;
  }
  const opts: PickOption[] | null = attr.type === "select" || attr.type === "status"
    ? (attr.config.options ?? []).filter((o) => !o.archived || value.includes(o.id)).map((o) => ({ id: o.id, label: o.title, lead: <OptionPill option={{ ...o, title: "" }} size="sm" dot />, on: value.includes(o.id) }))
    : attr.type === "user" ? crm.members.filter((m) => m.role !== "guest").map((m) => ({ id: m.id, label: m.name, hint: m.email, lead: <MemberChip id={m.id} size={20} nameless />, on: value.includes(m.id) })) : null;
  // the attribute's own control: a record is chosen, an amount or a day is entered as one
  if (attr.type === "record") return <ValueField attr={{ ...attr, multi: true, unique: false, required: false }} value={value} onChange={(x) => onChange(Array.isArray(x) ? x : [])} layout="stack" hideLabel label={f.label} />;
  if (ONE_VALUE.has(attr.type)) {
    // a day stands for any time in it
    const day = attr.type === "timestamp", num = attr.type !== "date" && !day, cur = value[0] === undefined || value[0] === "" ? null : num ? (Number.isFinite(Number(value[0])) ? Number(value[0]) : null) : value[0];
    return <ValueField attr={{ ...attr, type: day ? "date" : attr.type, multi: false, unique: false, required: false }} value={cur} onChange={(x) => onChange(x === null || x === undefined || x === "" ? [] : [String(x)])} layout="stack" hideLabel label={f.label} />;
  }
  if (!opts) return <input className="kcw-in" aria-label={f.label} value={value[0] ?? ""} placeholder="Any value" onChange={(e) => onChange(e.target.value.trim() ? [e.target.value] : [])} />;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <PickField multi label={f.label} prompt="Any value" options={opts} onPick={toggle} said={opts.filter((o) => o.on).map((o) => o.label).join(", ")}
      shown={value.length ? <span className="kcw-chips">{value.map((id) => { const o = attr.config.options?.find((x) => x.id === id); return o ? <OptionPill key={id} option={o} size="sm" dot={attr.type === "status"} /> : <MemberChip key={id} id={id} size={18} />; })}</span> : ""} />
  );
}

/* ---------- values to save on a record ---------- */
const TEXTY = new Set(["text", "url", "email", "phone", "domain", "name", "location"]);
const KINDS: Partial<Record<Attribute["type"], OutputKind[]>> = { number: ["number", "json"], currency: ["number", "json"], rating: ["number", "json"], checkbox: ["boolean", "json"], date: ["date", "json"], timestamp: ["date", "json"], user: ["user"], record: ["record", "records", "entry"], select: ["text", "json"], status: ["text", "json"] };
function ValuesField({ attrs, value, onChange, tokens, graph, adding, always, clears }: { attrs: Attribute[]; value: Record<Id, unknown>; onChange(v: Record<Id, unknown>): void; tokens: TokenOption[]; graph: WorkflowGraph; adding: boolean; /** the attribute to match on: it has to be here */ always?: Id; /** the record exists, so emptying a value means something */ clears: boolean }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const chosen = Object.keys(value);
  // the ones a record can't be made without are always there
  const rows = [...attrs.filter((a) => !chosen.includes(a.id) && (a.id === always || (a.required && a.defaultValue === null && !adding && !always))).map((a) => a.id), ...chosen];
  const box = useRef<HTMLDivElement>(null);
  const start = (id: Id) => { set(id, null); if (!byTouch()) window.setTimeout(() => box.current?.querySelector<HTMLElement>(`[data-value="${id}"] :is([role=textbox], .kcw-val input, .kcw-val button, .kcw-val [tabindex="0"])`)?.focus(), 30); };
  const set = (id: Id, v: unknown) => onChange({ ...value, [id]: v });
  const drop = (id: Id) => { const next = { ...value }; delete next[id]; onChange(next); };
  return (
    <div className="kcw-rows" ref={box}>
      {rows.map((id) => {
        const a = attrs.find((x) => x.id === id) ?? crm.attr(id);
        const v = value[id];
        if (!a) return <div key={id} className="kcw-attr"><div className="kcw-attr-head"><span>An attribute that was deleted</span><IconButton icon="x" size="sm" label="Remove it" onClick={() => drop(id)} /></div></div>;
        const texty = TEXTY.has(a.type), toks = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.includes("{{")) : typeof v === "string" && wholeToken(v) && (!texty || v === NOTHING) ? [v] : [];
        const fits = tokens.filter((t) => (KINDS[a.type] ?? []).includes(t.kind));
        return (
          <div key={id} className="kcw-attr" data-value={id}>
            <div className="kcw-attr-head"><AttrIcon type={a.type} size={14} /><span>{a.title}</span>{!(id in value) ? null : <IconButton icon="x" size="sm" label={`Don't set ${a.title}`} onClick={() => drop(id)} />}</div>
            {texty && !toks.length ? (
              <Text value={plain(v)} onChange={(x) => set(id, x)} label={a.title} placeholder={id === always ? `What to match on. ${press()}` : a.required ? "Needed" : byTouch() ? "Type, or tap { } for a value" : "Type, or press { for a value"} />
            )
              : toks.length ? <div className="kcw-chips">{toks.map((t) => <TokenChip key={t} token={t} graph={graph} onRemove={() => set(id, null)} />)}</div>
                : (
                  <div className="kcw-val">
                    <div><ValueField attr={{ ...a, unique: false }} value={(v ?? null) as Value | null} onChange={(x) => set(id, x)} layout="stack" hideLabel /></div>
                    <TokenButton tokens={fits} label={a.title} onPick={(t) => set(id, t)} />
                  </div>
                )}
            {isBlank(v) && id in value && <p className="kcw-f-help">Needs a value.{clears && !adding && id !== always && !a.required && <> <button type="button" className="kcw-link" onClick={() => set(id, NOTHING)}>Clear it instead</button></>}</p>}
          </div>
        );
      })}
      <div>
        <button ref={ref} type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Set a value</span></button>
        <Picker open={open} anchorRef={ref} onClose={() => setOpen(false)} label="Attributes" placeholder="Search attributes" options={attrs.filter((a) => !rows.includes(a.id) && (!adding || a.multi || ["select", "record", "user", "email", "phone", "domain"].includes(a.type))).map((a) => ({ id: a.id, label: a.title, hint: a.required ? "Required" : undefined, lead: <AttrIcon type={a.type} size={16} /> }))} onPick={start} empty="Every attribute is already here." />
      </div>
    </div>
  );
}
const plain = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && "full" in v ? String((v as { full: string }).full) : Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : typeof v === "object" ? Object.values(v).join(", ") : String(v));

/* ---------- conditions between values ---------- */
const OPS = Object.entries(COMPARE_LABELS).map(([id, label]) => ({ id, label }));
const unary = (o: CompareOp) => o === "empty" || o === "not_empty";
function Conditions({ value, onChange }: { value: Compare[]; onChange(v: Compare[]): void }) {
  const rows = value.length ? value : [{ left: "", op: "is" as CompareOp, right: "" }];
  const set = (i: number, patch: Partial<Compare>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <div className="kcw-rows">
      {rows.map((c, i) => (
        <div key={i} className="kcw-attr">
          <div className="kcw-attr-head"><span>Condition {rows.length > 1 ? i + 1 : ""}</span>{rows.length > 1 && <IconButton icon="x" size="sm" label={`Remove condition ${i + 1}`} onClick={() => onChange(rows.filter((_, n) => n !== i))} />}</div>
          <Text value={c.left ?? ""} onChange={(x) => set(i, { left: x })} label={`Condition ${i + 1}, value`} placeholder={press("choose")} />
          <PickField label={`Condition ${i + 1}, comparison`} shown={COMPARE_LABELS[c.op]} prompt="is" options={OPS.map((o) => ({ ...o, on: o.id === c.op }))} onPick={(x) => set(i, { op: x as CompareOp })} />
          {!unary(c.op) && <Text value={c.right ?? ""} onChange={(x) => set(i, { right: x })} label={`Condition ${i + 1}, compared with`} placeholder={byTouch() ? "Type, or tap { } for a value" : "Type, or press { for a value"} />}
        </div>
      ))}
      <div><button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={() => onChange([...rows, { left: "", op: "is", right: "" }])}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Add a condition</span></button></div>
    </div>
  );
}

function Cases({ value, onChange, valueToken, graph }: { value: SwitchCase[]; onChange(v: SwitchCase[]): void; valueToken: string; graph: WorkflowGraph }) {
  const crm = useCrm();
  // the value to check is a select or status: offer its options as cases
  const t = tokenType(graph, valueToken, crm), trig = valueToken.trim() === "{{trigger.new}}" ? crm.attr(str(graph.trigger.config.attributeId)) : undefined;
  const options = (t?.attr ?? trig)?.config.options?.filter((o) => !o.archived) ?? [];
  const missing = options.filter((o) => !value.some((c) => c.value.toLowerCase() === o.title.toLowerCase()));
  const set = (i: number, patch: Partial<SwitchCase>) => onChange(value.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const add = (items: { title: string }[]) => { const out = [...value]; for (const o of items) out.push({ id: newBlockId().replace(/^b/, "c"), label: "", op: "is", value: o.title }); onChange(out); };
  return (
    <div className="kcw-rows">
      {value.map((c, i) => (
        <div key={c.id} className="kcw-attr">
          <div className="kcw-attr-head"><span>{c.label || c.value || `Case ${i + 1}`}</span>
            {i > 0 && <IconButton icon="arrowLeft" className="kcw-up" size="sm" label="Move this case earlier" onClick={() => { const n = [...value]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; onChange(n); }} />}
            <IconButton icon="x" size="sm" label={`Remove ${c.label || `case ${i + 1}`}`} onClick={() => onChange(value.filter((_, n) => n !== i))} /></div>
          <div className="kcw-row2">
            <PickField label={`Case ${i + 1}, comparison`} shown={COMPARE_LABELS[c.op]} prompt="is" options={OPS.map((o) => ({ ...o, on: o.id === c.op }))} onPick={(x) => set(i, { op: x as CompareOp })} />
            <input className="kcw-in" aria-label={`Case ${i + 1}, name`} placeholder="Name (optional)" value={c.label ?? ""} onChange={(e) => set(i, { label: e.target.value })} />
          </div>
          {!unary(c.op) && <Text value={c.value ?? ""} onChange={(x) => set(i, { value: x })} label={`Case ${i + 1}, value`} placeholder="Value" />}
        </div>
      ))}
      <div className="kcw-act">
        <button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={() => add([{ title: "" }])}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Add a case</span></button>
        {missing.length > 0 && <button type="button" className="kbtn" data-variant="ghost" data-size="sm" onClick={() => add(missing)}><span className="kbtn-label">{value.length ? `Add the other ${missing.length}` : `One for each of ${missing.length} options`}</span></button>}
      </div>
    </div>
  );
}

type Label = { title: string; description?: string };
function Labels({ value, onChange }: { value: Label[]; onChange(v: Label[]): void }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const rows = value.length ? value : [{ title: "" }, { title: "" }];
  const set = (i: number, patch: Partial<Label>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const add = () => { onChange([...rows, { title: "" }]); window.setTimeout(() => { const all = box.current?.querySelectorAll<HTMLElement>("[data-label]"); all?.[all.length - 1]?.focus(); }, 30); };
  // the labels are often an attribute's own options, so the answer can be saved straight into it
  const from = crm.attributes.filter((a) => !a.archived && a.objectId && (a.type === "select" || a.type === "status") && (a.config.options ?? []).filter((o) => !o.archived).length > 1);
  return (
    <div className="kcw-rows" ref={box}>
      {rows.map((l, i) => (
        <div key={i} className="kcw-attr">
          <div className="kcw-val"><input className="kcw-in" data-label="" aria-label={`Label ${i + 1}`} placeholder={["Interested", "Not interested"][i] ?? "Another label"} value={l.title} onChange={(e) => set(i, { title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
            <IconButton icon="x" label={`Remove label ${i + 1}`} disabled={rows.length <= 2} onClick={() => onChange(rows.filter((_, n) => n !== i))} /></div>
          <input className="kcw-in" aria-label={`When to use label ${i + 1}`} placeholder="When to use it (optional)" value={l.description ?? ""} onChange={(e) => set(i, { description: e.target.value })} />
        </div>
      ))}
      <div className="kcw-act">
        <button type="button" className="kbtn" data-variant="secondary" data-size="sm" onClick={add}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Add a label</span></button>
        {from.length > 0 && <button ref={ref} type="button" className="kbtn" data-variant="ghost" data-size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><span className="kbtn-label">Use an attribute's options</span></button>}
      </div>
      <Picker open={open} anchorRef={ref} onClose={() => setOpen(false)} label="Attributes with options" placeholder="Search attributes"
        options={crm.objects.flatMap((o) => from.filter((a) => a.objectId === o.id).map((a) => ({ id: a.id, label: a.title, group: o.plural, hint: (a.config.options ?? []).filter((x) => !x.archived).map((x) => x.title).join(", "), lead: <AttrIcon type={a.type} size={16} /> })))}
        onPick={(id) => { const had = new Map(value.map((l) => [l.title.toLowerCase(), l])); onChange((crm.attr(id)?.config.options ?? []).filter((o) => !o.archived).map((o) => had.get(o.title.toLowerCase()) ?? { title: o.title })); }} />
    </div>
  );
}

function FormulaField({ value, onChange, attrs, tokens, placeholder }: { value: string; onChange(v: string): void; attrs: Attribute[]; tokens: TokenOption[]; placeholder?: string }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const add = useRef<HTMLButtonElement>(null), box = useRef<HTMLTextAreaElement>(null), caret = useRef<number | null>(null);
  const checked = useMemo(() => (value.trim() && !value.includes("{{") ? checkFormula(value, attrs, crm.evalCtx()) : null), [value, attrs, crm]);
  const options: PickOption[] = [
    ...attrs.map((a) => ({ id: `{${a.slug}}`, label: a.title, group: "Attributes", lead: <AttrIcon type={a.type} size={16} /> })),
    ...tokens.map((t) => ({ id: `{{${t.token}}}`, label: t.label, group: `From: ${t.group ?? "earlier steps"}` })),
    ...FORMULA_DOCS.map((d) => ({ id: `${d.name}(`, label: d.signature, hint: d.description, group: d.group, keywords: d.name })),
  ];
  const insert = (t: string) => {
    const at = caret.current ?? value.length;
    onChange(value.slice(0, at) + t + value.slice(at));
    window.setTimeout(() => { box.current?.focus(); box.current?.setSelectionRange(at + t.length, at + t.length); }, 0);
  };
  return (
    <div className="kcw-rows">
      <textarea ref={box} className="kcw-in" data-mono="" aria-label="Formula" rows={3} value={value} placeholder={placeholder} spellCheck={false}
        onChange={(e) => { onChange(e.target.value); caret.current = e.target.selectionStart; }} onSelect={(e) => { caret.current = e.currentTarget.selectionStart; }} />
      <div className="kcw-act">
        <button ref={add} type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">Insert</span></button>
        {checked && (checked.ok ? <span className="kcw-note" style={{ alignSelf: "center" }}>It works.</span> : null)}
      </div>
      {checked && !checked.ok && <p className="kcw-f-err">{checked.error}</p>}
      <Picker open={open} anchorRef={add} onClose={() => setOpen(false)} label="Insert into the formula" placeholder="Search attributes and functions" options={options} onPick={insert} />
    </div>
  );
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
function Weekdays({ value, onChange }: { value: number[]; onChange(v: number[]): void }) {
  return (
    <div className="kcw-days" role="group" aria-label="Days">
      {DAYS.map((d, i) => { const on = value.includes(i + 1); return <button key={d} type="button" aria-pressed={on} aria-label={d} onClick={() => onChange(on ? value.filter((x) => x !== i + 1) : [...value, i + 1].sort((a, b) => a - b))}>{d.slice(0, 2)}</button>; })}
    </div>
  );
}

let zoneList: string[] | null = null;
function zones(): string[] {
  if (zoneList) return zoneList;
  const all = (Intl as unknown as { supportedValuesOf?(k: string): string[] }).supportedValuesOf?.("timeZone") ?? ["Europe/London", "Europe/Paris", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Asia/Dubai", "Asia/Singapore", "Australia/Sydney"];
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (zoneList = [...new Set(["Europe/London", here, ...all, "UTC"])].filter(Boolean));
}
const zoneName = (z: string) => { const p = z.split("/"); return p.length > 1 ? `${p[p.length - 1].replace(/_/g, " ")} (${p[0]})` : z; };
