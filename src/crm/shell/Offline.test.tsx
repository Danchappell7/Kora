/* The line under the bar: no connection, or nobody answering, and from when what's on the page is. */
import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ at: null as number | null, tell: () => {} }));
vi.mock("../data/copy", async (real) => ({ ...(await real<object>()), copyShown: () => h.at, onCopyShown: (f: () => void) => { h.tell = f; return () => {}; } }));
import { keptAt, Offline } from "./Shell";

afterEach(() => { h.at = null; vi.restoreAllMocks(); });
const line = (on: boolean) => { vi.spyOn(navigator, "onLine", "get").mockReturnValue(on); window.dispatchEvent(new Event(on ? "online" : "offline")); };
const shown = (at: number | null) => { h.at = at; h.tell(); };

it("says what's the matter and from when the page is, and nothing at all when all's well", () => {
  const { container } = render(<Offline />), text = () => container.textContent, today = new Date(); today.setHours(0, 1, 0, 0);
  expect(text()).toBe("");
  act(() => line(false)); expect(text()).toBe("You're offline. You can keep reading; changes can't be saved until you're back.");
  act(() => shown(today.getTime())); expect(text()).toBe("You're offline. This is how it was at 00:01. Changes need a connection.");
  act(() => line(true)); expect(text()).toBe("Can't reach Kanbo just now. This is how it was at 00:01. Changes need a connection.");
  act(() => shown(null)); expect(text()).toBe("");
});
it("names the day when it isn't today", () => {
  const at = (d: number, h: number, m = 5) => new Date(2026, 11, d, h, m).getTime(), now = new Date(2026, 11, 31, 9, 0);
  expect([keptAt(at(31, 8), now), keptAt(at(30, 23, 59), now), keptAt(at(12, 14), now)]).toEqual(["at 08:05", "yesterday at 23:59", "on 12 December at 14:05"]);
});
