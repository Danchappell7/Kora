import { describe, expect, it } from "vitest";
import type { CrmFile, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { readLink, linkOf } from "./files";
import { peopleIn, pictureOf, pictureProblem, recordsIn, toEditor, toStored } from "./noteBody";
import { eachOf } from "./taskBulk";
import { readRepeatingTask } from "./taskRepeat";
import { buildTimeline } from "./timelineModel";

const REC = "/crm/o/companies/2b1f6d1e-0000-4000-8000-000000000001", FILE = "crm-file:2b1f6d1e-0000-4000-8000-0000000000f1";
const body = [
  { id: "a", type: "p", spans: [{ text: "Ask " }, { text: "Castleford", href: REC }, { text: " and " }, { text: "@Sana", mention: "u2" }] },
  { id: "b", type: "p", spans: [{ text: "plan.png", href: FILE }] },
  { id: "c", type: "p", spans: [{ text: "site", href: "https://example.com" }] },
];

describe("a note's body", () => {
  it("carries records and pictures through writing and back, and keeps which record, never its name", () => {
    const e = toEditor(body), kept = body.map((b) => ({ ...b, spans: b.spans.map((s) => (s.href === REC ? { ...s, text: "a record" } : s)) }));
    expect(recordsIn(e)).toEqual(["2b1f6d1e-0000-4000-8000-000000000001"]);
    expect(peopleIn(e)).toEqual(["u2"]);
    expect(pictureOf(e[1])).toEqual({ id: "2b1f6d1e-0000-4000-8000-0000000000f1", name: "plan.png" });
    expect(pictureOf(e[0])).toBeNull();
    expect(toStored(e)).toEqual(kept);
    expect(JSON.stringify(toStored(e))).not.toContain("Castleford");
    expect(toEditor(e)).toEqual(e);
  });
  it("lets no other kind of address in", () => {
    const bad = ["javascript:alert(1)", "/crm/o/../../x", "/crm/settings", "crm-file:<img>", "//evil.example/crm/o/a/b"];
    for (const href of bad) expect(toEditor([{ id: "x", type: "p", spans: [{ text: "t", href }] }])[0].spans![0]).toEqual({ text: "t" });
    expect(toEditor("nonsense")).toEqual([]);
  });
  it("says why a picture can't go in", () => {
    const f = (type: string, size = 10) => ({ name: "x", type, size });
    expect(pictureProblem(f("image/png"))).toBeNull();
    expect(pictureProblem(f("image/svg+xml"))).toMatch(/PNG, JPG/);
    expect(pictureProblem(f("image/png", 11 * 1024 * 1024))).toMatch(/10 MB/);
    expect(pictureProblem(f("image/png", 0))).toMatch(/empty/);
  });
});

describe("a link among the files", () => {
  it("takes a web address, however it's typed, and nothing else", () => {
    expect(readLink("example.com/deck")).toBe("https://example.com/deck");
    expect(readLink(" https://docs.example.com/a?b=1 ")).toBe("https://docs.example.com/a?b=1");
    for (const bad of ["", "hello", "javascript:alert(1)", "ftp://x.com", "data:text/html,x"]) expect(readLink(bad), bad).toBeNull();
    expect(linkOf({ url: "javascript:alert(1)" } as CrmFile)).toBeNull();
  });
});

describe("many at once", () => {
  it("runs five at a time and gives back what failed", async () => {
    let now = 0, most = 0;
    const failed = await eachOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 5, async (n) => { most = Math.max(most, ++now); await Promise.resolve(); now--; if (n === 7) throw new Error("no"); });
    expect(most).toBe(5);
    expect(failed.map((f) => f.item)).toEqual([7]);
  });
});

describe("the timeline", () => {
  it("shows other activity as its own kind, and can narrow to one of the workspace's", () => {
    const i = (id: string, kindId: string | null): Interaction => ({ id, workspaceId: "w", kind: "other", at: "2026-04-01T10:00:00Z", endsAt: null, title: id, snippet: null, body: null, outcome: null, participants: [], recordIds: ["r"], userId: "u", mailboxId: null, threadId: null, share: "full", kindId, createdAt: "2026-04-01T10:00:00Z" } as unknown as Interaction);
    const s = { interactions: [i("a", null), i("b", "k1")], interactionsDone: true, changes: [], changesDone: true, calls: [], notes: [], tasks: [], files: [], comments: [] } as Parameters<typeof buildTimeline>[0];
    const all = buildTimeline(s, new Set(["activity"] as const));
    expect(all.map((x) => x.kind)).toEqual(["activity", "activity"]);
    expect(buildTimeline(s, new Set(["activity"] as const), new Set(["k1"]))).toHaveLength(1);
  });
});

describe("a task that comes round again", () => {
  const read = (t: string) => readRepeatingTask(t, { today: new Date(2026, 11, 23, 9), members: [{ id: "s", name: "Sana Rao" }] });
  it("reads how often out of what's typed", () => {
    expect(read("Chase the invoice every monday")).toMatchObject({ title: "Chase the invoice", dueDate: "2026-12-28", recurrence: "weekly" });
    expect(read("Chase the invoice every monday").dueLabel).toMatch(/^Every week from Mon/);
    expect(read("Send the pricing tomorrow")).toMatchObject({ title: "Send the pricing", dueDate: "2026-12-24", recurrence: "none" });
    expect(read("every monday").recurrence).toBe("none");
  });
});
