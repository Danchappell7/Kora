/* Before a meeting, in the phone app: which ones the phone is told of, when, and when it's told again or told nothing. What the phone does with it: app/ci/meeting.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, CalendarWarning, ExternalEvent } from "../data/types";
const cal = vi.hoisted(() => ({ down: false, conns: 1, events: [] as unknown[], warnings: [] as unknown[], reads: 0 }));
vi.mock("../data/store", () => ({ store: {
  listCalendarConnections: async (missed?: () => void) => { cal.reads++; if (cal.down) { missed?.(); return []; } return Array.from({ length: cal.conns }, () => ({} as CalendarConnection)); },
  loadExternalEvents: async (_a: string, _b: string, missed?: () => void) => { if (cal.down) { missed?.(); return { events: [], warnings: [] }; } return { events: cal.events, warnings: cal.warnings }; },
} }));
import { __resetMeetingsForTests, keepMeetings, leadOf, meetingsIn, meetingsRead, meetRow, MOST, setMeet, stepsFor, type MeetStep } from "./beforeMeeting";
import { __resetPhoneForTests, keepPhone, leavePhone, leftElsewhere, MEET, MEETINGS, PHONE_KEPT, phonePush } from "./phoneNotices";

const MIN = 60_000, T0 = Date.parse("2026-10-05T08:00:00Z"), ADA = "ada", LINK = "https://meet.example/abc";
const ev = (id: string, mins: number, o: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title: id, start: new Date(T0 + mins * MIN).toISOString(), end: new Date(T0 + (mins + 30) * MIN).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "w", ...o });
let may: object | null, platform: string;
let steps: MeetStep[] | null, calls: string[], allowed: string, says: string, kept: Record<string, string>, seen: DocumentVisibilityState, stop: () => void;
const settle = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const read = async (events: ExternalEvent[] | null, warnings: CalendarWarning[] = [], uid = ADA) => { meetingsRead(uid, events && { events, warnings }); await settle(); };
const person = (o: object = {}) => { kept["kanbo-phone"] = JSON.stringify({ key: "k", user: ADA, api: "", id: "1", made: Date.now(), on: true, details: true, at: null, ...o }); };
const look = async (how: DocumentVisibilityState) => { seen = how; document.dispatchEvent(new Event("visibilitychange")); await settle(); };
const ids = () => steps?.map((s) => s.id.split("@")[0]);
const phoneIs = (native: boolean) => { (window as { Capacitor?: unknown }).Capacitor = !native ? undefined : { isNativePlatform: () => true, getPlatform: () => platform, nativePromise: async (p: string, m: string, o: Record<string, unknown>) => {
  calls.push(`${p}.${m}`);
  if (p === "Meeting" && m === "may") { if (!may) throw new Error("not implemented"); return may; }
  if (p === "Meeting" && m === "exact") return {};
  if (p === "Meeting") { steps = m === "set" ? o.steps as MeetStep[] : null; return { on: true }; }
  if (m === "notices") { if (o.ask) { allowed = says; calls.push("asked"); } return { state: allowed }; }
  if (m === "keep") { kept[o.key as string] = o.value as string; return {}; }
  if (m === "forget") { delete kept[o.key as string]; return {}; }
  if (m === "kept") return o.key as string in kept ? { value: kept[o.key as string] } : {};
  return {};
} }; };

beforeEach(async () => {
  vi.useFakeTimers({ now: T0 }); localStorage.clear(); steps = null; may = { on: true, exact: true }; platform = "android"; calls = []; allowed = "on"; says = "on"; kept = {}; seen = "visible"; Object.assign(cal, { down: false, conns: 1, events: [], warnings: [], reads: 0 });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  phoneIs(true); __resetPhoneForTests(); __resetMeetingsForTests(); person(); keepPhone(ADA); stop = keepMeetings(ADA); await settle();
});
afterEach(() => { stop(); phoneIs(false); delete (document as { visibilityState?: unknown }).visibilityState; vi.useRealTimers(); localStorage.clear(); });

describe("which meetings", () => {
  it("with a time, not over and not declined, soonest first", () => {
    const all = meetingsIn([ev("later", 90), ev("soon", 20), ev("all day", 60, { allDay: true, start: "2026-10-05", end: "2026-10-06" }), ev("declined, or focus time", 30, { remind: false }), ev("over", -60), ev("unreadable", 5, { start: "?" })], T0);
    expect(all.map((m) => m.title)).toEqual(["soon", "later"]);
  });
  it("once for one that's in two calendars, with the link whichever of them has it; two that only share an hour, or a name, are two", () => {
    const all = meetingsIn([ev("a", 20, { title: "Design review" }), ev("b", 20, { title: "design review ", joinUrl: LINK, calendarId: "team" }), ev("c", 20, { title: "Site visit" }), ev("d", 80, { title: "Design review" }), ev("e", 20, { title: "Design review", joinUrl: `${LINK}d` })], T0);
    expect(all.map((m) => [m.title, m.starts - T0, m.join])).toEqual([["design review", 20 * MIN, LINK], ["Site visit", 20 * MIN, undefined], ["Design review", 20 * MIN, `${LINK}d`], ["Design review", 80 * MIN, undefined]]);
  });
  it("at most forty to come; begun ones are never among those to come, and stay only for what's in the phone's list", () => {
    const all = meetingsIn([ev("on now", -10), ...Array.from({ length: 60 }, (_, i) => ev(`m${i}`, 30 + i))], T0), told = stepsFor(all, 10, true, T0);
    expect(told.filter((s) => s.at > T0)).toHaveLength(MOST); expect(told.filter((s) => s.at <= T0).map((s) => s.title)).toEqual(["on now"]); expect(told[told.length - 1].title).toBe("m39");
  });
  it("a week ahead and no further: a phone that nobody opens Kanbo on any more falls silent, and doesn't go on naming their meetings", async () => {
    const DAY = 24 * 60; await read([ev("tomorrow", DAY), ev("in a week", 7 * DAY), ev("in eight days", 8 * DAY), ev("next month", 30 * DAY)]); expect(ids()).toEqual(["tomorrow", "in a week"]);
    // (they're back: the next ones come nearer, whoever reads the calendars)
    cal.down = true; vi.setSystemTime(T0 + 2 * DAY * MIN); await look("visible"); expect(ids()).toEqual(["in a week", "in eight days"]);
  });
  it("ten minutes before is that whatever the clocks do in between, and wherever it was written", () => {
    // (the clocks go back in London on 25 October 2026 at 01:00 UTC: 09:00 there is 08:00 UTC the day before, and 09:00 the day after)
    const all = meetingsIn([ev("before", 0, { start: "2026-10-24T09:00:00+01:00", end: "2026-10-24T10:00:00+01:00" }), ev("after", 0, { start: "2026-10-26T09:00:00Z", end: "2026-10-26T10:00:00Z" }), ev("from New York", 0, { start: "2026-10-26T09:00:00-04:00", end: "2026-10-26T10:00:00-04:00" })], T0);
    expect(stepsFor(all, 10, true, Date.parse("2026-10-23T08:00:00Z")).map((s) => new Date(s.at).toISOString())).toEqual(["2026-10-24T07:50:00.000Z", "2026-10-26T08:50:00.000Z", "2026-10-26T12:50:00.000Z"]);
  });
  it("how long before: ten minutes with Kanbo's notices on, never without, or what they chose", () => {
    expect([leadOf(null, true), leadOf(null, false), leadOf({ min: 5, own: false }, true), leadOf({ min: 5, own: false }, false), leadOf({ min: 5, own: true }, false), leadOf({ min: 0, own: false }, true)]).toEqual([10, 0, 5, 0, 5, 0]);
  });
});

describe("the phone is told", () => {
  it("as soon as they've been read, and afresh each time: moved, cancelled and declined ones are gone", async () => {
    await read([ev("one", 60, { joinUrl: LINK }), ev("two", 90), ev("three", 120)]);
    expect(steps?.[0]).toEqual({ id: `one@${T0 + 60 * MIN}`, at: T0 + 50 * MIN, starts: T0 + 60 * MIN, ends: T0 + 90 * MIN, title: "one", join: LINK }); expect(ids()).toEqual(["one", "two", "three"]);
    await read([ev("one", 75), ev("three", 120, { remind: false })]); expect(steps?.map((s) => s.id)).toEqual([`one@${T0 + 75 * MIN}`]);
  });
  it("without names when they're switched off, at once", async () => {
    await read([ev("one", 60, { title: "Pay review with Leo" })]); expect(steps?.[0].title).toBe("Pay review with Leo"); person({ details: false }); window.dispatchEvent(new Event(PHONE_KEPT)); await settle(); expect(steps?.[0].title).toBe(""); expect(JSON.stringify(steps)).not.toContain("Leo");
  });
  it("nothing when nobody can be reached: what it knows stays; and a calendar that couldn't be read keeps its own", async () => {
    await read([ev("one", 60), ev("two", 90, { calendarId: "team" }), ev("three", 120, { connectionId: "c2" })]);
    cal.down = true; vi.setSystemTime(T0 + 20 * MIN); await look("hidden"); await look("visible"); await vi.advanceTimersByTimeAsync(6000); await settle();
    expect(cal.reads).toBe(1); expect(ids()).toEqual(["one", "two", "three"]);
    await read([], [{ connectionId: "c1", provider: "google", accountEmail: "", calendarId: "team", reason: "unavailable" }, { connectionId: "c2", provider: "google", accountEmail: "", reason: "reconnect" }]); expect(ids()).toEqual(["two", "three"]);
  });
  it("one that was read only so far, because it has so many, has been read: what's gone from it is gone", async () => {
    await read([ev("one", 60), ev("two", 90, { calendarId: "team" })]);
    await read([ev("one", 60)], [{ connectionId: "c1", provider: "google", accountEmail: "", calendarId: "team", reason: "unavailable", cut: true }]); expect(ids()).toEqual(["one"]);
  });
  it("back after a while it reads them itself, not after a moment, and not for somebody who doesn't want it", async () => {
    cal.events = [ev("new", 100)]; await read([ev("one", 60)]);
    await look("hidden"); await look("visible"); await vi.advanceTimersByTimeAsync(6000); expect(cal.reads).toBe(0);
    vi.setSystemTime(T0 + 10 * MIN); await look("hidden"); await look("visible"); await vi.advanceTimersByTimeAsync(6000); await settle(); expect(cal.reads).toBe(1); expect(ids()).toEqual(["new"]);
    await setMeet(0, true); await settle(); vi.setSystemTime(T0 + 30 * MIN); await look("hidden"); await look("visible"); await vi.advanceTimersByTimeAsync(6000); expect(cal.reads).toBe(1);
  });
  it("the last calendar taken away: nothing any more, and nothing kept", async () => {
    await read([ev("one", 60)]); await read(null); expect(steps).toBeNull(); expect(localStorage.getItem(MEETINGS + ADA)).toBeNull(); expect(await meetRow()).toBeNull();
  });
  it("signed out, by the button or elsewhere: nothing stays, and nothing comes back while their page still stands; the next person has only theirs", async () => {
    for (const leave of [leavePhone, leftElsewhere, async () => { delete kept["kanbo-phone"]; await leftElsewhere(); }]) {
      person(); keepPhone(ADA); await setMeet(15, false); await read([ev("Ada's", 60)]); expect(ids()).toEqual(["Ada's"]);
      calls = []; await leave(); await settle(); expect(steps).toBeNull(); expect(calls).toContain("Ring.clear"); expect(Object.keys(localStorage).filter((k) => k.startsWith(MEETINGS))).toEqual([]); expect(JSON.parse(localStorage.getItem(MEET + ADA)!)).toEqual({ min: 15, own: false });
      if (leave === leavePhone) { await read([ev("Ada's", 60)]); await look("visible"); expect(steps).toBeNull(); expect(localStorage.getItem(MEETINGS + ADA)).toBeNull(); }
    }
    stop(); person({ user: "leo" }); keepPhone("leo"); stop = keepMeetings("leo"); await read([ev("Ada's", 60)]); expect(steps).toBeNull(); await read([ev("Leo's", 60)], [], "leo"); expect(ids()).toEqual(["Leo's"]);
  });
  it("the website has none of this", async () => { stop(); phoneIs(false); calls = []; localStorage.clear(); stop = keepMeetings(ADA); await read([ev("one", 60)]); expect(calls).toEqual([]); expect(localStorage).toHaveLength(0); expect(await meetRow()).toBeNull(); });
});

describe("what they choose", () => {
  it("nobody is asked, and nothing is kept of their meetings, until they want it; then the phone asks, and they're read", async () => {
    person({ on: false }); allowed = "ask"; cal.events = [ev("one", 60)]; await read([ev("one", 60)]);
    expect(steps).toBeNull(); expect(calls).not.toContain("asked"); expect(localStorage.getItem(MEETINGS + ADA)).not.toContain("one"); expect(await meetRow()).toEqual({ choice: null, allowed: "ask", on: true, exact: true });
    expect(await setMeet(5, false)).toBe("on"); await vi.waitFor(() => expect(steps?.[0].at).toBe(T0 + 55 * MIN)); expect(calls.filter((c) => c === "asked")).toHaveLength(1);
  });
  it("what this phone does with it: its own switch for the kind, and (Android) whether it comes on time. An iPhone has neither, and isn't asked", async () => {
    await read([ev("one", 60)]); may = { on: false, exact: false }; expect(await meetRow()).toMatchObject({ on: false, exact: false }); may = { on: true, exact: false }; expect(await meetRow()).toMatchObject({ on: true, exact: false });
    may = null; expect(await meetRow()).toMatchObject({ on: true, exact: true }); platform = "ios"; may = { on: false, exact: false }; calls = []; expect(await meetRow()).toMatchObject({ on: true, exact: true }); expect(calls).not.toContain("Meeting.may");
  });
  it("a no to the phone's question keeps nothing", async () => { person({ on: false }); allowed = "ask"; says = "off"; await read([ev("one", 60)]); expect(await setMeet(5, false)).toBe("off"); expect(localStorage.getItem(MEET + ADA)).toBeNull(); expect(steps).toBeNull(); });
  it("another time, and none", async () => {
    await read([ev("one", 60)]); await setMeet(15, true); await settle(); expect(steps?.[0].at).toBe(T0 + 45 * MIN);
    await setMeet(0, true); await settle(); expect(steps).toBeNull(); expect(localStorage.getItem(MEETINGS + ADA)).not.toContain("one");
  });
  it("Kanbo's notices switched off take it along, and on again it's as it was", async () => {
    await read([ev("one", 60)]); await setMeet(15, false); await settle(); expect(JSON.parse(localStorage.getItem(MEET + ADA)!).own).toBe(true); await phonePush.disable(); await settle(); expect(steps).toBeNull(); expect(JSON.parse(localStorage.getItem(MEET + ADA)!).own).toBe(false);
    cal.events = [ev("one", 60)]; person(); await look("visible"); await vi.waitFor(() => expect(steps?.[0].at).toBe(T0 + 45 * MIN));
  });
});
