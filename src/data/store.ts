/* ============================================================
   KANBO — data store
   One interface, two adapters:
   - mock    : in-memory demo data (no backend needed)
   - supabase: real Postgres persistence
   Components depend only on the domain types, never the adapter.
   ============================================================ */
import type { RealtimeChannel, RealtimePostgresChangesPayload, SupabaseClient } from "@supabase/supabase-js";
import { isNative } from "../lib/native";
import { aiRefused, fromPhoneAi } from "../lib/agreements";
import { supabase, isSupabaseConfigured } from "../lib/supabase";
import { needs, offlineQueue, LEGACY_QUEUE_KEY, type About, type ChecklistItem, type QueuedMutation } from "../lib/offlineQueue";
import { movesOf, onto, type Moves } from "../lib/moves";
import { reportError } from "../lib/monitoring";
import { ContentKept, isContentKept } from "../lib/leaving";
import { fileError } from "../lib/newPeople";
import { parseActivityMeta } from "../lib/activityMeta";
import { parseBoardSettings, parseOnboardingState } from "../lib/profileState";
import { noteMore } from "../lib/mail/connectFrom";
import { noteRhythmSchema, parseRhythm, rhythmOn, rhythmRow, type UpdateRhythm } from "../lib/updateRhythm";
import { noteRolloutSchema, parseRollout, rolloutRow } from "../lib/rolloutPlan";
import { accessOn, accessSchema, canManagePeople, canSetVisibility, keepsEdit, mayMakePrivate, noteAccessSchema, projectRank, roleOf, taskRank, visibilityOf, type AccessCtx } from "../lib/projectAccess";
import { DEMO_APPROVAL_ACTIVITY, demoApprovalEvents } from "../lib/approvals";
import { sampleCrm } from "../lib/crmSample";
import { demoMeetingActivity } from "../lib/meetings/demo";
import { demoNotifyActivity } from "../lib/notifyDemo";
import type { BoardSettingsChange } from "../components/tasks/otherViewsLogic";
import {
  TASKS, PROJECTS, MEMBERS, WORKSPACES, energyOf, PLAN_TODAY_IDS, setReferenceData, DEMO_PROJECT_MEMBERS,
  PERSONAL_PROJECT, PERSONAL_WORKSPACE, BUILTIN_TAGS, getMember, getProject, toLocalISO, todayISO, SELF_COLOR,
  DEMO_ACTIVITY, DEMO_ACTIVITY_ELSEWHERE, DEMO_UPDATE_ACTIVITY, DEMO_GOALS, DEMO_GOAL_CHECKINS, DEMO_GOAL_LINKS, DEMO_PORTFOLIOS, DEMO_STATUS_UPDATES, DEMO_TASK_EVENTS, DEMO_RULES, DEMO_FORMS,
  EVENTS, KANBO_TODAY,
} from "./data";
import { demoCalendarAccounts, type DemoCalendarAccount } from "./demoCalendars";
import type { DemoBook } from "./demoBook";
import { parseSections, sectionsAsText } from "../lib/updateSections";
import { noteUpdateColumns } from "../lib/updateSchema";
import type { Task, Member, Project, Workspace, WorkspaceMember, Subtask, TagDef, Comment, Activity, ActivityKind, Attachment, Subscription, Plan, SubStatus, Status, Priority, EnergyKind, Recurrence, Role, Profile, AccessRequest, CalProvider, CalendarConnection, ExternalEvent, EventPerson, EventAnswer, ExtCalendar, CalendarRead, CalendarWarning, CustomValue, CustomFieldDef, Section, SavedSearch, Goal, GoalStatus, GoalCheckin, GoalExtras, GoalLink, GoalLinkKind, GoalPatch, Portfolio, StatusUpdate, StatusKind, UpdateSections, AutomationRule, AutomationAction, FormDef, FormFieldKey, WorkspaceEvent, TaskUserState, TaskUserStatePatch, NotifyPrefs, BoardSettings, RolloutPlan, ProjectMember, ProjectRole, ProjectVisibility, ProjectAccessSettings, NotionBlocker } from "./types";
import type { AiOutcome, AskAction, AskContext, AskResult, ExtractedTask } from "../lib/askTypes";
import type { TemplateApplyDeps } from "../lib/templates";
import type { Note } from "./taskCopy";
import {
  loadPlanState, restorePlanState, resetPlanState, planTableMissing, onPlanWrite, planMode, planUser, planEntry,
  writePlan, withPlanDay, pendingPlans, settlePlan, discardPlan, prunePendingPlans, remapPlanTask, applyRemotePlan,
  mergeOwnPlans, planRowToState, toPlanRow, PLAN_COLUMN, PLAN_FIELDS,
} from "./planState";

export interface Bootstrap {
  tasks: Task[];
  projects: Project[];
  tags: Record<string, TagDef>;
  workspaces: Workspace[];
  members: WorkspaceMember[];
  currentUserId: string;
  defaultWorkspace: string | null;
  profile: Profile | null;
  sections: Section[];
  customFields: CustomFieldDef[];
  savedSearches: SavedSearch[];
  goals: Goal[];
  /** 0052's check-ins (newest first) and links; null until 0052 is run; undefined when they couldn't be read this time (keep what's on screen) */
  goalExtras?: GoalExtras | null;
  portfolios: Portfolio[];
  statusUpdates: StatusUpdate[];
  automationRules: AutomationRule[];
  forms: FormDef[];
  /** 0058's project_members (who's on which project); null until 0058 is run; undefined when they
   *  couldn't be read this time (keep what's on screen) */
  projectMembers?: ProjectMember[] | null;
  /** Parts whose query failed on this load. Their lists above are the last
   *  good copy cached on this device (or empty), not the server's, so a
   *  caller that already has them on screen should keep its own. */
  partial?: BootPartial;
  /** the server couldn't be asked: this device's last copy */
  copy?: true;
  /** (the phone app) …or it hasn't been waited for: the copy is up before its answer, which is on its way like any other */
  early?: true;
}
export interface BootPartial { profile?: true; projects?: true; tags?: true; workspaces?: true; members?: true }

/** For a reload while the lists are already on screen: each part this load
 *  couldn't read (see `partial`) takes the on-screen copy, which is newer than
 *  the device snapshot bootstrap filled it from — so a passing error can't
 *  bring back a deleted project or undo a rename. Parts the caller doesn't pass
 *  stay as loaded. Not for the first load, where the snapshot is the best copy. */
export function keepOnScreen(b: Bootstrap, onScreen: Partial<Pick<Bootstrap, "profile" | "projects" | "tags" | "workspaces" | "members">>): Bootstrap {
  const p = b.partial;
  if (!p) return b;
  const out = { ...b };
  if (p.profile && onScreen.profile !== undefined) out.profile = onScreen.profile;
  // (0058: the on-screen list may hold a project this reload was for — one you've just lost)
  if (p.projects && onScreen.projects) {
    out.projects = vouchedProjects(onScreen.projects, { uid: b.currentUserId, workspaces: b.workspaces, members: b.members,
      projectMembers: b.projectMembers, taskProjects: new Set(b.tasks.map((t) => t.projectId)) });
  }
  if (p.tags && onScreen.tags) out.tags = onScreen.tags;
  if (p.workspaces && onScreen.workspaces) out.workspaces = onScreen.workspaces;
  if (p.members && onScreen.members) out.members = onScreen.members;
  return out;
}

/** 0058: a projects read that failed is filled from an earlier copy (the device's snapshot, or on a reload
 *  the list on screen). Where project access is on, that copy can hold a project you've since lost (made
 *  Private, or you were taken off it), so only what this load still vouches for is kept: Personal ones,
 *  every project of a workspace you own, your own, ones this load's tasks or your own project rows point
 *  at, and ones your role there alone lets you see: Whole workspace (not for a guest), and Members only
 *  for an admin. That last part goes by the copy's own visibility, as nothing else this load says it: one
 *  narrowed since the copy was saved stays, with the name, emoji and colour you already had, until the
 *  next good load. Elsewhere (and before 0058) the copy is kept whole. */
export function vouchedProjects(projects: Project[], b: { uid: string; workspaces: Workspace[]; members: WorkspaceMember[];
  projectMembers?: ProjectMember[] | null; taskProjects: Set<string> }): Project[] {
  const gated = new Set(b.workspaces.filter((w) => w.id && accessOn(w)).map((w) => w.id as string));
  if (!gated.size) return projects;
  const kept = projects.filter((p) => {
    const wsId = p.workspaceId ?? null;
    if (!wsId || !gated.has(wsId)) return true;
    const role = roleOf({ wsMembers: b.members, workspaces: b.workspaces }, wsId, b.uid);
    if (role === "owner" || (!!p.ownerId && p.ownerId === b.uid)) return true;
    if (visibilityOf(p) === "workspace" && !!role && role !== "guest") return true;
    if (visibilityOf(p) === "members" && role === "admin") return true;
    if (b.taskProjects.has(p.id)) return true;
    return !!b.projectMembers?.some((m) => m.projectId === p.id && m.userId === b.uid);
  });
  return kept.length === projects.length ? projects : kept;
}

export interface AuthedUser {
  id: string;
  email?: string;
  name?: string;
}

export interface NewProject {
  name: string;
  emoji: string;
  color: string;
  workspaceId: string | null;
  /** The starter template picked for it (the caller adds its tasks; not stored). */
  templateId?: string;
  /** 0058: who can see it (sent only where project access is on; the server fills in the workspace's default otherwise) */
  visibility?: ProjectVisibility;
  /** 0058: people to add to it once it's made (editors; guests commenters) */
  memberIds?: string[];
  /** 0058: their roles, when not editor (a copy keeps each person's role on its source) */
  memberRoles?: Record<string, ProjectRole>;
}

/* fields the prototype derived on load; persisted as columns in Supabase */
function withPlanFields(t: Task): Task {
  const wsId = PROJECTS.find((p) => p.id === t.projectId)?.workspaceId ?? null;
  // (a seed task already placed on the day keeps its slot: Investor call prep in Rillbrook)
  return { ...t, energy: energyOf(t), dur: t.focusMin, scheduled: t.scheduled ?? null, planToday: PLAN_TODAY_IDS.includes(t.id) || !!t.planToday, workspaceId: wsId, recurrence: t.recurrence ?? "none" };
}

const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.round(Math.random() * 1e6));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** True for ids the database can store (uuid columns reject "t-new-…" style ids). */
const isUuid = (id: unknown): id is string => typeof id === "string" && UUID_RE.test(id);
/** A real v4 UUID even where crypto.randomUUID is missing (older Safari, http). */
function uuidv4(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
// ids per `.in()` filter — they travel in the URL, and ~200 uuids already
// brushes the gateway's ~8KB request-line limit.
const IN_CHUNK = 100;

/* Report a problem once per session (keyed), so a persistent misconfiguration
   shows up in monitoring without flooding it. */
const reportedOnce = new Set<string>();
function reportOnce(key: string, error: unknown, context?: Record<string, unknown>) {
  if (reportedOnce.has(key)) return;
  reportedOnce.add(key);
  reportError(error, context);
}

/* Always write rows under the REAL authenticated user id. Reading it from the
   live Supabase session (not app state) means a stale "m-self" placeholder can
   never leak into a uuid column. */
async function authUid(fallback: string): Promise<string> {
  if (!supabase) return fallback;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? fallback;
  } catch { return fallback; } // e.g. an offline token refresh — never lose the write over it
}
/** Who a queued op belongs to, answered WITHOUT waiting on the auth client:
 *  the queue is already scoped to the signed-in user (by bootstrap and on
 *  every auth change). Offline with an expired token, getSession() retries
 *  the refresh for ~25 s, and an edit that isn't in the queue yet is lost if
 *  the tab is closed meanwhile — so writes queue first and never await this.
 *  Null only before the first sign-in is seen; callers then ask the session. */
const queueOwner = (): string | null => offlineQueue.currentUser();

/* ---------- DB row <-> Task mapping (Supabase) ---------- */
interface TaskRow {
  id: string;
  /** the creator; set once, on insert, and never written again */
  user_id?: string | null;
  title: string;
  description: string | null;
  status: Status;
  priority: Priority;
  project_id: string;
  assignee_id: string;
  created_at?: string | null;
  due_date: string | null;
  due_time?: string | null;
  start_date?: string | null;
  original_due_date: string | null;
  completed_at: string | null;
  archived_at?: string | null;
  is_milestone?: boolean | null;
  tags: string[] | null;
  focus_min: number;
  comments: number;
  ai_score: number;
  ai_reason: string | null;
  energy: EnergyKind | null;
  dur: number | null;
  scheduled: number | null;
  plan_today: boolean | null;
  workspace_id?: string | null;
  recurrence?: Recurrence | null;
  position?: number | null;
  parent_id?: string | null;
  my_section_id?: string | null;
  followers?: string[] | null;
  collaborators?: string[] | null;
  reactions?: Record<string, string[]> | null;
  section_id?: string | null;
  custom?: Record<string, unknown> | null;
  effort_hours?: number | null;
  logged_hours?: number | null;
  subtasks?: { id: string; title: string; done: boolean; position?: number }[] | null;
  task_dependencies?: { depends_on: string }[] | null;
  /** 0048 */
  cover_attachment_id?: string | null;
  /** 0049: the Slack message it came from (written only by the Slack app; never sent from here) */
  slack_permalink?: string | null;
}

/** A task row as the app holds it. Kanbo's reason for ranking a task (ai_reason) is never loaded from the
 *  row: it's its assignee's own, and only their plan (task_user_state: fillOwnPlan) holds it. One the app
 *  wrote there before (see patchToRow) was worked out from its writer's tasks, and can name a task the
 *  assignee now (someone it was handed to, say) mustn't see; 0058 clears those when the switch goes on. */
function rowToTask(r: TaskRow): Task {
  const subs = (r.subtasks ?? []).slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? "",
    status: r.status,
    priority: r.priority,
    projectId: r.project_id,
    assigneeId: r.assignee_id,
    parentId: r.parent_id ?? undefined,
    followers: r.followers ?? [],
    collaborators: r.collaborators ?? [],
    reactions: (r.reactions as Record<string, string[]>) ?? {},
    sectionId: r.section_id ?? undefined,
    mySectionId: r.my_section_id ?? undefined,
    custom: (r.custom as Record<string, CustomValue>) ?? {},
    effortHours: r.effort_hours ?? undefined,
    loggedHours: r.logged_hours ?? undefined,
    dueDate: r.due_date ?? undefined,
    dueTime: r.due_time ?? undefined,
    startDate: r.start_date ?? undefined,
    originalDueDate: r.original_due_date ?? undefined,
    completedAt: r.completed_at ?? undefined,
    archivedAt: r.archived_at ?? undefined,
    createdAt: r.created_at ?? undefined,
    isMilestone: r.is_milestone ?? false,
    tags: r.tags ?? [],
    dependencies: (r.task_dependencies ?? []).map((d) => d.depends_on),
    subtasks: subs.map((s) => ({ id: s.id, title: s.title, done: s.done })),
    focusMin: r.focus_min,
    comments: r.comments,
    aiScore: r.ai_score,
    aiReason: undefined,
    energy: r.energy ?? energyOf({ tags: r.tags ?? [] } as Task),
    dur: r.dur ?? r.focus_min,
    scheduled: r.scheduled ?? null,
    planToday: r.plan_today ?? false,
    workspaceId: r.workspace_id ?? null,
    recurrence: r.recurrence ?? "none",
    position: r.position ?? 0,
    createdBy: r.user_id ?? undefined,
    ...(r.cover_attachment_id !== undefined ? { coverAttachmentId: r.cover_attachment_id } : {}),
    ...(r.slack_permalink ? { slackPermalink: r.slack_permalink } : {}),
  };
}

/** A task as the signed-in person creates it: tasks.user_id (read back as
 *  createdBy) is always whoever inserts the row, so a copied task — a
 *  recurrence, a duplicate, an import — carries its new creator rather than
 *  the original's. For the caller's optimistic copy too, so "Waiting on"
 *  lists a task the moment it's made. Never written from a patch. */
export function stampCreator(t: Task, userId: string): Task {
  return !userId || t.createdBy === userId ? t : { ...t, createdBy: userId };
}

interface ProjectRow { id: string; name: string; emoji: string | null; color: string | null; workspace_id: string | null; description?: string | null; status?: string | null; owner_id?: string | null; contributor_ids?: string[] | null; archived_at?: string | null; board_settings?: unknown; update_rhythm?: unknown; visibility?: string | null; }
const VISIBILITY_SET = new Set(["workspace", "members", "private"]);
function rowToProject(r: ProjectRow): Project {
  const board = parseBoardSettings(r.board_settings); // 0048
  return { id: r.id, name: r.name, emoji: r.emoji ?? "📁", color: r.color ?? "oklch(0.74 0.14 230)", workspaceId: r.workspace_id ?? null, description: r.description ?? undefined, status: r.status ?? undefined, ownerId: r.owner_id ?? undefined, contributorIds: r.contributor_ids ?? undefined, archivedAt: r.archived_at ?? null, ...(board ? { boardSettings: board } : {}),
    // 0053: its own update day (null: the workspace's)
    ...("update_rhythm" in r ? { updateRhythm: parseRhythm(r.update_rhythm) } : {}),
    // 0058: who can see it (absent before 0058)
    ...("visibility" in r && typeof r.visibility === "string" && VISIBILITY_SET.has(r.visibility) ? { visibility: r.visibility as ProjectVisibility } : {}) };
}

interface TagRow { id: string; label: string; color: string; workspace_id?: string | null; }

export interface CreatedTag { id: string; label: string; color: string; }

interface CommentRow { id: string; task_id: string; user_id: string; author_name: string; body: string; created_at: string; mentions?: string[] | null; reactions?: Record<string, string[]> | null; parent_id?: string | null; }
function rowToComment(r: CommentRow): Comment {
  return { id: r.id, taskId: r.task_id, authorId: r.user_id, authorName: r.author_name, body: r.body, createdAt: r.created_at, mentions: r.mentions ?? [], reactions: r.reactions ?? {}, parentId: r.parent_id ?? undefined };
}

interface ActivityRow { id: string; task_id: string | null; task_title: string; kind: string; detail: string; created_at: string; archived_at?: string | null; read_at?: string | null; meta?: unknown; }
function rowToActivity(r: ActivityRow): Activity {
  const meta = parseActivityMeta(r.meta); // 0047: approvals and doc mentions
  return { id: r.id, taskId: r.task_id, taskTitle: r.task_title, kind: r.kind as ActivityKind, detail: r.detail, createdAt: r.created_at, readAt: r.read_at ?? undefined, ...(meta ? { meta } : {}) };
}

interface ProfileRow { id: string; first_name: string; last_name: string; pronouns: string; email: string; avatar_url: string | null; approved?: boolean | null; suspended?: boolean | null; is_admin?: boolean | null; notify_prefs?: NotifyPrefs | null; onboarding?: unknown; }
function rowToProfile(r: ProfileRow): Profile {
  const onboarding = r.onboarding !== undefined && r.onboarding !== null ? parseOnboardingState(r.onboarding) : undefined; // 0048
  return { id: r.id, firstName: r.first_name || "", lastName: r.last_name || "", pronouns: r.pronouns || "", email: r.email || "", avatarUrl: r.avatar_url, approved: r.approved ?? undefined, suspended: r.suspended ?? undefined, isAdmin: r.is_admin ?? undefined, notifyPrefs: r.notify_prefs ?? undefined, ...(onboarding ? { onboarding } : {}) };
}
function fullName(p: { firstName: string; lastName: string }): string {
  return [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
}
const AVATAR_BUCKET = "avatars";
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export interface NewActivity {
  taskId: string | null;
  taskTitle: string;
  kind: ActivityKind;
  detail: string;
}

interface WorkspaceRow { id: string; name: string; owner_id: string; logo_url?: string | null; created_at?: string | null; update_rhythm?: unknown; rollout?: unknown;
  project_access?: boolean | null; project_access_default?: string | null; project_access_member_private?: boolean | null; project_access_changed_at?: string | null; }
/** 0058: the workspace's project access settings, read from its row (absent before 0058). */
function rowToAccess(w: WorkspaceRow): { projectAccess?: ProjectAccessSettings } {
  if (!("project_access" in w)) return {};
  const def = typeof w.project_access_default === "string" && VISIBILITY_SET.has(w.project_access_default) ? w.project_access_default as ProjectVisibility : "workspace";
  return { projectAccess: { on: w.project_access === true, defaultVisibility: def, membersMayMakePrivate: w.project_access_member_private === true, changedAt: w.project_access_changed_at ?? null } };
}
/** A workspaces row as the app shows it. */
function rowToWorkspace(w: WorkspaceRow): Workspace {
  return { id: w.id, name: w.name, kind: "team", ownerId: w.owner_id, logoUrl: w.logo_url ?? undefined,
    ...(w.created_at ? { createdAt: w.created_at } : {}),
    // 0053: the team's update day (null: weekly on Friday)
    ...("update_rhythm" in w ? { updateRhythm: parseRhythm(w.update_rhythm) } : {}),
    // 0057: the rollout plan (null: nothing planned yet)
    ...("rollout" in w ? { rollout: parseRollout(w.rollout) } : {}),
    // 0058: project access
    ...rowToAccess(w) };
}
interface ProjectMemberRow { id: string; project_id: string; workspace_id: string; user_id: string; role: string; created_at?: string | null }
const ROLE_SET = new Set(["editor", "commenter", "viewer"]);
function rowToProjectMember(r: ProjectMemberRow): ProjectMember {
  return { id: r.id, projectId: r.project_id, workspaceId: r.workspace_id, userId: r.user_id, role: (ROLE_SET.has(r.role) ? r.role : "viewer") as ProjectRole, ...(r.created_at ? { createdAt: r.created_at } : {}) };
}
interface MemberRow { id: string; workspace_id: string; user_id: string | null; email: string; name: string; role: Role; status: "invited" | "active"; title?: string | null; joined_at?: string | null; created_at?: string | null; }
/** Whose account has which address, from their profiles. */
const accountEmails = new Map<string, string>();
/** A row keeps the address somebody was invited at, and they may have joined with an account of another one (0066): it's the account's that counts. */
function byAccount(m: WorkspaceMember): WorkspaceMember {
  const theirs = m.status === "active" && m.userId ? accountEmails.get(m.userId) : undefined;
  // (0058: a guest's view of someone on their projects carries no email, and gets none here)
  return theirs && m.email && theirs.toLowerCase() !== m.email.trim().toLowerCase() ? { ...m, email: theirs, invitedEmail: m.email } : m;
}
function rowToWsMember(r: MemberRow): WorkspaceMember {
  // (0058: a guest's view of someone on their projects carries no email)
  return byAccount({ id: r.id, workspaceId: r.workspace_id, userId: r.user_id, email: r.email ?? "", name: r.name, role: r.role, status: r.status, title: r.title ?? undefined,
    // 0057: when they joined (absent before it), and when an invite went out
    ...("joined_at" in r ? { joinedAt: r.joined_at ?? null } : {}),
    ...(r.status === "invited" && r.created_at ? { invitedAt: r.created_at } : {}) });
}

const MEMBER_COLORS = [
  "oklch(0.74 0.14 230)", "oklch(0.78 0.15 70)", "oklch(0.74 0.16 305)",
  "oklch(0.7 0.13 20)", "oklch(0.75 0.13 155)", "oklch(0.7 0.02 240)",
];

interface AttachmentRow { id: string; task_id: string; user_id?: string | null; name: string; size: number; mime: string; path: string; created_at: string; }
function rowToAttachment(r: AttachmentRow, url?: string): Attachment {
  return { id: r.id, taskId: r.task_id, name: r.name, size: r.size, mime: r.mime, path: r.path, url, createdAt: r.created_at, userId: r.user_id ?? undefined };
}

const ATTACH_BUCKET = "task-files";
/** Files of attachOnce that got there and whose row didn't: the next try needn't send them again. */
const storedFiles = new Set<string>();

// Call the `calendar` Edge Function with the live session token: GET with
// query-string actions, or POST with a JSON body. Throws a CalendarError with
// the function's message (and its `reason`, e.g. "needs_migration") on non-2xx.
const CALENDAR_FN = (import.meta.env.VITE_SUPABASE_URL || "") + "/functions/v1/calendar";
export class CalendarError extends Error {
  /** maybe: nobody can tell whether it was done */
  constructor(message: string, public status = 0, public reason?: string, public maybe = false) { super(message); this.name = "CalendarError"; }
}
type CalendarCall = (qs: string, body?: Record<string, unknown>, leaving?: boolean) => Promise<Record<string, unknown>>;
/** Signed in and ready: what it gives back asks at once, also while the page is being closed (when there's no time left to look up a token). */
async function calendarCaller(): Promise<CalendarCall> {
  if (!supabase) throw new CalendarError("Calendar sync needs the live backend.");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new CalendarError("Not signed in.");
  const headers: Record<string, string> = { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || "", Authorization: `Bearer ${token}` };
  return async (qs, body, leaving) => calendarAnswer(await fetch(`${CALENDAR_FN}${qs}`, body
    ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), ...(leaving ? { keepalive: true } : {}) }
    : { headers }));
}
const callCalendarFn: CalendarCall = async (qs, body) => (await calendarCaller())(qs, body);
/** Which way of changing events this page knows. The function says what may be changed only to one it holds to be good enough (calendar/index.ts,
 *  PAGE_FROM): a page that was opened before a repair goes on reading until it's loaded again. To be raised here and there together. */
const CAL_PAGE = 2;
async function calendarAnswer(res: Response): Promise<Record<string, unknown>> {
  const out = await res.json().catch(() => ({})) as { error?: string; reason?: string; maybe?: boolean };
  if (!res.ok) throw new CalendarError(out.error || `Calendar request failed (${res.status})`, res.status, out.reason, out.maybe === true);
  return out as Record<string, unknown>;
}

/** The copy for a calendar function that predates choosing calendars. */
const CHOOSE_NEEDS_UPDATE = "Choosing calendars needs Kanbo's latest calendar update. Until then Kanbo shows each account's main calendar.";
const asCalendarError = (e: unknown): Error =>
  e instanceof CalendarError && (e.reason === "needs_migration" || /unknown action/i.test(e.message)) ? new CalendarError(CHOOSE_NEEDS_UPDATE, e.status, "needs_update")
    : e instanceof Error ? e : new Error("Couldn't reach your calendar.");

const CAL_HEX = /^#[0-9a-f]{6}$/i;
const RSVP = new Set<EventAnswer>(["yes", "no", "maybe", "asked"]);
/** A meeting's attendees from the server, made safe to show. */
export function cleanAttendees(raw: unknown[]): EventPerson[] {
  const out: EventPerson[] = [];
  for (const r of raw.slice(0, 50)) {
    const a = r as Record<string, unknown> | null;
    const email = typeof a?.email === "string" ? a.email.trim().toLowerCase().slice(0, 254) : "";
    if (!email.includes("@")) continue;
    out.push({ email, name: typeof a!.name === "string" ? a!.name.slice(0, 120) : "", ...(a!.organizer === true ? { organizer: true as const } : {}), ...(a!.declined === true ? { declined: true as const } : {}),
      ...(RSVP.has(a!.rsvp as EventAnswer) ? { rsvp: a!.rsvp as EventAnswer } : {}), ...(a!.optional === true ? { optional: true as const } : {}), ...(a!.self === true ? { self: true as const } : {}),
      ...(typeof a!.note === "string" && a!.note ? { note: a!.note.slice(0, 1000) } : {}) });
  }
  return out;
}
/** An event from the server, made safe to show: a plain colour, https links only, and its people cleaned. */
export function cleanEvent(e: ExternalEvent): ExternalEvent {
  if (e.color && !CAL_HEX.test(e.color)) delete e.color;
  // who's in it: plain strings only, at most 50
  if (Array.isArray(e.attendees)) e.attendees = cleanAttendees(e.attendees);
  else delete e.attendees;
  if (e.also) { const also = Array.isArray(e.also) ? e.also.filter((k) => typeof k === "string").slice(0, 50) : []; if (also.length) e.also = also; else delete e.also; }
  const https = (u: unknown) => typeof u === "string" && /^https:\/\//i.test(u);
  if (e.link && !https(e.link)) delete e.link;
  if (e.join && !https(e.join.url)) delete e.join;
  if (!https(e.joinUrl)) delete e.joinUrl;
  return e;
}
/** A calendar from the server, made safe to show (strings only, a plain hex colour). */
function toExtCalendar(raw: unknown): ExtCalendar | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c.id !== "string" || !c.id) return null;
  return {
    id: c.id, name: typeof c.name === "string" && c.name ? c.name : c.id,
    color: typeof c.color === "string" && CAL_HEX.test(c.color) ? c.color.toLowerCase() : "",
    primary: c.primary === true,
    ...(typeof c.accessRole === "string" ? { accessRole: c.accessRole } : {}),
    ...(typeof c.selected === "boolean" ? { selected: c.selected } : {}),
    ...(typeof c.canWrite === "boolean" ? { canWrite: c.canWrite } : {}),
  };
}
const toExtCalendars = (raw: unknown): ExtCalendar[] => (Array.isArray(raw) ? raw.map(toExtCalendar).filter((c): c is ExtCalendar => !!c) : []);
/** A connection from action=list: the new shape, or the old one (provider + account_email, one per provider). */
function toConnection(raw: unknown, multi: boolean): CalendarConnection | null {
  const c = raw as Record<string, unknown> | null;
  const provider = c?.provider;
  if (provider !== "google" && provider !== "microsoft") return null;
  const id = typeof c!.id === "string" && c!.id ? c!.id : provider;
  return {
    id, provider,
    accountEmail: String(c!.accountEmail ?? c!.account_email ?? ""),
    selectedCalendars: Array.isArray(c!.selectedCalendars) ? toExtCalendars(c!.selectedCalendars) : null,
    createdAt: (c!.createdAt ?? c!.created_at) as string | undefined,
    canChoose: multi && id !== provider,
    ...(typeof c!.canWrite === "boolean" ? { canWrite: c!.canWrite } : {}),
  };
}

/* demo calendars: two accounts, several calendars each (session-only, like the rest of demo mode) */
let demoCal: DemoCalendarAccount[] | null = null, demoBook: DemoBook | null = null;
const demoCalAccounts = () => (demoCal ??= demoCalendarAccounts());
/** what's in them, and what's been done to it in this visit */
const demoCalBook = async () => { const { DemoBook: Book } = await import("./demoBook"); return (demoBook ??= new Book(demoCalAccounts, KANBO_TODAY, EVENTS)); };
const demoConnection = (a: DemoCalendarAccount): CalendarConnection => ({
  id: a.id, provider: a.provider, accountEmail: a.accountEmail, canChoose: true, canWrite: a.canWrite,
  selectedCalendars: a.selected === null ? null : a.calendars.filter((c) => a.selected!.includes(c.id)).map(({ selected: _s, ...c }) => ({ ...c })),
});

/* demo-mode in-memory stores (session-only, like the rest of demo mode) */
const demoComments: Record<string, Comment[]> = {};
let demoActivity: Activity[] = [];
let demoArchived: Activity[] = [];
let demoProfile: Profile | null = null;
let demoWorkspaces: Workspace[] = [];
let demoMembers: WorkspaceMember[] = [];
/** 0058 in the demo: who's on which project (seeded once, then the five access calls change it) */
let demoProjectMembers: ProjectMember[] | null = null;
/** the demo's rank questions, asked as Daniel (m-self) */
function demoAccessCtx(projects: Project[] = PROJECTS): AccessCtx {
  return { me: "m-self", workspaces: demoWorkspaces, projects, wsMembers: demoMembers, members: demoProjectMembers ?? [] };
}
const demoAttachments: Record<string, Attachment[]> = {};
// the seeded inbox goes in once per page session, so reading or clearing it
// sticks across reloads of the demo workspace
let demoInboxSeeded = false;
/** Deep copies of seed rows (plain data), so nothing the app does to its
 *  lists can reach back into the seed or into another load's copy. */
const seedCopy = <T>(rows: readonly T[]): T[] => rows.map((r) => JSON.parse(JSON.stringify(r)) as T);
/* 0048 search demo: the demo tasks' comment threads (their counts match each task's `comments`), fetched
   the first time a thread is read so the shell stays flat. Comments added this visit keep their places. */
let demoThreadsSeeded: Promise<void> | null = null;
const seedDemoThreads = (): Promise<void> => (demoThreadsSeeded ??= import("../lib/search/demoCorpus").then(({ demoSearchComments }) => {
  for (const c of demoSearchComments()) {
    const list = (demoComments[c.taskId] ??= []);
    if (!list.some((x) => x.id === c.id)) list.push(c);
  }
  for (const k in demoComments) demoComments[k].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}, () => { demoThreadsSeeded = null; }));
const newestFirst = (a: { createdAt: string }, b: { createdAt: string }) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/* camelCase patch -> snake_case task row. createdBy (tasks.user_id) is never
   in here: the creator is fixed on insert and no edit may change it. */
function patchToRow(patch: Partial<Task>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if ("status" in patch) row.status = patch.status;
  if ("priority" in patch) row.priority = patch.priority;
  if ("completedAt" in patch) row.completed_at = patch.completedAt ?? null;
  if ("scheduled" in patch) row.scheduled = patch.scheduled ?? null;
  if ("planToday" in patch) row.plan_today = patch.planToday;
  if ("dueDate" in patch) row.due_date = patch.dueDate ?? null;
  if ("originalDueDate" in patch) row.original_due_date = patch.originalDueDate ?? null;
  if ("projectId" in patch) row.project_id = patch.projectId;
  if ("title" in patch) row.title = patch.title;
  if ("description" in patch) row.description = patch.description;
  if ("assigneeId" in patch) row.assignee_id = patch.assigneeId;
  if ("tags" in patch) row.tags = patch.tags;
  if ("energy" in patch) row.energy = patch.energy;
  if ("comments" in patch) row.comments = patch.comments;
  if ("focusMin" in patch) row.focus_min = patch.focusMin;
  if ("recurrence" in patch) row.recurrence = patch.recurrence;
  if ("workspaceId" in patch) row.workspace_id = patch.workspaceId ?? null;
  if ("aiScore" in patch) row.ai_score = patch.aiScore;
  // Kanbo's reason for ranking a task is never stored on its row, only cleared there: the row is read by
  // everyone who can see the task, and a reason worked out from a batch of someone's tasks can name one in
  // a project those readers can't see (or another business's). The text stays in the writer's own plan
  // (task_user_state: mirrorOwnPlan, once the write lands).
  if ("aiReason" in patch) row.ai_reason = null;
  if ("position" in patch) row.position = patch.position;
  if ("dueTime" in patch) row.due_time = patch.dueTime ?? null;
  if ("startDate" in patch) row.start_date = patch.startDate ?? null;
  if ("archivedAt" in patch) row.archived_at = patch.archivedAt ?? null;
  if ("isMilestone" in patch) row.is_milestone = patch.isMilestone ?? false;
  if ("parentId" in patch) row.parent_id = patch.parentId ?? null;
  if ("followers" in patch) row.followers = patch.followers ?? [];
  if ("collaborators" in patch) row.collaborators = patch.collaborators ?? [];
  if ("reactions" in patch) row.reactions = patch.reactions ?? {};
  if ("sectionId" in patch) row.section_id = patch.sectionId ?? null;
  if ("mySectionId" in patch) row.my_section_id = patch.mySectionId ?? null;
  if ("custom" in patch) row.custom = patch.custom ?? {};
  if ("effortHours" in patch) row.effort_hours = patch.effortHours ?? null;
  if ("coverAttachmentId" in patch) row.cover_attachment_id = patch.coverAttachmentId ?? null;   // 0048
  if ("loggedHours" in patch) row.logged_hours = patch.loggedHours ?? null;
  if ("dur" in patch) row.dur = patch.dur ?? null;
  return row;
}

// Columns a write had to drop because the live DB doesn't have them yet (a
// migration not applied). Each is reported once, so "the schema is behind"
// is visible in monitoring instead of fields silently not saving.
const strippedColumns = new Set<string>();
/** Columns stripped from writes this session because the database lacks them. */
export function getStrippedColumns(): string[] { return [...strippedColumns]; }

// The column named in a missing-column error, or null.
function missingColumn(message?: string): { col: string; table?: string } | null {
  if (!message) return null;
  // PostgREST schema cache: Could not find the 'due_time' column of 'tasks' …
  let m = message.match(/Could not find the '([^']+)' column(?: of '([^']+)')?/i);
  if (m) return { col: m[1], table: m[2] };
  // Postgres 42703: column tasks.due_time does not exist  |  column "due_time" does not exist
  //                 | column "due_time" of relation "tasks" does not exist
  m = message.match(/column\s+"?(?:([\w]+)\.)?([a-z0-9_]+)"?(?:\s+of relation\s+"?([\w]+)"?)?\s+does not exist/i);
  if (m) return { col: m[2], table: m[1] ?? m[3] };
  return null;
}
function noteStripped(col: string, table?: string) {
  if (strippedColumns.has(col)) return;
  strippedColumns.add(col);
  reportError(new Error("schema behind: " + col), { op: "schema-behind", column: col, table });
}

// If a write failed because the DB doesn't have a column (a migration not yet
// applied), return a copy of the row with that column removed; null if the
// error isn't a missing-column error or the column isn't in the row.
function withoutMissingColumn(row: Record<string, unknown>, message?: string): Record<string, unknown> | null {
  const miss = missingColumn(message);
  if (!miss || !(miss.col in row)) return null;
  noteStripped(miss.col, miss.table);
  const copy = { ...row };
  delete copy[miss.col];
  return copy;
}

function taskToInsertRow(t: Task, userId: string): Record<string, unknown> {
  const row: Record<string, unknown> = {
    user_id: userId,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    project_id: t.projectId,
    assignee_id: t.assigneeId === "m-self" ? userId : t.assigneeId,
    due_date: t.dueDate ?? null,
    tags: t.tags,
    focus_min: t.focusMin,
    comments: t.comments,
    ai_score: t.aiScore,
    // (never a reason: see patchToRow)
    energy: t.energy ?? null,
    dur: t.dur ?? t.focusMin,
    scheduled: t.scheduled ?? null,
    plan_today: t.planToday ?? true,
    workspace_id: t.workspaceId ?? null,
    recurrence: t.recurrence ?? "none",
    position: t.position ?? null,
  };
  // only send these when set, so a normal task insert never depends on a
  // later migration (0015/0018 and on) being applied — and one that isn't is
  // stripped rather than losing the task. A task created done (an import, a
  // completed recurrence) keeps its completion date; a monthly series keeps
  // its anchor day (see seriesAnchorDay).
  if (t.completedAt) row.completed_at = t.completedAt;
  if (t.archivedAt) row.archived_at = t.archivedAt;
  if (t.originalDueDate) row.original_due_date = t.originalDueDate;
  if (t.dueTime) row.due_time = t.dueTime;
  if (t.startDate) row.start_date = t.startDate;
  if (t.isMilestone) row.is_milestone = true;
  if (t.parentId) row.parent_id = t.parentId;
  if (t.followers && t.followers.length) row.followers = t.followers;
  if (t.collaborators && t.collaborators.length) row.collaborators = t.collaborators;
  if (t.reactions && Object.keys(t.reactions).length) row.reactions = t.reactions;
  if (t.sectionId) row.section_id = t.sectionId;
  if (t.mySectionId) row.my_section_id = t.mySectionId;
  if (t.custom && Object.keys(t.custom).length) row.custom = t.custom;
  if (t.effortHours != null) row.effort_hours = t.effortHours;
  if (t.loggedHours != null) row.logged_hours = t.loggedHours;
  return row;
}

// tasks ↔ task_dependencies has TWO foreign keys (task_id and depends_on), so
// the embed MUST name the FK or PostgREST returns 300 PGRST201 and the whole
// query fails. We want this task's own dependency rows (task_id = id).
const TASK_SELECT = "*, subtasks(*), task_dependencies!task_dependencies_task_id_fkey(depends_on)";

interface SectionRow { id: string; project_id: string; workspace_id: string | null; name: string; position: number | null }
const rowToSection = (r: SectionRow): Section => ({ id: r.id, projectId: r.project_id, workspaceId: r.workspace_id, name: r.name, position: r.position ?? undefined });
interface CustomFieldRow { id: string; project_id: string; workspace_id: string | null; name: string; type: string; options: string[] | null; position: number | null }
const rowToCustomField = (r: CustomFieldRow): CustomFieldDef => ({ id: r.id, projectId: r.project_id, workspaceId: r.workspace_id, name: r.name, type: r.type as CustomFieldDef["type"], options: r.options ?? [], position: r.position ?? undefined });
interface SavedSearchRow { id: string; name: string; query: unknown }
interface GoalRow { id: string; workspace_id: string | null; name: string; description: string | null; target: number | null; current: number | null; unit: string | null; due: string | null; status: string; position: number | null; parent_id?: string | null; project_id?: string | null; created_at?: string;
  // 0052 (absent before it's run: the goal reads as it always did)
  owner_id?: string | null; contributors?: string[] | null; period?: string | null; period_start?: string | null; period_end?: string | null; start_value?: number | string | null;
  direction?: string | null; confidence?: number | null; kind?: string | null; visibility?: string | null; archived_at?: string | null; icon?: string | null; color?: string | null; pace?: string | null; weight?: number | string | null }
// numeric columns can arrive as strings (PostgREST keeps big numerics exact)
const numOrNull = (v: number | string | null | undefined): number | null => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));
const rowToGoal = (r: GoalRow): Goal => ({
  id: r.id, workspaceId: r.workspace_id, name: r.name, description: r.description ?? undefined, target: numOrNull(r.target) ?? undefined, current: numOrNull(r.current) ?? undefined, unit: r.unit ?? undefined, due: r.due ?? undefined, status: (r.status as GoalStatus) ?? "on_track", position: r.position ?? undefined, parentId: r.parent_id ?? undefined, projectId: r.project_id ?? undefined,
  ...(r.created_at ? { createdAt: r.created_at } : {}),
  ...("owner_id" in r ? {
    ownerId: r.owner_id ?? null, contributors: r.contributors ?? [], period: r.period ?? null, periodStart: r.period_start ?? null, periodEnd: r.period_end ?? null,
    startValue: numOrNull(r.start_value), direction: r.direction === "lower" ? "lower" as const : "higher" as const, confidence: r.confidence ?? null,
    kind: (r.kind === "key_result" || r.kind === "metric" ? r.kind : "objective") as Goal["kind"], visibility: r.visibility === "leadership" ? "leadership" as const : "everyone" as const,
    archivedAt: r.archived_at ?? null, icon: r.icon ?? null, color: r.color ?? null,
    pace: (r.pace === "backloaded" || r.pace === "off" ? r.pace : "linear") as Goal["pace"], weight: numOrNull(r.weight),
  } : {}),
});
interface GoalCheckinRow { id: string; goal_id: string; workspace_id: string | null; author_id: string | null; value: number | string; confidence: number | null; note: string | null; created_at: string; prev_value?: number | string | null }
const rowToCheckin = (r: GoalCheckinRow): GoalCheckin => ({
  id: r.id, goalId: r.goal_id, workspaceId: r.workspace_id, authorId: r.author_id ?? null, value: numOrNull(r.value) ?? 0,
  confidence: r.confidence ?? null, ...(r.note ? { note: r.note } : {}), createdAt: r.created_at,
  ...(r.prev_value != null ? { prevValue: numOrNull(r.prev_value) } : {}),
});
interface GoalLinkRow { id: string; goal_id: string; workspace_id: string | null; kind: string; target_id: string; created_at?: string }
const rowToGoalLink = (r: GoalLinkRow): GoalLink => ({ id: r.id, goalId: r.goal_id, workspaceId: r.workspace_id, kind: r.kind as GoalLinkKind, targetId: r.target_id, ...(r.created_at ? { createdAt: r.created_at } : {}) });
/** A goal patch as goals columns (0052's only when they're in the patch). */
function goalPatchRow(patch: GoalPatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if ("name" in patch) row.name = patch.name;
  if ("description" in patch) row.description = patch.description?.trim() || null;
  if ("target" in patch) row.target = patch.target ?? null;
  if ("current" in patch) row.current = patch.current ?? null;
  if ("unit" in patch) row.unit = patch.unit ?? null;
  if ("due" in patch) row.due = patch.due ?? null;
  if ("status" in patch) row.status = patch.status;
  if ("parentId" in patch) row.parent_id = patch.parentId ?? null;
  if ("projectId" in patch) row.project_id = patch.projectId ?? null;
  if ("ownerId" in patch) row.owner_id = patch.ownerId ?? null;
  if ("contributors" in patch) row.contributors = patch.contributors ?? [];
  if ("period" in patch) row.period = patch.period ?? null;
  if ("periodStart" in patch) row.period_start = patch.periodStart ?? null;
  if ("periodEnd" in patch) row.period_end = patch.periodEnd ?? null;
  if ("startValue" in patch) row.start_value = patch.startValue ?? null;
  if ("direction" in patch) row.direction = patch.direction ?? "higher";
  if ("confidence" in patch) row.confidence = patch.confidence ?? null;
  if ("kind" in patch) row.kind = patch.kind ?? "objective";
  if ("visibility" in patch) row.visibility = patch.visibility ?? "everyone";
  if ("archivedAt" in patch) row.archived_at = patch.archivedAt ?? null;
  if ("icon" in patch) row.icon = patch.icon ?? null;
  if ("color" in patch) row.color = patch.color ?? null;
  if ("pace" in patch) row.pace = patch.pace ?? "linear";
  if ("weight" in patch) row.weight = patch.weight ?? null;
  return row;
}
interface PortfolioRow { id: string; workspace_id: string | null; name: string; project_ids: string[] | null; created_at?: string;
  owner_id?: string | null; description?: string | null; target_date?: string | null; follower_ids?: string[] | null; color?: string | null; emoji?: string | null }
// owner_id … emoji arrive with 0054 (portfolio pages); absent before, and the page says they aren't switched on
const rowToPortfolio = (r: PortfolioRow): Portfolio => ({ id: r.id, workspaceId: r.workspace_id, name: r.name, projectIds: r.project_ids ?? [],
  ...("owner_id" in r ? { ownerId: r.owner_id ?? null, description: r.description ?? null, targetDate: r.target_date ? String(r.target_date).slice(0, 10) : null,
    followerIds: r.follower_ids ?? [], color: r.color ?? null, emoji: r.emoji ?? null } : {}) });
/** 0054's portfolio details, as columns (a patch's keys → the row's) */
const PORTFOLIO_COLUMNS = { ownerId: "owner_id", description: "description", targetDate: "target_date", followerIds: "follower_ids", color: "color", emoji: "emoji" } as const;
export type PortfolioPatch = { name?: string; projectIds?: string[] } & Partial<Pick<Portfolio, keyof typeof PORTFOLIO_COLUMNS>>;
// author_id arrives with 0051 (null once the author's account is deleted); before
// it, user_id is the poster — until an account deletion hands the row to the owner
interface StatusUpdateRow { id: string; workspace_id: string | null; project_id: string; summary: string; status: string; created_at: string; user_id?: string | null; author_id?: string | null; recovery_plan?: string | null; target_date?: string | null;
  edited_at?: string | null; sections?: unknown; ask_user_ids?: string[] | null; /** 0067: their account is gone, whoever has the row now */ author_gone?: boolean | null }
const rowToStatusUpdate = (r: StatusUpdateRow): StatusUpdate => {
  const sections = parseSections(r.sections);
  return {
    id: r.id, workspaceId: r.workspace_id, projectId: r.project_id, summary: r.summary, status: (r.status as StatusKind) ?? "on_track", createdAt: r.created_at,
    authorId: r.author_gone ? null : "author_id" in r ? r.author_id ?? null : r.user_id ?? undefined,
    // 0053: an At risk / Off track update's plan to recover and new target date
    ...(r.recovery_plan ? { recoveryPlan: r.recovery_plan } : {}), ...(r.target_date ? { targetDate: String(r.target_date).slice(0, 10) } : {}),
    // 0054: edited, its sections and who its Asks name
    ...(r.edited_at ? { editedAt: r.edited_at } : {}), ...(sections ? { sections } : {}),
    ...(r.ask_user_ids?.length ? { askUserIds: r.ask_user_ids } : {}),
  };
};
/** Are 0054's update columns (sections, ask_user_ids) in? The rows say (select * brings every column); with
 *  none to read, one small probe. Anything else (offline, a blip) leaves it unknown. */
async function learnUpdateColumns(client: SupabaseClient, rows: readonly StatusUpdateRow[]): Promise<void> {
  if (rows.length) { noteUpdateColumns("ask_user_ids" in rows[0] ? "full" : "old"); return; }
  try {
    const { error } = await client.from("status_updates").select("id,ask_user_ids").limit(1);
    if (!error) noteUpdateColumns("full");
    else if (missingColumn(error.message)?.col === "ask_user_ids") noteUpdateColumns("old");
  } catch { /* unknown, for now */ }
}
/** A write's answer (or refusal) about 0054's update columns. */
function noteUpdateWrite(row: Record<string, unknown>, stripped?: Record<string, unknown>): void {
  if (!stripped) { if ("sections" in row || "ask_user_ids" in row) noteUpdateColumns("full"); return; }
  if (("sections" in row && !("sections" in stripped)) || ("ask_user_ids" in row && !("ask_user_ids" in stripped))) noteUpdateColumns("old");
}
interface AutomationRuleRow { id: string; workspace_id: string | null; project_id: string; name: string; trigger: string; actions: unknown; enabled: boolean }
const rowToRule = (r: AutomationRuleRow): AutomationRule => ({ id: r.id, workspaceId: r.workspace_id, projectId: r.project_id, name: r.name, trigger: ((r.trigger as AutomationRule["trigger"]) || "task_created"), actions: (Array.isArray(r.actions) ? r.actions : []) as AutomationAction[], enabled: r.enabled });
interface FormRow { id: string; workspace_id: string | null; project_id: string; name: string; description: string | null; fields: unknown; public_token?: string | null; public_enabled?: boolean | null }
// public_token / public_enabled arrive once 0043 is run (absent before: the link stays off)
const rowToForm = (r: FormRow): FormDef => ({ id: r.id, workspaceId: r.workspace_id, projectId: r.project_id, name: r.name, description: r.description ?? undefined, fields: (Array.isArray(r.fields) ? r.fields : []) as FormFieldKey[], publicToken: r.public_token ?? null, publicEnabled: !!r.public_enabled });

export interface TaskEvent { id: string; actorName: string; field: string; oldValue: string | null; newValue: string | null; createdAt: string }
export interface AdminAccount { id: string; name: string; email: string; createdAt: string; updatedAt: string; approved?: boolean; isAdmin?: boolean; suspended?: boolean }
export interface AdminFunnel { signups: number; approved: number; activated: number; active_30d: number }
export interface AdminWorkspace { id: string; name: string; logo_url: string | null; created_at: string; owner_email: string | null; owner_name: string; members: number; tasks: number }
export interface AdminAuditEntry { id: string; actor_email: string | null; action: string; target: string | null; detail: string | null; created_at: string }
export interface AppBanner { id: string; message: string; kind: "info" | "warning" | "success" }
export interface AdminTrial { email: string; name: string; trial_ends_at: string; plan: string | null }
export interface AdminBilling {
  trialing: number; active: number; past_due: number; canceled: number;
  plan_personal: number; plan_team: number; seats_active: number; mrr_cents: number;
  trials_ending: AdminTrial[];
}
export interface AdminAccountDetail {
  id: string; name: string; email: string; createdAt: string; lastSignInAt: string;
  approved: boolean; isAdmin: boolean; suspended: boolean;
  workspacesOwned: number; workspacesMember: number; tasksTotal: number; tasksDone: number;
  plan: string | null; subStatus: string | null;
}
export interface AdminDay { d: string; signups: number; sessions: number; active: number; tasks: number; actions: number }
export interface AdminSeries { days: AdminDay[]; by_status: Record<string, number>; by_priority: Record<string, number> }

/* ============================================================
   Offline read cache — the last successful bootstrap snapshot, so a
   reload while offline restores the workspace instead of an error
   screen. Paired with offlineQueue (the write half).
   ============================================================ */
type RefData = Parameters<typeof setReferenceData>[0];
interface Snapshot { boot: Bootstrap; ref: RefData; uid: string; savedAt: number }
const SNAP_KEY = "kanbo-offline-snapshot";
/** The last copy, as it was written or read: what the screen has added since goes on top of it (store.keepCopy). */
let lastSnap: Snapshot | null = null;
/** Too much for this device's storage: finished and archived tasks stay out, the least missed without a signal. */
const lighter = (snap: Snapshot): Snapshot => ({ ...snap, boot: { ...snap.boot, tasks: snap.boot.tasks.filter((t) => t.status !== "done" && !t.archivedAt) } });
/** In the phone app the copy lies on the phone's own shelf, which has room for it; here is only a note of whose it is (data/taskCopy.ts).
 *  (The app's own build: the website's has none of it.) */
const taskShelf = import.meta.env.VITE_NATIVE === "1" && isNative() ? import("./taskCopy").then((m) => m.taskCopy<Snapshot>(SNAP_KEY)) : null;
taskShelf?.catch(() => { /* (then it lies here, as on the website) */ });
let toShelve: Snapshot | null = null, shelving = false;
function cacheSnapshot(snap: Snapshot) {
  lastSnap = snap;
  if (!taskShelf) { keepInPage(snap); return; }
  toShelve = snap;
  if (!shelving) void shelve(taskShelf);
}
/** One at a time, and only the newest of those that are waiting. */
async function shelve(shelf: NonNullable<typeof taskShelf>): Promise<void> {
  shelving = true;
  while (toShelve) {
    const snap = toShelve, gen = sessionGen, still = () => gen === sessionGen && offlineQueue.currentUser() === snap.uid;
    toShelve = null;
    try { await (await shelf).write(snap, still); } catch { if (still()) keepInPage(snap); }
  }
  shelving = false;
}
function keepInPage(snap: Snapshot) {
  for (const copy of [snap, lighter(snap)]) {
    try { localStorage.setItem(SNAP_KEY, JSON.stringify(copy)); return; } catch { /* quota / private mode: the copy before it stays */ }
  }
}
function readSnapshot(uid: string | undefined): Snapshot | Note | null {
  try {
    const raw = localStorage.getItem(SNAP_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as Snapshot | Note;
    return !uid || snap.uid === uid ? snap : null;
  } catch { return null; }
}
/** This person's copy, wherever it lies. */
async function readCopy(uid: string): Promise<Snapshot | null> {
  const snap = readSnapshot(uid);
  if (!snap || !("shelf" in snap)) return snap;
  try { return (await (await taskShelf)?.read(snap)) ?? null; } catch { return null; }
}
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
/** There's a connection, it says, but nothing comes back: a tunnel, a lift, a hotel's sign-in page. Until something does, a
 *  change is written down here before it's sent, as it is without a signal. */
let outOfReach = false;
/** How many lists of tasks have come: one that came while the copy was being read says Kanbo can be reached. */
let heard = 0;
/** What's on the screen is this device's copy, and no answer has taken its place yet. */
let copyUp = false;
const holdBack = () => isOffline() || outOfReach;
/** How long the first load may take before this device's copy goes up meanwhile. */
const COPY_AFTER_MS = 3000;
/* What landed while a list was being read: something that had waited (coming back online does both at once), or any other
   change that was answered meanwhile. The list may have been read a moment before, and nothing else says so when it
   arrives: a task made without a signal would vanish from the screen until the next reload, and a label come back. So it's
   laid over that list, however long it took, like what's still waiting. */
let clock = 0;
/** when each reading under way began, by that clock */
const readings = new Set<number>();
let landed: { at: number; op: LaidOver }[] = [];
type LaidOver = QueuedMutation extends infer M ? (M extends QueuedMutation ? Omit<M, "id" | "ts" | "userId"> : never) : never;
const noteLanded = (op: LaidOver) => { if (readings.size) landed.push({ at: ++clock, op }); };
const beginReading = (): number => { readings.add(++clock); return clock; };
function endReading(began: number): void {
  readings.delete(began);
  const oldest = Math.min(...readings);
  landed = landed.filter((l) => l.at > oldest);
}
/** Fold pending offline mutations onto a task list so a reload shows the
 *  user's un-synced edits (not a pre-offline snapshot) — which also stops
 *  them re-creating a task they can't see and producing a duplicate on sync. */
function applyQueue(tasks: Task[], ops: LaidOver[] = offlineQueue.all()): Task[] {
  const first: Task[] = [], rows = new Map(tasks.map((t) => [t.id, t]));
  const change = (id: string, next: (t: Task) => Partial<Task>) => { const t = rows.get(id); if (t) rows.set(id, { ...t, ...next(t) }); };
  for (const m of ops) {
    if (m.kind === "create") { if (!rows.has(m.task.id) && !(m.serverId && rows.has(m.serverId))) { first.unshift(m.task); rows.set(m.task.id, m.task); } }
    else if (m.kind === "update") change(m.taskId, (t) => onto(t, m.patch, m.moves));
    else if (m.kind === "delete") rows.delete(m.taskId);
    else if (m.kind === "item") change(m.taskId, (t) => (t.subtasks.some((s) => s.id === m.item.id) ? {} : { subtasks: [...t.subtasks, { id: m.item.id, title: m.item.title, done: m.item.done }] }));
    else if (m.kind === "tick") change(m.taskId, (t) => ({ subtasks: t.subtasks.map((s) => (s.id === m.itemId ? { ...s, done: m.done } : s)) }));
    else if (m.kind === "link") change(m.taskId, (t) => ({ dependencies: [...t.dependencies.filter((d) => d !== m.dependsOn), ...(m.on ? [m.dependsOn] : [])] }));
  }
  return [...first, ...tasks].flatMap((t) => { const now = rows.get(t.id); rows.delete(t.id); return now ?? []; });
}
/** This device's copy, as a first load would have it, with what's still waiting to be sent laid over it. */
function restoreCopy(uid: string, snap: Snapshot): Bootstrap {
  lastSnap = snap;
  copyUp = true;
  setReferenceData(snap.ref);
  // (0058: the last load had project access's table, so its locks and roles still apply offline, and an
  // edit queued now is read back when it's sent)
  if (snap.boot.projectMembers !== undefined) noteAccessSchema(snap.boot.projectMembers !== null);
  noteAccessGate(uid, snap.boot.workspaces ?? [], snap.boot.members ?? [], (snap.boot.tasks ?? []).map((t) => [t.id, t.workspaceId ?? null]));
  // their plans as last loaded on this device, with any unsaved writes
  restorePlanState(uid);
  mirrorLandedBeforePlans(uid);
  return { ...snap.boot, tasks: mergeOwnPlans(applyQueue(snap.boot.tasks), uid, todayISO()), defaultWorkspace: resolveDefaultWorkspace(uid, snap.boot.workspaces), copy: true };
}
/** True for fetch/network failures (offline), so we fall back to cache instead of erroring. */
export const isNetworkError = (e: unknown) =>
  isOffline() || (e instanceof TypeError) || /fetch|network|Failed to fetch|load failed/i.test(String((e as Error)?.message ?? e));

/* ---------- session scoping ---------- */
// claim_invites runs once per signed-in user per page session — not on every
// realtime reload (which fans out to every connected teammate).
let claimedFor: string | null = null;
// bumped on every sign-out: a load that started before it must not write the
// previous user's workspace back into storage when it finishes
let sessionGen = 0;
// changes parked for a passing server problem get one more try per session
let deadRetriedFor: string | null = null;

/** Hand a pre-namespacing shared queue to its owner — the user the offline
 *  snapshot belongs to, i.e. whoever was last signed in on this device. */
function migrateLegacyQueue() {
  try { if (localStorage.getItem(LEGACY_QUEUE_KEY) === null) return; } catch { return; }
  offlineQueue.migrateLegacy(readSnapshot(undefined)?.uid ?? null);
}
/** Scope the offline queue to this user. */
function scopeQueueTo(uid: string) {
  if (offlineQueue.currentUser() === uid) return;
  migrateLegacyQueue();
  offlineQueue.setUser(uid);
}

/** Signed out (here or in another tab): nothing of theirs may outlive the
 *  session on a shared machine except their own namespaced queue, which only
 *  ever replays for them. */
function clearLocalOnSignOut() {
  migrateLegacyQueue(); // park an old shared queue with its owner first
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      // snapshot + legacy shared queue (what's parked under somebody's id is theirs when they're back: auth/localData)
      if (k && k.startsWith("kanbo-offline-") && !k.startsWith("kanbo-offline-stash-") && !k.includes(":")) stale.push(k);
    }
    stale.forEach((k) => localStorage.removeItem(k));
  } catch { /* storage unavailable */ }
  offlineQueue.setUser(null);
  resetPlanState(); // their plans leave memory and this device's cache (unsaved writes stay theirs)
  planRefusals.clear();
  landedBeforePlans = [];
  claimedFor = null;
  deadRetriedFor = null;
  lastSnap = null;
  toShelve = null;
  void taskShelf?.then((t) => t.forget(), () => undefined);
  landed = [];
  outOfReach = copyUp = false;
  sessionGen++;
}

if (supabase) {
  // registered once, at module load. Only synchronous work in here — awaiting
  // supabase calls inside this callback can deadlock the auth client.
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") { clearLocalOnSignOut(); return; }
    const uid = session?.user?.id;
    if (uid && uid !== offlineQueue.currentUser()) {
      if (offlineQueue.currentUser()) claimedFor = null; // a different person is now signed in
      scopeQueueTo(uid);
    }
  });
}

/* ---------- default workspace ---------- */
const LAST_WS_KEY = "kanbo-last-ws:";
/** Where a session opens: the workspace the user was last in (if they still
 *  belong to it), else their first team workspace, else Personal (null). */
function resolveDefaultWorkspace(uid: string, workspaces: Workspace[]): string | null {
  const teams = workspaces.filter((w) => w.kind === "team" && !!w.id);
  let saved: string | null = null;
  try { saved = localStorage.getItem(LAST_WS_KEY + uid); } catch { /* private mode */ }
  if (saved !== null) {
    const s = saved.trim();
    if (s === "" || s === "null" || s === "personal") return null; // they were last in Personal
    if (teams.some((w) => w.id === s)) return s;
  }
  return teams[0]?.id ?? null;
}

/* ---------- task reads ---------- */
const TASK_PAGE = 1000; // PostgREST's default max-rows
/** Every task visible under RLS, a page at a time. One unpaged select is
 *  silently truncated at max-rows (1,000) in no particular order, so tasks
 *  would vanish and flicker between reloads. Keyset paging on id is stable
 *  even if rows are added or deleted between pages. */
async function loadAllTasks(client: SupabaseClient): Promise<TaskRow[]> {
  const rows: TaskRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < 500; page++) {
    let q = client.from("tasks").select(TASK_SELECT).order("id", { ascending: true }).limit(TASK_PAGE);
    if (after) q = q.gt("id", after);
    const res = await q;
    if (res.error) throw res.error;
    const got = (res.data as TaskRow[] | null) ?? [];
    rows.push(...got);
    if (got.length < TASK_PAGE) break;
    after = got[got.length - 1].id;
  }
  return rows;
}

/** Every row of a smaller table (goals, portfolios, status updates) visible
 *  under RLS, a page at a time, the way loadAllTasks reads tasks: an unpaged
 *  select stops at 1,000 rows without a word. Keyset paging on id; the caller
 *  sorts. Throws when the table can't be read (not there yet). */
async function loadAllRows<T extends { id: string }>(client: SupabaseClient, table: string): Promise<T[]> {
  const rows: T[] = [];
  let after: string | null = null;
  for (let page = 0; page < 500; page++) {
    let q = client.from(table).select("*").order("id", { ascending: true }).limit(TASK_PAGE);
    if (after) q = q.gt("id", after);
    const res = await q;
    if (res.error) throw res.error;
    const got = (res.data as T[] | null) ?? [];
    rows.push(...got);
    if (got.length < TASK_PAGE) break;
    after = got[got.length - 1].id;
  }
  return rows;
}
/* 0058: who's on which project. Until 0058 is run the table is missing: that's remembered for ten
   minutes (as task_user_state is), so a reload doesn't ask again and log a 404 each time. */
let accessTableMissingAt = 0;
const ACCESS_RECHECK_MS = 10 * 60_000;
/* After 0058's undo file its tables and columns stay but its functions go: the first member call that
   finds them missing says so, and for ten minutes the app works as before 0058 (a project's people are
   contributor_ids again, which 0058 brings project_members back to when it's run again). */
let accessFnsGoneAt = 0;
const accessFnsGone = () => accessFnsGoneAt > 0 && Date.now() - accessFnsGoneAt < ACCESS_RECHECK_MS;
async function loadProjectMembers(client: SupabaseClient): Promise<ProjectMember[] | null | undefined> {
  if (accessFnsGone()) return null;
  if (accessTableMissingAt && Date.now() - accessTableMissingAt < ACCESS_RECHECK_MS) return null;
  try {
    const rows = await loadAllRows<ProjectMemberRow>(client, "project_members");
    accessTableMissingAt = 0;
    return rows.sort((a, b) => byText(a.created_at ?? undefined, b.created_at ?? undefined) || byText(a.id, b.id)).map(rowToProjectMember);
  } catch (e) {
    if (isMissingTable(e, "project_members")) { accessTableMissingAt = Date.now(); return null; }
    if (!isNetworkError(e)) reportOnce("boot-project-members", e, { op: "bootstrap", part: "project_members" });
    return undefined;
  }
}
const byText = (a: string | undefined, b: string | undefined) => (a ?? "").localeCompare(b ?? "");
/** goals: by position (unset last), then oldest first, then id — a stable order, so lists don't reshuffle */
const goalOrder = (a: GoalRow, b: GoalRow) =>
  (a.position ?? Infinity) - (b.position ?? Infinity) || byText(a.created_at, b.created_at) || byText(a.id, b.id);
/** portfolios: oldest first */
const createdOrder = (a: { id: string; created_at?: string }, b: { id: string; created_at?: string }) => byText(a.created_at, b.created_at) || byText(a.id, b.id);

/* ---------- task writes (raw: throw on failure, never queue) ---------- */
/** Idempotent create: the row is written under an explicit id with
 *  ON CONFLICT DO NOTHING, so a retry after a lost response, or an offline
 *  replay in a second tab, can never produce a duplicate task. */
async function insertTaskRow(client: SupabaseClient, t: Task, id: string, uid: string): Promise<Task> {
  // Resilient insert: if the DB is missing a newer column (a migration not
  // applied yet), strip that column and retry so the task ALWAYS saves —
  // losing a field is acceptable, losing the whole task is not.
  let row: Record<string, unknown> = { ...taskToInsertRow(t, uid), id };
  for (let i = 0; i < 8; i++) {
    const { data, error } = await client.from("tasks").upsert(row, { onConflict: "id", ignoreDuplicates: true }).select("id");
    // no row back = it already exists (an earlier attempt landed) — keep the local copy
    if (!error) {
      const saved = (data as { id: string }[] | null)?.[0]?.id ?? id;
      taskWsById.set(saved, t.workspaceId ?? null);
      return { ...t, id: saved };
    }
    const stripped = withoutMissingColumn(row, error.message);
    if (!stripped) throw error;
    row = stripped;
  }
  throw new Error("createTask: could not persist after stripping unknown columns");
}
/** Bulk variant of insertTaskRow (one statement). Rows that omit a column get
 *  its database default, not NULL. */
async function upsertTaskRows(client: SupabaseClient, rows: Record<string, unknown>[]): Promise<void> {
  let batch = rows;
  for (let i = 0; i < 8; i++) {
    const { error } = await client.from("tasks").upsert(batch, { onConflict: "id", ignoreDuplicates: true, defaultToNull: false });
    if (!error) return;
    const miss = missingColumn(error.message);
    if (!miss || !batch.some((r) => miss.col in r)) throw error;
    noteStripped(miss.col, miss.table);
    batch = batch.map((r) => { const c = { ...r }; delete c[miss.col]; return c; });
  }
  throw new Error("createTasksBatch: could not persist after stripping unknown columns");
}
/* 0058: where a task UPDATE or DELETE that matches no row may be the server refusing it (you can view the
   project, but not change it): every team workspace you don't own, once 0058 is in. Not only where this tab
   last saw the switch on: it may have gone on, or your rights narrowed, since (an edit queued offline is
   replayed on reconnect before the new load says so, and a reopen offline restores a snapshot). Such a
   write reads its row back, and one that changed nothing while the row is still there to read is refused
   (42501): said and undone, or parked from the queue, never acked as saved. A task whose workspace isn't
   known here is read back too. Personal tasks, your own workspaces' and everything before 0058 are sent
   exactly as before. */
let accessOwnedWs = new Set<string>();
/** each loaded (or created) task's workspace, for that test */
const taskWsById = new Map<string, string | null>();
function noteAccessGate(uid: string, workspaces: Workspace[], members: WorkspaceMember[], tasks: [string, string | null][]): void {
  accessOwnedWs = new Set(workspaces.filter((w) => !!w.id && (w.ownerId === uid
    || members.find((m) => m.workspaceId === w.id && m.userId === uid && m.status === "active")?.role === "owner")).map((w) => w.id!));
  taskWsById.clear();
  tasks.forEach(([id, ws]) => taskWsById.set(id, ws));
}
function writeGated(id: string): boolean {
  if (!accessSchema()) return false;
  if (!taskWsById.has(id)) return true;
  const ws = taskWsById.get(id);
  return !!ws && !accessOwnedWs.has(ws);
}
/** (a gated write that matched nothing) still there for you to read: refused. One that's gone, or out of sight, is as before. */
async function refusedIfReadable(client: SupabaseClient, id: string): Promise<void> {
  const { data: seen } = await client.from("tasks").select("id").eq("id", id).maybeSingle();
  if (seen) throw Object.assign(new Error("You can view this project, but not change it."), { code: "42501" });
}
async function updateTaskRow(client: SupabaseClient, id: string, patch: Partial<Task>): Promise<void> {
  let row = patchToRow(patch);
  const gated = writeGated(id);
  for (let i = 0; i < 8 && Object.keys(row).length; i++) {
    const { data, error } = gated
      ? await client.from("tasks").update(row).eq("id", id).select("id")
      : await client.from("tasks").update(row).eq("id", id);
    if (!error) {
      if (gated && !((data as { id: string }[] | null) ?? []).length) await refusedIfReadable(client, id);
      if ("workspaceId" in patch) taskWsById.set(id, patch.workspaceId ?? null);
      return;
    }
    const stripped = withoutMissingColumn(row, error.message);
    if (!stripped) throw error;
    row = stripped; // nothing left to write once every column is stripped
  }
}
async function deleteTaskRow(client: SupabaseClient, id: string): Promise<void> {
  if (writeGated(id)) {
    const { data, error } = await client.from("tasks").delete().eq("id", id).select("id");
    if (error) throw error;
    if (!((data as { id: string }[] | null) ?? []).length) await refusedIfReadable(client, id);
    return;
  }
  const { error } = await client.from("tasks").delete().eq("id", id);
  if (error) throw error;
}

/* ============================================================
   Plans that follow you (public.task_user_state, migration 0043).
   Each person's own plan on a task — its slot, "on today" (with the
   day it's for), their My-tasks section, Kanbo's ranking for them —
   saved per person so it follows them to every device. The state
   itself is in ./planState (lib/planOverlay reads and writes it):
   - bootstrap loads the caller's rows (paged) and fills their plan
     into their own tasks where the row has none;
   - plans on teammates' tasks are written there by lib/planOverlay,
     and the caller's own plan writes on their tasks are mirrored
     there too once the row has them (updateTask, or the queue's
     replay), so a task handed to them keeps its plan;
   - every write is shown at once, kept on the device until it lands
     (offline, or behind a queued create of its task), and upserted
     in batches of one shape (an upsert only touches the columns it
     names);
   - realtime streams the caller's rows from their other devices.
   Until 0043 is run the table is missing: everything stays as it was
   (plans on the device), nothing is reported as an error.
   ============================================================ */
const PLAN_TABLE = "task_user_state";
const PLAN_DEBOUNCE_MS = 400;
const PLAN_BATCH = 200;
/** a write the server keeps refusing (not a passing problem) is dropped after this many tries */
const PLAN_MAX_REFUSALS = 3;
let planFlushTimer: ReturnType<typeof setTimeout> | undefined;
let planBackoff = 2000;
let planFlushing: Promise<void> | null = null;
const planRefusals = new Map<string, number>();
/** realtime subscriptions waiting for the caller's plans to load before they listen to them */
const planChannelOpeners = new Set<() => void>();
/** When the table was last found missing: every reload doesn't ask again (and
 *  log a 404) before 0043 is run, but a session picks it up within minutes after. */
let planTableMissingAt = 0;
const PLAN_RECHECK_MS = 10 * 60_000;

/** The table isn't there yet (0043 not run): Postgres or PostgREST's schema cache says so. */
function isMissingTable(e: unknown, table = PLAN_TABLE): boolean {
  const code = String((e as { code?: unknown })?.code ?? "");
  if (code === "42P01" || code === "PGRST205") return true;
  const msg = String((e as { message?: unknown })?.message ?? "");
  return msg.includes(table) && !/column/i.test(msg) && /does not exist|could not find the table|schema cache/i.test(msg);
}

/** The caller's plan rows, a page at a time; "missing" before 0043; null if
 *  they couldn't be read this time (the device's last copy is used instead). */
async function loadPlanRows(client: SupabaseClient, uid: string): Promise<TaskUserState[] | "missing" | null> {
  if (planTableMissingAt && Date.now() - planTableMissingAt < PLAN_RECHECK_MS) return "missing";
  const out: TaskUserState[] = [];
  let after: string | null = null;
  try {
    for (let page = 0; page < 200; page++) {
      let q = client.from(PLAN_TABLE).select("*").eq("user_id", uid).order("task_id", { ascending: true }).limit(TASK_PAGE);
      if (after) q = q.gt("task_id", after);
      const res = await q;
      if (res.error) {
        if (isMissingTable(res.error)) { planTableMissingAt = Date.now(); return "missing"; }
        reportOnce("plan-state-load", res.error, { op: "bootstrap", part: "task_user_state" });
        return null;
      }
      const got = (res.data as Record<string, unknown>[] | null) ?? [];
      for (const r of got) { const s = planRowToState(r, uid); if (s) out.push(s); }
      if (got.length < TASK_PAGE) break;
      after = String(got[got.length - 1].task_id);
    }
  } catch (e) {
    if (!isNetworkError(e)) reportOnce("plan-state-load", e, { op: "bootstrap", part: "task_user_state" });
    return null;
  }
  planTableMissingAt = 0;
  return out;
}

/** The caller's own plan, mirrored from a write to a task row once that write
 *  has landed (updateTask, or replayQueue for a queued one) — never from one
 *  the server refused, so a change shown as not saved can't come back from
 *  their plan on the next load. `uid` is who made the write: nothing is
 *  mirrored into anyone else's plans. A change that hands the task to someone
 *  else leaves their plan alone (it's theirs, and stays theirs if they keep
 *  helping on it); one that hands it to them keeps only what it sets — the
 *  fields it clears were the last assignee's plan, not theirs. */
function mirrorOwnPlan(id: string, patch: Partial<Task>, uid: string | null): void {
  if (!uid || planUser() !== uid || planMode(uid) !== "server") return;
  if ("assigneeId" in patch && patch.assigneeId !== uid) return;
  const taking = "assigneeId" in patch;
  const p: TaskUserStatePatch = {};
  if ("planToday" in patch && (!taking || patch.planToday)) p.planToday = !!patch.planToday;
  if ("scheduled" in patch && (!taking || patch.scheduled != null)) p.scheduled = patch.scheduled ?? null;
  if ("mySectionId" in patch && (!taking || patch.mySectionId)) p.mySectionId = patch.mySectionId || null;
  if (typeof patch.aiScore === "number") p.aiScore = patch.aiScore;
  if (typeof patch.aiReason === "string") p.aiReason = patch.aiReason;
  if (Object.keys(p).length) writePlan(id, withPlanDay(planEntry(id), todayISO(), p));
}
/** Queued writes that landed before their author's plans were loaded (a
 *  replay at start-up): mirrored as soon as the plans are (see bootstrap). */
let landedBeforePlans: { uid: string; id: string; patch: Partial<Task> }[] = [];
function mirrorLanded(id: string, patch: Partial<Task>, uid: string): void {
  if (planUser() === null) { if (landedBeforePlans.length < 500) landedBeforePlans.push({ uid, id, patch }); return; }
  mirrorOwnPlan(id, patch, uid);
}
function mirrorLandedBeforePlans(uid: string): void {
  const early = landedBeforePlans;
  landedBeforePlans = [];
  for (const e of early) if (e.uid === uid) mirrorOwnPlan(e.id, e.patch, uid);
}

function schedulePlanFlush(delay = PLAN_DEBOUNCE_MS) {
  if (!supabase || planFlushTimer !== undefined || typeof window === "undefined") return;
  planFlushTimer = setTimeout(() => { planFlushTimer = undefined; void flushPlans(); }, delay);
}
function retryPlansLater() {
  schedulePlanFlush(planBackoff);
  planBackoff = Math.min(planBackoff * 2, 60_000);
}
onPlanWrite(() => schedulePlanFlush());
// back online: plans written meanwhile go up (the task queue has its own trigger)
if (supabase && typeof window !== "undefined") {
  window.addEventListener("online", () => { if (planMode() === "server" && pendingPlans().length) schedulePlanFlush(0); });
}

type PlanSend = { taskId: string; patch: TaskUserStatePatch };
type PlanSendResult = "ok" | "offline" | "missing" | { error: unknown };
/** One upsert of rows that all name the same columns. A column the database
 *  doesn't have yet is stripped and the rest still saved. */
async function upsertPlanRows(client: SupabaseClient, uid: string, part: PlanSend[]): Promise<PlanSendResult> {
  let rows = part.map((p) => ({ task_id: p.taskId, user_id: uid, ...toPlanRow(p.patch) }));
  for (let i = 0; i < PLAN_FIELDS.length + 1; i++) {
    let error: unknown;
    try { ({ error } = await client.from(PLAN_TABLE).upsert(rows, { onConflict: "task_id,user_id" })); }
    catch (e) { error = e; }
    if (!error) return "ok";
    if (isNetworkError(error)) return "offline";
    if (isMissingTable(error)) return "missing";
    const miss = missingColumn((error as { message?: string }).message);
    if (!miss || !Object.values(PLAN_COLUMN).includes(miss.col) || !rows.some((r) => miss.col in r)) return { error };
    noteStripped(miss.col, PLAN_TABLE);
    rows = rows.map((r) => { const c: Record<string, unknown> = { ...r }; delete c[miss.col]; return c as typeof r; });
    if (rows.every((r) => Object.keys(r).length <= 2)) return "ok"; // nothing left to save but the key
  }
  return { error: new Error("task_user_state: could not save after stripping unknown columns") };
}

/** Save the caller's pending plan writes. One flush at a time; writes made
 *  meanwhile are picked up by the next. Writes for tasks that are still being
 *  created (a client id, or a queued create) wait for them. */
async function flushPlans(): Promise<void> {
  if (planFlushing) return planFlushing;
  const client = supabase;
  const uid = planUser();
  if (!client || !uid || planMode(uid) !== "server" || isOffline()) return;
  planFlushing = (async () => {
    let sid: string | undefined;
    try { sid = (await client.auth.getSession()).data.session?.user?.id; } catch { /* token refresh failing */ }
    if (!sid) { if (!isOffline()) retryPlansLater(); return; }
    if (sid !== uid || planUser() !== uid) return; // someone else is signed in: theirs only replay for them
    const canSend = (id: string) => isUuid(id) && !offlineQueue.hasPending(id);
    prunePendingPlans(isUuid);
    const ready = pendingPlans().filter((p) => canSend(p.taskId));
    if (!ready.length) return;
    const groups = new Map<string, PlanSend[]>();
    for (const p of ready) {
      const key = Object.keys(toPlanRow(p.patch)).sort().join(",");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({ taskId: p.taskId, patch: p.patch });
    }
    let again = false;
    const refused = (p: PlanSend, error: unknown) => {
      if (!isPermanentError(error)) { again = true; reportOnce("plan-state-retry", error, { op: "flushPlans" }); return; }
      const n = (planRefusals.get(p.taskId) ?? 0) + 1;
      if (n >= PLAN_MAX_REFUSALS) { planRefusals.delete(p.taskId); discardPlan(p.taskId); reportOnce("plan-state-refused", error, { op: "flushPlans" }); }
      else { planRefusals.set(p.taskId, n); again = true; }
    };
    outer: for (const list of groups.values()) {
      for (const part of chunk(list, PLAN_BATCH)) {
        const res = await upsertPlanRows(client, uid, part);
        if (res === "offline") { again = true; break outer; }
        if (res === "missing") { planTableMissingAt = Date.now(); planTableMissing(); return; }
        if (res === "ok") { part.forEach((p) => { planRefusals.delete(p.taskId); settlePlan(p.taskId, p.patch); }); continue; }
        if (part.length === 1) { refused(part[0], res.error); continue; }
        // one bad row fails the statement: go row by row to save the rest
        for (const p of part) {
          const one = await upsertPlanRows(client, uid, [p]);
          if (one === "offline") { again = true; break outer; }
          if (one === "missing") { planTableMissingAt = Date.now(); planTableMissing(); return; }
          if (one === "ok") { planRefusals.delete(p.taskId); settlePlan(p.taskId, p.patch); }
          else refused(p, one.error);
        }
      }
    }
    if (again) { if (!isOffline()) retryPlansLater(); return; }
    planBackoff = 2000;
    // written while this flush was sending: send those too
    if (pendingPlans().some((p) => canSend(p.taskId))) schedulePlanFlush();
  })().finally(() => { planFlushing = null; });
  return planFlushing;
}

/** How the invitation email went. The invite itself is saved either way (it's
 *  claimed on the invitee's next sign-in), so a failed email only means the
 *  person needs the sign-up link some other way, or a resend later.
 *  - throttled: this invite was emailed under a minute ago (resend later)
 *  - email_not_configured: the server has no email provider set up
 *  - inviter_limit: over 500 invite emails this hour (retryAfter seconds)
 *  - already_active: they've already joined, so there's nothing to send
 *  - not_sent: anything else (the provider refused it, the request failed) */
export type InviteEmailReason = "throttled" | "email_not_configured" | "inviter_limit" | "already_active" | "not_sent";
export interface InviteEmailResult { sent: boolean; reason?: InviteEmailReason; retryAfter?: number; message?: string }
/** A new invite, plus how its email went (absent in demo mode, which sends none). */
export type InvitedMember = WorkspaceMember & { inviteEmail?: InviteEmailResult };
const INVITE_EMAIL_TIMEOUT_MS = 15_000;

/** What to tell the inviter about the invitation email: null when it went (or
 *  there's no result, as in demo mode). "error" means they need to act — share
 *  the sign-up link or resend later; "info" is worth knowing but needs nothing. */
export function inviteEmailNotice(r: InviteEmailResult | undefined): { tone: "info" | "error"; text: string } | null {
  if (!r || r.sent) return null;
  switch (r.reason) {
    case "throttled":
      return { tone: "info", text: "An invite email went to them less than a minute ago. You can resend it in a minute." };
    case "already_active":
      return { tone: "info", text: "They've already joined this workspace, so there's no invite to email." };
    case "email_not_configured":
      return { tone: "error", text: "Invite saved, but invite emails aren't set up yet. Copy the sign-up link and send it to them yourself." };
    case "inviter_limit": {
      if (r.message) return { tone: "error", text: r.message };
      const mins = r.retryAfter && r.retryAfter > 0 ? Math.ceil(r.retryAfter / 60) : 0;
      const when = mins ? `in about ${mins} minute${mins === 1 ? "" : "s"}` : "later";
      return { tone: "error", text: `Invite saved, but you've sent a lot of invites this hour, so the email is on hold. Resend it ${when} or share the sign-up link.` };
    }
    default:
      return { tone: "error", text: "Invite saved, but the email couldn't be sent. Share the sign-up link or resend it later." };
  }
}

/** The JSON body of a failed Edge Function call, if it has one. */
async function fnErrorBody(error: unknown): Promise<{ status?: number; body: Record<string, unknown> }> {
  const ctx = (error as { context?: { status?: number; json?: () => Promise<unknown>; clone?: () => { json: () => Promise<unknown> } } })?.context;
  let body: Record<string, unknown> = {};
  try {
    const raw = await (ctx?.clone ? ctx.clone().json() : ctx?.json?.());
    if (raw && typeof raw === "object") body = raw as Record<string, unknown>;
  } catch { /* not JSON, or already read */ }
  return { status: typeof ctx?.status === "number" ? ctx.status : undefined, body };
}

/* Why the last AI request didn't produce an answer, when the server said so
   in words worth showing (the daily limit, an account awaiting approval). */
let aiNoticeText: string | null = null;
/** Records why the server refused (see aiNotice) and says which refusal it was. */
async function noteAiRefusal(error: unknown): Promise<"limit" | "not_allowed" | null> {
  const { status, body } = await fnErrorBody(error);
  if (body.error === "daily_limit" || status === 429) {
    aiNoticeText = typeof body.detail === "string" && body.detail ? body.detail : "You've used today's AI requests. They reset at midnight (UK time).";
    return "limit";
  }
  if (body.error === "ai_consent" && typeof body.detail === "string") { aiNoticeText = body.detail; aiRefused(); return "not_allowed"; }
  if (body.error === "not_allowed") {
    aiNoticeText = typeof body.detail === "string" && body.detail ? body.detail : "Your account is still awaiting approval, so AI isn't available yet.";
    return "not_allowed";
  }
  return null;
}

/** invite_member's guard messages, in the app's voice. Anything unrecognised
 *  passes through unchanged. */
function inviteErrorMessage(message: string): string {
  const m = message || "";
  if (/already a member/i.test(m)) return "They're already a member of this workspace. Change their role from the team list.";
  if (/only the owner can add admins/i.test(m)) return "Only the workspace owner can add admins.";
  if (/not authori[sz]ed/i.test(m)) return "Only workspace owners and admins can invite people.";
  if (/invalid email/i.test(m)) return "That doesn't look like a valid email address.";
  if (/invalid role/i.test(m)) return "Choose a role for this person: admin, member or guest.";
  return m || "Couldn't send the invite.";
}

/* ---------- AI context ---------- */
const AI_TASK_CAP = 120;     // ai-assist reads at most this many tasks
const AI_DONE_SLOTS = 40;    // room kept for recent completions when there's lots of open work
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
/** The tasks worth sending to the AI for a summary or a question: open work
 *  that most needs attention first (overdue, blocked, due today, in flight,
 *  due this week), then what was finished in the last 14 days — with people's
 *  and projects' names rather than ids, so "what's overdue and who owns it?"
 *  can actually be answered. */
function aiTaskContext(tasks: Task[], today: string) {
  const base = new Date(`${(today || "").slice(0, 10)}T00:00:00`);
  const day0 = Number.isNaN(base.getTime()) ? new Date() : base;
  const shift = (n: number) => { const d = new Date(day0); d.setDate(d.getDate() + n); return toLocalISO(d); };
  const todayIso = shift(0), weekAhead = shift(7), since = shift(-14);
  const live = tasks.filter((t) => !t.archivedAt);
  const rank = (t: Task) => {
    const due = t.dueDate?.slice(0, 10);
    if (due && due < todayIso) return 0;
    if (t.status === "blocked") return 1;
    if (due === todayIso) return 2;
    if (t.status === "progress" || t.status === "review") return 3;
    if (due && due <= weekAhead) return 4;
    return 5;
  };
  const open = live.filter((t) => t.status !== "done").sort((a, b) =>
    rank(a) - rank(b) || (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  const done = live.filter((t) => t.status === "done" && (t.completedAt ?? "").slice(0, 10) >= since)
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  const openTake = Math.min(open.length, AI_TASK_CAP - Math.min(done.length, AI_DONE_SLOTS));
  const doneTake = Math.min(done.length, AI_TASK_CAP - openTake);
  return [...open.slice(0, openTake), ...done.slice(0, doneTake)].map((t) => ({
    id: t.id, title: t.title, status: t.status, priority: t.priority,
    dueDate: t.dueDate ?? null, completedAt: t.completedAt ?? null,
    assignee: getMember(t.assigneeId)?.name ?? null,
    project: getProject(t.projectId)?.name ?? null,
  }));
}

/* ---------- the redesign's AI modes (Ask Kanbo, notes → tasks, standup, status) ----------
   Every call answers with an AiOutcome: the model's checked answer, or
   "unavailable" / "limit" so the caller falls back to its on-device rules.
   The server checks each reply (supabase/functions/ai-assist/prompts.ts);
   the checks here repeat the parts only this app can know — which tasks it
   actually sent, which people it matched — so a stale or misbehaving
   function can never reach a task the model wasn't shown. Ask's proposed
   changes are then checked whole, with reasons, by validateActions
   (lib/askActions.ts) before anything is shown or applied. */
const AI_COMMAND_CAP = 300;   // tasks Ask sends at most
const AI_TIMEOUT_MS = 45_000; // past this, the on-device answer is the better one
// Longer waits where the biggest legitimate reply takes longer to write. Cut
// off early, the person gets the on-device answer having already spent the
// request; both surfaces show that Kanbo is reading (and Ask can be cancelled).
// Ask: 300 tasks in, up to 25 changes out (~1,300–2,300 tokens), ~30s.
// Notes → tasks: a transcript with 50 action items (~5,000 tokens), over a minute.
const AI_ASK_TIMEOUT_MS = 60_000;
const AI_EXTRACT_TIMEOUT_MS = 120_000;
const ASK_CITES = 12;          // Ask's "How I got here" lists up to 12 tasks
const ASK_HANDED_ON = 60;      // the server keeps ≤25 changes and reports ≤25 left out
const ASK_PRIORITIES: ReadonlySet<string> = new Set<Priority>(["low", "medium", "high", "urgent"]);
const STATUS_KINDS: ReadonlySet<string> = new Set<StatusKind>(["on_track", "at_risk", "off_track"]);
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** YYYY-MM-DD for a real calendar day (not 2026-02-30, not 2026-13-01). */
const isoDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(v + "T12:00:00Z");
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};
const oneLine = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The tasks Ask sends with a question: at most AI_COMMAND_CAP, most relevant
 *  first — open work due within the week (or in flight, or blocked), mine
 *  before others', then the rest of what's open, then what was finished in
 *  the last 14 days, newest first. Up to AI_DONE_SLOTS places are kept for
 *  that finished work however much is open, or "what did Maya finish this
 *  week?" would be answered from nothing in a big team. People and projects
 *  by name, so the model can answer "who's on the launch deck?"; ids stay so
 *  it can propose changes. */
function aiCommandContext(tasks: Task[], ctx: AskContext) {
  const base = new Date(`${(ctx.today || "").slice(0, 10)}T00:00:00`);
  const day0 = Number.isNaN(base.getTime()) ? new Date() : base;
  const shift = (n: number) => { const d = new Date(day0); d.setDate(d.getDate() + n); return toLocalISO(d); };
  const weekAhead = shift(7), since = shift(-14);
  const people = new Map(ctx.members.map((m) => [m.id, m.name]));
  const projectNames = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const nameOf = (id?: string | null) => (id ? people.get(id) ?? getMember(id)?.name ?? null : null);
  const mine = (t: Task) => t.assigneeId === ctx.me || (t.collaborators ?? []).includes(ctx.me);
  const pressing = (t: Task) => {
    const due = t.dueDate?.slice(0, 10);
    return (!!due && due <= weekAhead) || t.status === "blocked" || t.status === "progress" || t.status === "review";
  };
  const rank = (t: Task) => (pressing(t) ? 0 : 2) + (mine(t) ? 0 : 1);
  const live = tasks.filter((t) => !t.archivedAt);
  const open = live.filter((t) => t.status !== "done").sort((a, b) => rank(a) - rank(b)
    || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999")
    || (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9));
  const done = live.filter((t) => t.status === "done" && (t.completedAt ?? "").slice(0, 10) >= since)
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  const openTake = Math.min(open.length, AI_COMMAND_CAP - Math.min(done.length, AI_DONE_SLOTS));
  const picked = [...open.slice(0, openTake), ...done.slice(0, AI_COMMAND_CAP - openTake)];
  return picked.map((t) => {
    const collaborators = (t.collaborators ?? []).map(nameOf).filter((n): n is string => !!n);
    const creator = nameOf(t.createdBy);
    const description = oneLine(t.description, 200);
    return {
      id: t.id, title: t.title, status: t.status, priority: t.priority,
      dueDate: t.dueDate ?? null,
      ...(t.dueTime ? { dueTime: t.dueTime } : {}),
      ...(t.startDate ? { startDate: t.startDate } : {}),
      ...(t.status === "done" && t.completedAt ? { completedAt: t.completedAt } : {}),
      assignee: nameOf(t.assigneeId),
      projectName: projectNames.get(t.projectId) ?? getProject(t.projectId)?.name ?? null,
      ...(collaborators.length ? { collaborators } : {}),
      ...(creator ? { createdBy: creator } : {}),
      ...(description ? { description } : {}),
      ...(t.dependencies?.length ? { blockedBy: t.dependencies.slice(0, 20) } : {}),
    };
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Ask's proposed changes as the server sent them: the ones it kept, then the
 *  ones it left out (each with the model's action as written), so that
 *  validateActions checks every one again and says why any is turned away
 *  ("Kanbo left out 2 changes: …") — nothing is trimmed or dropped here
 *  unannounced. Not safe to apply without validateActions.
 *  What only the store knows is which tasks the model was shown: Ask may hand
 *  it more than the 300 it sends, so an update naming any other task has its
 *  id blanked, and is turned away as a task Kanbo wasn't asked about. An
 *  `open` isn't a change and isn't in the server's contract, so it's ignored. */
function askActionsFrom(kept: unknown, leftOut: unknown, sent: ReadonlySet<string>): AskAction[] {
  const proposed = [
    ...(Array.isArray(kept) ? kept : []),
    ...(Array.isArray(leftOut) ? leftOut : []).map((l) => (isRecord(l) ? l.action : l)),
  ].slice(0, ASK_HANDED_ON);
  const out: unknown[] = [];
  for (const a of proposed) {
    if (!isRecord(a)) out.push({});                                   // "didn't understand that change"
    else if (a.op === "open") continue;
    else if (a.op === "update" && !(typeof a.id === "string" && sent.has(a.id))) out.push({ ...a, id: "" });
    else out.push(a);
  }
  return out as AskAction[];
}

/** The member a written name refers to: the full name, or a first name only
 *  one member has. */
function memberNamed(name: string, members: { id: string; name: string }[]) {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  const exact = members.find((m) => m.name.toLowerCase() === n);
  if (exact || n.includes(" ")) return exact;
  const first = members.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === n);
  return first.length === 1 ? first[0] : undefined;
}

function extractedFrom(raw: unknown, ctx: AskContext): ExtractedTask[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ExtractedTask[] = [];
  for (const item of raw.slice(0, 50)) {
    const r = (item ?? {}) as Record<string, unknown>;
    const title = oneLine(r.title, 200);
    if (!title) continue;
    const t: ExtractedTask = { title };
    const who = oneLine(r.assigneeName, 80);
    if (who) {
      const m = memberNamed(who, ctx.members);
      // someone this workspace doesn't have stays a name, for the sheet to flag
      if (m) { t.assigneeId = m.id; t.assigneeName = m.name; } else t.assigneeName = who;
    }
    if (isoDay(r.dueDate)) t.dueDate = r.dueDate;
    if (typeof r.dueTime === "string" && HHMM_RE.test(r.dueTime)) t.dueTime = r.dueTime;
    if (typeof r.priority === "string" && ASK_PRIORITIES.has(r.priority)) t.priority = r.priority as Priority;
    const note = oneLine(r.note, 240);
    if (note) t.note = note;
    out.push(t);
  }
  return out;
}

const usageOf = (v: unknown): { used: number; limit: number } | undefined => {
  const u = (v ?? {}) as { used?: unknown; limit?: unknown };
  return typeof u.used === "number" && typeof u.limit === "number" && Number.isFinite(u.used) && Number.isFinite(u.limit) ? { used: u.used, limit: u.limit } : undefined;
};

// The deployed ai-assist answers any mode it doesn't know as "prioritise"
// ({ items, summary }). The modes came in waves: a function that doesn't know
// one doesn't know any later one either, but still knows the earlier ones —
// so "portfolio" missing (ai-assist not redeployed since 0054's front end)
// never switches off Ask, notes → tasks, standups or status drafts. Until the
// function is redeployed, a missing mode is skipped for the rest of the
// session rather than paid for (and waited on): the on-device rules answer.
const AI_MODE_WAVE: Readonly<Record<string, number>> = { command: 1, extract: 1, standup: 1, status: 1, portfolio: 2 };
/** the first wave the deployed function doesn't know (Infinity: none found missing yet) */
let aiMissingFrom = Infinity;
const AI_UNAVAILABLE = { data: null, source: "unavailable" } as const;

/** From the phone app it goes with the word that it does: the server then wants this person's yes to the AI (lib/agreements). */
const askAiAssist = async (o: { body: Record<string, unknown>; timeout?: number }) =>
  supabase!.functions.invoke("ai-assist", isNative() ? { ...o, body: { ...o.body, ...(await fromPhoneAi()) } } : o);

/** One call to ai-assist in one of the redesign's modes. `pick` turns the
 *  reply into the caller's data, or null when it isn't usable. */
async function callAiMode<T>(body: Record<string, unknown>, pick: (d: Record<string, unknown>) => T | null, timeout = AI_TIMEOUT_MS): Promise<AiOutcome<T>> {
  aiNoticeText = null;
  const wave = AI_MODE_WAVE[String(body.mode)] ?? 99;   // (a mode not listed here: newer than all of them)
  if (!supabase || isOffline() || wave >= aiMissingFrom) return AI_UNAVAILABLE;
  try {
    const { data, error } = await askAiAssist({ body, timeout });
    if (error) {
      const refused = await noteAiRefusal(error);
      if (refused === "limit") return { data: null, source: "limit", detail: aiNoticeText ?? undefined };
      return aiNoticeText ? { ...AI_UNAVAILABLE, detail: aiNoticeText } : AI_UNAVAILABLE;
    }
    const d = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
    if (!d) return AI_UNAVAILABLE;
    if (Array.isArray(d.items)) {
      if (wave < aiMissingFrom) {
        aiMissingFrom = wave;
        console.info(wave <= 1
          ? "[kanbo] The ai-assist function needs redeploying for Ask Kanbo, notes → tasks, standups and status drafts; using on-device rules until then."
          : `[kanbo] The ai-assist function needs redeploying for ${String(body.mode)} drafts; using on-device rules for those until then.`);
      }
      return AI_UNAVAILABLE;
    }
    const picked = pick(d);
    if (picked === null) return AI_UNAVAILABLE;
    const usage = usageOf(d.usage);
    return usage ? { data: picked, source: "ai", usage } : { data: picked, source: "ai" };
  } catch {
    return AI_UNAVAILABLE;
  }
}

/** Create failed for some rows of an import; the rest were saved. */
export interface BatchCreateError extends Error { saved: Task[]; failed: { task: Task; message: string }[] }

/* ---------- offline replay scheduling ---------- */
type RemapFn = (clientId: string, serverId: string, saved: Task) => void;
/** What a repeating task that was ticked off on a copy leads to, once the server's list is on the screen: its next one,
 *  null when there's none to make (undone, or there is one), or "later" while that list isn't there. since: when the server took the tick. */
type NextFn = (taskId: string, since: number) => { rows: Task[]; items: ChecklistItem[]; about?: About } | null | "later";
let makeNext: NextFn | null = null;
let lastRemap: RemapFn | undefined;   // App's id-swap callback, reused by retries the store schedules itself
let flushInFlight: Promise<number> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let flushBackoff = 2000;
const MAX_ATTEMPTS = 5;
// a replay failing on something that may clear up (gateway 5xx, timeout,
// PostgREST restarting) keeps being retried — backing off to once a minute —
// and is only parked after this long, so a server hiccup never costs edits
const PARK_TRANSIENT_AFTER_MS = 30 * 60_000;
/** Drain the queue soon without waiting for an 'online' event — after a
 *  request dies mid-flight on flaky Wi-Fi, navigator.onLine never changes. */
function scheduleFlush(delay = flushBackoff) {
  if (!supabase || flushTimer !== undefined || typeof window === "undefined") return;
  flushTimer = setTimeout(() => { flushTimer = undefined; void store.flushQueue(); }, delay);
}
const opTaskId = (m: QueuedMutation) => (m.kind === "create" ? m.task.id : m.taskId);
const errText = (e: unknown) => String((e as Error)?.message ?? e);
/** An error the server will give again however often it's retried: bad data,
 *  a constraint, a permission (RLS) or trigger refusal, a malformed request.
 *  Anything else (5xx from the gateway, timeouts, JWT refresh, connection
 *  errors — or no code at all) may clear up by itself. */
function isPermanentError(e: unknown): boolean {
  const code = String((e as { code?: unknown })?.code ?? "");
  return /^(22|23|42|P0)/.test(code) || /^PGRST[12]/.test(code);
}
/** A task that waits to be made is sent now. True: it's there; false: not within `ms`, or there's no connection. */
async function madeSoon(taskId: string, ms = 20_000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (!isOffline()) await Promise.race([store.flushQueue(), new Promise((r) => setTimeout(r, until - Date.now()))]);
    if (!offlineQueue.isUnmade(taskId, true)) return true;
    if (isOffline() || Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
/** Try the queue again later, backing off up to once a minute. */
function retryLater() {
  scheduleFlush(flushBackoff);
  flushBackoff = Math.min(flushBackoff * 2, 60_000);
}

/** A comment, under the id it was given where it was written: asked twice (its answer was lost), it's there once. */
async function insertCommentRow(client: SupabaseClient, c: Comment, uid: string): Promise<CommentRow> {
  const row: Record<string, unknown> = { id: c.id, task_id: c.taskId, user_id: uid, author_name: c.authorName, body: c.body, mentions: c.mentions ?? [] };
  if (c.parentId) row.parent_id = c.parentId;
  let { data, error } = await client.from("comments").insert(row).select("*").single();
  // the comment it answers has gone (or that column isn't there yet): it stands on its own
  if (error && c.parentId && /parent_id/.test(error.message)) {
    delete row.parent_id;
    ({ data, error } = await client.from("comments").insert(row).select("*").single());
  }
  if (error?.code === "23505") ({ data, error } = await client.from("comments").select("*").eq("id", c.id).single());
  if (error) throw error;
  return data as CommentRow;
}
/** One that waited has arrived: what App does at once for any other. The count on the task is kept by whoever comments
 *  (somebody who may comment but not write the task is refused that, and it stays as it is). */
async function commentArrived(client: SupabaseClient, m: Extract<QueuedMutation, { kind: "comment" }>): Promise<void> {
  const { mentions = [] } = m.comment, about = { taskId: m.taskId, taskTitle: m.title };
  if (mentions.length) void store.notify({ kind: "mention", ...about, recipientIds: mentions });
  void store.notify({ kind: "comment", ...about });
  const { data } = await client.from("tasks").select("comments").eq("id", m.taskId).maybeSingle();
  if (data) await client.from("tasks").update({ comments: ((data as { comments?: number | null }).comments ?? 0) + 1 }).eq("id", m.taskId);
}

/** A checklist item under its own id, and what a task waits for: asked twice, they're there once. */
async function insertItemRow(client: SupabaseClient, taskId: string, i: ChecklistItem): Promise<void> {
  const { error } = await client.from("subtasks").insert({ id: i.id, task_id: taskId, title: i.title, done: i.done, position: i.position });
  if (error && error.code !== "23505") throw error;
}
async function writeTick(client: SupabaseClient, itemId: string, done: boolean): Promise<void> {
  const { error } = await client.from("subtasks").update({ done }).eq("id", itemId);
  if (error) throw error;
}
async function writeLinkRow(client: SupabaseClient, taskId: string, dependsOn: string, on: boolean): Promise<void> {
  const links = client.from("task_dependencies");
  const { error } = on ? await links.insert({ task_id: taskId, depends_on: dependsOn }) : await links.delete().eq("task_id", taskId).eq("depends_on", dependsOn);
  if (error && !(on && String(error.message).includes("duplicate"))) throw error;
}
/** An update that was made on an older list, or that ticks off a repeating task, goes by how the task is now. */
async function asItIs(client: SupabaseClient, m: Extract<QueuedMutation, { kind: "update" }>): Promise<{ patch: Partial<Task>; open: boolean }> {
  if (!m.moves && !m.next) return { patch: m.patch, open: false };
  const { data, error } = await client.from("tasks").select(TASK_SELECT).eq("id", m.taskId).maybeSingle();
  if (error) throw error;
  const now = data ? rowToTask(data as TaskRow) : null, open = m.next === "open" || (!!m.next && !!now && now.status !== "done");
  if (open) offlineQueue.sawOpen(m.id);
  return { patch: now ? onto(now, m.patch, m.moves) : m.patch, open };
}
/** Told once the task is theirs, and not before. */
const tellThem = (taskId: string, tell: { who: string[]; title: string } | null) => { if (tell) void store.notify({ kind: "assigned", taskId, taskTitle: tell.title, recipientIds: tell.who }); };

async function replayQueue(client: SupabaseClient, remap?: RemapFn): Promise<number> {
  // never replay without a session, and only ever the signed-in user's own ops
  let uid: string | undefined;
  try { uid = (await client.auth.getSession()).data.session?.user?.id; } catch { /* token refresh failing */ }
  if (!uid) {
    // no session at the moment (a token refresh failing while the browser
    // still says it's online): try again later rather than leaving the queue
    // parked until an 'online' event that may never come
    if (offlineQueue.size() && !isOffline()) retryLater();
    return 0;
  }
  scopeQueueTo(uid);
  let synced = 0;
  const tried = new Set<string>();
  const blocked = new Set<string>(); // tasks whose earlier op failed this pass — later ops on them, or that need them, must wait
  // re-read every step: edits queued mid-replay (this tab or another) are
  // picked up in order, and nothing is replayed twice in one pass
  for (;;) {
    const m = offlineQueue.all().find((op) => !tried.has(op.id));
    if (!m) break;
    tried.add(m.id);
    if (m.userId !== uid) continue;
    const taskId = opTaskId(m);
    if (blocked.has(taskId) || needs(m).some((id) => blocked.has(id))) { if (m.kind === "create") blocked.add(taskId); continue; }
    if (m.kind === "next") {
      const made = makeNext ? makeNext(m.taskId, m.ts) : "later";   // (null is an answer: there's none to make, and this has done its work)
      if (made !== "later") offlineQueue.swapNext(m.id, made ?? { rows: [], items: [] });
      continue;
    }
    try {
      if (m.kind === "create") {
        // pin the row id before the first send, so a lost response is retried
        // under the same id (a no-op if it landed) instead of creating a twin
        const id = m.serverId ?? (isUuid(m.task.id) ? m.task.id : uuidv4());
        if (m.serverId !== id) offlineQueue.setServerId(m.id, id);
        const saved = stampCreator(await insertTaskRow(client, m.task, id, uid), uid);
        const tell = offlineQueue.toTell(m.id), about = offlineQueue.all().find((x) => x.id === m.id);
        // deleted while the request was in flight: its delete is already queued
        if (!offlineQueue.ack(m.id)) continue;
        if (saved.id !== m.task.id) { offlineQueue.remapId(m.task.id, saved.id); remapPlanTask(m.task.id, saved.id); }
        noteLanded({ ...m, task: saved, serverId: saved.id });
        remap?.(m.task.id, saved.id, saved);
        tellThem(saved.id, tell);
        if (about?.kind === "create" && about.about) { const { ws, from } = about.about; import("../lib/crmInKanbo").then((c) => c.carryAbout(ws, from, Promise.resolve(saved.id)), () => undefined); }
      } else if (m.kind === "update") {
        const { patch, open } = await asItIs(client, m);
        await updateTaskRow(client, m.taskId, patch);
        noteLanded({ ...m, patch: { ...m.patch } });
        const tell = offlineQueue.toTell(m.id, m.patch);
        // landed: the caller's own plan in it follows them now (one parked
        // or discarded instead never gets this far)
        if (offlineQueue.ack(m.id, m.patch, open)) { mirrorLanded(m.taskId, m.patch, uid); tellThem(m.taskId, tell); }
      } else if (m.kind === "comment" && m.gone) {
        const { error } = await client.from("comments").delete().eq("id", m.comment.id);
        if (error) throw error;
        offlineQueue.ack(m.id);
      } else if (m.kind === "comment") {
        offlineQueue.markTried(m.id);
        await insertCommentRow(client, { ...m.comment, taskId: m.taskId }, uid);
        if (offlineQueue.ack(m.id)) await commentArrived(client, m).catch(() => { /* the comment itself is there */ });
      } else {
        if (m.kind === "item") await insertItemRow(client, m.taskId, m.item);
        else if (m.kind === "tick") await writeTick(client, m.itemId, m.done);
        else if (m.kind === "link") await writeLinkRow(client, m.taskId, m.dependsOn, m.on);
        else await deleteTaskRow(client, m.taskId);
        noteLanded(m);
        offlineQueue.ack(m.id);
      }
      synced++; outOfReach = false;
    } catch (e) {
      if (isNetworkError(e)) break; // still offline — stop, keep the rest
      blocked.add(taskId);
      // edits collapsed into this update while it was in flight weren't part
      // of what failed: they move to their own op, right behind it
      if (m.kind === "update" && !offlineQueue.splitUnsent(m.id, m.patch)) continue;
      // Never discard a user's change on the first miss. The server refusing
      // the data itself (RLS, a constraint) won't change, so that's parked
      // after a few tries; anything that may clear up is retried for much
      // longer. Parked ops can be retried or discarded, never silently lost.
      const attempts = offlineQueue.bumpAttempts(m.id);
      const permanent = isPermanentError(e);
      const failingFor = Date.now() - (m.failedSince ?? Date.now());
      if (attempts >= MAX_ATTEMPTS && (permanent || failingFor >= PARK_TRANSIENT_AFTER_MS)) {
        offlineQueue.deadLetter(m.id, errText(e), !permanent);
        reportError(e, { op: "flushQueue-deadletter", kind: m.kind, attempts, permanent });
      } else if (attempts === 1) {
        reportError(e, { op: "flushQueue-retry", kind: m.kind, permanent });
      }
    }
  }
  if (offlineQueue.size() === 0) flushBackoff = 2000;
  else if (!isOffline()) retryLater(); // left-overs (a blip mid-replay, or an op being retried): go again soon
  return synced;
}

/* ---------- realtime ---------- */
/** What subscribeToChanges reports: a changed row, or a request to resync
 *  everything because live events may have been missed. */
export type RealtimeChange =
  | { kind: "row"; table: string; event: "INSERT" | "UPDATE" | "DELETE"; row: Record<string, unknown> | null; old: Record<string, unknown> | null }
  | { kind: "resync"; reason: "reconnected" | "online" | "visible" };
// in the supabase_realtime publication since 0005–0010
const CORE_TABLES = ["tasks", "projects", "tags", "subtasks", "workspaces", "workspace_members", "attachments", "activity"];
// team structure tables. Migration 0042 adds them to the publication; until
// it's live the server rejects every binding on a channel that names them, so
// they get their own channel and can never take live task sync down with them.
const EXTRA_TABLES = ["sections", "custom_field_defs", "goals", "portfolios", "status_updates", "automation_rules", "forms", "task_dependencies"];
// goal check-ins and links (0052): a channel of their own, so a database without
// them can never take the other team tables' live sync down with it
const GOAL_TABLES = ["goal_checkins", "goal_links"];
const RESYNC_AFTER_HIDDEN_MS = 60_000;
let channelSeq = 0;

/* ---------- 0058: project access calls ---------- */
/** A refusal from one of 0058's functions: "not authorized" and "not found" typed, a missing
 *  function (0058 not run) as access_missing, anything else with the server's code. */
function accessFailure(error: { message?: string; code?: string } | unknown): Error {
  const code = String((error as { code?: unknown })?.code ?? "");
  const msg = String((error as { message?: unknown })?.message ?? "");
  if (code === "42883" || code === "PGRST202") return Object.assign(new Error("Project access isn't switched on yet."), { code: "access_missing" });
  if (/^not authorized$/i.test(msg)) return Object.assign(new Error(msg), { code: "not_authorized" });
  if (/^not found$/i.test(msg)) return Object.assign(new Error(msg), { code: "not_found" });
  // (0058's containment rule keeps its sentence in the hint)
  const hint = String((error as { hint?: unknown })?.hint ?? "");
  return Object.assign(new Error(msg || "Couldn't save that."), code ? { code } : {}, hint ? { hint } : {});
}
/** project_access_notion_blockers()'s answer (0058) → NotionBlocker[]; bad rows are left out. */
export function parseNotionBlockers(raw: unknown): NotionBlocker[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    const r = x as Record<string, unknown> | null;
    if (!r || typeof r !== "object" || typeof r.project_id !== "string") return [];
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    return [{
      projectId: r.project_id,
      name: typeof r.name === "string" && r.name ? r.name : null,
      visibility: VISIBILITY_SET.has(String(r.visibility)) ? (r.visibility as ProjectVisibility) : null,
      syncs: n(r.syncs),
      linkedTasks: n(r.linked_tasks),
    }];
  });
}
function offlineGuard(): void {
  if (isOffline()) throw Object.assign(new Error("You're offline. Try again when you're back."), { code: "offline" });
}
const visibilityOfDemo = (p: Project): ProjectVisibility => p.visibility ?? "workspace";
/** the demo's pending invites' projects */
const demoInviteGrants = new Map<string, { projectId: string; role: ProjectRole }[]>();
/** A project a pending invite brings (0058's project_member_invites): `memberId` is the invite's row. */
export interface InviteGrant { memberId: string; projectId: string; role: ProjectRole }
/** An old-style "these are its contributors" edit, as 0058's member calls: who's added (as editors;
 *  the server makes guests commenters) and who's taken off. */
/** 0058's member calls answered "missing" where its schema was read: the undo file's state. From
 *  here (for ten minutes) the app is as before 0058. Answers whether that's what this was. */
function noteAccessFnsGone(e: unknown): boolean {
  if ((e as { code?: string })?.code !== "access_missing" || !(accessSchema() || accessFnsGone())) return false;
  accessFnsGoneAt = Date.now();
  noteAccessSchema(false);
  return true;
}
/** A project's people the way it was before 0058 (and is again after its undo file): contributor_ids. */
async function writeContributors(client: SupabaseClient, projectId: string, change: (ids: string[]) => string[]): Promise<void> {
  const { data, error } = await client.from("projects").select("contributor_ids").eq("id", projectId).single();
  if (error) throw error;
  const ids = ((data as { contributor_ids?: string[] | null } | null)?.contributor_ids) ?? [];
  const next = change(ids);
  if (next.length === ids.length && next.every((x, i) => x === ids[i])) return;
  const { error: upErr } = await client.from("projects").update({ contributor_ids: next }).eq("id", projectId);
  if (upErr) throw upErr;
}
async function syncProjectPeople(client: SupabaseClient, projectId: string, wanted: string[]): Promise<void> {
  const { data, error } = await client.from("project_members").select("user_id").eq("project_id", projectId);
  if (error) throw error;
  const have = new Set(((data as { user_id: string }[] | null) ?? []).map((r) => r.user_id));
  const want = new Set(wanted);
  for (const u of want) {
    if (have.has(u) || accessFnsGone()) continue;
    // (an old list can name someone who's left the workspace since: they stay off, and the rest still go on)
    try { await store.setProjectMember(projectId, u, "editor"); } catch (e) { if (!/not a member of this workspace/.test(String((e as Error)?.message ?? ""))) throw e; }
  }
  for (const u of have) if (!want.has(u) && !accessFnsGone()) await store.removeProjectMember(projectId, u);
}

/* ============================================================
   Public store API
   ============================================================ */
export const store = {
  configured: isSupabaseConfigured,

  /** Everything Kanbo opens with.
   *  `meanwhile`: for a page with nothing on it yet. With a weak signal the answer can take a minute, so after three seconds
   *  this device's copy goes up, and the answer replaces it when it comes. In the phone app it goes up at once (`early`), and
   *  `noAnswer` is told after those three seconds.
   *  `again`: there's something on the screen, newer than any copy. Without an answer it stays as it is, and this throws. */
  async bootstrap(user: AuthedUser | null, { again = false, meanwhile, noAnswer }: { again?: boolean; meanwhile?: (copy: Bootstrap) => void; noAnswer?: () => void } = {}): Promise<Bootstrap> {
    const me = supabase && user && user.id !== "m-self" ? user.id : null, gen = sessionGen, before = heard;
    let shown = again, over = false, waited = false;
    const show = async () => {
      const snap = me && gen === sessionGen && !shown ? await readCopy(me) : null;
      if (!me || !snap || over || shown || gen !== sessionGen) return;
      shown = true;
      // (until the tasks have come, a change is written down here before it's sent: nobody knows yet whether it would arrive)
      if (heard === before) outOfReach = true;
      scopeQueueTo(me);
      meanwhile?.({ ...restoreCopy(me, snap), ...(waited ? {} : { early: true as const }) });
    };
    const late = !me || !meanwhile ? undefined : setTimeout(() => { waited = true; if (shown) noAnswer?.(); else void show(); }, COPY_AFTER_MS);
    if (late !== undefined && isNative() && !isOffline()) void show();
    const began = beginReading();
    try { return await store.freshBoot(user, () => shown, began); } finally { over = true; clearTimeout(late); endReading(began); }
  },
  /** (bootstrap's own: ask that) */
  async freshBoot(user: AuthedUser | null, onScreen: () => boolean, began: number): Promise<Bootstrap> {
    if (!supabase) {
      // demo mode — seeded in-memory data + rich reference set, fixed "self" user
      if (demoWorkspaces.length === 0) demoWorkspaces = WORKSPACES.map((w) => ({ ...w }));
      // the demo person has a name: Settings › Profile shows the same Daniel Okai as the sidebar
      if (!demoProfile) {
        const self = MEMBERS.find((m) => m.id === "m-self");
        const [firstName = "", ...rest] = (self?.name ?? "").split(/\s+/);
        demoProfile = { id: "m-self", firstName, lastName: rest.join(" "), pronouns: "", email: self?.email ?? "", avatarUrl: null };
      }
      if (demoMembers.length === 0) {
        demoMembers = MEMBERS.filter((m) => m.type !== "external").map((m, i) => ({
          id: "wm-" + i, workspaceId: "ws-foundrise", userId: m.id, email: m.email, name: m.name,
          role: m.type === "self" ? "owner" as const : "member" as const, status: "active" as const,
        }));
        // the other businesses: you own Rillbrook, help Theo run Courtside Padel (admin) and are a member at Harbour Advisory
        const elsewhere: [string, string, Role][] = [
          ["ws-rillbrook", "m-self", "owner"], ["ws-rillbrook", "m-1", "member"], ["ws-rillbrook", "m-2", "member"],
          ["ws-courtside", "m-2", "owner"], ["ws-courtside", "m-self", "admin"],
          ["ws-harbour", "m-3", "owner"], ["ws-harbour", "m-self", "member"],
        ];
        demoMembers = [...demoMembers, ...elsewhere.map(([workspaceId, userId, role], i) => {
          const m = MEMBERS.find((x) => x.id === userId)!;
          return { id: `wm-x${i}`, workspaceId, userId, email: m.email, name: m.name, role, status: "active" as const };
        })];
        // Northlight Studio is Idris's, and Daniel is a guest there: read and comment only, no
        // goals, portfolios or team reporting (as the live database has it since 0051)
        const idris = MEMBERS.find((m) => m.id === "m-4"), self = MEMBERS.find((m) => m.type === "self");
        if (idris && self) demoMembers.push(
          { id: "wm-nl-0", workspaceId: "ws-northlight", userId: idris.id, email: idris.email, name: idris.name, role: "owner", status: "active" },
          { id: "wm-nl-1", workspaceId: "ws-northlight", userId: self.id, email: self.email, name: self.name, role: "guest", status: "active" },
        );
        // 0057: two people invited to Foundrise a week ago who haven't joined yet (the Workspace health card's
        // "Resend all"), and Daniel joined Harbour Advisory three days ago (Today's "Welcome to Harbour Advisory")
        demoMembers.push(
          { id: "wm-inv-0", workspaceId: "ws-foundrise", userId: null, email: "priya@foundrise.example", name: "Priya Shah", role: "member", status: "invited", invitedAt: new Date(KANBO_TODAY.getTime() - 7 * 86_400_000).toISOString() },
          { id: "wm-inv-1", workspaceId: "ws-foundrise", userId: null, email: "jonas@foundrise.example", name: "Jonas Berg", role: "member", status: "invited", invitedAt: new Date(KANBO_TODAY.getTime() - 6 * 86_400_000).toISOString() },
        );
        const joined = new Date(KANBO_TODAY.getTime() - 3 * 86_400_000).toISOString();
        demoMembers = demoMembers.map((m) => (m.workspaceId === "ws-harbour" && m.userId === "m-self" ? { ...m, joinedAt: joined } : m));
        // 0058: a guest at Foundrise (Ana, the freelance designer on Brand Refresh) and one at Rillbrook (Leah, the accountant)
        const ana = MEMBERS.find((m) => m.id === "m-5"), leah = MEMBERS.find((m) => m.id === "m-6");
        if (ana) demoMembers.push({ id: "wm-g-0", workspaceId: "ws-foundrise", userId: ana.id, email: ana.email, name: ana.name, role: "guest", status: "active" });
        if (leah) demoMembers.push({ id: "wm-g-1", workspaceId: "ws-rillbrook", userId: leah.id, email: leah.email, name: leah.name, role: "guest", status: "active" });
      }
      // a living inbox from the first load (anything already logged this session stays)
      if (!demoInboxSeeded) {
        demoInboxSeeded = true;
        const logged = new Set(demoActivity.map((a) => a.id));
        // 0047: approvals waiting on you (and a decision on yours), and Sana's @mention in the launch brief (a doc: no task)
        const docMention: Activity = { id: "a-demo-doc-1", taskId: null, taskTitle: "Launch brief", kind: "doc_mention", detail: "Sana Rao",
          createdAt: new Date(Date.now() - 125 * 60_000).toISOString(), meta: { docId: "doc-launch-brief", projectId: "p-launch" } };
        // 0048: a bundle of three comments on the launch deck and a kudos (lib/notifyDemo)
        demoActivity = [...demoActivity, ...[...seedCopy(DEMO_ACTIVITY), ...seedCopy(DEMO_APPROVAL_ACTIVITY), docMention, ...seedCopy(demoNotifyActivity()), ...seedCopy(DEMO_ACTIVITY_ELSEWHERE), ...seedCopy(DEMO_UPDATE_ACTIVITY ?? []), ...seedCopy(demoMeetingActivity())].filter((a) => !logged.has(a.id))].sort(newestFirst);
      }
      // 0058: who's on which project, and only what Daniel can see (as the database's rules would have it)
      if (!demoProjectMembers) demoProjectMembers = DEMO_PROJECT_MEMBERS.map((m) => ({ ...m }));
      const seenBy = demoAccessCtx(PROJECTS);
      // (0062: and the sample CRM's project and tasks, once it's been opened in this page)
      const crm = sampleCrm(), crmProjects = crm?.projects() ?? [];
      const demoProjects = [...PROJECTS.filter((p) => projectRank(p.id, seenBy) >= 1 && !crmProjects.some((x) => x.id === p.id)), ...crmProjects];
      const demoTasks = TASKS.filter((t) => taskRank({ workspaceId: getProject(t.projectId)?.workspaceId ?? null, projectId: t.projectId }, seenBy) >= 1);
      return {
        tasks: [...demoTasks.map(withPlanFields), ...(crm?.tasks() ?? [])].map((t, i) => ({ ...t, position: i })), projects: demoProjects, tags: { ...BUILTIN_TAGS },
        workspaces: demoWorkspaces, members: demoMembers, projectMembers: demoProjectMembers.map((m) => ({ ...m })),
        currentUserId: "m-self", defaultWorkspace: "ws-foundrise", profile: demoProfile,
        sections: [], customFields: [], savedSearches: [],
        goals: seedCopy(DEMO_GOALS), goalExtras: { checkins: seedCopy(DEMO_GOAL_CHECKINS), links: seedCopy(DEMO_GOAL_LINKS) },
        portfolios: seedCopy(DEMO_PORTFOLIOS), statusUpdates: seedCopy(DEMO_STATUS_UPDATES),
        automationRules: seedCopy(DEMO_RULES), forms: seedCopy(DEMO_FORMS),
      };
    }
    const held = user && user.id !== "m-self" ? user.id : undefined;
    // Without a signal: this device's copy instead of failing, and before the session is asked for. (That takes half a
    // minute once the sign-in is over an hour old: it's renewed first.)
    if (held && isOffline()) {
      if (onScreen()) throw new TypeError("Failed to fetch");
      const snap = await readCopy(held);
      if (snap) { scopeQueueTo(held); return restoreCopy(held, snap); }
    }
    // resolve the REAL authenticated user from the live session — robust to a
    // stale "m-self" placeholder lingering in app/auth state.
    const gen = sessionGen;
    const { data: sessionData } = await supabase.auth.getSession();
    const sUser = sessionData.session?.user;
    const uid = sUser?.id ?? held;
    if (!uid) throw new Error("Not authenticated");
    // (signed out while that was asked: nothing is theirs to read any more)
    if (gen !== sessionGen) throw new TypeError("Failed to fetch");
    // only this user's queued offline edits are applied / replayed
    scopeQueueTo(uid);
    // The sign-in couldn't be renewed (it may come back without saying why), so nothing else can be asked either: without
    // one the database answers "nothing here", and an empty list must not pass for theirs.
    if (!sUser) {
      outOfReach = true;
      const snap = onScreen() ? null : await readCopy(uid);
      if (snap && gen === sessionGen) return restoreCopy(uid, snap);
      throw new TypeError("Failed to fetch");
    }

    // claim any pending workspace invites for this email — once per user per
    // session, not on every realtime reload (best-effort; a network failure
    // leaves it to be retried on the next load). Before the profile is read:
    // an account that existed before it was invited is only approved inside
    // claim_invites, and reading first would show it the waitlist.
    if (claimedFor !== uid) {
      claimedFor = uid;
      const { error: claimErr } = await supabase.rpc("claim_invites").then((r) => r, (e: unknown) => ({ error: e }));
      if (claimErr && isNetworkError(claimErr)) claimedFor = null;
    }

    // A query that fails here must not pass for "you have none": the part is
    // flagged in `partial` and filled from the last good snapshot (if any), so
    // a passing error can't wipe someone's projects or workspaces off screen.
    const partial: BootPartial = {};
    let priorSnap: Promise<Snapshot | null> | undefined;
    const prior = () => (priorSnap ??= readCopy(uid)); // read only if needed
    const failed = async (part: keyof BootPartial, error: unknown) => {
      partial[part] = true;
      reportOnce("boot-partial-" + part, error, { op: "bootstrap", part });
      return (await prior())?.boot;
    };

    // this user's profile. Drives the display name / avatar / pronouns.
    let myProfile: Profile | null = null;
    try {
      const { data: pData, error } = await supabase.from("profiles").select("*").eq("id", uid).maybeSingle();
      if (error) myProfile = (await failed("profile", error))?.profile ?? null;
      else if (pData) myProfile = rowToProfile(pData as ProfileRow);
    } catch (e) { myProfile = (await failed("profile", e))?.profile ?? null; }

    // clean, minimal reference set (one Personal workspace + project, no demo
    // projects / teammates / calendar events).
    const profileName = myProfile ? fullName(myProfile) : "";
    const self: Member = {
      id: uid,
      name: profileName || (sUser?.user_metadata?.name as string) || sUser?.email || user?.name || user?.email || "You",
      email: sUser?.email || user?.email || "",
      type: "self",
      color: SELF_COLOR,
      pronouns: myProfile?.pronouns || undefined,
      avatarUrl: myProfile?.avatarUrl || null,
    };

    // tasks are required; everything else is best-effort so a missing table
    // (e.g. a migration not yet applied) can never break boot or leak demo data.
    // Visibility (own + shared-workspace rows) is enforced by RLS — no user filter.
    let taskRows: TaskRow[];
    try {
      taskRows = await loadAllTasks(supabase);
    } catch (e) {
      // connection dropped after we thought we were online — fall back to the
      // last good snapshot rather than wiping the screen.
      if (!isNetworkError(e)) throw e;
      outOfReach = !isOffline();
      const snap = onScreen() ? null : await prior();
      if (snap) return restoreCopy(uid, snap);
      throw e;
    }
    outOfReach = false; heard++;

    const { data: projData, error: projErr } = await supabase.from("projects").select("*");
    let projects = (projErr && (await failed("projects", projErr))?.projects)
      || [PERSONAL_PROJECT, ...((projData as ProjectRow[] | null) ?? []).map(rowToProject)];

    // real accounts start with NO built-in tags — every tag this user can see
    // (RLS decides: their own, plus their workspaces' once tags are shared).
    const { data: tagData, error: tagErr } = await supabase.from("tags").select("*");
    const tags: Record<string, TagDef> = { ...(tagErr && (await failed("tags", tagErr))?.tags) };
    for (const t of (tagData as TagRow[] | null) ?? []) tags[t.id] = { label: t.label, color: t.color };

    // workspaces + members. Oldest first, so the switcher order (and the
    // default team workspace) is stable across reloads and renames.
    const { data: wsData, error: wsErr } = await supabase.from("workspaces").select("*");
    const wsRows = ((wsData as WorkspaceRow[] | null) ?? []).slice()
      .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const workspaces: Workspace[] = (wsErr && (await failed("workspaces", wsErr))?.workspaces) || [
      { ...PERSONAL_WORKSPACE },
      ...wsRows.map(rowToWorkspace),
    ];
    // update days are read and set once 0053 is run (the column comes back, even when it's empty)
    noteRhythmSchema(wsRows.some((w) => "update_rhythm" in w) || ((projData as ProjectRow[] | null) ?? []).some((p) => "update_rhythm" in p));
    if (wsRows.length) noteRolloutSchema(wsRows.some((w) => "rollout" in w));
    // 0058: project access is read and set once the switch's column comes back (and then its table is
    // there too: a "missing" remembered from before is forgotten, so the members load with it)
    let accessIn: boolean | undefined;
    if (wsRows.length) {
      const has = wsRows.some((w) => "project_access" in w);
      if (has && !accessSchema()) accessTableMissingAt = 0;
      noteAccessSchema(accessIn = has && !accessFnsGone());
    }
    const { data: memData, error: memErr } = await supabase.from("workspace_members").select("*");
    let members = (memErr && (await failed("members", memErr))?.members)
      || ((memData as MemberRow[] | null) ?? []).map(rowToWsMember);

    // reference Member list for avatars/assignees: self + active teammates
    const teammates: Member[] = [];
    const seen = new Set<string>([uid]);
    members.forEach((m, i) => {
      if (m.status === "active" && m.userId && !seen.has(m.userId)) {
        seen.add(m.userId);
        teammates.push({ id: m.userId, name: m.name || m.email, email: m.email, type: "team", color: MEMBER_COLORS[i % MEMBER_COLORS.length] });
      }
    });

    // enrich teammates with their profiles (real name / avatar / pronouns) so
    // collaborators see people, not emails (best-effort).
    if (teammates.length) {
      try {
        const { data: profData } = await supabase.from("profiles").select("*").in("id", [uid, ...teammates.map((t) => t.id)]);
        const byId = new Map((((profData as ProfileRow[] | null) ?? []).map(rowToProfile)).map((p) => [p.id, p]));
        byId.forEach((p) => { if (p.email) accountEmails.set(p.id, p.email); });
        members = members.map(byAccount);
        teammates.forEach((t) => {
          const p = byId.get(t.id), m = members.find((x) => x.userId === t.id && x.invitedEmail);
          if (m) { if (t.name === t.email) t.name = m.email; t.email = m.email; }
          if (p) { const n = fullName(p); if (n) t.name = n; t.avatarUrl = p.avatarUrl; t.pronouns = p.pronouns || undefined; }
        });
      } catch { /* profiles table not present yet */ }
    }

    // Asana-parity tables (best-effort — tolerate migration 0019 not applied)
    let sections: Section[] = [], customFields: CustomFieldDef[] = [], savedSearches: SavedSearch[] = [];
    try {
      const { data: secData } = await supabase.from("sections").select("*");
      sections = ((secData as SectionRow[] | null) ?? []).map(rowToSection);
    } catch { /* table not present yet */ }
    try {
      const { data: cfData } = await supabase.from("custom_field_defs").select("*");
      customFields = ((cfData as CustomFieldRow[] | null) ?? []).map(rowToCustomField);
    } catch { /* table not present yet */ }
    try {
      const { data: ssData } = await supabase.from("saved_searches").select("*");
      savedSearches = ((ssData as SavedSearchRow[] | null) ?? []).map((s) => ({ id: s.id, name: s.name, query: (s.query as Record<string, unknown>) ?? {} }));
    } catch { /* table not present yet */ }
    let goals: Goal[] = [], portfolios: Portfolio[] = [], statusUpdates: StatusUpdate[] = [];
    // goals, portfolios, rules and forms in a stable server order, so lists
    // don't reshuffle between visits
    // (paged: past 1,000 rows an unpaged read silently dropped the rest)
    try {
      goals = (await loadAllRows<GoalRow>(supabase, "goals")).sort(goalOrder).map(rowToGoal);
    } catch { /* table not present yet */ }
    // 0052's check-ins (newest first) and links: null while the tables aren't there; undefined when
    // they couldn't be read this time (a blip): the app keeps what it has rather than switch goals off
    let goalExtras: GoalExtras | null | undefined = null;
    try {
      const checkins = (await loadAllRows<GoalCheckinRow>(supabase, "goal_checkins")).sort((a, b) => byText(b.created_at, a.created_at) || byText(b.id, a.id)).map(rowToCheckin);
      const links = (await loadAllRows<GoalLinkRow>(supabase, "goal_links")).sort(createdOrder).map(rowToGoalLink);
      goalExtras = { checkins, links };
    } catch (e) {
      // (0052 not run yet: either table missing)
      goalExtras = isMissingTable(e, "goal_checkins") || isMissingTable(e, "goal_links") ? null : undefined;
    }
    try {
      portfolios = (await loadAllRows<PortfolioRow>(supabase, "portfolios")).sort(createdOrder).map(rowToPortfolio);
    } catch { /* table not present yet */ }
    try {
      // newest first
      const suRows = await loadAllRows<StatusUpdateRow>(supabase, "status_updates");
      statusUpdates = suRows.sort((a, b) => byText(b.created_at, a.created_at) || byText(a.id, b.id)).map(rowToStatusUpdate);
      void learnUpdateColumns(supabase, suRows);
    } catch { /* table not present yet */ }
    let automationRules: AutomationRule[] = [];
    try {
      const { data: arData } = await supabase.from("automation_rules").select("*").order("created_at");
      automationRules = ((arData as AutomationRuleRow[] | null) ?? []).map(rowToRule);
    } catch { /* table not present yet */ }
    let forms: FormDef[] = [];
    try {
      const { data: fmData } = await supabase.from("forms").select("*").order("created_at");
      forms = ((fmData as FormRow[] | null) ?? []).map(rowToForm);
    } catch { /* table not present yet */ }
    // 0058: who's on which project (null before 0058; undefined when it couldn't be read this time)
    const projectMembers = await loadProjectMembers(supabase);
    // (projects from the last good copy: only those this load still vouches for, so a project you've lost
    // since doesn't come back from it, on screen or in the copy saved below)
    if (partial.projects) {
      projects = vouchedProjects(projects, { uid, workspaces, members, projectMembers, taskProjects: new Set(taskRows.map((r) => r.project_id)) });
    }

    // this person's own plans (0043): the table missing means plans stay on the
    // device; a read that failed this time keeps the device's last copy
    const planRows = await loadPlanRows(supabase, uid);
    // (their sign-in ran out while this was read, and couldn't be renewed: from there on it was asked as nobody, and to
    // nobody everything seems to be gone. So that's no answer either)
    if (gen === sessionGen && !(await supabase.auth.getSession()).data.session) {
      outOfReach = true;
      const snap = onScreen() ? null : await prior();
      if (snap) return restoreCopy(uid, snap);
      throw new TypeError("Failed to fetch");
    }
    const planLive = gen === sessionGen && offlineQueue.currentUser() === uid; // not signed out meanwhile
    if (planLive) {
      if (planRows) loadPlanState(uid, planRows); else restorePlanState(uid);
      mirrorLandedBeforePlans(uid);
    }

    // 0058: where a write that matches nothing may be a refusal (a team workspace that isn't yours).
    // (Whether it's there at all once more: the copy may have gone up while this was loading.)
    if (accessIn !== undefined) noteAccessSchema(accessIn);
    noteAccessGate(uid, workspaces, members, taskRows.map((r) => [r.id, r.workspace_id ?? null]));

    const ref: RefData = { members: [self, ...teammates], projects, workspaces, events: [], tags };
    setReferenceData(ref);
    const boot: Bootstrap = {
      tasks: planLive ? mergeOwnPlans(taskRows.map(rowToTask), uid, todayISO()) : taskRows.map(rowToTask),
      projects,
      tags,
      workspaces,
      members,
      currentUserId: uid,
      defaultWorkspace: resolveDefaultWorkspace(uid, workspaces),
      profile: myProfile,
      sections,
      customFields,
      savedSearches,
      goals,
      goalExtras,
      portfolios,
      statusUpdates,
      automationRules,
      forms,
      projectMembers,
      ...(Object.keys(partial).length ? { partial } : {}),
    };
    // signed out (or someone else signed in) while this was loading — e.g. a
    // realtime reload still in flight: don't write their workspace back to
    // this device, and don't fold anyone's queue onto it
    if (gen !== sessionGen || offlineQueue.currentUser() !== uid) return boot;
    copyUp = false;
    const sent = landed.filter((l) => l.at > began).map((l) => l.op);
    if (sent.length) boot.tasks = applyQueue(boot.tasks, sent);
    // cache for offline reads (write-half handled by offlineQueue). A part
    // that failed already holds the last good copy, which is kept.
    const { partial: _partial, ...complete } = boot;
    cacheSnapshot({ boot: complete, ref, uid, savedAt: Date.now() });
    // changes parked last time for a passing server problem (not a refusal)
    // get another go once per session; App drains the queue after this load
    if (deadRetriedFor !== uid) {
      deadRetriedFor = uid;
      const retry = offlineQueue.deadLetters().filter((d) => d.retryable).map((d) => d.op.id);
      if (retry.length) offlineQueue.retryDeadLetters(retry);
    }
    // plans saved on this device meanwhile go up now, and a live subscription
    // that was waiting for them starts listening
    if (planMode(uid) === "server") {
      if (pendingPlans().length) schedulePlanFlush();
      planChannelOpeners.forEach((open) => open());
    }
    // show edits still waiting in the queue rather than the server's older copy
    return offlineQueue.size() ? { ...boot, tasks: applyQueue(boot.tasks) } : boot;
  },

  /** The page is being put away: what's on the screen becomes the copy that opens without a signal. The last load
   *  can be a while ago, and its copy doesn't have what was added since. (Nothing is written before a first load, or
   *  when nothing has changed.) */
  keepCopy(now: Pick<Bootstrap, "tasks" | "projects" | "tags" | "workspaces" | "members" | "sections">): void {
    const had = lastSnap;
    if (!supabase || !had || offlineQueue.currentUser() !== had.uid) return;
    const same = (a: object, b: object) => a === b || (Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => (b as Record<string, unknown>)[k] === v));
    if ((Object.keys(now) as (keyof typeof now)[]).every((k) => same(now[k], had.boot[k] ?? {}))) return;
    cacheSnapshot({ ...had, boot: { ...had.boot, ...now }, ref: { ...had.ref, projects: now.projects, tags: now.tags, workspaces: now.workspaces } });
  },

  /** Register the caller's id-swap callback once, at startup, so retries the
   *  store schedules itself (after a request died mid-flight) can also tell
   *  it when a queued create was saved under a new id. */
  setRemapHandler(onRemap: RemapFn | null): void { lastRemap = onRemap ?? undefined; },
  /** …and the one that says what a repeating task's next one is (see NextFn). */
  setNextHandler(next: NextFn | null): void { makeNext = next; },
  /** What the next one of a repeating task is about in the CRM is carried over when it's there. False: it is already. */
  aboutLater(taskId: string, about: About): boolean { return !!supabase && offlineQueue.aboutLater(taskId, about); },

  /** Replay the signed-in user's queued offline task mutations, in order,
   *  when back online. onRemap(clientId, serverId, saved) lets the caller swap
   *  the optimistic id in state — or INSERT the task if it isn't in state
   *  (e.g. after an online reopen where the offline-created task only ever
   *  lived in the queue). One tab replays at a time (navigator.locks), and
   *  creates are idempotent, so a queue can never be applied twice.
   *  Returns count synced. */
  async flushQueue(onRemap?: RemapFn): Promise<number> {
    if (onRemap) lastRemap = onRemap;
    if (!supabase || isOffline() || flushInFlight) return 0; // this tab is already replaying
    const client = supabase;
    const run = () => replayQueue(client, onRemap ?? lastRemap);
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    flushInFlight = locks?.request
      // another tab holds the lock → it's replaying the same queue; let it
      ? locks.request("kanbo-flush", { ifAvailable: true }, (lock) => (lock ? run() : Promise.resolve(0))).then((n) => n)
      : run();
    try { return await flushInFlight; }
    finally {
      flushInFlight = null;
      // plan writes waiting behind queued creates can go now
      if (planMode() === "server" && pendingPlans().length) void flushPlans();
    }
  },

  /** Save this person's pending plan writes now (they also go by themselves,
   *  shortly after each change and when back online). */
  flushPlans(): Promise<void> { return flushPlans(); },

  /* ---------- workspaces & membership ---------- */
  async createWorkspace(name: string, owner: { id: string; email: string; name: string }): Promise<Workspace> {
    if (!supabase) {
      const at = new Date().toISOString();
      const w: Workspace = { id: newId(), name, kind: "team", ownerId: owner.id, createdAt: at };
      demoWorkspaces = [...demoWorkspaces, w];
      demoMembers = [...demoMembers, { id: newId(), workspaceId: w.id!, userId: owner.id, email: owner.email, name: owner.name, role: "owner", status: "active", joinedAt: at }];
      return w;
    }
    const uid = await authUid(owner.id);
    const { data, error } = await supabase.from("workspaces").insert({ name, owner_id: uid }).select("*").single();
    if (error) throw error;
    const ws = data as WorkspaceRow;
    // owner is automatically an active member
    const { error: mErr } = await supabase.from("workspace_members")
      .insert({ workspace_id: ws.id, user_id: uid, email: owner.email, name: owner.name, role: "owner", status: "active" });
    if (mErr) throw mErr;
    // (someone whose first load had no team workspace learns here whether 0053's update days and 0057's rollout plan are in)
    noteRhythmSchema("update_rhythm" in ws || rhythmOn());
    noteRolloutSchema("rollout" in ws);
    noteAccessSchema("project_access" in ws || accessSchema());
    return rowToWorkspace(ws);
  },

  // upload a workspace logo (reuses the public avatars bucket; uid-scoped path)
  async uploadWorkspaceLogo(workspaceId: string, file: File, userId: string): Promise<string> {
    if (!supabase) return URL.createObjectURL(file);
    const uid = await authUid(userId);
    const ext = (file.name.split(".").pop() || "png").replace(/[^a-z0-9]/gi, "").toLowerCase();
    const path = `${uid}/wslogo-${workspaceId}-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from(AVATAR_BUCKET).upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw await fileError(error);
    return supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl;
  },

  async updateWorkspace(workspaceId: string, name: string, logoUrl: string | null): Promise<void> {
    if (!supabase) { demoWorkspaces = demoWorkspaces.map((w) => w.id === workspaceId ? { ...w, name, logoUrl: logoUrl ?? undefined } : w); return; }
    const { error } = await supabase.rpc("update_workspace", { p_ws: workspaceId, p_name: name, p_logo: logoUrl });
    if (error) throw error;
  },

  /** 0053: the team's update day (owners and admins; null: back to weekly on Friday). */
  async setUpdateRhythm(workspaceId: string, rhythm: UpdateRhythm | null): Promise<void> {
    if (!supabase) { demoWorkspaces = demoWorkspaces.map((w) => w.id === workspaceId ? { ...w, updateRhythm: rhythm } : w); return; }
    const { error } = await supabase.rpc("set_update_rhythm", { p_ws: workspaceId, p_rhythm: rhythm ? rhythmRow(rhythm) : null });
    if (error) throw error;
  },

  /** 0057: the workspace's rollout plan (owners and admins; null: start again). */
  async setWorkspaceRollout(workspaceId: string, plan: RolloutPlan | null): Promise<void> {
    if (!supabase) { demoWorkspaces = demoWorkspaces.map((w) => w.id === workspaceId ? { ...w, rollout: plan } : w); return; }
    const { error } = await supabase.rpc("set_workspace_rollout", { p_ws: workspaceId, p_rollout: rolloutRow(plan) });
    if (error) throw error;
  },

  async deleteWorkspace(workspaceId: string): Promise<void> {
    if (!supabase) { demoWorkspaces = demoWorkspaces.filter((w) => w.id !== workspaceId); return; }
    const { error } = await supabase.rpc("delete_workspace", { p_ws: workspaceId });
    if (error) throw error;
  },

  async inviteMember(workspaceId: string, email: string, role: Role = "member", name = ""): Promise<InvitedMember> {
    if (!supabase) {
      const m: WorkspaceMember = { id: newId(), workspaceId, userId: null, email, name, role, status: "invited", invitedAt: new Date().toISOString() };
      demoMembers = [...demoMembers, m];
      return m;
    }
    // guarded server-side: only owner/admin can invite, only owner can add admins
    const { data, error } = await supabase.rpc("invite_member", { p_ws: workspaceId, p_email: email.trim().toLowerCase(), p_name: name, p_role: role });
    // a real Error carrying the server's reason ("already a member …"), so the
    // UI can show it rather than a generic failure
    // (with its code: 0068's refusals are told from the rest by it, newPeople.ts)
    if (error) throw Object.assign(new Error(inviteErrorMessage(error.message)), { code: error.code });
    if (!data) throw new Error("Couldn't create the invite. Please try again.");
    const member = rowToWsMember(data as MemberRow);
    // email the invitation. The invite already exists (it's claimed on the
    // invitee's next sign-in), so a failed email never fails the invite; the
    // caller is told (inviteEmailNotice words it), so it can offer the sign-up
    // link or a resend instead. Awaited so the invite and its email are
    // reported together: usually a second or two, capped by the timeout.
    return { ...member, inviteEmail: await store.sendInviteEmail(member.id) };
  },

  /** Email (or re-email) an invitation. Never throws: the result says whether
   *  it went and, if not, why. The server allows one email per invite a minute. */
  async sendInviteEmail(memberId: string): Promise<InviteEmailResult> {
    if (!supabase) return { sent: false, reason: "email_not_configured" };
    try {
      const { data, error } = await supabase.functions.invoke("invite-member", { body: { memberId }, timeout: INVITE_EMAIL_TIMEOUT_MS });
      if (!error) {
        const b = (data ?? {}) as { sent?: boolean; reason?: string; retryAfter?: number };
        if (b.sent) return { sent: true };
        const reason: InviteEmailReason = b.reason === "throttled" || b.reason === "email_not_configured" ? b.reason : "not_sent";
        return { sent: false, reason, ...(typeof b.retryAfter === "number" ? { retryAfter: b.retryAfter } : {}) };
      }
      const { status, body } = await fnErrorBody(error);
      const message = typeof body.error === "string" ? body.error : undefined;
      const retryAfter = typeof body.retryAfter === "number" ? body.retryAfter : undefined;
      if (status === 429 || body.reason === "inviter_limit") return { sent: false, reason: "inviter_limit", message, retryAfter };
      if (status === 409) return { sent: false, reason: "already_active", message };
      reportOnce("invite-email", error, { op: "sendInviteEmail", status });
      return { sent: false, reason: "not_sent", message };
    } catch (e) {
      reportOnce("invite-email", e, { op: "sendInviteEmail" });
      return { sent: false, reason: "not_sent" };
    }
  },

  async listWorkspaceMembers(): Promise<WorkspaceMember[]> {
    if (!supabase) return demoMembers;
    const { data, error } = await supabase.from("workspace_members").select("*");
    if (error) throw error;
    return ((data as MemberRow[] | null) ?? []).map(rowToWsMember);
  },

  async setMemberRole(memberId: string, role: Role): Promise<void> {
    if (!supabase) { demoMembers = demoMembers.map((m) => m.id === memberId ? { ...m, role } : m); return; }
    const { error } = await supabase.rpc("set_member_role", { p_member: memberId, p_role: role });
    if (error) throw error;
  },

  async setMemberTitle(memberId: string, title: string): Promise<void> {
    if (!supabase) { demoMembers = demoMembers.map((m) => m.id === memberId ? { ...m, title: title.trim() || undefined } : m); return; }
    const { error } = await supabase.rpc("set_member_title", { p_member: memberId, p_title: title });
    if (error) throw error;
  },

  async transferOwnership(workspaceId: string, memberId: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("transfer_ownership", { p_ws: workspaceId, p_member: memberId });
    if (error) throw error;
  },

  async removeMember(memberId: string): Promise<void> {
    if (!supabase) { demoMembers = demoMembers.filter((m) => m.id !== memberId); return; }
    const { error } = await supabase.rpc("remove_member", { p_member: memberId });
    if (error) throw error;
  },

  /** Create many tasks at once (CSV import), 200 rows per request. Every row
   *  is written under an explicit UUID with ON CONFLICT DO NOTHING, so a
   *  retried or partly-applied import never duplicates anything. Returns the
   *  saved tasks in input order (with their final ids; non-UUID ids are
   *  replaced and in-batch parentId links follow). If some rows are rejected,
   *  the rest are still saved and a BatchCreateError lists both. */
  async createTasksBatch(tasks: Task[], userId: string): Promise<Task[]> {
    if (!tasks.length) return [];
    if (!supabase) return tasks.map((t) => stampCreator(t, userId));
    const client = supabase;
    const idMap = new Map<string, string>();
    for (const t of tasks) if (!isUuid(t.id) && !idMap.has(t.id)) idMap.set(t.id, uuidv4());
    const withIds = tasks.map((t) => {
      const id = idMap.get(t.id) ?? t.id;
      const parentId = t.parentId ? (idMap.get(t.parentId) ?? t.parentId) : t.parentId;
      return id === t.id && parentId === t.parentId ? t : { ...t, id, parentId };
    });
    // offline: queue before anything is awaited (see queueOwner)
    if (holdBack() || withIds.some((t) => offlineQueue.isUnmade(t.parentId))) {
      const owner = queueOwner() ?? await authUid(userId);
      const mine = withIds.map((t) => stampCreator(t, owner));
      offlineQueue.enqueueCreates(mine, owner);
      if (!isOffline()) scheduleFlush();
      return mine;
    }
    const uid = await authUid(userId);
    const prepared = withIds.map((t) => stampCreator(t, uid));

    const saved: Task[] = [];
    const failed: { task: Task; message: string }[] = [];
    // connection lost part-way: queue what's left (a chunk that may have landed
    // replays as a no-op) and carry on as if saved, like a single create does
    const queueFrom = (pos: number) => {
      const rest = prepared.slice(pos);
      offlineQueue.enqueueCreates(rest, uid, true);
      scheduleFlush();
      saved.push(...rest);
    };
    let pos = 0;
    chunks: for (const part of chunk(prepared, 200)) {
      try {
        await upsertTaskRows(client, part.map((t) => ({ ...taskToInsertRow(t, uid), id: t.id })));
        part.forEach((task) => noteLanded({ kind: "create", task }));
        saved.push(...part);
        pos += part.length;
        continue;
      } catch (e) {
        if (isNetworkError(e)) { queueFrom(pos); break; }
      }
      // one bad row fails the whole statement — go row by row to save the rest
      for (const t of part) {
        try { const task = await insertTaskRow(client, t, t.id, uid); noteLanded({ kind: "create", task }); saved.push(task); }
        catch (e) {
          if (isNetworkError(e)) { queueFrom(pos); break chunks; }
          failed.push({ task: t, message: errText(e) });
        }
        pos++;
      }
    }
    if (failed.length) {
      // the server's wording stays on err.failed[].message (and in monitoring);
      // the message itself is fit to show people
      reportError(new Error(failed[0].message), { op: "createTasksBatch", failed: failed.length, total: tasks.length });
      const err = new Error(`${failed.length} of ${tasks.length} task${tasks.length === 1 ? "" : "s"} couldn't be imported. Check they're in a project you can edit and try again.`) as BatchCreateError;
      err.saved = saved;
      err.failed = failed;
      throw err;
    }
    return saved;
  },

  /** Save a new task. The copy handed back carries its final id and its
   *  creator (createdBy: the signed-in user; see stampCreator). */
  async createTask(t: Task, userId: string): Promise<Task> {
    if (!supabase) return stampCreator(t, userId); // demo mode keeps the optimistic copy
    // offline — or queued ops on this id still waiting (e.g. an undone
    // delete): queue behind them so they apply in order, and keep the client
    // id. Queued before anything is awaited (see queueOwner). A sub-task also
    // waits behind a parent that isn't made yet.
    if (holdBack() || offlineQueue.hasPending(t.id) || offlineQueue.isUnmade(t.parentId)) {
      const owner = queueOwner() ?? await authUid(userId);
      const mine = stampCreator(t, owner);
      offlineQueue.enqueueCreate(mine, owner);
      if (!isOffline()) scheduleFlush();
      return mine;
    }
    const uid = await authUid(userId);
    const mine = stampCreator(t, uid);
    // the row id is fixed before sending, so a retry can never make a twin
    const id = isUuid(t.id) ? t.id : uuidv4();
    try {
      const saved = await insertTaskRow(supabase, mine, id, uid);
      noteLanded({ kind: "create", task: saved });
      return saved;
    } catch (e) {
      // dropped mid-flight — it may or may not have landed, so queue it under
      // the same id (the replay is a no-op if it did). That id is handed back
      // now, so the caller swaps it in at once and later edits queue behind
      // this create, rather than waiting on a replay callback to learn it.
      if (isNetworkError(e)) {
        const pinned = id === t.id ? mine : { ...mine, id };
        offlineQueue.enqueueCreate(pinned, queueOwner() ?? uid, id);
        scheduleFlush();
        return pinned;
      }
      throw e;
    }
  },

  /** `was`: the lists in the patch (labels, people, the project's fields) as they were: if it has to wait, what was added and
   *  taken off is done to the server's. `next`: it ticks off a repeating task on this device's copy: it waits for the server's
   *  word that it was still open, and then its next one is made (setNextHandler). */
  async updateTask(id: string, patch: Partial<Task>, { was, next }: { was?: Partial<Task>; next?: true } = {}): Promise<void> {
    if (!supabase) return;
    if (Object.keys(patchToRow(patch)).length === 0) return; // nothing that persists
    // your plan on your own task follows you too (0043), once the row has it:
    // whose plans those are is read now, before anything is awaited
    const planner = planUser(), moves: Moves | undefined = movesOf(was, patch), how = { moves, next };
    // offline — or older queued edits to this task still waiting: queue behind
    // them, so a stale queued value can't be replayed over this newer one
    // Queued before anything is awaited (see queueOwner). Its plan is
    // mirrored when the replay lands it. (A list changed on a copy waits too:
    // it's the server's that it's done to.)
    if (holdBack() || next || (copyUp && moves) || offlineQueue.hasPending(id) || offlineQueue.isUnmade(patch.parentId)) {
      offlineQueue.enqueueUpdate(id, patch, queueOwner() ?? await authUid(""), how);
      if (!isOffline()) scheduleFlush();
      return;
    }
    try {
      await updateTaskRow(supabase, id, patch);
      noteLanded({ kind: "update", taskId: id, patch });
      offlineQueue.supersede(id, Object.keys(patch), moves); // a parked older value must never come back over this
      mirrorOwnPlan(id, patch, planner);
    } catch (e) {
      if (isNetworkError(e)) { offlineQueue.enqueueUpdate(id, patch, queueOwner() ?? await authUid(""), how); scheduleFlush(); return; } // dropped mid-flight — queue it
      throw e;
    }
  },

  async deleteTask(id: string): Promise<void> {
    if (!supabase) return;
    if (holdBack() || offlineQueue.hasPending(id)) {
      offlineQueue.enqueueDelete(id, queueOwner() ?? await authUid(""));
      if (!isOffline()) scheduleFlush();
      return;
    }
    try {
      await deleteTaskRow(supabase, id);
      noteLanded({ kind: "delete", taskId: id });
      offlineQueue.supersede(id, null);
    } catch (e) {
      if (isNetworkError(e)) { offlineQueue.enqueueDelete(id, queueOwner() ?? await authUid("")); scheduleFlush(); return; }
      throw e;
    }
  },

  async createProject(input: NewProject, userId: string): Promise<Project> {
    const { templateId: _template, memberIds = [], memberRoles = {}, visibility, ...rest } = input;
    const ws = input.workspaceId ? WORKSPACES.find((w) => w.id === input.workspaceId) : undefined;
    // 0058: who can see it goes in the same insert wherever 0058 is in (only New project, where the
    // switch is on, and a copy, which keeps its source's, say one); the server gives every other new
    // project the workspace's default
    const vis = visibility && input.workspaceId && accessSchema() ? visibility : undefined;
    if (!supabase) {
      const id = newId();
      const p: Project = { id, ...rest, ownerId: userId, ...(input.workspaceId && accessSchema() ? { visibility: vis ?? ws?.projectAccess?.defaultVisibility ?? "workspace" } : {}) };
      if (input.workspaceId && demoProjectMembers) {
        const added = memberIds.filter((u) => u !== userId && roleOf({ wsMembers: demoMembers }, input.workspaceId, u));
        demoProjectMembers = [...demoProjectMembers, ...added.map((u) => {
          const want: ProjectRole = memberRoles[u] ?? "editor";
          return { id: newId(), projectId: id, workspaceId: input.workspaceId!, userId: u,
            role: (roleOf({ wsMembers: demoMembers }, input.workspaceId, u) === "guest" && want === "editor" ? "commenter" : want), createdAt: new Date().toISOString() };
        })];
        if (added.length) p.contributorIds = added;
      }
      return p;
    }
    const uid = await authUid(userId);
    // owner defaults to the creator; retry without owner_id if 0035 isn't applied yet
    let payload: Record<string, unknown> = { user_id: uid, owner_id: uid, name: input.name, emoji: input.emoji, color: input.color, workspace_id: input.workspaceId,
      ...(vis ? { visibility: vis } : {}) };
    for (let i = 0; i < 3; i++) {
      const { data, error } = await supabase.from("projects").insert(payload).select("*").single();
      if (!error) {
        const p = rowToProject(data as ProjectRow);
        // then its people (best-effort: the project is made either way, and About shows who's on it)
        const added: string[] = [];
        for (const u of memberIds.filter((x) => x !== uid)) {
          try { await store.setProjectMember(p.id, u, memberRoles[u] ?? "editor"); added.push(u); }
          catch (e) { reportOnce("project-member-add", e, { op: "createProject" }); }
        }
        return added.length ? { ...p, contributorIds: [...new Set([...(p.contributorIds ?? []), ...added])] } : p;
      }
      const stripped = withoutMissingColumn(payload, error.message);
      if (!stripped) throw error;
      payload = stripped;
    }
    throw new Error("createProject failed");
  },

  /* ---------- 0058: project access (none of these is queued offline) ---------- */

  /** The workspace's switch and its settings (its owner only). */
  async setProjectAccess(workspaceId: string, patch: { on?: boolean; defaultVisibility?: ProjectVisibility; membersMayMakePrivate?: boolean }): Promise<ProjectAccessSettings> {
    if (!supabase) {
      const w = demoWorkspaces.find((x) => x.id === workspaceId);
      if (!w) throw accessFailure({ message: "not authorized" });
      if (roleOf({ wsMembers: demoMembers }, workspaceId, "m-self") !== "owner") throw accessFailure({ message: "not authorized" });
      const cur = w.projectAccess ?? { on: false, defaultVisibility: "workspace" as const, membersMayMakePrivate: false };
      const next: ProjectAccessSettings = { on: patch.on ?? cur.on, defaultVisibility: patch.defaultVisibility ?? cur.defaultVisibility,
        membersMayMakePrivate: patch.membersMayMakePrivate ?? cur.membersMayMakePrivate, changedAt: new Date().toISOString() };
      demoWorkspaces = demoWorkspaces.map((x) => (x.id === workspaceId ? { ...x, projectAccess: next } : x));
      return next;
    }
    offlineGuard();
    const { data, error } = await supabase.rpc("set_project_access", { p_ws: workspaceId, p_on: patch.on ?? null, p_default: patch.defaultVisibility ?? null, p_member_private: patch.membersMayMakePrivate ?? null });
    if (error) throw accessFailure(error);
    const r = (data ?? {}) as { on?: boolean; default?: string; member_private?: boolean; changed_at?: string | null };
    return { on: r.on === true, defaultVisibility: (VISIBILITY_SET.has(String(r.default)) ? r.default : "workspace") as ProjectVisibility,
      membersMayMakePrivate: r.member_private === true, changedAt: r.changed_at ?? null };
  },

  /** What stands in the way of turning project access on (0058's containment rule): the Members only and
   *  Private projects that still connect to Notion, with their syncs and Notion-linked tasks (the workspace's
   *  owner only; [] for anyone else, in the demo, and before 0058 or once its undo file has run). */
  async projectAccessNotionBlockers(workspaceId: string): Promise<NotionBlocker[]> {
    if (!supabase) return [];
    const { data, error } = await supabase.rpc("project_access_notion_blockers", { p_ws: workspaceId });
    if (error) {
      const f = accessFailure(error);
      if ((f as { code?: string }).code === "access_missing") return [];
      throw f;
    }
    return parseNotionBlockers(data);
  },

  /** Who can see a project (its managers; Private needs an owner, an admin, or a workspace that lets members). */
  async setProjectVisibility(projectId: string, visibility: ProjectVisibility): Promise<ProjectVisibility> {
    if (!supabase) {
      const ctx = demoAccessCtx();
      const p = PROJECTS.find((x) => x.id === projectId);
      if (!p || !p.workspaceId || projectRank(p.id, ctx) < 1) throw accessFailure({ message: "not found" });
      if (!canSetVisibility(p, ctx) || (visibility === "private" && visibilityOfDemo(p) !== "private" && !mayMakePrivate(p.workspaceId, ctx)) || !keepsEdit(p, visibility, ctx)) {
        throw accessFailure({ message: "not authorized" });
      }
      return visibility;
    }
    offlineGuard();
    const { data, error } = await supabase.rpc("set_project_visibility", { p_project: projectId, p_visibility: visibility });
    if (error) throw accessFailure(error);
    return (VISIBILITY_SET.has(String(data)) ? data : visibility) as ProjectVisibility;
  },

  /** Add someone to a project or change their role (its managers). Answers the role stored
   *  ("owner" for the project's own owner: nothing is written). */
  async setProjectMember(projectId: string, userId: string, role: ProjectRole): Promise<ProjectRole | "owner"> {
    if (!supabase) {
      const ctx = demoAccessCtx();
      const p = PROJECTS.find((x) => x.id === projectId);
      if (!p || !p.workspaceId || projectRank(p.id, ctx) < 1) throw accessFailure({ message: "not found" });
      if (!canManagePeople(p, ctx)) throw accessFailure({ message: "not authorized" });
      const theirs = roleOf(ctx, p.workspaceId, userId);
      if (!theirs) throw accessFailure({ message: "not a member of this workspace" });
      if (userId === p.ownerId) return "owner";
      const stored: ProjectRole = theirs === "guest" && role === "editor" ? "commenter" : role;
      const list = demoProjectMembers ?? [];
      demoProjectMembers = list.some((m) => m.projectId === projectId && m.userId === userId)
        ? list.map((m) => (m.projectId === projectId && m.userId === userId ? { ...m, role: stored } : m))
        : [...list, { id: newId(), projectId, workspaceId: p.workspaceId, userId, role: stored, createdAt: new Date().toISOString() }];
      return stored;
    }
    offlineGuard();
    const { data, error } = await supabase.rpc("set_project_member", { p_project: projectId, p_user: userId, p_role: role });
    if (error) {
      const f = accessFailure(error);
      if (!noteAccessFnsGone(f)) throw f;
      await writeContributors(supabase, projectId, (ids) => (ids.includes(userId) ? ids : [...ids, userId]));
      return role;
    }
    return (data === "owner" || ROLE_SET.has(String(data)) ? data : role) as ProjectRole | "owner";
  },

  /** Take someone off a project (its managers), or leave it yourself. Answers whether anyone went. */
  async removeProjectMember(projectId: string, userId: string): Promise<boolean> {
    if (!supabase) {
      const ctx = demoAccessCtx();
      const p = PROJECTS.find((x) => x.id === projectId);
      if (!p || !p.workspaceId || projectRank(p.id, ctx) < 1) throw accessFailure({ message: "not found" });
      if (!(canManagePeople(p, ctx) || userId === "m-self") || userId === p.ownerId) throw accessFailure({ message: "not authorized" });
      const before = (demoProjectMembers ?? []).length;
      demoProjectMembers = (demoProjectMembers ?? []).filter((m) => !(m.projectId === projectId && m.userId === userId));
      return demoProjectMembers.length < before;
    }
    offlineGuard();
    const { data, error } = await supabase.rpc("remove_project_member", { p_project: projectId, p_user: userId });
    if (error) {
      const f = accessFailure(error);
      if (!noteAccessFnsGone(f)) throw f;
      let gone = false;
      await writeContributors(supabase, projectId, (ids) => { gone = ids.includes(userId); return ids.filter((x) => x !== userId); });
      return gone;
    }
    return data === true;
  },

  /** The projects a pending invite brings (owners and admins): replaces its grants. Answers how many are stored. */
  async setInviteProjects(memberId: string, grants: { projectId: string; role: ProjectRole }[]): Promise<number> {
    if (!supabase) {
      const m = demoMembers.find((x) => x.id === memberId && x.status === "invited");
      if (!m) throw accessFailure({ message: "not found" });
      demoInviteGrants.set(memberId, grants.map((g) => ({ ...g, role: m.role === "guest" && g.role === "editor" ? "commenter" : g.role })));
      return grants.length;
    }
    offlineGuard();
    const { data, error } = await supabase.rpc("set_invite_projects", { p_member: memberId, p_grants: grants.map((g) => ({ project_id: g.projectId, role: g.role })) });
    if (error) throw accessFailure(error);
    return typeof data === "number" ? data : grants.length;
  },

  /** 0058: take one project off a pending invite (that project's managers: remove_invite_project). */
  async removeInviteProject(memberId: string, projectId: string): Promise<void> {
    if (!supabase) {
      const gs = demoInviteGrants.get(memberId);
      if (!gs?.some((g) => g.projectId === projectId)) throw accessFailure({ message: "not found" });
      demoInviteGrants.set(memberId, gs.filter((g) => g.projectId !== projectId));
      return;
    }
    offlineGuard();
    const { error } = await supabase.rpc("remove_invite_project", { p_member: memberId, p_project: projectId });
    if (error) throw accessFailure(error);
  },

  /** 0058: the projects pending invites bring (owners and admins read the ones on projects they can see,
   *  each project's managers its own; anyone else reads none). null before 0058. */
  async listInviteGrants(): Promise<InviteGrant[] | null> {
    if (!supabase) return [...demoInviteGrants].flatMap(([memberId, gs]) => gs.map((g) => ({ memberId, projectId: g.projectId, role: g.role })));
    if (!accessSchema() || accessFnsGone()) return null;
    const { data, error } = await supabase.from("project_member_invites").select("member_id, project_id, role");
    if (error) {
      if (isMissingTable(error, "project_member_invites")) return null;
      throw error;
    }
    return ((data as { member_id: string; project_id: string; role: string }[] | null) ?? [])
      .filter((r) => ROLE_SET.has(r.role)).map((r) => ({ memberId: r.member_id, projectId: r.project_id, role: r.role as ProjectRole }));
  },

  /** 0058: who's on which project, read again (after one of the calls above). null before 0058. */
  async listProjectMembers(): Promise<ProjectMember[] | null> {
    if (!supabase) return (demoProjectMembers ?? []).map((m) => ({ ...m }));
    const got = await loadProjectMembers(supabase);
    if (got === undefined) throw new Error("Couldn't read who's on each project.");
    return got;
  },

  async setProjectArchived(id: string, archived: boolean): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("projects").update({ archived_at: archived ? new Date().toISOString() : null }).eq("id", id);
    if (error && !/archived_at/.test(error.message)) throw error;  // ignore until 0039 is applied
  },

  /** `boardSettingsChange` (0048): just what changed on the board, merged in the database (merge_board_settings)
   *  so a teammate's edit made meanwhile survives; `boardSettings` (the whole object) is written only where
   *  that function isn't there yet. */
  async updateProject(id: string, patch: { name?: string; emoji?: string; color?: string; description?: string; status?: string; ownerId?: string | null; contributorIds?: string[]; boardSettings?: BoardSettings; boardSettingsChange?: BoardSettingsChange; updateRhythm?: UpdateRhythm | null }): Promise<void> {
    if (!supabase) return;
    let row: Record<string, unknown> = {};
    if (patch.boardSettingsChange) {
      const { error } = await supabase.rpc("merge_board_settings", { p_project: id, p_patch: patch.boardSettingsChange });
      if (error) {
        const missing = (error as { code?: string }).code === "PGRST202" || /could not find the function|merge_board_settings.*does not exist/i.test(error.message);
        if (!missing) throw error;
        row.board_settings = patch.boardSettings ?? {};
      }
    } else if ("boardSettings" in patch) row.board_settings = patch.boardSettings ?? {};   // 0048
    if ("name" in patch && patch.name?.trim()) row.name = patch.name.trim();
    if ("emoji" in patch) row.emoji = patch.emoji;
    if ("color" in patch) row.color = patch.color;
    if ("description" in patch) row.description = patch.description ?? null;
    if ("status" in patch) row.status = patch.status ?? null;
    // 0058: a team project changes hands through set_project_owner (after the rest of the edit): the column's
    // own check judges the row as it will be, which the outgoing owner of a Private project can't pass before
    // they're given their editor row. The column on a Personal project, and where that function isn't there
    // (before 0058, after its undo file).
    const handOn = "ownerId" in patch && accessSchema() && !accessFnsGone() && !!PROJECTS.find((x) => x.id === id)?.workspaceId;
    if ("ownerId" in patch && !handOn) row.owner_id = patch.ownerId ?? null;
    if ("contributorIds" in patch) {
      // 0058: a project's people are project_members, changed one person at a time (contributor_ids follows);
      // after 0058's undo file (its functions gone) the column again
      let synced = false;
      if (accessSchema() && !accessFnsGone()) {
        await syncProjectPeople(supabase, id, patch.contributorIds ?? []);
        synced = !accessFnsGone();   // (its first call found the functions gone: the whole list goes in the column below)
      }
      if (!synced) row.contributor_ids = patch.contributorIds ?? [];
    }
    if ("updateRhythm" in patch) row.update_rhythm = patch.updateRhythm ? rhythmRow(patch.updateRhythm) : null;   // 0053
    // Resilient update: projects.description/status arrive in migration 0015. If
    // it isn't applied yet, strip the unknown column and retry so the rest of the
    // edit still saves instead of throwing.
    for (let i = 0; i < 4 && Object.keys(row).length > 0; i++) {
      const { error } = await supabase.from("projects").update(row).eq("id", id);
      if (!error) break;
      const stripped = withoutMissingColumn(row, error.message);
      if (!stripped) throw error;
      row = stripped;
    }
    if (handOn) {
      const { error } = await supabase.rpc("set_project_owner", { p_project: id, p_user: patch.ownerId ?? null });
      if (error) {
        const f = accessFailure(error);
        if (!noteAccessFnsGone(f)) throw f;
        // (the undo file's state: the column, as before 0058)
        const { error: colErr } = await supabase.from("projects").update({ owner_id: patch.ownerId ?? null }).eq("id", id);
        if (colErr) throw colErr;
      }
    }
  },

  /** Follow (true) or unfollow (false) a task as the signed-in user, through
   *  0042's toggle_task_follow (the only way guests can follow: 0041 rejects
   *  their task updates without an error). Returns the task's followers
   *  afterwards, or null in demo mode, offline, while older edits to the task
   *  are still queued, or before 0042 is run, so the caller falls back to a
   *  normal patch. Always pass true or false, never a toggle, so a screen that
   *  is out of date can't flip the person's choice. */
  async setTaskFollow(taskId: string, follow: boolean): Promise<string[] | null> {
    if (!supabase || isOffline() || offlineQueue.hasPending(taskId)) return null;
    const { data, error } = await supabase.rpc("toggle_task_follow", { p_task: taskId, p_follow: follow })
      .then((r) => r, (e: unknown) => ({ data: null, error: e }));
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "PGRST202" || code === "42883" || isNetworkError(error)) return null;
      throw error;
    }
    if (Array.isArray(data)) noteLanded({ kind: "update", taskId, patch: { followers: data as string[] } });
    offlineQueue.supersede(taskId, ["followers"]); // a parked older list must never come back over this
    return Array.isArray(data) ? (data as string[]) : [];
  },

  // toggle the signed-in user's reaction (emoji) on a comment.
  // Goes through a SECURITY DEFINER RPC so any teammate who can see the comment
  // may add/remove *their own* reaction — without granting write access to
  // other people's comments (the comments UPDATE policy stays author-only).
  async toggleReaction(commentId: string, emoji: string, _userId: string): Promise<Record<string, string[]>> {
    if (!supabase) return {};
    const { data, error } = await supabase.rpc("toggle_comment_reaction", { p_comment: commentId, p_emoji: emoji });
    if (error) throw error;
    return (data as Record<string, string[]>) ?? {};
  },

  /** Throws unless the project row was actually deleted. RLS turns a delete
   *  you aren't allowed to make into a silent no-op (0 rows), and the caller
   *  only moves or deletes the project's tasks once this has succeeded. */
  async deleteProject(id: string): Promise<void> {
    if (!supabase) return;
    const { data, error } = await supabase.from("projects").delete().eq("id", id).select("id");
    if (error) throw error;
    if (!((data as { id: string }[] | null) ?? []).length) {
      throw Object.assign(new Error("That project wasn't deleted. You may not have permission to delete it, or it has already gone."), { code: "not_deleted" });
    }
  },

  /* ---------- sections ---------- */
  async createSection(input: { projectId: string; workspaceId: string | null; name: string; position?: number }, userId: string): Promise<Section> {
    if (!supabase) return { id: newId(), projectId: input.projectId, workspaceId: input.workspaceId, name: input.name, position: input.position };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("sections")
      .insert({ user_id: uid, workspace_id: input.workspaceId, project_id: input.projectId, name: input.name, position: input.position ?? null })
      .select("*").single();
    if (error) throw error;
    return rowToSection(data as SectionRow);
  },
  async updateSection(id: string, patch: { name?: string; position?: number }): Promise<void> {
    if (!supabase) return;
    const row: Record<string, unknown> = {};
    if ("name" in patch) row.name = patch.name;
    if ("position" in patch) row.position = patch.position;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("sections").update(row).eq("id", id);
    if (error) throw error;
  },
  async deleteSection(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("sections").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- custom field definitions ---------- */
  async createCustomField(input: { projectId: string; workspaceId: string | null; name: string; type: CustomFieldDef["type"]; options?: string[]; position?: number }, userId: string): Promise<CustomFieldDef> {
    if (!supabase) return { id: newId(), projectId: input.projectId, workspaceId: input.workspaceId, name: input.name, type: input.type, options: input.options ?? [], position: input.position };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("custom_field_defs")
      .insert({ user_id: uid, workspace_id: input.workspaceId, project_id: input.projectId, name: input.name, type: input.type, options: input.options ?? [], position: input.position ?? null })
      .select("*").single();
    if (error) throw error;
    return rowToCustomField(data as CustomFieldRow);
  },
  async updateCustomField(id: string, patch: { name?: string; options?: string[]; position?: number }): Promise<void> {
    if (!supabase) return;
    const row: Record<string, unknown> = {};
    if ("name" in patch) row.name = patch.name;
    if ("options" in patch) row.options = patch.options ?? [];
    if ("position" in patch) row.position = patch.position;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("custom_field_defs").update(row).eq("id", id);
    if (error) throw error;
  },
  async deleteCustomField(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("custom_field_defs").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- saved searches ---------- */
  async createSavedSearch(name: string, query: Record<string, unknown>, userId: string): Promise<SavedSearch> {
    if (!supabase) return { id: newId(), name, query };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("saved_searches").insert({ user_id: uid, name, query }).select("*").single();
    if (error) throw error;
    const s = data as SavedSearchRow;
    return { id: s.id, name: s.name, query: (s.query as Record<string, unknown>) ?? {} };
  },
  async deleteSavedSearch(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("saved_searches").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- goals / OKRs ---------- */
  /** `extra` (0052's owner, parent, kind, period…) only once 0052 is run: the page offers them then. */
  async createGoal(input: { workspaceId: string | null; name: string; target?: number; current?: number; unit?: string; due?: string; status?: GoalStatus; extra?: GoalPatch }, userId: string): Promise<Goal> {
    if (!supabase) return { id: newId(), workspaceId: input.workspaceId, name: input.name, target: input.target, current: input.current, unit: input.unit, due: input.due, status: input.status ?? "on_track", createdAt: new Date().toISOString(), ...input.extra };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("goals").insert({ user_id: uid, workspace_id: input.workspaceId, name: input.name, target: input.target ?? null, current: input.current ?? null, unit: input.unit ?? null, due: input.due ?? null, status: input.status ?? "on_track", ...(input.extra ? goalPatchRow(input.extra) : {}) }).select("*").single();
    if (error) throw error;
    return rowToGoal(data as GoalRow);
  },
  async updateGoal(id: string, patch: GoalPatch): Promise<void> {
    if (!supabase) return;
    const row = goalPatchRow(patch);
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("goals").update(row).eq("id", id);
    if (error) throw error;
  },
  /* 0052: a check-in (the server names its author and sets the goal's current value) */
  async addGoalCheckin(input: { goalId: string; workspaceId: string | null; value: number; confidence?: number | null; note?: string }, userId: string): Promise<GoalCheckin> {
    const note = input.note?.trim() || undefined;
    if (!supabase) return { id: newId(), goalId: input.goalId, workspaceId: input.workspaceId, authorId: userId, value: input.value, confidence: input.confidence ?? null, ...(note ? { note } : {}), createdAt: new Date().toISOString() };
    const { data, error } = await supabase.from("goal_checkins").insert({ goal_id: input.goalId, value: input.value, confidence: input.confidence ?? null, note: note ?? null }).select("*").single();
    if (error) throw error;
    return rowToCheckin(data as GoalCheckinRow);
  },
  async deleteGoalCheckin(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("goal_checkins").delete().eq("id", id);
    if (error) throw error;
  },
  /* 0052: link a goal to a project, task or shared view in its own workspace */
  async addGoalLink(input: { goalId: string; workspaceId: string | null; kind: GoalLinkKind; targetId: string }): Promise<GoalLink> {
    if (!supabase) return { id: newId(), goalId: input.goalId, workspaceId: input.workspaceId, kind: input.kind, targetId: input.targetId, createdAt: new Date().toISOString() };
    const { data, error } = await supabase.from("goal_links").insert({ goal_id: input.goalId, kind: input.kind, target_id: input.targetId }).select("*").single();
    if (error) throw error;
    return rowToGoalLink(data as GoalLinkRow);
  },
  async removeGoalLink(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("goal_links").delete().eq("id", id);
    if (error) throw error;
  },
  async deleteGoal(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("goals").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- portfolios ---------- */
  async createPortfolio(input: { workspaceId: string | null; name: string; projectIds?: string[] }, userId: string): Promise<Portfolio> {
    // (demo: as the database makes it since 0054, owned by the person who made it)
    if (!supabase) return { id: newId(), workspaceId: input.workspaceId, name: input.name, projectIds: input.projectIds ?? [],
      ownerId: userId, description: null, targetDate: null, followerIds: [], color: null, emoji: null };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("portfolios").insert({ user_id: uid, workspace_id: input.workspaceId, name: input.name, project_ids: input.projectIds ?? [] }).select("*").single();
    if (error) throw error;
    return rowToPortfolio(data as PortfolioRow);
  },
  /** 0054's details (owner, description, target date, followers, look) before 0054 is run: the
   *  rest of the patch still saves, then it says those aren't switched on yet. */
  async updatePortfolio(id: string, patch: PortfolioPatch): Promise<void> {
    if (!supabase) return;
    let row: Record<string, unknown> = {};
    if ("name" in patch) row.name = patch.name;
    if ("projectIds" in patch) row.project_ids = patch.projectIds ?? [];
    for (const [k, col] of Object.entries(PORTFOLIO_COLUMNS)) {
      if (k in patch) row[col] = k === "followerIds" ? patch.followerIds ?? [] : (patch as Record<string, unknown>)[k] ?? null;
    }
    const asked = Object.keys(row).length;
    for (let i = 0; i < 7 && Object.keys(row).length; i++) {
      const { error } = await supabase.from("portfolios").update(row).eq("id", id);
      if (!error) break;
      const stripped = withoutMissingColumn(row, error.message);
      if (!stripped) throw error;
      row = stripped;
    }
    if (Object.keys(row).length < asked) throw new Error("Portfolio details aren't switched on yet.");
  },
  async deletePortfolio(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("portfolios").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- project status updates ---------- */
  /** `recoveryPlan` / `targetDate` (0053) go in their own columns; before 0053 they're kept in the update's words instead. */
  async createStatusUpdate(input: { workspaceId: string | null; projectId: string; summary: string; status: StatusKind; recoveryPlan?: string; targetDate?: string; sections?: UpdateSections; askUserIds?: string[] }, userId: string): Promise<StatusUpdate> {
    const sections = parseSections(input.sections);
    const asks = input.askUserIds?.length ? [...new Set(input.askUserIds)].slice(0, 20) : undefined;
    const extras = { ...(input.recoveryPlan ? { recoveryPlan: input.recoveryPlan } : {}), ...(input.targetDate ? { targetDate: input.targetDate } : {}),
      ...(sections ? { sections } : {}), ...(asks && input.workspaceId ? { askUserIds: asks.filter((id) => id !== userId) } : {}) };
    if (!supabase) return { id: newId(), workspaceId: input.workspaceId, projectId: input.projectId, summary: input.summary, status: input.status, createdAt: new Date().toISOString(), authorId: userId, ...extras };
    const uid = await authUid(userId);
    let row: Record<string, unknown> = { user_id: uid, workspace_id: input.workspaceId, project_id: input.projectId, summary: input.summary, status: input.status,
      ...(input.recoveryPlan ? { recovery_plan: input.recoveryPlan } : {}), ...(input.targetDate ? { target_date: input.targetDate } : {}),
      ...(sections ? { sections } : {}), ...(asks ? { ask_user_ids: asks } : {}) };
    for (let i = 0; i < 6; i++) {
      const { data, error } = await supabase.from("status_updates").insert(row).select("*").single();
      if (!error) {
        if (data && typeof data === "object") noteUpdateWrite(data as Record<string, unknown>);
        return rowToStatusUpdate(data as StatusUpdateRow);
      }
      const stripped = withoutMissingColumn(row, error.message);
      if (!stripped) throw error;
      noteUpdateWrite(row, stripped);
      // before 0053 / 0054: the plan, the date and the sections stay with the update, in its words
      const said = [row.summary as string, "recovery_plan" in row && !("recovery_plan" in stripped) ? `Plan to recover: ${input.recoveryPlan}` : "",
        "target_date" in row && !("target_date" in stripped) ? `New target date: ${input.targetDate}` : "",
        "sections" in row && !("sections" in stripped) ? sectionsAsText(sections) : ""].filter(Boolean);
      row = { ...stripped, summary: said.join("\n\n") };
    }
    throw new Error("Couldn't post the update.");
  },
  /** Change your own update (0054 marks it edited; only its author may). Answers the saved row
   *  (demo: the patched one). Before 0053 / 0054 what was typed for a column that isn't there yet (the
   *  plan to recover, the new date, the sections) stays with the update, in its words, as when it's posted;
   *  who an Ask is for can't be kept (the editor doesn't offer it then). */
  async editStatusUpdate(u: StatusUpdate, patch: { summary?: string; status?: StatusKind; sections?: UpdateSections | null; askUserIds?: string[]; recoveryPlan?: string | null; targetDate?: string | null }): Promise<StatusUpdate> {
    const sections = patch.sections === null ? undefined : parseSections(patch.sections);
    if (!supabase) {
      const next: StatusUpdate = { ...u, ...patch, sections, editedAt: new Date().toISOString() };
      if (!sections) delete next.sections;
      return next;
    }
    let row: Record<string, unknown> = {};
    if ("summary" in patch) row.summary = patch.summary;
    if ("status" in patch) row.status = patch.status;
    if ("sections" in patch) row.sections = sections ?? null;
    if ("askUserIds" in patch) row.ask_user_ids = [...new Set(patch.askUserIds ?? [])].slice(0, 20);
    if ("recoveryPlan" in patch) row.recovery_plan = patch.recoveryPlan || null;
    if ("targetDate" in patch) row.target_date = patch.targetDate || null;
    const base = "summary" in patch ? patch.summary ?? "" : u.summary;
    const kept: { plan?: string; date?: string; sections?: string } = {};
    for (let i = 0; i < 7; i++) {
      const { data, error } = await supabase.from("status_updates").update(row).eq("id", u.id).select("*");
      if (!error) {
        const got = (data as StatusUpdateRow[] | null)?.[0];
        // nothing came back: it isn't yours to change (or it's gone)
        if (!got) throw new Error("Only the person who posted an update can change it.");
        noteUpdateWrite(got as unknown as Record<string, unknown>);
        return rowToStatusUpdate(got);
      }
      const stripped = withoutMissingColumn(row, error.message);
      if (!stripped) throw error;
      noteUpdateWrite(row, stripped);
      // before 0053 / 0054: the plan, the date and the sections stay with the update, in its words
      const gone = (col: string) => col in row && !(col in stripped);
      if (gone("recovery_plan") && patch.recoveryPlan) kept.plan = `Plan to recover: ${patch.recoveryPlan}`;
      if (gone("target_date") && patch.targetDate) kept.date = `New target date: ${patch.targetDate}`;
      if (gone("sections") && sections) kept.sections = sectionsAsText(sections);
      const said = [kept.plan, kept.date, kept.sections].filter(Boolean);
      row = said.length ? { ...stripped, summary: [base, ...said].filter(Boolean).join("\n\n") } : stripped;
    }
    throw new Error("Couldn't save the update.");
  },
  /** Delete an update: its author, or the workspace's owners and admins (0054). */
  async deleteStatusUpdate(id: string): Promise<void> {
    if (!supabase) return;
    const { data, error } = await supabase.from("status_updates").delete().eq("id", id).select("id");
    if (error) throw error;
    if (!(data as unknown[] | null)?.length) throw new Error("Only the person who posted an update, or a workspace owner or admin, can delete it.");
  },

  /* ---------- automation rules ---------- */
  async createRule(input: { workspaceId: string | null; projectId: string; name: string; actions: AutomationAction[]; trigger?: AutomationRule["trigger"] }, userId: string): Promise<AutomationRule> {
    const trigger = input.trigger ?? "task_created";
    if (!supabase) return { id: newId(), workspaceId: input.workspaceId, projectId: input.projectId, name: input.name, trigger, actions: input.actions, enabled: true };
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("automation_rules").insert({ user_id: uid, workspace_id: input.workspaceId, project_id: input.projectId, name: input.name, trigger, actions: input.actions, enabled: true }).select("*").single();
    if (error) throw error;
    return rowToRule(data as AutomationRuleRow);
  },
  async updateRule(id: string, patch: { name?: string; actions?: AutomationAction[]; enabled?: boolean; trigger?: AutomationRule["trigger"] }): Promise<void> {
    if (!supabase) return;
    const row: Record<string, unknown> = {};
    if ("name" in patch) row.name = patch.name;
    if ("actions" in patch) row.actions = patch.actions;
    if ("enabled" in patch) row.enabled = patch.enabled;
    if ("trigger" in patch) row.trigger = patch.trigger;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("automation_rules").update(row).eq("id", id);
    if (error) throw error;
  },
  async deleteRule(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("automation_rules").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- intake forms ---------- */
  async createForm(input: { workspaceId: string | null; projectId: string; name: string; fields: FormFieldKey[]; description?: string }, userId: string): Promise<FormDef> {
    const description = input.description?.trim() || undefined;
    if (!supabase) return { id: newId(), workspaceId: input.workspaceId, projectId: input.projectId, name: input.name, fields: input.fields, ...(description ? { description } : {}) };
    const uid = await authUid(userId);
    const row: Record<string, unknown> = { user_id: uid, workspace_id: input.workspaceId, project_id: input.projectId, name: input.name, fields: input.fields };
    if (description) row.description = description; // only when set: a plain create never depends on it
    const { data, error } = await supabase.from("forms").insert(row).select("*").single();
    if (error) throw error;
    return rowToForm(data as FormRow);
  },

  /** What applying a team template (lib/templates applyWorkspacePlan) needs,
   *  bound to the signed-in person. Works in demo mode too (the objects come
   *  back without being stored, like every demo create): the caller adds what
   *  it returns to its own state. */
  templateDeps(userId: string): TemplateApplyDeps {
    return {
      createProject: async (input) => {
        const p = await store.createProject({ name: input.name, emoji: input.emoji, color: input.color, workspaceId: input.workspaceId }, userId);
        if (!input.description) return p;
        // a description is a nice-to-have: the project stands without it
        await store.updateProject(p.id, { description: input.description }).catch((e) => reportOnce("template-description", e, { op: "templateDeps" }));
        return { ...p, description: input.description };
      },
      createSection: (input) => store.createSection(input, userId),
      createTasks: (tasks) => store.createTasksBatch(tasks, userId),
      createForm: (input) => store.createForm(input, userId),
      createRule: (input) => store.createRule(input, userId),
    };
  },
  async updateForm(id: string, patch: { name?: string; description?: string; fields?: FormFieldKey[] }): Promise<void> {
    if (!supabase) return;
    const row: Record<string, unknown> = {};
    if ("name" in patch) row.name = patch.name;
    if ("description" in patch) row.description = patch.description ?? null;
    if ("fields" in patch) row.fields = patch.fields;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("forms").update(row).eq("id", id);
    if (error) throw error;
  },
  async deleteForm(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("forms").delete().eq("id", id);
    if (error) throw error;
  },

  /** Every attachment across a set of tasks (the Files view), newest first.
   *  Queried in batches (ids travel in the URL) and signed in one request.
   *  Throws if the list can't be loaded, so the view can say so rather than
   *  showing "No files yet". */
  async listProjectAttachments(taskIds: string[]): Promise<Attachment[]> {
    if (!supabase) {
      const want = new Set(taskIds);
      return Object.values(demoAttachments).flat().filter((a) => want.has(a.taskId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    const client = supabase;
    // unsaved (optimistic) task ids aren't uuids and would fail the whole query
    const ids = [...new Set(taskIds.filter(isUuid))];
    if (ids.length === 0) return [];
    const pages = await Promise.all(chunk(ids, IN_CHUNK).map(async (part) => {
      const { data, error } = await client.from("attachments").select("*").in("task_id", part);
      if (error) throw error;
      return (data as AttachmentRow[] | null) ?? [];
    }));
    const rows = pages.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (rows.length === 0) return [];
    // one signing round-trip for the whole view (best-effort: a file without a
    // link still lists, it just can't be opened until the next load)
    const urls = new Map<string, string>();
    try {
      const { data: signed, error } = await client.storage.from(ATTACH_BUCKET).createSignedUrls(rows.map((r) => r.path), 3600);
      if (error) reportError(error, { op: "listProjectAttachments-sign", count: rows.length });
      for (const s of signed ?? []) if (s.path && s.signedUrl && !s.error) urls.set(s.path, s.signedUrl);
    } catch (e) { reportError(e, { op: "listProjectAttachments-sign", count: rows.length }); }
    return rows.map((r) => rowToAttachment(r, urls.get(r.path)));
  },

  /** Create a tag. Pass workspaceId to share it with that team workspace
   *  (needs tags.workspace_id — until that migration is live the tag is
   *  saved as personal instead of failing). */
  async createTag(label: string, color: string, userId: string, workspaceId?: string | null): Promise<CreatedTag> {
    if (!supabase) return { id: newId(), label, color };
    const uid = await authUid(userId);
    let row: Record<string, unknown> = { user_id: uid, label, color };
    if (workspaceId) row.workspace_id = workspaceId;
    for (let i = 0; i < 3; i++) {
      const { data, error } = await supabase.from("tags").insert(row).select("*").single();
      if (!error) { const t = data as TagRow; return { id: t.id, label: t.label, color: t.color }; }
      const stripped = withoutMissingColumn(row, error.message);
      if (!stripped) throw error;
      row = stripped;
    }
    throw new Error("createTag failed");
  },

  async deleteTag(id: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("tags").delete().eq("id", id);
    if (error) throw error;
  },

  async updateTag(id: string, patch: { label?: string; color?: string }): Promise<void> {
    if (!supabase) return;
    const row: Record<string, unknown> = {};
    if (patch.label != null) row.label = patch.label;
    if (patch.color != null) row.color = patch.color;
    if (Object.keys(row).length === 0) return;
    const { error } = await supabase.from("tags").update(row).eq("id", id);
    if (error) throw error;
  },

  /* ---------- comments ---------- */
  async listComments(taskId: string): Promise<Comment[]> {
    if (!supabase) { await seedDemoThreads(); return [...(demoComments[taskId] ?? [])]; }
    const { data, error } = await supabase.from("comments").select("*").eq("task_id", taskId).order("created_at", { ascending: true });
    if (error) throw error;
    return (data as CommentRow[]).map(rowToComment);
  },

  /** Comments on this task that are on this device only: those the server turned down (refused), then those that wait for a connection. */
  waitingComments(taskId: string): Comment[] {
    const its = (m: QueuedMutation, refused?: true): Comment[] => (m.kind === "comment" && !m.gone && m.taskId === taskId ? [{ ...m.comment, taskId, waiting: true, ...(refused ? { refused } : {}) }] : []);
    return [...offlineQueue.deadLetters().flatMap((d) => its(d.op, true)), ...offlineQueue.all().flatMap((m) => its(m))];
  },
  /** One of those is thrown away. (If a send was started it may have arrived: then the queue takes it off the server.) */
  dropWaitingComment(id: string): boolean {
    const was = offlineQueue.dropComment(id);
    if (was && offlineQueue.size() && !isOffline()) scheduleFlush();
    return was;
  },

  /** `title`: the task's, for the notice to the others when it has to wait. One that waits comes back marked so. */
  async addComment(taskId: string, body: string, userId: string, authorName: string, mentions: string[] = [], parentId?: string, title = ""): Promise<Comment> {
    if (!supabase) {
      const c: Comment = { id: newId(), taskId, authorId: userId, authorName, body, createdAt: new Date().toISOString(), mentions, parentId };
      (demoComments[taskId] ??= []).push(c);
      return c;
    }
    const c: Comment = { id: uuidv4(), taskId, authorId: userId, authorName, body, createdAt: new Date().toISOString(), mentions, parentId };
    // no connection, or what was done to its task is itself still waiting: it's sent with the rest (queued before anything is awaited: see queueOwner)
    const wait = (owner: string, tried?: boolean): Comment => { offlineQueue.enqueueComment(c, title, owner, { tried }); if (!isOffline()) scheduleFlush(); return { ...c, waiting: true }; };
    if (holdBack() || offlineQueue.hasPending(taskId)) return wait(queueOwner() ?? await authUid(userId));
    const uid = await authUid(userId);
    try { return rowToComment(await insertCommentRow(supabase, c, uid)); }
    catch (e) { if (isNetworkError(e)) return wait(queueOwner() ?? uid, true); throw e; } // (it may have arrived: sent again under the same id)
  },
  // per-task change history (status/assignee/due/priority). [] if not installed.
  async listTaskEvents(taskId: string): Promise<TaskEvent[]> {
    if (!supabase) {
      // the seeded history (a date that slipped twice, who moved what)
      return [...seedCopy(DEMO_TASK_EVENTS).filter((e) => e.taskId === taskId), ...demoApprovalEvents(taskId)].sort(newestFirst)
        .map((e) => ({ id: e.id, actorName: e.actorName, field: e.field, oldValue: e.oldValue, newValue: e.newValue, createdAt: e.createdAt }));
    }
    try {
      const { data, error } = await supabase.from("task_events").select("*").eq("task_id", taskId).order("created_at", { ascending: false }).limit(80);
      if (error || !data) return [];
      return (data as { id: string; actor_name: string | null; field: string; old_value: string | null; new_value: string | null; created_at: string }[])
        .map((r) => ({ id: r.id, actorName: r.actor_name || "Someone", field: r.field, oldValue: r.old_value, newValue: r.new_value, createdAt: r.created_at }));
    } catch { return []; }
  },

  // edit/delete your own comment (RLS enforces author-only).
  async updateComment(id: string, body: string): Promise<void> {
    if (!supabase) { for (const k in demoComments) demoComments[k] = demoComments[k].map((c) => c.id === id ? { ...c, body } : c); return; }
    const { error } = await supabase.from("comments").update({ body }).eq("id", id);
    if (error) throw error;
  },
  async deleteComment(id: string): Promise<void> {
    if (!supabase) { for (const k in demoComments) demoComments[k] = demoComments[k].filter((c) => c.id !== id); return; }
    if (store.dropWaitingComment(id)) return; // its answer was lost and it's queued to be sent again: the queue takes it off the server
    const { error } = await supabase.from("comments").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- attachments ---------- */
  async listAttachments(taskId: string): Promise<Attachment[]> {
    if (!supabase) return demoAttachments[taskId] ?? [];
    const { data, error } = await supabase.from("attachments").select("*").eq("task_id", taskId).order("created_at", { ascending: true });
    if (error) throw error;
    const rows = data as AttachmentRow[];
    // sign each path for download (best-effort)
    // sign each independently — one bad/missing object can't break the whole list
    const signed = await Promise.all(rows.map(async (r) => {
      try {
        const { data: s } = await supabase!.storage.from(ATTACH_BUCKET).createSignedUrl(r.path, 3600);
        return rowToAttachment(r, s?.signedUrl);
      } catch { return rowToAttachment(r, undefined); }
    }));
    return signed;
  },

  async uploadAttachment(taskId: string, file: File, userId: string): Promise<Attachment> {
    if (!supabase) {
      const a: Attachment = { id: newId(), taskId, name: file.name, size: file.size, mime: file.type, path: "demo", url: URL.createObjectURL(file), createdAt: new Date().toISOString(), userId };
      (demoAttachments[taskId] ??= []).push(a);
      return a;
    }
    // (a file is too big to wait on this device: its task is made first, or the person is told)
    if (offlineQueue.isUnmade(taskId, true) && !(await madeSoon(taskId))) {
      throw Object.assign(new Error(`“${file.name}” wasn't added, because this task hasn't been sent to Kanbo yet. Add the file again once it has.`), { plain: true });
    }
    const uid = await authUid(userId);
    const safe = file.name.replace(/[^\w.\-]+/g, "_");
    const path = `${uid}/${taskId}/${newId()}_${safe}`;
    const { error: upErr } = await supabase.storage.from(ATTACH_BUCKET).upload(path, file, { contentType: file.type || "application/octet-stream" });
    if (upErr) throw await fileError(upErr);
    const { data, error } = await supabase.from("attachments")
      .insert({ task_id: taskId, user_id: uid, name: file.name, size: file.size, mime: file.type, path })
      .select("*").single();
    if (error) throw error;
    const { data: s } = await supabase.storage.from(ATTACH_BUCKET).createSignedUrl(path, 3600);
    return rowToAttachment(data as AttachmentRow, s?.signedUrl);
  },

  /** A picture or file that waited on the phone (lib/brought). Its own id goes along, so one whose answer was lost isn't there twice; it's
   *  read only once it can go. "gone": there's no such task any more, or no way for them to change it. "no": Kanbo won't have this file.
   *  "later": not now. Otherwise it's on the task, and that's what the task is called. */
  async attachOnce(taskId: string, f: { id: string; name: string; mime: string; size: number }, userId: string, read: () => Promise<File>): Promise<{ title: string } | "gone" | "no" | "later"> {
    if (!supabase || offlineQueue.isUnmade(taskId, true)) return "later";   // (its task waits itself: that isn't gone)
    const files = supabase.storage.from(ATTACH_BUCKET), { auth } = supabase;
    /* Their sign-in at this moment, or null. One that has run out and can't be renewed just now (an upload takes minutes) isn't an error to
       supabase-js: it asks as nobody, and to nobody every task seems to be gone. So a no counts only when their sign-in was the same before
       the question and after it. */
    const mine = async () => { const { data: { session } } = await auth.getSession(); return session?.user?.id === userId ? session.access_token ?? "" : null; };
    try {
      const asked = await mine();
      if (asked === null) return "later";
      const { data: t, error } = await supabase.from("tasks").select("title").eq("id", taskId).maybeSingle();
      if (error) return "later";
      if (!t) return (await mine()) === asked ? "gone" : "later";
      const on = { title: (t as { title: string | null }).title ?? "" };
      const { data: had, error: unread } = await supabase.from("attachments").select("id").eq("id", f.id).maybeSingle();
      if (unread) return "later";
      if (had) return on;
      const path = `${userId}/${taskId}/${f.id}_${f.name.replace(/[^\w.\-]+/g, "_")}`;
      if (!storedFiles.has(path)) {
        const { error: no } = await files.upload(path, await read(), { contentType: f.mime || "application/octet-stream" });
        // (storage gives its own number for what went wrong; the answer's is often just 400)
        const why = Number((no as { statusCode?: string } | null)?.statusCode) || (no as { status?: number } | null)?.status || 0;
        if (no && why !== 409) return [400, 413, 415, 422].includes(why) && (await mine()) !== null ? "no" : "later";   // (409: it got there the last time)
        storedFiles.add(path);
      }
      const sent = await mine();
      if (sent === null) return "later";
      const { error: refused } = await supabase.from("attachments").insert({ id: f.id, task_id: taskId, user_id: userId, name: f.name, size: f.size, mime: f.mime, path });
      if (!refused || refused.code === "23505") { storedFiles.delete(path); return on; }
      if ((refused.code !== "42501" && !/^2[23]/.test(refused.code ?? "")) || (await mine()) !== sent) return "later";
      storedFiles.delete(path);
      await files.remove([path]).then(() => {}, () => {});   // (nothing would ever show it)
      return refused.code === "42501" || refused.code === "23503" ? "gone" : "no";
    } catch { return "later"; }
  },

  async deleteAttachment(att: Attachment): Promise<void> {
    if (!supabase) {
      const list = demoAttachments[att.taskId];
      if (list) demoAttachments[att.taskId] = list.filter((a) => a.id !== att.id);
      return;
    }
    await supabase.storage.from(ATTACH_BUCKET).remove([att.path]).then(() => {}, () => {});
    const { error } = await supabase.from("attachments").delete().eq("id", att.id);
    if (error) throw error;
  },

  /* ---------- billing / subscription ---------- */
  async getSubscription(): Promise<Subscription> {
    if (!supabase) {
      // demo: a trial with a few days left so the UI is testable
      const ends = new Date(); ends.setDate(ends.getDate() + 3);
      return { plan: null, status: "trialing", trialEndsAt: ends.toISOString(), seats: 1 };
    }
    const { data, error } = await supabase.rpc("ensure_subscription");
    if (error || !data) {
      // migration not applied yet → treat as a fresh trial, don't block the app
      const ends = new Date(); ends.setDate(ends.getDate() + 7);
      return { plan: null, status: "trialing", trialEndsAt: ends.toISOString(), seats: 1 };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      plan: (row.plan ?? null) as Plan | null,
      status: (row.status ?? "trialing") as SubStatus,
      trialEndsAt: row.trial_ends_at,
      currentPeriodEnd: row.current_period_end ?? null,
      seats: row.seats ?? 1,
    };
  },

  async startCheckout(plan: Plan, seats: number): Promise<string | null> {
    if (!supabase) return null; // demo: no real checkout
    const { data, error } = await supabase.functions.invoke("create-checkout", {
      body: { plan, seats, returnUrl: window.location.origin },
    });
    if (error || !data?.url) throw error || new Error("Checkout unavailable. Deploy the create-checkout function.");
    return data.url as string;
  },

  async openBillingPortal(): Promise<string | null> {
    if (!supabase) return null;
    const { data, error } = await supabase.functions.invoke("customer-portal", { body: { returnUrl: window.location.origin } });
    if (error || !data?.url) throw error || new Error("Billing portal unavailable.");
    return data.url as string;
  },

  /* ---------- session tracking (dwell time) — all best-effort ---------- */
  async recordSession(userId: string): Promise<string | null> {
    if (!supabase) return null;
    try {
      const uid = await authUid(userId);
      const { data, error } = await supabase.from("sessions").insert({ user_id: uid }).select("id").single();
      if (error) return null;
      return (data as { id: string }).id;
    } catch { return null; }
  },
  async touchSession(id: string): Promise<void> {
    if (!supabase) return;
    try { await supabase.from("sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", id); } catch { /* ignore */ }
  },

  /* ---------- admin metrics (hidden /admin dashboard) ---------- */
  // Every signed-in user can read profiles (RLS policy), so this gives a real
  // ---------- early-access requests ----------
  async createAccessRequest(name: string, email: string, note?: string): Promise<void> {
    if (!supabase) return;
    // Prefer the edge function (records the request AND emails the admin). Fall
    // back to a direct insert if it isn't deployed (request still recorded).
    try {
      const { error } = await supabase.functions.invoke("request-access", { body: { name, email, note: note || null } });
      if (!error) return;
    } catch { /* not deployed — fall back */ }
    const { error } = await supabase.from("access_requests").insert({ name, email, note: note || null });
    if (error) throw error;
  },
  async listAccessRequests(): Promise<AccessRequest[]> {
    if (!supabase) return [];
    const { data, error } = await supabase.from("access_requests").select("*").order("created_at", { ascending: false });
    if (error) throw error;
    type R = { id: string; name: string | null; email: string; note: string | null; status: string; created_at: string };
    return ((data as R[] | null) ?? []).map((r) => ({ id: r.id, name: r.name || "", email: r.email, note: r.note || undefined, status: (r.status as AccessRequest["status"]) || "pending", createdAt: r.created_at }));
  },
  // Prefer the edge function (approves AND emails the person). If it isn't
  // deployed yet, fall back to the SQL RPC so approval still works (no email).
  // Returns true if a confirmation email was sent.
  async approveAccessRequest(id: string): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { data, error } = await supabase.functions.invoke("approve-access", { body: { id } });
      if (!error && data) return !!(data as { emailed?: boolean }).emailed;
    } catch { /* function not deployed — fall back below */ }
    const { error } = await supabase.rpc("approve_access_request", { p_id: id });
    if (error) throw error;
    return false;
  },
  // Returns true if a decline email was sent. Edge function first, RPC-less
  // direct update as fallback.
  async declineAccessRequest(id: string): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { data, error } = await supabase.functions.invoke("approve-access", { body: { id, action: "decline" } });
      if (!error && data) return !!(data as { emailed?: boolean }).emailed;
    } catch { /* not deployed — fall back */ }
    const { error } = await supabase.from("access_requests").update({ status: "declined" }).eq("id", id);
    if (error) throw error;
    return false;
  },

  // account list/count with no extra setup.
  async adminProfiles(): Promise<AdminAccount[]> {
    if (!supabase) {
      return MEMBERS.filter((m) => m.type !== "external").map((m) => ({ id: m.id, name: m.name, email: m.email, createdAt: new Date(Date.now() - 12 * 86400000).toISOString(), updatedAt: new Date().toISOString() }));
    }
    const { data, error } = await supabase.from("profiles").select("id, first_name, last_name, email, updated_at").order("updated_at", { ascending: false });
    if (error) throw error;
    type PRow = { id: string; first_name: string | null; last_name: string | null; email: string | null; updated_at: string | null };
    return ((data as PRow[] | null) ?? []).map((p) => ({ id: p.id, name: fullName({ firstName: p.first_name || "", lastName: p.last_name || "" }) || p.email || "Unnamed", email: p.email || "", createdAt: "", updatedAt: p.updated_at || "" }));
  },
  // Full account list from auth.users via a SECURITY DEFINER RPC (so it matches
  // the user count and has real signup/last-active dates). null if not installed.
  async adminAccounts(): Promise<AdminAccount[] | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.rpc("admin_accounts");
      if (error || !data) return null;
      return (data as { id: string; email: string; name: string; created_at: string; last_sign_in_at: string; approved?: boolean; is_admin?: boolean; suspended?: boolean }[])
        .map((u) => ({ id: u.id, name: u.name || u.email || "Unnamed", email: u.email || "", createdAt: u.created_at || "", updatedAt: u.last_sign_in_at || u.created_at || "", approved: u.approved ?? true, isAdmin: u.is_admin ?? false, suspended: u.suspended ?? false }));
    } catch { return null; }
  },

  // Billing aggregate for the admin dashboard (SECURITY DEFINER; admins only).
  async adminBilling(): Promise<AdminBilling | null> {
    if (!supabase) return { trialing: 2, active: 3, past_due: 0, canceled: 1, plan_personal: 2, plan_team: 1, seats_active: 5, mrr_cents: 6400, trials_ending: [] };
    try {
      const { data, error } = await supabase.rpc("admin_billing");
      if (error || !data) return null;
      return data as AdminBilling;
    } catch { return null; }
  },

  // True if the signed-in user is an admin (founding email OR profiles.is_admin).
  async amIAdmin(): Promise<boolean> {
    if (!supabase) return true;
    try { const { data, error } = await supabase.rpc("is_admin"); return !error && !!data; } catch { return false; }
  },

  // Per-user detail for the admin drawer (SECURITY DEFINER; admins only).
  async adminAccountDetail(userId: string): Promise<AdminAccountDetail | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.rpc("admin_account_detail", { p_user: userId });
      if (error || !data) return null;
      const d = data as Record<string, unknown>;
      return {
        id: String(d.id), name: (d.name as string) || "", email: (d.email as string) || "",
        createdAt: (d.created_at as string) || "", lastSignInAt: (d.last_sign_in_at as string) || "",
        approved: !!d.approved, isAdmin: !!d.is_admin, suspended: !!d.suspended,
        workspacesOwned: Number(d.workspaces_owned) || 0, workspacesMember: Number(d.workspaces_member) || 0,
        tasksTotal: Number(d.tasks_total) || 0, tasksDone: Number(d.tasks_done) || 0,
        plan: (d.plan as string) || null, subStatus: (d.sub_status as string) || null,
      };
    } catch { return null; }
  },

  // Admin account mutations — all guarded server-side by is_admin().
  // company email domains whose sign-ups are auto-approved (0041)
  async listApprovedDomains(): Promise<{ domain: string; createdAt: string }[]> {
    if (!supabase) return [];
    const { data, error } = await supabase.from("approved_domains").select("domain, created_at").order("domain");
    if (error) throw error;
    return ((data as { domain: string; created_at: string }[] | null) ?? []).map((r) => ({ domain: r.domain, createdAt: r.created_at }));
  },
  async addApprovedDomain(domain: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("approved_domains").insert({ domain });
    if (error && error.code !== "23505") throw error; // already on the list is fine
  },
  async removeApprovedDomain(domain: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.from("approved_domains").delete().eq("domain", domain);
    if (error) throw error;
  },
  async adminSetApproved(userId: string, approved: boolean): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_approved", { p_user: userId, p_approved: approved });
    if (error) throw error;
  },
  async adminSetAdmin(userId: string, isAdmin: boolean): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_admin", { p_user: userId, p_is_admin: isAdmin });
    if (error) throw error;
  },
  async adminSetSuspended(userId: string, suspended: boolean): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_suspended", { p_user: userId, p_suspended: suspended });
    if (error) throw error;
  },
  async adminDeleteUser(userId: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_delete_user", { p_user: userId });
    if (error) throw error;
  },
  async adminExtendTrial(userId: string, months: number): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_extend_trial", { p_user: userId, p_months: months });
    if (error) throw error;
  },
  async adminExtendAllTrials(months: number): Promise<number> {
    if (!supabase) return 0;
    const { data, error } = await supabase.rpc("admin_extend_all_trials", { p_months: months });
    if (error) throw error;
    return Number(data) || 0;
  },

  // Richer cross-user aggregates via a SECURITY DEFINER RPC (optional — returns
  // null if the admin_stats() function hasn't been installed yet).
  async adminStats(): Promise<Record<string, number> | null> {
    if (!supabase) return { total_users: 4, new_signups_30d: 1, active_users_30d: 3, total_tasks: 12, completed_tasks: 5, actions_30d: 34, dau: 2, wau: 3, sessions_30d: 27, avg_session_sec: 372, mrr_cents: 0 };
    try {
      const { data, error } = await supabase.rpc("admin_stats");
      if (error || !data) return null;
      return data as Record<string, number>;
    } catch { return null; }
  },

  // Daily time-series (last 30d) + status/priority breakdowns for the admin
  // charts. SECURITY DEFINER RPC; returns null until admin_series() is installed.
  async adminSeries(): Promise<AdminSeries | null> {
    if (!supabase) {
      const days: AdminDay[] = Array.from({ length: 30 }, (_, i) => {
        const d = new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10);
        const w = Math.sin(i / 3) + 1.4;
        return { d, signups: i % 9 === 0 ? 1 : 0, sessions: Math.round(w * 3 + (i % 5)), active: Math.round(w * 2), tasks: Math.round(w * 2 + (i % 4)), actions: Math.round(w * 6 + (i % 7)) };
      });
      return { days, by_status: { todo: 5, progress: 3, review: 1, blocked: 1, done: 6 }, by_priority: { low: 4, medium: 7, high: 3, urgent: 2 } };
    }
    try {
      const { data, error } = await supabase.rpc("admin_series");
      if (error || !data) return null;
      return data as AdminSeries;
    } catch { return null; }
  },

  // N-day series for the chart's date-range selector. Falls back to the 30d
  // admin_series() if the ranged RPC isn't installed yet.
  async adminSeriesRange(days: number): Promise<AdminSeries | null> {
    if (!supabase) {
      const out: AdminDay[] = Array.from({ length: days }, (_, i) => {
        const d = new Date(Date.now() - (days - 1 - i) * 86400000).toISOString().slice(0, 10);
        const w = Math.sin(i / 3) + 1.4;
        return { d, signups: i % 9 === 0 ? 1 : 0, sessions: Math.round(w * 3 + (i % 5)), active: Math.round(w * 2), tasks: Math.round(w * 2 + (i % 4)), actions: Math.round(w * 6 + (i % 7)) };
      });
      return { days: out, by_status: { todo: 5, progress: 3, review: 1, blocked: 1, done: 6 }, by_priority: { low: 4, medium: 7, high: 3, urgent: 2 } };
    }
    try {
      const { data, error } = await supabase.rpc("admin_series_range", { p_days: days });
      if (error || !data) return store.adminSeries();
      return data as AdminSeries;
    } catch { return store.adminSeries(); }
  },

  // All workspaces with owner/member/task counts (admins only).
  async adminWorkspaces(): Promise<AdminWorkspace[] | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.rpc("admin_workspaces");
      if (error || !data) return null;
      return data as AdminWorkspace[];
    } catch { return null; }
  },
  async adminCloseWorkspace(workspaceId: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_close_workspace", { p_ws: workspaceId });
    if (error) throw error;
  },

  // Audit trail — list + append (best-effort; admins only).
  async adminAuditList(): Promise<AdminAuditEntry[] | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.rpc("admin_audit_list");
      if (error || !data) return null;
      return data as AdminAuditEntry[];
    } catch { return null; }
  },
  async adminLog(action: string, target: string, detail: string): Promise<void> {
    if (!supabase) return;
    try { await supabase.rpc("admin_log", { p_action: action, p_target: target, p_detail: detail }); } catch { /* non-fatal */ }
  },

  // Broadcast banner — admin set/clear + everyone reads the active one.
  async activeBanner(): Promise<AppBanner | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.from("banners").select("id, message, kind").eq("active", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error || !data) return null;
      return data as AppBanner;
    } catch { return null; }
  },
  async adminSetBanner(message: string, kind: string): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_banner", { p_message: message, p_kind: kind });
    if (error) throw error;
  },
  async adminClearBanner(): Promise<void> {
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_clear_banner");
    if (error) throw error;
  },

  // Conversion funnel (signup → approved → activated → active). null if not installed.
  async adminFunnel(): Promise<AdminFunnel | null> {
    if (!supabase) return { signups: 42, approved: 38, activated: 29, active_30d: 21 };
    try {
      const { data, error } = await supabase.rpc("admin_funnel");
      if (error || !data) return null;
      return data as AdminFunnel;
    } catch { return null; }
  },

  /* ---------- AI prioritization (real LLM with heuristic fallback) ---------- */
  async aiPrioritize(tasks: Task[], today: string): Promise<{ items: { id: string; score: number; reason: string }[]; summary: string; source: "ai" | "heuristic" }> {
    const heuristic = () => {
      const open = tasks.filter((t) => t.status !== "done");
      const items = [...open].sort((a, b) => b.aiScore - a.aiScore).map((t) => ({ id: t.id, score: t.aiScore, reason: t.aiReason || "Ranked by Kanbo's priority model." }));
      return { items, summary: "Prioritised your open work — urgent and unblocking tasks first.", source: "heuristic" as const };
    };
    aiNoticeText = null;
    if (!supabase) return heuristic();
    try {
      const payload = tasks.filter((t) => t.status !== "done").map((t) => ({
        id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate ?? null, tags: t.tags, focusMin: t.focusMin,
        blockedBy: t.dependencies,
      }));
      const { data, error } = await askAiAssist({ body: { tasks: payload, today } });
      if (error) await noteAiRefusal(error);
      if (error || !data || !Array.isArray(data.items)) return heuristic();
      return { items: data.items, summary: data.summary || "Here's how I'd approach your day.", source: "ai" };
    } catch {
      return heuristic();
    }
  },

  // AI: break a task into concrete subtasks. Returns [] if AI is unavailable.
  async aiBreakdown(title: string, description: string): Promise<string[]> {
    aiNoticeText = null;
    if (!supabase) return [];
    try {
      const { data, error } = await askAiAssist({ body: { mode: "breakdown", title, description } });
      if (error) await noteAiRefusal(error);
      if (error || !data || !Array.isArray(data.subtasks)) return [];
      return (data.subtasks as unknown[]).map((s) => String(s)).filter(Boolean).slice(0, 12);
    } catch { return []; }
  },

  // AI: weekly status summary (markdown). null if unavailable.
  async aiSummary(tasks: Task[], today: string): Promise<string | null> {
    aiNoticeText = null;
    if (!supabase) return null;
    try {
      const payload = aiTaskContext(tasks, today);
      const { data, error } = await askAiAssist({ body: { mode: "summary", tasks: payload, today } });
      if (error) await noteAiRefusal(error);
      if (error || !data?.summary) return null;
      return String(data.summary);
    } catch { return null; }
  },

  // AI: answer a question about the user's tasks (read-only). null if unavailable.
  async aiAsk(question: string, tasks: Task[], today: string): Promise<string | null> {
    aiNoticeText = null;
    if (!supabase) return null;
    try {
      const payload = aiTaskContext(tasks, today);
      const { data, error } = await askAiAssist({ body: { mode: "ask", question, tasks: payload, today } });
      if (error) await noteAiRefusal(error);
      if (error || !data?.answer) return null;
      return String(data.answer);
    } catch { return null; }
  },

  /** Why the last AI request fell back (null/[]/heuristic), in words fit to
   *  show — "You've used today's 200 AI requests…" — or null when it was just
   *  unavailable. Reset at the start of every AI request. */
  aiNotice(): string | null { return aiNoticeText; },

  /* ---------- the redesign's data and AI calls ----------
     The AI calls never throw and never use `this` (App hands them around as
     plain functions): each answers with an AiOutcome, and "unavailable" (demo
     mode, offline, a failed or refused call) or "limit" sends the caller to
     its on-device rules. */

  /** The workspace's change history (task_events) since a moment, newest
   *  first, for Pulse and Radar. `null` is the Personal workspace (your own
   *  tasks there). Rejects on error, so Pulse can say it couldn't load. */
  async listWorkspaceEventsSince(workspaceId: string | null, sinceISO: string, limit = 500): Promise<WorkspaceEvent[]> {
    const max = Math.max(1, Math.min(1000, Math.floor(limit) || 500));
    if (!supabase) {
      const since = Date.parse(sinceISO);
      const wsOf = (taskId: string) => {
        const task = TASKS.find((t) => t.id === taskId);
        return task ? PROJECTS.find((p) => p.id === task.projectId)?.workspaceId ?? null : undefined;
      };
      return seedCopy(DEMO_TASK_EVENTS)
        .filter((e) => !(Date.parse(e.createdAt) < since) && wsOf(e.taskId) === (workspaceId || null))
        .sort(newestFirst)
        .slice(0, max);
    }
    let q = supabase.from("task_events")
      .select("id, task_id, actor_id, actor_name, field, old_value, new_value, created_at, tasks!inner(workspace_id, user_id)");
    if (workspaceId) q = q.eq("tasks.workspace_id", workspaceId);
    else q = q.is("tasks.workspace_id", null).eq("tasks.user_id", await authUid(""));
    const { data, error } = await q.gte("created_at", sinceISO).order("created_at", { ascending: false }).limit(max);
    if (error) throw error;
    return ((data as { id: string; task_id: string; actor_id: string | null; actor_name: string | null; field: string; old_value: string | null; new_value: string | null; created_at: string }[] | null) ?? [])
      .map((r) => ({ id: r.id, taskId: r.task_id, actorId: r.actor_id, actorName: r.actor_name || "Someone", field: r.field, oldValue: r.old_value, newValue: r.new_value, createdAt: r.created_at }));
  },

  /** Ask Kanbo: answer a question about these tasks and propose changes
   *  (never applied here). Sends up to 300 tasks, most relevant first. The
   *  proposed changes include any the server left out, for validateActions
   *  to turn away with a reason (see askActionsFrom). */
  async aiCommand(question: string, tasks: Task[], ctx: AskContext): Promise<AiOutcome<AskResult>> {
    const q = question.trim();
    if (!q) return AI_UNAVAILABLE;
    const payload = aiCommandContext(tasks, ctx);
    const sent = new Set(payload.map((t) => t.id));
    const me = ctx.members.find((m) => m.id === ctx.me)?.name ?? getMember(ctx.me)?.name ?? "";
    const out = await callAiMode<AskResult>(
      { mode: "command", question: q.slice(0, 4000), today: ctx.today, me, meId: ctx.me, members: ctx.members, projects: ctx.projects, tasks: payload,
        // 0052: the workspace's goals ("which goals are slipping?"); read only, never changed by Ask
        ...(ctx.goals?.length ? { goals: ctx.goals.slice(0, 60) } : {}) },
      (d) => {
        const answer = typeof d.answer === "string" ? d.answer.trim() : "";
        if (!answer) return null;
        const cites = [...new Set((Array.isArray(d.cites) ? d.cites : []).filter((c): c is string => typeof c === "string" && sent.has(c)))].slice(0, ASK_CITES);
        return { answer, actions: askActionsFrom(d.actions, d.left_out, sent), cites, source: "ai" };
      },
      AI_ASK_TIMEOUT_MS,
    );
    return out.source === "ai" && out.usage ? { ...out, data: { ...out.data, usage: out.usage } } : out;
  },

  /** Read tasks out of pasted notes (up to 20,000 characters). People are
   *  matched to members by name; anyone else keeps just their name. */
  async aiExtract(text: string, ctx: AskContext & { hint?: string }): Promise<AiOutcome<ExtractedTask[]>> {
    const notes = text.trim();
    if (!notes) return AI_UNAVAILABLE;
    return callAiMode(
      { mode: "extract", text: notes.slice(0, 20_000), today: ctx.today, members: ctx.members, projects: ctx.projects, hint: ctx.hint ?? "" },
      (d) => extractedFrom(d.tasks, ctx),
      AI_EXTRACT_TIMEOUT_MS,
    );
  },

  /** Write the team's standup (5 short lines) from Pulse's facts. */
  async aiStandup(facts: unknown): Promise<AiOutcome<string>> {
    if (facts == null) return AI_UNAVAILABLE;
    return callAiMode({ mode: "standup", facts, today: toLocalISO(new Date()) }, (d) => {
      const text = typeof d.text === "string" ? d.text.trim() : "";
      return text || null;
    });
  },

  /** Draft a project status update (2–4 sentences and a status) from its facts, with its
   *  Highlights / Risks / Asks / Next when the function sends them (0054). */
  async aiStatus(facts: unknown): Promise<AiOutcome<{ summary: string; status: StatusKind; sections?: UpdateSections }>> {
    if (facts == null) return AI_UNAVAILABLE;
    return callAiMode({ mode: "status", facts, today: toLocalISO(new Date()) }, (d) => {
      const summary = typeof d.summary === "string" ? d.summary.trim() : "";
      const sections = parseSections(d.sections);
      return summary && typeof d.status === "string" && STATUS_KINDS.has(d.status) ? { summary, status: d.status as StatusKind, ...(sections ? { sections } : {}) } : null;
    });
  },
  /** Draft a portfolio update from its projects' latest updates and health (lib/portfolioDraft's facts). */
  async aiPortfolio(facts: unknown): Promise<AiOutcome<{ summary: string; status: StatusKind; sections?: UpdateSections }>> {
    if (facts == null) return AI_UNAVAILABLE;
    return callAiMode({ mode: "portfolio", facts, today: toLocalISO(new Date()) }, (d) => {
      const summary = typeof d.summary === "string" ? d.summary.trim() : "";
      const sections = parseSections(d.sections);
      return summary && typeof d.status === "string" && STATUS_KINDS.has(d.status) ? { summary, status: d.status as StatusKind, ...(sections ? { sections } : {}) } : null;
    });
  },

  /* ---------- activity feed (Inbox) ---------- */
  /** The inbox: every unread item (up to 500) plus the newest `limit`, merged,
   *  newest first — so a burst of your own actions or a big import can never
   *  push a teammate's assignment or mention out of view unseen. */
  async listActivity(limit = 100): Promise<Activity[]> {
    if (!supabase) return demoActivity.slice(0, limit);
    const client = supabase;
    const newest = async () => {
      // prefer non-archived only; fall back if the archived_at column isn't
      // there yet (migration 0010 not applied) so the app still loads.
      let res = await client.from("activity").select("*")
        .is("archived_at", null).order("created_at", { ascending: false }).limit(limit);
      if (res.error) res = await client.from("activity").select("*").order("created_at", { ascending: false }).limit(limit);
      if (res.error) throw res.error;
      return (res.data as ActivityRow[] | null) ?? [];
    };
    const unread = async () => {
      const res = await client.from("activity").select("*")
        .is("archived_at", null).is("read_at", null).order("created_at", { ascending: false }).limit(500);
      return res.error ? [] : ((res.data as ActivityRow[] | null) ?? []); // best-effort (read_at arrives in 0023)
    };
    const [recent, pending] = await Promise.all([newest(), unread()]);
    const byId = new Map<string, ActivityRow>();
    for (const r of [...pending, ...recent]) byId.set(r.id, r);
    return [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(rowToActivity);
  },
  // mark the user's unread activity as read — all of it, or just `ids` (e.g.
  // what the inbox is showing). Best-effort; tolerates read_at not existing yet.
  async markActivityRead(ids?: string[]): Promise<void> {
    const stamp = new Date().toISOString();
    if (!supabase) {
      demoActivity = demoActivity.map((a) => (!a.readAt && (!ids || ids.includes(a.id)) ? { ...a, readAt: stamp } : a));
      return;
    }
    if (ids && ids.length === 0) return;
    const client = supabase;
    const run = async (part?: string[]) => {
      const q = client.from("activity").update({ read_at: stamp }).is("read_at", null);
      const { error } = await (part ? q.in("id", part) : q);
      if (error && !missingColumn(error.message)) reportError(error, { op: "markActivityRead" });
    };
    try {
      if (!ids) await run();
      else for (const part of chunk([...new Set(ids.filter(isUuid))], IN_CHUNK)) await run(part);
    } catch (e) { reportError(e, { op: "markActivityRead" }); }
  },

  // Archive a single inbox item — hides it from the feed, keeps the history.
  async archiveActivity(id: string): Promise<void> {
    if (!supabase) { demoArchived = [...demoArchived, ...demoActivity.filter((a) => a.id === id)]; demoActivity = demoActivity.filter((a) => a.id !== id); return; }
    const { error } = await supabase.from("activity").update({ archived_at: new Date().toISOString() }).eq("id", id);
    if (error) throw error;
  },

  /** Undo an archive: put these items back in the inbox. */
  async unarchiveActivity(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    if (!supabase) {
      const back = demoArchived.filter((a) => ids.includes(a.id));
      demoArchived = demoArchived.filter((a) => !ids.includes(a.id));
      demoActivity = [...back, ...demoActivity].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return;
    }
    for (const part of chunk([...new Set(ids.filter(isUuid))], IN_CHUNK)) {
      const { error } = await supabase.from("activity").update({ archived_at: null }).in("id", part);
      if (error) throw error;
    }
  },

  // "Clear whole inbox" — archive every still-active item for this user.
  // Pass ids to archive only those (e.g. what the inbox is currently showing,
  // so one workspace's or filter's "Archive all" can't sweep up the rest).
  async clearInbox(ids?: string[]): Promise<void> {
    if (!supabase) {
      const gone = ids ? demoActivity.filter((a) => ids.includes(a.id)) : demoActivity;
      demoArchived = [...demoArchived, ...gone];
      demoActivity = ids ? demoActivity.filter((a) => !ids.includes(a.id)) : [];
      return;
    }
    if (ids && ids.length === 0) return;
    const stamp = new Date().toISOString();
    const parts = ids ? chunk([...new Set(ids.filter(isUuid))], IN_CHUNK) : [undefined];
    for (const part of parts) {
      const q = supabase.from("activity").update({ archived_at: stamp }).is("archived_at", null);
      const { error } = await (part ? q.in("id", part) : q);
      if (error) throw error;
    }
  },

  /* ---------- profiles ---------- */
  async getProfile(userId: string): Promise<Profile | null> {
    if (!supabase) return demoProfile;
    const uid = await authUid(userId);
    const { data, error } = await supabase.from("profiles").select("*").eq("id", uid).maybeSingle();
    if (error) throw error;
    return data ? rowToProfile(data as ProfileRow) : null;
  },

  /** Save the profile. Leave avatarUrl out (undefined) to keep the photo that's
   *  saved: a caller holding an older copy of the profile (a second tab) must
   *  not put back a photo that has since been changed or removed. */
  async saveProfile(userId: string, p: { firstName: string; lastName: string; pronouns: string; email: string; avatarUrl?: string | null }): Promise<Profile> {
    if (!supabase) {
      demoProfile = { ...demoProfile, id: userId, ...p, avatarUrl: p.avatarUrl !== undefined ? p.avatarUrl : (demoProfile?.avatarUrl ?? null) };
      return demoProfile;
    }
    const uid = await authUid(userId);
    const row: Record<string, unknown> = {
      id: uid, first_name: p.firstName, last_name: p.lastName, pronouns: p.pronouns,
      email: p.email, updated_at: new Date().toISOString(),
    };
    if (p.avatarUrl !== undefined) row.avatar_url = p.avatarUrl;
    const { data, error } = await supabase.from("profiles").upsert(row).select("*").single();
    if (error) throw error;
    return rowToProfile(data as ProfileRow);
  },

  // Persist this user's notification preferences (jsonb on profiles).
  async updateNotifyPrefs(userId: string, prefs: NotifyPrefs): Promise<void> {
    if (!supabase) { if (demoProfile) demoProfile = { ...demoProfile, notifyPrefs: prefs }; return; }
    const uid = await authUid(userId);
    const { error } = await supabase.from("profiles").update({ notify_prefs: prefs }).eq("id", uid);
    if (error) throw error;
  },

  // Fire transactional emails for an event (assignment / mention / comment).
  // The edge function resolves each recipient's email + email pref server-side.
  // Best-effort: a no-op if the function isn't deployed yet (in-app still works).
  async notify(payload: { kind: "assigned" | "mention" | "comment"; taskId: string; taskTitle: string; recipientIds?: string[] }): Promise<void> {
    if (!supabase) return;
    // (the change that gave it to them waits: they're told when it has landed)
    if (payload.kind === "assigned" && payload.recipientIds && offlineQueue.tellLater(payload.taskId, { who: payload.recipientIds, title: payload.taskTitle })) return;
    // in-app notifications are already handled by triggers; a failure here
    // means emails aren't going out, so make it visible (once per session)
    try {
      const { error } = await supabase.functions.invoke("notify", { body: payload });
      if (error) reportOnce("notify", error, { op: "notify", kind: payload.kind });
    } catch (e) { reportOnce("notify", e, { op: "notify", kind: payload.kind }); }
  },

  /** Set only your photo's address (nothing else on your profile changes). */
  async setAvatarUrl(userId: string, avatarUrl: string): Promise<void> {
    if (!supabase) return;
    const uid = await authUid(userId);
    const { error } = await supabase.from("profiles").update({ avatar_url: avatarUrl }).eq("id", uid);
    if (error) throw error;
  },

  // Upload an avatar image to the public "avatars" bucket; returns its URL.
  async uploadAvatar(userId: string, file: File): Promise<string> {
    if (!supabase) return URL.createObjectURL(file);
    const uid = await authUid(userId);
    // the extension follows what the file IS, not what it's called
    const ext = IMAGE_EXT[file.type] ?? ((file.name.split(".").pop() || "png").replace(/[^a-z0-9]/gi, "").toLowerCase() || "png");
    const path = `${uid}/avatar-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from(AVATAR_BUCKET).upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw await fileError(error);
    const { data } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path);
    return data.publicUrl;
  },

  // Permanently delete the signed-in account + all its data (calls the
  // delete-account Edge Function, which verifies the JWT and cascades).
  // `content`: their comments and files in teams go too, or nothing does.
  async deleteAccount({ content = false }: { content?: boolean } = {}): Promise<void> {
    if (!supabase) return; // demo mode has no real account to delete
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Not signed in.");
    const res = await fetch((import.meta.env.VITE_SUPABASE_URL || "") + "/functions/v1/delete-account", {
      method: "POST",
      headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || "", Authorization: `Bearer ${token}`, ...(content ? { "Content-Type": "application/json" } : {}) },
      ...(content ? { body: JSON.stringify({ content: true }) } : {}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && isContentKept((body as { error?: unknown }).error)) throw new ContentKept();
    if (!res.ok) throw new Error((body as { error?: string }).error || `Couldn't delete account (${res.status})`);
    // nothing of a deleted account's should linger on this device
    const uid = data.session?.user?.id;
    if (uid) { offlineQueue.purgeUser(uid); try { localStorage.removeItem(LAST_WS_KEY + uid); } catch { /* ignore */ } }
  },

  /* ---------- external calendars (Google / Microsoft) ---------- */
  /** The calendar accounts the user has connected: id, provider, account email and which
   *  calendars Kanbo shows from each (no tokens — those stay server-side). Demo: two
   *  example accounts. [] when the function can't be reached (then `missed` is called). */
  async listCalendarConnections(missed?: () => void): Promise<CalendarConnection[]> {
    if (!supabase) return demoCalAccounts().map(demoConnection);
    try {
      const b = await callCalendarFn(`?action=list&page=${CAL_PAGE}`);
      return (Array.isArray(b.connections) ? b.connections : [])
        .map((c) => toConnection(c, b.multi === true)).filter((c): c is CalendarConnection => !!c);
    } catch { missed?.(); return []; }
  },

  /** Every calendar in one connected account, as the provider lists them, with Kanbo's
   *  colour for each and whether it's shown (`selected`). Throws with a message to show. */
  async listAccountCalendars(connectionId: string): Promise<ExtCalendar[]> {
    if (!supabase) {
      const a = demoCalAccounts().find((x) => x.id === connectionId);
      if (!a) throw new CalendarError("That calendar account isn't connected any more.", 404);
      return a.calendars.map((c) => ({ ...c, selected: a.selected === null ? c.primary : a.selected.includes(c.id) }));
    }
    try {
      const b = await callCalendarFn(`?${new URLSearchParams({ action: "calendars", connection: connectionId })}`);
      return toExtCalendars(b.calendars);
    } catch (e) { throw asCalendarError(e); }
  },

  /** Show these calendars (by id) from one account; [] shows none. Returns the saved choice. */
  async selectCalendars(connectionId: string, calendarIds: string[]): Promise<ExtCalendar[]> {
    if (!supabase) {
      const a = demoCalAccounts().find((x) => x.id === connectionId);
      if (!a) throw new CalendarError("That calendar account isn't connected any more.", 404);
      const known = new Set(a.calendars.map((c) => c.id));
      a.selected = a.calendars.map((c) => c.id).filter((id) => calendarIds.includes(id) && known.has(id));
      return demoConnection(a).selectedCalendars ?? [];
    }
    try {
      const b = await callCalendarFn("", { action: "select", connection: connectionId, calendarIds });
      return toExtCalendars(b.selectedCalendars);
    } catch (e) { throw asCalendarError(e); }
  },

  /** The provider's OAuth consent URL to redirect the browser to. With
   *  finishInApp, the provider's redirect comes back to the app as
   *  ?calendar=finish&calendar_state=…&calendar_code=…, and the app must then
   *  call finishCalendarConnect — so only pass it where that's handled.
   *  Opt-in on purpose: without that handler the connection never completes.
   *  Switch it on in the same change that adds the handler, and only then
   *  treat the app as ready for CALENDAR_APP_FINISH_ONLY (DEPLOYMENT.md). */
  async getCalendarAuthUrl(provider: CalProvider, opts: { finishInApp?: boolean; hint?: string; upgrade?: string; /** to change what's in it, not only to sign in again */ more?: boolean } = {}): Promise<string> {
    if (!supabase) throw new CalendarError("The demo shows example calendars. Sign in to Kanbo to connect your own.");
    const qs = new URLSearchParams({ action: "connect", provider });
    if (opts.finishInApp) qs.set("finish", "app");
    if (isNative()) qs.set("from", "phone");
    // 0061: straight to this account (adding its calendar after its mail)
    if (opts.hint) qs.set("hint", opts.hint);
    // this connected account again, to let Kanbo do more with it: it keeps its place and its chosen calendars
    if (opts.upgrade) qs.set("upgrade", opts.upgrade);
    const b = await callCalendarFn(`?${qs}`);
    if (!b.url) throw new Error((b.error as string) || "Couldn't start the connection.");
    noteMore(opts.more ? opts.upgrade : undefined);
    return b.url as string;
  },

  /** Finish a connection started with finishInApp, as whoever is signed in
   *  here (the server refuses a handshake started by another account).
   *  Throws with the server's message, e.g. an expired link. */
  async finishCalendarConnect(state: string, code: string): Promise<{ provider?: CalProvider; accountEmail?: string; connectionId?: string; replaced?: boolean; canWrite?: boolean }> {
    const b = await callCalendarFn(`?action=finish&state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`);
    return {
      provider: b.provider as CalProvider | undefined, accountEmail: b.accountEmail as string | undefined,
      ...(typeof b.connectionId === "string" ? { connectionId: b.connectionId } : {}),
      // (a server before 0045 keeps one account per provider: the new one replaced the old)
      ...(b.replaced === true ? { replaced: true } : {}),
      // (false: they left the box for it unticked, and Kanbo may only read)
      ...(typeof b.canWrite === "boolean" ? { canWrite: b.canWrite } : {}),
    };
  },

  /** Events in a window from every calendar shown, across all accounts, each tagged with its
   *  account, calendar, name and colour; plus the accounts/calendars that couldn't be read
   *  (one failing never hides the others). Demo: the example accounts' month. Nothing could
   *  be read at all: `missed` is called. */
  async loadExternalEvents(startISO: string, endISO: string, missed?: () => void): Promise<CalendarRead> {
    try { return await store.calendarEvents(startISO, endISO); } catch { missed?.(); return { events: [], warnings: [] }; }
  },
  /** The same, for a page that keeps what it had when they can't be read: it throws then. */
  async calendarEvents(startISO: string, endISO: string): Promise<CalendarRead> {
    if (!supabase) return { events: (await demoCalBook()).read(startISO, endISO), warnings: [], reminds: true };
    const b = await callCalendarFn(`?action=events&start=${encodeURIComponent(startISO)}&end=${encodeURIComponent(endISO)}`);
    return { events: ((Array.isArray(b.events) ? b.events : []) as ExternalEvent[]).map(cleanEvent), warnings: (Array.isArray(b.warnings) ? b.warnings : []) as CalendarWarning[], ...(b.reminds === true ? { reminds: true } : {}) };
  },
  /** Ready to change calendars (src/lib/cal/api.ts says what can be asked): what comes back sends one action, at once. */
  async calendarSender(): Promise<(action: string, body: Record<string, unknown>, leaving?: boolean) => Promise<Record<string, unknown>>> {
    if (!supabase) return async (action, body) => { try { return (await demoCalBook()).act(action, body); } catch (e) { throw new CalendarError(e instanceof Error ? e.message : "Couldn't save that. Please try again.", 400, (e as { reason?: string }).reason ?? "wrong"); } };
    const call = await calendarCaller();
    return (action, body, leaving) => call("", { action, ...body }, leaving);
  },
  /** The demo's accounts let Kanbo change them without a trip to Google. */
  allowDemoCalendar(connectionId: string): boolean {
    const a = supabase ? undefined : demoCalAccounts().find((x) => x.id === connectionId);
    if (a) a.canWrite = true;
    return !!a;
  },

  // merged upcoming events across all connected calendars in a window
  async listExternalEvents(startISO: string, endISO: string): Promise<ExternalEvent[]> {
    return (await store.loadExternalEvents(startISO, endISO)).events;
  },

  /** Disconnect one account by its id. (An id that is a provider name — a server from before
   *  several accounts — disconnects that provider, the old way.) */
  async disconnectCalendar(connectionId: string): Promise<void> {
    if (!supabase) { demoCal = demoCalAccounts().filter((a) => a.id !== connectionId); return; }
    const qs = connectionId === "google" || connectionId === "microsoft"
      ? new URLSearchParams({ action: "disconnect", provider: connectionId })
      : new URLSearchParams({ action: "disconnect", connection: connectionId });
    await callCalendarFn(`?${qs}`);
  },

  async logActivity(input: NewActivity, userId: string): Promise<Activity> {
    // your own actions are born read, so they never count as unread on any device
    const readAt = new Date().toISOString();
    if (!supabase) {
      const a: Activity = { id: newId(), taskId: input.taskId, taskTitle: input.taskTitle, kind: input.kind, detail: input.detail, createdAt: new Date().toISOString(), readAt };
      demoActivity = [a, ...demoActivity];
      return a;
    }
    const uid = await authUid(userId);
    let row: Record<string, unknown> = { user_id: uid, task_id: input.taskId, task_title: input.taskTitle, kind: input.kind, detail: input.detail, read_at: readAt };
    for (let i = 0; i < 3; i++) {
      const { data, error } = await supabase.from("activity").insert(row).select("*").single();
      if (!error) return rowToActivity(data as ActivityRow);
      const stripped = withoutMissingColumn(row, error.message); // read_at arrives in 0023
      if (!stripped) throw error;
      row = stripped;
    }
    throw new Error("logActivity failed");
  },

  /* Real-time multi-tab/device sync. onChange gets each changed row (RLS
     scopes what arrives), or { kind: "resync" } when live events may have
     been missed and everything should be re-read: after the socket drops and
     reconnects (sleep, Wi-Fi change), when the browser comes back online, and
     when the tab returns after more than a minute hidden.
     Returns an unsubscribe fn. No-op in demo mode. */
  subscribeToChanges(onChange: (change?: RealtimeChange) => void): () => void {
    if (!supabase) return () => {};
    const client = supabase;
    // every channel gets a unique topic: the client hands back (and, when one
    // closes, drops) channels by topic, so a reused name could collide with a
    // channel that is still leaving
    const topic = (name: string) => `${name}-${++channelSeq}`;
    let disposed = false;
    let core: RealtimeChannel | null = null;
    let extras: RealtimeChannel | null = null;
    let extrasOff = false;   // the server refused the extra tables (not in the publication)
    let plans: RealtimeChannel | null = null;
    let plansOff = false;    // the server refused task_user_state (0043 not run, or not in the publication)
    let goalsLive: RealtimeChannel | null = null;
    let goalsOff = false;    // the server refused goal_checkins / goal_links (0052 not run)
    let coreUp = false;
    let dropped = false;     // the core channel lost its connection: resync once it's back
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let reopenDelay = 2000;
    let hiddenAt: number | null = typeof document !== "undefined" && document.visibilityState === "hidden" ? Date.now() : null;

    const resync = (reason: "reconnected" | "online" | "visible") => {
      if (disposed) return;
      claimedFor = null; // a rare, deliberate full reload: also pick up any invite accepted meanwhile
      onChange({ kind: "resync", reason });
    };
    const forward = (p: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      if (disposed) return;
      const row = p.new && Object.keys(p.new).length ? p.new as Record<string, unknown> : null;
      const old = p.old && Object.keys(p.old).length ? p.old as Record<string, unknown> : null;
      onChange({ kind: "row", table: p.table, event: p.eventType, row, old });
    };
    const closeExtras = () => { if (extras) { void client.removeChannel(extras); extras = null; } };
    const openExtras = () => {
      if (disposed || extras || extrasOff) return;
      let ch = client.channel(topic("kanbo-changes-extra"));
      for (const table of EXTRA_TABLES) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, forward);
      // the server rolls back every binding on a channel if one table isn't in
      // the publication, then keeps retrying — stop asking for this session
      ch = ch.on("system", {}, (msg: { extension?: string; status?: string; message?: string }) => {
        if (msg?.extension !== "postgres_changes" || msg?.status !== "error" || disposed) return;
        extrasOff = true;
        closeExtras();
        // expected until migration 0042 (which adds them) is live, so it's a
        // console note, not a monitoring error on every page load for every user
        if (!reportedOnce.has("realtime-extras")) {
          reportedOnce.add("realtime-extras");
          console.info("[kanbo] Live updates for team tables are off — the realtime publication doesn't include them yet:", msg.message || "subscription refused");
        }
      });
      extras = ch;
      // otherwise status is ignored: the core channel owns reconnect + resync.
      // If the server closes this one, forget it so the core's next
      // SUBSCRIBED opens a fresh one.
      ch.subscribe((status) => { if (status === "CLOSED" && extras === ch) extras = null; });
    };
    // this person's own plans (0043), on a channel of their own so a missing
    // table can never take live task sync down with it. Only once their plans
    // are on the server; bootstrap calls this again when they load.
    const closePlans = () => { if (plans) { void client.removeChannel(plans); plans = null; } };
    const openPlans = () => {
      const uid = planUser();
      if (disposed || plans || plansOff || !coreUp || !uid || planMode(uid) !== "server") return;
      let ch = client.channel(topic("kanbo-plans"));
      ch = ch.on("postgres_changes", { event: "*", schema: "public", table: PLAN_TABLE, filter: `user_id=eq.${uid}` },
        (p: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
          if (disposed) return;
          const rowNew = p.new && Object.keys(p.new).length ? p.new as Record<string, unknown> : null;
          const rowOld = p.old && Object.keys(p.old).length ? p.old as Record<string, unknown> : null;
          const taskId = rowNew?.task_id ?? rowOld?.task_id;
          if (typeof taskId !== "string") return;
          // our own write coming back changes nothing: only another device's does
          if (applyRemotePlan(taskId, p.eventType === "DELETE" || !rowNew ? null : planRowToState(rowNew, uid))) forward(p);
        });
      ch = ch.on("system", {}, (msg: { extension?: string; status?: string; message?: string }) => {
        if (msg?.extension !== "postgres_changes" || msg?.status !== "error" || disposed) return;
        plansOff = true;
        closePlans();
        if (!reportedOnce.has("realtime-plans")) {
          reportedOnce.add("realtime-plans");
          console.info("[kanbo] Live updates for your plans are off — the realtime publication doesn't include task_user_state yet:", msg.message || "subscription refused");
        }
      });
      plans = ch;
      ch.subscribe((status) => { if (status === "CLOSED" && plans === ch) plans = null; });
    };
    planChannelOpeners.add(openPlans);
    const closeGoals = () => { if (goalsLive) { void client.removeChannel(goalsLive); goalsLive = null; } };
    const openGoals = () => {
      if (disposed || goalsLive || goalsOff) return;
      let ch = client.channel(topic("kanbo-goals"));
      for (const table of GOAL_TABLES) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, forward);
      ch = ch.on("system", {}, (msg: { extension?: string; status?: string; message?: string }) => {
        if (msg?.extension !== "postgres_changes" || msg?.status !== "error" || disposed) return;
        goalsOff = true;
        closeGoals();
        if (!reportedOnce.has("realtime-goals")) {
          reportedOnce.add("realtime-goals");
          console.info("[kanbo] Live updates for goal check-ins are off — the realtime publication doesn't include them yet:", msg.message || "subscription refused");
        }
      });
      goalsLive = ch;
      ch.subscribe((status) => { if (status === "CLOSED" && goalsLive === ch) goalsLive = null; });
    };
    const scheduleReopen = () => {
      if (disposed || reopenTimer !== undefined) return;
      reopenTimer = setTimeout(() => {
        reopenTimer = undefined;
        if (disposed) return;
        core = null; // already closed and detached by the client
        closeExtras();
        closePlans();
        closeGoals();
        openCore();
      }, reopenDelay);
      reopenDelay = Math.min(reopenDelay * 2, 60_000);
    };
    const openCore = () => {
      let ch = client.channel(topic("kanbo-changes"));
      for (const table of CORE_TABLES) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, forward);
      core = ch;
      ch.subscribe((status) => {
        if (disposed || core !== ch) return;
        if (status === "SUBSCRIBED") {
          reopenDelay = 2000;
          coreUp = true;
          if (dropped) { dropped = false; resync("reconnected"); }
          openExtras();
          openPlans();
          openGoals();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          dropped = true; // the client rejoins by itself; catch up when it does
        } else if (status === "CLOSED") {
          dropped = true; // closed by the server, not by us: it won't rejoin on its own
          scheduleReopen();
        }
      });
    };

    const onOnline = () => resync("online");
    const onVisibility = () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (away > RESYNC_AFTER_HIDDEN_MS) resync("visible");
    };
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    openCore();

    return () => {
      disposed = true;
      clearTimeout(reopenTimer);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      if (core) void client.removeChannel(core);
      core = null;
      closeExtras();
      closePlans();
      closeGoals();
      planChannelOpeners.delete(openPlans);
    };
  },

  /* Live comment stream for one task: fires onInsert with each new comment as
     collaborators post them, so the thread updates without a refresh — and,
     if onUpdate is given, with each edited comment (body, reactions). */
  subscribeToTaskComments(taskId: string, onInsert: (c: Comment) => void, onUpdate?: (c: Comment) => void): () => void {
    if (!supabase) return () => {};
    const client = supabase;
    // a unique topic per subscription (the filter, not the name, picks the
    // rows): reopening a task while the last channel is still leaving would
    // otherwise get that dead channel back and miss every new comment
    let channel = client
      .channel(`comments-${taskId}-${++channelSeq}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "comments", filter: `task_id=eq.${taskId}` },
        (payload) => { try { onInsert(rowToComment(payload.new as CommentRow)); } catch { /* malformed row */ } });
    if (onUpdate) {
      channel = channel.on("postgres_changes", { event: "UPDATE", schema: "public", table: "comments", filter: `task_id=eq.${taskId}` },
        (payload) => { try { onUpdate(rowToComment(payload.new as CommentRow)); } catch { /* malformed row */ } });
    }
    channel.subscribe();
    return () => { void client.removeChannel(channel); };
  },

  /* ---------- dependencies (blocked-by) ---------- */
  async addDependency(taskId: string, dependsOn: string): Promise<void> { await writeLink(taskId, dependsOn, true); },
  async removeDependency(taskId: string, dependsOn: string): Promise<void> { await writeLink(taskId, dependsOn, false); },

  async addSubtask(taskId: string, title: string, position: number): Promise<Subtask> {
    if (!supabase) return { id: newId(), title, done: false };
    const item = { id: uuidv4(), title, done: false, position };
    if (offlineQueue.isUnmade(taskId)) {
      offlineQueue.enqueueItem(taskId, item, queueOwner() ?? await authUid(""));
      if (!isOffline()) scheduleFlush();
    } else {
      await insertItemRow(supabase, taskId, item);
      noteLanded({ kind: "item", taskId, item });
    }
    return { id: item.id, title, done: false };
  },

  async setSubtaskDone(subtaskId: string, done: boolean, taskId = ""): Promise<void> {
    if (!supabase) return;
    // (the item itself waits: behind it)
    const its = offlineQueue.all().find((m) => (m.kind === "item" && m.item.id === subtaskId) || (m.kind === "tick" && m.itemId === subtaskId));
    if (its && its.kind !== "create") {
      offlineQueue.enqueueTick(its.taskId, subtaskId, done, queueOwner() ?? await authUid(""));
      if (!isOffline()) scheduleFlush();
      return;
    }
    await writeTick(supabase, subtaskId, done);
    if (taskId) noteLanded({ kind: "tick", taskId, itemId: subtaskId, done });
  },
};
/** `taskId` waits for `dependsOn`, or no longer: behind either of them that isn't made yet, and behind what was last said of the two. */
async function writeLink(taskId: string, dependsOn: string, on: boolean): Promise<void> {
  if (!supabase) return;
  if (offlineQueue.isUnmade(taskId) || offlineQueue.isUnmade(dependsOn) || offlineQueue.waits((m) => m.kind === "link" && m.taskId === taskId && m.dependsOn === dependsOn)) {
    offlineQueue.enqueueLink(taskId, dependsOn, on, queueOwner() ?? await authUid(""));
    if (!isOffline()) scheduleFlush();
    return;
  }
  await writeLinkRow(supabase, taskId, dependsOn, on);
  noteLanded({ kind: "link", taskId, dependsOn, on });
}
