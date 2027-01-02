import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../data/types";
import { addDays, dayAt, localZone } from "../../lib/cal/days";
import { ToastProvider } from "../Toast";
import { DEFAULTS, keepAnchor, prefsKey } from "../../lib/cal/prefs";
import { screenOf } from "../../test/screen";
import { undoLast } from "../../lib/undoStack";
import { CalendarPage, daysShown, stepFrom } from "./CalendarPage";

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);
const today = dayAt(Date.now(), localZone());
const page = (tasks: Task[]) => {
  const p = { onPatchTask: vi.fn(), onCreateTask: vi.fn(), onToggleTask: vi.fn(), onOpenTask: vi.fn(), onOpenSettings: vi.fn(), onScope: vi.fn() };
  return { ...p, ...render(<ToastProvider><CalendarPage tasks={tasks} projects={[]} people={[]} me="u1" connections={[]} scope="mine" readOnly={false} {...p} /></ToastProvider>) };
};
const task = (id: string, day: string, at?: string) => ({ id, title: id, status: "todo", dueDate: day, dueTime: at, focusMin: 30 }) as Task;

describe("the days a view shows", () => {
  it("a week begins on your first day, until it has been carried sideways", () => {
    expect(daysShown("days", "2027-01-06", 7, 1, true)[0]).toBe("2027-01-04"); expect(daysShown("days", "2027-01-06", 7, 1, true, true)[0]).toBe("2027-01-06");
    expect(daysShown("days", "2027-01-08", 3, 1, false)).toEqual(["2027-01-08", "2027-01-11", "2027-01-12"]); expect(daysShown("list", "2027-01-08", 7, 1, true, false, 60)).toHaveLength(60);
  });
});
describe("the way on", () => {
  it("is as many days as are shown: with the weekends left out none of them comes twice", () => {
    const show = (at: string) => daysShown("days", at, 3, 1, false), days = show("2027-01-08"); expect(days).toEqual(["2027-01-08", "2027-01-11", "2027-01-12"]);
    expect(show(stepFrom("2027-01-08", days, 3, false))).toEqual(["2027-01-13", "2027-01-14", "2027-01-15"]); expect(show(stepFrom("2027-01-08", days, -3, false))).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
    expect([stepFrom("2027-01-08", days, 3, true), stepFrom("2027-01-08", ["2027-01-08"], 1, false), stepFrom("2027-01-06", ["2027-01-04"], 7, false)]).toEqual(["2027-01-11", "2027-01-09", "2027-01-13"]);
  });
});
describe("the heading", () => {
  let back = () => {}; afterEach(() => { back(); back = () => {}; });
  const at = async (day: string, view: string, days = 7, width = 1280) => {
    back(); back = screenOf(width).back; cleanup(); localStorage.setItem(prefsKey("u1"), JSON.stringify({ ...DEFAULTS, view, days })); keepAnchor(day, today);
    page([]); await act(async () => undefined); return document.querySelector(".kcal h2")?.textContent;
  };
  it("names both months of a week that lies in two, and a list goes by where it begins", async () => {
    const week = await at("2031-01-01", "days"), list = await at("2031-01-20", "list"); expect([week, await at("2031-01-08", "days"), list, await at("2031-02-08", "month")]).toEqual(["Dec – Jan 2031", "January 2031", "January 2031", "February 2031"]);
  });
  it("says the day, and on a phone in few enough letters to be read", async () => {
    expect([await at("2031-01-01", "days", 1), await at("2031-01-01", "days", 1, 390)]).toEqual(["Wednesday 1 January", "Wed 1 Jan"]);
    expect([await at("2031-02-08", "month", 7, 390), await at("2031-01-20", "list", 7, 390)]).toEqual(["Feb 2031", "Jan 2031"]);
    const least = async (...a: Parameters<typeof at>) => { await at(...a); return document.querySelector(".kcal h2 button")?.getAttribute("data-least"); };   // (what the narrowest show instead)
    expect([await least("2031-01-01", "days", 1, 390), await least("2031-02-08", "month", 7, 390), await least("2031-02-08", "month")]).toEqual(["1 Jan", "Feb", null]);
  });
});
describe("the page with its grid", () => {
  it("20,000 tasks: only these days' become blocks, and it doesn't keep you waiting", async () => {
    const many = Array.from({ length: 20_000 }, (_, i) => task(`T${i}`, addDays(today, 40 + (i % 900)), "10:00")), t0 = performance.now();
    page([...many, task("Shop signs", today, "10:00")]); await act(async () => undefined); const ms = performance.now() - t0;
    expect(document.querySelectorAll("[data-block]")).toHaveLength(1); expect(screen.getByRole("button", { name: /^Shop signs, task, 10:00/ })).toBeTruthy(); expect(ms).toBeLessThan(2500);
  });
  it("one in today's plan, put in the row for whole days, is still there: due today, without a time", async () => {
    const p = page([{ ...task("Shop signs", addDays(today, 1)), planToday: true, scheduled: 0 } as Task]); await act(async () => undefined); const el = screen.getByRole("button", { name: /^Shop signs, task, 00:00/ }); act(() => el.focus());
    fireEvent.keyDown(el, { key: "ArrowUp", shiftKey: true }); fireEvent.keyUp(el, { key: "Shift" }); expect(p.onPatchTask).toHaveBeenCalledWith("Shop signs", { scheduled: null, dueDate: today });
  });
  it("one of a whole day, put at a time, takes what has a time along by the day alone", async () => {
    const p = page([task("Rent due", today), task("Shop signs", today, "10:00")]); await act(async () => undefined); const one = (n: RegExp) => screen.getAllByRole("button", { name: n }).find((e) => e.classList.contains("kcb-open"))!;
    fireEvent.click(one(/^Shop signs/)); fireEvent.click(one(/^Rent due/), { metaKey: true, shiftKey: true }); act(() => one(/^Rent due/).focus()); for (const k of ["ArrowDown", "ArrowRight"]) fireEvent.keyDown(one(/^Rent due/), { key: k, shiftKey: true }); await act(async () => { fireEvent.keyUp(one(/^Rent due/), { key: "Shift" }); });
    expect(p.onPatchTask.mock.calls).toEqual(expect.arrayContaining([["Rent due", { dueDate: addDays(today, 1), dueTime: "09:00" }], ["Shop signs", { dueDate: addDays(today, 1) }]]));
  });
  it("a task that loses its day, or goes to somebody else, says so and can be had back", async () => {
    const was = { ...task("Shop signs", today, "10:00"), assigneeId: "u1", planToday: true, scheduled: 600, mySectionId: "s1" } as Task, patched = vi.fn();
    render(<ToastProvider><CalendarPage tasks={[was]} projects={[]} people={[{ id: "u1", name: "Ada", email: "ada@people.example" }, { id: "u2", name: "Theo Park", email: "theo@people.example" }]} me="u1" connections={[]} scope="mine" onScope={() => undefined} readOnly={false} onPatchTask={patched} onCreateTask={() => undefined} onToggleTask={() => undefined} onOpenTask={() => undefined} onOpenSettings={() => undefined} /></ToastProvider>);
    await act(async () => undefined); const undo = async () => { fireEvent.click(screen.getByRole("button", { name: /^Undo/ })); await act(async () => undefined); };
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Shop signs, task/ }), { clientX: 5, clientY: 5 }); fireEvent.click(await screen.findByRole("menuitem", { name: "Take its day off" }));
    expect(patched).toHaveBeenLastCalledWith("Shop signs", { dueDate: undefined, dueTime: undefined, planToday: false, scheduled: null }); expect(screen.getByText("“Shop signs” has no day any more")).toBeTruthy();
    await undo(); expect(patched).toHaveBeenLastCalledWith("Shop signs", { dueDate: today, dueTime: "10:00", planToday: true, scheduled: 600 });
    fireEvent.click(screen.getByRole("button", { name: /^Shop signs, task/ })); fireEvent.click(await screen.findByRole("button", { name: /^Person: / })); fireEvent.click(await screen.findByRole("menuitemradio", { name: /Theo Park/ }));
    expect(patched).toHaveBeenLastCalledWith("Shop signs", { assigneeId: "u2" }); expect(screen.getByText("Gave “Shop signs” to Theo Park")).toBeTruthy();
    await undo(); expect(patched).toHaveBeenLastCalledWith("Shop signs", { assigneeId: "u1", planToday: true, scheduled: 600, mySectionId: "s1" });
  });
  describe("a new task", () => {
    const base = { tasks: [] as Task[], projects: [], people: [{ id: "u1", name: "Ada", email: "ada@people.example" }], me: "u1", connections: [], scope: "mine" as const, readOnly: false, onScope: () => undefined, onPatchTask: () => undefined, onToggleTask: () => undefined, onOpenTask: () => undefined, onOpenSettings: () => undefined };
    const make = async (title: string) => { fireEvent.keyDown(document.body, { key: "c" }); fireEvent.change(await screen.findByPlaceholderText("What needs doing?"), { target: { value: title } }); await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Add task/ })); }); };
    it("is said, and can be had back from there or with ⌘Z, before what was done earlier", async () => {
      const made = vi.fn((t: { title: string }) => `id-${t.title}`), back = vi.fn(), patched = vi.fn();
      render(<ToastProvider><CalendarPage {...base} tasks={[task("Shop signs", today, "10:00")]} onPatchTask={patched} onCreateTask={made} onTakeBack={back} /></ToastProvider>); await act(async () => undefined);
      const el = screen.getByRole("button", { name: /^Shop signs, task/ }); act(() => el.focus()); fireEvent.keyDown(el, { key: "ArrowDown", shiftKey: true }); await act(async () => { fireEvent.keyUp(el, { key: "Shift" }); }); expect(patched).toHaveBeenCalledTimes(1); act(() => el.blur());
      await make("Site visit"); expect(screen.getByText("Added “Site visit”")).toBeTruthy(); act(() => { undoLast(); });   // (⌘Z, as the app does it while the message is there)
      expect(back).toHaveBeenCalledWith(["id-Site visit"]); expect(patched).toHaveBeenCalledTimes(1);   // (the one moved before stays where it was put)
      await make("Ring the printer"); await act(async () => { fireEvent.click(screen.getByText("Added “Ring the printer”").closest(".ktoast")!.querySelector("button")!); }); expect(back).toHaveBeenLastCalledWith(["id-Ring the printer"]);
    });
    it("that couldn't be made isn't said to be there", async () => {
      render(<ToastProvider><CalendarPage {...base} onCreateTask={() => null} onTakeBack={() => undefined} /></ToastProvider>); await act(async () => undefined); await make("Site visit"); expect(screen.queryByText(/^Added/)).toBeNull();
    });
    it("is seen where tasks were left out of the view", async () => {
      localStorage.setItem(prefsKey("u1"), JSON.stringify({ ...DEFAULTS, tasks: false })); const was = task("Shop signs", today, "10:00");
      render(<ToastProvider><CalendarPage {...base} tasks={[was]} onCreateTask={() => "n"} onTakeBack={() => undefined} /></ToastProvider>); await act(async () => undefined); expect(screen.queryByRole("button", { name: /^Shop signs, task/ })).toBeNull();
      await make("Site visit"); expect(screen.getByRole("button", { name: /^Shop signs, task/ })).toBeTruthy(); expect(JSON.parse(localStorage.getItem(prefsKey("u1"))!).tasks).toBe(true);
    });
  });
  it("put on another day without saying when, a task keeps its own time", async () => {
    const { back } = screenOf(1600), patched = vi.fn(), late = addDays(today, -2);
    render(<ToastProvider><CalendarPage tasks={[task("Shop signs", late, "10:00"), task("Rent due", late)].map((t) => ({ ...t, assigneeId: "u1" }))} projects={[]} people={[]} me="u1" connections={[]} scope="mine" onScope={() => undefined} readOnly={false} onPatchTask={patched} onCreateTask={() => undefined} onToggleTask={() => undefined} onOpenTask={() => undefined} onOpenSettings={() => undefined} /></ToastProvider>); await act(async () => undefined);
    for (const name of ["Shop signs", "Rent due"]) { fireEvent.click(screen.getByRole("button", { name: `Put “${name}” on a day` })); await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Tomorrow" })); }); }
    expect(patched.mock.calls).toEqual([["Shop signs", { dueDate: addDays(today, 1) }], ["Rent due", { dueDate: addDays(today, 1) }]]); back();
  });
  it("Delete on a task says where that's done, and goes there", async () => {
    const p = page([task("Shop signs", today, "10:00")]); await act(async () => undefined); fireEvent.click(screen.getByRole("button", { name: /^Shop signs, task/ })); await act(async () => { fireEvent.keyDown(document.body, { key: "Backspace" }); });
    expect(p.onPatchTask).not.toHaveBeenCalled(); expect(screen.getByText("Open “Shop signs” to delete it.")).toBeTruthy(); await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Open it/ })); }); expect(p.onOpenTask).toHaveBeenCalledWith("Shop signs");
  });
  it("a time that can't be read stays in its box and says so, and nothing is made before it's right", async () => {
    const made = vi.fn(); render(<ToastProvider><CalendarPage tasks={[]} projects={[]} people={[]} me="u1" connections={[]} scope="mine" onScope={() => undefined} readOnly={false} onPatchTask={() => undefined} onCreateTask={made} onToggleTask={() => undefined} onOpenTask={() => undefined} onOpenSettings={() => undefined} /></ToastProvider>);
    await act(async () => undefined); fireEvent.keyDown(document.body, { key: "c" }); const title = await screen.findByPlaceholderText("What needs doing?"), time = () => screen.getByRole("textbox", { name: "Time" }) as HTMLInputElement, says = () => screen.queryByText(/can’t read that as a time/);
    fireEvent.change(title, { target: { value: "Site visit" } }); const leave = (v: string) => { act(() => time().focus()); fireEvent.change(time(), { target: { value: v } }); act(() => time().blur()); };
    leave("13.45pm"); expect(time().value).toBe("13.45pm"); expect(time().getAttribute("aria-invalid")).toBe("true"); expect(says()).toBeTruthy(); expect(document.getElementById(time().getAttribute("aria-describedby")!)).toBe(says());
    fireEvent.click(screen.getByRole("button", { name: /^Add task/ })); expect(made).not.toHaveBeenCalled(); expect(document.activeElement).toBe(time());
    leave("half 2"); expect(says()).toBeNull(); expect(time().value).toBe("14:30"); leave("  "); expect([time().value, says()]).toEqual(["14:30", null]);
    fireEvent.click(screen.getByRole("button", { name: /^Add task/ })); expect(made).toHaveBeenCalledWith(expect.objectContaining({ title: "Site visit", dueTime: "14:30" }));
  });
  it("the keys carry a task, and the page's own arrows wait while they're on a block", async () => {
    const p = page([task("Shop signs", today, "10:00")]); await act(async () => undefined); const el = screen.getByRole("button", { name: /^Shop signs, task/ }), first = document.querySelector(".kcg-day")!.getAttribute("aria-label"); act(() => el.focus());
    fireEvent.keyDown(el, { key: "ArrowRight" }); expect(document.querySelector(".kcg-day")!.getAttribute("aria-label")).toBe(first);
    fireEvent.keyDown(el, { key: "ArrowDown", shiftKey: true }); fireEvent.keyUp(el, { key: "Shift" }); expect(p.onPatchTask).toHaveBeenCalledWith("Shop signs", { dueTime: "10:15" });
  });
});
