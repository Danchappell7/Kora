/* ============================================================
   KANBO CRM — the earlier email under a reply or a forward. It's read
   again from the mailbox when it's needed and never kept on this
   device: a draft remembers only which message it is.
   ============================================================ */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError, type CrmBackend, type ThreadMessage } from "../../data/backend";
import { useSide } from "../../data/store";
import { bareSubject } from "./lib";
import { cleanHtml, escapeHtml, htmlToText, paragraphs } from "./rich";

/** `messageId` "": the latest one in the conversation */
export interface QuoteRef { kind: "reply" | "forward"; interactionId: Id; messageId: string }
export type Loaded = { messages: ThreadMessage[] } | { locked: true };
const read = async (b: CrmBackend, id: Id): Promise<Loaded> => {
  try { return { messages: await b.thread(id) }; }
  catch (e) { if (e instanceof CrmError && e.code === "CRM_FORBIDDEN") return { locked: true }; throw e; }
};
/** A conversation, read once however many places show it. No id: nothing is asked for. */
export const useThread = (id: Id | null) => useSide<Loaded | null>(id ? `email-thread:${id}` : "email-thread:none", async (b) => (id ? await read(b, id) : null));

/** A word joiner between two opening braces: looks the same, and is no longer a detail to fill in. */
const flat = (s: string) => s.replace(/\{(?=\{)/g, "{\u2060");
const MOST = 50_000; // characters of the earlier email; the rest is in its own conversation
const person = (a: { name: string; email: string }) => (a.name && a.email ? `${a.name} <${a.email}>` : a.name || a.email || "Someone");
export const quoteHead = (m: Pick<ThreadMessage, "from" | "at">): string => {
  const d = new Date(m.at);
  return `On ${Number.isNaN(d.getTime()) ? "an earlier day" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${m.from.name || m.from.email || "someone"} wrote:`;
};
/** The earlier email ready to go under a new one, as text and with its formatting. */
export function quoteOf(m: ThreadMessage, kind: QuoteRef["kind"]): { head: string; lines: string[]; text: string; html: string } {
  const head = flat(quoteHead(m));
  // someone new to the conversation needs to know what it was and who had it
  const lines = (kind === "forward" ? [`Subject: ${m.subject || "(no subject)"}`, `To: ${m.to.map(person).join(", ") || "nobody"}`, ...(m.cc.length ? [`Cc: ${m.cc.map(person).join(", ")}`] : [])] : []).map(flat);
  let html = cleanHtml(m.html);
  let text = (m.text.trim() || htmlToText(html)).replace(/\r\n?/g, "\n");
  if (text.length > MOST) text = `${text.slice(0, MOST).trimEnd()}\n…`;
  if (!html || html.length > MOST * 3) html = paragraphs(text);
  // what someone else wrote is never a detail to fill in: "{{company.name}}" in their email must not bring ours out
  text = flat(text); html = flat(html);
  return {
    head, lines, text: [head, ...lines, ...text.split("\n").map((l) => (l ? `> ${l}` : ">"))].join("\n"),
    html: `<p>${[head, ...lines].map(escapeHtml).join("<br>")}</p><blockquote>${html}</blockquote>`,
  };
}
export const forwardSubject = (s: string | null | undefined): string => { const b = bareSubject(s ?? ""); return b ? `Fwd: ${b}` : "Fwd:"; };
