// ============================================================
// KANBO — email-send's handler (EMAIL-PLAN §3.4): from a team task, to people
// outside Kanbo; the "add an address you send from" link; and an accepted
// held message's files.
//
// The caller is whoever the JWT says (nothing in the request names them).
// Every rule and cap is in 0060's email_prepare_send / email_add_sender /
// email_take_pending; this only composes the text-only mail and calls Resend
// with the reply team's key, with the message's id as the Idempotency-Key, so
// a retry never sends twice. Pure apart from the injected deps.
// ============================================================
import { composeOutbound, fromHeader, threadHeaders } from "./emailOut.ts";
import { copyFiles, NotInstalled, pendingFor, svc, type EmailDb, type FileStore } from "./emailInbound.ts";
import type { ResendApi } from "./resendApi.ts";

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendDeps {
  db: EmailDb;
  resend: ResendApi | null;
  files: FileStore | null;
  /** the signed-in caller's id from their JWT, or null */
  userFor(req: Request): Promise<string | null>;
  appUrl: string;
  supportEmail: string | null;
  waitUntil: (p: Promise<unknown>) => void;
  log: (level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) => void;
  newId: () => string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => json({ error, message: MESSAGES[error] ?? error, ...extra }, status);
const MESSAGES: Record<string, string> = {
  unauthorized: "Sign in again.", invalid: "Check the highlighted fields.", off: "Email isn't switched on.",
  business_off: "This business hasn't switched on emailing people outside Kanbo.", busy: "That email is still being sent.",
  not_allowed: "You can't email people from this task.", not_found: "Kanbo couldn't find that.", suppressed: "That address can't be emailed.",
  rate_limited: "That's a lot of email. Try again later.", send_failed: "The email couldn't be sent. Try again.",
  already: "That address is already in use.", too_many: "You can add at most 5 addresses.",
};

type PgErr = { message?: string; detail?: string; code?: string };
/** 0060's "email: <code>" refusals → the contract's answers. */
function refusal(e: unknown, field = "to"): Response | null {
  const err = e as PgErr;
  // 0068's own sentence, for somebody who came by themselves and isn't approved yet
  if (err?.code === "KB068") return fail(422, "invalid", { fields: { [field]: String(err.message ?? "") } });
  const m = /^email: ([a-z_]+)$/.exec(String(err?.message ?? ""));
  if (!m) return null;
  const code = m[1];
  const detail = String(err.detail ?? "");
  switch (code) {
    case "off": case "business_off": case "busy": case "already": return fail(409, code);
    case "not_allowed": return fail(403, code);
    case "not_found": return fail(404, code);
    case "rate_limited": return fail(429, code, { retryAfter: Math.max(1, Number(detail) || 60) });
    case "suppressed": return fail(422, code, { fields: { to: `${detail} can't be emailed: it bounced or complained.` } });
    case "too_many": return fail(422, code);
    case "invalid": {
      let fields: Record<string, string> = {};
      try { const f = JSON.parse(detail || "{}"); if (f && typeof f === "object") fields = f; } catch { /* none */ }
      if (field !== "to" && !Object.keys(fields).length) fields = { [field]: "Check this." };
      return fail(422, code, { fields });
    }
    default: return fail(409, code);
  }
}

export async function handleSend(req: Request, d: SendDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "method_not_allowed");
  const user = await d.userFor(req).catch(() => null);
  if (!user || !UUID.test(user)) return fail(401, "unauthorized");
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return fail(400, "invalid"); }
  if (!b || typeof b !== "object") return fail(400, "invalid");
  try {
    switch (b.action) {
      case "send": return await send(d, user, b);
      case "verify_sender": return await verifySender(d, user, b);
      case "fetch_attachments": return await fetchAttachments(d, user, b);
      default: return fail(400, "invalid");
    }
  } catch (e) {
    if (e instanceof NotInstalled) return fail(409, "off");
    const r = refusal(e, b.action === "verify_sender" ? "address" : "to");
    if (r) return r;
    d.log("error", "[email-send] failed", { action: String(b.action), error: String((e as Error)?.message ?? e).slice(0, 200) });
    return fail(500, "failed");
  }
}

const strList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string") && v.length <= 20;

async function send(d: SendDeps, user: string, b: Record<string, unknown>): Promise<Response> {
  const fields: Record<string, string> = {};
  if (typeof b.taskId !== "string" || !UUID.test(b.taskId)) fields.taskId = "A task id.";
  if (b.conversationId != null && (typeof b.conversationId !== "string" || !UUID.test(b.conversationId))) fields.conversationId = "A conversation id, or null.";
  if (!strList(b.to)) fields.to = "A list of addresses.";
  if (b.cc != null && !strList(b.cc)) fields.cc = "A list of addresses.";
  if (b.subject != null && typeof b.subject !== "string") fields.subject = "Text.";
  if (typeof b.body !== "string") fields.body = "Text.";
  if (typeof b.requestId !== "string" || !UUID.test(b.requestId)) fields.requestId = "A uuid for this draft.";
  if (Object.keys(fields).length) return fail(422, "invalid", { fields });
  if (!d.resend) return fail(409, "off");
  const rows = await svc<{ r: Prepared }>(d,
    `select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid,
       (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text($4::jsonb) x),
       (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text($5::jsonb) x), $6, $7, $8::uuid) as r`,
    [user, b.taskId, b.conversationId ?? null, JSON.stringify(b.to), JSON.stringify(b.cc ?? []), b.subject ?? null, b.body, b.requestId]);
  const p = rows[0].r;
  if (p.replay) return json({ ok: true, messageId: p.messageId, conversationId: p.conversationId, status: "sent" });
  const mail = composeOutbound({ fromName: p.fromName, workspaceName: p.workspaceName, body: p.body ?? "", quote: p.quote, supportEmail: d.supportEmail });
  const headers = threadHeaders(p.inReplyTo, p.references);
  const res = await d.resend.send({
    from: fromHeader(p.fromName, p.fromAddress), to: p.to, ...(p.cc?.length ? { cc: p.cc } : {}), subject: p.subject,
    html: mail.html, text: mail.text, reply_to: p.fromAddress, ...(Object.keys(headers).length ? { headers } : {}),
  }, p.messageId);
  await svc(d, `select public.email_finish_send($1::uuid, $2, $3, $4)`,
    [p.messageId, res.ok ? String(res.data?.id ?? "") || null : null, res.ok, res.ok ? null : `Resend ${res.status}: ${res.error}`.slice(0, 300)]);
  if (!res.ok) return fail(502, "send_failed", { messageId: p.messageId, conversationId: p.conversationId });
  return json({ ok: true, messageId: p.messageId, conversationId: p.conversationId, status: "sent" });
}

interface Prepared {
  messageId: string; conversationId: string; replay: boolean; status: string; fromAddress: string; fromName: string;
  to: string[]; cc: string[]; subject: string; body: string | null; inReplyTo: string | null; references: string[];
  quote: { name: string | null; date: string | null; text: string | null } | null; workspaceName: string;
}

export const VERIFY_SUBJECT = "Confirm this address for Kanbo";
export function verifyMail(appUrl: string, token: string): { html: string; text: string } {
  const link = `${appUrl.replace(/\/+$/, "")}/?email_confirm=${token}`;
  const text = `Someone asked to add this address to their Kanbo account. If that was you, open this link while signed in to Kanbo:\n\n${link}\n\nIf it wasn't you, ignore this email.`;
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.55;color:#18181b">` +
    `<p>Someone asked to add this address to their Kanbo account. If that was you, open this link while signed in to Kanbo:</p>` +
    `<p><a href="${link}">${link}</a></p><p style="color:#71717a">If it wasn't you, ignore this email.</p></div>`;
  return { html, text };
}

async function verifySender(d: SendDeps, user: string, b: Record<string, unknown>): Promise<Response> {
  if (typeof b.address !== "string" || b.address.length > 254) return fail(422, "invalid", { fields: { address: "An email address." } });
  if (!d.resend) return fail(409, "off");
  const r = (await svc<{ r: { id: string; address: string; token: string | null } }>(d, `select public.email_add_sender($1::uuid, $2) as r`, [user, b.address]))[0].r;
  if (r.token) {
    const dom = (await svc<{ d: string }>(d, `select inbound_domain as d from public.email_config where id`))[0]?.d ?? "reply.kanbo.co.uk";
    const m = verifyMail(d.appUrl, r.token);
    const sent = await d.resend.send({ from: `Kanbo <verify@${dom}>`, to: [r.address], subject: VERIFY_SUBJECT, html: m.html, text: m.text });
    if (!sent.ok) return fail(502, "send_failed");
  }
  const settings = (await svc<{ s: unknown }>(d, `select public.email_settings_json($1::uuid) as s`, [user]))[0].s;
  return json({ ok: true, settings });
}

async function fetchAttachments(d: SendDeps, user: string, b: Record<string, unknown>): Promise<Response> {
  if (typeof b.messageId !== "string" || !UUID.test(b.messageId)) return fail(404, "not_found");
  const on = (await svc<{ on: boolean }>(d, `select coalesce((select enabled and ready_at is not null from public.email_config where id), false) as on`))[0]?.on;
  if (!on) return fail(409, "off");
  const p = (await svc<{ j: { resendId: string; taskId: string; uploaderId: string; conversationId: string | null } | null }>(d,
    `select public.email_take_pending($1::uuid, $2::uuid) as j`, [user, b.messageId]))[0]?.j;
  if (!p || !p.resendId) return fail(404, "not_found");
  const ws = (await svc<{ w: string | null }>(d, `select workspace_id::text as w from public.email_conversations where id = $1::uuid`, [p.conversationId]))[0]?.w ?? null;
  const messageId = b.messageId;
  d.waitUntil((async () => {
    const again = await pendingFor(d, messageId, user);   // (still pending: nobody else fetched them meanwhile)
    if (again) await copyFiles(d, { resendId: p.resendId, messageId, taskId: p.taskId, uploader: p.uploaderId, ws, asPerson: false, trust: "confirmed", conversationId: p.conversationId });
  })().catch((e) => d.log("warn", "[email-send] files", { error: String((e as Error)?.message ?? e).slice(0, 200) })));
  return json({ ok: true }, 202);
}
