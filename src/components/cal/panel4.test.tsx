import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, EventPerson, ExternalEvent } from "../../data/types";
import { CalendarError, store } from "../../data/store";
import { shownAs } from "../../lib/cal/changes";
import type { EventInput } from "../../lib/cal/types";
import { forgetCalendar } from "../../lib/cal/useCalendar";
import { clearTaskDrafts } from "../../lib/taskDrafts";
import { clearUndo } from "../../lib/undoStack";
import { screenOf } from "../../test/screen";
import { ToastProvider } from "../Toast";
import { CalendarPage } from "./CalendarPage";
import { sizes, spot } from "./grid/bench.testkit";
import { carry, discard, edit, follow, oneOf, sameOne, sending, unsavedOf } from "./panel/unsaved";
import { formOf } from "../../lib/cal/fields";
import { goingAndBack } from "../../lib/pageGoing";

/* The ways back to what was typed: in something new, and in an event that isn't where it was. The page with its real book, over a small calendar
   that names the days of a series by their first time, as Google does. */
type Body = Record<string, unknown>;
let there: Map<string, ExternalEvent>, calls: { action: string; b: Body }[], n: number, slow: RegExp | null, freed: (() => void)[], down: boolean, unread: boolean, late: RegExp | null;
const KEPT = "kanbo-unsaved:robin:calendar", LONG = "accounts.payable.department@northwindstudio.people.example";
const at = (d: number, h = 9, m = 0) => new Date(Date.UTC(2027, 0, d, h, m)).toISOString(), stamp = (iso: string) => iso.replace(/[-:]|\.\d+/g, "");
const robin: EventPerson = { email: "robin@people.example", name: "Robin Hale", self: true, organizer: true, rsvp: "yes" }, ada: EventPerson = { email: "ada@people.example", name: "Ada Park", rsvp: "yes" };
const put = (ref: string, o: Partial<ExternalEvent> = {}) => { const e = { id: `primary/${ref}`, ref, title: ref, start: at(4, 10, 30), end: at(4, 11, 30), allDay: false, provider: "google", connectionId: "g", calendarId: "primary", etag: String(++n), canEdit: true, canInvite: true, attendees: [], ...o } as ExternalEvent; there.set(ref, e); return e; };
/** a day of a series: its id says when it was first meant to be */
const dayOf = (series: string, d: number, h = 9, o: Partial<ExternalEvent> = {}, title = "Standup") => put(`${series}_${stamp(at(d, h))}`, { title, series, start: at(d, h), end: at(d, h, 30), ...o });
const daily = (o: Partial<ExternalEvent> = {}) => { for (const d of [4, 5, 6, 7, 8]) dayOf("S", d, 9, o); };
/** the whole series, moved in Google itself: every day of it has another id */
const moveAll = (days: number, hours: number, series = "S") => { for (const [ref, e] of [...there]) if (e.series === series) { there.delete(ref); const go = (x: string) => new Date(Date.parse(x) + days * 86_400_000 + hours * 3_600_000).toISOString(); put(`${series}_${stamp(go(e.start))}`, { ...e, id: undefined, ref: undefined, start: go(e.start), end: go(e.end) } as Partial<ExternalEvent>); } for (const [ref, e] of there) { e.ref = ref; e.id = `primary/${ref}`; } };
let rule = "FREQ=DAILY";
function answer(action: string, b: Body): Body {
  const e = there.get(String(b.ref ?? "")), patch = (b.event ?? {}) as Partial<EventInput>;
  if (action === "create") { const key = String(b.key); return { event: put(key, { ...shownAs({ id: "", title: "", start: "", end: "", allDay: false, provider: "google" } as ExternalEvent, patch), id: `primary/${key}`, ref: key }) }; }
  if (action === "made") return { event: there.get(String(b.key)) ?? null };
  if (!e || (b.calendar && b.calendar !== e.calendarId)) throw new CalendarError("That event isn't in the calendar any more.", 404, "gone");
  if (action === "event") return { event: { ...e, repeat: e.series ? rule : null } };
  if (action === "change") { const now = { ...shownAs(e, patch), etag: String(++n) }; there.set(e.ref!, now); return { event: now, series: false, before: { id: e.ref, put: {}, left: {} } }; }
  throw new Error(action);
}
const conns: CalendarConnection[] = [{ id: "g", provider: "google", accountEmail: "robin@people.example", canWrite: true, selectedCalendars: [{ id: "primary", name: "Robin", color: "#4285f4", primary: true, canWrite: true }] }];
const people = [{ id: "robin", name: "Robin Hale", email: "robin@people.example" }, { id: "ada", name: "Ada Park", email: "ada@people.example" }], nothing = () => undefined;
const nap = (ms = 20) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });
const page = (c = conns, back?: () => void, uncover?: (then: () => void) => void) => <CalendarPage onUncover={uncover} tasks={[]} projects={[]} people={people} me="robin" connections={c} scope="mine" onScope={nothing} readOnly={false} onOpenTask={nothing} onPatchTask={nothing} onToggleTask={nothing} onCreateTask={nothing} onOpenSettings={nothing} onComeBack={back} />;
const show = async (c = conns) => { const r = render(<ToastProvider>{page(c)}</ToastProvider>); await nap(40); return r; };
/** the app around it: this page is open, or another one is. Its messages stay */
const inApp = async () => { let to!: (on: boolean) => void; const App = () => { const [on, set] = useState(true); to = set; return <ToastProvider>{on ? page(conns, () => set(true)) : <p>Today</p>}</ToastProvider>; }; render(<App />); await nap(40); return { leave: async () => { act(() => to(false)); await nap(40); expect(screen.getByText("Today")).toBeTruthy(); }, back: async () => { act(() => to(true)); await nap(40); } }; };
const box = () => document.querySelector<HTMLElement>(".kcal-detail, .kcp-sheet.kcp-detail"), right = () => within(box()!);
const field = (name: string) => right().getByLabelText(name, { selector: "input, textarea" }) as HTMLInputElement;
const type = (name: string, value: string) => { const el = field(name); act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const press = async (name: string | RegExp, where: { getByRole: typeof screen.getByRole } = right()) => { await act(async () => { fireEvent.click(where.getByRole("button", { name })); }); await nap(40); };
const blocks = (name: RegExp) => [...document.querySelectorAll<HTMLElement>(".kcal-body .kcb-open")].filter((b) => name.test(b.getAttribute("aria-label") ?? ""));
const open = async (name: RegExp) => { await act(async () => { fireEvent.click(blocks(name)[0]); }); await nap(); };
const key = async (k: string) => { act(() => (document.activeElement as HTMLElement | null)?.blur()); fireEvent.keyDown(document.body, { key: k }); await nap(); };
/** the days are read again, as they are when somebody comes back to the page */
const again = async () => { act(() => { window.dispatchEvent(new Event("online")); }); await nap(40); };
const messages = () => [...document.querySelectorAll(".ktoast-msg")].map((x) => x.textContent ?? ""), strip = () => document.querySelector<HTMLElement>(".kcp-strip");
const created = () => calls.filter((c) => c.action === "create").map((c) => { const e = c.b.event as EventInput; return [e.title, "start" in e.when ? e.when.start : e.when.day, e.repeat ?? null]; });
const reload = async (c?: CalendarConnection[]) => { const was = sessionStorage.getItem(KEPT); cleanup(); clearTaskDrafts(); forgetCalendar(); clearUndo(); if (was) sessionStorage.setItem(KEPT, was); return await show(c); };
/** a press on the hours, and one on a day of the month */
const tap = async (col: number, at: number) => { const r = sizes(), a = spot(col, at), el = document.querySelector(".kcg-canvas")!; try { fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...a }); fireEvent.pointerUp(window, { pointerId: 1, ...a }); await act(async () => { fireEvent.click(el, a); }); await nap(); } finally { r.mockRestore(); } };
const tapDay = async (col: number, week: number) => { const r = sizes(), weeks = document.querySelector(".kmg-weeks")!, a = { clientX: 56 + (col + 0.5) * 100, clientY: 100 + (week + 0.5) * 120 }; fireEvent.pointerDown(weeks, { button: 0, pointerId: 1, ...a }); fireEvent.pointerUp(window, { pointerId: 1, ...a }); await act(async () => { fireEvent.click(weeks, a); }); await nap(); r.mockRestore(); };
/** a finger held on the hours, and lifted */
const hold = async (col: number, at: number) => { const r = sizes(), a = { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0, ...spot(col, at) }; try { fireEvent.pointerDown(document.querySelector(".kcg-canvas")!, a); await nap(450); await act(async () => { fireEvent.pointerUp(window, a); }); await nap(); } finally { r.mockRestore(); } };
/** what was added: its name, when it begins and when it ends */
const times = () => calls.filter((c) => c.action === "create").map((c) => { const e = c.b.event as EventInput; return [e.title, ...("start" in e.when ? [e.when.start, e.when.end] : [e.when.day])]; });
/** the calendar answers again, and what's been waiting for it is answered */
const answers = async () => { slow = late = null; for (let i = 0; i < 6; i++) { await act(async () => { freed.splice(0).forEach((f) => f()); }); await nap(); } };
/** drawn on the days, by hand */
const draw = async (col: number, from: number, to: number) => { const r = sizes(), a = spot(col, from), z = spot(col, to); try { fireEvent.pointerDown(document.querySelector(".kcg-canvas")!, { button: 0, pointerId: 1, ...a }); fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...z }); await act(async () => { fireEvent.pointerUp(window, { pointerId: 1, ...z }); }); await nap(); } finally { r.mockRestore(); } };

let wide: ReturnType<typeof screenOf>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00Z") }); localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); clearUndo();
  there = new Map(); calls = []; n = 0; slow = null; freed = []; down = unread = false; late = null; rule = "FREQ=DAILY";
  vi.spyOn(store, "calendarEvents").mockImplementation(async (from, to) => { if (late) await new Promise<void>((r) => { freed.push(r); }); return unread ? { events: [], warnings: [{ connectionId: "g", accountEmail: "robin@people.example", reason: "unavailable" } as never] } : { events: [...there.values()].filter((e) => e.start < to && e.end > from).map((e) => structuredClone(e)), warnings: [] }; });
  vi.spyOn(store, "calendarSender").mockImplementation(async () => async (action, b) => {
    calls.push({ action, b: structuredClone(b) }); if (down) throw new TypeError("Failed to fetch"); if (slow?.test(action)) await new Promise<void>((r) => { freed.push(r); });
    return structuredClone(answer(action, b));
  });
});
afterEach(() => { cleanup(); clearTaskDrafts(); forgetCalendar(); clearUndo(); wide.back(); vi.useRealTimers(); });

describe("something new that was put aside, taken up again", () => {
  const half = async (words: string) => { await show(); await key("c"); type("Title", words); await press("Cancel"); };
  it.each([["the line in the next form", async () => { await key("c"); await press("Go on with it"); }], ["the message", async () => { await press("Go on", screen); }]])("%s brings back its words, its day and its time", async (_, back) => {
    await half("Walk thu 2pm"); await back(); expect(field("Title").value).toBe("Walk thu 2pm"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(7, 14), null]]);
  });
  it.each([["the line", async () => { await key("c"); await press("Go on with it"); }], ["the message", async () => { await press("Go on", screen); }]])("…and how it repeats, with its day and time set by hand: by %s", async (_, back) => {
    await show(); await key("c"); type("Title", "Gym every tue 7am"); await nap(); type("Starts", "08:15"); fireEvent.blur(field("Starts")); await nap(); await press("Cancel"); await back();
    await press(/^Add event/); expect(created()).toEqual([["Gym", at(5, 8, 15), expect.stringContaining("BYDAY=TU")]]);
  });
  it("the New button's place is no place either, nor one a month proposes", async () => { await half("Walk thu 2pm"); await press("New", screen); await press("Go on with it"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(7, 14), null]]); });
  it("its day is shown, if it isn't among these", async () => { await half("Walk 21 jan 2pm"); await key("c"); await press("Go on with it"); await waitFor(() => expect(document.querySelector('.kcal-body [data-id="draft"], .kcal-body [data-block="draft"]')).toBeTruthy()); await press(/^Add event/); expect(created()[0][1]).toBe(at(21, 14)); });
  it.each([["the line", async () => { await press("Go on with it"); }], ["the message", async () => { await press("Go on", screen); }]])("a place drawn for the new one is newer, and takes the other's: by %s", async (_, back) => {
    await half("Walk thu 2pm"); await draw(4, 600, 690); await back(); expect(field("Title").value).toBe("Walk"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(8, 10), null]]);
  });
  it("…and so does a time set in the new form", async () => { await half("Walk thu 2pm"); await key("c"); type("Starts", "16:00"); fireEvent.blur(field("Starts")); await nap(); await press("Go on with it"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(4, 16), null]]); });
  it("with words in the form that's open, that one is kept as it is, and this one comes back as it was", async () => {
    await half("Walk thu 2pm"); await draw(4, 600, 690); type("Title", "Paint"); await press("Go on", screen); expect(field("Title").value).toBe("Walk thu 2pm"); expect(messages()).toEqual(["“Paint” isn't added yet. Kanbo keeps it."]);
    await press("Go on", screen); await press(/^Add event/); expect(created()).toEqual([["Paint", at(8, 10), null]]);
  });
  it("a day pressed in a month says nothing of the hour: that one stays", async () => {
    await half("Walk thu 2pm"); await key("m"); await tapDay(4, 1);
    await press("Go on with it"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(8, 14), null]]);
  });
  it("a press says nothing of its length: it's as long as it was. Drawn, it's as long as that, whatever its words said", async () => {
    await show(); await draw(0, 600, 720); type("Title", "Workshop"); await press("Cancel"); await tap(3, 840); await press("Go on with it"); await press(/^Add event/);
    await key("c"); type("Title", "Walk thu 2pm"); await press("Cancel"); await draw(4, 540, 720); await press("Go on with it"); await press(/^Add event/);
    expect(times()).toEqual([["Workshop", at(7, 14), at(7, 16)], ["Walk", at(8, 9), at(8, 12)]]);
  });
  it("…nor does a finger that's held and lifted", async () => { await show(); await draw(0, 600, 720); type("Title", "Workshop"); await press("Cancel"); await hold(3, 840); await press("Go on with it"); await press(/^Add event/); expect(times()).toEqual([["Workshop", at(7, 14), at(7, 16)]]); });
  it("…and so it is for the one that's open: pressed somewhere else, it goes there as it is; pulled longer, that's its length", async () => {
    await show(); await draw(0, 600, 720); type("Title", "Workshop"); await nap(); const r = sizes(); fireEvent.pointerDown(document.querySelector(".kcg-canvas")!, { button: 0, pointerId: 1, ...spot(3, 840) }); fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...spot(3, 900) }); await act(async () => { fireEvent.pointerUp(window, { pointerId: 1, ...spot(3, 900) }); }); await nap(); r.mockRestore();
    await press(/^Add event/); expect(times()).toEqual([["Workshop", at(7, 14), at(7, 15)]]);
  });
  it("a place keeps what was said of it in the view it was pressed in: the hour of the week in the month, and no hour the other way round", async () => {
    await half("Walk thu 2pm"); await tap(4, 900); await key("m"); await press("Go on with it"); await press(/^Add event/); await key("w");
    await key("c"); type("Title", "Run thu 2pm"); await press("Cancel"); await key("m"); await tapDay(2, 1); await key("w"); await press("Go on with it"); await press(/^Add event/);
    expect(times().map((t) => t.slice(0, 2))).toEqual([["Walk", at(8, 15)], ["Run", at(6, 14)]]);
  });
  it("its message stays when the page goes: pressed on another one, it opens the calendar with it; and so after coming back", async () => {
    const app = await inApp(); await key("c"); type("Title", "Walk thu 2pm"); await press("Cancel"); await app.leave(); await press("Go on", screen); expect(field("Title").value).toBe("Walk thu 2pm"); await press("Cancel");
    await app.leave(); await app.back(); await press("Go on", screen); expect(field("Title").value).toBe("Walk thu 2pm"); await press(/^Add event/); expect(created()).toEqual([["Walk", at(7, 14), null]]); expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
  it("…as it is for one that was still open when the page went", async () => {
    const app = await inApp(); await key("c"); type("Title", "Walk thu 2pm"); await app.leave(); expect(messages()).toEqual(["“Walk thu 2pm” isn't added yet. Kanbo keeps it."]); await press("Go on", screen); expect(field("Title").value).toBe("Walk thu 2pm"); expect(messages()).toEqual([]);
  });
  it("signed out, a message that's still there brings nothing back", async () => {
    const app = await inApp(); await key("c"); type("Title", "Walk thu 2pm"); await press("Cancel"); await app.leave(); act(() => clearTaskDrafts()); await press("Go on", screen); expect(screen.getByText("Today")).toBeTruthy(); await app.back(); expect(screen.queryByRole("button", { name: /^Add event/ })).toBeNull(); expect(messages()).toEqual([]);
  });
  it("New, with a form open that says when it is, leaves it where it is", async () => { await show(); await key("c"); type("Title", "Walk thu 2pm"); await key("c"); expect(field("Title").value).toBe("Walk thu 2pm"); expect(document.activeElement).toBe(field("Title")); await press(/^Add event/); expect(created()).toEqual([["Walk", at(7, 14), null]]); });
});

describe("words that aren't saved yet, and a press or a change that nobody meant for them", () => {
  const two = async () => { put("Design", { start: at(4, 14), end: at(4, 15) }); put("Review", { start: at(5, 14), end: at(5, 15) }); put("Lunch", { start: at(6, 12), end: at(6, 13) }); await show(); for (const t of ["Design", "Review"]) { await open(new RegExp(`^${t}`)); type("Notes", `for ${t}`); } await open(/^Lunch/); };
  const by = (name: string, detail: number) => act(async () => { fireEvent.click(within(strip()!).getByRole("button", { name }), { detail }); });
  it("two quick clicks on Discard throw away one event's words, not the next one's too", async () => {
    await two(); const [one, next] = /“Design”/.test(strip()!.textContent!) ? ["Design", "Review"] : ["Review", "Design"]; await nap(480); await by("Discard", 1); await by("Discard", 2); expect(strip()!.textContent).toContain(`Your changes to “${next}” aren't saved`); expect(sessionStorage.getItem(KEPT)).toContain(`for ${next}`); expect(sessionStorage.getItem(KEPT)).not.toContain(`for ${one}`);
    await nap(480); await by("Discard", 1); expect(strip()).toBeNull();
  });
  it("and an Enter that's held is one press", async () => { await two(); const b = within(strip()!).getByRole("button", { name: "Discard" }); expect(fireEvent.keyDown(b, { key: "Enter" })).toBe(true); expect(fireEvent.keyDown(b, { key: "Enter", repeat: true })).toBe(false); });
  it("the account can only be read by now: they're there to read and to copy, and aren't sent", async () => {
    put("Design", { start: at(4, 14), end: at(4, 15) }); await show(); await open(/^Design/); type("Title", "Design, again"); type("Notes", "Bring the plan\nand the keys"); const copied = vi.fn(async () => undefined); Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true });
    for (const e of there.values()) e.canEdit = e.canInvite = false; calls = []; await reload([{ ...conns[0], canWrite: false, selectedCalendars: [{ ...conns[0].selectedCalendars![0], canWrite: false }] }]); await press("Go on", screen);
    expect(right().getByText("Design, again")).toBeTruthy(); expect(right().getByText(/Bring the plan\s+and the keys/)).toBeTruthy(); expect(right().getByText("You've changed the title and the notes, and Kanbo can't save that in this calendar now. It keeps what you typed.")).toBeTruthy(); expect(right().queryByRole("button", { name: /^Save/ })).toBeNull(); expect(right().getByRole("button", { name: "Let Kanbo change this calendar" })).toBeTruthy();
    await press("Copy it"); expect(copied).toHaveBeenCalledWith("Design, again\n\nBring the plan\nand the keys"); await act(async () => { fireEvent.keyDown(box()!.firstElementChild!.querySelector("h3") ?? box()!, { key: "Enter", metaKey: true }); }); await nap(); expect(calls.filter((c) => c.action === "change")).toEqual([]);
    for (const e of there.values()) e.canEdit = e.canInvite = true; await reload(); await press("Go on", screen); expect([field("Title").value, field("Notes").value]).toEqual(["Design, again", "Bring the plan\nand the keys"]); await press("Discard"); expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
  it("whoever may only ask others in can save that, and nothing says that it can't be", async () => {
    put("Party", { start: at(4, 14), end: at(4, 15), canEdit: false, attendees: [{ ...ada, organizer: true }, { email: robin.email, name: robin.name, self: true, rsvp: "yes" }] }); await show(); await open(/^Party/); type("Ask somebody", "kit@people.example,"); await nap(); expect(right().queryByText(/can't save that/)).toBeNull();
    calls = []; await press(/^Save/); if (screen.queryByRole("dialog")) await press(/^Save/, within(screen.getByRole("dialog"))); expect(calls.filter((c) => c.action === "change").map((c) => (c.b.event as EventInput).people!.map((g) => g.email))).toEqual([[ada.email, robin.email, "kit@people.example"]]);
  });
  it("Kanbo's own way to Google and to the CRM needn't ask, since they're kept; closing the tab still does", async () => {
    put("Design", { start: at(4, 14), end: at(4, 15) }); await show(); await open(/^Design/); type("Notes", "Bring the plan"); const asks = (o = {}) => !window.dispatchEvent(Object.assign(new Event("beforeunload", { cancelable: true }), o)); expect(asks()).toBe(true); expect(asks({ within: true })).toBe(false);
    const timed = (f: () => void) => { const now = new Date("2027-01-04T09:53:00Z"); vi.useRealTimers(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now }); try { f(); } finally { vi.useRealTimers(); vi.useFakeTimers({ toFake: ["Date"], now }); } };
    timed(() => { goingAndBack(); expect(asks()).toBe(false); vi.advanceTimersByTime(3000); expect(asks()).toBe(true); });
    // (nothing can be kept in the tab: then the browser has to ask there too)
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); }); try { type("Notes", "Bring the plan too"); timed(() => { goingAndBack(); expect(asks()).toBe(true); vi.advanceTimersByTime(3000); }); } finally { full.mockRestore(); }
  });
  it("what lies over the page is closed before a message goes on with them", async () => {
    let over = true; const shut = vi.fn((then: () => void) => { over = false; then(); }); render(<ToastProvider>{page(conns, undefined, shut)}</ToastProvider>); await nap(40); await key("c"); type("Title", "Walk thu 2pm"); await press("Cancel"); await press("Go on", screen); expect(shut).toHaveBeenCalledTimes(1); expect(over).toBe(false); expect(field("Title").value).toBe("Walk thu 2pm");
  });
});

describe("words typed in an event, gone on with", () => {
  const typed = async (words = "Bring the plan") => { await show(); await open(/^Standup.*Wednesday 6/); type("Notes", words); await open(/^Design/); expect(strip()!.textContent).toContain("Your changes to “Standup” aren't saved"); };
  const design = () => put("Design", { start: at(4, 14), end: at(4, 15) });
  const opened = () => [field("Notes").value, document.querySelector("[data-sel]")?.getAttribute("data-block")];
  it("its series was moved somewhere else to another hour: the same day opens, with the words in it", async () => {
    daily({ attendees: [robin, ada] }); design(); await typed(); moveAll(0, 2); await again(); await press("Go on", screen); expect(opened()).toEqual(["Bring the plan", `primary/S_${stamp(at(6, 11))}`]); expect(strip()).toBeNull();
    expect(messages()).toEqual([]); await press(/^Save/); await press("Save", within([...document.querySelectorAll<HTMLElement>("[aria-modal=true]")].slice(-1)[0])); expect(created()).toEqual([]); expect([...there.values()].filter((e) => e.description).map((e) => e.start)).toEqual([at(6, 11)]);
  });
  it("…also after the page has been loaded again", async () => { daily(); design(); await typed(); moveAll(0, 2); await reload(); await press("Go on", screen); expect(opened()[0]).toBe("Bring the plan"); expect(created()).toEqual([]); });
  it("those from that day on are a series of their own now: the same day of that one", async () => {
    daily(); design(); await typed(); for (const d of [6, 7, 8]) { there.delete(`S_${stamp(at(d))}`); dayOf("T", d, 11); } await again(); await press("Go on", screen); expect(opened()).toEqual(["Bring the plan", `primary/T_${stamp(at(6, 11))}`]);
  });
  it("another series of that name, with this day taken out of its own, isn't it", async () => {
    daily(); design(); await typed(); there.delete(`S_${stamp(at(6))}`); dayOf("T", 6, 11); await again(); await press("Go on", screen); expect(messages()).toEqual(["“Standup” isn't on Wednesday 6 January any more. What you typed is in a new one now."]); expect(field("Title").value).toBe("Standup");
  });
  it("once a week, and on a Thursday now: that week's, and it says so", async () => {
    rule = "FREQ=WEEKLY;BYDAY=WE"; for (const d of [6, 13, 20]) dayOf("S", d); design(); await typed(); moveAll(1, 0); await again(); await press("Go on", screen); expect(opened()).toEqual(["Bring the plan", `primary/S_${stamp(at(7))}`]); expect(messages()).toEqual(["“Standup” is on Thursday 7 January now. What you typed is in it, and isn't saved yet."]);
  });
  it("more than one that it could be: something new, and why", async () => {
    daily(); design(); await typed(); there.delete(`S_${stamp(at(6))}`); dayOf("S", 6, 11); dayOf("S", 6, 15); await again(); await press("Go on", screen); expect(messages()).toEqual(["“Standup” is there more than once on Wednesday 6 January, so Kanbo can't tell which one you meant. What you typed is in a new one now."]); expect(field("Notes").value).toBe("Bring the plan");
  });
  it("one that isn't of a series, and was deleted, isn't in the calendar any more", async () => { put("Standup", { start: at(6), end: at(6, 10) }); design(); await typed(); there.delete("Standup"); await again(); await press("Go on", screen); expect(messages()).toEqual(["“Standup” isn't in the calendar any more. What you typed is in a new one now."]); });
  it("the calendar can't be read just now: that's what it says, and the words stay", async () => {
    daily(); design(); await typed(); moveAll(0, 2); unread = true; await reload(); await press("Go on", screen); expect(messages().join()).toMatch(/can't read .* just now|couldn't/i); expect(strip()!.textContent).toContain("Standup"); expect(box() && right().queryByRole("button", { name: /^Add event/ })).toBeFalsy();
  });
  it("there are other words in that day already: none are written over, and it says what to do", async () => {
    daily(); design(); await typed(); moveAll(0, 2); await reload(); await open(/^Standup.*Wednesday 6/); type("Notes", "Another word"); await open(/^Design/); await press("Go on", screen);
    const words = () => sessionStorage.getItem(KEPT)!; expect(words()).toContain("Bring the plan"); expect(words()).toContain("Another word"); expect(messages().join()).toMatch(/already has other changes/);
  });
  it("it's been said no to since, and those are left out of the days: it's shown all the same", async () => {
    put("Standup", { start: at(6), end: at(6, 10), mine: "yes", attendees: [{ ...ada, organizer: true }, { ...robin, organizer: undefined }] }); design(); await typed(); there.get("Standup")!.mine = "no"; await reload(); expect(blocks(/^Standup/)).toHaveLength(0); await press("Go on", screen); expect(field("Notes").value).toBe("Bring the plan");
  });
  it("the calendar can only be read now, and doesn't have it: it says that it can't be shown, and keeps the words", async () => {
    put("Standup", { start: at(6), end: at(6, 10) }); design(); await typed(); there.delete("Standup"); await reload(conns.map(({ canWrite: _, ...c }) => c)); await press("Go on", screen); expect(messages()).toEqual([]); await nap(500);
    expect(messages()).toEqual(["Kanbo can't show “Standup” just now. What you typed in it is kept."]); expect(strip()!.textContent).toContain("Standup"); expect(sessionStorage.getItem(KEPT)).toContain("Bring the plan");
  });
  it("it began to repeat meanwhile: the day of the series that it is now", async () => {
    put("Standup", { start: at(6), end: at(6, 10) }); design(); await typed(); const e = there.get("Standup")!; there.set("Standup", { ...e, start: at(-200), end: at(-200, 10) }); for (const d of [6, 7]) dayOf("Standup", d); await again(); await press("Go on", screen); await nap(700);
    expect(opened()).toEqual(["Bring the plan", `primary/Standup_${stamp(at(6))}`]); expect(messages()).toEqual([]);
  });
  it("another one of that name that was there all along isn't it, when its own is deleted: nothing is put into that one", async () => {
    daily(); for (const d of [4, 5, 6, 7, 8]) dayOf("G", d, 17); design(); await show(); await open(/^Standup, .*9:00.*Wednesday 6/); type("Notes", "Bring the plan"); await open(/^Design/); for (const [ref, e] of [...there]) if (e.series === "S") there.delete(ref);
    await again(); await press("Go on", screen); expect(messages()).toEqual(["“Standup” isn't on Wednesday 6 January any more. What you typed is in a new one now."]); expect(screen.getByRole("button", { name: /^Add event/ })).toBeTruthy();
  });
  it("…also after the page has been loaded again; and one that has come since is it, and it's said that it's another series", async () => {
    daily(); for (const d of [4, 5, 6, 7, 8]) dayOf("G", d, 17); design(); await show(); await open(/^Standup, .*9:00.*Wednesday 6/); type("Notes", "Bring the plan"); await open(/^Design/); for (const d of [6, 7, 8]) { there.delete(`S_${stamp(at(d))}`); dayOf("T", d, 11); }
    await reload(); await press("Go on", screen); expect(opened()).toEqual(["Bring the plan", `primary/T_${stamp(at(6, 11))}`]); expect(messages()).toEqual(["“Standup” on Wednesday 6 January is part of another series now. What you typed is in it, and isn't saved yet."]);
  });
  const two = [{ ...conns[0], selectedCalendars: [...conns[0].selectedCalendars!, { id: "team", name: "Team", color: "#0b8043", canWrite: true }] }] as CalendarConnection[];
  it("somebody has put it in another calendar of the account: it's found there, and it says where", async () => {
    put("Standup", { start: at(6), end: at(6, 10), attendees: [robin, ada] }); design(); await show(two); await open(/^Standup.*Wednesday 6/); type("Notes", "Bring the plan"); await open(/^Design/); there.set("Standup", { ...there.get("Standup")!, id: "team/Standup", calendarId: "team", calendarName: "Team" });
    await again(); await press("Go on", screen); expect(opened()).toEqual(["Bring the plan", "team/Standup"]); expect(messages()).toEqual(["“Standup” is in “Team” now. What you typed is in it, and isn't saved yet."]); expect(screen.queryByRole("button", { name: /^Add event/ })).toBeNull();
  });
  describe("the answer takes its time, and somebody has gone on by then", () => {
    const waits = async () => { daily(); design(); await typed(); moveAll(0, 2); await again(); slow = /^event$/; await press("Go on", screen); expect(freed.length).toBeGreaterThan(0); };
    it("to something new: that one stays under their hands, and the words are kept with the day they belong to", async () => {
      await waits(); await key("c"); type("Title", "Lunch"); await answers(); expect(field("Title").value).toBe("Lunch"); expect(document.activeElement).toBe(field("Title")); expect(strip()!.textContent).toContain("“Standup”"); expect(created()).toEqual([]);
      await press("Cancel"); await press("Go on", within(strip()!)); expect(opened()).toEqual(["Bring the plan", `primary/S_${stamp(at(6, 11))}`]);
    });
    it("…also when the cursor isn't in it any more; and another event that's only looked at stays too", async () => {
      await waits(); await key("c"); act(() => (document.activeElement as HTMLElement | null)?.blur()); await answers(); expect(screen.getByRole("button", { name: /^Add event/ })).toBeTruthy(); expect(strip()!.textContent).toContain("“Standup”"); cleanup(); forgetCalendar(); clearTaskDrafts(); clearUndo(); sessionStorage.clear(); there.clear();
      put("Review", { start: at(5, 15), end: at(5, 16) }); await waits(); await open(/^Review/); act(() => (document.activeElement as HTMLElement | null)?.blur()); await answers(); expect(field("Title").value).toBe("Review"); expect(strip()!.textContent).toContain("“Standup”");
    });
    it("it's there as it was, only on days that aren't here: the same", async () => {
      put("Standup", { start: at(40), end: at(40, 10) }); await show(); for (let i = 0; i < 5; i++) await press("On", screen); await open(/^Standup/); type("Notes", "Bring the plan"); sessionStorage.removeItem("kanbo-cal-day"); await reload(); slow = /^event$/; await press("Go on", within(strip()!)); expect(freed.length).toBeGreaterThan(0); await key("c"); type("Title", "Lunch"); await answers(); expect(field("Title").value).toBe("Lunch"); expect(strip()!.textContent).toContain("“Standup”");
      await press("Cancel"); await press("Go on", within(strip()!)); await waitFor(() => expect(opened()).toEqual(["Bring the plan", "primary/Standup"]));
    });
    it("it was looked for, and the days are slow to come: the same", async () => {
      daily(); design(); await typed(); for (const [ref, e] of [...there]) if (e.series) there.delete(ref); await again(); late = /./; await press("Go on", screen); expect(freed.length).toBeGreaterThan(0); await key("c"); type("Title", "Lunch"); await answers(); expect(field("Title").value).toBe("Lunch"); expect(messages()).toEqual([]); expect(strip()!.textContent).toContain("“Standup”");
    });
    it("to another event: that one stays open", async () => { put("Review", { start: at(5, 15), end: at(5, 16) }); await waits(); await open(/^Review/); type("Title", "Review with Ada"); await answers(); expect(field("Title").value).toBe("Review with Ada"); expect(strip()!.textContent).toContain("“Standup”"); });
    it("when it isn't there any more, no new one is made over theirs", async () => { daily(); design(); await typed(); for (const [ref, e] of [...there]) if (e.series) there.delete(ref); await again(); slow = /^event$/; await press("Go on", screen); await key("c"); type("Title", "Lunch"); await answers(); expect(field("Title").value).toBe("Lunch"); expect(messages()).toEqual([]); expect(strip()!.textContent).toContain("“Standup”"); });
    it("nothing else was opened: it comes, however long it took", async () => { await waits(); await answers(); expect(opened()[0]).toBe("Bring the plan"); });
  });
  it("the book knows it by another id: the words go over to that one", () => {
    daily(); const e = there.get(`S_${stamp(at(6))}`)!, now = { ...e, id: "primary/other", start: at(6, 11), end: at(6, 11, 30), etag: "x" }; edit(e, { ...formOf(e, "Europe/London"), notes: "Bring the plan" }, "Europe/London"); expect(follow(e.id, now)).toBe(true);
    expect(unsavedOf(e.id)).toBeUndefined(); expect([unsavedOf(now.id)!.form.notes, unsavedOf(now.id)!.form.minute]).toEqual(["Bring the plan", 660]);
  });
  it("moved or taken back, it never writes over other words in the one it becomes", () => {
    daily(); const a = there.get(`S_${stamp(at(6))}`)!, b = { ...a, id: "primary/other" }, f = formOf(a, "Europe/London"); edit(a, { ...f, notes: "One" }, "Europe/London"); edit(b, { ...f, notes: "Two" }, "Europe/London"); carry(a.id, b); expect([unsavedOf(a.id)?.form.notes, unsavedOf(b.id)?.form.notes]).toEqual(["One", "Two"]);
  });
  it("…nor when it's saved from its own form: a series that went on by its own step, with words waiting in the next day", () => {
    daily(); const LON = "Europe/London", a = there.get(`S_${stamp(at(6))}`)!, b = there.get(`S_${stamp(at(7))}`)!, f = formOf(a, LON), on = { ...f, day: "2027-01-07", endDay: "2027-01-07" }, now = { ...b, etag: "x" }; edit(b, { ...formOf(b, LON), notes: "Ask Ada" }, LON);
    edit(a, on, LON); sending(a.id); carry(a.id, now); expect(unsavedOf(a.id)).toBeUndefined(); expect([unsavedOf(b.id)!.form.notes, unsavedOf(b.id)!.form.location, unsavedOf(b.id)!.e.etag]).toEqual(["Ask Ada", "", "x"]); discard(b.id);
    edit(b, { ...formOf(b, LON), notes: "Ask Ada" }, LON); edit(a, on, LON); sending(a.id); edit(a, { ...on, location: "Room 2" }, LON); carry(a.id, now); expect([unsavedOf(b.id)!.form.notes, unsavedOf(b.id)!.form.location]).toEqual(["Ask Ada", "Room 2"]); discard(b.id);
  });
  it("…and two days of a series never share a panel, when it goes on by its own step and comes back", () => { sameOne("mon", "tue"); expect([oneOf("tue"), oneOf("mon") === "mon"]).toEqual(["mon", false]); sameOne("tue", "mon"); expect([oneOf("mon"), oneOf("tue") === "mon"]).toEqual(["mon", false]); });
  it("a long name is cut after a word, and what's the matter is there whole", async () => {
    put("Standup", { title: "Planning the spring launch with everybody at Northwind Studio and Gantry Works", start: at(6), end: at(6, 10) }); design(); await show(); await open(/^Planning/); type("Notes", "x"); await open(/^Design/); expect(strip()!.textContent).toMatch(/^Your changes to “Planning the spring launch with everybody at…” aren't saved\./);
  });
});

describe("a form on its way", () => {
  const clash = () => right().queryByText(/^At the same time as/)?.textContent ?? "";
  it("doesn't stand at the same time as what it's making, but as anything else", async () => {
    await show(); await key("c"); type("Title", "Plan 11am"); slow = /create/; await press(/^Add event/); expect(blocks(/^Plan/)).toHaveLength(1); expect(clash()).toBe(""); cleanup();
  });
  it("one of several on their way still does as the others", async () => {
    await show(); slow = /create/; await key("c"); type("Title", "Plan 11am"); await press(/^Add event/); await key("c"); type("Title", "Plan 11am"); await nap(); expect(clash()).toBe("At the same time as Plan."); await press(/^Add event/); expect(blocks(/^Plan/)).toHaveLength(2); expect(clash()).toBe("At the same time as Plan.");
  });
  it("…and at no moment says it of itself when it has come", async () => {
    await show(); await key("c"); type("Title", "Plan 11am"); slow = /create/; await press(/^Add event/); const heard: string[] = [], look = new MutationObserver(() => { heard.push(box() ? right().queryByText(/^At the same time as/)?.textContent ?? "" : ""); }); look.observe(document.body, { childList: true, subtree: true, characterData: true });
    await act(async () => { freed.forEach((f) => f()); }); await nap(); look.disconnect(); expect(heard.filter(Boolean)).toEqual([]); expect(blocks(/^Plan/)).toHaveLength(1);
  });
});

describe("long addresses, and names written from the right", () => {
  it("the words of a question have a box of their own, that breaks them", async () => {
    put("Review", { attendees: [robin] }); await show(); await open(/^Review/); type("Ask somebody", `${LONG},`); await press(/^Save/); const label = [...document.querySelectorAll(".kcp-asks label")].find((l) => l.textContent?.includes(LONG))!; expect(label.querySelector("input + span")?.textContent).toBe(`Email ${LONG} an invitation`);
  });
  it("their own direction, wherever a name stands", async () => {
    const name = "مراجعة خطة الربيع مع الجميع"; put("A", { title: name, start: at(4, 12), end: at(4, 13) }); put("B", { title: name, allDay: true, start: "2027-01-05", end: "2027-01-06" }); await show(); await nap();
    const own = () => [...document.querySelectorAll<HTMLElement>("*")].filter((x) => !x.children.length && (x.textContent === name || (x as HTMLTextAreaElement).value === name)).map((x) => [x.className || x.tagName, x.closest("[dir]")?.getAttribute("dir") ?? null]), all = own(); await open(new RegExp(`^${name}`)); all.push(...own());
    for (const view of ["m", "l"]) { await key(view); all.push(...own()); } expect(all.length).toBeGreaterThan(5); expect(all.filter((x) => x[1] !== "auto")).toEqual([]);
  });
  it("so has a place, and a name in a question keeps to itself there; a very long one is cut after a word", async () => {
    const name = "مراجعة خطة الربيع", guests = [robin, ada], long = "Planning the spring launch ".repeat(8).trim(); put("A", { title: name, location: "قاعة الاجتماعات الكبيرة", start: at(5, 12), end: at(5, 14), attendees: guests }); put("B", { title: long, start: at(7, 12), end: at(7, 14), attendees: guests }); await show();
    const asked = () => screen.getByRole("dialog").querySelector(".ksheet-title")?.textContent, blockPlace = [...document.querySelectorAll<HTMLElement>(".kcb-place")]; expect(blockPlace.length).toBeGreaterThan(0); expect(blockPlace.every((x) => x.dir === "auto")).toBe(true);
    await open(new RegExp(`^${name}`)); expect(field("Place").dir).toBe("auto"); await press(/^Delete/); expect(asked()).toBe(`Delete “\u2068${name}\u2069”`); await press("Cancel", within(screen.getByRole("dialog"))); await nap(300);
    await open(/^Planning/); await press(/^Delete/); expect(asked()).toMatch(/^Delete “Planning the spring launch .*[a-z]…”$/); expect(asked()!.length).toBeLessThan(115);
  });
  // (only a browser lays them out: 320 to 1280 wide were measured there)
  it("the line about unsaved words is as wide as it may be and cuts nothing, and a question's words may break", async () => {
    const nodeFs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string }, { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
    const css = readFileSync(`${cwd()}/src/components/cal/panels.css`, "utf8"), rule = (of: string) => css.slice(css.indexOf(`${of} {`)).split("}")[0];
    expect(rule(".kcp-strip")).toMatch(/width: max-content/); expect(rule(".kcp-strip")).toMatch(/flex-wrap: wrap/); expect(rule(".kcp-strip > span")).not.toMatch(/overflow: hidden|clamp|nowrap|ellipsis/);
    expect(rule(".kcp-asks")).toMatch(/minmax\(0, 1fr\)/); expect(rule(".kcp-asks")).toMatch(/overflow-wrap: anywhere/); expect(rule(".kcp-asks label > span")).toMatch(/min-width: 0/);
  });
});
