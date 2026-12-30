/* ============================================================
   KANBO CRM KIT: what every floating piece stands on.
   Pop: the app's Popover (which places it, follows the anchor and gives
   focus back) with the kit's look, Tab kept inside a dialog, and its own
   keys, presses and pastes kept from the table underneath.
   Escape closes the top layer only: the listener below is on the window
   before any Popover's, so with two open it closes the last one alone, and
   a field that handles Escape itself (useEscape) comes first.
   ============================================================ */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { computePopoverPosition, Popover, type PopoverProps } from "../../components/primitives/Popover";
import { Icon } from "../../components/primitives/Icon";
import { seenBottom, seenTop } from "../../lib/seen";
import { fold } from "../../../supabase/functions/_shared/crm/values";
import "./kit.css";

export { fold };
export const cx = (...xs: (string | false | null | undefined)[]): string => xs.filter(Boolean).join(" ");
export const stop = (e: SyntheticEvent) => { e.stopPropagation(); };
/** A link in a value is a stop for Tab, except where the whole cell (or the whole card) is the stop: a table and a board say so here, with -1. */
export const LinkStop = createContext<number | undefined>(undefined);

/* ---------------- Escape ---------------- */
const escapes: { ref: RefObject<HTMLElement>; fn: { current: () => void } }[] = [];
function onEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.isComposing) return;
  const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const at = document.activeElement;
  for (let i = escapes.length - 1; i >= 0; i--) {
    const el = escapes[i].ref.current;
    if (el && at && el.contains(at)) { take(); escapes[i].fn.current(); return; }
  }
  const open = document.querySelectorAll<HTMLElement>("[data-kpop]");
  if (open.length > 1) { take(); open[open.length - 1].click(); }   // a press on a Popover's own backdrop is how it closes
}
/* A press outside a picker that's inside another (a filter's options, over the filter) closes that one, and every
   one under it that the press is outside of as well: away from all of them is one press, not one each. */
function onPress(e: MouseEvent) {
  const open = Array.from(document.querySelectorAll<HTMLElement>("[data-kpop]"));
  if (!e.isTrusted || open.length < 2 || e.target !== open[open.length - 1]) return;
  const out: HTMLElement[] = [];
  for (let i = open.length - 2; i >= 0; i--) {
    const r = open[i].querySelector("[data-kpop-panel]")?.getBoundingClientRect();
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) break;
    out.push(open[i]);
  }
  // one at a time, each after the one above has said what it was left with
  const next = () => { const el = out.shift(); if (!el) return; if (el.isConnected) el.click(); window.setTimeout(next, 0); };
  if (out.length) window.setTimeout(next, 0);
}
if (typeof window !== "undefined") { window.addEventListener("keydown", onEscape, true); window.addEventListener("click", onPress, true); }

/** While focus is inside `ref`, Escape calls `fn` and goes no further. */
export function useEscape(ref: RefObject<HTMLElement>, fn: () => void, active = true) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    const entry = { ref, fn: latest };
    escapes.push(entry);
    return () => { const i = escapes.indexOf(entry); if (i >= 0) escapes.splice(i, 1); };
  }, [active, ref]);
}

/* ---------------- Pop ---------------- */
const TABBABLE = 'button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
export const tabbables = (root: HTMLElement | null) => root ? Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)) : [];

/** A dialog opened from inside a panel covers the page, so the panel steps out of its way and comes back, focus and all,
 *  when the dialog closes. `kept` is what the panel's content wants to find again. */
export interface PopLeave { leave(): void; kept: MutableRefObject<{ q?: string; made?: string[] }> }
const LeaveCtx = createContext<PopLeave | null>(null);
/** Null when the panel can't step aside (it isn't marked `leaves`, or it stands on another). */
export const usePopLeave = (): PopLeave | null => useContext(LeaveCtx);
const dialogs = () => document.querySelectorAll('[role="dialog"][aria-modal="true"]').length;
function useLeaving(open: boolean, mark: RefObject<HTMLSpanElement>): PopLeave & { away: boolean; back(): void } {
  const [away, setAway] = useState(false);
  const kept = useRef<{ q?: string; made?: string[] }>({});
  const before = useRef(0), seen = useRef(false);
  if (!open && away) setAway(false);
  useEffect(() => { if (!open) kept.current = {}; }, [open]);
  const leave = useCallback(() => { before.current = dialogs(); seen.current = false; mark.current?.focus({ preventScroll: true }); setAway(true); }, [mark]);
  const back = useCallback(() => { if (seen.current) setAway(false); }, []);
  // the dialog gives focus back to the mark; if it can't, its going is enough. One that never came doesn't hold the panel up.
  useEffect(() => {
    if (!away) return;
    let turns = 0;
    const t = window.setInterval(() => {
      const now = dialogs();
      if (now > before.current) seen.current = true;
      else if (seen.current || ++turns > 40) setAway(false);
    }, 200);
    return () => window.clearInterval(t);
  }, [away]);
  return useMemo(() => ({ away, back, leave, kept }), [away, back, leave]);
}

export interface PopProps extends Omit<PopoverProps, "minWidth" | "anchorRef"> { anchorRef: RefObject<HTMLElement | null>; width?: number | string; /** at least as wide as the thing it opens from */ fitAnchor?: boolean; minWidth?: number; /** what's inside can open a dialog and wait for it (usePopLeave) */ leaves?: boolean }
export function Pop({ children, width, fitAnchor, className, style, minWidth = 220, role = "dialog", leaves, ...given }: PopProps) {
  const mark = useRef<HTMLSpanElement>(null), under = useContext(LayerCtx);
  const leaving = useLeaving(given.open, mark);
  const rest = { ...given, open: given.open && !leaving.away };
  const inner = useRef<HTMLDivElement>(null);
  const [anchorWidth, setAnchorWidth] = useState(0);
  const { open, anchorRef } = rest;
  useLayoutEffect(() => { if (open && fitAnchor) setAnchorWidth(Math.min(anchorRef.current?.offsetWidth ?? 0, 480)); }, [open, fitAnchor, anchorRef]);
  // opened in the same breath as its anchor (a new row that starts in edit): React attaches the anchor's ref after
  // the Popover has looked for it, which would leave the panel placed nowhere and hidden. Draw once more when it's there.
  const [, again] = useState(0);
  const missed = useRef(false);
  // What's inside grows and shrinks (a search answers, a list narrows): the panel places itself again in the same frame,
  // so one that opened upwards stays against its cell. It keeps the side it's on unless that side runs out of room.
  const [side, setSide] = useState(rest.side);
  useLayoutEffect(() => { if (!open) setSide(rest.side); }, [open, rest.side]);
  useEffect(() => {
    const el = inner.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    let h = el.offsetHeight, w = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetHeight === h && el.offsetWidth === w) return;
      h = el.offsetHeight; w = el.offsetWidth;
      const panel = el.parentElement?.getBoundingClientRect(), at = anchorRef.current?.getBoundingClientRect();
      flushSync(() => { if (panel && at) setSide(panel.bottom <= at.top + 1 ? "top" : panel.top >= at.bottom - 1 ? "bottom" : rest.side); again((n) => n + 1); });
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchorRef]);
  // Where the cursor goes on opening: where the caller said, else the field marked data-first, else what the Popover chooses.
  // A picker that opened inside this one already has it, and keeps it (nothing happens when a hidden mark is focused).
  const quiet = useRef<HTMLSpanElement>(null), asked = useRef(rest.initialFocus);
  asked.current = rest.initialFocus;
  const [focus] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      const mine = inner.current?.closest("[data-kpop]"), now = document.activeElement?.closest("[data-kpop]");
      if (mine && now && mine !== now && mine.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING) return quiet.current;
      return asked.current?.current ?? inner.current?.querySelector<HTMLElement>("[data-first]") ?? null;
    },
  }));
  useLayoutEffect(() => { missed.current = open && !anchorRef.current; }, [open, anchorRef]);
  useEffect(() => { if (missed.current && anchorRef.current) { missed.current = false; again((n) => n + 1); } }, [open, anchorRef]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || e.defaultPrevented || role !== "dialog") return;
    const all = tabbables(inner.current);
    if (!all.length) return;
    const first = all[0], last = all[all.length - 1], at = document.activeElement;
    if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };
  const panel = (
    <Popover {...rest} side={side} initialFocus={focus} role={role} minWidth={Math.max(minWidth, anchorWidth)} className={cx("kck-pop", className)} style={{ padding: 0, ...(width ? { width } : {}), ...style }}>
      <div ref={inner} className="kck-pop-in" onKeyDown={onKeyDown} onMouseDown={stop} onPointerDown={stop} onCopy={stop} onCut={stop} onPaste={stop} onKeyUp={stop}>
        <LayerCtx.Provider value={true}>{leaves && !under ? <LeaveCtx.Provider value={leaving}>{children}</LeaveCtx.Provider> : children}</LayerCtx.Provider>
        <span ref={quiet} hidden />
      </div>
    </Popover>
  );
  return leaves ? <>{given.open && <span ref={mark} className="kck-mark" tabIndex={-1} aria-hidden={!leaving.away || undefined} onFocus={leaving.back} />}{panel}</> : panel;
}
/** Is this drawn inside a panel already? */
const LayerCtx = createContext(false);

/* ---------------- a message under a field that may be clipped (a table cell) ---------------- */
export function FieldBubble({ anchorRef, children, id, tone = "error" }: { anchorRef: RefObject<HTMLElement>; children: ReactNode; id?: string; tone?: "error" | "info" }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const place = useCallback(() => {
    const a = anchorRef.current, p = box.current;
    if (!a || !p) return;
    const r = a.getBoundingClientRect();
    const next = computePopoverPosition(r, { width: p.offsetWidth, height: p.offsetHeight }, { width: document.documentElement.clientWidth || window.innerWidth, height: seenBottom(), top: seenTop() }, { offset: 4 });
    setAt((c) => c && c.top === next.top && c.left === next.left ? c : { top: next.top, left: next.left });
  }, [anchorRef]);
  useLayoutEffect(place);
  useEffect(() => {
    window.addEventListener("scroll", place, true); window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [place]);
  return createPortal(
    <div ref={box} id={id} role={tone === "error" ? "alert" : "status"} className="kck-bubble" data-tone={tone} data-focus-trap-ignore="" style={{ top: at?.top ?? 0, left: at?.left ?? 0, visibility: at ? "visible" : "hidden" }}>
      <Icon name={tone === "error" ? "alert" : "lock"} size={14} sw={1.75} /><span>{children}</span>
    </div>, document.body);
}

/* ---------------- small hooks ---------------- */
const coarseQuery = () => typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
/** A finger rather than a mouse: rows and targets grow to 40px. */
export function useCoarse(): boolean {
  return useSyncExternalStore(
    (cb) => { const q = coarseQuery(); q?.addEventListener?.("change", cb); return () => q?.removeEventListener?.("change", cb); },
    () => !!coarseQuery()?.matches, () => false);
}
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = window.setTimeout(() => setV(value), ms); return () => window.clearTimeout(t); }, [value, ms]);
  return v;
}

/** How many of a row's chips fit; the rest become "+n". One observer for the whole app, so a full table stays cheap. */
let watcher: ResizeObserver | null = null;
const watched = new WeakMap<Element, () => void>();
function watch(el: Element, fn: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  watcher ??= new ResizeObserver((es) => { for (const e of es) watched.get(e.target)?.(); });
  watched.set(el, fn); watcher.observe(el);
  return () => { watched.delete(el); watcher?.unobserve(el); };
}
/** Counts the times a font has arrived: what was measured in the stand-in font before it is measured again. */
let fontsIn = 0, hearing = false;
const onFont = new Set<() => void>();
function hearFonts(fn: () => void): () => void {
  if (!hearing && document.fonts?.addEventListener) {
    hearing = true;
    document.fonts.addEventListener("loadingdone", () => { fontsIn++; for (const f of [...onFont]) f(); });
  }
  onFont.add(fn);
  return () => { onFont.delete(fn); };
}
export const useFontsIn = (): number => useSyncExternalStore(hearFonts, () => fontsIn, () => 0);

/** All `count` chips are drawn and measured, then as many as fit stay. `names` is what they say: when a name arrives or changes, or the font does, they're measured again. */
export function useClip(count: number, on: boolean, names = ""): { ref: RefObject<HTMLSpanElement>; shown: number } {
  const ref = useRef<HTMLSpanElement>(null);
  const words = `${count} ${useFontsIn()}\n${names}`;
  // How many fit is kept with the words it was measured for. Other words: all of them are drawn once more, before this paint.
  // (never set while drawing: React can forget that, and the count with it)
  const [at, setAt] = useState<{ words: string; shown: number } | null>(null);
  const widths = useRef<number[]>([]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el || count < 2) return;
    widths.current = (Array.from(el.children) as HTMLElement[]).filter((c) => !c.dataset.more).map((c) => c.offsetWidth);
    const measure = () => {
      const room = el.clientWidth, w = widths.current;
      if (!room || !w.some(Boolean)) return;                // not laid out (a hidden tab, a test): show them all
      let used = 0, n = 0;
      for (; n < w.length; n++) {
        const next = used + (n ? 4 : 0) + w[n];
        if (next + (n < w.length - 1 ? 34 : 0) > room + 1) break;   // 34: the gap and the "+n"
        used = next;
      }
      const shown = Math.max(1, n);
      setAt((c) => (c?.words === words && c.shown === shown ? c : { words, shown }));
    };
    measure();
    return watch(el, measure);
  }, [count, on, words]);
  return { ref, shown: at?.words === words ? at.shown : count };
}

/** Reordering by a grip, with a mouse or a finger. The window listens and not the grip: a new order moves the grip's own row in
    the page, and an element that moves loses a pointer it had captured. Rows are one height, so distance is the new place; held
    near the edge of a scrolling list, the list scrolls. */
export function useRowDrag(p: { row: string; count: number; onMove(from: number, to: number): void; /** false when the browser took the pointer away */ onDrop?(kept: boolean): void }) {
  const [dragging, setDragging] = useState<number | null>(null);
  const latest = useRef(p);
  latest.current = p;
  const off = useRef<(() => void) | null>(null);
  useEffect(() => () => off.current?.(), []);
  const grip = (i: number) => ({
    onMouseDown: (e: SyntheticEvent) => e.preventDefault(),        // the search field keeps focus, and nothing is selected on the way
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button || off.current) return;
      e.preventDefault(); e.stopPropagation();
      const line = e.currentTarget.closest<HTMLElement>(p.row), list = line?.closest<HTMLElement>(".kck-scroll") ?? null;
      const kin = [line?.nextElementSibling, line?.previousElementSibling].find((x) => x?.matches(p.row)) as HTMLElement | undefined;
      const h = (line && kin && Math.abs(kin.offsetTop - line.offsetTop)) || line?.offsetHeight || 32;
      const finger = e.pointerId, startY = e.clientY, startTop = list?.scrollTop ?? 0;
      let y = startY, at = i, frame = 0;
      const place = () => {
        const to = Math.max(0, Math.min(latest.current.count - 1, i + Math.round((y - startY + (list ? list.scrollTop - startTop : 0)) / h)));
        // drawn before the next move, which works from the order this one made
        if (to !== at) { flushSync(() => { latest.current.onMove(at, to); setDragging(to); }); at = to; }
      };
      const creep = () => {
        frame = 0;
        if (!list) return;
        const r = list.getBoundingClientRect(), by = y < r.top + 20 ? -5 : y > r.bottom - 20 ? 5 : 0, was = list.scrollTop;
        if (!by) return;
        list.scrollTop += by;
        if (list.scrollTop !== was) { place(); frame = requestAnimationFrame(creep); }
      };
      const move = (ev: PointerEvent) => { if (ev.pointerId !== finger) return; y = ev.clientY; place(); if (!frame) frame = requestAnimationFrame(creep); };
      const end = (ev: PointerEvent) => { if (ev.pointerId !== finger) return; off.current?.(); setDragging(null); latest.current.onDrop?.(ev.type === "pointerup"); };
      window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
      off.current = () => { off.current = null; cancelAnimationFrame(frame); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
      setDragging(i);
    },
  });
  return { dragging, grip };
}

/** 3 starts with it · 2 a word starts with it · 1 has it somewhere · 0 no (every word of the query must be found) */
export function rank(text: string, query: string): number {
  const q = fold(query.trim());
  if (!q) return 1;
  const t = fold(text);
  if (t.startsWith(q)) return 3;
  let worst = 2;
  for (const w of q.split(/\s+/)) {
    const i = t.indexOf(w);
    if (i < 0) return 0;
    if (!new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(t)) worst = 1;
  }
  return worst;
}
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
