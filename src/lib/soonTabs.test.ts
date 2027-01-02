/* One tab of several looks after the word before a meeting: with Web Locks (a pretend one here, as the browsers have it) and without. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TABS } from "./soon";
import { dropOwn, get, put, tabName, tabsFor, type Tabs } from "./soonTabs";

let seen: DocumentVisibilityState;
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
/** The part of the Web Locks API that's used: one at a time, in the order asked; `steal` takes it from whoever has it; a wait can be given up. */
function pretendLocks() {
  interface Held { name: string; lose(e: Error): void }
  const held: Held[] = [], queue: { name: string; grant(): void }[] = [];
  const next = (name: string) => { if (held.some((h) => h.name === name)) return; const i = queue.findIndex((q) => q.name === name); if (i >= 0) queue.splice(i, 1)[0].grant(); };
  return {
    held, queue,
    query: async () => ({ held: held.map((h) => ({ name: h.name })) }),
    request: (name: string, o: { steal?: boolean; signal?: AbortSignal } | (() => unknown), f?: () => unknown) => new Promise((done, fail) => {
      const opts = typeof o === "function" ? {} : o, go = typeof o === "function" ? o : f!;
      const grant = () => { const me: Held = { name, lose: fail }; held.push(me); void Promise.resolve().then(go).then((v) => { const i = held.indexOf(me); if (i >= 0) { held.splice(i, 1); done(v); next(name); } }); };
      if (opts.steal) { for (const h of held.filter((x) => x.name === name)) { held.splice(held.indexOf(h), 1); h.lose(new DOMException("stolen", "AbortError")); } grant(); return; }
      const q = { name, grant }; queue.push(q);
      opts.signal?.addEventListener("abort", () => { const i = queue.indexOf(q); if (i >= 0) { queue.splice(i, 1); fail(new DOMException("given up", "AbortError")); } });
      next(name);
    }),
  };
}
let locks: ReturnType<typeof pretendLocks> | null, open: Tabs[];
/** a tab opened now, in front or not */
const tab = async (name: string, how: DocumentVisibilityState = "visible", taken = () => {}) => { seen = how; const t = tabsFor("ada", name, taken); open.push(t); await settle(); return t; };
const turn = async (t: Tabs, how: DocumentVisibilityState) => { seen = how; t.look(); await settle(); };
beforeEach(() => { vi.useFakeTimers({ now: 1e12 }); localStorage.clear(); sessionStorage.clear(); open = []; locks = null; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen }); Object.defineProperty(navigator, "locks", { configurable: true, get: () => locks ?? undefined }); });
afterEach(() => { open.forEach((t) => t.stop()); delete (document as { visibilityState?: unknown }).visibilityState; delete (navigator as { locks?: unknown }).locks; vi.useRealTimers(); localStorage.clear(); });

describe.each([["with Web Locks", true], ["with a claim in the store", false]])("%s", (_n, has) => {
  beforeEach(() => { if (has) locks = pretendLocks(); });
  it("one at a time, and the one that came to the front last", async () => {
    const taken = vi.fn(), a = await tab("a", "visible", taken); expect(a.mine()).toBe(true); expect(taken).toHaveBeenCalledTimes(1);
    await turn(a, "hidden"); const b = await tab("b"); expect([a.mine(), b.mine()]).toEqual([false, true]);
    await turn(b, "hidden"); expect([a.mine(), b.mine()]).toEqual([false, true]);
    await turn(a, "visible"); expect([a.mine(), b.mine()]).toEqual([true, false]); expect(taken).toHaveBeenCalledTimes(2);
  });
  it("a tab opened in the background leaves it where it is", async () => { const a = await tab("a"), b = await tab("b", "hidden"); expect([a.mine(), b.mine()]).toEqual([true, false]); });
  it("when it's closed, the next one has it", async () => {
    const a = await tab("a"); await turn(a, "hidden"); const b = await tab("b"); await turn(b, "hidden"); b.stop(); await settle(); await turn(a, "hidden"); expect(a.mine()).toBe(true);
  });
  it("knows which tabs are in front", async () => {
    const a = await tab("a"); expect(await a.front()).toEqual(["a"]); await turn(a, "hidden"); expect(await a.front()).toEqual([]);
    const b = await tab("b"); expect(await a.front()).toEqual(["b"]); b.stop(); await settle(); expect(await a.front()).toEqual([]);
  });
});
it("Web Locks: nothing is left waiting, however often they go from one tab to the other", async () => {
  locks = pretendLocks(); const a = await tab("a"), b = await tab("b");
  for (let i = 0; i < 20; i++) { await turn(b, "hidden"); await turn(a, "visible"); await turn(a, "hidden"); await turn(b, "visible"); }
  expect(locks.queue).toHaveLength(1); expect(locks.held.map((h) => h.name).sort()).toEqual(["kanbo-soon-front:ada:b", "kanbo-soon:ada"]); expect([a.mine(), b.mine()]).toEqual([false, true]);
});
it("Web Locks refused altogether (storage is blocked): it doesn't ask for ever, and the claims do it", async () => {
  const request = vi.fn(async () => { throw new DOMException("no", "SecurityError"); }); locks = { request, query: async () => ({ held: [] }) } as never;
  const a = await tab("a"); expect(a.mine()).toBe(true); expect(await a.front()).toEqual(["a"]); await turn(a, "hidden"); const b = await tab("b"); await turn(a, "hidden"); expect([a.mine(), b.mine()]).toEqual([false, true]); expect(request.mock.calls.length).toBeLessThan(8);
  b.stop(); await settle(); expect(b.mine()).toBe(false);
});
it("a lock that's lost because the page is going isn't a refusal", async () => {
  locks = { request: async () => { throw new DOMException("no", "InvalidStateError"); }, query: async () => ({ held: [] }) } as never; const a = await tab("a"); expect(a.mine()).toBe(false); expect(localStorage.getItem(TABS + "ada")).toBeNull();
});
it("the store is blocked as well: a tab is alone then, and looks after itself without being told so again and again", async () => {
  const no = () => { throw new DOMException("no", "SecurityError"); }, spies = [vi.spyOn(Storage.prototype, "setItem").mockImplementation(no), vi.spyOn(Storage.prototype, "getItem").mockImplementation(no), vi.spyOn(Storage.prototype, "removeItem").mockImplementation(no)];
  const taken = vi.fn(), a = await tab("a", "visible", taken); for (let i = 0; i < 100; i++) { vi.advanceTimersByTime(5000); a.look(); } expect(a.mine()).toBe(true); expect(await a.front()).toEqual(["a"]); expect(taken).toHaveBeenCalledTimes(1);
  await turn(a, "hidden"); expect(a.mine()).toBe(true); expect(await a.front()).toEqual([]); a.stop(); expect(a.mine()).toBe(false); dropOwn(); spies.forEach((s) => s.mockRestore());
});
it("full just now: the claim that's newer counts, here or in the store", async () => {
  const a = await tab("a"); await turn(a, "hidden"); const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("no", "QuotaExceededError"); }); vi.advanceTimersByTime(20_000); a.look(); expect(a.mine()).toBe(true); set.mockRestore();
  vi.advanceTimersByTime(1000); localStorage.setItem(TABS + "ada", JSON.stringify({ lead: "b", at: Date.now(), front: { b: Date.now() } })); a.look(); expect(a.mine()).toBe(false); expect(await a.front()).toEqual(["b"]);
});
it("a claim that isn't renewed (that tab crashed) is somebody else's after a while, and a tab that's looked at once a minute keeps its own", async () => {
  const a = await tab("a"); await turn(a, "hidden"); const b = await tab("b", "hidden");
  for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(60_000); a.look(); b.look(); } expect([a.mine(), b.mine()]).toEqual([true, false]);
  vi.advanceTimersByTime(120_000); b.look(); expect(b.mine()).toBe(false); vi.advanceTimersByTime(40_000); b.look(); expect([a.mine(), b.mine()]).toEqual([false, true]);
});
it("a claim isn't written at every look: the other tabs would hear each one", async () => {
  const a = await tab("a"), set = vi.spyOn(Storage.prototype, "setItem"); for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(5000); a.look(); } expect(set.mock.calls.filter(([k]) => k === TABS + "ada").length).toBeLessThanOrEqual(6); set.mockRestore();
});
it("what was said, where the store is full: this page's and what other tabs could write are both known", () => {
  put("x", { a: "closed" }); const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("no", "QuotaExceededError"); }); expect(put("x", { b: "here" })).toBe(false); set.mockRestore(); expect(get("x")).toEqual({ a: "closed", b: "here" });
  expect(put("x", { c: "notice" })).toBe(true); expect(get("x")).toEqual({ c: "notice" }); dropOwn();
});
it("a tab has its name again after a reload; one that's duplicated has another", () => {
  const a = tabName(); window.dispatchEvent(new Event("pagehide")); a.stop();
  const again = tabName(); expect(again.name).toBe(a.name); const copy = tabName(); expect(copy.name).not.toBe(a.name); again.stop(); copy.stop();
});
