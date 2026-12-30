/* ============================================================
   KANBO CRM — Campaigns: HTML somebody pasted in. First it's made safe,
   and otherwise left as it was designed: its tables, style sheets, media
   queries and the parts only Outlook reads. Then what the old platform put
   there (its unsubscribe link, its names, "view in browser", its open
   counter) becomes ours or goes, and we say so.
   It's cut up as a browser cuts it, once from start to end, so however
   broken or hostile it is it costs no more than its length. Whatever isn't
   known to be harmless goes, and its words stay.
   Pure.
   ============================================================ */
import { decodeHtml, escapeHtml } from "../crm/mailHtml.ts";
import { meantField } from "./fields.ts";

/* ---------- cutting it up ---------- */
export interface Attr { name: string; /** as it's written, entities and all; null: it has none */ value: string | null }
export type Bit = { at: number; raw: string } & (
  | { t: "text" }
  | { t: "open"; name: string; attrs: Attr[]; /** nothing odd about how it's written: it can stay as it is */ plain: boolean }
  | { t: "close"; name: string }
  /** a style sheet, a script, a title: what's in it isn't HTML */
  | { t: "whole"; name: string; attrs: Attr[]; plain: boolean; /** its opening tag */ head: string; inner: string; ended: boolean }
  | { t: "comment"; inner: string; ended: boolean }
  /** <!doctype html>, <![endif]>, <?xml … > */
  | { t: "mark" });

const SPACE = /[\t\n\f\r ]/, WHOLE = new Set(["script", "style", "title", "textarea", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
/** One tag from its "<": where it ends, or -1 when it never does (and then a browser shows nothing more). */
function readTag(s: string, at: number): { name: string; attrs: Attr[]; plain: boolean; to: number } {
  const n = s.length, attrs: Attr[] = [];
  let i = at + (s[at + 1] === "/" ? 2 : 1), plain = true;
  const from = i;
  while (i < n && !SPACE.test(s[i]) && s[i] !== "/" && s[i] !== ">") i++;
  const name = s.slice(from, i).toLowerCase();
  if (!/^[a-z][a-z0-9:]*$/.test(name)) plain = false;
  for (;;) {
    let gap = false, slash = false;
    while (i < n && (SPACE.test(s[i]) || s[i] === "/")) { if (s[i] === "/") slash = true; else gap = true; i++; }
    if (i >= n) return { name, attrs, plain, to: -1 };
    if (s[i] === ">") return { name, attrs, plain, to: i + 1 };
    if (!gap || slash) plain = false;
    const start = i++;                                                        // (an "=" here begins a name)
    while (i < n && !SPACE.test(s[i]) && s[i] !== "/" && s[i] !== ">" && s[i] !== "=") i++;
    const a: Attr = { name: s.slice(start, i), value: null };
    let j = i;
    while (j < n && SPACE.test(s[j])) j++;
    if (s[j] === "=") {
      j++;
      while (j < n && SPACE.test(s[j])) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const end = s.indexOf(q, j + 1);
        if (end < 0) return { name, attrs, plain, to: -1 };
        a.value = s.slice(j + 1, end); i = end + 1;
        if (/[<>]/.test(a.value)) plain = false;
      } else {
        const start = j;
        while (j < n && !SPACE.test(s[j]) && s[j] !== ">") j++;
        a.value = s.slice(start, j); i = j;
        if (!a.value || /["'`=<]/.test(a.value)) plain = false;
      }
    }
    // (a browser reads the first of two with one name, and some mail apps the last: only one stays. And nobody means more than two hundred)
    if (attrs.length < 200 && /^[a-z_][\w:.-]*$/i.test(a.name) && !attrs.some((x) => x.name.toLowerCase() === a.name.toLowerCase())) attrs.push(a); else plain = false;
  }
}
/** The text as tags, words and comments, by HTML's own rules. */
export function* bitsOf(s: string): Generator<Bit> {
  const n = s.length, mark = /<(?=[a-z/!?])/gi;
  let at = 0;
  while (at < n) {
    mark.lastIndex = at;
    const lt = mark.exec(s)?.index ?? n;
    if (lt > at) { yield { t: "text", at, raw: s.slice(at, lt) }; at = lt; continue; }
    if (s.startsWith("<!--", at)) {
      // "<!-->" and "<!--->" are whole comments; the rest end at "-->" or "--!>"
      let to = s.startsWith(">", at + 4) ? at + 5 : s.startsWith("->", at + 4) ? at + 6 : 0, ended = true, inner = "";
      if (!to) { const end = /--!?>/g; end.lastIndex = at + 4; const m = end.exec(s); ended = !!m; to = m ? m.index + m[0].length : n; inner = s.slice(at + 4, m ? m.index : n); }
      yield { t: "comment", at, raw: s.slice(at, to), inner, ended }; at = to; continue;
    }
    const c = s[at + 1], letter = (x: string | undefined) => !!x && /[a-z]/i.test(x);
    if (c === "!" || c === "?" || (c === "/" && !letter(s[at + 2]))) {
      const end = s.indexOf(">", at + 2), to = end < 0 ? n : end + 1;
      yield { t: "mark", at, raw: s.slice(at, to) }; at = to; continue;
    }
    const tag = readTag(s, at);
    if (tag.to < 0) return;
    const raw = s.slice(at, tag.to), { name, attrs, plain } = tag;
    if (c === "/") { yield { t: "close", at, raw: plain && !attrs.length ? raw : `</${name}>`, name }; at = tag.to; continue; }
    if (!WHOLE.has(name)) { yield { t: "open", at, raw, name, attrs, plain }; at = tag.to; continue; }
    const end = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
    end.lastIndex = tag.to;
    const m = name === "plaintext" ? null : end.exec(s), inner = s.slice(tag.to, m ? m.index : n), gt = m ? s.indexOf(">", m.index) : -1, to = gt < 0 ? n : gt + 1;
    yield { t: "whole", at, raw: s.slice(at, to), name, attrs, plain, head: raw, inner, ended: !!m }; at = to;
  }
}
/** Marks a browser knows by name, and that an address or a style is made of: "javascript&colon;", "java&Tab;script:", "expression&lpar;". */
const MARKS: Record<string, string> = { colon: ":", tab: "\t", newline: "\n", lpar: "(", rpar: ")", sol: "/", bsol: "\\", semi: ";", comma: ",", period: ".", excl: "!", num: "#", percnt: "%", equals: "=", quest: "?", commat: "@", ast: "*", lcub: "{", lbrace: "{", rcub: "}", rbrace: "}", lsqb: "[", rsqb: "]", shy: "\u00ad", zerowidthspace: "\u200b", zwnj: "\u200c", zwj: "\u200d", nobreak: "\u2060" };
/** An attribute's words, as a browser reads them there: "&copy=2" in an address isn't a ©. */
export const attrWords = (s: string): string => s.replace(/&(?:#x0*([0-9a-f]+)|#0*(\d+)|([a-z][a-z0-9]{1,30}));?/gi, (m, x: string | undefined, n: string | undefined, name: string | undefined, at: number) => {
  if (name) return !m.endsWith(";") && s[at + m.length] === "=" ? m : (m.endsWith(";") ? MARKS[name.toLowerCase()] : undefined) ?? decodeHtml(m);
  return decodeHtml(x ? `&#x${x.slice(0, 7)};` : `&#${n!.slice(0, 7)};`);
});
export const attrOf = (attrs: readonly Attr[], name: string): string | null => { const a = attrs.find((x) => x.name.toLowerCase() === name); return a ? attrWords(a.value ?? "") : null; };
const inQuotes = (s: string): string => s.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A tag written out again. Attributes are as they stand in HTML. */
export const tagOf = (name: string, attrs: readonly Attr[], selfClosing = false): string => `<${name}${attrs.map((a) => ` ${a.name}${a.value === null ? "" : `="${inQuotes(a.value)}"`}`).join("")}${selfClosing ? " /" : ""}>`;

/* ---------- styles ---------- */
// deno-lint-ignore no-control-regex
const GAPS = /[\u0000-\u0020\u007f-\u00a0\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]+/g;
/** Styles with their comments gone and their escapes read, all in small letters without spaces: "exp/**\/ress\69on (" is "expression(". */
const cssWords = (s: string): string => s.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").replace(/\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([\s\S]))/gi, (_m, hex: string | undefined, c: string | undefined) => (hex ? decodeHtml(`&#x${hex};`) : c ?? "")).replace(GAPS, "").toLowerCase();
/** A style sheet's pieces, each up to its ";", "{" or "}", whatever is in its quotes, brackets and comments. */
export function* cssBits(css: string): Generator<{ s: string; end: "" | ";" | "{" | "}"; at: number }> {
  let from = 0, deep = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\\") i++;
    else if (c === "/" && css[i + 1] === "*") { const e = css.indexOf("*/", i + 2); i = e < 0 ? css.length : e + 1; }
    else if (c === '"' || c === "'") { for (i++; i < css.length && css[i] !== c && css[i] !== "\n"; i++) if (css[i] === "\\") i++; }
    else if (c === "(") deep++;
    else if (c === ")") deep = Math.max(0, deep - 1);
    else if (c === "}" || (!deep && (c === ";" || c === "{"))) { yield { s: css.slice(from, i), end: c, at: from }; from = i + 1; deep = 0; }
  }
  if (from < css.length) yield { s: css.slice(from), end: "", at: from };
}
const RUNS = /expression\(|(?:^|[^a-z-])(?:-ms-)?behavior:|-moz-binding:|(?:java|vb|live)script:/, PHOTO = /^data:image\/(?:png|gif|jpe?g|webp)[;,]/;
/** A declaration that could run something, or whose address isn't one on the web. */
function badStyle(words: string): boolean {
  if (RUNS.test(words)) return true;
  for (const [, to] of words.matchAll(/url\(["']?([^"')]*)/g)) { const scheme = /^([a-z][a-z0-9+.-]*):/.exec(to)?.[1]; if (scheme && scheme !== "http" && scheme !== "https" && !PHOTO.test(to)) return true; }
  return false;
}
const FONTS = /^@import(?:url\()?["']?(?:https?:)?\/\/fonts\.googleapis\.com\//;
type Note = (what: Went, name?: string, now?: string) => void;
/** A style sheet without anything that runs, or that's fetched from anywhere but the web's font library. */
export function cleanCss(css: string, note: Note = () => undefined): string {
  const out: string[] = [];
  for (const { s, end } of cssBits(css.replace(/<!--|-->/g, " "))) {
    const words = cssWords(s), sheet = words.replace(FONTS, "").includes("@import");
    if (!sheet && !badStyle(words)) { out.push(s, end); continue; }
    note(sheet ? "sheet" : "style");
    if (end === "{") out.push(".none", end); else if (end === "}") out.push(end);                 // (its brace has to stay, or the rules after it go wrong)
  }
  return out.join("").replace(/<(?=[/!?a-z])/gi, "< ");
}
function cleanDeclarations(css: string, note: Note): string {
  let out = "", bad = false;
  for (const { s, end } of cssBits(css)) { if (badStyle(cssWords(s))) { note("style"); bad = true; } else out += s + end; }
  return bad ? out : css;
}

/* ---------- making it safe ---------- */
type Went = "script" | "form" | "frame" | "film" | "drawing" | "sheet" | "style" | "base" | "refresh" | "address" | "note" | "tag" | "pixel" | "browser" | "forward" | "unsubscribe" | "company" | "name";
const KEEP = new Set(("html head body meta table thead tbody tfoot tr td th caption colgroup col div span p br hr h1 h2 h3 h4 h5 h6 a img b strong i em u s strike del ins small big sub sup font center blockquote pre code kbd samp tt var " +
  "ul ol li dl dt dd abbr acronym address cite dfn q bdo bdi time mark wbr nobr section article header footer main nav aside figure figcaption hgroup picture source map area").split(" "));
/** These go with everything in them. */
const SILENT: Record<string, Went> = { script: "script", noscript: "script", template: "script", iframe: "frame", noframes: "frame", noembed: "frame", object: "frame", applet: "frame", frameset: "frame", portal: "frame", fencedframe: "frame", svg: "drawing", math: "drawing", canvas: "drawing", textarea: "form", select: "form", datalist: "form", xmp: "tag", plaintext: "tag" };
/** These go and their words stay. */
const DROPPED: Record<string, Went> = { form: "form", input: "form", button: "form", fieldset: "form", legend: "form", label: "form", option: "form", optgroup: "form", output: "form", keygen: "form", isindex: "form", frame: "frame", embed: "frame", param: "frame", video: "film", audio: "film", track: "film", bgsound: "film", source: "film", image: "drawing", base: "base", link: "sheet" };
/** What another email tool calls a link of its own. */
const THEIR_LINK: Record<string, string> = { unsubscribe: "{{unsubscribe}}", preferences: "{{unsubscribe}}", webversion: "{{webversion}}", forwardtoafriend: "{{forward}}" };
const NEVER = new Set(["srcdoc", "formaction", "action", "method", "enctype", "ping", "manifest", "contenteditable", "autofocus", "accesskey", "is", "slot", "nonce", "integrity", "form", "popovertarget", "popover", "command", "commandfor", "classid", "codebase", "code", "archive", "seeksegmenttime", "autoplay", "download"]);
const PLACES = new Set(["href", "src", "background", "srcset", "poster", "cite", "longdesc", "data", "lowsrc", "dynsrc", "xlink:href", "o:href", "profile", "usemap"]);
const WORDS = /^(?:alt|title|summary|content|aria-.*)$/, RUNNING = new Set(["javascript", "vbscript", "livescript", "mocha", "data"]);
const METAS = /^(?:viewport|color-scheme|supported-color-schemes|format-detection|x-apple-disable-message-reformatting|theme-color|generator|author|robots)$/;
const CONDITION = /^\[if ([\w\s()|&!.]{1,100})\]>/i;

const schemeOf = (words: string): string | null => /^([a-z][a-z0-9+.-]*):/i.exec(words.replace(GAPS, ""))?.[1].toLowerCase() ?? null;
/** May this address stay where it is? */
function goodPlace(attr: string, words: string): boolean {
  if (attr === "srcset") return words.split(",").every((x) => { const s = schemeOf(x); return !s || s === "http" || s === "https"; });
  const scheme = schemeOf(words);
  if (!scheme || scheme === "http" || scheme === "https") return true;
  if (attr === "href") return scheme === "mailto" || scheme === "tel" || scheme === "sms";
  return attr === "src" && PHOTO.test(words.replace(GAPS, "").toLowerCase());
}
/** A tag that may stay, with only the attributes that may. Null: it goes. */
function safeTag(b: Extract<Bit, { t: "open" | "whole" }>, name: string, note: Note): string | null {
  const raw = b.t === "open" ? b.raw : b.head, attrs: Attr[] = [];
  let same = b.plain && name === b.name;
  for (const a of b.attrs) {
    const key = a.name.toLowerCase(), words = attrWords(a.value ?? "");
    const drop = (what?: Went) => { same = false; if (what) note(what); };
    if (/^on/.test(key)) { drop("script"); continue; }
    if (NEVER.has(key) || (key === "target" && words.toLowerCase() !== "_blank")) { drop(); continue; }
    if (key === "style") {
      const kept = cleanDeclarations(words, note);
      if (kept !== words) { same = false; if (kept.trim()) attrs.push({ name: a.name, value: escapeHtml(kept) }); continue; }
    } else if (PLACES.has(key) ? !goodPlace(key, words) : !WORDS.test(key) && RUNNING.has(schemeOf(words) ?? "")) { drop(RUNNING.has(schemeOf(words) ?? "") ? "script" : "address"); continue; }
    // what goes out is what was looked at: an "&…;" we read in one way and a browser in another would slip through
    const told = (key === "style" || PLACES.has(key)) && a.value?.includes("&") ? words.replace(/&/g, "&amp;") : a.value;
    if (told !== a.value) same = false;
    attrs.push(told === a.value ? a : { name: a.name, value: told });
  }
  if (name === "meta") {
    const is = attrOf(attrs, "http-equiv")?.trim().toLowerCase(), called = attrOf(attrs, "name")?.trim().toLowerCase();
    // it's sent in UTF-8, whatever it was written in
    if (is === "content-type" || attrOf(attrs, "charset") !== null) return '<meta charset="utf-8">';
    if (is !== undefined && is !== "x-ua-compatible") { if (is === "refresh") note("refresh"); return null; }
    if (is === undefined && !METAS.test(called ?? "")) return null;
  }
  return same ? raw : tagOf(name, attrs, /\/>$/.test(raw));
}
/** `outlook`: inside a comment only Outlook reads, where its own drawing tags may stand. */
function safe(html: string, note: Note, outlook = false): string {
  const out: string[] = [], once = new Set<string>(), ends = new Map<string, number>(), lower = html.replace(/[A-Z]+/g, (x) => x.toLowerCase());
  const closesAfter = (name: string, at: number) => { if (!ends.has(name)) ends.set(name, lower.lastIndexOf(`</${name}`)); return ends.get(name)! > at; };
  let skip: { name: string; deep: number } | null = null;
  for (const b of bitsOf(html)) {
    if (skip) {
      if (b.t === "open" && b.name === skip.name && !/\/>$/.test(b.raw)) skip.deep++;
      else if (b.t === "close" && b.name === skip.name && !--skip.deep) skip = null;
      continue;
    }
    switch (b.t) {
      case "text": out.push(b.raw.replace(/</g, "&lt;")); break;
      case "mark":
        if (/^<!\[(?:if [\w\s()|&!.]{1,100}|endif)\](?:--)?>$/i.test(b.raw)) out.push(b.raw);
        else if (/^<!doctype/i.test(b.raw) && !out.some((x) => x.trim())) out.push(/^<!doctype html(?:\s+(?:public|system)(?:\s+(?:"[^"<>]*"|'[^'<>]*')){1,2})?\s*>$/i.test(b.raw) ? b.raw : "<!doctype html>");
        break;
      case "comment": { const c = outlook ? "" : condition(b.inner, note); if (c) out.push(c); break; }
      case "whole":
        if (b.name === "title") { if (!once.has("title")) out.push(`<title>${b.inner.replace(/</g, "&lt;")}</title>`); once.add("title"); }
        else if (b.name === "style") { const css = cleanCss(b.inner, note), tag = safeTag(b, "style", note); if (tag && css.trim()) out.push(`${tag}${css}</style>`); }
        // (a well-known builder wraps Outlook's own settings in one, and without them it draws everything too large on a sharp screen)
        else if (b.name === "noscript" && outlook) out.push(`<noscript>${safe(b.inner, note, true)}</noscript>`);
        else note(SILENT[b.name] ?? "tag", b.name);
        break;
      case "open": {
        const { name } = b;
        if (SILENT[name]) { note(SILENT[name], name); if (!/\/>$/.test(b.raw) && closesAfter(name, b.at)) skip = { name, deep: 1 }; break; }
        if (THEIR_LINK[name]) { if (THEIR_LINK[name] === "{{unsubscribe}}") note("unsubscribe"); const tag = safeTag({ ...b, attrs: [{ name: "href", value: THEIR_LINK[name] }, ...b.attrs.filter((a) => a.name.toLowerCase() !== "href")] }, "a", note); if (tag) out.push(tag); break; }
        if (name === "link") {
          const to = attrOf(b.attrs, "href") ?? "", rel = (attrOf(b.attrs, "rel") ?? "").toLowerCase();
          if (/^https:\/\/fonts\.googleapis\.com\//i.test(to) && rel === "stylesheet") { const tag = safeTag(b, name, note); if (tag) out.push(tag); }
          else if (rel.includes("stylesheet") || !rel) note("sheet");
          break;
        }
        const film = name === "source" && attrOf(b.attrs, "srcset") === null, office = /^(?:[ovw]:[a-z][a-z0-9]*|xml)$/.test(name) && !/ole|object|script|frame|embed|applet/.test(name);
        if (film || !(KEEP.has(name) || (office && (outlook || name === "o:p")))) { note(DROPPED[name] ?? "tag", name); break; }
        if (name === "html" || name === "head" || name === "body") { if (once.has(name)) break; once.add(name); }
        const tag = safeTag(b, name, note);
        if (tag) out.push(tag);
        break;
      }
      case "close":
        if (THEIR_LINK[b.name]) out.push("</a>");
        else if (KEEP.has(b.name) || (/^(?:[ovw]:[a-z][a-z0-9]*|xml)$/.test(b.name) && (outlook || b.name === "o:p"))) out.push(b.raw);
        break;
    }
  }
  return out.join("");
}
/** A comment: kept when it's how Outlook is told something, with what's in it made safe too. A note somebody left themselves goes. */
function condition(inner: string, note: Note): string {
  if (/^\s*<!\[endif\]\s*$/i.test(inner)) return "<!--<![endif]-->";
  const head = CONDITION.exec(inner);
  if (!head) return "";
  const rest = inner.slice(head[0].length);
  if (/^\s*<!(?:--\s*)?$/.test(rest)) return `<!--${head[0]}<!-->`;
  const end = rest.toLowerCase().lastIndexOf("<![endif]"), ended = end >= 0 && !rest.slice(end + 9).trim(), body = safe(ended ? rest.slice(0, end) : rest, note, true);
  // what's been taken out can't be let join up what's left into the end of the comment
  if (/--!?>|<!--/.test(body)) { note("tag"); return ""; }
  return `<!--${head[0]}${body}${ended ? "<![endif]" : ""}-->`;
}

/* ---------- what the old platform left in it ---------- */
/** How other tools write "put something here", each with its words in one of the brackets. */
const TAG = /\*\|([^|*\r\n]{1,80})\|\*|\{\{\{?\s*(?:\$\{)?([^{}\r\n]{1,200})(?:\}\s*(\|[^{}\r\n]{1,120})?)?\}\}\}?|\{%-?([^%\r\n]{1,200})%\}|%%([^%\r\n]{1,80})%%|(?:<|&lt;)%-?([^%\r\n]{1,200})%(?:>|&gt;)|\[\[?([a-z][\w .:,'"=-]{1,80})\]\]?|\{\$([a-z_][^{}\r\n]{0,60})\}|\$\{([^{}\r\n]{1,80})\}|%([A-Z][A-Z0-9_:-]{2,40})%|\{([a-z][a-z0-9_]{2,60})\}/gi;
const TAG_ONLY = new RegExp(`^(?:${TAG.source})$`, "i");
/** What a replace() or an exec() found, as the words inside: the filter after "${…}" belongs to them. */
const insideOf = (m: ArrayLike<unknown>): string => { for (let i = 1; i <= 11; i++) if (i !== 3 && typeof m[i] === "string") return `${m[i]}${i === 2 && typeof m[3] === "string" ? m[3] : ""}`; return ""; };
/** Every tag in some words. (Not one with a brace too many beside it: what's meant there nobody knows, and the checks ask.) */
const eachTag = (s: string, as: (all: string, inside: string, at: number) => string): string => s.replace(TAG, (all: string, ...m: unknown[]) => {
  const at = m[11] as number;
  return (all[0] === "{" && s[at - 1] === "{") || (all.endsWith("}") && s[at + all.length] === "}") ? all : as(all, insideOf([all, ...m.slice(0, 11)]), at);
});
type Sort = "unsubscribe" | "browser" | "forward" | "company" | "pixel" | null;
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Our own way of writing a field: only these whole names are a link of the old platform's, for a brand may well have a field called "food_preferences". */
const OURS = /^\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|(?!\s*default\b)[^{}]*)?\}\}$/;
const OUR_LEAVE = /^(?:(?:hosted_?)?unsubscribe(?:_?(?:url|link))?|(?:email_?)?preferences?_?(?:url|link|center|centre|page)|(?:manage|update)_?preferences(?:_?(?:url|link))?)$/, OUR_BROWSER = /^(?:view_?(?:in_?)?(?:browser|online)|web_?(?:version|view))(?:_?(?:url|link))?$/, OUR_FORWARD = /^forward(?:_?to_?(?:a_?)?friend)?(?:_?(?:url|link))?$/, OUR_PIXEL = /^(?:open_?(?:tracking|tracker|pixel)|tracking_?pixel)(?:_?(?:url|link|image))?$/;
/** What a tag is there for, when it isn't somebody's name. */
function sortOf(all: string, inside: string): Sort {
  const mine = OURS.exec(decodeHtml(all));
  if (mine) return OUR_LEAVE.test(mine[1]) ? "unsubscribe" : OUR_BROWSER.test(mine[1]) ? "browser" : OUR_FORWARD.test(mine[1]) ? "forward" : OUR_PIXEL.test(mine[1]) ? "pixel" : null;
  const s = squash(decodeHtml(inside).replace(/\|.*$/s, "").replace(/["'“‘].*$/s, ""));
  if (/unsub|optout|preferenc|updateprofile|profilecent|subscriptioncent|manage(?:my|your)?(?:subscription|email|profile)/.test(s)) return "unsubscribe";
  if (/browser|webversion|webcopy|webview|onlineversion|viewonline|viewemail|^(?:archive|mirror)(?:page|link|url)?$|hostedversion/.test(s)) return "browser";
  if (/^forward/.test(s)) return "forward";
  if (/opentrack|openpixel|trackingpixel|opencounter|trackopen|openurl|beacon/.test(s)) return "pixel";
  return /^(?:list|html|organi[sz]ation|sender|company|account|member)\w{0,20}(?:contactinfo|address|addr|street|city|state|country|postcode|zip|busname)/.test(s) || /^(?:list|organi[sz]ation|sender)(?:company|name|phone|description)$|permissionreminder/.test(s) ? "company" : null;
}
/** An address that's nothing but a tag, as editors leave it: "http://*|UNSUB|*", "%7B%7Bunsubscribe%7D%7D". */
function tagIn(address: string): Sort {
  let s = address.trim().replace(/^https?:\/\/(?=\*\||\{|%|\[|<%)/i, "");
  if (/%(?:7B|5B|25)/i.test(s)) try { s = decodeURIComponent(s); } catch { /* as it's written, then */ }
  const m = TAG_ONLY.exec(s), inside = m && insideOf(m);
  // (no address of ours has a field in it, so here a few more words can't be somebody's own)
  return inside === null ? null : sortOf(s, inside) ?? (/^(?:archive|mirror|browser|hosted|online|web)(?:version|view|copy|page)?(?:url|link|page)?$/.test(squash(inside)) ? "browser" : null);
}
/** What they'd say when it's empty, however they wrote it: default:'there', default("there"), fallback=there. */
const elseOf = (s: string): string | null => /(?:default(?:_value|ifempty)?|fallback)\b[^"'“‘=]{0,60}[=:( ]\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”|‘([^’]*)’|([^"'|)\]}]+))/i.exec(s)?.slice(1).find((x) => x !== undefined)?.trim() ?? null;
const HELLO = /\b(?:hi|hey|hello|hiya|morning|afternoon|evening|welcome|thanks|thank you)\W{0,3}$/i;
const HELPER = /^\s*(?:defaultIfEmpty|default|ifEmpty|coalesce|capitali[sz]e|title(?:_?case)?|upper(?:_?case)?|lower(?:_?case)?|trim)\s+([\w.]+)(?=\s|$)/i;
/** Other tools' filters, which ours would take for the words to say when it's empty: "Hi capitalize". */
const FILTER = /^(?:capitali[sz]e|title(?:_?case)?|proper_?case|up_?case|down_?case|trim|strip|escape|safe)$/i, OUR_FORMAT = /^(?:date|number|currency|upper|lower)\b/i;
/** Their tag for somebody's name as our field. Null: it stays, and the checks say where it is. `before`: the words it follows. */
function theirName(all: string, inside: string, before: string): string | null {
  const s = decodeHtml(inside), look = /^\s*\w+\s*\|\s*lookup\s*:\s*["'“‘]([^"'”’]+)["'”’]/i.exec(s), helper = HELPER.exec(s), bar = s.search(/[|,]/), other = elseOf(s);
  const path = (look?.[1] ?? helper?.[1] ?? (bar < 0 ? s : s.slice(0, bar))).trim(), after = bar < 0 ? "" : s.slice(bar + 1).trim(), first = after.split("|")[0].trim();
  // (square brackets are how people write anything, so there it has to be a name)
  const key = /^[#/^>!]/.test(path) || (/^\[/.test(all) && !/name/i.test(path)) ? null : meantField(path, []);
  if (OURS.test(decodeHtml(all)) && !look && (key ?? path) === path && (!after || OUR_FORMAT.test(first) || (other === null && !FILTER.test(first)))) return null;
  const hello = HELLO.test(before), known = key ?? (hello && /^(?:(?:contact|subscriber|person|user|customer|member|recipient)[._])?(?:full_?)?name$/i.test(path) ? "first_name" : null), brace = /^\{\{/.test(all);
  if (!known) return other !== null && brace && /^[a-z][a-z0-9_]*$/.test(path) ? `{{${path}|${escapeHtml(other.replace(/[{}|]/g, ""))}}}` : null;
  // "{{{FIRST_NAME|there}}}" is one more way to say what to write instead
  const said = other ?? (brace && !helper && !look && after && !FILTER.test(first) && !/^[\w-]+(?:\s*[:(=]|\s+["'])|^["']/.test(after) ? after : known === "first_name" && hello ? "there" : null);
  return `{{${known}${said === null ? "" : `|${escapeHtml(said.replace(/[{}|]/g, ""))}`}}}`;
}

const BREAKS = new Set("table tr td th tbody thead div p br hr h1 h2 h3 h4 h5 h6 ul ol li body center section article header footer blockquote".split(" "));
const TROUBLE = /trouble|problem|difficult|can.?t (?:see|read|view)|cannot (?:see|read|view)|unable to|not (?:display|show|look|view)|images? (?:aren|not|blocked)|(?:view|read|see|open) (?:this|it|the|our)/i;
const px = (s: string | null | undefined): number => { const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(s ?? ""); return m ? Number(m[1]) : NaN; };
/** A picture nobody could see, there to count opens. (One that's hidden but has a class, or a size, is shown on phones.) */
function isCounter(attrs: readonly Attr[]): boolean {
  const style = attrOf(attrs, "style") ?? "", side = (name: string) => { const s = px(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;!]+)`, "i").exec(style)?.[1]); return Number.isNaN(s) ? px(attrOf(attrs, name)) : s; };
  return (side("width") <= 1 && side("height") <= 1) || (/(?:^|;)\s*display\s*:\s*none/i.test(style) && attrOf(attrs, "class") === null && !(side("width") > 1 || side("height") > 1));
}
function ours(html: string, note: Note): string {
  const bits = [...bitsOf(html)], out = bits.map((b) => b.raw);
  /** the words on one side of a place, up to whatever starts a new line, a link or a comment */
  const run = (from: number, by: -1 | 1): number[] => {
    const at: number[] = [];
    for (let i = from; i >= 0 && i < bits.length && Math.abs(i - from) < 200; i += by) { const b = bits[i]; if (b.t === "text") at.push(i); else if (!("name" in b) || b.name === "a" || BREAKS.has(b.name)) break; }
    return by < 0 ? at.reverse() : at;
  };
  const say = (at: number[]) => decodeHtml(at.map((i) => out[i]).join("")).replace(/\s+/g, " ").trim(), quiet = (s: string) => !/[\p{L}\p{N}]/u.test(s);
  const isLink = (b: Bit) => (b.t === "open" || b.t === "close") && b.name === "a";
  let inLink = false;
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i];
    if (b.t === "comment") {
      const m = CONDITION.exec(b.inner), rest = m ? b.inner.slice(m[0].length) : "";
      if (!m || !/[a-z]/i.test(rest.replace(/<!\[endif\]\s*$/i, ""))) continue;
      const body = ours(rest, note);
      out[i] = /--!?>|<!--/.test(body) ? "" : `<!--${m[0]}${body}-->`;
      continue;
    }
    if (b.t === "text") {
      if (!/[*{%[]/.test(b.raw)) continue;                    // (every way of writing one has one of these)
      out[i] = eachTag(b.raw, (all, inside, at) => {
        const sort = sortOf(all, inside);
        if (sort) note(sort);
        if (sort === "unsubscribe") { const said = /["'“‘]([^"'”’]{2,80})["'”’]/.exec(decodeHtml(inside))?.[1] ?? "Unsubscribe"; return inLink ? escapeHtml(said) : `<a href="{{unsubscribe}}">${escapeHtml(said)}</a>`; }
        if (sort) return "";
        const name = theirName(all, inside, (at < 40 ? say(run(i - 1, -1)) : "") + decodeHtml(b.raw.slice(Math.max(0, at - 40), at)));
        if (name !== null) note("name", all, name);
        return name ?? all;
      });
      continue;
    }
    if (b.t === "close" && b.name === "a") inLink = false;
    if (b.t !== "open") continue;
    if (b.name === "img" && (isCounter(b.attrs) || tagIn(attrOf(b.attrs, "src") ?? "") === "pixel")) { out[i] = ""; note("pixel"); continue; }
    const to = attrOf(b.attrs, "href"), sort = to === null ? null : tagIn(to);
    if (b.name === "a") inLink = true;
    if ((sort === "browser" || sort === "forward") && b.name === "a") {
      // the link goes with its words, and with what leads up to it: "Can't see this email?"
      let end = i + 1;
      while (end < bits.length && !isLink(bits[end])) end++;
      if (bits[end]?.t === "close") end++;
      for (let j = i; j < end; j++) { const x = bits[j]; if (x.t === "text" || isLink(x) || (x.t === "open" && x.name === "img") || (x.t === "comment" && !/^(?:\[if [^\]]*\]><!|<!\[endif\])$/i.test(x.inner))) out[j] = ""; }
      const before = run(i - 1, -1), after = run(end, 1), about = say(before), rest = say(after), led = quiet(about) || (about.length <= 160 && TROUBLE.test(about));
      if (led) for (const j of before) out[j] = "";
      // (between two other links one bar has to stay)
      if (led && rest.length <= 60 && (quiet(rest) ? !about || !quiet(about) || !rest : TROUBLE.test(rest) || /browser|online/i.test(rest))) for (const j of after) { out[j] = ""; bits[j] = { ...bits[j], raw: "" } as Bit; }
      inLink = false; note(sort); i = end - 1;
      continue;
    }
    if (sort === "browser" || sort === "forward") {
      // Outlook's copy of that button goes too, with the words inside it. (One that ends somewhere else stays, and goes nowhere)
      const end = bits.slice(i, i + 60).findIndex((x) => x.t === "close" && x.name === b.name);
      if (end > 0) out.fill("", i, i + end + 1); else out[i] = tagOf(b.name, b.attrs.filter((a) => a.name.toLowerCase() !== "href"), /\/>$/.test(b.raw));
      note(sort); i += Math.max(0, end);
      continue;
    }
    if (sort === "unsubscribe" && to !== "{{unsubscribe}}") { note("unsubscribe"); out[i] = tagOf(b.name, b.attrs.map((a) => (a.name.toLowerCase() === "href" ? { ...a, value: "{{unsubscribe}}" } : a)), /\/>$/.test(b.raw)); continue; }
    const attrs = b.attrs.map((a) => (/^(?:alt|title)$/i.test(a.name) && a.value ? { ...a, value: eachTag(a.value, (all, inside, at) => { const name = theirName(all, inside, decodeHtml(a.value!.slice(Math.max(0, at - 40), at))); if (name !== null) note("name", all, name); return name ?? all; }) } : a));
    if (attrs.some((a, n) => a.value !== b.attrs[n].value)) out[i] = tagOf(b.name, attrs, /\/>$/.test(b.raw));
  }
  return out.join("");
}

/* ---------- both, and what to say ---------- */
const SAID: [Went, (n: number, names: string[]) => string][] = [
  ["unsubscribe", (n) => (n === 1 ? "The old platform’s unsubscribe link. Ours is in its place" : `${n} of the old platform’s unsubscribe links. Ours are in their place`)],
  ["name", (n) => (n === 1 ? "The old platform’s tag for a name. Our field is in its place" : `${n} of the old platform’s tags for names. Our fields are in their place`)],
  ["browser", () => "The “view in browser” link. There’s no web page of this email"],
  ["forward", () => "The link to forward it. People do that from their own mail app"],
  ["company", () => "The old platform’s tags for a company’s details. Yours are in the footer"],
  ["pixel", () => "The old platform’s open counter, a picture nobody can see. We count opens ourselves"],
  ["script", (n) => (n === 1 ? "A script. Mail apps never run them" : `${n} scripts. Mail apps never run them`)],
  ["form", () => "A form. Mail apps don’t send them, so link to one on a web page"],
  ["frame", () => "Another page shown inside this one. Mail apps leave those out"],
  ["film", () => "A video or a sound. Use a picture that links to it"],
  ["drawing", () => "A drawing (SVG). Use a PNG or a JPEG instead"],
  ["sheet", () => "A style sheet kept on another website. Mail apps don’t fetch them"],
  ["style", () => "Styles that run code"],
  ["base", () => "A base address. Links and pictures need their whole address"],
  ["refresh", () => "An instruction to open another page"],
  ["address", (n) => (n === 1 ? "An address that isn’t a web page, an email or a phone number" : `${n} addresses that aren’t web pages, emails or phone numbers`)],
  ["tag", (_n, names) => `Tags mail apps don’t know${names.length ? `: ${names.slice(0, 5).join(", ")}${names.length > 5 ? " and others" : ""}` : ""}`],
];
export interface Cleaned { html: string; /** what was taken out, in words */ removed: string[]; /** their tags for names, and what's there now */ swapped: { was: string; now: string }[] }
const kept: { html: string; out: Cleaned }[] = [];
/** Pasted HTML made safe. Cleaning it again changes nothing. */
export function cleanEmailHtml(html: string): Cleaned {
  const was = kept.find((k) => k.html === html);          // (the preview, the checks and the size all ask about the same words)
  if (was) return was.out;
  const went = new Map<Went, { n: number; names: Set<string> }>(), swapped: Cleaned["swapped"] = [];
  const note: Note = (what, name, now) => { const w = went.get(what) ?? { n: 0, names: new Set<string>() }; w.n++; if (what === "tag" && name) w.names.add(name.replace(/[^a-z0-9:-]/g, "").slice(0, 30)); went.set(what, w); if (name && now) swapped.push({ was: name, now }); };
  // deno-lint-ignore no-control-regex
  let clean = (typeof html === "string" ? html : "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f\ufeff]/g, "");
  // (until nothing changes, which is the second time: what's been put in could make a tag with what stood beside it)
  for (let i = 0; i < 5; i++) { const next = ours(safe(clean, note), note).trim(); if (next === clean) break; clean = next; }
  const out = { html: clean, removed: SAID.flatMap(([what, say]) => { const w = went.get(what); return w ? [say(w.n, [...w.names].filter(Boolean))] : []; }), swapped };
  kept.unshift({ html, out }); kept.length = Math.min(kept.length, 3);
  return out;
}
