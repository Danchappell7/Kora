/* ============================================================
   KANBO CRM: every CRM task. Yours or everyone's, by when, by who or by
   what they're about, narrowed to a person, a time or a record, with the
   finished ones a click away. Tick several (X, or Shift with the arrows)
   to finish, move, hand over or delete them together.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CrmTask, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, Segmented } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useToast } from "../../../components/Toast";
import { useCrm, useNow, useRecordNames } from "../../data/store";
import { CrmPage, DatePicker, MemberPicker, RecordChip, Skeleton } from "../../kit";
import { go } from "../../router";
import { useAround, useWithoutGone } from "./around";
import { Fail, isTyping } from "./bits";
import { dayInSentence, plural } from "./dates";
import { ChoiceFilter, PersonFilter, RecordFilter } from "./filterPicks";
import { useBulkTasks, useWithoutBulkGone } from "./taskBulk";
import { groupTasks, QuickAddTask, TaskRow, TasksHint, useKeepPlace, useTaskActions, type NewTaskWords, type TaskGroupBy } from "./tasks";

export interface TasksPageProps { route: Extract<CrmRoute, { page: "tasks" }> }
type Who = "mine" | "all";
type Due = "overdue" | "today" | "week" | "none";
interface Prefs { who: Who; by: TaskGroupBy; person: Id | null; due: Due | null; record: Id | null }
const KEY = "kanbo-crm-tasks-page";
const DUES: { value: Due; label: string }[] = [{ value: "overdue", label: "Overdue" }, { value: "today", label: "Due today" }, { value: "week", label: "Due in the next 7 days" }, { value: "none", label: "No date" }];
const saved = (): Prefs => {
  const words = (x: unknown): string | null => (typeof x === "string" && x.length < 80 ? x : null);
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Record<keyof Prefs, unknown>> | null;
    return { who: v?.who === "all" ? "all" : "mine", by: v?.by === "assignee" || v?.by === "record" ? v.by : "due", person: words(v?.person), due: DUES.find((d) => d.value === v?.due)?.value ?? null, record: words(v?.record) };
  } catch { return { who: "mine", by: "due", person: null, due: null, record: null }; }
};
const SHOWN = 100;
/** as many as the server gives out in one go */
const MOST = 2000;

/** The task in the address, by itself above the rest: whoever it's for, finished or not, whatever the list is narrowed to. */
function OpenedTask({ id, place }: { id: Id; place: ReturnType<typeof useKeepPlace> }) {
  const side = useAround<CrmTask[]>("tasks", null, (b) => b.tasks({ ids: [id], includeDone: true }), `one:${id}`);
  const t = useWithoutBulkGone(useWithoutGone(side.data))?.[0];
  const { patch, drop } = useTaskActions(side);
  const close = () => go({ page: "tasks" });
  return (
    <section className="kcr-group kcr-opened" aria-label="The task you opened">
      <div className="kcr-tab-head"><h2 className="kcr-h">The task you opened</h2><span className="kcr-grow" /><Button size="sm" variant="ghost" onClick={close}>Close</Button></div>
      {t ? <ul className="kcr-tasks"><TaskRow key={t.id} task={t} found onPatch={(p) => { place.ticking(t, p); void patch(t, p); }} onDelete={() => { place.leaving([t.id]); drop(t); close(); }} /></ul>
        : side.state === "error" && !side.data ? <Fail what="This task" message={side.error} onRetry={side.reload} />
          : !side.data ? <Skeleton rows={1} />
            : <p className="kcr-quiet kcr-shutout" role="status"><Icon name="tasks" size={12} sw={2} />This task isn’t here any more, or you can’t open what it’s about.</p>}
    </section>
  );
}

export function TasksPage({ route }: TasksPageProps): JSX.Element {
  const crm = useCrm();
  const now = useNow();
  const toast = useToast();
  const [prefs, setPrefs] = useState(saved);
  const { who, by, person, due, record: about } = prefs;
  const change = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));
  const [showDone, setShowDone] = useState(false);
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const [more, setMore] = useState<Record<string, number>>({});
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* blocked */ } }, [prefs]);
  const side = useAround<CrmTask[]>("tasks", null, (b) => b.tasks({ mine: who === "mine", includeDone: showDone, ...(who === "all" && person ? { assigneeId: person } : {}), ...(due ? { due } : {}), ...(about ? { recordId: about } : {}) }), `page:${who}:${showDone}:${who === "all" ? person ?? "" : ""}:${due ?? ""}:${about ?? ""}`);
  const live = useWithoutBulkGone(useWithoutGone(side.data));
  const { patch, add, drop } = useTaskActions(side);
  /** A new one that belongs somewhere else than the list on screen goes there, and says so. */
  const addHere = async (t: NewTaskWords) => {
    const it = about && !t.recordIds.includes(about) ? { ...t, recordIds: [about, ...t.recordIds] } : t;
    const saved = await add(it);
    if (saved && it.assigneeId && it.assigneeId !== (who === "mine" ? crm.me.id : person ?? it.assigneeId)) toast.success(`Task added for ${it.assigneeId === crm.me.id ? "you" : crm.member(it.assigneeId)?.name ?? "them"}`);
    return saved;
  };
  const recordIds = useMemo(() => (by === "record" ? [...new Set((live ?? []).flatMap((t) => t.recordIds))] : []), [live, by]);
  const names = useRecordNames(recordIds);
  const list = useMemo(() => {
    // handed to someone else a moment ago: it's still here until the list is read again
    if (!live) return undefined;
    const rest = route.id ? live.filter((t) => t.id !== route.id) : live; // it's above
    return showDone ? rest : rest.filter((t) => !t.done || t.completedAt);
  }, [live, showDone, route.id]);
  const groups = useMemo(() => groupTasks(list ?? [], by, now, (id: Id) => (by === "assignee" ? crm.member(id)?.name ?? "Someone who left" : names.get(id)?.name ?? "A record you can't see")), [list, by, now, crm, names]);
  const flip = (k: string) => setShut((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const narrowed = !!due || !!about || (who === "all" && !!person);

  /* ---------- several at once ---------- */
  const [picked, setPicked] = useState<ReadonlySet<Id>>(new Set());
  const [picking, setPicking] = useState(false);
  const last = useRef<Id | null>(null);
  /** the rows on screen, in order (one about two records can show twice: once is enough) */
  const order = useMemo(() => [...new Set(groups.flatMap((g) => (shut.has(g.key) ? [] : g.tasks.slice(0, more[g.key] ?? SHOWN).map((t) => t.id))))].filter((id) => !id.startsWith("new-")), [groups, shut, more]);
  const orderRef = useRef(order); orderRef.current = order;
  // gone from the list (finished, filtered away, deleted): not ticked any more
  const chosen = useMemo(() => { const there = new Map((list ?? []).map((t) => [t.id, t])); return [...picked].flatMap((id) => there.get(id) ?? []); }, [picked, list]);
  const pick = useCallback((id: Id, on: boolean, range = false) => {
    setPicked((was) => {
      const n = new Set(was), all = orderRef.current, a = last.current ? all.indexOf(last.current) : -1, b = all.indexOf(id);
      const ids = range && a >= 0 && b >= 0 ? all.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
      for (const x of ids) if (on) n.add(x); else n.delete(x);
      return n;
    });
    last.current = id;
  }, []);
  const clear = useCallback(() => { setPicked(new Set()); setPicking(false); last.current = null; }, []);
  const box = useRef<HTMLDivElement>(null), page = useRef<HTMLDivElement>(null), place = useKeepPlace(page);
  const pickedRef = useRef(chosen.length); pickedRef.current = chosen.length;
  useEffect(() => {
    const rowOf = (el: Element | null): HTMLElement | null => el?.closest?.<HTMLElement>(".kcr-task") ?? null;
    const idOf = (row: HTMLElement) => row.id.replace(/^task-/, "");
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[aria-modal="true"]')) return;
      // (a tick box is a field too, but nobody types in one)
      if (isTyping(el) && !(el instanceof HTMLInputElement && el.type === "checkbox")) return;
      const here = box.current;
      if (!here) return;
      if (e.key === "Escape" && pickedRef.current) { e.preventDefault(); clear(); return; }
      const inRow = rowOf(el), row = inRow && here.contains(inRow) ? inRow : null;
      if (e.key.toLowerCase() === "x" && !e.shiftKey) {
        const r = row ?? here.querySelector<HTMLElement>(".kcr-task:hover");
        if (!r || r.hasAttribute("aria-busy")) return;
        e.preventDefault();
        pick(idOf(r), !r.hasAttribute("data-picked"));
      } else if (!row && e.key === "ArrowDown" && (!el || el === document.body)) {
        const to = here.querySelector<HTMLElement>(".kcr-task-t");
        if (to) { e.preventDefault(); to.focus(); }
      } else if (row && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const rows = [...here.querySelectorAll<HTMLElement>(".kcr-task")], to = rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)];
        if (!to) return;
        e.preventDefault();
        if (e.shiftKey) {
          // back the way it came: the one being left is let go
          if (row.hasAttribute("data-picked") && to.hasAttribute("data-picked")) pick(idOf(row), false); else { pick(idOf(row), true); pick(idOf(to), true); }
        }
        to.querySelector<HTMLElement>(".kcr-task-t")?.focus();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [pick, clear]);

  const bulk = useBulkTasks(side);
  const [asking, setAsking] = useState<"due" | "who" | null>(null);
  const dueRef = useRef<HTMLButtonElement>(null), whoRef = useRef<HTMLButtonElement>(null);
  const allDone = chosen.length > 0 && chosen.every((t) => t.done);
  const each = (fn: (ts: CrmTask[]) => void, stay = false) => { const ts = chosen; place.leaving(ts.map((t) => t.id), undefined, stay); clear(); setAsking(null); fn(ts); };
  const selecting = picking || chosen.length > 0;

  const empty = narrowed
    ? <EmptyState art="search" title="No tasks match" body="Try another person, date or record." action={<Button size="sm" onClick={() => change({ person: null, due: null, record: null })}>Clear filters</Button>} />
    : <EmptyState art="tasks" title={who === "mine" ? "Nothing for you to do" : "No tasks yet"} body={who === "mine" ? "Tasks about your people, companies and deals show here. Add one above." : "Add the first one above. Type @ to link a company or give it to someone."} action={who === "mine" ? <Button size="sm" onClick={() => change({ who: "all" })}>See everyone's</Button> : undefined} />;
  return (
    <CrmPage title="Tasks" icon={<Icon name="tasks" size={18} sw={1.75} />} toolbar={
      <div className="kcr-bar-t">
        <Segmented ariaLabel="Whose tasks" value={who === "all" && person ? ("" as Who) : who} onChange={(v) => change({ who: v, person: null })} options={[{ value: "mine", label: "Mine" }, { value: "all", label: "Everyone's" }]} />
        <Segmented ariaLabel="Group by" value={by} onChange={(v) => change({ by: v })} options={[{ value: "due", label: "By date" }, { value: "assignee", label: "By person" }, { value: "record", label: "By record" }]} />
        <span className="kcr-grow" />
        <Button size="sm" variant="ghost" aria-pressed={selecting} onClick={() => (selecting ? clear() : setPicking(true))}>{selecting ? "Stop selecting" : "Select"}</Button>
        <Button size="sm" variant="ghost" aria-pressed={showDone} onClick={() => setShowDone((s) => !s)}>{showDone ? "Hide done" : "Show done"}</Button>
      </div>}>
      <div ref={page} className="kcr-list-page">
        {place.said}
        {route.id && <OpenedTask key={route.id} id={route.id} place={place} />}
        <div className="kcr-fpills" role="group" aria-label="Filters">
          <PersonFilter value={who === "all" ? person : null} onChange={(id) => change(id ? { who: "all", person: id } : { person: null })} />
          <ChoiceFilter name="Due" value={due} onChange={(v) => change({ due: v })} options={DUES} />
          <RecordFilter value={about} onChange={(id) => change({ record: id })} />
          {narrowed && <button type="button" className="kcr-textbtn" onClick={() => change({ person: null, due: null, record: null })}>Clear filters</button>}
        </div>
        <QuickAddTask onAdd={addHere} />
        <TasksHint />
        <div ref={box} className="kcr-list-page" data-picking={selecting || undefined}>
          {side.state === "error" && !list ? <Fail what="Tasks" message={side.error} onRetry={side.reload} />
            : !list ? <Skeleton rows={8} />
              : groups.length === 0 ? empty
                : groups.map((g) => {
                  const open = !shut.has(g.key), n = more[g.key] ?? SHOWN;
                  const record = by === "record" && names.get(g.key);
                  return (
                    <section key={g.key} className="kcr-group" aria-label={g.label}>
                      <h2 className="kcr-group-h" data-tone={g.tone}>
                        <button type="button" aria-expanded={open} onClick={() => flip(g.key)}><Icon name={open ? "chevronDown" : "chevronRight"} size={14} sw={2} />{record ? <span className="kcr-inert"><RecordChip id={record.id} record={record} /></span> : g.label}<span className="kcr-num kcr-count">{g.tasks.length}</span></button>
                      </h2>
                      {open && <ul className="kcr-tasks">{g.tasks.slice(0, n).map((t) => <TaskRow key={t.id} task={t} hideRecord={record ? record.id : undefined} onPatch={(p) => { place.ticking(t, p); void patch(t, p); }} onDelete={() => { place.leaving([t.id]); drop(t); }} pick={{ on: picked.has(t.id), set: (on, range) => pick(t.id, on, range) }} />)}</ul>}
                      {open && g.tasks.length > n && <Button size="sm" variant="ghost" onClick={() => setMore({ ...more, [g.key]: n + SHOWN })}>Show {Math.min(SHOWN, g.tasks.length - n)} more</Button>}
                    </section>
                  );
                })}
          {(side.data?.length ?? 0) >= MOST && <p className="kcr-quiet">These are the first {MOST.toLocaleString("en-GB")}, soonest due first. Choose a person, a date or a record to see the others.</p>}
        </div>
        {selecting && (
          <div className="kcr-bulk" role="toolbar" aria-label={`${plural(chosen.length, "task")} selected`}>
            <span className="kcr-bulk-n" role="status"><b>{chosen.length}</b> selected</span>
            {chosen.length < order.length && <Button size="sm" variant="ghost" onClick={() => setPicked(new Set(order))}>All {order.length}</Button>}
            <span className="kcr-bulk-sep" aria-hidden="true" />
            <Button size="sm" variant="ghost" icon="check" disabled={!chosen.length} onClick={() => each((ts) => bulk.change(ts, { done: !allDone }, allDone ? "back on the list" : "done"))}>{allDone ? "Not done" : "Done"}</Button>
            <Button ref={dueRef} size="sm" variant="ghost" icon="calendar" disabled={!chosen.length} aria-haspopup="dialog" aria-expanded={asking === "due"} onClick={() => setAsking("due")}>Date</Button>
            <Button ref={whoRef} size="sm" variant="ghost" icon="user" disabled={!chosen.length} aria-haspopup="dialog" aria-expanded={asking === "who"} onClick={() => setAsking("who")}>Assign</Button>
            <Button size="sm" variant="ghost" icon="trash" disabled={!chosen.length} onClick={() => each(bulk.remove)}>Delete</Button>
            <IconButton icon="x" size="sm" label="Clear the selection" onClick={clear} />
            <DatePicker anchorRef={dueRef} open={asking === "due"} onClose={() => setAsking(null)} label="New date" value={chosen.find((t) => t.dueDate)?.dueDate ?? null} clearable onChange={(d) => each((ts) => bulk.change(ts, { dueDate: d }, d ? `moved to ${dayInSentence(d, now)}` : "have no date now"), true)} />
            <MemberPicker anchorRef={whoRef} open={asking === "who"} onClose={() => setAsking(null)} value={[]} onChange={(ids) => { const id = ids[ids.length - 1]; if (id) each((ts) => bulk.change(ts, { assigneeId: id }, `given to ${id === crm.me.id ? "you" : crm.member(id)?.name ?? "them"}`), true); }} />
          </div>
        )}
      </div>
    </CrmPage>
  );
}
export default TasksPage;
