// @vitest-environment node
// 0069 (the CRM is the paid part), once teams are closed: however many they are, no open team's work waits behind theirs;
// and what was under way in one of them when it closed neither gets lost nor goes out in one rush when it's opened again.
// On the real database files, with a pretend Google and Amazon. Skipped where PGlite isn't installed
// (supabase/tests/pglite/README.md). CLOSED=2000 tries it with so many closed teams; MEASURE=1 says what a minute costs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, makeUser, migrationFiles, type Pg } from "../../tests/pglite/harness.ts";
import { runDispatch } from "./api/webhookDispatch.ts";
import { lookRound } from "./campaigns/domains.ts";
import { pump as campaignsPump, tick as campaignsTick } from "./campaigns/send.ts";
import { CampaignsWorld, studio } from "./campaigns/testkit.ts";
import { act, tick, TICK_PARTS } from "./crm/serverActions.ts";
import { client, connect, crmDatabase, hasPglite, team, World, type Team } from "./crm/serverTestkit.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, CLOSED = Number(process.env.CLOSED ?? 300), MEASURE = !!process.env.MEASURE;
const ALL_DAY = { from: "00:00", to: "24:00", timezone: "Europe/London", businessDays: false, exitOnMeeting: true };
const day = (n = 0) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describe.skipIf(!hasPglite)("teams whose CRM is closed", () => {
  let pg: Pg, boss = "";
  const rows = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const one = async (q: string, ...p: unknown[]) => (await rows(q, ...p))[0]?.r;
  const as = async (id: string, q: string, ...p: unknown[]) => (await asPerson<Any>(pg, id, q, p))[0]?.r;
  const turn = (on: boolean) => as(boss, "select public.admin_crm_paid($1) as r", on);
  const decide = (ws: string, state: string, until: string | null = null) => as(boss, "select public.admin_crm_team($1, $2, $3) as r", ws, state, until);
  /** As if it had been closed this long ago. */
  const closedFor = async (ws: string, ms: number) => { await rows("update public.paid_crm set since = now() - interval '1 year'"); await rows("update public.paid_crm_teams set closed_at = now() - $2::interval where workspace_id = $1", ws, `${ms / 1000} seconds`); };
  const person = async (name: string, more = "approved = true") => { const id = await makeUser(pg, `${name}-${crypto.randomUUID().slice(0, 6)}@people.example`, name); await rows(`update public.profiles set ${more} where id = $1`, id); return id; };
  const flow = async (t: Team, graph: object) => await one("insert into public.crm_workflows (workspace_id, name, draft, published, enabled, version, created_by, published_by, updated_at) values ($1, 'Flow', $2::jsonb, $2::jsonb, true, 1, $3, $3, now() - interval '30 days') returning id::text as r", t.ws, JSON.stringify(graph), t.people.ann) as string;
  const tells = (trigger: object, to: string) => ({ trigger, first: "b", blocks: { b: { id: "b", type: "notify", config: { to: [to], title: "Look", body: "" }, next: {} } } });
  const queued = (t: Team, f: string, status: string, more = "") => rows(`insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, trigger, steps, started_at, claimed_at, resume_at, state) select $1, $2, 1, $3, '{"type": "manual"}', '[]', now() - interval '1 hour', case when $3 = 'running' then now() - interval '1 hour' end, case when $3 = 'waiting' then now() - interval '1 minute' end, jsonb_build_object('graph', w.published) from public.crm_workflows w where w.id = $2 ${more}`, t.ws, f, status);
  const company = (t: Team, name: string) => client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_rows: [{ values: { [t.attr("companies", "name")]: name } }], p_source: "person" }).then((r) => { if (r.error) throw new Error(r.error.message); return r.data.saved[0].id as string; });
  const listen = (t: Team, events: string[], path: string) => one("insert into public.webhooks (workspace_id, created_by, url, events, active, secret) values ($1, $2, $3, $4, true, 'whsec_' || repeat('a', 43)) returning id::text as r", t.ws, t.people.ann, `https://hooks.example.com/${path}`, `{${events.join()}}`);
  /** What the webhooks' own minute sends. */
  const post = async (status = 200) => {
    const out: string[] = [];
    await runDispatch({ service: { query: async <T,>(q: string, p: readonly unknown[] = []) => (await pg.query<T>(q, p as unknown[])).rows }, resolve: async () => ["93.184.216.34"], log: () => {}, send: async (target, _h, body) => { out.push(`${target.path.slice(1)} ${JSON.parse(body).type}`); return { status, reason: "" }; } }, { concurrency: 2 });
    return out;
  };
  /** An open team with a mailbox of its own, and a minute of the clock. `ago`: as it was then. */
  async function busy(ago = 0) {
    const t = await team(pg, { ann: "owner", bob: "member" }), w = new World(), d = w.deps(pg); w.time = Date.now() - ago;
    d.sleep = async (ms) => { w.time += ms; };
    await rows("update public.crm_settings set look_ups = false");
    const go = (action: string, args: object = {}) => act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
    const box = w.box(`ann.${t.ws.slice(0, 8)}@studio.test`), m = await go("saveMailbox", { mailAccountId: await connect(pg, t.people.ann, box), share: "subject" }); await w.settle();
    const people = (await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("people"), p_rows: ["Jane", "Tom"].map((n) => ({ values: { [t.attr("people", "name")]: { first: n, last: "", full: n }, [t.attr("people", "email_addresses")]: [`${n.toLowerCase()}@acme.example`] } })), p_source: "person" })).data.saved.map((r: Any) => r.id) as string[];
    const sent = () => box.mails.filter((x) => x.labels.includes("SENT")).map((x) => x.headers.Subject);
    const minute = async (n = 1) => { for (let i = 0; i < n; i++) { w.pass(MIN); for (const p of TICK_PARTS) await tick(d, p); await w.settle(); } };
    const mail = (subject: string, more: Record<string, string> = {}) => { const x = { kind: "'single'", status: "'queued'", send_at: "now() - interval '1 minute'", ...more }; return one(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, to_addrs, subject, body, ${Object.keys(x).join()}) values ($1, $2, $3, array['sue@acme.example'], $4, 'x', ${Object.values(x).join()}) returning id::text as r`, t.ws, t.people.ann, m.id, subject); };
    const sequence = async () => {
      const id = (await client(pg, t.people.ann).from("crm_sequences").insert({ workspace_id: t.ws, name: "Welcome", steps: [{ id: "a", delayDays: 0, subject: "Step", body: "Hi", reply: false }], settings: ALL_DAY, enabled: true, created_by: t.people.ann, access: { workspace: 2, members: {} } }).select("*").single()).data.id;
      expect((await client(pg, t.people.ann).rpc("crm_publish_sequence", { p_id: id })).error).toBeNull(); return id as string;
    };
    const enrol = async (seq: string, record: string, next: string) => await rows(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, next_at) select $1, $2, r.id, 'p' || left(r.id::text, 8) || '@acme.example', $4, $5, ${next} from public.crm_records r where r.id = $3`, t.ws, seq, record, t.people.ann, m.id);
    return { t, w, d, go, box, m, people, sent, minute, mail, sequence, enrol };
  }
  /** So many closed teams, each with something long overdue of every kind, written straight into the tables. */
  async function crowd(n: number) {
    const eve = await person("eve"), ago = "now() - interval '4 days'", off = "from public.paid_crm_teams t where t.note = 'crowd'";
    await pg.transaction(async (x) => {
      await x.exec("set local session_replication_role = replica");
      await x.query("insert into public.workspaces (name, owner_id) select 'Closed ' || i, $1 from generate_series(1, $2::int) i", [eve, n]);
      await x.exec(`insert into public.paid_crm_teams (workspace_id, state, note, set_at, closed_at) select w.id, 'off', 'crowd', ${ago}, ${ago} from public.workspaces w where w.name like 'Closed %';
        insert into public.workspace_members (workspace_id, user_id, email, role, status) select t.workspace_id, '${eve}', 'eve@people.example', 'owner', 'active' ${off};
        insert into public.crm_settings (workspace_id) select t.workspace_id ${off};
        insert into public.crm_objects (workspace_id, slug, singular, plural, kind) select t.workspace_id, 'people', 'Person', 'People', 'standard' ${off};
        insert into public.crm_records (workspace_id, object_id, name, comms) select o.workspace_id, o.id, 'P' || i, case when i < 4 then '{"next": {"at": "2026-01-01T10:00:00.000Z"}}'::jsonb end from public.paid_crm_teams t join public.crm_objects o on o.workspace_id = t.workspace_id cross join generate_series(1, 8) i where t.note = 'crowd';
        insert into public.crm_mailboxes (workspace_id, user_id, address, progress, last_sync_at) select t.workspace_id, '${eve}', 'eve@people.example', 100, ${ago} ${off};
        insert into public.crm_mailbox_state (mailbox_id, state, updated_at) select m.id, '{"phase": "live", "more": true}', now() - interval '3 minutes' from public.crm_mailboxes m join public.paid_crm_teams t on t.workspace_id = m.workspace_id where t.note = 'crowd';
        insert into public.crm_sequences (workspace_id, name, enabled) select t.workspace_id, 'S', true ${off};
        insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, next_at) select s.workspace_id, s.id, r.id, 'p@closed.example', '${eve}', m.id, case when r.name < 'P6' then ${ago} end
          from public.paid_crm_teams t join public.crm_sequences s on s.workspace_id = t.workspace_id join public.crm_mailboxes m on m.workspace_id = t.workspace_id join public.crm_records r on r.workspace_id = t.workspace_id where t.note = 'crowd';
        insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, status, send_at, claimed_at, body) select m.workspace_id, '${eve}', m.id, k.kind, k.status, ${ago}, case when k.status = 'sending' then ${ago} end, 'x'
          from public.paid_crm_teams t join public.crm_mailboxes m on m.workspace_id = t.workspace_id cross join (values ('single', 'queued'), ('single', 'queued'), ('single', 'queued'), ('mass', 'queued'), ('sequence', 'queued'), ('single', 'sending'), ('mass', 'sending')) k(kind, status) where t.note = 'crowd';
        insert into public.crm_workflows (workspace_id, name, enabled, version, published_by, created_by, published, updated_at) select t.workspace_id, 'F', true, 1, '${eve}', '${eve}', jsonb_build_object('trigger', jsonb_build_object('type', k, 'config', '{"every": "hour", "time": "00:00", "timezone": "UTC"}'::jsonb), 'first', null, 'blocks', '{}'::jsonb), ${ago} from public.paid_crm_teams t cross join unnest(array['manual', 'schedule']) k where t.note = 'crowd';
        insert into public.crm_events (workspace_id, workflow_id, type, created_at) select f.workspace_id, f.id, 'record_created', ${ago} from public.crm_workflows f join public.paid_crm_teams t on t.workspace_id = f.workspace_id cross join generate_series(1, 3) where t.note = 'crowd' and f.published #>> '{trigger,type}' = 'manual';
        insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, started_at, resume_at, claimed_at) select f.workspace_id, f.id, 1, k, ${ago}, case when k = 'waiting' then ${ago} end, case when k = 'running' then ${ago} end from public.crm_workflows f join public.paid_crm_teams t on t.workspace_id = f.workspace_id cross join unnest(array['queued', 'queued', 'running', 'waiting']) k where t.note = 'crowd' and f.published #>> '{trigger,type}' = 'manual';
        insert into public.webhooks (workspace_id, created_by, url, events, secret) select t.workspace_id, '${eve}', 'https://hooks.example.com/closed', '{record.created}', 'whsec_' || repeat('a', 43) ${off};
        insert into public.webhook_outbox (workspace_id, webhook_id, event, payload, created_at, processed_at) select h.workspace_id, h.id, 'record.created', '{"crm": {}}', ${ago}, ${ago} from public.webhooks h join public.paid_crm_teams t on t.workspace_id = h.workspace_id cross join generate_series(1, 3) where t.note = 'crowd';
        insert into public.webhook_deliveries (webhook_id, outbox_id, event, next_attempt_at) select o.webhook_id, o.id, o.event, o.created_at from public.webhook_outbox o join public.paid_crm_teams t on t.workspace_id = o.workspace_id where t.note = 'crowd';
        insert into public.crm_webhook_queue (workspace_id, tx, event, subject, object_id, record_id, at) select t.workspace_id, 1, 'record.created', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ${ago} ${off}`);
    });
    await pg.exec("analyze");
    return async () => JSON.stringify(await rows(["crm_enrollments", "crm_outbox", "crm_workflow_runs", "crm_workflows", "crm_mailboxes", "crm_records", "crm_events", "crm_sequences", "crm_webhook_queue"].map((x) => `select '${x}' as r, count(*)::int as n, md5(string_agg(md5(to_jsonb(x)::text), '' order by x.id)) as is from public.${x} x join public.paid_crm_teams t on t.workspace_id = x.workspace_id where t.note = 'crowd'`).join(" union all ")));
  }

  beforeAll(async () => {
    pg = await crmDatabase();
    for (const f of migrationFiles()) if (/^006[456789]/.test(f)) await applyFile(pg, f);
  }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await rows("update public.paid_crm set paid = false, since = null, first_on = null");
    await pg.exec("begin; set local session_replication_role = replica; delete from public.webhook_deliveries; delete from public.webhook_outbox; commit");
    for (const t of ["notify_queue", "admin_audit", "rate_limits"]) await rows(`delete from public.${t}`);
    await rows("delete from public.workspaces"); await rows("delete from auth.users");
    await rows("update public.mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, batches = '{}', amazon = null");      // (the test before may have had its clock ahead)
    boss = await person("boss", "approved = true, is_admin = true");
  }, 120_000);

  describe("however many are closed", () => {
    it(`${CLOSED} closed teams with everything overdue: an open team's own is done within the minute, and nothing of theirs is touched`, async () => {
      const b = await busy(), { t, people } = b;
      const seq = await b.sequence(); await b.enrol(seq, people[0], "now() - interval '1 minute'");
      await b.mail("Mine"); await b.mail("Cut off", { status: "'sending'", claimed_at: "now() - interval '5 minutes'" });
      const f = await flow(t, tells({ type: "manual", config: {} }, t.people.bob)); for (const s of ["queued", "running", "waiting"]) await queued(t, f, s);
      const made = await flow(t, tells({ type: "record_created", config: { objectId: t.object("companies") } }, t.people.bob));
      const clock = await flow(t, tells({ type: "schedule", config: { every: "hour", time: new Date(Date.now() - 5 * MIN).toISOString().slice(11, 16), timezone: "UTC" } }, t.people.bob));
      await listen(t, ["record.created"], "crm"); await company(t, "Fabrikam");
      await rows("update public.crm_records set comms = $2 where id = $1", people[1], JSON.stringify({ next: { at: new Date(Date.now() - HOUR).toISOString() } }));
      await rows("update public.crm_mailboxes set last_sync_at = now() - interval '1 hour' where id = $1", b.m.id);
      await turn(true); const theirs = await crowd(CLOSED), was = await theirs(), asks = (b.d.admin as Any).calls.length, at = performance.now();
      b.w.time = Date.now(); await b.minute();
      if (MEASURE) console.log(`${CLOSED} closed: a minute took ${Math.round(performance.now() - at)} ms and ${(b.d.admin as Any).calls.length - asks} questions`);
      const from = performance.now(), told = await post();
      if (MEASURE) console.log(`${CLOSED} closed: the webhooks took ${Math.round(performance.now() - from)} ms`);
      expect(b.sent()).toContain("Mine"); expect(b.sent()).toContain("Step");
      expect(await one("select status || attempts as r from public.crm_outbox where subject = 'Cut off'")).not.toBe("sending0");
      expect((await rows("select status from public.crm_workflow_runs where workflow_id = $1", f)).map((x) => x.status)).toEqual(["done", "done", "done"]);
      for (const x of [made, clock]) expect((await rows("select status from public.crm_workflow_runs where workflow_id = $1", x)).map((r) => r.status), x === made ? "the event" : "the schedule").toEqual(["done"]);
      expect(await one("select comms -> 'next' as r from public.crm_records where id = $1", people[1]) ?? null).toBeNull();
      expect(await one("select last_sync_at > now() - interval '5 minutes' as r from public.crm_mailboxes where id = $1", b.m.id)).toBe(true);
      expect(told).toContain("crm record.created"); expect(told.filter((x) => x.startsWith("closed"))).toEqual([]);
      expect(await theirs()).toBe(was);
      expect(await rows("select distinct x.state, x.attempt from public.webhook_deliveries x join public.webhooks h on h.id = x.webhook_id join public.paid_crm_teams t on t.workspace_id = h.workspace_id where t.note = 'crowd'")).toEqual([{ state: "pending", attempt: 0 }]);
    }, 300_000);

    it("their campaigns and domains don't hold up an open team's", async () => {
      const w = new CampaignsWorld(new Date().toISOString()), t = await studio(pg, w), d = w.campaigns(pg); await t.bring(3);
      await turn(true); await crowd(120);
      await rows(`insert into mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap, tenant) select t.workspace_id, true, 1000, 1000, 'ws-' || left(md5(t.workspace_id::text), 12) from paid_crm_teams t where t.note = 'crowd'`);
      await rows(`insert into mkt_domains (workspace_id, domain, state, made_at, checked_at) select t.workspace_id, 'news' || row_number() over () || '.closed.example', 'broken', now(), now() - interval '9 days' from paid_crm_teams t where t.note = 'crowd'`);
      await rows(`insert into mkt_brands (workspace_id, domain_id, name, from_name, from_email) select m.workspace_id, m.id, 'B', 'B', 'hello@' || m.domain from mkt_domains m where m.domain like '%.closed.example'`);
      await rows(`insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, send_at) select b.workspace_id, b.id, 'News', 'scheduled', '{}', now() - interval '3 days' from mkt_brands b join paid_crm_teams t on t.workspace_id = b.workspace_id where t.note = 'crowd'`);
      const c = await t.campaign(); await campaignsPump(d);
      expect(await t.statuses(c)).toEqual({ sent: 3 });
      await rows("update mkt_domains set state = 'broken', checked_at = now() - interval '2 hours' where id = $1", t.domain);
      await rows("insert into mkt_domains (workspace_id, domain, state, made_at, checked_at) values (null, 'gone.acme.example', 'broken', now(), now() - interval '9 days')"); await lookRound(d);
      expect(await rows("select 1 from mkt_domains where domain = 'gone.acme.example' and checked_at < now() - interval '1 day'"), "one that's nobody's any more is let go of").toEqual([]);
      expect((await t.rows("select state from mkt_domains where id = $1", t.domain))[0].state).toBe("ready");
      expect(await one("select count(*)::int as r from mkt_domains where domain like '%.closed.example' and checked_at > now() - interval '8 days'")).toBe(0);
      expect(await one("select count(*)::int as r from mkt_campaigns where status <> 'scheduled' and id <> $1", c)).toBe(0);
    }, 120_000);

    it(`turning the switch off with ${CLOSED} of them is quick`, async () => {
      await turn(true); await crowd(CLOSED); await rows("update public.paid_crm set since = now() - interval '1 year'");
      const at = performance.now(); await turn(false); const took = performance.now() - at;
      if (MEASURE) console.log(`${CLOSED} closed: opening them all took ${Math.round(took)} ms`);
      expect(await rows("select distinct status from public.crm_workflow_runs")).toEqual(expect.arrayContaining([{ status: "waiting" }, { status: "failed" }]));
      expect(await one("select count(*)::int as r from public.crm_events")).toBe(0);
    }, 300_000);
  });

  describe("a campaign", () => {
    it("whose time ran out while its team was closed is stopped, nobody is written off, and it can be let go on for as much longer", async () => {
      const w = new CampaignsWorld(new Date(Date.now() - 2 * DAY).toISOString()), t = await studio(pg, w), d = w.campaigns(pg); await t.bring(120);
      const c = await t.campaign({ stopAt: new Date(w.time + DAY).toISOString() }); await campaignsTick(d, { most: 2 });
      const before = await t.statuses(c), stop = Date.parse((await t.row(c)).stop_at); expect(before.queued).toBeGreaterThan(0);
      await turn(true); await decide(t.ws, "off"); w.pass(2 * DAY); await campaignsTick(d); w.pass(MIN); await campaignsTick(d);
      expect(await t.statuses(c)).toEqual(before); expect((await t.row(c)).status).toBe("sending");
      await closedFor(t.ws, 2 * DAY); await decide(t.ws, "on"); await campaignsTick(d);
      expect(await t.statuses(c)).toEqual(before);
      expect(await t.row(c)).toMatchObject({ status: "paused", paused_why: "LATE" });
      expect(Math.round((Date.parse((await t.row(c)).stop_at) - stop) / HOUR)).toBe(48);
      expect((await client(pg, t.people.ann).rpc("mkt_stop", { p_ws: t.ws, p_id: c, p_do: "go" })).error).toBeNull();
      w.pass(MIN); await campaignsTick(d); expect(await t.statuses(c)).toEqual({ sent: 120 });
    }, 60_000);
    it("is stopped after ten minutes too; one a person had paused stays theirs, and one that had reached everybody just ends", async () => {
      const w = new CampaignsWorld(new Date().toISOString()), t = await studio(pg, w), d = w.campaigns(pg); await t.bring(60);
      const all = await t.campaign(); await campaignsTick(d);
      const half = await t.campaign(), own = await t.campaign({ stopAt: new Date(w.time + DAY).toISOString() }); await campaignsTick(d, { most: 1 });
      await rows("update mkt_campaigns set status = 'sending', finished_at = null where id = $1", all); await rows("update mkt_campaigns set status = 'paused', paused_why = null where id = $1", own); const stop = Date.parse((await t.row(own)).stop_at);
      await turn(true); await decide(t.ws, "off"); await closedFor(t.ws, 10 * MIN); await decide(t.ws, "on"); w.pass(MIN); await campaignsTick(d);
      expect(await t.row(all)).toMatchObject({ status: "sent", paused_why: null, told_of: null });
      expect(await t.row(half)).toMatchObject({ status: "paused", paused_why: "LATE" });
      expect(await t.row(own)).toMatchObject({ status: "paused", paused_why: null });
      expect(Math.round((Date.parse((await t.row(own)).stop_at) - stop) / MIN)).toBe(10);
    }, 60_000);
    it("that welcomes people stops with them in line, until somebody lets it go on; with nobody in line it goes on", async () => {
      const w = new CampaignsWorld(new Date().toISOString()), t = await studio(pg, w), d = w.campaigns(pg), ids = await t.bring(30), c = await t.campaign();
      await rows("update mkt_campaigns set kind = 'welcome', status = 'sending', started_at = now(), stop_at = null, send_at = null where id = $1", c);
      await turn(true); await decide(t.ws, "off"); await closedFor(t.ws, 60 * DAY); await decide(t.ws, "on"); expect((await t.row(c)).status).toBe("sending");
      await rows("insert into mkt_sends (campaign_id, contact_id, turn) select $1, x, 1 from unnest($2::bigint[]) x", c, `{${ids.join()}}`);
      await decide(t.ws, "off"); await closedFor(t.ws, 60 * DAY); await decide(t.ws, "on"); w.pass(MIN); await campaignsTick(d);
      expect(w.amazon.sent).toEqual([]); expect(await t.row(c)).toMatchObject({ status: "paused", paused_why: "LATE" });
      expect(w.emails.map((e) => e.text ?? e.html).join()).not.toContain("two hours");
      expect((await client(pg, t.people.ann).rpc("mkt_stop", { p_ws: t.ws, p_id: c, p_do: "go" })).error).toBeNull();
      w.pass(MIN); await campaignsTick(d); expect(await t.statuses(c)).toEqual({ sent: 30 });
    }, 60_000);
  });

  describe("opened again", () => {
    it("after a month: nothing that had piled up runs or goes, and each of them says why; the next thing that happens does", async () => {
      const b = await busy(), { t } = b;
      const made = await flow(t, tells({ type: "record_created", config: { objectId: t.object("companies") } }, t.people.bob)), by = await flow(t, tells({ type: "manual", config: {} }, t.people.bob));
      const soon = new Date(Date.now() - HOUR), clock = await flow(t, tells({ type: "schedule", config: { every: "day", time: soon.toISOString().slice(11, 16), timezone: "UTC" } }, t.people.bob));
      await listen(t, ["record.created"], "crm");
      for (let i = 0; i < 5; i++) await company(t, `C${i}`);
      await queued(t, by, "queued"); await queued(t, by, "running"); await b.mail("Half gone", { status: "'sending'", claimed_at: "now()" });
      await turn(true); await decide(t.ws, "off"); await b.minute(3); await post();
      await closedFor(t.ws, 30 * DAY); await decide(t.ws, "on"); b.w.time = Date.now(); await b.minute(5);
      const told = () => one("select count(*)::int as r from public.crm_notices where user_id = $1", t.people.bob);
      expect([await told(), b.sent()]).toEqual([0, []]);
      expect(await rows("select 1 from public.crm_events")).toEqual([]);
      expect(await rows("select distinct status, error, finished_at is not null as over from public.crm_workflow_runs")).toEqual([{ status: "failed", error: expect.stringMatching(/^This was still to run when your team’s CRM was closed/), over: true }]);
      expect(await rows("select status, error from public.crm_outbox")).toEqual([{ status: "failed", error: "Kanbo couldn't tell whether this was sent. Look in your Sent folder before trying again." }]);
      expect(await one("select count(*)::int as r from public.crm_workflow_runs where workflow_id = $1", clock)).toBe(0);
      expect(await post()).toEqual(Array(5).fill("crm record.created"));                                     // (another service's own copy of the CRM is kept right)
      await company(t, "New"); await b.minute(); expect(await told()).toBe(1); expect(await one("select count(*)::int as r from public.crm_workflow_runs where workflow_id = $1", made)).toBe(1);
      const [r] = await rows("select id::text as id from public.crm_workflow_runs where workflow_id = $1 order by claimed_at nulls first limit 1", by);
      await b.go("retryRun", { id: r.id }); await b.w.settle(); await b.minute(); expect(await told()).toBe(2);
    }, 60_000);
    it("the day after a trial ended at midnight, and closed and opened three times in one: each time it's as it was", async () => {
      const b = await busy(), { t, people } = b, seq = await b.sequence();
      await b.enrol(seq, people[0], "now() + interval '3 days'"); await b.enrol(seq, people[1], "now() - interval '2 hours'");
      const far = async () => (await rows("select round(extract(epoch from next_at - now()) / 3600)::int as r from public.crm_enrollments order by 1")).map((x) => x.r);
      await turn(true); await decide(t.ws, "trial", day());
      await rows("update public.paid_crm set since = now() - interval '1 year'"); await rows("update public.paid_crm_teams set until = $1", day(-2)); expect(await one("select public.crm_is_open($1) as r", t.ws)).toBe(false);
      const gone = (Date.now() - Date.parse(`${day(-1)}T00:00:00Z`)) / HOUR;               // (it ended at the midnight before yesterday)
      await decide(t.ws, "on"); expect(await far()).toEqual([Math.round(gone - 2), Math.round(gone + 72)]);
      const was = await far();
      for (let i = 0; i < 3; i++) { await decide(t.ws, "off"); await decide(t.ws, "off"); await closedFor(t.ws, 2 * HOUR); await rows("update public.crm_enrollments set next_at = next_at - interval '2 hours'"); await decide(t.ws, i % 2 ? "on" : "trial", i % 2 ? null : day(1)); await decide(t.ws, "on"); expect(await far()).toEqual(was); }
    }, 60_000);
    it("closed while a minute's work is under way: what had left is written down, and what hadn't waits for a person", async () => {
      const w = new CampaignsWorld(new Date().toISOString()), t = await studio(pg, w), d = w.campaigns(pg); await t.bring(120); const c = await t.campaign();
      await turn(true); w.amazon.during = async () => { w.amazon.during = null; await decide(t.ws, "off"); };
      await campaignsTick(d); const went = () => w.amazon.sent.filter((x) => x.to.endsWith("@acme.example")).length, left = went();
      expect(left).toBeGreaterThan(0); expect(left).toBeLessThan(120); expect(await t.statuses(c)).toEqual({ queued: 120 - left, sent: left });
      w.pass(MIN); await campaignsTick(d); expect(went()).toBe(left);
      await decide(t.ws, "on"); w.pass(MIN); await campaignsTick(d); expect(went()).toBe(left); expect((await t.row(c)).paused_why).toBe("LATE");
    }, 60_000);
  });

  describe("a team's own webhooks", () => {
    it("wait without using up their goes, go out in order once it's open, and one that isn't the CRM's doesn't wait", async () => {
      const { t } = await busy(); await listen(t, ["record.created"], "crm"); const h = await listen(t, ["record.created", "task.created"], "both");
      for (const x of ["One", "Two"]) await company(t, x);
      await one("select public.crm_webhook_feed(500) as r"); await turn(true); await decide(t.ws, "off");
      await rows("with o as (insert into public.webhook_outbox (workspace_id, webhook_id, event, payload, processed_at) values ($1, $2, 'ping', '{}', now()) returning id) insert into public.webhook_deliveries (webhook_id, outbox_id, event) select $2, id, 'ping' from o", t.ws, h);
      await one("select public.crm_webhook_feed(500) as r");
      expect(await rows("select event from public.webhook_deliveries where state = 'pending' and next_attempt_at <= now()")).toEqual([{ event: "ping" }]);      // (theirs aren't even handed out)
      await rows("insert into public.crm_webhook_queue (workspace_id, tx, event, subject, object_id, record_id, at) values ($1, 1, 'record.created', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now() - interval '15 days')", t.ws);
      expect(await post()).toEqual(["both ping"]);
      const waits = () => rows("select distinct state, attempt, next_attempt_at > now() as later from public.webhook_deliveries where event = 'record.created'");
      expect(await waits()).toEqual([{ state: "pending", attempt: 0, later: true }]);
      // one that was handed out just before is given its go back
      const ids = (await rows("update public.webhook_deliveries set attempt = attempt + 1, lease_until = now() + interval '90 seconds', next_attempt_at = now() where event = 'record.created' returning id::text as id")).map((x) => x.id);
      expect(await rows("select * from public.crm_webhook_check($1::uuid[])", `{${ids.join()}}`)).toEqual([]); expect(await waits()).toEqual([{ state: "pending", attempt: 0, later: true }]);
      await decide(t.ws, "on"); expect(await rows("select 1 from public.crm_webhook_queue")).toEqual([]); expect((await post()).sort()).toEqual(["both record.created", "both record.created", "crm record.created", "crm record.created"]);
    }, 60_000);
  });

  describe("opened again, a mailbox has weeks to catch up on", () => {
    /** A team whose mailbox was last read `ago`, and which closed then. */
    async function closed(ago: number) {
      const b = await busy(ago); await b.minute(3); expect(await one("select state ->> 'phase' as r from public.crm_mailbox_state")).toBe("live");
      const open = async () => { await closedFor(b.t.ws, ago); await decide(b.t.ws, "on"); b.w.time = Date.now(); };
      const runs = (f: string) => one("select count(*)::int as r from public.crm_workflow_runs where workflow_id = $1", f) as Promise<number>;
      return { ...b, open, runs, shut: async () => { await turn(true); await decide(b.t.ws, "off"); } };
    }
    /** Gmail only remembers about a week: what's older is looked for by date. */
    const forgets = (box: Any) => { const was = box.answer.bind(box), from = box.n; box.answer = (path: string, q: URLSearchParams, body: Any) => (path === "/history" && Number(q.get("startHistoryId")) <= from ? { status: 404, body: {} } : was(path, q, body)); };
    const meets = (box: Any, who: string, created: number, start: number) => box.events.push({ id: `m${box.events.length}`, iCalUID: `m${box.events.length}`, status: "confirmed", summary: "Coffee", created: new Date(created).toISOString(), start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + HOUR).toISOString() },
      organizer: { email: box.address, self: true }, attendees: [{ email: box.address, self: true, responseStatus: "accepted" }, { email: who, responseStatus: "accepted" }] });
    const waiting = async (b: Any, seq: string, next = "now() - interval '30 days 1 minute'") => { for (const p of b.people) await b.enrol(seq, p, next); await rows("update public.crm_enrollments set created_at = now() - interval '40 days', email = (select lower(r.name) from public.crm_records r where r.id = record_id) || '@acme.example'"); };
    const how = async () => Object.fromEntries((await rows("select email, status from public.crm_enrollments order by email")).map((x) => [x.email.split("@")[0], x.status]));

    for (const gmail of ["remembers", "has forgotten"]) it(`whoever it meets there is filed without setting anything off, and whoever writes from then on does (Gmail ${gmail})`, async () => {
      const b = await closed(30 * DAY), { t, box, runs } = b, on = (type: string, o: string, more = {}) => flow(t, tells({ type, config: { objectId: t.object(o), ...more } }, t.people.bob));
      const made = await on("record_created", "people"), firm = await on("record_created", "companies");
      await on("record_updated", "people"); await on("record_updated", "companies"); await on("value_changed", "people", { attributeId: t.attr("people", "email_addresses") }); await on("value_changed", "companies", { attributeId: t.attr("companies", "name") });
      await listen(t, ["record.created"], "crm"); await b.shut();
      if (gmail === "has forgotten") forgets(box);
      for (let i = 0; i < 20; i++) box.add({ from: `Ann <${box.address}>`, to: `Guest ${i} <guest${i}@firm${i}.edu.sg>`, at: new Date(Date.now() - (29 - i) * DAY) });
      meets(box, "new@gantry.example", Date.now() - 9 * DAY, Date.now() + 2 * DAY);
      await b.open();
      // (somebody new is written to while it's still catching up)
      box.add({ from: `Ann <${box.address}>`, to: "Nora <nora@northwind.example>", at: new Date(b.w.time + 30_000) });
      await b.minute(12);
      expect(await one("select count(*)::int as r from public.crm_records where object_id = $1 and created_source in ('email', 'calendar')", t.object("people"))).toBe(22);
      expect(await one("select count(*)::int as r from public.crm_records where object_id = $1 and created_source = 'email' and comms -> 'first' is null", t.object("people"))).toBe(0);
      expect([await runs(made), await runs(firm)]).toEqual([1, 1]);
      // (Nora and her company did change, as anybody's record does while it's being made)
      expect((await rows("select distinct r.name from public.crm_workflow_runs x join public.crm_records r on r.id::text = x.trigger #>> '{record,$record}' order by 1")).map((x) => x.name)).toEqual(["Nora", "Northwind"]);
      expect((await post()).length).toBeGreaterThan(40);                                // (another service's copy does hear of them all)
      box.add({ from: `Ann <${box.address}>`, to: "Otto <otto@otto.example>", at: new Date(b.w.time) }); meets(box, "pia@pia.example", b.w.time, b.w.time + DAY); await b.minute(6);
      expect([await runs(made), await runs(firm)]).toEqual([3, 3]);
    }, 120_000);

    it("their websites, looked up afterwards, set nothing off either", async () => {
      const b = await closed(30 * DAY), { t, box, runs } = b, changed = await flow(t, tells({ type: "record_updated", config: { objectId: t.object("companies") } }, t.people.bob));
      await rows("update public.crm_settings set look_ups = true"); await b.shut();
      const site = (host: string) => { b.w.sites[`https://${host}/`] = { body: `<html><head><title>${host}</title><meta name="description" content="They make bicycles for the whole country."></head><body>Hello</body></html>` }; };
      site("example.com"); site("example.org");
      box.add({ from: `Ann <${box.address}>`, to: "Gil <gil@example.com>", at: new Date(Date.now() - 9 * DAY) });
      await b.open(); await b.minute(6);
      const says = () => one("select count(*)::int as r from public.crm_records where object_id = $1 and values ->> $2 like 'They make%'", t.object("companies"), t.attr("companies", "description")); expect([await says(), await runs(changed)]).toEqual([1, 0]);
      box.add({ from: `Ann <${box.address}>`, to: "Nora <nora@example.org>", at: new Date(b.w.time) }); await b.minute(8);
      expect(await says()).toBe(2); expect(await runs(changed)).toBeGreaterThan(0);
    }, 60_000);

    it("a step that was due as it closed waits until the mailbox and the calendar have been read: whoever answered or booked meanwhile is out first", async () => {
      const b = await closed(30 * DAY), seq = await b.sequence(); await waiting(b, seq); await b.shut();
      // (the meeting has been and gone by now)
      meets(b.box, "jane@acme.example", Date.now() - 20 * DAY, Date.now() - 12 * DAY);
      await b.open(); await b.minute(); expect(b.sent()).toEqual([]);
      await b.minute(15); expect(b.sent()).toEqual(["Step"]); expect(await how()).toEqual({ jane: "meeting", tom: "finished" });
    }, 60_000);

    for (const what of ["calendar", "mailbox"]) it(`a ${what} that can't be read holds the steps, its owner hears why once, and connected again they go`, async () => {
      const b = await closed(30 * DAY), { t, d, w } = b, seq = await b.sequence(); await waiting(b, seq); await b.shut();
      if (what === "mailbox") await rows("delete from public.calendar_connections");
      const real = d.fetch; let refused = true;
      const no = ((i: Any, init: Any) => (refused && String(i).includes(what === "calendar" ? "/calendar/v3/" : "gmail.googleapis.com") ? Promise.resolve(new Response("{}", { status: 401 })) : String(i).includes("oauth2") ? Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 })) : real(i, init))) as typeof fetch;
      d.fetch = no; d.net = { ...d.net, fetch: no };
      await b.open(); await b.minute(20);
      for (let i = 0; i < 12; i++) { w.pass(20 * MIN); await b.minute(); }
      expect(b.sent()).toEqual([]); expect(await how()).toEqual({ jane: "active", tom: "active" });
      const told = await rows("select title, body, link from public.crm_notices where user_id = $1 and title like 'Your sequences%'", t.people.ann);
      expect(told).toEqual([{ title: "Your sequences are waiting", body: expect.stringContaining(what), link: "/crm/settings/email" }]);
      refused = false; await rows(`update public.${what === "calendar" ? "calendar_connections" : "mail_accounts"} set access_token = $1, updated_at = now() + interval '1 day'`, b.box.token);
      for (let i = 0; i < 6; i++) { w.pass(20 * MIN); await b.minute(); }
      expect(b.sent()).toEqual(["Step", "Step"]);
      expect(await rows("select 1 from public.crm_notices where title like 'Your sequences%'")).toHaveLength(1);
    }, 120_000);

    it("without a calendar only the mailbox is waited for, and closed for a quarter of an hour they're read first too", async () => {
      const b = await closed(15 * MIN), seq = await b.sequence(); await rows("delete from public.calendar_connections"); await waiting(b, seq, "now() + interval '10 years'");
      await b.shut(); await rows("update public.crm_enrollments set next_at = now() - interval '1 minute'");
      b.box.add({ from: "Tom <tom@acme.example>", to: b.box.address, at: new Date(Date.now() - 5 * MIN) });
      await b.open(); await b.minute(15);
      expect(b.sent()).toEqual(["Step"]); expect(await how()).toEqual({ jane: "finished", tom: "replied" });
    }, 60_000);

    it("once it has caught up, a minute asks as much as it does for a team that never closed", async () => {
      const count = async (reopened: boolean) => {
        const b = await closed(2 * HOUR), seq = await b.sequence(); await b.enrol(seq, b.people[0], "now() + interval '10 years'");
        await turn(true); if (reopened) { await decide(b.t.ws, "off"); await b.open(); } else b.w.time = Date.now();
        await b.minute(6); await rows("update public.crm_enrollments set next_at = now() - interval '1 minute'");
        b.box.add({ from: `Ann <${b.box.address}>`, to: "Nora <nora@northwind.example>", at: new Date(b.w.time) }); await b.mail("Mine");
        const calls = (b.d.admin as Any).calls, from = calls.length; await b.minute(5); expect(b.sent().sort()).toEqual(["Hello", "Mine", "Step"]);
        await rows("delete from public.workspaces"); await rows("update public.paid_crm set paid = false"); return calls.length - from;
      };
      const never = await count(false); expect(await count(true)).toBe(never); if (MEASURE) console.log(`five minutes of an open team: ${never} questions`);
    }, 120_000);
  });

  describe("closed in the middle of a minute", () => {
    it("the emails that were next stay where they are", async () => {
      const b = await busy(); for (let i = 0; i < 30; i++) await b.mail(`Mail ${i}`, { send_at: "now() - interval '1 hour'" }); await turn(true);
      const was = b.w.fetch; let first = true;
      b.d.fetch = (async (i: Any, init: Any) => { if (first && String(i).includes("/messages/send")) { first = false; await decide(b.t.ws, "off"); } return await was(i, init); }) as typeof fetch;
      await b.minute(2);
      // (what was with Google at that moment: one for each of the minute's workers at most)
      const states = (await rows("select status, count(*)::int as n from public.crm_outbox group by 1 order by 1")); expect(b.sent().length).toBeLessThanOrEqual(4); expect(states.find((x) => x.status === "queued")!.n).toBeGreaterThanOrEqual(22);
      expect(states.map((x) => x.status)).not.toContain("failed");
    }, 60_000);
    it("so do the workflows that were next, and one that's under way goes no further", async () => {
      const b = await busy(), { t } = b, call = (id: string, next: object) => ({ id, type: "http_request", config: { method: "POST", url: "https://calls.example.com/x", headers: [], body: "{}" }, next });
      const f = await flow(t, { trigger: { type: "manual", config: {} }, first: "a", blocks: { a: call("a", { next: "b" }), b: call("b", {}) } });
      for (let i = 0; i < 40; i++) await queued(t, f, "queued"); await turn(true);
      let calls = 0; const was = b.w.fetch, net = (async (i: Any, init: Any) => { if (String(i).includes("calls.example.com")) { if (!calls++) await decide(t.ws, "off"); return new Response("{}", { status: 200 }); } return await was(i, init); }) as typeof fetch;
      b.d.fetch = net; b.d.net = { ...b.d.net, fetch: net }; await b.minute(2);
      expect(calls).toBeGreaterThan(0); expect(calls).toBeLessThanOrEqual(4);
      expect(await one("select count(*)::int as r from public.crm_workflow_runs where status = 'queued'")).toBeGreaterThanOrEqual(36);
    }, 60_000);
    it("a sequence's step, an email somebody has just sent themselves, and the switch turned on for a team that's off already", async () => {
      const b = await busy(), { t, people } = b, seq = await b.sequence(); await b.enrol(seq, people[0], "now() - interval '1 minute'"); await turn(true);
      const db = b.d.admin as Any, from = db.from.bind(db); let armed = true;
      db.from = (table: string) => { const q = from(table); if (!/crm_outbox$/.test(table)) return q; const up = q.update.bind(q); q.update = (x: Any) => { const out = up(x); if (x.status !== "sending" || !armed) return out; armed = false; const then = out.then.bind(out); out.then = (a: Any, z: Any) => decide(t.ws, "off").then(() => then(a, z)); return out; }; return q; };
      await b.minute(2); expect(armed).toBe(false); expect(b.sent()).toEqual([]); expect(await rows("select status, attempts from public.crm_outbox")).toEqual([{ status: "queued", attempts: 0 }]);
      // somebody presses Send, and the team is closed before the ten seconds of Undo are over
      await rows("delete from public.crm_outbox"); await turn(false); armed = true;
      await rows("update public.paid_crm_teams set state = 'off', closed_at = now()"); db.from = from;
      await b.go("sendEmail", { mailboxId: b.m.id, to: ["sue@acme.example"], subject: "By hand", body: "x", sendAt: new Date(b.w.time + 10_000).toISOString() }); await turn(true); await b.w.settle();
      expect(b.sent()).toEqual([]); expect(await one("select status as r from public.crm_outbox where subject = 'By hand'")).toBe("queued");
    }, 60_000);
    it("a webhook that's due isn't even handed out", async () => {
      const { t } = await busy(); await listen(t, ["record.created"], "crm"); await company(t, "One"); await one("select public.crm_webhook_feed(500) as r"); await turn(true); await decide(t.ws, "off");
      await rows("update public.webhook_deliveries set next_attempt_at = now() - interval '1 minute'");
      expect(await rows("select * from public.webhook_claim_deliveries(25, 90)")).toEqual([]); expect(await rows("select distinct attempt, lease_until from public.webhook_deliveries")).toEqual([{ attempt: 0, lease_until: null }]);
      await decide(t.ws, "on"); expect(await rows("select * from public.webhook_claim_deliveries(25, 90)")).toHaveLength(1);
    }, 60_000);
  });

  describe("with everything waiting at once", () => {
    for (const [name, shut, again] of [["for half an hour", 30 * MIN, 0], ["for the day", 10 * HOUR, 0], ["until the next day", 26 * HOUR, 0], ["for two months", 60 * DAY, 0], ["for a day, opened, closed and opened within the hour", 26 * HOUR, 30 * MIN]] as [string, number, number][]) it(name, async () => {
      const w = new CampaignsWorld(new Date(Date.now() - shut - HOUR).toISOString()), t = await studio(pg, w), mass = w.campaigns(pg), d = w.deps(pg), { ann, bob } = t.people; d.sleep = async (ms) => { w.time += ms; };
      const start = Date.now() - shut, go = (action: string, args: object = {}) => act(d, { userId: ann, db: client(pg, ann) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>, at = (ms: number) => new Date(ms).toISOString();
      await rows("update public.crm_settings set look_ups = false");
      const box = w.box(`ann.${t.ws.slice(0, 8)}@studio.test`), m = await go("saveMailbox", { mailAccountId: await connect(pg, ann, box), share: "subject" }); await w.settle();
      let calls = 0; const was = w.fetch, net = (async (i: Any, init: Any) => { if (String(i).includes("calls.example.com")) { calls++; return new Response("{}", { status: 200 }); } return await was(i, init); }) as typeof fetch; d.fetch = net; d.net = { ...d.net, fetch: net };
      const minutes = async (n: number) => { for (let i = 0; i < n; i++) { w.pass(MIN); for (const p of TICK_PARTS) await tick(d, p); await w.settle(); await campaignsTick(mass); } };
      await minutes(3);
      const names = ["gone", "line", "far", "during", "due", "answered", "booked"], people = (await client(pg, ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("people"), p_rows: names.map((n) => ({ values: { [t.attr("people", "name")]: { first: n, last: "", full: n }, [t.attr("people", "email_addresses")]: [`${n}@acme.example`] } })), p_source: "person" })).data.saved.map((r: Any) => r.id) as string[];
      const seq = (await client(pg, ann).from("crm_sequences").insert({ workspace_id: t.ws, name: "Welcome", steps: [{ id: "a", delayDays: 0, subject: "Step", body: "Hi", reply: false }], settings: ALL_DAY, enabled: true, created_by: ann, access: { workspace: 2, members: {} } }).select("*").single()).data.id;
      expect((await client(pg, ann).rpc("crm_publish_sequence", { p_id: seq })).error).toBeNull();
      // what was waiting as it closed: the times are measured from then
      const next: Record<string, number | null> = { far: start + 3 * DAY, during: start + shut / 2, due: start - MIN, answered: start - MIN, booked: start - MIN };
      const enrol = (n: string, when: number) => rows("insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, next_at, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8)", t.ws, seq, people[names.indexOf(n)], `${n}@acme.example`, ann, m.id, at(when), at(start - 10 * DAY));
      await enrol("gone", w.time); await enrol("line", w.time + 1000); await minutes(1); expect(await one("select string_agg(status, ' ' order by status) as r from public.crm_outbox")).toBe("queued sent");
      for (const [n, when] of Object.entries(next)) await enrol(n, when!);
      const mail = (to: string, kind: string, status: string, send: number) => rows(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, to_addrs, subject, body, kind, status, send_at, claimed_at) values ($1, $2, $3, array[$4], $5, 'x', $6, $7, $8::timestamptz, case when $7 = 'sending' then $8::timestamptz end)`, t.ws, ann, m.id, `${to}@acme.example`, to, kind, status, at(send));
      await mail("one-due", "single", "queued", start); await mail("one-during", "single", "queued", start + shut / 2); await mail("one-later", "single", "queued", Date.now() + 2 * DAY); await mail("one-cut", "single", "sending", start); await mail("mass", "mass", "queued", start);
      await t.bring(120); const half = await t.campaign({ stopAt: at(start + DAY) }); await campaignsTick(mass, { most: 1 });
      const during = await t.campaign({ sendAt: at(start + shut / 2) }), later = await t.campaign({ sendAt: at(Date.now() + 2 * DAY) }), hello = await t.campaign({ sendAt: at(start) });
      await rows("update mkt_campaigns set kind = 'welcome', status = 'sending', started_at = now() where id = $1", hello); await rows("insert into mkt_sends (campaign_id, contact_id) select $1, id from mkt_contacts where workspace_id = $2 order by id limit 3", hello, t.ws);
      const call = { trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "http_request", config: { method: "POST", url: "https://calls.example.com/x", headers: [], body: "{}" }, next: {} } } }, ai = { ...call, blocks: { a: { id: "a", type: "ai_prompt", config: { prompt: "Say hello" }, next: {} } } };
      const f = await flow(t, call), g = await flow(t, ai), e = await flow(t, tells({ type: "record_created", config: { objectId: t.object("people") } }, bob)), clock = await flow(t, tells({ type: "schedule", config: { every: "hour", time: at(Date.now() - 5 * MIN).slice(11, 16), timezone: "UTC" } }, bob));
      const run = (x: string, status: string, resume: number | null) => rows("insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, trigger, steps, started_at, claimed_at, resume_at, state) select $1, $2, 1, $3, '{\"type\": \"manual\"}', '[]', $4, case when $3 = 'running' then $4::timestamptz end, $5::timestamptz, jsonb_build_object('graph', w.published) from public.crm_workflows w where w.id = $2", t.ws, x, status, at(start), resume && at(resume));
      await run(f, "queued", null); await run(f, "running", null); await run(f, "waiting", start + shut / 2); await run(f, "waiting", Date.now() + 2 * DAY); await run(g, "queued", null);
      await rows("insert into public.crm_events (workspace_id, workflow_id, type, object_id, record_id) values ($1, $2, 'record_created', $3, $4)", t.ws, e, t.object("people"), people[0]);
      await listen(t, ["record.created"], "crm"); await company(t, "Fabrikam"); await rows("insert into public.storage_cleanup (bucket, path, reason) values ('crm-files', $1, 'crm')", `${t.ws}/old.pdf`);
      const count = async () => { const mails = box.mails.filter((x) => x.labels.includes("SENT") && x.headers.Subject !== "Hello").map((x) => `${x.headers.Subject}>${x.headers.To.split("@")[0]}`).sort(); return { mails, amazon: w.amazon.sent.length, calls, told: await one("select count(*)::int as r from public.crm_notices where user_id = $1", bob) }; };
      const before = await count();
      await turn(true); await decide(t.ws, "off"); w.time = start + MIN; await minutes(2);
      const shutNow = await count(), posted = await post(), removed = [...w.removed];
      // meanwhile
      box.add({ from: "A <answered@acme.example>", to: box.address, at: new Date(start + shut / 3) });
      box.add({ from: `Ann <${box.address}>`, to: "Nora <nora@northwind.example>", at: new Date(start + shut / 3) });
      const s = start + shut / 2; box.events.push({ id: "m", iCalUID: "m", status: "confirmed", summary: "Coffee", created: at(start + shut / 3), start: { dateTime: at(s) }, end: { dateTime: at(s + HOUR) }, organizer: { email: box.address, self: true }, attendees: [{ email: box.address, self: true }, { email: "booked@acme.example", responseStatus: "accepted" }] });
      await closedFor(t.ws, shut); await decide(t.ws, "on"); w.time = Date.now();
      if (again) { await decide(t.ws, "off"); await closedFor(t.ws, again); await decide(t.ws, "on"); }
      const say = async () => ({
        people: Object.fromEntries((await rows("select email, status, round(extract(epoch from next_at - $1::timestamptz) / 3600)::int as h from public.crm_enrollments order by email", at(w.time))).map((x) => [x.email.split("@")[0], x.h === null ? x.status : `${x.status} +${x.h} h`])),
        mail: Object.fromEntries((await rows("select subject, kind, status, left(coalesce(error, ''), 24) as error from public.crm_outbox where kind <> 'sequence' order by subject")).map((x) => [x.subject, `${x.status} ${x.error}`.trim()])),
        runs: (await rows("select case workflow_id when $1 then 'call' when $2 then 'ai' when $3 then 'event' else 'clock' end as w, status, left(coalesce(error, ''), 20) as error, count(*)::int as n from public.crm_workflow_runs group by 1, 2, 3 order by 1, 2, 3", f, g, e)).map((x) => `${x.w}: ${x.n} ${x.status} ${x.error}`.trim()),
        campaigns: Object.fromEntries(await Promise.all(Object.entries({ half, during, later, hello }).map(async ([k, id]) => { const r = await t.row(id); return [k, `${r.status} ${r.paused_why ?? ""} ${JSON.stringify(await t.statuses(id))}`]; }))), ...(await count()), posted: await post(), removed: w.removed.filter((x) => !removed.includes(x)), events: (await rows("select 1 from public.crm_events")).length, nora: await one("select count(*)::int as r from public.crm_records where name like 'Nora%'"),
      });
      const long = shut > HOUR, late = "failed This was to go while you", left = { half: 'paused LATE {"queued":70,"sent":50}', during: "paused LATE {}", later: "scheduled  {}", hello: 'paused LATE {"queued":3}' };
      // while it was closed: nothing but the file somebody had deleted
      expect([shutNow, posted, removed]).toEqual([before, [], [`crm-files/${t.ws}/old.pdf`]]);
      // just opened: every step is as far off as it was, and what had a moment of its own that has passed says so
      const first = await say(), off = Math.round(shut / HOUR / 2);
      expect(first).toMatchObject({ ...before, campaigns: left, people: { far: "active +72 h", gone: "finished", during: `active +${off} h`, due: "active +0 h", ...(long ? { line: "active +0 h" } : { line: "active", far: "active +71 h", during: "active +0 h", due: "active +-1 h" }) }, posted: ["crm record.created"], events: long ? 0 : 1,
        mail: long ? { "one-due": late, "one-during": late, mass: late, "one-cut": "failed Kanbo couldn't tell whet", "one-later": "queued" } : { "one-due": "queued", "one-during": "queued", mass: "queued", "one-cut": "sending", "one-later": "queued" },
        runs: long ? ["ai: 1 failed This was still to ru", "call: 2 failed This was still to ru", "call: 2 waiting"] : ["ai: 1 queued", "call: 1 queued", "call: 1 running", "call: 2 waiting"] });
      // the mailbox and the calendar come first
      await minutes(3); const soon = await say();
      expect(soon).toMatchObject({ campaigns: left, people: { answered: "replied", booked: "meeting" }, nora: 1, events: 0, calls: long ? 0 : 3, told: long ? 0 : 6 });      // (half an hour: the one that had happened, the four written to since, and the clock. Never Nora)
      expect(soon.mails.filter((x) => x.startsWith("Step"))).toEqual(before.mails);
      // and then the steps, one at a time
      await minutes(90); const after = await say();
      expect(after.mails).toEqual([...["due", ...(off < 2 ? ["during"] : []), "gone", "line"].map((x) => `Step>"${x}" <${x}`), ...(long ? [] : ["mass>mass", "one-cut>one-cut", "one-due>one-due", "one-during>one-during"])]);
      expect(after).toMatchObject({ campaigns: left, amazon: before.amazon, calls: long ? 0 : 3, people: { far: "active +70 h", line: "finished", answered: "replied", booked: "meeting" } });
      expect(await rows("select 1 from public.mkt_contacts where email like 'nora%'")).toEqual([]);      // (whoever a mailbox finds is nobody's audience)
    }, 120_000);
  });
});
