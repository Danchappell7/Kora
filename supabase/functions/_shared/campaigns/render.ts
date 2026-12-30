/* ============================================================
   KANBO CRM — Campaigns: drawing an email, from blocks or round HTML that
   was pasted in, and the same email in plain text.
   Classic Outlook on Windows draws with Word: tables, padding on cells and
   a width on every picture, and little else. Gmail drops the style sheet
   whenever it likes. So everything that matters is a table with its styles
   on it, and the sheet only makes a phone better.
   Pure.
   ============================================================ */
import { cleanHref, cleanMailHtml, decodeHtml, escapeHtml } from "../crm/mailHtml.ts";
import { type Attr, attrOf, attrWords, type Bit, bitsOf, cleanEmailHtml, cssBits, tagOf } from "./clean.ts";
import { asHtml, asText, keepHtml, mergeHtml, mergeInHtml, oneLine } from "./fields.ts";
import { type Align, type Block, type BrandLook, type Cell, type Content, DEFAULT_THEME, type FontId, type SocialKind, type Theme } from "./types.ts";

/* ---------- colours and type ---------- */
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const hexOr = <T>(c: unknown, or: T): string | T => (typeof c === "string" && HEX.test(c) ? (c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c).toLowerCase() : or);
const rgb = (c: string): number[] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const light = (c: string): number => { const [r, g, b] = rgb(c).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** How far apart two colours are (WCAG): 1 is the same, 21 is black on white, and words need 4.5. */
export function contrast(a: string, b: string): number { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
const mix = (a: string, b: string, share: number): string => { const x = rgb(a), y = rgb(b); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * share).toString(16).padStart(2, "0")).join("")}`; };
/** Words on a colour: the ones asked for when they can be read there, else white or near black. (On a middling grey only black itself will do.) */
export const inkOn = (bg: string, want: string): string => [want, "#ffffff", "#111111"].find((c) => contrast(c, bg) >= 4.5) ?? "#000000";
/** The same words, quieter, and still easy to read. */
export function quietOn(bg: string, want: string): string {
  const ink = inkOn(bg, want);
  for (let share = 0.45; share > 0.04; share -= 0.05) { const c = mix(ink, bg, share); if (contrast(c, bg) >= 4.7) return c; }
  return ink;
}

/** `outlook`: the one font it's told to use, for it can fall back to Times New Roman when it doesn't know the first of a list. */
export const FONTS: Record<FontId, { name: string; css: string; outlook: string }> = {
  system: { name: "Each device’s own", css: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", outlook: "'Segoe UI',Arial,sans-serif" },
  arial: { name: "Arial", css: "Arial,Helvetica,sans-serif", outlook: "Arial,sans-serif" },
  helvetica: { name: "Helvetica", css: "'Helvetica Neue',Helvetica,Arial,sans-serif", outlook: "Arial,sans-serif" },
  verdana: { name: "Verdana", css: "Verdana,Geneva,sans-serif", outlook: "Verdana,sans-serif" },
  trebuchet: { name: "Trebuchet", css: "'Trebuchet MS','Lucida Grande',Arial,sans-serif", outlook: "'Trebuchet MS',Arial,sans-serif" },
  georgia: { name: "Georgia", css: "Georgia,'Times New Roman',serif", outlook: "Georgia,serif" },
  times: { name: "Times", css: "'Times New Roman',Times,serif", outlook: "'Times New Roman',serif" },
};
/** One of a few by its name, or the one to use when there's no such name ("constructor" is something every object has). */
const oneOf = <K extends string, V>(all: Record<K, V>, name: unknown, or: K): V => all[typeof name === "string" && Object.prototype.hasOwnProperty.call(all, name) ? name as K : or];
const fontOf = (id: unknown) => oneOf(FONTS, id, "system");
/** A brand's theme, with ours wherever it's missing something. */
export function themeOf(look: BrandLook): Theme {
  const t: Partial<Theme> = look?.theme ?? {}, c = Number(t.corner);
  return { accent: hexOr(t.accent, DEFAULT_THEME.accent), ink: hexOr(t.ink, DEFAULT_THEME.ink), back: hexOr(t.back, DEFAULT_THEME.back), paper: hexOr(t.paper, DEFAULT_THEME.paper), font: t.font ?? "system", headingFont: t.headingFont ?? "system", corner: Number.isFinite(c) && t.corner !== undefined ? Math.min(999, Math.max(0, Math.round(c))) : DEFAULT_THEME.corner };
}

/* ---------- addresses ---------- */
const FILE = /^[\w-]+(?:\.[\w-]+)*\.(?:html?|php\d?|aspx?|jspx?|cfm|pdf|png|jpe?g|gif|webp|svg|css|js|txt|docx?|xlsx?)(?:[?#]|$)/i;
const MAILBOX = /^[^\s@/:?#<>"]+(?:@|%40)[^\s@/:?#<>"]+\.[a-z]{2,}$/i;
/** A name on the web, once it's been read as one. "a,example.co" and "a.example)" would be read as well, and are nowhere. */
const HOST = /^[\w-]+(?:\.[\w-]+)*\.(?:[a-z][a-z0-9-]+|\d+)\.?$/i;
/** An address as it can go in a link, or null: a web page, an email or a phone number, typed the way people type them. Never one with a field in it. */
export function addressOf(raw: unknown): string | null {
  // deno-lint-ignore no-control-regex
  const s = (typeof raw === "string" ? raw : "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, "").trim();
  if (!s || s.length > 2000 || /\{\{|\}\}|\*\||\|\*|%%/.test(s)) return null;
  // ("+44 (0)20 7946 0000": the 0 in brackets isn't rung)
  if (/^tel:|^\+?[\d\s()-]{7,}$/i.test(s)) { const n = s.replace(/^tel:/i, "").replace(/^(\s*\+[\d\s]+)\(0\)/, "$1").replace(/[^\d+]/g, ""); return /^\+?\d{3,20}$/.test(n) ? `tel:${n}` : null; }
  // (to nobody, but with something to say: "send this to a friend")
  const mail = /^mailto:([^?]*)(\?.+)?$/i.exec(s) ?? (MAILBOX.test(s) ? [s, s] : null), who = mail?.[1].split(/[,;]/).map((x) => x.trim());
  if (mail && who) return who.every((x) => MAILBOX.test(x)) || (mail[2] && !who.join("")) ? cleanHref(`mailto:${who.join(",")}${(mail[2] ?? "").replace(/[:/\\]/g, encodeURIComponent)}`.replace(/&/g, "&amp;")) : null;
  // "timetable.html" is a page beside another one, and an email has nothing beside it
  if (FILE.test(s)) return null;
  // (it's no HTML: "&copy=2" stays as it was typed)
  const to = cleanHref((s.startsWith("//") ? `https:${s}` : s).replace(/&/g, "&amp;"));
  if (!to) return null;
  try { return HOST.test(new URL(to).hostname) ? to.replace(/["<>`]/g, encodeURIComponent) : null; } catch { return null; }
}
const INSIDE = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml)(?:;[a-z0-9=-]+)*,[^"<>\s]+$/i;
/** Where a picture is: on the web, or in the address itself. (The demo has nowhere to put one. Mail apps don't show those, and the checks stop a real email that has one.) */
export function pictureOf(raw: unknown): string | null {
  if (typeof raw === "string" && /^data:/i.test(raw)) return INSIDE.test(raw) ? raw : null;
  const to = addressOf(raw);
  return to && /^https?:/i.test(to) ? to : null;
}

/* ---------- how it's drawn ---------- */
export interface Draw {
  look: BrandLook;
  /** a field, as it stands in the HTML */ h(field: string): string;
  /** a good address, as it goes out */ to(url: string): string;
  /** say which block is which: data-block */ mark?: boolean;
  /** on the designer's own page: nothing to press, nothing only Outlook reads */ canvas?: boolean;
  /** drawn narrow, without the help of a style sheet */ phone?: boolean;
}
/** What stands beside a block. Null: the edge of the email. Missing: not known, so the middle of it. */
export interface Beside { before?: Block | null; after?: Block | null }

const WIDE = 600, SIDE = 40, PHONE_SIDE = 24, GAP = 24, EDGE = 40, BAND = 32;
const OWN: Record<Block["type"], [number, number]> = { heading: [24, 6], text: [8, 8], button: [16, 16], image: [16, 16], logo: [24, 8], divider: [20, 20], space: [0, 0], social: [16, 16], columns: [8, 8] };
const fillOf = (b: Block | null | undefined): string | null => (b ? hexOr(b.fill, null) : null);
const within = (n: unknown, lo: number, hi: number): number | undefined => (typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined);
/** A picture as wide as the email runs to its edges. */
const isFlush = (b: Block | null | undefined): boolean => b?.type === "image" && (b.width ?? 100) >= 100 && !(b.w && b.w < 480);
/** The space above and below a block: its own setting, else what looks right where it is. */
export function spaceOf(b: Block, beside: Beside = {}, inColumn = false): { top: number; bottom: number } {
  const own = b.type === "heading" && b.size === "s" ? [16, 4] : oneOf(OWN, b.type, "text");
  const side = (n: number, next: Block | null | undefined): number => {
    if (inColumn) return next === null ? Math.min(n, 8) : n;
    if (b.type === "space") return 0;
    const flush = isFlush(b) && !fillOf(b);
    if (next === null) return flush ? 0 : EDGE;
    // a band of colour has room inside it, and so has what comes after it
    return next !== undefined && fillOf(next) !== fillOf(b) && next.type !== "space" ? Math.max(n, BAND) : next === undefined && fillOf(b) ? Math.max(n, BAND) : n;
  };
  return { top: within(b.top, 0, 80) ?? side(own[0], beside.before), bottom: within(b.bottom, 0, 80) ?? side(own[1], beside.after) };
}

const css = (o: Record<string, string | number | null | undefined | false>): string => Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== false && v !== "").map(([k, v]) => `${k}:${v}`).join(";");
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
const alignOf = (a: unknown, or: Align = "left"): Align => (a === "left" || a === "center" || a === "right" ? a : or);
const lines = (html: string): string => html.replace(/\r\n?|\n/g, "<br>");
/** One long address among the words would make the whole email wider than a phone: it breaks where the room ends. (Tables take no notice of overflow-wrap.) */
const BREAKS = { "word-break": "break-word" };
// deno-lint-ignore no-control-regex
const tidy = (s: unknown): string => (typeof s === "string" ? s : "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");

interface Place { /** the column's width in px */ wide: number; bg: string; ink: string; column: boolean }
const HEAD = { l: { tag: "h1", size: 32, line: 40, phone: [28, 36], space: "-0.4px" }, m: { tag: "h2", size: 24, line: 32, phone: [22, 30], space: "-0.2px" }, s: { tag: "h3", size: 18, line: 26, phone: [18, 26], space: "0" } } as const;
const TEXT = { s: [14, 22], m: [16, 26], l: [18, 30] } as const;

/** A link's opening tag, or a plain one with the same look where there's nowhere to go or nothing may be pressed. */
function linkTag(url: unknown, d: Draw, style: string, more = ""): string {
  const to = addressOf(url);
  return `<a${to && !d.canvas ? ` href="${escapeHtml(d.to(to))}"` : ""}${more} style="${style}">`;
}
/** Words from the designer, each part with its own styles: a mail app may drop the sheet, and Word doesn't pass a cell's down. */
function wordsHtml(html: string, d: Draw, p: Place, ink: string, size: readonly [number, number]): string {
  const t = themeOf(d.look), link = contrast(t.accent, p.bg) >= 4.5 ? t.accent : ink, line = css({ "font-size": `${size[0]}px`, "line-height": `${size[1]}px`, "mso-line-height-rule": "exactly" });
  const clean = cleanMailHtml(tidy(html)), tags = [...clean.matchAll(/<(\/?)([a-z]+)\b[^>]*>/g)];
  // the last thing in it leaves no space under itself: the block has its own
  let deep = 0, last = -1;
  for (const m of tags) { if (m[2] === "br") continue; if (m[1]) deep--; else { if (!deep) last = m.index!; deep++; } }
  let at = 0, out = "", inside = 0;
  const words = (s: string) => mergeInHtml(s, d.h);
  for (const m of tags) {
    out += words(clean.slice(at, m.index)); at = m.index! + m[0].length;
    const name = m[2], under = m.index === last ? "0" : "16px";
    if (name === "li" || name === "blockquote") inside += m[1] ? -1 : 1;
    if (m[1] || name === "br") { out += m[0]; continue; }
    const nested = inside > (name === "li" || name === "blockquote" ? 1 : 0);
    out += name === "p" ? `<p style="margin:0 0 ${nested ? "0" : under};${line}">`
      : name === "ul" || name === "ol" ? `<${name} style="margin:0 0 ${nested ? "0" : under};padding:0 0 0 24px">`
      : name === "li" ? `<li style="margin:0 0 6px;${line}">`
      : name === "blockquote" ? `<blockquote style="margin:0 0 ${under};padding:0 0 0 16px;border-left:3px solid ${mix(ink, p.bg, 0.75)}">`
      : name === "a" ? linkTag(attrWords(/href="([^"]*)"/.exec(m[0])?.[1] ?? ""), d, `color:${link};text-decoration:underline`)
      : m[0];
  }
  return out + words(clean.slice(at));
}
/** `wide`: in px, for Outlook. Everywhere else it's so much of the room it's in (`share`, per cent), up to `most` px: a column has more room on a phone, and the rest of the email less. */
function pictureHtml(o: { src: string; alt: string; wide: number; high?: number; align: Align; share?: number; most?: number }, p: Place): string {
  const margin = o.align === "center" ? "0 auto" : o.align === "right" ? "0 0 0 auto" : "0";
  return `<img src="${asHtml(o.src)}" alt="${o.alt}" width="${o.wide}"${o.high ? ` height="${o.high}"` : ""} style="${css({ display: "block", width: `${o.share ?? 100}%`, "max-width": `${o.most ?? o.wide}px`, height: "auto", margin, border: 0, outline: "none", "text-decoration": "none", "font-size": "14px", "line-height": "20px", color: p.ink })}">`;
}
export const SOCIAL_NAMES: Record<SocialKind, string> = { instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", youtube: "YouTube", linkedin: "LinkedIn", x: "X", website: "Website" };

/** What's inside a block's cell. Null: there's nothing of it to see. */
function inner(b: Cell, d: Draw, p: Place): string | null {
  const t = themeOf(d.look), font = fontOf(t.font).css, heading = fontOf(t.headingFont).css, ink = hexOr("color" in b ? b.color : null, p.ink);
  switch (b.type) {
    case "heading": {
      const h = oneOf(HEAD, b.size, "m"), size = d.phone ? h.phone : [h.size, h.line], text = tidy(b.text).trim();
      if (!text) return null;
      return `<${h.tag} class="k-${h.tag}" style="${css({ margin: 0, padding: 0, "font-family": heading, "font-size": `${size[0]}px`, "line-height": `${size[1]}px`, "mso-line-height-rule": "exactly", "font-weight": 700, "letter-spacing": h.space !== "0" && h.space, color: ink, "text-align": alignOf(b.align) })}">${lines(mergeHtml(text, d.h))}</${h.tag}>`;
    }
    case "text": {
      const size = oneOf<"s" | "m" | "l", readonly [number, number]>(TEXT, b.size, "m"), html = wordsHtml(b.html, d, p, ink, size);
      return html ? `<div style="${css({ "font-family": font, "font-size": `${size[0]}px`, "line-height": `${size[1]}px`, "mso-line-height-rule": "exactly", color: ink, "text-align": alignOf(b.align) })}">${html}</div>` : null;
    }
    case "button": {
      const label = tidy(b.label).trim();
      if (!label) return null;
      // a button that can't be told from what's behind it is turned round
      const asked = hexOr(b.color, null), lost = !asked && contrast(t.accent, p.bg) < 1.4, color = asked ?? (lost ? inkOn(p.bg, p.ink) : t.accent), on = hexOr(b.ink, null) ?? inkOn(color, lost ? p.bg : "#ffffff"), round = `${t.corner}px`;
      const a = css({ display: b.wide ? "block" : "inline-block", padding: "14px 28px", "font-family": font, "font-size": "16px", "line-height": "20px", "font-weight": 700, color: on, "text-align": "center", "text-decoration": "none", "border-radius": round });
      // (a table isn't moved by text-align: browsers go by its margin, and Outlook by the cell it's in)
      const align = b.wide ? "left" : alignOf(b.align), box = css({ "border-collapse": "separate", width: b.wide && "100%", margin: align === "center" ? "0 auto" : align === "right" && "0 0 0 auto" });
      return `<table ${TABLE}${b.wide ? ' width="100%"' : align === "center" ? ' align="center"' : ""} style="${box}"><tr><td align="center" bgcolor="${color}" style="${css({ "background-color": color, "border-radius": round, "mso-padding-alt": "14px 28px" })}">${linkTag(b.url, d, a)}${mergeHtml(oneLine(label), d.h)}</a></td></tr></table>`;
    }
    case "image": {
      const src = pictureOf(b.url);
      if (!src) return null;
      const flush = isFlush(b) && !p.column, share = within(b.width, 10, 100) ?? 100, room = flush ? WIDE : p.wide, align = alignOf(b.align, "center"), own = within(b.w, 1, 20000), wide = Math.max(1, Math.min(Math.round((room * share) / 100), own ?? room));
      const one = (src: string, alt: string, of: { w?: number; h?: number }, more = "") => {
        const w = within(of.w, 1, 20000), high = w && within(of.h, 1, 20000);
        const img = pictureHtml({ src, alt, wide, high: high ? Math.max(1, Math.round((wide * high) / w!)) : undefined, align, share, most: Math.min(own ?? WIDE, p.column ? WIDE : room) }, p);
        return addressOf(b.link) ? `${linkTag(b.link, d, `display:block;text-decoration:none;color:${p.ink}`, more)}${img}</a>` : img;
      };
      const first = one(src, mergeHtml(oneLine(tidy(b.alt)), d.h), b), rest = (Array.isArray(b.more) ? b.more : []).flatMap((m) => { const to = pictureOf(m?.url); return to ? [one(to, "", m, ' aria-hidden="true" tabindex="-1"')] : []; });
      // A tall one is several that touch: each in a row of its own, or Outlook would stand narrow ones side by side, and with no height to a line, or there'd be a gap under each. What it shows and where it goes is said once, by the first.
      return rest.length ? `<table ${TABLE} width="100%" style="width:100%">${[first, ...rest].map((x, i) => `<tr><td${i ? ' class="k-more"' : ""}${align === "left" ? "" : ` align="${align}"`} style="padding:0;font-size:0;line-height:0">${x}</td></tr>`).join("")}</table>` : first;
    }
    case "logo": {
      const src = pictureOf(d.look.logoUrl), wide = Math.min(p.wide, within(b.width, 40, 320) ?? 140), name = tidy(d.look.name).trim(), align = alignOf(b.align, "center");
      const what = src ? pictureHtml({ src, alt: asHtml(name), wide, align }, p)
        : `<div style="${css({ "font-family": heading, "font-size": "20px", "line-height": "28px", "mso-line-height-rule": "exactly", "font-weight": 700, color: p.ink, "text-align": align })}">${asHtml(name)}</div>`;
      return !name && !src ? null : addressOf(b.link) ? `${linkTag(b.link, d, `display:block;text-decoration:none;color:${p.ink}`)}${what}</a>` : what;
    }
    case "divider": return `<table ${TABLE} width="100%" style="width:100%"><tr><td height="1" style="${css({ height: "1px", "font-size": "1px", "line-height": "1px", "mso-line-height-rule": "exactly", "border-top": `1px solid ${hexOr(b.color, mix(p.ink, p.bg, 0.85))}` })}">&nbsp;</td></tr></table>`;
    case "space": { const h = within(b.height, 4, 120) ?? 32; return `<table ${TABLE} width="100%" style="width:100%"><tr><td height="${h}" style="${css({ height: `${h}px`, "font-size": "1px", "line-height": `${h}px`, "mso-line-height-rule": "exactly" })}">&nbsp;</td></tr></table>`; }
    case "social": {
      const all = (Array.isArray(b.links) ? b.links : []).filter((l) => l && Object.prototype.hasOwnProperty.call(SOCIAL_NAMES, l.kind) && (d.canvas || addressOf(l.url)));
      const one = css({ color: p.ink, "font-weight": 700, "text-decoration": "none", "white-space": "nowrap" });
      return all.length ? `<div style="${css({ "font-family": font, "font-size": "14px", "line-height": "24px", "mso-line-height-rule": "exactly", color: quietOn(p.bg, p.ink), "text-align": alignOf(b.align, "center") })}">${all.map((l) => `${linkTag(l.url, d, one)}${SOCIAL_NAMES[l.kind]}</a>`).join(" &nbsp;&middot;&nbsp; ")}</div>` : null;
    }
    default: return null;
  }
}
const alignHere = (b: Block): Align => ("align" in b ? alignOf(b.align, b.type === "image" || b.type === "logo" || b.type === "social" ? "center" : "left") : "left");
const marked = (b: Block, d: Draw): string => (d.mark && typeof b.id === "string" ? ` data-block="${asHtml(b.id)}"` : "");
/** Blocks, one under another, as rows. */
function rows(list: readonly Block[], d: Draw, p: Place): string {
  const seen = (Array.isArray(list) ? list : []).filter((b) => b && typeof b === "object").map((b) => ({ b, html: b.type === "columns" ? columns(b, d, p) : inner(b, d, { ...p, ...ground(b, d, p) }) })).filter((x): x is { b: Block; html: string } => x.html !== null);
  return seen.map(({ b, html }, i) => row(b, html, d, p, { before: seen[i - 1]?.b ?? null, after: seen[i + 1]?.b ?? null })).join("");
}
/** The colour under a block and the words that can be read on it. */
const ground = (b: Block, d: Draw, p: Place): { bg: string; ink: string } => { const bg = fillOf(b) ?? p.bg; return { bg, ink: inkOn(bg, themeOf(d.look).ink) }; };
function row(b: Block, html: string, d: Draw, p: Place, beside: Beside): string {
  const { top, bottom } = spaceOf(b, beside, p.column), side = p.column || isFlush(b) ? 0 : d.phone ? PHONE_SIDE : b.type === "columns" ? SIDE - GAP / 2 : SIDE, fill = fillOf(b), align = alignHere(b);
  return `<tr><td${marked(b, d)}${side && !d.canvas ? ' class="k-side"' : ""}${align === "left" ? "" : ` align="${align}"`}${fill ? ` bgcolor="${fill}"` : ""} style="${css({ padding: `${top}px ${side}px ${bottom}px`, "background-color": fill, "text-align": align, ...BREAKS })}">${html}</td></tr>`;
}
/** Two columns: side by side where there's room and one under the other where there isn't, whether or not the style sheet is read. */
function columns(b: Extract<Block, { type: "columns" }>, d: Draw, p: Place): string | null {
  const here = { ...p, ...ground(b, d, p), column: true }, share = b.split === "left" ? 2 / 3 : b.split === "right" ? 1 / 3 : 1 / 2, room = p.wide - GAP, left = d.phone ? p.wide : Math.round(room * share), right = d.phone ? p.wide : room - left;
  const cells = (list: Cell[], wide: number) => rows(list, d, { ...here, wide });
  const l = cells(b.left, left), r = cells(b.right, right);
  if (!l && !r) return null;
  // half the gap is on each side of both, so that one under the other they still begin where the words above them do
  // (the designer's page finds them by ".k-in", the left one first)
  const col = (html: string, wide: number, side: "l" | "r") => `<div class="k-col${side === "r" && l && r ? " k-r" : ""}" style="${css(d.phone ? { display: "block", width: "100%" } : { display: "inline-block", width: "100%", "max-width": `${wide + GAP}px`, "vertical-align": "top" })}"><table ${TABLE} width="100%" style="width:100%"><tr><td class="k-in" style="${css({ padding: d.phone ? (side === "l" ? "0 0 16px" : "0") : `0 ${GAP / 2}px`, "text-align": "left" })}">${html ? `<table ${TABLE} width="100%" style="width:100%">${html}</table>` : "&nbsp;"}</td></tr></table></div>`;
  const say = (x: string) => (d.canvas ? "" : `<!--[if mso]>${x}<![endif]-->`), cell = (w: number) => `<td width="${w}" valign="top" style="width:${w}px">`;
  return `<div style="font-size:0;line-height:0;text-align:left">${say(`<table ${TABLE} width="${p.wide + GAP}"><tr>${cell(left + GAP)}`)}${col(l, left, "l")}${say(`</td>${cell(right + GAP)}`)}${col(r, right, "r")}${say("</td></tr></table>")}</div>`;
}

/** One block on its own, as wide as it's asked for: under 480 px it's drawn as on a phone. */
export function drawBlock(b: Block, d: Draw, width = WIDE, beside: Beside = {}): string {
  const phone = width < 480, t = themeOf(d.look), at: Place = { wide: phone ? width - 2 * PHONE_SIDE : WIDE - 2 * SIDE, bg: t.paper, ink: inkOn(t.paper, t.ink), column: false }, here = { ...d, phone };
  if (!b || typeof b !== "object") return "";
  const html = b.type === "columns" ? columns(b, here, at) : inner(b, here, { ...at, ...ground(b, here, at) });
  return html === null ? "" : `<table ${TABLE} width="100%" style="width:100%;border-collapse:collapse">${row(b, html, here, at, beside)}</table>`;
}

/* ---------- the end of every email ---------- */
const flat = (s: unknown): string => tidy(s).split(/[\r\n]+/).map((x) => x.trim().replace(/[,.]+$/, "")).filter(Boolean).join(", ");
/** Who it's from in law, in one line: "Acme Ltd, company number 01234567. Registered office: 1 Example Street, Exampletown." */
export function companyLine(l: BrandLook): string {
  const no = flat(l.companyNo), office = flat(l.registeredOffice), post = flat(l.postalAddress), same = office.toLowerCase().replace(/\W+/g, "") === post.toLowerCase().replace(/\W+/g, "");
  const who = [flat(l.company) || flat(l.name), no && `company number ${no}`].filter(Boolean).join(", ");
  return [who, office && (same ? `Registered office and postal address: ${office}` : `Registered office: ${office}`), !same && post && (office ? `Postal address: ${post}` : post)].filter(Boolean).map((x) => `${x}.`).join(" ");
}
export const becauseLine = (l: BrandLook): string => `You’re getting this because you agreed to hear from ${flat(l.name) || flat(l.company) || "us"}.`;
/** What our own words are told when they stand under somebody else's design. "all" undoes whatever their sheet says of every <a>. Gmail doesn't know it, so what Gmail does know, and could hide or garble them with, is said by name. */
const FIRM = { display: "inline", background: "none", border: 0, margin: 0, padding: 0, float: "none", visibility: "visible", opacity: 1, zoom: 1, "mix-blend-mode": "normal", direction: "ltr", "unicode-bidi": "normal", "writing-mode": "horizontal-tb", "text-transform": "none", "letter-spacing": "normal", "word-spacing": "normal", "font-size-adjust": "none" };
const BOX = { ...FIRM, ...BREAKS, display: "block", width: "auto", height: "auto", "min-width": 0, "min-height": 0, "max-width": "none", "max-height": "none", overflow: "visible", columns: "auto", "white-space": "normal", "text-indent": 0 };
const firm = (o: Record<string, string | number>): string => Object.entries(o).map(([k, v]) => `${k}:${v}!important`).join(";");
/** The company, why they get this, and the way out. `own`: it stands under somebody else's design, so it brings its own colours, and nothing in their style sheet may hide it. `page`: the colour that design stands on, when it says. */
function footHtml(d: Draw, leave: string, own: boolean, page: string | null = null): string {
  const t = themeOf(d.look), back = page ?? t.back, ink = quietOn(back, t.ink), name = asHtml(flat(d.look.name)), why = asHtml(becauseLine(d.look)), law = asHtml(companyLine(d.look)), privacy = addressOf(d.look.privacyUrl);
  const type = { "font-family": fontOf(t.font).css, "font-size": "13px", "line-height": "20px", color: ink, "text-align": "center" }, a = { color: ink, "text-decoration": "underline" }, cell = `<td align="center" bgcolor="${back}" style="${css({ padding: "24px 24px 40px", "background-color": back, ...BREAKS })}">`;
  const links = (style: string) => [[leave, "Unsubscribe"], [leave, "Choose what you get"], ...(privacy ? [[d.to(privacy), "Privacy"]] : [])].map(([href, words]) => `<a href="${escapeHtml(href)}" ${style}>${words}</a>`).join(" &nbsp;&middot;&nbsp; ");
  if (!own) {
    const p = (words: string, under: number, more: Record<string, string | number> = {}) => `<p style="${css({ margin: `0 0 ${under}px`, ...type, ...more })};mso-line-height-rule:exactly">${words}</p>`;
    return `<table ${TABLE} width="100%" style="width:100%;max-width:${WIDE}px"><tr>${cell}${name ? p(name, 4, { "font-weight": 700 }) : ""}${p(why, 4)}${p(links(`style="${css(a)}"`), 12, { "line-height": "24px" })}${p(law, 0)}</td></tr></table>`;
  }
  // As few tags as will do, and no table but Outlook's: its rows are one more thing to hide. And in front of anything they lay over it, and never narrower than can be read.
  // (classic Outlook skips a style marked important, so what it needs is said first, without)
  const tag = (o: Record<string, string | number>, kind: object, all: "initial" | "revert" = "revert", more = {}) => `class="k-foot" style="${css(o)};${firm({ all, ...kind, ...o, ...more })}"`, b = { color: ink, "font-weight": 700, "font-size": "13px" };
  const words = `${name ? `<b ${tag(b, FIRM)}>${name}</b><br>` : ""}${why}<br>${links(tag({ ...a, "font-size": "13px", "line-height": "28px" }, FIRM))}<br>${law}`;
  return `<!--[if mso]><table ${TABLE} width="100%"><tr>${cell}<table ${TABLE} width="${WIDE}"><tr><td><![endif]--><div ${tag({ background: back, padding: "24px 24px 40px" }, BOX, "initial", { width: "100%", "min-width": "240px", "max-width": "100vw", "box-sizing": "border-box", clear: "both", position: "relative", "z-index": 2147483647 })}>` +
    `<div ${tag({ margin: "0 auto", ...type }, BOX, "revert", { "max-width": `${WIDE}px` })}>${words}</div></div><!--[if mso]></td></tr></table></td></tr></table><![endif]-->`;
}
function footText(d: Draw, leave: string): string {
  const privacy = addressOf(d.look.privacyUrl);
  return [asText(becauseLine(d.look)), `Unsubscribe, or choose what you get: ${leave}`, privacy && `Privacy: ${d.to(privacy)}`, "", asText(companyLine(d.look))].filter((x) => x !== null).join("\n");
}

/* ---------- the whole of it ---------- */
export interface Email extends Draw { content: Content; /** where "Unsubscribe" goes */ leave: string; /** the open picture's address */ pixel: string | null }
const HIDDEN = "display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all";
/** What comes first in the body: the grey line after the subject, and the open picture. (At the bottom it's cut off with the rest of a long email.) */
function opening(e: Email): string {
  const preview = oneLine(tidy(e.content.preview));
  return `${preview ? `<div style="${HIDDEN}">${mergeHtml(preview, e.h)}</div>` : ""}${e.pixel ? `<img src="${escapeHtml(e.pixel)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` : ""}`;
}
const OFFICE = "<!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->";
const META = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">';
const titleOf = (e: Email): string => `<title>${mergeHtml(oneLine(tidy(e.content.subject)), e.h)}</title>`;

function designed(e: Email): { before: string; foot: string; after: string } {
  const t = themeOf(e.look), ink = inkOn(t.paper, t.ink), font = fontOf(t.font), heading = fontOf(t.headingFont);
  const body = rows(e.content.design?.blocks ?? [], e, { wide: WIDE - 2 * SIDE, bg: t.paper, ink, column: false });
  // two sheets: Gmail drops a whole one over a single thing it doesn't know, and the phone's mustn't go with the rest. (Never two braces together, not even here)
  const phone = `@media only screen and (max-width:620px){.k-out{padding:0!important}.k-side{padding-left:${PHONE_SIDE}px!important;padding-right:${PHONE_SIDE}px!important}.k-col{display:block!important;width:100%!important;max-width:100%!important}.k-in{padding-left:0!important;padding-right:0!important}.k-r{padding-top:16px!important}.k-h1{font-size:${HEAD.l.phone[0]}px!important;line-height:${HEAD.l.phone[1]}px!important}.k-h2{font-size:${HEAD.m.phone[0]}px!important;line-height:${HEAD.m.phone[1]}px!important} }`;
  const rest = `:root{color-scheme:light only;supported-color-schemes:light only}body{width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}img{-ms-interpolation-mode:bicubic}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}`;
  const outlook = `<!--[if mso]><style>body,table,td,div,p,a,li{font-family:${font.outlook}!important}h1,h2,h3{font-family:${heading.outlook}!important}</style><![endif]-->`;
  // ("light only" is said on the table too: an app that throws the head away and darkens the rest would turn dark words on a yellow button white)
  const before = `<!doctype html><html lang="en-GB" xmlns:o="urn:schemas-microsoft-com:office:office"><head>${META}<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">${titleOf(e)}${OFFICE}<style>${phone}</style><style>${rest}</style>${outlook}</head>` +
    `<body style="margin:0;padding:0;background-color:${t.back}">${opening(e)}<table ${TABLE} width="100%" bgcolor="${t.back}" lang="en-GB" style="width:100%;color-scheme:light only;background-color:${t.back}"><tr><td class="k-out" align="center" style="padding:24px 12px 0">` +
    `<!--[if mso]><table ${TABLE} width="${WIDE}"><tr><td><![endif]--><table ${TABLE} width="100%" bgcolor="${t.paper}" style="width:100%;max-width:${WIDE}px;background-color:${t.paper}">${body || `<tr><td style="padding:${EDGE}px">&nbsp;</td></tr>`}</table>`;
  return { before, foot: footHtml(e, e.leave, false), after: "<!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>" };
}

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" ")), PAGE = new Set(["html", "head", "body"]);
/** A paragraph left open ends by itself where one of these begins. */
const BLOCKS = new Set("address article aside blockquote center dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section ul".split(" "));
const CELLS = new Set("table caption colgroup thead tbody tfoot tr td th".split(" ")), MARKS = new Set("a b big code em font i nobr s small strike strong tt u".split(" "));
/** Which tags may still be open, going by a browser's own rules: an end tag does nothing across the edge of a cell, nor one for a span across a block. Rather one too many than too few, for closing what's closed already does nothing. */
function stillOpen(): { start(name: string): void; end(name: string): void; closed(): string } {
  const at = new Map<string, number[]>(), last = (name: string): number => { const all = at.get(name); return all?.length ? all[all.length - 1] : -1; }, over = (names: Set<string>, n: number) => { for (const x of names) if (last(x) > n) return true; return false; };
  let next = 0;
  return {
    start(name) {
      if (BLOCKS.has(name)) at.get("p")?.pop();
      if (!VOID.has(name) && !PAGE.has(name)) { const all = at.get(name); if (all) all.push(next++); else at.set(name, [next++]); }
    },
    end(name) {
      if (CELLS.has(name)) at.get("p")?.pop();                  // (the one that isn't harmless: "</p>" by itself is an empty paragraph)
      const n = last(name);
      if (CELLS.has(name) ? name === "table" || last("table") < n : !over(CELLS, n) && (BLOCKS.has(name) || MARKS.has(name) || !over(BLOCKS, n))) at.get(name)?.pop();
    },
    closed: () => [...at].flatMap(([name, all]) => all.map((n) => ({ n, name }))).sort((a, b) => b.n - a.n).map(({ name }) => `</${name}>`).join(""),
  };
}
/** The colour a pasted page gives itself, if its <body> says one plainly. */
function pageColour(attrs: readonly Attr[]): string | null {
  const said = [...(attrOf(attrs, "style") ?? "").matchAll(/(?:^|;)\s*background(?:-color)?\s*:([^;]*)/gi)].pop()?.[1] ?? attrOf(attrs, "bgcolor") ?? "", m = /rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)/i.exec(said);
  return hexOr(m ? `#${m.slice(1).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}` : /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/i.exec(said)?.[0], null);
}
/** A pasted style sheet: never two braces together, and no "::after" of theirs on our footer or on the page itself, for nothing said on a tag can undo one. (One written so that it can't be told what it is goes.) */
const sheet = (s: string): string => [...cssBits(s)].map(({ s, end }) => {
  const plain = s.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  return (end !== "{" ? s : /(?:^|[^\\]):[\w-]*\\/.test(plain) ? ".none" : /:(?:before|after|first-)/i.test(plain) ? plain.replace(/::?(?:before|after|first-l(?:ine|etter))\b/gi, ":not(.k-foot)$&") : s) + end;
}).join("").replace(/\{(?=\{)/g, "{ ").replace(/\}(?=\})/g, "} ");
const PAGE_FIRM = firm({ display: "block", position: "static", height: "auto", "max-height": "none", overflow: "visible", columns: "auto", "writing-mode": "horizontal-tb", contain: "none", transform: "none", zoom: 1, opacity: 1, "-webkit-mask": "none", mask: "none", "clip-path": "none" });
/** A pasted page's <html> or <body>, theirs or one a mail app would think there. What hides it, cuts it off, moves it or keeps it from scrolling does the same to our footer, so it says it does none of that. And it says so first: what they wrote may end in the middle of a comment or a bracket. */
function pageTag(name: "html" | "body", attrs: readonly Attr[] = []): string {
  const style = (attrOf(attrs, "style") ?? "").replace(/!\s*important\b/gi, ""), ours = (name: string, value: string): Attr => ({ name, value: keepHtml(escapeHtml(value)) });       // (nothing of theirs overrules it)
  return tagOf(name, [...attrs.filter((a) => !/^(?:class|style)$/i.test(a.name)), ours("class", `${attrOf(attrs, "class") ?? ""} k-foot`.trim()), ours("style", `${PAGE_FIRM}${style && !style.includes("!") ? `;${style}` : ""}`)]);
}
/** Pasted HTML, clean and with our own links, fields, opening and footer in their places. The rest stays as it was written, but for what would hide the footer. */
function pasted(e: Email): { before: string; foot: string; after: string } {
  const bits = [...bitsOf(cleanEmailHtml(e.content.html ?? "").html)], places = new Set<string>();
  for (const b of bits) if (b.t === "open") for (const k of ["id", "name"]) { const v = attrOf(b.attrs, k); if (v) places.add(v); }
  const tag = (b: Extract<Bit, { t: "open" }>): string => {
    let same = !/[{}]/.test(b.raw);
    const attrs = b.attrs.flatMap((a): Attr[] => {
      const key = a.name.toLowerCase();
      if (key === "href" && b.name !== "link") {
        same = false;
        const words = attrWords(a.value ?? "").trim();
        if (words === "{{unsubscribe}}") return [{ ...a, value: escapeHtml(e.leave) }];
        if (/^#./.test(words) && places.has(words.slice(1))) return [a];
        const to = addressOf(words);
        return to ? [{ ...a, value: escapeHtml(e.to(to)) }] : [];
      }
      // (an address without its "https:" is a page's shorthand, and a mail app has no page to take it from)
      if ((key === "src" || key === "background") && a.value?.startsWith("//")) { same = false; return [{ ...a, value: `https:${keepHtml(a.value)}` }]; }
      return a.value && /[{}]/.test(a.value) ? [{ ...a, value: key === "alt" || key === "title" ? mergeInHtml(a.value, e.h) : keepHtml(a.value) }] : [a];
    });
    if (b.name === "body" || b.name === "html") return pageTag(b.name, attrs);
    return same ? b.raw : tagOf(b.name, attrs, /\/>$/.test(b.raw));
  };
  const drawn = (b: Bit): string => {
    switch (b.t) {
      case "text": return mergeInHtml(b.raw, e.h);
      case "open": return tag(b);
      case "whole": return b.name === "title" ? `<title>${mergeInHtml(b.inner, e.h)}</title>` : `${b.head}${b.name === "style" ? sheet(b.inner) : [...bitsOf(b.inner)].map(drawn).join("")}</${b.name}>`;
      // what only Outlook reads has links and names in it too
      case "comment": { const m = /^\[if [^\]]{1,100}\]>/i.exec(b.inner), rest = m ? b.inner.slice(m[0].length) : ""; return m && /<[a-z]|[{}]/i.test(rest) ? `<!--${m[0]}${[...bitsOf(rest)].map(drawn).join("")}-->` : b.raw; }
      default: return b.raw;
    }
  };
  // where the body starts. A piece of a page gets the rest of one round it, its style sheets at the top where Gmail reads them
  const find = (t: "open" | "close", name: string) => bits.findIndex((b) => b.t === t && b.name === name), page = ["body", "html", "head"].some((x) => find("open", x) >= 0);
  let start = find("open", "body") >= 0 ? find("open", "body") : find("close", "head");
  // (no "<body>" and no "</head>": it starts after whatever belongs in a head)
  if (page && start < 0) for (start = Math.max(find("open", "html"), find("open", "head")); start + 1 < bits.length; start++) { const b = bits[start + 1]; if (b.t === "text" ? b.raw.trim() : b.t === "close" || (b.t === "open" && !["meta", "link", "head"].includes(b.name))) break; }
  const open = stillOpen(), out: string[] = [];
  let styles = "", hidden = 0, colour: string | null = null;
  const first = bits.findIndex((b) => b.t === "open");
  bits.forEach((b, i) => {
    if (b.t === "open") { open.start(b.name); if (b.name === "body") colour ??= pageColour(b.attrs); }
    // (mail apps go on with the body whatever comes after its end, and our footer has to come last)
    if (b.t === "close") { if (b.name === "body" || b.name === "html") return; open.end(b.name); }
    if (b.t === "comment" || b.t === "mark") hidden = /\[if [^\]]*\]>(?:<!-->)?$/i.test(b.raw) ? hidden + 1 : /<!\[endif\]/i.test(b.raw) && !/^<!--\[if/i.test(b.raw) ? Math.max(0, hidden - 1) : hidden;
    if (!page && b.t === "whole") { if (b.name === "style") styles += drawn(b); return; }
    // (a page may leave out its <html> or its <body>, and a mail app thinks them there)
    if (page && i === first && b.t === "open" && b.name !== "html") out.push(pageTag("html"));
    out.push(drawn(b));
    if (page && i === start) out.push(find("open", "body") < 0 ? pageTag("body") : "", opening(e));
  });
  let before = out.join("");
  if (!page) before = `<!doctype html>${pageTag("html", [["lang", "en-GB"], ["xmlns:v", "urn:schemas-microsoft-com:vml"], ["xmlns:o", "urn:schemas-microsoft-com:office:office"]].map(([name, value]) => ({ name, value })))}<head>${META}${titleOf(e)}${OFFICE}${styles}</head>${pageTag("body", [{ name: "style", value: "margin:0;padding:0" }])}${opening(e)}${before.replace(/^\s*<!doctype[^>]*>/i, "")}`;
  // whatever may have been left open is closed first, or the footer could end up inside something hidden, or be nothing at all in Outlook.
  before += open.closed() + "<!--<![endif]-->".repeat(hidden);
  return { before, foot: footHtml(e, e.leave, true, colour), after: "</body></html>" };
}

/** The finished email. In the text a field is written as it is in the HTML, so whoever numbered them turns {{h0}} into {{t0}}. */
export function drawEmail(e: Email): { html: string; text: string } {
  const { before, foot, after } = e.content.html !== null && e.content.html !== undefined ? pasted(e) : designed(e);
  return { html: before + foot + after, text: `${textOf(before)}\n\n${footText(e, e.leave)}\n`.replace(/^\s+/, "") };
}

/* ---------- in plain text ---------- */
const APART = new Set("p h1 h2 h3 h4 h5 h6 ul ol blockquote table hr center pre dl section article header footer".split(" ")), LINE = new Set("div tr li dt dd address figure figcaption caption".split(" "));
/** A list in a list in a list … steps in no further than this. (Thousands of them would make more spaces than there's room for) */
const DEEP = 12;
/** HTML's words as plain text. A field in it ("{{h0}}"; a brace somebody typed is &#123; there) stands between \u0004 and \u0005 until the end, so nothing next to it can be taken for a part of it. */
const plainWords = (raw: string): string => raw.split(/(\{\{(?:h\d+|k)\}\})/).map((x, i) => (i % 2 ? `\u0004${x.slice(2, -2)}\u0005` : decodeHtml(x).replace(/[\u0001-\u0005]/g, ""))).join("");
/** An email's words without its looks: paragraphs apart, lists as lines, links with their address after them. Fields stay ({{h0}}). `bare`: only the words people read, without addresses or what stands in for a picture. */
export function textOf(html: string, bare = false): string {
  const out: string[] = [], lists: { ordered: boolean; n: number }[] = [];
  let want = 0, space = false, link: { to: string; at: number } | null = null, head = false, hide: { name: string; deep: number } | null = null;
  const put = (s: string) => {
    if (!s) return;
    if (want && out.length) out.push("\n".repeat(want)); else if (space && out.length) out.push(" ");
    want = 0; space = false; out.push(s);
  };
  // \u0001 before a link's words, \u0002 between them and its address, \u0003 after it: how it's written depends on what else is on the line
  const words = (raw: string) => {
    const s = plainWords(raw).replace(/[ \t\r\n]+/g, " ").replace(/\u00a0/g, " ").replace(/[\u200b\u200c\u200d\u2060\ufeff\u00ad\u034f]/g, "");
    if (!s.trim()) { if (s && !want) space = true; return; }
    if (/^ /.test(s) && !want) space = true;
    put(s.trim());
    space = / $/.test(s);
  };
  for (const b of bitsOf(html)) {
    if (b.t === "whole" || b.t === "comment" || b.t === "mark") continue;
    if (hide) { if (b.t === "open" && b.name === hide.name) hide.deep++; else if (b.t === "close" && b.name === hide.name && !--hide.deep) hide = null; continue; }
    if (b.t === "text") { if (!head) words(b.raw); continue; }
    const { name } = b, open = b.t === "open";
    if (name === "head") { head = open; continue; }
    if (open && !VOID.has(name) && (/display\s*:\s*none|mso-hide\s*:\s*all/i.test(attrOf(b.attrs, "style") ?? "") || attrOf(b.attrs, "class") === "k-more")) { hide = { name, deep: 1 }; continue; }
    if (name === "br") { want = Math.min(2, want + 1); continue; }
    if (name === "img" && open) { if (bare) continue; const alt = plainWords(b.attrs.find((a) => a.name.toLowerCase() === "alt")?.value ?? "").replace(/[\s\u00a0]+/g, " ").trim(); if (alt) { if (!link) want = Math.max(want, 1); put(alt); if (!link) want = 1; } continue; }
    if (name === "a") {
      if (open) { const to = plainWords(b.attrs.find((a) => a.name.toLowerCase() === "href")?.value ?? ""); put("\u0001"); link = { to: to.startsWith("#") ? "" : to, at: out.length }; continue; }
      if (!link) continue;
      const said = out.slice(link.at).join("").trim(), short = (x: string) => x.replace(/^(?:https?:\/\/|mailto:|tel:)/i, "").replace(/\/$/, "").toLowerCase(), to = link.to.replace(/^(?:mailto|tel):/i, "");
      if (link.to && !bare && short(said) !== short(link.to)) out.push(`\u0002${to}\u0003`);
      link = null; continue;
    }
    if (name === "li" && open) { want = Math.max(want, 1); const l = lists[lists.length - 1]; if (l) l.n++; put(`${"  ".repeat(Math.min(DEEP, Math.max(0, lists.length - 1)))}${l?.ordered ? `${l.n}.` : "-"}`); space = true; continue; }
    if (name === "ul" || name === "ol") { if (open) lists.push({ ordered: name === "ol", n: 0 }); else lists.pop(); want = Math.max(want, lists.length ? 1 : 2); continue; }
    if (APART.has(name)) { if (!(lists.length && name === "p")) want = 2; } else if (LINE.has(name)) want = Math.max(want, 1); else if (name === "td" || name === "th") space = true;
  }
  return out.join("").split("\n").map((l) => l.replace(/^\u0001([^\u0001-\u0003]*)\u0002([^\u0003]*)\u0003$/, (_m, said: string, to: string) => (said.trim() ? `${said.trim()}: ${to}` : to)).replace(/\u0002([^\u0003]*)\u0003/g, " ($1)").replace(/\u0001/g, "").replace(/[ \t]+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n")
    .replace(/\{(?=[{\u0004])/g, "{ ").replace(/([}\u0005])(?=\})/g, "$1 ").replace(/\u0004/g, "{{").replace(/\u0005/g, "}}").trim();
}
