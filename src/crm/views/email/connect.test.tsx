/* Bringing a mailbox in: who is kept out before anything is read, who can connect Gmail at all yet, what came in, and the way back when Google has cut one off. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox } from "../../../../supabase/functions/_shared/crm/types";
import { mailApi } from "../../../lib/mail/mailApi";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { GetStarted, useStart } from "../home/Start";
import { Mailbox } from "../settings/Mailbox";
import { ConnectMailbox, NeedMailbox, NewMailbox } from "./connect";
import { ASK_FIRST } from "./mayConnect";
import { setOff, SyncStatus } from "./parts";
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
  const OLD = { id: "old-account", provider: "google", address: "old@us.test" }, OTHER = { id: "other-account", provider: "google", address: "other@us.test" };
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
