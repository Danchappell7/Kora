/* A workspace without a key for AI: every screen that offers AI says so before anybody types a question, and asks nothing.
   What doesn't need AI (sending an email, looking up a website, building a workflow by hand) carries on. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiError } from "../../../../supabase/functions/_shared/crm/ai";
import { answerAi } from "../../../lib/appearance";
import type { CrmRecord } from "../../../../supabase/functions/_shared/crm/types";
import { newBlock } from "../../../../supabase/functions/_shared/crm/workflow";
import { aiOff, aiShown } from "../../data/backend";
import { useCrm, useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute, type CrmRoute } from "../../router";
import { OverlaysProvider, useOverlays } from "../../shell/overlays";
import { mayResearch } from "../../shell/nav";
import { askNext } from "../../shell/prefs";
import { dock, type ComposeQuery } from "../email/drafts";
import { RecordCalls } from "../record/calls";
import { LogCall } from "../record/LogCall";
import { AiSummary } from "../record/overview";
import { Research } from "../record/Research";
import { AttributeDialog } from "../settings/AttributeDialog";
import { KINDS } from "../settings/attributeModel";
import { SettingsPage } from "../settings/SettingsPage";
import { CollectionPage } from "../table/CollectionPage";
import { WorkflowsPage } from "../workflows/WorkflowsPage";
import { AskPage } from "./AskPage";
import { AskPanel } from "./AskPanel";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

const OFF = "AI isn't set up for this workspace yet. Kanbo needs an Anthropic key first.", said = () => screen.findAllByText(new RegExp(OFF.replace(/\./g, "\\.")));
const USES_AI = ["ask", "draftEmail", "fillAttribute", "summarizeRecord", "summarizeCall", "followUp", "research", "draftWorkflow"] as const;
let t: TestCrm, calls: { mock: { calls: unknown[][] }; mockRestore(): void }[];
function Page() {
  const r = useCrmRoute();
  if (r.page === "ask") return <AskPage route={r} />;
  if (r.page === "settings") return <SettingsPage route={r} />;
  if (r.page === "workflows") return <WorkflowsPage route={r} />;
  return r.page === "object" ? <CollectionPage route={r} /> : null;
}
const show = (ui: ReactNode) => render(<t.Wrapper><OverlaysProvider idle={false}>{ui}</OverlaysProvider></t.Wrapper>);
const at = (r: CrmRoute) => { window.history.replaceState({}, "", crmPath(r)); return show(<Page />); };
function Live({ name, children }: { name: string; children(r: CrmRecord): ReactNode }) { const { record } = useRecord(t.record(name).id); return record ? <>{children(record)}</> : null; }
function Write({ q }: { q: ComposeQuery }) { const o = useOverlays(); useEffect(() => { o.compose(q); }, []); return null; } // eslint-disable-line react-hooks/exhaustive-deps

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); dock.reset();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  t = makeTestCrm({ ai: false });
  calls = USES_AI.map((m) => vi.spyOn(t.backend, m));
});
afterEach(() => {
  expect(calls.flatMap((c) => c.mock.calls)).toEqual([]);
  act(() => dock.reset()); cleanup(); calls.forEach((c) => c.mockRestore()); window.history.replaceState({}, "", "/");
});

describe("without a key for AI", () => {
  it("the words are the ones the server says", () => {
    expect(aiOff({ functions: true, ai: false })).toBe(OFF);
    expect(new AiError("no_key").message).toBe(OFF);
    expect(aiOff({ functions: false, ai: false })).toMatch(/once setup is finished/);
    expect(aiOff({ functions: true, ai: true })).toBeNull();
  });
  it("Ask keeps the question, and can't be typed in", async () => {
    askNext("Kept for later");
    at({ page: "ask" });
    expect(await said()).toHaveLength(1);
    const box = screen.getByRole("textbox", { name: "Ask about your CRM" });
    expect(box).toBeDisabled();
    expect(box).toHaveValue("Kept for later");
  });
  it("so does Ask beside a page", async () => {
    window.history.replaceState({}, "", "/crm/tasks");
    show(<AskPanel question="For later" onClose={() => {}} />);
    await said();
    expect(screen.getByRole("textbox", { name: "Ask about your CRM" })).toHaveValue("For later");
  });
  it("an email can be sent, not drafted", async () => {
    show(<Write q={{ subject: "Hello", body: "Hi there" }} />);
    const win = within(await screen.findByRole("dialog", { name: /email|hello/i }));
    expect(win.getByRole("button", { name: "Draft with AI (AI isn't set up yet)" })).toBeDisabled();
    expect(win.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(win.getByRole("button", { name: "Attach files" })).toBeEnabled();
  });
  it("an AI attribute can be made, to fill in later", async () => {
    show(<AttributeDialog src={{ objectId: t.object("companies").id }} start={{ title: "In a line", kind: KINDS.find((k) => k.make.config?.ai?.kind === "summarize") }} onClose={() => {}} />);
    await said();
    expect(screen.getByText(/You can set this up now, then fill it in once it's ready/)).toBeInTheDocument();
    expect(screen.queryByText(/It fills in when you ask/)).toBeNull();
    expect(await screen.findByRole("button", { name: "Add attribute" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add and try it" })).toBeNull();
  });
  it("one that's there isn't offered a try, or filled from a table", async () => {
    const [a] = await t.backend.saveAttribute({ objectId: t.object("companies").id, title: "In a line", type: "text", config: { ai: { kind: "summarize", prompt: "", inputs: [] } } });
    const { unmount } = show(<AttributeDialog src={{ objectId: t.object("companies").id }} attribute={a} onClose={() => {}} />);
    await said();
    expect(screen.queryByRole("button", { name: "Try it" })).toBeNull();
    unmount();
    at({ page: "object", slug: "companies" });
    await act(() => t.engine().reloadModel());
    await screen.findAllByRole("rowheader");
    fireEvent.contextMenu(document.querySelector('.kct-body [data-r="0"][data-c="0"]')!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fill in a line with AI" }));
    await said();
  });
  it("a record's summary says so, and isn't asked for by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show(<Live name="Castleford Homes">{(r) => <AiSummary record={r} />}</Live>);
      await said();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    } finally { vi.useRealTimers(); }
  });
  it("a call can be logged and read, not summed up", async () => {
    await t.backend.saveCall({ title: "First words", at: new Date().toISOString(), recordIds: [t.record("Castleford Homes").id], transcript: "Ann: Hello" });
    const { unmount } = show(<Live name="Castleford Homes">{(r) => <RecordCalls record={r} canWrite onOpenRecord={() => {}} />}</Live>);
    fireEvent.click(await screen.findByRole("button", { name: /First words/ }));
    await said();
    expect(screen.queryByRole("button", { name: /^Summarise/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for this call" }));
    expect(await screen.findByRole("menuitem", { name: "Delete call" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Write a follow-up" })).toBeNull();
    unmount();
    show(<LogCall recordIds={[t.record("Castleford Homes").id]} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Paste" }));
    fireEvent.change(screen.getByLabelText("Transcript"), { target: { value: "Ann: Hello" } });
    await said();
    expect(screen.queryByRole("checkbox", { name: "Write a summary and action points" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Log call" }));
    await screen.findByText("Call logged");
  });
  it("research says so before it asks for a question", async () => {
    show(<Research record={t.record("Castleford Homes")} canWrite onClose={() => {}} />);
    await said();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("a workflow is built step by step, not from a description", async () => {
    at({ page: "workflows" });
    await said();
    expect(await screen.findByRole("textbox", { name: "Describe what you want done" })).toBeDisabled();
    expect(screen.getByText(/You can build one step by step until then/)).toBeInTheDocument();
  });
  it.each([["ai_prompt", { prompt: "Say hello" }], ["ai_classify", { input: "Hello", labels: [{ title: "Hot" }, { title: "Cold" }] }], ["ai_summarize", { what: "text", text: "Hello" }]] as const)("a step that would stop every time (%s) isn't published, and fails its test as the real run would", async (type, config) => {
    const step = newBlock(type, "think"), w = await t.backend.saveWorkflow({ name: "Think", draft: { trigger: { type: "manual", config: {} }, first: "think", blocks: { think: { ...step, config: { ...step.config, ...config } } } } });
    at({ page: "workflows", id: w.id });
    await act(() => t.engine().reloadModel());
    expect(await screen.findByRole("button", { name: "1 thing to finish" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    expect(await screen.findByText(`Not published yet. ${OFF}`)).toBeInTheDocument();
    expect((await t.backend.boot(t.workspaceId)).workflows.find((x) => x.id === w.id)!.published).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    fireEvent.click(await screen.findByRole("button", { name: "Run the test" }));
    expect(await screen.findByText(OFF)).toBeInTheDocument();
    expect(screen.queryByText(/A test doesn't ask the AI/)).toBeNull();
  });
  it("Settings says what's missing", async () => {
    at({ page: "settings", section: "general" });
    await said();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "General" })).toBeInTheDocument());
  });
});

describe("in the phone app, where it can't work yet, nothing of it is there", () => {
  const phone = window as { Capacitor?: unknown };
  beforeEach(() => { phone.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => ({}), addListener: () => ({ remove() {} }) }; });
  afterEach(() => { delete phone.Capacitor; });
  // (its words one by one: joined up, two neighbours would read as one)
  const none = () => expect(document.body.innerHTML.replace(/<[^>]*>/g, " ")).not.toMatch(/\bAI\b|Ask Kanbo|Anthropic/);

  it("where it works it's there, and says how to switch it on until this person has said yes", async () => {
    const off = { ai: false, aiThere: false }, mine = { ai: false, aiThere: true }, on = { ai: true, aiThere: true }, site = [{ type: "domain" }];
    expect([off, mine, on].map(aiShown)).toEqual([false, true, true]); expect([off, mine, on].map((x) => mayResearch("companies", site, x))).toEqual([false, true, true]);
    expect(aiOff({ functions: true, ...mine })).toMatch(/You can switch it on in Kanbo/); expect(aiOff({ functions: true, ...off })).toBe(OFF);
    const seen: unknown[] = [], Look = () => { const { ai, aiThere } = useCrm(); seen.push({ ai, aiThere }); return null; };
    for (const [server, yes] of [[true, null], [true, true], [false, true]] as const) {
      localStorage.clear(); if (yes !== null) answerAi(yes);
      const c = makeTestCrm({ ai: server }), { unmount } = render(<c.Wrapper><Look /></c.Wrapper>); await waitFor(() => expect(seen).toHaveLength(1)).catch(() => {}); seen.splice(0, seen.length - 1); unmount();
      expect(seen.splice(0)).toEqual([{ ai: server && yes === true, aiThere: server }]);
    }
    delete phone.Capacitor;
    expect(aiShown(off)).toBe(true);
  });
  it("not on a record, nor with its calls", async () => {
    await t.backend.saveCall({ title: "First words", at: new Date().toISOString(), recordIds: [t.record("Castleford Homes").id], transcript: "Ann: Hello" });
    const { unmount } = show(<Live name="Castleford Homes">{(r) => <><AiSummary record={r} /><RecordCalls record={r} canWrite onOpenRecord={() => {}} /></>}</Live>);
    fireEvent.click(await screen.findByRole("button", { name: /First words/ }));
    await screen.findByRole("button", { name: "More for this call" }); none();
    unmount();
    show(<LogCall recordIds={[t.record("Castleford Homes").id]} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Paste" }));
    fireEvent.change(screen.getByLabelText("Transcript"), { target: { value: "Ann: Hello" } });
    none();
  });
  it("not in a table, although an attribute is one it would fill", async () => {
    await t.backend.saveAttribute({ objectId: t.object("companies").id, title: "In a line", type: "text", config: { ai: { kind: "summarize", prompt: "", inputs: [] } } });
    at({ page: "object", slug: "companies" });
    await act(() => t.engine().reloadModel());
    await screen.findAllByRole("rowheader");
    fireEvent.contextMenu(document.querySelector('.kct-body [data-r="0"][data-c="0"]')!);
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent).join()).not.toMatch(/\bAI\b/);
  });
  it("not among the workflows, their steps or their templates", async () => {
    const { unmount } = at({ page: "workflows" });
    await screen.findByText("Hand over a won deal"); none();
    expect(screen.queryByRole("textbox", { name: "Describe what you want done" })).toBeNull();
    expect(screen.queryByText("Catch unhappy customers in notes")).toBeNull(); expect(screen.queryByText(/More templates appear when/)).toBeNull();
    unmount();
    const w = await t.backend.saveWorkflow({ name: "By hand", draft: { trigger: { type: "manual", config: {} }, first: null, blocks: {} } });
    at({ page: "workflows", id: w.id });
    await act(() => t.engine().reloadModel());
    await screen.findByRole("button", { name: "Test" });
    expect(screen.queryByRole("button", { name: /Describe it in words/ })).toBeNull();
  });
  it.each(["general", "data", "objects", "templates"] as const)("not in Settings (%s)", async (section) => {
    at({ page: "settings", section });
    await screen.findByRole("heading", { level: 1 }); await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    none(); expect(screen.queryByRole("tab", { name: "Calls" })).toBeNull();
  });
  it("not among the kinds of attribute", async () => {
    show(<AttributeDialog src={{ objectId: t.object("companies").id }} onClose={() => {}} />);
    const field = await screen.findByRole("textbox", { name: "Name it, or search kinds of attribute" });
    expect(screen.getByText("Formula")).toBeInTheDocument(); none();
    fireEvent.change(field, { target: { value: "ai" } }); none();
  });
});
