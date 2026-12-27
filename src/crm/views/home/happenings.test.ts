import { describe, expect, it } from "vitest";
import type { Change, CrmNote, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { happenings } from "./happenings";

const now = new Date("2026-12-26T12:00:00.000Z"), ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const met = (id: string, h: number, o: Partial<Interaction> = {}) => ({ id, kind: "email", direction: "in", at: ago(h), endsAt: null, title: `Subject ${id}`, userId: "u1", threadId: id, participants: [{ email: "zara@x.example", name: "Zara" }, { email: "me@us.example", name: "Me" }], recordIds: ["r1"], ...o }) as Interaction;
const change = (id: number, h: number, o: Partial<Change>) => ({ id, recordId: "d1", entryId: null, attributeId: null, kind: "created", old: null, new: null, actor: "u1", source: "person", at: ago(h), ...o }) as Change;
const note = (id: string, h: number) => ({ id, recordId: "r1", title: "", text: "Said yes in principle", createdBy: "u1", createdAt: ago(h), updatedAt: ago(h) }) as CrmNote;
const run = (q: Partial<Parameters<typeof happenings>[0]>, limit = 8) => happenings({ interactions: [], notes: [], changes: [], stageAttr: "stage", now, ours: new Set(["me@us.example"]), ...q }, limit);

describe("latest activity", () => {
  it("is newest first, names the other side, and shows a conversation once", () => {
    const got = run({ interactions: [met("a", 5, { threadId: "t" }), met("b", 2, { threadId: "t" }), met("c", 3, { kind: "meeting", endsAt: ago(2.5) })], notes: [note("n", 1)] });
    expect(got.map((x) => x.key)).toEqual(["n:n", "i:b", "i:c"]);
    expect(got[1].people).toEqual([{ email: "zara@x.example", name: "Zara" }]);
    expect(got[0].title).toBe("Said yes in principle");
  });
  it("leaves out what's private, still to come, or came in by the hundred", () => {
    expect(run({
      interactions: [met("private", 1, { title: null }), met("on now", 1, { kind: "meeting", endsAt: ago(-1) })],
      changes: [change(1, 1, { source: "import" }), change(2, 1, { source: "email" })],
    })).toEqual([]);
  });
  it("says where a deal ended up, once, and not that a new one has a stage", () => {
    const got = run({ changes: [
      change(1, 9, {}), change(2, 9, { kind: "value", attributeId: "stage", new: "lead" }),
      change(3, 4, { kind: "value", attributeId: "stage", old: "lead", new: "talks" }), change(4, 3, { kind: "value", attributeId: "stage", old: "talks", new: "won" }),
      change(5, 2, { kind: "value", attributeId: "value", old: 1, new: 2 }),
    ] });
    expect(got.map((x) => [x.kind, x.stageId])).toEqual([["stage", "won"], ["created", undefined]]);
  });
  it("says nothing of a deal dropped on the wrong stage and put straight back", () => {
    const slip = [change(1, 3, { kind: "value", attributeId: "stage", old: "lead", new: "won" }), change(2, 3 - 1 / 3600, { kind: "value", attributeId: "stage", old: "won", new: "lead" })];
    expect(run({ changes: slip })).toEqual([]);
    expect(run({ changes: [slip[0], { ...slip[1], at: ago(2) }] }).map((x) => x.stageId)).toEqual(["lead"]);
  });
  it("doesn't let a full inbox push everything else off", () => {
    const interactions = Array.from({ length: 30 }, (_, i) => met(`e${i}`, 1 + i / 10));
    const kinds = run({ interactions, notes: [1, 2, 3, 4, 5].map((n) => note(`n${n}`, 50 + n)) }).map((x) => x.kind);
    expect(kinds.filter((k) => k === "email")).toHaveLength(4);
    expect(run({ interactions }).length).toBe(8);
    expect(run({ interactions, notes: [note("old", 24 * 40)] }).every((x) => x.kind === "email")).toBe(true);
  });
});
