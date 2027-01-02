/* The events the page has and the changes on their way: at once, put back when refused, one after the other, and never undone by an
   answer that comes late. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarError } from "../../data/store";
import type { CalendarConnection, CalendarWarning, ExternalEvent } from "../../data/types";
import { AGAIN_MS, CalBook, OLD_MS, type CalApi } from "./book";
import { addDays, addMonths } from "./days";
import type { Cal, EventInput, SendHow } from "./types";

const Z = "Europe/London", conn: CalendarConnection = { id: "c", provider: "google", accountEmail: "ada@people.example", selectedCalendars: null, canWrite: true };
const cal: Cal = { key: "c|primary", connectionId: "c", calendarId: "primary", name: "Ada", color: "#3f7fe0", provider: "google", accountEmail: "ada@people.example", primary: true, canWrite: true };
const team: Cal = { ...cal, key: "c|team", calendarId: "team", name: "Team", color: "#2e9d6a", primary: false };
const ev = (id: string, day: string, over: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, ref: id, etag: "1", title: id, start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, allDay: false, provider: "google", connectionId: "c", calendarId: "primary", calendarName: "Ada", color: "#3f7fe0", canEdit: true, ...over });
/** an answer that comes when the test says so */
function later<T>() { let ok!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; }
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

let server: Record<string, ExternalEvent[]>, warnings: CalendarWarning[], book: CalBook, told: number;
const api = { read: vi.fn(), made: vi.fn(), create: vi.fn(), change: vi.fn(), move: vi.fn(), answer: vi.fn(), one: vi.fn(), removal: vi.fn(), sender: vi.fn(), busy: vi.fn(), allow: vi.fn() };
const sent = vi.fn();
const open = async (...months: string[]) => { book.open(Z, [conn]); book.want(months.length ? months : ["2027-03"]); await tick(); };
/** another page, with nothing known */
const again = () => { const b = new CalBook(api as unknown as CalApi, () => { told++; }); b.cals = new Map([[cal.key, cal], [team.key, team]]); b.writes = true; return b; };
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
afterEach(() => { book.leave(); window.dispatchEvent(new Event("pageshow")); vi.useRealTimers(); });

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
  it("other months somebody asks about are read too, once, kept as fresh, and let go; only what was read has been looked at", async () => {
    await open(); book.also(["2027-04", "2027-03"]); expect([book.looked("2027-03"), book.looked("2027-04")]).toEqual([true, false]); await tick(); expect(api.read).toHaveBeenCalledTimes(2); expect(book.looked("2027-04")).toBe(true); expect(titles()).toEqual(["a", "b", "z"]);
    book.also(["2027-04"]); await tick(); expect(api.read).toHaveBeenCalledTimes(2); vi.advanceTimersByTime(OLD_MS); book.renew(OLD_MS); await tick(); expect(api.read).toHaveBeenCalledTimes(4); book.also([]); vi.advanceTimersByTime(OLD_MS); book.renew(OLD_MS); await tick(); expect(api.read).toHaveBeenCalledTimes(5);
  });
  it("a month that couldn't be read hasn't been looked at, and with one calendar missing it has; without accounts there's nothing to look at", async () => {
    expect(book.looked("2027-03")).toBe(true); await open(); api.read.mockRejectedValueOnce(new Error("offline")); book.also(["2027-04"]); await tick(); expect(book.has("2027-04")).toBe(true); expect(book.looked("2027-04")).toBe(false);
    warnings = [{ connectionId: "c", provider: "google", accountEmail: "ada@people.example", calendarId: "team", reason: "timeout" }]; book.renew(OLD_MS); await tick(); expect(book.looked("2027-04")).toBe(true); warnings = [{ connectionId: "c", provider: "google", accountEmail: "ada@people.example", reason: "reconnect" }]; book.also(["2027-05"]); await tick(); expect(book.looked("2027-05")).toBe(false);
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
    api.change.mockRejectedValueOnce(new TypeError("Failed to fetch")); await expect(book.change(one("a")!, { title: "x" })).rejects.toThrow(/^No answer came, so Kanbo can't tell/);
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
    server["2027-03"] = [ev("b", "2027-03-11")]; sent.mockRejectedValueOnce(lost[1]); const gone = book.remove(one("a")!); await tick(); gone.now();
    await expect(gone.sent).rejects.toThrow(/^No answer came, so Kanbo can't tell/); await tick(); expect(titles()).toEqual(["b"]);
    // (a plain no says nothing was done)
    const reads = api.read.mock.calls.length; api.change.mockRejectedValueOnce(new CalendarError("No.", 403, "no")); await expect(book.change(one("b")!, { title: "x" })).rejects.toThrow("No."); await tick(); expect(api.read).toHaveBeenCalledTimes(reads);
  });
  it("a gateway that gives up after it was done: it can't be told, that's what's said, and the page is read again and shows what came of it", async () => {
    await open(); api.change.mockImplementationOnce(async () => { server["2027-03"] = [ev("a", "2027-03-12"), ev("b", "2027-03-11")]; throw new CalendarError("Calendar request failed (504)", 504); });
    await expect(book.change(one("a")!, { when: { start: "2027-03-12T09:00:00Z", end: "2027-03-12T10:00:00Z", tz: Z } })).rejects.toMatchObject({ message: expect.stringMatching(/^No answer came, so Kanbo can't tell/), reason: "unavailable", maybe: true }); await tick(); expect(api.read).toHaveBeenCalledTimes(2); expect(one("a")!.start).toBe("2027-03-12T09:00:00Z");
    sent.mockRejectedValueOnce(new CalendarError("Something went wrong with the calendar.", 500)); const gone = book.remove(one("b")!); gone.now(); await expect(gone.sent).rejects.toThrow(/^No answer came/); await tick(); expect(api.read).toHaveBeenCalledTimes(3);
  });
  it("without a connection nothing is sent, and that's what's said: it certainly wasn't done", async () => {
    await open(); const on = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); const gone = book.remove(one("a")!); gone.now(); await expect(gone.sent).rejects.toMatchObject({ message: expect.stringMatching(/^Couldn't reach your calendar/), maybe: false }); expect(sent).not.toHaveBeenCalled(); on.mockRestore();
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

/** A series as Google keeps it: the id of each of its days has the time in it, and one that isn't there any more counts as deleted. */
function weekly() {
  const days = ["2027-03-08", "2027-03-15", "2027-03-22"], gone = new Set<string>(), calls: string[] = [], s = { at: "09:00", cal: "primary", ids: undefined as string | undefined };
  const idOf = (d: string) => s.ids ?? `S_${d}T${s.at}`, rows = () => days.filter((d) => !gone.has(d)).map((d) => ev(idOf(d), d, { series: "S", title: "Standup", calendarId: s.cal, start: `${d}T${s.at}:00Z`, end: `${d}T10:00:00Z` }));
  api.read.mockImplementation(async () => ({ events: rows(), warnings: [] }));
  sent.mockImplementation(async (_a: string, b: { ref: string; which?: string }) => { const d = days.find((x) => idOf(x) === b.ref); calls.push(b.which === "all" ? "delete all" : `delete ${b.ref}${d ? "" : ": not there"}`); for (const x of b.which === "all" ? days : d ? [d] : []) gone.add(x); return { ok: true }; });
  api.change.mockImplementation(async (e: ExternalEvent) => { calls.push(`change ${e.ref}`); s.at = "09:30"; return { event: rows().find((x) => x.start.slice(0, 10) === e.start.slice(0, 10)), series: true }; });
  api.move.mockImplementation(async (e: ExternalEvent, to: Cal) => { calls.push(`move ${e.ref}`); s.cal = to.calendarId; return { event: rows().find((x) => x.start === e.start), series: true }; });
  const day = (d: string) => book.events.find((e) => e.start.startsWith(d))!, later30 = (d: string) => ({ when: { start: `${d}T09:30:00Z`, end: `${d}T10:00:00Z`, tz: Z } });
  return { calls, gone, s, day, later30, left: () => book.events.map((e) => e.start.slice(0, 10)).sort() };
}
describe("one of a series deleted, and the series changed", () => {
  it("the deletion goes first and is answered, and its Undo is over", async () => {
    const w = weekly(); await open(); const del = book.remove(w.day("2027-03-08"), { which: "this" }); await tick();
    const answer = later<object>(), real = sent.getMockImplementation()!; sent.mockImplementationOnce(async (...a: unknown[]) => { await answer.p; return real(...a); });
    const change = book.change(w.day("2027-03-15"), w.later30("2027-03-15"), { which: "all" }); await tick(); expect(sent).toHaveBeenCalledTimes(1); expect(w.calls).toEqual([]); expect(del.undo()).toBe(false);
    answer.ok({}); await change; await del.sent; await tick(); expect(w.calls).toEqual(["delete S_2027-03-08T09:00", "change S_2027-03-15T09:00"]); expect(w.left()).toEqual(["2027-03-15", "2027-03-22"]);
    del.now(); await vi.advanceTimersByTimeAsync(20_000); expect(sent).toHaveBeenCalledTimes(1);
  });
  it("also before those after it change, before it goes to another calendar, and before all of it goes", async () => {
    for (const go of [(w: ReturnType<typeof weekly>) => book.change(w.day("2027-03-15"), { title: "x" }, { which: "following" }), (w: ReturnType<typeof weekly>) => book.moveTo(w.day("2027-03-15"), team, { which: "all" }), (w: ReturnType<typeof weekly>) => book.remove(w.day("2027-03-15"), { which: "all" })]) {
      book = new CalBook(api as unknown as CalApi); book.cals = new Map([[cal.key, cal], [team.key, team]]); book.writes = true; const w = weekly(); await open();
      const two = [book.remove(w.day("2027-03-08"), { which: "this" }), book.remove(w.day("2027-03-22"), { which: "this" })]; await tick(); const all = go(w); expect(two.map((x) => x.undo())).toEqual([false, false]);
      two.forEach((x) => x.now()); if (all && "now" in all) { all.now(); await all.sent; } else await all; expect(w.calls.slice(0, 2)).toEqual(["delete S_2027-03-08T09:00", "delete S_2027-03-22T09:00"]); expect(w.calls).toHaveLength(3); await tick(); expect(w.left()).not.toContain("2027-03-08");
    }
  });
  it("another series' deletion, and one before a change to a single day, keep their seconds", async () => {
    const w = weekly(); await open(); const del = book.remove(w.day("2027-03-08"), { which: "this" }); await book.change(w.day("2027-03-15"), { title: "x" }, { which: "this" }); expect(del.undo()).toBe(true); del.now(); await tick(); expect(sent).not.toHaveBeenCalled();
  });
  it("deleted while the change is on its way: it's gone under the id it has afterwards, and isn't back meanwhile", async () => {
    const w = weekly(); await open(); const first = later<void>(), real = api.change.getMockImplementation()!; api.change.mockImplementationOnce(async (...a: unknown[]) => { await first.p; return real(...a); });
    const change = book.change(w.day("2027-03-15"), w.later30("2027-03-15"), { which: "all" }); await tick(); const del = book.remove(w.day("2027-03-08"), { which: "this" });
    first.ok(); await change; await tick(); expect(w.left()).toEqual(["2027-03-15", "2027-03-22"]); del.now(); await del.sent;
    expect(w.calls).toEqual(["change S_2027-03-15T09:00", "delete S_2027-03-08T09:30"]); await tick(); expect(w.left()).toEqual(["2027-03-15", "2027-03-22"]);
  });
  it("the same when the change was done but its answer got lost", async () => {
    const w = weekly(); await open(); const first = later<void>(), real = api.change.getMockImplementation()!; api.change.mockImplementationOnce(async (...a: unknown[]) => { await first.p; await real(...a); throw new CalendarError("no answer", 502, "unavailable"); });
    const change = book.change(w.day("2027-03-15"), w.later30("2027-03-15"), { which: "all" }); change.catch(() => undefined); await tick(); const del = book.remove(w.day("2027-03-08"), { which: "this" }); first.ok(); await expect(change).rejects.toThrow("no answer"); await tick();
    expect(w.left()).toEqual(["2027-03-15", "2027-03-22"]); del.now(); await del.sent; expect(w.calls[1]).toBe("delete S_2027-03-08T09:30");
  });
  it("and where nobody can tell which it is now, it's back and that's said: never counted as done", async () => {
    const w = weekly(); await open(); const old = w.day("2027-03-08"), change = book.change(w.day("2027-03-15"), { title: "x" }, { which: "all" }), del = book.remove(w.day("2027-03-08"), { which: "this" });
    api.change.getMockImplementation(); await change; w.s.at = "11:00"; await book.refresh(); del.now();
    await expect(del.sent).rejects.toThrow(/can't tell which one this is now/); await tick(); expect(sent).not.toHaveBeenCalled(); expect(w.left()).toContain("2027-03-08");
    // (and it isn't shown as it was: that one isn't there)
    await expect(book.details({ ...old, id: "S_from before" })).rejects.toMatchObject({ reason: "gone" });
  });
});

/** A series as Google or Outlook keeps it, that can be moved as a whole by its own step: an id says when its day is, so after that the same id is
 *  another day's. `own`: days that were moved by themselves, and say so. */
const STEPS: [name: string, days: string[], by: number | "month"][] = [
  ["every day, by a day", [8, 9, 10, 11, 12, 13, 14, 15].map((d) => `2027-03-${String(d).padStart(2, "0")}`), 1], ["every week, by a week", ["2027-03-01", "2027-03-08", "2027-03-15", "2027-03-22"], 7],
  ["every two weeks, by two weeks", ["2027-03-01", "2027-03-15", "2027-03-29", "2027-04-12"], 14], ["every month, by a month", ["2027-02-10", "2027-03-10", "2027-04-10", "2027-05-10"], "month"]];
const MONTHS = ["2027-02", "2027-03", "2027-04", "2027-05", "2027-06"], after = (d: string, by: number | "month") => (by === "month" ? addMonths(d, 1) : addDays(d, by));
function stepping(begin: string[], outlook: boolean, /** on several days of the week: only the ones on the day that was moved go */ few = false) {
  const s = { days: [...begin], at: "09:00", own: new Map<string, string>(), names: new Map<string, string>(), title: "Standup", into: null as string | null, cut: "", hit: [] as string[] };
  const idOf = (d: string) => `${s.into && d >= s.cut ? s.into : "S"}_${d}${outlook ? "" : `T${s.at}`}`, startOf = (d: string) => `${s.own.get(d) ?? d}T${s.at}:00Z`;
  const row = (d: string) => ev(idOf(d), d, { series: s.into && d >= s.cut ? s.into : "S", title: s.names.get(d) ?? s.title, start: startOf(d), end: startOf(d).replace(":00Z", ":30Z"), ...(s.own.has(d) ? { moved: true as const } : {}) });
  const find = (ref: string) => { const d = s.days.find((x) => idOf(x) === ref); if (!d) throw new CalendarError("That event isn't there any more.", 404, "gone"); return d; };
  api.read.mockImplementation(async (from: string, to: string) => ({ events: s.days.map(row).filter((e) => e.start >= from && e.start < to), warnings: [] }));
  api.change.mockImplementation(async (e: ExternalEvent, p: Partial<EventInput>, how?: SendHow) => {
    const d = find(e.ref!), w = p.when as { start: string } | undefined, many = how?.which === "all" || how?.which === "following"; s.hit.push(`${how?.which ?? "this"} ${startOf(d).slice(0, 10)}`);
    if (!many) { if (p.title) s.names.set(d, p.title); if (w) s.own.set(d, w.start.slice(0, 10)); return { event: row(d), series: false }; }
    if (how?.which === "following") { s.into = "S2"; s.cut = d; }
    if (p.title) s.title = p.title;
    if (!w) return { event: row(d), series: true };
    const to = w.start.slice(0, 10), month = d.slice(8) === to.slice(8) && d.slice(0, 7) !== to.slice(0, 7) && begin[0].slice(8) === begin[1].slice(8) && begin[0].slice(5, 7) !== begin[1].slice(5, 7), n = Math.round((Date.parse(to) - Date.parse(startOf(d).slice(0, 10))) / 86_400_000), go = (x: string) => (few && (Date.parse(x) - Date.parse(d)) % (7 * 86_400_000) ? x : month ? addMonths(x, to > d ? 1 : -1) : addDays(x, n)), goes = go(d);
    s.at = w.start.slice(11, 16); s.days = [...new Set(s.days.map((x) => (how?.which === "following" && x < d ? x : go(x))))].sort(); if (s.cut) s.cut = goes; s.own.clear(); return { event: row(goes), series: true };
  });
  api.answer.mockImplementation(async (e: ExternalEvent) => { const d = find(e.ref!); s.hit.push(`answer ${startOf(d).slice(0, 10)}`); return { ...row(d), mine: "yes" }; });
  sent.mockImplementation(async (_a: string, b: { ref: string; which?: string }) => { const d = find(b.ref); s.hit.push(`delete ${startOf(d).slice(0, 10)}`); s.days = s.days.filter((x) => x !== d); return { ok: true }; });
  const day = (d: string) => book.events.find((e) => e.start.startsWith(d) && e.series)!;
  const to = (e: ExternalEvent, d: string, at = e.start.slice(11, 16)) => ({ when: { start: `${d}T${at}:00Z`, end: `${d}T${at.slice(0, 3)}30:00Z`, tz: Z } });
  return { s, day, to, left: () => book.events.map((e) => e.start.slice(0, 10)).sort(), all: (e: ExternalEvent, d: string, at?: string) => book.change(e, to(e, d, at), { which: "all" }) };
}
const undone = async (r: ReturnType<typeof book.remove>) => { r.now(); await r.sent; await tick(); };
describe("a whole series moved by its own step: an id from before is another day's then", () => {
  for (const [name, days, by] of STEPS) for (const outlook of [false, true]) describe(`${name}, in ${outlook ? "Outlook" : "Google"}`, () => {
    const press = days[1], next = after(press, by), start = async () => { const w = stepping(days, outlook); await open(...MONTHS); return w; };
    /** what's done next, on a day as the page has it: what reaches the calendar is for that day */
    const then = async (w: Awaited<ReturnType<typeof start>>, on: string) => {
      const other = addDays(on, 400), at = () => w.day(on);
      w.s.hit = []; await book.answer(at(), "yes"); await book.change(at(), { title: "Run" }, { which: "this" }); await tick(); expect(w.s.hit).toEqual([`answer ${on}`, `this ${on}`]); expect(w.day(on).title).toBe("Run"); expect(book.events.filter((e) => e.title === "Run")).toHaveLength(1);
      await book.change(at(), { title: "Swim" }, { which: "following" }); await tick(); expect(w.s.hit[2]).toBe(`following ${on}`);
      await book.change(at(), w.to(at(), other), { which: "this" }); await tick(); expect(w.s.hit[3]).toBe(`this ${on}`); await undone(book.remove(w.day(other), { which: "this" })); expect(w.s.hit[4]).toBe(`delete ${other}`);
    };
    it("the day that was pressed, and where it went to", async () => {
      let w = await start(); await w.all(w.day(press), next); await tick(); expect(w.left()).toEqual(days.map((d) => after(d, by)).sort()); await undone(book.remove(w.day(next), { which: "this" })); expect(w.s.hit).toEqual([`all ${press}`, `delete ${next}`]);
      w = await start(); book = again(); await open(...MONTHS); await w.all(w.day(next), after(next, by)); await tick(); await then(w, next);
    });
    it("two such moves, one after the other; forth and back", async () => {
      let w = await start(); await w.all(w.day(next), after(next, by)); await w.all(w.day(next), after(next, by)); await tick(); await then(w, after(next, by));
      book = again(); w = await start(); await w.all(w.day(press), next); await w.all(w.day(next), press); await tick(); expect(w.left()).toEqual(days); await then(w, next);
      book = again(); w = await start(); await w.all(w.day(press), next); await w.all(w.day(next), press); await tick(); await then(w, press);
    });
    it("something pressed while the move is still on its way is for the day that was pressed, and no day is out of sight meanwhile", async () => {
      for (const shown of [next, after(next, by)]) {
        book = again(); const w = await start(), first = later<void>(), reading = later<void>(), real = api.change.getMockImplementation()!, read = api.read.getMockImplementation()!; api.change.mockImplementationOnce(async (...a: unknown[]) => { await first.p; return real(...a); });
        const move = w.all(w.day(press), next); await tick(); const rename = book.change(w.day(shown), { title: "Run" }, { which: "this" }), del = book.remove(w.day(shown), { which: "this" }), seen = w.left();
        api.read.mockImplementation(async (...a: unknown[]) => { await reading.p; return read(...a); }); first.ok(); await move; await tick(); expect(w.left()).toEqual(seen); reading.ok(); await rename; await tick(); expect(w.s.hit).toEqual([`all ${press}`, `this ${shown}`]);
        const left = w.left(); expect(left).toHaveLength(days.length - 1); expect(left).not.toContain(shown); await undone(del); expect(w.s.hit[2]).toBe(`delete ${shown}`); expect(w.left()).toEqual(left);
      }
    });
    it("with a day that had been changed, and one deleted, by itself before", async () => {
      const w = await start(); await book.change(w.day(press), { title: "Own" }, { which: "this" }); await undone(book.remove(w.day(days[3]), { which: "this" })); await w.all(w.day(press), next); await tick(); w.s.names.clear(); await book.refresh(); await then(w, next);
    });
  });
  it("every weekday, Wednesdays onto Thursdays and back: what's done on a day is done on that one", async () => {
    for (const outlook of [false, true]) {
      book = again(); const w = stepping(["2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19"], outlook, true); await open(...MONTHS);
      await w.all(w.day("2027-03-10"), "2027-03-11"); await tick(); expect(w.left()).toEqual(["2027-03-09", "2027-03-11", "2027-03-12", "2027-03-16", "2027-03-18", "2027-03-19"]); w.s.hit = [];
      await book.change(w.day("2027-03-11"), { title: "Run" }, { which: "this" }); await book.answer(w.day("2027-03-18"), "yes"); await w.all(w.day("2027-03-18"), "2027-03-17"); await tick();
      for (const d of ["2027-03-10", "2027-03-12", "2027-03-17"]) await undone(book.remove(w.day(d), { which: "this" })); expect(w.s.hit).toEqual(["this 2027-03-11", "answer 2027-03-18", "all 2027-03-18", "delete 2027-03-10", "delete 2027-03-12", "delete 2027-03-17"]);
    }
  });
  it("one that's gone isn't the day its id went to once: a second deletion of it touches no other", async () => {
    const w = stepping(STEPS[0][1], false); await open(...MONTHS); await w.all(w.day("2027-03-09"), "2027-03-10"); await w.all(w.day("2027-03-11"), "2027-03-10"); await tick();
    const e = w.day("2027-03-09"); await undone(book.remove(e, { which: "this" })); const twice = book.remove(e, { which: "this" }); twice.now(); await expect(twice.sent).rejects.toThrow(); expect(w.s.hit.filter((x) => x.startsWith("delete"))).toEqual(["delete 2027-03-09"]);
  });
  it("in a month that wasn't read since, it's read first", async () => {
    const w = stepping(STEPS[1][1], true); await open("2027-03"); const first = later<void>(), real = api.change.getMockImplementation()!; api.change.mockImplementationOnce(async (...a: unknown[]) => { await first.p; return real(...a); });
    const move = w.all(w.day("2027-03-08"), "2027-03-15"); await tick(); const name = book.change(w.day("2027-03-22"), { title: "Run" }, { which: "this" }); book.want(["2027-06"]); first.ok(); await move; await name; expect(w.s.hit).toEqual(["all 2027-03-08", "this 2027-03-22"]);
  });
});

describe("a whole series changed, and what can't be read, or found, since", () => {
  const OFF = () => new CalendarError("Couldn't reach your calendar. Check your connection and try again.", 0, "unavailable"), NONE = () => new CalendarError("No answer came, so Kanbo can't tell whether that was done.", 0, "unavailable", true), HALF = () => new CalendarError("It was changed, but Outlook stopped answering.", 503, "unavailable");
  const start = async (...months: string[]) => { const w = stepping(STEPS[0][1], false); await open(...(months.length ? months : MONTHS)); return w; }, on = "2027-03-10", back = "2027-03-09";
  it("without a connection that's what's said, however often it's asked: nobody changed it. Connected again, it's the day that was meant", async () => {
    for (const first of [OFF, NONE]) {
      book = again(); const w = await start(), read = api.read.getMockImplementation()!, real = api.change.getMockImplementation()!; await w.all(w.day(back), on); await tick(); w.s.hit = [];
      api.read.mockRejectedValue(new Error("offline")); api.change.mockImplementation(async () => { throw first(); }); await expect(w.all(w.day(on), back)).rejects.toMatchObject({ maybe: first === NONE }); await tick();
      api.change.mockImplementation(async () => { throw OFF(); }); for (let i = 0; i < 2; i++) { await expect(w.all(w.day(on), back)).rejects.toMatchObject({ message: OFF().message, reason: "unavailable", maybe: false }); await tick(); }
      await expect(book.details(w.day("2027-03-12"))).rejects.toMatchObject({ reason: "unavailable" });
      api.read.mockImplementation(read); api.change.mockImplementation(real); await w.all(w.day(on), back); await tick(); expect(w.s.hit).toEqual([`all ${on}`]); expect(w.left()).toEqual(STEPS[0][1]);
    }
  });
  it("where nothing was sent its days are still the ones that were read, and can be used; where it may be half done they aren't", async () => {
    for (const [no, sure] of [[OFF, true], [NONE, false], [HALF, false]] as const) {
      book = again(); const w = await start(), read = api.read.getMockImplementation()!; api.change.mockRejectedValueOnce(no()); api.read.mockRejectedValue(new Error("offline")); await expect(w.all(w.day(back), on)).rejects.toThrow(no().message); await tick();
      const name = book.change(w.day("2027-03-12"), { title: "Run" }, { which: "this" }); if (sure) await name; else await expect(name).rejects.toMatchObject({ reason: "unavailable", maybe: false }); expect(w.s.hit).toEqual(sure ? ["this 2027-03-12"] : []); api.read.mockImplementation(read);
    }
  });
  it("its calendar, or its account, can't be read for a while: what it had is shown, and nothing is sent under an id that may be another day's", async () => {
    for (const which of [{}, { calendarId: "primary" }]) {
      book = again(); const w = await start(), read = api.read.getMockImplementation()!; api.read.mockResolvedValue({ events: [], warnings: [{ connectionId: "c", provider: "google", accountEmail: "ada@people.example", reason: "timeout", ...which }] });
      await w.all(w.day(back), on); await tick(); await book.refresh(); const seen = w.left(); expect(seen).toContain("2027-03-12"); const del = book.remove(w.day("2027-03-12"), { which: "this" }); del.now(); await expect(del.sent).rejects.toMatchObject({ reason: "unavailable" }); await tick(); expect(w.left()).toEqual(seen);
      // (the one the answer came with is known)
      await book.change(w.day(on), { title: "Run" }, { which: "this" }); await tick(); expect(w.s.hit).toEqual([`all ${back}`, `this ${on}`]);
      api.read.mockImplementation(read); await book.refresh(); await undone(book.remove(w.day("2027-03-12"), { which: "this" })); expect(w.s.hit[2]).toBe("delete 2027-03-12");
    }
  });
  it("moved by weeks: each day is there once, whichever months were read before, also while one of them is still being read or can't be", async () => {
    const days = Array.from({ length: 70 }, (_, i) => addDays("2027-02-10", i)), march = (list: string[]) => list.filter((d) => d.startsWith("2027-03"));
    for (const by of [[14], [7, 7], [1], [31], [-14]]) {
      book = again(); const w = stepping(days, false); await open("2027-02"); book.want(["2027-03"]); await tick(); let at = "2027-03-10";
      for (const n of by) { await w.all(w.day(at), addDays(at, n)); await tick(); at = addDays(at, n); } expect(march(w.left())).toEqual(march(w.s.days)); await undone(book.remove(w.day("2027-03-16"), { which: "this" })); expect(w.left()).not.toContain("2027-03-16"); expect(w.s.hit[by.length]).toBe("delete 2027-03-16");
    }
    book = again(); const w = stepping(days, false); await open("2027-02", "2027-03"); const read = api.read.getMockImplementation()!; api.read.mockImplementation(async (from: string, to: string) => { if (from < "2027-02-15") throw new Error("offline"); return read(from, to); });
    await w.all(w.day("2027-03-10"), "2027-03-24"); await tick(); expect(march(w.left())).toEqual(march(w.s.days)); book.want(["2027-02"]); expect(w.left().filter((d) => d < "2027-03")).toEqual(["2027-02-24", "2027-02-25", "2027-02-26", "2027-02-27", "2027-02-28"]);
  });
  it("cut in two, and the second half moved: what was opened before that is never another day", async () => {
    const w = await start(), old = w.day("2027-03-13"), read = api.read.getMockImplementation()!; await book.change(w.day("2027-03-10"), { title: "Swim" }, { which: "following" }); await tick(); api.read.mockRejectedValue(new Error("offline")); await w.all(w.day("2027-03-11"), "2027-03-12"); await tick();
    const del = book.remove(old, { which: "this" }); del.now(); await expect(del.sent).rejects.toMatchObject({ reason: "unavailable" }); expect(w.s.hit).toHaveLength(2); api.read.mockImplementation(read);
  });
  it("in another account by now, the address you have in the first one isn't asked in as a guest", async () => {
    const mine = { email: "ada@people.example", name: "Ada", self: true as const, organizer: true as const }, kit = { email: "kit@people.example" }, home: Cal = { ...cal, key: "d|primary", connectionId: "d", accountEmail: "ada@home.example" }, people = [mine, kit].map(({ email }) => ({ email }));
    server["2027-03"] = [ev("a", "2027-03-10", { attendees: [mine] }), ev("b", "2027-03-11", { attendees: [mine] })]; book.cals.set(home.key, home); book.open(Z, [conn, { ...conn, id: "d", accountEmail: home.accountEmail }]); book.want(["2027-03"]); await tick(); const e = one("a")!, stays = one("b")!;
    const there = ev("g", "2027-03-10", { connectionId: "d", attendees: [{ ...mine, email: "ada@home.example" }] }); api.move.mockResolvedValueOnce({ event: there, series: false }); server["2027-03"] = [there, stays]; await book.moveTo(e, home); await book.change(e, { people }, { back: { id: "a", put: {}, left: {} } }); await book.change(stays, { people });
    expect(api.change.mock.calls.map((c) => [c[0].id, c[1].people.map((g: { email: string }) => g.email)])).toEqual([["g", [kit.email]], ["b", [mine.email, kit.email]]]);
  });
  describe("and the day it was done from is by itself by now: it was in another calendar for a while", () => {
    const S = (d: number, o: Partial<ExternalEvent> = {}) => ev(`S_${d}`, `2027-03-${d}`, { series: "S", title: "Standup", ...o }), alone = ev("Y", "2027-03-15", { title: "Standup" });
    const gone = async () => {
      server["2027-03"] = [S(10), S(15), S(22)]; await open(); const e = one("S_15")!;
      api.move.mockResolvedValueOnce({ event: ev("X", "2027-03-15", { title: "Standup", calendarId: "team" }), series: false }); server["2027-03"] = [S(10), S(22), ev("X", "2027-03-15", { title: "Standup", calendarId: "team" })]; await book.moveTo(e, team, { which: "this" }); await book.refresh();
      api.move.mockResolvedValueOnce({ event: alone, series: false }); server["2027-03"] = [S(10), alone, S(22)]; await book.moveTo(one("X")!, cal, { which: "this" }); await book.refresh(); api.move.mockReset(); return e;
    };
    it("taken back, or for all of them in words or calendar, it's done from another day, and the one by itself stays", async () => {
      const e = await gone(); api.move.mockImplementation(async (x: ExternalEvent) => ({ event: { ...x, id: "T_10", series: "T", calendarId: "team" }, series: true })); server["2027-03"] = [alone]; const going = book.moveTo(e, team, { which: "all" }); expect(book.events.map((x) => [x.id, x.calendarId])).toEqual([["S_10", "team"], ["Y", "primary"], ["S_22", "team"]]); await going; expect(api.move.mock.calls[0][0]).toMatchObject({ id: "S_10", series: "S" }); await tick(); expect(one("Y")?.calendarId).toBe("primary");
      book = again(); const e2 = await gone(); await book.change(e2, { title: "Run" }, { which: "all" }); expect(api.change.mock.calls[0][0]).toMatchObject({ id: "S_10" });
      api.change.mockClear(); await book.change(e2, { when: { start: "2027-03-15T11:00:00Z", end: "2027-03-15T12:00:00Z", tz: Z } }, { which: "all", back: { id: "S", put: {}, left: {} } }); expect(api.change.mock.calls[0][0]).toMatchObject({ id: "S_10" });
      await undone(book.remove(e2, { which: "all" })); expect(sent.mock.calls[0][1]).toMatchObject({ ref: "S_10", which: "all" }); await book.answer(e2, "yes", { which: "all" }).catch(() => undefined); expect(api.answer.mock.calls[0][0]).toMatchObject({ id: "S_10" });
    });
    it("but to another time only from that very day: nobody can tell how far the others were to go. And alone is alone", async () => {
      const e = await gone(), to = { start: "2027-03-15T11:00:00Z", end: "2027-03-15T12:00:00Z", tz: Z }; for (const p of [{ when: to }, { repeat: "FREQ=DAILY" }] as Partial<EventInput>[]) await expect(book.change(e, p, { which: "all" })).rejects.toMatchObject({ reason: "changed" });
      await expect(book.change(e, { title: "Run" }, { which: "following" })).rejects.toMatchObject({ reason: "changed" }); expect(api.change).not.toHaveBeenCalled(); await book.change(e, { title: "Run" }, { which: "this" }); expect(api.change.mock.calls[0][0]).toMatchObject({ id: "Y" });
    });
    it("…and with its series cut in two since, nobody can say which half was meant: nothing is sent for it, and only that one day can still be changed", async () => {
      const e = await gone(), half = ev("T_22", "2027-03-22", { series: "T", title: "Later" }); api.change.mockResolvedValueOnce({ event: half, series: true }); server["2027-03"] = [S(10), alone, half]; await book.change(one("S_22")!, { title: "Later" }, { which: "following" }); await tick(); api.change.mockClear();
      await expect(book.change(e, { title: "Run" }, { which: "all" })).rejects.toMatchObject({ reason: "changed" }); const del = book.remove(e, { which: "all" }); del.now(); await expect(del.sent).rejects.toMatchObject({ reason: "changed" }); expect(api.change).not.toHaveBeenCalled(); expect(sent).not.toHaveBeenCalled();
      await book.change(e, { title: "Run" }, { which: "this" }); expect(api.change.mock.calls[0][0]).toMatchObject({ id: "Y" });
    });
    it("one that doesn't repeat any more, and has no others, is the whole of it", async () => {
      server["2027-03"] = [S(10), S(15)]; await open(); const e = one("S_15")!; api.change.mockImplementationOnce(async () => ({ event: ev("S", "2027-03-15", { title: "Standup" }), series: true })); server["2027-03"] = [ev("S", "2027-03-15", { title: "Standup" })]; await book.change(e, { repeat: null }, { which: "all" }); await tick();
      await book.change(e, { title: "Run" }, { which: "all" }); expect(api.change.mock.calls[1][0]).toMatchObject({ id: "S" });
    });
  });
  it("cut in two, what's for all of the first half never goes to the second", async () => {
    server["2027-03"] = [8, 15, 22, 29].map((d) => ev(`S_${d}`, `2027-03-${String(d).padStart(2, "0")}`, { series: "S" })); await open(); const first = one("S_8")!; api.change.mockResolvedValueOnce({ event: ev("T_22", "2027-03-22", { series: "T" }), series: true });
    server["2027-03"] = [ev("S_15", "2027-03-15", { series: "S" }), ev("T_22", "2027-03-22", { series: "T" }), ev("T_29", "2027-03-29", { series: "T" })]; await book.change(one("S_22")!, { title: "Later" }, { which: "following" }); await tick();
    // (its first day is gone since, and nobody can say of a day that's gone which half it would be in: nothing is sent at all)
    await expect(book.change(first, { location: "Room 2" }, { which: "all" })).rejects.toMatchObject({ reason: "changed" }); expect(api.change).toHaveBeenCalledTimes(1);
    await book.change(one("S_15")!, { location: "Room 2" }, { which: "all" }); expect(api.change.mock.calls[1][0]).toMatchObject({ id: "S_15" });
  });
  it("…nor what's for all of the second half to the first: pressed in a month from before that, and the half has been changed again since", async () => {
    const days = (m: string, s: string, on: number[], h: number, over: Partial<ExternalEvent> = {}) => on.map((d) => ev(`${s}_${m}${d}@${h}`, `${m}-${String(d).padStart(2, "0")}`, { series: s, start: `${m}-${String(d).padStart(2, "0")}T${h}:00:00Z`, end: `${m}-${String(d).padStart(2, "0")}T${h}:30:00Z`, ...over }));
    for (const then of ["changed", "moved"] as const) {
      book = again(); sent.mockClear(); for (const f of [api.change, api.move]) f.mockClear();
      server["2027-03"] = days("2027-03", "S", [8, 15, 22, 29], 10); server["2027-04"] = days("2027-04", "S", [5, 12, 19], 10); await open("2027-04"); await open();
      const [cut] = days("2027-03", "T", [22], 11); api.change.mockResolvedValueOnce({ event: cut, series: true }); server["2027-03"] = [...days("2027-03", "S", [8, 15], 10), ...days("2027-03", "T", [22, 29], 11)]; server["2027-04"] = days("2027-04", "T", [5, 12, 19], 11);
      await book.change(one("S_2027-0322@10")!, { when: { start: cut.start, end: cut.end, tz: "UTC" } }, { which: "following" }); await tick();
      const over = then === "moved" ? { calendarId: "team" } : {}, s = then === "moved" ? "U" : "T", [next] = days("2027-03", s, [22], 12, over); server["2027-03"] = [...days("2027-03", "S", [8, 15], 10), ...days("2027-03", s, [22, 29], 12, over)]; server["2027-04"] = days("2027-04", s, [5, 12, 19], 12, over);
      if (then === "moved") { api.move.mockResolvedValueOnce({ event: next, series: true }); await book.moveTo(one("T_2027-0322@11")!, team, { which: "all" }); } else { api.change.mockResolvedValueOnce({ event: next, series: true }); await book.change(one("T_2027-0322@11")!, { when: { start: next.start, end: next.end, tz: "UTC" } }, { which: "all" }); }
      await tick(); const had = [api.change.mock.calls.length, api.move.mock.calls.length];
      // (April is from before all of that, and is only now read again)
      const e = book.events.find((x) => x.start.startsWith("2027-04-12"))!; expect(e.series).toBe("S"); book.want(["2027-04"]);
      const gone = book.remove(e, { which: "all" }); gone.now(); await expect(gone.sent, then).rejects.toMatchObject({ reason: "changed" });
      await expect(book.change(e, { title: "Lunch" }, { which: "all" }), then).rejects.toMatchObject({ reason: "changed" }); await expect(book.moveTo(e, then === "moved" ? cal : team, { which: "all" }), then).rejects.toMatchObject({ reason: "changed" });
      await expect(book.answer(e, "no", { which: "all" }), then).rejects.toMatchObject({ reason: "changed" });
      expect([api.change.mock.calls.length, api.move.mock.calls.length, sent.mock.calls.length, api.answer.mock.calls.length], then).toEqual([...had, 0, 0]);
      // as it stands now it can be done
      await tick(); const now = book.events.find((x) => x.start.startsWith("2027-04-12"))!; expect(now.series, then).toBe(s); const all = book.remove(now, { which: "all" }); all.now(); await all.sent; expect(sent.mock.calls[0].slice(0, 2), then).toMatchObject(["delete", { ref: now.ref }]);
    }
  });
  it("a day that was found in a month nobody has read isn't gone: it's done from that one", async () => {
    server["2027-03"] = [ev("S_10", "2027-03-10", { series: "S" })]; await open(); const far = ev("S_99", "2027-09-10", { series: "S", etag: "9" }); await book.change(far, { title: "Run" }, { which: "all" }); expect(api.change.mock.calls[0][0]).toMatchObject({ id: "S_99", etag: "9" });
  });
  it("in another calendar for a while, all of it: it's the same series after that, from whichever day it was done, and what nobody knows about it counts for none of its ids", async () => {
    const days = (s: string, calendarId = "primary") => [8, 15, 22].map((d) => ev(`${s}_${d}`, `2027-03-${String(d).padStart(2, "0")}`, { series: s, calendarId }));
    server["2027-03"] = days("S"); await open(); const e = one("S_15")!, go = async (from: string, to: Cal, s: string) => { api.move.mockResolvedValueOnce({ event: days(s, to.calendarId).find((x) => x.id === `${s}_22`), series: true }); server["2027-03"] = days(s, to.calendarId); await book.moveTo(one(from)!, to, { which: "all" }); await tick(); };
    await go("S_22", team, "T"); await go("T_22", cal, "U"); await book.change(e, {}, { which: "all", back: { id: "S" } }); expect(api.change.mock.calls[0]).toMatchObject([{ id: "U_15" }, {}, { back: { id: "U" } }]);
    // (that day is gone: another of them. No answer, and nothing can be read: none of its days is taken for what it was)
    server["2027-03"] = days("U").filter((x) => x.id !== "U_15"); await book.refresh(); api.read.mockRejectedValue(new Error("offline")); api.change.mockRejectedValueOnce(new TypeError("Failed to fetch")); await expect(book.change(e, {}, { which: "all", back: { id: "S" } })).rejects.toMatchObject({ maybe: true }); expect(api.change.mock.calls[1][0]).toMatchObject({ id: "U_8" }); await tick();
    await expect(book.change(one("U_22")!, { title: "x" })).rejects.toMatchObject({ reason: "unavailable", maybe: false }); expect(api.change).toHaveBeenCalledTimes(2);
  });
  it("an answer that's the series itself, and none of its days, is never one on the page: nothing could be done to that day alone", async () => {
    const days = [8, 15, 22].map((d) => ev(`S_${d}`, `2027-03-${String(d).padStart(2, "0")}`, { series: "S" })), whole = (day: string, over: Partial<ExternalEvent> = {}) => ev("S", day, { whole: true, title: "Run", ...over }); server["2027-03"] = days; await open(); const read = api.read.getMockImplementation()!, off = () => api.read.mockRejectedValue(new Error("offline")); off();
    // (by its new rule the one that was pressed is none of them, and its first day is left out)
    api.change.mockResolvedValueOnce({ event: whole("2027-03-09"), series: true, before: { id: "S", put: {}, left: {} } }); const made = await book.change(one("S_8")!, { title: "Run", repeat: "FREQ=WEEKLY;BYDAY=TU" }, { which: "all" }); expect(book.events.map((e) => e.id)).toEqual(["S_15", "S_22"]); expect(made).toMatchObject({ id: "S", series: "S", before: { id: "S" } });
    // ⌘Z goes into all of it, from whichever day is known, and until one is from the series itself
    await book.change(made, {}, { which: "all", back: { id: "S" } }); expect(api.change.mock.calls[1]).toMatchObject([{ ref: "S" }, {}, { which: "all", back: { id: "S" } }]); api.read.mockImplementation(read); await book.refresh(); expect(book.events.map((e) => e.id)).toEqual(["S_8", "S_15", "S_22"]);
    // moved, all of it: its days are in the other calendar, and the one that came back is none of them
    off(); api.move.mockResolvedValueOnce({ event: whole("2027-03-08", { id: "T", ref: "T", calendarId: "team" }), series: true }); expect(await book.moveTo(one("S_15")!, team, { which: "all" })).toMatchObject({ id: "T", series: "T" }); expect(book.events.map((e) => [e.id, e.calendarId])).toEqual([["S_8", "team"], ["S_22", "team"]]);
  });
  it("…something new that repeats stays as it was typed until it's read, and its Undo takes all of it", async () => {
    await open(); const slow = later<{ events: ExternalEvent[]; warnings: CalendarWarning[] }>(); api.read.mockReturnValue(slow.p); api.create.mockResolvedValueOnce(ev("S", "2027-03-12", { whole: true, title: "Run" }));
    const made = await book.create(cal, { title: "Run", when: { start: "2027-03-12T09:00:00Z", end: "2027-03-12T10:00:00Z", tz: Z }, repeat: "FREQ=DAILY" }), now = book.events.find((e) => e.title === "Run")!; expect(made).toMatchObject({ id: "S", series: "S" }); expect(now.id).toMatch(/^new-/); expect(now.ref).toBeUndefined();
    const gone = book.remove(made, { which: "all" }); gone.now(); await tick(); expect(sent.mock.calls[0].slice(0, 2)).toMatchObject(["delete", { ref: "S", which: "all" }]); slow.ok({ events: [], warnings: [] }); await gone.sent;
  });
  it("what was there before goes back into the event as it's called now", async () => {
    await open(); api.move.mockImplementation(async (e: ExternalEvent, to: Cal) => ({ event: { ...e, id: `${e.id}+`, ref: `${e.ref}+`, calendarId: to.calendarId }, series: false })); const e = one("a")!, put = { start: "then" }; await book.moveTo(e, team); await book.moveTo(one("a+")!, cal);
    await book.change(e, {}, { which: "this", back: { id: "a", put, left: {} } }); expect(api.change.mock.calls[0][2]).toEqual({ which: "this", back: { id: "a++", put, left: {} } });
    // (of a whole series: into the series it is by now)
    book = again(); server["2027-03"] = [ev("N_10", "2027-03-10", { series: "N" })]; await open(); await book.change(one("N_10")!, {}, { which: "all", back: { id: "S", put, left: {} } }); expect(api.change.mock.calls[1][2].back.id).toBe("N");
  });
});

describe("something new, sent again after no answer", () => {
  const when = { start: "2027-03-12T09:00:00Z", end: "2027-03-12T10:00:00Z", tz: Z }, lost = () => api.create.mockRejectedValueOnce(new CalendarError("no answer", 502, "unavailable"));
  beforeEach(() => { api.create.mockImplementation(async (c: Cal, i: { title: string }, _h: unknown, key: string) => { const made = ev(key, "2027-03-12", { title: i.title, calendarId: c.calendarId }); server["2027-03"] = [...server["2027-03"].filter((e) => e.id !== key), made]; return made; }); });
  it("in other words it has the form's id still, and says where it may be: there's one, with the last words", async () => {
    await open(); lost(); await expect(book.create(cal, { title: "Lunch", when }, { tell: true }, "f1")).rejects.toThrow(); lost(); await expect(book.create(cal, { title: "Lunch", when }, { tell: true }, "f1")).rejects.toThrow();
    expect(api.create.mock.calls.map((c) => c.slice(3))).toEqual([["f1", undefined], ["f1", undefined]]);   // (in the same words the id is enough)
    lost(); await expect(book.create(cal, { title: "Lunch with Kit", when }, { tell: true }, "f1")).rejects.toThrow(); expect(api.create.mock.calls[2].slice(3)).toEqual(["f1", [cal]]);
    lost(); await expect(book.create(team, { title: "Lunch with Kit", when }, { tell: true }, "f1")).rejects.toThrow(); await book.create(cal, { title: "Lunch", when }, { tell: true }, "f1"); expect(api.create.mock.calls[4].slice(3)).toEqual(["f1", [cal, team]]);
    await tick(); expect(book.events.filter((e) => e.title.startsWith("Lunch"))).toHaveLength(1);
    await book.create(cal, { title: "Lunch", when }, {}, "f2"); expect(api.create.mock.calls[5].slice(3)).toEqual(["f2", undefined]);
  });
  it("a refusal in between forgets nothing; however long the form is open; the same words in another form are the same event", async () => {
    await open(); lost(); await expect(book.create(cal, { title: "Lunch", when }, {}, "f1")).rejects.toThrow(); api.create.mockRejectedValueOnce(new CalendarError("no", 400, "wrong")); await expect(book.create(cal, { title: "Lunch?", when }, {}, "f1")).rejects.toThrow("no");
    vi.advanceTimersByTime(3_600_000); lost(); await expect(book.create(cal, { title: "Lunch with Kit", when }, {}, "f1")).rejects.toThrow(); expect(api.create.mock.calls[2].slice(3)).toEqual(["f1", [cal]]);
    await book.create(cal, { title: "Lunch with Kit", when }, {}, "f2"); expect(api.create.mock.calls[3].slice(3)).toEqual(["f1", [cal]]);
  });
  it("one that was refused outright was never made: there's nothing to look for", async () => {
    await open(); api.create.mockRejectedValueOnce(new CalendarError("no", 400, "wrong")); await expect(book.create(cal, { title: "Lunch", when }, {}, "f1")).rejects.toThrow("no"); await book.create(cal, { title: "Lunch?", when }, {}, "f1"); expect(api.create.mock.calls[1].slice(3)).toEqual(["f1", undefined]);
  });
});

describe("one that's in several calendars", () => {
  const silent = (calendarId: string) => { warnings = [{ connectionId: "c", provider: "google", accountEmail: "ada@people.example", calendarId, reason: "timeout" }]; };
  const both = ev("a", "2027-03-10", { also: ["c|team"] }), teams = ev("a2", "2027-03-10", { title: "a", calendarId: "team" });
  it("is there once, also when one of them can't be read for a moment", async () => {
    server["2027-03"] = [both]; await open(); silent("primary"); server["2027-03"] = [teams]; await book.refresh(); expect(book.events.map((e) => e.id)).toEqual(["a2"]);
    warnings = []; server["2027-03"] = [both]; await book.refresh(); silent("team"); server["2027-03"] = [ev("a", "2027-03-10")]; await book.refresh(); expect(book.events).toMatchObject([{ id: "a", also: ["c|team"] }]);
    warnings = []; await book.refresh(); expect(book.events[0].also).toBeUndefined();   // (read again, it's in one)
  });
  it("another with the same name at the same time isn't taken for it, and a change leaves it in both", async () => {
    server["2027-03"] = [both, teams]; await open(); silent("primary"); server["2027-03"] = [teams]; await book.refresh(); expect(book.events.map((e) => e.id).sort()).toEqual(["a", "a2"]);
    api.change.mockImplementationOnce(async (e: ExternalEvent) => { const { also: _a, ...x } = e; return { event: { ...x, title: "b" }, series: false }; });   // (an answer doesn't say)
    await book.change(one("a")!, { title: "b" }); expect(one("a")).toMatchObject({ title: "b", also: ["c|team"] });
    api.move.mockImplementation(async (e: ExternalEvent, to: Cal) => ({ event: { ...e, also: undefined, calendarId: to.calendarId }, series: false })); await book.moveTo(one("a")!, team); expect(one("a")!.also).toBeUndefined();
  });
});

describe("something new that got no answer", () => {
  const input = { title: "Lunch", when: { start: "2027-03-12T12:00:00Z", end: "2027-03-12T13:00:00Z", tz: Z } };
  it("is looked for under its form's id, where it was sent; nothing is where nothing was sent", async () => {
    await open(); expect(book.madeFor("f1")).toBeNull(); api.create.mockRejectedValueOnce(new CalendarError("no answer", 502, "unavailable")); await expect(book.create(cal, input, undefined, "f1")).rejects.toThrow("no answer");
    api.made.mockRejectedValueOnce(new Error("offline")); await expect(book.madeFor("f1")).rejects.toThrow("offline"); api.made.mockResolvedValueOnce(null); expect(await book.madeFor("f1")).toBeNull();
    api.made.mockResolvedValueOnce(ev("new", "2027-03-12")); expect(await book.madeFor("f1")).toMatchObject({ id: "new", calendarName: "Ada" }); expect(api.made).toHaveBeenCalledWith("f1", [cal]);
    // (and gone on with in other words, those are put right in the one that's there)
    api.create.mockResolvedValueOnce(ev("new", "2027-03-12")); await book.create(cal, { ...input, title: "Late lunch" }, undefined, "f1"); expect(api.create.mock.calls[1].slice(3)).toEqual(["f1", [cal]]); expect(book.madeFor("f1")).toBeNull();
    api.create.mockRejectedValueOnce(new CalendarError("no", 400, "wrong")); await expect(book.create(cal, input, undefined, "f2")).rejects.toThrow("no"); expect(book.madeFor("f2")).toBeNull();
  });
  it("after the page has been loaded again the calendars it was sent to come from the form, and go along", async () => {
    const input = { title: "Lunch", when: { start: "2027-03-12T12:00:00Z", end: "2027-03-12T13:00:00Z", tz: Z } }; await open();
    api.made.mockResolvedValueOnce(null); expect(await book.madeFor("f1", ["g|primary", "g|team|b"])).toBeNull(); const to = [{ key: "g|primary", connectionId: "g", calendarId: "primary" }, { key: "g|team|b", connectionId: "g", calendarId: "team|b" }]; expect(api.made).toHaveBeenCalledWith("f1", to);
    api.create.mockResolvedValueOnce(ev("new", "2027-03-12")); await book.create(cal, input, undefined, "f1"); expect(api.create.mock.calls[0].slice(3)).toEqual(["f1", to]); expect(book.madeFor("f1")).toBeNull(); expect(book.madeFor("f2", [])).toBeNull();
  });
});

describe("a deletion", () => {
  it("is gone from the page at once, and from the calendar when its Undo isn't offered any more, however long that takes", async () => {
    await open(); const gone = book.remove(one("a")!, { which: "this", tell: true }); expect(titles()).toEqual(["b"]);
    await tick(); vi.advanceTimersByTime(600_000); await tick(); expect(sent).not.toHaveBeenCalled();
    gone.now(); gone.now(); await gone.sent; expect(sent).toHaveBeenCalledWith("delete", { ref: "a", etag: "1", which: "this", tell: true }, false); expect(titles()).toEqual(["b"]); expect(gone.undo()).toBe(false); expect(told).toBe(1);
  });
  it("can be taken back until then, truly: nothing was sent", async () => {
    await open(); const gone = book.remove(one("a")!); await tick(); expect(gone.undo()).toBe(true); expect(titles()).toEqual(["a", "b"]); await gone.sent; vi.advanceTimersByTime(60_000); await tick(); expect(sent).not.toHaveBeenCalled();
  });
  it("comes back when it's refused, and says why", async () => {
    await open(); sent.mockRejectedValueOnce(new CalendarError("Only Ada can delete it.", 403, "no")); const gone = book.remove(one("a")!); await tick(); gone.now();
    await expect(gone.sent).rejects.toThrow("Only Ada can delete it."); expect(titles()).toEqual(["a", "b"]);
  });
  it("goes at once when the page is closed, in time for the browser to send it", async () => {
    await open(); const gone = book.remove(one("a")!); await tick(); window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveBeenCalledWith("delete", expect.objectContaining({ ref: "a" }), true); await gone.sent; expect(gone.undo()).toBe(false); vi.advanceTimersByTime(60_000); await tick(); expect(sent).toHaveBeenCalledTimes(1);
  });
  it("…and when its message hears of that first: still in the one way that outlives the page", async () => {
    await open(); const gone = book.remove(one("a")!), first = () => gone.now(); await tick(); document.addEventListener("pagehide", first); window.addEventListener("pagehide", first, true);
    window.dispatchEvent(new Event("pagehide")); window.removeEventListener("pagehide", first, true); document.removeEventListener("pagehide", first); expect(sent.mock.calls.map((c) => c[2])).toEqual([true]);
  });
  it("goes as soon as the page is out of sight, on a computer too, and nothing waits there", async () => {
    const see = (v: "hidden" | "visible") => { vi.spyOn(document, "visibilityState", "get").mockReturnValue(v); document.dispatchEvent(new Event("visibilitychange")); };
    await open(); const gone = book.remove(one("a")!); await tick(); see("visible"); expect(sent).not.toHaveBeenCalled(); see("hidden");
    expect(sent.mock.calls.map((c) => [c[1].ref, c[2]])).toEqual([["a", true]]); expect(gone.undo()).toBe(false); await gone.sent; see("visible"); expect(gone.undo()).toBe(false); expect(titles()).toEqual(["b"]);
    sent.mockRejectedValueOnce(new CalendarError("Only Ada can delete it.", 403, "no")); const no = book.remove(one("b")!); await tick(); see("hidden"); await expect(no.sent).rejects.toThrow("Only Ada can delete it."); expect(titles()).toEqual(["b"]); see("visible"); vi.restoreAllMocks();
  });
  it("with a change of it still on its way: closing the page sends it without the version that's about to be another", async () => {
    await open(); const first = later<unknown>(); api.change.mockImplementationOnce(() => first.p); void book.change(one("a")!, { title: "Later" }); book.remove(one("a")!); book.remove(one("b")!); await tick();
    window.dispatchEvent(new Event("pagehide")); expect(sent.mock.calls.map((c) => c[1])).toEqual([expect.objectContaining({ ref: "a", etag: undefined }), expect.objectContaining({ ref: "b", etag: "1" })]);
  });
  it("goes before somebody signs out, after what was on its way already, and that's waited for", async () => {
    await open(); const first = later<unknown>(), end = later<unknown>(); api.change.mockImplementationOnce(() => first.p); sent.mockImplementationOnce(() => end.p);
    const change = book.change(one("a")!, { title: "Later" }), gone = book.remove(one("a")!); let done = false; const out = book.finish().then(() => { done = true; });
    await tick(); expect(sent).not.toHaveBeenCalled(); first.ok({ event: ev("a", "2027-03-10", { etag: "7" }), series: false }); await change; await tick();
    expect(sent).toHaveBeenCalledWith("delete", expect.objectContaining({ ref: "a", etag: "7" }), false); expect(done).toBe(false); end.ok({ ok: true }); await out; await gone.sent; expect(gone.undo()).toBe(false);
    sent.mockRejectedValueOnce(new Error("offline")); const other = book.remove(one("b")!); await book.finish(); await expect(other.sent).rejects.toThrow();
  });
  it("isn't back while it waits, whatever is read meanwhile; afterwards it's read", async () => {
    await open(); const gone = book.remove(one("a")!); await book.refresh(); expect(titles()).toEqual(["b"]); server["2027-03"] = [ev("b", "2027-03-11")]; gone.now(); await gone.sent; await book.refresh(); expect(titles()).toEqual(["b"]);
  });
});
