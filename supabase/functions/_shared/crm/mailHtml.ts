// ============================================================
// KANBO CRM — the formatting an email may carry. Pure, with no imports: the
// writing box cleans what's typed and pasted with it, and the server cleans
// it again before it's kept and before it goes, whatever the app did.
//
//   Kept: p br b strong i em u ul ol li blockquote, and a with an http(s) or
//   mailto address. Nothing else: no styles, classes, images or scripts.
//   What isn't allowed goes and its words stay, except in things nobody was
//   meant to read (scripts, styles, a page's head), which go altogether.
//
// The text is read once from start to end, so however odd it is it costs no
// more than its length. {{tokens}} are ordinary words here: tokens.ts fills
// them in (values escaped) and what comes out is cleaned once more.
// ============================================================

/** The longest formatted email: over this, the plain text goes on its own. */
export const MAIL_HTML_MAX = 400_000;

const INLINE = new Set(["b", "strong", "i", "em", "u", "a"]);
const BLOCK = new Set(["p", "ul", "ol", "li", "blockquote"]);
/** Other elements that start a new line: they become paragraphs. */
const AS_P = new Set(["div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "pre", "section", "article", "header", "footer", "address", "figure", "figcaption", "dt", "dd", "hr", "table"]);
/** Their contents aren't words. */
const SILENT = new Set(["script", "style", "head", "title", "template", "noscript", "iframe", "object", "svg", "math", "textarea", "select", "xmp", "noembed", "noframes"]);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", pound: "£", euro: "€", copy: "©", reg: "®", trade: "™", middot: "·", colon: ":", tab: "\t", newline: "\n" };
/** "&amp;", "&#39;" and the like → the character. What it doesn't know stays as it's written. */
export const decodeHtml = (s: string): string => s.replace(/&(?:#x([0-9a-f]{1,8})|#(\d{1,8})|([a-z]{2,8}));?/gi, (m, x: string | undefined, n: string | undefined, name: string | undefined) => {
  if (name) return NAMED[name.toLowerCase()] ?? m;
  const c = x ? parseInt(x, 16) : Number(n);
  return c > 0 && c < 0x110000 && !(c >= 0xd800 && c < 0xe000) ? String.fromCodePoint(c) : "";
});
/** Words made safe to stand in HTML, in the text or inside quotes. */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;"));

// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** A link's address if it may be kept: http, https or mailto. One that starts with a {{token}} waits until that's filled in. */
export function cleanHref(raw: string): string | null {
  // deno-lint-ignore no-control-regex
  const s = decodeHtml(raw).replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]+/g, (x) => (/^ +$/.test(x) ? " " : "")).trim().replace(/ /g, "%20").slice(0, 2000);
  if (/^https?:\/\/[^\s/\\?#%]/i.test(s) || /^https?:\/\/\{\{/i.test(s)) return s;
  if (/^mailto:[^\s:/\\]*[^\s]$/i.test(s)) return s;
  if (/^\{\{[^{}]+\}\}/.test(s)) return s;
  // "acme.com/prices", as people type it, or as a filled-in token leaves it
  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#]|$)/i.test(s)) return `https://${s}`;
  return null;
}

type Bit = { t: "text"; v: string } | { t: "open"; name: string; attrs: string } | { t: "close"; name: string };
/** The text as tags and words, in one pass. */
function* bits(html: string): Generator<Bit> {
  const n = html.length, lower = html.replace(/[A-Z]+/g, (x) => x.toLowerCase());      // (letter for letter: places must match)
  let at = 0;
  while (at < n) {
    const lt = html.indexOf("<", at);
    if (lt < 0) { yield { t: "text", v: html.slice(at) }; return; }
    if (lt > at) yield { t: "text", v: html.slice(at, lt) };
    if (html.startsWith("<!--", lt)) { const end = html.indexOf("-->", lt + 4); at = end < 0 ? n : end + 3; continue; }
    const c = html[lt + 1] ?? "";
    if (c === "!" || c === "?") { const end = html.indexOf(">", lt); at = end < 0 ? n : end + 1; continue; }
    const closing = c === "/", from = lt + (closing ? 2 : 1);
    if (!/[a-z]/i.test(html[from] ?? "")) { yield { t: "text", v: "<" }; at = lt + 1; continue; }      // "a < b"
    let i = from;
    while (i < n && !/[\s/>]/.test(html[i])) i++;
    const name = lower.slice(from, i), start = i;
    // to the tag's own ">", past any inside quotes
    for (let q = ""; i < n; i++) { const ch = html[i]; if (q) { if (ch === q) q = ""; } else if ((ch === '"' || ch === "'") && /[=\s]/.test(html[i - 1])) q = ch; else if (ch === ">") break; }
    at = i < n ? i + 1 : n;
    if (closing) { yield { t: "close", name }; continue; }
    if (SILENT.has(name)) { const end = lower.indexOf(`</${name}`, at); if (end < 0) return; const gt = html.indexOf(">", end); at = gt < 0 ? n : gt + 1; continue; }
    yield { t: "open", name, attrs: html.slice(start, i).slice(0, 8000) };
  }
}
const hrefOf = (attrs: string): string => { const m = /(?:^|[\s"'/])href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs); return m ? m[1] ?? m[2] ?? m[3] ?? "" : ""; };

/** An email's HTML with only what it may carry, every tag closed in its place. "" when there are no words in it. */
export function cleanMailHtml(html: string | null | undefined): string {
  if (typeof html !== "string" || !html) return "";
  const out: string[] = [], open: string[] = [];
  let words = false;
  const pop = () => out.push(`</${open.pop()}>`);
  /** close everything down to and including the last of these */
  const closeTo = (names: Set<string>, stop?: Set<string>) => {
    for (let i = open.length - 1; i >= 0; i--) { if (names.has(open[i])) { while (open.length > i) pop(); return; } if (stop?.has(open[i])) return; }
  };
  const P = new Set(["p"]), LI = new Set(["li"]), LISTS = new Set(["ul", "ol"]), HOLDERS = new Set(["ul", "ol", "li", "blockquote"]);
  /** straight inside a list there's nothing but its lines */
  const inLine = () => { const last = open[open.length - 1]; if (last === "ul" || last === "ol") { out.push("<li>"); open.push("li"); } };
  const start = (name: string, tag = `<${name}>`) => { if (open.length >= 60) return; out.push(tag); open.push(name); };
  for (const b of bits(html.replace(CONTROL, ""))) {
    if (b.t === "text") {
      const v = decodeHtml(b.v).replace(CONTROL, "");
      if (!v) continue;
      const last = open[open.length - 1];
      if ((last === "ul" || last === "ol") && !v.trim()) continue;                 // the spaces between a list's lines
      inLine();
      if (v.replace(/[\s\u200b\u200c\u200d\u2060]/g, "")) words = true;
      out.push(escapeHtml(v));
      continue;
    }
    const name = AS_P.has(b.name) ? "p" : b.name;
    if (b.t === "close") {
      if (name === "p") { closeTo(P, HOLDERS); continue; }
      if (name === "a" || INLINE.has(name)) { closeTo(new Set([name]), BLOCK); continue; }
      if (name === "li") { closeTo(LI, LISTS); continue; }
      if (BLOCK.has(name)) closeTo(new Set([name]));
      continue;
    }
    // a pasted table's cells keep a space between them
    if (name === "td" || name === "th") { const before = out[out.length - 1]; if (open.length && before && !/^<[^/]|\s$/.test(before)) out.push(" "); continue; }
    if (name === "br") { inLine(); out.push("<br>"); continue; }
    if (name === "p") { closeTo(P, HOLDERS); while (open.length && INLINE.has(open[open.length - 1])) pop(); inLine(); start("p"); continue; }
    if (name === "li") { closeTo(LI, LISTS); if (!open.some((x) => LISTS.has(x))) { closeTo(P, HOLDERS); start("ul"); } while (open.length && !LISTS.has(open[open.length - 1])) pop(); start("li"); continue; }
    if (name === "ul" || name === "ol" || name === "blockquote") { closeTo(P, HOLDERS); while (open.length && INLINE.has(open[open.length - 1])) pop(); inLine(); start(name); continue; }
    if (name === "a") {
      closeTo(new Set(["a"]), BLOCK);
      const href = cleanHref(hrefOf(b.attrs));
      if (href) { inLine(); start("a", `<a href="${escapeHtml(href)}">`); }
      continue;
    }
    // (Google Docs wraps everything it copies in a bold that says it isn't)
    if (INLINE.has(name) && !((name === "b" || name === "strong") && /font-weight:\s*(normal|400)/i.test(b.attrs))) { inLine(); start(name); }
  }
  while (open.length) pop();
  return words ? tidy(out.join("")) : "";
}
/** No empty marks left behind, nor blank paragraphs at either end. */
function tidy(s: string): string {
  for (let i = 0; i < 4; i++) { const next = s.replace(/<(b|strong|i|em|u|li|ul|ol|blockquote)><\/\1>|<a href="[^"]*"><\/a>/g, ""); if (next === s) break; s = next; }
  s = s.replace(/<p><\/p>/g, "").trim();
  for (let m = /^(?:<br>|<p>(?:\s|<br>)*<\/p>)\s*/.exec(s); m; m = /^(?:<br>|<p>(?:\s|<br>)*<\/p>)\s*/.exec(s)) s = s.slice(m[0].length);
  return s;
}

/** The same email in plain text: paragraphs apart, lists as lines, links with their address after them. */
export function mailHtmlText(html: string): string {
  const out: string[] = [], lists: { ordered: boolean; n: number }[] = [];
  let href = "", linkAt = 0;
  const gap = (n: number) => { while (out.length && /^[ \t]*$/.test(out[out.length - 1])) out.pop(); if (out.length) out.push("\n".repeat(n)); };
  for (const b of bits(cleanMailHtml(html))) {
    if (b.t === "text") { out.push(decodeHtml(b.v).replace(/[ \t\r\n]+/g, " ").replace(/\u00a0/g, " ")); continue; }
    if (b.name === "br") { if (b.t === "open") out.push("\n"); continue; }
    if (b.name === "a") {
      if (b.t === "open") { href = decodeHtml(hrefOf(b.attrs)); linkAt = out.length; continue; }
      const said = out.slice(linkAt).join("").trim(), bare = (x: string) => x.replace(/^(https?:\/\/|mailto:)/i, "").replace(/\/$/, "").toLowerCase();
      if (href && bare(href) !== bare(said)) out.push(` (${href.replace(/^mailto:/i, "")})`);
      href = "";
      continue;
    }
    if (b.name === "li") { if (b.t === "open") { gap(1); const l = lists[lists.length - 1]; if (l) l.n++; out.push(`${"  ".repeat(Math.max(0, lists.length - 1))}${l?.ordered ? `${l.n}. ` : "- "}`); } continue; }
    if (b.name === "ul" || b.name === "ol") { if (b.t === "open") { gap(lists.length ? 1 : 2); lists.push({ ordered: b.name === "ol", n: 0 }); } else { lists.pop(); gap(lists.length ? 1 : 2); } continue; }
    if (b.name === "blockquote") { gap(2); continue; }
    if (b.name === "p" && !(b.t === "open" && /^\s*(- |\d+\. )$/.test(out[out.length - 1] ?? ""))) gap(lists.length ? 1 : 2);
  }
  return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+(?=\S)/g, (m) => (/^\n( {2})+$/.test(m) ? m : "\n")).replace(/\n{3,}/g, "\n\n").trim();
}
/** The writer's own words, and the earlier email under them ("On 3 Dec 2026, Ann wrote:" and nothing but quoted lines to the end).
 *  What someone else wrote is never filled in or signed. */
export function splitQuote(text: string): { own: string; quoted: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // from the end: the quoted lines, then what stands above them, then who wrote it
  let i = lines.length;
  while (i > 0 && (!lines[i - 1].trim() || lines[i - 1].startsWith(">"))) i--;
  if (i === lines.length || !lines.slice(i).some((l) => l.startsWith(">"))) return { own: text, quoted: "" };
  while (i > 0 && /^(Subject|To|Cc): /.test(lines[i - 1])) i--;
  if (i === 0 || !WROTE.test(lines[i - 1])) return { own: text, quoted: "" };
  return { own: lines.slice(0, i - 1).join("\n"), quoted: lines.slice(i - 1).join("\n") };
}
const WROTE = /^On .{1,1000} wrote:\s*$/;
/** The same, in cleaned HTML: its line saying who wrote it, and the quote that runs to the end. */
export function splitQuoteHtml(html: string): { own: string; quoted: string } {
  const tail = "</blockquote>", end = html.trimEnd();
  if (!end.endsWith(tail)) return { own: html, quoted: "" };
  // the quote that closes last: back to where it opened
  let depth = 0, open = -1;
  const tags = [...end.matchAll(/<(\/?)blockquote>/g)];
  for (let n = tags.length - 1; n >= 0; n--) { depth += tags[n][1] ? 1 : -1; if (!depth) { open = tags[n].index!; break; } }
  const head = open < 0 ? "" : end.slice(0, open).trimEnd(), at = head.endsWith("</p>") ? head.lastIndexOf("<p>") : -1;
  if (at < 0 || !WROTE.test(mailHtmlText(head.slice(at)).split("\n")[0])) return { own: html, quoted: "" };
  return { own: html.slice(0, at), quoted: html.slice(at) };
}
/** Plain text as paragraphs: how a plain template opens in the writing box. */
export function textToMailHtml(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).filter((p) => p.trim()).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
}
