/* ============================================================
   KANBO CRM — reading .xlsx (no dependency): the zip, then the cells of
   one sheet as text. Days come out as 2026-12-26, so they read the same
   whatever the spreadsheet's country; percentages keep their sign and
   currencies their symbol. Nothing in the file is run: a formula gives
   the answer it had when the file was saved.
   ============================================================ */
import { pacer } from "./csv";

export const isZip = (b: Uint8Array): boolean => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const BROKEN = "That Excel file couldn't be read. Open it in Excel, save it again, or save it as CSV UTF-8.";
/** the most a file may unpack to: a small zip can hold a very big sheet */
const MAX_UNPACKED = 400 * 1024 * 1024;

interface Entry { method: number; size: number; packed: number; at: number }
function entries(b: Uint8Array): Map<string, Entry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = new Map<string, Entry>(), dec = new TextDecoder();
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) { if (end < b.length - 22 - 65535) throw new Error(BROKEN); end--; }
  if (end < 0) throw new Error(BROKEN);
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    if (at + 46 > b.length || v.getUint32(at, true) !== 0x02014b50) throw new Error(BROKEN);
    const name = v.getUint16(at + 28, true), extra = v.getUint16(at + 30, true), note = v.getUint16(at + 32, true);
    out.set(dec.decode(b.subarray(at + 46, at + 46 + name)), { method: v.getUint16(at + 10, true), packed: v.getUint32(at + 20, true), size: v.getUint32(at + 24, true), at: v.getUint32(at + 42, true) });
    at += 46 + name + extra + note;
  }
  return out;
}

const XML_CHARS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (t: string): string => (t.includes("&") ? t.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => (name ? XML_CHARS[name] ?? all : String.fromCodePoint(Math.min(0x10ffff, parseInt(hex ?? dec!, hex ? 16 : 10))))) : t).replace(/_x000D_/g, "").replace(/\r\n?/g, "\n");
/** every <t> of a string, without the phonetic guide some have */
const textIn = (x: string): string => { let out = ""; for (const m of x.replace(/<rPh[\s>][\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1]; return plain(out); };
const attrOf = (tag: string, name: string): string | undefined => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return m ? plain(m[1]) : undefined; };

type Look = "date" | "datetime" | "time" | "percent" | string | null;       // a string: the money symbol or code
function looks(styles: string): Look[] {
  const codes = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\s([^>]*)\/?>/g)) codes.set(Number(attrOf(m[1], "numFmtId")), attrOf(m[1], "formatCode") ?? "");
  const own = (id: number): Look => {
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 58)) return "date";
    if (id === 22) return "datetime";
    if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return "time";
    if (id === 9 || id === 10) return "percent";
    const raw = codes.get(id);
    if (!raw) return null;
    const money = /\[\$([^\]-]*)/.exec(raw)?.[1] || /[£$€¥₹]/.exec(raw)?.[0] || /"\s*([A-Z]{3})\s*"/.exec(raw)?.[1];
    if (money) return money.trim() || null;
    const code = raw.split(";")[0].replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
    if (code.includes("%")) return "percent";
    const day = /[dy]|m{3}/i.test(code), clock = /[hs]/i.test(code);
    return day && clock ? "datetime" : day ? "date" : clock ? "time" : null;
  };
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
  return [...xfs.matchAll(/<xf\s([^>]*?)\/?>/g)].map((m) => own(Number(attrOf(m[1], "numFmtId") ?? 0)));
}
function shown(raw: string, look: Look, from1904: boolean): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || raw.trim() === "") return raw;
  if (look === "date" || look === "datetime" || look === "time") {
    const at = new Date(Date.UTC(1899, 11, 30) + Math.round((n + (from1904 ? 1462 : 0)) * 86400) * 1000);
    if (Number.isNaN(+at) || n < 0) return raw;
    const iso = at.toISOString();
    return look === "time" && n < 1 ? iso.slice(11, 16) : n % 1 && look !== "date" ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
  }
  // 0.1 + 0.2 is kept as 0.30000000000000004
  const tidy = String(+n.toPrecision(15));
  if (look === "percent") return `${+(n * 100).toPrecision(12)}%`;
  if (look) return /^[A-Z]{3}$/.test(look) ? `${tidy} ${look}` : /^[£$€¥₹]$/.test(look) ? (n < 0 ? `-${look}${tidy.slice(1)}` : look + tidy) : tidy;
  return /e/i.test(tidy) && Math.abs(n) >= 1 && Math.abs(n) < 1e21 ? BigInt(Math.round(n)).toString() : tidy;
}
const columnAt = (ref: string): number => { let n = 0; for (let i = 0; i < ref.length; i++) { const c = ref.charCodeAt(i); if (c < 65 || c > 90) break; n = n * 26 + c - 64; } return n - 1; };

export interface XlsxRead {
  /** the sheets people can see */ sheets: string[]; /** those Excel hides: never read, so whoever chose the file has to hear of them */ unseen: string[];
  at: number; rows: string[][]; nums: number[]; /** which of `nums` Excel hides, a filter's say. Their rows are here all the same. */ hidden: Set<number>; cut: boolean;
}
/** One sheet's rows as text, blank ones left out: the one asked for, or the first with anything on it. */
export async function readXlsx(bytes: Uint8Array, opts: { sheet?: number | null; maxRows?: number; signal?: AbortSignal; onProgress?(share: number): void } = {}): Promise<XlsxRead> {
  const files = entries(bytes), rest = pacer(opts.signal), dec = new TextDecoder();
  let unpacked = 0;
  const open = async (name: string, onText: (piece: string) => void | Promise<void>): Promise<boolean> => {
    const e = files.get(name);
    if (!e) return false;
    if (e.at + 30 > bytes.length) throw new Error(BROKEN);
    const v = new DataView(bytes.buffer, bytes.byteOffset + e.at, 30), from = e.at + 30 + v.getUint16(26, true) + v.getUint16(28, true);
    const body = bytes.subarray(from, from + e.packed), text = new TextDecoder();
    if (e.method === 0) { await onText(dec.decode(body)); return true; }
    if (e.method !== 8 || typeof DecompressionStream === "undefined") throw new Error(e.method === 8 ? "This browser can't open Excel files. Save it as CSV UTF-8 and choose that." : BROKEN);
    const ds = new DecompressionStream("deflate-raw" as CompressionFormat), w = ds.writable.getWriter(), r = (ds.readable as ReadableStream<Uint8Array>).getReader();
    void w.write(body as BufferSource).then(() => w.close()).catch(() => {});
    for (;;) {
      const { done, value } = await r.read().catch(() => { throw new Error(BROKEN); });
      if (done) break;
      unpacked += value.length;
      if (unpacked > MAX_UNPACKED) { void r.cancel().catch(() => {}); throw new Error("That file is too big to open here. Save the sheet as CSV UTF-8, or split it."); }
      await onText(text.decode(value, { stream: true }));
      await rest();
    }
    await onText(text.decode());
    return true;
  };
  const whole = async (name: string) => { const parts: string[] = []; const had = await open(name, (t) => { parts.push(t); }); return had ? parts.join("") : ""; };

  const book = await whole("xl/workbook.xml"), rels = await whole("xl/_rels/workbook.xml.rels");
  if (!book) throw new Error(BROKEN.replace("That Excel file", "That file"));
  const target = new Map([...rels.matchAll(/<Relationship\s([^>]*)\/?>/g)].map((m) => [attrOf(m[1], "Id") ?? "", attrOf(m[1], "Target") ?? ""]));
  const all = [...book.matchAll(/<(?:\w+:)?sheet\s([^>]*)\/?>/g)].map((m) => ({ name: attrOf(m[1], "name") ?? "Sheet", hidden: /hidden/i.test(attrOf(m[1], "state") ?? ""), path: target.get(attrOf(m[1], "(?:\\w+:)?id") ?? "") ?? "" }));
  const list = all.filter((s) => !s.hidden && s.path).map((s) => ({ name: s.name, path: s.path.startsWith("/") ? s.path.slice(1) : `xl/${s.path}` }));
  if (!list.length) throw new Error(BROKEN);
  const from1904 = /<workbookPr[^>]*date1904="(?:1|true)"/.test(book);
  const style = looks(await whole("xl/styles.xml"));

  const shared: string[] = [];
  {
    let tail = "";
    await open("xl/sharedStrings.xml", async (piece) => {
      tail += piece;
      let last = 0;
      for (const m of tail.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\/>/g)) { shared.push(m[1] === undefined ? "" : textIn(m[1])); last = m.index + m[0].length; }
      if (last) tail = tail.slice(last);
    });
  }

  const read = async (i: number): Promise<Omit<XlsxRead, "sheets" | "unseen" | "at">> => {
    const rows: string[][] = [], nums: number[] = [], hidden = new Set<number>(), max = opts.maxRows ?? Infinity, size = files.get(list[i].path)?.size ?? 0;
    let cut = false, tail = "", line = 0, seen = 0;
    const row = (tag: string, body: string) => {
      line = Number(attrOf(tag, "r") ?? line + 1);
      const cells: string[] = [];
      let next = 0, any = false;
      for (const m of body.matchAll(/<c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attrOf(m[1], "r"), c = ref ? columnAt(ref) : next;
        next = c + 1;
        if (!m[2] || c < 0 || c > 16383) continue;
        const kind = attrOf(m[1], "t"), v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(m[2])?.[1];
        const t = kind === "s" ? shared[Number(v)] ?? "" : kind === "inlineStr" ? textIn(m[2]) : v === undefined ? "" : kind === "b" ? (v === "1" ? "Yes" : "No") : kind === "str" || kind === "d" ? plain(v) : kind === "e" ? "" : shown(plain(v), style[Number(attrOf(m[1], "s") ?? 0)] ?? null, from1904);
        if (!t) continue;
        while (cells.length < c) cells.push("");
        cells[c] = t;
        if (t.trim()) any = true;
      }
      if (!any) return;
      if (rows.length >= max) { cut = true; return; }
      rows.push(cells); nums.push(line);
      if (/^(?:1|true)$/.test(attrOf(tag, "hidden") ?? "")) hidden.add(line);
    };
    await open(list[i].path, async (piece) => {
      seen += piece.length;
      if (cut) return;
      tail += piece;
      let last = 0;
      for (const m of tail.matchAll(/<row((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/row>)/g)) { row(m[1], m[2] ?? ""); last = m.index + m[0].length; }
      if (last) tail = tail.slice(last);
      if (size) opts.onProgress?.(Math.min(1, seen / size));
      await rest();
    });
    return { rows, nums, hidden, cut };
  };
  const sheets = list.map((s) => s.name), unseen = all.filter((s) => s.hidden).map((s) => s.name);
  if (opts.sheet !== null && opts.sheet !== undefined) { const at = Math.min(opts.sheet, list.length - 1); return { sheets, unseen, at, ...(await read(at)) }; }
  for (let i = 0; i < list.length; i++) { const got = await read(i); if (got.rows.length || i === list.length - 1) return { sheets, unseen, at: got.rows.length ? i : 0, ...got }; }
  throw new Error(BROKEN);
}
