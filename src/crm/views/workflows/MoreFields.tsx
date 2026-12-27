/* ============================================================
   KANBO CRM — the settings that are lists of their own: the choices
   somebody is asked to pick from, the questions asked before a workflow
   is run by hand, a due date counted from the record's own date, a kind
   of activity, and the headers of a web request.
   ============================================================ */
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { ActivityKind, Attribute, RunField, TaskProject, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { Icon, IconButton, Segmented, Toggle } from "../../../components/primitives";
import type { IconName } from "../../../data/types";
import { useCrm, useSide } from "../../data/store";
import { AnyIcon, AttrIcon, ObjectIcon } from "../../kit";
import { go } from "../../router";
import type { TokenOption } from "../../../../supabase/functions/_shared/crm/workflow";
import { nameKindField } from "./catalog";
import { newBlockId } from "./graph";
import { PickField } from "./Picker";

const newId = (p: string) => newBlockId().replace(/^b/, p);
const MoreButton = ({ onClick, children, disabled }: { onClick(): void; children: ReactNode; disabled?: boolean }) => <button type="button" className="kbtn" data-variant="secondary" data-size="sm" disabled={disabled} onClick={onClick}><Icon name="plus" size={14} sw={1.75} /><span className="kbtn-label">{children}</span></button>;
/** the box just added, to type in */
const focusLast = (box: HTMLElement | null, sel: string) => window.setTimeout(() => { const all = box?.querySelectorAll<HTMLElement>(sel); all?.[all.length - 1]?.focus(); }, 30);
const swap = <T,>(all: T[], i: number): T[] => { const n = [...all]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; };

/* ---------- the choices of an approval: each one is a path ---------- */
export interface Choice { id: string; label: string }
export function Choices({ value, onChange }: { value: Choice[]; onChange(v: Choice[]): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [fresh] = useState<Choice[]>(() => [{ id: "yes", label: "" }, { id: "no", label: "" }]);
  const rows = value.length ? value : fresh;
  const add = () => { if (rows.length >= 10) return; onChange([...rows, { id: newId("c"), label: "" }]); focusLast(box.current, "input"); };
  return (
    <div className="kcw-rows" ref={box}>
      {rows.map((c, i) => (
        <div key={c.id} className="kcw-val">
          <input className="kcw-in" aria-label={`Answer ${i + 1}`} placeholder={["Approve", "Decline"][i] ?? "Another answer"} maxLength={60} value={c.label} onChange={(e) => onChange(rows.map((r) => (r.id === c.id ? { ...r, label: e.target.value } : r)))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          <IconButton icon="x" label={`Remove ${c.label || `answer ${i + 1}`}`} disabled={rows.length <= 2} onClick={() => onChange(rows.filter((r) => r.id !== c.id))} />
        </div>
      ))}
      <div><MoreButton disabled={rows.length >= 10} onClick={add}>Add an answer</MoreButton></div>
    </div>
  );
}

/* ---------- questions asked when it's run by hand ---------- */
export const QUESTION_TYPES: { id: RunField["type"]; label: string; icon: Attribute["type"] }[] = [
  { id: "text", label: "Text", icon: "text" }, { id: "number", label: "Number", icon: "number" }, { id: "date", label: "Date", icon: "date" }, { id: "checkbox", label: "Tick box", icon: "checkbox" }, { id: "select", label: "Choice", icon: "select" }, { id: "user", label: "Teammate", icon: "user" },
];
export function Questions({ value, onChange }: { value: RunField[]; onChange(v: RunField[]): void }) {
  const box = useRef<HTMLDivElement>(null);
  const set = (id: string, patch: Partial<RunField>) => onChange(value.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  const add = () => { onChange([...value, { id: newId("q"), label: "", type: "text" }]); focusLast(box.current, "[data-question]"); };
  return (
    <div className="kcw-rows" ref={box}>
      {value.map((q, i) => (
        <div key={q.id} className="kcw-attr">
          <div className="kcw-attr-head"><span>Question {i + 1}</span>
            {i > 0 && <IconButton icon="arrowLeft" className="kcw-up" size="sm" label={`Move question ${i + 1} up`} onClick={() => onChange(swap(value, i))} />}
            <IconButton icon="x" size="sm" label={`Remove ${q.label || `question ${i + 1}`}`} onClick={() => onChange(value.filter((x) => x.id !== q.id))} /></div>
          <input className="kcw-in" data-question="" aria-label={`Question ${i + 1}`} placeholder="What do you want to ask?" maxLength={120} value={q.label} onChange={(e) => set(q.id, { label: e.target.value })} />
          <PickField label={`Kind of answer to question ${i + 1}`} shown={QUESTION_TYPES.find((t) => t.id === q.type)?.label} icon={<AttrIcon type={QUESTION_TYPES.find((t) => t.id === q.type)?.icon ?? "text"} size={14} />} prompt="Text"
            options={QUESTION_TYPES.map((t) => ({ id: t.id, label: t.label, on: t.id === q.type, lead: <AttrIcon type={t.icon} size={16} /> }))} onPick={(t) => set(q.id, { type: t as RunField["type"], options: t === "select" ? q.options ?? [{ id: newId("o"), title: "" }, { id: newId("o"), title: "" }] : undefined, ...(t === "checkbox" ? { required: undefined } : {}) })} />
          {q.type === "select" && <Options value={q.options ?? []} onChange={(options) => set(q.id, { options })} />}
          {q.type !== "checkbox" && <Toggle checked={!!q.required} label="Needs an answer" onChange={(v) => set(q.id, { required: v || undefined })} />}
        </div>
      ))}
      <div><MoreButton disabled={value.length >= 10} onClick={add}>Add a question</MoreButton></div>
    </div>
  );
}
function Options({ value, onChange }: { value: { id: string; title: string }[]; onChange(v: { id: string; title: string }[]): void }) {
  const box = useRef<HTMLDivElement>(null);
  const add = () => { onChange([...value, { id: newId("o"), title: "" }]); focusLast(box.current, "input"); };
  return (
    <div className="kcw-rows" ref={box}>
      {value.map((o, i) => (
        <div key={o.id} className="kcw-val">
          <input className="kcw-in" aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} maxLength={80} value={o.title} onChange={(e) => onChange(value.map((x) => (x.id === o.id ? { ...x, title: e.target.value } : x)))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          <IconButton icon="x" label={`Remove ${o.title || `option ${i + 1}`}`} disabled={value.length <= 1} onClick={() => onChange(value.filter((x) => x.id !== o.id))} />
        </div>
      ))}
      <div><MoreButton disabled={value.length >= 50} onClick={add}>Add an option</MoreButton></div>
    </div>
  );
}

/* ---------- a due date counted from a date on the record ---------- */
export interface DueFrom { attributeId: string; days: number }
export function DueFromField({ value, onChange, attrs, label }: { value: DueFrom | undefined; onChange(v: DueFrom | undefined): void; attrs: Attribute[]; label: string }) {
  const dates = attrs.filter((a) => a.type === "date" || a.type === "timestamp"), a = attrs.find((x) => x.id === value?.attributeId);
  const [text, setText] = useState<string | null>(null);
  const [side, setSide] = useState<"before" | "after">("after"), dir = value?.days ? (value.days < 0 ? "before" : "after") : side;     // (0 days is neither)
  if (!dates.length && !value) return <p className="kcw-note">There are no dates on this kind of record to count from.</p>;
  const days = Math.abs(value?.days ?? 0);
  const put = (n: number, d = dir) => { if (value) onChange({ ...value, days: d === "before" && n ? -n : n }); };
  return (
    <div className="kcw-rows">
      <div className="kcw-val">
        <div><PickField label={label} shown={a?.title ?? (value ? "A date that was deleted" : "")} icon={a && <AttrIcon type={a.type} size={14} />} prompt="Choose a date on the record" options={dates.map((x) => ({ id: x.id, label: x.title, on: x.id === value?.attributeId, lead: <AttrIcon type={x.type} size={16} /> }))} onPick={(id) => onChange({ attributeId: id, days: value?.days ?? 0 })} /></div>
        {value && <IconButton icon="x" size="md" label={`Clear ${label.toLowerCase()}`} onClick={() => onChange(undefined)} />}
      </div>
      {value && (
        <div className="kcw-days-from">
          <input className="kcw-in" type="text" inputMode="numeric" aria-label="Days" value={text !== null && Number(text || 0) === days ? text : String(days)} onChange={(e) => { const t = e.target.value.replace(/[^\d]/g, "").slice(0, 4); setText(t); put(Number(t || 0)); }} onBlur={() => setText(null)} />
          <span>{days === 1 ? "day" : "days"}</span>
          <Segmented options={[{ value: "before", label: "Before" }, { value: "after", label: "After" }]} value={dir} onChange={(v) => { setSide(v); put(days, v); }} ariaLabel="Before or after" />
        </div>
      )}
    </div>
  );
}

/* ---------- which of Kanbo's projects a task goes in ---------- */
const useProjects = (on = true) => useSide<TaskProject[]>(on ? "task-projects" : "task-projects:none", (b) => (on ? b.taskProjects() : Promise.resolve([])));
/** The projects this person can add tasks to, once they're read, with their names known to every card; null until then, or when no step of these names one. */
export function useProjectNames(...graphs: (WorkflowGraph | null | undefined)[]): TaskProject[] | null {
  const on = graphs.some((g) => Object.values(g?.blocks ?? {}).some((b) => !!b.config.projectId)), { data } = useProjects(on);
  return useMemo(() => { if (!on || !data) return null; for (const p of data) nameKindField(p.id, p.name); return data; }, [on, data]);
}
export const NO_PROJECT = "A project you can't add tasks to";
export function ProjectName({ id }: { id: string }) { const { data } = useProjects(); return <>{data ? data.find((p) => p.id === id)?.name ?? NO_PROJECT : "…"}</>; }
export function ProjectField({ value, onChange, label }: { value: string; onChange(v: string | undefined): void; label: string }) {
  const side = useProjects(), all = side.data ?? [], p = all.find((x) => x.id === value);
  if (side.state === "error" && !side.data) return <p className="kcw-bad" data-tone="signal" role="alert">Kanbo's projects didn't load. <button type="button" className="kcw-link" onClick={side.reload}>Try again</button></p>;
  return (
    <div className="kcw-val">
      <div><PickField label={label} disabled={!side.data} shown={p?.name ?? (value && side.data ? NO_PROJECT : "")} icon={p && <AnyIcon name={p.emoji || "folder"} size={16} />} prompt={side.data ? "The CRM's tasks" : "Loading the projects…"}
        options={all.map((x) => ({ id: x.id, label: x.name, on: x.id === value, lead: <AnyIcon name={x.emoji || "folder"} size={18} /> }))} onPick={onChange} empty="There are no other projects you can add tasks to. Make one in Kanbo first." /></div>
      {value && <IconButton icon="x" size="md" label={`Clear ${label.toLowerCase()}`} onClick={() => onChange(undefined)} />}
    </div>
  );
}

/* ---------- which kind of activity ---------- */
export const useKinds = (on = true) => useSide<ActivityKind[]>(on ? "activity-kinds" : "activity-kinds:none", (b) => (on ? b.activityKinds() : Promise.resolve([])));
/** The kinds, once they're read, with their names known to every card and line; null until then, or when the workflow starts another way. */
export function useKindNames(on: boolean): ActivityKind[] | null {
  const { data } = useKinds(on);
  return useMemo(() => { if (!on || !data) return null; for (const k of data) { nameKindField(k.id, k.name); for (const a of k.attributes) nameKindField(a.id, a.title); } return data; }, [on, data]);
}
export const byActivity = (g: WorkflowGraph | null | undefined): boolean => g?.trigger.type === "activity_logged";
/** What a logged activity's own fields give later steps: every kind's, or the chosen one's. */
export function useKindTokens(config: Record<string, unknown> | null): TokenOption[] {
  const side = useKinds(!!config);
  const only = config?.kindId;
  return useMemo(() => (side.data ?? []).filter((k) => (only ? k.id === only : !k.archived)).flatMap((k) => { nameKindField(k.id, k.name); return k.attributes.map((a): TokenOption => {
    nameKindField(a.id, a.title);
    return { token: `activity.values.${a.id}`, label: `${k.name} › ${a.title}`, group: "Activity", kind: a.type === "number" ? "number" : a.type === "date" ? "date" : a.type === "checkbox" ? "boolean" : "text" };
  }); }), [side.data, only]);
}
export function KindField({ value, onChange, label }: { value: string; onChange(v: string | undefined): void; label: string }) {
  const crm = useCrm(), side = useKinds(), kinds = side.data ?? [], k = kinds.find((x) => x.id === value);
  if (side.state === "error" && !side.data) return <p className="kcw-bad" data-tone="signal" role="alert">The kinds didn't load. <button type="button" className="kcw-link" onClick={side.reload}>Try again</button></p>;
  if (side.data && !value && kinds.every((x) => x.archived)) return <p className="kcw-note">You haven't made any kinds yet, so it starts for them all. {crm.isAdmin ? <button type="button" className="kcw-link" onClick={() => go({ page: "settings", section: "objects" })}>Add one in settings</button> : "An admin can add them in settings."}</p>;
  return (
    <div className="kcw-val">
      <div><PickField label={label} disabled={!side.data} shown={k?.name ?? (value && side.data ? "A kind that was deleted" : "")} icon={k && <ObjectIcon icon={k.icon as IconName} color={k.color} size={18} />} prompt={side.data ? "Any kind" : "Loading the kinds…"}
        options={kinds.filter((x) => !x.archived || x.id === value).map((x) => ({ id: x.id, label: x.name, on: x.id === value, hint: x.attributes.map((y) => y.title).join(", ") || undefined, lead: <ObjectIcon icon={x.icon as IconName} color={x.color} size={20} /> }))} onPick={onChange} /></div>
      {value && <IconButton icon="x" size="md" label={`Clear ${label.toLowerCase()}`} onClick={() => onChange(undefined)} />}
    </div>
  );
}
