/* Before a meeting, on the website: which ones, when, and the words. */
import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../data/types";
import { HALF, inWords, isDue, isOn, keepOf, lineOf, MIN, noticeOf, pathOf, saidOf, soonIn, spoken, type SoonEvent } from "./soonRules";

const T0 = Date.parse("2027-01-05T13:00:00Z"), Z = "UTC", LINK = "https://meet.example/abc", NONE = new Set<string>();
const ev = (id: string, mins: number, o: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title: id, start: new Date(T0 + mins * MIN).toISOString(), end: new Date(T0 + (mins + 30) * MIN).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "w", calendarName: "Northwind Studio", ...o });
const ahead = (events: ExternalEvent[], hidden: ReadonlySet<string> = NONE, now = T0) => soonIn(keepOf(events, [], [], now), hidden, now);

describe("which meetings", () => {
  it("with a time of their own, not declined, not over, of the next day only; each once", () => {
    const all = ahead([ev("later", 90), ev("soon", 20), ev("day", 0, { allDay: true, start: "2027-01-05", end: "2027-01-06" }), ev("no", 30, { remind: false }), ev("said no", 30, { mine: "no" }), ev("over", -60), ev("in two days", 2900), ev("soon 2", 20, { title: "Soon", calendarId: "team" })]);
    expect(all.map((m) => m.title)).toEqual(["soon", "later"]);
  });
  it("not from a calendar hidden on this device; one that's in another calendar too is still there", () => {
    const two = [ev("a", 20, { title: "Design review" }), ev("b", 20, { title: "Design review", calendarId: "team" }), ev("c", 40, { calendarId: "team" })];
    expect(ahead(two, new Set(["c1|team"])).map((m) => m.event)).toEqual(["a"]); expect(ahead(two, new Set(["c1|w"])).map((m) => m.event)).toEqual(["b", "c"]);
  });
  it("one that came once for two calendars is said as long as one of them is shown, and isn't called by the hidden one's name", () => {
    const one = [ev("a", 20, { calendarName: "Work", also: ["c1|team"] })];
    expect([ahead(one), ahead(one, new Set(["c1|w"])), ahead(one, new Set(["c1|team"])), ahead(one, new Set(["c1|w", "c1|team"]))].map((l) => l.map((m) => m.calendar))).toEqual([["Work"], [""], ["Work"], []]);
  });
  it("a moved one is another one", () => { expect(ahead([ev("a", 20)])[0].id).not.toBe(ahead([ev("a", 25)])[0].id); });
  it("what couldn't be read keeps what was known of it, and only that", () => {
    const was = keepOf([ev("mine", 20), ev("team", 20, { calendarId: "team" }), ev("home", 30, { connectionId: "c2" })], [], [], T0), w = { provider: "google", accountEmail: "ada@people.example", reason: "timeout" as const };
    const ids = (k: SoonEvent[]) => k.map((e) => e.id).sort();
    expect(ids(keepOf([ev("mine", 20)], [{ ...w, connectionId: "c1", calendarId: "team" }], was, T0))).toEqual(["mine", "team"]);
    expect(ids(keepOf([ev("mine", 20)], [{ ...w, connectionId: "c2" }], was, T0))).toEqual(["home", "mine"]);
    expect(ids(keepOf([ev("mine", 20)], [{ ...w, connectionId: "c2", cut: true }], was, T0))).toEqual(["mine"]);
    expect(ids(keepOf([ev("mine", 20)], [], was, T0))).toEqual(["mine"]);
  });
  it("the link to join by, from either kind of calendar function, and https only", () => {
    const join = (o: Partial<ExternalEvent>) => ahead([ev("a", 20, o)])[0].join;
    expect(join({ joinUrl: LINK })).toBe(LINK); expect(join({ join: { url: LINK, name: "Meet" } })).toBe(LINK); expect(join({})).toBeUndefined();
    for (const url of ["http://meet.example/a", "javascript:alert(1)", "https:///", ""]) expect(join({ joinUrl: url }), url).toBeUndefined();
  });
  it("a place is a place, not the call's address; one without a name has one", () => {
    expect(ahead([ev("a", 20, { location: " Room 2 " })])[0].place).toBe("Room 2"); expect(ahead([ev("a", 20, { location: LINK })])[0].place).toBeUndefined();
    expect(ahead([ev("a", 20, { title: "(no title)" })])[0].title).toBe("A meeting");
  });
});

describe("when", () => {
  const [m] = ahead([ev("a", 20)]), at = (before: number) => m.starts - before * MIN;
  it("from so many minutes before until ten after the beginning; never for None", () => {
    expect([5.01, 5, 1, 0, -9.9, -10].map((b) => isDue(m, 5, at(b)))).toEqual([false, true, true, true, true, false]);
    expect(isDue(m, 0, at(1))).toBe(false); expect([0, -9.9, -10].map((b) => isOn(m, at(b)))).toEqual([true, true, false]);
  });
  it("half a minute early where there's only one look a minute, so it's never a whole one late", () => { expect(isDue(m, 5, at(5.5), HALF)).toBe(true); expect(isDue(m, 5, at(5.6), HALF)).toBe(false); });
});

describe("the words", () => {
  const [m] = ahead([ev("Design review", 60)]), at = (before: number) => m.starts - before * MIN;
  it("count down, then now, then how long ago", () => {
    expect([5, 4.2, 1.5, 1, 0.2, 0, -0.9, -1, -3.5].map((b) => inWords(m.starts, at(b)))).toEqual(["in 5 minutes", "in 5 minutes", "in 2 minutes", "in 1 minute", "in 1 minute", "now", "now", "began 1 minute ago", "began 3 minutes ago"]);
  });
  it("in the sidebar from half an hour before, and now for the first ten minutes", () => {
    const [, next] = ahead([ev("Design review", 60), ev("next", 75)]), all = [m, next];
    expect([30.1, 30, 12, 0.5, 0, -9.9].map((b) => lineOf(all, at(b)))).toEqual([null, "in 30 min", "in 12 min", "in 1 min", "now", "now"]); expect(lineOf(all, at(-10))).toBe("in 5 min"); expect(lineOf([], T0)).toBeNull();
  });
  it("the computer's notice: what they chose, the time, the calendar, and where it leads", () => {
    const [j] = ahead([ev("Design review", 60, { joinUrl: LINK })]);
    expect(noticeOf(j, 5, at(5), Z, false)).toEqual({ title: "Design review", body: "In 5 minutes, at 14:00\nNorthwind Studio", url: "/calendar?event=Design+review&day=2027-01-05", join: LINK });
    expect(noticeOf(m, 5, at(5.5), Z, false).body).toMatch(/^In 5 minutes, at 14:00/); expect(noticeOf(m, 1, at(0), Z, true).body).toMatch(/^Now, at 2 PM/); expect(noticeOf(m, 5, at(-3), Z, false).body).toMatch(/^Began 3 minutes ago, at 14:00/); expect(noticeOf(m, 5, at(5), Z, false)).not.toHaveProperty("join");
  });
  it("its day is the day where they are", () => { const [late] = ahead([ev("a", 23.5 * 60 - 13 * 60)]); expect(pathOf(late, "UTC")).toContain("day=2027-01-05"); expect(pathOf(late, "Asia/Tokyo")).toContain("day=2027-01-06"); });
  it("read out once, in whole", () => { const [p] = ahead([ev("Design review", 60, { location: "Room 2" })]); expect(spoken(p, at(5), Z, false)).toBe("Design review, in 5 minutes, at 14:00, Room 2."); });
});
it("what was said of any copy was said of the meeting, and closed is closed", () => {
  const two = soonIn([ev("a", 60, { title: "Design review" }), ev("b", 60, { title: "design review" })], new Set(), T0); expect(two).toHaveLength(1); const [a, b] = two[0].ids;
  expect(two[0].ids).toHaveLength(2); expect(saidOf(two[0], {})).toBeUndefined(); expect(saidOf(two[0], { [b]: "notice" })).toBe("notice"); expect(saidOf(two[0], { [a]: "here", [b]: "closed" })).toBe("closed");
});
