/* Small things that were seen to be wrong on the page, each as it showed. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeGrid } from "./TimeGrid";
import { ev, show, WEEK } from "./grid/bench.testkit";
import { TimeField } from "./panel/bits";
import { KeysList } from "./panel/KeysList";

const nothing = () => undefined;
afterEach(cleanup);

describe("times", () => {
  it("in the list of ends, a length isn't part of the time when it's read or copied", () => {
    render(<TimeField value={705} from={660} twelve={false} narrow={false} label="Until" onChange={vi.fn()} />); const box = screen.getByLabelText("Until"); fireEvent.focus(box); fireEvent.click(box);
    expect(screen.getAllByRole("option").map((x) => x.textContent)).toEqual(expect.arrayContaining(["11:45 45 min", "12:00 1 hr"]));
  });
  it("by the twelve-hour clock, one that loses its end in a narrow column has its AM or PM still", () => {
    show(TimeGrid, { prefs: { twelve: true }, blocks: [ev("Lunch", WEEK[0], 780, 150), ev("Late", WEEK[1], 660, 120)] }); const time = (id: string) => document.querySelector<HTMLElement>(`[data-block="${id}"] .kcb-time`)!;
    expect([time("Lunch").textContent, time("Lunch").dataset.from]).toEqual(["1–3:30 PM", "1 PM"]); expect([time("Late").textContent, time("Late").dataset.from]).toEqual(["11 AM–1 PM", "11 AM"]);
  });
});
describe("the keys", () => {
  const rows = (view: "days" | "month" | "list", make = true) => { cleanup(); render(<KeysList open onClose={nothing} make={make} events view={view} />); const at = screen.getByText("On something in the calendar").nextElementSibling as HTMLElement; return within(at).getAllByRole("term").map((x) => x.textContent); };
  it("say what a block takes, where it does", () => {
    expect(rows("days")).toEqual(["The next one", "Open it", "Move it", "Shorter, longer", "Its menu"]); expect(rows("month")).toEqual(["The next one", "Open it", "Move it", "Its menu"]); expect(rows("list")).toEqual(["The next one", "Open it", "Its menu"]); expect(rows("days", false)).toEqual(["The next one", "Open it", "Its menu"]);
  });
});
