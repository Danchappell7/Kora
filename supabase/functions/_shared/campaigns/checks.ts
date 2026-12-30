/* ============================================================
   KANBO CRM — Campaigns: is it ready to go? The page's checklist, the
   demo and the function that sends ask the same question here, so what's
   green on the page is what's let through.
   "stop" is for what must never reach 50,000 people: a link that goes
   nowhere, a way to unsubscribe that nobody watches, a brand that can't
   send. The rest is "warn", and there's little of it: a page that nags is
   a page nobody reads. Every line says what to do.
   Pure.
   ============================================================ */
import { decodeHtml, mailHtmlText } from "../crm/mailHtml.ts";
import { attrOf, attrWords, type Bit, bitsOf, cleanEmailHtml } from "./clean.ts";
import { cut, emptyField, fieldTrouble, leftOpen, mergeText, oneLine } from "./fields.ts";
import { addressOf, contrast, drawEmail, hexOr, inkOn, pictureOf, SOCIAL_NAMES, textOf, themeOf } from "./render.ts";
import { pickProblem } from "./rules.ts";
import type { Block, Brand, BrandLook, Campaign, Cell, ContactField, Content, CountAnswer, LeftOut, Problem, SendingDomain } from "./types.ts";
import { leftOutWords, num, people } from "./words.ts";

type Level = Problem["level"];
const PARTS: Problem["part"][] = ["from", "to", "subject", "design", "when", "setup"];
/** What stops it, then what's worth a look, each in the checklist's order; nothing twice. */
function inOrder(all: Problem[]): Problem[] {
  const seen = new Set<string>(), place = (p: Problem) => (p.level === "stop" ? 0 : 10) + PARTS.indexOf(p.part);
  return all.filter((p) => { const k = `${p.part} ${p.blockId ?? ""} ${p.message}`; return !seen.has(k) && !!seen.add(k); })
    .map((p, i) => ({ p, i })).sort((a, b) => place(a.p) - place(b.p) || a.i - b.i).map(({ p }) => p);
}
const quote = (s: string, n = 60): string => `“${cut(oneLine(s), n)}”`;

/* ---------- where links go, and where pictures are ---------- */
const FIELD = /\{\{|\}\}|\*\||\|\*|%%|\{%|\$\{/;
/** Only there on the computer it was made on. */
const HERE = /^(?:https?:\/\/)?(?:localhost|127\.\d|0\.0\.0\.0|10\.\d+\.\d|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\])|^(?:file|blob|about|content):|^[a-z]:\\|^https?:\/\/[^/?#]*\.local(?:[:/?#]|$)/i;
const MADE_UP = /(?:^|\.)(?:example\.(?:com|org|net)|your-?(?:domain|web-?site|site|company|brand|business|store|shop|name|link|url|page)\.(?:com|co|co\.uk|org|net|io)|(?:via\.)?placeholder\.com|placehold\.(?:co|it)|dummyimage\.com|picsum\.photos|reallygreatsite\.com)$/i;
/** Canva's own names, and any other that begins with it: nobody says how long a picture stays there. (Not "canvases", which people sell, nor a name that only has those letters in the middle.) */
const CANVA = /(?:^|[.-])canva(?!s)/i;
const SHORT = /^(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|rb\.gy|tiny\.cc|t\.ly)$/i;
/** How other email tools send a click through their own counter: by the way the address is made, or a counter's name and a long code. */
const COUNTED = [/\/(?:ls|wf|u|a|track|trk|tracking)\/click\/?\?/i, /\/(?:lt\.php|tn\.jsp)\?/i, /\/C?L0\/https?(?::|%3A)/i, /\/(?:e3t|e2t|Ctc)\/[\w*+-]{8,}/, /\/(?:tr|mk)\/cl\//i, /\/c\/eJ[\w-]{40,}/, /\/e\/c\/eyJ[\w-]{20,}/, /^https?:\/\/click\.[^/]+\/\?qs=/i, /^https?:\/\/(?:[\w-]+\.)*(?:clicks?|c?trk|tracking|email-?links?)\.[^/]+\/.*[\w~%*+-]{40,}/i];
/** One of our own, out of an email somebody got: it's theirs, whoever presses it. */
const SOMEBODYS = /\/e\/[cou]\/[0-9a-z]{1,6}-[0-9a-z]{1,11}-[\w-]{24}(?![\w-])/;
const LEAVES = /\bunsub(?:scri|s?\b|[^a-z])|\bopt(?:ing|ed)?[\s_-]?(?:me[\s_-])?out\b/i;
/** "Opt out of Mother's Day emails", on a page of their own, isn't a way to leave altogether; "opt out of our emails" is. */
const ONE_THING = /\bopt(?:ing|ed)?[\s_-]?out of (?!(?:all|any|every|our|your|these|this|the|future|further|more|marketing|promotional|receiving|getting|hearing|being|e-?mails?|mail|news|newsletters?|updates|messages|communications?)\b)/i;
/** "Test email", "[DRAFT] January", "Testing 2"; not "Test-drive our classes". */
const UNFINISHED = /^\W*(?:this is a )?(?:test(?:ing)?|draft)(?:\s+(?:e-?mail|campaign|newsletter|\d+))*\s*(?:[:\])]|[-–](?!\w)|$)|^\W*copy of\b|lorem ipsum/i;
/** What people read says that this is the way to stop getting these. */
export const wantsOut = (words: string): boolean => LEAVES.test(words.replace(ONE_THING, ""));

type LinkKind = "nowhere" | "field" | "here" | "bad" | "made_up" | "counted" | "somebodys" | "leaves" | "one_thing" | "plain" | "short";
/** What's wrong with a link, if anything. `words`: what people see it as. */
export function linkTrouble(raw: string, words: string): LinkKind | null {
  const s = raw.trim();
  if (!s || s === "#") return "nowhere";
  if (wantsOut(words) || LEAVES.test(s)) return "leaves";
  if (FIELD.test(s)) return "field";
  if (HERE.test(s)) return "here";
  const to = addressOf(s);
  if (!to) return "bad";
  if (!/^https?:/i.test(to)) return /@reallygreatsite\.com\b/i.test(to) ? "made_up" : null;
  const u = new URL(to), host = u.hostname.replace(/^www\./, "");
  return SOMEBODYS.test(to) ? "somebodys" : COUNTED.some((x) => x.test(to)) ? "counted" : MADE_UP.test(host) ? "made_up" : ONE_THING.test(words) ? "one_thing" : SHORT.test(host) ? "short" : u.protocol === "http:" ? "plain" : null;
}
type PicKind = "missing" | "inside" | "pic_field" | "away" | "canva" | "pic_made_up" | "drawing" | "webp" | "odd";
function pictureTrouble(raw: string): PicKind | null {
  const s = raw.trim(), kind = /\.(svgz?|webp|avif|heic|tiff?|bmp)(?:[?#]|$)/i.exec(s)?.[1].toLowerCase();
  if (!s) return "missing";
  if (/^data:/i.test(s)) return "inside";
  if (FIELD.test(s)) return "pic_field";
  if (HERE.test(s) || !/^(?:https?:)?\/\/[^/]+\.[^/]/i.test(s)) return "away";
  try { const { hostname } = new URL(s, "https://a.example"); if (CANVA.test(hostname)) return "canva"; if (MADE_UP.test(hostname)) return "pic_made_up"; } catch { return "away"; }
  return !kind ? null : kind.startsWith("svg") ? "drawing" : kind === "webp" ? "webp" : "odd";
}
/** One of a kind, by name; or several at once. `it`: "The link “Prices” (line 40)"; `x`: its address; `at`: " (lines 12, 40 and 3 more)". `box`: "To finish" asks for it (`toFinish` in mailFile.ts lists the same ones). */
interface Say { level: Level; box?: true; one(it: string, x: string): string; many(n: string, at: string): string }
const LINKS: Record<LinkKind, Say> = {
  nowhere: { level: "stop", box: true, one: (it) => `${it} doesn’t go anywhere yet. Give it an address.`, many: (n, at) => `${n} links don’t go anywhere yet${at}. Give each of them an address.` },
  field: { level: "stop", box: true, one: (it, x) => `${it} has a field in its address, ${x}. An address has to be the same for everybody, so write it out in full.`, many: (n, at) => `${n} links have a field in their address${at}. An address has to be the same for everybody, so write each out in full.` },
  here: { level: "stop", box: true, one: (it, x) => `${it} goes to ${x}, which only works on the computer it was made on. Put in the page’s address on the web.`, many: (n, at) => `${n} links only work on the computer they were made on${at}. Put in each page’s address on the web.` },
  bad: { level: "stop", box: true, one: (it, x) => `${it} goes to ${x}, which isn’t a whole address. It should start with https://.`, many: (n, at) => `${n} links aren’t whole addresses${at}. Each should start with https://.` },
  made_up: { level: "stop", box: true, one: (it, x) => `${it} goes to ${x}, which is only an example. Put the real address in.`, many: (n, at) => `${n} links go to example addresses${at}. Put the real ones in.` },
  counted: { level: "stop", box: true, one: (it) => `${it} still goes through the platform this was made in, which counts who presses it and can stop working at any time. Put in the page’s own address.`, many: (n, at) => `${n} links still go through the platform this was made in${at}, and stop working when that does. Put in each page’s own address.` },
  somebodys: { level: "stop", box: true, one: (it) => `${it} was copied out of an email that somebody got, so it’s tied to that person. Put in the page’s own address.`, many: (n, at) => `${n} links were copied out of an email that somebody got${at}, so they’re tied to that person. Put in each page’s own address.` },
  leaves: { level: "stop", one: (it) => `${it} isn’t our way to unsubscribe, so nobody who used it would be taken off. Take it out: there’s one at the bottom of every email.`, many: (n, at) => `${n} links to unsubscribe aren’t ours${at}, so nobody who used them would be taken off. Take them out: there’s one at the bottom of every email.` },
  one_thing: { level: "warn", one: (it) => `${it} goes to a page of your own, so nobody who uses it is taken off anything here. Make sure somebody does that, or take it out.`, many: (n, at) => `${n} links to opt out go to pages of your own${at}, so nobody who uses them is taken off anything here. Make sure somebody does that, or take them out.` },
  plain: { level: "warn", one: (it) => `${it} goes to an address that starts http://, and browsers warn people off those. Use https:// if the page has it.`, many: (n, at) => `${n} links start http://${at}, and browsers warn people off those. Use https:// where the page has it.` },
  short: { level: "warn", one: (it, x) => `${it} goes through a short address, ${x}, which hides where it leads. Spam filters mistrust those, so use the whole one.`, many: (n, at) => `${n} links go through short addresses${at}, which hide where they lead. Spam filters mistrust those, so use the whole ones.` },
};
const FROM_CANVA = "In Canva, choose Share, then Download, then HTML and images, and drop that file in here.";
const atCanva = (instead: string): Say => ({ level: "stop", one: (it) => `${it} is still at Canva, and may not stay there for long. ${instead}`, many: (n, at) => `${n} pictures are still at Canva${at}, and may not stay there for long. ${instead}` });
const PICTURES: Record<PicKind | "words", Say> = {
  missing: { level: "warn", one: (it) => `${it} has no address, so nothing shows there. Give it one, or take it out.`, many: (n, at) => `${n} pictures have no address${at}, so nothing shows there. Give each one, or take them out.` },
  inside: { level: "stop", one: (it) => `${it} is written into the email itself, and most mail apps don’t show those. Put it on the web and use its address.`, many: (n, at) => `${n} pictures are written into the email itself${at}, and most mail apps don’t show those. Put them on the web and use their addresses.` },
  pic_field: { level: "stop", one: (it, x) => `${it} has a field in its address, ${x}. A picture has to be the same for everybody, so write its address in full.`, many: (n, at) => `${n} pictures have a field in their address${at}. A picture has to be the same for everybody, so write each address in full.` },
  away: { level: "stop", one: (it, x) => `${it} is at ${x}, which is only there on the computer it was made on. Put it on the web and use its whole address.`, many: (n, at) => `${n} pictures are only there on the computer they were made on${at}. Put them on the web and use their whole addresses.` },
  canva: atCanva(FROM_CANVA),
  pic_made_up: { level: "stop", one: (it, x) => `${it} is only a stand-in, from ${x}. Put the real one in.`, many: (n, at) => `${n} pictures are only stand-ins${at}. Put the real ones in.` },
  drawing: { level: "warn", one: (it) => `${it} is an SVG, which Gmail and Outlook don’t show. Use a PNG instead.`, many: (n, at) => `${n} pictures are SVGs${at}, which Gmail and Outlook don’t show. Use PNGs instead.` },
  webp: { level: "warn", one: (it) => `${it} is a WebP, which Outlook on Windows doesn’t show. Use a JPEG or a PNG instead.`, many: (n, at) => `${n} pictures are WebPs${at}, which Outlook on Windows doesn’t show. Use JPEGs or PNGs instead.` },
  odd: { level: "warn", one: (it) => `${it} is of a kind that many mail apps don’t show. Use a JPEG or a PNG instead.`, many: (n, at) => `${n} pictures are of a kind that many mail apps don’t show${at}. Use JPEGs or PNGs instead.` },
  words: { level: "warn", box: true, one: (it) => `${it} has no words to stand in for it. Many mail apps hide pictures at first, and not everybody can see them, so say what it shows.`, many: (n, at) => `${n} pictures have no words to stand in for them${at}. Many mail apps hide pictures at first, and not everybody can see them, so say what each shows.` },
};
/** One that's only behind something: the email can do without it. */
const behind = (s: Say): Say => ({ ...s, level: "warn", many: (n, at) => s.many(`${n} background`, at) });
/** Nothing's been said of a picture: no words, or only what Canva and others put there by themselves, "Image" or the file's name. (`alt=""` says it's there to look nice.) */
export const unsaid = (alt: string | null): boolean => alt === null || /^(?:image|img|picture|photo)[\s_-]*\d*$|^\S.*\.(?:png|jpe?g|gif|webp)$/i.test(alt.trim());

/** What stands in Canva's templates for people to write over: an address, a phone number, a website. */
const SAMPLES = /\b123 Anywhere\b(?: (?:St(?:reet)?|R(?:oa)?d|Ave(?:nue)?)\b\.?)?(?:,? Any City\b)?(?:,? (?:ST|State)\b)?(?:,? 12345\b)?|\bAny City,? (?:ST|State),? 12345\b|(?:\+1[ .-]?)?(?:\(|\+|\b)123\)?[ .-]{1,2}456[ .-]7890\b|(?:www\.|[\w.+-]{1,64}@|@)??reallygreatsite(?:\.com)?/gi;
/** Those that are in some words, as they stand there, each once. */
export function samplesIn(words: string): string[] {
  const once = new Map<string, string>();
  for (const [x] of words.replace(/\s+/g, " ").matchAll(SAMPLES)) { const key = x.toLowerCase().replace(/[^a-z\d]/g, ""); if (!once.has(key)) once.set(key, x); }
  return [...once.values()];
}
const sampleWords = (all: string[]): string => {
  const rest = all.map((x) => quote(x)), last = rest.pop();
  return rest.length ? `${rest.join(", ")} and ${last} are samples that came with the template. Put your own there, or take them out.` : `${last} is a sample that came with the template. Put your own there, or take it out.`;
};

/** Which line something is on, in what was pasted. The clean copy has the same things in the same order, so each is looked for after the last. */
function linesOf(source: string): (...looks: string[]) => number | null {
  const s = source.replace(/\r\n?/g, "\n"), starts = [0];
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) starts.push(i + 1);
  let from = 0;
  return (...looks) => {
    if (starts.length < 4 || s.startsWith("<!-- kanbo-from ")) return null;   // (all on one line, or an email that came in whole, which they see as an email and not as code: saying which is no help)
    for (const x of looks) {
      if (!x) continue;
      let at = s.indexOf(x, from);
      if (at >= 0) from = at + 1; else at = s.indexOf(x);
      if (at < 0) continue;
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
      return lo + 1;
    }
    return null;
  };
}
/** " (line 40)", " (lines 12, 40 and 66)", " (lines 12, 40, 66 and 11 more)" */
function placesOf(lines: (number | null)[]): string {
  const all = [...new Set(lines.filter((n): n is number => n !== null))].sort((a, b) => a - b);
  if (!all.length) return "";
  const shown = all.slice(0, all.length > 4 ? 3 : 4), last = all.length > shown.length ? `${num(all.length - shown.length)} more` : shown.length > 1 ? String(shown.pop()) : "";
  return ` (line${all.length > 1 ? "s" : ""} ${shown.join(", ")}${last ? ` and ${last}` : ""})`;
}
/** Things that are wrong in the same way, said once. `x`: its address, all of it (what's shown is cut, and long ones start alike). */
class Found {
  private all = new Map<string, { say: Say; blockId?: string; list: { it: string; x: string; line: number | null }[] }>(); private told = new Set<string>();
  add(key: string, say: Say, it: string, x = "", o: { blockId?: string; line?: number | null } = {}): void {
    const k = `${key} ${o.blockId ?? ""}`, was = this.all.get(k) ?? { say, blockId: o.blockId, list: [] };
    was.list.push({ it, x, line: o.line ?? null }); this.all.set(k, was); this.told.add(k + x);
  }
  has = (key: string, x?: string): boolean => (x === undefined ? this.all.has(`${key} `) : this.told.has(`${key} ${x}`));
  /** Whether these words have been named already, as those of the one thing that's wrong in this way. */
  names = (key: string, x: string, blockId?: string): boolean => { const list = this.all.get(`${key} ${blockId ?? ""}`)?.list; return list?.length === 1 && list[0].it.toLowerCase().includes(x.toLowerCase()); };
  problems(): Problem[] {
    return [...this.all.values()].map(({ say, blockId, list }) => ({ level: say.level, part: "design" as const, message: list.length === 1 ? say.one(`${list[0].it}${placesOf([list[0].line])}`, quote(list[0].x)) : say.many(num(list.length), placesOf(list.map((y) => y.line))), ...(blockId ? { blockId } : say.box && { box: true }) }));
  }
}

/* ---------- what's in it ---------- */
export interface ContentIn { content: Content; look: BrandLook; fields: ContactField[]; /** nothing leaves the demo, and it has nowhere to put a picture: one that's inside its own address is fine there */ demo?: boolean }
const FILLER = /\blorem ipsum\b/i;
/** What the ready-made emails (starters.ts) say that only the business can know: left in, everybody's told a code, a day or a place that isn't theirs. */
const READY_MADE = /\bTHANKYOU\b|Thursday 14 May|12 High Street, upstairs|from £45|Places open on Friday at 9am|The doors open in April|The first 100 are ready now|Late opening every Thursday/;
/** Fewer letters than this beside a picture: with pictures hidden there's nothing left to read. */
const FEW = 80;

function lineProblems(i: ContentIn): Problem[] {
  const out: Problem[] = [], say = (level: Level, message: string) => out.push({ level, part: "subject", message });
  const read = (s: string) => mergeText(oneLine(s), (f) => emptyField(f, i.fields)).trim(), subject = read(i.content.subject), preview = read(i.content.preview);
  if (!subject) say("stop", "Write a subject.");
  for (const t of fieldTrouble(oneLine(i.content.subject), i.fields)) say("stop", t.say());
  for (const t of fieldTrouble(oneLine(i.content.preview), i.fields)) say("stop", `In the preview text: ${t.say()}`);
  for (const s of [i.content.subject, i.content.preview]) { const open = leftOpen(oneLine(s), i.fields); if (open) say("warn", open); }
  // ("RE:SET" is a play on words)
  if (/^\s*(?:re|fwd?)\s*:(?!\p{L})/iu.test(subject)) say("warn", "A subject that starts like an answer or a forwarded email looks like a trick, to people and to spam filters. Take that off.");
  if (UNFINISHED.test(subject)) say("warn", `Is ${quote(subject)} really the subject? It looks unfinished.`);
  if (subject.length > 80) say("warn", `The subject is ${num(subject.length)} letters long. Inboxes show about the first 60, and phones about 40, so put what matters first or make it shorter.`);
  if (preview && preview.toLowerCase() === subject.toLowerCase()) say("warn", "The preview text says the same as the subject. Use it to say something more, or leave it empty.");
  return out;
}

/** Every block, with the colour it stands on. */
function* cellsOf(blocks: readonly Block[], paper: string): Generator<{ b: Block; bg: string }> {
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    const bg = hexOr(b.fill, paper);
    yield { b, bg };
    if (b.type === "columns") for (const c of [...(b.left ?? []), ...(b.right ?? [])] as Cell[]) if (c && typeof c === "object") yield { b: c, bg: hexOr(c.fill, bg) };
  }
}
function designProblems(i: ContentIn): Problem[] {
  const blocks = Array.isArray(i.content.design?.blocks) ? i.content.design!.blocks : [], found = new Found(), out: Problem[] = [], t = themeOf(i.look);
  let letters = 0, pictures = 0;
  for (const { b, bg } of cellsOf(blocks, t.paper)) {
    const at = { blockId: b.id }, say = (level: Level, message: string) => out.push({ level, part: "design", message, ...at });
    const fields = (s: string | undefined, html = false) => { for (const x of fieldTrouble(s ?? "", i.fields, { html })) say("stop", x.say()); const open = leftOpen(html ? mailHtmlText(s ?? "") : s ?? "", i.fields); if (open) say("warn", open); };
    const link = (to: string | undefined, words: string, it: string) => { const wrong = linkTrouble(to ?? "", words); if (wrong) found.add(wrong, LINKS[wrong], it, to, at); };
    const madeUp = (words: string) => { const it = READY_MADE.exec(words)?.[0]; if (it) say("warn", `${quote(it, 40)} came with the ready-made email. Put your own there, or leave it if it’s right.`); };
    const samples = (words: string) => { const all = samplesIn(words).filter((x) => !found.names("made_up", x, b.id)); if (all.length) say("warn", sampleWords(all)); };
    const faint = (ink: string | null, least: number) => { if (ink && contrast(ink, bg) < least) say("warn", `These words are hard to read on that colour. Choose a ${contrast("#ffffff", bg) > contrast("#000000", bg) ? "lighter" : "darker"} one for them.`); };
    switch (b.type) {
      case "heading": case "text": {
        const words = b.type === "heading" ? oneLine(b.text) : mailHtmlText(b.html ?? "");
        if (!words) { say("warn", b.type === "heading" ? "This heading has nothing in it, so it won’t show. Write one, or delete it." : "There’s nothing written here, so it won’t show. Write something, or delete it."); break; }
        letters += words.length;
        fields(b.type === "heading" ? b.text : b.html, b.type === "text");
        if (FILLER.test(words)) say("warn", "There’s still filler text here. Write your own words, or delete it.");
        madeUp(words); faint(hexOr(b.color, null), b.type === "heading" && b.size !== "s" ? 3 : 4.5);
        if (b.type === "text") for (const a of linksIn([...bitsOf(b.html ?? "")])) link(a.to, a.words, a.words ? `The link ${quote(a.words, 40)}` : "A link");
        samples(words);
        break;
      }
      case "button": {
        const label = oneLine(b.label);
        if (!label) { say("warn", "This button has no words on it, so it won’t show. Say what happens when it’s pressed, or delete it."); break; }
        letters += label.length;
        fields(b.label); madeUp(label); link(b.url, label, `The button ${quote(label, 40)}`); samples(label);
        const color = hexOr(b.color, null), ink = hexOr(b.ink, null);
        if (ink && contrast(ink, color ?? t.accent) < 3) say("warn", "The words on this button are hard to read. Choose another colour for them, or for the button.");
        else if (color && contrast(color, bg) < 1.15) say("warn", "This button is the same colour as what’s behind it, so it doesn’t look like one. Choose another colour.");
        break;
      }
      case "image": {
        if (!b.url?.trim()) { say("warn", "There’s no picture here yet, so nothing shows. Add one, or delete this."); break; }
        // (a tall one is several, and one that's wrong is enough)
        const trouble = (x: string) => { const is = pictureTrouble(x); return is === "inside" && i.demo && pictureOf(x) ? null : is; }, bad = [b.url, ...(Array.isArray(b.more) ? b.more.map((m) => String(m?.url ?? "")) : [])].find(trouble), wrong = bad === undefined ? null : trouble(bad);
        pictures++;
        if (wrong) found.add(wrong, wrong === "canva" ? atCanva("In Canva, choose Share, then Download, and put that file here instead.") : PICTURES[wrong], "This picture", bad, at);
        else if (!oneLine(b.alt) || unsaid(b.alt)) found.add("words", PICTURES.words, "This picture", "", at);
        fields(b.alt);
        if (b.link?.trim()) link(b.link, "", "This picture’s link");
        break;
      }
      case "logo": if (b.link?.trim()) link(b.link, "", "The logo’s link"); break;
      case "social": {
        const list = (Array.isArray(b.links) ? b.links : []).filter((l) => l && SOCIAL_NAMES[l.kind]), bare = list.filter((l) => !l.url?.trim());
        if (bare.length === list.length) say("warn", "None of these has an address yet, so nothing shows here. Add one, or delete this.");
        else if (bare.length) say("warn", `${bare.map((l) => SOCIAL_NAMES[l.kind]).join(" and ")} ${bare.length === 1 ? "has no address, so it won’t" : "have no address, so they won’t"} show. Add it, or take ${bare.length === 1 ? "it" : "them"} out.`);
        for (const l of list) if (l.url?.trim()) link(l.url, "", `The ${SOCIAL_NAMES[l.kind]} link`);
        break;
      }
      case "columns": if (!b.left?.length && !b.right?.length) say("warn", "Both columns are empty, so nothing shows here. Put something in them, or delete them."); break;
      default: break;
    }
  }
  if (!letters && !pictures) out.unshift({ level: "stop", part: "design", message: blocks.length ? "There’s nothing to read in the email yet. Write something, or add a picture." : "There’s nothing in the email yet. Add a block to begin." });
  else if (pictures && letters < FEW) out.push({ level: "warn", part: "design", message: "It’s nearly all pictures, and many mail apps hide those until they’re asked for. Write the main thing in words as well." });
  return [...out, ...found.problems()];
}

type Open = Extract<Bit, { t: "open" }>;
/** The links in some code, each with its words. Those with no address at all have been cleaned of one, unless they're a place to jump to; and in one with nothing in it there's nothing to press. `outlook`: in a part only Outlook reads, where any tag can be one. */
function* linksIn(bits: readonly Bit[], outlook = false): Generator<{ to: string; words: string; picture: boolean; bit: Open }> {
  const isLink = (b: Bit): b is Open => b.t === "open" && (outlook ? attrOf(b.attrs, "href") !== null : b.name === "a" || b.name === "area");
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i];
    if (!isLink(b)) continue;
    const to = attrOf(b.attrs, "href");
    let words = "", picture = false;
    if (b.name !== "area") for (let j = i + 1; j < bits.length; j++) {
      const x = bits[j];
      if ((x.t === "close" && x.name === b.name) || (isLink(x) && x.name !== "area")) break;
      if (x.t === "text") words += decodeHtml(x.raw); else if (x.t === "open" && x.name === "img") { const alt = attrOf(x.attrs, "alt"); picture = true; if (!unsaid(alt)) words += ` ${alt} `; }
    }
    words = oneLine(words);
    if (to === null && (attrOf(b.attrs, "name") !== null || attrOf(b.attrs, "id") !== null)) continue;
    if (!words && !picture && (to === null || (b.name === "a" && !outlook && /^\s*#?\s*$/.test(to)))) continue;
    yield { to: to ?? "", words, picture, bit: b };
  }
}
/** What makes Gmail throw a whole style sheet away, and what to write instead. (Nothing here goes over the same letters twice: a sheet can be a million of them) */
const SHEET: [{ test(css: string): boolean }, string][] = [
  [{ test: (css) => (css.match(/@media[^{]*/gi) ?? []).some((x) => /\([^()<>]*[<>][^()]*\)/.test(x)) }, "Write the width the old way, as in (min-width: 500px)."],
  [/\b(?:rgb|hsl)a?\([^(){};/]*\/[^(){};]*\)/i, "Write its colours with commas, as in rgba(0, 0, 0, 0.5)."],
  [/\b(?:ok)?l(?:ab|ch)\(|\bcolor-mix\(/i, "Write its colours as numbers, as in #1d4ed8."],
  [/:(?:is|where)\(/i, "Write each selector out, without :is()."],
  [/:not\([^(),]*,[^()]*\)/i, "Write :not(.a):not(.b), with one in each."],
];
function sheetTrouble(css: string): string | null {
  const s = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ").replace(/"[^"\n]*"|'[^'\n]*'/g, '""');
  let deep = 0;
  for (const c of s.replace(/[^{}]+/g, "")) { deep += c === "{" ? 1 : -1; if (deep < 0) break; }
  return SHEET.find(([x]) => x.test(s))?.[1] ?? (deep ? "There’s a { or a } missing in it." : null);
}
const SHEETS_MOST = 16_384;
/** What's in a part that only Outlook reads. */
const outlookBits = (b: Extract<Bit, { t: "comment" }>): Bit[] => [...bitsOf(b.inner.replace(/^\[if [^\]]*\]>/i, ""))];
/** The pictures a style names, and those a `srcset` offers. */
const urlsIn = (css: string): string[] => Array.from(css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))/gi), (m) => (m[1] ?? m[2] ?? m[3]).trim()).filter((x) => x && !x.startsWith("#"));
const offered = (srcset: string): string[] => Array.from(srcset.matchAll(/(?:^|,)\s*([^\s,](?:\S*[^\s,])?)/g), (m) => m[1]);
/** It isn't on the web, or isn't theirs. */
const NOT_THERE = new Set<PicKind | null>(["away", "canva", "pic_made_up"]);
function htmlProblems(i: ContentIn): Problem[] {
  const source = i.content.html ?? "", clean = cleanEmailHtml(source), html = clean.html, found = new Found(), out: Problem[] = [], line = linesOf(source), warn = (message: string) => out.push({ level: "warn", part: "design", message });
  const bits = [...bitsOf(html)], ids = new Set(bits.flatMap((b) => (b.t === "open" ? ["id", "name"].map((k) => attrOf(b.attrs, k)).filter((x) => x !== null) : [])));
  const nothing: Problem = { level: "stop", part: "design", message: "There’s nothing to read in that code. Paste the whole of the email’s HTML." };
  if (!source.trim()) return [{ ...nothing, message: "There’s no code here yet. Paste the email’s HTML, or go back to blocks." }];
  const raw = (b: Bit): string => (b.t === "whole" ? b.head : b.raw);
  // links, and those only Outlook reads: they're the same ones again, by their words or their address, unless they're wrong by themselves
  const inOutlook = linesOf(source);
  const link = (to: string, words: string, picture: boolean, b: Bit, outlook = false) => {
    if (to.trim() === "{{unsubscribe}}" || (/^#./.test(to.trim()) && ids.has(to.trim().slice(1)))) return;
    const wrong = /^#/.test(to.trim()) ? "nowhere" : linkTrouble(to, words), x = wrong === "nowhere" ? words.toLowerCase() : to;
    if (!wrong || (outlook && (found.has(wrong, x) || (wrong === "nowhere" && !words && found.has(wrong))))) return;
    const say: Say = wrong === "leaves" ? { ...LINKS.leaves, one: (it) => `${it} isn’t our way to unsubscribe, so nobody who used it would be taken off. Make its address {{unsubscribe}}, or take it out: there’s one at the bottom of every email.` } : LINKS[wrong];
    // (one that has an address can be found by that)
    const it = outlook ? (wrong === "nowhere" && words ? `The button ${quote(words, 40)} for Outlook on Windows` : "A link") : words ? `The link ${picture ? "on the picture " : ""}${quote(words, 40)}` : picture ? "The link on a picture" : "A link";
    found.add(wrong, say, it, x, { line: (outlook ? inOutlook : line)(raw(b), to && `"${to}"`, to.replace(/&/g, "&amp;")) });
  };
  for (const a of linksIn(bits)) link(a.to, a.words, a.picture, a.bit);
  for (const b of bits) if (b.t === "comment") for (const a of linksIn(outlookBits(b), true)) link(a.to, a.words, a.picture, a.bit, true);
  // pictures, wherever a mail app looks for one. The same one is often there once for each kind of app: in a style, a `srcset` or a part for Outlook it's said only when it isn't on the web, and hasn't been said
  const seen = linesOf(source), seenInOutlook = linesOf(source), BEHIND = "The picture behind part of it";
  let pictures = 0;
  const picturesOf = (b: Open, outlook: boolean) => {
    const of = (name: string) => attrOf(b.attrs, name), src = of("src") ?? "", alt = of("alt"), isPicture = b.name === "img" && !outlook;
    let at: number | null | undefined;
    const line = (to: string) => (at === undefined ? (at = (outlook ? seenInOutlook : seen)(raw(b), to)) : at);
    const picture = (to: string, it: string, back: boolean, again: boolean): PicKind | null => {
      const wrong = pictureTrouble(to);
      if (!wrong || (again && (!NOT_THERE.has(wrong) || found.has(wrong, to) || found.has(`behind ${wrong}`, to)))) return wrong;
      if (back && wrong !== "canva") found.add(`behind ${wrong}`, behind(PICTURES[wrong]), it, to, { line: line(to) }); else found.add(wrong, PICTURES[wrong], it, to, { line: line(to) });
      return wrong;
    };
    if (isPicture) { pictures++; line(src); }
    const back = of("background");
    if (back) picture(back, BEHIND, true, outlook);
    for (const to of [...(outlook && b.name === "v:fill" && src ? [src] : []), ...urlsIn(of("style") ?? "")]) picture(to, BEHIND, true, true);
    if (outlook) { if (src && /^(?:img|v:image|v:imagedata)$/.test(b.name)) picture(src, "A picture for Outlook on Windows", false, true); return; }
    const it = alt?.trim() && !unsaid(alt) ? `The picture ${quote(alt, 40)}` : "A picture", wrong = isPicture ? picture(src, it, false, false) : null;
    if (!wrong && (isPicture || b.name === "source")) offered(of("srcset") ?? "").some((to) => NOT_THERE.has(picture(to, it, false, true)));
    // (what's at Canva has to come in again anyway: it's asked then)
    if (isPicture && unsaid(alt) && wrong !== "canva") found.add("words", PICTURES.words, "A picture", "", { line: line(src) });
  };
  for (const b of bits) { if (b.t === "open") picturesOf(b, false); else if (b.t === "comment") for (const x of outlookBits(b)) if (x.t === "open") picturesOf(x, true); }
  // fields: ours without words for when they're empty, unknown ones, and what another tool would have filled in
  const troubles = new Map<string, { what: string; say: (it: string) => string; lines: (number | null)[] }>(), spot = linesOf(source);
  const trouble = (key: string, what: string, say: (it: string) => string, line: number | null) => { const at = troubles.get(key) ?? { what, say, lines: [] }; at.lines.push(line); troubles.set(key, at); };
  const look = (s: string) => {
    if (!/[*{%[$}]/.test(s)) return;
    for (const t of fieldTrouble(s, i.fields, { html: true, code: true })) {
      // (an "if" is said once, with its "else" and its end: they go together)
      const was = clean.swapped.find((x) => decodeHtml(x.now) === t.what)?.was, name = was ? decodeHtml(was) : t.what;
      trouble(t.kind === "logic" ? t.kind : `${t.kind} ${name}`, name, t.say, spot(was ?? s.slice(t.at, t.at + 60).split(/[\n<]/)[0], t.what));
    }
  };
  // (and where none is ever filled in)
  const unfilled = (s: string, why: string) => { for (const [x, open, name] of s.matchAll(/(\{{2,3})([^{}]*)\}\}/g)) { const what = `${open}${attrWords(name)}${"}".repeat(open.length)}`; trouble(why + what, what, (it) => `${it} is ${why}`, spot(x)); } };
  const STYLE = "in a style, where nothing fills it in. Write the colour or the size itself.", TAG = "inside the code of a tag, where nothing fills it in. A field can only stand among the words.";
  for (const b of bits) {
    if (b.t === "text") look(b.raw);
    else if (b.t === "whole" && b.name === "style") unfilled(b.inner, STYLE);
    else if (b.t === "open") for (const a of b.attrs) if (a.value && !/^(?:href|src|background)$/i.test(a.name)) {
      if (/^(?:alt|title)$/i.test(a.name)) look(a.value); else unfilled(a.value, a.name.toLowerCase() === "style" ? STYLE : TAG);
    }
  }
  for (const { what, say, lines } of troubles.values()) out.push({ level: "stop", part: "design", message: say(`“${cut(what)}”${placesOf(lines)}`) });
  // style sheets
  const sheets = bits.filter((b): b is Extract<Bit, { t: "whole" }> => b.t === "whole" && b.name === "style"), sheetLine = linesOf(source);
  const body = bits.findIndex((b) => b.t === "open" && b.name === "body"), long = sheets.reduce((n, b) => n + b.inner.length, 0);
  for (const b of sheets) {
    const where = placesOf([sheetLine(b.head)]), fix = sheetTrouble(b.inner);
    if (fix) warn(`Gmail throws away the whole style sheet${where}, because of something in it that it can’t read. ${fix}`);
    else if (body >= 0 && bits.indexOf(b) > body) warn(`The style sheet${where} is in the body, and Gmail only reads those in the <head>. Move it up there.`);
    if (/url\(\s*["']?(?!https?:|\/\/|data:|["')\s])/i.test(b.inner)) warn(`The style sheet${where} uses a picture that isn’t on the web, so it won’t show. Put it there and use its whole address.`);
    for (const to of urlsIn(b.inner)) if (pictureTrouble(to) === "canva" && !/\.(?:woff2?|[ot]tf|eot)(?:[?#]|$)/i.test(to) && !found.has("canva", to)) found.add("canva", PICTURES.canva, "A picture in a style sheet", to, { line: sheetLine(to) });
  }
  if (long > SHEETS_MOST) warn(`Its style sheets are ${num(long)} letters long, and Gmail reads ${num(SHEETS_MOST)}. What’s after that is ignored, so take out what isn’t used.`);
  // code that was cut off
  const last = bitsOfSource(source);
  if (last) out.push({ level: "stop", part: "design", message: last });
  // Canva's code for showing a design on a website: the cleaner takes the frame out, and a gap is left
  const frame = /canva/i.test(source) && [...bitsOf(source)].find((b) => b.t === "whole" && b.name === "iframe" && pictureTrouble(attrOf(b.attrs, "src") ?? "") === "canva");
  if (frame) out.push({ level: "stop", part: "design", message: `That’s Canva’s code for websites${placesOf([linesOf(source)(raw(frame))])}, and an email can’t show it. ${FROM_CANVA}` });
  const words = textOf(html, true).replace(/\s+/g, " ").trim();
  if (FILLER.test(words)) warn("There’s still filler text in it (“Lorem ipsum”). Put your own words there.");
  const open = leftOpen(words, i.fields, true);
  if (open) warn(open);
  const samples = samplesIn(words).filter((x) => !found.names("made_up", x));
  if (samples.length) out.push({ level: "warn", part: "design", message: sampleWords(samples), box: true });
  if (!words && !pictures && !frame) return [nothing, ...out];
  if (pictures && words.length < FEW) warn("It’s nearly all pictures, and many mail apps hide those until they’re asked for. Write the main thing in words as well.");
  return [...out, ...found.problems()];
}
/** A tag, a sheet or a comment that never ends takes everything after it with it. Said only when that's most likely words. */
function bitsOfSource(source: string): string | null {
  const s = source.replace(/\r\n?/g, "\n").trimEnd();
  let end = 0, open: string | null = null, at = 0;
  for (const b of bitsOf(s)) { end = b.at + (b.t === "close" ? 0 : b.raw.length); at = b.at; open = b.t === "comment" && !b.ended ? "comment" : b.t === "whole" && !b.ended ? `<${b.name}>` : null; if (b.t === "close") end = s.indexOf(">", b.at) + 1; }
  const line = (n: number) => { const l = s.slice(0, n).split("\n").length; return s.includes("\n") ? ` on line ${num(l)}` : ""; };
  if (open) return `The ${open}${line(at)} never ends, so nothing after it shows. Close it, or paste the whole of the code again.`;
  return end < s.length ? `The code stops in the middle of a tag${line(end)}, and nothing after that shows. Paste the whole of it again.` : null;
}

/** Gmail shows about the first 102 KB of an email, on a computer, and hides the rest behind a link. */
const KB = 1024, GMAIL = 102 * KB;
/** The sending service takes 1 MB at a time. That holds one person's email twice, once as plain words, and each quote in it counts double. */
const MOST = 900_000;
function sizeProblems(i: ContentIn): Problem[] {
  const token = "k".repeat(40), at = "https://links.studio-name.example/e", bytes = (s: string) => new TextEncoder().encode(s).length;
  let more = 0;
  // (as long as they'll be: a counted link, or for somebody who isn't counted its own address, and where it came from; a person's words. A picture that's inside its address is only the demo's)
  const { html, text } = drawEmail({ content: i.content, look: i.look, h: () => "w".repeat(24), to: (url) => { if (!/^https?:/i.test(url)) return url; const ours = `${at}/c/${token}/99`; more += Math.max(0, url.length + 100 - ours.length); return ours; }, leave: `${at}/u/${token}`, pixel: `${at}/o/${token}.gif` });
  const all = i.content.html === null ? html.replace(/ src="data:[^"]*"/g, ` src="${"w".repeat(120)}"`) : html, size = bytes(all), kb = num(Math.round(size / KB));
  const say = (level: Level, message: string): Problem[] => [{ level, part: "design", message }];
  if (bytes(JSON.stringify(all) + JSON.stringify(text)) + 2 * more > MOST) return say("stop", `It’s ${kb} KB, which is more than can be sent. ${/data:image/i.test(i.content.html ?? "") ? "Put its pictures on the web instead of inside the code." : "Take some of it out."}`);
  if (size > GMAIL) return say("warn", `It’s ${kb} KB, and Gmail shows about the first 102. The rest, with the link to unsubscribe, is hidden behind “View entire message”. Take some of it out.`);
  if (size > 95 * KB) return say("warn", `It’s ${kb} KB, very nearly more than Gmail shows (about 102). Take something out, or its end may be hidden.`);
  return size > 85 * KB ? say("warn", `It’s ${kb} KB. Gmail hides what comes after about 102, so there isn’t much room left.`) : [];
}

const UNREAD = "Kanbo can’t look through this email, so it can’t go out as it is. Take some of it out, or make it again more simply.";
const kept: { key: string; out: Problem[] }[] = [];
function insides(i: ContentIn): Problem[] {
  // (the page asks again whenever somebody is counted, and half a megabyte of code takes a moment)
  const key = i.content.html === null ? "" : JSON.stringify([i.content.html, i.look, i.fields]), was = key && kept.find((k) => k.key === key);
  if (was) return was.out;
  let all: Problem[];
  // (what can't be looked through can't be sent either: no answer isn't a yes)
  try { all = [...(i.content.html !== null && i.content.html !== undefined ? htmlProblems(i) : designProblems(i)), ...sizeProblems(i)]; } catch (e) { console.error("campaigns: an email couldn't be looked through", e instanceof Error ? e.name : ""); all = [{ level: "stop", part: "design", message: UNREAD }]; }
  if (key) { kept.unshift({ key, out: all }); kept.length = Math.min(kept.length, 2); }
  return all;
}
/** The words and the design: what stops it being sent, and what's worth a look. */
export function checkContent(i: ContentIn): Problem[] {
  return inOrder([...lineProblems(i), ...insides(i)]);
}

/* ---------- who it's from, and who gets it ---------- */
/** From this many on a day, the big mail services turn away a domain without a DMARC record. */
const BULK = 5_000;
const NO_REPLY = /(?:^|[._+-])(?:do[._-]?)?(?:no|not|dont)[._-]?reply|^(?:mailer-daemon|postmaster)/i;
function fromProblems(b: Brand | null, domain: SendingDomain | null, count: CountAnswer | null): Problem[] {
  const out: Problem[] = [], say = (level: Level, message: string) => out.push({ level, part: "from", message });
  if (!b) return [{ level: "stop", part: "from", message: "Choose who it’s from." }];
  const name = quote(b.name, 40), from = oneLine(b.fromName) || oneLine(b.name), wide = new TextEncoder().encode(from).length > 45;
  if (b.archivedAt) say("stop", `${name} is archived. Choose another brand, or bring it back in Settings.`);
  if (!b.fromEmail || !domain) say("stop", `${name} has ${b.fromEmail ? "no domain" : "no address"} to send from yet. An owner or admin adds one in Settings.`);
  else {
    const host = b.fromEmail.slice(b.fromEmail.lastIndexOf("@") + 1).toLowerCase(), policy = domain.records?.find((r) => r.what === "policy");
    if (domain.state !== "ready") say("stop", domain.state === "broken" ? `${domain.domain} has stopped working: one of its DNS records has gone or changed. Settings shows which.` : `${domain.domain} isn’t ready to send from yet: not all of its DNS records are there. Settings shows which are missing.`);
    if (host !== domain.domain.toLowerCase() && !host.endsWith(`.${domain.domain.toLowerCase()}`)) say("stop", `${b.fromEmail} isn’t on ${domain.domain}, so mail services would turn it away. Change one of them in Settings.`);
    // (Gmail, Yahoo and Outlook only ask it of those who write to many)
    const two = policy?.state === "wrong" && (policy.found?.match(/v=DMARC1/gi)?.length ?? 0) > 1;          // (a policy of their own is "wrong" there too, and just as good)
    if (domain.state === "ready" && (policy?.state === "missing" || two)) say(count && count.get >= BULK ? "stop" : "warn", two ? `${domain.domain} has two DMARC records, so mail services go by neither, and the big ones turn away anybody who writes to ${num(BULK)} people or more without one. Take one of them out of its DNS.`
      : `${domain.domain} has no DMARC record, and the big mail services turn away anybody who writes to ${num(BULK)} people or more without one. Settings has the line to add.`);
  }
  if (!b.noesIn) say("stop", `The people who’ve unsubscribed from ${name} aren’t in Kanbo yet, so they’d get this too. Import the list of them under Contacts. If nobody has ever unsubscribed, an owner or admin can say so in Settings.`);
  const missing = [!oneLine(b.company) && "company name", !oneLine(b.postalAddress) && "postal address"].filter(Boolean);
  if (missing.length) say("stop", `Every email has to say who sends it and where they are. An owner or admin adds ${name}’s ${missing.join(" and ")} in Settings.`);
  if (FIELD.test(from)) say("stop", `The name people see, ${quote(from)}, has a field in it, and nothing fills that in. Change it in Settings.`);
  else if (wide) say(/^[\x20-\x7e]*$/.test(from) ? "warn" : "stop", `The name people see, ${quote(from, 40)}, is too long. Give it a shorter one in Settings.`);
  if (/\p{Extended_Pictographic}/u.test(from.replace(/[©®™]/g, ""))) say("warn", "The name people see has an emoji in it, and some mail services take that for spam. Take it out in Settings.");
  const back = b.replyTo || b.fromEmail || "";
  if (NO_REPLY.test(back)) say("warn", `Answers go to ${back}, which looks as if nobody reads it. Choose an address in Settings where somebody does.`);
  return out;
}
function toProblems(c: Pick<Campaign, "audience" | "most">, fields: ContactField[], count: CountAnswer | null): Problem[] {
  const out: Problem[] = [], stop = (message: string) => out.push({ level: "stop", part: "to", message });
  const all = [...(c.audience?.include ?? []), ...(c.audience?.exclude ?? [])], wrong = pickProblem(c.audience, { fields, audiences: all.flatMap((x) => (x && "audience" in x ? [{ id: x.audience }] : [])) });     // (which audiences there are, the database says when it counts)
  if (wrong) { stop(wrong); return out; }
  if (c.most !== null && c.most !== undefined && !(c.most >= 1)) stop("Say how many people can get it, from 1 up, or take that limit off.");
  if (!count) return out;
  if (count.get <= 0) {
    const [why, n] = (Object.entries(count.out ?? {}) as [LeftOut, number][]).sort((a, b) => b[1] - a[1])[0] ?? [];
    stop(`Nobody would get it. ${why && n ? `${leftOutWords(why, n)}. ` : ""}Choose again who it’s for.`);
  } else if (count.get > count.leftThisMonth) stop(count.leftThisMonth > 0 ? `That’s ${people(count.get)}, and ${num(count.leftThisMonth)} more emails can go this month. Choose fewer people, or ask Kanbo to raise the limit.` : "This month’s emails are used up. Wait for the next month, or ask Kanbo to raise the limit.");
  return out;
}

export interface CampaignIn { campaign: Pick<Campaign, "name" | "subject" | "preview" | "design" | "html" | "audience" | "most">; brand: Brand | null; domain: SendingDomain | null; fields: ContactField[]; count: CountAnswer | null; now: Date }
const NOBODY: BrandLook = { name: "", logoUrl: null, theme: themeOf({} as BrandLook), company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null };
/** Everything that stops it, then everything worth a look, in the order of the checklist (from, to, subject, design, when, setup). `count` null: not known yet, so nothing is said about it. */
export function checkCampaign(i: CampaignIn): Problem[] {
  // a domain that ends in .example can't be anybody's: it's the demo's, and nothing leaves there
  const demo = !i.domain || /\.example$/i.test(i.domain.domain);
  return inOrder([...fromProblems(i.brand, i.domain, i.count), ...toProblems(i.campaign, i.fields, i.count), ...checkContent({ content: i.campaign, look: i.brand ?? NOBODY, fields: i.fields, demo })]);
}
