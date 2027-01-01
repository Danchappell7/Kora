/* The end of a focus block in the phone app: said by the page or by the phone, never by both, and counted once. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetPhoneForTests, keepPhone, leavePhone, PHONE_KEPT, phonePush, RING } from "../lib/phoneNotices";
import { __resetRingForTests, type RingStep } from "../lib/ring";
import { useFocusRing } from "./useFocusRing";
import { BREAK_MIN, focusKeys, useFocusTimer, WORK_DEFAULT } from "./useFocusTimer";

const MIN = 60_000, T0 = new Date(2026, 8, 30, 10, 0, 0).getTime(), ADA = "ada", TASK = "Send the quote to Gantry Works";
type Call = [string, string, Record<string, unknown>];
let calls: Call[], allowed: string, steps: RingStep[] | null, said: number, kept: Record<string, string>, old: boolean, seen: DocumentVisibilityState;
const say = vi.fn(), shakes = () => buzz.mock.calls.length, buzz = vi.fn();
const settle = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
const ring = (method: string) => calls.filter(([p, m]) => p === "Ring" && m === method);
const look = (how: DocumentVisibilityState) => act(() => { seen = how; document.dispatchEvent(new Event("visibilitychange")); });
/** Time goes by while the phone holds the page still: no tick of it runs. */
const asleep = (ms: number) => vi.setSystemTime(Date.now() + ms);
const person = (o: Record<string, unknown>) => { kept["kanbo-phone"] = JSON.stringify({ key: "k", user: ADA, api: "", id: "1", made: Date.now(), on: true, details: true, at: null, ...o }); };
const here = (open = false, title = TASK) => renderHook(({ open, title }) => { const focus = useFocusTimer(ADA); return { focus, ring: useFocusRing(focus, { uid: ADA, title, open, say }) }; }, { initialProps: { open, title } });
const started = async (min = 25, open = false) => {
  const h = here(open); await settle();
  act(() => h.result.current.focus.setTargetMin(min)); act(() => h.result.current.focus.setRunning(true)); await settle();
  return h;
};

beforeEach(() => {
  vi.useFakeTimers({ now: T0 }); localStorage.clear(); calls = []; allowed = "on"; steps = null; said = 0; kept = {}; old = false; seen = "visible"; say.mockReset(); buzz.mockReset();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: buzz });
  (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", nativePromise: async (p: string, m: string, o: Record<string, unknown>) => {
    calls.push([p, m, o]);
    if (p === "Ring") { if (old) throw new Error("not implemented"); steps = m === "set" ? o.steps as RingStep[] : null; return { on: true, said }; }
    if (m === "notices") { if (o.ask) allowed = "on"; return { state: allowed }; }
    if (m === "keep") { kept[o.key as string] = o.value as string; return {}; }
    if (m === "forget") { delete kept[o.key as string]; return {}; }
    if (m === "kept") return o.key as string in kept ? { value: kept[o.key as string] } : {};
    return {};
  } };
  __resetPhoneForTests(); __resetRingForTests(); person({});
});
afterEach(() => { delete (window as { Capacitor?: unknown }).Capacitor; delete (document as { visibilityState?: unknown }).visibilityState; delete (navigator as { vibrate?: unknown }).vibrate; vi.useRealTimers(); localStorage.clear(); });

describe("the phone is told when a block ends", () => {
  it("as it starts, goes on after a pause or gets more minutes; a pause, a stop and a done take it back", async () => {
    const { result: r } = await started(25);
    expect(steps).toEqual([{ at: T0 + 25 * MIN, title: "Focus time is over", body: TASK, live: `Focus: ${TASK}` }]);
    asleep(10 * MIN); act(() => r.current.focus.setRunning(false)); await settle(); expect(steps).toBeNull();
    asleep(3 * MIN); act(() => r.current.focus.setRunning(true)); await settle(); expect(steps?.[0].at).toBe(T0 + 28 * MIN);
    act(() => r.current.focus.setTargetMin(50)); await settle(); expect(steps?.[0].at).toBe(T0 + 53 * MIN);
    act(() => r.current.focus.reset()); await settle(); expect(steps).toBeNull();
    act(() => r.current.focus.setRunning(true)); await settle(); expect(steps).not.toBeNull();
    asleep(2 * MIN); act(() => { r.current.focus.endSession(); }); await settle(); expect(steps).toBeNull();
  });
  it("a Pomodoro goes into its break while the page sleeps, so both ends are told at once; the next one waits for the person", async () => {
    const h = here(); act(() => h.result.current.focus.setPomodoro(true)); act(() => h.result.current.focus.setRunning(true)); await settle();
    expect(steps).toEqual([expect.objectContaining({ at: T0 + WORK_DEFAULT * MIN, title: "Focus time is over" }), { at: T0 + (WORK_DEFAULT + BREAK_MIN) * MIN, title: "Your break is over", body: TASK, live: "Break" }]);
  });
  it("without names when they're switched off, and the new name when the task changes", async () => {
    const h = await started(); h.rerender({ open: false, title: "Call the printer" }); await settle(); expect(steps?.[0].body).toBe("Call the printer");
    person({ details: false }); h.rerender({ open: false, title: TASK }); await settle();
    expect(steps).toEqual([{ at: T0 + 25 * MIN, title: "Focus time is over", body: "", live: "Focus" }]);
  });
  it("names or notices switched in Settings: told again as soon as that's kept, with Settings still open, and also when they left in the same breath", async () => {
    await started(); const keep = async (o: Record<string, unknown>) => { person(o); act(() => { window.dispatchEvent(new Event(PHONE_KEPT)); }); await settle(); }, bare = [{ at: T0 + 25 * MIN, title: "Focus time is over", body: "", live: "Focus" }];
    await keep({ details: false }); look("hidden"); expect(steps).toEqual(bare); look("visible"); await settle();
    await keep({ on: false }); expect(steps).toBeNull(); await keep({}); expect(steps?.[0].body).toBe(TASK);
    look("hidden"); await keep({ details: false }); expect(steps).toEqual(bare);
    // (but one whose time has come is the phone's to say, however late it is)
    asleep(26 * MIN); const before = ring("set").length + ring("clear").length; await keep({}); expect(ring("set").length + ring("clear").length).toBe(before);
  });
  it("signing out takes it back, and it stays away while the page is still there; the next one to sign in has theirs", async () => {
    person({ on: false }); localStorage.setItem(RING + ADA, "on"); const h = await started(); expect(steps).not.toBeNull(); const sets = ring("set").length;
    await act(async () => { await leavePhone(); }); expect(steps).toBeNull();
    look("hidden"); look("visible"); await settle(); localStorage.setItem(RING + ADA, "on"); look("hidden"); look("visible"); await settle(); act(() => h.result.current.focus.setTargetMin(50)); await settle();
    expect(steps).toBeNull(); expect(ring("set")).toHaveLength(sets); localStorage.removeItem(RING + ADA); act(() => h.result.current.ring.switchOn()); await settle(); expect(ring("set")).toHaveLength(sets); expect(localStorage.getItem(RING + ADA)).toBeNull();
    localStorage.setItem(RING + ADA, "on"); act(() => { keepPhone(ADA); }); look("hidden"); look("visible"); await settle(); expect(steps).toHaveLength(1);
  });
  it("signed out and in again: silent, not back with the task's name", async () => {
    person({ on: true, details: false }); localStorage.setItem(RING + ADA, "on"); await started(); expect(steps?.[0].body).toBe("");
    await act(async () => { await leavePhone(); }); person({ on: false }); act(() => { keepPhone(ADA); }); look("hidden"); look("visible"); await settle(); expect(steps).toBeNull();
  });
  it("switched off without a connection, it doesn't come back", async () => {
    await started(); act(() => { keepPhone(ADA); }); await settle(); await act(async () => { await phonePush.disable(); }); await settle(); expect(steps).toBeNull();
    look("hidden"); look("visible"); await settle(); expect(steps).toBeNull();
  });
  it("the website has none of this", async () => {
    delete (window as { Capacitor?: unknown }).Capacitor; const { result: r } = await started(25, true);
    act(() => { vi.advanceTimersByTime(25 * MIN + 100); }); await settle();
    expect(calls).toEqual([]); expect(shakes()).toBe(0); expect(say).not.toHaveBeenCalled(); expect(r.current.ring.silent).toBe(false); expect(r.current.focus.notice?.kind).toBe("goal");
  });
});

describe("what an iPhone shows on its Lock Screen while it lasts", () => {
  /** the last thing the phone was told */
  const card = () => calls.filter(([p]) => p === "Ring").pop()?.[2].card, kept = async (o: Record<string, unknown>) => { person(o); act(() => { window.dispatchEvent(new Event(PHONE_KEPT)); }); await settle(); };
  it("the task, how long it is and when it's over; paused, what's left of it; and nothing once it's stopped or done", async () => {
    const { result: r } = await started(25); expect(card()).toEqual({ title: TASK, onBreak: false, length: 25 * MIN, until: T0 + 25 * MIN });
    const told = calls.length; act(() => { vi.advanceTimersByTime(5 * MIN); }); await settle(); expect(calls).toHaveLength(told);
    act(() => r.current.focus.setRunning(false)); await settle(); expect(ring("clear").pop()?.[2].card).toEqual(card()); expect(card()).toEqual({ title: TASK, onBreak: false, length: 25 * MIN, left: 20 * MIN });
    act(() => r.current.focus.setTargetMin(50)); await settle(); expect(card()).toEqual({ title: TASK, onBreak: false, length: 50 * MIN, left: 45 * MIN });
    act(() => r.current.focus.setRunning(true)); await settle(); expect(card()).toEqual({ title: TASK, onBreak: false, length: 50 * MIN, until: T0 + 50 * MIN });
    act(() => { vi.advanceTimersByTime(45 * MIN + 100); }); await settle(); expect(r.current.focus.running).toBe(false); expect(card()).toBeUndefined();
    act(() => r.current.focus.setRunning(true)); await settle(); expect(card()).toBeDefined(); act(() => r.current.focus.reset()); await settle(); expect(card()).toBeUndefined();
  });
  it("a Pomodoro has its break with it, as nobody wakes the page for that; in the break it's only the break", async () => {
    const h = here(true); act(() => h.result.current.focus.setPomodoro(true)); act(() => h.result.current.focus.setRunning(true)); await settle(); const end = T0 + WORK_DEFAULT * MIN, then = end + BREAK_MIN * MIN;
    expect(card()).toEqual({ title: TASK, onBreak: false, length: WORK_DEFAULT * MIN, until: end, then });
    act(() => { vi.advanceTimersByTime(WORK_DEFAULT * MIN + 100); }); await settle(); expect(card()).toEqual({ title: TASK, onBreak: true, length: BREAK_MIN * MIN, until: then });
  });
  it("no name when names are off, running or paused, also when that's chosen in the breath before they left", async () => {
    const { result: r } = await started(25); await kept({ details: false }); expect(card()).toMatchObject({ title: "", until: T0 + 25 * MIN });
    await kept({}); asleep(5 * MIN); act(() => r.current.focus.setRunning(false)); await settle(); expect(card()).toMatchObject({ title: TASK, left: 20 * MIN });
    look("hidden"); await kept({ details: false }); expect(card()).toMatchObject({ title: "", left: 20 * MIN });
  });
  it("nothing without a yes to notices, nor for somebody who signs out, running or paused", async () => {
    person({ on: false }); const { result: r } = await started(25); expect(card()).toBeUndefined(); asleep(MIN); act(() => r.current.focus.setRunning(false)); await settle(); expect(card()).toBeUndefined();
    localStorage.setItem(RING + ADA, "on"); look("hidden"); look("visible"); await settle(); expect(card()).toMatchObject({ left: 24 * MIN });
    look("hidden"); await kept({ on: false }); expect(card()).toMatchObject({ left: 24 * MIN }); localStorage.removeItem(RING + ADA); await kept({ on: false }); expect(card()).toBeUndefined(); look("visible");
    localStorage.setItem(RING + ADA, "on"); await kept({ on: false }); expect(card()).toBeDefined(); await act(async () => { await leavePhone(); }); expect(card()).toBeUndefined();
    localStorage.setItem(RING + ADA, "on"); look("hidden"); look("visible"); await settle(); expect(card()).toBeUndefined();
  });
});

describe("its end is said once, and counted once", () => {
  it("in front: by the page, at once, and not again", async () => {
    const { result: r } = await started();
    act(() => { vi.advanceTimersByTime(25 * MIN + 100); }); await settle();
    expect(say.mock.calls).toEqual([["Focus time is over"]]); expect(shakes()).toBe(1); expect(r.current.focus.focusMinToday).toBe(25);
    look("hidden"); look("visible"); await settle(); expect(say).toHaveBeenCalledTimes(1);
  });
  it("with the focus page open the page shows it, without words over it", async () => {
    await started(25, true); act(() => { vi.advanceTimersByTime(25 * MIN + 100); }); await settle(); expect(say).not.toHaveBeenCalled(); expect(shakes()).toBe(1);
  });
  it("out of sight: the phone said it, so the page only shows it as done", async () => {
    document.title = "Today"; const { result: r } = await started(); look("hidden"); asleep(27 * MIN); said = T0 + 25 * MIN; look("visible"); await settle();
    expect(say).not.toHaveBeenCalled(); expect(shakes()).toBe(0); expect(document.title).toBe("Today"); expect(r.current.focus.notice).toMatchObject({ kind: "goal", min: 25, ended: T0 + 25 * MIN }); expect(r.current.focus.focusMinToday).toBe(25); expect(steps).toBeNull();
  });
  it("out of sight, and the phone is still late with it: the page says it, and takes the phone's back", async () => {
    await started(); look("hidden"); asleep(26 * MIN); look("visible"); await settle(); expect(say).toHaveBeenCalledTimes(1); expect(steps).toBeNull();
  });
  it("a page that still runs out of sight counts it, and leaves the phone alone: it may be about to say it", async () => {
    const { result: r } = await started(); look("hidden"); const before = calls.length;
    act(() => { vi.advanceTimersByTime(26 * MIN); }); await settle();
    expect(r.current.focus.focusMinToday).toBe(25); expect(calls.length).toBe(before); expect(steps).not.toBeNull(); expect(say).not.toHaveBeenCalled();
  });
  it("the phone shut Kanbo in between: opened again it's finished, with its minutes, once; and quiet when it's long ago", async () => {
    const first = await started(); first.unmount(); asleep(65 * MIN); said = T0 + 25 * MIN;
    const again = here(true); await settle();
    expect(again.result.current.focus).toMatchObject({ running: false, seconds: 0, focusMinToday: 25, notice: { kind: "goal", min: 25 } }); expect(say).not.toHaveBeenCalled();
    again.unmount(); const third = here(); await settle(); expect(third.result.current.focus.focusMinToday).toBe(25); expect(third.result.current.focus.notice).toBeNull();
    expect(JSON.parse(localStorage.getItem(focusKeys(ADA).stat)!)).toMatchObject({ min: 25 });
  });
  it("…nor is anything said late when the phone never said it", async () => { const h = await started(); h.unmount(); asleep(65 * MIN); here(); await settle(); expect(say).not.toHaveBeenCalled(); expect(shakes()).toBe(0); });
  it("an app from before this: the page says it when somebody is back, as it did", async () => {
    old = true; const { result: r } = await started(25, true); expect(r.current.ring.silent).toBe(false); look("hidden"); asleep(26 * MIN); look("visible"); await settle(); expect(shakes()).toBe(1);
  });
});

describe("a phone that stays silent", () => {
  it("nobody is asked by itself; the focus page says so once, and a press there asks", async () => {
    allowed = "ask"; person({ on: false }); const h = await started(25, true);
    expect(ring("set")).toEqual([]); expect(calls.some(([, m, o]) => m === "notices" && o.ask)).toBe(false); expect(h.result.current.ring.silent).toBe(true);
    h.rerender({ open: false, title: TASK }); await settle(); h.rerender({ open: true, title: TASK }); await settle(); expect(h.result.current.ring.silent).toBe(false);
    localStorage.removeItem("kanbo-ring-seen:" + ADA); h.rerender({ open: false, title: TASK }); await settle(); h.rerender({ open: true, title: TASK }); await settle(); expect(h.result.current.ring.silent).toBe(true);
    act(() => h.result.current.ring.switchOn()); await settle();
    expect(calls.filter(([, m, o]) => m === "notices" && o.ask)).toHaveLength(1); expect(steps).toHaveLength(1); expect(h.result.current.ring.silent).toBe(false);
  });
  it("after a no, the phone's own settings open; allowed there, it's on as they come back", async () => {
    allowed = "off"; person({ on: false }); const h = await started(25, true); act(() => h.result.current.ring.switchOn()); await settle();
    expect(calls.some(([, m]) => m === "noticeSettings")).toBe(true); expect(calls.some(([, m, o]) => m === "notices" && o.ask)).toBe(false); expect(steps).toBeNull();
    look("hidden"); allowed = "on"; look("visible"); await settle(); expect(steps).toHaveLength(1); expect(h.result.current.ring.silent).toBe(false);
  });
  it("allowed by the phone but off in Kanbo is off; switching Kanbo's notices off takes this one along", async () => {
    person({ on: false }); await started(); expect(steps).toBeNull();
    localStorage.setItem(RING + ADA, "on"); look("hidden"); look("visible"); await settle(); expect(steps).toHaveLength(1);
    await act(async () => { await phonePush.disable(); }); expect(steps).toBeNull();
  });
});
