import { describe, expect, it } from "vitest";
import type { Draft } from "./types";
import { draftHere, draftSays, formOfDraft, inputOf, madeTitle, readWords, refuseWords, taskOf, withForm, withMakes, withSpot, withTitle } from "./draft";

const LON = "Europe/London", NY = "America/New_York", T = "2027-01-01";
const draft = (o: Partial<Draft> = {}): Draft => ({ makes: "event", spot: { day: "2027-01-05", minute: 600, length: 60 }, title: "", cal: "g|primary", ...o });

describe("something new, as its form", () => {
  it("has the time it was drawn at, and what the page has for the rest", () => {
    expect(formOfDraft(draft(), LON)).toMatchObject({ allDay: false, day: "2027-01-05", minute: 600, endDay: "2027-01-05", endMinute: 660, zone: LON, tz: LON, repeat: null, people: [], meet: false, free: false, privacy: "default", reminders: null });
    expect(formOfDraft(draft({ spot: { day: "2027-01-05", minute: null, length: 60, days: 3 } }), LON)).toMatchObject({ allDay: true, day: "2027-01-05", endDay: "2027-01-07" });
  });
  it("what's filled in moves the block, and is still there when the block is dragged", () => {
    let d = withForm(draft({ title: "Plan" }), { ...formOfDraft(draft({ title: "Plan" }), LON), endMinute: 690, location: "Room 2" }, LON, T);
    expect(d.spot).toEqual({ day: "2027-01-05", minute: 600, length: 90 });
    d = { ...d, spot: { day: "2027-01-07", minute: 540, length: 90 } };
    expect(formOfDraft(d, LON)).toMatchObject({ title: "Plan", day: "2027-01-07", minute: 540, endMinute: 630, location: "Room 2" });
  });
  it("in another zone: the block is where it is for you", () => {
    const d = withForm(draft(), { ...formOfDraft(draft(), LON), zone: NY, tz: NY }, LON, T);
    expect(d.spot.minute).toBe(900); expect(formOfDraft(d, LON)).toMatchObject({ minute: 600, zone: NY });
    expect(inputOf({ ...d, title: "Call" }, LON).when).toEqual({ start: "2027-01-05T15:00:00.000Z", end: "2027-01-05T16:00:00.000Z", tz: NY });
  });
  it("“every week on Tuesday” goes along when it's dragged to a Thursday", () => {
    const d = withForm(draft(), { ...formOfDraft(draft(), LON), repeat: "FREQ=WEEKLY;BYDAY=TU" }, LON, T);
    expect(formOfDraft({ ...d, spot: { ...d.spot, day: "2027-01-07" } }, LON).repeat).toBe("FREQ=WEEKLY;BYDAY=TH");
  });
  it("only what was filled in is sent", () => {
    expect(inputOf(draft({ title: " Plan " }), LON)).toEqual({ title: "Plan", when: { start: "2027-01-05T10:00:00.000Z", end: "2027-01-05T11:00:00.000Z", tz: LON } });
    const f = { ...formOfDraft(draft({ title: "Plan" }), LON), location: "Room 2", notes: "a < b", people: [{ email: "ada@people.example" }], meet: true, repeat: "FREQ=DAILY", free: true, privacy: "private" as const, reminders: [10], color: "#33b679" };
    expect(inputOf(withForm(draft({ title: "Plan" }), f, LON, T), LON)).toEqual({ title: "Plan", when: expect.anything(), location: "Room 2", description: "a &lt; b", people: [{ email: "ada@people.example" }], meet: true, repeat: "FREQ=DAILY", free: true, privacy: "private", reminders: [10], color: "#33b679" });
  });
  it("as a task: its day, time and length, and whose it is", () => {
    expect(taskOf(draft({ title: "Plan", more: { projectId: "p1", assigneeId: "u1", notes: "x" } }), T)).toEqual({ title: "Plan", dueDate: "2027-01-05", dueTime: "10:00", focusMin: 60, projectId: "p1", assigneeId: "u1", description: "x" });
    expect(taskOf(draft({ title: "Plan", spot: { day: "2027-01-05", minute: null, length: 60 } }), T)).toEqual({ title: "Plan", dueDate: "2027-01-05" });
  });
});

describe("words in its title that say when", () => {
  it("move it while they're typed, and it goes back when they're taken out", () => {
    let d = withTitle(draft(), "lunch with Ada 1pm", T);
    expect(d.spot).toEqual({ day: "2027-01-05", minute: 780, length: 60 }); expect(d.title).toBe("lunch with Ada 1pm"); expect(madeTitle(d, T)).toBe("lunch with Ada"); expect(readWords(d, T)).toEqual(["1pm"]);
    d = withTitle(d, "lunch with Ada 1pm tomorrow 30m", T); expect(d.spot).toEqual({ day: "2027-01-02", minute: 780, length: 30 });
    d = withTitle(d, "lunch with Ada", T); expect(d.spot).toEqual(draft().spot); expect(readWords(d, T)).toEqual([]);
  });
  it("a whole day becomes an hour when a time is typed", () => expect(withTitle(draft({ spot: { day: "2027-01-05", minute: null, length: 60 } }), "lunch 1pm", T).spot).toMatchObject({ minute: 780, length: 60 }));
  it("said no to: they're only words, and stay so while the rest is typed", () => {
    let d = refuseWords(withTitle(draft(), "Review 9am shift", T), T);
    expect(d.spot).toEqual(draft().spot); expect(madeTitle(d, T)).toBe("Review 9am shift");
    d = withTitle(d, "Review 9am shift plan", T); expect(d.spot).toEqual(draft().spot); expect(madeTitle(d, T)).toBe("Review 9am shift plan");
  });
  it("put elsewhere by hand afterwards: where it was put counts, and the words that said the time before are gone", () => {
    const read = withTitle(draft(), "lunch with Ada friday 1pm", T); let d = withSpot(read, { ...read.spot, minute: 720 }, T);
    expect([d.title, madeTitle(d, T), readWords(d, T)]).toEqual(["lunch with Ada", "lunch with Ada", []]); d = withTitle(d, "lunch with Ada Blake", T); expect(d.spot).toEqual({ ...read.spot, minute: 720 });
    d = withForm(read, { ...formOfDraft(read, LON), endMinute: 870 }, LON, T); expect([d.title, d.spot.length]).toEqual(["lunch with Ada", 90]); expect(inputOf(d, LON, T).title).toBe("lunch with Ada");
  });
  it("only a change of time does that: a place leaves them, and so does the same time again", () => {
    const read = withTitle(draft(), "lunch 1pm", T), d = withForm(read, { ...formOfDraft(read, LON), location: "Room 2" }, LON, T); expect([d.title, readWords(d, T), inputOf(d, LON, T).title]).toEqual(["lunch 1pm", ["1pm"], "lunch"]);
    expect(withSpot(read, { ...read.spot }, T).title).toBe("lunch 1pm");
  });
  it("left as words, they stay whatever is done to the time", () => {
    const no = refuseWords(withTitle(draft(), "Review 9am shift", T), T); expect(withSpot(no, { ...no.spot, minute: 840 }, T).title).toBe("Review 9am shift");
  });
});
it("there's something in it: words, people, a place. A time alone isn't", () => {
  expect(draftSays(draft())).toBe(false); expect(draftSays(draft({ title: " " }))).toBe(false); expect(draftSays(draft({ title: "x" }))).toBe(true);
  expect(draftSays(withForm(draft(), { ...formOfDraft(draft(), LON), location: "Room 2" }, LON, T))).toBe(true); expect(draftSays(withForm(draft(), { ...formOfDraft(draft(), LON), minute: 630 }, LON, T))).toBe(false);
});

describe("one that changes its mind, or its place", () => {
  it("notes go with it, both ways, and a place is under a task's notes", () => {
    const d = withForm(draft({ title: "Van" }), { ...formOfDraft(draft(), LON), title: "Van", notes: "Tuesday", location: "Mill Lane" }, LON, T), t = withMakes(d, "task");
    expect(taskOf(t, T).description).toBe("Tuesday\n\nPlace: Mill Lane"); expect(formOfDraft(withMakes({ ...t, more: { ...t.more, notes: "Wednesday" } }, "event"), LON)).toMatchObject({ notes: "Wednesday", location: "Mill Lane" });
  });
  it("taken up somewhere else: without what isn't there, and only as what can be made there", () => {
    const d = draft({ makes: "task", title: "x", more: { projectId: "p1", assigneeId: "a1", notes: "n" } }), here = { projects: [{ id: "p2" }], people: [{ id: "a1" }], tasks: true, events: true };
    expect(draftHere(d, here).more).toEqual({ assigneeId: "a1", notes: "n" }); expect(draftHere(d, { ...here, tasks: false }).makes).toBe("event"); expect(draftHere(draft(), { ...here, events: false }).makes).toBe("task"); expect(draftHere(d, { ...here, projects: [{ id: "p1" }] }).more?.projectId).toBe("p1");
  });
});
