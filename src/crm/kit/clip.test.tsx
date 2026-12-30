/* Names in a narrow cell: as many as fit, and "+n" for the rest. They're counted once the names have come, in the font people see. */
import { StrictMode } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Chips } from "./ValueView";

const faces = new EventTarget();
let wide = 40;
beforeEach(() => {
  wide = 40;
  Object.defineProperty(document, "fonts", { configurable: true, value: faces });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => wide);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(130);
});
afterEach(() => { vi.restoreAllMocks(); delete (document as { fonts?: unknown }).fonts; });

it("counts again when the font arrives, so a name is never cut off where +n belongs", () => {
  render(<Chips ids={["a", "b", "c"]} compact name={(id) => `Person ${id}`} render={(id) => <span>Person {id}</span>} />);
  expect(screen.getByText("Person c")).toBeInTheDocument();
  expect(screen.queryByText("+2")).toBeNull();
  wide = 60;
  act(() => { faces.dispatchEvent(new Event("loadingdone")); });
  expect(screen.getByText("Person a")).toBeInTheDocument();
  expect(screen.queryByText("Person b")).toBeNull();
  expect(screen.getByText("+2")).toBeInTheDocument();
});

it("counts them once their names have come, and keeps that", () => {
  const row = (ready: boolean) => <StrictMode><Chips ids={["a", "b"]} compact name={(id) => (ready ? `Person ${id}` : "a record")} render={(id) => <span>{ready ? `Person ${id}` : "…"}</span>} /></StrictMode>;
  const { rerender } = render(row(false));
  expect(screen.getAllByText("…")).toHaveLength(2);
  wide = 90;
  rerender(row(true));
  expect(screen.getByText("Person a")).toBeInTheDocument();
  expect(screen.queryByText("Person b")).toBeNull();
  expect(screen.getByText("+1")).toBeInTheDocument();
  rerender(row(true));
  expect(screen.queryByText("Person b")).toBeNull();
});
