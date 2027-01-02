/* ============================================================
   KANBO — Calendar: everything a pointer does on the grid, in one
   place. Pressing opens, draws or chooses; drawing over empty time
   makes something; a block is carried to another time or day, or into
   the row for whole days and out of it; an end is pulled. A mouse
   begins after a few pixels; a finger holds for a moment first, so
   that a plain swipe scrolls or changes the days.
   What's moving goes through live.ts: the grid itself isn't drawn
   again until it's let go.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { DND_DRAG_THRESHOLD_PX, DND_LONG_PRESS_MS, DND_TOUCH_SLOP_PX } from "../../../lib/dnd";
import { drawSpot, isStill, moveBy, movedBlock, pointAt, pressSpot, pullSpot, PUSH, reach, reachFrom, spotBlock, stepFor, stillHere, whenSpoken, type By, type Place, type Reach } from "../../../lib/cal/hit";
import { blockDays } from "../../../lib/cal/blocks";
import { addDays, dayAt, daysFrom, minuteAt } from "../../../lib/cal/days";
import { isBar } from "../../../lib/cal/lanes";
import type { Block, DraftBlock, OfferBlock, Spot } from "../../../lib/cal/types";
import type { GridProps } from "../parts";
import { nameOf } from "./BlockView";
import { DRAGGING, type Live } from "./live";
import { travelDays, type Slide } from "./useSlide";

type Act =
  | { how: "draw"; from: Place; made: Spot | null; /** it has been further than a press that slips */ left?: boolean }
  | { how: "move"; grab: Place; main: Block; blocks: Block[]; made: By | null; copy: boolean }
  | { how: "pull"; main: Block; edge: "start" | "end"; made: Spot | null };
interface Drag {
  act: Act; pid: number; touch: boolean; /** where it was pressed, and what that was then */ x0: number; y0: number; from: Place; x: number; y: number; alt: boolean; key: string; side: number; reach: Reach;
  /** it's over something that isn't the days; or over this day of the small month */
  off?: boolean | HTMLElement;
}

/** this close to an edge the hours scroll, or the next day comes (once it has been brought there: PUSH) */
const EDGE = 44;
const SIDE = 20, SIDE_TOUCH = 12, SIDE_MS = 650;
/** a press may slip this far and still be one */
const SLIP = 10;
export interface GridEls { root: RefObject<HTMLElement>; scroller: RefObject<HTMLElement>; canvas: RefObject<HTMLElement>; bars: RefObject<HTMLElement> }
/** The hours run on at the top and the bottom, the faster the further in. row: above them is the row for whole days, and coming down from that isn't going up */
export function runHours(r: Reach, y: number, box: HTMLElement, top: number, row: boolean): void {
  if (row && y < top) { Object.assign(r, reachFrom(y)); return; }
  const end = box.getBoundingClientRect().bottom, way = reach(r, y, top, end, EDGE);
  if (way) box.scrollTop = Math.max(0, box.scrollTop + way * Math.ceil(Math.min(EDGE, way < 0 ? top + EDGE - y : y - end + EDGE) / 4));
}
/** a month has no minutes: what's under a point is a day, and things are carried by whole days */
export interface MonthEls { dayAt(x: number, y: number): string; rectOf(day: string): DOMRect | undefined }

export function useGestures(p: GridProps, els: GridEls, live: Live, slide: Slide, say: (words: string) => void, onLift: (ids: ReadonlySet<string> | null) => void, month?: MonthEls) {
  const latest = useRef({ p, slide, say, onLift }); latest.current = { p, slide, say, onLift };
  const now = useRef<{ drag: Drag | null; disarm: (() => void) | null; raf: number; downOn: "block" | "empty" | null; touch: boolean }>({ drag: null, disarm: null, raf: 0, downOn: null, touch: false });

  /** the day and minute under a point; above the hours it's the row for whole days */
  const placeAt = useCallback((x: number, y: number, only?: "hours" | "row"): Place => {
    if (month) return { day: month.dayAt(x, y), minute: null };
    const { days } = latest.current.p, box = els.canvas.current!.getBoundingClientRect(), at = pointAt({ x, y }, box, days.length);
    const row = only ? only === "row" : y < (els.bars.current?.getBoundingClientRect().bottom ?? -Infinity);
    return { day: days[at.col], minute: row ? null : at.minute };
  }, [els, month]);
  /** Where the hand has brought it. A slip over a line isn't the next day, or the row above (unless the days have gone on under it) */
  const toward = useCallback((d: Drag, only?: "hours" | "row"): Place => {
    const slip = Math.hypot(d.x - d.x0, d.y - d.y0) < SLIP, near = month ? slip : Math.abs(d.x - d.x0) < SLIP, where = only ?? (slip ? (d.from.minute == null ? "row" : "hours") : undefined), to = placeAt(d.x, d.y, where);
    return near && to.day !== d.from.day && placeAt(d.x0, d.y0, where).day === d.from.day ? { ...to, day: d.from.day } : to;
  }, [month, placeAt]);
  /** Is it over something that isn't the days: a panel, a message, the page's head? A day of the small month is somewhere to put it. Outside the window it's the nearest day; drawn or pulled straight past the top or the bottom, it ends there */
  const offDays = useCallback((d: Drag): boolean | HTMLElement => {
    const root = els.root.current, r = els.scroller.current?.getBoundingClientRect(), at = (y: number) => document.elementFromPoint(d.x, y);
    if (!root || !r || typeof document.elementFromPoint !== "function") return false;
    const t = at(d.y), moves = d.act.how === "move"; if (!t || root.contains(t) || (!moves && root.contains(at(Math.min(r.bottom - 1, Math.max(r.top + 1, d.y)))))) return false;
    return (moves && t.closest<HTMLElement>(".kcp-minigrid [data-day]")) || true;
  }, [els]);
  /** where a spot is on the screen: a form opens beside it */
  const rectOf = useCallback((s: Spot): DOMRect | undefined => {
    if (month) return month.rectOf(s.day);
    const { days } = latest.current.p, col = days.indexOf(s.day), box = (s.minute == null ? els.bars : els.canvas).current?.getBoundingClientRect();
    if (!box || col < 0) return undefined;
    const w = box.width / days.length, px = box.height / 1440, x = box.left + col * w;
    return typeof DOMRect === "function" ? new DOMRect(x, s.minute == null ? box.top : box.top + s.minute * px, w, s.minute == null ? box.height : s.length * px) : undefined;
  }, [els, month]);

  /* ---- while it's in the air ---- */
  const update = useCallback(() => {
    const d = now.current.drag; if (!d) return;
    const { p, slide } = latest.current, { zone, prefs } = p, a = d.act, step = stepFor(d.alt && a.how !== "move", slide.hour());
    let blocks: Block[], copy = false;
    const off = offDays(d); if (off !== d.off) { light(d.off, false); light(off, true); d.off = off; }
    if (off === true) {   // (let go here, nothing lands: it's where it began)
      a.made = null; if (a.how === "move") a.copy = false;
      blocks = a.how === "draw" ? [] : a.how === "move" ? a.blocks : [a.main];
    } else if (a.how === "draw") {
      const to = toward(d, a.from.minute == null ? "row" : "hours");
      a.left ||= to.day !== a.from.day || (Math.abs((to.minute ?? 0) - (a.from.minute ?? 0)) / 60) * slide.hour() >= SLIP;
      // (a task has one day: the one where it was begun)
      const makes = p.makes ?? prefs.makes, one = makes === "task" && a.from.minute == null;
      a.made = a.left ? drawSpot(a.from, one ? a.from : to, zone, step, prefs.length) : pressSpot(a.from, slide.hour(), prefs.length);
      const own = { id: "", title: "", color: p.newColor ?? "var(--accent)", allDay: false, movable: false, start: 0, end: 0 }, ghost: DraftBlock | OfferBlock = p.makes === "offer" ? { ...own, kind: "offer" } : { ...own, kind: "draft", makes: p.makes ?? prefs.makes };
      blocks = [spotBlock(ghost, a.made, zone)];
    } else if (a.how === "move") {
      const by: By = off ? { days: daysFrom(dayAt(a.main.start, zone), off.dataset.day!), minutes: 0 } : month ? { days: daysFrom(a.grab.day, toward(d).day), minutes: 0 }
        : moveBy(a.main, a.grab, toward(d, a.main.kind === "offer" ? "hours" : isBar(a.main) && !a.main.allDay ? "row" : undefined), zone, step);
      // (the day a bar was taken hold of by can be out of sight: its own days still count)
      a.copy = copy = d.alt && a.blocks.every((b) => b.kind === "event");
      a.made = isStill(by) ? null : by;
      blocks = a.blocks.map((b) => movedBlock(b, by, zone, prefs.length));
    } else {
      const s = pullSpot(a.main, a.edge, toward(d, a.main.allDay ? "row" : "hours"), zone, step), b = spotBlock(a.main, s, zone);
      a.made = b.start === a.main.start && b.end === a.main.end ? null : s;
      blocks = [b];
    }
    const key = `${copy}` + blocks.map((b) => `${b.id}|${b.start}|${b.end}|${b.allDay}`).join();
    if (key !== d.key) { d.key = key; live.set({ how: a.how, blocks, copy }); }
  }, [live, month, offDays, toward]);

  const loop = useCallback(() => {
    const c = now.current, d = c.drag; c.raf = 0;
    if (!d) return;
    c.raf = window.requestAnimationFrame(loop);
    const box = els.scroller.current, canvas = els.canvas.current; if (!box || !canvas) return;
    if (month) {   // (held at the top or the bottom: the weeks there, then the month before or after)
      const r = box.getBoundingClientRect(), by = d.off ? 0 : reach(d.reach, d.y, r.top, r.bottom, SIDE), was = box.scrollTop, t = performance.now();
      if (by) box.scrollTop = was + by * 8;
      update();
      if (!by || box.scrollTop !== was) d.side = 0; else if (!d.side) d.side = t; else if (t - d.side > SIDE_MS * 1.4) { d.side = t; latest.current.p.onTravel(by * 30); }
      return;
    }
    const r = box.getBoundingClientRect(), top = els.bars.current?.getBoundingClientRect().bottom ?? r.top;
    const hours = d.act.how === "draw" ? d.act.from.minute != null : d.act.how === "move" ? !(isBar(d.act.main) && !d.act.main.allDay) : !d.act.main.allDay;
    // (straight past the bottom, over the bar there on a phone, they go on; over a panel nothing does)
    if (hours && (!d.off || (d.y > r.bottom && d.x > r.left && d.x < r.right))) runHours(d.reach, d.y, box, top, d.act.how === "move" && d.act.main.kind !== "offer");
    // (the page may have moved under a hand that's still: by this, the wheel, or a row that grew)
    update();
    // brought to the side and held there: the next day comes, and the one after. Something that began there and goes up or down stays on its day
    const c0 = canvas.getBoundingClientRect(), near = d.touch ? SIDE_TOUCH : SIDE, to = d.x > c0.right - near ? 1 : d.x < c0.left + near ? -1 : 0, by = (d.x - d.x0) * to, out = d.x >= c0.right - 2 || d.x <= c0.left + 2, t = performance.now();
    const side = by >= PUSH || (out && by >= PUSH / 4) ? to : 0;
    if (!side || d.off || d.act.how === "pull") d.side = 0;
    else if (!d.side) d.side = t;
    else if (t - d.side > SIDE_MS) { d.side = t; const { p } = latest.current; p.onTravel(travelDays(p.days, side, p.prefs.weekends)); }
  }, [els, month, update]);

  /** held: the button is still down, and its click is yet to come */
  const finish = useCallback((keep: boolean, held = false) => {
    const c = now.current, d = c.drag; if (!d) return;
    c.drag = null;
    if (c.raf) { window.cancelAnimationFrame(c.raf); c.raf = 0; }
    listen(false);
    document.documentElement.removeAttribute(DRAGGING);
    try { els.root.current?.releasePointerCapture?.(d.pid); } catch { /* it has gone already */ }
    guardClick(held); light(d.off, false);
    const { p, say, onLift } = latest.current, a = d.act;
    onLift(null); live.set(null);
    // (something new that's being written: the next letters are its title's, not the page's keys)
    if (!d.touch && !p.narrow && (a.how === "draw" ? p.blocks.some((b) => b.kind === "draft") : a.main.kind === "draft")) toTitle();
    if (!keep) { if (a.how !== "draw") say(`${nameOf(a.main)} stays where it was.`); return; }
    if (a.how === "draw") { if (a.made) p.onDraw(a.made, rectOf(a.made), a.left); return; }
    if (!a.made) {
      // (a finger held it and let it go again: that's a press)
      if (d.touch && a.main.kind !== "draft") p.onSelect(a.main.id, { at: blockRect(els.root.current, a.main.id) });
      return;
    }
    if (a.how === "pull") { p.onResize(a.main.id, a.made); say(`${nameOf(a.main)}: ${whenSpoken(spotBlock(a.main, a.made, p.zone), p.zone, p.prefs.twelve)}`); return; }
    const to = movedBlock(a.main, a.made, p.zone, p.prefs.length);
    p.onMove(a.blocks.map((b) => b.id), a.copy ? { ...a.made, copy: true } : a.made);
    say(`${a.blocks.length > 1 ? `${a.blocks.length} things moved. ` : ""}${nameOf(a.main)}: ${whenSpoken(to, p.zone, p.prefs.twelve)}`);
    if (!p.narrow && a.blocks.length === 1 && !a.copy && (a.main.kind === "event" || a.main.kind === "task") && !p.selected.has(a.main.id)) p.onSelect(a.main.id);
  }, [els, live, rectOf]); // eslint-disable-line react-hooks/exhaustive-deps

  const on = useRef({
    move: (e: PointerEvent) => {
      const d = now.current.drag; if (!d || e.pointerId !== d.pid) return;
      // (let go where this page couldn't hear it: nothing lands)
      if (e.isTrusted && !d.touch && e.pointerType === "mouse" && e.buttons === 0) { finish(false); return; }
      d.x = e.clientX; d.y = e.clientY; d.alt = e.altKey; update();
    },
    up: (e: PointerEvent) => { const d = now.current.drag; if (!d || e.pointerId !== d.pid) return; d.x = e.clientX; d.y = e.clientY; d.alt = e.altKey; update(); finish(d.off !== true); },
    cancel: (e: PointerEvent) => { if (e.pointerId === now.current.drag?.pid) finish(false); },
    key: (e: KeyboardEvent) => {
      const d = now.current.drag; if (!d) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(false, true); } else if (e.key === "Alt") { e.preventDefault(); d.alt = e.type === "keydown"; update(); }
    },
    no: (e: Event) => { if (e.cancelable) e.preventDefault(); },
    gone: () => { if (document.visibilityState === "hidden") finish(false, true); },
    blur: () => finish(false, true),
  }).current;
  function listen(yes: boolean) {
    const f = (yes ? window.addEventListener : window.removeEventListener).bind(window) as (t: string, h: unknown, o?: boolean) => void;
    f("pointermove", on.move, true); f("pointerup", on.up, true); f("pointercancel", on.cancel, true); f("keydown", on.key, true); f("keyup", on.key, true);
    f("contextmenu", on.no, true); f("selectstart", on.no, true); f("blur", on.blur);
    (yes ? document.addEventListener : document.removeEventListener).call(document, "visibilitychange", on.gone);
  }

  const begin = useCallback((act: Act, pressed: Pick<Drag, "x0" | "y0" | "from">, e: { x: number; y: number; alt: boolean }, pid: number, touch: boolean) => {
    const c = now.current, { onLift } = latest.current;
    c.drag = { act, pid, touch, ...pressed, x: e.x, y: e.y, alt: e.alt, key: "", side: 0, reach: reachFrom(pressed.y0) };
    document.documentElement.setAttribute(DRAGGING, act.how === "draw" ? "draw" : act.how === "move" ? "move" : act.main.allDay ? "side" : "pull");
    // (what was pressed may leave the page when the days change: the grid keeps hold of the pointer)
    try { els.root.current?.setPointerCapture?.(pid); } catch { /* not a pointer that can be held */ }
    try { window.getSelection?.()?.removeAllRanges(); } catch { /* nothing selected */ }
    if (touch) { try { navigator.vibrate?.(8); } catch { /* unsupported */ } }
    listen(true);
    if (act.how !== "draw") onLift(new Set(act.how === "move" ? act.blocks.map((b) => b.id) : [act.main.id]));
    update();
    c.raf = window.requestAnimationFrame(loop);
  }, [els, loop, update]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- pressing ---- */
  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const c = now.current, touch = e.pointerType === "touch", t = e.target as Element, { p } = latest.current;
    c.touch = touch;
    // (a second finger: a pinch, also when the first one waited so long that something new began under it)
    if (e.isPrimary === false) { c.disarm?.(); if (c.drag?.touch && c.drag.act.how === "draw" && !c.drag.act.left) finish(false); return; }
    const el = t.closest<HTMLElement>("[data-block]");
    c.downOn = el ? "block" : "empty";
    if (c.drag || (!touch && e.button !== 0) || e.ctrlKey || t.closest("input, textarea, [data-kdnd-ignore], .kcb-away, .kcg-more, .kcg-dayname, .kcg-fold, .kmg-num")) return;
    const inHours = !!els.canvas.current?.contains(t), inRow = !!els.bars.current?.contains(t), within = inHours || inRow;
    if (!within && !touch) return;
    const b = el ? p.blocks.find((x) => x.id === el.dataset.block) : undefined, end = t.closest<HTMLElement>("[data-pull]")?.dataset.pull as "start" | "end" | undefined;
    // (a finger is too wide for the ends of a short one, or of one that isn't chosen: it has hold of the whole)
    const pull = touch && !(b && p.selected.has(b.id) && (el!.dataset.size === "m" || isBar(b))) ? undefined : end;
    const pid = e.pointerId, x0 = e.clientX, y0 = e.clientY, grab = placeAt(x0, y0, inRow ? "row" : "hours"); let last = { x: x0, y: y0, alt: e.altKey }, timer = 0, swiping = false;
    // (where a swiping finger was, and when by the events' own clock: a busy page hears of several moves at once, long after they were made)
    const path = [{ x: x0, t: e.timeStamp }];
    const make = (): Act | null => {
      if (!within) return null;
      if (!el) return p.readOnly || (p.makes === "offer" && grab.minute == null) ? null : { how: "draw", from: grab, made: null };
      if (!b?.movable) return null;
      if (pull) return { how: "pull", main: b, edge: pull, made: null };
      const all = p.selected.has(b.id) ? p.blocks.filter((x) => x.movable && (x.id === b.id || p.selected.has(x.id))) : [b];
      return { how: "move", main: b, blocks: all, grab, made: null, copy: false };
    };
    const disarm = () => {
      window.clearTimeout(timer); window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", gone, true); window.removeEventListener("contextmenu", noMenu, true);
      c.disarm = null;
      if (swiping) { swiping = false; slideBack(); }
    };
    const slideBack = () => latest.current.slide.rest(0);
    const go = () => { const act = make(); disarm(); if (act) begin(act, { x0, y0, from: grab }, last, pid, touch); else if (within && b && !b.movable) latest.current.p.onStuck?.(b.id); };
    const col = () => { const r = els.canvas.current?.getBoundingClientRect(); return r && r.width > 0 ? r.width / (month ? 7 : latest.current.p.days.length) : 100; };
    function move(ev: PointerEvent) {
      if (ev.pointerId !== pid) return;
      last = { x: ev.clientX, y: ev.clientY, alt: ev.altKey };
      const dx = last.x - x0, dy = last.y - y0;
      if (swiping) { path.push({ x: last.x, t: ev.timeStamp }); latest.current.slide.to(-dx / col()); return; }
      if (!touch) { if (Math.hypot(dx, dy) > DND_DRAG_THRESHOLD_PX) go(); return; }
      if (Math.hypot(dx, dy) <= DND_TOUCH_SLOP_PX) return;
      window.clearTimeout(timer);
      if (Math.abs(dx) > Math.abs(dy) * 1.3) { swiping = true; try { els.root.current?.setPointerCapture?.(pid); } catch { /* */ } } else disarm();   // (up or down: the browser scrolls)
    }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== pid) return;
      const was = swiping; swiping = false; disarm(); if (!was) return;
      // (as fast as it was over the last tenth of a second, and from where it left the glass: what came between may never have been heard of)
      const x = ev.clientX, t = ev.timeStamp, from = path.filter((s) => t - s.t >= 100).pop() ?? path[0];
      guardClick(); latest.current.slide.to((x0 - x) / col()); latest.current.slide.rest(((from.x - x) / Math.max(16, t - from.t)) * 1000 / col());
    }
    function gone(ev: PointerEvent) { if (ev.pointerId === pid) disarm(); }
    function noMenu(ev: Event) { if (touch && ev.cancelable) { ev.preventDefault(); ev.stopPropagation(); } }
    c.disarm?.(); c.disarm = disarm;
    window.addEventListener("pointermove", move, true); window.addEventListener("pointerup", up, true); window.addEventListener("pointercancel", gone, true); window.addEventListener("contextmenu", noMenu, true);
    if (touch) timer = window.setTimeout(() => (make() ? go() : undefined), DND_LONG_PRESS_MS);
  }, [begin, els, finish, placeAt]);

  /** a press let go where it began (or Enter on a block) */
  const onClick = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    const t = e.target as Element, { p } = latest.current, c = now.current, down = c.downOn; c.downOn = null;
    const el = t.closest<HTMLElement>("[data-block]");
    if (el) { const id = el.dataset.block!; if (id === "draft") { if (!c.touch && !p.narrow) toTitle(); } else if (id) p.onSelect(id, { add: e.shiftKey || e.metaKey, at: el.getBoundingClientRect() }); return; }
    if (down === "block" || t.closest("button, a")) return;
    const inHours = els.canvas.current?.contains(t), inRow = els.bars.current?.contains(t);
    if (!inHours && !inRow) return;
    if (p.selected.size || p.blocks.some((b) => b.kind === "draft")) { p.onSelect(null); return; }
    // (a finger holds to make something: a tap on nothing is how people stop a scroll)
    if (p.readOnly || c.touch) return;
    const spot = pressSpot(placeAt(e.clientX, e.clientY, inRow ? "row" : "hours"), latest.current.slide.hour(), p.prefs.length);
    p.onDraw(spot, rectOf(spot));
  }, [els, placeAt, rectOf]);
  const onContextMenu = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-block]"), { p } = latest.current;
    if (!el?.dataset.block || el.dataset.block === "draft" || el.dataset.kind === "offer") return;
    e.preventDefault();
    if (!now.current.touch) p.onMenu(el.dataset.block, { x: e.clientX, y: e.clientY });
  }, []);

  // a finger that holds something must not scroll the page; the browser decides that when the finger lands, so this is always there
  useEffect(() => {
    const el = els.root.current; if (!el) return;
    const keep = (e: TouchEvent) => { if (now.current.drag?.touch && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", keep, { passive: false });
    return () => { el.removeEventListener("touchmove", keep); now.current.disarm?.(); finish(false); };
  }, [els, finish]);
  /** Somebody else changed what's in the air: it stays under the pointer and goes on from where it is now, so that it lands where it's shown. Gone, there's nothing to let go. */
  const renew = useCallback((before: Block[]) => {
    const d = now.current.drag, a = d?.act; if (!d || !a || a.how === "draw") return;
    const { p, say, onLift } = latest.current, { zone, days } = p, was = a.main;
    // (days away it's only out of what the page has)
    const of = (b: Block): Block[] => { const it = stillHere(b, p.blocks, before), on = blockDays(b, zone); return it ? [it] : on.last < days[0] || on.first > days[days.length - 1] ? [b] : []; };
    const [it] = of(was);
    if (!it || it.allDay !== was.allDay || isBar(it) !== isBar(was)) { finish(false, true); say(it ? `${nameOf(it)} was changed somewhere else.` : `${nameOf(was)} isn't here any more.`); return; }
    const renamed = it.id !== was.id; a.main = it;
    if (a.how === "pull") { if (renamed) onLift(new Set([it.id])); return; }
    a.blocks = a.blocks.flatMap(of); if (renamed) onLift(new Set(a.blocks.map((b) => b.id)));
    a.grab = { day: addDays(a.grab.day, daysFrom(dayAt(was.start, zone), dayAt(it.start, zone))), minute: a.grab.minute == null ? null : a.grab.minute + minuteAt(it.start, zone) - minuteAt(was.start, zone) };
  }, [finish]);
  // the days under the pointer have changed, or what's on them
  const seen = useRef(p.blocks);
  useLayoutEffect(() => { const before = seen.current; seen.current = p.blocks; renew(before); update(); }, [p.blocks, p.days, renew, update]);
  return { onPointerDown, onClick, onContextMenu, placeAt, rectOf };
}

export const blockRect = (root: HTMLElement | null, id: string): DOMRect | undefined => blockEl(root, id)?.getBoundingClientRect();
export const blockEl = (root: HTMLElement | null, id: string): HTMLElement | undefined => [...(root?.querySelectorAll<HTMLElement>("[data-block]") ?? [])].find((x) => x.dataset.block === id);

/** the title of what's being made, with the cursor where it was left */
export const toTitle = () => document.querySelector<HTMLElement>(".kcp-title")?.focus({ preventScroll: true });
/** the day of the small month that it would go to */
const light = (day: Drag["off"], on: boolean) => { if (day instanceof HTMLElement) day.toggleAttribute("data-over", on); };

/** the click that a browser sends after letting go must not open what's under it. held: it hasn't been let go yet */
export function guardClick(held = false): void {
  const stop = (e: MouseEvent) => { off(); e.preventDefault(); e.stopPropagation(); }, soon = () => { window.setTimeout(off, 0); }, pressed = (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") off(); };
  const off = () => { window.removeEventListener("click", stop, true); window.removeEventListener("pointerdown", off, true); window.removeEventListener("pointerup", soon, true); window.removeEventListener("pointercancel", soon, true); window.removeEventListener("keydown", pressed, true); };
  window.addEventListener("click", stop, true); window.addEventListener("pointerdown", off, true);
  // (given up with the button still down, it waits for the button; a key that presses something isn't that click)
  if (held) { window.addEventListener("pointerup", soon, true); window.addEventListener("pointercancel", soon, true); window.addEventListener("keydown", pressed, true); } else soon();
}
