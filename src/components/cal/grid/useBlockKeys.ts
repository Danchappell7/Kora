/* ============================================================
   KANBO — Calendar: the grid without a pointer. Tab comes to one
   block; the arrows go on from there by time and by day. Enter opens,
   Space ticks a task off. With Shift the arrows carry the block a
   quarter of an hour or a day; with Alt, up and down make it shorter
   or longer. Nothing is sent until the keys rest for a moment, so ten
   presses are one change, and Esc puts it back.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { addDays, DAY_MIN, dayAt, daysFrom, minuteAt } from "../../../lib/cal/days";
import { isStill, movedBlock, pullSpot, spotBlock, spotOf, stillHere, whenSpoken, type By } from "../../../lib/cal/hit";
import { isBar } from "../../../lib/cal/lanes";
import type { Block, Spot } from "../../../lib/cal/types";
import type { GridProps } from "../parts";
import { nameOf } from "./BlockView";
import { DRAGGING, type Live } from "./live";
import { blockEl } from "./useGestures";

/** where a block is in the order the arrows follow: its column, and its minute (-1: in the row above) */
export interface Stop { id: string; col: number; minute: number }
/** the next one from here, or null at the end */
export function nextStop(stops: Stop[], id: string, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End"): Stop | null {
  const i = stops.findIndex((s) => s.id === id); if (i < 0) return stops[0] ?? null;
  const at = stops[i];
  if (key === "Home") return stops[0]; if (key === "End") return stops[stops.length - 1];
  if (key === "ArrowUp") return stops[i - 1] ?? null; if (key === "ArrowDown") return stops[i + 1] ?? null;
  const by = key === "ArrowLeft" ? -1 : 1, cols = stops.filter((s) => (s.col - at.col) * by > 0).map((s) => s.col);
  if (!cols.length) return null;
  const col = by < 0 ? Math.max(...cols) : Math.min(...cols);
  return stops.filter((s) => s.col === col).reduce((a, b) => (Math.abs(b.minute - at.minute) < Math.abs(a.minute - at.minute) ? b : a));
}
export const KEYS_HELP = "Enter opens it. Shift and the arrow keys move it: up past midnight makes it a whole day, down gives a whole day a time. Alt with up or down makes it shorter or longer. Shift and F10 opens its menu.";
export const KEYS_HELP_MONTH = "Enter opens it. Shift and the arrow keys move it by a day or a week. Shift and F10 opens its menu.";
export const KEYS_HELP_LIST = "Enter opens it. Shift and F10 opens its menu.";
const REST = 650;
/** up and down by a quarter of an hour. Above midnight is the row for whole days; out of it something comes down to where it was, or to nine */
function upDown(b: Block, by: By, sign: 1 | -1, zone: string): By {
  const start = b.allDay ? 0 : minuteAt(b.start, zone), { days } = by;
  if (b.allDay ? by.minute === undefined : by.minute === null) return sign < 0 ? by : b.allDay ? { days, minutes: 0, minute: 540 } : { days, minutes: -start };
  const now = b.allDay ? by.minute! : start + by.minutes;
  if (sign < 0 && now <= 0) return b.kind === "offer" ? by : b.allDay ? { days, minutes: 0 } : { days, minutes: 0, minute: null };
  const next = Math.min(DAY_MIN - 15, Math.max(0, now + sign * 15));
  return b.allDay ? { days, minutes: 0, minute: next } : { days, minutes: next - start };
}
/** what the keys carry stays in sight: the hours go along (longer: with its end) */
function follow(root: HTMLElement | null, b: Block, zone: string, longer: boolean): void {
  const box = root?.querySelector<HTMLElement>(".kcg-scroll"), c = root?.querySelector(".kcg-canvas")?.getBoundingClientRect(), row = root?.querySelector(".kcg-bars")?.getBoundingClientRect();
  if (!box || !c || !row || isBar(b)) return;
  const px = c.height / DAY_MIN, from = minuteAt(b.start, zone), top = c.top + from * px, end = c.top + Math.min(DAY_MIN, from + (b.end - b.start) / 60_000) * px, lo = row.bottom + 8, hi = box.getBoundingClientRect().bottom - 8;
  if (longer ? end < lo : top < lo) box.scrollTop -= lo - (longer ? end : top); else if (end > hi) box.scrollTop += longer ? end - hi : Math.min(end - hi, top - lo);
}
/** in the row for whole days, when that's scrolled */
export function showBar(el: HTMLElement): void {
  const bar = el.closest<HTMLElement>(".kcb"), box = el.closest<HTMLElement>(".kcg-rowscroll"); if (!bar || !box) return;
  box.scrollTop = Math.min(bar.offsetTop, Math.max(box.scrollTop, bar.offsetTop + bar.offsetHeight + 2 - box.clientHeight));
}
type Held = { main: Block; blocks: Block[]; by: By; spot: Spot | null };

export function useBlockKeys(p: GridProps, root: RefObject<HTMLElement>, stops: Stop[], live: Live, say: (w: string) => void, onLift: (ids: ReadonlySet<string> | null) => void, how: "days" | "month" | "list" = "days") {
  const latest = useRef({ p, stops, say, onLift }); latest.current = { p, stops, say, onLift };
  const [at, setAt] = useState<string | null>(null);
  const held = useRef<Held | null>(null), timer = useRef(0), back = useRef<{ id: string; t: number } | null>(null);

  const drop = useCallback((keep: boolean) => {
    const h = held.current; if (!h) return;
    held.current = null; window.clearTimeout(timer.current); window.removeEventListener("keydown", esc.current, true);
    document.documentElement.removeAttribute(DRAGGING);
    const { p, say, onLift } = latest.current; onLift(null); live.set(null);
    if (!keep) { say(`${nameOf(h.main)} stays where it was.`); return; }
    back.current = { id: h.main.id, t: Date.now() };   // (it's drawn again on another day: the keys stay with it)
    if (h.spot) p.onResize(h.main.id, h.spot); else if (!isStill(h.by)) p.onMove(h.blocks.map((b) => b.id), h.by);
  }, [live]);
  const esc = useRef((e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); drop(false); } });
  useEffect(() => () => { held.current = null; window.clearTimeout(timer.current); window.removeEventListener("keydown", esc.current, true); document.documentElement.removeAttribute(DRAGGING); }, []);

  const carry = useCallback((b: Block, key: string, longer: boolean) => {
    const { p, say, onLift } = latest.current, { zone, prefs } = p;
    if (how === "list" || (how === "month" && longer && !b.allDay)) return;
    if (!b.movable) { say(`${nameOf(b)} can't be moved here.`); return; }
    if (how === "days" && !longer && /^Arrow(Up|Down)$/.test(key) && isBar(b) && !b.allDay) { say(`${nameOf(b)} takes longer than a day: only its days can change here.`); return; }
    let h = held.current;
    if (!h || h.main.id !== b.id || Boolean(h.spot) !== longer) {
      drop(true);
      h = { main: b, blocks: !longer && p.selected.has(b.id) ? p.blocks.filter((x) => x.movable && (x.id === b.id || p.selected.has(x.id))) : [b], by: { days: 0, minutes: 0 }, spot: longer ? spotOf(b, zone) : null };
      held.current = h; onLift(new Set(h.blocks.map((x) => x.id))); window.addEventListener("keydown", esc.current, true); document.documentElement.setAttribute(DRAGGING, "keys");
    }
    const sign = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
    if (longer) {
      const now = spotBlock(b, h.spot!, zone), last = dayAt(Math.max(now.start, now.end - 1), zone);
      if (b.allDay) h.spot = pullSpot(b, "end", { day: addDays(last, sign), minute: null }, zone, 15);
      else { const end = now.end + sign * 15 * 60_000; h.spot = end - now.start < 15 * 60_000 || (b.kind === "task" && dayAt(end - 1, zone) !== dayAt(b.start, zone)) ? h.spot : { ...h.spot!, length: h.spot!.length + sign * 15 }; }
    } else if (key === "ArrowLeft" || key === "ArrowRight") h.by = { ...h.by, days: h.by.days + sign };
    else if (how === "month") h.by = { ...h.by, days: h.by.days + 7 * sign };
    else h.by = upDown(b, h.by, sign, zone);
    const blocks = h.spot ? [spotBlock(b, h.spot, zone)] : h.blocks.map((x) => movedBlock(x, h!.by, zone, prefs.length)), main = h.spot ? blocks[0] : movedBlock(b, h.by, zone, prefs.length);
    live.set({ how: "keys", blocks }); say(whenSpoken(main, zone, prefs.twelve));
    if (how === "month") root.current?.querySelector(`[data-day="${dayAt(main.start, zone)}"]`)?.scrollIntoView?.({ block: "nearest" }); else follow(root.current, main, zone, longer);
    // (carried out of sight: the days come along)
    const day = dayAt(main.start, zone), first = p.days[0], end = p.days[p.days.length - 1];
    if (!h.spot && (day < first || day > end)) { const by = daysFrom(day < first ? first : end, day); drop(true); p.onTravel(by); return; }
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => drop(true), REST);
  }, [drop, how, live, root]);
  // somebody else changed what's held: it goes on from where it is now, as it's sent (by so much). Gone, there's nothing to put down
  const seen = useRef(p.blocks);
  useLayoutEffect(() => {
    const before = seen.current, h = held.current, b = back.current; seen.current = p.blocks;
    const { p: now, say, onLift } = latest.current, of = (x: Block) => stillHere(x, now.blocks, before), put = b && before.find((x) => x.id === b.id);
    if (b && put) b.id = of(put)?.id ?? b.id;
    if (!h) return;
    const it = of(h.main);
    if (!it) { drop(false); say(`${nameOf(h.main)} isn't here any more.`); return; }
    if (it.id !== h.main.id) {
      // (its calendar has answered, and it has another id: it's drawn again, and the keys stay with it)
      h.main = { ...h.main, id: it.id }; h.blocks = h.blocks.flatMap((x) => { const y = of(x); return y ? [{ ...x, id: y.id }] : []; }); onLift(new Set(h.blocks.map((x) => x.id))); setAt(it.id);
      blockEl(root.current, it.id)?.querySelector<HTMLElement>(".kcb-open")?.focus({ preventScroll: true });
    }
    if (h.spot || (it.start === h.main.start && it.end === h.main.end && it.allDay === h.main.allDay)) return;
    if (it.allDay !== h.main.allDay) { drop(false); say(`${nameOf(it)} was changed somewhere else.`); return; }
    h.main = it; h.blocks = h.blocks.flatMap((b) => of(b) ?? []); live.set({ how: "keys", blocks: h.blocks.map((b) => movedBlock(b, h.by, now.zone, now.prefs.length)) });
  }, [drop, live, p.blocks, root]);

  // (what's in the head, which stays, would otherwise scroll the hours back to midnight)
  const go = useCallback((id: string) => { setAt(id); const el = blockEl(root.current, id)?.querySelector<HTMLElement>(".kcb-open"); if (!el) return; el.focus({ preventScroll: !!el.closest(".kcg-head") }); showBar(el); }, [root]);
  /** a key that was held on a block that only opened with it does nothing more */
  const opened = useRef(false);
  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-block]"), { p, stops } = latest.current; if (!el) return;
    const id = el.dataset.block!, b = p.blocks.find((x) => x.id === id); if (!b) return;
    const arrow = e.key.startsWith("Arrow"), plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey, stop = () => { e.preventDefault(); e.stopPropagation(); };
    const first = () => { if (!e.repeat) opened.current = p.onFirst?.(id) ?? false; return opened.current; };   // (another one is open)
    if (arrow && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) { stop(); if (!first()) carry(b, e.key, false); return; }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) { stop(); if (!first()) carry(b, e.key, true); return; }
    if ((arrow || e.key === "Home" || e.key === "End") && plain) { stop(); drop(true); const next = nextStop(stops, id, e.key as Parameters<typeof nextStop>[2]); if (next) go(next.id); return; }
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") { stop(); const r = el.getBoundingClientRect(); if (b.kind !== "draft" && b.kind !== "offer") p.onMenu(id, { x: r.left + Math.min(24, r.width / 2), y: r.bottom }); return; }
    if (e.key === " " && plain && b.kind === "task" && (e.target as Element).classList.contains("kcb-open")) { stop(); if (!e.repeat && !p.readOnly && !b.fixed && !first()) p.onToggleTask(id); }
  }, [carry, drop, go]);
  /** (Firefox presses a button when Space comes up, whatever was said when it went down) */
  const onKeyUp = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Shift" || e.key === "Alt") drop(true);
    if (e.key === " " && (e.target as Element).closest<HTMLElement>("[data-block]")?.dataset.kind === "task" && (e.target as Element).classList.contains("kcb-open")) e.preventDefault();
  }, [drop]);
  const onFocus = useCallback((e: ReactFocusEvent<HTMLElement>) => { const id = (e.target as Element).closest<HTMLElement>("[data-block]")?.dataset.block; if (id) setAt(id); }, []);
  // after a move the block may be drawn in another column: the keys go with it
  useEffect(() => {
    const b = back.current; if (!b) return;
    if (Date.now() - b.t > 3000) { back.current = null; return; }
    const el = blockEl(root.current, b.id);
    // (put in the row for whole days, under "3 more": it opens)
    if (!el) { if (how === "days" && !p.prefs.allDayOpen && p.blocks.some((x) => x.id === b.id && isBar(x))) p.onPrefs({ allDayOpen: true }); return; }
    showBar(el);
    if (document.activeElement === document.body || document.activeElement === null) el.querySelector<HTMLElement>(".kcb-open")?.focus({ preventScroll: true });
    else if (!root.current?.contains(document.activeElement)) back.current = null;
  }, [p.blocks, p.days, p.prefs.allDayOpen, root]); // eslint-disable-line react-hooks/exhaustive-deps
  return { at, onKeyDown, onKeyUp, onFocus };
}
