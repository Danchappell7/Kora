/* ============================================================
   KANBO — Calendar: an event's notes. Both providers keep them as
   HTML, and anybody who can invite you can write them. So none of it
   ever reaches the page as HTML: it's read in a document that isn't
   shown, what's on the short list below becomes a tree of plain
   objects, and React draws those (panel/Notes). Nothing else gets
   through: no attribute but a link's address, no picture, no style.
   ============================================================ */

export type NoteTag = "p" | "b" | "i" | "u" | "s" | "a" | "br" | "ul" | "ol" | "li" | "code" | "quote";
export type NoteNode = string | { tag: NoteTag; kids: NoteNode[]; href?: string };

const TAGS: Record<string, NoteTag> = {
  P: "p", DIV: "p", SECTION: "p", ARTICLE: "p", TR: "p", B: "b", STRONG: "b", I: "i", EM: "i", U: "u", S: "s", STRIKE: "s", DEL: "s", A: "a", BR: "br", HR: "br", UL: "ul", OL: "ol", LI: "li", CODE: "code", PRE: "code", BLOCKQUOTE: "quote",
};
/** these go with everything in them */
const GONE = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "FORM", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "HEAD", "TITLE", "META", "LINK", "BASE", "IMG", "PICTURE", "VIDEO", "AUDIO", "CANVAS", "NOFRAMES", "NOEMBED", "XMP", "PLAINTEXT"]);
const DEEP = 40, MANY = 4000, LONG = 200_000;

/** an address that may be pressed: the web, an email, a phone. null: anything else, or one that hides where it goes */
export function safeHref(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  // eslint-disable-next-line no-control-regex
  if (!s || /[\u0000-\u001f]/.test(s)) return null;
  if (/^(mailto|tel):[^\s].*$/i.test(s)) return s;
  if (!/^https?:\/\//i.test(s)) return null;
  try { const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && u.hostname && !u.username && !u.password ? u.href : null; } catch { return null; }
}

/** an address longer than this isn't one: it stays as words */
const FAR = 2000;
/** what ends a sentence, and a bracket round the address, aren't part of it. (Counted once: anybody can write ten thousand brackets) */
function endOf(s: string): number {
  let end = s.length, more = 0;
  while (end && ".,;:!?'\"".includes(s[end - 1])) end--;
  for (let i = 0; i < end; i++) more += s[i] === ")" ? 1 : s[i] === "(" ? -1 : 0;
  while (more > 0 && s[end - 1] === ")") { end--; more--; }
  return end;
}
const LINK = /(https?:\/\/[^\s<>"]+)|([\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+)/gi;
/** words, with the addresses in them made links */
function withLinks(text: string): NoteNode[] {
  const out: NoteNode[] = []; let at = 0;
  for (const m of text.matchAll(LINK)) {
    const said = m[0].slice(0, endOf(m[0])), href = said.length > FAR ? null : safeHref(m[1] ? said : `mailto:${said}`); if (!href) continue;
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push({ tag: "a", href: m[1] ? said : href, kids: [said] }); at = m.index! + said.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const isTagged = (s: string) => /<\/?[a-z!][^<>]*>/i.test(s) || /&(#\d+|#x[\da-f]+|[a-z]+);/i.test(s);
const words = (n: NoteNode): string => (typeof n === "string" ? n : n.kids.map(words).join(""));
const says = (ns: NoteNode[]): boolean => ns.some((n) => words(n).replace(/\u00a0/g, " ").trim() !== "");

/** the last few answers: the same notes are read for the panel, for its form and for what was changed in it, at every letter typed */
function kept<T>(read: (s: string) => T): (raw: string | null | undefined) => T {
  const had = new Map<string, T>();
  return (raw) => {
    const s = (raw ?? "").slice(0, LONG), is = had.get(s); if (is !== undefined) return is;
    const now = read(s); if (had.size >= 12) had.delete(had.keys().next().value!); had.set(s, now);
    return now;
  };
}
/** lost: what they have that Kanbo doesn't show, and that goes when they're changed here */
interface Read { tree: NoteNode[]; lost: { pictures: boolean; more: boolean } }
const PICTURES = new Set(["IMG", "PICTURE", "SVG", "VIDEO", "CANVAS", "OBJECT", "EMBED", "IFRAME"]);
/** (one that's there to see who has read it isn't a picture) */
const dot = (el: Element) => ["width", "height"].some((k) => { const v = el.getAttribute(k); return v !== null && parseFloat(v) <= 1; });
export const cleanNotes = (raw: string | null | undefined): NoteNode[] => readNotes(raw).tree;
const readNotes = kept((s): Read => { const lost = { pictures: false, more: false }; return { tree: treeOf(s, lost), lost }; });
function treeOf(s: string, lost: Read["lost"]): NoteNode[] {
  if (!s.trim()) return [];
  if (!isTagged(s)) return s.trim().split(/\r?\n/).flatMap((line, i): NoteNode[] => [...(i ? [{ tag: "br" as const, kids: [] }] : []), ...withLinks(line)]);
  let left = MANY;
  const read = (from: Node, deep: number, inLink: boolean): NoteNode[] => {
    const out: NoteNode[] = [];
    for (let n = from.firstChild; n && left > 0; n = n.nextSibling) {
      if (n.nodeType === 3) { const t = (n.nodeValue ?? "").replace(/[ \t\r\n]+/g, " "); if (t && !(t === " " && !out.length)) out.push(...(inLink ? [t] : withLinks(t))); continue; }
      if (n.nodeType !== 1) continue;
      const el = n as Element, name = el.tagName.toUpperCase();
      if (PICTURES.has(name) && !dot(el)) lost.pictures = true;
      if (name === "TABLE" || (deep >= DEEP && el.textContent?.trim())) lost.more = true;
      if (GONE.has(name) || name.includes(":") || deep >= DEEP) continue;
      // (pre keeps its lines; a heading is a bold line; a cell ends with a space)
      if (name === "PRE") { left--; out.push({ tag: "code", kids: (el.textContent ?? "").split("\n").flatMap((l, i): NoteNode[] => [...(i ? [{ tag: "br" as const, kids: [] }] : []), l]) }); continue; }
      const tag = TAGS[name], link = tag === "a" ? safeHref(el.getAttribute("href")) : null, kids = read(el, deep + 1, inLink || !!link);
      if (/^H[1-6]$/.test(name)) { left--; if (says(kids)) out.push({ tag: "p", kids: [{ tag: "b", kids }] }); }
      else if (name === "TD" || name === "TH") out.push(...kids, " ");
      else if (!tag || (tag === "a" && !link)) out.push(...kids);
      else if (tag === "br") { left--; out.push({ tag, kids: [] }); }
      else if (kids.length) { left--; out.push(link ? { tag, kids, href: link } : { tag, kids }); }
    }
    if (left <= 0) lost.more = true;
    return out;
  };
  let tree: NoteNode[];
  // (something made to be more than can be read: its words, without the rest)
  try { tree = read(new DOMParser().parseFromString(s, "text/html").body, 0, false); } catch { tree = [s.replace(/<[^>]*>?/g, " ").slice(0, 2000)]; }
  return says(tree) ? tree : [];
}

/** the same as plain words, for a box to change them in */
export const notesText = kept((raw): string => {
  const block = (t: NoteTag) => t === "p" || t === "li" || t === "quote" || t === "ul" || t === "ol";
  let out = "";
  const line = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  const say = (ns: NoteNode[], n = { in: "ul", at: 0 }) => {
    for (const x of ns) {
      if (typeof x === "string") { out += out.endsWith("\n") || !out ? x.replace(/^ +/, "") : x; continue; }
      if (x.tag === "br") { out += "\n"; continue; }
      if (block(x.tag)) line();
      if (x.tag === "li") out += n.in === "ol" ? `${++n.at}. ` : "- ";
      const from = out.length; say(x.kids, x.tag === "ul" || x.tag === "ol" ? { in: x.tag, at: 0 } : n);
      if (x.tag === "a" && x.href && !out.slice(from).includes(x.href.replace(/^mailto:/, "")) && !sameAddress(out.slice(from), x.href)) out += ` (${x.href})`;
      if (block(x.tag)) line();
    }
  };
  say(cleanNotes(raw));
  return out.replace(/\u00a0/g, " ").split("\n").map((l) => l.trimEnd()).join("\n").trim();
});
const sameAddress = (said: string, href: string) => said.trim().replace(/\/$/, "") === href.replace(/\/$/, "");
/** and back: what's sent to the provider. Nothing in it can become a tag */
export const notesHtml = (text: string): string => text.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");
/** there's more to them than words and lines: changing them here would lose it */
export function hasFormat(raw: string | null | undefined): boolean {
  const look = (ns: NoteNode[]): boolean => ns.some((n) => typeof n !== "string" && ((n.tag !== "p" && n.tag !== "br" && !(n.tag === "a" && sameAddress(words(n), (n.href ?? "").replace(/^mailto:/, "")))) || look(n.kids)));
  const { tree, lost } = readNotes(raw);
  return lost.pictures || lost.more || look(tree);
}
/** …and a picture among it */
export const hasPictures = (raw: string | null | undefined): boolean => readNotes(raw).lost.pictures;
