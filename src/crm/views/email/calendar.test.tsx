/* A mailbox's calendar: asked for once as the mailbox joins, connected at Google in a tab of its own, and picked up when they're back. */
import { act, fireEvent, screen, render, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox, Id } from "../../../../supabase/functions/_shared/crm/types";
import { store } from "../../../data/store";
import { takeConnectFrom } from "../../../lib/mail/connectFrom";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { HomePage } from "../home/HomePage";
import { Mailbox } from "../settings/Mailbox";
import { CalendarGuide } from "./calendar";
import { calendarTrip, OFFER, setCalendarTrip } from "./calendarTrip";
import { ConnectMailbox, NeedMailbox } from "./connect";
import { user } from "./testUser";

const boot = (t: TestCrm) => t.backend.bootSync(t.workspaceId);
const box = (t: TestCrm) => boot(t).mailboxes.find((m) => m.userId === boot(t).me.id && m.enabled)!;
/** the sample's mailboxes, without their calendars until one's found */
const without = (t: TestCrm, found: { on: boolean } = { on: false }) => {
  const real = t.backend.boot.bind(t.backend);
  vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => ({ ...m, calendarId: found.on ? "cal" : null })) }; });
};
function Guide() {
  const [offer, setOffer] = useState<Id | null>(null);
  useEffect(() => { const on = (e: Event) => setOffer((e as CustomEvent<Id>).detail); window.addEventListener(OFFER, on); return () => window.removeEventListener(OFFER, on); }, []);
  return <CalendarGuide offer={offer} onClose={() => setOffer(null)} />;
}
const wrap = (t: TestCrm, ui: JSX.Element) => render(<OverlaysProvider idle={false}>{ui}<Guide /></OverlaysProvider>, { wrapper: t.Wrapper });
const ready = (t: TestCrm) => act(async () => { await t.engine().reloadModel(); });

let tab: { close: ReturnType<typeof vi.fn>; closed: boolean; opener: unknown; location: { href: string } };
beforeEach(() => {
  localStorage.clear(); window.history.replaceState({}, "", "/crm/settings/email");
  tab = { close: vi.fn(), closed: false, opener: {}, location: { href: "" } };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("a mailbox's calendar", () => {
  it("from Settings: Google opens for that address, and the way back is noted; once it's there, the mailbox reads it", async () => {
    const t = makeTestCrm(), found = { on: false }, me = box(t);
    without(t, found);
    const url = vi.spyOn(store, "getCalendarAuthUrl").mockResolvedValue("https://accounts.test/calendar"), list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue([]);
    const sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => { found.on = true; return { ...me, calendarId: "cal" } as CrmMailbox; });
    wrap(t, <Mailbox mailbox={{ ...me, calendarId: null }} />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect it" }));
    await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/calendar"));
    expect(url).toHaveBeenCalledWith("google", { finishInApp: true, hint: me.address });
    expect(tab.opener).toBeNull(); expect(calendarTrip()).toBe(me.id);
    // back before finishing: nothing's said, and it's looked for again
    fireEvent.focus(window); await waitFor(() => expect(list).toHaveBeenCalled());
    expect(sync).not.toHaveBeenCalled(); expect(calendarTrip()).toBe(me.id);
    list.mockResolvedValue([{ id: "c1", provider: "google", accountEmail: me.address.toUpperCase(), selectedCalendars: null }]);
    fireEvent.focus(window);
    expect(await screen.findByText(/calendar is connected\. Kanbo is reading your meetings/)).toBeInTheDocument();
    await waitFor(() => expect(sync).toHaveBeenCalledWith(me.id)); expect(sync).toHaveBeenCalledTimes(1); expect(calendarTrip()).toBeNull();
    expect(takeConnectFrom(undefined, "calendar")).toBe("/crm/settings/email");
  });

  it("isn't mistaken for another account's calendar", async () => {
    const t = makeTestCrm(); without(t);
    const list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue([{ id: "c1", provider: "google", accountEmail: "someone@else.example", selectedCalendars: null }]), sync = vi.spyOn(t.backend, "syncMailbox");
    wrap(t, <p>Page</p>); await ready(t); setCalendarTrip(box(t).id); fireEvent.focus(window);
    await waitFor(() => expect(list).toHaveBeenCalled()); expect(sync).not.toHaveBeenCalled(); expect(calendarTrip()).toBe(box(t).id);
  });

  it("is asked for as a mailbox joins without one, and Not now is the end of it; not in the middle of something else", async () => {
    const t = makeTestCrm(), me = box(t); without(t);
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([{ id: "new-account", provider: "google", address: "new@us.test" }]);
    const save = vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...me, calendarId: null });
    const { unmount } = wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    const ask = await screen.findByRole("dialog", { name: "Add its calendar too?" });
    expect(ask).toHaveTextContent(me.address);
    await user.click(within(ask).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); unmount();

    save.mockClear();
    wrap(t, <NeedMailbox>Connect a mailbox to send this.</NeedMailbox>); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Connect" })); await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    await waitFor(() => expect(save).toHaveBeenCalled()); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("isn't asked for when Kanbo had it already", async () => {
    const t = makeTestCrm(), me = box(t);
    vi.spyOn(t.backend, "mailAccounts").mockResolvedValue([{ id: "new-account", provider: "google", address: "new@us.test" }]); vi.spyOn(t.backend, "saveMailbox").mockResolvedValue({ ...me, calendarId: "cal" });
    wrap(t, <ConnectMailbox />); await ready(t);
    await user.click(await screen.findByRole("button", { name: "Use this mailbox" }));
    await screen.findByText(/is in the CRM/); expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a press away on Home while it's missing, and says why when Google won't open", async () => {
    const t = makeTestCrm(); without(t);
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]); vi.spyOn(store, "getCalendarAuthUrl").mockRejectedValue(new Error("Google isn't answering."));
    wrap(t, <HomePage route={{ page: "home" }} />); await ready(t);
    fireEvent.click((await screen.findAllByRole("button", { name: "Connect it" }))[0]);
    expect((await screen.findAllByRole("alert")).some((x) => /Google isn't answering/.test(x.textContent ?? ""))).toBe(true);
    expect(tab.close).toHaveBeenCalled(); expect(calendarTrip()).toBeNull();
  });
});
