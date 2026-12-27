/* ============================================================
   KANBO CRM — reading and writing CSV (no dependency).
   Reading follows RFC 4180 and forgives what real files get wrong:
   bare quotes in the middle of a cell, \r, \n or \r\n line ends, a
   missing last newline, rows of uneven length. The parser takes text in
   pieces and never looks back, so a big file is read a slice at a time
   and the page keeps painting. Writing guards against cells a
   spreadsheet would run as a formula.
   ============================================================ */

export type Delimiter = "," | ";" | "\t" | "|";
export const DELIMITERS: { value: Delimiter; label: string }[] = [
  { value: ",", label: "Comma" }, { value: ";", label: "Semicolon" }, { value: "\t", label: "Tab" }, { value: "|", label: "Pipe" },
];

/* ---------------------------------------------------------------- parsing */

export interface CsvParser {
  /** feed the next piece; complete rows are handed to `onRow` as they finish */
  push(piece: string): void;
  end(): void;
}

/** A streaming parser: state carries across pieces, so a quote or \r\n may be split between two. */
export function csvParser(delimiter: string, onRow: (cells: string[]) => void): CsvParser {
  let row: string[] = [];
  let cell = "";
  let quoted = false;      // inside "…"
  let wasQuoted = false;   // this cell began with a quote
  let quoteSeen = false;   // a quote inside "…": an escape ("") or the end
  let skipLf = false;      // the last character was \r
  let any = false;         // anything on this line yet

  const endCell = () => { row.push(cell); cell = ""; wasQuoted = false; };
  const endRow = () => { endCell(); onRow(row); row = []; any = false; };

  return {
    push(piece) {
      let i = 0;
      const n = piece.length;
      while (i < n) {
        const c = piece[i];
        if (quoted) {
          if (quoteSeen) {
            quoteSeen = false;
            if (c === '"') { cell += '"'; i++; continue; }
            quoted = false;                        // it was the closing quote: read c as unquoted text
            continue;
          }
          const q = piece.indexOf('"', i);
          if (q < 0) { cell += piece.slice(i); return; }
          cell += piece.slice(i, q);
          quoteSeen = true;
          i = q + 1;
          continue;
        }
        if (skipLf) { skipLf = false; if (c === "\n") { i++; continue; } }
        if (c === '"' && !cell && !wasQuoted) { quoted = true; wasQuoted = true; any = true; i++; continue; }
        if (c === delimiter) { endCell(); any = true; i++; continue; }
        if (c === "\n") { endRow(); i++; continue; }
        if (c === "\r") { endRow(); skipLf = true; i++; continue; }
        // a run of ordinary text
        let j = i + 1;
        while (j < n) { const d = piece[j]; if (d === delimiter || d === "\n" || d === "\r") break; j++; }
        cell += piece.slice(i, j);
        any = true;
        i = j;
      }
    },
    end() {
      quoted = false; quoteSeen = false;
      if (any || cell || row.length) endRow();
    },
  };
}

const blank = (cells: string[]) => cells.every((c) => !c.trim());

/** Small texts, all at once. Lines with nothing in them are left out. */
export function parseCsv(text: string, delimiter: string = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  const p = csvParser(delimiter, (r) => { if (!blank(r)) rows.push(r); });
  p.push(body(text)); p.end();
  return rows;
}

const breathe = () => new Promise<void>((done) => {
  // a message is delivered after pending paints and input; timers are clamped to 4ms and slower in the background
  if (typeof MessageChannel === "undefined") { setTimeout(done, 0); return; }
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); done(); };
  ch.port2.postMessage(null);
});

/** Any size of text, in slices of about 10ms, so the page stays alive. Rejects with AbortError when `signal` fires. */
export async function parseCsvChunked(text: string, opts: { delimiter?: string; signal?: AbortSignal; onProgress?: (share: number, rows: number) => void; maxRows?: number } = {}): Promise<{ rows: string[][]; /** each row's number in the file, counting the blank ones left out */ nums: number[]; delimiter: string; cut: boolean }> {
  const delimiter = opts.delimiter ?? detectDelimiter(text);
  const src = body(text);
  const rows: string[][] = [], nums: number[] = [];
  let line = SEP_LINE.test(stripBom(text)) ? 1 : 0;
  const max = opts.maxRows ?? Infinity;
  let cut = false;
  const p = csvParser(delimiter, (r) => { line++; if (blank(r)) return; if (rows.length < max) { rows.push(r); nums.push(line); } else cut = true; });
  const size = 64 * 1024;
  let last = now();
  for (let at = 0; at < src.length && !cut; at += size) {
    p.push(src.slice(at, at + size));
    if (now() - last > 10) {
      opts.onProgress?.(Math.min(1, (at + size) / src.length), rows.length);
      await breathe();
      if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
      last = now();
    }
  }
  p.end();
  opts.onProgress?.(1, rows.length);
  return { rows, nums, delimiter, cut };
}
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** For long loops of bigger steps: awaited after each one, it lets the page paint and answer every 10ms or so. */
export function pacer(signal?: AbortSignal): () => Promise<void> {
  let last = now();
  return async () => {
    if (now() - last <= 10) return;
    await breathe();
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    last = now();
  };
}

/** Runs `each` over `items` in slices of about 10ms (checking, mapping, exporting). */
export async function inSlices<T>(items: readonly T[], each: (item: T, i: number) => void, opts: { signal?: AbortSignal; onProgress?: (done: number) => void } = {}): Promise<void> {
  let last = now();
  for (let i = 0; i < items.length; i++) {
    each(items[i], i);
    if ((i & 63) === 63 && now() - last > 10) {
      opts.onProgress?.(i + 1);
      await breathe();
      if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
      last = now();
    }
  }
  opts.onProgress?.(items.length);
}

/** The delimiter that splits the first lines into the same number of columns (more than one), most consistently. */
export function detectDelimiter(text: string): Delimiter {
  const head = stripBom(text).slice(0, 64 * 1024);
  // Excel writes "sep=;" as a first line in some countries
  const sep = SEP_LINE.exec(head)?.[1];
  if (sep && DELIMITERS.some((d) => d.value === sep)) return sep as Delimiter;
  let best: Delimiter = ",", bestScore = 0;
  for (const { value } of DELIMITERS) {
    const widths: number[] = [];
    const p = csvParser(value, (r) => { if (widths.length < 30 && !blank(r)) widths.push(r.length); });
    p.push(head);
    if (!widths.length) p.end();
    if (!widths.length) continue;
    const counts = new Map<number, number>();
    for (const w of widths) counts.set(w, (counts.get(w) ?? 0) + 1);
    const [width, times] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    if (width < 2) continue;
    // consistency first, then more columns
    const score = (times / widths.length) * 100 + Math.min(width, 50) / 50 + (widths[0] === width ? 5 : 0);
    if (score > bestScore) { best = value; bestScore = score; }
  }
  return best;
}

const SEP_LINE = /^sep=(.)(\r\n|\r|\n)/i;
/** The text without its byte order mark, or the "sep=;" line that isn't data. */
const body = (t: string) => stripBom(t).replace(SEP_LINE, "");
const stripBom = (t: string) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/* --------------------------------------------------------------- encoding */

export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
export const ENCODINGS: { value: Encoding; label: string }[] = [
  { value: "utf-8", label: "UTF-8" }, { value: "windows-1252", label: "Western (Windows)" }, { value: "utf-16le", label: "UTF-16" }, { value: "utf-16be", label: "UTF-16 (big-endian)" },
];

/** BOM first; then the zero bytes UTF-16 leaves between Latin letters; then UTF-8 if it's valid; else Windows-1252 (Excel's "CSV"). */
export function detectEncoding(bytes: Uint8Array): Encoding {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const n = Math.min(bytes.length, 4096);
  let even = 0, odd = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) { if (i % 2) odd++; else even++; }
  if (odd > n / 8 && odd > even * 4) return "utf-16le";
  if (even > n / 8 && even > odd * 4) return "utf-16be";
  return validUtf8(bytes) ? "utf-8" : "windows-1252";
}
function validUtf8(b: Uint8Array): boolean {
  for (let i = 0; i < b.length;) {
    const c = b[i];
    if (c < 0x80) { i++; continue; }
    const more = c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : 0;
    if (!more || i + more >= b.length) return false;
    for (let k = 1; k <= more; k++) if ((b[i + k] & 0xc0) !== 0x80) return false;
    if (c === 0xe0 && b[i + 1] < 0xa0) return false;
    if (c === 0xed && b[i + 1] > 0x9f) return false;
    if (c === 0xf0 && b[i + 1] < 0x90) return false;
    if (c === 0xf4 && b[i + 1] > 0x8f) return false;
    i += more + 1;
  }
  return true;
}

export function decodeText(data: ArrayBuffer | Uint8Array, encoding?: Encoding): { text: string; encoding: Encoding } {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const enc = encoding ?? detectEncoding(bytes);
  return { text: stripBom(new TextDecoder(enc).decode(bytes)), encoding: enc };
}

/** True for a real spreadsheet or other binary someone picked by mistake (.xlsx, .xls, .numbers, .pdf). */
export function looksBinary(bytes: Uint8Array): boolean {
  const sig = (...b: number[]) => b.every((x, i) => bytes[i] === x);
  return sig(0x50, 0x4b, 0x03, 0x04) || sig(0xd0, 0xcf, 0x11, 0xe0) || sig(0x25, 0x50, 0x44, 0x46);
}

/* ---------------------------------------------------------------- writing */

const NUMBER = /^[-+]?\d+(?:\.\d+)?$/;
/** A cell starting with = + - @ (or a tab or return) runs as a formula in a spreadsheet: those get a leading '.
 *  Plain numbers ("-12.5", "+447700900123") can't do harm and stay as they are. */
export function guardCell(text: string): string {
  return /^'*[=+\-@\t\r]/.test(text) && !NUMBER.test(text) ? `'${text}` : text;
}
/** Takes the guard off again, so a file exported here imports unchanged. */
export const unguardCell = (text: string): string => (/^'+[=+\-@\t\r]/.test(text) ? text.slice(1) : text);

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const t = guardCell(typeof v === "string" ? v : String(v));
  return /[",\r\n;\t]|^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
export const csvLine = (cells: readonly unknown[]): string => cells.map(csvCell).join(",");
/** \r\n line ends and a BOM, so Excel reads accents and £ correctly. */
export function toCsv(rows: readonly (readonly unknown[])[], opts: { bom?: boolean } = {}): string {
  return (opts.bom === false ? "" : "\ufeff") + rows.map(csvLine).join("\r\n") + (rows.length ? "\r\n" : "");
}

/* -------------------------------------------------------------- downloads */

/** A safe, dated file name: "People 2026-12-26.csv". */
export function fileName(title: string, ext: string, day: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Export";
  return `${base} ${day}.${ext}`;
}
export function download(name: string, data: BlobPart, mime: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
