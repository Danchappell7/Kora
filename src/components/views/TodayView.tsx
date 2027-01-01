/* ============================================================
   KANBO — Today › Day: the brief, the Daybeam, the suggested plan
   and the day canvas.
   One sentence reads you your day (each figure is a button), the
   Daybeam shows its shape, and Kanbo's suggested plan sits on the
   canvas as dashed ghosts. "Plan my day" (P) asks Kanbo to order the
   work, then makes the ghosts solid — with one Undo. The canvas, the
   Unplanned rail and their drop targets (lib/dnd: drag to plan) live in
   PlanView; the Daybeam's row here is a drop target too.
   The host's cards under the brief ("Get set up", the week's wins) fold
   to a row each beside the rail, side by side, so the day keeps its
   room; one you open stays open for the day. (The day also keeps a
   minimum of its own: what's above it scrolls away instead.) A new
   member's "Welcome to <workspace>" (0057) comes first.
   Kanbo noticed also carries a rollout's one next fix for its leads.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PlanView, useDayClock, dayEventsFor, type CaptureTemplates } from "./PlanView";
import { Daybeam, type BeamSegment } from "./Daybeam";
import { BriefCard, NoticedCard, TomorrowCard, BRIEF_CSS, type RailFocus } from "./TodayBrief";
import { Button, Icon, Kbd, StatusGlyph, projectIdentity } from "../primitives";
import { Popover } from "../primitives/Popover";
import { useToast } from "../Toast";
import { getProject } from "../../data/data";
import type { CaptureOptions } from "../../data/data";
import type { Task, ExternalEvent, CalEvent } from "../../data/types";
import {
  composeTodayBrief, ghostCandidates, ghostPlan, freeMinutes, plannedMinutes, placesHint, tomorrowPreview, WORK_START, WORK_END, type BriefFact,
} from "../../lib/brief";
import { noticedToday, type Noticed, type NoticedAction, type NoticedInput } from "../../lib/noticed";
import type { Risk } from "../../lib/radar";
import type { BusinessLead } from "../../lib/businesses";
import { BusinessLeadLine, useGuestRow } from "../businesses/Businesses";
import { readBig3 } from "../../lib/rituals";
import { durOf, fmtDuration, fmtTime, isPlaced, ghostPrefsKey, readGhostPrefs, writeGhostPrefs, todaysEvents, type GhostPrefs } from "./planCanvas";
import type { TodayUpdates } from "../updates/TodayUpdates";

export interface TodayViewProps {
  tasks: Task[];
  allTasks: Task[];
  events: ExternalEvent[];
  calendarConnected: boolean;
  currentUserId: string;
  userName?: string;
  captureDefaults: CaptureOptions;
  /** App applies the plan-state guard inside */
  onUpdate: (id: string, patch: Partial<Task>) => void;
  onCreate: (t: Task) => void;
  onOpen: (id: string) => void;
  onRank: () => Promise<"ai" | "heuristic" | "none">;
  ranking: boolean;
  onStartFocus: (taskId?: string) => void;
  onShutdown: () => void;
  onExtractFromMeeting?: (meetingTitle: string) => void;
  onConnectCalendar?: () => void;
  setup: { label: string; done: boolean; action: () => void }[];
  showSuggestions: boolean;
  riskCount?: number;
  onOpenRisks?: () => void;
  readOnly?: boolean;
  /* ---- optional extras (P02 may pass them; Today works without) ---- */
  /** "Open My tasks" from the empty rail */
  onOpenMyTasks?: () => void;
  /** workspace people and projects, for @mentions and #projects while capturing */
  members?: { id: string; name: string }[];
  projects?: { id: string; name: string }[];
  /** the first load: a skeleton instead of an empty day */
  loading?: boolean;
  /** Radar's risks (owners and admins): "Kanbo noticed" shows those touching your work */
  risks?: Risk[];
  /** "or tell Kanbo what's different today": opens Ask (⌘K) */
  onAsk?: () => void;
  /** you've shut down today: the brief says the day's closed, and the hero steps down */
  dayClosed?: boolean;
  /** after a shut down, the evening's (quiet) next step: tomorrow in Today › Week */
  onPlanTomorrow?: () => void;
  /* ---- 0048 (the host's cards; Today works without) ---- */
  /** the "Get set up" card (u1 SetupChecklist), in place of the "2 of 4 set up" chip */
  setupSlot?: TodayCardSlot;
  /** the week's wins card (u10 TodayWins), under the day's actions */
  winsSlot?: TodayCardSlot;
  /** "/" in the rail's capture field picks a template (the host's library and create path) */
  templates?: CaptureTemplates;
  /* ---- across businesses (Today works without) ---- */
  /** the line under the brief's words: All businesses on ("all"), the business that needs you most; off
   *  ("elsewhere"), another workspace that needs you, with a way to show them all */
  businessLead?: { lead: BusinessLead; mode: "all" | "elsewhere"; onShowAll?: () => void };
  /** your blocks on today's day in other businesses: busy time here, so Plan my day works round them */
  busyElsewhere?: CalEvent[];
  /** everyone the brief may name (All businesses: every workspace's people); `members` stay the ones a
   *  capture can name (the workspace it adds to) */
  names?: { id: string; name: string }[];
  /** All businesses, open on a workspace you're a guest in: no capture field (a capture adds there) */
  noCapture?: boolean;
  /* ---- goals (0052; Today works without) ---- */
  /** the goal of yours a task moves: the brief's one goal line */
  goalFor?: (task: Task) => { goalId: string; name: string; behind: boolean } | null;
  /** your key results behind pace: Kanbo noticed offers a one-tap check-in */
  goalsBehind?: NoticedInput["goalsBehind"];
  /** open a goal in the goal panel (`checkin`: with the composer out) */
  onOpenGoal?: (id: string, opts?: { checkin?: boolean }) => void;
  /* ---- 0053 (Today works without) ---- */
  /** your project updates due today or asked for: a line under the brief, a "Kanbo noticed" nudge, and the sheet they open */
  updates?: TodayUpdates;
  /* ---- 0055 (Today works without) ---- */
  /** work due while someone's away (components/availability useAwayNoticed): Kanbo noticed offers to move it */
  away?: { noticed: Noticed[]; onMove: (taskIds: string[], to: string, assignTo?: string) => void };
  /* ---- 0057 (Today works without) ---- */
  /** "Welcome to <workspace>" for someone who joined lately: the first card under the brief, and its line in the brief */
  welcomeSlot?: TodayCardSlot;
  welcomeLine?: ReactNode;
  /* ---- the iPhone and Android app (Today works without) ---- */
  /** what came while they were away, above the brief ("Since yesterday: 3 comments, 2 new tasks"): it opens the Inbox */
  since?: { line: string; onOpen: () => void };
  /** what the app offers by itself (components/phone/PhoneOffers): the first card under the brief */
  phoneSlot?: ReactNode;
  /** leading a team's rollout: Kanbo noticed's one next fix (lib/rollout healthNudge), and running it */
  rollout?: { noticed: Noticed[]; onFix: (fix: string) => void };
}

/** How Today folds a card under the brief: beside the rail, each card is one row until you open it (the day
 *  keeps its room); in one column (`null`: the page scrolls as a whole) it's shown in full. */
export interface TodayCardFold { folded: boolean; onFold: (folded: boolean) => void }
/** A card under the brief: as it is, or made for the fold Today gives it. */
export type TodayCardSlot = ReactNode | ((fold: TodayCardFold | null) => ReactNode);
type CardKey = "welcome" | "setup" | "wins";

/** "Not now" on a noticed card lasts the day, per person, on this device. */
const noticedKey = (me: string) => `kanbo-noticed:${me || "local"}`;
function readDismissed(me: string, day: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(noticedKey(me)) || "null");
    return v && v.day === day && Array.isArray(v.ids) ? v.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  } catch { return []; }
}
function writeDismissed(me: string, day: string, ids: string[]) {
  try { localStorage.setItem(noticedKey(me), JSON.stringify({ day, ids })); } catch { /* private mode: it lasts this visit */ }
}

// works outside the providers in isolated renders; in the app it's always there
function useOptionalToast() { try { return useToast(); } catch { return null; } }

const isEditable = (el: EventTarget | null) => {
  const n = el as HTMLElement | null;
  return !!n && typeof n.closest === "function" && (!!n.isContentEditable || !!n.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
};

const SETUP_HIDDEN_KEY = "kanbo-setup-hidden";

/** The cards you opened under the brief stay open for the day, per person, on this device. */
const cardsKey = (me: string) => `kanbo-today-cards:${me || "local"}`;
function readOpenCards(me: string, day: string): CardKey[] {
  try {
    const v = JSON.parse(localStorage.getItem(cardsKey(me)) || "null");
    return v && v.day === day && Array.isArray(v.open) ? v.open.filter((x: unknown): x is CardKey => x === "welcome" || x === "setup" || x === "wins") : [];
  } catch { return []; }
}
function writeOpenCards(me: string, day: string, open: CardKey[]) {
  try { localStorage.setItem(cardsKey(me), JSON.stringify({ day, open })); } catch { /* private mode: it lasts this visit */ }
}
type RankSource = Awaited<ReturnType<TodayViewProps["onRank"]>>;

const TODAY_CSS = `
.ktoday-lede { flex: none; padding: 24px var(--kp-gutter, 32px) 0; }
/* (the app) what came while they were away: one line, all of it to press */
.ktoday-since { display: flex; align-items: center; gap: 4px; max-width: 100%; min-height: 40px; margin: -8px 0 4px; padding: 0; border: 0; background: none; cursor: pointer; text-align: start;
  font: 500 14px/20px var(--font-ui, var(--font-display)); color: var(--ink-2); -webkit-tap-highlight-color: transparent; }
.ktoday-since > span { min-width: 0; }
.ktoday-since > svg { flex: none; color: var(--ink-3); }
/* under the brief card: the day's shape, and what Plan my day will do */
.ktoday-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 16px; min-height: 40px; margin-top: 16px; max-width: 920px; }
/* what Plan my day will do, and under it the one quiet switch for the suggestions (H's mouse path) */
.ktoday-hint { display: inline-flex; flex-direction: column; align-items: flex-start; justify-content: center; min-height: 40px;
  font: 500 12px/16px var(--font-ui, var(--font-display)); color: var(--ink-3); white-space: nowrap; }
.ktoday-toggle { display: inline-flex; align-items: center; gap: 6px; margin: 0 -4px; padding: 0 4px; min-height: 20px; border: 0; border-radius: var(--r-xs, 4px);
  background: none; cursor: pointer; font: inherit; color: var(--ink-3); transition: color var(--d-1, 90ms) var(--ease); }
.ktoday-toggle > span { text-decoration: underline dotted var(--ink-4); text-decoration-thickness: 1px; text-underline-offset: 3px; }
.ktoday-toggle:hover { color: var(--accent-text, var(--accent)); }
.ktoday-toggle:hover > span { text-decoration-color: currentColor; }
.ktoday-toggle .kkbd { height: 16px; min-width: 16px; padding: 0 4px; }
@media (hover: none), (pointer: coarse) { .ktoday-toggle .kkbd { display: none; } }
/* the button holds its idle and busy labels in one cell, so it keeps its width while
   Kanbo orders the day and nothing beside it jumps to a new line */
.ktoday-hero-label { display: inline-grid; }
.ktoday-hero-label > span { grid-area: 1 / 1; text-align: start; }
.ktoday-hero-label > [aria-hidden="true"] { visibility: hidden; }
.ktoday-beam { flex: 1 1 280px; min-width: 200px; }
/* the host's cards (Get set up, the week's wins): folded to a row each, side by side while they fit;
   one you open takes the whole width */
.ktoday-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 12px; max-width: 920px; margin-top: 16px; }
.ktoday-cards:empty { display: none; }
.ktoday-cards > * { min-width: 0; }
.ktoday-cards > :is(.ksetup, .kwins) { margin: 0; max-width: none; }
.ktoday-cards > :not([data-folded]) { grid-column: 1 / -1; }
.ktoday-setup { display: flex; margin-top: 12px; }
.ktoday-setup .kpill svg { margin-right: -2px; }
.ktoday-steps { padding: 6px 6px 4px; min-width: 268px; }
.ktoday-steps h3 { margin: 0 0 4px; padding: 0 4px; font: 500 12px/16px var(--font-ui, var(--font-display)); color: var(--ink-3); }
.ktoday-steps ul { margin: 0; padding: 0; list-style: none; }
.ktoday-step { display: flex; align-items: center; gap: 10px; min-height: 32px; padding: 0 4px; font: 500 13px/20px var(--font-ui, var(--font-display)); color: var(--ink); }
.ktoday-step[data-done="true"] > span:not(.kglyph) { color: var(--ink-3); text-decoration: line-through; text-decoration-color: var(--ink-4); }
.ktoday-step > span:not(.kglyph) { flex: 1; min-width: 0; }
.ktoday-link { flex-shrink: 0; height: 28px; padding: 0 8px; border: 0; border-radius: var(--r-sm, 6px); background: none; cursor: pointer;
  font: 500 12px/16px var(--font-ui, var(--font-display)); color: var(--accent-text, var(--accent)); }
.ktoday-link:hover { background: var(--fill-1); }
.ktoday-steps-foot { display: flex; justify-content: flex-end; margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--hairline); }
.ktoday-steps-foot .ktoday-link { color: var(--ink-3); font-weight: 500; }
.ktoday-skel { display: block; border-radius: var(--r-sm, 6px); background: var(--fill-2, var(--surface-2)); }
/* the skeleton keeps the day's own geometry: the rail beside the canvas while they fit
   side by side (PlanView stacks them under 920px), under it otherwise */
.ktoday-skeleton { --kp-gutter: var(--gutter, 32px); flex: 1; min-height: 0; display: flex; container-type: inline-size; overflow: hidden; }
.ktoday-skeleton-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.ktoday-skeleton-grid { position: relative; flex: 1; min-height: 540px; margin: 32px var(--kp-gutter) 0; overflow: hidden; }
.ktoday-skeleton-grid > div { position: absolute; left: 0; right: 0; display: flex; align-items: center; gap: 12px; }
.ktoday-skeleton-grid > div > .ktoday-skel { margin-left: 8px; flex-shrink: 0; }
.ktoday-skeleton-rule { flex: 1; height: 1px; background: var(--hairline); }
.ktoday-skeleton-rail { width: var(--rail-w, 360px); flex: none; padding: 20px; border-left: 1px solid var(--hairline); }
.ktoday-skeleton-row { display: flex; align-items: flex-start; gap: 10px; margin-top: 16px; }
@container (max-width: 919px) {
  .ktoday-skeleton-rail { display: none; }
}
@media (max-width: 799px) {
  .ktoday-lede { padding-top: 12px; }
  .ktoday-actions { margin-top: 12px; }
  .ktoday-hero-label > span { text-align: center; }
  .ktoday-hint { flex: 1; min-height: 0; }
  .ktoday-beam { flex: 1 1 100%; max-width: none; margin-left: 0; }
  .ktoday-skeleton .ktoday-actions > .skel { flex: 1 1 100%; height: var(--h-touch, 44px) !important; }
  .ktoday-skeleton { --kp-gutter: var(--gutter, 16px); }
}
@media (min-width: 600px) and (max-width: 799px) { .ktoday-skeleton .ktoday-actions > .skel { flex: 0 1 auto; } }
`;

/** "2 of 4 set up": the getting-started steps, tucked into a chip until they're done or hidden. */
function SetupChip({ steps }: { steps: TodayViewProps["setup"] }) {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(SETUP_HIDDEN_KEY) === "1"; } catch { return false; } });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const done = steps.filter((s) => s.done).length;
  if (hidden || steps.length === 0 || done === steps.length) return null;
  const hide = () => { try { localStorage.setItem(SETUP_HIDDEN_KEY, "1"); } catch { /* private mode */ } setOpen(false); setHidden(true); };
  return (
    <div className="ktoday-setup">
      <button ref={ref} type="button" className="kpill" data-tone="accent" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {done} of {steps.length} set up <Icon name="chevronDown" size={12} sw={2} />
      </button>
      <Popover open={open} anchorRef={ref} onClose={() => setOpen(false)} role="dialog" label="Getting set up" minWidth={280}>
        <div className="ktoday-steps">
          <h3>Getting set up</h3>
          <ul>
            {steps.map((s) => (
              <li key={s.label} className="ktoday-step" data-done={s.done || undefined}>
                <StatusGlyph status={s.done ? "done" : "todo"} readOnly />
                <span>{s.label}</span>
                {!s.done && <button type="button" className="ktoday-link" onClick={() => { setOpen(false); s.action(); }} aria-label={`${s.label}: set it up`}>Set up</button>}
              </li>
            ))}
          </ul>
          <div className="ktoday-steps-foot"><button type="button" className="ktoday-link" onClick={hide}>Hide</button></div>
        </div>
      </Popover>
    </div>
  );
}

/** The day's shape before its data: the brief, the action row and the canvas grid on
 *  the left, the rail's capture field and a few rows beside them (under them in one
 *  column), laid out as the day will be so nothing jumps when it arrives. */
function TodaySkeleton() {
  return (
    <div className="ktoday-skeleton" aria-busy="true" aria-label="Loading your day">
      <style>{TODAY_CSS}</style>
      <div className="ktoday-skeleton-main" aria-hidden="true">
        <div className="ktoday-lede">
          <div className="ktoday-skel" style={{ maxWidth: 920, height: 248, borderRadius: 20, padding: "28px 32px", background: "var(--bg-raised, var(--surface-raised))", boxShadow: "var(--e1)" }}>
            <span className="ktoday-skel skel" style={{ width: 220, height: 12 }} />
            <span className="ktoday-skel skel" style={{ width: "min(560px, 88%)", height: 32, marginTop: 20 }} />
            <span className="ktoday-skel skel" style={{ width: "min(460px, 70%)", height: 16, marginTop: 18 }} />
            <span className="ktoday-skel skel" style={{ width: 212, height: 40, marginTop: 32, borderRadius: "var(--r-md, 8px)" }} />
          </div>
          <div className="ktoday-actions">
            <span className="ktoday-skel ktoday-beam" style={{ height: 10, borderRadius: 999 }} />
          </div>
        </div>
        <div className="ktoday-skeleton-grid">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} style={{ top: i * 60 }}>
              <span className="ktoday-skel" style={{ width: 36, height: 10 }} />
              <span className="ktoday-skeleton-rule" />
            </div>
          ))}
        </div>
      </div>
      <div className="ktoday-skeleton-rail" aria-hidden="true">
        <span className="ktoday-skel skel" style={{ height: 40, borderRadius: "var(--r-md, 8px)" }} />
        <span className="ktoday-skel" style={{ width: 96, height: 14, marginTop: 28 }} />
        {[72, 58, 66].map((w, i) => (
          <div key={i} className="ktoday-skeleton-row">
            <span className="ktoday-skel" style={{ width: 16, height: 16, borderRadius: 999 }} />
            <span style={{ flex: 1 }}>
              <span className="ktoday-skel" style={{ width: `${w}%`, height: 12 }} />
              <span className="ktoday-skel" style={{ width: "40%", height: 10, marginTop: 8 }} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TodayView(props: TodayViewProps) {
  if (props.loading) return <TodaySkeleton />;
  return <TodayDay {...props} />;
}

function TodayDay({
  tasks, allTasks, events, calendarConnected, currentUserId, userName, captureDefaults, onUpdate, onCreate, onOpen,
  onRank, ranking, onStartFocus, onShutdown, onExtractFromMeeting, onConnectCalendar, setup, showSuggestions,
  riskCount, onOpenRisks, readOnly = false, onOpenMyTasks, members, projects, risks, onAsk, dayClosed = false, onPlanTomorrow,
  setupSlot, winsSlot, templates, businessLead, busyElsewhere, names, noCapture = false, goalFor, goalsBehind, onOpenGoal, updates, away,
  welcomeSlot, welcomeLine, rollout, since, phoneSlot,
}: TodayViewProps) {
  const toast = useOptionalToast();
  const { nowMin, day } = useDayClock();
  const me = currentUserId;
  const dayEvents = useMemo(
    () => {
      const own = dayEventsFor(calendarConnected, events);
      // time you've planned in your other businesses is taken here too
      return busyElsewhere?.length ? [...own, ...busyElsewhere].sort((a, b) => a.start - b.start) : own;
    },
    // `day` re-reads "today's" events after midnight
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [calendarConnected, events, day, busyElsewhere],
  );

  /* ----- what you've waved away today ----- */
  const prefsKey = ghostPrefsKey(me);
  const [prefs, setPrefsState] = useState<GhostPrefs>(() => readGhostPrefs(prefsKey, day));
  useEffect(() => { setPrefsState(readGhostPrefs(prefsKey, day)); }, [prefsKey, day]);
  const prefsRef = useRef(prefs); prefsRef.current = prefs;
  const setPrefs = useCallback((next: GhostPrefs) => { prefsRef.current = next; setPrefsState(next); writeGhostPrefs(prefsKey, next); }, [prefsKey]);
  const skip = useCallback((id: string) => {
    const p = prefsRef.current;
    if (!p.skipped.includes(id)) setPrefs({ ...p, skipped: [...p.skipped, id] });
  }, [setPrefs]);
  const unskip = useCallback((ids: string[]) => {
    const p = prefsRef.current;
    if (ids.some((id) => p.skipped.includes(id))) setPrefs({ ...p, skipped: p.skipped.filter((id) => !ids.includes(id)) });
  }, [setPrefs]);
  const unskipOne = useCallback((id: string) => unskip([id]), [unskip]);
  // Waving a task away lasts until you bring it back: put it (back) on today's
  // list — an Undo, "On Today" in the panel, Inbox's "Add to Today" — or onto the
  // day itself, and it's a candidate again.
  const planWas = useRef<Map<string, boolean> | null>(null);
  useEffect(() => {
    const was = planWas.current;
    planWas.current = new Map(tasks.map((t) => [t.id, !!t.planToday]));
    if (!was || prefsRef.current.skipped.length === 0) return;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    unskip(prefsRef.current.skipped.filter((id) => {
      const t = byId.get(id);
      return !!t && (isPlaced(t) || (!!t.planToday && was.get(id) === false));
    }));
  }, [tasks, unskip]);
  const ghostsOff = !showSuggestions || prefs.hidden;
  // All businesses: a task in a workspace you're a guest in stays where it is (Plan my day leaves it be)
  const guestRow = useGuestRow();
  const fixed = useMemo(() => tasks.filter(guestRow).map((t) => t.id), [tasks, guestRow]);
  const fixedRef = useRef(fixed); fixedRef.current = fixed;

  /* ----- the plan, the brief and the beam ----- */
  const plan = useMemo(() => ghostPlan(tasks, dayEvents, nowMin, { today: day, me, skip: fixed.length ? [...prefs.skipped, ...fixed] : prefs.skipped }),
    [tasks, dayEvents, nowMin, day, me, prefs.skipped, fixed]);
  const ghosts = readOnly || ghostsOff ? [] : plan.suggestions;
  // today's work you've waved away ("Not now", "Not today"): Plan my day leaves it be
  const setAside = useMemo(() => {
    if (!prefs.skipped.length) return 0;
    const skipped = new Set(prefs.skipped);
    return ghostCandidates(tasks, { today: day, me }).filter((t) => skipped.has(t.id)).length;
  }, [tasks, day, me, prefs.skipped]);
  const people = names ?? members;
  const brief = useMemo(() => composeTodayBrief({ tasks, events: dayEvents, nowMin, today: day, userName, riskCount, allTasks, me, members: people, projects, dayClosed, goalFor }),
    [tasks, dayEvents, nowMin, day, userName, riskCount, allTasks, me, people, projects, dayClosed, goalFor]);
  const planned = plannedMinutes(tasks);
  const free = freeMinutes(tasks, dayEvents, nowMin);
  const placedOpen = tasks.filter((t) => isPlaced(t) && t.status !== "done" && !t.archivedAt);
  const segments: BeamSegment[] = [
    ...dayEvents.map((e) => ({ start: e.start, end: e.end, title: e.title, kind: e.kind === "break" ? "break" as const : "meeting" as const })),
    ...placedOpen.map((t) => {
      const p = getProject(t.projectId);
      return { start: t.scheduled!, end: t.scheduled! + durOf(t), title: t.title, kind: "task" as const, color: p?.color, fill: p ? projectIdentity(p).fill : undefined };
    }),
    ...ghosts.map((g) => ({ start: g.start, end: g.end, title: tasks.find((t) => t.id === g.id)?.title ?? "", kind: "suggestion" as const })),
  ];
  const big3 = useMemo(() => readBig3(me), [me, day]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ----- Plan my day ----- */
  // Re-plan (when nothing's left to place): the blocks still ahead, except any
  // pinned to a time, are laid out afresh around what's changed. A day whose only
  // blocks are under way or behind you still reads as planned (Re-plan then just
  // re-orders and says nothing needed moving); only an empty day has nothing to do.
  // Once the working day is over there's nothing more to plan for today: the
  // brief counts what you finished, and the one action left is to close the day.
  const replannable = placedOpen.filter((t) => t.scheduled! > nowMin && !t.dueTime && !guestRow(t));
  // after the working day, or once you've shut it down: tomorrow takes over
  const evening = nowMin >= WORK_END || dayClosed;
  const mode: "plan" | "replan" | "none" | "evening" = evening ? "evening"
    : plan.suggestions.length > 0 || (plan.unplaced.length > 0 && replannable.length === 0) ? "plan"
    : placedOpen.length > 0 ? "replan" : "none";
  const tomorrowsPlan = `Tomorrow's plan starts at ${fmtTime(WORK_START)}`;
  const dayOver = dayClosed ? "You've closed today" : "The working day's done";
  const [ordering, setOrdering] = useState(false);
  const [landing, setLanding] = useState<Record<string, number> | undefined>();
  const [srMsg, setSrMsg] = useState("");
  const say = useCallback((m: string) => setSrMsg((p) => (p === m ? m + "​" : m)), []);
  const live = useRef({ tasks, dayEvents, day, me, mode, replannable });
  live.current = { tasks, dayEvents, day, me, mode, replannable };
  const busyRef = useRef(false);
  const landTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(landTimer.current), []);

  // P (or the button) asks Kanbo to order the work first. The plan is laid once React
  // has rendered what the ranking changed: its updates were queued ahead of this
  // request, so the render that carries the request carries the new scores too.
  const [commitReq, setCommitReq] = useState<{ source: RankSource } | null>(null);
  const notice = useCallback((msg: string) => { if (toast) toast.toast(msg); say(msg); }, [toast, say]);
  const planMyDay = useCallback(async () => {
    if (readOnly || busyRef.current) return;
    if (live.current.mode === "evening") { notice(`${dayOver}. ${tomorrowsPlan}.`); return; }
    if (live.current.mode === "none") return;
    busyRef.current = true; setOrdering(true);
    let source: RankSource = "none";
    try { source = await onRank(); } catch { /* ordering is a nicety: plan with the scores we have */ }
    setCommitReq({ source });
  }, [readOnly, onRank, notice, tomorrowsPlan, dayOver]);

  const commitPlan = (source: RankSource) => {
    busyRef.current = false; setOrdering(false);
    // plan from the latest tasks and the clock as it is now
    const { tasks: cur, dayEvents: evs, day: today, me: who, mode: m, replannable: again } = live.current;
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
    // the working day ended while Kanbo was ordering it: plan nothing (a Re-plan
    // now would find no room and take every block ahead off the day)
    if (m === "evening" || now >= WORK_END) { notice(`${dayOver}. ${tomorrowsPlan}.`); return; }
    const lift = new Set(m === "replan" ? again.map((t) => t.id) : []);
    const pool = lift.size ? cur.map((t) => (lift.has(t.id) ? { ...t, scheduled: null } : t)) : cur;
    // a block being re-laid is always a candidate, even one waved away earlier
    const next = ghostPlan(pool, evs, now, { today, me: who, skip: [...prefsRef.current.skipped.filter((id) => !lift.has(id)), ...fixedRef.current] });
    const byId = new Map(cur.map((t) => [t.id, t]));
    const moves = next.suggestions.filter((s) => byId.get(s.id)?.scheduled !== s.start || !byId.get(s.id)?.planToday);
    // A block that was lifted to be re-laid and no longer fits comes off the day,
    // back to Unplanned: left where it was, it would sit under whatever took its time.
    const bumped = next.unplaced.filter((t) => lift.has(t.id)).map((t) => t.id);
    const before = new Map([...moves.map((s) => s.id), ...bumped].map((id) => {
      const t = byId.get(id)!;
      return [id, { scheduled: t.scheduled ?? null, planToday: !!t.planToday }] as const;
    }));
    moves.forEach((s) => onUpdate(s.id, { scheduled: s.start, planToday: true }));
    bumped.forEach((id) => onUpdate(id, { scheduled: null }));

    const n = moves.length, off = bumped.length, left = next.unplaced.length - off;
    const mins = moves.reduce((a, s) => a + (s.end - s.start), 0);
    // a non-breaking hyphen: the toast wraps before "(on‑device", never inside it
    const onDevice = source === "heuristic" ? " (on‑device ordering)" : "";
    if (n > 0 || off > 0) {
      if (n > 0) {
        setLanding(Object.fromEntries(moves.map((s, i) => [s.id, i])));
        window.clearTimeout(landTimer.current);
        landTimer.current = window.setTimeout(() => setLanding(undefined), 240 + 40 * n + 80);
      }
      const bits: string[] = [];
      if (n > 0) bits.push(`${lift.size ? "Re-planned" : "Planned"} ${n} task${n === 1 ? "" : "s"} · ${fmtDuration(mins)}`);
      if (off > 0) bits.push(n > 0 ? `${off} back to Unplanned` : `Moved ${off} task${off === 1 ? "" : "s"} back to Unplanned`);
      if (left > 0) bits.push(`${left} for tomorrow`);
      const msg = bits.join(" · ") + onDevice;
      const undo = () => before.forEach((p, id) => onUpdate(id, p));
      if (toast) toast.action(msg, "Undo", undo, { ms: 10000 });
      say(msg);
    } else {
      notice(left > 0
        ? `Your day's full — ${left} task${left === 1 ? "" : "s"} moved to tomorrow's suggestions.`
        : "Your day is planned — nothing needed moving.");
    }
  };
  const commitRef = useRef(commitPlan); commitRef.current = commitPlan;
  useEffect(() => {
    if (!commitReq) return;
    setCommitReq(null);
    commitRef.current(commitReq.source);
  }, [commitReq]);

  const toggleSuggestions = useCallback(() => {
    // switched off for good in Settings: H can't bring them back, so say where they live
    if (!showSuggestions) { notice("Suggestions are switched off in Settings › Appearance."); return; }
    // nothing is suggested once the working day is over
    if (live.current.mode === "evening") { notice(`${dayOver}. ${tomorrowsPlan}.`); return; }
    const p = prefsRef.current;
    setPrefs({ ...p, hidden: !p.hidden });
    notice(p.hidden ? "Suggestions are back." : "Suggestions hidden for today. Press H or choose Show suggestions to bring them back.");
  }, [showSuggestions, setPrefs, notice, tomorrowsPlan, dayOver]);

  // P plans the day; H hides (or brings back) the suggestions. Never while typing,
  // with a modifier held, over a dialog, or when something else took the key ("g p").
  const keys = useRef({ planMyDay, toggleSuggestions });
  keys.current = { planMyDay, toggleSuggestions };
  useEffect(() => {
    if (readOnly) return;
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== "p" && k !== "h") return;
      if (isEditable(e.target) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      if (k === "p") void keys.current.planMyDay();
      else keys.current.toggleSuggestions();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [readOnly]);

  /* ----- the cards under the brief: folded beside the rail, unless you opened them today ----- */
  const [openCards, setOpenCards] = useState<CardKey[]>(() => readOpenCards(me, day));
  useEffect(() => { setOpenCards(readOpenCards(me, day)); }, [me, day]);
  const foldFor = (key: CardKey, stacked: boolean): TodayCardFold | null => stacked ? null : {
    folded: !openCards.includes(key),
    onFold: (folded) => {
      const next = folded ? openCards.filter((k) => k !== key) : [...openCards.filter((k) => k !== key), key];
      setOpenCards(next); writeOpenCards(me, day, next);
    },
  };
  const card = (slot: TodayCardSlot | undefined, key: CardKey, stacked: boolean): ReactNode =>
    typeof slot === "function" ? slot(foldFor(key, stacked)) : slot;

  /* ----- the brief's numbers: each narrows the rail (free time is outlined on the day) ----- */
  const [railFocus, setRailFocus] = useState<RailFocus | null>(null);
  const [freePulse, setFreePulse] = useState(0);
  const onFact = (f: BriefFact) => {
    if (f.kind === "free") setFreePulse((n) => n + 1);
    else if (f.kind !== "meetings") { const k = f.kind; setRailFocus((cur) => (cur === k ? null : k)); }
  };

  /* ----- Kanbo noticed ----- */
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed(me, day));
  useEffect(() => { setDismissed(readDismissed(me, day)); }, [me, day]);
  const updateNudge = updates?.noticed;
  const awayNudge = away?.noticed;
  const rolloutNudge = rollout?.noticed;
  const noticed = useMemo(() => readOnly ? [] : noticedToday({ tasks, allTasks, events: dayEvents, nowMin, today: day, me, members: people, risks, goalsBehind: onOpenGoal ? goalsBehind : undefined, dismissed, updates: updateNudge, away: awayNudge, rollout: rolloutNudge }),
    [readOnly, tasks, allTasks, dayEvents, nowMin, day, me, people, risks, goalsBehind, onOpenGoal, dismissed, updateNudge, awayNudge, rolloutNudge]);
  const dismiss = (n: Noticed) => {
    const next = [...dismissed.filter((x) => x !== n.id), n.id];
    setDismissed(next); writeDismissed(me, day, next);
    const undo = () => { const back = readDismissed(me, day).filter((x) => x !== n.id); setDismissed(back); writeDismissed(me, day, back); };
    if (toast) toast.action("Hidden for today", "Undo", undo);
    say(`Hidden for today: ${n.title}`);
  };
  const onNoticed = (n: Noticed, a: NoticedAction) => {
    if (a.kind === "open") onOpen(a.taskId);
    else if (a.kind === "risks") onOpenRisks?.();
    else if (a.kind === "goal") onOpenGoal?.(a.goalId);
    else if (a.kind === "checkin") {
      // the panel opens on the composer; once you've looked, it's done for today
      onOpenGoal?.(a.goalId, { checkin: true });
      const next = [...dismissed.filter((x) => x !== n.id), n.id];
      setDismissed(next); writeDismissed(me, day, next);
    } else if (a.kind === "update") updates?.open(a.projectId);
    else if (a.kind === "away") {
      // moved (the host's toast says so, with Undo): done for today
      away?.onMove(a.taskIds, a.to, a.assignTo);
      const next = [...dismissed.filter((x) => x !== n.id), n.id];
      setDismissed(next); writeDismissed(me, day, next);
    } else if (a.kind === "fix") rollout?.onFix(a.fix);
    else {
      const t = tasks.find((x) => x.id === a.taskId) ?? allTasks.find((x) => x.id === a.taskId);
      if (!t) return;
      const before = { planToday: !!t.planToday, scheduled: t.scheduled ?? null };
      const patch: Partial<Task> = a.kind === "place" ? { planToday: true, scheduled: a.start } : { planToday: true };
      onUpdate(t.id, patch);
      const msg = a.kind === "place" ? `“${t.title}” is on your day at ${fmtTime(a.start)}` : `“${t.title}” is on today's list`;
      if (toast) toast.action(msg, "Undo", () => onUpdate(t.id, before), { ms: 10000 });
      say(msg);
      const next = [...dismissed.filter((x) => x !== n.id), n.id];
      setDismissed(next); writeDismissed(me, day, next);
    }
  };

  /* ----- after hours: tomorrow instead of an empty evening ----- */
  const tomorrow = useMemo(() => {
    if (!evening) return null;
    const d = new Date(); d.setDate(d.getDate() + 1);
    // (the time you've planned in other businesses is today's, not tomorrow's)
    const tmrEvents = calendarConnected ? todaysEvents(events, d) : dayEventsFor(false, events);
    return tomorrowPreview(tasks, tmrEvents, day, me);
  }, [evening, calendarConnected, events, tasks, day, me]);

  const busy = ordering || ranking;
  const wontFit = plan.unplaced.length;
  const hidden = showSuggestions && prefs.hidden;
  const hint = mode === "evening" ? tomorrowsPlan
    : mode === "plan" ? (!showSuggestions ? "Plan my day places tasks in your free time"
      // there may be free time, just not enough of it in one piece for what's left
      : plan.suggestions.length === 0 ? `${wontFit} ${wontFit === 1 ? "task won't" : "tasks won't"} fit today`
      // (hidden or not, this is what P will do)
      : placesHint(plan.suggestions.length, plan.suggestions.reduce((a, s) => a + s.end - s.start, 0)))
    : mode === "replan" ? "Your day is planned"
    : setAside > 0 ? `Nothing to place · ${setAside} set aside for today`
    : "Nothing to place yet";
  // H's mouse path, under the hint while there are suggestions to hide or show
  const toggle = mode === "plan" && showSuggestions && plan.suggestions.length > 0;
  const idleLabel = mode === "replan" ? "Re-plan" : "Plan my day for me";
  const busyLabel = mode === "replan" ? "Re-planning…" : "Ordering your day…";

  const hero = readOnly ? null : mode === "evening" ? (
    dayClosed
      // closed: nothing left to push for today, so no purple; tomorrow is the quiet next step
      ? onPlanTomorrow ? <Button variant="secondary" size="lg" icon="calendar" onClick={onPlanTomorrow}>Plan tomorrow</Button> : null
      // the working day's over: closing it is what's left (the rail's own link steps aside)
      : <Button variant="hero" size="lg" icon="sunset" onClick={onShutdown}>Shut down my day</Button>
  ) : (
    <Button variant={mode === "plan" ? "hero" : "secondary"} size="lg" kbd="P" loading={busy} disabled={!busy && mode === "none"}
      icon={mode === "replan" ? "refresh" : "kanbo"} aria-keyshortcuts="P" onClick={() => void planMyDay()} data-tour="plan-day">
      <span className="ktoday-hero-label">
        <span aria-hidden={busy || undefined}>{idleLabel}</span>
        <span aria-hidden={!busy || undefined}>{busyLabel}</span>
      </span>
    </Button>
  );

  const lede = (drop: { start: number; end: number } | null, { stacked }: { stacked: boolean }) => (
    <section className="ktoday-lede" aria-label="Your day in brief">
      <style>{TODAY_CSS}</style>
      <style>{BRIEF_CSS}</style>
      {since && <button type="button" className="ktoday-since" onClick={since.onOpen}><span>{since.line}</span><Icon name="chevronRight" size={16} /></button>}
      <BriefCard brief={brief} nowMin={nowMin} railFocus={railFocus} onFact={onFact} onOpen={onOpen} onOpenRisks={onOpenRisks} onOpenGoal={onOpenGoal}
        hero={hero} onShowList={onOpenMyTasks} onAsk={onAsk}
        lead={(businessLead || updates?.line || welcomeLine) && <>
          {welcomeLine}
          {businessLead && <BusinessLeadLine lead={businessLead.lead} mode={businessLead.mode} focusTaskId={brief.focusTaskId} onOpen={onOpen} onShowAll={businessLead.onShowAll} />}
          {/* 0053: your project update is due (or a lead asked for it), Kanbo's draft ready */}
          {updates?.line}
        </>} />
      {updates?.sheet}
      <div className="ktoday-actions">
        {/* data-plan-beam: the beam's row takes a dragged task too (PlanView binds it as a drop target) */}
        <div className="ktoday-beam" data-plan-beam="">
          {/* the working day, unless something's planned outside it */}
          <Daybeam segments={segments} nowMin={nowMin} planned={planned} free={free} drop={drop}
            compact={!segments.some((s) => s.start < 8 * 60 || s.end > 18 * 60)} />
        </div>
        {!readOnly && hint && (
          <span className="ktoday-hint">
            <span>{hint}</span>
            {toggle && (
              <button type="button" className="ktoday-toggle" aria-keyshortcuts="H" onClick={toggleSuggestions}
                aria-label={hidden ? "Show suggestions" : "Hide suggestions for today"}>
                <span>{hidden ? "Show suggestions" : "Hide suggestions"}</span><Kbd>H</Kbd>
              </button>
            )}
          </span>
        )}
      </div>
      {setupSlot === undefined && !readOnly && <SetupChip steps={setup} />}
      {(setupSlot !== undefined || winsSlot !== undefined || welcomeSlot !== undefined || !!phoneSlot) && (
        <div className="ktoday-cards">
          {phoneSlot}
          {card(welcomeSlot, "welcome", stacked)}
          {card(setupSlot, "setup", stacked)}
          {card(winsSlot, "wins", stacked)}
        </div>
      )}
      <div role="status" aria-live="polite" className="sr-only">{srMsg}</div>
    </section>
  );

  return (
    <PlanView tasks={tasks} onUpdate={onUpdate} onCreate={onCreate} onOpen={onOpen} externalEvents={events}
      calendarConnected={calendarConnected} currentUserId={currentUserId} captureDefaults={captureDefaults}
      lede={lede} events={dayEvents} nowMin={nowMin} ghosts={ghosts} tomorrowIds={ghostsOff ? [] : plan.unplaced.map((t) => t.id)}
      skipped={prefs.skipped} onSkip={skip} onUnskip={unskipOne} landing={landing} readOnly={readOnly} noCapture={noCapture} templates={readOnly || noCapture ? undefined : templates}
      onStartFocus={onStartFocus} onExtractFromMeeting={onExtractFromMeeting} onConnectCalendar={onConnectCalendar}
      railFocus={railFocus} onRailFocus={setRailFocus} freePulse={freePulse} big3={big3}
      onOpenMyTasks={onOpenMyTasks} onShutdown={evening ? undefined : onShutdown} members={members} projects={projects}
      railTop={noticed.length > 0 ? <NoticedCard items={noticed} onAction={onNoticed} onDismiss={dismiss} /> : undefined}
      afterHours={tomorrow ? <TomorrowCard preview={tomorrow} onOpen={onOpen} /> : undefined} />
  );
}
