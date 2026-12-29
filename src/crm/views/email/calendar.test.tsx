/* A mailbox's calendar: asked for once as the mailbox joins, connected at Google in a tab of its own, and picked up when they're back. */
import { act, fireEvent, screen, render, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmMailbox, Id } from "../../../../supabase/functions/_shared/crm/types";
import { store } from "../../../data/store";
import { takeConnectFrom } from "../../../lib/mail/connectFrom";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { HomePage } from "../home/HomePage";
import { Mailbox } from "../settings/Mailbox";
import { CalendarGuide } from "./calendar";
import { calendarTrip, OFFER, offerCalendar, setCalendarTrip } from "./calendarTrip";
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
const NOTE = "kanbo-crm-calendar-for";
/** what the app notes as Google brings them back: whose calendar it was for, and what went wrong */
const back = (mailboxId: Id, said: string) => localStorage.setItem(NOTE, JSON.stringify([mailboxId, Date.now(), said, null]));
/** when that was: 0 once they've been told it comes in by itself, and a minus once it has */
const noted = () => (JSON.parse(localStorage.getItem(NOTE) ?? "[]") as number[])[1];
const has = (address: string) => ({ id: "c1", provider: "google" as const, accountEmail: address, selectedCalendars: null });
const COMES = "Kanbo has your calendar. Your meetings show here once it has caught up with your email.", NONE = "No meetings with your contacts in the next week.";
const connectIt = () => screen.queryByRole("button", { name: "Connect it" });
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
/** with the clock held (vi.useFakeTimers) */
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const ready = (t: TestCrm) => act(async () => { await t.engine().reloadModel(); });

let tab: { close: ReturnType<typeof vi.fn>; closed: boolean; opener: unknown; location: { href: string } };
beforeEach(() => {
  localStorage.clear(); window.history.replaceState({}, "", "/crm/settings/email");
  tab = { close: vi.fn(), closed: false, opener: {}, location: { href: "" } };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
    expect(takeConnectFrom(undefined, "calendar")).toBe("/crm/settings/email?ws=ws-foundrise"); // (whose CRM it is: another may have been opened since)
  });

  it("while a first read is going on, it may not be taken on until the end: says what's true meanwhile, once, and doesn't ask for it again", async () => {
    const t = makeTestCrm(), me = { ...box(t), calendarId: null, progress: 40 }, at = { progress: 40 };
    const real = t.backend.boot.bind(t.backend); vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? { ...me, ...at } : { ...m, calendarId: null })) }; });
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]); const list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue([has(me.address)]), sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => ({ ...me, ...at }));
    const { unmount } = wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); back(me.id, ""); fireEvent.focus(window);
    expect(await screen.findByText(`Kanbo has ${me.address}'s calendar now. Your meetings come in by themselves.`)).toBeInTheDocument();
    expect(await screen.findByText(COMES)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Connect it" })).toBeNull();
    const asked = list.mock.calls.length; for (let i = 0; i < 3; i++) { fireEvent.focus(window); await pause(); }
    expect(list).toHaveBeenCalledTimes(asked); expect(screen.queryByText(/calendar is connected/)).toBeNull(); expect(screen.getAllByText(/calendar now\. Your meetings/)).toHaveLength(1); unmount();
    wrap(t, <Mailbox mailbox={me} />); await ready(t); expect(screen.queryByRole("button", { name: "Connect it" })).toBeNull(); expect(sync).toHaveBeenCalled();
  });

  it("as that read ends it's still on its way, to be taken on a moment later: looked for till it's there, or plainly isn't coming, and then it's offered again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), me = box(t), at: Pick<CrmMailbox, "progress" | "calendarId"> = { progress: 99, calendarId: null }, real = t.backend.boot.bind(t.backend);
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, mailboxes: b.mailboxes.map((m) => (m.id === me.id ? { ...me, ...at } : { ...m, calendarId: null })) }; });
    vi.spyOn(t.backend, "interactions").mockResolvedValue([]); const sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => ({ ...me, ...at }));
    setCalendarTrip(me.id, 0); const { unmount } = wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); await later(90_000); expect(screen.getByText(COMES)).toBeInTheDocument(); // (standing still a while, as it does)
    at.progress = 100; await later(15_000); expect(screen.getByText(/^Kanbo has read the last 12 months/)).toBeInTheDocument(); expect(screen.getByText(COMES)).toBeInTheDocument(); expect(connectIt()).toBeNull();
    at.calendarId = "cal"; await later(15_000); expect(screen.getByText(NONE)).toBeInTheDocument();
    let asked = sync.mock.calls.length; await later(300_000); expect(sync).toHaveBeenCalledTimes(asked); unmount();
    // Google wants signing in to it again since, so Kanbo has let go of it: that's no longer one on its way
    at.calendarId = null; const lost = wrap(t, <Mailbox mailbox={{ ...me, ...at }} />); await ready(t); expect(connectIt()).toBeInTheDocument(); expect(sync).toHaveBeenCalledTimes(asked); lost.unmount();
    // and one that doesn't come, however long it's waited for
    setCalendarTrip(me.id, 0); wrap(t, <Mailbox mailbox={{ ...me, ...at }} />); await ready(t); await later(60_000); expect(connectIt()).toBeNull();
    await later(60_000); expect(connectIt()).toBeInTheDocument(); expect(localStorage.getItem(NOTE)).toBeNull();
    asked = sync.mock.calls.length; await later(120_000); expect(sync).toHaveBeenCalledTimes(asked);
  });

  it("for a mailbox that was read long ago it's on its way too, while it's looked for, while something else is reading it, and past a look with no answer; then it's there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm({ data: "empty" }), me = { ...box(makeTestCrm()), calendarId: null as Id | null }, real = t.backend.boot.bind(t.backend); // (the setup steps ask for it as well)
    vi.spyOn(t.backend, "boot").mockImplementation(async (w) => ({ ...(await real(w)), mailboxes: [{ ...me }] })); vi.spyOn(store, "listCalendarConnections").mockResolvedValue([has(me.address)]);
    let answer!: () => void; const slow = new Promise<void>((r) => { answer = r; }), sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => { await slow; return { ...me }; });
    const onItsWay = () => { expect(screen.getByText(COMES)).toBeInTheDocument(); expect(connectIt()).toBeNull(); };
    back(me.id, ""); wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); await screen.findByRole("region", { name: "Get started" });
    expect(await screen.findByText(`Kanbo has ${me.address}'s calendar now. Your meetings come in by themselves.`)).toBeInTheDocument(); await ready(t); onItsWay();
    answer(); await later(1000); onItsWay();
    sync.mockRejectedValueOnce(new CrmError("OFFLINE", "Kanbo couldn't be reached. Check your connection and try again.")); await later(3000); onItsWay();
    me.calendarId = "cal"; await later(15_000); expect(screen.getByText(NONE)).toBeInTheDocument(); expect(screen.queryByText(/calendar is connected/)).toBeNull();
  });

  it("another tab seeing it come in first doesn't have this one offer to connect it: it's looked for here till it's seen here too", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), other = makeTestCrm(), me = box(t), found = { on: false }; without(t, found); without(other); vi.spyOn(t.backend, "interactions").mockResolvedValue([]);
    vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => ({ ...me, calendarId: found.on ? "cal" : null })); vi.spyOn(other.backend, "syncMailbox").mockResolvedValue({ ...me, calendarId: "cal" });
    setCalendarTrip(me.id, 0); wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); expect(await screen.findByText(COMES)).toBeInTheDocument();
    const there = wrap(other, <Mailbox mailbox={{ ...me, calendarId: null }} />); await ready(other); await later(1000); expect(noted()).toBeLessThan(0); expect(connectIt()).toBeNull(); there.unmount();
    fireEvent(window, new Event("storage")); await later(1000); expect(screen.getByText(COMES)).toBeInTheDocument(); expect(connectIt()).toBeNull();
    found.on = true; await later(15_000); expect(screen.getByText(NONE)).toBeInTheDocument();
  });

  it("one that came in with no page open to see it, and stops later on, is asked for again: having been told it was coming doesn't hide that", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = makeTestCrm(), me = box(t), found = { on: true }; without(t, found); vi.spyOn(t.backend, "interactions").mockResolvedValue([]); vi.spyOn(t.backend, "syncMailbox").mockResolvedValue({ ...me, calendarId: null });
    setCalendarTrip(me.id, 0); const { unmount } = wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); await later(1000); expect(noted()).toBeLessThan(0); unmount();
    await later(6 * 60_000); found.on = false; // Google wants signing in to it again, so Kanbo has let go of it
    wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); await later(1000); expect(connectIt()).toBeInTheDocument(); expect(screen.queryByText(COMES)).toBeNull();
  });

  it("isn't said to be connected for one from before that Google won't let it read; the one they come back with is", async () => {
    const t = makeTestCrm(), me = box(t), found = { on: false }; without(t, found);
    vi.spyOn(store, "listCalendarConnections").mockResolvedValue([has(me.address)]);
    const sync = vi.spyOn(t.backend, "syncMailbox").mockImplementation(async () => ({ ...me, calendarId: found.on ? "cal" : null }));
    wrap(t, <p>Page</p>); await ready(t); setCalendarTrip(me.id); fireEvent.focus(window);
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1)); await pause();
    fireEvent.focus(window); await pause(); expect(sync).toHaveBeenCalledTimes(1); expect(screen.queryByText(/calendar/)).toBeNull(); expect(calendarTrip()).toBe(me.id); // they may still be at Google
    found.on = true; back(me.id, ""); fireEvent.focus(window);
    expect(await screen.findByText(/^Kanbo has .+'s calendar now\./)).toBeInTheDocument(); await waitFor(() => expect(sync).toHaveBeenCalledTimes(2)); await waitFor(() => expect(noted()).toBeLessThan(0));
  });

  it("when it didn't go well at Google, it's asked again with why, until they've answered", async () => {
    const WHY = "Kanbo needs permission to read your calendar. Connect again and tick the Calendar box on Google's screen.";
    const t = makeTestCrm(), me = box(t); without(t); vi.spyOn(store, "getCalendarAuthUrl").mockResolvedValue("https://accounts.test/calendar");
    const list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue([has(me.address)]), sync = vi.spyOn(t.backend, "syncMailbox");
    back(me.id, WHY); const first = wrap(t, <p>Page</p>); await ready(t);
    const ask = () => screen.findByRole("dialog", { name: "Add its calendar too?" });
    expect(within(await ask()).getByRole("alert")).toHaveTextContent(WHY); expect(await ask()).toHaveTextContent(me.address);
    fireEvent.focus(window); await pause(); expect(within(await ask()).getByRole("alert")).toHaveTextContent(WHY); expect(list).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled();
    // on to Google again: it's gone from here, and isn't said twice
    await user.click(within(await ask()).getByRole("button", { name: "Add calendar" })); await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/calendar"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(calendarTrip()).toBe(me.id); first.unmount();
    back(me.id, WHY); const second = wrap(t, <p>Page</p>); await ready(t); await user.click(within(await ask()).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(calendarTrip()).toBeNull(); second.unmount();
    wrap(t, <p>Page</p>); await ready(t); await pause(); expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("isn't mistaken for another account's calendar", async () => {
    const t = makeTestCrm(); without(t);
    const list = vi.spyOn(store, "listCalendarConnections").mockResolvedValue([has("someone@else.example")]), sync = vi.spyOn(t.backend, "syncMailbox");
    wrap(t, <p>Page</p>); await ready(t); setCalendarTrip(box(t).id); fireEvent.focus(window);
    await waitFor(() => expect(list).toHaveBeenCalled()); expect(sync).not.toHaveBeenCalled(); expect(calendarTrip()).toBe(box(t).id);
  });

  it("the tab they set off from doesn't offer it again as they come back, when the one Google came back to has seen to it all", async () => {
    const t = makeTestCrm(), other = makeTestCrm(), me = box(t), found = { on: false }; without(t, found); vi.spyOn(t.backend, "interactions").mockResolvedValue([]);
    vi.spyOn(t.backend, "syncMailbox").mockResolvedValue({ ...me, calendarId: "cal" }); vi.spyOn(store, "getCalendarAuthUrl").mockResolvedValue("https://accounts.test/calendar");
    wrap(t, <HomePage route={{ page: "home" }} />); await ready(t); fireEvent.click(await screen.findByRole("button", { name: "Connect it" })); await waitFor(() => expect(tab.location.href).toBe("https://accounts.test/calendar"));
    found.on = true; back(me.id, ""); const there = wrap(other, <p>Page</p>); expect(await screen.findByText(/calendar is connected/)).toBeInTheDocument(); there.unmount();
    fireEvent.focus(window); expect(screen.getByText(COMES)).toBeInTheDocument(); expect(connectIt()).toBeNull(); expect(await screen.findByText(NONE)).toBeInTheDocument();
  });

  it("one connected in the other tab stops being asked for in Settings, and is again when it turns out to be another account's", async () => {
    const t = makeTestCrm(), me = { ...box(t), calendarId: null }; without(t); vi.spyOn(t.backend, "syncMailbox").mockResolvedValue(me);
    let answer!: (all: ReturnType<typeof has>[]) => void; vi.spyOn(store, "listCalendarConnections").mockReturnValue(new Promise((r) => { answer = r; }));
    setCalendarTrip("another", 0); wrap(t, <Mailbox mailbox={me} />); await ready(t); expect(await screen.findByRole("button", { name: "Connect it" })).toBeInTheDocument(); // (another mailbox's is on its way)
    back(me.id, ""); fireEvent.focus(window); await waitFor(() => expect(screen.queryByRole("button", { name: "Connect it" })).toBeNull());
    await act(async () => { answer([has("someone@else.example")]); }); fireEvent.focus(window); expect(await screen.findByRole("button", { name: "Connect it" })).toBeInTheDocument(); expect(screen.queryByText(/calendar now/)).toBeNull();
  });

  it("one the mailbox has by the time they're back is said to be connected; one that another tab has seen to isn't said again", async () => {
    const t = makeTestCrm(), me = box(t), found = { on: true }; without(t, found); const sync = vi.spyOn(t.backend, "syncMailbox");
    let answer!: () => void; const list = vi.spyOn(store, "listCalendarConnections").mockReturnValue(new Promise((r) => { answer = () => r([has(me.address)]); }));
    back(me.id, ""); const first = wrap(t, <p>Page</p>); await ready(t);
    expect(await screen.findByText(`${me.address}'s calendar is connected. Kanbo is reading your meetings.`)).toBeInTheDocument(); expect(noted()).toBeLessThan(0); expect(list).not.toHaveBeenCalled(); first.unmount();
    found.on = false; wrap(t, <p>Page</p>); await ready(t); back(me.id, ""); fireEvent.focus(window); await waitFor(() => expect(list).toHaveBeenCalled());
    setCalendarTrip(me.id, 0); await act(async () => { answer(); }); await pause(); expect(sync).not.toHaveBeenCalled(); expect(screen.queryByText(/calendar/)).toBeNull();
  });

  it("where the browser won't open a tab, this page goes to Google itself, and the question stays till it has gone", async () => {
    const t = makeTestCrm(), me = box(t), went = vi.fn(), real = window.location; without(t); vi.mocked(window.open).mockReturnValue(null); vi.spyOn(store, "getCalendarAuthUrl").mockResolvedValue("https://accounts.test/calendar");
    wrap(t, <p>Page</p>); await ready(t); vi.stubGlobal("location", new Proxy({} as Location, { get: (_, k) => (k === "assign" ? went : Reflect.get(real, k)) }));
    act(() => offerCalendar(me.id)); await user.click(await screen.findByRole("button", { name: "Add calendar" }));
    await waitFor(() => expect(went).toHaveBeenCalledWith("https://accounts.test/calendar")); await pause(); expect(calendarTrip()).toBe(me.id); expect(screen.getByRole("dialog", { name: "Add its calendar too?" })).toBeInTheDocument();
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
