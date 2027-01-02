/* ============================================================
   KANBO — Calendar. Your days with their hours, a month, or a list:
   the calendars you've connected and your tasks on one page. This
   holds what the page is at (the day, what's chosen, what's being
   made) and carries out what its parts report; the grids draw, the
   panels show and ask (parts.ts says what each is handed).
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CalendarConnection, ExternalEvent, Project, Task } from "../../data/types";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { PHONE } from "../../lib/breakpoints";
import { loadHiddenCalendars, saveHiddenCalendars } from "../../lib/calendars";
import { reasonOf } from "../../lib/cal/api";
import { newKey } from "../../lib/cal/book";
import { blockDays, eventBlock, taskBlock } from "../../lib/cal/blocks";
import { addDays, addMonths, addWorkdays, clock, DAY_MIN, dayAt, dayFull, dayShort, instantOf, isWeekend, minuteAt, monthFull, monthGrid, monthOf, monthsFull, monthsLeast, monthsShort, weekStartOf } from "../../lib/cal/days";
import { minuteOf } from "../dnd/weekSlots";
import { durOf, isPlaced } from "../views/planCanvas";
import { movedTask, movedWhen, spotWhen, taskSpot } from "../../lib/cal/edit";
import { byOf } from "../../lib/cal/hit";
import { draftHere, draftSays, inputOf, madeForm, sameSpot, withSpot } from "../../lib/cal/draft";
import { staysWords } from "../../lib/cal/people";
import { HOUR_MAX, HOUR_MIN, keepAnchor, readAnchor, useCalPrefs, type CalPrefs } from "../../lib/cal/prefs";
import type { Block, Cal, Draft, DraftBlock, DraftMore, EventBlock, EventInput, SendHow, Spot } from "../../lib/cal/types";
import { useCalendar } from "../../lib/cal/useCalendar";
import { dayFor, draftIn, spotIn } from "../../lib/cal/zones";
import { getProject } from "../../data/data";
import { projectIdentity } from "../primitives";
import { canPrint } from "../../lib/native";
import { useToast } from "../Toast";
import { copyText } from "../rituals/shared";
import { useGuestRow } from "../businesses/Businesses";
import { BlockMenu } from "./BlockMenu";
import { BookingDesk } from "./booking/BookingDesk";
import { CalendarBar } from "./CalendarBar";
import { DetailPanel } from "./DetailPanel";
import type { MeetingScope } from "../meetings/meetingBus";
import { useCalKeys } from "./keys";
import { LIST_MAX, ListDays } from "./ListDays";
import { MonthGrid } from "./MonthGrid";
import { NOT_ADDED, type CalPerson, type GridProps, type MoveBy, type PanelProps } from "./parts";
import { useFit, useTaking } from "./panel/fit";
import { toTitle } from "./grid/useGestures";
import { travelDays } from "./grid/useSlide";
import { daysText } from "./panel/daysText";
import { held, inField, wentOn, type Held } from "./panel/held";
import { KeysList } from "./panel/KeysList";
import { Paper, usePaper } from "./panel/Paper";
import { carryOn, goes, goingNow, goOnWith, isOver, keptFor, onGoOn, putAside, sameOne, takeAside, useAside, withWords, writes, writtenBefore, wrote } from "./panel/unsaved";
import { useAnswer } from "./panel/useAnswer";
import { useColours } from "./panel/useColours";
import { useEdits } from "./panel/useEdits";
import { useMates } from "./panel/useMates";
import { useZones } from "./panel/useZones";
import { ZoneLine } from "./panel/Zones";
import { QuickSheet } from "./QuickSheet";
import { SidePanel } from "./SidePanel";
import { TimeGrid } from "./TimeGrid";
import { useAskHow } from "./useAskHow";
import { useAsked, type Asked } from "./useAsked";
import { useOpened } from "./useOpened";
import "./cal.css";

/** (Asked: an event it's asked for, or a wish, and that it has heard) */
export interface CalendarPageProps extends Asked {
  tasks: Task[]; projects: Project[]; people: CalPerson[]; me: string;
  connections: CalendarConnection[];
  /** false: they haven't been read yet, so there may be some. What was kept of an event waits for them */
  known?: boolean;
  scope: "mine" | "team"; onScope(s: "mine" | "team"): void;
  readOnly: boolean;
  onOpenTask(id: string): void; onPatchTask(id: string, p: Partial<Task>): void; onToggleTask(id: string): void;
  /** answers the new one's id (null: it couldn't be made) */
  onCreateTask(t: Partial<Task> & { title: string }): string | null | void;
  /** new ones, made a moment ago, taken back */
  onTakeBack?(ids: string[]): void;
  onOpenSettings(): void;
  /** opens this page again: for a message of its own that's still there on another one */
  onComeBack?(): void;
  /** what lies over this page (Settings) is closed first, with its own question about what isn't saved there */
  onUncover?(then: () => void): void;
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
/** the day a month is gone by: today, if it's in it, else its first */
const inMonth = (first: string, today: string) => (monthOf(today) === monthOf(first) ? today : first);
/** how many days a list begins with */
export const LISTED = 30;
/** days on either side that the grids have things for too: what comes in when they're carried sideways */
const BESIDE = 10;

/** it's being changed, and may come back under another id */
const working = new Set<string>(), during = async <T,>(id: string, f: () => Promise<T>): Promise<T> => { working.add(id); try { return await f(); } finally { working.delete(id); } };
/** What somebody's hand said of a new one's place. day: only that (pressed in a month); at: the hour too, or that it has none; long: also how long it is */
type Put = "day" | "at" | "long";
const SAYS: Put[] = ["day", "at", "long"], saysMore = (a?: Put, b?: Put): Put | undefined => (a && b ? SAYS[Math.max(SAYS.indexOf(a), SAYS.indexOf(b))] : a ?? b);
/** the one message about something new that was put aside */
const ASIDE = "kcal-aside";
export function CalendarPage(p: CalendarPageProps) {
  const { tasks, connections, readOnly, onPatchTask, onCreateTask } = p;
  useState(() => keptFor(p.me));
  const toast = useToast(), narrow = useMediaQuery(PHONE), guestRow = useGuestRow();
  const [prefs, onPrefs] = useCalPrefs(p.me), fit = useFit(prefs, onPrefs);
  // (what's here by day and minute goes along when the days go by another clock: `turned`, below)
  const turned = useRef<(from: string, to: string) => void>(() => undefined), [zonesOn, setZonesOn] = useState(false), zones = useZones(prefs, onPrefs, turned, useCallback(() => setZonesOn(true), [])), { zone, home } = zones;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const today = dayAt(now, zone), homeToday = dayAt(now, home);
  const [anchor, setAnchor] = useState(() => readAnchor() ?? today);
  // (carried sideways a week may begin on any day, until somebody steps or goes somewhere again)
  const [slid, setSlid] = useState(false), [listed, setListed] = useState(LISTED);
  const go = useCallback((day: string, carried?: boolean) => { setAnchor(day); setSlid(carried === true); if (!carried) setListed(LISTED); keepAnchor(day, dayAt(Date.now(), zone)); }, [zone]);
  const count = narrow ? Math.min(prefs.days, 3) : prefs.days;
  const days = useMemo(() => daysShown(prefs.view, anchor, count, prefs.startsOn, prefs.weekends, slid, listed), [prefs.view, anchor, count, prefs.startsOn, prefs.weekends, slid, listed]);
  const read = useColours(useCalendar(addDays(days[0], -BESIDE), addDays(days[days.length - 1], BESIDE), home, connections), prefs.colors), data = useMemo(() => withWords(read), [read]);
  const mates = useMates(data, prefs, onPrefs, p.people, addDays(days[0], -BESIDE), addDays(days[days.length - 1], BESIDE));

  /* ---- what's drawn ---- */
  const [hidden, setHidden] = useState(loadHiddenCalendars);
  const onHide = useCallback((key: string) => setHidden((was) => { const next = new Set(was); if (!next.delete(key)) next.add(key); saveHiddenCalendars(next); return next; }), []);
  const cals = useMemo(() => new Map<string, Cal>(data.accounts.flatMap((a) => a.calendars).map((c) => [c.key, c])), [data.accounts]);
  /** where something new goes, if it may go anywhere */
  const firstCal = useMemo(() => { const can = [...cals.values()].filter((c) => c.canWrite); return can.find((c) => c.key === prefs.defaultCal) ?? can.find((c) => c.primary) ?? can[0] ?? null; }, [cals, prefs.defaultCal]);
  /** no: which form it is; going: on its way to the calendar (it may be among the events already, so its block isn't drawn too); put: somebody put it
   *  where it is, by hand. The next half hour, for the New button or a key, is nobody's choice */
  const [draft, setDraft] = useState<{ d: Draft; at: DOMRect | null; no: number; going?: boolean; put?: Put } | null>(null), drafts = useRef(0);
  const [offers, setOffers] = useState<Spot[] | null>(null);
  /** the event somebody looked for: it's shown, also when they've said no to it and those are left out */
  const [called, setCalled] = useState<string | null>(null), [dating, setDating] = useState(false);
  const blocks = useMemo(() => {
    const out: Block[] = [], beside = prefs.view === "days" ? BESIDE : 0, first = addDays(days[0], -beside), last = addDays(days[days.length - 1], beside);
    for (const e of data.events) {
      const b = eventBlock(e, zone, cals, hidden);
      if (b && !hidden.has(b.cal) && (prefs.declined || e.mine !== "no" || e.id === called)) out.push(b);
    }
    if (prefs.tasks) for (const t of tasks) {
      // (thousands of tasks: only the ones on these days become blocks)
      const due = t.dueDate?.slice(0, 10);
      if (t.archivedAt || !(isPlaced(t) || (due && due >= first && due <= last))) continue;
      const proj = getProject(t.projectId), b = taskBlock(t, zone, homeToday, proj ? projectIdentity(proj).fill : "#6b7a90", !readOnly && !guestRow(t), p.me, home);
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
  }, [data.events, tasks, cals, hidden, prefs.declined, prefs.tasks, prefs.view, zone, home, homeToday, days, draft, offers, readOnly, guestRow, p.me, mates.blocks, called]);
  // (what's being carried may have left the days shown by the time it's let go: what was seen here stays known)
  const byId = useRef(new Map<string, Block>()); if (byId.current.size > 4000) byId.current.clear(); for (const b of blocks) byId.current.set(b.id, b);

  /* ---- what's chosen ---- */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set<string>()), { come, letGo } = useOpened(selected);
  const chosen = useMemo(() => {
    const some = blocks.filter((b) => selected.has(b.id)); if (some.length || selected.size !== 1) return some;
    // (somebody is typing in it, and it goes to a day that isn't shown, gets another id, or is deleted elsewhere: the box stays under their hands, and the next letters aren't keys)
    const [id] = selected, was = byId.current.get(id); return was && (inField() || working.has(id)) ? [was] : some;
  }, [blocks, selected]);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const drafted = useRef(draft); drafted.current = draft;
  // (something new with words in it is put aside, not thrown away: its message goes back to it, and so does a line in the next one)
  /** something new as the days here have it: it knows by which clock it was written (they may go by another one by now, or be looked through one) */
  const inZone = (d: Draft) => draftIn(d, d.clock ?? home, zone, dayAt(Date.now(), d.clock ?? home));
  const aside = useAside(), taken = useRef<(d?: Draft) => Draft | null>(() => null); taken.current = (it) => { const was = takeAside(it), d = was && inZone(was); toast.dismiss(ASIDE); return d && draftHere(d, { projects: p.projects, people: p.people, tasks: !readOnly }); };
  const latest = useRef({ made: data.made, today, firstCal, back: p.onComeBack, uncover: p.onUncover }); latest.current = { made: data.made, today, firstCal, back: p.onComeBack, uncover: p.onUncover }; const known = p.known !== false;
  const alive = useRef(true), keep = useCallback((d: Draft) => {
    if (!draftSays(d) || isOver()) return;
    const name = `“${d.title.trim() || "No title"}”`, not = () => `${name} isn't added yet${d.makes === "event" && !latest.current.firstCal ? ", and there's no calendar here to add it to" : ""}. Kanbo keeps it`, tell = (said: string) => {
      if (!alive.current && !latest.current.back) { toast.toast(`${said} in the calendar.`); return; }
      // (the message may be there longer than this page is: whichever is open then does it)
      toast.action(`${said}.`, "Go on", () => { const on = () => goOnWith(d, latest.current.back); if (latest.current.uncover) latest.current.uncover(on); else on(); }, { ms: 8000, key: ASIDE });
    };
    putAside(d);
    // (it was sent, and no answer came: it may be there, so that's looked up before anything is said)
    const by = d.clock ?? zone, look = d.key ? latest.current.made(d.key, d.sent?.cals) : null; if (!look) { tell(not()); return; }
    look.then((e) => {
      if (!e) { tell(not()); return; }
      const was = d.sent; toast.dismiss(NOT_ADDED);   // (that nobody could tell isn't so any more)
      if (!was || (d.cal && d.cal !== was.cals[0]) || was.said !== JSON.stringify(inputOf(d, by, by === zone ? latest.current.today : dayAt(Date.now(), by)))) { tell(`${name} was added as you first had it. Kanbo keeps what you changed since`); return; }
      if (takeAside(d)) toast.success(`${name} was added after all.`);   // (taken up again meanwhile: that's theirs to finish, and it's put right, not made twice)
    }, () => tell(`Kanbo couldn't find out whether ${name} was added. It keeps what you wrote`));
  }, [toast, zone]), keeps = useRef(keep), again = useRef<(d?: Draft, here?: boolean) => void>(() => undefined); keeps.current = keep;
  // (one that's on its way is being added: only if that fails is it put aside)
  const leave = useCallback(() => { const was = drafted.current; if (!was) return; setDraft(null); if (!was.going) keep(was.d); }, [keep]);
  useEffect(() => { writes(draft?.d ?? null); }, [draft]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; const was = drafted.current; if (was && !was.going) keeps.current(was.d); writes(null); }; }, []);
  useEffect(() => { writtenBefore(known).forEach(keep); }, [keep, known]);
  useEffect(() => onGoOn((d) => again.current(d)), []);
  /** the one that was just made, and the field somebody was still typing in */
  const [into, setInto] = useState<{ id: string; held: Held } | null>(null);
  const clear = useCallback(() => { setSelected(new Set()); leave(); setMenu(null); }, [leave]);
  const onSelect = useCallback<GridProps["onSelect"]>((id, how) => {
    leave();
    if (!id) { setSelected(new Set()); return; }
    if (!how?.add) letGo(id);   // (a finger, and Safari's mouse, leave the focus where it was)
    setSelected((was) => { if (!how?.add) return new Set([id]); const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  }, [leave, letGo]);

  /* ---- what's changed ---- */
  const { ask, asking } = useAskHow();
  const events = useRef(data.events); events.current = data.events;
  const edits = useEdits({ data, ask, toast, zone, now: useCallback((id: string) => events.current.find((e) => e.id === id), []), moved: useCallback((from: string, to: string) => { sameOne(from, to); setSelected((was) => (was.has(from) ? new Set([...was].map((x) => (x === from ? to : x))) : was)); }, []) }), { change, done } = edits;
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
  /** a place on these days by the clock that tasks go by */
  const atHome = useCallback((day: string, minute: number | null) => spotIn({ day, minute }, zone, home), [home, zone]);
  const onMove = useCallback((ids: string[], by: MoveBy) => {
    const some = ids.flatMap((id) => byId.current.get(id) ?? []), events = some.filter((b): b is EventBlock => b.kind === "event");
    const spot = (s: Spot): Spot => { const go = byOf({ allDay: s.minute == null }, by), m = go.minute !== undefined ? go.minute : s.minute == null ? null : s.minute + go.minutes, on = m == null ? 0 : Math.floor(m / DAY_MIN); return { ...s, at: undefined, day: addDays(s.day, by.days + on), minute: m == null ? null : m - on * DAY_MIN, ...(typeof go.minute === "number" && { days: undefined, length: prefs.length }) }; };
    if (some.some((b) => b.kind === "draft")) setDraft((d) => d && { ...d, put: saysMore(d.put, prefs.view === "month" ? "day" : "at"), d: withSpot(d.d, spot(d.d.spot), today) });
    const offered = new Set(some.filter((b) => b.kind === "offer").map((b) => b.id));
    if (offered.size && by.minute !== null) setOffers((o) => o && o.map((x, i) => (offered.has(`offer-${i}`) ? spot(x) : x)));
    if (by.copy) {
      const list = events.flatMap((b) => { const key = cals.get(b.cal)?.canWrite ? b.cal : firstCal?.key; return key ? [{ e: b.event, key, when: movedWhen(b.event, by, zone, prefs.length) }] : []; });
      if (list.length) void edits.copy(list).then((made) => { if (made.length && !narrow) { come(made[0].id); setSelected(new Set(made.map((e) => e.id))); } });
      return;
    }
    // (from where a task is drawn: a time that doesn't exist, the night the clocks go forward, is drawn an hour on)
    const tasked = some.flatMap((b) => { if (b.kind !== "task") return []; const go = byOf(b, by); const to = atHome(addDays(dayAt(b.start, zone), by.days), go.minute !== undefined ? go.minute : b.allDay ? null : minuteAt(b.start, zone) + go.minutes); return [{ t: b.task, patch: movedTask(b.task, to.day, to.minute, homeToday) }]; });
    if (events.length + tasked.length > 1) void edits.changeAll(events.map((b) => ({ e: b.event, patch: { when: movedWhen(b.event, by, zone, prefs.length) } })), () => tasked.flatMap((t) => putTasks([t]).map((back) => ({ name: t.t.title, back }))));
    else if (events[0]) void change(events[0].event, { when: movedWhen(events[0].event, by, zone, prefs.length) }, `Moved “${events[0].title}”`, "move");
    else if (tasked[0]) patchTasks(tasked, `Moved “${tasked[0].t.title}”`);
  }, [atHome, cals, change, come, edits, firstCal, homeToday, narrow, patchTasks, prefs.length, prefs.view, putTasks, today, zone]);
  const onResize = useCallback((id: string, spot: Spot) => {
    const b = byId.current.get(id); if (!b) return;
    // (whole days have no length: what it had stays, for when it's given a time again)
    if (b.kind === "draft") setDraft((d) => d && { ...d, put: "long", d: withSpot(d.d, { ...spot, length: spot.length || d.d.spot.length }, today) });
    else if (b.kind === "offer") setOffers((o) => o && o.map((x, i) => (`offer-${i}` === id ? spot : x)));
    else if (b.kind === "task") { const to = atHome(spot.day, spot.minute); patchTasks([{ t: b.task, patch: { ...movedTask(b.task, to.day, to.minute, homeToday), dur: spot.length } }], `“${b.title}” takes ${spot.length} minutes`); }
    else if (b.kind === "event") void change(b.event, { when: spotWhen(spot, zone, b.event.tz) }, `Changed “${b.title}”`, "move");
  }, [atHome, change, homeToday, patchTasks, today, zone]);
  const onDropTasks = useCallback((ids: string[], day: string | null, minute?: number | null) => {
    // (no day: off the calendar, still on its lists)
    if (day === null) {
      const some = ids.flatMap((id) => tasks.find((x) => x.id === id) ?? []);
      patchTasks(some.map((t) => ({ t, patch: { dueDate: undefined, dueTime: undefined, planToday: false, scheduled: null } })), some.length === 1 ? `“${some[0].title}” has no day any more` : `${some.length} tasks have no day any more`);
      return;
    }
    // (several go one after the other, as long as each takes. No time said: each keeps its own)
    let at = minute;
    const list = ids.flatMap((id) => { const t = tasks.find((x) => x.id === id); if (!t || t.status === "done") return []; const own = at === undefined ? taskSpot(t, homeToday)?.minute ?? null : null, to = own != null ? { day: dayFor(day, own, zone, home), minute: own } : atHome(day, at ?? null), patch = movedTask(t, to.day, to.minute, homeToday); if (at != null) at = Math.min(23 * 60 + 45, at + durOf(t)); return [{ t, patch }]; });
    patchTasks(list, list.length === 1 ? `Moved “${list[0].t.title}”` : `Moved ${list.length} tasks`);
  }, [atHome, home, homeToday, patchTasks, tasks, zone]);
  /** somebody tries to move or delete what can't be: why, once. (The same hand tries again at once) */
  const told = useRef(0), stays = (b: Block | undefined): boolean => {
    if (b?.kind !== "event" && b?.kind !== "task") return false;
    if (Date.now() - told.current > 4000) { told.current = Date.now(); toast.toast(b.kind === "task" ? "You can look at this task, but not change it." : staysWords(b.event, { people: p.people, writes: !!data.writes, mayAsk: data.accounts.find((a) => a.id === b.event.connectionId)?.mayAsk, open: selected.size === 1 && selected.has(b.id) })); }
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
  turned.current = (from, to) => {
    if (from === to) return;
    const t = Date.now(), was = dayAt(t, from), is = dayAt(t, to);
    if (anchor === was && !slid) { setAnchor(is); keepAnchor(is, is); }   // (somebody who's at today stays there)
    setDraft((d) => d && { ...d, d: draftIn(d.d, d.d.clock ?? from, to, was) }); setOffers((o) => o && o.map((x) => spotIn(x, from, to)));
  };
  /** One with words in it goes to a place somebody put the form at, and keeps what that said nothing of: its hour, its length. What said its time in its title goes, for it isn't true there */
  const onto = useCallback((d: Draft, spot: Spot, put: Put): Draft => withSpot(d, put === "day" ? { ...d.spot, at: undefined, day: spot.day } : put === "at" ? { ...spot, length: d.spot.length || spot.length, ...(spot.minute === null && d.spot.minute === null && { days: d.spot.days }) } : spot, today), [today]);
  const onDraw = useCallback((spot: Spot, at?: DOMRect, with_?: { title?: string; cal?: string | null; makes?: "event" | "task"; more?: DraftMore }, /** the page's own idea of a place, not somebody's */ own?: boolean, drawn?: boolean) => {
    if (offering) { if (spot.minute != null) setOffers((o) => [...(o ?? []), spot]); return; }
    if (readOnly && !firstCal) return;
    setSelected(new Set()); setMenu(null);
    // (one that's being written goes to the place just pressed, with everything in it)
    const on = drafted.current && !drafted.current.going ? drafted.current : null, was = on && draftSays(on.d) ? on.d : null;
    if (was && with_) keep(was);
    const put: Put | undefined = own || with_ ? undefined : prefs.view === "month" && (spot.days ?? 1) === 1 ? "day" : drawn ? "long" : "at";
    if (was && !with_) { if (put) setDraft({ d: onto(was, spot, put), at: at ?? null, no: on!.no, put }); else toTitle(); return; }   // (the next letters are its, not the page's keys)
    setDraft({ d: { makes: !firstCal ? "task" : readOnly ? "event" : prefs.makes, spot, title: "", cal: firstCal?.key ?? null, ...with_, clock: zone }, at: at ?? null, no: on && !was ? on.no : ++drafts.current, put });
  }, [firstCal, keep, offering, onto, prefs.makes, prefs.view, readOnly, zone]), onDrawn = useCallback<GridProps["onDraw"]>((spot, at, drawn) => onDraw(spot, at, undefined, false, drawn), [onDraw]);
  const nextSpot = useCallback((): Spot => {
    const day = days.includes(today) ? today : days[0], m = day === today ? Math.min(23 * 60, Math.ceil((Date.now() - instantOf(today, 0, zone)) / 1_800_000) * 30) : 9 * 60;
    return { day, minute: prefs.view === "month" ? null : m, length: prefs.length };
  }, [days, prefs.length, prefs.view, today, zone]);
  const onNew = useCallback(() => onDraw(nextSpot(), undefined, undefined, true), [onDraw, nextSpot]);
  const onMake = useCallback<NonNullable<PanelProps["onMake"]>>((spot, with_) => onDraw(spot ?? nextSpot(), undefined, with_ ?? {}), [onDraw, nextSpot]);

  /* ---- the way on ---- */
  // (days that were carried to begin on another one keep that: a whole screen on is the next one they see)
  // (a month that has today in it goes by today: the week that's looked at next is this one, and not its first)
  const step = useCallback((by: 1 | -1) => go(prefs.view === "month" ? inMonth(addMonths(monthOf(anchor) + "-01", by), today) : prefs.view === "list" ? addDays(anchor, by * 30) : stepFrom(anchor, days, by * count, prefs.weekends), prefs.view === "days" && slid), [anchor, count, days, go, prefs.view, prefs.weekends, slid, today]);
  /** one day on, as two fingers do it (a month and a list go on by themselves) */
  const slide = (by: 1 | -1) => (prefs.view === "days" && days.length > 1 ? go(addDays(days[0], travelDays(days, by, prefs.weekends)), true) : step(by));
  const toToday = useCallback(() => go(today), [go, today]);
  /** another way of showing it. Today, if it's among the days that are shown, stays: three days that end with it may begin in the month before, and that isn't the month somebody means */
  const onView = useCallback((next: Partial<CalPrefs>) => {
    const view = next.view ?? prefs.view, n = narrow ? Math.min(next.days ?? prefs.days, 3) : next.days ?? prefs.days;
    if (prefs.view === "days" && (view !== "days" || n !== count) && days.includes(today) && (view !== "days" || !daysShown(view, anchor, n, prefs.startsOn, prefs.weekends, slid).includes(today))) go(today);
    onPrefs(next);
  }, [anchor, count, days, go, narrow, onPrefs, prefs.days, prefs.startsOn, prefs.view, prefs.weekends, slid, today]);
  const open = !!draft || chosen.some((b) => b.kind !== "offer"), seen = useTaking(fit, open, clear, p.me);
  /** A key is about to change or delete a block. While another one is open this one only opens, and nothing is done to it before it has been seen: true */
  const onFirst = (id: string): boolean => {
    const b = byId.current.get(id); if (!open || !b || id === "draft" || selected.has(id)) return false;
    onSelect(id); toast.toast(`“${b.title.trim() || "No title"}” is open now. Press again for this one.`); return true;
  };
  const [keysOn, setKeysOn] = useState(false);
  useCalKeys({
    zones: zones.ask, step, slide, today: toToday, fresh: onNew, undo: edits.undo, help: () => setKeysOn(true), date: () => setDating(true), panel: (w) => (w === "left" ? seen.onSide(!seen.sideOn) : fit.onDetail(!fit.detailOn)),
    close: () => { if (draft || chosen.length) { clear(); return; } if (mates.clear()) return; if (fit.side === "over" && fit.sideOn) fit.onSide(false); else if (fit.detail === "over" && fit.detailOn) fit.onDetail(false); else if (zones.look && !document.querySelector(".kdesk")) zones.to(null); else return false; },
    show: (v) => onView(typeof v === "number" ? { view: "days", days: v } : { view: v }), taller: (by) => onPrefs({ hourPx: Math.min(HOUR_MAX, Math.max(HOUR_MIN, prefs.hourPx + by * 8)) }),
    remove: (on) => { if (on && onFirst(on)) return true; const it = on && !selected.has(on) ? blocks.filter((b) => b.id === on) : chosen; if (!it.some((b) => b.kind === "offer" || (b.kind === "event" && b.movable))) return stays(it.find((b) => b.kind === "event")) || toOpen(it.find((b) => b.kind === "task")); void onRemove(it); return true; },
  });
  /** somebody wants to see this day (a whole month: as much of it as is shown). One that's left out of the view, with the weekends off, comes by itself */
  const leftOut = (day: string) => prefs.view !== "list" && !prefs.weekends && !(prefs.view === "days" && count === 1) && isWeekend(day);
  const show = (day: string, month?: boolean) => { if (!leftOut(day)) go(day); else if (month) go(addWorkdays(day, 1)); else { go(day); onPrefs({ view: "days", days: 1 }); } };
  /** One from before, gone on with: as it stood, on its own day, unless the form that's open was put somewhere by hand since. here: in that form, which is
   *  empty. (Under its own id still: if it was made after all, and only the answer got lost, that one is changed and no second one made) */
  again.current = (d, here) => {
    const was = taken.current(d), on = drafted.current && !drafted.current.going ? drafted.current : null; if (!was) return;
    // (one that's being written just now is kept in its turn)
    const full = !!on && draftSays(on.d), put = full ? undefined : on?.put; if (full) keep(on!.d);
    if (!put && (prefs.view === "month" || !days.includes(was.spot.day) || leftOut(was.spot.day))) show(was.spot.day);
    setSelected(new Set()); setDraft({ d: put ? onto(was, on!.d.spot, put) : was, at: put ? on!.at : null, no: here && on ? on.no : ++drafts.current, put });
  };
  const from = prefs.view === "month" ? anchor : days[0], to = prefs.view === "month" || prefs.view === "list" ? from : days[days.length - 1];
  const title = prefs.view === "days" && days.length === 1 ? (narrow ? dayShort : dayFull)(from) : narrow ? monthsShort(from, to, today) : monthsFull(from, to);

  const grid: GridProps = {
    days, at: anchor, onAt: go, today, now, zone, zones, prefs, onPrefs, blocks, selected, narrow, readOnly: readOnly && !firstCal, onSelect, onDraw: onDrawn, onMove, onResize, onDropTasks, onToggleTask: p.onToggleTask,
    onStuck: (id) => { stays(byId.current.get(id)); }, onFirst,
    onMenu: (id, at) => { letGo(id); setSelected((was) => (was.has(id) ? was : new Set([id]))); setMenu({ id, ...at }); },
    onOpenDay: (day) => { go(day); onPrefs({ view: "days", days: 1 }); }, onTravel: (n) => { if (prefs.view === "month") step(n < 0 ? -1 : 1); else { if (prefs.view === "list") setListed((l) => l - n); go(addDays(days[0], n), true); } },
    makes: offering ? "offer" : !firstCal ? "task" : readOnly ? "event" : prefs.makes, newColor: offering || !firstCal || (prefs.makes === "task" && !readOnly) ? undefined : firstCal.color, onRemoveOffer: (id) => { setOffers((o) => o && o.filter((_, i) => `offer-${i}` !== id)); setSelected(new Set()); }, onMore: () => setListed((l) => Math.min(l + LISTED, LIST_MAX)),
  };
  const panel: PanelProps = {
    data, prefs, onPrefs, zone, zones, today, now, narrow, readOnly, anchor, days, onGo: show, hidden, onHide, tasks, projects: p.projects, people: p.people, me: p.me,
    onOpenTask: p.onOpenTask, onPatchTask: patchTask, onToggleTask: p.onToggleTask, onOpenSettings: p.onOpenSettings, offers, onOffers: setOffers,
    fit: seen, mates, onMake: readOnly && !firstCal ? undefined : onMake, onPlace: readOnly ? undefined : onDropTasks, onExtract: p.onExtract, meeting: p.meeting,
    onChoose: (id, middle) => {
      const b = blocks.find((x) => x.id === id), on = b && blockDays(b, zone);
      if (!on || !days.some((d) => d >= on.first && d <= on.last && !leftOut(d))) { const e = data.events.find((x) => x.id === id), t = tasks.find((x) => x.id === id); if (e || t) show(e ? (e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), zone)) : dayAt(taskBlock(t!, zone, homeToday, "", false, undefined, home)?.start ?? Date.now(), zone)); }
      leave(); come(id, middle); setSelected(new Set([id]));
    },
  };
  const paper = usePaper(), copyDays = async () => {
    const text = daysText(blocks, days.filter((d) => !leftOut(d)), zone, prefs.twelve, zones.look);
    if (!text) toast.toast(days.length === 1 ? "There's nothing on this day to copy." : "There's nothing on these days to copy."); else if (await copyText(text)) toast.success(days.length === 1 ? "This day is copied" : "These days are copied"); else toast.error("Kanbo couldn't copy them. Your browser may not allow it.");
  };
  /* ---- what it's asked for from somewhere else: an event, or one of its commands ---- */
  useAsked(p, { panel, data, prefs, onPrefs, zone, days, hidden, selected, draft, clear, go, show, say: toast.toast, onShow: setCalled, may: !!firstCal, onNew: () => onMake(undefined, { makes: "event" }), onDate: () => setDating(true) });
  const choose = panel.onChoose!, onAnswer = useAnswer({ data, ask, toast, done, final: edits.final, lost: edits.lost, people: p.people, now: (id) => events.current.find((e) => e.id === id), declined: prefs.declined, show: (e) => { onPrefs({ declined: true }); choose(e.id); } });
  const detail = { ...panel, onClose: clear, onShow: setCalled, onChange: (e: ExternalEvent, patch: Partial<EventInput>) => during(e.id, () => change(e, patch)), onRemove, onMove, onAnswer, onMoveTo: (e: ExternalEvent, key: string) => during(e.id, () => edits.moveTo(e, key)), onCopy: (b: Block) => onMove([b.id], { days: 0, minutes: 0, copy: true }) };
  const menuOn = menu && blocks.find((b) => b.id === menu.id);
  return (
    <div className="kcal" data-view={prefs.view} data-narrow={narrow || undefined} data-open={open || undefined}>
      <SidePanel {...panel} />
      <div className="kcal-main">
        <CalendarBar {...panel} onPrefs={onView} title={title} least={narrow ? (prefs.view === "days" && days.length === 1 ? dayShort(from).slice(4) : monthsLeast(from)) : undefined} onPrint={canPrint() ? paper.print : undefined} onCopyDays={() => void copyDays()} onStep={step} onToday={toToday} onNew={onNew} dating={dating} onDating={setDating} scope={p.scope} onScope={p.onScope} />
        {/* (beside the calendars' names it's said already, each at its own) */}
        {!fit.sideOn && data.accounts.some((a) => a.warning) && <p className="kcp-missing" role="status">Some events may be missing. <button type="button" className="kcp-link" onClick={() => fit.onSide(true)}>See why</button></p>}
        <ZoneLine zones={zones} now={now} prefs={prefs} narrow={narrow} asking={zonesOn} onAsked={() => setZonesOn(false)} />
        <div className="kcal-body">{prefs.view === "month" ? <MonthGrid {...grid} /> : prefs.view === "list" ? <ListDays {...grid} /> : <TimeGrid {...grid} />}</div>
      </div>
      <DetailPanel {...detail} known={known} chosen={chosen} waiting={!!draft} into={into} />
      {draft && <QuickSheet key={draft.no} {...panel} draft={draft.d} at={draft.at} kept={aside && (known || aside.makes === "task") ? aside : null} onKept={() => again.current(undefined, true)} onDraft={(d) => {
        // (on its way: what's typed now goes with it all the same. Where it's going, and what it is, are settled)
        if (draft.going) { if (d.makes === draft.d.makes) setDraft({ ...draft, d: { ...d, cal: draft.d.cal } }); return; }
        if (d.makes !== draft.d.makes) onPrefs({ makes: d.makes }); const a = draft.d.spot, b = d.spot; setDraft({ ...draft, d, put: d.title !== draft.d.title || sameSpot(b, a) ? draft.put : saysMore(draft.put, b.length !== a.length || (b.days ?? 1) !== (a.days ?? 1) ? "long" : b.minute !== a.minute ? "at" : "day") });
      }} onClose={clear}
        onMakeEvent={async (key: string, e: EventInput, how?: SendHow) => {
          // (by the time there's an answer somebody may have closed it, or begun another: that one stays as it is)
          // (its id is the form's: sent again after no answer, in other words too, it's the same event)
          const { no, d: { sent: had } } = draft, id = draft.d.key ?? newKey(), said = JSON.stringify(e), only = !had || (had.cals.join() === key && had.said === said);
          const d = { ...draft.d, key: id, sent: { cals: [...new Set([...(had?.cals ?? []), key])], said: only ? said : "" } }, mine = () => alive.current && drafted.current?.no === no, then = held(); goes(d); setDraft({ ...draft, d, going: true });
          /** as it is by now: somebody may have gone on typing in it */
          const newest = () => (drafted.current?.no === no && drafted.current.going ? drafted.current.d : goingNow(id) ?? d);
          try {
            const made = await edits.create(key, e, how, d.key); toast.dismiss(NOT_ADDED); const now = draftIn(newest(), newest().clock ?? zone, zone, today), more = now !== d && carryOn(made, madeForm(now, zone, today), madeForm(d, zone, today), zone);
            // (on a phone it would come up over the days again, unless there's more of it to save)
            if (mine()) {
              const at = held(), on = more || wentOn(then, at); letGo(made.id); flushSync(() => { setInto(at && on ? { id: made.id, held: at } : null); setDraft(null); if (!narrow || on) setSelected(new Set([made.id])); }); setInto(null);
              // (the form had the focus: its event has it now, where Backspace isn't "delete this")
              if (document.activeElement === document.body) document.querySelector<HTMLElement>(".kcal-detail")?.focus({ preventScroll: true });
            }
          } catch (x) {
            // (refused outright, it isn't there from this time)
            const now = reasonOf(x) === "unavailable" ? newest() : { ...newest(), sent: had }; if (mine()) setDraft((was) => was && { ...was, d: now, going: undefined }); else keep(now); throw x;
          } finally { wrote(id); }
        }}
        onMakeTask={(it) => {
          const to_ = it.dueDate && it.dueTime ? atHome(it.dueDate.slice(0, 10), minuteOf(it.dueTime)) : null, t = to_ ? { ...it, dueDate: to_.day, dueTime: clock(to_.minute!) } : it;
          const id = onCreateTask(t), to = t.assigneeId && t.assigneeId !== p.me ? p.people.find((x) => x.id === t.assigneeId) : undefined; setDraft(null);
          if (!prefs.tasks) onPrefs({ tasks: true });   // (left out of the view, it would be gone from under the hand)
          if (id && p.onTakeBack) done(`Added “${t.title}”${to ? ` for ${to.name}` : ""}`, () => p.onTakeBack!([id]));
        }} />}
      {menu && menuOn && <BlockMenu {...detail} block={menuOn} chosen={chosen} at={menu} onClose={() => setMenu(null)} />}
      {asking}<KeysList open={keysOn} onClose={() => setKeysOn(false)} make={!readOnly || !!firstCal} events={!!firstCal} view={prefs.view} />
      <BookingDesk {...panel} />
      {paper.on > 0 && <Paper key={`paper-${paper.on}`} p={grid} month={monthFull(anchor)} />}
    </div>
  );
}
