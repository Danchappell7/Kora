// @vitest-environment node
// The phone's own door, on the real database files: what its key can do, as whom, and what it can't.
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, freshDatabase, makeUser, migrationFiles, pglitePath, signIn, type Pg } from "../../tests/pglite/harness.ts";
import { userDb } from "./api/crmTestkit.ts";
import { handleDeviceRequest, type DeviceDeps } from "./device.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const APP = "https://www.kanbo.test", day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", (f: string) => f.slice(0, 4) <= "0050" || /^006[125]/.test(f)], ["with every update in it", () => true]] as [string, (f: string) => boolean][])("a phone's key, %s", (_name, take) => {
  let pg: Pg, ws = "", project = "", d: DeviceDeps;
  const who = {} as Record<"ada" | "tom" | "sana", string>, keys = {} as Record<"ada" | "tom" | "sana", string>, session = {} as Record<"ada" | "tom" | "sana", string>;
  const tell = vi.fn(), remind = vi.fn(async () => true), log = vi.fn();
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  let n = 0;
  const call = async (by: keyof typeof who | null, method: string, path: string, body?: unknown, o: { key?: string; once?: string | null } = {}) => {
    const key = o.key ?? (by ? keys[by] : ""), once = o.once === undefined ? `press-${++n}-0000` : o.once;
    const r = await handleDeviceRequest(new Request(`https://x.test/functions/v1/device${path}`, {
      method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(once && method === "POST" ? { "Idempotency-Key": once } : {}) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }), d);
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null, headers: r.headers };
  };
  const task = async (by: keyof typeof who, title: string, o: { team?: boolean; due?: string | null; time?: string; status?: string; of?: keyof typeof who } = {}) =>
    (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, status, priority, project_id, due_date, due_time) values ($1::uuid, $2, $3::uuid, $4, $5, 'medium', $6, $7::date, $8) returning id::text as id",
      who[by], title, o.team ? ws : null, who[o.of ?? by], o.status ?? "todo", o.team ? project : "", o.due === undefined ? day(0) : o.due, o.time ?? null))[0].id as string;
  const row = async (id: string) => (await sql("select title, status, due_date::text as due, due_time as time, assignee_id as of, description, workspace_id::text as ws from public.tasks where id = $1", id))[0];

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take));
    for (const p of ["ada", "tom", "sana"] as const) who[p] = await makeUser(pg, `${p}@people.example`, p);
    await sql("update public.profiles set approved = true, notify_prefs = '{\"timezone\":\"UTC\"}'::jsonb");
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", who.ada))[0].id;
    for (const [p, role] of [["ada", "owner"], ["tom", "member"]] as const) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who[p]);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", ws, who[p], `${p}@people.example`, p, role);
    }
    project = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'Shop refit', $2) returning id::text as id", ws, who.ada))[0].id;
    const base = userDb(pg);
    d = { db: base, service: base.service, appUrl: APP, apiBase: "https://api.test/v1", rate: { max: 100_000 }, tell, decided: vi.fn(), remind, log };
  }, 120_000);
  beforeEach(async () => {
    vi.clearAllMocks(); remind.mockResolvedValue(true);
    await sql("delete from public.tasks"); await sql("delete from auth.sessions"); await sql("delete from public.rate_limits"); await sql("update public.profiles set suspended = false");
    for (const [i, p] of (["ada", "tom", "sana"] as const).entries()) {
      session[p] = await signIn(pg, who[p]);
      const id = (await asSession<Any>(pg, who[p], session[p], "select public.save_app_device($1, 'ios')::text as id", [`00000000-0000-4000-8000-00000000000${i}`]))[0].id;
      keys[p] = (await asSession<Any>(pg, who[p], session[p], "select public.app_device_key($1) as k", [id]))[0].k;
    }
  });
  afterAll(async () => { await pg?.close(); });

  it("today and tomorrow for the widget: theirs only, in order, with their project and the way there", async () => {
    const late = await task("ada", "Send the invoice", { due: day(-2) }), team = await task("ada", "Order the sign", { team: true, time: "15:00" }), next = await task("ada", "Call Ana", { due: day(1), time: "09:00" });
    await task("ada", "Later that day", { due: day(1) }); await task("tom", "Tom's own"); await task("ada", "Tom's", { team: true, of: "tom" }); await task("ada", "Done", { status: "done" }); await task("ada", "Next week", { due: day(7) });
    const r = await call("ada", "GET", "/today?timezone=UTC");
    expect(r.status).toBe(200); expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.body).toMatchObject({ v: 1, tz: "UTC", unread: 0, days: [{ date: day(0), left: 2, overdue: 1 }, { date: day(1), left: 2, overdue: 0 }] });
    expect(r.body.days[0].items).toEqual([
      { id: late, title: "Send the invoice", time: null, overdue: true, done: false, place: null, path: `/?task=${late}` },
      { id: team, title: "Order the sign", time: "15:00", overdue: false, done: false, place: "Shop refit", path: `/?task=${team}` },
    ]);
    expect(r.body.days[1].items.map((x: Any) => x.title)).toEqual(["Call Ana", "Later that day"]); expect(r.body.days[1].items[0].id).toBe(next);
    const only = async (place: string) => { const b = (await call("ada", "GET", `/today?timezone=UTC&place=${place}`)).body.days; return [b[0].left, b[0].items.map((x: Any) => x.title), b[1].left]; };
    expect(await only("personal")).toEqual([1, ["Send the invoice"], 2]); expect(await only(ws)).toEqual([1, ["Order the sign"], 0]);
  });
  it("only their own, however much the team has waiting: nothing of theirs is crowded out, and the count is right", async () => {
    for (let i = 0; i < 12; i++) await task("ada", `Team ${i}`, { due: day(-3), team: true });
    await sql("update public.tasks set priority = 'urgent'"); await task("ada", "Renew the passport", { due: day(-1) });
    const [d0] = (await call("ada", "GET", "/today?timezone=UTC&place=personal")).body.days;
    expect([d0.left, d0.overdue, d0.items.map((x: Any) => x.title)]).toEqual([1, 1, ["Renew the passport"]]);
    expect((await call("ada", "GET", "/today?timezone=UTC")).body.days[0]).toMatchObject({ left: 13, overdue: 13 });
  });
  it("adds a task from a sentence: theirs, on the day it says; or a page that was shared, with its address", async () => {
    const a = await call("ada", "POST", "/task", { text: "Call Ana tomorrow 3pm", timezone: "UTC" });
    expect(a.status).toBe(201); expect(a.body).toMatchObject({ title: "Call Ana", date: day(1), time: "15:00" }); expect(a.body.said.join()).toMatch(/tomorrow/);
    expect(await row(a.body.id)).toMatchObject({ title: "Call Ana", due: day(1), time: "15:00", of: who.ada, ws: null });
    const b = await call("ada", "POST", "/task", { title: "Shop lamps", note: "The brass one", link: "https://lamps.example/brass", date: day(3), timezone: "UTC" });
    expect(await row(b.body.id)).toMatchObject({ title: "Shop lamps", due: day(3), description: "The brass one\n\nhttps://lamps.example/brass" });
    const c = await call("tom", "POST", "/task", { text: "Measure the door #shop", timezone: "UTC" });    // (the project's owner has what nobody was named for, as in Kanbo)
    expect(await row(c.body.id)).toMatchObject({ title: "Measure the door", of: who.ada, ws }); expect(tell.mock.calls).toEqual([[who.tom, "assigned", c.body.id]]);
  });
  it("a project that isn't there, or that they can't see: the task is added all the same, without it, and it says so", async () => {
    for (const [by, projectId] of [["sana", project], ["ada", "00000000-0000-4000-8000-0000000000ff"]] as const) {
      const r = await call(by, "POST", "/task", { title: "Order the sign", projectId });
      expect(r.status).toBe(201); expect(r.body.instead).toBe("That project isn't there any more, so the task is in Personal.");
      expect(await row(r.body.id)).toMatchObject({ title: "Order the sign", ws: null, of: who[by] });
    }
  });
  it("\"tomorrow\" is the day after it was typed, not after it got through", async () => {
    const typed = new Date(Date.now() - 86_400_000);
    const a = await call("ada", "POST", "/task", { text: "Call Ana tomorrow", timezone: "UTC", at: typed.toISOString() });
    expect(a.body.date).toBe(day(0));
    for (const at of [new Date(Date.now() + 3 * 86_400_000).toISOString(), "2020-01-01T00:00:00Z", "yesterday"]) expect((await call("ada", "POST", "/task", { text: "Call Ana tomorrow", timezone: "UTC", at })).body.date).toBe(day(1));
  });
  it("pressed twice, or sent again because no answer came: one task", async () => {
    const [a, b] = [await call("ada", "POST", "/task", { title: "Order the sign" }, { once: "the-same-press" }), await call("ada", "POST", "/task", { title: "Order the sign" }, { once: "the-same-press" })];
    expect(b.status).toBe(201); expect(b.body.id).toBe(a.body.id); expect((await sql("select count(*)::int as n from public.tasks"))[0].n).toBe(1);
    expect((await call("ada", "POST", "/task", { title: "x" }, { once: null })).status).toBe(400);
    // the answer was lost, and before it's sent again the project has another owner: it's in, once, and says so
    const shared = { title: "Paint the door", projectId: project }, first = await call("ada", "POST", "/task", shared, { once: "a-lost-answer" });
    await sql("update public.projects set owner_id = $1 where id = $2", who.tom, project);
    const again = await call("ada", "POST", "/task", shared, { once: "a-lost-answer" });
    await sql("update public.projects set owner_id = $1 where id = $2", who.ada, project);
    expect([first.status, again.status, again.body.id, again.body.title]).toEqual([201, 201, first.body.id, "Paint the door"]);
    expect((await sql("select count(*)::int as n from public.tasks where title = 'Paint the door'"))[0].n).toBe(1);
  });
  describe("asked again under the same number, however late", () => {
    const many = async () => (await sql("select count(*)::int as n from public.tasks"))[0].n, wish = () => crypto.randomUUID().toUpperCase();   // (as an iPhone writes them)
    /** The day is over: the answers that were kept are forgotten, as 0046 does it. */
    const forgotten = () => sql("update public.api_idempotency set created_at = now() - interval '25 hours'");
    const ask = (by: "ada" | "tom" | "sana", body: unknown, once: string) => call(by, "POST", "/task", body, { once });
    const signInAgain = async (p: "ada" | "tom") => {
      const s = await signIn(pg, who[p]), id = (await asSession<Any>(pg, who[p], s, "select public.save_app_device($1, 'ios')::text as id", ["00000000-0000-4000-8000-0000000000aa"]))[0].id;
      keys[p] = (await asSession<Any>(pg, who[p], s, "select public.app_device_key($1) as k", [id]))[0].k;
    };
    it("days later, and after signing out and in again: the task that's there, as it is now, and nobody is told twice", async () => {
      const once = wish(), body = { title: "Order the sign", projectId: project, date: day(1) }, first = await ask("tom", body, once); expect([first.status, tell.mock.calls.length]).toEqual([201, 1]);
      await sql("update public.tasks set title = 'Order the brass sign'"); await forgotten();
      const late = await ask("tom", body, once.toLowerCase());
      expect(late).toMatchObject({ status: 201, body: { id: first.body.id, title: "Order the brass sign", date: day(1), path: `/?task=${first.body.id}` } });
      await signInAgain("tom"); expect((await ask("tom", body, once)).body.id).toBe(first.body.id);
      expect([await many(), tell.mock.calls.length]).toEqual([1, 1]);
    });
    it("the project it was for has gone, or the words mean something else by now: still that task", async () => {
      const other = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'Window display', $2) returning id::text as id", ws, who.ada))[0].id;
      const once = wish(), body = { text: "Measure the door #window", timezone: "UTC" }, first = await ask("ada", body, once); expect((await row(first.body.id)).ws).toBe(ws);
      await sql("update public.tasks set project_id = $1", project); await sql("delete from public.projects where id = $1", other); await forgotten();
      expect((await ask("ada", body, once)).body.id).toBe(first.body.id); expect(await many()).toBe(1);
    });
    it("in the bin, deleted for good, or not theirs to see any more: gone, and never made again", async () => {
      const gone = { status: 404, body: { error: "gone", message: "That task isn't there any more." } };
      const once = wish(), first = await ask("ada", { title: "Call the printer" }, once); await sql("delete from public.tasks");
      expect(await ask("ada", { title: "Call the printer" }, once)).toMatchObject(gone); await forgotten(); expect(await ask("ada", { title: "Call the printer" }, once)).toMatchObject(gone);
      await sql("delete from public.trash where item_id = $1", first.body.id); expect(await ask("ada", { title: "Call the printer" }, once)).toMatchObject(gone); expect(await many()).toBe(0);
      const team = wish(); expect((await ask("tom", { title: "Order the sign", projectId: project }, team)).status).toBe(201); await forgotten();
      await sql("update public.workspace_members set status = 'removed' where user_id = $1", who.tom).catch(() => sql("delete from public.workspace_members where user_id = $1", who.tom));
      const shut = await ask("tom", { title: "Order the sign", projectId: project }, team);
      await sql("delete from public.workspace_members where user_id = $1", who.tom); await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, 'tom@people.example', 'tom', 'member', 'active')", ws, who.tom);
      expect(shut).toMatchObject(gone); expect(await many()).toBe(1);
    });
    it("two that ask at the same moment, one with the key from before a new sign-in: one task", async () => {
      const once = wish(), was = keys.ada; await signInAgain("ada");
      const both = await Promise.all([was, keys.ada].map((key) => call(null, "POST", "/task", { title: "Call the printer" }, { key, once })));
      expect(await many()).toBe(1); expect(both.some((r) => r.status === 201)).toBe(true); for (const r of both) expect([201, 503]).toContain(r.status);   // (503: asked again later, and found)
      const [a, b] = [await ask("ada", { title: "Call the printer" }, once), await call(null, "POST", "/task", { title: "Call the printer" }, { key: was, once })]; expect([a.status, b.body.id]).toEqual([201, a.body.id]);
    });
    it("it was refused the last time: asked again with the same number, it's added once it can be", async () => {
      const once = wish(); expect((await ask("tom", { text: "Order the sign", note: "x".repeat(20_001) }, once)).status).toBe(413);
      const r = await ask("tom", { text: "Order the sign tomorrow 3pm", timezone: "UTC" }, once);
      expect(r.status).toBe(201); expect((await row(r.body.id)).title).toBe("Order the sign"); expect(await many()).toBe(1);
    });
    it("a number says nothing about anybody else's tasks: one that's theirs, or in their bin, is answered like one nobody ever had", async () => {
      const hers = await task("ada", "Ada's own"), binned = await task("ada", "Ada's old one"); await sql("delete from public.tasks where id = $1", binned);
      const answers = await Promise.all([hers, binned, crypto.randomUUID()].map((once) => ask("sana", { title: "Mine" }, once)));
      expect(answers.map((a) => [a.status, a.body.title])).toEqual(Array(3).fill([201, "Mine"])); for (const a of answers) expect([hers, binned]).not.toContain(a.body.id);
      const same = wish(), [a, b] = [await ask("ada", { title: "Ada's" }, same), await ask("tom", { title: "Tom's" }, same)]; expect([a.status, b.status, a.body.id === b.body.id]).toEqual([201, 201, false]);
    });
    it("nothing that's sent can name a task's id: not here, and not through the API", async () => {
      const id = crypto.randomUUID(), r = await ask("ada", { title: "Call the printer", id, task: id }, wish()); expect(r.status).toBe(201); expect(r.body.id).not.toBe(id);
      const { handleApiRequest } = await import("./api/pipeline.ts"), [{ key_id }] = await sql("select key_id::text as key_id from public.verify_device_key($1)", keys.ada);
      const api = async (body: unknown) => { const a = await handleApiRequest(new Request("https://api.test/v1/tasks", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) }),
        { ...d, verify: async () => null, principal: { keyId: key_id, userId: who.ada, workspaceId: null, access: "write" } }); return a.status; };
      expect([await api({ title: "Order the sign" }), await api({ title: "Order the sign", id })]).toEqual([201, 422]); expect(await row(id)).toBeUndefined();
    });
    it("a number that isn't a uuid: just the same", async () => {
      const first = await ask("ada", { title: "Call the printer" }, "not-a-uuid-at-all"); await forgotten();
      const later = await ask("ada", { title: "Call the printer" }, "not-a-uuid-at-all"); expect([later.status, later.body.id]).toEqual([201, first.body.id]); expect(await many()).toBe(1);
    });
  });
  /** As if the database, or the API's own limit, failed on whatever `what` matches. */
  const trouble = async <T>(what: RegExp, no: () => unknown, run: () => Promise<T>): Promise<T> => {
    const was = d, real = d.db; d = { ...d, db: { withUser: (scope, fn) => real.withUser(scope, (tx) => fn({ ...tx, query: async (q: string, p?: unknown[]) => { if (what.test(q)) throw no(); return await tx.query(q, p); } } as Any)) } };
    try { return await run(); } finally { d = was; }
  };
  it("a moment's trouble is never a no: it's asked again, and then it's in, with all that the words say", async () => {
    const slow = () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }), body = { text: "Call the printer tomorrow @tom #shop", timezone: "UTC" };
    for (const what of [/from public\.projects/, /workspace_members/, /insert into public\.tasks/]) expect([String(what), (await trouble(what, slow, () => call("ada", "POST", "/task", body, { once: "in-trouble" }))).status]).toEqual([String(what), 503]);
    expect((await sql("select count(*)::int as n from public.tasks"))[0].n).toBe(0);
    // (the key's own limit, reached on the way: the same)
    const was = d; d = { ...d, rate: { max: 1 } }; const full = await call("ada", "POST", "/task", body, { once: "in-trouble" }); d = was; expect([full.status, full.body.error]).toEqual([503, "slow_down"]);
    await sql("delete from public.rate_limits"); const r = await call("ada", "POST", "/task", body, { once: "in-trouble" }); expect(r).toMatchObject({ status: 201, body: { title: "Call the printer", date: day(1) } }); expect(await row(r.body.id)).toMatchObject({ of: who.tom, ws });
  });
  it("words aren't refused: nothing left for a title, and they're the title as they were typed, with what was read in them", async () => {
    const note = "Ring Ada about the printer, door code 4411", a = await call("ada", "POST", "/task", { text: "Tomorrow 10am", note, timezone: "UTC" });
    expect(a).toMatchObject({ status: 201, body: { title: "Tomorrow 10am", date: day(1), time: "10:00" } }); expect(await row(a.body.id)).toMatchObject({ title: "Tomorrow 10am", description: note, of: who.ada });
    for (const text of ["#shop", "!high", "@ada", "~99999999h", "Order the sign ~99999999h"]) expect([text, await call("ada", "POST", "/task", { text, timezone: "UTC" })]).toMatchObject([text, { status: 201, body: { title: text } }]);
    const at = await call("ada", "POST", "/task", { text: "@tom", projectId: project, timezone: "UTC" }); expect(at.body.title).toBe("@tom"); expect(await row(at.body.id)).toMatchObject({ of: who.tom });
  });
  it("a long one: its title ends at a word, and all of it stands in the notes, before what was written there", async () => {
    const all = "Ring the printer about the letters for the shop window and ask what the brass ones cost. ".repeat(40).trim(), r = await call("ada", "POST", "/task", { text: all, note: "Door code 4411", date: day(2), timezone: "UTC" }), is = await row(r.body.id);
    expect(r.status).toBe(201); expect(is.title.length).toBeLessThanOrEqual(500); expect(is.title.length).toBeGreaterThan(480); expect(all.startsWith(`${is.title.slice(0, -1)} `)).toBe(true); expect(is.title.endsWith("…")).toBe(true); expect(is).toMatchObject({ description: `${all}\n\nDoor code 4411`, due: day(2) });
    // (a page with a very long name; and no spaces at all, where the cut could fall inside a letter of two halves)
    const page = await call("ada", "POST", "/task", { title: all, link: "https://signs.example/prices" }); expect((await row(page.body.id)).description).toBe(`${all}\n\nhttps://signs.example/prices`);
    const one = await row((await call("ada", "POST", "/task", { text: "a" + "\u{1F511}".repeat(400), timezone: "UTC" })).body.id); expect(one.title).toBe(`a${"\u{1F511}".repeat(249)}…`); expect(one.description).toHaveLength(801);
    // more than Kanbo has room for isn't cut in silence: that's a no, and the phone keeps it
    expect((await call("ada", "POST", "/task", { title: "Order the sign", note: "x".repeat(20_001) }))).toMatchObject({ status: 413, body: { message: "That's too long for one task." } });
  });
  it("nothing to do in it: says so", async () => {
    for (const body of [{}, { text: "   " }, { title: "", note: "Ring Ada" }]) { const r = await call("ada", "POST", "/task", body); expect([r.status, r.body.error]).toEqual([422, "empty"]); }
    expect((await call("ada", "POST", "/task", "not json")).status).toBe(400); expect((await call("ada", "POST", "/task", JSON.stringify({ title: "x".repeat(70_000) }))).status).toBe(413);
    expect((await sql("select count(*)::int as n from public.tasks"))[0].n).toBe(0);
  });
  it("done, and back to what it was; one that waits for another stays, and says for which", async () => {
    const id = await task("ada", "Send the invoice", { status: "progress" });
    const done = await call("ada", "POST", `/task/${id}/done`);
    expect(done).toMatchObject({ status: 200, body: { id, title: "Send the invoice", was: "progress" } }); expect((await row(id)).status).toBe("done");
    expect((await call("ada", "POST", `/task/${id}/done`)).status).toBe(200);
    expect((await call("ada", "POST", `/task/${id}/reopen`, { was: done.body.was })).status).toBe(200); expect((await row(id)).status).toBe("progress");
    await call("ada", "POST", `/task/${id}/done`); await call("ada", "POST", `/task/${id}/reopen`, { was: "done" }); expect((await row(id)).status).toBe("todo");
    const first = await task("ada", "Get the address"); await sql("insert into public.task_dependencies (task_id, depends_on) values ($1, $2)", id, first);
    const no = await call("ada", "POST", `/task/${id}/done`);
    expect(no).toMatchObject({ status: 409, body: { error: "blocked", message: "It's waiting for “Get the address”. Open Kanbo to finish it anyway." } }); expect((await row(id)).status).toBe("todo");
  });
  it("moves it to another day and leaves its time; a date that isn't one is refused", async () => {
    const id = await task("ada", "Send the invoice", { time: "15:00" });
    expect((await call("ada", "POST", `/task/${id}/move`, { date: day(1) })).body).toEqual({ id, title: "Send the invoice", date: day(1), time: "15:00" });
    for (const date of [undefined, "tomorrow", "2026-02-31", 5]) expect((await call("ada", "POST", `/task/${id}/move`, { date })).status).toBe(400);
    expect(await row(id)).toMatchObject({ due: day(1), time: "15:00" });
  });
  it("\"In 1 Hour\" is kept for them; not for one that's done, and a queue that can't take it isn't a yes", async () => {
    const id = await task("ada", "Send the invoice");
    expect((await call("ada", "POST", `/task/${id}/again`)).body).toMatchObject({ id, done: false });
    expect(remind.mock.calls).toMatchObject([[who.ada, { id, title: "Send the invoice", workspaceId: null }, expect.any(Date)]]);
    remind.mockResolvedValue(false); expect((await call("ada", "POST", `/task/${id}/again`)).status).toBe(503);
    remind.mockClear(); await sql("update public.tasks set status = 'done' where id = $1", id);
    expect((await call("ada", "POST", `/task/${id}/again`)).body).toMatchObject({ done: true }); expect(remind).not.toHaveBeenCalled();
  });
  it("a reply is a comment under theirs, and the people it concerns are told", async () => {
    const id = await task("ada", "Order the sign", { team: true });
    const asked = (await sql("insert into public.comments (task_id, user_id, body) values ($1, $2, 'Which size?') returning id::text as id", id, who.tom))[0].id;
    const r = await call("ada", "POST", `/task/${id}/reply`, { body: "The large one", to: asked });
    expect(r.status).toBe(201);
    expect(await sql("select body, user_id::text as by, parent_id::text as under from public.comments where id = $1", r.body.id)).toEqual([{ body: "The large one", by: who.ada, under: asked }]);
    expect(tell.mock.calls).toEqual([[who.ada, "comment", id]]); tell.mockClear();
    await call("ada", "POST", `/task/${id}/reply`, { body: "@tom the large one" }); expect(tell.mock.calls.map((c) => c[1])).toEqual(["mention", "comment"]);
    await sql("delete from public.comments where id = $1", asked);
    const gone = await call("ada", "POST", `/task/${id}/reply`, { body: "Still the large one", to: asked }); expect(gone.status).toBe(201);
    expect((await sql("select parent_id from public.comments where id = $1", gone.body.id))[0].parent_id).toBeNull();
    expect((await call("ada", "POST", `/task/${id}/reply`, { body: " " })).status).toBe(422);
  });
  it("a reply that's longer than a comment can be is refused in words, never cut: the phone keeps it", async () => {
    const id = await task("ada", "Order the sign", { team: true }), most = "x".repeat(10_000), all = async () => (await sql("select length(body) as n from public.comments where task_id = $1", id)).map((c) => Number(c.n));
    const no = { status: 413, body: { error: "too_long", message: "That's too long for a comment: Kanbo takes 10,000 characters." } };
    expect(await call("ada", "POST", `/task/${id}/reply`, { body: `${most}y` })).toMatchObject(no); expect(await all()).toEqual([]);
    // (more than Kanbo reads at all: about a reply as well, not about a task)
    expect(await call("ada", "POST", `/task/${id}/reply`, { body: "x".repeat(70_000) })).toMatchObject(no); expect(tell).not.toHaveBeenCalled();
    expect((await call("ada", "POST", `/task/${id}/reply`, { body: `  ${most}\n` })).status).toBe(201); expect(await all()).toEqual([10_000]);
  });
  it("what lands with other people has its limit", async () => {
    const id = await task("ada", "Order the sign", { team: true }); let last = 0;
    for (let i = 0; i < 21; i++) last = (await call("ada", "POST", `/task/${id}/reply`, { body: `No ${i}` })).status;
    expect(last).toBe(429);
  });
  it("only as its person: somebody else's task isn't there, whatever is asked of it", async () => {
    const id = await task("ada", "Ada's own"), team = await task("ada", "The team's", { team: true });
    for (const what of ["done", "reopen", "move", "again", "reply"]) for (const [by, t] of [["tom", id], ["sana", team]] as const) {
      const r = await call(by, "POST", `/task/${t}/${what}`, { body: "Hello", date: day(1) });
      expect([what, by, r.status, r.body.error]).toEqual([what, by, 404, "gone"]);
    }
    expect([(await row(id)).status, (await row(team)).status, (await sql("select count(*)::int as n from public.comments"))[0].n]).toEqual(["todo", "todo", 0]);
    expect(tell).not.toHaveBeenCalled(); expect(remind).not.toHaveBeenCalled();
    // (nor can a workspace they aren't in be asked for)
    expect((await call("sana", "GET", `/today?place=${ws}`)).body.days[0].items).toEqual([]);
  });
  it("a teammate's task, where they're allowed to: yes; a guest changes nothing", async () => {
    const id = await task("ada", "The team's", { team: true });
    expect((await call("tom", "POST", `/task/${id}/done`)).status).toBe(200);
    await sql("update public.workspace_members set role = 'guest' where user_id = $1", who.tom); await sql("update public.tasks set status = 'todo'");
    const r = await call("tom", "POST", `/task/${id}/done`); await sql("update public.workspace_members set role = 'member' where user_id = $1", who.tom);
    expect(r.status).toBeGreaterThanOrEqual(400); expect((await row(id)).status).toBe("todo");
  });
  it("there's nothing else behind this door", async () => {
    const id = await task("ada", "Order the sign", { team: true });
    for (const [m, p] of [["GET", "/"], ["GET", "/tasks"], ["GET", `/task/${id}`], ["GET", `/task/${id}/comments`], ["GET", "/me"], ["POST", "/me"], ["POST", `/task/${id}/delete`], ["POST", "/task/../../api/v1/tasks/done"], ["POST", `/task/${id}/done/x`], ["GET", "/my-day"], ["POST", "/projects"]]) expect([m, p, (await call("ada", m, p, m === "GET" ? undefined : {})).status]).toEqual([m, p, 404]);
    for (const m of ["PUT", "PATCH", "DELETE"]) expect((await call("ada", m, `/task/${id}`, {})).status).toBe(405);
    expect((await row(id)).title).toBe("Order the sign");
  });
  it("no key, somebody's API key, one that's ended, a suspended person: signed out", async () => {
    const out = async (key: string) => { const r = await call(null, "GET", "/today", undefined, { key }); return [r.status, r.body.error]; };
    for (const k of ["", "kanbo_sk_" + "a".repeat(43), "kanbo_dk_" + "a".repeat(43), keys.ada + "x"]) expect(await out(k)).toEqual([401, "signed_out"]);
    expect((await out(keys.ada))[0]).toBe(200);
    await sql("update public.profiles set suspended = true where id = $1", who.ada); expect(await out(keys.ada)).toEqual([401, "signed_out"]);
    await sql("update public.profiles set suspended = false"); await sql("delete from auth.sessions where id = $1", session.ada); expect(await out(keys.ada)).toEqual([401, "signed_out"]);
  });
  it("a phone that was signed out without a connection says so later, and is gone", async () => {
    expect((await call("ada", "DELETE", "/me")).status).toBe(204); expect((await call("ada", "GET", "/today")).status).toBe(401); expect((await call("ada", "DELETE", "/me")).status).toBe(204);
    expect((await call("tom", "GET", "/today")).status).toBe(200);
  });
  it("a database that can't be asked (or before 0065) is \"can't be reached\", never \"signed out\", and nothing of it is shown", async () => {
    const broken: DeviceDeps = { ...d, service: { query: async () => { throw new Error("function public.verify_device_key(text) does not exist"); } } as Any };
    const r = await handleDeviceRequest(new Request("https://x.test/device/today", { headers: { Authorization: `Bearer ${keys.ada}` } }), broken);
    expect(r.status).toBe(503); expect(await r.json()).toEqual({ error: "unavailable", message: "Kanbo can't be reached right now." });
  });
});
