/* The days looked at by another zone's clock, with the demo's calendar behind them: what's shown, made and moved there is right to the minute. */
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, Task } from "../../data/types";
import { cleanPrefs } from "../../lib/cal/prefs";
import { screenOf } from "../../test/screen";
import { zonesBeside, zonesFit } from "./panel/Zones";

vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00Z") }); });
let computer = "Europe/London";
vi.mock("../../lib/cal/days", async (real) => ({ ...await real<object>(), localZone: () => computer }));
const { store } = await import("../../data/store"), { forgetCalendar } = await import("../../lib/cal/useCalendar"), { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage"), { CALENDAR_CHANGED } = await import("../../lib/calendars"), { undoLast } = await import("../../lib/undoStack");

const nothing = () => undefined, patched = vi.fn(), made = vi.fn(() => "new"), task = (id: string, title: string, o: Partial<Task>) => ({ id, title, status: "todo", assigneeId: "me", focusMin: 30, ...o }) as Task;
function Page({ first }: { first: Task[] }) {
  const [connections, setConnections] = useState<CalendarConnection[]>([]), [tasks, setTasks] = useState(first);
  useEffect(() => { const read = () => { void store.listCalendarConnections().then(setConnections); }; read(); window.addEventListener(CALENDAR_CHANGED, read); return () => window.removeEventListener(CALENDAR_CHANGED, read); }, []);
  return <ToastProvider><CalendarPage tasks={tasks} projects={[]} people={[]} me="me" connections={connections} scope="mine" onScope={nothing} readOnly={false} onOpenTask={nothing} onToggleTask={nothing} onCreateTask={made} onOpenSettings={nothing}
    onPatchTask={(id, p) => { patched(id, p); setTasks((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t))); }} /></ToastProvider>;
}
const prefs = (o: object) => localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify(o)), kept = () => JSON.parse(localStorage.getItem("kanbo-cal-prefs:me") ?? "{}") as Record<string, unknown>;
const blocks = (name: RegExp) => screen.queryAllByRole("button", { name }).filter((b) => b.classList.contains("kcb-open"));
const show = async (tasks: Task[] = []) => { const r = render(<Page first={tasks} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBeGreaterThan(3), { timeout: 4000 }); return r; };
const only = (name: RegExp) => { const l = blocks(name); expect(l, String(name)).toHaveLength(1); return l[0]; };
const key = async (k: string, o: KeyboardEventInit = {}, at: Element = document.body) => { await act(async () => { fireEvent.keyDown(at, { key: k, ...o }); }); };
const press = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const named = (name: string | RegExp, role = "button") => screen.getAllByRole(role, { name }).slice(-1)[0];
const carry = async (el: HTMLElement, k: string, n = 1) => { act(() => el.focus()); for (let i = 0; i < n; i++) await key(k, { shiftKey: true }, el); await act(async () => { fireEvent.keyUp(el, { key: "Shift" }); }); };
/** Z, its town, Enter */
const look = async (town: string) => { await key("z"); const box = screen.getByRole("combobox", { name: "Find a time zone" }); fireEvent.change(box, { target: { value: town } }); await key("Enter", {}, box); };
const line = () => document.querySelector(".kcp-zoneline")?.textContent ?? "";
const TYO = "Asia/Tokyo", NY = "America/New_York";

let wide: ReturnType<typeof screenOf>;
beforeEach(() => { computer = "Europe/London"; localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); patched.mockClear(); made.mockClear(); });
afterEach(() => { cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("looking through another zone", () => {
  it("Z and its town: everything stands at its time there, and a line says so; Back to London, or Esc after all else, ends it", async () => {
    await show([task("t1", "Shop signs", { dueDate: "2027-01-05", dueTime: "15:30" }), task("t2", "Order paper", { dueDate: "2027-01-05" })]); const at = blocks(/^Team standup/)[0].getAttribute("aria-label")!;
    await look("Tokyo"); expect(line()).toMatch(/^Times as they are in Tokyo.*Back to London$/);
    const from = /(\d\d):(\d\d) to/.exec(at)!, there = `${String((+from[1] + 9) % 24).padStart(2, "0")}:${from[2]} to`; expect(blocks(/^Team standup/)[0].getAttribute("aria-label")).toContain(there);
    expect(only(/^Shop signs, task, 00:30 .*6 January/)).toBeTruthy(); expect(only(/^Order paper, .*5 January/)).toBeTruthy();
    await press(only(/^Shop signs/)); await key("Escape"); expect(line()).not.toBe(""); await key("Escape"); expect(line()).toBe(""); expect(only(/^Shop signs, task, 15:30/)).toBeTruthy();
    await look("Tokyo"); await press(named("Back to London")); expect(line()).toBe("");
  });
  it("the same moments stay in sight", async () => {
    await show(); const box = document.querySelector<HTMLElement>(".kcg-scroll")!; box.scrollTop = 9 * 48; await look("New York"); expect(box.scrollTop).toBe(4 * 48); await key("Escape"); expect(box.scrollTop).toBe(9 * 48);
  });
  it("isn't kept: after a reload the days are in your own again", async () => { const r = await show(); await look("Tokyo"); expect(JSON.stringify(kept())).not.toContain("Tokyo"); r.unmount(); await show(); expect(line()).toBe(""); });
  it("an event that's moved there is moved by as much here, and keeps the zone it has", async () => {
    await show(); const before = (await store.calendarEvents("2027-01-04T00:00:00Z", "2027-01-09T00:00:00Z")).events.find((e) => e.canEdit && !e.allDay && !e.series && !e.attendees?.length)!; expect(before).toBeTruthy();
    const get = async () => (await store.calendarEvents("2027-01-01T00:00:00Z", "2027-01-12T00:00:00Z")).events.find((e) => e.id === before.id)!;
    await look("Tokyo"); const el = document.querySelector<HTMLElement>(`[data-block="${before.id}"]`)!; await carry(el.matches("button") ? el : el.querySelector<HTMLElement>("button.kcb-open") ?? el, "ArrowDown", 2);
    await waitFor(async () => expect(Date.parse((await get()).start) - Date.parse(before.start)).toBe(30 * 60_000)); expect((await get()).tz).toBe(before.tz); await act(async () => { undoLast(); }); await waitFor(async () => expect((await get()).start).toBe(before.start));
  });
  it("a task that's moved there goes by its own clock, over its own midnight too", async () => {
    await show([task("t1", "Shop signs", { dueDate: "2027-01-06", dueTime: "00:15" })]); await look("Tokyo");
    await carry(only(/^Shop signs, task, 09:15 .*6 January/), "ArrowUp", 2); expect(patched.mock.lastCall![1]).toMatchObject({ dueDate: "2027-01-05", dueTime: "23:45" }); expect(only(/^Shop signs, task, 08:45 .*6 January/)).toBeTruthy();
    await carry(only(/^Shop signs/), "ArrowRight"); expect(patched.mock.lastCall![1]).toEqual({ dueDate: "2027-01-06" }); expect(only(/^Shop signs, task, 08:45 .*7 January/)).toBeTruthy();
  });
  it("one that's made there is at that moment: an event, and a task", async () => {
    await show(); await look("Tokyo"); await key("c"); const box = () => screen.getByPlaceholderText(/^What /); fireEvent.change(box(), { target: { value: "Call Ada wednesday 9am" } });
    await press(named("Task")); await press(named(/^Add task/)); expect(made).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Call Ada", dueDate: "2027-01-06", dueTime: "00:00" }));
    await key("c"); fireEvent.change(box(), { target: { value: "Paint samples wednesday 9am" } }); await press(named("Event")); await press(named(/^Add event/)); await waitFor(() => expect(blocks(/^Paint samples, event, 09:00 .*6 January/)).toHaveLength(1));
    const e = (await store.calendarEvents("2027-01-05T00:00:00Z", "2027-01-07T00:00:00Z")).events.find((x) => x.title === "Paint samples")!; expect(new Date(e.start).toISOString()).toBe("2027-01-06T00:00:00.000Z"); await act(async () => { undoLast(); });
  });
  it("a task that repeats goes on saying so when the days go back, and is made so; or only once, if they like", async () => {
    await show(); await look("New York"); await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What /), { target: { value: "Plants every tuesday 3pm" } }); await press(named("Task")); expect(screen.getByText(/15:00 to 15:30\. Every week on Tuesday$/)).toBeTruthy(); expect(screen.queryByText("Only once")).toBeNull();
    await press(named("Back to London")); expect(screen.getByText("Every week on Tuesday.")).toBeTruthy(); await press(named(/^Add task/)); expect(made).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Plants", dueDate: "2027-01-05", dueTime: "20:00", recurrence: "weekly" }));
    await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What /), { target: { value: "Plants every tuesday 3pm" } }); await look("New York"); await press(named("Only once")); expect(screen.queryByText("Every week on Tuesday.")).toBeNull(); await press(named(/^Add task/)); expect((made.mock.lastCall as unknown as [object])[0]).not.toHaveProperty("recurrence"); prefs({});
  });
  it("what's being made when it's turned on goes along, with the time its words said", async () => {
    prefs({ zones: [TYO] }); await show(); await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What is it/), { target: { value: "Paint samples 3pm" } }); await press(named(/^Time zone: Tokyo/)); await press(named("Show the days in this zone", "menuitem"));
    expect(only(/^Paint samples, .*00:00/)).toBeTruthy(); await press(named(/^Add event/)); await waitFor(() => expect(screen.queryByPlaceholderText(/^What is it/)).toBeNull());
    const e = (await store.calendarEvents("2027-01-04T00:00:00Z", "2027-01-06T00:00:00Z")).events.find((x) => x.title === "Paint samples")!; expect([new Date(e.start).toISOString(), e.tz]).toEqual(["2027-01-04T15:00:00.000Z", "Europe/London"]); await act(async () => { undoLast(); });
  });
  it("today is today there, and whoever was at today stays there", async () => {
    prefs({ days: 1 }); vi.setSystemTime(new Date("2027-01-04T17:00:00Z")); render(<Page first={[]} />); const day = () => document.querySelector(".kcg-dayname")?.getAttribute("aria-label");
    expect(day()).toBe("Monday 4 January"); await look("Tokyo"); expect(day()).toBe("Tuesday 5 January"); expect(document.querySelector(".kcg-nowtime")?.textContent).toBe("02:00"); expect(line()).toContain("tomorrow already");
    expect(within(document.querySelector<HTMLElement>(".kcal-detail")!).getByText("Tuesday 5 January")).toBeTruthy(); await key("Escape"); expect(day()).toBe("Monday 4 January"); vi.setSystemTime(new Date("2027-01-04T09:53:00Z"));
  });
});

describe("zones beside your own", () => {
  it("as many as leave the days wide enough to read, and one always", () => {
    expect([zonesFit(900, 7, true), zonesFit(470, 7, true), zonesFit(700, 9, false), zonesFit(300, 7, true)]).toEqual([8, 1, 5, 1]); expect([zonesFit(390, 3, false, true), zonesFit(390, 3, true, true), zonesFit(320, 3, true, true)]).toEqual([5, 3, 2]);
    const is = cleanPrefs({ zones: [TYO, NY, "Australia/Sydney"] }), lon = "Europe/London"; expect(zonesBeside(is, lon, false, lon, 1)).toEqual([TYO]); expect(zonesBeside(is, lon, false)).toHaveLength(3); expect(zonesBeside(is, TYO, true, lon, 8)).toEqual([lon, NY, "Australia/Sydney"]); expect(zonesBeside(is, lon, true, lon, 2)).toEqual([TYO, NY]);
  });
  const head = (t: RegExp) => named(t), heads = () => [...document.querySelectorAll(".kcg-zone > span")].map((x) => x.textContent);
  it("a press on a heading names it, shows the days in it and takes it away", async () => {
    prefs({ zones: [TYO, NY] }); await show(); expect(heads()).toEqual([expect.stringMatching(/JST|GMT\+9/), "EST", "GMT"]);
    await press(head(/^Time zone: New York/)); await press(named("Give it a name", "menuitem")); fireEvent.change(screen.getByPlaceholderText("New York office"), { target: { value: " New York office " } }); await press(named("Save")); expect(heads()[1]).toBe("New York office"); expect(kept().zoneNames).toEqual({ [NY]: "New York office" });
    await press(head(/^Time zone: New York office/)); await press(named("Show the days in this zone", "menuitem")); expect(line()).toContain("New York"); expect(heads()).toEqual(["GMT", expect.any(String), "New York office"]);
    await press(head(/^Time zone: London/)); await press(named("Back to London", "menuitem")); expect(line()).toBe("");
    await press(head(/^Time zone: New York office/)); await press(named("Take away", "menuitem")); expect(kept()).toMatchObject({ zones: [TYO], zoneNames: {} });
  });
  it("on a phone “now” leaves out the hour beside it that it would lie over", async () => {
    vi.setSystemTime(new Date("2027-01-04T08:04:00Z")); wide.back(); wide = screenOf(390); prefs({ zones: [TYO, NY], twelve: true, hourPx: 28 }); const gone = () => [...document.querySelectorAll(".kcg-labels")].map((l) => [...l.querySelectorAll("[data-hide]")].map((x) => x.textContent));
    try { render(<Page first={[]} />); await waitFor(() => expect(heads()).toHaveLength(3)); expect(gone()).toEqual([[], ["3 AM"], ["8 AM"]]); cleanup(); vi.setSystemTime(new Date("2027-01-04T08:20:00Z")); render(<Page first={[]} />); expect(gone()).toEqual([[], ["3 AM"], ["8 AM"]]); cleanup(); prefs({ zones: [TYO, NY] }); render(<Page first={[]} />); expect(gone()[1]).toEqual([]); } finally { vi.setSystemTime(new Date("2027-01-04T09:53:00Z")); }
  });
  it("whoever moves one or takes one away with the keys goes on from there", async () => {
    const at = () => document.activeElement?.getAttribute("aria-label"), on = async (name: string | RegExp, role?: string) => { const el = named(name, role); act(() => el.focus()); await press(el); };
    prefs({ zones: [TYO, NY] }); await show(); await press(named("How it's shown")); await on(/^Put New York .* before Tokyo/); expect(at()).toMatch(/^New York .* is the first$/); expect(document.activeElement!.getAttribute("aria-disabled")).toBe("true"); await press(document.activeElement!); expect(kept().zones).toEqual([NY, TYO]);
    await on(/^Give New York .* a name/); await press(named("Save")); expect(at()).toMatch(/^Give New York/); await on(/^Take away New York/); expect(at()).toMatch(/^Give Tokyo/); await on(/^Take away Tokyo/); expect(document.activeElement!.textContent).toBe("Add a time zone"); cleanup();
    prefs({ zones: [TYO, NY] }); await show(); await on(/^Time zone: Tokyo/); await on("Take away", "menuitem"); await waitFor(() => expect(at()).toMatch(/^Time zone: New York/)); await on(/^Time zone: New York/); await on("Show the days in this zone", "menuitem"); await waitFor(() => expect(at()).toMatch(/^Time zone: New York/));
    await on(/^Time zone: London/); await on(/^Back to London/, "menuitem"); await waitFor(() => expect(at()).toMatch(/^Time zone: London/)); await on(/^Time zone: New York/); await on("Take away", "menuitem"); await waitFor(() => expect(at()).toBe("How it's shown"));
  });
  it("three, no more, in the order somebody likes", async () => {
    prefs({ zones: [TYO, NY, "Asia/Kathmandu", "Europe/Paris"] }); await show(); expect(heads()).toHaveLength(4); await press(named("How it's shown")); expect(screen.getByText("Three is the most. Where there’s less room, only the first ones are shown.")).toBeTruthy(); expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
    await press(named(/^Put Kathmandu .* before New York/)); expect(kept().zones).toEqual([TYO, "Asia/Kathmandu", NY]);
  });
  it("in a week in which the clocks change the hours beside it say which days they're for", async () => {
    prefs({ zones: [NY] }); sessionStorage.setItem("kanbo-cal-day", "2027-03-10"); render(<Page first={[]} />); expect(document.querySelector(".kcg-zone > small")?.textContent).toBe("to Sat"); expect(head(/^Time zone: New York/).getAttribute("title")).toContain("From Sunday 14 March it’s an hour later in New York");
  });
});

describe("the computer's own zone", () => {
  it("has changed since the last visit: said once, and it can stay as it was", async () => {
    const r = await show(); expect(line()).toBe(""); expect(kept().seenZone).toBe("Europe/London"); r.unmount();
    computer = NY; const s = await show(); expect(line()).toBe("Your days are in New York time nowKeep London"); s.unmount(); const u = await show(); expect(line()).toBe(""); u.unmount();
    prefs({ seenZone: "Europe/London" }); await show([task("t1", "Shop signs", { dueDate: "2027-01-05", dueTime: "15:30" })]); await press(named("Keep London")); expect(kept()).toMatchObject({ home: "Europe/London", seenZone: NY }); expect(line()).toBe(""); expect(only(/^Shop signs, task, 15:30/)).toBeTruthy();
    await press(named("How it's shown")); await press(named("Use New York")); expect(kept().home).toBeNull();
  });
  it("back home, what was kept is as if it never was; another name for the same clock isn't worth a word", async () => {
    prefs({ home: "Europe/London", seenZone: NY }); const r = await show(); expect(kept()).toMatchObject({ home: null, seenZone: "Europe/London" }); expect(line()).toBe(""); r.unmount(); computer = "Europe/Jersey"; await show(); expect(line()).toBe(""); expect(kept().seenZone).toBe("Europe/Jersey");
  });
});
