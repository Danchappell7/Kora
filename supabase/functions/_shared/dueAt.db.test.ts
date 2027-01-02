// @vitest-environment node
// "Call Ana, 15:00" rings at 15:00: the real queries on the real database files (only the sending is a stand-in).
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { client } from "./crm/serverTestkit.ts";
import { againNotice, LATE_MS, queueDueAt, ringing } from "./dueAt.ts";
import { dueWords } from "./notifyQueue.ts";
import type { Composed } from "./notifyCompose.ts";
import { drainQueue, rescheduleHeld, supabaseDrainDeps, supabaseQueueStore, type ServiceDb } from "./notifyQueue.ts";
import { dueLeadOf, resolveNotifyPrefs } from "./notifyTiming.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const at = (iso: string) => new Date(iso);

describe("is it the moment?", () => {
  const t = (due_date: string, due_time: string, updated_at: string | null = "2026-06-01T09:00:00Z") => ({ due_date, due_time, updated_at });
  it("at the time, on the clock where they are, summer and winter", () => {
    expect(ringing(t("2026-07-10", "15:00"), "Europe/London", 0, at("2026-07-10T14:00:05Z"))).toEqual({ due: at("2026-07-10T14:00:00Z") });
    expect(ringing(t("2026-07-10", "15:00"), "Europe/London", 0, at("2026-07-10T13:59:59Z"))).toBeNull();
    expect(ringing(t("2026-12-10", "15:00"), "Europe/London", 0, at("2026-12-10T15:00:05Z"))).toEqual({ due: at("2026-12-10T15:00:00Z") });
    expect(ringing(t("2026-07-11", "08:00"), "Asia/Tokyo", 0, at("2026-07-10T23:00:30Z"))).toEqual({ due: at("2026-07-10T23:00:00Z") });
    expect(ringing(t("2026-07-10", "19:30"), "Asia/Kolkata", 0, at("2026-07-10T14:00:30Z"))).toEqual({ due: at("2026-07-10T14:00:00Z") });
  });
  it("a run that's late still rings it, but not for long", () => {
    expect(ringing(t("2026-07-10", "15:00"), "Europe/London", 0, new Date(Date.parse("2026-07-10T14:00:00Z") + LATE_MS - 1000))).not.toBeNull();
    expect(ringing(t("2026-07-10", "15:00"), "Europe/London", 0, new Date(Date.parse("2026-07-10T14:00:00Z") + LATE_MS + 1000))).toBeNull();
  });
  it("before it, when they like it so; at the time itself where it was only written after that", () => {
    const half = at("2026-07-10T13:30:10Z"), three = at("2026-07-10T14:00:10Z");
    expect(ringing(t("2026-07-10", "15:00"), "Europe/London", 30, half)).toEqual({ due: at("2026-07-10T14:00:00Z") });
    expect(ringing(t("2026-07-10", "15:00", "2026-07-10T13:45:00Z"), "Europe/London", 30, half)).toBeNull();
    expect(ringing(t("2026-07-10", "15:00", "2026-07-10T13:45:00Z"), "Europe/London", 30, three)).toEqual({ due: at("2026-07-10T14:00:00Z") });
  });
  it("written after its own time (\"called Ana, 15:00\", at 15:05), or no time at all: silence", () => {
    expect(ringing(t("2026-07-10", "15:00", "2026-07-10T14:05:00Z"), "Europe/London", 0, at("2026-07-10T14:06:00Z"))).toBeNull();
    for (const bad of ["", "25:00", "3pm", "15:00:00"]) expect(ringing(t("2026-07-10", bad), "Europe/London", 0, at("2026-07-10T14:00:05Z"))).toBeNull();
    expect(ringing(t("soon", "15:00"), "Europe/London", 0, at("2026-07-10T14:00:05Z"))).toBeNull();
  });
  it("changed in the very moment it was due (its order, a colleague's edit): it rings all the same", () => {
    expect(ringing(t("2026-07-10", "15:00", "2026-07-10T14:00:01Z"), "Europe/London", 0, at("2026-07-10T14:00:30Z"))).toEqual({ due: at("2026-07-10T14:00:00Z") });
    expect(ringing(t("2026-07-10", "15:00", "2026-07-10T14:03:00Z"), "Europe/London", 0, at("2026-07-10T14:04:00Z"))).toBeNull();
  });
  it("says when it was due by the time it goes, not by when it was written", () => {
    const three = Date.parse("2026-07-10T14:00:00Z"), says = (iso: string) => dueWords("2026-07-10T15:00", three, at(iso));
    expect([says("2026-07-10T13:30:00Z"), says("2026-07-10T14:00:20Z"), says("2026-07-10T14:40:00Z")]).toEqual(["Due at 15:00", "Due now", "Was due at 15:00"]);
  });
  it("how long before: at the time unless they chose otherwise, and never when it's off", () => {
    expect([null, {}, { due_at: 0 }, { due_at: 10 }, { due_at: "30" }, { due_at: 60 }, { due_at: 7 }, { due_at: true }, { due_at: false }, { due_at: "false" }].map(dueLeadOf)).toEqual([0, 0, 0, 10, 30, 60, 0, 0, null, null]);
  });
});

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", (f: string) => f.slice(0, 4) <= "0050" || /^006[125]/.test(f)], ["with every update in it", () => true]] as [string, (f: string) => boolean][])("a task's own time, %s", (_name, take) => {
  let pg: Pg, db: ServiceDb, ws = "", ada = "", tom = "";
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  // (a date comes from the real server as "2026-12-31", not as a moment)
  const dates = { parsers: { 1082: (v: string) => v } };
  /** the clock of a zone right now, on the minute */
  const clock = (zone: string, plusMinutes = 0) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(Date.now() + plusMinutes * 60_000)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
  const task = async (title: string, o: { zone?: string; plus?: number; of?: string; team?: boolean; project?: string } = {}) => {
    const c = clock(o.zone ?? "UTC", o.plus ?? 0), who = o.of ?? ada;
    const id = (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, status, priority, project_id, due_date, due_time) values ($1::uuid, $2, $3::uuid, $4, 'todo', 'medium', $5, $6::date, $7) returning id::text as id", who, title, o.team ? ws : null, who, o.project ?? "", c.date, c.time))[0].id as string;
    await pg.exec(`begin; set local session_replication_role = replica; update public.tasks set updated_at = now() - interval '1 day' where id = '${id}'; commit;`);
    return id;
  };
  const prefs = (id: string, p: unknown) => sql("update public.profiles set notify_prefs = $2::jsonb where id = $1", id, JSON.stringify(p));
  const queue = () => queueDueAt(db, supabaseQueueStore(db), new Date());
  const drain = async (now?: Date) => {
    const out: { to: string; channel: string; msg: Composed }[] = [];
    const report = await drainQueue({ ...supabaseDrainDeps(db, { senders: null, appUrl: "" }), send: async (to, channel, msg) => { out.push({ to, channel, msg }); return "sent"; }, ...(now ? { now: () => now } : {}) });
    return { out, report };
  };

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take));
    db = client({ ...pg, query: pg.query.bind(pg), transaction: (f: Any) => pg.transaction((t: Any) => f({ query: (q: string, p?: unknown[]) => t.query(q, p, dates) })) } as Any, null) as unknown as ServiceDb;
    ada = await makeUser(pg, "ada@people.example", "Ada"); tom = await makeUser(pg, "tom@people.example", "Tom");
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", ada))[0].id;
    for (const [n, role] of [[ada, "owner"], [tom, "member"]]) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, n);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, 'x', $4, 'active')", ws, n, `${role}@people.example`, role);
    }
  }, 120_000);
  beforeEach(async () => {
    await sql("delete from public.notify_queue"); await sql("delete from public.tasks"); await sql("delete from public.device_zones"); await sql("update public.profiles set approved = true, suspended = false");
    await prefs(ada, { timezone: "UTC" }); await prefs(tom, { timezone: "UTC" });
  });
  afterAll(async () => { await pg?.close(); });

  it("rings once, however often the job looks, with what a phone's buttons need", async () => {
    const id = await task("Call Ana"); await task("Later", { plus: 120 }); await task("This morning", { plus: -30 });
    expect(await queue()).toEqual({ queued: 1 }); expect(await queue()).toEqual({ queued: 0 });
    const { out } = await drain();
    expect(out).toEqual([{ to: ada, channel: "push", msg: { ttl: 3600, push: { title: "Call Ana", body: "Due now", url: `/?task=${id}`, tag: `due:${id}`, kind: "due", task: id, buttons: "due" } } }]);
    expect(await queue()).toEqual({ queued: 0 }); expect((await drain()).out).toEqual([]);
  });
  it("on the clock of the zone they chose, else their device's, else London's", async () => {
    await sql("insert into public.device_zones (user_id, zone) values ($1, 'Asia/Tokyo'), ($2, 'Asia/Tokyo')", ada, tom);
    await prefs(ada, { timezone: "America/New_York" }); await prefs(tom, {});
    await task("New York", { zone: "America/New_York" }); await task("not Tokyo", { zone: "Asia/Tokyo" }); await task("Tokyo", { zone: "Asia/Tokyo", of: tom });
    expect(await queue()).toEqual({ queued: 2 });
    expect((await drain()).out.map((x) => x.msg.push!.title).sort()).toEqual(["New York", "Tokyo"]);
    await sql("delete from public.device_zones"); await sql("delete from public.tasks");
    await task("London", { zone: "Europe/London", of: tom });
    expect(await queue()).toEqual({ queued: 1 });
  });
  it("half an hour before, when they like it so", async () => {
    await prefs(ada, { timezone: "UTC", due_at: 30 });
    const { time } = clock("UTC", 30); await task("Send the brief", { plus: 30 });
    expect(await queue()).toEqual({ queued: 1 });
    expect((await drain()).out[0].msg.push!.body).toBe(`Due at ${time}`);
  });
  it("not for somebody who switched it off, is suspended, or has left; nor for what's done or put away", async () => {
    const project = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id, archived_at) values ($1, $2, 'Old', $2, now()) returning id::text as id", ws, ada))[0].id as string;
    await task("in a project that was put away", { team: true, project });
    const done = await task("done"); await sql("update public.tasks set status = 'done' where id = $1", done);
    const away = await task("put away"); await sql("update public.tasks set archived_at = now() where id = $1", away);
    expect(await queue()).toEqual({ queued: 0 });
    for (const off of [{ due_at: false }, { due_push: false }]) { await prefs(ada, { timezone: "UTC", ...off }); await task("hers"); expect(await queue()).toEqual({ queued: 0 }); }
    await task("his", { of: tom }); await sql("update public.profiles set suspended = true where id = $1", tom);
    expect(await queue()).toEqual({ queued: 0 });
    await sql("update public.profiles set suspended = false where id = $1", tom); await sql("delete from public.tasks");
    await task("the team's", { of: tom, team: true }); await sql("update public.workspace_members set status = 'removed' where user_id = $1 and workspace_id = $2", tom, ws).catch(() => sql("delete from public.workspace_members where user_id = $1 and workspace_id = $2", tom, ws));
    await queue(); expect((await drain()).out).toEqual([]);
  });
  it("done, moved or given to somebody else in the last moment: it doesn't go", async () => {
    for (const change of ["status = 'done'", "due_time = '23:59'", "due_date = due_date + 1", `assignee_id = '${tom}'`, "archived_at = now()"]) {
      const id = await task("Call Ana");
      expect(await queue()).toEqual({ queued: 1 });
      await sql(`update public.tasks set ${change} where id = $1`, id);
      const { out, report } = await drain();
      expect([change, out, report.dropped]).toEqual([change, [], 1]);
      await sql("delete from public.tasks"); await sql("delete from public.notify_queue");
    }
  });
  it("reaches somebody on the daily digest too; quiet hours keep it back, and an hour later it's no use to anybody", async () => {
    await prefs(ada, { timezone: "UTC", delivery: "digest" }); await task("Call Ana");
    await queue(); expect((await drain()).out).toHaveLength(1);
    await sql("delete from public.tasks"); await sql("delete from public.notify_queue");
    const from = clock("UTC", -60).time, to = clock("UTC", 300).time, soon = clock("UTC", 40).time;
    await prefs(ada, { timezone: "UTC", quiet_hours: { start: from, end: to } }); await task("Call Ana");
    await queue(); expect((await drain()).report).toMatchObject({ messages: 0, dropped: 1, held: 0 });
    await sql("delete from public.tasks"); await sql("delete from public.notify_queue");
    await prefs(ada, { timezone: "UTC", quiet_hours: { start: from, end: soon } }); await task("Call Ana");
    await queue(); expect((await drain()).report).toMatchObject({ messages: 0, dropped: 0, held: 1 });
  });
  it("an hour before, in quiet hours that end after its time: it comes when they end, and says that it was due", async () => {
    await prefs(ada, { timezone: "UTC", due_at: 60, quiet_hours: { start: clock("UTC", -60).time, end: clock("UTC", 80).time } });
    const { time } = clock("UTC", 60); await task("Call Ana", { plus: 60 });
    await queue(); expect((await drain()).report).toMatchObject({ messages: 0, dropped: 0, held: 1 });
    expect(Date.parse((await sql("select deliver_after::text as d from public.notify_queue"))[0].d) - Date.now()).toBeGreaterThan(75 * 60_000);
    await sql("update public.notify_queue set deliver_after = now() - interval '1 second'");   // (81 minutes later)
    const { out } = await drain(new Date(Date.now() + 81 * 60_000));
    expect(out.map((x) => x.msg.push!.body)).toEqual([`Was due at ${time}`]);
  });
  it("quiet hours run on the clock it rings by, also for somebody who never chose one", async () => {
    await sql("insert into public.device_zones (user_id, zone) values ($1, 'America/New_York')", ada);
    const quiet = (zone: string) => prefs(ada, { quiet_hours: { start: clock(zone, -60).time, end: clock(zone, 300).time } });
    await quiet("Europe/London"); await task("quiet in London only", { zone: "America/New_York" });
    await queue(); expect((await drain()).out).toHaveLength(1);
    await sql("delete from public.tasks"); await sql("delete from public.notify_queue");
    await quiet("America/New_York"); await task("quiet where they are", { zone: "America/New_York" });
    await queue(); expect((await drain()).report).toMatchObject({ messages: 0, dropped: 1 });
  });
  it("\"In 1 Hour\": once, in an hour, whatever else changes, and only if it's still to do", async () => {
    const id = await task("Call Ana", { plus: -30 }), store = supabaseQueueStore(db), now = new Date();
    const again = againNotice(ada, { id, title: "Call Ana" }, `/?task=${id}`, now);
    expect(again.at.getTime() - now.getTime()).toBe(3_600_000);
    expect((await store.enqueue(again.notice, again.at, { now })).status).toBe("queued"); expect((await store.enqueue(again.notice, again.at, { now })).status).toBe("duplicate");
    // (changing one's settings brings forward what quiet hours held back: not this)
    expect(await rescheduleHeld(db, ada, resolveNotifyPrefs({}), now)).toBe(0);
    expect((await drain()).out).toEqual([]);
    const anHourOn = () => sql("update public.notify_queue set deliver_after = now() - interval '5 seconds', created_at = now() - interval '61 minutes' where sent_at is null");
    await sql("update public.tasks set due_time = '09:00' where id = $1", id); await anHourOn();
    expect((await drain()).out.map((x) => x.msg.push)).toMatchObject([{ title: "Call Ana", body: "Still to do", task: id, buttons: "due" }]);
    const next = againNotice(ada, { id, title: "Call Ana" }, `/?task=${id}`, new Date(now.getTime() + 120_000));
    await store.enqueue(next.notice, next.at, { now }); await anHourOn(); await sql("update public.tasks set status = 'done' where id = $1", id);
    expect((await drain()).out).toEqual([]);
  });
  it("one of the CRM's tasks opens there", async () => {
    // (0062 keeps them in a project of the workspace's own)
    const project = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'CRM tasks', $2) returning id::text as id", ws, ada))[0].id as string;
    await sql("insert into public.crm_settings (workspace_id, tasks_project_id) values ($1, $2) on conflict (workspace_id) do update set tasks_project_id = excluded.tasks_project_id", ws, project);
    const id = await task("Ring the studio", { team: true, project });
    await queue(); const { out } = await drain();
    expect(out[0].msg.push!.url).toBe(`/crm/tasks/${id}?ws=${ws}`);
    // the team's CRM is closed (0069): the task is still theirs, and opens in Kanbo. Opened again, it opens there again
    if (!(await sql("select to_regclass('public.paid_crm') is not null as ok"))[0].ok) return;
    const again = async () => { await sql("delete from public.notify_queue"); await queue(); return (await drain()).out.map((x) => x.msg.push!.url); };
    await sql("update public.paid_crm set paid = true, since = now()");
    try {
      await sql("insert into public.paid_crm_teams (workspace_id, state, closed_at) values ($1, 'off', now())", ws); expect(await again()).toEqual([`/?task=${id}`]);
      await sql("update public.paid_crm_teams set state = 'on', closed_at = null"); expect(await again()).toEqual([`/crm/tasks/${id}?ws=${ws}`]);
    } finally { await sql("update public.paid_crm set paid = false, since = null"); await sql("delete from public.paid_crm_teams"); }
  });
  it("before 0065 it does nothing", async () => {
    await task("Call Ana"); await pg.exec("alter table public.device_zones rename to device_zones_away");
    try { expect(await queue()).toEqual({ queued: 0, off: true }); } finally { await pg.exec("alter table public.device_zones_away rename to device_zones"); }
  });
});
