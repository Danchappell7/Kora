/* ============================================================
   KANBO — Calendar. Your days with their hours, a month, or a list:
   the calendars you've connected and your tasks on one page. This
   holds what the page is at (the day, what's chosen, what's being
   made) and carries out what its parts report; the grids draw, the
   panels show and ask (parts.ts says what each is handed).
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarConnection, ExternalEvent, Project, Task } from "../../data/types";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { PHONE } from "../../lib/breakpoints";
import { loadHiddenCalendars, saveHiddenCalendars } from "../../lib/calendars";
import { blockDays, eventBlock, taskBlock } from "../../lib/cal/blocks";
import { addDays, addMonths, addWorkdays, DAY_MIN, dayAt, dayFull, dayShort, instantOf, isWeekend, localZone, minuteAt, monthGrid, monthOf, monthsFull, monthsLeast, monthsShort, weekStartOf } from "../../lib/cal/days";
import { durOf, isPlaced } from "../views/planCanvas";
import { movedTask, movedWhen, spotWhen, taskSpot } from "../../lib/cal/edit";
import { byOf } from "../../lib/cal/hit";
import { draftHere, draftSays, withSpot } from "../../lib/cal/draft";
import { staysWords } from "../../lib/cal/people";
import { HOUR_MAX, HOUR_MIN, keepAnchor, readAnchor, useCalPrefs } from "../../lib/cal/prefs";
import type { Block, Cal, Draft, DraftBlock, DraftMore, EventBlock, EventInput, SendHow, Spot } from "../../lib/cal/types";
import { useCalendar } from "../../lib/cal/useCalendar";
import { getProject } from "../../data/data";
import { projectIdentity } from "../primitives";
import { useToast } from "../Toast";
import { useGuestRow } from "../businesses/Businesses";
import { BlockMenu } from "./BlockMenu";
import { BookingDesk } from "./booking/BookingDesk";
import { CalendarBar } from "./CalendarBar";
import { DetailPanel } from "./DetailPanel";
import type { MeetingScope } from "../meetings/meetingBus";
import { useCalKeys } from "./keys";
import { LIST_MAX, ListDays } from "./ListDays";
import { MonthGrid } from "./MonthGrid";
import type { CalPerson, GridProps, MoveBy, PanelProps } from "./parts";
import { useFit, useTaking } from "./panel/fit";
import { KeysList } from "./panel/KeysList";
import { keptFor, putAside, takeAside, useAside } from "./panel/unsaved";
import { useColours } from "./panel/useColours";
import { useEdits } from "./panel/useEdits";
import { useMates } from "./panel/useMates";
import { QuickSheet } from "./QuickSheet";
import { SidePanel } from "./SidePanel";
import { TimeGrid } from "./TimeGrid";
import { useAskHow } from "./useAskHow";
import "./cal.css";

export interface CalendarPageProps {
  tasks: Task[]; projects: Project[]; people: CalPerson[]; me: string;
  connections: CalendarConnection[];
  /** the event it's asked for (lib/settingsLink), and that it has heard */
  at?: { event: string; day: string | null } | null; onAt?(): void;
  scope: "mine" | "team"; onScope(s: "mine" | "team"): void;
  readOnly: boolean;
  onOpenTask(id: string): void; onPatchTask(id: string, p: Partial<Task>): void; onToggleTask(id: string): void;
  /** answers the new one's id (null: it couldn't be made) */
  onCreateTask(t: Partial<Task> & { title: string }): string | null | void;
  /** new ones, made a moment ago, taken back */
  onTakeBack?(ids: string[]): void;
  onOpenSettings(): void;
  /** Kanbo's "Notes → tasks", with a meeting's name in it; and the meeting Kanbo can run here. Left out where there's neither */
  onExtract?(title: string): void; meeting?: MeetingScope | null;
}

/** the days a view shows when it's at a day */
export function daysShown(view: "days" | "month" | "list", at: string, count: number, startsOn: number, weekends: boolean, slid = false, listed = LISTED): string[] {
  if (view === "month") return monthGrid(at, startsOn);
  if (view === "list") return Array.from({ length: listed }, (_, i) => addDays(at, i));
  const from = count === 7 && !slid ? weekStartOf(at, startsOn) : at, out: string[] = [];
  if (count === 7) return Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((d) => weekends || !isWeekend(d));
  for (let d = from; out.length < count; d = addDays(d, 1)) if (weekends || count === 1 || !isWeekend(d)) out.push(d);
  return out;
}
/** as many days on or back as are shown: with the weekends left out, those aren't counted */
export const stepFrom = (at: string, days: string[], by: number, weekends: boolean): string => (weekends || Math.abs(by) === 1 || Math.abs(by) === 7 ? addDays(at, by) : addWorkdays(days[0], by));
/** how many days a list begins with */
export const LISTED = 30;
/** days on either side that the grids have things for too: what comes in when they're carried sideways */
const BESIDE = 10;

/** the one message about something new that was put aside */
const ASIDE = "kcal-aside";
export function CalendarPage(p: CalendarPageProps) {
  const { tasks, connections, readOnly, onPatchTask, onCreateTask } = p;
  useState(() => keptFor(p.me));
  const toast = useToast(), narrow = useMediaQuery(PHONE), guestRow = useGuestRow();
  const [prefs, onPrefs] = useCalPrefs(p.me), fit = useFit(prefs, onPrefs);
  const zone = useMemo(localZone, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const today = dayAt(now, zone);
  const [anchor, setAnchor] = useState(() => readAnchor() ?? today);
  // (carried sideways a week may begin on any day, until somebody steps or goes somewhere again)
  const [slid, setSlid] = useState(false), [listed, setListed] = useState(LISTED);
  const go = useCallback((day: string, carried?: boolean) => { setAnchor(day); setSlid(carried === true); if (!carried) setListed(LISTED); keepAnchor(day, dayAt(Date.now(), zone)); }, [zone]);
  const count = narrow ? Math.min(prefs.days, 3) : prefs.days;
  const days = useMemo(() => daysShown(prefs.view, anchor, count, prefs.startsOn, prefs.weekends, slid, listed), [prefs.view, anchor, count, prefs.startsOn, prefs.weekends, slid, listed]);
  const data = useColours(useCalendar(addDays(days[0], -BESIDE), addDays(days[days.length - 1], BESIDE), zone, connections), prefs.colors);
  const mates = useMates(data, prefs, onPrefs, p.people, addDays(days[0], -BESIDE), addDays(days[days.length - 1], BESIDE));

  /* ---- what's drawn ---- */
  const [hidden, setHidden] = useState(loadHiddenCalendars);
  const onHide = useCallback((key: string) => setHidden((was) => { const next = new Set(was); if (!next.delete(key)) next.add(key); saveHiddenCalendars(next); return next; }), []);
  const cals = useMemo(() => new Map<string, Cal>(data.accounts.flatMap((a) => a.calendars).map((c) => [c.key, c])), [data.accounts]);
  /** where something new goes, if it may go anywhere */
  const firstCal = useMemo(() => { const can = [...cals.values()].filter((c) => c.canWrite); return can.find((c) => c.key === prefs.defaultCal) ?? can.find((c) => c.primary) ?? can[0] ?? null; }, [cals, prefs.defaultCal]);
  /** no: which one it is; going: on its way to the calendar (it may be among the events already, so its block isn't drawn too) */
  const [draft, setDraft] = useState<{ d: Draft; at: DOMRect | null; no: number; going?: boolean } | null>(null), drafts = useRef(0);
  const [offers, setOffers] = useState<Spot[] | null>(null);
  const blocks = useMemo(() => {
    const out: Block[] = [], beside = prefs.view === "days" ? BESIDE : 0, first = addDays(days[0], -beside), last = addDays(days[days.length - 1], beside);
    for (const e of data.events) {
      const b = eventBlock(e, zone, cals);
      if (b && !hidden.has(b.cal) && (prefs.declined || e.mine !== "no")) out.push(b);
    }
    if (prefs.tasks) for (const t of tasks) {
      // (thousands of tasks: only the ones on these days become blocks)
      const due = t.dueDate?.slice(0, 10);
      if (t.archivedAt || !(isPlaced(t) || (due && due >= first && due <= last))) continue;
      const proj = getProject(t.projectId), b = taskBlock(t, zone, today, proj ? projectIdentity(proj).fill : "#6b7a90", !readOnly && !guestRow(t), p.me);
      if (b) out.push(b);
    }
    if (draft && !draft.going) {
      const { spot } = draft.d, start = instantOf(spot.day, spot.minute ?? 0, zone);
      const d: DraftBlock = { kind: "draft", id: "draft", makes: draft.d.makes, title: draft.d.title, color: cals.get(draft.d.cal ?? "")?.color ?? "var(--accent)", allDay: spot.minute == null, movable: true, start, end: spot.minute == null ? instantOf(addDays(spot.day, draft.d.makes === "task" ? 1 : spot.days ?? 1), 0, zone) : start + spot.length * 60_000 };
      out.push(d);
    }
    out.push(...mates.blocks);
    offers?.forEach((o, i) => out.push({ kind: "offer", id: `offer-${i}`, title: "", color: "var(--accent)", allDay: false, movable: true, start: instantOf(o.day, o.minute ?? 0, zone), end: instantOf(o.day, o.minute ?? 0, zone) + o.length * 60_000 }));
    return out.filter((b) => { const on = blockDays(b, zone); return on.first <= last && on.last >= first; });
  }, [data.events, tasks, cals, hidden, prefs.declined, prefs.tasks, prefs.view, zone, today, days, draft, offers, readOnly, guestRow, p.me, mates.blocks]);
  // (what's being carried may have left the days shown by the time it's let go: what was seen here stays known)
  const byId = useRef(new Map<string, Block>()); if (byId.current.size > 4000) byId.current.clear(); for (const b of blocks) byId.current.set(b.id, b);

  /* ---- what's chosen ---- */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set<string>());
  const chosen = useMemo(() => blocks.filter((b) => selected.has(b.id)), [blocks, selected]);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const drafted = useRef(draft); drafted.current = draft;
  // (something new with words in it is put aside, not thrown away: its message goes back to it, and so does a line in the next one)
  const aside = useAside(), taken = useRef<(d?: Draft) => Draft | null>(() => null); taken.current = (it) => { const d = takeAside(it); toast.dismiss(ASIDE); return d && draftHere(d, { projects: p.projects, people: p.people, tasks: !readOnly, events: !!firstCal }); };
  const alive = useRef(true), keep = useCallback((d: Draft) => {
    if (!draftSays(d)) return;
    const said = `“${d.title.trim() || "No title"}” isn't added yet. Kanbo keeps it`; putAside(d);
    if (!alive.current) { toast.toast(`${said} in the calendar.`); return; }   // (somebody has gone to another page)
    toast.action(`${said}.`, "Go on", () => { const was = taken.current(d); if (was) { go(was.spot.day); setSelected(new Set()); setDraft({ d: was, at: null, no: ++drafts.current }); } }, { ms: 8000, key: ASIDE });
  }, [toast, go]);
  // (one that's on its way is being added: only if that fails is it kept)
  const leave = useCallback(() => { const was = drafted.current; if (!was) return; setDraft(null); if (!was.going) keep(was.d); }, [keep]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; const was = drafted.current; if (was && !was.going) keep(was.d); }; }, [keep]);
  const clear = useCallback(() => { setSelected(new Set()); leave(); setMenu(null); }, [leave]);
  const onSelect = useCallback<GridProps["onSelect"]>((id, how) => {
    leave();
    if (!id) { setSelected(new Set()); return; }
    setSelected((was) => { if (!how?.add) return new Set([id]); const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  }, [leave]);

  /* ---- what's changed ---- */
  const { ask, asking } = useAskHow();
  const events = useRef(data.events); events.current = data.events;
  const edits = useEdits({ data, ask, toast, zone, now: useCallback((id: string) => events.current.find((e) => e.id === id), []), moved: useCallback((from: string, to: string) => setSelected((was) => (was.has(from) ? new Set([...was].map((x) => (x === from ? to : x))) : was)), []) }), { change, done } = edits;
  /** several tasks at once, with one message and one way back */
  const putTasks = useCallback((list: { t: Task; patch: Partial<Task> | null }[]): (() => void)[] => list.flatMap(({ t, patch }) => {
    if (!patch) return [];
    // (a change of person takes a task out of its person's plan: that comes back with it)
    const keys = [...Object.keys(patch), ...("assigneeId" in patch ? ["planToday", "scheduled", "mySectionId"] : [])];
    const back = Object.fromEntries(keys.map((k) => [k, t[k as keyof Task]])) as Partial<Task>;
    onPatchTask(t.id, patch);
    return [() => onPatchTask(t.id, back)];
  }), [onPatchTask]);
  const patchTasks = useCallback((list: { t: Task; patch: Partial<Task> | null }[], said: string) => { const backs = putTasks(list); if (backs.length) done(said, () => backs.forEach((b) => b())); }, [done, putTasks]);
  /** one task, from its details. Given to somebody else it may leave these days: said, with a way back */
  const patchTask = useCallback((id: string, patch: Partial<Task>) => {
    const t = tasks.find((x) => x.id === id), to = t && patch.assigneeId && patch.assigneeId !== t.assigneeId ? p.people.find((x) => x.id === patch.assigneeId) : undefined;
    if (t && to) patchTasks([{ t, patch }], to.id === p.me ? `“${t.title}” is yours now` : `Gave “${t.title}” to ${to.name}`); else onPatchTask(id, patch);
  }, [onPatchTask, p.me, p.people, patchTasks, tasks]);
  const onMove = useCallback((ids: string[], by: MoveBy) => {
    const some = ids.flatMap((id) => byId.current.get(id) ?? []), events = some.filter((b): b is EventBlock => b.kind === "event");
    const spot = (s: Spot): Spot => { const go = byOf({ allDay: s.minute == null }, by), m = go.minute !== undefined ? go.minute : s.minute == null ? null : s.minute + go.minutes, on = m == null ? 0 : Math.floor(m / DAY_MIN); return { ...s, at: undefined, day: addDays(s.day, by.days + on), minute: m == null ? null : m - on * DAY_MIN, ...(typeof go.minute === "number" && { days: undefined, length: prefs.length }) }; };
    if (some.some((b) => b.kind === "draft")) setDraft((d) => d && { ...d, d: withSpot(d.d, spot(d.d.spot), today) });
    const offered = new Set(some.filter((b) => b.kind === "offer").map((b) => b.id));
    if (offered.size && by.minute !== null) setOffers((o) => o && o.map((x, i) => (offered.has(`offer-${i}`) ? spot(x) : x)));
    if (by.copy) {
      const list = events.flatMap((b) => { const key = cals.get(b.cal)?.canWrite ? b.cal : firstCal?.key; return key ? [{ e: b.event, key, when: movedWhen(b.event, by, zone, prefs.length) }] : []; });
      if (list.length) void edits.copy(list).then((made) => { if (made.length && !narrow) setSelected(new Set(made.map((e) => e.id))); });
      return;
    }
    // (from where a task is drawn: a time that doesn't exist, the night the clocks go forward, is drawn an hour on)
    const tasked = some.flatMap((b) => { if (b.kind !== "task") return []; const go = byOf(b, by); return [{ t: b.task, patch: movedTask(b.task, addDays(dayAt(b.start, zone), by.days), go.minute !== undefined ? go.minute : b.allDay ? null : minuteAt(b.start, zone) + go.minutes, today) }]; });
    if (events.length + tasked.length > 1) void edits.changeAll(events.map((b) => ({ e: b.event, patch: { when: movedWhen(b.event, by, zone, prefs.length) } })), `Moved ${events.length + tasked.length} things`, () => putTasks(tasked));
    else if (events[0]) void change(events[0].event, { when: movedWhen(events[0].event, by, zone, prefs.length) }, `Moved “${events[0].title}”`, "move");
    else if (tasked[0]) patchTasks(tasked, `Moved “${tasked[0].t.title}”`);
  }, [cals, change, edits, firstCal, narrow, patchTasks, prefs.length, putTasks, today, zone]);
  const onResize = useCallback((id: string, spot: Spot) => {
    const b = byId.current.get(id); if (!b) return;
    // (whole days have no length: what it had stays, for when it's given a time again)
    if (b.kind === "draft") setDraft((d) => d && { ...d, d: withSpot(d.d, { ...spot, length: spot.length || d.d.spot.length }, today) });
    else if (b.kind === "offer") setOffers((o) => o && o.map((x, i) => (`offer-${i}` === id ? spot : x)));
    else if (b.kind === "task") patchTasks([{ t: b.task, patch: { ...movedTask(b.task, spot.day, spot.minute, today), dur: spot.length } }], `“${b.title}” takes ${spot.length} minutes`);
    else if (b.kind === "event") void change(b.event, { when: spotWhen(spot, zone, b.event.tz) }, `Changed “${b.title}”`, "move");
  }, [change, patchTasks, today, zone]);
  const onDropTasks = useCallback((ids: string[], day: string | null, minute?: number | null) => {
    // (no day: off the calendar, still on its lists)
    if (day === null) {
      const some = ids.flatMap((id) => tasks.find((x) => x.id === id) ?? []);
      patchTasks(some.map((t) => ({ t, patch: { dueDate: undefined, dueTime: undefined, planToday: false, scheduled: null } })), some.length === 1 ? `“${some[0].title}” has no day any more` : `${some.length} tasks have no day any more`);
      return;
    }
    // (several go one after the other, as long as each takes. No time said: each keeps its own)
    let at = minute;
    const list = ids.flatMap((id) => { const t = tasks.find((x) => x.id === id); if (!t || t.status === "done") return []; const patch = movedTask(t, day, at === undefined ? taskSpot(t, today)?.minute ?? null : at, today); if (at != null) at = Math.min(23 * 60 + 45, at + durOf(t)); return [{ t, patch }]; });
    patchTasks(list, list.length === 1 ? `Moved “${list[0].t.title}”` : `Moved ${list.length} tasks`);
  }, [tasks, patchTasks, today]);
  /** somebody tries to move or delete what can't be: why, once. (The same hand tries again at once) */
  const told = useRef(0), stays = (b: Block | undefined): boolean => {
    if (b?.kind !== "event" && b?.kind !== "task") return false;
    if (Date.now() - told.current > 4000) { told.current = Date.now(); toast.toast(b.kind === "task" ? "You can look at this task, but not change it." : staysWords(b.event, { people: p.people, writes: !!data.writes, mayAsk: data.accounts.find((a) => a.id === b.event.connectionId)?.mayAsk })); }
    return true;
  };
  /** a task is deleted where the rest of it can be seen */
  const toOpen = (b: Block | undefined): boolean => { if (b?.kind !== "task") return false; toast.action(`Open “${b.title}” to delete it.`, "Open it", () => p.onOpenTask(b.task.id), { ms: 5000, key: "kcal-open" }); return true; };
  const onRemove = useCallback(async (list: Block[]) => {
    const offered = new Set(list.filter((b) => b.kind === "offer").map((b) => b.id));
    if (offered.size) setOffers((o) => o && o.filter((_, i) => !offered.has(`offer-${i}`)));
    if (offered.size || await edits.remove(list)) setSelected(new Set());
  }, [edits]);

  /* ---- something new ---- */
  const offering = offers !== null;
  const onDraw = useCallback((spot: Spot, at?: DOMRect, with_?: { title?: string; cal?: string | null; makes?: "event" | "task"; more?: DraftMore }) => {
    if (offering) { if (spot.minute != null) setOffers((o) => [...(o ?? []), spot]); return; }
    if (readOnly && !firstCal) return;
    setSelected(new Set()); setMenu(null);
    // (one that's being written goes to the place just pressed, with everything in it)
    const was = drafted.current && draftSays(drafted.current.d) ? drafted.current.d : null;
    if (was && !with_) { setDraft({ d: withSpot(was, was.more?.read ? { ...spot, length: was.spot.length } : spot, today), at: at ?? null, no: ++drafts.current }); return; }
    setDraft({ d: { makes: !firstCal ? "task" : readOnly ? "event" : prefs.makes, spot, title: "", cal: firstCal?.key ?? null, ...with_ }, at: at ?? null, no: ++drafts.current });
  }, [firstCal, offering, prefs.makes, readOnly]);
  /** the one from before, in the place of this empty one */
  const onKept = () => { const was = taken.current(); if (was && draft) setDraft({ ...draft, d: withSpot(was, was.more?.read ? { ...draft.d.spot, length: was.spot.length } : draft.d.spot, today) }); };
  const nextSpot = useCallback((): Spot => {
    const day = days.includes(today) ? today : days[0], m = day === today ? Math.min(23 * 60, Math.ceil((Date.now() - instantOf(today, 0, zone)) / 1_800_000) * 30) : 9 * 60;
    return { day, minute: prefs.view === "month" ? null : m, length: prefs.length };
  }, [days, prefs.length, prefs.view, today, zone]);
  const onNew = useCallback(() => onDraw(nextSpot()), [onDraw, nextSpot]);
  const onMake = useCallback<NonNullable<PanelProps["onMake"]>>((spot, with_) => onDraw(spot ?? nextSpot(), undefined, with_ ?? {}), [onDraw, nextSpot]);

  /* ---- the way on ---- */
  const step = useCallback((by: 1 | -1) => go(prefs.view === "month" ? addMonths(monthOf(anchor) + "-01", by) : prefs.view === "list" ? addDays(anchor, by * 30) : stepFrom(anchor, days, by * count, prefs.weekends)), [anchor, count, days, go, prefs.view, prefs.weekends]);
  const toToday = useCallback(() => go(today), [go, today]);
  const open = !!draft || chosen.some((b) => b.kind !== "offer"), seen = useTaking(fit, open, clear, p.me);
  const [keysOn, setKeysOn] = useState(false);
  useCalKeys({
    step, today: toToday, fresh: onNew, undo: edits.undo, help: () => setKeysOn(true), panel: (w) => (w === "left" ? seen.onSide(!seen.sideOn) : fit.onDetail(!fit.detailOn)),
    close: () => { if (draft || chosen.length) { clear(); return; } if (mates.clear()) return; if (fit.side === "over" && fit.sideOn) fit.onSide(false); else if (fit.detail === "over" && fit.detailOn) fit.onDetail(false); else return false; },
    show: (v) => onPrefs(typeof v === "number" ? { view: "days", days: v } : { view: v }), taller: (by) => onPrefs({ hourPx: Math.min(HOUR_MAX, Math.max(HOUR_MIN, prefs.hourPx + by * 8)) }),
    remove: (on) => { const it = on && !selected.has(on) ? blocks.filter((b) => b.id === on) : chosen; if (!it.some((b) => b.kind === "offer" || (b.kind === "event" && b.movable))) return stays(it.find((b) => b.kind === "event")) || toOpen(it.find((b) => b.kind === "task")); void onRemove(it); return true; },
  });
  const from = prefs.view === "month" ? anchor : days[0], to = prefs.view === "month" || prefs.view === "list" ? from : days[days.length - 1];
  const title = prefs.view === "days" && days.length === 1 ? (narrow ? dayShort : dayFull)(from) : narrow ? monthsShort(from, to, today) : monthsFull(from, to);

  const grid: GridProps = {
    days, today, now, zone, prefs, onPrefs, blocks, selected, narrow, readOnly: readOnly && !firstCal, onSelect, onDraw, onMove, onResize, onDropTasks, onToggleTask: p.onToggleTask,
    onStuck: (id) => { stays(byId.current.get(id)); },
    onMenu: (id, at) => { setSelected((was) => (was.has(id) ? was : new Set([id]))); setMenu({ id, ...at }); },
    onOpenDay: (day) => { go(day); onPrefs({ view: "days", days: 1 }); }, onTravel: (n) => { if (prefs.view === "month") step(n < 0 ? -1 : 1); else { if (prefs.view === "list") setListed((l) => l - n); go(addDays(days[0], n), true); } },
    makes: offering ? "offer" : !firstCal ? "task" : readOnly ? "event" : prefs.makes, newColor: offering || !firstCal || (prefs.makes === "task" && !readOnly) ? undefined : firstCal.color, onRemoveOffer: (id) => { setOffers((o) => o && o.filter((_, i) => `offer-${i}` !== id)); setSelected(new Set()); }, onMore: () => setListed((l) => Math.min(l + LISTED, LIST_MAX)),
  };
  const panel: PanelProps = {
    data, prefs, onPrefs, zone, today, now, narrow, readOnly, anchor, days, onGo: go, hidden, onHide, tasks, projects: p.projects, people: p.people, me: p.me,
    onOpenTask: p.onOpenTask, onPatchTask: patchTask, onToggleTask: p.onToggleTask, onOpenSettings: p.onOpenSettings, offers, onOffers: setOffers,
    fit: seen, mates, onMake: readOnly && !firstCal ? undefined : onMake, onPlace: readOnly ? undefined : onDropTasks, onExtract: p.onExtract, meeting: p.meeting,
    onChoose: (id) => { const b = blocks.find((x) => x.id === id), on = b && blockDays(b, zone); if (!on || on.last < days[0] || on.first > days[days.length - 1]) { const e = data.events.find((x) => x.id === id), t = tasks.find((x) => x.id === id); if (e || t) go(e ? (e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), zone)) : t!.dueDate?.slice(0, 10) ?? today); } leave(); setSelected(new Set([id])); },
  };
  /* ---- an event it was asked for: its day, and the event as soon as it's known ---- */
  const { at, onAt } = p, asked = useRef<{ event: string; till: number; over: unknown[] } | null>(null);
  useEffect(() => {
    if (!at) return;
    asked.current = { event: at.event, till: Date.now() + 20_000, over: [selected, draft] };
    clear(); if (at.day) go(at.day);
    onAt?.();
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const a = asked.current; if (!a) return;
    // (not any more: they've gone on to something else, or it isn't there)
    if (Date.now() > a.till || (selected.size && selected !== a.over[0]) || (draft && draft !== a.over[1])) { asked.current = null; return; }
    if (selected.size || draft) return;   // (what was open when it was asked for is just closing)
    const e = data.events.find((x) => x.id === a.event); if (!e) return;
    asked.current = null;
    const day = dayAt(Date.parse(e.start), zone);
    if (prefs.view === "days" && !prefs.weekends && isWeekend(day)) { go(day); onPrefs({ days: 1 }); }   // (a week without its weekend hasn't got it)
    panel.onChoose?.(e.id);
    requestAnimationFrame(() => document.querySelector(`[data-block="${CSS.escape(e.id)}"]`)?.scrollIntoView?.({ block: "center", inline: "nearest" }));
  }); // (every time: what's read arrives in its own time)
  const detail = { ...panel, onClose: clear, onChange: (e: ExternalEvent, patch: Partial<EventInput>) => change(e, patch), onRemove, onMove, onAnswer: edits.answer, onMoveTo: edits.moveTo, onCopy: (b: Block) => onMove([b.id], { days: 0, minutes: 0, copy: true }) };
  const menuOn = menu && blocks.find((b) => b.id === menu.id);
  return (
    <div className="kcal" data-view={prefs.view} data-narrow={narrow || undefined} data-open={open || undefined}>
      <SidePanel {...panel} />
      <div className="kcal-main">
        <CalendarBar {...panel} title={title} least={narrow ? (prefs.view === "days" && days.length === 1 ? dayShort(from).slice(4) : monthsLeast(from)) : undefined} onStep={step} onToday={toToday} onNew={onNew} scope={p.scope} onScope={p.onScope} />
        {/* (beside the calendars' names it's said already, each at its own) */}
        {!fit.sideOn && data.accounts.some((a) => a.warning) && <p className="kcp-missing" role="status">Some events may be missing. <button type="button" className="kcp-link" onClick={() => fit.onSide(true)}>See why</button></p>}
        <div className="kcal-body">{prefs.view === "month" ? <MonthGrid {...grid} /> : prefs.view === "list" ? <ListDays {...grid} /> : <TimeGrid {...grid} />}</div>
      </div>
      <DetailPanel {...detail} chosen={chosen} waiting={!!draft} />
      {draft && <QuickSheet {...panel} draft={draft.d} at={draft.at} kept={aside} onKept={onKept} onDraft={(d) => { if (draft.going) return; if (d.makes !== draft.d.makes) onPrefs({ makes: d.makes }); setDraft({ ...draft, d }); }} onClose={clear}
        onMakeEvent={async (key: string, e: EventInput, how?: SendHow) => {
          // (by the time there's an answer somebody may have closed it, or begun another: that one stays as it is)
          const { no, d } = draft, mine = () => alive.current && drafted.current?.no === no; setDraft({ ...draft, going: true });
          try { const made = await edits.create(key, e, how); if (mine()) { setDraft(null); if (!narrow) setSelected(new Set([made.id])); } }   // (on a phone it would come up over the days again)
          catch (x) { if (mine()) setDraft({ ...draft, going: undefined }); else keep(d); throw x; }
        }}
        onMakeTask={(t) => {
          const id = onCreateTask(t), to = t.assigneeId && t.assigneeId !== p.me ? p.people.find((x) => x.id === t.assigneeId) : undefined; setDraft(null);
          if (!prefs.tasks) onPrefs({ tasks: true });   // (left out of the view, it would be gone from under the hand)
          if (id && p.onTakeBack) done(`Added “${t.title}”${to ? ` for ${to.name}` : ""}`, () => p.onTakeBack!([id]));
        }} />}
      {menu && menuOn && <BlockMenu {...detail} block={menuOn} chosen={chosen} at={menu} onClose={() => setMenu(null)} />}
      {asking}<KeysList open={keysOn} onClose={() => setKeysOn(false)} make={!readOnly || !!firstCal} events={!!firstCal} />
      <BookingDesk {...panel} />
    </div>
  );
}
