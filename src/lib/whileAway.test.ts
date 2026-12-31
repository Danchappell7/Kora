/* The app out of sight: what's half done is put aside, and there again when the phone had closed the app. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backFromAway, keepWhileAway } from "./whileAway";

const AWAY = "kanbo-app-away";
let state: DocumentVisibilityState = "visible";
const see = (s: DocumentVisibilityState) => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
/** The phone closed the app, and somebody opens it again: the "tab" is a new one, at the front. */
const again = (path = "/") => { sessionStorage.clear(); window.history.replaceState(null, "", path); backFromAway(); };
const here = () => window.location.pathname + window.location.search;

let first = true;
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); state = "visible"; vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  if (first) { keepWhileAway(); first = false; }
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
  it("a page loaded afresh in an app that never closed stays where it was sent", () => {
    sessionStorage.setItem("kanbo-draft:u1:t-1", "Old"); see("hidden"); sessionStorage.removeItem("kanbo-draft:u1:t-1"); window.history.replaceState(null, "", "/"); backFromAway();
    expect(here()).toBe("/"); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBeNull();
  });
  it("after an hour it opens at the front, with the words. After more than a week it starts as new", () => {
    const now = Date.now(); sessionStorage.setItem("kanbo-draft:u1:t-1", "Still here"); see("hidden"); const copy = localStorage.getItem(AWAY)!;
    vi.useFakeTimers({ toFake: ["Date"], now: now + 3_600_000 }); again(); expect(sessionStorage.getItem("kanbo-draft:u1:t-1")).toBe("Still here"); expect(here()).toBe("/");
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
