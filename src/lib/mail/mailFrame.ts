/* ============================================================
   KANBO — Mail: how an email's body is shown, and the small
   formatting helpers the Mail page shares.

   An HTML email goes into a sandboxed iframe (no scripts, no forms,
   no plugins), as a srcdoc whose first head element is a strict
   Content-Security-Policy: no scripts, no external styles or fonts,
   and no remote images until the person asks for them (remote images
   are how senders track opens). Links open in a new tab with no
   referrer. Plain text is escaped and its links made clickable.
   ============================================================ */
import type { MailAddr } from "./mailApi";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Strip what never belongs in a shown email (the CSP blocks it too). */
export function stripActive(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|form|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|iframe|object|embed|form|base|link|frame|frameset|applet)\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, "")
    // every link opens a new tab (the base's _blank): none may load a page into the reading pane
    .replace(/(<(?:a|area)\b[^>]*?)\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "$1");
}

/** Does the email load images (or styles) from the internet? */
export const hasRemoteContent = (html: string): boolean =>
  /<img\b[^>]*\ssrc\s*=\s*["']?\s*(https?:)?\/\//i.test(html) || /url\(\s*["']?\s*(https?:)?\/\//i.test(html) || /\sbackground\s*=\s*["']?\s*https?:/i.test(html);

/** Plain text → HTML: escaped, line breaks kept, links clickable. */
export function textToHtml(text: string): string {
  const linked = esc(text).replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${linked}</div>`;
}

/** The iframe's srcdoc. `images`: let remote images load. */
export function emailSrcDoc(body: { html: string; text: string }, opts: { images: boolean; dark: boolean }): string {
  const img = opts.images ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'`;
  const content = body.html ? stripActive(body.html) : textToHtml(body.text || "");
  // HTML mail is designed for white paper: keep it on white even in dark mode;
  // plain text follows the theme
  const plain = !body.html;
  const fg = plain && opts.dark ? "#e8e8ea" : "#1c1c1e";
  const bg = plain && opts.dark ? "transparent" : "#ffffff";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">`
    + `<style>html,body{margin:0;padding:0}body{padding:${plain ? "0" : "12px"};background:${bg};color:${fg};`
    + `font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}`
    + `img{max-width:100%;height:auto}table{max-width:100%}a{color:${plain && opts.dark ? "#9db4ff" : "#2f5bd3"}}</style>`
    + `</head><body>${content}</body></html>`;
}

/** "Ann", or the address before @ when there's no name. */
export const shortName = (a: MailAddr | null | undefined): string =>
  !a ? "" : a.name ? a.name.split(/\s+/)[0] : a.email.split("@")[0];
export const fullName = (a: MailAddr | null | undefined): string => (!a ? "" : a.name || a.email);
export const initial = (a: MailAddr | null | undefined): string => (fullName(a).replace(/^[^A-Za-z0-9]+/, "")[0] ?? "?").toUpperCase();

/** 16:37 today, "Yesterday", "Mon", "3 Nov", "3 Nov 2025". */
export function listTime(ms: number, now = Date.now()): string {
  if (!ms) return "";
  const d = new Date(ms), n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86_400_000);
  if (diff === 0) return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (diff === 1) return "Yesterday";
  if (diff > 1 && diff < 7) return d.toLocaleDateString("en-GB", { weekday: "short" });
  return d.toLocaleDateString("en-GB", d.getFullYear() === n.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** The list's date groups: Today, Yesterday, This week, Earlier. */
export function dayGroup(ms: number, now = Date.now()): string {
  const d = new Date(ms), n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86_400_000);
  return diff <= 0 ? "Today" : diff === 1 ? "Yesterday" : diff < 7 ? "This week" : "Earlier";
}

/** A reply's recipients: reply goes to the sender (or, on my own message, to
 *  whom I sent it); reply all adds everyone else except me. */
export function replyTargets(last: { from: MailAddr | null; to: MailAddr[]; cc: MailAddr[] }, me: string, all: boolean): { to: string; cc: string } {
  const mine = (a: MailAddr) => a.email.toLowerCase() === me.toLowerCase();
  const fromMe = !!last.from && mine(last.from);
  const to = fromMe ? last.to : last.from ? [last.from] : [];
  const seen = new Set(to.map((a) => a.email.toLowerCase()));
  const cc = all ? [...(fromMe ? [] : last.to), ...last.cc].filter((a) => !mine(a) && !seen.has(a.email.toLowerCase()) && (seen.add(a.email.toLowerCase()), true)) : [];
  const fmt = (xs: MailAddr[]) => xs.filter((a) => !mine(a) || fromMe).map((a) => a.email).join(", ");
  return { to: fmt(to), cc: fmt(cc) };
}

export const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

/* ---------- your own views ("Investor updates": a Gmail search) ---------- */
export type MailSplit = { id: string; name: string; query: string };
const SPLITS_KEY = "kanbo-mail-splits";
export function loadSplits(accountId: string): MailSplit[] {
  try {
    const all = JSON.parse(localStorage.getItem(SPLITS_KEY) || "{}") as Record<string, unknown>;
    const list = all[accountId];
    return Array.isArray(list) ? list.filter((s): s is MailSplit => !!s && typeof s.id === "string" && typeof s.name === "string" && typeof s.query === "string").slice(0, 20) : [];
  } catch { return []; }
}
export function saveSplits(accountId: string, splits: MailSplit[]): void {
  try {
    const all = JSON.parse(localStorage.getItem(SPLITS_KEY) || "{}") as Record<string, unknown>;
    all[accountId] = splits.slice(0, 20);
    localStorage.setItem(SPLITS_KEY, JSON.stringify(all));
  } catch { /* private mode: views last this session */ }
}
