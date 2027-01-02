// @vitest-environment node
/* Nothing is lost on the way: guests, rooms, notes, days that were taken out, who may see whom, and answers that never came back. Against a
   pretend Google and Outlook that keep what they're given, and a day deleted by itself the way each of them does. */
import { describe, expect, it } from "vitest";
import type { Account } from "./calAccounts.ts";
import { eventFrom } from "./calActions.ts";
import { answerRaw, changeRaw, createRaw, moveRaw, readRaw, WriteError, type How } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";

const G: Account = { connectionId: "c1", userId: "u1", provider: "google", email: "ada@people.example", token: "tg", writes: true };
const G2: Account = { ...G, connectionId: "c3", email: "ada@home.example", token: "tg2" };
const M: Account = { ...G, connectionId: "c2", provider: "microsoft", token: "tm" };
type Call = { m: string; path: string; q: Record<string, string>; auth: string; body: Raw };
type Hook = (c: Call, events: Record<string, Raw>) => Response | "lost" | null | undefined;
const WEEK = 7 * 86_400_000;
/** `gone`: days deleted by themselves. `hook`: an answer of its own; "lost" = nothing comes back. */
function world(events: Record<string, Raw>, { gone = [], hook }: { gone?: string[]; hook?: Hook } = {}) {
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
    if (x[2] === "instances" && google) return Response.json({ items: c.q.showDeleted ? [{ status: "confirmed", originalStartTime: { dateTime: "2027-07-05T08:00:00Z" } }, ...gone.map((d) => ({ status: "cancelled", originalStartTime: { dateTime: `${d}T08:00:00Z` } }))] : [] });
    // (ten weeks of them, at the hours of its first)
    if (x[2] === "instances") return Response.json({ value: Array.from({ length: 10 }, (_, i) => { const day = new Date(Date.parse(`${e.start.dateTime.slice(0, 10)}T00:00:00Z`) + i * WEEK).toISOString().slice(0, 10); return { id: `${id}_${day}`, type: "occurrence", seriesMasterId: id, isAllDay: false, originalStartTimeZone: "GMT Standard Time", start: { dateTime: `${day}T08:00:00` }, end: { dateTime: `${day}T08:30:00` } }; }).filter((o) => o.start.dateTime < c.q.endDateTime && o.end.dateTime > c.q.startDateTime) });
    if (c.m === "DELETE") { delete events[id!]; return new Response(null, { status: 204 }); }
    if (c.m === "PATCH") { events[id!] = { ...e, ...body }; return Response.json(events[id!]); }
    if (c.q.$select === "cancelledOccurrences") return Response.json({ id, cancelledOccurrences: gone.map((d) => `OID.${id}.${d}`) });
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
  it("…and when Outlook won't take one out, the copy goes and the old one stays", async () => {
    const w = world({ S: mSeries(), one: mOne("2027-07-05") }, { gone: ["2027-07-12"], hook: (c) => (c.m === "DELETE" && c.path.endsWith("new1_2027-07-12") ? Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 }) : null) });
    expect(await why(moveRaw(M, "primary", "one", { account: M, calendarId: "cal2" }, { ...w.how, which: "all" }))).toMatch(/^no/); expect(Object.keys(w.events)).toEqual(["S", "one"]);
  });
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
    await createRaw(M, "primary", { title: "Lunch", when }, { ...m.how, key }); expect(m.posted().transactionId).toBe(key);
    expect((await createRaw(M, "primary", { title: "Lunch", when }, { ...m.how, key })).id).toBe("new1"); expect(Object.keys(m.events)).toEqual(["new1"]);
    const blind = world({ x: { transactionId: key } }, { hook: (c, ev) => clash(c, ev) ?? (c.path.endsWith("/events") ? Response.json({ value: [] }) : null) });
    expect(await why(createRaw(M, "primary", { title: "Lunch", when }, { ...blind.how, key }))).toMatch(/^unavailable: .*may be in your calendar already/);
  });
  it("…unless it has been deleted since: then it's made again", async () => {
    const g = world({ [key]: gEv({ id: key, status: "cancelled" }) }, { hook: clash }), e = await createRaw(G, "primary", { title: "Lunch", when }, { ...g.how, key });
    expect(e.id).not.toBe(key); expect(g.events[e.id].summary).toBe("Lunch");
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
