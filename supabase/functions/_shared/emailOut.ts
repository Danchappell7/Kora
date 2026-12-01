// ============================================================
// KANBO — mail to people outside Kanbo, from a team task. Pure. [O1][C1f][C10]
//
// Text only: the HTML is the escaped text. The task's title is never shown to
// outsiders. Always "<name> via Kanbo", and a footer naming the business and
// where to report abuse.
// ============================================================
import { esc } from "./email.ts";
import { safeName, validMessageId } from "./emailIn/addresses.ts";

export const DEFAULT_SUPPORT_EMAIL = "hello@kanbo.co.uk";
export const QUOTE_MAX = 2000;

export interface Quote { name: string | null; date: string | null; text: string | null }

/** `"<name> via Kanbo" <addr>`: the name is cleaned already (email_safe_name), and cleaned the same way again here
 *  (look-alikes, invisible characters, addresses, links), then quotes, brackets and line breaks go. */
export function fromHeader(name: string, addr: string): string {
  const n = safeName(name, "").replace(/["<>\r\n\\]/g, " ").replace(/\s+/g, " ").trim() || "A Kanbo user";
  return `"${n} via Kanbo" <${addr}>`;
}

/** In-Reply-To and References: valid Message-IDs only, at most 10. */
export function threadHeaders(inReplyTo: string | null | undefined, references: readonly (string | null | undefined)[] | null | undefined): Record<string, string> {
  const refs = (references ?? []).filter((x): x is string => validMessageId(x)).slice(-10);
  const out: Record<string, string> = {};
  if (validMessageId(inReplyTo)) out["In-Reply-To"] = String(inReplyTo);
  if (refs.length) out["References"] = refs.join(" ");
  return out;
}

function quoteDate(d: string | null): string {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toUTCString().replace(/:\d\d GMT$/, " GMT") : "";
}

export function composeOutbound(o: { fromName: string; workspaceName: string; body: string; quote?: Quote | null; supportEmail?: string | null }): { html: string; text: string } {
  const support = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(String(o.supportEmail ?? "")) ? String(o.supportEmail) : DEFAULT_SUPPORT_EMAIL;
  const body = String(o.body ?? "").replace(/\r\n?/g, "\n").trim();
  const q = o.quote && o.quote.text ? { ...o.quote, text: String(o.quote.text).slice(0, QUOTE_MAX) } : null;
  const footer = `${o.fromName} sent this from Kanbo for ${o.workspaceName}. Reply to this email to answer. Report abuse: ${support}`;
  const qHead = q ? `On ${quoteDate(q.date)}, ${q.name ?? "they"} wrote:`.replace(/^On , /, "") : "";
  const text = [body, ...(q ? ["", qHead, ...q.text!.split("\n").map((l) => `> ${l}`)] : []), "", "--", footer].join("\n");
  const br = (s: string) => esc(s).replace(/\n/g, "<br>");
  const html =
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.55;color:#18181b">` +
    `<div>${br(body)}</div>` +
    (q ? `<div style="margin:16px 0 0;color:#52525b">${esc(qHead)}</div><blockquote style="margin:6px 0 0;padding:0 0 0 12px;border-left:3px solid #e4e4e7;color:#52525b">${br(q.text!)}</blockquote>` : "") +
    `<p style="margin:22px 0 0;color:#71717a;font-size:12.5px">${esc(footer)}</p></div>`;
  return { html, text };
}
