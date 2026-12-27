/* The demo keeps the same promises as the real thing, and its automations can be seen to run. */
import { describe, expect, it, vi } from "vitest";
import type { Id, WorkflowGraph } from "../../../supabase/functions/_shared/crm/types";
import { describeCrmBackend, type SuiteSubject } from "./backendSuite";
import { newId } from "./demoState";
import { createDemoBackend, type DemoOptions } from "./demoBackend";
import type { LiveEvent } from "./backend";

const subject = (o: DemoOptions): SuiteSubject => {
  const backend = createDemoBackend({ quiet: true, ...o }), ws = "ws-foundrise";
  backend.bootSync(ws);
  const s = backend.space, mate = s.members.find((m) => m.id !== s.me.id && m.role === "member")!.id;
  return {
    backend, workspaceId: ws, mate,
    told: async (user) => [...s.notices.values()].filter((n) => n.userId === user).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(({ kind, title, body, link }) => ({ kind, title, body, link })),
    seenBy: async (user, read) => { const me = s.me; s.me = s.members.find((m) => m.id === user)!; try { return await read(backend); } finally { s.me = me; } },
    email: async (q) => {
      const id = newId(), at = new Date(Date.now() - 3_600_000).toISOString();
      s.interactions.set(id, { id, workspaceId: ws, kind: "email", direction: "in", at, endsAt: null, title: q.title, body: null, outcome: null, userId: q.userId, share: q.share, threadId: `t-${id}`, mailboxId: null, participants: [{ email: q.from, name: "", role: "from" }], recordIds: q.recordIds, createdAt: at });
      return id;
    },
    asks: async (interactionId, who) => { const id = newId(); s.notices.set(id, { id, workspaceId: ws, userId: s.me.id, kind: "email_request", title: "Asked", body: "", link: "/crm/emails", actor: who, action: { kind: "email_access", interactionId, userId: who, state: "open" }, readAt: null, createdAt: new Date().toISOString() }); },
  };
};
describeCrmBackend("demo, a new workspace", () => subject({ data: "empty" }));
describeCrmBackend("demo, the example workspace", () => subject({}));

const DAY = 86_400_000;
const open = (o: DemoOptions = {}) => {
  const b = createDemoBackend({ quiet: true, ...o }), boot = b.bootSync("ws-foundrise"), s = b.space;
  const object = (slug: string) => boot.objects.find((x) => x.slug === slug)!;
  const attr = (o2: string, a: string) => boot.attributes.find((x) => x.objectId === object(o2).id && x.slug === a)!.id;
  const flow = (n: string) => boot.workflows.find((w) => w.name === n)!;
  const mine = boot.mailboxes.find((m) => m.userId === boot.me.id)!;
  return { b, boot, s, object, attr, flow, mine };
};

describe("the demo's workflows", () => {
  it("run when a deal is won: a task for its owner and a word to the team", async () => {
    const { b, s, object, attr, flow } = open(), stage = attr("deals", "stage"), w = flow("When a deal is won");
    const d = [...s.records.values()].find((r) => r.objectId === object("deals").id && r.values[stage] === "in-progress")!;
    const before = (await b.runs(w.id)).length;
    await b.saveRecords(d.objectId, [{ id: d.id, values: { [stage]: "won", [attr("deals", "value")]: 9000 } }]);
    await b.tick();
    const [run] = await b.runs(w.id);
    expect(await b.runs(w.id)).toHaveLength(before + 1);
    expect(run).toMatchObject({ status: "done", workflowId: w.id });
    expect(run!.steps.map((x) => [x.blockId, x.ok])).toEqual([["task", true], ["party", true]]);
    expect((await b.tasks({ recordId: d.id }))[0]).toMatchObject({ title: `Book the kick-off for ${d.name}`, assigneeId: d.values[attr("deals", "owner")] });
    expect((await b.notices())[0]!.title).toBe(`${d.name} is won!`);
  });

  it("stop where a check says no", async () => {
    const { b, boot, object, attr, flow } = open(), w = flow("Big deal alert");
    const make = (name: string, value: number) => b.saveRecords(object("deals").id, [{ values: { [attr("deals", "name")]: name, [attr("deals", "stage")]: "lead", [attr("deals", "owner")]: boot.me.id, [attr("deals", "value")]: value } }]);
    await make("Small one", 100); await b.tick();
    expect((await b.runs(w.id))[0]!.status).toBe("stopped");
    await make("Large one", 40_000); await b.tick();
    expect((await b.runs(w.id))[0]!.status).toBe("done");
    expect((await b.notices())[0]!.title).toBe("New deal: Large one");
  });

  it("put a task in the project they're told to, still on its record", async () => {
    const { b, s, object } = open(), [first, ...rest] = await b.taskProjects(), d = [...s.records.values()].find((r) => r.objectId === object("deals").id)!;
    expect(rest.length).toBeGreaterThan(0); expect(first.name).toBeTruthy();
    const draft = (projectId: string): WorkflowGraph => ({ trigger: { type: "record_action", config: { objectId: d.objectId } }, first: "t", blocks: { t: { id: "t", type: "create_task", config: { title: "Welcome call", record: "{{trigger.record}}", projectId }, next: { next: null } } } });
    const w = await b.saveWorkflow({ name: "Welcome", draft: draft(first.id) }); await b.publishWorkflow(w.id); await b.runWorkflow(w.id, { recordIds: [d.id] }); await b.tick();
    expect((await b.tasks({ recordId: d.id })).find((t) => t.title === "Welcome call")).toMatchObject({ projectId: first.id, recordIds: [d.id] });
    await b.saveWorkflow({ id: w.id, draft: draft("p-gone") });
    await expect(b.publishWorkflow(w.id)).rejects.toMatchObject({ code: "CRM_INVALID", message: "You can't add tasks to that project, or it isn't there any more. Choose another." });
  });
  it("stop after five when one sets itself off, and the fifth says so", async () => {
    const { b, s, object, attr } = open(), companies = object("companies").id, name = attr("companies", "name");
    const w = await b.saveWorkflow({ name: "Copier", draft: { trigger: { type: "record_created", config: { objectId: companies } }, first: "a", blocks: { a: { id: "a", type: "create_record", config: { objectId: companies, values: { [name]: "Copy of {{trigger.record.name}}" } }, next: {} } } } });
    await b.publishWorkflow(w.id); await b.saveWorkflow({ id: w.id, enabled: true });
    const n = [...s.records.values()].length;
    await b.saveRecords(companies, [{ values: { [name]: "Ada Ltd" } }]); await b.tick();
    expect([...s.records.values()].length).toBe(n + 6);
    expect((await b.runs(w.id)).map((r) => r.note ?? null).filter(Boolean)).toEqual(["This would have started itself again, but it was the fifth run in a row. Kanbo stops there, so a workflow can't go round for ever."]);
  });

  it("start by the clock, by hand, and not when they're paused", async () => {
    const { b, flow } = open(), w = flow("Monday check on quiet deals");
    await b.tick(8 * DAY);
    expect(await b.runs(w.id)).toEqual([]);
    expect(await b.runWorkflow(w.id, {}).catch((e: Error) => e.message)).toContain("paused");
    await b.saveWorkflow({ id: w.id, enabled: true });
    await b.tick(16 * DAY);
    expect((await b.runs(w.id))[0]).toMatchObject({ status: "done", trigger: { type: "schedule" } });
    expect(await b.runWorkflow(w.id, {})).toEqual({ started: 1 });
    await b.tick(16 * DAY);
    expect(await b.runs(w.id)).toHaveLength(2);
  });
});

describe("the demo's email", () => {
  it("goes to the outbox, sends, and shows on the person and their company", async () => {
    const { b, s, object, attr, mine } = open(), p = [...s.records.values()].find((r) => r.objectId === object("people").id && r.values[attr("people", "company")] && r.values[attr("people", "email_addresses")])!;
    const to = (p.values[attr("people", "email_addresses")] as string[])[0]!;
    const o = await b.sendEmail({ mailboxId: mine.id, to: [to], subject: "Thursday", body: "Does three suit you?", recordId: p.id });
    expect(o.status).toBe("queued");
    await b.tick();
    expect((await b.outbox({ recordId: p.id }))[0]).toMatchObject({ id: o.id, status: "sent" });
    expect((await b.outbox({ ids: [o.id, "gone"] })).map((x) => x.id)).toEqual([o.id]);
    const [i] = await b.interactions({ recordIds: [(p.values[attr("people", "company")] as Id[])[0]!], kinds: ["email"] });
    expect(i).toMatchObject({ direction: "out", title: "Thursday" });
    expect((await b.thread(i!.id))[0]!.text).toBe("Does three suit you?");
    expect((await b.recordsById([p.id]))[0]!.comms?.last?.at).toBe(i!.at);
  });

  it("can wait for a time, and be cancelled until then", async () => {
    const { b, mine } = open();
    const o = await b.sendEmail({ mailboxId: mine.id, to: ["someone@later.example"], subject: "Later", body: "Hi", sendAt: new Date(Date.now() + DAY).toISOString() });
    await b.tick();
    const status = async () => (await b.outbox()).find((x) => x.id === o.id)!.status;
    expect(await status()).toBe("queued");
    await b.cancelEmail(o.id);
    await b.tick(2 * DAY);
    expect(await status()).toBe("cancelled");
  });

  it("isn't readable where its owner shares less", async () => {
    const { b, s, boot } = open(), i = [...s.interactions.values()].find((x) => x.kind === "email" && x.userId !== boot.me.id && s.mailboxes.get(x.mailboxId!)?.share === "metadata" && !s.mailboxes.get(x.mailboxId!)!.shareWith.includes(boot.me.id))!;
    const seen = (await b.interactions({ recordIds: i.recordIds, limit: 500 })).find((x) => x.id === i.id)!;
    expect(seen).toMatchObject({ share: "metadata", title: null });
    await expect(b.thread(i.id)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
  });
});

describe("the demo's sequences", () => {
  it("send each step when it's due and finish", async () => {
    const { b, boot, s, object, attr, mine } = open(), q = boot.sequences.find((x) => x.name === "New lead follow up")!;
    const p = [...s.records.values()].find((r) => r.objectId === object("people").id && r.values[attr("people", "email_addresses")] && ![...s.enrollments.values()].some((e) => e.recordId === r.id))!;
    const { enrolled: [e], skipped } = await b.enroll(q.id, [p.id], mine.id);
    expect(skipped).toEqual([]);
    expect((await b.enroll(q.id, [p.id], mine.id)).skipped).toHaveLength(1);
    const now = async () => (await b.enrollments({ recordId: p.id })).find((x) => x.id === e!.id)!;
    await b.tick();
    expect(await now()).toMatchObject({ status: "active", step: 1 });
    for (let d = 1; d < 60 && (await now()).status === "active"; d++) await b.tick(d * DAY);
    expect((await now()).status).toBe("finished");
    const sent = (await b.outbox({ recordId: p.id, limit: 50 })).filter((o) => o.enrollmentId === e!.id);
    expect(sent).toHaveLength(q.published!.steps.length);
    expect(sent.every((o) => o.status === "sent" && o.kind === "sequence")).toBe(true);
  });
  it("keep their results when the mailbox that sent them is taken out", async () => {
    const { b, boot, s, mine } = open(), q = boot.sequences.find((x) => x.name === "New lead follow up")!, before = await b.enrollments({ sequenceId: q.id });
    const going = before.filter((e) => e.status === "active" || e.status === "paused"), over = before.filter((e) => !going.includes(e));
    expect(going.length).toBeGreaterThan(0); expect(over.map((e) => e.status)).toContain("replied");
    await b.removeMailbox(mine.id, false);
    const after = await b.enrollments({ sequenceId: q.id });
    expect(after.map((e) => [e.id, e.status, e.mailboxId]).sort()).toEqual([...going.map((e) => [e.id, "exited", null]), ...over.map((e) => [e.id, e.status, null])].sort());
    expect([...s.outbox.values()].filter((o) => o.mailboxId === mine.id)).toEqual([]);
    s.enrollments.set(over[0]!.id, { ...after.find((e) => e.id === over[0]!.id)!, status: "failed" });
    await expect(b.updateEnrollment(over[0]!.id, "active")).rejects.toThrow("isn't in the CRM any more");
  });
});

describe("the demo's AI", () => {
  it("answers sensibly and says it's a demo", async () => {
    const { b } = open(), c = b.recordByName("Castleford Homes");
    expect((await b.summarizeRecord(c.id)).text).toMatch(/New homes launch campaign[\s\S]*Demo summary/);
    const a = await b.ask([{ role: "user", text: "Which deals are open?" }]);
    expect(a.text).toMatch(/demo/i);
    expect(a.records.length).toBeGreaterThan(0);
    expect((await b.draftEmail({ recordId: c.id, instruction: "invite them to breakfast" })).body).toContain("invite them to breakfast");
  });
});

describe("access in the demo", () => {
  it("a member sees and changes only what's shared; a guest gets nothing", async () => {
    const { b, s, object, attr } = open({ role: "member" }), o = object("deals"), id = [...s.records.values()].find((r) => r.objectId === o.id)!.id;
    s.objects.set(o.id, { ...o, access: { workspace: 1, members: {} } });
    await expect(b.saveRecords(o.id, [{ id, values: { [attr("deals", "value")]: 1 } }])).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    s.objects.set(o.id, { ...o, access: { workspace: 0, members: {} } });
    expect((await b.boot("ws-foundrise")).objects.some((x) => x.id === o.id)).toBe(false);
    expect(await b.recordsById([id])).toEqual([]);
    await expect(b.saveObject({ plural: "Things" })).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    expect(() => createDemoBackend({ quiet: true, role: "guest" }).bootSync("ws-foundrise")).toThrow(/not for guests/);
  });
});

describe("before the function is deployed", () => {
  it("records work and email says it isn't switched on yet", async () => {
    const { b, boot, mine } = open({ functions: false });
    expect(boot.functions).toBe(false);
    await expect(b.sendEmail({ mailboxId: mine.id, to: ["a@b.example"], subject: "x", body: "y" })).rejects.toMatchObject({ code: "NOT_READY", message: "Email, AI and automations switch on once setup is finished." });
  });
});

describe("test helpers", () => {
  it("hold a call, fail the next one, and pretend to be somebody else", async () => {
    const { b, object } = open(), gate = b.hold("records"), got: LiveEvent[] = [];
    let done = false;
    const p = b.records(object("companies").id).then(() => { done = true; });
    await gate.reached;
    expect(done).toBe(false);
    gate.release(); await p;
    b.failNext("records");
    await expect(b.records(object("companies").id)).rejects.toMatchObject({ code: "UNKNOWN" });
    const off = b.subscribe("ws-foundrise", (e) => got.push(e));
    b.emitLive({ type: "schema" });
    await new Promise((r) => setTimeout(r, 5));
    expect(got).toEqual([{ type: "schema" }]);
    off();
  });
});

describe("left open", () => {
  it("runs its automations by itself, and stops when it's closed", async () => {
    vi.useFakeTimers();
    try {
      const b = createDemoBackend(), booting = b.boot("ws-foundrise");
      await vi.advanceTimersByTimeAsync(2000);
      const boot = await booting, got: LiveEvent[] = [], off = b.subscribe("ws-foundrise", (e) => got.push(e));
      const mine = boot.mailboxes.find((m) => m.userId === boot.me.id)!;
      const sending = b.sendEmail({ mailboxId: mine.id, to: ["someone@soon.example"], subject: "Soon", body: "Hi" });
      await vi.advanceTimersByTimeAsync(1000);
      const o = await sending;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(b.space.outbox.get(o.id)!.status).toBe("sent");
      expect(got.some((e) => e.type === "automation")).toBe(true);
      off();
      const later = b.sendEmail({ mailboxId: mine.id, to: ["someone@later.example"], subject: "Later", body: "Hi" });
      await vi.advanceTimersByTimeAsync(1000);
      const o2 = await later;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(b.space.outbox.get(o2.id)!.status).toBe("queued");
    } finally { vi.useRealTimers(); }
  });
});
