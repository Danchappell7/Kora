// @vitest-environment node
// 0065 (the phone app) on the real database files: on what the live database has, with every other update in it, and
// undone again. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, asSession, freshDatabase, makeUser, migrationFiles, pglitePath, signIn, type Pg } from "../../tests/pglite/harness.ts";

const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[1245]/.test(f);
const FILE = "0065_phone_app.sql", UNDO = new URL("../../rollback/0065_phone_app_undo.sql", import.meta.url);
const IOS = (n: number) => String(n).repeat(64).slice(0, 64), FID = (n: number) => `fid_${n}:ABC-def.123`;
const INSTALL = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", live], ["with every update in it", () => true]])("the phone app's database, %s", (_name, take) => {
  let pg: Pg, ws = "";
  const who = {} as Record<"ada" | "tom" | "sana", string>, at = {} as Record<"ada" | "ada2" | "tom" | "sana", string>;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const person = (name: keyof typeof at) => who[name.replace("2", "") as keyof typeof who];
  /** in one of their sign-ins ("ada2" is Ada's second) */
  const as = (name: keyof typeof at, q: string, ...p: unknown[]) => asSession<Any>(pg, person(name), at[name], q, p);
  const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  type Phone = { install?: number; platform?: string; handle?: string | null; kind?: string | null; env?: string | null; details?: boolean | null; name?: string | null };
  const save = async (name: keyof typeof at, o: Phone = {}) => {
    const platform = o.platform ?? "ios", handle = o.handle === undefined ? IOS(1) : o.handle;
    return (await as(name, "select public.save_app_device($1, $2, $3, '1.0', $4, $5, $6, $7)::text as id", INSTALL(o.install ?? 1), platform, o.name === undefined ? "iPhone 17" : o.name, handle,
      o.kind === undefined ? (handle === null ? null : platform === "ios" ? "apns" : "fid") : o.kind, o.env ?? null, o.details === undefined ? true : o.details))[0].id as string;
  };
  const key = async (name: keyof typeof at, id: string) => (await as(name, "select public.app_device_key($1) as k", id))[0].k as string;
  const whose = async (k: string) => (await sql("select user_id::text as u from public.verify_device_key($1)", k))[0]?.u ?? null;
  const phones = async (name: keyof typeof who) => sql("select * from public.app_devices_to_push($1)", who[name]);
  const all = () => sql("select id::text, user_id::text, install_id::text, handle from public.app_devices order by created_at, id");

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take as (f: string) => boolean));
    for (const n of ["ada", "tom", "sana"] as const) who[n] = await makeUser(pg, `${n}@people.example`, n);
    await sql("update public.profiles set approved = true, suspended = false");
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", who.ada))[0].id;
    for (const [n, role] of [["ada", "owner"], ["tom", "member"]] as const) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who[n]);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", ws, who[n], `${n}@people.example`, n, role);
    }
  }, 120_000);
  beforeEach(async () => {
    await sql("delete from auth.sessions"); await sql("delete from public.activity"); await sql("update public.profiles set suspended = false, approved = true");
    for (const n of ["ada", "ada2", "tom", "sana"] as const) at[n] = await signIn(pg, person(n));
  });
  afterAll(async () => { await pg?.close(); });

  describe("a phone", () => {
    it("is kept once, whatever it says next, and nobody reads the table", async () => {
      const id = await save("ada");
      expect(await save("ada", { handle: IOS(2), details: false, name: "Ada's phone" })).toBe(id);
      expect(await phones("ada")).toMatchObject([{ id, platform: "ios", handle: IOS(2), handle_kind: "apns", handle_env: "production", details: false, badge: 0 }]);
      expect(await save("ada", { handle: null })).toBe(id);      // notices switched off: it stays, without an address
      expect(await phones("ada")).toEqual([]);
      for (const q of ["select * from public.app_devices", "update public.app_devices set details = true", "delete from public.app_devices", "insert into public.app_devices (user_id) values (null)", "select * from public.device_zones"]) expect(await refused(as("ada", q))).toMatch(/permission denied/);
      for (const q of ["select public.app_devices_to_push($1)", "select public.inbox_unread_for($1)"]) expect(await refused(as("ada", q, who.tom))).toMatch(/permission denied/);
      for (const q of ["select public.verify_device_key('x')", "select public.forget_device_key('x')"]) expect(await refused(as("ada", q))).toMatch(/permission denied/);
    });
    it("needs a sign-in that's still there, and somebody who may act", async () => {
      expect(await refused(asPerson(pg, who.ada, "select public.save_app_device($1, 'ios')", [INSTALL(1)]))).toMatch(/not authorized/);
      expect(await refused(asSession(pg, who.ada, at.tom, "select public.save_app_device($1, 'ios')", [INSTALL(1)]))).toMatch(/not authorized/);   // (somebody else's sign-in)
      await sql("update auth.sessions set not_after = now() - interval '1 minute' where id = $1", at.ada);
      expect(await refused(save("ada"))).toMatch(/not authorized/);
      expect(await all()).toEqual([]);
    });
    it("somebody who may not use Kanbo (yet) gets no row, and the last person's on this phone is gone all the same", async () => {
      await save("ada", { handle: IOS(1) }); expect(await all()).toHaveLength(1);
      await sql("update public.profiles set suspended = true where id = $1", who.tom);
      const r = await asSession<Any>(pg, who.tom, at.tom, "select public.save_app_device($1, 'ios') as id", [INSTALL(1)]);
      expect(r[0].id).toBeNull(); expect(await all()).toEqual([]);
    });
    it("refuses an address that can't be one", async () => {
      for (const o of [{ handle: "xyz" }, { platform: "android", handle: "x".repeat(1001) }, { platform: "android", handle: "short" }, { handle: IOS(1), kind: "fid" }, { platform: "android", handle: IOS(1), kind: "apns" }, { platform: "android", handle: "has space in it" }, { handle: IOS(1), kind: null }, { handle: null, kind: "apns" }, { platform: "web" }, { env: "elsewhere" }] as Phone[]) expect(await refused(save("ada", o))).toMatch(/violates check|unknown phone/);
      expect(await all()).toEqual([]);
    });
    it("goes with the sign-in, wherever that's ended", async () => {
      await save("ada"); await save("ada2", { install: 2, platform: "android", handle: FID(1), name: null });
      expect((await phones("ada")).map((p) => p.platform).sort()).toEqual(["android", "ios"]);
      await sql("delete from auth.sessions where id = $1", at.ada);
      expect((await phones("ada")).map((p) => p.platform)).toEqual(["android"]);
      expect(await all()).toHaveLength(1);
    });
    it("somebody else signs in on it: theirs from then on, and the old key is no good", async () => {
      const id = await save("ada"), k = await key("ada", id);
      const now = await save("tom");
      expect(now).not.toBe(id);
      expect(await phones("ada")).toEqual([]); expect(await phones("tom")).toHaveLength(1);
      expect(await whose(k)).toBeNull();
      expect(await refused(key("ada", now))).toMatch(/unknown phone/);
    });
    it("the same address on another install (it was wiped, or its copy was put on a new phone): the newer one has it", async () => {
      await save("tom"); await save("ada", { install: 9 });
      expect(await phones("tom")).toEqual([]); expect(await phones("ada")).toHaveLength(1);
    });
    it("ten at most, and the ones not opened for nine months go", async () => {
      for (let i = 1; i <= 12; i++) { await save("ada", { install: i, handle: IOS(1).slice(2) + String(i).padStart(2, "0") }); await sql("update public.app_devices set seen_at = now() - make_interval(mins => $1) where install_id = $2", 60 - i, INSTALL(i)); }
      await save("ada", { install: 12, handle: null });
      expect(await all()).toHaveLength(10);
      await sql("update public.app_devices set seen_at = now() - interval '271 days' where install_id = $1", INSTALL(11));
      expect(await phones("ada")).toHaveLength(8);
      await save("ada", { install: 12, handle: null });
      expect((await all()).map((r) => r.install_id)).not.toContain(INSTALL(11));
    });
    it("signing out on the phone removes that one, only one's own, and even when suspended", async () => {
      const id = await save("ada");
      await as("tom", "select public.remove_app_device($1)", id);
      expect(await all()).toHaveLength(1);
      await sql("update public.profiles set suspended = true where id = $1", who.ada);
      expect(await phones("ada")).toEqual([]);                    // (nothing is sent to somebody suspended)
      await as("ada", "select public.remove_app_device($1)", id);
      expect(await all()).toEqual([]);
    });
  });

  describe("its key", () => {
    it("is shown once, kept as a digest, and names its person", async () => {
      const id = await save("ada"), k = await key("ada", id);
      expect(k).toMatch(/^kanbo_dk_[A-Za-z0-9_-]{43}$/);
      expect(await whose(k)).toBe(who.ada);
      expect(JSON.stringify(await sql("select * from public.app_devices"))).not.toContain(k.slice(9));
      const again = await key("ada", id);
      expect(again).not.toBe(k); expect(await whose(k)).toBeNull(); expect(await whose(again)).toBe(who.ada);
      for (const bad of ["", "kanbo_sk_" + k.slice(9), k + "x", k.slice(0, -1)]) expect(await whose(bad)).toBeNull();
    });
    it("is only for the phone it's asked on", async () => {
      const id = await save("ada");
      expect(await refused(key("tom", id))).toMatch(/unknown phone/);
      expect(await refused(key("ada2", id))).toMatch(/unknown phone/);      // Ada, but on another device
    });
    it("stops with the sign-in, a suspension, and 90 days without use", async () => {
      const k = await key("ada", await save("ada"));
      await sql("update public.app_devices set seen_at = now() - interval '89 days'");
      expect(await whose(k)).toBe(who.ada);                                 // (and that was a use)
      await sql("update public.app_devices set seen_at = now() - interval '91 days'");
      expect(await whose(k)).toBe(who.ada);
      await sql("update public.app_devices set key_used_at = now() - interval '91 days'");
      expect(await whose(k)).toBeNull();
      await sql("update public.app_devices set seen_at = now()");
      await sql("update public.profiles set suspended = true where id = $1", who.ada);
      expect(await whose(k)).toBeNull();
      await sql("update public.profiles set suspended = false where id = $1", who.ada);
      expect(await whose(k)).toBe(who.ada);
      await sql("delete from auth.sessions where id = $1", at.ada);
      expect(await whose(k)).toBeNull();
    });
    it("can end itself (signed out without a connection), once", async () => {
      const k = await key("ada", await save("ada"));
      expect((await sql("select public.forget_device_key($1) as gone", k))[0].gone).toBe(true);
      expect(await all()).toEqual([]);
      expect((await sql("select public.forget_device_key($1) as gone", k))[0].gone).toBe(false);
    });
    it("keeps the answers to its own requests, and they go with it", async () => {
      const id = await save("ada");
      await sql("insert into public.api_idempotency (key_id, idem_key, request_hash) values ($1, 'k1', 'h')", id);
      await as("tom", "select public.api_idempotency_commit($1, 'k1')", id);
      expect((await sql("select committed_at from public.api_idempotency where key_id = $1", id))[0].committed_at).toBeNull();
      await as("ada", "select public.api_idempotency_commit($1, 'k1')", id);
      expect((await sql("select committed_at from public.api_idempotency where key_id = $1", id))[0].committed_at).not.toBeNull();
      await as("ada", "select public.remove_app_device($1)", id);
      expect(await sql("select 1 from public.api_idempotency where key_id = $1", id)).toEqual([]);
    });
  });

  describe("the number on the icon", () => {
    const n = async (name: keyof typeof who) => (await sql("select public.inbox_unread_for($1) as n", who[name]))[0].n as number;
    const task = async (by: keyof typeof who, team: boolean) => (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, status, priority, project_id) values ($1::uuid, 'Order the sign', $2::uuid, $1::uuid::text, 'todo', 'medium', '') returning id::text as id", who[by], team ? ws : null))[0].id as string;
    const tell = (name: keyof typeof who, kind: string, taskId: string | null, more: { read?: boolean; put?: boolean; meta?: unknown } = {}) =>
      sql("insert into public.activity (user_id, task_id, kind, task_title, read_at, archived_at, meta) values ($1, $2, $3, 'x', $4, $5, $6::jsonb)", who[name], taskId, kind, more.read ? new Date().toISOString() : null, more.put ? new Date().toISOString() : null, more.meta ? JSON.stringify(more.meta) : null);
    it("is what's unread in every workspace, as the Inbox counts it", async () => {
      const team = await task("ada", true), own = await task("tom", false), hers = await task("ada", false);
      await sql("delete from public.activity");
      await tell("tom", "comment", team); await tell("tom", "mention", own);
      expect(await n("tom")).toBe(2);
      await tell("tom", "comment", team, { read: true }); await tell("tom", "comment", team, { put: true });
      await tell("tom", "completed", team);                                 // what he did himself
      await tell("tom", "comment", hers); await tell("tom", "comment", INSTALL(77));    // a task he can't see, and one that's gone
      await tell("tom", "meeting", null, { meta: {} });
      expect(await n("tom")).toBe(2);
      await tell("tom", "integration", null); await tell("tom", "meeting", null, { meta: { workspaceId: ws } });
      expect(await n("tom")).toBe(4);
      const p = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'Shop refit', $2) returning id::text as id", ws, who.ada))[0].id;
      await sql("delete from public.activity where kind = 'project'");
      await tell("tom", "update", null, { meta: { projectId: p } }); await tell("sana", "update", null, { meta: { projectId: p } });
      expect(await n("tom")).toBe(5); expect(await n("sana")).toBe(0);
      await save("tom", { install: 3 });
      expect((await phones("tom"))[0].badge).toBe(5);
    });
    it("the CRM's too, of workspaces they're still in", async () => {
      const note = (name: keyof typeof who) => sql("insert into public.crm_notices (workspace_id, user_id, kind, title) values ($1, $2, 'mention', 'Maya mentioned you')", ws, who[name]);
      await note("tom"); await note("sana");
      expect(await n("tom")).toBe(1); expect(await n("sana")).toBe(0);
      await sql("update public.crm_notices set read_at = now()");
      expect(await n("tom")).toBe(0);
      await sql("delete from public.crm_notices");
    });
  });

  it("a time zone: only a real one, one for each person, and it isn't on the profile their teammates read", async () => {
    const zone = async (name: keyof typeof at, z: string | null) => (await as(name, "select public.save_my_zone($1) as ok", z))[0].ok as boolean;
    expect(await zone("ada", "America/New_York")).toBe(true); expect(await zone("ada", "Europe/Lisbon")).toBe(true);
    for (const bad of [null, "", "Mars/Base", "'; drop table x", "x".repeat(65)]) expect(await zone("ada", bad)).toBe(false);
    expect(await sql("select user_id::text as u, zone from public.device_zones")).toEqual([{ u: who.ada, zone: "Europe/Lisbon" }]);
    expect(JSON.stringify(await as("tom", "select * from public.profiles where id = $1", who.ada))).not.toContain("Lisbon");
    await sql("update public.profiles set suspended = true where id = $1", who.tom);
    expect(await refused(zone("tom", "Europe/London"))).toMatch(/not authorized/);
  });

  it("run twice, its check says yes to everything; undone, 0050's own function is back; run again, it works again", async () => {
    await save("ada");
    await applyFile(pg, FILE);
    expect(await all()).toHaveLength(1);
    const file = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8");
    const check = file.slice(file.indexOf("-- VERIFY")).split("\n").slice(1).map((l) => l.replace(/^-- ?/, "")).join("\n");
    expect(Object.values((await sql(check))[0]).every((v) => v === true)).toBe(true);
    const commit = async () => (await sql("select pg_get_functiondef('public.api_idempotency_commit(uuid,text)'::regprocedure) as d"))[0].d as string;
    expect(await commit()).toContain("app_devices");
    await pg.exec(readFileSync(UNDO, "utf8"));
    expect(await commit()).not.toContain("app_devices");
    const kept = migrationFiles().find((f) => f.startsWith("0050"))!;
    const body = (d: string) => d.slice(d.indexOf("begin"), d.lastIndexOf("end")).replace(/\s+/g, " ");
    const theirs = readFileSync(new URL(`../../migrations/${kept}`, import.meta.url), "utf8"), i = theirs.indexOf("function public.api_idempotency_commit");
    expect(body(await commit())).toBe(body(theirs.slice(i, theirs.indexOf("$$;", i))));
    expect((await sql("select to_regclass('public.app_devices') as t, to_regclass('public.device_zones') as z"))[0]).toEqual({ t: null, z: null });
    await applyFile(pg, FILE);
    await save("ada");
    expect(await phones("ada")).toHaveLength(1);
  });
});
