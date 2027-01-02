/* Settings › Notifications › Before a meeting, on the website. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEET } from "../../lib/phoneNotices";
import { __resetSoonForTests, keepSoon, KEPT } from "../../lib/soon";
import { soonLead } from "../../lib/soonClock";
import { PushSettingsPanel } from "./PushSettingsPanel";
import { SoonRow } from "./SoonRow";

let may: NotificationPermission, says: NotificationPermission, asked: number, stop: () => void;
const row = () => screen.queryByLabelText<HTMLSelectElement>("Before a meeting"), choose = async (v: string) => { await act(async () => { fireEvent.change(row()!, { target: { value: v } }); }); };
const has = (yes: boolean | undefined) => localStorage.setItem(KEPT + "ada", JSON.stringify({ at: Date.now(), has: yes, all: [] }));
beforeEach(() => {
  localStorage.clear(); may = "default"; says = "granted"; asked = 0; __resetSoonForTests(); stop = keepSoon("ada"); has(true);
  vi.stubGlobal("Notification", Object.defineProperties(function () { /* */ }, { permission: { get: () => may }, requestPermission: { value: async () => { asked++; may = says; return may; } } }));
});
afterEach(() => { stop(); __resetSoonForTests(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the row", () => {
  it("is there only for somebody with a calendar in Kanbo, and not in the app", () => {
    for (const no of [false, undefined]) { has(no); const { unmount } = render(<SoonRow />); expect(row()).toBeNull(); unmount(); }
    has(true); (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true }; const { unmount } = render(<SoonRow />); expect(row()).toBeNull(); unmount(); delete (window as { Capacitor?: unknown }).Capacitor;
    render(<SoonRow />); expect([...row()!.options].map((o) => o.text)).toEqual(["None", "1 minute", "5 minutes", "10 minutes", "15 minutes"]);
  });
  it("five minutes until they choose, and nobody is asked by looking", () => { render(<SoonRow />); expect(row()!.value).toBe("5"); expect(asked).toBe(0); expect(localStorage.getItem(MEET + "ada")).toBeNull(); expect(screen.getByText(/only shown while Kanbo is in front/)).toBeInTheDocument(); });
  it("choosing a time asks the browser, once; it's kept for this account", async () => {
    render(<SoonRow />); await choose("10"); expect(asked).toBe(1); expect(soonLead("ada")).toBe(10); expect(soonLead("leo")).toBe(5); await waitFor(() => expect(screen.getByText(/and as a notification when you're somewhere else/)).toBeInTheDocument()); await choose("15"); expect(asked).toBe(1);
  });
  it("None asks for nothing", async () => { render(<SoonRow />); await choose("0"); expect(asked).toBe(0); expect(soonLead("ada")).toBe(0); expect(screen.queryByRole("button")).toBeNull(); });
  it("refused: it says it's only shown while Kanbo is in front, and how to allow it; the time counts all the same", async () => {
    says = "denied"; render(<SoonRow />); await choose("10"); await waitFor(() => expect(screen.getByText(/only shown while Kanbo is in front.*blocked.*Allow them in the site settings/)).toBeInTheDocument()); expect(row()!.value).toBe("10"); expect(screen.queryByRole("button")).toBeNull();
  });
  it("who wants the five minutes that are there already has a button for the question; put away, it can be asked again", async () => { says = "default"; render(<SoonRow />); const b = screen.getByRole("button", { name: "Allow notifications" }); await act(async () => { fireEvent.click(b); }); expect(asked).toBe(1); says = "granted"; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Allow notifications" })); }); expect(screen.queryByRole("button")).toBeNull(); });
  it("allowed in this browser, but not asked for by them: it's shown in Kanbo only and says so, and one press changes that", async () => {
    may = "granted"; render(<SoonRow />); expect(screen.getByText("It's only shown while Kanbo is in front.")).toBeInTheDocument(); const b = screen.getByRole("button", { name: "Turn on" }); b.focus();
    await act(async () => { fireEvent.click(b); }); expect(asked).toBe(0); expect(screen.getByText(/also in quiet hours: in a corner of the page, and as a notification when you're somewhere else/)).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull();
    expect(row()!.value).toBe("5"); expect(JSON.parse(localStorage.getItem(MEET + "ada")!)).toEqual({ min: 5, own: true }); expect(document.activeElement).toBe(row());
  });
  it("who has Kanbo's notifications on here has them for this too, with nothing to press", () => { may = "granted"; localStorage.setItem("kanbo-push-owner", "ada"); render(<SoonRow />); expect(screen.getByText(/and as a notification when you're somewhere else/)).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull(); });
  it("stands in Settings where push isn't set up too, and once", async () => { render(<PushSettingsPanel notifyPrefs={{}} />); await waitFor(() => expect(screen.getAllByLabelText("Before a meeting")).toHaveLength(1)); });
});
