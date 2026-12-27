/* ============================================================
   KANBO CRM tables: the same table inside another page, for rows it's
   given (a company's people). Everything works as it does on the
   object's own page; it's as tall as its rows, and what the columns
   look like is the page's to keep.
   ============================================================ */
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { filterRows, forView, sortRows } from "../../../../supabase/functions/_shared/crm/filter";
import type { CrmObject, Id, Row, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm, MenuItem } from "../../contracts";
import { useCrm, useLookups } from "../../data/store";
import { useBeside, useOverlays } from "../../shell/overlays";
import { intoPanel } from "./beside";
import { BulkBar, useRowActions } from "./BulkBar";
import type { BoardConfig } from "./boardModel";
import { rowId } from "./lines";
import { pruneSelected } from "./selection";
import { ViewTable } from "./TableView";
import { useCollectionInfo } from "./useCollection";
import type { ViewDraft } from "./viewDraft";
import "./table.css";

const ExportDialog = lazy(() => import("../settings/ExportDialog").then((m) => ({ default: m.ExportDialog })));

export interface EmbeddedTableProps {
  embedded: true;
  rows: Row[]; src: { objectId: Id };
  /** columns, sorts and calculations; `onConfig` gets the whole of it back after a change */
  config: ViewConfig; onConfig(next: ViewConfig): void;
  /** what this page can do with ticked rows, ahead of the usual ("Unlink"). As a function it's told which; as a list, ask overlays.target() */
  bulk?: MenuItem[] | ((rows: Row[]) => MenuItem[]);
  /** what the table is, for screen readers: "People at Acme" */ label?: string;
  /** opens one beside the page; without it, the usual panel */ onOpenRecord?(id: Id, siblings: Id[]): void;
}

export function EmbeddedTable(p: EmbeddedTableProps): JSX.Element | null {
  const crm = useCrm(), object = crm.object(p.src.objectId);
  return object ? <Inner crm={crm} object={object} {...p} /> : null;
}
function Inner({ crm, object, rows, config, onConfig, bulk, label, onOpenRecord }: EmbeddedTableProps & { crm: Crm; object: CrmObject }) {
  const c = useCollectionInfo(crm, object, null), overlays = useOverlays(), id = useId();
  // two changes in one go both count: the second starts from what the first made of it
  const latest = useRef<BoardConfig>(config), put = useRef(onConfig);
  latest.current = config; put.current = onConfig;
  const draft = useMemo<ViewDraft>(() => ({
    config, kind: "table", dirty: false, setKind: () => {}, discard: () => {},
    update: (x) => { const cur = latest.current; latest.current = { ...cur, ...(typeof x === "function" ? x(cur) : x) }; put.current(latest.current); },
  }), [config]);
  const needs = useLookups(), ctx = forView(needs.base), every = forView(needs.ctx), revs = useRef({ ctx, n: 0 });
  if (revs.current.ctx !== ctx) revs.current = { ctx, n: revs.current.n + 1 };
  const shown = useMemo(() => { const kept = config.filter?.items.length ? filterRows(rows, config.filter, every) : rows; return config.sorts.length ? sortRows(kept, config.sorts, every) : kept; }, [rows, config.filter, config.sorts, every]);
  const partial = needs.state() === "loading";                                       // (as on the object's own page: nothing takes part of the answer for all of it)

  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set()), order = useRef<Row[]>([]), [total, setTotal] = useState(0);
  const partNow = useRef(partial); partNow.current = partial;
  const onOrder = useCallback((next: Row[]) => { order.current = next; setTotal(next.length); if (!partNow.current) setSelected((s) => pruneSelected(s, next.map(rowId))); }, []);
  useEffect(() => { if (!partial) setSelected((s) => pruneSelected(s, order.current.map(rowId))); }, [partial]);
  const picked = useCallback(() => order.current.filter((r) => selected.has(rowId(r))), [selected]);
  const clear = useCallback(() => setSelected((s) => (s.size ? new Set<string>() : s)), []);
  // ⌘K and the single keys act on what's ticked here; with nothing ticked, the page around it has its say
  const { setSelection } = overlays, some = selected.size > 0;
  useEffect(() => { if (some) setSelection({ src: { objectId: object.id }, recordIds: picked().map((r) => r.record.id) }); }, [some, picked, setSelection, object.id]);
  useEffect(() => (some ? () => setSelection(null) : undefined), [some, setSelection]);

  const [exporting, setExporting] = useState<Row[] | null>(null);
  const actions = useRowActions(c, ctx, setExporting, clear);
  const extra = useCallback((of: Row[]): MenuItem[] => (typeof bulk === "function" ? bulk(of) : bulk ?? []), [bulk]);
  const show = (row: Row, ids: Id[], tab?: string) => (onOpenRecord && !tab ? onOpenRecord(row.record.id, ids) : overlays.peekRecord(row.record.id, ids, tab ? { tab } : undefined));
  const beside = useBeside(), onPeek = (row: Row, ids: Id[], again?: boolean) => { if (!again || beside !== row.record.id || !intoPanel()) show(row, ids); };
  return (
    <div className="kct-main kct-embedwrap" data-selecting={some || undefined}>
      <ViewTable embedded c={c} viewId={`embed${id}`} viewName={label ?? object.plural} draft={draft} rows={rows} shown={shown} quick="" ctx={ctx} every={every} rev={revs.current.n} loading={partial ? shown.length : null}
        selected={selected} onSelect={setSelected} peekedId={beside} onPeek={onPeek} onOrder={onOrder} onActive={ignore} onFilterAdded={ignore} empty={null}
        rowActions={(of) => [...(typeof bulk === "function" ? extra(of) : []), ...actions.menu(of)]} onOpenRow={onOpenRecord ? (row) => show(row, order.current.map((r) => r.record.id)) : undefined} />
      <BulkBar c={c} count={selected.size} total={total} rows={picked} loading={partial} actions={actions} onClear={clear} extra={extra} />
      {actions.dialog}
      {exporting && <Suspense fallback={null}><ExportDialog src={c.src} view={{ name: label ?? object.plural, config }} rows={exporting} onClose={() => setExporting(null)} /></Suspense>}
    </div>
  );
}
const ignore = () => {};
