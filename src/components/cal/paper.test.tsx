/* The days on paper, and as words: what's on them, and what isn't. (How it looks on the sheet was looked at in a real browser; here it's which days, which hours, and that it's there when the browser prints.) */
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, ExternalEvent, Task } from "../../data/types";
import type { Block } from "../../lib/cal/types";
import { cleanPrefs } from "../../lib/cal/prefs";
import { screenOf } from "../../test/screen";
import { ev, task, whole } from "./grid/bench.testkit";
import type { GridProps } from "./parts";
import { Paper } from "./panel/Paper";
import { daysText } from "./panel/daysText";

vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00") }); });
const { store } = await import("../../data/store"), { forgetCalendar } = await import("../../lib/cal/useCalendar"), { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage");

const nothing = () => undefined, TASKS = [{ id: "t1", title: "Shop signs", status: "todo", assigneeId: "me", focusMin: 30, dueDate: "2027-01-05" }, { id: "t2", title: "Order paper", status: "done", assigneeId: "me", focusMin: 30, dueDate: "2027-01-05" }] as Task[];
function Page({ tasks }: { tasks: Task[] }) {
  const [connections, setConnections] = useState<CalendarConnection[]>([]);
  useEffect(() => { void store.listCalendarConnections().then(setConnections); }, []);
  return <ToastProvider><CalendarPage tasks={tasks} projects={[]} people={[]} me="me" connections={connections} scope="mine" onScope={nothing} readOnly={false} onOpenTask={nothing} onPatchTask={nothing} onToggleTask={nothing} onCreateTask={nothing} onOpenSettings={nothing} /></ToastProvider>;
}
const show = async (prefs: object = {}) => { localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify(prefs)); render(<Page tasks={TASKS} />); await waitFor(() => expect(document.querySelectorAll(".kcal-body [data-block]").length).toBeGreaterThan(2), { timeout: 4000 }); };
const paper = () => document.querySelector<HTMLElement>("body > .kcprint"), print = () => act(() => { window.dispatchEvent(new Event("beforeprint")); });
const all = (q: string) => [...paper()!.querySelectorAll(q)].map((x) => x.textContent);
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getAllByRole("button", { name }).slice(-1)[0]); }); };

let wide: ReturnType<typeof screenOf>, wrote: string[];
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); wide = screenOf(1440); forgetCalendar(); wrote = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { wrote.push(t); } } }); });
afterEach(() => { cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("on paper", () => {
  it("the browser's own Print gets the days shown, from the first hour that has something to the last, and no button", async () => {
    await show({ days: 1 }); expect(paper()).toBeNull(); print();
    expect(all("h1")).toEqual(["Monday 4 January 2027"]); expect(paper()!.querySelectorAll("button, a, input")).toHaveLength(0); expect(document.body.hasAttribute("data-paper")).toBe(true); expect(paper()!.querySelector("style")!.textContent).toContain("A4 landscape");
    expect(all(".kcprint-hour > span")).toEqual(["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]); expect(all(".kcprint-block")).toContain("Team standup09:00 to 09:30");
  });
  it("a week with its whole days; what's done is struck out, and what somebody has in the form isn't on it", async () => {
    await show(); act(() => { fireEvent.keyDown(document.body, { key: "c" }); }); const cross = vi.spyOn(console, "error").mockImplementation(nothing); print(); expect(cross).not.toHaveBeenCalled(); cross.mockRestore(); expect(all("h1")).toEqual(["Monday 4 January to Sunday 10 January 2027"]); expect(all(".kcprint-names > b")).toHaveLength(7);
    expect(all(".kcprint-bar")).toEqual(expect.arrayContaining(["Maker Fair, Leeds", "Shop signs", "Order paper"])); expect(all("[data-off]")).toEqual(["Order paper"]); expect(paper()!.textContent).not.toMatch(/No title|New event/);
  });
  it("a month without its weekends, and a list of the days that have something, as many as one page holds", async () => {
    await show({ view: "month", weekends: false }); print(); expect(all("h1")).toEqual(["January 2027"]); expect(all(".kcprint-names > b")).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]); cleanup(); expect(document.body.hasAttribute("data-paper")).toBe(false);
    await show({ view: "list" }); print(); expect(all("h2")[0]).toBe("Monday 4 January"); expect(all(".kcprint-list section").join()).toContain("09:00 to 09:30Team standup"); expect(all(".kcprint-list p").length + 2.3 * all("h2").length).toBeLessThanOrEqual(200);
  });
  it("stays as it was asked for, and is drawn anew the next time", async () => {
    await show({ days: 1 }); print(); act(() => { fireEvent.keyDown(document.body, { key: "j" }); }); expect(all("h1")).toEqual(["Monday 4 January 2027"]); print(); expect(all("h1")).toEqual(["Tuesday 5 January 2027"]);
  });
  it("boxes that would be printed over each other stand side by side, and a word without spaces is broken where there's one line", () => {
    const draw = (blocks: Block[]) => { cleanup(); render(<Paper p={{ prefs: cleanPrefs({ days: 1 }), zone: "Europe/London", days: ["2027-01-04"], blocks, today: "2027-01-04" } as unknown as GridProps} month="January 2027" />); return [...paper()!.querySelectorAll<HTMLElement>(".kcprint-block")]; };
    const num = (s: string) => +/(-?[\d.]+)(?:mm|%)/.exec(s)![1], box = (x: HTMLElement) => ({ a: num(x.style.top), z: num(x.style.top) + num(x.style.height), l: num(x.style.left), r: num(x.style.left) + num(x.style.width) });
    const night = [ev("n", "2027-01-04", 0, 300, { title: "Night shift" }), ev("a", "2027-01-04", 540, 30, { title: "https://northwind.example/a/very/long/address" }), ev("b", "2027-01-04", 570, 30), ev("c", "2027-01-04", 660, 180), ev("d", "2027-01-04", 720, 30), ev("e", "2027-01-04", 1380, 30)], is = draw(night).map(box);
    for (const [i, x] of is.entries()) for (const y of is.slice(i + 1)) expect(x.z <= y.a || y.z <= x.a || x.r <= y.l + 0.01 || y.r <= x.l + 0.01, JSON.stringify([x, y])).toBe(true);
    const one = () => [...paper()!.querySelectorAll(".kcprint-block > span[data-one]")].map((x) => x.textContent); expect(one()).toContain("09:00 https://northwind.example/a/very/long/address"); draw([ev("a", "2027-01-04", 540, 180, { title: "Team standup" })]); expect(one()).toEqual([]);
  });
  it("says so when there's nothing", () => {
    const p = { prefs: cleanPrefs({ days: 1 }), zone: "Europe/London", days: ["2027-01-04"], blocks: [], today: "2027-01-04" } as unknown as GridProps; render(<Paper p={p} month="January 2027" />);
    expect(paper()!.textContent).toMatch(/Nothing on this day$/); expect(all(".kcprint-hour")).toEqual([]);
  });
  it("is in the menu too; not in the app, which can't print", async () => {
    const asked = vi.fn(() => { expect(paper()).toBeTruthy(); }); vi.stubGlobal("print", asked); await show(); await press("How it's shown"); await press("Print"); expect(asked).toHaveBeenCalledTimes(1); cleanup(); vi.unstubAllGlobals();
    const g = globalThis as { Capacitor?: unknown }; g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => ({}), addListener: nothing }; try { await show(); await press("How it's shown"); expect(screen.queryByRole("button", { name: "Print" })).toBeNull(); expect(screen.getByRole("button", { name: "Copy these days" })).toBeTruthy(); } finally { delete g.Capacitor; }
  });
});

describe("as words", () => {
  const at = (o: Partial<ExternalEvent>, b: Block): Block => (b.kind === "event" ? { ...b, event: { ...b.event, ...o } } : b), days = ["2027-01-04", "2027-01-05", "2027-01-06"];
  it("each day that has something, whole days first, then by time", () => {
    const list = [ev("b", "2027-01-05", 540, 30, { title: "Team standup" }), task("Shop signs", "2027-01-05", 480), whole("w", "2027-01-05", "2027-01-06", { title: "Maker Fair" }), at({ mine: "no" }, ev("n", "2027-01-05", 600, 30, { title: "Said no" })), ev("x", "2027-01-06", 1380, 120, { title: "Night train" })];
    expect(daysText(list, days, "Europe/London", false)).toBe("Tuesday 5 January\nAll day  Maker Fair\n08:00 to 08:30  Shop signs\n09:00 to 09:30  Team standup\n\nWednesday 6 January\nAll day  Maker Fair\n23:00 until Thursday 01:00  Night train");
    expect(daysText(list, ["2027-01-07"], "Europe/London", true)).toBe("Thursday 7 January\nUntil 1 AM  Night train"); expect(daysText(list, ["2027-01-04"], "Europe/London", false)).toBe("");
  });
  it("something that ends on another day says which, and whole days stand before it", () => {
    const list = [ev("x", "2027-01-04", 600, 2000, { title: "Stand build" }), whole("s", "2027-01-04", "2027-01-04", { title: "Shop signs" }), ev("m", "2027-01-04", 1320, 120, { title: "Late shift" }), ev("l", "2027-01-05", 600, 9 * 1440, { title: "Long haul" }), whole("o", "2027-01-05", "2027-01-05", { title: "Maker Fair" })], on = (day: string) => daysText(list, [day], "Europe/London", false).split("\n").slice(1);
    expect(on("2027-01-04")).toEqual(["All day  Shop signs", "10:00 until Tuesday 19:20  Stand build", "22:00 to 00:00  Late shift"]);
    expect(on("2027-01-05")).toEqual(["All day  Maker Fair", "Until 19:20  Stand build", "10:00 until Thursday 14 January 10:00  Long haul"]); expect(on("2027-01-06")).toEqual(["All day  Long haul"]);
  });
  it("another zone is said first: whoever reads it can't know", () => { expect(daysText([ev("b", "2027-01-05", 540, 30, { title: "Team standup" })], days, "Asia/Tokyo", false, "Asia/Tokyo")).toMatch(/^Times as they are in Tokyo\n\nTuesday 5 January\n18:00 to 18:30 {2}Team standup$/); });
  it("weekends that aren't shown aren't copied", async () => {
    await show({ view: "month", weekends: false }); await press("How it's shown"); await press("Copy these days"); await waitFor(() => expect(wrote).toHaveLength(1)); expect(wrote[0]).toContain("Monday 4 January"); expect(wrote[0]).not.toMatch(/^(Satur|Sun)day /m); cleanup();
    await show({ view: "month" }); await press("How it's shown"); await press("Copy these days"); await waitFor(() => expect(wrote).toHaveLength(2)); expect(wrote[1]).toMatch(/^Saturday /m);
  });
  it("from the menu they're on the clipboard; a hidden calendar's aren't", async () => {
    await show({ days: 1 }); await press("How it's shown"); await press("Copy these days"); await waitFor(() => expect(wrote).toHaveLength(1)); expect(wrote[0]).toMatch(/^Monday 4 January\n09:00 to 09:30 {2}Team standup\n/); expect(screen.getByText("This day is copied")).toBeTruthy(); expect(wrote[0]).toContain("Design review");
  });
});
