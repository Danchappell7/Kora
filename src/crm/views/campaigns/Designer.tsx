/* ============================================================
   KANBO CRM — Campaigns: the designer. The email itself in the middle, drawn
   by the code that sends it. Press a block to choose it: its words are
   written where they stand, and everything else about it is in the panel
   beside it. What's here is only what's being looked at; the email belongs
   to the page, which keeps every step for Undo.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Block, Brand, CampaignSetup, Content, Design, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { textToMailHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { useToast } from "../../../components/Toast";
import { Button, IconButton, Segmented } from "../../../components/primitives";
import { Sheet } from "../../../components/primitives/kit";
import { prefetchWhenIdle } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { Menu, Pop, type MenuItem } from "../../kit";
import { isTyping } from "../../shell/keys";
import { useDragSession } from "../table/useDragSession";
import { useNarrow } from "../workflows/hooks";
import { afterPress } from "./afterPress";
import { BlockPanel, ofPicture } from "./BlockPanel";
import { allOf, blockAt, blocksIn, change, changedBlock, copyOf, EMPTY, fresh, Glyph, hasSomething, insert, isBlank, isWordy, KEYS, lookOf, move, nameOf, Palette, pictureBlock, readBlock, remove, sameList, saysWhat, spotOf, step, tokensOf, ways, type Kind, type Spot } from "./blocks";
import type { Brought } from "./CanvaPicker";
import { ChooseFromCanva, pickerChunk } from "./ChooseFromCanva";
import { Blocks, cursorBack, cursorIn, dragWords, Foot, spaces, spotAt, useReveal, Words, type CanvasApi, type CursorAt, type Writing } from "./DesignerCanvas";
import { looksLikeHtml, tooLong } from "./DesignerHtml";
import { PhoneList } from "./DesignerPhone";
import { HtmlMode, type Bring } from "./HtmlMode";
import { carryOver, dropped, fromOf, sameCode } from "./mailFile";
import { isPicture, useUploads, type Picture } from "./PictureField";
import { byKeyboard } from "./Rules";
import { hasFiles, holdsWhole, isWhole, kindsOver, pictureKind, useLetGo } from "./useLetGo";
import "./designer.css";
import "./canva.css";

export interface DesignerProps {
  content: Content; brand: Brand | null; setup: CampaignSetup;
  /** the whole content as it is now; `what` names the step for Undo ("moving a block"), and changes with the same `tag` close together are one step */
  onChange(next: Content, what: string, tag?: string): void;
  undo?(): void; redo?(): void; undoLabel?: string | null; redoLabel?: string | null;
  readOnly?: boolean; problems?: Problem[]; /** open on this block; "" lets go of the one that's chosen, and in an email made of code it's what's to finish */ focusBlock?: string | null;
  /** What stands beside the email while no block is chosen (the campaign's checklist), so the page never needs a third column. Without it: the blocks to add. */
  aside?: ReactNode;
  /** The page takes what's let go of anywhere on it, and hands it on through this. (Without it: only what's let go of on the designer) */ letGo?: MutableRefObject<((e: DragEvent<HTMLElement>) => void) | null>;
  /** let go of on the page before the email was open: it comes in now */ given?: Bring["files"] | null;
}

const NONE: Problem[] = [], BLOCK = "application/x-kanbo-block";
/** What the sheet "Choose from Canva" is open for: its pictures go to this place, or into this picture. */
type Picking = Bring & { spot?: Spot; into?: string };
/** What they see of it: blocks, code, or an email that came in whole. */
const viewOf = (c: Pick<Content, "html">): "blocks" | "code" | "made" => (c.html === null ? "blocks" : fromOf(c.html) ? "made" : "code");
/** The picture itself, whatever is known of where it's from. */
const drawnIn = (b: Block | null): string | null => (b?.type === "image" ? JSON.stringify([b.url, b.more]) : null);
/** The email's own width, and a phone's. */
const PAPER = { desktop: 600, phone: 375 } as const;
/** Room either side of the email for the grip and the block's own buttons; and where there's none to spare for them (they're in the panel's menu too). */
const MARGIN = 44, TIGHT = 16;
/** The same object for as long as what's in it is the same, so nothing is drawn again for it. */
function useSame<T>(v: T): T {
  const r = useRef(v);
  if (r.current !== v && JSON.stringify(r.current) !== JSON.stringify(v)) r.current = v;
  return r.current;
}
function useWidth(ref: RefObject<HTMLElement>, on: unknown): number {
  const [w, set] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const see = () => set(el.clientWidth);
    see();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(see);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, on]);
  return w;
}

export function Designer({ content, brand, setup, onChange, undo, redo, readOnly, problems = NONE, focusBlock, aside, letGo, given }: DesignerProps) {
  const toast = useToast(), drag = useDragSession(), phone = useNarrow();
  const root = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), mail = useRef<HTMLDivElement>(null), side = useRef<HTMLElement>(null), ghost = useRef<HTMLDivElement>(null);
  const look = useSame(lookOf(brand)), fields = useSame(setup.fields), tokens = useMemo(() => tokensOf(fields), [fields]);
  const design = content.design ?? EMPTY, coded = content.html !== null;

  const [sel, setSel] = useState<string | null>(null), [writing, setWriting] = useState<Writing | null>(null);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop"), [show, setShow] = useState<{ id: string; focus: boolean; still?: boolean } | null>(null);
  const [adding, setAdding] = useState<{ spot: Spot } | null>(null), [more, setMore] = useState(false);
  const [picking, setPicking] = useState<Picking | null>(null), [coding, setCoding] = useState(false);
  // (a file that's dropped can't wait for it, nor for a page that has to load anew)
  useEffect(() => (readOnly ? undefined : prefetchWhenIdle([pickerChunk])), [readOnly]);
  const [drop, setDrop] = useState<Spot | null>(null), [lifted, setLifted] = useState<{ id: string | null; type: Kind } | null>(null), [said, setSaid] = useState("");
  /** what was pressed to add one, and the mark on it that the choices open at */
  const from = useRef<HTMLElement | null>(null), by = useRef<HTMLElement | null>(null), moreBtn = useRef<HTMLButtonElement>(null);
  const width = useWidth(root, null), narrow = phone || (width > 0 && width < 560), tight = width > 0 && width < 880, stageWide = useWidth(stage, `${narrow}${coded}`);

  /** The email as it is this instant: several changes in one breath build on each other. */
  const now = useRef(content), blocksKept = useRef<Design | null>(content.design), call = useRef(onChange);
  call.current = onChange;
  const send = useCallback((p: Partial<Content>, what: string, tag?: string) => { const next = { ...now.current, ...p }; now.current = next; if (next.design) blocksKept.current = next.design; call.current(next, what, tag); }, []);
  const redesign = useCallback((to: (d: Design) => Design, what: string, tag?: string): boolean => { const was = now.current.design ?? EMPTY, next = to(was); if (next === was) return false; send({ design: next, html: null }, what, tag); return true; }, [send]);

  /** (`still`: it's under the pointer, so the page stays where it is) */
  const choose = useCallback((id: string | null, write: CursorAt | null = null, focus = false, still = false) => { setSel(id); setWriting(id && write ? { id, at: write } : null); if (id) setShow({ id, focus: focus && !write, still }); }, []);
  const chosen = blockAt(design, sel), at = chosen ? sel : null;
  /** for what's called later than it was made */
  const st = useRef({ at, sel, writing, narrow, finger: false }), began = useRef(false);
  st.current = { ...st.current, at, sel, writing, narrow };

  // Undo, redo, or a colleague: show what it changed, with the keys still in the email if that's where they were.
  const before = useRef<ReturnType<typeof cursorIn> & { id: string } | null>(null), box = () => root.current?.querySelector<HTMLElement>('.kcm-d-write [contenteditable="true"]') ?? null;
  /** switched just now, so the keys go to what took the place of the button that did it: ready to paste, or to choose a block */
  const turned = useRef(false), view = viewOf(content);
  useLayoutEffect(() => {
    const was = now.current;
    now.current = content;
    if (content.design) blocksKept.current = content.design;
    // (what had the keys may have gone with the view it was in)
    if (viewOf(was) !== viewOf(content) && (!document.activeElement || document.activeElement === document.body)) turned.current = true;
    if (was.design === content.design || !was.design || !content.design) return;
    const id = changedBlock(was.design, content.design), here = document.activeElement, inEmail = !here || here === document.body || !!stage.current?.contains(here);
    // (on a phone to choose one is to open it: there it's only brought into sight)
    if (id) { if (!st.current.narrow) setSel(id); setWriting((w) => (w?.id === id ? w : null)); setShow({ id, focus: inEmail && st.current.writing?.id !== id }); }
    else if (inEmail && !blockAt(content.design, st.current.sel)) { setSel(null); setWriting(null); stage.current?.focus({ preventScroll: true }); }
  }, [content]);
  useEffect(() => { const b = before.current, el = box(); before.current = null; if (b && el && b.id === st.current.writing?.id) cursorBack(el, b); }, [content]);
  useEffect(() => { if (typeof focusBlock === "string") choose(focusBlock || null, null, true); }, [focusBlock, choose]);
  useReveal(root, show);

  const problem = useSame(problems), marks = useMemo(() => {
    const m = new Map<string, Problem>();
    for (const p of problem) if (p.blockId && (p.level === "stop" || !m.has(p.blockId))) m.set(p.blockId, p);
    return m;
  }, [problem]);

  const add = useCallback((spot: Spot, el: HTMLElement) => { from.current = el; by.current = (el.closest(".kcm-d-gap") && (el.firstElementChild as HTMLElement | null)) || el; setAdding({ spot }); }, []);
  useEffect(() => { if (!adding) return; return () => { const at = document.activeElement; if (!at || at === document.body) from.current?.focus({ preventScroll: true }); }; }, [adding]);

  const landed = useCallback((id: string, p: Picture) => { redesign((d) => (blockAt(d, id)?.type === "image" ? change(d, id, (b) => ({ ...b, ...ofPicture(p) }) as Block) : d), "adding a picture", `picture-${id}`); }, [redesign]);
  const uploads = useUploads(landed), { start: upload, again, drop: forget } = uploads;

  /* ---------- what can be done to a block ---------- */
  const place = useCallback((b: Block, to?: Spot, write = true) => {
    const d = now.current.design ?? EMPTY, spot = to ?? after(d, st.current.at);
    redesign((x) => insert(x, spot, b), `adding ${article(b.type)}`);
    setAdding(null);
    choose(b.id, write && isWordy(b) && !st.current.narrow ? (b.type === "button" ? "all" : "start") : null, true);
    setSaid(`${nameOf(b.type)} added`);
  }, [redesign, choose]);
  const erase = useCallback((id: string) => {
    const d = now.current.design ?? EMPTY, b = blockAt(d, id), s = spotOf(d, id);
    if (!b || !s) return;
    const rest = blocksIn(d, s.list).filter((x) => x.id !== id), next = rest[Math.min(s.at, rest.length - 1)] ?? (s.list ? blockAt(d, s.list.id) : null);
    redesign((x) => remove(x, id), `deleting ${article(b.type)}`);
    choose(st.current.narrow ? null : next?.id ?? null, null, true);
    setSaid(`${nameOf(b.type)} deleted`);
    if (hasSomething(b)) toast.action(`${nameOf(b.type)} deleted.`, "Undo", () => { if (blockAt(now.current.design ?? EMPTY, id)) return; redesign((x) => insert(x, { list: s.list && blockAt(x, s.list.id) ? s.list : null, at: Math.min(s.at, blocksIn(x, s.list).length) }, b), "putting it back"); choose(id, null, true); }, { key: "kcm-d-gone" });
  }, [redesign, choose, toast]);
  const twice = useCallback((id: string) => {
    const d = now.current.design ?? EMPTY, b = blockAt(d, id), s = spotOf(d, id);
    if (!b || !s) return;
    const two = copyOf(b);
    redesign((x) => insert(x, { list: s.list, at: s.at + 1 }, two), `duplicating ${article(b.type)}`);
    choose(two.id, null, true); setSaid(`${nameOf(b.type)} duplicated`);
  }, [redesign, choose]);
  const shift = useCallback((id: string, to: (d: Design) => Design) => {
    if (!redesign(to, "moving a block", `move-${id}`)) return false;
    const d = now.current.design!, s = spotOf(d, id)!, b = blockAt(d, id)!;
    if (!st.current.narrow) { setSel(id); setShow({ id, focus: st.current.writing?.id !== id }); }
    setSaid(`${nameOf(b.type)}, now ${s.at + 1} of ${blocksIn(d, s.list).length}${s.list ? ` in the ${s.list.side} column` : ""}`);
    return true;
  }, [redesign]);

  /* ---------- blocks or HTML ---------- */
  const takeKeys = () => (now.current.html !== null ? root.current?.querySelector<HTMLElement>("[data-turned], textarea") : stage.current ?? root.current?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  useEffect(() => { if (turned.current) takeKeys(); turned.current = false; }, [view, coding]);
  /** The Undo of a message: it goes once it's pressed, and the keys with it, so they come here. (Only from who has them there: on a phone a box would open its keyboard) */
  const goBack = (to: Partial<Content>, what: string) => {
    const at = document.activeElement, keys = !!at?.closest(".ktoast") && byKeyboard(at);
    turned.current = viewOf({ html: null, ...to }) !== viewOf(now.current); send(to, what);
    if (keys) setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) takeKeys(); });
  };
  /** What the message was said of. Once anything else has changed, its Undo would take that back as well: the message goes, and the keys do it step by step. (Not from under a press: it may be that Undo that's being pressed. Nor the next one, if that's what the press brought.) And it goes when the email is closed: there's nothing here to undo by then. */
  const told = useRef<Content | null>(null), tell = (words: string, back: () => void) => { told.current = now.current; toast.action(words, "Undo", back, { key: "kcm-d-mode" }); };
  useEffect(() => { const x = told.current; if (x && (x.html !== content.html || (x.design !== content.design && JSON.stringify(x.design) !== JSON.stringify(content.design)))) { told.current = null; afterPress(() => { if (!told.current) toast.dismiss("kcm-d-mode"); }); } }, [content, toast]);
  useEffect(() => () => toast.dismiss("kcm-d-mode"), [toast]);
  const toHtml = useCallback((html = "", what = "switching to HTML") => {
    const was = now.current.design, bad = tooLong(html);
    if (bad) { toast.error(bad); return; }
    turned.current = true; setSel(null); setWriting(null); send({ design: null, html }, what);
    if (was?.blocks.length) tell(html ? "That HTML is the email now. Your blocks are kept." : "Paste your HTML. Your blocks are kept.", () => goBack({ design: was, html: null }, "going back to blocks"));
  }, [send, toast]);
  const toBlocks = () => {
    const was = now.current.html;
    turned.current = true; setCoding(false); send({ design: blocksKept.current ?? EMPTY, html: null }, "switching to blocks");
    if (was?.trim()) tell("The email is made of blocks again.", () => goBack({ design: null, html: was }, "going back to HTML"));
  };

  /* ---------- a design from Canva, or from a file ---------- */
  /** What it takes the place of, for whoever chose it from a list. (Whoever dropped a file, or asked for the latest, knows) */
  const instead = (kind: Brought["kind"]): string | null => {
    const { design: d, html } = now.current;
    if (html?.trim()) return kind === "email" ? "It takes the place of the email that’s here now. You can undo it." : "It comes in as pictures, in an email made of blocks, and takes the place of the email that’s here now. You can undo it.";
    return kind === "email" && d?.blocks.length ? "It takes the place of everything in this email. Your blocks are kept, and you can undo it." : null;
  };
  const brought = (b: Brought, { spot, into, latest, byFile }: Picking) => {
    const was = now.current, kept = blocksKept.current, id = b.kind === "email" && was.html ? fromOf(was.html)?.id : undefined;
    /** a newer one of the design that's here, however it came: asked for, or its file let go of on it */
    const newest = !!latest || (!!id && b.kind === "email" && fromOf(b.html)?.id === id && !byFile), again = newest || !!byFile, what = newest ? "bringing in the latest" : again ? "putting in a file" : "bringing in a design";
    /** what's gone back to. (An empty place for code is nothing: before it were the blocks) */
    const before = was.html?.trim() || !kept ? { design: was.design, html: was.html } : { design: kept, html: null }, had = before.html?.trim() || before.design?.blocks.length;
    const say = (words: string) => tell(words, () => { goBack(before, "going back to what it was"); blocksKept.current = kept; }), same = () => toast.success(`Nothing has changed: “${b.name}” is the same as what’s here.`);
    if (b.kind === "email") {
      let html = b.html;
      // (if ever it can't be: then what goes where is only asked for)
      if (again && was.html) try { html = carryOver(was.html, b.html); } catch { /* as it came */ }
      const bad = tooLong(html);
      if (bad) throw new CrmError("CRM_INVALID", bad);
      // (its date in Canva can be another one all the same)
      if (again && was.html && sameCode(html, was.html)) { if (html !== was.html && fromOf(html)?.by === "canva") send({ design: null, html }, what); return same(); }
      turned.current = viewOf(was) !== "made" || coding; setCoding(false); setSel(null); setWriting(null);
      send({ design: null, html }, what);
      if (had) say(before.html === null ? `“${b.name}” is the email now. Your blocks are kept.` : again ? `The latest “${b.name}” is the email now.` : `“${b.name}” is the email now.`);
      return;
    }
    const blocks = b.pictures.map((p) => pictureBlock(p)), first = blocks[0]!, held = into ? blockAt(was.design ?? EMPTY, into) : null, there = held?.type === "image" ? held : null, place = first.canva;
    /** the same page of the same design keeps what was said of it. What was said of another picture would be wrong of this one, and nobody would notice */
    const newer = !!place && there?.canva?.id === place.id && there.canva.page === place.page, unsaid = !!place && !newer && !!there?.url;
    redesign((d) => {
      const own = into && blockAt(d, into)?.type === "image" ? into : null, s = own ? spotOf(d, own)! : spot && (!spot.list || blockAt(d, spot.list.id)) ? spot : after(d, st.current.at);
      if (!own) return insert(d, s, ...blocks);
      first.id = own;
      return insert(change(d, own, (x) => ({ ...x, ...ofPicture(b.pictures[0]!), ...(unsaid && { alt: "" }) }) as Block), { ...s, at: s.at + 1 }, ...blocks.slice(1));
    }, what);
    if (newer) { if (drawnIn(blockAt(now.current.design!, there!.id)) === drawnIn(there)) same(); else toast.success(`The latest “${b.name}” is in.${there!.alt.trim() ? " Check that “What it shows” still fits it." : ""}`); }
    if (was.html !== null) { turned.current = true; setCoding(false); if (had) say(`“${b.name}” is the email now, as ${blocks.length > 1 ? "pictures" : "a picture"}.`); }
    choose(first.id, null, true); if (!newer) setSaid(blocks.length > 1 ? `${blocks.length} pictures added` : "Picture added");
  };
  const bring = (p: Picking = {}) => { setAdding(null); setPicking(p); };
  useEffect(() => { if (given) setPicking({ files: given }); }, [given]);

  /* ---------- pictures that arrive from outside ---------- */
  const files = useCallback((list: File[], to?: Spot, into?: string) => {
    const pics = list.filter(isPicture);
    if (!pics.length) { if (list.length) toast.error("Only pictures can go in an email. Put anything else on your website and link to it."); return; }
    let spot = to ?? after(now.current.design ?? EMPTY, st.current.at);
    pics.slice(0, 20).forEach((f, i) => {
      if (!i && into) { upload(into, f); choose(into, null, true); return; }
      const b = pictureBlock();
      redesign((d) => insert(d, spot, b), "adding a picture", `picture-${b.id}`);
      spot = { ...spot, at: spot.at + 1 };
      upload(b.id, f); choose(b.id, null, true);
    });
  }, [redesign, upload, choose, toast]);

  /* ---------- moved by hand ---------- */
  const carry = useCallback((e: ReactPointerEvent<HTMLElement>, what: { id: string | null; type: Kind }) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    let going = false, spot: Spot | null = null;
    drag(e, {
      move: (x, y) => {
        if (!going && Math.hypot(x - x0, y - y0) < 4) return;
        if (!going) { going = true; setWriting(null); setLifted(what); }
        if (ghost.current) ghost.current.style.transform = `translate(${x + 12}px, ${y + 10}px)`;
        const r = stage.current?.getBoundingClientRect();
        spot = mail.current && r && x >= r.left && x <= r.right && y >= r.top - 20 && y <= r.bottom + 20 ? spotAt(mail.current, x, y, what.type !== "columns") : null;
        // (where it already is isn't a move)
        const d = now.current.design ?? EMPTY;
        setDrop((was) => { const to = spot && what.id && move(d, what.id, spot) === d ? null : spot; return was && to && was.at === to.at && sameList(was.list, to.list) ? was : to; });
      },
      tick: (_x, y) => {
        const el = stage.current, r = el?.getBoundingClientRect();
        if (!going || !el || !r) return false;
        const by = y < r.top + 48 ? -Math.ceil((r.top + 48 - y) / 5) : y > r.bottom - 48 ? Math.ceil((y - r.bottom + 48) / 5) : 0, was = el.scrollTop;
        if (by) el.scrollTop += Math.max(-16, Math.min(16, by));
        return el.scrollTop !== was;
      },
      end: (cancelled) => {
        setLifted(null); setDrop(null);
        if (cancelled || !going || !spot) return;
        const to = spot;
        if (what.id) shift(what.id, (d) => move(d, what.id!, to)); else place(fresh(what.type), to);
      },
    });
  }, [drag, shift, place]);

  /* ---------- pressing ---------- */
  const api = useMemo<CanvasApi>(() => {
    const go = (id: string, x: number, y: number) => {
      const b = blockAt(now.current.design ?? EMPTY, id);
      if (!b || st.current.writing?.id === id) return;
      flushSync(() => choose(id, isWordy(b) ? { x, y } : null, true, true));
      // (the browser made up its mind what was pressed before the writing box was there: left alone, it takes the cursor away again)
      if (isWordy(b) && !st.current.finger && root.current) { began.current = true; dragWords(root.current); }
    };
    return {
      press: (id, e) => { e.stopPropagation(); st.current.finger = e.pointerType === "touch"; if (e.button === 0 && !st.current.finger && !(e.target as HTMLElement).closest("button, input, label")) go(id, e.clientX, e.clientY); },
      tap: (id, e) => { if (st.current.finger) go(id, e.clientX, e.clientY); },
      change: (id, to, what, tag) => { redesign((d) => change(d, id, to), what, tag); },
      grab: (id, e) => { const b = blockAt(now.current.design ?? EMPTY, id); if (b) { choose(id, null, true, true); carry(e, { id, type: b.type }); } },
      add,
      tool: (id, what) => { if (what === "twice") twice(id); else if (what === "gone") erase(id); else shift(id, (d) => step(d, id, what === "up" ? -1 : 1)); },
      file: (id, f) => { choose(id); upload(id, f); }, again: (id) => { void again(id); }, drop: forget, canva: (id) => setPicking({ into: id }),
    };
  }, [choose, redesign, carry, add, twice, erase, shift, upload, again, forget]);

  /* ---------- keys ---------- */
  const undoKeys = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (!mod || e.altKey || (k !== "z" && k !== "y")) return;
    const run = k === "y" || e.shiftKey ? redo : undo;
    // (an answer that's half typed isn't in the email yet: that's the box's own to undo)
    if (!run || readOnly || (e.target as HTMLElement).closest("[data-draft]")) return;
    e.preventDefault(); e.stopPropagation();
    const el = box();
    before.current = writing && el ? { id: writing.id, ...cursorIn(el) } : null;
    run();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || readOnly || coded) return;
    const el = e.target as HTMLElement, own = el.dataset?.id, id = own ?? st.current.writing?.id, mod = e.metaKey || e.ctrlKey;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "Escape") {
      if (writing) { done(); choose(writing.id, null, true); }
      else if (at && side.current?.contains(el)) { done(); setShow({ id: at, focus: true }); }
      else if (at) { done(); const up = spotOf(design, at)?.list?.id ?? null; choose(up, null, true); if (!up) stage.current?.focus({ preventScroll: true }); }
      return;
    }
    const inWords = !own && !!writing && !!el.closest(".kcm-d-write");
    if (!id || (!own && !inWords)) return;
    const b = blockAt(design, id);
    if (!b) return;
    if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) { done(); shift(id, (d) => step(d, id, e.key === "ArrowUp" ? -1 : 1)); return; }
    if (e.altKey && !mod && own && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const way = ways(design, id).find((w) => (e.key === "ArrowLeft" ? /left/ : /right/).test(w.label));
      done(); if (way) shift(id, (d) => move(d, id, way.to));
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") { done(); twice(id); return; }
    if (inWords) {
      if (e.key === "Backspace" && isBlank(b) && b.type !== "button") { done(); erase(id); }
      else if (e.key === "Enter" && e.shiftKey) return;      // (a line in a heading)
      else if (e.key === "Enter" && b.type === "heading") { done(); const s = spotOf(design, id)!; place(fresh("text"), { list: s.list, at: s.at + 1 }); }
      else if (e.key === "Enter" && b.type === "button") { done(); choose(id, null, true); }
      return;
    }
    if (mod || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") { done(); erase(id); }
    else if (e.key === "Enter" || e.key === " ") {
      done();
      if (at !== id) choose(id, null, true); else if (isWordy(b)) choose(id, "end"); else side.current?.querySelector<HTMLElement>(".kcm-d-part :is(input, button, [tabindex='0'])")?.focus();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const all = allOf(design), next = all[all.findIndex((x) => x.id === id) + (e.key === "ArrowUp" ? -1 : 1)];
      done(); if (next) choose(next.id, null, true);
    }
  };
  const copy = (e: ClipboardEvent, cut: boolean) => {
    const id = (e.target as HTMLElement).dataset?.id, b = blockAt(design, id ?? null);
    if (!b || e.defaultPrevented) return;
    e.preventDefault();
    e.clipboardData.setData(BLOCK, JSON.stringify(b)); e.clipboardData.setData("text/plain", saysWhat(b, tokens) || nameOf(b.type));
    if (cut) erase(b.id); else setSaid(`${nameOf(b.type)} copied`);
  };
  const paste = (e: ClipboardEvent) => {
    if (readOnly || coded) return;
    const el = e.target as HTMLElement, words = e.clipboardData.getData("text/plain"), pics = [...(e.clipboardData.files ?? [])].filter(isPicture);
    if (pics.length && !words.trim()) { if (side.current?.contains(el) && isTyping(el)) return; e.preventDefault(); e.stopPropagation(); const b = blockAt(design, at); files(pics, undefined, b?.type === "image" && isBlank(b) ? b.id : undefined); return; }
    if (isTyping(el)) return;
    const raw = e.clipboardData.getData(BLOCK);
    let b: Block | null = null; try { b = raw ? readBlock(JSON.parse(raw)) : null; } catch { /* not one of ours */ }
    if (!b && !words.trim()) return;
    e.preventDefault(); e.stopPropagation();
    if (b) place(b, undefined, false);
    else if (looksLikeHtml(words)) toHtml(words, "pasting HTML"); else place({ ...fresh("text"), html: textToMailHtml(words) } as Block, undefined, false);
  };
  const onDrag = (e: DragEvent) => {
    if (readOnly || !hasFiles(e)) return;
    // (more than pictures: it doesn't go to a place in the email, it becomes the email)
    if (!kindsOver(e).every(pictureKind)) { setDrop(null); return; }
    // (an empty picture under it would take it: no line beside it then)
    const to = mail.current && !e.defaultPrevented ? spotAt(mail.current, e.clientX, e.clientY, true) : null;
    e.preventDefault(); e.dataTransfer.dropEffect = "copy";
    setDrop((was) => (was && to && was.at === to.at && sameList(was.list, to.list) ? was : to));
  };
  const onDrop = (e: DragEvent) => {
    if (readOnly || !e.dataTransfer?.files.length) return;
    e.preventDefault(); setDrop(null);
    const on = (e.target as HTMLElement).closest<HTMLElement>("[data-item]")?.dataset.item, b = blockAt(design, on ?? null);
    const spot = mail.current ? spotAt(mail.current, e.clientX, e.clientY, true) ?? undefined : undefined, into = b?.type === "image" && isBlank(b) ? b.id : undefined;
    if (holdsWhole(e.dataTransfer)) bring({ files: dropped(e.dataTransfer), spot, into }); else files([...e.dataTransfer.files], spot, into);
  };

  /** Let go of beside the email. */
  const beside = (e: DragEvent<HTMLElement>) => {
    const list = [...e.dataTransfer.files];
    if (holdsWhole(e.dataTransfer)) bring({ files: dropped(e.dataTransfer) });
    else if (coded && list.length) toast.error(list.every(isPicture) ? "A picture can’t go into this one by itself. Drop Canva’s ZIP or an HTML file, or use blocks instead." : "That can’t go in an email. Drop Canva’s ZIP, or an HTML file with its pictures.");
    else if (!list.every(isPicture)) files(list.filter((f) => !isPicture(f)));
  };
  const own = useLetGo(beside, readOnly);
  useLayoutEffect(() => { if (!letGo) return; letGo.current = beside; return () => { letGo.current = null; }; });
  const outer = { ref: root, "data-over": own.over || undefined, onKeyDownCapture: undoKeys, ...(!letGo && own.on) };

  /* ---------- the page ---------- */
  const paper = PAPER[device], fit = stageWide ? Math.max(0.4, Math.min(1, (stageWide - (tight ? TIGHT : MARGIN) * 2) / paper)) : 1;
  const hint = (k: string) => (narrow ? undefined : k);
  const menu = (b: Block): MenuItem[] => [
    { id: "twice", label: "Duplicate", hint: hint(KEYS.twice), onSelect: () => twice(b.id) },
    { id: "up", label: "Move up", hint: hint(KEYS.up), disabled: step(design, b.id, -1) === design, onSelect: () => { shift(b.id, (d) => step(d, b.id, -1)); } },
    { id: "down", label: "Move down", hint: hint(KEYS.down), disabled: step(design, b.id, 1) === design, onSelect: () => { shift(b.id, (d) => step(d, b.id, 1)); } },
    ...ways(design, b.id).map((w): MenuItem => ({ id: w.id, label: w.label, onSelect: () => { shift(b.id, (d) => move(d, b.id, w.to)); } })),
    ...(spotOf(design, b.id)?.list ? [{ id: "both", label: "Choose both columns", hint: hint("Esc"), onSelect: () => choose(spotOf(design, b.id)!.list!.id, null, true) }] : []),
    { id: "gone", label: "Delete", hint: hint(KEYS.gone), danger: true, divider: true, onSelect: () => erase(b.id) },
  ];
  const panel = (b: Block, words?: ReactNode) => (
    <BlockPanel key={b.id} block={b} look={look} behind={behind(design, b.id, look.theme.paper)} room={roomOf(design, b)} words={words} problems={problem.filter((p) => p.blockId === b.id)}
      onChange={(to, what, tag) => { redesign((d) => change(d, b.id, () => to), what, tag); }}
      onCanva={(latest) => bring({ into: b.id, latest })}
      uploads={{ up: uploads.all[b.id], start: (f) => { if (isWhole(f)) bring({ files: [{ file: f, path: f.name }], into: b.id }); else upload(b.id, f); }, again: () => { void again(b.id); }, drop: () => forget(b.id) }}
      actions={<><IconButton ref={moreBtn} size="sm" icon="more" label={`More for this ${nameOf(b.type).toLowerCase()}`} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(true)} /><Menu anchorRef={moreBtn} open={more} onClose={() => setMore(false)} items={menu(b)} align="end" />
        {narrow ? <Button size="sm" variant="ghost" onClick={() => choose(null)}>Done</Button> : <IconButton size="sm" icon="x" label="Done with this block" onClick={() => { choose(null); stage.current?.focus({ preventScroll: true }); }} />}</>} />
  );
  const canva = (spot?: Spot) => <button type="button" className="kcm-cv-add" title="A whole email, or a picture of each page" onClick={() => bring({ spot })}>Choose from Canva</button>;
  const palette = adding && (
    <Pop open anchorRef={by} onClose={() => setAdding(null)} label="Add a block" width={288}><div className="kcm-d-pop"><Palette first inColumn={!!adding.spot.list} onPick={(type) => place(fresh(type), adding.spot)} />{canva(adding.spot)}</div></Pop>
  );
  const addHere = (e: { currentTarget: HTMLElement }) => add(after(design, at), e.currentTarget);
  const swap = !readOnly && <Button size="sm" variant="ghost" onClick={() => toHtml()}>Paste HTML instead</Button>;

  // (the sheet stands beside the designer, not in it: what's typed and dropped there isn't the email's)
  const page = (view: JSX.Element) => <>{view}{picking && <ChooseFromCanva files={picking.files} latest={picking.latest} byFile={picking.byFile} only={picking.into && !picking.files ? "pictures" : undefined} instead={picking.files || picking.latest || picking.byFile || picking.into ? undefined : instead} onBrought={(b) => brought(b, picking)} onClose={() => setPicking(null)} />}</>;
  if (coded) return page(<div {...outer} className="kcm-d" data-mode="html"><HtmlMode content={content} brand={brand} fields={fields} readOnly={readOnly} device={device} onDevice={setDevice} narrow={narrow} onBack={toBlocks} onBring={bring} coding={coding} onCoding={(on) => { turned.current = true; setCoding(on); }} toDo={focusBlock === ""} problems={problems} onHtml={(html, what, tag) => send({ html, design: null }, what, tag)} /></div>);
  const start = <div className="kcm-d-start" onPointerDown={(e) => e.stopPropagation()} data-list="top"><h3>Start with a block</h3><p>{narrow ? "Press one to add it." : "Press one, or drop a picture or Canva’s ZIP here."}</p><Palette onPick={(type) => place(fresh(type), { list: null, at: 0 })} />{canva()}</div>;
  const sheet = (wide: number) => (
    <div ref={mail} className="kcm-d-mail" style={{ background: look.theme.paper }}>
      {!design.blocks.length && !readOnly ? start
        : <Blocks blocks={design.blocks} look={look} tokens={tokens} width={wide} api={api} readOnly={readOnly} sel={at} writing={writing} problems={marks} uploads={uploads.all} drop={drop} adding={adding?.spot ?? null} lifted={lifted?.id ?? null} />}
    </div>
  );
  // nothing to change, so no list of what could be: the email, as a phone shows it
  if (narrow && readOnly) return <div {...outer} className="kcm-d" data-mode="look"><div className="kcm-d-page" data-device="phone" style={{ width: PAPER.phone, zoom: width ? Math.min(1, width / PAPER.phone) : 1, background: look.theme.back }}>{sheet(PAPER.phone)}<Foot look={look} /></div></div>;
  if (narrow) return page(
    <div {...outer} className="kcm-d" data-mode="list">
      {design.blocks.length ? <PhoneList design={design} tokens={tokens} problems={marks} uploads={uploads.all} onOpen={choose} onMove={(id, to) => { shift(id, (d) => move(d, id, to)); }} onAdd={add} /> : start}
      <div className="kcm-d-pfoot">{design.blocks.length > 0 && <Button icon="plus" onClick={(e) => addHere(e)}>Add a block</Button>}{swap}</div>
      {palette}
      <Sheet open={!!chosen} onClose={() => choose(null)} label={chosen ? nameOf(chosen.type) : "Block"} side="bottom">
        <div className="kcm-d-sheet" onKeyDownCapture={undoKeys}>{chosen && panel(chosen, isWordy(chosen) ? <div className="kcm-d-stack"><span className="kcm-d-label">Words</span><Words block={chosen as never} tokens={tokens} onChange={(to, what) => api.change(chosen.id, to, what, `words-${chosen.id}`)} /></div> : undefined)}</div>
      </Sheet>
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
  return page(
    <div {...outer} className="kcm-d" data-mode="blocks" data-tight={tight || undefined} data-readonly={readOnly || undefined} onMouseDownCapture={(e) => { if (began.current) e.preventDefault(); began.current = false; }} onKeyDown={keys} onCopy={(e) => copy(e, false)} onCut={(e) => copy(e, true)} onPasteCapture={paste}>
      <div className="kcm-d-main">
        <div className="kcm-d-top">
          <Segmented ariaLabel="Look at it on" value={device} onChange={setDevice} options={[{ value: "desktop", label: "Computer" }, { value: "phone", label: "Phone" }]} />
          {!readOnly && <Button size="sm" icon="plus" onClick={(e) => addHere(e)}>Add a block</Button>}
          {swap}
        </div>
        <div ref={stage} className="kcm-d-stage" data-dragging={lifted ? "" : undefined} tabIndex={-1} style={{ background: look.theme.back }} onPointerDown={() => { if (at) choose(null); }}
          onDragOver={onDrag} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null); }} onDrop={onDrop}>
          <div className="kcm-d-page" data-device={device} style={{ width: paper, zoom: fit }}>
            {sheet(paper)}
            <Foot look={look} />
          </div>
        </div>
      </div>
      {!readOnly && (chosen || aside || design.blocks.length > 0) && (
        <aside ref={side} className="kcm-d-side" aria-label={chosen ? "The chosen block" : "Beside the email"}>
          {chosen ? panel(chosen) : aside ?? <div className="kcm-d-props"><header className="kcm-d-head"><h3>Add a block</h3></header><Palette onPick={(type) => place(fresh(type))} onGrab={(type, e) => carry(e, { id: null, type })} />{canva()}<p className="kcm-d-hint">Press one to put it at the end, or drag it to where you want it. Press anything in the email to change it.</p></div>}
        </aside>
      )}
      {palette}
      {lifted && <div ref={ghost} className="kcm-d-ghost" aria-hidden="true"><Glyph name={lifted.type} /><span>{nameOf(lifted.type)}</span></div>}
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
}

/** After the chosen block, or at the end. */
const after = (d: Design, id: string | null): Spot => { const s = id ? spotOf(d, id) : null; return s ? { list: s.list, at: s.at + 1 } : { list: null, at: d.blocks.length }; };
const article = (type: Kind): string => ({ heading: "a heading", text: "some text", button: "a button", image: "a picture", logo: "the logo", divider: "a line", space: "a space", social: "the social links", columns: "two columns" })[type];
/** The space round it when nobody has said. */
const roomOf = (d: Design, b: Block) => { const s = spotOf(d, b.id)!; return spaces(blocksIn(d, s.list).map((x) => (x.id === b.id ? { ...x, top: undefined, bottom: undefined } : x)), !!s.list)[s.at]; };
/** The colour a block stands on: its column's, or the email's. */
const behind = (d: Design, id: string, paper: string): string => { const s = spotOf(d, id), c = s?.list ? blockAt(d, s.list.id) : null; return c?.fill ?? paper; };
