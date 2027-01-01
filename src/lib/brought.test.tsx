/* Pictures and files shared into Kanbo on the phone: the phone keeps them, the page puts them on their task, and nothing goes missing or twice. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Kanbo's server, as much of it as a file meets. */
const h = vi.hoisted(() => ({
  me: "ada" as string | null, tasks: new Map<string, string>(), rows: [] as Record<string, unknown>[], stored: new Map<string, string>(), steps: [] as string[],
  /** what goes wrong, by what's asked: "upload", "insert", "tasks" */
  wrong: {} as Record<string, unknown>, slow: 0, uploads: 0,
}));
vi.mock("./supabase", () => {
  const nap = () => new Promise((r) => setTimeout(r, h.slow));
  const from = (table: string) => ({
    select: () => ({ eq: (_: string, id: string) => ({ maybeSingle: async () => {
      if (h.wrong[table]) return { data: null, error: h.wrong[table] };
      if (table === "tasks") return { data: h.tasks.has(id) ? { title: h.tasks.get(id) } : null, error: null };
      return { data: h.rows.find((r) => r.id === id) ?? null, error: null };
    } }) }),
    insert: async (row: Record<string, unknown>) => {
      await nap();
      const no = h.wrong.insert; if (no) { h.steps.push("insert refused"); return { error: no }; }
      if (h.rows.some((r) => r.id === row.id)) return { error: { code: "23505" } };
      h.rows.push(row); h.steps.push(`on ${row.task_id}: ${row.name}`); return { error: null };
    },
  });
  const upload = async (path: string, file: File) => {
    h.uploads++; await nap();
    if (h.wrong.upload) return { error: h.wrong.upload };
    if (h.stored.has(path)) return { error: { status: 400, statusCode: "409", message: "The resource already exists" } };
    h.stored.set(path, await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsText(file); })); return { error: null };
  };
  const supabase = { from, storage: { from: () => ({ upload, remove: async (paths: string[]) => { for (const p of paths) h.stored.delete(p); return { error: null }; } }) },
    auth: { getSession: async () => ({ data: { session: h.me ? { user: { id: h.me } } : null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };
  return { supabase, isSupabaseConfigured: true };
});
import { Brought } from "../components/Brought";
import { ToastProvider } from "../components/Toast";
import { __resetBroughtForTests, called, forgetBrought, lookForBrought, sendBrought, sendBroughtNow, waitingFiles } from "./brought";
import { __resetNativeForTests, onArrive } from "./native";

interface Kept { id: string; user: string; title: string; task?: string; no?: boolean; sent: number; files: { id: string; name: string; mime: string; size: number }[] }
/** The phone, as Brought.swift and Brought.java keep them. */
let phone: Kept[], bytes: Record<string, string>, asked: string[], heard: Map<string, () => void>, share: () => unknown;
const w = window as { Capacitor?: unknown };
const inApp = () => { w.Capacitor = {
  isNativePlatform: () => true, getPlatform: () => "ios", addListener: (p: string, e: string, f: () => void) => { heard.set(`${p}.${e}`, f); },
  nativePromise: async (plugin: string, method: string, o: Record<string, unknown>) => {
    asked.push(`${plugin}.${method}`); const it = phone.find((i) => i.id === o.item);
    if (plugin === "Share") return share();
    if (plugin !== "Brought") return {};
    if (method === "list") return { items: JSON.parse(JSON.stringify(phone.filter((i) => i.user === o.user).map(({ user: _, ...i }) => i))) };
    if (method === "piece") return { data: btoa(bytes[String(o.file)].slice(Number(o.at), Number(o.at) + Number(o.size))) };
    if (method === "done") { h.steps.push(`off the phone: ${it!.files.find((f) => f.id === o.file)?.name}`); it!.files = it!.files.filter((f) => f.id !== o.file); it!.sent++; if (!it!.files.length) phone = phone.filter((i) => i !== it); return {}; }
    if (method === "out") return { files: it!.files.map((f, i) => `file:///cache/brought/${i + 1}/${f.name}`) };
    if (method === "drop") { phone = phone.filter((i) => i !== it); return {}; }
    if (method === "forget") { phone = phone.filter((i) => i.user !== o.user); return {}; }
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

beforeEach(() => {
  phone = []; bytes = {}; asked = []; heard = new Map(); share = () => ({}); n = 0;
  Object.assign(h, { me: "ada", tasks: new Map([["t1", "Call the printer"]]), rows: [], stored: new Map(), steps: [], wrong: {}, slow: 0, uploads: 0 });
  inApp(); __resetNativeForTests(); __resetBroughtForTests();
});
afterEach(() => { cleanup(); delete w.Capacitor; window.history.replaceState(null, "", "/"); });

describe("pictures shared into Kanbo", () => {
  it("as Kanbo opens: one after the other onto their task, each off the phone only when the server has it, and one line that opens the task", async () => {
    put(["Picture 1.jpg", "Picture 2.jpg"]); await open();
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
    h.wrong = { insert: { code: "", message: "TypeError: Failed to fetch" } }; await comes(); expect(phone).toHaveLength(1); expect(h.stored.size).toBe(1);
    h.wrong = { tasks: { code: "PGRST301", message: "JWT expired" } }; await comes(); expect(phone).toHaveLength(1);
    expect(line()).toBe(""); expect(screen.queryByRole("dialog")).toBeNull();
    h.wrong = {}; await comes(); expect(h.rows).toHaveLength(1); expect(phone).toEqual([]); expect(line()).toContain("The picture was added"); off.mockRestore();
  });
  it("one that failed is left alone for a while, unless they come back to Kanbo", async () => {
    put(["Picture 1.jpg"]); h.wrong.upload = { message: "Failed to fetch" }; await open(); h.wrong = {};
    await act(async () => { await sendBrought(); }); expect(h.rows).toEqual([]);
    await act(async () => { await sendBrought(true); }); expect(h.rows).toHaveLength(1);
  });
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
    share = () => ({}); fireEvent.click(screen.getByRole("button", { name: "Keep them somewhere else" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(phone).toEqual([]);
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
    expect(screen.getByRole("dialog", { name: "“call the printer tomorrow” wasn’t added" })).toHaveTextContent("Kanbo couldn’t add the task you shared. Its file is still on this phone.");
    fireEvent.click(screen.getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); await comes(); expect(screen.queryByRole("dialog")).toBeNull();   // (said once)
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
