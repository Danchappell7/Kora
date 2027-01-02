/* The card before a meeting: what it says, what can be pressed, and that it's nobody's interruption. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoonMeeting } from "../lib/soonRules";
const did = vi.hoisted(() => ({ close: vi.fn(), go: vi.fn() }));
vi.mock("../lib/soonClock", () => ({ closeSoon: did.close, goSoon: did.go, watchSoon: vi.fn() }));
import { SoonCard } from "./SoonCard";

const START = new Date(2027, 0, 5, 14).getTime(), MIN = 60_000, LINK = "https://meet.example/abc";
const m = (title: string, o: Partial<SoonMeeting> = {}): SoonMeeting => ({ id: `${title}@${START}`, ids: [`${title}@${START}`], event: title, title, starts: START, ends: START + 30 * MIN, calendar: "Work", ...o });
const at = (before: number) => START - before * MIN, box = () => screen.getByRole("region");
beforeEach(() => { vi.useFakeTimers(); did.close.mockClear(); did.go.mockClear(); });
afterEach(() => vi.useRealTimers());

describe("the card", () => {
  it("says what, when and where; counts down; is read out once, politely, and not again as it counts", () => {
    const { rerender } = render(<SoonCard cards={[m("Design review", { place: "Room 2" })]} now={at(5)} />); expect(box()).toHaveTextContent("Design reviewin 5 minutes, 14:00Room 2");
    const says = screen.getByRole("status"); expect(says).toBeEmptyDOMElement(); act(() => { vi.advanceTimersByTime(200); }); expect(says).toHaveTextContent("Design review, in 5 minutes, at 14:00, Room 2."); expect(box()).not.toContainElement(says);
    for (const [b, words] of [[1, "in 1 minute"], [0, "now"], [-3, "began 3 minutes ago"]] as const) { rerender(<SoonCard cards={[m("Design review", { place: "Room 2" })]} now={at(b)} />); act(() => { vi.advanceTimersByTime(200); }); expect(box()).toHaveTextContent(words); expect(says).toHaveTextContent("in 5 minutes"); }
  });
  it("another one that comes near is read out by itself", () => { const { rerender } = render(<SoonCard cards={[m("Design review")]} now={at(5)} />); act(() => { vi.advanceTimersByTime(200); }); rerender(<SoonCard cards={[m("Design review"), m("Site visit")]} now={at(5)} />); act(() => { vi.advanceTimersByTime(200); }); expect(screen.getByRole("status")).toHaveTextContent(/^Site visit, in 5 minutes, at 14:00\.$/); });
  it("Join where there's a link, in a tab of its own; Open where there's none, at the event; either way its line goes", () => {
    render(<SoonCard cards={[m("Design review", { join: LINK }), m("Site visit")]} now={at(5)} />); expect(screen.getAllByRole("region")).toHaveLength(1); expect(within(box()).getAllByRole("listitem")).toHaveLength(2);
    const join = screen.getByRole("link", { name: "Join Design review" }); expect(join).toHaveAttribute("href", LINK); expect(join).toHaveAttribute("target", "_blank"); expect(join.getAttribute("rel")).toContain("noopener"); fireEvent.click(join); expect(did.close).toHaveBeenLastCalledWith([`Design review@${START}`]);
    fireEvent.click(screen.getByRole("button", { name: "Open Site visit in Calendar" })); expect(did.close).toHaveBeenLastCalledWith([`Site visit@${START}`]); expect(did.go).toHaveBeenCalledWith("/calendar?event=Site+visit&day=2027-01-05");
  });
  it("one that's in two calendars: closed for both, and not read out again when the other copy stands for it", () => {
    const a = m("Design review", { ids: ["a", "b"], id: "a", join: LINK }), { rerender } = render(<SoonCard cards={[a]} now={at(5)} />), says = screen.getByRole("status"); act(() => { vi.advanceTimersByTime(200); }); expect(says).toHaveTextContent("in 5 minutes");
    rerender(<SoonCard cards={[{ ...a, id: "c", ids: ["b", "c"] }]} now={at(3)} />); act(() => { vi.advanceTimersByTime(200); }); expect(says).toHaveTextContent("in 5 minutes");
    fireEvent.click(screen.getByRole("link")); expect(did.close).toHaveBeenLastCalledWith(["b", "c"]); fireEvent.click(screen.getByRole("button", { name: "Close" })); expect(did.close).toHaveBeenLastCalledWith(["b", "c"]);
  });
  it("a dialog's hold on the focus knows it", () => { render(<SoonCard cards={[m("Design review")]} now={at(5)} />); expect(box()).toHaveAttribute("data-trap-stop"); expect(box()).toHaveAttribute("data-focus-trap-ignore"); });
  it("takes no focus; Esc in it closes all of it, and who came by the keyboard goes back to where they were", () => {
    const Page = ({ on }: { on: boolean }) => <><input aria-label="Title" />{on && <SoonCard cards={[m("Design review"), m("Site visit")]} now={at(5)} />}</>;
    const { rerender } = render(<Page on={false} />), field = screen.getByLabelText("Title"); field.focus(); rerender(<Page on />); act(() => { vi.advanceTimersByTime(500); }); expect(field).toHaveFocus();
    const x = screen.getByRole("button", { name: "Close" }), heard = vi.fn(); act(() => x.focus()); window.addEventListener("keydown", heard); fireEvent.keyDown(x, { key: "Escape" }); window.removeEventListener("keydown", heard); expect(heard).not.toHaveBeenCalled();
    expect(did.close).toHaveBeenCalledWith([`Design review@${START}`, `Site visit@${START}`]); expect(field).toHaveFocus();
  });
});
