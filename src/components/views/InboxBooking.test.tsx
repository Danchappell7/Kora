/* 0070: somebody booked with one of your links: said in the Inbox, and it opens the Calendar. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { InboxView } from "./InboxView";

it("with its moment beside it, the time is the one where you are", () => {
  const was = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Asia/Tokyo", hour12: false } as unknown as Intl.ResolvedDateTimeFormatOptions);
  try {
    render(<InboxView activity={[{ id: "a1", taskId: null, taskTitle: "Say hello", kind: "booking", detail: "Gus Lee booked Tue 5 Jan, 09:00 (London time)", meta: { booking: { event: "booked", at: "2027-01-05T09:00:00Z", who: "Gus Lee" } }, createdAt: new Date().toISOString() }]} tasks={[]} onOpen={vi.fn()} onArchive={vi.fn()} onClearAll={vi.fn()} />);
    expect(screen.getByText("Gus Lee booked Tue 5 Jan, 18:00")).toBeTruthy(); expect(screen.queryByText(/London time/)).toBeNull();
  } finally { was.mockRestore(); cleanup(); }
});
it("a booking says who and when, and opens the calendar", () => {
  const onOpenBooking = vi.fn();
  render(<InboxView activity={[{ id: "a1", taskId: null, taskTitle: "Say hello", kind: "booking", detail: "Gus Lee booked Tue 5 Jan, 10:00", createdAt: new Date().toISOString() }]} tasks={[]} onOpen={vi.fn()} onArchive={vi.fn()} onClearAll={vi.fn()} onOpenBooking={onOpenBooking} />);
  const said = screen.getByText("Gus Lee booked Tue 5 Jan, 10:00"); expect(said.closest("button")?.textContent).toContain("Gus Lee booked Tue 5 Jan, 10:00 (Say hello)");
  expect(said.closest("[data-gone]")).toBeNull();
  fireEvent.click(said); expect(onOpenBooking).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }));
});
