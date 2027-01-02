// @vitest-environment node
/* How an event repeats, on the server: rules read and written, counted out, moved, and said Outlook's way. */
import { describe, expect, it } from "vitest";
import { countBefore, days, fromGraph, moveRule, parseRule, toGraph, writeRule } from "./calRepeat.ts";

const L = "Europe/London", rule = (s: string, tz = L) => parseRule(s, tz)!;
const some = (s: string, start: string, n = 6) => { const out: string[] = []; for (const d of days(rule(s), start)) { out.push(d); if (out.length === n) break; } return out; };
const timed = { allDay: false, tz: L };

describe("rules", () => {
  it("are read and written back; when one ends is said in the event's own way", () => {
    for (const s of ["FREQ=DAILY", "FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=MO,WE", "FREQ=MONTHLY;BYMONTHDAY=-1", "FREQ=MONTHLY;BYDAY=2TU;COUNT=5", "FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"]) expect(writeRule(rule(s), timed)).toBe(s);
    // (late on the last day in London, in summer: an hour earlier in Greenwich)
    expect(writeRule(rule("FREQ=DAILY;UNTIL=20270630"), timed)).toBe("FREQ=DAILY;UNTIL=20270630T225959Z");
    expect(writeRule(rule("RRULE:FREQ=DAILY;UNTIL=20270630T225959Z"), { allDay: true, tz: L })).toBe("FREQ=DAILY;UNTIL=20270630");
    expect(rule("FREQ=DAILY;UNTIL=20270701T035959Z", "America/New_York").until).toBe("2027-06-30");
    // (cut a second before the nine o'clock of the 30th: that one isn't in it)
    expect(parseRule("FREQ=DAILY;UNTIL=20270630T075959Z", L, "09:00")!.until).toBe("2027-06-29");
    expect(parseRule("FREQ=DAILY;UNTIL=20270630T080000Z", L, "09:00")!.until).toBe("2027-06-30");
  });
  it("what Kanbo doesn't work with is nothing at all, never half a rule", () => {
    for (const s of ["", "FREQ=HOURLY", "FREQ=DAILY;BYHOUR=9", "FREQ=YEARLY;BYDAY=20MO", "FREQ=YEARLY;BYWEEKNO=3", "FREQ=WEEKLY;BYDAY=2MO", "FREQ=DAILY;COUNT=0", "FREQ=DAILY;COUNT=3;UNTIL=20270101", "FREQ=DAILY;UNTIL=20270231", "FREQ=DAILY;FREQ=WEEKLY", "FREQ=DAILY\nATTENDEE:x", "FREQ=DAILY;INTERVAL=-2", 7, null, "FREQ=DAILY;" + "X".repeat(600)]) expect(parseRule(s, L), String(s)).toBeNull();
  });
  it("fall on their days", () => {
    expect(some("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2027-01-06", 4)).toEqual(["2027-01-06", "2027-01-08", "2027-01-11", "2027-01-13"]);
    expect(some("FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO", "2027-01-04", 4)).toEqual(["2027-01-04", "2027-01-10", "2027-01-18", "2027-01-24"]);
    expect(some("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,MO", "2027-01-04", 4)).toEqual(["2027-01-04", "2027-01-17", "2027-01-18", "2027-01-31"]);
    expect(some("FREQ=MONTHLY", "2027-01-31", 4)).toEqual(["2027-01-31", "2027-03-31", "2027-05-31", "2027-07-31"]);
    expect(some("FREQ=MONTHLY;BYMONTHDAY=-1", "2027-01-31", 3)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
    expect(some("FREQ=MONTHLY;BYDAY=-1FR", "2027-01-29", 3)).toEqual(["2027-01-29", "2027-02-26", "2027-03-26"]);
    expect(some("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1", "2027-01-01", 3)).toEqual(["2027-01-01", "2027-02-01", "2027-03-01"]);
    expect(some("FREQ=YEARLY", "2024-02-29", 2)).toEqual(["2024-02-29", "2028-02-29"]);
    expect(some("FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "2027-01-01", 3)).toEqual(["2027-01-01", "2027-01-04", "2027-01-05"]);
    expect(some("FREQ=DAILY;COUNT=3", "2027-01-30")).toEqual(["2027-01-30", "2027-01-31", "2027-02-01"]);
    expect(some("FREQ=DAILY;INTERVAL=2;UNTIL=20270204", "2027-01-30")).toEqual(["2027-01-30", "2027-02-01", "2027-02-03"]);
    expect(countBefore(rule("FREQ=WEEKLY;BYDAY=TU;COUNT=10"), "2027-01-05", "2027-02-02")).toBe(4);
  });
});

describe("a series that goes with one of its days", () => {
  const moved = (s: string, start: string, from: string, to: string) => { const m = moveRule(rule(s), start, from, to); return m && [writeRule(m.rule, { allDay: true, tz: L }), m.start]; };
  it("a weekly one to another weekday, and its end with it", () => {
    expect(moved("FREQ=WEEKLY;BYDAY=WE;UNTIL=20270303", "2027-01-06", "2027-01-20", "2027-01-21")).toEqual(["FREQ=WEEKLY;BYDAY=TH;UNTIL=20270304", "2027-01-07"]);
    expect(moved("FREQ=WEEKLY", "2027-01-06", "2027-01-20", "2027-01-18")).toEqual(["FREQ=WEEKLY;BYDAY=MO", "2027-01-04"]);
  });
  it("of several weekdays only that one", () => {
    expect(moved("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2027-01-04", "2027-01-13", "2027-01-14")).toEqual(["FREQ=WEEKLY;BYDAY=MO,TH,FR", "2027-01-04"]);
    expect(moved("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2027-01-04", "2027-01-11", "2027-01-14")).toEqual(["FREQ=WEEKLY;BYDAY=WE,TH,FR", "2027-01-06"]);
    expect(moved("FREQ=WEEKLY;BYDAY=MO,WE", "2027-01-04", "2027-01-11", "2027-01-20")).toBeNull();
  });
  it("monthly and yearly ones to the date or the weekday it lands on", () => {
    expect(moved("FREQ=MONTHLY;BYMONTHDAY=15", "2027-01-15", "2027-03-15", "2027-03-20")).toEqual(["FREQ=MONTHLY;BYMONTHDAY=20", "2027-01-20"]);
    expect(moved("FREQ=MONTHLY", "2027-01-28", "2027-02-28", "2027-03-02")).toEqual(["FREQ=MONTHLY;BYMONTHDAY=2", "2027-02-02"]);
    expect(moved("FREQ=MONTHLY;BYDAY=2TU", "2027-01-12", "2027-02-09", "2027-02-18")).toEqual(["FREQ=MONTHLY;BYDAY=3TH", "2027-01-21"]);
    expect(moved("FREQ=MONTHLY;BYDAY=-1FR", "2027-01-29", "2027-02-26", "2027-02-25")).toEqual(["FREQ=MONTHLY;BYDAY=-1TH", "2027-01-28"]);
    expect(moved("FREQ=YEARLY", "2025-03-04", "2027-03-04", "2027-04-02")).toEqual(["FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=2", "2025-04-02"]);
  });
  it("the same day is the same rule", () => expect(moved("FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1", "2027-01-04", "2027-02-01", "2027-02-01")).toEqual(["FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1", "2027-01-04"]));
});

describe("Outlook's way of saying it", () => {
  it("there and back", () => {
    for (const s of ["FREQ=DAILY;INTERVAL=3", "FREQ=WEEKLY;WKST=MO;BYDAY=MO,TU", "FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15", "FREQ=MONTHLY;BYDAY=2TH", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15", "FREQ=YEARLY;BYMONTH=11;BYDAY=-1TH", "FREQ=MONTHLY;BYMONTHDAY=-1"]) {
      const g = toGraph(rule(s), "2027-01-04"), back = fromGraph(g);
      expect(back && writeRule(back.rule, timed), s).toBe(s);
    }
    expect(toGraph(rule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU;UNTIL=20270331"), "2027-01-04")).toEqual({
      pattern: { type: "weekly", interval: 2, daysOfWeek: ["monday", "tuesday"], firstDayOfWeek: "monday" }, range: { type: "endDate", startDate: "2027-01-04", endDate: "2027-03-31" } });
    expect(toGraph(rule("FREQ=MONTHLY;BYDAY=-1FR;COUNT=4"), "2027-01-29")).toEqual({
      pattern: { type: "relativeMonthly", interval: 1, daysOfWeek: ["friday"], index: "last" }, range: { type: "numbered", startDate: "2027-01-29", numberOfOccurrences: 4 } });
  });
  it("a rule it has no words for is refused, not bent", () => {
    for (const s of ["FREQ=MONTHLY;BYMONTHDAY=1,15", "FREQ=MONTHLY;BYDAY=1MO,3MO", "FREQ=YEARLY;BYMONTH=1,7", "FREQ=MONTHLY;BYMONTHDAY=-2", "FREQ=DAILY;BYDAY=MO;INTERVAL=2"]) expect(toGraph(rule(s), "2027-01-04"), s).toBeNull();
    for (const g of [null, {}, { pattern: { type: "weekly" }, range: { startDate: "2027-01-04" } }, { pattern: { type: "daily" }, range: { startDate: "x" } }]) expect(fromGraph(g)).toBeNull();
  });
});
