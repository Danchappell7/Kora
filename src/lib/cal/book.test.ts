/* The events the page has and the changes on their way: at once, put back when refused, one after the other, and never undone by an
   answer that comes late. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarError } from "../../data/store";
import type { CalendarConnection, CalendarWarning, ExternalEvent } from "../../data/types";
import { AGAIN_MS, CalBook, OLD_MS, type CalApi } from "./book";
import type { Cal } from "./types";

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
    server["2027-03"] = [ev("b", "2027-03-11")]; sent.mockRejectedValueOnce(lost[1]); const gone = book.remove(one("a")!); await tick(); gone.now();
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
    const w = weekly(); await open(); const change = book.change(w.day("2027-03-15"), { title: "x" }, { which: "all" }), del = book.remove(w.day("2027-03-08"), { which: "this" });
    api.change.getMockImplementation(); await change; w.s.at = "11:00"; await book.refresh(); del.now();
    await expect(del.sent).rejects.toThrow(/can't tell which one this is now/); await tick(); expect(sent).not.toHaveBeenCalled(); expect(w.left()).toContain("2027-03-08");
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
