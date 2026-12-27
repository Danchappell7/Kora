/* What a table and a board both need to know about the thing on screen: whose rows, which attributes, who may do what. */
import { useMemo } from "react";
import { CLOSED, columnInfo } from "../../../../supabase/functions/_shared/crm/filter";
import type { Attribute, ColumnRef, CrmList, CrmObject, Id, Level, Row, Values } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm, EvalCtx, Src } from "../../contracts";
import { colTitle } from "../../kit/ColumnPicker";
import { nameAttrOf } from "../../kit/RecordPicker";
import { colKey, defaultWidth, isName, visibleColumns } from "./columns";
import { editableAttr } from "./cellText";
import { isListAttr, prefillFrom, stored } from "./edits";
import type { GridColumn } from "./GridParts";
import type { BoardConfig } from "./boardModel";

export interface Collection {
  crm: Crm; src: Src; key: string;
  object: CrmObject; list: CrmList | null;
  /** record attributes, then the list's own */ attrs: Attribute[]; attrMap: Map<Id, Attribute>;
  nameAttr: Attribute | null;
  /** on the records; on the list (or the object, without a list) */ recordLevel: Level; level: Level;
  canEdit(attr: Attribute): boolean;
}

export function useCollectionInfo(crm: Crm, object: CrmObject, list: CrmList | null): Collection {
  return useMemo(() => {
    const src: Src = list ? { listId: list.id } : { objectId: object.id };
    const own = crm.attrsOf({ objectId: object.id }), attrs = list ? [...own, ...crm.attrsOf({ listId: list.id })] : own;
    const recordLevel = crm.level({ objectId: object.id }), level = list ? crm.level({ listId: list.id }) : recordLevel;
    return {
      crm, src, key: list ? `l:${list.id}` : `o:${object.id}`, object, list, attrs, attrMap: new Map(attrs.map((a) => [a.id, a])),
      nameAttr: nameAttrOf(crm, object.id) ?? null, recordLevel, level,
      canEdit: (a) => (isListAttr(a) ? level : recordLevel) >= 2,
    };
  }, [crm, object, list]);
}

/** Is there anything to draw in this column? Not once its attribute is deleted or archived, nor through a relationship to something this person can't
 *  open (Crm.attrsOf leaves those out): every cell would say "Not available". */
export function columnOnShow(c: Pick<Collection, "attrMap">, col: ColumnRef, ctx: EvalCtx): boolean {
  const info = columnInfo(col, ctx), first = col.via?.[0] ?? info?.attr?.id;
  return !!info && (!first || c.attrMap.has(first));
}
/** The view's columns, ready to draw. */
export function gridColumns(c: Collection, config: BoardConfig, ctx: EvalCtx): GridColumn[] {
  const out: GridColumn[] = [];
  for (const v of visibleColumns(config.columns)) {
    const name = isName(v.col), info = columnInfo(v.col, ctx);
    if (!name && !columnOnShow(c, v.col, ctx)) continue;
    // something of a linked record is edited there, when you may change that kind of record
    const linked = !!v.col.via?.length, attr = !linked ? editableAttr(v.col, info, c.nameAttr) : info?.viaTarget ? info.attr ?? linkedName(c, v.col) : null;
    out.push({
      key: colKey(v.col), col: v.col, info, attr, editable: !!attr && (linked ? !!attr.objectId && c.crm.level({ objectId: attr.objectId }) >= 2 : c.canEdit(attr)),
      ...(linked ? { linked } : {}), ...(v.format ? { format: v.format } : {}),
      title: v.label || (name ? c.object.singular : colTitle(c.crm, v.col)),
      width: v.width ?? defaultWidth(info?.type, name), calc: v.calc ?? (name ? "count" : "none"),
    });
  }
  return out;
}

/** Company › Name: the name attribute of what the link leads to, when that's one kind of record. */
const linkedName = (c: Collection, col: ColumnRef): Attribute | null => { const to = c.crm.attr(col.via![col.via!.length - 1])?.config.objects ?? []; return to.length === 1 ? nameAttrOf(c.crm, to[0]) ?? null : null; };

/** What a new row in this view (and this group) starts with, split between the record and its place in the list. */
export function startingValues(c: Collection, config: BoardConfig, group?: { attr: Attribute; key: string } | null): { record: Values; entry: Values } {
  const record: Values = {}, entry: Values = {};
  const put = (attr: Attribute, value: Values[string]) => { (isListAttr(attr) ? entry : record)[attr.id] = value; };
  for (const p of prefillFrom(config.filter, c.crm.me.id, c.attrMap)) if (c.canEdit(p.attr)) put(p.attr, p.value);
  if (group && group.key && group.key !== CLOSED) put(group.attr, group.attr.multi || group.attr.type === "record" ? [group.key] : group.attr.type === "checkbox" ? group.key === "true" : ["number", "rating", "currency"].includes(group.attr.type) && !Number.isNaN(Number(group.key)) ? Number(group.key) : group.key);
  return { record, entry };
}
/** Attributes whose groups are worth starting a row in (their key is a value). */
export const groupTakesNew = (a: Attribute | null | undefined): a is Attribute => !!a && ["select", "status", "user", "record", "checkbox", "rating"].includes(a.type) && !a.config.ai;

export const directAttr = (c: Collection, col: ColumnRef | null | undefined): Attribute | null => (col && !col.via?.length ? c.attrMap.get(col.attr) ?? null : null);
export const recordIdsOf = (rows: Row[]): Id[] => [...new Set(rows.map((r) => r.record.id))];
/** Why "everything" has to wait: some of it isn't here. */
export const STILL_LOADING = "Not everything has loaded yet. Try again in a moment.";
export { stored };
export const plural = (n: number, o: Pick<CrmObject, "singular" | "plural">): string => `${n.toLocaleString("en-GB")} ${(n === 1 ? o.singular : o.plural).toLowerCase()}`;
