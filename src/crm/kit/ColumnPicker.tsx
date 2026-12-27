/* ============================================================
   KANBO CRM KIT: choosing an attribute, from the thing itself or through a
   relationship ("Company › Domains"). The arrow beside a relationship, or the
   right arrow key, goes inside it; searching looks one level in as well.
   ============================================================ */
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { columnInfo } from "../../../supabase/functions/_shared/crm/filter";
import { sinceAttr, type Attribute, type ColumnRef, type Id, type PseudoAttr } from "../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo, Crm, Src } from "../contracts";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { Pop } from "./base";
import { AttrIcon } from "./atoms";
import { PickList, type PickItem } from "./PickList";
import type { ColumnPickerProps } from "./types";

export const colKey = (c: ColumnRef): string => [...(c.via ?? []), c.attr].join(">");
export const parseColKey = (k: string): ColumnRef => { const p = k.split(">"); return p.length > 1 ? { attr: p[p.length - 1], via: p.slice(0, -1) } : { attr: p[0] }; };
/** "Company › Domains": the whole way there. */
export function colTitle(crm: Crm, col: ColumnRef): string {
  const own = col.attr.startsWith("$") ? pseudoTitle(crm, col) : crm.attr(col.attr)?.title ?? "Deleted attribute";
  return [...(col.via ?? []).map((id) => crm.attr(id)?.title ?? "Deleted attribute"), own].join(" › ");
}
const PSEUDO_TITLES: Record<PseudoAttr, string> = {
  $name: "Name", $created_at: "Created at", $created_by: "Created by", $updated_at: "Last changed", $record_id: "Record ID", $next_task: "Next task", $lists: "Lists",
  $entry_created_at: "Added to list at", $entry_created_by: "Added to list by",
};
function pseudoTitle(crm: Crm, col: ColumnRef): string { return columnInfo(col, crm.evalCtx())?.title || PSEUDO_TITLES[col.attr as PseudoAttr] || "Column"; }

const MAX_HOPS = 3;
interface Level { src: Src; via: Id[] }
/** The columns one level offers, in groups. */
function columnsAt(crm: Crm, at: Level, filter?: (i: ColumnInfo) => boolean, since?: boolean): PickItem[] {
  const ctx = crm.evalCtx();
  const out: PickItem[] = [];
  const list = at.src.listId ? crm.list(at.src.listId) : undefined;
  const objectId = at.src.objectId ?? list?.objectId;
  const object = objectId ? crm.object(objectId) : undefined;
  const add = (attr: ColumnRef["attr"], group: string, a?: Attribute): boolean => {
    const col: ColumnRef = at.via.length ? { attr, via: at.via } : { attr };
    const info = columnInfo(col, ctx);
    if (!info) return false;
    const inside = a?.type === "record" && at.via.length < MAX_HOPS && !!a.config.objects?.length;
    const ok = !filter || filter(info);
    if (!ok && !inside) return false;
    out.push({ id: colKey(col), label: a?.title ?? pseudoTitle(crm, { attr }), keywords: a?.slug.replace(/_/g, " "), group, drill: inside, lead: <AttrIcon type={info.type} />, meta: ok ? undefined : <span className="kck-sr">open to choose from it</span> });
    return true;
  };
  if (list) {
    for (const a of crm.attrsOf({ listId: list.id })) { add(a.id, list.name, a); if (since && a.type === "status") add(sinceAttr(a.id), list.name); }
    add("$entry_created_at", list.name); add("$entry_created_by", list.name);
  }
  if (object) {
    const attrs = crm.attrsOf({ objectId: object.id });
    const named = add("$name", object.singular);
    for (const a of attrs) if (a.type !== "interaction" && a.type !== "strength" && !(named && a.slug === "name")) { add(a.id, object.singular, a); if (since && a.type === "status") add(sinceAttr(a.id), object.singular); }
    for (const a of attrs) if (a.type === "interaction" || a.type === "strength") add(a.id, "Email and meetings", a);
    for (const p of ["$next_task", "$lists", "$created_at", "$created_by", "$updated_at", "$record_id"] as const) add(p, "Kept by Kanbo");
  }
  return out;
}

export interface ColumnPickBodyProps { src: Src; onPick(col: ColumnRef): void; filter?(info: ColumnInfo): boolean; onCreate?(typed?: string): void; onDone(): void; inputRef?: RefObject<HTMLInputElement>; current?: ColumnRef | null; /** no relationships: this level only */ flat?: boolean; /** "Time in stage" too, where it can be worked out */ since?: boolean; /** the columns on screen already */ shown?: ColumnRef[] }
export function ColumnPickBody({ src, onPick, filter, onCreate, onDone, inputRef, current, flat, since, shown }: ColumnPickBodyProps) {
  const crm = useCrm();
  const [path, setPath] = useState<Id[]>(() => current?.via ?? []);
  const [q, setQ] = useState("");
  const own = useRef<HTMLInputElement>(null);
  const field = inputRef ?? own;
  const levelOf = (via: Id[]): Level | null => {
    if (!via.length) return { src, via };
    const objectId = crm.attr(via[via.length - 1])?.config.objects?.[0];
    return objectId ? { src: { objectId }, via } : null;
  };
  const level = levelOf(path) ?? { src, via: [] };
  const here = useMemo(() => { const cols = columnsAt(crm, level, filter, since); return flat ? cols.filter((c) => { const i = columnInfo(parseColKey(c.id), crm.evalCtx()); return !!i && (!filter || filter(i)); }).map((c) => ({ ...c, drill: false })) : cols; }, /* eslint-disable-line react-hooks/exhaustive-deps */ [crm, path, filter, flat, since]);
  const items = useMemo<PickItem[]>(() => {
    const on = new Set([...(current ? [current] : []), ...(shown ?? [])].map(colKey)), typed = q.trim();
    let all = here;
    if (q.trim() && !flat) {
      const inner = here.filter((c) => c.drill).flatMap((c) => {
        const col = parseColKey(c.id), next = levelOf([...(col.via ?? []), col.attr]);
        return next ? columnsAt(crm, next, filter, since).map((x) => ({ ...x, label: `${c.label} › ${x.label}`, group: "Through a relationship" })) : [];
      });
      all = [...here, ...inner];
    }
    return [...all.map((i) => on.has(i.id) ? { ...i, on: true, ...(shown && !i.drill ? { meta: "showing" } : {}) } : i), ...(onCreate && !path.length ? [{ id: "new", always: true, label: typed ? `New attribute “${typed}”` : "New attribute", lead: <Icon name="plus" size={16} sw={1.75} /> }] : [])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, q, current, onCreate, crm, filter, flat, since, shown]);
  const drill = (i: PickItem) => { const c = parseColKey(i.id); setPath([...(c.via ?? []), c.attr]); setQ(""); };
  const back = () => { setPath((p) => p.slice(0, -1)); setQ(""); };
  // a new level is a new list: keep typing in it
  const depth = useRef(path.length);
  useLayoutEffect(() => { if (depth.current !== path.length) { depth.current = path.length; field.current?.focus({ preventScroll: true }); } }, [path, field]);
  return (
    <PickList key={path.join(">")} label="Attributes" placeholder={path.length ? `Search ${crm.attr(path[path.length - 1])?.title.toLowerCase() ?? ""}` : "Search attributes"} items={items} query={q} onQuery={setQ} ownFilter inputRef={field}
      header={path.length > 0 && (
        <button type="button" className="kck-crumb" onClick={back} aria-label={`Back from ${path.map((id) => crm.attr(id)?.title).join(", ")}`}>
          <Icon name="chevronLeft" size={14} sw={1.75} /><span>{path.map((id) => crm.attr(id)?.title ?? "…").join(" › ")}</span>
        </button>
      )}
      onDrill={flat ? undefined : drill} onBack={path.length ? back : undefined}
      onPick={(i) => {
        if (i.id === "new") { onDone(); onCreate?.(q.trim() || undefined); return; }
        const col = parseColKey(i.id), info = columnInfo(col, crm.evalCtx());
        if (i.drill && filter && info && !filter(info)) { drill(i); return; }
        onPick(col); onDone();
      }}
      onTab={() => onDone()} />
  );
}

export function ColumnPicker({ src, onPick, anchorRef, open, onClose, filter, onCreate, shown, since = true }: ColumnPickerProps) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={onClose} label="Choose an attribute" initialFocus={field} width="min(300px, calc(100vw - 16px))">
      {open && <ColumnPickBody src={src} onPick={onPick} filter={filter} onCreate={onCreate} shown={shown} since={since} onDone={onClose} inputRef={field} />}
    </Pop>
  );
}
