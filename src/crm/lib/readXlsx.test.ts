import { describe, expect, it } from "vitest";
import { isZip, readXlsx } from "./readXlsx";
import { xlsx } from "./xlsx";

const book = () => xlsx([
  { name: "People", columns: [{ title: "Name", kind: "text" }, { title: "Joined", kind: "date" }, { title: "Seen", kind: "datetime" }, { title: "Spend", kind: "currency", currency: "GBP", decimals: 2 }, { title: "Chance", kind: "percent" }, { title: "Active", kind: "bool" }, { title: "Score", kind: "number" }],
    rows: [["Zoë & Co <1>", "2026-12-26", "2026-12-26 14:05", 1250.5, 0.01, true, 7], [null, null, null, null, null, null, null], ["=1+1", "1999-01-01", null, null, 1, false, -3.25]] },
  { name: "Other", columns: [{ title: "A", kind: "text" }], rows: [["b"]] },
]);

describe("reading a workbook", () => {
  it("reads what a person sees: days, times, money and percentages", async () => {
    const bytes = await book();
    expect(isZip(bytes)).toBe(true);
    const r = await readXlsx(bytes);
    expect(r.sheets).toEqual(["People", "Other"]);
    expect(r.rows[0]).toEqual(["Name", "Joined", "Seen", "Spend", "Chance", "Active", "Score"]);
    expect(r.rows[1]).toEqual(["Zoë & Co <1>", "2026-12-26", "2026-12-26 14:05", "£1250.5", "1%", expect.stringMatching(/^(TRUE|Yes)$/i), "7"]);
    expect(r.rows[2].slice(0, 2)).toEqual(["=1+1", "1999-01-01"]);
    expect(r.rows[2][4]).toBe("100%");
  });
  it("numbers rows as the spreadsheet does, blank ones counted", async () => { expect((await readXlsx(await book())).nums).toEqual([1, 2, 4]); });
  it("opens another sheet, and stops at the most rows it may have", async () => {
    expect((await readXlsx(await book(), { sheet: 1 })).rows).toEqual([["A"], ["b"]]);
    expect(await readXlsx(await book(), { maxRows: 2 })).toMatchObject({ cut: true, rows: [expect.any(Array), expect.any(Array)] });
  });
  it("says so when a file is broken", async () => {
    await expect(readXlsx(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]))).rejects.toThrow(/\w{3}/);
  });
});
