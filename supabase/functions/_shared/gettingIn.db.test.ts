// @vitest-environment node
// 0066 (getting in) on the real database files: once on what the live database has, once with every other update in
// it as well. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { caller, keyFor, userDb } from "./api/crmTestkit.ts";
import { Crm } from "./api/crmHandlers.ts";
import { newClaim } from "./inviteClaim.ts";
import { loadContext } from "./notionSync.ts";
import { memberOptions, workspaceContext, type SlackDb } from "./slackAppData.ts";

const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[126]/.test(f);
const FILE = "0066_getting_in.sql", UNDO = new URL("../../rollback/0066_getting_in_undo.sql", import.meta.url);
// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", live], ["with every update in it", () => true]])("getting in, %s", (name, take) => {
  const everything = name !== "on what the live database has";
  let pg: Pg, ws = "";
  type Who = "olive" | "adam" | "ada" | "ana" | "tom" | "sam" | "rita" | "nora" | "bo";
  const who = {} as Record<Who, string>;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const as = (n: Who, q: string, ...p: unknown[]) => asPerson<Any>(pg, who[n], q, p);
  const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  const info = async (n: Who, token: string | null) => (await as(n, "select public.invite_claim_info($1) as r", token))[0].r;
  const claim = async (n: Who, token: string | null) => (await as(n, "select public.claim_invite($1) as r", token))[0].r;
  const role = async (n: Who, w = ws) => (await as(n, "select public.ws_role($1::uuid) as r", w))[0].r;
  const approved = async (n: Who) => (await sql("select approved from public.profiles where id = $1", who[n]))[0].approved;
  const row = async (id: string) => (await sql("select user_id::text as user_id, email, status, role from public.workspace_members where id = $1", id))[0];
  /** What invite-member does: a new secret for this invitation, in place of the last one. */
  const link = async (member: string) => {
    const c = await newClaim();
    await sql(`insert into public.invite_claims (member_id, token_hash) values ($1, $2) on conflict (member_id) do update
      set token_hash = excluded.token_hash, created_at = now(), expires_at = now() + interval '7 days', used_at = null, used_by = null`, member, c.hash);
    return c.token;
  };
  const invited = async (email = "ana@acme.example", as_ = "member", w = ws) => {
    const id = (await as("olive", "select id::text as id from public.invite_member($1::uuid, $2, 'Ana Typed', $3)", w, email, as_))[0].id as string;
    return { id, token: await link(id) };
  };
  const GONE = { status: "gone" };

  beforeAll(async () => { pg = await freshDatabase(migrationFiles().filter(take as (f: string) => boolean)); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    for (const t of ["webhook_outbox", "webhooks", "audit_events", "apple_grants", "admin_audit", "access_requests"]) await sql(`delete from public.${t}`);
    await sql("delete from public.workspaces"); await sql("delete from auth.users");
    // ada has an account of her own; ana's address has none (yet); nora is waiting to be let in; bo's address isn't confirmed
    for (const n of ["olive", "adam", "ada", "tom", "sam", "rita", "nora", "bo"] as const) who[n] = await makeUser(pg, `${n}@people.example`, n[0].toUpperCase() + n.slice(1));
    await sql("update auth.users set email_confirmed_at = now() where id <> $1", who.bo);
    await sql("update public.profiles p set approved = p.id not in ($1::uuid, $2::uuid), suspended = p.id = $3::uuid, first_name = initcap(split_part(u.email, '@', 1)) from auth.users u where u.id = p.id", who.nora, who.rita, who.sam);
    await sql("insert into public.admin_audit (actor_id, actor_email, action, target, detail) values ($1, 'boss@people.example', 'approve', $2, 'Revoked access')", who.olive, who.rita);
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", who.olive))[0].id;
    await sql("delete from public.workspace_members where workspace_id = $1", ws);
    for (const [n, r] of [["olive", "owner"], ["adam", "admin"]] as const) await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", ws, who[n], `${n}@people.example`, n, r);
    await sql("delete from public.audit_events");
  });

  describe("an invitation and another account", () => {
    it("says what it's for, changes nothing, and lets the account that opened it in, as what was asked", async () => {
      const { id, token } = await invited("ana@acme.example", "guest");
      expect(await info("ada", token)).toEqual({ status: "open", workspace: "Northwind Studio", email: "ana@acme.example", mine: false });
      expect(await row(id)).toEqual({ user_id: null, email: "ana@acme.example", status: "invited", role: "guest" });
      expect(await role("ada")).toBe("none");
      expect(await claim("ada", token)).toEqual({ status: "joined", workspace_id: ws, workspace: "Northwind Studio" });
      expect(await row(id)).toEqual({ user_id: who.ada, email: "ana@acme.example", status: "active", role: "guest" });
      expect(await role("ada")).toBe("guest");
      expect((await sql("select used_by::text as by, used_at is not null as used from public.invite_claims where member_id = $1", id))[0]).toEqual({ by: who.ada, used: true });
    });

    it("works once: for anybody else it's gone; whoever is in is told so, and joins nothing twice", async () => {
      const { id, token } = await invited();
      await claim("ada", token);
      for (const f of [info, claim]) {
        expect(await f("tom", token)).toEqual(GONE);
        expect(await f("ada", token)).toEqual({ status: "member", workspace_id: ws, workspace: "Northwind Studio", mine: false });
      }
      expect((await row(id)).user_id).toBe(who.ada);
      expect((await sql("select count(*)::int as n from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who.ada))[0].n).toBe(1);
    });

    it("two at once: one joins, the other gets “gone”", async () => {
      const { id, token } = await invited();
      const got = await Promise.all([claim("ada", token), claim("tom", token)]);
      expect(got.map((g) => g.status).sort()).toEqual(["gone", "joined"]);
      expect((await row(id)).user_id).toBe(got[0].status === "joined" ? who.ada : who.tom);
    });

    it("a member already, by a row or as the owner: the invitation stays as it is", async () => {
      const { id, token } = await invited();
      for (const n of ["adam", "olive"] as const) expect(await claim(n, token)).toMatchObject({ status: "member", workspace_id: ws });
      await sql("delete from public.workspace_members where user_id = $1", who.olive);     // (an owner without a row)
      expect(await claim("olive", token)).toMatchObject({ status: "member" });
      expect(await row(id)).toMatchObject({ user_id: null, status: "invited" });
      expect(await claim("ada", token)).toMatchObject({ status: "joined" });
    });

    it("sent again: the last link is the one that works. Withdrawn, run out, or never made: one answer for all", async () => {
      const { id, token } = await invited();
      const second = await link(id);
      expect(await claim("ada", token)).toEqual(GONE);
      expect(await info("ada", second)).toMatchObject({ status: "open" });
      await sql("update public.invite_claims set expires_at = now() - interval '1 second' where member_id = $1", id);
      for (const t of [second, "x".repeat(43), "x", "", null, `${second}\n`, `${second}'`]) for (const f of [info, claim]) expect(await f("ada", t)).toEqual(GONE);
      const third = await link(id);
      await as("olive", "select public.remove_member($1::uuid)", id);
      expect(await claim("ada", third)).toEqual(GONE);
      expect(await sql("select * from public.invite_claims")).toEqual([]);
      expect(await role("ada")).toBe("none");
    });

    it("its own address came first: the invitation is theirs, and the link does nothing for anybody else", async () => {
      const { id, token } = await invited();
      who.ana = await makeUser(pg, "Ana@acme.example", "Ana");
      await sql("update auth.users set email_confirmed_at = now() where id = $1", who.ana);
      expect(await info("ana", token)).toMatchObject({ status: "open", mine: true });
      expect((await as("ana", "select public.claim_invites() as n"))[0].n).toBe(1);
      expect(await row(id)).toMatchObject({ user_id: who.ana, status: "active" });
      expect(await claim("ada", token)).toEqual(GONE);
      expect(await info("ana", token)).toMatchObject({ status: "member", mine: true });     // (nothing to ask or tell her)
    });

    it("and the other way round: once somebody has joined with it, its address opens nothing", async () => {
      const { token } = await invited();
      await claim("ada", token);
      who.ana = await makeUser(pg, "ana@acme.example", "Ana");
      await sql("update auth.users set email_confirmed_at = now() where id = $1", who.ana);
      expect((await as("ana", "select public.claim_invites() as n"))[0].n).toBe(0);
      expect(await role("ana")).toBe("none");
      expect(await as("ana", "select id from public.workspace_members")).toEqual([]);
    });
  });

  describe("invited at two addresses", () => {
    it("their own invitation is the one that counts, so they're in the team once, and out of it when they're taken out", async () => {
      const other = await invited("ana@acme.example", "admin"), own = await invited("ada@people.example", "guest");
      for (const f of [info, claim]) expect(await f("ada", other.token)).toEqual(GONE);
      expect((await as("ada", "select public.claim_invites() as n"))[0].n).toBe(1);
      expect(await sql("select id::text as id, role from public.workspace_members where user_id = $1", who.ada)).toEqual([{ id: own.id, role: "guest" }]);
      expect(await info("ada", other.token)).toMatchObject({ status: "member" });
      await as("olive", "select public.remove_member($1::uuid)", own.id);
      expect(await role("ada")).toBe("none");
      expect(await claim("ada", other.token)).toMatchObject({ status: "joined" });     // (nothing of her own waits any more)
      expect(await role("ada")).toBe("admin");
    });
    it("an invitation of theirs to another team is no reason to say no", async () => {
      const w2 = (await sql("insert into public.workspaces (name, owner_id) values ('Fabrikam', $1) returning id::text as id", who.olive))[0].id;
      await sql("insert into public.workspace_members (workspace_id, email, role, status) values ($1, 'ada@people.example', 'member', 'invited')", w2);
      expect(await info("ada", (await invited()).token)).toMatchObject({ status: "open" });
    });
  });

  describe("who may", () => {
    it("nobody without a confirmed address, and nobody who is suspended; both invitations are still there after it", async () => {
      const { id, token } = await invited();
      for (const f of [info, claim]) {
        expect(await f("bo", token)).toEqual({ status: "unconfirmed" });
        expect(await f("sam", token)).toEqual({ status: "blocked" });
      }
      expect(await row(id)).toMatchObject({ user_id: null, status: "invited" });
    });

    it("it lets somebody in who was waiting; not where the owner isn't in good standing", async () => {
      expect(await approved("nora")).toBe(false);
      await sql("update public.profiles set suspended = true where id = $1", who.olive);
      await sql("insert into public.workspace_members (workspace_id, email, role, status) values ($1, 'ana@acme.example', 'member', 'invited')", ws);
      const id = (await sql("select id::text as id from public.workspace_members where status = 'invited'"))[0].id;
      await claim("nora", await link(id));
      expect(await approved("nora")).toBe(false);
      await sql("update public.profiles set suspended = false where id = $1", who.olive);
      await sql("update public.workspace_members set user_id = null, status = 'invited' where id = $1", id);
      expect(await claim("nora", await link(id))).toMatchObject({ status: "joined" });
      expect(await approved("nora")).toBe(true);
      expect(await role("nora")).toBe("member");
      expect((await sql("select current_setting('kanbo.trusted', true) as t"))[0].t ?? "").not.toBe("on");
    });

    it("access that was taken away stays away, as with an invitation by email, and with a new account too", async () => {
      expect(await claim("rita", (await invited()).token)).toMatchObject({ status: "joined" });
      expect(await approved("rita")).toBe(false);
      expect(await role("rita")).toBe("none");
      // rita's invitation, opened by an account that was made since
      const other = (await sql("insert into public.workspaces (name, owner_id) values ('Acme', $1) returning id::text as id", who.olive))[0].id;
      expect(await claim("nora", (await invited("rita@people.example", "member", other)).token)).toMatchObject({ status: "joined" });
      expect(await approved("nora")).toBe(false);
      const third = (await sql("insert into public.workspaces (name, owner_id) values ('Acme 2', $1) returning id::text as id", who.olive))[0].id;
      await claim("nora", (await invited("sam@people.example", "member", third)).token);
      expect(await approved("nora")).toBe(false);
    });

    it("nobody reads the tables, and only signed-in people ask", async () => {
      const { token } = await invited();
      await sql("insert into public.apple_grants (sub, client_id, refresh_token) values ('001.a', 'uk.co.kanbo.web', 'r')");
      const anon = (q: string) => pg.transaction(async (t) => { await t.query("select set_config('role', 'anon', true)"); return (await t.query(q)).rows; });
      const every = ["select * from public.invite_claims", "delete from public.invite_claims", "select * from public.apple_grants",
        "insert into public.apple_grants (sub, client_id, refresh_token) values ('x', 'y', 'z')", "select * from public.apple_orphans(5)"];
      for (const q of every) { expect(await refused(as("olive", q)), q).toMatch(/permission denied/); expect(await refused(anon(q)), q).toMatch(/permission denied/); }
      for (const f of ["claim_invite", "invite_claim_info"]) expect(await refused(anon(`select public.${f}('${token}')`))).toMatch(/permission denied/);
      const service = (q: string) => pg.transaction(async (t) => { await t.query("select set_config('role', 'service_role', true)"); return (await t.query(q)).rows; });
      expect(await service("select sub from public.apple_grants")).toHaveLength(1);
      expect(await service("select * from public.apple_orphans()")).toEqual([]);
      expect(await refused(service("delete from public.invite_claims"))).toBe("it worked");
    });
  });

  describe("what's written about it", () => {
    it("webhooks and the history name the person, with no address and no token", async () => {
      await sql(`insert into public.webhooks (workspace_id, url, events, secret, created_by) values ($1, 'https://hooks.example.com/x', '{member.joined}', $3, $2)`, ws, who.olive, `whsec_${"x".repeat(43)}`);
      const { id, token } = await invited();
      await sql("delete from public.audit_events");
      await claim("ada", token);
      const out = await sql("select payload from public.webhook_outbox where event = 'member.joined'");
      expect(out).toHaveLength(1);
      expect(out[0].payload.member).toMatchObject({ id, user_id: who.ada, status: "active", name: "Ada" });
      const said = await sql("select action, actor_id::text as actor, actor_name, target_id, target_title, detail from public.audit_events");
      expect(said).toEqual([{ action: "member.joined", actor: who.ada, actor_name: "Ada", target_id: who.ada, target_title: "Ada", detail: { role: "member" } }]);
      const all = JSON.stringify([out, said, await sql("select * from public.admin_audit where created_at = now()"), await sql("select * from public.activity")]);
      for (const x of ["@", token, (await sql("select token_hash from public.invite_claims"))[0].token_hash]) expect(all).not.toContain(x);
    });

    it("so does what's written later: another role, and taken out", async () => {
      const { id, token } = await invited();
      await claim("ada", token);
      await sql("delete from public.audit_events");
      await as("olive", "select public.set_member_role($1::uuid, 'guest')", id);
      await as("olive", "select public.remove_member($1::uuid)", id);
      expect(await sql("select action, target_id, target_title from public.audit_events order by created_at, action desc")).toEqual([
        { action: "role.changed", target_id: who.ada, target_title: "Ada" }, { action: "member.removed", target_id: who.ada, target_title: "Ada" }]);
    });

    it("somebody without a name is the first half of their address, not all of it", async () => {
      await sql("update public.profiles set first_name = '', last_name = '' where id = $1", who.ada);
      const { token } = await invited();
      await claim("ada", token);
      expect((await sql("select actor_name, target_title from public.audit_events where action = 'member.joined'"))[0]).toEqual({ actor_name: "ada", target_title: "ada" });
    });

    it("an invitation claimed by its own address is written down as it always was", async () => {
      const { id } = await invited("nora@people.example");
      await as("nora", "select public.claim_invites()");
      expect(await row(id)).toMatchObject({ user_id: who.nora, status: "active" });
      expect(await approved("nora")).toBe(true);
      expect((await sql("select detail from public.audit_events where action = 'member.joined'"))[0].detail).toEqual({ email: "nora@people.example", role: "member" });
      const mine = await invited("tom@people.example");
      expect(await claim("tom", mine.token)).toMatchObject({ status: "joined" });
      expect((await sql("select name from public.workspace_members where id = $1", mine.id))[0].name).toBe("Ana Typed");     // (as with claim_invites)
    });

    it.runIf(everything)("when it joined (0057), and a business set up for somebody is handed to the account they joined with", async () => {
      await sql("update public.profiles set is_admin = id = $1", who.tom);
      const made = (await as("tom", "select public.admin_provision_business('Fabrikam', 'ana@acme.example') as r"))[0].r;
      expect(await claim("ada", await link(made.member_id))).toMatchObject({ status: "joined", workspace_id: made.workspace_id });
      expect((await sql("select owner_id::text as o from public.workspaces where id = $1", made.workspace_id))[0].o).toBe(who.ada);
      expect(await role("ada", made.workspace_id)).toBe("owner");
      expect((await sql("select joined_at is not null as j from public.workspace_members where id = $1", made.member_id))[0].j).toBe(true);
      for (const a of await sql("select * from public.audit_events where target_id = $1", who.ada)) expect(JSON.stringify([a.detail, a.target_title, a.actor_name])).not.toContain("@");
    });
  });

  describe("by the account, not by the row's address", () => {
    it("a pending invitation is still read by its own address, and nobody else's", async () => {
      const { id } = await invited("tom@people.example");
      expect(await as("tom", "select id::text as id from public.workspace_members")).toEqual([{ id }]);
      expect(await as("ada", "select id from public.workspace_members")).toEqual([]);
    });

    it("somebody who's in with another address can't be invited a second time at their own", async () => {
      await claim("ada", (await invited()).token);
      expect(await refused(invited("Ada@people.example"))).toMatch(/already a member/);
      expect(await refused(invited("tom@people.example"))).toBe("it worked");
      expect(await refused(invited("tom@people.example", "guest"))).toBe("it worked");     // (changed before he joined, as always)
      expect(await refused(as("ada", "select public.invite_member($1::uuid, 'x@acme.example')", ws))).toMatch(/not authorized/);
    });
  });

  describe("a colleague joined with an invitation meant for somebody else", () => {
    it("whoever it was meant for can still be invited, and joins; the colleague stays, with their own address on the row", async () => {
      const first = await invited("ana@acme.example", "admin");
      await claim("ada", first.token);
      const second = await invited("Ana@acme.example", "guest");
      expect(second.id).not.toBe(first.id);
      expect(await row(first.id)).toMatchObject({ user_id: who.ada, status: "active", role: "admin", email: "ada@people.example" });
      expect(await info("ada", second.token)).toMatchObject({ status: "member" });
      who.ana = await makeUser(pg, "ana@acme.example", "Ana");
      await sql("update auth.users set email_confirmed_at = now() where id = $1", who.ana);
      expect((await as("ana", "select public.claim_invites() as n"))[0].n).toBe(1);
      expect([await role("ada"), await role("ana")]).toEqual(["admin", "guest"]);
      expect(await refused(invited("ana@acme.example"))).toMatch(/already a member/);
    });
    it("not where that would make two rows with one address, and nothing changes for somebody who's in with their own", async () => {
      const { id, token } = await invited();
      await claim("ada", token);
      await sql("insert into public.workspace_members (workspace_id, email, role, status) values ($1, 'ada@people.example', 'member', 'invited')", ws);
      expect(await refused(invited("ana@acme.example"))).toMatch(/already a member/);
      expect((await row(id)).email).toBe("ana@acme.example");
      expect(await refused(invited("adam@people.example"))).toMatch(/already a member/);
    });
  });

  describe("Apple's", () => {
    const apple = (user: string, sub: string) => sql("insert into auth.identities (user_id, provider, identity_data) values ($1, 'apple', $2::jsonb)", user, JSON.stringify({ sub }));
    const orphans = async (n = 20) => (await sql("select sub, client_id, refresh_token from public.apple_orphans($1::int)", n)).map((r) => `${r.sub} ${r.client_id} ${r.refresh_token}`).sort();
    beforeEach(async () => {
      await apple(who.ada, "001.ada");
      await sql("insert into auth.identities (user_id, provider, identity_data) values ($1, 'google', '{\"sub\":\"001.gone\"}')", who.tom);
      await sql(`insert into public.apple_grants (sub, client_id, refresh_token, updated_at) values
        ('001.ada', 'uk.co.kanbo.web', 'r1', now() - interval '9 days'), ('001.gone', 'uk.co.kanbo.web', 'r2', now() - interval '3 days'),
        ('001.gone', 'uk.co.kanbo.app', 'r3', now() - interval '2 days'), ('001.new', 'uk.co.kanbo.web', 'r4', now() - interval '1 hour')`);
    });

    it("gives the ones no Apple sign-in goes with any more, once they're a day old", async () => {
      expect(await orphans()).toEqual(["001.gone uk.co.kanbo.app r3", "001.gone uk.co.kanbo.web r2"]);
      await sql("delete from auth.users where id = $1", who.ada);
      expect(await orphans()).toContain("001.ada uk.co.kanbo.web r1");
    });

    it("starts with the one that has waited longest, so one that always fails doesn't hold up the rest", async () => {
      expect(await orphans(0)).toEqual([]);
      expect(await orphans(1)).toEqual(["001.gone uk.co.kanbo.web r2"]);
      expect(await orphans(1)).toEqual(["001.gone uk.co.kanbo.app r3"]);
    });
  });

  it("the API, the CRM, Slack and Notion know them by their account's address, not by the invited one", async () => {
    await claim("ada", (await invited()).token);
    const db = userDb(pg), slack = db as unknown as SlackDb;
    const got = await caller(db, keyFor(who.olive))("GET", `/members?workspace=${ws}`);
    expect(got.body.data.map((m: Any) => m.email).sort()).toEqual(["ada@people.example", "adam@people.example", "olive@people.example"]);
    expect((await new Crm({ principal: { userId: who.olive } } as Any, db.service, ws).members()).get(who.ada)).toEqual({ id: who.ada, name: "Ada", email: "ada@people.example" });
    expect((await workspaceContext(slack, who.olive, ws)).members.find((m) => m.id === who.ada)).toEqual({ id: who.ada, name: "Ada", email: "ada@people.example" });
    expect((await memberOptions(slack, who.olive, ws, "ada@people")).map((o) => o.value)).toEqual([who.ada]);
    expect(await memberOptions(slack, who.olive, ws, "ana@acme")).toEqual([]);
    const notion = await loadContext(db.service, ws);
    expect([notion.memberByEmail.get("ada@people.example"), notion.memberByEmail.has("ana@acme.example"), notion.emailByMember.get(who.ada)]).toEqual([who.ada, false, "ada@people.example"]);
  });

  describe("the file", () => {
    it("can run again and keeps what's there; its check is all true; its undo puts back what was there before", async () => {
      const { id, token } = await invited();
      await applyFile(pg, FILE);
      expect(await info("ada", token)).toMatchObject({ status: "open" });
      const text = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8");
      const check = text.slice(text.indexOf("-- VERIFY")).split("\n").slice(1).map((l) => l.replace(/^--\s?/, "")).join("\n");
      expect(Object.entries((await sql(check.trim().replace(/;$/, "")))[0]).filter(([, v]) => v !== true)).toEqual([]);

      const shape = async () => ({
        policy: (await sql("select qual from pg_policies where tablename = 'workspace_members' and policyname = 'see members of my workspaces'"))[0]?.qual,
        invite: (await sql("select prosrc from pg_proc where proname = 'invite_member'"))[0].prosrc,
      });
      const now = await shape();
      await pg.exec(readFileSync(UNDO, "utf8"));
      await pg.exec(readFileSync(UNDO, "utf8"));
      const undone = await shape();
      expect(undone.invite).not.toBe(now.invite);
      expect(undone.policy).toBe(now.policy);     // (stays: stricter, and it needs nothing that went)
      expect(await sql("select 1 from public.schema_migrations where version = '0066'")).toEqual([]);
      for (const t of ["invite_claims", "apple_grants"]) expect((await sql("select to_regclass($1) as t", `public.${t}`))[0].t).toBeNull();
      expect(await row(id)).toMatchObject({ status: "invited" });
      const old = (f: string) => readFileSync(new URL(`../../migrations/${f}`, import.meta.url), "utf8");
      expect(old("0041_security_hardening_2.sql")).toContain(undone.invite);
      await applyFile(pg, FILE);
      expect(await shape()).toEqual(now);
    });
  });
});
