/* What the Calendar page is given: with the demo's calendars (everything works), and with a calendar function from before writing. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../../data/store";
import type { CalendarConnection, ExternalEvent } from "../../data/types";
import { CALENDAR_CHANGED } from "../calendars";
import { addDays, dayAt, instantOf, localZone, weekStartOf } from "./days";
import type { CalAccount, CalendarData } from "./types";
import { askedFirst, forgetCalendar, useCalendar } from "./useCalendar";

const zone = localZone(), today = dayAt(Date.now(), zone), from = weekStartOf(today), to = addDays(from, 13);
let connections: CalendarConnection[];
beforeEach(async () => { forgetCalendar(); connections = await store.listCalendarConnections(); });
afterEach(() => { vi.restoreAllMocks(); forgetCalendar(); });
const open = async () => { const r = renderHook(({ c }) => useCalendar(from, to, zone, c), { initialProps: { c: connections } }); await waitFor(() => expect(r.result.current.loading).toBe(false)); return r; };
const find = (d: CalendarData, title: string) => d.events.filter((e) => e.title === title);
const plan = (title: string) => ({ title, when: { start: new Date(instantOf(addDays(from, 1), 480, zone)).toISOString(), end: new Date(instantOf(addDays(from, 1), 510, zone)).toISOString(), tz: zone } });

describe("with calendars that can be changed (the demo)", () => {
  it("has the accounts, their calendars, and the events of these days", async () => {
    const { result } = await open(), d = result.current;
    expect(d.writes).toBe(true); expect(d.accounts.map((a) => [a.provider, a.canWrite, a.mayAsk, a.calendars.length])).toEqual([["google", true, false, 3], ["microsoft", true, false, 2]]);
    expect(find(d, "Team standup").length).toBeGreaterThan(5); expect(d.syncing).toBe(false); expect(d.warnings).toEqual([]);
  });
  it("makes, changes, moves and deletes, and tells the app each time", async () => {
    const told = vi.fn(); window.addEventListener(CALENDAR_CHANGED, told);
    const { result } = await open(), at = (i: number, j: number) => result.current.accounts[i].calendars[j].key; let made!: ExternalEvent;
    await act(async () => { made = await result.current.create(at(0, 0), plan("Lunch")); }); expect(find(result.current, "Lunch")).toEqual([made]);
    await act(async () => { made = await result.current.change(made, { title: "Long lunch" }); }); expect(find(result.current, "Long lunch")).toHaveLength(1); expect(find(result.current, "Lunch")).toHaveLength(0);
    await act(async () => { made = await result.current.moveTo(made, at(1, 0)); }); expect(find(result.current, "Long lunch")[0]).toMatchObject({ provider: "microsoft", calendarName: "Calendar" });
    expect(told).toHaveBeenCalledTimes(3); window.removeEventListener(CALENDAR_CHANGED, told);
    let gone!: ReturnType<CalendarData["remove"]>; act(() => { gone = result.current.remove(made); }); expect(find(result.current, "Long lunch")).toHaveLength(0);
    act(() => { gone.undo(); }); expect(find(result.current, "Long lunch")).toHaveLength(1);
    await expect(result.current.create("nobody|x", plan("x"))).rejects.toThrow(/isn't here any more/);
  });
  it("all of a series, and an answer", async () => {
    const { result } = await open(), one = find(result.current, "Launch sync")[0], n = find(result.current, "Launch sync").filter((e) => e.series === one.series).length;
    const series = find(result.current, "Launch sync").find((e) => e.series)!; let full!: ExternalEvent; await act(async () => { full = await result.current.details(series); }); expect(full.repeat).toMatch(/^FREQ=WEEKLY/);
    await act(async () => { await result.current.change(series, { title: "Launch call" }, { which: "all" }); }); await waitFor(() => expect(result.current.syncing).toBe(false));
    expect(find(result.current, "Launch call").length).toBeGreaterThanOrEqual(Math.min(n, 2));
    const asked = result.current.events.find((e) => e.mine === "asked")!; await act(() => result.current.answer(asked, "maybe")); expect(result.current.events.find((e) => e.id === asked.id)!.mine).toBe("maybe");
  });
  it("busy times come from whoever shares them", async () => {
    const { result } = await open(), got = await result.current.busy(["Maya@foundrise.example", "ada@people.example"], new Date(instantOf(from, 0, zone)).toISOString(), new Date(instantOf(to, 0, zone)).toISOString());
    expect(got.map((p) => p.shown)).toEqual([true, false]); expect(got[0].busy.length).toBeGreaterThan(3);
  });
  it("a calendar that can only be read keeps its events where they are", async () => {
    connections = connections.map((c) => ({ ...c, selectedCalendars: c.selectedCalendars!.map((x) => ({ ...x, canWrite: x.name !== "Work" })) }));
    const { result } = await open(); expect(find(result.current, "Team standup").every((e) => e.canEdit === false)).toBe(true); expect(find(result.current, "Interview: product designer")[0].canEdit).toBe(true);
  });
  it("going away and coming back shows what was there, at once", async () => {
    const first = await open(); first.unmount(); const read = vi.spyOn(store, "calendarEvents");
    const again = renderHook(() => useCalendar(from, to, zone, connections)); expect(again.result.current.loading).toBe(false); expect(find(again.result.current, "Team standup").length).toBeGreaterThan(5); expect(read).not.toHaveBeenCalled();
  });
});

describe("with a calendar function from before writing", () => {
  it("reads as it did, offers nothing and tries nothing", async () => {
    connections = connections.map(({ canWrite: _, ...c }) => c); const sender = vi.spyOn(store, "calendarSender");
    const { result } = await open(), d = result.current; expect(d.writes).toBe(false); expect(d.accounts.map((a) => [a.canWrite, a.mayAsk])).toEqual([[false, false], [false, false]]); expect(d.events.length).toBeGreaterThan(5);
    await expect(d.create(d.accounts[0].calendars[0].key, plan("x"))).rejects.toThrow("Kanbo can only read your calendars for now."); expect(await d.details(d.events[0])).toBe(d.events[0]);
    expect(await d.busy(["maya@foundrise.example"], "2027-01-01T00:00:00Z", "2027-01-02T00:00:00Z")).toEqual([{ email: "maya@foundrise.example", shown: false, busy: [] }]); expect(sender).not.toHaveBeenCalled();
  });
});

it("somebody's busy times are asked of the account at their own place first, and of a private one last", () => {
  const a = (id: string, email: string): CalAccount => ({ id, email, provider: "google", calendars: [], canWrite: true, mayAsk: false }), all = [a("home", "ada@gmail.com"), a("work", "ada@northwind.example"), a("other", "ada@gantry.example")];
  expect(askedFirst(all, "sol@gantry.example").map((x) => x.id)).toEqual(["other", "work", "home"]); expect(askedFirst(all, "sol@gmail.com").map((x) => x.id)).toEqual(["work", "other", "home"]);
});
