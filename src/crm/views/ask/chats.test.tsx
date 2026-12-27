import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskReply } from "../../data/backend";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm, type TestCrmOptions } from "../../data/testkit";
import { go, useCrmRoute, type CrmRoute } from "../../router";
import type { ActionTarget } from "../../shell/overlays";

const overlays = { peekRecord: vi.fn(), createRecord: vi.fn(), compose: vi.fn(), openMeeting: vi.fn(), target: vi.fn<() => ActionTarget | null>() };
vi.mock("../../shell/overlays", () => ({ useOverlays: () => overlays }));
import { AskPage } from "./AskPage";
import { AskPanel, type AskPanelProps } from "./AskPanel";
import { whenGroup } from "./ChatList";
import { contextOf, fillPrompt } from "./context";
import { crmTarget } from "./links";
import { linkedIn, Markdown } from "./markdown";
import { fromSaved, joined, safeSources, toSaved } from "./session";

let t: TestCrm;
const wrap = () => t.Wrapper as (p: { children: ReactNode }) => JSX.Element;
const at = (path: string) => window.history.replaceState({}, "", path);
function Page() { const r = useCrmRoute(); return r.page === "ask" ? <AskPage route={r as Extract<CrmRoute, { page: "ask" }>} /> : <p>Somewhere else</p>; }
const page = (opts: TestCrmOptions = {}) => { t = makeTestCrm({ workspaceId: "ws-foundrise", ...opts }); return render(<Page />, { wrapper: wrap() }); };
const box = () => screen.getByRole("textbox", { name: "Ask about your CRM" });
const type = (q: string) => fireEvent.change(box(), { target: { value: q } });
const say = (q: string) => { type(q); fireEvent.keyDown(box(), { key: "Enter" }); };
const answering = (r: Partial<AskReply> & { sources?: unknown }) => vi.spyOn(t.backend, "ask").mockResolvedValue({ text: "Here you go.", records: [], actions: [], ...r } as AskReply);
const ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => { sessionStorage.clear(); at("/crm/ask"); for (const f of Object.values(overlays)) f.mockReset(); overlays.target.mockReturnValue(null); });
afterEach(cleanup);

describe("chats that are kept", () => {
  it("is saved once it's answered, gets its own address, and follow-ups go into the same one", async () => {
    page();
    answering({ text: "Forty-two." });
    say("How many?");
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/crm\/ask\/.+/));
    const [first] = await t.backend.chats();
    expect(first.title).toBe("How many?");
    expect(window.location.pathname).toBe(`/crm/ask/${first.id}`);
    say("And now?");
    await waitFor(async () => expect((await t.backend.chat(first.id)).turns).toHaveLength(4));
    expect(await t.backend.chats()).toHaveLength(1);
  });
  it("Back from a new chat goes to the one you were in", async () => {
    page();
    answering({ text: "Forty-two." });
    say("How many?");
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/crm\/ask\/.+/));
    const was = window.location.pathname;
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(window.location.pathname).toBe("/crm/ask"));
    expect(screen.queryByText("Forty-two.")).not.toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe(was));
    expect(await screen.findByText("Forty-two.")).toBeInTheDocument();
  });
  it("what came of a suggestion is saved with it", async () => {
    page();
    answering({ actions: [{ kind: "create_task", title: "Ring them", dueDate: null, assigneeId: null, recordIds: [], label: "Add a task" }] });
    say("Remind me");
    fireEvent.click(await screen.findByRole("button", { name: "Create the task" }));
    await screen.findByText("Task created");
    await waitFor(async () => { const [c] = await t.backend.chats(); expect((await t.backend.chat(c.id)).turns[1].done).toEqual([0]); });
  });
  it("opens a saved one at its address, and says when there isn't one there", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const c = await t.backend.saveChat({ title: "Old one", turns: [{ role: "user", text: "Before?", at: "2026-12-01T10:00:00Z" }, { role: "assistant", text: "Yes, before.", at: "2026-12-01T10:00:01Z" }] });
    at(`/crm/ask/${c.id}`);
    render(<Page />, { wrapper: wrap() });
    expect(await screen.findByText("Yes, before.")).toBeInTheDocument();
    act(() => go({ page: "ask", id: ID }));
    expect(await screen.findByText("That chat isn’t there any more")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start a new chat" }));
    expect(await screen.findByText("What do you want to know?")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/crm/ask");
  });
  it("one that doesn't load can be tried again", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const c = await t.backend.saveChat({ turns: [{ role: "user", text: "Before?", at: "" }, { role: "assistant", text: "Yes, before.", at: "" }] });
    t.backend.failNext("chat", new CrmError("OFFLINE", "You're offline."));
    at(`/crm/ask/${c.id}`);
    render(<Page />, { wrapper: wrap() });
    expect(await screen.findByText("You're offline.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Yes, before.")).toBeInTheDocument();
  });
  it("can be renamed, found, and deleted with Undo; the open one makes way", async () => {
    page();
    const save = async (title: string) => t.backend.saveChat({ title, turns: [{ role: "user", text: title, at: "" }, { role: "assistant", text: `About ${title}`, at: "" }] });
    await save("Alpha"); const beta = await save("Beta");
    cleanup(); at(`/crm/ask/${beta.id}`); render(<Page />, { wrapper: wrap() });
    await screen.findByText("About Beta");
    fireEvent.click(await screen.findByRole("button", { name: "Your chats" }));
    const list = () => screen.getByRole("navigation", { name: "Your chats" });
    fireEvent.click(within(list()).getByRole("button", { name: "More for Beta" }));
    fireEvent.click(await screen.findByText("Rename"));
    const name = screen.getByRole("textbox", { name: "Chat name" });
    fireEvent.change(name, { target: { value: "Better" } }); fireEvent.keyDown(name, { key: "Enter" });
    expect(await within(list()).findByRole("link", { name: "Better" })).toBeInTheDocument();
    await waitFor(async () => expect((await t.backend.chat(beta.id)).title).toBe("Better"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a chat" }), { target: { value: "bett" } });
    expect(within(list()).queryByRole("link", { name: "Alpha" })).not.toBeInTheDocument();
    const del = vi.spyOn(t.backend, "deleteChat");
    fireEvent.keyDown(within(list()).getByRole("link", { name: "Better" }), { key: "Delete" });
    expect(within(list()).queryByRole("link", { name: "Better" })).not.toBeInTheDocument();
    expect(screen.queryByText("About Beta")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    expect(await within(list()).findByRole("link", { name: "Better" })).toBeInTheDocument();
    expect(del).not.toHaveBeenCalled();
    expect(screen.getByText("About Beta")).toBeInTheDocument();
  });
  it("the chat an earlier version kept in the tab becomes the first saved one", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const boot = t.backend.bootSync("ws-foundrise");
    sessionStorage.setItem(`kanbo-crm-chat:ws-foundrise:${boot.me.id}`, JSON.stringify([{ id: "a", role: "user", text: "Old question" }, { id: "b", role: "assistant", text: "Old answer" }]));
    render(<Page />, { wrapper: wrap() });
    expect(await screen.findByText("Old answer")).toBeInTheDocument();
    await waitFor(async () => expect((await t.backend.chats()).map((c) => c.title)).toEqual(["Old question"]));
  });
  it("a question the page was closed on can still be asked", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const boot = t.backend.bootSync("ws-foundrise");
    sessionStorage.setItem(`kanbo-crm-chat:ws-foundrise:${boot.me.id}`, JSON.stringify({ v: 2, id: null, title: "", context: null, draft: "half a", turns: [{ id: "a", role: "user", text: "Lost one" }] }));
    render(<Page />, { wrapper: wrap() });
    expect(box()).toHaveValue("half a");
    answering({ text: "Found it." });
    fireEvent.click(screen.getByRole("button", { name: "Ask it now" }));
    expect(await screen.findByText("Found it.")).toBeInTheDocument();
  });
  it("keeps failures out of what's saved, reads odd ones back, and never grows past its limit", () => {
    const saved = toSaved([{ id: "1", role: "user", text: "q" }, { id: "2", role: "assistant", text: "", error: "No" }, { id: "3", role: "assistant", text: "a", actions: [{ action: { kind: "create_task", title: "x", dueDate: null, assigneeId: null, recordIds: [], label: "L" }, state: "done", madeId: "m" }] }]);
    expect(saved.map((x) => x.text)).toEqual(["q", "a"]);
    expect(fromSaved(saved)[1].actions).toEqual([{ action: expect.objectContaining({ label: "L" }), state: "done", madeId: "m" }]);
    expect(fromSaved([null, 3, { role: "system", text: "x" }, { role: "assistant", text: "ok", actions: [{ kind: "create_note", recordId: "r", title: "", text: "", label: "N" }], done: [0] }])).toMatchObject([{ text: "ok", actions: [{ state: "done", action: { label: "N" } }] }]);
    expect(fromSaved("nonsense")).toEqual([]);
    const long = toSaved(Array.from({ length: 180 }, (_, i) => ({ id: `${i}`, role: i % 2 ? "assistant" as const : "user" as const, text: "x".repeat(6000) })));
    expect(JSON.stringify(long).length).toBeLessThan(500_000);
    expect(long[0].role).toBe("user");
  });
  it("carried on in two tabs, it keeps what was said in both", () => {
    const q = (id: string) => ({ id, role: "user" as const, text: id }), a = (id: string) => ({ id, role: "assistant" as const, text: id });
    const ids = (l: { id: string }[]) => l.map((x) => x.id).join(" ");
    expect(ids(joined([q("1"), a("2"), q("3"), a("4")], [q("1"), a("2")]))).toBe("1 2 3 4");
    expect(ids(joined([q("1"), a("2"), q("3"), a("4")], [q("1"), a("2"), q("5"), a("6")]))).toBe("1 2 3 4 5 6");
    expect(ids(joined([q("1"), a("2")], [q("1"), a("2"), q("5")]))).toBe("1 2 5");
    expect(ids(joined([], [q("5")]))).toBe("5");
  });
  it("one deleted just before the page closed doesn't come back", async () => {
    page();
    const kept = await t.backend.saveChat({ title: "Keep me", turns: [{ role: "user", text: "a", at: "" }] }), gone = await t.backend.saveChat({ title: "Bin me", turns: [{ role: "user", text: "b", at: "" }] });
    cleanup();
    localStorage.setItem(`kanbo-crm-deleting:kanbo-crm-chat:ws-foundrise:${t.backend.bootSync("ws-foundrise").me.id}`, JSON.stringify([gone.id]));
    render(<Page />, { wrapper: wrap() });
    fireEvent.click(await screen.findByRole("button", { name: "Your chats" }));
    expect(await screen.findByRole("link", { name: "Keep me" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Bin me" })).not.toBeInTheDocument();
    await waitFor(async () => expect((await t.backend.chats()).map((c) => c.id)).toEqual([kept.id]));
  });
  it("puts chats under the day they were last used", () => {
    const now = new Date(2026, 11, 26, 9);
    const say = (d: Date) => whenGroup(d.toISOString(), now);
    expect([say(new Date(2026, 11, 26, 0, 5)), say(new Date(2026, 11, 25, 23, 59)), say(new Date(2026, 11, 20)), say(new Date(2026, 11, 1)), say(new Date(2026, 8, 3))]).toEqual(["Today", "Yesterday", "Last 7 days", "Last 30 days", "September 2026"]);
  });
});

describe("saved prompts", () => {
  it("“/” lists them, typing narrows, Enter puts one in the box without asking it", async () => {
    page();
    await t.backend.savePrompt({ title: "Weekly look", text: "What changed this week?" });
    await t.backend.savePrompt({ title: "Quiet ones", text: "Who has gone quiet?" });
    const ask = vi.spyOn(t.backend, "ask");
    type("/");
    expect(await screen.findByRole("option", { name: /Weekly look/ })).toBeInTheDocument();
    type("/quiet");
    expect(screen.queryByRole("option", { name: /Weekly look/ })).not.toBeInTheDocument();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("Who has gone quiet?");
    expect(ask).not.toHaveBeenCalled();
    type("/manage");
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("Manage prompts");
  });
  it("{{name}} waits for a name when nothing's on screen, and is never sent as it is", async () => {
    page();
    const ask = answering({});
    say("What’s new with {{name}}?");
    expect(await screen.findByText("Type a name where it says {{name}}.")).toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
    say("What’s new with Acme?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(fillPrompt("{{name}} and {{ name }}", "A$1")).toBe("A$1 and A$1");
  });
  it("saves what's in the box, shared or not, and keeps what was typed when that fails", async () => {
    page();
    type("Which deals slipped?");
    fireEvent.click(screen.getByRole("button", { name: "Saved prompts" }));
    fireEvent.click(await screen.findByRole("option", { name: "Save what’s in the box as a prompt" }));
    const text = await screen.findByLabelText("What to ask");
    expect(text).toHaveValue("Which deals slipped?");
    fireEvent.click(screen.getByRole("button", { name: "Save prompt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Give the prompt a name.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Slipped" } });
    fireEvent.click(screen.getByRole("switch", { name: "Share with the team" }));
    t.backend.failNext("savePrompt", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: "Save prompt" }));
    expect(await screen.findByText("You're offline.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Slipped");
    fireEvent.click(screen.getByRole("button", { name: "Save prompt" }));
    await waitFor(async () => expect(await t.backend.prompts()).toMatchObject([{ title: "Slipped", shared: true }]));
  });
});

describe("beside the page", () => {
  const panel = (props: Partial<AskPanelProps> = {}, opts: TestCrmOptions = {}) => {
    t = makeTestCrm({ workspaceId: "ws-foundrise", ...opts });
    const onClose = vi.fn();
    render(<AskPanel {...props} onClose={onClose} />, { wrapper: wrap() });
    return onClose;
  };
  it("asks about the record on screen, says so, and stops when told to", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const deal = (await t.backend.records(t.object("deals").id))[0]!;
    at(`/crm/o/deals/${deal.id}`);
    render(<AskPanel onClose={() => {}} />, { wrapper: wrap() });
    const ask = answering({});
    expect(await screen.findByRole("button", { name: `Don’t ask about ${deal.name}` })).toBeInTheDocument();
    say("Where are we?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][1]).toEqual({ context: { page: "record", recordId: deal.id } });
    await screen.findByText("Here you go.");
    fireEvent.click(screen.getByRole("button", { name: `Don’t ask about ${deal.name}` }));
    say("In general?");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][1]).toEqual({ context: null });
  });
  it("follows the page: another record, then rows that get ticked", async () => {
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const [a, b] = await t.backend.records(t.object("deals").id);
    at(`/crm/o/deals/${a!.id}`);
    render(<AskPanel onClose={() => {}} />, { wrapper: wrap() });
    await screen.findByRole("button", { name: `Don’t ask about ${a!.name}` });
    act(() => go({ page: "record", slug: "deals", id: b!.id }));
    expect(await screen.findByRole("button", { name: `Don’t ask about ${b!.name}` })).toBeInTheDocument();
    act(() => go({ page: "object", slug: "deals" }));
    expect(await screen.findByRole("button", { name: "Don’t ask about Deals" })).toBeInTheDocument();
    overlays.target.mockReturnValue({ from: "selection", recordIds: [a!.id, b!.id], entryIds: [], src: null });
    fireEvent.click(document.body);
    expect(await screen.findByRole("button", { name: "Don’t ask about 2 ticked records" })).toBeInTheDocument();
  });
  it("there's one at a time: the next question goes to the panel that's open", async () => {
    at("/crm/tasks");
    t = makeTestCrm({ workspaceId: "ws-foundrise" });
    const ask = answering({});
    const closed = vi.fn();
    function Two() { const [n, setN] = useState(false); return <><button onClick={() => setN(true)}>More</button><AskPanel onClose={() => {}} />{n && <AskPanel question="From a button" onClose={closed} />}</>; }
    render(<Two />, { wrapper: wrap() });
    fireEvent.click(screen.getByText("More"));
    expect(await screen.findByText("From a button")).toBeInTheDocument();
    expect(closed).toHaveBeenCalled();
    expect(screen.getAllByRole("complementary", { name: "Ask Kanbo" })).toHaveLength(1);
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  });
  it("shares the chat with the page, Escape closes it, and it stays away from the page itself", async () => {
    at("/crm/tasks");
    const onClose = panel({ question: "First thing" });
    await waitFor(async () => expect(await t.backend.chats()).toHaveLength(1));
    const [c] = await t.backend.chats();
    fireEvent.click(screen.getByRole("button", { name: "Open as a page" }));
    expect(window.location.pathname).toBe(`/crm/ask/${c.id}`);
    expect(onClose).toHaveBeenCalled();
    cleanup(); at("/crm/tasks");
    const again = panel();
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(again).toHaveBeenCalledTimes(1);
    cleanup(); at("/crm/ask");
    expect(panel()).toHaveBeenCalled();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });
  it("keeps a question it can't ask yet", () => {
    at("/crm/tasks");
    panel({ question: "For later" }, { functions: false });
    expect(box()).toHaveValue("For later");
    expect(box()).toBeDisabled();
  });
  it("works out what a page is about", () => {
    const crm = { object: (s: string) => (s === "deals" ? { id: "o1" } : undefined) } as never;
    expect(contextOf(crm, { page: "object", slug: "deals", view: "v" })).toEqual({ page: "object", objectId: "o1", viewId: "v" });
    expect(contextOf(crm, { page: "list", id: "l" }, { from: "peek", recordIds: ["r"], entryIds: [], src: null })).toEqual({ page: "list", listId: "l", recordId: "r" });
    expect(contextOf(crm, { page: "home" })).toEqual({ page: "home" });
  });
});

describe("where an answer came from", () => {
  it("lists the web pages behind it, and only real addresses", async () => {
    page();
    answering({ text: "They make tea.", sources: [{ title: "About us", url: "https://www.example.com/about" }, { title: "Bad", url: "javascript:alert(1)" }, { title: "", url: "https://example.org" }] });
    say("What do they do?");
    const from = await screen.findByRole("region", { name: "Pages on the web behind this answer" });
    expect(within(from).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://www.example.com/about", "https://example.org/"]);
    expect(from).toHaveTextContent("example.com");
    expect(safeSources("no")).toEqual([]);
  });
  it("a note, an email, a meeting and a task open themselves", async () => {
    page();
    answering({ text: `See [the note](/crm/notes/${ID}), [the email](/crm/emails?open=${ID}), [the meeting](/crm/meetings/${ID}) and [the task](/crm/tasks).` });
    say("Anything about price?");
    expect(await screen.findByRole("link", { name: "the note" })).toHaveAttribute("href", `/crm/notes/${ID}`);
    expect(screen.getByRole("link", { name: "the email" })).toHaveAttribute("href", `/crm/emails?open=${ID}`);
    fireEvent.click(screen.getByRole("button", { name: "the meeting" }));
    expect(overlays.openMeeting).toHaveBeenCalledWith(ID);
    expect(linkedIn(`[n](/crm/notes/${ID}) [r](/crm/o/deals/${ID})`)).toEqual(new Set([ID]));
  });
  it("an address that only looks like ours stays an ordinary link", () => {
    expect(crmTarget("https://evil.example/crm/notes/1")).toBeNull();
    expect(crmTarget("//evil.example/crm/notes")).toBeNull();
    expect(crmTarget("javascript:/crm/notes")).toBeNull();
    expect(crmTarget("/crmx/notes")).toBeNull();
    const { container } = render(<Markdown text="[x](/crm/notes)" />);
    expect(container.querySelector("a")).toBeNull();
  });
});
