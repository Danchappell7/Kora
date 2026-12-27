/* ============================================================
   KANBO CRM boards. Columns are the options of a status or select;
   dropping a card in one sets it. Cards move by mouse, by finger (hold,
   then drag), and by keyboard (Shift and the arrows); several ticked
   cards move together. In a list with no sort, where you drop a card is
   where it stays.
   ============================================================ */
import { forwardRef, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { calculate, columnInfo, formatCalc, resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import type { Attribute, Calc, Id, Row, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { undoLast } from "../../../lib/undoStack";
import { useToast } from "../../../components/Toast";
import { Button } from "../../../components/primitives/kit";
import { mayAddBack, Menu, RecordPicker } from "../../kit";
import { useCoarse } from "../../kit/base";
import { valuesFromText } from "../../kit/RecordPicker";
import type { EvalCtx, MenuItem } from "../../contracts";
import { useOverlays } from "../../shell/overlays";
import { go } from "../../router";
import type { EntryPatch } from "../../data/backend";
import { CardBody, DragGhost, type CardApi } from "./BoardCard";
import { BoardColumnView, type CardFacts, type ColumnProbe } from "./BoardColumnView";
import { boardColumns, cardLines, columnValue, daysSince, isSamePlace, moveGroup, placeEntries, withCarried, type BoardColumn } from "./boardModel";
import { DRAG_START, HOLD_MS, TOUCH_SLOP, autoscroll, dropIndex, stack, stackWindow } from "./dragMath";
import { CALC_LABELS } from "./calcs";
import { colKey, isName } from "./columns";
import { celebrates, isListAttr, stored, Tickets } from "./edits";
import { NewNameForm, Progress, type GridColumn } from "./GridParts";
import { HistoryPop, type HistoryAt } from "./HistoryPop";
import { rowId } from "./lines";
import { rowBehind, valueIn } from "./links";
import { needed, refusesNew, useSaveAsking, useSetValue } from "./missing";
import { unreadText, useUnread } from "./useUnread";
import { toggleAll, toggleRows } from "./selection";
import { STILL_LOADING, gridColumns, plural, startingValues, type Collection } from "./useCollection";
import { ontoBar } from "./beside";
import { putOnce } from "./once";
import { useDragSession } from "./useDragSession";
import { article } from "./TableView";
import { StagePop } from "./StagePop";
import type { ViewDraft } from "./viewDraft";
import { leftHere, nowhere, useLeaveHere } from "./visit";

const AttributeDialog = lazy(() => import("../settings/AttributeDialog").then((m) => ({ default: m.AttributeDialog })));

export interface BoardHandle { /** as TableHandle has them */ focus(still?: boolean): void; follow(recordId: Id): void; startNew(): boolean }
export interface BoardViewProps {
  c: Collection; attr: Attribute; draft: ViewDraft;
  /** every row, and the ones the view leaves, in order */ rows: Row[]; shown: Row[]; ctx: EvalCtx; rev: number;
  /** (as in TableViewProps) */ every: EvalCtx; loading: number | null;
  selected: ReadonlySet<string>; onSelect(next: ReadonlySet<string>): void;
  peekedId: Id | null; onPeek(row: Row, order: Id[], again?: boolean): void;
  rowActions(rows: Row[]): MenuItem[]; onOrder(rows: Row[]): void; onActive(row: Row | null, gone: boolean): void;
  /** open comments by record id, and what a click on the count does */ comments?: Readonly<Record<string, number>>; onComments(row: Row): void;
}
interface Drag { /** the card under the pointer */ grab: string; ids: Set<string>; rows: Row[]; h: number; w: number; over: string | null; index: number }
/** Cards on their way by keyboard: shown in `to` at `index` (counted without them; null: the view decides), and saved once, where they stop.
 *  `level`: the height they set out from, so a short column on the way doesn't bring them down in the next one. */
interface Carry { ids: string[]; from: string; to: string; index: number | null; level: number; /** there, and waiting for what a rule needs first (RuleAsk) */ asking?: true }
/** How long after Shift is let go, and how long with it held, before the walk is over. */
const LET_GO_MS = 900, PAUSE_MS = 2000;

const COL_W = 288, SHUT_W = 44, GAP = 12;
/** where the first column starts on screen: the board has room either side of its columns */
const innerLeft = (board: HTMLElement): number => (board.firstElementChild ?? board).getBoundingClientRect().left;
const nobody: ReadonlySet<string> = new Set();

export const BoardView = forwardRef<BoardHandle, BoardViewProps>(function BoardView(p, ref) {
  const { c, attr, draft, rows, ctx, every, selected, onSelect, rev } = p, partial = p.loading != null;
  const { crm } = c, { config } = draft;
  const overlays = useOverlays(), toast = useToast(), touch = useCoarse();
  /* ---- a value being changed on a card: every card keeps its place until that's saved, whatever the sort and the filter would say ---- */
  const [editing, setEditing] = useState<{ id: string; key: string } | null>(null), [held, setHeld] = useState<string[] | null>(null);
  const shown = useMemo(() => {
    if (!held) return p.shown;
    const now = new Map(rows.map((r) => [rowId(r), r])), kept = new Set(held);
    return [...held.flatMap((id) => now.get(id) ?? []), ...p.shown.filter((r) => !kept.has(rowId(r)))];
  }, [held, rows, p.shown]);
  const saving = useRef(0), editNow = useRef(editing); editNow.current = editing;
  const release = useCallback(() => { if (!saving.current && !editNow.current) setHeld(null); }, []);
  useEffect(() => { if (!editing) release(); }, [editing, release]);
  useEffect(() => { setHeld(null); }, [config.sorts, config.filter]);
  const byId = useMemo(() => new Map(shown.map((r) => [rowId(r), r])), [shown]);
  /* ---- where everything is, and (all) where it is on screen, with a card on its way by keyboard in the column it's passing through ---- */
  const real = useMemo(() => boardColumns(attr, shown, config), [attr, shown, config]);
  const [carry, setCarry] = useState<Carry | null>(null), carrying = useRef<Carry | null>(null);
  const layOut = useCallback((at: Carry | null): BoardColumn[] => {
    if (!at) return real;
    const place = new Map(shown.map((r, i) => [rowId(r), i]));
    return withCarried(real, at.ids.flatMap((id) => byId.get(id) ?? []), at.to, at.index, (r) => place.get(rowId(r))!);
  }, [real, shown, byId]);
  const all = useMemo(() => layOut(carry), [layOut, carry]);
  const [adding, setAdding] = useState<string | null>(null);
  // the column for "nothing set" is only a slim strip while it's empty (somewhere to drop a card), until you add to it
  const cols = useMemo(() => all.filter((k) => !k.hidden).map((k) => (k.key === "" && !k.rows.length ? { ...k, collapsed: adding !== "" } : k)), [all, adding]);
  const hidden = useMemo(() => all.filter((k) => k.hidden), [all]);
  const ordered = !!c.list && !config.sorts.some((s) => columnInfo(s.col, ctx));
  const canMove = c.canEdit(attr), canAdd = (c.list ? c.level : c.recordLevel) >= 2;
  const cardCols = useMemo(() => gridColumns(c, config, ctx).filter((k) => !isName(k.col) && k.key !== attr.id), [c, config, ctx, attr.id]);
  const timed = !!config.timeInStage && attr.type === "status";

  /* ---- what's on each card, worked out once per version of its row ---- */
  const { boardEmpty, boardCompact } = config;
  const facts = useMemo(() => {
    const cache = new WeakMap<Row, CardFacts>();
    return (row: Row): CardFacts => {
      let f = cache.get(row);
      if (!f) {
        f = { lines: cardLines(cardCols, (k) => { const v = resolve(row, k.col, ctx); return !isEmpty(v) && v !== false; }, { boardEmpty, boardCompact }, editing?.id === rowId(row) ? (k) => k.key === editing.key : undefined), days: timed && stored(row, attr) != null ? daysSince(ctx.stageSince?.(row, attr.id) ?? null, ctx.now) : null };
        cache.set(row, f);
      }
      return f;
    };
  }, [cardCols, ctx, timed, attr, boardEmpty, boardCompact, editing]);

  const flat = useMemo(() => cols.flatMap((k) => (k.collapsed ? [] : k.rows)), [cols]);
  const order = useMemo(() => flat.map(rowId), [flat]);
  const { onOrder, onActive } = p;
  useEffect(() => { onOrder(cols.flatMap((k) => k.rows)); }, [cols, onOrder]);

  /* ---- the calculation in each heading: what the view says, else the first money on the cards ---- */
  const calc = useMemo<{ col: { attr: string; via?: string[] }; calc: Calc } | null>(() => {
    if (config.boardCalc !== undefined && (!config.boardCalc || columnInfo(config.boardCalc.col, ctx))) return config.boardCalc;
    const money = cardCols.find((k) => k.info?.type === "currency" && !k.col.via?.length);
    return money ? { col: money.col, calc: "sum" } : null;
  }, [config.boardCalc, cardCols, ctx]);
  const calcOf = useMemo(() => {
    const cache = new Map<string, string | null>(), format = calc ? cardCols.find((k) => k.key === colKey(calc.col))?.format : undefined;
    return (k: BoardColumn): string | null => {
      if (!calc || calc.calc === "none" || !k.rows.length) return null;
      if (!cache.has(k.key)) { const v = calculate(k.rows, calc.col as never, calc.calc, every); cache.set(k.key, partial ? "…" : formatCalc(calc.col as never, calc.calc, v, ctx, format) || null); }
      return cache.get(k.key)!;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calc, ctx, every, cols, cardCols, partial]);

  /* ---- where the columns are ---- */
  const board = useRef<HTMLDivElement>(null), ghost = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, w: 1200 });
  const narrow = view.w < 520, colW = narrow ? Math.min(COL_W, Math.max(240, Math.round(view.w * 0.84))) : COL_W;
  const widths = useMemo(() => cols.map((k) => (k.collapsed ? SHUT_W : colW)), [cols, colW]);
  const lefts = useMemo(() => stack(widths, GAP), [widths]);
  const readBoard = useCallback(() => {
    const el = board.current;
    if (!el) return;
    const left = Math.floor(el.scrollLeft / 100) * 100, w = el.clientWidth || 1200;
    setView((v) => (v.left === left && v.w === w ? v : { left, w }));
  }, []);
  useLayoutEffect(() => {
    readBoard();
    const el = board.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(readBoard);
    ro.observe(el);
    return () => ro.disconnect();
  }, [readBoard]);
  const [cFrom, cTo] = stackWindow(lefts, view.left, view.w, 320);

  // a stage that's just been made comes into view, wherever it went
  const arriving = useRef<string | null>(null);
  useEffect(() => {
    const el = board.current, i = arriving.current ? cols.findIndex((k) => k.key === arriving.current) : -1;
    if (!el || i < 0) return;
    arriving.current = null;
    if (lefts[i] < el.scrollLeft || lefts[i] + widths[i] > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, lefts[i] - GAP * 4);
  }, [cols, lefts, widths]);

  /* ---- focus: one card is the board's tab stop ---- */
  const spot = `board:${c.key}:${attr.id}`, [active, setActive] = useState<string | null>(() => leftHere<string>(spot) ?? null);
  const wantFocus = useRef(false), hadFocus = useRef(false);
  const activeId = active && byId.has(active) ? active : null;
  const activeCol = activeId ? cols.findIndex((k) => k.rows.some((r) => rowId(r) === activeId)) : -1;
  // the card you were on has gone (somebody deleted it, or it's no longer in this view): what's in its place takes over, else the first
  const wasAt = useRef<{ key: string; i: number } | null>(null), fell = useRef<string | null>(null);
  if (activeCol >= 0) wasAt.current = { key: cols[activeCol].key, i: cols[activeCol].rows.findIndex((r) => rowId(r) === activeId) };
  const inItsPlace = active && !activeId ? cols.find((k) => k.key === wasAt.current?.key && !k.collapsed)?.rows : undefined;
  const near = inItsPlace?.[Math.min(wasAt.current!.i, inItsPlace.length - 1)];
  // (a card in a folded column isn't drawn: the strip that opens the column has the keyboard for it, and another card is where Tab stops)
  const shut = activeCol >= 0 && cols[activeCol].collapsed ? cols[activeCol].key : null;
  const tabId = activeId && shut == null ? activeId : near ? rowId(near) : order[0] ?? null;
  const tabCol = tabId === activeId ? activeCol : cols.findIndex((k) => !k.collapsed && k.rows.some((r) => rowId(r) === tabId));
  useEffect(() => {
    if (activeId && activeId !== fell.current) fell.current = null;
    onActive(activeId ? byId.get(activeId) ?? null : null, !!activeId && activeId === fell.current);
  }, [activeId, byId, onActive]);
  useLeaveHere(spot, activeId);
  // back from a record: the keyboard carries on from the card it was on, once that's here (a long search is read a little at a time)
  const back = useRef(active);
  useLayoutEffect(() => {
    if (!back.current || (!activeId && p.loading != null)) return;
    back.current = null;
    if (!activeId || !nowhere()) return;
    wantFocus.current = true; showCol(activeCol);
    board.current?.querySelector(`[data-card="${CSS.escape(activeId)}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
  useLayoutEffect(() => {
    // a card that's redrawn in another column (a move, an undo) or deleted takes the focus with it: put it back
    if (editing) return;
    if (hadFocus.current && document.activeElement === document.body) wantFocus.current = true;
    const id = activeId ?? (hadFocus.current ? tabId : null);
    if (!wantFocus.current || !id) return;
    const el = shut == null ? cardOf(id) : stripOf(shut);
    if (el) { wantFocus.current = false; if (!activeId) fell.current = id; el.focus({ preventScroll: true }); }
  });
  const cardOf = (id: string) => board.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`) ?? null;
  const stripOf = (key: string) => board.current?.querySelector<HTMLElement>(`[data-colkey="${CSS.escape(key)}"] .kct-colshut`) ?? null;
  /** a column comes all the way into view */
  const showCol = useCallback((i: number) => {
    const el = board.current, { lefts: xs, widths: ws } = latest.current;
    if (!el || i < 0) return;
    const pad = innerLeft(el) + el.scrollLeft - el.getBoundingClientRect().left, from = pad + xs[i], to = from + ws[i];
    if (from - GAP < el.scrollLeft) el.scrollLeft = i ? from - GAP : 0;
    else if (to + GAP > el.scrollLeft + el.clientWidth) el.scrollLeft = to + GAP - el.clientWidth;
  }, []);
  const focusCard = useCallback((id: string, still?: boolean) => {
    wantFocus.current = true; setActive(id);
    if (!still) showCol(latest.current.cols.findIndex((k) => k.rows.some((r) => rowId(r) === id)));
    // (the one you're on already: nothing is drawn again, so it's asked for here)
    const el = latest.current.activeId === id ? (latest.current.shut == null ? cardOf(id) : stripOf(latest.current.shut)) : null;
    if (el) { wantFocus.current = false; el.focus({ preventScroll: true }); }
  }, [showCol]);

  /* ---- moving cards ---- */
  const [say, setSay] = useState("");
  const [landed, setLanded] = useState<ReadonlySet<string>>(nobody);
  const landTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(landTimer.current), []);
  /** `with`: the same change with what a rule needed filled in. Resolves false when it wasn't saved. */
  const move = useCallback((rows: Row[], to: BoardColumn, index: number | null, how: "drag" | "touch" | "key" | "menu", filled?: { id: Id; values: Values }[]): Promise<boolean> => {
    const nothing = Promise.resolve(true);
    const value = columnValue(to.key), listAttr = isListAttr(attr);
    const changing = rows.filter((r) => stored(r, attr) !== value);
    if (value == null && attr.required && changing.length) { toast.toast(`${attr.title} can't be empty, so nothing moved.`); return nothing; }
    // a rule needs something first: the card waits where it's going while a small form asks, and both are saved together
    const changes = listAttr || filled ? [] : changing.map((row) => ({ row, values: { [attr.id]: value } }));
    if (needed(changes, crm, crm.evalCtx()).length) {
      const ids = rows.map(rowId), here = latest.current.real.find((k) => k.rows.some((r) => rowId(r) === ids[0]));
      const back = () => { setCarry(null); wantFocus.current = true; };
      setCarry({ ids, from: here?.key ?? "", to: to.key, index, level: 0, asking: true });
      overlays.askDetails({
        title: `Move ${rows.length === 1 ? rows[0].record.name || "it" : plural(rows.length, c.object)} to ${to.title}`, changes,
        onSave: (all) => { back(); const L = latest.current, at = L.real.find((k) => k.key === to.key); return at ? L.move(ids.flatMap((id) => L.byId.get(id) ?? []), at, index, how, all) : Promise.resolve(false); },
        onCancel: () => { back(); setSay(`Put back in ${here?.title ?? "its column"}.`); },
        onStranded: () => latest.current.focusCard(ids[0]),
      });
      return nothing;
    }
    const places = ordered && index != null && rows.every((r) => r.entry) && !isSamePlace(rows, { column: to.rows, index }) ? placeEntries(rows, { column: to.rows, index }) : [];
    if (!changing.length && !places.length) return nothing;
    const entries = new Map<string, EntryPatch>(places.map((pl) => [pl.id!, { ...pl }]));
    if (listAttr) for (const r of changing) { const id = r.entry!.id; entries.set(id, { ...(entries.get(id) ?? { id }), values: { [attr.id]: value } }); }
    const records = listAttr ? [] : [{ objectId: c.object.id, rows: filled ?? changing.map((r) => ({ id: r.record.id, values: { [attr.id]: value } })) }];
    const what = rows.length === 1 ? rows[0].record.name || "it" : plural(rows.length, c.object), message = changing.length ? `Moved ${what} to ${to.title}` : `Moved ${what}`;
    // ⌘Z takes it back from now on, not from when it's saved, and leaves a card that a teammate has moved on since where it is
    const { saved, undo, place } = crm.act.asOne(message, { records, entries: c.list ? [{ listId: c.list.id, rows: [...entries.values()] }] : [] });
    setSay(message);
    setLanded(new Set(rows.map(rowId)));
    window.clearTimeout(landTimer.current);
    landTimer.current = window.setTimeout(() => setLanded(nobody), 400);
    return saved.then((done) => {
      if (done === "undone") return true;
      if (done !== "all") { setSay(`${what} went back. It couldn't be saved.`); return false; }
      if (changing.some((r) => celebrates(attr, stored(r, attr), value))) overlays.celebrate();
      if (rows.length > 1 || how === "touch" || how === "menu") toast.action(message, "Undo", undo, { place });
      return true;
    });
  }, [attr, ordered, crm, c, overlays, toast]);

  /* ---- a walk with Shift and the arrows: one save at the end of it, from the first column to the last. The columns on the way never
     hear of it (nobody's told a deal was won because it went past). It ends when Shift has been let go for a moment, at a pause, and at
     once with anything else: another key, card or button, another window, another page, the tab closing. ---- */
  const walk = useRef(0);
  const settle = useCallback(() => {
    window.clearTimeout(walk.current);
    const at = carrying.current, L = latest.current;
    if (!at) return;
    carrying.current = null; setCarry(null);
    const to = L.real.find((k) => k.key === at.to), rows = at.ids.flatMap((id) => L.byId.get(id) ?? []);
    if (to && rows.length) void L.move(rows, to, at.index, "key");
  }, []);
  const carryTo = (at: Carry, id: string) => {
    carrying.current = at; setCarry(at);
    wantFocus.current = true; setActive(id);
    const next = layOut(at), k = next.find((x) => x.key === at.to);
    showCol(cols.findIndex((x) => x.key === at.to));
    if (k) setSay(at.ids.length > 1 ? `${plural(at.ids.length, c.object)} in ${k.title}` : `${k.rows.findIndex((r) => rowId(r) === id) + 1} of ${k.rows.length} in ${k.title}`);
    window.clearTimeout(walk.current);
    walk.current = window.setTimeout(settle, PAUSE_MS);
  };
  const putBack = () => {
    const from = carrying.current?.from;
    window.clearTimeout(walk.current);
    carrying.current = null; setCarry(null); wantFocus.current = true;
    setSay(`Put back${from != null ? ` in ${real.find((k) => k.key === from)?.title ?? "its column"}` : ""}.`);
  };
  const walking = !!carry && !carry.asking;
  useEffect(() => {
    if (!walking) return;
    const up = (e: KeyboardEvent) => { if (e.key === "Shift") { window.clearTimeout(walk.current); walk.current = window.setTimeout(settle, LET_GO_MS); } };
    const elsewhere = (e: FocusEvent) => { const id = (e.target as Element | null)?.closest?.<HTMLElement>("[data-card]")?.dataset.card; if (!id || !carrying.current?.ids.includes(id)) settle(); };
    const hidden = () => { if (document.visibilityState === "hidden") settle(); };
    window.addEventListener("keyup", up, true); window.addEventListener("pointerdown", settle, true); window.addEventListener("blur", settle);
    // (heard before the store hears it, which then sees to it that what's still being saved outlives the page)
    window.addEventListener("pagehide", settle, true);
    document.addEventListener("focusin", elsewhere); document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keyup", up, true); window.removeEventListener("pointerdown", settle, true); window.removeEventListener("blur", settle);
      window.removeEventListener("pagehide", settle, true);
      document.removeEventListener("focusin", elsewhere); document.removeEventListener("visibilitychange", hidden);
    };
  }, [walking, settle]);
  // another view or another page: the board goes, and what it was carrying is put down first
  useLayoutEffect(() => settle, [settle]);
  // somebody deleted it on the way
  useEffect(() => { if (carry && !carry.ids.some((id) => byId.has(id))) { window.clearTimeout(walk.current); carrying.current = null; setCarry(null); } }, [carry, byId]);

  /* ---- changing a value on a card ---- */
  const setValue = useSetValue(), saveAsking = useSaveAsking();
  const editable = (row: Row) => cardCols.filter((k) => k.editable && !!k.attr && "row" in rowBehind(row, k, ctx));
  const save = (row: Row, k: GridColumn, value: Value | null) => {
    const to = rowBehind(row, k, ctx);
    if ("why" in to || !k.attr) { if ("why" in to) toast.toast(to.why); return; }
    const before = stored(to.row, k.attr), a = k.attr;
    setHeld((h) => h ?? shown.map(rowId));
    saving.current++;
    void setValue(to.row, a.id, value).then((saved) => { if (saved && celebrates(a, before, value)) overlays.celebrate(); }, () => { /* the store has said why, and put it back */ }).finally(() => { saving.current--; release(); });
  };
  const startValue = (id: string, key: string) => {
    const row = byId.get(id), k = cardCols.find((x) => x.key === key);
    if (!row || !k) return;
    const to = rowBehind(row, k, ctx);
    if (!k.editable || !k.attr || "why" in to) { if ("why" in to) toast.toast(to.why); return; }
    setActive(id);
    if (k.attr.type === "checkbox") { save(row, k, valueIn(row, k, ctx) !== true); return; }
    setHeld((h) => h ?? shown.map(rowId));
    ended.current = false;
    setEditing({ id, key });
  };
  const ended = useRef(true);
  useUnread(!!editing, ended, (text) => { const k = cardCols.find((x) => x.key === editing?.key); setEditing(null); if (k) toast.toast(unreadText(text, k.title)); });
  const endValue = (id: string, refocus = true) => {
    ended.current = true;
    setEditing(null); if (refocus) { wantFocus.current = true; setActive(id); } };
  const values = useRef({ save, startValue, endValue, editable, facts });
  values.current = { save, startValue, endValue, editable, facts };
  const [past, setPast] = useState<{ at: HistoryAt; id: string } | null>(null), pastAt = useRef<HTMLElement | null>(null);
  const showPast = (row: Row, id: string, k: Pick<GridColumn, "attr" | "title" | "col" | "linked" | "key">) => {
    const to = rowBehind(row, k, ctx), card = board.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
    if ("why" in to || !k.attr) return;
    pastAt.current = card?.querySelector<HTMLElement>(`[data-line="${CSS.escape(k.key)}"]`) ?? card ?? null;
    setPast({ id, at: { recordId: to.row.record.id, attributeId: k.attr.id, entryId: k.attr.listId ? to.row.entry?.id : null, title: k.title } });
  };


  /* ---- dragging ---- */
  const probes = useRef(new Map<string, () => ColumnProbe | null>());
  const probe = useCallback((key: string, fn: (() => ColumnProbe | null) | null) => { if (fn) probes.current.set(key, fn); else probes.current.delete(key); }, []);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [colDrag, setColDrag] = useState<{ key: string; to: number } | null>(null);
  const dragging = useRef(false), suppress = useRef(false), holdTimer = useRef(0);
  const ghostAt = useRef("");
  const press = useDragSession();
  const latest = useRef({ cols, lefts, widths, selected, order, byId, move, ordered, canMove, all, real, focusCard, activeId, tabId, shut, flat });
  latest.current = { cols, lefts, widths, selected, order, byId, move, ordered, canMove, all, real, focusCard, activeId, tabId, shut, flat };

  // a finger that's dragging a card never scrolls the page: browsers only ask a listener that was there from the start
  useEffect(() => {
    const el = board.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (dragging.current && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", block, { passive: false });
    return () => { el.removeEventListener("touchmove", block); window.clearTimeout(holdTimer.current); };
  }, []);

  const columnAt = (x: number): number => {
    const el = board.current!, { lefts: xs, cols: ks } = latest.current;
    const cx = x - innerLeft(el);
    for (let i = 0; i < ks.length; i++) if (cx < xs[i + 1] - GAP / 2) return i;
    return ks.length - 1;
  };
  const beginDrag = (e: { pointerId: number; clientX: number; clientY: number; pointerType: string }, id: string, card: HTMLElement) => {
    const L = latest.current, row = L.byId.get(id);
    if (!row) return;
    const rows = L.selected.has(id) ? L.order.filter((x) => L.selected.has(x)).map((x) => L.byId.get(x)!).filter(Boolean) : [row];
    // the one that was grabbed goes on top
    const box = card.getBoundingClientRect(), dx = e.clientX - box.left, dy = e.clientY - box.top;
    const touch = e.pointerType === "touch";
    const x0 = e.clientX, y0 = e.clientY;
    let started = false, over: string | null = null, index = 0;
    const lift = () => {
      started = true; dragging.current = true; suppress.current = true;
      document.documentElement.classList.add("kct-dragging");
      if (touch) navigator.vibrate?.(8);
      ghostAt.current = `translate(${Math.round(box.left)}px, ${Math.round(box.top)}px)`;
      setDrag({ grab: id, ids: new Set(rows.map(rowId)), rows, h: box.height, w: box.width, over: null, index: 0 });
    };
    if (touch) lift();
    press(e, {
      tick: (x, y) => {
        const el = board.current;
        if (!started || !el) return false;
        const b = el.getBoundingClientRect(), was = el.scrollLeft;
        el.scrollLeft += autoscroll(x, b.left, b.right);
        const k = latest.current.cols[columnAt(x)], sc = k && probes.current.get(k.key)?.()?.scroller;
        let v = false;
        if (sc) { const r = sc.getBoundingClientRect(), t = sc.scrollTop; sc.scrollTop += autoscroll(y, r.top, r.bottom); v = sc.scrollTop !== t; }
        return v || el.scrollLeft !== was;
      },
      move: (x, y) => {
        if (!started) { if (Math.hypot(x - x0, y - y0) < DRAG_START) return; lift(); }
        ghostAt.current = `translate(${Math.round(x - dx)}px, ${Math.round(y - dy)}px)`;
        if (ghost.current) ghost.current.style.transform = ghostAt.current;
        const k = latest.current.cols[columnAt(x)];
        if (!k) return;
        const pr = probes.current.get(k.key)?.();
        const at = pr && latest.current.ordered ? dropIndex(pr.tops, pr.heights, y - dy + box.height / 2 - pr.scroller.getBoundingClientRect().top + pr.scroller.scrollTop) : 0;
        if (over === k.key && index === at) return;
        over = k.key; index = at;
        setDrag((d) => (d ? { ...d, over, index } : d));
      },
      end: (cancelled) => {
        dragging.current = false;
        document.documentElement.classList.remove("kct-dragging");
        setDrag(null);
        window.setTimeout(() => { suppress.current = false; }, 0);
        const to = latest.current.cols.find((k) => k.key === over);
        if (!started || cancelled || !to) { if (started) setSay("Put back."); return; }
        latest.current.move(rows, to, index, touch ? "touch" : "drag");
        // the keyboard carries on from the card you dropped (without scrolling anywhere: it's under the pointer)
        if (!touch) { wantFocus.current = true; setActive(id); }
      },
    });
  };

  const lastTick = useRef<string | null>(null);
  const api = useMemo<CardApi>(() => ({
    slugOf: (row) => crm.object(row.record.objectId)?.slug ?? c.object.slug,
    open: (id) => overlays.peekRecord(id),
    focus: (id) => setActive(id),
    tick: (id, shift) => { const L = latest.current; onSelect(toggleRows(L.selected, L.order, id, lastTick.current, shift)); lastTick.current = id; },
    down: (e, id) => {
      const t = e.target as HTMLElement, card = e.currentTarget;
      if (e.button !== 0 || t.closest("[data-kct-nodrag]") || e.metaKey || e.ctrlKey || e.shiftKey || !latest.current.canMove) return;
      const at = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
      if (e.pointerType !== "touch") { beginDrag(at, id, card); return; }
      // the board stops the page scrolling under a drag (above); so does the card itself, which goes on hearing the finger even if it's drawn afresh meanwhile
      const block = (m: TouchEvent) => { if (dragging.current && m.cancelable) m.preventDefault(); };
      const done = () => { card.removeEventListener("touchmove", block); card.removeEventListener("touchend", done); card.removeEventListener("touchcancel", done); };
      card.addEventListener("touchmove", block, { passive: false }); card.addEventListener("touchend", done); card.addEventListener("touchcancel", done);
      // hold still for a moment, then it lifts; moving first is a scroll
      const off = () => { window.clearTimeout(holdTimer.current); window.removeEventListener("pointermove", moved); window.removeEventListener("pointerup", off); window.removeEventListener("pointercancel", off); };
      const moved = (m: PointerEvent) => { if (m.pointerId === at.pointerId && Math.hypot(m.clientX - at.clientX, m.clientY - at.clientY) > TOUCH_SLOP) off(); };
      window.addEventListener("pointermove", moved); window.addEventListener("pointerup", off); window.addEventListener("pointercancel", off);
      window.clearTimeout(holdTimer.current);
      holdTimer.current = window.setTimeout(() => { off(); beginDrag(at, id, card); }, HOLD_MS);
    },
    click: (e, id) => {
      if (suppress.current) { e.preventDefault(); return; }
      if ((e.target as HTMLElement).closest("a,button,[data-kct-editor]")) return;
      const L = latest.current, line = (e.target as HTMLElement).closest<HTMLElement>("[data-edits]")?.dataset.line;
      setActive(id);
      if (line && !e.shiftKey && !e.metaKey && !e.ctrlKey) { values.current.startValue(id, line); return; }
      if (e.shiftKey || e.metaKey || e.ctrlKey) { onSelect(toggleRows(L.selected, L.order, id, lastTick.current, e.shiftKey)); lastTick.current = id; return; }
      const row = L.byId.get(id);
      if (row) peek.current(row);
    },
    menu: (e, id) => {
      e.preventDefault();
      if (dragging.current || (e.nativeEvent as unknown as PointerEvent).pointerType === "touch") return;   // a held finger is a drag, not a menu
      if ((e.target as HTMLElement).closest("[data-kct-editor]")) return;
      setActive(id); cardMenuAt(id, e.clientX, e.clientY, (e.target as HTMLElement).closest<HTMLElement>("[data-line]")?.dataset.line);
    },
    commit: (row, id, col, value, move) => {
      const V = values.current;
      ended.current = true;
      V.save(row, col, value);
      // Tab goes on to the next detail on the card; past the last one, and on Enter, the card has the keyboard back
      const seq = V.facts(row).lines.filter((k) => k.editable && k.attr?.type !== "checkbox" && V.editable(row).includes(k)), i = seq.findIndex((k) => k.key === col.key), next = move === "right" ? seq[i + 1] : move === "left" ? seq[i - 1] : undefined;
      if (next) V.startValue(id, next.key); else V.endValue(id, !!move || document.activeElement === document.body || !!document.activeElement?.closest("[data-kct-editor],[data-kpop]"));
    },
    cancel: (id) => values.current.endValue(id, document.activeElement === document.body || !!document.activeElement?.closest("[data-kct-editor],[data-kpop]")),
    note: (row) => overlays.newNote({ recordId: row.record.id }),
    task: (row) => overlays.newTask({ recordIds: [row.record.id] }),
    comments: (row) => talk.current(row),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [crm, c, overlays, onSelect, press]);
  const talk = useRef(p.onComments); talk.current = p.onComments;
  const peek = useRef((_row: Row, _again?: boolean) => {});
  peek.current = (row, again) => p.onPeek(row, flat.map((r) => r.record.id), again);

  /* ---- a column's heading: drag it to reorder ---- */
  const headDown = (key: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch" || (e.target as HTMLElement).closest("[data-kct-nodrag],button")) return;
    const x0 = e.clientX;
    let started = false, to = -1;
    press(e, {
      tick: (x) => { const el = board.current; if (!started || !el) return false; const b = el.getBoundingClientRect(), was = el.scrollLeft; el.scrollLeft += autoscroll(x, b.left, b.right); return el.scrollLeft !== was; },
      move: (x) => {
        if (!started && Math.abs(x - x0) < DRAG_START * 2) return;
        started = true;
        const el = board.current!, { lefts: xs, widths: ws, cols: ks } = latest.current, cx = x - innerLeft(el);
        to = ks.length;
        for (let i = 0; i < ks.length; i++) if (cx < xs[i] + ws[i] / 2) { to = i; break; }
        setColDrag({ key, to });
      },
      end: (cancelled) => { setColDrag(null); if (started && !cancelled) placeColumn(key, to); },
    });
  };
  /** `to` counts the columns on screen; the hidden ones keep their places among them */
  const placeColumn = (key: string, to: number) => {
    const { cols: ks, all: every } = latest.current, before = ks[to];
    draft.update({ groupOrder: moveGroup(every, key, before ? every.findIndex((k) => k.key === before.key) : every.length) });
  };
  const toggleIn = (field: "collapsedGroups" | "hiddenGroups", key: string) => draft.update((cur) => { const s = new Set(cur[field] ?? []); if (s.has(key)) s.delete(key); else s.add(key); return { [field]: [...s] }; });

  /* ---- menus ---- */
  const [menu, setMenu] = useState<{ kind: "col"; key: string } | { kind: "card"; id: string; line?: string } | { kind: "hidden" } | null>(null);
  const anchor = useRef<HTMLElement | null>(null), point = useRef<HTMLSpanElement>(null);
  const cardMenuAt = (id: string, x: number, y: number, line?: string) => {
    if (point.current) { point.current.style.left = `${x}px`; point.current.style.top = `${y}px`; }
    anchor.current = point.current; setMenu({ kind: "card", id, line });
  };
  const [editAttr, setEditAttr] = useState(false);
  const [stage, setStage] = useState<{ key: string | null } | null>(null);       // the column whose name and colour are open (null key: a new one)
  const canModel = (attr.listId ? c.level : c.recordLevel) === 3;
  const calcItems = (): MenuItem[] => {
    const cur = calc ? `${colKey(calc.col as never)}:${calc.calc}` : "none";
    const nums = c.attrs.filter((a) => ["number", "currency", "rating", "formula"].includes(a.type) && (a.type !== "formula" || a.config.output === "number" || a.config.output === "currency"));
    return [
      { id: "none", label: "Nothing", checked: cur === "none" || calc?.calc === "none", onSelect: () => draft.update({ boardCalc: null }) },
      ...nums.map((a): MenuItem => ({ id: a.id, label: a.title, sub: (["sum", "avg", "median", "min", "max"] as Calc[]).map((k) => ({ id: k, label: CALC_LABELS[k], checked: cur === `${a.id}:${k}`, onSelect: () => draft.update({ boardCalc: { col: { attr: a.id }, calc: k } }) })) })),
    ];
  };
  const colMenu = (k: BoardColumn): MenuItem[] => {
    const i = cols.findIndex((x) => x.key === k.key), ids = k.rows.map(rowId), ticked = ids.length > 0 && ids.every((x) => selected.has(x));
    return [
      ...(canAdd ? [{ id: "add", label: `Add in ${k.title}`, icon: "plus", onSelect: () => setAdding(k.key) }] : []),
      { id: "select", label: ticked ? "Clear these from the selection" : "Select everything here", icon: "check", disabled: !ids.length, onSelect: () => { if (!ticked && partial) { toast.toast(STILL_LOADING); return; } const s = new Set(selected); ids.forEach((x) => (ticked ? s.delete(x) : s.add(x))); onSelect(s); } },
      { id: "calc", label: "Calculate", icon: "chart", sub: calcItems() },
      ...(canModel && k.option ? [{ id: "name", label: attr.type === "status" ? "Name, colour and target" : "Name and colour", icon: "pen", divider: true, onSelect: () => window.setTimeout(() => setStage({ key: k.key }), 0) }] : []),
      { id: "shut", label: "Fold up", icon: "chevronLeft", divider: true, onSelect: () => toggleIn("collapsedGroups", k.key) },
      { id: "shutall", label: "Fold all", icon: "chevronLeft", onSelect: () => draft.update({ collapsedGroups: all.map((x) => x.key) }) },
      ...(config.collapsedGroups?.length ? [{ id: "openall", label: "Unfold all", icon: "chevronRight", onSelect: () => draft.update({ collapsedGroups: undefined }) }] : []),
      { id: "left", label: "Move left", icon: "arrowLeft", disabled: i <= 0, onSelect: () => placeColumn(k.key, i - 1) },
      { id: "right", label: "Move right", icon: "arrowRight", disabled: i >= cols.length - 1, onSelect: () => placeColumn(k.key, i + 2) },
      { id: "hide", label: "Hide column", icon: "x", onSelect: () => toggleIn("hiddenGroups", k.key) },
      ...(canModel ? [{ id: "edit", label: `Edit ${attr.title.toLowerCase()} options`, icon: "settings", divider: true, onSelect: () => setEditAttr(true) }] : []),
    ];
  };
  /** on a detail: change that one, or see what it's been. Anywhere else on the card: choose which */
  const valueItems = (row: Row, id: string, line: string | undefined): MenuItem[] => {
    const on = line ? cardCols.find((k) => k.key === line) : undefined, can = editable(row), start = (k: GridColumn) => window.setTimeout(() => values.current.startValue(id, k.key), 0);
    const pasts = [{ key: attr.id, title: attr.title, attr, col: { attr: attr.id } }, ...cardCols.filter((k) => k.attr && "row" in rowBehind(row, k, ctx))];
    if (on) return [
      ...(can.includes(on) ? [{ id: "edit", label: on.attr!.type === "checkbox" ? `${valueIn(row, on, ctx) === true ? "Untick" : "Tick"} ${on.title.toLowerCase()}` : `Edit ${on.title.toLowerCase()}`, icon: "pen", divider: true, onSelect: () => { start(on); } }] : []),
      ...(pasts.some((k) => k.key === on.key) ? [{ id: "history", label: "Show history", icon: "clock", divider: !can.includes(on), onSelect: () => showPast(row, id, on) }] : []),
    ];
    return [
      ...(can.length ? [{ id: "edit", label: "Edit on the card", icon: "pen", divider: true, sub: can.map((k): MenuItem => ({ id: k.key, label: k.title, onSelect: () => { start(k); } })) }] : []),
      { id: "history", label: "Show history", icon: "clock", divider: !can.length, sub: pasts.map((k) => ({ id: k.key, label: k.title, onSelect: () => showPast(row, id, k) })) },
    ];
  };
  const cardMenu = (id: string, line?: string): MenuItem[] => {
    const row = byId.get(id);
    if (!row) return [];
    const many = selected.has(id) && selected.size > 1, rows = many ? order.filter((x) => selected.has(x)).map((x) => byId.get(x)!) : [row], at = stored(row, attr) ?? "";
    return [
      ...(many ? [] : [
        { id: "open", label: "Open", icon: "arrowUpRight", hint: "↵", onSelect: () => go({ page: "record", slug: api.slugOf(row), id: row.record.id }) },
        { id: "peek", label: "Open beside the board", icon: "eye", hint: "Space", onSelect: () => peek.current(row) },
        ...valueItems(row, id, line),
      ]),
      ...(canMove ? [{ id: "move", label: many ? `Move ${rows.length} to` : "Move to", icon: "arrowRight", divider: !many, sub: all.map((k) => ({ id: k.key || "none", label: k.title, checked: !many && k.key === at, onSelect: () => move(rows, k, ordered ? 0 : null, "menu") })) }] : []),
      ...p.rowActions(rows).map((m, i) => (i === 0 ? { ...m, divider: true } : m)),
    ];
  };

  /* ---- adding in a column ---- */
  const tickets = useRef(new Tickets());
  const doneAdding = (key: string, refocus: boolean) => {
    setAdding((k) => (k === key ? null : k));
    // back to the button it came from, unless you've gone somewhere else
    if (refocus) window.setTimeout(() => { if (document.activeElement === document.body) board.current?.querySelector<HTMLElement>(`[data-colkey="${CSS.escape(key)}"] :is(.kct-coladdbtn, .kct-colhead button, button)`)?.focus(); }, 0);
  };
  const addIn = async (k: BoardColumn, text: string): Promise<boolean> => {
    const start = startingValues(c, config, { attr, key: k.key }), typed = valuesFromText(crm, c.object.id, text), values = { ...typed.values, ...start.record };
    if (!k.key) delete values[attr.id];
    if (c.attrs.some((a) => !a.listId && a.required && a.defaultValue == null && values[a.id] == null) || refusesNew(crm, c.object.id, values, text)) { setAdding(null); overlays.createRecord({ objectId: c.object.id, values }); return true; }
    if (!(await mayAddBack(crm, c.object.id, values))) return false;
    try { const t = tickets.current.for(k.key, text); await crm.act.saveRecords(c.object.id, [{ id: t.id, create: true, values }]); t.done(); return true; } catch { return false; }
  };
  const addEntries = async (k: BoardColumn, ids: Id[]) => {
    if (!c.list || !ids.length) return;
    const { entry, record } = startingValues(c, config, { attr, key: k.key });
    if (!k.key) delete entry[attr.id];
    try {
      await crm.act.saveEntries(c.list.id, ids.map((recordId) => ({ recordId, values: entry })));
      if (!isListAttr(attr) && k.key && record[attr.id] != null) {
        const changes = ids.flatMap((id) => { const r = crm.peek(id); return r && r.values[attr.id] !== record[attr.id] ? [{ row: { record: r, entry: null }, values: { [attr.id]: record[attr.id] } }] : []; });
        const what = changes.length === 1 ? changes[0].row.record.name || "it" : plural(changes.length, c.object);
        if (changes.length) await saveAsking(`Moved ${what} to ${k.title}`, c.object.id, changes, `Move ${what} to ${k.title}`);
      }
    } catch { /* the store has said why */ }
  };

  /* ---- the keyboard ---- */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.defaultPrevented || !board.current?.contains(t) || t.closest("input,textarea,[data-kct-editor]")) return;
    const mod = e.metaKey || e.ctrlKey, take = () => { e.preventDefault(); e.stopPropagation(); };
    if (carrying.current) {
      if (e.key === "Escape" || (mod && !e.shiftKey && e.key.toLowerCase() === "z")) { take(); putBack(); return; }
      if (e.key === "Shift") { window.clearTimeout(walk.current); walk.current = window.setTimeout(settle, PAUSE_MS); return; }
      if (["Meta", "Control", "Alt"].includes(e.key)) return;
      if (!e.shiftKey || mod || e.altKey || !e.key.startsWith("Arrow")) settle();
    }
    if (mod && e.key.toLowerCase() === "a") { take(); const next = toggleAll(selected, order); if (partial && next.size) toast.toast(STILL_LOADING); else onSelect(next); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") { take(); undoLast(); return; }
    if (e.key === "Escape" && selected.size) { take(); onSelect(new Set()); return; }
    // on the strip of a folded column that the card you're on is in: left and right go on from there, and the rest is the strip's own
    const strip = shut != null && t.closest(".kct-colshut")?.closest<HTMLElement>("[data-colkey]")?.dataset.colkey === shut;
    const id = strip ? activeId : t.closest<HTMLElement>("[data-card]")?.dataset.card, row = id ? byId.get(id) : undefined;
    if (!id || !row || mod || e.altKey || (strip && e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const ci = cols.findIndex((k) => k.rows.some((r) => rowId(r) === id)), col = cols[ci], ri = col?.rows.findIndex((r) => rowId(r) === id) ?? -1;
    if (!col) return;
    if (e.key === "Enter" && !t.closest("button,a")) { take(); go({ page: "record", slug: api.slugOf(row), id: row.record.id }); return; }
    if (e.key === " " && !t.closest("button")) { take(); if (e.shiftKey) api.tick(id, false); else peek.current(row, true); return; }
    if (e.key === "Tab" && !e.shiftKey && selected.size && t.matches("[data-card]") && ontoBar(t)) { take(); return; }
    if (e.key === "F2") { take(); const can = editable(row).filter((k) => k.attr?.type !== "checkbox"), k = facts(row).lines.find((x) => can.includes(x)) ?? can[0]; if (k) startValue(id, k.key); return; }
    if (e.key === "x" && !e.shiftKey) { take(); api.tick(id, false); return; }
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) { take(); const b = t.getBoundingClientRect(); cardMenuAt(id, b.left + 24, b.top + 28); return; }
    if (!e.key.startsWith("Arrow") && e.key !== "Home" && e.key !== "End") return;
    take();
    if (e.shiftKey && canMove) {
      const at = carrying.current ?? { ids: selected.has(id) ? order.filter((x) => selected.has(x)) : [id], from: col.key, to: col.key, index: null, level: ri };
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = e.key === "ArrowLeft" ? -1 : 1;
        let i = ci + step;
        if (cols[i]?.key === "" && attr.required) i += step;
        if (!cols[i]) { setSay("There's no column that way."); return; }
        const rest = cols[i].rows.filter((r) => !at.ids.includes(rowId(r))).length;
        carryTo({ ...at, to: cols[i].key, index: ordered ? Math.min(at.level, rest) : null }, id);
      } else if (ordered && at.ids.length === 1) {
        const to = e.key === "ArrowUp" ? ri - 1 : ri + 1;
        if (to < 0 || to >= col.rows.length) return;
        carryTo({ ...at, to: col.key, index: to, level: to }, id);
      } else if (!ordered) setSay(c.list ? "Clear the sort to put cards in your own order." : "Cards here follow the view's sort.");
      return;
    }
    const land = (k: BoardColumn | undefined, i: number) => { const r = k?.rows[Math.max(0, Math.min(i, k.rows.length - 1))]; if (r) focusCard(rowId(r)); };
    if (e.key === "ArrowUp") land(col, ri - 1);
    else if (e.key === "ArrowDown") land(col, ri + 1);
    else if (e.key === "Home") land(col, 0);
    else if (e.key === "End") land(col, col.rows.length - 1);
    else {
      const step = e.key === "ArrowLeft" ? -1 : 1;
      for (let i = ci + step; cols[i]; i += step) if (!cols[i].collapsed && cols[i].rows.length) { land(cols[i], ri); break; }
    }
  };

  useImperativeHandle(ref, () => ({
    focus: (still) => { const id = latest.current.tabId; if (id) focusCard(id, still); },
    follow: (recordId) => {
      const row = latest.current.flat.find((r) => r.record.id === recordId);
      if (!row) return;
      setActive(rowId(row));
      window.requestAnimationFrame(() => cardOf(rowId(row))?.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
    },
    startNew: () => { const i = latest.current.cols.findIndex((x) => x.key && !x.collapsed); if (i >= 0) { showCol(i); setAdding(latest.current.cols[i].key); } return i >= 0; },
  }), [focusCard, showCol]);

  const tail = (hidden.length ? 120 : 0) + (canModel ? 140 : 0), total = lefts[cols.length] + tail;
  // the card with the keyboard on it, and the one a finger has hold of (a touch ends when what it began on goes): their columns stay
  const grabCol = drag ? cols.findIndex((k) => k.rows.some((r) => rowId(r) === drag.grab)) : -1;
  const drawn = cols.map((_, i) => i).filter((i) => (i >= cFrom && i < cTo) || i === activeCol || i === tabCol || i === grabCol);
  const top = drag?.rows[0];
  const items = !menu ? [] : menu.kind === "col" ? (cols.find((k) => k.key === menu.key) ? colMenu(cols.find((k) => k.key === menu.key)!) : []) : menu.kind === "card" ? cardMenu(menu.id, menu.line)
    : [...hidden.map((k): MenuItem => ({ id: k.key || "none", label: `Show ${k.title}`, hint: String(k.rows.length), onSelect: () => draft.update((cur) => ({ hiddenGroups: (cur.hiddenGroups ?? []).filter((x) => x !== k.key), ...(cur.hideEmptyGroups && !k.rows.length ? { hideEmptyGroups: false } : {}) })) })), { id: "all", label: "Show every column", divider: true, onSelect: () => draft.update({ hiddenGroups: undefined, hideEmptyGroups: undefined }) }];

  return (
    <div className="kct-boardwrap" data-dragging={drag ? "" : undefined}>
      {p.loading != null && <Progress sofar={p.loading} />}
      <div ref={board} className="kct-board" role="region" aria-label={`Board by ${attr.title.toLowerCase()}`} aria-describedby="kct-boardhelp" onScroll={readBoard} onKeyDown={onKeyDown}
        onFocus={() => { hadFocus.current = true; }} onBlur={(e) => { const el = e.target; window.setTimeout(() => { if (el.isConnected && document.activeElement !== el) hadFocus.current = !!board.current?.contains(document.activeElement); }, 0); }}>
        {/* links on a card would start the browser's own drag, and take the click that ends ours */}
        <div className="kct-boardin" style={{ width: total }} onDragStart={(e) => e.preventDefault()} onClickCapture={(e) => { if (suppress.current) { e.preventDefault(); e.stopPropagation(); } }}>
          {drawn.map((i) => {
            const k = cols[i], over = drag?.over === k.key;
            return (
              <BoardColumnView key={k.key || "none"} col={k} x={lefts[i]} width={widths[i]} collapsed={k.collapsed} partial={partial} calc={calcOf(k)} noun={c.list ? (k.rows.length === 1 ? "entry" : "entries") : (k.rows.length === 1 ? c.object.singular : c.object.plural).toLowerCase()} facts={facts}
                selected={selected} activeId={activeCol === i ? activeId : null} tabId={tabCol === i ? tabId : null} peekedId={p.peekedId} landed={landed}
                moving={drag ? drag.ids : null} grab={grabCol === i ? drag!.grab : null} carried={carry?.to === k.key ? carry.ids : null} ordered={ordered} gapAt={over && ordered && !k.collapsed ? drag!.index : null} gapH={drag?.h ?? 0} over={!!over} canAdd={canAdd} addLabel={c.list ? `Add ${article(c.object.singular)}` : `New ${c.object.singular.toLowerCase()}`} adding={adding === k.key} rev={rev} api={api} labels={!!config.boardLabels} compact={!!boardCompact} touch={touch} editing={editing && k.rows.some((r) => rowId(r) === editing.id) ? editing : null} comments={p.comments}
                form={adding === k.key ? (c.list
                  ? <PickHere objectId={c.object.id} label={`Find or create ${article(c.object.singular)}`} onPick={(ids) => putOnce(ids, rows, c.list!.name, toast, (some) => { void addEntries(k, some); })} close={() => doneAdding(k.key, true)} />
                  : <NewNameForm placeholder={`${c.object.singular} name`} onCreate={(name) => addIn(k, name)} close={(re) => doneAdding(k.key, re)} />) : null}
                onAdd={() => setAdding(k.key)} onMenu={(el) => { anchor.current = el; setMenu({ kind: "col", key: k.key }); }} onToggle={() => { if (!k.key && !k.rows.length) { if (canAdd) setAdding(""); } else toggleIn("collapsedGroups", k.key); }} onRename={canModel && k.option ? (el) => { anchor.current = el; setStage({ key: k.key }); } : undefined} onHeadDown={headDown(k.key)} probe={probe} />
            );
          })}
          {colDrag && <span className="kct-colline" aria-hidden="true" style={{ transform: `translateX(${(colDrag.to < cols.length ? lefts[colDrag.to] : lefts[cols.length]) - GAP / 2 - 1}px)` }} />}
          {tail > 0 && (
            <div className="kct-hiddencols" style={{ transform: `translateX(${lefts[cols.length]}px)` }}>
              {canModel && <Button variant="ghost" size="sm" icon="plus" aria-haspopup="dialog" onClick={(e) => { anchor.current = e.currentTarget; setStage({ key: null }); }}>{attr.type === "status" ? "Add stage" : "Add column"}</Button>}
              {hidden.length > 0 && <Button variant="ghost" size="sm" icon="eye" aria-haspopup="menu" onClick={(e) => { anchor.current = e.currentTarget; setMenu({ kind: "hidden" }); }}>{hidden.length} hidden</Button>}
            </div>
          )}
        </div>
      </div>
      {drag && top && (
        <div ref={ghost} className="kct-ghostlayer" aria-hidden="true" style={{ transform: ghostAt.current }}>
          <DragGhost width={drag.w} count={drag.rows.length}><CardBody row={top} id={rowId(top)} lines={facts(top).lines} days={facts(top).days} late={false} stage="" target={null} ticked={false} rev={rev} api={api} labels={!!config.boardLabels} compact={!!boardCompact} editing={null} comments={p.comments?.[top.record.id] ?? 0} touch={touch} /></DragGhost>
        </div>
      )}
      {menu && items.length > 0 && <Menu anchorRef={anchor as RefObject<HTMLElement>} open onClose={() => { if (menu.kind === "card") wantFocus.current = true; setMenu(null); }} items={items} label={menu.kind === "col" ? "Column" : menu.kind === "card" ? "Card" : "Hidden columns"} />}
      <span ref={point} className="kct-point" aria-hidden="true" />
      {stage && (stage.key == null || cols.some((k) => k.key === stage.key)) && (
        <StagePop key={stage.key ?? "$new"} crm={crm} attr={attr} option={stage.key == null ? null : cols.find((k) => k.key === stage.key)!.option} anchorRef={anchor as RefObject<HTMLElement>} onClose={() => setStage(null)}
          onMade={(o) => { arriving.current = o.id; }} />
      )}
      {past && <HistoryPop at={past.at} anchorRef={pastAt as RefObject<HTMLElement>} onClose={() => { focusCard(past.id); setPast(null); }} />}
      {editAttr && <Suspense fallback={null}><AttributeDialog src={c.src} attribute={attr} onClose={() => setEditAttr(false)} /></Suspense>}
      <p className="sr-only" id="kct-boardhelp">Arrow keys move between cards. Shift and an arrow key moves the card itself: it's saved when you let go of Shift, and Escape puts it back. Enter opens it. Space opens it beside the board, Space again goes into it, and Escape there comes back. F2 changes its details. X selects it, and Tab then goes to what you can do with the selected cards. Shift and F10 opens everything you can do with a card.</p>
      <p className="sr-only" role="status" aria-live="polite">{say}</p>
    </div>
  );
});

function PickHere({ objectId, label, onPick, close }: { objectId: Id; label: string; onPick(ids: Id[]): void; close(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  return (
    <div ref={box} className="kct-pick"><span className="kct-pickhint">{label}</span>
      <RecordPicker objectIds={[objectId]} value={[]} allowCreate open={ready} anchorRef={box} onChange={(ids) => { onPick(ids); close(); }} onClose={close} />
    </div>
  );
}
