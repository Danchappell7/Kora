/* Bringing a mailbox in: who is kept out before anything is read, who can connect Gmail at all yet, what came in, and the way back when Google has cut one off. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox } from "../../../../supabase/functions/_shared/crm/types";
import { takeConnectFrom } from "../../../lib/mail/connectFrom";
import { mailApi } from "../../../lib/mail/mailApi";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { ShellContext, type ShellInfo } from "../../shell/ShellContext";
import { GetStarted, useStart } from "../home/Start";
import { Mailbox } from "../settings/Mailbox";
import { ConnectMailbox, NeedMailbox, NewMailbox } from "./connect";
import { ASK_FIRST } from "./mayConnect";
import { endTrip, setOff, SyncStatus } from "./parts";
import { user } from "./testUser";

const boot = (t: TestCrm) => t.backend.bootSync(t.workspaceId);
const box = (t: TestCrm) => boot(t).mailboxes.find((m) => m.userId === boot(t).me.id && m.enabled)!;
const wrap = (t: TestCrm, ui: JSX.Element) => render(<OverlaysProvider idle={false}>{ui}</OverlaysProvider>, { wrapper: t.Wrapper });
const ready = (t: TestCrm) => act(async () => { await t.engine().reloadModel(); });
/** the CRM as somebody has it who isn't in the demo and has no mailbox in it */
const outside = (t: TestCrm, mine: (m: CrmMailbox) => CrmMailbox[] = () => []) => {
  Object.defineProperty(t.backend, "kind", { value: "supabase", configurable: true });
  const real = t.backend.boot.bind(t.backend), me = boot(t).me.id;
  vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.flatMap((m) => (m.userId === me ? mine(m) : [m])) }; });
};
const NEW = { id: "new-account", provider: "google", address: "new@us.test" };
/** what the app notes as Google brings them back: what they'd pressed (a card that adds one: the workspace; "Connect again": the mailbox), what went wrong, and the one they chose */
const cameBack = (pressed: string, said: string, id?: string, ago = 0) => localStorage.setItem("kanbo-crm-mail-for", JSON.stringify([pressed, Date.now() - ago, said, id]));
const OLD_ONE = { id: "old-account", provider: "google", address: "old@us.test" };
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
let tab: { close: ReturnType<typeof vi.fn>; closed: boolean; opener: unknown; location: { href: string } };
beforeEach(() => {
  localStorage.clear(); window.history.replaceState({}, "", "/crm/settings/email");
  tab = { close: vi.fn(), closed: false, opener: {}, location: { href: "" } };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("who's kept out", () => {
  it("is asked before anything is read, and saved with the mailbox: what's added, and what's typed and not added yet", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t) }), read = vi.spyOn(t.backend, "syncMailbox");
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    wrap(t, <ConnectMailbox />); await ready(t);
    const list = await screen.findByRole("group", { name: "Keep out of this mailbox" }), field = within(list).getByRole("textbox");
    expect(screen.getByText(/everyone you've been in touch with in the last 12 months/)).toHaveTextContent(/family and friends too/);
    fireEvent.change(field, { target: { value: "Mum@Home.test, solicitor.test" } });
    await user.click(within(list).getByRole("button", { name: "Add" }));
    expect(await within(list).findByText("mum@home.test")).toBeInTheDocument();
    // half an address stops it, rather than quietly letting them in
    fireEvent.change(field, { target: { value: "gp@" } });
    await user.click(screen.getByRole("button", { name: "Use this mailbox" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("gp@ isn't an email address or a website.");
    expect(save).not.toHaveBeenCalled(); expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "gp@surgery.test" } });
    await user.click(screen.getByRole("button", { name: "Use this mailbox" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toEqual({ mailAccountId: NEW.id, share: "subject", enabled: true, blockList: ["mum@home.test", "solicitor.test", "gp@surgery.test"] });
    expect(read).not.toHaveBeenCalled();
    expect(await screen.findByText(/leaving out who you listed/)).toBeInTheDocument();
  });
  it("can be left empty, and then says nothing about a list", async () => {
    const t = makeTestCrm(), save = vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t) });
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ mailAccountId: NEW.id, share: "subject", enabled: true }));
  });
});

describe("somebody Google won't let in yet", () => {
  it("is told what to ask for first, with a quiet way on for anyone already added", async () => {
    const t = makeTestCrm(), url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    outside(t); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    wrap(t, <ConnectMailbox />); await ready(t);
    expect(await screen.findByText(ASK_FIRST)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Gmail" })).toBeNull();
    const on = screen.getByRole("button", { name: "Already added? Connect Gmail" });
    expect(on).not.toHaveAttribute("data-variant", "primary");
    await user.click(on);
    await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/")); expect(url).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/If Google says access is blocked, your address hasn't been added yet/)).toBeInTheDocument();
  });
  it("isn't anyone who has connected a mailbox, in the CRM or only in Kanbo", async () => {
    const t = makeTestCrm(); outside(t);
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    wrap(t, <ConnectMailbox />); await ready(t);
    expect(await screen.findByRole("button", { name: "Use this mailbox" })).toBeInTheDocument();
    expect(screen.queryByText(ASK_FIRST)).toBeNull();
  });
  it("doesn't have it as the thing to do first on Home, nor kept there by it alone", async () => {
    const Home = () => { const start = useStart(); return <><p>{start.showing ? "steps" : "no steps"}</p><GetStarted start={start} /></>; };
    const t = makeTestCrm(); outside(t);
    const asked = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    wrap(t, <Home />); await ready(t);
    // (people, companies and deals are all there in the sample)
    await waitFor(() => expect(asked).toHaveBeenCalled()); expect(await screen.findByText("no steps")).toBeInTheDocument();
  });
  it("sees why on Home, beside what they can do", async () => {
    const Home = () => <GetStarted start={useStart()} />;
    const t = makeTestCrm({ data: "empty" }); outside(t);
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    wrap(t, <Home />); await ready(t);
    const step = (await screen.findByText(ASK_FIRST)).closest("li")!;
    expect(within(step).getByRole("button", { name: "Already added? Connect" })).not.toHaveAttribute("data-variant", "primary");
    expect(screen.getByRole("button", { name: "Import a file" })).toHaveAttribute("data-variant", "primary");
  });
  it("is what a page that needs a mailbox leads to, without a purple button", async () => {
    const t = makeTestCrm(); outside(t); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    wrap(t, <NeedMailbox>Sequences send from your own mailbox.</NeedMailbox>); await ready(t);
    const go = await screen.findByRole("button", { name: "Connect" }); expect(go).not.toHaveAttribute("data-variant", "primary");
    await user.click(go); expect(await screen.findByText(ASK_FIRST)).toBeInTheDocument();
  });
});

describe("a different Gmail from the one Kanbo has", () => {
  const OLD = OLD_ONE, OTHER = { id: "other-account", provider: "google", address: "other@us.test" };
  const use = async (t: TestCrm) => { const save = vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t) }); await user.click(screen.getByRole("button", { name: "Use this mailbox" })); await waitFor(() => expect(save).toHaveBeenCalledTimes(1)); return save.mock.calls[0][0].mailAccountId; };
  const again = async (all: { mock: { calls: unknown[] } }) => { const n = all.mock.calls.length; fireEvent.focus(window); await waitFor(() => expect(all.mock.calls.length).toBeGreaterThan(n)); };

  it("can be connected from there, and is the one picked when it arrives", async () => {
    const t = makeTestCrm(), url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/"), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD]);
    wrap(t, <ConnectMailbox />); await ready(t);
    expect(await screen.findByText(OLD.address)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Connect a different Gmail" }));
    await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/")); expect(url).toHaveBeenCalledWith("google", undefined); // Google asks which account
    expect(await screen.findByText(/If Google says access is blocked, Kanbo's admin has to add that address/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Google again" })).toBeInTheDocument();
    all.mockResolvedValue([OLD, NEW]); await again(all);
    // it's said that it worked, by name, with what's left to do
    expect(await screen.findByRole("heading", { name: `${NEW.address} is connected` })).toBeInTheDocument(); expect(screen.getByText("One step left.").closest("p")).toHaveTextContent("Choose what teammates see, then press Use this mailbox.");
    expect(screen.queryByText(/Google is open in another tab/)).toBeNull(); expect(screen.queryByText(OLD.address)).toBeNull();
    expect(await use(t)).toBe(NEW.id);
  });
  it("is the one picked in the tab Google came back to as well, and can still be changed", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD, NEW]);
    setOff(Date.now(), [OLD.id]); wrap(t, <ConnectMailbox />); await ready(t);
    await screen.findByRole("heading", { name: `${NEW.address} is connected` }); await user.click(screen.getByRole("button", { name: "Use a different mailbox" }));
    const pick = await screen.findByRole("combobox", { name: "Mailbox" }); expect(pick).toHaveValue(NEW.id); expect(screen.getByRole("button", { name: "Connect a different Gmail" })).toBeInTheDocument();
    fireEvent.change(pick, { target: { value: OLD.id } }); expect(pick).toHaveValue(OLD.id);
    expect(await use(t)).toBe(OLD.id);
  });
  it("leaves what they'd picked alone when they come back without one", async () => {
    const t = makeTestCrm(); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD, OTHER]);
    wrap(t, <ConnectMailbox />); await ready(t);
    fireEvent.change(await screen.findByRole("combobox", { name: "Mailbox" }), { target: { value: OTHER.id } });
    await user.click(screen.getByRole("button", { name: "Connect a different Gmail" })); await screen.findByRole("button", { name: "Open Google again" });
    await again(all); expect(screen.getByRole("combobox", { name: "Mailbox" })).toHaveValue(OTHER.id);
    expect(await use(t)).toBe(OTHER.id);
  });
  it("isn't said to be connected when they come back without one", async () => {
    const t = makeTestCrm(), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD]);
    setOff(Date.now(), [OLD.id]); wrap(t, <NewMailbox />); await ready(t); await waitFor(() => expect(all).toHaveBeenCalled());
    await again(all); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(screen.queryByRole("dialog")).toBeNull();
    all.mockResolvedValue([OLD, NEW]); fireEvent.focus(window);
    const said = await screen.findByRole("dialog", { name: "Finish connecting your email" });
    expect(await within(said).findByRole("heading", { name: `${NEW.address} is connected` })).toBeInTheDocument();
  });
  it("starts on the newest when no trip says which: the oldest is the one whose sign-in has had longest to run out", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD, OTHER, NEW]);
    wrap(t, <ConnectMailbox />); await ready(t);
    expect(await screen.findByRole("combobox", { name: "Mailbox" })).toHaveValue(NEW.id); expect(await use(t)).toBe(NEW.id);
  });
  it("one Kanbo had already is come back with all the same, in the tab they left and the one Google came back to", async () => {
    const t = makeTestCrm(), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD, OTHER]); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const { unmount } = wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect a different Gmail" })); await screen.findByRole("button", { name: "Open Google again" });
    cameBack(t.workspaceId, "", OLD.id); await again(all);
    expect(await screen.findByRole("heading", { name: `${OLD.address} is connected` })).toBeInTheDocument(); expect(screen.queryByText(/Google is open in another tab/)).toBeNull();
    unmount(); wrap(t, <NewMailbox />); await ready(t);
    const said = await screen.findByRole("dialog", { name: "Finish connecting your email" });
    expect(await within(said).findByRole("heading", { name: `${OLD.address} is connected` })).toBeInTheDocument();
    expect(await use(t)).toBe(OLD.id);
  });
  it("one that's in this CRM too: says so, in both, but not over whatever they open later", async () => {
    const t = makeTestCrm(), mine = { id: box(t).mailAccountId!, provider: "google", address: box(t).address }, words = `${mine.address} is connected, and in the CRM already. To add another mailbox, choose a different account at Google.`;
    const all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD, mine]); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const { unmount } = wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect a different Gmail" })); await screen.findByRole("button", { name: "Open Google again" });
    cameBack(t.workspaceId, "", mine.id); await again(all);
    expect(await screen.findByText(words)).toBeInTheDocument(); expect(screen.queryByText(/Google is open in another tab/)).toBeNull(); expect(screen.getByRole("button", { name: "Connect a different Gmail" })).toBeInTheDocument();
    unmount(); const other = wrap(t, <NewMailbox />); await ready(t);
    expect(within(await screen.findByRole("dialog", { name: "Finish connecting your email" })).getByText(words)).toBeInTheDocument(); other.unmount();
    // a page that was open before they came back, with nothing on it about mailboxes
    localStorage.removeItem("kanbo-crm-mail-for"); wrap(t, <NewMailbox />); await ready(t); cameBack(t.workspaceId, "", mine.id); await again(all); await pause();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("one Google wants signing in to again can be, from where it says so", async () => {
    const t = makeTestCrm(), url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/"), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD]);
    vi.spyOn(t.backend, "saveMailbox").mockRejectedValue(new CrmError("UNKNOWN", `Google wants you to sign in to ${OLD.address} again first.`));
    wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    await user.click(await screen.findByRole("button", { name: "Sign in again" })); expect(screen.getByRole("alert")).toHaveTextContent(`Google wants you to sign in to ${OLD.address} again first.`);
    await waitFor(() => expect(url).toHaveBeenCalledWith("google", OLD.address));
    cameBack(t.workspaceId, "", OLD.id); await again(all);
    expect(await screen.findByRole("heading", { name: `${OLD.address} is connected` })).toBeInTheDocument(); expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("whose CRM it's going into", () => {
  const named = (ui: JSX.Element) => <ShellContext.Provider value={{ workspace: { name: "Foundrise" } } as ShellInfo}>{ui}</ShellContext.Provider>;
  it("is said on the card and in the message, and goes to Google and back with them", async () => {
    const t = makeTestCrm(), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    window.history.replaceState({}, "", "/crm/settings/email?from=home"); wrap(t, named(<ConnectMailbox />)); await ready(t);
    expect(await screen.findByRole("heading", { name: "Connect your email to Foundrise's CRM" })).toBeInTheDocument();
    all.mockResolvedValue([NEW]); fireEvent.focus(window); expect(await screen.findByRole("heading", { name: "Bring your email into Foundrise's CRM" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Connect a different Gmail" })); await screen.findByRole("button", { name: "Open Google again" });
    expect(takeConnectFrom()).toBe(`/crm/settings/email?from=home&ws=${t.workspaceId}`); // (the CRM opens whichever that names)
    const second = { ...NEW, id: "second", address: "second@us.test" }; all.mockResolvedValue([NEW, second]); fireEvent.focus(window);
    await screen.findByRole("heading", { name: "second@us.test is connected" });
    expect(screen.getByText("One step left.").closest("p")).toHaveTextContent("Its people and conversations come into Foundrise's CRM from then on.");
    vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t), address: second.address }); await user.click(screen.getByRole("button", { name: "Use this mailbox" }));
    expect(await screen.findByText(/^second@us\.test is in Foundrise's CRM\./)).toBeInTheDocument();
  });
  it("another workspace's CRM doesn't take it for its own: nothing opens over it, and connecting one there leaves the trip alone", async () => {
    const other = makeTestCrm({ workspaceId: "ws-rillbrook" }), asked = vi.spyOn(other.backend, "mailAccounts").mockResolvedValue([NEW]); outside(other);
    setOff(Date.now(), [], "ws-foundrise"); const { unmount } = wrap(other, <NewMailbox />); await ready(other); fireEvent.focus(window); await pause();
    expect(asked).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog")).toBeNull(); unmount();
    const page = wrap(other, <ConnectMailbox />); await ready(other); expect(await screen.findByRole("heading", { name: "Bring your email into the CRM" })).toBeInTheDocument();
    vi.spyOn(other.backend, "saveMailbox").mockResolvedValue({ ...box(makeTestCrm()) }); await user.click(await screen.findByRole("button", { name: "Use this mailbox" })); await screen.findByText(/is in the CRM/); page.unmount();
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]); wrap(t, <NewMailbox />); await ready(t);
    expect(await screen.findByRole("dialog", { name: "Finish connecting your email" })).toHaveTextContent(NEW.address);
  });
  it("connecting one in this CRM is the end of the trip: nothing offers it again on the next page", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE, NEW]); vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t) });
    setOff(Date.now(), [OLD_ONE.id], t.workspaceId); const { unmount } = wrap(t, <ConnectMailbox />); await ready(t); await screen.findByRole("heading", { name: `${NEW.address} is connected` });
    await user.click(screen.getByRole("button", { name: "Use this mailbox" })); await screen.findByText(/is in the CRM/); unmount();
    wrap(t, <NewMailbox />); await ready(t); fireEvent.focus(window); await pause(); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("when it didn't go well at Google", () => {
  const WHY = "Your mailbox wasn't connected. It was cancelled at Google, or took more than 10 minutes. Try again.";
  it("the card says why, until they press something", async () => {
    const t = makeTestCrm(), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]), url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const { unmount } = wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect Gmail" })); await screen.findByText(/Google is open in another tab/);
    cameBack(t.workspaceId, WHY); fireEvent.focus(window);
    expect(await screen.findByRole("alert")).toHaveTextContent(WHY); expect(screen.queryByText(/Google is open in another tab/)).toBeNull();
    // still there for whoever looks away and back, or opens the page again
    fireEvent.focus(window); await pause(); expect(screen.getByRole("alert")).toHaveTextContent(WHY);
    unmount(); wrap(t, <ConnectMailbox />); await ready(t); expect(await screen.findByRole("alert")).toHaveTextContent(WHY); expect(all).toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Connect Gmail" })); await waitFor(() => expect(url).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull(); expect(screen.getByText(/Google is open in another tab/)).toBeInTheDocument();
  });
  it("the card says why beside a choice of mailboxes too, for half an hour", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE, NEW]); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const { unmount } = wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect a different Gmail" })); await screen.findByRole("button", { name: "Open Google again" });
    cameBack(t.workspaceId, WHY); fireEvent.focus(window);
    expect(await screen.findByRole("alert")).toHaveTextContent(WHY); expect(screen.getByRole("combobox", { name: "Mailbox" })).toHaveValue(NEW.id); expect(screen.getByRole("button", { name: "Connect a different Gmail" })).toBeInTheDocument(); unmount();
    cameBack(t.workspaceId, WHY, undefined, 31 * 60_000); wrap(t, <ConnectMailbox />); await ready(t); await screen.findByRole("combobox", { name: "Mailbox" }); expect(screen.queryByRole("alert")).toBeNull();
  });
  it("a page with no card of its own opens the window with it, once", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    setOff(Date.now(), [], t.workspaceId); cameBack(t.workspaceId, WHY); const { unmount } = wrap(t, <NewMailbox />); await ready(t);
    const said = await screen.findByRole("dialog", { name: "Finish connecting your email" });
    expect(await within(said).findByRole("alert")).toHaveTextContent(WHY); expect(within(said).getByRole("button", { name: "Connect Gmail" })).toBeInTheDocument();
    await user.click(within(said).getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    unmount(); wrap(t, <NewMailbox />); await ready(t); await pause(); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("read on the card, it doesn't open a window on every page they go to after, though the card still has it", async () => {
    const t = makeTestCrm(), used = { id: box(t).mailAccountId!, provider: "google", address: box(t).address }; vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([used]);
    for (const [said, id, words] of [[WHY, undefined, WHY], ["", used.id, `${used.address} is connected, and in the CRM already.`]] as const) {
      setOff(Date.now() - 180_000, [used.id], t.workspaceId); cameBack(t.workspaceId, said, id, 120_000);
      const page = wrap(t, <NewMailbox />); await ready(t); await pause(); expect(screen.queryByRole("dialog")).toBeNull(); page.unmount();
      const card = wrap(t, <ConnectMailbox />); await ready(t); expect(await screen.findByText(words, { exact: false })).toBeInTheDocument(); card.unmount();
    }
  });
  it("connecting one again: it's beside that mailbox, and nothing opens over it", async () => {
    const t = makeTestCrm(), me = { ...box(t), error: "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on." }, real = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? me : m)) }; });
    vi.spyOn(t.backend, "syncMailbox").mockRejectedValue(new CrmError("RECONNECT" as never, me.error)); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE]);
    cameBack(me.id, WHY); wrap(t, <><SyncStatus /><NewMailbox /></>); await ready(t);
    const row = (await screen.findByText(/Kanbo lost its connection to/)).closest<HTMLElement>(".kce-notice")!;
    expect(within(row).getByRole("button", { name: "Connect again" })).toBeInTheDocument(); expect(row).toHaveTextContent(WHY); expect(screen.queryByRole("dialog")).toBeNull();
    // one from a card that adds a mailbox isn't about this one
    cameBack(t.workspaceId, WHY); fireEvent.focus(window); await waitFor(() => expect(row).not.toHaveTextContent(WHY));
  });
  it("connecting one again from its row in Settings: it's said there, and the one that Kanbo has besides isn't offered", async () => {
    const t = makeTestCrm(), me = { ...box(t), error: "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on." }; vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    vi.spyOn(t.backend, "syncMailbox").mockRejectedValue(new CrmError("RECONNECT" as never, me.error)); const all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE]);
    wrap(t, <><Mailbox mailbox={me} /><NewMailbox /></>); await ready(t); const row = (await screen.findByText(/Kanbo lost its connection to this mailbox/)).closest<HTMLElement>(".kcx-card")!;
    await user.click(within(row).getByRole("button", { name: "Connect again" })); await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/")); expect(row).not.toHaveTextContent(WHY);
    cameBack(me.id, WHY); fireEvent.focus(window); await waitFor(() => expect(row).toHaveTextContent(WHY));
    await pause(); expect(all).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a mailbox connected in the other tab", () => {
  it("is offered on the page that was waiting, however often it had looked before", async () => {
    const t = makeTestCrm(), all = vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([]);
    setOff(Date.now()); wrap(t, <NewMailbox />); await ready(t);
    await waitFor(() => expect(all).toHaveBeenCalledTimes(1)); expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.focus(window); await waitFor(() => expect(all).toHaveBeenCalledTimes(2)); expect(screen.queryByRole("dialog")).toBeNull();
    all.mockResolvedValue([NEW]); fireEvent.focus(window);
    expect(await screen.findByRole("dialog", { name: "Finish connecting your email" })).toHaveTextContent(NEW.address);
  });
  it("and finished there: the window goes by itself, but not for having been left a while", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE, NEW]);
    setOff(Date.now(), [OLD_ONE.id], t.workspaceId); wrap(t, <NewMailbox />); await ready(t);
    const said = await screen.findByRole("dialog", { name: "Finish connecting your email" }), field = await within(said).findByRole("textbox");
    fireEvent.change(field, { target: { value: "mum@home.test" } });
    const later = Date.now() + 45 * 60_000, clock = vi.spyOn(Date, "now").mockReturnValue(later); fireEvent.focus(window); await pause();
    expect(field).toBeInTheDocument(); expect(field).toHaveValue("mum@home.test"); clock.mockRestore();
    setOff(null); window.dispatchEvent(new Event("storage")); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("another workspace's, begun or finished meanwhile, leaves the window and what's typed in it alone", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([OLD_ONE, NEW]); const save = vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...box(t) });
    setOff(Date.now(), [OLD_ONE.id], t.workspaceId); wrap(t, <NewMailbox />); await ready(t);
    const said = await screen.findByRole("dialog", { name: "Finish connecting your email" }), field = await within(said).findByRole("textbox"); fireEvent.change(field, { target: { value: "mum@home.test" } });
    for (const elsewhere of [() => setOff(Date.now(), [OLD_ONE.id, NEW.id], "ws-other"), () => endTrip("ws-other")]) {
      elsewhere(); fireEvent(window, new Event("storage")); await pause(); expect(field).toBeInTheDocument(); expect(field).toHaveValue("mum@home.test");
    }
    await user.click(within(said).getByRole("button", { name: "Use this mailbox" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith({ mailAccountId: NEW.id, share: "subject", enabled: true, blockList: ["mum@home.test"] });
  });
  it("and finished in the one they left: the tab Google came back to sees it's in, and stops offering it", async () => {
    const t = makeTestCrm(), there = { on: false }; outside(t, (m) => (there.on ? [{ ...m, mailAccountId: NEW.id, address: NEW.address }] : [])); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    setOff(Date.now(), [], t.workspaceId); wrap(t, <ConnectMailbox />); await ready(t); await screen.findByRole("button", { name: "Use this mailbox" });
    there.on = true; endTrip(t.workspaceId); fireEvent.focus(window); await waitFor(() => expect(screen.queryByRole("button", { name: "Use this mailbox" })).toBeNull());
  });
  it("and a card they pressed stops saying Google is open", async () => {
    const t = makeTestCrm(), used = { id: box(t).mailAccountId!, provider: "google", address: box(t).address }; vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([used]); vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect Gmail" })); await screen.findByText(/Google is open in another tab/);
    setOff(null); fireEvent.focus(window); await waitFor(() => expect(screen.queryByText(/Google is open in another tab/)).toBeNull()); expect(screen.getByRole("button", { name: "Connect Gmail" })).toBeInTheDocument();
  });
  it("isn't offered twice where the page has its own way to connect one", async () => {
    const t = makeTestCrm(); vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    setOff(Date.now()); wrap(t, <><ConnectMailbox /><NewMailbox /></>); await ready(t); fireEvent.focus(window);
    await screen.findByRole("button", { name: "Use this mailbox" }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("what came in", () => {
  it("is said where the mailbox was being read, with the way to it, once", async () => {
    const t = makeTestCrm(), me = box(t);
    const real = t.backend.boot.bind(t.backend), at = { n: 10 };
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? { ...m, progress: at.n } : m)) }; });
    vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => { at.n = 100; return { ...me, progress: 100, error: null }; });
    const { unmount } = wrap(t, <SyncStatus />); await ready(t);
    const line = (await screen.findByText(/Kanbo has read the last 12 months/)).closest('[role="status"]')!;
    const count = (slug: string) => [...t.backend.space.records.values()].filter((r) => r.objectId === boot(t).objects.find((o) => o.slug === slug)!.id).length;
    await waitFor(() => expect(line).toHaveTextContent(`Your CRM now has ${count("people")} people and ${count("companies")} companies.`));
    expect(within(line as HTMLElement).getByRole("link", { name: /companies/ })).toHaveAttribute("href", "/crm/o/companies");
    unmount();
    wrap(t, <SyncStatus />); await ready(t); expect(screen.queryByText(/Kanbo has read/)).toBeNull();
  });
});

describe("a first read that's being followed", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("carries on past a look that got no answer, and says so only when that keeps happening, until one does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), me = box(t), real = t.backend.boot.bind(t.backend), lost = new CrmError("OFFLINE", "Kanbo couldn't be reached. Check your connection and try again.");
    // (what it's told when the laptop slept past the hour a sign-in to Kanbo lasts, and wakes before its network: nothing to do with Google)
    const asleep = new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.");
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? { ...m, progress: 10 } : m)) }; });
    const at = (progress: number) => ({ ...me, progress, error: null }), sync = vi.spyOn(t.backend, "syncMailbox").mockResolvedValueOnce(at(40)).mockRejectedValueOnce(asleep).mockResolvedValueOnce(at(60)).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockResolvedValue(at(80));
    const on = async (n: number) => { while (sync.mock.calls.length < n) await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
    wrap(t, <SyncStatus />); await ready(t);
    const far = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");
    await on(2); expect(far()).toBe("40"); expect(screen.queryByRole("alert")).toBeNull();
    await on(3); expect(far()).toBe("60");
    await on(5); expect(far()).toBe("60"); expect(screen.queryByRole("alert")).toBeNull();
    await on(6); expect(screen.getByRole("alert")).toHaveTextContent("Kanbo couldn't be reached."); expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await on(7); expect(screen.queryByRole("alert")).toBeNull(); expect(far()).toBe("80");
  });
  it("is told at once when Google wants signing in to again, and stops asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), me = box(t), real = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? { ...m, progress: 10 } : m)) }; });
    const sync = vi.spyOn(t.backend, "syncMailbox").mockRejectedValue(new CrmError("UNKNOWN", "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on."));
    wrap(t, <SyncStatus />); await ready(t);
    expect(await screen.findByRole("button", { name: "Connect again" })).toBeInTheDocument(); expect(sync).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); expect(sync).toHaveBeenCalledTimes(1);
  });
});

describe("what came in, when it was all there at once", () => {
  it("is still said on the row that has just joined", async () => {
    const t = makeTestCrm(), me = { ...box(t), id: "fresh", mailAccountId: NEW.id, address: NEW.address }, real = t.backend.boot.bind(t.backend), here = { yes: false };
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: here.yes ? [...b.mailboxes, { ...me, progress: 100 }] : b.mailboxes }; });
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([NEW]);
    vi.spyOn(t.backend, "saveMailbox").mockImplementation(async () => { here.yes = true; return { ...me, progress: 0 }; }); // the server had read it all by the time the page asked again
    wrap(t, <><ConnectMailbox /><SyncStatus /></>); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    expect(await screen.findByText(/Kanbo has read the last 12 months of new@us.test/)).toBeInTheDocument();
    // the message in the corner is still up, and doesn't say it's still reading
    expect(screen.getByText(/new@us.test is in the CRM/)).toHaveTextContent("come in by themselves."); expect(screen.queryByText(/is reading/)).toBeNull();
  });
});

describe("a mailbox Google has cut off", () => {
  it("offers to connect it again, for that address, and is read again when they're back", async () => {
    const t = makeTestCrm(), me = { ...box(t), error: "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on." };
    const real = t.backend.boot.bind(t.backend), ok = { yes: false };
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id && !ok.yes ? me : m)) }; });
    const sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => { if (!ok.yes) throw new CrmError("RECONNECT" as never, me.error); return { ...me, error: null }; });
    const url = vi.spyOn(mailApi, "connectUrl").mockResolvedValue("https://accounts.test/");
    const Row = () => <Mailbox mailbox={boot(t).mailboxes.find((m) => m.id === me.id) && !ok.yes ? me : { ...me, error: null }} />;
    const { rerender } = wrap(t, <Row />); await ready(t);
    expect(await screen.findByText(/Kanbo lost its connection to this mailbox/)).toBeInTheDocument();
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1)); // looked at once by itself: they may have just come back
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Connect again" }));
    await waitFor(() => expect(url).toHaveBeenCalledWith("google", me.address));
    ok.yes = true; fireEvent.focus(window);
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    rerender(<OverlaysProvider idle={false}><Row /></OverlaysProvider>);
    await waitFor(() => expect(screen.queryByText(/lost its connection/)).toBeNull());
  });
  it("another kind of trouble still gets Try again, which reads it however far it had got", async () => {
    const t = makeTestCrm(), me = { ...box(t), error: "Google didn't answer." }, sync = vi.spyOn(t.backend, "syncMailbox").mockResolvedValue({ ...me, error: null });
    const real = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? me : m)) }; });
    wrap(t, <Mailbox mailbox={me} />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(sync).toHaveBeenCalledWith(me.id));
  });
});
