/* ============================================================
   KANBO — Email in Kanbo (0060), from the app's side.
   The gate, the RPC wrappers, the task thread (two read-only tables
   and their realtime changes), the email-send function, and the
   reply prefill rule. Contract: lib/emailContract (EMAIL-PLAN §9.2).

   Live safety (§5.1, §7): email_status() is asked once per session
   (and again when Settings opens). ANY error — the function missing
   before 0060, or anything else — or on:false, demo mode, or no
   Supabase means email is off: nothing email-related renders and no
   other email_* call is made. Every wrapper here refuses (without a
   request) while the gate isn't on. An "email is off" answer from
   any RPC switches the gate off for the session too.

   Every failure is an EmailError with a plain-English sentence.
   ============================================================ */
import { useSyncExternalStore } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notYet } from "./newPeople";
import { supabase } from "./supabase";
import {
  EMAIL_CONFIRM_PARAM, EMAIL_CONFIRM_TOKEN_RE, EMAIL_CONVERSATION_COLUMNS, EMAIL_LIMITS, EMAIL_RPC_ERRORS,
  EMAIL_SEND_ERRORS, EMAIL_SEND_FUNCTION, TASK_EMAIL_COLUMNS, PERSONAL_PLACE,
  type BusinessEmailSettings, type EmailConversation, type EmailField, type EmailRpc, type EmailRpcError,
  type EmailSendError, type EmailSettings, type EmailStatus, type SendBlock, type SendEmailRequest,
  type SendEmailResult, type TaskEmail, type TaskEmailRights,
} from "./emailContract";

/* ---------- the client (tests hand in a fake) ---------- */

type EmailClient = Pick<SupabaseClient, "rpc" | "from" | "functions" | "channel" | "removeChannel">;
let clientOverride: EmailClient | null | undefined;
const client = (): EmailClient | null => (clientOverride !== undefined ? clientOverride : supabase);

/** Tests: use this client (null = demo mode; undefined = the app's own), and forget the gate. */
export function setEmailClientForTests(c: EmailClient | null | undefined): void {
  clientOverride = c;
  resetEmailGate();
}

/* ---------- errors ---------- */

export type EmailErrorCode = EmailRpcError | EmailSendError | "network" | "error";

export class EmailError extends Error {
  constructor(public code: EmailErrorCode, message: string, public fields: Partial<Record<EmailField, string>> = {}, public retryAfter?: number) {
    super(message);
    this.name = "EmailError";
  }
}

export const EMAIL_COPY = {
  off: "Email in Kanbo is switched off at the moment.",
  notAuthorized: "You can't do that here.",
  tooMany: "You've done that too many times today. Try again tomorrow.",
  projectNotFound: "That project isn't there any more. Choose another place.",
  notFound: "That email isn't there any more.",
  linkNotValid: "This link isn't valid. Send a new one from Settings › Email.",
  linkExpired: "This link has expired. Send a new one from Settings › Email.",
  already: "That address is already in use on another Kanbo account.",
  tooNew: "Available 7 days after the business was created.",
  blocked: "Switched off by Kanbo.",
  notHeld: "Someone has already dealt with this email.",
  busy: "This email is still being sent. Give it a minute.",
  network: "Kanbo couldn't reach the server. Try again in a moment.",
  offline: "You're offline. Try again when you're back online.",
  failed: "That didn't work. Try again.",
  unauthorized: "Sign in again to send email.",
  businessOff: "Emailing people outside Kanbo is off for this business.",
  notAllowed: "You can't email people from this task.",
  taskNotFound: "That task or conversation isn't there any more.",
  invalid: "Check the highlighted fields.",
  sendFailed: "The email couldn't be sent. Try again.",
  tooManyAddresses: `You can add up to ${EMAIL_LIMITS.senders} addresses.`,
} as const;

const RPC_COPY: Record<EmailRpcError, string> = {
  "email is off": EMAIL_COPY.off,
  "not authorized": EMAIL_COPY.notAuthorized,
  "too many": EMAIL_COPY.tooMany,
  "project not found": EMAIL_COPY.projectNotFound,
  "not found": EMAIL_COPY.notFound,
  "link not valid": EMAIL_COPY.linkNotValid,
  "link expired": EMAIL_COPY.linkExpired,
  already: EMAIL_COPY.already,
  "too new": EMAIL_COPY.tooNew,
  blocked: EMAIL_COPY.blocked,
  "not held": EMAIL_COPY.notHeld,
  busy: EMAIL_COPY.busy,
};
// longest first, so "project not found" wins over "not found"
const RPC_TEXTS = [...EMAIL_RPC_ERRORS].sort((a, b) => b.length - a.length);

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
const errText = (e: unknown) => String((e as { message?: unknown })?.message ?? e ?? "");
const isNetworkError = (e: unknown) => isOffline() || e instanceof TypeError || /failed to fetch|network|load failed|fetch failed/i.test(errText(e));
const networkError = () => new EmailError("network", isOffline() ? EMAIL_COPY.offline : EMAIL_COPY.network);

/** An RPC's error → EmailError (by the exact texts 0060 raises). */
export function emailRpcError(e: unknown): EmailError {
  if (e instanceof EmailError) return e;
  const closed = notYet(e);
  if (closed) return new EmailError("not_allowed", closed);
  const msg = errText(e).trim().toLowerCase();
  const hit = RPC_TEXTS.find((t) => msg === t) ?? RPC_TEXTS.find((t) => msg.startsWith(t) || msg.endsWith(t));
  if (hit) return new EmailError(hit, RPC_COPY[hit]);
  if (isNetworkError(e)) return networkError();
  return new EmailError("error", EMAIL_COPY.failed);
}

/* ---------- the gate ---------- */

export interface EmailGate {
  /** email_status() has answered (or failed) this session */
  checked: boolean;
  /** the answer; null after any error, in demo mode, or before it's asked */
  status: EmailStatus | null;
}
const CLOSED: EmailGate = { checked: false, status: null };
let gate: EmailGate = CLOSED;
let inFlight: Promise<EmailGate> | null = null;
let gateSeq = 0;
const gateListeners = new Set<() => void>();
const setGate = (next: EmailGate) => { gate = next; gateListeners.forEach((l) => l()); };

const bool = (v: unknown) => v === true;
const text = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function parseStatus(raw: unknown): EmailStatus | null {
  const r = obj(raw);
  if (!r || typeof r.on !== "boolean") return null;
  return { on: bool(r.on), enabled: bool(r.enabled), ready: bool(r.ready), outbound: bool(r.outbound), domain: text(r.domain) };
}

/** Email shows in the app. */
export const emailOn = (g: EmailGate = gate): boolean => g.status?.on === true;
/** 0060 is in and switched on, but the owner's test email hasn't arrived yet (platform admins see "waiting"). */
export const emailWaiting = (g: EmailGate = gate): boolean => !!g.status && !g.status.on && g.status.enabled && !g.status.ready;

export const emailGate = (): EmailGate => gate;

/** Ask email_status() — once per session unless `refresh`. Never throws; any error closes the gate. */
export function loadEmailStatus(opts: { refresh?: boolean } = {}): Promise<EmailGate> {
  if (gate.checked && !opts.refresh) return Promise.resolve(gate);
  if (inFlight) return inFlight;
  const c = client();
  if (!c) { setGate({ checked: true, status: null }); return Promise.resolve(gate); }
  const seq = ++gateSeq;
  const run = (async () => {
    let status: EmailStatus | null = null;
    try {
      const { data, error } = await c.rpc("email_status");
      status = error ? null : parseStatus(data);
    } catch { status = null; }
    if (seq === gateSeq) setGate({ checked: true, status });
    return gate;
  })();
  inFlight = run;
  void run.finally(() => { if (inFlight === run) inFlight = null; });
  return run;
}

/** Signed out, or another account: ask again next time. */
export function resetEmailGate(): void {
  gateSeq++;
  inFlight = null;
  setGate(CLOSED);
}

/** "email is off" from the server: hide email for the rest of the session. */
function closeGate(): void {
  if (gate.status?.on) setGate({ checked: true, status: { ...gate.status, on: false } });
}

export function subscribeEmailGate(fn: () => void): () => void {
  gateListeners.add(fn);
  return () => { gateListeners.delete(fn); };
}

/** The gate, live. */
export function useEmailGate(): EmailGate {
  return useSyncExternalStore(subscribeEmailGate, emailGate, emailGate);
}

/* ---------- RPCs ---------- */

async function rpc(fn: EmailRpc, args?: Record<string, unknown>): Promise<unknown> {
  const c = client();
  if (!c || !emailOn()) throw new EmailError("email is off", EMAIL_COPY.off);
  if (isOffline()) throw networkError();
  let res: { data: unknown; error: unknown };
  try { res = await (args ? c.rpc(fn, args) : c.rpc(fn)); } catch (e) { throw emailRpcError(e); }
  if (res.error) {
    const err = emailRpcError(res.error);
    if (err.code === "email is off") closeGate();
    throw err;
  }
  return res.data;
}

function parseSettings(raw: unknown): EmailSettings {
  const r = obj(raw);
  if (!r || typeof r.address !== "string") throw new EmailError("error", EMAIL_COPY.failed);
  const p = obj(r.place);
  const place = p && typeof p.projectId === "string"
    ? { workspaceId: typeof p.workspaceId === "string" && p.workspaceId ? p.workspaceId : null, projectId: p.projectId }
    : { ...PERSONAL_PLACE };
  const senders = (Array.isArray(r.senders) ? r.senders : []).map(obj).filter((s): s is Record<string, unknown> => !!s && typeof s.id === "string" && typeof s.address === "string")
    .map((s) => ({ id: s.id as string, address: s.address as string, verified: bool(s.verified), sentAt: typeof s.sentAt === "string" ? s.sentAt : null }));
  return {
    address: r.address, domain: text(r.domain), place, placeOk: r.placeOk !== false, repliesOn: r.repliesOn !== false,
    accountEmail: text(r.accountEmail), senders,
  };
}

function parseBusiness(raw: unknown, ws: string): BusinessEmailSettings {
  const r = obj(raw);
  if (!r) throw new EmailError("error", EMAIL_COPY.failed);
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    workspaceId: text(r.workspaceId, ws), outboundOn: bool(r.outboundOn), blocked: bool(r.blocked), canChange: bool(r.canChange),
    oldEnough: r.oldEnough !== false, sentToday: num(r.sentToday, 0), dailyCap: num(r.dailyCap, 150),
  };
}

export const getEmailSettings = async (): Promise<EmailSettings> => parseSettings(await rpc("email_my_settings"));
export const regenerateEmailAddress = async (): Promise<EmailSettings> => parseSettings(await rpc("email_regenerate_address"));
export const setEmailPlace = async (workspaceId: string | null, projectId: string): Promise<EmailSettings> =>
  parseSettings(await rpc("email_set_place", { p_workspace: workspaceId, p_project: projectId }));
export const setEmailReplies = async (on: boolean): Promise<EmailSettings> => parseSettings(await rpc("email_set_replies", { p_on: on }));
export const removeEmailSender = async (id: string): Promise<EmailSettings> => parseSettings(await rpc("email_remove_sender", { p_id: id }));
export async function confirmEmailSender(token: string): Promise<{ address: string }> {
  const r = obj(await rpc("email_confirm_sender", { p_token: token }));
  return { address: text(r?.address) };
}
export const getBusinessEmailSettings = async (workspaceId: string): Promise<BusinessEmailSettings> =>
  parseBusiness(await rpc("email_business_settings", { p_workspace: workspaceId }), workspaceId);
export const setBusinessOutbound = async (workspaceId: string, on: boolean): Promise<BusinessEmailSettings> =>
  parseBusiness(await rpc("email_set_outbound", { p_workspace: workspaceId, p_on: on }), workspaceId);

export const NO_RIGHTS: TaskEmailRights = { canRead: false, canSend: false, sendBlock: "off", canDecideHeld: false, canDeleteAny: false, isBusinessOwner: false };
const BLOCKS = new Set<SendBlock>(["off", "personal", "business_off", "not_allowed"]);

/** What you may do with email on a task. Never throws: off or any error → nothing. */
export async function getTaskEmailRights(taskId: string): Promise<TaskEmailRights> {
  let raw: unknown;
  try { raw = await rpc("email_task_rights", { p_task: taskId }); } catch { return NO_RIGHTS; }
  const r = obj(raw);
  if (!r) return NO_RIGHTS;
  const sendBlock = r.sendBlock === null ? null : BLOCKS.has(r.sendBlock as SendBlock) ? (r.sendBlock as SendBlock) : "off";
  return {
    canRead: bool(r.canRead), canSend: bool(r.canSend) && sendBlock === null, sendBlock,
    canDecideHeld: bool(r.canDecideHeld), canDeleteAny: bool(r.canDeleteAny), isBusinessOwner: bool(r.isBusinessOwner),
  };
}

export async function decideHeldEmail(messageId: string, accept: boolean): Promise<{ status: "shown" | "deleted"; attachmentsPending: boolean }> {
  const r = obj(await rpc("email_decide_held", { p_message: messageId, p_accept: accept }));
  return { status: r?.status === "deleted" ? "deleted" : "shown", attachmentsPending: bool(r?.attachmentsPending) };
}

export async function decideHeldReply(messageId: string, post: boolean): Promise<{ status: "posted" | "discarded"; commentId: string | null }> {
  const r = obj(await rpc("email_decide_reply", { p_message: messageId, p_post: post }));
  return { status: r?.status === "posted" ? "posted" : "discarded", commentId: typeof r?.commentId === "string" ? r.commentId : null };
}

export async function deleteTaskEmail(messageId: string): Promise<void> {
  await rpc("email_delete_message", { p_message: messageId });
}

/* ---------- the thread: two read-only tables ---------- */

const KINDS = new Set(["original", "outbound", "inbound", "reply"]);
const STATUSES = new Set(["shown", "held", "sending", "sent", "failed", "bounced"]);

function parseMessage(raw: unknown): TaskEmail | null {
  const r = obj(raw);
  if (!r || typeof r.id !== "string" || typeof r.task_id !== "string" || !KINDS.has(r.kind as string) || !STATUSES.has(r.status as string)) return null;
  const skipped = (Array.isArray(r.skipped_attachments) ? r.skipped_attachments : []).map(obj)
    .filter((s): s is Record<string, unknown> => !!s && typeof s.name === "string")
    .map((s) => ({ name: s.name as string, size: typeof s.size === "number" ? s.size : 0, reason: text(s.reason, "failed") as TaskEmail["skipped_attachments"][number]["reason"] }));
  const n = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    id: r.id, task_id: r.task_id, conversation_id: n(r.conversation_id), kind: r.kind as TaskEmail["kind"], status: r.status as TaskEmail["status"],
    held_reason: n(r.held_reason) as TaskEmail["held_reason"], from_address: n(r.from_address), from_name: n(r.from_name),
    sender_user_id: n(r.sender_user_id), to_addresses: strs(r.to_addresses), cc_addresses: strs(r.cc_addresses),
    subject: n(r.subject), body_text: n(r.body_text), body_truncated: bool(r.body_truncated),
    attachment_ids: strs(r.attachment_ids), attachments_pending: bool(r.attachments_pending), skipped_attachments: skipped,
    verified: typeof r.verified === "boolean" ? r.verified : null, comment_id: n(r.comment_id), request_id: n(r.request_id),
    error: n(r.error), held_until: n(r.held_until), created_at: text(r.created_at), sent_at: n(r.sent_at),
  };
}

function parseConversation(raw: unknown): EmailConversation | null {
  const r = obj(raw);
  if (!r || typeof r.id !== "string" || typeof r.task_id !== "string") return null;
  return {
    id: r.id, task_id: r.task_id, workspace_id: text(r.workspace_id), subject: text(r.subject),
    participants: strs(r.participants), auto_participants: strs(r.auto_participants),
    created_by: typeof r.created_by === "string" ? r.created_by : null, created_at: text(r.created_at),
    last_message_at: typeof r.last_message_at === "string" ? r.last_message_at : null,
  };
}

export interface TaskEmailThread { conversations: EmailConversation[]; messages: TaskEmail[] }

/** A task's conversations and messages, oldest first. Throws EmailError (callers hide the section). */
export async function loadTaskEmails(taskId: string): Promise<TaskEmailThread> {
  const c = client();
  if (!c || !emailOn()) throw new EmailError("email is off", EMAIL_COPY.off);
  try {
    const [conv, msgs] = await Promise.all([
      c.from("email_conversations").select(EMAIL_CONVERSATION_COLUMNS.join(",")).eq("task_id", taskId).order("created_at"),
      c.from("task_emails").select(TASK_EMAIL_COLUMNS.join(",")).eq("task_id", taskId).order("created_at"),
    ]);
    if (conv.error) throw conv.error;
    if (msgs.error) throw msgs.error;
    return {
      conversations: (conv.data ?? []).map(parseConversation).filter((x): x is EmailConversation => !!x),
      messages: (msgs.data ?? []).map(parseMessage).filter((x): x is TaskEmail => !!x),
    };
  } catch (e) { throw emailRpcError(e); }
}

/** One message by id (the Inbox's "Confirm your emailed reply": a held reply is visible only to its author). */
export async function loadTaskEmail(messageId: string): Promise<TaskEmail | null> {
  const c = client();
  if (!c || !emailOn()) return null;
  try {
    const { data, error } = await c.from("task_emails").select(TASK_EMAIL_COLUMNS.join(",")).eq("id", messageId).maybeSingle();
    if (error) throw error;
    return parseMessage(data);
  } catch (e) { throw emailRpcError(e); }
}

export type TaskEmailChange = { table: "task_emails"; row: TaskEmail } | { table: "email_conversations"; row: EmailConversation };

let channelSeq = 0;
/** INSERT and UPDATE on both tables for one task. DELETE can't be filtered by task: callers remove rows
 *  after their own calls and reload when the window comes back. Nothing is opened while email is off. */
export function subscribeTaskEmails(taskId: string, onChange: (change: TaskEmailChange) => void): () => void {
  const c = client();
  if (!c || !emailOn()) return () => {};
  const filter = `task_id=eq.${taskId}`;
  const take = (table: "task_emails" | "email_conversations") => (p: { new?: unknown }) => {
    if (table === "task_emails") { const row = parseMessage(p.new); if (row && row.task_id === taskId) onChange({ table, row }); }
    else { const row = parseConversation(p.new); if (row && row.task_id === taskId) onChange({ table, row }); }
  };
  let ch: ReturnType<EmailClient["channel"]>;
  try {
    ch = c.channel(`task-emails-${taskId}-${++channelSeq}`);
    for (const event of ["INSERT", "UPDATE"] as const) {
      ch = ch.on("postgres_changes" as never, { event, schema: "public", table: "task_emails", filter } as never, take("task_emails") as never)
        .on("postgres_changes" as never, { event, schema: "public", table: "email_conversations", filter } as never, take("email_conversations") as never);
    }
    ch.subscribe();
  } catch { return () => {}; }
  return () => { void c.removeChannel(ch); };
}

/* ---------- the email-send function ---------- */

const SEND_CODES = new Set<string>(EMAIL_SEND_ERRORS);

/** A failed functions.invoke → EmailError (the function's own `error` code, else the HTTP status). */
async function invokeError(error: unknown): Promise<EmailError> {
  const name = String((error as { name?: unknown })?.name ?? "");
  if (name === "FunctionsFetchError" || isNetworkError(error)) return networkError();
  const ctx = (error as { context?: { status?: number; json?: () => Promise<unknown>; clone?: () => { json: () => Promise<unknown> } } })?.context;
  const status = typeof ctx?.status === "number" ? ctx.status : undefined;
  let body: Record<string, unknown> = {};
  try {
    const raw = await (ctx?.clone ? ctx.clone().json() : ctx?.json?.());
    body = obj(raw) ?? {};
  } catch { /* not JSON */ }
  const fieldsRaw = obj(body.fields) ?? {};
  const fields: Partial<Record<EmailField, string>> = {};
  for (const k of ["to", "cc", "subject", "body", "address"] as const) if (typeof fieldsRaw[k] === "string") fields[k] = fieldsRaw[k] as string;
  const retryAfter = typeof body.retryAfter === "number" && body.retryAfter > 0 ? body.retryAfter : undefined;
  const code = typeof body.error === "string" && SEND_CODES.has(body.error) ? (body.error as EmailSendError) : null;
  if (code) return new EmailError(code, sendCopy(code, retryAfter, fields), fields, retryAfter);
  if (status === 401) return new EmailError("unauthorized", EMAIL_COPY.unauthorized);
  if (status === 403) return new EmailError("not_allowed", EMAIL_COPY.notAllowed);
  if (status === 429) return new EmailError("rate_limited", sendCopy("rate_limited", retryAfter, fields), {}, retryAfter);
  return new EmailError("error", EMAIL_COPY.failed);
}

/** "in 3 minutes" · "in an hour" · "later" */
export function retryWhen(seconds?: number): string {
  if (!seconds || seconds <= 0) return "later";
  if (seconds < 90) return "in a minute";
  const m = Math.round(seconds / 60);
  if (m < 60) return `in ${m} minutes`;
  const h = Math.round(m / 60);
  return h <= 1 ? "in an hour" : h < 24 ? `in ${h} hours` : "tomorrow";
}

function sendCopy(code: EmailSendError, retryAfter: number | undefined, fields: Partial<Record<EmailField, string>>): string {
  switch (code) {
    case "unauthorized": return EMAIL_COPY.unauthorized;
    case "invalid": return fields.address ?? EMAIL_COPY.invalid;
    case "off": return EMAIL_COPY.off;
    case "business_off": return EMAIL_COPY.businessOff;
    case "busy": return EMAIL_COPY.busy;
    case "not_allowed": return EMAIL_COPY.notAllowed;
    case "not_found": return EMAIL_COPY.taskNotFound;
    case "suppressed": return fields.to ? `${fields.to.replace(/[.]$/, "")}. Earlier emails to it bounced or were reported as spam.` : "One of these addresses can't be emailed: earlier emails to it bounced or were reported as spam.";
    case "rate_limited": return `That's a lot of email for now. Try again ${retryWhen(retryAfter)}.`;
    case "send_failed": return EMAIL_COPY.sendFailed;
    case "already": return EMAIL_COPY.already;
    case "too_many": return EMAIL_COPY.tooManyAddresses;
  }
}

async function invoke(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const c = client();
  if (!c || !emailOn()) throw new EmailError("off", EMAIL_COPY.off);
  if (isOffline()) throw networkError();
  let res: { data: unknown; error: unknown };
  try { res = await c.functions.invoke(EMAIL_SEND_FUNCTION, { body }); } catch (e) { throw await invokeError(e); }
  if (res.error) {
    const err = await invokeError(res.error);
    if (err.code === "off") closeGate();
    throw err;
  }
  const d = obj(res.data) ?? {};
  if (d.ok !== true) throw new EmailError("error", EMAIL_COPY.failed);
  return d;
}

export async function sendTaskEmail(req: Omit<SendEmailRequest, "action">): Promise<SendEmailResult> {
  const d = await invoke({ action: "send", ...req });
  return { ok: true, messageId: text(d.messageId), conversationId: text(d.conversationId), status: "sent" };
}

/** Adds an extra address and emails it a link. Returns the new settings. */
export async function verifyEmailSender(address: string): Promise<EmailSettings> {
  const d = await invoke({ action: "verify_sender", address });
  return parseSettings(d.settings);
}

/** After accepting held mail with attachments: the files arrive over realtime. Never throws. */
export async function fetchEmailAttachments(messageId: string): Promise<boolean> {
  try { await invoke({ action: "fetch_attachments", messageId }); return true; } catch { return false; }
}

/* ---------- helpers for the screens ---------- */

const lc = (s: string) => s.trim().toLowerCase();
const dedupe = (xs: string[]) => [...new Set(xs.map(lc).filter(Boolean))];

/** The reply prefill rule (§9.2) for one conversation. */
export function replyPrefill(conversationId: string, messages: readonly TaskEmail[]): { to: string[]; cc: string[] } {
  const mine = messages.filter((m) => m.conversation_id === conversationId);
  const newestIn = [...mine].reverse().find((m) => m.kind === "inbound" && m.status === "shown" && m.from_address);
  const firstOut = mine.find((m) => m.kind === "outbound");
  const to = newestIn ? dedupe([newestIn.from_address!]) : dedupe(firstOut?.to_addresses ?? []);
  const cc = dedupe([...(firstOut?.to_addresses ?? []), ...(firstOut?.cc_addresses ?? [])]).filter((a) => !to.includes(a));
  const toCut = to.slice(0, EMAIL_LIMITS.recipients);
  return { to: toCut, cc: cc.slice(0, Math.max(0, EMAIL_LIMITS.recipients - toCut.length)) };
}

/** The comments that came by email: a "reply" row, shown, with its comment. */
export function viaEmailCommentIds(messages: readonly TaskEmail[]): Set<string> {
  const out = new Set<string>();
  for (const m of messages) if (m.kind === "reply" && m.status === "shown" && m.comment_id) out.add(m.comment_id);
  return out;
}

/** A new uuid for a draft's requestId. */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** ?email_confirm=<32 hex> in an address, or null. */
export function emailConfirmTokenFromUrl(href: string): string | null {
  try {
    const t = new URL(href).searchParams.get(EMAIL_CONFIRM_PARAM);
    return t && EMAIL_CONFIRM_TOKEN_RE.test(t) ? t : null;
  } catch { return null; }
}

/** The address (path, query and hash) without ?email_confirm=, for history.replaceState. */
export function withoutEmailConfirm(href: string): string {
  try {
    const u = new URL(href);
    u.searchParams.delete(EMAIL_CONFIRM_PARAM);
    return u.pathname + (u.searchParams.toString() ? `?${u.searchParams}` : "") + u.hash;
  } catch { return href; }
}

/* ---------- ?email_confirm= kept through signing in (this tab only, 30 minutes) ---------- */

const CONFIRM_KEY = "kanbo-email-confirm";
const CONFIRM_MS = 30 * 60_000;
const session = (): Storage | null => { try { return typeof window !== "undefined" ? window.sessionStorage : null; } catch { return null; } };

export function rememberEmailConfirm(token: string, now = Date.now()): void {
  if (!EMAIL_CONFIRM_TOKEN_RE.test(token)) return;
  try { session()?.setItem(CONFIRM_KEY, JSON.stringify({ t: token, at: now })); } catch { /* storage blocked */ }
}
export function pendingEmailConfirm(now = Date.now()): string | null {
  try {
    const raw = session()?.getItem(CONFIRM_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { t?: unknown; at?: unknown };
    const t = typeof v.t === "string" ? v.t : "";
    const at = Number(v.at);
    if (!EMAIL_CONFIRM_TOKEN_RE.test(t) || !Number.isFinite(at) || now - at > CONFIRM_MS || at > now + 60_000) { forgetEmailConfirm(); return null; }
    return t;
  } catch { return null; }
}
export function forgetEmailConfirm(): void {
  try { session()?.removeItem(CONFIRM_KEY); } catch { /* ignore */ }
}
