/* The demo's calendars: a believable week, and everything the page can do to it, answered as the calendar function does. */
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, dayAt, instantOf, minuteAt, weekStartOf } from "../lib/cal/days";
import { EVENTS } from "./data";
import { DemoBook, demoDays } from "./demoBook";
import { DEMO_CAL, DEMO_CAL_ACCOUNT_IDS as ID, demoCalendarAccounts } from "./demoCalendars";
import type { ExternalEvent } from "./types";

const Z = "Europe/London", TODAY = "2027-01-06";   // (a Wednesday)
const iso = (day: string, minute = 0) => new Date(instantOf(day, minute, Z)).toISOString();
let accounts = demoCalendarAccounts(), book: DemoBook;
beforeEach(() => { accounts = demoCalendarAccounts(); book = new DemoBook(() => accounts, new Date(instantOf(TODAY, 0, Z)), EVENTS, Z); });
const week = (from = weekStartOf(TODAY), days = 7) => book.read(iso(from), iso(addDays(from, days)));
const named = (title: string, es = week()) => es.filter((e) => e.title === title);
const at = (e: ExternalEvent) => `${dayAt(Date.parse(e.start), Z)} ${minuteAt(Date.parse(e.start), Z)}`;
const ref = (e: ExternalEvent) => ({ connection: e.connectionId, calendar: e.calendarId, ref: e.ref, etag: e.etag });
const act = (action: string, b: Record<string, unknown>) => book.act(action, b) as { event: ExternalEvent; series: boolean };

describe("the demo's week", () => {
  it("has one of everything, whichever day it is today", () => {
    for (const day of ["2027-01-04", "2027-01-06", "2027-01-08", "2027-01-10"]) {
      const b = new DemoBook(() => accounts, new Date(instantOf(day, 0, Z)), EVENTS, Z), es = b.read(iso(weekStartOf(day)), iso(addDays(weekStartOf(day), 14)));
      for (const mine of ["asked", "maybe", "no"]) expect(es.some((e) => e.mine === mine), `${day} ${mine}`).toBe(true);
      expect(es.some((e) => e.join?.name === "Google Meet")).toBe(true); expect(es.some((e) => e.kind === "focus")).toBe(true); expect(es.filter((e) => e.series).length).toBeGreaterThan(10);
      const long = es.find((e) => e.title.startsWith("Maker Fair"))!; expect([long.allDay, (Date.parse(long.end) - Date.parse(long.start)) / 86_400_000]).toEqual([true, 3]);
      const timed = es.filter((e) => !e.allDay); expect(timed.some((a) => timed.some((c) => a !== c && a.start < c.end && c.start < a.end))).toBe(true);
      expect(new Set(es.map((e) => e.id)).size).toBe(es.length);
    }
  });
  it("only what may be changed says so", () => {
    expect(named("Team standup")[0]).toMatchObject({ canEdit: true, canInvite: true, tz: Z }); expect(named("Gantry Works demo")[0]).toMatchObject({ canEdit: false, mine: "no" });
    accounts[0].canWrite = false; expect(named("Team standup")[0].canEdit).toBe(false);
  });
  it("counts the days of a series as the providers do", () => {
    const d = (day: string, rule: string) => demoDays({ day, rule }, "2027-01-01", "2027-04-30");
    expect(d("2027-01-04", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4")).toEqual(["2027-01-04", "2027-01-08", "2027-01-18", "2027-01-22"]);
    expect(d("2027-01-31", "FREQ=MONTHLY")).toEqual(["2027-01-31", "2027-03-31"]); expect(d("2027-01-08", "FREQ=MONTHLY;BYDAY=2FR;UNTIL=20270315")).toEqual(["2027-01-08", "2027-02-12", "2027-03-12"]);
    expect(d("2027-01-29", "FREQ=MONTHLY;BYDAY=-1FR;COUNT=2")).toEqual(["2027-01-29", "2027-02-26"]); expect(d("2026-02-14", "FREQ=YEARLY")).toEqual(["2027-02-14"]); expect(d("2027-01-01", "FREQ=DAILY;INTERVAL=40")).toEqual(["2027-01-01", "2027-02-10", "2027-03-22"]);
  });
});

describe("what's done to it stays done", () => {
  const plan = { title: "Plan", when: { start: iso("2027-01-07", 600), end: iso("2027-01-07", 660), tz: Z } }, on = { connection: ID.work, calendar: DEMO_CAL.work.id };
  it("something new, once or every week, with people and a call", () => {
    const { event } = act("create", { ...on, event: { ...plan, meet: true, people: [{ email: "sol@people.example" }], location: "Studio 1" } });
    expect(event).toMatchObject({ title: "Plan", canEdit: true, location: "Studio 1", join: { name: "Google Meet" }, attendees: [{ organizer: true }, { email: "sol@people.example", rsvp: "asked" }] });
    expect(named("Plan").map(at)).toEqual(["2027-01-07 600"]);
    act("create", { ...on, event: { ...plan, title: "Every week", repeat: "FREQ=WEEKLY;BYDAY=TH" } });
    expect(named("Every week", week(TODAY, 21)).map(at)).toEqual(["2027-01-07 600", "2027-01-14 600", "2027-01-21 600"]);
    act("create", { ...on, calendar: "primary", event: { title: "Away", when: { day: "2027-01-07", endDay: "2027-01-08" } } });
    expect(named("Away")[0]).toMatchObject({ allDay: true, start: "2027-01-07", end: "2027-01-09" });
  });
  it("one of a series, the ones after it too, or all of them", () => {
    const two = () => week(undefined, 14), sync = () => named("Launch sync", two()).map(at), w = (day: string) => ({ start: iso(day, 615), end: iso(day, 645), tz: Z });
    expect(sync()).toEqual(["2027-01-05 660", "2027-01-06 660", "2027-01-07 660", "2027-01-12 660", "2027-01-14 660"]);   // (today's is the demo day's own)
    const thu = named("Launch sync", two())[2], one = act("change", { ...ref(thu), which: "this", event: { when: w("2027-01-08") } });
    expect([one.event.id, one.event.series, one.series]).toEqual([thu.id, thu.series, false]);
    expect(sync()).toEqual(["2027-01-05 660", "2027-01-06 660", "2027-01-08 615", "2027-01-12 660", "2027-01-14 660"]);
    expect(act("change", { ...ref(named("Launch sync", two())[3]), which: "following", event: { title: "Launch call", when: w("2027-01-12") } }).series).toBe(true);
    expect(sync()).toEqual(["2027-01-05 660", "2027-01-06 660", "2027-01-08 615"]); expect(named("Launch call", two()).map(at)).toEqual(["2027-01-12 615", "2027-01-14 615"]);
    act("change", { ...ref(named("Launch call", two())[1]), which: "all", event: { when: w("2027-01-15") } });   // (Thursdays go to Friday, and the Tuesdays stay)
    expect(named("Launch call", two()).map(at)).toEqual(["2027-01-12 615", "2027-01-15 615"]);
    expect(act("event", ref(named("Launch call", two())[0])).event.repeat).toBe("FREQ=WEEKLY;BYDAY=TU,FR");
    act("change", { ...ref(named("Launch call", two())[0]), which: "all", event: { repeat: null } });
    expect(named("Launch call", week(undefined, 28)).map(at)).toEqual(["2027-01-12 615"]);
  });
  it("deletes what it's asked to, and no more", () => {
    const gym = named("Gym", week(undefined, 21)), left = () => named("Gym", week(undefined, 21)).map(at);
    expect(left()).toEqual(["2027-01-04 420", "2027-01-11 420", "2027-01-13 420", "2027-01-18 420", "2027-01-20 420"]);
    act("delete", { ...ref(gym[1]), which: "this" }); expect(left()).toEqual(["2027-01-04 420", "2027-01-13 420", "2027-01-18 420", "2027-01-20 420"]);
    expect(() => act("delete", { ...ref(gym[1]), which: "this" })).toThrow(/isn't in the calendar any more/);
    act("delete", { ...ref(gym[3]), which: "following" }); expect(left()).toEqual(["2027-01-04 420", "2027-01-13 420"]);
    act("delete", { ...ref(gym[0]), which: "all" }); expect(left()).toEqual([]);
  });
  it("an answer, another calendar, and no to one that can only be read", () => {
    const idea = named("Northwind Studio: campaign ideas")[0];
    expect(act("answer", { ...ref(idea), answer: "yes" }).event).toMatchObject({ mine: "yes", canEdit: false }); expect(named(idea.title)[0].attendees!.find((p) => p.self)).toMatchObject({ rsvp: "yes" });
    expect(() => act("answer", { ...ref(named("Gym")[0]), which: "following", answer: "yes" })).toThrow("Answer this one, or all of them.");
    const one = named("1:1 with Maya")[0];
    expect(act("move", { ...ref(one), which: "this", to: { connection: ID.home, calendar: DEMO_CAL.family.id } }).event).toMatchObject({ calendarName: "Family", color: DEMO_CAL.family.color, provider: "microsoft" });
    expect(() => act("create", { ...on, calendar: DEMO_CAL.holidays.id, event: plan })).toThrow(/only be read/);
    accounts[0].canWrite = false; expect(() => act("create", { ...on, event: plan })).toThrow(/only be read/);
  });
  it("two teammates' busy times, and nobody else's", () => {
    const { people } = book.act("busy", { emails: ["maya@foundrise.example", "theo@foundrise.example", "ada@people.example"], from: iso("2027-01-07"), to: iso("2027-01-08") }) as { people: { shown: boolean; busy: { start: number; end: number }[] }[] };
    expect(people.map((p) => p.shown)).toEqual([true, true, false]); expect(people[0].busy.length).toBeGreaterThan(0); expect(people[2].busy).toEqual([]);
    expect(people[0].busy.every((b) => b.end > instantOf("2027-01-07", 0, Z) && b.start < instantOf("2027-01-08", 0, Z))).toBe(true);
  });
});
