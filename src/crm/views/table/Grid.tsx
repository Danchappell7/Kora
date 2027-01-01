/* ============================================================
   KANBO CRM tables: the grid itself, written from scratch. Only the
   rows and columns on screen exist in the page; the heading, the name
   column and the calculations stay put while everything else moves.

   One cell is active (it has focus, so screen readers follow), a range
   can stretch from it, and rows are ticked separately. The keyboard
   does all of it: arrows, Shift to stretch, ⌘ to jump, Tab along,
   Enter to edit (or open, on a name), typing to replace, Space to look
   beside the table, Shift+Space to tick, ⌘C ⌘X ⌘V ⌘D ⌘Z, Escape to step
   back out. After Escape, Tab leaves the table as it would any control:
   nothing in a cell is a stop of its own (what's there to press is in the
   row's menu, ⇧F10). beside.ts has the way to what's round the table.
   ============================================================ */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from "react";
import type { Id, Row, Sort, Value } from "../../../../supabase/functions/_shared/crm/types";
import { isNative } from "../../../lib/native";
import { undoLast } from "../../../lib/undoStack";
import { downTo } from "../../../lib/whileAway";
import { Icon } from "../../../components/primitives/Icon";
import type { MenuItem } from "../../contracts";
import { Menu } from "../../kit";
import { colKey, columnDropIndex, columnWindow, clampWidth, layoutColumns, type ColLayout } from "./columns";
import { lineWindow, scrollToShow, type ArrangedGroup, type Line } from "./lines";
import { FOOT, HEAD, cellAt, gridShape, isSingle, moveCell, placeAt, rectOf, rowLinesIn, tabCell, type Cell, type CellSel, type GridShape, type Move, type Rect } from "./selection";
import { DRAG_START, autoscroll } from "./dragMath";
import { GridRow, GroupRow, HeadCell, NewRow, Progress, Tick, type CellApi, type GridColumn } from "./GridParts";
import { ontoBar } from "./beside";
import { useDragSession } from "./useDragSession";
import { useUnread } from "./useUnread";
import { leftHere, nowhere, useLeaveHere } from "./visit";
import { PHONE } from "../../../lib/breakpoints";

export type { GridColumn };
export interface GridHandle { /** `still`: without bringing the cell into view */ focus(still?: boolean): void; /** makes a record's row the one you're on, and leaves the keyboard where it is */ follow(recordId: Id): void; /** false when there's no line to start one on */ startNew(): boolean; cancel(): void; /** brings a column into view, with the keyboard on its heading; false when it isn't here (yet) */ showColumn(key: string): boolean; /** puts the keyboard on a row, in the first column after the name; false when it isn't here (yet) */ goToRow(id: string): boolean }

export interface GridProps {
  /** what this is, for screen readers: "All people, 1,204 records" */
  label: string;
  /** remembers where you were (scroll and cell) under this name */
  memoryKey: string;
  lines: Line[]; columns: GridColumn[];
  /** the ids of every row in view order, folded groups included */
  order: string[];
  selected: ReadonlySet<string>;
  sorts: Sort[]; filteredKeys: ReadonlySet<string>;
  /** the calculation under each column, in words; null: none chosen */
  footer(column: GridColumn): { name: string; text: string } | null;
  groupCalcs(group: ArrangedGroup): { c: number; text: string; name: string }[];
  groupPills: boolean;
  canTick: boolean; newLabel: string; peekedId?: Id | null;
  slugOf(row: Row): string;
  /** bumps when linked records arrive */
  rev: number;
  loading?: number | null;
  onOpen(row: Row): void; onOpenLinked(id: Id): void; /** `again` when it's asked with a key: if it's open already, that's the way into it */ onPeek(row: Row, again?: boolean): void;
  onTick(id: string, shift: boolean): void; onTickMany(ids: string[], on: boolean): void; onTickAll(): void; onClearTicks(): void;
  onCell(row: Row, column: GridColumn, value: Value | null): void;
  /** the active row changed (null: none). `gone`: only because the one before it went, not because anyone moved */
  onActiveRow(id: string | null, row: Row | null, gone: boolean): void;
  onCopy(shape: GridShape, rect: Rect): { text: string; html: string } | null;
  onPaste(shape: GridShape, rect: Rect, text: string): Promise<Rect | null>;
  onClear(shape: GridShape, rect: Rect, verb?: string): void;
  onFill(shape: GridShape, rect: Rect, to: number): void;
  /** the row a cell's value is kept on: this one, or the linked record it shows. Null when it can't be changed from here */
  target(row: Row, column: GridColumn): Row | null;
  onReadOnly(column: GridColumn, row: Row): void;
  /** what was typed doesn't suit the column, and you've clicked away from it */
  onUnread(column: GridColumn, text: string): void;
  /** open comments by record id; clicking the count opens them */
  comments?: Readonly<Record<string, number>>; onComments(row: Row): void;
  onToggleGroup(key: string): void;
  onMoveColumn(key: string, to: number): void; onResizeColumn(key: string, width: number): void; onFitColumn(key: string): void; onRelabel(key: string, label: string): void;
  headMenu(column: GridColumn, index: number, actions: { relabel(): void; insert(side: "left" | "right"): void }): MenuItem[];
  calcMenu(column: GridColumn): MenuItem[];
  groupMenu(group: ArrangedGroup): MenuItem[];
  rowMenu(row: Row, column: GridColumn, actions: { edit(): void; copy(): void; /** the cell itself, for something that opens from it */ cell(): HTMLElement | null }): MenuItem[];
  /** the picker for a new column, opened from a heading or the + at the end */
  columnPicker(anchor: { current: HTMLElement | null }, at: { key: string; side: "left" | "right" } | null, close: () => void): ReactNode;
  newForm(group: string | undefined, close: (refocus: boolean) => void): ReactNode;
}

const memory = new Map<string, { top: number; left: number; sel: CellSel | null; /** which line and column that was */ cell: Cell }>();

/** In the app, as Kanbo goes out of sight: where the table that's open was, for when the phone has shut Kanbo meanwhile. It goes with what's
 *  kept for the "tab" (lib/whileAway.ts), and with the CRM's own when somebody signs out (lib/crmLocal.ts). */
const PLACE = "kanbo-crm-table:";
const takePlace = (key: string): [top: number, left: number] | null => {
  if (!isNative()) return null;
  try { const was = JSON.parse(sessionStorage.getItem(PLACE + key) ?? "null") as [number, number] | null; sessionStorage.removeItem(PLACE + key); return was; } catch { return null; }
};

/** Row height and gutter: 36px with a mouse (30 when compact), 44 for a finger. */
function useMetrics(): { rowH: number; gutter: number; touch: boolean } {
  const read = () => {
    const mm = (q: string) => typeof window.matchMedia === "function" && !!window.matchMedia(q)?.matches;
    const touch = mm("(pointer: coarse)") || mm(PHONE);
    return { touch, rowH: touch ? 44 : document.documentElement.dataset.density === "compact" ? 30 : 36, gutter: touch ? 40 : 44 };
  };
  const [m, setM] = useState(read);
  useEffect(() => {
    const on = () => setM((c) => { const n = read(); return n.rowH === c.rowH && n.touch === c.touch ? c : n; });
    window.addEventListener("resize", on);
    const mo = typeof MutationObserver === "function" ? new MutationObserver(on) : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
    return () => { window.removeEventListener("resize", on); mo?.disconnect(); };
  }, []);
  return m;
}

type MenuState = { kind: "head" | "calc" | "row"; c: number; row?: Row } | { kind: "group"; key: string } | { kind: "column"; at: { key: string; side: "left" | "right" } | null } | null;

export const Grid = forwardRef<GridHandle, GridProps>(function Grid(p, handle) {
  const { lines, columns, order, selected, rev } = p;
  const { rowH, gutter, touch } = useMetrics();
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const vw = size.w || 1200, vh = size.h || 800;                        // (0 before layout, and in tests)
  const STEP = 160;
  const [at, setAt] = useState({ line: 0, step: 0 });
  const [scrolled, setScrolled] = useState(false);
  const [resizing, setResizing] = useState<{ key: string; width: number } | null>(null);
  const [sel, setSel] = useState<CellSel | null>(() => memory.get(p.memoryKey)?.sel ?? null);
  const [edit, setEdit] = useState<{ line: string; col: string; text?: string } | null>(null);
  const [fillTo, setFillTo] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [relabel, setRelabel] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ key: string; to: number; x: number } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const point = useRef<HTMLSpanElement>(null);
  const press = useDragSession();
  const going = useRef<object | null>(null), wantFocus = useRef(false), leaving = useRef(false), suppressClick = useRef(false), tapEdits = useRef<string | null>(null);

  const layout: ColLayout = useMemo(
    () => layoutColumns(columns.map((c) => ({ key: c.key, width: resizing?.key === c.key ? resizing.width : c.width })), gutter, vw),
    [columns, resizing, gutter, vw]);
  const shape = useMemo(() => gridShape(lines, columns.map((c) => c.key)), [lines, columns]);
  const n = lines.length;

  /* ---- the active cell. If its row or column has gone, the nearest thing takes over ---- */
  const lastCell = useRef<Cell>(memory.get(p.memoryKey)?.cell ?? { r: 0, c: 0 });
  let active = cellAt(shape, sel?.focus);
  const gone = !active && !!sel;
  if (!active && sel && n) active = { r: Math.max(0, Math.min(lastCell.current.r, n - 1)), c: Math.min(lastCell.current.c, columns.length - 1) };
  if (active && !gone) lastCell.current = active;
  const activeR = active?.r ?? -2, activeC = active?.c ?? -1;
  const rect = active ? rectOf(shape, sel) ?? { r0: active.r, r1: active.r, c0: active.c, c1: active.c } : null;
  const activeLine = active && active.r >= 0 && active.r < n ? lines[active.r] : null;
  const activeRowId = activeLine?.kind === "row" ? activeLine.id : null;
  const firstRow = useMemo(() => { const i = lines.findIndex((l) => l.kind === "row"); return i < 0 ? (n ? 0 : -1) : i; }, [lines, n]);
  const tab: Cell = active ?? { r: firstRow, c: 0 };

  const latest = useRef({ p, shape, layout, active, rect, sel, edit, n, rowH, gutter });
  latest.current = { p, shape, layout, active, rect, sel, edit, n, rowH, gutter };

  const { onActiveRow } = p;
  const rowOfActive = activeLine?.kind === "row" ? activeLine.row : null;
  useEffect(() => { onActiveRow(activeRowId, rowOfActive, gone); }, [activeRowId, rowOfActive, gone, onActiveRow]);

  /* ---- what's on screen ---- */
  const [from, to] = lineWindow(n, rowH, at.line * rowH, vh, touch ? 14 : 10);
  const [cFrom, cTo] = columnWindow(layout, at.step * STEP, vw + STEP, 80);
  const readScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const line = Math.floor(el.scrollTop / latest.current.rowH), step = Math.floor(Math.max(0, el.scrollLeft) / STEP);
    setAt((c) => (c.line === line && c.step === step ? c : { line, step }));
    setScrolled(el.scrollLeft > 0);
    memory.set(latest.current.p.memoryKey, { top: el.scrollTop, left: el.scrollLeft, sel: latest.current.sel, cell: lastCell.current });
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setSize((c) => (c.w === el.clientWidth && c.h === el.clientHeight ? c : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const was = memory.get(p.memoryKey);
    if (was) { el.scrollTop = was.top; el.scrollLeft = was.left; }
    if (was?.sel && leftHere(p.memoryKey)) back.current = was;
    // (the rows come in a few at a time: it goes on down until it's there, or they touch it)
    const kept = was ? null : takePlace(p.memoryKey);
    let to = kept?.[0] ?? 0;
    if (kept) el.scrollLeft = kept[1];
    const there = to > 0 ? downTo(el, to, () => true, () => { to = 0; }) : undefined;
    const keep = () => { if (document.visibilityState === "hidden") try { sessionStorage.setItem(PLACE + latest.current.p.memoryKey, JSON.stringify([to || el.scrollTop, el.scrollLeft])); } catch { /* full, or blocked */ } };
    if (isNative()) document.addEventListener("visibilitychange", keep);
    readScroll();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); there?.(); document.removeEventListener("visibilitychange", keep); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { const el = scroller.current; memory.set(p.memoryKey, { top: el?.scrollTop ?? 0, left: el?.scrollLeft ?? 0, sel, cell: lastCell.current }); }, [sel, p.memoryKey]);
  useLeaveHere(p.memoryKey, true);
  // back from a record: the keyboard carries on from the cell it was on, once that's here (a long search is read a little at a time)
  const back = useRef<{ top: number } | null>(null);
  useLayoutEffect(() => {
    const was = back.current;
    if (!was || (gone && p.loading != null)) return;
    back.current = null;
    if (nowhere()) { scroller.current!.scrollTop = was.top; wantFocus.current = true; }
  });

  const reveal = useCallback((c: Cell) => {
    const el = scroller.current, { layout: l, rowH: h, n: count } = latest.current;
    if (!el) return;
    const w = el.clientWidth || 1200, hgt = el.clientHeight || 800;
    if (c.r >= 0 && c.r < count) {
      const top = scrollToShow(el.scrollTop, hgt, h + c.r * h, h + (c.r + 1) * h, h, h);
      if (top !== el.scrollTop) el.scrollTop = top;
    }
    const box = l.boxes[c.c];
    if (box && c.c > 0) {
      const left = scrollToShow(el.scrollLeft, w, box.x, box.x + box.w, l.pinned, 0);
      if (left !== el.scrollLeft) el.scrollLeft = left;
    }
    readScroll();
  }, [readScroll]);

  const put = useCallback((next: SetStateAction<CellSel | null>) => { going.current = null; setSel(next); }, []);
  /** Makes a cell active (and brings it into view); `extend` stretches the range instead. */
  const goTo = useCallback((c: Cell, opts: { extend?: boolean; focus?: boolean; show?: boolean } = {}) => {
    const { shape: g, sel: s, active: a } = latest.current;
    const place = placeAt(g, c);
    setSel({ anchor: opts.extend ? (s?.anchor && cellAt(g, s.anchor) ? s.anchor : a ? placeAt(g, a) : place) : place, focus: place });
    going.current = place;
    leaving.current = false;
    if (opts.focus !== false) wantFocus.current = true;
    if (opts.show !== false) reveal(c);
  }, [reveal]);

  const elOf = (c: Cell): HTMLElement | null => {
    const el = scroller.current;
    return el?.querySelector<HTMLElement>(`[data-r="${c.r}"][data-c="${c.c}"]`) ?? el?.querySelector<HTMLElement>(`[data-r="${c.r}"]`) ?? null;
  };
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (going.current && sel?.focus !== going.current) return;                  // drawn before the move has landed: focus would go to the old cell
    going.current = null;
    if (hadFocus.current && document.activeElement === document.body) wantFocus.current = true;      // the cell it was in has gone (its row was deleted)
    if (!wantFocus.current || edit || draft) return;
    const c = latest.current.active;
    const el = c && elOf(c);
    if (!el) return;
    wantFocus.current = false;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
  });

  /* ---- editing ---- */
  const ended = useRef(true);                                                  // has the editor said save or cancel yet?
  const startEdit = useCallback((c: Cell, text?: string): boolean => {
    const { shape: g, p: q } = latest.current;
    const line = g.lines[c.r], column = q.columns[c.c];
    if (!line || line.kind !== "row" || !column) return false;
    const to = column.editable && column.attr ? q.target(line.row, column) : null;
    if (!to || !column.attr) { q.onReadOnly(column, line.row); return false; }
    if (column.attr.type === "checkbox") {
      const v = (column.attr.listId ? to.entry?.values : to.record.values)?.[column.attr.id];
      q.onCell(line.row, column, v !== true);
      return true;
    }
    goTo(c, { focus: false });
    ended.current = false;
    setEdit({ line: line.key, col: column.key, text });
    return true;
  }, [goTo]);
  const endEdit = useCallback((refocus: boolean) => {
    ended.current = true;
    // focus comes back to the cell, unless a click has already taken it somewhere else
    const inside = document.activeElement === document.body || !!(document.activeElement as HTMLElement | null)?.closest?.("[data-kct-editor],[data-kpop]");
    setEdit(null);
    if (refocus || inside) wantFocus.current = true;
  }, []);

  const openMenu = useCallback((m: Exclude<MenuState, null>, el: HTMLElement | null) => { anchor.current = el; setMenu(m); }, []);
  const closeMenu = useCallback(() => setMenu((m) => { if (m?.kind === "row" || m?.kind === "group") wantFocus.current = true; return null; }), []);

  const startNew = useCallback((key: string) => { const i = latest.current.shape.index.get(key); if (i != null) { goTo({ r: i, c: 0 }, { focus: false }); setDraft(key); } }, [goTo]);
  // the line for the next one moves down as rows are added: keep it in sight
  useLayoutEffect(() => { const i = draft ? latest.current.shape.index.get(draft) : undefined; if (i != null) reveal({ r: i, c: 0 }); }, [draft, n, reveal]);
  const closeNew = useCallback((refocus: boolean) => { setDraft(null); if (refocus) wantFocus.current = true; }, []);

  useImperativeHandle(handle, () => ({
    focus: (still) => { const { active: a } = latest.current; goTo(a ?? { r: Math.max(0, firstRow), c: 0 }, { show: !still }); },
    follow: (id) => { const { shape: g, active: a } = latest.current, r = g.lines.findIndex((l) => l.kind === "row" && l.row.record.id === id); if (r >= 0) goTo({ r, c: a?.c ?? 0 }, { focus: false }); },
    startNew: () => { const l = latest.current.shape.lines.find((x) => x.kind === "new"); if (l) startNew(l.key); return !!l; },
    showColumn: (key) => { const c = latest.current.p.columns.findIndex((x) => x.key === key); if (c < 0) return false; goTo({ r: -1, c }); return true; },
    goToRow: (id) => { const { shape: g, p: q } = latest.current, r = g.lines.findIndex((l) => l.kind === "row" && l.id === id); if (r < 0) return false; const c = q.columns.findIndex((x, i) => i > 0 && x.editable); goTo({ r, c: Math.max(0, c) }); return true; },
    cancel: () => { setEdit(null); setDraft(null); setMenu(null); },
  }), [goTo, startNew, firstRow]);

  /* ---- what a row can ask for: one object, always the newest handlers ---- */
  const api = useMemo<CellApi>(() => ({
    slugOf: (row) => latest.current.p.slugOf(row),
    open: (id) => latest.current.p.onOpenLinked(id),
    // the row you look at is the row you're on, so the arrows carry on from there
    peek: (row) => { const r = latest.current.shape.lines.findIndex((l) => l.kind === "row" && l.row === row); if (r >= 0) goTo({ r, c: 0 }, { show: false }); latest.current.p.onPeek(row); },
    tick: (id, shift) => { const r = latest.current.shape.lines.findIndex((l) => l.kind === "row" && l.id === id); if (r >= 0) goTo({ r, c: 0 }, { show: false }); latest.current.p.onTick(id, shift); },
    comments: (row) => { const r = latest.current.shape.lines.findIndex((l) => l.kind === "row" && l.row === row); if (r >= 0) goTo({ r, c: 0 }, { show: false }); latest.current.p.onComments(row); },
    commit: (row, column, value, move) => {
      latest.current.p.onCell(row, column, value);
      endEdit(!!move);
      const { active: a, shape: g } = latest.current;
      if (!move || !a) return;
      if (move === "down") {
        let r = a.r + 1;
        while (r < g.lines.length && g.lines[r].kind !== "row") r++;
        goTo({ r: r < g.lines.length ? r : a.r, c: a.c });
      } else { const t = tabCell(g, a, move === "left"); if (t) goTo(t); }
    },
    cancelEdit: () => endEdit(true),
    toggleGroup: (key) => latest.current.p.onToggleGroup(key),
    tickGroup: (g) => { const ids = g.rows.map((r) => r.entry?.id ?? r.record.id), q = latest.current.p; q.onTickMany(ids, !ids.every((id) => q.selected.has(id))); },
    groupMenu: (key, el) => { const r = latest.current.shape.index.get(key); if (r != null) goTo({ r, c: 0 }, { show: false, focus: false }); openMenu({ kind: "group", key }, el); },
    startNew,
    startFill: (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const from = latest.current.rect, { clientX: x0, clientY: y0, shiftKey: extend } = e;
      if (!from) return;
      let to = from.r1, started = false;
      press(e, {
        tick: (x, y) => started && scrollEdges(x, y, true),
        move: (x, y) => {
          if (!started && Math.hypot(x - x0, y - y0) < DRAG_START) return;
          started = true;
          const c = cellFrom(x, y); to = c ? Math.max(0, Math.min(c.r, latest.current.n - 1)) : to; setFillTo(to);
        },
        end: (cancelled) => { setFillTo(null); wantFocus.current = true;
          const g = latest.current.shape;
          if (!started && !cancelled) {
            // the corner reaches over the cells beside it, so they'd miss a press there: one that went nowhere is theirs
            const c = cellFrom(x0, y0);
            if (!c || (c.r <= from.r1 && c.c <= from.c1) || g.lines[c.r]?.kind !== "row") return;
            suppressClick.current = true; window.setTimeout(() => { suppressClick.current = false; }, 0);
            goTo(c, { extend, show: false });
            return;
          }
          if (cancelled || (to <= from.r1 && to >= from.r0)) return;
          latest.current.p.onFill(g, from, to);
          put({ anchor: placeAt(g, { r: Math.min(from.r0, to), c: from.c0 }), focus: placeAt(g, { r: Math.max(from.r1, to), c: from.c1 }) }); },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [endEdit, goTo, startNew, press]);

  /* ---- the pointer ---- */
  function cellFrom(x: number, y: number): Cell | null {
    const el = scroller.current, { layout: l, rowH: h, n: count } = latest.current;
    if (!el) return null;
    const box = el.getBoundingClientRect(), px = x - box.left, py = y - box.top;
    const r = Math.max(0, Math.min(count - 1, Math.floor((py - h + el.scrollTop) / h)));
    if (px < l.pinned) return { r, c: 0 };
    const cx = px + el.scrollLeft;
    let c = 1;
    while (c < l.boxes.length - 1 && cx >= l.boxes[c].x + l.boxes[c].w) c++;
    return { r, c: Math.min(c, l.boxes.length - 1) };
  }
  function scrollEdges(x: number, y: number, vertical = true, horizontal = false): boolean {
    const el = scroller.current, { layout: l, rowH: h } = latest.current;
    if (!el) return false;
    const box = el.getBoundingClientRect(), t = el.scrollTop, s = el.scrollLeft;
    if (vertical) el.scrollTop += autoscroll(y, box.top + h, box.bottom - h);
    if (horizontal) el.scrollLeft += autoscroll(x, box.left + Math.min(l.pinned, box.width / 2), box.right);
    return el.scrollTop !== t || el.scrollLeft !== s;
  }
  const targetCell = (t: EventTarget | null): Cell | null => {
    const el = (t as HTMLElement | null)?.closest?.<HTMLElement>("[data-r][data-c]");
    return el && scroller.current?.contains(el) ? { r: Number(el.dataset.r), c: Number(el.dataset.c) } : null;
  };
  useUnread(!!edit, ended, (text) => { const column = columns.find((x) => x.key === edit?.col); setEdit(null); if (column) p.onUnread(column, text); });
  const onBodyPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    tapEdits.current = null;
    if (e.button !== 0 || !scroller.current?.contains(t) || t.closest("[data-kct-editor],[data-kct-nocell]")) return;
    const c = targetCell(t);
    if (!c || lines[c.r]?.kind !== "row") return;
    if (edit) {                                                                // a press elsewhere saves what was being typed
      const at = document.activeElement as HTMLElement | null;
      if (at?.closest("[data-kct-editor]")) at.blur();
      ended.current = true;
      setEdit(null);
    }
    if (e.shiftKey && active) { e.preventDefault(); goTo(c, { extend: true, show: false }); return; }
    if (e.metaKey || e.ctrlKey) return;                                        // ⌘-click on a name opens a tab
    const again = !edit && active?.r === c.r && active.c === c.c && isSingle(rect) && scroller.current.contains(document.activeElement);
    tapEdits.current = again && !t.closest("a,button") ? `${c.r}:${c.c}` : null;
    if (e.pointerType === "touch") return;                                     // a finger may be about to scroll: the tap itself selects (onBodyClick)
    put({ anchor: placeAt(shape, c), focus: placeAt(shape, c) });
    leaving.current = false;
    wantFocus.current = true;
    let moved = false;
    press(e, {
      tick: (x, y) => moved && scrollEdges(x, y, true, true),
      move: (x, y) => {
        const to = cellFrom(x, y);
        if (!to || (!moved && to.r === c.r && to.c === c.c)) return;
        moved = true; tapEdits.current = null; suppressClick.current = true;
        put((s) => { const place = placeAt(latest.current.shape, to); return s && s.focus.line === place.line && s.focus.col === place.col ? s : { anchor: s?.anchor ?? place, focus: place }; });
      },
      end: () => { if (moved) { wantFocus.current = true; window.setTimeout(() => { suppressClick.current = false; }, 0); } },
    });
  };
  const onBodyClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!scroller.current?.contains(e.target as Node)) return;
    if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); return; }
    const t = e.target as HTMLElement;
    if (t.closest("[data-kct-editor],[data-kct-nocell],a,button")) return;
    const c = targetCell(t);
    if (!c || lines[c.r]?.kind !== "row") return;
    const column = columns[c.c];
    if (column?.attr?.type === "checkbox" && column.editable && !e.shiftKey) {
      // the tick box itself answers to the first click; the rest of the cell selects first, like any other
      const left = (t.closest("[data-r][data-c]") as HTMLElement).getBoundingClientRect().left;
      if (e.clientX - left < 36 || tapEdits.current) startEdit(c);
      else if (active?.r !== c.r || active.c !== c.c) goTo(c, { show: false });
      return;
    }
    if (tapEdits.current === `${c.r}:${c.c}` && c.c > 0) { startEdit(c); return; }
    if (active?.r !== c.r || active.c !== c.c) goTo(c, { show: false });
  };
  const onBodyDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (!scroller.current?.contains(t) || t.closest("[data-kct-editor],[data-kct-nocell],a,button")) return;
    const c = targetCell(t);
    if (c && c.c === 0 && !edit) startEdit(c);
  };
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (!scroller.current?.contains(t) || t.closest("[data-kct-editor]")) return;
    const c = targetCell(t) ?? (t.closest(".kct-group") ? { r: Number(t.closest(".kct-group")!.querySelector<HTMLElement>("[data-r]")?.dataset.r ?? -1), c: 0 } : null);
    const line = c && lines[c.r];
    if (c && line?.kind === "group") { e.preventDefault(); goTo(c, { show: false }); movePoint(e.clientX, e.clientY); openMenu({ kind: "group", key: line.key }, point.current); return; }
    if (!c || !line || line.kind !== "row") return;
    e.preventDefault();
    if (!rect || c.r < rect.r0 || c.r > rect.r1 || c.c < rect.c0 || c.c > rect.c1) goTo(c, { show: false });
    rowMenuAt(e.clientX, e.clientY, c, line.row);
  };
  function movePoint(x: number, y: number) { const dot = point.current; if (dot) { dot.style.left = `${x}px`; dot.style.top = `${y}px`; } }
  function rowMenuAt(x: number, y: number, c: Cell, row: Row) { movePoint(x, y); openMenu({ kind: "row", c: c.c, row }, point.current); }

  /* ---- columns: dragging a heading, dragging its edge ---- */
  const headDrag = (key: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch" || key === "$name") return;
    const x0 = e.clientX;
    let started = false, to = -1;
    const inTable = (x: number) => { const el = scroller.current!; return x - el.getBoundingClientRect().left + el.scrollLeft; };
    press(e, {
      tick: (x, y) => started && scrollEdges(x, y, false, true),
      move: (x) => {
        if (!started && Math.abs(x - x0) < DRAG_START) return;
        started = true; suppressClick.current = true;
        to = columnDropIndex(latest.current.layout, inTable(x));
        setDrag({ key, to, x: x - scroller.current!.getBoundingClientRect().left });
      },
      end: (cancelled) => {
        setDrag(null);
        window.setTimeout(() => { suppressClick.current = false; }, 0);
        if (started && !cancelled && to > 0) latest.current.p.onMoveColumn(key, to);
      },
    });
  };
  const resizeFrom = (column: GridColumn, w0: number) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX;
    let width = w0;
    press(e, {
      move: (x) => { width = clampWidth(w0 + x - x0); setResizing({ key: column.key, width }); },
      end: (cancelled) => { setResizing(null); if (!cancelled && width !== w0) latest.current.p.onResizeColumn(column.key, width); },
    });
  };

  /* ---- the keyboard ---- */
  const page = Math.max(1, Math.floor(vh / rowH) - 3);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.defaultPrevented || e.nativeEvent.isComposing || !scroller.current?.contains(t) || t.closest("[data-kct-editor]")) return;
    const mod = e.metaKey || e.ctrlKey, take = () => { e.preventDefault(); e.stopPropagation(); };
    const cur = active;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "a" && !e.shiftKey) { take(); p.onTickAll(); return; }
      if (k === "z" && !e.shiftKey) { take(); undoLast(); return; }
      if (k === "d" && rect && rect.r0 >= 0) { take(); if (rect.r1 > rect.r0) p.onFill(shape, { ...rect, r1: rowLinesIn(shape, rect)[0] ?? rect.r0 }, Math.min(rect.r1, n - 1)); return; }
    }
    if (!cur) return;
    const line = cur.r >= 0 && cur.r < n ? lines[cur.r] : null, column = columns[cur.c];
    const dirs: Record<string, Move> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", PageUp: "pageup", PageDown: "pagedown", Home: mod ? "top" : "home", End: mod ? "bottom" : "end" };
    const dir = dirs[e.key];
    // on a heading: Alt moves the column, Shift changes its width
    if (cur.r === -1 && (dir === "left" || dir === "right") && (e.altKey || e.shiftKey) && !mod) {
      take();
      const step = dir === "left" ? -1 : 1;
      if (e.altKey) { if (cur.c > 0) p.onMoveColumn(column.key, cur.c + (step < 0 ? -1 : 2)); wantFocus.current = true; }
      else p.onResizeColumn(column.key, clampWidth(layout.boxes[cur.c].w + step * 16));
      return;
    }
    if (dir && !e.altKey) {
      take();
      if (line?.kind === "group" && (dir === "left" || dir === "right") && !mod) { if (line.collapsed === (dir === "right")) p.onToggleGroup(line.group.key); wantFocus.current = true; return; }
      const next = moveCell(shape, cur, dir, { jump: mod, page, within: e.shiftKey });
      goTo(next, { extend: e.shiftKey && cur.r >= 0 && cur.r < n });
      return;
    }
    if (e.key === "Tab" && !mod && !e.altKey) {
      if (leaving.current || !line) return;
      if (!e.shiftKey && selected.size && ontoBar(t)) { take(); return; }
      const next = tabCell(shape, cur, e.shiftKey);
      if (next) { take(); goTo(next); }
      return;
    }
    if (e.key === "Escape") {                                                    // whatever else it puts away, Tab leaves after it
      if (rect && !isSingle(rect)) { take(); goTo(cur, { show: false }); }
      else if (selected.size) { take(); p.onClearTicks(); }
      leaving.current = true;
      return;
    }
    if (e.key === "Enter" && !e.altKey) {
      take();
      if (cur.r === -1) openMenu({ kind: "head", c: cur.c }, elOf(cur));
      else if (cur.r >= n) openMenu({ kind: "calc", c: cur.c }, elOf(cur));
      else if (line?.kind === "group") { p.onToggleGroup(line.group.key); wantFocus.current = true; }
      else if (line?.kind === "new") startNew(line.key);
      else if (line?.kind === "row") { if (cur.c === 0) p.onOpen(line.row); else startEdit(cur); }
      return;
    }
    if (line?.kind === "group" && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { take(); openMenu({ kind: "group", key: line.key }, elOf(cur)); return; }
    if (line?.kind !== "row") {
      if (e.key === " ") { take(); if (line?.kind === "group") { p.onToggleGroup(line.group.key); wantFocus.current = true; } else if (line?.kind === "new") startNew(line.key); else (elOf(cur) as HTMLButtonElement | null)?.click(); }
      return;
    }
    if (e.key === " " && !mod && !e.shiftKey && column?.attr?.type === "checkbox" && column.editable) { take(); startEdit(cur); return; }      // as every other tick box does
    if (e.key === " " && !mod) { take(); if (e.shiftKey) p.onTick(line.id, false); else p.onPeek(line.row, true); return; }
    if (e.key === "F2") { take(); startEdit(cur); return; }
    if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { take(); const b = elOf(cur)?.getBoundingClientRect(); if (b) rowMenuAt(b.left + 16, b.bottom - 4, cur, line.row); return; }
    if ((e.key === "Backspace" || e.key === "Delete") && !mod && rect) { take(); if (rect.c0 > 0 || rect.c1 > 0) p.onClear(shape, { ...rect, c0: Math.max(1, rect.c0) }); return; }
    // typing replaces what's in the cell. Not on a name (letters there are shortcuts for the record), and not where there's nothing to type into
    // (with rows ticked, letters act on them: the shell's shortcuts)
    if (e.key.length === 1 && !mod && !e.altKey && cur.c > 0 && column?.editable && !selected.size) {
      take();
      if (column.attr?.type !== "checkbox") startEdit(cur, e.key);
    }
  };

  /* ---- the clipboard ---- */
  const grids = (t: EventTarget | null) => { const el = t as HTMLElement | null; return !!el && !!scroller.current?.contains(el) && !el.closest("[data-kct-editor],input,textarea"); };
  const copy = (e: ReactClipboardEvent | null): boolean => {
    if (!rect || rect.r0 < 0) return false;
    const out = p.onCopy(shape, rect);
    if (!out) return false;
    if (e) { e.preventDefault(); e.clipboardData.setData("text/plain", out.text); e.clipboardData.setData("text/html", out.html); }
    else void navigator.clipboard?.writeText(out.text).catch(() => {});
    return true;
  };
  const onCopy = (e: ReactClipboardEvent) => { if (grids(e.target)) copy(e); };
  const onCut = (e: ReactClipboardEvent) => { if (grids(e.target) && copy(e) && rect) p.onClear(shape, { ...rect, c0: Math.max(1, rect.c0) }, "Cut"); };
  const onPaste = (e: ReactClipboardEvent) => {
    if (!grids(e.target) || !rect || rect.r0 < 0) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    void p.onPaste(shape, rect, text).then((done) => {
      if (!done) return;
      const g = latest.current.shape;
      if (g.lines[done.r0] && g.lines[done.r1]) put({ anchor: placeAt(g, { r: done.r0, c: done.c0 }), focus: placeAt(g, { r: done.r1, c: done.c1 }) });
    });
  };

  /* ---- drawing ---- */
  const fillRect = fillTo != null && rect ? (fillTo > rect.r1 ? [rect.r1 + 1, fillTo] : fillTo < rect.r0 ? [fillTo, rect.r0 - 1] : null) : null;
  const drawn: number[] = [];
  if (activeR >= 0 && activeR < from) drawn.push(activeR);
  for (let i = from; i < to; i++) drawn.push(i);
  if (activeR >= to && activeR < n) drawn.push(activeR);
  const allTicked = order.length > 0 && selected.size >= order.length && order.every((id) => selected.has(id));
  const single = isSingle(rect);

  const rows = drawn.map((i) => {
    const line = lines[i], top = i * rowH, isTab = tab.r === i;
    if (line.kind === "group") {
      const some = selected.size > 0 ? line.group.rows.filter((r) => selected.has(r.entry?.id ?? r.record.id)).length : 0;
      return <GroupRow key={line.key} line={line} r={i} top={top} h={rowH} layout={layout} from={cFrom} to={cTo} tab={isTab} active={activeR === i} gutter={gutter} pill={p.groupPills} api={api} canTick={p.canTick} partial={p.loading != null}
        calcs={p.groupCalcs(line.group)} ticked={!some ? "none" : some === line.group.rows.length ? "all" : "some"} />;
    }
    if (line.kind === "new") {
      return <NewRow key={line.key} line={line} r={i} top={top} h={rowH} layout={layout} gutter={gutter} label={p.newLabel} tab={isTab} active={activeR === i} open={draft === line.key} api={api} form={p.newForm} onClose={closeNew} />;
    }
    const inRange = !!rect && i >= rect.r0 && i <= rect.r1 && rect.r0 >= 0, filling = !!fillRect && i >= fillRect[0] && i <= fillRect[1];
    const editing = !!edit && edit.line === line.key && activeR === i;
    return (
      <GridRow key={line.key} line={line} r={i} top={top} h={rowH} gutter={gutter} layout={layout} columns={columns} from={cFrom} to={cTo}
        ticked={selected.has(line.id)} active={activeR === i ? activeC : -1} tab={isTab ? tab.c : -1}
        s0={inRange || filling ? rect!.c0 : -1} s1={inRange || filling ? rect!.c1 : -1}
        sTop={filling ? i === fillRect![0] : inRange && !single && i === rect!.r0} sBottom={filling ? i === fillRect![1] : inRange && !single && i === rect!.r1}
        handle={!touch && inRange && i === rect!.r1 && fillTo == null && columns.slice(rect!.c0, rect!.c1 + 1).some((c) => c.editable)} filling={filling}
        editing={editing} editText={editing ? edit.text : undefined} rev={rev} api={api} peeked={!!p.peekedId && p.peekedId === line.row.record.id} comments={p.comments?.[line.row.record.id] ?? 0} />
    );
  });

  const headCell = (c: number, style: { left?: number; width: number }) => {
    const column = columns[c], sortAt = p.sorts.findIndex((s) => colKey(s.col) === column.key);
    return (
      <HeadCell key={column.key} column={column} c={c} style={style} tab={tab.r === -1 && tab.c === c} active={activeR === -1 && activeC === c}
        sort={sortAt < 0 ? null : { dir: p.sorts[sortAt].dir, n: p.sorts.length > 1 ? sortAt + 1 : null }} filtered={p.filteredKeys.has(column.key)}
        open={menu?.kind === "head" && menu.c === c} dragging={drag?.key === column.key} relabelling={relabel === column.key}
        onOpen={(el) => { if (suppressClick.current) return; put({ anchor: { line: HEAD, col: column.key }, focus: { line: HEAD, col: column.key } }); openMenu({ kind: "head", c }, el); }}
        onRelabel={(v) => { setRelabel(null); wantFocus.current = true; if (v != null) p.onRelabel(column.key, v); }}
        onDragStart={headDrag(column.key)} onResizeStart={resizeFrom(column, layout.boxes[c].w)} onFit={() => p.onFitColumn(column.key)} />
    );
  };
  const footCell = (c: number, style: { left?: number; width: number }) => {
    const column = columns[c], f = p.footer(column);
    return (
      <div key={column.key} role="gridcell" aria-colindex={c + 1} className="kct-fcell" style={style}>
        <button type="button" className="kct-fbtn" data-r={n} data-c={c} data-active={(activeR === n && activeC === c) || undefined} data-empty={!f || undefined} tabIndex={tab.r === n && tab.c === c ? 0 : -1} aria-haspopup="menu" aria-expanded={menu?.kind === "calc" && menu.c === c}
          aria-label={f ? `${column.title}: ${f.name} ${f.text}` : `Calculate ${column.title}`}
          onClick={(e) => { put({ anchor: { line: FOOT, col: column.key }, focus: { line: FOOT, col: column.key } }); openMenu({ kind: "calc", c }, e.currentTarget); }}>
          {f ? <><span className="kct-calcname">{f.name}</span><span className="kct-calcval">{f.text}</span></> : <span className="kct-calcadd">Calculate</span>}
        </button>
      </div>
    );
  };
  const cols: number[] = [];
  for (let c = Math.max(1, cFrom); c < cTo; c++) cols.push(c);
  if (activeC > 0 && (activeR === -1 || activeR === n) && !cols.includes(activeC)) cols.push(activeC);
  const width = layout.total + 44;
  const pinnedStyle = { width: layout.pinned };
  const nameW = layout.pinned - gutter;
  const items = menu?.kind === "head" ? p.headMenu(columns[menu.c] ?? columns[0], menu.c, {
    relabel: () => { wantFocus.current = false; setRelabel(columns[menu.c].key); },
    insert: (side) => { const el = anchor.current; window.setTimeout(() => openMenu({ kind: "column", at: { key: columns[menu.c].key, side } }, el?.isConnected ? el : point.current), 0); },
  }) : menu?.kind === "calc" ? p.calcMenu(columns[menu.c] ?? columns[0])
    : menu?.kind === "group" ? lines.flatMap((l) => (l.kind === "group" && l.key === menu.key ? p.groupMenu(l.group) : []))
    : menu?.kind === "row" && menu.row ? p.rowMenu(menu.row, columns[menu.c], { edit: () => { const a = latest.current.active; if (a) window.setTimeout(() => startEdit(a), 0); }, copy: () => copy(null), cell: () => { const a = latest.current.active; return a ? elOf(a) : null; } }) : [];

  return (
    <div className="kct-gridwrap" data-touch={touch || undefined}>
      {p.loading != null && <Progress sofar={p.loading} />}
      <div ref={scroller} className="kct-grid" role="grid" aria-label={p.label} aria-describedby="kct-help" aria-rowcount={n + 2} aria-colcount={columns.length} aria-multiselectable="true" data-scrolled={scrolled || undefined} data-dragging={drag ? "" : undefined} data-resizing={resizing ? "" : undefined}
        style={{ "--kct-h": `${rowH}px` } as React.CSSProperties} onScroll={readScroll} onKeyDown={onKeyDown} onCopy={onCopy} onCut={onCut} onPaste={onPaste}
        onBlur={(e) => { const el = e.target; window.setTimeout(() => { if (el.isConnected && document.activeElement !== el) hadFocus.current = !!scroller.current?.contains(document.activeElement); }, 0); }}
        onFocus={(e) => { if (!scroller.current?.contains(e.target)) return; hadFocus.current = true; if (sel) return; const c = targetCell(e.target); if (c) put({ anchor: placeAt(shape, c), focus: placeAt(shape, c) }); }}>
        <div className="kct-canvas" style={{ width }}>
          <div role="rowgroup" className="kct-head">
            <div role="row" aria-rowindex={1} className="kct-hrow">
              <div className="kct-pin" style={pinnedStyle}>
                <span className="kct-gutter" style={{ width: gutter }} role="presentation">
                  {p.canTick && order.length > 0 && <Tick checked={allTicked} mixed={!allTicked && selected.size > 0} label={allTicked ? "Clear the selection" : "Select every row"} onToggle={p.onTickAll} />}
                </span>
                {columns.length > 0 && headCell(0, { width: nameW })}
              </div>
              {cols.map((c) => headCell(c, { left: layout.boxes[c].x, width: layout.boxes[c].w }))}
              <div className="kct-addcol" style={{ left: layout.total }}>
                <button type="button" className="kct-addbtn" aria-label="Add a column" data-tip="Add a column" onClick={(e) => openMenu({ kind: "column", at: null }, e.currentTarget)}><Icon name="plus" size={14} sw={2} /></button>
              </div>
              {drag && <span className="kct-dropline" aria-hidden="true" style={{ left: drag.to < layout.boxes.length ? layout.boxes[drag.to].x : layout.total, height: Math.min(vh, (n + 2) * rowH) }} />}
            </div>
          </div>
          <div role="rowgroup" className="kct-body" style={{ height: n * rowH }} onDragStart={(e) => e.preventDefault()} onPointerDown={onBodyPointerDown} onClick={onBodyClick} onDoubleClick={onBodyDoubleClick} onContextMenu={onContextMenu}>
            {rows}
          </div>
          <div role="rowgroup" className="kct-foot">
            <div role="row" aria-rowindex={n + 2} className="kct-frow">
              <div className="kct-pin" style={pinnedStyle}>
                <span className="kct-gutter" style={{ width: gutter }} role="presentation" />
                {columns.length > 0 && footCell(0, { width: nameW })}
              </div>
              {cols.map((c) => footCell(c, { left: layout.boxes[c].x, width: layout.boxes[c].w }))}
            </div>
          </div>
        </div>
      </div>
      {drag && <span className="kct-dragtag" aria-hidden="true" style={{ transform: `translateX(${Math.round(drag.x + 10)}px)` }}>{columns.find((c) => c.key === drag.key)?.title}</span>}
      <span ref={point} className="kct-point" aria-hidden="true" />
      {menu && menu.kind !== "column" && (
        <Menu anchorRef={anchor as React.RefObject<HTMLElement>} open onClose={closeMenu} items={items}
          label={menu.kind === "group" ? "Group" : menu.kind === "head" ? `${columns[menu.c]?.title ?? "Column"} column` : menu.kind === "calc" ? `Calculate ${columns[menu.c]?.title ?? ""}` : "Row"} />
      )}
      {menu?.kind === "column" && p.columnPicker(anchor, menu.at, closeMenu)}
      <p className="sr-only" id="kct-help">Arrow keys move between cells. Enter edits a cell or opens a record. Space opens the record beside the table, Space again goes into it, and Escape there comes back. Shift and Space selects a row, and Tab then goes to what you can do with the selected rows. Shift and F10 opens everything you can do with a row. Press Escape, then Tab, to leave the table.</p>
    </div>
  );
});
