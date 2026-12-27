import { describe, expect, it } from "vitest";
import type { SequenceSettings, SequenceStep } from "./types.ts";
import { addBusinessDays, afterSend, awayUntil, backFrom, DEFAULT_SEQUENCE_SETTINGS, enrollSkip, nextSendTime, nextWindow, previewSchedule, stepProgress, validateSequence } from "./sequence.ts";

const S: SequenceSettings = DEFAULT_SEQUENCE_SETTINGS;
const iso = (d: Date) => d.toISOString();
const step = (id: string, delayDays: number, more: Partial<SequenceStep> = {}): SequenceStep => ({ id, delayDays, subject: "Hi", body: "Hello", reply: false, ...more });

describe("when a sequence's emails go", () => {
  it("waits for the window, in its own time zone, and skips weekends", () => {
    expect(iso(nextWindow(new Date("2026-12-28T10:00:00Z"), S))).toBe("2026-12-28T10:00:00.000Z");
    expect(iso(nextWindow(new Date("2026-12-28T06:00:00Z"), S))).toBe("2026-12-28T09:00:00.000Z");
    expect(iso(nextWindow(new Date("2027-01-01T17:00:00Z"), S))).toBe("2027-01-04T09:00:00.000Z");        // five on Friday is shut
    expect(iso(nextWindow(new Date("2027-01-01T17:00:00Z"), { ...S, businessDays: false }))).toBe("2027-01-02T09:00:00.000Z");
    expect(iso(nextWindow(new Date("2026-12-28T10:00:00Z"), { ...S, timezone: "America/New_York" }))).toBe("2026-12-28T14:00:00.000Z");
    expect(iso(nextWindow(new Date("2026-12-28T23:59:00Z"), { ...S, from: "00:00", to: "24:00" }))).toBe("2026-12-28T23:59:00.000Z");
  });
  it("counts working days, at the same time of day across a clock change", () => {
    expect(addBusinessDays("2027-01-01", 1)).toBe("2027-01-04");
    expect(iso(nextSendTime(new Date("2026-12-31T15:20:00Z"), 2, S))).toBe("2027-01-04T15:20:00.000Z");
    expect(iso(nextSendTime(new Date("2027-03-26T15:20:00Z"), 1, S))).toBe("2027-03-29T14:20:00.000Z");
    expect(iso(nextSendTime(new Date("2026-12-28T10:00:00Z"), 1, S, new Date("2026-12-31T11:00:00Z")))).toBe("2026-12-31T11:00:00.000Z");       // overdue: now, not then
  });
  it("shows the whole plan, and moves someone on after each email", () => {
    const steps = [step("a", 0), step("b", 3), step("c", 1)];
    expect(previewSchedule(steps, S, new Date("2026-12-28T10:00:00Z")).map(iso)).toEqual(["2026-12-28T10:00:00.000Z", "2026-12-31T10:00:00.000Z", "2027-01-01T10:00:00.000Z"]);
    const at = new Date("2026-12-28T10:00:00Z");
    expect(afterSend({ step: 0 }, steps, S, at)).toEqual({ step: 1, status: "active", nextAt: "2026-12-31T10:00:00.000Z", endedAt: null });
    expect(afterSend({ step: 2 }, steps, S, at)).toEqual({ step: 3, status: "finished", nextAt: null, endedAt: at.toISOString() });
  });
});
describe("while someone's away", () => {
  it("finds the day they're back in an automatic reply", () => {
    const on = (text: string, day = "2026-12-22") => awayUntil(text, day);                      // a Tuesday
    const same: [string, string | null][] = [
      ["I'm out of the office until 5 January.", "2027-01-05"], ["Back on Monday 4th January, thanks", "2027-01-04"], ["I return January 6th", "2027-01-06"], ["away from 22/12 to 05/01", "2027-01-05"], ["returning on 05/01/2027", "2027-01-05"],
      ["On leave 23 December until 2 January. For urgent matters call Tom, here 24/7 on 020 7946 0123.", "2027-01-02"], ["I will be back tomorrow", "2026-12-23"], ["Back on Monday", "2026-12-28"], ["Back next Tuesday", "2026-12-29"], ["Out until 2027-01-07 (inclusive)", "2027-01-07"],
      ["Our summer event is on 9 January. I'm away until 3 January", "2027-01-03"], ["I am away from 22 December", null], ["Thank you for your email, I'm travelling", null], ["I'm on parental leave until 1 June 2027", null], ["Out until 31 February", null], ["", null],
      ["I'm away, back soon.\n\nOn Tue, 22 Dec 2026 at 09:00, Ann wrote:\n> let's meet until 8 January", null], ["back 1/14/2027", "2027-01-14"],
    ];
    for (const [text, want] of same) expect(on(text), text).toBe(want);
    const long = "until 5 ".repeat(5000); expect(on(long)).toBeNull();
  });
  it("carries on at the first sending time after it", () => {
    expect(iso(backFrom("2027-01-05", S))).toBe("2027-01-06T09:00:00.000Z");
    expect(iso(backFrom("2027-01-08", S))).toBe("2027-01-11T09:00:00.000Z");
    expect(iso(backFrom("2027-01-08", { ...S, businessDays: false, from: "00:00", to: "24:00" }))).toBe("2027-01-09T00:00:00.000Z");
  });
});
describe("a sequence's rules", () => {
  it("won't publish an email too long to send", () => {
    expect(validateSequence([step("a", 0), step("b", 1, { body: "x".repeat(200_001) })], S)).toEqual([{ stepId: "b", field: "body", message: "Email 2 is too long to send. Keep it under 200,000 characters." }]);
  });
  it("says what's in the way of publishing", () => {
    expect(validateSequence([step("a", 0), step("b", 1, { subject: "", reply: true })], S)).toEqual([]);
    expect(validateSequence([], S).map((p) => p.message)).toEqual(["Add a first email."]);
    expect(validateSequence([step("a", 0, { subject: "", reply: true, body: " " }), step("b", 91)], { ...S, from: "17:00", to: "09:00", timezone: "Mars/Base" }).map((p) => p.field)).toEqual(["body", "subject", "delay", "window", "timezone"]);
  });
  it("says why someone is left out, unsubscribing above all but having no address", () => {
    const q = { email: "a@b.c", unsubscribed: false, bounced: false, active: false, teammate: false, blocked: false };
    expect(enrollSkip(q)).toBeNull();
    expect([enrollSkip({ ...q, email: null, active: true }), enrollSkip({ ...q, unsubscribed: true, active: true }), enrollSkip({ ...q, active: true })]).toEqual(["No email address", "Unsubscribed", "Already in this sequence"]);
  });
  it("counts who's waiting, who had each email and who answered it", () => {
    const e = (status: "active" | "replied" | "finished", at: number) => ({ status, step: at });
    expect(stepProgress({ published: null, steps: [step("a", 0), step("b", 1)] }, [e("active", 0), e("active", 1), e("replied", 1), e("finished", 2)])).toEqual([{ stepId: "a", waiting: 1, sent: 3, replied: 1 }, { stepId: "b", waiting: 1, sent: 1, replied: 0 }]);
  });
});
