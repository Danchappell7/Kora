/* The way on through the days, by keys: a day at a time, a whole screen, and back to today. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection } from "../../data/types";
import { screenOf } from "../../test/screen";

vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-06T09:53:00") }); });
const { ToastProvider } = await import("../Toast"), { CalendarPage } = await import("./CalendarPage");

const nothing = () => undefined, NONE: CalendarConnection[] = [];
const show = (prefs: object = {}) => { localStorage.setItem("kanbo-cal-prefs:me", JSON.stringify(prefs)); render(<ToastProvider><CalendarPage tasks={[]} projects={[]} people={[]} me="me" connections={NONE} scope="mine" onScope={nothing} readOnly={false} onOpenTask={nothing} onPatchTask={nothing} onToggleTask={nothing} onCreateTask={nothing} onOpenSettings={nothing} /></ToastProvider>); };
const key = (k: string, n = 1) => { for (let i = 0; i < n; i++) act(() => { fireEvent.keyDown(document.body, { key: k }); }); };
/** the days there are, by the buttons over them */
const days = () => [...document.querySelectorAll<HTMLElement>(".kcg-head .kcg-dayname")].map((b) => b.textContent!.replace(/\D/g, "")).join(" ");
const title = () => document.querySelector("#kcal-title, .kcp-title h1, h1, h2")?.textContent;

let wide: ReturnType<typeof screenOf>;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); wide = screenOf(1440); });
afterEach(() => { cleanup(); wide.back(); });
afterAll(() => { vi.useRealTimers(); });

describe("the arrows and J and K", () => {
  it("carry a week on by one day; J and K by the whole of it, from where it was carried to; T brings the usual week back", () => {
    show(); expect(days()).toBe("4 5 6 7 8 9 10");
    key("ArrowRight"); expect(days()).toBe("5 6 7 8 9 10 11"); key("ArrowLeft", 3); expect(days()).toBe("2 3 4 5 6 7 8");
    key("j"); expect(days()).toBe("9 10 11 12 13 14 15"); key("k", 2); expect(days()).toBe("26 27 28 29 30 31 1");
    key("t"); expect(days()).toBe("4 5 6 7 8 9 10"); key("j"); expect(days()).toBe("11 12 13 14 15 16 17");
    key("ArrowLeft"); fireEvent.click(screen.getByRole("button", { name: /^Today/ })); expect(days()).toBe("4 5 6 7 8 9 10");
  });
  it("go past a weekend that's left out", () => {
    show({ weekends: false }); expect(days()).toBe("4 5 6 7 8"); key("ArrowRight", 4); expect(days()).toBe("8 11 12 13 14"); key("ArrowRight"); expect(days()).toBe("11 12 13 14 15"); key("ArrowLeft"); expect(days()).toBe("8 11 12 13 14");
    key("j"); expect(days()).toBe("15 18 19 20 21"); key("k"); expect(days()).toBe("8 11 12 13 14");
  });
  it("three days: one on, or three", () => { show({ days: 3 }); expect(days()).toBe("6 7 8"); key("ArrowRight"); expect(days()).toBe("7 8 9"); key("j"); expect(days()).toBe("10 11 12"); key("t"); expect(days()).toBe("6 7 8"); });
  it("one day: both are the next one", () => { show({ days: 1 }); key("ArrowRight"); expect(days()).toBe("7"); key("j"); expect(days()).toBe("8"); });
  it("a month and a list go on as they did", () => {
    show({ view: "month" }); const t = title(); key("ArrowRight"); const u = title(); expect(u).not.toBe(t); key("k"); expect(title()).toBe(t); key("j"); expect(title()).toBe(u);
  });
});
