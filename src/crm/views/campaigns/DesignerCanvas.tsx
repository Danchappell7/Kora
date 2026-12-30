/* ============================================================
   KANBO CRM — Campaigns: the email on the designer's page. Every block is
   drawn by the code that sends it, in a place of its own (a shadow root)
   that the page's styles can't reach and its own can't leave, and only when
   it has changed. Two columns are laid out by that code too: what's in them
   stands in slots. The block being written in is an ordinary writing box,
   dressed to look exactly as its words will: the measurements come from the
   drawing itself, so nothing moves when you click into it.
   ============================================================ */
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { blockHtml, previewEmail, spaceOf } from "../../../../supabase/functions/_shared/campaigns/email";
import type { Block, BrandLook, ButtonBlock, Cell, ColumnsBlock, HeadingBlock, Problem, TextBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { mailHtmlText } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { Button, Icon } from "../../../components/primitives";
import { TokenField, type TokenDef } from "../../kit";
import { tokenParts, tokenWords } from "../../kit/tokens";
import { EMPTY, Glyph, isBlank, isWordy, KEYS, nameOf, titleOf, type List, type Spot } from "./blocks";
import { ChooseFile, Progress, type Upload } from "./PictureField";

/** Where the cursor goes: where it was clicked, at one end, or over all of it. */
export type CursorAt = { x: number; y: number } | "start" | "end" | "all";
export interface Writing { id: string; at: CursorAt }
/** What a block can ask for. Always the same object, so a block nobody touched isn't drawn again. */
export interface CanvasApi {
  press(id: string, e: ReactPointerEvent<HTMLElement>): void; tap(id: string, e: { clientX: number; clientY: number }): void;
  change(id: string, to: (b: Block) => Block, what: string, tag?: string): void;
  grab(id: string, e: ReactPointerEvent<HTMLElement>): void; add(s: Spot, by: HTMLElement): void;
  tool(id: string, what: "up" | "down" | "twice" | "gone"): void;
  file(id: string, f: File): void; again(id: string): void; drop(id: string): void; /** a picture for it out of Canva */ canva?(id: string): void;
}

/* ------------------------------------------------------------ drawing one */

/** All that a block's drawing depends on besides itself: the email's width, the space above and below it (what's beside it decides), and the column it's in. */
export interface Place { width: number; top: number; bottom: number; side?: "left" | "right"; split?: ColumnsBlock["split"]; /** the colour behind the columns */ fill?: string }
const placed = ({ width, top, bottom, side, split, fill }: Place): Place => ({ width, top, bottom, side, split, fill });

const safely = (b: Block, look: BrandLook, width: number): string => { try { return blockHtml(b, look, width); } catch (e) { console.error(e); return ""; } };
/** A block in a column is drawn inside one: it's narrower there, stands on the columns' colour, and has no sides of its own. */
export const sourceOf = (b: Block, look: BrandLook, p: Place): string => {
  const one = { ...b, top: p.top, bottom: p.bottom };
  return p.side ? safely({ id: "", type: "columns", split: p.split ?? "half", top: 0, bottom: 0, fill: p.fill, left: p.side === "left" ? [one as Cell] : [], right: p.side === "right" ? [one as Cell] : [] }, look, p.width) : safely(one, look, p.width);
};
/** Where a column's blocks stand in what's drawn: the left one's first. */
const column = (root: ParentNode, side: "left" | "right"): Element | null => root.querySelectorAll(".k-in")[side === "left" ? 0 : 1] ?? null;

const GONE = "script,iframe,frame,object,embed,form,template,noscript,base,link,meta,style";
// (the email's own sheet says this about every table)
const BASE = ":host{all:initial;display:block}table{border-collapse:collapse}.f{padding:1px 6px;border-radius:4px;background:color-mix(in srgb,currentColor 13%,transparent);-webkit-box-decoration-break:clone;box-decoration-break:clone}";
/** What's drawn, with nothing in it that could run (it's cleaned where it's made; this is the second lock), and its fields by their names. */
function fragment(html: string, tokens: TokenDef[]): DocumentFragment {
  const t = document.createElement("template");
  t.innerHTML = html;
  t.content.querySelectorAll(GONE).forEach((n) => n.remove());
  // eslint-disable-next-line no-control-regex
  for (const el of t.content.querySelectorAll("*")) for (const a of [...el.attributes]) if (/^on|^srcdoc$/i.test(a.name) || /^(?:java|vb)script:/i.test(a.value.replace(/[\u0000-\u0020]+/g, ""))) el.removeAttribute(a.name);
  const walk = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT), texts: Text[] = [];
  while (walk.nextNode()) if ((walk.currentNode as Text).data.includes("{{")) texts.push(walk.currentNode as Text);
  for (const n of texts) n.replaceWith(...tokenParts(n.data).map((p) => {
    if (!p.token) return document.createTextNode(p.text);
    const s = document.createElement("span"), known = tokens.some((k) => k.token === p.token), name = known ? tokenWords(p.token, tokens) : `{{${p.token}}}`;
    s.className = "f"; s.textContent = p.fallback ? `${name}, or “${p.fallback}”` : name;
    return s;
  }));
  return t.content;
}
function draw(host: HTMLElement, html: string, tokens: TokenDef[], side?: "left" | "right"): ShadowRoot {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" }), css = document.createElement("style"), all = fragment(html, tokens);
  css.textContent = BASE;
  root.replaceChildren(css, ...(side ? column(all, side)?.childNodes ?? [] : [all]));
  return root;
}
/** (`inert`: a link in it can't be pressed, nor reached with Tab. Its block says what it is.) */
const INERT = { inert: "" } as Record<string, string>;
const Drawn = memo(function Drawn({ html, tokens, side }: { html: string; tokens: TokenDef[]; side?: "left" | "right" }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (host.current) draw(host.current, html, tokens, side); }, [html, tokens, side]);
  return <div ref={host} className="kcm-d-drawn" {...INERT} />;
});

/** What Kanbo puts under every email, taken from an email with nothing in it. */
const NOTHING: TokenDef[] = [];
export const Foot = memo(function Foot({ look }: { look: BrandLook }) {
  const html = useMemo(() => {
    try { return new DOMParser().parseFromString(previewEmail({ content: { subject: "", preview: "", design: EMPTY, html: null }, look, fields: [] }, null).html, "text/html").querySelector(".k-out > table:last-of-type")?.outerHTML ?? ""; }
    catch (e) { console.error(e); return ""; }
  }, [look]);
  return html ? <div className="kcm-d-foot" role="note" aria-label="The end of every email, which Kanbo adds" title="Kanbo adds this to every email. Its details are under Settings."><Drawn html={html} tokens={NOTHING} /></div> : null;
});

/* ------------------------------------------------------------ dressing the writing box */

type Wordy = HeadingBlock | TextBlock | ButtonBlock;
interface Dress { /** around the words, and how they look */ style: CSSProperties; /** a button's own face */ face?: CSSProperties }
const wardrobe = new Map<string, Dress>();
const HOLD: Record<Wordy["type"], (b: Block) => Block> = {
  heading: (b) => ({ ...(b as HeadingBlock), text: "Aa" }),
  text: (b) => ({ ...(b as TextBlock), html: '<p>Aa</p><p>Ab <a href="https://acme.example">Ac</a></p><ul><li>Ad</li><li>Ae</li></ul><blockquote>Af</blockquote><p>Ag</p>' }),
  button: (b) => ({ ...(b as ButtonBlock), label: "Aa", url: "https://acme.example", align: "left" }),
};
/** How a block's words look and where they stand, taken from a sample of it drawn out of sight. */
function dressOf(b: Wordy, look: BrandLook, p: Place): Dress {
  const { id: _id, ...rest } = b, how = { ...rest, text: "", html: "", label: "", url: "" }, key = JSON.stringify([how, p, look.theme]);
  const had = wardrobe.get(key);
  if (had) return had;
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;top:0;left:-9999px;width:${p.width}px;visibility:hidden`;
  document.body.append(host);
  try {
    const root = draw(host, sourceOf(HOLD[b.type](b), look, p), NOTHING), all = ((p.side ? column(root, p.side)?.firstElementChild : null) ?? host).getBoundingClientRect();
    const words = (s: string) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); while (w.nextNode()) if ((w.currentNode as Text).data.trim() === s) return w.currentNode.parentElement; return null; };
    const css = (el: Element) => getComputedStyle(el), px = (v: string) => parseFloat(v) || 0;
    /** the nearest thing that's a box, and the room inside it */
    const room = (from: Element | null) => { let el = from; while (el?.parentElement && css(el).display === "inline") el = el.parentElement; if (!el) return all; const r = el.getBoundingClientRect(), c = css(el); return { left: r.left + px(c.paddingLeft) + px(c.borderLeftWidth), top: r.top + px(c.paddingTop) + px(c.borderTopWidth), right: r.right - px(c.paddingRight) - px(c.borderRightWidth), bottom: r.bottom - px(c.paddingBottom) - px(c.borderBottomWidth) }; };
    const first = words("Aa"), a = room(first), c = first ? css(first) : null;
    const type = (c ? { "--w-size": c.fontSize, fontFamily: c.fontFamily, fontSize: c.fontSize, fontWeight: c.fontWeight, fontStyle: c.fontStyle, lineHeight: c.lineHeight, letterSpacing: c.letterSpacing, color: c.color, textAlign: c.textAlign } : {}) as CSSProperties;
    const fill = b.fill ? { background: b.fill } : {};
    let dress: Dress;
    if (b.type === "button") {
      const seen = (el: Element) => { const v = css(el).backgroundColor; return !!v && v !== "transparent" && !/,\s*0\)$/.test(v); };
      let face: Element | null = first;
      while (face && !seen(face) && face.parentElement) face = face.parentElement;
      const f = (face ?? host).getBoundingClientRect(), fc = css(face ?? host), side = f.left - all.left;
      dress = {
        style: { ...fill, padding: `${f.top - all.top}px ${side}px ${all.bottom - f.bottom}px`, textAlign: b.align ?? "left" },
        face: { ...type, background: fc.backgroundColor, borderRadius: fc.borderRadius, padding: `${a.top - f.top}px ${b.wide ? a.left - f.left : Math.max(a.left - f.left, 12)}px ${f.bottom - a.bottom}px`, width: b.wide ? "100%" : undefined, textAlign: "center" },
      };
    } else {
      const last = b.type === "text" ? room(words("Ag")) : a, vars: Record<string, string> = {};
      if (b.type === "text") {
        const second = room(words("Ab")), li = room(words("Ad")), li2 = room(words("Ae")), said = words("Af"), q = room(said), link = words("Ac");
        Object.assign(vars, {
          "--w-gap": `${second.top - a.bottom}px`, "--w-li-in": `${li.left - a.left}px`, "--w-li-gap": `${Math.max(0, li2.top - li.bottom)}px`, "--w-list-gap": `${Math.max(0, q.top - li2.bottom)}px`,
          "--w-q-in": `${q.left - a.left - 3}px`, "--w-q-gap": `${Math.max(0, last.top - q.bottom)}px`, ...(said ? { "--w-q-ink": css(said).color, "--w-q-line": css(said.closest("blockquote") ?? said).borderLeftColor } : {}), ...(link ? { "--w-link": css(link).color } : {}),
        });
      }
      dress = { style: { ...fill, ...type, ...vars, padding: `${a.top - all.top}px ${all.right - a.right}px ${all.bottom - last.bottom}px ${a.left - all.left}px` } as CSSProperties };
    }
    if (wardrobe.size > 300) wardrobe.clear();
    wardrobe.set(key, dress);
    return dress;
  } finally { host.remove(); }
}

/* ------------------------------------------------------------ writing in one */

/** The field's chip that this is in. Nothing can be written in one, so the cursor goes after it. */
const chipOf = (n: Node): HTMLElement | null => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest<HTMLElement>("[data-token]") ?? null;
/** The place in the words that's under this point, when it's in `el`. */
function placeAt(el: HTMLElement, x: number, y: number): { node: Node; at: number } | null {
  const d = document as unknown as { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null; caretRangeFromPoint?(x: number, y: number): Range | null };
  const p = d.caretPositionFromPoint?.(x, y), q = p ? null : d.caretRangeFromPoint?.(x, y), node = p?.offsetNode ?? q?.startContainer;
  if (!node || !el.contains(node)) return null;
  const chip = chipOf(node);
  return chip ? { node: chip.parentNode!, at: [...chip.parentNode!.childNodes].indexOf(chip) + 1 } : { node, at: p?.offset ?? q!.startOffset };
}
function putCursor(el: HTMLElement, at: CursorAt): void {
  const s = window.getSelection(), r = document.createRange();
  el.focus({ preventScroll: true });
  if (!s) return;
  const p = typeof at === "object" ? placeAt(el, at.x, at.y) : null;
  if (p) { r.setStart(p.node, p.at); r.collapse(true); }
  else { r.selectNodeContents(at === "all" ? el : (at === "start" ? el.firstElementChild : el.lastElementChild) ?? el); if (at !== "all") r.collapse(at === "start"); }
  s.removeAllRanges(); s.addRange(r);
}
const wordsIn = (el: HTMLElement): Text[] => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), all: Text[] = []; while (w.nextNode()) all.push(w.currentNode as Text); return all; };
/** What's written, and how many letters in the cursor is: taken before an undo, to put it back after. */
export function cursorIn(el: HTMLElement): { words: string; at: number } {
  const s = window.getSelection(), words = el.textContent ?? "";
  if (!s?.focusNode || !el.contains(s.focusNode)) return { words, at: words.length };
  const r = document.createRange();
  r.selectNodeContents(el); r.setEnd(s.focusNode, s.focusOffset);
  return { words, at: r.toString().length };
}
/** After an undo the words are drawn afresh: the cursor goes to the end of what changed in them, or back to where it was. */
export function cursorBack(el: HTMLElement, was: { words: string; at: number }): void {
  const now = el.textContent ?? "";
  let same = 0;
  while (same < Math.min(now.length, was.words.length) && now[now.length - 1 - same] === was.words[was.words.length - 1 - same]) same++;
  let left = now === was.words ? was.at : now.length - same;
  const s = window.getSelection(), r = document.createRange(), all = wordsIn(el);
  r.selectNodeContents(el); r.collapse(false);
  for (const t of all) {
    if (left > t.length) { left -= t.length; continue; }
    const chip = chipOf(t);
    if (chip) r.setStartAfter(chip); else r.setStart(t, left);
    break;
  }
  r.collapse(true);
  el.focus({ preventScroll: true });
  s?.removeAllRanges(); s?.addRange(r);
}
/** The press that began the writing goes on to choose words, as it would in any box. */
export function dragWords(root: HTMLElement): void {
  const el = root.querySelector<HTMLElement>('.kcm-d-write [contenteditable="true"]');
  const move = (e: PointerEvent) => { const s = window.getSelection(), p = el && e.buttons === 1 ? placeAt(el, e.clientX, e.clientY) : null; if (s?.anchorNode && p) s.extend(p.node, p.at); };
  const end = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
}
export const PLACEHOLDER = { heading: "Your heading", text: "Write something, or press { for a name", button: "Words on it" } as const;
/** A button is one line. A heading can have two, and no empty ones. */
const oneLine = (s: string) => s.replace(/\s*\n+\s*/g, " "), headLines = (s: string) => s.replace(/[^\S\n]*\n\s*/g, "\n");
const typed = (s: string) => typeof document.execCommand === "function" && document.execCommand("insertText", false, s);
/** A heading and a button are plain words: nothing that would make a list, a link or bold of them. */
function plainKeys(e: KeyboardEvent): void {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && (/^[biku]$/i.test(e.key) || (e.shiftKey && /^Digit[78]$/.test(e.code)))) { e.preventDefault(); e.stopPropagation(); }
  else if (e.key === " " && !mod && !e.altKey && !e.nativeEvent.isComposing && typed(" ")) { e.preventDefault(); e.stopPropagation(); }
}
export function Words({ block, tokens, onChange }: { block: Wordy; tokens: TokenDef[]; onChange(to: (b: Block) => Block, what: string): void }) {
  const label = `Words of the ${nameOf(block.type).toLowerCase()}`, held = block.type === "text" ? block.html : block.type === "heading" ? block.text : block.label;
  // what the box said, and what was made of it: handed anything but its own words back, it would draw them afresh and lose the cursor
  const own = useRef<{ said: string; made: string } | null>(null);
  if (own.current && own.current.made !== held) own.current = null;
  const value = own.current?.said ?? held;
  // a new line in a heading is a line, not a paragraph, and a button has only the one: whichever key, keyboard or phone asks for it
  const plain = useRef<HTMLDivElement>(null), kind = block.type;
  useEffect(() => {
    const el = plain.current;
    if (!el) return;
    const line = (e: InputEvent) => {
      if (e.inputType !== "insertParagraph" && (e.inputType !== "insertLineBreak" || kind !== "button")) return;
      e.preventDefault();
      if (kind === "heading") document.execCommand("insertLineBreak");
    };
    el.addEventListener("beforeinput", line, true);
    return () => el.removeEventListener("beforeinput", line, true);
  }, [kind]);
  const make = (said: string, made: string, to: (b: Block) => Block) => { own.current = { said, made }; onChange(to, "writing"); };
  if (block.type === "text") return <TokenField rich label={label} value={value} html={value} tokens={tokens} rows={0} placeholder={PLACEHOLDER.text} onChange={(_t, html = "") => make(html, html, (b) => ({ ...(b as TextBlock), html }))} />;
  return (
    <div ref={plain} className="kcm-d-words" onKeyDownCapture={plainKeys} onPasteCapture={(e) => { const t = e.clipboardData.getData("text/plain").trim(); if (t && typed(oneLine(t))) { e.preventDefault(); e.stopPropagation(); } }}>
      <TokenField rich label={label} value={value} tokens={tokens} rows={0} placeholder={PLACEHOLDER[block.type]}
        onChange={(said, html = "") => { const lines = mailHtmlText(html), made = block.type === "heading" ? headLines(lines) : oneLine(lines); make(said, made, (b) => (b.type === "heading" ? { ...b, text: made } : { ...(b as ButtonBlock), label: made })); }} />
    </div>
  );
}
function Write({ block, look, place, tokens, at, api }: { block: Wordy; look: BrandLook; place: Place; tokens: TokenDef[]; at: CursorAt; api: CanvasApi }) {
  const box = useRef<HTMLDivElement>(null), dress = dressOf(block, look, place);
  useLayoutEffect(() => { const el = box.current?.querySelector<HTMLElement>('[contenteditable="true"]'); if (el) putCursor(el, at); }, [at]);
  const field = <Words block={block} tokens={tokens} onChange={(to, what) => api.change(block.id, to, what, `words-${block.id}`)} />;
  return (
    <div ref={box} className="kcm-d-write" style={dress.style}>
      {dress.face ? <div className="kcm-d-face" style={dress.face}>{field}</div> : field}
    </div>
  );
}

/* ------------------------------------------------------------ one block */

const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
function Blank({ block, look, place, up, api, readOnly }: { block: Block; look: BrandLook; place: Place; up?: Upload; api: CanvasApi; readOnly?: boolean }) {
  const [over, setOver] = useState(false);
  if (block.type === "heading" || block.type === "text" || block.type === "button") {
    const dress = dressOf(block, look, place), words = block.type === "text" ? "Write something" : PLACEHOLDER[block.type];
    return <div className="kcm-d-write" data-blank="" style={dress.style}>{dress.face ? <div className="kcm-d-face" style={dress.face}>{words}</div> : <span>{words}</span>}</div>;
  }
  const picture = block.type === "image";
  // (it stands on its way where it will stand: one as wide as the email runs to its edges)
  const edge = picture && !!up?.look && !place.side && (block.width ?? 100) >= 100 && !(up.w && up.w < 480);
  return (
    <div className="kcm-d-blank" data-for={block.type} data-in={place.side && ""} data-edge={edge || undefined} data-over={over || undefined} style={{ color: look.theme.ink, background: block.fill }}
      {...(picture && !readOnly ? { onDragOver: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setOver(true); } }, onDragLeave: (e: DragEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }, onDrop: () => setOver(false) } : {})}>
      {up?.look ? <div className="kcm-d-coming" style={{ textAlign: picture ? block.align ?? "center" : "center" }}><img src={up.look} alt="" style={{ width: `${(picture && block.width) || 100}%` }} /></div>
        : <div className="kcm-d-blank-in"><Glyph name={block.type} size={24} /><p>{picture ? "Drop a picture here" : "Your links go here"}</p>{picture && !up && !readOnly && <span className="kcm-d-frame-acts" {...quiet}><ChooseFile onFile={(f) => api.file(block.id, f)}>Choose one</ChooseFile>{api.canva && <Button size="sm" onClick={() => api.canva!(block.id)}>Choose from Canva</Button>}</span>}</div>}
      {up && <span className="kcm-d-over" {...quiet}><Progress up={up} onFile={(f) => api.file(block.id, f)} onAgain={() => api.again(block.id)} onDrop={() => api.drop(block.id)} /></span>}
    </div>
  );
}

interface One extends Place { block: Block; look: BrandLook; tokens: TokenDef[]; api: CanvasApi; readOnly?: boolean }
interface ViewProps extends One {
  on: boolean; /** Tab stops here */ stop: boolean; writing: CursorAt | null; problem?: Problem; up?: Upload; lifted: boolean;
  /** which side its buttons stand on, and where it is among the others: for the chosen one only */ hand?: "left" | "right"; first?: boolean; last?: boolean; children?: ReactNode;
}
const DOTS = <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><g fill="currentColor"><circle cx="2.5" cy="3" r="1.3" /><circle cx="7.5" cy="3" r="1.3" /><circle cx="2.5" cy="8" r="1.3" /><circle cx="7.5" cy="8" r="1.3" /><circle cx="2.5" cy="13" r="1.3" /><circle cx="7.5" cy="13" r="1.3" /></g></svg>;
const quiet = { onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(), onClick: (e: ReactMouseEvent) => e.stopPropagation() };
const BlockView = memo(function BlockView(v: ViewProps) {
  const { block, look, tokens, api, readOnly, on, stop, writing, problem, up, lifted, hand, children } = v, { width, top, bottom, side, split, fill } = v;
  const id = block.id, blank = !children && (isBlank(block) || !!up), name = nameOf(block.type).toLowerCase();
  const wordy = !!writing && isWordy(block), idle = !!children || blank || wordy;
  const html = useMemo(() => (idle ? "" : sourceOf(block, look, { width, top, bottom, side, split, fill })), [block, look, width, top, bottom, side, split, fill, idle]);
  const body = children ?? (wordy ? <Write block={block as Wordy} look={look} place={placed(v)} tokens={tokens} at={writing} api={api} /> : blank ? <Blank block={block} look={look} place={placed(v)} up={up} api={api} readOnly={readOnly} /> : <Drawn html={html} tokens={tokens} side={side} />);
  if (readOnly) return <div role="listitem" className="kcm-d-item" data-item={id} data-type={block.type}>{body}</div>;
  // (something to press inside it, or to write in: then it's a group, and not a button itself)
  const group = !!writing || !!children || (blank && block.type === "image");
  return (
    <div role="listitem" className="kcm-d-item" data-item={id} data-type={block.type} data-on={on || undefined} data-writing={writing ? "" : undefined} data-lifted={lifted || undefined} data-problem={problem?.level}>
      <div className="kcm-d-block" data-id={id} tabIndex={on || stop ? 0 : -1} role={group ? "group" : "button"} aria-pressed={group ? undefined : on} aria-label={`${titleOf(block, tokens)}${problem ? `. ${problem.message}` : ""}`} onPointerDown={(e) => api.press(id, e)} onClick={(e) => api.tap(id, e)}>{body}</div>
      <span className="kcm-d-grip" aria-hidden="true" title="Drag to move it" onPointerDown={(e) => { e.stopPropagation(); api.grab(id, e); }}>{DOTS}</span>
      {problem && <span className="kcm-d-flag" data-level={problem.level} title={problem.message}><Icon name="alert" size={13} sw={2} /></span>}
      {hand && (
        <span className="kcm-d-tools" data-side={hand}><span role="group" aria-label={`Move, copy or delete this ${name}`} {...quiet}>
          <button type="button" aria-label="Move up" title={`Move up (${KEYS.up})`} disabled={v.first} onClick={() => api.tool(id, "up")}><Glyph name="up" size={15} /></button>
          <button type="button" aria-label="Move down" title={`Move down (${KEYS.down})`} disabled={v.last} onClick={() => api.tool(id, "down")}><Glyph name="down" size={15} /></button>
          <button type="button" aria-label="Duplicate" title={`Duplicate (${KEYS.twice})`} onClick={() => api.tool(id, "twice")}><Icon name="copy" size={14} sw={1.75} /></button>
          <button type="button" aria-label="Delete" title={`Delete (${KEYS.gone})`} onClick={() => api.tool(id, "gone")}><Icon name="trash" size={14} sw={1.75} /></button>
        </span></span>
      )}
    </div>
  );
});

/* ------------------------------------------------------------ between two */

const Gap = memo(function Gap({ col, side, at, near, drop, open, api, slot }: { col?: string; side?: "left" | "right"; at: number; /** beside the chosen block: always there to press */ near: boolean; /** what's being dragged would land here */ drop: boolean; /** what's being chosen will */ open: boolean; api: CanvasApi; /** nothing else is in this column */ slot?: boolean }) {
  const list: List = col && side ? { id: col, side } : null;
  return (
    <div className="kcm-d-gap" data-near={near || undefined} data-drop={drop || undefined} data-open={open || undefined} data-slot={slot || undefined} {...quiet}>
      <button type="button" tabIndex={near || slot ? 0 : -1} aria-label={slot ? `Add a block to the ${side} column` : "Add a block here"} title="Add a block here" onClick={(e) => api.add({ list, at }, e.currentTarget)}><span><Icon name="plus" size={13} sw={2.25} />{slot && "Add"}</span></button>
    </div>
  );
});

/* ------------------------------------------------------------ all of them */

export interface CanvasProps {
  look: BrandLook; tokens: TokenDef[]; width: number; api: CanvasApi; readOnly?: boolean;
  sel: string | null; writing: Writing | null; problems: ReadonlyMap<string, Problem>; uploads: Record<string, Upload>; drop: Spot | null; adding: Spot | null; lifted: string | null;
}
/** Is there anything of it in the email? What draws nothing has no place there, and leaves none. */
const drawn = (b: Block): boolean => (b.type === "columns" ? b.left.some(drawn) || b.right.some(drawn) : !isBlank(b));
/** The space above and below each block, as the email has it. */
export function spaces(blocks: readonly Block[], inColumn = false): { top: number; bottom: number }[] {
  return blocks.map((b, i) => {
    let up = i - 1, down = i + 1;
    while (up >= 0 && !drawn(blocks[up])) up--;
    while (down < blocks.length && !drawn(blocks[down])) down++;
    return spaceOf(b, { before: blocks[up] ?? null, after: blocks[down] ?? null }, inColumn);
  });
}
/** Under this width an email's columns stand one under the other (render.ts). */
const PHONE = 480;
export function Blocks({ blocks, within, ...p }: CanvasProps & { blocks: readonly Block[]; /** the columns block and the side of it these are in */ within?: { block: ColumnsBlock; side: "left" | "right" } }) {
  const { sel, writing, problems, uploads, drop, adding, lifted, ...one } = p, col = within?.block.id, side = within?.side;
  const here = (s: Spot | null, at: number) => !!s && s.at === at && s.list?.id === col && s.list?.side === side;
  const on = blocks.findIndex((b) => b.id === sel), room = spaces(blocks, !!within);
  const gap = (at: number, slot?: boolean) => p.readOnly ? null : <Gap col={col} side={side} at={at} near={on >= 0 && (at === on || at === on + 1)} drop={here(drop, at)} open={here(adding, at)} api={p.api} slot={slot} />;
  if (!blocks.length) return <div className="kcm-d-list" data-list={col ? `${col}:${side}` : "top"}>{gap(0, !!within)}</div>;
  return (
    <div className="kcm-d-list" data-list={col ? `${col}:${side}` : "top"} role="list">
      {blocks.map((b, i) => {
        const v: ViewProps & { key?: never } = {
          ...one, block: b, ...room[i], side, split: within?.block.split, fill: within?.block.fill, on: i === on, stop: !sel && !within && i === 0, writing: writing?.id === b.id ? writing.at : null, problem: problems.get(b.id), up: uploads[b.id], lifted: lifted === b.id,
          ...(i === on ? { hand: side === "left" && p.width >= PHONE ? "left" as const : "right" as const, first: i === 0, last: i === blocks.length - 1 } : {}),
        };
        return <Fragment key={b.id}>{gap(i)}{b.type === "columns" ? <BlockView {...v}><Columns {...p} block={b} {...room[i]} /></BlockView> : <BlockView {...v} />}</Fragment>;
      })}
      {gap(blocks.length)}
    </div>
  );
}
const STAND_IN: Cell[] = [{ id: "", type: "space", height: 4 }];
function Columns({ block, top, bottom, ...p }: CanvasProps & { block: ColumnsBlock; top: number; bottom: number }) {
  const host = useRef<HTMLDivElement>(null), { look, width } = p, { split, fill } = block;
  const html = useMemo(() => safely({ id: "", type: "columns", split, fill, top, bottom, left: STAND_IN, right: STAND_IN }, look, width), [split, fill, top, bottom, look, width]);
  useLayoutEffect(() => {
    if (!host.current) return;
    const root = draw(host.current, html, NOTHING);
    for (const side of ["left", "right"] as const) { const slot = document.createElement("slot"), to = column(root, side); slot.name = side; if (to) to.replaceChildren(slot); else root.append(slot); }
  }, [html]);
  return (
    <div ref={host} className="kcm-d-cols">
      {(["left", "right"] as const).map((side) => <div key={side} slot={side}><Blocks {...p} within={{ block, side }} blocks={block[side]} /></div>)}
    </div>
  );
}

/** Where a block let go at this point would land. */
export function spotAt(mail: HTMLElement, x: number, y: number, cell: boolean): Spot {
  let list = mail.querySelector<HTMLElement>('[data-list="top"]');
  // (near a columns block's own top or bottom it goes before or after the lot)
  if (cell) for (const l of mail.querySelectorAll<HTMLElement>('[data-list]:not([data-list="top"])')) {
    const r = l.getBoundingClientRect(), all = (l.closest("[data-item]") ?? l).getBoundingClientRect(), stacked = r.width > all.width * 0.7;
    if (x >= r.left - 12 && x <= r.right + 12 && y > (stacked ? r.top - 4 : all.top + 10) && y < (stacked ? r.bottom + 4 : all.bottom - 10)) list = l;
  }
  let at = 0;
  for (const it of list?.querySelectorAll<HTMLElement>(":scope > [data-item]") ?? []) { const r = it.getBoundingClientRect(); if (y > r.top + r.height / 2) at++; else break; }
  const [id, side] = (list?.dataset.list ?? "top").split(":");
  return { list: side ? { id, side: side as "left" | "right" } : null, at };
}

/** For a block that has just been chosen or has moved: brought into sight, and ready for keys. */
export function useReveal(root: RefObject<HTMLElement>, what: { id: string; focus: boolean; still?: boolean } | null): void {
  useEffect(() => {
    const el = what && root.current?.querySelector<HTMLElement>(`[data-id="${what.id}"]`);
    if (!el) return;
    if (!what.still) el.scrollIntoView?.({ block: "nearest" });
    // (a block in a column is inside its columns too: only this one's own words and buttons may keep the keys)
    if (what.focus && document.activeElement?.closest("[data-id]") !== el) el.focus({ preventScroll: true });
  }, [root, what]);
}
