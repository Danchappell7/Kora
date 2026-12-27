// @vitest-environment node
// What can go wrong with sending, sequences and mailboxes, on the real database file (0062) with a pretend Google:
// people who leave, pauses, long queues, lost sign-ins, replies that arrive late, and what Google forgets or limits.
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { act, tick as tickPart, TICK_PARTS } from "./serverActions.ts";
import type { Deps } from "./server.ts";
import { client, connect, crmDatabase, hasPglite, team, World, type FakeMailbox, type Team } from "./serverTestkit.ts";
import type { CrmMailbox, CrmRecord, Id, SequenceStep } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000;
const ALL_DAY = { from: "00:00", to: "24:00", timezone: "Europe/London", businessDays: false, exitOnMeeting: true };
/** One minute of the clock, in parts as the schedule asks for them. */
const tick = async (d: Deps) => { for (const p of TICK_PARTS) await tickPart(d, p); };
const TWO: SequenceStep[] = [{ id: "a", delayDays: 0, subject: "First", body: "A body", reply: false }, { id: "b", delayDays: 1, subject: "", body: "B body", reply: true }];

describe.skipIf(!hasPglite)("email in the crm function, on the real database", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await crmDatabase(); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  // the clock's work covers every workspace: leave nothing of one test's for the next
  afterEach(async () => { for (const t of ["crm_mailboxes", "crm_events"]) await pg.query(`delete from public.${t}`); });

  const rows = async (sql: string, ...p: unknown[]) => (await pg.query<Any>(sql, p)).rows;
  /** A workspace in an existing world (one clock, one Google), where `name` has a mailbox. */
  async function studio(w = new World(), name = "ann", roles: Parameters<typeof team>[1] = { ann: "owner", bob: "member" }) {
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

  describe("keeping up with a mailbox", () => {
    const state = async (m: Id) => (await rows("select state from crm_mailbox_state where mailbox_id = $1::uuid", m))[0].state;
    const synced = async (m: Id) => new Date((await rows("select last_sync_at from crm_mailboxes where id = $1::uuid", m))[0].last_sync_at).getTime();
    /** answer some of a mailbox's calls differently */
    const patch = (box: FakeMailbox, change: (path: string, q: URLSearchParams) => { status: number; body: Any } | null) => { const real = box.answer.bind(box); box.answer = (path, q, body) => change(path, q) ?? real(path, q, body); };
    const NEWSLETTER = { "List-Unsubscribe": "<https://x.test>" };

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
      // 15,000 units a minute, 5 for each message
      const times: number[] = []; let refused = 0; const real = w.fetch;
      w.fetch = (async (u: Any, init: Any) => {
        if (!String(u).includes("gmail.googleapis.com")) return await real(u, init);
        while (times.length && times[0] < w.time - MIN) times.shift();
        if (times.length >= 3000) { refused++; return new Response("{}", { status: 429 }); }
        times.push(w.time); return await real(u, init);
      }) as typeof fetch;
      d.fetch = w.fetch;
      const began = w.time;
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      while ((await state(m.id)).phase !== "live" && w.time - began < DAY) { w.pass(MIN); await tick(d); }
      expect(refused).toBe(0);
      expect((w.time - began) / MIN).toBeLessThan(15);
    }, 100_000);

    it("carries on after Google says slow down, without waiting longer each time", async () => {
      const { w, t, join, box } = await studio();
      for (let i = 0; i < 250; i++) box.add({ from: `n${i}@shop.com`, to: box.address, at: new Date(w.time - (i + 1) * HOUR), headers: NEWSLETTER });
      const [hard] = box.mails.slice(150); let n = 0;
      patch(box, (path) => (path === `/messages/${box.mails[20].id}` && n++ < 2 ? { status: 429, body: {} } : path === `/messages/${hard.id}` && n < 1000 ? { status: 429, body: {} } : null));
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      expect(n).toBeGreaterThan(2);                                              // the first was asked for again, and arrived
      expect(await state(m.id)).toMatchObject({ page: "100", failures: 1 });      // the second gave up its page, but not the count of what had gone well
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
        return run === 1 && page === "100" ? (run = 2, { status: 400, body: { error: { message: "Invalid pageToken" } } }) : null;
      });
      await join();
      const [m] = await rows("select id::text as id from crm_mailboxes where workspace_id = $1::uuid", t.ws);
      expect(await state(m.id)).toMatchObject({ phase: "all", page: "100" });
      down = false; w.pass(HOUR); await tick(d);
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
