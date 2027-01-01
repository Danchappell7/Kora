/* "Where" in the phone's own window: when the phone asks for the projects afresh, whose they are, and the one line about a task that couldn't go where it was to. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Placed } from "../components/Placed";
import { ToastProvider } from "../components/Toast";
import { __resetNativeForTests, onArrive } from "./native";
import { PHONE_KEPT } from "./phoneNotices";
import { keepPlaces, tellPlaces } from "./places";
import { lastWorkspaceKey } from "./taskOps";

const w = window as { Capacitor?: unknown }, WS = "0a0a0a0a-0000-4000-8000-0000000000a1";
let asked: [string, Record<string, unknown>][], waits: { user: string; words: string; title: string; task: string }[], heard: () => void, end: () => void;
const inApp = (knows = true) => { w.Capacitor = {
  isNativePlatform: () => true, getPlatform: () => "android", addListener: (p: string, e: string, f: () => void) => { if (`${p}.${e}` === "Places.said") heard = f; },
  nativePromise: async (p: string, m: string, o: Record<string, unknown>) => {
    if (p !== "Places" || !knows) throw new Error("not here"); asked.push([m, o]);
    if (m === "said") { const all = waits.filter((t) => t.user === o.user); waits = waits.filter((t) => t.user !== o.user); return { all: all.map(({ user: _, ...t }) => t) }; }
    return { kept: true };
  } }; };
const renewed = () => asked.filter(([m]) => m === "renew").map(([, o]) => o);
const seen = (state: "visible" | "hidden") => { Object.defineProperty(document, "visibilityState", { value: state, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); };
const key = () => window.dispatchEvent(new Event(PHONE_KEPT));
const shop = { id: "p1", name: "Shop refit" };
beforeEach(() => { vi.useFakeTimers(); asked = []; waits = []; heard = () => {}; end = () => {}; localStorage.clear(); __resetNativeForTests(() => {}); });
afterEach(() => { end(); cleanup(); delete w.Capacitor; seen("visible"); vi.useRealTimers(); });

describe("the projects a phone keeps for its own window", () => {
  it("asked for as soon as the phone has its key, with the workspace they were last in, and again when they come back to Kanbo", async () => {
    inApp(); localStorage.setItem(lastWorkspaceKey("ada"), WS); end = keepPlaces("ada", () => {});
    expect(renewed()).toEqual([]);   // (no key yet: there's nobody to ask as)
    seen("visible"); expect(renewed()).toEqual([]);
    key(); expect(renewed()).toEqual([{ user: "ada", first: WS }]);
    seen("hidden"); seen("visible"); expect(renewed()).toHaveLength(1);   // (away for a second)
    vi.advanceTimersByTime(61_000); seen("hidden"); expect(renewed()).toHaveLength(1); seen("visible"); expect(renewed()).toHaveLength(2);
    localStorage.setItem(lastWorkspaceKey("ada"), "personal"); vi.advanceTimersByTime(61_000); window.dispatchEvent(new Event("online")); expect(renewed()[2]).toEqual({ user: "ada", first: "personal" });
  });
  it("another workspace, or a project that came, went or has another name: once, when it has settled; nothing else makes it ask", () => {
    inApp(); end = keepPlaces("ada", () => {}); key();
    tellPlaces(WS, [shop]); vi.advanceTimersByTime(10_000); expect(renewed()).toHaveLength(1);   // (what there was when Kanbo opened)
    tellPlaces(WS, [{ ...shop }]); vi.advanceTimersByTime(10_000); expect(renewed()).toHaveLength(1);
    tellPlaces(null, [shop]); tellPlaces(WS, [shop, { id: "p2", name: "Fair" }]); expect(renewed()).toHaveLength(1); vi.advanceTimersByTime(10_000); expect(renewed()).toHaveLength(2);
    tellPlaces(WS, [shop, { id: "p2", name: "Spring fair" }]); vi.advanceTimersByTime(10_000); tellPlaces(WS, [shop, { id: "p2", name: "Spring fair", archivedAt: "2026-12-01" }] as never); vi.advanceTimersByTime(10_000); expect(renewed()).toHaveLength(4);
  });
  it("signed out: nothing more is asked for, not even what was about to be", () => {
    inApp(); const over = keepPlaces("ada", () => {}); key(); tellPlaces(WS, [shop]); tellPlaces(WS, []); over(); vi.advanceTimersByTime(10_000); key(); seen("visible"); tellPlaces(WS, [shop]); vi.advanceTimersByTime(10_000);
    expect(renewed()).toHaveLength(1);
  });
  it("on the website, and in an app that's too old for it: nothing, and no error", async () => {
    end = keepPlaces("ada", () => {}); key(); tellPlaces(WS, [shop]); tellPlaces(WS, []); vi.advanceTimersByTime(10_000); end(); expect(asked).toEqual([]);
    inApp(false); const say = vi.fn(); end = keepPlaces("ada", say); key(); await vi.advanceTimersByTimeAsync(100); expect(say).not.toHaveBeenCalled();
  });
});

describe("a task that waited and isn't where it was to go", () => {
  const WORDS = "“Shop refit” is archived, so the task is in Personal.", one = { user: "ada", words: WORDS, title: "Order the sign", task: "t1" };
  const there = async (uid: string | null) => { render(<ToastProvider><Placed uid={uid} /></ToastProvider>); await act(async () => { await vi.advanceTimersByTimeAsync(50); }); };
  it("said once, with the way to it; what Kanbo hears later is said then", async () => {
    inApp(); waits = [one]; const went: string[] = [], off = onArrive((p) => went.push(p)); await there("ada");
    expect(screen.getByText(`“Order the sign” was added. ${WORDS}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open" })); expect(went).toEqual(["/?task=t1"]); off();
    await act(async () => { heard(); seen("visible"); await vi.advanceTimersByTimeAsync(1000); }); expect(screen.queryByText(/Order the sign/)).toBeNull();
    waits = [{ ...one, title: "Call the printer", task: "t2" }]; await act(async () => { heard(); await vi.advanceTimersByTimeAsync(50); }); expect(screen.getByText(/“Call the printer” was added/)).toBeTruthy();
  });
  it("while nobody is looking it stays on the phone, which may shut Kanbo before they're back: said when they are", async () => {
    inApp(); await there("ada"); Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); waits = [one];
    await act(async () => { heard(); await vi.advanceTimersByTimeAsync(60_000); }); expect(waits).toHaveLength(1); expect(screen.queryByText(/Order the sign/)).toBeNull();
    await act(async () => { seen("visible"); await vi.advanceTimersByTimeAsync(50); }); expect(waits).toEqual([]); expect(screen.getByText(/“Order the sign” was added/)).toBeTruthy();
  });
  it("somebody else's isn't told", async () => {
    inApp(); waits = [one]; await there("tom"); expect(screen.queryByText(/Shop refit/)).toBeNull(); expect(waits).toHaveLength(1);
  });
});
