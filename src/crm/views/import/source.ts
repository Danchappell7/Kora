/* The file as chosen: its bytes, how they were read, and the rows. Mapping choices are remembered per set of columns. */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { decodeText, detectDelimiter, detectEncoding, guardCell, looksBinary, parseCsvChunked, type Delimiter, type Encoding } from "../../lib/csv";
import { isZip, readXlsx } from "../../lib/readXlsx";
import { allIn } from "./amounts";
import { sharesOf } from "./guess";
import { headerRow } from "./read";
import { uniqueNames } from "../../lib/xlsx";
import { laneOf, type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type Plan } from "./engine";

export const MAX_ROWS = 50_000;
export const MAX_BYTES = 80 * 1024 * 1024;

export interface Source {
  name: string; size: number; bytes: Uint8Array | null; text: string;
  encoding: Encoding; delimiter: Delimiter;
  rows: string[][]; /** each row's number in the file */ nums: number[];
  /** an Excel file: its sheets, and the one being read */ sheets?: string[]; sheet?: number;
  /** the sheets Excel hides (not read), and the numbers of the rows it hides (which are) */ unseen?: string[]; hidden?: ReadonlySet<number>;
  /** the file had more rows than an object can hold */ cut: boolean;
  /** nobody said what the rows are: Kanbo worked it out from the file */ guessed?: boolean;
  /** what the rows look like they are, when that isn't where they're going */ looksLike?: { objectId: Id; listId: Id | null };
  /** the row with the column names; -1 when there isn't one */
  header: number;
}

export function readBytes(file: Blob): Promise<Uint8Array> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => fail(new Error("That file couldn't be read. Check it's still there, and try again."));
    r.readAsArrayBuffer(file);
  });
}

type Opts = { signal?: AbortSignal; onProgress?(share: number): void };
async function parsed(s: Pick<Source, "name" | "size" | "bytes" | "text" | "encoding">, delimiter: Delimiter, opts: Opts): Promise<Source> {
  const { rows, nums, cut } = await parseCsvChunked(s.text, { delimiter, signal: opts.signal, onProgress: opts.onProgress, maxRows: MAX_ROWS + 11 });
  if (!rows.length) throw new Error("There's nothing in that file. Choose one with a row for each record.");
  return { ...s, delimiter, rows, nums, cut, header: headerRow(rows) };
}
async function workbook(s: Pick<Source, "name" | "size">, bytes: Uint8Array, sheet: number | null, opts: Opts): Promise<Source> {
  const { sheets, unseen, at, rows, nums, hidden, cut } = await readXlsx(bytes, { ...opts, sheet, maxRows: MAX_ROWS + 11 });
  if (!rows.length) throw new Error(sheets.length > 1 && sheet !== null ? `There's nothing on the sheet “${sheets[at]}”.` : "There's nothing in that file. Choose one with a row for each record.");
  // only a CSV's cells carry a guard against formulas: one typed here ('=1) is really that, so guard it before the guard comes off
  for (const r of rows) for (let c = 0; c < r.length; c++) if (r[c].charCodeAt(0) === 39) r[c] = guardCell(r[c]);
  return { name: s.name, size: s.size, bytes, text: "", encoding: "utf-8", delimiter: ",", rows, nums, sheets, sheet: at, unseen, hidden, cut, header: headerRow(rows) };
}
export const otherSheet = (s: Source, sheet: number, opts: Opts = {}): Promise<Source> => workbook(s, s.bytes!, sheet, opts);
export async function openFile(file: File, opts: Opts = {}): Promise<Source> {
  if (/\.(xls|numbers|ods)$/i.test(file.name)) throw new Error("Kanbo can't open that kind of spreadsheet. In Excel choose File, Save As, Excel Workbook (.xlsx) or CSV UTF-8. In Numbers choose File, Export To, Excel or CSV.");
  if (file.size > MAX_BYTES) throw new Error("That file is over 80 MB. Split it into smaller ones and import them one at a time.");
  const bytes = await readBytes(file);
  if (isZip(bytes)) return workbook(file, bytes, null, opts);
  if (looksBinary(bytes)) throw new Error("That isn't a CSV or an Excel file. Choose one with a row for each record.");
  const { text, encoding } = decodeText(bytes, detectEncoding(bytes));
  return parsed({ name: file.name, size: file.size, bytes, text, encoding }, detectDelimiter(text), opts);
}
export const openText = (text: string, opts: Opts = {}): Promise<Source> => parsed({ name: "Pasted rows", size: text.length, bytes: null, text, encoding: "utf-8" }, detectDelimiter(text), opts);
export function reread(s: Source, how: { encoding?: Encoding; delimiter?: Delimiter }, opts: Opts = {}): Promise<Source> {
  const { text, encoding } = how.encoding && s.bytes ? decodeText(s.bytes, how.encoding) : s;
  return parsed({ ...s, text, encoding }, how.delimiter ?? s.delimiter, opts);
}

/** Headers and rows of the same width. Columns with no name and nothing in them are left out. */
export function tableOf(s: Pick<Source, "name" | "rows" | "header"> & { nums?: number[] }): FileTable {
  const head = s.header >= 0 ? s.rows[s.header] : [];
  const rows = s.rows.slice(s.header + 1, s.header + 1 + MAX_ROWS);
  let width = head.length;
  for (const r of rows) if (r.length > width) width = r.length;
  const used: number[] = [];
  for (let c = 0; c < width; c++) if ((head[c] ?? "").trim() || rows.some((r) => (r[c] ?? "").trim())) used.push(c);
  // two columns called Notes: the second is "Notes (2)", so it's clear which is meant
  const headers = uniqueNames(used.map((c) => (head[c] ?? "").replace(/\s+/g, " ").trim().replace(/^'(?=\S)/, "") || `Column ${c + 1}`));
  const same = used.length === width, quoted = new Set(used.filter((c) => quotes(rows, c)));
  const cell = (r: string[], c: number) => (quoted.has(c) ? (r[c] ?? "").replace(QUOTE, "") : r[c] ?? "");
  return { name: s.name, headers, ...(s.nums ? { nums: s.nums.slice(s.header + 1, s.header + 1 + rows.length) } : {}), rows: same && !quoted.size && rows.every((r) => r.length === width) ? rows : rows.map((r) => used.map((c) => cell(r, c))) };
}
const QUOTE = /^\s*'/;
/** Some systems can put a ' in front of every word they write, so that a spreadsheet never takes one for a sum. It isn't part of them. */
function quotes(rows: readonly string[][], c: number): boolean {
  let n = 0;
  for (const r of rows) { const t = r[c]; if (!t || !t.trim()) continue; if (!QUOTE.test(t)) return false; n++; }
  return n > 1;
}

/* ------------------------------------------------- last time's choices */

/** What someone answered about a column that can't say it itself: which way round its days are, what its amounts are in. */
type How = Pick<ColumnPlan, "currencies" | "bare" | "decimal" | "share"> & { order?: ColumnPlan["order"]; addOptions?: false };
const howOf = (c: ColumnPlan, ours: boolean): How | null => {
  const how: How = { ...(c.currencies ? { currencies: c.currencies } : {}), ...(c.bare ? { bare: c.bare } : {}), ...(c.decimal && !ours ? { decimal: c.decimal } : {}), ...(c.share ? { share: true } : {}), ...(c.orderSure ? {} : { order: c.order }), ...(c.addOptions ? {} : { addOptions: false as const }) };
  return Object.keys(how).length ? how : null;
};
/** Last time's answers, for what this file doesn't say either. */
export const asBefore = (guess: ColumnPlan, how: How | null | undefined, table: FileTable, col: number): ColumnPlan => {
  const { order, share, ...rest } = how ?? {};
  return { ...guess, ...rest, ...(order && !guess.orderSure ? { order } : {}), ...(share && sharesOf(allIn(table, col)) !== "percent" ? { share } : {}) };
};
interface Kept { targets: ColumnPlan["target"][]; how?: (How | null)[]; people?: (ColumnPlan["people"] | null)[]; /** values put right */ replacements?: (ColumnPlan["replacements"] | null)[]; linked?: ImportOptions["linked"]; match: ImportOptions["match"]; mode: ImportOptions["mode"] }
const slot = (dest: Id, headers: string[]): string => {
  let h = 5381;
  for (const c of headers.join("\u0001").toLowerCase()) h = ((h * 33) ^ c.codePointAt(0)!) >>> 0;
  return `kanbo:crm-import:${dest}:${headers.length}:${h.toString(36)}`;
};
/** only what a person chose (or would have): what a file says for itself, such as which way round its days are, is worked out from each one */
export function keepChoices(dest: Id, headers: string[], columns: ColumnPlan[], made: ReadonlyMap<string, Id>, options: Pick<ImportOptions, "match" | "mode" | "linked">): void {
  // (Kanbo's own export says how its numbers are written; the next file with these columns may not be one)
  const after = settled(columns, made), ours = after.some((c) => c.target.kind === "id");
  const keep = (more: Partial<Kept>) => localStorage.setItem(slot(dest, headers), JSON.stringify({ targets: after.map((c) => c.target), how: after.map((c) => howOf(c, ours)), people: after.map((c) => c.people), linked: options.linked, match: options.match, mode: options.mode, ...more } satisfies Kept));
  try { try { keep({ replacements: after.map((c) => c.replacements) }); } catch { keep({}); /* no room for thousands of values: where the columns go is still remembered */ } } catch { /* private browsing: nothing is remembered */ }
}
/** A new attribute exists now: from here on its column goes to it. */
export const settled = (columns: ColumnPlan[], made: ReadonlyMap<string, Id>): ColumnPlan[] => columns.map((c, col): ColumnPlan => (c.target.kind === "new" ? { ...c, target: made.has(`new:${col}`) ? { kind: "attr", scope: c.target.scope, attr: made.get(`new:${col}`)!, ...(c.target.type === "location" ? { part: "full" as const } : {}) } : { kind: "skip" } } : c));
/** How each column's numbers are read, kept with an import that's under way: what's left of the file later may not say it any more. */
export const settledReading = (columns: ColumnPlan[], plan: Plan): ColumnPlan[] => columns.map((c, col) => { const marks = laneOf(plan, col)?.cols.find((x) => x.col === col)?.plan.marks; return marks && Object.keys(marks).length ? { ...c, marks } : c; });
/** Is there still somewhere for this column to go? Attributes are archived, objects turned off. */
export function alive(t: ColumnPlan["target"], env: Pick<ImportEnv, "attrs" | "listAttrs" | "attrsOf">): boolean {
  if (t.kind === "skip" || t.kind === "id" || t.kind === "new") return true;
  const a = [...env.attrs, ...env.listAttrs].find((x) => x.id === (t.kind === "through" ? t.via : t.attr));
  if (!a || t.kind === "attr") return !!a;
  const want = t.kind === "through" ? t.attr : t.by;
  return want === "$name" || want === "$record_id" || env.attrsOf(a.config.objects?.[0] ?? "").some((x) => x.id === want);
}
/** Last time's choices for a file with the same columns. A column whose attribute has gone since then is left out. */
export function lastChoices(dest: Id, headers: string[], env: ImportEnv): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(slot(dest, headers)) ?? "null") as Kept | null;
    if (!kept || !Array.isArray(kept.targets) || kept.targets.length !== headers.length) return null;
    const targets = kept.targets.map((t): ColumnPlan["target"] => (alive(t, env) ? t : { kind: "skip" })), live = new Set(env.attrs.map((a) => a.id));
    return targets.some((t) => t.kind !== "skip") ? { ...kept, targets, match: kept.match === null || kept.match === "$record_id" || kept.match === "$name" || live.has(kept.match) ? kept.match : null } : null;
  } catch { return null; }
}
