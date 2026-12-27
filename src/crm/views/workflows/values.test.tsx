// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WorkflowBlock, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { useCrmRoute } from "../../router";
import type { Crm } from "../../contracts";
import { problemsOf, suggestName, tokenWords } from "./catalog";
import { valueOptions, valuesAt, NOTHING } from "./values";
import { readText, ValueText } from "./ValueText";
import { readBody } from "./Webhook";
import { WorkflowsPage } from "./WorkflowsPage";

let crm!: Crm;
function Look() { crm = useCrm(); return null; }
function Page() { const route = useCrmRoute(); return route?.page === "workflows" ? <WorkflowsPage route={route} /> : null; }
beforeEach(() => sessionStorage.clear());
afterEach(cleanup);
async function open(t: TestCrm) {
  window.history.replaceState({}, "", "/crm/workflows");
  render(<><Look /><Page /></>, { wrapper: t.Wrapper });
  await act(async () => { await Promise.resolve(); });
}
const flow = (trigger: WorkflowGraph["trigger"], ...blocks: Omit<WorkflowBlock, "next">[]): WorkflowGraph => ({ trigger, first: blocks[0]?.id ?? null, blocks: Object.fromEntries(blocks.map((b, i) => [b.id, { ...b, next: blocks[i + 1] ? { [b.type === "if" ? "yes" : "next"]: blocks[i + 1].id } : {} }])) });
const said = (g: WorkflowGraph) => problemsOf(g, crm).list.map((p) => p.message).join(" ");

describe("what stops a workflow being published", () => {
  it("is anything that couldn't work: half a condition, an attribute with no value, the wrong kind of record", async () => {
    const t = makeTestCrm(); await open(t);
    const deals = t.object("deals"), stage = t.attr("deals", "stage"), trigger = { type: "record_created" as const, config: { objectId: deals.id } };
    const half = { join: "and" as const, items: [{ col: { attr: t.attr("deals", "value").id }, op: "gt" as const }] };
    expect(said(flow(trigger, { id: "a", type: "filter", config: { filter: half } }))).toMatch(/Finish every condition/);
    const set = (v: unknown) => flow(trigger, { id: "a", type: "update_record", config: { record: "{{trigger.record}}", values: { [stage.id]: v } } });
    expect(said(set(null))).toMatch(new RegExp(`^Fill in ${stage.title}, or take it out\\.`));
    expect(said(set(NOTHING))).toBe("");
    const other = crm.lists.find((l) => l.objectId !== deals.id)!;
    expect(said(flow(trigger, { id: "a", type: "add_to_list", config: { record: "{{trigger.record}}", listId: other.id } }))).not.toBe("");
  });
});

describe("a name nobody has given", () => {
  it("says what starts it and what it does, past the steps that only choose or wait", async () => {
    const t = makeTestCrm(); await open(t);
    const deals = t.object("deals"), stage = t.attr("deals", "stage"), won = stage.config.options!.find((o) => o.outcome === "won")!;
    const task = { id: "b", type: "create_task" as const, config: {} };
    expect(suggestName(flow({ type: "value_changed", config: { objectId: deals.id, attributeId: stage.id, to: [won.id] } }, task), crm)).toBe(`Deal stage becomes ${won.title}: create task`);
    expect(suggestName(flow({ type: "record_created", config: { objectId: deals.id } }, { id: "a", type: "if", config: {} }, task), crm)).toBe("New deal: create task");
    expect(suggestName(flow({ type: "record_action", config: { objectId: deals.id } }, task), crm)).toBe("Create task");
  });
});

describe("the values a step can use", () => {
  it("are called what they are, and grouped under what they belong to", async () => {
    const t = makeTestCrm(); await open(t);
    const g = flow({ type: "record_created", config: { objectId: t.object("deals").id } }, { id: "a", type: "create_task", config: {} });
    const all = valuesAt(g, "a", crm);
    expect(all.find((x) => x.token === "trigger.record")?.label).toBe("Deal");
    expect(all.find((x) => x.token === "trigger.record.name")?.label).toBe("Deal › Name");
    const row = valueOptions(all, "{{trigger.record.name | someone}}").find((o) => o.id === "{{trigger.record.name}}")!;
    expect([row.label, row.group, row.on]).toEqual(["Name", "Trigger: Deal", true]);
  });
  it("can be written down for a webhook, as JSON or a line each", () => {
    expect(readBody('{"email":"a@example.com"}')).toEqual({ email: "a@example.com" });
    expect(readBody("email=a@example.com\nname=Sam")).toEqual({ email: "a@example.com", name: "Sam" });
    expect(readBody("hello")).toBeNull();
  });
});

describe("text with values in it", () => {
  let now = "";
  function Box({ start, disabled }: { start: string; disabled?: boolean }) {
    const [v, set] = useState(start); now = v;
    const g: WorkflowGraph = { trigger: { type: "record_created", config: {} }, first: null, blocks: {} };
    return <ValueText value={v} onChange={set} disabled={disabled} label="Title" words={(p) => tokenWords(p, g)} knows={(x) => x !== "{{gone.name}}"} tokens={[{ token: "trigger.record.name", label: "Deal › Name", group: "Trigger", kind: "text" }]} />;
  }
  const show = (start: string, disabled?: boolean) => { const t = makeTestCrm(); render(<Box start={start} disabled={disabled} />, { wrapper: t.Wrapper }); return screen.findByRole("textbox", { name: "Title" }); };

  it("shows them as chips and reads back exactly what was stored", async () => {
    const v = "Call {{trigger.record.name}} today", box = await show(v);
    expect(box.textContent).not.toContain("{{");
    expect(box.querySelectorAll(".kcw-chip")).toHaveLength(1);
    expect(readText(box)).toBe(v);
  });
  it("puts one in from the button", async () => {
    await show("");
    fireEvent.click(screen.getByRole("button", { name: /value/i }));
    fireEvent.click(await screen.findByRole("option", { name: /Name/ }));
    await waitFor(() => expect(now.trim()).toBe("{{trigger.record.name}}"));
  });
  it("opens on {{, and the second one stays out of the search", async () => {
    const box = await show("");
    fireEvent.keyDown(box, { key: "{" });
    const search = await screen.findByRole("combobox");
    expect(fireEvent.keyDown(search, { key: "{" })).toBe(false);   // stopped before it's typed
    fireEvent.change(search, { target: { value: "deal name" } });
    expect(await screen.findByRole("option", { name: /Name/ })).toBeTruthy();
  });
  it("keeps what to use when it's empty, and takes it out", async () => {
    const box = await show("Hi {{trigger.record.name}}");
    fireEvent.click(box.querySelector(".kcw-chip")!);
    const pop = await screen.findByRole("dialog");
    fireEvent.change(within(pop).getByRole("textbox"), { target: { value: "there" } });
    await waitFor(() => expect(now.replace(/\s*\|\s*/, "|")).toBe("Hi {{trigger.record.name|there}}"));
    fireEvent.click(within(pop).getByRole("button", { name: "Take it out" }));
    await waitFor(() => expect(now.trim()).toBe("Hi"));
  });
  it("marks one that's no longer there, and can't be changed when it's only to read", async () => {
    const box = await show("{{gone.name}}", true);
    expect(box.querySelector("[data-lost]")).toBeTruthy();
    expect(box.getAttribute("contenteditable")).not.toBe("true");
  });
});

describe("starting one from nothing", () => {
  it("asks what should start it before anything else", async () => {
    const t = makeTestCrm(); await open(t);
    fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
    fireEvent.click(await screen.findByRole("option", { name: /Record created/ }));
    expect(await screen.findByRole("button", { name: /Add the first step/ })).toBeTruthy();
    await waitFor(() => expect(crm.workflows.some((w) => w.name === "New workflow")).toBe(true));
  });
});

describe("a run that failed", () => {
  it("opens on the step that failed, and leads to its settings", async () => {
    const t = makeTestCrm();
    const g = flow({ type: "record_action", config: { objectId: t.object("companies").id } }, { id: "bad", type: "upsert_record", title: "Add the person", config: { objectId: t.object("people").id, matchId: t.attr("people", "email_addresses").id, values: { [t.attr("people", "email_addresses").id]: "nonsense" } } });
    const w = await t.backend.saveWorkflow({ name: "Adder", draft: g });
    await t.backend.publishWorkflow(w.id);
    await t.backend.runWorkflow(w.id, { recordIds: [(await t.backend.records(t.object("companies").id))[0].id] });
    await waitFor(async () => expect((await t.backend.runs(w.id))[0]?.status).toBe("failed"));
    await open(t);
    await act(async () => { await t.engine().act.model(async () => undefined); });
    await act(async () => { window.history.pushState({}, "", `/crm/workflows/${w.id}/runs`); window.dispatchEvent(new PopStateEvent("popstate")); });
    const panel = await screen.findByRole("complementary", { name: "This run" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Set up this step" }));
    expect(await screen.findByRole("complementary", { name: "Step" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Step name" }) as HTMLInputElement).value).toBe("Add the person");
  });
});
