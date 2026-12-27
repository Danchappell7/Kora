/* ============================================================
   KANBO CRM tables: copy, paste, clear and fill. Pure. Cells leave as
   tab-separated text, the way every spreadsheet reads and writes them;
   text coming in is laid over the table, then each cell is read by its
   attribute's own rules. A copy made here also remembers the real
   values, so links, people and options paste back exactly.
   ============================================================ */
import type { Value } from "../../../../supabase/functions/_shared/crm/types";
import type { Rect } from "./selection";

const quote = (s: string): string => (/["\t\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const toTsv = (cells: string[][]): string => cells.map((r) => r.map(quote).join("\t")).join("\n");

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
export const toHtml = (cells: string[][]): string => `<table>${cells.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;

/** Reads what a spreadsheet puts on the clipboard: tabs between cells, quotes around ones with breaks in. Short rows are padded. */
export function parseTsv(text: string): string[][] {
  const s = text.replace(/\r\n?/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  while (i < s.length) {
    // a quote only opens a quoted cell at the cell's start, and only if it closes again before a tab, a break or the end
    if (cell === "" && s[i] === '"') {
      let j = i + 1, out = "";
      for (; j < s.length; j++) {
        if (s[j] !== '"') { out += s[j]; continue; }
        if (s[j + 1] === '"') { out += '"'; j++; continue; }
        break;
      }
      if (j < s.length && (j + 1 === s.length || s[j + 1] === "\t" || s[j + 1] === "\n")) { cell = out; i = j + 1; if (i >= s.length) break; if (s[i] === "\t") { endCell(); i++; } else { endRow(); i++; if (i >= s.length) return pad(rows); } continue; }
    }
    if (s[i] === "\t") endCell();
    else if (s[i] === "\n") { endRow(); if (i === s.length - 1) return pad(rows); } // one break at the end isn't another row
    else cell += s[i];
    i++;
  }
  endRow();
  return pad(rows);
}
function pad(rows: string[][]): string[][] {
  const w = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => (r.length === w ? r : [...r, ...Array<string>(w - r.length).fill("")]));
}

/* ---------------- laying it over the table ---------------- */

export interface PasteCell { /** a line of the grid */ r: number; c: number; /** which clipboard cell */ sr: number; sc: number }
export interface PastePlan { cells: PasteCell[]; /** what the paste covers, to select afterwards */ rect: Rect | null; droppedRows: number; droppedCols: number }

/** One cell fills the whole selection; a block repeats over a selection it divides evenly; otherwise it goes from the top left corner. */
export function planPaste(size: { rows: number; cols: number }, rect: Rect, rowLines: number[], cols: number): PastePlan {
  const start = rowLines.findIndex((r) => r >= rect.r0);
  if (start < 0 || !size.rows || !size.cols) return { cells: [], rect: null, droppedRows: size.rows, droppedCols: 0 };
  const inRect = rowLines.filter((r) => r >= rect.r0 && r <= rect.r1).length, wide = rect.c1 - rect.c0 + 1;
  const tileR = inRect > size.rows && inRect % size.rows === 0, tileC = wide > size.cols && wide % size.cols === 0;
  const outR = tileR ? inRect : size.rows, outC = tileC ? wide : size.cols;
  const fitR = Math.min(outR, rowLines.length - start), fitC = Math.min(outC, cols - rect.c0);
  const cells: PasteCell[] = [];
  for (let i = 0; i < fitR; i++) for (let j = 0; j < fitC; j++) cells.push({ r: rowLines[start + i], c: rect.c0 + j, sr: i % size.rows, sc: j % size.cols });
  return {
    cells, droppedRows: outR - fitR, droppedCols: outC - fitC,
    rect: fitR > 0 && fitC > 0 ? { r0: rowLines[start], r1: rowLines[start + fitR - 1], c0: rect.c0, c1: rect.c0 + fitC - 1 } : null,
  };
}

/** Fill: the range's own cells repeat over the lines below (or above) it. */
export function planFill(rect: Rect, to: number, rowLines: number[]): PasteCell[] {
  const src = rowLines.filter((r) => r >= rect.r0 && r <= rect.r1);
  const down = to > rect.r1;
  const dest = rowLines.filter((r) => (down ? r > rect.r1 && r <= to : r < rect.r0 && r >= to));
  if (!src.length || !dest.length) return [];
  if (!down) dest.reverse();
  const cells: PasteCell[] = [];
  dest.forEach((r, i) => { for (let c = rect.c0; c <= rect.c1; c++) cells.push({ r, c, sr: down ? i % src.length : src.length - 1 - (i % src.length), sc: c - rect.c0 }); });
  return cells;
}

/* ---------------- the last copy made here ---------------- */

export interface CopiedCell { type: string; attr: string | null; value: Value | null }
export interface Copied { text: string; cells: CopiedCell[][] }
let last: Copied | null = null;
export const rememberCopy = (c: Copied | null): void => { last = c; };
/** The real values behind this text, when it's what was copied here last. */
export const recallCopy = (text: string): Copied | null => (last && last.text.trimEnd() === text.replace(/\r\n?/g, "\n").trimEnd() ? last : null);

/** Types whose value means the same thing in any attribute of that type. An option id only means something in its own attribute. */
const PORTABLE = new Set(["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "name", "email", "phone", "domain", "url", "location", "user"]);
export function canCarry(from: CopiedCell, to: { id: string; type: string }): boolean {
  return from.attr === to.id || (from.type === to.type && PORTABLE.has(from.type));
}
