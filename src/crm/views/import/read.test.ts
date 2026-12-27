import { describe, expect, it } from "vitest";
import { currencyIn, dateOrder, detectType, headerRow, marksOf, readBool, readDate, readNumber, readSerial, wallToIso } from "./read";

/** a whole column, each cell with the others beside it */
const column = (cells: string[], money = false) => { const marks = marksOf(cells.map((c) => [c, 1] as const), money); return { read: cells.map((c) => readNumber(c, null, marks)), doubts: Object.values(marks).filter((m) => !m.sure).map((m) => m.eg) }; };

describe("dates", () => {
  it("reads the ways people write a day, in either order", () => {
    for (const [t, order] of [["2026-12-26", "dmy"], ["26/12/2026", "dmy"], ["12/26/2026", "mdy"], ["26 Dec 2026", "dmy"], ["December 26th, 2026", "dmy"], ["26.12.26", "dmy"]] as const) expect(readDate(t, order)?.day, t).toBe("2026-12-26");
    expect(readDate("26/12/2026 2:30 pm")).toMatchObject({ day: "2026-12-26", time: "14:30" });
    expect(readSerial("46382")?.day).toBe("2026-12-26");
  });
  it("refuses days that don't exist", () => { for (const t of ["31/02/2026", "2026-13-01", "soon", "12"]) expect(readDate(t), t).toBeNull(); });
  it("works the order out from the column, and says when it can't", () => {
    expect(dateOrder(["03/04/2026", "25/12/2026"])).toEqual({ order: "dmy", sure: true });
    expect(dateOrder(["03/04/2026", "12/25/2026"])).toEqual({ order: "mdy", sure: true });
    expect(dateOrder(["03/04/2026", "05/06/2026"])).toEqual({ order: "dmy", sure: false });
  });
  it("turns wall time into a moment, summer time included", () => {
    expect(wallToIso("2026-07-01", "09:00", "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
    expect(wallToIso("2026-12-01", "09:00", "Europe/London")).toBe("2026-12-01T09:00:00.000Z");
  });
});

describe("numbers and yes or no", () => {
  it("reads money, brackets for minus, and both decimal marks", () => {
    expect(readNumber("£1,250.50")).toBe(1250.5);
    expect(readNumber("(200)")).toBe(-200);
    expect(readNumber("1.250,50")).toBe(1250.5);
    expect(readNumber("€ 1 250")).toBe(1250);
    expect(readNumber("about 5")).toBeNull();
    expect(readNumber("USD -500")).toBe(-500);
  });
  it("won't guess at thousands set off in two ways", () => { expect([readNumber("1,000 000"), readNumber("1 000 000,50"), readNumber("1 000 000.5")]).toEqual([null, 1000000.5, 1000000.5]); });
  it("reads each number by its own shape, whatever the ones beside it look like", () => {
    // the ones that went in a thousand times too small
    expect(column(["£1,000", "$25,000", "€9.500,00", "£2,000", "£2,000"], true)).toEqual({ read: [1000, 25000, 9500, 2000, 2000], doubts: [] });
    expect(column(["£4,000", "0", "12000", "€9.500,00", "-£350.00", "£1.2m", "£12,500.00", "TBC", "$18,000"], true)).toEqual({ read: [4000, 0, 12000, 9500, -350, 1200000, 12500, null, 18000], doubts: [] });
    for (const [t, n] of [["1.234.567", 1234567], ["1,234,567.8", 1234567.8], ["1.234.567,8", 1234567.8], ["10,00,000", 1000000], ["0.125", 0.125], [".5", 0.5], ["1234,5", 1234.5], ["12,34", 12.34], ["1 234 567,89", 1234567.89], ["£1,250k", 1250000], ["1.250k", 1250], ["$2.5bn", 2.5e9], ["1.5 million", 1500000], ["12.500%", 12.5], ["5,-", 5]] as const) expect(readNumber(t), t).toBe(n);
    for (const t of ["1,23,4", "12.03.2024", "1,2,3", "1.23,456.7", "12 34", "5 apples"]) expect(readNumber(t), t).toBeNull();
  });
  it("lets the column settle what a number can't say, and says when it can't either", () => {
    expect(column(["3,75", "2,5", "1,234"])).toEqual({ read: [3.75, 2.5, 1.234], doubts: [] });
    expect(column(["3.75", "1.234"])).toEqual({ read: [3.75, 1.234], doubts: [] });
    expect(column(["€9.500", "€12.000"], true)).toEqual({ read: [9500, 12000], doubts: [] });
    // nothing to go by: thousands, and it's said
    expect(column(["1.234", "5.678"])).toEqual({ read: [1234, 5678], doubts: ["1.234"] });
    // both ways in one currency: the size of the others decides, and it's said
    expect(column(["£1,000", "£9.500,00"], true)).toEqual({ read: [1000, 9500], doubts: ["£1,000"] });
    expect(column(["£1.459", "£1.50", "£1.62"], true)).toEqual({ read: [1.459, 1.5, 1.62], doubts: ["£1.459"] });
  });
  it("goes by what someone says, where it couldn't tell", () => {
    const marks = marksOf([["1.234", 1], ["£1,000", 1]], true);
    expect([readNumber("1.234", ".", marks), readNumber("1.234", "none", marks), readNumber("£1,000", ".", marks), readNumber("£1,000", ",", marks)]).toEqual([1.234, 1234, 1000, 1000]);
  });
  it("knows which currency an amount is in", () => {
    for (const [t, c] of [["£5", "GBP"], ["$5", "USD"], ["US$5", "USD"], ["A$5", "AUD"], ["5 CHF", "CHF"], ["5000USD", "USD"], ["AUD $5", "AUD"], ["R$ 5", "BRL"], ["5", null], ["5 euros", null]] as const) expect(currencyIn(t), t).toBe(c);
    expect(currencyIn("$5", "CAD")).toBe("CAD");
    expect(currencyIn("$5", "GBP")).toBe("USD");
  });
  it("knows yes from no from neither", () => { expect([readBool("Yes"), readBool("N"), readBool("TRUE"), readBool("0"), readBool("maybe")]).toEqual([true, false, true, false, null]); });
});

describe("what a column holds", () => {
  const cases: [string[], string][] = [
    [["a@b.com", "c@d.co.uk"], "email"], [["https://x.com/a", "https://y.com"], "url"], [["acme.com", "beta.co.uk"], "domain"], [["+44 7700 900123", "020 7946 0000"], "phone"],
    [["12/01/2026", "14/02/2026"], "date"], [["£5", "£1,200"], "currency"], [["5", "12.5"], "number"], [["yes", "no", "yes"], "checkbox"],
    [["Gold", "Silver", "Gold", "Silver", "Gold", "Bronze", "Gold", "Silver"], "select"], [["A long thought about one thing", "Another, quite different from it", "And a third that repeats neither"], "text"],
  ];
  it.each(cases)("%j is %s", (values, type) => { expect(detectType(values).type).toBe(type); });
});

describe("the row of names", () => {
  it("is found under a title, and isn't invented", () => {
    expect(headerRow([["Name", "Email"], ["Priya", "p@x.com"]])).toBe(0);
    expect(headerRow([["Contacts, March", "", ""], ["Name", "Email", "Phone"], ["Priya", "p@x.com", "020 7946 0000"]])).toBe(1);
    expect(headerRow([["Priya", "p@x.com", "12"], ["Ben", "b@x.com", "15"]])).toBe(-1);
  });
});
