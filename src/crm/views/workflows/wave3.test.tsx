// @vitest-environment jsdom
/* Describing one in words, who may change it, versions, runs that carry on, questions, and the newer steps. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { endAsk, useSafetyAsk } from "../../../lib/safety";
import type { WorkflowBlock, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { newBlock, outcomesOf, validateGraph } from "../../../../supabase/functions/_shared/crm/workflow";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { useCrmRoute } from "../../router";
import type { Crm } from "../../contracts";
import { levelOf } from "./access";
import { blockSummary, reaches, settle } from "./catalog";
import { dryRun, testTrigger } from "./dryRun";
import { dropPaths, hushed } from "./graph";
import { RunWorkflow } from "./RunWorkflow";
import { TEMPLATES } from "./templates";
import { formatsFor, tokenText, valuesAt } from "./values";
import { WorkflowsPage } from "./WorkflowsPage";

let seen: Crm;
function Look() { seen = useCrm(); return null; }
function Page() { const route = useCrmRoute(); return route?.page === "workflows" ? <WorkflowsPage route={route} /> : <p>elsewhere</p>; }
beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function open(t: TestCrm, path = "/crm/workflows") {
  window.history.replaceState({}, "", path);
  render(<><Look /><Page /></>, { wrapper: t.Wrapper });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await t.engine().act.model(async () => undefined); });
}
const b = (id: string, type: WorkflowBlock["type"], config: Record<string, unknown>, next: WorkflowBlock["next"] = {}): WorkflowBlock => ({ ...newBlock(type, id), config: { ...newBlock(type, id).config, ...config }, next });
const graph = (trigger: WorkflowGraph["trigger"], ...blocks: WorkflowBlock[]): WorkflowGraph => ({ trigger, first: blocks[0]?.id ?? null, blocks: Object.fromEntries(blocks.map((x) => [x.id, x])) });
const hello = (t: TestCrm, title = "Say hello"): WorkflowGraph => graph({ type: "record_action", config: { objectId: t.object("companies").id } }, { ...b("task", "create_task", { title, record: "{{trigger.record}}" }), title });
const stored = async (t: TestCrm, id: string) => (await t.backend.boot(t.workspaceId)).workflows.find((w) => w.id === id)!;

describe("describing a workflow in words", () => {
  it("makes a draft with what to check above it, and never publishes it", async () => {
    const t = makeTestCrm();
    t.backend.draftWorkflow = async () => ({ name: "Greet new companies", graph: hello(t), notes: ["I chose tomorrow for the date."] });
    await open(t);
    const box = await screen.findByRole("textbox", { name: "Describe what you want done" });
    fireEvent.change(box, { target: { value: "When a company is added, say hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText("I chose tomorrow for the date.")).toBeTruthy();
    const w = seen.workflows.find((x) => x.name === "Greet new companies")!;
    expect(w.published).toBeNull();
    // (what the AI drafted can be reported from here, like everything else it writes)
    const asked = renderHook(() => useSafetyAsk());
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Report what the AI wrote" })); });
    expect(asked.result.current).toMatchObject({ target: { type: "ai_answer", text: "A workflow drafted from a description: Greet new companies\nI chose tomorrow for the date." } });
    act(() => endAsk());
    fireEvent.click(screen.getByRole("button", { name: "Close these notes" }));
    expect(screen.queryByText("I chose tomorrow for the date.")).toBeNull();
  });
  it("says why it couldn't, and keeps the words", async () => {
    const t = makeTestCrm();
    t.backend.draftWorkflow = async () => { throw new CrmError("CRM_INVALID", "Kanbo couldn't turn that into a workflow."); };
    await open(t);
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Describe what you want done" });
    fireEvent.change(box, { target: { value: "make it nice" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("couldn't turn that");
    expect(box.value).toBe("make it nice");
  });
  it("changes the open draft in one step that can be undone", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    t.backend.draftWorkflow = async () => ({ name: "x", graph: hello(t, "Wave instead"), notes: [] });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Change this with words" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Change this with words" }), { target: { value: "wave" } });
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    expect(await screen.findByRole("button", { name: /^Wave instead/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Undo / }));
    expect(await screen.findByRole("button", { name: /^Say hello/ })).toBeTruthy();
  });
});

describe("who may change it", () => {
  const as = (role: "admin" | "member" | "guest") => ({ me: { id: "me", role }, isAdmin: role === "admin" } as unknown as Crm);
  const of = (workspace: 0 | 1 | 2 | 3, members = {}, createdBy = "someone") => ({ createdBy, access: { workspace, members } } as never);
  it("is everyone when nobody has said, admins and its maker always, and otherwise what was chosen", () => {
    expect(levelOf({ createdBy: "someone" } as never, as("member"))).toBe(2);
    expect(levelOf(of(0), as("member"))).toBe(0);
    expect(levelOf(of(0), as("admin"))).toBe(3);
    expect(levelOf(of(0, {}, "me"), as("member"))).toBe(3);
    expect(levelOf(of(0, { me: 1 }), as("member"))).toBe(1);
  });
  it("leaves a hidden one out of Run a workflow", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Private one", draft: hello(t) });
    await t.backend.publishWorkflow(w.id);
    const rec = (await t.backend.records(t.object("companies").id))[0], boot = t.backend.boot.bind(t.backend);
    t.backend.boot = async (id) => { const x = await boot(id); return { ...x, me: { ...x.me, role: "member" as const }, members: x.members.map((m) => ({ ...m, role: "member" as const })), workflows: x.workflows.map((y) => ({ ...y, createdBy: "someone", access: { workspace: 0 as const, members: {} } })) }; };
    render(<><Look /><RunWorkflow recordIds={[rec.id]} src={{ objectId: t.object("companies").id }} onClose={() => {}} /></>, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().act.model(async () => undefined); });
    await waitFor(() => expect(seen.workflows.some((x) => x.name === "Private one")).toBe(true));
    expect(seen.isAdmin).toBe(false);
    expect(screen.queryByRole("radio", { name: /Private one/ })).toBeNull();
  });
});

describe("someone who may only look", () => {
  it("reads the conditions and what happens on failure in words, with nothing to press", async () => {
    const t = makeTestCrm(), deals = t.object("deals").id, value = (await t.backend.boot(t.workspaceId)).attributes.find((a) => a.objectId === deals && a.slug === "value")!;
    const g = graph({ type: "record_created", config: { objectId: deals } }, { ...b("big", "filter", { record: "{{trigger.record}}", filter: { op: "and", rules: [{ attr: value.id, cmp: "gte", value: 50000 }] } }), title: "Only big ones" }, { ...b("task", "create_task", { title: "Hi" }), title: "Hello" });
    g.blocks.big.next = { next: "task" };
    const w = await t.backend.saveWorkflow({ name: "Look only", draft: g }), boot = t.backend.boot.bind(t.backend);
    t.backend.boot = async (id) => { const x = await boot(id); return { ...x, me: { ...x.me, role: "member" as const }, members: x.members.map((m) => ({ ...m, role: "member" as const })), workflows: x.workflows.map((y) => ({ ...y, createdBy: null, access: { workspace: 1 as const, members: {} } })) }; };
    await open(t, `/crm/workflows/${w.id}`);
    expect(await screen.findByRole("button", { name: "Make my own copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add a step/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Hello/ }));
    expect(await screen.findByText("If it fails, the run ends.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Only big ones/ }));
    await waitFor(() => expect(screen.queryByText("If it fails, the run ends.")).toBeNull());
    expect(screen.queryByRole("button", { name: /Add condition/ })).toBeNull();
  });
});

describe("versions", () => {
  it("lists them, and puts an old one back as a draft that isn't live yet", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await t.backend.publishWorkflow(w.id); await t.backend.workflowVersions(w.id);
    await t.backend.saveWorkflow({ id: w.id, draft: hello(t, "Wave") }); await t.backend.publishWorkflow(w.id);
    await open(t, `/crm/workflows/${w.id}/settings`);
    const list = await screen.findByRole("list", { name: /versions/i });
    const old = await within(list).findByText("Version 1");
    fireEvent.click(within(old.closest("li")!).getByRole("button", { name: "Put version 1 back as the draft" }));
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.config.title).toBe("Say hello"));
    expect((await stored(t, w.id)).published!.blocks.task.config.title).toBe("Wave");
  });
});

describe("a run", () => {
  const run = (t: TestCrm, w: string, more: Partial<WorkflowRun>): WorkflowRun => ({ id: "r1", workspaceId: t.workspaceId, workflowId: w, version: 1, status: "failed", trigger: { at: new Date().toISOString() }, steps: [], resumeAt: null, startedAt: new Date().toISOString(), finishedAt: null, error: null, ...more });
  it("that failed carries on from the step that stopped it, once", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await t.backend.publishWorkflow(w.id);
    const failed = run(t, w.id, { steps: [{ blockId: "task", at: new Date().toISOString(), ok: false, outcome: "error", error: "Busy" }], finishedAt: new Date().toISOString() });
    let all = [failed];
    t.backend.runs = async () => all;
    const retry = vi.fn(async () => { const next = { ...failed, id: "r2", status: "done" as const, steps: [], retryOf: "r1" }; all = [next, failed]; return next; });
    t.backend.retryRun = retry;
    await open(t, `/crm/workflows/${w.id}/runs`);
    fireEvent.click(await screen.findByRole("button", { name: "Try again from here" }));
    await waitFor(() => expect(retry).toHaveBeenCalledWith("r1"));
    expect(await screen.findByText(/This carries on from/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "a run that failed" }));
    expect(await screen.findByText(/It was tried again/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again from here" })).toBeNull();
  });
  it("waiting for an answer is answered by whoever was asked, and nobody else", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await t.backend.publishWorkflow(w.id);
    const me = t.backend.bootSync(t.workspaceId).me.id, q = { blockId: "ask", question: "Give them 10% off?", choices: [{ id: "yes", label: "Yes, do it" }, { id: "no", label: "No" }], askedIds: [me], until: null };
    let one = run(t, w.id, { status: "waiting", waitingFor: q });
    t.backend.runs = async () => [one];
    const answer = vi.fn(async () => { one = { ...one, status: "done", waitingFor: null }; return one; });
    t.backend.answerRun = answer as never;
    await open(t, `/crm/workflows/${w.id}/runs`);
    fireEvent.click(await screen.findByRole("button", { name: "Yes, do it" }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith("r1", "ask", "yes"));
    cleanup();
    one = run(t, w.id, { status: "waiting", waitingFor: { ...q, askedIds: ["someone-else"] } });
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect(await screen.findByText(/Only the people asked can answer/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, do it" })).toBeNull();
  });
});

describe("questions before a run", () => {
  it("are asked, insisted on, and sent", async () => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: { questions: [{ id: "why", label: "Why now?", type: "text", required: true }, { id: "n", label: "How many?", type: "number" }] } }, b("tell", "notify", { to: [t.backend.bootSync(t.workspaceId).me.id], title: "{{answers.why}}" }));
    const w = await t.backend.saveWorkflow({ name: "Ask me", draft: g });
    await t.backend.publishWorkflow(w.id);
    const rec = (await t.backend.records(t.object("companies").id))[0], sent = vi.spyOn(t.backend, "runWorkflow");
    render(<RunWorkflow recordIds={[rec.id]} src={{ objectId: t.object("companies").id }} onClose={() => {}} />, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().act.model(async () => undefined); });
    fireEvent.click(await screen.findByRole("radio", { name: /Ask me/ }));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText("This needs an answer.")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Why now/), { target: { value: "Quarter end" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(sent).toHaveBeenCalledWith(w.id, { recordIds: [rec.id], answers: { why: "Quarter end" } }));
  });
  it("are values later steps can use, under their own words", async () => {
    const t = makeTestCrm(); await open(t);
    const g = graph({ type: "manual", config: { questions: [{ id: "why", label: "Why now?", type: "text" }] } }, b("tell", "notify", {}));
    expect(valuesAt(g, "tell", seen).filter((x) => x.token === "answers.why").map((x) => x.label)).toEqual(["Why now?"]);
  });
});

describe("the newer steps in a test", () => {
  const go = async (_t: TestCrm, g: WorkflowGraph, more = {}) => dryRun({ graph: g, crm: seen, workflowId: "w", ...testTrigger(g, seen, {}), ...more });
  it("follow the answer chosen, or the first, and what happens if nobody answers", async () => {
    const t = makeTestCrm(); await open(t);
    const me = seen.me.id, tell = (id: string) => b(id, "notify", { to: [me], title: id });
    const g = graph({ type: "manual", config: {} }, b("ask", "approval", { question: "Shall we?", askIds: [me] }, { yes: "y", no: "n", timeout: "t" }), tell("y"), tell("n"), tell("t"));
    expect(validateGraph(g, seen)).toEqual([]);
    const end = async (replies?: Record<string, string>) => (await go(t, g, { replies })).run.steps.slice(-1)[0].blockId;
    expect([await end(), await end({ ask: "no" }), await end({ ask: "timeout" })]).toEqual(["y", "n", "t"]);
  });
  it("find overdue tasks and offer each one's parts in a loop", async () => {
    const t = makeTestCrm(); await open(t);
    const g = TEMPLATES.find((x) => x.id === "overdue-tasks")!.build(seen);
    expect(validateGraph(g, seen)).toEqual([]);
    expect(valuesAt(g, "tell", seen).some((x) => x.token === "steps.each.item.title" && x.label === "Current task › Title")).toBe(true);
    await t.backend.saveTask({ title: "Ring them", dueDate: "2020-01-01", assigneeId: seen.me.id, recordIds: [] } as never);
    const { run, notes } = await go(t, g);
    expect(run.status).toBe("done");
    expect([...notes.values()].join(" ")).toContain("Overdue: Ring them");
  });
  it("point a new Update task at the task just made", async () => {
    const t = makeTestCrm(); await open(t);
    const g = graph({ type: "manual", config: {} }, b("make", "create_task", { title: "One" }, { next: "change" }), b("change", "update_task", {}));
    expect(settle(g, "change", seen).blocks.change.config.taskId).toBe("{{steps.make.task}}");
  });
  it("start Sort with AI on the record that set it off", async () => {
    const t = makeTestCrm(); await open(t);
    const g = graph({ type: "record_created", config: { objectId: t.object("companies").id } }, b("sort", "ai_classify", {}));
    expect(settle(g, "sort", seen).blocks.sort.config).toMatchObject({ record: "{{trigger.record}}", input: "{{trigger.record.name}}" });
  });
  it("don't offer values for a web question, which takes typed words only", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Digger", draft: graph({ type: "record_created", config: { objectId: t.object("companies").id } }, { ...b("dig", "web_research", { question: "Have they raised money?" }), title: "Dig" }) });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Dig/ }));
    expect(await screen.findByRole("textbox", { name: "Question" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Insert a value into question/i })).toBeNull();
  });
  it("count a due date from the record's own date", async () => {
    const t = makeTestCrm(); await open(t);
    const close = t.attr("deals", "close_date"), rec = (await t.backend.records(t.object("deals").id)).find((r) => r.values[close.id])!;
    const g = graph({ type: "record_action", config: { objectId: t.object("deals").id } }, b("a", "create_task", { title: "Chase", record: "{{trigger.record}}", dueFrom: { attributeId: close.id, days: -3 } }));
    const got = await go(t, g, testTrigger(g, seen, { record: rec }));
    const want = new Date(Date.parse(`${String(rec.values[close.id]).slice(0, 10)}T12:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
    expect((got.run.steps[0].output as { due: string }).due).toBe(want);
  });
  it("won't be published with web research switched off, and says where to turn it on", async () => {
    const t = makeTestCrm(); await open(t);
    const { problemsOf } = await import("./catalog");
    const g = graph({ type: "record_created", config: { objectId: t.object("companies").id } }, b("look", "web_research", { question: "Who runs it?" }));
    const said = (on: boolean) => problemsOf(g, { ...seen, settings: { ...seen.settings!, aiWeb: on } }).list.map((p) => p.message);
    expect(said(false)).toEqual(["Web research is off. An admin can turn it on in Settings."]);
    expect(said(true)).toEqual([]);
  });
  it("all have a line on their card", async () => {
    const t = makeTestCrm(); await open(t);
    const g = graph({ type: "manual", config: {} }), me = seen.me;
    expect(blockSummary(b("a", "find_tasks", { due: "overdue", assigneeId: [me.id] }), g, seen)).toBe(`Open tasks for ${me.name} that are overdue`);
    expect(blockSummary(b("a", "approval", { question: "Shall we?", askIds: [me.id] }), g, seen)).toBe(`Ask ${me.name}: Shall we?`);
    expect(blockSummary(b("a", "email_team", { userIds: [me.id], subject: "Hi" }), g, seen)).toBe(`${me.name}: Hi`);
  });
});

describe("small things that must stay right", () => {
  it("an answer taken out takes its path with it", () => {
    const g = graph({ type: "manual", config: {} }, b("ask", "approval", { choices: [{ id: "yes", label: "Y" }, { id: "x", label: "X" }] }, { yes: "a", no: "c" }), b("a", "celebrate", {}), b("c", "celebrate", {}));
    const got = dropPaths(g, "ask", outcomesOf);
    expect(got.removed).toBe(1);
    expect(Object.keys(got.graph.blocks)).toEqual(["ask", "a"]);
  });
  it("a header's value is out of sight once saved, but not one from a step or an everyday one", () => {
    const g = graph({ type: "manual", config: {} }, b("h", "http_request", { headers: [{ key: "Authorization", value: "Bearer 1" }, { key: "Accept", value: "json" }, { key: "X-Id", value: "{{trigger.record.id}}" }] }));
    expect(hushed(g).blocks.h.config.headers).toEqual([{ key: "Authorization", value: "", secret: true }, { key: "Accept", value: "json" }, { key: "X-Id", value: "{{trigger.record.id}}" }]);
  });
  it("shows a saved header as dots, and a header hidden by the server isn't somebody else's edit", async () => {
    const t = makeTestCrm(), save = t.backend.saveWorkflow.bind(t.backend);
    const w = await save({ name: "Caller", draft: graph({ type: "manual", config: {} }, { ...b("h", "http_request", { url: "https://a.example", headers: [{ key: "Authorization", value: "" }] }), title: "Ring" }) });
    t.backend.saveWorkflow = async (x) => save(x.draft ? { ...x, draft: hushed(x.draft) } : x);
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Ring/ }));
    const box = await screen.findByRole("textbox", { name: "Value for Authorization" });
    box.textContent = "Bearer 123"; fireEvent.input(box);
    fireEvent.blur(box);
    expect(await screen.findByRole("button", { name: "Change the value of Authorization" }, { timeout: 3000 })).toBeTruthy();
    await act(async () => { await t.engine().act.model(async () => undefined); });
    expect(screen.queryByText(/Someone else changed/)).toBeNull();
    expect(document.body.innerHTML).not.toContain("Bearer 123");
  });
  it("a value can be written a chosen way, and its fallback survives", () => {
    expect(tokenText("trigger.at", [{ name: "date", arg: "long" }], "soon")).toBe('{{trigger.at|date:long|default:"soon"}}');
    expect(tokenText("trigger.record.name", undefined, "someone")).toBe("{{trigger.record.name|someone}}");
    expect(tokenText("trigger.record.name", undefined, "upper")).toBe('{{trigger.record.name|default:"upper"}}');
    expect(formatsFor("date").every((f) => f.value.startsWith("date"))).toBe(true);
    expect(formatsFor("boolean")).toEqual([]);
  });
  it("what a trigger waits for is shown as the attribute shows it", async () => {
    const t = makeTestCrm(); await open(t);
    expect(reaches(t.attr("deals", "value"), "50000", seen)).toMatch(/£50,000/);
    expect(reaches(t.attr("deals", "close_date"), "2027-01-05", seen)).toMatch(/2027/);
  });
});
