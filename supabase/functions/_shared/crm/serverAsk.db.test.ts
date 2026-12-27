// @vitest-environment node
// What Ask can look up, on the real database file (0062) with a pretend Claude: how long things have been where they are,
// what moved and when, the figures of a report, and days as the person asking has them. Skipped where PGlite isn't
// installed (supabase/tests/pglite/README.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { runReport } from "./report.ts";
import { act } from "./serverActions.ts";
import { LiveCtx, loadModel } from "./serverDb.ts";
import { client, crmDatabase, hasPglite, team, World } from "./serverTestkit.ts";
import { formatDuration } from "./time.ts";
import type { Change, CrmRecord, Id, Report } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const QUARTER = { unit: "quarter", n: 1, dir: "this" };

describe.skipIf(!hasPglite)("Ask, on the real database", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await crmDatabase(); }, 120_000);
  afterAll(async () => { await pg?.close(); });

  const rows = async (sql: string, ...p: unknown[]) => (await pg.query<Any>(sql, p)).rows;
  async function setup(roles: Parameters<typeof team>[1] = { ann: "owner", bob: "member" }) {
    const w = new World(), t = await team(pg, roles), d = w.deps(pg);
    w.time = Date.parse("2026-12-28T09:00:00Z");
    const as = (name: string) => (action: string, args: object = {}) => act(d, { userId: t.people[name], db: client(pg, t.people[name]) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
    const save = async (object: string, values: Record<string, unknown>): Promise<CrmRecord> => {
      const { data, error } = await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object(object), p_rows: [{ values: Object.fromEntries(Object.entries(values).map(([k, v]) => [t.attr(object, k), v])) }], p_source: "person" });
      if (error) throw new Error(error.message);
      return data.saved[0];
    };
    /** A deal with a past: the stages it has been in, and since when. */
    const deal = async (name: string, past: [stage: string, at: string][], more: Record<string, unknown> = {}): Promise<Id> => {
      const stage = t.attr("deals", "stage"), { id } = await save("deals", { name, owner: t.people.ann, stage: past[past.length - 1][0], ...more });
      await pg.query("update crm_records set created_at = $2::timestamptz where id = $1::uuid", [id, past[0][1]]);
      await pg.query("delete from crm_changes where record_id = $1::uuid and attribute_id = $2::uuid", [id, stage]);
      for (const [i, [to, at]] of past.entries()) await pg.query("insert into crm_changes (workspace_id, object_id, record_id, attribute_id, kind, old_value, new_value, at) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'value', $5::jsonb, $6::jsonb, $7::timestamptz)", [t.ws, t.object("deals"), id, stage, i ? JSON.stringify(past[i - 1][0]) : null, JSON.stringify(to), at]);
      return id;
    };
    /** Claude calls these tools for `who`, and this is what each gave back. */
    const use = async (who: string, tools: [name: string, input: object][], more: object = {}): Promise<Any[]> => {
      let got: Any[] = [];
      w.claude = [{ tools: tools.map(([name, input]) => ({ name, input })) }, (b) => { got = b.messages[b.messages.length - 1].content.map((c: Any) => { try { return JSON.parse(c.content); } catch { return c.content; } }); return "ok"; }];
      await as(who)("ask", { messages: [{ role: "user", text: "?" }], ...more });
      return got;
    };
    const system = () => w.asked[w.asked.length - 1].system.map((s: Any) => s.text).join("\n") as string;
    return { w, t, d, as, save, deal, use, system };
  }
  /** Six deals with a past. Won this quarter: November and December, and Back again until it was lost. In March: March. */
  async function pipeline() {
    const s = await setup();
    const ids = {
      march: await s.deal("March", [["lead", "2026-02-01T10:00:00Z"], ["in-progress", "2026-03-01T10:00:00Z"], ["won", "2026-03-20T10:00:00Z"]], { value: 100_000 }),
      november: await s.deal("November", [["lead", "2026-09-01T10:00:00Z"], ["in-progress", "2026-10-01T10:00:00Z"], ["won", "2026-11-10T10:00:00Z"]], { value: 250 }),
      december: await s.deal("December", [["lead", "2026-11-01T10:00:00Z"], ["won", "2026-12-05T10:00:00Z"]], { value: 1000 }),
      back: await s.deal("Back again", [["lead", "2026-10-01T10:00:00Z"], ["won", "2026-10-15T10:00:00Z"], ["lost", "2026-11-01T10:00:00Z"]], { value: 40 }),
      old: await s.deal("Old", [["lead", "2026-05-01T10:00:00Z"], ["in-progress", "2026-06-01T10:00:00Z"]], { value: 10 }),
      newer: await s.deal("Newer", [["in-progress", "2026-12-01T10:00:00Z"]], { value: 20 }),
    };
    return { ...s, ids };
  }

  describe("stages", () => {
    it("knows how long each has been where it is", async () => {
      const { use, system, save, t, ids } = await pipeline();
      const acme = await save("companies", { name: "Acme" });
      await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("deals"), p_source: "person", p_rows: [{ id: ids.old, values: { [t.attr("deals", "associated_company")]: [acme.id] } }] });
      const progress = { field: "stage", op: "is", value: "In progress" };
      const got = await use("bob", [
        ["query_records", { object: "deals", where: [progress], show: ["time_in_stage"], sort: { field: "time_in_stage", dir: "desc" } }],
        ["query_records", { object: "deals", where: [progress, { field: "Time in stage", op: "gt", value: 30 }] }],
        ["count_and_total", { object: "deals", where: [progress], calc: "avg", field: "time in stage" }],
        ["query_records", { object: "companies", show: ["associated_deals.time_in_stage"] }],
        ["read_record", { id: ids.newer }],
        ["count_and_total", { object: "deals", calc: "sum", field: "time_in_stage", chance: { field: "stage", percent: { Lead: 50 } } }],
        ["query_records", { object: "deals", show: ["time_in_owner"] }],
        ["query_records", { object: "deals", where: [{ field: "time_in_stage", op: "over_target" }] }],
      ]);
      expect(got[0].rows.map((r: Any) => [r.name, r.time_in_stage])).toEqual([["Old", "209 days"], ["Newer", "26 days"]]);
      expect(got[1].rows.map((r: Any) => r.name)).toEqual(["Old"]);
      expect(got[2]).toEqual({ records: 2, avg: "118.4 days" });
      expect(got[3].rows).toEqual([{ id: acme.id, name: "Acme", "associated_deals.time_in_stage": "209 days" }]);
      expect(got[4]).toMatchObject({ name: "Newer", time_in_stage: "26 days" });
      expect(got[5]).toMatch(/chance takes a field/);
      expect(got[6]).toMatch(/There's no field called time_in_owner\. There are: .*time_in_stage/);
      expect(system()).toMatch(/"time_in_stage":"[^"]*days/);
      // over a stage's own target: 30 days for In progress, as a new workspace has it
      expect(got[7].rows.map((r: Any) => r.name)).toEqual(["Old"]);
    }, 60_000);

    it("counts what was won in a period by when it was won, not by when it was last changed", async () => {
      const { use, t, save, ids } = await pipeline();
      const [march] = await rows("select id from crm_records where id = $1::uuid", ids.march);
      await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("deals"), p_source: "person", p_rows: [{ id: march.id, values: { [t.attr("deals", "owner")]: t.people.bob } }] });
      const acme = await save("companies", { name: "Acme" });
      await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("deals"), p_source: "person", p_rows: [{ id: ids.december, values: { [t.attr("deals", "associated_company")]: [acme.id] } }] });
      await save("companies", { name: "Nobody" });
      const count = (...where: object[]): [string, object] => ["count_and_total", { object: "deals", calc: "sum", field: "value", where }];
      const got = await use("bob", [
        count({ field: "stage", op: "moved_to", value: "Won", during: QUARTER }),
        count({ field: "stage", op: "was", value: "Won", during: QUARTER }),
        count({ field: "stage", op: "moved_to", value: ["Won"], during: { from: "2026-03-01", to: "2026-03-31" } }),
        count({ field: "stage", op: "moved_to", value: ["Won", "Lost"], during: { from: "2026-11-01" } }),
        count({ field: "stage", op: "moved_to", value: "Won" }),
        count({ field: "stage", op: "moved_to", value: "Won", during: QUARTER }, { field: "owner", op: "is", value: "Bob" }),
        count({ field: "stage", op: "was", value: "Lead", during: QUARTER }),
        count({ field: "stage", op: "was", value: "Lead" }),
        count({ field: "stage", op: "moved_to", value: "Won", during: { unit: "month", n: 1, dir: "previous" } }),
        ["count_and_total", { object: "deals", calc: "count", match: "any", where: [{ field: "stage", op: "moved_to", value: "Won", during: QUARTER }, { field: "name", op: "is", value: "Old" }] }],
        ["query_records", { object: "companies", where: [{ field: "associated_deals.stage", op: "moved_to", value: "Won", during: QUARTER }] }],
      ]);
      expect(got.slice(0, 6)).toEqual([{ records: 2, sum: "£1,250" }, { records: 4, sum: "£101,290" }, { records: 1, sum: "£100,000" }, { records: 3, sum: "£1,290" }, { records: 3, sum: "£101,250" }, { records: 0, sum: "£0" }]);
      // three were still leads for some of this quarter, five ever were; all of November is last month
      expect(got.slice(6, 9).map((r) => r.records)).toEqual([3, 5, 1]);
      expect(got[9]).toEqual({ records: 3 });
      expect(got[10].rows.map((r: Any) => r.name)).toEqual(["Acme"]);
    }, 60_000);

    it("counts one moved to Won by mistake as won nowhere, once it's back", async () => {
      const { deal, use } = await setup();
      await deal("Slip", [["lead", "2026-12-01T10:00:00Z"], ["won", "2026-12-20T10:00:00Z"], ["lead", "2026-12-20T10:05:00Z"]], { value: 93_750 });
      await deal("Won", [["lead", "2026-12-01T10:00:00Z"], ["won", "2026-12-20T10:00:00Z"]], { value: 100 });
      const got = await use("ann", [["stage_report", { object: "deals", kind: "stage_changes", during: QUARTER, field: "value" }], ["count_and_total", { object: "deals", calc: "sum", field: "value", where: [{ field: "stage", op: "moved_to", value: "Won", during: QUARTER }] }]]);
      expect(got).toEqual([expect.objectContaining({ records: 1, sum: "£100" }), { records: 1, sum: "£100" }]);
    }, 60_000);

    it("finds who hasn't been spoken to since a day, those never spoken to among them", async () => {
      const { use, save, system, w } = await setup();
      for (const [name, close_date] of [["Long ago", "2026-05-01"], ["Never", null], ["Lately", "2026-12-20"]] as const) await save("deals", { name, stage: "lead", ...(close_date ? { close_date } : {}) });
      const names = (r: Any) => r.rows.map((x: Any) => x.name).sort(), ask = (op: string, ...more: object[]): [string, object] => ["query_records", { object: "deals", where: [{ field: "close_date", op, value: "2026-11-26" }, ...more] }];
      const got = await use("ann", [ask("before"), ask("before_or_empty"), ask("before_or_empty", { field: "name", op: "is", value: "Never" }), ["query_records", { object: "deals", where: [{ field: "name", op: "before_or_empty", value: "x" }] }]]);
      expect(got.slice(0, 3).map(names)).toEqual([["Long ago"], ["Long ago", "Never"], ["Never"]]);
      expect(got[3]).toMatch(/can't be asked/);
      expect(system()).toBeTruthy(); expect(JSON.stringify(w.asked[0].tools)).toContain("use that for who hasn't been spoken to since a day");
    }, 60_000);

    it("says how a period is given, whatever it was handed", async () => {
      const { use } = await pipeline();
      const ask = (w: object): [string, object] => ["count_and_total", { object: "deals", calc: "count", where: [w] }];
      const got = await use("ann", [
        ask({ field: "stage", op: "within", value: QUARTER }),
        ask({ field: "stage", op: "moved_to", value: "Won", during: { unit: "fortnight", n: 1, dir: "this" } }),
        ask({ field: "stage", op: "was", value: "Won", during: "this quarter" }),
        ask({ field: "created", op: "within", value: { unit: "month" } }),
        ask({ field: "created", op: "within", value: "2026-12" }),
        ask({ field: "stage", op: "was", value: ["Won", QUARTER] }),
        ask({ field: "name", op: "moved_to", value: "Won", during: QUARTER }),
        ask({ field: "stage", op: "moved_to", value: "Nowhere", during: QUARTER }),
        ask({ field: "created", op: "within", value: { from: "2026-12-01", to: "2026-12-31" } }),
      ]);
      expect(got[0]).toMatch(/moved_to.*during/);
      for (const i of [1, 2, 3, 4]) expect(got[i]).toMatch(/^Give the period as/);
      expect(got[5]).toEqual({ records: 4 });
      expect(got[6]).toMatch(/moved_to is for a stage/);
      expect(got[7]).toMatch(/Stage has no option called Nowhere/);
      expect(got[8]).toEqual({ records: 1 });
    }, 60_000);

    it("gives stage changes, the funnel and time in each stage as the reports page works them out", async () => {
      const { use, t, d } = await pipeline();
      const got = await use("bob", [
        ["stage_report", { object: "deals", kind: "stage_changes", during: QUARTER, field: "value", compare: true }],
        ["stage_report", { object: "deals", kind: "stage_changes", stages: ["Won", "Lost"], during: { from: "2026-10-01", to: "2026-12-31" }, by: "month" }],
        ["stage_report", { object: "deals", kind: "stage_changes", stages: ["Won", "Lost"], during: QUARTER, split_by: "owner" }],
        ["stage_report", { object: "deals", kind: "stage_changes", stages: ["Won", "Lost"], during: QUARTER }],
        ["stage_report", { object: "deals", kind: "funnel" }],
        ["stage_report", { object: "deals", kind: "time_in_stage" }],
        ["stage_report", { object: "deals", kind: "time_in_stage", stages: ["Lead"], stat: "longest", where: [{ field: "stage", op: "is", value: "Won" }] }],
        ["stage_report", { object: "people", kind: "funnel" }],
        ["stage_report", { object: "deals", kind: "stage_changes", stages: ["Nowhere"] }],
        ["stage_report", { object: "deals", kind: "stage_changes", field: "name" }],
        ["stage_report", { object: "deals", kind: "funnel", split_by: "created" }],
        ["stage_report", { object: "deals", kind: "stage_changes", during: { unit: "quarter", n: 1, dir: "previous" } }],
      ]);
      expect(got[0]).toMatchObject({ stages: "Won", period: "this quarter (1 Oct 2026 to 31 Dec 2026)", period_before: "1 Jul 2026 to 30 Sep 2026", records: 2, records_before: 0, sum: "£1,250", sum_before: "£0" });
      expect(got[1].rows).toEqual([{ when: "Nov 2026", stage: "Won", records: 1 }, { when: "Nov 2026", stage: "Lost", records: 1 }, { when: "Dec 2026", stage: "Won", records: 1 }]);
      expect(got[2].rows).toEqual([{ group: "Ann Test", stage: "Won", records: 2 }, { group: "Ann Test", stage: "Lost", records: 1 }]);
      expect(got[3]).toMatchObject({ records: 3, rows: [{ stage: "Won", records: 2 }, { stage: "Lost", records: 1 }] });
      expect(got[4].rows).toEqual([{ stage: "Lead", records: 6, of_first: "100%", of_stage_before: "100%" }, { stage: "In progress", records: 6, of_first: "100%", of_stage_before: "100%" }, { stage: "Won", records: 4, of_first: "66.7%", of_stage_before: "66.7%" }]);
      // and the very figures runReport gives over the same rows
      const stage = t.attr("deals", "stage"), model = await loadModel(d.admin, t.ws), ctx = new LiveCtx(d.admin, model, null, d.now());
      const data = { rows: (await rows("select id::text, workspace_id::text as \"workspaceId\", object_id::text as \"objectId\", name, \"values\", created_at, updated_at from crm_records where object_id = $1::uuid", t.object("deals"))).map((r) => ({ record: { ...r, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() } as CrmRecord, entry: null })),
        changes: (await rows("select id, record_id::text as \"recordId\", attribute_id::text as \"attributeId\", old_value as old, new_value as new, at from crm_changes where attribute_id = $1::uuid", stage)).map((c) => ({ ...c, id: Number(c.id), entryId: null, at: c.at.toISOString() }) as Change) };
      const report = { type: "time_in_stage", config: { source: { objectId: t.object("deals") }, filter: null, metric: { fn: "count" }, status: stage, chart: "bar" } } as Pick<Report, "type" | "config">, r = runReport(report, data, { attrs: ctx.attrs, objects: ctx.objects, record: () => undefined, me: null, now: d.now(), tz: "Europe/London", currency: "GBP", memberName: () => undefined });
      expect(got[5].rows).toEqual(r.categories.map((c, i) => ({ stage: c.label, records: r.recordIds[0][i].length, average: formatDuration(r.values[0][i]!), target: `${{ lead: 14, "in-progress": 30 }[c.key]} days` })));
      expect(got[5].rows.map((x: Any) => x.stage)).toEqual(["Lead", "In progress"]);
      expect(got[6]).toMatchObject({ rows: [{ stage: "Lead", longest: "34 days", records: 3 }] });
      expect(got[7]).toMatch(/has no stage/);
      expect(got[8]).toMatch(/Stage has no option called Nowhere/);
      expect(got[9]).toMatch(/Name can't be asked for its sum/);
      expect(got[10]).toMatch(/split_by takes a field that isn't a date/);
      expect(got[11]).toMatchObject({ period: expect.stringMatching(/ quarter \(1 Jul 2026 to 30 Sep 2026\)$/), records: 0 });
    }, 60_000);

    it("shows nothing of deals this person can't open", async () => {
      const { use, t, system } = await pipeline();
      await pg.query("update crm_objects set access = '{\"workspace\":0,\"members\":{}}' where id = $1::uuid", [t.object("deals")]);
      const got = await use("bob", [["stage_report", { object: "deals", kind: "stage_changes" }], ["query_records", { object: "companies", show: ["associated_deals.time_in_stage"] }], ["query_records", { object: "companies", where: [{ field: "associated_deals.stage", op: "moved_to", value: "Won" }] }]]);
      expect(got[0]).toMatch(/There's no object called deals/);
      expect(got[1]).toMatch(/There's no field called/); expect(got[2]).toMatch(/There's no field called/);
      expect(system()).not.toContain("time_in_stage\":");
    }, 60_000);

    it("reads a whole object's history once, not a few records at a time", async () => {
      const { t, d, ids } = await pipeline();
      const model = await loadModel(d.admin, t.ws), ctx = new LiveCtx(d.admin, model, null, d.now()), stage = t.attr("deals", "stage");
      const one = async (id: Id) => { const [r] = await rows("select id::text, object_id::text as \"objectId\", \"values\", created_at, updated_at from crm_records where id = $1::uuid", id); return { record: { ...r, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() } as CrmRecord, entry: null }; };
      const old = await one(ids.old), many = [old, ...Array.from({ length: 2000 }, () => ({ record: { ...old.record, id: crypto.randomUUID() as Id }, entry: null }))];
      const calls = (d.admin as unknown as { calls: string[] }).calls; calls.length = 0;
      const since = await ctx.read((x) => many.map((r) => x.stageSince!(r, stage)));
      expect(since[0]).toBe("2026-06-01T10:00:00.000Z");
      expect(calls.length).toBeLessThan(4);
      // what's changed since is read again
      await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("deals"), p_source: "person", p_rows: [{ id: ids.old, values: { [stage]: "won" } }] });
      ctx.drop(ids.old);
      const now = await one(ids.old);
      expect((await ctx.read((x) => x.stageSince!(now, stage)))! > "2026-12-26").toBe(true);
      expect(await ctx.read((x) => x.stageTime!(now, stage, ["lead"]))).toBe(31 * 86_400_000);
    }, 60_000);
  });

  describe("a report that's open beside the chat", () => {
    /** A dashboard's report, and what Ask is told of it. */
    async function opened() {
      const s = await pipeline(), stage = s.t.attr("deals", "stage"), value = s.t.attr("deals", "value"), source = { objectId: s.t.object("deals") };
      const report = async (name: string, type: string, config: object, access: object = { workspace: 2, members: {} }): Promise<Id> => {
        const [d] = await rows("insert into crm_dashboards (workspace_id, name, access) values ($1::uuid, 'Sales', $2::jsonb) returning id::text", s.t.ws, JSON.stringify(access));
        return (await rows("insert into crm_reports (workspace_id, dashboard_id, name, type, config) values ($1::uuid, $2::uuid, $3, $4, $5::jsonb) returning id::text", s.t.ws, d.id, name, type, JSON.stringify({ source, filter: null, metric: { fn: "count" }, chart: "bar", ...config })))[0].id;
      };
      const told = async (who: string, reportId: Id, more: object = {}) => {
        s.w.claude = ["ok"];
        await s.as(who)("ask", { messages: [{ role: "user", text: "Why is this so low?" }], context: { page: "reports", reportId, ...more } });
        const seen = /<data name="open now">(.*?)<\/data>/s.exec(s.system());
        return seen ? JSON.parse(seen[1]).report : null;
      };
      return { ...s, stage, value, report, told };
    }
    const is = (attr: Id, value: string[]) => ({ join: "and", items: [{ col: { attr }, op: "any_of", value }] });

    it("is given with what it's set to and what it comes to", async () => {
      const { report, told, stage, value, t } = await opened();
      const won = await told("bob", await report("Won by month", "stage_changed", { metric: { fn: "sum", col: { attr: value } }, status: stage, stages: ["won"], bucket: "month", range: QUARTER, compare: true, target: 50_000 }));
      expect(won).toMatchObject({ name: "Won by month", counts: "Deals", measure: "Total value", stages: "Won", by: "When they arrived, by month", target: "£50,000", sum: "£1,250", sum_before: "£0" });
      expect(won.period).toBe("this quarter");
      expect(won.rows.map((r: Any) => [r.when, r.sum, r.records])).toEqual([["Oct 2026", "£0", 0], ["Nov 2026", "£250", 1], ["Dec 2026", "£1,000", 1]]);
      // as its dashboard is showing it: over another period, and one person's side of it
      const month = await report("Won in all", "stage_changed", { status: stage, stages: ["won"], bucket: "quarter", range: { unit: "year", n: 1, dir: "last" } }), december = { range: { from: "2026-12-01", to: "2026-12-31" } };
      expect(await told("bob", month, december)).toMatchObject({ period: "from 1 Dec 2026 to 31 Dec 2026", by: "When they arrived, by day", records: 1 });
      expect(await told("bob", month, { ...december, who: t.people.ann })).toMatchObject({ only_where: "Owner is Ann Test", records: 1 });
      expect(await told("bob", month, { ...december, who: t.people.bob })).toMatchObject({ only_where: "Owner is Bob Test", records: 0 });
      expect(await told("bob", month, { range: { unit: "fortnight" }, who: "somebody" })).toMatchObject({ name: "Won in all" });
      // named for its own period, over another
      const year = await report("Won this year", "stage_changed", { status: stage, stages: ["won"], chart: "number", range: { unit: "year", n: 1, dir: "this" } });
      expect(await told("bob", year, december)).toMatchObject({ name: "Won this year", usual_period: expect.stringMatching(/^this year\. The dashboard is showing another/), period: "from 1 Dec 2026 to 31 Dec 2026", records: 1 });
      expect(await told("bob", year)).not.toHaveProperty("usual_period");
      const open = await told("bob", await report("Pipeline", "insight", { filter: is(stage, ["lead", "in-progress"]), metric: { fn: "sum", col: { attr: value } }, groupBy: { attr: stage } }));
      expect(open).toMatchObject({ only_where: "Stage is Lead or In progress", by: "Stage", period: "all time", sum: "£30", rows: [{ group: "In progress", sum: "£30", records: 2 }] });
      expect(await told("bob", await report("Funnel", "funnel", { status: stage, chart: "funnel" }))).toMatchObject({ stages: "Lead, In progress, Won", rows: [{ stage: "Lead", records: 6, of_first: "100%" }, { stage: "In progress", records: 6 }, { stage: "Won", records: 4, of_first: "66.7%" }] });
      expect(await told("bob", await report("Slow", "time_in_stage", { status: stage, stages: ["in-progress"], stat: "max" }))).toMatchObject({ measure: "longest time", longest: "210 days", rows: [{ stage: "In progress", longest: "210 days", records: 4 }] });
      expect((await told("bob", await report("Over time", "historical", { filter: is(stage, ["won"]), bucket: "month", range: { from: "2026-10-01", to: "2026-12-31" }, chart: "line" }))).rows.map((r: Any) => [r.when, r.records])).toEqual([["Oct 2026", 2], ["Nov 2026", 2], ["Dec 2026", 3]]);
    }, 60_000);

    it("with what the page adds: a win rate, a forecast, the time to win, and activity", async () => {
      const { report, told, stage, value, t, ids } = await opened(), close = t.attr("deals", "close_date");
      expect(await told("bob", await report("Win rate", "insight", { filter: is(stage, ["won", "lost"]), share: is(stage, ["won"]), chart: "number", target: 60 }))).toMatchObject({ measure: "the share of them where Stage is Won", share: "75%", target: "60%" });
      expect(await told("bob", await report("Cycle", "insight", { reach: { status: stage, options: ["won"] }, metric: { fn: "avg" }, chart: "number", range: { from: "2026-10-01", to: "2026-12-31" } }))).toMatchObject({ measure: "average time from being added to reaching Won", average: "52 days" });
      for (const [id, day] of [[ids.old, "2027-01-20"], [ids.newer, "2026-11-20"]]) await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("deals"), p_source: "person", p_rows: [{ id, values: { [close]: day } }] });
      const forecast = await told("bob", await report("Forecast", "insight", { metric: { fn: "sum", col: { attr: value } }, weights: { status: stage, pct: { lead: 10, "in-progress": 50 } }, groupBy: { attr: close }, bucket: "month", range: { unit: "month", n: 3, dir: "next" } }));
      expect(forecast).toMatchObject({ measure: "Total value, each times its stage's chance to win (Lead 10%, In progress 50%)", sum: "£5", overdue: { dated_before: "Dec 2026", records: 1, sum: "£10" } });
      expect(forecast.rows.map((r: Any) => [r.when, r.sum])).toEqual([["Dec 2026", "£0"], ["Jan 2027", "£5"], ["Feb 2027", "£0"]]);
      for (const [who, kind, at] of [["ann", "email", "2026-12-20T10:00:00Z"], ["ann", "email", "2026-12-21T10:00:00Z"], ["bob", "meeting", "2026-12-22T10:00:00Z"], ["bob", "meeting", "2027-01-22T10:00:00Z"], ["bob", "call", "2026-09-22T10:00:00Z"]]) {
        const [i] = await rows("insert into crm_interactions (workspace_id, kind, at, user_id) values ($1::uuid, $2, $3::timestamptz, $4::uuid) returning id::text", t.ws, kind, at, t.people[who]);
        await pg.query("insert into crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)", [i.id, ids.old]);
      }
      const did = await told("bob", await report("Activity", "insight", { activity: true, groupBy: { attr: "act:user" }, segmentBy: { attr: "act:kind" }, range: { unit: "month", n: 1, dir: "last" }, source: { objectId: t.object("people") } }));
      expect(did).toMatchObject({ counts: "Emails, meetings and calls", by: "Teammate", split_by: "Kind", activities: 3, rows: [{ group: "Ann Test", part: "Emails", activities: 2 }, { group: "Bob Test", part: "Meetings", activities: 1 }] });
    }, 60_000);

    it("shows only what this person may see, and never stops a question", async () => {
      const { report, told, stage, value, t } = await opened();
      const id = await report("Won", "stage_changed", { metric: { fn: "sum", col: { attr: value } }, status: stage, stages: ["won"] }), mine = await report("Mine", "insight", { chart: "number" }, { workspace: 0, members: { [t.people.ann]: 3 } });
      const broken = await report("Broken", "insight", { source: {} });
      expect(await told("ann", mine)).toMatchObject({ name: "Mine", records: 6 });
      expect(await told("bob", mine)).toBeNull();                                   // on a dashboard that isn't shared with him
      expect(await told("bob", broken)).toEqual({ name: "Broken", note: expect.stringMatching(/can't open/) });
      await pg.query("update crm_objects set access = '{\"workspace\":0,\"members\":{}}' where id = $1::uuid", [t.object("deals")]);
      expect(await told("bob", id)).toEqual({ name: "Won", note: expect.stringMatching(/can't open/) });
    }, 60_000);
  });

  it("is in the time zone of the person asking", async () => {
    const { w, t, use, system, save, deal, as } = await setup();
    w.time = Date.parse("2027-01-01T03:30:00Z");                                    // still New Year's Eve in New York
    const close = t.attr("deals", "close_date"), ny = { timeZone: "America/New_York" };
    await save("deals", { name: "Closes in December", stage: "lead", owner: t.people.ann, close_date: "2026-12-31" });
    const won = await deal("Won at home on New Year's Eve", [["lead", "2026-12-01T10:00:00Z"], ["won", "2027-01-01T02:00:00Z"]]);
    expect(close).toBeTruthy();
    for (const [title, due_date] of [["Ring them", "2026-12-31"], ["Send it", "2027-01-01"]]) { const { error } = await client(pg, t.people.ann).rpc("crm_save_task", { p_ws: t.ws, p_task: { title, due_date, record_ids: [won] } }); expect(error).toBeNull(); }
    const month = { unit: "month", n: 1, dir: "this" };
    const ask = (more: object) => use("ann", [
      ["count_and_total", { object: "deals", calc: "count", where: [{ field: "close_date", op: "within", value: month }] }],
      ["stage_report", { object: "deals", kind: "stage_changes", during: month }],
      ["list_tasks", { whose: "all", due: "today" }],
      ["list_tasks", { whose: "all", due: "overdue" }],
      ["search_activity", { q: "Ring", what: ["task"] }],
      ["suggest_change", { kind: "create_task", title: "Chase", due: "tomorrow" }],
    ], more);
    const got = await ask(ny);
    expect(system()).toContain("Today is Thursday 31 December 2026 (2026-12-31)");
    expect([got[0].records, got[1].records, got[1].period]).toEqual([1, 1, "this month (1 Dec 2026 to 31 Dec 2026)"]);
    expect([got[2].tasks.map((x: Any) => x.title), got[3].total]).toEqual([["Ring them"], 0]);
    expect(got[5].ready).toBe(true);
    // an app that doesn't say, or says something that isn't one, is taken to be in London, as before
    for (const more of [{}, { timeZone: "Nowhere/Land" }, { timeZone: 7 }]) {
      const home = await ask(more);
      expect(system()).toContain("Today is Friday 1 January 2027 (2027-01-01)");
      expect([home[0].records, home[1].records, home[2].tasks.map((x: Any) => x.title), home[3].total]).toEqual([0, 1, ["Send it"], 1]);
    }
    // and so are the days of what's written on a record, and "today" in an email filled in for them
    await pg.query("insert into crm_notes (workspace_id, record_id, title, text, created_by, created_at) values ($1::uuid, $2::uuid, 'Rang', 'They said yes', $3::uuid, '2027-01-01T02:10:00Z')", [t.ws, won, t.people.ann]);
    const [read] = await use("ann", [["read_record", { id: won }]], ny);
    expect([read.today, read.notes[0].at]).toEqual(["2026-12-31", "2026-12-31"]);
    w.claude = [JSON.stringify({ subject: "Thanks", body: "Thank you" })];
    await as("ann")("draftEmail", { instruction: "Say thanks", recordId: won, ...ny });
    expect(JSON.stringify(w.asked[w.asked.length - 1])).toContain("2026-12-31");
  }, 60_000);

  it("says web research is off when it is, and not when it isn't", async () => {
    const { use, system, t } = await setup();
    await use("bob", []);
    expect(system()).toContain("Web research is off. An admin can turn it on in Settings.");
    await pg.query("update crm_settings set ai_web = true where workspace_id = $1::uuid", [t.ws]);
    await use("bob", []);
    expect(system()).not.toContain("Web research is off");
  }, 60_000);
});
