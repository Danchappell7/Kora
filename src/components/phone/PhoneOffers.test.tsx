/* The card on Today that offers notices, and another day the widget. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushAvailability, Task } from "../../data/types";

const way = vi.hoisted(() => ({ at: "ready" as PushAvailability, on: false, says: { ok: true } as { ok: true } | { ok: false; reason: string; message: string } }));
vi.mock("../../lib/phoneNotices", () => ({ phonePush: { availability: () => way.at, isOnHere: vi.fn(async () => way.on), enable: vi.fn(async () => way.says), openSettings: vi.fn() } }));

import { ToastProvider } from "../Toast";
import { open } from "../../lib/backCloses";
import { phonePush } from "../../lib/phoneNotices";
import { offered } from "../../lib/phoneOffers";
import { backFromAway, keepWhileAway } from "../../lib/whileAway";
import { PhoneOffers, type PhoneOffersProps } from "./PhoneOffers";
import { WidgetSteps } from "./WidgetSteps";

const w = window as { Capacitor?: unknown }, NOTICES = "Know when something needs you", WIDGET = "Put your day on your Home Screen";
const task = (o: Partial<Task> = {}): Task => ({ id: Math.random().toString(36), title: "Call the printer", status: "todo", assigneeId: "me", createdBy: "me", ...o } as Task);
const timed = [task({ dueTime: "15:00" })], three = [task(), task(), task()];
let asked: string[], widgetAsked: boolean, state: DocumentVisibilityState = "visible", first = true;
const on = (kind: "ios" | "android") => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => kind, nativePromise: async (_: string, method: string) => { asked.push(method); return method === "widget" ? { asked: widgetAsked } : {}; } }; };
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const see = (s: DocumentVisibilityState) => act(async () => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
/** Away for so long, and back. */
const away = async (ms: number) => { await see("hidden"); vi.setSystemTime(Date.now() + ms); await see("visible"); };
const answered = vi.fn(), steps = vi.fn();
const page = (o: Partial<PhoneOffersProps> = {}) => <ToastProvider><PhoneOffers me="me" tasks={[]} home={{ add: false, there: false }} widgetAnswered={false} widgetListed={false} online onSteps={steps} onAnswered={answered} {...o} /></ToastProvider>;
const card = () => screen.queryByRole("heading", { level: 2 })?.textContent ?? null;
const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  asked = []; widgetAsked = true; way.at = "ready"; way.on = false; way.says = { ok: true }; answered.mockClear(); steps.mockClear(); vi.mocked(phonePush.enable).mockClear(); vi.mocked(phonePush.openSettings).mockClear(); vi.mocked(phonePush.isOnHere).mockClear();
  localStorage.clear(); sessionStorage.clear(); state = "visible"; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  vi.useFakeTimers({ now: new Date(2027, 0, 5, 9) });
  if (first) { keepWhileAway(() => {}); first = false; }
  on("ios"); backFromAway();
});
afterEach(() => { vi.useRealTimers(); delete w.Capacitor; delete (document as { visibilityState?: unknown }).visibilityState; });

// (the widget is settled here: it would have the next visit to itself)
const rings = { tasks: timed, widgetAnswered: true };
describe("notices", () => {
  it("offered once a task has a time; an iPhone has one button", async () => {
    const { rerender } = render(page({ tasks: [task()] })); await pass(20_000); expect(card()).toBeNull(); expect(phonePush.isOnHere).not.toHaveBeenCalled();
    rerender(page(rings)); await pass(1100); expect(card()).toBe(NOTICES);
    expect(button("Continue")).toBeInTheDocument(); expect(button("Not now")).toBeNull();      // (an iPhone: one button, and no way round the phone's own question)
  });
  it("nothing in the first ten seconds of a visit, nor of the next one", async () => {
    const { unmount } = render(page(rings)); await pass(9000); expect(card()).toBeNull(); await pass(2000); expect(card()).toBe(NOTICES); unmount();
    await away(3_600_000); render(page(rings)); await pass(9000); expect(card()).toBeNull(); await pass(2000); expect(card()).toBe(NOTICES);
  });
  it("waits for a window to close, for a sentence to be finished and for a connection", async () => {
    const win = { close: () => {} }; open.push(win);
    const { rerender } = render(page(rings)); await pass(9000); expect(card()).toBeNull();
    await pass(6000); expect(card()).toBeNull();
    open.splice(0); document.body.insertAdjacentHTML("beforeend", "<textarea>Order m</textarea>"); await pass(3000); expect(card()).toBeNull();
    document.querySelector("textarea")!.remove(); rerender(page({ ...rings, online: false })); await pass(3000); expect(card()).toBeNull();
    rerender(page(rings)); await pass(1100); expect(card()).toBe(NOTICES);
  });
  it("yes switches them on, says so, and is the last of it", async () => {
    render(page(rings)); await pass(12_000); await act(async () => { fireEvent.click(button("Continue")!); });
    expect(phonePush.enable).toHaveBeenCalledTimes(1); expect(screen.getByText("Notifications are on for this phone.")).toBeInTheDocument();
    expect(card()).toBeNull(); expect(answered).toHaveBeenCalledWith("notices");
    await pass(20_000); expect(card()).toBeNull(); await away(26 * 3_600_000); await pass(12_000); expect(card()).toBeNull();
  });
  it("a no to the phone's question, or to ours on Android, is the last of it too", async () => {
    on("android"); render(page(rings)); await pass(12_000); expect(button("Turn on notifications")).toBeInTheDocument();
    fireEvent.click(button("Not now")!); expect(card()).toBeNull(); expect(phonePush.enable).not.toHaveBeenCalled(); expect(answered).toHaveBeenCalledWith("notices");
    localStorage.removeItem("kanbo-offers:me"); way.says = { ok: false, reason: "denied", message: "no" }; on("ios"); await away(3_600_000); await pass(12_000);
    await act(async () => { fireEvent.click(button("Continue")!); }); expect(card()).toBeNull(); await away(3_600_000); await pass(12_000); expect(card()).toBeNull();
  });
  it("switched off in Settings is a no: the card goes, and isn't offered again", async () => {
    const { rerender } = render(page(rings)); await pass(12_000); expect(card()).toBe(NOTICES);
    offered("me", "notices", { visit: 0, answer: "no" }); rerender(page({ ...rings, tasks: [...timed] })); expect(card()).toBeNull(); await away(3_600_000); await pass(12_000); expect(card()).toBeNull();
  });
  it("when it couldn't be done the card says so and stays", async () => {
    way.says = { ok: false, reason: "failed", message: "Kanbo couldn’t be reached." }; render(page(rings)); await pass(12_000);
    await act(async () => { fireEvent.click(button("Continue")!); }); expect(screen.getByRole("alert")).toHaveTextContent("Kanbo couldn’t be reached."); expect(card()).toBe(NOTICES); expect(answered).not.toHaveBeenCalled();
  });
  it("switched off in the phone itself: the way to its settings, and what they did there counts", async () => {
    way.at = "denied"; render(page(rings)); await pass(12_000);
    expect(screen.getByText("Notifications are off for Kanbo. Turn them on in your phone’s settings.")).toBeInTheDocument();
    fireEvent.click(button("Open settings")!); expect(phonePush.openSettings).toHaveBeenCalled(); expect(phonePush.enable).not.toHaveBeenCalled();
    await see("hidden"); await see("visible"); expect(phonePush.enable).toHaveBeenCalledTimes(1); expect(card()).toBeNull(); expect(answered).toHaveBeenCalledWith("notices");
  });
  it("on already, or nothing could bring them yet: no card", async () => {
    way.on = true; const { unmount } = render(page(rings)); await pass(12_000); expect(card()).toBeNull(); unmount();
    localStorage.removeItem("kanbo-offers:me"); way.on = false; way.at = "unconfigured"; render(page(rings)); await pass(60_000); expect(card()).toBeNull();
    expect(phonePush.isOnHere).toHaveBeenCalledTimes(2);       // (asked once each, not every second)
  });
  it("seen and not answered: gone with the next visit. Hardly seen: it comes back", async () => {
    const { unmount } = render(page(rings)); await pass(11_000); expect(card()).toBe(NOTICES); await pass(1000); unmount();
    await away(3_600_000); render(page(rings)); await pass(11_000); expect(card()).toBe(NOTICES); await pass(9000);
    await away(60_000); await pass(1000); expect(card()).toBe(NOTICES);                       // (a look at a message isn't the end of a visit)
    await away(3_600_000); await pass(12_000); expect(card()).toBeNull();
  });
});

describe("the widget", () => {
  it("on the second visit, or with a third task, and never on the visit that offered notices", async () => {
    const { rerender } = render(page({ tasks: [...timed, ...three] })); await pass(12_000); expect(card()).toBe(NOTICES);
    await act(async () => { fireEvent.click(button("Continue")!); }); await pass(30_000); expect(card()).toBeNull();
    await away(3_600_000); await pass(12_000); expect(card()).toBe(WIDGET);
    fireEvent.click(button("Not now")!); expect(answered).toHaveBeenLastCalledWith("widget"); await away(3_600_000); await pass(12_000); expect(card()).toBeNull();
    localStorage.removeItem("kanbo-offers:me"); rerender(page({ tasks: three })); await away(60_000); await pass(12_000); expect(card()).toBe(WIDGET);
  });
  it("an iPhone shows how; Android puts it there, or shows how where it can't", async () => {
    const { unmount } = render(page({ tasks: three })); await pass(12_000); await act(async () => { fireEvent.click(button("Show me how")!); }); expect(steps).toHaveBeenCalledTimes(1); expect(asked).toEqual([]); unmount();
    on("android"); localStorage.removeItem("kanbo-offers:me"); render(page({ tasks: three, home: { add: true, there: false } })); await pass(12_000); await act(async () => { fireEvent.click(button("Add it")!); });
    expect(asked).toEqual(["widget"]); expect(steps).toHaveBeenCalledTimes(1);
  });
  it("not where it is already, was answered on another phone, or is in “Get set up” on the same page", async () => {
    const { rerender } = render(page({ tasks: three, home: { add: true, there: true } })); await pass(12_000); expect(card()).toBeNull();
    rerender(page({ tasks: three, widgetAnswered: true })); await pass(12_000); expect(card()).toBeNull();
    rerender(page({ tasks: three, widgetListed: true })); await pass(12_000); expect(card()).toBeNull();
    rerender(page({ tasks: three, home: null })); await pass(12_000); expect(card()).toBeNull();
    rerender(page({ tasks: three })); await pass(2000); expect(card()).toBe(WIDGET);
  });
  it("the steps are this phone's own", () => {
    const { unmount } = render(<WidgetSteps open onClose={() => {}} />); expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Touch and hold an empty spot on your Home Screen.", "Tap Edit, then Add Widget.", "Search for Kanbo and pick a size."]); unmount();
    on("android"); render(<WidgetSteps open onClose={() => {}} />); expect(screen.getByText("Tap Widgets.")).toBeInTheDocument();
  });
});
