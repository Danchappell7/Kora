/* What went wrong when email was used for real, and must not again. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox, CrmNotice, Interaction, OutboxItem } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError, type ThreadMessage } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { dock, mailChanged, onMailChange } from "./drafts";
import { EmailsPage } from "./EmailsPage";
import { whoLine } from "./lib";
import { ConnectMailbox } from "./connect";
import { quoteOf } from "./quote";
import { user, wordsIn } from "./testUser";
import { ThreadView } from "./ThreadView";

const wrap = (t: TestCrm, ui: JSX.Element) => render(<OverlaysProvider idle={false}>{ui}</OverlaysProvider>, { wrapper: t.Wrapper });
const boot = (t: TestCrm) => t.backend.bootSync(t.workspaceId);
const box = (t: TestCrm) => boot(t).mailboxes.find((m) => m.userId === boot(t).me.id && m.enabled)!;
const mine = async (t: TestCrm): Promise<Interaction> => (await t.backend.interactions({ kinds: ["email"], limit: 200 })).find((i) => i.userId === boot(t).me.id)!;
const withBox = (t: TestCrm, p: Partial<CrmMailbox>) => { const real = t.backend.boot.bind(t.backend), id = box(t).id; vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === id ? { ...m, ...p } : m)) }; }); };
const message = (p: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: "m1", from: { name: "Ann Lee", email: "ann@acme.test" }, to: [{ name: "Me", email: "me@us.test" }], cc: [], at: "2026-12-03T10:00:00.000Z", subject: "Terms", text: "The terms", html: null, attachments: [], ...p });
const waiting = async (t: TestCrm, p: Partial<OutboxItem> = {}): Promise<OutboxItem> => ({ ...(await t.backend.sendEmail({ mailboxId: box(t).id, to: ["later@acme.test"], subject: "Later on", body: "Hi", sendAt: new Date(Date.now() + 86_400_000).toISOString() })), ...p });
const outbox = (t: TestCrm) => wrap(t, <EmailsPage route={{ page: "emails", tab: "outbox" }} />);
beforeEach(() => { localStorage.clear(); dock.reset(); window.history.replaceState({}, "", "/crm/emails"); });
afterEach(() => { act(() => dock.reset()); });

describe("an answer", () => {
  it("is signed above the earlier email, once", async () => {
    const t = makeTestCrm(), send = vi.spyOn(t.backend, "sendEmail");
    withBox(t, { signatures: [{ id: "s1", name: "Work", html: "<p>Dana at work</p>" }], defaultSignature: "s1" });
    vi.spyOn(t.backend, "thread").mockResolvedValue([message()]);
    wrap(t, <ThreadView interaction={await mine(t)} />);
    await act(async () => { await t.engine().reloadModel(); });
    await user.click(await screen.findByRole("button", { name: "Reply" }));
    const win = await screen.findByRole("dialog");
    await within(win).findByRole("button", { name: /earlier email/ });
    user.write(within(win).getByLabelText("Message"), "Agreed");
    await user.click(within(win).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].body).toMatch(/^Agreed\n\nDana at work\n\nOn 3 Dec 2026, Ann Lee wrote:/);
    expect(send.mock.calls[0][0].signatureId).toBe("");
  });
  it("never fills in a detail from braces somebody else typed", () => {
    const q = quoteOf(message({ text: "Our {{company.name}}", html: "<p>Our {{company.name}}</p>", subject: "{{first_name}}" }), "forward");
    expect(q.text + q.html + q.lines.join("")).not.toContain("{{");
    expect(q.text.replace(/\u2060/g, "")).toContain("Our {{company.name}}");
  });
});

describe("the list", () => {
  it("opens the newest one this person may read, not one that's locked", async () => {
    const t = makeTestCrm(), i = await mine(t), mate = boot(t).members.find((m) => m.id !== boot(t).me.id)!;
    const locked: Interaction = { ...i, id: "l", threadId: "l", userId: mate.id, mailboxId: "theirs", share: "metadata", title: null, at: "2027-01-01T10:00:00.000Z" };
    vi.spyOn(t.backend, "interactions").mockResolvedValue([locked, i]);
    wrap(t, <EmailsPage route={{ page: "emails" }} />);
    expect(await screen.findByRole("article", { name: (n) => n.startsWith(`${i.title}, with `) })).toBeInTheDocument();
  });
  it("opens none when they're all locked", async () => {
    const t = makeTestCrm(), i = await mine(t), mate = boot(t).members.find((m) => m.id !== boot(t).me.id)!;
    vi.spyOn(t.backend, "interactions").mockResolvedValue([{ ...i, id: "l", threadId: "l", userId: mate.id, mailboxId: "theirs", share: "metadata", title: null }]);
    wrap(t, <EmailsPage route={{ page: "emails" }} />);
    expect(await screen.findByText("Choose a conversation")).toBeInTheDocument();
  });
  it("names someone the CRM knows when their address came without a name", () => {
    const c = { participants: [{ email: "me@us.test", name: "Me" }, { email: "Alfie.Marsh@finch.test", name: "" }] } as unknown as Parameters<typeof whoLine>[0], us = new Set(["me@us.test"]);
    expect(whoLine(c, us, 2, (e) => (e === "alfie.marsh@finch.test" ? "Alfie Marsh" : undefined))).toBe("Alfie Marsh");
    expect(whoLine(c, us)).toBe("Alfie.Marsh");
  });
});

describe("a conversation", () => {
  it("with a protected address shows its owner the subject from their mailbox", async () => {
    const t = makeTestCrm(), i = { ...(await mine(t)), title: null, protected: true };
    vi.spyOn(t.backend, "thread").mockResolvedValue([message({ subject: "Confidential matter" })]);
    wrap(t, <ThreadView interaction={i} />);
    expect(await screen.findByRole("heading", { name: "Confidential matter" })).toBeInTheDocument();
  });
  it("that has been shared since the list was read asks for the list again", async () => {
    const t = makeTestCrm(), i = await mine(t), mate = boot(t).members.find((m) => m.id !== boot(t).me.id)!;
    const locked: Interaction = { ...i, userId: mate.id, mailboxId: "theirs", share: "subject" }, changed = vi.fn(), off = onMailChange(changed);
    vi.spyOn(t.backend, "interaction").mockResolvedValue({ ...locked, share: "full" });
    wrap(t, <ThreadView interaction={locked} />);
    await waitFor(() => expect(changed).toHaveBeenCalled());
    off();
  });
  it("whose mailbox lost its connection says whose, and only its owner is sent to connect it", async () => {
    const t = makeTestCrm(), i = await mine(t), mate = boot(t).members.find((m) => m.id !== boot(t).me.id)!;
    vi.spyOn(t.backend, "thread").mockRejectedValue(new CrmError("NOT_CONNECTED" as never, "Kanbo lost its connection to this mailbox. Connect it again in Mail."));
    const { unmount } = wrap(t, <ThreadView interaction={{ ...i, userId: mate.id, mailboxId: "theirs", share: "full" }} />);
    expect(await screen.findByText(new RegExp(`${mate.name}'s mailbox isn't connected`))).toBeInTheDocument();
    unmount();
    wrap(t, <ThreadView interaction={i} />);
    expect(await screen.findByRole("link", { name: "Connect it again in Kanbo Mail" })).toHaveAttribute("href", "/mail");
  });
});

describe("the outbox", () => {
  it("offers nothing on a teammate's email unless you run the CRM", async () => {
    // (from the teammate's own mailbox: whoever's mailbox it goes from may always stop it)
    const t = makeTestCrm(), theirs = boot(t).mailboxes.find((m) => m.userId !== boot(t).me.id)!, o = await waiting(t, { userId: theirs.userId, mailboxId: theirs.id }), real = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "outbox").mockResolvedValue([o]);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, me: { ...b.me, role: "member" }, isAdmin: false, members: b.members.map((m) => (m.id === b.me.id ? { ...m, role: "member" } : m)) } as typeof b; });
    outbox(t);
    await act(async () => { await t.engine().reloadModel(); });
    const row = (await screen.findByText("Later on")).closest("li")!;
    await waitFor(() => expect(within(row).queryByRole("button", { name: "Cancel" })).toBeNull());
    expect(within(row).queryByRole("button", { name: "Stop it and edit" })).toBeNull();
  });
  it("editing one keeps the signature it was given, and never signs it twice", async () => {
    const t = makeTestCrm(), signatures = [{ id: "s1", name: "Work", html: "<p>Dana at work</p>" }, { id: "s2", name: "Short", html: "<p>D for short</p>" }];
    withBox(t, { signatures, defaultSignature: "s1" });
    const o = { ...(await waiting(t)), signatureId: "s2" } as OutboxItem;
    const seen = vi.spyOn(t.backend, "outbox").mockResolvedValue([o]);
    outbox(t);
    await act(async () => { await t.engine().reloadModel(); });
    await user.click(await screen.findByRole("button", { name: "Stop it and edit" }));
    const win = await screen.findByRole("dialog", { name: "Later on" });
    expect(await within(win).findByText("D for short")).toBeInTheDocument();
    expect(wordsIn(within(win).getByLabelText("Message"))).toBe("Hi");
    act(() => dock.reset());
    seen.mockResolvedValue([{ ...o, id: "again", subject: "Signed", body: "Hi\n\nDana at work\n\nOn 3 Dec" }]);
    vi.spyOn(t.backend, "cancelEmail").mockResolvedValue(undefined);
    act(() => mailChanged());
    await screen.findByText("Signed");
    await user.click(screen.getByRole("button", { name: "Stop it and edit" }));
    const second = await screen.findByRole("dialog", { name: "Signed" });
    expect(second.querySelector(".kce-sig")).toBeNull();
  });
  it("says Gmail is holding mass email back, and when it tries again", async () => {
    const t = makeTestCrm(), o = await waiting(t, { kind: "mass", sendAt: new Date(Date.now() + 40 * 60_000).toISOString() });
    vi.spyOn(t.backend, "outbox").mockResolvedValue([o]);
    vi.spyOn(t.backend, "notices").mockResolvedValue([{ id: "n", kind: "sequence", title: `Emails from ${box(t).address} are waiting`, link: "/crm/emails/outbox", createdAt: new Date().toISOString() } as unknown as CrmNotice]);
    outbox(t);
    expect(await screen.findByText(/Gmail isn't accepting more email from .* 1 email is waiting\. Kanbo tries again/)).toBeInTheDocument();
  });
});

describe("connecting a mailbox", () => {
  it("coming back to this tab after Google also looks at what the CRM has now", async () => {
    const t = makeTestCrm(), tab = { close: vi.fn(), closed: false, location: { href: "" }, opener: {} };
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window), { mailApi } = await import("../../../lib/mail/mailApi");
    const url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/"), asked = vi.spyOn(t.backend, "boot");
    wrap(t, <ConnectMailbox />);
    await user.click(await screen.findByRole("button", { name: "Connect Gmail" }));
    await screen.findByText(/Google is open in another tab/);
    const n = asked.mock.calls.length;
    fireEvent.focus(window);
    await waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(n));
    opened.mockRestore(); url.mockRestore();
  });
});
