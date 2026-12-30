/* ============================================================
   KANBO CRM — Campaigns: what an email is made of. The blocks, a fresh one
   of each, every change to their order, and their little drawings. The sums
   are pure: nothing is changed in place, and a block nobody touched stays
   the same object, so only the one being written in is ever drawn again.
   ============================================================ */
import { useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cleanMailHtml, mailHtmlText } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { allFields } from "../../../../supabase/functions/_shared/campaigns/fields";
import { pictureOf, themeOf } from "../../../../supabase/functions/_shared/campaigns/render";
import { DEFAULT_THEME, type Align, type Block, type Brand, type BrandLook, type CanvaPlace, type Cell, type ContactField, type Design, type ImageBlock, type Piece, type SocialKind } from "../../../../supabase/functions/_shared/campaigns/types";
import { newBlockId } from "../../../lib/docBlocks";
import { tokenParts, tokenWords } from "../../kit/tokens";
import type { TokenDef } from "../../kit";
import { isMac } from "../../kit/base";

export type Kind = Block["type"];
export const KINDS: { type: Kind; name: string; about: string }[] = [
  { type: "heading", name: "Heading", about: "The line people see first" },
  { type: "text", name: "Text", about: "Paragraphs, lists and links" },
  { type: "image", name: "Picture", about: "A photo, a drawing or a GIF" },
  { type: "button", name: "Button", about: "The one thing to press" },
  { type: "columns", name: "Two columns", about: "Side by side, and one under the other on a phone" },
  { type: "divider", name: "Line", about: "Between two parts" },
  { type: "space", name: "Space", about: "Room to breathe" },
  { type: "logo", name: "Logo", about: "Your brand’s own" },
  { type: "social", name: "Social links", about: "Where else to find you" },
];
export const nameOf = (type: Kind): string => KINDS.find((k) => k.type === type)!.name;
/** What to press, as this computer writes it. */
export const KEYS = isMac ? { up: "⌥↑", down: "⌥↓", twice: "⌘D", gone: "⌫" } : { up: "Alt+Up", down: "Alt+Down", twice: "Ctrl+D", gone: "Del" };
export const SOCIAL: { kind: SocialKind; name: string; like: string; host: RegExp }[] = [
  { kind: "instagram", name: "Instagram", like: "instagram.com/yourname", host: /(^|\.)instagram\.com$/ },
  { kind: "facebook", name: "Facebook", like: "facebook.com/yourname", host: /(^|\.)(facebook|fb)\.com$/ },
  { kind: "tiktok", name: "TikTok", like: "tiktok.com/@yourname", host: /(^|\.)tiktok\.com$/ },
  { kind: "youtube", name: "YouTube", like: "youtube.com/@yourname", host: /(^|\.)(youtube\.com|youtu\.be)$/ },
  { kind: "linkedin", name: "LinkedIn", like: "linkedin.com/company/yourname", host: /(^|\.)linkedin\.com$/ },
  { kind: "x", name: "X", like: "x.com/yourname", host: /(^|\.)(x|twitter)\.com$/ },
  { kind: "website", name: "Website", like: "yourname.com", host: /(?!)/ },
];

/* ------------------------------------------------------------ whose email it is */

/** What an email looks like before anybody has said who it's from. */
const NOBODY: BrandLook = { name: "Your brand", logoUrl: null, theme: DEFAULT_THEME, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null };
export const lookOf = (brand: Brand | null): BrandLook => (brand ? { ...brand, theme: themeOf(brand) } : NOBODY);

/** Everything about a person that words can use. */
export const tokensOf = (fields: readonly ContactField[]): TokenDef[] => allFields(fields).map((f) => ({ token: f.key, label: f.label }));
/** "Hello {{first_name|there}}" as people read it: "Hello First name". */
export const readable = (text: string, tokens: TokenDef[]): string => tokenParts(text).map((p) => (p.token ? tokenWords(p.token, tokens) : p.text)).join("");

/* ------------------------------------------------------------ a fresh one */

const FRESH: { [K in Kind]: () => Omit<Extract<Block, { type: K }>, "id"> } = {
  heading: () => ({ type: "heading", text: "", size: "m" }),
  text: () => ({ type: "text", html: "" }),
  button: () => ({ type: "button", label: "Find out more", url: "", align: "center" }),
  image: () => ({ type: "image", url: "", alt: "" }),
  logo: () => ({ type: "logo", align: "center" }),
  divider: () => ({ type: "divider" }),
  space: () => ({ type: "space", height: 32 }),
  social: () => ({ type: "social", align: "center", links: [] }),
  columns: () => ({ type: "columns", split: "half", left: [], right: [] }),
};
export const fresh = (type: Kind): Block => ({ id: newBlockId(), ...FRESH[type]() }) as Block;
/** The same block again, as one of its own. */
export function copyOf<T extends Block>(b: T): T {
  const id = newBlockId();
  return b.type === "columns" ? { ...b, id, left: b.left.map(copyOf), right: b.right.map(copyOf) } : { ...b, id };
}
export const isCell = (b: Block): b is Cell => b.type !== "columns";
/** Written in where it stands. */
export const isWordy = (b: Block): boolean => b.type === "heading" || b.type === "text" || b.type === "button";

/* ------------------------------------------------------------ where blocks are */

/** One side of a columns block. Null: the email itself. */
export type List = { id: string; side: "left" | "right" } | null;
/** Between two blocks: before the one that's `at` now. */
export interface Spot { list: List; at: number }
export const sameList = (a: List, b: List): boolean => a?.id === b?.id && a?.side === b?.side;
export const EMPTY: Design = { v: 1, blocks: [] };

export function blocksIn(d: Design, l: List): readonly Block[] {
  if (!l) return d.blocks;
  const c = d.blocks.find((b) => b.id === l.id);
  return c?.type === "columns" ? c[l.side] : [];
}
const put = (d: Design, l: List, next: readonly Block[]): Design => ({
  ...d, blocks: l ? d.blocks.map((b) => (b.id === l.id && b.type === "columns" ? { ...b, [l.side]: next as Cell[] } : b)) : [...next],
});
export function spotOf(d: Design, id: string): Spot | null {
  for (let at = 0; at < d.blocks.length; at++) {
    const b = d.blocks[at];
    if (b.id === id) return { list: null, at };
    if (b.type !== "columns") continue;
    for (const side of ["left", "right"] as const) { const n = b[side].findIndex((c) => c.id === id); if (n >= 0) return { list: { id: b.id, side }, at: n }; }
  }
  return null;
}
export const blockAt = (d: Design, id: string | null): Block | null => { const s = id ? spotOf(d, id) : null; return s ? blocksIn(d, s.list)[s.at] : null; };
/** Every block, in the order it's read. */
export const allOf = (d: Design): Block[] => d.blocks.flatMap((b): Block[] => (b.type === "columns" ? [b, ...b.left, ...b.right] : [b]));

/* ------------------------------------------------------------ changing them */

export function change(d: Design, id: string, to: (b: Block) => Block): Design {
  const s = spotOf(d, id);
  return s ? put(d, s.list, blocksIn(d, s.list).map((b) => (b.id === id ? to(b) : b))) : d;
}
export function insert(d: Design, s: Spot, ...blocks: Block[]): Design {
  // two columns inside a column have nowhere to go: what's in them goes in instead
  const into = s.list ? blocks.flatMap((b): Block[] => (b.type === "columns" ? [...b.left, ...b.right] : [b])) : blocks;
  const list = blocksIn(d, s.list);
  return put(d, s.list, [...list.slice(0, s.at), ...into, ...list.slice(s.at)]);
}
export function remove(d: Design, id: string): Design {
  const s = spotOf(d, id);
  return s ? put(d, s.list, blocksIn(d, s.list).filter((b) => b.id !== id)) : d;
}
/** The same design when it would end up where it is. */
export function move(d: Design, id: string, to: Spot): Design {
  const from = spotOf(d, id), b = blockAt(d, id);
  if (!from || !b || (to.list && !isCell(b))) return d;
  const at = sameList(from.list, to.list) && from.at < to.at ? to.at - 1 : to.at;
  return sameList(from.list, to.list) && at === from.at ? d : insert(remove(d, id), { list: to.list, at }, b);
}
/** Past the block above it (-1) or below it (1), in the column it's in. */
export function step(d: Design, id: string, by: -1 | 1): Design {
  const s = spotOf(d, id);
  const to = s ? s.at + (by < 0 ? -1 : 2) : -1;
  return s && to >= 0 && to <= blocksIn(d, s.list).length ? move(d, id, { list: s.list, at: to }) : d;
}
/** Where else it can go, in words: the other column, out of the columns, into the ones beside it. */
export function ways(d: Design, id: string): { id: string; label: string; to: Spot }[] {
  const s = spotOf(d, id), b = blockAt(d, id);
  if (!s || !b || !isCell(b)) return [];
  if (s.list) {
    const other = { id: s.list.id, side: s.list.side === "left" ? "right" : "left" } as const, home = spotOf(d, s.list.id)!;
    return [
      { id: "across", label: `To the ${other.side} column`, to: { list: other, at: Math.min(s.at, blocksIn(d, other).length) } },
      { id: "above", label: "Out, above the columns", to: home }, { id: "below", label: "Out, below the columns", to: { list: null, at: home.at + 1 } },
    ];
  }
  const beside = (at: number, word: string) => {
    const c = d.blocks[at];
    return c?.type !== "columns" ? [] : (["left", "right"] as const).map((side) => ({ id: `${word}-${side}`, label: `Into the ${side} column ${word}`, to: { list: { id: c.id, side }, at: word === "above" ? c[side].length : 0 } }));
  };
  return [...beside(s.at - 1, "above"), ...beside(s.at + 1, "below")];
}
/** The first block that isn't as it was, for showing what an undo did. (The same email read back from the database is no change.) */
export function changedBlock(was: Design | null, now: Design | null): string | null {
  if (!was || !now || was === now) return null;
  const before = new Map(allOf(was).map((b) => [b.id, b])), same = (a: Block | undefined, b: Block) => a === b || JSON.stringify(a) === JSON.stringify(b);
  // (a columns block changes with what's in it: the one inside is the one meant)
  const inner = allOf(now).filter((b) => !same(before.get(b.id), b));
  return (inner.find((b) => isCell(b)) ?? inner[0])?.id ?? null;
}

/* ------------------------------------------------------------ what a block says */

const short = (s: string, n = 80) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
export function saysWhat(b: Block, tokens: TokenDef[] = []): string {
  switch (b.type) {
    case "heading": return short(readable(b.text, tokens));
    case "text": return short(readable(mailHtmlText(b.html), tokens));
    case "button": return short(readable(b.label, tokens));
    case "image": return short(b.alt);
    case "space": return `${b.height} px`;
    case "social": return b.links.map((l) => SOCIAL.find((s) => s.kind === l.kind)?.name ?? "").filter(Boolean).join(", ");
    case "columns": return [...b.left, ...b.right].map((c) => nameOf(c.type)).join(", ");
    default: return "";
  }
}
/** "Heading: Autumn timetable" */
export const titleOf = (b: Block, tokens?: TokenDef[]): string => { const w = saysWhat(b, tokens); return w ? `${nameOf(b.type)}: ${w}` : nameOf(b.type); };
/** Would anybody miss it? */
export const hasSomething = (b: Block): boolean => (b.type === "columns" ? b.left.length + b.right.length > 0 : b.type === "image" ? !!b.url : b.type === "social" ? b.links.length > 0 : b.type === "heading" || b.type === "text" ? !!saysWhat(b) : b.type === "button" ? !!b.url || b.label !== "Find out more" : false);
/** Nothing there yet, so the page draws where it will be. */
export const isBlank = (b: Block): boolean => (b.type === "image" ? !b.url : b.type === "social" ? !b.links.some((l) => l.url.trim()) : (b.type === "heading" || b.type === "text" || b.type === "button") && !saysWhat(b));

/* ------------------------------------------------------------ copied blocks */

const ALIGN = (x: unknown): { align?: Align } => (x === "left" || x === "center" || x === "right" ? { align: x } : {});
const HEX = /^#[0-9a-f]{6}$/i;
const num = (x: unknown, lo: number, hi: number): number | undefined => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : undefined);
const str = (x: unknown, max = 100_000): string => (typeof x === "string" ? x.slice(0, max) : "");
const made = (o: Block): Block => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as unknown as Block;
/** The rest of a tall picture. */
const readMore = (x: unknown): Piece[] | undefined => { const all = (Array.isArray(x) ? x.slice(0, 100) : []).flatMap((m): Piece[] => { const url = pictureOf(m?.url), w = num(m?.w, 1, 10_000), h = num(m?.h, 1, 10_000); return url && w && h ? [{ url, w, h }] : []; }); return all.length ? all : undefined; };
/** The Canva design it's from: a copy of the block still knows. */
const readCanva = (x: unknown): CanvaPlace | undefined => {
  const { id, page, at, title } = (x ?? {}) as Record<string, unknown>;
  return /^[\w-]{1,50}$/.test(str(id)) && Number.isInteger(page) && (page as number) > 0 && /^\d{4}-\d\d-\d\dT[\d:.]{5,16}(?:Z|[+-]\d\d:\d\d)$/.test(str(at)) && Date.parse(str(at)) ? { id: str(id), page: page as number, at: str(at), title: str(title, 200) } : undefined;
};
/** A block from outside (the clipboard), with only what a block may have. Null: it isn't one. */
export function readBlock(x: unknown): Block | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>, hex = (v: unknown) => (typeof v === "string" && HEX.test(v) ? v : undefined);
  const base = { id: newBlockId(), top: num(o.top, 0, 80), bottom: num(o.bottom, 0, 80), fill: hex(o.fill) }, align = ALIGN(o.align);
  const cells = (v: unknown): Cell[] => (Array.isArray(v) ? v.slice(0, 40).map(readBlock).filter((b): b is Cell => !!b && isCell(b)) : []);
  switch (o.type) {
    case "heading": return made({ ...base, type: "heading", text: str(o.text, 1000), size: o.size === "l" || o.size === "s" ? o.size : "m", ...align, color: hex(o.color) } as Block);
    case "text": return made({ ...base, type: "text", html: cleanMailHtml(str(o.html)), ...(o.size === "s" || o.size === "l" ? { size: o.size as "s" | "l" } : {}), ...align, color: hex(o.color) } as Block);
    case "button": return made({ ...base, type: "button", label: str(o.label, 200), url: str(o.url, 2000), ...align, color: hex(o.color), ink: hex(o.ink), ...(o.wide === true ? { wide: true } : {}) } as Block);
    case "image": { const url = pictureOf(o.url) ?? ""; return made({ ...base, type: "image", url, alt: str(o.alt, 1000), link: str(o.link, 2000) || undefined, width: num(o.width, 10, 100), ...align, w: num(o.w, 1, 10_000), h: num(o.h, 1, 10_000), ...(url && { more: readMore(o.more), canva: readCanva(o.canva) }) } as Block); }
    case "logo": return made({ ...base, type: "logo", ...align, width: num(o.width, 40, 320), link: str(o.link, 2000) || undefined } as Block);
    case "divider": return made({ ...base, type: "divider", color: hex(o.color) } as Block);
    case "space": return made({ ...base, type: "space", height: num(o.height, 4, 120) ?? 32 } as Block);
    case "social": return made({ ...base, type: "social", ...align, links: (Array.isArray(o.links) ? o.links : []).slice(0, 7).flatMap((l: { kind?: unknown; url?: unknown }) => { const s = SOCIAL.find((k) => k.kind === l?.kind); return s ? [{ kind: s.kind, url: str(l.url, 2000) }] : []; }) } as Block);
    case "columns": return made({ ...base, type: "columns", split: o.split === "left" || o.split === "right" ? o.split : "half", left: cells(o.left), right: cells(o.right) } as Block);
    default: return null;
  }
}
/** A picture, wherever it comes from. */
export const pictureBlock = (p: Partial<ImageBlock> = {}): ImageBlock => ({ ...(fresh("image") as ImageBlock), ...p });

/* ------------------------------------------------------------ drawings */

const DRAW: Record<Kind | "align-left" | "align-center" | "align-right" | "computer" | "phone" | "code" | "up" | "down" | "across", JSX.Element> = {
  heading: <path d="M6 5v14M18 5v14M6 12h12" />,
  text: <path d="M4 6.5h16M4 12h16M4 17.5h10" />,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="9.8" r="1.6" /><path d="M4 17.2l4.9-4.5 3.3 2.9 3.7-3.8 4.4 4.4" /></>,
  button: <><rect x="3" y="7" width="18" height="10" rx="3.5" /><path d="M8.5 12h7" /></>,
  columns: <><rect x="3.5" y="5" width="7" height="14" rx="1.8" /><rect x="13.5" y="5" width="7" height="14" rx="1.8" /></>,
  divider: <><path d="M3.5 12h17" /><path d="M7 6.5h10M7 17.5h10" opacity=".35" /></>,
  space: <><path d="M4 4.5h16M4 19.5h16" opacity=".45" /><path d="M12 8v8M9.5 10.3L12 8l2.5 2.3M9.5 13.7L12 16l2.5-2.3" /></>,
  logo: <><path d="M12 3.2l7.6 4.4v8.8L12 20.8l-7.6-4.4V7.6z" /><circle cx="12" cy="12" r="2.8" /></>,
  social: <><circle cx="17.5" cy="5.8" r="2.5" /><circle cx="6.5" cy="12" r="2.5" /><circle cx="17.5" cy="18.2" r="2.5" /><path d="M8.8 10.8l6.4-3.7M8.8 13.2l6.4 3.7" /></>,
  "align-left": <path d="M4 6.5h16M4 12h10M4 17.5h13" />,
  "align-center": <path d="M4 6.5h16M7 12h10M5.5 17.5h13" />,
  "align-right": <path d="M4 6.5h16M10 12h10M7 17.5h13" />,
  computer: <><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M12 16.5V20M8.5 20h7" /></>,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 17.8h2" /></>,
  code: <path d="M8.5 7L4 12l4.5 5M15.5 7l4.5 5-4.5 5" />,
  up: <path d="M12 19V5.5M6.5 11L12 5.5 17.5 11" />,
  down: <path d="M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5" />,
  across: <path d="M4 8.5h15M15.5 5L19 8.5 15.5 12M20 15.5H5M8.5 12L5 15.5 8.5 19" />,
};
export const Glyph = ({ name, size = 16 }: { name: keyof typeof DRAW; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{DRAW[name]}</svg>
);

/* ------------------------------------------------------------ choosing one */

/** A grid of buttons that's one stop for Tab: the arrows go round it. */
export function rove(e: KeyboardEvent, box: HTMLElement | null, cols: number): void {
  const all = [...(box?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [])], i = all.indexOf(e.target as HTMLButtonElement);
  const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols, Home: 0, End: all.length - 1 }[e.key];
  if (i < 0 || to === undefined) return;
  e.preventDefault(); e.stopPropagation();
  const next = all[Math.min(all.length - 1, Math.max(0, to))];
  for (const b of all) b.tabIndex = b === next ? 0 : -1;
  next?.focus();
}
/** Every block there is. */
export function Palette({ inColumn, onPick, onGrab, label = "Add a block", first }: { /** a column can't hold two more */ inColumn?: boolean; onPick(type: Kind): void; /** pressed, and perhaps about to be dragged into the email */ onGrab?(type: Kind, e: ReactPointerEvent<HTMLButtonElement>): void; label?: string; /** takes the cursor when it opens */ first?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const list = KINDS.filter((k) => !inColumn || k.type !== "columns");
  return (
    <div ref={box} className="kcm-d-palette" role="group" aria-label={label} onKeyDown={(e) => rove(e, box.current, 3)}>
      {list.map((k, i) => (
        <button key={k.type} type="button" tabIndex={i ? -1 : 0} data-first={first && !i ? "" : undefined} title={k.about} data-grab={onGrab ? "" : undefined} onPointerDown={onGrab && ((e) => onGrab(k.type, e))} onClick={() => onPick(k.type)}>
          <Glyph name={k.type} size={20} /><span>{k.name}</span>
        </button>
      ))}
    </div>
  );
}
