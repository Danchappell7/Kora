/* ============================================================
   KANBO CRM — a workflow from a description: a box at the top of the list
   makes a new draft; one on the canvas changes the draft that's open.
   Nothing is published by either, and the second can be undone.
   ============================================================ */
import { useEffect, useId, useRef, useState } from "react";
import type { Id, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { AiFlag, Button, Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import { aiOff } from "../../data/backend";
import { useCrm } from "../../data/store";
import { byTouch } from "./Picker";

export type Drafted = { name: string; graph: WorkflowGraph; notes: string[]; said: string };
const MOST = 2000;
/** What Kanbo said about a draft it just made, until its page has shown it. */
const waiting = new Map<Id, string[]>();
export const leaveNotes = (id: Id, notes: string[]) => { waiting.set(id, notes); };
export const takeNotes = (id: Id): string[] | null => { const n = waiting.get(id) ?? null; waiting.delete(id); return n; };

function DescribeBox({ label, placeholder, action, current, onDraft, autoFocus, rows = 2 }: { label: string; placeholder: string; action: string; current?: WorkflowGraph; /** resolves once it's in place */ onDraft(d: Drafted): Promise<unknown> | void; autoFocus?: boolean; rows?: number }) {
  const crm = useCrm(), id = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);                                       // stopped, or the box went away: what comes back is let go
  useEffect(() => () => { turn.current++; }, []);
  const go = async () => {
    const said = text.trim();
    if (!said || busy) return;
    const mine = ++turn.current;
    setBusy(true); setError(null);
    try {
      const d = await crm.backend.draftWorkflow({ description: said, ...(current?.first ? { current } : {}) });
      if (turn.current !== mine) return;
      await onDraft({ ...d, notes: d.notes ?? [], said });
      if (turn.current === mine) setText("");
    } catch (e) { if (turn.current === mine) setError(e instanceof Error && e.message ? e.message : "That didn't work. Try again."); } finally { if (turn.current === mine) setBusy(false); }
  };
  const off = aiOff(crm);
  return (
    <div className="kcw-say-box">
      <label className="sr-only" htmlFor={id}>{label}</label>
      <textarea id={id} className="kcw-in" rows={rows} maxLength={MOST} value={text} placeholder={placeholder} autoFocus={autoFocus} disabled={!!off} readOnly={busy} aria-describedby={`${id}n`} aria-invalid={!!error || undefined}
        onChange={(e) => { setText(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }} />
      <div className="kcw-say-foot">
        <p id={`${id}n`} className={error ? "kcw-f-err" : "kcw-note"} role={error ? "alert" : "status"}>{error ?? (off ? `${off} You can build one step by step until then.` : busy ? "Working out the steps. This can take half a minute." : text.length > MOST - 200 ? `${(MOST - text.length).toLocaleString("en-GB")} characters left.` : current ? "It changes the draft only. You can undo it." : "You get a draft to check. Nothing runs until you publish it.")}</p>
        {busy && <Button size="sm" variant="ghost" onClick={() => { turn.current++; setBusy(false); }}>Stop</Button>}
        <Button size="sm" variant="primary" icon="sparkles" loading={busy} disabled={!!off || !text.trim()} onClick={() => void go()}>{action}</Button>
      </div>
    </div>
  );
}

/** At the top of the list. */
export function DescribeNew({ onDraft }: { onDraft(d: Drafted): Promise<unknown> }) {
  return (
    <section className="kcw-say" aria-labelledby="kcw-say-h">
      <h2 id="kcw-say-h"><Icon name="sparkles" size={14} sw={1.75} />Describe what you want done</h2>
      <DescribeBox label="Describe what you want done" action="Draft it" onDraft={onDraft} placeholder="When a deal is won, make a task for its owner to book a kick-off call and tell the team" />
    </section>
  );
}

/** On the canvas: say what should be different. */
export function DescribeChange({ graph, onDraft }: { graph: WorkflowGraph; onDraft(d: Drafted): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null), words = graph.first ? "Change this with words" : "Describe it in words";
  return (
    <div className="kcw-words">
      <button ref={ref} type="button" className="kbtn" data-variant="secondary" data-size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="sparkles" size={14} sw={1.75} /><span className="kbtn-label">{words}</span></button>
      <Popover open={open} anchorRef={ref} onClose={() => setOpen(false)} role="dialog" label={words} align="start" className="kcw-words-pop">
        <DescribeBox label={words} action={graph.first ? "Change it" : "Draft it"} current={graph} rows={4} autoFocus={!byTouch()} onDraft={(d) => { setOpen(false); onDraft(d); }}
          placeholder={graph.first ? "Wait two days before the email, and tell the owner's team if the deal is over £50,000" : "When a deal is won, make a task for its owner and tell the team"} />
      </Popover>
    </div>
  );
}

/** What to check in a draft Kanbo made, above its steps until it's put away. */
export function DraftNotes({ name, notes, onClose }: { name: string; notes: string[]; onClose(): void }) {
  return (
    <div className="kcw-banner kcw-notes" role="status">
      <Icon name="sparkles" size={14} sw={1.75} />
      <div><b>Drafted from your description. Check it before you publish.</b>{notes.length === 1 ? <p>{notes[0]}</p> : notes.length > 1 && <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}</div>
      <AiFlag text={[`A workflow drafted from a description: ${name}`, ...notes].join("\n")} />
      <IconButton icon="x" size="sm" label="Close these notes" onClick={onClose} />
    </div>
  );
}
