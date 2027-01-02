// @vitest-environment node
/* Nothing is lost on the way: guests, rooms, notes, days that were taken out, who may see whom, and answers that never came back. Against a
   pretend Google and Outlook that keep what they're given, and a day deleted by itself the way each of them does. */
import { describe, expect, it } from "vitest";
import type { Account } from "./calAccounts.ts";
import { eventFrom } from "./calActions.ts";
import { answerRaw, changeRaw, createAgain, createRaw, moveRaw, readRaw, removeEvent, WriteError, type How } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";

const G: Account = { connectionId: "c1", userId: "u1", provider: "google", email: "ada@people.example", token: "tg", writes: true };
const G2: Account = { ...G, connectionId: "c3", email: "ada@home.example", token: "tg2" };
const M: Account = { ...G, connectionId: "c2", provider: "microsoft", token: "tm" };
type Call = { m: string; path: string; q: Record<string, string>; auth: string; body: Raw };
type Hook = (c: Call, events: Record<string, Raw>) => Response | "lost" | null | undefined;
const WEEK = 7 * 86_400_000;
/** `gone`: days deleted by themselves (a changed one is an event of its own, `gOne` or `mOne`). `more`: there are further pages of a series'
 *  days. `hook`: an answer of its own; "lost" = nothing comes back. */
function world(events: Record<string, Raw>, { gone = [], more = false, hook }: { gone?: string[]; more?: boolean; hook?: Hook } = {}) {
  const calls: Call[] = []; let n = 0;
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url)), google = u.host === "www.googleapis.com", body = init.body ? JSON.parse(String(init.body)) as Raw : {};
    const c: Call = { m: init.method ?? "GET", path: decodeURIComponent(u.pathname), q: Object.fromEntries(u.searchParams), auth: (init.headers as Record<string, string>).Authorization, body };
    calls.push(c);
    const own = hook?.(c, events); if (own === "lost") throw new TypeError("network"); if (own) return own;
    const x = /\/events(?:\/([^/]+))?(?:\/(\w+))?$/.exec(u.pathname), id = x?.[1] && decodeURIComponent(x[1]);
    if (!x) return Response.json({ defaultOnlineMeetingProvider: "teamsForBusiness" });
    if (c.m === "POST" && !id) { const e: Raw = { id: `new${++n}`, isOrganizer: true, organizer: google ? { self: true, email: "ada@people.example" } : { emailAddress: { address: "ada@people.example" } }, ...body }; events[e.id] = e; return Response.json(e); }
    const e = events[id!]; if (!e) return c.m === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ error: { message: "notFound" } }, { status: 404 });
    if (x[2] === "instances" && google) return Response.json({ items: c.q.showDeleted ? [{ ...e, id: "S_first", status: "confirmed", originalStartTime: e.start }, ...Object.values(events).filter((x) => x.recurringEventId === id), ...gone.map((d) => ({ status: "cancelled", originalStartTime: { dateTime: `${d}T08:00:00Z` } }))] : [], ...(more ? { nextPageToken: "on" } : {}) });
    // (ten weeks of them, at the hours of its first)
    if (x[2] === "instances") return Response.json({ value: Array.from({ length: 10 }, (_, i) => { const day = new Date(Date.parse(`${e.start.dateTime.slice(0, 10)}T00:00:00Z`) + i * WEEK).toISOString().slice(0, 10); return { id: `${id}_${day}`, type: "occurrence", seriesMasterId: id, isAllDay: false, originalStartTimeZone: "GMT Standard Time", start: { dateTime: `${day}T08:00:00` }, end: { dateTime: `${day}T08:30:00` } }; }).filter((o) => o.start.dateTime < c.q.endDateTime && o.end.dateTime > c.q.startDateTime) });
    if (c.m === "DELETE") { delete events[id!]; return new Response(null, { status: 204 }); }
    if (c.m === "PATCH") { events[id!] = { ...e, ...body }; return Response.json(events[id!]); }
    if (c.q.$expand === "exceptionOccurrences") return Response.json({ ...e, cancelledOccurrences: gone.map((d) => `OID.${id}.${d}`), exceptionOccurrences: Object.values(events).filter((x) => x.seriesMasterId === id && x.type === "exception"), ...(more ? { "exceptionOccurrences@odata.nextLink": "https://graph.microsoft.com/v1.0/me/more" } : {}) });
    return Response.json(e);
  }) as typeof fetch;
  return { calls, events, how: { fetch: f } as How, posted: () => calls.find((c) => c.m === "POST" && c.path.endsWith("/events"))!.body, did: () => calls.map((c) => c.m).filter((m) => m !== "GET") };
}
const why = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(WriteError); return `${(e as WriteError).reason}: ${(e as Error).message}`; } return "fine"; };
const gt = (s: string, e: string, tz = "Europe/London") => ({ start: { dateTime: s, timeZone: tz }, end: { dateTime: e, timeZone: tz } });
const mt = (s: string, e: string) => ({ start: { dateTime: s, timeZone: "UTC" }, end: { dateTime: e, timeZone: "UTC" }, originalStartTimeZone: "GMT Standard Time" });
const first = gt("2027-07-05T08:00:00Z", "2027-07-05T08:30:00Z"), mFirst = mt("2027-07-05T08:00:00", "2027-07-05T08:30:00");
const mails = (n: number) => Array.from({ length: n }, (_, i) => `p${i}@gantry.example`);
const gAda = { organizer: { self: true, email: "ada@people.example" } }, mAda = { isOrganizer: true, organizer: { emailAddress: { address: "ada@people.example", name: "Ada" } } };
const gEv = (over: Raw = {}): Raw => ({ id: "ev", summary: "Plan", ...gAda, ...first, ...over });
const mEv = (over: Raw = {}): Raw => ({ id: "ev", subject: "Plan", ...mAda, ...mFirst, ...over });
const asked = (list: string[]) => list.map((address) => ({ type: "required", emailAddress: { address } }));
const monday = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"], firstDayOfWeek: "monday" }, range: { type: "noEnd", startDate: "2027-07-05" } };
const gSeries = (over: Raw = {}) => gEv({ id: "S", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], ...over });
const gOne = (day: string, over: Raw = {}) => gEv({ id: "one", recurringEventId: "S", ...gt(`${day}T08:00:00Z`, `${day}T08:30:00Z`), originalStartTime: { dateTime: `${day}T08:00:00Z` }, ...over });
const mSeries = (over: Raw = {}) => mEv({ id: "S", type: "seriesMaster", recurrence: monday, ...over });
const mOne = (day: string, over: Raw = {}) => mEv({ id: "one", type: "occurrence", seriesMasterId: "S", ...mt(`${day}T08:00:00`, `${day}T08:30:00`), ...over });
const OTHER = [[G, G2, "primary"], [M, M, "cal2"]] as const;

describe("moved by copying", () => {
  it("every guest goes along, however many Kanbo shows", async () => {
    for (const [from, to, cal] of OTHER) {
      const w = world({ ev: from === G ? gEv({ attendees: [{ email: "ada@people.example", self: true, organizer: true }, ...mails(80).map((email) => ({ email }))] }) : mEv({ attendees: asked([...mails(80), "ada@people.example"]) }) });
      await moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, w.how);
      expect((w.posted().attendees as Raw[]).map((a) => a.email ?? a.emailAddress.address)).toEqual(mails(80)); expect(w.events.ev).toBeUndefined();
    }
  });
  it("a room, a file or a guest without an address can't: it's said, and nothing is done", async () => {
    const room = /^no: A room is booked .* Take the room off in /, files = /^no: This event has files with it/, nobody = /^no: Kanbo can't see the address/;
    for (const [from, to, cal, ev, says] of [
      [G, G2, "primary", gEv({ attendees: [{ email: "kit@gantry.example" }, { email: "room@resource.calendar.google.com", resource: true }] }), room], [M, M, "cal2", mEv({ attendees: [{ type: "resource", emailAddress: { address: "room@gantry.example" } }] }), room],
      [M, M, "cal2", mEv({ hasAttachments: true }), files], [G, M, "primary", gEv({ attachments: [{ fileUrl: "https://drive.google.com/x" }] }), files],
      [M, M, "cal2", mEv({ attendees: [{ type: "required", emailAddress: { name: "Kit" } }] }), nobody], [G, G2, "primary", gEv({ attendeesOmitted: true }), nobody],
    ] as const) { const w = world({ ev }); expect(await why(moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, w.how))).toMatch(says); expect(w.did()).toEqual([]); }
    const w = world({ ev: gEv({ attachments: [{ fileUrl: "https://drive.google.com/x", title: "Brief" }] }) });
    await moveRaw(G, "primary", "ev", { account: G2, calendarId: "primary" }, w.how); expect(w.posted().attachments).toEqual([{ fileUrl: "https://drive.google.com/x", title: "Brief" }]);
  });
  it("long notes go whole, or not at all", async () => {
    const long = `<p>${"word ".repeat(14_000)}THE END</p>`, ev = () => mEv({ body: { contentType: "html", content: `<html><body>${long}</body></html>` } });
    let w = world({ ev: ev() }); await moveRaw(M, "primary", "ev", { account: M, calendarId: "cal2" }, w.how); expect(w.posted().body.content).toBe(long);
    w = world({ ev: ev() }); expect(await why(moveRaw(M, "primary", "ev", { account: G, calendarId: "primary" }, w.how))).toMatch(/^no: .*notes are longer than Google Calendar/); expect(w.did()).toEqual([]);
  });
  it("guests who couldn't see each other still can't", async () => {
    const two = asked(["kit@gantry.example", "sol@gantry.example"]);
    let w = world({ ev: gEv({ guestsCanSeeOtherGuests: false, guestsCanInviteOthers: false, guestsCanModify: true, attendees: [{ email: "kit@gantry.example" }] }) });
    await moveRaw(G, "primary", "ev", { account: G2, calendarId: "primary" }, w.how); expect(w.posted()).toMatchObject({ guestsCanSeeOtherGuests: false, guestsCanInviteOthers: false, guestsCanModify: true });
    w = world({ ev: gEv({ guestsCanSeeOtherGuests: false, attendees: [{ email: "kit@gantry.example" }] }) });
    await moveRaw(G, "primary", "ev", { account: M, calendarId: "primary" }, w.how); expect(w.posted().hideAttendees).toBe(true);
    w = world({ ev: mEv({ hideAttendees: true, categories: ["Red category"], importance: "high", attendees: two }) });
    await moveRaw(M, "primary", "ev", { account: M, calendarId: "cal2" }, w.how); expect(w.posted()).toMatchObject({ hideAttendees: true, categories: ["Red category"], importance: "high" });
    expect(w.calls[0].q.$select).toMatch(/hideAttendees/);
    w = world({ ev: mEv({ hideAttendees: true, attendees: two }) });
    await moveRaw(M, "primary", "ev", { account: G, calendarId: "primary" }, w.how); expect(w.posted().guestsCanSeeOtherGuests).toBe(false);
  });
  it("a whole series leaves out the days that were taken out of it, between Google and Outlook too", async () => {
    const all = { which: "all" as const }, lines = ["RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=Europe/London:20270712T090000"];
    let w = world({ S: gSeries({ recurrence: lines }), one: gOne("2027-07-05") }, { gone: ["2027-07-26"] });
    await moveRaw(G, "primary", "one", { account: G2, calendarId: "primary" }, { ...w.how, ...all });
    expect(w.posted().recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=Europe/London:20270712T090000,20270726T090000"]);
    w = world({ S: gSeries({ recurrence: lines }), one: gOne("2027-07-05") }, { gone: ["2027-07-26"] });
    await moveRaw(G, "primary", "one", { account: M, calendarId: "primary" }, { ...w.how, ...all });
    expect(w.calls.filter((c) => c.m === "DELETE").map((c) => c.path.split("/").pop())).toEqual(["new1_2027-07-12", "new1_2027-07-26", "S"]);
    w = world({ S: mSeries(), one: mOne("2027-07-05") }, { gone: ["2027-07-12"] });
    await moveRaw(M, "primary", "one", { account: G, calendarId: "primary" }, { ...w.how, ...all });
    expect(w.posted().recurrence).toEqual([expect.stringMatching(/^RRULE/), "EXDATE;TZID=Europe/London:20270712T090000"]);
  });
  it("…and the answer is the day that was pressed, in its new calendar: not the first of them, nor where that day stood by itself", async () => {
    const all = { which: "all" as const }, day = async (from: Account, one: Raw, to: Account, cal: string) => { const w = world({ S: from === G ? gSeries() : mSeries(), one }, { hook: (c) => (c.path.endsWith("/instances") && to === G2 && c.auth.endsWith("tg2") ? Response.json({ items: [{ id: `at ${c.q.timeMin}`, ...first }] }) : null) }); return (await moveRaw(from, "primary", "one", { account: to, calendarId: cal }, { ...w.how, ...all, anyway: true })).id; };
    expect(await day(G, gOne("2027-07-19"), M, "primary")).toBe("new1_2027-07-19"); expect(await day(M, mOne("2027-07-19"), M, "cal2")).toBe("new1_2027-07-19"); expect(await day(G, gOne("2027-07-19"), G2, "primary")).toBe("at 2027-07-19T08:00:00.000Z");
    expect(await day(G, gOne("2027-07-19", gt("2027-07-21T12:00:00Z", "2027-07-21T12:30:00Z")), M, "primary")).toBe("new1_2027-07-19");
    // (it can't be looked up: the first of them then, as it came)
    const w = world({ S: gSeries(), one: gOne("2027-07-19") }); expect((await moveRaw(G, "primary", "one", { account: G2, calendarId: "primary" }, { ...w.how, ...all })).start).toBeTruthy();
  });
  it("…and when Outlook won't take one out, the copy goes and the old one stays", async () => {
    const w = world({ S: mSeries(), one: mOne("2027-07-05") }, { gone: ["2027-07-12"], hook: (c) => (c.m === "DELETE" && c.path.endsWith("new1_2027-07-12") ? Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 }) : null) });
    expect(await why(moveRaw(M, "primary", "one", { account: M, calendarId: "cal2" }, { ...w.how, which: "all" }))).toMatch(/^no/); expect(Object.keys(w.events)).toEqual(["S", "one"]);
  });
});

describe("an answer that gets lost halfway", () => {
  const ev = (p: Account) => (p === G ? gEv({ attendees: [{ email: "kit@gantry.example" }] }) : mEv({ attendees: asked(["kit@gantry.example"]) })), old = (c: Call) => c.m === "DELETE" && c.path.endsWith("/ev");
  it("moved by copying: the old one is gone after all, so the copy stays", async () => {
    for (const [from, to, cal] of OTHER) {
      const w = world({ ev: ev(from) }, { hook: (c, all) => { if (!old(c)) return null; delete all.ev; return "lost"; } });
      const made = await moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, { ...w.how, tell: true });
      expect(made.summary ?? made.subject).toBe("Plan"); expect(Object.keys(w.events)).toEqual([made.id]); expect(w.did()).toEqual(["POST", "DELETE"]);
    }
  });
  it("…it's still there: the copy goes, and it's said why", async () => {
    for (const [from, to, cal] of OTHER) {
      let w = world({ ev: ev(from) }, { hook: (c) => (old(c) ? "lost" : null) });
      expect(await why(moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, w.how))).toMatch(/^unavailable: .*still where it was\. Try again/); expect(Object.keys(w.events)).toEqual(["ev"]);
      w = world({ ev: ev(from) }, { hook: (c) => (old(c) ? Response.json({ error: {} }, { status: 403 }) : null) });
      expect(await why(moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, w.how))).toMatch(/^no: /); expect(Object.keys(w.events)).toEqual(["ev"]);
    }
  });
  it("…and when that can't be told, both stay, and that's said", async () => {
    for (const [from, to, cal] of OTHER) {
      let cut = false; const w = world({ ev: ev(from) }, { hook: (c) => { if (old(c)) cut = true; return cut ? "lost" : null; } });
      expect(await why(moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, w.how))).toMatch(/^unavailable: .*may be in both calendars now\. Look at them/); expect(w.did()).toEqual(["POST", "DELETE"]);
      // (the same when the copy itself can't be taken away again, or nobody knows whether it was made)
      const x = world({ ev: ev(from) }, { hook: (c) => (old(c) || (c.m === "DELETE") ? "lost" : null) }), y = world({ ev: ev(from) }, { hook: (c) => (c.path.endsWith("/events") || /\/[0-9a-f]{32}$/.test(c.path) ? "lost" : null) });
      for (const z of [x, y]) expect(await why(moveRaw(from, "primary", "ev", { account: to, calendarId: cal }, z.how))).toMatch(/^unavailable: .*may be in both calendars now/);
      expect(y.did()).toEqual(["POST", "POST"]);
    }
  });
  const following = { which: "following" as const }, S = (p: Account) => ({ S: p === G ? gSeries() : mSeries(), one: p === G ? gOne("2027-07-19") : mOne("2027-07-19") });
  const rules = (w: ReturnType<typeof world>) => Object.values(w.events).filter((e) => e.recurrence).length, busy = () => Response.json({ error: { code: 503 } }, { status: 503 }), list = (c: Call, all: Record<string, Raw>) => (c.m === "GET" && c.path.endsWith("/events") ? Response.json({ value: Object.values(all) }) : null);
  it("a series cut in two: the second half was made, so that's that", async () => {
    for (const p of [G, M]) {
      let n = 0; const w = world(S(p), { hook: (c, all) => { if (c.m === "POST" && c.path.endsWith("/events")) { if (n++) return busy(); const id = c.body.id ?? "made"; all[id] = { ...gAda, isOrganizer: true, id, ...c.body }; return "lost"; } return list(c, all); } });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, ...following }))).toBe("fine");
      expect(rules(w)).toBe(2); expect(JSON.stringify(w.events.S.recurrence)).toMatch(/UNTIL=20270718|2027-07-18/);
    }
  });
  it("…it certainly wasn't: the old one is whole again", async () => {
    for (const p of [G, M]) {
      const was = S(p), w = world(was, { hook: (c, all) => (c.m === "POST" && c.path.endsWith("/events") ? "lost" : list(c, all)) });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, ...following }))).toMatch(/^unavailable: .*it wasn't done/); expect(w.events.S.recurrence).toEqual(was.S.recurrence);
    }
  });
  it("…and when that can't be told, nothing is put back blindly", async () => {
    for (const p of [G, M]) {
      let cut = false; const w = world(S(p), { hook: (c) => { if (c.m === "POST" && c.path.endsWith("/events")) cut = true; return cut ? "lost" : null; } });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, ...following }))).toMatch(/^unavailable: .*stopped answering halfway.*look at (Google Calendar|Outlook) before/); expect(w.did()).toEqual(["PATCH", "POST", "POST"]);
    }
  });
  it("…put back, and only that answer was lost: nothing is said to be missing", async () => {
    for (const p of [G, M]) {
      let n = 0; const w = world(S(p), { hook: (c, all) => { if (c.m === "POST" && c.path.endsWith("/events")) return Response.json({ error: {} }, { status: 403 }); if (c.m === "PATCH" && n++) { all.S = { ...all.S, ...c.body }; return "lost"; } return null; } });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, ...following }))).toMatch(/^no: /); expect(rules(w)).toBe(1);
    }
  });
  it("Outlook's new series, with a day in it that was deleted, can't be taken away again: that's said", async () => {
    const w = world({ S: mSeries(), one: mOne("2027-07-05") }, { gone: ["2027-07-12"], hook: (c) => (c.m !== "DELETE" ? null : c.path.endsWith("new1_2027-07-12") ? Response.json({ error: {} }, { status: 403 }) : "lost") });
    expect(await why(moveRaw(M, "primary", "one", { account: M, calendarId: "cal2" }, { ...w.how, which: "all" }))).toMatch(/^unavailable: .*may be in both calendars now/); expect(w.events.S).toBeDefined();
  });
});

describe("days of a series that were changed by themselves", () => {
  const gWith = () => gOne("2027-07-19", { id: "S_19", summary: "Plan (with the lawyer)", description: "PIN 4411", ...gt("2027-07-20T13:00:00Z", "2027-07-20T14:00:00Z") });
  const mWith = (over: Raw = {}) => mOne("2027-07-19", { id: "S_19", type: "exception", occurrenceId: "OID.S.2027-07-19", subject: "Plan (with the lawyer)", ...over });
  const both = (day: string) => [[G, { S: gSeries(), one: gOne(day), x: gWith() }], [M, { S: mSeries(), one: mOne(day), x: mWith() }]] as const;
  const says = "changed_days: 1 day of this series was changed by itself. If you go on, it goes back to the series' own time and words.";
  it("a whole series made anew elsewhere: asked first, and nothing is done until it's said", async () => {
    for (const [p, all] of both("2027-07-05")) {
      let w = world({ ...all }); const go = (how: How) => moveRaw(p, "primary", "one", { account: p === G ? G2 : M, calendarId: p === G ? "primary" : "cal2" }, { ...how, which: "all" });
      expect(await why(go(w.how))).toBe(says); expect(w.did()).toEqual([]); await go(w.how).catch((x) => expect(x.count).toBe(1));
      w = world({ ...all }); expect(await why(go({ ...w.how, anyway: true }))).toBe("fine"); expect(w.did()).toEqual(["POST", "DELETE"]);
    }
  });
  it("cut in two: only those in the part that's made anew count", async () => {
    for (const [day, asks] of [["2027-07-12", true], ["2027-07-26", false]] as const) for (const [p, all] of both(day)) {
      const w = world({ ...all }); expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, which: "following" }))).toBe(asks ? says : "fine"); if (asks) expect(w.did()).toEqual([]);
    }
  });
  it("moved to before the cut, it still counts; an answer given for one day alone doesn't", async () => {
    let w = world({ S: gSeries(), one: gOne("2027-07-19"), x: gOne("2027-07-26", { id: "x", ...gt("2027-07-06T08:00:00Z", "2027-07-06T08:30:00Z") }) });
    expect(await why(changeRaw(G, "primary", "one", { title: "Later" }, { ...w.how, which: "following" }))).toBe(says); expect(w.calls.find((c) => c.path.endsWith("/instances"))!.q.timeMin).toBeUndefined();
    const guests = [{ email: "kit@gantry.example", responseStatus: "accepted" }];
    w = world({ S: gSeries({ attendees: guests }), one: gOne("2027-07-12", { attendees: guests }), x: gOne("2027-07-19", { id: "x", attendees: [{ ...guests[0], responseStatus: "declined" }] }) });
    expect(await why(changeRaw(G, "primary", "one", { title: "Later" }, { ...w.how, which: "following" }))).toBe("fine");
  });
  it("each kind of change counts", async () => {
    for (const own of [{ location: "Room 2" }, { description: "x" }, { colorId: "3" }, { visibility: "private" }, { attendees: [{ email: "kit@gantry.example" }] }, { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] } }, gt("2027-07-19T08:00:00Z", "2027-07-19T09:00:00Z")]) {
      const w = world({ S: gSeries(), one: gOne("2027-07-12"), x: gOne("2027-07-19", { id: "x", ...own }) }); expect(await why(changeRaw(G, "primary", "one", { title: "L" }, { ...w.how, which: "following" }))).toBe(says);
    }
    for (const own of [{ location: { displayName: "Room 2" } }, { body: { content: "x" } }, { showAs: "free" }, { attendees: asked(["kit@gantry.example"]) }, mt("2027-07-19T08:00:00", "2027-07-19T09:00:00"), { occurrenceId: undefined }]) {
      const w = world({ S: mSeries(), one: mOne("2027-07-12"), x: mWith({ subject: "Plan", ...own }) }); expect(await why(changeRaw(M, "primary", "one", { title: "L" }, { ...w.how, which: "following" }))).toBe(says);
    }
  });
  it("too many to look at, or not shown: that's said, and a long series isn't read for ever", async () => {
    for (const p of [G, M]) {
      const all = () => (p === G ? { S: gSeries(), one: gOne("2027-07-12") } : { S: mSeries(), one: mOne("2027-07-12") }), w = world(all(), { more: true }), go = (how: How) => changeRaw(p, "primary", "one", { title: "Later" }, { ...how, which: "following" });
      expect(await why(go(w.how))).toMatch(/^changed_days: Kanbo can't see whether some days/); expect(w.did()).toEqual([]); expect(w.calls.length).toBeLessThan(8);
      expect(await why(go({ ...world(all(), { more: true }).how, anyway: true }))).toBe("fine");
    }
  });
  it("moved within a Google account they go along, so nothing is asked", async () => {
    const w = world({ S: gSeries(), one: gOne("2027-07-05"), x: gWith() }, { hook: (c) => (c.path.endsWith("/move") ? Response.json(gSeries()) : null) });
    expect(await why(moveRaw(G, "primary", "one", { account: G, calendarId: "team@g" }, { ...w.how, which: "all" }))).toBe("fine");
  });
});

it("whoever made an event isn't asked to it as a guest when the first one is added", async () => {
  for (const p of [G, M]) {
    const w = world({ ev: p === G ? gEv() : mEv() }), shown = eventFrom(p, "primary", (await readRaw(p, "primary", "ev", w.how)).event).attendees; expect(shown).toMatchObject([{ email: "ada@people.example", self: true }]);
    await changeRaw(p, "primary", "ev", { people: [...shown.map(({ email, name }) => ({ email, name })), { email: "kit@gantry.example" }] }, w.how);
    expect((w.events.ev.attendees as Raw[]).map((a) => a.email ?? a.emailAddress.address)).toEqual(["kit@gantry.example"]);
  }
  // (in the list already, she stays in it, with her answer)
  const w = world({ ev: gEv({ attendees: [{ email: "ada@people.example", self: true, organizer: true, responseStatus: "accepted" }] }) });
  await changeRaw(G, "primary", "ev", { people: [{ email: "ada@people.example" }, { email: "kit@gantry.example" }] }, w.how); expect(w.events.ev.attendees).toMatchObject([{ email: "ada@people.example", responseStatus: "accepted" }, { email: "kit@gantry.example" }]);
});

describe("somebody else's calendar", () => {
  const g = gEv({ organizer: { email: "sol@gantry.example" }, attendees: [{ email: "sol@gantry.example", organizer: true, responseStatus: "accepted" }, { email: "kit@gantry.example", self: true, responseStatus: "needsAction" }] });
  const m = mEv({ isOrganizer: false, organizer: { emailAddress: { address: "sol@gantry.example" } }, attendees: [{ type: "required", status: { response: "notResponded" }, emailAddress: { address: "kit@gantry.example" } }], responseStatus: { response: "notResponded" } });
  it("has their invitations, with their answers, and none of yours", async () => {
    for (const [p, e, cal] of [[G, g, "kit@gantry.example"], [M, m, "kits"]] as const) {
      const seen = eventFrom({ ...p, main: "mine" }, cal, e); expect(seen.mine).toBeUndefined(); expect(seen.attendees).toEqual([expect.objectContaining({ email: "sol@gantry.example" }), { email: "kit@gantry.example", name: "", rsvp: "asked" }]);
      const w = world({ ev: e }); expect(await why(answerRaw({ ...p, main: "mine" }, cal, "ev", "no", w.how))).toMatch(/^no: .*somebody else's calendar/); expect(w.did()).toEqual([]);
      // the same one in your main calendar, asked under another address of yours, is yours
      for (const main of ["primary", "mine"]) expect(eventFrom({ ...p, main: "mine" }, main, e).mine).toBe("asked");
    }
  });
  it("…but one that names you is yours wherever it is", () => {
    expect(eventFrom(G, "team@g", gEv({ organizer: { email: "sol@gantry.example" }, attendees: [{ email: "Ada@people.example", self: true, responseStatus: "needsAction" }] })).mine).toBe("asked");
    expect(eventFrom(M, "cal2", mEv({ isOrganizer: false, attendees: asked(["ada@people.example"]) })).mine).toBe("asked");
  });
  it("one you may change there, and didn't make, can't be moved out of it", async () => {
    const w = world({ ev: { ...g, guestsCanModify: true } }); expect(await why(moveRaw(G, "kit@gantry.example", "ev", { account: G2, calendarId: "primary" }, w.how))).toMatch(/^no: Only whoever made/); expect(w.did()).toEqual([]);
  });
});

it("a note with a deletion goes where it arrives: Outlook's cancelling, or declining when it was somebody else who asked", async () => {
  const other = { isOrganizer: false, organizer: { emailAddress: { address: "kit@gantry.example" } } }, guests = { attendees: asked(["kit@gantry.example"]) }, how = { tell: true, note: "Sorry, I'm away" }, posts = (c: Call) => (c.m === "POST" ? new Response(null, { status: 202 }) : null);
  const sent = async (cal: string, e: Raw) => { const w = world({ ev: e }, { hook: posts }); await removeEvent(M, cal, "ev", { ...w.how, ...how }); return w.calls.slice(1).map((c) => [c.m, c.path.split("/").pop(), c.body]); };
  expect(await sent("primary", mEv(guests))).toEqual([["POST", "cancel", { comment: how.note }]]);
  expect(await sent("primary", mEv(other))).toEqual([["POST", "decline", { comment: how.note, sendResponse: true }], ["DELETE", "ev", {}]]);
  expect(await sent("kits", mEv({ ...other, ...guests }))).toEqual([["DELETE", "ev", {}]]);   // (theirs to decline, not yours)
});

describe("notes with a line of underscores in them", () => {
  const line = "<div>________________________________</div>", below = `${line}<div>Dial in, PIN 4411. Bring the contract.</div>`, ev = () => mEv({ isOnlineMeeting: false, body: { contentType: "html", content: `<html><body><div>Agenda: prices</div>${below}</body></html>` } });
  it("are all shown, and all saved, where there's no Teams call", async () => {
    const w = world({ ev: ev() }), shown = eventFrom(M, "primary", (await readRaw(M, "primary", "ev", w.how)).event).description!;
    expect(shown).toBe(`<div>Agenda: prices</div>${below}`);
    await changeRaw(M, "primary", "ev", { description: shown.replace("prices", "new prices") }, w.how); expect(w.events.ev.body.content).toBe(`<div>Agenda: new prices</div>${below}`);
    const m = world({ ev: ev() }); await moveRaw(M, "primary", "ev", { account: M, calendarId: "cal2" }, m.how); expect(m.posted().body.content).toContain("PIN 4411");
  });
  it("go along with this one and the ones after", async () => {
    const w = world({ S: mSeries({ body: ev().body }), one: mOne("2027-07-19") });
    await changeRaw(M, "primary", "one", { title: "Later" }, { ...w.how, which: "following" }); expect(w.posted().body.content).toContain("PIN 4411");
  });
});

it("with as many guests as Kanbo shows, whoever made it counts too: the last one isn't dropped", async () => {
  for (const p of [G, M]) for (const [n, can] of [[49, true], [50, false]] as const) {
    const w = world({ ev: p === G ? gEv({ attendees: mails(n).map((email) => ({ email })) }) : mEv({ attendees: asked(mails(n)) }) });
    const shown = eventFrom(p, "primary", (await readRaw(p, "primary", "ev", w.how)).event).attendees.filter((a) => !a.organizer);
    const said = await why(changeRaw(p, "primary", "ev", { people: [...shown, { email: "new@gantry.example" }] }, w.how));
    if (can) expect((w.events.ev.attendees as Raw[]).map((a) => a.email ?? a.emailAddress.address)).toEqual([...mails(n), "new@gantry.example"]);
    else { expect(said).toMatch(/^no: .*more than 50 people/); expect(w.did()).toEqual([]); }
  }
  // (its organiser in the list, or a shared calendar, which nobody sees as a person: fifty are all shown)
  for (const ev of [gEv({ attendees: [{ email: "ada@people.example", self: true, organizer: true }, ...mails(49).map((email) => ({ email }))] }), gEv({ organizer: { self: true, email: "x@group.calendar.google.com" }, attendees: mails(50).map((email) => ({ email })) })]) {
    const w = world({ ev }); expect(await why(changeRaw(G, "primary", "ev", { people: [{ email: "p0@gantry.example" }] }, w.how))).toBe("fine");
  }
});

describe("this one and the ones after", () => {
  const following = { which: "following" as const };
  it("days that were deleted by themselves stay deleted", async () => {
    let w = world({ S: gSeries(), one: gOne("2027-07-12") }, { gone: ["2027-07-05", "2027-07-26"] });
    await changeRaw(G, "primary", "one", { title: "Morning call" }, { ...w.how, ...following });
    expect(w.posted().recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=Europe/London:20270726T090000"]);
    // …on their new day, when it goes to another
    w = world({ S: gSeries(), one: gOne("2027-07-12") }, { gone: ["2027-07-26"] });
    await changeRaw(G, "primary", "one", { when: { start: "2027-07-13T09:00:00Z", end: "2027-07-13T09:30:00Z", tz: "Europe/London" } }, { ...w.how, ...following });
    expect(w.posted().recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE;TZID=Europe/London:20270727T100000"]);
    w = world({ S: mSeries(), one: mOne("2027-07-12") }, { gone: ["2027-07-05", "2027-07-26"] });
    await changeRaw(M, "primary", "one", { title: "Morning call" }, { ...w.how, ...following });
    expect(w.calls.filter((c) => c.m === "DELETE").map((c) => c.path.split("/").pop())).toEqual(["new1_2027-07-26"]);
  });
  it("…and when Outlook won't take one out of the new series, all is as it was", async () => {
    const w = world({ S: mSeries(), one: mOne("2027-07-12") }, { gone: ["2027-07-26"], hook: (c) => (c.m === "DELETE" && c.path.endsWith("new1_2027-07-26") ? Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 }) : null) });
    expect(await why(changeRaw(M, "primary", "one", { title: "x" }, { ...w.how, ...following }))).toMatch(/^no/); expect(Object.keys(w.events)).toEqual(["S", "one"]); expect(w.events.S.recurrence).toEqual(monday);
  });
  it("guests outside Google hear that the old one ended, when they're told at all", async () => {
    for (const [tell, says] of [[true, "externalOnly"], [false, "none"]] as const) {
      const w = world({ S: gSeries(), one: gOne("2027-07-12") }); await changeRaw(G, "primary", "one", { title: "x" }, { ...w.how, ...following, tell });
      expect(w.calls.find((c) => c.m === "PATCH")!.q.sendUpdates).toBe(says);
    }
  });
  it("guests who couldn't see each other in Outlook still can't", async () => {
    const w = world({ S: mSeries({ hideAttendees: true, importance: "high", categories: ["Red category"], responseRequested: false, attendees: asked(["kit@gantry.example"]) }), one: mOne("2027-07-12") });
    await changeRaw(M, "primary", "one", { title: "x" }, { ...w.how, ...following }); expect(w.posted()).toMatchObject({ hideAttendees: true, importance: "high", categories: ["Red category"], responseRequested: false });
  });
  it("the old one was cut and the answer was lost: it goes on, and nothing is missing", async () => {
    for (const [p, S, one] of [[G, gSeries(), gOne("2027-07-12")], [M, mSeries(), mOne("2027-07-12")]] as const) {
      let lost = false; const w = world({ S, one }, { hook: (c, ev) => { if (c.m !== "PATCH" || lost) return null; lost = true; ev.S = { ...ev.S, ...c.body }; return "lost"; } });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, ...following }))).toBe("fine");
      expect(w.posted()).toMatchObject({ [p === G ? "summary" : "subject"]: "Later" }); expect(Object.keys(w.events)).toHaveLength(3);
      // it never arrived at all: nothing was done, and that's how it's left
      const x = world({ S, one }, { hook: (c) => (c.m === "PATCH" ? "lost" : null) });
      expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...x.how, ...following }))).toMatch(/^unavailable: .*can't tell/); expect(x.did()).toEqual(["PATCH"]);
    }
  });
});

describe("the last day of a series", () => {
  it("doesn't wander when only how it repeats is saved", async () => {
    const S = gEv({ id: "S", ...gt("2027-07-05T13:00:00Z", "2027-07-05T13:30:00Z", "America/New_York"), recurrence: ["RRULE:FREQ=DAILY;UNTIL=20270717T035959Z"] }), w = world({ S, one: { ...S, id: "one", recurrence: undefined, recurringEventId: "S", originalStartTime: S.start } });
    for (const ref of ["S", "one", "S"]) { const { repeat } = await readRaw(G, "primary", ref, w.how); await changeRaw(G, "primary", ref, { repeat }, { ...w.how, which: "all" }); expect(w.events.S.recurrence).toEqual(["RRULE:FREQ=DAILY;UNTIL=20270717T035959Z"]); }
    const o = world({ S: mEv({ id: "S", ...mt("2027-07-05T13:00:00", "2027-07-05T13:30:00"), originalStartTimeZone: "Eastern Standard Time", recurrence: { pattern: { type: "daily", interval: 1 }, range: { type: "endDate", startDate: "2027-07-05", endDate: "2027-07-16" } } }) });
    await changeRaw(M, "primary", "S", { repeat: (await readRaw(M, "primary", "S", o.how)).repeat }, o.how); expect(o.events.S.recurrence.range.endDate).toBe("2027-07-16");
  });
  it("an end just before a day's start leaves that day out, in a new one and a changed one", async () => {
    const when = { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "Europe/London" }, repeat = "FREQ=DAILY;UNTIL=20270716T075959Z", w = world({ S: gSeries({ recurrence: [`RRULE:${repeat}`] }) });
    await changeRaw(G, "primary", "S", { repeat, when }, w.how); expect(w.events.S.recurrence).toEqual(["RRULE:FREQ=DAILY;UNTIL=20270715T225959Z"]);
    await createRaw(G, "primary", { title: "x", when, repeat }, w.how); expect(w.posted().recurrence).toEqual(["RRULE:FREQ=DAILY;UNTIL=20270715T225959Z"]);
  });
});

describe("something new, asked for twice under the page's own id", () => {
  const key = "0123456789abcdef0123456789abcdef", when = { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "Europe/London" };
  const clash = (c: Call, ev: Record<string, Raw>) => (c.m === "POST" && c.path.endsWith("/events") && (ev[c.body.id] || Object.values(ev).some((e) => e.transactionId && e.transactionId === c.body.transactionId)) ? Response.json({ error: { code: "duplicate" } }, { status: 409 }) : null);
  it("is the one that's there", async () => {
    const g = world({}, { hook: clash }), one = await createRaw(G, "primary", { title: "Lunch", when }, { ...g.how, key }), two = await createRaw(G, "primary", { title: "Lunch", when }, { ...g.how, key });
    expect([one.id, two.id]).toEqual([key, key]); expect(Object.keys(g.events)).toEqual([key]);
    const m = world({}, { hook: (c, ev) => clash(c, ev) ?? (c.m === "GET" && c.path.endsWith("/events") ? Response.json({ value: Object.values(ev) }) : null) });
    await createRaw(M, "primary", { title: "Lunch", when }, { ...m.how, key }); expect(m.posted().transactionId).toMatch(new RegExp(`^${key}-`));
    expect((await createRaw(M, "primary", { title: "Lunch", when }, { ...m.how, key })).id).toBe("new1"); expect(Object.keys(m.events)).toEqual(["new1"]);
    const blind = world({}, { hook: (c) => (c.m === "POST" ? Response.json({}, { status: 409 }) : c.path.endsWith("/events") ? Response.json({ value: [] }) : null) });
    expect(await why(createRaw(M, "primary", { title: "Lunch", when }, { ...blind.how, key }))).toMatch(/^unavailable: .*may be in your calendar already/);
  });
  it("…unless it has been deleted since: then it's made again", async () => {
    const g = world({ [key]: gEv({ id: key, status: "cancelled" }) }, { hook: clash }), e = await createRaw(G, "primary", { title: "Lunch", when }, { ...g.how, key });
    expect(e.id).not.toBe(key); expect(g.events[e.id].summary).toBe("Lunch");
  });
  it("…in other words, in Outlook too: the one that's there gets them, also in another calendar", async () => {
    const list = (c: Call, ev: Record<string, Raw>) => (c.m === "GET" && c.path.endsWith("/events") ? Response.json({ value: Object.values(ev).filter((e) => e.transactionId.startsWith(key) && (e.transactionId === ids.a) === c.path.startsWith("/v1.0/me/events")) }) : null), ids = { a: "" };
    const w = world({}, { hook: list }); await createRaw(M, "primary", { title: "Lunch", when, location: "Room 2" }, { ...w.how, key }); ids.a = w.posted().transactionId;
    const made = await createAgain(M, "primary", { title: "Lunch with Kit", when }, { ...w.how, key }, [{ account: M, calendarId: "primary" }]); expect(made).toMatchObject({ id: "new1", subject: "Lunch with Kit", location: { displayName: "" } }); expect(Object.keys(w.events)).toEqual(["new1"]);
    await createAgain(M, "cal2", { title: "Lunch with Sol", when }, { ...w.how, key }, [{ account: M, calendarId: "primary" }]); expect(Object.values(w.events)).toMatchObject([{ id: "new2", subject: "Lunch with Sol" }]); expect(w.events.new2.transactionId).not.toBe(ids.a);
    // (made in no time at all, and the old one can't be taken away: no second one)
    const x = world({ new1: { id: "new1", transactionId: ids.a, isOrganizer: true, ...mFirst } }, { hook: (c, ev) => list(c, ev) ?? (c.m === "DELETE" ? Response.json({}, { status: 503 }) : null) });
    expect(await why(createAgain(M, "cal2", { title: "L", when }, { ...x.how, key }, [{ account: M, calendarId: "primary" }]))).toMatch(/^unavailable: .*calendar you chose before/); expect(Object.keys(x.events)).toEqual(["new1"]);
  });
  it("one of somebody else's making in the meantime is no answer to a change", async () => {
    const g = world({ ev: gEv() }, { hook: (c) => (c.m === "PATCH" ? Response.json({}, { status: 412 }) : null) });
    expect(await why(changeRaw(G, "primary", "ev", { title: "x" }, { ...g.how, key }))).toMatch(/^changed/);
  });
});

describe("an answer", () => {
  const mine = { attendees: [{ email: "ada@people.example", self: true }], organizer: { email: "kit@gantry.example" } };
  it("reaches whoever asked, unless it's said that it shouldn't", async () => {
    for (const [tell, g, m] of [[undefined, "all", true], [true, "all", true], [false, "none", false]] as const) {
      let w = world({ ev: gEv(mine) }); await answerRaw(G, "primary", "ev", "no", { ...w.how, tell }); expect(w.calls[1].q.sendUpdates).toBe(g);
      w = world({ ev: mEv({ isOrganizer: false }) }, { hook: (c) => (c.path.endsWith("/decline") ? new Response(null, { status: 202 }) : null) });
      await answerRaw(M, "primary", "ev", "no", { ...w.how, tell }); expect(w.calls[1].body.sendResponse).toBe(m);
    }
  });
  it("is for this one or for all: for “the ones after” neither can", async () => {
    for (const p of [G, M]) { const w = world({ ev: gEv(mine) }); expect(await why(answerRaw(p, "primary", "ev", "no", { ...w.how, which: "following" }))).toBe("wrong: Answer this one, or all of them."); expect(w.calls).toEqual([]); }
  });
});

it("the hour that comes twice, when the clocks go back, is told apart in Outlook", async () => {
  const w = world({}), at = (s: string, e: string) => ({ title: "Night", when: { start: `2027-10-31T${s}:00Z`, end: `2027-10-31T${e}:00Z`, tz: "Europe/London" } });
  await createRaw(M, "primary", at("00:30", "01:30"), w.how);
  expect([w.posted().start, w.posted().end]).toEqual([{ dateTime: "2027-10-31T00:30:00", timeZone: "UTC" }, { dateTime: "2027-10-31T01:30:00", timeZone: "UTC" }]);
  w.calls.length = 0; await createRaw(M, "primary", at("08:00", "09:00"), w.how); expect(w.posted().start.timeZone).toBe("Europe/London");
});

it("a token refused before its time is renewed once, and the call made again", async () => {
  for (const [came, says, n] of [["ok", "fine", 3], ["refused", /^reconnect/, 1], ["silent", /^unavailable: Google didn't answer\. Try again/, 1]] as const) {
    const a: Account = { ...G }; let renewed = 0; a.renew = async () => { renewed++; if (came === "ok") a.token = "fresh"; return came; };
    const w = world({ ev: gEv() }, { hook: (c) => (c.auth === "Bearer fresh" ? null : Response.json({ error: { message: "Invalid Credentials" } }, { status: 401 })) });
    const said = await why(changeRaw(a, "primary", "ev", { title: "x" }, w.how)); if (typeof says === "string") expect(said).toBe(says); else expect(said).toMatch(says);
    expect([renewed, w.calls.length]).toEqual([1, n]);
  }
});

describe("all of a series, at another time", () => {
  const gDel = { gone: ["2027-07-19"] }, own = (p: Account) => (p === G ? { S: gSeries(), one: gOne("2027-07-05") } : { S: mSeries(), one: mOne("2027-07-05") });
  const changedOne = (p: Account) => (p === G ? { x: gOne("2027-07-26", { id: "x", summary: "With the lawyer" }) } : { x: mOne("2027-07-26", { id: "x", type: "exception", occurrenceId: "OID.S.2027-07-26", subject: "With the lawyer" }) });
  const at = (day: string, from: string, to: string) => ({ when: { start: `${day}T${from}:00Z`, end: `${day}T${to}:00Z`, tz: "Europe/London" } });
  const half = at("2027-07-05", "08:30", "09:00");
  it("a day that was deleted by itself stays deleted, at the new time and by a new rule", async () => {
    for (const [patch, line] of [[half, "EXDATE;TZID=Europe/London:20270719T093000"], [at("2027-07-06", "08:00", "08:30"), "EXDATE;TZID=Europe/London:20270720T090000"], [{ repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO" }, "EXDATE;TZID=Europe/London:20270719T090000"]] as const) {
      const w = world(own(G), gDel); expect(await why(changeRaw(G, "primary", "one", patch, { ...w.how, which: "all" }))).toBe("fine"); expect(w.events.S.recurrence).toContain(line);
    }
    const m = world(own(M), gDel); expect(await why(changeRaw(M, "primary", "one", half, { ...m.how, which: "all" }))).toBe("fine");
    // (Microsoft's own rules for calendars say that another pattern takes the exceptions with it: what came back is taken out again)
    expect(m.calls.filter((c) => c.m !== "GET").map((c) => `${c.m} ${c.path.split("/").pop()}`)).toEqual(["PATCH S", "DELETE S_2027-07-19"]);
  });
  it("…and if Outlook won't take it out again, that's said", async () => {
    const w = world(own(M), { ...gDel, hook: (c) => (c.m === "DELETE" ? Response.json({ error: { code: "x" } }, { status: 503 }) : c.path.endsWith("/S_2027-07-19") ? Response.json(mOne("2027-07-19")) : null) });
    expect(await why(changeRaw(M, "primary", "one", half, { ...w.how, which: "all" }))).toMatch(/^unavailable: It was changed, but .* deleted .* Look at it in Outlook/);
  });
  it("one that was changed by itself is asked about first; words alone, or longer ones in Google, touch none", async () => {
    for (const p of [G, M]) for (const patch of [half, { repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO" }]) {
      let w = world({ ...own(p), ...changedOne(p) }); expect(await why(changeRaw(p, "primary", "one", patch, { ...w.how, which: "all" }))).toMatch(/^changed_days: 1 day of this series was changed by itself/); expect(w.did()).toEqual([]);
      w = world({ ...own(p), ...changedOne(p) }); expect(await why(changeRaw(p, "primary", "one", patch, { ...w.how, which: "all", anyway: true }))).toBe("fine"); expect(w.did()).toEqual(["PATCH"]);
    }
    for (const p of [G, M]) { const w = world({ ...own(p), ...changedOne(p) }); expect(await why(changeRaw(p, "primary", "one", { title: "Later" }, { ...w.how, which: "all" }))).toBe("fine"); }
    const w = world({ ...own(G), ...changedOne(G) }); expect(await why(changeRaw(G, "primary", "one", at("2027-07-05", "08:00", "09:00"), { ...w.how, which: "all" }))).toBe("fine");
    // (Outlook warns of it for another length too, so there it's asked)
    const l = world({ ...own(M), ...changedOne(M) }); expect(await why(changeRaw(M, "primary", "one", at("2027-07-05", "08:00", "09:00"), { ...l.how, which: "all" }))).toMatch(/^changed_days/); expect(l.did()).toEqual([]);
    // (as it was said, for one that doesn't repeat any more)
    const o = world({ ...own(G), ...changedOne(G) }); expect(await why(changeRaw(G, "primary", "one", { repeat: null }, { ...o.how, which: "all" }))).toBe("fine");
  });
  it("goes as far as the day that was chosen, also when that one stood somewhere else", async () => {
    // (this Monday's was on the Tuesday at 14:00, and goes an hour later)
    const off = { start: "2027-07-13T14:00:00Z", end: "2027-07-13T14:30:00Z", tz: "Europe/London" };
    for (const which of ["all", "following"] as const) {
      const w = world({ S: gSeries(), one: gOne("2027-07-12", gt("2027-07-13T13:00:00Z", "2027-07-13T13:30:00Z")) }); await changeRaw(G, "primary", "one", { when: off }, { ...w.how, which, anyway: true });
      const now = which === "all" ? w.events.S : w.posted(); expect([now.start.dateTime, now.end.dateTime, now.recurrence[0]]).toEqual([`2027-07-${which === "all" ? "05" : "12"}T09:00:00.000Z`, `2027-07-${which === "all" ? "05" : "12"}T09:30:00.000Z`, "RRULE:FREQ=WEEKLY;BYDAY=MO"]);
      const m = world({ S: mSeries(), one: mOne("2027-07-12", { type: "exception", originalStart: "2027-07-12T08:00:00Z", ...mt("2027-07-13T13:00:00", "2027-07-13T13:30:00") }) }); await changeRaw(M, "primary", "one", { when: off }, { ...m.how, which, anyway: true });
      const then = which === "all" ? m.events.S : m.posted(); expect([then.start.dateTime, then.end.dateTime, then.recurrence.pattern.daysOfWeek]).toEqual([`2027-07-${which === "all" ? "05" : "12"}T10:00:00`, `2027-07-${which === "all" ? "05" : "12"}T10:30:00`, ["monday"]]);
    }
  });
});

describe("taken back", () => {
  /** done, and undone with what the change wrote over: the event as it is then */
  async function undone(p: Account, all: Record<string, Raw>, patch: Raw, back: Raw, which: "this" | "all" = "this") {
    const w = world(all), id = which === "all" ? "one" : "ev"; let before: unknown;
    await changeRaw(p, "primary", id, patch, { ...w.how, which, wrote: (b) => { before = b; } });
    await changeRaw(p, "primary", id, back, { ...w.how, which, back: JSON.parse(JSON.stringify(before)) }); return { w, e: w.events[which === "all" ? "S" : "ev"] };
  }
  it("what Kanbo read goes back whole, however long it is", async () => {
    const long = { title: "t".repeat(600), place: "p".repeat(1200), notes: `<p>${"word ".repeat(12_000)}THE END</p>` }, short = { title: "a", location: "b", description: "c" }, back = { title: long.title, location: long.place, description: long.notes };
    const g = await undone(G, { ev: gEv({ summary: long.title, location: long.place, description: long.notes }) }, short, back); expect(g.e).toMatchObject({ summary: long.title, location: long.place, description: long.notes });
    const m = await undone(M, { ev: mEv({ subject: long.title, location: { displayName: long.place }, body: { contentType: "html", content: long.notes } }) }, short, back); expect(m.e).toMatchObject({ subject: long.title, location: { displayName: long.place }, body: { content: long.notes } });
    // (what somebody types keeps its limit)
    expect(await why(changeRaw(G, "primary", "ev", { description: long.notes }, world({ ev: gEv() }).how))).toMatch(/^wrong: The notes can be up to/);
  });
  it("the call, how a reminder comes, “tentative”, and no title at all, are as they were", async () => {
    const conferenceData = { conferenceId: "old", entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/old" }], conferenceSolution: { name: "Google Meet" } }, reminders = { useDefault: false, overrides: [{ method: "email", minutes: 1440 }] };
    const g = await undone(G, { ev: gEv({ summary: undefined, conferenceData, hangoutLink: "https://meet.google.com/old", reminders }) }, { title: "Now", meet: false, reminders: [10] }, { title: "(no title)", meet: true, reminders: [1440] });
    expect(g.e.conferenceData).toEqual(conferenceData); expect(g.e.reminders).toEqual(reminders); expect(g.e.summary).toBe(""); expect(g.w.calls.at(-1)!.q.conferenceDataVersion).toBe("1");
    // (an old call, of which Google only says the address: that one can't be written back, so it gets a new one)
    const h = await undone(G, { ev: gEv({ hangoutLink: "https://meet.google.com/old" }) }, { meet: false }, { meet: true }); expect(h.e.conferenceData.createRequest).toBeTruthy();
    const m = await undone(M, { ev: mEv({ subject: "", showAs: "tentative", isReminderOn: true, reminderMinutesBeforeStart: 15 }) }, { title: "Now", free: true, reminders: [] }, { title: "(no title)", free: false, reminders: [15] }); expect(m.e).toMatchObject({ subject: "", showAs: "tentative", isReminderOn: true, reminderMinutesBeforeStart: 15 });
  });
  it("another rule: it begins where it began", async () => {
    const g = await undone(G, { S: gSeries(), one: gOne("2027-07-05") }, { repeat: "FREQ=WEEKLY;BYDAY=WE" }, { repeat: "FREQ=WEEKLY;BYDAY=MO" }, "all"); expect(g.e).toMatchObject({ start: first.start, end: first.end, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
    const m = await undone(M, { S: mSeries(), one: mOne("2027-07-05") }, { repeat: "FREQ=MONTHLY;BYMONTHDAY=15" }, { repeat: "FREQ=WEEKLY;BYDAY=MO" }, "all"); expect(m.e).toMatchObject({ start: { dateTime: "2027-07-05T09:00:00" }, recurrence: monday });
  });
  it("nothing but an event's own fields is taken", async () => {
    const fine = { id: "ev", put: {}, left: {} };
    for (const back of [...[{ organizer: { email: "x@gantry.example" } }, { attendees: [] }, "x", { summary: 4 }, { recurrence: "RRULE:FREQ=DAILY" }, { start: null }, { description: "x".repeat(1_100_000) }].map((put) => ({ ...fine, put })), { put: {} }, { ...fine, id: "" }, { ...fine, id: ".." }, { ...fine, left: "x" }, 4]) for (const p of [G, M]) { const w = world({ ev: p === G ? gEv() : mEv() }); expect(await why(changeRaw(p, "primary", "ev", {}, { ...w.how, back: back as never })), JSON.stringify(back).slice(0, 60)).toMatch(/^wrong/); expect(w.calls).toEqual([]); }
  });
});

it("somebody else's meeting isn't ended from one day on by one of its guests", async () => {
  const theirs = { organizer: { email: "kit@gantry.example" }, guestsCanModify: true, attendees: [{ email: "ada@people.example", self: true }] }, outlook = { isOrganizer: false, organizer: { emailAddress: { address: "kit@gantry.example" } } };
  for (const [p, all] of [[G, { S: gSeries(theirs), one: gOne("2027-07-12", theirs) }], [M, { S: mSeries(outlook), one: mOne("2027-07-12", outlook) }]] as const) {
    let w = world({ ...all }); expect(await why(removeEvent(p, "primary", "one", { ...w.how, which: "following" }))).toBe("no: Only whoever made this meeting can end it from a day on. Delete this one, or all of them."); expect(w.did()).toEqual([]);
    w = world({ ...all }); expect(await why(removeEvent(p, "primary", "one", { ...w.how, which: "all" }))).toBe("fine"); expect(w.did()).toEqual(["DELETE"]);
  }
});
