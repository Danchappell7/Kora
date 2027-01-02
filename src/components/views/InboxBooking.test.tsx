/* 0070: somebody booked with one of your links: said in the Inbox, and it opens the Calendar. */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { InboxView } from "./InboxView";

it("a booking says who and when, and opens the calendar", () => {
  const onOpenBooking = vi.fn();
  render(<InboxView activity={[{ id: "a1", taskId: null, taskTitle: "Say hello", kind: "booking", detail: "Gus Lee booked Tue 5 Jan, 10:00", createdAt: new Date().toISOString() }]} tasks={[]} onOpen={vi.fn()} onArchive={vi.fn()} onClearAll={vi.fn()} onOpenBooking={onOpenBooking} />);
  const said = screen.getByText("Gus Lee booked Tue 5 Jan, 10:00"); expect(said.closest("button")?.textContent).toContain("Gus Lee booked Tue 5 Jan, 10:00 (Say hello)");
  expect(said.closest("[data-gone]")).toBeNull();
  fireEvent.click(said); expect(onOpenBooking).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }));
});
