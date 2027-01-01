/* A task opened at one comment: which one it is, and that it stays in the middle while the page above it fills in, until somebody touches it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commentFor, stayAt } from "./atComment";

describe("which comment", () => {
  const thread = [
    { id: "c-1", createdAt: "2026-12-31T10:00:00.123456+00:00" }, { id: "c-2", createdAt: "2026-12-31T10:05:00+00:00" },
    { id: "c-3", createdAt: "2026-12-31T10:06:00.000Z", waiting: true },
  ];
  it("by its id, or by when it was written, however that's spelt", () => {
    expect(commentFor(thread, "c-2")?.id).toBe("c-2");
    expect(commentFor(thread, "2026-12-31T10:00:00.123456+00:00")?.id).toBe("c-1");
    expect(commentFor(thread, "2026-12-31T10:05:00.000Z")?.id).toBe("c-2");
  });
  it("none when it's gone, when it isn't a comment at all, and never one that's still waiting here to be sent", () => {
    for (const which of ["c-9", "", "nonsense", "2026-12-31T11:00:00Z", "2026-12-31T10:06:00.000Z"]) expect(commentFor(thread, which)).toBeUndefined();
  });
});

describe("bringing it into view", () => {
  let box: HTMLElement, row: HTMLElement, above: number, tall: number;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div id="box"><p id="row">Which size do we need?</p></div>`;
    [box, row] = ["box", "row"].map((id) => document.getElementById(id)!); above = 1000; tall = 60;
    Object.defineProperty(box, "clientHeight", { value: 600 });
    box.getBoundingClientRect = () => ({ top: 50, height: 600 }) as DOMRect;
    row.getBoundingClientRect = () => ({ top: 50 + above - box.scrollTop, height: tall }) as DOMRect;
  });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });
  const top = () => above - box.scrollTop;

  it("puts it in the middle, and a long one at its first line", () => {
    stayAt(row, box)(); expect(top()).toBe(270);
    tall = 2000; stayAt(row, box)(); expect(top()).toBe(16);
  });
  it("keeps it there while something above it is still coming in, and lets go after a moment", () => {
    stayAt(row, box); above = 1400; vi.advanceTimersByTime(200); expect(top()).toBe(270);
    vi.advanceTimersByTime(4000); above = 1800; vi.advanceTimersByTime(1000); expect(top()).toBe(670);
  });
  it.each(["pointerdown", "wheel", "keydown", "touchstart"])("from the first %s on, the page is theirs", (what) => {
    stayAt(row, box); row.dispatchEvent(new Event(what, { bubbles: true })); above = 1400; vi.advanceTimersByTime(400); expect(top()).toBe(670);
  });
  it("leaves the page alone once the panel has gone", () => { stayAt(row, box); const was = box.scrollTop; row.remove(); above = 3000; vi.advanceTimersByTime(400); expect(box.scrollTop).toBe(was); });
});
