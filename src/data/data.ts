/* ============================================================
   KANBO — mock data (mirrors the real Supabase schema + a few
   forward-looking fields: tags, aiScore, aiReason, focusMin)
   ============================================================ */

import type {
  Member, Workspace, Project, TagDef, Task, CalEvent,
  Status, Priority, EnergyKind, StatusMeta, PriorityMeta, EnergyMeta, Recurrence,
  Activity, Goal, GoalCheckin, GoalLink, Portfolio, PortfolioUpdate, StatusUpdate, UpdateComment, WorkspaceEvent, AutomationRule, FormDef,
  ProjectMember, ProjectRole,
} from "./types";
import { isSupabaseConfigured } from "../lib/backend";
import { demoDayCalendar } from "./demoCalendars";
import { parseTask, tidyTitle, type NlpKind, type ParsedTask } from "../lib/nlp";
import { spectrumColor } from "../lib/projectIdentity";
import { projectPct } from "../lib/countRules";
import { periodRange, quarterOf, type PeriodRange } from "../lib/goalPeriods";
import { daysBetweenISO, nextDueDateFrom, parseLocalDay, seriesAnchorDay, shiftISO } from "../../supabase/functions/_shared/recurrence.ts";

/* Real "today" (midnight, local) — drives all relative due-date math.
   It is ONE Date object that refreshClock() (below, next to NOW_MIN) moves
   forward IN PLACE, so every importer holding this reference sees the new day
   in a tab left open overnight. Never mutate it anywhere else — copy it
   (`new Date(KANBO_TODAY)`) before doing date arithmetic. */
export const KANBO_TODAY: Date = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

/* Local "YYYY-MM-DD" — avoids the UTC off-by-one that toISOString() causes in
   timezones ahead of UTC. All due-date math below parses dates as local. */
export function toLocalISO(d: Date): string {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
/* today's local "YYYY-MM-DD" — handy as a memo dependency so derived date
   buckets recompute when the day rolls over */
export function todayISO(): string { return toLocalISO(KANBO_TODAY); }

export type DuePreset = "today" | "tomorrow" | "weekend" | "nextweek";
export const DUE_PRESETS: { kind: DuePreset; label: string }[] = [
  { kind: "today", label: "Today" }, { kind: "tomorrow", label: "Tomorrow" },
  { kind: "weekend", label: "Weekend" }, { kind: "nextweek", label: "Next week" },
];
export function presetDate(kind: DuePreset): string {
  const d = new Date(KANBO_TODAY);
  if (kind === "tomorrow") d.setDate(d.getDate() + 1);
  else if (kind === "weekend") d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7)); // upcoming Saturday
  else if (kind === "nextweek") d.setDate(d.getDate() + 7);
  return toLocalISO(d);
}

export function dayOffset(n: number): string {
  const d = new Date(KANBO_TODAY);
  d.setDate(d.getDate() + n);
  return toLocalISO(d);
}

/* The date maths lives in one place, shared with the REST API and the MCP server. */
export { seriesAnchorDay };
/* Advance a due date by one recurrence step (from the due date, or today). See recurrence.ts. */
export function nextDueDate(iso: string | undefined, recurrence: Recurrence, anchorDay?: number): string {
  return nextDueDateFrom(iso, recurrence, KANBO_TODAY, anchorDay);
}

/* The next instance of a recurring task: same work and people, fresh state.
   Everything that belonged to the finished occurrence is reset — time logged
   (so timesheets and billable totals don't double count), reactions, comment
   count, the plan slot, completion/archive stamps and dependencies (they point
   at this occurrence's blockers and aren't persisted on insert). startDate
   moves by the same number of days as the due date, so a Timeline bar keeps
   its length instead of stretching back to the first occurrence. A monthly
   series carries its day in originalDueDate (see seriesAnchorDay), so one due
   on the 31st goes 31 Jan → 28 Feb → 31 Mar, not 28 Feb → 28 Mar for good. */
export function nextOccurrence(t: Task, id: string, anchorDay?: number): Task {
  const recurrence = t.recurrence ?? "none";
  const anchor = anchorDay != null && Number.isFinite(anchorDay) ? anchorDay : seriesAnchorDay(t);
  const dueDate = nextDueDate(t.dueDate, recurrence, anchor);
  const shift = daysBetweenISO(t.dueDate ?? toLocalISO(KANBO_TODAY), dueDate);
  // the date that holds the series' day: the remembered one if it's the anchor, else this due date
  const dayOf = (iso?: string): number | undefined => (iso ? parseLocalDay(iso)?.getDate() : undefined);
  const seriesDate = t.originalDueDate && dayOf(t.originalDueDate) === anchor ? t.originalDueDate : t.dueDate;
  return {
    ...t,
    id,
    status: "todo",
    dueDate,
    startDate: t.startDate ? shiftISO(t.startDate, shift) : undefined,
    originalDueDate: recurrence === "monthly" ? seriesDate : undefined,
    completedAt: undefined,
    archivedAt: undefined,
    createdAt: undefined,
    scheduled: null,
    planToday: false,
    comments: 0,
    reactions: undefined,
    loggedHours: undefined,
    dependencies: [],
    subtasks: t.subtasks.map((s) => ({ ...s, done: false })),
  };
}

/* Carry a recurring task's sub-tasks (child tasks) to its next occurrence:
   fresh ids, back to to-do, re-parented onto `next`, and their dates moved by
   the same number of days as the parent's due date. Archived children stay
   behind, and so do children that repeat on their own: they already spawn
   their own next occurrence under the old parent, so cloning them here would
   duplicate them. `next.id` must be the new parent's SAVED id. */
export function nextOccurrenceChildren(children: Task[], prev: Task, next: Task, makeId: () => string): Task[] {
  const shift = daysBetweenISO(prev.dueDate ?? toLocalISO(KANBO_TODAY), next.dueDate ?? toLocalISO(KANBO_TODAY));
  return children
    .filter((c) => c.parentId === prev.id && !c.archivedAt && (c.recurrence ?? "none") === "none")
    .map((c) => ({
      ...c,
      id: makeId(),
      parentId: next.id,
      projectId: next.projectId,
      workspaceId: next.workspaceId,
      status: "todo" as Status,
      dueDate: c.dueDate ? shiftISO(c.dueDate, shift) : undefined,
      startDate: c.startDate ? shiftISO(c.startDate, shift) : undefined,
      originalDueDate: undefined,
      completedAt: undefined,
      createdAt: undefined,
      scheduled: null,
      planToday: false,
      comments: 0,
      reactions: undefined,
      loggedHours: undefined,
      dependencies: [],
      subtasks: c.subtasks.map((s) => ({ ...s, done: false })),
    }));
}

/** The signed-in person's avatar colour: light enough for dark initials to
 *  pass contrast (the old violet, oklch(0.585 0.196 264), managed 3.98:1). */
export const SELF_COLOR = "oklch(0.72 0.14 264)";

/* `let` (not `const`) so the authenticated user can replace the demo "self"
   member at runtime via setSelfMember — ES-module live bindings mean every
   importer sees the update. Teammates stay as seeded reference data. */
export let MEMBERS: Member[] = [
  { id: "m-self", name: "Daniel Okai", email: "daniel@foundrise.example", type: "self", color: SELF_COLOR },
  { id: "m-1", name: "Maya Lin", email: "maya@foundrise.example", type: "team", color: "oklch(0.74 0.14 230)" },
  { id: "m-2", name: "Theo Vance", email: "theo@foundrise.example", type: "team", color: "oklch(0.78 0.15 70)" },
  { id: "m-3", name: "Sana Rao", email: "sana@foundrise.example", type: "team", color: "oklch(0.74 0.16 305)" },
  { id: "m-4", name: "Idris Bell", email: "idris@partner.example", type: "external", color: "oklch(0.7 0.13 20)" },
  // 0058: two guests, each on one project: a freelance designer at Foundrise, an accountant at Rillbrook
  { id: "m-5", name: "Ana Ruiz", email: "ana@studioruiz.example", type: "external", color: "oklch(0.74 0.13 175)" },
  { id: "m-6", name: "Leah Price", email: "leah@pricebooks.example", type: "external", color: "oklch(0.76 0.12 120)" },
];

/* A demo business's logo: its letter on a rounded tile in its own colour (a data:
   URI, as an uploaded logo's URL would be), so each business is told apart at a glance. */
const demoLogo = (letter: string, from: string, to: string, mark = ""): string => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
  + `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`
  + `<rect width="64" height="64" rx="14" fill="url(#g)"/>${mark}`
  + `<text x="32" y="44" text-anchor="middle" font-family="Inter,Helvetica,Arial,sans-serif" font-size="34" font-weight="700" fill="#fff">${letter}</text></svg>`);

/* The demo's update days (0053), set from today so there's always something to show:
   Foundrise's falls today (your launch update is due, and Platform Infra, which has never
   posted, reads "Update missing"); Courtside Padel's was five days ago (the clubhouse
   fit-out's update is missing). A weekend reads as Friday. Rillbrook keeps the default. */
const demoUpdateDay = (offset: number): number => {
  const d = new Date(KANBO_TODAY);
  d.setDate(d.getDate() + offset);
  const iso = d.getDay() === 0 ? 7 : d.getDay();
  return iso > 5 ? 5 : iso;
};

/** A day from today, "YYYY-MM-DD" (the demo's rollout dates). */
const demoDayIn = (n: number): string => { const d = new Date(KANBO_TODAY); d.setDate(d.getDate() + n); return toLocalISO(d); };

/* The demo person runs three businesses (owner of Foundrise and Rillbrook, admin of
   Courtside Padel), helps out at a fourth (a member of Harbour Advisory) and is a guest
   at a fifth (Northlight Studio), so the Group page, All businesses, the switcher's dots
   and a guest's view all have real work to show. */
export let WORKSPACES: Workspace[] = [
  { id: null, name: "Personal", kind: "personal" },
  { id: "ws-foundrise", name: "Foundrise", kind: "team", ownerId: "m-self", logoUrl: demoLogo("F", "#3b6fe0", "#1d3f9a"),
    updateRhythm: { cadence: "weekly", weekday: demoUpdateDay(0) },
    // 0057: Foundrise's rollout is under way: Maya champions it, and the pilot group and go-live date are still to pick
    rollout: { champion: "m-1" },
    // 0058: project access is on: payroll is private, the seed round members only, and Ana (a guest) sees only Brand Refresh
    projectAccess: { on: true, defaultVisibility: "workspace", membersMayMakePrivate: false } },
  // (0058: off here, so Settings shows what turning it on would do: Leah would see only Customer Onboarding)
  { id: "ws-rillbrook", name: "Rillbrook", kind: "team", ownerId: "m-self", logoUrl: demoLogo("R", "#f08a3c", "#c4532a"),
    projectAccess: { on: false, defaultVisibility: "workspace", membersMayMakePrivate: false } },
  { id: "ws-courtside", name: "Courtside Padel", kind: "team", ownerId: "m-2",
    logoUrl: demoLogo("C", "#1f9e7a", "#0f6b55", `<circle cx="50" cy="14" r="6" fill="#d9f26b"/>`),
    updateRhythm: { cadence: "weekly", weekday: demoUpdateDay(-5) },
    // 0057: Courtside goes live in ten days, so its leads get Kanbo noticed's one next fix (only a rollout under way does)
    rollout: { goLive: demoDayIn(10) } },
  // (0058: on, and Sana's fee review is members only with Daniel a viewer: a project he reads but can't change)
  { id: "ws-harbour", name: "Harbour Advisory", kind: "team", ownerId: "m-3", logoUrl: demoLogo("H", "#4a4f8f", "#262a5c"),
    projectAccess: { on: true, defaultVisibility: "workspace", membersMayMakePrivate: false } },
  // a partner's studio that invited Daniel as a guest: what a guest sees (and doesn't). 0058: on, so he sees only Website rebuild
  { id: "ws-northlight", name: "Northlight Studio", kind: "team", ownerId: "m-4", logoUrl: demoLogo("N", "#d4677a", "#9c3550"),
    projectAccess: { on: true, defaultVisibility: "workspace", membersMayMakePrivate: false } },
];

/* Each demo project wears its own emoji and spectrum hue (lib/projectIdentity.ts),
   spread round the wheel so the identity shows at a glance: Personal is Iris,
   the launch Sky, the brand Orchid, infra Jade and growth Tangerine. */
export let PROJECTS: Project[] = [
  { id: "p-personal", name: "Personal", emoji: "📌", color: spectrumColor("iris"), workspaceId: null },
  { id: "p-launch", name: "Q3 Product Launch", emoji: "🚀", color: spectrumColor("sky"), workspaceId: "ws-foundrise", ownerId: "m-self", contributorIds: ["m-1", "m-2", "m-3"] },
  { id: "p-brand", name: "Brand Refresh", emoji: "🎨", color: spectrumColor("orchid"), workspaceId: "ws-foundrise", ownerId: "m-3", contributorIds: ["m-self", "m-1", "m-5"] },
  // (infra reports on its own day, 0053: five days ago, so with nothing ever posted its update reads "Update missing")
  { id: "p-infra", name: "Platform Infra", emoji: "⚙️", color: spectrumColor("jade"), workspaceId: "ws-foundrise", ownerId: "m-2", contributorIds: ["m-self"],
    updateRhythm: { cadence: "weekly", weekday: demoUpdateDay(-5) } },
  { id: "p-growth", name: "Growth Experiments", emoji: "📈", color: spectrumColor("tangerine"), workspaceId: "ws-rillbrook", ownerId: "m-self", contributorIds: ["m-1"] },
  { id: "p-onboard", name: "Customer Onboarding", emoji: "🤝", color: spectrumColor("lagoon"), workspaceId: "ws-rillbrook", ownerId: "m-self", contributorIds: ["m-2", "m-6"] },
  { id: "p-clubhouse", name: "Clubhouse Fit-out", emoji: "🏗️", color: spectrumColor("amber"), workspaceId: "ws-courtside", ownerId: "m-2", contributorIds: ["m-self"] },
  { id: "p-league", name: "Winter League", emoji: "🎾", color: spectrumColor("citron"), workspaceId: "ws-courtside", ownerId: "m-self", contributorIds: ["m-2"] },
  // (a review on its own monthly rhythm, 0053; it's on hold just now)
  { id: "p-northwind", name: "Northwind Review", emoji: "🧭", color: spectrumColor("cobalt"), workspaceId: "ws-harbour", ownerId: "m-3", contributorIds: ["m-self"],
    updateRhythm: { cadence: "monthly", weekday: 4 } },
  { id: "p-northlight", name: "Website rebuild", emoji: "🌐", color: spectrumColor("coral"), workspaceId: "ws-northlight", ownerId: "m-4", contributorIds: ["m-self"] },
  // 0058: project access. Foundrise's payroll is private (Daniel and Maya), its seed round members only
  // (Daniel and Sana, plus the owners and admins); Harbour's fee review is members only, Daniel a viewer
  { id: "p-payroll", name: "Payroll & contracts", emoji: "🧾", color: spectrumColor("rose"), workspaceId: "ws-foundrise", ownerId: "m-self", contributorIds: ["m-1"], visibility: "private" },
  { id: "p-seed", name: "Seed round", emoji: "📊", color: spectrumColor("violet"), workspaceId: "ws-foundrise", ownerId: "m-self", contributorIds: ["m-3"], visibility: "members" },
  { id: "p-hb-fees", name: "Fee review", emoji: "💷", color: spectrumColor("lagoon"), workspaceId: "ws-harbour", ownerId: "m-3", contributorIds: ["m-self"], visibility: "members" },
];

/* 0058: who's on which project (project_members). Each project's contributors (editors; a guest is a
   commenter), with Daniel a viewer on Harbour's fee review. The roles below are the demo's workspace
   roles (store.ts seeds the same people). */
const DEMO_WS_ROLES: Record<string, Record<string, "owner" | "admin" | "member" | "guest">> = {
  "ws-foundrise": { "m-self": "owner", "m-1": "member", "m-2": "member", "m-3": "member", "m-5": "guest" },
  "ws-rillbrook": { "m-self": "owner", "m-1": "member", "m-2": "member", "m-6": "guest" },
  "ws-courtside": { "m-2": "owner", "m-self": "admin" },
  "ws-harbour": { "m-3": "owner", "m-self": "member" },
  "ws-northlight": { "m-4": "owner", "m-self": "guest" },
};
const DEMO_ROLE_OVERRIDES: Record<string, ProjectRole> = { "p-hb-fees:m-self": "viewer" };
export const DEMO_PROJECT_MEMBERS: ProjectMember[] = PROJECTS.filter((p) => p.workspaceId).flatMap((p) => (p.contributorIds ?? [])
  .filter((uid) => uid !== p.ownerId && DEMO_WS_ROLES[p.workspaceId!]?.[uid])
  .map((uid, i) => ({
    id: `pm-${p.id.slice(2)}-${i}`, projectId: p.id, workspaceId: p.workspaceId!, userId: uid,
    role: DEMO_ROLE_OVERRIDES[`${p.id}:${uid}`] ?? (DEMO_WS_ROLES[p.workspaceId!][uid] === "guest" ? "commenter" as const : "editor" as const),
  })));

/* Minimal reference data a brand-new (real) account starts with — one personal
   workspace + project, no teammates, no demo projects. */
export const PERSONAL_WORKSPACE: Workspace = { id: null, name: "Personal", kind: "personal" };
export const PERSONAL_PROJECT: Project = { id: "p-personal", name: "Personal", emoji: "📥", color: spectrumColor("iris"), workspaceId: null };

/* Reference data is `let` so the active mode can replace it at runtime
   (demo mode keeps the rich seed; Supabase mode swaps in the minimal set).
   ES-module live bindings mean every importer sees the update. */
export function setReferenceData(ref: { members?: Member[]; projects?: Project[]; workspaces?: Workspace[]; events?: CalEvent[]; tags?: Record<string, TagDef> }): void {
  if (ref.members) MEMBERS = ref.members;
  if (ref.projects) PROJECTS = ref.projects;
  if (ref.workspaces) WORKSPACES = ref.workspaces;
  if (ref.events) EVENTS = ref.events;
  if (ref.tags) TAGS = ref.tags;
}

/* Built-in starter tags. Users can add their own (persisted) on top — see
   setReferenceData / store.createTag. `let` so the active mode can extend it. */
export const BUILTIN_TAGS: Record<string, TagDef> = {
  design: { label: "Design", color: "oklch(0.74 0.16 305)" },
  eng: { label: "Engineering", color: "oklch(0.74 0.14 230)" },
  research: { label: "Research", color: "oklch(0.75 0.13 155)" },
  writing: { label: "Writing", color: "oklch(0.78 0.15 70)" },
  ops: { label: "Ops", color: "oklch(0.7 0.02 240)" },
  bug: { label: "Bug", color: "oklch(0.66 0.2 20)" },
};
export let TAGS: Record<string, TagDef> = { ...BUILTIN_TAGS };

/* Tasks. status: todo|progress|review|blocked|done.  priority: low|medium|high|urgent
   aiScore 0-100 = model's recommended priority. focusMin = estimated deep-work minutes.
   The demo seed is a living week at Foundrise: a launch deck holding up three
   tasks, a blocked hand-off, a date that slipped twice, stale work, one person
   over capacity, an unassigned task due soon, and history for Pulse and Radar.
   Ids t-1…t-16 keep their statuses, projects and assignees (tests lean on them). */
let _id = 0;
const t = (o: Partial<Task> & { title: string; status: Status; priority: Priority; projectId: string }): Task => ({
  id: "t-" + (++_id),
  description: "",
  tags: [],
  dependencies: [],
  subtasks: [],
  assigneeId: "m-self",
  createdBy: "m-self",
  focusMin: 30,
  comments: 0,
  aiScore: 0,
  ...o,
});
/* an ISO timestamp `days` ago at hh:mm local time (seed history) */
function daysAgoAt(days: number, hh: number, mm = 0): string {
  const d = new Date(KANBO_TODAY);
  d.setDate(d.getDate() - days);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
}
/* an ISO timestamp `minutes` before the page loaded (today's history, always in the past) */
const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60000).toISOString();
/* `n` days on, but never past this Sunday: Workload, Pulse and Radar count the
   Monday–Sunday week, so Maya's ~45h stays in it (and over her 40h) whichever
   day the demo is opened. Monday to Thursday it's plain dayOffset(n). */
const thisWeek = (n: number): string => dayOffset(Math.min(n, 6 - ((KANBO_TODAY.getDay() + 6) % 7)));

export const TASKS: Task[] = [
  t({ title: "Finalise Q3 launch narrative deck", status: "progress", priority: "urgent", projectId: "p-launch",
      assigneeId: "m-self", dueDate: dayOffset(0), originalDueDate: dayOffset(2), tags: ["writing"], aiScore: 96,
      aiReason: "Blocks 3 downstream tasks and is due today.", focusMin: 90, comments: 4, effortHours: 6,
      createdAt: daysAgoAt(12, 9, 40),
      description: "Tighten the story arc, land the ‘why now’, and cut to 14 slides.",
      subtasks: [
        { id: "s1", title: "Rewrite opening hook", done: true },
        { id: "s2", title: "Add traction chart", done: true },
        { id: "s3", title: "Trim to 14 slides", done: false },
      ] }),
  t({ title: "Ship onboarding redesign to staging", status: "blocked", priority: "high", projectId: "p-launch",
      assigneeId: "m-1", dueDate: thisWeek(1), tags: ["eng", "design"], dependencies: ["t-4"], aiScore: 88,
      aiReason: "Waiting on design tokens — nudge Sana to unblock.", focusMin: 120, comments: 2, effortHours: 12,
      createdAt: daysAgoAt(10, 11, 5) }),
  t({ title: "Run pricing-page A/B test", status: "todo", priority: "high", projectId: "p-growth",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(3), originalDueDate: dayOffset(-4), tags: ["research", "eng"], aiScore: 74,
      aiReason: "High expected lift; start once the deck is out.", focusMin: 60, comments: 1, createdAt: daysAgoAt(14, 10, 0) }),
  t({ title: "Define design tokens v2", status: "review", priority: "high", projectId: "p-brand",
      assigneeId: "m-3", collaborators: ["m-self"], dueDate: dayOffset(0), tags: ["design"], aiScore: 81,
      aiReason: "In review — unblocks the onboarding redesign.", focusMin: 45, comments: 6, effortHours: 8,
      createdAt: daysAgoAt(15, 14, 20),
      description: "Colour, type scale, spacing and motion primitives." }),
  t({ title: "Draft investor update — Q3", status: "todo", priority: "medium", projectId: "p-personal",
      assigneeId: "m-self", dueDate: dayOffset(2), tags: ["writing"], aiScore: 58,
      aiReason: "Recurring; batch it with the deck writing.", focusMin: 40, comments: 0, createdAt: daysAgoAt(6, 8, 15) }),
  t({ title: "Migrate auth to edge sessions", status: "progress", priority: "urgent", projectId: "p-infra",
      assigneeId: "m-1", dueDate: thisWeek(1), tags: ["eng"], aiScore: 91,
      aiReason: "Security-sensitive and time-boxed this sprint.", focusMin: 150, comments: 3, effortHours: 16,
      createdAt: daysAgoAt(9, 9, 0),
      subtasks: [
        { id: "s4", title: "Spike: token rotation", done: true },
        { id: "s5", title: "Roll out behind a flag", done: false },
      ] }),
  t({ title: "Interview 5 churned users", status: "todo", priority: "medium", projectId: "p-growth",
      assigneeId: "m-4", dueDate: dayOffset(4), tags: ["research"], aiScore: 49,
      aiReason: "Schedule mornings — your focus peaks then.", focusMin: 60, comments: 0, createdAt: daysAgoAt(8, 16, 30) }),
  t({ title: "Fix flaky CI on macOS runners", status: "todo", priority: "low", projectId: "p-infra",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(6), tags: ["bug", "eng"], aiScore: 33,
      aiReason: "Low urgency; good filler for fragmented time.", focusMin: 30, comments: 1, effortHours: 3,
      createdAt: daysAgoAt(5, 13, 10) }),
  t({ title: "New homepage hero illustration", status: "progress", priority: "medium", projectId: "p-brand",
      assigneeId: "m-3", createdBy: "m-3", dueDate: dayOffset(5), tags: ["design"], aiScore: 52,
      aiReason: "Creative work — protect an afternoon block.", focusMin: 90, comments: 2, effortHours: 10, loggedHours: 6.5,
      createdAt: daysAgoAt(20, 10, 30) }),
  t({ title: "Set up usage analytics events", status: "review", priority: "medium", projectId: "p-launch",
      assigneeId: "m-1", dueDate: thisWeek(2), tags: ["eng"], dependencies: ["t-6"], aiScore: 61,
      aiReason: "Needs edge sessions merged first.", focusMin: 45, comments: 0, effortHours: 6, createdAt: daysAgoAt(7, 15, 0) }),
  t({ title: "Weekly review & plan", status: "todo", priority: "low", projectId: "p-personal",
      assigneeId: "m-self", dueDate: dayOffset(0), recurrence: "weekly", tags: ["ops"], aiScore: 40,
      aiReason: "Anchor habit — keep the Friday slot.", focusMin: 25, comments: 0, createdAt: daysAgoAt(30, 17, 0) }),
  t({ title: "Approve Q3 launch budget", status: "done", priority: "high", projectId: "p-launch",
      assigneeId: "m-self", dueDate: dayOffset(-1), completedAt: dayOffset(-1), tags: ["ops"], aiScore: 70, focusMin: 20,
      effortHours: 2, loggedHours: 1.5, createdAt: daysAgoAt(9, 11, 0) }),
  t({ title: "Pick launch date with leadership", status: "done", priority: "high", projectId: "p-launch",
      assigneeId: "m-self", dueDate: dayOffset(-2), completedAt: dayOffset(-2), tags: ["ops"], aiScore: 65, focusMin: 30,
      effortHours: 1, createdAt: daysAgoAt(11, 9, 30) }),
  t({ title: "Audit landing-page performance", status: "done", priority: "medium", projectId: "p-growth",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(-3), completedAt: dayOffset(-3), tags: ["eng"], aiScore: 44, focusMin: 40,
      createdAt: daysAgoAt(10, 12, 0) }),
  t({ title: "Competitor teardown — 3 tools", status: "done", priority: "low", projectId: "p-growth",
      assigneeId: "m-4", createdBy: "m-4", dueDate: dayOffset(-2), completedAt: dayOffset(-2), tags: ["research"], aiScore: 38, focusMin: 60,
      createdAt: daysAgoAt(13, 10, 45) }),
  t({ title: "Refresh brand colour palette", status: "done", priority: "medium", projectId: "p-brand",
      assigneeId: "m-3", createdBy: "m-3", dueDate: dayOffset(-4), completedAt: dayOffset(-1), tags: ["design"], aiScore: 50, focusMin: 50,
      effortHours: 4, loggedHours: 5, createdAt: daysAgoAt(16, 9, 15) }),
  // ---- the launch week (t-17 onwards)
  t({ title: "Write press release for launch", status: "todo", priority: "high", projectId: "p-launch",
      assigneeId: "", dueDate: dayOffset(2), tags: ["writing"], dependencies: ["t-1"], aiScore: 72,
      aiReason: "Due in two days and nobody owns it yet.", focusMin: 60, effortHours: 3, createdAt: daysAgoAt(3, 10, 20) }),
  t({ title: "Load-test edge sessions", status: "todo", priority: "high", projectId: "p-infra",
      assigneeId: "m-1", dueDate: thisWeek(3), tags: ["eng"], dependencies: ["t-6"], aiScore: 67,
      aiReason: "Starts once the migration lands.", focusMin: 120, effortHours: 10, createdAt: daysAgoAt(2, 9, 50) }),
  t({ title: "Review launch FAQ copy", status: "todo", priority: "medium", projectId: "p-launch",
      assigneeId: "m-3", dueDate: dayOffset(1), tags: ["writing"], aiScore: 55, focusMin: 30, effortHours: 2,
      createdAt: daysAgoAt(2, 14, 5) }),
  t({ title: "Prep launch-day comms plan", status: "progress", priority: "high", projectId: "p-launch",
      assigneeId: "m-self", dueDate: dayOffset(1), tags: ["writing"], dependencies: ["t-1"], aiScore: 77,
      aiReason: "Due tomorrow; draft the timeline while the deck settles.", focusMin: 60, effortHours: 3,
      createdAt: daysAgoAt(4, 11, 30) }),
  t({ title: "Send the interview brief", status: "todo", priority: "medium", projectId: "p-launch",
      assigneeId: "m-self", createdBy: "m-1", dueDate: dayOffset(0), tags: ["research"], aiScore: 63,
      aiReason: "Maya handed it to you this morning; it's due today.", focusMin: 30, effortHours: 0.5, createdAt: minutesAgo(250) }),
  t({ title: "Approve token naming", status: "todo", priority: "high", projectId: "p-brand",
      assigneeId: "m-self", dueDate: dayOffset(0), tags: ["design"], aiScore: 79,
      aiReason: "Twenty minutes that unblock the onboarding redesign.", focusMin: 20, effortHours: 0.5,
      createdAt: daysAgoAt(1, 16, 40) }),
  t({ title: "Launch day", status: "todo", priority: "high", projectId: "p-launch", isMilestone: true,
      assigneeId: "m-self", dueDate: dayOffset(8), dependencies: ["t-1", "t-2"], aiScore: 60, focusMin: 15,
      createdAt: daysAgoAt(11, 9, 45) }),
  t({ title: "Record product demo video", status: "done", priority: "medium", projectId: "p-launch",
      assigneeId: "m-2", dueDate: dayOffset(0), completedAt: dayOffset(0), tags: ["design"], aiScore: 58, focusMin: 60,
      effortHours: 4, loggedHours: 3.5, createdAt: daysAgoAt(6, 10, 0) }),
  t({ title: "Update pricing FAQ", status: "todo", priority: "medium", projectId: "p-launch",
      assigneeId: "m-self", createdBy: "m-2", dueDate: dayOffset(4), tags: ["writing"], aiScore: 46, focusMin: 45, effortHours: 2,
      createdAt: daysAgoAt(1, 12, 0),
      // the line a request form's submission opens with (Inbox reads "New request … via Launch requests")
      description: "Request via Launch requests.\n\nThe pricing FAQ still lists the beta tiers — update it for launch." }),
  t({ title: "Book venue for launch party", status: "todo", priority: "low", projectId: "p-launch",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(6), tags: ["ops"], aiScore: 35, focusMin: 30, effortHours: 2,
      createdAt: daysAgoAt(3, 15, 15) }),
  t({ title: "Renew passport", status: "todo", priority: "medium", projectId: "p-personal",
      assigneeId: "m-self", dueDate: dayOffset(12), tags: ["ops"], aiScore: 30, focusMin: 30, createdAt: daysAgoAt(5, 20, 10) }),
  t({ title: "Plan Q4 roadmap offsite", status: "todo", priority: "medium", projectId: "p-launch",
      assigneeId: "m-self", tags: ["ops"], aiScore: 42, focusMin: 60, effortHours: 4, createdAt: daysAgoAt(12, 16, 0) }),
  t({ title: "Accessibility pass on onboarding", status: "todo", priority: "medium", projectId: "p-launch",
      assigneeId: "m-3", dueDate: dayOffset(5), tags: ["design"], aiScore: 57, focusMin: 90, effortHours: 6,
      createdAt: daysAgoAt(4, 9, 20) }),
  t({ title: "Security review sign-off", status: "review", priority: "high", projectId: "p-infra",
      assigneeId: "m-1", createdBy: "m-1", dueDate: thisWeek(2), tags: ["eng"], aiScore: 70, focusMin: 30, effortHours: 1,
      createdAt: daysAgoAt(3, 11, 50) }),
  // ---- the other businesses (t-31 onwards): Rillbrook, Courtside Padel, Harbour Advisory
  t({ title: "Sign off the onboarding email sequence", status: "todo", priority: "high", projectId: "p-onboard",
      assigneeId: "m-self", createdBy: "m-2", dueDate: dayOffset(0), tags: ["writing"], aiScore: 68, focusMin: 30, effortHours: 1,
      aiReason: "Theo can't schedule the sends until you've read it.", createdAt: daysAgoAt(3, 10, 0) }),
  // already on the day at 17:00 in Rillbrook: Plan my day in another business leaves that time alone
  t({ title: "Investor call prep", status: "todo", priority: "medium", projectId: "p-growth",
      assigneeId: "m-self", dueDate: dayOffset(0), tags: ["writing"], aiScore: 55, focusMin: 45, planToday: true, scheduled: 17 * 60,
      createdAt: daysAgoAt(4, 9, 15) }),
  t({ title: "Interview three trial customers", status: "todo", priority: "medium", projectId: "p-onboard",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(3), tags: ["research"], aiScore: 47, focusMin: 60, createdAt: daysAgoAt(2, 14, 0) }),
  t({ title: "Draft the welcome checklist", status: "done", priority: "medium", projectId: "p-onboard",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(-1), completedAt: dayOffset(-1), tags: ["writing"], aiScore: 40, focusMin: 40,
      createdAt: daysAgoAt(6, 11, 0) }),
  t({ title: "Choose the court resurfacing contractor", status: "review", priority: "high", projectId: "p-clubhouse",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(1), tags: ["ops"], aiScore: 73, focusMin: 30, effortHours: 2,
      description: "Three quotes in. Theo recommends Proline: dearest, but the only one that can start before the league.",
      createdAt: daysAgoAt(5, 16, 0) }),
  t({ title: "Sign the clubhouse lighting order", status: "todo", priority: "high", projectId: "p-clubhouse",
      assigneeId: "m-self", createdBy: "m-2", dueDate: dayOffset(-2), originalDueDate: dayOffset(-5), tags: ["ops"], aiScore: 82, focusMin: 20,
      aiReason: "Overdue, and the electrician's second fix waits on it.", createdAt: daysAgoAt(9, 10, 30) }),
  t({ title: "Book the electrician's second fix", status: "blocked", priority: "high", projectId: "p-clubhouse",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(-1), tags: ["ops"], dependencies: ["t-36"], aiScore: 66, focusMin: 30,
      createdAt: daysAgoAt(8, 9, 0) }),
  t({ title: "Fit-out snagging list", status: "blocked", priority: "medium", projectId: "p-clubhouse",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(-3), tags: ["ops"], dependencies: ["t-37"], aiScore: 44, focusMin: 60,
      createdAt: daysAgoAt(20, 15, 0) }),
  t({ title: "Publish the winter league fixtures", status: "done", priority: "high", projectId: "p-league",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(-1), completedAt: dayOffset(-1), tags: ["ops"], aiScore: 60, focusMin: 45,
      createdAt: daysAgoAt(7, 12, 0) }),
  t({ title: "Confirm two league sponsors", status: "done", priority: "high", projectId: "p-league",
      assigneeId: "m-self", dueDate: dayOffset(0), completedAt: dayOffset(0), tags: ["ops"], aiScore: 64, focusMin: 30,
      createdAt: daysAgoAt(6, 9, 30) }),
  t({ title: "Print league scorecards", status: "todo", priority: "low", projectId: "p-league",
      assigneeId: "m-2", createdBy: "m-2", dueDate: dayOffset(5), tags: ["ops"], aiScore: 25, focusMin: 20, createdAt: daysAgoAt(2, 10, 0) }),
  t({ title: "Read the Northwind board pack", status: "todo", priority: "medium", projectId: "p-northwind",
      assigneeId: "m-self", createdBy: "m-3", dueDate: dayOffset(1), tags: ["research"], aiScore: 50, focusMin: 60, createdAt: daysAgoAt(2, 8, 45) }),
  t({ title: "Send Northwind the findings", status: "todo", priority: "medium", projectId: "p-northwind",
      assigneeId: "m-3", createdBy: "m-3", dueDate: dayOffset(6), tags: ["writing"], aiScore: 45, focusMin: 90, createdAt: daysAgoAt(2, 8, 50) }),
  // Northlight Studio (Idris's workspace; Daniel is a guest there): its own work, nothing of Daniel's
  t({ id: "t-nl-1", title: "Sitemap and page list", status: "done", priority: "medium", projectId: "p-northlight",
      assigneeId: "m-4", createdBy: "m-4", dueDate: dayOffset(-5), completedAt: dayOffset(-6), focusMin: 45, createdAt: daysAgoAt(14, 10, 0) }),
  t({ id: "t-nl-2", title: "Homepage copy", status: "progress", priority: "high", projectId: "p-northlight",
      assigneeId: "m-4", createdBy: "m-4", dueDate: dayOffset(2), tags: ["writing"], focusMin: 90, createdAt: daysAgoAt(8, 9, 30) }),
  t({ id: "t-nl-3", title: "Choose the studio photography", status: "review", priority: "medium", projectId: "p-northlight",
      assigneeId: "m-4", createdBy: "m-4", dueDate: dayOffset(1), tags: ["design"], focusMin: 30, createdAt: daysAgoAt(6, 15, 0) }),
  t({ id: "t-nl-4", title: "Booking widget on the class pages", status: "todo", priority: "medium", projectId: "p-northlight",
      assigneeId: "m-4", createdBy: "m-4", dueDate: dayOffset(9), dependencies: ["t-nl-2"], tags: ["eng"], focusMin: 120, createdAt: daysAgoAt(5, 11, 0) }),
  // 0058: the private and members-only projects' work (none of it Daniel's, none due today)
  t({ id: "t-pa-1", title: "Renew Theo's contract", status: "todo", priority: "high", projectId: "p-payroll",
      assigneeId: "m-1", createdBy: "m-self", dueDate: dayOffset(9), tags: ["ops"], focusMin: 45, createdAt: daysAgoAt(3, 10, 0) }),
  t({ id: "t-pa-2", title: "Check the October payroll", status: "todo", priority: "medium", projectId: "p-payroll",
      assigneeId: "m-1", createdBy: "m-self", dueDate: dayOffset(14), tags: ["ops"], focusMin: 30, createdAt: daysAgoAt(2, 9, 15) }),
  t({ id: "t-pa-3", title: "Update the cap table", status: "progress", priority: "high", projectId: "p-seed",
      assigneeId: "m-3", createdBy: "m-self", dueDate: dayOffset(6), tags: ["research"], focusMin: 60, createdAt: daysAgoAt(5, 14, 0) }),
  t({ id: "t-pa-4", title: "Draft the investor update", status: "todo", priority: "medium", projectId: "p-seed",
      assigneeId: "m-3", createdBy: "m-self", dueDate: dayOffset(12), tags: ["writing"], focusMin: 90, createdAt: daysAgoAt(4, 11, 30) }),
  t({ id: "t-pa-5", title: "Compare partner fee bands", status: "todo", priority: "medium", projectId: "p-hb-fees",
      assigneeId: "m-3", createdBy: "m-3", dueDate: dayOffset(8), tags: ["research"], focusMin: 60, createdAt: daysAgoAt(3, 15, 0) }),
];

/* ---- meta ---- */
export const STATUS_META: Record<Status, StatusMeta> = {
  todo:     { label: "To do",       color: "var(--st-todo)" },
  progress: { label: "In progress", color: "var(--st-progress)" },
  review:   { label: "In review",   color: "var(--st-review)" },
  blocked:  { label: "Blocked",     color: "var(--st-blocked)" },
  done:     { label: "Done",        color: "var(--st-done)" },
};
export const STATUS_ORDER: Status[] = ["todo", "progress", "review", "blocked", "done"];
export const PRIORITY_META: Record<Priority, PriorityMeta> = {
  low:    { label: "Low",    color: "var(--prio-low)",    rank: 0 },
  medium: { label: "Medium", color: "var(--prio-medium)", rank: 1 },
  high:   { label: "High",   color: "var(--prio-high)",   rank: 2 },
  urgent: { label: "Urgent", color: "var(--prio-urgent)", rank: 3 },
};

/* ---- helpers ---- */
export function memberInitials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((n) => n[0]?.toUpperCase()).join("") || "?";
}
export function getMember(id: string): Member | undefined { return MEMBERS.find((m) => m.id === id); }
export function getProject(id: string): Project | undefined { return PROJECTS.find((p) => p.id === id); }

export function fmtDue(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso + "T00:00:00");
  const today = new Date(KANBO_TODAY.getFullYear(), KANBO_TODAY.getMonth(), KANBO_TODAY.getDate());
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff < 7) return d.toLocaleDateString(undefined, { weekday: "short" });
  if (diff < 0) return `${Math.abs(diff)}d ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
/* friendly relative timestamp for activity/comments */
export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function dueState(iso: string | undefined, status: Status): "none" | "overdue" | "today" | "soon" | "future" {
  if (!iso || status === "done") return "none";
  const d = new Date(iso + "T00:00:00");
  const today = new Date(KANBO_TODAY.getFullYear(), KANBO_TODAY.getMonth(), KANBO_TODAY.getDate());
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
  if (diff < 0) return "overdue";
  if (diff === 0) return "today";
  if (diff === 1) return "soon";
  return "future";
}
/** A project's % done: its top-level tasks, the one rule every screen uses (lib/countRules). */
export const projectProgress = (tasks: Task[], projectId: string): number => projectPct(tasks, projectId);
export function blockingTasks(task: Task, all: Task[]): Task[] {
  if (!task.dependencies?.length) return [];
  return task.dependencies
    .map((id) => all.find((x) => x.id === id))
    .filter((x): x is Task => !!x && x.status !== "done");
}

/* ============================================================
   PLAN MY DAY — time-native scheduling layer
   ============================================================ */
export const DAY_START = 7 * 60;
export const DAY_END = 22 * 60;
const minutesOf = (d: Date): number => d.getHours() * 60 + d.getMinutes();
/* real current time (minutes from local midnight). `let` so refreshClock() can
   move it — ES-module live bindings mean every importer reads the new value. */
export let NOW_MIN = minutesOf(new Date());

/* Bring KANBO_TODAY and NOW_MIN up to date with the wall clock. KANBO_TODAY is
   moved in place (importers hold the same Date), so after a call every date
   helper here — dayOffset, presetDate, dueState, fmtDue, nextDueDate… —
   answers for the real today. Returns true when the day changed. main.tsx runs
   this every minute and when the tab wakes, then re-renders the app. */
export function refreshClock(now: Date = new Date()): boolean {
  NOW_MIN = minutesOf(now);
  const mid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (mid.getTime() === KANBO_TODAY.getTime()) return false;
  KANBO_TODAY.setTime(mid.getTime());
  return true;
}

export const ENERGY: Record<EnergyKind, EnergyMeta> = {
  deep:   { label: "Deep work",     color: "var(--accent)",      icon: "zap" },
  create: { label: "Creative",      color: "var(--st-review)",   icon: "sparkles" },
  collab: { label: "Collaborative", color: "var(--st-progress)", icon: "users" },
  admin:  { label: "Admin",         color: "var(--ink-3)",       icon: "layers" },
};
export function energyOf(task: Task): EnergyKind {
  const tg = task.tags || [];
  if (tg.includes("design")) return "create";
  if (tg.includes("research")) return "collab";
  if (tg.includes("ops")) return "admin";
  if (tg.includes("writing") || tg.includes("eng") || tg.includes("bug")) return "deep";
  return "admin";
}

/* the curated set competing for *today* */
export const PLAN_TODAY_IDS = ["t-1", "t-6", "t-3", "t-9", "t-5", "t-10"];

/* fixed calendar events the plan works around (demo data until calendars
   are connected — empty for real accounts). */
export let EVENTS: CalEvent[] = ([
  { id: "e1", title: "Team standup", start: 9 * 60, end: 9 * 60 + 30, kind: "meeting", with: ["Maya", "Theo", "Sana"] },
  { id: "e5", title: "Launch sync", start: 11 * 60, end: 11 * 60 + 30, kind: "meeting", with: ["Maya", "Theo"] },
  { id: "e2", title: "Lunch", start: 12 * 60, end: 13 * 60, kind: "break" },
  { id: "e3", title: "Design review", start: 13 * 60, end: 14 * 60, kind: "meeting", with: ["Sana", "Theo"] },
  { id: "e4", title: "1:1 with Maya", start: 16 * 60 + 30, end: 17 * 60, kind: "meeting", with: ["Maya"] },
] satisfies CalEvent[]).map((e) => ({ ...e, ...demoDayCalendar(e.id) }));   // (each in its demo calendar's colour)

/* ============================================================
   Demo seed for the redesign's surfaces: Inbox, Pulse and Radar,
   Goals, Portfolios, status updates, Rules and Requests.
   Demo mode only (store.ts hands these out when there's no Supabase).
   ============================================================ */

/* The Inbox: six items, two of them new. `detail` is the actor's full name,
   and only on the kinds InboxView's actorOf names someone for (assigned,
   mention, comment): a status or completed row is always the signed-in
   user's own history, so it would read "You …". A request names its form. */
export const DEMO_ACTIVITY: Activity[] = ([
  { id: "a-demo-1", taskId: "t-4", taskTitle: "Define design tokens v2", kind: "mention", detail: "Sana Rao", createdAt: minutesAgo(40) },
  { id: "a-demo-2", taskId: "t-21", taskTitle: "Send the interview brief", kind: "assigned", detail: "Maya Lin", createdAt: minutesAgo(250) },
  { id: "a-demo-3", taskId: "t-24", taskTitle: "Record product demo video", kind: "comment", detail: "Theo Vance", createdAt: minutesAgo(125), readAt: minutesAgo(100) },
  { id: "a-demo-4", taskId: "t-1", taskTitle: "Finalise Q3 launch narrative deck", kind: "comment", detail: "Theo Vance", createdAt: minutesAgo(310), readAt: minutesAgo(290) },
  { id: "a-demo-5", taskId: "t-2", taskTitle: "Ship onboarding redesign to staging", kind: "mention", detail: "Maya Lin", createdAt: daysAgoAt(1, 15, 12), readAt: daysAgoAt(1, 15, 40) },
  { id: "a-demo-6", taskId: "t-25", taskTitle: "Update pricing FAQ", kind: "assigned", detail: "Request via Launch requests", createdAt: daysAgoAt(1, 12, 0), readAt: daysAgoAt(1, 12, 30) },
] satisfies Activity[]).sort((x, y) => y.createdAt.localeCompare(x.createdAt));

/* Task history (task_events), newest first: status and due moves across the
   last two days by Maya, Theo and Sana (Pulse's "done since yesterday"), the
   pricing test's date slipping twice, and the hero illustration going quiet. */
const ev = (id: string, taskId: string, actorId: string, field: WorkspaceEvent["field"], oldValue: string | null, newValue: string | null, createdAt: string): WorkspaceEvent => ({
  id, taskId, actorId, actorName: MEMBERS.find((m) => m.id === actorId)?.name ?? "Someone", field, oldValue, newValue, createdAt,
});
export const DEMO_TASK_EVENTS: WorkspaceEvent[] = [
  ev("ev-1", "t-24", "m-2", "status", "progress", "done", minutesAgo(130)),
  ev("ev-2", "t-10", "m-1", "status", "progress", "review", minutesAgo(190)),
  ev("ev-3", "t-21", "m-1", "assignee", "m-1", "m-self", minutesAgo(250)),
  ev("ev-4", "t-12", "m-self", "status", "review", "done", daysAgoAt(1, 17, 45)),
  ev("ev-5", "t-26", "m-2", "due", dayOffset(4), dayOffset(6), daysAgoAt(1, 16, 30)),
  ev("ev-6", "t-2", "m-1", "status", "progress", "blocked", daysAgoAt(1, 15, 10)),
  ev("ev-7", "t-4", "m-3", "status", "progress", "review", daysAgoAt(1, 11, 5)),
  ev("ev-8", "t-16", "m-3", "status", "review", "done", daysAgoAt(1, 10, 20)),
  ev("ev-9", "t-3", "m-2", "due", dayOffset(-1), dayOffset(3), daysAgoAt(2, 14, 20)),
  ev("ev-10", "t-13", "m-self", "status", "progress", "done", daysAgoAt(2, 12, 15)),
  ev("ev-11", "t-6", "m-1", "status", "todo", "progress", daysAgoAt(2, 9, 30)),
  ev("ev-12", "t-3", "m-2", "due", dayOffset(-4), dayOffset(-1), daysAgoAt(6, 10, 0)),
  ev("ev-13", "t-9", "m-3", "status", "todo", "progress", daysAgoAt(9, 11, 0)),
].sort((x, y) => y.createdAt.localeCompare(x.createdAt));

/* the launch goal lands with the Launch day milestone (t-23) */
const LAUNCH_DAY = dayOffset(8);
const launchDayLabel = (() => {
  const d = new Date(LAUNCH_DAY + "T00:00:00");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
})();
/* Goals 2.0 (0052): owners, quarters, start values and check-ins. Most goals run this
   quarter, and where each number stands comes from how far through it today is, so the
   pace line tells the same story whichever day the demo is opened: weekly actives a
   little behind (marked at risk), churn and paying customers on pace, the launch far
   behind while it still says on track (Kanbo says so, calmly). */
const DEMO_QUARTER = quarterOf(KANBO_TODAY);
const DEMO_HALF = `${KANBO_TODAY.getFullYear()}-H${KANBO_TODAY.getMonth() < 6 ? 1 : 2}`;
const QUARTER = periodRange(DEMO_QUARTER)!, HALF = periodRange(DEMO_HALF)!;
const inQuarter = { period: DEMO_QUARTER, periodStart: QUARTER.start, periodEnd: QUARTER.end };
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** how far from `from` to `to` today is, 0–1 */
const fracThrough = (from: string, to: string) => clamp01(daysBetweenISO(from, toLocalISO(KANBO_TODAY)) / Math.max(1, daysBetweenISO(from, to)));
const roundTo = (n: number, step: number) => Math.round(n / step) * step;
/** a number running from `start` to `target`, `lead` (±) of the way off an even pace through `r` */
const pacedValue = (start: number, target: number, lead: number, r: PeriodRange, step = 1, curve = (t: number) => t) =>
  Number(roundTo(start + (target - start) * clamp01(curve(fracThrough(r.start, r.end)) + lead), step).toFixed(2));
const COURT_MADE = daysAgoAt(38, 10, 0), COURT_WINDOW = { start: toLocalISO(new Date(COURT_MADE)), end: dayOffset(52) };
const ACTIVES = pacedValue(3200, 5000, -0.13, QUARTER, 10);
const ACTIVATION = pacedValue(32, 45, -0.16, QUARTER);
const CHURN = pacedValue(8, 5, 0.04, QUARTER, 0.1);
const SEED_ROUND = pacedValue(0, 1.5, 0.04, HALF, 0.05, (t) => t * t);
const PAYING = pacedValue(240, 400, 0.02, QUARTER);
const FIRST_VALUE = pacedValue(25, 10, 0.03, QUARTER);
const COURT_HOURS = pacedValue(52, 80, -0.12, COURT_WINDOW);
const RETAINERS = pacedValue(0, 6, 0.05, QUARTER);
const BOOKS = pacedValue(0, 24, 0.02, { start: `${KANBO_TODAY.getFullYear()}-01-01`, end: `${KANBO_TODAY.getFullYear()}-12-31` });
const WINBACK = pacedValue(0, 120, -0.21, QUARTER);

const GOALS_SEED: Goal[] = [
  { id: "g-launch", name: `Launch Q3 on ${launchDayLabel}`, description: "Ship the Q3 launch on the date we told customers.",
    status: "on_track", projectId: "p-launch", due: LAUNCH_DAY, workspaceId: "ws-foundrise", position: 0,
    createdAt: daysAgoAt(40, 9, 30), ownerId: "m-self", contributors: ["m-1", "m-3"], kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 3 },
  { id: "g-actives", name: "Grow weekly actives to 5,000", description: "Weekly active users across web and mobile.",
    target: 5000, current: ACTIVES, startValue: 3200, unit: "users", status: "at_risk", due: QUARTER.end, workspaceId: "ws-foundrise", position: 1,
    createdAt: daysAgoAt(45, 10, 0), ownerId: "m-1", contributors: ["m-self"], ...inQuarter, kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 3 },
  // the other businesses: Rillbrook on track, Courtside Padel behind on both
  { id: "g-rillbrook-paying", name: "Reach 400 paying customers", description: "Paying accounts, net of churn.",
    target: 400, current: PAYING, startValue: 240, unit: "customers", status: "on_track", due: QUARTER.end, workspaceId: "ws-rillbrook", position: 0,
    createdAt: daysAgoAt(44, 9, 0), ownerId: "m-self", contributors: ["m-1"], ...inQuarter, kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 4 },
  { id: "g-court-hours", name: "Fill 80% of peak court hours", description: "Weekday 17:00–21:00 and weekend mornings.",
    target: 80, current: COURT_HOURS, startValue: 52, unit: "%", status: "at_risk", due: dayOffset(52), workspaceId: "ws-courtside", position: 0,
    createdAt: COURT_MADE, ownerId: "m-2", contributors: ["m-self"], kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 2 },
  { id: "g-court-open", name: "Open the clubhouse", description: "Bar, changing rooms and the viewing deck, open to members.",
    status: "off_track", projectId: "p-clubhouse", due: dayOffset(22), workspaceId: "ws-courtside", position: 1,
    createdAt: daysAgoAt(60, 9, 0), ownerId: "m-2", contributors: ["m-self"], kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 2 },
  // ---- 0052 (appended): key results with weights, a lower-is-better number, a leadership-only goal,
  // a business where Daniel is a member (he owns one goal there and reads the other) and a personal goal
  { id: "g-churn", name: "Cut monthly churn from 8% to 5%", description: "Paying accounts lost each month, as a share of the month's start.",
    target: 5, current: CHURN, startValue: 8, unit: "%", status: "on_track", due: QUARTER.end, workspaceId: "ws-foundrise", position: 2, parentId: "g-actives", weight: 2,
    createdAt: daysAgoAt(44, 11, 0), ownerId: "m-3", contributors: ["m-self"], ...inQuarter, kind: "key_result", direction: "lower", visibility: "everyone", pace: "linear", confidence: 4 },
  { id: "g-activation", name: "Lift activation to 45%", description: "New sign-ups who finish setup in their first week.",
    target: 45, current: ACTIVATION, startValue: 32, unit: "%", status: "at_risk", due: QUARTER.end, workspaceId: "ws-foundrise", position: 3, parentId: "g-actives", weight: 1,
    createdAt: daysAgoAt(44, 11, 5), ownerId: "m-1", contributors: [], ...inQuarter, kind: "key_result", direction: "higher", visibility: "everyone", pace: "linear", confidence: 2 },
  { id: "g-raise", name: "Close the seed round", description: "£1.5m to take the product to three new markets.",
    target: 1.5, current: SEED_ROUND, startValue: 0, unit: "£m", status: "on_track", due: HALF.end, workspaceId: "ws-foundrise", position: 4,
    createdAt: daysAgoAt(80, 8, 30), ownerId: "m-self", contributors: [], period: DEMO_HALF, periodStart: HALF.start, periodEnd: HALF.end,
    kind: "objective", direction: "higher", visibility: "leadership", pace: "backloaded", confidence: 4 },
  { id: "g-rillbrook-onboard", name: "Make onboarding self-serve", description: "New customers get going without a call.",
    status: "on_track", due: QUARTER.end, workspaceId: "ws-rillbrook", position: 1,
    createdAt: daysAgoAt(44, 9, 30), ownerId: "m-self", contributors: ["m-2"], ...inQuarter, kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 3 },
  { id: "g-rillbrook-ttv", name: "Time to first value under 10 minutes", description: "From sign-up to the first report sent.",
    target: 10, current: FIRST_VALUE, startValue: 25, unit: "min", status: "on_track", due: QUARTER.end, workspaceId: "ws-rillbrook", position: 2, parentId: "g-rillbrook-onboard", weight: 2,
    createdAt: daysAgoAt(44, 9, 40), ownerId: "m-2", contributors: [], ...inQuarter, kind: "key_result", direction: "lower", visibility: "everyone", pace: "linear", confidence: 3 },
  { id: "g-rillbrook-ship", name: "Ship the new onboarding", description: "The welcome checklist and email sequence, live for every trial.",
    status: "on_track", projectId: "p-onboard", due: QUARTER.end, workspaceId: "ws-rillbrook", position: 3, parentId: "g-rillbrook-onboard", weight: 1,
    createdAt: daysAgoAt(44, 9, 45), ownerId: "m-self", contributors: ["m-2"], ...inQuarter, kind: "key_result", direction: "higher", visibility: "everyone", pace: "backloaded" },
  { id: "g-harbour-clients", name: "Sign 6 new retainer clients", description: "Monthly advisory retainers, signed and invoiced.",
    target: 6, current: RETAINERS, startValue: 0, unit: "clients", status: "on_track", due: QUARTER.end, workspaceId: "ws-harbour", position: 0,
    createdAt: daysAgoAt(42, 9, 0), ownerId: "m-3", contributors: [], ...inQuarter, kind: "objective", direction: "higher", visibility: "everyone", pace: "linear", confidence: 4 },
  { id: "g-harbour-review", name: "Deliver the Northwind review", description: "Findings and the board pack, sent before their year end.",
    status: "on_track", projectId: "p-northwind", due: QUARTER.end, workspaceId: "ws-harbour", position: 1,
    createdAt: daysAgoAt(8, 9, 0), ownerId: "m-self", contributors: [], kind: "objective", direction: "higher", visibility: "everyone", pace: "backloaded" },
  { id: "g-books", name: "Read 24 books this year", target: 24, current: BOOKS, startValue: 0, unit: "books", status: "on_track",
    due: `${KANBO_TODAY.getFullYear()}-12-31`, workspaceId: null, position: 0, createdAt: daysAgoAt(300, 8, 0), ownerId: "m-self", contributors: [],
    period: `${KANBO_TODAY.getFullYear()}-FY`, periodStart: `${KANBO_TODAY.getFullYear()}-01-01`, periodEnd: `${KANBO_TODAY.getFullYear()}-12-31`,
    kind: "metric", direction: "higher", visibility: "everyone", pace: "linear" },
  // ---- stage 2 (appended): a key result of Daniel's that's well behind pace (Kanbo noticed offers a check-in),
  // still marked on track (the goal panel suggests otherwise, calmly)
  { id: "g-winback", name: "Win back 120 lapsed accounts", description: "Accounts that stopped paying in the last year, paying again.",
    target: 120, current: WINBACK, startValue: 0, unit: "accounts", status: "on_track", due: QUARTER.end, workspaceId: "ws-foundrise", position: 5, parentId: "g-actives", weight: 1,
    createdAt: daysAgoAt(43, 9, 0), ownerId: "m-self", contributors: ["m-3"], ...inQuarter, kind: "key_result", direction: "higher", visibility: "everyone", pace: "linear", confidence: 2 },
];
/* Each goal wears its own icon and colour (0052), as projects wear theirs. */
const GOAL_LOOKS: Record<string, [icon: string, hue: Parameters<typeof spectrumColor>[0]]> = {
  "g-launch": ["🚀", "sky"], "g-actives": ["📈", "jade"], "g-rillbrook-paying": ["💰", "amber"], "g-court-hours": ["🎾", "citron"],
  "g-court-open": ["🏗️", "tangerine"], "g-churn": ["🧲", "coral"], "g-activation": ["⚡", "violet"], "g-raise": ["💼", "cobalt"],
  "g-rillbrook-onboard": ["🧭", "lagoon"], "g-rillbrook-ttv": ["⏱️", "sky"], "g-rillbrook-ship": ["📦", "orchid"], "g-harbour-clients": ["🤝", "jade"],
  "g-harbour-review": ["📋", "iris"], "g-books": ["📚", "rose"], "g-winback": ["🔁", "rose"],
};
export const DEMO_GOALS: Goal[] = GOALS_SEED.map((g) => (GOAL_LOOKS[g.id] ? { ...g, icon: GOAL_LOOKS[g.id][0], color: spectrumColor(GOAL_LOOKS[g.id][1]) } : g));

/* Each goal's check-ins, newest first: the goal's current value is its newest. Earlier
   ones climb towards it from the start value (never from before the goal's period began). */
function checkinTrail(goalId: string, workspaceId: string | null, start: number, now: number, from: string, step: number,
  posts: [daysAgo: number, author: string, confidence: number | null, note?: string][]): GoalCheckin[] {
  const last = posts[0][0];
  const span = Math.max(1, daysBetweenISO(from, dayOffset(-last)));
  return posts
    .filter(([ago]) => ago === last || dayOffset(-ago) > from)
    .map(([ago, authorId, confidence, note], i) => ({
      id: `gc-${goalId.slice(2)}-${i + 1}`, goalId, workspaceId, authorId, confidence,
      value: i === 0 ? now : Number(roundTo(start + (now - start) * clamp01(daysBetweenISO(from, dayOffset(-ago)) / span), step).toFixed(2)),
      ...(note ? { note } : {}), createdAt: daysAgoAt(ago, 17, 10 + i),
    }));
}
export const DEMO_GOAL_CHECKINS: GoalCheckin[] = [
  ...checkinTrail("g-actives", "ws-foundrise", 3200, ACTIVES, QUARTER.start, 10, [
    [2, "m-1", 3, "Onboarding fix is in: sign-ups back to growth"], [9, "m-self", 2, "Flat week: the app store feature ended"],
    [16, "m-1", 3, "Activation emails shipped"], [23, "m-1", 3]]),
  ...checkinTrail("g-churn", "ws-foundrise", 8, CHURN, QUARTER.start, 0.1, [
    [4, "m-3", 4, "Win-back emails saved 11 accounts"], [18, "m-3", 3]]),
  ...checkinTrail("g-activation", "ws-foundrise", 32, ACTIVATION, QUARTER.start, 1, [[6, "m-1", 2, "Setup still loses people at the import step"]]),
  ...checkinTrail("g-raise", "ws-foundrise", 0, SEED_ROUND, HALF.start, 0.05, [
    [8, "m-self", 4, "Lead investor's term sheet is with the lawyers"], [37, "m-self", 3, "Two angels in"]]),
  ...checkinTrail("g-rillbrook-paying", "ws-rillbrook", 240, PAYING, QUARTER.start, 1, [[3, "m-self", 4, "Annual plans are pulling ahead"], [17, "m-1", 4]]),
  ...checkinTrail("g-rillbrook-ttv", "ws-rillbrook", 25, FIRST_VALUE, QUARTER.start, 1, [[5, "m-2", 3, "Sample data on sign-up cut 6 minutes"]]),
  ...checkinTrail("g-court-hours", "ws-courtside", 52, COURT_HOURS, COURT_WINDOW.start, 1, [[6, "m-2", 2, "Weekday evenings fill; weekend mornings don't"], [20, "m-2", 3]]),
  ...checkinTrail("g-harbour-clients", "ws-harbour", 0, RETAINERS, QUARTER.start, 1, [[11, "m-3", 4, "Two signed, a third with legal"]]),
  ...checkinTrail("g-books", null, 0, BOOKS, `${KANBO_TODAY.getFullYear()}-01-01`, 1, [[12, "m-self", null]]),
  ...checkinTrail("g-winback", "ws-foundrise", 0, WINBACK, QUARTER.start, 1, [[9, "m-self", 2, "Lapsed list cleaned up; the first win-back emails are out"], [26, "m-3", 3]]),
].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/* The work each goal is linked to (its own workspace's): the project a goal reads its %
   from is one of them, as 0052 carries goals.project_id over. */
export const DEMO_GOAL_LINKS: GoalLink[] = [
  { id: "gl-launch", goalId: "g-launch", workspaceId: "ws-foundrise", kind: "project", targetId: "p-launch" },
  { id: "gl-actives-launch", goalId: "g-actives", workspaceId: "ws-foundrise", kind: "project", targetId: "p-launch" },
  { id: "gl-actives-events", goalId: "g-actives", workspaceId: "ws-foundrise", kind: "task", targetId: "t-10" },
  { id: "gl-churn-onboarding", goalId: "g-churn", workspaceId: "ws-foundrise", kind: "task", targetId: "t-2" },
  { id: "gl-rillbrook-growth", goalId: "g-rillbrook-paying", workspaceId: "ws-rillbrook", kind: "project", targetId: "p-growth" },
  { id: "gl-rillbrook-pricing", goalId: "g-rillbrook-paying", workspaceId: "ws-rillbrook", kind: "task", targetId: "t-3" },
  { id: "gl-rillbrook-ship", goalId: "g-rillbrook-ship", workspaceId: "ws-rillbrook", kind: "project", targetId: "p-onboard" },
  { id: "gl-court-open", goalId: "g-court-open", workspaceId: "ws-courtside", kind: "project", targetId: "p-clubhouse" },
  { id: "gl-harbour-review", goalId: "g-harbour-review", workspaceId: "ws-harbour", kind: "project", targetId: "p-northwind" },
  // stage 2: the work behind Daniel's win-back key result
  { id: "gl-winback-brief", goalId: "g-winback", workspaceId: "ws-foundrise", kind: "task", targetId: "t-21" },
];

export const DEMO_PORTFOLIOS: Portfolio[] = [
  // (0054 portfolio pages: an owner, what it's for, when it lands, who follows it, and its own look)
  { id: "pf-q3", name: "Q3 launch", projectIds: ["p-launch", "p-brand", "p-infra"], workspaceId: "ws-foundrise",
    ownerId: "m-self", description: "Everything that has to land for the Q3 launch: the product, the brand and the platform under it.",
    targetDate: LAUNCH_DAY, followerIds: ["m-1", "m-3"], color: spectrumColor("sky"), emoji: "🚀" },
  // in Personal (only its creator sees it), across businesses; the last project has since gone from view
  { id: "pf-openings", name: "Every opening this quarter", projectIds: ["p-launch", "p-onboard", "p-clubhouse", "p-gone-studio"], workspaceId: null,
    ownerId: "m-self", description: "Every launch and opening I'm part of, across the businesses.", targetDate: dayOffset(45), followerIds: [],
    color: spectrumColor("amber"), emoji: "🏁" },
];

/* Platform Infra has no update at all, so it reads as stale. Each says who posted it;
   the launch's first came from someone who has since left ("Former member"). */
export const DEMO_STATUS_UPDATES: StatusUpdate[] = [
  // (0054: Sana's carries sections, asks Daniel something, and she's fixed a typo since)
  { id: "su-brand", projectId: "p-brand", status: "on_track", createdAt: daysAgoAt(2, 16, 5), workspaceId: "ws-foundrise", authorId: "m-3",
    summary: "Tokens v2 are in review and the new colour palette has shipped; the homepage hero is under way.",
    editedAt: daysAgoAt(2, 16, 40),
    sections: { highlights: "The new colour palette is live across the web app.", risks: "The homepage hero waits on final copy.",
      asks: "Daniel, can you approve the hero direction by Thursday?", next: "Tokens v2 review on Wednesday, then the hero build." },
    askUserIds: ["m-self"] },
  { id: "su-launch", projectId: "p-launch", status: "at_risk", createdAt: daysAgoAt(9, 17, 20), workspaceId: "ws-foundrise", authorId: "m-self",
    summary: "Deck is the critical path; onboarding is blocked on tokens.",
    // 0053: an At risk update's plan to recover and new target date
    recoveryPlan: "Maya takes the deck review this week, and onboarding builds on the old tokens until v2 lands.", targetDate: dayOffset(8) },
  { id: "su-launch-kickoff", projectId: "p-launch", status: "on_track", createdAt: daysAgoAt(23, 10, 10), workspaceId: "ws-foundrise", authorId: "m-left",
    summary: "Kick-off done: scope agreed with sales and support, and the launch date is set." },
  { id: "su-growth", projectId: "p-growth", status: "on_track", createdAt: daysAgoAt(3, 17, 0), workspaceId: "ws-rillbrook", authorId: "m-self",
    summary: "The pricing test is set up; the second round of interviews starts Thursday." },
  { id: "su-league", projectId: "p-league", status: "on_track", createdAt: daysAgoAt(1, 18, 10), workspaceId: "ws-courtside", authorId: "m-2",
    summary: "Fixtures are out and two sponsors have signed." },
  // (the fit-out's last word was over two weeks ago: it reads as stale)
  { id: "su-clubhouse", projectId: "p-clubhouse", status: "at_risk", createdAt: daysAgoAt(16, 16, 30), workspaceId: "ws-courtside", authorId: "m-2",
    summary: "The lighting order waits on sign-off; snagging can't start until the second fix." },
  // 0053: On hold is an update of its own, so it stays on hold when the next one comes in
  { id: "su-northwind", projectId: "p-northwind", status: "on_hold", createdAt: daysAgoAt(4, 11, 0), workspaceId: "ws-harbour", authorId: "m-3",
    summary: "Paused while Northwind's board reviews the scope. We pick it up once they've met." },
  // 0054: Northlight's (where Daniel is a guest): he reads it, replies and reacts, never more
  { id: "su-northlight", projectId: "p-northlight", status: "on_track", createdAt: daysAgoAt(1, 15, 20), workspaceId: "ws-northlight", authorId: "m-4",
    summary: "The sitemap is signed off and the homepage copy is in review.",
    sections: { highlights: "Sitemap and page list signed off.", asks: "Daniel, can you send notes on the homepage copy by Friday?", next: "Photography picks, then the booking widget." },
    askUserIds: ["m-self"] },
];

/* 0054: the conversation on the demo's updates. Sana's brand update asks Daniel something (his
   Inbox has it under "Needs your reply"); his launch update has two replies and reactions. Who has
   read each one is "Seen by". */
export const DEMO_UPDATE_THREADS: Record<string, { comments: UpdateComment[]; reactions: Record<string, string[]>; seenBy: string[] }> = {
  "su-launch": {
    comments: [
      { id: "uc-demo-1", updateId: "su-launch", authorId: "m-1", authorName: "Maya Lin", createdAt: daysAgoAt(9, 17, 48), editedAt: null,
        body: "I can take the deck review this week if Theo sends the numbers by Wednesday." },
      { id: "uc-demo-2", updateId: "su-launch", authorId: "m-2", authorName: "Theo Vance", createdAt: daysAgoAt(8, 9, 15), editedAt: null,
        body: "Numbers will be with you Wednesday morning." },
      // (this afternoon's: the Inbox's "Maya replied" is this one)
      { id: "uc-demo-5", updateId: "su-launch", authorId: "m-1", authorName: "Maya Lin", createdAt: minutesAgo(180), editedAt: null,
        body: "Deck review is booked for Thursday at 10. I'll bring the new numbers." },
    ],
    reactions: { "👍": ["m-1", "m-2"], "👀": ["m-3"] },
    seenBy: ["m-1", "m-2", "m-3"],
  },
  "su-brand": {
    comments: [
      { id: "uc-demo-3", updateId: "su-brand", authorId: "m-1", authorName: "Maya Lin", createdAt: daysAgoAt(2, 17, 2), editedAt: null,
        body: "The hero copy is in the brand doc now." },
    ],
    reactions: { "🎉": ["m-1"] },
    seenBy: ["m-1", "m-2"],
  },
  // (a guest's reply: Daniel answers Idris's Ask)
  "su-northlight": {
    comments: [
      { id: "uc-demo-4", updateId: "su-northlight", authorId: "m-self", authorName: "Daniel Okai", createdAt: daysAgoAt(1, 16, 5), editedAt: null,
        body: "Notes are in the doc. The second hero line is the one." },
    ],
    reactions: { "👍": ["m-self"] },
    seenBy: ["m-self"],
  },
};

/* 0054: project updates in the Inbox (task-less, kind "update"): Sana's asks you something,
   and Maya replied on your launch update. */
export const DEMO_UPDATE_ACTIVITY: Activity[] = ([
  { id: "a-demo-up-1", taskId: null, taskTitle: "Brand Refresh", kind: "update", detail: "Sana Rao", createdAt: daysAgoAt(2, 16, 5),
    meta: { statusUpdateId: "su-brand", projectId: "p-brand", updateEvent: "posted", updateStatus: "on_track", ask: true } },
  { id: "a-demo-up-2", taskId: null, taskTitle: "Q3 Product Launch", kind: "update", detail: "Maya Lin", createdAt: minutesAgo(180),
    meta: { statusUpdateId: "su-launch", projectId: "p-launch", updateEvent: "comment", commentId: "uc-demo-5", ask: false } },
] satisfies Activity[]).sort((x, y) => y.createdAt.localeCompare(x.createdAt));

/* 0054: the Q3 launch portfolio's last update, posted by Daniel a week ago. */
export const DEMO_PORTFOLIO_UPDATES: PortfolioUpdate[] = [
  { id: "pu-demo-1", portfolioId: "pf-q3", workspaceId: "ws-foundrise", authorId: "m-self", status: "at_risk", createdAt: daysAgoAt(7, 17, 30), editedAt: null,
    summary: "2 of 3 projects are on track. The launch itself is at risk: the narrative deck is the critical path and onboarding is blocked on tokens.",
    sections: { highlights: "The new colour palette shipped.", risks: "The deck review slips into launch week.", next: "Deck review Thursday; tokens v2 review Wednesday." } },
];

/* Inbox items in the other businesses (the switcher's unread dots), newest first. Kept
   apart from DEMO_ACTIVITY: each workspace's Inbox shows only its own. */
export const DEMO_ACTIVITY_ELSEWHERE: Activity[] = ([
  { id: "a-demo-cs-1", taskId: "t-36", taskTitle: "Sign the clubhouse lighting order", kind: "mention", detail: "Theo Vance", createdAt: minutesAgo(55) },
  { id: "a-demo-cs-2", taskId: "t-35", taskTitle: "Choose the court resurfacing contractor", kind: "approval", detail: "Theo Vance", createdAt: minutesAgo(140),
    meta: { approvalId: "ap-demo-6", event: "requested", status: "pending", rule: "any" } },
  { id: "a-demo-rc-1", taskId: "t-31", taskTitle: "Sign off the onboarding email sequence", kind: "assigned", detail: "Theo Vance", createdAt: daysAgoAt(3, 10, 0), readAt: daysAgoAt(3, 10, 30) },
  { id: "a-demo-hb-1", taskId: "t-42", taskTitle: "Read the Northwind board pack", kind: "assigned", detail: "Sana Rao", createdAt: minutesAgo(400) },
] satisfies Activity[]).sort((x, y) => y.createdAt.localeCompare(x.createdAt));

/* Rules have no conditions yet, so "tag bugs" would tag every new launch task:
   it ships switched off, ready to show (and to switch on). */
export const DEMO_RULES: AutomationRule[] = [
  { id: "rule-bugs", projectId: "p-launch", workspaceId: "ws-foundrise", name: "Tag bugs for engineering",
    trigger: "task_created", actions: [{ type: "add_tag", value: "eng" }], enabled: false },
];

export const DEMO_FORMS: FormDef[] = [
  { id: "form-launch", projectId: "p-launch", workspaceId: "ws-foundrise", name: "Launch requests",
    description: "Ask the launch team for copy, assets or a fix before launch day.", fields: ["description", "priority", "dueDate"] },
  // (Harbour's Fee review is Members only, and Daniel can only view it: its form reads, but doesn't file)
  { id: "form-hb-fees", projectId: "p-hb-fees", workspaceId: "ws-harbour", name: "Fee questions",
    description: "Ask before you quote a client outside their fee band.", fields: ["description"] },
];

export const fmtClock = (m: number): string => {
  const h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? "pm" : "am", hh = h % 12 || 12;
  return mm === 0 ? `${hh}${ap}` : `${hh}:${String(mm).padStart(2, "0")}${ap}`;
};
export const fmtClockRange = (s: number, e: number): string => `${fmtClock(s)} – ${fmtClock(e)}`;
export const fmtDurMin = (m: number): string =>
  m >= 60 ? (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`) : `${m}m`;

export function dueOffset(iso?: string): number {
  if (!iso) return 99;
  const d = new Date(iso + "T00:00:00");
  const today = new Date(KANBO_TODAY.getFullYear(), KANBO_TODAY.getMonth(), KANBO_TODAY.getDate());
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

/* AUTO-PLAN: place tasks into open gaps. deep/create → morning; admin → afternoon.
   Never places anything before "now" (rounded up to the next 5 minutes), never
   on top of a calendar event or a block that's already on the day, and never
   past DAY_END — tasks that don't fit come back in `unplaced`. Tasks already
   marked done are never placed (their existing blocks still count as busy). */
export interface DayPlan { placed: Record<string, number>; unplaced: Task[] }
const SLOT_MIN = 5;
const ceilSlot = (m: number): number => Math.ceil(m / SLOT_MIN) * SLOT_MIN;
export function planDayDetailed(tasks: Task[], events: CalEvent[], opts: { nowMin?: number } = {}): DayPlan {
  // the live time at the moment of planning, not the page-load time
  const earliest = Math.max(DAY_START, ceilSlot(opts.nowMin ?? minutesOf(new Date())));
  const lenOf = (t: Task): number => t.dur || t.focusMin || SLOT_MIN;
  // everything already on the day is busy BEFORE anything is placed — whatever
  // order the tasks arrive in — so a new block can't land on an existing one
  const busy = [
    ...events.map((e) => ({ start: e.start, end: e.end })),
    ...tasks.filter((t) => t.scheduled != null).map((t) => ({ start: t.scheduled!, end: t.scheduled! + lenOf(t) })),
  ].sort((a, b) => a.start - b.start);
  const place = (dur: number, morning: boolean): number | null => {
    const am: [number, number] = [earliest, 12 * 60];
    const pm: [number, number] = [Math.max(earliest, 13 * 60), DAY_END];
    for (const [lo, hi] of morning ? [am, pm] : [pm, am]) {
      // lo is always on the 5-minute grid, so every placement is too
      for (let s = ceilSlot(lo); s + dur <= hi; s += SLOT_MIN) {
        if (!busy.some((b) => s < b.end && s + dur > b.start)) {
          busy.push({ start: s, end: s + dur });
          busy.sort((a, b) => a.start - b.start);
          return s;
        }
      }
    }
    return null;
  };
  const rank: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
  const order = tasks
    .filter((t) => t.scheduled == null && t.status !== "done")
    .sort((a, b) => (dueOffset(a.dueDate) - dueOffset(b.dueDate)) || (rank[a.priority] - rank[b.priority]));
  // The brain can't hold deep focus much past ~90 minutes. Rather than packing
  // the day wall-to-wall, we reserve a short comfort break whenever a continuous
  // run of work reaches the cap — so focus stays sustainable. A single task that
  // legitimately runs longer than the cap is allowed through (we just add the
  // break afterwards).
  const FOCUS_CAP = 90; // minutes of continuous work before a break is due
  const BREAK = 12;     // comfort/reset break, minutes
  const runStartOf = (end: number): number => {
    let start = end;
    for (;;) {
      const prev = busy.find((b) => Math.abs(b.end - start) < 1 && b.start < start);
      if (!prev) return start;
      start = prev.start;
    }
  };
  const placed: Record<string, number> = {};
  const unplaced: Task[] = [];
  for (const task of order) {
    const dur = lenOf(task);
    const s = place(dur, task.energy === "deep" || task.energy === "create");
    if (s == null) { unplaced.push(task); continue; }
    placed[task.id] = s;
    const end = s + dur;
    // if this placement caps off a continuous work run of 90m+, hold the next
    // slot open with a break so the day isn't a relentless block of work
    if (end - runStartOf(s) >= FOCUS_CAP && end + BREAK <= DAY_END) {
      busy.push({ start: end, end: end + BREAK });
      busy.sort((a, b) => a.start - b.start);
    }
  }
  return { placed, unplaced };
}
/* start minute per placed task id (see planDayDetailed for the rules and the
   tasks that didn't fit) */
export function planDay(tasks: Task[], events: CalEvent[], opts: { nowMin?: number } = {}): Record<string, number> {
  return planDayDetailed(tasks, events, opts).placed;
}

/* ---- natural-language capture ----
   Both parsers below are thin wrappers over lib/nlp's parseTask (the one
   grammar), kept with their original signatures and return shapes. They read
   only the tokens they have always read — everything else stays in the title
   exactly as typed — and "next week" is a week today, as it always was. */
const CAPTURE_KINDS: NlpKind[] = ["duration", "date", "priority", "energy"];
const TOKEN_KINDS: NlpKind[] = ["duration", "priority", "date", "project", "person"];
/* capture trims a stranded "-", "–" or ":" too; quick-add keeps them */
const EDGE_SEPARATORS = /^[\s,;:–—-]+|[\s,;:–—-]+$/g;
/* the signed-in user (demo: "m-self") — the store maps it on insert anyway,
   but using the real id keeps the task in My Week before the next reload */
const selfMemberId = (): string => MEMBERS.find((m) => m.type === "self")?.id ?? "m-self";

/* natural-language capture → a task compatible with the schema.
   opts.projectId / opts.assigneeId let the caller file it where the user is
   working (e.g. the active team workspace) instead of Personal / "me". */
export interface CaptureOptions { projectId?: string; assigneeId?: string }
let _capId = 1000;
export function parseCapture(text: string, opts: CaptureOptions = {}): Task | null {
  if (!text.trim()) return null;
  const p = parseTask(text, { today: KANBO_TODAY, kinds: CAPTURE_KINDS, nextWeek: "+7", priorityWords: true });
  return captureTask(p, opts);
}

/* Today's capture reads the whole grammar, as quick capture does: a time
   ("3pm"), an estimate ("~30m", which is also how long the block is when no
   length is typed), "@person", "#project", "every mon", "from mon". Every
   word it reads comes out of the title, so what the parse line promised is
   what's created. A task for a later day is filed for that day, not today's
   plan; one for someone else starts off their day (App keeps it off it). */
export interface TodayCaptureOptions extends CaptureOptions {
  projects?: { id: string; name: string }[];
  members?: { id: string; name: string }[];
}
/** What's added on Today goes on today's plan, unless it's given a later day to be due or to start on. */
export function isForToday(t: { dueDate?: string; startDate?: string }): boolean {
  const today = toLocalISO(KANBO_TODAY), later = (d?: string) => !!d && d > today;
  return !later(t.dueDate) && !later(t.startDate);
}
export function parseTodayCapture(text: string, opts: TodayCaptureOptions = {}): { task: Task; parsed: ParsedTask } | null {
  if (!text.trim()) return null;
  const p = parseTask(text, { today: KANBO_TODAY, projects: opts.projects, members: opts.members, priorityWords: true });
  const estimateMin = p.effortHours != null ? Math.round(p.effortHours * 60) : undefined;
  const task = captureTask(p.focusMin == null && estimateMin ? { ...p, focusMin: estimateMin } : p, {
    projectId: p.projectId || opts.projectId,
    assigneeId: p.assigneeId || opts.assigneeId,
  });
  return {
    task: {
      ...task,
      ...(p.dueTime ? { dueTime: p.dueTime } : {}),
      ...(p.startDate ? { startDate: p.startDate } : {}),
      ...(p.recurrence ? { recurrence: p.recurrence } : {}),
      ...(p.effortHours != null ? { effortHours: p.effortHours } : {}),
      planToday: isForToday({ dueDate: task.dueDate, startDate: p.startDate }),
    },
    parsed: p,
  };
}

function captureTask(p: ParsedTask, opts: CaptureOptions): Task {
  let s = tidyTitle(p.title, EDGE_SEPARATORS);
  const dur = p.focusMin != null ? Math.max(SLOT_MIN, p.focusMin) : 30;
  let energy: EnergyKind = "admin";
  let tag: string | null = null;
  if (p.energy === "deep") { energy = "deep"; tag = "writing"; }
  else if (/\bdesign|creativ/i.test(s)) { energy = "create"; tag = "design"; }
  else if (/\bcall\b|\bmeet|\binterview/i.test(s)) { energy = "collab"; tag = "research"; }
  if (!s) s = "New task";
  // built-in tag ids only exist in demo mode — real accounts have their own tags
  const tags = tag && !isSupabaseConfigured && TAGS[tag] ? [tag] : [];
  return {
    id: "t-cap" + (++_capId), title: s.charAt(0).toUpperCase() + s.slice(1), description: "",
    status: "todo", priority: p.priority ?? "medium", projectId: opts.projectId || "p-personal", assigneeId: opts.assigneeId || selfMemberId(),
    dueDate: p.dueDate, tags, dependencies: [], subtasks: [], comments: 0,
    focusMin: dur, dur, energy, scheduled: null, aiScore: 60,
    aiReason: "Captured just now — drag it onto your day, or let Plan my day place it.", planToday: true,
  };
}

/* Natural-language tokens for the New-task quick add:
   "Email Sara tomorrow 90m #Foundrise !high @dan" → fields + cleaned title. */
export interface ParsedTokens { title: string; dueDate?: string; priority?: Priority; projectId?: string; assigneeId?: string; focusMin?: number }
export function parseTaskTokens(text: string, projects: { id: string; name: string }[] = [], members: { id: string; name: string }[] = [],
  opts: { dateOrder?: "dmy" | "mdy" } = {}): ParsedTokens {
  // (an import passes its file's date order, so "10/3" in a US list is 3 October)
  const p = parseTask(text, { today: KANBO_TODAY, projects, members, kinds: TOKEN_KINDS, nextWeek: "+7", dateOrder: opts.dateOrder });
  const out: ParsedTokens = { title: p.title };
  if (p.focusMin != null) out.focusMin = p.focusMin;
  if (p.priority) out.priority = p.priority;
  if (p.dueDate) out.dueDate = p.dueDate;
  if (p.projectId) out.projectId = p.projectId;
  if (p.assigneeId) out.assigneeId = p.assigneeId;
  return out;
}
