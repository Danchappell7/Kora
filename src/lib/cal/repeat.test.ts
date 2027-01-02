import { describe, expect, it } from "vitest";
import { buildRepeat, commonRepeats, firstOn, followDay, ordinal, parseRepeat, repeatWords } from "./repeat";

const LON = "Europe/London", NY = "America/New_York";
const say = (rule: string, day = "2027-01-01") => repeatWords(rule, day, LON);

describe("how something repeats, in words", () => {
  // as Google Calendar writes them, and as Outlook's patterns come out as rules
  it.each([
    ["FREQ=DAILY", "Every day"],
    ["RRULE:FREQ=DAILY;INTERVAL=3", "Every 3 days"],
    ["FREQ=DAILY;COUNT=10", "Every day, 10 times"],
    ["FREQ=DAILY;COUNT=1", "Every day, once"],
    ["FREQ=WEEKLY", "Every week on Friday"],
    ["FREQ=WEEKLY;BYDAY=MO", "Every week on Monday"],
    ["FREQ=WEEKLY;WKST=SU;BYDAY=TU,MO", "Every week on Monday and Tuesday"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR", "Every 2 weeks on Monday, Wednesday and Friday"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Every weekday"],
    ["FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "Every weekday"],
    ["FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA", "Every day"],
    ["FREQ=MONTHLY", "Every month on the 1st"],
    ["FREQ=MONTHLY;BYMONTHDAY=22", "Every month on the 22nd"],
    ["FREQ=MONTHLY;BYMONTHDAY=-1", "Every month on the last day"],
    ["FREQ=MONTHLY;BYDAY=2TU", "Every month on the 2nd Tuesday"],
    ["FREQ=MONTHLY;BYDAY=-1FR", "Every month on the last Friday"],
    ["FREQ=MONTHLY;INTERVAL=3;BYDAY=TU;BYSETPOS=2", "Every 3 months on the 2nd Tuesday"],
    ["FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1", "Every month on the 1st weekday"],
    ["FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "Every month on the last weekday"],
    ["FREQ=MONTHLY;BYMONTHDAY=1,15", "Every month on the 1st and 15th"],
    ["FREQ=YEARLY", "Every year on 1 January"],
    ["FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=5", "Every year on 5 April"],
    ["FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", "Every year on the 4th Thursday of November"],
    ["FREQ=YEARLY;INTERVAL=2", "Every 2 years on 1 January"],
    ["FREQ=WEEKLY;UNTIL=20270303T235959Z;BYDAY=MO", "Every week on Monday, until 3 March 2027"],
    ["FREQ=WEEKLY;UNTIL=20270303;BYDAY=MO", "Every week on Monday, until 3 March 2027"],
    ["RRULE:FREQ=WEEKLY;BYDAY=MO\nEXDATE;TZID=Europe/London:20270104T090000", "Every week on Monday"],
    ["EXDATE;VALUE=DATE:20270104\nRRULE:FREQ=DAILY", "Every day"],
  ])("%s", (rule, words) => expect(say(rule)).toBe(words));

  it.each(["FREQ=HOURLY", "FREQ=WEEKLY;BYHOUR=9,15", "FREQ=YEARLY;BYWEEKNO=20", "FREQ=YEARLY;BYYEARDAY=100", "nonsense", "FREQ=WEEKLY;BYDAY=XX", "FREQ=DAILY;INTERVAL=0", "FREQ=MONTHLY;BYMONTHDAY=40", "RRULE:FREQ=DAILY\nRRULE:FREQ=WEEKLY", "RDATE;VALUE=DATE:20270104,20270109"])(
    "%s: says only that it repeats, and can't be changed in the form", (rule) => { expect(say(rule)).toBe("Repeats in its own way"); expect(parseRepeat(rule, "2027-01-01", LON)).toBeNull(); });
  it("nothing: once", () => { expect(say("")).toBe("Doesn't repeat"); expect(repeatWords(null, "2027-01-01", LON)).toBe("Doesn't repeat"); });
  it("the last day is the one on the clock where it happens, not in Greenwich", () => {
    expect(repeatWords("FREQ=DAILY;UNTIL=20270304T045959Z", "2027-01-01", NY)).toBe("Every day, until 3 March 2027");
  });
  it("what it can say but not change", () => {
    for (const r of ["FREQ=MONTHLY;BYMONTHDAY=1,15", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"]) expect(parseRepeat(r, "2027-01-01", LON)?.fixed).toBe(true);
    for (const r of ["FREQ=MONTHLY;BYDAY=2TU", "FREQ=WEEKLY;BYDAY=MO", "FREQ=YEARLY"]) expect(parseRepeat(r, "2027-01-01", LON)?.fixed).toBeUndefined();
  });
});

describe("there and back", () => {
  it.each(["FREQ=DAILY", "FREQ=DAILY;INTERVAL=3", "FREQ=WEEKLY;BYDAY=MO", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", "FREQ=MONTHLY;BYMONTHDAY=22", "FREQ=MONTHLY;BYMONTHDAY=-1", "FREQ=MONTHLY;BYDAY=2TU", "FREQ=MONTHLY;BYDAY=-1FR", "FREQ=YEARLY", "FREQ=DAILY;COUNT=10", "FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=MO,SU"])("%s", (rule) => {
    const r = parseRepeat(rule, "2027-01-01", LON)!, out = buildRepeat(r, LON);
    expect(new Set(out.split(";"))).toEqual(new Set(rule.split(";")));
  });
  it("until: the end of that day where it happens; for whole days, the day", () => {
    const r = { ...parseRepeat("FREQ=DAILY", "2027-01-01", NY)!, until: "2027-07-01" };
    expect(buildRepeat(r, NY)).toBe("FREQ=DAILY;UNTIL=20270702T035959Z");
    expect(buildRepeat(r, LON)).toBe("FREQ=DAILY;UNTIL=20270701T225959Z");
    expect(buildRepeat(r, LON, true)).toBe("FREQ=DAILY;UNTIL=20270701");
    expect(parseRepeat(buildRepeat(r, NY), "2027-01-01", NY)?.until).toBe("2027-07-01");
  });
});

describe("the common ones, for a day", () => {
  it("on a Friday that's the 1st", () => {
    expect(commonRepeats("2027-01-01").map((c) => c.label)).toEqual(["Doesn't repeat", "Every day", "Every weekday", "Every week on Friday", "Every 2 weeks on Friday", "Every month on the 1st", "Every month on the 1st Friday", "Every year on 1 January"]);
    expect(commonRepeats("2027-01-01").map((c) => c.rule)).toEqual([null, "FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "FREQ=WEEKLY;BYDAY=FR", "FREQ=WEEKLY;INTERVAL=2;BYDAY=FR", "FREQ=MONTHLY;BYMONTHDAY=1", "FREQ=MONTHLY;BYDAY=1FR", "FREQ=YEARLY"]);
  });
  it("no “every weekday” from a weekend, and the last one of a month is the last, not the 5th", () => {
    const sun = commonRepeats("2027-01-31").map((c) => c.label);
    expect(sun).not.toContain("Every weekday"); expect(sun).toContain("Every month on the last Sunday"); expect(sun.join()).not.toContain("5th");
  });
  it("the 31st: the last day of every month, which every month has", () => {
    expect(commonRepeats("2027-01-31").find((c) => c.label === "Every month on the last day")?.rule).toBe("FREQ=MONTHLY;BYMONTHDAY=-1");
  });
});

describe("the day it's on is moved", () => {
  it.each([
    ["FREQ=WEEKLY;BYDAY=FR", "FREQ=WEEKLY;BYDAY=MO"],
    ["FREQ=MONTHLY;BYMONTHDAY=1", "FREQ=MONTHLY;BYMONTHDAY=4"],
    ["FREQ=MONTHLY;BYDAY=1FR", "FREQ=MONTHLY;BYDAY=1MO"],
    ["FREQ=DAILY;COUNT=3", "FREQ=DAILY;COUNT=3"],
    ["FREQ=YEARLY", "FREQ=YEARLY"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    ["FREQ=WEEKLY;BYDAY=WE,FR", "FREQ=WEEKLY;BYDAY=MO,WE"],
    ["FREQ=HOURLY", "FREQ=HOURLY"],
  ])("%s goes along", (was, now) => expect(followDay(was, "2027-01-01", "2027-01-04", LON)).toBe(now));
  it("once stays once", () => expect(followDay(null, "2027-01-01", "2027-01-04", LON)).toBeNull());
});

describe("the first day a rule has", () => {
  // (the 1st of January 2027 is a Friday)
  it.each([
    ["FREQ=WEEKLY;BYDAY=TU", "2027-01-05"],
    ["FREQ=WEEKLY;BYDAY=MO,WE,FR", "2027-01-01"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", "2027-01-04"],
    ["FREQ=WEEKLY", "2027-01-01"],
    ["FREQ=DAILY", "2027-01-01"],
    ["FREQ=MONTHLY;BYMONTHDAY=-1", "2027-01-31"],
    ["FREQ=MONTHLY;BYMONTHDAY=15", "2027-01-15"],
    ["FREQ=MONTHLY;BYDAY=2TU", "2027-01-12"],
    ["FREQ=MONTHLY;BYDAY=-1FR", "2027-01-29"],
    ["FREQ=WEEKLY;BYDAY=TU;UNTIL=20270103T235959Z", "2027-01-01"],
    ["FREQ=HOURLY", "2027-01-01"],
    [null, "2027-01-01"],
  ])("%s", (rule, day) => expect(firstOn(rule, "2027-01-01", LON)).toBe(day));
});

it("says 11th, 12th and 13th, and 21st, 22nd and 23rd", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal).join(" ")).toBe("1st 2nd 3rd 4th 11th 12th 13th 21st 22nd 23rd 31st");
});
