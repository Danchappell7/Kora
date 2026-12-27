import { describe, expect, it } from "vitest";
import type { Attribute, Row } from "../../../../supabase/functions/_shared/crm/types";
import { needsAttention } from "./attention";

const now = new Date("2026-12-26T12:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const stage = { id: "s", type: "status", config: { options: [
  { id: "lead", title: "Lead", color: "blue", outcome: "open" }, { id: "prop", title: "Proposal", color: "teal", targetDays: 7, outcome: "open" }, { id: "won", title: "Won", color: "green", outcome: "won" },
] } } as unknown as Attribute;
const row = (name: string, v: string | null) => ({ record: { id: name, name, values: { s: v } }, entry: null }) as unknown as Row;

describe("deals that need a look", () => {
  const since: Record<string, string> = { late: ago(20), fresh: ago(3), won: ago(90) };
  const touched: Record<string, string> = { late: ago(1), fresh: ago(1), quiet: ago(30), won: ago(90), chatty: ago(2) };
  const got = needsAttention([row("fresh", "prop"), row("quiet", "lead"), row("late", "prop"), row("won", "won"), row("chatty", "lead"), row("none", null)], stage,
    { now, since: (r) => since[r.record.name] ?? null, touched: (r) => touched[r.record.name] ?? null });
  it("are the ones past their stage's target or gone quiet, furthest past first; never a won one", () => {
    expect(got.map((x) => [x.row.record.name, x.kind, x.days])).toEqual([["late", "stage", 20], ["quiet", "quiet", 30]]);
  });
});
