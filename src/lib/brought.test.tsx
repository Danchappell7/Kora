/* Pictures and files shared into Kanbo on the phone: the phone keeps them, the page puts them on their task, and nothing goes missing or twice. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Kanbo's server, as much of it as a file meets. */
const h = vi.hoisted(() => ({
  me: "ada" as string | null, tasks: new Map<string, string>(), rows: [] as Record<string, unknown>[], stored: new Map<string, string>(), steps: [] as string[],
  /** what goes wrong, by what's asked: "upload", "insert", "tasks" */
  wrong: {} as Record<string, unknown>, slow: 0, uploads: 0,
  /** their sign-in's token; an upload that waits for this; and what happens while one runs, and while a row is written */
  token: "one", hold: null as Promise<void> | null, during: null as (() => void) | null, atRow: null as (() => void) | null,
}));
vi.mock("./supabase", () => {
  const nap = () => new Promise((r) => setTimeout(r, h.slow));
  const from = (table: string) => ({
    select: () => ({ eq: (_: string, id: string) => ({ maybeSingle: async () => {
      if (h.wrong[table]) return { data: null, error: h.wrong[table] };
      if (!h.me) return { data: null, error: null };   // (as the database answers nobody)
      if (table === "tasks") return { data: h.tasks.has(id) ? { title: h.tasks.get(id) } : null, error: null };
      return { data: h.rows.find((r) => r.id === id) ?? null, error: null };
    } }) }),
    insert: async (row: Record<string, unknown>) => {
      await nap(); h.atRow?.();
      const no = h.me ? h.wrong.insert : { code: "42501", message: "new row violates row-level security policy" }; if (no) { h.steps.push("insert refused"); return { error: no }; }
      if (h.rows.some((r) => r.id === row.id)) return { error: { code: "23505" } };
      h.rows.push(row); h.steps.push(`on ${row.task_id}: ${row.name}`); return { error: null };
    },
  });
  const upload = async (path: string, file: File) => {
    h.uploads++; await nap(); await h.hold; h.during?.();
    if (h.wrong.upload) return { error: h.wrong.upload };
    if (h.stored.has(path)) return { error: { status: 400, statusCode: "409", message: "The resource already exists" } };
    h.stored.set(path, await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsText(file); })); return { error: null };
  };
  const supabase = { from, storage: { from: () => ({ upload, remove: async (paths: string[]) => { h.steps.push("taken off the server"); for (const p of paths) h.stored.delete(p); return { error: null }; } }) },
    auth: { getSession: async () => ({ data: { session: h.me ? { user: { id: h.me }, access_token: h.token } : null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };
  return { supabase, isSupabaseConfigured: true };
});
import { Brought } from "../components/Brought";
import { ToastProvider } from "../components/Toast";
import { __resetBroughtForTests, aboutKept, called, forgetBrought, keptTasks, lookForBrought, onBrought, sendBrought, sendBroughtNow, waitingFiles, waitsHere } from "./brought";
import { __resetNativeForTests, onArrive } from "./native";

interface Kept { id: string; user: string; title: string; task?: string; no?: boolean; sent: number; files: { id: string; name: string; mime: string; size: number }[]; words?: string; note?: string; why?: string; reply?: boolean }
/** The phone, as Brought.swift and Brought.java keep them. */
let phone: Kept[], bytes: Record<string, string>, asked: string[], heard: Map<string, () => void>, share: () => unknown;
const w = window as { Capacitor?: unknown };
const inApp = () => { w.Capacitor = {
  isNativePlatform: () => true, getPlatform: () => "ios", addListener: (p: string, e: string, f: () => void) => { heard.set(`${p}.${e}`, f); },
  nativePromise: async (plugin: string, method: string, o: Record<string, unknown>) => {
    asked.push(`${plugin}.${method}`); const it = phone.find((i) => i.id === o.item);
    if (plugin === "Share") return share();
    if (plugin !== "Brought") return {};
    if (method === "list") { const mine = phone.filter((i) => i.user === o.user); return { tasks: mine.filter((i) => !i.task && !i.no).length, items: JSON.parse(JSON.stringify(mine.filter((i) => i.no || i.files.length).map(({ user: _, ...i }) => i))) }; }
    if (method === "piece") return { data: btoa(bytes[String(o.file)].slice(Number(o.at), Number(o.at) + Number(o.size))) };
    if (method === "done") { h.steps.push(`off the phone: ${it!.files.find((f) => f.id === o.file)?.name}`); it!.files = it!.files.filter((f) => f.id !== o.file); it!.sent++; if (!it!.files.length) phone = phone.filter((i) => i !== it); return {}; }
    if (method === "out") return { files: it!.files.map((f, i) => `file:///cache/brought/${i + 1}/${f.name}`) };
    if (method === "drop") { phone = phone.filter((i) => i !== it); return {}; }
    if (method === "forget") { phone = phone.map((i) => (i.user === o.user && !o.all ? { ...i, files: [] } : i)).filter((i) => i.user !== o.user || (!o.all && !i.task)); return {}; }
    throw new Error("not here");
  } }; };
let n = 0;
beforeAll(async () => { await import("../data/store"); }, 30_000);   // (it's asked for with the first file)
const put = (names: string[], o: Partial<Kept> = {}): Kept => {
  const files = names.map((name) => { const id = `f${++n}`; bytes[id] = `what's in ${name}`; return { id, name, mime: /jpg$/.test(name) ? "image/jpeg" : "application/pdf", size: bytes[id].length }; });
  const it: Kept = { id: `w${++n}`, user: "ada", title: "call the printer tomorrow", task: "t1", sent: 0, files, ...o }; phone.push(it); return it;
};
const open = async (uid: string | null = "ada") => { const r = render(<ToastProvider><Brought uid={uid} /></ToastProvider>); await settle(); return r; };
const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const line = () => document.querySelector(".ktoasts")!.textContent!.replace(/Open$/, "");
const comes = async () => { document.dispatchEvent(new Event("visibilitychange")); await settle(); };
const online = async () => { window.dispatchEvent(new Event("online")); await settle(); };
/** Time passes, and they come back to Kanbo. */
let ahead = 0;
const later = async (minutes: number) => { ahead += minutes * 60_000; await comes(); };

beforeEach(() => {
  phone = []; bytes = {}; asked = []; heard = new Map(); share = () => ({}); n = 0;
  Object.assign(h, { me: "ada", tasks: new Map([["t1", "Call the printer"]]), rows: [], stored: new Map(), steps: [], wrong: {}, slow: 0, uploads: 0, token: "one", hold: null, during: null, atRow: null });
  ahead = 0; const now = Date.now.bind(Date); clock = vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
  inApp(); __resetNativeForTests(); __resetBroughtForTests();
});
let clock: { mockRestore(): void };
afterEach(() => { cleanup(); clock.mockRestore(); delete w.Capacitor; window.history.replaceState(null, "", "/"); });

describe("pictures shared into Kanbo", () => {
  it("as Kanbo opens: one after the other onto their task, each off the phone only when the server has it, and one line that opens the task", async () => {
    put(["Picture 1.jpg", "Picture 2.jpg"]); await open(); await waitFor(() => expect(h.steps).toHaveLength(4), { timeout: 4000 }); await settle();
    expect(h.steps).toEqual(["on t1: Picture 1.jpg", "off the phone: Picture 1.jpg", "on t1: Picture 2.jpg", "off the phone: Picture 2.jpg"]);
    expect(h.rows[0]).toEqual({ id: "f1", task_id: "t1", user_id: "ada", name: "Picture 1.jpg", size: 23, mime: "image/jpeg", path: "ada/t1/f1_Picture_1.jpg" });
    expect(h.stored.get("ada/t1/f1_Picture_1.jpg")).toBe("what's in Picture 1.jpg");
    expect(phone).toEqual([]); expect(line()).toContain("2 pictures were added to “Call the printer”.");
    const go = vi.fn(); onArrive(go); fireEvent.click(screen.getByRole("button", { name: "Open" })); expect(go).toHaveBeenCalledWith("/?task=t1");
  });
  it("one, and a file: in their own words; on the task they're looking at, without a way there", async () => {
    window.history.replaceState(null, "", "/tasks?task=t1"); put(["Price list.pdf"]);
    const again = vi.fn(); window.addEventListener("kanbo:files", again); await open();
    expect(line()).toContain("The file was added to “Call the printer”."); expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect((again.mock.calls[0][0] as CustomEvent).detail).toBe("t1"); window.removeEventListener("kanbo:files", again);
    expect([called([{ id: "", name: "", mime: "image/png", size: 1 }]), called([{ id: "", name: "", mime: "image/png", size: 1 }, { id: "", name: "", mime: "text/csv", size: 1 }])]).toEqual(["picture", "files"]);
  });
  it("a large one is read in pieces, and arrives whole", async () => {
    const it = put(["Plan.pdf"]), all = "0123456789".repeat(200_000); bytes[it.files[0].id] = all; it.files[0].size = all.length;
    await open(); await settle(100);
    expect(asked.filter((a) => a === "Brought.piece")).toHaveLength(3); expect(h.stored.get("ada/t1/f1_Plan.pdf")).toBe(all);
  });
  it("asked for twice at once: sent once", async () => {
    h.slow = 15; put(["Picture 1.jpg"]);
    await open(); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("online")); void sendBrought(); void sendBrought(true); await settle(150);
    expect(h.steps).toEqual(["on t1: Picture 1.jpg", "off the phone: Picture 1.jpg"]); expect(h.uploads).toBe(1); expect(document.querySelectorAll(".ktoast")).toHaveLength(1);
  });
  it("its answer was lost, or Kanbo closed before the phone heard: the next time it's found there, and only leaves the phone", async () => {
    put(["Picture 1.jpg"]); h.stored.set("ada/t1/f1_Picture_1.jpg", "…");   // (stored, and no row yet)
    await open(); expect(h.rows).toHaveLength(1); expect(phone).toEqual([]);
    const it = put(["Picture 2.jpg"]); h.rows.push({ id: it.files[0].id }); h.steps = []; await comes();
    expect(h.steps).toEqual(["off the phone: Picture 2.jpg"]); expect(h.stored.size).toBe(1);
  });
  it("no connection, or a server that's in trouble: they stay, and nothing is said; back again, they go", async () => {
    const off = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    put(["Picture 1.jpg"]); await open(); expect(h.steps).toEqual([]); expect(waitingFiles()).toHaveLength(1);
    off.mockReturnValue(true); h.wrong.upload = { message: "Failed to fetch" }; window.dispatchEvent(new Event("online")); await settle(); expect(phone).toHaveLength(1);
    h.wrong = { insert: { code: "", message: "TypeError: Failed to fetch" } }; await online(); expect(phone).toHaveLength(1); expect(h.stored.size).toBe(1);
    expect(line()).toBe("");
    h.wrong = { tasks: { code: "PGRST301", message: "JWT expired" } }; await online(); expect(phone).toHaveLength(1); expect(screen.queryByRole("dialog")).toBeNull();
    h.wrong = {}; await online(); expect(h.rows).toHaveLength(1); expect(phone).toEqual([]); expect(line()).toContain("The picture was added"); off.mockRestore();
  });
  it("one that failed isn't sent again each time they come back to Kanbo: it has its pause, and a longer one each time; a connection that's just back doesn't wait", async () => {
    put(["Plan.pdf"]); h.wrong.upload = { message: "Failed to fetch" }; await open(); expect(h.uploads).toBe(1);
    for (let i = 0; i < 20; i++) await comes(); await act(async () => { await sendBrought(); }); expect(h.uploads).toBe(1);
    await later(1.1); expect(h.uploads).toBe(2); await later(1.1); expect(h.uploads).toBe(2); await later(1); expect(h.uploads).toBe(3);
    h.wrong = {}; await comes(); expect(h.rows).toEqual([]); await online(); expect(h.rows).toHaveLength(1);
  });
  it("what's stored isn't sent a second time: only its row is tried again, and it isn't read from the phone for that either", async () => {
    put(["Plan.pdf"]); h.wrong.insert = { code: "57014", message: "canceling statement due to statement timeout" }; await open();
    for (let i = 0; i < 5; i++) await online(); expect([h.uploads, h.stored.size, asked.filter((a) => a === "Brought.piece").length]).toEqual([1, 1, 1]);
    h.wrong = {}; await online(); expect(h.uploads).toBe(1); expect(h.rows[0]).toMatchObject({ name: "Plan.pdf", size: 18, mime: "application/pdf" }); expect(phone).toEqual([]);
  });
  it("after a few failed tries it's said once, in one line, that it's still here and that Kanbo keeps trying", async () => {
    put(["Plan.pdf", "Price list.pdf"]); h.wrong.upload = { message: "Failed to fetch" }; await open(); await online(); expect(line()).toBe("");
    await online(); expect(line()).toBe("2 files for “call the printer tomorrow” are still on this phone. Kanbo keeps trying to add them."); expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ })); for (let i = 0; i < 4; i++) await online(); expect(line()).toBe(""); expect(phone[0].files).toHaveLength(2);
  });
  it("an upload that neither ends nor fails: after a generous while the others have their turn; should it get there after all, it's there once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const big = put(["Film.pdf"], { task: "t1" }); big.files[0].size = 25 * 1024 * 1024; bytes[big.files[0].id] = "x".repeat(25 * 1024 * 1024); h.tasks.set("t2", "Order the sign");
      const second = put(["Picture 1.jpg"], { task: "t2" }); let arrives = () => {}; h.hold = new Promise((r) => { arrives = r; });
      render(<ToastProvider><Brought uid="ada" /></ToastProvider>); const run = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      for (let i = 0; i < 200 && !h.uploads; i++) await run(5); expect(h.uploads).toBe(1);
      await run(20 * 60_000); expect(h.uploads).toBe(1);   // (a slow line: it's given its time)
      await run(8 * 60_000); expect(h.uploads).toBe(2); h.hold = null; arrives(); for (let i = 0; i < 50; i++) await run(5);
      expect(h.rows.map((r) => r.name).sort()).toEqual(["Film.pdf", "Picture 1.jpg"]); expect(phone.map((i) => i.id)).toEqual([big.id]); expect(phone).not.toContain(second);
      window.dispatchEvent(new Event("online")); for (let i = 0; i < 50; i++) await run(5); expect(phone).toEqual([]); expect([h.rows.length, h.uploads]).toEqual([2, 2]);
    } finally { vi.useRealTimers(); }
  }, 20_000);
  it("the task itself is still on its way (shared without a connection): they wait for its id, and go as soon as the phone says it's there", async () => {
    const it = put(["Picture 1.jpg"], { task: undefined }); await open(); expect(h.steps).toEqual([]); expect(screen.queryByRole("dialog")).toBeNull();
    it.task = "t1"; heard.get("Brought.ready")!(); await settle(); expect(h.rows).toHaveLength(1);
  });
  it("what one person shared is nobody else's: not seen, not sent; and never with somebody else's sign-in", async () => {
    put(["Picture 1.jpg"], { user: "leo" }); await open("ada"); expect(waitingFiles()).toEqual([]); expect(h.steps).toEqual([]);
    put(["Picture 2.jpg"]); h.me = "leo"; await comes(); expect(h.steps).toEqual([]); expect(phone).toHaveLength(2); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("nobody signed in, the website, an app that's too old: nothing is asked and nothing breaks", async () => {
    put(["Picture 1.jpg"]); await open(null); expect(asked).toEqual([]); cleanup();
    delete w.Capacitor; await open(); expect(await lookForBrought("ada")).toEqual([]); await forgetBrought("ada"); await sendBroughtNow();
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => { throw new Error("not implemented"); } };
    expect(await lookForBrought("ada")).toEqual([]);
  });
});

describe("when they can't go on their task", () => {
  it("the task was deleted: that's said, and they can be kept through the phone's own sheet; closed again, it stays open", async () => {
    h.tasks.clear(); put(["Picture 1.jpg", "Picture 2.jpg"]); await open();
    const ask = screen.getByRole("dialog", { name: "Your pictures couldn’t be added" });
    expect(ask).toHaveTextContent("“call the printer tomorrow” isn’t there any more, or you can’t change it. Its 2 pictures are still on this phone.");
    expect(h.stored.size).toBe(0);
    share = () => { throw new Error("Share canceled"); }; fireEvent.click(screen.getByRole("button", { name: "Keep them somewhere else" })); await settle();
    expect(phone).toHaveLength(1); expect(screen.getByRole("dialog")).toBeInTheDocument(); expect(screen.queryByRole("alert")).toBeNull();
    share = () => { throw new Error("no room"); }; fireEvent.click(screen.getByRole("button", { name: "Keep them somewhere else" })); await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("couldn’t open them"); expect(phone).toHaveLength(1);
  });
  it("kept somewhere else: nothing goes by itself, whatever the phone says of its Share sheet; the window stays and says what's left to do, and only Delete deletes", async () => {
    h.tasks.clear(); put(["Picture 1.jpg"]); await open();
    for (const answer of [{}, { activityType: "" }, { activityType: "com.google.android.gm" }]) {   // (gone Home from it; no app named; turned back inside the app they chose)
      share = () => answer; fireEvent.click(screen.getByRole("button", { name: "Keep it somewhere else" })); await settle(); await comes();
      expect(asked).not.toContain("Brought.drop"); expect(phone).toHaveLength(1); expect(screen.getByRole("dialog")).toHaveTextContent("Once you’ve saved it, you can delete it here.");
    }
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(phone).toHaveLength(1);
    cleanup(); __resetBroughtForTests(); await open(); expect(screen.getByRole("dialog")).not.toHaveTextContent("Once you’ve");   // (asked again as Kanbo starts)
    fireEvent.click(screen.getByRole("button", { name: "Delete it" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(phone).toEqual([]);
  });
  it("a sign-in that runs out and can't be renewed just now isn't a task that has gone: nothing is said, nothing is taken off, and it goes later", async () => {
    put(["Picture 1.jpg"]); h.during = () => { h.me = null; }; await open();                     // (during the upload, and still so after it)
    h.during = null; h.me = "ada"; h.atRow = () => { h.me = null; }; await online();                // (just as the row is sent)
    h.me = "ada"; h.wrong.insert = { code: "42501" }; h.atRow = () => { h.token = "two"; }; await online();   // (asked as nobody, and renewed right after)
    expect(screen.queryByRole("dialog")).toBeNull(); expect(h.steps).not.toContain("taken off the server"); expect([h.stored.size, phone.length, h.uploads]).toEqual([1, 1, 1]);
    h.atRow = null; h.wrong = {}; await online(); expect(h.rows).toHaveLength(1); expect(phone).toEqual([]);
  });
  it("…nor when it runs out just as the task is asked for", async () => {
    const real = h.tasks; put(["Picture 1.jpg"]);
    h.tasks = { has: () => { h.me = null; return false; }, get: () => "" } as unknown as typeof real; await open(); expect(screen.queryByRole("dialog")).toBeNull();
    h.me = "ada"; h.tasks = { has: () => { h.token += "+"; return false; }, get: () => "" } as unknown as typeof real; await online(); expect(screen.queryByRole("dialog")).toBeNull();
    h.tasks = real; await online(); expect(h.rows).toHaveLength(1);
  });
  it("they may no longer change it: the same, and what had reached the server is taken off again", async () => {
    put(["Picture 1.jpg"]); h.wrong.insert = { code: "42501", message: "new row violates row-level security policy" }; await open();
    expect(screen.getByRole("dialog", { name: "Your picture couldn’t be added" })).toBeInTheDocument(); expect(h.stored.size).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Delete it" })); await waitFor(() => expect(phone).toEqual([])); expect(line()).toBe("");
  });
  it("closed without an answer: they stay, and it isn't asked again until Kanbo starts afresh", async () => {
    h.tasks.clear(); put(["Picture 1.jpg"]); await open(); fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); await comes(); expect(screen.queryByRole("dialog")).toBeNull(); expect(phone).toHaveLength(1);
    cleanup(); __resetBroughtForTests(); await open(); expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("Kanbo wouldn't have the task at all", async () => {
    put(["Price list.pdf"], { task: undefined, no: true }); await open();
    expect(screen.getByRole("dialog", { name: "“call the printer tomorrow” isn’t in Kanbo" })).toHaveTextContent("Kanbo couldn’t add the task you shared, or it has been deleted since. Its file is still on this phone.");
    fireEvent.click(screen.getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); await comes(); expect(screen.queryByRole("dialog")).toBeNull();   // (said once)
  });
  it("…nor a task of only words: what they wrote is there, with the reason; it can be copied, and only Delete deletes it", async () => {
    const text = vi.fn(async () => {}), real = Object.getOwnPropertyDescriptor(navigator, "clipboard"); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: text } });
    try {
      put([], { task: undefined, no: true, title: "x".repeat(900), words: "x".repeat(900), note: "Door code 4411", why: "That's too long for one task." }); await open();
      const ask = screen.getByRole("dialog"); expect(ask.getAttribute("aria-label")).toBe(`“${"x".repeat(59)}…” isn’t in Kanbo`); expect(ask).toHaveTextContent("That's too long for one task. What you wrote is still on this phone."); expect(screen.getByRole("group", { name: "What you wrote" }).textContent).toBe(`${"x".repeat(900)}\n\nDoor code 4411`);
      expect(screen.queryByRole("button", { name: /somewhere else/ })).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "Copy" })); await settle(); expect(text).toHaveBeenCalledWith(`${"x".repeat(900)}\n\nDoor code 4411`); expect(ask).toHaveTextContent("Copied. Once it’s where you want it, you can delete it here."); expect(phone).toHaveLength(1);
      text.mockRejectedValueOnce(new Error("no")); fireEvent.click(screen.getByRole("button", { name: "Copy" })); await settle(); expect(screen.getByRole("alert")).toHaveTextContent("Press and hold the words");
      fireEvent.keyDown(ask, { key: "Escape" }); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(phone).toHaveLength(1); cleanup(); __resetBroughtForTests(); await open();   // (asked again as Kanbo starts)
      fireEvent.click(screen.getByRole("button", { name: "Delete it" })); await waitFor(() => expect(phone).toEqual([])); expect(keptTasks()).toEqual({ wait: 0, refused: 0, replies: 0 });
    } finally { if (real) Object.defineProperty(navigator, "clipboard", real); else delete (navigator as { clipboard?: unknown }).clipboard; }
  });
  it("…nor a reply to a notice: called a reply, with what it answered, the reason and the words", async () => {
    put([], { task: undefined, no: true, reply: true, title: "Tom commented", words: "The large one", why: "That's too long for a comment: Kanbo takes 10,000 characters." }); await open();
    expect(screen.getByRole("dialog", { name: "Your reply wasn’t sent" })).toHaveTextContent("It was your answer to “Tom commented”. That's too long for a comment: Kanbo takes 10,000 characters. What you wrote is still on this phone."); expect(screen.getByRole("group", { name: "What you wrote" })).toHaveTextContent("The large one");
    expect(keptTasks()).toEqual({ wait: 0, refused: 0, replies: 1 }); expect(await waitsHere("ada")).toBe(true);
    expect(aboutKept({ wait: 0, refused: 0, replies: 1 })).toBe("A reply you wrote couldn’t be sent. It stays on this phone, and you’re asked about it when you sign in here again.");
    expect(aboutKept({ wait: 0, refused: 1, replies: 2 })).toMatch(/^Kanbo couldn’t add 1 task you wrote\. .* 2 replies you wrote couldn’t be sent\. They stay on this phone/);
    fireEvent.click(screen.getByRole("button", { name: "Delete it" })); await waitFor(() => expect(phone).toEqual([]));
  });
  it("with a picture and words: both are there, and Delete says that it's all of it", async () => {
    put(["Picture 1.jpg"], { task: undefined, no: true, words: "call the printer tomorrow", note: "Door code 4411" }); await open();
    expect(screen.getByRole("group", { name: "What you wrote" })).toHaveTextContent("call the printer tomorrow Door code 4411"); for (const name of ["Copy the words", "Keep it somewhere else", "Delete all of it"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });
  it("tasks that wait are counted, with pictures or without, also as they get there; nothing about them is asked while Kanbo is open", async () => {
    const told = vi.fn(), off = onBrought(told); const one = put([], { task: undefined }); await lookForBrought("ada"); expect(told).toHaveBeenCalledTimes(1); expect(keptTasks()).toEqual({ wait: 1, refused: 0, replies: 0 }); off();
    const two = put(["Picture 1.jpg"], { task: undefined }); await open(); expect(keptTasks()).toEqual({ wait: 2, refused: 0, replies: 0 }); expect(screen.queryByRole("dialog")).toBeNull(); expect(await waitsHere("ada")).toBe(true); expect(await waitsHere("leo")).toBe(false);
    expect(aboutKept({ wait: 2, refused: 0, replies: 0 })).toBe("2 tasks you added here haven’t reached Kanbo yet. If you sign out, they stay on this phone, and they’re added when you sign in here again.");
    // (signing out now: each that gets there is waited for a moment)
    await comes(); const over = sendBroughtNow(); await settle(); phone = phone.filter((i) => i !== one); heard.get("Brought.ready")!(); await settle(); expect(keptTasks().wait).toBe(1); two.task = "t1"; heard.get("Brought.ready")!(); await act(async () => { await over; }); expect(keptTasks().wait).toBe(0); expect(h.rows).toHaveLength(1); expect(phone).toEqual([]);
  });
  it("one of them is a file Kanbo won't have: the others go, and it's asked about that one", async () => {
    const it = put(["Price list.pdf", "Picture 1.jpg"]); h.wrong.upload = { status: 400, statusCode: "413", message: "too large" };
    const real = it.files[1].id; h.rows.push({ id: real }); await open();
    expect(line()).toContain("The file was added to “Call the printer”.");
    expect(screen.queryByRole("dialog")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: /^Dismiss:/ }));   // (the line first: it would lie over the question)
    expect(await screen.findByRole("dialog", { name: "Your file couldn’t be added" })).toHaveTextContent("Kanbo couldn’t take “Price list.pdf” for “Call the printer”, so it’s still on this phone.");
    expect(phone[0].files.map((f) => f.name)).toEqual(["Price list.pdf"]);
  });
  it("one task's trouble doesn't hold up another's", async () => {
    put(["Picture 1.jpg"], { task: "gone" }); put(["Picture 2.jpg"]); await open();
    expect(h.rows.map((r) => r.name)).toEqual(["Picture 2.jpg"]); expect(phone).toHaveLength(1);
  });
});
