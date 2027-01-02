import { describe, expect, it } from "vitest";
import { addDays, instantOf } from "./days";
import { withTitle } from "./draft";
import { inputOf } from "./draft";
import type { Draft } from "./types";
import { dayFor, draftIn, sameClock, spotIn, zoneTurn } from "./zones";

const LON = "Europe/London", NY = "America/New_York", TYO = "Asia/Tokyo", KTM = "Asia/Kathmandu";
const at = (s: { day: string; minute: number | null; at?: number }, z: string) => s.at ?? instantOf(s.day, s.minute!, z);

describe("a place on the days of another zone", () => {
  it("is the same moment: late in London is the next morning in Tokyo", () => {
    expect(spotIn({ day: "2027-01-05", minute: 1380, length: 30 }, LON, TYO)).toEqual({ day: "2027-01-06", minute: 480, length: 30 });
    expect(spotIn({ day: "2027-01-05", minute: 60, length: 30 }, LON, NY)).toEqual({ day: "2027-01-04", minute: 1200, length: 30 });
    expect(spotIn({ day: "2027-01-05", minute: 600, length: 30 }, LON, KTM)).toMatchObject({ minute: 945 });
  });
  it("a whole day stays on its day", () => { const s = { day: "2027-01-05", minute: null, length: 30, days: 3 }; expect(spotIn(s, LON, TYO)).toBe(s); });
  it("there and back is where it was, every hour of the nights the clocks change", () => {
    for (const day of ["2027-03-14", "2027-03-28", "2027-10-31", "2027-11-07"]) for (let m = 0; m < 1440; m += 30) for (const z of [NY, TYO, KTM]) {
      const s = { day, minute: m, length: 30 }, there = spotIn(s, LON, z);
      expect(at(there, z), `${day} ${m} ${z}`).toBe(at(s, LON)); expect(at(spotIn(there, z, LON), LON)).toBe(at(s, LON));
    }
  });
  it("two weeks in March New York is four hours behind London, not five", () => {
    expect([13, 14, 27, 28].map((d) => spotIn({ day: `2027-03-${d}`, minute: 840, length: 30 }, LON, NY).minute! / 60)).toEqual([9, 10, 10, 9]);
  });
});

describe("something new, while another zone is looked through", () => {
  const d = (title = ""): Draft => ({ makes: "event", spot: { day: "2027-01-05", minute: 600, length: 30 }, title, cal: "a|b" });
  it("keeps its moment, and the zone it was begun in", () => {
    const t = draftIn({ ...d(), title: "Call" }, LON, TYO, "2027-01-05"); expect(t.spot).toMatchObject({ day: "2027-01-05", minute: 1140 });
    expect(inputOf(t, TYO)).toMatchObject({ title: "Call", when: { start: "2027-01-05T10:00:00.000Z", tz: LON } });
    expect(inputOf(draftIn(t, TYO, LON, "2027-01-05"), LON)).toMatchObject({ when: { start: "2027-01-05T10:00:00.000Z", tz: LON } });
  });
  it("“3pm” in its title was three where it was typed", () => {
    const t = draftIn(withTitle(d(), "Call 3pm", "2027-01-05", LON), LON, TYO, "2027-01-05"); expect(t.title).toBe("Call"); expect(t.spot).toMatchObject({ day: "2027-01-06", minute: 0 });
    expect(inputOf(t, TYO)).toMatchObject({ title: "Call", when: { start: "2027-01-05T15:00:00.000Z" } });
  });
  it("one that's begun there has the zone of the days it's made on", () => { expect(inputOf({ ...d("Call") }, TYO)).toMatchObject({ when: { start: "2027-01-05T01:00:00.000Z", tz: TYO } }); });
});

it("a task that keeps its own time is put on the day it's dropped on, as it's seen there", () => {
  for (const day of ["2027-01-05", "2027-03-28", "2027-03-14"]) for (const z of [NY, TYO]) for (const m of [0, 300, 540, 1200, 1439]) {
    const home = dayFor(day, m, z, LON), t = instantOf(home, m, LON); expect(t).toBeGreaterThanOrEqual(instantOf(day, 0, z)); expect(t).toBeLessThan(instantOf(addDays(day, 1), 0, z));
  }
});
it("zones that only have other names are the same clock", () => { const now = Date.UTC(2027, 0, 5); expect(sameClock(LON, "Europe/Jersey", now)).toBe(true); expect(sameClock(LON, "Africa/Abidjan", now)).toBe(false); expect(sameClock(NY, TYO, now)).toBe(false); });
it("hours beside a week in which the clocks change say which days they're for", () => {
  const week = (from: string) => Array.from({ length: 7 }, (_, i) => addDays(from, i));
  expect(zoneTurn(NY, LON, week("2027-01-04"), "2027-01-04")).toBeNull(); expect(zoneTurn(TYO, LON, week("2027-03-15"), "2027-03-15")).toBeNull();
  expect(zoneTurn(NY, LON, week("2027-03-08"), "2027-03-08")).toEqual({ short: "to Sat", say: "From Sunday 14 March it’s an hour later in New York than these hours say" });
  expect(zoneTurn(NY, LON, week("2027-03-11"), "2027-03-15")).toEqual({ short: "from Sun", say: "Until Saturday 13 March it’s an hour earlier in New York than these hours say" });
  expect(zoneTurn(TYO, LON, week("2027-03-22"), "2027-03-22")).toMatchObject({ short: "to Sat", say: "From Sunday 28 March it’s an hour earlier in Tokyo than these hours say" });
});
