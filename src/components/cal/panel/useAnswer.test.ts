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
  const toast = { action: vi.fn(), success: vi.fn(), error: vi.fn(), toast: vi.fn(), dismiss: vi.fn() }, done = vi.fn(), final = vi.fn((_: string, tell?: () => void) => tell?.()), lost = vi.fn(), show = vi.fn();
  const hook = renderHook(() => useAnswer({ data: { answer } as unknown as CalendarData, ask: async () => ({ which, tell: false }), toast: toast as unknown as ReturnType<typeof useToast>, done, final, lost, now: () => undefined, people: [], declined, show }));
  return { say: hook.result.current, answer, toast, done, final, lost, show };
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
    const h = set(undefined, true); await h.say(invited(), "no"); expect(h.toast.action).not.toHaveBeenCalled(); expect(h.toast.success).toHaveBeenCalledWith("You said no to “Budget review”. Ada Park has been told.");
  });
  it("a no in Outlook takes the event away: no Undo is offered, and it's said that there's none, whatever was answered before", async () => {
    for (const mine of ["yes", "asked"] as const) { const h = set(); await h.say(invited({ provider: "microsoft", mine }), "no"); expect(h.done).not.toHaveBeenCalled(); expect(h.final.mock.calls).toEqual([["You said no to “Budget review”. Ada Park has been told"]]); expect(h.toast.action).not.toHaveBeenCalled(); }
    const k = set(); await k.say(invited({ provider: "microsoft", mine: "yes" }), "maybe"); expect(k.done).toHaveBeenCalledTimes(1);
  });
  it("taken back is said when it's done and not before; busy, it can be tried again; and nobody can tell where no answer came", async () => {
    let go!: (x?: unknown) => void, n = 0; const h = set(vi.fn(() => (n++ ? new Promise<void>((ok, no) => { go = (x) => (x ? no(x) : ok()); }) : Promise.resolve()))); await h.say(invited({ mine: "yes" }), "maybe"); const [, back, o] = h.done.mock.calls[0] as [string, () => Promise<unknown>, { then: string }]; expect(o.then).toBe("You're back to yes for “Budget review”. Ada Park has been told.");
    let came: unknown = "nothing yet"; void back().then((x) => { came = x; }); await act(async () => undefined); expect(came).toBe("nothing yet"); await act(async () => { go(); }); expect(came).toBe(true);
    void back().then((x) => { came = x; }); await act(async () => { go(new CalendarError("Google is busy just now. Try again in a minute.", 502, "unavailable")); }); expect(came).toEqual({ words: "You've still said maybe to “Budget review”. Google is busy just now. Try again in a minute.", next: "again" });
    void back().then((x) => { came = x; }); await act(async () => { go(new CalendarError("No answer came.", 0, "unavailable", true)); }); expect(came).toEqual({ words: "No answer came.", next: "again" });
  });
  it("an answer nobody can tell about is the last thing that was done", async () => {
    const no = new CalendarError("No answer came.", 0, "unavailable", true), h = set(vi.fn(async () => { throw no; })); expect(await h.say(invited(), "yes")).toBe(false); expect(h.lost).toHaveBeenCalledWith("your answer to “Budget review” was sent", no); expect(h.toast.error).not.toHaveBeenCalled();
  });
});
