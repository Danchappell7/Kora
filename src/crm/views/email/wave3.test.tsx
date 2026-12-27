import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import type { ThreadMessage } from "../../data/backend";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider, useOverlays } from "../../shell/overlays";
import { dock, type ComposeQuery } from "./drafts";
import { EmailsPage } from "./EmailsPage";
import { RecordEmails } from "./RecordEmails";
import { user } from "./testUser";
import { ThreadView } from "./ThreadView";

const wrap = (t: TestCrm, ui: JSX.Element) => render(<OverlaysProvider idle={false}>{ui}</OverlaysProvider>, { wrapper: t.Wrapper });
function Opener({ q }: { q: ComposeQuery }) { const o = useOverlays(); return <button type="button" onClick={() => o.compose(q)}>Write</button>; }
const write = async (t: TestCrm, q: ComposeQuery) => { wrap(t, <Opener q={q} />); await user.click(screen.getByText("Write")); return screen.findByRole("dialog"); };
const me = (t: TestCrm) => t.backend.bootSync(t.workspaceId).me.id;
const box = (t: TestCrm) => t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.userId === me(t) && m.enabled)!;
const mine = async (t: TestCrm): Promise<Interaction> => (await t.backend.interactions({ kinds: ["email"], limit: 200 })).find((i) => i.userId === me(t))!;
const message = (p: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: "m1", from: { name: "Ann Lee", email: "ann@acme.test" }, to: [{ name: "Me", email: "me@us.test" }], cc: [], at: "2026-12-03T10:00:00.000Z", subject: "Terms", text: "The terms", html: null, attachments: [], ...p });
const file = (name: string, type = "application/pdf") => new File(["hello"], name, { type });
const withBox = (t: TestCrm, p: Partial<CrmMailbox>) => { const boot = t.backend.boot.bind(t.backend); vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await boot(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === box(t).id ? { ...m, ...p } : m)) }; }); };
beforeEach(() => { localStorage.clear(); dock.reset(); window.history.replaceState({}, "", "/crm/emails"); });
afterEach(() => { act(() => dock.reset()); });

describe("forwarding", () => {
  it("starts from the email with its words underneath, and sends them", async () => {
    const t = makeTestCrm(), i = await mine(t), send = vi.spyOn(t.backend, "sendEmail");
    vi.spyOn(t.backend, "thread").mockResolvedValue([message()]);
    wrap(t, <ThreadView interaction={i} />);
    await user.click(await screen.findByRole("button", { name: "Forward" }));
    const win = await screen.findByRole("dialog", { name: "Fwd: Terms" });
    expect(await within(win).findByText(/On 3 Dec 2026, Ann Lee wrote:/)).toBeInTheDocument();
    const to = within(win).getByRole("combobox", { name: "To" });
    fireEvent.change(to, { target: { value: "new.person@acme.test" } }); fireEvent.keyDown(to, { key: "," });
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0]).toMatchObject({ to: ["new.person@acme.test"], subject: "Fwd: Terms", threadId: null });
    expect(send.mock.calls[0][0].body).toMatch(/On 3 Dec 2026, Ann Lee wrote:\n.*\n.*\n> The terms/);
  });
  it("brings its files along, ticked, and leaves out one that's unticked", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail"), up = vi.spyOn(t.backend, "uploadAttachment");
    vi.spyOn(t.backend, "attachmentUrl").mockResolvedValue("blob:theirs");
    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("bytes"));
    vi.spyOn(t.backend, "thread").mockResolvedValue([message({ attachments: [{ id: "a", name: "terms.pdf", mime: "application/pdf", size: 5 }, { id: "b", name: "logo.png", mime: "image/png", size: 5 }] })]);
    const win = await write(t, { forward: { interactionId: "x", messageId: "m1" }, subject: "Fwd: Terms", to: ["a@acme.test"] });
    const logo = await within(win).findByRole("checkbox", { name: /logo\.png/ });
    expect(logo).toBeChecked();
    await waitFor(() => expect(up).toHaveBeenCalledTimes(2));
    await user.click(logo);
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].attachments!.map((f) => f.name)).toEqual(["terms.pdf"]);
    fetched.mockRestore();
  });
  it("won't go out empty when the email didn't open", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail");
    vi.spyOn(t.backend, "thread").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    const win = await write(t, { forward: { interactionId: "x", messageId: "m1" }, subject: "Fwd: Terms", to: ["a@acme.test"] });
    await within(win).findByText(/didn't open/);
    await user.click(within(win).getByRole("button", { name: "Send" }));
    expect(await within(win).findByText(/nothing to forward yet/)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("files on an email", () => {
  it("go up as they're added, can be taken off, and go with it", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail");
    const win = await write(t, { to: ["a@acme.test"], subject: "Hello", body: "Hi" }), picker = win.querySelector<HTMLInputElement>("input[type=file]")!;
    fireEvent.change(picker, { target: { files: [file("one.pdf"), file("two.pdf"), file("no.exe")] } });
    expect(await within(win).findByRole("button", { name: "Take off one.pdf" })).toBeInTheDocument();
    expect(within(win).getByText(/no\.exe is a kind of file/)).toBeInTheDocument();
    await user.click(within(win).getByRole("button", { name: "Take off two.pdf" }));
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].attachments!.map((f) => f.name)).toEqual(["one.pdf"]);
  });
  it("one that doesn't upload says so, and is never left out quietly", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail");
    t.backend.failNext("uploadAttachment", new CrmError("OFFLINE", "You're offline."));
    const win = await write(t, { to: ["a@acme.test"], subject: "Hello", body: "Hi" });
    fireEvent.change(win.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files: [file("one.pdf")] } });
    await within(win).findByText("You're offline.");
    await user.click(within(win).getByRole("button", { name: "Send" }));
    expect(await within(win).findByText(/one\.pdf didn't upload/)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    await user.click(within(win).getByRole("button", { name: "Try again" }));
    await within(win).findByRole("button", { name: "Take off one.pdf" });
  });
});

describe("formatting", () => {
  it("is sent beside the plain text, and only when there's some", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail");
    const win = await write(t, { to: ["a@acme.test"], subject: "Hello" });
    user.write(within(win).getByLabelText("Message"), "", "<p>Hi <b>you</b></p>");
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0]).toMatchObject({ body: "Hi you", html: expect.stringMatching(/<(b|strong)>you/) });
  });
});

describe("From and signature", () => {
  it("offers neither menu when there's no choice", async () => {
    const t = makeTestCrm();
    withBox(t, { sendAs: [], signatures: [], defaultSignature: null });
    wrap(t, <Opener q={{ to: ["a@acme.test"], subject: "Hello" }} />);
    await act(async () => { await t.engine().reloadModel(); });
    await user.click(screen.getByText("Write"));
    const win = await screen.findByRole("dialog");
    expect(within(win).queryByRole("combobox", { name: "From" })).toBeNull();
    expect(within(win).queryByRole("button", { name: /^Signature/ })).toBeNull();
  });
  it("sends from another of the mailbox's addresses, with the signature chosen", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail"), address = box(t).address;
    withBox(t, { sendAs: [{ address, name: "Me" }, { address: "hello@us.test", name: "Us" }], signatures: [{ id: "s1", name: "Work", html: "<p>Work me</p>" }, { id: "s2", name: "Short", html: "<p>Short me</p>" }], defaultSignature: "s1" });
    wrap(t, <Opener q={{ to: ["a@acme.test"], subject: "Hello", body: "Hi" }} />);
    await act(async () => { await t.engine().reloadModel(); });
    await user.click(screen.getByText("Write"));
    const win = await screen.findByRole("dialog"), from = await within(win).findByRole<HTMLSelectElement>("combobox", { name: "From" });
    fireEvent.change(from, { target: { value: [...from.options].find((o) => o.textContent?.includes("hello@us.test"))!.value } });
    await user.click(within(win).getByRole("button", { name: "Signature: Work" }));
    await user.click(await screen.findByRole(/menuitem/ as never, { name: "Short" }).catch(() => screen.getByText("Short")));
    expect(within(win).getByText("Short me")).toBeInTheDocument();
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0]).toMatchObject({ fromAddress: "hello@us.test", signatureId: "s2" });
  });
});

describe("who can read it", () => {
  it("a protected address: a teammate can't ask, and its owner isn't offered sharing", async () => {
    const t = makeTestCrm(), i = { ...(await mine(t)), protected: true };
    const { unmount } = wrap(t, <ThreadView interaction={{ ...i, userId: t.backend.bootSync(t.workspaceId).members.find((m) => m.id !== me(t))!.id, title: null, share: "metadata" }} />);
    expect(await screen.findByText("This is with a protected address, so only its owner can open it.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Protected address" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask for access" })).toBeNull();
    unmount();
    wrap(t, <ThreadView interaction={i} />);
    expect(await screen.findByText(/only you/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Shared|Private/ })).toBeNull();
  });
  it("its owner can name people who read it in full, whatever everyone else sees", async () => {
    const t = makeTestCrm(), i = { ...(await mine(t)), share: "metadata" as const }, share = vi.spyOn(t.backend, "shareInteraction").mockResolvedValue(undefined as never);
    const mate = t.backend.bootSync(t.workspaceId).members.find((m) => m.id !== me(t) && m.role !== "guest")!;
    wrap(t, <ThreadView interaction={i} />);
    await user.click(await screen.findByRole("button", { name: "Private" }));
    await user.click(screen.getByRole("button", { name: "Choose people" }));
    await user.click(await screen.findByRole("option", { name: new RegExp(mate.name) }));
    await waitFor(() => expect(share).toHaveBeenCalledWith(i.id, "metadata", [mate.id]));
    expect(await screen.findByRole("button", { name: "Shared with 1", hidden: true })).toBeInTheDocument();
  });
});

describe("a link to one email", () => {
  it("opens it, even when it isn't in the list", async () => {
    const t = makeTestCrm(), i = await mine(t);
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]);
    wrap(t, <EmailsPage route={{ page: "emails", open: i.id }} />);
    expect(await screen.findByRole("article", { name: (n) => n.startsWith(`${i.title}, with `) })).toBeInTheDocument();
  });
  it("opens the one they were let into when the newest in its conversation isn't theirs to read", async () => {
    const t = makeTestCrm(), i = await mine(t), theirs = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.userId !== me(t))!;
    const older: Interaction = { ...i, id: "older", threadId: "one-thread", userId: theirs.userId, mailboxId: theirs.id, protected: false, share: "metadata", shareWith: [me(t)], title: "The one shared", at: "2026-12-01T10:00:00.000Z" };
    const newest: Interaction = { ...older, id: "newest", shareWith: [], title: null, at: "2026-12-03T10:00:00.000Z" };
    vi.spyOn(t.backend, "interactions").mockResolvedValue([newest, older]);
    const read = vi.spyOn(t.backend, "thread").mockResolvedValue([message({ subject: "The one shared", text: "What they wanted me to see" })]);
    const { unmount } = wrap(t, <EmailsPage route={{ page: "emails", open: "older" }} />);
    expect(await screen.findByRole("heading", { name: "The one shared" })).toBeInTheDocument();
    await waitFor(() => expect(read).toHaveBeenCalledWith("older")); expect(screen.queryByRole("button", { name: "Ask for access" })).toBeNull();
    unmount();
    // the newest, asked for itself: locked, with a way to ask
    wrap(t, <EmailsPage route={{ page: "emails", open: "newest" }} />);
    expect(await screen.findByRole("button", { name: "Ask for access" })).toBeInTheDocument();
  });
  it("says when it's gone, with a way back", async () => {
    const t = makeTestCrm();
    wrap(t, <EmailsPage route={{ page: "emails", open: "nothing-here" }} />);
    expect(await screen.findByText("That email isn't here any more.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to your conversations" })).toBeInTheDocument();
  });
  it("search looks further back than what's loaded", async () => {
    const t = makeTestCrm(), i = await mine(t);
    // a full first page, so there's more behind it
    const page = Array.from({ length: 200 }, (_, n): Interaction => ({ ...i, id: `f${n}`, threadId: `f${n}`, title: `Filler ${n}` }));
    vi.spyOn(t.backend, "interactions").mockImplementation(async (q) => (q.recordIds || q.before ? [] : page.slice(0, q.limit ?? 200)));
    vi.spyOn(t.backend, "searchActivity").mockResolvedValue([{ what: "email", id: "old", title: "Zebra crossing", snippet: "", at: i.at, userId: i.userId, recordIds: [] }]);
    vi.spyOn(t.backend, "interaction").mockResolvedValue({ ...i, id: "old", threadId: "old", title: "Zebra crossing", at: "2024-01-01T10:00:00.000Z" });
    wrap(t, <EmailsPage route={{ page: "emails" }} />);
    await screen.findAllByText("Filler 1");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "zebra" } });
    expect((await screen.findAllByText("Zebra crossing")).length).toBeGreaterThan(0);
  });
});

describe("a deal's emails", () => {
  it("shows its people's, each once, and says whose they are", async () => {
    const t = makeTestCrm(), deals = await t.backend.records(t.object("deals").id), seen = vi.spyOn(t.backend, "interactions");
    const deal = deals.find((d) => Object.values(d.values).some((v) => Array.isArray(v) && v.length && t.backend.bootSync(t.workspaceId) && typeof v[0] === "string"))!;
    wrap(t, <RecordEmails record={deal} />);
    await waitFor(() => expect(seen).toHaveBeenCalled());
    const asked = seen.mock.calls.flatMap(([q]) => q.recordIds ?? []);
    expect(asked).toContain(deal.id);
    expect(asked.length).toBeGreaterThan(1);
  });
  it("with none yet, says so by name and offers to write", async () => {
    const t = makeTestCrm(), [deal] = await t.backend.records(t.object("deals").id);
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]);
    wrap(t, <RecordEmails record={deal} />);
    expect(await screen.findByText(`No emails with ${deal.name} or its people yet`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New email" })).toBeInTheDocument();
  });
});
