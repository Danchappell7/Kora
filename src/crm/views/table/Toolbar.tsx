/* ============================================================
   KANBO CRM views: what the open view shows and how. Filter, sort,
   group and attributes change your copy of the view; the buttons beside
   the views are there until you save it or drop it.
   ============================================================ */
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ColumnRef, CrmView, FilterGroup } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, forView, isArchived } from "../../../../supabase/functions/_shared/crm/filter";
import { useToast } from "../../../components/Toast";
import { Icon } from "../../../components/primitives/Icon";
import { Segmented } from "../../../components/primitives";
import { Button, IconButton, Toggle } from "../../../components/primitives/kit";
import type { IconName } from "../../../data/types";
import type { EvalCtx } from "../../contracts";
import { AttrIcon, ColumnPicker, FilterChips, FilterEditor, SortEditor } from "../../kit";
import { Pop } from "../../kit/base";
import { colTitle } from "../../kit/ColumnPicker";
import { addColumn, colKey, isName, moveColumn, visibleColumns, withName } from "./columns";
import { DRAG_START } from "./dragMath";
import { useDragSession } from "./useDragSession";
import { columnOnShow, type Collection } from "./useCollection";
import { toSave, type ViewDraft } from "./viewDraft";
import { boardAttrs, nextName } from "./ViewsBar";

const AttributeDialog = lazy(() => import("../settings/AttributeDialog").then((m) => ({ default: m.AttributeDialog })));

export interface ToolbarProps {
  c: Collection; draft: ViewDraft; ctx: EvalCtx;
  quick: string; onQuick(v: string): void; quickRef: RefObject<HTMLInputElement>;
  matches: number; /** more may still come */ counting?: boolean; total: number;
}
export interface SaveBarProps { c: Collection; view: CrmView; views: CrmView[]; draft: ViewDraft; provisional: boolean; onSaved(id: string): void }

/** (unfinished ones too, but not one on an archived attribute: that isn't filtering any more) */
export const countConditions = (f: FilterGroup | null | undefined, ctx: EvalCtx): number => (f ? f.items.reduce((n, i) => n + ("join" in i ? countConditions(i, ctx) : isArchived(i.col, ctx) ? 0 : 1), 0) : 0);

export function Toolbar({ c, draft, ctx, quick, onQuick, quickRef, matches, counting, total }: ToolbarProps) {
  const { config } = draft, board = draft.kind === "board";
  const filters = countConditions(config.filter, ctx), sorts = config.sorts.filter((s) => !isArchived(s.col, ctx));
  const group = config.groupBy ? columnInfo(config.groupBy, ctx)?.title : null;
  const [making, setMaking] = useState<{ title?: string } | null>(null), canMake = (c.list ? c.level : c.recordLevel) === 3;
  return (
    <div className="kct-toolbar">
      {making && (
        <Suspense fallback={null}>
          <AttributeDialog src={c.src} start={making.title ? { title: making.title } : undefined} onClose={() => setMaking(null)} onSaved={(a) => draft.update((cur) => ({ columns: addColumn(withName(cur.columns), { attr: a.id }) }))} />
        </Suspense>
      )}
      <div className="kct-tools">
        <FilterChips src={c.src} value={config.filter} onChange={(filter) => draft.update({ filter: filter?.items.length ? filter : null })} matches={filters || quick ? matches : undefined} counting={counting} />
        {filters > 0 && (
          <PopButton icon="layers" label="Advanced" title="Every filter, in groups">
            {() => <div className="kct-pop kct-popfilter"><FilterEditor src={c.src} since view value={config.filter} onChange={(filter) => draft.update({ filter: filter?.items.length ? filter : null })} /></div>}
          </PopButton>
        )}
        <PopButton icon="sort" label={sorts.length ? `Sorted by ${sorts.length === 1 ? colTitle(c.crm, sorts[0].col) : sorts.length}` : "Sort"} on={sorts.length > 0} title="Sort">
          {() => <div className="kct-pop kct-popwide kct-popsort"><SortEditor src={c.src} value={config.sorts} onChange={(sorts) => draft.update({ sorts })} />{board && c.list && sorts.length > 0 && <p className="kct-hint">Clear the sort to drag cards into your own order.</p>}</div>}
        </PopButton>
        <PopButton icon={board ? "board" : "layers"} label={board ? (group ? `Columns by ${group.toLowerCase()}` : "Choose columns") : group ? `Grouped by ${group.toLowerCase()}` : "Group"} on={!board && !!group} title={board ? "Board" : "Group"}>
          {(close) => (board ? <BoardOptions c={c} draft={draft} /> : <GroupOptions c={c} draft={draft} close={close} />)}
        </PopButton>
        <PopButton icon="sliders" label={board ? "Card" : "Columns"} title={board ? "On each card" : "Columns"}>
          {(close) => <ColumnsPanel c={c} draft={draft} board={board} onMake={canMake ? (title) => { close(); setMaking({ title }); } : undefined} />}
        </PopButton>
      </div>
      <div className="kct-toolsend">
        <label className="kct-quick" data-filled={quick ? "" : undefined}>
          <Icon name="search" size={14} sw={1.75} /><span className="sr-only">Find in this view</span>
          <input ref={quickRef} type="text" data-focus-ring="none" value={quick} placeholder={total ? `Find in ${total.toLocaleString("en-GB")}` : "Find"} onChange={(e) => onQuick(e.target.value)} autoComplete="off" spellCheck={false}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (quick) onQuick(""); else e.currentTarget.blur(); } }} />
          {quick && <button type="button" className="kct-quickx" aria-label="Clear" onClick={() => { onQuick(""); quickRef.current?.focus(); }}><Icon name="x" size={12} sw={2} /></button>}
        </label>
      </div>
    </div>
  );
}

function PopButton({ icon, label, on, title, children }: { icon: IconName; label: string; on?: boolean; title: string; children(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false), at = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={at} type="button" className="kct-tool" data-on={on || undefined} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name={icon} size={14} sw={1.75} /><span>{label}</span></button>
      <Pop open={open} anchorRef={at} onClose={() => setOpen(false)} role="dialog" label={title} minWidth={240}>{children(() => setOpen(false))}</Pop>
    </>
  );
}

/* ---------------- unsaved changes ---------------- */
const and = (x: string[]) => (x.length > 1 ? `${x.slice(0, -1).join(", ")} and ${x[x.length - 1]}` : x[0]);
export function SaveBar({ c, view, views, draft, provisional, onSaved }: SaveBarProps) {
  const { act } = c.crm, toast = useToast();
  const [busy, setBusy] = useState<"save" | "new" | null>(null), [naming, setNaming] = useState(false), at = useRef<HTMLButtonElement>(null);
  const canShare = c.level >= 2, own = view.personal || canShare;
  const where = c.list ? { listId: c.list.id, objectId: null } : { objectId: c.object.id, listId: null };
  const save = async () => {
    setBusy("save");
    try {
      let both: string[] = [];
      const v = await act.model(async (b) => {
        if (provisional) return b.saveView({ ...where, name: view.name, kind: draft.kind, config: draft.config, personal: !canShare, position: 1 });
        // on top of what's there this moment: a teammate may have saved it since this page last heard
        const now = await b.boot(view.workspaceId).then((m) => m.views.find((x) => x.id === view.id), () => undefined), mine = toSave(view.id, now ?? view);
        both = mine.both;
        return b.saveView({ id: view.id, kind: mine.kind, config: mine.config });
      });
      draft.discard();
      onSaved(v.id);
      const said = view.personal || !canShare ? "View saved." : "View saved for everyone.";
      if (both.length && !view.personal) toast.toast(`${said} A teammate had changed ${and(both)} too, and yours was kept.`); else toast.success(said);
    } catch { /* the store has said why; your changes are still here */ } finally { setBusy(null); }
  };
  const saveNew = async (name: string, personal: boolean) => {
    setBusy("new");
    try {
      const v = await act.model((b) => b.saveView({ ...where, name, kind: draft.kind, config: draft.config, personal, position: Math.max(0, ...views.map((x) => x.position)) + 1 }));
      draft.discard(); setNaming(false); onSaved(v.id);
    } catch { /* still here to try again */ } finally { setBusy(null); }
  };
  return (
    <div className="kct-save" role="group" aria-label="Unsaved changes to this view">
      <button type="button" className="kct-tool" onClick={draft.discard} disabled={!!busy}>Discard</button>
      <button ref={at} type="button" className="kct-tool" aria-haspopup="dialog" aria-expanded={naming} disabled={!!busy} onClick={() => setNaming(true)}>Save as new view</button>
      {own && <Button size="sm" variant="primary" loading={busy === "save"} onClick={() => { void save(); }}>{view.personal || !canShare ? "Save" : "Save for everyone"}</Button>}
      <Pop open={naming} anchorRef={at} onClose={() => setNaming(false)} role="dialog" label="Save as new view" minWidth={280} align="end">
        <SaveAs name={nextName(`${view.name} copy`, views)} canShare={canShare} busy={busy === "new"} onSave={saveNew} onCancel={() => setNaming(false)} />
      </Pop>
    </div>
  );
}
function SaveAs({ name: first, canShare, busy, onSave, onCancel }: { name: string; canShare: boolean; busy: boolean; onSave(name: string, personal: boolean): void; onCancel(): void }) {
  const [name, setName] = useState(first), [personal, setPersonal] = useState(!canShare), ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <form className="kct-pop" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void onSave(name.trim(), personal); }}>
      <label className="kct-lab"><span>Name</span><input ref={ref} className="kfield" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
      {canShare && <Toggle checked={personal} onChange={setPersonal} label="Only for me" description={personal ? "Nobody else sees it." : "Everyone here will see it."} />}
      <div className="kct-popfoot"><Button size="sm" onClick={onCancel}>Cancel</Button><Button size="sm" variant="primary" type="submit" loading={busy} disabled={!name.trim()}>Save view</Button></div>
    </form>
  );
}

/* ---------------- group ---------------- */
const groupable = new Set(["select", "status", "user", "record", "checkbox", "rating", "text", "date", "timestamp", "location", "number", "currency", "strength", "interaction", "formula", "lists", "domain", "email"]);
function GroupOptions({ c, draft, close }: { c: Collection; draft: ViewDraft; close(): void }) {
  const at = useRef<HTMLButtonElement>(null), [picking, setPicking] = useState(false), { config } = draft;
  useEffect(() => { if (!draft.config.groupBy) setPicking(true); }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- nothing chosen yet: straight to choosing
  const title = config.groupBy && !isArchived(config.groupBy, c.crm.evalCtx()) ? colTitle(c.crm, config.groupBy) : null, hidden = config.hiddenGroups?.length ?? 0;
  return (
    <div className="kct-pop">
      <div className="kct-lab"><span id="kct-groupby">Group rows by</span>
        <button ref={at} type="button" className="kfield kct-choose" aria-describedby="kct-groupby" aria-haspopup="dialog" onClick={() => setPicking(true)}><span>{title ?? "Choose an attribute"}</span><Icon name="chevronDown" size={14} sw={1.75} /></button>
        <ColumnPicker src={c.src} open={picking} anchorRef={at as RefObject<HTMLElement>} onClose={() => setPicking(false)} filter={(i) => groupable.has(i.type)} onPick={(col) => draft.update({ groupBy: col, collapsedGroups: undefined, hiddenGroups: undefined, groupOrder: undefined })} />
      </div>
      {title && <>
        <Toggle checked={!!config.hideEmptyGroups} onChange={(v) => draft.update({ hideEmptyGroups: v || undefined })} label="Hide empty groups" />
        <div className="kct-popfoot">{hidden > 0 && <Button size="sm" onClick={() => draft.update({ hiddenGroups: undefined })}>Show {hidden} hidden</Button>}<Button size="sm" onClick={() => { draft.update({ groupBy: null, collapsedGroups: undefined, hiddenGroups: undefined, hideEmptyGroups: undefined, groupOrder: undefined }); close(); }}>Stop grouping</Button></div>
      </>}
    </div>
  );
}

function BoardOptions({ c, draft }: { c: Collection; draft: ViewDraft }) {
  const { config } = draft, attrs = boardAttrs(c), by = attrs.find((a) => a.id === config.groupBy?.attr), hidden = config.hiddenGroups?.length ?? 0, folded = config.collapsedGroups?.length ?? 0;
  return (
    <div className="kct-pop">
      <label className="kct-lab"><span>Columns from</span>
        <select className="kfield" value={by?.id ?? ""} onChange={(e) => draft.update({ groupBy: { attr: e.target.value }, hiddenGroups: undefined, collapsedGroups: undefined, groupOrder: undefined })}>
          {!by && <option value="">Choose an attribute</option>}{attrs.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </select>
      </label>
      {by?.type === "status" && <Toggle checked={!!config.timeInStage} onChange={(v) => draft.update({ timeInStage: v || undefined })} label="Time in stage" description="Turns red once a card passes its stage's target." />}
      <Toggle checked={!!config.hideEmptyGroups} onChange={(v) => draft.update({ hideEmptyGroups: v || undefined })} label="Hide empty columns" />
      {hidden + folded > 0 && <div className="kct-popfoot">
        {folded > 0 && <Button size="sm" onClick={() => draft.update({ collapsedGroups: undefined })}>Unfold {folded} {folded === 1 ? "column" : "columns"}</Button>}
        {hidden > 0 && <Button size="sm" onClick={() => draft.update({ hiddenGroups: undefined })}>Show {hidden} hidden {hidden === 1 ? "column" : "columns"}</Button>}
      </div>}
    </div>
  );
}

/* ---------------- columns ---------------- */
function ColumnsPanel({ c, draft, board, onMake }: { c: Collection; draft: ViewDraft; board: boolean; onMake?(title?: string): void }) {
  const add = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null), [adding, setAdding] = useState(false), [drag, setDrag] = useState<{ key: string; to: number } | null>(null);
  const press = useDragSession(), ctx = forView(c.crm.evalCtx()), gone = (col: ColumnRef) => !columnOnShow(c, col, ctx);
  const cols = withName(draft.config.columns).filter((x) => isName(x.col) || !gone(x.col)), shown = cols.filter((x) => !x.hidden);
  const set = (fn: (cs: typeof cols) => typeof cols) => draft.update((cur) => ({ columns: fn(cur.columns) }));
  const toggle = (key: string, on: boolean) => set((cs) => withName(cs).map((x) => { if (colKey(x.col) !== key) return x; const { hidden: _h, ...rest } = x; return on ? rest : { ...rest, hidden: true }; }));
  const down = (key: string) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY;
    let to = -1, started = false;
    press(e, {
      move: (_x, y) => {
        if (!started && Math.abs(y - y0) < DRAG_START) return;
        started = true;
        const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [])];
        to = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
        to = Math.max(1, to < 0 ? rows.length : to);
        setDrag({ key, to });
      },
      end: (cancelled) => { setDrag(null); if (started && !cancelled && to > 0) set((cs) => moveColumn(cs, key, to, gone)); },
    });
  };
  const hidden = cols.filter((x) => x.hidden);
  const row = (x: (typeof cols)[number], i: number, on: boolean) => {
    const key = colKey(x.col), name = isName(x.col), title = x.label || (name ? c.object.singular : colTitle(c.crm, x.col)), info = columnInfo(x.col, ctx);
    return (
      <li key={key} className="kct-colrow" data-key={on ? key : undefined} data-lifted={drag?.key === key || undefined} data-dropbefore={(on && drag?.to === i) || undefined} data-dropafter={(on && drag && i === shown.length - 1 && drag.to >= shown.length) || undefined}>
        {on && !name ? <span className="kct-grip" aria-hidden="true" onPointerDown={down(key)}><Icon name="menu" size={12} sw={1.75} /></span> : <span className="kct-grip" data-none="" />}
        {info && <AttrIcon type={name ? "text" : info.type} size={14} />}<span className="kct-colname">{title}</span>
        {on && !name && <span className="kct-colmove">
          <IconButton size="sm" icon="chevronRight" className="kct-up" label={`Move ${title} up`} disabled={i <= 1} onClick={() => set((cs) => moveColumn(cs, key, i - 1, gone))} />
          <IconButton size="sm" icon="chevronRight" className="kct-down" label={`Move ${title} down`} disabled={i >= shown.length - 1} onClick={() => set((cs) => moveColumn(cs, key, i + 2, gone))} />
        </span>}
        {name ? <span className="kct-always">Always shown</span> : <IconButton size="sm" icon={on ? "eye" : "plus"} label={on ? `Hide ${title}` : `Show ${title}`} pressed={on} onClick={() => toggle(key, !on)} />}
      </li>
    );
  };
  return (
    <div className="kct-pop kct-popwide kct-colpanel">
      <ul ref={list} className="kct-collist" aria-label={board ? "On each card" : "Columns shown"}>{shown.map((x, i) => row(x, i, true))}</ul>
      {hidden.length > 0 && <><p className="kct-sect">Hidden</p><ul className="kct-collist" aria-label="Hidden">{hidden.map((x, i) => row(x, i, false))}</ul></>}
      <button ref={add} type="button" className="kct-addattr" aria-haspopup="dialog" onClick={() => setAdding(true)}><Icon name="plus" size={14} sw={2} />{board ? "Add an attribute" : "Add a column"}</button>
      <ColumnPicker src={c.src} open={adding} anchorRef={add as RefObject<HTMLElement>} onClose={() => setAdding(false)} onPick={(col) => set((cs) => addColumn(cs, col))} shown={visibleColumns(draft.config.columns).map((x) => x.col)} onCreate={onMake} />
      {board && <div className="kct-cardopts">
        <Toggle checked={!!draft.config.boardLabels} onChange={(v) => draft.update({ boardLabels: v || undefined })} label="Show labels" description="The name of each detail beside it." />
        <Toggle checked={!!draft.config.boardEmpty} onChange={(v) => draft.update({ boardEmpty: v || undefined })} label="Show empty details" />
        <Toggle checked={!!draft.config.boardCompact} onChange={(v) => draft.update({ boardCompact: v || undefined })} label="Compact cards" description="The name and one line." />
      </div>}
    </div>
  );
}
