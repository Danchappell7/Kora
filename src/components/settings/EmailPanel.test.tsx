/* 0060 Settings › Email: hidden unless Email in Kanbo is on (a platform admin sees "waiting"), the private address
   (copy, get a new one), where forwarded mail lands, extra addresses (add → a link, remove), replies, and the
   business switch for owners (too new, blocked, the confirmation). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EmailPanel } from "./EmailPanel";
import { SettingsModal } from "../SettingsModal";
import { AuthProvider } from "../../auth/AuthProvider";
import { loadEmailStatus, setEmailClientForTests } from "../../lib/emailInKanbo";
import { fakeEmailClient, EMAIL_ON } from "../../test/emailFake";

const ADDR = "task-" + "a".repeat(32) + "@reply.kanbo.co.uk";
const SETTINGS = { address: ADDR, domain: "reply.kanbo.co.uk", place: { workspaceId: null, projectId: "p-personal" }, placeOk: true, repliesOn: true, accountEmail: "ann@me.com", senders: [] as unknown[] };
const BIZ = (p: object = {}) => ({ workspaceId: "w1", outboundOn: false, blocked: false, canChange: true, oldEnough: true, sentToday: 4, dailyCap: 150, ...p });
const places = [{ workspaceId: "w1", workspaceName: "Acme", projects: [{ id: "p1", name: "Fit-outs" }] }];

async function on(extra: Parameters<typeof fakeEmailClient>[0] = {}, invoke?: NonNullable<Parameters<typeof fakeEmailClient>[1]>["invoke"]) {
  const f = fakeEmailClient({ email_status: { data: EMAIL_ON }, email_my_settings: { data: SETTINGS }, email_business_settings: { data: BIZ() }, ...extra }, { invoke });
  setEmailClientForTests(f.client as never);
  await loadEmailStatus();
  return f;
}
afterEach(() => setEmailClientForTests(undefined));

describe("EmailPanel", () => {
  it("renders nothing while the gate is shut (before 0060), and asks nothing more", async () => {
    const f = fakeEmailClient();
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const { container } = render(<EmailPanel isAdmin places={places} ownedBusinesses={[{ id: "w1", name: "Acme" }]} />);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
  });

  it("installed but waiting for its first test email: a platform admin sees so; nobody else does", async () => {
    const f = fakeEmailClient({ email_status: { data: { ...EMAIL_ON, on: false, ready: false } } });
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    const { unmount } = render(<EmailPanel isAdmin />);
    expect(screen.getByText(/waiting for its first test email \(DEPLOYMENT\.md Step 21\.7\)/)).toBeInTheDocument();
    unmount();
    const { container } = render(<EmailPanel />);
    expect(container).toBeEmptyDOMElement();
    expect(f.calls.map((c) => c.fn)).toEqual(["email_status"]);
  });

  it("your address: copy, and a new one only after the warning", async () => {
    const write = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText: write } });
    const f = await on({ email_regenerate_address: { data: { ...SETTINGS, address: "task-" + "b".repeat(32) + "@reply.kanbo.co.uk" } } });
    render(<EmailPanel />);
    const field = await screen.findByLabelText("Forward or BCC emails here");
    expect(field).toHaveValue(ADDR);
    fireEvent.click(screen.getByRole("button", { name: "Copy Kanbo address" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(ADDR));
    fireEvent.click(screen.getByRole("button", { name: "Get a new address" }));
    const ask = screen.getByRole("group", { name: "Get a new address?" });
    expect(within(ask).getByText("Your old address stops working straight away.")).toBeInTheDocument();
    expect(f.client.rpc).not.toHaveBeenCalledWith("email_regenerate_address");
    fireEvent.click(within(ask).getByRole("button", { name: "Get a new address" }));
    await waitFor(() => expect(screen.getByLabelText("Forward or BCC emails here")).toHaveValue("task-" + "b".repeat(32) + "@reply.kanbo.co.uk"));
  });

  it("where new tasks go: Personal or a project, grouped by business; a place that stopped working says so", async () => {
    const f = await on({ email_my_settings: { data: { ...SETTINGS, placeOk: false } }, email_set_place: { data: { ...SETTINGS, place: { workspaceId: "w1", projectId: "p1" } } } });
    render(<EmailPanel places={places} />);
    expect(await screen.findByText(/You can't add tasks to that project any more, so emails go to Personal/)).toBeInTheDocument();
    const select = screen.getByLabelText("Emails you forward become tasks in");
    expect(within(select).getByRole("group", { name: "Acme" })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: "w1|p1" } });
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_set_place", { p_workspace: "w1", p_project: "p1" }));
    await waitFor(() => expect(select).toHaveValue("w1|p1"));
  });

  it("addresses you send from: add one (a link is emailed), see it unverified, remove it", async () => {
    const sender = { id: "s1", address: "ann@work.com", verified: false, sentAt: "2026-12-01T10:00:00Z" };
    const f = await on({ email_remove_sender: { data: SETTINGS } }, () => ({ data: { ok: true, settings: { ...SETTINGS, senders: [sender] } } }));
    render(<EmailPanel />);
    const input = await screen.findByLabelText("Add an address");
    fireEvent.change(input, { target: { value: "not an address" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("Enter an email address like name@example.com.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Ann@Work.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(f.client.functions.invoke).toHaveBeenCalledWith("email-send", { body: { action: "verify_sender", address: "ann@work.com" } }));
    expect(await screen.findByText(/Check your inbox: we sent a link/)).toBeInTheDocument();
    expect(screen.getByText("Not verified yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove ann@work.com" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_remove_sender", { p_id: "s1" }));
    await waitFor(() => expect(screen.queryByText("ann@work.com")).toBeNull());
  });

  it("an address someone else has verified reads plainly", async () => {
    await on({}, () => ({ error: { name: "FunctionsHttpError", context: { status: 409, json: () => Promise.resolve({ error: "already" }) } } }));
    render(<EmailPanel />);
    fireEvent.change(await screen.findByLabelText("Add an address"), { target: { value: "boss@work.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("That address is already in use on another Kanbo account.")).toBeInTheDocument();
  });

  it("reply by email: a switch", async () => {
    const f = await on({ email_set_replies: { data: { ...SETTINGS, repliesOn: false } } });
    render(<EmailPanel />);
    const sw = await screen.findByRole("switch", { name: "Reply to Kanbo's emails" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    fireEvent.click(sw);
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_set_replies", { p_on: false }));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
  });

  it("the business switch: owners only, confirmed before it goes on", async () => {
    const f = await on({ email_set_outbound: { data: BIZ({ outboundOn: true }) } });
    render(<EmailPanel ownedBusinesses={[{ id: "w1", name: "Acme" }]} />);
    const sw = await screen.findByRole("switch", { name: "Let people in Acme email people outside Kanbo from tasks" });
    expect(screen.getByText("4 of 150 emails sent today.")).toBeInTheDocument();
    fireEvent.click(sw);
    expect(screen.getByText("People in Acme will be able to email anyone from a task. Each email shows their name and Acme. Switch on?")).toBeInTheDocument();
    expect(f.client.rpc).not.toHaveBeenCalledWith("email_set_outbound", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Switch on" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_set_outbound", { p_workspace: "w1", p_on: true }));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
  });

  it("too new, blocked, and businesses you can't change", async () => {
    await on({ email_business_settings: (a) => ({ data: (a as { p_workspace: string }).p_workspace === "w1" ? BIZ({ oldEnough: false }) : (a as { p_workspace: string }).p_workspace === "w2" ? BIZ({ workspaceId: "w2", blocked: true }) : BIZ({ workspaceId: "w3", canChange: false }) }) });
    render(<EmailPanel ownedBusinesses={[{ id: "w1", name: "Acme" }, { id: "w2", name: "Beta" }, { id: "w3", name: "Gamma" }]} />);
    const acme = await screen.findByRole("switch", { name: /people in Acme/ });
    expect(acme).toBeDisabled();
    expect(screen.getByText("Available 7 days after the business was created.")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /people in Beta/ })).toBeDisabled();
    expect(screen.getByText("Switched off by Kanbo.")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /people in Gamma/ })).toBeNull();
  });
});

describe("Settings › Email tab", () => {
  const props = () => ({
    open: true, onClose: vi.fn(), initial: { firstName: "Ann", lastName: "Smith", pronouns: "", avatarUrl: null }, email: "ann@me.com",
    color: "oklch(0.6 0.2 264)", onUpload: vi.fn(async () => "blob:x"), onSave: vi.fn(async () => {}), onExport: vi.fn(), onDeleteAccount: vi.fn(async () => {}),
    emailInKanbo: { places, ownedBusinesses: [] },
  });
  const emailTab = () => screen.queryByRole("tab", { name: /^Email$/ });

  it("isn't there before 0060", async () => {
    const f = fakeEmailClient();
    setEmailClientForTests(f.client as never);
    await loadEmailStatus();
    render(<AuthProvider><SettingsModal {...props()} /></AuthProvider>);
    expect(emailTab()).toBeNull();
  });

  it("is there, after Calendar & integrations, while email is on", async () => {
    await on();
    render(<AuthProvider><SettingsModal {...props()} section="email" /></AuthProvider>);
    const names = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(names.indexOf("Email")).toBe(names.indexOf("Calendar & integrations") + 1);
    expect(await screen.findByLabelText("Forward or BCC emails here")).toHaveValue(ADDR);
  });
});
