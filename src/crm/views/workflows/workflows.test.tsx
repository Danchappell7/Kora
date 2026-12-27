// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Workflow, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { useCrmRoute } from "../../router";
import type { Crm } from "../../contracts";
import { RunWorkflow } from "./RunWorkflow";
import { TEMPLATES } from "./templates";
import { WorkflowsPage } from "./WorkflowsPage";

function Page() {
  const route = useCrmRoute();
  return route?.page === "workflows" ? <WorkflowsPage route={route} /> : <p>elsewhere</p>;
}
let seen: Crm | null = null;
function Look() { seen = useCrm(); return null; }

beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function open(t: TestCrm, path = "/crm/workflows") {
  window.history.replaceState({}, "", path);
  const r = render(<><Look /><Page /></>, { wrapper: t.Wrapper });
  await act(async () => { await Promise.resolve(); });
  return r;
}
const made = async (t: TestCrm, name: string) => { await waitFor(() => expect(seen!.workflows.some((w) => w.name === name)).toBe(true)); return seen!.workflows.find((w) => w.name === name)!; };
const stored = (t: TestCrm, id: string): Promise<Workflow> => t.backend.boot(t.workspaceId).then((b) => b.workflows.find((w) => w.id === id)!);
const dealFlow = (t: TestCrm): WorkflowGraph => ({
  trigger: { type: "record_action", config: { objectId: t.object("companies").id } }, first: "task",
  blocks: { task: { id: "task", type: "create_task", title: "Say hello", config: { title: "Say hello to {{trigger.record.name}}", record: "{{trigger.record}}" }, next: {} } },
});

describe("the list", () => {
  it("makes a workflow from a template and opens it on its trigger", async () => {
    const t = makeTestCrm();
    await open(t);
    fireEvent.click(await screen.findByRole("button", { name: /Hand over a won deal/ }));
    const w = await made(t, "Hand over a won deal");
    expect(window.location.pathname).toContain(w.id);
    expect(await screen.findByRole("button", { name: /^Trigger: Value changed\. / })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Welcome note/ })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Trigger" })).toBeTruthy();
  });
  it("turns a published workflow off", async () => {
    const t = makeTestCrm();
    const w = await t.backend.saveWorkflow({ name: "Greeter", draft: dealFlow(t) });
    await t.backend.publishWorkflow(w.id);
    const t2 = t; await open(t2);
    await act(async () => { await t.engine().act.model(async () => undefined); });
    fireEvent.click(await screen.findByRole("switch", { name: "Greeter is on" }));
    await waitFor(async () => expect((await stored(t, w.id)).enabled).toBe(false));
    expect(await screen.findByRole("switch", { name: "Greeter is off" })).toBeTruthy();
  });
});

describe("templates", () => {
  it("each one builds a workflow Kanbo would publish, or says exactly what to choose", async () => {
    const t = makeTestCrm();
    await open(t);
    const { problemsOf } = await import("./catalog");
    const open_: Record<string, string[]> = {};
    for (const x of TEMPLATES) { const list = problemsOf(x.build(seen!), seen!).list; if (list.length) open_[x.id] = list.map((p) => p.message); }
    // only what a template can't know: which list, which sequence
    expect(Object.keys(open_).filter((id) => id !== "list-to-sequence").map((id) => [id, open_[id]])).toEqual([]);
    for (const msgs of Object.values(open_)) { for (const m of msgs) expect(m).toMatch(/^Choose “(List|Sequence|From)”/); }
  });
});

async function editor(t: TestCrm, g?: WorkflowGraph) {
  const w = await t.backend.saveWorkflow({ name: "Greeter", draft: g ?? dealFlow(t) });
  const r = await open(t);
  await act(async () => { await t.engine().act.model(async () => undefined); });
  await act(async () => { window.history.pushState({}, "", `/crm/workflows/${w.id}`); window.dispatchEvent(new PopStateEvent("popstate")); });
  await screen.findByRole("group", { name: /^Steps of Greeter/ });
  return { w, ...r };
}

describe("the editor", () => {
  it("adds a step from the picker, saves it by itself, and undoes it", async () => {
    const t = makeTestCrm();
    const { w } = await editor(t);
    fireEvent.click(screen.getByRole("button", { name: "Add a step after Say hello" }));
    const box = await screen.findByRole("combobox", { name: "Search steps" });
    fireEvent.change(box, { target: { value: "wait" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("complementary", { name: "Step" })).toBeTruthy();
    await waitFor(async () => expect(Object.keys((await stored(t, w.id)).draft.blocks)).toHaveLength(2), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /^Undo adding/ }));
    await waitFor(async () => expect(Object.keys((await stored(t, w.id)).draft.blocks)).toHaveLength(1), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /^Redo adding/ }));
    await waitFor(async () => expect(Object.keys((await stored(t, w.id)).draft.blocks)).toHaveLength(2), { timeout: 3000 });
  });
  it("deletes with the keyboard and copies between places", async () => {
    const t = makeTestCrm();
    await editor(t);
    const card = screen.getByRole("button", { name: /^Say hello\./ });
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: "c", metaKey: true });
    fireEvent.keyDown(card, { key: "v", metaKey: true });
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Say hello\./ })).toHaveLength(2));
    fireEvent.keyDown(screen.getAllByRole("button", { name: /^Say hello\./ })[1], { key: "Delete" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Say hello\./ })).toHaveLength(1));
  });
  it("won't publish what isn't finished, and says what to do", async () => {
    const t = makeTestCrm();
    const g = dealFlow(t); g.blocks.task.config = {};
    const { w } = await editor(t, g);
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    const list = await screen.findByRole("dialog", { name: "Before you can publish" });
    const item = within(list).getByRole("button", { name: /Fill in “Task”/ });
    fireEvent.click(item);
    expect(await screen.findByRole("complementary", { name: "Step" })).toBeTruthy();
    expect((await stored(t, w.id)).published).toBeNull();
  });
  it("publishes, then offers the way back from a changed draft", async () => {
    const t = makeTestCrm();
    const { w } = await editor(t);
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    const on = await screen.findByRole("switch", { name: "Greeter is on" });
    await waitFor(() => expect(document.activeElement).toBe(on));   // the button pressed is gone: focus isn't lost with it
    expect((await stored(t, w.id)).version).toBe(1);
    expect(screen.queryByRole("button", { name: /Publish/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Say hello\./ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Wave" } });
    expect(await screen.findByRole("button", { name: "Publish changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Go back to version 1/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard the draft" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Publish changes" })).toBeNull());
    expect(screen.getByRole("button", { name: /^Say hello\./ })).toBeTruthy();
  });
  it("keeps a change that didn't save, says so, and saves it on another try", async () => {
    const t = makeTestCrm();
    const { w } = await editor(t);
    t.backend.failNext("saveWorkflow", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: /^Say hello\./ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Wave" } });
    const alert = await screen.findByText(/You're offline\. Your changes are safe/, undefined, { timeout: 3000 });
    expect(sessionStorage.getItem(`kanbo.crm.workflow-draft.${seen!.me.id}.${w.id}`)).toContain("Wave");
    fireEvent.click(within(alert.closest(".kcw-banner") as HTMLElement).getByRole("button", { name: "Try again" }));
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Wave"));
    expect(sessionStorage.getItem(`kanbo.crm.workflow-draft.${seen!.me.id}.${w.id}`)).toBeNull();
  });
  it("asks before throwing away someone else's edit", async () => {
    const t = makeTestCrm();
    const { w } = await editor(t);
    t.backend.failNext("saveWorkflow", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: /^Say hello\./ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Wave" } });
    await screen.findByText(/Your changes are safe/, undefined, { timeout: 3000 });
    const other = dealFlow(t); other.blocks.task.title = "Theirs";
    await act(async () => { await t.engine().act.model((b) => b.saveWorkflow({ id: w.id, draft: other })); });
    fireEvent.click(await screen.findByRole("button", { name: "Use theirs" }));
    expect(await screen.findByRole("button", { name: /^Theirs\./ })).toBeTruthy();
  });
});

describe("a webhook", () => {
  it("listens for a test and offers what arrived to later steps", async () => {
    const t = makeTestCrm();
    const w = await t.backend.saveWorkflow({ name: "Form", draft: { trigger: { type: "webhook", config: {} }, first: "tell", blocks: { tell: { id: "tell", type: "notify", title: "Tell me", config: { to: [t.backend.bootSync(t.workspaceId).members[0].id], title: "New form" }, next: {} } } } });
    await t.backend.publishWorkflow(w.id);
    const real = t.backend.runs.bind(t.backend);
    let sent = false;
    t.backend.runs = async (id, n) => [...(sent ? [{ id: "hooked", workspaceId: t.workspaceId, workflowId: w.id, version: 1, status: "done" as const, trigger: { body: { shoe: "Brogue" } }, steps: [], resumeAt: null, startedAt: "2020-01-01T00:00:00Z", finishedAt: null, error: null }] : []), ...await real(id, n)];
    await open(t, `/crm/workflows/${w.id}`);
    await act(async () => { await t.engine().act.model(async () => undefined); });
    fireEvent.click(await screen.findByRole("button", { name: /^Trigger: Webhook received/ }));
    expect((await screen.findByLabelText<HTMLInputElement>("This workflow's address")).value).toMatch(/^https:.*hook/);
    fireEvent.click(screen.getByRole("button", { name: "Listen for a test" }));
    expect(await screen.findByText(/Waiting for a request/)).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    sent = true;
    expect((await screen.findByLabelText("Data received", {}, { timeout: 4000 })).textContent).toContain("Brogue");
    await waitFor(async () => expect((await stored(t, w.id)).draft.trigger.config.sample).toMatchObject({ body: { shoe: "Brogue" } }), { timeout: 3000 });
    expect(screen.queryByRole("button", { name: "Publish changes" })).toBeNull();   // a test isn't a change to publish
  });
});

describe("testing and runs", () => {
  it("tests on a real record without changing anything", async () => {
    const t = makeTestCrm();
    const rec = (await t.backend.records(t.object("companies").id))[0];
    await editor(t);
    const before = (await t.backend.tasks({ recordId: rec.id })).length;
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Try it on/ }));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: rec.name } });
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(rec.name) }));
    fireEvent.click(screen.getByRole("button", { name: "Run the test" }));
    expect(await screen.findByText(new RegExp(`Would add the task “Say hello to ${rec.name}”`))).toBeTruthy();
    expect((await t.backend.tasks({ recordId: rec.id })).length).toBe(before);
  });
  it("shows a run step by step, and runs it again", async () => {
    const t = makeTestCrm();
    const w = await t.backend.saveWorkflow({ name: "Greeter", draft: dealFlow(t) });
    await t.backend.publishWorkflow(w.id);
    const rec = (await t.backend.records(t.object("companies").id))[0];
    await t.backend.runWorkflow(w.id, { recordIds: [rec.id] });
    await waitFor(async () => expect((await t.backend.runs(w.id))[0]?.status).toBe("done"));
    await open(t);
    await act(async () => { await t.engine().act.model(async () => undefined); });
    await act(async () => { window.history.pushState({}, "", `/crm/workflows/${w.id}/runs`); window.dispatchEvent(new PopStateEvent("popstate")); });
    const panel = await screen.findByRole("complementary", { name: "This run" });
    fireEvent.click(within(panel).getByRole("button", { name: /Say hello/ }));
    expect(await within(panel).findByText(`Say hello to ${rec.name}`, { selector: "dd *, dd" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Run again" }));
    await waitFor(async () => expect(await t.backend.runs(w.id)).toHaveLength(2));
  });
  it("runs a workflow on the records in hand", async () => {
    const t = makeTestCrm();
    const w = await t.backend.saveWorkflow({ name: "Greeter", draft: dealFlow(t) });
    await t.backend.publishWorkflow(w.id);
    const recs = (await t.backend.records(t.object("companies").id)).slice(0, 2), close = vi.fn();
    render(<RunWorkflow recordIds={recs.map((r) => r.id)} src={{ objectId: t.object("companies").id }} onClose={close} />, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().act.model(async () => undefined); });
    expect(await screen.findByRole("radio", { name: /Greeter/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run on 2" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(await t.backend.runs(w.id)).toHaveLength(2);
  });
});
