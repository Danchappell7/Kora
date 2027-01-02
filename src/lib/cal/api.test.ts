import { expect, it, vi } from "vitest";
import { store } from "../../data/store";
import { calApi } from "./api";

it("an empty note with an answer is sent as one, and none at all isn't", async () => {
  const e = { id: "g/a", ref: "a", title: "Review", start: "2027-03-10T09:00:00Z", end: "2027-03-10T10:00:00Z", allDay: false, provider: "google" as const, connectionId: "g" }, sent: Record<string, unknown>[] = [];
  const sender = vi.spyOn(store, "calendarSender").mockResolvedValue(async (_, b) => { sent.push(b); return { event: e }; });
  await calApi.answer(e, "yes", { note: "" }); await calApi.answer(e, "yes", { note: "Late" }); await calApi.answer(e, "yes"); sender.mockRestore();
  expect(sent.map((b) => b.note)).toEqual(["", "Late", undefined]); expect("note" in sent[2]).toBe(false);
});
