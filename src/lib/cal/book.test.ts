/* The events the page has and the changes on their way: at once, put back when refused, one after the other, and never undone by an
   answer that comes late. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarError } from "../../data/store";
import type { CalendarConnection, CalendarWarning, ExternalEvent } from "../../data/types";
import { AGAIN_MS, CalBook, OLD_MS, UNDO_MS, type CalApi } from "./book";
import type { Cal } from "./types";

const Z = "Europe/London", conn: CalendarConnection = { id: "c", provider: "google", accountEmail: "ada@people.example", selectedCalendars: null, canWrite: true };
const cal: Cal = { key: "c|primary", connectionId: "c", calendarId: "primary", name: "Ada", color: "#3f7fe0", provider: "google", accountEmail: "ada@people.example", primary: true, canWrite: true };
const team: Cal = { ...cal, key: "c|team", calendarId: "team", name: "Team", color: "#2e9d6a", primary: false };
const ev = (id: string, day: string, over: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, ref: id, etag: "1", title: id, start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, allDay: false, provider: "google", connectionId: "c", calendarId: "primary", calendarName: "Ada", color: "#3f7fe0", canEdit: true, ...over });
/** an answer that comes when the test says so */
function later<T>() { let ok!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; }
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

let server: Record<string, ExternalEvent[]>, warnings: CalendarWarning[], book: CalBook, told: number;
const api = { read: vi.fn(), create: vi.fn(), change: vi.fn(), move: vi.fn(), answer: vi.fn(), one: vi.fn(), removal: vi.fn(), sender: vi.fn(), busy: vi.fn(), allow: vi.fn() };
const sent = vi.fn();
const open = async (...months: string[]) => { book.open(Z, [conn]); book.want(months.length ? months : ["2027-03"]); await tick(); };
const titles = () => book.events.map((e) => e.title).sort();
const one = (id: string) => book.events.find((e) => e.id === id);
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2027-03-03T09:00:00Z"));
  server = { "2027-03": [ev("a", "2027-03-10"), ev("b", "2027-03-11")], "2027-04": [ev("z", "2027-04-02")] }; warnings = []; told = 0; sent.mockReset().mockResolvedValue({ ok: true });
  for (const f of Object.values(api)) f.mockReset();
  api.read.mockImplementation(async (from: string) => ({ events: server[new Date(Date.parse(from) + 86_400_000).toISOString().slice(0, 7)] ?? [], warnings }));
  api.change.mockImplementation(async (e: ExternalEvent, p: { title?: string }) => ({ event: { ...e, ...p, etag: `${+e.etag! + 1}`, calendarName: undefined, color: undefined }, series: false }));
  api.sender.mockResolvedValue(sent); api.removal.mockImplementation((e: ExternalEvent, h: object) => ({ ref: e.ref, etag: e.etag, ...h }));
  book = new CalBook(api as unknown as CalApi, () => { told++; }); book.cals = new Map([[cal.key, cal], [team.key, team]]); book.writes = true;
});
afterEach(() => { book.leave(); vi.useRealTimers(); });

describe("reading", () => {
  it("by month, each once, in the page's zone; again when it's old or somebody's back", async () => {
    await open("2027-03", "2027-04");
    expect(api.read.mock.calls).toEqual([["2027-03-01T00:00:00.000Z", "2027-03-31T23:00:00.000Z"], ["2027-03-31T23:00:00.000Z", "2027-04-30T23:00:00.000Z"]]);
    expect(titles()).toEqual(["a", "b", "z"]);
    book.want(["2027-03"]); book.renew(AGAIN_MS); await tick(); expect(api.read).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(AGAIN_MS); book.renew(OLD_MS); expect(api.read).toHaveBeenCalledTimes(2);
    server["2027-03"] = [ev("a", "2027-03-10", { title: "new" })]; book.renew(AGAIN_MS); expect(titles()).toEqual(["a", "b", "z"]);   // (old ones shown meanwhile)
    await tick(); expect(titles()).toEqual(["new", "z"]);
  });
  it("what couldn't be read keeps what it had: all of it, or one calendar's", async () => {
    server["2027-03"] = [ev("a", "2027-03-10"), ev("t", "2027-03-10", { calendarId: "team" })]; await open();
    api.read.mockRejectedValueOnce(new Error("offline")); await book.refresh(); expect(titles()).toEqual(["a", "t"]); expect(book.warnings).toEqual([]);
    server["2027-03"] = []; warnings = [{ connectionId: "c", provider: "google", accountEmail: "ada@people.example", calendarId: "team", reason: "timeout" }];
    await book.refresh(); expect(titles()).toEqual(["t"]); expect(book.warnings).toEqual(warnings);
    warnings = [{ ...warnings[0], reason: "unavailable", cut: true }]; await book.refresh(); expect(titles()).toEqual([]);
  });
  it("nothing read at all says so, and is tried again", async () => {
    api.read.mockRejectedValueOnce(new Error("offline")); await open();
    expect(book.has("2027-03")).toBe(true); expect(book.warnings).toMatchObject([{ connectionId: "c", reason: "unavailable" }]);
    book.renew(OLD_MS); await tick(); expect(titles()).toEqual(["a", "b"]); expect(book.warnings).toEqual([]);
  });
  it("somebody else's accounts show nothing of these; other calendars of the same one are read again over what's there", async () => {
    await open(); book.open(Z, [{ ...conn, selectedCalendars: [] }]); expect(titles()).toEqual(["a", "b"]);
    server["2027-03"] = []; book.want(["2027-03"]); await tick(); expect(titles()).toEqual([]);
    server["2027-03"] = [ev("a", "2027-03-10")]; await book.refresh();
    book.open(Z, [{ ...conn, id: "d" }]); expect([book.events, book.has("2027-03")]).toEqual([[], false]);
  });
});

describe("a change", () => {
  it("shows at once, is answered with their own version, and the app is told", async () => {
    await open(); const going = book.change(one("a")!, { title: "Later" }); expect(one("a")!.title).toBe("Later"); expect(told).toBe(0);
    const made = await going; expect(made).toMatchObject({ title: "Later", etag: "2", calendarName: "Ada", color: "#3f7fe0" }); expect(one("a")).toEqual(made); expect(told).toBe(1);
  });
  it("is put back when it's refused, in the server's words; the page is read again when somebody else changed it", async () => {
    await open(); api.change.mockRejectedValueOnce(new CalendarError("Not yours to change.", 403, "no"));
    await expect(book.change(one("a")!, { title: "Later" })).rejects.toThrow("Not yours to change."); expect(one("a")!.title).toBe("a"); expect(api.read).toHaveBeenCalledTimes(1);
    server["2027-03"] = [ev("a", "2027-03-10", { title: "theirs", etag: "9" })]; api.change.mockRejectedValueOnce(new CalendarError("Somebody changed it.", 409, "changed"));
    await expect(book.change(one("a")!, { title: "Later" })).rejects.toThrow("Somebody changed it."); await tick(); expect(one("a")!.title).toBe("theirs");
    api.change.mockRejectedValueOnce(new TypeError("Failed to fetch")); await expect(book.change(one("a")!, { title: "x" })).rejects.toThrow(/Couldn't reach your calendar/);
  });
  it("two to the same event go one after the other, the second with the first's answer; a refused first leaves the second", async () => {
    await open(); const first = later<unknown>(); api.change.mockImplementationOnce(() => first.p);
    const a = book.change(one("a")!, { title: "one" }), b = book.change(one("a")!, { location: "Room 2" }), c = book.change(one("b")!, { title: "beside" });
    await tick(); expect(api.change).toHaveBeenCalledTimes(2); expect(one("a")).toMatchObject({ title: "one", location: "Room 2" }); await c;
    first.ok({ event: ev("a", "2027-03-10", { title: "one", etag: "7" }), series: false }); await a; await b;
    expect(api.change.mock.calls[2][0]).toMatchObject({ etag: "7", title: "one" });
    api.change.mockRejectedValueOnce(new CalendarError("No.", 403, "no")); const no = book.change(one("a")!, { title: "no" }), yes = book.change(one("a")!, { free: true });
    await expect(no).rejects.toThrow("No."); await yes; expect(api.change.mock.calls[4][1]).toEqual({ free: true });
  });
  it("a month asked for before it and answered after doesn't undo it", async () => {
    await open(); const slow = later<unknown>(); api.read.mockImplementationOnce(() => slow.p); const again = book.refresh(); await tick();
    await book.change(one("a")!, { title: "Later" }); slow.ok({ events: [ev("a", "2027-03-10"), ev("b", "2027-03-11")], warnings: [] }); await again;
    expect(titles()).toEqual(["Later", "b"]);
    // …and one asked for afterwards says how it is
    await book.refresh(); expect(titles()).toEqual(["a", "b"]);
  });
  it("an older answer about a month never replaces a newer one", async () => {
    await open(); const slow = later<unknown>(); api.read.mockImplementationOnce(() => slow.p); const old = book.refresh(); await tick();
    server["2027-03"] = [ev("n", "2027-03-10")]; await book.refresh(); slow.ok({ events: [ev("a", "2027-03-10")], warnings: [] }); await old; expect(titles()).toEqual(["n"]);
  });
  it("into another month it stays in sight while only one of the two is read again", async () => {
    await open("2027-03", "2027-04"); const to = { start: "2027-04-05T09:00:00Z", end: "2027-04-05T10:00:00Z", tz: Z };
    api.change.mockImplementationOnce(async (e: ExternalEvent) => ({ event: { ...e, start: to.start, end: to.end }, series: false })); await book.change(one("a")!, { when: to });
    server["2027-03"] = [ev("b", "2027-03-11")]; book.want(["2027-03"]); vi.advanceTimersByTime(OLD_MS); book.renew(OLD_MS); await tick();
    expect(one("a")!.start).toBe(to.start);
  });
  it("for a whole series shows on all its days, and everything is read again after it, not during", async () => {
    server["2027-03"] = [ev("s1", "2027-03-10", { series: "S" }), ev("s2", "2027-03-17", { series: "S" })]; await open();
    const slow = later<unknown>(); api.change.mockImplementationOnce(() => slow.p);
    const going = book.change(one("s1")!, { title: "All" }, { which: "all" }); expect(titles()).toEqual(["All", "All"]);
    vi.advanceTimersByTime(OLD_MS); book.renew(OLD_MS); await tick(); expect(api.read).toHaveBeenCalledTimes(1);
    const next = later<unknown>(); api.read.mockReset().mockImplementation(() => next.p);
    slow.ok({ event: ev("s1", "2027-03-10", { series: "S", title: "All" }), series: true }); await going; await tick();
    expect(api.read).toHaveBeenCalled(); expect(titles()).toEqual(["All", "All"]);   // (still, until they've been read)
    const after = book.change(one("s2")!, { title: "x" }); await tick(); expect(api.change).toHaveBeenCalledTimes(1);   // (its version is a new one by now)
    next.ok({ events: [ev("s1", "2027-03-10", { series: "S", title: "All", etag: "5" }), ev("s2", "2027-03-17", { series: "S", title: "All", etag: "5" })], warnings: [] });
    await after; expect(api.change.mock.calls[1][0]).toMatchObject({ id: "s2", etag: "5" });
  });
  it("something new is there at once, and can be changed before it has an id of its own", async () => {
    await open(); const slow = later<ExternalEvent>(); api.create.mockImplementationOnce(() => slow.p);
    const made = book.create(cal, { title: "Lunch", when: { start: "2027-03-12T12:00:00Z", end: "2027-03-12T13:00:00Z", tz: Z } }), shown = book.events.find((e) => e.title === "Lunch")!;
    expect(shown).toMatchObject({ canEdit: true, color: "#3f7fe0" }); const moved = book.change(shown, { title: "Long lunch" }); expect(one(shown.id)!.title).toBe("Long lunch");
    slow.ok(ev("real", "2027-03-12", { title: "Lunch" })); expect((await made).id).toBe("real"); expect(titles()).toEqual(["Long lunch", "a", "b"]); await moved;
    expect(api.change.mock.calls[0][0]).toMatchObject({ id: "real", ref: "real" }); expect(titles()).toEqual(["Long lunch", "a", "b"]);
    api.create.mockRejectedValueOnce(new CalendarError("No.", 403, "no")); await expect(book.create(cal, { title: "x", when: { day: "2027-03-12", endDay: "2027-03-12" } })).rejects.toThrow("No."); expect(titles()).not.toContain("x");
  });
  it("that may have gone through though no answer came is looked at again, whatever it was", async () => {
    await open(); const lost = [new CalendarError("Google didn't answer, so Kanbo can't tell.", 502, "unavailable"), new TypeError("Failed to fetch")];
    for (const [i, x] of lost.entries()) {
      server["2027-03"] = [ev("a", "2027-03-10", { title: `done ${i}`, etag: `${i + 5}` }), ev("b", "2027-03-11")]; api.change.mockRejectedValueOnce(x);
      await expect(book.change(one("a")!, { title: "Later" })).rejects.toThrow(); await tick(); expect(one("a")!.title).toBe(`done ${i}`);
    }
    server["2027-03"] = [ev("b", "2027-03-11")]; sent.mockRejectedValueOnce(lost[1]); const gone = book.remove(one("a")!); await tick(); vi.advanceTimersByTime(UNDO_MS);
    await expect(gone.sent).rejects.toThrow(/Couldn't reach your calendar/); await tick(); expect(titles()).toEqual(["b"]);
    // (a plain no says nothing was done)
    const reads = api.read.mock.calls.length; api.change.mockRejectedValueOnce(new CalendarError("No.", 403, "no")); await expect(book.change(one("b")!, { title: "x" })).rejects.toThrow("No."); await tick(); expect(api.read).toHaveBeenCalledTimes(reads);
  });
  it("something new goes under the same id when it's asked for again because no answer came, and under its own otherwise", async () => {
    await open(); const lunch = { title: "Lunch", when: { start: "2027-03-12T12:00:00Z", end: "2027-03-12T13:00:00Z", tz: Z } }, keys = () => api.create.mock.calls.map((c) => c[3] as string), none = new TypeError("Failed to fetch");
    const made = ev("real", "2027-03-12", { title: "Lunch" });
    api.create.mockRejectedValueOnce(none).mockRejectedValueOnce(none).mockResolvedValue(made);
    server["2027-03"] = [made]; await expect(book.create(cal, lunch)).rejects.toThrow(); await tick(); expect(titles()).toEqual(["Lunch"]);   // (it was made)
    await expect(book.create(cal, { ...lunch })).rejects.toThrow(); await book.create(cal, { ...lunch }); await tick(); expect(titles()).toEqual(["Lunch"]);
    expect(keys()[0]).toMatch(/^[0-9a-f]{32}$/); expect(new Set(keys()).size).toBe(1);
    // the same again on purpose, another one, and much later
    await book.create(cal, lunch); await book.create(team, lunch); expect(new Set(keys()).size).toBe(3);
    api.create.mockRejectedValueOnce(none); await expect(book.create(cal, lunch)).rejects.toThrow(); vi.advanceTimersByTime(3_600_000); await book.create(cal, lunch); expect(new Set(keys()).size).toBe(5);
    api.create.mockRejectedValueOnce(new CalendarError("No.", 403, "no")); await expect(book.create(cal, lunch)).rejects.toThrow(); await book.create(cal, lunch); expect(new Set(keys()).size).toBe(7);
  });
  it("another calendar, and an answer", async () => {
    await open(); api.move.mockResolvedValueOnce({ event: ev("a2", "2027-03-10", { title: "a", calendarId: "team", calendarName: undefined, color: undefined }), series: false });
    const going = book.moveTo(one("a")!, team); expect(one("a")).toMatchObject({ calendarName: "Team", color: "#2e9d6a" }); expect(await going).toMatchObject({ id: "a2", calendarName: "Team" }); expect(book.events.filter((e) => e.title === "a")).toHaveLength(1);
    api.answer.mockResolvedValueOnce(ev("b", "2027-03-11", { mine: "no" })); const said = book.answer(one("b")!, "no", { note: "Away" }); expect(one("b")!.mine).toBe("no"); await said; expect(api.answer.mock.calls[0].slice(1)).toEqual(["no", { note: "Away" }]);
  });
  it("everything about one event is kept, unless it was changed meanwhile", async () => {
    await open(); api.one.mockResolvedValueOnce(ev("a", "2027-03-10", { repeat: null, description: "All of it" })); await book.details(one("a")!); expect(one("a")!.description).toBe("All of it");
    const slow = later<ExternalEvent>(); api.one.mockImplementationOnce(() => slow.p); const asked = book.details(one("a")!); await book.change(one("a")!, { title: "Later" });
    slow.ok(ev("a", "2027-03-10")); await asked; expect(one("a")!.title).toBe("Later");
  });
  it("with a calendar function that only reads, nothing is tried", async () => {
    await open(); book.writes = false; await expect(book.change(one("a")!, { title: "x" })).rejects.toThrow("Kanbo can only read your calendars for now."); await expect(book.remove(one("a")!).sent).rejects.toThrow(/only read/);
    expect(await book.details(one("a")!)).toBe(one("a")); expect(titles()).toEqual(["a", "b"]); expect(api.change).not.toHaveBeenCalled();
  });
  it("one that goes somewhere and comes back has its first id again, and can be changed again", async () => {
    await open();
    api.move.mockImplementation(async (e: ExternalEvent, to: Cal) => ({ event: { ...e, id: to === team ? "t" : "a", ref: to === team ? "t" : "a", calendarId: to.calendarId }, series: false }));
    const there = await book.moveTo(one("a")!, team); const back = await book.moveTo(there, cal); expect(back.id).toBe("a");
    await book.change(back, { title: "Home again" }); expect(titles()).toEqual(["Home again", "b"]);
  });
});

describe("a deletion", () => {
  it("is gone from the page at once, and from the calendar a few seconds later", async () => {
    await open(); const gone = book.remove(one("a")!, { which: "this", tell: true }); expect(titles()).toEqual(["b"]);
    await tick(); vi.advanceTimersByTime(UNDO_MS - 1); await tick(); expect(sent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); await gone.sent; expect(sent).toHaveBeenCalledWith("delete", { ref: "a", etag: "1", which: "this", tell: true }, false); expect(titles()).toEqual(["b"]); expect(gone.undo()).toBe(false); expect(told).toBe(1);
  });
  it("can be taken back until then, truly: nothing was sent", async () => {
    await open(); const gone = book.remove(one("a")!); await tick(); expect(gone.undo()).toBe(true); expect(titles()).toEqual(["a", "b"]); await gone.sent; vi.advanceTimersByTime(60_000); await tick(); expect(sent).not.toHaveBeenCalled();
  });
  it("comes back when it's refused, and says why", async () => {
    await open(); sent.mockRejectedValueOnce(new CalendarError("Only Ada can delete it.", 403, "no")); const gone = book.remove(one("a")!); await tick(); vi.advanceTimersByTime(UNDO_MS);
    await expect(gone.sent).rejects.toThrow("Only Ada can delete it."); expect(titles()).toEqual(["a", "b"]);
  });
  it("goes at once when the page is closed, in time for the browser to send it", async () => {
    await open(); const gone = book.remove(one("a")!); await tick(); window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveBeenCalledWith("delete", expect.objectContaining({ ref: "a" }), true); await gone.sent; expect(gone.undo()).toBe(false); vi.advanceTimersByTime(60_000); await tick(); expect(sent).toHaveBeenCalledTimes(1);
  });
  it("goes before somebody signs out, after what was on its way already, and that's waited for", async () => {
    await open(); const first = later<unknown>(), end = later<unknown>(); api.change.mockImplementationOnce(() => first.p); sent.mockImplementationOnce(() => end.p);
    const change = book.change(one("a")!, { title: "Later" }), gone = book.remove(one("a")!); let done = false; const out = book.finish().then(() => { done = true; });
    await tick(); expect(sent).not.toHaveBeenCalled(); first.ok({ event: ev("a", "2027-03-10", { etag: "7" }), series: false }); await change; await tick();
    expect(sent).toHaveBeenCalledWith("delete", expect.objectContaining({ ref: "a", etag: "7" }), false); expect(done).toBe(false); end.ok({ ok: true }); await out; await gone.sent; expect(gone.undo()).toBe(false);
    sent.mockRejectedValueOnce(new Error("offline")); const other = book.remove(one("b")!); await book.finish(); await expect(other.sent).rejects.toThrow();
  });
  it("isn't back while it waits, whatever is read meanwhile; afterwards it's read", async () => {
    await open(); const gone = book.remove(one("a")!); await book.refresh(); expect(titles()).toEqual(["b"]); server["2027-03"] = [ev("b", "2027-03-11")]; vi.advanceTimersByTime(UNDO_MS); await gone.sent; await book.refresh(); expect(titles()).toEqual(["b"]);
  });
});
