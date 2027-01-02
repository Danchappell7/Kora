/* The calendar in the command menu: events by their words, a day by its name, its own commands (cal/command.ts). */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, ExternalEvent } from "../data/types";
import { calApi } from "../lib/cal/api";
import { ASK_MS, forgetAll } from "../lib/cal/find";
import type { AskContext } from "../lib/askTypes";
import { CommandPalette } from "./CommandPalette";

vi.mock("./cal/booking/desk", async (real) => ({ ...(await real<typeof import("./cal/booking/desk")>()), useDesk: () => ({ ready: desk.ready, links: [], bookings: [], open: null }) }));
const desk = vi.hoisted(() => ({ ready: true as boolean | null }));

const NOW = Date.parse("2027-01-05T12:00:00Z"), DAY = 86_400_000;
const conn = (o: Partial<CalendarConnection> = {}): CalendarConnection => ({ id: "c1", provider: "google", accountEmail: "me@people.example", selectedCalendars: null, canWrite: true, ...o });
const ev = (id: string, title: string, d: number, more: Partial<ExternalEvent> = {}): ExternalEvent => ({ id, title, start: new Date(NOW + d * DAY).toISOString(), end: new Date(NOW + d * DAY + 3_600_000).toISOString(), allDay: false, provider: "google", connectionId: "c1", calendarId: "main", color: "#3f7fe0", ...more });
const ctx: AskContext = { today: "2027-01-05", me: "u1", members: [], projects: [] };
const onEvent = vi.fn(), onWish = vi.fn(), onClose = vi.fn(), onAction = vi.fn();
type Cal = NonNullable<React.ComponentProps<typeof CommandPalette>["calendar"]>;
const open = (cal: Partial<Cal> | null = {}, props: Partial<React.ComponentProps<typeof CommandPalette>> = {}) => render(<CommandPalette open onClose={onClose} onAction={onAction} demoCorpus={false} askContext={ctx} calendar={cal ? { connections: [conn()], events: [], onPage: false, onEvent, onWish, ...cal } : undefined} {...props} />);
const input = () => screen.getByRole("combobox", { name: "Search or ask Kanbo" }), type = (v: string) => fireEvent.change(input(), { target: { value: v } }), key = (k: string) => fireEvent.keyDown(input(), { key: k });
const names = (group: string) => { const g = screen.queryByRole("group", { name: group }); return g ? within(g).queryAllByRole("option").map((o) => o.getAttribute("aria-label") ?? o.textContent) : null; };
const groups = () => screen.getAllByRole("group").map((g) => g.getAttribute("aria-label") ?? document.getElementById(g.getAttribute("aria-labelledby") ?? "")?.textContent);
const on = () => screen.getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true").map((o) => o.getAttribute("aria-label") ?? o.textContent)[0] ?? "";
const pass = (ms = ASK_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const find = vi.spyOn(calApi, "find"), said = (...events: ExternalEvent[]) => ({ events, warnings: [], more: false });
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ev(`e${from + i}`, `Lunch ${from + i}`, 1 + from + i));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear(); forgetAll(); desk.ready = true; find.mockReset(); find.mockResolvedValue(said()); for (const f of [onEvent, onWish, onClose, onAction]) f.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("events in the command menu", () => {
  it("a row says what, when, who the words met, and whether they've said no", async () => {
    open({ events: [ev("a", "Roof talk", 7, { attendees: [{ email: "ada@people.example", name: "Ada Moss" }] }), ev("b", "Ada’s leaving do", 9, { mine: "no" }), ev("c", "Ada away", 3, { allDay: true, start: "2027-01-08", end: "2027-01-09" })] }); type("ada"); await pass();
    expect(names("Events")).toEqual(["Ada away, event, Fri 8 Jan, whole day", "Roof talk, event, Tue 12 Jan, 12:00, with Ada Moss", "Ada’s leaving do, event, Thu 14 Jan, 12:00, you said no"]); expect(screen.getByText("With Ada Moss")).toBeTruthy(); expect(screen.getByText("You said no")).toBeTruthy();
  });
  it("its time, and a day by its name, go by the zone somebody keeps, as on the page", async () => {
    vi.setSystemTime(Date.parse("2027-01-05T20:00:00Z")); localStorage.setItem("kanbo-cal-prefs:u1", JSON.stringify({ home: "Asia/Tokyo" }));
    open({ events: [ev("a", "Roof talk", 2)] }); type("roof"); await pass(); expect(names("Events")).toEqual(["Roof talk, event, Tomorrow, 21:00"]); expect(find).toHaveBeenLastCalledWith("roof", "2027-01-06");
    type("tomorrow"); await pass(); const day = screen.getByRole("option", { name: /in Calendar/ }); await act(async () => { fireEvent.click(day); }); expect(onWish).toHaveBeenLastCalledWith({ do: "day", day: "2027-01-07" });
  });
  it("five, and \"More events\" shows twenty more in place, the highlight on the first of them", async () => {
    open({ events: many(40) }); type("lunch"); await pass(); expect(names("Events")).toHaveLength(6); expect(names("Events")![5]).toBe("More events");
    for (let i = 0; i < 30 && !on().startsWith("More events"); i++) key("ArrowDown"); expect(on()).toMatch(/^More events/); key("Enter"); expect(onClose).not.toHaveBeenCalled(); expect(names("Events")).toHaveLength(25); expect(on()).toMatch(/^Lunch 5, event/); expect(screen.getAllByText(/There are more events than these/)).toHaveLength(2);
    type("lunch 1"); expect(names("Events")!.length).toBeLessThanOrEqual(6);
  });
  it("what somebody has moved to doesn't jump, and stays in sight, when the calendars answer", async () => {
    let late!: (v: Awaited<ReturnType<typeof calApi.find>>) => void; find.mockImplementation(() => new Promise((r) => { late = r; })); open({ events: many(5, 10) }); type("lunch"); await pass();
    for (let i = 0; i < 30 && !/^Lunch 12/.test(on()); i++) key("ArrowDown"); expect(on()).toMatch(/^Lunch 12/); await act(async () => { late(said(...many(9))); }); expect(on()).toMatch(/^Lunch 12/); expect(names("Events")![0]).toMatch(/^Lunch 0/);
    key("Enter"); expect(onEvent).toHaveBeenCalledWith({ event: "e12", day: "2027-01-18", title: "Lunch 12" }); expect(onClose).toHaveBeenCalled();
  });
  it("below Docs; on the Calendar page the first under Ask", async () => {
    const t = [{ id: "t1", title: "Order lunch", status: "todo", projectId: "", assigneeId: "u1", tags: [], dependencies: [], subtasks: [], priority: "medium", description: "", focusMin: 0, comments: 0, aiScore: 0 }] as never;
    const a = open({ events: many(1) }, { tasks: t }); type("lunch"); await pass(); let g = groups().filter(Boolean); expect(g.indexOf("Events")).toBeGreaterThan(g.indexOf("Tasks")); a.unmount();
    open({ events: many(1), onPage: true }, { tasks: t }); type("lunch"); g = groups().filter(Boolean); expect(g.indexOf("Events")).toBeGreaterThan(-1); expect(g.indexOf("Events")).toBeLessThan(g.indexOf("Tasks"));
  });
  it("nobody answers: a quiet line, which is read out too; and what was found stays", async () => {
    find.mockRejectedValue(new Error("offline")); const { container } = open({ events: many(1) }); type("lunch"); await pass(); expect(names("Events")).toHaveLength(1); expect(screen.getAllByText(/^Your calendars didn’t answer/)).toHaveLength(1); expect(container.ownerDocument.querySelector('.kcmd [aria-live="polite"]')!.textContent).toMatch(/Your calendars didn’t answer/);
    type("zebra"); await pass(); expect(screen.getAllByText(/couldn’t look for events/)).toHaveLength(2);
  });
  it("while they're asked and nothing is found yet, it says that it's looking", async () => { find.mockImplementation(() => new Promise(() => undefined)); open(); type("zebra"); expect(screen.getByText(/Looking in your calendars…/)).toBeTruthy(); });
  it("without a calendar there's no group, no word of one, and nobody is asked; and so without the Calendar at all", async () => {
    const a = open({ connections: [], events: many(1) }); type("lunch"); await pass(); expect(names("Events")).toBeNull(); a.unmount(); open(null); type("lunch"); await pass(); expect(names("Events")).toBeNull(); expect(find).not.toHaveBeenCalled();
  });
});

describe("the words, and Enter", () => {
  type Got = Awaited<ReturnType<typeof calApi.find>>;
  const ai = vi.fn(() => new Promise<never>(() => undefined)), slow = () => { let late!: (v: Got) => void; find.mockImplementation(() => new Promise((r) => { late = r; })); return (v: Got) => act(async () => { late(v); }); }, roof = ev("roof", "Roof survey", -330);
  const empty = () => document.querySelector(".kcmd-empty")?.textContent ?? "", live = () => document.querySelector('.kcmd [aria-live="polite"]')!.textContent, LOOKING = "Looking in your calendars…";
  beforeEach(() => { ai.mockClear(); });
  it("the highlight goes from Ask to the event when it arrives, and Enter opens it", async () => {
    find.mockResolvedValue(said(roof)); open({}, { ai }); type("roof"); expect(on()).toMatch(/^Ask Kanbo/); await pass(); expect(on()).toMatch(/^Roof survey, event/); key("Enter"); expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "roof" })); expect(ai).not.toHaveBeenCalled();
  });
  it("not when somebody has moved it since the last letter, when it reads like a question, or when they came to ask", async () => {
    for (const how of ["tab", "arrows", "question", "ask"]) {
      const answer = slow(), a = open({}, { ai, askFirst: how === "ask", onSearchAll: vi.fn() }), words = how === "question" ? "show the roof" : `roof ${how}`; type(words); await pass();
      if (how === "tab") { key("Tab"); key("Tab"); } if (how === "arrows") { key("ArrowDown"); key("ArrowUp"); }
      await answer(said(roof)); expect(names("Events"), how).toHaveLength(1); expect(on(), how).toMatch(/^Ask Kanbo/); key("Enter"); expect(ai, how).toHaveBeenCalledTimes(1); expect(onEvent, how).not.toHaveBeenCalled(); ai.mockClear(); a.unmount();
    }
  });
  it("a letter more, and it's new words: the highlight goes again", async () => { find.mockResolvedValue(said(roof)); open({}, { onSearchAll: vi.fn() }); type("roo"); key("Tab"); key("Tab"); type("roof"); await pass(); expect(on()).toMatch(/^Roof survey/); });
  it("Enter before the calendars have answered waits for them, says so, and opens the one that comes", async () => {
    const answer = slow(); open({}, { ai }); type("roof"); key("Enter"); expect(empty()).toBe(LOOKING); expect(live()).toBe(LOOKING); key("Enter"); await pass(900); expect(ai).not.toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled();
    await answer(said(roof, ev("later", "Roof party", -3))); expect(onEvent).toHaveBeenCalledTimes(1); expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "later" })); expect(onClose).toHaveBeenCalledTimes(1); expect(ai).not.toHaveBeenCalled();
  });
  it("none comes, nobody answers, or it takes two seconds: Kanbo is asked, as today", async () => {
    let answer = slow(), a = open({}, { ai }); type("roof"); key("Enter"); await pass(); await answer(said()); expect(ai).toHaveBeenCalledTimes(1); a.unmount(); ai.mockClear();
    find.mockRejectedValue(new Error("offline")); a = open({}, { ai }); type("roofs"); key("Enter"); await pass(); expect(ai).toHaveBeenCalledTimes(1); a.unmount(); ai.mockClear();
    answer = slow(); open({}, { ai }); type("roofer"); key("Enter"); await pass(1950); expect(ai).not.toHaveBeenCalled(); await pass(100); expect(ai).toHaveBeenCalledTimes(1); await answer(said(roof)); expect(onEvent).not.toHaveBeenCalled();
  });
  it("it stops waiting when somebody types on, moves, or closes it; and a question isn't kept waiting", async () => {
    for (const how of ["types", "moves", "closes"]) {
      const all = vi.fn(), answer = slow(), a = open({}, { ai, onSearchAll: all }); type(`roof ${how}`); key("Enter"); await pass(); const again = <CommandPalette open={false} onClose={onClose} onAction={onAction} />;
      if (how === "types") type("zebra"); if (how === "moves") key("ArrowDown"); if (how === "closes") a.rerender(again); await answer(said(roof)); await pass(2500); expect(ai, how).not.toHaveBeenCalled(); expect(onEvent, how).not.toHaveBeenCalled(); expect(all, how).not.toHaveBeenCalled(); a.unmount();
    }
    slow(); open({}, { ai }); type("when is the roof survey"); key("Enter"); expect(ai).toHaveBeenCalledTimes(1);
  });
  it("what was looked through is said, and no more: events only once the calendars have answered", async () => {
    open(); type("zebra"); await pass(); expect(empty()).toBe("No tasks, projects, events or pages match “zebra”. Press Enter to ask Kanbo.");
    find.mockRejectedValueOnce(new Error("offline")); type("gorilla"); await pass(); expect(empty()).toBe("No tasks, projects or pages match “gorilla”. Press Enter to ask Kanbo.");
    find.mockResolvedValueOnce({ ...said(), warnings: [{ connectionId: "c1", provider: "google", accountEmail: "", reason: "timeout" }] }); type("okapi"); await pass(); expect(empty()).toMatch(/^No tasks, projects or pages match/);
    find.mockResolvedValue(null); type("dinner with sam"); await pass(); const had = /Of your events, Kanbo could only look through those it has here already\./; expect(empty()).toMatch(/^No tasks, projects or pages match “dinner with sam”\./); expect(empty()).toMatch(had); expect(live()).toMatch(had);
  });
  it("on a phone the row leaves out who it's with, and its spoken name keeps it", async () => {
    const ada = { attendees: [{ email: "ada@people.example", name: "Ada Moss" }] }; open({ events: [ev("a", "Roof talk", 7, ada), ev("b", "Long talk", 8, { ...ada, mine: "no" })] }); type("ada"); await pass();
    const rows = within(screen.getByRole("group", { name: "Events" })).getAllByRole("option"), meta = rows.map((r) => r.querySelector(".kcmd-meta")!); expect(rows[0]).toHaveAccessibleName(/with Ada Moss/); expect(meta[0].matches("[data-with]")).toBe(true);
    expect(meta[1].matches("[data-with]")).toBe(false); expect(meta[1].textContent).toBe("You said no · with Ada Moss"); expect(meta[1].querySelector("[data-with]")!.textContent).toBe(" · with Ada Moss");
    const css = [...document.querySelectorAll(".kcmd-layer style")].map((s) => s.textContent).join(""); expect(css).toMatch(/@media \(max-width: 599px\) \{[^@]*\.kcmd-opt \[data-with\] \{ display: none; \}/);
  });
});

describe("a day by its name", () => {
  it.each([["12 march", "Friday 12 March in Calendar", "2027-03-12"], ["next friday", "Friday 15 January in Calendar", "2027-01-15"], ["in 3 weeks", "Tuesday 26 January in Calendar", "2027-01-26"], ["last friday", "Friday 1 January in Calendar", "2027-01-01"]])("%s", async (words, label, day) => {
    open({ connections: [] }); type(words); expect(names("Go to")![0]).toMatch(new RegExp(`^${label}`)); fireEvent.click(screen.getByRole("option", { name: new RegExp(`^${label}`) })); expect(onWish).toHaveBeenCalledWith({ do: "day", day }); expect(onClose).toHaveBeenCalled();
  });
  it("a whole month", () => { open({ connections: [] }); type("march 2026"); fireEvent.click(screen.getByRole("option", { name: /^March 2026 in Calendar/ })); expect(onWish).toHaveBeenCalledWith({ do: "day", day: "2026-03-01", month: true }); });
  it("beside the tasks that are due then", () => {
    open({}, { tasks: [{ id: "t1", title: "Pay the rent", status: "todo", dueDate: "2027-03-12", projectId: "", assigneeId: "u1", tags: [], dependencies: [], subtasks: [], priority: "medium", description: "", focusMin: 0, comments: 0, aiScore: 0 }] as never }); type("12 march"); expect(names("Tasks")!.join()).toMatch(/Pay the rent/); expect(names("Go to")![0]).toMatch(/^Friday 12 March/);
  });
  it("not where the Calendar isn't offered", () => { open(null); type("12 march"); expect(screen.queryByText(/in Calendar/)).toBeNull(); });
});

describe("the calendar's commands", () => {
  const all = ["New event", "Go to a date", "Share times", "New booking link", "Show somebody’s times"], shown = async () => { await act(async () => { await vi.dynamicImportSettled(); }); return all.filter((l) => screen.queryAllByRole("option", { name: new RegExp(`^${l}`) }).length); };
  it("each where the page offers it: with an account Kanbo may write to, all of them", async () => { open(); expect(await shown()).toEqual(all); });
  it.each<[string, CalendarConnection[], boolean, string[]]>([["an account that only lets Kanbo read", [conn({ canWrite: false })], true, ["Go to a date", "Show somebody’s times"]], ["a calendar function that can only read", [conn({ canWrite: undefined })], true, ["Go to a date"]], ["no account", [], true, ["Go to a date"]],
    ["only somebody else's calendar chosen", [conn({ selectedCalendars: [{ id: "x", name: "Team", color: "#123456", primary: false, canWrite: false }] as never })], true, ["Go to a date", "Show somebody’s times"]], ["a server without booking links", [conn()], false, ["New event", "Go to a date", "Show somebody’s times"]]])("%s", async (_, connections, ready, want) => { desk.ready = ready; open({ connections }); expect(await shown()).toEqual(want); });
  it("first on the Calendar page, last anywhere else, and none where there's no Calendar", async () => {
    const rows = () => screen.getAllByRole("option").map((o) => o.textContent ?? ""), a = open({ onPage: true }); await shown(); const at = (l: string[], w: string) => l.findIndex((x) => x.startsWith(w)); let l = rows(); expect(at(l, "New event")).toBeLessThan(at(l, "New task")); a.unmount(); const b = open(); await shown(); l = rows(); expect(at(l, "New event")).toBeGreaterThan(at(l, "New task")); b.unmount(); open(null); expect(await shown()).toEqual([]);
  });
  it("picked, they're a wish for the page, not the app's own", async () => {
    for (const [label, w] of [["New event", "new"], ["Go to a date", "date"], ["Share times", "share"], ["New booking link", "link"], ["Show somebody’s times", "mates"]]) { const a = open(); await shown(); type(label); fireEvent.click(screen.getAllByRole("option", { name: new RegExp(`^${label}`) })[0]); expect(onWish).toHaveBeenLastCalledWith({ do: w }); a.unmount(); } expect(onAction).not.toHaveBeenCalled();
  });
});
