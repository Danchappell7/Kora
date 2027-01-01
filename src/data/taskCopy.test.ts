/* The phone app's copy of the tasks: where it lies, who may read it, and that it's on the screen before Kanbo has answered. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCrmData } from "../lib/crmLocal";
import { tidyCopies, type Shelf } from "../crm/data/copyShelf";
import type { Bootstrap } from "./store";
import type { Task } from "./types";

const PLACE = "kanbo-offline-snapshot", ADA = "user-a";
const uuidN = (n: number) => `${n.toString(16).padStart(8, "0").split("").reverse().join("")}-0000-4000-8000-${String(n).padStart(12, "0")}`; // (in all sixteen parts)
const row = (n: number, over: object = {}) => ({ id: uuidN(n), title: `Row ${n}`, description: "", status: "todo", priority: "medium", project_id: "p-personal", assignee_id: ADA, due_date: null, tags: [], focus_min: 30, comments: 0, ai_score: 0, subtasks: [], task_dependencies: [], updated_at: "2027-01-01T10:00:00Z", ...over });
type Row = ReturnType<typeof row>;

/** The phone's storage, as it's there from one opening to the next. */
function memory() {
  const all = new Map<string, unknown>(), written: string[] = [];
  const net = { all, written, full: false, stuck: null as Promise<void> | null };
  const shelf: Shelf = {
    read: async (keys) => { await net.stuck; return keys.map((k) => structuredClone(all.get(k))); },
    write: async (rows, gone = []) => { await net.stuck; if (net.full) throw new DOMException("full", "QuotaExceededError"); for (const k of gone) all.delete(k); for (const [k, v] of rows) { all.set(k, structuredClone(v)); written.push(k); } },
    clear: async (p) => { for (const k of [...all.keys()]) if (k.startsWith(p)) all.delete(k); },
    keys: async () => [...all.keys()],
  };
  return { ...net, net, shelf };
}
let phone: ReturnType<typeof memory>;
/** Kanbo's server: its tasks, and how it answers. */
const server = { rows: [] as Row[], line: "fine" as "fine" | "lost", wait: null as Promise<void> | null, sent: [] as unknown[] };
let tell: ((event: string, session: unknown) => void) | null = null;

/** The app opened afresh: only what the phone kept is there. */
async function opened(uid = ADA) {
  vi.resetModules();
  const answer = async (table: string, op: string, after: string | undefined) => {
    if (op !== "select" && op !== "rpc") server.sent.push([op, table]);
    await server.wait;
    if (server.line === "lost") return { data: null, error: { message: "TypeError: Failed to fetch" } };
    if (table === "tasks" && op === "select") return { data: server.rows.filter((r) => !after || r.id > after).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 1000), error: null };
    return { data: op === "select" ? [] : [{ id: uuidN(1) }], error: null };
  };
  const from = (table: string) => {
    let op = "select", after: string | undefined, one = false;
    const b: Record<string, unknown> = new Proxy({}, { get: (_t, k: string) => {
      if (k === "then") { const p = answer(table, op, after).then((r) => (one && op === "select" ? { ...r, data: null } : r)); return p.then.bind(p); }
      return (...a: unknown[]) => { if (["insert", "update", "upsert", "delete"].includes(k)) op = k; if (k === "gt") after = a[1] as string; if (/ingle$/.test(k)) one = true; return b; };
    } });
    return b;
  };
  const client = { from, rpc: () => answer("rpc", "rpc", undefined), removeChannel: async () => "ok", channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    functions: { invoke: async () => ({ data: null, error: null }) },
    auth: { getSession: async () => ({ data: { session: { user: { id: uid, email: `${uid}@people.example` } } }, error: null }), onAuthStateChange: (fn: typeof tell) => { tell = fn; return { data: { subscription: { unsubscribe() {} } } }; } } };
  vi.doMock("../lib/supabase", () => ({ supabase: client, isSupabaseConfigured: true }));
  vi.doMock("../lib/monitoring", () => ({ reportError: vi.fn(), initMonitoring() {}, setUserContext() {}, monitoringEnabled: false }));
  vi.doMock("../crm/data/copyShelf", async (real) => ({ ...await real<object>(), thePhone: () => phone?.shelf ?? null }));
  const { store } = await import("./store"), { offlineQueue } = await import("../lib/offlineQueue");
  await import("./taskCopy"); // (the store asks for it by itself: here it's only waited for)
  return { store, queue: offlineQueue };
}
const beat = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const titles = (b: Pick<Bootstrap, "tasks"> | undefined) => b?.tasks.map((t) => t.title);
const note = () => JSON.parse(localStorage.getItem(PLACE) ?? "null") as { shelf?: string; uid: string; boot?: Bootstrap } | null;
const screen = (b: Bootstrap, tasks: Task[]) => ({ tasks, projects: b.projects, tags: b.tags, workspaces: b.workspaces, members: b.members, sections: b.sections });
let onLine: ReturnType<typeof vi.spyOn> | null = null;
const flightMode = () => { onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); };
const inApp = (is = true) => { vi.stubEnv("VITE_NATIVE", is ? "1" : ""); const w = window as { Capacitor?: unknown }; if (is) w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; else delete w.Capacitor; };

beforeEach(() => { localStorage.clear(); inApp(); phone = memory(); Object.assign(server, { rows: [row(1), row(2)], line: "fine", wait: null, sent: [] }); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { onLine?.mockRestore(); onLine = null; inApp(false); vi.unstubAllEnvs(); vi.useRealTimers(); for (const m of ["../lib/supabase", "../lib/monitoring", "../crm/data/copyShelf"]) vi.doUnmock(m); localStorage.clear(); });

describe("the app's copy of the tasks", () => {
  it("lies on the phone's shelf, with only a note of it in the page's storage; it opens in flight mode, in the same order", async () => {
    const { store, queue } = await opened();
    const b = await store.bootstrap({ id: ADA });
    await beat();
    expect(note()).toEqual({ shelf: expect.any(String), uid: ADA, savedAt: expect.any(Number) });
    const newest = { ...b.tasks[1]!, id: uuidN(9), title: "Added since" };
    store.keepCopy(screen(b, [newest, ...b.tasks])); // (put away: at once)
    await beat();
    flightMode();
    queue.setUser(null);
    const again = await opened(), copy = await again.store.bootstrap({ id: ADA });
    expect([titles(copy), copy.copy, copy.early]).toEqual([["Added since", ...titles(b)!], true, undefined]);
  });

  it("20,000 tasks open in flight mode, finished ones too, where the page's own storage had no room for them", async () => {
    server.rows = Array.from({ length: 20_000 }, (_, i) => row(i, { status: i % 2 ? "done" : "todo", description: "The sign over the door, and what it costs. ".repeat(6) }));
    await (await opened()).store.bootstrap({ id: ADA });
    await beat();
    expect(localStorage.getItem(PLACE)!.length).toBeLessThan(200);
    flightMode();
    const b = await (await opened()).store.bootstrap({ id: ADA });
    expect([b.tasks.length, b.copy]).toEqual([20_000, true]);
    expect(b.tasks.filter((t) => t.status === "done")).toHaveLength(10_000);
  }, 60_000);

  it("only the parts with something different in them are written again", async () => {
    server.rows = Array.from({ length: 64 }, (_, i) => row(i));
    const { store } = await opened();
    await store.bootstrap({ id: ADA }); await beat();
    expect(phone.written).toHaveLength(17);
    phone.written.length = 0;
    server.rows = server.rows.map((r, i) => (i === 3 ? { ...r, title: "Renamed" } : r));
    await store.bootstrap({ id: ADA }); await beat();
    expect(phone.written).toEqual([`kanbo|${ADA}|rest`, `kanbo|${ADA}|${uuidN(3)[0]}`]);
    // …and after it's been opened from the copy, which is then known to lie there
    phone.written.length = 0;
    const again = await opened();
    await again.store.bootstrap({ id: ADA }, { meanwhile: () => {} }); await beat();
    expect(phone.written).toEqual([`kanbo|${ADA}|rest`]);
  });

  it("a whole copy from before is opened with, and taken over once", async () => {
    inApp(false);
    await (await opened()).store.bootstrap({ id: ADA });
    const old = localStorage.getItem(PLACE)!;
    expect([note()!.boot!.tasks.length, phone.all.size]).toEqual([2, 0]); // (the website's: as it was)
    inApp(); flightMode();
    expect(titles(await (await opened()).store.bootstrap({ id: ADA }))).toEqual(["Row 1", "Row 2"]);
    expect(localStorage.getItem(PLACE)).toBe(old);
    onLine!.mockRestore();
    await (await opened()).store.bootstrap({ id: ADA }); await beat();
    expect([note()!.boot, note()!.uid, phone.all.size]).toEqual([undefined, ADA, 17]);
  });

  it("no room on the phone: it lies where it used to, and moves once there is", async () => {
    phone.net.full = true;
    const { store } = await opened();
    await store.bootstrap({ id: ADA }); await beat();
    expect(note()!.boot!.tasks).toHaveLength(2);
    phone.net.full = false;
    await store.bootstrap({ id: ADA }); await beat();
    expect(note()!.boot).toBeUndefined();
    // full again later: the newest is in the page's storage, and that one is opened with
    phone.net.full = true; server.rows = [row(3)];
    await store.bootstrap({ id: ADA }); await beat();
    flightMode();
    expect(titles(await (await opened()).store.bootstrap({ id: ADA }))).toEqual(["Row 3"]);
  });

  it("the phone's storage never answers: no copy, and it says so rather than wait for ever", async () => {
    await (await opened()).store.bootstrap({ id: ADA }); await beat();
    phone.net.stuck = new Promise(() => {}); flightMode(); server.line = "lost";
    const { store } = await opened(), failed = vi.fn();
    void store.bootstrap({ id: ADA }).catch(failed);
    await beat(10_200); // (it looks once before it asks Kanbo, and once after)
    expect(failed).toHaveBeenCalled();
  });

  describe("is gone", () => {
    it("with signing out: nothing on the shelf, and nothing that was on its way there", async () => {
      const { store } = await opened(), b = await store.bootstrap({ id: ADA });
      await beat();
      let go = () => {};
      phone.net.stuck = new Promise<void>((r) => { go = r; });
      store.keepCopy(screen(b, b.tasks.slice(1)));
      store.keepCopy(screen(b, []));
      await beat();
      tell!("SIGNED_OUT", null);
      expect(localStorage.getItem(PLACE)).toBeNull(); // (in the same moment)
      go(); await beat();
      expect([localStorage.getItem(PLACE), [...phone.all.keys()]]).toEqual([null, []]);
    });

    it("with signing out, when nothing is on its way, and when it's the very first", async () => {
      const first = await opened();
      await first.store.bootstrap({ id: ADA }); await beat();
      expect(phone.all.size).toBe(17);
      tell!("SIGNED_OUT", null); await beat();
      expect(phone.all.size).toBe(0);
      const { store } = await opened();
      let go = () => {};
      phone.net.stuck = new Promise<void>((r) => { go = r; });
      await store.bootstrap({ id: ADA }); await beat();
      tell!("SIGNED_OUT", null);
      go(); await beat();
      expect([localStorage.getItem(PLACE), phone.all.size]).toEqual([null, 0]);
    });

    it("as soon as its note is: what's still on the shelf is never read, and the next copy clears it away", async () => {
      await (await opened()).store.bootstrap({ id: ADA }); await beat();
      const was = note()!.shelf;
      localStorage.removeItem(PLACE); // (joined a workspace: auth/InviteQuestion.tsx)
      const { store } = await opened(), meanwhile = vi.fn();
      server.rows = [row(5)];
      await store.bootstrap({ id: ADA }, { meanwhile }); await beat();
      expect(meanwhile).not.toHaveBeenCalled();
      expect(note()!.shelf).not.toBe(was);
      flightMode();
      expect(titles(await (await opened()).store.bootstrap({ id: ADA }))).toEqual(["Row 5"]);
    });

    it("when what lies there isn't what the note speaks of", async () => {
      await (await opened()).store.bootstrap({ id: ADA }); await beat();
      const { store } = await opened(), meanwhile = vi.fn();
      localStorage.setItem(PLACE, JSON.stringify({ shelf: "another", uid: ADA, savedAt: 1 }));
      await store.bootstrap({ id: ADA }, { meanwhile }); await beat();
      expect(meanwhile).not.toHaveBeenCalled();
    });

    it("when its note is taken away while a newer one is being written: that isn't put back", async () => {
      const { store } = await opened(), b = await store.bootstrap({ id: ADA });
      await beat();
      let go = () => {};
      phone.net.stuck = new Promise<void>((r) => { go = r; });
      store.keepCopy(screen(b, b.tasks.slice(1)));
      await beat();
      localStorage.removeItem(PLACE);
      go(); await beat();
      expect([localStorage.getItem(PLACE), phone.all.size]).toEqual([null, 0]);
    });

    it("for somebody else: they don't see it, and theirs takes its place", async () => {
      await (await opened()).store.bootstrap({ id: ADA }); await beat();
      server.rows = [row(7)];
      const { store } = await opened("user-b"), meanwhile = vi.fn();
      await store.bootstrap({ id: "user-b" }, { meanwhile }); await beat();
      expect(meanwhile).not.toHaveBeenCalled();
      expect(note()!.uid).toBe("user-b");
      expect([...phone.all.keys()].every((k) => k.startsWith("kanbo|user-b|"))).toBe(true);
    });

    it("with a workspace they were taken off: the next answer doesn't have its tasks, and nor does the copy", async () => {
      const { store } = await opened();
      await store.bootstrap({ id: ADA }); await beat();
      server.rows = [row(2)];
      await store.bootstrap({ id: ADA }); await beat();
      flightMode();
      expect(titles(await (await opened()).store.bootstrap({ id: ADA }))).toEqual(["Row 2"]);
      expect(JSON.stringify([...phone.all.values()])).not.toContain("Row 1");
    });

    it("but not when the CRM tidies up its own", async () => {
      await (await opened()).store.bootstrap({ id: ADA }); await beat();
      await tidyCopies(phone.shelf, ADA, []);
      expect(phone.all.size).toBe(17);
    });
  });
});

describe("opening the app", () => {
  /** opened once before, and now with an answer that hasn't come yet */
  async function slowly() {
    await (await opened()).store.bootstrap({ id: ADA }); await beat();
    server.rows = [row(1), row(2), row(3)];
    let come = () => {};
    server.wait = new Promise<void>((r) => { come = () => { server.wait = null; r(); }; });
    const o = await opened(), meanwhile = vi.fn(), noAnswer = vi.fn(), load = o.store.bootstrap({ id: ADA }, { meanwhile, noAnswer });
    void load.catch(() => undefined);
    return { ...o, meanwhile, noAnswer, load, come };
  }

  it("the copy is up before Kanbo has answered; the answer replaces it", async () => {
    const { meanwhile, noAnswer, load, come } = await slowly();
    await beat(50);
    expect(meanwhile).toHaveBeenCalledTimes(1);
    expect(meanwhile.mock.calls[0]![0]).toMatchObject({ copy: true, early: true });
    expect(titles(meanwhile.mock.calls[0]![0] as Bootstrap)).toEqual(["Row 1", "Row 2"]);
    come();
    const b = await load;
    expect([titles(b), b.copy, b.early]).toEqual([["Row 1", "Row 2", "Row 3"], undefined, undefined]);
    await beat(5000);
    expect([meanwhile.mock.calls.length, noAnswer.mock.calls.length]).toEqual([1, 0]);
  });

  it("after three seconds without one it's told so, as the website would be", async () => {
    const { meanwhile, noAnswer } = await slowly();
    await beat(2900);
    expect(noAnswer).not.toHaveBeenCalled();
    await beat(200);
    expect([meanwhile.mock.calls.length, noAnswer.mock.calls.length]).toEqual([1, 1]);
  });

  it("what's changed meanwhile is written down first, is on the answer's list, and goes out after it", async () => {
    const { store, queue, load, come } = await slowly();
    await beat(50);
    await store.updateTask(uuidN(1), { title: "Changed at once" });
    expect([queue.size(), server.sent]).toEqual([1, []]);
    expect(localStorage.getItem(`kanbo-offline-queue:${ADA}`)).toContain("Changed at once");
    come();
    expect(titles(await load)).toEqual(["Changed at once", "Row 2", "Row 3"]);
    expect(await store.flushQueue()).toBe(1);
    await store.updateTask(uuidN(2), { title: "And now straight away" });
    expect([queue.size(), server.sent]).toEqual([0, [["update", "tasks"], ["update", "tasks"]]]);
  });

  it("a copy that's read after the tasks have come doesn't hold changes back", async () => {
    await (await opened()).store.bootstrap({ id: ADA }); await beat();
    let give = () => {}, rest = () => {};
    phone.net.stuck = new Promise<void>((r) => { give = () => { phone.net.stuck = null; r(); }; });
    const o = await opened();
    void o.store.bootstrap({ id: ADA }, { meanwhile: () => { rest(); } });
    for (let i = 0; i < 40; i++) { await Promise.resolve(); } // the tasks have come
    server.wait = new Promise<void>((r) => { rest = r; });
    give(); await beat(10);
    server.wait = null;
    await o.store.updateTask(uuidN(2), { title: "Sent" });
    expect([o.queue.size(), server.sent]).toEqual([0, [["update", "tasks"]]]);
  });

  it("the website waits three seconds, as ever", async () => {
    inApp(false);
    const { meanwhile, noAnswer } = await slowly();
    await beat(2900);
    expect(meanwhile).not.toHaveBeenCalled();
    await beat(200);
    expect(meanwhile).toHaveBeenCalledTimes(1);
    expect(meanwhile.mock.calls[0]![0].early).toBeUndefined();
    expect([noAnswer.mock.calls.length, phone.all.size]).toEqual([0, 0]);
  });
});

it("signing out deletes the whole shelf, the tasks' copy with it (lib/crmLocal.ts)", () => {
  const gone = vi.fn(), w = globalThis as { indexedDB?: unknown }, real = w.indexedDB;
  w.indexedDB = { deleteDatabase: gone };
  clearCrmData();
  w.indexedDB = real;
  expect(gone).toHaveBeenCalledWith("kanbo-crm-copy");
});
