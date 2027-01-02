import { expect, it } from "vitest";
import { parseActivityMeta } from "./activityMeta";
import { bookingSay } from "./bookingNotice";

const AT = "2027-01-05T09:00:00Z";
it("the Inbox's line about a booking says when it is for whoever reads it", () => {
  const b = { event: "booked" as const, at: AT, who: "Gus Lee" };
  expect(bookingSay(b, "Asia/Tokyo", false)).toBe("Gus Lee booked Tue 5 Jan, 18:00"); expect(bookingSay(b, "Europe/London", false)).toBe("Gus Lee booked Tue 5 Jan, 09:00"); expect(bookingSay(b, "Pacific/Honolulu", false)).toBe("Gus Lee booked Mon 4 Jan, 23:00");
  expect(bookingSay({ ...b, event: "moved" }, "UTC", false)).toBe("Gus Lee moved it to Tue 5 Jan, 09:00");
  expect(bookingSay({ ...b, event: "cancelled", why: "ill" }, "UTC", false)).toBe("Gus Lee cancelled Tue 5 Jan, 09:00: ill");
  expect(bookingSay({ ...b, event: "wants", why: "ill" }, "UTC", false)).toBe("Gus Lee wants to cancel Tue 5 Jan, 09:00. Kanbo can’t change your calendar just now: delete it there. They wrote: ill");
  expect(bookingSay({ ...b, event: "trying", why: "ill" }, "UTC", false)).toBe("Gus Lee wants to cancel Tue 5 Jan, 09:00. Your calendar didn’t say that it’s gone, so it’s still on. Kanbo will try again, or delete it there yourself. They wrote: ill");
  expect(bookingSay({ ...b, event: "repeats", why: "ill" }, "UTC", false)).toBe("Gus Lee wants to cancel Tue 5 Jan, 09:00. It’s a repeating meeting now, which Kanbo leaves to you: delete that day in your calendar. They wrote: ill");
  expect(bookingSay({ ...b, event: "kept" }, "UTC", false)).toBe("Gus Lee wants to keep Tue 5 Jan, 09:00 after all.");
});
it("what comes with it is read as a booking's, and not as an approval's", () => {
  expect(parseActivityMeta({ booking_id: "b", event: "cancelled", at: AT, who: "Gus", why: "ill" })).toEqual({ booking: { event: "cancelled", at: AT, who: "Gus", why: "ill" } });
  expect(parseActivityMeta({ booking_id: "b", event: "trying", at: AT, who: "Gus" })).toEqual({ booking: { event: "trying", at: AT, who: "Gus" } });
  for (const event of ["repeats", "kept"]) expect(parseActivityMeta({ booking_id: "b", event, at: AT, who: "Gus" })).toEqual({ booking: { event, at: AT, who: "Gus" } });
  // a link that has closed for an hour says it all in its words
  expect(parseActivityMeta({ link_id: "l", event: "closed" })).toBeUndefined();
  for (const bad of [{ event: "approved" }, { at: "x" }, { who: "" }]) expect(parseActivityMeta({ booking_id: "b", event: "booked", at: AT, who: "Gus", ...bad })).toBeUndefined();
  expect(parseActivityMeta({ approval_id: "a", event: "cancelled" })).toEqual({ approvalId: "a", event: "cancelled" });
});
