/* What somebody asked for comes before where they were, and what they changed stays until its save is answered. With a list that takes its time. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncExternalStore } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store, type Bootstrap } from "./data/store";
import type { Task } from "./data/types";
import { AREA_EVENT, isCrmPath, switchArea } from "./entryChunks";
import { loadAllChunks } from "./lib/lazyLoad";
import { arrive, __resetNativeForTests } from "./lib/native";
import { goSoon } from "./lib/soonClock";
import { pathOf } from "./lib/soonRules";
import { backFromAway } from "./lib/whileAway";

const real = store.bootstrap.bind(store), wasConfigured = store.configured, w = window as { Capacitor?: unknown }, media = window.matchMedia;
const beat = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const address = () => window.location.pathname + window.location.search;
const phone = () => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; window.matchMedia = ((q: string) => ({ ...media(q), matches: q.includes("max-width: 799px") })) as typeof window.matchMedia; };
let full: Bootstrap, was: Task, other: Task, how: () => Promise<Bootstrap>, changed: () => void;

beforeAll(async () => { await loadAllChunks(); full = await real(null); was = full.tasks.find((t) => t.id === "t-1")!; other = full.tasks.find((t) => t.id !== "t-1" && t.status !== "done" && !t.parentId)!; }, 60_000);
beforeEach(() => {
  (store as { configured: boolean }).configured = true;
  for (const k of ["kanbo-onboarded", "kanbo-onboarded:m-self", "kanbo-tour-done"]) localStorage.setItem(k, "1");
  localStorage.setItem("kanbo-photo-later:m-self", String(Date.now()));
  changed = () => {}; how = async () => full;
  vi.spyOn(store, "subscribeToChanges").mockImplementation((fn) => { changed = () => fn({ kind: "resync" } as never); return () => {}; });
  vi.spyOn(store, "bootstrap").mockImplementation(() => how());
});
afterEach(async () => {
  vi.useRealTimers(); __resetNativeForTests(); window.matchMedia = media; delete w.Capacitor;
  vi.mocked(store.subscribeToChanges).mockRestore(); vi.mocked(store.bootstrap).mockRestore();
  (store as { configured: boolean }).configured = wasConfigured; await beat(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/");
});
const open = () => render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>);
const nav = () => screen.findAllByRole("navigation");

describe("the phone had shut Kanbo, and something else is pressed than what was open", () => {
  /** Shut with `was` open; then `path` is pressed, and the tasks come after that. */
  const shutThen = async (path: string) => {
    phone(); localStorage.setItem("kanbo-app-away", JSON.stringify({ at: Date.now() - 60_000, path: `/tasks?task=${was.id}`, kept: {} }));
    window.history.replaceState(null, "", "/"); sessionStorage.clear(); backFromAway(); expect(address()).toBe(`/tasks?task=${was.id}`);
    act(() => arrive(`https://www.kanbo.co.uk${path}`));
    let answer = (_: Bootstrap) => {}; how = () => new Promise((r) => { answer = r; });
    open(); await beat(); how = async () => full; await act(async () => { answer(full); }); await beat(300);
  };
  const shown = () => screen.queryAllByRole("dialog").map((d) => d.getAttribute("aria-label") ?? d.textContent ?? "");
  it("nothing pressed: the task it was on", async () => {
    phone(); localStorage.setItem("kanbo-app-away", JSON.stringify({ at: Date.now() - 60_000, path: `/tasks?task=${was.id}`, kept: {} }));
    window.history.replaceState(null, "", "/"); sessionStorage.clear(); backFromAway(); open(); await nav();
    await waitFor(() => expect(address()).toBe(`/tasks?task=${was.id}`)); await waitFor(() => expect(shown().join()).toContain(was.title));
  }, 20_000);
  it("another task", async () => {
    await shutThen(`/?task=${other.id}`);
    await waitFor(() => expect(window.location.search).toBe(`?task=${other.id}`)); expect(shown().join()).toContain(other.title); expect(shown().join()).not.toContain(was.title);
  }, 20_000);
  it("a comment on the same one", async () => {
    await shutThen(`/?task=${was.id}&comment=c-9`);
    await waitFor(() => expect(window.location.search).toBe(`?task=${was.id}&comment=c-9`));
  }, 20_000);
  it("the Inbox", async () => {
    await shutThen("/inbox");
    expect(address()).toMatch(/^\/inbox/); expect(window.location.search).not.toContain("task="); expect(shown().join()).not.toContain(was.title);
  }, 20_000);
  it("the CRM", async () => {
    await shutThen("/crm/tasks"); expect(address()).toBe("/crm/tasks"); expect(shown().join()).not.toContain(was.title);
  }, 20_000);
  it("the focus page", async () => {
    await shutThen("/?focus=1");
    await waitFor(() => expect(shown().some((d) => /focus/i.test(d))).toBe(true)); expect(shown().join()).not.toContain(was.title);
  }, 20_000);
  it("a new task", async () => {
    await shutThen("/?new=1");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Quick add a task" })).toBeInTheDocument()); expect(shown().join()).not.toContain(was.title);
  }, 20_000);
});

describe("a change whose save hasn't been answered", () => {
  const box = (name: string) => within(screen.getByRole("dialog", { name: new RegExp(was.title) })).getByRole("checkbox", { name: `Done: ${name}` }), ticked = (name: string) => box(name).getAttribute("aria-checked");
  const asked = () => vi.mocked(store.bootstrap).mock.calls.length;
  /** So much later somebody else changes something, and the list is read again. The answer's as the server has it: without this change. */
  const readAgain = async (ms: number) => { vi.setSystemTime(Date.now() + ms); const n = asked(); await act(async () => { changed(); }); await waitFor(() => expect(asked()).toBe(n + 1)); await beat(); };
  const start = async () => { window.history.replaceState(null, "", `/tasks?task=${was.id}`); open(); await nav(); await waitFor(() => box(was.title)); await beat(200); vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); };
  const late = <K extends "updateTask" | "setSubtaskDone">(what: K) => { let yes = () => {}, no = (_: Error) => {}; const spy = vi.spyOn(store, what).mockImplementation((() => new Promise<void>((r, f) => { yes = () => r(); no = f; })) as never); return { yes: () => act(async () => { yes(); }), no: () => act(async () => { no(new Error("no")); }), over: () => spy.mockRestore() }; };

  it("is still there however long the save takes, and for a while after it; then it's as the server has it", async () => {
    await start(); const save = late("updateTask");
    try {
      fireEvent.click(box(was.title)); expect(ticked(was.title)).toBe("true");
      await readAgain(9_000); expect(ticked(was.title)).toBe("true"); await readAgain(60_000); expect(ticked(was.title)).toBe("true");
      await save.yes(); await readAgain(5_000); expect(ticked(was.title)).toBe("true");     // (a list that was asked for before the save landed)
      await readAgain(9_000); expect(ticked(was.title)).toBe("false");
    } finally { save.over(); }
  }, 20_000);
  it("a save that fails: undone and said, and the list is asked for once more when one had come in meanwhile", async () => {
    await start(); const save = late("updateTask");
    try {
      fireEvent.click(box(was.title)); await readAgain(9_000); expect(ticked(was.title)).toBe("true");
      const n = asked(); await save.no(); expect(ticked(was.title)).toBe("false"); expect(await screen.findByText(/Couldn.t save/)).toBeInTheDocument();
      await waitFor(() => expect(asked()).toBe(n + 1)); await beat(); expect(ticked(was.title)).toBe("false");
    } finally { save.over(); }
  }, 20_000);
  it("a tick in its checklist too, and only that one: what somebody else unticks there meanwhile comes in", async () => {
    const mine = was.subtasks.find((x) => !x.done)!, theirs = was.subtasks.find((x) => x.done)!; await start(); const save = late("setSubtaskDone");
    try {
      fireEvent.click(box(mine.title)); how = async () => ({ ...full, tasks: full.tasks.map((t) => (t.id === was.id ? { ...t, subtasks: t.subtasks.map((x) => (x.id === theirs.id ? { ...x, done: false } : x)) } : t)) });
      await readAgain(9_000); expect([ticked(mine.title), ticked(theirs.title)]).toEqual(["true", "false"]);
      await save.no(); expect(ticked(mine.title)).toBe("false"); await readAgain(100); expect([ticked(mine.title), ticked(theirs.title)]).toEqual(["false", "false"]);
    } finally { save.over(); }
  }, 20_000);
  it("somebody else's tick that a saved one of yours hides: the list is asked for once more when its time is up", async () => {
    const mine = was.subtasks.find((x) => !x.done)!; await start();
    vi.useRealTimers(); vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() }); const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    fireEvent.click(box(mine.title)); await wait(1_000); await act(async () => { changed(); }); await wait(100);    // (the list says it isn't ticked)
    const n = asked(); expect(ticked(mine.title)).toBe("true"); await wait(6_000); expect(asked()).toBe(n);
    await wait(2_500); expect([asked(), ticked(mine.title)]).toEqual([n + 1, "false"]); await wait(60_000); expect(asked()).toBe(n + 1);
  }, 20_000);
  it("labels: what others have added in the list that comes stays beside what was added here", async () => {
    await start(); const save = late("updateTask"), gone = full.tags[was.tags[0]].label, on = (label: string) => screen.getByRole("button", { name: label, pressed: true });
    try {
      how = async () => ({ ...full, tags: { ...full.tags, "t-new": { label: "From Ben", color: "red" } }, tasks: full.tasks.map((t) => (t.id === was.id ? { ...t, tags: [...t.tags, "t-new"] } : t)) });
      fireEvent.click(within(screen.getByRole("dialog", { name: new RegExp(was.title) })).getByRole("button", { name: /^Tags/ })); fireEvent.click(await screen.findByRole("button", { name: gone, pressed: true }));
      await readAgain(1_000); expect(on("From Ben")).toBeInTheDocument(); expect(screen.getByRole("button", { name: gone, pressed: false })).toBeInTheDocument();
    } finally { save.over(); }
  }, 20_000);
});

it("pulled down while the list is being read, and something has changed since: it waits for it, and doesn't say that Kanbo can't be reached", async () => {
  phone(); window.history.replaceState(null, "", "/tasks"); open(); await nav(); await beat(200);
  const finger = (type: string, y: number) => { const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ identifier: 1, clientX: 150, clientY: y }] }); act(() => { document.querySelector("#main h1")!.dispatchEvent(e); }); };
  let first = (_: Bootstrap) => {}; how = () => new Promise((r) => { first = r; });
  await act(async () => { changed(); }); const n = vi.mocked(store.bootstrap).mock.calls.length; await beat(100);
  const row = vi.mocked(store.subscribeToChanges).mock.calls[0][0]; act(() => { row({ kind: "row", table: "tasks" } as never); }); await beat(1500);
  finger("touchstart", 120); finger("touchmove", 300); finger("touchend", 0); await beat(900);
  expect(screen.queryByText(/Can.t reach Kanbo/)).toBeNull(); expect(vi.mocked(store.bootstrap).mock.calls.length).toBe(n);
  how = async () => full; await act(async () => { first(full); });
  expect(await screen.findByText("Updated just now", undefined, { timeout: 3000 })).toBeInTheDocument(); expect(screen.queryByText(/Can.t reach Kanbo/)).toBeNull();
  expect(vi.mocked(store.bootstrap).mock.calls.length).toBeGreaterThan(n);
}, 20_000);

it("the word before a meeting, pressed: the Calendar, with its event open, and its own address again; in a page that's open and in one that isn't", async () => {
  const from = new Date(), e = (await store.calendarEvents(new Date(+from - 864e5).toISOString(), new Date(+from + 7 * 864e5).toISOString())).events.find((x) => !x.allDay && new Date(x.start).getDay() % 6)!, chosen = () => [...document.querySelectorAll("[data-block][data-sel]")].map((b) => b.getAttribute("data-block"));
  const path = pathOf({ id: "", ids: [], event: e.id, title: "", calendar: "", starts: Date.parse(e.start), ends: 0 }, Intl.DateTimeFormat().resolvedOptions().timeZone);
  window.history.replaceState(null, "", "/today"); const { unmount } = open(); await nav(); await beat(200); act(() => goSoon(path)); await waitFor(() => expect(chosen()).toEqual([e.id]), { timeout: 5000 }); expect(address()).toBe("/calendar"); unmount();
  window.history.replaceState(null, "", path); open(); await nav(); await waitFor(() => expect(chosen()).toEqual([e.id]), { timeout: 5000 }); expect(address()).toBe("/calendar");
}, 20_000);

it("something new in the calendar that was left half written: its message brings it back from another page, and from the CRM, where Kanbo's own pages aren't there", async () => {
  const Area = () => (useSyncExternalStore((f) => { window.addEventListener(AREA_EVENT, f); return () => window.removeEventListener(AREA_EVENT, f); }, () => isCrmPath(window.location.pathname)) ? <p>The CRM</p> : <App />);
  window.history.replaceState(null, "", "/calendar"); render(<ToastProvider><AuthProvider><Area /></AuthProvider></ToastProvider>); await nav(); await waitFor(() => expect(document.querySelector(".kcal .kcb-open")).toBeTruthy(), { timeout: 5000 });
  const title = () => document.querySelector<HTMLInputElement>(".kcp-title"), goOn = () => fireEvent.click(screen.getByRole("button", { name: "Go on" })), back = () => waitFor(() => expect([address(), title()?.value]).toEqual(["/calendar", "Walk thu 2pm"]), { timeout: 5000 });
  fireEvent.keyDown(document.body, { key: "c" }); await beat(); fireEvent.change(title()!, { target: { value: "Walk thu 2pm" } }); await beat();
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Today" })); await waitFor(() => expect(address()).toBe("/today")); await beat(); goOn(); await back(); await beat();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" })); await beat(); act(() => switchArea("/crm")); expect(screen.getByText("The CRM")).toBeInTheDocument(); await beat(); goOn(); await back();
}, 30_000);
