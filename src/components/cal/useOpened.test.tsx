// @vitest-environment jsdom
/* KANBO — Calendar: where the focus goes when an event is opened from somewhere else (the page's own tests: CalendarPage.asked). */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOpened } from "./useOpened";

let hand: ReturnType<typeof useOpened>;
function Days({ on = [], blocks = ["a", "b"] }: { on?: string[]; blocks?: string[] }) {
  hand = useOpened(new Set(on));
  return <><input aria-label="Title" /><div className="kcal-body">{blocks.map((id) => <div key={id} data-block={id}><button className="kcb-open">{id}</button></div>)}</div></>;
}
const now = () => document.activeElement, block = (id: string) => document.querySelector<HTMLElement>(`[data-block="${id}"] .kcb-open`)!, field = () => document.querySelector("input")!;
const on = (el: HTMLElement) => act(() => el.focus());
afterEach(cleanup);

describe("the one that's opened has the focus", () => {
  it("also when another block got it back in between, as a menu that closes does", () => {
    const { rerender } = render(<Days />); hand.come("b"); on(block("a")); rerender(<Days on={["b"]} />); expect(now()).toBe(block("b"));
  });
  it("without a block nothing has it; once its days are there, it does", () => {
    const { rerender } = render(<Days blocks={["a"]} />); hand.come("b"); on(block("a")); rerender(<Days on={["b"]} blocks={["a"]} />); expect(now()).toBe(document.body); rerender(<Days on={["b"]} />); expect(now()).toBe(block("b"));
  });
  it("but not once somebody has gone on to something else, or is typing", () => {
    const { rerender } = render(<Days blocks={["a"]} />); hand.come("b"); rerender(<Days on={["b"]} blocks={["a"]} />); on(block("a")); rerender(<Days on={["b"]} />); expect(now()).toBe(block("a"));
    rerender(<Days />); hand.come("b"); on(field()); rerender(<Days on={["b"]} />); expect(now()).toBe(field());
  });
  it("another block lets go when one is pressed without getting the focus; that one itself keeps it", () => {
    render(<Days />); on(block("a")); act(() => hand.letGo("a")); expect(now()).toBe(block("a")); act(() => hand.letGo("b")); expect(now()).toBe(document.body); on(field()); act(() => hand.letGo("b")); expect(now()).toBe(field());
  });
});
