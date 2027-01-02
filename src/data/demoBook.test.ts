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
  const fourteenth = { start: iso("2027-01-14", 615), end: iso("2027-01-14", 675), tz: Z };
  it("days of a series changed by themselves are asked about before it's made anew, and go back into it", () => {
    const gym = () => named("Gym", week(undefined, 21)), days = (c?: string) => gym().filter((e) => !c || e.calendarId === c).map(at); act("change", { ...ref(gym()[2]), which: "this", event: { when: fourteenth } }); act("delete", { ...ref(gym()[3]), which: "this" });
    expect(days()).toEqual(["2027-01-04 420", "2027-01-11 420", "2027-01-14 615", "2027-01-20 420"]);
    const cut = { ...ref(gym()[1]), which: "following", event: { title: "Gym" } }; let no: unknown; try { act("change", cut); } catch (e) { no = e; }
    expect(no).toMatchObject({ reason: "changed_days", message: "1 day of this series was changed by itself. If you go on, it goes back to the series' own time and words." }); expect(days()).toHaveLength(4);
    act("change", { ...cut, anyway: true }); expect(days()).toEqual(["2027-01-04 420", "2027-01-11 420", "2027-01-13 420", "2027-01-20 420"]);
  });
  it("to another account the same is asked; in the same one they go along", () => {
    const gym = () => named("Gym", week(undefined, 21)), all = (to: object, more = {}) => act("move", { ...ref(gym()[0]), which: "all", to, ...more }); act("change", { ...ref(gym()[2]), which: "this", event: { when: fourteenth } });
    const away = accounts.find((a) => a.id !== gym()[0].connectionId)!, to = { connection: away.id, calendar: away.calendars.find((c) => c.canWrite !== false && (away.selected?.includes(c.id) ?? c.primary))!.id }; expect(() => all(to)).toThrow(/^1 day of this series was/);
    all(to, { anyway: true }); expect(gym().map(at)).toEqual(["2027-01-04 420", "2027-01-11 420", "2027-01-13 420", "2027-01-18 420", "2027-01-20 420"]); expect(new Set(gym().map((e) => e.connectionId))).toEqual(new Set([away.id]));
    act("change", { ...ref(gym()[2]), which: "this", event: { when: fourteenth } }); const near = away.calendars.find((c) => c.id !== to.calendar && c.canWrite !== false && (away.selected?.includes(c.id) ?? c.primary))!;
    all({ connection: away.id, calendar: near.id }); expect(gym().map(at)[2]).toBe("2027-01-14 615"); expect(new Set(gym().map((e) => e.calendarId))).toEqual(new Set([near.id]));
  });
  it("all of a series at another time: what was deleted stays deleted, what was changed is asked about, and there's no way back from either", () => {
    const gym = () => named("Gym", week(undefined, 21)), days = () => gym().map(at), eight = (day: string) => ({ start: iso(day, 480), end: iso(day, 540), tz: Z }); act("delete", { ...ref(gym()[3]), which: "this" });
    const made = book.act("change", { ...ref(gym()[1]), which: "all", event: { when: eight("2027-01-11") } }) as { event: ExternalEvent; before: unknown }; expect(days()).toEqual(["2027-01-04 480", "2027-01-11 480", "2027-01-13 480", "2027-01-20 480"]); expect(made.before).toBeUndefined();
    act("change", { ...ref(gym()[2]), which: "this", event: { when: fourteenth } }); const all = { ...ref(gym()[0]), which: "all", event: { when: { start: iso("2027-01-04", 540), end: iso("2027-01-04", 600), tz: Z } } }; expect(() => act("change", all)).toThrow(/^1 day of this series was changed by itself/);
    act("change", { ...all, event: { title: "Swim" } }); expect(named("Swim", week(undefined, 21)).map(at)).toContain("2027-01-04 480");   // (other words move nothing, so nothing's asked)
  });
  it("a change is taken back where it's all as the change left it, and not where it isn't", () => {
    act("delete", { ...ref(named("Gym")[0]), which: "all" }); act("create", { ...on, event: { title: "Gym", when: { start: iso("2027-01-04", 420), end: iso("2027-01-04", 480), tz: Z }, repeat: "FREQ=WEEKLY;BYDAY=MO,WE" } });
    const gym = (name = "Gym") => named(name, week(undefined, 21)), all = (event: object, name?: string, more = {}) => act("change", { ...ref(gym(name)[1]), which: "all", event, ...more }) as { event: ExternalEvent; before?: object }, no = expect.objectContaining({ reason: "changed" });
    const was = gym().map(at), eight = { when: { start: iso("2027-01-11", 480), end: iso("2027-01-11", 540), tz: Z } }, seven = { when: { start: iso("2027-01-11", 420), end: iso("2027-01-11", 480), tz: Z } };
    const moved = all(eight); expect(gym().map(at)).not.toEqual(was); expect(moved.before).toBeTruthy(); all(seven, "Gym", { back: moved.before }); expect(gym().map(at)).toEqual(was);
    const again = all(eight), named1 = all({ title: "Swim" }); expect(all(seven, "Swim", { back: again.before })).toMatchObject({ event: { title: "Swim" } }); expect(gym("Swim").map(at)).toEqual(was);   // (the words that came since stay)
    all({ title: "Run" }, "Swim"); const told = (b: object) => { try { all({ title: "Gym" }, "Run", { back: b }); } catch (x) { return x; } }; expect(told(named1.before!)).toEqual(no); expect(gym("Run")).toHaveLength(was.length);
    const third = all(eight, "Run"); act("delete", { ...ref(gym("Run")[2]), which: "this" }); expect(() => all(seven, "Run", { back: third.before })).toThrow("It has been changed since, so Kanbo left it as it is.");
    const words = all({ location: "Studio 1" }, "Run"); expect(words.before).toBeTruthy(); all({ location: "" }, "Run", { back: words.before }); expect(gym("Run")[0].location).toBeUndefined();   // (words alone: days of its own don't stand in the way)
    expect(act("change", { ...ref(gym("Run")[1]), which: "following", event: { title: "Cut" } })).not.toHaveProperty("before"); expect(act("change", { ...ref(gym("Cut")[0]), which: "all", event: { repeat: null } })).not.toHaveProperty("before");
  });
  it("a deleted day goes with the others, by month where it's by month, and the one that was carried is there", () => {
    const make = (day: string, rule: string) => act("create", { ...on, event: { title: "S", when: { start: iso(day, 600), end: iso(day, 660), tz: Z }, repeat: rule } }), s = (n = 130) => named("S", week("2027-01-01", n)), w = (day: string) => ({ when: { start: iso(day, 600), end: iso(day, 660), tz: Z } });
    make("2027-01-05", "FREQ=MONTHLY;BYDAY=1TU"); act("delete", { ...ref(s()[2]), which: "this" }); expect(s().map(at)).toEqual(["2027-01-05 600", "2027-02-02 600", "2027-04-06 600", "2027-05-04 600"]);
    act("change", { ...ref(s()[1]), which: "all", event: w("2027-02-10") }); expect(s().map(at)).toEqual(["2027-01-13 600", "2027-02-10 600", "2027-04-14 600"]);   // (second Wednesdays, and still none in March)
    act("delete", { ...ref(s()[0]), which: "all" }); make("2027-01-04", "FREQ=DAILY"); act("delete", { ...ref(s(10)[3]), which: "this" }); expect(s(10).map((e) => at(e).slice(8, 10))).toEqual(["04", "05", "06", "08", "09", "10"]);
    act("change", { ...ref(s(10)[2]), which: "all", event: w("2027-01-07") }); expect(s(10).map((e) => at(e).slice(8, 10))).toEqual(["05", "06", "07", "09", "10"]);
    act("delete", { ...ref(s()[0]), which: "all" }); make("2027-01-04", "FREQ=WEEKLY;BYDAY=MO,WE"); act("delete", { ...ref(s(21)[3]), which: "this" }); act("change", { ...ref(s(21)[2]), which: "all", event: w("2027-01-13") }); expect(s(21).map(at)).toEqual(["2027-01-06 600", "2027-01-13 600", "2027-01-20 600"]);   // (put where one had been deleted)
  });
  it("a day at a time of its own says so, and takes the others as far as it goes", () => {
    const gym = () => named("Gym", week(undefined, 21)); act("change", { ...ref(gym()[2]), which: "this", event: { when: fourteenth } }); const own = gym()[2]; expect([own.moved, gym()[0].moved]).toEqual([true, undefined]);
    act("change", { ...ref(own), which: "all", anyway: true, event: { when: { start: iso("2027-01-14", 645), end: iso("2027-01-14", 705), tz: Z } } }); expect(gym().map(at)).toEqual(["2027-01-04 450", "2027-01-11 450", "2027-01-13 450", "2027-01-18 450", "2027-01-20 450"]);
  });
  it("somebody else's series isn't changed or ended from a day on", () => {
    const gym = named("Gym")[0]; book.act("answer", { ...ref(gym), which: "all", answer: "maybe" }); for (const what of ["delete", "change"]) expect(() => act(what, { ...ref(named("Gym")[0]), which: "following", event: { title: "x" } })).toThrow(/^Only whoever made this meeting/); act("delete", { ...ref(named("Gym")[0]), which: "all" }); expect(named("Gym")).toEqual([]);
  });
  it("two teammates' busy times, and nobody else's", () => {
    const { people } = book.act("busy", { emails: ["maya@foundrise.example", "theo@foundrise.example", "ada@people.example"], from: iso("2027-01-07"), to: iso("2027-01-08") }) as { people: { shown: boolean; busy: { start: number; end: number }[] }[] };
    expect(people.map((p) => p.shown)).toEqual([true, true, false]); expect(people[0].busy.length).toBeGreaterThan(0); expect(people[2].busy).toEqual([]);
    expect(people[0].busy.every((b) => b.end > instantOf("2027-01-07", 0, Z) && b.start < instantOf("2027-01-08", 0, Z))).toBe(true);
  });
});
