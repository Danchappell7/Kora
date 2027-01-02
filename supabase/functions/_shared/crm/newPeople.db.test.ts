// @vitest-environment node
// The crm function for somebody who came by themselves (0068), on the real database: the AI and what a workflow sends
// out of Kanbo wait until they're approved, each with its own sentence; everything else works.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyFile, migrationFiles, type Pg } from "../../../tests/pglite/harness.ts";
import { act, problem } from "./serverActions.ts";
import { client, crmDatabase, hasPglite, team, World } from "./serverTestkit.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!hasPglite)("the crm function for somebody new", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await crmDatabase(); for (const f of migrationFiles()) if (/^006[45678]/.test(f)) await applyFile(pg, f); }, 120_000);
  afterAll(async () => { await pg?.close(); });

  it("the AI, a web address and email from a workflow are closed until they're approved, then open", async () => {
    const w = new World(), t = await team(pg, { ann: "owner", bob: "member" }), d = w.deps(pg), ann = t.people.ann;
    const as = (action: string, args: object) => act(d, { userId: ann, db: client(pg, ann) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
    const block = (type: string, config: object) => ({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type, config, next: {} } } });
    w.sites["https://api.one.com/"] = { body: "{}", type: "application/json" };
    const run = async (graph: object) => {
      const id = (await pg.query<{ id: string }>("insert into crm_workflows (workspace_id, name, draft, published, enabled, version, created_by, published_by) values ($1::uuid, 'Flow', $2::jsonb, $2::jsonb, true, 1, $3::uuid, $3::uuid) returning id::text as id", [t.ws, JSON.stringify(graph), ann])).rows[0].id;
      await as("runWorkflow", { id, on: {} }); await w.settle();
      const r = (await pg.query<Any>("select status, error from crm_workflow_runs where workflow_id = $1::uuid", [id])).rows[0];
      return r.error ?? r.status;
    };
    const all = async () => [
      await run(block("http_request", { method: "GET", url: "https://api.one.com/", headers: [], body: "" })),
      await run(block("email_team", { userIds: [t.people.bob], subject: "Round-up", body: "Hi" })),
      await run(block("ai_prompt", { prompt: "Say hello", output: "text" })),
      await run(block("notify", { to: [t.people.bob], title: "Hi", body: "" })),
    ];
    await pg.query("insert into public.door_people (user_id, address, how) values ($1::uuid, 'x', 'self') on conflict (user_id) do update set approved_at = null", [ann]);
    const asked = await as("ask", { messages: [{ role: "user", text: "Hello?" }] }).catch((e: unknown) => problem(e));
    expect(asked).toMatchObject({ status: 403, body: { error: "CRM_FORBIDDEN", message: expect.stringMatching(/You can ask for that in Settings, under Account\.$/) } });
    expect(await all()).toEqual([expect.stringMatching(/Settings, under Account\.$/), expect.stringMatching(/Settings, under Account\.$/), expect.stringMatching(/Settings, under Account\.$/), "done"]);
    expect([w.asked, w.emails, w.requests.filter((r) => r.includes("api.one.com"))]).toEqual([[], [], []]);

    await pg.query("select public.door_approve($1::uuid)", [ann]);
    w.claude = ['{"answer":"hello"}'];
    expect(await all()).toEqual(["done", "done", "done", "done"]);
    expect([w.asked.length, w.emails.length, w.requests.filter((r) => r.includes("api.one.com")).length]).toEqual([1, 1, 1]);
  }, 60_000);
});
