/* ============================================================
   KANBO CRM — Campaigns: an email or a picture that was made elsewhere, as
   the files somebody drops here: Canva's ZIP, the same one unpacked, or a
   page of code with its pictures. The pictures go up to us, and then their
   addresses go in, wherever the code names them. Everything else in it stays
   letter for letter: it's cleaned wherever it's used, like all other code.
   And what's still to fill in before it can go out, and what's kept of that
   when a newer version of it comes in.
   ============================================================ */
import { linkTrouble, samplesIn, unsaid, wantsOut } from "../../../../supabase/functions/_shared/campaigns/checks";
import { type Bit, attrOf, attrWords, bitsOf } from "../../../../supabase/functions/_shared/campaigns/clean";
import { cleanEmailHtml } from "../../../../supabase/functions/_shared/campaigns/email";
import { oneLine } from "../../../../supabase/functions/_shared/campaigns/fields";
import { addressOf } from "../../../../supabase/functions/_shared/campaigns/render";
import type { Piece } from "../../../../supabase/functions/_shared/campaigns/types";
import { decodeHtml, escapeHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { ZipError, entries, pieces } from "../../lib/zip";
import { errorText } from "../email/lib";
import { HTML_MOST, isPage, readPage } from "./DesignerHtml";
import { ADRIFT, FINE, PICTURE_TYPES, type Picture, type Ready, TALLEST, isPicture, preparePicture, preparePieces } from "./PictureField";

/* ---------- what was dropped ---------- */
export interface Dropped { file: File; /** where it was in the folder or the ZIP, "images/a.png" */ path: string }
/** The most that's opened here: packed, unpacked, and how many files. */
const PACKED = 20 * 1024 * 1024, UNPACKED = 60 * 1024 * 1024, FILES = 200;
/** What a computer puts in a folder by itself. (A Mac's ZIP has another half of every file, "__MACOSX/._a.png") */
const JUNK = /(?:^|\/)(?:__MACOSX\/|\.(?!\.?\/)|(?:thumbs\.db|desktop\.ini)$)/i;

/** What was dropped, folders opened. Call it inside the drop itself. */
export async function dropped(dt: DataTransfer): Promise<Dropped[]> {
  // (both lists are empty once the drop is over, so they're read before anything is waited for)
  const flat = Array.from(dt.files, (file) => ({ file, path: file.webkitRelativePath || file.name })), tops = Array.from(dt.items ?? [], (i) => i.webkitGetAsEntry?.() ?? null);
  if (!tops.some((e) => e?.isDirectory)) return flat;
  const out: Dropped[] = [];
  const open = async (e: FileSystemEntry | null): Promise<void> => {
    if (!e || out.length > FILES || JUNK.test(e.fullPath)) return;
    if (e.isFile) { const file = await new Promise<File | null>((ok) => (e as FileSystemFileEntry).file(ok, () => ok(null))); if (file) out.push({ file, path: e.fullPath.slice(1) }); return; }
    // (a browser gives a hundred at a time, and nothing when that was all)
    for (const r = (e as FileSystemDirectoryEntry).createReader(); ;) { const some = await new Promise<FileSystemEntry[]>((ok) => r.readEntries(ok, () => ok([]))); if (!some.length) return; for (const x of some) await open(x); }
  };
  for (const e of tops) await open(e);
  return out;
}
const isZipped = (f: { name: string; type: string }): boolean => /\.zip$/i.test(f.name) || /^application\/(?:x-)?zip(?:-compressed)?$/i.test(f.type);
export const isMailFile = (f: { name: string; type: string }): boolean => isZipped(f) || isPage(f as File) || isPicture(f as File);
/** For `<input accept>`. */
export const MAIL_FILES = `.zip,application/zip,.html,.htm,text/html,${PICTURE_TYPES}`;

/* ---------- opening it ---------- */
export type Opened =
  | { kind: "email"; name: string; html: string; pictures: Dropped[]; /** named in the code, but not there */ lost: string[]; /** the design's number in Canva, when the page says it: it can be opened there with that */ id?: string }
  | { kind: "pictures"; name: string; files: File[] }
  | { kind: "trouble"; words: string };
interface Thing { path: string; type: string; open(): Promise<File> }
/** What's wrong with it and what to do instead, in words for whoever brought it, by button or by dropping it. */
class Trouble extends Error {}
function no(words: string): never { throw new Trouble(words); }

const BY_HAND = "Unpack it on your computer, then drop the folder here.", IN_CANVA = "In Canva, choose Share, then Download, then HTML and images.";
const ZIP: Record<ZipError["why"], string> = { broken: "That ZIP couldn’t be opened. Download it again, then bring it in.", locked: `That ZIP has a password. ${BY_HAND}`, old: `This browser can’t open a ZIP. ${BY_HAND}` };
/** What else Canva gives, and what to choose there. */
const INSTEAD: [RegExp, string][] = [
  [/\.pdf$/i, "An email can’t show a PDF. Download it from Canva again as PNG, or as HTML and images if it’s an email."],
  [/\.(?:mp4|m4v|mov|webm)$/i, "An email can’t play a video. Download it from Canva again as a GIF or a PNG."],
  [/\.(?:pptx?|key)$/i, "An email can’t show a presentation. Download it from Canva again as PNG."],
];
/** The names a picture has. (One without an ending may be a picture as well.) */
const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|svg|bmp|hei[cf]|tiff?)$/i, NO_ENDING = /(?:^|\/)[^./]+$/;

export async function openMail(files: Dropped[]): Promise<Opened> {
  try { return await opened(files.map(({ file, path }): Thing => ({ path, type: file.type, open: async () => file })), null); }
  catch (e) { return { kind: "trouble", words: e instanceof Trouble ? e.message : e instanceof ZipError ? ZIP[e.why] : "That file couldn’t be read. Bring it in again." }; }
}
/** `zip`: the name of the ZIP they came out of. */
async function opened(all: Thing[], zip: string | null, deep = 0): Promise<Opened> {
  const things = all.filter((x) => !JUNK.test(x.path)), those = (are: (f: File) => boolean) => things.filter((x) => are({ name: x.path, type: x.type } as File));
  if (!things.length) no("There’s nothing in there. Download it again, then bring it in.");
  if (things.length > FILES) no(`There are more than ${FILES} files in there. Bring in only the email and its pictures.`);
  const pages = those(isPage), zips = those(isZipped);
  if (pages.length) return emailOf(pages, things, zip);
  if (zips.length > 1) no("Those are several ZIPs. Bring in one at a time.");
  if (zips.length && deep < 2) return opened(await unzipped(await zips[0].open()), nameOf(zips[0].path), deep + 1);
  const { compare } = new Intl.Collator("en", { numeric: true }), pictures = those(isPicture).sort((a, b) => compare(a.path, b.path)), out: File[] = [];
  if (!pictures.length) no(INSTEAD.find(([kind]) => things.some((x) => kind.test(x.path)))?.[1] ?? "There’s no email or picture in there. Bring in the ZIP from Canva, a page of HTML with its pictures, or a PNG, JPG or GIF.");
  for (const p of pictures) out.push(await p.open());
  return { kind: "pictures", name: called(zip, folderOf(pictures[0].path).pop(), nameOf(pictures[0].path)), files: out };
}
async function unzipped(f: File): Promise<Thing[]> {
  if (f.size > PACKED) no(`That ZIP is over 20 MB. ${BY_HAND}`);
  const b = new Uint8Array(await f.arrayBuffer());
  let left = UNPACKED;
  return [...entries(b)].filter(([path]) => !/[\\/]$/.test(path)).map(([path, e]): Thing => {
    // (nothing in a ZIP says what kind a file is. All others are known by their names)
    const type = /\.(?:avif|bmp)$/i.test(path) ? `image/${path.slice(path.lastIndexOf(".") + 1).toLowerCase()}` : "";
    return { path, type, open: async () => {
      const out: Uint8Array[] = [];
      // (counted as it comes out: what a ZIP says of its size may be a lie)
      for await (const p of pieces(b, e)) { if ((left -= p.length) < 0) no(`There’s more than 60 MB in that ZIP. ${BY_HAND}`); out.push(p); }
      return new File(out as BlobPart[], partsOf(path).pop() ?? "", { type });
    } };
  });
}

/** A path piece by piece: "./images/../a.png" is "a.png". */
const partsOf = (path: string): string[] => path.replace(/\\/g, "/").split("/").reduce<string[]>((out, x) => { if (x === ".." && out.length && out[out.length - 1] !== "..") out.pop(); else if (x && x !== ".") out.push(x); return out; }, []);
const folderOf = (path: string): string[] => partsOf(path).slice(0, -1);
/** "January news (1).zip" is "January news". */
const nameOf = (path: string): string => (partsOf(path).pop() ?? "").replace(/\.[^.]*$/, "").replace(/ \(\d+\)$/, "").trim();
/** The first that's a name at all: "1.png" isn't one, nor what everybody's page and folder of pictures is called. */
const called = (...names: (string | null | undefined)[]): string => names.find((x) => /\p{L}/u.test(x ?? "") && !/^(?:email|index|images?)$/i.test(x!)) ?? "Campaign";

/** Canva's page is email.html, most others' is index.html. Else it's the one that isn't further down than another. */
const rank = (path: string): number => { const at = ["email", "index"].indexOf(nameOf(path).toLowerCase()); return (at < 0 ? 2 : at) * 1000 + partsOf(path).length; };
async function emailOf(pages: Thing[], things: Thing[], zip: string | null): Promise<Opened> {
  const [page, next] = [...pages].sort((a, b) => rank(a.path) - rank(b.path));
  if (next && rank(next.path) === rank(page.path)) no(`There are ${pages.length} emails in there. ${zip === null ? "Bring in" : "Unpack it on your computer, then drop"} one of them together with its pictures.`);
  const got = await readPage(await page.open());
  if (got.trouble !== undefined) no(got.trouble);
  const { html } = got, home = folderOf(page.path);
  const there = things.filter((x) => PICTURE.test(x.path) || NO_ENDING.test(x.path)).map((x) => ({ path: seenFrom(home, partsOf(x.path)), open: x.open })), find = finder(there);
  const named = new Set<(typeof there)[number]>(), lost = new Set<string>(), pictures: Dropped[] = [];
  for (const a of picturesIn(html)) { const x = find(a); if (x) named.add(x); else if (CANVA.test(a) || (isFile(a) && PICTURE.test(bare(a)))) lost.add(told(a)); }
  const wrong = named.size ? null : canvaTrouble(html);
  if (wrong) no(wrong);
  if (lost.size && !named.size) no(zip === null ? "Its pictures aren’t with it. Bring in the whole ZIP, or drop the folder they’re in together." : "Its pictures aren’t in that ZIP. Download it again, and bring in the whole ZIP.");
  // (one without an ending: the browser finds out what it is)
  for (const x of named) { const f = await x.open(); pictures.push({ file: !f.type && NO_ENDING.test(x.path) ? new File([f], f.name, { type: "image/unknown" }) : f, path: x.path }); }
  // (Canva writes it in the page's head, and its team's after it)
  const id = /<meta name="keywords" content="(DA[\w-]{3,38}), ?BA[\w-]{3,38}"/i.exec(html)?.[1];
  return { kind: "email", name: called(zip, home[home.length - 1], oneLine(decodeHtml(/<title[^>]{0,200}>([^<]{0,200})/i.exec(html)?.[1] ?? "")), nameOf(page.path)), html, pictures, lost: [...lost], ...(id && { id }) };
}
/** Where a file is, seen from the page: "../shared/a.png". */
const seenFrom = (home: string[], to: string[]): string => { let n = 0; while (n < home.length && home[n] === to[n]) n++; return [...home.slice(n).map(() => ".."), ...to.slice(n)].join("/"); };

/** An address of Canva's, whatever it calls the place: what's there doesn't stay. (As the checks have it: a shop for canvases isn't Canva) */
const CANVA = /^(?:https?:)?\/\/(?:[^/?#]*[.-])?canva(?!s)/i;
/** Code that's only a way to something that's still at Canva: what to do instead, or null. (For what's pasted in as well.) */
export function canvaTrouble(html: string): string | null {
  for (const b of bitsOf(html)) if (b.t === "whole" && b.name === "iframe" && CANVA.test(attrOf(b.attrs, "src") ?? "")) return `That’s Canva’s code for websites, and an email can’t show it. ${IN_CANVA}`;
  return picturesIn(html).some((a) => CANVA.test(a)) ? `Its pictures are still at Canva, and won’t stay there for long. ${IN_CANVA}` : null;
}

/* ---------- which picture an address means ---------- */
const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } }, bare = (address: string): string => address.replace(/[?#].*$/s, "");
/** A file beside the page: not on the web, in the code itself, a place in the page, or something that's filled in later. */
const isFile = (address: string): boolean => !/^(?:$|#|\/\/|(?!file:)[a-z][a-z\d+.-]+:)|\{\{|\*\||%%|\$\{|\{%|<%|\[%/i.test(address);
/** An address as people read it, the same however it's written: "./images/my%20photo.jpg" is "images/my photo.jpg". */
const told = (address: string): string => (isFile(address) ? partsOf(decoded(address)).join("/") : decoded(address));
/** The very place it names, or else the one whose path ends the most like it: a folder can have moved, but not have another name. Two that are as like it as each other, and it's neither. */
function finder<T extends { path: string }>(all: readonly T[]): (address: string) => T | null {
  // (capitals, "%20" and the two ways to write an é don't count)
  const alike = (s: string) => partsOf(decoded(s).normalize("NFC").toLowerCase()), have = all.map((x) => ({ x, at: alike(x.path) })), known = new Map<string, T | null>();
  const best = (address: string): T | null => {
    const want = alike(address);
    let near: T | null = null, most = 0;
    for (const { x, at } of have) {
      let n = 0;
      while (n < want.length && n < at.length && want[want.length - 1 - n] === at[at.length - 1 - n]) n++;
      if (!n || (n < want.length && n < at.length)) continue;
      if (n === want.length && n === at.length) return x;
      if (n > most) { most = n; near = x; } else if (n === most) near = null;
    }
    return near;
  };
  return (address) => { if (!known.has(address)) known.set(address, isFile(address) ? best(address) ?? best(bare(address)) : null); return known.get(address)!; };
}

/* ---------- the code, piece by piece ---------- */
type Part = Bit & { /** only Outlook reads it */ outlook?: boolean };
/** All of it, with what's inside the comments that only Outlook reads. (`deep`: one can be in another. Nobody means more than that) */
function* partsIn(html: string, from = 0, deep = 0): Generator<Part> {
  for (const b of bitsOf(html)) {
    const only = b.t === "comment" && deep < 3 ? /^\[if [^\]]{1,100}\]>/i.exec(b.inner)?.[0].length : 0;
    b.at += from;
    if (b.t === "comment" && only) yield* partsIn(b.inner.slice(only), b.at + 4 + only, deep + 1); else { (b as Part).outlook = deep > 0; yield b; }
  }
}
interface Edit { at: number; was: string; now: string }
/** The code with some of its pieces written anew, and the rest letter for letter. */
function edited(html: string, edits: Edit[]): string {
  let out = "", from = 0;
  for (const e of edits.sort((a, b) => a.at - b.at)) { out += html.slice(from, e.at) + e.now; from = e.at + e.was.length; }
  return out + html.slice(from);
}
/** Every attribute of a tag that has a value. (And the words that haven't, so each is looked at once.) */
const ATTR = /([^\s"'<>/=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)|[^\s"'<>/=]+/g;
/** `quote`: around it, as it's written. In a tag that can be "&quot;". */
const URLS = /url\(\s*(?:("|'|&quot;|&apos;|&#0*3[49];|&#x0*2[27];)((?:(?!\1)[^\n])*)\1|((?:\\[^\n]|[^\s"'()\\])+))\s*\)/gi;
type Tag = Extract<Bit, { t: "open" }>;
/** The code with its pictures' addresses changed, wherever HTML can name one. `to` gives null for one that stays, and "" for none (in a `srcset` it stays then: a size without an address would be read as one). (`img`: the tag, when it's the address of an <img>) */
function withAddresses(html: string, to: (address: string, img?: Tag) => string | null): string {
  let tag: Tag | undefined;
  const inTag = (was: string, img?: Tag) => { const x = to(attrWords(was).trim(), img); return x === null ? null : escapeHtml(x); };
  const styles = (css: string, put: (was: string) => string | null) => css.replace(URLS, (all, quote = "", quoted?: string, plain?: string) => { const x = put((quoted ?? plain ?? "").replace(/\\(\W)/g, "$1")); return x === null ? all : `url(${quote}${x}${quote})`; });
  const attr = (all: string, name?: string, is?: string, value = "") => {
    const key = name?.toLowerCase(), q = /^["']/.test(value) ? value[0] : "", was = q ? value.slice(1, -1) : value;
    const now = key === "src" || key === "background" ? inTag(was, key === "src" ? tag : undefined) ?? was : key === "style" ? styles(was, (x) => inTag(x)) : key === "srcset" ? was.replace(/[^\s,]+(?:,+[^\s,]+)*/g, (x) => inTag(x) || x) : was;
    return now === was ? all : `${name}${is}${q || '"'}${now}${q || '"'}`;
  };
  const edits: Edit[] = [];
  for (const b of partsIn(html)) {
    tag = b.t === "open" && b.name === "img" ? b : undefined;
    const now = b.t === "open" ? b.raw.replace(ATTR, attr) : b.t === "whole" && b.name === "style" ? b.head + styles(b.inner, (x) => to(x.trim())) + b.raw.slice(b.head.length + b.inner.length) : b.raw;
    if (now !== b.raw) edits.push({ at: b.at, was: b.raw, now });
  }
  return edited(html, edits);
}
/** Every address it has for a picture. */
const picturesIn = (html: string): string[] => { const all = new Set<string>(); withAddresses(html, (a) => { all.add(a); return null; }); return [...all]; };
/** A tag with one of its attributes' values put in, in the place of what was there. */
function putIn(tag: string, name: string, value: string): string {
  let had = false;
  const put = `="${escapeHtml(value)}"`, now = tag.replace(ATTR, (all, key?: string) => (key?.toLowerCase() !== name ? all : ((had = true), key + put)));
  return had ? now : tag.replace(/^<[^\s/>]+/, (start) => `${start} ${name}${put}`);
}
/** The pictures that were cut, by the address of their first piece: each piece in an <img> of its own, one right under the other, like the one that was there. What's said of it is said once. (No pieces: it goes) */
function inPieces(html: string, cut: ReadonlyMap<string, Piece[]>): string {
  const edits: Edit[] = [];
  for (const b of partsIn(html)) {
    const all = b.t === "open" && b.name === "img" ? cut.get(attrOf(b.attrs, "src") ?? "") : undefined;
    if (b.t !== "open" || !all) continue;
    const tall = all.reduce((n, p) => n + p.h, 0), height = /^\s*(\d+)(?:px)?\s*$/.exec(attrOf(b.attrs, "height") ?? "")?.[1], had = attrOf(b.attrs, "style") ?? "", style = /(?:^|;)\s*display\s*:/i.test(had) ? had : `display:block;${had}`;
    const now = all.map((p, i) => {
      const share = (px: string) => String(Math.round((Number(px) * p.h) / tall));
      let tag = putIn(putIn(b.raw, "src", p.url), "style", style.replace(/((?:^|[;\s])height\s*:\s*)(\d+(?:\.\d+)?)(?=px)/gi, (_m, start: string, px: string) => start + share(px)));
      if (height) tag = putIn(tag, "height", share(height));
      return i ? putIn(tag, "alt", "") : tag;
    });
    edits.push({ at: b.at, was: b.raw, now: now.join("") });
  }
  return edited(html, edits);
}

/* ---------- bringing it in ---------- */
export type Up = (blob: Blob, name: string, forCode?: boolean) => Promise<string>;
export interface Going { done: number; of: number }
interface By { on?(g: Going): void; signal?: AbortSignal }
/** `refused`: it can't be used at all, however often it's tried */
type Failed = { path: string; why: string; refused?: boolean }[];

/** Four at a time, each made ready and then sent. Gives what didn't work, in the order it was asked for. When it's stopped it's over at once: nothing more is begun, and it's an AbortError. */
async function four<T>(all: readonly T[], { path, isUp, ready, send }: { path(x: T): string; isUp(x: T): boolean; ready(x: T): Promise<Ready[]>; send(x: T, ready: Ready[]): Promise<void> }, { on, signal }: By): Promise<Failed> {
  const failed = new Map<T, Failed[number]>(), stopped = () => new DOMException("Stopped", "AbortError"), stop = () => { if (signal?.aborted) throw stopped(); }, left = all.filter((x) => !isUp(x));
  let next = 0, done = all.length - left.length;
  const say = () => { stop(); if (all.length) on?.({ done, of: all.length }); };
  const some = async () => {
    while (next < left.length) {
      const x = left[next++];
      let r: Ready[] | null = null;
      try { r = await ready(x); stop(); await send(x, r); done++; } catch (e) { failed.set(x, { path: path(x), why: e instanceof TypeError ? ADRIFT : errorText(e, ADRIFT), ...(!r && { refused: true }) }); }
      say();
    }
  };
  say();
  await Promise.race([Promise.all([some(), some(), some(), some()]), new Promise((_, over) => signal?.addEventListener("abort", () => over(stopped()), { once: true }))]);
  return all.flatMap((x) => failed.get(x) ?? []);
}
const sent = (ready: Ready[], up: Up, forCode?: boolean): Promise<Piece[]> => Promise.all(ready.map(async (r) => ({ url: await up(r.blob, r.name, forCode), w: r.w, h: r.h })));
/** Outlook on Windows shows no more than 1,728 px of a picture's height. One that's taller is made smaller, if there are still 1.5 dots for every px it's shown at. Else it's cut. (`wide`: how wide an <img> shows it · `whole`: it's named elsewhere too, where only one address can stand) */
const SHARP = 1.5;
async function fitting(file: File, wide: number | undefined, whole: boolean): Promise<Ready[]> {
  const r = await preparePicture(file, undefined, true), w = Math.floor((r.w * TALLEST) / r.h);
  // (drawn again it would lose a little, and have another address in another browser, where nothing said of it would be found again)
  if (wide === undefined || r.h <= TALLEST || r.blob.type === "image/gif") return [file.size <= FINE && plain(new Uint8Array(await file.arrayBuffer()), r.w) ? { ...r, blob: file } : r];
  return whole || w >= wide * SHARP ? [await preparePicture(file, w, true)] : preparePieces(file, undefined, true);
}
/** A PNG or a JPEG that's just as wide, with nothing in it but the picture. (Any other may say where it was taken, who made it or which way up it goes, or have colours of its own) */
function plain(b: Uint8Array, wide: number): boolean {
  const two = (at: number) => b[at] * 256 + b[at + 1], four = (at: number) => two(at) * 65536 + two(at + 2);
  let same = false;
  if (two(0) === 0xffd8) for (let at = 2; b[at] === 0xff && b[at + 1] <= 0xe0; at += 2 + two(at + 2)) {
    const kind = b[at + 1];
    if (kind === 0xda) return same;                                             // (here the picture begins)
    if (kind >= 0xc0 && kind <= 0xc2) same = two(at + 7) === wide && b[at + 9] < 4;
  }
  if (four(0) === 0x89504e47) for (let at = 8; at < b.length; at += 12 + four(at)) {
    const kind = String.fromCharCode(...b.subarray(at + 4, at + 8));
    if (kind === "IEND") return same;
    if (kind === "IHDR") same = four(at + 8) === wide; else if (!/^(?:IDAT|PLTE|tRNS|sRGB|gAMA|cHRM|sBIT|bKGD|pHYs)$/.test(kind)) return false;
  }
  return false;
}
type Email = Extract<Opened, { kind: "email" }>;
/** The same email without some of its pictures, by their paths: those that can't be used. */
export function without(o: Email, paths: string[]): Email {
  const like = finder(o.pictures), off = new Set(paths);
  return { ...o, pictures: o.pictures.filter((p) => !off.has(p.path)), lost: [...o.lost, ...picturesIn(o.html).filter((a) => off.has(like(a)?.path ?? "")).map(told)] };
}
/** The pictures go up, then their addresses go in, everywhere the code names them, and those that are lost go out of it: an empty frame is no use to anybody. Nothing half done comes back. `kept`: what's up already, so trying again only does the rest (a new one for every file that's opened). */
export async function bringInEmail(o: Email, up: Up, by: By & { kept?: Map<string, string> } = {}): Promise<{ html: string } | { failed: Failed }> {
  // (what's lost stays lost: with fewer to choose from, another picture might look like it)
  const kept = by.kept ?? new Map<string, string>(), lost = new Set(o.lost), like = finder(o.pictures), find = (a: string) => (lost.has(told(a)) ? null : like(a));
  const wide = new Map<Dropped, number>(), whole = new Set<Dropped>();
  withAddresses(o.html, (a, img) => { const p = find(a); if (p && img) wide.set(p, Math.max(wide.get(p) ?? 0, Number(attrOf(img.attrs, "width")) || 600)); if (p && (!img || attrOf(img.attrs, "srcset") !== null)) whole.add(p); return null; });
  const failed = await four(o.pictures, {
    path: (p) => p.path, isUp: (p) => kept.has(p.path), ready: (p) => fitting(p.file, wide.get(p), whole.has(p)),
    // (written down as text: whoever keeps it needn't know that one can be several)
    send: async (p, ready) => { kept.set(p.path, JSON.stringify(await sent(ready, up, true))); },
  }, by);
  if (failed.length) return { failed };
  const there = new Map(o.pictures.map((p) => [p, JSON.parse(kept.get(p.path)!) as Piece[]])), GONE = "kanbo:gone", cut = new Map([[GONE, []], ...[...there.values()].filter((all) => all.length > 1).map((all): [string, Piece[]] => [all[0].url, all])]);
  return { html: ourWayOut(inPieces(withAddresses(o.html, (a, img) => { const p = find(a); return p ? there.get(p)![0].url : !lost.has(told(a)) ? null : img ? GONE : ""; }), cut)) };
}
export async function bringInPictures(files: File[], up: Up, by: By & { kept?: Map<File, Picture> } = {}): Promise<{ pictures: Picture[] } | { failed: Failed }> {
  const kept = by.kept ?? new Map<File, Picture>();
  const failed = await four(files, {
    path: (f) => f.name, isUp: (f) => kept.has(f), ready: (f) => preparePieces(f, undefined, true),
    send: async (f, ready) => { const [first, ...more] = await sent(ready, up); kept.set(f, more.length ? { ...first, more } : first); },
  }, by);
  return failed.length ? { failed } : { pictures: files.map((f) => kept.get(f)!) };
}

/* ---------- where it came from ---------- */
/** Where an email came from: a note at the very top of its code. The cleaner drops it, so nobody who gets the email sees it. */
export type From = { by: "canva"; id: string; page: number; at: string; title: string } | { by: "file"; title: string; /** its number in Canva, when it's from there */ id?: string };
const NOTE = /^<!-- kanbo-from (?:canva ([\w-]{1,100}) (\d{1,4}) (\d{4}-[\w:.+-]{1,40})|file(?: ([\w-]{5,40}))?) ([^\s<>]*) -->\n?/;
export function fromOf(html: string): From | null {
  const m = NOTE.exec(html);
  if (!m) return null;
  const title = decoded(m[5]);
  return m[1] ? { by: "canva", id: m[1], page: Number(m[2]), at: m[3], title } : { by: "file", title, ...(m[4] && { id: m[4] }) };
}
/** The code with that note, in place of the one it had. Null: without any. */
export function withFrom(html: string, from: From | null): string {
  const code = html.replace(NOTE, "");
  if (!from) return code.replace(KEPT, "");
  // (nothing in it can end the comment: a title may be anything. Half an emoji can't be written)
  const plain = (s: string) => s.replace(/[^\w:.+-]/g, ""), title = encodeURIComponent(from.title.slice(0, 200).replace(/\p{Cs}/gu, ""));
  return `<!-- kanbo-from ${from.by === "canva" ? `canva ${plain(from.id)} ${from.page} ${plain(from.at)}` : /^[\w-]{5,40}$/.test(from.id ?? "") ? `file ${from.id}` : "file"} ${title} -->\n${code}`;
}
/** What goes with it from version to version: what it was as it came in, in short, and the versions before it, the last one first. A second note, under the first, so it's there on another day, on another computer and in a copy of the campaign. Nobody who gets the email sees that either. */
interface Kept { as: string; before: Version[] }
/** A version as it's remembered: seven letters for each thing that's seen in it (the last two for the cell it's in), the pictures its styles name, and where its links went, by their place among those things. */
interface Version { things: string; sheet: string; went: [number, string][] }
const KEPT = /^<!-- kanbo-kept ([\w+/]+={0,2}) -->\n?/, KEPT_MOST = 60_000;
/** The notes at the top of it, and the code itself. */
function parted(html: string): { from: string; kept: string; code: string } {
  const from = NOTE.exec(html)?.[0] ?? "", rest = html.slice(from.length), kept = KEPT.exec(rest)?.[0] ?? "";
  return { from, kept, code: rest.slice(kept.length) };
}
function keptIn(html: string): Kept | null {
  try {
    const { as, before } = JSON.parse(atob(KEPT.exec(parted(html).kept)![1])) as Kept;
    // (it's in code that anybody can change)
    return typeof as !== "string" || !Array.isArray(before) ? null : { as, before: before.filter((v) => typeof v?.things === "string" && typeof v.sheet === "string" && Array.isArray(v.went) && v.went.every((x) => Array.isArray(x) && Number.isInteger(x[0]) && typeof x[1] === "string" && addressOf(x[1]) !== null)).slice(0, 3) };
  } catch { return null; }
}
/** (the versions longest ago go first when it's too much) */
function withKept(html: string, { as, before }: Kept): string {
  const { from, code } = parted(html);
  for (let n = Math.min(before.length, 3); n >= 0; n--) {
    const note = `<!-- kanbo-kept ${btoa(JSON.stringify({ as, before: before.slice(0, n) }).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`))} -->\n`;
    if (note.length < KEPT_MOST && from.length + note.length + code.length <= HTML_MOST) return from + note + code;
  }
  return from + code;
}
/** As it comes in, before anything is filled in: known again when the same file comes in once more. */
export const asItCame = (html: string): string => withKept(html, { as: whole(parted(html).code), before: [] });
/** The code as it's shown to be changed: without what's kept with it. */
export const codeOf = (html: string): string => { const { from, code } = parted(html); return from + code; };
/** That code once it's been changed, with what's kept. (What's something else by now has nothing of it) */
export const withCode = (html: string, to: string): string => { const x = parted(to), kept = x.from && !x.kept && keptIn(html); return kept ? withKept(to, kept) : to; };
/** Two of the same email, whatever is kept with them. */
export const sameCode = (a: string, b: string): boolean => parted(a).code === parted(b).code;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** A text in five letters, to know it again by. */
function five(x: string, seed = 0): string {
  let h = 0xdeadbeef ^ seed;
  for (let i = 0; i < x.length; i++) h = Math.imul(h ^ x.charCodeAt(i), 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h ^= h >>> 13;
  let out = ""; for (let i = 0; i < 30; i += 6) out += LETTERS[(h >>> i) & 63];
  return out;
}
const whole = (x: string): string => [1, 2, 3, 4].map((n) => five(x, n)).join("") + x.length.toString(36);

/* ---------- what's left to fill in ---------- */
/** Where the ones with its words went in the versions before this one, the likeliest first, three at most. `same`: it looks the same as one that went there. `one`: in the last version they all went to one page. */
export interface Again { to: string[]; same?: string; one?: true }
/** `n`: the how-manieth it is, which stays the same when something is filled in. */
export interface ToFinish {
  links: { n: number; words: string; /** the picture to press, when there are no words */ src?: string; /** what's said just before it, when another one has the same words */ near?: string; /** and the picture that stands just before it */ pic?: string; /** where it may have gone before */ again?: Again }[];
  pictures: { n: number; src: string }[]; /** Canva's sample details still in it, as they stand there */ sample: string[];
}
interface Link {
  n: number; at: number; was: string; outlook: boolean; name: string; to: string | null; /** it needn't go anywhere: a place to jump to, or a shape of Outlook's */ still: boolean; /** Outlook's: the one everybody else sees, when that comes right after it in the same cell */ next: Link | null;
  words: string; /** the picture in it, and what's said of that */ src: string; alt: string; /** what's said since the link before it */ before: string; /** the last picture that's shown since that one begins */ pic: string; /** what it's known by */ key: string;
}
interface Pic { n: number; at: number; was: string; src: string; alt: string | null; /** nobody looks at it: it holds a space open, or only Outlook has it */ spare: boolean }

const wordsOf = (s: string): string => oneLine(decodeHtml(s).replace(/\s+/g, " "));
const theEnd = (s: string): string => (s.length > 60 ? `…${s.slice(-61).replace(/^\S*\s/, "")}` : s);
const ON_THE_WEB = /^(?:https?:)?\/\//i, UNKNOWN = "[?]";
/** What Outlook draws a button with, and what it shows a picture with. */
const SHAPE = /^v:(?:roundrect|rect|shape|oval|image)$/, SHAPES = /^v:(?:image|imagedata|fill)$/, INLINE = /^(?:span|b|strong|i|em|u|font|a|sup|sub|small|big)$/;
const SPACER = /(?:^|\/)(?:spacer|blank|clear|transparent|pixel)[\dx_-]*\.(?:gif|png)(?:[?#]|$)/i, THIN = /(?:^|;)\s*(?:(?:width|height)\s*:\s*[0-8](?:\.\d+)?(?:px)?\s*(?:;|!|$)|display\s*:\s*none)/i;
/** Something that's filled in later, in anybody's way of writing it. (As in an address: "%7B%7B" is one too) */
const IN_IT = /\{\{|%7B%7B|\*\||%%|\$\{|\{%|<%|\[%/i;
/** What the checks stop an address for, when a better one puts it right (their `box`): it's missing, it isn't one, it's on somebody's own computer, it's an example, or it belongs to another platform or to one person. */
const NOWHERE = new Set<string | null>(["nowhere", "bad", "here", "made_up", "counted", "somebodys"]);
/** The same, and one with a field in it. (Not Canva's own tags: once it's cleaned those are gone, or ours are there instead) */
function leadsNowhere(to: string): boolean {
  const wrong = linkTrouble(to, "");
  if (wrong !== "field") return NOWHERE.has(wrong);
  const [a] = bitsOf(cleanEmailHtml(`${putIn("<a>", "href", to)}x</a>`).html);
  return a?.t === "open" && linkTrouble(attrOf(a.attrs, "href") ?? "", "") === "field";
}

/** The things people see, one after the other: a line of words (`own`: some of those are no link), a picture (`in`: the link it's in), or a link. */
type Sight = { cell: Cell | null } & ({ line: string; own: boolean } | { pic: string; in: Link | null } | { link: Link });
/** A cell of a table. `path`: which one of its row it is, and so is the one around it, where a row has several. */
interface Cell { row: { cells: number }; n: number; up: Cell | null; path: string }
interface Seen { links: Link[]; pics: Pic[]; text: string; things: Sight[]; /** the pictures its styles name, in short ("?": one that isn't on the web) */ sheet: string; nowhere(l: Link): boolean; /** the button people see, for the same one again that only Outlook has */ twin: Map<Link, Link>; /** the links to ask for */ todo: Link[] }
const TELLS = /[\p{L}\p{N}]/u;
/** Words to be compared: however they're written, and whatever stands between them. A sign tells one from another as well: "C#", "A*", an emoji, the flag of Wales (which is written in letters nobody sees). */
const plainly = (x: string): string => (x.normalize("NFC").replace(/[|\u00ad\u200b-\u200d\u2060\ufeff]/g, (c) => (c === "|" ? " " : "")).toLowerCase().match(/[\p{L}\p{M}\p{N}\p{S}#*%&@\u{E0020}-\u{E007F}]+/gu) ?? []).join(" ");
function look(html: string): Seen {
  const links: Link[] = [], pics: Pic[] = [], text: string[] = [], things: Sight[] = [], sheet: string[] = [], cells: Cell[] = [], tables: { up: Cell | null; row: Cell["row"] | null }[] = [];
  let open: Link[] = [], before = "", pic = "", just: Link[] = [], cell: Cell | null = null;           // (`just`: drawn by Outlook, and nothing's been seen since)
  // the block that's being read: all it says, what of that is no link, and the links
  let all = "", own = "", begun: Link[] = [];
  const turn = () => {
    const told = TELLS.test(own), lines = (told ? all : own).split("\n").map(plainly).filter(Boolean);
    for (const line of lines) things.push({ line, own: told, cell });
    for (const link of begun) things.push({ link, cell });
    all = own = ""; begun = [];
  };
  const show = (address: string, inside: Link[]) => { turn(); things.push({ pic: ON_THE_WEB.test(address) ? address : UNKNOWN, in: inside[0] ?? null, cell }); };
  for (const b of partsIn(html)) {
    const outlook = !!b.outlook;
    if (b.t === "whole" && b.name === "style" && !outlook) for (const m of b.inner.matchAll(URLS)) sheet.push(m[2] ?? m[3]);
    if (b.t !== "text" && b.t !== "open" && b.t !== "close") continue;
    // (a word can be broken up, "<span>U</span><span>pdate</span>": only what isn't part of a line is a gap)
    // (what only Outlook has isn't part of what everybody presses, and a shape of its own that only stands behind that, or behind its own button, has no words)
    const said = b.t === "text" ? b.raw : INLINE.test(b.name) ? "" : " ", inside = open.filter((l, i) => (outlook ? l.outlook && (!l.still || i === open.length - 1) : !l.still));
    if (said) for (const l of inside) l.words += said;
    if (!outlook) {
      if (b.t === "text") { const x = decodeHtml(b.raw).replace(/\s+/g, " "); all += x; if (!inside.length) own += x; }
      else if (b.name === "br") { all += "\n"; own += "\n"; }
      else if (said && b.name !== "img") turn();
      const table = tables[tables.length - 1];
      if (b.t === "text") { /* it's in the cell it's in */ }
      else if (b.name === "table") { if (b.t === "open") tables.push({ up: cell, row: null }); else if (table) { cell = table.up; tables.pop(); } }
      else if (table && b.name === "tr") { cell = table.up; table.row = b.t === "open" ? { cells: 0 } : null; }
      else if (table && b.t === "open" && (b.name === "td" || b.name === "th")) { table.row ??= { cells: 0 }; cells.push(cell = { row: table.row, n: table.row.cells++, up: table.up, path: "" }); }
    }
    if (said && !outlook) { text.push(said); if (!inside.length) before += said; }
    if (just.length && !outlook && (b.t === "text" ? b.raw.trim() : b.name === "img" || (b.t === "close" && b.name === "td"))) just = [];
    if (b.t === "text") continue;
    // (a link ends where the next one begins)
    if (open.length && (b.t === "close" || b.name === "a")) open = open.filter((l) => l.name !== b.name || l.outlook !== outlook);
    if (b.t === "close") continue;
    const has = (name: string) => attrOf(b.attrs, name);
    // (a picture can lie behind the words as well)
    if (!outlook) for (const x of [has("background"), ...Array.from((has("style") ?? "").matchAll(URLS), (m) => m[2] ?? m[3])]) if (x) show(x.trim(), inside);
    if (b.name === "img") {
      const src = has("src") ?? "", alt = has("alt"), thin = (side: string) => /^\s*[0-8](?:px)?\s*$/.test(has(side) ?? ""), space = !src || thin("width") || thin("height") || SPACER.test(src) || THIN.test(has("style") ?? "");
      pics.push({ n: pics.length, at: b.at, was: b.raw, src, alt, spare: outlook || space });
      if (!space && !outlook) { show(src, inside); pic = src; }
      for (const l of inside) if (!l.src) { l.src = src; l.alt = unsaid(alt) ? "" : alt!; }
    } else if (b.name === "a" || b.name === "area" || (outlook && SHAPE.test(b.name))) {
      const to = has("href"), l: Link = { n: links.length, at: b.at, was: b.raw, outlook, name: b.name, to, still: to === null && (b.name !== "a" || has("name") !== null || has("id") !== null), next: null, words: "", src: b.name === "v:image" ? has("src") ?? "" : "", alt: has("alt") ?? "", before: "", pic: "", key: "" };
      links.push(l); if (!l.still && !outlook) begun.push(l);
      if (!outlook) { l.before = before; before = ""; l.pic = pic; pic = ""; if (just.length === 1) just[0].next = l; just = []; } else if (to !== null) just.push(l);
      if (b.name === "a" || (b.name !== "area" && !/\/>$/.test(b.raw))) open = [...open.slice(-3), l];
    }
  }
  turn();
  for (const c of cells) c.path = ((c.row.cells > 1 ? `${c.n}.` : "") + (c.up?.path ?? "")).slice(0, 40);
  for (const l of links) { l.words = wordsOf(l.words); l.key = l.words.toLowerCase() || (l.src && `\n${l.src}`); }
  let places: Set<string> | null = null;
  const jump = (to: string) => (places ??= new Set(Array.from(html.matchAll(/\b(?:id|name)\s*=\s*["']?([^"'\s>]+)/gi), (m) => m[1]))).has(to);
  // (and with nothing in it there's nothing to press)
  // (one to unsubscribe that has an address isn't put right by another: the checks say to take it out)
  const nowhere = (l: Link) => !l.still && !(/^\s*[^\s#]/.test(l.to ?? "") && wantsOut(l.words || l.alt)) && (l.to === null || (l.name === "a" && !l.outlook && /^\s*#?\s*$/.test(l.to)) ? !!l.key : /^\s*#/.test(l.to) ? !jump(l.to.trim().slice(1)) : leadsNowhere(l.to));
  const twin = new Map<Link, Link>(), alike = new Map<string, { seen: Link[]; drawn: Link[] }>();
  for (const l of links) { const by = alike.get(l.key) ?? { seen: [], drawn: [] }; alike.set(l.key, by); (l.outlook ? by.drawn : by.seen).push(l); }
  // (by their words: the first for the first, when there are as many. Else by where it stands, or by the only one with those words)
  for (const [key, { seen, drawn }] of alike) drawn.forEach((l, i) => { const t = (key && seen.length === drawn.length && seen[i]) || l.next || (key && seen.length === 1 && seen[0]); if (t) twin.set(l, t); });
  return { links, pics, text: text.join(""), things, sheet: sheet.every((x) => ON_THE_WEB.test(x)) ? sheet.join("\n") && five(sheet.join("\n")) : "?", nowhere, twin, todo: links.filter((l) => { const t = twin.get(l); return nowhere(l) && !(t && nowhere(t)); }) };
}

/** Links as people know them. Where the email has more with the same words, what each stands behind is said as well. */
function named(links: Link[], all: Link[]): ToFinish["links"] {
  const same = new Map<string, number>();
  for (const l of all) if (!l.still && (!l.outlook || links.includes(l))) same.set(l.key, (same.get(l.key) ?? 0) + 1);
  return links.map((l) => { const more = same.get(l.key)! > 1, near = more ? theEnd(wordsOf(l.before)) : ""; return { n: l.n, words: l.words || l.alt, ...(!l.words && l.src ? { src: l.src } : {}), ...(near ? { near } : {}), ...(more && l.pic ? { pic: l.pic } : {}) }; });
}
/** What stops it from going out, or some people from knowing what's there. Nothing that's fine as it is. `offers`: with where those buttons went in the versions before this one. */
export function toFinish(html: string, offers = false): ToFinish {
  const seen = look(html), { pics, text, todo } = seen, once = new Set<string>(), before = offers && todo.length ? keptIn(html)?.before : null, again = before?.length ? offersIn(seen, before) : null;
  return {
    links: named(todo, seen.links).map((l, i) => { const x = again?.(todo[i]); return x ? { ...l, again: x } : l; }),
    // (a picture that's there ten times is asked for once)
    pictures: pics.filter((p) => !p.spare && unsaid(p.alt) && !once.has(p.src) && !!once.add(p.src)).map((p) => ({ n: p.n, src: p.src })),
    sample: samplesIn(wordsOf(text)),
  };
}
/** The links people press that lead somewhere. */
const leading = ({ links, nowhere }: Seen): Link[] => links.filter((l) => !l.outlook && !l.still && !!l.to?.trim() && (!!l.key || l.name === "area") && !/^\s*#/.test(l.to) && !IN_IT.test(l.to) && !nowhere(l));
/** An address as it's read: "https://www" or "http://" or a "/" at its end make it no other one. */
export const readAs = (to: string): string => to.trim().replace(/^(?:https?:\/\/|mailto:|tel:)/i, "").replace(/\/$/, "");
/** (nobody's own email has more in it than this) */
const THINGS_MOST = 1500;
const tokenOf = (t: Sight): string => five("link" in t ? `0${t.link.key}` : "pic" in t ? `2${t.in ? "-" : ""}${t.pic}` : `1${t.own ? "" : "-"}${t.line}`) + five(t.cell?.path ?? "").slice(0, 2);
function remembered(seen: Seen): Version | null {
  const { things, sheet } = seen, at = new Map<Link, number>(), went: Version["went"] = [];
  if (things.length > THINGS_MOST) return null;
  things.forEach((t, i) => { if ("link" in t) at.set(t.link, i); });
  for (const l of leading(seen)) if (l.key && at.has(l)) went.push([at.get(l)!, l.to!.trim()]);
  return went.length ? { things: things.map(tokenOf).join(""), sheet, went } : null;
}
/** What's offered for one that's asked again: the page of the one that looks the same, then of those that had the most beside them that it has too, of the one that stood last when it does, and where the most went. */
function offersIn(seen: Seen, before: readonly Version[]): (l: Link) => Again | undefined {
  interface Page { as: string; to: string; at: number[] }
  const { things, todo } = seen, is = things.map(tokenOf), place = new Map<Link, number>(), times = new Map<string, number>(), asked = new Set(todo), there = new Set(leading(seen)), used = new Set(Array.from(there, (l) => `${l.key}\n${readAs(l.to!)}`));
  things.forEach((t, i) => { if ("link" in t) place.set(t.link, i); else if ("pic" in t) times.set(t.pic, (times.get(t.pic) ?? 0) + 1); });
  const empty = (l: Link) => /^(?:#|https?:\/*)?$/i.test((l.to ?? "").trim());
  /** how many with the same words come after each */
  const endsOf = (all: readonly string[]) => { const n = new Map<string, number>(), out: number[] = []; for (let i = all.length; i--; ) { const x = all[i].slice(0, 5), k = n.get(x) ?? 0; out[i] = k; n.set(x, k + 1); } return out; };
  /** what's over it, and under it, as far as the next one with the same words. (Several in a row have the same things over them) */
  const besides = (all: readonly string[]) => { const known = new Map<number, Set<string>[]>(); return (i: number) => { let x = known.get(i); if (!x) known.set(i, (x = [-1, 1].map((step) => { const out = new Set<string>(); for (let n = i + step; n >= 0 && n < all.length && out.size < 12; n += step) { const one = all[n].slice(0, 5); if (one !== all[i].slice(0, 5)) out.add(one); else if (out.size) break; } return out; }))); return x; }; };
  const versions = before.map((v) => {
    const all = v.things.match(/.{7}/g) ?? [], to = new Map(v.went.filter(([n]) => n in all)), by = new Map<string, Map<string, Page>>();
    for (const [n, x] of to) { const key = all[n].slice(0, 5), as = readAs(x), pages = by.get(key) ?? new Map<string, Page>(), p = pages.get(as); by.set(key, pages); if (!p) pages.set(as, { as, to: x, at: [n] }); else { p.at.push(n); if (/^https:/i.test(x) && !/^https:/i.test(p.to)) p.to = x; } }
    return { all, to, by, sheet: v.sheet, ends: endsOf(all), beside: besides(all) };
  });
  const ends = endsOf(is), beside = besides(is);
  const rowsOf = (t: Sight): object[] => { const out: object[] = []; for (let c = t.cell; c; c = c.up) if (c.row.cells > 1) out.push(c.row); return out; };
  /** Whether it looks as that one did: everything around it, up and down, as far as the next one with the same words. Not before something was passed that tells one card from another, which may stand over its buttons, between them or under them: a picture that's there only once (an icon is everywhere), or two lines, if the two don't stand side by side. Past others as well: two after such a picture, three after such lines, where there's something in between. (A heading over several cards can be another one by now. That's why it's a question) */
  const looksAs = (i: number, own: Link, v: (typeof versions)[number], j: number): boolean => {
    const rows = rowsOf(things[i]);
    if (is[i] !== v.all[j]) return false;                                       // (its own column: a class can move to another day)
    for (const step of [-1, 1]) for (let n = 1, pic = false, told = false, lines = 0, others = 0, since = false; n < 120; n++) {
      const t = things[i + n * step], were = v.all[j + n * step];
      if (!t && !were) break;
      if (!t || is[i + n * step] !== were) return false;
      if ("pic" in t) { if (t.pic === UNKNOWN) return false; pic ||= t.in !== own && times.get(t.pic) === 1; since ||= !t.in; }
      else if ("line" in t) { if (t.own) { since = true; told ||= ++lines > 1; } }
      else {
        // (one that has its address from the design says something by that too. And what's only half an address can't be compared)
        if (there.has(t.link) ? readAs(t.link.to!) !== readAs(v.to.get(j + n * step) ?? "") : asked.has(t.link) && !empty(t.link)) return false;
        const apart = told && !rowsOf(t).some((r) => rows.includes(r));
        if (since) others++;
        if (t.link.key === own.key ? pic || apart : (pic && others > 1) || (apart && others > 2)) break;
        since = false; lines = 0;
      }
    }
    return true;
  };
  return (l) => {
    const i = place.get(l), key = five(`0${l.key}`), had = l.key ? versions.filter((v) => v.by.has(key)) : [], [last] = had, to = new Map<string, string>();
    if (!last) return undefined;
    const pages = (v: typeof last) => [...v.by.get(key)!.values()].map((p) => ({ ...p, free: !used.has(`${l.key}\n${p.as}`) })).sort((a, b) => b.at.length - a.at.length || +b.free - +a.free), first = pages(last);
    let same: string | undefined;
    // (thousands aren't compared with thousands)
    if (i !== undefined && todo.length * first.reduce((n, p) => n + p.at.length, 0) < 100_000) {
      if (empty(l) && seen.sheet !== "?") for (const v of had) { const like = v.sheet === seen.sheet ? [...v.by.get(key)!.values()].filter((p) => p.at.some((j) => looksAs(i, l, v, j))) : []; if (like.length === 1) same = like[0].to; if (like.length) break; }
      if (same) to.set(readAs(same), same);
      const mine = beside(i), alike = (p: Page) => Math.max(...p.at.map((j) => last.beside(j).reduce((n, its, k) => { for (const x of its) if (mine[k].has(x)) n++; return n; }, 0)));
      for (const { p } of first.map((p) => ({ p, n: alike(p), end: p.at.some((j) => last.ends[j] === ends[i]) })).sort((a, b) => b.n - a.n || +b.end - +a.end)) if (to.size < 3) to.set(p.as, p.to);
    }
    for (const v of had) for (const p of (v === last ? first : pages(v)).slice(0, 3)) if (to.size < 3 && !to.has(p.as)) to.set(p.as, p.to);
    return { to: [...to.values()], ...(same ? { same } : {}), ...(first.length === 1 ? { one: true } : {}) };
  };
}
/** What's been filled in already, in the order of the email, so that it can be put right. Only what people press and see; not our own fields, nor a place to jump to. */
export interface FilledIn { links: { n: number; words: string; src?: string; near?: string; pic?: string; to: string }[]; pictures: { n: number; src: string; /** "": it's only there to look nice */ alt: string }[] }
export function filledIn(html: string): FilledIn {
  const seen = look(html), { pics } = seen, once = new Set<string>(), there = leading(seen);
  return {
    links: named(there, seen.links).map((l, i) => ({ ...l, to: there[i].to!.trim() })),
    pictures: pics.flatMap((p) => (p.spare || p.alt === null || unsaid(p.alt) || once.has(p.src) ? [] : (once.add(p.src), [{ n: p.n, src: p.src, alt: p.alt }]))),
  };
}
/** A button of their own that says "Unsubscribe" and goes nowhere, or to an example, gets our address for that, which is everybody's own once it's sent. */
function ourWayOut(html: string): string {
  const { links, nowhere } = look(html), dead = (to: string) => !/^\s*#/.test(to) && !IN_IT.test(to) && (addressOf(to) === null || linkTrouble(to, "") === "made_up");
  const out = links.filter((l) => !l.still && wantsOut(l.words || l.alt) && (nowhere(l) || (!!l.key && l.to !== null && dead(l.to))));
  return out.length ? finish(html, { links: new Map(out.map((l) => [l.n, "{{unsubscribe}}"])) }) : html;
}
/** The answers put in, by their `n`. What Outlook has of the same button gets the same address, and a picture has the same words everywhere. A picture's "": it's only there to look nice. */
export function finish(html: string, put: { links?: ReadonlyMap<number, string>; pictures?: ReadonlyMap<number, string> }): string {
  const { links, pics, nowhere, twin } = look(html), edits: Edit[] = [], said = new Map<string, { was: string | null; now: string }>();
  for (const l of links) {
    const t = twin.get(l), to = put.links?.get(l.n) ?? (t && (l.to === null || l.to === t.to || nowhere(l)) ? put.links?.get(t.n) : undefined);
    if (to !== undefined) edits.push({ at: l.at, was: l.was, now: putIn(l.was, "href", addressOf(to) ?? to.trim()) });
  }
  for (const p of pics) { const now = put.pictures?.get(p.n); if (now !== undefined) said.set(p.src, { was: p.alt, now }); }
  for (const p of pics) { const own = put.pictures?.get(p.n), s = said.get(p.src); if (s && (own !== undefined || unsaid(p.alt) || p.alt === s.was)) edits.push({ at: p.at, was: p.was, now: putIn(p.was, "alt", own ?? s.now) }); }
  return edited(html, edits);
}
/** The code with nothing filled in: no link leads anywhere, and no picture has words. */
function unfilled(html: string): string {
  const { code } = parted(html), { links, pics } = look(code);
  return edited(code, [...links.map((l) => ({ at: l.at, was: l.was, now: putIn(l.was, "href", "") })), ...pics.map((p) => ({ at: p.at, was: p.was, now: putIn(p.was, "alt", "") }))]);
}
/** A newer version comes in, in the place of `was`. The same file once more changes nothing: all that was filled in and put right here stays. When anything in it is another, nobody can tell what else that's about, a date over all of them or a photo two buttons further down. So where every button goes is asked again, with where it went kept for that. Pictures keep their words: the same picture shows the same. */
export function carryOver(was: string, now: string): string {
  const old = keptIn(was), as = keptIn(now)?.as ?? whole(parted(now).code);
  if (old?.as === as && unfilled(was) === unfilled(now)) { const { kept, code } = parted(was); return parted(now).from + kept + code; }
  const seen = look(was), it = remembered(seen), pictures = new Map<number, string>(), said = new Map<string, string | null>();
  for (const p of seen.pics) if (/^https?:/i.test(p.src) && !unsaid(p.alt)) said.set(p.src, said.has(p.src) && said.get(p.src) !== p.alt ? null : p.alt);
  for (const p of look(now).pics) { const x = said.get(p.src); if (typeof x === "string" && unsaid(p.alt)) pictures.set(p.n, x); }
  return withKept(finish(now, { pictures }), { as, before: [...(it ? [it] : []), ...(old?.before ?? [])] });
}
