/* KANBO CRM — Campaigns: a file of people, opened and read. In slices, so that 75,000 lines never freeze the page, and whole: one that's cut short, or that slips halfway, is refused rather than half read. */
import { addressOf, headerAt, lookAt, sortRows, type Look, type Plan, type Sorted } from "../../../../supabase/functions/_shared/campaigns/columns";
import type { ContactField } from "../../../../supabase/functions/_shared/campaigns/types";
import { num } from "../../../../supabase/functions/_shared/campaigns/words";
import { decodeText, detectDelimiter, detectEncoding, inSlices, looksBinary, parseCsvChunked, toCsv } from "../../lib/csv";
import { isZip, readXlsx } from "../../lib/readXlsx";
import { TYPED } from "./importJob";

export const MOST_ROWS = 250_000, MOST_BYTES = 80 * 1024 * 1024;
export interface Sheet {
  file: File; /** what it's called from here on: the file, and the sheet when it has several */ name: string;
  /** an Excel file: which of its sheets this is */ sheet: number; sheets: string[];
  rows: string[][]; /** each row's line in the file */ nums: number[]; /** which of them names the columns; -1: none */ head: number;
  /** a workbook's sheets that Excel doesn't show: nobody's read them */ unseen: string[]; /** its lines that Excel doesn't show, which come in all the same */ hidden: number;
}
export interface Reading { signal?: AbortSignal; onProgress?(share: number): void }

const bytesOf = (file: Blob) => new Promise<Uint8Array>((done, fail) => {
  const r = new FileReader();
  r.onload = () => done(new Uint8Array(r.result as ArrayBuffer));
  r.onerror = () => fail(new Error("That file couldn’t be read. Check it’s still there, and try again."));
  r.readAsArrayBuffer(file);
});
const NONE = "There’s nothing in it.";
/** `sheet`: which one of a workbook's; null: the first with anything on it. */
export async function openSheet(file: File, sheet: number | null, o: Reading = {}): Promise<Sheet> {
  if (/\.(?:xls|numbers|ods)$/i.test(file.name)) throw new Error("Kanbo can’t open that kind of spreadsheet. In Excel choose File, Save As, Excel Workbook (.xlsx) or CSV UTF-8. In Numbers choose File, Export To, Excel or CSV.");
  if (file.size > MOST_BYTES) throw new Error("It’s over 80 MB. Split it, and import the pieces one after another.");
  const bytes = await bytesOf(file), max = MOST_ROWS + 25;
  let rows: string[][], nums: number[], cut: boolean, sheets: string[] = [], unseen: string[] = [], hidden = new Set<number>(), at = 0;
  if (isZip(bytes)) {
    try { ({ rows, nums, cut, sheets, at, unseen, hidden } = await readXlsx(bytes, { ...o, sheet, maxRows: max })); }
    catch (e) { if (!/\.xls[xm]$/i.test(file.name) && (e as Error).name !== "AbortError") throw new Error("That’s a zip folder. Open it first, then choose the files inside it."); throw e; }
  } else {
    if (looksBinary(bytes)) throw new Error("That isn’t a CSV or an Excel file.");
    let { text } = decodeText(bytes, detectEncoding(bytes));
    if (text.includes("\0")) { if (text.slice(0, 100_000).split("\0").length > 6) throw new Error("That isn’t a CSV or an Excel file."); text = text.split("\0").join(""); }      // a picture; or a stray one or two
    const delimiter = detectDelimiter(text);
    ({ rows, nums, cut } = await parseCsvChunked(text, { ...o, delimiter, maxRows: max }));
    await wholeQuotes(rows, nums, delimiter, o.signal);
  }
  if (!rows.some((r) => r.some((c) => c.trim()))) throw new Error(NONE);
  const head = headerAt(rows);
  if (cut || rows.length - head - 1 > MOST_ROWS) throw new Error(`It has more than ${num(MOST_ROWS)} lines. Split it, and import the pieces one after another.`);
  await unquote(rows, head, o.signal);
  return { unseen: sheet === null ? unseen : [], hidden: nums.slice(head + 1).filter((n) => hidden.has(n)).length, file, name: sheets.length > 1 ? `${file.name}, ${sheets[at]}` : file.name, sheet: at, sheets, rows, nums, head };
}
/** A quotation mark that's never closed swallows every line after it, up to the next one: people, and their noes, would go missing without a word. */
async function wholeQuotes(rows: string[][], nums: number[], delimiter: string, signal?: AbortSignal): Promise<void> {
  const width = rows[0]?.length ?? 0, person = (line: string) => { const cells = line.split(delimiter); return cells.length >= width && cells.some((x) => "email" in addressOf(x.replace(/^\s*"|"\s*$/g, ""))); };
  await inSlices(rows, (r, i) => {
    for (const c of r) if (c.length > 40 && c.includes("\n") && (c.match(/@/g)?.length ?? 0) > 2 && c.split("\n").filter(person).length > 2) throw new Error(`There’s a quotation mark near line ${num(nums[i])} that’s never closed, so the lines after it can’t be told apart. Take it out, and choose the file again.`);
  }, { signal });
}
/** Some systems put a ' before every word, so that a spreadsheet never takes one for a sum. It isn't part of them. */
async function unquote(rows: string[][], head: number, signal?: AbortSignal): Promise<void> {
  const first = rows[head + 1] ?? [], cols = new Set<number>();
  for (let c = 0; c < first.length; c++) if (first[c].startsWith("'")) cols.add(c);
  if (!cols.size) return;
  await inSlices(rows, (r, i) => { if (i > head) for (const c of cols) if (r[c] && !r[c].startsWith("'")) cols.delete(c); }, { signal });
  if (cols.size) await inSlices(rows, (r) => { for (const c of cols) if (r[c]?.startsWith("'")) r[c] = r[c].slice(1); }, { signal });
}

/** Names and addresses as somebody types or pastes them, made into a file that goes the same way as any other. Lines from a spreadsheet stay as they are; from
 *  anywhere else it's one address to a line. A line without one stays in too, and so does every other piece with an @: they're shown, not dropped. */
export function typedIn(text: string, day: string): File {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()), sheet = lines.some((l) => l.includes("\t")) || (lines.length > 1 && !lines[0].includes("@") && /\be-?mail\b/i.test(lines[0]));
  const rows = sheet ? [] : lines.flatMap((l) => {
    // (an apostrophe is part of an address: cut there, O'Neill's would be a stranger's)
    const found = [...l.matchAll(/(?:(?:^|[,;])\s*"?([^"<>,;@]*?)"?\s*<)?([^\s<>,;:"“”()[\]{}|]*@[^\s<>,;:"“”()[\]{}|]*)/g)].map((m) => ({ name: m[1], raw: m[2], at: m[2].replace(/^'+|['.!?…]+$/g, "") }));
    const name = (t: string | undefined) => { const n = (t ?? "").replace(/[<>"“”(),;:[\]{}|]+/g, " ").replace(/\s+/g, " ").replace(/^[ \-–—•·*]+|[ \-–—•·*]+$/g, ""); return /\p{L}/u.test(n) && !/\d/.test(n) ? n : ""; };
    if (found.length > 1) return found.map((m) => [m.at, name(m.name)]);
    return found.length && "email" in addressOf(found[0].at) ? [[found[0].at, name(l.replace(found[0].raw, " ").replace(/mailto:/i, " "))]] : [[l.trim(), ""]];
  });
  return new File([sheet ? lines.join("\n") : toCsv([["Email", "Name"], ...rows])], `${TYPED}${day}`, { type: "text/csv" });
}

/** The names of its columns, as wide as the widest line when there aren't any. */
export const headersOf = (s: Pick<Sheet, "rows" | "head">): string[] => (s.head >= 0 ? s.rows[s.head] : Array.from({ length: s.rows.slice(0, 1000).reduce((n, r) => Math.max(n, r.length), 0) }, () => ""));
export async function lookThrough(s: Sheet, fields: readonly ContactField[], o: Reading = {}): Promise<Look> {
  // a sheet's own name says as much as the file's
  const rows = s.rows.slice(s.head + 1), l = lookAt(headersOf(s), { fields, fileName: s.sheets.length ? `${s.file.name.replace(/\.[a-z]{3,5}$/i, "")} ${s.sheets[s.sheet]}` : s.file.name });
  await inSlices(rows, (r) => l.row(r), { signal: o.signal, onProgress: (n) => o.onProgress?.(n / rows.length) });
  return l.done();
}
export async function sortThrough(s: Sheet, plan: Omit<Plan, "width">, o: Reading = {}): Promise<Sorted> {
  const rows = s.rows.slice(s.head + 1), to = sortRows({ ...plan, width: headersOf(s).length });
  await inSlices(rows, (r, i) => to.row(r, s.nums[s.head + 1 + i]), { signal: o.signal, onProgress: (n) => o.onProgress?.(n / rows.length) });
  return to.done();
}
