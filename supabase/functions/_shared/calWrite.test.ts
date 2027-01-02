// @vitest-environment node
/* Adding, changing, answering and taking away events: what Google and Outlook are sent, field by field (as in their public references),
   against a pretend one of each that keeps what it's given. */
import { beforeEach, describe, expect, it } from "vitest";
import type { Account } from "./calAccounts.ts";
import { answerRaw, busyTimes, changeEvent, createEvent, moveRaw, readRaw, removeEvent, WriteError, type EventInput } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";

type Call = { method: string; path: string; q: Record<string, string>; headers: Record<string, string>; body: Raw };
let calls: Call[], events: Map<string, Raw>, refuse: ((c: Call) => Response | "lost" | null) | null;
const G: Account = { connectionId: "c1", userId: "u1", provider: "google", email: "ada@people.example", token: "tok-g", writes: true };
const M: Account = { ...G, connectionId: "c2", provider: "microsoft", token: "tok-m" };
const merge = (a: Raw, b: Raw): Raw => { const out: Raw = { ...a }; for (const [k, v] of Object.entries(b)) { if (v === null) delete out[k]; else out[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(out[k] ?? {}, v) : v; } return out; };
const bad = (status: number, why: string) => Response.json({ error: { code: why, message: why, errors: [{ reason: why }] } }, { status });
let n = 0;
/** Both of them: an address, a method and a body in; what they'd answer out. */
const provider = (async (url: string | URL, init: RequestInit = {}) => {
  const u = new URL(String(url)), c: Call = { method: init.method ?? "GET", path: decodeURIComponent(u.pathname), q: Object.fromEntries(u.searchParams), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : {} };
  calls.push(c);
  const no = refuse?.(c); if (no === "lost") throw new TypeError("network"); if (no) return no;
  const google = u.hostname === "www.googleapis.com", m = /\/events(?:\/([^/]+))?(?:\/(\w+))?$/.exec(c.path), id = m?.[1], what = m?.[2];
  const tag = () => (google ? { etag: `"${++n}"` } : { "@odata.etag": `W/"${++n}"` });
  if (c.q.$expand) return Response.json({ ...events.get(id!), cancelledOccurrences: [], exceptionOccurrences: [] });
  const give = (e: Raw) => { const out = { ...e }; if (!google) { for (const k of ["start", "end"]) out[k] = e[k]; } return Response.json(out); };
  if (c.path.endsWith("/freeBusy")) return Response.json({ calendars: Object.fromEntries(c.body.items.map(({ id }: Raw) => [id, id.startsWith("hidden") ? { errors: [{ reason: "notFound" }], busy: [] } : { busy: [{ start: c.body.timeMin, end: new Date(Date.parse(c.body.timeMin) + 3_600_000).toISOString() }] }])) });
  if (c.path.endsWith("/me/calendar") || /\/calendars\/[^/]+$/.test(c.path)) return Response.json({ allowedOnlineMeetingProviders: ["teamsForBusiness"], defaultOnlineMeetingProvider: "unknown" });
  if (c.method === "POST" && !id) { const e = { id: `new${++n}`, isOrganizer: true, organizer: { self: true, email: "ada@people.example" }, htmlLink: "https://www.google.com/calendar/event?eid=9", ...c.body, ...tag() }; events.set(e.id, e); return give(e); }
  const e = events.get(id ?? ""); if (!e) return bad(404, "notFound");
  if (what === "instances") return Response.json({ [google ? "items" : "value"]: [{ ...e, id: `${id}_x`, recurrence: undefined, [google ? "recurringEventId" : "seriesMasterId"]: id }] });
  if (what === "move") { const moved = { ...e, movedTo: c.q.destination, ...tag() }; events.set(id!, moved); return give(moved); }
  if (what) return new Response(null, { status: 202 });
  if (c.method === "DELETE") { events.delete(id!); return new Response(null, { status: 204 }); }
  if (c.method === "PATCH") {
    if (google && c.headers["If-Match"] && c.headers["If-Match"] !== e.etag) return bad(412, "conditionNotMet");
    const now = { ...merge(e, c.body), ...tag() }; events.set(id!, now); return give(now);
  }
  return give(e);
}) as typeof fetch;
const how = { fetch: provider };
const sent = (method: string) => calls.filter((c) => c.method === method), last = (method: string) => sent(method)[sent(method).length - 1];
const why = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(WriteError); return `${(e as WriteError).reason}: ${(e as Error).message}`; } return "fine"; };
beforeEach(() => { calls = []; events = new Map(); refuse = null; n = 0; });

const when = { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "Europe/London" };
const full: EventInput = { title: "Plan", when, location: "Room 2", description: "<b>Agenda</b>", people: [{ email: "kit@gantry.example", name: "Kit" }, { email: "sol@gantry.example", optional: true }], free: false, privacy: "private", reminders: [10], meet: true };

describe("a new event in Google", () => {
  it("field by field", async () => {
    await createEvent(G, "team@group.calendar.google.com", { ...full, color: "#d50000", reminders: [10, 60] }, { ...how, tell: true });
    const c = last("POST");
    expect(c.path).toBe("/calendar/v3/calendars/team@group.calendar.google.com/events");
    expect(c.q).toEqual({ sendUpdates: "all", conferenceDataVersion: "1" });
    expect(c.headers).toEqual({ Authorization: "Bearer tok-g", "Content-Type": "application/json" });
    expect(c.body.id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(c.body.conferenceData.createRequest.requestId).toBeTruthy();
    const { id: _id, conferenceData: meet, ...rest } = c.body;
    expect(meet.createRequest.conferenceSolutionKey).toEqual({ type: "hangoutsMeet" });
    expect(rest).toEqual({
      summary: "Plan", location: "Room 2", description: "<b>Agenda</b>", transparency: "opaque", visibility: "private", colorId: "11",
      start: { dateTime: "2027-07-05T08:00:00.000Z", timeZone: "Europe/London" }, end: { dateTime: "2027-07-05T08:30:00.000Z", timeZone: "Europe/London" },
      attendees: [{ email: "kit@gantry.example", displayName: "Kit" }, { email: "sol@gantry.example", optional: true }],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 60 }] },
    });
  });
  it("whole days end on the day after the last; nobody is told unless that was said", async () => {
    const w = await createEvent(G, "primary", { title: "Away", when: { day: "2027-07-05", endDay: "2027-07-07" } }, how);
    expect(last("POST").body).toMatchObject({ start: { date: "2027-07-05" }, end: { date: "2027-07-08" } });
    expect(last("POST").q).toEqual({ sendUpdates: "none" });
    expect(w).toMatchObject({ allDay: true, start: "2027-07-05", end: "2027-07-08", link: "https://www.google.com/calendar/event?eid=9" });
  });
  it("one that repeats starts on a day it repeats on, and its first one comes back", async () => {
    const w = await createEvent(G, "primary", { title: "Weekly", when, repeat: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20270901" }, how);
    expect(last("POST").body).toMatchObject({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270901T225959Z"], start: { dateTime: "2027-07-07T08:00:00.000Z", timeZone: "Europe/London" } });
    expect(calls[1].path).toMatch(/\/instances$/);
    expect(w.series).toBe(calls[0].body.id);
  });
  it("focus time and time away, in the main calendar only, and never answering for anybody", async () => {
    await createEvent(G, "primary", { title: "Focus", when, kind: "focus" }, how);
    expect(last("POST").body).toMatchObject({ eventType: "focusTime", transparency: "opaque", focusTimeProperties: { autoDeclineMode: "declineNone" } });
    await createEvent(G, "ada@people.example", { title: "Away", when, kind: "away" }, how);
    expect(last("POST").body).toMatchObject({ eventType: "outOfOffice", outOfOfficeProperties: { autoDeclineMode: "declineNone" } });
    expect(await why(createEvent(G, "team@g", { title: "Focus", when, kind: "focus" }, how))).toMatch(/^wrong: .*main calendar/);
  });
  it("an answer lost on the way doesn't make two", async () => {
    let once = true;
    refuse = (c) => { if (c.method !== "POST" || !once) return null; once = false; return "lost"; };
    await createEvent(G, "primary", { title: "Plan", when }, how);
    expect(sent("POST").map((c) => c.body.id)).toEqual([last("POST").body.id, last("POST").body.id]);
    refuse = (c) => (c.method === "POST" ? "lost" : null);
    expect(await why(createEvent(G, "primary", { title: "Plan", when }, how))).toMatch(/^unavailable: .*it wasn't done/);   // (looked up, and not there)
    refuse = () => "lost"; expect(await why(createEvent(G, "primary", { title: "Plan", when }, how))).toMatch(/^unavailable: .*may be in your calendar already/);
  });
  it("an account that only reads isn't even tried, nor an event that can't be", async () => {
    expect(await why(createEvent({ ...G, writes: false }, "primary", full, how))).toMatch(/^reconnect: Kanbo may only read/);
    expect(await why(createEvent(G, "primary", { title: "x", when: { ...when, end: when.start } }, how))).toMatch(/^wrong/);
    expect(calls).toEqual([]);
  });
});

const guest = (over: Raw) => ({ email: "kit@gantry.example", responseStatus: "accepted", ...over });
const gEvent = (over: Raw = {}): Raw => ({ id: "ev", etag: '"a"', status: "confirmed", summary: "Plan", organizer: { self: true, email: "ada@people.example" }, start: { dateTime: "2027-07-05T09:00:00+01:00", timeZone: "Europe/London" }, end: { dateTime: "2027-07-05T09:30:00+01:00", timeZone: "Europe/London" }, ...over });
describe("a change in Google", () => {
  it("only what changed, and only if nobody else changed it", async () => {
    events.set("ev", gEvent());
    await changeEvent(G, "primary", "ev", { title: "Planning" }, { ...how, etag: '"a"', tell: true });
    expect(last("PATCH")).toMatchObject({ path: "/calendar/v3/calendars/primary/events/ev", q: { sendUpdates: "all" }, body: { summary: "Planning" }, headers: { "If-Match": '"a"' } });
    expect(Object.keys(last("PATCH").body)).toEqual(["summary"]);
    expect(await why(changeEvent(G, "primary", "ev", { title: "Mine" }, { ...how, etag: '"a"' }))).toMatch(/^changed: Somebody changed/);
    expect(sent("PATCH")).toHaveLength(1);
    // …nor in the blink between reading it and writing it
    refuse = (c) => (c.method === "PATCH" ? bad(412, "conditionNotMet") : null);
    expect(await why(changeEvent(G, "primary", "ev", { title: "Mine" }, how))).toMatch(/^changed/);
  });
  it("hours to whole days and back: the other way of saying it is taken away", async () => {
    events.set("ev", gEvent());
    await changeEvent(G, "primary", "ev", { when: { day: "2027-07-06", endDay: "2027-07-06" } }, how);
    expect(last("PATCH").body).toEqual({ start: { date: "2027-07-06", dateTime: null, timeZone: null }, end: { date: "2027-07-07", dateTime: null, timeZone: null } });
    await changeEvent(G, "primary", "ev", { when }, how);
    expect(last("PATCH").body.start).toEqual({ dateTime: "2027-07-05T08:00:00.000Z", timeZone: "Europe/London", date: null });
  });
  it("guests keep their answers; a room, you and whoever made it stay", async () => {
    events.set("ev", gEvent({ attendees: [{ email: "ada@people.example", self: true, organizer: true, responseStatus: "accepted" }, guest({ optional: true, comment: "ok" }), guest({ email: "sol@gantry.example" }), { email: "room@resource.calendar.google.com", resource: true }], reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }] } }));
    await changeEvent(G, "primary", "ev", { people: [{ email: "kit@gantry.example" }, { email: "new@gantry.example", name: "New" }], reminders: [60, 5] }, how);
    expect(last("PATCH").body).toEqual({
      attendees: [{ email: "ada@people.example", self: true, organizer: true, responseStatus: "accepted" }, { email: "room@resource.calendar.google.com", resource: true }, { email: "kit@gantry.example", responseStatus: "accepted", comment: "ok" }, { email: "new@gantry.example", displayName: "New" }],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }, { method: "email", minutes: 60 }] },
    });
  });
  it("with more guests than Kanbo shows, none can be dropped by accident", async () => {
    events.set("ev", gEvent({ attendees: Array.from({ length: 51 }, (_, i) => guest({ email: `p${i}@gantry.example` })) }));
    expect(await why(changeEvent(G, "primary", "ev", { people: [{ email: "p0@gantry.example" }] }, how))).toMatch(/^no: This has more than 50 people in it/);
    expect(await why(changeEvent(G, "primary", "ev", { title: "fine" }, how))).toBe("fine");
  });
  it("a call is added, and taken off", async () => {
    events.set("ev", gEvent());
    await changeEvent(G, "primary", "ev", { meet: true }, how);
    expect(last("PATCH")).toMatchObject({ q: { conferenceDataVersion: "1" }, body: { conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } } } });
    events.set("ev", gEvent({ hangoutLink: "https://meet.google.com/abc" }));
    await changeEvent(G, "primary", "ev", { meet: false }, how);
    expect(last("PATCH")).toMatchObject({ q: { conferenceDataVersion: "1" }, body: { conferenceData: null } });
  });
  it("what Google says no to is said in words", async () => {
    events.set("ev", gEvent());
    refuse = (c) => (c.method === "PATCH" ? bad(403, "forbiddenForNonOrganizer") : null);
    expect(await why(changeEvent(G, "primary", "ev", { title: "x" }, how))).toBe("no: Only whoever made this event can change that.");
    refuse = () => bad(401, "authError");
    expect(await why(changeEvent(G, "primary", "ev", { title: "x" }, how))).toMatch(/^reconnect/);
    refuse = () => bad(403, "insufficientPermissions");
    expect(await why(changeEvent(G, "primary", "ev", { title: "x" }, how))).toMatch(/^reconnect: Kanbo may only read/);
    refuse = null;
    expect(await why(changeEvent(G, "primary", "nope", { title: "x" }, how))).toMatch(/^gone/);
    events.set("ev", gEvent({ status: "cancelled" }));
    expect(await why(changeEvent(G, "primary", "ev", { title: "x" }, how))).toMatch(/^gone/);
  });
});

describe("a series in Google", () => {
  const series = (over: Raw = {}) => gEvent({ id: "S", etag: '"s"', start: { dateTime: "2027-06-28T09:00:00+01:00", timeZone: "Europe/London" }, end: { dateTime: "2027-06-28T09:30:00+01:00", timeZone: "Europe/London" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10", "EXDATE;TZID=Europe/London:20270705T090000,20270726T090000"], attendees: [{ email: "ada@people.example", self: true, organizer: true, responseStatus: "accepted" }, guest({})], hangoutLink: "https://meet.google.com/abc", conferenceData: { conferenceId: "abc" }, colorId: "3", ...over });
  const one = (over: Raw = {}) => gEvent({ id: "S_1", etag: '"1"', recurringEventId: "S", originalStartTime: { dateTime: "2027-07-12T09:00:00+01:00" }, start: { dateTime: "2027-07-12T09:00:00+01:00", timeZone: "Europe/London" }, end: { dateTime: "2027-07-12T09:30:00+01:00", timeZone: "Europe/London" }, ...over });
  const tuesday = { start: "2027-07-13T09:00:00Z", end: "2027-07-13T10:00:00Z", tz: "Europe/London" };
  beforeEach(() => { events.set("S", series()); events.set("S_1", one()); });
  it("this one: the one, and not how it repeats", async () => {
    await changeEvent(G, "primary", "S_1", { when: tuesday }, how);
    expect(last("PATCH").path).toMatch(/S_1$/);
    expect(await why(changeEvent(G, "primary", "S_1", { repeat: null }, how))).toMatch(/^wrong: How it repeats/);
  });
  it("all of them: the series goes to the new day and hours, with the days that were taken out", async () => {
    await changeEvent(G, "primary", "S_1", { when: tuesday }, { ...how, which: "all" });
    expect(last("PATCH")).toMatchObject({ path: "/calendar/v3/calendars/primary/events/S", headers: { "If-Match": '"s"' } });
    expect(last("PATCH").body).toEqual({
      start: { dateTime: "2027-06-29T09:00:00.000Z", timeZone: "Europe/London", date: null }, end: { dateTime: "2027-06-29T10:00:00.000Z", timeZone: "Europe/London", date: null },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10", "EXDATE;TZID=Europe/London:20270706T100000,20270727T100000"] });
    await changeEvent(G, "primary", "S_1", { title: "Standup" }, { ...how, which: "all" });
    expect(last("PATCH").body).toEqual({ summary: "Standup" });
  });
  it("keeps its hours when the clocks change between its first one and this", async () => {
    events.set("S", series({ start: { dateTime: "2027-01-04T09:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2027-01-04T09:30:00Z", timeZone: "Europe/London" }, recurrence: ["RRULE:FREQ=WEEKLY"] }));
    await changeEvent(G, "primary", "S_1", { when: { start: "2027-07-12T09:00:00Z", end: "2027-07-12T09:30:00Z", tz: "Europe/London" } }, { ...how, which: "all" });
    expect(last("PATCH").body.start.dateTime).toBe("2027-01-04T10:00:00.000Z");   // (ten in the morning, in January)
  });
  it("another way of repeating; or not any more, and then it's this one that stays", async () => {
    await changeEvent(G, "primary", "S_1", { repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO" }, { ...how, which: "all" });
    expect(last("PATCH").body).toMatchObject({ recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", expect.stringContaining("EXDATE")], start: { dateTime: "2027-06-28T08:00:00.000Z" } });
    events.set("S", series());
    await changeEvent(G, "primary", "S_1", { repeat: null }, { ...how, which: "all" });
    expect(last("PATCH").body).toMatchObject({ recurrence: [], start: { dateTime: "2027-07-12T08:00:00.000Z" } });
  });
  it("this and the ones after: the old one ends the day before, the rest is a series of its own", async () => {
    await changeEvent(G, "primary", "S_1", { when: tuesday, title: "Later" }, { ...how, which: "following", tell: true });
    const [cut] = sent("PATCH"), made = last("POST");
    expect(cut).toMatchObject({ path: "/calendar/v3/calendars/primary/events/S", q: { sendUpdates: "externalOnly" }, headers: { "If-Match": '"s"' }, body: { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270711T225959Z", "EXDATE;TZID=Europe/London:20270705T090000"] } });
    expect(made.q).toEqual({ sendUpdates: "all", conferenceDataVersion: "1" });
    const { id: _id, ...body } = made.body;
    expect(body).toEqual({
      summary: "Later", colorId: "3", conferenceData: { conferenceId: "abc" },
      start: { dateTime: "2027-07-13T09:00:00.000Z", timeZone: "Europe/London" }, end: { dateTime: "2027-07-13T10:00:00.000Z", timeZone: "Europe/London" },
      attendees: [{ email: "ada@people.example", responseStatus: "accepted" }, { email: "kit@gantry.example", responseStatus: "needsAction" }],   // (a new time: they're asked again)
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8", "EXDATE;TZID=Europe/London:20270727T100000"],
    });
  });
  it("…and is put back when the rest can't be made", async () => {
    refuse = (c) => (c.method === "POST" ? bad(403, "forbidden") : null);
    expect(await why(changeEvent(G, "primary", "S_1", { title: "Later" }, { ...how, which: "following" }))).toMatch(/^no/);
    expect(events.get("S")!.recurrence).toEqual(series().recurrence);
  });
  it("from its first one on, that's all of them", async () => {
    events.set("S_1", one({ originalStartTime: { dateTime: "2027-06-28T09:00:00+01:00" } }));
    await changeEvent(G, "primary", "S_1", { title: "All" }, { ...how, which: "following" });
    expect(sent("POST")).toEqual([]); expect(last("PATCH")).toMatchObject({ path: "/calendar/v3/calendars/primary/events/S", body: { summary: "All" } });
  });
  it("a rule Kanbo can't work with is left word for word, and never guessed at", async () => {
    events.set("S", series({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9"] }));
    await changeEvent(G, "primary", "S_1", { when: { start: "2027-07-12T09:00:00Z", end: "2027-07-12T09:30:00Z", tz: "Europe/London" } }, { ...how, which: "all" });
    expect(last("PATCH").body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9"]);
    expect(await why(changeEvent(G, "primary", "S_1", { when: tuesday }, { ...how, which: "all" }))).toMatch(/^no: This repeats in a way/);
    expect(await why(changeEvent(G, "primary", "S_1", { title: "x" }, { ...how, which: "following" }))).toMatch(/^no: This repeats in a way/);
  });
  it("taken away: one, from one on, or all", async () => {
    await removeEvent(G, "primary", "S_1", { ...how, which: "this", etag: '"1"', tell: true });
    expect(last("DELETE")).toMatchObject({ path: "/calendar/v3/calendars/primary/events/S_1", q: { sendUpdates: "all" }, headers: { "If-Match": '"1"' } });
    events.set("S_1", one());
    await removeEvent(G, "primary", "S_1", { ...how, which: "following" });
    expect(last("PATCH").body.recurrence[0]).toBe("RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270711T225959Z"); expect(sent("DELETE")).toHaveLength(1);
    await removeEvent(G, "primary", "S_1", { ...how, which: "all" });
    expect(last("DELETE").path).toMatch(/\/S$/);
    expect(await why(removeEvent(G, "primary", "S", how))).toBe("fine");   // (gone already)
  });
  it("how it repeats is asked of the series", async () => expect(await readRaw(G, "primary", "S_1", how)).toMatchObject({ repeat: "FREQ=WEEKLY;BYDAY=MO;COUNT=10", event: { id: "S_1" } }));
});

describe("an answer", () => {
  it("in Google only your own line is sent: everyone else's is untouched", async () => {
    events.set("ev", gEvent({ organizer: { email: "kit@gantry.example" }, attendees: [{ email: "ada@people.example", self: true, responseStatus: "needsAction" }, guest({})] }));
    await answerRaw(G, "primary", "ev", "maybe", { ...how, note: "Trains", tell: true });
    expect(last("PATCH")).toMatchObject({ q: { sendUpdates: "all" }, body: { attendeesOmitted: true, attendees: [{ email: "ada@people.example", responseStatus: "tentative", comment: "Trains" }] } });
    events.set("ev", gEvent());
    expect(await why(answerRaw(G, "primary", "ev", "yes", how))).toMatch(/^no/);
  });
  it("in Outlook it's a word of its own, and the organiser hears unless you say so", async () => {
    events.set("ev", { id: "ev", isOrganizer: false, seriesMasterId: "S" }); events.set("S", { id: "S", isOrganizer: false, attendees: [{ type: "required", emailAddress: { address: M.email } }] });
    await answerRaw(M, "primary", "ev", "no", { ...how, note: "Away", tell: true });
    expect(last("POST")).toMatchObject({ path: "/v1.0/me/events/ev/decline", body: { comment: "Away", sendResponse: true } });
    await answerRaw(M, "cal2", "ev", "maybe", { ...how, which: "all", tell: false });
    expect(last("POST")).toMatchObject({ path: "/v1.0/me/calendars/cal2/events/S/tentativelyAccept", body: { comment: "", sendResponse: false } });
    await answerRaw(M, "primary", "ev", "yes", how); expect(last("POST").path).toBe("/v1.0/me/events/ev/accept");
  });
  it("to all of a series from a day that had one of its own: that day says the same then, and it's told once more only where it has to be", async () => {
    const line = (responseStatus: string) => ({ organizer: { email: "kit@gantry.example" }, attendees: [{ email: "ada@people.example", self: true, responseStatus }, guest({})] }), ids = (m: string) => sent(m).map((c) => c.path.replace(/^.*\/events\//, "")), all = { ...how, which: "all" as const, tell: true };
    const go = async (own: string) => { calls = []; events.set("S", gEvent({ id: "S", recurrence: ["RRULE:FREQ=DAILY"], ...line("needsAction") })); events.set("S_1", gEvent({ id: "S_1", recurringEventId: "S", ...line(own) })); expect((await answerRaw(G, "primary", "S_1", "yes", all)).id).toBe("S"); return ids("PATCH"); };
    expect(await go("declined")).toEqual(["S", "S_1"]); expect(last("PATCH").body.attendees).toEqual([{ email: "ada@people.example", responseStatus: "accepted" }]); expect(await go("needsAction")).toEqual(["S"]);
    // (it went along by itself)
    refuse = (c) => { if (c.method === "PATCH" && c.path.endsWith("/S")) events.set("S_1", gEvent({ id: "S_1", recurringEventId: "S", ...line("accepted") })); return null; }; expect(await go("declined")).toEqual(["S"]);
    // (and where that can't be seen, or said, the answer to the others stands)
    let asked = 0; refuse = (c) => (c.path.endsWith("/S_1") && ++asked > 1 ? bad(503, "busy") : null); expect(await go("declined")).toEqual(["S"]); refuse = null;
    const o = async (own: string) => { calls = []; events.set("S", { id: "S", isOrganizer: false, responseStatus: { response: "notResponded" } }); events.set("ev", { id: "ev", isOrganizer: false, seriesMasterId: "S", responseStatus: { response: own } }); await answerRaw(M, "primary", "ev", "yes", all); return ids("POST"); };
    expect(await o("declined")).toEqual(["S/accept", "ev/accept"]); expect(await o("notResponded")).toEqual(["S/accept"]);
  });
});

const mEvent = (over: Raw = {}): Raw => ({ id: "ev", "@odata.etag": 'W/"a"', subject: "Plan", isOrganizer: true, isAllDay: false, type: "singleInstance", start: { dateTime: "2027-07-05T08:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-07-05T08:30:00.0000000", timeZone: "UTC" }, originalStartTimeZone: "GMT Standard Time", attendees: [], body: { contentType: "html", content: "<html><body><p>Notes</p></body></html>" }, location: { displayName: "Room 2" }, showAs: "busy", sensitivity: "normal", isReminderOn: true, reminderMinutesBeforeStart: 15, ...over });
describe("Outlook", () => {
  it("a new event, field by field", async () => {
    await createEvent(M, "cal2", { ...full, when: { ...when, tz: "Europe/Madrid" } }, how);
    const c = last("POST");
    expect(calls[0]).toMatchObject({ path: "/v1.0/me/calendars/cal2", q: { $select: "allowedOnlineMeetingProviders,defaultOnlineMeetingProvider" } });
    expect(c).toMatchObject({ path: "/v1.0/me/calendars/cal2/events", headers: { Authorization: "Bearer tok-m", Prefer: 'outlook.timezone="UTC"' } });
    const { transactionId, ...body } = c.body;
    expect(transactionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toEqual({
      subject: "Plan", location: { displayName: "Room 2" }, body: { contentType: "html", content: "<b>Agenda</b>" }, showAs: "busy", sensitivity: "private", isReminderOn: true, reminderMinutesBeforeStart: 10,
      isAllDay: false, start: { dateTime: "2027-07-05T10:00:00", timeZone: "Europe/Berlin" }, end: { dateTime: "2027-07-05T10:30:00", timeZone: "Europe/Berlin" },
      attendees: [{ type: "required", emailAddress: { address: "kit@gantry.example", name: "Kit" } }, { type: "optional", emailAddress: { address: "sol@gantry.example" } }],
      isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness",
    });
    await createEvent(M, "primary", { title: "Off", when, kind: "away" }, how); expect(last("POST").body.showAs).toBe("oof");
  });
  it("whole days, and one that repeats", async () => {
    await createEvent(M, "primary", { title: "Away", when: { day: "2027-07-05", endDay: "2027-07-06" }, repeat: "FREQ=YEARLY", description: "a\nb" }, how);
    expect(sent("POST")[0]).toMatchObject({ path: "/v1.0/me/events", body: { isAllDay: true, start: { dateTime: "2027-07-05T00:00:00", timeZone: "UTC" }, end: { dateTime: "2027-07-07T00:00:00", timeZone: "UTC" }, body: { contentType: "text", content: "a\nb" },
      recurrence: { pattern: { type: "absoluteYearly", interval: 1, dayOfMonth: 5, month: 7 }, range: { type: "noEnd", startDate: "2027-07-05" } } } });
  });
  it("says what it can't do, before anything is sent", async () => {
    for (const [e, re] of [[{ color: "#ff0000" }, /no colours/], [{ reminders: [5, 10] }, /one reminder/], [{ repeat: "FREQ=MONTHLY;BYMONTHDAY=1,15" }, /can't make an event repeat/], [{ when: { ...when, tz: "Pacific/Chatham" }, repeat: "FREQ=DAILY" }, /time zone/]] as const) expect(await why(createEvent(M, "primary", { ...full, meet: false, ...e } as EventInput, how))).toMatch(re);
    expect(calls).toEqual([]);
    refuse = (c) => (c.method === "GET" ? Response.json({ allowedOnlineMeetingProviders: [], defaultOnlineMeetingProvider: "unknown" }) : null);
    expect(await why(createEvent(M, "primary", full, how))).toMatch(/can't make a video call/); expect(sent("POST")).toEqual([]);
  });
  it("the same word twice when an answer was lost", async () => {
    let once = true;
    refuse = (c) => { if (c.method !== "POST" || !once) return null; once = false; return "lost"; };
    await createEvent(M, "primary", { title: "Plan", when }, how);
    expect(new Set(sent("POST").map((c) => c.body.transactionId)).size).toBe(1); expect(sent("POST")).toHaveLength(2);
  });
  it("a change is compared first: Outlook wouldn't say", async () => {
    events.set("ev", mEvent());
    expect(await why(changeEvent(M, "primary", "ev", { title: "x" }, { ...how, etag: 'W/"old"' }))).toMatch(/^changed/); expect(sent("PATCH")).toEqual([]);
    await changeEvent(M, "primary", "ev", { title: "x", privacy: "default", free: true, when }, { ...how, etag: 'W/"a"' });
    expect(last("PATCH")).toMatchObject({ path: "/v1.0/me/events/ev" });
    expect(last("PATCH").body).toEqual({ subject: "x", sensitivity: "normal", showAs: "free", isAllDay: false, start: { dateTime: "2027-07-05T09:00:00", timeZone: "Europe/London" }, end: { dateTime: "2027-07-05T09:30:00", timeZone: "Europe/London" } });
  });
  it("new notes don't take a meeting's call away", async () => {
    const call = "<div>________________________________________________________________________________</div><a href=\"https://teams.microsoft.com/l/1\">Join</a></body></html>";
    events.set("ev", mEvent({ isOnlineMeeting: true, body: { contentType: "html", content: `<html><body><p>Old</p>${call}` } }));
    await changeEvent(M, "primary", "ev", { description: "a < b\nnew" }, how);
    expect(last("PATCH").body).toEqual({ body: { contentType: "html", content: `<html><body><div>a &lt; b<br>new</div>${call}` } });
    events.set("ev", mEvent({ isOnlineMeeting: true }));
    expect(await why(changeEvent(M, "primary", "ev", { description: "new" }, how))).toMatch(/^no: Outlook keeps this meeting's call/);
    expect(await why(changeEvent(M, "primary", "ev", { meet: false }, how))).toMatch(/can't take a video call off/);
  });
  const series = () => mEvent({ id: "S", type: "seriesMaster", "@odata.etag": 'W/"s"', start: { dateTime: "2027-06-28T08:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-06-28T08:30:00.0000000", timeZone: "UTC" }, attendees: [{ type: "required", status: { response: "accepted" }, emailAddress: { address: "kit@gantry.example", name: "Kit" } }], recurrence: { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"], firstDayOfWeek: "monday", month: 0, dayOfMonth: 0, index: "first" }, range: { type: "noEnd", startDate: "2027-06-28", endDate: "0001-01-01", recurrenceTimeZone: "GMT Standard Time", numberOfOccurrences: 0 } } });
  const one = () => mEvent({ id: "S1", type: "occurrence", seriesMasterId: "S", "@odata.etag": 'W/"1"', start: { dateTime: "2027-07-12T08:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-07-12T08:30:00.0000000", timeZone: "UTC" } });
  it("all of a series, and from one on", async () => {
    events.set("S", series()); events.set("S1", one());
    await changeEvent(M, "primary", "S1", { when: { start: "2027-07-13T09:00:00Z", end: "2027-07-13T09:30:00Z", tz: "Europe/London" } }, { ...how, which: "all" });
    expect(last("PATCH")).toMatchObject({ path: "/v1.0/me/events/S", body: { start: { dateTime: "2027-06-29T10:00:00", timeZone: "Europe/London" }, recurrence: { pattern: { type: "weekly", interval: 1, daysOfWeek: ["tuesday"], firstDayOfWeek: "monday" }, range: { type: "noEnd", startDate: "2027-06-29" } } } });
    events.set("S", series());
    await changeEvent(M, "primary", "S1", { title: "Later" }, { ...how, which: "following" });
    expect(last("PATCH").body.recurrence.range).toEqual({ type: "endDate", startDate: "2027-06-28", endDate: "2027-07-11" });
    const { transactionId: _t, ...body } = last("POST").body;
    expect(body).toEqual({
      subject: "Later", location: { displayName: "Room 2" }, showAs: "busy", sensitivity: "normal", isReminderOn: true, reminderMinutesBeforeStart: 15, body: { contentType: "html", content: "<html><body><p>Notes</p></body></html>" },
      isAllDay: false, start: { dateTime: "2027-07-12T09:00:00", timeZone: "Europe/London" }, end: { dateTime: "2027-07-12T09:30:00", timeZone: "Europe/London" },
      recurrence: { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"], firstDayOfWeek: "monday" }, range: { type: "noEnd", startDate: "2027-07-12" } }, attendees: [{ type: "required", emailAddress: { address: "kit@gantry.example", name: "Kit" } }],
    });
    events.set("S", series()); refuse = (c) => (c.method === "POST" ? bad(403, "ErrorAccessDenied") : null);
    expect(await why(changeEvent(M, "primary", "S1", { title: "Later" }, { ...how, which: "following" }))).toMatch(/^no/);
    expect(events.get("S")!.recurrence.range.type).toBe("noEnd");
    expect(await readRaw(M, "primary", "S1", how)).toMatchObject({ repeat: "FREQ=WEEKLY;WKST=MO;BYDAY=MO" });
  });
  it("taken away with a word to the guests, if there is one to say and somebody to hear it", async () => {
    events.set("S", series()); events.set("S1", one());
    await removeEvent(M, "primary", "S1", { ...how, which: "all", note: "Not this year" });
    expect(last("POST")).toMatchObject({ path: "/v1.0/me/events/S/cancel", body: { comment: "Not this year" } });
    events.set("ev", mEvent()); await removeEvent(M, "primary", "ev", { ...how, note: "x" });
    expect(last("DELETE").path).toBe("/v1.0/me/events/ev");
    events.set("S1", one()); await removeEvent(M, "primary", "S1", { ...how, which: "following" });
    expect(last("PATCH").body).toEqual({ recurrence: { pattern: expect.anything(), range: { type: "endDate", startDate: "2027-06-28", endDate: "2027-07-11" } } });
  });
});

describe("to another calendar", () => {
  it("of the same Google account: moved", async () => {
    events.set("ev", gEvent());
    await moveRaw(G, "primary", "ev", { account: G, calendarId: "team@g" }, { ...how, tell: true });
    expect(last("POST")).toMatchObject({ path: "/calendar/v3/calendars/primary/events/ev/move", q: { destination: "team@g", sendUpdates: "all" } });
    expect(await why(moveRaw(G, "primary", "ev", { account: G, calendarId: "primary" }, how))).toMatch(/already in that calendar/);
  });
  it("of another account: made there, then taken away here", async () => {
    events.set("ev", gEvent({ location: "Room 2", attendees: [{ email: "ada@people.example", self: true, organizer: true }, guest({})], colorId: "3" }));
    await moveRaw(G, "primary", "ev", { account: M, calendarId: "cal2" }, how);
    expect(sent("POST")).toHaveLength(1);
    expect(last("POST")).toMatchObject({ path: "/v1.0/me/calendars/cal2/events", body: { subject: "Plan", location: { displayName: "Room 2" }, attendees: [{ type: "required", emailAddress: { address: "kit@gantry.example" } }], start: { dateTime: "2027-07-05T09:00:00", timeZone: "Europe/London" } } });
    expect(last("DELETE").path).toBe("/calendar/v3/calendars/primary/events/ev");
    expect(calls.indexOf(last("DELETE"))).toBeGreaterThan(calls.indexOf(last("POST")));
  });
  it("one of a series by itself, or the whole of it; an invitation stays where it is", async () => {
    events.set("S", gEvent({ id: "S", recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] })); events.set("S_1", gEvent({ id: "S_1", recurringEventId: "S" }));
    await moveRaw(G, "primary", "S_1", { account: G, calendarId: "team@g" }, how);
    expect(last("POST").path).toBe("/calendar/v3/calendars/team@g/events"); expect(last("POST").body.recurrence).toBeUndefined(); expect(last("DELETE").path).toMatch(/S_1$/);
    events.set("S_1", gEvent({ id: "S_1", recurringEventId: "S" }));
    await moveRaw(G, "primary", "S_1", { account: M, calendarId: "primary" }, { ...how, which: "all" });
    expect(sent("POST").find((c) => c.path === "/v1.0/me/events")!.body.recurrence.range).toMatchObject({ type: "numbered", numberOfOccurrences: 3 }); expect(last("DELETE").path).toMatch(/\/S$/);
    events.set("ev", gEvent({ organizer: { email: "kit@gantry.example" }, attendees: [{ email: "ada@people.example", self: true, responseStatus: "accepted" }] }));
    calls = []; expect(await why(moveRaw(G, "primary", "ev", { account: M, calendarId: "primary" }, how))).toMatch(/^no: Only whoever made/); expect(sent("POST")).toEqual([]);
  });
  it("never leaves two: when it can't be taken away, the copy goes", async () => {
    events.set("ev", mEvent()); refuse = (c) => (c.method === "DELETE" && c.path.endsWith("/ev") ? bad(403, "x") : null);
    expect(await why(moveRaw(M, "primary", "ev", { account: M, calendarId: "cal2" }, how))).toMatch(/^no/);
    expect([...events.keys()]).toEqual(["ev"]);
  });
});

describe("busy times", () => {
  it("Google: by calendar; one it doesn't show isn't taken for free", async () => {
    const got = await busyTimes(G, ["primary", "hidden@gantry.example", "kit@gantry.example"], "2027-07-05T00:00:00Z", "2027-07-06T00:00:00Z", how);
    expect(last("POST")).toMatchObject({ path: "/calendar/v3/freeBusy", body: { timeMin: "2027-07-05T00:00:00.000Z", timeMax: "2027-07-06T00:00:00.000Z", timeZone: "UTC", items: [{ id: "primary" }, { id: "hidden@gantry.example" }, { id: "kit@gantry.example" }] } });
    expect(got).toEqual([{ id: "primary", shown: true, busy: [{ start: Date.parse("2027-07-05T00:00:00Z"), end: Date.parse("2027-07-05T01:00:00Z") }] }, { id: "hidden@gantry.example", shown: false, busy: [] }, { id: "kit@gantry.example", shown: true, busy: [expect.anything()] }]);
  });
  it("Outlook: your own are read to the end, others asked for; a personal account isn't shown them", async () => {
    refuse = (c) => {
      if (/calendarView$/.test(c.path)) return Response.json(c.q.$skip ? { value: [{ start: { dateTime: "2027-07-06T00:00:00" }, end: { dateTime: "2027-07-07T00:00:00" }, isAllDay: true, showAs: "oof" }] } : { value: [{ start: { dateTime: "2027-07-05T08:00:00" }, end: { dateTime: "2027-07-05T09:00:00" }, showAs: "busy" }, { start: { dateTime: "2027-07-05T10:00:00" }, end: { dateTime: "2027-07-05T11:00:00" }, showAs: "free" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?$skip=250" });
      if (c.path.endsWith("getSchedule")) return Response.json({ value: [{ scheduleId: "Kit@gantry.example", scheduleItems: [{ status: "busy", subject: "Review", start: { dateTime: "2027-07-05T08:00:00", timeZone: "UTC" }, end: { dateTime: "2027-07-05T09:00:00", timeZone: "UTC" } }, { status: "busy", isPrivate: true, subject: "Secret", start: { dateTime: "2027-07-05T12:00:00", timeZone: "UTC" }, end: { dateTime: "2027-07-05T13:00:00", timeZone: "UTC" } }, { status: "free", start: { dateTime: "2027-07-05T14:00:00", timeZone: "UTC" }, end: { dateTime: "2027-07-05T15:00:00", timeZone: "UTC" } }] }, { scheduleId: "sol@gantry.example", error: { responseCode: "ErrorMailRecipientNotFound" } }] });
      return null;
    };
    const at = (s: string) => Date.parse(`2027-07-0${s}:00:00Z`);
    expect(await busyTimes(M, ["primary", "kit@gantry.example", "sol@gantry.example"], "2027-07-05T00:00:00Z", "2027-07-08T00:00:00Z", { ...how, tz: "Europe/London" })).toEqual([
      { id: "primary", shown: true, busy: [{ start: at("5T08"), end: at("5T09") }, { start: at("5T23"), end: at("6T23") }] },
      { id: "kit@gantry.example", shown: true, busy: [{ start: at("5T08"), end: at("5T09"), title: "Review" }, { start: at("5T12"), end: at("5T13") }] }, { id: "sol@gantry.example", shown: false, busy: [] }]);
    expect(last("POST")).toMatchObject({ path: "/v1.0/me/calendar/getSchedule", body: { schedules: ["kit@gantry.example", "sol@gantry.example"], startTime: { dateTime: "2027-07-05T00:00:00", timeZone: "UTC" }, endTime: { dateTime: "2027-07-08T00:00:00", timeZone: "UTC" }, availabilityViewInterval: 30 } });
    refuse = () => bad(403, "ErrorAccessDenied");
    expect(await busyTimes(M, ["kit@gantry.example"], "2027-07-05T00:00:00Z", "2027-07-08T00:00:00Z", how)).toEqual([{ id: "kit@gantry.example", shown: false, busy: [] }]);
    refuse = () => bad(503, "busy");
    expect(await why(busyTimes(M, ["kit@gantry.example"], "2027-07-05T00:00:00Z", "2027-07-08T00:00:00Z", how))).toMatch(/^unavailable/);
  });
  it("long stretches are asked for in pieces, and sewn together", async () => {
    const [one] = await busyTimes(G, ["primary"], "2027-01-01T00:00:00Z", "2027-05-01T00:00:00Z", how);
    expect(sent("POST").map((c) => c.body.timeMin.slice(0, 10))).toEqual(["2027-01-01", "2027-03-02"]); expect(one.busy).toHaveLength(2);
    expect(await why(busyTimes(G, ["primary"], "x", "y", how))).toMatch(/^wrong/);
  });
});
