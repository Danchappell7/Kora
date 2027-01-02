/* What the page is asked for from the command menu (an event wherever it is, the calendar's own commands), and "Go to a date", with the demo's
   real calendar behind it. */
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, ExternalEvent } from "../../data/types";
import type { CalWish, EventLink } from "../../lib/settingsLink";
import { screenOf } from "../../test/screen";

vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00") }); });
const { store } = await import("../../data/store"), { forgetCalendar } = await import("../../lib/cal/useCalendar"), { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage"), { openDesk } = await import("./booking/desk"), { saveHiddenCalendars } = await import("../../lib/calendars");

const nothing = () => undefined, heard = vi.fn();
function Page({ at = null, wish = null, guest = false }: { at?: EventLink | null; wish?: CalWish | null; guest?: boolean }) {
  const [connections, setConnections] = useState<CalendarConnection[]>([]);
  useEffect(() => { void store.listCalendarConnections().then(setConnections); }, []);
  return <ToastProvider><CalendarPage tasks={[]} projects={[]} people={[]} me="me" connections={connections} scope="mine" onScope={nothing} at={at} onAt={heard} wish={wish} onWish={heard} readOnly={guest} onOpenTask={nothing} onPatchTask={nothing} onToggleTask={nothing} onCreateTask={nothing} onOpenSettings={nothing} /></ToastProvider>;
}
/** one of somebody's own, in the demo's calendar */
const made = async (title: string, start: string, more: Record<string, unknown> = {}): Promise<ExternalEvent> => {
  const c = (await store.listCalendarConnections())[0], cal = c.selectedCalendars?.find((x) => x.primary)?.id ?? "primary", at = new Date(start);
  const b = await (await store.calendarSender())("create", { connection: c.id, calendar: cal, tell: false, event: { title, when: { allDay: false, start: at.toISOString(), end: new Date(at.getTime() + 1_800_000).toISOString() }, ...more } });
  return b.event as ExternalEvent;
};
const link = (e: ExternalEvent): EventLink => ({ event: e.id, day: e.start.slice(0, 10), title: e.title });
const prefs = (p: object) => localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify(p));
const key = async (k: string, at: Element = document.body) => { await act(async () => { fireEvent.keyDown(at, { key: k }); }); };
const name = () => document.querySelector<HTMLButtonElement>(".kcal h2 button")!, view = () => document.querySelector<HTMLElement>(".kcal")!.dataset.view;
/** open, with its title in the panel or the sheet */
const opened = async (title: string) => { await waitFor(() => { const d = document.querySelector<HTMLElement>(".kcal-detail") ?? screen.getByRole("dialog"); expect(within(d).queryAllByText(title).length + within(d).queryAllByDisplayValue(title).length).toBeGreaterThan(0); }, { timeout: 4000 }); };
const ready = () => waitFor(() => expect(document.querySelector(".kcb-open, .kmg-dots, .kcl-day, .kcal-body button")).toBeTruthy(), { timeout: 4000 });

let wide: ReturnType<typeof screenOf>;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); heard.mockClear(); });
afterEach(() => { openDesk(null); cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("an event it's asked for from the command menu", () => {
  it("eleven months back", async () => {
    const e = await made("Roof survey", "2026-02-10T14:00"); render(<Page at={link(e)} />); expect(heard).toHaveBeenCalled(); await opened("Roof survey"); expect(name().textContent).toMatch(/February 2026/); expect(document.querySelector(`[data-block="${e.id}"][data-sel]`)).toBeTruthy();
  });
  it("in the month, also one that stands under \"N more\"", async () => {
    prefs({ view: "month" }); const all: ExternalEvent[] = []; for (let i = 0; i < 9; i++) all.push(await made(`Viewing ${i}`, `2026-09-15T${10 + i}:00`)); const e = all[8];
    render(<Page at={link(e)} />); await opened("Viewing 8"); expect(view()).toBe("month"); expect(document.querySelector(`[data-block="${e.id}"]`)).toBeNull(); expect(screen.getAllByRole("button", { name: /more on Tuesday 15 September/ })).toHaveLength(1);
  });
  it("on a Saturday while weekends are left out: that day by itself, from the week and from the month", async () => {
    const e = await made("Boat trip", "2026-10-17T10:00"); for (const v of ["days", "month"]) { prefs({ view: v, weekends: false }); render(<Page at={link(e)} />); await opened("Boat trip"); await waitFor(() => expect(document.querySelector(`[data-block="${e.id}"][data-sel]`)).toBeTruthy()); expect(name().textContent).toMatch(/Saturday 17 October/); cleanup(); }
  });
  it("in the list; and on a phone, in its sheet", async () => {
    prefs({ view: "list" }); const e = await made("Roof talk", "2026-11-11T14:00"); render(<Page at={link(e)} />); await opened("Roof talk"); expect(view()).toBe("list"); cleanup();
    wide.back(); wide = screenOf(390); for (const v of ["days", "month", "list"]) { prefs({ view: v }); render(<Page at={link(e)} />); await opened("Roof talk"); cleanup(); }
  });
  it("one they've said no to, though those are left out", async () => {
    prefs({ declined: false }); const l = (await store.calendarEvents("2027-01-01T00:00:00Z", "2027-01-20T00:00:00Z")).events, e = l.find((x) => x.mine && x.mine !== "no" && !x.allDay)!;
    await (await store.calendarSender())("answer", { connection: e.connectionId, calendar: e.calendarId, event: e.ref, id: e.ref, ref: e.ref, answer: "no", which: "this", tell: false }); forgetCalendar();
    const now = (await store.calendarEvents("2027-01-01T00:00:00Z", "2027-01-20T00:00:00Z")).events.find((x) => x.id === e.id)!; expect(now.mine).toBe("no"); render(<Page at={link(now)} />); await opened(now.title);
  });
  it("one that isn't there any more: its day, and the page says so once it has looked again", async () => {
    render(<Page at={{ event: "gone", day: "2026-06-10", title: "Old plans" }} />); await waitFor(() => expect(screen.getAllByText("“Old plans” isn’t in your calendar any more.").length).toBeGreaterThan(0), { timeout: 4000 }); expect(name().textContent).toMatch(/June 2026/);
  });
  it("when some calendars didn't answer, it doesn't say it's gone", async () => {
    const real = store.calendarEvents, c = (await store.listCalendarConnections())[0], no = vi.spyOn(store, "calendarEvents").mockImplementation(async (a, b) => ({ ...(await real.call(store, a, b)), warnings: [{ connectionId: c.id, provider: c.provider, accountEmail: c.accountEmail, reason: "timeout" }] as never }));
    render(<Page at={{ event: "gone", day: "2026-06-10", title: "Old plans" }} />); await waitFor(() => expect(screen.getAllByText(/can’t find “Old plans” just now/).length).toBeGreaterThan(0), { timeout: 4000 }); no.mockRestore();
  });
  it("one in a calendar that has been hidden since: that's said", async () => {
    const e = await made("Roof survey", "2026-02-10T14:00"); saveHiddenCalendars(new Set([`${e.connectionId}|${e.calendarId}`])); render(<Page at={link(e)} />); await waitFor(() => expect(screen.getAllByText("“Roof survey” is in a calendar you’ve hidden here.").length).toBeGreaterThan(0), { timeout: 4000 });
  });
});

describe("the one that's open is the one the keys act on", () => {
  const el = (e: ExternalEvent) => [...document.querySelectorAll<HTMLElement>(".kcal-body [data-block]")].find((x) => (x.dataset.id ?? x.dataset.block) === e.id)?.querySelector<HTMLElement>(".kcb-open") ?? null;
  const there = async (e: ExternalEvent) => { await waitFor(() => expect(el(e)).toBeTruthy(), { timeout: 4000 }); return el(e)!; }, label = (e: ExternalEvent) => el(e)!.getAttribute("aria-label")!;
  const gone = (e: ExternalEvent) => waitFor(() => expect(screen.getAllByText(`Deleted “${e.title}”`).length).toBeGreaterThan(0)), stays = (e: ExternalEvent) => expect(screen.queryAllByText(`Deleted “${e.title}”`)).toHaveLength(0), press = async (b: HTMLElement) => { act(() => b.focus()); await act(async () => { fireEvent.click(b); }); }, now = () => document.activeElement as HTMLElement;
  const rest = () => act(() => new Promise<void>((r) => { setTimeout(r, 750); })), two = async (n: string, day = "2027-01-07") => [await made(`Alpha ${n}`, `${day}T07:00`), await made(`Beta ${n}`, `${day}T07:45`)] as const;
  it.each([["days", "05"], ["month", "16"], ["list", "08"]])("asked for while another one has the focus, it gets that too: Delete is for the one that's open (%s)", async (v, d) => {
    prefs({ view: v }); const [a, b] = await two(v, `2027-01-${d}`), { rerender } = render(<Page />); await press(await there(a)); await opened(a.title); rerender(<Page at={link(b)} />); await opened(b.title);
    await waitFor(() => expect(now()).toBe(el(b))); await key("Delete", now()); await gone(b); stays(a);
  });
  it("under \"N more\" it has no block: then nothing has the focus, and Delete is still for the one that's open", async () => {
    prefs({ view: "month" }); const a = await made("Alpha early", "2027-01-13T08:00"), all: ExternalEvent[] = []; for (let i = 0; i < 9; i++) all.push(await made(`Viewing ${i} of it`, `2027-01-14T${10 + i}:00`)); const b = all[8];
    const { rerender } = render(<Page />); await press(await there(a)); rerender(<Page at={link(b)} />); await opened(b.title); expect(el(b)).toBeNull(); await waitFor(() => expect(now()).toBe(document.body)); await key("Delete"); await gone(b); stays(a);
  });
  it("chosen in \"What's next\", the focus is on it; just made, it's in its panel, where Backspace isn't \"delete this\"", async () => {
    const [a] = await two("next"), c = await made("Call the framer", "2027-01-04T15:00"); render(<Page />); await there(a); await act(async () => { fireEvent.click(within(document.querySelector<HTMLElement>(".kcal-detail")!).getByRole("button", { name: /Call the framer/ })); }); await opened(c.title); await waitFor(() => expect(now()).toBe(el(c)));
    act(() => el(a)!.focus()); await key("c", now()); fireEvent.change(screen.getByPlaceholderText(/^What is it/), { target: { value: "Gamma varnish 5pm" } }); await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Add event/ })); }); await opened("Gamma varnish"); await waitFor(() => expect(now().closest(".kcal-detail")).toBeTruthy());
    await key("Backspace", now()); await rest(); stays(a); stays(c); expect(label(c)).toMatch(/^Call the framer/); expect([...document.querySelectorAll(".kcal-body .kcb-open")].filter((x) => /^Gamma varnish, event/.test(x.getAttribute("aria-label") ?? ""))).toHaveLength(1);
  });
  it("a key on another block than the one that's open changes nothing: that one opens first", async () => {
    const [a, b] = await two("keys"); render(<Page />); await press(await there(b)); await opened(b.title); act(() => el(a)!.focus()); await key("Delete", now()); await opened(a.title); stays(a); stays(b); expect(screen.getAllByText(/“Alpha keys” is open now/).length).toBeGreaterThan(0);
    const was = label(b); act(() => el(b)!.focus()); const hold = (o: object) => act(async () => { fireEvent.keyDown(now(), { key: "ArrowDown", shiftKey: true, ...o }); }); await hold({}); await hold({ repeat: true }); await rest(); await opened(b.title); expect(label(b)).toBe(was);
    await hold({}); await rest(); await waitFor(() => expect(label(b)).not.toBe(was)); act(() => el(b)!.focus()); await key("Delete", now()); await gone(b); stays(a);
  });
  it("one that's pressed with the focus elsewhere (Safari, a finger) is the one Delete is for", async () => {
    const [a, b] = await two("pressed"); render(<Page />); const x = await there(a); act(() => x.focus()); await act(async () => { fireEvent.click(el(b)!); }); await opened(b.title); expect(now()).not.toBe(x); await key("Delete", now()); await gone(b); stays(a);
  });
  it("a copy is open, and has the focus", async () => {
    const [a] = await two("copied", "2027-01-08"); render(<Page />); const x = await there(a); act(() => x.focus()); fireEvent.contextMenu(x, { clientX: 5, clientY: 5 }); await act(async () => { fireEvent.click(await screen.findByText("Make a copy")); });
    await waitFor(() => { const at = now().closest<HTMLElement>("[data-block]")!; expect(now().getAttribute("aria-label")).toMatch(/^Alpha copied/); expect(at.dataset.block).not.toBe(a.id); expect(at.matches("[data-sel]")).toBe(true); });
  });
  it("with nothing open, a key is for the block it's pressed on, in the list too", async () => {
    for (const v of ["days", "list"]) { prefs({ view: v }); const [a] = await two(`alone ${v}`); render(<Page />); const x = await there(a); act(() => x.focus()); await key("Delete", x); await gone(a); cleanup(); }
  });
  it("somebody who's typing by then keeps the field; and on a phone the focus is in its sheet, and isn't back at the other one after", async () => {
    const [a, b] = await two("typed"), { rerender } = render(<Page />); await press(await there(a)); await key(".", now()); const f = screen.getByRole("textbox", { name: "Go to a date" }); expect(now()).toBe(f); rerender(<Page at={link(b)} />); await opened(b.title); expect(now()).toBe(f); cleanup();
    wide.back(); wide = screenOf(390); prefs({ view: "list" }); const r = render(<Page />); act(() => undefined); const x = await there(a); act(() => x.focus()); r.rerender(<Page at={link(b)} />); await opened(b.title); await waitFor(() => expect(screen.getByRole("dialog").contains(now())).toBe(true)); await key("Escape", now()); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(now()).not.toBe(el(a));
  });
});

describe("a day that's left out of the view (weekends off)", () => {
  const go = async (words: string) => { await key("."); fireEvent.change(screen.getByRole("textbox", { name: "Go to a date" }), { target: { value: words } }); await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Go to a date" }).closest("form")!); }); };
  const alone = (words: RegExp) => waitFor(() => { expect(view()).toBe("days"); expect(document.querySelectorAll(".kcg-day")).toHaveLength(1); expect(name().textContent).toMatch(words); }, { timeout: 4000 });
  it.each(["days", "month"])("by its name, from the command menu and in the small month: that day by itself (%s)", async (v) => {
    const off = () => prefs({ view: v, weekends: false }); off(); render(<Page />); await ready(); await go("23 jan"); await alone(/Saturday 23 January/); cleanup();
    off(); render(<Page wish={{ do: "day", day: "2027-01-24" }} />); await alone(/Sunday 24 January/); cleanup();
    off(); render(<Page />); await ready(); await act(async () => { fireEvent.click(within(document.querySelector<HTMLElement>(".kcp-minigrid")!).getByRole("button", { name: /^Saturday 16 January/ })); }); await alone(/Saturday 16 January/);
  });
  it("a weekday stays in its week; in the list a Saturday is there already; and a month that begins on a Sunday begins on its Monday", async () => {
    prefs({ weekends: false }); render(<Page />); await ready(); await go("22 jan"); expect(document.querySelectorAll(".kcg-day")).toHaveLength(5); await go("august 2027"); expect(document.querySelectorAll(".kcg-day")).toHaveLength(5); expect(screen.getByRole("group", { name: "Monday 2 August" })).toBeTruthy(); cleanup();
    prefs({ weekends: false }); render(<Page wish={{ do: "day", day: "2027-08-01", month: true }} />); await waitFor(() => expect(screen.getByRole("group", { name: "Monday 2 August" })).toBeTruthy()); expect(document.querySelectorAll(".kcg-day")).toHaveLength(5); cleanup();
    prefs({ weekends: false, view: "list" }); render(<Page />); await ready(); await go("23 jan"); expect(view()).toBe("list");
  });
});

describe("the calendar's commands, from anywhere", () => {
  const field = () => screen.queryByRole("textbox", { name: "Go to a date" });
  it("New event: the form, though the page has only just opened", async () => { render(<Page wish={{ do: "new" }} />); expect(heard).toHaveBeenCalled(); await waitFor(() => expect(screen.getByPlaceholderText(/^What is it/)).toBeTruthy(), { timeout: 4000 }); });
  it("Go to a date: its field; and just a day: that day", async () => {
    const { rerender } = render(<Page wish={{ do: "date" }} />); await waitFor(() => expect(field()).toBeTruthy()); await key("Escape"); rerender(<Page wish={{ do: "day", day: "2028-03-12" }} />); await waitFor(() => expect(name().textContent).toMatch(/March 2028/));
  });
  it("Share times and New booking link: their forms", async () => {
    render(<Page wish={{ do: "share" }} />); await waitFor(() => expect(document.querySelector(".kcal-desk, .kdesk, [data-desk]") ?? screen.queryByRole("button", { name: /^Make the link/ })).toBeTruthy(), { timeout: 4000 }); cleanup(); act(() => openDesk(null));
    render(<Page wish={{ do: "link" }} />); await waitFor(() => expect(screen.getAllByRole("button", { name: /^Make the link/ }).length).toBeGreaterThan(0), { timeout: 4000 });
  });
  it("Show somebody's times: that field, though the panel was shut and its part folded", async () => {
    prefs({ side: false, folded: ["mates"] }); render(<Page wish={{ do: "mates" }} />); await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("See when somebody is busy"), { timeout: 4000 });
  });
  it("one that's asked for again after it was done", async () => {
    const { rerender } = render(<Page wish={{ do: "new" }} />); await waitFor(() => expect(screen.getByPlaceholderText(/^What is it/)).toBeTruthy(), { timeout: 4000 }); await key("Escape"); await waitFor(() => expect(screen.queryByPlaceholderText(/^What is it/)).toBeNull());
    rerender(<Page wish={null} />); rerender(<Page wish={{ do: "new" }} />); await waitFor(() => expect(screen.getByPlaceholderText(/^What is it/)).toBeTruthy());
  });
});

describe("Go to a date", () => {
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Go to a date" }), says = () => document.getElementById(field().getAttribute("aria-describedby")!)!.textContent, type = (v: string) => fireEvent.change(field(), { target: { value: v } }), enter = () => act(async () => { fireEvent.submit(field().closest("form")!); });
  it(". opens it, it says what it understood, and Enter goes there", async () => {
    render(<Page />); await ready(); await key("."); expect(document.activeElement).toBe(field()); expect(says()).toMatch(/^For example: 12 March/); type("12 march"); expect(says()).toBe("Friday 12 March 2027"); await enter();
    expect(screen.queryByRole("dialog", { name: "Go to a date" })).toBeNull(); expect(name().textContent).toMatch(/March 2027/);
  });
  it("a press on the month's name opens it too; what it can't read it says, and Enter does nothing", async () => {
    render(<Page />); await ready(); const was = name().textContent; await act(async () => { fireEvent.click(name()); }); type("the day after the party"); expect(says()).toMatch(/can’t read that as a day. Try 12 March/); expect(field()).toHaveAttribute("aria-invalid", "true"); await enter(); expect(field()).toBeTruthy(); expect(name().textContent).toBe(was);
  });
  it("Esc closes it, and the focus goes back to where it was", async () => {
    render(<Page />); await ready(); const was = await waitFor(() => { const b = document.querySelector<HTMLElement>(".kcb-open"); expect(b).toBeTruthy(); return b!; }, { timeout: 4000 }); was.focus(); await key(".", was); expect(document.activeElement).toBe(field()); await key("Escape", field()); expect(screen.queryByRole("dialog", { name: "Go to a date" })).toBeNull(); expect(document.activeElement).toBe(was);
    await act(async () => { name().focus(); fireEvent.click(name()); }); await key("Escape", field()); expect(document.activeElement).toBe(name());
  });
  it("on a phone the small month is under it, and the field doesn't bring the keyboard up", async () => {
    wide.back(); wide = screenOf(390); render(<Page />); await ready(); await act(async () => { fireEvent.click(name()); }); const d = screen.getByRole("dialog", { name: "Go to a date" }); expect(document.activeElement).not.toBe(field()); expect(d.contains(document.activeElement)).toBe(true);
    type("march 2026"); expect(says()).toBe("March 2026"); await act(async () => { fireEvent.click(within(d).getByRole("button", { name: /^Tuesday 10 March/ })); }); expect(screen.queryByRole("dialog", { name: "Go to a date" })).toBeNull(); expect(name().textContent).toMatch(/Mar 2026/);
  });
});
