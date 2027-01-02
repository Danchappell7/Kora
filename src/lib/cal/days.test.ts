import { describe, expect, it } from "vitest";
import { addDays, addMonths, addWorkdays, clock, dayAt, daysFrom, instantOf, isDay, minuteAt, monthGrid, monthsFull, monthsShort, offsetAt, weekNumber, weekOfDays, weekStartOf } from "./days";

const at = (iso: string) => Date.parse(iso);
describe("days, minutes and zones", () => {
  it("knows what the clock says somewhere", () => {
    expect(offsetAt(at("2027-07-01T12:00Z"), "Europe/London")).toBe(60);
    expect(offsetAt(at("2027-01-01T12:00Z"), "Asia/Kathmandu")).toBe(345);
    expect(dayAt(at("2027-01-01T23:30Z"), "Europe/Paris")).toBe("2027-01-02");
    expect(minuteAt(at("2027-01-01T23:30Z"), "Europe/Paris")).toBe(30);
    expect(dayAt(at("2027-01-01T03:00Z"), "America/New_York")).toBe("2026-12-31");
  });
  it("goes there and back, every quarter of an hour of the days the clocks change", () => {
    for (const [zone, day] of [["Europe/London", "2027-03-28"], ["Europe/London", "2027-10-31"], ["America/New_York", "2027-03-14"], ["America/New_York", "2027-11-07"], ["Australia/Lord_Howe", "2027-04-04"], ["Australia/Lord_Howe", "2027-10-03"], ["UTC", "2027-01-01"]] as const) {
      for (let m = 0; m < 1440; m += 15) {
        const ms = instantOf(day, m, zone), back = minuteAt(ms, zone);
        // (an hour, or half of one, that the clock skips is the only time it can't be the same)
        if (back !== m) { expect(back).toBeGreaterThan(m); expect(back - m).toBeLessThanOrEqual(60); expect(offsetAt(ms, zone)).not.toBe(offsetAt(ms - 3 * 3600_000, zone)); }
        expect(dayAt(ms, zone)).toBe(day);
      }
    }
  });
  it("puts a minute that doesn't exist after the gap, and one that comes twice at the first", () => {
    expect(new Date(instantOf("2027-03-28", 90, "Europe/London")).toISOString()).toBe("2027-03-28T01:30:00.000Z");   // 01:30 is skipped: 02:30 BST
    expect(new Date(instantOf("2027-10-31", 90, "Europe/London")).toISOString()).toBe("2027-10-31T00:30:00.000Z");   // the first 01:30, still BST
    expect(new Date(instantOf("2027-11-07", 90, "America/New_York")).toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(new Date(instantOf("2027-06-01", 540, "Europe/London")).toISOString()).toBe("2027-06-01T08:00:00.000Z");
    expect(new Date(instantOf("2027-01-01", 1440, "Europe/London")).toISOString()).toBe("2027-01-02T00:00:00.000Z");
  });
  it("counts days, weeks and months", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(daysFrom("2026-12-30", "2027-01-02")).toBe(3);
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28");
    expect(weekStartOf("2027-01-01", 0)).toBe("2026-12-27");
    expect([weekNumber("2027-01-01"), weekNumber("2027-01-04"), weekNumber("2026-12-28"), weekNumber("2024-12-30")]).toEqual([53, 1, 53, 1]);
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-01-15", -1)).toBe("2026-12-15");
    const g = monthGrid("2027-02-10"); expect(g.length).toBe(28); expect(g[0]).toBe("2027-02-01");
    expect(monthGrid("2027-01-10").length).toBe(35);
    expect(isDay("2027-02-30")).toBe(false);
  });
  it("a row of days has the number of the week most of it is in, whatever day weeks begin on; and work days skip the weekends", () => {
    const from = (d: string) => Array.from({ length: 7 }, (_, i) => addDays(d, i));
    expect([weekOfDays(from("2027-01-03")), weekOfDays(from("2027-01-02")), weekOfDays(from("2027-01-04")), weekOfDays(["2027-01-08", "2027-01-11"])]).toEqual([1, 1, 1, 1]); expect(weekOfDays(from("2026-12-27"))).toBe(53);
    expect([addWorkdays("2027-01-08", 3), addWorkdays("2027-01-08", -3), addWorkdays("2027-01-09", 1)]).toEqual(["2027-01-13", "2027-01-05", "2027-01-11"]);
  });
  it("says the time both ways", () => {
    expect([clock(570), clock(570, true), clock(0, true), clock(780, true), clock(1440)]).toEqual(["09:30", "9:30 AM", "12 AM", "1 PM", "00:00"]);
  });
});
it("the heading's months: whole on a computer, and on a phone in the ten letters there's room for", () => {
  const now = "2027-01-02"; expect([monthsFull("2026-12-28", "2027-01-03"), monthsFull("2028-01-03", "2028-01-09")]).toEqual(["Dec – Jan 2027", "January 2028"]);
  const short = (a: string, b = a, today = now) => monthsShort(a, b, today); expect([short("2027-01-04"), short("2026-12-28", "2027-01-03"), short("2026-12-28", "2027-01-03", "2026-12-30"), short("2027-03-29", "2027-04-04")]).toEqual(["January", "Dec – Jan", "Dec – Jan", "Mar – Apr"]);
  expect([short("2028-01-03"), short("2026-09-20"), short("2028-02-28", "2028-03-05")]).toEqual(["Jan 2028", "Sep 2026", "Feb 2028"]); for (let m = 1; m < 13; m++) expect(short(`2029-${String(m).padStart(2, "0")}-28`, `2029-${String(Math.min(12, m + 1)).padStart(2, "0")}-03`).length).toBeLessThan(11);
});
