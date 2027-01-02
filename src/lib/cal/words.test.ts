import { describe, expect, it } from "vitest";
import { instantOf } from "./days";
import { clashWords, lengthWords, mayJoin, quickWhen, readClock, soonWords, timeWords, typedClock, whenWords, zoneChoices, zoneName, zoneWords } from "./words";

const LON = "Europe/London", at = (day: string, m: number, z = LON) => instantOf(day, m, z);

describe("when something is", () => {
  const t = (a: [string, number], b: [string, number], o = {}) => whenWords({ start: at(...a), end: at(...b), allDay: false }, LON, { today: "2027-01-01", ...o });
  it("a day and its hours", () => {
    expect(t(["2027-01-01", 600], ["2027-01-01", 660])).toBe("Today, 10:00 to 11:00");
    expect(t(["2027-01-02", 600], ["2027-01-02", 660])).toBe("Tomorrow, 10:00 to 11:00");
    expect(t(["2027-01-05", 600], ["2027-01-05", 660])).toBe("Tue 5 Jan, 10:00 to 11:00");
    expect(t(["2027-01-05", 600], ["2027-01-05", 660], { twelve: true })).toBe("Tue 5 Jan, 10 AM to 11 AM");
    expect(t(["2028-01-05", 600], ["2028-01-05", 660])).toBe("Wed 5 Jan 2028, 10:00 to 11:00");
  });
  it("one that ends at midnight is on its own day; one that goes on says both", () => {
    expect(t(["2027-01-05", 1380], ["2027-01-06", 0])).toBe("Tue 5 Jan, 23:00 to 00:00");
    expect(t(["2027-01-05", 1380], ["2027-01-06", 60])).toBe("Tue 5 Jan, 23:00 to Wed 6 Jan, 01:00");
  });
  it("whole days", () => {
    const d = (a: string, b: string) => whenWords({ start: at(a, 0), end: at(b, 0), allDay: true }, LON, { today: "2027-01-01" });
    expect(d("2027-01-05", "2027-01-06")).toBe("Tue 5 Jan, all day");
    expect(d("2027-01-05", "2027-01-08")).toBe("Tue 5 Jan to Thu 7 Jan");
  });
  it("only the hours, for a list", () => { expect(timeWords(at("2027-01-05", 540), at("2027-01-05", 570), LON)).toBe("09:00 to 09:30"); expect(timeWords(at("2027-01-05", 540), at("2027-01-05", 540), LON)).toBe("09:00"); });
});

it.each([[5, "5 min"], [60, "1 hr"], [90, "1 hr 30 min"], [120, "2 hr"], [1440, "1 day"], [2880, "2 days"], [1500, "1 day 1 hr"], [0, "0 min"]])("%i minutes: %s", (m, s) => expect(lengthWords(m)).toBe(s));

describe("how soon", () => {
  const now = at("2027-01-01", 600);
  it.each([[600, 660, "Now, until 11:00"], [601, 660, "In 1 min"], [605, 660, "In 5 min"], [660, 690, "In 1 hr"], [735, 760, "In 2 hr 15 min"], [540, 600, "Over"]])("%i to %i: %s", (a, b, s) => expect(soonWords({ start: at("2027-01-01", a), end: at("2027-01-01", b) }, now, LON)).toBe(s));
  it("one that began is on until it ends", () => expect(soonWords({ start: at("2027-01-01", 590), end: at("2027-01-01", 620) }, now, LON)).toBe("Now, until 10:20"));
  it("joining: from ten minutes before until it's over", () => {
    const e = (a: number, b: number) => ({ start: at("2027-01-01", a), end: at("2027-01-01", b) });
    expect(mayJoin(e(611, 640), now)).toBe(false); expect(mayJoin(e(610, 640), now)).toBe(true); expect(mayJoin(e(500, 601), now)).toBe(true); expect(mayJoin(e(500, 600), now)).toBe(false);
  });
});

describe("a time somebody types", () => {
  it.each([["9", 540], ["09", 540], ["9:30", 570], ["9.30", 570], ["930", 570], ["0930", 570], ["1430", 870], ["14", 840], ["2pm", 840], ["2:15 PM", 855], ["2.15pm", 855], ["12am", 0], ["12 pm", 720], ["noon", 720], ["midnight", 0], ["at 15:00", 900], ["0", 0], ["23:59", 1439], ["9p", 1260], [" 7am ", 420], ["half 2", 150], ["half past 2pm", 870], ["quarter to 3", 165], ["quarter past 3 pm", 915], ["quarter to 1am", 45], ["half 12", 750]])("%s", (s, m) => expect(readClock(s)).toBe(m));
  it.each(["", "25", "9:75", "13pm", "13.45pm", "0am", "later", "99999", "-3", "12:5", "15:3", "half to 2", "quarter 3", "half 25"])("“%s” isn't one", (s) => expect(readClock(s)).toBeNull());
  it.each([["2", 840], ["half 2", 870], ["2.30", 870], ["6", 1080], ["7", 420], ["9", 540], ["12", 720], ["02:00", 120], ["2am", 120], ["midnight", 0], ["0:30", 30], ["15:00", 900], ["x", null]])("in a box “%s” is the time people mean by it", (s, m) => expect(typedClock(s)).toBe(m));
  it.each([["3", 780, 900], ["9", 480, 540], ["9", 600, 1260], ["12", 660, 720], ["12", 1320, 0], ["1", 1380, 60], ["10:30", 600, 630], ["03:00", 780, 180], ["3am", 780, 180], ["14", 780, 840]])("an end, “%s” after %i, is the next such time", (s, after, m) => expect(typedClock(s, after)).toBe(m));
});

describe("zones", () => {
  it("are said by their town, and how far from Greenwich they are on that day", () => {
    expect(zoneName("America/New_York")).toBe("New York"); expect(zoneName("America/Argentina/Buenos_Aires")).toBe("Buenos Aires"); expect(zoneName("UTC")).toBe("UTC");
    expect(zoneWords("Europe/London", at("2027-01-01", 0))).toBe("London, GMT"); expect(zoneWords("Europe/London", at("2027-07-01", 0))).toBe("London, GMT+1");
    expect(zoneWords("Asia/Kolkata", at("2027-01-01", 0))).toBe("Kolkata, GMT+5:30"); expect(zoneWords("America/New_York", at("2027-01-01", 0))).toBe("New York, GMT-5");
  });
  it("are found by town, country words in the name, or the hours", () => {
    const now = at("2027-01-01", 0), find = (q: string) => zoneChoices(q, now).map((z) => z.zone);
    expect(find("new yo")[0]).toBe("America/New_York"); expect(find("GMT+5:30")).toContain("Asia/Kolkata"); expect(find("argentina").length).toBeGreaterThan(1); expect(find("zzz")).toEqual([]);
    expect(find("").length).toBeGreaterThan(100);
    expect(find("bombay")).toContain("Asia/Kolkata");
  });
});

describe("words in a title that say when", () => {
  const read = (s: string) => quickWhen(s, "2027-01-01");
  it("come out of it", () => {
    expect(read("lunch with Ada 1pm")).toEqual({ title: "lunch with Ada", minute: 780, said: ["1pm"] });
    expect(read("Budget review tomorrow 14:30 45m")).toMatchObject({ title: "Budget review", day: "2027-01-02", minute: 870, length: 45 });
    expect(read("call the bank on monday")).toMatchObject({ title: "call the bank", day: "2027-01-04" });
  });
  it("from when to when", () => {
    const was = (s: string, title: string, from: string, to: string, day?: string) => { const q = read(s), m = (c: string) => +c.slice(0, 2) * 60 + +c.slice(3), long = (m(to) - m(from) + 1440) % 1440; expect({ s, title: q?.title, day: q?.day, minute: q?.minute, length: q?.length }).toEqual({ s, title, day, minute: m(from), length: long }); };
    was("Workshop tomorrow 2-4pm", "Workshop", "14:00", "16:00", "2027-01-02"); was("Flight 7pm to 11pm friday", "Flight", "19:00", "23:00", "2027-01-08"); was("Out 10am to noon", "Out", "10:00", "12:00");
    was("Workshop 9-5pm", "Workshop", "09:00", "17:00"); was("Shift 10-12pm", "Shift", "10:00", "12:00"); was("Gig 9-11pm", "Gig", "21:00", "23:00"); was("Party 11pm-1am", "Party", "23:00", "01:00"); was("Party 10pm to midnight", "Party", "22:00", "00:00"); was("Party 10pm-12", "Party", "22:00", "00:00");
    was("Lunch noon-1:30", "Lunch", "12:00", "13:30"); was("Call 11am-1", "Call", "11:00", "13:00"); was("Plan 9am - 5", "Plan", "09:00", "17:00"); was("Plan 14:00–15:30", "Plan", "14:00", "15:30"); was("Plan 9:30-11", "Plan", "09:30", "11:00"); was("Plan 11:30-1", "Plan", "11:30", "13:00");
    was("Meet Ada at 2-4", "Meet Ada", "14:00", "16:00"); was("Meet Ada (2.30-4pm), room 3", "Meet Ada, room 3", "14:30", "16:00"); was("Painting from 9am until 11am on monday", "Painting", "09:00", "11:00", "2027-01-04");
    expect(read("Workshop tomorrow 2-4pm")?.said).toEqual(["2-4pm", "tomorrow"]);
  });
  it("two numbers that aren't a time stay in the title", () => {
    for (const s of ["Read chapters 2-4", "Rooms 3 to 5", "Move from 2 to 4 desks", "Version 1.30-2.30", "1-2-1 notes", "Ada 9am-9am"]) expect({ s, minute: read(s)?.length }).toEqual({ s, minute: undefined });
    expect(read("Rooms 3-4, 2-4pm")).toMatchObject({ title: "Rooms 3-4", minute: 840, length: 120 }); expect(read("3-4 people at 2pm")).toMatchObject({ title: "3-4 people", minute: 840 }); expect(read("2-4pm")).toBeNull();
  });
  it("nothing there: null, and a title that would be nothing but a time stays a title", () => { expect(read("Lunch")).toBeNull(); expect(read("1pm")).toBeNull(); expect(read("")).toBeNull(); });
  it("a day, a priority or a project on its own isn't taken for anything it's not", () => { expect(read("#launch planning !high")).toBeNull(); });
});

it("what a time runs into", () => {
  const b = (title: string, a: number, z: number) => ({ title, start: at("2027-01-01", a), end: at("2027-01-01", z) });
  const busy = [b("Standup", 540, 570), b("Lunch", 720, 780)];
  expect(clashWords(at("2027-01-01", 550), at("2027-01-01", 600), busy)).toBe("At the same time as Standup");
  expect(clashWords(at("2027-01-01", 570), at("2027-01-01", 600), busy)).toBe("");
  expect(clashWords(at("2027-01-01", 500), at("2027-01-01", 800), busy)).toBe("At the same time as Standup and Lunch");
  expect(clashWords(at("2027-01-01", 500), at("2027-01-01", 800), [...busy, b("Run", 600, 610)])).toBe("At the same time as Standup and 2 others");
});
