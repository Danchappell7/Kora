/* A swipe from the iPhone's left edge: a panel that covers the page goes with the finger and closes, anything else gets the arrow, and letting go early changes nothing. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { backCloses } from "./backSteps";
import { hearEdgeSwipes, swiped } from "./edgeSwipe";
import { useSwipeRow } from "./gestures";
import { down, installPointerEvent, moveTo, up } from "../components/phone/testPointer";

const whole = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight, x: 0, y: 0, toJSON: () => ({}) };
let closed: number, refuses: boolean;
function Panel({ box, onClose }: { box: DOMRect; onClose(): void }) {
  const trap = useFocusTrap<HTMLDivElement>(true, onClose);
  return <div ref={(el) => { (trap as { current: HTMLDivElement | null }).current = el; if (el) el.getBoundingClientRect = () => box; }} role="dialog" aria-label="A task" tabIndex={-1}><button>Inside</button></div>;
}
function Page({ box = whole as DOMRect, on = true }: { box?: DOMRect; on?: boolean }) {
  const [open, setOpen] = useState(on);
  return <><h1>My tasks</h1>{open && <Panel box={box} onClose={() => { closed++; if (!refuses) setOpen(false); }} />}</>;
}
const panel = () => screen.getByRole("dialog"), arrow = () => document.querySelector<HTMLElement>(".kedge");
const wait = (ms: number) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });

beforeEach(async () => { closed = 0; refuses = false; window.history.replaceState({}, "", "/tasks"); backCloses(true); });
afterEach(async () => { cleanup(); backCloses(false); await wait(20); vi.restoreAllMocks(); arrow()?.remove(); });

describe("a panel that covers the page", () => {
  it("goes with the finger, and closes when it's let go past the middle", async () => {
    render(<Page />); await wait(20);
    swiped("start", 12, 300); swiped("move", 140, 310);
    expect(panel().style.transform).toBe("translateX(140px)"); expect(arrow()).toBeNull(); expect(closed).toBe(0);
    swiped("back", 260, 310); expect(panel().style.transform).toBe("translateX(100%)");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(closed).toBe(1); expect(window.location.pathname).toBe("/tasks"); expect(screen.getByRole("heading", { name: "My tasks" })).toBeInTheDocument();
  });
  it("comes back when it's let go early, and nothing has closed", async () => {
    render(<Page />); await wait(20); const back = vi.spyOn(window.history, "back");
    swiped("start", 12, 300); swiped("move", 60, 300); swiped("stay", 60, 300);
    expect(panel().style.transform).toBe(""); await wait(260);
    expect(panel().style.transition).toBe(""); expect(panel().style.boxShadow).toBe(""); expect(back).not.toHaveBeenCalled(); expect(closed).toBe(0);
  });
  it("comes back too when it isn't ready to go: it asks first, say", async () => {
    refuses = true; render(<Page />); await wait(20);
    swiped("start", 12, 300); swiped("back", 260, 300); await wait(200); await waitFor(() => expect(closed).toBe(1));
    await waitFor(() => expect(panel().style.transform).toBe("")); expect(panel()).toBeInTheDocument();
  });
});

describe("anything else", () => {
  it("gets an arrow at the finger's height. It says when it's far enough, and Back happens on letting go", async () => {
    render(<Page box={{ ...whole, top: 300 } as DOMRect} />); await wait(20);
    swiped("start", 12, 300); expect(arrow()).not.toBeNull(); expect(arrow()!.style.top).toBe("300px"); expect(arrow()).toHaveAttribute("aria-hidden", "true");
    swiped("move", 100, 300); expect(arrow()).not.toHaveAttribute("data-on"); expect(panel().style.transform).toBe("");
    swiped("move", window.innerWidth * 0.5, 300); expect(arrow()).toHaveAttribute("data-on"); expect(closed).toBe(0);
    swiped("back", window.innerWidth * 0.5, 300); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(closed).toBe(1); await waitFor(() => expect(arrow()).toBeNull());
  });
  it("on an iPad a thumb's way is enough, not two fifths of the page", async () => {
    const was = window.innerWidth; window.innerWidth = 1376;
    try {
      render(<Page on={false} />);
      swiped("start", 12, 300); swiped("move", 190, 300); expect(arrow()).not.toHaveAttribute("data-on");
      swiped("move", 210, 300); expect(arrow()).toHaveAttribute("data-on"); swiped("stay", 210, 300);
    } finally { window.innerWidth = was; }
  });
  it("and on a page with nothing open it's one page back, or none when it's let go early", async () => {
    render(<Page on={false} />); const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    swiped("start", 12, 200); swiped("move", 40, 200); swiped("stay", 40, 200); expect(back).not.toHaveBeenCalled();
    swiped("start", 12, 200); swiped("back", 300, 200); expect(back).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(arrow()).toBeNull());
  });
});

it("whatever the finger had begun on the page is off: going back doesn't complete the task it started on", () => {
  installPointerEvent(); hearEdgeSwipes();
  const done = vi.fn();
  const Row = () => { const row = useSwipeRow({ onSwipeRight: done }); return <div data-testid="row" {...row.bind}>Send the brief</div>; };
  render(<Row />); const row = screen.getByTestId("row"), back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const go = (edge: boolean) => {
    down(row, 40, 300); moveTo(row, 60, 300); if (edge) act(() => swiped("start", 20, 300));
    for (const x of [120, 200, 300]) { moveTo(row, x, 300); if (edge) swiped("move", x - 40, 300); }
    up(row, 300, 300); if (edge) swiped("back", 260, 300);
  };
  go(true); expect(back).toHaveBeenCalledTimes(1); expect(done).not.toHaveBeenCalled(); expect(row.style.transform).toBe("");
  go(false); expect(done).toHaveBeenCalledTimes(1);   // the row's own swipe is as it was
});

it("the phone finds it by name", () => {
  hearEdgeSwipes(); expect((window as Window & { kanboEdge?: unknown }).kanboEdge).toBe(swiped);
});
