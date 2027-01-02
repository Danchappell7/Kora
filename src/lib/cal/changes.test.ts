import { describe, expect, it } from "vitest";
import type { ExternalEvent } from "../../data/types";
import { answering, asAsked, changing, movingTo, newEvent, removing, shownAs } from "./changes";
import type { Cal } from "./types";

const Z = "Europe/London";
const ev = (id: string, start: string, end: string, over: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title: "Plan", start, end, allDay: false, provider: "google", connectionId: "c", calendarId: "w", ...over });
const cal: Cal = { key: "d|t", connectionId: "d", calendarId: "t", name: "Team", color: "#2e9d6a", provider: "microsoft", accountEmail: "ada@people.example", primary: false, canWrite: true };

describe("what a change does to the events on the page", () => {
  it("one event: only what was changed", () => {
    const e = ev("a", "2027-07-05T08:00:00Z", "2027-07-05T09:00:00Z", { location: "Room 1", free: true, privacy: "private", ownColor: true, color: "#d50000", join: { url: "https://meet.google.com/abc", name: "Google Meet" } });
    expect(shownAs(e, { title: "New" })).toEqual({ ...e, title: "New" });
    expect(shownAs(e, { title: "", location: "", free: false, privacy: "default", color: null, meet: false })).toEqual({ id: "a", title: "(no title)", start: e.start, end: e.end, allDay: false, provider: "google", connectionId: "c", calendarId: "w" });
    expect(shownAs(e, { when: { day: "2027-07-05", endDay: "2027-07-07" } })).toMatchObject({ allDay: true, start: "2027-07-05", end: "2027-07-08" });
    expect(e.title).toBe("Plan");
  });
  it("guests chosen again keep their answers; the organiser stays; somebody new hasn't said", () => {
    const e = ev("a", "2027-07-05T08:00:00Z", "2027-07-05T09:00:00Z", { attendees: [{ email: "ada@people.example", name: "Ada", organizer: true }, { email: "sol@people.example", name: "Sol", rsvp: "yes", optional: true }, { email: "kit@people.example", name: "Kit" }] });
    expect(shownAs(e, { people: [{ email: "Sol@people.example" }, { email: "new@people.example", optional: true }] }).attendees).toEqual([
      { email: "ada@people.example", name: "Ada", organizer: true }, { email: "sol@people.example", name: "Sol", rsvp: "yes" }, { email: "new@people.example", name: "", rsvp: "asked", optional: true }]);
  });
  // (the clocks in London go back on 31 October 2027)
  const week = [ev("m0", "2027-10-20T08:00:00Z", "2027-10-20T09:00:00Z", { series: "S" }), ev("m1", "2027-10-27T08:00:00Z", "2027-10-27T09:00:00Z", { series: "S" }), ev("m2", "2027-11-03T09:00:00Z", "2027-11-03T10:00:00Z", { series: "S" }), ev("other", "2027-11-03T09:00:00Z", "2027-11-03T10:00:00Z")];
  const starts = (es: ExternalEvent[]) => es.map((e) => e.start.replace(".000Z", "Z"));
  const when = { start: "2027-10-28T10:30:00Z", end: "2027-10-28T12:00:00Z", tz: Z };   // (a day later, at half past eleven)
  it("a series moves by days and clock time, also over a change of the clocks", () => {
    expect(starts(changing(week[1], { when }, "all", Z)(week))).toEqual(["2027-10-21T10:30:00Z", "2027-10-28T10:30:00Z", "2027-11-04T11:30:00Z", "2027-11-03T09:00:00Z"]);
    expect(starts(changing(week[1], { when }, "following", Z)(week))).toEqual(["2027-10-20T08:00:00Z", "2027-10-28T10:30:00Z", "2027-11-04T11:30:00Z", "2027-11-03T09:00:00Z"]);
    expect(starts(changing(week[1], { when }, "this", Z)(week))).toEqual(["2027-10-20T08:00:00Z", "2027-10-28T10:30:00Z", "2027-11-03T09:00:00Z", "2027-11-03T09:00:00Z"]);
    const days = changing(week[1], { when: { day: "2027-10-26", endDay: "2027-10-27" } }, "all", Z)(week);
    expect(days.slice(0, 3).map((e) => [e.allDay, e.start, e.end])).toEqual([[true, "2027-10-19", "2027-10-21"], [true, "2027-10-26", "2027-10-28"], [true, "2027-11-02", "2027-11-04"]]);
  });
  it("…also where one of them goes to the other side of it", () => {
    const by5 = { start: "2027-10-25T08:00:00Z", end: "2027-10-25T09:00:00Z", tz: Z };
    expect(starts(changing(week[0], { when: by5 }, "all", Z)(week)).slice(0, 3)).toEqual(["2027-10-25T08:00:00Z", "2027-11-01T09:00:00Z", "2027-11-08T09:00:00Z"]);
  });
  it("one at a time of its own, moved with the others: they go as far as it did, over the change of the clocks too", () => {
    const at = (d: string, h: string) => `2027-${d}T${h}:00Z`, own = ev("m", at("10-28", "11:00"), at("10-28", "12:30"), { series: "r", moved: true }), all = [ev("p", at("10-20", "08:00"), at("10-20", "09:00"), { series: "r" }), own, ev("n", at("11-03", "09:00"), at("11-03", "10:00"), { series: "r" })];
    const out = changing(own, { when: { start: at("10-28", "11:30"), end: at("10-28", "13:30"), tz: Z } }, "all", Z)(all);   // (half an hour later, and half an hour longer)
    expect([out[0], out[2]].map((e) => [Date.parse(e.start), Date.parse(e.end)])).toEqual([[at("10-20", "08:30"), at("10-20", "10:00")], [at("11-03", "09:30"), at("11-03", "11:00")]].map((x) => x.map((t) => Date.parse(t))));
  });
  it("on several days a week, only the day that was moved goes to another, and all of them to the new time", () => {
    const tt = ["2027-07-06", "2027-07-08", "2027-07-13", "2027-07-15"].map((d) => ev(d, `${d}T08:00:00Z`, `${d}T09:00:00Z`, { series: "S" })), to = { start: "2027-07-09T09:00:00Z", end: "2027-07-09T10:00:00Z", tz: Z };
    expect(starts(changing(tt[1], { when: to }, "all", Z)(tt))).toEqual(["2027-07-06T09:00:00Z", "2027-07-09T09:00:00Z", "2027-07-13T09:00:00Z", "2027-07-16T09:00:00Z"]);
  });
  it("one, the ones after it too, or all are taken away", () => {
    const left = (w?: "this" | "following" | "all") => removing(week[1], w)(week).map((e) => e.id);
    expect([left(), left("following"), left("all")]).toEqual([["m0", "m2", "other"], ["m0", "other"], ["other"]]);
    expect(removing(week[3], "all")(week).map((e) => e.id)).toEqual(["m0", "m1", "m2"]);   // (one that doesn't repeat is only itself)
  });
  it("a series asked for once more goes to the time it was asked to, though the day it was asked with went to another by itself meanwhile, answered or still on its way", () => {
    const d = ev("m", "2027-07-05T10:00:00Z", "2027-07-05T10:30:00Z", { series: "S" }), to = { start: "2027-07-05T10:30:00Z", end: "2027-07-05T11:00:00Z", tz: Z }, own = { when: { start: "2027-07-05T10:45:00Z", end: "2027-07-05T11:15:00Z", tz: Z } };
    const [going] = changing(d, own, "this", Z)([d]); expect(going.moved).toBe(true); expect(asAsked(d, going, to, Z)).toEqual({ start: "2027-07-05T11:15:00.000Z", end: "2027-07-05T11:45:00.000Z", tz: Z });
    // (all of them went meanwhile: then it's simply there that they're to go, and so it is where nothing happened)
    const [all] = changing(d, own, "all", Z)([d]); expect(all.moved).toBeUndefined(); expect(asAsked(d, all, to, Z)).toBe(to); expect(asAsked(d, d, to, Z)).toBe(to);
    expect(changing(d, { title: "x" }, "this", Z)([d])[0].moved).toBeUndefined(); expect(changing({ ...d, series: undefined }, own, undefined, Z)([{ ...d, series: undefined }])[0].moved).toBeUndefined();
  });
  it("your answer is yours and in the list of guests", () => {
    const e = ev("a", "2027-07-05T08:00:00Z", "2027-07-05T09:00:00Z", { mine: "no", attendees: [{ email: "ada@people.example", name: "", organizer: true }, { email: "me@people.example", name: "", self: true, rsvp: "no", declined: true }] });
    expect(answering(e, "yes")([e])[0]).toMatchObject({ mine: "yes", attendees: [{ email: "ada@people.example" }, { self: true, rsvp: "yes" }] });
    expect(answering(e, "yes")([e])[0].attendees![1].declined).toBeUndefined();
    expect(answering(e, "no")([e])[0].attendees![1].declined).toBe(true);
  });
  it("into another calendar it takes its colour, unless it has one of its own", () => {
    expect(movingTo(week[3], cal)(week)[3]).toMatchObject({ connectionId: "d", calendarId: "t", calendarName: "Team", color: "#2e9d6a", provider: "microsoft" });
    expect(movingTo({ ...week[3], ownColor: true, color: "#d50000" }, cal)([{ ...week[3], ownColor: true, color: "#d50000" }])[0].color).toBe("#d50000");
    expect(newEvent("n", cal, { title: "Lunch", when: { day: "2027-07-05", endDay: "2027-07-05" } })).toMatchObject({ id: "n", title: "Lunch", start: "2027-07-05", end: "2027-07-06", allDay: true, color: "#2e9d6a", canEdit: true });
  });
});
