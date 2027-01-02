import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ExternalEvent } from "../../../data/types";
import { CalendarError } from "../../../data/store";
import type { CalendarData } from "../../../lib/cal/types";
import type { useToast } from "../../Toast";
import { event } from "./pretendCal";
import { useAnswer } from "./useAnswer";

const guests = [{ email: "ada@people.example", name: "Ada Park", organizer: true as const }, { email: "robin@people.example", name: "Robin Hale", self: true as const }];
const invited = (o: Partial<ExternalEvent> = {}) => event({ attendees: guests, mine: "asked", ...o });
function set(answer = vi.fn(async (..._: unknown[]) => undefined as void), declined = false, which: "this" | "all" = "this") {
  const toast = { action: vi.fn(), success: vi.fn(), error: vi.fn(), toast: vi.fn(), dismiss: vi.fn() }, done = vi.fn(), final = vi.fn((_: string, tell: () => void) => tell()), show = vi.fn();
  const hook = renderHook(() => useAnswer({ data: { answer } as unknown as CalendarData, ask: async () => ({ which, tell: false }), toast: toast as unknown as ReturnType<typeof useToast>, done, final, now: () => undefined, people: [], declined, show }));
  return { say: hook.result.current, answer, toast, done, final, show };
}
// (from the menu on a block there's no button that waits: it can be opened again before there's an answer)
describe("an answer is sent once", () => {
  it("also when it's pressed again before there's an answer", async () => {
    let go!: () => void; const h = set(vi.fn(() => new Promise<void>((r) => { go = r; }))); const one = h.say(invited(), "no"), two = h.say(invited(), "no"); expect(await two).toBe(false); await act(async () => { await Promise.resolve(); go(); }); expect(await one).toBe(true); expect(h.answer).toHaveBeenCalledTimes(1);
  });
  it("not when it's the one that's given, unless there's a word with it", async () => { const h = set(); expect(await h.say(invited({ mine: "yes" }), "yes")).toBe(false); expect(h.answer).not.toHaveBeenCalled(); await h.say(invited({ mine: "yes" }), "yes", "Ten minutes late"); expect(h.answer).toHaveBeenCalledTimes(1); });
  it("and again when it was refused", async () => { const h = set(vi.fn(async () => { throw new Error("Not now."); })); expect(await h.say(invited(), "no")).toBe(false); expect(h.toast.error).toHaveBeenCalledWith("Not now."); await h.say(invited(), "no"); expect(h.answer).toHaveBeenCalledTimes(2); });
});
describe("what's said, and the way back", () => {
  it("the word that went with it is taken back too, and the one before is there again", async () => {
    const h = set(); await h.say(invited({ mine: "yes" }), "no", "Away"); act(() => { (h.done.mock.calls[0][1] as () => void)(); }); expect(h.answer.mock.calls[1].slice(1)).toEqual(["yes", { which: "this", tell: true, note: "" }]);
    const k = set(); await k.say(invited({ mine: "yes" }), "no"); act(() => { (k.done.mock.calls[0][1] as () => void)(); }); expect(k.answer.mock.calls[1].slice(1)).toEqual(["yes", { which: "this", tell: true }]);
  });
  it("none where there was no answer, and none for all of a series", async () => {
    const h = set(); await h.say(invited(), "no"); expect(h.done).not.toHaveBeenCalled(); expect(h.final.mock.calls[0][0]).toBe("You said no to “Budget review”"); const k = set(undefined, false, "all"); await k.say(invited({ mine: "yes", series: "s" }), "no"); expect(k.done).not.toHaveBeenCalled(); expect(k.final.mock.calls[0][0]).toBe("You said no to all of “Budget review”");
  });
  it("the same answer with a word, or with its word taken out, has one too", async () => {
    const h = set(), had = invited({ mine: "yes", attendees: [guests[0], { ...guests[1], note: "Late" }] }); await h.say(had, "yes", ""); expect(h.answer.mock.calls[0].slice(1)).toEqual(["yes", { which: "this", tell: true, note: "" }]); act(() => { (h.done.mock.calls[0][1] as () => void)(); }); expect(h.answer.mock.calls[1].slice(1)).toEqual(["yes", { which: "this", tell: true, note: "Late" }]);
  });
  it("nothing to show where the ones said no to are shown already, or where Outlook takes it off", async () => {
    const h = set(undefined, true); await h.say(invited(), "no"); const k = set(); await k.say(invited({ provider: "microsoft" }), "no"); for (const x of [h, k]) { expect(x.toast.action).not.toHaveBeenCalled(); expect(x.toast.success).toHaveBeenCalledWith("You said no to “Budget review”. Ada Park has been told."); }
  });
  it("an answer that Outlook can't take back says where it can be given", async () => {
    let n = 0; const h = set(vi.fn(async () => { if (n++) throw new CalendarError("Gone.", 404, "gone"); })); await h.say(invited({ provider: "microsoft", mine: "yes" }), "no"); await act(async () => { (h.done.mock.calls[0][1] as () => void)(); }); expect(h.toast.error.mock.calls[0][0]).toMatch(/Open the invitation in Outlook/);
  });
});
