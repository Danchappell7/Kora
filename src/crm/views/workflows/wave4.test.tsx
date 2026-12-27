// @vitest-environment jsdom
/* What was found by using it: runs that move on by themselves, big selections, two people at once, and answers sent again. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WorkflowBlock, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, newBlock, tokensAt } from "../../../../supabase/functions/_shared/crm/workflow";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { useCrmRoute } from "../../router";
import type { Crm } from "../../contracts";
import { triggerSummary, validate } from "./catalog";
import { dryRun, makeReader, stepInput, testTrigger } from "./dryRun";
import { Fields } from "./Fields";
import { Data, runMarks, stepLine } from "./RunSteps";
import { RunWorkflow } from "./RunWorkflow";
import { ValueText } from "./ValueText";
import { WorkflowsPage } from "./WorkflowsPage";

let seen: Crm;
function Look() { seen = useCrm(); return null; }
function Page() { const route = useCrmRoute(); return route?.page === "workflows" ? <WorkflowsPage route={route} /> : <p>elsewhere</p>; }
beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
async function open(t: TestCrm, path: string) {
  window.history.replaceState({}, "", path);
  render(<><Look /><Page /></>, { wrapper: t.Wrapper });
  await act(async () => { await t.engine().act.model(async () => undefined); });
}
const b = (id: string, type: WorkflowBlock["type"], config: Record<string, unknown>, next: WorkflowBlock["next"] = {}): WorkflowBlock => ({ ...newBlock(type, id), config: { ...newBlock(type, id).config, ...config }, next });
const graph = (trigger: WorkflowGraph["trigger"], ...blocks: WorkflowBlock[]): WorkflowGraph => ({ trigger, first: blocks[0]?.id ?? null, blocks: Object.fromEntries(blocks.map((x) => [x.id, x])) });
const hello = (t: TestCrm, title = "Say hello"): WorkflowGraph => graph({ type: "record_action", config: { objectId: t.object("companies").id } }, { ...b("task", "create_task", { title, record: "{{trigger.record}}" }), title });
const stored = async (t: TestCrm, id: string) => (await t.backend.boot(t.workspaceId)).workflows.find((w) => w.id === id)!;
const live = async (t: TestCrm, name: string, draft: WorkflowGraph) => { const w = await t.backend.saveWorkflow({ name, draft }); await t.backend.publishWorkflow(w.id); return w; };
const run = (t: TestCrm, w: string, more: Partial<WorkflowRun>): WorkflowRun => ({ id: "r1", workspaceId: t.workspaceId, workflowId: w, version: 1, status: "done", trigger: { at: new Date().toISOString() }, steps: [], resumeAt: null, startedAt: new Date().toISOString(), finishedAt: null, error: null, ...more } as WorkflowRun);

describe("the runs page", () => {
  it("moves on when a teammate answers, without being asked to", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), w = await live(t, "Greeter", hello(t)), me = t.backend.bootSync(t.workspaceId).me.id;
    let one = run(t, w.id, { status: "waiting", waitingFor: { blockId: "ask", question: "Go on?", choices: [{ id: "yes", label: "Yes" }], askedIds: [me, "x"], until: null } });
    t.backend.runs = async () => [one];
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect(await screen.findByRole("button", { name: "Yes" })).toBeTruthy();
    one = { ...one, status: "done", waitingFor: null, finishedAt: new Date().toISOString() };
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Yes" })).toBeNull());
  });
  it("runs again with the same list entry and the same answers", async () => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: { questions: [{ id: "why", label: "Why?", type: "text", required: true }] } }, b("tell", "notify", { to: [t.backend.bootSync(t.workspaceId).me.id], title: "Hi" }));
    const w = await live(t, "Ask me", g);
    t.backend.runs = async () => [run(t, w.id, { trigger: { at: "2026-01-01T00:00:00Z", entry: { $entry: "e1", $record: "r1" }, answers: { why: "Quarter end" } } as never, finishedAt: new Date().toISOString() })];
    const sent = vi.fn(async () => ({ started: 1 })); t.backend.runWorkflow = sent as never;
    await open(t, `/crm/workflows/${w.id}/runs`);
    fireEvent.click(await screen.findByRole("button", { name: "Run again" }));
    await waitFor(() => expect(sent).toHaveBeenCalledWith(w.id, { entryIds: ["e1"], answers: { why: "Quarter end" } }));
  });
  it("doesn't say it's still waiting once it's been cancelled, or draw a path it never took", async () => {
    const g = graph({ type: "manual", config: {} }, b("ask", "approval", { question: "Go on?" })), at = new Date().toISOString(), step = { blockId: "ask", at, ok: true, outcome: "waiting" };
    expect([stepLine(g, step), stepLine(g, step, true)]).toEqual(["Waiting for an answer", "Nobody had answered yet."]);
    const h = graph({ type: "manual", config: {} }, b("a", "http_request", {}, { next: "c" }), b("c", "celebrate", {})), failed = run(makeTestCrm(), "w", { status: "failed", steps: [{ blockId: "a", at, ok: false, outcome: "error", error: "No" }] });
    const size = (on: boolean) => runMarks({ ...h, blocks: { ...h.blocks, a: { ...h.blocks.a, continueOnError: on } } }, failed).taken.size;
    expect([size(false), size(true)]).toEqual([1, 2]);
  });
});

describe("running it on a big selection", () => {
  const ids = Array.from({ length: 620 }, (_, i) => `rec-${i}`);
  const sheet = async (t: TestCrm, onClose = () => {}) => {
    render(<RunWorkflow recordIds={ids} src={{ objectId: t.object("companies").id }} onClose={onClose} />, { wrapper: t.Wrapper });
    await act(async () => { await t.engine().act.model(async () => undefined); });
    fireEvent.click(await screen.findByRole("radio", { name: /Greeter/ }));
  };
  it("goes 250 at a time, and after a failure carries on with the rest and nothing twice", async () => {
    const t = makeTestCrm(); await live(t, "Greeter", hello(t));
    const got: string[][] = []; let fail = true;
    t.backend.runWorkflow = (async (_: string, on: { recordIds: string[] }) => {
      if (got.length === 1 && fail) { fail = false; throw new CrmError("OFFLINE", "You're offline."); }
      got.push(on.recordIds); return { started: on.recordIds.length };
    }) as never;
    const closed = vi.fn(); await sheet(t, closed);
    expect(screen.getByText(/250 at a time/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Run on 620/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("250 of 620 started, then it stopped: You're offline.");
    fireEvent.click(screen.getByRole("button", { name: /^Run on 620/ }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(got.map((x) => x.length)).toEqual([250, 250, 120]);
    expect(got.flat()).toEqual(ids);
  });
});

describe("two people in one workflow", () => {
  /** a teammate saves straight to the database: nothing tells this page */
  const teammate = async (t: TestCrm, id: string, draft: WorkflowGraph) => { const look = vi.spyOn(t.engine(), "reloadModel").mockResolvedValue(undefined); await t.backend.saveWorkflow({ id, draft }); await act(async () => { await new Promise((r) => { setTimeout(r, 400); }); }); look.mockRestore(); };
  it("a save never goes over a teammate's: it asks", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    await teammate(t, w.id, hello(t, "Theirs"));
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Mine" } });
    const keepMine = await screen.findByRole("button", { name: "Keep mine" }, { timeout: 3000 });
    expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Theirs");
    fireEvent.click(keepMine);
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Mine"));
  });
  /** somebody else's save gets in just before this page's own, after it looked */
  const crossing = (t: TestCrm, theirs: Parameters<TestCrm["backend"]["saveWorkflow"]>[0]) => {
    const real = t.backend.saveWorkflow.bind(t.backend); let once = true;
    t.backend.saveWorkflow = async (x) => { if (once && x.draft) { once = false; await real(theirs); } return real(x); };
  };
  it("nor when theirs gets in between the look and the save", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    crossing(t, { id: w.id, draft: hello(t, "Theirs") });
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Mine" } });
    const useTheirs = await screen.findByRole("button", { name: "Use theirs" }, { timeout: 3000 });
    expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Theirs");
    fireEvent.click(useTheirs);
    expect(await screen.findByRole("button", { name: /^Theirs/ })).toBeTruthy();
  });
  it("goes again when only its name was changed in between", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    crossing(t, { id: w.id, name: "Welcome" });
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Mine" } });
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Mine"), { timeout: 3000 });
    expect((await stored(t, w.id)).name).toBe("Welcome");
    expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();
  });
  it("follows a teammate at work on it, and says so once", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    await screen.findByRole("button", { name: /^Say hello/ });
    for (const [i, title] of ["Theirs", "Theirs still", "Theirs again"].entries()) {
      act(() => t.engine().receive({ type: "workflow", workflow: { ...w, draft: hello(t, title), updatedAt: new Date(Date.now() + 1000 * (i + 1)).toISOString() } }));
      expect(await screen.findByRole("button", { name: new RegExp(`^${title}\\b`) })).toBeTruthy();
    }
    expect(screen.getAllByText(/Someone else changed Greeter/)).toHaveLength(1);
    // one that took longer to get here than a later one is left out
    act(() => t.engine().receive({ type: "workflow", workflow: { ...w, draft: hello(t, "Older") } }));
    expect(screen.queryByRole("button", { name: /^Older/ })).toBeNull();
  });
  it("publishing never sends out a change nobody here has seen", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    await teammate(t, w.id, hello(t, "Theirs"));
    fireEvent.click(await screen.findByRole("button", { name: /^Publish/ }));
    expect(await screen.findByText(/nothing was published. Look it over first/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: /^Theirs/ })).toBeTruthy();
    expect((await stored(t, w.id)).published).toBeNull();
  });
});

describe("what to use when a value's empty", () => {
  it("can have spaces in it", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const g = hello(t), got = vi.fn(), tokens = tokensAt(g, "task", seen);
    render(<ValueText value="Hi {{trigger.record.name}}" onChange={got} tokens={tokens} words={() => "Name"} label="Title" />);
    fireEvent.click(document.querySelector("[data-token]")!);
    const box = await screen.findByLabelText<HTMLInputElement>("If it's empty, use");
    fireEvent.change(box, { target: { value: "our " } });
    expect(box.value).toBe("our ");
    fireEvent.change(box, { target: { value: "our friend" } });
    expect(got).toHaveBeenLastCalledWith("Hi {{trigger.record.name|our friend}}");
  });
});

describe("what was written by something other than this editor", () => {
  it("one stage on its own reads like a list of one", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const stage = t.attr("deals", "stage"), won = stage.config.options!.find((o) => o.title === "Won")!;
    const g = graph({ type: "value_changed", config: { objectId: t.object("deals").id, attributeId: stage.id, to: won.id } });
    expect(triggerSummary(g, seen)).toContain("becomes Won");
  });
});

describe("a run that's been put off", () => {
  it("says a step is tried again when no delay was reached, and gives the time", async () => {
    const t = makeTestCrm(), w = await live(t, "Greeter", hello(t));
    t.backend.runs = async () => [run(t, w.id, { status: "waiting", resumeAt: "2027-01-07T09:10:00.000Z" })];
    await open(t, `/crm/workflows/${w.id}/runs`);
    expect((await screen.findAllByText(/couldn't finish yet, so Kanbo tries it again/))[0]!.textContent).toMatch(/Next try: Thu,? 7 Jan/);
    expect(screen.queryByText(/paused at a delay/)).toBeNull();
  });
});

describe("a number box", () => {
  it("shows what an undo puts back, even with the cursor in it", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const g = hello(t), f = BLOCKS.create_task.fields.find((x) => x.key === "dueDays")!;
    const box = (v: unknown) => <Fields fields={[f]} config={{ dueDays: v }} onChange={() => undefined} graph={g} tokens={[]} problems={[]} workflowId="w" />;
    const { rerender } = render(box(3), { wrapper: t.Wrapper }), input = screen.getByRole<HTMLInputElement>("textbox", { name: "Due in (days)" });
    input.focus(); fireEvent.change(input, { target: { value: "12" } });
    rerender(box(12)); expect(input.value).toBe("12");
    rerender(box(3)); expect(input.value).toBe("3");
  });
});

describe("a kind of activity", () => {
  const visit = async (t: TestCrm) => t.backend.saveActivityKind({ name: "Shop visit", icon: "pin", color: "green", attributes: [{ id: "desks", title: "Desks counted", type: "number" }] });
  it("is named on its card and in the list before its panel is ever opened, with its details to use", async () => {
    const t = makeTestCrm(), k = await visit(t);
    const w = await live(t, "Visits", graph({ type: "activity_logged", config: { kindId: k.id } }, b("note", "create_note", { record: "{{trigger.record}}", title: "Desks: {{activity.values.desks}}" })));
    await open(t, "/crm/workflows");
    expect(await screen.findByText(/Shop visit, on any record/)).toBeTruthy(); cleanup();
    await open(t, `/crm/workflows/${w.id}`);
    expect(await screen.findByText("Shop visit, on any record")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Trigger: Activity logged/ }));
    expect((await screen.findByText("Later steps can use")).parentElement!.textContent).toContain("Desks counted");
  });
  it("that's put away is said to be, as it can never start", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const k = await visit(t), g = graph({ type: "activity_logged", config: { kindId: k.id } }, b("note", "create_note", { record: "{{trigger.record}}", title: "Hello" }));
    expect(validate(g, seen, [k])).toEqual([]);
    expect(validate(g, seen, [{ ...k, archived: true }]).map((p) => p.message)).toEqual(["Nobody can log “Shop visit” now, so this never starts. Choose another kind."]);
  });
});

describe("what a step found", () => {
  it("shows web pages as links and tasks as a list, never as code", async () => {
    const t = makeTestCrm();
    render(<><Data v={[{ url: "https://www.acme.com/about", title: "About Acme" }]} /><Data v={[{ id: "1", title: "Ring them", due: "2027-01-20", done: false, assignee: "Dana" }]} /></>, { wrapper: t.Wrapper });
    const a = screen.getByRole<HTMLAnchorElement>("link", { name: "About Acme" });
    expect([a.href, a.rel, a.nextElementSibling!.textContent]).toEqual(["https://www.acme.com/about", "noopener noreferrer", "acme.com"]);
    expect(screen.getByText("Ring them").textContent).toContain("Due 20 Jan 2027, Dana");
    expect(document.querySelector("pre")).toBeNull();
  });
  it("says so when research found nothing", () => {
    const g = graph({ type: "manual", config: {} }, b("look", "web_research", {}));
    expect(stepLine(g, { blockId: "look", at: "", ok: true, outcome: "next", output: { text: "", sources: [], links: "" } })).toBe("Found nothing it could show a source for.");
  });
});

describe("a date from a step", () => {
  const picks = async (spoken: boolean) => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const got = vi.fn(), tokens = tokensAt(hello(t), "task", seen);
    render(<ValueText spoken={spoken} value="On " onChange={got} tokens={tokens} words={(p) => p} label="Title" />);
    fireEvent.click(screen.getByRole("button", { name: "Insert a value into title" }));
    fireEvent.click(await screen.findByRole("option", { name: /^When/ }));
    await waitFor(() => expect(got).toHaveBeenCalled());
    return got.mock.calls.slice(-1)[0]![0] as string;
  };
  it("goes into a title written out, and into data as it is", async () => {
    expect(await picks(true)).toContain("{{trigger.at|date}}"); cleanup();
    expect(await picks(false)).toContain("{{trigger.at}}");
  });
});

describe("with no connection", () => {
  it("says at once that it isn't saved, and saves by itself when it's back", async () => {
    const t = makeTestCrm(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) });
    await open(t, `/crm/workflows/${w.id}`);
    const line = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: "Mine" } });
    expect((await screen.findByText(/You're offline, so this isn't saved yet/, {}, { timeout: 3000 })).textContent).toContain("safe on this page");
    line.mockReturnValue(true); window.dispatchEvent(new Event("online"));
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.title).toBe("Mine"));
    await waitFor(() => expect(screen.queryByText(/You're offline/)).toBeNull());
  });
});

describe("testing a web request", () => {
  it("shows the body as it will be sent, and says when it isn't valid JSON", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const o = t.object("deals"), value = t.attr("deals", "value"), { saved: [rec] } = await t.backend.saveRecords(o.id, [{ values: { [t.attr("deals", "name").id]: 'The "Big" one', [value.id]: 42000 } }]);
    const go = async (config: Record<string, unknown>) => {
      const g = graph({ type: "record_created", config: { objectId: o.id } }, b("send", "http_request", { method: "POST", url: "https://a.example/in", ...config })), got = await dryRun({ graph: g, crm: seen, workflowId: "w", ...testTrigger(g, seen, { record: rec }) });
      return { note: got.notes.get(0)!, body: (await stepInput(g, got.run, 0, got.reader.read)).body };
    };
    const good = await go({ body: '{"name":"{{trigger.record.name}}",\n "value":{{trigger.record.value}}}' });
    expect(good.note).toBe('Would send POST to https://a.example/in with {"name":"The \\"Big\\" one", "value":42000}. Nothing was sent, so its answer is empty here.');
    expect(JSON.parse(String(good.body))).toEqual({ name: 'The "Big" one', value: 42000 });
    expect((await go({ body: '{"name": {{trigger.record.name}}' })).note).toMatch(/^This body isn't valid JSON, so the service may refuse it\. .*Would send POST to https:\/\/a\.example\/in with \{"name": /);
    // a form isn't meant to be JSON, and a GET has no body
    expect((await go({ body: "name={{trigger.record.name}}", headers: [{ key: "Content-Type", value: "application/x-www-form-urlencoded" }] })).note).toBe('Would send POST to https://a.example/in with name=The%20%22Big%22%20one. Nothing was sent, so its answer is empty here.');
    expect((await go({ method: "GET", body: "{" })).note).toBe("Would send GET to https://a.example/in. Nothing was sent, so its answer is empty here.");
    expect((await go({ body: "" })).note).toBe("Would send POST to https://a.example/in. Nothing was sent, so its answer is empty here.");
  });
  it("says in a run what the service answered, and what its answer was when it refused", async () => {
    const g = graph({ type: "manual", config: {} }, b("send", "http_request", { url: "https://a.example/in" }), b("tell", "notify", { title: "It said {{steps.send.status}}" })), at = new Date().toISOString();
    expect(stepLine(g, { blockId: "send", at, ok: true, outcome: "next", output: { status: 201, json: null, body: "" } })).toBe("Answered 201");
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const no = { blockId: "send", at, ok: false, outcome: "error", error: "The service answered with 404: there's nothing at this address.", output: { status: 404, json: null, body: "No" } };
    expect((await stepInput(g, run(t, "w", { steps: [no, { blockId: "tell", at, ok: true, outcome: "next" }] }), 1, makeReader(seen).read)).title).toBe("It said 404");
  });
  it("shows what somebody answered to a question, wherever a step used it", async () => {
    const t = makeTestCrm(); await open(t, "/crm/workflows");
    const g = graph({ type: "manual", config: { questions: [{ id: "why", label: "Why?", type: "text" }] } }, b("tell", "notify", { to: [seen.me.id], title: "Because {{answers.why}}" })), got = await dryRun({ graph: g, crm: seen, workflowId: "w", ...testTrigger(g, seen, { answers: { why: "it's March" } }) });
    expect((await stepInput(g, got.run, 0, got.reader.read)).title).toBe("Because it's March");
  });
});

describe("an email a run put in the outbox", () => {
  const at = new Date().toISOString(), ID = "0b6a4c1e-0000-4000-8000-00000000000", soon = (min: number) => new Date(Date.now() + min * 60_000);
  const mail = (n: number, more: object) => ({ id: `${ID}${n}`, status: "queued", to: ["ann@acme.example"], sendAt: at, sentAt: null, error: null, ...more }) as never;
  const page = async (rows: never[]) => {
    const t = makeTestCrm(), g = graph({ type: "manual", config: {} }, b("m0", "send_email", {}, { next: "m1" }), b("m1", "send_email", {})), w = await live(t, "Mailer", hello(t));
    t.backend.workflowVersions = (async () => [{ version: 7, graph: g }]) as never;
    t.backend.runs = async () => [run(t, w.id, { version: 7, finishedAt: at, steps: [0, 1].map((n) => ({ blockId: `m${n}`, at, ok: true, outcome: "next", output: { email: `${ID}${n}`, to: "ann@acme.example" } })) })];
    const asked = vi.fn(async (_q?: object) => rows); t.backend.outbox = asked as never;
    await open(t, `/crm/workflows/${w.id}/runs`);
    await waitFor(() => expect(asked).toHaveBeenCalledWith({ ids: [`${ID}0`, `${ID}1`], limit: 2 }));
    return within(document.querySelector<HTMLElement>(".kcw-steps")!).getAllByRole("button", { name: /^Send email/ });
  };
  it("says it's queued and when it's due, or when it went, and never Done", async () => {
    const [a, b2] = await page([mail(0, { sendAt: soon(5).toISOString() }), mail(1, { status: "sent", sentAt: at })]);
    const time = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    await waitFor(() => expect(a!.textContent).toMatch(new RegExp(`Queued, due (about|tomorrow,) ${time(soon(5))}|Queued, due (about|tomorrow,) `)));
    expect(b2!.textContent).toContain(`Sent ${time(new Date(at))}`);
    fireEvent.click(a!);
    fireEvent.click(await screen.findByRole("button", { name: "Open the outbox" }));
    await waitFor(() => expect(window.location.pathname).toBe("/crm/emails/outbox"));
  });
  it("says why one didn't go, and claims nothing about one that isn't yours to see", async () => {
    const [a, b2] = await page([mail(0, { status: "failed", error: "Google refused this address." })]);
    await waitFor(() => expect(a!.textContent).toContain("Not sent: Google refused this address."));
    expect(a!.querySelector("[data-bad]")).toBeTruthy();
    expect(b2!.textContent).toContain("Passed to the outbox");
    fireEvent.click(b2!);
    expect(await screen.findByText("Addressed to")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open the outbox" })).toBeNull();
    expect(document.querySelector(".kcw-steps")!.textContent).not.toMatch(/Sent to|Done/);
  });
  it("is described as waiting its turn before anyone relies on it", () => { expect(BLOCKS.send_email.description).toContain("at least 5 minutes apart"); });
});

describe("a workflow that sets itself off", () => {
  const said = /can set itself off again and again\. Kanbo stops it after 5 in a row/;
  it("is warned about beside the step that does it, without keeping it from being published", async () => {
    const t = makeTestCrm(), companies = t.object("companies").id, name = t.attr("companies", "name").id, on = { type: "record_updated" as const, config: { objectId: companies } };
    const g = graph(on, { ...b("ai", "ai_prompt", { prompt: "Say more" }, { next: "up" }), title: "Think" }, { ...b("up", "update_record", { values: { [name]: "{{steps.ai.text}}" } }), title: "Write it" });
    const w = await t.backend.saveWorkflow({ name: "Round", draft: g });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Write it/ }));
    expect(await screen.findByText(said)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Think/ }));
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Publish and turn on" }));
    expect(await screen.findByRole("switch", { name: "Round is on" })).toBeTruthy();
  });
  it("says so on the run Kanbo stopped, and in the list of runs", async () => {
    const t = makeTestCrm(), w = await live(t, "Greeter", hello(t)), at = new Date().toISOString();
    t.backend.runs = async () => [run(t, w.id, { finishedAt: at, note: "It was the fifth run in a row." }), run(t, w.id, { id: "r2", finishedAt: at })];
    await open(t, `/crm/workflows/${w.id}/runs?run=r1`);
    expect((await screen.findByText("It was the fifth run in a row.")).className).toBe("kcw-bad");
    expect([...document.querySelectorAll(".kcw-run-sub")].map((x) => x.textContent!.split(",")[1])).toEqual([" with a note", " took under 1s"]);
  });
});

describe("where a task goes", () => {
  it("can be another of Kanbo's projects, named on the step's card, in a test and in the run", async () => {
    const t = makeTestCrm(), [one, two] = await t.backend.taskProjects(), w = await t.backend.saveWorkflow({ name: "Greeter", draft: hello(t) }), card = () => screen.getByRole("button", { name: /^Say hello/ });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Project: The CRM's tasks" }));
    const from = await screen.findByRole("dialog", { name: "Project" });
    expect(within(from).getAllByRole("option").map((x) => x.textContent)).toEqual(expect.arrayContaining([expect.stringContaining(one.name), expect.stringContaining(two.name)]));
    fireEvent.click(within(from).getByRole("option", { name: new RegExp(one.name) }));
    expect(await screen.findByRole("button", { name: `Project: ${one.name}` })).toBeTruthy();
    await waitFor(() => expect(card().textContent).toContain(`, in ${one.name}`));
    const g = graph({ type: "manual", config: {} }, b("task", "create_task", { title: "Say hello", projectId: one.id })), got = await dryRun({ graph: g, crm: seen, workflowId: w.id, ...testTrigger(g, seen, {}) });
    expect(got.notes.get(0)).toBe(`Would add the task “Say hello” to ${one.name}.`);
    cleanup();
    await waitFor(async () => expect((await stored(t, w.id)).draft.blocks.task.config.projectId).toBe(one.id));
    // and what a run's step was given
    await t.backend.publishWorkflow(w.id);
    const at = new Date().toISOString(); t.backend.runs = async () => [run(t, w.id, { finishedAt: at, steps: [{ blockId: "task", at, ok: true, outcome: "next", output: { task: "t1", title: "Say hello", due: null } }] })];
    await open(t, `/crm/workflows/${w.id}/runs?run=r1`);
    fireEvent.click((await screen.findAllByRole("button", { name: /^Say hello/ }))[0]);
    expect((await screen.findByText("Project")).closest("div,dl")!.textContent).toContain(one.name);
  });
  it("is said to need another choice once it isn't there any more, and can be cleared", async () => {
    const t = makeTestCrm(), d = hello(t), w = await t.backend.saveWorkflow({ name: "Greeter", draft: { ...d, blocks: { task: { ...d.blocks.task, config: { ...d.blocks.task.config, projectId: "p-gone" } } } } });
    await open(t, `/crm/workflows/${w.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    expect(await screen.findByRole("button", { name: "Project: A project you can't add tasks to" })).toBeTruthy();
    expect(await screen.findByText("You can't add tasks to that project, or it isn't there any more. Choose another.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear project" }));
    expect(await screen.findByRole("button", { name: "Project: The CRM's tasks" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/You can't add tasks to that project/)).toBeNull());
  });
});

describe("a workflow somebody starts by hand", () => {
  it("has Run now in plain sight once it's live, and not while it's off", async () => {
    const t = makeTestCrm(), me = t.backend.bootSync(t.workspaceId).me.id;
    const w = await live(t, "By hand", graph({ type: "manual", config: {} }, b("tell", "notify", { to: [me], title: "Hi" })));
    await open(t, `/crm/workflows/${w.id}`);
    expect(await screen.findByRole("button", { name: "Run now" })).toBeTruthy();
    await act(async () => { await seen.act.model((x) => x.saveWorkflow({ id: w.id, enabled: false })); });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Run now" })).toBeNull());
  });
});
