/* ============================================================
   KANBO — Email in Kanbo (0060): the app's side of the contract.
   EMAIL-PLAN.md §9.2, as types and constants. The database lane's
   contracts0060.test.ts pins these names to 0060_email.sql, so keep
   them exactly as the SQL has them. Nothing here talks to the server
   (that's lib/emailInKanbo); the app must not import the functions'
   own email code (supabase/functions/_shared/email*).
   ============================================================ */

/* ---------- 1. Detection ---------- */

/** email_status(): never raises once 0060 is in. Any error at all means email is off for the session. */
export interface EmailStatus {
  /** enabled && ready && the caller can act: show email in the app */
  on: boolean;
  /** email_config.enabled */
  enabled: boolean;
  /** email_config.ready_at is set (the owner's test email to hello@ arrived) */
  ready: boolean;
  /** email_config.outbound_enabled */
  outbound: boolean;
  /** "reply.kanbo.co.uk" */
  domain: string;
}

/* ---------- 2. Client RPCs ---------- */

/** Personal = { workspaceId: null, projectId: "p-personal" } */
export interface EmailPlace { workspaceId: string | null; projectId: string }
export const PERSONAL_PLACE: EmailPlace = { workspaceId: null, projectId: "p-personal" };

export interface EmailSender { id: string; address: string; verified: boolean; sentAt: string | null }

export interface EmailSettings {
  /** "task-<32 hex>@<domain>" */
  address: string;
  domain: string;
  place: EmailPlace;
  /** false: the saved place no longer takes your tasks (mail goes to Personal) */
  placeOk: boolean;
  repliesOn: boolean;
  accountEmail: string;
  /** at most 5, oldest first */
  senders: EmailSender[];
}

export interface BusinessEmailSettings {
  workspaceId: string;
  outboundOn: boolean;
  blocked: boolean;
  /** the caller is the business's owner */
  canChange: boolean;
  /** created at least 7 days ago (false: the switch can't be turned on yet) */
  oldEnough: boolean;
  /** the business's outbound mails today, of dailyCap (150) */
  sentToday: number;
  dailyCap: number;
}

export type SendBlock = "off" | "personal" | "business_off" | "not_allowed";

export interface TaskEmailRights {
  /** can see the task: its threads are visible */
  canRead: boolean;
  /** sendBlock === null */
  canSend: boolean;
  sendBlock: SendBlock | null;
  /** can comment on the task: accept or delete held mail */
  canDecideHeld: boolean;
  /** the business's owner or an admin, or the owner of a Personal task */
  canDeleteAny: boolean;
  /** show "Switch it on in Settings › Email" when business_off */
  isBusinessOwner: boolean;
}

/** Each client RPC and its argument names, exactly as 0060 declares them. */
export const EMAIL_RPCS = {
  email_status: [],
  email_my_settings: [],
  email_regenerate_address: [],
  email_set_place: ["p_workspace", "p_project"],
  email_set_replies: ["p_on"],
  email_remove_sender: ["p_id"],
  email_confirm_sender: ["p_token"],
  email_business_settings: ["p_workspace"],
  email_set_outbound: ["p_workspace", "p_on"],
  email_task_rights: ["p_task"],
  email_decide_held: ["p_message", "p_accept"],
  email_decide_reply: ["p_message", "p_post"],
  email_delete_message: ["p_message"],
} as const satisfies Record<string, readonly string[]>;
export type EmailRpc = keyof typeof EMAIL_RPCS;

/** The texts the RPCs raise (PostgrestError code P0001, message = the text). */
export const EMAIL_RPC_ERRORS = [
  "email is off", "not authorized", "too many", "project not found", "not found",
  "link not valid", "link expired", "already", "too new", "blocked", "not held", "busy",
] as const;
export type EmailRpcError = (typeof EMAIL_RPC_ERRORS)[number];

/* ---------- 3. The email-send function ---------- */

export const EMAIL_SEND_FUNCTION = "email-send";

export interface SendEmailRequest {
  action: "send";
  taskId: string;
  conversationId: string | null;
  /** always explicit; 1..10 together; lower case */
  to: string[];
  cc: string[];
  /** 1..200 for a new conversation; ignored for a reply */
  subject: string | null;
  /** 1..10 000 characters after trim; plain text */
  body: string;
  /** a uuid per draft; a retry sends the failed row's own request_id and values */
  requestId: string;
}
export interface SendEmailResult { ok: true; messageId: string; conversationId: string; status: "sent" }

/** The `error` codes email-send answers with (non-2xx: { error, message, fields?, retryAfter? }). */
export const EMAIL_SEND_ERRORS = [
  "unauthorized", "invalid", "off", "business_off", "busy", "not_allowed", "not_found",
  "suppressed", "rate_limited", "send_failed", "already", "too_many",
] as const;
export type EmailSendError = (typeof EMAIL_SEND_ERRORS)[number];
export type EmailField = "to" | "cc" | "subject" | "body" | "address";

/* ---------- 4. Tables (read only; RLS = rows of tasks you can see) ---------- */

export interface EmailConversation {
  id: string;
  task_id: string;
  workspace_id: string;
  subject: string;
  participants: string[];
  auto_participants: string[];
  created_by: string | null;
  created_at: string;
  last_message_at: string | null;
}
export const EMAIL_CONVERSATION_COLUMNS = [
  "id", "task_id", "workspace_id", "subject", "participants", "auto_participants",
  "created_by", "created_at", "last_message_at",
] as const satisfies readonly (keyof EmailConversation)[];

export type SkipReason = "too_big" | "too_many" | "blocked" | "logo" | "failed" | "unconfirmed" | "budget";
export type HeldReason = "stranger" | "failed_checks" | "unconfirmed" | "looks_automated" | "no_access";
export type TaskEmailKind = "original" | "outbound" | "inbound" | "reply";
export type TaskEmailStatus = "shown" | "held" | "sending" | "sent" | "failed" | "bounced";

export interface TaskEmail {
  id: string;
  task_id: string;
  conversation_id: string | null;
  kind: TaskEmailKind;
  status: TaskEmailStatus;
  /** only when status = "held" ("unconfirmed" for kind "reply") */
  held_reason: HeldReason | null;
  from_address: string | null;
  from_name: string | null;
  sender_user_id: string | null;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string | null;
  /** reply + shown: null (the comment is the body) */
  body_text: string | null;
  body_truncated: boolean;
  attachment_ids: string[];
  attachments_pending: boolean;
  skipped_attachments: { name: string; size: number; reason: SkipReason }[];
  /** inbound/original/reply: the sender was confirmed (DKIM or DMARC passed); outbound: null */
  verified: boolean | null;
  comment_id: string | null;
  request_id: string | null;
  error: string | null;
  held_until: string | null;
  created_at: string;
  sent_at: string | null;
}
export const TASK_EMAIL_COLUMNS = [
  "id", "task_id", "conversation_id", "kind", "status", "held_reason", "from_address", "from_name",
  "sender_user_id", "to_addresses", "cc_addresses", "subject", "body_text", "body_truncated",
  "attachment_ids", "attachments_pending", "skipped_attachments", "verified", "comment_id",
  "request_id", "error", "held_until", "created_at", "sent_at",
] as const satisfies readonly (keyof TaskEmail)[];

/* ---------- 5. Inbox (public.activity) ---------- */

export const EMAIL_ACTIVITY_KINDS = ["email", "email_held", "email_reply_held", "email_failed", "email_dropped"] as const;
export type EmailActivityKind = (typeof EMAIL_ACTIVITY_KINDS)[number];
export type EmailDropReason = "not_your_address" | "unconfirmed" | "cant_see_task" | "cant_comment" | "old_address"
  | "too_many" | "empty" | "place_unavailable";
export type EmailFailure = "send_failed" | "stuck" | "bounced" | "complained";
export const EMAIL_DROP_REASONS: readonly EmailDropReason[] = ["not_your_address", "unconfirmed", "cant_see_task", "cant_comment", "old_address", "too_many", "empty", "place_unavailable"];
export const EMAIL_FAILURES: readonly EmailFailure[] = ["send_failed", "stuck", "bounced", "complained"];

/* ---------- 6. Links and addresses ---------- */

/** `${APP_URL}/?email_confirm=<32 hex>` */
export const EMAIL_CONFIRM_PARAM = "email_confirm";
export const EMAIL_CONFIRM_TOKEN_RE = /^[0-9a-f]{32}$/;

/** ADDR_RE (§2): a strict, lower-case recipient address; local part ≤ 64, whole ≤ 254. */
export const ADDR_RE = /^[a-z0-9_%+'-]+(\.[a-z0-9_%+'-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
export function validAddress(s: string): boolean {
  if (typeof s !== "string" || s.length > 254 || !ADDR_RE.test(s)) return false;
  return s.indexOf("@") <= 64;
}

/** Limits the app checks before asking (the server checks them again). */
export const EMAIL_LIMITS = { recipients: 10, subject: 200, body: 10_000, senders: 5 } as const;
