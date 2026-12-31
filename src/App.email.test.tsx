/* 0060 Email in Kanbo, live safety: until 0060 is in AND switched on, the app is exactly as before — no Email tab,
   no task section, no confirm card — and email_status is the only email call it makes (whatever its error).
   A platform admin sees "waiting" once it's installed; with it on, Settings › Email, the task section and the
   ?email_confirm= card appear. (The app runs in demo mode; the email client is a fake.) */
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import App from "./App";
import { loadAllChunks } from "./lib/lazyLoad";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { store } from "./data/store";
import { setEmailClientForTests } from "./lib/emailInKanbo";
import { fakeEmailClient, EMAIL_ON } from "./test/emailFake";

beforeAll(loadAllChunks, 60_000);

const boot = async () => {
  render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>);
  await waitFor(() => expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument());
};
const key = (k: string, opts: Record<string, unknown> = {}) => fireEvent.keyDown(document.body, { key: k, ...opts });
const at = (path: string) => window.history.replaceState(null, "", path);
const TOKEN = "0123456789abcdef0123456789abcdef";
const spies: { mockRestore: () => void }[] = [];

afterEach(() => {
  spies.splice(0).forEach((s) => s.mockRestore());
  setEmailClientForTests(undefined);
  localStorage.clear(); sessionStorage.clear();
  at("/");
});

async function openSettings() {
  const panel = screen.queryByRole("dialog", { name: /^Task:/ });
  if (panel) {
    fireEvent.click(within(panel).getByRole("button", { name: "Close task" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Task:/ })).toBeNull());
  }
  key(",", { metaKey: true });
  return screen.findByRole("dialog", { name: /Settings/ });
}
const onlyStatus = (calls: { fn: string }[]) => expect(calls.length > 0 && calls.every((c) => c.fn === "email_status")).toBe(true);

describe("App · Email in Kanbo before 0060 (and whenever email_status fails)", () => {
  for (const [label, answers] of [
    ["the function is missing", {}],
    ["any other error", { email_status: { error: { code: "500", message: "Internal error" } } }],
    ["installed, switched on, no test email yet (a member)", { email_status: { data: { ...EMAIL_ON, on: false, ready: false } } }],
  ] as const) {
    it(`${label}: no task section, no Email tab, no confirm card, and only email_status is asked`, async () => {
      const f = fakeEmailClient(answers as never, { tables: { email_conversations: [], task_emails: [] } });
      setEmailClientForTests(f.client as never);
      at(`/today?task=t-1&email_confirm=${TOKEN}`);
      await boot();
      // the link leaves the address bar at once
      expect(window.location.href).not.toContain(TOKEN);
      const panel = await screen.findByRole("dialog", { name: /^Task:/ });
      await act(async () => {});
      expect(within(panel).queryByRole("heading", { name: /^Email/ })).toBeNull();
      expect(screen.queryByRole("dialog", { name: /Confirm this address/ })).toBeNull();
      const settings = await openSettings();
      await act(async () => {});
      expect(within(settings).queryByRole("tab", { name: /^Email$/ })).toBeNull();
      onlyStatus(f.calls);
      expect(f.client.functions.invoke).not.toHaveBeenCalled();
      expect(f.client.channel).not.toHaveBeenCalled();
      // the confirm link is dropped, not kept for later
      expect(sessionStorage.getItem("kanbo-email-confirm")).toBeNull();
    });
  }

  it("a platform admin sees Settings › Email saying it's waiting for its first test email", async () => {
    const real = store.bootstrap.bind(store);
    spies.push(vi.spyOn(store, "bootstrap").mockImplementation(async (u) => {
      const b = await real(u);
      return { ...b, profile: b.profile ? { ...b.profile, isAdmin: true } : b.profile };
    }));
    const f = fakeEmailClient({ email_status: { data: { ...EMAIL_ON, on: false, ready: false } } });
    setEmailClientForTests(f.client as never);
    await boot();
    const settings = await openSettings();
    fireEvent.click(await within(settings).findByRole("tab", { name: /^Email$/ }));
    expect(await within(settings).findByText(/waiting for its first test email/)).toBeInTheDocument();
    onlyStatus(f.calls);
  });
});

describe("App · Email in Kanbo switched on", () => {
  it("Settings › Email, the task panel's section, and the confirm card", async () => {
    const settings = { address: "task-" + "c".repeat(32) + "@reply.kanbo.co.uk", domain: "reply.kanbo.co.uk", place: { workspaceId: null, projectId: "p-personal" }, placeOk: true, repliesOn: true, accountEmail: "daniel@foundrise.example", senders: [] };
    const f = fakeEmailClient({
      email_status: { data: EMAIL_ON }, email_my_settings: { data: settings },
      email_task_rights: { data: { canRead: true, canSend: true, sendBlock: null, canDecideHeld: true, canDeleteAny: true, isBusinessOwner: true } },
      email_business_settings: { data: { workspaceId: "ws-foundrise", outboundOn: false, blocked: false, canChange: true, oldEnough: true, sentToday: 0, dailyCap: 150 } },
      email_confirm_sender: { data: { ok: true, address: "daniel@work.com" } },
    }, { tables: { email_conversations: [], task_emails: [] } });
    setEmailClientForTests(f.client as never);
    at(`/today?task=t-1&email_confirm=${TOKEN}`);
    await boot();
    expect(window.location.href).not.toContain(TOKEN);

    const confirm = await screen.findByRole("dialog", { name: /Confirm this address/ });
    fireEvent.click(within(confirm).getByRole("button", { name: "Confirm address" }));
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith("email_confirm_sender", { p_token: TOKEN }));
    expect(await within(confirm).findByText(/daniel@work\.com is now one of your addresses/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Confirm this address/ })).toBeNull());

    const panel = await screen.findByRole("dialog", { name: /^Task:/ });
    expect(await within(panel).findByRole("heading", { name: /^Email/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Email someone" })).toBeInTheDocument();

    const sheet = await openSettings();
    fireEvent.click(await within(sheet).findByRole("tab", { name: /^Email$/ }));
    expect(await within(sheet).findByLabelText("Forward or BCC emails here")).toHaveValue(settings.address);
  });
});
