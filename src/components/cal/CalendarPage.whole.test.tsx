/* The page with the real calendar behind it (the demo's): nothing stands in for anything here, so what the parts hand each other is what's looked at. */
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, Task } from "../../data/types";
import { screenOf } from "../../test/screen";
import { undoLast } from "../../lib/undoStack";
import { paint } from "./grid/paint";
import { sizes, spot } from "./grid/bench.testkit";

// (the demo's week stands around today, and today is looked at once, when it's first read)
vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00") }); });
const { store } = await import("../../data/store"), { forgetCalendar } = await import("../../lib/cal/useCalendar"), { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage"), { CALENDAR_CHANGED } = await import("../../lib/calendars");

const nothing = () => undefined, patched = vi.fn(), heard = vi.fn(), task = (id: string, title: string, o: Partial<Task>) => ({ id, title, status: "todo", assigneeId: "me", focusMin: 30, ...o }) as Task;
interface At { event: string; day: string | null }
function Page({ first, guest = false, at = null }: { first: Task[]; guest?: boolean; at?: At | null }) {
  const [connections, setConnections] = useState<CalendarConnection[]>([]), [tasks, setTasks] = useState(first);
  useEffect(() => { const read = () => { void store.listCalendarConnections().then(setConnections); }; read(); window.addEventListener(CALENDAR_CHANGED, read); return () => window.removeEventListener(CALENDAR_CHANGED, read); }, []);
  return <ToastProvider><CalendarPage tasks={tasks} projects={[]} people={[]} me="me" connections={connections} scope="mine" onScope={nothing} at={at} onAt={heard} readOnly={guest} onOpenTask={nothing} onToggleTask={nothing} onCreateTask={nothing} onOpenSettings={nothing}
    onPatchTask={(id, p) => { patched(id, p); setTasks((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t))); }} /></ToastProvider>;
}
const show = async (tasks: Task[] = []) => { render(<Page first={tasks} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBe(5), { timeout: 4000 }); };
/** the blocks with such words on the days in view */
const blocks = (name: RegExp) => screen.queryAllByRole("button", { name }).filter((b) => b.classList.contains("kcb-open"));
const only = (name: RegExp) => { const l = blocks(name); expect(l, String(name)).toHaveLength(1); return l[0]; };
const key = async (k: string, o: KeyboardEventInit = {}, at: Element = document.body) => { await act(async () => { fireEvent.keyDown(at, { key: k, ...o }); }); };
const press = async (name: string | RegExp, at: { getAllByRole: typeof screen.getAllByRole } = screen) => { await act(async () => { fireEvent.click(at.getAllByRole("button", { name }).slice(-1)[0]); }); };
const nap = (ms: number) => act(async () => { await new Promise((ok) => setTimeout(ok, ms)); });
const choose = async (el: Element, o: MouseEventInit = {}) => { await act(async () => { fireEvent.click(el, o); }); };
/** carried with the keys, and let go */
const carry = async (el: HTMLElement, k: string, n = 1) => { act(() => el.focus()); for (let i = 0; i < n; i++) await key(k, { shiftKey: true }, el); await act(async () => { fireEvent.keyUp(el, { key: "Shift" }); }); };
const make = async (words: string) => { await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What is it/), { target: { value: words } }); await press(/^Add event/); await waitFor(() => expect(screen.queryByPlaceholderText(/^What is it/)).toBeNull()); };
/** ⌘Z, as the app hears it: the last message's way back */
const undo = () => act(async () => { undoLast(); });
const right = () => within(document.querySelector<HTMLElement>(".kcal-detail")!);

/** what's in the air halfway through drawing an hour on Saturday, which is then given up */
const drawn = async () => {
  const r = sizes(), a = spot(5, 840), z = spot(5, 900); try {
    fireEvent.pointerDown(document.querySelector(".kcg-canvas")!, { button: 0, pointerId: 1, ...a }); fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...z }); const el = document.querySelector<HTMLElement>(".kcg-float .kcb"), now = [el?.dataset.kind, el?.textContent];
    fireEvent.keyDown(window, { key: "Escape" }); fireEvent.pointerUp(window, { pointerId: 1, ...z }); await act(() => new Promise((r) => { setTimeout(r, 5); })); return now;
  } finally { r.mockRestore(); }
};

let wide: ReturnType<typeof screenOf>;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); patched.mockClear(); });
afterEach(() => { cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("an event it's asked for (?event=)", () => {
  const list = async (from: string, to: string) => (await store.calendarEvents(new Date(from).toISOString(), new Date(to).toISOString())).events, find = async (day: string) => (await list(`${day}T00:00`, `${day}T23:59`)).find((e) => !e.allDay)!;
  const open = () => document.querySelector(".kcal-detail");
  it("is there on its day, chosen and open, as soon as it's been read; and the page has said that it heard", async () => {
    const e = await find("2027-01-12"); render(<Page first={[]} at={{ event: e.id, day: "2027-01-12" }} />); expect(heard).toHaveBeenCalled();
    await waitFor(() => expect(document.querySelector(`[data-block="${e.id}"][data-sel]`)).toBeTruthy(), { timeout: 4000 }); expect(within(open() as HTMLElement).getAllByText(e.title).length + within(open() as HTMLElement).queryAllByDisplayValue(e.title).length).toBeGreaterThan(0);
  });
  it("without its day it's found where they are; and over one that's open already", async () => {
    const e = await find("2027-01-06"), { rerender } = render(<Page first={[]} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBe(5), { timeout: 4000 }); await choose(blocks(/^Team standup/)[0]);
    rerender(<Page first={[]} at={{ event: e.id, day: null }} />); await waitFor(() => expect([...document.querySelectorAll("[data-block][data-sel]")].map((b) => b.getAttribute("data-block"))).toEqual([e.id]));
  });
  it("in a week without its weekend, Saturday's is shown by itself", async () => {
    localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify({ weekends: false })); const e = (await list("2027-01-09T00:00", "2027-01-10T23:59")).find((x) => !x.allDay)!; expect(e).toBeTruthy();
    render(<Page first={[]} at={{ event: e.id, day: e.start.slice(0, 10) }} />); await waitFor(() => expect(document.querySelector(`[data-block="${e.id}"][data-sel]`)).toBeTruthy(), { timeout: 4000 });
  });
  it("one that isn't there any more: its day, and nothing else", async () => {
    render(<Page first={[]} at={{ event: "gone", day: "2027-01-20" }} />); await waitFor(() => expect(blocks(/20 January/).length).toBeGreaterThan(0), { timeout: 4000 }); expect(document.querySelector("[data-sel]")).toBeNull(); expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("somebody else's event", () => {
  it("dragged or deleted, it stays, and the page says why, once", async () => {
    await show(); const el = only(/^Budget check-in/), r = sizes(), said = () => screen.queryAllByText("Only theo@foundrise.example can change this.").length, pull = (to: number) => { fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...spot(4, 670) }); fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...spot(4, to) }); fireEvent.pointerUp(window, { pointerId: 1, ...spot(4, to) }); };
    try { pull(672); expect(said()).toBe(0); pull(760); expect(document.querySelector(".kcg-float .kcb")).toBeNull(); expect(said()).toBe(1); pull(600); expect(said()).toBe(1); } finally { r.mockRestore(); }
    vi.setSystemTime(Date.now() + 5000); el.focus(); await key("Delete", {}, el); expect(said()).toBe(2); expect(only(/^Budget check-in, event, 11:00/)).toBe(el); vi.setSystemTime(new Date("2027-01-04T09:53:00"));
  });
});

describe("something new", () => {
  it("is there once from the moment it's added, is the one that's open, and Undo takes it away", async () => {
    await show(); await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What is it/), { target: { value: "Paint samples 3pm" } });
    expect(blocks(/^Paint samples/)).toHaveLength(1); fireEvent.click(screen.getByRole("button", { name: /^Add event/ })); expect(blocks(/^Paint samples/)).toHaveLength(1);
    await waitFor(() => expect(right().getByDisplayValue("Paint samples")).toBeTruthy()); expect(only(/^Paint samples, event, 15:00 to/).closest("[data-sel]")).toBeTruthy();
    await press("Undo"); await waitFor(() => expect(blocks(/^Paint samples/)).toHaveLength(0));
  });
  it("made to repeat later, it's single again after one Undo, and gone after two", async () => {
    await show(); await make("Stretch 5pm"); await press(/^Repeat/); await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Every day/ })); }); await press(/^Save/);
    await waitFor(() => expect(blocks(/^Stretch/)).toHaveLength(7)); await undo(); await waitFor(() => expect(blocks(/^Stretch/)).toHaveLength(1)); await undo(); await waitFor(() => expect(blocks(/^Stretch/)).toHaveLength(0));
  });
  it("made as one that repeats, all of it goes", async () => {
    await show(); await key("c"); fireEvent.change(screen.getByPlaceholderText(/^What is it/), { target: { value: "Water plants 6pm" } }); await press(/^Repeat/); await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Every day/ })); });
    await press(/^Add event/); await waitFor(() => expect(blocks(/^Water plants/)).toHaveLength(7)); await undo(); await waitFor(() => expect(blocks(/^Water plants/)).toHaveLength(0));
  });
  it("on a phone you're back at the days, and see it there", async () => {
    wide.back(); wide = screenOf(390); render(<Page first={[]} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBe(3), { timeout: 4000 });
    await make("Shop lamps 3pm"); await waitFor(() => expect(blocks(/^Shop lamps, event, 15:00/)).toHaveLength(1)); expect(screen.queryByRole("dialog")).toBeNull(); await undo();
  });
});

describe("several at once", () => {
  it("an event and a task go together, with one message, and one Undo brings both back", async () => {
    await show([task("t1", "Shop signs", { dueDate: "2027-01-05", dueTime: "15:30" })]); await make("Paint order tomorrow 6pm");
    await choose(only(/^Paint order/)); await choose(only(/^Shop signs/), { shiftKey: true }); await carry(only(/^Shop signs/), "ArrowDown", 2);
    await waitFor(() => expect(only(/^Paint order, event, 18:30/)).toBeTruthy()); expect(only(/^Shop signs, task, 16:00/)).toBeTruthy(); expect(screen.getAllByText("Moved 2 things")).toHaveLength(1);
    await undo(); await waitFor(() => expect(only(/^Paint order, event, 18:00/)).toBeTruthy()); expect(only(/^Shop signs, task, 15:30/)).toBeTruthy();
    await undo(); await waitFor(() => expect(blocks(/^Paint order/)).toHaveLength(0));
  });
});

describe("what's open", () => {
  it("one from a day that isn't shown takes the page there", async () => {
    await show(); await key("j"); await waitFor(() => expect(document.querySelector('.kcg-day[aria-label*="11 January"]')).toBeTruthy());
    await press(/Design review/, right()); await waitFor(() => expect(only(/^Design review, event, 13:00 to 14:00, Monday 4 January/).closest("[data-sel]")).toBeTruthy());
  });
  it("one of a series says how it repeats, and to another calendar it goes alone or with all the others", async () => {
    await show(); await choose(blocks(/^Team standup/)[2]); await waitFor(() => expect(right().getByRole("button", { name: /^Repeat.*weekday/i })).toBeTruthy());
    await press(/^Calendar: /, right()); await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Interviews/ })); });
    const ask = await screen.findByRole("dialog", { name: /^Move “Team standup”/ }); expect(within(ask).getAllByRole("radio")).toHaveLength(2);
  });
});

describe("the booking form", () => {
  it("“Add a time” is the next hour that's free, and one that's put over a meeting says which", async () => {
    await show(); await press("Share times"); const put = (at: RegExp, value: string) => fireEvent.change(screen.getAllByLabelText(at).slice(-1)[0], { target: { value } }), is = () => screen.getAllByLabelText(/^Mon 4 Jan, from$/).slice(-1)[0] as HTMLInputElement;
    await press(/^Add a time/); expect(is().value).toBe("10:00"); expect(document.querySelector(".kdesk-then")).toBeNull();   // (it's 9:53)
    put(/, from$/, "11:15"); expect(document.querySelector(".kdesk-then")?.textContent).toBe("Launch sync is then"); put(/, from$/, "12:00"); expect(document.querySelector(".kdesk-then")).toBeNull();
    await press(/^Add a time/); expect(screen.getAllByLabelText(/^Mon 4 Jan, from$/).map((x) => (x as HTMLInputElement).value)).toEqual(["12:00", "14:00"]);
    await press("Cancel"); await press("Leave");
  });
  it("the days a time is offered on are looked at, however far off; until then it doesn't say that it's free", async () => {
    const real = store.calendarEvents.bind(store), asked: string[] = []; let open_ = () => undefined as void; const wait = new Promise<void>((ok) => { open_ = ok; });
    const spy = vi.spyOn(store, "calendarEvents").mockImplementation(async (a, b) => { asked.push(a.slice(0, 7)); if (a >= "2027-03-31") throw new Error("offline"); if (a > "2027-02-2") await wait; return real(a, b); });
    try {
      await show(); await press("Share times"); await press(/^Add a time/); const day = (value: string) => fireEvent.change(document.querySelector(".kdesk-times input[type=date]")!, { target: { value } }), then = () => document.querySelector(".kdesk-then")?.textContent, set = (at: RegExp, value: string) => fireEvent.change(screen.getAllByLabelText(at).slice(-1)[0], { target: { value } });
      set(/, from$/, "15:00"); set(/, to$/, "16:00"); const before = asked.length; day("2027-03-11"); expect(then()).toBe("Kanbo hasn't looked at that day"); await waitFor(() => expect(asked.length).toBe(before + 1)); expect(asked[before]).toBe("2027-03"); expect(then()).toBe("Kanbo hasn't looked at that day");
      await act(async () => { open_(); await wait; }); await waitFor(() => expect(then()).toBe("Interview: product designer is then")); day("2027-03-12"); await nap(400); expect(asked.length).toBe(before + 1); expect(then()).toBeUndefined();
      day("2027-04-15"); await waitFor(() => expect(asked.length).toBeGreaterThan(before + 1)); await nap(50); expect(then()).toBe("Kanbo hasn't looked at that day"); await press("Cancel"); await press("Leave");
    } finally { spy.mockRestore(); }
  });
  const form = () => document.querySelector(".kdesk"), covered = () => document.querySelector(".kcal")!.hasAttribute("data-open");
  it("something new, or something that's opened, lies over it, and Esc gives it back with what was filled in; Esc again closes it", async () => {
    await show(); await press("Booking link"); fireEvent.change(within(form() as HTMLElement).getByDisplayValue("Meeting"), { target: { value: "A first look" } });
    await key("c"); expect(screen.getByPlaceholderText(/^What is it/)).toBeTruthy(); expect(covered()).toBe(true);
    await act(async () => { fireEvent.keyDown(screen.getByPlaceholderText(/^What is it/), { key: "Escape" }); }); expect(covered()).toBe(false); expect(within(form() as HTMLElement).getByDisplayValue("A first look")).toBeTruthy();
    await choose(blocks(/^Team standup/)[1]); expect(covered()).toBe(true); await key("Escape"); expect(covered()).toBe(false); expect(form()).toBeTruthy();
    await key("Escape"); expect(within(form() as HTMLElement).getByText("Leave without saving?")).toBeTruthy(); await press("Leave"); expect(form()).toBeNull();
  });
  it("times are drawn with the New button too, one of them can go again, and none is left on the days afterwards", async () => {
    await show(); await press("Share times"); await press(/^New$/); const offers = () => document.querySelectorAll('.kcal-body [data-kind="offer"]');
    await waitFor(() => expect(offers()).toHaveLength(1)); expect(covered()).toBe(false); await choose(offers()[0].querySelector(".kcb-open")!); expect(covered()).toBe(false);
    await press(/^Take away/); expect(offers()).toHaveLength(0); await key("Escape"); if (form()) await press("Leave"); expect(form()).toBeNull();
  });
});

describe("what's drawn on the days beside your own", () => {
  it("two teammates are busy each in the colour they have on the left", async () => {
    await show(); for (const who of ["maya@foundrise.example", "theo@foundrise.example"]) { const f = screen.getByRole("combobox", { name: "See when somebody is busy" }); fireEvent.focus(f); fireEvent.change(f, { target: { value: who } }); await act(async () => { fireEvent.keyDown(f, { key: "Enter" }); }); }
    const on = () => [...document.querySelectorAll<HTMLElement>(".kcg-busy")]; await waitFor(() => expect(new Set(on().map((e) => e.style.left)).size).toBe(2));
    const left = [...document.querySelectorAll<HTMLElement>(".kcp-mate")].map((e) => [e.querySelector(".kcp-itemtext")!.textContent!, (paint(e.querySelector<HTMLElement>(".kcp-dot")!.style.getPropertyValue("--c")) as Record<string, string>)["--kcb"]] as const);
    expect(new Set(left.map((x) => x[1])).size).toBe(2); for (const [name, colour] of left) { const its = on().filter((e) => e.textContent!.includes(`${name} is busy`)); expect(its.length).toBeGreaterThan(0); expect(new Set(its.map((e) => e.style.getPropertyValue("--kcb")))).toEqual(new Set([colour])); }
  });
  it("offered times go by the × on their day, from the form too", async () => {
    await show(); expect((await drawn())[1]).toContain("New event"); await press("Share times"); expect(await drawn()).toEqual(["offer", "14:00–15:00"]); for (let i = 0; i < 2; i++) await press(/^Add a time/, within(document.querySelector<HTMLElement>(".kdesk")!)); const on = () => [...document.querySelectorAll<HTMLElement>(".kcb[data-kind='offer'] .kcb-away")], rows = () => document.querySelectorAll(".kdesk input[type='date']").length;
    expect([on().length, rows()]).toEqual([2, 2]); const [gone, stays] = on().map((e) => e.getAttribute("aria-label")); await choose(on()[0]); expect(on().map((e) => e.getAttribute("aria-label"))).toEqual([stays]); expect(gone).not.toBe(stays); expect(rows()).toBe(1); await key("Escape"); await press("Leave"); expect(on()).toHaveLength(0);
  });
});
describe("where less can be done", () => {
  it("a calendar that only reads, from before it could be changed, offers nothing that would fail", async () => {
    const had = await store.listCalendarConnections(), list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue(had.map(({ canWrite: _, ...c }) => c));
    try {
      await show(); await choose(only(/^1:1 with Maya, event.*Monday 4/)); expect(right().queryByLabelText("Title")).toBeNull(); expect(right().queryByRole("button", { name: /^Delete/ })).toBeNull();
      for (const name of ["Share times", "Booking link", "Let Kanbo change this calendar"]) expect(screen.queryByRole("button", { name })).toBeNull();
      await key("Escape"); expect(await drawn()).toEqual(["draft", "New task14:00–15:00"]); await key("c"); expect(screen.getByPlaceholderText("What needs doing?")).toBeTruthy();
    } finally { list.mockRestore(); }
  });
  it("days whose events couldn't be fetched don't pass for free ones while the calendars' names are out of sight", async () => {
    wide.back(); wide = screenOf(390); const ask = vi.spyOn(store, "calendarEvents").mockRejectedValue(new TypeError("Failed to fetch"));
    try {
      render(<Page first={[]} />); expect(await screen.findByText("Some events may be missing.")).toBeTruthy(); await press("See why");
      expect((await screen.findAllByText(/^Couldn't load this account just now/)).length).toBeGreaterThan(0);
    } finally { ask.mockRestore(); }
  });
  it("a guest changes their own calendar, and no task", async () => {
    render(<Page guest first={[task("t9", "Shop signs", { dueDate: "2027-01-05", dueTime: "15:30" })]} />); await waitFor(() => expect(blocks(/^Team standup/).length).toBe(5), { timeout: 4000 });
    await carry(only(/^Shop signs/), "ArrowDown", 2); expect(only(/^Shop signs, task, 15:30/)).toBeTruthy(); expect(patched).not.toHaveBeenCalled();
    await make("Frame order tomorrow 6pm"); await waitFor(() => expect(only(/^Frame order, event, 18:00/)).toBeTruthy()); expect(screen.queryByRole("button", { name: "Task" })).toBeNull(); await undo();
  });
});

describe("the grid's hand, on the page", () => {
  const canvas = () => document.querySelector(".kcg-canvas")!;
  const down = (el: Element, at: object) => fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...at }), move = (at: object) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...at }), up = (at: object) => act(async () => { fireEvent.pointerUp(window, { pointerId: 1, ...at }); });
  const draft = () => document.querySelector<HTMLElement>('[data-block="draft"]:not(.kcg-float *)')!, label = () => draft().querySelector(".kcb-open")!.getAttribute("aria-label"), title = () => screen.getByPlaceholderText(/^What is it/) as HTMLTextAreaElement;
  let r: ReturnType<typeof sizes> | null = null; afterEach(() => { r?.mockRestore(); r = null; });
  /** carried, and what was shown before it was let go */
  const bring = async (a: object, z: object) => { down(draft(), a); move(z); const shown = [...document.querySelectorAll(".kcb-open")].map((e) => e.getAttribute("aria-label")).filter((l) => l?.startsWith("Oak samples")); await up(z); return shown; };

  it("Delete is for the block it's pressed on; for all that are chosen when it's one of them", async () => {
    await show(); await make("Glue samples 3pm"); await make("Varnish 5pm"); await key("Escape"); const glue = only(/^Glue samples/);   // (the new one was open)
    act(() => glue.focus()); await key("Delete", {}, glue);
    await waitFor(() => expect(blocks(/^Glue samples/)).toHaveLength(0)); expect(blocks(/^Varnish/)).toHaveLength(1);
    await make("Oak samples 1pm"); await choose(only(/^Varnish/)); await choose(only(/^Oak samples/), { shiftKey: true }); const oak = only(/^Oak samples/); act(() => oak.focus()); await key("Backspace", {}, oak);
    await waitFor(() => expect(blocks(/^(Varnish|Oak samples)/)).toHaveLength(0));
  });
  it("with something in the hand no key does anything, in the app around it either, but Esc", async () => {
    await show(); r = sizes(); const app = vi.fn(); window.addEventListener("keydown", app); try {
      down(canvas(), spot(5, 840)); move(spot(5, 900)); for (const [k, o] of [["k", { metaKey: true }], ["n", {}], ["/", {}], ["m", {}], ["Delete", {}], ["ArrowRight", {}]] as const) expect(fireEvent.keyDown(document.body, { key: k, ...o })).toBe(false);
      expect(app).not.toHaveBeenCalled(); fireEvent.keyDown(document.body, { key: "Escape" }); expect(document.documentElement.hasAttribute("data-kcal-drag")).toBe(false); fireEvent.pointerUp(window, { pointerId: 1, ...spot(5, 900) }); app.mockClear(); await key("k", { metaKey: true }); expect(app).toHaveBeenCalledTimes(1);
      document.documentElement.setAttribute("data-kdnd-active", ""); app.mockClear(); await key("n"); expect(app).not.toHaveBeenCalled(); await key("Escape"); expect(app).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("keydown", app); document.documentElement.removeAttribute("data-kdnd-active"); }
  });
  it("what's being made lands as long as it was shown, in the row and out of it, and its title has the keys again", async () => {
    await show(); r = sizes(); down(canvas(), spot(5, 840)); move(spot(5, 930)); await up(spot(5, 930)); fireEvent.change(title(), { target: { value: "Oak samples" } }); expect(label()).toContain("14:00 to 15:30");
    act(() => draft().querySelector<HTMLElement>(".kcb-open")!.focus()); expect(await bring(spot(5, 860), spot(4, null))).toContain(label()); expect(label()).toContain("all day, Friday"); expect(document.activeElement).toBe(title());
    // (three whole days, and down into the hours: one again)
    const end = draft().querySelector('[data-pull="end"]')!; down(end, spot(4, null)); move(spot(6, null)); await up(spot(6, null)); expect(label()).toContain("Friday 8 January to Sunday 10 January");
    const as = (what: string) => act(async () => { fireEvent.click(within(document.querySelector<HTMLElement>(".kcal")!).getByRole("button", { name: what })); });
    await as("Task"); await press("Give it a time"); expect(label()).toContain("09:00 to 10:30"); await press("Any time that day"); await as("Event"); down(draft().querySelector('[data-pull="end"]')!, spot(4, null)); move(spot(6, null)); await up(spot(6, null));
    expect(await bring(spot(4, null), spot(3, 600))).toContain(label()); expect(label()).toMatch(/10:00 to 10:30/); expect(await bring(spot(3, 610), spot(2, null))).toContain(label()); expect(label()).toContain("all day, Wednesday");
  });
});
