import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../../data/types";
import { bothChanged, changedIn, formClock, formOf, inZone, moveEnd, rebase, patchOf, repeatsOn, spotOf, undoPatch, whenOfForm, type EventForm } from "./fields";
import { parseRepeat } from "./repeat";

const LON = "Europe/London", NY = "America/New_York";
const event = (o: Partial<ExternalEvent> = {}): ExternalEvent => ({ id: "e1", title: "Budget review", start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z", allDay: false, provider: "google", ...o });
const change = (e: ExternalEvent, p: Partial<EventForm>, zone = LON) => patchOf(e, { ...formOf(e, zone), ...p }, zone);

describe("an event as a form, and back", () => {
  it("nothing changed: nothing is sent, whatever is in it", () => {
    for (const e of [event(), event({ allDay: true, start: "2027-01-05", end: "2027-01-08" }), event({ tz: NY, location: "Room 2", description: "<b>x</b>", free: true, privacy: "private", reminders: [10], repeat: "RRULE:FREQ=DAILY", attendees: [{ email: "ada@people.example", name: "Ada" }], join: { url: "https://meet.example/x", name: "Meet" }, color: "#ff0000", ownColor: true })]) expect(change(e, {})).toEqual({});
  });
  it("each field sends itself and nothing else", () => {
    const e = event({ location: "Room 2", attendees: [{ email: "ada@people.example", name: "Ada" }, { email: "me@people.example", name: "Me", self: true }] });
    expect(change(e, { title: " New " })).toEqual({ title: "New" });
    expect(change(e, { location: "" })).toEqual({ location: "" });
    expect(change(e, { notes: "a < b" })).toEqual({ description: "a &lt; b" });
    expect(change(e, { free: true })).toEqual({ free: true });
    expect(change(e, { privacy: "private" })).toEqual({ privacy: "private" });
    expect(change(e, { reminders: [5, 60] })).toEqual({ reminders: [5, 60] });
    expect(change(event({ reminders: [5] }), { reminders: null })).toEqual({ reminders: null });
    expect(change(e, { repeat: "FREQ=DAILY" })).toEqual({ repeat: "FREQ=DAILY" });
    expect(change(event({ repeat: "FREQ=DAILY" }), { repeat: null })).toEqual({ repeat: null });
    expect(change(e, { meet: true })).toEqual({ meet: true });
    expect(change(event({ join: { url: "https://meet.example/x", name: "Meet" } }), { meet: false })).toEqual({ meet: false });
    expect(change(e, { color: "#33b679" })).toEqual({ color: "#33b679" });
  });
  it("people go as a whole list, with whoever asked and you in it still", () => {
    const e = event({ attendees: [{ email: "boss@people.example", name: "Boss", organizer: true }, { email: "me@people.example", name: "Me", self: true }, { email: "ada@people.example", name: "Ada", optional: true }] });
    expect(change(e, { people: [...formOf(e, LON).people, { email: "ben@people.example" }] }).people).toEqual([{ email: "boss@people.example", name: "Boss" }, { email: "me@people.example", name: "Me" }, { email: "ada@people.example", name: "Ada", optional: true }, { email: "ben@people.example" }]);
  });
  it("no title is “No title” to the one who reads, and stays nothing in the form", () => expect(change(event(), { title: "  " })).toEqual({ title: "" }));
});

describe("its time", () => {
  it("in the page's zone, and the event keeps the zone it was made in", () => {
    const e = event({ tz: NY }), f = formOf(e, LON);
    expect([f.day, f.minute, f.endDay, f.endMinute]).toEqual(["2027-01-05", 600, "2027-01-05", 660]);
    expect(change(e, { minute: 615 })).toEqual({ when: { start: "2027-01-05T10:15:00.000Z", end: "2027-01-05T11:00:00.000Z", tz: NY } });
  });
  it("another zone: the clock stays as it's written, the moment moves", () => {
    expect(change(event(), { zone: NY, tz: NY })).toEqual({ when: { start: "2027-01-05T15:00:00.000Z", end: "2027-01-05T16:00:00.000Z", tz: NY } });
  });
  it("the zone it's kept in: the same moment, as their clock has it", () => {
    const e = event({ tz: NY }), f = inZone(formOf(e, LON), NY);
    expect([f.minute, f.endMinute]).toEqual([300, 360]); expect(patchOf(e, f, LON)).toEqual({});
    expect(inZone(formOf(event(), LON), NY)).toMatchObject({ minute: 600, zone: NY, tz: NY });
  });
  it("whole days, and out of them again", () => {
    expect(change(event(), { allDay: true })).toEqual({ when: { day: "2027-01-05", endDay: "2027-01-05" } });
    expect(change(event({ allDay: true, start: "2027-01-05", end: "2027-01-07" }), { allDay: false, minute: 540, endMinute: 600, endDay: "2027-01-05" })).toEqual({ when: { start: "2027-01-05T09:00:00.000Z", end: "2027-01-05T10:00:00.000Z", tz: LON } });
  });
  it("a whole-day one has the days people say", () => { const f = formOf(event({ allDay: true, start: "2027-01-05", end: "2027-01-08" }), LON); expect([f.day, f.endDay]).toEqual(["2027-01-05", "2027-01-07"]); });
  it("the start is moved: the end goes along, over midnight too", () => {
    const f = formOf(event(), LON);
    expect(formClock(f, { minute: 1410 })).toMatchObject({ minute: 1410, endDay: "2027-01-06", endMinute: 30 });
    expect(formClock(f, { day: "2027-02-01" })).toMatchObject({ day: "2027-02-01", endDay: "2027-02-01", endMinute: 660 });
  });
  it("the end is moved: never before the start. Earlier on the clock is the next day", () => {
    const f = formOf(event(), LON);
    expect(moveEnd(f, { endMinute: 690 })).toMatchObject({ endDay: "2027-01-05", endMinute: 690 });
    expect(moveEnd(f, { endMinute: 60 })).toMatchObject({ endDay: "2027-01-06", endMinute: 60 });
    expect(moveEnd(f, { endDay: "2027-01-01" })).toMatchObject({ day: "2027-01-01", endDay: "2027-01-01" });
  });
  it("over the night the clocks go forward an event is as long as the clock says", () => {
    const f = formOf(event({ start: "2027-03-27T23:00:00Z", end: "2027-03-28T02:00:00Z" }), LON);
    expect([f.minute, f.endDay, f.endMinute]).toEqual([1380, "2027-03-28", 180]);
    expect(whenOfForm(f)).toEqual({ start: "2027-03-27T23:00:00.000Z", end: "2027-03-28T02:00:00.000Z", tz: LON });
  });
  it("the form and the place on the grid are the same thing", () => {
    const f = formOf(event(), LON);
    expect(spotOf(f, LON)).toEqual({ day: "2027-01-05", minute: 600, length: 60 });
    expect(spotOf({ ...f, zone: NY }, LON)).toEqual({ day: "2027-01-05", minute: 900, length: 60 });
    expect(spotOf({ ...f, allDay: true, endDay: "2027-01-07" }, LON)).toEqual({ day: "2027-01-05", minute: null, length: 60, days: 3 });
  });
});

it("says what a change touches, for the line beside Save", () => {
  expect(changedIn({ title: "x" })).toBe("the title"); expect(changedIn({ when: { day: "2027-01-01", endDay: "2027-01-01" }, people: [] })).toBe("the time and the people"); expect(changedIn({ title: "x", location: "", free: true })).toBe("3 things");
});
it("what puts a change back: the same fields as they were", () => {
  const e = event({ location: "Room 2", description: "<b>x</b>", repeat: "RRULE:FREQ=DAILY" });
  expect(undoPatch(e, { title: "x", location: "y", description: "z", color: "#33b679", repeat: null, meet: true }, LON)).toEqual({ title: "Budget review", location: "Room 2", description: "<b>x</b>", color: null, repeat: "FREQ=DAILY", meet: false });
  expect(undoPatch(e, { when: { day: "2027-01-01", endDay: "2027-01-01" } }, LON)).toEqual({ when: { start: "2027-01-05T10:00:00.000Z", end: "2027-01-05T11:00:00.000Z", tz: LON } });
});

it("a newer copy comes in while it's being changed: what was typed stays, the rest is new", () => {
  const was = formOf(event(), LON), mine = { ...was, title: "Mine" }, now = formOf(event({ title: "Theirs", location: "Room 9", start: "2027-01-05T12:00:00Z", end: "2027-01-05T13:00:00Z", repeat: "FREQ=DAILY" }), LON);
  expect(rebase(mine, was, now)).toMatchObject({ title: "Mine", location: "Room 9", minute: 720, endMinute: 780, repeat: "FREQ=DAILY" });
  expect(rebase({ ...was, endMinute: 690 }, was, now)).toMatchObject({ minute: 600, endMinute: 690, title: "Theirs" });
});

describe("what the calendar has and the form can't show", () => {
  it("the second half past one of the autumn night stays the second", () => {
    const e = event({ start: "2027-10-31T01:30:00Z", end: "2027-10-31T03:00:00Z", tz: LON });
    expect(change(e, { endMinute: 240 }).when).toMatchObject({ start: "2027-10-31T01:30:00.000Z", end: "2027-10-31T04:00:00.000Z" });
    const late = event({ start: "2027-10-30T22:00:00Z", end: "2027-10-31T01:30:00Z", tz: LON }); expect(change(late, { minute: 22 * 60 }).when).toMatchObject({ end: "2027-10-31T01:30:00.000Z" });
  });
  it("a rule with days added to it stays whole, and so isn't shown as a plain one", () => {
    const rule = "RRULE:FREQ=WEEKLY;BYDAY=MO\nRDATE:20270107T100000Z\nEXDATE:20270111T100000Z", e = event({ repeat: rule, series: "s" });
    expect(parseRepeat(formOf(e, LON).repeat, "2027-01-04", LON)).toBeNull(); expect(undoPatch(e, { repeat: null }, LON).repeat).toBe(rule); expect(formOf(event({ repeat: "RRULE:FREQ=DAILY\nEXDATE:20270111T100000Z" }), LON).repeat).toBe("FREQ=DAILY");
  });
  it("it repeats by the day and the zone it's kept in, whatever clock it's shown by", () => {
    const f = formOf(event({ start: "2027-01-05T01:00:00Z", end: "2027-01-05T02:00:00Z", tz: NY }), LON); expect(f.day).toBe("2027-01-05"); expect(repeatsOn(f)).toEqual({ day: "2027-01-04", zone: NY });
  });
});
describe("somebody else changed it meanwhile", () => {
  const ada = { email: "ada@people.example", name: "Ada" }, ben = { email: "ben@people.example", name: "Ben" }, sam = { email: "sam@gantry.example", name: "Sam" };
  it("whoever they added stays, whoever they took out is out, and so for the ones in the form", () => {
    const was = formOf(event({ attendees: [ada, ben] }), LON), now = formOf(event({ attendees: [{ ...ada }, { email: "cleo@people.example", name: "Cleo" }] }), LON);
    expect(rebase({ ...was, people: [...was.people, sam] }, was, now).people.map((p) => p.email)).toEqual(["ada@people.example", "cleo@people.example", "sam@gantry.example"]);
    expect(rebase({ ...was, people: was.people.slice(1) }, was, now).people.map((p) => p.email)).toEqual(["cleo@people.example"]);
  });
  it("what both changed is known, and only where they differ", () => {
    const was = formOf(event(), LON), now = { ...was, title: "Theirs", location: "Room 2" }; expect(bothChanged({ ...was, title: "Mine", location: "Room 2", free: true }, was, now)).toEqual(["title"]);
  });
});
