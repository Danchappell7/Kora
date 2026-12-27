/* ============================================================
   KANBO CRM: a tab per relationship. A company's people, a person's
   deals: the same table as everywhere else (edit in place, sort, choose
   columns, tick several), one click to link one that's here already or
   make a new one, and Unlink for the ones ticked. Its columns are the
   layout's, for everyone, when you may change that; otherwise yours, in
   this browser.
   ============================================================ */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Attribute, ColumnRef, CrmRecord, Id, RecordTab, Row, Values, ViewColumn, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo } from "../../../../supabase/functions/_shared/crm/filter";
import { Button, EmptyState, Icon } from "../../../components/primitives";
import type { MenuItem } from "../../contracts";
import { useCrm, useRecordNames, useWaiting } from "../../data/store";
import { RecordPicker, Skeleton } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { useToast } from "../../../components/Toast";
import { clip, plural } from "./dates";
import { defaultPage, everyAttr, isNameAttr, isRelationTab, pageFor } from "./pageConfig";

const TableView = lazy(() => import("../table/TableView").then((m) => ({ default: m.TableView })));

/** The details worth showing beside a linked record's name: its page's highlights, without the link back here. */
export function columnsFor(object: Parameters<typeof defaultPage>[0], attrs: Attribute[], back: Id | null | undefined): ColumnRef[] {
  const cols = object.page?.highlights?.length ? object.page.highlights : defaultPage(object, attrs).highlights;
  return cols.filter((c) => c.attr !== back && !c.via?.includes(back ?? "") && c.attr !== "$next_task" && !attrs.some((a) => a.id === c.attr && isNameAttr(a))).slice(0, 4);
}

type RelTab = Extract<RecordTab, object>;
type Look = Pick<ViewConfig, "columns" | "sorts">;
const KEY = "kanbo-crm-linked:";
const readMine = (id: string): Look | null => { try { const v = JSON.parse(localStorage.getItem(KEY + id) ?? "null") as Look | null; return v && Array.isArray(v.columns) ? { columns: v.columns, sorts: Array.isArray(v.sorts) ? v.sorts : [] } : null; } catch { return null; } };
const writeMine = (id: string, v: Look | null) => { try { if (v) localStorage.setItem(KEY + id, JSON.stringify(v)); else localStorage.removeItem(KEY + id); } catch { /* blocked: it lasts until you leave */ } };

/** The columns and order of one relationship's table, and what happens when they're changed. */
function useLook(attr: Attribute, tab: RelTab | undefined, usual: ColumnRef[], only: boolean): { config: ViewConfig; onConfig(next: ViewConfig): void; /** back to how everyone sees it, when yours differs */ reset: (() => void) | null } {
  const crm = useCrm();
  const toast = useToast();
  const objectId = attr.objectId!;
  const forAll = only && crm.level({ objectId }) >= 3;
  const id = `${objectId}:${attr.id}`;
  const [mine, setMine] = useState<Look | null>(() => (forAll ? null : readMine(id)));
  const ctx = crm.evalCtx();
  const look: Look = mine ?? { columns: only && tab?.columns ? tab.columns : [{ col: { attr: "$name" } as ColumnRef, width: 240 }, ...usual.map((col) => ({ col, ...(col.via?.length || crm.attr(col.attr)?.type !== "currency" ? {} : { calc: "sum" as const }) }))], sorts: (only && tab?.sorts) || [] };
  const config = useMemo<ViewConfig>(() => ({
    // (a deleted detail leaves no hole)
    columns: look.columns.filter((c: ViewColumn) => c.col.attr === "$name" || !!columnInfo(c.col, ctx)), sorts: look.sorts.filter((s) => s.col.attr === "$name" || !!columnInfo(s.col, ctx)), filter: null, groupBy: null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [JSON.stringify(look), ctx]);
  const save = useRef(0), waiting = useRef<(() => void) | null>(null);
  const write = (next: Look) => crm.act.model(async (b) => {
    const o = crm.object(objectId)!, page = pageFor(o, everyAttr(crm.attributes, { objectId }));
    await b.saveObject({ id: objectId, page: { ...page, tabs: page.tabs.map((t) => (isRelationTab(t.tab) && t.tab.relation === attr.id ? { ...t, tab: { ...t.tab, columns: next.columns, sorts: next.sorts } } : t)) } });
  });
  useEffect(() => () => waiting.current?.(), []);           // left before it was saved: save it now
  const onConfig = (next: ViewConfig) => {
    const to: Look = { columns: next.columns, sorts: next.sorts }, was: Look = { columns: config.columns, sorts: config.sorts };
    setMine(to);
    if (!forAll) { writeMine(id, to); return; }
    const said = JSON.stringify([to.columns.map((c) => [c.col, c.hidden]), to.sorts]) !== JSON.stringify([was.columns.map((c) => [c.col, c.hidden]), was.sorts]);
    window.clearTimeout(save.current);
    const run = () => {
      window.clearTimeout(save.current); waiting.current = null;
      write(to).then(() => { setMine((m) => (m === to ? null : m)); }, () => setMine((m) => (m === to ? null : m)));      // (the store has said why)
      if (said) toast.action(`${attr.title} looks like this for everyone now`, "Undo", () => { setMine(was); void write(was).then(() => setMine(null), () => setMine(null)); }, { key: `linked:${id}` });
    };
    waiting.current = run;
    save.current = window.setTimeout(run, 600);                        // a drag or a few clicks is one save
  };
  return { config, onConfig, reset: mine && !forAll ? () => { writeMine(id, null); setMine(null); } : null };
}

/** The linked records of one kind, as a table. */
function Linked({ record, attr, tab, objectId, only, rows, bulk, onOpenRecord }: { record: CrmRecord; attr: Attribute; tab?: RelTab; objectId: Id; /** the relationship is to this one kind of record */ only: boolean; rows: Row[]; bulk(rows: Row[]): MenuItem[]; onOpenRecord(id: Id, siblings?: Id[]): void }) {
  const crm = useCrm();
  const target = crm.object(objectId)!;
  const attrs = crm.attrsOf({ objectId });
  const usual = useMemo(() => columnsFor(target, attrs, attr.config.inverse), [target, attrs, attr.config.inverse]);
  const { config, onConfig, reset } = useLook(attr, tab, usual, only);
  return (
    <div className="kcr-linked">
      {!only && <h3 className="kcr-h">{target.plural}</h3>}
      <Suspense fallback={<Skeleton rows={Math.min(rows.length + 1, 5)} />}>
        <TableView embedded rows={rows} src={{ objectId }} config={config} onConfig={onConfig} bulk={bulk} label={`${attr.title} of ${record.name || "this record"}`} onOpenRecord={onOpenRecord} />
      </Suspense>
      {reset && <p className="kcr-quiet">These columns are only yours. <button type="button" className="kcr-textbtn" onClick={reset}>Use everyone's</button></p>}
    </div>
  );
}

export function RelationTab({ record, attr, tab, canWrite, onOpenRecord }: { record: CrmRecord; attr: Attribute; /** its place in the layout, with its own columns */ tab?: RelTab; canWrite: boolean; onOpenRecord(id: Id, siblings?: Id[]): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const pick = useRef<HTMLButtonElement>(null);
  const raw = record.values[attr.id];
  const ids = useMemo(() => (Array.isArray(raw) ? (raw as Id[]) : []), [raw]);
  const found = useRecordNames(ids), waiting = useWaiting(ids);
  const objects = attr.config.objects ?? [];
  const target = objects.length === 1 ? crm.object(objects[0]) : undefined;
  const rows = useMemo<Row[]>(() => ids.map((id) => found.get(id)).filter((r): r is CrmRecord => !!r && !!crm.object(r.objectId)?.enabled).map((r) => ({ record: r, entry: null })), [ids, found, crm]);
  const kinds = [...new Set(rows.map((r) => r.record.objectId))], unseen = waiting ? 0 : ids.length - rows.length;
  const one = target?.singular.toLowerCase() ?? "record", many = target?.plural.toLowerCase() ?? "records";
  const set = (next: Id[]) => { void crm.act.setValue({ record, entry: null }, attr.id, next.length ? (attr.multi ? next : next.slice(-1)) : null).catch(() => { /* the store has said why, and put it back */ }); };
  const unlink = (off: Row[]) => {
    const gone = new Set(off.map((r) => r.record.id)), left = ids.filter((i) => !gone.has(i)), message = `${off.length === 1 ? clip(off[0].record.name) || "It" : plural(off.length, one, many)} unlinked`;
    // (Undo links these again and leaves alone what a teammate has linked since)
    const { saved, undo, place } = crm.act.asOne(message, { records: [{ objectId: record.objectId, rows: [{ id: record.id, values: { [attr.id]: left.length ? left : null } }] }] });
    void saved.then((done) => { if (done === "all") toast.action(message, "Undo", undo, { place }); });
  };
  const bulk = (of: Row[]): MenuItem[] => (canWrite && of.length ? [{ id: "unlink", label: "Unlink", icon: "x", onSelect: () => unlink(of) }] : []);
  const create = () => {
    if (!target) return;
    const inverse = attr.config.inverse ? crm.attr(attr.config.inverse) : undefined;
    const values: Values = inverse && !inverse.archived ? { [inverse.id]: [record.id] } : {};
    overlays.createRecord({ objectId: target.id, values, onCreated: (r) => {
      // (with a two-way link the new one already points back here)
      if (inverse) return;
      const now = crm.peek(record.id) ?? record, held = now.values[attr.id];       // (it may have changed while the form was open)
      crm.act.setValue({ record: now, entry: null }, attr.id, attr.multi && Array.isArray(held) ? [...(held as Id[]), r.id] : [r.id]).catch(() => { /* said by the store */ });
    } });
  };
  const add = (
    <>
      <Button ref={pick} size="sm" icon="link" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(true)}>{attr.multi || !ids.length ? `Link ${/^[aeiou]/.test(one) ? "an" : "a"} ${one}` : `Change ${one}`}</Button>
      {target && crm.level({ objectId: target.id }) >= 2 && <Button size="sm" variant={ids.length ? "secondary" : "primary"} icon="plus" onClick={create}>New {one}</Button>}
    </>
  );
  return (
    <section className="kcr-tab" aria-label={attr.title}>
      {(ids.length > 0) && (
        <div className="kcr-tab-head">
          <p className="kcr-quiet">{plural(ids.length, one, many)}</p>
          <span className="kcr-grow" />{canWrite && <span className="kcr-btns">{add}</span>}
        </div>
      )}
      {ids.length === 0 ? <EmptyState size="sm" art="users" title={`No ${many} linked`} body={canWrite ? `Link ${many} so their history sits beside this one.` : undefined} action={canWrite ? <span className="kcr-btns">{add}</span> : undefined} />
        : rows.length === 0 && waiting ? <Skeleton rows={Math.min(waiting, 4)} />
          : kinds.map((k) => <Linked key={k} record={record} attr={attr} tab={tab} objectId={k} only={kinds.length === 1 && objects.length === 1} rows={kinds.length === 1 ? rows : rows.filter((r) => r.record.objectId === k)} bulk={bulk} onOpenRecord={onOpenRecord} />)}
      <RecordPicker objectIds={objects.filter((id) => crm.object(id)?.enabled)} multi={attr.multi} value={ids} anchorRef={pick} open={picking} onClose={() => setPicking(false)} onChange={set} allowCreate />
      {unseen > 0 && <p className="kcr-quiet"><Icon name="lock" size={12} sw={1.9} /> {rows.length ? `${unseen.toLocaleString("en-GB")} more ${unseen === 1 ? "isn't" : "aren't"} shown.` : unseen === 1 ? "It isn't shown." : "They aren't shown."} You may not have access to {unseen === 1 ? "it" : "them"}.</p>}
    </section>
  );
}
