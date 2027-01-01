/* ============================================================
   KANBO CRM: tasks. They are Kanbo's own (public.tasks, in the
   workspace's "CRM tasks" project), so they're in My tasks too. One
   line to add ("Send the pricing @acme tomorrow"), a tick to finish,
   dates in words, who it's for, and what it's about.
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import type { CrmRecord, CrmTask, Id, IsoDate, TaskRecurrence } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, StatusGlyph, DateChip } from "../../../components/primitives";
import { markJustCompleted } from "../../../components/primitives/celebrate";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecordNames } from "../../data/store";
import { MemberChip, Menu, RecordChip, Skeleton } from "../../kit";
import { openTaskInKanbo } from "../../shell/leave";
import { poke, useAround, useDeleteWithUndo, useQuickSave, useWithoutGone, type Side } from "./around";
import { AssigneeButton, Fail, LinkedRecords, useAnyObjects } from "./bits";
import { daysFrom, isoDay, plural } from "./dates";
import { closeName, bareName } from "./duplicates";
import { mentionAt } from "./quickAdd";
import { useWithoutBulkGone } from "./taskBulk";
import { readRepeatingTask, repeats, REPEATS, repeatWords } from "./taskRepeat";
import { ONE_PANE } from "../../../lib/breakpoints";

/** What a task's row can change. */
export type TaskPatch = Partial<Pick<CrmTask, "title" | "done" | "dueDate" | "assigneeId" | "recordIds" | "recurrence">>;

export interface NewTaskWords { title: string; dueDate: IsoDate | null; assigneeId: Id | null; recordIds: Id[]; recurrence?: TaskRecurrence }

export function useTaskActions(side: Pick<Side<CrmTask[]>, "set" | "reload">) {
  const crm = useCrm();
  const save = useQuickSave();
  const remove = useDeleteWithUndo();
  const patch = useCallback((t: CrmTask, p: TaskPatch) => {
    if (p.done) markJustCompleted(t.id);
    const next: CrmTask = { ...t, ...p, ...(p.done === undefined ? {} : { completedAt: p.done ? isoDay(new Date()) : null }) };
    return save(side, (l) => l.map((x) => (x.id === t.id ? next : x)), () => crm.backend.saveTask({ id: t.id, ...p }), (l, s) => l.map((x) => (x.id === t.id ? s : x)))
      // ticked off, one that repeats has made its next: fetch it (and let it go again if the tick was a slip)
      .then((s) => { if (s && p.done !== undefined && repeats(s.recurrence)) poke("tasks", []); return s; });
  }, [crm, save, side]);
  const add = useCallback((t: NewTaskWords) => {
    const temp: CrmTask = { id: `new-${Date.now()}`, ...t, done: false, createdBy: crm.me.id, createdAt: new Date().toISOString(), completedAt: null, projectId: "" };
    return save(side, (l) => [temp, ...l], () => crm.backend.saveTask(t), (l, s) => [s, ...l.filter((x) => x.id !== temp.id && x.id !== s.id)]);
  }, [crm, save, side]);
  const drop = useCallback((t: CrmTask) => remove({ id: t.id, message: "Task deleted", commit: () => crm.backend.deleteTask(t.id), left: ["task", t.id], done: () => poke("tasks", t.recordIds) }), [crm, remove]);
  return { patch, add, drop };
}

/* ---------------- keeping your place ---------------- */
/** Where the keyboard goes when what it was on leaves (a task ticked off or deleted, the bar for several once it's used): to the next
    task's tick box, else the one before, else the box that adds one. And what was done, for a screen reader (show `said`). */
export function useKeepPlace(ref: RefObject<HTMLElement>) {
  const [said, setSaid] = useState("");
  const left = useRef<{ from: Element | null; gone: Set<string>; to: string[] } | null>(null);
  /** Called as it happens. `stay`: these tasks are still in the list after it. */
  const leaving = useCallback((ids: Id[], words?: string, stay = false) => {
    if (words) setSaid(words);
    const all = [...(ref.current?.querySelectorAll<HTMLElement>(".kcr-task") ?? [])], gone = new Set(ids.map((id) => `task-${id}`)), it = all.find((r) => gone.has(r.id));
    if (!it) return;
    // (finished ones are on their way out of the list themselves, unless that's where this was)
    const rows = all.filter((r) => r === it || it.hasAttribute("data-done") || !r.hasAttribute("data-done")).map((r) => r.id), at = rows.indexOf(it.id);
    left.current = { from: document.activeElement, gone, to: [...(stay ? [rows[at]!] : []), ...[...rows.slice(at + 1), ...rows.slice(0, at).reverse()].filter((r) => !gone.has(r))] };
  }, [ref]);
  useEffect(() => {
    const l = left.current, on = document.activeElement;
    if (!l) return;
    if (on && on !== document.body) {
      // still where it was, or gone somewhere else by themselves
      if (on !== l.from && !l.gone.has(on.closest(".kcr-task")?.id ?? "")) left.current = null;
      return;
    }
    if (!l.from || l.from === document.body || l.from.isConnected) return;
    left.current = null;
    const row = l.to.map((id) => document.getElementById(id)).find((x) => !!x);
    // (on a phone, going to the box would bring the keyboard up)
    const to = row ? [...row.querySelectorAll<HTMLElement>("button")].find((b) => !b.closest(".kcr-task-pick")) : window.matchMedia?.("(pointer: coarse)")?.matches ? null : ref.current?.querySelector<HTMLElement>(".kcr-quickadd-in, .kcr-fold");
    to?.focus();
  });
  return { said: <p className="sr-only" role="status">{said}</p>, leaving, /** a change to a task, with the place kept if it was ticked */ ticking: (t: CrmTask, p: TaskPatch) => { if (p.done !== undefined) leaving([t.id], p.done ? `Done: ${t.title}` : `Back on the list: ${t.title}`); } };
}

/* ---------------- a row ---------------- */
// a phone has room for one record beside a task, and "+1" for the rest
const narrow = () => (typeof window !== "undefined" ? window.matchMedia?.(ONE_PANE) : undefined);
const isNarrow = () => narrow()?.matches ?? false;
const onNarrow = (cb: () => void) => { const m = narrow(); m?.addEventListener?.("change", cb); return () => m?.removeEventListener?.("change", cb); };
export function TaskRow({ task: t, onPatch, onDelete, hideRecord, compact, found, pick }: { task: CrmTask; onPatch(p: TaskPatch): void; onDelete(): void; /** the record whose page this is */ hideRecord?: Id; compact?: boolean; /** the one that was asked for */ found?: boolean; /** several can be ticked and changed together */ pick?: { on: boolean; set(on: boolean, range: boolean): void } }) {
  const phone = useSyncExternalStore(onNarrow, isNarrow, () => false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const saving = t.id.startsWith("new-");
  const others = hideRecord ? t.recordIds.filter((r) => r !== hideRecord) : t.recordIds;
  const save = (v: string) => { setEditing(false); const title = v.trim(); if (title && title !== t.title) onPatch({ title }); };
  return (
    <li className="kcr-task" id={`task-${t.id}`} data-focus={found || undefined} data-done={t.done || undefined} data-compact={compact || undefined} aria-busy={saving || undefined} data-picked={pick?.on || undefined}>
      {pick && !saving && (
        <label className="kcr-task-pick">
          <input type="checkbox" checked={pick.on} aria-label={`Select ${t.title}`} onChange={() => { /* the click says whether Shift was down */ }} onClick={(e) => pick.set(e.currentTarget.checked, e.shiftKey)} />
        </label>
      )}
      <StatusGlyph status={t.done ? "done" : "todo"} label={t.title} celebrateKey={t.id} readOnly={saving} onToggle={() => onPatch({ done: !t.done })} />
      {editing
        ? <input className="kcr-task-in" data-focus-ring="none" autoFocus defaultValue={t.title} aria-label="Task" maxLength={200} onFocus={(e) => e.target.select()} onBlur={(e) => save(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = t.title; e.currentTarget.blur(); } }} />
        : <button type="button" className="kcr-task-t" onClick={() => setEditing(true)} disabled={saving} title={t.title}>{t.title}</button>}
      <span className="kcr-task-about">
        <LinkedRecords ids={others} label="About" placeholder={hideRecord ? "Link another" : "Link a record"} max={compact || phone ? 1 : 2} readOnly={saving} onChange={(ids) => onPatch({ recordIds: hideRecord ? [hideRecord, ...ids.filter((i) => i !== hideRecord)] : ids })} />
      </span>
      <span className="kcr-task-end">
        {repeats(t.recurrence) && <span className="kcr-task-rep" role="img" aria-label={repeatWords(t.recurrence)} title={`${repeatWords(t.recurrence)}. Ticking it off makes the next one.`}><Icon name="refresh" size={12} sw={1.9} /></span>}
        <DateChip value={t.dueDate ?? undefined} label={`Due date of ${t.title}`} placeholder="No date" status={t.done ? "done" : "todo"} readOnly={saving} onChange={(d) => onPatch({ dueDate: d ?? null })} />
        <AssigneeButton id={t.assigneeId} nameless readOnly={saving} onChange={(assigneeId) => onPatch({ assigneeId })} />
        <IconButton ref={more} icon="more" size="sm" label={`More for ${t.title}`} disabled={saving} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      </span>
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} align="end" label="Task" items={[
        { id: "edit", label: "Rename", icon: "pen", onSelect: () => setEditing(true) },
        { id: "repeat", label: "Repeat", icon: "refresh", hint: repeats(t.recurrence) ? repeatWords(t.recurrence) : undefined, sub: REPEATS.map((r) => ({ id: r.value, label: r.label, checked: r.value === (t.recurrence ?? "none"),
          // (it needs a day to repeat from)
          onSelect: () => onPatch({ recurrence: r.value, ...(r.value !== "none" && !t.dueDate ? { dueDate: isoDay(new Date()) } : {}) }) })) },
        { id: "open", label: "Open in Kanbo", icon: "arrowUpRight", hint: "comments, subtasks", onSelect: () => openTaskInKanbo(t.id) },
        { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: onDelete },
      ]} />
    </li>
  );
}

/* ---------------- who can read it ---------------- */
/** A task is the whole team's to read, even one about a record that isn't: said while it's being written. */
export function OpenToTeam({ ids }: { ids: Id[] }) {
  const crm = useCrm();
  const about = useRecordNames(ids);
  if (!ids.some((id) => crm.object(about.get(id)?.objectId ?? "")?.access.workspace === 0)) return null;
  return <p className="kcr-quiet kcr-shutout" role="note"><Icon name="users" size={12} sw={2} />Everyone on the team can read this task.</p>;
}

/* ---------------- one line to add ---------------- */
type Choice = { kind: "member"; id: Id; name: string } | { kind: "record"; record: CrmRecord };

export function QuickAddTask({ onAdd, recordId, autoFocus, placeholder = "Add a task. Try “Send the pricing @acme tomorrow”" }: {
  onAdd(t: NewTaskWords): Promise<unknown>; recordId?: Id; autoFocus?: boolean; placeholder?: string;
}) {
  const crm = useCrm();
  const toast = useToast();
  const objects = useAnyObjects();
  const id = useId();
  const [text, setText] = useState("");
  const [people, setPeople] = useState<Id | null>(null);
  const [records, setRecords] = useState<CrmRecord[]>([]);
  const [at, setAt] = useState<{ from: number; query: string; active: number } | null>(null);
  const [found, setFound] = useState<{ q: string; list: CrmRecord[] }>({ q: "", list: [] });
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const team = useMemo(() => crm.members.filter((m) => m.role !== "guest").map((m) => ({ id: m.id, name: m.name })), [crm.members]);
  const read = useMemo(() => readRepeatingTask(text, { today: new Date(), members: team }), [text, team]);
  const q = at?.query.trim() ?? "";
  useEffect(() => {
    if (q.length < 1) return;
    let live = true;
    const t = window.setTimeout(() => { crm.backend.search(q, { objectIds: objects, limit: 6 }).then((list) => { if (live) setFound({ q, list }); }, () => { if (live) setFound({ q, list: [] }); }); }, 140);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, crm, objects]);
  const choices: Choice[] = !at ? [] : [
    ...team.filter((m) => !q || m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q.toLowerCase()))).slice(0, q ? 3 : 5).map((m): Choice => ({ kind: "member", ...m })),
    ...(q && found.q && q.toLowerCase().startsWith(found.q.toLowerCase().slice(0, 1)) ? found.list.filter((r) => !records.some((x) => x.id === r.id) && r.id !== recordId).map((record): Choice => ({ kind: "record", record })) : []),
  ];
  const assignee = people ?? read.assigneeId;
  const aboutIds = useMemo(() => [...(recordId ? [recordId] : []), ...records.map((r) => r.id)], [recordId, records]);

  const look = () => {
    const el = ref.current;
    const m = el ? mentionAt(el.value, el.selectionStart ?? el.value.length) : null;
    setAt((was) => (m ? { ...m, active: was?.query === m.query ? was.active : 0 } : null));
  };
  // the cursor is put back before the next letter typed, not a moment after, or the first few land the wrong way round
  const caretTo = useRef<number | null>(null);
  useLayoutEffect(() => { const n = caretTo.current; if (n === null) return; caretTo.current = null; ref.current?.focus(); ref.current?.setSelectionRange(n, n); });
  const pick = (c: Choice) => {
    if (!at) return;
    const before = text.slice(0, at.from), after = text.slice(at.from + 1 + at.query.length).replace(/^ /, "");
    caretTo.current = before.length;
    setText(before + after);
    if (c.kind === "member") setPeople(c.id); else setRecords((r) => [...r, c.record]);
    setAt(null);
  };
  const submit = async () => {
    if (busy) return;
    if (!read.title) { if (text.trim()) toast.error("Say what needs doing first."); return; }
    setBusy(true);
    // "@acme" typed straight through: look it up now, and take it only when there's no doubt
    const linked = [...records], missed: string[] = [];
    try {
      for (const word of read.mentions) {
        const list = await crm.backend.search(word, { objectIds: objects, limit: 5 }).catch(() => [] as CrmRecord[]);
        const sure = list.filter((r) => closeName(r.name, word) === "same" || bareName(r.name).split(" ").includes(word.toLowerCase()));
        const one = sure.length === 1 ? sure[0] : list.length === 1 ? list[0] : sure.find((r) => closeName(r.name, word) === "same");
        if (one) linked.push(one); else missed.push(word);
      }
      const typed = text;
      const task = { title: missed.length ? `${read.title} ${missed.map((m) => `@${m}`).join(" ")}` : read.title, dueDate: read.dueDate, ...(repeats(read.recurrence) ? { recurrence: read.recurrence } : {}), assigneeId: assignee ?? crm.me.id, recordIds: [...new Set([...(recordId ? [recordId] : []), ...linked.map((r) => r.id)])] };
      setText(""); setPeople(null); setRecords([]); setAt(null);
      setBusy(false); // it's on the list already: the next one needn't wait for this one to save
      const ok = await onAdd(task);
      if (ok === undefined) { setText((t) => t || typed); setPeople(people); setRecords(records); }
      else if (missed.length) toast.toast(`Couldn't tell which record “${missed[0]}” is, so it's in the task's name. Use + to link it.`);
    } finally { setBusy(false); ref.current?.focus(); }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (at && choices.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt({ ...at, active: (at.active + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length }); return; }
      if (e.key === "Tab" || (e.key === "Enter" && at.query)) { e.preventDefault(); pick(choices[Math.min(at.active, choices.length - 1)]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAt(null); return; }
    }
    if (e.key === "Enter") { e.preventDefault(); void submit(); }
    else if (e.key === "Escape" && text) { e.preventDefault(); e.stopPropagation(); setText(""); setRecords([]); setPeople(null); }
    else if (e.key === "Backspace" && !text) { if (records.length) setRecords(records.slice(0, -1)); else setPeople(null); }
  };
  const said = !!text.trim() && (read.dueLabel || assignee || read.mentions.length);
  return (
    <div className="kcr-quickadd">
      <div className="kcr-quickadd-row">
        <Icon name="plus" size={16} sw={1.9} />
        {records.map((r) => <RecordChip key={r.id} id={r.id} record={r} onRemove={() => setRecords((l) => l.filter((x) => x.id !== r.id))} />)}
        <input ref={ref} className="kcr-quickadd-in" data-focus-ring="none" value={text} placeholder={placeholder} aria-label="Add a task" autoFocus={autoFocus} maxLength={300} autoComplete="off"
          role="combobox" aria-expanded={!!at && choices.length > 0} aria-controls={at && choices.length ? `${id}-list` : undefined} aria-activedescendant={at && choices.length ? `${id}-${at.active}` : undefined}
          onChange={(e) => { setText(e.target.value); look(); }} onClick={look} onKeyUp={(e) => { if (/^(Arrow(Left|Right)|Home|End)/.test(e.key)) look(); }} onBlur={() => window.setTimeout(() => setAt(null), 120)} onKeyDown={onKeyDown} />
        {!!text.trim() && <Button size="sm" variant="primary" loading={busy} onClick={() => void submit()} kbd="↵">Add</Button>}
      </div>
      {said ? (
        <p className="kcr-quickadd-read" aria-live="polite">
          {read.dueLabel && <span><Icon name="calendar" size={12} sw={1.9} />{read.dueLabel}</span>}
          {assignee && <span><MemberChip id={assignee} size={16} /></span>}
          {read.mentions.map((m) => <span key={m}><Icon name="link" size={12} sw={1.9} />{m}</span>)}
        </p>
      ) : null}
      {!!text.trim() && <OpenToTeam ids={aboutIds} />}
      {at && choices.length > 0 && (
        <div className="kcr-at-list" id={`${id}-list`} role="listbox" aria-label="People and records">
          {choices.map((c, i) => (
            <div key={c.kind === "member" ? c.id : c.record.id} id={`${id}-${i}`} role="option" aria-selected={i === at.active} className="kcr-at-opt" onPointerMove={() => { if (at.active !== i) setAt({ ...at, active: i }); }} onMouseDown={(e) => { e.preventDefault(); pick(c); }}>
              {c.kind === "member" ? <><MemberChip id={c.id} /><span className="kcr-at-kind">Assign</span></> : <><span className="kcr-inert"><RecordChip id={c.record.id} record={c.record} /></span><span className="kcr-at-kind">{crm.object(c.record.objectId)?.singular}</span></>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- said once ---------------- */
const HINT = "kanbo-crm-tasks-hint";
export function TasksHint() {
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(HINT) === "1"; } catch { return false; } });
  if (seen) return null;
  return (
    <div className="kcr-hint" role="note">
      <Icon name="tasks" size={14} sw={1.75} /><span>These are Kanbo tasks. The ones for you show in My tasks too.</span>
      <button type="button" className="kcr-textbtn" onClick={() => { try { localStorage.setItem(HINT, "1"); } catch { /* blocked */ } setSeen(true); }}>Got it</button>
    </div>
  );
}

/* ---------------- groups ---------------- */
export type TaskGroupBy = "due" | "assignee" | "record";
export interface TaskGroup { key: string; label: string; tone?: "signal"; tasks: CrmTask[]; /** a new task in this group starts with */ preset?: TaskPatch }

const byDue = (a: CrmTask, b: CrmTask) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.createdAt.localeCompare(b.createdAt);

/** Tasks under headings. Pure, so it can be tested: `name` gives a person's or record's words. */
export function groupTasks(tasks: CrmTask[], by: TaskGroupBy, now: Date, name: (id: Id) => string): TaskGroup[] {
  const live = tasks.filter((t) => !t.done).sort(byDue), done = tasks.filter((t) => t.done).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  const out: TaskGroup[] = [];
  if (by === "due") {
    // the week runs to Sunday
    const left = 7 - ((now.getDay() + 6) % 7) - 1;
    const buckets: [string, string, (n: number) => boolean, "signal"?][] = [
      ["overdue", "Overdue", (n) => n < 0, "signal"], ["today", "Today", (n) => n === 0], ["tomorrow", "Tomorrow", (n) => n === 1],
      ["week", "This week", (n) => n > 1 && n <= left], ["next", "Next week", (n) => n > 1 && n > left && n <= left + 7], ["later", "Later", (n) => n > 1 && n > left + 7],
    ];
    for (const [key, label, fits, tone] of buckets) {
      const list = live.filter((t) => t.dueDate && fits(daysFrom(t.dueDate, now)));
      if (list.length) out.push({ key, label, tone, tasks: list });
    }
    const none = live.filter((t) => !t.dueDate);
    if (none.length) out.push({ key: "none", label: "No date", tasks: none });
  } else {
    const groups = new Map<string, CrmTask[]>();
    for (const t of live) {
      const keys = by === "assignee" ? [t.assigneeId ?? ""] : t.recordIds.length ? t.recordIds : [""];
      for (const k of keys) groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    for (const [key, list] of [...groups].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : name(a).localeCompare(name(b))))) {
      out.push({ key: key || "none", label: key ? name(key) : by === "assignee" ? "Nobody yet" : "Not linked to a record", tasks: list });
    }
  }
  if (done.length) out.push({ key: "done", label: "Done", tasks: done });
  return out;
}

/* ---------------- a record's Tasks tab ---------------- */
export function useRecordTasks(recordId: Id) {
  const side = useAround<CrmTask[]>("tasks", recordId, (b) => b.tasks({ recordId, includeDone: true }));
  return { side, list: useWithoutBulkGone(useWithoutGone(side.data)) };
}

export function RecordTasks({ record, canWrite, compact, openId }: { record: CrmRecord; canWrite: boolean; compact?: boolean; /** the one to point out */ openId?: Id | null }) {
  const { side, list } = useRecordTasks(record.id);
  const { patch, add, drop } = useTaskActions(side);
  const [showDone, setShowDone] = useState(false);
  const box = useRef<HTMLElement>(null), place = useKeepPlace(box);
  const wanted = useRef(openId ?? null);
  const live = useMemo(() => (list ?? []).filter((t) => !t.done).sort(byDue), [list]);
  // ticked off just now: stays where it was for a moment, so a slip is easy to undo
  const done = useMemo(() => (list ?? []).filter((t) => t.done).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")), [list]);
  useEffect(() => {
    if (!wanted.current || !list) return;
    const id = wanted.current; wanted.current = null;
    if (done.some((t) => t.id === id)) setShowDone(true);
    requestAnimationFrame(() => document.getElementById(`task-${id}`)?.scrollIntoView?.({ block: "nearest" }));
  }, [list, done]);
  const row = (t: CrmTask) => <TaskRow key={t.id} task={t} found={t.id === openId} hideRecord={record.id} compact={compact} onPatch={(p) => { place.ticking(t, p); void patch(t, p); }} onDelete={() => { place.leaving([t.id]); drop(t); }} />;
  if (side.state === "error" && !list) return <Fail what="Tasks" message={side.error} onRetry={side.reload} />;
  return (
    <section ref={box} className="kcr-tab" aria-label="Tasks">
      {place.said}
      {canWrite && <QuickAddTask recordId={record.id} onAdd={add} placeholder="Add a task. Try “Send the pricing tomorrow”" />}
      <TasksHint />
      {!list ? <Skeleton rows={4} /> : live.length === 0 && done.length === 0
        ? <EmptyState size="sm" art="tasks" title="Nothing to do yet" body={canWrite ? "Add the next step above, so nobody forgets it." : "Tasks about this record show here."} />
        : (
          <>
            {live.length > 0 ? <ul className="kcr-tasks">{live.map(row)}</ul> : <p className="kcr-quiet">All done. {plural(done.length, "task")} finished.</p>}
            {done.length > 0 && (
              <>
                <button type="button" className="kcr-fold" aria-expanded={showDone} onClick={() => setShowDone((s) => !s)}><Icon name={showDone ? "chevronDown" : "chevronRight"} size={14} sw={2} />{done.length} done</button>
                {showDone && <ul className="kcr-tasks">{done.map(row)}</ul>}
              </>
            )}
          </>
        )}
    </section>
  );
}

