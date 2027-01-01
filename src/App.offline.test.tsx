/* What's on the screen when Kanbo can't be reached: this device's copy, a line that says so, and the answer when it comes. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { loadAllChunks } from "./lib/lazyLoad";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store, type Bootstrap } from "./data/store";
import type { Task } from "./data/types";
import { offlineQueue } from "./lib/offlineQueue";

type How = { again?: boolean; meanwhile?: (copy: Bootstrap) => void; noAnswer?: () => void };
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

describe("the phone app, whose copy is up before Kanbo has answered", () => {
  const early = (without?: string): Bootstrap => ({ ...copy(without), early: true });
  /** open, with the copy up and the answer on its way */
  const opening = async (path: string, first = early()) => {
    let how: How = {}, answer = (_: Bootstrap) => {}, fail = (_: unknown) => {};
    const asked = answers((h) => { how = h!; h!.meanwhile!(first); return new Promise((r, no) => { answer = r; fail = no; }); }, () => new Promise(() => {}));
    const page = open(path);
    await main();
    return { asked, page, noAnswer: () => act(async () => { how.noAnswer!(); }), answer: (b: Bootstrap) => act(async () => { answer(b); }), fail: () => act(async () => { fail(new TypeError("Failed to fetch")); }) };
  };

  it("nothing is said about it, unless there's no answer after a while", async () => {
    const { noAnswer, answer } = await opening("/my-tasks");
    expect(screen.queryByText(LINE)).toBeNull();
    await noAnswer();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    await answer(full);
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
  });

  it("…or it can't be reached at all: said at once, and asked again", async () => {
    const { asked, fail } = await opening("/my-tasks");
    await fail();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    await waitFor(() => expect(asked).toHaveBeenLastCalledWith(expect.anything(), { again: true }));
  });

  it("a task, a project that isn't in the copy waits for the answer without a word", async () => {
    const { answer } = await opening(`/my-tasks?task=${task.id}`, early(task.id));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByText(/isn't on this device yet|doesn't exist any more/)).toBeNull();
    await answer(full);
    await waitFor(() => expect(window.location.search).toContain(task.id));
    expect(await screen.findByRole("dialog", { name: new RegExp(task.title.slice(0, 12)) })).toBeInTheDocument();
  });

  it("a project that's only in the answer opens from its address, in its own workspace", async () => {
    const p = full.projects.find((x) => x.workspaceId && x.workspaceId !== full.defaultWorkspace && !x.archivedAt && full.tasks.some((t) => t.projectId === x.id))!;
    const { asked, answer } = await opening(`/p/${p.id}`, { ...early(), projects: full.projects.filter((x) => x.id !== p.id) });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(asked).toHaveBeenCalledTimes(1); // (the answer's on its way: nothing is asked twice)
    await answer(full);
    await waitFor(() => expect(screen.getAllByText(p.name).length).toBeGreaterThan(0));
    expect(window.location.pathname).toContain(p.id);
    expect(screen.queryByText(/was deleted|is now in/)).toBeNull();
  });

  it("what was changed while it opened goes out without a word; what waited from before is told, as ever", async () => {
    const TOLD = /while you were offline (is|are) saved/, flush = vi.spyOn(store, "flushQueue").mockResolvedValue(1);
    for (const before of [false, true]) {
      offlineQueue.setUser("m-self");
      if (before) offlineQueue.enqueueUpdate(task.id, { title: "From the train" });
      flush.mockClear();
      const { answer, page } = await opening("/my-tasks");
      if (!before) act(() => { offlineQueue.enqueueUpdate(task.id, { title: "As it opened" }); });
      expect(screen.queryByText(/waiting to be sent/)).toBeNull();
      await answer(full);
      await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      if (before) expect(screen.getByText(TOLD)).toBeInTheDocument(); else expect(screen.queryByText(TOLD)).toBeNull();
      page.unmount(); act(() => { offlineQueue.setUser(null); }); localStorage.removeItem("kanbo-offline-queue:m-self");
    }
    flush.mockRestore();
  });

  it("an Inbox that hasn't been read yet isn't called empty", async () => {
    const feed = vi.spyOn(store, "listActivity").mockResolvedValue([]), { answer } = await opening("/inbox");
    expect(document.querySelector("[aria-busy=true] .kinbox-rows")).not.toBeNull();
    await answer(full);
    await waitFor(() => expect(document.querySelector("[aria-busy=true] .kinbox-rows")).toBeNull());
    feed.mockRestore();
  });

  it("nobody is greeted as new because the copy has nothing in it yet", async () => {
    localStorage.removeItem("kanbo-onboarded"); localStorage.removeItem("kanbo-onboarded:m-self");
    const me = { currentUserId: "m-1" }; // (the demo's own person is never greeted)
    const { answer } = await opening("/my-tasks", { ...early(), ...me, tasks: [], projects: full.projects.filter((p) => p.id === "p-personal") });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("dialog")).toBeNull();
    await answer({ ...full, ...me });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("dialog", { name: "Welcome to Kanbo" })).toBeNull();
  });
});
