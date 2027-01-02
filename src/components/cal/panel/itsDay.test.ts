import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../../../data/types";
import { itsDay, named, sign } from "./itsDay";

const LON = "Europe/London", iso = (d: number, h: number, month = 0) => new Date(Date.UTC(2027, month, d, h)).toISOString(), stamp = (x: string) => x.replace(/[-:]|\.\d+/g, "");
const ev = (d: number, h = 9, o: Partial<ExternalEvent> = {}, month = 0): ExternalEvent => { const series = o.series ?? "S", ref = o.ref ?? `${series}_${stamp(iso(d, h, month))}`; return { id: `g|${ref}`, title: "Standup", start: iso(d, h, month), end: iso(d, h + 1, month), allDay: false, provider: "google", connectionId: "g", calendarId: "primary", attendees: [], ...o, ref, series } as ExternalEvent; };
const found = (r: ExternalEvent | string) => (typeof r === "string" ? r : r.start.slice(0, 13));

describe("the day of a series that what was typed belongs to", () => {
  const wed = ev(6);
  it("is the one on the same day, at whatever hour", () => expect(found(itsDay(wed, [ev(5, 11), ev(6, 11), ev(7, 11)], LON))).toBe("2027-01-06T11"));
  it("…by the day its series has it on, not the one it was carried to by itself", () => {
    const tuesdays = ev(6, 15, { ref: `S_${stamp(iso(5, 11))}`, moved: true }); expect(itsDay(wed, [tuesdays, ev(7, 11)], LON)).toBe("none"); expect(found(itsDay(wed, [tuesdays, ev(6, 11)], LON))).toBe("2027-01-06T11");
    expect(found(itsDay(ev(8, 15, { ref: `S_${stamp(iso(6, 9))}`, moved: true }), [ev(6, 11), ev(8, 11)], LON))).toBe("2027-01-06T11");
  });
  it("…and by the days of the page's own zone, and with whole days", () => {
    expect(found(itsDay(ev(6, 23), [ev(6, 22), ev(7, 22)], "Asia/Tokyo"))).toBe("2027-01-06T22");
    const whole = (d: number, series = "S") => ev(d, 0, { series, ref: `${series}_2027010${d}`, allDay: true, start: `2027-01-0${d}`, end: `2027-01-0${d + 1}` }); expect(found(itsDay({ ...whole(6), id: "old" }, [whole(5), whole(6)], "America/New_York"))).toBe("2027-01-06");
  });
  it("isn't in another calendar, nor of another series while its own goes on", () => {
    expect(itsDay(wed, [ev(6, 11, { calendarId: "team" })], LON)).toBe("none"); expect(itsDay(wed, [ev(6, 11, { series: "T" }), ev(7)], LON)).toBe("none"); expect(itsDay(wed, [ev(6, 11, { series: "T" }), ev(5)], LON, [])).not.toBe("none");
  });
  it("…nor of one that's called something else, or has other people in it", () => {
    expect(itsDay(wed, [ev(6, 11, { series: "T", title: "Lunch" })], LON)).toBe("none"); expect(itsDay(wed, [ev(6, 11, { series: "T", attendees: [{ email: "ada@people.example" }] as ExternalEvent["attendees"] })], LON)).toBe("none"); expect(itsDay(wed, [ev(6, 11, { series: "T" }), ev(6, 15, { series: "U" })], LON, [])).toBe("many");
  });
  it("…nor of one that was there before, or may have been, unless its id says that it was cut out of this one", () => {
    const t = ev(6, 11, { series: "T" }), cut = ev(6, 11, { series: "S_R20270106T090000" }); expect(named(wed, [wed, ev(7), t, ev(5, 9, { series: "L", title: "Lunch" })])).toEqual([sign(t)]);
    expect(itsDay(wed, [t, ev(5)], LON, [sign(t)])).toBe("none"); expect(itsDay(wed, [t, ev(5)], LON)).toBe("none"); expect(itsDay(wed, [cut, ev(5)], LON, [sign(cut)])).toBe(cut); expect(itsDay(wed, [cut, t, ev(5)], LON, [sign(t)])).toBe(cut);
  });
  it("is in another calendar of its account by now: under its own id in Google; in Outlook the one that's new there and just like it", () => {
    const there = { ...wed, id: "g|team", calendarId: "team" }, look = { ...ev(6), provider: "microsoft" }, now = { ...look, id: "x", ref: "AAk2", series: "AAk1", calendarId: "team" };
    expect(itsDay(wed, [there], LON, [])).toBe(there); expect(itsDay(wed, [{ ...there, connectionId: "h" }], LON, [])).toBe("none"); expect(itsDay(wed, [{ ...there, canEdit: false }], LON, [])).toBe("none");
    expect(itsDay(look, [now], LON, [])).toBe(now); expect(itsDay(look, [now], LON, [sign(now)])).toBe("none"); expect(itsDay(look, [{ ...now, start: iso(6, 8) }], LON, [])).toBe("none"); expect(itsDay(look, [now], LON)).toBe("none");
  });
  const weekly = (d: number) => ev(d, 9, { repeat: "FREQ=WEEKLY" });
  it("once a week, on another weekday now: the nearest, if only one can be meant", () => {
    const go = (from: number, by: number) => found(itsDay(weekly(from), [-14, -7, 0, 7, 14].map((w) => ev(from + w + by)), LON));
    expect([go(20, 1), go(20, -2), go(17, 1), go(18, 3)]).toEqual(["2027-01-21T09", "2027-01-18T09", "2027-01-18T09", "2027-01-21T09"]);
    // (Monday to Friday: that week's Friday is four days off, and last week's three)
    expect(go(18, 4)).toBe("none");
  });
  it("on several days of the week nobody can tell, and one that was taken out of its series isn't the next one", () => {
    const some = ev(20, 9, { repeat: "FREQ=WEEKLY;BYDAY=MO,WE" }); expect(itsDay(some, [ev(19), ev(21)], LON)).toBe("none"); expect(itsDay(weekly(20), [ev(13), ev(27)], LON)).toBe("none"); expect(itsDay(ev(20, 9, { repeat: "FREQ=DAILY" }), [ev(19), ev(21)], LON)).toBe("none");
  });
  it("once a month, on another day of it", () => { const first = ev(5, 9, { repeat: "FREQ=MONTHLY;BYMONTHDAY=5" }, 1); expect(found(itsDay(first, [ev(12, 9, {}, 0), ev(12, 9, {}, 1), ev(12, 9, {}, 2)], LON))).toBe("2027-02-12T09"); });
  it("one that began to repeat since is the day of the series it became", () => { const once = { ...ev(6), series: undefined, ref: "S", id: "g|S" }; expect(found(itsDay(once, [ev(5), ev(6), ev(7)], LON))).toBe("2027-01-06T09"); expect(itsDay({ ...once, ref: undefined }, [ev(6)], LON)).toBe("none"); });
});
