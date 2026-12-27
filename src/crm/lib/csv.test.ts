import { describe, expect, it } from "vitest";
import { csvParser, decodeText, detectDelimiter, detectEncoding, fileName, guardCell, looksBinary, parseCsv, parseCsvChunked, toCsv, unguardCell } from "./csv";

const bytes = (t: string) => new TextEncoder().encode(t);

describe("reading", () => {
  it("keeps commas, quotes and line breaks inside quotes, and any kind of line end", () => {
    expect(parseCsv('Name,Note\r\n"Shah, Priya","said ""yes""\nand left"\rBen,\n')).toEqual([["Name", "Note"], ["Shah, Priya", 'said "yes"\nand left'], ["Ben", ""]]);
  });
  it("forgives a quote in the middle of a cell and rows of uneven length", () => {
    expect(parseCsv('a,b,c\n5" pipe,x\n1,2,3,4')).toEqual([["a", "b", "c"], ['5" pipe', "x"], ["1", "2", "3", "4"]]);
  });
  it("gives the same rows however the text is cut up", () => {
    const text = 'a;b\r\n"one ""two""\r\nthree";4\r\n;\r\nlast;"x"';
    const whole = parseCsv(text, ";");
    for (let size = 1; size < 9; size++) {
      const rows: string[][] = [];
      const p = csvParser(";", (r) => rows.push(r));
      for (let i = 0; i < text.length; i += size) p.push(text.slice(i, i + size));
      p.end();
      expect(rows.filter((r) => r.some((c) => c.trim())), `pieces of ${size}`).toEqual(whole);
    }
    expect(whole).toEqual([["a", "b"], ['one "two"\r\nthree', "4"], ["last", "x"]]);
  });
  it("finds the delimiter, including Excel's own note of it, which isn't data", () => {
    expect(detectDelimiter("name;amount\nA;1,50\nB;2,75")).toBe(";");
    expect(detectDelimiter("a\tb\n1\t2")).toBe("\t");
    expect(detectDelimiter("just one column\nof words")).toBe(",");
    expect(parseCsv("\ufeffsep=;\r\na;b\r\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("reads 50,000 rows in slices, stops at the limit and can be stopped", async () => {
    const text = `Name,Email\n${Array.from({ length: 50_000 }, (_, i) => `Person ${i},p${i}@example.com`).join("\n")}`;
    const seen: number[] = [];
    const all = await parseCsvChunked(text, { onProgress: (s) => seen.push(s) });
    expect(all.rows).toHaveLength(50_001);
    expect(all.cut).toBe(false);
    expect(seen[seen.length - 1]).toBe(1);
    expect(await parseCsvChunked(text, { maxRows: 100 })).toMatchObject({ cut: true, rows: { length: 100 } });
    const control = new AbortController();
    control.abort();
    await expect(parseCsvChunked(text.repeat(8), { signal: control.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("letters", () => {
  it("knows UTF-8, Windows and UTF-16 files apart, and reads each", () => {
    expect(decodeText(bytes("Zoë,£5"))).toEqual({ text: "Zoë,£5", encoding: "utf-8" });
    expect(decodeText(new Uint8Array([0x5a, 0x6f, 0xeb, 0x2c, 0xa3, 0x35]))).toEqual({ text: "Zoë,£5", encoding: "windows-1252" });
    const wide = new Uint8Array([0xff, 0xfe, ...[..."Hi,é"].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
    expect(decodeText(wide)).toEqual({ text: "Hi,é", encoding: "utf-16le" });
    expect(detectEncoding(wide.slice(2))).toBe("utf-16le");
  });
  it("spots a spreadsheet picked by mistake", () => {
    expect(looksBinary(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toBe(true);
    expect(looksBinary(bytes("a,b\n1,2"))).toBe(false);
  });
});

describe("writing", () => {
  it("stops a spreadsheet running a cell as a formula, and undoes it on the way back in", () => {
    for (const bad of ["=1+1", "+SUM(A1)", "-2+3+cmd", "@SUM(1)", "\t=1", "\r=1", "'=1"]) { expect(guardCell(bad), bad).toBe(`'${bad}`); expect(unguardCell(guardCell(bad))).toBe(bad); }
  });
  it("leaves numbers and phone numbers as they are", () => {
    for (const ok of ["-12.5", "+447700900123", "plain", "a=b"]) expect(guardCell(ok)).toBe(ok);
  });
  it("quotes only what needs it, and reads back the same", () => {
    const rows = [["Name", "Note"], ["Shah, Priya", 'a "b"\nc'], ["=cmd|' /C calc'!A0", ""]];
    const text = toCsv(rows);
    expect(text).toContain("'=cmd|' /C calc'!A0");
    expect(parseCsv(text).map((r) => r.map(unguardCell))).toEqual(rows);
    expect(toCsv(rows, { bom: true }).charCodeAt(0)).toBe(0xfeff);
  });
  it("makes a file name every computer takes", () => {
    expect(fileName('Deals: Q4/"big"', "csv", "2026-12-26")).not.toMatch(/[\\/:*?"<>|]/);
  });
});
