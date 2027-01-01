/* While only this device's copy is up, or without a connection: what's done waits in its order, with all that hangs on it, and
   it's settled by what the server says. Against a server that keeps what it's sent, and the database's own rules on it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap } from "./store";
import type { Task } from "./types";

const ADA = "user-a", BEN = "user-b", uuidN = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Row = Record<string, unknown> & { id?: string };
const row = (n: number, over: Row = {}): Row => ({ id: uuidN(n), title: `Row ${n}`, description: "", status: "todo", priority: "medium", project_id: "p-personal", assignee_id: ADA, due_date: null, tags: [], custom: {}, focus_min: 30, comments: 0, ai_score: 0, ...over });
const task = (n: number, over: Partial<Task> = {}): Task => ({ id: uuidN(n), title: `Row ${n}`, description: "", status: "todo", priority: "medium", projectId: "p-personal", assigneeId: ADA, tags: [], dependencies: [], subtasks: [], focusMin: 30, comments: 0, aiScore: 0, ...over });

const server = {
  tables: {} as Record<string, Row[]>, notices: [] as unknown[], wrote: [] as string[], line: "fine" as "fine" | "lost" | "deaf",
  /** a list of tasks that's asked for is as it is now, and comes when this is over */
  list: null as Promise<void> | null, signedIn: true, refuse: (_table: string, _op: string, _row: Row): string | null => null,
};
const has = (table: string, id: unknown) => (server.tables[table] ?? []).some((r) => r.id === id);
/** the database's rules on a new row: its keys, and what it points at */
function kept(table: string, r: Row): { code: string; message: string } | null {
  if (table === "subtasks" && !has("tasks", r.task_id)) return { code: "23503", message: "violates foreign key" };
  if (table === "task_dependencies" && (!has("tasks", r.task_id) || !has("tasks", r.depends_on))) return { code: "23503", message: "violates foreign key" };
  if (table === "comments" && !has("tasks", r.task_id)) return { code: "23503", message: "violates foreign key" };
  if (table === "tasks" && r.parent_id && !has("tasks", r.parent_id)) return { code: "23503", message: "violates foreign key" };
  return r.id && has(table, r.id) ? { code: "23505", message: "duplicate key" } : null;
}
async function opened(uid = ADA) {
  vi.resetModules();
  const LOST = { data: null, error: { message: "TypeError: Failed to fetch" } };
  const from = (table: string) => {
    let op = "select", payload: unknown, one = false; const filters: [string, string, unknown][] = [], rows = () => (server.tables[table] ??= []);
    const its = (r: Row) => filters.every(([how, col, v]) => (how === "eq" ? r[col] === v : String(r[col]) > String(v)));
    const run = async () => {
      if (server.line === "lost") return LOST;
      if (op === "select") {
        const got = structuredClone(rows().filter(its)).map((r) => (table !== "tasks" ? r : { ...r,
          subtasks: (server.tables.subtasks ?? []).filter((s) => s.task_id === r.id), task_dependencies: (server.tables.task_dependencies ?? []).filter((d) => d.task_id === r.id) }));
        if (table === "tasks" && !one) await server.list;
        const mine = server.signedIn ? got : [];
        return { data: one ? mine[0] ?? null : mine, error: null };
      }
      const sent = (Array.isArray(payload) ? payload : [payload ?? {}]) as Row[];
      for (const r of sent) { const no = server.refuse(table, op, r); if (no) return { data: null, error: { code: "42501", message: no } }; }
      server.wrote.push(`${op} ${table}`);
      if (op === "insert" || op === "upsert") for (const r of sent) {
        const no = kept(table, r);
        if (no && !(op === "upsert" && no.code === "23505")) return { data: null, error: no };
        if (!no) rows().push({ ...r });
      } else if (op === "update") rows().filter(its).forEach((r) => Object.assign(r, payload));
      else server.tables[table] = rows().filter((r) => !its(r));
      if (server.line === "deaf") return LOST;    // (it got there, and the answer didn't come back)
      return { data: one ? sent[0] : sent.map((r) => ({ id: r.id })), error: null };
    };
    const b: Record<string, unknown> = new Proxy({}, { get: (_t, k: string) => {
      if (k === "then") { const p = Promise.resolve().then(run); return p.then.bind(p); }
      return (...a: unknown[]) => { if (["insert", "update", "upsert", "delete"].includes(k)) { op = k; payload = a[0]; } if (k === "eq" || k === "gt") filters.push([k, a[0] as string, a[1]]); if (/ingle$/.test(k)) one = true; return b; };
    } });
    return b;
  };
  let heard: ((e: string, s: unknown) => void) | null = null;
  const client = { from, rpc: async (name: string, args: unknown) => { server.wrote.push(`rpc ${name}${name === "crm_carry_links" ? ` ${JSON.stringify(args)}` : ""}`); return { data: null, error: null }; },
    removeChannel: async () => "ok", channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    functions: { invoke: async (_n: string, o: { body: unknown }) => { server.notices.push(o.body); return { data: null, error: null }; } },
    storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: "x" } }) }) },
    auth: { getSession: async () => ({ data: { session: server.signedIn ? { user: { id: uid, email: `${uid}@people.example` } } : null }, error: null }), onAuthStateChange: (fn: typeof heard) => { heard = fn; return { data: { subscription: { unsubscribe() {} } } }; } } };
  vi.doMock("../lib/supabase", () => ({ supabase: client, isSupabaseConfigured: true }));
  vi.doMock("../lib/monitoring", () => ({ reportError: vi.fn(), initMonitoring() {}, setUserContext() {}, monitoringEnabled: false }));
  vi.doMock("../crm/data/copyShelf", async (real) => ({ ...await real<object>(), thePhone: () => null }));
  const { store } = await import("./store"), { offlineQueue } = await import("../lib/offlineQueue");
  return { store, queue: offlineQueue, signOut: () => heard!("SIGNED_OUT", null) };
}
const beat = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** The copy, once it's written down and stays as it is: that takes a moment of real time, longer on a busy machine. */
const realTimeout = globalThis.setTimeout;
const written = async () => {
  let was: string | null = null;
  for (let i = 0, calm = 0; i < 1000 && calm < 5; i++) { await beat(); await new Promise((r) => { realTimeout(r, 2); }); const now = localStorage.getItem("kanbo-offline-snapshot"); calm = now && now === was ? calm + 1 : 0; was = now; }
  return was;
};
const inServer = (n: number) => server.tables.tasks.find((r) => r.id === uuidN(n));
/** The app opens: its copy is up, and the list is on its way. `since`: what others have done since that copy. */
async function opening(since = () => {}) {
  await (await opened()).store.bootstrap({ id: ADA }); expect(await written()).toBeTruthy(); since();
  let come = () => {}; server.list = new Promise((r) => { come = r; });
  const app = await opened(); let copy: Bootstrap | undefined;
  const answer = app.store.bootstrap({ id: ADA }, { meanwhile: (b) => { copy = b; } });
  await beat(); expect(copy?.early).toBe(true); server.wrote.length = 0;
  return { ...app, copy: copy!, answer: async () => { server.list = null; come(); const b = await answer; await beat(); return b; } };
}
const mine = (b: Bootstrap, n: number) => b.tasks.find((t) => t.id === uuidN(n));
const given = (n: number, who = BEN) => ({ kind: "assigned" as const, taskId: uuidN(n), taskTitle: `Row ${n}`, recipientIds: [who] });

beforeEach(() => {
  localStorage.clear(); vi.stubEnv("VITE_NATIVE", "1"); (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
  Object.assign(server, { tables: { tasks: [row(1), row(2)] }, notices: [], wrote: [], line: "fine", list: null, signedIn: true, refuse: () => null });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => { vi.unstubAllEnvs(); delete (window as { Capacitor?: unknown }).Capacitor; vi.useRealTimers(); for (const m of ["../lib/supabase", "../lib/monitoring", "../crm/data/copyShelf"]) vi.doUnmock(m); localStorage.clear(); });

describe("a task given to somebody while the copy is up", () => {
  it("a new one: they're told once it's there, and once", async () => {
    const { store, answer } = await opening();
    await store.createTask(task(9, { assigneeId: BEN }), ADA); await store.notify(given(9)); await beat();
    expect([server.notices, inServer(9)]).toEqual([[], undefined]);
    await answer(); await store.flushQueue(); await beat();
    expect([server.notices, !!inServer(9)]).toEqual([[given(9)], true]);
    await beat(120_000); expect(server.notices).toHaveLength(1);
  });
  it("…also when the app is shut in between, and it goes at the next start", async () => {
    const { store } = await opening();
    await store.updateTask(uuidN(1), { assigneeId: BEN }); await store.notify(given(1)); await store.updateTask(uuidN(1), { title: "Sign" }); await beat();
    server.list = null; const next = await opened(); await next.store.bootstrap({ id: ADA }); await next.store.flushQueue(); await beat();
    expect([inServer(1)!.assignee_id, server.notices]).toEqual([BEN, [given(1)]]);
  });
  it("undone, given to somebody else or deleted meanwhile, or refused: nobody is told who shouldn't be", async () => {
    const { store, queue, answer } = await opening(), { refuse } = server;
    await store.updateTask(uuidN(1), { assigneeId: BEN }); await store.notify(given(1)); await store.updateTask(uuidN(1), { assigneeId: ADA });
    await store.createTask(task(8, { assigneeId: BEN }), ADA); await store.notify(given(8)); await store.updateTask(uuidN(8), { assigneeId: "user-c" }); await store.notify(given(8, "user-c"));
    await store.createTask(task(9, { assigneeId: BEN }), ADA); await store.notify(given(9)); await store.deleteTask(uuidN(9));
    await store.updateTask(uuidN(2), { assigneeId: BEN }); await store.notify(given(2));
    server.refuse = (t, op, r) => (t === "tasks" && op === "update" && r.assignee_id === BEN ? "can't see this project" : null);
    await answer(); for (let i = 0; i < 6; i++) await store.flushQueue(); await beat();
    expect(server.notices).toEqual([given(8, "user-c")]);
    expect(queue.deadLetters()).toHaveLength(1);
    server.refuse = refuse; queue.retryDeadLetters(); await store.flushQueue(); await beat();     // (tried again, and now it's theirs)
    expect(server.notices).toEqual([given(8, "user-c"), given(2)]);
  });
  it("given to somebody else in the moment it's being sent: only the one who has it in the end is told", async () => {
    const { store, queue, answer } = await opening();
    await store.updateTask(uuidN(1), { assigneeId: BEN }); await store.notify(given(1)); let once = true;
    server.refuse = (t, op) => { if (t === "tasks" && op === "update" && once) { once = false; queue.enqueueUpdate(uuidN(1), { assigneeId: "user-c" }, ADA); queue.tellLater(uuidN(1), { who: ["user-c"], title: "Row 1" }); } return null; };
    await answer(); await store.flushQueue(); await beat(); await store.flushQueue(); await beat();
    expect([inServer(1)!.assignee_id, server.notices]).toEqual(["user-c", [given(1, "user-c")]]);
  });
  it("with a connection, and the list read: at once, as ever", async () => {
    const { store } = await opened(); await store.bootstrap({ id: ADA });
    await store.updateTask(uuidN(1), { assigneeId: BEN }); await store.notify(given(1));
    expect(server.notices).toEqual([given(1)]);
  });
});

describe("a change that was answered while the list was being read", () => {
  it("lies over that list, however long it took, on the screen and in the copy; and no longer over the next", async () => {
    server.tables.tasks.push(row(3)); server.tables.subtasks = [{ id: "s-1", task_id: uuidN(1), title: "Sand", done: false, position: 0 }];
    const { store } = await opened(); await store.bootstrap({ id: ADA });
    let come = () => {}; server.list = new Promise((r) => { come = r; }); const again = store.bootstrap({ id: ADA }, { again: true }); await beat(); server.list = null;
    await store.updateTask(uuidN(1), { title: "Renamed" }); await store.createTask(task(9), ADA); await store.deleteTask(uuidN(2));
    await store.setSubtaskDone("s-1", true, uuidN(1)); await store.addDependency(uuidN(1), uuidN(3)); const item = await store.addSubtask(uuidN(1), "Prime", 1);
    await beat(60_000); come(); const b = await again;
    const all = (x: Bootstrap) => [x.tasks.map((t) => t.title), mine(x, 1)!.subtasks.map((s) => [s.id, s.done]), mine(x, 1)!.dependencies];
    const now = [["Row 9", "Renamed", "Row 3"], [["s-1", true], [item.id, false]], [uuidN(3)]];
    expect(all(b)).toEqual(now);
    expect(all((JSON.parse(localStorage.getItem("kanbo-offline-snapshot")!) as { boot: Bootstrap }).boot)).toEqual(now);
    Object.assign(inServer(1)!, { title: "Renamed by Ben" });
    expect(mine(await store.bootstrap({ id: ADA }, { again: true }), 1)!.title).toBe("Renamed by Ben");
  });
});

describe("labels, people and the project's own fields", () => {
  const theirs = { tags: ["print", "urgent"], custom: { size: "A1", paper: "matt" }, collaborators: ["user-c"] };
  it("changed on the copy: what was added and taken off is done to what the server has", async () => {
    Object.assign(inServer(1)!, { tags: ["print", "old"], custom: { size: "A3", ink: "black" } });
    const { store, copy, answer } = await opening(() => Object.assign(inServer(1)!, theirs)), t = mine(copy, 1)!;
    await store.updateTask(uuidN(1), { tags: ["print", "old", "shop"] }, { was: { tags: t.tags } });
    await store.updateTask(uuidN(1), { tags: ["old", "shop"] }, { was: { tags: ["print", "old", "shop"] } });
    await store.updateTask(uuidN(1), { custom: { size: "A2" } }, { was: { custom: t.custom } });
    const b = await answer(); const now = { tags: ["urgent", "shop"], custom: { size: "A2", paper: "matt" } };
    expect(mine(b, 1)).toMatchObject(now);
    await store.flushQueue(); await beat();
    expect(inServer(1)).toMatchObject({ ...now, collaborators: ["user-c"] });
  });
  it("a change that waits while the list comes isn't the old list on the next screen either, nor after it's been refused and tried again", async () => {
    Object.assign(inServer(1)!, { tags: ["print"] });
    const { store, queue, answer } = await opening();
    server.refuse = (t, op) => (t === "tasks" && op === "update" ? "not now" : null);
    await store.updateTask(uuidN(1), { tags: ["print", "a"] }, { was: { tags: ["print"] } });
    await answer(); await store.flushQueue();                                               // (tried once: what follows is its own)
    await store.updateTask(uuidN(1), { tags: ["print", "a", "b"] }, { was: { tags: ["print", "a"] } });
    for (let i = 0; i < 4; i++) await store.flushQueue();
    expect(queue.deadLetters()).toHaveLength(1);
    Object.assign(inServer(1)!, { tags: ["urgent"] }); server.refuse = () => null;
    await store.flushQueue(); expect(inServer(1)!.tags).toEqual(["urgent", "b"]);
    queue.retryDeadLetters(); await store.flushQueue(); expect(inServer(1)!.tags).toEqual(["urgent", "b", "a"]);
  });
  it("with a connection the whole list goes, as ever", async () => {
    const { store } = await opened(); await store.bootstrap({ id: ADA });
    await store.updateTask(uuidN(1), { tags: ["a"] }, { was: { tags: [] } });
    expect([inServer(1)!.tags, server.wrote.filter((w) => /tasks/.test(w))]).toEqual([["a"], ["update tasks"]]);
  });
});

describe("what's put on a task whose own making still waits", () => {
  it("its checklist, what it waits for, its sub-tasks, a comment: behind it, in order, also after the app was shut", async () => {
    const { store } = await opening();
    await store.createTask(task(9), ADA); const sand = await store.addSubtask(uuidN(9), "Sand", 0); await store.addSubtask(uuidN(9), "Prime", 1); await store.setSubtaskDone(sand.id, true);
    await store.addDependency(uuidN(9), uuidN(1)); await store.addDependency(uuidN(2), uuidN(9)); await store.addDependency(uuidN(2), uuidN(1)); await store.createTask(task(10, { parentId: uuidN(9) }), ADA);
    await store.addComment(uuidN(9), "Ready", ADA, "Ada"); expect(store.aboutLater(uuidN(9), { ws: "w", from: uuidN(1) })).toBe(true);
    await expect(store.attachOnce(uuidN(9), { id: "f", name: "a.pdf", mime: "", size: 1 }, ADA, async () => new File([], "a.pdf"))).resolves.toBe("later");
    expect(server.wrote).toEqual(["insert task_dependencies"]);                              // (the one between two that are there)
    server.list = null; const next = await opened(), b = await next.store.bootstrap({ id: ADA });
    expect([mine(b, 9)!.subtasks.map((s) => [s.title, s.done]), mine(b, 9)!.dependencies, mine(b, 2)!.dependencies]).toEqual([[["Sand", true], ["Prime", false]], [uuidN(1)], [uuidN(1), uuidN(9)]]);
    await next.store.flushQueue(); await beat();
    expect([next.queue.size(), next.queue.deadLetters()]).toEqual([0, []]);
    expect(server.tables.subtasks.map((s) => [s.task_id, s.title, s.done])).toEqual([[uuidN(9), "Sand", true], [uuidN(9), "Prime", false]]);
    expect(server.tables.task_dependencies.map((d) => [d.task_id, d.depends_on])).toEqual([[uuidN(2), uuidN(1)], [uuidN(9), uuidN(1)], [uuidN(2), uuidN(9)]]);
    expect([inServer(10)!.parent_id, server.tables.comments.length]).toEqual([uuidN(9), 1]);
    await vi.waitFor(() => expect(server.wrote.filter((w) => /crm_carry_links/.test(w))).toEqual([`rpc crm_carry_links ${JSON.stringify({ p_ws: "w", p_from: uuidN(1), p_to: uuidN(9) })}`]));
  });
  it("an answer that's lost on the way back: sent again, and there once", async () => {
    const { store, queue, answer } = await opening();
    await store.createTask(task(9), ADA); await store.addSubtask(uuidN(9), "Sand", 0); await store.addDependency(uuidN(9), uuidN(1)); await answer();
    server.line = "deaf"; for (let i = 0; i < 3; i++) { await store.flushQueue(); } server.line = "fine"; await store.flushQueue();
    server.line = "deaf"; await store.addSubtask(uuidN(9), "Prime", 1).catch(() => null); server.line = "fine"; await store.flushQueue();
    expect([queue.size(), server.tables.subtasks.filter((s) => s.title === "Sand"), server.tables.tasks.filter((t) => t.id === uuidN(9))].map((x) => (typeof x === "number" ? x : x.length))).toEqual([0, 1, 1]);
  });
  it("the task is refused: all of it is kept with it, and comes with it when it's tried again; deleted: none of it is sent", async () => {
    const { store, queue, answer } = await opening();
    await store.createTask(task(9), ADA); await store.addSubtask(uuidN(9), "Sand", 0); await store.addDependency(uuidN(2), uuidN(9)); await store.createTask(task(10, { parentId: uuidN(9) }), ADA); await store.addSubtask(uuidN(10), "Cut", 0);
    await store.createTask(task(11), ADA); await store.addDependency(uuidN(1), uuidN(11)); await store.createTask(task(12, { parentId: uuidN(11) }), ADA); await store.deleteTask(uuidN(11));
    server.refuse = (t, op) => (t === "tasks" && op === "upsert" ? "no room" : null);
    await answer(); for (let i = 0; i < 6; i++) await store.flushQueue();
    expect([queue.size(), queue.deadLetters().map((d) => d.op.kind)]).toEqual([0, ["create", "item", "link", "create", "item"]]);
    server.refuse = () => null; queue.retryDeadLetters(); await store.flushQueue();
    expect([server.tables.subtasks.length, server.tables.task_dependencies.length, server.tables.tasks.length, queue.size()]).toEqual([2, 1, 4, 0]);
  });
  it("a file: its task is sent first; without a connection they're told, and nothing is half there", async () => {
    const { store, answer } = await opening(), file = new File(["x"], "plan.pdf");
    await store.createTask(task(9), ADA);
    const off = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await expect(store.uploadAttachment(uuidN(9), file, ADA)).rejects.toThrow("“plan.pdf” wasn't added, because this task hasn't been sent to Kanbo yet. Add the file again once it has.");
    off.mockRestore(); expect(server.tables.attachments).toBeUndefined();
    await answer(); const up = store.uploadAttachment(uuidN(9), file, ADA); await beat(1000); await up;
    expect([!!inServer(9), server.tables.attachments.length]).toEqual([true, 1]);
  });
});

describe("a repeating task ticked off on the copy", () => {
  const done = { status: "done" as const, completedAt: "2027-01-01" };
  const nextOne = () => ({ rows: [task(20, { title: "Row 1", recurrence: "weekly" }), task(21, { parentId: uuidN(20) })], items: [{ id: uuidN(30), title: "Sand", done: false, position: 0 }] });
  it("still open on the server: its next one is made once its list is there, and only once, also when the app is shut in between", async () => {
    const { store, queue, answer } = await opening(); let ready = false; const next = vi.fn(() => (ready ? nextOne() : ("later" as const)));
    store.setNextHandler(next); await store.updateTask(uuidN(1), done, { next: true });
    await store.flushQueue(); expect([inServer(1)!.status, queue.all().map((m) => m.kind)]).toEqual(["done", ["next"]]);
    await answer(); ready = true;
    const again = await opened(); again.store.setNextHandler(next); await again.store.bootstrap({ id: ADA }); await again.store.flushQueue(); await again.store.flushQueue();
    expect([server.tables.tasks.length, server.tables.subtasks.length, again.queue.size()]).toEqual([4, 1, 0]);
    await beat(120_000); expect(server.tables.tasks).toHaveLength(4);
  });
  it("…and when the answer to that is lost", async () => {
    const { store, answer } = await opening(); store.setNextHandler(nextOne);
    await store.updateTask(uuidN(1), done, { next: true }); await answer();
    server.line = "deaf"; await store.flushQueue(); server.line = "fine"; await store.flushQueue();
    expect(server.tables.tasks).toHaveLength(4);
  });
  it("there's none to make (it no longer repeats, or the next one is there): nothing waits any more, and nothing is made when that one is deleted", async () => {
    const { store, queue, answer } = await opening(); let ask = 0; store.setNextHandler(() => { ask++; return null; });
    await store.updateTask(uuidN(1), done, { next: true }); await answer(); await store.flushQueue(); await beat(120_000);
    expect([ask, queue.size(), server.tables.tasks.length, inServer(1)!.status]).toEqual([1, 0, 2, "done"]);
    store.setNextHandler(nextOne); await store.deleteTask(uuidN(2)); await store.flushQueue(); await beat(120_000);
    expect([queue.size(), server.tables.tasks.length]).toEqual([0, 1]);
  });
  it("nobody there to say what's next (Kanbo is still opening): it waits, and is told when the tick was sent", async () => {
    const { store, queue, answer } = await opening(); store.setNextHandler(null); const at = Date.now();
    await store.updateTask(uuidN(1), done, { next: true }); await answer(); await store.flushQueue();
    expect(queue.all().map((m) => m.kind)).toEqual(["next"]);
    const next = vi.fn(() => null); store.setNextHandler(next); await store.flushQueue();
    expect([next.mock.calls.length, (next.mock.calls as unknown[][])[0][0], queue.size()]).toEqual([1, uuidN(1), 0]);
    expect((next.mock.calls as unknown[][])[0][1]).toBeGreaterThanOrEqual(at);
  });
  it("ticked off elsewhere since, or unticked before it's sent or made: none", async () => {
    const { store, queue, answer } = await opening(); const next = vi.fn(nextOne); let ready = false; store.setNextHandler(() => (ready ? next() : "later"));
    Object.assign(inServer(1)!, { status: "done" });                                       // (on another phone)
    server.tables.tasks.push(row(3));
    await store.updateTask(uuidN(1), done, { next: true });
    await store.updateTask(uuidN(2), done, { next: true }); await store.updateTask(uuidN(2), { status: "todo", completedAt: undefined });
    await store.updateTask(uuidN(3), done, { next: true });
    await answer(); await store.flushQueue(); expect(queue.all().map((m) => [m.kind, m.kind === "next" && m.taskId])).toEqual([["next", uuidN(3)]]);
    await store.updateTask(uuidN(3), { status: "todo" }); ready = true; await store.flushQueue();
    expect([next.mock.calls.length, server.tables.tasks.length, queue.size(), inServer(3)!.status]).toEqual([0, 3, 0, "todo"]);
  });
});

describe("no session, and no error either", () => {
  it("is no answer for somebody signed in: the copy, or what's on the screen, stays, and nothing is kept", async () => {
    await (await opened()).store.bootstrap({ id: ADA }); const was = await written();
    server.signedIn = false; const { store } = await opened(), b = await store.bootstrap({ id: ADA });
    expect([b.copy, b.tasks.length]).toEqual([true, 2]);
    await expect(store.bootstrap({ id: ADA }, { again: true })).rejects.toThrow("Failed to fetch");
    expect(localStorage.getItem("kanbo-offline-snapshot")).toBe(was);
  });
  it("…nor when it runs out while the list is being read", async () => {
    const { store } = await opened(); await store.bootstrap({ id: ADA }); const was = await written();
    let come = () => {}; server.list = new Promise((r) => { come = r; }); const again = store.bootstrap({ id: ADA }, { again: true }); again.catch(() => {}); await beat();
    server.signedIn = false; come();
    await expect(again).rejects.toThrow("Failed to fetch"); expect(localStorage.getItem("kanbo-offline-snapshot")).toBe(was);
  });
  it("signed out while it was asked: nothing of theirs is written down again", async () => {
    const { store, queue, signOut } = await opened(); await store.bootstrap({ id: ADA });
    const again = store.bootstrap({ id: ADA }, { again: true }); again.catch(() => {}); signOut();
    await expect(again).rejects.toThrow("Failed to fetch"); expect([queue.currentUser(), localStorage.getItem("kanbo-offline-snapshot")]).toEqual([null, null]);
  });
});
