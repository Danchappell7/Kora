/* ============================================================
   KANBO CRM — small own writers for .zip and .xlsx (no dependency).
   The zip is deflated where the browser can (CompressionStream), stored
   where it can't; both open everywhere. The workbook holds plain values
   with real types: numbers add up, dates sort, and no cell is ever a
   formula. Header row bold, frozen and filterable.
   ============================================================ */

import { inSlices, pacer } from "./csv";

/* -------------------------------------------------------------------- zip */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
/** `soFar`: the answer for the part before, to carry on from. */
export function crc32(b: Uint8Array, soFar = 0): number {
  let c = (soFar ^ 0xffffffff) >>> 0;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// A browser packs on the page's own thread: a big sheet goes through in steps, with room to paint between them.
const STEP = 256 * 1024;
async function checksum(b: Uint8Array): Promise<number> {
  const rest = pacer();
  let c = 0;
  for (let at = 0; at < b.length; at += STEP) { c = crc32(b.subarray(at, at + STEP), c); await rest(); }
  return c;
}
const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined" || data.length < 256) return null;
  try {
    const cs = new CompressionStream("deflate-raw" as CompressionFormat);
    const writer = cs.writable.getWriter();
    const feed = async () => {
      const rest = pacer();
      for (let at = 0; at < data.length; at += STEP) { await writer.write(data.subarray(at, at + STEP) as BufferSource); await rest(); }
      await writer.close();
    };
    const parts: Uint8Array[] = [];
    const drain = async () => {
      const reader = (cs.readable as ReadableStream<Uint8Array>).getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) return; parts.push(value); }
    };
    await Promise.all([feed(), drain()]);
    const out = joined(parts);
    return out.length < data.length ? out : null;
  } catch { return null; }   // no raw deflate here: store it
}

export interface ZipFile { name: string; data: string | Uint8Array }

/** Two files of one name would hide each other: later ones become "name (2).csv". */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    let out = n;
    for (let k = 2; seen.has(out.toLowerCase()); k++) out = n.replace(/(\.[^./]+)?$/, (ext) => ` (${k})${ext}`);
    seen.add(out.toLowerCase());
    return out;
  });
}

export async function zip(files: ZipFile[], when: Date = new Date()): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const names = uniqueNames(files.map((f) => f.name));
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let at = 0;
  for (let i = 0; i < files.length; i++) {
    const raw = typeof files[i].data === "string" ? enc.encode(files[i].data as string) : (files[i].data as Uint8Array);
    const name = enc.encode(names[i]);
    const packed = await deflate(raw);
    const body = packed ?? raw;
    const head = (sig: number, extra: number) => {
      const b = new DataView(new ArrayBuffer(extra));
      let o = 0;
      const u16 = (v: number) => { b.setUint16(o, v, true); o += 2; };
      const u32 = (v: number) => { b.setUint32(o, v >>> 0, true); o += 4; };
      u32(sig);
      if (sig === 0x02014b50) u16(20);
      u16(20); u16(0x0800);              // UTF-8 names
      u16(packed ? 8 : 0); u16(time); u16(date);
      u32(crc); u32(body.length); u32(raw.length); u16(name.length); u16(0);
      if (sig === 0x02014b50) { u16(0); u16(0); u16(0); u32(0); u32(at); }
      return new Uint8Array(b.buffer);
    };
    const crc = await checksum(raw);
    const local = head(0x04034b50, 30);
    central.push(head(0x02014b50, 46), name);
    parts.push(local, name, body);
    at += local.length + name.length + body.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, at, true);
  return joined([...parts, ...central, new Uint8Array(end.buffer)]);
}

/* ------------------------------------------------------------------- xlsx */

export type XlsxKind = "text" | "number" | "currency" | "percent" | "date" | "datetime" | "bool";
export interface XlsxColumn { title: string; kind: XlsxKind; decimals?: number; /** ISO code, for currency */ currency?: string; width?: number }
/** text → string · numbers → number · date → "YYYY-MM-DD" · datetime → "YYYY-MM-DDTHH:MM" wall time · bool → boolean. A string always fits. */
export type XlsxCell = string | number | boolean | null | undefined;
export interface XlsxSheet { name: string; columns: XlsxColumn[]; rows: XlsxCell[][] }

const xml = (t: string) => t
  // characters XML 1.0 can't hold, and lone surrogates
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
  .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (c) => (c.length === 2 ? c : ""))
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function columnLetter(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A spreadsheet's day number (1 = 1 Jan 1900, with its famous extra leap day). Null for what it can't show. */
export function excelSerial(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  const serial = (ms - Date.UTC(1899, 11, 30)) / 86400000;
  return serial >= 61 ? +serial.toFixed(8) : null;   // before March 1900 it counts differently: stays text
}

function sheetNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const base = n.replace(/[\\/?*[\]:]/g, " ").replace(/^'+|'+$/g, "").replace(/\s+/g, " ").trim().slice(0, 31) || "Sheet";
    let out = base;
    for (let k = 2; seen.has(out.toLowerCase()); k++) out = `${base.slice(0, 31 - ` (${k})`.length)} (${k})`;
    seen.add(out.toLowerCase());
    return out;
  });
}

const MONEY: Record<string, string> = { GBP: "£", EUR: "€", USD: "$", JPY: "¥", INR: "₹" };
function formatCode(c: XlsxColumn): string | null {
  const dec = (d: number) => (d > 0 ? `.${"0".repeat(d)}` : "");
  switch (c.kind) {
    case "number": return c.decimals === undefined ? null : `#,##0${dec(c.decimals)}`;
    case "percent": return `0${dec(c.decimals ?? 0)}%`;     // 0.125 is 12.5%, as Kanbo keeps it
    case "currency": { const s = MONEY[c.currency ?? ""]; return s ? `"${s}"#,##0${dec(c.decimals ?? 2)}` : `#,##0${dec(c.decimals ?? 2)} "${(c.currency ?? "").replace(/[^A-Z]/g, "")}"`; }
    case "date": return "dd mmm yyyy";
    case "datetime": return "dd mmm yyyy hh:mm";
    default: return null;
  }
}

const MAX_TEXT = 32767;
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export async function xlsx(sheets: XlsxSheet[], when: Date = new Date()): Promise<Uint8Array> {
  const names = sheetNames(sheets.map((s) => s.name));
  const formats: string[] = [];
  const styleOf = (c: XlsxColumn): number => {
    const code = formatCode(c);
    if (!code) return 0;
    let i = formats.indexOf(code);
    if (i < 0) i = formats.push(code) - 1;
    return i + 2;                       // 0 plain, 1 header
  };
  const bodies: Uint8Array[] = [];
  for (const s of sheets) bodies.push(await sheetXml(s, s.columns.map(styleOf)));
  const files: ZipFile[] = [
    { name: "[Content_Types].xml", data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
    { name: "_rels/.rels", data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `${XML}<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: "xl/styles.xml", data: `${XML}<styleSheet ${NS}>${formats.length ? `<numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(f)}"/>`).join("")}</numFmts>` : ""}<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${formats.length + 2}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>${formats.map((_, i) => `<xf numFmtId="${164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join("")}</cellXfs></styleSheet>` },
    ...bodies.map((b, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: b })),
  ];
  return zip(files, when);
}

async function sheetXml(s: XlsxSheet, styles: number[]): Promise<Uint8Array> {
  const enc = new TextEncoder(), done: Uint8Array[] = [];
  const letters = s.columns.map((_, i) => columnLetter(i));
  const text = (ref: string, t: string, style = 0) => {
    const v = xml(t.slice(0, MAX_TEXT));
    return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t${/^\s|\s$|\n/.test(v) ? ' xml:space="preserve"' : ""}>${v}</t></is></c>`;
  };
  let out = `${XML}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
  if (s.columns.length) out += `<cols>${s.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? widthOf(s, i)}" customWidth="1"/>`).join("")}</cols>`;
  out += `<sheetData><row r="1">${s.columns.map((c, i) => text(`${letters[i]}1`, c.title, 1)).join("")}</row>`;
  await inSlices(s.rows, (row, r) => {
    const n = r + 2;
    let line = `<row r="${n}">`;
    for (let i = 0; i < letters.length; i++) {
      const v = row[i];
      if (v === null || v === undefined || v === "") continue;
      const ref = `${letters[i]}${n}`;
      if (typeof v === "boolean") line += `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
      else if (typeof v === "number") line += Number.isFinite(v) ? `<c r="${ref}"${styles[i] ? ` s="${styles[i]}"` : ""}><v>${v}</v></c>` : "";
      else {
        const kind = s.columns[i].kind;
        const serial = kind === "date" || kind === "datetime" ? excelSerial(v) : null;
        line += serial === null ? text(ref, v) : `<c r="${ref}" s="${styles[i]}"><v>${serial}</v></c>`;
      }
    }
    out += `${line}</row>`;
    if (out.length > STEP) { done.push(enc.encode(out)); out = ""; }
  });
  out += "</sheetData>";
  if (s.columns.length) out += `<autoFilter ref="A1:${letters[letters.length - 1]}${s.rows.length + 1}"/>`;
  done.push(enc.encode(`${out}</worksheet>`));
  return joined(done);
}
function widthOf(s: XlsxSheet, i: number): number {
  let w = s.columns[i].title.length + 4;
  for (let r = 0; r < Math.min(100, s.rows.length); r++) { const v = s.rows[r][i]; if (v !== null && v !== undefined) w = Math.max(w, String(v).split("\n")[0].length + 2); }
  return Math.min(48, Math.max(10, w));
}
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
