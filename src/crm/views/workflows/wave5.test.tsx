// @vitest-environment jsdom
/* What's afterwards, turning one off with runs still going, Slack that isn't connected, workflows about things a person can't see, and a webhook's tests before it's live. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WorkflowBlock, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { newBlock, outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import { connectSlack, resetSlackState } from "../../../lib/slack";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { useCrmRoute } from "../../router";
import type { Crm } from "../../contracts";
import { Canvas } from "./Canvas";
import { attrsFor, cardFor, hasUnseen, problemsOf, SLACK_OFF, UNSEEN } from "./catalog";
import { dryRun, testTrigger } from "./dryRun";
import { runMarks } from "./RunSteps";
import { workflowStats } from "./stats";
import { TEMPLATES } from "./templates";
import { valuesAt } from "./values";
import { WorkflowsPage } from "./WorkflowsPage";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const css = readFileSync(`${cwd()}/src/crm/views/workflows/workflows.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

let seen: Crm;
function Look() { seen = useCrm(); return null; }
function Page() { const route = useCrmRoute(); return route?.page === "workflows" ? <WorkflowsPage route={route} /> : <p>elsewhere</p>; }
beforeEach(() => { sessionStorage.clear(); resetSlackState({ demoDelayMs: 0 }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function open(t: TestCrm, path = "/crm/workflows") {
  window.history.replaceState({}, "", path);
  render(<><Look /><Page /></>, { wrapper: t.Wrapper });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await t.engine().act.model(async () => undefined); });
}
const b = (id: string, type: WorkflowBlock["type"], config: Record<string, unknown>, next: WorkflowBlock["next"] = {}): WorkflowBlock => ({ ...newBlock(type, id), config: { ...newBlock(type, id).config, ...config }, next });
const graph = (trigger: WorkflowGraph["trigger"], ...blocks: WorkflowBlock[]): WorkflowGraph => ({ trigger, first: blocks[0]?.id ?? null, blocks: Object.fromEntries(blocks.map((x) => [x.id, x])) });
const stored = async (t: TestCrm, id: string) => (await t.backend.boot(t.workspaceId)).workflows.find((w) => w.id === id)!;

describe("afterwards", () => {
  const me = (t: TestCrm) => t.backend.bootSync(t.workspaceId).me.id;
  const tell = (t: TestCrm, id: string, next: WorkflowBlock["next"] = {}): WorkflowBlock => ({ ...b(id, "notify", { to: [me(t)], title: id }, next), title: `Tell ${id}` });
  const asks = (t: TestCrm, next: WorkflowBlock["next"]): WorkflowBlock => ({ ...b("ask", "approval", { question: "Shall we?", askIds: [me(t)] }, next), title: "Is it a yes?" });

  it("has a place for a step that runs whichever path was taken, and the test run goes there from each", async () => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: {} }, asks(t, { yes: "yes", no: "no" }), tell(t, "yes"), tell(t, "no"));
    const w = await t.backend.saveWorkflow({ name: "Ask first", draft: g });
    await open(t, `/crm/workflows/${w.id}`);
    const place = await screen.findByRole("button", { name: "Add a step afterwards, whichever way Is it a yes? goes" });
    expect(place.textContent).toBe("Add a step afterwards");
    fireEvent.click(place);
    const box = await screen.findByRole("combobox", { name: "Search steps" });
    fireEvent.change(box, { target: { value: "create a task" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(async () => { const d = (await stored(t, w.id)).draft; expect(d.blocks.ask.next.next && d.blocks[d.blocks.ask.next.next].type).toBe("create_task"); }, { timeout: 4000 });
    const d = (await stored(t, w.id)).draft, id = d.blocks.ask.next.next!;
    expect([d.blocks.ask.next.yes, d.blocks.ask.next.no]).toEqual(["yes", "no"]);
    const ready = { ...d, blocks: { ...d.blocks, [id]: { ...d.blocks[id], config: { title: "Write it down" } } } };
    for (const ask of ["yes", "no", "timeout"]) {
      const out = await dryRun({ graph: ready, crm: seen, workflowId: w.id, ...testTrigger(ready, seen, {}), replies: { ask } });
      expect(out.run.steps.map((s) => s.blockId)).toEqual(["ask", ...(ask === "timeout" ? [] : [ask]), id]);
    }
  });
  it("isn't offered as an answer to try in a test", async () => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: {} }, asks(t, { yes: "yes", next: "end" }), tell(t, "yes"), tell(t, "end"));
    const w = await t.backend.saveWorkflow({ name: "Ask first", draft: g });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Answer to Is it a yes\?/ }));
    const list = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(list).toEqual(["Approve", "Decline", "No answer"]);
  });
  it("lights the way there when a run has been, and leaves the path it didn't take grey", () => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: {} }, asks(t, { yes: "yes", no: "no", next: "end" }), tell(t, "yes"), tell(t, "no"), tell(t, "end"));
    const at = "2026-12-26T10:00:00Z", steps = [["ask", "no"], ["no", "next"], ["end", "next"]].map(([blockId, outcome]) => ({ blockId, at, ok: true, outcome }));
    const { marks, taken } = runMarks(g, { id: "r", workspaceId: "w", workflowId: "w", version: 1, status: "done", trigger: {}, steps, resumeAt: null, startedAt: at, finishedAt: at, error: null });
    const { container } = render(<Canvas graph={g} outcomes={outcomesOf} card={(id) => ({ icon: "zap", tone: "logic", kind: "", title: id ?? "", summary: "" })} label="Steps" readOnly selected={undefined} onSelect={() => {}} marks={marks} taken={taken} />);
    const lit = [...container.querySelectorAll("path[data-taken]")], all = [...container.querySelectorAll(".kcw-lines path")];
    // from the trigger to the question, "Decline", its step's own end, on from there, and what's afterwards
    expect([lit.length, all.length]).toEqual([5, 11]);
    expect(all.slice(-5)).toEqual(lit);          // drawn over the others
    expect([...container.querySelectorAll(".kcw-branch[data-taken]")].map((x) => x.textContent)).toEqual(["Decline", "Afterwards"]);
    expect(container.querySelectorAll(".kcw-stop")).toHaveLength(1);
  });
  it("keeps the answer whatever it was, in the template that asks for a yes", async () => {
    const t = makeTestCrm(); await open(t);
    const g = TEMPLATES.find((x) => x.id === "big-deal-yes")!.build(seen), deal = (await t.backend.records(t.object("deals").id))[0];
    const end = async (ask: string) => { const out = await dryRun({ graph: g, crm: seen, workflowId: "w", ...testTrigger(g, seen, { record: deal }), replies: { ask } }); return [out.run.status, out.run.steps.slice(-1)[0].blockId]; };
    for (const ask of ["yes", "no", "timeout"]) expect(await end(ask)).toEqual(["done", "keep"]);
    expect(cardFor("keep", g, seen).summary).not.toMatch(/\{\{/);
  });
});

describe("turning one off while runs are still going", () => {
  /** a workflow that's on, with `n` runs waiting in its delay */
  async function waiting(t: TestCrm, n: number) {
    const g = graph({ type: "record_action", config: { objectId: t.object("companies").id } }, b("wait", "delay", { amount: 3, unit: "day" }, { next: "task" }), b("task", "create_task", { title: "Call them" }));
    const w = await t.backend.saveWorkflow({ name: "Call later", draft: g });
    await t.backend.publishWorkflow(w.id); await t.backend.saveWorkflow({ id: w.id, enabled: true });
    const recs = (await t.backend.records(t.object("companies").id)).slice(0, n);
    if (n) await t.backend.runWorkflow(w.id, { recordIds: recs.map((r) => r.id) });
    await waitFor(async () => expect((await t.backend.runs(w.id)).filter((r) => r.status === "waiting")).toHaveLength(n));
    return w;
  }
  const statuses = async (t: TestCrm, id: string) => (await t.backend.runs(id)).map((r) => r.status);

  it("says how many, and cancels them if that's what's wanted", async () => {
    const t = makeTestCrm(), w = await waiting(t, 3);
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("switch", { name: "Call later is on" }));
    const ask = await screen.findByRole("dialog", { name: "3 runs are still going" });
    expect(ask.textContent).toContain("such as an email after a wait");
    expect((await stored(t, w.id)).enabled).toBe(false);          // whatever's answered, it's off
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel them too" }));
    expect(await screen.findByText("“Call later” is off, and 3 runs were cancelled.")).toBeTruthy();
    expect(await statuses(t, w.id)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });
  it("lets them finish otherwise, and asks nothing when none is going", async () => {
    const t = makeTestCrm(), w = await waiting(t, 1);
    await open(t, "/crm/workflows");
    fireEvent.click(await screen.findByRole("switch", { name: "Call later is on" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "1 run is still going" })).getByRole("button", { name: "Let it finish" }));
    expect(await screen.findByText("“Call later” is off. 1 run carries on until it's done.")).toBeTruthy();
    expect(await statuses(t, w.id)).toEqual(["waiting"]);
    cleanup();
    const t2 = makeTestCrm(), w2 = await waiting(t2, 0);
    await open(t2, `/crm/workflows/${w2.id}`);
    fireEvent.click(await screen.findByRole("switch", { name: "Call later is on" }));
    expect(await screen.findByText("“Call later” is off. Nothing new starts until you turn it on.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("still turns it off, and says where to look, when they can't be counted", async () => {
    const t = makeTestCrm(), w = await waiting(t, 1);
    await open(t, `/crm/workflows/${w.id}`);
    t.backend.runsGoing = async () => { throw new Error("no"); };
    fireEvent.click(await screen.findByRole("switch", { name: "Call later is on" }));
    expect(await screen.findByText(/^“Call later” is off, so nothing new starts\. A run that's already going carries on/)).toBeTruthy();
    expect((await stored(t, w.id)).enabled).toBe(false);
  });
  it("cancels every one from the Going tab, those not on the page too", async () => {
    const t = makeTestCrm(), w = await waiting(t, 4);
    const all = t.backend.runs.bind(t.backend);
    t.backend.runs = async (id) => (await all(id)).slice(0, 2);       // the page has only the latest
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect(screen.queryByRole("button", { name: "Cancel all" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Going" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel all" }));
    const ask = await screen.findByRole("dialog", { name: "Cancel all 4 runs that are going?" });
    expect(ask.textContent).toContain("The workflow stays on");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel them all" }));
    expect(await screen.findByText("4 runs cancelled.")).toBeTruthy();
    expect((await all(w.id)).every((r) => r.status === "cancelled")).toBe(true);
    expect(await screen.findByText("Nothing is going right now.")).toBeTruthy();
  });
  it("is offered to nobody who may only look", async () => {
    const t = makeTestCrm(), w = await waiting(t, 1), boot = t.backend.boot.bind(t.backend);
    t.backend.boot = async (id) => { const x = await boot(id); return { ...x, me: { ...x.me, role: "member" as const }, members: x.members.map((m) => ({ ...m, role: "member" as const })), workflows: x.workflows.map((y) => ({ ...y, createdBy: null, access: { workspace: 1 as const, members: {} } })) }; };
    await open(t, `/crm/workflows/${w.id}/runs`);
    fireEvent.click(await screen.findByRole("button", { name: "Going" }));
    await waitFor(() => expect(seen.isAdmin).toBe(false));
    expect(screen.queryByRole("button", { name: "Cancel all" })).toBeNull();
  });
});

describe("posting to Slack before it's connected", () => {
  const posts = (t: TestCrm) => t.backend.saveWorkflow({ name: "Tell the team", draft: graph({ type: "manual", config: {} }, b("post", "slack_message", { text: "A new deal" })) });
  const connect = (t: TestCrm) => act(async () => { await connectSlack(t.workspaceId, "https://hooks.slack.com/services/T0000/B0000/not-a-real-one"); });

  it("is said on the step, with the way to put it right, and it doesn't publish until it is", async () => {
    const t = makeTestCrm(), w = await posts(t);
    await open(t, `/crm/workflows/${w.id}`);
    expect(await screen.findByRole("button", { name: "1 thing to finish" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Post to Slack/ }));
    const said = await screen.findByText(SLACK_OFF);
    expect(within(said).getByRole("button", { name: "Open settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    expect(await screen.findByText(`Not published yet. ${SLACK_OFF}`)).toBeTruthy();
    expect((await stored(t, w.id)).published).toBeNull();
    await connect(t);
    await waitFor(() => expect(screen.queryByRole("button", { name: "1 thing to finish" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    await waitFor(async () => expect((await stored(t, w.id)).published).toBeTruthy());
  });
  it("fails the test as the real run would, and only says it would post once it could", async () => {
    const t = makeTestCrm(), w = await posts(t);
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    fireEvent.click(await screen.findByRole("button", { name: "Run the test" }));
    expect(await screen.findByText(SLACK_OFF)).toBeTruthy();
    expect(screen.queryByText(/Would post to Slack/)).toBeNull();
    await connect(t);
    fireEvent.click(await screen.findByRole("button", { name: /^(Run the test|Test again|Run it again)/ }));
    expect(await screen.findByText("Would post to Slack: “A new deal”.")).toBeTruthy();
  });
  it("says nothing while it isn't known, or when no step posts there", async () => {
    const t = makeTestCrm(), w = await posts(t); await open(t);
    expect(problemsOf(w.draft, seen).list).toEqual([]);
    expect(problemsOf(w.draft, seen, null, true).list).toEqual([]);
    expect(problemsOf(w.draft, seen, null, false).list.map((p) => [p.blockId, p.message])).toEqual([["post", SLACK_OFF]]);
    const other = graph({ type: "manual", config: {} }, b("task", "create_task", { title: "Call them" }));
    expect(problemsOf(other, seen, null, false).list).toEqual([]);
  });
});

describe("one about something the person can't see", () => {
  /** On and working, made by somebody else, for everyone to change. Deals are then hidden from everyone but admins. */
  async function aboutDeals(role: "member" | "admin", mine = false) {
    const t = makeTestCrm({ role }), deals = t.object("deals").id;
    const g = graph({ type: "record_created", config: { objectId: deals } },
      b("value", "if", { check: "record", record: "{{trigger.record}}", filter: { op: "and", items: [{ col: { attr: t.attr("deals", "value").id }, op: "gt", value: 5000 }] } }, { yes: "task" }),
      b("task", "create_task", { title: "Call {{trigger.record.name}}" }));
    const w = await t.backend.saveWorkflow({ name: "Big deal", draft: g });
    await t.backend.publishWorkflow(w.id); await t.backend.saveWorkflow({ id: w.id, enabled: true });
    const { workflows, objects } = t.backend.space;
    workflows.set(w.id, { ...workflows.get(w.id)!, ...(mine ? {} : { createdBy: "somebody" }), access: { workspace: 2, members: {} } });
    objects.set(deals, { ...objects.get(deals)!, access: { workspace: 0, members: {} } });
    const versions = t.backend.workflowVersions.bind(t.backend);
    if (!mine) t.backend.workflowVersions = async (id) => (await versions(id)).map((v) => ({ ...v, publishedBy: "somebody" }));
    return { t, w };
  }
  const gone = ["Test", "Change this with words", "Make my own copy", "Publish changes", /^Add a step/, /to finish$/];

  it("says so, and is theirs to look at, not to put right", async () => {
    const { t, w } = await aboutDeals("member");
    await open(t, `/crm/workflows/${w.id}`);
    expect(await screen.findByText(/^This workflow uses something you can't see, so you can look at it but not change it\./)).toBeTruthy();
    expect(seen.object("deals")).toBeUndefined();
    const start = screen.getByRole("button", { name: /^Trigger: Record created/ });
    expect(start.textContent).toContain(UNSEEN);
    expect(document.querySelectorAll(".kcw-sum[data-empty], .kcw-warn")).toHaveLength(0);
    for (const name of gone) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("switch", { name: "Big deal is on" }).disabled).toBe(true);
    fireEvent.click(start);
    expect(await screen.findByText("It uses something you can't see, so its settings aren't shown.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/deleted|isn't there any more/);
  });
  it("says so in the list too, and doesn't say it has never run", async () => {
    const { t } = await aboutDeals("member");
    await open(t);
    const row = (await screen.findByText("Big deal")).closest("tr")!;
    expect(row.textContent).toContain(`Record created · ${UNSEEN}`);
    expect(within(row).getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
    expect(await within(row).findByText("Not shown")).toBeTruthy();
    expect(within(row).queryByText("Never")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "More for Big deal" }));
    expect((await screen.findAllByRole("menuitem")).map((x) => x.textContent)).toEqual(["Open", "See runs", "Add to favourites"]);
  });
  it("doesn't say there are no runs when it's only that they can't be shown", async () => {
    const { t, w } = await aboutDeals("member");
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect(await screen.findByText("No runs you can see")).toBeTruthy();
    for (const other of [await aboutDeals("member", true), await aboutDeals("admin")]) {       // whoever published it sees its runs, and so do admins
      cleanup();
      await open(other.t, `/crm/workflows/${other.w.id}/runs`);
      expect(await screen.findByText("No runs yet")).toBeTruthy();
    }
  });
  it("can still be stopped by whoever made it, and an admin sees it whole", async () => {
    const mine = await aboutDeals("member", true);
    await open(mine.t, `/crm/workflows/${mine.w.id}`);
    await screen.findByText(/^This workflow uses something you can't see/);
    fireEvent.click(screen.getByRole("switch", { name: "Big deal is on" }));
    await waitFor(async () => expect((await stored(mine.t, mine.w.id)).enabled).toBe(false));
    cleanup();
    const other = await aboutDeals("admin");
    await open(other.t, `/crm/workflows/${other.w.id}`);
    expect((await screen.findByRole("button", { name: /^Trigger: Record created/ })).textContent).not.toContain(UNSEEN);
    expect(screen.getByRole("button", { name: "Test" })).toBeTruthy();
  });
  it("isn't mistaken for something that was deleted", async () => {
    const t = makeTestCrm({ role: "member" }); await open(t);
    const companies = t.object("companies").id, on = (x: Record<string, unknown>) => graph({ type: "value_changed", config: { objectId: companies, ...x } }, b("task", "create_task", { title: "Call them" }));
    const w = (draft: WorkflowGraph) => ({ draft, published: null });
    // an attribute that has gone from an object they can see: theirs to put right
    const lost = on({ attributeId: "gone" });
    expect(hasUnseen(w(lost), seen)).toBe(false);
    expect(problemsOf(lost, seen).list.map((p) => p.message)).toEqual([expect.stringContaining("that attribute isn't there any more")]);
    // a value that has gone from a record they can see, too
    const value = graph({ type: "record_created", config: { objectId: companies } }, b("task", "create_task", { title: "Call {{trigger.record.gone}}" }));
    expect(hasUnseen(w(value), seen)).toBe(false);
    // an object that isn't there, for them, may only be hidden; for an admin it has gone
    const away = graph({ type: "record_created", config: { objectId: "gone" } }, b("task", "create_task", { title: "Call them" }));
    expect(hasUnseen(w(away), seen)).toBe(true);
    expect(hasUnseen(w(away), { ...seen, isAdmin: true })).toBe(false);
    expect(cardFor(null, away, { ...seen, isAdmin: true }).summary).not.toBe(UNSEEN);
  });
});

describe("a webhook that isn't on yet", () => {
  const came = (t: TestCrm, id: string, shoe: string, at: string, on = false): WorkflowRun => ({ id, workspaceId: t.workspaceId, workflowId: "w", version: 0, status: on ? "done" : "stopped", trigger: { type: "webhook", at, body: { shoe }, query: {}, ...(on ? {} : { sample: true }) }, steps: [], resumeAt: null, startedAt: at, finishedAt: at, error: null });
  async function form(role: "member" | "admin" = "admin") {
    const t = makeTestCrm({ role }), runs: WorkflowRun[] = [];
    const w = await t.backend.saveWorkflow({ name: "Form", draft: graph({ type: "webhook", config: {} }, b("task", "create_task", { title: "Call them" })) });
    t.backend.runs = async () => [...runs];
    return { t, w, runs };
  }

  it("can be listened to, so its steps are built from a real request", async () => {
    const { t, w, runs } = await form();
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Trigger: Webhook received/ }));
    expect(await screen.findByText(/Nothing runs until this is published and on\.$/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Listen for a test" }));
    expect(await screen.findByText("Waiting for a request. Send one to the address now. Nothing runs yet.")).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    runs.unshift(came(t, "a", "Brogue", "2026-12-26T10:00:00Z"));
    expect((await screen.findByLabelText("Data received", {}, { timeout: 4000 })).textContent).toContain("Brogue");
    await waitFor(async () => expect((await stored(t, w.id)).draft.trigger.config.sample).toMatchObject({ body: { shoe: "Brogue" } }), { timeout: 3000 });
    expect(screen.queryByRole("button", { name: "Use its fields" })).toBeNull();     // it's in use already
  });
  it("offers one that came while nobody was listening", async () => {
    const { t, w, runs } = await form();
    runs.push(came(t, "b", "Loafer", "2026-12-26T11:00:00Z"), came(t, "a", "Brogue", "2026-12-26T10:00:00Z"));
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Trigger: Webhook received/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Use its fields" }));
    expect((await screen.findByLabelText("Data received")).textContent).toContain("Loafer");
    expect(screen.queryByRole("button", { name: "Use its fields" })).toBeNull();
  });
  it("doesn't blame the address when it's on and its runs aren't theirs to see", async () => {
    const { t, w } = await form("member");
    await t.backend.publishWorkflow(w.id); await t.backend.saveWorkflow({ id: w.id, enabled: true });
    t.backend.seesRuns = async () => false;
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Trigger: Webhook received/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Listen for a test" }));
    expect(await screen.findByText("Waiting for a request. Send one to the address now.")).toBeTruthy();
    const later = Date.now() + 6 * 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    expect(await screen.findByText(/^Nothing you can see arrived in five minutes\./, {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/Check the address/)).toBeNull();
  });
  it("says that nothing ran, and doesn't count it as a run", async () => {
    const { t, w, runs } = await form();
    runs.push(came(t, "a", "Brogue", "2026-12-26T10:00:00Z"));
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect(await screen.findByText("Received, nothing ran")).toBeTruthy();
    const now = new Date("2026-12-26T12:00:00Z");
    expect(workflowStats(runs, now, 50)).toMatchObject({ last: null, week: 0 });
    expect(workflowStats([...runs, came(t, "b", "Loafer", "2026-12-26T09:00:00Z", true)], now, 50)).toMatchObject({ last: { id: "b" }, week: 1 });
  });
});

describe("a link to an object that's switched off", () => {
  it("isn't offered as a value, nor among a step's attributes, and what already uses it still reads", async () => {
    const t = makeTestCrm(), boot = t.backend.bootSync(t.workspaceId), at = (s: string) => boot.objects.find((o) => o.slug === s)!;
    const link = boot.attributes.find((a) => a.objectId === at("people").id && a.type === "record" && a.config.objects?.length === 1 && a.config.objects[0] === at("companies").id && !a.multi)!;
    const g = graph({ type: "record_created", config: { objectId: at("people").id } }, b("tell", "notify", { to: [boot.me.id], title: `{{trigger.record.${link.slug}.name}}` }));
    const offered = () => ({ values: valuesAt(g, "tell", seen).some((x) => x.token.startsWith(`trigger.record.${link.slug}`)), attrs: attrsFor(seen, { objectId: at("people").id }).some((a) => a.id === link.id) });
    await open(t);
    expect(offered()).toEqual({ values: true, attrs: true });
    await act(async () => { await t.engine().act.model((x) => x.saveObject({ id: at("companies").id, enabled: false })); });
    expect(offered()).toEqual({ values: false, attrs: false });
    expect(problemsOf(g, seen).list).toEqual([]);
  });
});

/* jsdom doesn't lay anything out, so these two read the stylesheet itself */
describe("how it looks", () => {
  const says = (selector: string, property: string): string | undefined => {
    let found: string | undefined;
    for (const [, sels, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!sels.split(",").some((s) => s.trim() === selector)) continue;
      found = body.split(";").map((d) => d.split(":").map((x) => x.trim())).find(([p]) => p === property)?.[1] ?? found;
    }
    return found;
  };
  it("keeps a sheet's heading and Close over the search that sticks below them, and the sheet's handle over both", () => {
    expect(Number(says(".kcw-panel[data-sheet] .kcw-panel-head", "z-index"))).toBeGreaterThan(Number(says(".kcw-picker-find", "z-index")));
    expect(says(".kcw-panel[data-sheet] .kcw-panel-head", "position")).toBe("relative");
    expect(says(".kcw-panel[data-sheet]", "isolation")).toBe("isolate");
  });
  it("writes the prompt in an empty box in an ink that can be read, in the dark too", () => {
    expect(says(".kcw-in::placeholder", "color")).toMatch(/^var\(--ink-[234]\)$/);
    expect(says(".kcw-in::placeholder", "opacity")).toBe("1");
  });
});
