/* What's on the screen when Kanbo can't be reached: this device's copy, a line that says so, and the answer when it comes. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { loadAllChunks } from "./lib/lazyLoad";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store, type Bootstrap } from "./data/store";
import type { Task } from "./data/types";
import { offlineQueue } from "./lib/offlineQueue";
import { __resetAiThereForTests } from "./lib/aiThere";

/** Whether Kanbo has only just been opened (lib/justOpened): the tests say so themselves. */
const started = vi.hoisted(() => ({ justNow: false }));
vi.mock("./lib/justOpened", () => ({ justOpened: () => started.justNow }));
vi.mock("./lib/agreements", async (original) => ({ ...(await original<typeof import("./lib/agreements")>()), aiMayAsk: async () => true }));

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

  it.each([["nothing touched meanwhile", false], ["something begun meanwhile", true]] as const)("in the app, a slow start is still a start: the AI's question comes with the answer (%s)", async (_what, begun) => {
    const w = window as { Capacitor?: unknown }; w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
    localStorage.setItem("kanbo-photo-later:m-self", String(Date.now())); vi.stubEnv("VITE_SUPABASE_URL", "https://kanbo.example");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, ai: true })))); __resetAiThereForTests(); started.justNow = true;
    const question = () => screen.queryByRole("dialog", { name: "Use Kanbo’s AI?" }), a_while = () => act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    try {
      const { noAnswer, answer } = await opening("/my-tasks");
      await noAnswer(); await a_while(); expect(question()).toBeNull();        // (not while nobody answers)
      if (begun) started.justNow = false;
      await answer(full); await a_while();
      if (begun) expect(question()).toBeNull(); else await waitFor(() => expect(question()).toBeInTheDocument());
    } finally { delete w.Capacitor; vi.unstubAllGlobals(); vi.unstubAllEnvs(); started.justNow = false; }
  });

  it("an error from the server instead of the answer: it's asked again, and again, with what's on the screen left as it is", async () => {
    let n = 0, up = false;
    vi.spyOn(store, "bootstrap").mockImplementation((async (_u: unknown, h?: How) => { n++; if (up) return full; if (n === 1) h!.meanwhile!(early()); throw Object.assign(new Error("statement timeout"), { code: "57014" }); }) as never);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); open("/my-tasks");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); expect(n).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(n).toBe(4);   // (3 seconds, then 6, then 12)
    expect(screen.getByText(LINE)).toBeInTheDocument();
    up = true; await act(async () => { await vi.advanceTimersByTimeAsync(13_000); });
    expect(n).toBe(5); expect(screen.queryByText(LINE)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); }); expect(n).toBe(5);
  }, 20_000);

  it("a portfolio that's only in the answer opens from its address, in its own workspace", async () => {
    const pf = { ...full.portfolios[0], id: "pf-far", name: "Gantry Works openings", workspaceId: full.defaultWorkspace };
    localStorage.setItem("kanbo-last-ws:m-self", full.workspaces.find((w) => w.id && w.id !== full.defaultWorkspace)!.id!);
    const { answer } = await opening("/projects/portfolios/pf-far");
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await answer({ ...full, portfolios: [...full.portfolios, pf] });
    expect(await screen.findByDisplayValue(pf.name)).toBeInTheDocument(); expect(window.location.pathname).toContain("pf-far");
  });

  it("a repeating task ticked off: no next one before the server's word, then one, with its checklist; its labels go with what they were", async () => {
    const rep: Task = { ...task, id: "11111111-1111-4111-8111-111111111111", title: "Water the plants", recurrence: "weekly", dueDate: "2026-01-09", tags: ["t-a"], dependencies: [], subtasks: [{ id: "s-1", title: "Sill", done: true }] };
    const list = { ...full, tasks: [rep, ...full.tasks] }, next = vi.spyOn(store, "setNextHandler"), save = vi.spyOn(store, "updateTask"), create = vi.spyOn(store, "createTask");
    try {
      const { answer } = await opening(`/my-tasks?task=${rep.id}`, { ...early(), tasks: list.tasks }), made = (since = Date.now()) => next.mock.calls[0][0]!(rep.id, since), dialog = await screen.findByRole("dialog", { name: /Water the plants/ });
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "Done: Water the plants" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith(rep.id, expect.objectContaining({ status: "done" }), expect.objectContaining({ next: true })));
      expect([create.mock.calls.length, made()]).toEqual([0, "later"]);
      await answer(list);
      let got: ReturnType<typeof made> = null; act(() => { got = made(); });
      expect(got).toMatchObject({ rows: [{ title: rep.title, status: "todo", subtasks: [{ title: "Sill", done: false }] }], items: [{ title: "Sill", done: false, position: 0 }] });
      expect((got as unknown as { rows: Task[]; items: { id: string }[] }).rows[0].subtasks[0].id).toBe((got as unknown as { items: { id: string }[] }).items[0].id);
      act(() => { expect(made()).toBeNull(); }); expect(create).not.toHaveBeenCalled();
      // (the same one in a window that hasn't heard of the tick: later. Still open after ten minutes, it has been taken back: none)
      const open = full.tasks.find((t) => t.status === "todo" && t.id !== rep.id)!, ofOpen = (since: number) => next.mock.calls[0][0]!(open.id, since);
      expect([ofOpen(Date.now() - 60_000), ofOpen(Date.now() - 11 * 60_000), next.mock.calls[0][0]!("nobody-knows-it", Date.now())]).toEqual(["later", null, null]);
    } finally { next.mockRestore(); save.mockRestore(); create.mockRestore(); }
  }, 20_000);
});
