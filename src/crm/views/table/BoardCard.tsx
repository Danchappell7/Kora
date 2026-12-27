/* One card on a board. Its height is known before it's drawn (boardModel.cardHeight), so everything here keeps to the same measures. */
import { memo, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import type { Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives/Icon";
import { IconButton } from "../../../components/primitives/kit";
import { useCrm } from "../../data/store";
import { AttrIcon, RecordAvatar, ValueEditor, ValueView } from "../../kit";
import { LinkStop } from "../../kit/base";
import { CrmLink } from "../../router";
import { stageAge } from "./boardModel";
import type { GridColumn } from "./GridParts";
import { CommentCount, Tick } from "./GridParts";
import { rowBehind, valueIn } from "./links";
import { stored } from "./edits";

export interface CardApi {
  slugOf(row: Row): string;
  down(e: ReactPointerEvent<HTMLElement>, id: string): void;
  click(e: React.MouseEvent<HTMLElement>, id: string): void;
  tick(id: string, shift: boolean): void;
  open(id: Id): void;
  menu(e: React.MouseEvent<HTMLElement>, id: string): void;
  focus(id: string): void;
  /** a value is being changed on the card itself */
  commit(row: Row, id: string, col: GridColumn, value: Value | null, move?: "down" | "right" | "left"): void;
  cancel(id: string): void;
  note(row: Row): void; task(row: Row): void; comments(row: Row): void;
}
export interface CardProps {
  row: Row; id: string; lines: GridColumn[]; height: number; y: number;
  days: number | null; late: boolean; stage: string; target: number | null;
  ticked: boolean; tab: boolean; lifted: boolean; landed: boolean; peeked: boolean; label: string;
  /** on its way by keyboard, not saved yet · being dragged, and only in the page so that the drag can go on */
  carried?: boolean; unseen?: boolean;
  /** names beside the details · the name and one line · the detail being changed */
  labels: boolean; compact: boolean; editing: string | null;
  comments: number; touch: boolean;
  rev: number; api: CardApi;
}
export const BoardCard = memo(function BoardCard({ row, id, height, y, ticked, tab, lifted, carried, unseen, landed, peeked, label, api, comments, touch, editing, ...rest }: CardProps) {
  return (
    <li className="kct-cardwrap" data-editing={!!editing || undefined} style={{ transform: `translateY(${y}px)`, height }} data-lifted={lifted || undefined} data-unseen={unseen || undefined} aria-hidden={unseen || undefined}>
      <div className="kct-card" data-card={id} tabIndex={tab ? 0 : -1} role="group" aria-roledescription="card" aria-label={label} data-ticked={ticked || undefined} data-landed={landed || undefined} data-carried={carried || undefined} data-peeked={peeked || undefined}
        onPointerDown={(e) => api.down(e, id)} onClick={(e) => api.click(e, id)} onContextMenu={(e) => api.menu(e, id)} onFocus={(e) => { if (e.target === e.currentTarget) api.focus(id); }}>
        {/* Tab goes through what's on the card you're on, not through every link on the board */}
        <LinkStop.Provider value={tab ? undefined : -1}><CardBody row={row} id={id} ticked={ticked} api={api} editing={editing} touch={touch} comments={comments} tab={tab} {...rest} /></LinkStop.Provider>
        {!touch && !editing && (
          <span className="kct-cardacts" data-kct-nodrag="">
            <IconButton icon="notes" size="sm" label={`Write a note on ${row.record.name || "this record"}`} tabIndex={tab ? 0 : -1} onClick={() => api.note(row)} />
            <IconButton icon="tasks" size="sm" label={`Add a task for ${row.record.name || "this record"}`} tabIndex={tab ? 0 : -1} onClick={() => api.task(row)} />
            <IconButton icon="message" size="sm" label={`Comment on ${row.record.name || "this record"}`} tabIndex={tab ? 0 : -1} onClick={() => api.comments(row)} />
          </span>
        )}
      </div>
    </li>
  );
});

type BodyProps = Pick<CardProps, "row" | "id" | "lines" | "days" | "late" | "stage" | "target" | "rev" | "ticked" | "api" | "labels" | "compact" | "editing" | "comments" | "touch"> & { tab?: boolean };
function CardBody({ row, id, lines, days, late, stage, target, ticked, api, rev, labels, compact, editing, comments, touch, tab }: BodyProps) {
  const { record } = row, name = record.name || "Unnamed";
  const age = days == null ? "" : `${days === 0 ? "Arrived today" : `${days} ${days === 1 ? "day" : "days"} in ${stage}`}${target ? `. The target is ${target} ${target === 1 ? "day" : "days"}` : ""}`;
  return (
    <>
      <div className="kct-cardhead">
        <RecordAvatar record={record} size={18} />
        <CrmLink to={{ page: "record", slug: api.slugOf(row), id: record.id }} className="kct-cardname" tabIndex={-1} draggable={false} title={name}>{name}</CrmLink>
        {compact && days != null && <span className="kct-cardage" data-late={late || undefined} title={age}>{late && <span className="sr-only">Over its target: </span>}{stageAge(days)}</span>}
        {comments > 0 && <CommentCount n={comments} name={name} onOpen={() => api.comments(row)} tabbable={tab} />}
        <span className="kct-cardtick" data-kct-nodrag=""><Tick checked={ticked} label={`Select ${name}`} onToggle={(shift) => api.tick(id, shift)} /></span>
      </div>
      {lines.map((col) => <CardLine key={col.key} col={col} row={row} id={id} rev={rev} api={api} label={labels} editing={editing === col.key} touch={touch} />)}
      {days != null && !compact && (
        <div className="kct-cardfoot" data-late={late || undefined} title={age}>
          <Icon name="clock" size={12} sw={1.75} /><span>{stageAge(days)}</span>{late && <span className="kct-late">Over {target} {target === 1 ? "day" : "days"}</span>}
        </div>
      )}
    </>
  );
}
const CardLine = memo(function CardLine({ col, row, id, api, label, editing, touch }: { col: GridColumn; row: Row; id: string; rev: number; api: CardApi; label: boolean; editing: boolean; touch: boolean }) {
  const ctx = useCrm().evalCtx(), box = useRef<HTMLDivElement>(null), value = valueIn(row, col, ctx), bare = isEmpty(value) && col.info?.type !== "checkbox";
  const to = editing ? rowBehind(row, col, ctx) : null;
  return (
    <div ref={box} className="kct-cardline" data-line={col.key} data-edits={(col.editable && !touch) || undefined}>
      <span className="kct-cardicon" data-tip={label ? undefined : col.title} aria-hidden="true">{col.info && <AttrIcon type={col.info.type} size={13} />}</span>
      {label ? <span className="kct-cardlabel" title={col.title}>{col.title}</span> : <span className="sr-only">{col.title}:</span>}
      {to && "row" in to && col.attr ? (
        <span className="kct-cardedit" data-kct-editor="" data-kct-nodrag="">
          <ValueEditor attr={col.attr} value={stored(to.row, col.attr)} recordId={to.row.record.id} anchorRef={box} autoFocus onCommit={(v, move) => api.commit(row, id, col, v, move)} onCancel={() => api.cancel(id)} />
        </span>
      ) : <span className="kct-cardvalue" data-bare={bare || undefined}>{bare ? (label ? <><span aria-hidden="true">–</span><span className="sr-only">Empty</span></> : <>{col.title}<span className="sr-only"> is empty</span></>) : <ValueView col={col.col} row={row} compact onOpenRecord={api.open} format={col.format} />}</span>}
    </div>
  );
});

/** What follows the pointer: the card itself, or a small pile when there are several. */
export function DragGhost({ width, count, children }: { width: number; count: number; children: ReactNode }) {
  return (
    <div className="kct-ghost" style={{ width }} data-many={count > 1 || undefined}>
      <div className="kct-card">{children}</div>
      {count > 1 && <span className="kct-ghostn">{count}</span>}
    </div>
  );
}
export { CardBody };
