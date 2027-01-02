import { afterEach, describe, expect, it } from "vitest";
import { rememberSettingsLink, takeEventLink, takeNewWorkspaceLink, takeSettingsLink } from "./settingsLink";

const at = (path: string) => window.history.replaceState(null, "", path);
afterEach(() => { at("/"); sessionStorage.clear(); });

describe("takeSettingsLink", () => {
  it("gives the section once, and leaves the rest of the address alone", () => {
    at("/today?settings=notifications&task=t1#x");
    expect(takeSettingsLink()).toEqual({ section: "notifications", workspace: null });
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/today?task=t1#x");
    expect(takeSettingsLink()).toBeNull();
  });
  it("opens nothing for a section that isn't one, and still tidies the address", () => {
    at("/today?settings=constructor");
    expect(takeSettingsLink()).toBeNull();
    expect(window.location.search).toBe("");
    at("/today");
    expect(takeSettingsLink()).toBeNull();
  });
});

describe("the word before a meeting, pressed", () => {
  it("names the event and its day, once, and the address is the Calendar's again", () => {
    at("/calendar?event=google%3Ac1%3Ae1&day=2027-01-05"); expect(takeEventLink()).toEqual({ event: "google:c1:e1", day: "2027-01-05" }); expect(window.location.pathname + window.location.search).toBe("/calendar"); expect(takeEventLink()).toBeNull();
  });
  it("a day that isn't one is left out; on another page it's nobody's", () => {
    at("/calendar?event=e1&day=tomorrow"); expect(takeEventLink()).toEqual({ event: "e1", day: null }); expect(window.location.search).toBe("");
    at("/today?event=e1"); expect(takeEventLink()).toBeNull(); expect(window.location.search).toBe("?event=e1");
  });
});

describe("the link in the email about a report", () => {
  it("names the section and the workspace, each taken once", () => {
    at("/today?settings=reports&ws=ws-1&task=t1");
    expect(takeSettingsLink()).toEqual({ section: "reports", workspace: "ws-1" });
    expect(window.location.pathname + window.location.search).toBe("/today?task=t1");
    expect(takeSettingsLink()).toBeNull();
    at("/today?settings=reports&ws=");
    expect(takeSettingsLink()).toEqual({ section: "reports", workspace: null });
  });
  it("is still there after signing in with Google, which comes back to the home page; once, and not for long", () => {
    const now = Date.now();
    at("/today?settings=reports&ws=ws-1"); rememberSettingsLink(now);
    at("/?code=abc");
    expect(takeSettingsLink()).toEqual({ section: "reports", workspace: "ws-1" });
    expect(takeSettingsLink()).toBeNull();
    at("/today?settings=reports&ws=ws-1"); rememberSettingsLink(now - 31 * 60_000);
    at("/");
    expect(takeSettingsLink()).toBeNull();
    // an ordinary address keeps nothing, and leaves what's kept
    at("/today?settings=reports&ws=ws-1"); rememberSettingsLink(now); at("/today"); rememberSettingsLink(now);
    expect(takeSettingsLink()).toEqual({ section: "reports", workspace: "ws-1" });
  });
  it("what the address says now goes before what was kept", () => {
    at("/today?settings=reports&ws=ws-1"); rememberSettingsLink();
    at("/today?settings=notifications");
    expect(takeSettingsLink()).toEqual({ section: "notifications", workspace: null });
    expect(takeSettingsLink()).toBeNull();
  });
  it("something else kept under that name isn't a link", () => {
    for (const v of ["{nonsense", "null", '{"settings":"constructor","at":9e15}', '{"settings":7}']) { sessionStorage.setItem("kanbo:settings-link", v); expect(takeSettingsLink(), v).toBeNull(); }
  });
});

describe("takeNewWorkspaceLink", () => {
  it("is asked for once, by name", () => {
    at("/today?workspace=new&task=t1");
    expect(takeNewWorkspaceLink()).toBe(true);
    expect(window.location.pathname + window.location.search).toBe("/today?task=t1");
    expect(takeNewWorkspaceLink()).toBe(false);
    at("/today?workspace=ws-1");
    expect(takeNewWorkspaceLink()).toBe(false);
  });
});
