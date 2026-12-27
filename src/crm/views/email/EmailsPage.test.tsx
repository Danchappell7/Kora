import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { dock } from "./drafts";
import { EmailsPage } from "./EmailsPage";
import { user, wordsIn } from "./testUser";

/** the page as the address has it */
const Here = () => { const r = useCrmRoute(); return r.page === "emails" ? <EmailsPage route={r} /> : <p>somewhere else</p>; };
const page = (t: ReturnType<typeof makeTestCrm>, tab?: "outbox" | "templates") => render(<OverlaysProvider idle={false}><EmailsPage route={{ page: "emails", ...(tab ? { tab } : {}) }} /></OverlaysProvider>, { wrapper: t.Wrapper });
beforeEach(() => { localStorage.clear(); dock.reset(); });

describe("the outbox", () => {
  it("stops an email that's waiting", async () => {
    const t = makeTestCrm(), box = (await t.backend.outbox({ mine: true }));
    expect(box).toBeDefined();
    const mine = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.enabled)!;
    const o = await t.backend.sendEmail({ mailboxId: mine.id, to: ["later@acme.test"], subject: "Later on", body: "x", sendAt: new Date(Date.now() + 86_400_000).toISOString() });
    const cancel = vi.spyOn(t.backend, "cancelEmail");
    page(t, "outbox");
    const row = (await screen.findByText("Later on")).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(o.id));
  });
  it("one that failed can be taken off the list once it's dealt with, and put back", async () => {
    const t = makeTestCrm(), mine = t.backend.bootSync(t.workspaceId).mailboxes.find((m) => m.enabled)!;
    const o = await t.backend.sendEmail({ mailboxId: mine.id, to: ["later@acme.test"], subject: "Never went", body: "x", sendAt: new Date(Date.now() + 86_400_000).toISOString() });
    vi.spyOn(t.backend, "outbox").mockResolvedValue([{ ...o, status: "failed", error: "Google said no." }]);
    page(t, "outbox");
    await screen.findByText("Google said no.");
    await user.click(screen.getByRole("button", { name: "Take off this list" }));
    await waitFor(() => expect(screen.queryByText("Never went")).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Never went")).toBeInTheDocument();
  });
  it("says when it couldn't load, and tries again", async () => {
    const t = makeTestCrm();
    t.backend.failNext("outbox", new CrmError("OFFLINE", "You're offline."));
    page(t, "outbox");
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("You're offline.")).toBeNull());
  });
});

describe("templates", () => {
  it("makes one and keeps it", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveEmailTemplate");
    page(t, "templates");
    await user.click((await screen.findAllByRole("button", { name: /New template/ }))[0]);
    const sheet = await screen.findByRole("dialog");
    await user.type(within(sheet).getByLabelText(/^Name/), "Nudge");
    await user.type(within(sheet).getByRole("textbox", { name: "Subject" }), "Any news?");
    const text = within(sheet).getByRole("textbox", { name: /Message/ });
    user.write(text, "Hi");
    fireEvent.keyDown(text, { key: "Enter", metaKey: true }); // as in every other form
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "Nudge", subject: "Any news?", body: "Hi" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(save).toHaveBeenCalledTimes(1);
  });
  it("saves only what's been changed here, over whatever a teammate has saved since the list was read", async () => {
    const t = makeTestCrm(), made = await t.backend.saveEmailTemplate({ name: "First hello", subject: "Hello", body: "Hi there", shared: true });
    const now = async () => (await t.backend.emailTemplates()).find((x) => x.id === made.id)!;
    page(t, "templates");
    const open = async () => { await user.click(await screen.findByRole("button", { name: /^First hello/ })); return within(await screen.findByRole("dialog", { name: "Edit template" })); };
    let sheet = await open();
    await t.backend.saveEmailTemplate({ id: made.id, body: "Dana's words" });
    await user.type(sheet.getByRole("textbox", { name: "Subject" }), " again");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await now()).toMatchObject({ subject: "Hello again", body: "Dana's words" });
    // both changed the same thing: said once, and then it's their choice
    sheet = await open();
    expect(wordsIn(sheet.getByRole("textbox", { name: /Message/ }))).toBe("Dana's words");
    await t.backend.saveEmailTemplate({ id: made.id, subject: "Dana's subject", body: "Dana's second" });
    user.write(sheet.getByRole("textbox", { name: /Message/ }), "Mine");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    expect(await sheet.findByRole("alert")).toHaveTextContent("Someone else changed this while you had it open. Save again to keep yours, or cancel to keep theirs.");
    expect((await now()).body).toBe("Dana's second");
    expect(sheet.getByRole("textbox", { name: "Subject" })).toHaveValue("Dana's subject");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await now()).toMatchObject({ subject: "Dana's subject", body: "Mine" }));
  });
});

describe("the conversations", () => {
  it("R replies wherever the focus is, and never reaches the CRM's own R", async () => {
    const t = makeTestCrm(), shell = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
    window.addEventListener("keydown", shell);
    page(t);
    await user.click(await screen.findByRole("radio", { name: "Mine" }).catch(() => screen.getByText("Mine")));
    await screen.findByRole("button", { name: "Reply" });
    fireEvent.keyDown(document.body, { key: "r" });
    expect(shell).toHaveReturnedWith(true);
    expect(await screen.findByRole("dialog", { name: /^Re:/ })).toBeInTheDocument();
    window.removeEventListener("keydown", shell);
  });
  it("the list is one stop for Tab: the arrows take the focus along, and Enter goes into the email", async () => {
    const t = makeTestCrm(); page(t);
    const list = await screen.findByRole("group", { name: "Conversations" });
    await waitFor(() => expect(list.querySelectorAll(".kce-row").length).toBeGreaterThan(4));
    const row = (n: number) => list.querySelectorAll<HTMLElement>(".kce-row-main")[n], tabs = () => [...list.querySelectorAll<HTMLElement>(".kce-row :is(a, button)")].filter((e) => e.tabIndex >= 0);
    const on = [...list.querySelectorAll(".kce-row")].findIndex((r) => r.hasAttribute("data-open"));
    expect(on).toBeGreaterThanOrEqual(0); expect(tabs()[0]).toBe(row(on)); expect(new Set(tabs().map((e) => e.closest(".kce-row"))).size).toBe(1);
    act(() => row(on).focus());
    fireEvent.keyDown(row(on), { key: "ArrowDown" });
    await waitFor(() => expect(row(on + 1)).toHaveFocus());
    expect(row(on + 1)).toHaveAttribute("aria-current", "true"); expect(tabs()[0]).toBe(row(on + 1));
    // whose it is, and what about, is said as it opens
    const who = row(on + 1).querySelector(".kce-row-who")!.textContent!, what = row(on + 1).querySelector(".kce-row-subject")!.textContent!;
    expect(screen.getByRole("article", { name: `${what}, with ${who}` })).toBeInTheDocument();
    fireEvent.keyDown(row(on + 1), { key: "ArrowUp" }); await waitFor(() => expect(row(on)).toHaveFocus());
    fireEvent.click(row(on)); // Enter on a button
    const heading = () => screen.getByRole("article").querySelector("h2")!;
    await waitFor(() => expect(heading()).toHaveFocus());
    // reading: J goes on to the next one, and stays in the email
    const was = heading().textContent;
    fireEvent.keyDown(heading(), { key: "j" });
    await waitFor(() => expect(row(on + 1)).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(heading()).toHaveFocus()); expect(heading().textContent).not.toBe(was);
    // a press with the mouse leaves it on the row, so the arrows carry on from there
    fireEvent.click(row(on + 3), { detail: 1 }); await waitFor(() => expect(row(on + 3)).toHaveFocus());
  });
  it("on a phone the arrows only move, the email takes the focus with it, and Back is to its row", async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...wide(q), matches: q.includes("max-width: 859px") })) as typeof window.matchMedia;
    window.history.pushState({}, "", "/crm/emails");
    try {
      const t = makeTestCrm(); render(<OverlaysProvider idle={false}><Here /></OverlaysProvider>, { wrapper: t.Wrapper });
      const rows = () => screen.getByRole("group", { name: "Conversations" }).querySelectorAll<HTMLElement>(".kce-row-main");
      await screen.findByRole("group", { name: "Conversations" }); await waitFor(() => expect(rows().length).toBeGreaterThan(3));
      expect([...rows()].every((r) => r.tabIndex === 0)).toBe(true);
      act(() => rows()[1].focus()); fireEvent.keyDown(rows()[1], { key: "ArrowDown" });
      expect(rows()[2]).toHaveFocus(); expect(screen.queryByRole("article")).toBeNull();
      const who = rows()[2].querySelector(".kce-row-who")!.textContent;
      fireEvent.click(rows()[2]);
      await waitFor(() => expect(screen.getByRole("article").querySelector("h2")).toHaveFocus());
      await user.click(screen.getByRole("button", { name: "Back to the list" }));
      await waitFor(() => expect(rows()[2]).toHaveFocus()); expect(rows()[2].querySelector(".kce-row-who")).toHaveTextContent(who!);
    } finally { window.matchMedia = wide; }
  });
  it("on a phone the way back to the list is the step back itself, so Back never does nothing", async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...wide(q), matches: q.includes("max-width: 859px") })) as typeof window.matchMedia;
    window.history.pushState({}, "", "/crm/tasks"); window.history.pushState({}, "", "/crm/emails");
    try {
      const t = makeTestCrm(); render(<OverlaysProvider idle={false}><Here /></OverlaysProvider>, { wrapper: t.Wrapper });
      const rows = () => screen.getByRole("group", { name: "Conversations" }).querySelectorAll<HTMLElement>(".kce-row-main");
      await waitFor(() => expect(rows().length).toBeGreaterThan(3));
      fireEvent.click(rows()[1]);
      const list = await screen.findByRole("button", { name: "Back to the list" });
      expect(window.location.pathname + window.location.search).not.toBe("/crm/emails");
      fireEvent.keyDown(window, { key: "j" }); // the next one: still one step from the list
      await user.click(list.isConnected ? list : screen.getByRole("button", { name: "Back to the list" }));
      await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/crm/emails"));
      await waitFor(() => expect(rows().length).toBeGreaterThan(3));
      act(() => window.history.back());
      expect(await screen.findByText("somewhere else")).toBeInTheDocument();
      expect(window.location.pathname).toBe("/crm/tasks");
    } finally { window.matchMedia = wide; window.history.replaceState({}, "", "/"); }
  });
  it("with no mailbox, connects one from here: Google in its own tab, and says why when it can't", async () => {
    const t = makeTestCrm(), boot = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await boot(w); return { ...b, mailboxes: [] }; });
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]);
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    const tab = { close: vi.fn(), closed: false, location: { href: "" }, opener: {} }, opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    page(t);
    await t.engine().reloadModel();
    await user.click(await screen.findByRole("button", { name: "Connect Gmail" }));
    expect(opened).toHaveBeenCalledWith("", "_blank");
    expect(await screen.findByRole("alert")).toHaveTextContent(/demo/);
    expect(tab.close).toHaveBeenCalled();
    opened.mockRestore();
  });
  it("a template with a word Kanbo doesn't know says so once", async () => {
    const t = makeTestCrm();
    page(t, "templates");
    await user.click((await screen.findAllByRole("button", { name: /New template/ }))[0]);
    const sheet = await screen.findByRole("dialog");
    user.write(within(sheet).getByRole("textbox", { name: "Message" }), "Hi {{nickname}}");
    expect(await within(sheet).findAllByText(/Kanbo doesn't know/)).toHaveLength(1);
  });
});
