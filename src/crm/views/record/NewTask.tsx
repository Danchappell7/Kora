/* ============================================================
   KANBO CRM: a new task, from anywhere (T). Type a date in the title
   ("Send the pricing tomorrow") or pick one. It's a Kanbo task, so it's
   in My tasks for whoever it's for.
   ============================================================ */
import { useMemo, useRef, useState } from "react";
import type { Id, IsoDate, TaskRecurrence } from "../../../../supabase/functions/_shared/crm/types";
import { Button, DateChip, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { Menu } from "../../kit";
import { go } from "../../router";
import { isoDay } from "./dates";
import { onEscape } from "./activity";
import { poke, sayError } from "./around";
import { AssigneeButton, isSend, LinkedRecords, MOD_ENTER } from "./bits";
import { OpenToTeam } from "./tasks";
import { readRepeatingTask, repeats, REPEATS, repeatWords } from "./taskRepeat";

export interface NewTaskProps { recordIds: Id[]; title?: string; onClose(): void }

export function NewTask({ recordIds, title = "", onClose }: NewTaskProps): JSX.Element {
  const crm = useCrm();
  const toast = useToast();
  const [text, setText] = useState(title);
  const [due, setDue] = useState<IsoDate | null | undefined>(undefined);
  const [who, setWho] = useState<Id | null | undefined>(undefined);
  const [often, setOften] = useState<TaskRecurrence | undefined>(undefined);
  const [about, setAbout] = useState<Id[]>(recordIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const team = useMemo(() => crm.members.filter((m) => m.role !== "guest"), [crm.members]);
  const read = useMemo(() => readRepeatingTask(text, { today: new Date(), members: team }), [text, team]);
  // what's picked wins over what's typed
  const dueDate = due !== undefined ? due : read.dueDate;
  const recurrence = !dueDate ? "none" : often ?? read.recurrence;
  const assigneeId = who !== undefined ? who : read.assigneeId ?? crm.me.id;
  const words = [read.title, ...read.mentions.map((m) => `@${m}`)].join(" ").trim();
  // a date picked by hand: the words that looked like one are part of the title after all
  const name = due !== undefined && read.dueDate ? text.trim() : words;
  const save = async () => {
    if (busy) return;
    if (!name) { setError("Say what needs doing."); input.current?.focus(); return; }
    setBusy(true); setError(null);
    try {
      const made = await crm.backend.saveTask({ title: name, dueDate, assigneeId, recordIds: about, ...(repeats(recurrence) ? { recurrence } : {}) });
      poke("tasks", about);
      toast.action("Task added", "See the task", () => go({ page: "tasks", id: made.id }));
      onClose();
    } catch (e) { setBusy(false); setError(sayError(e)); }
  };
  return (
    <Sheet open onClose={onClose} label="New task" title="New task" width={520} initialFocus={input} footer={<><span className="kcr-quiet">Shows in My tasks too</span><span className="kcr-grow" /><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} kbd={MOD_ENTER} onClick={() => void save()}>Add task</Button></>}>
      <form className="kcr-form" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (isSend(e)) { e.preventDefault(); void save(); } else onEscape(e, onClose); }}>
        <input ref={input} className="kfield" data-size="lg" value={text} placeholder="What needs doing? Try “Send the pricing tomorrow”" aria-label="Task" aria-invalid={!!error || undefined} aria-describedby={error ? "kcr-newtask-e" : undefined} maxLength={300} onChange={(e) => { setText(e.target.value); setError(null); }} />
        {error && <p id="kcr-newtask-e" className="kcr-err" role="alert">{error}</p>}
        <div className="kcr-prop"><span className="kcr-prop-l">Due</span><DateChip value={dueDate ?? undefined} label="Due date" placeholder="No date" size="md" onChange={(d) => setDue(d ?? null)} /></div>
        <div className="kcr-prop"><span className="kcr-prop-l">Repeat</span><RepeatButton value={recurrence} onChange={(r) => { setOften(r); if (repeats(r) && !dueDate) setDue(isoDay(new Date())); }} /></div>
        <div className="kcr-prop"><span className="kcr-prop-l">For</span><AssigneeButton id={assigneeId} onChange={setWho} /></div>
        <div className="kcr-prop"><span className="kcr-prop-l">About</span><LinkedRecords ids={about} onChange={setAbout} label="This task is about" /></div>
        <OpenToTeam ids={about} />
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default NewTask;

function RepeatButton({ value, onChange }: { value: TaskRecurrence; onChange(r: TaskRecurrence): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button" className="kcr-pick" data-empty={!repeats(value) || undefined} aria-haspopup="menu" aria-expanded={open} aria-label={`Repeat: ${repeatWords(value)}`} onClick={() => setOpen(true)}><Icon name="refresh" size={14} sw={1.75} /><span>{repeatWords(value)}</span></button>
      <Menu anchorRef={ref} open={open} onClose={() => setOpen(false)} label="Repeat" items={REPEATS.map((r) => ({ id: r.value, label: r.label, checked: r.value === value, onSelect: () => onChange(r.value) }))} />
    </>
  );
}
