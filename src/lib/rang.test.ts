/* Somebody was rung from the CRM: what's remembered, for how long, and when nothing is asked. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCrmData } from "./crmLocal";
import { backFromCall, callToAsk, forgetCall, hearCalls, holdCall, noteCall, onRang } from "./rang";
import { backFromAway, keepWhileAway } from "./whileAway";

let state: DocumentVisibilityState = "visible";
const see = (s: DocumentVisibilityState) => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
const wait = (s: number) => vi.setSystemTime(Date.now() + s * 1000);
/** out of Kanbo for so many seconds, `after` the press */
const away = (s: number, after = 3) => { wait(after); see("hidden"); wait(s); see("visible"); };
const asked = (ws = "ws-1") => callToAsk(ws);

let first = true, elsewhere = 0;
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); state = "visible"; vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-04T10:00:00Z") });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  window.history.replaceState(null, "", "/"); backFromAway();
  if (first) { keepWhileAway(() => { elsewhere++; }); hearCalls(); first = false; }
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("back from a call", () => {
  it("asks how it went, with who, when and about how long", () => {
    const told = vi.fn(), stop = onRang(told), at = Date.now();
    noteCall("ws-1", "r-1", "Ana"); expect(asked()).toBeNull();
    away(6 * 60 + 10);
    expect(told).toHaveBeenCalledTimes(1); expect(asked()).toEqual({ id: "r-1", name: "Ana", at, minutes: 6 });
    // there until it's answered, and as it was, though they glance at something else meanwhile
    wait(5); see("hidden"); wait(9); see("visible"); expect(told).toHaveBeenCalledTimes(1); expect(asked()).toEqual({ id: "r-1", name: "Ana", at, minutes: 6 });
    forgetCall(at); expect(asked()).toBeNull(); stop();
  });
  it("a look at their notes as it rang, and straight back to it: the call lasted until they were back from that", () => {
    const told = vi.fn(), stop = onRang(told);
    noteCall("ws-1", "r-1", "Ana"); away(20); expect(asked()).toMatchObject({ minutes: 1 });
    away(25 * 60, 20); expect(told).toHaveBeenCalledTimes(2); expect(asked()).toMatchObject({ minutes: 26 });
    // …and that was it: what comes after is something else
    away(4 * 60); expect(asked()).toMatchObject({ minutes: 26 }); stop();
    // (also when the phone shut Kanbo the second time)
    noteCall("ws-1", "r-1", "Ana"); away(20); wait(3); see("hidden"); wait(4 * 60); sessionStorage.clear(); state = "visible"; backFromAway(); backFromCall(); expect(asked()).toMatchObject({ minutes: 4 });
  });
  it("any other time out of sight isn't the call: they'd rung for longer, or stayed a while, or begun to answer", () => {
    noteCall("ws-1", "r-1", "Ana"); away(4 * 60); away(45 * 60); expect(asked()).toMatchObject({ minutes: 4 });
    noteCall("ws-1", "r-1", "Ana"); away(61); away(600, 2); expect(asked()).toMatchObject({ minutes: 1 });
    noteCall("ws-1", "r-1", "Ana"); away(40); away(600, 31); expect(asked()).toMatchObject({ minutes: 1 });
    noteCall("ws-1", "r-1", "Ana"); away(40); holdCall(Date.now() - 1); holdCall(asked()!.at); away(600, 5); expect(asked()).toMatchObject({ minutes: 1 });
    noteCall("ws-1", "r-1", "Ana"); away(40); holdCall(asked()!.at); see("hidden"); wait(600); sessionStorage.clear(); state = "visible"; backFromAway(); backFromCall(); expect(asked()).toMatchObject({ minutes: 1 });
  });
  it("answered out of sight, just before the phone shuts Kanbo: what's put aside doesn't ask again", () => {
    noteCall("ws-1", "r-1", "Ana"); const at = Date.now(); away(60);
    sessionStorage.setItem("kanbo-draft", "x"); see("hidden"); forgetCall(at - 1); forgetCall(at);
    sessionStorage.clear(); wait(60); state = "visible"; backFromAway(); backFromCall(); expect(asked()).toBeNull(); expect(sessionStorage.getItem("kanbo-draft")).toBe("x");
    // (another one made since is asked about all the same)
    noteCall("ws-1", "r-2", "Tom"); wait(3); see("hidden"); forgetCall(at); wait(60); sessionStorage.clear(); state = "visible"; backFromAway(); backFromCall(); expect(asked()).toMatchObject({ name: "Tom" });
  });
  it("ten seconds to three hours: less wasn't a call, more is too long ago", () => {
    for (const [s, minutes] of [[9, 0], [11, 1], [89, 1], [91, 2], [3 * 3600 - 60, 179], [3 * 3600 + 60, 0]]) { noteCall("ws-1", "r-1", "Ana"); away(s); expect([s, asked()?.minutes ?? 0]).toEqual([s, minutes]); }
  });
  it("the phone's own question was answered with no: whatever they leave for later isn't the call", () => {
    noteCall("ws-1", "r-1", "Ana"); expect(asked()).toBeNull();
    away(300, 12); expect(asked()).toBeNull();
    noteCall("ws-1", "r-1", "Ana"); away(300, 8); expect(asked()).not.toBeNull();
  });
  it("nobody asks after three hours, or in another workspace", () => {
    noteCall("ws-1", "r-1", "Ana"); away(60); expect(asked("ws-2")).toBeNull(); expect(asked("ws-1")).toBeNull();
    noteCall("ws-1", "r-1", "Ana"); away(60); wait(3 * 3600); expect(asked()).toBeNull();
  });
  it("the one rung last counts, and an answer about the one before doesn't forget it", () => {
    noteCall("ws-1", "r-1", "Ana"); const one = Date.now(); away(60);
    noteCall("ws-1", "r-2", "Tom"); forgetCall(one); away(60);
    expect(asked()).toMatchObject({ id: "r-2", name: "Tom" });
  });
  it("the phone shut Kanbo meanwhile: it asks all the same, on the page they rang from, also after a long call", () => {
    window.history.replaceState(null, "", "/crm/o/people/r-1"); noteCall("ws-1", "r-1", "Ana"); wait(3); see("hidden"); wait(50 * 60);
    sessionStorage.clear(); state = "visible"; window.history.replaceState(null, "", "/"); backFromAway(); hearCalls();
    expect(window.location.pathname).toBe("/crm/o/people/r-1"); expect(asked()).toMatchObject({ name: "Ana", minutes: 50 });
  });
  it("past midnight, and hours long: nobody is moved to Today while the call waits to be logged, and without a call they are", () => {
    const evening = new Date(2027, 0, 4, 23, 50).getTime();
    for (const [rang, s, moved] of [[true, 20 * 60, 0], [false, 20 * 60, 1], [true, 2.5 * 3600, 0], [false, 60, 0]] as const) {
      vi.setSystemTime(evening); sessionStorage.clear(); elsewhere = 0; if (rang) noteCall("ws-1", "r-1", "Ana");
      away(s); expect([rang, s, elsewhere]).toEqual([rang, s, moved]); if (rang) expect(asked()).toMatchObject({ name: "Ana" });
    }
  });
  it("signing out forgets it", () => { noteCall("ws-1", "r-1", "Ana"); away(60); clearCrmData(); expect(asked()).toBeNull(); });
  it("what can't be read is nothing", () => { for (const x of ["{", "null", "[]", '{"id":1}']) { sessionStorage.setItem("kanbo-crm-rang", x); see("hidden"); see("visible"); expect(asked()).toBeNull(); } });
});
