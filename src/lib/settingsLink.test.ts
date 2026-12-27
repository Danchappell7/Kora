import { afterEach, describe, expect, it } from "vitest";
import { takeNewWorkspaceLink, takeSettingsLink } from "./settingsLink";

const at = (path: string) => window.history.replaceState(null, "", path);
afterEach(() => at("/"));

describe("takeSettingsLink", () => {
  it("gives the section once, and leaves the rest of the address alone", () => {
    at("/today?settings=notifications&task=t1#x");
    expect(takeSettingsLink()).toBe("notifications");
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
