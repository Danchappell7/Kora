/* Before a meeting, on the website: one tab's clock. Who says it, where, once; when the calendars are read; and that nothing stays. (Which tab looks after it: soonTabs.test.ts.) */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarWarning, ExternalEvent } from "../data/types";
const cal = vi.hoisted(() => ({ down: false, conns: 1, events: [] as unknown[], warnings: [] as unknown[], lists: 0, reads: [] as [string, string][], hang: false, reminds: true as true | undefined, go: () => {} }));
vi.mock("../data/store", () => ({ store: {
  listCalendarConnections: async (missed?: () => void) => { cal.lists++; if (cal.down) { missed?.(); return []; } return Array.from({ length: cal.conns }, () => ({})); },
  loadExternalEvents: async (a: string, b: string, missed?: () => void) => { cal.reads.push([a, b]); if (cal.hang) await new Promise<void>((r) => { cal.go = r; }); if (cal.down) { missed?.(); return { events: [], warnings: [] }; } return { events: cal.events, warnings: cal.warnings, ...(cal.reminds ? { reminds: true } : {}) }; },
} }));
const tabs = vi.hoisted(() => ({ mine: true, front: [] as string[], taken: () => {} }));
vi.mock("./soonTabs", async (real) => ({ ...(await real<typeof import("./soonTabs")>()), tabName: () => ({ name: "here", stop: () => {} }), tabsFor: (_u: string, _t: string, taken: () => void) => { tabs.taken = taken; return { mine: () => tabs.mine, front: async () => tabs.front, look: () => {}, stop: () => {} }; } }));
import { HIDDEN_CALENDARS_KEY } from "./calendars";
import { chooseMeet, MEET } from "./phoneNotices";
import { __resetSoonForTests, calendarsRead, forgetSoon, keepSoon, KEPT, opensSoon, SAID, SOON_CHANGED, soonChunk, type Shown, useSoon, useSoonLine } from "./soon";
import { filtersKey } from "./taskOps";
import { chooseLead, closeSoon, goSoon, soonLead } from "./soonClock";
import { renderHook } from "@testing-library/react";

const MIN = 60_000, T0 = Date.parse("2027-01-05T13:00:00Z"), ADA = "ada", LINK = "https://meet.example/abc";
const ev = (id: string, mins: number, o: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title: id, start: new Date(T0 + mins * MIN).toISOString(), end: new Date(T0 + (mins + 30) * MIN).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "w", calendarName: "Work", ...o });
interface N { title: string; body: string; tag: string; data: { url: string; kind: string; of: string; join?: string }; actions?: { action: string }[]; close(): void }
let seen: DocumentVisibilityState, notices: N[], may: NotificationPermission, asked: number, worker: boolean, refuse: boolean, stop: () => void, hook: { current: Shown }, line: { current: string | null };
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const read = async (events: ExternalEvent[] | null, warnings: CalendarWarning[] = []) => { cal.events = events ?? []; cal.conns = events ? 1 : 0; calendarsRead(ADA, events && { events, warnings, reminds: cal.reminds }); await settle(); };
const look = async (how: DocumentVisibilityState) => { seen = how; document.dispatchEvent(new Event("visibilitychange")); await settle(); };
const begin = async (uid = ADA) => { stop = keepSoon(uid); await wait(2100); await wait(5000); };
const cards = () => hook.current.cards.map((m) => m.title), said = () => JSON.parse(localStorage.getItem(SAID + ADA) ?? "{}") as Record<string, string>;
/** another tab has written in the store */
const elsewhere = async (key: string, x: unknown) => { localStorage.setItem(key, JSON.stringify(x)); window.dispatchEvent(new StorageEvent("storage", { key })); await settle(); };

/** they've chosen it themselves: the computer may say it too */
const chosen = () => chooseMeet(ADA, { min: 5, own: true });
let focused = true;

beforeEach(async () => {
  vi.useFakeTimers({ now: T0 }); localStorage.clear(); seen = "visible"; focused = true; vi.spyOn(document, "hasFocus").mockImplementation(() => focused); notices = []; may = "default"; asked = 0; worker = true; refuse = false;
  Object.assign(cal, { down: false, conns: 1, events: [], warnings: [], lists: 0, reads: [], hang: false, reminds: true }); Object.assign(tabs, { mine: true, front: [] });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  const made = (title: string, o: object): N => { if (refuse) throw new Error("no"); const n = { title, ...o, close: () => { notices = notices.filter((x) => x !== n); } } as N; notices.push(n); return n; };
  vi.stubGlobal("Notification", Object.defineProperties(function (this: object, t: string, o: object) { return made(t, o); }, { permission: { get: () => may }, requestPermission: { value: async () => { asked++; return may; } } }));
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => (worker ? { active: {}, showNotification: async (t: string, o: object) => { made(t, o); }, getNotifications: async () => [...notices] } : undefined) } });
  __resetSoonForTests(); await soonChunk(); hook = renderHook(() => useSoon()).result; line = renderHook(() => useSoonLine()).result;
});
afterEach(() => { stop?.(); __resetSoonForTests(); vi.unstubAllGlobals(); delete (document as { visibilityState?: unknown }).visibilityState; delete (navigator as { serviceWorker?: unknown }).serviceWorker; vi.useRealTimers(); localStorage.clear(); });

describe("in front", () => {
  it("five minutes before until somebody chooses; a card, no notice, and nobody is asked for one", async () => {
    may = "granted"; await begin(); await read([ev("Review", 20)]); expect(cards()).toEqual([]);
    await wait(14 * MIN); expect(cards()).toEqual([]); await wait(MIN); expect(cards()).toEqual(["Review"]); expect(notices).toEqual([]); expect(asked).toBe(0);
    await look("hidden"); await wait(3 * MIN); expect(notices).toEqual([]);
  });
  it("as they've chosen it; None says nothing and reads nothing, beside Calendar neither: nobody would hear that it's been moved", async () => {
    chooseMeet(ADA, { min: 15, own: true }); await begin(); await read([ev("Review", 20)]); await wait(5 * MIN); expect(cards()).toEqual(["Review"]); stop();
    localStorage.removeItem(SAID + ADA); chooseMeet(ADA, { min: 0, own: false }); await begin(); await read([ev("Review", 20)]); cal.reads = []; await wait(15 * MIN); expect(cards()).toEqual([]); expect(cal.reads).toEqual([]); expect(line.current).toBeNull();
  });
  it("None, chosen while a card is there: it goes, and so does what's beside Calendar; a time again brings back what's next", async () => {
    await begin(); await read([ev("Review", 5), ev("Call", 25)]); expect(cards()).toEqual(["Review"]); expect(line.current).toMatch(/^in \d min$/);
    chooseLead(ADA, { min: 0, own: false }); window.dispatchEvent(new Event(SOON_CHANGED)); await settle(); expect([cards(), line.current]).toEqual([[], null]);
    chooseLead(ADA, { min: 5, own: true }); window.dispatchEvent(new Event(SOON_CHANGED)); await settle(); expect(line.current).toMatch(/^in \d min$/);
  });
  it("counts down, and goes ten minutes after the beginning", async () => {
    await begin(); await read([ev("Review", 5)]); const a = hook.current.now; await wait(MIN); expect(hook.current.now - a).toBeGreaterThanOrEqual(55_000); await wait(13 * MIN); expect(cards()).toEqual(["Review"]); await wait(MIN + 5000); expect(cards()).toEqual([]);
  });
  it("closed is closed, in every tab and after a reload", async () => {
    await begin(); await read([ev("Review", 5), ev("Call", 5)]); expect(cards()).toEqual(["Review", "Call"]); closeSoon([hook.current.cards[0].id]); await settle(); expect(cards()).toEqual(["Call"]);
    stop(); await begin(); expect(cards()).toEqual(["Call"]); closeSoon(hook.current.cards.map((m) => m.id)); await wait(MIN); expect(cards()).toEqual([]);
  });
  it("goes when the event has gone; moved, it's said again at its new time", async () => {
    await begin(); await read([ev("Review", 5)]); expect(cards()).toEqual(["Review"]); await read([ev("Review", 30)]); expect(cards()).toEqual([]); await wait(25 * MIN); expect(cards()).toEqual(["Review"]); await read([]); expect(cards()).toEqual([]);
  });
  it("one that began three minutes ago is said, one that began eleven ago isn't", async () => { await begin(); await read([ev("Late", -3), ev("Long ago", -11)]); expect(cards()).toEqual(["Late"]); });
  it("not from a calendar that's hidden here, from the moment it is", async () => {
    await begin(); await read([ev("Review", 5), ev("Team", 5, { calendarId: "team" })]); expect(cards()).toHaveLength(2); await elsewhere(HIDDEN_CALENDARS_KEY, ["c1|team"]); expect(cards()).toEqual(["Review"]);
  });
});

describe("several tabs", () => {
  it("the one that doesn't look after it says nothing and reads nothing; what's next is beside its Calendar too", async () => {
    tabs.mine = false; may = "granted"; await begin(); await elsewhere(KEPT + ADA, { at: T0, has: true, all: [ev("Review", 12)] }); expect(line.current).toMatch(/^in 1[12] min$/); await wait(11 * MIN); expect(cards()).toEqual([]); expect(said()).toEqual({}); expect(cal.lists + cal.reads.length).toBe(0);
  });
  it("shows the card when the one that does has given it to this one", async () => { tabs.mine = false; await begin(); await elsewhere(KEPT + ADA, { at: T0, has: true, all: [ev("Review", 5)] }); await elsewhere(SAID + ADA, { [`Review@${T0 + 5 * MIN}`]: "here" }); expect(cards()).toEqual(["Review"]); });
  it("hidden itself, it gives the card to the one in front, and no notice comes", async () => {
    may = "granted"; chosen(); await begin(); await read([ev("Review", 5)]); stop(); localStorage.removeItem(SAID + ADA); seen = "hidden"; tabs.front = ["other"]; await begin(); await wait(MIN); expect(Object.values(said())).toEqual(["other"]); expect(cards()).toEqual([]); expect(notices).toEqual([]);
  });
  it("taken over from another that has just said it: not again", async () => { tabs.mine = false; await begin(); await elsewhere(KEPT + ADA, { at: Date.now(), has: true, all: [ev("Review", 5)] }); tabs.mine = true; tabs.taken(); await wait(200); expect(cards()).toEqual([]); localStorage.setItem(SAID + ADA, JSON.stringify({ [`Review@${T0 + 5 * MIN}`]: "gone" })); await wait(MIN); expect(cards()).toEqual([]); expect(Object.values(said())).toEqual(["gone"]); });
});

describe("the computer's notice", () => {
  const hidden = async (events: ExternalEvent[]) => { may = "granted"; chosen(); await begin(); await read(events); await look("hidden"); };
  it("when no tab is in front: once, with its button where there's a link, and no card after it", async () => {
    await hidden([ev("Review", 20, { joinUrl: LINK })]); await wait(16 * MIN);
    expect(notices).toMatchObject([{ title: "Review", body: "In 5 minutes, at " + new Date(T0 + 20 * MIN).toTimeString().slice(0, 5) + "\nWork", tag: `meeting-Review@${T0 + 20 * MIN}`, data: { kind: "meeting", of: ADA, join: LINK }, actions: [{ action: "join" }] }]); expect(notices[0].data.url).toMatch(/^\/calendar\?event=Review&day=2027-01-0\d$/);
    await look("visible"); await wait(MIN); expect(cards()).toEqual([]); expect(notices).toHaveLength(1);
  });
  it("half a minute early: a hidden tab is let look only once a minute, and it still says what they chose", async () => { await hidden([ev("Review", 20)]); await wait(14 * MIN + 5000); expect(notices).toEqual([]); await wait(25_000); expect(notices).toHaveLength(1); expect(notices[0].body).toMatch(/^In 5 minutes, /); });
  it("without a link there's no button", async () => { await hidden([ev("Review", 20)]); await wait(16 * MIN); expect(notices).toHaveLength(1); expect(notices[0].actions).toBeUndefined(); });
  it("not where this browser hasn't said yes: then it waits, and is a card when they're back; nobody is asked", async () => {
    await begin(); await read([ev("Review", 5)]); stop(); localStorage.removeItem(SAID + ADA); seen = "hidden"; await begin(); await wait(3 * MIN); expect(notices).toEqual([]); expect(said()).toEqual({});
    cal.reads = []; await wait(4 * MIN); expect(cal.reads).toEqual([]); await look("visible"); await wait(1000); expect(cards()).toEqual(["Review"]); expect(asked).toBe(0);
  });
  it("not for somebody who hasn't asked for it, though this browser would show it: it's the browser's yes, and maybe somebody else's. A card when they're back", async () => {
    may = "granted"; await begin(); await read([ev("Review", 20)]); await look("hidden"); await wait(16 * MIN); expect([notices, said()]).toEqual([[], {}]); await look("visible"); await wait(1000); expect(cards()).toEqual(["Review"]);
    localStorage.setItem("kanbo-push-owner", "leo"); await read([ev("Call", 20)]); await look("hidden"); await wait(4 * MIN); expect(notices).toEqual([]);
  });
  it("for somebody who has Kanbo's notifications on here, without having chosen a time", async () => {
    may = "granted"; localStorage.setItem("kanbo-push-owner", ADA); await begin(); await read([ev("Review", 20)]); await look("hidden"); await wait(16 * MIN); expect(notices).toMatchObject([{ title: "Review", body: expect.stringMatching(/^In 5 minutes/) }]);
  });
  it("on their screen, and they're in another program: the card and the notice, once each; with Kanbo in use the card alone", async () => {
    may = "granted"; chosen(); await begin(); await read([ev("Review", 20), ev("Call", 40)]); focused = false; await wait(16 * MIN); expect(cards()).toEqual(["Review"]); expect(notices.map((n) => n.title)).toEqual(["Review"]);
    focused = true; await wait(20 * MIN); expect(cards()).toEqual(["Call"]); expect(notices.map((n) => n.title)).toEqual(["Review"]);
  });
  it("one that couldn't be shown is a card later", async () => { refuse = true; await hidden([ev("Review", 20)]); await wait(15 * MIN); expect(said()).toEqual({}); await look("visible"); await wait(MIN); expect(cards()).toEqual(["Review"]); });
  it("from the page where there's no worker; pressing it opens the event", async () => {
    const to = vi.fn(); vi.spyOn(window, "focus").mockImplementation(() => {}); opensSoon(to); worker = false; await hidden([ev("Review", 20, { joinUrl: LINK })]); await wait(16 * MIN); expect(notices).toHaveLength(1); (notices[0] as N & { onclick(): void }).onclick(); expect(to).toHaveBeenCalledWith(expect.stringMatching(/^\/calendar\?event=Review&day=/)); expect(notices).toEqual([]);
  });
});

describe("reading", () => {
  it("what Kanbo reads itself is used; after that once in five minutes, for the next day only", async () => {
    await begin(); await read([ev("Review", 60)]); cal.lists = 0; cal.reads = []; await wait(4.5 * MIN); expect(cal.reads).toEqual([]); await wait(MIN); expect(cal.reads).toHaveLength(1); const [a, b] = cal.reads[0]; expect(Date.parse(b) - Date.parse(a)).toBe(24 * 60 * MIN); await wait(20 * MIN); expect(cal.reads.length).toBeLessThanOrEqual(5); expect(cal.lists).toBe(0);
  });
  it("what was read before the clock was there counts: it's used at once, and nothing is read again", async () => { stop = keepSoon(ADA); calendarsRead(ADA, { events: [ev("Review", 5)], warnings: [], reminds: true }); await wait(2100); expect(cards()).toEqual(["Review"]); await wait(10_000); expect([cal.lists, cal.reads.length]).toEqual([0, 0]); });
  it("a calendar so full that what Kanbo reads of it ends before today: the day is read from here, a moment later", async () => {
    const cut: CalendarWarning = { connectionId: "c1", provider: "google", accountEmail: "ada@people.example", calendarId: "a", reason: "unavailable", cut: true }; stop = keepSoon(ADA); calendarsRead(ADA, { events: [ev("Last week", -9000)], warnings: [cut], reminds: true }); await wait(2100); cal.events = [ev("Review", 5)];
    await wait(6000); expect(cal.reads).toHaveLength(1); expect(cards()).toEqual(["Review"]); calendarsRead(ADA, { events: [], warnings: [cut], reminds: true }); await wait(4 * MIN); expect(cards()).toEqual(["Review"]); expect(cal.reads).toHaveLength(1);
  });
  it("nobody has read them (the CRM was opened): it does", async () => { cal.events = [ev("Review", 5)]; await begin(); await wait(MIN); expect(cal.lists).toBe(1); expect(cal.reads).toHaveLength(1); expect(cards()).toEqual(["Review"]); });
  it("nobody without a calendar is asked about again", async () => { cal.conns = 0; await begin(); await wait(30 * MIN); expect([cal.lists, cal.reads.length]).toEqual([1, 0]); await read(null); await wait(30 * MIN); expect(cal.lists).toBe(1); });
  it("a server that can't say yet which of them they've declined, or are somebody else's: nothing is said of any, and it wakes by itself once it can", async () => {
    may = "granted"; cal.reminds = undefined; cal.events = [ev("Declined", 5)]; await begin(); await wait(MIN); expect(cal.reads).toHaveLength(1); await read([ev("Declined", 5)]); await look("hidden"); await wait(16 * MIN);
    expect([cards(), notices, line.current, cal.reads.length]).toEqual([[], [], null, 1]); expect(localStorage.getItem(KEPT + ADA)).not.toContain("Declined"); expect(localStorage.getItem(KEPT + ADA)).toContain('"has":false');   // (…nor offered in Settings: SoonRow)
    cal.reminds = true; await look("visible"); await read([ev("Review", 20)]); expect(cards()).toEqual(["Review"]);
  });
  it("one that fails leaves what was known, and isn't tried again at once", async () => { await begin(); await read([ev("Review", 20)]); cal.down = true; await wait(16 * MIN); expect(cards()).toEqual(["Review"]); expect(cal.reads.length).toBeLessThanOrEqual(4); });
  it("one that never ends holds nothing up", async () => { await begin(); await read([ev("Review", 20)]); cal.hang = true; await wait(16 * MIN); expect(cards()).toEqual(["Review"]); });
  it("what was kept long ago isn't said before it's been read again: it may have moved", async () => { localStorage.setItem(KEPT + ADA, JSON.stringify({ at: T0 - 60 * MIN, has: true, all: [ev("Review", 5)] })); cal.events = [ev("Review", 50)]; stop = keepSoon(ADA); await wait(2100); await wait(1000); expect(cards()).toEqual([]); await wait(10_000); expect(cal.reads).toHaveLength(1); expect(cards()).toEqual([]); });
});

/** a store that's blocked, or full for the keys named */
const shut = (full?: (key: string, x: string) => boolean) => {
  const set = Storage.prototype.setItem, no = () => { throw new DOMException("no", full ? "QuotaExceededError" : "SecurityError"); };
  const spies = [vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, x: string) { return !full || full(k, x) ? no() : set.call(this, k, x); })];
  if (!full) spies.push(vi.spyOn(Storage.prototype, "getItem").mockImplementation(no) as never);
  return () => spies.forEach((s) => s.mockRestore());
};
describe("the browser's store is blocked or full", () => {
  let open: () => void = () => {};
  afterEach(() => { stop?.(); open(); open = () => {}; });
  it("blocked: the calendars are still read once in five minutes, and the card comes", async () => { open = shut(); cal.events = [ev("Review", 10)]; await begin(); await wait(4 * MIN); expect([cal.lists, cal.reads.length]).toEqual([1, 1]); await wait(3 * MIN); expect(cal.reads).toHaveLength(2); expect(cards()).toEqual(["Review"]); expect(line.current).toMatch(/^in \d min$/); });
  it("blocked, without a calendar: asked about once", async () => { open = shut(); cal.conns = 0; await begin(); await wait(30 * MIN); expect([cal.lists, cal.reads.length]).toEqual([1, 0]); });
  it("blocked: closed is closed, and None is None", async () => { open = shut(); await begin(); await read([ev("Review", 5)]); expect(cards()).toEqual(["Review"]); closeSoon(hook.current.cards[0].ids); await wait(MIN); expect(cards()).toEqual([]); chooseLead(ADA, { min: 0, own: false }); expect(soonLead(ADA)).toBe(0); await read([ev("Call", 5)]); await wait(MIN); expect(cards()).toEqual([]); });
  it("blocked: a notice comes once", async () => { open = shut(); may = "granted"; chooseLead(ADA, { min: 5, own: true }); await begin(); await read([ev("Review", 20)]); await look("hidden"); await wait(20 * MIN); expect(notices).toHaveLength(1); });
  it("full for what was said only: a notice comes once", async () => { open = shut((k) => k.startsWith(SAID)); may = "granted"; chosen(); await begin(); await read([ev("Review", 20)]); await look("hidden"); let n = 0; const push = notices.push; notices.push = function (...x) { n++; return push.apply(this, x); }; await wait(20 * MIN); expect(n).toBe(1); });
  it("room for the time but not for the meetings: they're said here, and the next tab doesn't take it for a day without any", async () => {
    open = shut((k, x) => k.startsWith(KEPT) && x.length > 60); cal.events = [ev("Review", 10)]; await begin(); await wait(6 * MIN); expect(cards()).toEqual(["Review"]); expect(JSON.parse(localStorage.getItem(KEPT + ADA)!)).toEqual({ at: 0, has: true, all: [] }); expect(cal.reads.length).toBeLessThanOrEqual(2);
  });
  it("the clock was put back and the store can't be written: not read again and again", async () => { localStorage.setItem(KEPT + ADA, JSON.stringify({ at: T0 + 60 * MIN, has: true, all: [] })); open = shut((k) => k.startsWith(KEPT)); cal.down = true; await begin(); await wait(4 * MIN); expect(cal.reads).toHaveLength(1); });
  it("the card is another tab's, which can't hear of it: the computer says it", async () => { may = "granted"; chosen(); await begin(); await read([ev("Review", 20)]); seen = "hidden"; tabs.front = ["other"]; open = shut((k) => k.startsWith(SAID)); await wait(16 * MIN); expect(notices).toHaveLength(1); });
  it("signed out, nothing of it stays in the page", async () => { open = shut(); await begin(); await read([ev("Review", 5)]); stop(); cal.events = []; await begin(); expect(cards()).toEqual([]); expect(line.current).toBeNull(); });
});

describe("one meeting in two accounts", () => {
  const mine = () => ev("mine", 5, { title: "Design review" }), team = () => ev("team", 5, { title: "design review ", connectionId: "c2", calendarId: "t" }), gone: CalendarWarning = { connectionId: "c1", message: "timeout" } as never;
  const close = async () => { closeSoon(hook.current.cards.flatMap((m) => m.ids)); await settle(); expect(cards()).toEqual([]); };
  it("closed, and then one account can't be read", async () => { await begin(); await read([mine(), team()]); expect(cards()).toHaveLength(1); await close(); await read([team()], [gone]); await wait(MIN); expect(cards()).toEqual([]); });
  it("closed while only one of them was known", async () => { await begin(); await read([team()], [gone]); expect(cards()).toHaveLength(1); await close(); await read([mine(), team()]); await wait(MIN); expect(cards()).toEqual([]); });
  it("closed, and then the other one comes, and it's the one with the link", async () => { await begin(); await read([team()], [gone]); await close(); await read([team(), { ...mine(), joinUrl: LINK }]); await wait(MIN); expect(cards()).toEqual([]); });
  it("closed, and then the first one's calendar is hidden", async () => { await begin(); await read([mine(), team()]); await close(); await elsewhere(HIDDEN_CALENDARS_KEY, ["c1|w"]); await wait(MIN); expect(cards()).toEqual([]); });
  it("nobody in front: one notice", async () => { may = "granted"; chosen(); seen = "hidden"; await begin(); await read([mine(), team()]); await wait(MIN); expect(notices).toHaveLength(1); let more = 0; const push = notices.push; notices.push = function (...x) { more++; return push.apply(this, x); }; await elsewhere(HIDDEN_CALENDARS_KEY, ["c1|w"]); await wait(MIN); expect(more).toBe(0); });
  it("the card that's open stays the same one", async () => { await begin(); await read([mine(), team()]); const id = hook.current.cards[0].id; await read([team()], [gone]); expect(hook.current.cards.map((m) => m.id)).toEqual([id]); });
  it("two calls of one name at one time are two: one closed leaves the other", async () => { await begin(); await read([mine(), ev("a", 5, { title: "Design review", joinUrl: LINK }), ev("b", 5, { title: "Design review", joinUrl: LINK + "2" })]); expect(hook.current.cards).toHaveLength(2); closeSoon(hook.current.cards[0].ids); await settle(); expect(hook.current.cards.map((m) => m.event)).toEqual(["b"]); });
});

describe("nothing stays", () => {
  const theirs = () => Object.keys(localStorage).filter((k) => k.startsWith("kanbo-soon") || k.startsWith(KEPT));
  it("a page of Kanbo from before all this, still open when they sign out in it, clears their meetings' names too: that's what it clears by itself", () => { expect(KEPT.startsWith("kanbo-filters:")).toBe(true); expect(KEPT.startsWith(filtersKey("my"))).toBe(false); });
  it("signed out: no cards, no names in the store, none of its notices, and the others' are left", async () => {
    may = "granted"; await begin(); await read([ev("Review", 5)]); notices.push({ title: "A task", data: { kind: "assigned" }, close: () => { throw new Error("not ours"); } } as never, { title: "Review", data: { kind: "meeting", of: ADA }, close() { notices = notices.filter((n) => n !== (this as never)); } } as never); chooseMeet(ADA, { min: 10, own: true });
    stop(); forgetSoon(); await settle(); expect(cards()).toEqual([]); expect(line.current).toBeNull(); expect(theirs()).toEqual([]); expect(notices.map((n) => n.title)).toEqual(["A task"]); expect(localStorage.getItem(MEET + ADA)).toContain("10");
    await wait(10 * MIN); expect(theirs()).toEqual([]);
  });
  it("signed out while the calendars are being read: nothing is kept of them", async () => { await begin(); cal.reads = []; calendarsRead("leo", { events: [ev("Leo's", 5)], warnings: [], reminds: true }); stop(); calendarsRead(ADA, { events: [ev("Review", 5)], warnings: [], reminds: true }); forgetSoon(); await wait(MIN); expect(theirs()).toEqual([]); });
  it("signed out before the calendars answer: what comes then isn't kept", async () => { await begin(); await read([ev("Review", 20)]); cal.reads = []; cal.hang = true; await wait(5.1 * MIN); expect(cal.reads).toHaveLength(1); stop(); forgetSoon(); cal.go(); await settle(); await wait(MIN); expect(theirs()).toEqual([]); });
  it("whoever comes next takes away the last one's notices, and no others", async () => { notices.push({ title: "A task", data: { kind: "assigned" }, close: () => { throw new Error("not ours"); } } as never, { title: "Review", data: { kind: "meeting", of: ADA }, close() { notices = notices.filter((n) => n !== (this as never)); } } as never); await begin("leo"); expect(notices.map((n) => n.title)).toEqual(["A task"]); });
  it("the next person here begins without the last one's", async () => { await begin(); await read([ev("Review", 5)]); stop(); cal.events = []; await begin("leo"); expect(localStorage.getItem(KEPT + ADA)).toBeNull(); expect(cards()).toEqual([]); });
  it("in the phone app none of it runs", async () => { (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; await begin(); calendarsRead(ADA, { events: [ev("Review", 5)], warnings: [], reminds: true }); await wait(MIN); expect(theirs()).toEqual([]); expect(cards()).toEqual([]); expect(cal.lists).toBe(0); delete (window as { Capacitor?: unknown }).Capacitor; });
});
it("opens in place in Kanbo", () => { const to = vi.fn(), off = opensSoon(to); goSoon("/calendar?event=a"); expect(to).toHaveBeenCalledWith("/calendar?event=a"); off(); });
