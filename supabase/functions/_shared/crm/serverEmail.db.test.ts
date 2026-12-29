// @vitest-environment node
// What can go wrong with sending, sequences and mailboxes, on the real database file (0062) with a pretend Google:
// people who leave, pauses, long queues, lost sign-ins, replies that arrive late, and what Google forgets or limits.
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { act, tick as tickPart, TICK_PARTS } from "./serverActions.ts";
import type { Deps } from "./server.ts";
import { RECONNECT, signInLost } from "./serverSend.ts";
import { client, connect, crmDatabase, hasPglite, team, World, type FakeMailbox, type Team } from "./serverTestkit.ts";
import type { CrmMailbox, CrmRecord, Id, SequenceStep } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000;
const ALL_DAY = { from: "00:00", to: "24:00", timezone: "Europe/London", businessDays: false, exitOnMeeting: true };
/** One minute of the clock, in parts as the schedule asks for them. */
const tick = async (d: Deps) => { for (const p of TICK_PARTS) await tickPart(d, p); };
/** What Google answers when too much is asked of it in one minute. */
const TOO_FAST = { error: { code: 403, errors: [{ domain: "usageLimits", reason: "rateLimitExceeded" }] } };
const TWO: SequenceStep[] = [{ id: "a", delayDays: 0, subject: "First", body: "A body", reply: false }, { id: "b", delayDays: 1, subject: "", body: "B body", reply: true }];

/** The same Google, which answers `renew` to whoever asks for a new token. */
const signIn = (google: typeof fetch, renew: () => object | null | Promise<object | null>) => (async (u: Any, init: Any) => {
  if (!String(u).startsWith("https://oauth2.googleapis.com/")) return await google(u, init);
  const t = await renew();
  return t ? Response.json({ expires_in: 3600, ...t }) : Response.json({ error: "invalid_grant" }, { status: 400 });
}) as typeof fetch;

describe.skipIf(!hasPglite)("email in the crm function, on the real database", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await crmDatabase(); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  // the clock's work covers every workspace: leave nothing of one test's for the next
  afterEach(async () => { for (const t of ["crm_mailboxes", "crm_events"]) await pg.query(`delete from public.${t}`); });

  const rows = async (sql: string, ...p: unknown[]) => (await pg.query<Any>(sql, p)).rows;
  /** A workspace in an existing world (one clock, one Google), where `name` has a mailbox. */
  async function studio(w = new World(), name = "ann", roles: Parameters<typeof team>[1] = { ann: "owner", bob: "member" }) {
    w.fetch = signIn(w.fetch, () => null);                  // a sign-in that's refused has run out, unless a test says otherwise
    const t = await team(pg, roles), d = w.deps(pg);
    d.sleep = async (ms) => { w.time += ms; };
    const as = (who: string) => (action: string, args: object = {}) => act(d, { userId: t.people[who], db: client(pg, t.people[who]) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
    const save = async (object: string, list: Record<string, unknown>[], who = "ann"): Promise<CrmRecord[]> => {
      const { data, error } = await client(pg, t.people[who]).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object(object), p_rows: list.map((v) => ({ values: Object.fromEntries(Object.entries(v).map(([k, x]) => [t.attr(object, k), x])) })), p_source: "person" });
      if (error) throw new Error(error.message);
      return data.saved;
    };
    const people = async (...names: string[]) => (await save("people", names.map((n) => ({ name: { first: n, last: "", full: n }, email_addresses: [`${n.toLowerCase()}@acme.com`] })), Object.keys(roles)[0])).map((r) => r.id);
    const own = async (who: string) => { const box = w.box(`${who}.${t.ws.slice(0, 8)}@studio.test`), account = await connect(pg, t.people[who], box); await pg.query("update mail_accounts set expires_at = '2099-01-01'"); await pg.query("update calendar_connections set expires_at = '2099-01-01'"); return { box, account }; };
    const { box, account } = await own(name);
    const join = async (args: object = {}, who = name, id = account) => { const m = await as(who)("saveMailbox", { mailAccountId: id, share: "subject", ...args }) as CrmMailbox; await w.settle(); return m; };
    /** let time go by, a tick at a time */
    const minutes = async (n: number, every = 1) => { for (let i = 0; i < n; i += every) { w.pass(every * MIN); await tick(d); } };
    return { w, t, d, as, save, people, own, box, account, join, minutes };
  }
  async function sequence(t: Team, steps = TWO, settings: object = ALL_DAY, by = "ann"): Promise<Id> {
    const db = client(pg, t.people[by]);
    const { data, error } = await db.from("crm_sequences").insert({ workspace_id: t.ws, name: "Welcome", steps, settings, enabled: true, created_by: t.people[by], access: { workspace: 2, members: {} } }).select("*").single();
    if (error) throw new Error(error.message);
    const out = await db.rpc("crm_publish_sequence", { p_id: data.id });
    if (out.error) throw new Error(out.error.message);
    return data.id;
  }
  const publish = async (t: Team, who: string, id: Id, steps: SequenceStep[]) => {
    const db = client(pg, t.people[who]);
    expect((await db.from("crm_sequences").update({ steps }).eq("id", id)).error).toBeNull();
    expect((await db.rpc("crm_publish_sequence", { p_id: id })).error).toBeNull();
  };
  /** what went out of a mailbox: "First | A body" */
  const sent = (box: FakeMailbox) => box.mails.filter((m) => m.labels.includes("SENT")).map((m) => `${m.headers.Subject} | ${m.text.split(/\r?\n/)[0]}`);
  const enrolments = (id: Id) => rows("select email, status, step, error from crm_enrollments where sequence_id = $1::uuid order by email", id);
  const outbox = (m: Id) => rows("select kind, status, error, send_at, body from crm_outbox where mailbox_id = $1::uuid order by created_at", m);
  const backlog = (t: Team, m: Id, count: number, due: number, userId: Id) => pg.query(
    "insert into crm_outbox (workspace_id, user_id, mailbox_id, kind, to_addrs, subject, body, send_at) select $1::uuid, $2::uuid, $3::uuid, 'mass', array['p' || n || '@big.com'], 'Bulk', 'x', $4::timestamptz from generate_series(1, $5::int) n", [t.ws, userId, m, new Date(due).toISOString(), count]);

  describe("who an email goes out as", () => {
    it("sends nothing from the mailbox of someone who has left, and switches it off", async () => {
      const { w, t, d, as, own, join, minutes } = await studio();
      const b = await own("bob"), m = await join({}, "bob", b.account);
      const o = await as("bob")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Later", body: "x", sendAt: new Date(w.time + HOUR).toISOString() });
      await pg.query("delete from workspace_members where workspace_id = $1::uuid and user_id = $2::uuid", [t.ws, t.people.bob]);
      w.pass(HOUR + MIN); await tick(d);
      expect(b.box.sends).toBe(0);
      expect((await rows("select status, error from crm_outbox where id = $1::uuid", o.id))[0]).toEqual({ status: "failed", error: "The person sending this has left the workspace." });
      await minutes(5);
      expect((await rows("select enabled from crm_mailboxes where id = $1::uuid", m.id))[0].enabled).toBe(false);
    }, 60_000);

    it("never carries what the sender can't see", async () => {
      const { t, as, own, join, save, minutes } = await studio();
      const b = await own("bob"), m = await join({}, "bob", b.account);
      const [acme] = await save("companies", [{ name: "Acme" }]);
      const [jane] = await save("people", [{ name: { first: "Jane", last: "", full: "Jane" }, email_addresses: ["jane@acme.com"], company: [acme.id] }]);
      const deals = t.attrs.filter((a) => (a as Any).object === "deals"), link = deals.find((a) => a.slug === "associated_company" || a.slug === "company")!;
      const [{ stages }] = await rows("select config->'options' as stages from crm_attributes where id = $1::uuid", t.attr("deals", "stage"));
      await save("deals", [{ name: "SECRET acquisition", stage: stages[0].id, owner: t.people.ann, [link.slug]: [acme.id] }]);
      expect((await rows("update crm_objects set access = '{\"workspace\": 0, \"members\": {}}' where id = $1::uuid returning 1", t.object("deals")))).toHaveLength(1);
      const s = await sequence(t, [{ id: "a", delayDays: 0, subject: "Hi {{first_name}}", body: "About {{company.associated_deals.first.name|none}} at {{company.name}}", reply: false }], ALL_DAY, "bob");
      await as("bob")("enroll", { sequenceId: s, recordIds: [jane.id], mailboxId: m.id });
      await minutes(1);
      expect(sent(b.box)).toEqual(["Hi Jane | About none at Acme"]);
    }, 60_000);

    it("a new version goes to the publisher's own people, and waits for a colleague to agree before it goes from theirs", async () => {
      const { w, t, d, as, box, own, join, people, minutes } = await studio();
      const b = await own("bob"), m = await join(), n = await join({}, "bob", b.account), s = await sequence(t), [jane, tom] = await people("Jane", "Tom");
      const { enrolled: [e] } = await as("ann")("enroll", { sequenceId: s, recordIds: [jane], mailboxId: m.id });
      await as("bob")("enroll", { sequenceId: s, recordIds: [tom], mailboxId: n.id });
      await minutes(1);
      await publish(t, "bob", s, [TWO[0], { ...TWO[1], body: "BOB WROTE THIS" }]);
      w.pass(DAY); await minutes(3);
      expect(sent(b.box)).toEqual(["First | A body", "Re: First | BOB WROTE THIS"]);
      expect(sent(box)).toEqual(["First | A body"]);
      expect(await enrolments(s)).toMatchObject([{ status: "paused", error: expect.stringContaining("changed this sequence") }, { status: "finished" }]);
      expect((await rows("select title, link from crm_notices where user_id = $1::uuid", t.people.ann))).toEqual([{ title: '"Welcome" has changed', link: `/crm/sequences/${s}/people` }]);
      await expect(as("bob")("updateEnrollment", { id: e.id, to: "active" })).rejects.toThrow(/Only the person it's sent by/);
      await as("ann")("updateEnrollment", { id: e.id, to: "active" }); await tick(d);
      expect(sent(box)).toEqual(["First | A body", "Re: First | BOB WROTE THIS"]);
    }, 60_000);

    it("steps put in or moved never repeat an email someone has had", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const step = (id: string): SequenceStep => ({ id, delayDays: id === "a" ? 0 : 1, subject: `Step ${id}`, body: id, reply: false });
      const m = await join(), s = await sequence(t, ["a", "b", "c"].map(step));
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await w.settle(); await tick(d);
      w.pass(DAY + MIN);
      box.sendFails = ["vanish"]; await tick(d);                                  // b is on its way when the steps change
      await publish(t, "ann", s, ["a", "x", "b", "c"].map(step));
      await minutes(12, 4);
      for (let i = 0; i < 3; i++) { w.pass(DAY + 10 * MIN); await tick(d); }
      expect(sent(box)).toEqual(["Step a | a", "Step b | b", "Step c | c"]);
      expect(await enrolments(s)).toMatchObject([{ status: "finished" }]);
    }, 60_000);

    it("an email they've had by the time its turn comes is stepped over: the next keeps its distance from the last that really went", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const step = (id: string, delayDays = 1): SequenceStep => ({ id, delayDays, subject: `Step ${id}`, body: id, reply: false });
      const m = await join(), s = await sequence(t, [step("a", 0), step("b"), step("c")]);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await w.settle(); await tick(d);
      w.pass(DAY + MIN); await tick(d);
      expect(sent(box)).toEqual(["Step a | a", "Step b | b"]);
      await publish(t, "ann", s, [step("a", 0), step("c"), step("b", 0), step("d", 2)]);
      w.pass(DAY); await minutes(30, 2);                                           // c goes, and b has gone already
      expect(sent(box)).toEqual(["Step a | a", "Step b | b", "Step c | c"]);
      w.pass(DAY); await minutes(4);                                               // two days from b, one from c
      expect(sent(box)).toHaveLength(3);
      w.pass(DAY); await minutes(4);
      expect(sent(box)).toEqual(["Step a | a", "Step b | b", "Step c | c", "Step d | d"]);
      expect(await enrolments(s)).toMatchObject([{ status: "finished", step: 4 }]);
    }, 60_000);

    it("nobody is stopped by what's missing for an email they've had already", async () => {
      const { w, t, d, as, box, join, save, minutes } = await studio();
      const step = (id: string, delayDays = 1, body = id): SequenceStep => ({ id, delayDays, subject: `Step ${id}`, body, reply: false });
      const b = step("b", 1, "As {{job_title}}"), m = await join(), s = await sequence(t, [step("a", 0), b, step("c")]);
      const [jane] = await save("people", [{ name: { first: "Jane", last: "", full: "Jane" }, email_addresses: ["jane@acme.com"], job_title: "Buyer" }]);
      await as("ann")("enroll", { sequenceId: s, recordIds: [jane.id], mailboxId: m.id });
      await w.settle(); await tick(d);
      w.pass(DAY + MIN); await tick(d);
      expect(sent(box)).toEqual(["Step a | a", "Step b | As Buyer"]);
      const { error } = await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("people"), p_rows: [{ id: jane.id, values: { [t.attr("people", "job_title")]: null } }], p_source: "person" });
      expect(error).toBeNull();
      // cut off before it could note that b had gone, then paused and carried on
      await pg.query("update crm_enrollments set step = 1, next_at = $2 where sequence_id = $1::uuid", [s, new Date(w.time).toISOString()]);
      await tick(d);
      expect(await enrolments(s)).toMatchObject([{ status: "active", step: 2, error: null }]);
      await publish(t, "ann", s, [step("a", 0), step("c"), b, step("d")]);
      for (let i = 0; i < 4; i++) { w.pass(DAY + 5 * MIN); await minutes(4); }
      expect(sent(box)).toEqual(["Step a | a", "Step b | As Buyer", "Step c | c", "Step d | d"]);
      expect(await enrolments(s)).toMatchObject([{ status: "finished", error: null }]);
    }, 60_000);
  });

  describe("pausing", () => {
    it("the whole sequence stops emails already in the outbox, and starting it again sends them", async () => {
      const { t, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom", "Una"), mailboxId: m.id });
      await minutes(1);
      expect(box.sends).toBe(1);
      const set = (enabled: boolean) => client(pg, t.people.ann).from("crm_sequences").update({ enabled }).eq("id", s);
      await set(false); await minutes(30, 2);
      expect(box.sends).toBe(1);
      expect((await enrolments(s)).map((e) => e.status)).toEqual(["active", "active", "active"]);
      await set(true); await minutes(80, 2);
      expect(sent(box).filter((x) => x === "First | A body")).toHaveLength(3);
    }, 60_000);

    it("one person stops an email queued that very moment, and carrying on keeps to the step's wait", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t, [TWO[0], { ...TWO[1], delayDays: 5 }]);
      const { enrolled: [e] } = await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await w.settle(); await tick(d);
      const at = w.time;
      w.pass(10 * MIN);
      await as("ann")("updateEnrollment", { id: e.id, to: "paused" });
      // queued just as they were paused
      await pg.query("insert into crm_outbox (workspace_id, user_id, mailbox_id, kind, to_addrs, subject, body, enrollment_id, send_at) values ($1::uuid, $2::uuid, $3::uuid, 'sequence', array['jane@acme.com'], 'Raced', 'x', $4::uuid, $5)", [t.ws, t.people.ann, m.id, e.id, new Date(w.time).toISOString()]);
      await tick(d);
      expect((await outbox(m.id)).map((o) => o.status)).toEqual(["sent"]);
      const on = await as("ann")("updateEnrollment", { id: e.id, to: "active" });
      expect(Math.round((Date.parse(on.nextAt) - at) / HOUR)).toBe(5 * 24);
      await minutes(60, 10);
      expect(box.sends).toBe(1);
      w.pass(5 * DAY); await tick(d);
      expect(box.sends).toBe(2);
    }, 60_000);
  });

  describe("long queues", () => {
    it("one mailbox's backlog doesn't hold up another workspace's email, by hand or automatic", async () => {
      const a = await studio(), z = await studio(a.w, "zoe", { zoe: "owner" });
      const m = await a.join(), y = await z.join();
      await backlog(a.t, m.id, 400, a.w.time - HOUR, a.t.people.ann);
      await z.as("zoe")("sendEmail", { mailboxId: y.id, to: ["client@else.com"], subject: "Planned", body: "x", sendAt: new Date(a.w.time + MIN).toISOString() });
      await backlog(z.t, y.id, 1, a.w.time + MIN, z.t.people.zoe);
      await a.minutes(3);
      expect(sent(z.box).sort()).toEqual(["Bulk | x", "Planned | x"]);
      expect(a.box.sends).toBe(1);
    }, 60_000);

    it("emails whose window has closed make way for ones that can go", async () => {
      const w = new World(); w.time = Date.parse("2027-01-04T17:05:00Z");
      const { t, as, box, join, people, minutes } = await studio(w);
      const m = await join(), s = await sequence(t, TWO, { ...ALL_DAY, from: "09:00", to: "17:00" });
      const { enrolled } = await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom", "Una"), mailboxId: m.id });
      await w.settle();
      for (const e of enrolled) await pg.query("insert into crm_outbox (workspace_id, user_id, mailbox_id, kind, to_addrs, subject, body, enrollment_id, send_at) values ($1::uuid, $2::uuid, $3::uuid, 'sequence', array[$4], 'Shut', 'x', $5::uuid, $6)", [t.ws, t.people.ann, m.id, e.email, e.id, new Date(w.time - HOUR).toISOString()]);
      await backlog(t, m.id, 2, w.time, t.people.ann);
      await minutes(7);
      expect(sent(box)).toEqual(["Bulk | x", "Bulk | x"]);
      expect((await outbox(m.id)).filter((o) => o.kind === "sequence").map((o) => new Date(o.send_at).toISOString())).toEqual(Array(3).fill("2027-01-05T09:00:00.000Z"));
    }, 60_000);

    it("a deleted sequence's emails are cancelled, and an email that can't be read steps aside", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom", "Una"), mailboxId: m.id });
      await w.settle(); await tick(d);
      expect((await client(pg, t.people.ann).from("crm_sequences").delete().eq("id", s)).error).toBeNull();
      await backlog(t, m.id, 1, w.time, t.people.ann);
      // PostgREST refuses id=eq.null for a uuid
      const real = d.admin.from.bind(d.admin);
      d.admin.from = (table: string) => { const q = real(table), eq = q.eq.bind(q); q.eq = (c: string, v: unknown) => { if (v === null) throw new TypeError("eq null"); return eq(c, v); }; return q; };
      await minutes(7);
      expect((await outbox(m.id)).map((o) => o.status).sort()).toEqual(["cancelled", "cancelled", "sent", "sent"]);
      expect(w.warnings).toEqual([]);
      // one row always fails before it's claimed
      await backlog(t, m.id, 2, w.time, t.people.ann);
      const [bad] = await rows("select id::text as id from crm_outbox where status = 'queued' and mailbox_id = $1::uuid order by send_at, created_at, id limit 1", m.id);
      d.admin.from = (table: string) => { const q = real(table), eq = q.eq.bind(q); q.eq = (c: string, v: unknown) => { if (table === "crm_outbox" && v === bad.id && !(q as Any).write) throw new TypeError("no"); return eq(c, v); }; return q; };
      await minutes(7);
      expect(box.sends).toBe(3);
    }, 60_000);

    it("a Gmail account in two workspaces has one set of limits", async () => {
      const { w, t, d, box, join, account } = await studio();
      const m = await join(), two = await team(pg, { zed: "owner" });
      await pg.query("insert into workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'a@b.test', 'Ann', 'member', 'active')", [two.ws, t.people.ann]);
      const n = await act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { action: "saveMailbox", workspaceId: two.ws, mailAccountId: account }) as CrmMailbox; await w.settle();
      await backlog(t, m.id, 1, w.time, t.people.ann); await backlog(two, n.id, 1, w.time, t.people.ann);
      await tick(d);
      expect(box.sends).toBe(1);
      w.pass(4 * MIN); await tick(d);
      expect(box.sends).toBe(1);
      w.pass(2 * MIN); await tick(d);
      expect(box.sends).toBe(2);
    }, 60_000);
  });

  describe("following up", () => {
    it("doesn't write to someone who has just answered, in the conversation or in a new email", async () => {
      for (const reply of [true, false]) {
        const { w, t, d, as, box, join, people } = await studio();
        const m = await join(), s = await sequence(t, [TWO[0], { ...TWO[1], subject: reply ? "" : "Second", reply }]);
        await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
        await w.settle(); await tick(d);
        const [{ next_at }] = await rows("select next_at from crm_enrollments where sequence_id = $1::uuid", s);
        w.time = new Date(next_at).getTime() - MIN; await tick(d);                 // the mailbox has just been read
        box.add({ from: "Jane <jane@acme.com>", to: box.address, subject: "Yes please", threadId: reply ? box.mails[0].threadId : undefined, at: new Date(w.time + 1000) });
        w.pass(MIN + 1000); await tick(d); w.pass(MIN); await tick(d);
        expect(box.sends).toBe(1);
        expect(await enrolments(s)).toMatchObject([{ status: "replied" }]);
        expect((await outbox(m.id)).map((o) => o.status)).toEqual(["sent", "cancelled"]);
      }
    }, 60_000);

    it("keeps the subject when the conversation has gone from Gmail", async () => {
      const { w, t, d, as, box, join, people } = await studio();
      const m = await join(), s = await sequence(t);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await w.settle(); await tick(d);
      box.mails = []; w.pass(DAY + 10 * MIN); await tick(d); await tick(d);
      expect(sent(box)).toEqual(["Re: First | B body"]);
    }, 60_000);

    it("a lapsed sign-in makes automatic email wait, tells its owner once, and carries on by itself", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t);
      w.boxes.delete(box.token);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom", "Una"), mailboxId: m.id });
      await w.settle(); await minutes(8);
      expect((await enrolments(s)).map((e) => e.status)).toEqual(["active", "active", "active"]);
      expect((await rows("select error from crm_mailboxes where id = $1::uuid", m.id))[0].error).toMatch(/lost its connection/);
      expect(await rows("select 1 from crm_notices where user_id = $1::uuid", t.people.ann)).toHaveLength(1);
      await expect(as("ann")("sendEmail", { mailboxId: m.id, to: ["x@acme.com"], subject: "By hand", body: "x" })).resolves.toMatchObject({ status: "failed" });
      w.boxes.set(box.token, box); w.pass(HOUR); await tick(d); await minutes(12);
      expect(sent(box)).toEqual(Array(3).fill("First | A body"));
    }, 60_000);

    it("doesn't keep an email's text once it has gone", async () => {
      const { as, box, join, t, w } = await studio();
      const m = await join({ share: "full" });
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Pay", body: "SECRET SALARY" });
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Next", body: "Still to go", sendAt: new Date(w.time + HOUR).toISOString() });
      expect(box.mails[0].text).toContain("SECRET SALARY");
      const { data } = await client(pg, t.people.bob).from("crm_outbox").select("subject,body").order("created_at");
      expect(data).toEqual([{ subject: "Next", body: "Still to go" }]);          // what's gone is the mailbox's: whether Bob sees it is up to its sharing there
      expect((await outbox(m.id)).map((o) => o.body)).toEqual(["", "Still to go"]);
    }, 60_000);
  });

  describe("when something can't go", () => {
    it("a hundred emails that can't be written stop nobody else's, and say why", async () => {
      const bad = await studio(), good = await studio(bad.w, "zoe", { zoe: "owner" });
      const m = await bad.join(), s = await sequence(bad.t);
      // (published before there was a limit: publishing says no to it now)
      const long = [{ ...TWO[0], body: "x".repeat(200_500) }];
      expect((await client(pg, bad.t.people.ann).from("crm_sequences").update({ steps: long }).eq("id", s)).error).toBeNull();
      expect((await client(pg, bad.t.people.ann).rpc("crm_publish_sequence", { p_id: s })).error?.message).toContain("Email 1 is too long to send");
      await pg.query("update crm_sequences set published = jsonb_set(published, '{steps}', $2::jsonb) where id = $1::uuid", [s, JSON.stringify(long)]);
      const n = await good.join(), z = await sequence(good.t, TWO, ALL_DAY, "zoe");
      await bad.as("ann")("enroll", { sequenceId: s, recordIds: await bad.people(...Array.from({ length: 100 }, (_, i) => `P${i}`)), mailboxId: m.id });
      await good.as("zoe")("enroll", { sequenceId: z, recordIds: await good.people("Jane"), mailboxId: n.id });
      await bad.w.settle(); await bad.minutes(3);
      expect(sent(good.box)).toEqual(["First | A body"]);
      const [e] = await enrolments(s);
      expect(e).toMatchObject({ status: "failed", error: expect.stringMatching(/long/i) });
      expect((await enrolments(s)).every((x) => x.status === "failed")).toBe(true);
      expect(await rows("select title from crm_notices where user_id = $1::uuid", bad.t.people.ann)).toEqual([{ title: "A sequence email couldn't be written" }]);
    }, 100_000);

    it("one that keeps failing for another reason steps aside, and stays active", async () => {
      const { w, t, d, as, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t);
      const real = d.admin.from.bind(d.admin);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await pg.query("delete from crm_outbox"); await pg.query("update crm_enrollments set next_at = $2, status = 'active', step = 0 where sequence_id = $1::uuid", [s, new Date(w.time - MIN).toISOString()]);
      d.admin.from = ((table: string) => { if (table === "crm_outbox") throw new TypeError("boom"); return real(table); }) as Any;
      await tick(d);
      const [e] = await rows("select status, next_at from crm_enrollments where sequence_id = $1::uuid", s);
      expect(e.status).toBe("active");
      expect(new Date(e.next_at).getTime()).toBe(w.time + 10 * MIN);
      d.admin.from = real; await minutes(12);
      expect((await enrolments(s))[0]).toMatchObject({ status: "active", step: 1 });
    }, 60_000);

    it("waits out Gmail's daily limit, and a day of no answer, without giving anyone up", async () => {
      for (const status of [429, 503]) {
        const { w, t, as, box, join, people, minutes } = await studio();
        const m = await join(), s = await sequence(t), real = box.answer.bind(box), days = new Set<string>();      // the days Gmail said no on
        box.answer = (path, q, body) => { if (path !== "/messages/send") return real(path, q, body); days.add(new Date(w.time).toISOString().slice(0, 10)); return { status, body: {} }; };
        await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom", "Una"), mailboxId: m.id });
        await w.settle(); await minutes(8 * 60, 10);
        expect((await enrolments(s)).map((e) => e.status)).toEqual(["active", "active", "active"]);
        const told = await rows("select title from crm_notices where user_id = $1::uuid", t.people.ann);
        expect(told.length).toBe(status === 429 ? days.size : 0);
        const byHand = await as("ann")("sendEmail", { mailboxId: m.id, to: ["x@acme.com"], subject: "By hand", body: "x" });
        await minutes(4 * 60, 10);
        expect((await rows("select status from crm_outbox where id = $1::uuid", byHand.id))[0].status).toBe("failed");      // someone is waiting on this one
        box.answer = real; await minutes(90);
        expect(sent(box).sort()).toEqual(Array(3).fill("First | A body"));
      }
    }, 100_000);

    it("too much asked of Google in one minute puts an email off for minutes and nobody is told; its limit for the day, for an hour", async () => {
      for (const [status, wait, told] of [[403, 2, 0], [429, 60, 1]] as const) {
        const { w, t, as, box, join, people, minutes } = await studio(), real = box.answer.bind(box); let full = true;
        const m = await join(), s = await sequence(t);
        box.answer = (path, q, body) => (path === "/messages/send" && full ? { status, body: TOO_FAST } : real(path, q, body));
        await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom"), mailboxId: m.id });
        await w.settle(); full = false;
        const due = (await outbox(m.id)).map((o) => Math.round((new Date(o.send_at).getTime() - w.time) / MIN));
        expect([status, Math.max(...due)]).toEqual([status, wait]);
        expect(await rows("select title from crm_notices where user_id = $1::uuid", t.people.ann)).toHaveLength(told);
        await minutes(wait + 10);
        expect([status, sent(box)]).toEqual([status, Array(2).fill("First | A body")]);
      }
    }, 60_000);

    it("an address that sent the last one back isn't followed up", async () => {
      const { w, t, d, as, box, join, people } = await studio();
      const m = await join(), s = await sequence(t);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Tom"), mailboxId: m.id });
      await w.settle(); await tick(d);
      const [{ next_at }] = await rows("select next_at from crm_enrollments where sequence_id = $1::uuid", s);
      w.time = new Date(next_at).getTime() - MIN; await tick(d);
      box.add({ from: "mailer-daemon@googlemail.com", to: box.address, subject: "Delivery Status Notification (Failure)", threadId: box.mails[0].threadId, headers: { "X-Failed-Recipients": "tom@acme.com" }, at: new Date(w.time + 1000) });
      w.pass(MIN + 1000); await tick(d); w.pass(MIN); await tick(d);
      expect(box.sends).toBe(1);
      expect(await enrolments(s)).toMatchObject([{ status: "bounced" }]);
      expect(await rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid", t.ws)).toEqual([{ email: "tom@acme.com", reason: "bounce" }]);
    }, 60_000);

    it("a version published while an email is going is the one that decides what's next", async () => {
      const { w, t, d, as, box, join, people } = await studio();
      const m = await join(), s = await sequence(t), real = box.answer.bind(box);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      let once = true; const wait: Promise<unknown>[] = [];
      const fetch0 = d.fetch;
      d.fetch = (async (u: Any, i: Any) => { if (once && String(u).endsWith("/messages/send")) { once = false; await publish(t, "ann", s, [TWO[0], { ...TWO[1], delayDays: 5 }]); } return await fetch0(u, i); }) as typeof fetch;
      await w.settle(); await tick(d); await Promise.all(wait); box.answer = real;
      expect(once).toBe(false);
      const [e] = await rows("select next_at from crm_enrollments where sequence_id = $1::uuid", s);
      expect(new Date(e.next_at).getTime() - w.time).toBeGreaterThan(4 * DAY);
    }, 60_000);
  });

  describe("while someone is away", () => {
    const AWAY = (box: FakeMailbox, w: World, text: string) => ({ from: "jane@acme.com", to: box.address, subject: "Automatic reply: First", threadId: box.mails[0].threadId, headers: { "Auto-Submitted": "auto-replied" }, text, at: new Date(w.time) });
    async function away(settings: object, text = "I'm away. Back on SECRET") {
      const k = await studio(); k.w.time = Date.parse("2027-03-01T10:00:00Z");
      const m = await k.join(), s = await sequence(k.t, TWO, { ...ALL_DAY, ...settings });
      await k.as("ann")("enroll", { sequenceId: s, recordIds: await k.people("Jane"), mailboxId: m.id });
      await k.w.settle(); await tick(k.d);
      const real = k.box.answer.bind(k.box);
      k.box.answer = (path, q, body) => { const x = q.get("format") === "full" && path.startsWith("/messages/") ? k.box.mails.find((y) => path.endsWith(`/${y.id}`)) : null; return x ? { status: 200, body: { id: x.id, payload: { mimeType: "text/plain", headers: [], body: { data: Buffer.from(x.text).toString("base64url") } } } } : real(path, q, body); };
      k.w.pass(MIN); k.box.add(AWAY(k.box, k.w, text)); k.w.pass(6 * MIN); await tick(k.d);
      const row = async () => (await rows("select id::text as id, status, next_at, away_until::text as away from crm_enrollments where sequence_id = $1::uuid", s))[0];
      return { ...k, m, s, row };
    }
    it("the next email waits until they're back, counted once, and none of the reply is kept", async () => {
      const { w, d, box, row, minutes } = await away({}, "Hello, I am out of the office until 10 March 2027. SECRETWORD");
      expect(await row()).toMatchObject({ status: "active", away: "2027-03-10" });
      expect(new Date((await row()).next_at).toISOString()).toBe("2027-03-11T00:00:00.000Z");
      for (const t of ["crm_enrollments", "crm_mailbox_state", "crm_interactions", "crm_notices"]) expect(JSON.stringify(await rows(`select * from ${t}`))).not.toContain("SECRETWORD");
      w.time = Date.parse("2027-03-10T12:00:00Z"); await tick(d);
      expect(box.sends).toBe(1);
      w.time = Date.parse("2027-03-11T00:01:00Z"); await minutes(12);
      expect(box.sends).toBe(2);
      expect((await row()).away).toBeNull();
    }, 60_000);
    it("five days when they don't say, nothing when it's switched off, and Send anyway sends", async () => {
      const off = await away({ pauseWhenAway: false }, "Away until 10 March 2027");
      expect((await off.row()).away).toBeNull();
      const k = await away({}, "Thanks for your email. I'll read it soon.");
      expect(await k.row()).toMatchObject({ status: "active", away: "2027-03-06" });
      k.w.time = Date.parse("2027-03-03T12:00:00Z"); await tick(k.d);
      expect(k.box.sends).toBe(1);
      await k.as("ann")("updateEnrollment", { id: (await k.row()).id, to: "active" });
      await k.w.settle(); await k.minutes(3);
      expect(k.box.sends).toBe(2);
    }, 60_000);
  });

  describe("sending for a teammate", () => {
    it("only a sequence, in the owner's name, and only while the owner allows it", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t, [{ id: "a", delayDays: 0, subject: "Hi", body: "From {{sender.first_name}}", reply: false }, TWO[1]]), [jane, tom] = await people("Jane", "Tom");
      await expect(as("bob")("enroll", { sequenceId: s, recordIds: [jane], mailboxId: m.id })).rejects.toThrow("your own mailbox");
      await expect(as("bob")("saveMailbox", { id: m.id, mailAccountId: m.mailAccountId, senders: [t.people.bob] })).rejects.toThrow();
      await as("ann")("saveMailbox", { id: m.id, senders: [t.people.bob, "00000000-0000-4000-8000-000000000000"] });
      expect((await rows("select senders from crm_mailboxes where id = $1::uuid", m.id))[0].senders).toEqual([t.people.bob]);
      await as("bob")("enroll", { sequenceId: s, recordIds: [jane], mailboxId: m.id });
      await w.settle(); await minutes(1);
      expect(sent(box)).toEqual(["Hi | From Ann"]);
      expect(box.mails[0].headers.From).toContain("Ann Test");
      await expect(as("bob")("sendEmail", { mailboxId: m.id, to: ["x@acme.com"], subject: "s", body: "b" })).rejects.toThrow("your own mailbox");
      await expect(as("bob")("sendMass", { mailboxId: m.id, recordIds: [tom], subject: "s", body: "b" })).rejects.toThrow("your own mailbox");
      // taken off between two emails: the next waits, and Bob is told why
      await as("bob")("enroll", { sequenceId: s, recordIds: [tom], mailboxId: m.id });
      await as("ann")("saveMailbox", { id: m.id, senders: [] });
      await w.settle(); w.pass(DAY + HOUR); await tick(d); await minutes(3);
      expect(box.sends).toBe(1);
      expect((await enrolments(s)).map((e) => [e.status, e.error])).toEqual([["paused", "Ann's mailbox isn't shared with you any more."], ["paused", "Ann's mailbox isn't shared with you any more."]]);
      expect(await rows("select distinct title from crm_notices where user_id = $1::uuid", t.people.bob)).toEqual([{ title: "A sequence of yours is paused" }]);
      const [{ id }] = await rows("select id::text as id from crm_enrollments where email = 'jane@acme.com' and sequence_id = $1::uuid", s);
      await expect(as("bob")("updateEnrollment", { id, to: "active" })).rejects.toThrow("isn't shared with you any more");
      expect(box.sends).toBe(1);
    }, 60_000);
  });

  describe("protected, shared and private", () => {
    const anyone = (t: Team) => pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
    const only = (id: Id) => rows("select id::text as id, title, share, protected, share_with from crm_interactions where mailbox_id = $1::uuid order by at", id);
    it("email with a protected address opens for its owner alone, whatever the mailbox shares", async () => {
      const { w, t, as, box, join } = await studio(undefined, "bob", { ann: "owner", bob: "member", cat: "admin" });
      await anyone(t);
      await pg.query("update crm_settings set protected_list = '{doctor.com}' where workspace_id = $1::uuid", [t.ws]);
      box.add({ from: "gp@doctor.com", to: box.address, subject: "RESULTS", at: new Date(w.time - DAY) });
      const m = await join({ share: "full", shareWith: [t.people.cat] });
      const [i] = await only(m.id);
      expect(i).toMatchObject({ title: null, share: "metadata", protected: true });
      expect(await as("bob")("thread", { interactionId: i.id })).toHaveLength(1);
      for (const who of ["ann", "cat"]) {
        await expect(as(who)("thread", { interactionId: i.id })).rejects.toThrow("only its owner can open it");
        await expect(as(who)("attachment", { interactionId: i.id, messageId: box.mails[0].id, attachmentId: "x" })).rejects.toThrow("only its owner can open it");
        await expect(as(who)("requestAccess", { interactionId: i.id })).rejects.toThrow("only its owner can open it");
        await expect(as(who)("shareInteraction", { id: i.id, share: "full" })).rejects.toThrow("only its owner can open it");
      }
      await expect(as("bob")("shareInteraction", { id: i.id, share: "full" })).rejects.toThrow("can't be shared");
      await as("bob")("saveMailbox", { id: m.id, share: "metadata" }); await as("bob")("saveMailbox", { id: m.id, share: "full" });
      expect((await only(m.id))[0].share).toBe("metadata");
    }, 60_000);

    it("a protected message inside a shared conversation stays its owner's", async () => {
      const { w, t, as, box, join } = await studio();
      await anyone(t);
      await pg.query("update crm_settings set protected_list = '{doctor.com}' where workspace_id = $1::uuid", [t.ws]);
      const a = box.add({ from: "jane@acme.com", to: box.address, subject: "Plan", at: new Date(w.time - 2 * DAY), text: "open words" });
      box.add({ from: "gp@doctor.com", to: box.address, subject: "Plan", threadId: a.threadId, at: new Date(w.time - DAY), text: "PRIVATE words" });
      const m = await join({ share: "full", shareWith: [t.people.bob] }), i = (await only(m.id)).find((x) => !x.protected)!;
      const got = await as("bob")("thread", { interactionId: i.id });
      expect(JSON.stringify(got)).toContain("open words"); expect(JSON.stringify(got)).not.toContain("PRIVATE");
      expect(await as("ann")("thread", { interactionId: i.id })).toHaveLength(2);
    }, 60_000);

    it("asking to read an email can be answered, isn't repeated, and named people read it in full", async () => {
      const { w, t, as, box, join } = await studio(undefined, "ann", { ann: "owner", bob: "member", cat: "member" });
      await anyone(t);
      box.add({ from: "jane@acme.com", to: box.address, subject: "Plan", at: new Date(w.time - DAY) });
      const m = await join({ share: "metadata" }), [i] = await only(m.id);
      await expect(as("bob")("thread", { interactionId: i.id })).rejects.toThrow();
      await as("bob")("requestAccess", { interactionId: i.id }); await as("bob")("requestAccess", { interactionId: i.id });
      const asked = await rows("select action, link from crm_notices where user_id = $1::uuid and kind = 'email_request'", t.people.ann);
      expect(asked).toEqual([{ link: `/crm/emails?open=${i.id}`, action: { kind: "email_access", interactionId: i.id, userId: t.people.bob, state: "open" } }]);
      await expect(as("bob")("shareInteraction", { id: i.id, shareWith: [t.people.bob] })).rejects.toThrow("Only the person whose mailbox");
      await as("ann")("shareInteraction", { id: i.id, share: "metadata", shareWith: [t.people.bob, t.people.ann, "nobody"] });
      expect((await only(m.id))[0].share_with).toEqual([t.people.bob]);
      expect(await as("bob")("thread", { interactionId: i.id })).toHaveLength(1);
      await expect(as("cat")("thread", { interactionId: i.id })).rejects.toThrow();
    }, 60_000);

    it("your own keep-out list is yours alone, and takes out what's there only when asked", async () => {
      const { w, t, d, as, box, join, own } = await studio();
      const b = await own("bob");
      await anyone(t);
      box.add({ from: "sis@home.com", to: box.address, subject: "Family", at: new Date(w.time - 3 * DAY) });
      box.add({ from: "jane@acme.com", to: `${box.address}, sis@home.com, tom@acme.com`, subject: "Both", at: new Date(w.time - 2 * DAY) });
      b.box.add({ from: "sis@home.com", to: b.box.address, subject: "Bob's", at: new Date(w.time - DAY) });
      const m = await join({ share: "subject" }), n = await join({ share: "subject" }, "bob", b.account);
      const kept = await as("ann")("saveMailbox", { id: m.id, blockList: ["@Home.com", "https://www.home.com/x"] });
      expect(kept.blockList).toEqual(["home.com"]);
      await expect(as("ann")("saveMailbox", { id: m.id, blockList: ["not a place"] })).rejects.toThrow("isn't an address or a domain");
      expect((await only(m.id)).map((x) => x.title)).toEqual(["Family", "Both"]);
      const seen = await client(pg, t.people.bob).from("crm_mailboxes").select("block_list");
      expect(seen.error).toBeTruthy();
      await pg.query("update workspace_members set role = 'admin' where workspace_id = $1::uuid and user_id = $2::uuid", [t.ws, t.people.bob]);
      expect(JSON.stringify(await as("bob")("syncMailbox", { id: m.id }))).not.toContain("home.com");
      expect(JSON.stringify(await as("ann")("syncMailbox", { id: m.id }))).toContain("home.com");
      box.add({ from: "sis@home.com", to: box.address, subject: "Again", at: new Date(w.time) }); w.pass(6 * MIN); await tick(d);
      await as("ann")("saveMailbox", { id: m.id, removeFiled: true }); await w.settle();
      expect((await only(m.id)).map((x) => x.title)).toEqual(["Both"]);
      expect(JSON.stringify(await rows("select participants from crm_interactions where mailbox_id = $1::uuid", m.id))).not.toContain("home.com");
      expect((await only(n.id)).map((x) => x.title)).toEqual(["Bob's"]);
    }, 60_000);

    it("someone who was forgotten doesn't come back with their email", async () => {
      const { w, t, d, box, join } = await studio();
      await pg.query("insert into crm_forget_keys (workspace_id, secret) values ($1::uuid, repeat('pepper', 6))", [t.ws]);
      await pg.query("insert into crm_forgotten (workspace_id, code) values ($1::uuid, public.crm_forget_code($1::uuid, 'Jane@Acme.com'))", [t.ws]);
      await pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
      box.add({ from: "jane@acme.com", to: box.address, subject: "Hello", at: new Date(w.time - DAY) }); box.add({ from: "tom@beta.com", to: `${box.address}, jane@acme.com`, subject: "Both", at: new Date(w.time - DAY) });
      const m = await join(); w.pass(6 * MIN); await tick(d);
      expect(w.warnings).toEqual([]);
      expect(await only(m.id)).toHaveLength(1);
      expect(JSON.stringify(await rows("select participants from crm_interactions where workspace_id = $1::uuid", t.ws)) + JSON.stringify(await rows("select values from crm_records where workspace_id = $1::uuid", t.ws))).not.toMatch(/jane@|acme/i);
    }, 60_000);

    it("someone first met through a bare address gets their full name once it's known, unless somebody has given them one", async () => {
      const { w, t, d, box, join } = await studio();
      for (const to of ["lee@wong.com", "jo@carter.com", "sam@same.com"]) box.add({ from: box.address, to, subject: "Hello", labels: ["SENT"], at: new Date(w.time - 3 * DAY) });
      await join();
      const names = async () => (await rows("select r.name from crm_records r join crm_objects o on o.id = r.object_id where r.workspace_id = $1::uuid and o.slug = 'people' order by 1", t.ws)).map((r) => r.name);
      expect(await names()).toEqual(["Jo", "Lee", "Sam"]);
      await pg.query("select set_config('request.jwt.claims', '', false)");
      await pg.query("update crm_records set name = 'Joanna', \"values\" = jsonb_set(\"values\", array[$2::text], '{\"first\":\"Joanna\",\"last\":\"\",\"full\":\"Joanna\"}') where workspace_id = $1::uuid and name = 'Jo'", [t.ws, t.attr("people", "name")]);
      for (const [from, n] of [["Lee Wong <lee@wong.com>", 1], ["Jo Carter <jo@carter.com>", 2], ["Sam <sam@same.com>", 3]] as const) box.add({ from, to: box.address, subject: `Re: Hello ${n}`, at: new Date(w.time + n * MIN) });
      w.pass(6 * MIN); await tick(d);
      expect(w.warnings).toEqual([]);
      expect(await names()).toEqual(["Joanna", "Lee Wong", "Sam"]);
    }, 60_000);

    it("companies are named after themselves, not after the ending of their address, and stay apart", async () => {
      const { w, t, d, box, save, join } = await studio();
      const hosts = ["ac", "co", "com", "edu", "gov", "net", "org", "or"].flatMap((kind) => ["uk", "sg", "au"].flatMap((country) => [`blue-river.${kind}.${country}`, `mail.redkite.${kind}.${country}`]));
      hosts.forEach((h, i) => box.add({ from: box.address, to: `jo${i}@${h}`, at: new Date(w.time - (i + 1) * HOUR) }));
      const called = async () => Object.fromEntries((await rows('select name, "values" -> $2 ->> 0 as host from crm_records where object_id = $1::uuid', t.object("companies"), t.attr("companies", "domains"))).map((r) => [r.host, r.name]));
      await join();
      const names = Object.fromEntries(hosts.map((h) => [h, h.startsWith("blue") ? "Blue River" : "Redkite"]));
      expect(await called()).toEqual(names);
      // one that comes with a person who's added by hand is put right too, and one that somebody has named stays as it is
      await save("companies", [{ name: "The Edu", domains: ["greenhill.edu.sg"] }]); await save("people", [{ name: { first: "Al", last: "", full: "Al" }, email_addresses: ["al@tall-oak.edu.sg"] }]);
      expect((await called())["tall-oak.edu.sg"]).toBe("Edu");
      await pg.query("update crm_changes set at = $2 where workspace_id = $1::uuid and source = 'person'", [t.ws, new Date(w.time + 1000).toISOString()]);
      w.pass(5 * MIN); await tick(d);
      expect(await called()).toEqual({ ...names, "greenhill.edu.sg": "The Edu", "tall-oak.edu.sg": "Tall Oak" });
    }, 60_000);

    it("an email or a name cut in the middle of an emoji doesn't hold the mailbox up", async () => {
      const { w, t, box, join } = await studio(), face = "\u{1F600}";
      box.add({ from: box.address, to: `"b${face.repeat(300)}" <jane@acme.com>`, subject: "a" + face.repeat(400), at: new Date(w.time - HOUR) });
      box.add({ from: box.address, to: "tom@acme.com", subject: "The one before", at: new Date(w.time - DAY) });
      const at = { dateTime: new Date(w.time + DAY).toISOString() };
      box.events.push({ id: "e", iCalUID: "e@google.com", status: "confirmed", summary: "A meeting", created: at.dateTime, start: at, end: at, attendees: [{ email: "jane@acme.com", displayName: "b" + face.repeat(80) }] });
      await join();
      expect((await rows("select title from crm_interactions where workspace_id = $1::uuid order by at", t.ws)).map((r) => r.title)).toEqual(["The one before", "a" + face.repeat(249), "A meeting"]);
    }, 60_000);

    it("the owner's other addresses never become a contact", async () => {
      const { w, t, as, box, join } = await studio();
      await pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
      const real = box.answer.bind(box);
      box.answer = (path, q, body) => (path === "/settings/sendAs" ? { status: 200, body: { sendAs: [{ sendAsEmail: box.address, isPrimary: true }, { sendAsEmail: "ann@listed.com", verificationStatus: "accepted" }] } } : real(path, q, body));
      box.add({ from: "Ann <ann@other-brand.com>", to: "jane@acme.com", labels: ["SENT"], at: new Date(w.time - DAY) });
      box.add({ from: "jane@acme.com", to: "ann@other-brand.com, ann@listed.com", at: new Date(w.time - HOUR) });
      await join();
      const all = JSON.stringify(await rows("select values from crm_records where workspace_id = $1::uuid", t.ws));
      expect(all).toContain("jane@acme.com"); expect(all).not.toMatch(/other-brand|listed\.com/);
      expect(await as("ann")("sendAsAddresses", { mailboxId: (await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws))[0].id })).toEqual([{ address: box.address, name: "" }, { address: "ann@listed.com", name: "" }]);
    }, 60_000);
  });

  describe("files, formatting and addresses", () => {
    /** A bucket, as the app fills it, and Gmail's answer with whole messages. */
    async function desk() {
      const k = await studio(), files = new Map<string, { bytes: Uint8Array; at: number }>(), raws: string[] = [], real = k.box.answer.bind(k.box);
      (k.d.admin as Any).storage = { from: () => ({
        download: async (path: string) => (files.has(path) ? { data: new Blob([files.get(path)!.bytes as BlobPart]), error: null } : { data: null, error: { message: "Object not found" } }),
        list: async (prefix: string, o: { offset?: number } = {}) => {
          const names = new Map<string, Any>();
          for (const [path, f] of files) if (!prefix || path.startsWith(`${prefix}/`)) { const [head, ...rest] = (prefix ? path.slice(prefix.length + 1) : path).split("/"); names.set(head, { name: head, id: rest.length ? null : path, created_at: rest.length ? null : new Date(f.at).toISOString() }); }
          return { data: [...names.values()].slice(o.offset ?? 0, (o.offset ?? 0) + 100), error: null };
        },
        remove: async (paths: string[]) => { for (const x of paths) files.delete(x); return { error: null }; },
      }) };
      k.box.answer = (path, q, body) => {
        if (path === "/messages/send") raws.push(Buffer.from(body.raw, "base64url").toString());
        if (path === "/settings/sendAs") return { status: 200, body: { sendAs: [{ sendAsEmail: k.box.address, isPrimary: true, displayName: "Ann" }, { sendAsEmail: "hello@studio.test", displayName: "The Studio", verificationStatus: "accepted" }, { sendAsEmail: "waiting@studio.test", verificationStatus: "pending" }] } };
        return real(path, q, body);
      };
      const file = (name: string, size = 5, who = "ann", at = k.w.time) => { const path = `${k.t.ws}/${k.t.people[who]}/${name}`; files.set(path, { bytes: new Uint8Array(size).fill(65), at }); return { id: name, name, mime: "text/plain", size, path }; };
      return { ...k, files, raws, file };
    }
    /** one part of what was sent, by type */
    const part = (raw: string, type: string) => { const m = new RegExp(`Content-Type: ${type}[^]*?\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`).exec(raw); return m ? Buffer.from(m[1], "base64").toString() : null; };

    it("sends files and formatting, then keeps neither", async () => {
      const { t, as, join, files, raws, file } = await desk();
      const m = await join({ signatures: [{ id: "s1", name: "Usual", html: "<p>Ann, <b>Studio</b><script>x</script></p>" }, { id: "s2", name: "Short", html: "<p>A.</p>" }], defaultSignature: "s1" });
      expect(m).toMatchObject({ signature: "Ann, Studio", signatures: [{ html: "<p>Ann, <b>Studio</b></p>" }, {}] });
      const send = (more: object) => as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Plan", body: "Hello there", ...more });
      const o = await send({ html: '<p onclick="x">Hello <b>there</b><img src=x></p>', attachments: [file("plan.txt")] });
      expect(o).toMatchObject({ status: "sent", body: "", attachments: [] }); expect(o.html ?? null).toBeNull();
      expect(part(raws[0], "text/plain")).toMatch(/^Hello there[^]*Ann, Studio/);
      expect(part(raws[0], "text/html")).toContain("<body><p>Hello <b>there</b></p><p>Ann, <b>Studio</b></p></body>");
      expect(raws[0]).toMatch(/Content-Disposition: attachment;\s+filename="plan.txt"[^]*QUFBQUE=/);
      expect(files.size).toBe(0);
      expect(await rows("select body, html, attachments from crm_outbox where workspace_id = $1::uuid", t.ws)).toEqual([{ body: "", html: null, attachments: [] }]);
      await send({ signatureId: "s2" }); await send({ signatureId: "" });
      expect(raws[1]).toBeTruthy();
      const words = (raw: string) => Buffer.from(raw.split("\r\n\r\n").slice(1).join(""), "base64").toString();
      expect(words(raws[1])).toMatch(/Hello there\s+A\.\s*$/); expect(words(raws[2]).trim()).toBe("Hello there");
    }, 60_000);

    it("goes to people by name, on the email and on the timeline, unless whoever sends it can't see them", async () => {
      const { t, as, save, join, own, raws } = await desk(), m = await join();
      await save("people", [{ name: { first: "Lena", last: "Brandt", full: "Lena Brandt" }, email_addresses: ["lena@brightlane.test"] }, { name: { first: "Zoë", last: "Ortiz", full: "Zoë \"Zo\" Ortiz" }, email_addresses: ["zoe@brightlane.test"] }]);
      const head = (name: string, raw = raws[raws.length - 1]) => new RegExp(`^${name}: (.*)$`, "m").exec(raw)?.[1].trim();
      const send = (more: object = {}, who = "ann", mailboxId = m.id) => as(who)("sendEmail", { mailboxId, to: ["Lena@brightlane.test"], subject: "Kick-off agenda", body: "Hello there", ...more });
      await send({ cc: ["zoe@brightlane.test", "stranger@else.test"] });
      expect(head("To")).toBe('"Lena Brandt" <lena@brightlane.test>');
      expect(head("Cc")).toBe(`=?UTF-8?B?${Buffer.from("Zoë Zo Ortiz").toString("base64")}?= <zoe@brightlane.test>, stranger@else.test`);
      const [row] = await rows("select participants from crm_interactions where workspace_id = $1::uuid and title = 'Kick-off agenda'", t.ws);
      expect(row.participants).toEqual(expect.arrayContaining([expect.objectContaining({ email: "lena@brightlane.test", name: "Lena Brandt", role: "to" })]));
      // people kept from the team: an admin still sees them, a member writes to an address
      await pg.query("update crm_objects set access = '{\"workspace\":0,\"members\":{}}'::jsonb where workspace_id = $1::uuid and slug = 'people'", [t.ws]);
      await send({ subject: "Still by name" }); expect(head("To")).toBe('"Lena Brandt" <lena@brightlane.test>');
      const his = await own("bob"), bobs = await join({}, "bob", his.account), real = his.box.answer.bind(his.box), out: string[] = [];
      his.box.answer = (path, q, body) => { if (path === "/messages/send") out.push(Buffer.from(body.raw, "base64url").toString()); return real(path, q, body); };
      await send({ subject: "Only an address" }, "bob", bobs.id);
      expect(head("To", out[0])).toBe("lena@brightlane.test");
    }, 60_000);

    it("takes only the sender's own files, of kinds that arrive, few and small enough, and says when one has gone", async () => {
      const { t, w, as, join, files, file } = await desk();
      const m = await join(), send = (attachments: object[], more: object = {}) => as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Plan", body: "Hello", attachments, ...more });
      const mine = file("a.txt");
      await expect(send([file("b.txt", 5, "bob")])).rejects.toThrow("isn't yours");
      await expect(send([{ ...mine, path: `${t.ws}/${t.people.ann}/../${t.people.bob}/b.txt` }])).rejects.toThrow("isn't yours");
      await expect(send([{ ...mine, name: "run.EXE" }])).rejects.toThrow("turn away");
      await expect(send([{ ...mine, size: 21 * 1024 * 1024 }])).rejects.toThrow("20 MB");
      await expect(send(Array.from({ length: 21 }, (_, i) => ({ ...mine, path: `${mine.path}${i}` })))).rejects.toThrow("20 files");
      files.set(mine.path, { bytes: new Uint8Array(21 * 1024 * 1024), at: w.time });          // says it's small, and isn't
      expect(await send([mine])).toMatchObject({ status: "failed", error: expect.stringContaining("20 MB") });
      const lost = await send([{ ...mine, path: `${mine.path}-gone` }]);
      expect(lost).toMatchObject({ status: "failed", error: expect.stringContaining("isn't there any more") });
      await as("ann")("cancelEmail", { id: lost.id });                               // given up on: its words go too
      expect((await rows("select status, body, attachments from crm_outbox where id = $1::uuid", lost.id))[0]).toEqual({ status: "cancelled", body: "", attachments: [] });
    }, 60_000);

    it("one to several people keeps its files until the last has gone; a week-old file nobody sent is cleared away", async () => {
      const { t, w, d, as, join, people, files, file, minutes, raws } = await desk();
      await pg.query("update crm_settings set postal_address = '1 High Street' where workspace_id = $1::uuid", [t.ws]);
      const m = await join(), f = file("menu.txt");
      const out = await as("ann")("sendMass", { mailboxId: m.id, recordIds: await people("Jane", "Tom"), subject: "Hi {{first_name}}", body: "Dear {{first_name}}", html: "<p>Dear <b>{{first_name}}</b></p>", attachments: [f] });
      expect(JSON.stringify(out)).toBeTruthy();
      await w.settle(); for (let i = 0; i < 20 && raws.length < 1; i++) await minutes(1);
      expect(raws).toHaveLength(1); expect(files.has(f.path)).toBe(true);
      await minutes(15);
      expect(raws).toHaveLength(2); expect(files.has(f.path)).toBe(false);
      expect(raws.map((r) => /Dear <b>\w+<\/b>/.exec(part(r, "text/html")!)![0]).sort()).toEqual(["Dear <b>Jane</b>", "Dear <b>Tom</b>"]);
      expect(part(raws[0], "text/html")).toContain("/unsubscribe?t="); expect(part(raws[0], "text/plain")).toContain("/unsubscribe?t=");
      const old = file("old.txt", 5, "ann", w.time - 8 * DAY), waiting = file("waiting.txt", 5, "ann", w.time - 8 * DAY), fresh = file("fresh.txt");
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["x@acme.com"], subject: "s", body: "b", attachments: [waiting], sendAt: new Date(w.time + 5 * DAY).toISOString() });
      w.time = Math.ceil(w.time / HOUR) * HOUR + 17 * MIN; await tick(d);
      expect([files.has(old.path), files.has(waiting.path), files.has(fresh.path)]).toEqual([false, true, true]);
    }, 60_000);

    it("sends from another address only when Google says it may", async () => {
      const { as, box, join } = await desk();
      const m = await join(), send = (fromAddress: string) => as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Plan", body: "Hello", fromAddress });
      expect(await as("ann")("sendAsAddresses", { mailboxId: m.id })).toEqual([{ address: box.address, name: "Ann" }, { address: "hello@studio.test", name: "The Studio" }]);
      await send("Hello@studio.test");
      expect(box.mails.at(-1)!.headers.From).toBe('"The Studio" <hello@studio.test>');
      for (const bad of ["waiting@studio.test", "boss@bank.com"]) await expect(send(bad)).rejects.toThrow("doesn't let");
    }, 60_000);

    it("opens a file on a received email for whoever may read that email, and nobody else", async () => {
      const { w, t, as, box, join } = await desk();
      await pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
      const mail = box.add({ from: "jane@acme.com", to: box.address, subject: "Plan", at: new Date(w.time - DAY) }), real = box.answer.bind(box);
      box.answer = (path, q, body) => {
        if (path === `/threads/${mail.threadId}`) return { status: 200, body: { id: mail.threadId, messages: [{ id: mail.id, threadId: mail.threadId, labelIds: ["INBOX"], internalDate: String(mail.at), payload: { mimeType: "multipart/mixed", headers: Object.entries(mail.headers).map(([name, value]) => ({ name, value })), parts: [{ mimeType: "text/plain", body: { data: "aGk", size: 2 } }, { mimeType: "application/pdf", filename: "deck.pdf", body: { attachmentId: "ATTACHED1", size: 3 } }] } }] } };
        return path === `/messages/${mail.id}/attachments/ATTACHED1` ? { status: 200, body: { data: "_-8", size: 2 } } : real(path, q, body);
      };
      const m = await join({ share: "subject" }), [{ id }] = await rows("select id::text as id from crm_interactions where mailbox_id = $1::uuid", m.id), ask = { interactionId: id, messageId: mail.id, attachmentId: "ATTACHED1" };
      expect(await as("ann")("attachment", ask)).toEqual({ name: "deck.pdf", mime: "application/pdf", data: "/+8=" });
      await expect(as("bob")("attachment", ask)).rejects.toThrow();
      await as("ann")("shareInteraction", { id, share: "full" });
      expect(await as("bob")("attachment", ask)).toMatchObject({ name: "deck.pdf" });
      await expect(as("bob")("attachment", { ...ask, messageId: "ffff" })).rejects.toThrow("isn't in the mailbox");
    }, 60_000);
  });

  describe("older email and coming back", () => {
    it("brings in older email in parts, for its owner only, and says how far it's got", async () => {
      const { w, t, d, as, box, join, minutes } = await studio();
      await pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
      for (let i = 0; i < 700; i++) box.add({ from: "jane@acme.com", to: box.address, subject: `Old ${i}`, at: new Date(w.time - 400 * DAY - i * HOUR) });
      box.add({ from: "jane@acme.com", to: box.address, subject: "Too old", at: new Date(w.time - 900 * DAY) });
      const m = await join(), count = async () => (await rows("select count(*)::int as n from crm_interactions where mailbox_id = $1::uuid", m.id))[0].n;
      expect(await count()).toBe(0);
      const day = (n: number) => new Date(w.time - n * DAY).toISOString().slice(0, 10);
      await expect(as("bob")("olderEmail", { mailboxId: m.id, to: day(700) })).rejects.toThrow("your own mailbox");
      await expect(as("ann")("olderEmail", { mailboxId: m.id, to: day(2500) })).rejects.toThrow("5 years");
      await expect(as("ann")("olderEmail", { mailboxId: m.id, to: day(30) })).rejects.toThrow("here already");
      expect((await as("ann")("olderEmail", { mailboxId: m.id, to: day(700) })).progress).toBeLessThan(100);
      await w.settle();
      expect(await count()).toBe(500);
      await minutes(15);
      expect(await count()).toBe(700);
      expect((await rows("select progress from crm_mailboxes where id = $1::uuid", m.id))[0].progress).toBe(100);
      expect(d.now().getTime()).toBe(w.time);
    }, 60_000);

    it("a mailbox connected again in Mail is picked up straight away, and can send at once", async () => {
      const { w, t, d, as, join, box, account } = await studio();
      const m = await join();
      await pg.query("delete from mail_accounts where id = $1::uuid", [account]);
      for (let i = 0; i < 6; i++) { w.pass(HOUR); await tick(d); }                                            // by now it's only tried once in a while
      await pg.query("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01')", [t.people.ann, box.address.toUpperCase(), box.token]);
      expect(await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Back", body: "x" })).toMatchObject({ status: "sent" });
      await pg.query("update crm_mailboxes set mail_account_id = null where id = $1::uuid", [m.id]);
      w.pass(MIN); await tick(d);
      expect((await rows("select mail_account_id is not null as back, error from crm_mailboxes where id = $1::uuid", m.id))[0]).toEqual({ back: true, error: null });
    }, 60_000);
  });

  describe("a sign-in that has run out", () => {
    const told = (t: Team) => rows("select title, link from crm_notices where user_id = $1::uuid", t.people.ann);
    const error = async (m: Id) => (await rows("select error from crm_mailboxes where id = $1::uuid", m))[0].error;
    /** Google isn't answering */
    const away = { answer: () => ({ status: 503, body: {} }) } as unknown as FakeMailbox;

    it("is said once, whatever happens while it stays that way, and again only when it's lost again", async () => {
      const { w, t, d, box, join } = await studio();
      const m = await join(), news = { title: `Kanbo lost its connection to ${box.address}`, link: "/crm/settings/email" };
      w.boxes.delete(box.token); w.pass(5 * MIN); await tick(d);
      expect(await told(t)).toEqual([news]);
      for (let i = 0; i < 50; i++) { if (i === 20) w.boxes.set(box.token, away); if (i === 23) w.boxes.delete(box.token); w.pass(HOUR); await tick(d); }
      expect(await told(t)).toEqual([news]);
      expect(await error(m.id)).toMatch(/Connect it again/);
      w.boxes.set(box.token, box); w.pass(HOUR); await tick(d);
      expect(await error(m.id)).toBeNull();
      w.boxes.delete(box.token); w.pass(7 * DAY); await tick(d);
      expect(await told(t)).toEqual([news, news]);                                // (the first is still there)
      await pg.query("delete from crm_notices where user_id = $1::uuid", [t.people.ann]);      // read, and cleared away
      for (let i = 0; i < 5; i++) { w.pass(HOUR); await tick(d); }
      expect(await told(t)).toEqual([]);
    }, 60_000);

    it("says what becomes of email that's due to go, in words a phone shows in full, and that is what becomes of it", async () => {
      const { w, t, d, as, box, join, people } = await studio();
      const m = await join(), s = await sequence(t);
      for (const [subject, hours] of [["By hand", 1], ["Later", 5]] as const) await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject, body: "x", sendAt: new Date(w.time + hours * HOUR).toISOString() });
      w.boxes.delete(box.token);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Tom"), mailboxId: m.id });
      w.pass(2 * HOUR); await tick(d);
      const [{ body }] = await rows("select body from crm_notices where user_id = $1::uuid", t.people.ann);
      expect(body).toMatch(/automatic ones wait\. Any you scheduled for before then won't go: send those again\. Later ones will go\.$/);
      expect(body.length).toBeLessThanOrEqual(160);
      w.boxes.set(box.token, box); for (let i = 0; i < 4; i++) { w.pass(HOUR); await tick(d); }
      expect((await outbox(m.id)).map((o) => [o.kind, o.status])).toEqual([["single", "failed"], ["single", "sent"], ["sequence", "sent"]]);
      expect(sent(box)).toEqual(["First | A body", "Later | x"]);
    }, 60_000);

    it("isn't one refusal: with a new token what was asked goes through, an email goes once, and nobody hears of it", async () => {
      const { w, t, d, as, box, join } = await studio(), m = await join(), old = box.token; let renewed = 0;
      w.fetch = d.fetch = signIn(w.fetch, () => { renewed++; w.boxes.set("new", box); return { access_token: "new" }; });
      w.boxes.delete(old);
      expect(await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Now", body: "x" })).toMatchObject({ status: "sent" });
      await pg.query("update mail_accounts set access_token = $1, expires_at = '2099-01-01' where access_token = 'new'", [old]);      // and as it looks for new email
      w.pass(5 * MIN); const began = w.time; await tick(d);
      expect([sent(box), renewed, await error(m.id), await told(t)]).toEqual([["Now | x"], 3, null, []]);      // (and its calendar has a sign-in of its own)
      expect((await rows("select last_sync_at as at from crm_mailboxes where id = $1::uuid", m.id))[0].at).toEqual(new Date(began));
    }, 60_000);

    it("is said about one that was marked before anybody was told, and not again when that's been cleared away", async () => {
      const { w, t, d, as, box, join, people } = await studio(), m = await join(), s = await sequence(t);
      w.boxes.delete(box.token); await pg.query("update crm_mailboxes set error = $2 where id = $1::uuid", [m.id, RECONNECT]);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      w.pass(5 * MIN); await tick(d);
      expect(await told(t)).toHaveLength(1);
      await pg.query("delete from crm_notices where user_id = $1::uuid", [t.people.ann]);
      for (let i = 0; i < 5; i++) { w.pass(HOUR); await tick(d); }
      expect([await told(t), await error(m.id)]).toEqual([[], RECONNECT]);
    }, 60_000);

    it("is said once about an address, however many CRMs it's in, and once a day when it's only the sending that Google refuses", async () => {
      const { w, t, d, as, box, account, join, people } = await studio(), two = await team(pg, { zed: "owner" });
      const m = await join(), s = await sequence(t), real = box.answer.bind(box);
      await pg.query("insert into workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'a@b.test', 'Ann', 'member', 'active')", [two.ws, t.people.ann]);
      const n = await act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { action: "saveMailbox", workspaceId: two.ws, mailAccountId: account }) as CrmMailbox; await w.settle();
      w.boxes.delete(box.token); w.pass(5 * MIN); await tick(d);
      expect([await error(m.id), await error(n.id)]).toEqual([expect.stringContaining("Connect it again"), expect.stringContaining("Connect it again")]);
      expect(await told(t)).toHaveLength(1);
      w.boxes.set(box.token, box); w.pass(HOUR); await tick(d); await pg.query("delete from crm_notices where user_id = $1::uuid", [t.people.ann]);
      let tries = 0; box.answer = (path, q, body) => (path === "/messages/send" ? (tries++, { status: 403, body: {} }) : real(path, q, body));
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      for (let i = 0; i < 24; i++) { w.pass(30 * MIN); await tick(d); }
      expect([tries > 8, await error(m.id)]).toEqual([true, null]);                // (in between it reads, so all looks well)
      expect([1, 2]).toContain((await told(t)).length);                           // (two when that was over midnight)
    }, 60_000);

    it("is still said when the run that found out was cut off before it had said so", async () => {
      const { w, t, d, box, join } = await studio(); await join();
      const from = d.admin.from.bind(d.admin); let cut = false;
      (d.admin as Any).from = (table: string) => { if (table === "crm_notices" && !cut) { cut = true; throw new Error("cut off"); } return from(table); };
      w.boxes.delete(box.token); w.pass(5 * MIN); await tick(d);
      expect([cut, await told(t)]).toEqual([true, []]);
      w.pass(5 * MIN); await tick(d);
      expect(await told(t)).toHaveLength(1);
    }, 60_000);

    it("is over once it's connected again: the words go even if Google has a moment just then, and it doesn't wait for the hour to be up", async () => {
      const { w, t, d, as, box, account, join } = await studio(), m = await join();
      const read = async () => new Date((await rows("select last_sync_at as at from crm_mailboxes where id = $1::uuid", m.id))[0].at).getTime(), hours = async () => { for (let i = 0; i < 9; i++) { w.pass(20 * MIN); await tick(d); } };
      const lost = async () => { w.boxes.delete(box.token); await hours(); expect(await error(m.id)).toMatch(/Connect it again/); };
      /** the same account, as Mail writes it */
      const back = async (to: FakeMailbox) => { w.boxes.set(box.token, to); await pg.query("update mail_accounts set updated_at = $2 where id = $1::uuid", [account, new Date(w.time).toISOString()]); };
      await lost(); await back(away);
      expect(await as("ann")("syncMailbox", { id: m.id })).toMatchObject({ error: null });      // the page asks as soon as they're back
      w.boxes.set(box.token, box); w.pass(2 * MIN); let began = w.time; await tick(d);
      expect(await read()).toBe(began);
      await lost(); await back(box); w.pass(MIN); began = w.time; await tick(d);      // and this time in Mail, with the CRM closed
      expect([await error(m.id), await read()]).toEqual([null, began]);
      // taken out of Mail and put back, while Google wasn't answering
      w.boxes.set(box.token, away); await hours(); await pg.query("delete from mail_accounts where id = $1::uuid", [account]);
      await pg.query("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01')", [t.people.ann, box.address, box.token]);
      w.boxes.set(box.token, box); w.pass(MIN); began = w.time; await tick(d);
      expect(await read()).toBe(began);
    }, 60_000);

    it("isn't said about a mailbox that's paused, or that Google is only slow to answer for", async () => {
      const { w, t, d, as, box, join } = await studio();
      const m = await join();
      w.boxes.set(box.token, away); for (let i = 0; i < 5; i++) { w.pass(HOUR); await tick(d); }
      expect([await told(t), await error(m.id)]).toEqual([[], null]);
      w.boxes.set(box.token, box); w.pass(HOUR); await tick(d);
      await as("ann")("saveMailbox", { id: m.id, enabled: false }); w.boxes.delete(box.token);
      await signInLost(d, { ...m, enabled: true });                               // an email that was on its way when it was paused
      for (let i = 0; i < 5; i++) { w.pass(HOUR); await tick(d); }
      expect([await told(t), await error(m.id)]).toEqual([[], null]);
    }, 60_000);

    it("is said before a mailbox is added or moved to it, and nothing is made; Google not answering stops nobody", async () => {
      const { w, t, as, box, account, join } = await studio(), boxes = () => rows("select mail_account_id::text as account from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      const no = { code: "RECONNECT", message: `Google wants you to sign in to ${box.address} again first.` };
      w.boxes.delete(box.token);
      await expect(join()).rejects.toMatchObject(no);
      expect(await boxes()).toEqual([]);
      w.boxes.set(box.token, away);
      const m = await join();
      expect([m.address, await boxes()]).toEqual([box.address, [{ account }]]);
      // connected a second time in Mail, and that one has run out
      await pg.query("delete from mail_accounts where id = $1::uuid", [account]);
      const [{ id }] = await rows("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, 'ended', 'r', '2099-01-01') returning id::text as id", t.people.ann, box.address);
      await expect(as("ann")("saveMailbox", { id: m.id, mailAccountId: id })).rejects.toMatchObject(no);
      expect(await boxes()).toEqual([{ account: null }]);
      await expect(as("ann")("saveMailbox", { id: m.id, share: "full" })).resolves.toMatchObject({ share: "full" });      // the rest of its settings can still be changed
      await pg.query("update mail_accounts set access_token = $2 where id = $1::uuid", [id, box.token]); w.boxes.set(box.token, box);
      await as("ann")("saveMailbox", { id: m.id, mailAccountId: id }); await w.settle();
      expect(await boxes()).toEqual([{ account: id }]);
      expect(await error(m.id)).toBeNull();
    }, 60_000);
  });

  describe("keeping up with a mailbox", () => {
    const state = async (m: Id) => (await rows("select state from crm_mailbox_state where mailbox_id = $1::uuid", m))[0].state;
    const synced = async (m: Id) => new Date((await rows("select last_sync_at from crm_mailboxes where id = $1::uuid", m))[0].last_sync_at).getTime();
    /** answer some of a mailbox's calls differently */
    const patch = (box: FakeMailbox, change: (path: string, q: URLSearchParams) => { status: number; body: Any } | null) => { const real = box.answer.bind(box); box.answer = (path, q, body) => change(path, q) ?? real(path, q, body); };
    const NEWSLETTER = { "List-Unsubscribe": "<https://x.test>" };
    /** enough to keep a first read going for a few runs, an hour apart */
    const newsletters = (w: World, box: FakeMailbox, n: number) => { for (let i = 0; i < n; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: NEWSLETTER }); };
    /** how often each message is read from here on */
    const counting = (box: FakeMailbox) => { const n = new Map<string, number>(); patch(box, (path) => { const id = /^\/messages\/(\w+)$/.exec(path)?.[1]; if (id && id !== "send") n.set(id, (n.get(id) ?? 0) + 1); return null; }); return n; };
    /** Google's allowance: 6,000 units in any minute for each person, 20 for a message and 5 for a list */
    const metered = (w: World) => {
      const spent: { at: number; units: number }[] = [], meter = { refused: 0 }, real = w.fetch;
      w.fetch = (async (u: Any, init: Any) => {
        if (!String(u).includes("gmail.googleapis.com")) return await real(u, init);
        const units = /\/messages\/\w+/.test(String(u)) ? 20 : 5;
        while (spent.length && spent[0].at <= w.time - MIN) spent.shift();
        if (spent.reduce((n, x) => n + x.units, units) > 6000) { meter.refused++; return new Response(JSON.stringify(TOO_FAST), { status: 403 }); }
        spent.push({ at: w.time, units }); return await real(u, init);
      }) as typeof fetch;
      return meter;
    };
    const emails = async (t: Team) => (await rows("select title from crm_interactions where workspace_id = $1::uuid and kind = 'email' order by at, title", t.ws)).map((r) => r.title);
    /** the database stamps what's added with the real time, and these tests run ahead of it: added now */
    const addedNow = (w: World, t: Team, source: string) => pg.query("update crm_changes set at = $3 where workspace_id = $1::uuid and source = $2", [t.ws, source, new Date(w.time + 1000).toISOString()]);

    it("mailboxes that keep failing never hold up one that works", async () => {
      const { w, t, d, join, box } = await studio();
      const m = await join();
      await pg.query(`with u as (insert into auth.users (email) select 'broken' || n || '@x.test' from generate_series(1, 25) n returning id),
        w as (insert into workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, id, id || '@x.test', 'B', 'member', 'active' from u returning user_id)
        insert into crm_mailboxes (workspace_id, user_id, address) select $1::uuid, id, id || '@x.test' from u`, [t.ws]);
      await pg.query("update profiles set approved = true, suspended = false where id in (select user_id from crm_mailboxes)");
      w.pass(10 * MIN); await tick(d); w.pass(MIN); await tick(d);
      expect(w.time - await synced(m.id)).toBeLessThan(2 * MIN);
      for (let i = 0; i < 40; i++) { w.pass(MIN); await tick(d); expect(w.time - await synced(m.id)).toBeLessThan(8 * MIN); }
      expect((await rows("select distinct error from crm_mailboxes where id <> $1::uuid", m.id))[0].error).toMatch(/lost its connection/);
      expect(box.mails).toEqual([]);
    }, 60_000);

    it("says when Mail was disconnected, and picks the mailbox up again once it's back", async () => {
      const { w, t, d, join, box, account } = await studio();
      const m = await join();
      await pg.query("delete from mail_accounts where id = $1::uuid", [account]);
      w.pass(5 * MIN); await tick(d);
      const now = async () => (await rows("select mail_account_id::text as account, error from crm_mailboxes where id = $1::uuid", m.id))[0];
      expect(await now()).toEqual({ account: null, error: expect.stringContaining("Connect it again") });
      const [{ id }] = await rows("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01') returning id::text as id", t.people.ann, box.address, box.token);
      w.pass(HOUR); await tick(d);
      expect(await now()).toEqual({ account: id, error: null });
      expect(await synced(m.id)).toBeGreaterThanOrEqual(w.time - 1000);
    }, 60_000);

    it("reads a big mailbox at a pace Google allows", async () => {
      const { w, d, join, box, t } = await studio();
      for (let i = 0; i < 4000; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: NEWSLETTER });
      const meter = metered(w);
      d.fetch = w.fetch;
      const began = w.time;
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      while ((await state(m.id)).phase !== "live" && w.time - began < DAY) { w.pass(MIN - (w.time % MIN)); await tick(d); }
      expect(meter.refused).toBe(0);
      expect((w.time - began) / MIN).toBeLessThan(25);
    }, 100_000);

    it("one mailbox added to two CRMs is read for each in turn, and neither waits for the other to finish", async () => {
      const { w, t, d, box, join, account } = await studio(), two = await team(pg, { zed: "owner" });
      newsletters(w, box, 1200); const meter = metered(w); d.fetch = w.fetch;
      const m = await join();
      await pg.query("insert into workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'a@b.test', 'Ann', 'member', 'active')", [two.ws, t.people.ann]);
      w.pass(MIN); const n = await act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { action: "saveMailbox", workspaceId: two.ws, mailAccountId: account }) as CrmMailbox; await w.settle();
      const page = async (x: CrmMailbox) => Number((await state(x.id)).page), began = w.time, turns: string[] = [];
      while (((await state(m.id)).phase !== "live" || (await state(n.id)).phase !== "live") && w.time - began < HOUR) {
        const was = [await page(m), await page(n)];
        w.pass(MIN - (w.time % MIN)); await tick(d);
        turns.push(`${(await page(m)) !== was[0] ? "one" : ""}${(await page(n)) !== was[1] ? "two" : ""}`);
      }
      expect(turns.slice(0, 6).sort()).toEqual(["one", "one", "one", "two", "two", "two"]);
      expect(meter.refused).toBe(0);
      expect((w.time - began) / MIN).toBeLessThan(12);
    }, 60_000);

    it("email that comes during the first read is there after the next run, and so in the end is everything from before with somebody new", async () => {
      const { w, t, d, box, join } = await studio();
      newsletters(w, box, 900);
      for (const [subject, days] of [["Two days ago", 2], ["A month ago", 30]] as const) box.add({ from: "kim@new.com", to: box.address, subject, at: new Date(w.time - days * DAY) });
      const m = await join();
      expect(await state(m.id)).toMatchObject({ phase: "all" });
      expect(await emails(t)).toEqual([]);                                        // nobody here has written to Kim yet
      box.add({ from: box.address, to: "kim@new.com", subject: "First words", at: new Date(w.time) }); box.add({ from: "kim@new.com", to: box.address, subject: "Re: First words", at: new Date(w.time) });
      w.pass(MIN); const began = w.time; await tick(d);
      expect((await state(m.id)).phase).toBe("all");                              // the read is still going
      expect(await emails(t)).toEqual(["First words", "Re: First words"]);
      expect(await synced(m.id)).toBe(began);                                     // up to date as of when it asked what's new, not of when it had read on
      await addedNow(w, t, "email");
      for (let i = 0; i < 9 && (await state(m.id)).phase !== "live"; i++) { w.pass(MIN); await tick(d); }
      w.pass(5 * MIN); await tick(d);
      expect(await emails(t)).toEqual(["A month ago", "Two days ago", "First words", "Re: First words"]);
    }, 60_000);

    it("an email to a lot of people at once makes nobody a contact, but is there for whoever turns out to be one", async () => {
      const { w, t, box, join } = await studio(), all = Array.from({ length: 25 }, (_, i) => `g${i}@acme.com`);
      box.add({ from: box.address, to: all.join(", "), subject: "To everyone", at: new Date(w.time - DAY) });
      for (let i = 2; i < 40; i++) box.add({ from: box.address, to: box.address, subject: "A note", at: new Date(w.time - i * DAY) });      // (more than a page apart)
      box.add({ from: box.address, to: all[7], subject: "Only to them", at: new Date(w.time - 60 * DAY) });
      w.pass(MIN);                                                                // (ahead of the database's clock: nobody the read makes looks as if they were added after it)
      await join();
      const people = await rows("select id from crm_records where object_id = $1::uuid", t.object("people"));
      expect(people).toHaveLength(1);
      expect((await rows("select i.title from crm_interactions i join crm_interaction_records r on r.interaction_id = i.id where r.record_id = $1::uuid order by i.at", people[0].id)).map((r) => r.title)).toEqual(["Only to them", "To everyone"]);
    }, 60_000);

    it("Gmail forgetting its history during the first read loses nothing, and doesn't start the read again", async () => {
      const { w, t, d, box, join } = await studio();
      newsletters(w, box, 900); box.add({ from: box.address, to: "jane@acme.com", subject: "Long ago", at: new Date(w.time - 60 * DAY) });
      const m = await join(), { historyId, page } = await state(m.id), reads = counting(box);
      patch(box, (path, q) => (path === "/history" && q.get("startHistoryId") === historyId ? { status: 404, body: {} } : null));
      box.add({ from: "jane@acme.com", to: box.address, subject: "Meanwhile", at: new Date(w.time) });
      w.pass(MIN); await tick(d);
      expect(Number((await state(m.id)).page)).toBeGreaterThan(Number(page));     // it goes on from where it was
      for (let i = 0; i < 9; i++) { w.pass(MIN); await tick(d); }
      expect(await state(m.id)).toMatchObject({ phase: "live", more: false });
      expect(await emails(t)).toEqual(["Long ago", "Meanwhile"]);
      expect([...reads.values()].reduce((a, b) => a + b, 0)).toBeLessThan(900 - Number(page) + 100);      // the rest of the year, and the last two days once more
    }, 60_000);

    it("somebody with a lot of email is looked up a page at a time, from where it was cut off, and holds nothing else up", async () => {
      const { w, t, d, box, save, join } = await studio();
      const from = (n: number, who: string, step: number) => { for (let i = 0; i < n; i++) box.add({ from: who, to: box.address, subject: `${who} ${i}`, at: new Date(w.time - (i + 1) * step) }); };
      from(700, "bea@big.com", HOUR);
      const m = await join();
      for (let i = 0; i < 9 && (await state(m.id)).phase !== "live"; i++) { w.pass(MIN); await tick(d); }
      const asked: (string | null)[] = [], reads = counting(box); let broken = 0;
      patch(box, (path, q) => {
        if (path === "/messages" && /big\.com/.test(q.get("q") ?? "")) asked.push(q.get("pageToken"));
        return asked.at(-1) === "300" && path === `/messages/${box.mails[350].id}` && broken++ === 0 ? { status: 503, body: {} } : null;
      });
      const [big] = await save("companies", [{ name: "Big", domains: ["big.com"] }]);
      await addedNow(w, t, "person");
      w.pass(5 * MIN); const began = w.time; await tick(d);
      expect(asked).toEqual([null, "100", "200"]);                                // as much as there was time for
      expect(await state(m.id)).toMatchObject({ more: true, lookUp: { who: ["big.com"], page: "300" } });
      expect(await synced(m.id)).toBe(began);
      const at = new Date(w.time + DAY).toISOString();
      box.events.push({ id: "e", iCalUID: "e@google.com", status: "confirmed", summary: "Kick-off", created: new Date(w.time).toISOString(), start: { dateTime: at }, end: { dateTime: at }, attendees: [{ email: "bea@big.com" }] });
      w.pass(MIN); await tick(d);                                                 // its turn again in a minute, and this time it's cut off
      expect((await rows("select title from crm_interactions where workspace_id = $1::uuid and kind = 'meeting'", t.ws))).toEqual([{ title: "Kick-off" }]);
      expect(await state(m.id)).toMatchObject({ failures: 1, lookUp: { page: "300" } });
      // then a run that's killed outright, without a last word: what it had read is kept, and its hold on the mailbox was three minutes from then
      const real = w.fetch; let killed = false, dead = false;
      w.fetch = d.fetch = (async (u: Any, init: Any) => { if (!killed && asked.at(-1) === "400") killed = dead = true; return dead ? await new Promise<never>(() => {}) : await real(u, init); }) as typeof fetch;
      w.pass(2 * MIN); const started = w.time; void tick(d);
      for (let i = 0; i < 4000 && !dead; i++) await new Promise((r) => setTimeout(r, 5));
      expect(dead).toBe(true); dead = false;
      const [{ until }] = await rows("select lease_until as until from crm_mailbox_state where mailbox_id = $1::uuid", m.id);
      expect(new Date(until).getTime()).toBeGreaterThan(started + 3 * MIN);
      for (let i = 0; i < 7; i++) { w.pass(MIN); await tick(d); }
      expect(asked).toEqual([null, "100", "200", "300", "300", "400", "400", "500", "600"]);
      expect(await rows("select count(*)::int as n from crm_interaction_records r join crm_interactions i on i.id = r.interaction_id where r.record_id = $1::uuid and i.kind = 'email'", big.id)).toEqual([{ n: 700 }]);
      expect(await state(m.id)).toMatchObject({ catchUp: [], more: false, failures: 0 });
      expect((await state(m.id)).lookUp).toBeUndefined();
      expect([...reads].filter(([, n]) => n > 1).length).toBeLessThanOrEqual(100);      // only the page that was cut off
    }, 100_000);

    it("starts a look-up again when Google won't take the page it was on", async () => {
      const { w, t, d, box, save, join } = await studio();
      for (let i = 0; i < 400; i++) box.add({ from: "bea@big.com", to: box.address, subject: `B ${i}`, at: new Date(w.time - (i + 1) * HOUR) });
      const m = await join(); w.pass(MIN); await tick(d); w.pass(MIN); await tick(d);
      expect((await state(m.id)).phase).toBe("live");
      let stale = false;                                                          // from then on only a search that starts from the top will do
      patch(box, (path, q) => { if (path === "/messages" && !q.get("pageToken")) stale = false; return path === "/messages" && stale ? { status: 400, body: { error: { message: "Invalid pageToken" } } } : null; });
      await save("companies", [{ name: "Big", domains: ["big.com"] }]); await addedNow(w, t, "person");
      w.pass(5 * MIN); await tick(d);
      expect((await state(m.id)).lookUp.page).toBe("300");
      stale = true; for (let i = 0; i < 4; i++) { w.pass(MIN); await tick(d); }
      expect(stale).toBe(false);
      expect(await emails(t)).toHaveLength(400);
    }, 60_000);

    it("after an import everything is read once more, a turn every minute, and it never says it's less far than it was", async () => {
      const { w, t, d, box, save, join } = await studio();
      for (let i = 0; i < 700; i++) box.add({ from: `p${i}@firm.com`, to: box.address, subject: `P${i}`, at: new Date(w.time - (i + 1) * HOUR) });
      const m = await join(), far = async () => (await rows("select progress from crm_mailboxes where id = $1::uuid", m.id))[0].progress;
      for (let i = 0; i < 9 && (await state(m.id)).phase !== "live"; i++) { w.pass(MIN); await tick(d); }
      expect(await emails(t)).toEqual([]);
      await save("people", Array.from({ length: 301 }, (_, i) => ({ name: { first: `P${i}`, last: "", full: `P${i}` }, email_addresses: [`p${i}@firm.com`] }))); await addedNow(w, t, "person");
      w.pass(5 * MIN); await tick(d);
      expect(await state(m.id)).toMatchObject({ phase: "all", more: true });
      let runs = 0;
      for (; runs < 9 && (await state(m.id)).phase !== "live"; runs++) { expect(await far()).toBe(100); w.pass(MIN); await tick(d); }
      expect(runs).toBeLessThanOrEqual(5);
      expect(await emails(t)).toHaveLength(700);                                  // (their company is known now too: it's everyone at firm.com)
      expect((await state(m.id)).more).toBe(false);
      const [{ at }] = await rows("select updated_at as at from crm_mailbox_state where mailbox_id = $1::uuid", m.id);
      w.pass(2 * MIN); await tick(d);
      expect((await rows("select updated_at as at from crm_mailbox_state where mailbox_id = $1::uuid", m.id))[0].at).toEqual(at);      // and then it's left alone for a few minutes again
    }, 100_000);

    it("people met through a colleague's email are looked up, however many: the year isn't read again for them, and nobody who has been deleted comes back", async () => {
      const { w, t, d, box, save, join } = await studio(), [{ email: bob }] = await rows("select email from workspace_members where user_id = $1::uuid", t.people.bob);
      for (let i = 0; i < 160; i++) {
        box.add({ from: `c${i}@client${i}.com`, to: box.address, subject: `Since ${i}`, at: new Date(w.time - (i + 1) * HOUR) });      // read before it's known who they are
        box.add({ from: bob, to: `c${i}@client${i}.com, ${box.address}`, subject: `Hello ${i}`, at: new Date(w.time - 100 * DAY - i * HOUR) });
      }
      w.pass(MIN);                                                                // (ahead of the database's clock, so that they can all be found at once, below)
      const m = await join(), people = async () => (await rows("select id::text as id from crm_records where object_id = $1::uuid", t.object("people"))).map((r) => r.id);
      for (let i = 0; i < 9 && (await state(m.id)).more; i++) { w.pass(MIN); await tick(d); }
      expect([(await state(m.id)).phase, (await emails(t)).length, (await people()).length]).toEqual(["live", 160, 160]);
      expect((await client(pg, t.people.ann).rpc("crm_delete_records", { p_ws: t.ws, p_ids: (await people()).slice(0, 10) })).error).toBeNull();
      await addedNow(w, t, "email"); const reads = counting(box), run = async () => { w.pass(MIN); await tick(d); return (await state(m.id)).phase; };
      w.pass(5 * MIN); do expect(await run()).toBe("live"); while ((await state(m.id)).more);
      expect([(await emails(t)).length, (await people()).length]).toEqual([320, 150]);
      expect([...reads.values()].reduce((a, b) => a + b, 0)).toBeLessThan(400);    // each about once, not once for them and once for their company
      // nor for the ones that a colleague's calendar brings in, and none of them is passed over
      const asked = new Set<string>(); patch(box, (path, q) => { if (path === "/messages") for (const x of (q.get("q") ?? "").match(/p\d+@gmail\.com/g) ?? []) asked.add(x); return null; });
      const many = Array.from({ length: 1001 }, (_, i) => ({ name: { first: `P${i}`, last: "", full: `P${i}` }, email_addresses: [`p${i}@gmail.com`] }));
      for (let i = 0; i < many.length; i += 500) await save("people", many.slice(i, i + 500), "bob");
      await addedNow(w, t, "person");
      await pg.query("update crm_changes set source = 'calendar' where workspace_id = $1::uuid and source = 'person'", [t.ws]);
      w.pass(5 * MIN); do expect(await run()).toBe("live"); while ((await state(m.id)).more);
      expect(asked.size).toBe(1001);
    }, 60_000);

    it("a page of the first read that never comes is asked for less and less often", async () => {
      const { w, d, box, join } = await studio(); newsletters(w, box, 100);
      let tries = 0, never = true; patch(box, (path) => (never && path === `/messages/${box.mails[60].id}` ? (tries++, { status: 500, body: {} }) : null));
      const m = await join(), hour = async () => { tries = 0; for (let i = 0; i < 60; i++) { w.pass(MIN); await tick(d); } return tries; };
      const [first, second] = [await hour(), await hour()];
      expect(first).toBeLessThan(7); expect(second).toBeLessThan(3);
      // refused altogether, once, by some mistake: when it answers again the connection isn't lost, whatever becomes of that page
      const later = async () => { w.pass(HOUR + MIN); await tick(d); return (await rows("select error from crm_mailboxes where id = $1::uuid", m.id))[0].error; };
      w.boxes.delete(box.token); expect(await later()).toMatch(/Connect it again/);
      w.boxes.set(box.token, box); tries = 0; expect([await later(), tries]).toEqual([null, 1]);
      never = false; await later();
      expect(await state(m.id)).toMatchObject({ phase: "live", failures: 0 });
    }, 60_000);

    it("a look-up that goes on and on is given up after ten pages, and the next has its turn", async () => {
      const { w, t, d, box, save, join } = await studio(), m = await join(); let pages = 0;
      box.add({ from: "sam@small.com", to: box.address, subject: "Small", at: new Date(w.time - DAY) });
      patch(box, (path, q) => (path === "/messages" && /big0\.com/.test(q.get("q") ?? "") ? (w.time += 1000, { status: 200, body: { messages: [], nextPageToken: String(++pages) } }) : null));
      await save("companies", [...Array.from({ length: 8 }, (_, i) => ({ name: `Big ${i}`, domains: [`big${i}.com`] })), { name: "Small", domains: ["small.com"] }]); await addedNow(w, t, "person");      // eight at a time
      w.pass(5 * MIN); await tick(d);
      expect([pages, await emails(t)]).toEqual([10, ["Small"]]);
      expect(await state(m.id)).toMatchObject({ catchUp: [], more: false });
    }, 60_000);

    it("an old email that never comes, for somebody who's been added, doesn't make new ones wait longer and longer", async () => {
      const { w, t, d, box, save, join } = await studio(), old = box.add({ from: "bea@big.com", to: box.address, at: new Date(w.time - 30 * DAY) }), m = await join();
      patch(box, (path) => (path === `/messages/${old.id}` ? { status: 500, body: {} } : null));
      await save("companies", [{ name: "Big", domains: ["big.com"] }, { name: "Acme", domains: ["acme.com"] }]); await addedNow(w, t, "person");
      for (let i = 0; i < 12; i++) { w.pass(15 * MIN); await tick(d); }
      expect(await state(m.id)).toMatchObject({ failures: 1, more: true });
      box.add({ from: "jane@acme.com", to: box.address, subject: "News", at: new Date(w.time) }); w.pass(5 * MIN); await tick(d);
      expect(await emails(t)).toEqual(["News"]);
    }, 60_000);

    it("carries on after Google says slow down, without waiting longer each time", async () => {
      const { w, t, join, box } = await studio();
      for (let i = 0; i < 250; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: NEWSLETTER });
      const [hard] = box.mails.slice(150); let n = 0;
      patch(box, (path) => (path === `/messages/${box.mails[20].id}` && n++ < 2 ? { status: 429, body: {} } : path === `/messages/${hard.id}` && n < 1000 ? { status: 429, body: {} } : null));
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      expect(n).toBeGreaterThan(2);                                              // the first was asked for again, and arrived
      expect(await state(m.id)).toMatchObject({ page: "150", failures: 1 });      // the second gave up its page, but not the count of what had gone well
    }, 60_000);

    it("replies and bounces that came while Gmail's history was forgotten still count", async () => {
      const { w, t, d, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane", "Tom"), mailboxId: m.id });
      await w.settle(); await minutes(7);
      expect(box.sends).toBe(2);
      let once = true;
      patch(box, (path) => (path === "/history" && once ? (once = false, { status: 404, body: {} }) : null));
      box.add({ from: "jane@acme.com", to: box.address, subject: "Re: First", threadId: box.mails[0].threadId, at: new Date(w.time) });
      box.add({ from: "mailer-daemon@googlemail.com", to: box.address, subject: "Delivery Status Notification (Failure)", threadId: box.mails[1].threadId, headers: { "X-Failed-Recipients": "tom@acme.com" }, at: new Date(w.time) });
      w.pass(6 * MIN); await tick(d); w.pass(6 * MIN); await tick(d);
      expect(once).toBe(false);
      expect((await enrolments(s)).map((e) => e.status)).toEqual(["replied", "bounced"]);
      expect(await rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid", t.ws)).toEqual([{ email: "tom@acme.com", reason: "bounce" }]);
    }, 60_000);

    it("an old email doesn't clear an address that has bounced since", async () => {
      const { w, t, box, join } = await studio();
      await pg.query("insert into crm_unsubscribes (workspace_id, email, reason, at) values ($1::uuid, 'jane@acme.com', 'bounced', $2), ($1::uuid, 'tom@acme.com', 'bounced', $2)", [t.ws, new Date(w.time - 5 * DAY).toISOString()]);
      box.add({ from: "jane@acme.com", to: box.address, at: new Date(w.time - 30 * DAY) }); box.add({ from: "tom@acme.com", to: box.address, at: new Date(w.time - DAY) });
      await join();
      expect((await rows("select email from crm_unsubscribes where workspace_id = $1::uuid", t.ws)).map((r) => r.email)).toEqual(["jane@acme.com"]);
    }, 60_000);

    it("saves how far it has got after each page of news, and only says it's up to date when it is", async () => {
      const { w, d, box, join } = await studio();
      const m = await join(), before = await synced(m.id), from = Number((await state(m.id)).historyId);
      for (let i = 0; i < 30; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time), headers: NEWSLETTER });
      let asked: string[] = [], broken = true;
      patch(box, (path, q) => {
        if (path !== "/history") return null;
        const at = Number(q.get("pageToken") ?? 0), since = Number(q.get("startHistoryId")), all = box.mails.filter((x) => x.n > since), page = all.slice(at, at + 10);
        asked.push(`${since - from}+${at}`);
        if (broken && at === 20) return { status: 503, body: {} };
        return { status: 200, body: { history: page.map((x) => ({ id: String(x.n), messagesAdded: [{ message: { id: x.id } }] })), historyId: String(box.n), ...(all.length > at + 10 ? { nextPageToken: String(at + 10) } : {}) } };
      });
      w.pass(5 * MIN); await tick(d);
      expect(asked).toEqual(["0+0", "0+10", "0+20"]);
      expect(Number((await state(m.id)).historyId) - from).toBe(20);
      expect(await synced(m.id)).toBe(before);
      asked = []; broken = false; w.pass(5 * MIN); await tick(d);
      expect(asked).toEqual(["20+0"]);
      expect(await synced(m.id)).toBeGreaterThan(before);
    }, 60_000);

    it("starts a look back again when Google won't take the page it was on", async () => {
      const { w, t, d, box, join } = await studio();
      for (let i = 0; i < 250; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: NEWSLETTER });
      let down = true, run = 1;
      patch(box, (path, q) => {
        const page = q.get("pageToken");
        if (path !== "/messages" || !page || /in:sent/.test(q.get("q") ?? "")) return null;
        if (down) return { status: 503, body: {} };
        return run === 1 && page === "25" ? (run = 2, { status: 400, body: { error: { message: "Invalid pageToken" } } }) : null;
      });
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      expect(await state(m.id)).toMatchObject({ phase: "all", page: "25" });
      down = false; w.pass(HOUR); await tick(d); w.pass(MIN); await tick(d);
      expect(run).toBe(2);
      expect((await state(m.id)).phase).toBe("live");
    }, 60_000);
  });

  describe("keeping up with a calendar", () => {
    const meeting = (w: World, id: string, days: number, more: object = {}) => {
      const at = new Date(w.time + days * DAY).toISOString();
      return { id, iCalUID: `${id}@google.com`, status: "confirmed", summary: id, created: new Date(w.time - 300 * DAY).toISOString(), start: { dateTime: at }, end: { dateTime: new Date(Date.parse(at) + HOUR).toISOString() }, attendees: [{ email: "jane@acme.com" }], ...more };
    };
    const titles = async (t: Team) => (await rows("select title from crm_interactions where workspace_id = $1::uuid and kind = 'meeting' order by at", t.ws)).map((r) => r.title);

    it("drops a cancelled date of a repeating meeting straight away, and one that's gone at the next full look", async () => {
      const { w, t, d, box, join } = await studio();
      const slot = new Date(w.time + 3 * DAY).toISOString();
      box.events.push(meeting(w, "weekly_1", 3, { iCalUID: "weekly@google.com", recurringEventId: "weekly", originalStartTime: { dateTime: slot }, summary: "Weekly" }), meeting(w, "moved", 10), meeting(w, "stays", 12));
      await join();
      expect(await titles(t)).toEqual(["Weekly", "moved", "stays"]);
      w.pass(HOUR);
      box.events[0] = { id: "weekly_1", recurringEventId: "weekly", originalStartTime: { dateTime: slot }, status: "cancelled", start: { dateTime: slot }, updated: new Date(w.time).toISOString() };
      box.events[1].start.dateTime = new Date(w.time + 200 * DAY).toISOString();
      await tick(d);
      expect(await titles(t)).toEqual(["moved", "stays"]);
      w.pass(13 * HOUR); await tick(d);
      expect(await titles(t)).toEqual(["stays"]);
    }, 60_000);

    it("reads the whole year of a calendar that's connected after the mailbox", async () => {
      const { w, t, d, box, join } = await studio();
      await pg.query("delete from calendar_connections where user_id = $1::uuid", [t.people.ann]);
      box.events.push(meeting(w, "long ago", -200), meeting(w, "last month", -30), meeting(w, "soon", 5));
      await join();
      expect(await titles(t)).toEqual([]);
      await pg.query("insert into calendar_connections (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01')", [t.people.ann, box.address, box.token]);
      w.pass(10 * MIN); await tick(d);
      expect(await titles(t)).toEqual(["long ago", "last month", "soon"]);
    }, 60_000);

    /** connected to Kanbo at that time, as its calendar function would (once under each address: again, it's the same row) */
    const calendar = (w: World, t: Team, box: FakeMailbox, more: { token?: string; expires?: string; scope?: string } = {}) => pg.query(
      `insert into calendar_connections (user_id, provider, account_email, access_token, refresh_token, expires_at, scope, updated_at) values ($1::uuid, 'google', $2, $3, 'r', $4, $5, $6)
       on conflict (user_id, provider, lower(account_email)) do update set access_token = excluded.access_token, expires_at = excluded.expires_at, scope = excluded.scope, updated_at = excluded.updated_at`,
      [t.people.ann, box.address, more.token ?? box.token, more.expires ?? "2099-01-01", more.scope ?? null, new Date(w.time).toISOString()]);
    const kept = async (m: Id) => (await rows("select b.calendar_id as calendar, b.error, b.last_sync_at as at, s.state from crm_mailboxes b join crm_mailbox_state s on s.mailbox_id = b.id where b.id = $1::uuid", m))[0];

    it("one connected while the email is still being read is on the mailbox at once, and its meetings are there after the next run", async () => {
      const { w, t, d, as, box, join } = await studio();
      await pg.query("delete from calendar_connections where user_id = $1::uuid", [t.people.ann]);
      for (let i = 0; i < 900; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: { "List-Unsubscribe": "<https://x.test>" } });
      box.events.push(meeting(w, "last month", -30), meeting(w, "soon", 5));
      const m = await join();
      expect(m.calendarId).toBeNull();
      w.pass(20_000); await calendar(w, t, box);
      // the page asks as soon as they're back from Google, and the clock's run is in the middle of it
      await pg.query("update crm_mailbox_state set lease_until = $2 where mailbox_id = $1::uuid", [m.id, new Date(w.time + MIN).toISOString()]);
      const seen = await as("ann")("syncMailbox", { id: m.id }) as CrmMailbox;
      expect([typeof seen.calendarId, (await kept(m.id)).calendar]).toEqual(["string", seen.calendarId]);
      expect(await titles(t)).toEqual([]);
      w.pass(2 * MIN); await tick(d);
      expect((await kept(m.id)).state.phase).toBe("all");                          // the email is still coming in
      expect(await titles(t)).toEqual(["last month", "soon"]);
    }, 60_000);

    it("one whose sign-in has run out is let go, so it's offered again, and is only taken back once it has been connected again", async () => {
      const { w, t, d, as, box, account, join } = await studio(); let tries = 0;
      w.fetch = d.fetch = signIn(w.fetch, () => { tries++; return null; });
      await calendar(w, t, box, { expires: new Date(w.time + HOUR).toISOString() });
      box.events.push(meeting(w, "before", 2));
      const m = await join();
      expect(await titles(t)).toEqual(["before"]);
      w.pass(2 * HOUR); box.events.push(meeting(w, "meanwhile", 3, { updated: new Date(w.time).toISOString() })); box.add({ from: box.address, to: "jane@acme.com", at: new Date(w.time) });
      for (let i = 0; i < 6; i++) { w.pass(5 * MIN); await tick(d); }
      expect(await kept(m.id)).toMatchObject({ calendar: null, error: null, at: new Date(w.time) });                         // the email carries on
      expect(await rows("select count(*)::int as n from crm_interactions where mailbox_id = $1::uuid and kind = 'email'", m.id)).toEqual([{ n: 1 }]);
      expect(tries).toBe(1);                                                      // Google isn't asked again and again
      expect(await rows("select title, link from crm_notices where user_id = $1::uuid", t.people.ann)).toEqual([{ title: `Kanbo can't read the calendar for ${box.address}`, link: "/crm/settings/email" }]);
      // the email being connected again, as a new account, doesn't make the calendar any better
      await pg.query("delete from mail_accounts where id = $1::uuid", [account]);
      const [{ id: again }] = await rows("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01') returning id::text as id", t.people.ann, box.address, box.token);
      expect(await as("ann")("saveMailbox", { mailAccountId: again })).toMatchObject({ id: m.id, mailAccountId: again, calendarId: null });
      await w.settle();
      expect([tries, (await kept(m.id)).calendar]).toEqual([1, null]);
      await calendar(w, t, box); w.pass(5 * MIN); await tick(d);
      expect((await kept(m.id)).calendar).toEqual(expect.any(String));
      expect(await titles(t)).toEqual(["before", "meanwhile"]);
    }, 60_000);

    it("one that's connected again in the middle of the run that lets go of it is picked up at the next", async () => {
      const { w, t, d, box, join } = await studio();
      w.fetch = d.fetch = signIn(w.fetch, async () => { w.time += 1000; await calendar(w, t, box); w.time += 1000; return null; });
      await calendar(w, t, box, { expires: new Date(w.time + HOUR).toISOString() });
      const m = await join();
      w.pass(2 * HOUR); box.events.push(meeting(w, "meanwhile", 3, { updated: new Date(w.time).toISOString() })); await tick(d);
      expect([(await kept(m.id)).calendar, await titles(t)]).toEqual([null, []]);
      w.pass(5 * MIN); await tick(d);
      expect([(await kept(m.id)).calendar, await titles(t)]).toEqual([expect.any(String), ["meanwhile"]]);
    }, 60_000);

    it("carries on from where it had got to once it's connected again: nobody who was deleted comes back, and nothing is missed, however long that took", async () => {
      const { w, t, d, box, join } = await studio(), people = () => rows("select r.id::text as id, r.name from crm_records r where r.workspace_id = $1::uuid and r.object_id = $2::uuid order by r.name", t.ws, t.object("people"));
      const with_ = (name: string) => ({ attendees: [{ email: `${name}@acme.com`, displayName: name }] });
      await calendar(w, t, box, { expires: new Date(w.time + HOUR).toISOString() });
      box.events.push(meeting(w, "long ago", -100, with_("Jane")));
      await join();
      expect((await people()).map((p) => p.name)).toEqual(["Jane"]);
      expect((await client(pg, t.people.ann).rpc("crm_delete_records", { p_ws: t.ws, p_ids: (await people()).map((p) => p.id) })).error).toBeNull();
      w.pass(2 * HOUR); await tick(d);                                            // it runs out
      box.events.push(meeting(w, "held meanwhile", 5, with_("Tom")));
      for (const days of [20, 0.1]) {                                              // the second time, it's back within the day
        w.pass(days * DAY); await calendar(w, t, box, { expires: new Date(w.time + HOUR).toISOString() }); w.pass(5 * MIN); await tick(d);
        expect((await people()).map((p) => p.name)).toEqual(["Tom"]);
        expect(await titles(t)).toContain("held meanwhile");
        w.pass(2 * HOUR); await tick(d);
      }
      expect([2, 3]).toContain((await rows("select 1 from crm_notices where user_id = $1::uuid", t.people.ann)).length);      // each time it stops working, but once a day
    }, 60_000);

    it("isn't let go of at one refusal: it's asked again with a new token, and given ten minutes; then its owner hears, once", async () => {
      for (const status of [401, 403]) {
        const { w, t, d, box, join } = await studio(), real = w.fetch, told = () => rows("select title from crm_notices where user_id = $1::uuid", t.people.ann); let no = 0;
        w.fetch = d.fetch = signIn((async (u: Any, init: Any) => (String(u).includes("/calendar/v3/") && no > 0 ? (no--, new Response("", { status })) : await real(u, init))) as typeof fetch, () => { w.time += 1000; return { access_token: box.token }; });
        const m = await join(), has = (await kept(m.id)).calendar;
        no = 1; w.pass(5 * MIN); box.events.push(meeting(w, "booked", 3, { updated: new Date(w.time).toISOString() })); await tick(d);
        if (status === 403) { w.pass(5 * MIN); await tick(d); }
        expect([status, has, await titles(t), await told()]).toEqual([status, expect.any(String), ["booked"], []]);
        no = Infinity;
        for (const [minutes, calendar] of [[60, has], [5, has], [5, null], [5, null], [60, null]] as const) { w.pass(minutes * MIN); await tick(d); expect([status, minutes, (await kept(m.id)).calendar]).toEqual([status, minutes, calendar]); }
        expect([await told(), (await kept(m.id)).error]).toEqual([[{ title: `Kanbo can't read the calendar for ${box.address}` }], null]);
        await calendar(w, t, box); w.pass(5 * MIN); await tick(d);                 // connected again: it's given the same time again
        expect([status, (await kept(m.id)).calendar]).toEqual([status, has]);
        await pg.query("delete from crm_notices where user_id = $1::uuid", [t.people.ann]); for (let i = 0; i < 3; i++) { w.pass(5 * MIN); await tick(d); }
        expect([status, (await kept(m.id)).calendar, await told()]).toEqual([status, null, []]);      // (it hasn't worked in between: they know)
      }
    }, 60_000);

    it("a meeting that can't be kept, whatever the reason, holds no email up, and is tried again at the next turn", async () => {
      const { w, t, d, box, join } = await studio(), from = d.admin.from.bind(d.admin); let odd = true;
      (d.admin as Any).from = (table: string) => {
        const q = from(table) as Any, upsert = q.upsert.bind(q);
        q.upsert = (r: Any, o: Any) => { if (odd && table === "crm_interactions" && [r].flat().some((x) => x.kind === "meeting")) throw new Error("no"); return upsert(r, o); };
        return q;
      };
      for (let i = 0; i < 900; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: { "List-Unsubscribe": "<https://x.test>" } });
      box.add({ from: box.address, to: "jane@acme.com", subject: "Long ago", at: new Date(w.time - 60 * DAY) }); box.events.push(meeting(w, "odd", 5));
      const m = await join(), emails = async () => (await rows("select title from crm_interactions where workspace_id = $1::uuid and kind = 'email' order by at", t.ws)).map((r) => r.title);
      expect([(await kept(m.id)).state.phase, await emails()]).toEqual(["all", ["Long ago"]]);
      for (let i = 0; i < 4; i++) { w.pass(MIN); await tick(d); }
      expect((await kept(m.id)).state).toMatchObject({ phase: "live", failures: 0 });
      box.add({ from: "jane@acme.com", to: box.address, subject: "News", at: new Date(w.time) }); w.pass(5 * MIN); const began = w.time; await tick(d);
      expect([await emails(), (await kept(m.id)).at, await titles(t)]).toEqual([["Long ago", "News"], new Date(began), []]);
      odd = false; w.pass(5 * MIN); await tick(d);
      expect(await titles(t)).toEqual(["odd"]);
    }, 60_000);

    /** an invitation from Outlook: its id is 112 characters, and a repeating one's date comes on top */
    const outlook = (n: number) => `040000008200E00074C5B7101A82E00800000000${n.toString(16).toUpperCase().padStart(16, "0")}0000000000000000100000009F3A61C27B4D4E0FA1B2C3D4E5${n.toString(16).toUpperCase().padStart(6, "0")}`;
    const invitation = (w: World, n: number, more: object = {}) => {
      const m = meeting(w, `ev${n}`, 1 + n / 10, { iCalUID: outlook(n), recurringEventId: `series${n}`, ...more });
      return { ...m, originalStartTime: m.start };
    };

    it("a calendar full of Outlook's invitations is read to the end, looked over again and kept up with", async () => {
      const { w, t, d, box, join } = await studio(), COLLEAGUES = { attendees: [{ email: "someone@studio.test", self: true }] };
      for (let n = 0; n < 260; n++) box.events.push(invitation(w, n, n % 2 ? COLLEAGUES : {}));
      const m = await join();
      w.pass(5 * MIN); await tick(d);
      expect((await titles(t)).length).toBe(130);
      const first = await kept(m.id);
      expect([first.state.phase, first.state.failures, !!first.state.calendar.sweptAt, !!first.at, w.warnings]).toEqual(["live", 0, true, true, []]);
      // half a day later, every one of them is looked up again: one has moved, and the rest of the year has been cleared
      w.pass(13 * HOUR); box.events[0].summary = "Moved"; box.events.splice(20); await tick(d);
      expect([(await titles(t)).length, (await titles(t))[0], w.warnings]).toEqual([10, "Moved", []]);
      expect(Date.parse((await kept(m.id)).state.calendar.sweptAt)).toBeGreaterThan(Date.parse(first.state.calendar.sweptAt));
    }, 60_000);

    it("a teammate's copies of the same emails are found again, however long their ids", async () => {
      const { w, t, d, own, join, box } = await studio(), bob = await own("bob"), LONG = "x".repeat(110);
      for (let n = 0; n < 150; n++) for (const b of [box, bob.box]) b.add({ from: "jane@acme.com", to: `${box.address}, ${bob.box.address}`, subject: `Note ${n}`, messageId: `<${LONG}.${n}@mail.example.com>`, at: new Date(w.time - (n + 1) * HOUR) });
      box.add({ from: box.address, to: "jane@acme.com", subject: "Hello", at: new Date(w.time - 200 * HOUR) });
      await join(); await join({}, "bob", bob.account);
      for (let i = 0; i < 4; i++) { w.pass(5 * MIN); await tick(d); }
      expect(await rows("select phase, n from (select s.state ->> 'phase' as phase, count(*)::int as n from crm_mailbox_state s join crm_mailboxes b on b.id = s.mailbox_id where b.workspace_id = $1::uuid group by 1) x", t.ws)).toEqual([{ phase: "live", n: 2 }]);
      expect(await rows("select count(*)::int as n from crm_interactions where workspace_id = $1::uuid and title like 'Note %'", t.ws)).toEqual([{ n: 150 }]);
      expect(w.warnings).toEqual([]);
    }, 60_000);

    it("one email or meeting the database won't take is left out, and the rest are kept", async () => {
      const { w, t, d, box, join } = await studio();
      await pg.query("alter table crm_interactions add constraint zz_odd check (title is distinct from 'Odd') not valid");
      try {
        box.add({ from: box.address, to: "jane@acme.com", subject: "Hello", at: new Date(w.time - 200 * HOUR) });
        for (let n = 0; n < 40; n++) box.add({ from: "jane@acme.com", to: box.address, subject: n === 17 ? "Odd" : `Note ${n}`, at: new Date(w.time - (n + 1) * HOUR) });
        for (let n = 0; n < 12; n++) box.events.push(meeting(w, n === 5 ? "Odd" : `Call ${n}`, n + 1));
        const m = await join(); w.pass(5 * MIN); await tick(d);
        expect(await rows("select kind, count(*)::int as n from crm_interactions where workspace_id = $1::uuid group by 1 order by 1", t.ws)).toEqual([{ kind: "email", n: 40 }, { kind: "meeting", n: 11 }]);
        expect([...new Set(w.warnings)]).toEqual(["meetings left out (1, UNKNOWN, 23514)", "emails left out (1, UNKNOWN, 23514)"]);      // (come across again: again)
        const now = await kept(m.id);
        expect([now.state.phase, now.state.failures, !!now.at, now.error]).toEqual(["live", 0, true, null]);
        // one on its own, as new email mostly comes, doesn't hold the next up either
        box.add({ from: "jane@acme.com", to: box.address, subject: "Odd", at: new Date(w.time) }); w.pass(5 * MIN); await tick(d);
        box.add({ from: "jane@acme.com", to: box.address, subject: "News", at: new Date(w.time) }); w.pass(5 * MIN); await tick(d);
        expect(await rows("select title from crm_interactions where workspace_id = $1::uuid and kind = 'email' order by at desc limit 1", t.ws)).toEqual([{ title: "News" }]);
      } finally { await pg.query("alter table crm_interactions drop constraint zz_odd"); }
    }, 60_000);

    it("when the database takes none of a good many, nothing is passed over: they're there once it does", async () => {
      const { w, t, d, box, join } = await studio(), emails = async () => (await rows("select count(*)::int as n from crm_interactions where workspace_id = $1::uuid and title like 'Note %'", t.ws))[0].n;
      box.add({ from: box.address, to: "jane@acme.com", subject: "Hello", at: new Date(w.time - 200 * HOUR) });
      const m = await join(); w.pass(5 * MIN); await tick(d);
      expect((await kept(m.id)).state.phase).toBe("live");
      await pg.query("alter table crm_interactions add constraint zz_none check (title not like 'Note %') not valid");
      try {
        for (let n = 0; n < 20; n++) box.add({ from: "jane@acme.com", to: box.address, subject: `Note ${n}`, at: new Date(w.time - n * MIN) });
        w.pass(5 * MIN); await tick(d);
        expect([await emails(), (await kept(m.id)).state.failures, w.warnings]).toEqual([0, 1, ["sync (UNKNOWN, 23514)"]]);
      } finally { await pg.query("alter table crm_interactions drop constraint zz_none"); }
      w.pass(5 * MIN); await tick(d);
      expect([await emails(), (await kept(m.id)).state.failures]).toEqual([20, 0]);
    }, 60_000);

    it("one that was never allowed is let go too, but not because Google was busy", async () => {
      const refusal = (reason: string) => ({ error: { code: 403, errors: [{ reason }] } });
      for (const [reason, stays] of [["insufficientPermissions", false], ["userRateLimitExceeded", true], ["quotaExceeded", true]] as const) {
        const { w, d, join } = await studio(), real = w.fetch;
        w.fetch = d.fetch = (async (u: Any, init: Any) => (String(u).includes("/calendar/v3/") ? new Response(JSON.stringify(refusal(reason)), { status: 403 }) : await real(u, init))) as typeof fetch;
        const m = await join();
        for (let i = 0; i < 3; i++) { w.pass(10 * MIN); await tick(d); }
        const { calendar: has, state, error } = await kept(m.id);
        expect([reason, !!has, state.phase]).toEqual([reason, stays, stays ? "calendar" : "live"]);      // (a first read waits for one that's busy: whose email to keep goes by who they've met)
        expect(error).toBeNull();
      }
    }, 60_000);

    it("one that was connected without its box ticked, or has been disconnected, isn't the mailbox's", async () => {
      const { w, t, d, box, join } = await studio();
      await calendar(w, t, box, { scope: "openid email" });
      const m = await join();
      expect(m.calendarId).toBeNull();
      w.pass(5 * MIN); await tick(d);
      expect((await kept(m.id)).calendar).toBeNull();
      await calendar(w, t, box, { scope: "openid email https://www.googleapis.com/auth/calendar.readonly" }); w.pass(5 * MIN); await tick(d);
      expect((await kept(m.id)).calendar).toEqual(expect.any(String));
      await pg.query("delete from calendar_connections where user_id = $1::uuid", [t.people.ann]); w.pass(5 * MIN); await tick(d);
      expect((await kept(m.id)).calendar).toBeNull();
    }, 60_000);

    it("keeps nothing of an event marked private, even one that was kept before", async () => {
      const { w, t, d, box, join } = await studio();
      box.events.push(meeting(w, "Clinic", 2, { visibility: "private" }), meeting(w, "Lunch", 3));
      await join();
      expect(await titles(t)).toEqual(["Lunch"]);
      w.pass(HOUR); Object.assign(box.events[1], { visibility: "private", updated: new Date(w.time).toISOString() }); await tick(d);
      expect(await titles(t)).toEqual([]);
    }, 60_000);
  });

  describe("careless, curious or unlucky", () => {
    const all = (t: Team) => pg.query("update crm_settings set record_creation = 'all' where workspace_id = $1::uuid", [t.ws]);
    /** A bucket whose files take a while. */
    const slowFiles = (k: Awaited<ReturnType<typeof studio>>, during: () => Promise<void>) => {
      (k.d.admin as Any).storage = { from: () => ({ download: async () => { await during(); return { data: new Blob(["x"]), error: null }; }, list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }) }) };
      return [{ id: "f", name: "a.txt", mime: "text/plain", size: 1, path: `${k.t.ws}/${k.t.people.ann}/a.txt` }];
    };

    it("someone who opted out and was then forgotten is still never written to", async () => {
      const { t, as, box, join, people } = await studio();
      const m = await join();
      await pg.query("insert into crm_forget_keys (workspace_id, secret) values ($1::uuid, repeat('pepper', 6))", [t.ws]);
      await pg.query("insert into crm_forgotten (workspace_id, code, opt_out) values ($1::uuid, public.crm_forget_code($1::uuid, 'jane@acme.com'), 'link'), ($1::uuid, public.crm_forget_code($1::uuid, 'tom@acme.com'), null)", [t.ws]);
      const send = (to: string) => as("ann")("sendEmail", { mailboxId: m.id, to: [to], subject: "Hi", body: "x" });
      await expect(send("Jane@acme.com")).rejects.toThrow("unsubscribed");
      expect(await send("tom@acme.com")).toMatchObject({ status: "sent" });
      expect(box.sends).toBe(1); expect(await people()).toEqual([]);
    }, 60_000);

    it("tokens a stranger hides in their own email are never filled in when it's quoted back", async () => {
      const { as, box, join, save } = await studio();
      const m = await join();
      const [jane] = await save("people", [{ name: { first: "Jane", last: "", full: "Jane" }, email_addresses: ["jane@acme.com"], job_title: "SECRETJOB" }]);
      const raws: string[] = [], real = box.answer.bind(box);
      box.answer = (path, q, body) => { if (path === "/messages/send") raws.push(Buffer.from(body.raw, "base64url").toString()); return real(path, q, body); };
      // as the writing box quotes it: a word joiner between the braces, and whatever nesting survived
      const nest = "<b><i><u><strong><em><b><i><u><p></p></u></i></b></em></strong></u></i></b>";
      const theirs = `<a href="https://evil.test/?q={\u2060{job_title}}">see</a> {${nest}{job_title}} {<a href="https://x.test"><b><p></p></b></a>{job_title}}`;
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Re: Hi", body: "Thanks {{first_name}}\n\nOn 3 Dec 2026, Jane wrote:\n> {\u2060{job_title}}", html: `<p>Thanks <b>{{first_name}}</b></p><p>On 3 Dec 2026, Jane wrote:</p><blockquote>${theirs}</blockquote>`, recordId: jane.id });
      const said = [...raws[0].matchAll(/\r\n\r\n([A-Za-z0-9+/=\r\n]{8,})/g)].map((x) => Buffer.from(x[1], "base64").toString()).join("\n");
      expect(said).toContain("Thanks <b>Jane</b>"); expect(said).not.toContain("SECRETJOB");
    }, 60_000);

    it("a leaver's shared email doesn't open a colleague's private mailbox", async () => {
      const { w, t, d, as, box, own, join } = await studio(undefined, "ann", { ann: "owner", bob: "member", cat: "member" });
      await all(t);
      const c = await own("cat"), both = { from: "jane@acme.com", to: `${c.box.address}, ${box.address}`, subject: "Plan", messageId: "<both@mail.test>", at: new Date(w.time - DAY) };
      c.box.add(both); box.add({ ...both, text: "ANN'S COPY" });
      const theirs = await join({ share: "full", shareWith: [t.people.bob] }, "cat", c.account);
      const row = async () => (await rows("select id::text as id, share, share_with, user_id::text as owner from crm_interactions where workspace_id = $1::uuid", t.ws))[0];
      await as("cat")("shareInteraction", { id: (await row()).id, share: "full", shareWith: [t.people.bob] });
      // cat's account is deleted: what she'd filed stays, with nobody's name on it
      await pg.query("delete from crm_mailboxes where id = $1::uuid", [theirs.id]);
      await pg.query("update crm_interactions set user_id = null where workspace_id = $1::uuid", [t.ws]);
      await pg.query("delete from workspace_members where workspace_id = $1::uuid and user_id = $2::uuid", [t.ws, t.people.cat]);
      await join({ share: "metadata" }); w.pass(6 * MIN); await tick(d);
      expect(await row()).toMatchObject({ owner: t.people.ann, share: "metadata", share_with: [] });
      await expect(as("bob")("thread", { interactionId: (await row()).id })).rejects.toThrow("hasn't shared");
    }, 60_000);

    it("an email that turns out to be a colleague's own is theirs to share by name too", async () => {
      const { w, t, as, box, own, join } = await studio(undefined, "ann", { ann: "owner", bob: "member", cat: "member" });
      await all(t);
      const b = await own("bob"), mail = { from: `Ann <${box.address}>`, to: `jane@acme.com, ${b.box.address}`, subject: "Terms", messageId: "<terms@mail.test>", at: new Date(w.time - DAY) };
      b.box.add({ ...mail, labels: ["INBOX"] }); box.add({ ...mail, labels: ["SENT"] });
      await join({ share: "full" }, "bob", b.account);
      const row = async () => (await rows("select id::text as id, user_id::text as owner, share, share_with from crm_interactions where workspace_id = $1::uuid", t.ws))[0];
      await pg.query("update crm_interactions set share_with = array[$2::uuid], user_id = $3::uuid where workspace_id = $1::uuid", [t.ws, t.people.cat, t.people.bob]);
      await join({ share: "metadata" });
      expect(await row()).toMatchObject({ owner: t.people.ann, share: "metadata", share_with: [] });
      await expect(as("cat")("thread", { interactionId: (await row()).id })).rejects.toThrow("hasn't shared");
    }, 60_000);

    it("a mailbox taken out and added again gets its emails back", async () => {
      const { w, t, as, box, join } = await studio();
      await all(t);
      box.add({ from: "jane@acme.com", to: box.address, subject: "In", at: new Date(w.time - 2 * DAY) }); box.add({ from: box.address, to: "jane@acme.com", subject: "Out", at: new Date(w.time - DAY) });
      const m = await join({ share: "subject" });
      await as("ann")("removeMailbox", { id: m.id }); await w.settle();
      const list = () => rows("select id::text as id, title, share, mailbox_id is not null as open from crm_interactions where workspace_id = $1::uuid order by at", t.ws);
      expect(await list()).toMatchObject([{ title: null, share: "metadata", open: false }, { title: null, share: "metadata", open: false }]);
      await join({ share: "subject" });
      expect(await list()).toMatchObject([{ title: "In", share: "subject", open: true }, { title: "Out", share: "subject", open: true }]);
      for (const i of await list()) expect(await as("ann")("thread", { interactionId: i.id })).toHaveLength(1);
    }, 60_000);

    it("a mailbox taken out stops whoever's part-way through a sequence it sends, and keeps what came of everyone", async () => {
      const { t, as, box, join, people, minutes } = await studio();
      const m = await join(), s = await sequence(t), ids = await people("Ed", "Jane", "Tom", "Una", "Vic");
      await as("ann")("enroll", { sequenceId: s, recordIds: ids, mailboxId: m.id });
      for (const [who, status] of [["jane", "replied"], ["tom", "finished"], ["una", "paused"], ["vic", "failed"]]) await pg.query("update crm_enrollments set status = $2, step = 1 where sequence_id = $1::uuid and email = $3", [s, status, `${who}@acme.com`]);
      await as("ann")("removeMailbox", { id: m.id });
      const now = () => enrolments(s).then((l) => l.map((e) => `${e.email.split("@")[0]} ${e.status} ${e.step}`));
      expect(await now()).toEqual(["ed exited 0", "jane replied 1", "tom finished 1", "una exited 1", "vic failed 1"]);
      // with no mailbox to send from, nobody's set going again
      const id = async (who: string) => (await rows("select id::text as id from crm_enrollments where sequence_id = $1::uuid and email = $2", s, `${who}@acme.com`))[0].id;
      await expect(as("ann")("updateEnrollment", { id: await id("vic"), to: "active" })).rejects.toThrow("isn't in the CRM any more");
      await pg.query("update crm_enrollments set status = 'active', next_at = now() - interval '1 day' where id = $1::uuid", [await id("vic")]);
      await minutes(3); expect(box.sends).toBe(0); expect(await now()).toContain("vic failed 1");
      // added again, they can be enrolled again
      const again = await join(); expect((await as("ann")("enroll", { sequenceId: s, recordIds: ids.slice(0, 1), mailboxId: again.id })).enrolled).toHaveLength(1);
    }, 60_000);

    it("someone its owner privately keeps out doesn't show in a conversation colleagues can read", async () => {
      const { w, t, as, box, join } = await studio();
      await all(t);
      const a = box.add({ from: "jane@acme.com", to: box.address, subject: "Plan", at: new Date(w.time - 3 * DAY), text: "open words" });
      box.add({ from: "lawyer@private.com", to: box.address, subject: "Plan", threadId: a.threadId, at: new Date(w.time - 2 * DAY), text: "LAWYER words" });
      box.add({ from: "jane@acme.com", to: `${box.address}, tom@acme.com`, cc: "lawyer@private.com", subject: "Plan", threadId: a.threadId, at: new Date(w.time - DAY), text: "copied words" });
      const m = await join({ share: "full", shareWith: [t.people.bob], blockList: ["private.com"] });
      const [i] = await rows("select id::text as id from crm_interactions where mailbox_id = $1::uuid order by at", m.id);
      const got = JSON.stringify(await as("bob")("thread", { interactionId: i.id }));
      expect(got).toContain("open words"); expect(got).toContain("copied words"); expect(got).not.toMatch(/LAWYER|private\.com/);
      expect(JSON.stringify(await as("ann")("thread", { interactionId: i.id }))).toContain("LAWYER");
    }, 60_000);

    it("sent again because the answer got lost, it still goes once", async () => {
      const { w, t, as, box, join, people } = await studio();
      const m = await join(), mail = { mailboxId: m.id, to: ["jane@acme.com"], subject: "Offer", body: "Our price", holdMs: 10_000 };
      const [a, b] = await Promise.all([as("ann")("sendEmail", mail), as("ann")("sendEmail", mail)]);
      expect(b.id).toBe(a.id);
      await w.settle(); w.pass(30_000);
      expect(await as("ann")("sendEmail", mail)).toMatchObject({ id: a.id, status: "sent" });
      await w.settle(); expect(box.sends).toBe(1);
      // other words, somebody else, or a change of mind is another email
      await as("ann")("sendEmail", { ...mail, body: "Our new price" }); await w.settle(); expect(box.sends).toBe(2);
      const later = { ...mail, holdMs: undefined, subject: "Undone", sendAt: new Date(w.time + HOUR).toISOString() };
      const undone = await as("ann")("sendEmail", later); await as("ann")("cancelEmail", { id: undone.id });
      const again = await as("ann")("sendEmail", later);
      expect(again).toMatchObject({ status: "queued" }); expect(again.id).not.toBe(undone.id);
      expect((await as("ann")("sendEmail", later)).id).toBe(again.id);
      await as("ann")("cancelEmail", { id: again.id });
      w.pass(HOUR); await as("ann")("sendEmail", mail); await w.settle(); expect(box.sends).toBe(3);
      const ids = await people("Tom", "Ivy"), each = { mailboxId: m.id, recordIds: ids, subject: "News", body: "Hello" };
      const one = await as("ann")("sendMass", each), two = await as("ann")("sendMass", each);
      expect(two.map((x: Any) => x.id)).toEqual(one.map((x: Any) => x.id));
      expect((await rows("select count(*)::int as n from crm_outbox where workspace_id = $1::uuid and kind = 'mass'", t.ws))[0].n).toBe(2);
    }, 60_000);

    it("one that takes minutes to put together isn't taken for one that was cut off", async () => {
      const k = await studio(), m = await k.join();
      let once = true;
      const attachments = slowFiles(k, async () => { if (!once) return; once = false; k.w.pass(4 * MIN); await tick(k.d); k.w.pass(3 * MIN); await tick(k.d); });
      await k.as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Big", body: "x", attachments });
      await k.minutes(10);
      expect(k.box.sends).toBe(1);
      expect(await rows("select status from crm_outbox where mailbox_id = $1::uuid", m.id)).toEqual([{ status: "sent" }]);
    }, 60_000);

    it("an email Gmail took, and was slow to list, isn't sent again", async () => {
      const { w, box, as, join, minutes } = await studio();
      const m = await join(), real = box.answer.bind(box), from = w.time;
      // Google's search finds a new email only after a while
      box.answer = (path, q, body) => { const out = real(path, q, body); return path === "/messages" && /in:sent/.test(q.get("q") ?? "") && w.time < from + 4.5 * MIN ? { status: 200, body: {} } : out; };
      box.sendFails = ["vanish"];
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Once", body: "x" });
      await minutes(15);
      expect(box.sends).toBe(1);
      expect((await outbox(m.id)).map((o) => o.status)).toEqual(["sent"]);
    }, 60_000);

    it("stopping, or opting out, while an email is being put together still stops it", async () => {
      const k = await studio(), m = await k.join();
      const attachments = slowFiles(k, async () => { await pg.query("insert into crm_unsubscribes (workspace_id, email, reason) values ($1::uuid, 'jane@acme.com', 'link') on conflict do nothing", [k.t.ws]); });
      expect(await k.as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "s", body: "x", attachments })).toMatchObject({ status: "failed", error: expect.stringContaining("unsubscribed") });
      expect(k.box.sends).toBe(0);
      const s = await sequence(k.t), [tom, ivy] = await k.people("Tom", "Ivy");
      let stop: (() => Promise<unknown>) | null = null; const fetching = k.d.fetch;
      k.d.fetch = (async (u: Any, init: Any) => { if (stop && String(u).includes("/messages?")) { const f = stop; stop = null; await f(); } return await fetching(u, init); }) as typeof fetch;
      const { enrolled: [e] } = await k.as("ann")("enroll", { sequenceId: s, recordIds: [tom], mailboxId: m.id });
      stop = () => k.as("ann")("updateEnrollment", { id: e.id, to: "exited" });
      await k.w.settle(); await k.minutes(10);
      expect(stop).toBeNull(); expect(k.box.sends).toBe(0);
      const { enrolled: [f] } = await k.as("ann")("enroll", { sequenceId: s, recordIds: [ivy], mailboxId: m.id });
      stop = () => k.as("ann")("updateEnrollment", { id: f.id, to: "paused" });
      await k.w.settle(); await k.minutes(10);
      expect(stop).toBeNull(); expect(k.box.sends).toBe(0);
      await k.as("ann")("updateEnrollment", { id: f.id, to: "active" }); await k.minutes(3);
      expect(sent(k.box)).toEqual(["First | A body"]);
    }, 60_000);

    it("one mailbox with an answer nobody understands doesn't stop everyone else's email", async () => {
      const w = new World(), a = await studio(w), z = await studio(w, "zoe", { zoe: "owner" });
      const m = await a.join(), n = await z.join();
      a.box.sendFails = ["vanish"];
      await a.as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "s", body: "x" });
      const real = a.box.answer.bind(a.box);
      a.box.answer = (path, q, body) => (path === "/messages" ? { status: 200, body: "<html>Sorry</html>" } : real(path, q, body));
      await z.as("zoe")("sendEmail", { mailboxId: n.id, to: ["jane@acme.com"], subject: "Zoe's", body: "x", sendAt: new Date(w.time + 5 * MIN).toISOString() });
      await a.minutes(8);
      expect(sent(z.box)).toEqual(["Zoe's | x"]);
    }, 60_000);

    it("a sequence email that didn't go can be taken out of the outbox, and the person can still carry on", async () => {
      const { t, as, box, join, people, minutes, w } = await studio();
      const m = await join(), s = await sequence(t), [jane] = await people("Jane");
      box.sendFails = [400];
      const { enrolled: [e] } = await as("ann")("enroll", { sequenceId: s, recordIds: [jane], mailboxId: m.id });
      await w.settle(); await minutes(3);
      const [o] = await rows("select id::text as id, status from crm_outbox where mailbox_id = $1::uuid", m.id);
      expect(o.status).toBe("failed");
      await as("ann")("cancelEmail", { id: o.id });
      expect((await enrolments(s))[0].status).toBe("failed");
      await as("ann")("updateEnrollment", { id: e.id, to: "active" }); await minutes(8);
      expect(sent(box)).toEqual(["First | A body"]);
    }, 60_000);

    it("a sequence cut off while sending and carried on later isn't repeated", async () => {
      const { t, as, box, join, people, minutes, w } = await studio();
      const m = await join(), s = await sequence(t), [jane] = await people("Jane");
      box.sendFails = ["vanish"];
      const { enrolled: [e] } = await as("ann")("enroll", { sequenceId: s, recordIds: [jane], mailboxId: m.id });
      await w.settle(); await minutes(1); expect(box.sends).toBe(1);
      // the mailbox is disconnected before anyone could look: it says so, and stops
      await pg.query("delete from mail_accounts where user_id = $1::uuid", [t.people.ann]); await minutes(6);
      expect((await enrolments(s))[0].status).toBe("failed");
      await pg.query("insert into mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', '2099-01-01')", [t.people.ann, box.address, box.token]);
      w.pass(3 * DAY); await minutes(2);
      await as("ann")("updateEnrollment", { id: e.id, to: "active" }); await minutes(10);
      expect(sent(box).filter((x) => x.startsWith("First"))).toHaveLength(1);
      expect(sent(box)).toHaveLength(2);                                         // and it goes on from there
    }, 60_000);

    it("somebody whose mailbox has just said they're away isn't sent the next step", async () => {
      const { t, d, as, box, join, people, minutes, w } = await studio();
      const m = await join(), s = await sequence(t, [{ id: "a", delayDays: 0, subject: "First", body: "A body", reply: false }, { id: "b", delayDays: 1, subject: "", body: "B body", reply: true }]);
      await as("ann")("enroll", { sequenceId: s, recordIds: await people("Jane"), mailboxId: m.id });
      await w.settle(); await minutes(2); expect(box.sends).toBe(1);
      const day = (n: number) => new Date(w.time + n * DAY).toISOString().slice(0, 10);
      // the step is due, the mailbox was last read before their answer came
      w.pass(DAY + HOUR); await pg.query("update crm_mailboxes set last_sync_at = $2 where id = $1::uuid", [m.id, new Date(w.time).toISOString()]);
      w.pass(MIN); box.add({ from: "jane@acme.com", to: box.address, subject: "Automatic reply: First", threadId: box.mails[0].threadId, headers: { "Auto-Submitted": "auto-replied" }, text: `I'm away until ${day(5)}.`, at: new Date(w.time) });
      w.pass(MIN); for (let i = 0; i < 4; i++) await tick(d, "email");
      expect(box.sends).toBe(1);
      const [e] = await rows("select status, next_at, away_until::text as away from crm_enrollments where sequence_id = $1::uuid", s);
      expect(e.status).toBe("active"); expect(e.away).toBeTruthy(); expect(new Date(e.next_at).getTime()).toBeGreaterThan(w.time + 3 * DAY);
    }, 60_000);

    it("whoever's mailbox it is can stop an email leaving it, and only its writer can send it again", async () => {
      const { w, t, as, box, own, join, people, minutes } = await studio(undefined, "ann", { ann: "owner", bob: "member", cat: "member" });
      const b = await own("bob"), m = await join({ senders: [t.people.cat] }, "bob", b.account), s = await sequence(t, TWO, ALL_DAY, "cat"), [jane, tom] = await people("Jane", "Tom");
      expect(box.sends).toBe(0);
      await as("cat")("enroll", { sequenceId: s, recordIds: [jane, tom], mailboxId: m.id });
      await w.settle(); await minutes(2);
      const waiting = (await outbox(m.id)).filter((o) => o.status === "queued"); expect(waiting).toHaveLength(1);
      const [{ id }] = await rows("select id::text as id from crm_outbox where mailbox_id = $1::uuid and status = 'queued'", m.id);
      await as("bob")("cancelEmail", { id }); await minutes(12);
      expect(b.box.sends).toBe(1);
      // an admin may stop a colleague's email, not send it in their name
      b.box.sendFails = [400];
      const o = await as("bob")("sendEmail", { mailboxId: m.id, to: ["x@acme.com"], subject: "s", body: "x" });
      expect(o.status).toBe("failed");
      await expect(as("ann")("retryEmail", { id: o.id })).rejects.toThrow("Only the person who wrote it");
      await as("bob")("retryEmail", { id: o.id }); await w.settle();
      expect(sent(b.box)).toHaveLength(2);
    }, 60_000);

    it("the signature goes above the email being answered", async () => {
      const { as, box, join } = await studio();
      const m = await join({ signature: "Ann, Studio" });
      await as("ann")("sendEmail", { mailboxId: m.id, to: ["jane@acme.com"], subject: "Re: Hi", body: "Yes please\n\nOn 3 Dec 2026, Jane wrote:\n> Shall we?\n>\n> Jane" });
      expect(box.mails.at(-1)!.text.replace(/\r/g, "")).toBe("Yes please\n\nAnn, Studio\n\nOn 3 Dec 2026, Jane wrote:\n> Shall we?\n>\n> Jane");
    }, 60_000);

    it("nobody can write an email to several people that leaves out the way to opt out", async () => {
      const { as, box, join, people, t, minutes, w } = await studio();
      const m = await join(), quiet = "\u2063\u2063\u2063", ids = await people("Jane", "Tom");
      await as("ann")("sendMass", { mailboxId: m.id, recordIds: [ids[0]], subject: "News", body: `Hello${quiet}` }); await w.settle();
      const s = await sequence(t, [{ id: "a", delayDays: 0, subject: "First", body: `A body${quiet}`, reply: false }]);
      await as("ann")("enroll", { sequenceId: s, recordIds: [ids[1]], mailboxId: m.id }); await minutes(10);
      const out = box.mails.filter((x) => x.labels.includes("SENT"));
      expect(out).toHaveLength(2); for (const x of out) expect(x.text).toContain("/unsubscribe?t=");
    }, 60_000);
  });
});
