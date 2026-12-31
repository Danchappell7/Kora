/* ============================================================
   KANBO CRM tables: the grid with the CRM behind it. Works out the
   columns, groups and lines from the view, holds rows still while
   they're being edited, and turns what people do in cells into saves.
   ============================================================ */
import { forwardRef, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { calcsFor, calculate, columnInfo, formatCalc, groupRows, matches, sortRows } from "../../../../supabase/functions/_shared/crm/filter";
import type { Attribute, Calc, ColumnRef, FilterGroup, Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { sinceOf } from "../../../../supabase/functions/_shared/crm/types";
import { TOAST_MS, useToast } from "../../../components/Toast";
import { isNative } from "../../../lib/native";
import { ColumnPicker, mayAddBack, RecordPicker } from "../../kit";
import { freshCondition } from "../../kit/filterParts";
import { valuesFromText } from "../../kit/RecordPicker";
import { sortWords } from "../../kit/SortEditor";
import type { EvalCtx, MenuItem } from "../../contracts";
import { useOverlays } from "../../shell/overlays";
import { crmPath, go } from "../../router";
import { Grid, type GridColumn, type GridHandle } from "./Grid";
import { NewNameForm } from "./GridParts";
import { CALC_LABELS, CALC_SHORT } from "./calcs";
import { CELLS_TOAST, applyPlan, copyCells, prepareClear, prepareFill, preparePaste, type SaveTools } from "./cellActions";
import { refusesNew, useSetValue } from "./missing";
import { putOnce } from "./once";
import { displayText } from "./cellText";
import { addColumn, colKey, fitWidth, hideColumn, isName, moveColumn, setCalc, setFormat, setLabel, setWidth } from "./columns";
import { cells as cellCount, celebrates, stored, Tickets } from "./edits";
import { formatMenu } from "./formats";
import { HistoryPop, type HistoryAt } from "./HistoryPop";
import { applyHold, buildLines, hold, rowId, type Arranged, type ArrangedGroup, type Held } from "./lines";
import { rowBehind } from "./links";
import { unreadText } from "./useUnread";
import { toggleRows } from "./selection";
import { STILL_LOADING, directAttr, gridColumns, groupTakesNew, startingValues, type Collection } from "./useCollection";
import type { ViewDraft } from "./viewDraft";
import { moveGroup, orderGroups } from "./boardModel";
import { EmbeddedTable, type EmbeddedTableProps } from "./EmbeddedTable";

const AttributeDialog = lazy(() => import("../settings/AttributeDialog").then((m) => ({ default: m.AttributeDialog })));

export interface TableHandle { /** `still`: without bringing the row into view */ focus(still?: boolean): void; /** makes a record's row the one you're on, and leaves the keyboard where it is */ follow(recordId: Id): void; /** false when there's no line to start one on (grouped by something a new row can't be put in, or all folded) */ startNew(): boolean }
export interface TableViewProps {
  c: Collection; viewId: Id; viewName: string; draft: ViewDraft;
  /** every row, and the ones the view's filter and the quick filter leave, in order */
  rows: Row[]; shown: Row[]; quick: string; ctx: EvalCtx; rev: number;
  /** the same as ctx, for what's worked out over all the rows: useLookups() knows then what's missing */
  every: EvalCtx;
  /** how many there are so far, while more may come: rows, or linked records that decide which rows there are. Until it's null nothing here is all of it */
  loading: number | null;
  selected: ReadonlySet<string>; onSelect(next: ReadonlySet<string>): void;
  /** `again`: asked with a key, so when it's open already that's the way into it */
  peekedId: Id | null; onPeek(row: Row, order: Id[], again?: boolean): void;
  /** actions on rows that the bar at the foot offers too */
  rowActions(rows: Row[]): MenuItem[];
  /** the rows in the order they're on screen (for the bar, the peek and exports) */
  onOrder(rows: Row[]): void;
  /** `gone`: only because the row before it went, not because anyone moved */ onActive(row: Row | null, gone: boolean): void;
  /** "Filter by this" has put a filter in the bar: open it to be filled in */
  onFilterAdded(): void;
  /** said in the middle of the table when it has no rows */
  empty: ReactNode;
  /** open comments by record id, and what a click on the count does */
  comments?: Readonly<Record<string, number>>; onComments?(row: Row): void;
  /** inside another page (a record's people): as tall as its rows, and no lines for new ones, filters or groups, which have nowhere to show */
  embedded?: boolean; onOpenRow?(row: Row): void;
}

/** Which filters touch a column (for the mark on its heading). */
function filteredCols(f: FilterGroup | null, out = new Set<string>()): Set<string> {
  for (const i of f?.items ?? []) { if ("join" in i) filteredCols(i, out); else out.add(colKey(i.col)); }
  return out;
}

export const ViewTable = forwardRef<TableHandle, TableViewProps>(function ViewTable(p, ref) {
  const { c, draft, ctx, every, shown, rows, selected, onSelect, viewId } = p, partial = p.loading != null;
  const { crm } = c, { config } = draft;
  const overlays = useOverlays(), toast = useToast();
  const grid = useRef<GridHandle>(null);
  const columns = useMemo(() => gridColumns(c, config, ctx), [c, config, ctx]);
  const gone = useCallback((col: ColumnRef) => !columnInfo(col, ctx), [ctx]);              // its attribute was archived or deleted
  const groupCol = config.groupBy && !gone(config.groupBy) ? config.groupBy : null, groupAttr = directAttr(c, groupCol);

  /* ---- order, groups, and holding still ---- */
  const arrange = useCallback((list: Row[]): Arranged => {
    if (!groupCol) return { groups: null, rows: list };
    const groups = orderGroups(groupRows(list, groupCol, every), config.groupOrder);
    return { groups, rows: groups.length === 1 ? groups[0].rows : [...new Map(groups.flatMap((g) => g.rows).map((r) => [rowId(r), r])).values()] };
  }, [groupCol, every, config.groupOrder]);
  const [held, setHeld] = useState<Held | null>(null);
  const heldRow = useRef<string | null>(null);
  const everKnown = useMemo(() => new Set(held ? rows.map(rowId) : []), [held]); // eslint-disable-line react-hooks/exhaustive-deps
  const arranged = useMemo<Arranged>(() => {
    if (!held) return arrange(shown);
    return applyHold(held, rows, everKnown, (fresh) => arrange(sortRows(fresh.filter((r) => matches(r, config.filter, every)), config.sorts, every)));
  }, [held, everKnown, arrange, shown, rows, config.filter, config.sorts, every]);
  const now = useRef(arranged); now.current = arranged;
  const inIt = useRef(rows); inIt.current = rows;
  const holdNow = useCallback(() => { setHeld((h) => h ?? hold(now.current)); }, []);
  // a new filter, sort, grouping or quick filter is a new question: answer it afresh
  useEffect(() => { setHeld(null); }, [config.filter, config.sorts, config.groupBy, p.quick, viewId]);
  const { onActive } = p;
  const onActiveRow = useCallback((id: string | null, row: Row | null, gone: boolean) => {
    onActive(row, gone);
    if (heldRow.current === id) return;
    heldRow.current = id;
    setHeld((h) => (h && !(id && h.mine.has(id)) ? null : h));
  }, [onActive]);

  const collapsed = useMemo(() => new Set(config.collapsedGroups ?? []), [config.collapsedGroups]);
  const canAdd = !p.embedded && (c.list ? c.level >= 2 : c.recordLevel >= 2);
  const canAddInGroups = canAdd && (!groupCol || groupTakesNew(groupAttr));
  const visibleGroups = useMemo<Arranged>(() => {
    if (!arranged.groups) return arranged;
    const hidden = new Set(config.hiddenGroups ?? []);
    const groups = arranged.groups.filter((g) => !hidden.has(g.key) && !(config.hideEmptyGroups && !g.rows.length));
    return groups.length === arranged.groups.length ? arranged : { groups, rows: arranged.rows };
  }, [arranged, config.hiddenGroups, config.hideEmptyGroups]);
  // with no rows at all, and words that say so, the empty groups would only show through them: one line for a new row stays
  const none = !arranged.rows.length && p.loading == null && !!p.empty;
  const lines = useMemo(() => { const all = buildLines(visibleGroups, { collapsed, canAdd: canAddInGroups }); return none ? all.filter((l) => l.kind === "new").slice(0, 1) : all; }, [visibleGroups, collapsed, canAddInGroups, none]);
  const orderRows = visibleGroups.groups && visibleGroups !== arranged ? visibleGroups.groups.flatMap((g) => g.rows) : arranged.rows;
  const order = useMemo(() => [...new Set(orderRows.map(rowId))], [orderRows]);
  const { onOrder } = p;
  useEffect(() => { onOrder(orderRows); }, [orderRows, onOrder]);

  /* ---- calculations ---- */
  const totals = useMemo(() => {
    const out = new Map<string, { name: string; text: string }>();
    for (const col of columns) {
      if (col.calc === "none") continue;
      const v = calculate(orderRows, col.col, col.calc, every);
      out.set(col.key, { name: CALC_SHORT[col.calc], text: partial ? "…" : formatCalc(col.col, col.calc, v, ctx, col.format) || "0" });
    }
    return out;
  }, [columns, orderRows, ctx, every, partial]);
  const footer = useCallback((col: GridColumn) => totals.get(col.key) ?? null, [totals]);
  const groupCalcs = useMemo(() => {
    const cache = new Map<string, { c: number; text: string; name: string }[]>();
    return (g: ArrangedGroup) => {
      let v = cache.get(g.key);
      if (!v) {
        v = columns.flatMap((col, i) => (i === 0 || col.calc === "none" ? [] : [{ c: i, name: CALC_SHORT[col.calc], text: partial ? "…" : formatCalc(col.col, col.calc, calculate(g.rows, col.col, col.calc, every), ctx, col.format) }]));
        cache.set(g.key, v);
      }
      return v;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, visibleGroups, ctx, every, partial]);

  // Enter on the same cell again says the same: not a second copy of a message that's still up
  const said = useRef({ text: "", at: 0 });
  const tellWhy = useCallback((text: string) => {
    const now = Date.now();
    if (said.current.text === text && now - said.current.at < TOAST_MS) return;
    said.current = { text, at: now }; toast.toast(text);
  }, [toast]);

  /* ---- saving ---- */
  const setValue = useSetValue();
  const tools: SaveTools = useMemo(() => ({
    crm, objectId: c.object.id, listId: c.list?.id ?? null, hold: holdNow, celebrate: () => overlays.celebrate(), askDetails: overlays.askDetails,
    toast: { toast: (m) => toast.toast(m), action: (m, label, run, place) => toast.action(m, label, run, { ...CELLS_TOAST, place }) },
  }), [crm, c, holdNow, overlays, toast]);
  const onCell = useCallback((row: Row, col: GridColumn, value: Value | null) => {
    if (!col.attr) return;
    const to = rowBehind(row, col, crm.evalCtx());
    if ("why" in to) { tellWhy(to.why); return; }
    const before = stored(to.row, col.attr);
    holdNow();
    void setValue(to.row, col.attr.id, value).then((saved) => { if (saved && celebrates(col.attr!, before, value)) overlays.celebrate(); }, () => {});
  }, [crm, setValue, holdNow, overlays, toast]);

  /* ---- ticks ---- */
  const lastTick = useRef<string | null>(null);
  const onTick = useCallback((id: string, shift: boolean) => { onSelect(toggleRows(selected, order, id, lastTick.current, shift)); lastTick.current = id; }, [onSelect, selected, order]);
  const onTickMany = useCallback((ids: string[], on: boolean) => { if (on && partial) { tellWhy(STILL_LOADING); return; } const next = new Set(selected); ids.forEach((id) => (on ? next.add(id) : next.delete(id))); onSelect(next); }, [onSelect, selected, partial, tellWhy]);
  const onTickAll = () => { const all = selected.size >= order.length && order.every((id) => selected.has(id)); if (!all && partial) tellWhy(STILL_LOADING); else onSelect(all ? new Set() : new Set(order)); };

  /* ---- new rows ---- */
  // the row just made, once it's in the table: the keyboard goes to it, ready to fill in the rest
  const [landing, setLanding] = useState<string | null>(null), tickets = useRef(new Tickets());
  useEffect(() => { if (landing && grid.current?.goToRow(landing)) setLanding(null); }, [landing, lines]);
  const createHere = useCallback(async (text: string, group: string | undefined, fill = false): Promise<boolean> => {
    const g = group != null && groupTakesNew(groupAttr) ? { attr: groupAttr, key: group } : null;
    const start = startingValues(c, config, g), typed = valuesFromText(crm, c.object.id, text);
    const values = { ...typed.values, ...start.record };
    if (c.attrs.some((a) => !a.listId && a.required && a.defaultValue == null && values[a.id] == null) || refusesNew(crm, c.object.id, values, text)) {
      overlays.createRecord({ objectId: c.object.id, values });
      grid.current?.cancel();
      return true;
    }
    if (!(await mayAddBack(crm, c.object.id, values))) return false;
    holdNow();
    try {
      const t = tickets.current.for(group, text), [made] = await crm.act.saveRecords(c.object.id, [{ id: t.id, create: true, values }]);
      t.done();
      if (made) setHeld((h) => { const base = h ?? hold(now.current); return { ...base, mine: new Map(base.mine).set(made.id, group ?? null) }; });
      if (made && fill) setLanding(made.id);
      return true;
    } catch { return false; }
  }, [c, config, crm, groupAttr, holdNow, overlays]);
  const addToList = useCallback(async (ids: Id[], group: string | undefined) => {
    if (!c.list || !ids.length) return;
    const g = group != null && groupTakesNew(groupAttr) && groupAttr.listId ? { attr: groupAttr, key: group } : null;
    const { entry } = startingValues(c, config, g);
    holdNow();
    try {
      const made = await crm.act.saveEntries(c.list.id, ids.map((recordId) => ({ recordId, values: entry })));
      setHeld((h) => { const base = h ?? hold(now.current), mine = new Map(base.mine); made.forEach((e) => mine.set(e.id, group ?? null)); return { ...base, mine }; });
      if (made.length === 1) setLanding(made[0].id);
    } catch { /* the store has said why */ }
  }, [c, config, crm, groupAttr, holdNow]);
  const newForm = useCallback((group: string | undefined, close: (refocus: boolean) => void) => (c.list
    ? <PickRecord objectId={c.object.id} label={`Find or create ${article(c.object.singular)}`} onPick={(ids) => putOnce(ids, inIt.current, c.list!.name, toast, (some) => { void addToList(some, group); })} close={close} />
    : <NewNameForm placeholder={`${c.object.singular} name`} close={close} canFill onCreate={(name, fill) => createHere(name, group, fill)} />), [c, addToList, createHere, toast]);

  /* ---- columns ---- */
  const [attrDialog, setAttrDialog] = useState<{ attribute?: Attribute; title?: string; near?: { key: string; side: "left" | "right" } } | null>(null);
  const setColumns = useCallback((fn: (cols: typeof config.columns) => typeof config.columns) => draft.update((cur) => ({ columns: fn(cur.columns) })), [draft]);
  // a column that's just been put in comes into view, wherever it went
  const arriving = useRef<string | null>(null);
  useEffect(() => {
    const key = arriving.current;
    if (!key || !columns.some((x) => x.key === key)) return;
    arriving.current = null;
    const t = window.setTimeout(() => { grid.current?.showColumn(key); }, 30);      // once the picker has closed and handed focus back
    return () => window.clearTimeout(t);
  }, [columns]);
  const putColumn = useCallback((col: ColumnRef, near?: { key: string; side: "left" | "right" }) => {
    const key = colKey(col);
    if (columns.some((x) => x.key === key) && !near) { window.setTimeout(() => { grid.current?.showColumn(key); }, 30); return; }   // it's here already: show where
    arriving.current = key;
    // from the + at the end it goes at the end, even when it was hidden somewhere in the middle
    setColumns((cs) => addColumn(cs, col, near ?? { key: columns[columns.length - 1]?.key ?? "$name", side: "right" }));
  }, [columns, setColumns]);
  const canModel = (a: Attribute | null | undefined) => (a?.listId ? c.level : c.recordLevel) === 3;
  const createLevel = c.level === 3;

  const headMenu = (col: GridColumn, i: number, act: { relabel(): void; insert(side: "left" | "right"): void }): MenuItem[] => {
    const sort = config.sorts.find((s) => colKey(s.col) === col.key), name = isName(col.col), type = col.info?.type;
    const words = sortWords(col.info);
    const setSort = (dir: "asc" | "desc") => draft.update({ sorts: sort?.dir === dir ? config.sorts.filter((s) => s !== sort) : [{ col: col.col, dir }] });
    const items: MenuItem[] = [
      { id: "asc", label: words.asc, icon: "sort", checked: sort?.dir === "asc", onSelect: () => setSort("asc") },
      { id: "desc", label: words.desc, icon: "sort", checked: sort?.dir === "desc", onSelect: () => setSort("desc") },
    ];
    if (config.sorts.some((s) => !gone(s.col)) && !sort) items.push({ id: "then", label: "Then sort by this", icon: "plus", onSelect: () => draft.update({ sorts: [...config.sorts, { col: col.col, dir: "asc" }] }) });
    if (col.info && !p.embedded) items.push({ id: "filter", label: "Filter by this", icon: "filter", onSelect: () => addFilter(col) });
    if (!p.embedded && (type === "select" || type === "status" || type === "user" || type === "record" || type === "checkbox" || type === "rating")) {
      const on = groupCol && colKey(groupCol) === col.key;
      items.push({ id: "group", label: on ? "Stop grouping" : "Group by this", icon: "layers", onSelect: () => draft.update({ groupBy: on ? null : col.col, collapsedGroups: undefined, hiddenGroups: undefined }) });
    }
    items.push({ id: "calc", label: "Calculate", icon: "chart", divider: true, sub: calcMenu(col) });
    const formats = formatMenu(col.col, col.format, ctx, (f) => setColumns((cs) => setFormat(cs, col.key, f)));
    if (formats.length) items.push({ id: "format", label: "Format", icon: "sliders", sub: formats });
    items.push({ id: "label", label: "Rename in this view", icon: "pen", onSelect: act.relabel });
    const attribute = col.info?.attr ?? (name ? c.nameAttr : null);
    if (attribute && !col.col.via?.length && canModel(attribute)) items.push({ id: "edit", label: "Edit attribute", icon: "settings", onSelect: () => setAttrDialog({ attribute }) });
    if (!name) items.push({ id: "left", label: "Insert to the left", icon: "arrowLeft", divider: true, onSelect: () => act.insert("left") });
    items.push({ id: "right", label: "Insert to the right", icon: "arrowRight", divider: name, onSelect: () => act.insert("right") });
    if (!name) {
      if (i > 1) items.push({ id: "mleft", label: "Move left", icon: "chevronLeft", onSelect: () => setColumns((cs) => moveColumn(cs, col.key, i - 1, gone)) });
      if (i < columns.length - 1) items.push({ id: "mright", label: "Move right", icon: "chevronRight", onSelect: () => setColumns((cs) => moveColumn(cs, col.key, i + 2, gone)) });
    }
    items.push({ id: "fit", label: "Fit to contents", icon: "grid", onSelect: () => onFit(col.key) });
    if (!name) items.push({ id: "hide", label: "Hide", icon: "x", divider: true, onSelect: () => setColumns((cs) => hideColumn(cs, col.key)) });
    return items;
  };
  const addFilter = (col: GridColumn) => {
    if (!col.info) return;
    const item = freshCondition(col.col, col.info);
    const f = config.filter;
    draft.update({ filter: !f ? { join: "and", items: [item] } : f.join === "and" ? { ...f, items: [...f.items, item] } : { join: "and", items: [f, item] } });
    p.onFilterAdded();
  };
  const calcMenu = (col: GridColumn): MenuItem[] => {
    const known: Calc[] = calcsFor(col.info?.type ?? "text", col.info), all = known.includes("none") ? known : (["none", ...known] as Calc[]);
    return all.map((k) => ({ id: k, label: CALC_LABELS[k], checked: col.calc === k, onSelect: () => setColumns((cs) => setCalc(cs, col.key, k)) }));
  };
  const onFit = useCallback((key: string) => {
    const col = columns.find((x) => x.key === key);
    if (!col) return;
    const texts = now.current.rows.slice(0, 200).map((r) => displayText(r, col.col, col.info, ctx, col.format)), chips = col.info && ["select", "status", "record", "user", "lists"].includes(col.info.type);
    setColumns((cs) => setWidth(cs, key, Math.max(fitWidth(texts, isName(col.col) ? 70 : chips ? 48 : 24), fitWidth([col.title], 52))));
  }, [columns, ctx, setColumns]);

  const groupMenu = (g: ArrangedGroup): MenuItem[] => {
    const seen = visibleGroups.groups ?? [], every = arranged.groups ?? [], i = seen.findIndex((x) => x.key === g.key), shut = seen.length > 0 && seen.every((x) => collapsed.has(x.key));
    const place = (to: number) => { const before = seen[to]; draft.update({ groupOrder: moveGroup(every, g.key, before ? every.findIndex((x) => x.key === before.key) : every.length) }); };
    return [
      { id: "all", label: shut ? "Open every group" : "Fold every group", onSelect: () => draft.update({ collapsedGroups: shut ? undefined : seen.map((x) => x.key) }) },
      { id: "up", label: "Move up", divider: true, disabled: i <= 0, onSelect: () => place(i - 1) },
      { id: "down", label: "Move down", disabled: i < 0 || i >= seen.length - 1, onSelect: () => place(i + 2) },
      { id: "hide", label: "Hide this group", divider: true, disabled: seen.length < 2, onSelect: () => draft.update((cur) => ({ hiddenGroups: [...new Set([...(cur.hiddenGroups ?? []), g.key])] })) },
    ];
  };

  /** an email address in the cell: write to it, which a finger can't do by pressing the cell twice */
  const writeTo = (at: Row | null, col: GridColumn): MenuItem[] => {
    const v = at && col.attr?.type === "email" ? stored(at, col.attr) : null, to = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && !!x);
    return !at || !to.length || !crm.mailboxes.some((m) => m.enabled && m.userId === crm.me.id) ? [] : [{ id: "write", label: `Write to ${to[0]}`, icon: "mail", onSelect: () => overlays.compose({ to: [to[0]], recordIds: [at.record.id] }) }];
  };
  /** what the cell links to, doing what a press on it does: a keyboard doesn't stop at links in cells (beside.ts), and the name's own is "Open" */
  const linksIn = (cell: HTMLElement | null): MenuItem[] => Array.from(cell?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []).slice(0, 6).map((a, i) => {
    const kind = /^(mailto|tel):/.exec(a.getAttribute("href")!)?.[1], text = (a.querySelector(".kck-chip-text") ?? a).textContent!.trim();      // (not the letter in its picture)
    return { id: `link${i}`, label: `${kind === "mailto" ? "Write to" : kind ? "Call" : "Open"} ${text}`, icon: kind === "mailto" ? "mail" : kind ? "phone" : "arrowUpRight", onSelect: () => a.click() };
  });
  const rowMenu = (row: Row, col: GridColumn, act: { edit(): void; copy(): void; cell(): HTMLElement | null }): MenuItem[] => {
    const to = col.attr && !(col.linked && !col.editable) ? rowBehind(row, col, ctx) : null, own = to && "row" in to ? to.row : null;
    const many = selected.has(rowId(row)) && selected.size > 1, targets = many ? now.current.rows.filter((r) => selected.has(rowId(r))) : [row];
    const write = writeTo(own, col), links = write.length || isName(col.col) ? write : linksIn(act.cell());
    const cellItems: MenuItem[] = [
      ...(col.editable && own ? [{ id: "edit", label: isName(col.col) ? "Rename" : `Edit ${col.title.toLowerCase()}`, icon: "pen" as const, hint: isName(col.col) ? "F2" : "↵", onSelect: act.edit }] : []),
      ...links,
      { id: "copy", label: "Copy", icon: "copy", hint: "⌘C", onSelect: act.copy },
      ...(own && col.attr ? [{ id: "history", label: "Show history", icon: "clock" as const, onSelect: () => { pastAt.current = act.cell(); setPast({ recordId: own.record.id, attributeId: col.attr!.id, entryId: col.attr!.listId ? own.entry?.id : null, title: col.title }); } }] : []),
    ];
    return [
      ...(many ? [] : [
        { id: "open", label: "Open", icon: "arrowUpRight", hint: isName(col.col) ? "↵" : undefined, onSelect: () => go({ page: "record", slug: c.object.slug, id: row.record.id }) },
        ...(isNative() ? [] : [{ id: "tab", label: "Open in a new tab", icon: "copy" as const, onSelect: () => { window.open(crmPath({ page: "record", slug: c.object.slug, id: row.record.id }), "_blank", "noopener"); } }]),
        { id: "peek", label: "Open beside the table", icon: "eye", hint: col.attr?.type === "checkbox" && col.editable ? undefined : "Space", onSelect: () => p.onPeek(row, peekOrder(), true) },
        ...cellItems.map((m, i) => (i === 0 ? { ...m, divider: true } : m)),
      ] as MenuItem[]),
      ...p.rowActions(targets).map((m, i) => (i === 0 ? { ...m, divider: true } : m)),
    ];
  };
  const [past, setPast] = useState<HistoryAt | null>(null), pastAt = useRef<HTMLElement | null>(null);
  const peekOrder = () => [...new Set(now.current.rows.map((r) => r.record.id))];

  useImperativeHandle(ref, () => ({ focus: (still) => grid.current?.focus(still), follow: (id) => grid.current?.follow(id), startNew: () => !!grid.current?.startNew() }), []);
  const filteredKeys = useMemo(() => filteredCols(config.filter), [config.filter]);
  const slugOf = useCallback((r: Row) => crm.object(r.record.objectId)?.slug ?? c.object.slug, [crm, c]);

  const table = (
      <Grid ref={grid} memoryKey={`${c.key}:${viewId}`} label={`${p.viewName}, ${order.length.toLocaleString("en-GB")} ${order.length === 1 ? "row" : "rows"}`}
        lines={lines} columns={columns} order={order} selected={selected} sorts={config.sorts} filteredKeys={filteredKeys} footer={footer} groupCalcs={groupCalcs}
        groupPills={groupAttr?.type === "select" || groupAttr?.type === "status"} canTick newLabel={c.list ? `Add ${article(c.object.singular)}` : `New ${c.object.singular.toLowerCase()}`} peekedId={p.peekedId} slugOf={slugOf} rev={p.rev} loading={p.loading}
        onOpen={(row) => (p.onOpenRow ? p.onOpenRow(row) : go({ page: "record", slug: slugOf(row), id: row.record.id }))}
        onOpenLinked={(id) => overlays.peekRecord(id)} onPeek={(row, again) => p.onPeek(row, peekOrder(), again)}
        onTick={onTick} onTickMany={onTickMany} onTickAll={onTickAll} onClearTicks={() => onSelect(new Set())}
        onCell={onCell} onActiveRow={onActiveRow}
        onCopy={(g, rect) => { const out = copyCells(g, columns, rect, ctx); if (out && out.count > 1) toast.toast(`Copied ${cellCount(out.count)}.`); return out; }}
        onPaste={async (g, rect, text) => { const prep = await preparePaste(crm, g, columns, rect, text, ctx); return (await applyPlan(tools, prep, "Pasted")) ? prep.rect : null; }}
        onClear={(g, rect, verb = "Cleared") => { void applyPlan(tools, prepareClear(g, columns, rect, ctx), verb); }}
        onFill={(g, rect, to) => { void applyPlan(tools, prepareFill(g, columns, rect, to, ctx), "Filled"); }}
        target={(row, col) => { const to = rowBehind(row, col, ctx); return "row" in to ? to.row : null; }}
        onReadOnly={(col, row) => { const to = col.linked && col.editable ? rowBehind(row, col, ctx) : null; tellWhy(to && "why" in to ? to.why : whyReadOnly(c, col)); }}
        onUnread={(col, text) => toast.toast(unreadText(text, col.title))}
        comments={p.comments} onComments={(row) => p.onComments?.(row)}
        onToggleGroup={(key) => draft.update((cur) => { const s = new Set(cur.collapsedGroups ?? []); if (s.has(key)) s.delete(key); else s.add(key); return { collapsedGroups: [...s] }; })}
        onMoveColumn={(key, to) => setColumns((cs) => moveColumn(cs, key, to, gone))} onResizeColumn={(key, w) => setColumns((cs) => setWidth(cs, key, w))} onFitColumn={onFit}
        onRelabel={(key, label) => { const col = columns.find((x) => x.key === key); setColumns((cs) => setLabel(cs, key, col && label.trim() === plainTitle(c, col) ? "" : label)); }}
        headMenu={headMenu} calcMenu={calcMenu} rowMenu={rowMenu} groupMenu={groupMenu} newForm={newForm}
        columnPicker={(anchor, at, close) => (
          <ColumnPicker src={c.src} open anchorRef={anchor as RefObject<HTMLElement>} onClose={close} onPick={(col) => putColumn(col, at ?? undefined)} shown={columns.map((x) => x.col)}
            onCreate={createLevel ? (title) => setAttrDialog({ title, near: at ?? undefined }) : undefined} />
        )} />
  );
  return (
    <>
      {p.embedded ? <div className="kct-embed" style={{ "--kct-lines": lines.length } as CSSProperties}>{table}</div> : table}
      {!order.length && p.loading == null && p.empty && <div className="kct-over">{p.empty}</div>}
      {attrDialog && (
        <Suspense fallback={null}>
          <AttributeDialog src={c.src} attribute={attrDialog.attribute} start={attrDialog.title ? { title: attrDialog.title } : undefined} onClose={() => { setAttrDialog(null); grid.current?.focus(); }}
            onSaved={(a) => { if (!attrDialog.attribute) putColumn({ attr: a.id }, attrDialog.near); }} />
        </Suspense>
      )}
      {past && <HistoryPop at={past} anchorRef={pastAt as RefObject<HTMLElement>} onClose={() => { setPast(null); window.setTimeout(() => grid.current?.focus(), 0); }} />}
    </>
  );
});

/** A view's table; or, given rows and `embedded`, a table inside another page. */
export const TableView = forwardRef<TableHandle, TableViewProps | EmbeddedTableProps>(function TableView(p, ref) {
  return "src" in p ? <EmbeddedTable {...p} /> : <ViewTable ref={ref} {...p} />;
});

const plainTitle = (c: Collection, col: GridColumn): string => (isName(col.col) ? c.object.singular : col.info?.title ?? "");
export const article = (word: string): string => `${/^[aeio]/i.test(word) || /^u(?!s|ni)/i.test(word) ? "an" : "a"} ${word.toLowerCase()}`;
function whyReadOnly(c: Collection, col: GridColumn): string {
  if (sinceOf(col.col.attr)) return `Kanbo counts ${col.title.toLowerCase()} from the day it moved there.`;
  if (col.linked && col.attr) return "You can look at the linked record but not change it. Ask an admin for access.";
  if (col.col.via?.length) return `${col.title} belongs to the linked record. Open that record to see where it comes from.`;
  if (col.attr && !c.canEdit(col.attr)) return "You can look at this but not change it. Ask an admin for access.";
  switch (col.info?.type) {
    case "formula": return `${col.title} is worked out by a formula.`;
    case "interaction": case "strength": return `Kanbo works out ${col.title.toLowerCase()} from email and calendar.`;
    case "tasks": return "Tasks are changed on the record. Press Space to open it beside the table.";
    case "lists": return "Press E, or use Add to list, to change which lists a record is in.";
    default: return `Kanbo keeps ${col.title.toLowerCase()} for you, so it can't be edited.`;
  }
}

/** A list's new line: find a record (or make one) and it joins the list. */
function PickRecord({ objectId, label, onPick, close }: { objectId: Id; label: string; onPick(ids: Id[]): void; close(refocus: boolean): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  return (
    <div ref={box} className="kct-pick">
      <span className="kct-pickhint">{label}</span>
      <RecordPicker objectIds={[objectId]} value={[]} allowCreate open={ready} anchorRef={box} onChange={(ids) => { onPick(ids); close(true); }} onClose={() => close(true)} />
    </div>
  );
}
