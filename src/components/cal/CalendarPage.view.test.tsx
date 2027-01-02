/* Another way of showing the calendar: which day it goes by then. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T09:00:00Z") }); });   // (a Saturday)
import { ToastProvider } from "../Toast";
import { DEFAULTS, keepAnchor, prefsKey } from "../../lib/cal/prefs";
import { screenOf } from "../../test/screen";
import { CalendarPage } from "./CalendarPage";

const TODAY = "2027-01-02", LAST = "2026-12-31";
let back = () => {};
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); back(); back = () => {}; });
const page = async (o: { from: string; days?: number; view?: string; width?: number }) => {
  back = screenOf(o.width ?? 1280).back; localStorage.setItem(prefsKey("u1"), JSON.stringify({ ...DEFAULTS, view: o.view ?? "days", days: o.days ?? 7 })); keepAnchor(o.from, TODAY);
  const p = { onPatchTask: vi.fn(), onCreateTask: vi.fn(), onToggleTask: vi.fn(), onOpenTask: vi.fn(), onOpenSettings: vi.fn(), onScope: vi.fn() };
  render(<ToastProvider><CalendarPage tasks={[]} projects={[]} people={[]} me="u1" connections={[]} scope="mine" readOnly={false} {...p} /></ToastProvider>); await act(async () => undefined);
};
const heading = () => document.querySelector(".kcal h2")!.textContent, press = (name: string | RegExp, role = "button") => act(async () => { fireEvent.click(screen.getByRole(role, { name })); });
/** the days there are hours for */
const days = () => [...document.querySelectorAll(".kcg-day[aria-label]")].map((d) => d.getAttribute("aria-label")!.split(" ").slice(1, 3).join(" "));
const view = async (name: string) => { await press(/^Shown/); await act(async () => { fireEvent.click([...document.querySelectorAll<HTMLElement>("[role=menuitemradio], [role=menuitem], [role=option], .kcp-pick button, button")].filter((b) => b.textContent === name).pop()!); }); };
const chosen = () => document.querySelector('.kmg-dotday[aria-pressed="true"]')?.getAttribute("aria-label")?.split(":")[0];

describe("today, when it's on the screen, stays there", () => {
  it("on a phone, three days that end with it: the month is this one, with today chosen", async () => {
    await page({ from: LAST, days: 3, width: 390 }); expect(days()).toEqual(["31 December", "1 January", "2 January"]);
    await view("Month"); expect([heading(), chosen()]).toEqual(["January", "Saturday 2 January, today"]);
  });
  it("a list of them begins with it, and one day is that day", async () => {
    await page({ from: LAST, days: 3, width: 390 }); await view("List"); expect(heading()).toBe("January");
    cleanup(); back(); await page({ from: LAST, days: 3, width: 390 }); await view("Day"); expect(days()).toEqual(["2 January"]);
  });
  it("on a computer too, by the menu and by the keys; and more days than before begin where they began", async () => {
    await page({ from: LAST, days: 3 }); await act(async () => { fireEvent.keyDown(document.body, { key: "m" }); }); expect(heading()).toBe("January 2027");
    cleanup(); back(); await page({ from: LAST, days: 3 }); await act(async () => { fireEvent.keyDown(document.body, { key: "4" }); }); expect(days()).toEqual(["31 December", "1 January", "2 January", "3 January"]);
  });
  it("a month that has been gone away from and come back to goes by it: the week is this one", async () => {
    await page({ from: TODAY, view: "month" }); await press("On"); expect(heading()).toBe("February 2027"); await press("Back"); expect(heading()).toBe("January 2027");
    await act(async () => { fireEvent.keyDown(document.body, { key: "1" }); }); expect(days()).toEqual(["2 January"]);
  });
});
describe("somewhere else, it stays there", () => {
  it("the month of those days, with the first of them chosen on a phone, and back to the same days", async () => {
    await page({ from: "2027-03-14", days: 3, width: 390 }); await view("Month"); expect([heading(), chosen()]).toEqual(["March", "Sunday 14 March"]);
    await view("3 days"); expect(days()).toEqual(["14 March", "15 March", "16 March"]);
  });
  it("a day that's chosen in a phone's month is the one it goes by from then on; Today comes back", async () => {
    await page({ from: TODAY, view: "month", days: 3, width: 390 }); await press(/^Wednesday 20 January/); expect([heading(), chosen()]).toEqual(["January", "Wednesday 20 January"]);
    await view("3 days"); expect(days()).toEqual(["20 January", "21 January", "22 January"]);
    await view("Month"); await press("Today"); expect(chosen()).toBe("Saturday 2 January, today");
  });
  it("a faint one, of the month beside, shows what's on it and leaves the month as it is", async () => {
    await page({ from: TODAY, view: "month", days: 3, width: 390 }); await press(/^Wednesday 30 December/); expect([heading(), chosen()]).toEqual(["January", "Wednesday 30 December"]);
  });
});
