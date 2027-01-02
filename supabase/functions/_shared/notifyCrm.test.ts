// The CRM's notices by push and email (0062): what they say, where they open, and the drain's rules for them.
// The database's side, and the drain against it, is supabase/tests/pglite/crmNotify.ts.
import { describe, expect, it, vi } from "vitest";
import { composeCrm, crmNoticesOut, crmNotSaid, crmPathOf, crmTasksKeptFrom, crmWords, isCrmRow, noticeAccess, type CrmNotice } from "./notifyCrm.ts";
import { digestEmail, dueEmail } from "./notifyCompose.ts";
import { drainQueue, replanHeld, type DrainDeps, type QueueRow, type QueueStore } from "./notifyQueue.ts";
import { digestParts, planDelivery, resolveNotifyPrefs } from "./notifyTiming.ts";

const W = "11111111-1111-4111-8111-111111111111", U = "22222222-2222-4222-8222-222222222222", T = "33333333-3333-4333-8333-333333333333", T2 = "44444444-4444-4444-8444-444444444444";
const n = (o: Partial<CrmNotice> = {}): CrmNotice => ({ id: "n1", workspaceId: W, workspace: "Ay Ltd", kind: "assigned", title: "Maya gave you a task", body: "Ring Acme", link: "/crm/tasks", actor: "Maya", asks: false, at: "2026-12-26T10:00:00Z", ...o });
const APP = "https://k.test";

describe("what it says", () => {
  it("one reads as itself, escaped, with a way in and a way to switch it off", () => {
    const m = composeCrm([n({ title: "<b>Maya</b> mentioned you", body: "see <script>" })], APP);
    expect(m.push).toEqual({ title: "<b>Maya</b> mentioned you", body: "see <script>", phoneBody: "Open the CRM to see it.", url: `/crm/tasks?ws=${W}`, tag: "crm-n1" });
    expect(m.email!.html).not.toMatch(/<script>|<b>Maya/);
    expect(m.email!.html).toContain(`${APP}/crm/tasks?ws=${W}`);
    expect(m.email!.text).toContain("Kanbo › Settings › Notifications");
  });
  it("several go as one, what asks something of them first; past twenty it says how many more", () => {
    const m = composeCrm([n(), n({ id: "n2", title: "A workflow stopped", kind: "workflow" }), n({ id: "n3", title: "Theo mentioned you", kind: "mention" }), n({ id: "n4" })], APP);
    expect(m.push).toMatchObject({ title: "4 things in your CRM", url: `/crm/notifications?ws=${W}` });
    expect(m.push!.body).toMatch(/^Theo mentioned you · /);
    // (Apple and Google can read what goes to a phone: nothing a customer may have written)
    expect(m.push!.phoneBody).toBe("Open the CRM to see them.");
    expect(composeCrm([n({ title: "New form: my number is 07700", kind: "workflow" })], APP).push).toMatchObject({ title: "New form: my number is 07700", phoneTitle: "Something new in your CRM", phoneBody: "Open the CRM to see it." });
    expect(composeCrm([n()], APP).push).not.toHaveProperty("phoneTitle");
    const many = composeCrm(Array.from({ length: 23 }, (_, i) => n({ id: `n${i}` })), APP);
    expect(many.email!.subject).toBe("23 things in your CRM");
    expect(many.email!.html.match(/<li/g)).toHaveLength(20);
    expect(many.email!.text).toContain("…and 3 more.");
  });
  it("someone asking to read an email: who, and never which, alone or in a list or a digest", () => {
    const ask = n({ kind: "email_request", title: "Theo asked to read Pay rise", body: "\"Pay rise\"", actor: "Theo Vance", link: "/crm/emails?open=x" });
    expect(crmWords(ask).title).toBe("Theo Vance asked to read one of your emails");
    const all = JSON.stringify([composeCrm([ask], APP), composeCrm([ask, n()], APP), digestEmail([], [], "2026-12-26", APP, { crm: [ask, n()] })]);
    expect(all).not.toContain("Pay rise");
    expect(all).toContain("Theo Vance");
  });
  it("one it can't put into words says only that it's there", () => {
    expect(crmWords(n({ title: null, body: "secret" }))).toEqual({ title: "There’s something new in your CRM", body: "" });
  });
  it("it only ever opens the CRM, in the right workspace; mentions and replies at the comments", () => {
    const at = (link: string, kind = "assigned") => crmPathOf(n({ link, kind }));
    expect(at("/crm/o/deals/1", "mention")).toBe(`/crm/o/deals/1/comments?ws=${W}`);
    expect(at("/crm/o/deals/1/emails", "reply")).toBe(`/crm/o/deals/1/emails?ws=${W}`);
    expect(at("/crm/o/deals/1?celebrate=1#x")).toBe(`/crm/o/deals/1?celebrate=1&ws=${W}#x`);
    for (const bad of ["https://evil.io", "//evil.io", "/crmx", "/crm//evil.io", "/crm/a b", "/crm\\evil", "javascript:alert(1)", ""]) expect(at(bad), bad).toBe(`/crm/notifications?ws=${W}`);
  });
});

describe("the daily digest and the due list", () => {
  it("the digest lists them after Kanbo's own; alone, it opens the CRM", () => {
    const only = digestEmail([], [], "2026-12-26", APP, { crm: [n(), n({ id: "n2", workspaceId: U, workspace: "Bee Ltd" })] })!;
    expect(only.subject).toBe("Your Kanbo digest: 2 things in your CRM");
    expect(only.html).toContain("Bee Ltd: Ring Acme");
    expect(only.html).toContain(`href="${APP}/crm/notifications"`);
    const both = digestEmail([], [{ id: T, title: "Post it", due_date: "2026-12-26" }], "2026-12-26", APP, { crm: [n()] })!;
    expect(both.subject).toBe("Your Kanbo digest: 1 task due, 1 thing in your CRM");
    expect(both.html).toContain(`href="${APP}/inbox"`);
    expect(digestEmail([], [], "2026-12-26", APP, { crm: [] })).toBeNull();
  });
  it("a task of the CRM's opens there; any other opens as ever", () => {
    const due = [{ id: T, title: "Ring Acme", due_date: "2026-12-26", crm: W }, { id: T2, title: "Post it", due_date: "2026-12-26" }];
    for (const html of [dueEmail(due, "2026-12-26", APP).html, digestEmail([], due, "2026-12-26", APP)!.html]) {
      expect(html).toContain(`${APP}/crm/tasks/${T}?ws=${W}`);
      expect(html).toContain(`${APP}/?task=${T2}`);
      expect(html).not.toContain(`task=${T}`);
    }
  });
});

describe("the digest, by what's switched on and what's already been said", () => {
  it("all of Kanbo's emails off: no digest of Kanbo's, as before, until there are project updates to have a switch for", () => {
    const off = resolveNotifyPrefs({ delivery: "digest", mention_email: false, comment_email: false, due_email: false });
    expect(digestParts(off, false)).toEqual({ kanbo: false, crm: true });
    expect(digestParts(off, true)).toEqual({ kanbo: true, crm: true });
    expect(digestParts(resolveNotifyPrefs({ due_email: false, crm_email: false }), false)).toEqual({ kanbo: true, crm: false });
  });
  it("being given a task is said once: left out only if Kanbo's part has said that one", () => {
    const two = [n(), n({ id: "n2" }), n({ id: "n3", kind: "mention" }), n({ id: "n4", link: "/crm/o/deals/1" })];
    expect(crmNotSaid(two, []).map((x) => x.id)).toEqual(["n1", "n2", "n3", "n4"]);
    expect(crmNotSaid(two, ["Ring Acme"]).map((x) => x.id)).toEqual(["n2", "n3", "n4"]);
    expect(crmNotSaid(two, ["Ring Acme", "Ring Acme", "Other"]).map((x) => x.id)).toEqual(["n3", "n4"]);
  });
});

describe("settings", () => {
  const now = new Date("2026-12-26T10:00:00Z");
  it("on unless switched off; the kinds are read safely", () => {
    expect(resolveNotifyPrefs({}).channel("crm", "email")).toBe(true);
    expect(resolveNotifyPrefs({ crm_push: false }).channel("crm", "push")).toBe(false);
    expect(resolveNotifyPrefs({ crm_off: ["workflow", 4, null] }).crmOff).toEqual(["workflow"]);
    for (const bad of [undefined, null, "workflow", { a: 1 }]) expect(resolveNotifyPrefs({ crm_off: bad }).crmOff).toEqual([]);
  });
  it("on the daily digest, only what asks something of them is pushed", () => {
    const prefs = resolveNotifyPrefs({ delivery: "digest" });
    expect(planDelivery({ kind: "crm", channel: "push", now, prefs }).action).toBe("skip");
    expect(planDelivery({ kind: "crm", channel: "push", now, prefs, asks: true }).action).toBe("send");
    expect(planDelivery({ kind: "crm", channel: "email", now, prefs, asks: true }).action).toBe("digest");
    expect(planDelivery({ kind: "comment", channel: "push", now, prefs }).action).toBe("skip");
  });
  it("held ones follow the CRM's settings, not comments'", () => {
    const quiet = resolveNotifyPrefs({ comment_push: false, quiet_hours: { start: "09:00", end: "12:00" }, timezone: "UTC" });
    const row = { id: 1, kind: "comment" as const, channel: "push" as const, deliver_after: "2026-12-26T20:00:00Z", claimed_at: null, sent_at: null };
    expect(replanHeld([{ ...row, bundle_key: `crm:${W}` }], quiet, now)[0].until.toISOString()).toBe("2026-12-26T12:00:00.000Z");
    expect(replanHeld([{ ...row, bundle_key: "task:x" }], quiet, now)[0].until.toISOString()).toBe(now.toISOString());
  });
});

describe("the drain", () => {
  const row = (id: number, notice: string, o: Partial<QueueRow> = {}): QueueRow => ({ id, user_id: U, channel: "push", kind: "comment", event_key: `crm:${notice}`, bundle_key: `crm:${W}`, task_id: null, actor_id: null, actor_name: "", title: "",
    payload: { v: 1, line: "", url: "/crm/notifications", crm: { noticeId: notice, workspaceId: W, kind: "assigned" } } as QueueRow["payload"], deliver_after: "", created_at: "", claimed_at: null, attempts: 1, sent_at: null, ...o });
  const run = async (rows: QueueRow[], crmNotices: DrainDeps["crmNotices"], prefs = {}) => {
    const store = { claim: vi.fn(async () => rows.splice(0)), finish: vi.fn(async () => {}), drop: vi.fn(async () => {}), rehold: vi.fn(async () => {}), release: vi.fn(async () => {}) };
    const send = vi.fn(async (..._a: Parameters<DrainDeps["send"]>) => "sent" as const);
    const report = await drainQueue({ store: store as unknown as QueueStore, now: () => new Date("2026-12-26T10:00:00Z"), appUrl: APP, recipient: async () => ({ prefs: resolveNotifyPrefs(prefs) }), canSee: async () => true, snoozedUntil: async () => null, crmNotices, send });
    return { store, send, report };
  };
  it("sends only the ones it's still told of, oldest first, and lets the rest go", async () => {
    const r = await run([row(1, "a"), row(2, "b"), row(3, "c")], async () => [n({ id: "c", title: "Second", at: "2026-12-26T10:00:02Z" }), n({ id: "a", title: "First" })]);
    expect(r.send).toHaveBeenCalledTimes(1);
    expect(r.send.mock.calls[0][2].push).toMatchObject({ title: "2 things in your CRM", body: "First · Second" });
    expect(r.store.drop).toHaveBeenCalledWith([2], expect.any(String), expect.any(Date));
    expect(r.store.finish).toHaveBeenCalledWith([1, 3], null);
  });
  it("a lookup that fails waits and is tried again; it's never sent unchecked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await run([row(1, "a")], async () => { throw new Error("connection reset"); });
    expect(r.send).not.toHaveBeenCalled(); expect(r.store.drop).not.toHaveBeenCalled(); expect(r.report.retried).toBe(1);
    const none = await run([row(1, "a")], undefined);
    expect(none.send).not.toHaveBeenCalled(); expect(none.report.dropped).toBe(1);
  });
  it("Kanbo's own comments still go as they did", async () => {
    const crm = vi.fn(async () => []);
    const r = await run([row(1, "a", { bundle_key: `task:${T}`, task_id: T, payload: { v: 1, line: "x", url: "/", push: { title: "Maya commented", body: "", url: "/" } } })], crm);
    expect(crm).not.toHaveBeenCalled(); expect(r.send.mock.calls[0][2].push!.title).toBe("Maya commented");
    expect([isCrmRow({ bundle_key: `task:${T}` }), isCrmRow({})]).toEqual([false, false]);
  });
});

describe("a database without the CRM", () => {
  const without = (fail = "PGRST202") => ({ rpc: vi.fn(async (fn: string) => (fn.startsWith("crm_") ? { data: null, error: { code: fail, message: `function public.${fn}(uuid[]) does not exist` } } : { data: fn === "user_can_see_task" ? true : [T, T2], error: null })) });
  it("has no notices, and hides no task; it's asked once", async () => {
    const db = without();
    expect(await crmNoticesOut(db, U, { since: "2026-01-01" })).toEqual([]);
    const a = noticeAccess(db);
    expect(await a.visibleTaskIds(U, [T, T2])).toEqual([T, T2]); expect(await a.canSeeTask(U, T)).toBe(true); expect(await a.usersWhoCanSeeTask(T, [U])).toEqual([U]); expect(await a.crmTasks(U, [T])).toEqual(new Set());
    expect(db.rpc.mock.calls.filter(([f]) => f === "crm_svc_tasks_for")).toHaveLength(1);
  });
  it("more tasks than one answer can hold are asked about in parts, so nothing is missed", async () => {
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, ids = Array.from({ length: 1300 }, (_, i) => id(i));
    const db = { rpc: async (fn: string, a: Record<string, unknown> = {}) => {
      if (fn !== "crm_svc_tasks_for") return { data: null, error: { code: "PGRST202", message: "" } };
      const all = (a.p_users as string[]).flatMap((user_id) => (a.p_tasks as string[]).map((task_id) => ({ user_id, task_id, hidden: true })));
      return { data: all.slice(0, 1000), error: null };           // PostgREST's own limit
    } };
    expect(await noticeAccess(db).visibleTaskIds(U, ids)).toEqual([]);
    expect((await crmTasksKeptFrom(db, U, ids)).size).toBe(1300);
    expect(await noticeAccess(db).usersWhoCanSeeTask(T, ids.slice(0, 25))).toEqual([]);
  });
  it("something the CRM itself needs being gone is a failure, not a database without it", async () => {
    const db = { rpc: async (fn: string) => (fn.startsWith("crm_") ? { data: null, error: { code: "42883", message: "function public.crm_hidden_tasks() does not exist" } } : { data: true, error: null }) };
    await expect(noticeAccess(db).canSeeTask(U, T)).rejects.toThrow(/lookup failed/);
    await expect(crmNoticesOut(db, U, { ids: ["a"] })).rejects.toThrow(/lookup failed/);
    await expect(noticeAccess({ rpc: async (fn: string) => ({ data: fn.startsWith("crm_") ? null : true, error: null }) }).canSeeTask(U, T)).rejects.toThrow(/lookup failed/);
  });
  it("a task of a team whose CRM is closed opens in Kanbo, and is still theirs; asked only about the CRM's own, and before 0069 they're all open", async () => {
    const t = (id: string) => ({ user_id: U, task_id: id, hidden: false });
    const db = (own: string[], shut: () => { data: unknown; error: unknown }) => ({ rpc: vi.fn(async (fn: string) => (fn === "crm_svc_tasks_for" ? { data: own.map(t), error: null } : fn === "paid_crm_shut" ? shut() : { data: [T, T2], error: null })) });
    const closed = db([T, T2], () => ({ data: [T.toUpperCase()], error: null })), a = noticeAccess(closed);
    expect(await a.crmTasks(U, [T, T2])).toEqual(new Set([T2])); expect(closed.rpc).toHaveBeenLastCalledWith("paid_crm_shut", { p_tasks: [T, T2] });
    expect(await a.visibleTaskIds(U, [T, T2])).toEqual([T, T2]);
    const none = db([], () => ({ data: [], error: null })); await noticeAccess(none).crmTasks(U, [T]); expect(none.rpc).toHaveBeenCalledTimes(1);
    expect(await noticeAccess(db([T], () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }))).crmTasks(U, [T])).toEqual(new Set([T]));
    for (const shut of [() => ({ data: null, error: { code: "57014" } }), () => { throw new Error("connection reset"); }]) expect(await noticeAccess(db([T], shut)).crmTasks(U, [T])).toEqual(new Set());   // (nobody knows: Kanbo's own page opens for everybody)
  });
  it("any other failure is never read as allowed", async () => {
    const a = noticeAccess(without("57014"));
    await expect(a.canSeeTask(U, T)).rejects.toThrow(/lookup failed/); await expect(a.visibleTaskIds(U, [T])).rejects.toThrow(/lookup failed/);
    await expect(crmNoticesOut(without("57014"), U, { ids: ["a"] })).rejects.toThrow(/lookup failed/);
    expect(await a.crmTasks(U, [T])).toEqual(new Set());
  });
});
