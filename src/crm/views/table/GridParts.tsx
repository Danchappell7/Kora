/* ============================================================
   KANBO CRM tables: the pieces of the grid that repeat. Each row is
   memoised on plain values, so scrolling draws only rows that arrive
   and moving the cursor redraws only the rows it leaves and enters.
   ============================================================ */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { Attribute, Calc, ColumnFormat, ColumnRef, Id, OptionColor, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo } from "../../contracts";
import { AttrIcon, OptionPill, RecordAvatar, ValueEditor, ValueView } from "../../kit";
import { LinkStop } from "../../kit/base";
import { CrmLink } from "../../router";
import { Icon } from "../../../components/primitives/Icon";
import type { ColLayout } from "./columns";
import type { ArrangedGroup, Line } from "./lines";
import { useCrm } from "../../data/store";
import { rowBehind } from "./links";
import { stored } from "./edits";

export interface GridColumn {
  key: string; col: ColumnRef; info: ColumnInfo | null;
  /** what the heading says: its own label, or the attribute's title (with the way there: "Company › Domains") */
  title: string;
  /** the attribute a cell here edits; null: look, don't touch */
  attr: Attribute | null; editable: boolean;
  width: number; calc: Calc;
  /** what it shows belongs to a linked record, and is edited there */ linked?: boolean;
  /** how this view shows its numbers or dates */ format?: ColumnFormat;
}

/** What rows ask of the grid; one object for its whole life. */
export interface CellApi {
  slugOf(row: Row): string;
  open(id: Id): void;
  /** from the eye on its name: open beside, or away again */
  peek(row: Row): void;
  tick(id: string, shift: boolean): void;
  commit(row: Row, column: GridColumn, value: Value | null, move?: "down" | "right" | "left"): void;
  cancelEdit(): void;
  toggleGroup(key: string): void;
  tickGroup(group: ArrangedGroup): void;
  groupMenu(lineKey: string, el: HTMLElement): void;
  startNew(lineKey: string): void;
  startFill(e: React.PointerEvent<HTMLElement>): void;
  comments(row: Row): void;
}

const CellValue = memo(function CellValue({ col, row, open, format }: { col: ColumnRef; row: Row; format?: ColumnFormat; open?: (id: Id) => void; /** links it reads may have changed */ rev: number }) {
  return <ValueView col={col} row={row} compact onOpenRecord={open} format={format} />;
});

export interface GridRowProps {
  line: Extract<Line, { kind: "row" }>; r: number; top: number; h: number; gutter: number;
  layout: ColLayout; columns: GridColumn[]; from: number; to: number;
  ticked: boolean;
  /** the active cell's column in this row, or -1; `tab`: it's the grid's one tab stop */
  active: number; tab: number;
  /** the selected range's columns in this row (-1: none), and whether this row is its first or last */
  s0: number; s1: number; sTop: boolean; sBottom: boolean; handle: boolean;
  /** would be filled if the handle were let go now */
  filling: boolean;
  editing: boolean; editText: string | undefined;
  rev: number; api: CellApi; peeked: boolean;
  /** open comments on it */ comments: number;
}

export const GridRow = memo(function GridRow(p: GridRowProps) {
  const { line, r, top, h, layout, columns, from, to, ticked, active, tab, s0, s1, editing, api, gutter, rev } = p;
  const { row } = line, { record } = row;
  const cell = (c: number) => {
    const column = columns[c], box = layout.boxes[c];
    if (!column || !box) return null;
    const sel = c >= s0 && c <= s1 && s0 >= 0;
    const isActive = c === active;
    const edges = sel ? `${p.sTop ? "t" : ""}${p.sBottom ? "b" : ""}${c === s0 ? "l" : ""}${c === s1 ? "r" : ""}` : undefined;
    const editingHere = editing && isActive;
    return (
      <div key={column.key} role="gridcell" className="kct-cell" data-r={r} data-c={c} aria-colindex={c + 1} tabIndex={c === tab ? 0 : -1}
        data-type={column.info?.type === "formula" ? column.info.attr?.config.output ?? "formula" : column.info?.type} data-active={isActive || undefined} data-sel={sel || undefined} data-edges={edges || undefined} data-fill={(p.filling && sel) || undefined}
        data-editing={editingHere || undefined} aria-readonly={!column.editable || undefined} aria-selected={sel || undefined}
        style={{ left: box.x, width: box.w }}>
        {editingHere && column.attr
          ? <EditCell column={column} row={row} text={p.editText} api={api} />
          : <CellValue col={column.col} row={row} rev={rev} format={column.format} open={isActive ? api.open : undefined} />}
        {p.handle && c === s1 && !editing && <span className="kct-handle" data-kct-nocell="" aria-hidden="true" onPointerDown={api.startFill} />}
      </div>
    );
  };
  const mids: ReactNode[] = [];
  for (let c = Math.max(1, from); c < to; c++) mids.push(cell(c));
  if (active > 0 && (active < from || active >= to)) mids.push(cell(active));
  const name = columns[0], nameActive = active === 0, nameSel = s0 === 0;
  const nameEdges = nameSel ? `${p.sTop ? "t" : ""}${p.sBottom ? "b" : ""}l${s1 === 0 ? "r" : ""}` : undefined;
  const label = record.name || "Unnamed";
  return (
    <LinkStop.Provider value={-1}>
    <div role="row" className="kct-row" aria-rowindex={r + 2} aria-selected={ticked} data-ticked={ticked || undefined} data-peeked={p.peeked || undefined} data-on={active >= 0 || undefined} data-lift={(active >= 0 && editing) || p.handle || undefined} style={{ top, height: h, width: layout.total }}>
      <div className="kct-pin" style={{ width: layout.pinned }}>
        <span className="kct-gutter" style={{ width: gutter }} data-kct-nocell="">
          <span className="kct-n" aria-hidden="true">{line.n}</span>
          <Tick checked={ticked} label={`Select ${label}`} onToggle={(shift) => api.tick(line.id, shift)} />
        </span>
        <div role="rowheader" className="kct-cell kct-name" data-r={r} data-c={0} aria-colindex={1} tabIndex={tab === 0 ? 0 : -1}
          data-active={nameActive || undefined} data-sel={nameSel || undefined} data-edges={nameEdges || undefined} data-fill={(p.filling && nameSel) || undefined}
          data-editing={(editing && nameActive) || undefined} style={{ width: layout.pinned - gutter }}>
          {editing && nameActive && name?.attr ? <EditCell column={name} row={row} text={p.editText} api={api} /> : (
            <>
              <RecordAvatar record={record} size={20} />
              <CrmLink to={{ page: "record", slug: api.slugOf(row), id: record.id }} className="kct-link" tabIndex={-1} draggable={false} data-empty={!record.name || undefined}>{label}</CrmLink>
              {p.comments > 0 && <CommentCount n={p.comments} name={label} onOpen={() => api.comments(row)} />}
              <button type="button" className="kct-peek" tabIndex={-1} data-kct-nocell="" aria-label={`Open ${label} beside the table`} data-tip="Open beside (Space)" onClick={() => api.peek(row)}><Icon name="eye" size={14} sw={1.75} /></button>
            </>
          )}
          {p.handle && s1 === 0 && !editing && <span className="kct-handle" data-kct-nocell="" aria-hidden="true" onPointerDown={api.startFill} />}
        </div>
      </div>
      {mids}
    </div>
    </LinkStop.Provider>
  );
});

/** How many comments are open on a record (or on its place in the list). Opens them beside the page. */
export function CommentCount({ n, name, onOpen, tabbable }: { n: number; name: string; onOpen(): void; tabbable?: boolean }) {
  return (
    <button type="button" className="kct-says" tabIndex={tabbable ? 0 : -1} data-kct-nocell="" data-kct-nodrag="" aria-label={`${n} ${n === 1 ? "comment" : "comments"} on ${name}`} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
      <Icon name="message" size={12} sw={1.75} /><span>{n > 99 ? "99+" : n}</span>
    </button>
  );
}

function EditCell({ column, row, text, api }: { column: GridColumn; row: Row; text: string | undefined; api: CellApi }) {
  const box = useRef<HTMLDivElement>(null), crm = useCrm();
  const to = rowBehind(row, column, crm.evalCtx()), at = "row" in to ? to.row : row;
  return (
    <div ref={box} className="kct-edit" data-kct-editor="">
      <LinkStop.Provider value={undefined}><ValueEditor attr={column.attr!} value={stored(at, column.attr!)} recordId={at.record.id} initialText={text} anchorRef={box} autoFocus
        onCommit={(v, move) => api.commit(row, column, v, move)} onCancel={api.cancelEdit} /></LinkStop.Provider>
    </div>
  );
}

/** The square at the start of a row, a group and the heading. */
export function Tick({ checked, mixed, label, onToggle, tabbable }: { checked: boolean; mixed?: boolean; label: string; onToggle(shift: boolean): void; tabbable?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={mixed ? "mixed" : checked} aria-label={label} className="kct-tick" data-on={checked || mixed || undefined} tabIndex={tabbable ? 0 : -1}
      onClick={(e) => { e.stopPropagation(); onToggle(e.shiftKey); }} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}>
      <span className="kct-box" aria-hidden="true">{mixed ? <span className="kct-dash" /> : checked && <Icon name="check" size={11} sw={3} />}</span>
    </button>
  );
}

export interface GroupRowProps {
  line: Extract<Line, { kind: "group" }>; r: number; top: number; h: number; layout: ColLayout; from: number; to: number;
  tab: boolean; active: boolean; calcs: { c: number; text: string; name: string }[]; ticked: "all" | "some" | "none"; gutter: number; pill: boolean; api: CellApi; canTick: boolean;
  /** more may still come: that's how many are in it so far */ partial?: boolean;
}
export const GroupRow = memo(function GroupRow({ line, r, top, h, layout, from, to, tab, active, calcs, ticked, gutter, pill, api, canTick, partial }: GroupRowProps) {
  const { group, collapsed } = line;
  return (
    <div role="row" className="kct-row kct-group" aria-rowindex={r + 2} style={{ top, height: h, width: layout.total }}>
      <div className="kct-pin" style={{ width: layout.pinned }}>
        {canTick && group.rows.length > 0
          ? <span className="kct-gutter" style={{ width: gutter }} data-kct-nocell=""><Tick checked={ticked === "all"} mixed={ticked === "some"} label={`Select everything in ${group.label}`} onToggle={() => api.tickGroup(group)} /></span>
          : <span className="kct-gutter" style={{ width: gutter }} />}
        <div role="gridcell" aria-colindex={1} className="kct-ghead">
          <button type="button" className="kct-gbtn" data-r={r} data-c={0} data-active={active || undefined} tabIndex={tab ? 0 : -1} aria-expanded={!collapsed} onClick={() => api.toggleGroup(group.key)}>
            <span className="kct-chev" data-open={!collapsed || undefined} aria-hidden="true"><Icon name="chevronRight" size={14} sw={2} /></span>
            {pill && group.color ? <OptionPill option={{ title: group.label, color: group.color as OptionColor }} size="sm" /> : <span className="kct-glabel">{group.label}</span>}
            <span className="kct-count">{group.rows.length.toLocaleString("en-GB")}{partial && "…"}</span>
          </button>
          <button type="button" className="kct-gmore" tabIndex={-1} data-kct-nocell="" aria-haspopup="menu" aria-label={`Options for ${group.label}`} onClick={(e) => api.groupMenu(line.key, e.currentTarget)}><Icon name="more" size={14} sw={1.75} /></button>
        </div>
      </div>
      {calcs.filter((x) => x.c > 0 && x.c >= from && x.c < to).map((x) => (
        <div key={x.c} role="gridcell" aria-colindex={x.c + 1} className="kct-gcalc" style={{ left: layout.boxes[x.c].x, width: layout.boxes[x.c].w }}><span className="kct-calcname">{x.name}</span> {x.text}</div>
      ))}
    </div>
  );
});

export interface NewRowProps {
  line: Extract<Line, { kind: "new" }>; r: number; top: number; h: number; layout: ColLayout; gutter: number; label: string; tab: boolean; active: boolean; open: boolean;
  api: CellApi;
  /** the row's own form: a name to type, or a record to pick. It closes itself */
  form: (group: string | undefined, close: (refocus: boolean) => void) => ReactNode;
  onClose(refocus: boolean): void;
}
export function NewRow({ line, r, top, h, layout, gutter, label, tab, active, open, api, form, onClose }: NewRowProps) {
  return (
    <div role="row" className="kct-row kct-new" aria-rowindex={r + 2} style={{ top, height: h, width: layout.total }}>
      <div className="kct-pin" style={{ width: layout.pinned }} role="gridcell" aria-colindex={1}>
        {open ? <div className="kct-newform" data-kct-editor="" style={{ paddingLeft: gutter }}>{form(line.group, onClose)}</div> : (
          <button type="button" className="kct-newbtn" data-r={r} data-c={0} data-active={active || undefined} tabIndex={tab ? 0 : -1} onClick={() => api.startNew(line.key)}>
            <span className="kct-gutter" style={{ width: gutter }}><Icon name="plus" size={14} sw={2} /></span>{label}
          </button>
        )}
      </div>
    </div>
  );
}

/** Typing a name makes a record; Enter leaves the field ready for the next one, Tab goes on to fill in the one just made. */
export function NewNameForm({ placeholder, onCreate, close, canFill }: { placeholder: string; onCreate(name: string, fill?: boolean): Promise<boolean>; close(refocus: boolean): void; canFill?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); live.current = true; return () => { live.current = false; }; }, []);
  const save = async (again: boolean, fill = false) => {
    const name = text.trim();
    if (!name) { close(true); return; }
    if (busy) return;
    setBusy(true); setText("");
    const ok = await onCreate(name, fill);
    if (!live.current) return;
    setBusy(false);
    if (!ok) { setText((t) => t || name); input.current?.focus({ preventScroll: true }); }   // what was typed comes back
    else if (!again) close(false);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); void save(true); }
    else if (e.key === "Tab" && !e.shiftKey && canFill && text.trim()) { e.preventDefault(); void save(false, true); }
    else if (e.key === "Escape") { e.preventDefault(); close(true); }
  };
  return (
    <input ref={input} className="kct-newinput" value={text} placeholder={placeholder} aria-label={placeholder} autoComplete="off" spellCheck={false} data-focus-ring="none"
      onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} onBlur={() => { if (text.trim() && !busy) void save(false); else if (!busy) close(false); }} />
  );
}

/* ---------------- the heading ---------------- */
export interface HeadCellProps {
  column: GridColumn; c: number; style: CSSProperties; tab: boolean; active: boolean;
  sort: { dir: "asc" | "desc"; n: number | null } | null; filtered: boolean;
  open: boolean; dragging: boolean; relabelling: boolean;
  onOpen(el: HTMLElement): void; onRelabel(v: string | null): void;
  onDragStart?(e: React.PointerEvent<HTMLElement>): void; onResizeStart?(e: React.PointerEvent<HTMLElement>): void; onFit?(): void;
}
export function HeadCell({ column, c, style, tab, active, sort, filtered, open, dragging, relabelling, onOpen, onRelabel, onDragStart, onResizeStart, onFit }: HeadCellProps) {
  return (
    <div role="columnheader" aria-colindex={c + 1} aria-sort={sort ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className="kct-hcell" data-name={c === 0 || undefined} data-open={open || undefined} data-dragging={dragging || undefined} style={style}>
      {relabelling ? <RelabelInput value={column.title} onDone={onRelabel} /> : (
        <button type="button" className="kct-hbtn" data-r={-1} data-c={c} data-active={active || undefined} tabIndex={tab ? 0 : -1} aria-haspopup="menu" aria-expanded={open} title={column.title}
          onPointerDown={onDragStart} onClick={(e) => onOpen(e.currentTarget)}>
          {column.info && <span className="kct-hicon" aria-hidden="true"><AttrIcon type={c === 0 ? "text" : column.info.type} size={14} /></span>}
          <HeadText column={column} />
          {column.info?.attr?.config.ai && <span className="kct-hmark" title="Filled by AI"><Icon name="sparkles" size={12} sw={1.75} /></span>}
          {filtered && <span className="kct-hmark" data-on=""><Icon name="filter" size={12} sw={2} /><span className="sr-only">Filtered</span></span>}
          {sort && <span className="kct-hmark" data-on="" data-dir={sort.dir}><Icon name="arrowRight" size={12} sw={2} />{sort.n != null && <span className="kct-hn">{sort.n}</span>}</span>}
        </button>
      )}
      {onResizeStart && <span className="kct-resize" role="separator" aria-orientation="vertical" aria-label={`Width of ${column.title}`} aria-valuenow={column.width} onPointerDown={onResizeStart} onDoubleClick={onFit} />}
    </div>
  );
}
/** "Associated company › Description": when it doesn't fit, the way there gives up its letters first, so two of them side by side can be told apart. */
function HeadText({ column }: { column: GridColumn }) {
  const at = column.linked ? column.title.lastIndexOf(" › ") : -1;
  if (at < 0) return <span className="kct-htext">{column.title}</span>;
  return <span className="kct-htext" data-way=""><span className="kct-hway">{column.title.slice(0, at)}</span><span className="kct-hsep"> › </span><span className="kct-hlast">{column.title.slice(at + 3)}</span></span>;
}
function RelabelInput({ value, onDone }: { value: string; onDone(v: string | null): void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const end = (v: string | null) => { if (done.current) return; done.current = true; onDone(v); };
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }); ref.current?.select(); }, []);
  return (
    <input ref={ref} className="kct-relabel" value={text} aria-label="Column label" maxLength={80} data-kct-editor="" data-focus-ring="none" onChange={(e) => setText(e.target.value)} onBlur={() => end(text)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); end(text); } else if (e.key === "Escape") { e.preventDefault(); end(null); } }} />
  );
}

/** The line that runs along the top while there's more to come. It's only said if that takes a while: a search reads on for a moment after every letter. */
export function Progress({ sofar }: { sofar: number }) {
  const [say, setSay] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setSay(true), 1000); return () => window.clearTimeout(t); }, []);
  return <div className="kct-progress" role="status">{say && <span className="sr-only">Loading. {sofar.toLocaleString("en-GB")} so far.</span>}</div>;
}
