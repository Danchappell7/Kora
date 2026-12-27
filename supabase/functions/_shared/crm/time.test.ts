import { describe, expect, it } from "vitest";
import {
  addMonths, addTime, ago, bucketFor, bucketLabel, bucketStart, bucketsIn, dayStart, formatDateTime, formatDuration, localDay, localTime, parseWhen, previousRange,
  rangeBounds, rangeDays, validDay, validZone, weekday, zonedTime,
} from "./time.ts";

const LON = "Europe/London", NY = "America/New_York";
const now = new Date("2026-12-26T20:00:00Z");           // Saturday evening
const iso = (d: Date) => d.toISOString();

describe("days in a zone", () => {
  it("puts a moment on the right side of midnight", () => {
    expect(localDay("2026-06-30T23:30:00Z", LON)).toBe("2026-07-01");      // BST
    expect(localDay("2026-12-31T23:30:00Z", LON)).toBe("2026-12-31");
    expect(localDay("2026-12-31T23:30:00Z", "Asia/Tokyo")).toBe("2027-01-01");
    expect(localDay("2026-01-01T03:00:00Z", NY)).toBe("2025-12-31");
    expect(localDay("2026-04-03", "Pacific/Auckland")).toBe("2026-04-03");  // a plain date never shifts
    expect(localTime("2026-06-30T23:30:00Z", LON)).toBe("00:30");
    expect(localTime("2026-01-01T00:00:00Z", "Asia/Kolkata")).toBe("05:30");
  });
  it("agrees with Intl on every hour around both clock changes", () => {
    for (const tz of [LON, NY, "Australia/Lord_Howe", "Africa/Casablanca", "America/Sao_Paulo"]) {
      const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
      for (const from of ["2026-02-10T00:15:00Z", "2026-10-20T00:15:00Z", "2018-10-30T00:15:00Z"])
        for (let h = 0; h < 24 * 50; h += 1) {
          const t = new Date(Date.parse(from) + h * 3_600_000);
          expect(`${localDay(iso(t), tz)}, ${localTime(iso(t), tz)}`).toBe(f.format(t));
        }
    }
  });
  it("finds the moment of a local time, through both clock changes", () => {
    expect(iso(zonedTime("2026-07-01", "09:00", LON))).toBe("2026-07-01T08:00:00.000Z");
    expect(iso(zonedTime("2026-03-29", "01:30", LON))).toBe("2026-03-29T01:30:00.000Z");   // skipped: 01:30 becomes 02:30 BST
    expect(iso(zonedTime("2026-10-25", "01:30", LON))).toBe("2026-10-25T00:30:00.000Z");   // twice: the first
    expect(iso(zonedTime("2026-11-01", "01:30", NY))).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(dayStart("2026-03-29", LON))).toBe("2026-03-29T00:00:00.000Z");
    expect(iso(dayStart("2026-03-30", LON))).toBe("2026-03-29T23:00:00.000Z");
    expect(iso(dayStart("2018-11-04", "America/Sao_Paulo"))).toBe("2018-11-04T03:00:00.000Z");   // midnight itself was skipped
  });
  it("copes with a zone it doesn't know", () => {
    expect(validZone("Mars/Base")).toBe(false);
    expect(localDay("2026-12-26T20:00:00Z", "Mars/Base")).toBe("2026-12-26");
  });
});

describe("ranges", () => {
  it("counts days, weeks and quarters from the person's own today", () => {
    expect(rangeDays({ unit: "day", n: 7, dir: "last" }, now, LON)).toEqual({ from: "2026-12-19", to: "2026-12-26" });
    expect(rangeDays({ unit: "day", n: 1, dir: "next" }, now, LON)).toEqual({ from: "2026-12-26", to: "2026-12-27" });
    expect(rangeDays({ unit: "week", n: 1, dir: "this" }, now, LON)).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(rangeDays({ unit: "quarter", n: 1, dir: "this" }, now, LON)).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(rangeDays({ unit: "month", n: 1, dir: "last" }, new Date("2026-03-31T12:00:00Z"), LON).from).toBe("2026-02-28");
    expect(rangeDays({ unit: "day", n: 1, dir: "this" }, now, "Asia/Tokyo")).toEqual({ from: "2026-12-27", to: "2026-12-27" });
  });
  it("gives bounds in real time, 23 and 25 hour days included", () => {
    const spring = rangeBounds({ from: "2026-03-29", to: "2026-03-29" }, now, LON), autumn = rangeBounds({ from: "2026-10-25", to: "2026-10-25" }, now, LON);
    expect((+spring.to - +spring.from) / 3_600_000).toBe(23);
    expect((+autumn.to - +autumn.from) / 3_600_000).toBe(25);
  });
  it("leaves an open end open and turns a backwards range round", () => {
    const open = rangeBounds({ from: "2026-01-01" }, now, LON);
    expect(+open.to).toBeGreaterThan(Date.parse("9000-01-01"));
    expect(+rangeBounds({}, now, NY).from).toBeLessThan(Date.parse("1200-01-01"));
    expect(rangeDays({ from: "2026-05-02", to: "2026-05-01" }, now, LON)).toEqual({ from: "2026-05-01", to: "2026-05-02" });
  });
  it("finds the period before", () => {
    expect(previousRange({ unit: "month", n: 1, dir: "this" }, now, LON)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(previousRange({ from: "2026-03-01", to: "2026-03-10" }, now, LON)).toEqual({ from: "2026-02-19", to: "2026-02-28" });
    expect(previousRange({ from: "2026-03-01" }, now, LON)).toBeNull();
  });
  it("knows the whole week, month, quarter or year before this one", () => {
    const before = (unit: "day" | "week" | "month" | "quarter" | "year", n = 1) => { const { from, to } = rangeDays({ unit, n, dir: "previous" }, now, LON); return `${from} ${to}`; };
    expect([before("day"), before("week"), before("month"), before("quarter"), before("year")]).toEqual(["2026-12-25 2026-12-25", "2026-12-14 2026-12-20", "2026-11-01 2026-11-30", "2026-07-01 2026-09-30", "2025-01-01 2025-12-31"]);
    expect([before("month", 2), before("month", 0)]).toEqual(["2026-10-01 2026-11-30", "2026-11-01 2026-11-30"]);
    expect(previousRange({ unit: "month", n: 1, dir: "previous" }, now, LON)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(previousRange({ unit: "month", n: 2, dir: "previous" }, now, LON)).toEqual({ from: "2026-08-01", to: "2026-09-30" });
    expect(bucketsIn({ unit: "quarter", n: 1, dir: "previous" }, "month", now, LON)).toEqual(["2026-07-01", "2026-08-01", "2026-09-01"]);
  });
});

describe("buckets", () => {
  it("starts weeks on Monday, in the zone", () => {
    expect(weekday("2026-12-26")).toBe(5);
    expect(bucketStart("2026-12-20T23:30:00Z", "week", LON)).toBe("2026-12-14");
    expect(bucketStart("2026-12-20T23:30:00Z", "week", "Europe/Paris")).toBe("2026-12-21");
    expect(bucketStart("2026-05-31T23:30:00Z", "month", LON)).toBe("2026-06-01");
    expect(bucketStart("2026-05-31", "quarter", LON)).toBe("2026-04-01");
  });
  it("shows whole periods ending with this one", () => {
    const m = bucketsIn({ unit: "month", n: 12, dir: "last" }, "month", now, LON);
    expect([m.length, m[0], m[11]]).toEqual([12, "2026-01-01", "2026-12-01"]);
    expect(bucketsIn({ unit: "year", n: 1, dir: "last" }, "month", now, LON)).toHaveLength(12);
    // by day a chart has every day of its range, so it adds up to the same as the range does anywhere else
    expect(bucketsIn({ unit: "day", n: 30, dir: "last" }, "day", now, LON)).toHaveLength(31);
    expect(bucketsIn({ unit: "week", n: 1, dir: "last" }, "day", now, LON)[0]).toBe(rangeDays({ unit: "week", n: 1, dir: "last" }, now, LON).from);
    expect([bucketsIn({ to: "2025-06-30" }, "month", now, LON)[0], bucketsIn({ from: "2027-02-01" }, "month", now, LON).length]).toEqual(["2024-07-01", 12]);
    expect(bucketsIn({ unit: "quarter", n: 2, dir: "next" }, "month", now, LON)).toHaveLength(6);
    expect(bucketsIn({ unit: "month", n: 1, dir: "this" }, "week", now, LON)).toEqual(["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]);
    expect(bucketsIn({ from: "1900-01-01" }, "day", now, LON)).toHaveLength(400);
  });
  it("keeps a chart's own bars while they suit the period, and finds some that do when they don't", () => {
    const quarter = { unit: "quarter", n: 1, dir: "this" } as const, month = { unit: "month", n: 1, dir: "previous" } as const, days30 = { unit: "day", n: 30, dir: "last" } as const, year = { unit: "year", n: 1, dir: "this" } as const;
    expect([quarter, { ...quarter, dir: "previous" as const }, year, month, days30].map((r) => bucketFor(r, "month"))).toEqual(["month", "month", "month", "day", "day"]);
    expect([quarter, year, month, days30, { unit: "week", n: 1, dir: "this" } as const].map((r) => bucketFor(r, "week"))).toEqual(["week", "month", "week", "week", "day"]);
    expect([quarter, year, month].map((r) => bucketFor(r, "day"))).toEqual(["week", "month", "day"]);
    expect([bucketFor({ unit: "week", n: 12, dir: "last" }, "month"), bucketFor(year, "quarter"), bucketFor(year), bucketFor(null, "week"), bucketFor(null)]).toEqual(["week", "quarter", "month", "week", "month"]);
    expect(bucketFor({ from: "2026-01-01", to: "2026-06-30" }, "month")).toBe("month");
  });
  it("labels them", () => {
    expect(bucketLabel("2026-10-01", "quarter")).toBe("Q4 2026");
    expect(bucketLabel("2025-12-22", "week", now)).toBe("Week of 22 Dec 2025");
    expect(bucketLabel("2026-12-21", "week", now)).toBe("Week of 21 Dec");
  });
});

describe("adding time", () => {
  it("keeps the clock time across a clock change", () => {
    expect(addTime("2026-03-28T09:00:00.000Z", 1, "days", LON)).toBe("2026-03-29T08:00:00.000Z");
    expect(addTime("2026-03-28T09:00:00.000Z", 24, "hours", LON)).toBe("2026-03-29T09:00:00.000Z");
    expect(addTime("2026-10-24T08:00:00.000Z", 1, "week", LON)).toBe("2026-10-31T09:00:00.000Z");
  });
  it("clamps to the end of short months and keeps plain dates plain", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addTime("2028-02-29", 1, "year", LON)).toBe("2029-02-28");
    expect(addTime("2026-03-31", -1, "quarter", LON)).toBe("2025-12-31");
    expect(addTime("2026-03-31", 36, "hours", LON)).toBe("2026-04-01");
    expect(addTime("2026-12-26T12:00:00.000Z", 0.5, "days", LON)).toBe("2026-12-27T00:00:00.000Z");
  });
});

describe("parseWhen", () => {
  const day = (t: string, tz = LON) => parseWhen(t, now, tz)?.date;
  const at = (t: string, tz = LON) => parseWhen(t, now, tz)?.at;
  it("reads UK dates first, and US ones only when nothing else works", () => {
    expect(day("03/04/2026")).toBe("2026-04-03");
    expect(day("3.4.26")).toBe("2026-04-03");
    expect(day("12/25/2026")).toBe("2026-12-25");
    expect(day("31/02/2026")).toBeUndefined();
    expect(day("2026/4/3")).toBe("2026-04-03");
    expect(day("20260403")).toBe("2026-04-03");
  });
  it.each([
    ["3 Apr 2026", "2026-04-03"], ["3rd of April 2026", "2026-04-03"], ["3-Apr-26", "2026-04-03"], ["April 3, 2026", "2026-04-03"], ["Fri 3 April 2026", "2026-04-03"],
    ["Friday, April 3, 2026", "2026-04-03"], ["Apr 2026", "2026-04-01"], ["Q2 2026", "2026-04-01"], ["2015", "2015-01-01"], ["3 Sept '24", "2024-09-03"],
    ["25 Dec", "2026-12-25"], ["2 Jan", "2027-01-02"], ["29 Feb 2028", "2028-02-29"],
    ["today", "2026-12-26"], ["yesterday", "2026-12-25"], ["Tomorrow", "2026-12-27"], ["next friday", "2027-01-01"], ["friday", "2027-01-01"], ["last friday", "2026-12-25"], ["last sat", "2026-12-19"],
    ["3 days ago", "2026-12-23"], ["a week ago", "2026-12-19"], ["in 2 weeks", "2027-01-09"], ["two months ago", "2026-10-26"], ["next month", "2027-01-26"], ["next quarter", "2027-01-01"],
    ["end of quarter", "2026-12-31"], ["start of next month", "2027-01-01"], ["eom", "2026-12-31"], ["this weekend", "2026-12-26"], ["by 3 Jan 2027", "2027-01-03"],
  ])("reads %s", (t, want) => expect(day(t)).toBe(want));
  it("reads times in the person's zone", () => {
    expect(at("3 Jul 2026 2pm")).toBe("2026-07-03T13:00:00.000Z");
    expect(at("2026-07-03 14:00")).toBe("2026-07-03T13:00:00.000Z");
    expect(at("2026-07-03T14:00:30")).toBe("2026-07-03T13:00:30.000Z");
    expect(at("tomorrow at 9.30am", NY)).toBe("2026-12-27T14:30:00.000Z");
    expect(at("9am on 1/7/2026")).toBe("2026-07-01T08:00:00.000Z");
    expect(at("17:45")).toBe("2026-12-26T17:45:00.000Z");
    expect(at("in 2 hours")).toBe("2026-12-26T22:00:00.000Z");
    expect(at("30 mins ago")).toBe("2026-12-26T19:30:00.000Z");
    expect(at("next friday at 3")).toBe("2027-01-01T15:00:00.000Z");
  });
  it("keeps a time that says its zone", () => {
    expect(at("2026-07-03T14:00:00Z", NY)).toBe("2026-07-03T14:00:00.000Z");
    expect(at("2026-07-03 14:00:00+02")).toBe("2026-07-03T12:00:00.000Z");
    expect(at("2026-07-03T14:00:00.123456+0530")).toBe("2026-07-03T08:30:00.123Z");
    expect(at("2026-07-03 14:00 UTC")).toBe("2026-07-03T14:00:00.000Z");
  });
  it.each(["", "soon", "call Sana friday", "35/13/2026", "£400", "3", "2026-02-30", "2026-02-30T10:00:00Z", "marching 3"])("isn't fooled by %j", (t) => expect(parseWhen(t, now, LON)).toBeNull());
  it("only accepts real days", () => { expect(validDay("2026-02-29")).toBe(false); expect(validDay("2028-02-29")).toBe(true); });
});

describe("words", () => {
  it("says how long ago", () => {
    const said = (iso: string) => ago(iso, now, LON);
    expect(said("2026-12-26T19:59:30Z")).toBe("just now");
    expect(said("2026-12-26T20:00:40Z")).toBe("just now");        // saved a moment ago, by a clock that's ahead of this one
    expect(said("2026-12-26T20:03:00Z")).toBe("in 3 minutes");
    expect(said("2026-12-26T18:30:00Z")).toBe("1 hour ago");
    expect(said("2026-12-26T00:30:00Z")).toBe("19 hours ago");
    expect(said("2026-12-25")).toBe("yesterday");
    expect(said("2025-12-01")).toBe("1 year ago");
    expect(["nonsense", "not a date", ""].map(said)).toEqual(["", "", ""]);
  });
  it("goes by the calendar of whoever reads it once it's on another day", () => {
    // Saturday evening: Tuesday is three days on, at nine in the morning as at midnight
    expect(["2026-12-29T09:00:00Z", "2026-12-29T23:59:00Z", "2026-12-28T06:00:00Z", "2026-12-27T17:00:00Z"].map((t) => ago(t, now, LON))).toEqual(["in 3 days", "in 3 days", "in 2 days", "tomorrow"]);
    expect(["2026-12-25T21:00:00Z", "2026-12-25T00:10:00Z", "2026-12-23T23:00:00Z", "2026-12-12T23:59:00Z", "2026-12-13T00:01:00Z"].map((t) => ago(t, now, LON))).toEqual(["yesterday", "yesterday", "3 days ago", "2 weeks ago", "13 days ago"]);
    // a few hours off, the hours say more than the day does
    expect([ago("2026-12-27T01:30:00Z", now, LON), ago("2026-12-26T23:00:00Z", new Date("2026-12-27T00:20:00Z"), LON), ago("2026-12-26T23:50:00Z", new Date("2026-12-27T00:20:00Z"), LON)]).toEqual(["in 5 hours", "1 hour ago", "30 minutes ago"]);
    // the same moment is another day somewhere else
    expect([ago("2026-12-29T02:00:00Z", now, LON), ago("2026-12-29T02:00:00Z", now, NY), ago("2026-12-25T23:30:00Z", now, "Asia/Tokyo")]).toEqual(["in 3 days", "in 2 days", "yesterday"]);
    // and the day the clocks go back has 25 hours
    expect(ago("2026-10-24T23:10:00Z", new Date("2026-10-25T23:50:00Z"), LON)).toBe("24 hours ago");
  });
  it("says a moment and a length", () => {
    expect(formatDateTime("2026-07-03T13:05:00Z", LON)).toBe("3 Jul 2026, 14:05");
    expect(formatDuration(3 * 86_400_000)).toBe("3 days");
    expect(formatDuration(36 * 3_600_000)).toBe("1.5 days");
    expect(formatDuration(5_400_000)).toBe("1.5 hours");
    expect(formatDuration(0)).toBe("0 days");
  });
});
