// @vitest-environment node
// The crm function's AI, asked from the phone app (from: "phone"), on the real database files (0062 with 0064 in it) and a pretend Claude:
// only with that person's own yes. The website's requests are as they were. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDatabase, migrationFiles, type Pg } from "../../../tests/pglite/harness.ts";
import { NO_YES } from "../aiYes.ts";
import { act, ACTIONS, problem } from "./serverActions.ts";
import { client, hasPglite, team, World } from "./serverTestkit.ts";
import type { CrmRecord } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const SITE = { body: `<html><head><title>Gantry Works</title><meta name="description" content="Cranes and hoists"></head><body><a href="https://www.linkedin.com/company/gantry">LinkedIn</a></body></html>` };

describe.skipIf(!hasPglite)("the CRM's AI, from the phone app", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || /^006[1234]/.test(f))); }, 120_000);
  afterAll(async () => { await pg?.close(); });

  async function setup() {
    const w = new World(), t = await team(pg, { ann: "owner", bob: "member" }), d = w.deps(pg), db = (who: string) => client(pg, t.people[who]);
    const as = (who: string) => (action: string, args: object = {}) => act(d, { userId: t.people[who], db: db(who) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
    const { data, error } = await db("ann").rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_source: "person", p_rows: [{ values: { [t.attr("companies", "name")]: "Gantry Works", [t.attr("companies", "domains")]: ["acme.com"] } }] });
    if (error) throw new Error(error.message);
    return { w, as, db, gantry: data.saved[0] as CrmRecord };
  }
  const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return `${(e as Any).code}: ${(e as Error).message}`; } return "it worked"; };
  const yes = (c: Any, version: string | null = "2026-12-31") => c.rpc("agree_to", { p_what: "ai", p_version: version });
  const ask = { messages: [{ role: "user", text: "Who have we met?" }] };

  it("is refused without their yes, before Claude hears a word; with it, it answers; taken back, it's refused again", async () => {
    const { w, as, db, gantry } = await setup();
    for (const [action, args] of [["ask", ask], ["summarizeRecord", { recordId: gantry.id }], ["draftEmail", { instruction: "Say hello", recordId: gantry.id }], ["fillAttribute", {}], ["research", {}], ["summarizeCall", {}], ["followUp", {}], ["draftWorkflow", {}]] as const)
      expect([action, await fail(as("ann")(action, { ...args, from: "phone" }))]).toEqual([action, `CRM_FORBIDDEN: ${NO_YES}`]);
    expect(w.asked).toEqual([]);
    expect(problem(await as("ann")("ask", { ...ask, from: "phone" }).catch((e) => e))).toMatchObject({ status: 403, body: { error: "CRM_FORBIDDEN", message: NO_YES, detail: { why: "ai_consent" } } });      // (so the app looks at its switch)
    await yes(db("bob")); expect(await fail(as("ann")("ask", { ...ask, from: "phone" }))).toMatch(/^CRM_FORBIDDEN/);      // (a teammate's yes is theirs)
    expect((await yes(db("ann"))).error).toBeNull();
    w.claude = ["Nobody yet."]; expect(await fail(as("ann")("ask", { ...ask, from: "phone" }))).toBe("it worked"); expect(w.asked).toHaveLength(1);
    await yes(db("ann"), null); expect(await fail(as("ann")("ask", { ...ask, from: "phone" }))).toMatch(/^CRM_FORBIDDEN/);
  }, 60_000);

  it("the website is asked for nothing, and what needs no AI works from the phone", async () => {
    const { w, as, gantry } = await setup();
    w.claude = ["Nobody yet."]; expect(await fail(as("ann")("ask", ask))).toBe("it worked");
    for (const a of ["mailAccounts", "pump"]) expect([a, await fail(as("ann")(a, { from: "phone" }))]).toEqual([a, "it worked"]);
    await w.settle();
    w.sites["https://acme.com/"] = SITE; w.asked = [];
    expect(await as("ann")("enrich", { recordIds: [gantry.id], from: "phone" })).toMatchObject({ done: 1 });               // (from its own website, without the AI)
    expect(w.asked).toEqual([]);
  }, 60_000);

  it("every action is either on the list or looked at here: one that's new has to say which", () => {
    const withoutAi = ["enrich", "pump", "forgetPerson", "webhookUrl", "runWorkflow", "retryRun", "answerRun", "cancelRun", "cancelRuns", "mailAccounts", "saveMailbox", "removeMailbox", "syncMailbox", "thread", "shareInteraction", "requestAccess",
      "sendEmail", "sendMass", "cancelEmail", "retryEmail", "enroll", "updateEnrollment", "attachment", "sendAsAddresses", "olderEmail"];
    expect(Object.keys(ACTIONS).filter((a) => !withoutAi.includes(a)).sort()).toEqual(["ask", "draftEmail", "draftWorkflow", "fillAttribute", "followUp", "research", "summarizeCall", "summarizeRecord"]);
  });
});
