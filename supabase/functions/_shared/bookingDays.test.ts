// The server's copy of the calendar's day sums says what src/lib/cal/days.ts says, in zones that change their clocks at
// midnight, by half an hour, on the other half of the world, or never.
import { describe, expect, it } from "vitest";
import * as app from "../../../src/lib/cal/days";
import * as here from "./bookingDays.ts";

const ZONES = ["Europe/London", "America/New_York", "Australia/Lord_Howe", "America/Sao_Paulo", "Asia/Kolkata", "Pacific/Kiritimati", "Africa/Cairo", "UTC"];

describe("the two are one", () => {
  it.each(ZONES)("%s, every three hours and ten minutes for two years", (zone) => {
    for (let t = Date.UTC(2026, 11, 1); t < Date.UTC(2028, 11, 1); t += 190 * 60_000) {
      if (here.dayAt(t, zone) !== app.dayAt(t, zone) || here.minuteAt(t, zone) !== app.minuteAt(t, zone)) throw new Error(`${zone} ${t}`);
    }
    for (let i = 0; i < 730; i++) {
      const day = app.addDays("2026-12-01", i);
      if (here.addDays("2026-12-01", i) !== day || here.weekdayOf(day) !== app.weekdayOf(day)) throw new Error(day);
      for (const m of [0, 30, 60, 90, 120, 150, 540, 1439, 1440]) expect(here.instantOf(day, m, zone)).toBe(app.instantOf(day, m, zone));
    }
  });
  it("what's a day and what's a zone", () => {
    for (const s of ["2027-02-28", "2027-02-29", "2027-2-1", "", null]) expect(here.isDay(s)).toBe(app.isDay(s));
    for (const s of ["Europe/London", "Mars/Base", "", null]) expect(here.isZone(s)).toBe(app.isZone(s));
  });
});
