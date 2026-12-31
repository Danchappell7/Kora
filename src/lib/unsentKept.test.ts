/* The second copy of what hasn't been sent: written as the queue changes, gone with it, and read only when the storage was cleared. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const box = new Map<string, string>();
const kept = {
  getItem: vi.fn(async (k: string) => box.get(k) ?? null),
  setItem: vi.fn(async (k: string, v: string) => { box.set(k, v); }),
  removeItem: vi.fn(async (k: string) => { box.delete(k); }),
};
/** Kanbo opened afresh on this phone. */
async function open() {
  vi.resetModules();
  const { keepUnsent } = await import("./unsentKept"), { offlineQueue } = await import("./offlineQueue");
  await keepUnsent(kept);
  return offlineQueue;
}
const titles = (q: Awaited<ReturnType<typeof open>>) => q.all().map((m) => (m.kind === "update" ? m.patch.title : m.kind));

beforeEach(() => { localStorage.clear(); box.clear(); vi.clearAllMocks(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("what hasn't been sent, kept outside the web view", () => {
  it("comes back when the phone has cleared the storage, before what was done since", async () => {
    let q = await open();
    q.setUser("ada"); q.enqueueUpdate("t1", { title: "One" }, "ada"); q.enqueueUpdate("t2", { title: "Two" }, "ada");
    vi.advanceTimersByTime(400);
    expect(kept.setItem).toHaveBeenCalledTimes(1);   // (written once, not for every key pressed)
    localStorage.clear();
    // signed in and busy before the copy has been read
    vi.resetModules();
    const { keepUnsent } = await import("./unsentKept"); q = (await import("./offlineQueue")).offlineQueue;
    q.setUser("ada"); q.enqueueUpdate("t3", { title: "Three" }, "ada");
    await keepUnsent(kept);
    expect(titles(q)).toEqual(["One", "Two", "Three"]);
  });

  it("is left alone while the storage is as it was, whatever the copy says", async () => {
    let q = await open();
    q.setUser("ada"); q.enqueueUpdate("t1", { title: "Sent since" }, "ada"); vi.advanceTimersByTime(400);
    const old = box.get("kanbo-unsent")!;
    q.remove(q.all()[0].id); vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(false);     // sent: nothing to keep
    box.set("kanbo-unsent", old);
    q = await open(); q.setUser("ada");
    expect(q.size()).toBe(0);
    vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(false);     // and an old copy goes as soon as she's here
  });

  it("is hers alone, with what the server had turned down", async () => {
    let q = await open();
    q.setUser("ada"); q.enqueueUpdate("t1", { title: "Refused" }, "ada"); q.deadLetter(q.all()[0].id, "no", false);
    q.enqueueUpdate("t2", { title: "Waiting" }, "ada"); vi.advanceTimersByTime(400);
    localStorage.clear();
    q = await open(); q.setUser("ben");
    expect([q.size(), q.deadLetters().length]).toEqual([0, 0]);
    q.setUser("ada");
    expect([titles(q), q.deadLetters().map((d) => d.error)]).toEqual([["Waiting"], ["no"]]);
  });

  it("goes along when a sign-in runs out, and with her when she signs out and lets it go", async () => {
    let q = await open(), local = await import("../auth/localData");
    q.setUser("ada"); q.enqueueUpdate("t1", { title: "Set aside" }, "ada"); vi.advanceTimersByTime(400);
    local.parkLocalData("ada"); q.setUser(null); vi.advanceTimersByTime(400);
    localStorage.clear();
    q = await open(); local = await import("../auth/localData");
    q.setUser("ada"); local.claimLocalData("ada");
    expect(titles(q)).toEqual(["Set aside"]);
    vi.advanceTimersByTime(400); expect(box.has("kanbo-unsent")).toBe(true);
    local.clearLocalUserData(); vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(true);   // (signed out by itself, or without a word about it: still hers)
    local.clearLocalUserData("ada"); vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(false);
  });

  it("what was thrown away while signing out leaves the copy at the next start, though nobody is signed in", async () => {
    const q = await open();
    q.setUser("ada"); q.enqueueUpdate("t1", { title: "One" }, "ada"); vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(true);
    q.setUser(null); q.clearFor("ada");   // (the page starts afresh at once: no time to write)
    await open(); vi.advanceTimersByTime(400);
    expect(box.has("kanbo-unsent")).toBe(false);
  });

  it("a copy that can't be read, and storage that's blocked, stop nothing", async () => {
    box.set("kanbo-unsent", "{not json");
    const q = await open(); q.setUser("ada");
    expect(q.size()).toBe(0);
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    localStorage.clear();
    await expect(open()).resolves.toBeDefined();
    full.mockRestore();
  });
});
