// ============================================================
// KANBO — the Reply-To for a notice about a task (0060's email_reply_address).
//
// Never holds a notice back: a missing function (0060 not in), an error or a
// wait over 1.5 s all answer null, and the notice goes as it did before. A
// missing function is remembered for the rest of the run. [C15]
// ============================================================
import { isMissingAccessFn } from "./projectAccess.ts";

export const REPLY_LOOKUP_MS = 1500;
export const REPLY_NOTE = "Reply to this email to add a comment. Only your new text is added, as you.";
/** Replyable notices carry these, so out-of-office replies don't come back. [C11] */
export const REPLY_HEADERS: Readonly<Record<string, string>> = { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" };
/** The notice kinds that may carry a Reply-To. */
export const REPLYABLE_KINDS: ReadonlySet<string> = new Set(["assigned", "mention", "comment", "approval"]);

// deno-lint-ignore no-explicit-any
type RpcDb = { rpc(fn: string, args?: Record<string, unknown>): any };
let missing = false;
/** (tests) forget that the function was missing */
export function resetReplyLookup(): void { missing = false; }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDR = /^re-[0-9a-f]{32}@[a-z0-9.-]+$/;

export async function replyAddressFor(db: RpcDb, userId: string, taskId: string | null | undefined, timeoutMs = REPLY_LOOKUP_MS): Promise<string | null> {
  if (missing || !taskId || !UUID.test(taskId) || !UUID.test(userId)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ac = new AbortController();
    const call = (async () => {
      let q = db.rpc("email_reply_address", { p_user: userId, p_task: taskId });
      if (q && typeof q.abortSignal === "function") q = q.abortSignal(ac.signal);
      return await q;
    })();
    const late = new Promise<null>((r) => { timer = setTimeout(() => { ac.abort(); r(null); }, timeoutMs); });
    const res = await Promise.race([call, late]) as { data?: unknown; error?: unknown } | null;
    if (!res) return null;
    if (res.error) { if (isMissingAccessFn(res.error)) missing = true; return null; }
    const a = typeof res.data === "string" ? res.data.toLowerCase() : "";
    return ADDR.test(a) ? a : null;
  } catch (e) {
    if (isMissingAccessFn(e)) missing = true;
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A notice's bodies with the reply note at the end. */
export function withReplyNote(m: { html: string; text?: string }): { html: string; text?: string } {
  return {
    html: `${m.html}<p style="margin:14px 0 0;color:#71717a;font-size:12.5px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">${REPLY_NOTE}</p>`,
    text: m.text ? `${m.text}\n\n${REPLY_NOTE}` : undefined,
  };
}

/** notify's request body to Resend: exactly main's without a Reply-To; with one, the address, the loop headers and the note. */
export function noticeRequestBody(from: string, to: string, subject: string, html: string, replyTo: string | null): string {
  if (!replyTo) return JSON.stringify({ from, to, subject, html });
  return JSON.stringify({ from, to, subject, html: withReplyNote({ html }).html, reply_to: replyTo, headers: REPLY_HEADERS });
}

/** daily-reminders' daily run: 0060's housekeeping (storage is left to email-inbound). Never throws. */
export async function emailHousekeepingDaily(db: RpcDb): Promise<void> {
  try {
    const { error } = await db.rpc("email_housekeeping");
    if (error && !isMissingAccessFn(error)) console.warn("[email] housekeeping:", String(error?.message ?? error).slice(0, 200));
  } catch (e) {
    if (!isMissingAccessFn(e)) console.warn("[email] housekeeping:", String((e as Error)?.message ?? e).slice(0, 200));
  }
}
