// ============================================================
// KANBO — an email's text: subject, HTML to text, the reply without its
// quote and signature, and caps. Pure. Only linear work: inputs are cut to
// 512 KB first, and nothing uses a pattern that can backtrack badly. [C25]
// ============================================================
export const MAX_HTML = 512 * 1024;
export const CUT_NOTE = "… (cut: the email was longer)";

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** At most `max` characters; when cut, the note says so (and fits inside). */
export function capText(s: string, max: number): string {
  const t = String(s ?? "");
  if (t.length <= max) return t;
  const note = `\n\n${CUT_NOTE}`;
  return t.slice(0, Math.max(0, max - note.length)).trimEnd() + note;
}

/** The task title from the subject: no "Re:"/"Fwd:" and friends; else the body's first line; else who sent it. */
export function cleanSubject(subject: unknown, body: unknown, senderName: string): string {
  let s = String(subject ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 20; i++) {
    const n = s.replace(/^(re|fwd?|fw|aw|wg|tr|rv|enc)\s*(\[\d+\])?\s*:\s*/i, "");
    if (n === s) break;
    s = n;
  }
  if (!s) {
    const first = String(body ?? "").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith(">"));
    s = first ? first.slice(0, 80) : `Email from ${senderName || "someone"}`;
  }
  return s.slice(0, 500);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6}|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) { const n = parseInt(k.slice(2), 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    if (k.startsWith("#")) { const n = parseInt(k.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENTITIES[k] ?? m;
  });
}

/** Removes <tag …>…</tag> (head, style, script) and comments by scanning: no backtracking. */
function dropBlocks(html: string): string {
  let out = "";
  let i = 0;
  const lower = html.toLowerCase();
  while (i < html.length) {
    const lt = lower.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (lower.startsWith("<!--", lt)) {
      const end = lower.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const m = /^<(head|style|script|title)\b/.exec(lower.slice(lt, lt + 8));
    if (m) {
      const end = lower.indexOf(`</${m[1]}`, lt + 1);
      if (end < 0) { i = html.length; continue; }
      const gt = lower.indexOf(">", end);
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    out += "<";
    i = lt + 1;
  }
  return out;
}

const BLOCK_TAGS = new Set(["p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "blockquote", "section", "article",
  "header", "footer", "pre", "hr"]);

/** Plain text from an email's HTML. Links keep their address when it differs from their text. One pass over the tags. */
export function htmlToText(input: unknown): string {
  const s = dropBlocks(String(input ?? "").slice(0, MAX_HTML));
  // tags → text marks (links: \u0001url\u0002 text \u0003), by scanning
  let t = "";
  let i = 0;
  let gt = -2;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) { t += s.slice(i); break; }
    t += s.slice(i, lt);
    if (!/[a-z/!?]/i.test(s[lt + 1] ?? "")) { t += "<"; i = lt + 1; continue; }   // "a < b": not a tag
    if (gt !== -1 && gt <= lt) gt = s.indexOf(">", lt + 1);
    if (gt === -1) { t += s.slice(lt); break; }
    const nextLt = s.indexOf("<", lt + 1);
    if (nextLt >= 0 && nextLt < gt) { t += "<"; i = lt + 1; continue; }   // a "<" in the text
    const inner = s.slice(lt + 1, gt);
    const m = /^(\/?)([a-z][a-z0-9]*)/i.exec(inner);
    const name = m ? m[2].toLowerCase() : "";
    const closing = !!m?.[1];
    if (name === "br") t += "\n";
    else if (name === "li" && !closing) t += "\n• ";
    else if (BLOCK_TAGS.has(name)) t += "\n";
    else if (name === "td" || name === "th") t += " ";
    else if (name === "a" && closing) t += "\u0003";
    else if (name === "a") {
      const h = /\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/i.exec(inner);
      t += `\u0001${h ? h[1].replace(/^["']|["']$/g, "") : ""}\u0002`;
    }
    i = gt + 1;
  }
  // resolve the link marks in one pass
  let out = "";
  i = 0;
  while (i < t.length) {
    const st = t.indexOf("\u0001", i);
    if (st < 0) { out += t.slice(i); break; }
    out += t.slice(i, st);
    const mid = t.indexOf("\u0002", st);
    if (mid < 0) { i = st + 1; continue; }
    const end = t.indexOf("\u0003", mid);
    const url = decodeEntities(t.slice(st + 1, mid)).trim();
    const text = t.slice(mid + 1, end < 0 ? t.length : end);
    const plain = decodeEntities(text).trim();
    const bare = url.replace(/^mailto:/i, "");
    const show = /^(https?:|mailto:)/i.test(url) && bare !== plain && url !== plain;
    out += text + (show ? ` (${bare})` : "");
    i = end < 0 ? t.length : end + 1;
  }
  out = decodeEntities(out.replace(/[\u0001-\u0003]/g, "")).replace(/\r\n?/g, "\n").replace(/[ \t]{2,}/g, " ");
  return out.split("\n").map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Cuts an HTML reply at the quoted message: Gmail, Outlook and Apple Mail containers. */
export function stripQuotedHtml(html: unknown): string {
  const s = String(html ?? "").slice(0, MAX_HTML);
  const lower = s.toLowerCase();
  let cut = s.length;
  for (const marker of ['class="gmail_quote', "class='gmail_quote", 'id="divrplyfwdmsg"', 'id="appendonsend"', "<blockquote", 'class="yahoo_quoted']) {
    const at = lower.indexOf(marker);
    if (at >= 0) {
      const tagStart = marker.startsWith("<") ? at : lower.lastIndexOf("<", at);
      cut = Math.min(cut, tagStart < 0 ? at : tagStart);
    }
  }
  return s.slice(0, cut);
}

const QUOTE_HEADS = [
  /^on\b.{0,300}\bwrote:\s*$/i,
  /^-{2,}\s*original message\s*-{2,}/i,
  /^le\b.{0,300}\ba écrit\s?:\s*$/i,
  /^am\b.{0,300}\bschrieb.{0,100}:\s*$/i,
  /^el\b.{0,300}\bescribió:\s*$/i,
  /^op\b.{0,300}\bschreef.{0,100}:\s*$/i,
];
const SIGNATURES = [/^--\s?$/, /^sent from my\b/i, /^get outlook for\b/i, /^sent from outlook\b/i, /^sent from mail for windows\b/i,
  /^reply to this email to add a comment\b/i];

/** A reply's own text: everything before the quoted message, without trailing quotes or the signature. */
export function stripReply(text: unknown): string {
  const lines = String(text ?? "").slice(0, MAX_HTML).replace(/\r\n?/g, "\n").replace(CONTROL, "").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length && i < end; i++) {
    const l = lines[i].trim();
    if (QUOTE_HEADS.some((r) => r.test(l))) { end = i; break; }
    // "On Mon, 1 Dec 2026 at 09:00, Ann Smith <ann@x.com>" / "wrote:" over two lines
    if (/^on\b/i.test(l) && l.length < 300 && i + 1 < lines.length && /^.{0,200}\bwrote:\s*$/i.test(lines[i + 1].trim())) { end = i; break; }
    // an Outlook header block after a blank or underscore line
    if (/^from:\s.+/i.test(l) && (i === 0 || !lines[i - 1].trim() || /^_{5,}\s*$/.test(lines[i - 1].trim()))) {
      const next = lines.slice(i + 1, i + 5).map((x) => x.trim());
      if (next.some((x) => /^(sent|date|to|subject|cc):/i.test(x))) { end = i > 0 && /^_{5,}\s*$/.test(lines[i - 1].trim()) ? i - 1 : i; break; }
    }
    if (SIGNATURES.some((r) => r.test(lines[i]))) { end = i; break; }
  }
  const kept = lines.slice(0, end).filter((l) => !/^\s*>/.test(l));
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
