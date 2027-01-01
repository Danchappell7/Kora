/* The app out of sight: what's half done is put aside, and there again when the phone had closed the app. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { open } from "./backCloses";
import { askedFor, backDown, backFromAway, busyHere, dropKept, forgetLastHere, halfWritten, holdPlace, keepWhileAway, longAway, useLastHere, visits } from "./whileAway";

const AWAY = "kanbo-app-away", HOUR = 3_600_000, DAY = 24 * HOUR;
let state: DocumentVisibilityState = "visible";
const see = (s: DocumentVisibilityState) => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
/** The phone closed the app, and somebody opens it again: the "tab" is a new one, at the front. */
const again = (path = "/") => { state = "visible"; sessionStorage.clear(); window.history.replaceState(null, "", path); backFromAway(); };
const here = () => window.location.pathname + window.location.search;

let first = true; const today = vi.fn();
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); state = "visible"; vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  if (first) { keepWhileAway(today); first = false; }
  today.mockClear(); document.body.innerHTML = ""; vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 30, 10) });
  window.history.replaceState(null, "", "/"); backFromAway(); window.history.replaceState(null, "", "/tasks?task=t-1");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the app out of sight", () => {
  it("closed by the phone meanwhile: the words are there again, and the page", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "They open in"); see("hidden");
    expect(localStorage.getItem(AWAY)).toContain("They open in");
    again();
    expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBe("They open in"); expect(here()).toBe("/tasks?task=t-1"); expect(localStorage.getItem(AWAY)).toBeNull();
  });
  it("hears of it last: what's saved as the page hides is in it", () => {
    const save = () => sessionStorage.setItem("kanbo-unsaved:u1:t-1:title", "Call the printer"); document.addEventListener("visibilitychange", save); see("hidden"); document.removeEventListener("visibilitychange", save);
    again(); expect(sessionStorage.getItem("kanbo-unsaved:u1:t-1:title")).toBe("Call the printer");
  });
  it("back in sight there's no copy, so what a sign-out clears stays cleared", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "Secret"); see("hidden"); see("visible"); expect(localStorage.getItem(AWAY)).toBeNull();
    again(); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBeNull(); expect(here()).toBe("/");
  });
  it("signed out while it's out of sight: nothing of theirs is there for whoever opens it next", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "Secret"); sessionStorage.setItem("kanbo-claim", "{}"); see("hidden"); expect(localStorage.getItem(AWAY)).toContain("Secret");
    forgetLastHere(); expect(localStorage.getItem(AWAY)).toBeNull();
    again(); expect([sessionStorage.getItem("kanbo-draft:u1:t-1"), sessionStorage.getItem("kanbo-claim"), here()]).toEqual([null, null, "/"]);
  });
  it("what's over and done with doesn't come back with the rest", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "They open in"); sessionStorage.setItem("kanbo-claim", "{}"); dropKept("kanbo-claim");
    expect(localStorage.getItem(AWAY)).toBeNull();                                                 // (in sight there's no copy, and none is made)
    see("hidden"); dropKept("kanbo-claim"); dropKept("nothing");
    again(); expect([sessionStorage.getItem("kanbo-draft:u1:t-1"), sessionStorage.getItem("kanbo-claim"), here()]).toEqual(["They open in", null, "/tasks?task=t-1"]);
  });
  it("a page loaded afresh in an app that never closed stays where it was sent", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "Old"); see("hidden"); sessionStorage.removeItem("kanbo-draft:u1:t-1"); window.history.replaceState(null, "", "/"); backFromAway();
    expect(here()).toBe("/"); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBeNull();
  });
  it("after three hours it's where it was; after five at the front, with the words. After more than a week it starts as new", () => {
    const now = Date.now(); sessionStorage.setItem("kanbo-draft:u1:t-1", "Still here"); see("hidden"); const copy = localStorage.getItem(AWAY)!;
    vi.setSystemTime(now + 3 * HOUR); again(); expect(here()).toBe("/tasks?task=t-1");
    localStorage.setItem(AWAY, copy); vi.setSystemTime(now + 5 * HOUR); again(); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBe("Still here"); expect(here()).toBe("/");
    localStorage.setItem(AWAY, copy); vi.setSystemTime(now + 8 * 86_400_000); again(); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBeNull();
  });
  it("opened by a link it goes where the link goes. And a sign-in that was half done isn't kept", () => {
    sessionStorage.setItem("kanbo-slack-link", "abc"); sessionStorage.setItem("kanbo-draft:u1:t-1", "Words"); see("hidden"); expect(localStorage.getItem(AWAY)).not.toContain("abc");
    again("/crm/o/companies"); expect(here()).toBe("/crm/o/companies"); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBe("Words");
  });
  it("a copy that can't be read, or that points elsewhere, does nothing", () => {
    localStorage.setItem(AWAY, "{"); again(); expect(here()).toBe("/");
    localStorage.setItem(AWAY, JSON.stringify({ at: Date.now(), path: "//evil.example/x", kept: {} })); again(); expect(here()).toBe("/");
  });
});

describe("coming back to an app the phone hadn't closed", () => {
  /** Out of sight now, and seen again so much later. */
  const away = (ms: number, before = () => {}) => { see("hidden"); vi.setSystemTime(Date.now() + ms); before(); see("visible"); };

  it("within four hours on the same day nothing moves; after more, or on another day, it's Today", () => {
    away(4 * HOUR); expect(today).not.toHaveBeenCalled();
    away(4 * HOUR + 60_000); expect(today).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(2026, 11, 30, 23, 50)); away(20 * 60_000); expect(today).toHaveBeenCalledTimes(2);
    expect(longAway(new Date(2026, 11, 30, 9).getTime(), new Date(2026, 11, 30, 13).getTime())).toBe(false);
  });
  it("never in the middle of something: a window, half a sentence, a call about to be logged, something not saved", () => {
    const one = { close: () => {} }; open.push(one); away(DAY); expect(today).not.toHaveBeenCalled(); open.splice(open.indexOf(one), 1);
    const menu = { close: () => {}, menu: true }; open.push(menu); expect(busyHere()).toBe(false); open.splice(open.indexOf(menu), 1);

    document.body.innerHTML = '<textarea aria-label="Comment">I think we</textarea><input>'; expect(busyHere()).toBe(true); away(DAY); expect(today).not.toHaveBeenCalled();
    document.querySelector("textarea")!.value = " "; const field = document.querySelector("input")!; field.value = "Call Sa"; expect(halfWritten()).toBe(false);
    field.focus(); expect(halfWritten()).toBe(true); away(DAY); expect(today).not.toHaveBeenCalled(); field.blur(); document.body.innerHTML = "";

    const stop = holdPlace(() => true); away(DAY); expect(today).not.toHaveBeenCalled(); stop();
    const unsaved = (e: Event) => e.preventDefault(); window.addEventListener("beforeunload", unsaved); away(DAY); expect(today).not.toHaveBeenCalled(); window.removeEventListener("beforeunload", unsaved);

    away(DAY); expect(today).toHaveBeenCalledTimes(1);
  });
  it("a notice pressed meanwhile is where they're going", () => {
    away(DAY, askedFor); expect(today).not.toHaveBeenCalled();
    away(DAY); expect(today).toHaveBeenCalledTimes(1);   // (that was then)
  });
  it("a page the phone loaded afresh behind their back still counts from when they left", () => {
    see("hidden"); backFromAway(); expect(localStorage.getItem(AWAY)).not.toBeNull();
    vi.setSystemTime(Date.now() + DAY); see("visible"); expect(today).toHaveBeenCalledTimes(1);
  });
  it("one loaded afresh as they come back opens at the front, unless it was sent somewhere", () => {
    see("hidden"); const copy = localStorage.getItem(AWAY)!; vi.setSystemTime(Date.now() + DAY); state = "visible";
    window.history.replaceState(null, "", "/?calendar=done"); backFromAway(); expect(here()).toBe("/?calendar=done");
    localStorage.setItem(AWAY, copy); window.history.replaceState(null, "", "/tasks?task=t-1"); backFromAway(); expect(here()).toBe("/");
  });
});

describe("closed by the phone", () => {
  it("in the middle of a sentence: back where it was written, the next day too", () => {
    document.body.innerHTML = "<textarea>They open in</textarea>"; sessionStorage.setItem("kanbo-draft:u1:t-1", "They open in"); see("hidden"); document.body.innerHTML = "";
    vi.setSystemTime(Date.now() + DAY); again(); expect(here()).toBe("/tasks?task=t-1");
  });
  it("with a window open, or something that isn't saved: back on that page too, however long it was", () => {
    const one = { close: () => {} }; window.history.replaceState(null, "", "/crm/o/companies/r1/notes"); open.push(one); see("hidden"); open.splice(open.indexOf(one), 1);
    vi.setSystemTime(Date.now() + DAY); again(); expect(here()).toBe("/crm/o/companies/r1/notes");
    const unsaved = (e: Event) => e.preventDefault(); window.addEventListener("beforeunload", unsaved); see("hidden"); window.removeEventListener("beforeunload", unsaved);
    vi.setSystemTime(Date.now() + DAY); again(); expect(here()).toBe("/crm/o/companies/r1/notes");
    see("hidden"); vi.setSystemTime(Date.now() + DAY); again(); expect(here()).toBe("/");
  });
  it("…and where it's the part below the bars that scrolls, as far down that", () => {
    document.body.innerHTML = '<div id="app"><main id="main"></main></div>'; document.getElementById("main")!.scrollTop = 480; see("hidden"); again();
    expect((window.history.state as { kScroll?: number }).kScroll).toBe(480);
  });
  it("as far down the page as they were, once there's enough of it; a touch leaves it to them", async () => {
    document.body.innerHTML = '<div id="app"><main id="main"></main></div>'; const page = document.getElementById("app")!; page.scrollTop = 640; see("hidden"); again();
    expect((window.history.state as { kScroll?: number }).kScroll).toBe(640);
    const el = document.createElement("div"); backDown(el); await vi.waitFor(() => expect(el.scrollTop).toBe(640));
    let tries = 0; const short = { get scrollTop() { return 100; }, set scrollTop(_: number) { tries++; } } as unknown as HTMLElement;
    backDown(short); await vi.waitFor(() => expect(tries).toBeGreaterThan(1));
    window.dispatchEvent(new Event("pointerdown")); const then = tries; await new Promise((r) => setTimeout(r, 200)); expect(tries).toBe(then);
  });
});

it("a visit is over after half an hour, not after a look at something else; who was here last goes with a sign-out", () => {
  expect(visits()).toBe(1); see("hidden"); vi.setSystemTime(Date.now() + 10 * 60_000); see("visible"); expect(visits()).toBe(1);
  see("hidden"); vi.setSystemTime(Date.now() + 40 * 60_000); see("visible"); expect(visits()).toBe(2); expect(sessionStorage.getItem("kanbo-app-since")).toBeNull();
  const left = Date.now(); see("hidden"); vi.setSystemTime(left + DAY); see("visible"); expect(visits()).toBe(3); expect(sessionStorage.getItem("kanbo-app-since")).toBe(String(left));
  const { result } = renderHook(useLastHere); expect(result.current).toBe(left);
  act(forgetLastHere); expect(result.current).toBeNull(); expect(sessionStorage.getItem("kanbo-app-since")).toBeNull();
});
