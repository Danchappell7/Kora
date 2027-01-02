/* Back from Google with a mailbox or a calendar. Whoever set off from the CRM goes back there however it went, with why noted
   for the page they left; whoever set off from Kanbo's own Mail or Calendar stays, and is told here. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("./auth/AuthProvider", async (real) => ({ ...(await real<object>()), useAuth: () => ({ configured: true, loading: false, recovery: false, user: { id: "m-self", email: "you@foundrise.example" }, session: null, signOut: vi.fn() }) }));
vi.mock("./lib/beforeMeeting", async (real) => { const all = await real<typeof import("./lib/beforeMeeting")>(); return { ...all, meetingsRead: vi.fn(all.meetingsRead) }; });
import App from "./App";
import { ToastProvider } from "./components/Toast";
import { setCalendarTrip } from "./crm/views/email/calendarTrip";
import { endTrip, howItWent, setOff } from "./crm/views/email/parts";
import { store } from "./data/store";
import { loadAllChunks } from "./lib/lazyLoad";
import { meetingsRead } from "./lib/beforeMeeting";
import { CALENDAR_CHANGED } from "./lib/calendars";
import { atSignOut } from "./lib/cal/atSignOut";
import { noteConnectFrom, noteMore } from "./lib/mail/connectFrom";
import { MailError, mailApi } from "./lib/mail/mailApi";

const WS = "ws-foundrise", CRM = `/crm/settings/email?ws=${WS}`;
const went = vi.fn(), real = window.location;
beforeAll(loadAllChunks, 60_000);
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); went.mockReset();
  for (const k of ["kanbo-onboarded", "kanbo-onboarded:m-self", "kanbo-tour-done"]) localStorage.setItem(k, "1");
  (store as unknown as { configured: boolean }).configured = true;
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })); // (the shared one goes with restoreAllMocks)
  vi.stubGlobal("location", new Proxy({} as Location, { get: (_, k) => { if (k === "replace") return went; const v: unknown = Reflect.get(real, k); return typeof v === "function" ? v.bind(real) : v; } }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); (store as unknown as { configured: boolean }).configured = false; window.history.replaceState(null, "", "/"); });

/** Google's done with them: they're at Kanbo's own address, with how it went on the end */
const back = async (search: string) => {
  window.history.replaceState(null, "", `/${search}`);
  render(<ToastProvider><App /></ToastProvider>);
  await waitFor(() => expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument(), { timeout: 15_000 });
};
/** left the CRM for Gmail (from a card that adds one, or "Connect again" on a mailbox), or for a mailbox's calendar */
const leftFor = (trip: "mail" | "calendar", pressed: string) => { noteConnectFrom(CRM, undefined, trip); if (trip === "calendar") setCalendarTrip(pressed); else localStorage.setItem("kanbo-crm-mail-for", JSON.stringify([pressed, Date.now()])); };
const TICK = "Kanbo needs permission to read and send your Gmail. Connect again and tick the Gmail box on Google's screen.", LATE = "This link has expired. Please connect again.";

describe("having set off from the CRM", () => {
  it("cancelled at Google, a mailbox or a calendar: back to where they left, and what they pressed knows why", async () => {
    leftFor("mail", WS); await back("?mail=error");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(went).toHaveBeenCalledTimes(1);
    expect(howItWent("mail", WS)?.said).toBe("Your mailbox wasn't connected. It was cancelled at Google, or took more than 10 minutes. Try again.");
    expect(howItWent("mail", "box-1")).toBeUndefined(); // (not beside another mailbox's Connect again)
    expect(screen.queryByText(/Couldn't connect that mailbox/)).toBeNull();
    cleanup(); went.mockReset();
    leftFor("calendar", "box-1"); await back("?calendar=error");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM));
    expect(howItWent("calendar", "box-1")?.said).toMatch(/^Your calendar wasn't connected\. It was cancelled at Google/);
    expect(screen.queryByText(/Couldn't connect that calendar/)).toBeNull();
    cleanup(); went.mockReset();
    leftFor("calendar", "box-2"); await back("?calendar=finish"); // (nothing to finish with)
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(howItWent("calendar", "box-2")?.said).toMatch(/^Your calendar wasn't connected/); expect(screen.queryByText(/Couldn't connect that calendar/)).toBeNull();
  }, 40_000);

  it("a box left unticked, or too slow: the reason goes back with them", async () => {
    vi.spyOn(mailApi, "finish").mockRejectedValue(new MailError(TICK, 400, "scope")); vi.spyOn(store, "finishCalendarConnect").mockRejectedValue(new Error(LATE));
    leftFor("mail", "box-1"); await back("?mail=finish&mail_state=s&mail_code=c");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(howItWent("mail", "box-1")?.said).toBe(TICK); expect(screen.queryByText(TICK)).toBeNull();
    cleanup(); went.mockReset();
    leftFor("calendar", "box-1"); await back("?calendar=finish&calendar_state=s&calendar_code=c");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(howItWent("calendar", "box-1")?.said).toBe(LATE); expect(screen.queryByText(LATE)).toBeNull();
  }, 40_000);

  it("it worked: which mailbox they chose is noted, one Kanbo had already or not", async () => {
    vi.spyOn(mailApi, "finish").mockResolvedValue({ accountEmail: "second@us.test", accountId: "acc-2" }); vi.spyOn(store, "finishCalendarConnect").mockResolvedValue({ provider: "google", accountEmail: "second@us.test" });
    leftFor("mail", WS); await back("?mail=finish&mail_state=s&mail_code=c");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(howItWent("mail", WS)).toEqual({ said: "", id: "acc-2" });
    cleanup(); went.mockReset();
    leftFor("calendar", "box-1"); await back("?calendar=finish&calendar_state=s&calendar_code=c");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); expect(howItWent("calendar", "box-1")?.said).toBe("");
  }, 40_000);

  it("and closed what they pressed, or finished without it, before Google was done: nothing there would say what went wrong, so it's said here", async () => {
    const closed = () => { setOff(Date.now(), [], WS); leftFor("mail", WS); endTrip(WS); };
    closed(); await back("?mail=error");
    expect(await screen.findByText("Couldn't connect that mailbox. Please try again.")).toBeInTheDocument(); expect(window.location.pathname).toBe("/mail"); expect(went).not.toHaveBeenCalled(); expect(howItWent("mail", WS)).toBeUndefined();
    cleanup(); vi.spyOn(mailApi, "finish").mockResolvedValue({ accountEmail: "second@us.test", accountId: "acc-2" });
    closed(); await back("?mail=finish&mail_state=s&mail_code=c"); await waitFor(() => expect(went).toHaveBeenCalledWith(CRM)); // it worked: that's where they were
  }, 40_000);

  it("where the browser won't keep a note: what went wrong is said here, and what worked still takes them back", async () => {
    const full = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    leftFor("mail", WS); full(); await back("?mail=error");
    expect(await screen.findByText("Couldn't connect that mailbox. Please try again.")).toBeInTheDocument(); expect(went).not.toHaveBeenCalled();
    cleanup(); vi.restoreAllMocks();
    vi.spyOn(mailApi, "finish").mockResolvedValue({ accountEmail: "second@us.test", accountId: "acc-2" });
    leftFor("mail", WS); full(); await back("?mail=finish&mail_state=s&mail_code=c");
    await waitFor(() => expect(went).toHaveBeenCalledWith(CRM));
  }, 40_000);
});

describe("having set off from Kanbo's own Mail or Calendar", () => {
  it("they stay in it, and it's said there", async () => {
    vi.spyOn(mailApi, "finish").mockRejectedValue(new MailError(TICK, 400, "scope"));
    await back("?mail=error"); expect(await screen.findByText("Couldn't connect that mailbox. Please try again.")).toBeInTheDocument(); expect(window.location.pathname).toBe("/mail");
    cleanup(); await back("?mail=finish&mail_state=s&mail_code=c"); expect(await screen.findByText(TICK)).toBeInTheDocument(); expect(window.location.pathname).toBe("/mail");
    cleanup(); await back("?calendar=error"); expect(await screen.findByText("Couldn't connect that calendar. Please try again.")).toBeInTheDocument(); expect(window.location.pathname).toBe("/calendar");
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(went).not.toHaveBeenCalled();
    expect(howItWent("mail", WS)).toBeUndefined(); expect(howItWent("calendar", "box-1")).toBeUndefined();
  }, 40_000);
});

describe("a calendar Kanbo may change", () => {
  it("the box for it left unticked at Google: connected, and it says that Kanbo can only read it", async () => {
    vi.spyOn(mailApi, "accounts").mockRejectedValue(new Error("off"));
    const done = vi.spyOn(store, "finishCalendarConnect").mockResolvedValue({ provider: "google", accountEmail: "ada@people.example", canWrite: false });
    await back("?calendar=finish&calendar_state=s&calendar_code=c");
    expect(await screen.findByText(/Kanbo can only read this account, because the box for changing events was left unticked/)).toBeInTheDocument();
    cleanup(); done.mockResolvedValue({ provider: "google", accountEmail: "ada@people.example", canWrite: true });
    await back("?calendar=finish&calendar_state=s&calendar_code=c");
    expect(await screen.findByText("Google calendar connected (ada@people.example)")).toBeInTheDocument(); expect(screen.queryByText(/can only read this account/)).toBeNull();
  }, 40_000);
  it("an account that was there already, asked for more: it says what came of it, and doesn't ask about its mail", async () => {
    vi.spyOn(mailApi, "accounts").mockResolvedValue([]); const done = vi.spyOn(store, "finishCalendarConnect"), ada = { provider: "google", accountEmail: "ada@people.example" } as const;
    const then = async (answer: Awaited<ReturnType<typeof store.finishCalendarConnect>>, note = () => noteMore("c1")) => { cleanup(); done.mockResolvedValue(answer); note(); await back("?calendar=finish&calendar_state=s&calendar_code=c"); };
    await then({ ...ada, connectionId: "c1", canWrite: true });
    expect(await screen.findByText("Kanbo can change this calendar now (ada@people.example)")).toBeInTheDocument(); expect(screen.queryByText(/connected/)).toBeNull();
    const mail = () => screen.queryByRole("dialog", { name: "Add this email too?" }); await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); expect(mail()).toBeNull();
    // another one chosen on Google's screen
    await then({ provider: "google", accountEmail: "home@people.example", connectionId: "c2", canWrite: true });
    expect(await screen.findByText("That was home@people.example: Kanbo can change that one now. The other one can still only be read.")).toBeInTheDocument();
    // the box left unticked
    await then({ ...ada, connectionId: "c1", canWrite: false });
    expect(await screen.findByText(/the box for changing events was left unticked/)).toBeInTheDocument(); expect(screen.queryByText(/connected/)).toBeNull();
    // a server that doesn't say; and a note from a trip that was given up long ago
    await then({ ...ada }); expect(await screen.findByText("Google calendar connected (ada@people.example)")).toBeInTheDocument();
    await then({ ...ada, connectionId: "c1", canWrite: true }, () => noteMore("c1", Date.now() - 31 * 60_000)); expect(await screen.findByText("Google calendar connected (ada@people.example)")).toBeInTheDocument(); await waitFor(() => expect(mail()).toBeInTheDocument());
    // cancelled: it's as it was, and that's no fault; once only
    cleanup(); noteMore("c1"); await back("?calendar=error"); expect(await screen.findByText("Nothing has changed. Kanbo can still only read that calendar.")).toBeInTheDocument(); expect(window.location.pathname).toBe("/calendar"); expect(screen.queryByText(/Couldn't connect/)).toBeNull();
    cleanup(); await back("?calendar=error"); expect(await screen.findByText("Couldn't connect that calendar. Please try again.")).toBeInTheDocument();
  }, 60_000);
  it("Calendar changed something: Today's events are read again, once for several changes, and what reminds of meetings hears of it", async () => {
    await back(""); const read = vi.spyOn(store, "calendarEvents"); await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); read.mockClear(); vi.mocked(meetingsRead).mockClear();
    for (let i = 0; i < 3; i++) window.dispatchEvent(new Event(CALENDAR_CHANGED));
    await waitFor(() => expect(read).toHaveBeenCalled(), { timeout: 5_000 }); expect(read).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(meetingsRead).toHaveBeenCalledTimes(1)); expect(vi.mocked(meetingsRead).mock.calls[0]).toEqual(["m-self", await read.mock.results[0].value]);
  }, 40_000);
  it("disconnected: what was deleted or changed there a moment ago goes first, and is waited for", async () => {
    const log: string[] = []; let went: () => void = () => undefined;
    vi.spyOn(store, "listCalendarConnections").mockResolvedValue([{ id: "c1", provider: "google", accountEmail: "ada@people.example", selectedCalendars: null, canWrite: true }] as never);
    vi.spyOn(store, "disconnectCalendar").mockImplementation(async () => { log.push("disconnected"); });
    atSignOut(() => { log.push("sending"); return new Promise<void>((r) => { went = () => { log.push("sent"); r(); }; }); });
    await back(""); fireEvent.click(screen.getByRole("button", { name: /, account$/ })); fireEvent.click(await screen.findByRole("menuitem", { name: /^Settings/ }));
    fireEvent.click(await screen.findByText("Calendar & integrations", {}, { timeout: 10_000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect ada@people.example" }, { timeout: 10_000 }));
    await waitFor(() => expect(log).toEqual(["sending"])); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(log).toEqual(["sending"]);
    await act(async () => { went(); }); await waitFor(() => expect(log).toEqual(["sending", "sent", "disconnected"])); atSignOut(async () => undefined);
  }, 40_000);
});
