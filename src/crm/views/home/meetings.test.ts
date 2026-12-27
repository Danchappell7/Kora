import { describe, expect, it, vi } from "vitest";
import type { Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { attends, meetingsAhead, upcoming } from "./meetings";

const now = new Date("2026-12-26T09:30:00Z");
const at = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
const meet = (id: string, h: number, more: Partial<Interaction> = {}) => ({ id, at: at(h), endsAt: at(h + 1), userId: "u2", participants: [], recordIds: [], ...more }) as unknown as Interaction;
/** Answers as the real one does: the latest `limit` of them before a moment, latest first. */
const backend = (all: Interaction[]) => ({ interactions: vi.fn(async (q: { before?: string; limit?: number }) => [...all].filter((m) => !q.before || m.at < q.before).sort((a, b) => b.at.localeCompare(a.at)).slice(0, q.limit)) });

describe("the week's meetings", () => {
  it("one small request is enough for most", async () => {
    const b = backend([meet("past", -30), ...Array.from({ length: 60 }, (_, i) => meet(`old${i}`, -48 - i)), meet("next", 2)]);
    expect((await meetingsAhead(b, now, at(192))).some((m) => m.id === "next")).toBe(true);
    expect(b.interactions).toHaveBeenCalledTimes(1);
  });
  it("a busy team: read back until now, so the very next one is never missing, even at a crowded minute", async () => {
    const busy = Array.from({ length: 400 }, (_, i) => meet(`m${i}`, 1 + Math.floor(i / 40)));    // forty at the same time, every hour
    const got = await meetingsAhead(backend(busy), now, at(192));
    expect(got).toHaveLength(400);
    expect(upcoming(got, now)[0].at).toBe(at(1));
  });
  it("leaves out what's over, keeps what's on now", () => {
    expect(upcoming([meet("over", -3), meet("on", -0.5), meet("soon", 1)], now).map((m) => m.id)).toEqual(["on", "soon"]);
  });
  it("someone is going when it's theirs, or they're invited at any of their addresses", () => {
    const mine = new Set(["me@x.test", "me@work.test"]);
    expect(attends(meet("a", 1, { userId: "me" }), "me", mine)).toBe(true);
    expect(attends(meet("b", 1, { participants: [{ email: "Me@Work.test", name: "" }] }), "me", mine)).toBe(true);
    expect(attends(meet("c", 1), "me", mine)).toBe(false);
  });
});
