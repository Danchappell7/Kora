import { expect, it, vi } from "vitest";
import { CalendarError, store } from "../../data/store";
import { calApi, maybe } from "./api";

it("an empty note with an answer is sent as one, and none at all isn't", async () => {
  const e = { id: "g/a", ref: "a", title: "Review", start: "2027-03-10T09:00:00Z", end: "2027-03-10T10:00:00Z", allDay: false, provider: "google" as const, connectionId: "g" }, sent: Record<string, unknown>[] = [];
  const sender = vi.spyOn(store, "calendarSender").mockResolvedValue(async (_, b) => { sent.push(b); return { event: e }; });
  await calApi.answer(e, "yes", { note: "" }); await calApi.answer(e, "yes", { note: "Late" }); await calApi.answer(e, "yes"); sender.mockRestore();
  expect(sent.map((b) => b.note)).toEqual(["", "Late", undefined]); expect("note" in sent[2]).toBe(false);
});

it("what was sent to be changed and got no answer may have been done; what was refused, or never sent, wasn't", async () => {
  const e = { id: "g/a", ref: "a", title: "Review", start: "2027-03-10T09:00:00Z", end: "2027-03-10T10:00:00Z", allDay: false, provider: "google" as const, connectionId: "g" };
  const came = async (no: unknown, act: () => Promise<unknown> = () => calApi.change(e, { title: "x" })) => { const ask = vi.fn(async () => { throw no; }), sender = vi.spyOn(store, "calendarSender").mockResolvedValue(ask); try { await act(); return "done"; } catch (x) { return [(x as CalendarError).message.slice(0, 20), (x as CalendarError).reason, maybe(x), ask.mock.calls.length]; } finally { sender.mockRestore(); } };
  for (const no of [new TypeError("Failed to fetch"), new CalendarError("Calendar request failed (504)", 504), new CalendarError("Something went wrong", 500)]) for (const act of [undefined, () => calApi.answer(e, "yes"), () => calApi.create({ key: "g|p", connectionId: "g", calendarId: "p" } as never, { title: "x", when: { day: "2027-03-10", endDay: "2027-03-10" } })]) expect(await came(no, act)).toEqual(["No answer came, so K", "unavailable", true, 1]);
  expect(await came(new CalendarError("Google didn't answer, so Kanbo can't tell", 502, "unavailable", true))).toEqual(["Google didn't answer", "unavailable", true, 1]); expect(await came(new CalendarError("Google is busy just now.", 502, "unavailable"))).toEqual(["Google is busy just ", "unavailable", false, 1]); expect(await came(new CalendarError("Too much at once.", 429))).toEqual(["Too much at once.", undefined, false, 1]);
  // (only looked at: nothing can have been done)
  expect(await came(new TypeError("Failed to fetch"), () => calApi.one(e))).toEqual(["Couldn't reach your ", "unavailable", false, 1]);
  const on = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); expect(await came(null)).toEqual(["Couldn't reach your ", "unavailable", false, 0]); on.mockRestore();
});
