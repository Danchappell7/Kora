import { describe, expect, it } from "vitest";
import type { ExternalEvent, Task } from "../../data/types";
import { movedTask, movedWhen, spotWhen, taskSpot, whenOf } from "./edit";

const z = "Europe/London";
const ev = (p: Partial<ExternalEvent>): ExternalEvent => ({ id: "e", title: "Review", start: "2027-03-26T09:00:00Z", end: "2027-03-26T10:00:00Z", allDay: false, provider: "google", ...p });
const task = (p: Partial<Task>) => ({ id: "t", title: "Shop signs", status: "todo", focusMin: 30, ...p }) as Task;
describe("where things go", () => {
  it("keeps nine o'clock at nine over the change of the clocks, and the length", () => {
    expect(movedWhen(ev({}), { days: 3, minutes: 0 }, z)).toEqual({ start: "2027-03-29T08:00:00.000Z", end: "2027-03-29T09:00:00.000Z", tz: z });
    expect(movedWhen(ev({}), { days: 0, minutes: -45 }, z)).toEqual({ start: "2027-03-26T08:15:00.000Z", end: "2027-03-26T09:15:00.000Z", tz: z });
  });
  it("goes to the row for whole days and out of it again", () => {
    expect(movedWhen(ev({}), { days: 1, minutes: 0, minute: null }, z)).toEqual({ day: "2027-03-27", endDay: "2027-03-27" });
    const whole = ev({ allDay: true, start: "2027-03-26", end: "2027-03-29" });
    expect(whenOf(whole, z)).toEqual({ day: "2027-03-26", endDay: "2027-03-28" });
    expect(movedWhen(whole, { days: 2, minutes: 0 }, z)).toEqual({ day: "2027-03-28", endDay: "2027-03-30" });
    expect(movedWhen(whole, { days: 0, minutes: 0, minute: 600 }, z, 45)).toEqual({ start: "2027-03-26T10:00:00.000Z", end: "2027-03-26T10:45:00.000Z", tz: z });
  });
  it("one with a time, moved along with a whole day that gets one, keeps its own; and the second 01:30 of a night stays the second", () => {
    expect(movedWhen(ev({}), { days: 1, minutes: 0, minute: 600 }, z)).toEqual({ start: "2027-03-27T09:00:00.000Z", end: "2027-03-27T10:00:00.000Z", tz: z });
    const again = ev({ start: "2027-10-31T01:30:00Z", end: "2027-10-31T02:30:00Z" }); expect(movedWhen(again, { days: 0, minutes: 15 }, z)).toMatchObject({ start: "2027-10-31T01:45:00.000Z", end: "2027-10-31T02:45:00.000Z" });
    expect(spotWhen({ day: "2027-10-31", minute: 90, length: 90, at: Date.parse("2027-10-31T01:30:00Z") }, z)).toMatchObject({ start: "2027-10-31T01:30:00.000Z", end: "2027-10-31T03:00:00.000Z" });
  });
  it("says a drawn place as a time or as days", () => {
    expect(spotWhen({ day: "2027-07-01", minute: 540, length: 90 }, z)).toEqual({ start: "2027-07-01T08:00:00.000Z", end: "2027-07-01T09:30:00.000Z", tz: z });
    expect(spotWhen({ day: "2027-07-01", minute: null, length: 0, days: 3 }, z)).toEqual({ day: "2027-07-01", endDay: "2027-07-03" });
  });
  it("moves a task's due day and time, or its place in today's plan", () => {
    expect(movedTask(task({ dueDate: "2027-01-01" }), "2027-01-02", 600, "2027-01-01")).toEqual({ dueDate: "2027-01-02", dueTime: "10:00" });
    const placed = task({ dueDate: "2027-01-08", planToday: true, scheduled: 540 });
    expect(taskSpot(placed, "2027-01-01")).toEqual({ day: "2027-01-01", minute: 540 });
    expect(movedTask(placed, "2027-01-01", 600, "2027-01-01")).toEqual({ scheduled: 600 });
    expect(movedTask(placed, "2027-01-01", 540, "2027-01-01")).toBeNull();
    // (into today's row it's for today, without a time: it would be on no day, or on the one it was due)
    expect(movedTask(placed, "2027-01-01", null, "2027-01-01")).toEqual({ scheduled: null, dueDate: "2027-01-01" }); expect(movedTask(task({ planToday: true, scheduled: 540, dueTime: "09:00" }), "2027-01-01", null, "2027-01-01")).toEqual({ scheduled: null, dueDate: "2027-01-01", dueTime: undefined });
    expect(movedTask(placed, "2027-01-04", 600, "2027-01-01")).toEqual({ planToday: false, scheduled: null, dueDate: "2027-01-04", dueTime: "10:00" });
  });
});
describe("a task moved along with others", () => {
  it("goes to the day before or after when it passes midnight", () => {
    const t = { id: "t1", title: "A", dueDate: "2027-01-04", dueTime: "09:00" } as Task;
    expect(movedTask(t, "2027-01-04", 1470, "2027-01-01")).toEqual({ dueDate: "2027-01-05", dueTime: "00:30" }); expect(movedTask(t, "2027-01-04", -30, "2027-01-01")).toEqual({ dueDate: "2027-01-03", dueTime: "23:30" });
  });
  it("one with a start date keeps its length: the start goes along, and is never after the day it's due", () => {
    const t = task({ startDate: "2027-01-11", dueDate: "2027-01-15" });
    expect(movedTask(t, "2027-01-20", null, "2027-01-01")).toEqual({ dueDate: "2027-01-20", startDate: "2027-01-16" });
    expect(movedTask(t, "2027-01-08", 600, "2027-01-01")).toEqual({ dueDate: "2027-01-08", dueTime: "10:00", startDate: "2027-01-04" });
    expect(movedTask(t, "2027-01-15", 600, "2027-01-01")).toEqual({ dueTime: "10:00" });   // (the same day: nothing to take along)
    expect(movedTask(task({ startDate: "2027-01-11", dueDate: "2027-01-15", planToday: true, scheduled: 600 }), "2027-01-18", 600, "2027-01-12")).toMatchObject({ dueDate: "2027-01-18", startDate: "2027-01-14" });
    expect([movedTask(task({ startDate: "2027-01-11" }), "2027-01-08", null, "2027-01-01"), movedTask(task({ startDate: "2027-01-11" }), "2027-01-20", null, "2027-01-01")]).toEqual([{ dueDate: "2027-01-08", startDate: "2027-01-08" }, { dueDate: "2027-01-20" }]);
  });
});
