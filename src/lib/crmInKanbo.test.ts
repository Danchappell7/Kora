/* What Kanbo's own pages ask of the CRM: nothing until crmReady() has said it's there, then one read for everything the
   sidebar and the people pickers need, and a task's records only as far as this person may open them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceMember } from "../data/types";

type Answer = { data: unknown; error: unknown; status: number };
const h = vi.hoisted(() => ({ there: true, asked: [] as string[], answers: {} as Record<string, unknown> }));
vi.mock("./crmReady", () => ({ crmThere: async () => { h.asked.push("there?"); return h.there; }, carryCrmLinks: async (...a: unknown[]) => { h.asked.push(`carry ${a[0]} ${a[1]}`); await a[2]; } }));
vi.mock("./supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from(table: string) {
      let q = table;
      const ask: Record<string, unknown> = { then: (ok: (a: Answer) => unknown) => { h.asked.push(q); return Promise.resolve(h.answers[table] as Answer).then(ok); } };
      for (const m of ["select", "is", "limit", "eq"]) ask[m] = (...a: unknown[]) => { q += ` ${m}(${a.map((x) => JSON.stringify(x)).join(",")})`; return ask; };
      return ask;
    },
  },
}));
import { carryAbout, crmsHere, onAbout, taskAbout } from "./crmInKanbo";
import { keptOut, noteCrmProjects } from "./projectAccess";

const ok = (data: unknown): Answer => ({ data, error: null, status: 200 });
const person = (userId: string, role: WorkspaceMember["role"], workspaceId = "w1"): WorkspaceMember => ({ id: `wm-${userId}-${workspaceId}`, workspaceId, userId, email: `${userId}@x.co`, name: userId, role, status: "active" });
const TEAM = [person("dana", "owner"), person("gus", "guest"), person("gus", "member", "w2")];
const T = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { h.there = true; h.asked = []; h.answers = {}; noteCrmProjects(new Map()); });

describe("the CRMs someone can open", () => {
  it("reads none of its tables until it's there", async () => {
    h.there = false;
    expect(await crmsHere(TEAM)).toEqual({});
    expect(await taskAbout(T)).toEqual([]);
    expect(h.asked).toEqual(["there?", "there?"]);
  });

  it("one read says which projects are its, past ones too, and how many notifications are unread; guests are kept out of those", async () => {
    h.answers.workspaces = ok([
      { id: "w1", crm_settings: { tasks_project_id: "p-now", past_project_ids: ["p-old"] }, crm_notices: [{ id: "n1" }, { id: "n2" }] },
      { id: "w2", crm_settings: [{ tasks_project_id: null, past_project_ids: null }], crm_notices: [] },
    ]);
    expect(await crmsHere(TEAM)).toEqual({ w1: { projects: ["p-now", "p-old"], unread: 2 }, w2: { projects: [], unread: 0 } });
    expect(h.asked).toHaveLength(2);
    expect(h.asked[1]).toContain("crm_settings!inner(tasks_project_id,past_project_ids),crm_notices(id)");
    expect(h.asked[1]).toContain('is("crm_notices.read_at",null) limit(100,{"referencedTable":"crm_notices"})');
    expect(["p-now", "p-old", "p-other"].map((p) => keptOut("gus", p))).toEqual([true, true, false]);
    expect(keptOut("dana", "p-now")).toBe(false);
  });

  it("gives the same object back while nothing has changed, so nothing is drawn again", async () => {
    const said = (unread: number) => ok([{ id: "w1", crm_settings: { tasks_project_id: "p-now", past_project_ids: [] }, crm_notices: Array.from({ length: unread }, (_, i) => ({ id: i })) }]);
    h.answers.workspaces = said(1);
    const first = await crmsHere(TEAM);
    h.answers.workspaces = said(1);
    expect(await crmsHere(TEAM)).toBe(first);
    expect(await crmsHere([...TEAM, person("ann", "guest")])).not.toBe(first); // (someone else is kept out now)
    h.answers.workspaces = said(2);
    expect((await crmsHere(TEAM))?.w1.unread).toBe(2);
  });

  it("switched off since is none at all; a bad moment is no answer, and what was known stands", async () => {
    h.answers.workspaces = { data: null, error: { code: "PGRST205" }, status: 404 };
    expect(await crmsHere(TEAM)).toEqual({});
    h.answers.workspaces = { data: null, error: { code: "" }, status: 0 };
    expect(await crmsHere(TEAM)).toBeNull();
  });
});

describe("what a task is about", () => {
  const rec = (id: string, name: string | null, at: string, slug = "companies", singular = "Company") => ({ record: { id, name, logo_url: null, created_at: at, object: { slug, singular } } });
  it("is its records in the CRM's own order, each with where it opens", async () => {
    h.answers.crm_task_links = ok([rec("r3", "Priya Shah", "2026-03-01", "people", "Person"), rec("r2", null, "2026-01-01"), rec("r1", "Harbour & Vale", "2026-01-01")]);
    expect(await taskAbout(T)).toEqual([
      { id: "r1", name: "Harbour & Vale", logoUrl: null, slug: "companies", kind: "Company" },
      { id: "r2", name: "", logoUrl: null, slug: "companies", kind: "Company" },
      { id: "r3", name: "Priya Shah", logoUrl: null, slug: "people", kind: "Person" },
    ]);
    // (inner: one the database won't show this person takes its link with it, so there's nothing left to name)
    expect(h.asked[1]).toContain("crm_records!inner(");
    expect(h.asked[1]).toContain(`eq("task_id","${T}")`);
  });
  it("isn't asked of a task that's still being saved, and a bad moment is no answer", async () => {
    expect(await taskAbout("t-123")).toEqual([]);
    expect(h.asked).toEqual([]);
    h.answers.crm_task_links = { data: null, error: { code: "" }, status: 0 };
    expect(await taskAbout(T)).toBeNull();
  });
  it("a repeating task's next one is about the same: whoever has it open is told once it is", async () => {
    const told: string[] = [], off = onAbout((id) => told.push(id));
    let saved!: (id: string | null) => void;
    const done = carryAbout("w1", "old", new Promise((r) => { saved = r; }));
    expect(told).toEqual([]);
    saved("new"); await done;
    expect(h.asked).toEqual(["carry w1 old"]);
    expect(told).toEqual(["new"]);
    await carryAbout("w1", "old", Promise.resolve(null)); // never saved
    off();
    await carryAbout("w1", "old", Promise.resolve("newer"));
    expect(told).toEqual(["new"]);
  });
});
