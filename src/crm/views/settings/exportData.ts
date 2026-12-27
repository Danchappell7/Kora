/* ============================================================
   KANBO CRM — turning records into files. Cells are written so the file
   both reads well and imports back unchanged: days as 2026-12-26, plain
   numbers, option titles, an address in a column for each of its parts,
   names of linked records with their IDs beside them (names repeat), and
   the record ID so an edited file can find its way home.
   ============================================================ */
import type { Attribute, ColumnRef, CrmEntry, CrmRecord, CrmView, Id, LocationValue, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { columnInfo, forView, resolve, type ColumnInfo, type EvalCtx } from "../../../../supabase/functions/_shared/crm/filter";
import { localDay, localTime } from "../../../../supabase/functions/_shared/crm/time";
import { countryName, formatLocation, formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import type { Crm, Src } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { csvLine, fileName, inSlices } from "../../lib/csv";
import { XLSX_MIME, xlsx, type XlsxCell, type XlsxColumn } from "../../lib/xlsx";

type Place = "line1" | "city" | "region" | "postcode" | "country";
/** One cell can't be taken apart again: "84 High Street, Unit 2, São Paulo, SP, 01310-100". */
const PLACE: [Place, string][] = [["line1", "Street"], ["city", "City"], ["region", "Region"], ["postcode", "Postcode"], ["country", "Country"]];
export interface ExportColumn { col: ColumnRef; title: string; info: ColumnInfo; /** one part of an address */ part?: Place; /** which records the names in the column before are */ ids?: true }

/** Every attribute of the object (and the list's own), or the view's columns in its order. With `ids`, the record's own and
 *  those of the records it links to ("Company > Record ID"): the import (guess.ts) knows these names. */
export function exportColumns(crm: Crm, src: Src, view?: Pick<CrmView, "config"> | null, opts: { ids?: boolean } = {}): ExportColumn[] {
  const ctx = forView(crm.evalCtx());
  const out: ExportColumn[] = [];
  const add = (col: ColumnRef, label?: string) => { const info = columnInfo(col, ctx); if (info) out.push({ col, title: label || info.title.replace(/ › /g, " > "), info }); };
  if (view) for (const c of view.config.columns) { if (!c.hidden) add(c.col, c.label); }
  else {
    const objectId = src.objectId ?? crm.list(src.listId!)?.objectId ?? "";
    const attrs = crm.attrsOf({ objectId });
    // the display name first; an object whose name is an attribute called "name" already has it
    if (!attrs.some((a) => a.slug === "name")) add({ attr: "$name" });
    if (src.listId) for (const a of crm.attrsOf(src)) add({ attr: a.id });
    for (const a of attrs) add({ attr: a.id });
    add({ attr: "$created_at" }); add({ attr: "$created_by" });
    if (src.listId) add({ attr: "$entry_created_at" });
  }
  if (opts.ids !== false && !out.some((c) => c.col.attr === "$record_id")) add({ attr: "$record_id" }, "Record ID");
  // two columns of one name (Name of the company, name of the deal) would be ambiguous: say whose
  const seen = new Map<string, number>();
  return out.flatMap((c): ExportColumn[] => {
    const k = c.title.toLowerCase(), n = (seen.get(k) ?? 0) + 1, title = n === 1 ? c.title : `${c.title} (${n})`;
    seen.set(k, n);
    if (c.info.type === "location") return PLACE.map(([part, name]) => ({ ...c, title: `${title} > ${name}`, part }));
    return c.info.type === "record" && !c.col.via?.length && opts.ids !== false ? [{ ...c, title }, { ...c, title: `${title} > Record ID`, ids: true }] : [{ ...c, title }];
  });
}
/** How many columns these are to the person who chose them: an address is one. */
export const columnsIn = (cols: readonly ExportColumn[]): number => new Set(cols.map((c) => c.col)).size;

/** A moment on this person's clock: "2026-12-26 14:05", which imports back as the same moment. */
const wall = (iso: string, tz: string): string => { const day = localDay(iso, tz); return day && iso.length > 10 ? `${day} ${localTime(iso, tz)}` : day; };
const list = (v: Value): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);

/** One cell, typed: numbers stay numbers, days are ISO, everything else is text. */
export function cellOf(c: Pick<ExportColumn, "info" | "part" | "ids">, v: Value | null | undefined, ctx: Pick<EvalCtx, "tz" | "memberName" | "record" | "listName">): XlsxCell {
  if (v === null || v === undefined || isEmpty(v)) return null;
  if (c.ids) return list(v).join("; ");
  if (c.part) { const said = typeof v === "object" && !Array.isArray(v) ? (v as LocationValue)[c.part] : undefined; return (c.part === "country" ? countryName(said) : said) || null; }
  const { info } = c, attr = info.attr;
  const type = info.type === "formula" ? attr?.config.output ?? (typeof v === "number" ? "number" : typeof v === "boolean" ? "checkbox" : "text") : info.type;
  switch (type) {
    case "number": case "currency": case "rating": return typeof v === "number" ? v : String(v);
    case "checkbox": return v === true;
    case "date": return typeof v === "string" ? v.slice(0, 10) : null;
    case "timestamp": return typeof v === "string" ? wall(v, ctx.tz) : null;
    case "interaction": return typeof v === "string" ? wall(v, ctx.tz) : attr ? formatValue(attr, v, ctx) : null;
    case "select": case "status": return list(v).map((id) => attr?.config.options?.find((o) => o.id === id)?.title).filter(Boolean).join("; ");
    case "user": return list(v).map((id) => ctx.memberName(id) ?? "").filter(Boolean).join("; ");
    case "record": return list(v).map((id) => ctx.record(id)?.name ?? "").filter(Boolean).join("; ");
    case "lists": return list(v).map((id) => ctx.listName?.(id) ?? id).join("; ");
    case "email": case "phone": case "domain": case "url": return list(v).join("; ");
    case "location": return typeof v === "object" && !Array.isArray(v) ? formatLocation(v as LocationValue) : String(v);
    case "name": return typeof v === "object" && !Array.isArray(v) && "full" in v ? v.full : String(v);
    case "strength": return attr ? formatValue(attr, v, ctx) : String(v);
    default: return Array.isArray(v) ? v.join("; ") : typeof v === "object" ? (attr ? formatValue(attr, v, ctx) : "") : String(v);
  }
}
/** The same cell as CSV text. */
export function csvText(c: { info: Pick<ColumnInfo, "type" | "attr"> }, cell: XlsxCell): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "boolean") return cell ? "Yes" : "No";
  if (typeof cell === "number") return c.info.attr?.config.percent && c.info.type === "number" ? `${+(cell * 100).toFixed(10)}%` : String(cell);
  return cell;
}
function sheetColumn(c: ExportColumn): XlsxColumn {
  const { attr } = c.info, cfg = attr?.config;
  const type = c.info.type === "formula" ? cfg?.output ?? "text" : c.info.type;
  const kind = type === "number" ? (cfg?.percent ? "percent" : "number") : type === "currency" ? "currency" : type === "rating" ? "number" : type === "checkbox" ? "bool" : type === "date" ? "date" : type === "timestamp" || type === "interaction" ? "datetime" : "text";
  return { title: c.title, kind, decimals: kind === "number" ? (type === "rating" ? 0 : cfg?.decimals) : cfg?.decimals, currency: cfg?.currency };
}

/** An evaluation context that also knows the records these columns reach but nobody has loaded yet. */
export async function reach(crm: Pick<Crm, "evalCtx" | "lists">, backend: Pick<CrmBackend, "recordsById">, rows: readonly Row[], cols: readonly { col: ColumnRef }[], known?: ReadonlyMap<Id, CrmRecord>): Promise<EvalCtx> {
  const base = crm.evalCtx();
  const got = new Map<Id, CrmRecord>(known);
  const listNames = new Map(crm.lists.map((l) => [l.id, l.name]));
  const ctx: EvalCtx = { ...base, record: (id) => got.get(id) ?? base.record(id), listName: (id) => listNames.get(id) };
  const paths = cols.map((c) => ({ via: c.col.via ?? [], last: ctx.attrs.get(c.col.attr) })).filter((p) => p.via.length || p.last?.type === "record");
  const deepest = Math.max(0, ...paths.map((p) => p.via.length + (p.last?.type === "record" ? 1 : 0)));
  for (let depth = 1; depth <= deepest; depth++) {
    const want = new Set<Id>();
    for (const p of paths) {
      const chain = [...p.via, ...(p.last?.type === "record" ? [p.last.id] : [])].slice(0, depth);
      if (chain.length < depth) continue;
      for (const row of rows) {
        let at: (CrmRecord | undefined)[] = [row.record];
        chain.forEach((attrId, i) => {
          const next: (CrmRecord | undefined)[] = [];
          for (const r of at) {
            const v = i === 0 && ctx.attrs.get(attrId)?.listId ? row.entry?.values[attrId] : r?.values[attrId];
            for (const id of Array.isArray(v) ? v : []) { const rec = ctx.record(id); if (rec) next.push(rec); else if (i === depth - 1) want.add(id); }
          }
          at = next;
        });
      }
    }
    const ids = [...want];
    for (let i = 0; i < ids.length; i += 500) for (const r of await backend.recordsById(ids.slice(i, i + 500))) got.set(r.id, r);
  }
  return ctx;
}

export interface TableFile { name: string; data: string | Uint8Array; mime: string; rows: number }
/** One table as CSV text or an Excel workbook, without freezing the page. */
export async function tableFile(q: { title: string; sheet?: string; rows: readonly Row[]; cols: ExportColumn[]; ctx: EvalCtx; format: "csv" | "xlsx"; day: string; onProgress?(done: number): void; signal?: AbortSignal }): Promise<TableFile> {
  const { cols, ctx } = q;
  if (q.format === "csv") {
    const lines = [csvLine(cols.map((c) => c.title))];
    await inSlices(q.rows, (row) => { lines.push(csvLine(cols.map((c) => csvText(c, cellOf(c, resolve(row, c.col, ctx), ctx))))); }, q);
    return { name: fileName(q.title, "csv", q.day), data: `\ufeff${lines.join("\r\n")}\r\n`, mime: "text/csv;charset=utf-8", rows: q.rows.length };
  }
  const cells: XlsxCell[][] = [];
  await inSlices(q.rows, (row) => { cells.push(cols.map((c) => cellOf(c, resolve(row, c.col, ctx), ctx))); }, q);
  return { name: fileName(q.title, "xlsx", q.day), data: await xlsx([{ name: q.sheet ?? q.title, columns: cols.map(sheetColumn), rows: cells }]), mime: XLSX_MIME, rows: q.rows.length };
}

export const entryRows = (entries: readonly CrmEntry[], record: (id: Id) => CrmRecord | undefined): Row[] => entries.flatMap((entry) => { const r = record(entry.recordId); return r ? [{ record: r, entry }] : []; });
export type { Attribute };
