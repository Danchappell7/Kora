/* The CRM on a tablet that's turned round: what's half typed is still there. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { screenOf } from "../test/screen";
import { DEFAULT_SEQUENCE_SETTINGS } from "../../supabase/functions/_shared/crm/sequence";
import { makeTestCrm } from "./data/testkit";
import { useCrmRoute } from "./router";
import { OverlaysProvider } from "./shell/overlays";
import { dock } from "./views/email/drafts";
import { EmailsPage } from "./views/email/EmailsPage";
import { RecordPage } from "./views/record/RecordPage";
import { SequencesPage } from "./views/sequences/SequencesPage";
import { WorkflowsPage } from "./views/workflows/WorkflowsPage";

vi.mock("../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

/** the room the page has beside the sidebar, which the record's page measures itself */
let room = 0; const watching = new Set<() => void>();
class Watch { constructor(private fn: () => void) {} observe() { watching.add(this.fn); } unobserve() {} disconnect() { watching.delete(this.fn); } }
let page: ReturnType<typeof screenOf>;
const roomAt = (width: number) => (width < 800 ? width : width - 236);
const at = (width: number) => { page = screenOf(width); room = roomAt(width); };
const turn = (width: number) => { room = roomAt(width); page.turn(width); act(() => { for (const fn of [...watching]) fn(); }); };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); dock.reset(); watching.clear();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", Watch);
  vi.spyOn(window.HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => room);
});
afterEach(() => { cleanup(); page.back(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

function Here() {
  const r = useCrmRoute();
  return r.page === "emails" ? <EmailsPage route={r} /> : r.page === "workflows" ? <WorkflowsPage route={r} /> : r.page === "sequences" ? <SequencesPage route={r} /> : r.page === "record" ? <RecordPage route={r} /> : <p>somewhere else</p>;
}
const show = (t: ReturnType<typeof makeTestCrm>, path: string) => {
  window.history.replaceState({}, "", path);
  return render(<OverlaysProvider idle={false}><Here /></OverlaysProvider>, { wrapper: t.Wrapper });
};
const WORDS = "half a thought";

describe("a record", () => {
  // upright its details are a tab, on its side they're beside the page: two places, and the field being written in is in one of them
  it.each([[820, 1180], [1180, 820]])("keeps a half-written comment and the cursor from %i to %i and back", async (from, to) => {
    at(from); const t = makeTestCrm(), r = t.record("Castleford Homes");
    show(t, `/crm/o/companies/${r.id}/comments`);
    const box = (await screen.findAllByRole("textbox")).find((x) => x.tagName === "TEXTAREA" || x.getAttribute("contenteditable") === "true")!;
    act(() => box.focus()); fireEvent.change(box, { target: { value: WORDS } });
    for (const w of [to, from]) { turn(w); expect(box.isConnected, `at ${w}`).toBe(true); expect(box).toHaveValue(WORDS); expect(box).toHaveFocus(); }
  });
  it("takes the other layout once nobody's writing", async () => {
    at(1180); const t = makeTestCrm(), r = t.record("Castleford Homes");
    show(t, `/crm/o/companies/${r.id}/comments`);
    const beside = () => screen.queryByRole("complementary", { name: "Details and comments" });
    const box = (await screen.findAllByRole("textbox")).find((x) => x.tagName === "TEXTAREA")!;
    act(() => box.focus()); turn(820);
    expect(beside()).toBeTruthy();
    act(() => box.blur());
    await waitFor(() => expect(beside()).toBeNull());
  });
  it("takes it straight away when nobody was", async () => {
    at(1180); const t = makeTestCrm(), r = t.record("Castleford Homes");
    show(t, `/crm/o/companies/${r.id}`);
    await screen.findByRole("complementary", { name: "Details and comments" });
    turn(820);
    expect(screen.queryByRole("complementary", { name: "Details and comments" })).toBeNull();
  });
});

describe("a workflow's step", () => {
  // beside the canvas on a wide screen, in a sheet over it on a narrow one: rebuilt, and still open with the same words
  it.each([[820, 1180], [1180, 820], [744, 820]])("stays open with its half-written name from %i to %i and back", async (from, to) => {
    at(from); const t = makeTestCrm();
    const w = await t.backend.saveWorkflow({ name: "Greeter", draft: { trigger: { type: "record_action", config: { objectId: t.object("companies").id } }, first: "task",
      blocks: { task: { id: "task", type: "create_task", title: "Say hello", config: { title: "Say hello", record: "{{trigger.record}}" }, next: {} } } } });
    show(t, `/crm/workflows/${w.id}`); await act(async () => { await t.engine().reloadModel(); });
    fireEvent.click(await screen.findByRole("button", { name: /^Say hello/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Step name" }), { target: { value: WORDS } });
    for (const width of [to, from]) { turn(width); expect(await screen.findByRole("textbox", { name: "Step name" })).toHaveValue(WORDS); }
  });
});

describe("a sequence", () => {
  it.each([[820, 744], [744, 820]])("keeps a name that's being changed from %i to %i and back", async (from, to) => {
    at(from); const t = makeTestCrm();
    const s = await t.backend.saveSequence({ name: "Win back", steps: [{ id: "a", delayDays: 0, subject: "Hello", body: "Hi there", reply: false }], settings: DEFAULT_SEQUENCE_SETTINGS, access: { workspace: 2, members: {} }, enabled: false });
    show(t, `/crm/sequences/${s.id}`); await act(async () => { await t.engine().reloadModel(); });
    const name = await screen.findByDisplayValue("Win back");
    act(() => name.focus()); fireEvent.change(name, { target: { value: WORDS } });
    for (const w of [to, from]) { turn(w); expect(name.isConnected).toBe(true); expect(name).toHaveValue(WORDS); expect(name).toHaveFocus(); }
  });
});

describe("the emails", () => {
  it("show the list or the email beside the sidebar on a tablet held upright, and both on its side", async () => {
    at(820); const t = makeTestCrm(); show(t, "/crm/emails");
    const list = () => screen.queryByRole("group", { name: "Conversations" });
    await waitFor(() => expect(list()!.querySelectorAll(".kce-row-main").length).toBeGreaterThan(3));
    fireEvent.click(list()!.querySelectorAll(".kce-row-main")[1]);
    const email = await screen.findByRole("article");
    expect(screen.getByRole("button", { name: "Back to the list" })).toBeTruthy();
    turn(1180);
    expect(screen.getByRole("article")).toBe(email); expect(list()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to the list" })).toBeNull();
    turn(820);
    expect(screen.getByRole("article")).toBe(email); expect(within(email).getByRole("heading", { level: 2 })).toBeTruthy();
  });
});
