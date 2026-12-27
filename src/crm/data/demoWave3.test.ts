/* The calls of wave3.ts in the demo: the rules a screen may count on. */
import { describe, expect, it, vi } from "vitest";
import type { WorkflowGraph } from "../../../supabase/functions/_shared/crm/types";
import { createDemoBackend, type DemoBackend } from "./demoBackend";
import { wave3State } from "./demoWave3";

const open = async (role?: "member" | "owner"): Promise<DemoBackend> => { const b = createDemoBackend({ quiet: true, ...(role ? { role } : {}) }); await b.boot("ws-foundrise"); return b; };
const people = (b: DemoBackend) => { const o = [...b.space.objects.values()].find((x) => x.slug === "people")!; return [...b.space.records.values()].filter((r) => r.objectId === o.id); };
const someones = (b: DemoBackend) => [...b.space.interactions.values()].find((i) => i.kind === "email" && i.userId !== b.space.me.id && i.participants.some((p) => p.email.includes("@")) && i.recordIds.length)!;

const graph = (b: DemoBackend, ...steps: [string, Record<string, unknown>][]): WorkflowGraph => ({
  trigger: { type: "manual", config: {} }, first: "s0",
  blocks: Object.fromEntries(steps.map(([type, config], i) => [`s${i}`, { id: `s${i}`, type, title: "", config, next: { next: i < steps.length - 1 ? `s${i + 1}` : null } }])),
} as WorkflowGraph);
/** a workflow as if published, whatever the editor would say about it */
const put = async (b: DemoBackend, g: WorkflowGraph) => { const w = await b.saveWorkflow({ name: "Try", draft: g }); b.space.workflows.set(w.id, { ...b.space.workflows.get(w.id)!, published: g, version: 1, enabled: true }); return w.id; };
const runIt = async (b: DemoBackend, id: string) => { await b.runWorkflow(id, {}); await vi.waitFor(() => expect([...b.space.runs.values()].find((r) => r.workflowId === id)?.finishedAt).toBeTruthy()); return [...b.space.runs.values()].find((r) => r.workflowId === id)!; };

describe("the last wave, in the demo", () => {
  it("runs a workflow's steps as the server does: a task each, the full count, a celebration that plays", async () => {
    const b = await open("owner"), two = b.space.members.filter((m) => m.id !== b.space.me.id && m.role !== "guest").slice(0, 2).map((m) => m.id), o = [...b.space.objects.values()].find((x) => x.slug === "companies")!;
    const all = [...b.space.records.values()].filter((r) => r.objectId === o.id).length;
    const r = await runIt(b, await put(b, graph(b, ["find_records", { objectId: o.id, limit: 3 }], ["create_task", { title: "Say hello", assignee: two }], ["celebrate", { message: "We won", to: [two[0]] }])));
    expect(r.error).toBeNull();
    expect(r.steps[0]!.output).toMatchObject({ count: 3, total: all });
    expect((await b.tasks({ includeDone: true })).filter((t) => t.title === "Say hello").map((t) => t.assigneeId).sort()).toEqual([...two].sort());
    expect([...b.space.notices.values()].find((n) => n.title === "We won")?.link).toMatch(/\?celebrate=1$/);
  });
  it("asks before a run, and won't start without what's needed", async () => {
    const b = await open("owner"), g = graph(b, ["create_task", { title: "Call about {{trigger.answers.why}}" }]);
    g.trigger = { type: "manual", config: { questions: [{ id: "why", label: "Why?", type: "select", required: true, options: [{ id: "o1", title: "Renewal" }] }] } } as WorkflowGraph["trigger"];
    const id = await put(b, g);
    for (const answers of [undefined, { why: "o2" }]) await expect(b.runWorkflow(id, { answers })).rejects.toMatchObject({ code: "CRM_INVALID" });
    await b.runWorkflow(id, { answers: { why: "o1" } });
    await vi.waitFor(async () => expect((await b.tasks({ includeDone: true })).some((t) => t.title === "Call about Renewal")).toBe(true));
  });
  it("asks someone and waits: the answer picks the path, once, and only from who was asked", async () => {
    const b = await open("owner"), me = b.space.me.id, other = b.space.members.find((m) => m.id !== me && m.role !== "guest")!.id;
    const step = (id: string, type: string, config: object, next: object) => ({ id, type, title: "", config, next });
    const flow = (ask: string[]) => put(b, { trigger: { type: "manual", config: {} }, first: "q", blocks: {
      q: step("q", "approval", { question: "Send it?", choices: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], askIds: ask, waitDays: 1 }, { yes: "y", no: "n", timeout: "t" }),
      y: step("y", "create_task", { title: "Said yes" }, { next: null }), n: step("n", "create_task", { title: "Said no" }, { next: null }), t: step("t", "create_task", { title: "Said nothing" }, { next: null }),
    } } as unknown as WorkflowGraph);
    const start = async (ask: string[]) => { const id = await flow(ask); await b.runWorkflow(id, {}); await vi.waitFor(() => expect([...b.space.runs.values()].find((r) => r.workflowId === id)).toMatchObject({ status: "waiting", error: null })); return [...b.space.runs.values()].find((r) => r.workflowId === id)!; };
    const said = async () => (await b.tasks({ includeDone: true })).map((t) => t.title).filter((t) => t.startsWith("Said")).sort();
    const notice = (run: string, user: string) => [...b.space.notices.values()].find((n) => n.userId === user && n.action?.kind === "approval" && n.action.runId === run)!;

    const one = await start([me, other]);
    expect(one).toMatchObject({ status: "waiting", waitingFor: { blockId: "q", question: "Send it?", askedIds: [me, other] } });
    await expect(b.answerNotice(notice(one.id, me), "maybe")).rejects.toMatchObject({ code: "CRM_INVALID" });
    expect(await b.answerNotice(notice(one.id, me), "no")).toMatchObject({ action: { state: "answered", by: me, choice: "no" } });
    await vi.waitFor(() => expect(b.space.runs.get(one.id)!.status).toBe("done"));
    expect(await said()).toEqual(["Said no"]);
    expect(notice(one.id, other).action).toMatchObject({ state: "answered", by: me, choice: "no" });
    await expect(b.answerRun(one.id, "q", "yes")).rejects.toMatchObject({ code: "CRM_INVALID" });

    const two = await start([other]);
    await expect(b.answerRun(two.id, "q", "yes")).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    await b.cancelRun(two.id);
    expect(notice(two.id, other).action).toMatchObject({ state: "cancelled" });

    const three = await start([me]);
    await b.tick(25 * 3_600_000);
    expect(b.space.runs.get(three.id)!.status).toBe("done");
    expect(await said()).toEqual(["Said no", "Said nothing"]);
    expect(notice(three.id, me).action).toMatchObject({ state: "expired" });
  });
  it("keeps a workflow to the people it's shared with", async () => {
    const b = await open("member"), id = await put(b, graph(b, ["notify", { to: [], title: "x" }])), w = b.space.workflows.get(id)!, someone = b.space.members.find((m) => m.id !== b.space.me.id)!.id;
    const as = (workspace: 0 | 1 | 2) => { b.space.workflows.set(id, { ...w, createdBy: someone, access: { workspace, members: {} } }); };
    as(0);
    expect((await b.boot("ws-foundrise")).workflows.some((x) => x.id === id)).toBe(false);
    // reading what isn't shared with you finds nothing, as the database's own policies have it
    expect([await b.runs(id), await b.workflowVersions(id)]).toEqual([[], []]);
    for (const p of [b.saveWorkflow({ id, name: "Mine" }), b.runWorkflow(id, {})]) await expect(p).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    as(1);
    expect(await b.runs(id)).toEqual([]);
    await expect(b.saveWorkflow({ id, name: "Mine" })).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    for (const p of [b.publishWorkflow(id), b.webhookUrl(id), b.restoreVersion(id, 1)]) await expect(p).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    as(2);
    expect(await b.saveWorkflow({ id, name: "Ours" })).toMatchObject({ name: "Ours" });
    for (const p of [b.saveWorkflow({ id, access: { workspace: 0, members: {} } }), b.deleteWorkflow(id)]) await expect(p).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
  });
  it("carries on a failed run from where it stopped, once", async () => {
    const b = await open("owner"), id = await put(b, graph(b, ["create_task", { title: "Only once" }], ["update_task", { taskId: "nothing", done: true }]));
    const r = await runIt(b, id);
    expect(r).toMatchObject({ status: "failed" });
    const again = await b.retryRun(r.id);
    expect(again).toMatchObject({ retryOf: r.id });
    await vi.waitFor(() => expect(b.space.runs.get(again.id)?.finishedAt).toBeTruthy());
    expect((await b.tasks({ includeDone: true })).filter((t) => t.title === "Only once")).toHaveLength(1);
    await expect(b.retryRun(r.id)).rejects.toMatchObject({ code: "CRM_INVALID" });
  });
  it("holds an email for as long as it's told, keeps its words only until it goes, and takes back one that failed", async () => {
    const b = await open("owner"), box = [...b.space.mailboxes.values()].find((m) => m.userId === b.space.me.id)!, t0 = Date.now();
    const m = await b.sendEmail({ mailboxId: box.id, to: ["a@held.example"], subject: "Hi", body: "Words", html: "<p>Words</p>", holdMs: 10_000 });
    expect(Date.parse(m.sendAt) - t0).toBeGreaterThanOrEqual(10_000);
    await b.tick(1_000);
    expect(b.space.outbox.get(m.id)).toMatchObject({ status: "queued", body: "Words" });
    await b.tick(11_000);
    expect(b.space.outbox.get(m.id)).toMatchObject({ status: "sent", body: "" });
    expect(b.space.outbox.get(m.id)!.html).toBeUndefined();
    b.space.outbox.set("f", { ...m, id: "f", status: "failed" });
    await b.cancelEmail("f");
    expect(b.space.outbox.get("f")!.status).toBe("cancelled");
    await expect(b.cancelEmail(m.id)).rejects.toMatchObject({ code: "CRM_INVALID" });
  });
  it("never lets back in someone who asked not to be emailed, and stops what was on its way to someone added by hand", async () => {
    const b = await open("owner"), e = [...b.space.enrollments.values()].find((x) => x.status === "active")!;
    b.space.unsubscribes.add("no@asked.example");
    await expect(b.removeOptOut("no@asked.example")).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    await b.addOptOuts([e.email]);
    expect(b.space.enrollments.get(e.id)).toMatchObject({ status: "unsubscribed", nextAt: null });
  });
  it("asks to read an email once a day, and shares only with teammates, never a protected one", async () => {
    const b = await open("owner"), i = someones(b), asked = () => [...b.space.notices.values()].filter((n) => n.action?.kind === "email_access" && n.action.interactionId === i.id);
    await b.requestAccess(i.id); await b.requestAccess(i.id);
    expect(asked()).toMatchObject([{ link: `/crm/emails?open=${i.id}`, userId: i.userId }]);
    const mine = [...b.space.interactions.values()].find((x) => x.kind === "email" && x.userId === b.space.me.id)!, mate = b.space.members.find((m) => m.id !== b.space.me.id && m.role !== "guest")!.id;
    await b.shareInteraction(mine.id, "metadata", [mate]);
    expect(b.space.interactions.get(mine.id)).toMatchObject({ share: "metadata", shareWith: [mate] });
    await expect(b.shareInteraction(mine.id, "full", ["stranger"])).rejects.toMatchObject({ code: "CRM_INVALID" });
    await b.saveSettings({ protectedList: mine.participants.map((p) => p.email.toLowerCase()) });
    await expect(b.shareInteraction(mine.id, "full", [mate])).rejects.toMatchObject({ code: "CRM_INVALID" });
  });
  it("forgets a person: nothing of them is left, and what others were on stays without them", async () => {
    const b = await open("owner"), i = [...b.space.interactions.values()].find((x) => x.kind === "email" && x.participants.length > 1 && people(b).some((p) => x.recordIds.includes(p.id)))!, p = people(b).find((x) => i.recordIds.includes(x.id))!;
    b.space.interactions.set("group", { ...i, id: "group", title: `Coffee with ${p.name}`, participants: [...i.participants, { email: "other@elsewhere.example", name: "Other" }] });
    const near = i.recordIds.find((x) => x !== p.id) ?? [...b.space.records.values()].find((x) => Object.values(x.values).some((v) => Array.isArray(v) && v.includes(p.id)))!.id, far = [...b.space.records.values()].find((x) => x.id !== p.id && x.id !== near)!.id;
    b.space.summaries.set(near, { text: "Their contact likes tea.", at: i.at }); b.space.summaries.set(far, { text: `${p.name} rang.`, at: i.at });
    await expect(b.forgetPerson(p.id, "Someone else")).rejects.toMatchObject({ code: "CRM_INVALID" });
    expect((await b.forgetPerson(p.id, p.name.toUpperCase())).emails).toBeGreaterThan(0);
    expect(b.space.interactions.has(i.id)).toBe(false);
    expect(b.space.interactions.get("group")!.participants.some((x) => x.name === p.name)).toBe(false);
    expect([b.space.interactions.get("group")!.title, b.space.summaries.has(near), b.space.summaries.has(far)]).toEqual(["Coffee with (name removed)", false, false]);
    expect(JSON.stringify([...b.space.records.values(), ...b.space.changes, ...b.space.notes.values(), ...b.space.comments.values()])).not.toContain(p.id);
  });
  it("sorts and filters by how long something has been in its stage", async () => {
    const b = await open("owner"), o = [...b.space.objects.values()].find((x) => x.slug === "deals")!, st = [...b.space.attributes.values()].find((a) => a.objectId === o.id && a.slug === "stage")!;
    const r = await runIt(b, await put(b, graph(b, ["find_records", { objectId: o.id, limit: 250, filter: { join: "and", items: [{ col: { attr: `$since:${st.id}` }, op: "gt", value: 60 }] } }]))), out = r.steps[0]!.output as { total: number };
    const all = [...b.space.records.values()].filter((x) => x.objectId === o.id).length;
    expect(out.total).toBeGreaterThan(0);
    expect(out.total).toBeLessThan(all);
  });
  it("keeps protected addresses to who and when, and never finds them by subject", async () => {
    const b = await open(), i = someones(b);
    b.space.interactions.set(i.id, { ...i, share: "full", title: "Zebra crossing plans" });
    expect((await b.searchActivity("zebra crossing"))[0]?.id).toBe(i.id);
    await b.saveSettings({ protectedList: i.participants.map((p) => p.email.toLowerCase()) });
    const seen = await b.interaction(i.id);
    expect(seen).toMatchObject({ protected: true, title: null, share: "metadata" });
    expect(await b.searchActivity("zebra crossing")).toEqual([]);
    await expect(b.thread(i.id)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
  });
  it("logs a meeting, changes it, puts it on another record and takes it away", async () => {
    const b = await open(), [one, two] = people(b);
    const m = await b.logActivity({ kind: "meeting", at: "2026-12-01T10:00:00.000Z", title: "Lunch", body: "", outcome: null, recordIds: [one!.id], place: "Soho" });
    expect(m).toMatchObject({ kind: "meeting", place: "Soho" });
    expect((await b.updateActivity(m.id, { title: "Long lunch" })).title).toBe("Long lunch");
    expect((await b.linkInteraction(m.id, { add: [two!.id] })).recordIds).toContain(two!.id);
    await b.deleteActivity(m.id);
    await expect(b.interaction(m.id)).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    await expect(b.updateActivity(someones(b).id, { title: "x" })).rejects.toMatchObject({ code: "CRM_READONLY" });
  });
  it("asks for what a custom kind needs, and archives a kind once it's used", async () => {
    const b = await open("owner"), [p] = people(b);
    const k = await b.saveActivityKind({ name: "Factory visit", attributes: [{ id: "a1", title: "Site", type: "text", required: true }] });
    const log = (kindValues: Record<string, string>) => b.logActivity({ kind: "other", at: "2026-12-01T10:00:00.000Z", title: "Visit", body: "", outcome: null, recordIds: [p!.id], kindId: k.id, kindValues });
    await expect(log({})).rejects.toMatchObject({ code: "CRM_REQUIRED" });
    await log({ a1: "Leeds" });
    await b.deleteActivityKind(k.id);
    expect((await b.activityKinds()).find((x) => x.id === k.id)).toMatchObject({ archived: true });
  });
  it("undoes an import, but keeps what someone has changed since", async () => {
    const b = await open("owner"), o = [...b.space.objects.values()].find((x) => x.slug === "companies")!, name = [...b.space.attributes.values()].find((a) => a.objectId === o.id && a.slug === "name")!;
    const i = await b.saveImport({ kind: "records", name: "Old CRM", objectId: o.id, status: "running" });
    const made = await b.upsertRecords(o.id, null, "create", [{ values: { [name.id]: "Undo One" } }, { values: { [name.id]: "Undo Two" } }], "import", i.id);
    await b.saveImport({ id: i.id, status: "done" });
    await b.saveRecords(o.id, [{ id: made[1]!.id!, values: { [name.id]: "Undo Two Ltd" } }]);
    expect(await b.undoImport(i.id)).toEqual({ removed: 1, kept: 1 });
    expect(await b.undoImport(i.id)).toEqual({ removed: 0, kept: 1 }); // asked twice, done once
  });
  it("saves a chat with a title, and answers a request to read an email once", async () => {
    const b = await open("owner"), c = await b.saveChat({ turns: [{ role: "user", text: "Who should I call?", at: "2026-12-01T10:00:00.000Z" }] });
    expect((await b.chats())[0]).toMatchObject({ id: c.id, title: "Who should I call?" });
    const i = someones(b), asker = b.space.members.find((m) => m.id !== b.space.me.id)!;
    const n = { id: "n1", workspaceId: b.space.ws, userId: b.space.me.id, kind: "email_request" as const, title: "", body: "", link: "", actor: asker.id, readAt: null, createdAt: "2026-12-01T10:00:00.000Z", action: { kind: "email_access" as const, interactionId: i.id, userId: asker.id, state: "open" as const } };
    b.space.notices.set("n1", n);
    expect((await b.answerNotice(n, "allow")).action).toMatchObject({ state: "allowed" });
    expect(b.space.interactions.get(i.id)!.shareWith).toEqual([asker.id]);
    expect((await b.answerNotice(n, "decline")).action).toMatchObject({ state: "allowed" });
  });
  it("only looks on the web once an admin has turned it on, up to the day's limit", async () => {
    const b = await open("owner"), [p] = people(b);
    await expect(b.research({ recordId: p!.id })).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    await b.saveSettings({ aiWeb: true, aiWebDaily: 1 });
    expect((await b.research({ recordId: p!.id })).sources.length).toBeGreaterThan(0);
    await expect(b.research({ recordId: p!.id })).rejects.toMatchObject({ code: "CRM_LIMIT" });
  });
});

describe("the demo refuses what the database refuses", () => {
  const team = (b: DemoBackend) => b.space.members.filter((m) => m.id !== b.space.me.id && m.role !== "guest").map((m) => m.id);
  const obj = (b: DemoBackend, slug: string) => [...b.space.objects.values()].find((x) => x.slug === slug)!;
  const attr = (b: DemoBackend, slug: string, a: string) => [...b.space.attributes.values()].find((x) => x.objectId === obj(b, slug).id && x.slug === a)!;

  it("somebody who can't open People can't link one, read who was forgotten, or see their name on a task", async () => {
    const b = await open("member"), c = [...b.space.records.values()].find((r) => r.objectId === obj(b, "companies").id)!, o = obj(b, "people"), p = people(b).find((x) => !(c.values[attr(b, "companies", "team").id] as string[] ?? []).includes(x.id));
    const t = await b.saveTask({ title: "Ring them", recordIds: [p!.id, c.id] });
    wave3State(b.space).forgotten.add("gone@forget.example");
    expect(await b.forgottenAmong(["gone@forget.example"])).toEqual(["gone@forget.example"]);
    expect(await b.seesRuns()).toBe(true);
    b.space.objects.set(o.id, { ...o, access: { workspace: 0, members: {} } });
    expect(await b.seesRuns()).toBe(false);       // a workflow's runs can hold anything it read
    expect(await b.forgottenAmong(["gone@forget.example"])).toEqual([]);
    await expect(b.saveRecords(c.objectId, [{ id: c.id, values: { [attr(b, "companies", "team").id]: [p!.id] } }])).rejects.toMatchObject({ code: "CRM_INVALID" });
    // the task is everyone's; only the link to what they can't open is left out
    expect((await b.tasks({ includeDone: true })).find((x) => x.id === t.id)).toMatchObject({ title: "Ring them", recordIds: [c.id] });
  });

  it("who can see something takes full access to change, though editing it doesn't", async () => {
    const b = await open("member"), someone = team(b)[0]!, share = { workspace: 2 as const, members: {} };
    const w = await b.saveWorkflow({ name: "Ours" }), d = await b.saveDashboard({ name: "Ours" }), q = await b.saveSequence({ name: "Ours" });
    for (const [m, x] of [[b.space.workflows, w], [b.space.dashboards, d], [b.space.sequences, q]] as [Map<string, object>, { id: string }][]) m.set(x.id, { ...x, createdBy: someone, access: share });
    for (const save of [b.saveWorkflow, b.saveDashboard, b.saveSequence] as ((x: object) => Promise<{ name: string }>)[]) {
      const id = save === b.saveWorkflow ? w.id : save === b.saveDashboard ? d.id : q.id;
      expect((await save({ id, name: "Renamed", access: share })).name).toBe("Renamed"); // sent, but not changed
      await expect(save({ id, access: { workspace: 0, members: {} } })).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    }
  });

  it("chats and what Ask knows belong to one person; prompts and call templates to whoever made them", async () => {
    const b = await open("owner"), me = b.space.me, chat = await b.saveChat({ title: "Mine", turns: [] });
    await b.saveAiProfile("Short answers");
    b.space.me = b.space.members.find((m) => m.id === team(b)[0])!;
    expect(await b.chats()).toEqual([]);
    expect(await b.aiProfile()).not.toBe("Short answers");
    await expect(b.saveChat({ id: chat.id, title: "Hers now" })).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
    b.space.me = me;
    expect((await b.chats())[0]).toMatchObject({ id: chat.id, title: "Mine" });
  });

  it("a cancelled email keeps nothing of what it said", async () => {
    const b = await open("owner"), box = [...b.space.mailboxes.values()].find((m) => m.userId === b.space.me.id)!;
    const o = await b.sendEmail({ mailboxId: box.id, to: ["una@somewhere.example"], subject: "Later", body: "Secret words", html: "<p>Secret words</p>", sendAt: new Date(Date.now() + 86_400_000).toISOString() });
    await b.cancelEmail(o.id);
    expect(JSON.stringify(b.space.outbox.get(o.id))).not.toContain("Secret");
    await expect(b.retryEmail(o.id)).rejects.toMatchObject({ code: "CRM_INVALID" });
  });

  it("keeping an address out can take what's already here with it", async () => {
    const b = await open("owner"), box = [...b.space.mailboxes.values()].find((m) => m.userId === b.space.me.id)!;
    const mine = () => [...b.space.interactions.values()].filter((i) => i.mailboxId === box.id && i.kind === "email");
    const from = mine()[0]!.participants.map((p) => p.email).find((e) => e !== box.address)!, about = mine().filter((i) => i.participants.some((p) => p.email === from)).length, all = mine().length;
    await b.saveMailbox({ id: box.id, mailAccountId: box.mailAccountId!, blockList: [from] });
    expect(mine()).toHaveLength(all);
    await b.saveMailbox({ id: box.id, mailAccountId: box.mailAccountId!, blockList: [from], removeFiled: true });
    expect(mine()).toHaveLength(all - about);
    expect(b.space.mailboxes.get(box.id)).not.toHaveProperty("removeFiled");
  });

  it("shows what a real workspace has: somebody away, a protected address, two signatures, a file on an email, answers to a meeting, kinds of activity", async () => {
    const b = await open("owner"), s = b.space, box = [...s.mailboxes.values()].find((m) => m.userId === s.me.id)!;
    expect([...s.enrollments.values()].some((e) => e.awayUntil && e.status === "active")).toBe(true);
    expect(s.settings.protectedList).toHaveLength(1);
    expect([box.signatures?.length, box.sendAs?.length]).toEqual([2, 1]);
    expect([...s.outbox.values()].some((o) => o.html && o.attachments?.length)).toBe(true);
    const next = [...s.interactions.values()].filter((i) => i.kind === "meeting" && Date.parse(i.at) > Date.now());
    expect(next.some((i) => i.place) && next.some((i) => i.joinUrl) && next.some((i) => i.participants.some((p) => p.response === "tentative"))).toBe(true);
    expect((await b.activityKinds()).map((k) => k.name)).toEqual(["Site visit", "Product demo"]);
    // and looking a company up fills something in for at least one of them
    expect((await b.enrich([...s.records.values()].filter((r) => r.objectId === obj(b, "companies").id).slice(-20).map((r) => r.id))).done).toBeGreaterThan(0);
  });
});

describe("someone in a sequence, by hand", () => {
  it("pausing, carrying on, sending anyway and stopping go as they do on the server, and only for whoever may", async () => {
    const b = await open("member"), s = b.space, id = [...s.enrollments.values()].find((e) => e.awayUntil)!.id, was = s.enrollments.get(id)!;
    const now = await b.updateEnrollment(id, "active"); // "Send anyway"
    expect(now).toMatchObject({ status: "active", awayUntil: null });
    expect(now.nextAt! < was.nextAt!).toBe(true);
    expect(await b.updateEnrollment(id, "paused")).toMatchObject({ status: "paused", nextAt: null });
    await expect(b.updateEnrollment(id, "paused")).rejects.toMatchObject({ code: "CRM_INVALID" });
    s.enrollments.set(id, { ...was, status: "failed", error: "Their mailbox was full", nextAt: null });
    expect(await b.updateEnrollment(id, "active")).toMatchObject({ status: "active", error: null, nextAt: expect.any(String) }); // "Try again"
    const q = s.sequences.get(was.sequenceId)!, someone = s.members.find((m) => m.id !== s.me.id && m.role === "member")!.id;
    s.sequences.set(q.id, { ...q, createdBy: someone, access: { workspace: 1, members: {} } });
    s.enrollments.set(id, { ...was, userId: someone, mailboxId: [...s.mailboxes.values()].find((m) => m.userId === someone)!.id });
    await expect(b.updateEnrollment(id, "exited")).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    await expect(b.enroll(q.id, [], was.mailboxId!)).rejects.toMatchObject({ code: "CRM_INVALID" });
    await expect(b.ask([])).rejects.toMatchObject({ code: "CRM_INVALID" });
  });
});
