import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGrow } from "./useGrow";

/* jsdom lays nothing out: how wide and how tall the field is comes from here */
let width = 300, full = 28;
const told = new Set<() => void>();
class Watch { constructor(private fn: () => void) {} observe() { told.add(this.fn); } unobserve() {} disconnect() { told.delete(this.fn); } }
const tell = () => act(() => { told.forEach((fn) => fn()); vi.advanceTimersByTime(20); });

beforeEach(() => {
  width = 300; full = 28; told.clear();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal("ResizeObserver", Watch);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => full);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Field({ most, off }: { most?: number; off?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [words, setWords] = useState("Order the new sign");
  useGrow(ref, words, most);
  return off ? <p>{words}</p> : <textarea ref={ref} value={words} onChange={(e) => setWords(e.target.value)} aria-label="Title" />;
}
const height = () => screen.getByRole("textbox", { name: "Title" }).style.height;

describe("a field as tall as its words", () => {
  it("measures again once it's laid out: too short at first, it doesn't stay that way", () => {
    full = 18; width = 180;                       // before its styles are there
    render(<Field />);
    expect(height()).toBe("18px");
    full = 28; width = 340; tell();
    expect(height()).toBe("28px");
  });
  it("follows its width (a phone turned), and leaves it alone when only its height changed", () => {
    render(<Field />); tell();
    full = 56; tell();
    expect(height()).toBe("28px");
    width = 200; tell();
    expect(height()).toBe("56px");
  });
  it("stops at the most it may be, and scrolls from there", () => {
    full = 400;
    render(<Field most={150} />);
    expect(height()).toBe("150px");
    expect(screen.getByRole("textbox", { name: "Title" }).style.overflowY).toBe("auto");
  });
  it("finds the field again when it comes back, and lets go of it when it's gone", () => {
    const { rerender, unmount } = render(<Field off />);
    expect(told.size).toBe(0);
    rerender(<Field />); expect(told.size).toBe(1);
    full = 56; tell(); expect(height()).toBe("56px");
    rerender(<Field off />); expect(told.size).toBe(0);
    rerender(<Field />); expect(told.size).toBe(1);
    unmount(); expect(told.size).toBe(0);
  });
});
