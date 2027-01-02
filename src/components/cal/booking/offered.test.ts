import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../../../data/types";
import { instantOf } from "../../../lib/cal/days";
import { clashSays, nextFree, takenBy, type Within } from "./offered";

const LON = "Europe/London", at = (day: number, m: number) => instantOf(`2027-01-0${day}`, m, LON), ev = (day: number, from: number, len: number, title = "Launch sync", o: Partial<ExternalEvent> = {}) => ({ id: title, title, start: new Date(at(day, from)).toISOString(), end: new Date(at(day, from + len)).toISOString(), allDay: false, ...o }) as ExternalEvent;
const ways = (o: Partial<Within> = {}): Within => ({ zone: LON, from: at(4, 593), hours: [540, 1080], weekends: true, length: 60, ...o });

describe("a time that's offered", () => {
  it("says what else is then, and nothing when it only touches it", () => {
    const t = takenBy([ev(5, 660, 30), ev(5, 690, 30, "Paint samples"), ev(5, 700, 30, ""), ev(6, 600, 60, "Free", { free: true }), ev(6, 600, 60, "No", { mine: "no" }), ev(6, 0, 1440, "Fair", { allDay: true })]);
    expect(clashSays(at(5, 600), at(5, 660), t)).toBe(""); expect(clashSays(at(5, 630), at(5, 690), t)).toBe("Launch sync is then"); expect(clashSays(at(5, 720), at(5, 740), t)).toBe("Something else is then"); expect(clashSays(at(5, 660), at(5, 695), t)).toBe("Launch sync and Paint samples are then"); expect(clashSays(at(5, 600), at(5, 800), t)).toBe("Launch sync and 2 others are then"); expect(clashSays(at(6, 600), at(6, 660), t)).toBe("");
  });
});
describe("the next one", () => {
  it("is never one that has gone, and begins on the half hour", () => { expect(nextFree([], ways())).toEqual({ day: "2027-01-04", minute: 600, length: 60 }); expect(nextFree([], ways({ from: at(4, 601) }))).toMatchObject({ minute: 630 }); });
  it("goes past what there is already", () => { expect(nextFree(takenBy([ev(4, 600, 60), ev(4, 690, 60)]), ways())).toMatchObject({ day: "2027-01-04", minute: 750 }); });
  it("stays within the hours there are to see: then it's the next day, and not a weekend that's left out", () => {
    expect(nextFree([], ways({ from: at(4, 1030) }))).toMatchObject({ day: "2027-01-05", minute: 540 }); expect(nextFree([], ways({ from: at(8, 1030) }))).toMatchObject({ day: "2027-01-09" }); expect(nextFree([], ways({ from: at(8, 1030), weekends: false }))).toMatchObject({ day: "2027-01-11", minute: 540 });
  });
  it("only on days that have been looked at, full or not; with none of them there's none", () => {
    const until = (d: number) => (_: number, end: number) => end <= at(d, 1440), full = [{ start: 0, end: at(6, 1440) }];
    expect(nextFree(takenBy([ev(4, 540, 540)]), ways({ looked: until(5) }))).toMatchObject({ day: "2027-01-05", minute: 540 }); expect(nextFree(full, ways({ looked: until(6) }))).toMatchObject({ day: "2027-01-04", minute: 600 }); expect(nextFree(full, ways())).toMatchObject({ day: "2027-01-07" });
    expect(nextFree([], ways({ looked: () => false }))).toBeNull();
  });
  it("with everything full, one is offered all the same: it says what's then", () => { expect(nextFree([{ start: 0, end: 9e15 }], ways())).toMatchObject({ day: "2027-01-04", minute: 600 }); });
});
