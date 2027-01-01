/* What's on the screen when Kanbo can't be reached: this device's copy, a line that says so, and the answer when it comes. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { loadAllChunks } from "./lib/lazyLoad";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store, type Bootstrap } from "./data/store";
import type { Task } from "./data/types";

type How = { again?: boolean; meanwhile?: (copy: Bootstrap) => void };
const real = store.bootstrap.bind(store), wasConfigured = store.configured;
const noAnswer = () => Promise.reject(new TypeError("Failed to fetch"));
const LINE = /Can't reach Kanbo just now/;
let full: Bootstrap, task: Task;

beforeAll(async () => { await loadAllChunks(); full = await real(null); task = full.tasks.find((t) => t.status !== "done" && !t.parentId)!; }, 60_000);
beforeEach(() => {
  (store as { configured: boolean }).configured = true;   // (later loads run only against a real database)
  for (const k of ["kanbo-onboarded", "kanbo-onboarded:m-self", "kanbo-tour-done"]) localStorage.setItem(k, "1");
  vi.spyOn(store, "subscribeToChanges").mockReturnValue(() => {});
});
afterEach(() => { vi.mocked(store.subscribeToChanges).mockRestore(); vi.mocked(store.bootstrap).mockRestore(); vi.useRealTimers(); (store as { configured: boolean }).configured = wasConfigured; localStorage.clear(); window.history.replaceState(null, "", "/"); });

const copy = (without?: string): Bootstrap => ({ ...full, tasks: full.tasks.filter((t) => t.id !== without), copy: true });
const answers = (...list: ((how?: How) => Promise<Bootstrap>)[]) => {
  let n = 0;
  return vi.spyOn(store, "bootstrap").mockImplementation((_user, how) => list[Math.min(n++, list.length - 1)](how as How));
};
const open = (path: string) => { window.history.replaceState(null, "", path); return render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>); };
const main = () => screen.findByRole("navigation", { name: "Main" });

describe("Kanbo can't be reached", () => {
  it("opens with this device's copy and says so, until the answer comes", async () => {
    let answer = (_: Bootstrap) => {};
    answers((how) => { how!.meanwhile!(copy()); return new Promise((r) => { answer = r; }); });
    open("/my-tasks");
    await main();
    expect(screen.getByText(LINE)).toHaveTextContent("Changes to tasks and your comments are saved here and sent when you're back.");
    await act(async () => { answer(full); });
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
  });

  it("a link to a task that isn't in the copy waits for the answer, and isn't called gone", async () => {
    let answer = (_: Bootstrap) => {};
    answers((how) => { how!.meanwhile!(copy(task.id)); return new Promise((r) => { answer = r; }); });
    open(`/my-tasks?task=${task.id}`);
    await main();
    expect(await screen.findByText(/isn't on this device yet/)).toBeInTheDocument();
    expect(screen.queryByText(/doesn't exist any more/)).toBeNull();
    await act(async () => { answer(full); });
    await waitFor(() => expect(window.location.search).toContain(task.id));
    expect(screen.queryByText(/doesn't exist any more/)).toBeNull();
  });

  it("…and a link to a comment on it is still a link to that comment once the answer is there", async () => {
    let answer = (_: Bootstrap) => {};
    answers((how) => { how!.meanwhile!(copy(task.id)); return new Promise((r) => { answer = r; }); });
    open(`/my-tasks?task=${task.id}&comment=c-9`);
    await main(); await screen.findByText(/isn't on this device yet/);
    await act(async () => { answer(full); });
    await waitFor(() => expect(window.location.search).toBe(`?task=${task.id}&comment=c-9`));
  });

  it("in the app, a page pulled down asks once more after whatever was being asked, and says how it went", async () => {
    const w = window as { Capacitor?: unknown }; w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    localStorage.setItem("kanbo-photo-later:m-self", String(Date.now()));   // (else "Add your photo" lies over the page, and it isn't pulled)
    const finger = (type: string, y: number) => { const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ identifier: 1, clientX: 150, clientY: y }] }); act(() => { document.querySelector("#main h1")!.dispatchEvent(e); }); };
    const pull = () => { finger("touchstart", 120); finger("touchmove", 300); finger("touchend", 0); };
    try {
      let how: () => Promise<Bootstrap> = async () => full; const asked = answers(() => how());
      let changed = () => {}; vi.mocked(store.subscribeToChanges).mockImplementation((fn) => { changed = () => fn({ kind: "resync" } as never); return () => {}; });
      open("/my-tasks"); await main(); await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
      let first = (_: Bootstrap) => {}; how = () => new Promise((r) => { first = r; });
      await act(async () => { changed(); }); expect(asked).toHaveBeenCalledTimes(2);
      how = async () => full; pull(); expect(asked).toHaveBeenCalledTimes(2);
      await act(async () => { first(full); }); await waitFor(() => expect(asked).toHaveBeenCalledTimes(3));
      expect(await screen.findByText("Updated just now", undefined, { timeout: 3000 })).toBeInTheDocument();
      how = async () => copy(); pull();                                  // (only what this phone has: that's no answer)
      expect(await screen.findByText("Can’t reach Kanbo just now. Try again in a moment.", undefined, { timeout: 3000 })).toBeInTheDocument(); expect(screen.queryByText("Updated just now")).toBeNull();
    } finally { delete w.Capacitor; }
  }, 20_000);

  it("a task that isn't in the answer either is gone", async () => {
    answers(async () => ({ ...copy(task.id), copy: undefined }));
    open(`/my-tasks?task=${task.id}`);
    expect(await screen.findByText(/doesn't exist any more/)).toBeInTheDocument();
  });

  it("nothing kept and nothing answers: says so, keeps trying, and opens when it can", async () => {
    let up = false;
    answers(() => (up ? Promise.resolve(full) : noAnswer()));
    open("/my-tasks");
    expect(await screen.findByRole("heading", { level: 1, name: "Kanbo can't be reached" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    up = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await main();
    expect(screen.queryByText("Kanbo can't be reached")).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("no word at all for fifteen seconds: says so too, and still opens when it comes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let answer = (_: Bootstrap) => {};
    answers(() => new Promise((r) => { answer = r; }));
    open("/my-tasks");
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
    expect(screen.queryByText("Kanbo can't be reached")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(screen.getByRole("heading", { level: 1, name: "Kanbo can't be reached" })).toBeInTheDocument();
    vi.useRealTimers();
    await act(async () => { answer(full); });
    await main();
  });

  it("the copy is written a few seconds after a change, and at once when Kanbo is left for the CRM", async () => {
    answers(() => Promise.resolve(full));
    const keep = vi.spyOn(store, "keepCopy").mockImplementation(() => {});
    const { unmount } = open("/my-tasks");
    await main();
    keep.mockClear();
    unmount();
    expect(keep).toHaveBeenCalledTimes(1);
    expect(keep.mock.calls[0][0].tasks.map((t) => t.id)).toEqual(full.tasks.map((t) => t.id));
    keep.mockRestore();
  });

  it("a later load that gets nothing back leaves the page as it is, and says so the second time", async () => {
    let changed = () => {};
    vi.mocked(store.subscribeToChanges).mockImplementation((fn) => { changed = () => fn({ kind: "resync" } as never); return () => {}; });
    let up = true;
    const asked = answers(() => (up ? Promise.resolve(full) : noAnswer()));
    open("/my-tasks");
    await main();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    up = false;
    await act(async () => { changed(); await vi.advanceTimersByTimeAsync(100); });
    expect(asked).toHaveBeenLastCalledWith(expect.anything(), { again: true });
    expect(screen.queryByText(LINE)).toBeNull(); // once can be a laptop waking up
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    expect(screen.getByText(LINE)).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    up = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(6_100); });
    expect(screen.queryByText(LINE)).toBeNull();
  });
});
