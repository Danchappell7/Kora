/* KANBO CRM — a workflow's questions, for whoever runs it by hand: before Run now, on records, and in a test. */
import { useState } from "react";
import type { Attribute, RunField, Value, Workflow } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Sheet } from "../../../components/primitives";
import { ValueField } from "../../kit";
import { byTouch } from "./Picker";
import { questionsOf } from "./questionsOf";

export type Answers = Record<string, Value>;
/** What a run starts with: this workflow's questions, when it's one that asks. */
export const asksOf = (w: Pick<Workflow, "published"> | undefined): RunField[] => (w?.published?.trigger.type === "manual" ? questionsOf(w.published.trigger.config) : []);
const empty = (v: Value | undefined) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
export const missing = (asks: RunField[], a: Answers): RunField[] => asks.filter((q) => q.required && q.type !== "checkbox" && empty(a[q.id]));
export const cleaned = (asks: RunField[], a: Answers): Answers => Object.fromEntries(asks.flatMap((q) => (q.type === "checkbox" ? [[q.id, a[q.id] === true]] : empty(a[q.id]) ? [] : [[q.id, a[q.id]]])));

/** a question, as the attribute that would hold its answer: it gets that attribute's own control */
const asAttr = (q: RunField, position: number): Attribute => ({
  id: q.id, workspaceId: "", objectId: null, listId: null, slug: q.id, title: q.label.trim() || `Question ${position + 1}`, description: "", type: q.type,
  config: { options: (q.options ?? []).filter((o) => o.title.trim()).map((o) => ({ id: o.id, title: o.title, color: "grey" as const, archived: false, position: 0 })) } as unknown as Attribute["config"], multi: false, required: !!q.required && q.type !== "checkbox", unique: false, system: false, archived: false, defaultValue: null, position,
});
export function AnswerFields({ asks, value, onChange, tried, onInvalid, focus }: { /** the first question has the cursor when they open */ focus?: boolean; asks: RunField[]; value: Answers; onChange(a: Answers): void; /** Run was pressed: say what's missing */ tried?: boolean; onInvalid?(id: string, bad: boolean): void }) {
  const need = new Set(tried ? missing(asks, value).map((q) => q.id) : []);
  return (
    <div className="kcw-asks">
      {asks.map((q, i) => (
        <ValueField key={q.id} attr={asAttr(q, i)} value={value[q.id] ?? null} layout="stack" autoFocus={!!focus && i === 0 && !byTouch()} error={need.has(q.id) ? "This needs an answer." : null} onInvalid={(m) => onInvalid?.(q.id, !!m)}
          onChange={(v) => { const next = { ...value }; if (v === null || v === undefined) delete next[q.id]; else next[q.id] = v; onChange(next); }} />
      ))}
    </div>
  );
}

/** Run now, for one that asks something first. */
export function AskSheet({ wf, onClose, onRun }: { wf: Workflow; onClose(): void; /** says whether it started */ onRun(a: Answers): Promise<boolean> }) {
  const asks = asksOf(wf);
  const [a, setA] = useState<Answers>({}), [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [bad, setBad] = useState<string[]>([]);
  const run = async () => {
    setTried(true);
    if (missing(asks, a).length || bad.length) return;
    setBusy(true);
    if (await onRun(cleaned(asks, a))) onClose(); else setBusy(false);
  };
  return (
    <Sheet open onClose={onClose} label={`Run ${wf.name}`} title={`Run ${wf.name}`} width={440}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" icon="play" loading={busy} onClick={() => void run()}>Run</Button></>}>
      <form className="kcw-dialog" onSubmit={(e) => { e.preventDefault(); void run(); }}><AnswerFields focus asks={asks} value={a} onChange={setA} tried={tried} onInvalid={(id, x) => setBad((was) => (x ? [...new Set([...was, id])] : was.filter((y) => y !== id)))} /></form>
    </Sheet>
  );
}
