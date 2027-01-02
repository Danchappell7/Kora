/* Whose it is: a task that can only be looked at (from a workspace you're a guest in, or a project you can only view) is never changed here, and the faces of your team stand on their meetings and tasks. */
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, Task } from "../../data/types";
import { screenOf } from "../../test/screen";

vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00") }); });
const { store } = await import("../../data/store"), { forgetCalendar } = await import("../../lib/cal/useCalendar"), { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage");
const { BusinessChipsProvider } = await import("../businesses/Businesses"), { PeopleFacesProvider } = await import("../people/EventFaces"), { MEMBERS, PROJECTS } = await import("../../data/data");

const nothing = () => undefined, patched = vi.fn(), ticked = vi.fn(), viewed = PROJECTS[0].id, leo = MEMBERS[1];
const task = (id: string, title: string, o: Partial<Task> = {}) => ({ id, title, status: "todo", assigneeId: "me", focusMin: 30, dueDate: "2027-01-04", ...o }) as Task;
const AT = { dueTime: "15:00" };
function Page({ tasks }: { tasks: Task[] }) {
  const [connections, setConnections] = useState<CalendarConnection[]>([]);
  useEffect(() => { void store.listCalendarConnections().then(setConnections); }, []);
  return <ToastProvider><BusinessChipsProvider on workspaces={[]} guestIn={new Set(["theirs"])} viewOnly={new Set([viewed])}><PeopleFacesProvider me="me@people.example" people={[{ email: "leo@people.example", name: leo.name }]}>
    <CalendarPage tasks={tasks} projects={[]} people={[{ id: leo.id, name: leo.name, email: "leo@people.example" }]} me="me" connections={connections} scope="team" onScope={nothing} readOnly={false} onOpenTask={nothing} onToggleTask={ticked} onCreateTask={nothing}
      onOpenSettings={nothing} onPatchTask={patched} /></PeopleFacesProvider></BusinessChipsProvider></ToastProvider>;
}
const show = async (tasks: Task[]) => { render(<Page tasks={tasks} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBeGreaterThan(0), { timeout: 4000 }); };
const blocks = (name: RegExp) => screen.queryAllByRole("button", { name }).filter((b) => b.classList.contains("kcb-open"));
const only = (name: RegExp) => { const l = blocks(name); expect(l, String(name)).toHaveLength(1); return l[0]; };
const box = (name: RegExp) => only(name).closest<HTMLElement>("[data-block]")!;
const key = async (k: string, o: KeyboardEventInit, at: Element) => { await act(async () => { fireEvent.keyDown(at, { key: k, ...o }); }); };
const view = (v: "month" | "list") => localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify({ view: v }));

let wide: ReturnType<typeof screenOf>;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); patched.mockClear(); ticked.mockClear(); });
afterEach(() => { cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("one that can only be looked at", () => {
  const list = [task("mine", "Order paint", AT), task("guest", "Hang the sign", { ...AT, dueTime: "16:00", workspaceId: "theirs" }), task("view", "Check the lamps", { ...AT, dueTime: "17:00", projectId: viewed })];
  it("isn't ticked off or moved on the days: not with the mouse, not with the keys", async () => {
    await show(list);
    for (const name of [/^Hang the sign/, /^Check the lamps/]) {
      const b = box(name); expect(b.dataset.movable).toBeUndefined(); expect(within(b).queryByRole("button", { name: /done|mark/i })).toBeNull(); expect(b.querySelector(".kcb-tick button")).toBeNull(); expect(b.querySelector(".kcb-pull")).toBeNull();
      act(() => only(name).focus()); await key(" ", {}, only(name)); await key("ArrowDown", { shiftKey: true }, only(name)); await act(async () => { fireEvent.keyUp(only(name), { key: "Shift" }); });
    }
    expect(ticked).not.toHaveBeenCalled(); expect(patched).not.toHaveBeenCalled();
    expect(box(/^Order paint/).dataset.movable).toBe("true"); expect(box(/^Order paint/).querySelector(".kcb-tick button")).toBeTruthy(); await key(" ", {}, only(/^Order paint/)); expect(ticked).toHaveBeenCalledWith("mine");
  });
  it("nor from its details, its menu, or together with others", async () => {
    await show(list); await act(async () => { fireEvent.click(only(/^Hang the sign/)); });
    const right = () => within(document.querySelector<HTMLElement>(".kcal-detail")!);
    await waitFor(() => expect(right().getByRole("heading", { name: "Hang the sign" })).toBeTruthy()); expect(right().queryByDisplayValue("Hang the sign")).toBeNull(); expect(right().queryByRole("button", { name: /^Any time that day|^Day/ })).toBeNull();
    await act(async () => { fireEvent.contextMenu(only(/^Hang the sign/), { clientX: 40, clientY: 40 }); });
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Open task" })).toBeTruthy()); expect(screen.queryByRole("menuitem", { name: /Tick|later|earlier|day off/ })).toBeNull();
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
    await act(async () => { fireEvent.click(only(/^Order paint/)); }); await act(async () => { fireEvent.click(only(/^Hang the sign/), { shiftKey: true }); });
    await waitFor(() => expect(right().getByText("2 chosen")).toBeTruthy()); await act(async () => { fireEvent.click(right().getByRole("button", { name: "Tick the task off" })); }); expect(ticked.mock.calls).toEqual([["mine"]]);
  });
  it("and isn't offered among the tasks to place", async () => {
    await show([task("a", "Order paint", { dueDate: undefined }), task("b", "Hang the sign", { dueDate: undefined, workspaceId: "theirs" }), task("c", "Check the lamps", { dueDate: undefined, projectId: viewed })]);
    await waitFor(() => expect(document.querySelectorAll(".kcp-task")).toHaveLength(1)); expect(document.querySelector(".kcp-task")!.textContent).toContain("Order paint");
  });
  it("the same in the month and in the list", async () => {
    // (on a day with nothing else: a full one has them under "4 more")
    for (const v of ["month", "list"] as const) {
      view(v); await show(list.map((t) => ({ ...t, dueDate: "2027-01-17" }))); const el = document.querySelector<HTMLElement>(`[data-block$="guest"]`)!, own = document.querySelector<HTMLElement>(`[data-block$="mine"]`)!;
      expect(el.querySelector(":is(.kcb-tick, .kcl-tick) button"), v).toBeNull(); expect(own.querySelector(":is(.kcb-tick, .kcl-tick) button"), v).toBeTruthy(); cleanup(); forgetCalendar();
    }
  });
});

describe("whose it is", () => {
  it("a teammate's task says so, to the eye and to a screen reader; your own doesn't", async () => {
    await show([task("mine", "Order paint", AT), task("his", "Fetch the keys", { ...AT, dueTime: "16:00", assigneeId: leo.id })]);
    expect(only(/^Fetch the keys/).getAttribute("aria-label")).toContain(leo.name); expect(box(/^Fetch the keys/).querySelector(".kcb-faces")).toBeTruthy();
    expect(only(/^Order paint/).getAttribute("aria-label")).not.toContain(leo.name); expect(box(/^Order paint/).querySelector(".kcb-faces")).toBeNull();
  });
  it("a meeting with one of your team in it has their faces, in the days, the month and the list", async () => {
    const { id: connectionId, selectedCalendars } = (await store.listCalendarConnections())[0], from = { allDay: false, provider: "google", connectionId, calendarId: selectedCalendars![0].id };
    const read = vi.spyOn(store, "calendarEvents").mockResolvedValue({ warnings: [], events: [
      { id: "e1", title: "Team standup", start: "2027-01-04T09:00:00.000Z", end: "2027-01-04T10:00:00.000Z", ...from, attendees: [{ name: "Me", email: "me@people.example", self: true }, { name: "Leo", email: "leo@people.example" }, { name: "", email: "x@elsewhere.example" }] },
      { id: "e2", title: "Dentist", start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z", ...from, attendees: [{ name: "Me", email: "me@people.example", self: true }, { name: "", email: "x@elsewhere.example" }] }] });
    for (const v of ["days", "month", "list"] as const) {
      if (v !== "days") view(v); await show([]); const has = (id: string) => document.querySelector(`[data-block$="${id}"] .kfaces`);
      expect(has("e1"), v).toBeTruthy(); expect(has("e1")!.querySelectorAll(".kface"), v).toHaveLength(1); expect(has("e1")!.textContent).toContain("+2"); expect(has("e2"), v).toBeNull(); cleanup(); forgetCalendar();
    }
    read.mockRestore();
  });
});
