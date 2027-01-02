/* ============================================================
   KANBO — shared domain types
   Mirrors the real Supabase schema + a few forward-looking
   fields: tags, aiScore, aiReason, focusMin, and the
   "Plan my day" scheduling fields (energy, dur, scheduled).
   ============================================================ */
import type { UpdateCadence, UpdateRhythm } from "../../supabase/functions/_shared/updateRhythm.ts";

export type MemberType = "self" | "team" | "external";
export type Status = "todo" | "progress" | "review" | "blocked" | "done";
export type Priority = "low" | "medium" | "high" | "urgent";
export type EnergyKind = "deep" | "create" | "collab" | "admin";

export interface Member {
  id: string;
  name: string;
  email: string;
  type: MemberType;
  color: string;
  pronouns?: string;
  avatarUrl?: string | null;
}

export interface Profile {
  id: string;
  firstName: string;
  lastName: string;
  pronouns: string;
  email: string;
  avatarUrl: string | null;
  approved?: boolean;          // early-access gate (undefined when unknown → treated as allowed)
  suspended?: boolean;         // admin-suspended account → blocked at the gate
  isAdmin?: boolean;           // platform admin flag (profiles.is_admin); the gate lets admins through
  /** notification prefs (profiles.notify_prefs): per-kind toggles, e.g. { assigned: true, mention_email: false },
   *  and since 0048 delivery / digest_time / quiet_hours / timezone (see NotifyPrefs) */
  notifyPrefs?: NotifyPrefs;
  /** 0048 profiles.onboarding: the tour, the "Get set up" checklist, the sample project, gentle-nudge settings */
  onboarding?: OnboardingState;
}

export interface AccessRequest {
  id: string;
  name: string;
  email: string;
  note?: string;
  status: "pending" | "approved" | "declined";
  createdAt: string;
}

export interface Workspace {
  id: string | null;
  name: string;
  kind: "personal" | "team";
  ownerId?: string;
  logoUrl?: string;
  /** 0053 workspaces.update_rhythm: the team's update day (unset: weekly on Friday). Absent before 0053. */
  updateRhythm?: UpdateRhythm | null;
  /** 0057 workspaces.rollout: the rollout checklist (null: nothing planned yet). Absent before 0057. */
  rollout?: RolloutPlan | null;
  /** when it was made (workspaces.created_at; the demo's seed has none: a business going a while) */
  createdAt?: string;
  /** 0058 project access: the switch (off by default), what a new project starts as, and whether
   *  members may make projects private. Absent before 0058. */
  projectAccess?: ProjectAccessSettings | null;
}

/** 0058: who can see a project. Whole workspace (everyone there; guests only if they're on it),
 *  Members only (its people, plus the workspace's owners and admins), Private (its people, plus the owner). */
export type ProjectVisibility = "workspace" | "members" | "private";
/** 0058: someone's role on a project. Guests are commenters at most. */
export type ProjectRole = "editor" | "commenter" | "viewer";
/** 0058 project_members: one person on one project (the project's owner never has a row). */
export interface ProjectMember {
  id: string;
  projectId: string;
  workspaceId: string;
  userId: string;
  role: ProjectRole;
  createdAt?: string;
}
/** 0058 workspaces.project_access* */
export interface ProjectAccessSettings {
  on: boolean;
  defaultVisibility: ProjectVisibility;
  membersMayMakePrivate: boolean;
  changedAt?: string | null;
}

/** 0058's containment rule: a Members only or Private project that still connects to Notion (its syncs
 *  and its tasks with Notion links), which keeps project access from being turned on. `name` and
 *  `visibility` are null for one that's been deleted or has left the workspace. */
export interface NotionBlocker {
  projectId: string;
  name: string | null;
  visibility: ProjectVisibility | null;
  syncs: number;
  linkedTasks: number;
}

/** 0057: a workspace's rollout plan. Each part is optional; the champion and the pilot group are
 *  the workspace's owners, admins and members (user ids). */
export interface RolloutPlan {
  champion?: string | null;
  pilot?: string[];
  /** "YYYY-MM-DD" */
  goLive?: string | null;
}

export type Role = "owner" | "admin" | "member" | "guest";
export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  userId: string | null;
  /** their account's address once they've joined; until then the one they're invited at */
  email: string;
  /** the address the invitation went to, when they joined with an account of another one (0066) */
  invitedEmail?: string;
  name: string;
  role: Role;
  status: "invited" | "active";
  title?: string;          // free-text position e.g. "Co-founder" (per workspace)
  /** 0057: when they joined (an invite claimed); null for people who joined before it was recorded. Absent before 0057. */
  joinedAt?: string | null;
  /** an invite's: when it was sent (workspace_members.created_at) */
  invitedAt?: string;
}

export type Recurrence = "none" | "daily" | "weekdays" | "weekly" | "biweekly" | "monthly";

export type Plan = "personal" | "team";
export type SubStatus = "trialing" | "active" | "past_due" | "canceled";

export interface Subscription {
  plan: Plan | null;
  status: SubStatus;
  trialEndsAt: string;          // ISO
  currentPeriodEnd?: string | null;
  seats: number;
}

export interface Project {
  id: string;
  name: string;
  emoji: string;
  color: string;
  workspaceId: string | null;
  description?: string;
  status?: string;
  ownerId?: string | null;       // exactly one owner (defaults to creator)
  contributorIds?: string[];     // additional people working on the project
  archivedAt?: string | null;    // soft-archive: hidden but kept + restorable
  /** 0048 projects.board_settings: the board's WIP limits and "show project covers" (writers set it) */
  boardSettings?: BoardSettings;
  /** 0053 projects.update_rhythm: its own update day, "Never" included (unset: the workspace's) */
  updateRhythm?: UpdateRhythm | null;
  /** 0058 projects.visibility (absent before 0058: Whole workspace) */
  visibility?: ProjectVisibility;
}

export interface TagDef {
  label: string;
  color: string;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  projectId: string;
  assigneeId: string;
  /** when set, this task is a sub-task of the task with this id (Asana-style) */
  parentId?: string;
  tags: string[];
  dependencies: string[];
  /** legacy lightweight checklist items (pre sub-tasks-as-tasks); still shown */
  subtasks: Subtask[];
  focusMin: number;
  comments: number;
  aiScore: number;
  aiReason?: string;
  dueDate?: string;
  dueTime?: string;
  startDate?: string;
  originalDueDate?: string;
  completedAt?: string;
  archivedAt?: string;
  createdAt?: string;          // row creation time (for staleness surfacing)
  isMilestone?: boolean;
  /* "Plan my day" fields */
  energy?: EnergyKind;
  dur?: number;
  scheduled?: number | null;
  planToday?: boolean;
  /* collaboration + recurrence */
  workspaceId?: string | null;
  recurrence?: Recurrence;
  /* manual board ordering — fractional index; lower sorts first within a column */
  position?: number;
  /* Asana-parity wave */
  followers?: string[];            // user ids following this task
  collaborators?: string[];        // extra assignees beyond the owner
  reactions?: Record<string, string[]>; // emoji -> user ids
  sectionId?: string;              // section within its project
  mySectionId?: string;            // personal section in My Tasks
  custom?: Record<string, CustomValue>; // custom field values, keyed by field def id
  effortHours?: number;            // estimate for workload planning
  loggedHours?: number;            // actual time logged
  createdBy?: string;              // tasks.user_id (the creator); mapped by rowToTask
  /** 0048 tasks.cover_attachment_id: one of the task's own image files, shown as its board-card cover */
  coverAttachmentId?: string | null;
  /** 0049 tasks.slack_permalink: the Slack message the task was made from (the Kanbo Slack app); read-only in the app */
  slackPermalink?: string | null;
}

export type CustomValue = string | number | boolean | string[] | null;
export type CustomFieldType = "text" | "number" | "dropdown" | "multiselect" | "currency" | "date" | "people" | "checkbox";
export interface CustomFieldDef {
  id: string;
  projectId: string;
  workspaceId?: string | null;
  name: string;
  type: CustomFieldType;
  options: string[];   // choices for dropdown
  position?: number;
}
export interface Section {
  id: string;
  projectId: string;
  workspaceId?: string | null;
  name: string;
  position?: number;
}
export interface SavedSearch {
  id: string;
  name: string;
  query: Record<string, unknown>;
}
export type GoalStatus = "on_track" | "at_risk" | "off_track" | "done";
/** 0052: higher or lower is better (cut churn from 8% to 5% is "lower") */
export type GoalDirection = "higher" | "lower";
export type GoalKind = "objective" | "key_result" | "metric";
/** 0052: who reads a team goal: everyone in it, or owners, admins and the goal's own people */
export type GoalVisibility = "everyone" | "leadership";
/** how the pace line runs from start to due: evenly, slow then fast, or not at all */
export type GoalPaceMode = "linear" | "backloaded" | "off";
export interface Goal {
  id: string;
  name: string;
  description?: string;
  target?: number;
  current?: number;
  unit?: string;
  due?: string;
  status: GoalStatus;
  workspaceId?: string | null;
  position?: number;
  parentId?: string;   // sub-goal of another goal
  projectId?: string;  // linked project (its % is the goal's)
  /** goals.created_at: where the pace line starts when there's no period */
  createdAt?: string;
  /* ---- 0052 (absent until it's run) ---- */
  /** who owns it; null once their account is deleted (an owner or admin gives it a new one) */
  ownerId?: string | null;
  /** the people helping, who may edit it too */
  contributors?: string[];
  /** "2027-Q1", "2027-H2", "2027-FY" or "custom" (with periodStart / periodEnd) */
  period?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  /** where the number started (the % runs from here to the target) */
  startValue?: number | null;
  direction?: GoalDirection;
  /** the owner's confidence, 1 (low) to 5 (high), from the latest check-in */
  confidence?: number | null;
  kind?: GoalKind;
  visibility?: GoalVisibility;
  archivedAt?: string | null;
  icon?: string | null;
  color?: string | null;
  pace?: GoalPaceMode;
  /** how much it counts in its parent's roll-up (1 when unset) */
  weight?: number | null;
}
/** The fields a goal's write may change (0052's only once it's run). */
export type GoalPatch = Partial<Pick<Goal, "name" | "description" | "target" | "current" | "unit" | "due" | "status" | "parentId" | "projectId"
  | "ownerId" | "contributors" | "period" | "periodStart" | "periodEnd" | "startValue" | "direction" | "confidence" | "kind" | "visibility"
  | "archivedAt" | "icon" | "color" | "pace" | "weight">>;
/** 0052: one number (and how sure you are) posted against a goal */
export interface GoalCheckin {
  id: string;
  goalId: string;
  workspaceId?: string | null;
  /** who posted it; null once their account is deleted ("Former member") */
  authorId: string | null;
  value: number;
  confidence?: number | null;
  note?: string;
  createdAt: string;
  /** the goal's value just before it (the server's): taking back the only check-in puts it back */
  prevValue?: number | null;
}
/** 0052's check-ins and links, loaded beside the goals. Null in a bootstrap means the
 *  tables aren't there yet (owners, quarters and check-ins are not switched on). */
export interface GoalExtras { checkins: GoalCheckin[]; links: GoalLink[] }
export type GoalLinkKind = "project" | "task" | "view";
/** 0052: work a goal is linked to (always in the goal's own workspace) */
export interface GoalLink {
  id: string;
  goalId: string;
  workspaceId?: string | null;
  kind: GoalLinkKind;
  targetId: string;
  createdAt?: string;
}
export interface Portfolio {
  id: string;
  name: string;
  projectIds: string[];
  workspaceId?: string | null;
  /* 0054 portfolio pages: who runs it, what it's for, when it lands, who follows it, and its look */
  ownerId?: string | null;
  description?: string | null;
  /** "YYYY-MM-DD" */
  targetDate?: string | null;
  followerIds?: string[];
  color?: string | null;
  emoji?: string | null;
}
/** 0054 portfolio_updates: a portfolio-level update its owner posts (Kanbo drafts it from its projects' latest). */
export interface PortfolioUpdate {
  id: string;
  portfolioId: string;
  workspaceId?: string | null;
  /** null once the author's account is deleted ("Former member") */
  authorId: string | null;
  summary: string;
  status: StatusKind;
  sections?: UpdateSections;
  createdAt: string;
  editedAt?: string | null;
}
export type AutomationActionType = "set_priority" | "set_assignee" | "set_section" | "add_tag";
export interface AutomationAction { type: AutomationActionType; value: string }
export interface AutomationRule {
  id: string;
  projectId: string;
  workspaceId?: string | null;
  name: string;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  enabled: boolean;
}
export type AutomationTrigger = "task_created" | "status_changed" | "task_completed";
export type FormFieldKey = "description" | "priority" | "dueDate" | "assignee";
export interface FormDef {
  id: string;
  projectId: string;
  workspaceId?: string | null;
  name: string;
  description?: string;
  fields: FormFieldKey[];
  /** 0043: the form's public link token (server-generated; null until the link is first switched on) */
  publicToken?: string | null;
  /** 0043: "Anyone with the link can submit" */
  publicEnabled?: boolean;
}
/** "on_hold" (0053): a paused project, posted as an update so it stays paused when the next one comes in */
export type StatusKind = "on_track" | "at_risk" | "off_track" | "on_hold";
export interface StatusUpdate {
  id: string;
  projectId: string;
  summary: string;
  status: StatusKind;
  createdAt: string;
  workspaceId?: string | null;
  /** who posted it; null once their account is deleted (shown as "Former member") */
  authorId?: string | null;
  /** 0053: an At risk or Off track update's "Plan to recover" */
  recoveryPlan?: string | null;
  /** 0053: the new target date it gives ("YYYY-MM-DD") */
  targetDate?: string | null;
  /** 0054: set when its author changed what it says (shown as "edited") */
  editedAt?: string | null;
  /** 0054: optional Highlights / Risks / Asks / Next */
  sections?: UpdateSections;
  /** 0054: the people its Asks name (they get "Needs your reply") */
  askUserIds?: string[];
}

/** 0054: an update's optional sections, so roll-ups read the same way. */
export interface UpdateSections { highlights?: string; risks?: string; asks?: string; next?: string }

/** 0054 status_update_comments: a reply on a project update (anyone who reads it, guests too). */
export interface UpdateComment {
  id: string;
  updateId: string;
  /** null once the author's account is deleted */
  authorId: string | null;
  authorName: string;
  body: string;
  mentions?: string[];
  createdAt: string;
  editedAt?: string | null;
}

/** 0053 update_asks: a leader asked a project's owner for an update (read by the two of them). */
export interface UpdateAsk {
  id: string;
  projectId: string;
  workspaceId: string;
  askedBy: string;
  ownerId: string;
  createdAt: string;
}

export type { UpdateCadence, UpdateRhythm };

export interface Comment {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  mentions?: string[];
  /* emoji -> list of user ids who reacted with it */
  reactions?: Record<string, string[]>;
  parentId?: string;   // set when this comment is a reply to another
  /** written without a connection: it's on this device only, until it's sent */
  waiting?: boolean;
  /** one that waits and was turned down by the server: kept here with its words until it's deleted or tried again */
  refused?: boolean;
}

export interface Attachment {
  id: string;
  taskId: string;
  name: string;
  size: number;
  mime: string;
  path: string;
  url?: string;
  createdAt: string;
  /** The file's current owner (attachments.user_id): the uploader, or the
   *  task's owner once the uploader's account is deleted. */
  userId?: string;
}

/** "integration": a notice about one of your integrations, with no task (0046: a webhook switched off after 20 failures)
 *  "approval": an approval request for you, or a decision on yours (0047; meta says which)
 *  "doc_mention": someone @mentioned you in a project doc (0047; no task — meta.docId / meta.projectId)
 *  "kudos": someone thanked you for a finished task (0048; detail = their name; meta.kudosId / emoji / note)
 *  "update": a project update was posted, edited to ask you something, or replied to; or a portfolio update was posted
 *    (0054; no task — meta.statusUpdateId / projectId, or meta.portfolioId; detail = who)
 *  "email" … "email_dropped": Email in Kanbo (0060): a reply by email on a task (detail = who), an email waiting on a
 *    task (detail = its sender's address), your emailed reply to confirm, an email of yours that couldn't be sent
 *    (detail = to whom; meta.failure), and an email to Kanbo that wasn't added (detail = meta.reason; maybe no task)
 *  "report": something was reported in a workspace you run (0064; no task — meta.workspaceId; the title says what, detail why)
 *  "booking": somebody booked, moved or cancelled a time with one of your booking links (0070; no task — detail says it whole, the title is the link's) */
export type ActivityKind = "created" | "status" | "completed" | "reopened" | "comment" | "deleted" | "assigned" | "mention" | "integration" | "approval" | "doc_mention" | "kudos" | "update" | "meeting"
  | "email" | "email_held" | "email_reply_held" | "email_failed" | "email_dropped" | "report" | "booking";

/** activity.meta (0047): what an Inbox item points at beyond its task. Parsed by lib/activityMeta. */
export interface ActivityMeta {
  /** approval items */
  approvalId?: string;
  /** approval items: what happened ("requested" → you're asked; a decision → on your request) */
  event?: ApprovalEvent;
  /** approval items: the request's status after the event */
  status?: ApprovalStatus;
  rule?: ApprovalRule;
  /** approval decisions: the reviewer's comment (first 280 characters) */
  comment?: string | null;
  /** doc mentions */
  docId?: string;
  projectId?: string;
  /** kudos (0048) */
  kudosId?: string;
  emoji?: string;
  note?: string | null;
  /** project updates (0054): which update, what happened, its call, and whether it asks something of you */
  statusUpdateId?: string;
  updateEvent?: "posted" | "asked" | "comment" | "portfolio";
  updateStatus?: StatusKind;
  ask?: boolean;
  commentId?: string;
  /** portfolio updates (0054) */
  portfolioId?: string;
  portfolioUpdateId?: string;
  /** meeting recaps (0056): which meeting, its business and kind, and what it left (docId / projectId: its notes doc) */
  meetingId?: string;
  workspaceId?: string;
  meetingPreset?: "team" | "leadership";
  decisions?: number;
  actions?: number;
  /** Email in Kanbo (0060): which message (task_emails.id) and conversation, who it was from, and why an email
   *  wasn't added (email_dropped) or couldn't be sent or delivered (email_failed) */
  emailMessageId?: string;
  conversationId?: string;
  from?: string;
  reason?: "not_your_address" | "unconfirmed" | "cant_see_task" | "cant_comment" | "old_address" | "too_many" | "empty" | "place_unavailable";
  failure?: "send_failed" | "stuck" | "bounced" | "complained";
  /** a booking (0070): what happened, when it is (the moment, so that it's read in your own zone), who, and what they wrote */
  booking?: { event: "booked" | "moved" | "cancelled" | "wants" | "trying" | "repeats" | "kept"; at: string; who: string; why?: string };
}

export interface Activity {
  id: string;
  taskId: string | null;
  taskTitle: string;
  kind: ActivityKind;
  detail: string;
  createdAt: string;
  readAt?: string;
  /** 0047: approval / doc-mention details (absent on older rows) */
  meta?: ActivityMeta;
}

/** One row of the workspace's change history (task_events): who moved which
 *  field of which task, from what to what. Feeds Pulse and Radar. */
export interface WorkspaceEvent {
  id: string;
  taskId: string;
  actorId: string | null;
  actorName: string;
  field: "status" | "assignee" | "due" | "priority" | string;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

/** Someone in a calendar meeting (the calendar function's attendees): teammates show as faces. */
export interface EventPerson {
  email: string; name: string; organizer?: true; declined?: true;
  /** their answer, once the calendar function sends it: asked = hasn't said */
  rsvp?: EventAnswer;
  optional?: true;
  /** whoever's calendar this is */
  self?: true;
  /** what they wrote with their answer */
  note?: string;
}
export type EventAnswer = "yes" | "no" | "maybe" | "asked";

export interface CalEvent {
  id: string;
  title: string;
  start: number;
  end: number;
  kind: "meeting" | "break";
  with?: string[];
  /** who's in it, from the connected calendar (organiser first) */
  attendees?: EventPerson[];
  /** the connected calendar it came from: its colour (a thin left edge) and name */
  color?: string;
  calendarName?: string;
  /** time you've planned in another of your workspaces (busy here): which one, and the task */
  elsewhere?: { workspaceId: string | null; name: string; taskId: string };
}

/* external calendar integration (Google / Microsoft): several accounts per
   person, and a choice of calendars inside each one (0045) */
export type CalProvider = "google" | "microsoft";

/** One calendar inside a connected account. */
export interface ExtCalendar {
  id: string;
  name: string;
  /** "#rrggbb" from the server; the app re-tones it per theme */
  color: string;
  /** the account's main calendar */
  primary: boolean;
  /** owner · writer · reader · freeBusyReader */
  accessRole?: string;
  /** shown in Kanbo (on an account's calendar list) */
  selected?: boolean;
  /** events may be added, moved and changed in it (the person may, and the account has let Kanbo) */
  canWrite?: boolean;
}

/** A connected calendar account. Never carries tokens: those stay on the server. */
export interface CalendarConnection {
  /** the connection's id (on a server from before several accounts: its provider) */
  id: string;
  provider: CalProvider;
  accountEmail: string;
  /** the calendars Kanbo shows from this account; null = just its primary calendar */
  selectedCalendars: ExtCalendar[] | null;
  createdAt?: string;
  /** the server can list and choose this account's calendars (and add more accounts of a kind) */
  canChoose?: boolean;
  /** the account has let Kanbo add, move and change events. false: it can be asked to. Absent: a server that only reads */
  canWrite?: boolean;
}

export interface ExternalEvent {
  id: string;
  title: string;
  start: string;   // ISO datetime (or date for all-day)
  end: string;
  allDay: boolean;
  provider: string;
  /** where it came from (absent from a server that predates several accounts) */
  connectionId?: string;
  calendarId?: string;
  calendarName?: string;
  color?: string;
  /** the other calendars shown that it's in too ("<connection>|<calendar>"): it comes once */
  also?: string[];
  /** who's in it (organiser first; rooms left out). Absent from a calendar function before faces. */
  attendees?: EventPerson[];
  /** to join it by video (https), and false: declined, or no meeting at all. For the phone app's reminder (lib/beforeMeeting.ts); absent from a calendar function before that */
  joinUrl?: string;
  remind?: false;

  /* ---- from here on: only from a calendar function that can write (Calendar, src/lib/cal) ---- */
  /** the provider's own id of this one (what a change names), the series it belongs to, and its version */
  ref?: string; series?: string; etag?: string;
  /** (only ever an answer) this is the series itself, and none of its days: never shown as one */
  whole?: true;
  location?: string;
  /** as the provider keeps it: HTML from both. Cleaned before it's shown, always */
  description?: string;
  /** opens it in Google Calendar or Outlook */
  link?: string;
  /** the meeting's own link: Meet, Teams, or a Zoom (and the like) found in the place or the description */
  join?: { url: string; name: string };
  /** your own answer. Absent: nobody asked you (it's yours, or has no guests) */
  mine?: EventAnswer;
  tentative?: true;
  /** it leaves you free */
  free?: true;
  privacy?: "public" | "private";
  kind?: "focus" | "away" | "birthday" | "place";
  /** it may be changed here; guests may be added to it */
  canEdit?: boolean; canInvite?: boolean;
  /** minutes before; null = the calendar's own */
  reminders?: number[] | null;
  /** the zone it was made in */
  tz?: string;
  /** how it repeats, as an RRULE (only on an event asked for by itself) */
  repeat?: string | null;
  /** its own colour, where it has one: `color` is this then, and this says so */
  ownColor?: true;
  /** a day of a series that stands at another time than the series has for it */
  moved?: true;
}

/** One account or calendar the last sync couldn't read (the rest still came through). */
export interface CalendarWarning {
  connectionId: string;
  provider: string;
  accountEmail: string;
  calendarId?: string;
  calendarName?: string;
  /** reconnect: the account's access was withdrawn; the others are usually passing */
  reason: "reconnect" | "unavailable" | "timeout";
  /** it was read, and has more in these days than could be fetched */
  cut?: true;
}
/** What the calendars had in them when they were read. `reminds`: the server has said which of the events are to be reminded of (an older one can't). */
export interface CalendarRead { events: ExternalEvent[]; warnings: CalendarWarning[]; reminds?: true }

export interface StatusMeta {
  label: string;
  color: string;
}

export interface PriorityMeta {
  label: string;
  color: string;
  rank: number;
}

export interface EnergyMeta {
  label: string;
  color: string;
  icon: IconName;
}

/* Forward declaration — concrete union lives in primitives/Icon.tsx */
export type IconName =
  | "home" | "inbox" | "tasks" | "calendar" | "users" | "chart" | "plus"
  | "search" | "bell" | "logout" | "chevronDown" | "chevronUp" | "chevronRight" | "chevronLeft"
  | "list" | "board" | "timeline" | "flag" | "lock" | "clock" | "sparkles"
  | "play" | "pause" | "x" | "more" | "arrowUpRight" | "target" | "briefcase"
  | "user" | "sun" | "moon" | "command" | "filter" | "sort" | "link" | "zap"
  | "trendingUp" | "check" | "message" | "folder" | "dot" | "settings" | "circle"
  | "grid" | "arrowRight" | "arrowLeft" | "refresh" | "calendarPlus" | "layers" | "trash" | "menu" | "archive"
  | "pulse" | "radar" | "projects" | "kanbo" | "undo" | "keyboard" | "copy" | "send" | "share" | "sliders" | "hourglass" | "sunset" | "notes"
  | "palette" | "eye" | "alert" | "coffee" | "mail" | "star" | "paperclip" | "reply" | "pen" | "branch" | "phone" | "megaphone" | "camera" | "card"
  | "video" | "mapPin" | "globe" | "repeat" | "eyeOff" | "panelLeft" | "panelRight";

/* ============================================================
   0043 — integrations, push, public request forms, plans that follow you.
   Contracts shared by the feature packages (see docs in
   docs/integrations/*.md). Everything here degrades gracefully: a
   feature whose migration / function / secret isn't set up yet hides
   itself or explains why, never crashes.
   ============================================================ */

/* ---------- plans that follow you (public.task_user_state) ---------- */

/** One person's own plan on one task. A missing field (or null) means "not
 *  set": fall back (see lib/planOverlay withOverlay for the precedence). */
export interface TaskUserState {
  taskId: string;
  userId: string;
  /** minutes from midnight: the slot on the plan canvas (Task.scheduled) */
  scheduled?: number | null;
  /** on the person's day (Task.planToday) */
  planToday?: boolean | null;
  /** YYYY-MM-DD: the local day `scheduled` / `planToday` are for (a plan from an earlier day is stale) */
  planDay?: string | null;
  /** their My-tasks section (Task.mySectionId) */
  mySectionId?: string | null;
  /** Kanbo's ranking for them (Task.aiScore / aiReason) */
  aiScore?: number | null;
  aiReason?: string | null;
  /** ISO timestamp, server-set */
  updatedAt?: string;
}
/** The writable part of a TaskUserState (an upsert patch: absent keys are left alone). */
export type TaskUserStatePatch = Partial<Pick<TaskUserState, "scheduled" | "planToday" | "planDay" | "mySectionId" | "aiScore" | "aiReason">>;

/* ---------- web push (public.push_subscriptions) ---------- */

export interface PushSubscriptionRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
  createdAt: string;
  lastOkAt?: string | null;
}
/** Notification kinds that can push. Pref keys reuse notify_prefs with a
 *  "_push" suffix ("assigned_push"…); unset = ON, like every other pref. */
export type PushKind = "assigned" | "mention" | "comment" | "approval" | "kudos" | "due" | "update";
/** Whether push can be offered on this device:
 *  unsupported (no service worker / PushManager / Notification), unconfigured
 *  (no VITE_VAPID_PUBLIC_KEY, or demo mode), denied (the browser blocked it),
 *  ready (can be switched on, or already is). */
export type PushAvailability = "unsupported" | "unconfigured" | "denied" | "ready";

/* ---------- Slack (public.workspace_integrations via slack_status()) ---------- */

/** What anyone in the workspace may know about its Slack connection (never the URL). */
export interface SlackStatus {
  connected: boolean;
  channelLabel: string | null;
  /** daily stand-up auto-post is on (only ever true while connected) */
  autopost: boolean;
  /** "HH:MM", Europe/London */
  autopostTime: string | null;
  /** owner/admin: may connect, disconnect, test and set auto-post */
  canManage: boolean;
  /** owner/admin/member: may post stand-ups, status updates and risks (guests can't) */
  canPost: boolean;
  updatedAt: string | null;
}
export type SlackPostKind = "standup" | "status" | "risks";
/** private_project (0058): a Members only or Private project is never posted to the team channel */
export type SlackFailure = "not_connected" | "not_allowed" | "rate_limited" | "slack_rejected" | "invalid" | "unavailable" | "network" | "private_project";
export type SlackPostResult = { ok: true } | { ok: false; reason: SlackFailure; message: string; retryAfter?: number };

/* ---------- calendar feed (public.calendar_feed_tokens) ---------- */

export interface CalendarFeed {
  /** the unguessable token in the feed URL (64 hex characters) */
  token: string;
  includeDue: boolean;
  createdAt?: string;
}

/* ---------- public request forms (forms.public_token / public_enabled) ---------- */

/** The fields a public form may ask for. "assignee" is never public (it would
 *  list the team's names to strangers). Title, name and email are always asked. */
export type PublicFormFieldKey = "description" | "priority" | "dueDate";
/** What GET public-form?t=<token> returns: everything the public page shows, nothing more. */
export interface PublicFormSchema {
  name: string;
  /** the form's description, shown as the intro */
  intro?: string;
  /** the project's identity (render with projectIdentity({ id: token, ...project })) */
  project: { name: string; emoji: string; color: string };
  /** the team's name and logo, when it has them */
  workspace?: { name: string; logoUrl?: string | null } | null;
  fields: PublicFormFieldKey[];
}
export interface PublicFormSubmission {
  title: string;
  name: string;
  email: string;
  description?: string;
  priority?: Priority;
  dueDate?: string;
  /** honeypot: a hidden field people never fill in; anything here is a bot */
  website?: string;
}
export type PublicFormFailure = "disabled" | "not_found" | "rate_limited" | "invalid" | "unavailable" | "network";
export type PublicFormLoad = { ok: true; form: PublicFormSchema } | { ok: false; reason: PublicFormFailure; message: string; retryAfter?: number };
export type PublicFormResult = { ok: true; reference: string } | { ok: false; reason: PublicFormFailure; message: string; retryAfter?: number };

/* ---------- team (workspace) templates ---------- */

/** A starter task in a team template. Due dates are relative to the day the template is used. */
export interface TemplateTask {
  title: string;
  /** one of its project's `sections` */
  section?: string;
  priority?: Priority;
  /** days from the day the template is used (0 = that day) */
  dueInDays?: number;
  /** estimate for workload planning (Task.effortHours) */
  effortHours?: number;
  /** focus block length in minutes (Task.focusMin / dur); defaults to 30 */
  focusMin?: number;
  description?: string;
  recurrence?: Recurrence;
  /** business packs: days from its project's anchor day instead (−90 = 90 days before opening, 0 = the day itself) */
  fromAnchor?: number;
  /** a key date (Task.isMilestone): it keeps its own day, a weekend included */
  milestone?: boolean;
  /** business packs: due on this day of the month (the next one from the day it's used: "by the 10th") */
  dayOfMonth?: number;
  /** business packs: a routine the team picks up (opening checks, say): nobody's yet, in a team workspace */
  forTeam?: boolean;
}
/** A request form; `poster` (business packs) is the wording of its printable QR poster. */
export interface TemplateForm { name: string; description?: string; fields: FormFieldKey[]; poster?: { headline: string; line?: string } }
/** The day a project's plan counts back from ("Opening day"), picked when the pack is used. */
export interface TemplateAnchor {
  label: string;
  /** where the date starts out: this many days from today */
  defaultInDays: number;
}
/** A starter doc: one of the doc templates (lib/docBlocks docTemplate) under its own title, or written out in Markdown. */
export interface TemplateDoc {
  title: string;
  icon?: string;
  from?: DocTemplateId;
  /** a meeting doc's agenda */
  agenda?: string[];
  markdown?: string;
}
/** An automation rule; a "set_section" action's value is a section NAME, resolved to its id when applied. */
export interface TemplateRule { name: string; trigger: AutomationTrigger; actions: AutomationAction[] }
export interface TemplateProject {
  /** stable within its template ("campaigns") */
  key: string;
  name: string;
  emoji: string;
  /** a lib/projectIdentity SpectrumKey ("jade"); stored as spectrumColor(hue) */
  hue: import("../lib/projectIdentity").SpectrumKey;
  description?: string;
  sections: string[];
  tasks: TemplateTask[];
  form?: TemplateForm;
  rule?: TemplateRule;
  /** business packs: its plan counts back from this day */
  anchor?: TemplateAnchor;
  /** business packs: its starter docs (SOPs, meeting notes) */
  docs?: TemplateDoc[];
}
/** A starter key result (Goals 2.0). A number it doesn't give starts empty. */
export interface TemplateKeyResult {
  name: string;
  /** an emoji (Goals 2.0) */
  icon?: string;
  unit?: string;
  target?: number;
  /** where the number starts (lower is better needs one) */
  start?: number;
  direction?: GoalDirection;
  /** projects that serve it (Goals 2.0 links; left off before 0052). A key result's default to its goal's. */
  links?: string[];
}
/** A starter goal: owned by whoever uses the pack, for the quarter they pick (or that whole year). */
export interface TemplateGoal extends TemplateKeyResult {
  /** stable within its pack */
  key: string;
  description?: string;
  span?: "quarter" | "year";
  /** its % is this project's (Goal.projectId) */
  project?: string;
  keyResults?: TemplateKeyResult[];
}
export interface TemplatePortfolio {
  key: string;
  name: string;
  description?: string;
  emoji?: string;
  hue?: import("../lib/projectIdentity").SpectrumKey;
  /** its projects' keys */
  projects: string[];
}
/** A holding company's businesses (named when the pack is used): a project and a portfolio for
 *  each, "{business}" in their words being its name. */
export interface TemplatePerBusiness {
  project: TemplateProject;
  portfolio: Omit<TemplatePortfolio, "key" | "projects">;
}
export interface WorkspaceTemplate {
  id: string;
  name: string;
  /** one sentence for the gallery card */
  summary: string;
  emoji: string;
  hue: import("../lib/projectIdentity").SpectrumKey;
  projects: TemplateProject[];
  /* ---- business packs (src/packs): everything below is theirs ---- */
  /** who it's for ("Studios and small fitness groups") */
  audience?: string;
  goals?: TemplateGoal[];
  portfolios?: TemplatePortfolio[];
  /** the workspace's update day (0053) */
  updateRhythm?: UpdateRhythm;
  perBusiness?: TemplatePerBusiness;
}
/** A template made concrete for a day (buildWorkspaceFromTemplate): real dates and colours, no ids yet. */
export interface PlannedTask {
  title: string;
  description: string;
  priority: Priority;
  section?: string;
  /** YYYY-MM-DD */
  dueDate?: string;
  effortHours?: number;
  focusMin: number;
  recurrence: Recurrence;
  milestone?: boolean;
  /** left for the team (unassigned in a team workspace) */
  forTeam?: boolean;
}
export interface PlannedProject {
  key: string;
  name: string;
  emoji: string;
  /** the string to store as Project.color: spectrumColor(hue) */
  color: string;
  description?: string;
  sections: string[];
  tasks: PlannedTask[];
  form?: TemplateForm;
  rule?: TemplateRule;
}
export interface WorkspacePlan {
  templateId: string;
  name: string;
  projects: PlannedProject[];
}

/* ============================================================
   0046 — public API keys, signed webhooks, Notion.
   Contracts shared by packages a1 (API + Settings › Developers),
   a2 (webhooks) and a3 (Notion). Database: 0046_api_webhooks_notion.sql.
   The definer functions answer snake_case JSON; lib/apiKeys, lib/webhooks
   and lib/notion parse it into these camelCase shapes. Every feature hides
   itself or explains why until its migration / function is live.
   ============================================================ */

/* ---------- API keys (public.api_keys; create/list/revoke_api_key) ---------- */

/** "read" keys (kanbo_pk_…) can only make GET requests; "write" keys (kanbo_sk_…) can change data. */
export type ApiKeyAccess = "read" | "write";
export type ApiKeyStatus = "active" | "revoked" | "expired";
export interface ApiKey {
  id: string;
  name: string;
  /** the first 13 characters, e.g. "kanbo_sk_Ab3x" — the full key is never stored */
  prefix: string;
  access: ApiKeyAccess;
  /** null = a personal key (acts as you everywhere you can act); else a team key limited to that workspace */
  workspaceId: string | null;
  workspaceName: string | null;
  /** whose key it is: requests act as this person */
  userId: string;
  createdByName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  status: ApiKeyStatus;
  /** may the signed-in person revoke it (their own key, or owner/admin of its workspace) */
  canRevoke: boolean;
}
/** create_api_key()'s answer: the only time the full key exists outside the caller's clipboard. */
export interface CreatedApiKey extends ApiKey {
  /** "kanbo_sk_…" / "kanbo_pk_…" — show once, with a copy button and a warning */
  key: string;
}
export interface NewApiKeyInput {
  name: string;
  /** null = personal; a workspace id = team key (owners/admins only) */
  workspaceId: string | null;
  access: ApiKeyAccess;
  /** ISO timestamp, at least an hour and at most five years ahead; null = never */
  expiresAt: string | null;
}
export type ApiKeyFailure = "not_allowed" | "too_many" | "invalid" | "not_found" | "unavailable" | "network" | "error";

/* ---------- webhooks (public.webhooks / webhook_deliveries; *_webhook functions) ---------- */

export type WebhookEvent =
  | "task.created" | "task.updated" | "task.completed" | "task.deleted"
  | "comment.created" | "project.created" | "project.updated" | "member.joined"
  | "approval.requested" | "approval.decided"
  | "kudos.given"
  | "status_update.posted";
/** what a delivery carried: an event, or a test ping */
export type WebhookDeliveryEvent = WebhookEvent | "ping";
export interface Webhook {
  id: string;
  /** null = personal (your personal tasks and projects) */
  workspaceId: string | null;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  active: boolean;
  createdBy: string;
  createdByName: string | null;
  /** failed attempts in a row (20 switches it off) */
  failureCount: number;
  lastStatus: number | null;
  lastError: string | null;
  lastDeliveryAt: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
  /** creator (while a writer) or a workspace owner/admin */
  canManage: boolean;
}
/** create_webhook()'s answer: the signing secret, shown once. */
export interface CreatedWebhook extends Webhook {
  /** "whsec_…" */
  secret: string;
}
export interface NewWebhookInput {
  workspaceId: string | null;
  url: string;
  events: WebhookEvent[];
  description?: string | null;
}
/** update_webhook(): only the fields given change; description "" clears it */
export interface WebhookPatch {
  url?: string;
  events?: WebhookEvent[];
  active?: boolean;
  description?: string | null;
}
export type WebhookDeliveryState = "pending" | "delivered" | "failed";
export interface WebhookDelivery {
  id: string;
  webhookId: string;
  outboxId: number;
  event: WebhookDeliveryEvent;
  state: WebhookDeliveryState;
  /** attempts made so far */
  attempt: number;
  /** the endpoint's HTTP status (0 / null: no answer — timeout, DNS, refused) */
  statusCode: number | null;
  error: string | null;
  /** how long the endpoint took to answer */
  durationMs: number | null;
  /** pending: when the next try is due */
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export type WebhookFailure = "not_allowed" | "invalid_url" | "invalid_events" | "too_many" | "too_many_tests" | "not_found" | "unavailable" | "network" | "error";

/* ---------- Notion (workspace_integrations.notion_*, notion_syncs, notion_links, notion_page_cache) ---------- */

export type { NotionFieldMapping } from "../../supabase/functions/_shared/notion.ts";

/** notion_status(): what anyone in the workspace may know (never the token). */
export interface NotionStatus {
  connected: boolean;
  /** the Notion workspace's name, from the token check */
  workspaceName: string | null;
  botId: string | null;
  /** owners/admins only: "…abcd" */
  tokenHint: string | null;
  connectedAt: string | null;
  connectedByName: string | null;
  /** owner/admin: connect, disconnect, import, syncs */
  canManage: boolean;
  /** owner/admin/member: link pages to tasks (guests can't) */
  canLink: boolean;
  syncCount: number;
}
export type NotionSyncDirection = "two_way" | "from_notion";
/** The last run's counts (notion_syncs.stats). */
export interface NotionSyncStats {
  created?: number;
  updated?: number;
  /** Kanbo → Notion page updates */
  pushed?: number;
  skipped?: number;
  /** ISO time of the run */
  at?: string;
}
export interface NotionSync {
  id: string;
  workspaceId: string;
  projectId: string;
  databaseId: string;
  databaseTitle: string | null;
  mapping: import("../../supabase/functions/_shared/notion.ts").NotionFieldMapping;
  direction: NotionSyncDirection;
  enabled: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  /** shown in Settings as written (a sentence) */
  lastError: string | null;
  lastErrorAt: string | null;
  stats: NotionSyncStats;
  /** the person the sync acts as (null: they left — an owner/admin saves it again) */
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}
export type NotionLinkKind = "synced" | "reference";
/** A Notion page's title / icon as last fetched (notion_page_cache). */
export interface NotionPageMeta {
  title: string | null;
  /** an emoji, or an https image URL */
  icon: string | null;
  url: string | null;
  lastEditedTime: string | null;
  archived: boolean;
  fetchedAt: string | null;
}
export interface NotionLink {
  id: string;
  workspaceId: string;
  taskId: string;
  /** dashed lower-case id */
  pageId: string;
  databaseId: string | null;
  syncId: string | null;
  /** synced: made by an import / sync (unlinking needs an owner/admin); reference: someone linked it */
  kind: NotionLinkKind;
  lastSyncedAt: string | null;
  notionLastEdited: string | null;
  createdBy: string | null;
  createdAt: string;
  /** null until the notion function has fetched it */
  page: NotionPageMeta | null;
}
/** A database the integration can see (notion function: "databases"). */
export interface NotionDatabaseSummary {
  id: string;
  title: string;
  /** an emoji or https image URL */
  icon: string | null;
  url: string | null;
  lastEditedTime: string | null;
}
export type NotionPropertyType =
  | "title" | "rich_text" | "status" | "select" | "multi_select" | "date" | "people"
  | "checkbox" | "number" | "url" | "email" | "phone_number" | "other";
export interface NotionPropertySchema {
  id: string;
  name: string;
  type: NotionPropertyType;
  /** status / select / multi_select option names */
  options?: string[];
}
export interface NotionDatabaseSchema {
  id: string;
  title: string;
  properties: NotionPropertySchema[];
}
/** One page of the import preview: property name → display text. */
export interface NotionPreviewRow {
  pageId: string;
  values: Record<string, string | string[] | null>;
}
export interface NotionImportRequest {
  workspaceId: string;
  databaseId: string;
  mapping: import("../../supabase/functions/_shared/notion.ts").NotionFieldMapping;
  /** an existing project in the workspace, or null with `newProject` */
  projectId: string | null;
  newProject?: { name: string; emoji: string; color: string } | null;
  /** also save a sync (notion_syncs) so later changes keep flowing */
  keepInSync: boolean;
  direction: NotionSyncDirection;
}
export interface NotionImportResult {
  projectId: string;
  syncId: string | null;
  created: number;
  skipped: number;
  /** per-page problems, as sentences (at most 20) */
  errors: string[];
}
export type NotionFailure =
  | "not_connected" | "not_allowed" | "invalid_token" | "not_shared" | "rate_limited"
  | "notion_error" | "invalid" | "not_found" | "unavailable" | "network" | "error";

/* ============================================================
   0047 — recycle bin, workspace history, approvals, project docs,
   and the wave's planner + uptime contracts. Database:
   0047_bin_history_approvals_docs.sql (docs/integrations/database-0047.md).
   The definer functions answer snake_case JSON; lib/trash, lib/audit,
   lib/approvals and lib/docs parse it into these camelCase shapes.
   ============================================================ */

/* ---------- recycle bin (public.trash; restore_from_trash · restore_trash_items · purge_trash) ---------- */

export type TrashKind = "task" | "project";
/** What a bin item holds (trash.summary.counts). A task's own row counts in `tasks`. */
export interface TrashCounts {
  tasks: number;
  /** tasks: its sub-tasks (all levels) */
  subtasks: number;
  comments: number;
  attachments: number;
  /** checklist items (public.subtasks) */
  checklist: number;
  /** projects: its sections */
  sections: number;
  /** projects: its docs */
  docs: number;
}
export interface TrashSummary {
  /** a task: its project when deleted (null for Personal / a project already gone) · a project: itself */
  project: { id: string; name: string; emoji: string; color: string; description?: string | null } | null;
  /** a sub-task deleted on its own: its parent then */
  parent: { id: string; title: string } | null;
  /** tasks only */
  status?: Status;
  priority?: Priority;
  dueDate?: string | null;
  assigneeId?: string | null;
  /** it was archived when deleted */
  archived: boolean;
  counts: TrashCounts;
}
/** One bin row (every column but the snapshot, which only the server reads). */
export interface TrashItem {
  id: string;
  kind: TrashKind;
  /** the deleted task's / project's id: it comes back under it */
  itemId: string;
  /** null = personal */
  workspaceId: string | null;
  /** the row's creator */
  userId: string | null;
  /** a task's project when deleted; a project's own id */
  projectId: string | null;
  title: string;
  summary: TrashSummary;
  deletedBy: string | null;
  /** "Kanbo" when the server deleted it (Notion sync, an import undo…) */
  deletedByName: string | null;
  deletedAt: string;
  /** when housekeeping deletes it for good (30 days after deletedAt) */
  purgeAfter: string;
  restoredAt: string | null;
  restoredBy: string | null;
}
export interface TrashRestoreResult {
  /** the bin row */
  id: string;
  kind: TrashKind;
  itemId: string;
  /** "already_restored": someone (or an earlier call) restored it first — not an error */
  status: "restored" | "already_restored";
  /** where it is now: a task's project ("p-personal" for Personal), a project's own id */
  projectId: string | null;
  /** say this in the toast when set ("Its project was deleted, so it's back in “Marketing”.") */
  note: string | null;
  counts: TrashCounts | null;
}
/** (project_first / project_gone, 0058: a task of a Members only or Private project that's gone comes back only with it;
 *  notion_closed, 0058's containment rule: it would bring Notion links or a sync into a Members only or Private project) */
export type TrashFailure = "not_allowed" | "not_found" | "conflict" | "no_project" | "project_first" | "project_gone" | "notion_closed" | "unavailable" | "network" | "error";
/** restore_trash_items(): one answer per id, newest delete first. */
export interface TrashBulkResult {
  id: string;
  ok: boolean;
  result?: TrashRestoreResult;
  error?: TrashFailure;
  /** the server's words for a failure */
  message?: string;
}

/* ---------- workspace history (public.audit_events) ---------- */

export type AuditAction =
  | "task.deleted" | "task.restored" | "task.purged"
  | "project.deleted" | "project.restored" | "project.purged" | "project.archived" | "project.unarchived"
  | "member.invited" | "member.joined" | "member.removed" | "role.changed"
  | "workspace.renamed"
  | "integration.connected" | "integration.disconnected"
  | "api_key.created" | "api_key.revoked"
  | "webhook.created" | "webhook.deleted"
  // 0058 project access
  | "project_access.on" | "project_access.off" | "project_access.settings" | "project.visibility" | "project.member"
  // 0064: an owner or an admin took away what somebody else added
  | "comment.removed" | "file.removed";
export type AuditTargetKind = "task" | "project" | "member" | "workspace" | "integration" | "api_key" | "webhook";
export interface AuditEvent {
  id: string;
  workspaceId: string;
  /** null: the person's account is gone, or Kanbo did it (cron, Notion sync) */
  actorId: string | null;
  /** as it was then ("Kanbo" for the server) */
  actorName: string;
  /** a later migration may add actions: show those by their raw name */
  action: AuditAction | (string & {});
  targetKind: AuditTargetKind | (string & {}) | null;
  targetId: string | null;
  targetTitle: string | null;
  /** per action: role.changed { from, to }, member.removed { self, invite, account_deleted },
   *  workspace.renamed { from, to }, integration.* { provider }, webhook.* { host, events },
   *  api_key.* { access, prefix }, task/project.deleted { trash_id, … }, *.purged { expired? } */
  detail: Record<string, unknown>;
  createdAt: string;
}
/** A page of history: newest first, keyset-paged on (createdAt, id). */
export interface AuditQuery {
  workspaceId: string;
  /** one person's actions */
  actorId?: string | null;
  /** only these actions */
  actions?: AuditAction[] | null;
  /** YYYY-MM-DD, inclusive, Europe/London days */
  from?: string | null;
  to?: string | null;
  /** the `next` of the previous page */
  before?: AuditCursor | null;
  /** default 100, at most 500 */
  limit?: number;
}
export interface AuditCursor { createdAt: string; id: string }
export interface AuditPage { events: AuditEvent[]; next: AuditCursor | null }
export type AuditFailure = "unavailable" | "network" | "error";

/* ---------- approvals (public.approvals, approval_reviewers) ---------- */

export type ApprovalStatus = "pending" | "approved" | "changes_requested" | "cancelled";
/** any: the first approval approves · all: everyone must approve. Any "changes requested" resolves it as that. */
export type ApprovalRule = "any" | "all";
export type ApprovalDecision = "approved" | "changes_requested";
/** what an Inbox approval item / history entry says happened */
export type ApprovalEvent = "requested" | ApprovalDecision | "cancelled";
export interface ApprovalReviewer {
  userId: string;
  name: string;
  /** null: not decided yet */
  decision: ApprovalDecision | null;
  comment: string | null;
  decidedAt: string | null;
}
export interface Approval {
  id: string;
  taskId: string;
  workspaceId: string;
  requestedBy: string | null;
  requestedByName: string | null;
  /** defaults to the task's title */
  title: string;
  note: string | null;
  /** a specific file on the task, when the request is about one */
  attachmentId: string | null;
  status: ApprovalStatus;
  rule: ApprovalRule;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  reviewers: ApprovalReviewer[];
  /** you're a reviewer and it's still open */
  canDecide: boolean;
  /** you asked (or you're an owner/admin) and it's still open */
  canCancel: boolean;
}
/** list_my_approvals(): an approval with its task. */
export interface ApprovalWithTask extends Approval {
  task: { id: string; title: string; projectId: string; workspaceId: string | null; status: Status; dueDate: string | null } | null;
}
export interface MyApprovals {
  /** open requests waiting on your decision (Inbox › Approvals for you) */
  toReview: ApprovalWithTask[];
  /** open requests you made (My tasks › Waiting on › Waiting on approval) */
  requested: ApprovalWithTask[];
}
/** A task's latest request, for row/card badges ("Pending 1/2", "Approved", "Changes requested"). */
export interface ApprovalSummary {
  approvalId: string;
  taskId: string;
  status: ApprovalStatus;
  rule: ApprovalRule;
  approved: number;
  total: number;
}
export interface NewApprovalInput {
  taskId: string;
  /** 1–10 people in the task's workspace (guests may review), never yourself */
  reviewerIds: string[];
  rule: ApprovalRule;
  note?: string | null;
  /** defaults to the task's title */
  title?: string | null;
  attachmentId?: string | null;
}
export type ApprovalFailure = "not_allowed" | "not_found" | "already_pending" | "closed" | "invalid" | "unavailable" | "network" | "error";

/* ---------- project docs (public.project_docs, project_doc_versions) ---------- */

export type DocBlockType = "h1" | "h2" | "h3" | "p" | "bullet" | "numbered" | "todo" | "quote" | "divider" | "callout";
export type DocMark = "b" | "i" | "code";
/** A run of text inside a block. A mention span's text is the name as shown ("@Sana"). */
export interface DocSpan {
  text: string;
  marks?: DocMark[];
  /** a link (http(s) / mailto only) */
  href?: string;
  /** an @mention: the member's user id */
  mention?: string;
}
/** One block of a doc. The body is DocBlock[] (stored as-is in project_docs.body). */
export interface DocBlock {
  /** stable within the doc (lib/docs newBlockId) */
  id: string;
  type: DocBlockType;
  /** absent for dividers */
  spans?: DocSpan[];
  /** todo blocks */
  checked?: boolean;
  /** "Make task": the task this line became (its live status shows beside the line) */
  taskId?: string;
  /** callouts: an emoji */
  icon?: string;
  /** list nesting, 0–3 */
  indent?: number;
}
export interface ProjectDoc {
  id: string;
  projectId: string;
  /** the project's (null = personal) */
  workspaceId: string | null;
  title: string;
  body: DocBlock[];
  /** an emoji */
  icon: string | null;
  position: number | null;
  /** who the doc @mentions now (the server notifies newcomers once) */
  mentions: string[];
  createdBy: string | null;
  createdByName: string | null;
  updatedBy: string | null;
  updatedByName: string | null;
  createdAt: string;
  /** the optimistic-concurrency token: send it back as baseUpdatedAt */
  updatedAt: string;
  archivedAt: string | null;
  /** you may edit it (never guests) */
  canEdit: boolean;
}
/** A doc in the Docs tab's list (no body). */
export type ProjectDocListItem = Omit<ProjectDoc, "body" | "mentions" | "createdByName" | "updatedByName" | "canEdit">;
export interface ProjectDocVersion {
  id: string;
  docId: string;
  title: string;
  /** null in version lists (fetch one to read it) */
  body: DocBlock[] | null;
  savedBy: string | null;
  savedAt: string;
}
export interface DocSaveInput {
  /** a fresh uuid for a new doc (made by the app) */
  id: string;
  projectId: string;
  title: string;
  body: DocBlock[];
  /** null for a new doc; else the updatedAt you last loaded or saved */
  baseUpdatedAt: string | null;
  /** undefined/null keeps the icon, "" clears it */
  icon?: string | null;
  /** every member the doc @mentions now (lib/docs mentionsIn); null = unchanged */
  mentions?: string[] | null;
}
/** conflict: someone else saved since your base — `doc` is theirs ("Sana edited this — reload / keep mine";
 *  keep mine = save again with baseUpdatedAt = doc.updatedAt). */
export type DocSaveResult = { status: "saved"; doc: ProjectDoc } | { status: "conflict"; doc: ProjectDoc };
export type DocSaveState = "idle" | "saving" | "saved" | "offline" | "conflict" | "error";
export type DocTemplateId = "blank" | "brief" | "meeting" | "decisions" | "retro";
export type DocFailure = "not_allowed" | "not_found" | "too_large" | "too_many" | "invalid" | "unavailable" | "network" | "error";

/* ---------- AI project planner (lib/projectPlanner; ai-assist mode "plan") ---------- */

export type { AiPlanReply, AiPlanRequest, AiPlanTask, AiPlanRosterEntry } from "../../supabase/functions/_shared/projectPlan.ts";

export interface PlannerInput {
  /** what the person wants to achieve */
  goal: string;
  /** YYYY-MM-DD */
  deadline?: string | null;
  /** who may be assigned (member ids); empty = the whole roster */
  memberIds?: string[];
  constraints?: string | null;
  projectName?: string | null;
}
export interface PlannerRosterMember {
  id: string;
  name: string;
  /** their job title in the workspace */
  title?: string | null;
  /** guests can be assigned but carry no team capacity (Workload) */
  guest?: boolean;
}
export interface PlannerContext {
  /** YYYY-MM-DD, Europe/London */
  today: string;
  workspaceId: string | null;
  roster: PlannerRosterMember[];
  mode: "new" | "append";
  /** append: the project's sections and task titles (so the plan adds, not repeats) */
  existingSections?: string[];
  existingTitles?: string[];
}
export interface PlanSection {
  /** stable within the draft */
  key: string;
  name: string;
}
export interface PlanTask {
  /** stable within the draft; dependsOn names these */
  key: string;
  title: string;
  /** a PlanSection key (null: no section) */
  sectionKey: string | null;
  /** a roster member id (resolved from the AI's hint), or null */
  assigneeId: string | null;
  estimateHours: number | null;
  /** working days from the plan's start day */
  startOffset: number;
  dueOffset: number;
  dependsOn: string[];
  isMilestone: boolean;
  description: string;
}
/** The editable draft (step 2: review). */
export interface PlanDraft {
  /** the project's name (new) — or the project's own (append) */
  name: string;
  emoji: string;
  /** suggested identity colour */
  hue: import("../lib/projectIdentity").SpectrumKey;
  /** YYYY-MM-DD: day 0 (a working day) */
  startDate: string;
  deadline: string | null;
  sections: PlanSection[];
  tasks: PlanTask[];
  /** where the draft came from */
  source: "ai" | "fallback";
}
export type PlanWarningKind = "overloaded" | "past_deadline" | "unassigned" | "dependency_order" | "trimmed";
export interface PlanWarning {
  kind: PlanWarningKind;
  /** a sentence to show */
  message: string;
  taskKeys?: string[];
  memberId?: string;
}
/** How the planner creates things: the host's own create paths (so its state updates). */
export interface PlanApplyDeps {
  /** `memberIds`: the people the plan gives work to (not you): a new project that isn't Whole workspace takes them as its people */
  createProject(input: { name: string; emoji: string; color: string; workspaceId: string | null; description?: string; memberIds?: string[] }): Promise<Project>;
  /** 0058: may this person be given a task in that project (they can see it)? Without it, anyone. Someone who
   *  can't: the task is yours (the server would refuse the whole batch). */
  canAssign?(project: Project, userId: string): boolean;
  createSection(input: { projectId: string; workspaceId: string | null; name: string; position?: number }): Promise<Section>;
  /** store.createTasksBatch semantics: saved copies (final ids) in order; throws BatchCreateError with .saved on partial failure */
  createTasks(tasks: Task[]): Promise<Task[]>;
  addDependency(taskId: string, dependsOn: string): Promise<void>;
  /** rollback after a failure — a new project: removes it with everything in it (it goes to the bin) */
  deleteProject?(projectId: string): Promise<void>;
  /** rollback — tasks that saved */
  deleteTasks?(taskIds: string[]): Promise<void>;
  /** rollback when adding to a project: a section the plan added (empty by then; store.deleteSection) */
  deleteSection?(sectionId: string): Promise<void>;
}
export interface PlanApplyProgress {
  step: "project" | "sections" | "tasks" | "dependencies" | "done";
  done: number;
  total: number;
}
export interface AppliedProjectPlan {
  project: Project;
  /** the sections and tasks this run made that stand (after a failed tidy-up: what it couldn't remove) */
  sections: Section[];
  tasks: Task[];
  dependencies: number;
  /** what couldn't be made, by name */
  failed: string[];
  /** a failure undid everything that had been made */
  rolledBack: boolean;
}
export type PlannerFailure = "ai_unavailable" | "daily_limit" | "not_allowed" | "bad_output" | "network" | "error";

/* ---------- uptime (health edge function; /admin › System status) ---------- */

export type { HealthCheck, HealthCheckName, HealthReport } from "../../supabase/functions/_shared/health.ts";

/* ======================================================================
   0048 — the UX wave (first run, search, calmer notifications, shared
   views, board covers, templates, presence, momentum). [architect: final]
   ====================================================================== */

/* ---------- notification prefs (profiles.notify_prefs) ---------- */

/** realtime: push/email as things happen (bundled per task within 2 minutes);
 *  digest: one email a day at digest_time, push only for mentions and approvals */
export type NotifyDelivery = "realtime" | "digest";
/** No push or email inside quiet hours (held to their end); the Inbox still updates.
 *  "HH:MM" 24 h in the person's timezone; end ≤ start spans midnight. days: ISO weekdays
 *  (Mon = 1 … Sun = 7) on which quiet hours START; missing = every day. */
export interface QuietHours { start: string; end: string; days?: number[] }
export type NotifyPrefValue = boolean | string | number | string[] | QuietHours | null;
/** profiles.notify_prefs. Keys (all optional; unset = the default):
 *  "<kind>" in-app on/off · "<kind>_email" · "<kind>_push" (kinds: assigned, mention, comment, approval, kudos;
 *  plus due_email / due_push) — booleans, default on;
 *  "due_at" (0065): minutes before a task's own time it reminds you (0, 10, 30, 60; default 0), false for never;
 *  "delivery": NotifyDelivery (default "realtime") · "digest_time": "HH:MM" (default "08:00") ·
 *  "quiet_hours": QuietHours | null · "timezone": IANA name (default "Europe/London") ·
 *  "bundle": false = never bundle (default on) · "crm_email" / "crm_push": booleans for the CRM's notices (default on) ·
 *  "crm_off": the kinds of CRM notice not to email or push. Read them through lib/notifyPrefs readNotifyPrefs. */
export type NotifyPrefs = Record<string, NotifyPrefValue | undefined>;
/** A thread (task) snoozed in the Inbox (public.notification_snoozes; your own rows). */
export interface NotificationSnooze { taskId: string; until: string; createdAt: string }

/* ---------- first run (profiles.onboarding) ---------- */

/** who the tour and checklist are for: owner = workspace owners/admins and Personal */
export type TourRole = "owner" | "member" | "guest";
export interface OnboardingTourState {
  /** the step to resume at (lib/onboarding TOUR step ids); null = not started / finished */
  step: string | null;
  done: boolean;
  skipped?: boolean;
  /** which role's tour it was */
  role?: TourRole;
  updatedAt?: string;
}
export type SetupItemId =
  | "invite_team" | "connect_calendar" | "add_domain" | "connect_slack"          // Personal (and owners before 0057's rollout list)
  | "pick_pack" | "import_work" | "invite_pilot" | "set_update_day" | "post_update"   // a team's owners / admins
  | "plan_day" | "complete_task" | "install_app" | "set_notifications"          // everyone else
  | "add_widget";                                                               // …in the phone app, in place of install_app
export interface OnboardingChecklistState {
  /** item → when it was ticked (ISO). Items also tick themselves from what the app sees (SetupSignals). */
  done?: Partial<Record<SetupItemId, string>>;
  /** 0057: a team's rollout items are ticked per workspace (workspace id → item → when) */
  teams?: Record<string, Partial<Record<SetupItemId, string>>>;
  dismissedAt?: string | null;
}
/** The "Kanbo tour" sample project (made on request in Personal; removable in one click). */
export interface OnboardingSample { projectId: string; taskIds: string[]; docId?: string | null; createdAt: string }
/** Gentle nudges (U10): the streak chip and the wins recap can be hidden; days off don't break a streak. */
export interface MomentumPrefs { streakHidden?: boolean; recapHidden?: boolean; daysOff?: string[] }
/** All businesses on Today, Inbox and My tasks (off unless you switch it on): your choice, on every device. */
export interface BusinessesPrefs { all?: boolean }
/** "Welcome to <workspace>" on Today: workspace id → when you put it away (shown once per workspace). */
export type WelcomedPrefs = Record<string, string>;
/** What the phone app offered and they answered, yes or no: when (lib/phoneOffers). The widget isn't offered again on a second phone. */
export interface PhoneAnswers { notices?: string; widget?: string }
/** profiles.onboarding. ONE top-level key per feature, merged one level deep by
 *  merge_onboarding(patch) (null removes a key): tour / checklist (U1), sample (U1), momentum (U10),
 *  businesses (All businesses), welcomed (the new-member welcome card), phone (the phone app's own offers). */
export interface OnboardingState {
  v?: 1;
  tour?: OnboardingTourState;
  checklist?: OnboardingChecklistState;
  sample?: OnboardingSample;
  momentum?: MomentumPrefs;
  businesses?: BusinessesPrefs;
  /** the new-member welcome card, put away per workspace */
  welcomed?: WelcomedPrefs;
  phone?: PhoneAnswers;
}
export type OnboardingPatch = { [K in keyof OnboardingState]?: OnboardingState[K] | null };

/* ---------- universal search (search_all) ---------- */

export type SearchHitKind = "task" | "comment" | "doc" | "project" | "person" | "goal";
/** search_all's filters, camelCase (lib/searchApi maps them to the RPC's snake_case). All optional. */
export interface SearchFilters {
  /** default: every kind */
  kinds?: SearchHitKind[];
  /** a workspace id · null = Personal only · undefined = everywhere you are */
  workspaceId?: string | null;
  /** tasks, comments (their task's), docs, and that project itself */
  projectId?: string;
  /** tasks assigned to (or shared with) this person */
  assigneeId?: string;
  statuses?: Status[];
  /** open tasks only */
  excludeDone?: boolean;
  /** "YYYY-MM-DD", inclusive (worked out in the person's timezone by the NL parser) */
  dueFrom?: string;
  dueTo?: string;
  /** comments by this person */
  authorId?: string;
  /** archived tasks / projects / docs (and those in archived projects) too */
  includeArchived?: boolean;
}
/** One result. snippet: an excerpt with matches between U+E000 and U+E001 (lib/searchApi
 *  splitHighlights → text runs; never render it as HTML). */
export interface SearchHit {
  kind: SearchHitKind;
  id: string;
  /** task title · the comment's task's title · doc title · project name · person's name */
  title: string;
  snippet: string | null;
  rank: number;
  /** task: itself · comment: its task */
  taskId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  updatedAt: string | null;
  /** server (search_all) or the local/offline/demo fallback */
  source: "server" | "local";
  task?: { status: Status; priority: Priority; dueDate: string | null; assigneeId: string | null; parentId: string | null; archived: boolean };
  comment?: { authorId: string | null; authorName: string; taskStatus: Status | null };
  doc?: { icon: string | null; projectName: string | null; updatedBy: string | null; archived: boolean };
  project?: { emoji: string | null; color: string | null; status: string | null; ownerId: string | null; archived: boolean };
  person?: { email: string; role: Role | null; title: string | null; avatarUrl: string | null };
  /** 0052: a goal (its quarter, status, owner, kind, identity) */
  goal?: { period: string | null; status: GoalStatus | null; ownerId: string | null; kind: GoalKind | null; icon: string | null; color: string | null; archived: boolean };
}
export type SearchChipKind = "assignee" | "author" | "project" | "status" | "due" | "kind" | "archived" | "open";
/** A filter the natural-language parser found ("Maya's", "overdue", "in Launch"), shown as a removable chip. */
export interface SearchChip {
  id: string;
  kind: SearchChipKind;
  /** "Maya", "Overdue", "In Launch", "Docs" */
  label: string;
  /** what this chip contributes; the parsed filters are every chip's patch merged */
  patch: SearchFilters;
  /** the words of the input it came from */
  source: string;
}
export interface ParsedSearch {
  input: string;
  /** what's left to search for once the filter words are taken out */
  text: string;
  filters: SearchFilters;
  chips: SearchChip[];
}
export type SearchFailure = "not_allowed" | "invalid" | "unavailable" | "network" | "error";

/* ---------- saved views (public.saved_views) ---------- */

/** where a view opens */
export type SavedViewKind = "my_tasks" | "project" | "search";
export type SavedViewType = "list" | "board" | "calendar" | "timeline";
/** saved_views.query (≤ 8 KB). v = 1. */
export interface SavedViewQuery {
  v: 1;
  /** kind "project": the project */
  projectId?: string;
  viewType?: SavedViewType;
  /** My tasks: the list / bucket / smart list id ("today", "overdue", "waiting"…) */
  list?: string;
  /** list filters in lib/searchQuery's Query shape (text, status, priority, assignee, projectId, tag, due,
   *  includeArchived; "all" or missing = no filter). Old saved searches arrive as exactly this. */
  filters?: Record<string, string | boolean>;
  /** kind "search": the words and the structured filters */
  search?: { text: string; filters: SearchFilters };
  groupBy?: string;
  sort?: string;
  sortDir?: "asc" | "desc";
}
export interface SavedView {
  id: string;
  /** null = personal */
  workspaceId: string | null;
  /** who made it (stays theirs when an owner/admin edits a shared one) */
  userId: string;
  name: string;
  emoji: string | null;
  kind: SavedViewKind;
  query: SavedViewQuery;
  /** in the sidebar's Views group (for a shared view: for everyone) */
  pinned: boolean;
  position: number | null;
  shared: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface SavedViewInput {
  workspaceId: string | null;
  name: string;
  emoji?: string | null;
  kind: SavedViewKind;
  query: SavedViewQuery;
  pinned?: boolean;
  position?: number | null;
  /** writers only (never guests, never Personal) */
  shared?: boolean;
}
export type SavedViewPatch = Partial<Pick<SavedView, "name" | "emoji" | "query" | "pinned" | "position" | "shared">>;
export type SavedViewFailure = "not_allowed" | "too_many" | "invalid" | "not_found" | "unavailable" | "network" | "error";

/* ---------- template library (public.task_templates) ---------- */

/** who a template's sub-task goes to when it's applied */
export type TemplateAssigneeRole = "me" | "project_owner" | "unassigned";
export interface TemplateSubtask { title: string; offsetDays?: number; assigneeRole?: TemplateAssigneeRole }
/** task_templates.body (≤ 32 KB; ≤ 50 sub-tasks, ≤ 50 checklist items) */
export interface TaskTemplateBody {
  title: string;
  description?: string;
  priority?: Priority;
  /** minutes */
  estimate?: number;
  tags?: string[];
  /** the task's own due date, days after the day it's applied (none when missing) */
  dueOffsetDays?: number;
  subtasks?: TemplateSubtask[];
  checklist?: string[];
}
export interface LibraryTemplate {
  id: string;
  /** null = personal (and the built-ins) */
  workspaceId: string | null;
  /** "" for built-ins */
  userId: string;
  name: string;
  emoji: string | null;
  body: TaskTemplateBody;
  shared: boolean;
  createdAt: string;
  updatedAt: string;
  /** one of the 8 built-ins (id "builtin-…"; not stored) */
  builtin?: boolean;
}
export interface LibraryTemplateInput {
  workspaceId: string | null;
  name: string;
  emoji?: string | null;
  body: TaskTemplateBody;
  /** writers only */
  shared?: boolean;
}
export type LibraryTemplatePatch = Partial<Pick<LibraryTemplate, "name" | "emoji" | "body" | "shared">>;
export type TemplateFailure = "not_allowed" | "too_many" | "invalid" | "not_found" | "unavailable" | "network" | "error";

/* ---------- board (projects.board_settings) ---------- */

export interface BoardSettings {
  /** column key (a status, or a section id) → WIP limit (1–999) */
  wip?: Record<string, number>;
  /** "Show project covers" on cards without a cover image */
  covers?: boolean;
}

/* ---------- kudos (public.kudos; give_kudos · take_back_kudos) ---------- */

export type KudosEmoji = "🎉" | "👏" | "🙌" | "💪" | "⭐" | "🚀" | "❤️" | "🔥" | "💯" | "🏆";
export interface Kudos {
  id: string;
  taskId: string;
  /** the task's workspace when it was given */
  workspaceId: string;
  fromUser: string;
  toUser: string;
  emoji: KudosEmoji;
  note: string | null;
  createdAt: string;
  /** give_kudos answers with names; table rows don't have them */
  fromName?: string;
  toName?: string;
}
export type KudosFailure = "not_allowed" | "not_found" | "not_done" | "team_only" | "self" | "recipient" | "invalid" | "too_many" | "unavailable" | "network" | "error";

/* ---------- live presence (Supabase Realtime presence + broadcast; no tables) ---------- */

/** Someone else on the same object (task, doc, list row). Only a name and a colour: no email, no ids beyond the user id. */
export interface PresencePeer {
  userId: string;
  name: string;
  /** their avatar colour (Member.color) */
  color: string;
  state: "viewing" | "editing" | "typing";
  /** docs: where their caret is (null = not in the text) */
  caret?: { blockId: string; offset: number; extent?: number } | null;
  /** ms since epoch of their last update */
  at: number;
}
/** One block-level doc operation (U5's co-editing; applied by lib/presence applyDocOps). */
export type DocOp =
  | { t: "insert"; block: DocBlock; afterId: string | null }
  | { t: "update"; block: DocBlock }
  | { t: "delete"; blockId: string }
  | { t: "move"; blockId: string; afterId: string | null };
/** What's broadcast on a doc's channel: a batch of ops from one editor. */
export interface DocOpBatch {
  docId: string;
  /** one per open editor (tab), so a person's two tabs merge like two people */
  clientId: string;
  userId: string;
  name: string;
  /** per client, increasing */
  seq: number;
  /** the doc's updatedAt the sender's copy was based on */
  baseVersion: string;
  ops: DocOp[];
  at: number;
}

/* ---------- momentum (lib/momentum) ---------- */

export interface StreakInfo {
  /** consecutive working days (Mon–Fri, not bank holidays or your days off) you planned or finished something */
  days: number;
  /** today: already counts · still open · not a working day */
  today: "done" | "pending" | "off";
  /** the first day of the run (YYYY-MM-DD), null with no run */
  since: string | null;
}
export interface WinsMoment { kind: "kudos_received" | "kudos_given" | "helped" | "unblocked" | "approval"; text: string; taskId?: string; userId?: string }
export interface WinsRecap {
  /** Friday afternoon: this week · Monday morning: last week */
  kind: "friday" | "monday";
  from: string;
  to: string;
  total: number;
  byProject: { projectId: string; count: number; tasks: { id: string; title: string }[] }[];
  focusMinutes: number;
  streak: StreakInfo;
  moments: WinsMoment[];
}
