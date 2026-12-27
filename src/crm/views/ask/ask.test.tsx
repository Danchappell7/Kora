import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskAction, AskReply } from "../../data/backend";
import { CrmError } from "../../data/backend";
import { wave3State } from "../../data/demoWave3";
import { makeTestCrm, type TestCrm, type TestCrmOptions } from "../../data/testkit";
import { askNext } from "../../shell/prefs";
import { Markdown } from "./markdown";

const overlays = { peekRecord: vi.fn(), createRecord: vi.fn(), compose: vi.fn(), newTask: vi.fn(), openMeeting: vi.fn(), target: vi.fn() };
vi.mock("../../shell/overlays", () => ({ useOverlays: () => overlays }));
import { AskPage as Page } from "./AskPage";
import { useCrmRoute } from "../../router";
const AskPage = (_: { route: { page: "ask" } }) => <Page route={useCrmRoute() as { page: "ask" }} />;

let t: TestCrm;
const open = (opts: TestCrmOptions = {}) => {
  t = makeTestCrm({ workspaceId: "ws-foundrise", ...opts });
  return render(<AskPage route={{ page: "ask" }} />, { wrapper: t.Wrapper as (p: { children: ReactNode }) => JSX.Element });
};
const box = () => screen.getByRole("textbox", { name: "Ask about your CRM" });
const say = (q: string) => { fireEvent.change(box(), { target: { value: q } }); fireEvent.keyDown(box(), { key: "Enter" }); };
const answering = (r: Partial<AskReply>) => vi.spyOn(t.backend, "ask").mockResolvedValue({ text: "Here you go.", records: [], actions: [], ...r });
const suggesting = async (a: AskAction) => { answering({ actions: [a] }); say("Do something"); await screen.findByText(a.label); };

beforeEach(() => { sessionStorage.clear(); window.history.replaceState({}, "", "/crm/ask"); for (const f of Object.values(overlays)) f.mockReset(); });
afterEach(cleanup);

describe("asking", () => {
  it("sends the conversation so far, and shows the answer with its records", async () => {
    open();
    const deal = (await t.backend.records(t.object("deals").id))[0]!;
    const ask = answering({ text: `The biggest is **[${deal.name}](record:${deal.id})**.`, records: [deal.id] });
    say("Biggest deal?");
    expect(await screen.findByText(/The biggest is/)).toBeInTheDocument();
    const chips = await screen.findAllByRole("link", { name: new RegExp(deal.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
    fireEvent.click(chips[0]);
    expect(overlays.peekRecord).toHaveBeenCalledWith(deal.id, undefined);
    say("And the next?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][0].map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
  it("doesn't list a record twice, and copies names without ids", async () => {
    open();
    const [a, b] = await t.backend.records(t.object("deals").id);
    answering({ text: `Look at [${a!.name}](${a!.id}).`, records: [a!.id, b!.id] });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    say("Which one?");
    const list = await screen.findByRole("group", { name: "Records in this answer" });
    await waitFor(() => expect(within(list).getAllByRole("link")).toHaveLength(1));
    expect(within(list).getByRole("link")).toHaveTextContent(b!.name);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(`Look at ${a!.name}.`);
  });
  it("a follow-up knows what was suggested and what came of it", async () => {
    open();
    await suggesting({ kind: "create_task", title: "Ring them", dueDate: null, assigneeId: null, recordIds: [], label: "Add a task" });
    fireEvent.click(screen.getByRole("button", { name: "Create the task" }));
    expect(await screen.findByText("Task created")).toBeInTheDocument();
    const ask = answering({ text: "Right." });
    say("And one for Theo");
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(ask.mock.calls[ask.mock.calls.length - 1][0][1].text).toContain("(Suggested: Add a task, done.)");
  });
  it("offers questions about this workspace's own records, and asks one on a click", async () => {
    open();
    const ask = answering({});
    const deals = t.object("deals").plural.toLowerCase();
    fireEvent.click(screen.getAllByRole("button", { name: new RegExp(deals) })[0]);
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][0][0].text).toContain(deals);
  });
  it("Stop drops the answer still on its way; Try again asks the same thing", async () => {
    open();
    const wait = t.backend.hold("ask");
    say("Slow one");
    await wait.reached;
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(screen.getByText("Stopped.")).toBeInTheDocument();
    await act(async () => { wait.release(); await new Promise((r) => setTimeout(r, 5)); });
    expect(screen.queryByText("Kanbo answered:")).not.toBeInTheDocument();
    const ask = answering({ text: "Second time lucky." });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Second time lucky.")).toBeInTheDocument();
    expect(ask.mock.calls[0][0]).toEqual([{ role: "user", text: "Slow one" }]);
    expect(screen.queryByText("Stopped.")).not.toBeInTheDocument();
  });
  it("a failure keeps the question and says what went wrong", async () => {
    open();
    t.backend.failNext("ask", new CrmError("UNKNOWN", "You've reached today's limit for AI. It resets at midnight."));
    say("Anything new?");
    expect(await screen.findByText(/today's limit/)).toBeInTheDocument();
    expect(screen.getByText("Anything new?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
  it("is still there after leaving the page, and after starting a new one it's in the list", async () => {
    const { unmount } = open();
    answering({ text: "Forty-two." });
    say("How many?");
    await screen.findByText("Forty-two.");
    unmount();
    render(<AskPage route={{ page: "ask" }} />, { wrapper: t.Wrapper });
    expect(screen.getByText("Forty-two.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("Forty-two.")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Your chats" }));
    fireEvent.click(await screen.findByRole("link", { name: "How many?" }));
    expect(await screen.findByText("Forty-two.")).toBeInTheDocument();
    expect(await t.backend.chats()).toHaveLength(1);
  });
  it("a chat that couldn't be saved says so, and starting again can be undone", async () => {
    open();
    answering({ text: "Forty-two." });
    t.backend.failNext("saveChat", new CrmError("OFFLINE", "You're offline."));
    say("How many?");
    expect(await screen.findByText(/This chat isn’t saved yet. You're offline./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    expect(screen.getByText("Forty-two.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save it now" }));
    await waitFor(async () => expect(await t.backend.chats()).toHaveLength(1));
    expect(screen.queryByText(/isn’t saved yet/)).not.toBeInTheDocument();
  });
  it("asks a question handed over from the command palette, whether or not it was open", async () => {
    askNext("From the palette");
    open();
    expect(await screen.findByText("From the palette")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument());
    act(() => askNext("And another"));
    expect(await screen.findByText("And another")).toBeInTheDocument();
  });
  it("says when it isn't switched on, and never calls out", async () => {
    askNext("Kept for later");
    open({ functions: false });
    const ask = vi.spyOn(t.backend, "ask");
    expect(screen.getByText(/Email, AI and automations switch on once setup is finished/)).toBeInTheDocument();
    expect(box()).toBeDisabled();
    expect(box()).toHaveValue("Kept for later");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("what it suggests doing", () => {
  it("changes nothing until the button is pressed, then once", async () => {
    open();
    const deal = (await t.backend.records(t.object("deals").id))[0]!, value = t.attr("deals", "value");
    const save = vi.spyOn(t.backend, "saveRecords");
    await suggesting({ kind: "update_record", recordId: deal.id, values: { [value.id]: 98765 }, label: "Raise the value" });
    const card = screen.getByRole("region", { name: "Raise the value" });
    expect(await within(card).findByText(/98,765/)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    const go = within(card).getByRole("button", { name: "Make the change" });
    fireEvent.click(go); fireEvent.click(go);
    expect(await within(card).findByText("Changed")).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
    expect((await t.backend.records(t.object("deals").id)).find((r) => r.id === deal.id)!.values[value.id]).toBe(98765);
  });
  it("only ever writes values it has shown", async () => {
    open();
    const deal = (await t.backend.records(t.object("deals").id))[0]!, value = t.attr("deals", "value");
    const save = vi.spyOn(t.backend, "saveRecords");
    await suggesting({ kind: "update_record", recordId: deal.id, values: { [value.id]: 5, "not-an-attribute": "surprise" }, label: "Change it" });
    fireEvent.click(await screen.findByRole("button", { name: "Make the change" }));
    await screen.findByText("Changed");
    expect(JSON.stringify(save.mock.calls[0])).not.toContain("surprise");
  });
  it("a task can be put right first, and says so if it can't be saved", async () => {
    open();
    const save = vi.spyOn(t.backend, "saveTask");
    await suggesting({ kind: "create_task", title: "Ring them", dueDate: "2027-01-04", assigneeId: null, recordIds: [], label: "Add a task" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Ring Priya" } });
    t.backend.failNext("saveTask", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: "Create the task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline.");
    expect(screen.getByLabelText("Task")).toHaveValue("Ring Priya");
    fireEvent.click(screen.getByRole("button", { name: "Create the task" }));
    expect(await screen.findByText("Task created")).toBeInTheDocument();
    expect(save.mock.calls[save.mock.calls.length - 1][0]).toMatchObject({ title: "Ring Priya", dueDate: "2027-01-04" });
  });
  it("adding somebody who asked to be forgotten is asked first, and No leaves the suggestion waiting", async () => {
    open();
    const people = t.object("people").id, mail = "wren@abara.example", save = vi.spyOn(t.backend, "saveRecords");
    wave3State(t.backend.space).forgotten.add(mail);
    await suggesting({ kind: "create_record", objectId: people, values: { [t.attr("people", "email_addresses").id]: [mail] }, label: "Add Wren" });
    const card = within(screen.getByRole("region", { name: "Add Wren" })), go = () => fireEvent.click(card.getByRole("button", { name: /^(Add|Create)/ })), answer = async (name: string) => fireEvent.click(within(await screen.findByRole("dialog", { name: "Add them back?" })).getByRole("button", { name }));
    go(); await answer("Don't add them");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add them back?" })).toBeNull()); expect(save).not.toHaveBeenCalled();
    await waitFor(() => expect(card.getByRole("button", { name: /^(Add|Create)/ })).not.toHaveAttribute("aria-busy"));
    go(); await answer("Add them back");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });
  it("an email only opens as a draft", async () => {
    open();
    const send = vi.spyOn(t.backend, "sendEmail");
    await suggesting({ kind: "draft_email", recordId: null, subject: "Next steps", body: "Hello", label: "Write to them" });
    fireEvent.click(screen.getByRole("button", { name: "Open the draft" }));
    expect(overlays.compose).toHaveBeenCalledWith({ subject: "Next steps", body: "Hello" });
    expect(send).not.toHaveBeenCalled();
  });
  it("dismissing can be undone, and does nothing else", async () => {
    open();
    const save = vi.spyOn(t.backend, "saveNote"), who = (await t.backend.records(t.object("companies").id))[0]!;
    await suggesting({ kind: "create_note", recordId: who.id, title: "Call notes", text: "- Likes tea", label: "Save a note" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Save a note")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    expect(screen.getByText("Save a note")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    // shown as it will read, and there to open once it's saved
    expect(screen.getByText("Likes tea").closest("li")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save the note" }));
    expect(await screen.findByRole("link", { name: "See the note" })).toHaveAttribute("href", expect.stringMatching(/^\/crm\/notes\/.+/));
    expect((await t.backend.notes({ recordId: who.id })).find((n) => n.title === "Call notes")?.text).toBe("Likes tea");     // its words, to search and show in a list
  });
});

describe("answers", () => {
  const html = (text: string) => render(<Markdown text={text} />).container;
  it("draws lists, tables and headings", () => {
    const c = html("## Deals\n1. One\n   - inside\n2. Two\n\n| Deal | Value |\n|---|--:|\n| **A** | £1,000 |\n\nDone, *really*.");
    expect(c.querySelector("h3")).toHaveTextContent("Deals");
    expect(c.querySelectorAll("ol > li")).toHaveLength(2);
    expect(c.querySelector("ol ul li")).toHaveTextContent("inside");
    expect(c.querySelectorAll("table tbody td")).toHaveLength(2);
    expect(c.querySelector("em")).toHaveTextContent("really");
  });
  it("never turns an answer into HTML, or a script into a link", () => {
    const c = html('<img src=x onerror=alert(1)> [click](javascript:alert(1)) [data](data:text/html,hi) ![pic](https://example.com/x.png?d=1) [ok](https://example.com)');
    expect(c.querySelector("img, script")).toBeNull();
    const links = [...c.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links.every((h) => h!.startsWith("https://example.com"))).toBe(true);
    expect(c.textContent).toContain("<img src=x");
    expect(c.textContent).toContain("click");
  });
  it("leaves odd text alone and always finishes", () => {
    for (const s of ["**", "* ", "|", "```", "a_b_c and 2*3*4", "1.", "> ", "- \n- ", "_".repeat(5000), "[".repeat(3000)]) expect(() => html(s)).not.toThrow();
    expect(html("snake_case_name and 2 * 3 * 4").querySelector("em")).toBeNull();
  });
});
