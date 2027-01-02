/* An event by its words: what's here already at once, and the calendars after a pause (find.ts). */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarError, store } from "../../data/store";
import type { CalendarConnection, ExternalEvent } from "../../data/types";
import { CALENDAR_CHANGED } from "../calendars";
import { calApi } from "./api";
import { finishCalendar } from "./atSignOut";
import { ASK_MS, forgetAll, foundIn, foundWhen, lookIn, useFindEvents, type Seen } from "./find";

const NOW = Date.parse("2027-01-05T12:00:00Z"), DAY = 86_400_000;
const conn = (id: string, cals?: string[]): CalendarConnection => ({ id, provider: "google", accountEmail: "ada@people.example", selectedCalendars: cals ? cals.map((c) => ({ id: c, name: c, color: "#2e9d6a", primary: c === "main" })) as CalendarConnection["selectedCalendars"] : null });
const ev = (id: string, title: string, d: number, more: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title, start: new Date(NOW + d * DAY).toISOString(), end: new Date(NOW + d * DAY + 3_600_000).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "main", color: "#3f7fe0", ...more });
const seen = (p: Partial<Seen> = {}): Seen => ({ connections: [conn("c1")], hidden: new Set(), colors: {}, names: new Map(), now: NOW, zone: "Europe/London", ...p });
const ids = (l: { e: ExternalEvent }[]) => l.map((f) => f.e.id);

describe("which events say the words", () => {
  const ada = { email: "ada@people.example", name: "Ada Moss" }, me = { email: "me@people.example", name: "Gus Lee", self: true as const };
  it("every word, in the title, the place, and the names and addresses of the others", () => {
    const e = ev("a", "Café plans", 1, { location: "Studio 3", attendees: [me, ada, { email: "zoe@people.example", name: "" }] });
    const names = new Map([["zoe@people.example", "Zoë Hart"]]), on = (...t: string[]) => foundIn([e], [], t, seen({ names }));
    for (const t of [["cafe"], ["studio", "plans"], ["people.example"], ["moss", "cafe"], ["zoe", "hart"]]) expect(on(...t), t.join()).toHaveLength(1);
    expect(on("lunch")).toEqual([]); expect(on("cafe", "lunch")).toEqual([]); expect(on("gus")).toEqual([]);   // (your own name is in all of them)
    expect(on("moss")[0].who).toBe("Ada Moss"); expect(on("zoe", "plans")[0].who).toBe("Zoë Hart"); expect(on("plans")[0].who).toBeUndefined();
  });
  it("what the calendars say counts as it is (the words may stand in the notes), but not when it's only your own name", () => {
    expect(ids(foundIn([], [ev("a", "Plans", 1)], ["lunch"], seen()))).toEqual(["a"]);
    expect(foundIn([], [ev("a", "Plans", 1, { attendees: [me, ada] })], ["gus"], seen())).toEqual([]);
  });
  it("those to come first, the soonest first; then those that have been, the latest first; one that's on counts as to come", () => {
    expect(ids(foundIn([ev("old", "A", -300), ev("far", "A", 90), ev("last", "A", -1), ev("on", "A", -0.01), ev("next", "A", 2)], [], ["a"], seen()))).toEqual(["on", "next", "far", "last", "old"]);
  });
  it("whole days go by their dates, in somebody's own zone", () => {
    // (Friday 1 January, 20:48 in Los Angeles: in Greenwich it's the 2nd)
    const now = Date.parse("2027-01-02T04:48:00Z"), day = (d: string, to: string, series?: string) => ev(d, "Inventory", 0, { allDay: true, start: d, end: to, series }), all = [day("2026-12-29", "2026-12-30"), day("2027-01-01", "2027-01-02"), day("2027-01-08", "2027-01-09"), day("2027-01-15", "2027-01-16")], on = (zone: string, l = all) => ids(foundIn([], l, ["inventory"], seen({ now, zone })));
    expect(on("America/Los_Angeles")).toEqual(["2027-01-01", "2027-01-08", "2027-01-15", "2026-12-29"]); expect(on("Europe/London")).toEqual(["2027-01-08", "2027-01-15", "2027-01-01", "2026-12-29"]);
    expect(on("America/Los_Angeles", all.map((e) => ({ ...e, series: "s" })))).toEqual(["2027-01-01", "2027-01-08", "2026-12-29"]);
    // (in Auckland it's 2 January an hour after midnight, and in Greenwich still the 1st)
    expect(ids(foundIn([], all.map((e) => ({ ...e, series: "s" })), ["inventory"], seen({ now: Date.parse("2027-01-01T12:00:00Z"), zone: "Pacific/Auckland" })))).toEqual(["2027-01-08", "2027-01-15", "2027-01-01"]);
    // (tonight at 21:00 comes before tomorrow, and one that Outlook ends with an hour is the same)
    expect(on("America/Los_Angeles", [day("2027-01-02", "2027-01-03"), ev("tonight", "Inventory", 0, { start: "2027-01-02T05:00:00Z", end: "2027-01-02T06:00:00Z" }), day("2026-12-31", "2027-01-01T00:00:00.0000000Z")])).toEqual(["tonight", "2027-01-02", "2026-12-31"]);
  });
  it("each once: from here and from there, and from two accounts under two ids", () => {
    expect(ids(foundIn([ev("a", "Lunch", 1)], [ev("a", "Lunch", 1), ev("b", "Lunch", 1, { connectionId: "c2" }), ev("c", "Lunch", 2)], ["lunch"], seen({ connections: [conn("c1"), conn("c2")] })))).toEqual(["a", "c"]);
  });
  it("of one that repeats, the last and the next two", () => { expect(ids(foundIn([-14, -7, 7, 14, 21].map((d) => ev(`s${d}`, "Club", d, { series: "s" })), [], ["club"], seen()))).toEqual(["s7", "s14", "s-7"]); });
  it("not from a calendar that's hidden here, unless it's in another one too, and never from an account that's gone", () => {
    const hidden = new Set(["c1|main"]);
    expect(foundIn([ev("a", "Lunch", 1)], [ev("b", "Lunch", 2)], ["lunch"], seen({ hidden }))).toEqual([]);
    expect(foundIn([ev("a", "Lunch", 1, { also: ["c1|shop"] })], [], ["lunch"], seen({ hidden, connections: [conn("c1", ["main", "shop"])], colors: { "c1|shop": "#a35bc4" } }))[0].color).toBe("#a35bc4");
    expect(foundIn([ev("a", "Lunch", 1, { connectionId: "gone" })], [], ["lunch"], seen())).toEqual([]);
  });
  it("one you've said no to comes, marked", () => { expect(foundIn([ev("a", "Lunch", 1, { mine: "no" })], [], ["lunch"], seen())[0].no).toBe(true); });
  it("when it is, in somebody's own zone and clock", () => {
    const w = (e: ExternalEvent, twelve = false, zone = "Europe/London") => foundWhen(e, zone, "2027-01-05", twelve);
    expect(w(ev("a", "A", 0))).toBe("Today, 12:00"); expect(w(ev("a", "A", 7), true)).toBe("Tue 12 Jan, 12 PM"); expect(w(ev("a", "A", -330))).toBe("Mon 9 Feb 2026, 12:00"); expect(w(ev("a", "A", 0), false, "Pacific/Auckland")).toBe("Tomorrow, 01:00");
    expect(w(ev("a", "A", 0, { allDay: true, start: "2027-01-12", end: "2027-01-13" }), false, "America/Los_Angeles")).toBe("Tue 12 Jan, whole day"); expect(w(ev("a", "A", 0, { allDay: true, start: "2027-01-12", end: "2027-01-15" }))).toBe("Tue 12 Jan to Thu 14 Jan");
  });
});

describe("while somebody types", () => {
  const find = vi.spyOn(calApi, "find");
  const said = (...events: ExternalEvent[]) => ({ events, warnings: [], more: false });
  const nobody = { loaded: [] as ExternalEvent[], connections: [conn("c1")], me: "u1", names: new Map<string, string>(), hidden: new Set<string>(), colors: {} };
  const type = (text: string, more: Partial<typeof nobody> = {}) => renderHook((p: { text: string }) => useFindEvents({ ...nobody, ...more, active: true, ...p }), { initialProps: { text } });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); forgetAll(); find.mockReset(); find.mockResolvedValue(said()); });
  afterEach(() => { vi.useRealTimers(); });

  it("what's here at once: what the Calendar has read, and what Today has", () => {
    lookIn(() => [ev("cal", "Lunch", 30)]); const h = type("lunch", { loaded: [ev("today", "Lunch", 0.1)] });
    expect(ids(h.result.current.rows)).toEqual(["today", "cal"]); expect(h.result.current.asking).toBe(true); expect(find).not.toHaveBeenCalled();
  });
  it("the calendars a moment after the last letter, once", async () => {
    find.mockResolvedValue(said(ev("far", "Long lunch", -300))); const h = type("lu"); await pass(ASK_MS - 50); h.rerender({ text: "lunch" }); await pass(ASK_MS - 50); expect(find).not.toHaveBeenCalled();
    await pass(50); expect(find.mock.calls).toEqual([["lunch", "2027-01-05"]]); expect(ids(h.result.current.rows)).toEqual(["far"]); expect(h.result.current.asking).toBe(false);
  });
  it("the same words aren't asked twice, until an event changes or somebody signs out", async () => {
    const h = type("lunch"); await pass(ASK_MS); h.rerender({ text: "lunch " }); await pass(ASK_MS); h.unmount(); const again = type("LUNCH"); await pass(ASK_MS); expect(find).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event(CALENDAR_CHANGED)); }); await pass(ASK_MS); expect(find).toHaveBeenCalledTimes(2);
    await act(async () => { await finishCalendar(); }); again.unmount(); type("lunch"); await pass(ASK_MS); expect(find).toHaveBeenCalledTimes(3);
  });
  it("an older answer never takes the place of a newer one", async () => {
    let late!: (v: Awaited<ReturnType<typeof calApi.find>>) => void; find.mockImplementationOnce(() => new Promise((r) => { late = r; })); find.mockResolvedValueOnce(said(ev("new", "Lunch club", 1)));
    const h = type("lunch"); await pass(ASK_MS); h.rerender({ text: "club" }); await pass(ASK_MS); expect(ids(h.result.current.rows)).toEqual(["new"]);
    await act(async () => { late(said(ev("old", "Lunch", 2))); }); expect(ids(h.result.current.rows)).toEqual(["new"]);
  });
  it("an answer that comes after signing out is nobody's", async () => {
    let late!: (v: Awaited<ReturnType<typeof calApi.find>>) => void; find.mockImplementationOnce(() => new Promise((r) => { late = r; }));
    const h = type("lunch"); await pass(ASK_MS); h.unmount(); await act(async () => { await finishCalendar(); late(said(ev("old", "Lunch", 2))); }); find.mockImplementation(() => new Promise(() => undefined));
    expect(type("lunch", { me: "u2" }).result.current.rows).toEqual([]);
  });
  it("and one from before an event changed isn't kept either: they're asked again", async () => {
    const late: ((v: Awaited<ReturnType<typeof calApi.find>>) => void)[] = []; find.mockImplementation(() => new Promise((r) => { late.push(r); })); const h = type("lunch"); await pass(ASK_MS);
    act(() => { window.dispatchEvent(new Event(CALENDAR_CHANGED)); }); await act(async () => { late[0](said(ev("old", "Lunch", 2))); }); h.rerender({ text: "lunch " }); expect(h.result.current.rows).toEqual([]);
  });
  it("a calendar function that can't look yet isn't asked again, and nothing is said of it", async () => {
    find.mockResolvedValue(null); const h = type("lunch", { loaded: [ev("a", "Lunch", 1)] }); await pass(ASK_MS); expect(h.result.current).toMatchObject({ trouble: null, asking: false }); expect(ids(h.result.current.rows)).toEqual(["a"]);
    h.rerender({ text: "lunches" }); await pass(ASK_MS * 2); expect(find).toHaveBeenCalledTimes(1);
  });
  it("nobody answers: it's said, what was found stays, and the next time it's asked again", async () => {
    find.mockRejectedValueOnce(new Error("offline")); const h = type("lunch", { loaded: [ev("a", "Lunch", 1)] }); await pass(ASK_MS);
    expect(h.result.current).toMatchObject({ trouble: "silent", asking: false }); expect(ids(h.result.current.rows)).toEqual(["a"]);
    h.rerender({ text: "lunch c" }); await pass(ASK_MS); h.rerender({ text: "lunch" }); await pass(ASK_MS); expect(h.result.current.trouble).toBeNull(); expect(find).toHaveBeenCalledTimes(3);
  });
  it("some of them don't answer: that's said too", async () => {
    find.mockResolvedValue({ events: [], more: false, warnings: [{ connectionId: "c1", provider: "google", accountEmail: "", reason: "timeout" }] }); const h = type("lunch"); await pass(ASK_MS); expect(h.result.current.trouble).toBe("part");
  });
  it("nobody is asked without a calendar, for one letter, for an essay, or for a question to Kanbo", async () => {
    type("lunch", { connections: [], loaded: [ev("a", "Lunch", 1)] }); for (const t of ["l", "x".repeat(90), "when is lunch?"]) type(t); await pass(ASK_MS * 2); expect(find).not.toHaveBeenCalled();
    expect(type("lunch", { connections: [], loaded: [ev("a", "Lunch", 1)] }).result.current.rows).toEqual([]);
  });
});

it("the live function's \"unknown action\" is null; anything else is an error; and the words go in the body", async () => {
  vi.restoreAllMocks(); const send = vi.fn(async (): Promise<Record<string, unknown>> => { throw new CalendarError("unknown action", 400); }); vi.spyOn(store, "calendarSender").mockResolvedValue(send);
  expect(await calApi.find("lunch", "2027-01-05")).toBeNull(); expect(send).toHaveBeenCalledWith("find", { q: "lunch", today: "2027-01-05" });
  send.mockRejectedValueOnce(new CalendarError("Type two letters or more.", 400, "words")); await expect(calApi.find("l", "2027-01-05")).rejects.toThrow("Type two"); send.mockRejectedValueOnce(new TypeError("Failed to fetch")); await expect(calApi.find("lunch", "2027-01-05")).rejects.toThrow(/Couldn't reach/);
});
