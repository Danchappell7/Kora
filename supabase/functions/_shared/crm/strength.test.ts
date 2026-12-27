import { describe, expect, it } from "vitest";
import type { Interaction } from "./types.ts";
import { commsFrom, strengthLevel } from "./strength.ts";

const now = new Date("2026-12-26T12:00:00Z");
let n = 0;
const on = (daysAgo: number, kind: Interaction["kind"], direction: Interaction["direction"] = null, more: Partial<Interaction> = {}): Interaction => ({
  id: `i${n++}`, workspaceId: "w", kind, direction, at: new Date(+now - daysAgo * 86_400_000).toISOString(), endsAt: null, title: null, body: null, outcome: null, userId: "ana", share: "full", threadId: null, mailboxId: null, participants: [{ email: "a@x.io", name: "" }, { email: "b@y.io", name: "" }], recordIds: ["r"], createdAt: "", ...more,
});
const strength = (...i: Interaction[]) => commsFrom(i, now).strength;

describe("first, last and next", () => {
  it("finds each, whatever the order", () => {
    const c = commsFrom([on(3, "email", "in"), on(-2, "meeting"), on(40, "email", "out", { userId: "tom" }), on(10, "meeting"), on(-9, "meeting"), on(1, "call"), on(-1, "call")], now);
    const day = (d: number) => new Date(+now - d * 86_400_000).toISOString();
    expect([c.first?.at, c.last?.at, c.next?.at]).toEqual([day(40), day(1), day(-1)]);
    expect([c.firstEmail?.at, c.lastEmail?.at, c.firstMeeting?.at, c.lastMeeting?.at, c.nextMeeting?.at]).toEqual([day(40), day(3), day(10), day(10), day(-2)]);
    expect(c.first).toMatchObject({ userId: "tom", kind: "email" });
  });
  it("gives nothing for nothing, and doesn't count what hasn't happened", () => {
    expect(commsFrom([], now)).toEqual({ strength: 0 });
    const c = commsFrom([on(-3, "meeting")], now);
    expect([c.strength, c.first, c.nextMeeting?.userId, c.strongest]).toEqual([0, undefined, "ana", undefined]);
    expect(commsFrom([on(-0.01, "email", "in"), { ...on(1, "email"), at: "nonsense" }], now)).toEqual({ strength: 0 });
  });
});

describe("strength", () => {
  it("grows with contact and fades with time", () => {
    const month = (from: number) => [on(from, "email", "out"), on(from + 1, "email", "in"), on(from + 6, "email", "out"), on(from + 7, "email", "in"), on(from + 9, "meeting"), on(from + 14, "meeting"), on(from + 15, "email", "in"), on(from + 16, "email", "out"), on(from + 20, "call"), on(from + 24, "meeting")];
    const levels = [0, 30, 90, 150, 300, 600].map((d) => strength(...month(d))!);
    expect(levels[0]).toBe(5);
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeLessThanOrEqual(levels[i - 1]);
    expect(levels[5]).toBe(1);
  });
  it("reads common cases sensibly", () => {
    expect(strength(on(1, "email", "out"), on(1, "email", "in"))).toBe(2);
    expect(strength(on(5, "meeting"))).toBe(3);
    expect(strength(on(1000, "meeting"))).toBe(1);
  });
  it("never calls one-way email more than very weak", () => {
    expect(strength(...Array.from({ length: 60 }, (_, i) => on(i, "email", "out")))).toBe(1);
    expect(strength(...Array.from({ length: 60 }, (_, i) => on(i, "email", "in")))).toBe(1);
    expect(strength(...Array.from({ length: 10 }, (_, i) => on(i, "call", null, { outcome: "No answer" })))).toBe(1);
  });
  it("values a balanced conversation over a lopsided one of the same size", () => {
    const mail = (out: number, back: number) => [...Array.from({ length: out }, () => on(2, "email", "out")), ...Array.from({ length: back }, () => on(2, "email", "in"))];
    expect(strength(...mail(4, 4))!).toBeGreaterThan(strength(...mail(7, 1))!);
  });
  it("discounts a crowd", () => {
    const crowd = Array.from({ length: 60 }, (_, i) => ({ email: `${i}@x.io`, name: "" }));
    expect(strength(on(1, "meeting", null, { participants: crowd }))!).toBeLessThan(strength(on(1, "meeting"))!);
  });
  it("names the closest teammate", () => {
    expect(commsFrom([on(1, "meeting", null, { userId: "tom" }), ...Array.from({ length: 4 }, () => on(1, "email", "out"))], now).strongest).toBe("tom");
    expect(commsFrom([on(1, "other", null, { userId: null })], now).strongest).toBeUndefined();
  });
  it("steps up at its thresholds", () => expect([0, 0.1, 1, 2.5, 6, 12, 99].map((s) => strengthLevel(s))).toEqual([0, 1, 2, 3, 4, 5, 5]));
});
