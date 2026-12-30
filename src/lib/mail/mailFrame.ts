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

/* An email is a stranger's, and one letter can be repeated a million times. So
   nothing here looks at the same letters again for every tag that begins: what's
   looked for further on is found once, and kept until it's been passed. */
/** Tags that run something or hold another page, with all that's in them, up to the first end of the same name. */
function withoutWhole(html: string): string {
  const start = /<(script|iframe|object|embed|form|template|noscript)\b/gi, ends = new Map<string, { at: number; to: number }>();
  let out = "", from = 0;
  for (let m = start.exec(html); m; m = start.exec(html)) {
    const name = m[1].toLowerCase(), at = start.lastIndex;
    let end = ends.get(name);
    if (!end || end.at < at) {
      const close = new RegExp(`</${name}\\s*>`, "gi");
      close.lastIndex = at;
      const c = close.exec(html);
      ends.set(name, (end = c ? { at: c.index, to: close.lastIndex } : { at: Infinity, to: Infinity }));
    }
    if (end.to === Infinity) continue;
    out += html.slice(from, m.index);
    from = start.lastIndex = end.to;
  }
  return out + html.slice(from);
}
/** Links without the "target" they came with. */
function withoutTargets(html: string): string {
  const tag = /<(?:a|area)\b/gi, target = /\starget\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
  let out = "", from = 0, close = -1, next: RegExpExecArray | null = null;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const at = tag.lastIndex;
    if (!next || next.index < at) { target.lastIndex = at; next = target.exec(html); if (!next) break; }
    if (close < at) { close = html.indexOf(">", at); if (close < 0) close = html.length; }
    if (next.index > close) continue;
    let gap = next.index;
    while (gap > at && /\s/.test(html[gap - 1])) gap--;
    out += html.slice(from, gap);
    from = tag.lastIndex = next.index + next[0].length;
  }
  return out + html.slice(from);
}
/** Strip what never belongs in a shown email (the CSP blocks it too). */
export function stripActive(html: string): string {
  // (a tag that never ends isn't one: it's left as it is)
  const ended = (tag: string) => tag.endsWith(">");
  const safe = withoutWhole(html)
    .replace(/<(script|iframe|object|embed|form|base|link|frame|frameset|applet)\b[^>]*(?:>|$)/gi, (tag) => (ended(tag) ? "" : tag))
    .replace(/<meta\b[^>]*(?:>|$)/gi, (tag) => (ended(tag) && /http-equiv/i.test(tag) ? "" : tag));
  // every link opens a new tab (the base's _blank): none may load a page into the reading pane
  return withoutTargets(safe);
}
/** Is there a tag of this kind that has this in it? */
const hasTag = (html: string, tag: RegExp, inIt: RegExp): boolean => { for (const [x] of html.matchAll(tag)) if (inIt.test(x)) return true; return false; };

/** Does the email load images (or styles) from the internet? */
export const hasRemoteContent = (html: string): boolean =>
  hasTag(html, /<img\b[^>]*/gi, /\ssrc\s*=\s*(?:["']\s*)?(?:https?:)?\/\//i) || /url\(\s*(?:["']\s*)?(?:https?:)?\/\//i.test(html) || /\sbackground\s*=\s*(?:["']\s*)?https?:/i.test(html);

/** Plain text → HTML: escaped, line breaks kept, links clickable. */
export function textToHtml(text: string): string {
  const linked = esc(text).replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${linked}</div>`;
}

/* ---------- quoted history ----------
   Every reply repeats the emails before it underneath. In a thread those are
   already shown above, so a reply's quoted part folds away behind "Show quoted
   text", as in Gmail. Not in a thread's first message, and never in a forward
   (Gmail wraps a forwarded email in the same quote block). */
const QUOTE_SEL = '.gmail_quote,.gmail_quote_container,blockquote[type="cite"],.yahoo_quoted,.moz-cite-prefix,.moz-cite-prefix~blockquote,#divRplyFwdMsg,#divRplyFwdMsg~*,#appendonsend~*';
const FORWARD = /---\s*Forwarded message|Begin forwarded message/i;
export const hasQuotedHtml = (html: string): boolean =>
  /class\s*=\s*["'][^"']*\b(gmail_quote|yahoo_quoted|moz-cite-prefix)\b/i.test(html) || hasTag(html, /<blockquote\b[^>]*/gi, /type\s*=\s*["']?cite/i) || /id\s*=\s*["']?(divRplyFwdMsg|appendonsend)\b/i.test(html);

/** Plain text split at its quoted history: "On … wrote:", the first "> " line, or
 *  Outlook's "-----Original Message-----". The whole text when nothing new is above it. */
export function splitQuotedText(text: string): { fresh: string; quoted: boolean } {
  const lines = text.split(/\r?\n/);
  let cut = -1;
  for (let i = 1; i < lines.length && cut < 0; i++) {
    const l = lines[i].trim();
    if (/^On\b.{4,300}\bwrote:$/.test(l) || (/^On\b/.test(l) && /\bwrote:$/.test((lines[i + 1] ?? "").trim()))) cut = i;
    else if (/^>/.test(l) || /^-{2,}\s*Original Message\s*-{2,}$/i.test(l)) cut = i;
  }
  const fresh = cut > 0 ? lines.slice(0, cut).join("\n").trimEnd() : text;
  // something new must sit above the quote (a message that is all quote stays whole)
  const hasNew = fresh.split("\n").some((l) => l.trim() && !/^>/.test(l.trim()));
  return cut > 0 && hasNew ? { fresh, quoted: true } : { fresh: text, quoted: false };
}

/** Can this message's quoted part fold away? (a reply inside a thread, not a forward) */
export const foldsQuotes = (m: { html: string; text: string }, indexInThread: number): boolean =>
  indexInThread > 0 && !FORWARD.test(m.html || m.text) && (m.html ? hasQuotedHtml(m.html) : splitQuotedText(m.text).quoted);

/** The iframe's srcdoc. `images`: let remote images load. `hideQuotes`: fold the quoted history. */
export function emailSrcDoc(body: { html: string; text: string }, opts: { images: boolean; dark: boolean; hideQuotes?: boolean }): string {
  const img = opts.images ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'`;
  const content = body.html ? stripActive(body.html) : textToHtml(opts.hideQuotes ? splitQuotedText(body.text || "").fresh : body.text || "");
  // HTML mail is designed for white paper: keep it on white even in dark mode;
  // plain text follows the theme
  const plain = !body.html;
  const fg = plain && opts.dark ? "#e8e8ea" : "#1c1c1e";
  const bg = plain && opts.dark ? "transparent" : "#ffffff";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">`
    // (a frame that isn't as dark as the page around it is painted white by the browser, behind the light text)
    + `<style>html,body{margin:0;padding:0}${plain && opts.dark ? "html{color-scheme:dark}" : ""}body{padding:${plain ? "0" : "12px"};background:${bg};color:${fg};`
    + `font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}`
    + `img{max-width:100%;height:auto}table{max-width:100%}a{color:${plain && opts.dark ? "#9db4ff" : "#2f5bd3"}}`
    + (opts.hideQuotes && body.html ? `${QUOTE_SEL}{display:none!important}` : "") + `</style>`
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

const AUTOMATIC = /^(no|do[-_.]?not)[-_.]?reply|^(mailer-daemon|postmaster|bounces?)\b/i;
/** Who a thread is with: the last to write who isn't you, else the first you wrote to. Never an address nobody reads. */
export function otherPerson(messages: readonly { from: MailAddr | null; to: MailAddr[] }[], mine: readonly string[]): MailAddr | null {
  const me = new Set(mine.map((m) => m.toLowerCase())), them = (a: MailAddr | null): a is MailAddr => !!a && a.email.includes("@") && !me.has(a.email.toLowerCase()) && !AUTOMATIC.test(a.email);
  return [...messages].reverse().map((m) => m.from).find(them) ?? messages.flatMap((m) => m.to).find(them) ?? null;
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
