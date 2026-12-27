import { describe, expect, it } from "vitest";
import { columnLetter, crc32, excelSerial, uniqueNames, xlsx, zip } from "./xlsx";

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const d = new DecompressionStream("deflate-raw"), w = d.writable.getWriter(), r = d.readable.getReader(), out: number[] = [];
  void w.write(data as BufferSource); void w.close();
  for (;;) { const { done, value } = await r.read(); if (done) return new Uint8Array(out); for (const b of value as Uint8Array) out.push(b); }
}
/** Reads a zip back: name → text. Understands stored and deflated entries, from the central directory. */
async function unzip(z: Uint8Array): Promise<Record<string, string>> {
  const v = new DataView(z.buffer, z.byteOffset, z.byteLength), dec = new TextDecoder(), out: Record<string, string> = {};
  let end = z.length - 22;
  while (v.getUint32(end, true) !== 0x06054b50) end--;
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true), size = v.getUint32(at + 20, true), nameLen = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true);
    const name = dec.decode(z.subarray(at + 46, at + 46 + nameLen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    let data: Uint8Array = z.slice(start, start + size);
    if (method === 8) data = await inflate(data);
    expect(crc32(data) >>> 0, name).toBe(crc);
    out[name] = dec.decode(data);
    at += 46 + nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}

describe("zip", () => {
  it("holds every file, with the right checksum, under a name of its own", async () => {
    expect(crc32(new TextEncoder().encode("123456789")) >>> 0).toBe(0xcbf43926);
    const got = await unzip(await zip([{ name: "Records/Café.csv", data: "a,b\r\n".repeat(500) }, { name: "Empty.csv", data: "" }]));
    expect(got).toEqual({ "Records/Café.csv": "a,b\r\n".repeat(500), "Empty.csv": "" });
  });
});

describe("workbooks", () => {
  it("keeps every row of a big sheet, in order, with a checksum that holds", async () => {
    const n = 12000;
    const book = await unzip(await xlsx([{ name: "Big", columns: [{ title: "Name", kind: "text" }, { title: "Spend", kind: "number" }], rows: Array.from({ length: n }, (_, i) => [`Café ${i} 🌱`, i]) }]));
    const sheet = book["xl/worksheets/sheet1.xml"];
    expect(sheet.length).toBeGreaterThan(3 * 256 * 1024);                       // several steps' worth
    const rows = [...sheet.matchAll(/<row r="(\d+)"><c r="A\d+" t="inlineStr"><is><t>([^<]*)<\/t><\/is><\/c><c r="B\d+"><v>(\d+)<\/v><\/c><\/row>/g)];
    expect(rows).toHaveLength(n);
    expect(rows.every((m, i) => m[1] === String(i + 2) && m[2] === `Café ${i} 🌱` && m[3] === String(i))).toBe(true);
    expect(sheet.endsWith("</worksheet>")).toBe(true);
  });
  it("writes typed cells: numbers, money, shares, days, yes and no, and text that can't run", async () => {
    const book = await unzip(await xlsx([{
      name: "Deals", columns: [{ title: "Name", kind: "text" }, { title: "Value", kind: "currency", currency: "GBP", decimals: 0 }, { title: "Chance", kind: "percent" }, { title: "Closes", kind: "date" }, { title: "Won", kind: "bool" }],
      rows: [["=HYPERLINK(1) & <b>", 1200, 0.25, "2026-12-26", true], [null, null, null, null, false]],
    }]));
    const sheet = book["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain("=HYPERLINK(1) &amp; &lt;b&gt;");
    expect(sheet).not.toMatch(/<f[ >]/);
    expect(sheet).toMatch(/<c r="B2"[^>]*><v>1200<\/v>/);
    expect(sheet).toMatch(/<c r="C2"[^>]*><v>0.25<\/v>/);
    expect(sheet).toContain(`<v>${excelSerial("2026-12-26")}</v>`);
    expect(sheet).toMatch(/<c r="E2"[^>]*t="b"[^>]*><v>1<\/v>/);
    expect(book["xl/styles.xml"]).toContain("£");
    for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"]) expect(book[part], part).toBeTruthy();
    for (const xml of Object.values(book)) expect(new DOMParser().parseFromString(xml, "application/xml").querySelector("parsererror")).toBeNull();
  });
  it("counts days and columns the way Excel does", () => {
    expect(excelSerial("1900-03-01")).toBe(61);
    expect(excelSerial("2026-01-01")).toBe(46023);
    expect([0, 25, 26, 701, 702].map(columnLetter)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });
  it("gives every sheet a name Excel accepts, all different", async () => {
    const sheets = ["Deals/2026", "deals 2026", "x".repeat(40), "x".repeat(40), ""].map((name) => ({ name, columns: [{ title: "A", kind: "text" as const }], rows: [["1"]] }));
    const names = [...(await unzip(await xlsx(sheets)))["xl/workbook.xml"].matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toHaveLength(5);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(5);
    for (const n of names) { expect(n.length).toBeLessThanOrEqual(31); expect(n).not.toMatch(/[\\/?*[\]:]/); expect(n).not.toBe(""); }
  });
  it("numbers two files of one name in a zip", () => { expect(uniqueNames(["A.csv", "a.csv", "B.csv"])).toEqual(["A.csv", "a (2).csv", "B.csv"]); });
});
