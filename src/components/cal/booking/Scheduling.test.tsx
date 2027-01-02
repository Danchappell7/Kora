/* Booking links on the Calendar: the list, making one with times drawn on the page or typed, and what comes back from the server.
   Here the database and the function are pretend ones (0070 has its own tests, on a real database). */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalEvent } from "../../../data/types";
import { CalBook, type CalApi } from "../../../lib/cal/book";
import type { Cal, CalAccount, CalendarData, Spot } from "../../../lib/cal/types";
import { ToastProvider } from "../../Toast";
import type { PanelProps } from "../parts";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, error: null as null | { code: string; message: string }, sent: [] as unknown[], missing: false }));
vi.mock("../../../lib/supabase", () => {
  const from = (table: string) => {
    let does = "select", body: Row = {}, one = false, id: unknown;
    const q: Record<string, unknown> = {};
    const keep: ((r: Row) => boolean)[] = []; let most = Infinity;
    for (const k of ["order", "select"]) q[k] = () => q;
    q.gte = (c: string, v: string) => { keep.push((r) => String(r[c]) >= v); return q; }; q.in = (c: string, v: unknown[]) => { keep.push((r) => v.includes(r[c])); return q; }; q.limit = (n: number) => { most = n; return q; };
    for (const k of ["insert", "update", "delete"]) q[k] = (b?: Row) => { does = k; body = b ?? {}; return q; };
    q.eq = (c: string, v: unknown) => { if (c === "id") id = v; else keep.push((r) => r[c] === v); return q; }; q.single = () => { one = true; return q; };
    q.then = (ok: (v: unknown) => void) => {
      if (does !== "select") db.sent.push({ does, table, body, id });
      if (db.missing) return ok({ data: null, error: { code: "PGRST205", message: "no table" } });
      if (db.error && does !== "select") return ok({ data: null, error: db.error });
      const row = { trouble: null, created_at: "", id: id ?? "new", ...(db.tables[table] ?? []).find((r) => r.id === id), ...body, ...(body.code === "" ? { code: "abc123" } : {}) };
      return ok({ data: one ? row : (db.tables[table] ?? []).filter((r) => keep.every((f) => f(r))).slice(0, most), error: null });
    };
    return q;
  };
  return { isSupabaseConfigured: true, supabase: { from, auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }), getSession: async () => ({ data: { session: { access_token: "me" } } }) } } };
});
const { forget, load, openDesk, useDesk } = await import("./desk");
const { Scheduling } = await import("../Scheduling");
const { BookingDesk } = await import("./BookingDesk");

const cal = (id: string, canWrite = true) => ({ key: `a|${id}`, connectionId: "a", calendarId: id, name: id, color: "#3f7fe0", provider: "google", accountEmail: "ada@people.example", primary: id === "Work", canWrite });
const account = (canWrite = true, mayAsk = false): CalAccount => ({ id: "a", provider: "google", email: "ada@people.example", calendars: [cal("Work", canWrite), cal("Team", canWrite)], canWrite, mayAsk });
const NOW = Date.parse("2027-01-04T12:00:00Z");
const LINK = { id: "l1", code: "ada-hello", kind: "weekly", title: "Say hello", note: "", is_on: true, zone: "Europe/London", lengths: [30], hours: { 1: [[540, 600]] }, offers: [], notice: 0, ahead: 60, gap_before: 0, gap_after: 0, day_max: null, busy: [{ connection: "a", calendar: "Work" }], connection_id: "a", calendar_id: "Work", place_kind: "none", place: "", question: "", question_must: false, until: null, one_use: false, trouble: null, created_at: "" };
const BOOKING = { id: "b1", link_id: "l1", state: "booked", title: "Say hello", starts_at: "2027-01-05T10:00:00Z", ends_at: "2027-01-05T10:30:00Z", guest_name: "Gus Lee", guest_email: "gus@people.example", note: "About the plans", question: "", answer: "", place: "", join_url: "", moved: 0 };
const allowWriting = vi.fn(async () => undefined), onGo = vi.fn();
let draw: (s: Spot) => void = () => undefined, drawn: Spot[] | null = null;
function Page({ accounts, me = "ada", zone = "Europe/London", more }: { accounts: CalAccount[]; me?: string; zone?: string; more?: Partial<PanelProps> }) {
  const [offers, setOffers] = useState<Spot[] | null>(null); drawn = offers; draw = (s) => setOffers((o) => o && [...o, s]);
  const p = { data: { accounts, allowWriting } as unknown as CalendarData, prefs: { view: "month", defaultCal: null, twelve: false, folded: [] }, onPrefs: vi.fn(), zone, today: "2027-01-04", now: NOW, me, onGo, offers, onOffers: setOffers, onOpenSettings: vi.fn(), ...more } as unknown as PanelProps;
  return <><Scheduling {...p} /><BookingDesk {...p} /></>;
}
const open = async (accounts = [account()], more?: Partial<PanelProps>) => { render(<ToastProvider><Page accounts={accounts} more={more} /></ToastProvider>); await act(async () => { await load("ada", true); }); };
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const sent = () => db.sent as { does: string; table: string; body: Row; id?: unknown }[];
let pings: () => Response, asked: [string, RequestInit | undefined][];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); forget();
  Object.assign(db, { tables: { booking_links: [LINK], bookings: [BOOKING] }, error: null, sent: [], missing: false });
  asked = []; pings = () => new Response('{"ok":true}'); vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => { asked.push([u, i]); return pings(); }));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); onGo.mockClear(); allowWriting.mockClear(); });

describe("nothing of it is shown", () => {
  it("before the update has run", async () => { db.missing = true; await open(); expect(screen.queryByText("Booking links")).toBeNull(); });
  it("before the function is there", async () => { pings = () => new Response("", { status: 404 }); await open(); expect(screen.queryByText("Booking links")).toBeNull(); });
});

describe("the list", () => {
  it("a press on who has booked goes to that day and chooses the meeting there; one that hasn't been fetched only goes", async () => {
    const onChoose = vi.fn(), onHide = vi.fn(), e = { id: "e7", title: "Say hello", start: "2027-01-05T10:00:00.000Z", end: "2027-01-05T10:30:00.000Z", allDay: false, connectionId: "c1", calendarId: "w1", attendees: [] };
    await open([account()], { onChoose, onHide, hidden: new Set<string>(), data: { accounts: [], allowWriting, events: [{ ...e, id: "e6", title: "Team standup" }, e] } as unknown as CalendarData }); fireEvent.click(screen.getByText("Gus Lee"));
    expect(onGo).toHaveBeenCalledWith("2027-01-05"); expect(onChoose.mock.calls).toEqual([["e7"]]); expect(onHide).not.toHaveBeenCalled(); cleanup();
    await open([account()], { onChoose, hidden: new Set<string>(), data: { accounts: [], allowWriting, events: [] } as unknown as CalendarData }); fireEvent.click(screen.getByText("Gus Lee")); expect(onGo).toHaveBeenCalledTimes(2); expect(onChoose).toHaveBeenCalledTimes(1);
  });
  it("your links and who has booked; the link and its words can be copied", async () => {
    await open();
    expect(screen.getByText("Say hello")).toBeTruthy(); expect(screen.getByText("Mon · 30 min")).toBeTruthy();
    press("Copy the link of Say hello"); await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/\/book\/ada-hello$/)));
    fireEvent.click(screen.getByText("Gus Lee")); expect(onGo).toHaveBeenCalledWith("2027-01-05");
    press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Copy as text" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining("choose a time that suits you (30 minutes)")));
  });
  it("turning one off shows at once, and comes back when it's refused", async () => {
    await open(); db.error = { code: "XX", message: "x" };
    press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Turn it off" }));
    expect(screen.getByText("Off · Mon · 30 min")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Mon · 30 min")).toBeTruthy()); expect(screen.getByText(/didn’t save/)).toBeTruthy();
  });
  it("deleting can be undone, and nothing is sent until then", async () => {
    await open(); press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(screen.queryByText("Mon · 30 min")).toBeNull(); press(/Undo/); expect(screen.getByText("Mon · 30 min")).toBeTruthy(); expect(sent()).toEqual([]);
  });
  it("those still to come are there however many there have been, and a link for one that's been used says so long after", async () => {
    const old = (i: number, more: Row = {}) => ({ ...BOOKING, id: `o${i}`, starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T10:30:00Z", guest_name: "Before", ...more });
    db.tables = { booking_links: [{ ...LINK, one_use: true }], bookings: [...Array.from({ length: 1000 }, (_, i) => old(i, { link_id: "x" })), old(2000), { ...BOOKING, link_id: "x" }] };
    await open(); expect(screen.getByText("Gus Lee")).toBeTruthy(); expect(screen.queryByText("Before")).toBeNull(); expect(screen.getByText("Booked · Mon · 30 min")).toBeTruthy();
  });
  it("the calendar is asked what has been moved or deleted in it, and then the list is read again", async () => {
    pings = () => new Response('{"ok":true,"changed":1}'); const here = db.tables.bookings;
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => { asked.push([u, i]); if (i?.body) db.tables.bookings = here.map((b) => ({ ...b, guest_name: "Moved" })); return pings(); }));
    await open(); expect(await screen.findByText("Moved")).toBeTruthy(); const sentTo = asked.filter(([, i]) => i?.body); expect(sentTo).toHaveLength(1);
    expect(JSON.parse(String(sentTo[0][1]?.body))).toEqual({ action: "check" }); expect(sentTo[0][1]?.headers).toMatchObject({ Authorization: "Bearer me" });
  });
  it("…also when nothing is booked as far as is known here: one may be there without an answer about it", async () => {
    db.tables.bookings = []; await open(); await waitFor(() => expect(asked.filter(([, i]) => i?.body)).toHaveLength(1)); cleanup(); forget(); asked = [];
    db.tables.booking_links = []; await open(); await act(async () => {}); expect(asked.filter(([, i]) => i?.body)).toHaveLength(0);
  });
  it("saving a form that was open leaves a link off that was turned off meanwhile, here or in another tab; a new one is on", async () => {
    await open(); fireEvent.click(screen.getByText("Say hello")); press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Turn it off" })); await waitFor(() => expect(sent()).toHaveLength(1)); db.tables.booking_links = [{ ...LINK, is_on: false }];
    press("Save"); await waitFor(() => expect(sent()).toHaveLength(2)); expect(sent()[1].body).not.toHaveProperty("is_on"); await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull()); expect(screen.getByText("Off · Mon · 30 min")).toBeTruthy();
    press("Booking link"); press("Make the link"); await screen.findByText("Ready to send"); expect(sent()[2].body).toMatchObject({ is_on: true });
  });
  it("one whose calendar won't take events, or whose account isn't connected, says what to do", async () => {
    db.tables.booking_links = [{ ...LINK, trouble: "writing", trouble_at: "2027-01-04T11:30:00Z" }, { ...LINK, id: "l2", connection_id: null }]; await open();
    expect(screen.getByText(/didn’t take a meeting from Kanbo, so nobody can book for an hour.*open this link and choose another one: saving it opens it at once/)).toBeTruthy(); expect(screen.getByText(/isn’t connected any more\. Connect its account again in Settings, or open this link/)).toBeTruthy();
  });
  it("one that can't have a video call says what to do", async () => { db.tables.booking_links = [{ ...LINK, trouble: "call", trouble_at: "2027-01-04T11:30:00Z" }]; await open(); expect(screen.getByText(/can’t make a video call/)).toBeTruthy(); });
  it("…and an hour after it was refused, it takes bookings again by itself", async () => { db.tables.booking_links = [{ ...LINK, trouble: "writing", trouble_at: "2027-01-04T10:59:00Z" }]; await open(); expect(screen.queryByText(/nobody can book/)).toBeNull(); expect(screen.getByText("Mon · 30 min")).toBeTruthy(); });
  it("before the accounts are there it doesn't say there are none, and changing a link loses none of its calendars", async () => {
    db.tables.booking_links = [{ ...LINK, busy: [{ connection: "a", calendar: "Team" }] }]; await open([]); expect(screen.queryByText(/Connect a calendar/)).toBeNull();
    fireEvent.click(screen.getByText("Say hello")); press("Save"); await waitFor(() => expect(sent()).toHaveLength(1)); expect(sent()[0].body.busy).toEqual([{ connection: "a", calendar: "Team" }]); cleanup(); forget();
    db.tables.booking_links = []; await open([]); expect(screen.getByText(/Connect a calendar/)).toBeTruthy();
  });
  it("says why one takes no bookings", async () => { db.tables.booking_links = [{ ...LINK, trouble: "reconnect" }]; await open(); expect(screen.getByText(/has signed Kanbo out/)).toBeTruthy(); });
  it("without a calendar that can be written to there's nothing to make, but the way there", async () => {
    await open([account(false, true)]); expect(screen.queryByRole("button", { name: "Share times" })).toBeNull();
    press("Let Kanbo change this calendar"); expect(allowWriting).toHaveBeenCalledWith("a");
  });
  it("a booking is cancelled after asking, with a word to whoever it's with", async () => {
    await open(); press("The booking of Gus Lee"); expect(screen.getByText("About the plans")).toBeTruthy(); const before = asked.length; press("Cancel the meeting");
    expect(asked).toHaveLength(before);
    fireEvent.change(screen.getByLabelText(/Why, if you like/), { target: { value: "Away" } }); press("Cancel the meeting");
    await waitFor(() => expect(screen.queryByText("Gus Lee")).toBeNull());
    expect(JSON.parse(String(asked[before][1]?.body))).toEqual({ action: "drop", id: "b1", reason: "Away" }); expect(asked[before][1]?.headers).toMatchObject({ Authorization: "Bearer me" });
  });
});

it("a booking that couldn't be cancelled yet says so, and stays in the list", async () => {
  await open(); press("The booking of Gus Lee"); press("Cancel the meeting"); pings = () => Response.json({ reason: "later", error: "It isn’t cancelled yet.", leaving: "owner" }, { status: 503 }); press("Cancel the meeting");
  expect(await screen.findByText("It isn’t cancelled yet.")).toBeTruthy(); expect(screen.getByText(/· not cancelled yet/)).toBeTruthy(); cleanup(); forget(); pings = () => new Response('{"ok":true}');
  db.tables.bookings = [{ ...BOOKING, leaving: "guest", wants_out: "trying" }]; await open(); expect(screen.getByText(/· wants to cancel/)).toBeTruthy(); press("The booking of Gus Lee"); expect(screen.getByText(/^Gus Lee wants to cancel this, and your calendar didn’t say that it’s gone, so it’s still on/)).toBeTruthy();
});

it("they can keep one after all that they cancelled; a guest's wish isn't theirs to take back", async () => {
  db.tables.bookings = [{ ...BOOKING, leaving: "owner" }]; await open(); press("The booking of Gus Lee"); expect(screen.getByText(/^You asked to cancel this, and your calendar didn’t say that it’s gone/)).toBeTruthy(); const before = asked.length;
  press("Keep the meeting"); await waitFor(() => expect(screen.queryByText(/not cancelled yet/)).toBeNull()); expect(JSON.parse(String(asked[before][1]?.body))).toEqual({ action: "keep", id: "b1" }); expect(await screen.findByText("It’s on as planned")).toBeTruthy(); expect(screen.getByText("Gus Lee")).toBeTruthy(); cleanup(); forget();
  db.tables.bookings = [{ ...BOOKING, leaving: "guest", wants_out: "trying" }]; await open(); press("The booking of Gus Lee"); expect(screen.queryByRole("button", { name: "Keep the meeting" })).toBeNull(); cleanup(); forget();
  db.tables.bookings = [{ ...BOOKING, leaving: "owner" }]; await open(); press("The booking of Gus Lee"); pings = () => Response.json({ reason: "cancelled", error: "x" }, { status: 409 }); press("Keep the meeting"); expect(await screen.findByText("It’s too late: the meeting is cancelled.")).toBeTruthy(); await waitFor(() => expect(screen.queryByText(/not cancelled yet/)).toBeNull());
});
it("both wish it: the list and the booking say so, they can take back their own, and the guest's stands", async () => {
  for (const both of [{ leaving: "both", wants_out: "trying" }, { leaving: "both", wants_out: null }, { leaving: "owner", wants_out: "wants" }]) {
    db.tables.bookings = [{ ...BOOKING, ...both }]; await open(); expect(screen.getByText(/· you both want to cancel/)).toBeTruthy(); press("The booking of Gus Lee"); expect(screen.getByText(/^You and Gus Lee both want to cancel this, and your calendar didn’t say that it’s gone/)).toBeTruthy();
    pings = () => Response.json({ ok: true, leaving: both.leaving === "both" ? "guest" : null }); press("Keep the meeting"); expect(await screen.findByText("Taken back. Gus Lee still wants to cancel")).toBeTruthy(); expect(screen.getByText(/· wants to cancel/)).toBeTruthy(); cleanup(); forget(); pings = () => new Response('{"ok":true}');
  }
});
it("one that repeats now can't be cancelled from here: it opens in the Calendar", async () => {
  db.tables.bookings = [{ ...BOOKING, series: "first", wants_out: "repeats" }, { ...BOOKING, id: "b2", guest_name: "Mia Hart", series: "day" }]; await open(); expect(screen.getByText(/· wants to cancel/)).toBeTruthy(); expect(screen.getByText(/· repeats now/)).toBeTruthy();
  press("The booking of Gus Lee"); expect(screen.getByText(/^This has become a repeating meeting, so Kanbo leaves it to you\. Gus Lee wants to cancel it\. To call it off, delete that day in the Calendar/)).toBeTruthy(); expect(screen.queryByRole("button", { name: "Cancel the meeting" })).toBeNull();
  press("Open it in the Calendar"); expect(onGo).toHaveBeenCalledWith("2027-01-05"); expect(asked.every(([, i]) => !String(i?.body).includes("drop"))).toBe(true);
});
it("…and when that's only found out as it's cancelled, it says so and the button goes", async () => {
  await open(); press("The booking of Gus Lee"); press("Cancel the meeting"); pings = () => Response.json({ reason: "cant", error: "It’s a repeating meeting now: delete that day in your calendar." }, { status: 409 }); db.tables.bookings = [{ ...BOOKING, series: "first" }]; press("Cancel the meeting");
  expect(await screen.findByText(/^It’s a repeating meeting now/)).toBeTruthy(); expect(await screen.findByRole("button", { name: "Open it in the Calendar" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Cancel the meeting" })).toBeNull();
});

it("a deletion on the Calendar page that's undone leaves the booking as it was: nothing went to the calendar, and the event is the one it had", async () => {
  await open(); const before = asked.length, sender = vi.fn(async () => ({ ok: true })), e = { id: "ev1", ref: "ev1", etag: "7", title: "Say hello", start: BOOKING.starts_at, end: BOOKING.ends_at, allDay: false, provider: "google", connectionId: "a", calendarId: "Work" } as unknown as ExternalEvent;
  const api = { read: async () => ({ events: [e], warnings: [] }), sender: async () => sender, removal: (x: ExternalEvent) => ({ ref: x.ref }) }, page = new CalBook(api as unknown as CalApi, () => undefined); page.cals = new Map([["a|Work", cal("Work") as Cal]]); page.writes = true;
  page.open("Europe/London", [{ id: "a", provider: "google", accountEmail: "ada@people.example", selectedCalendars: null, canWrite: true }]); page.want(["2027-01"]); await waitFor(() => expect(page.events).toHaveLength(1));
  const gone = page.remove(page.events[0]); expect(page.events).toHaveLength(0); expect(gone.undo()).toBe(true); await gone.sent; page.leave();
  expect(page.events).toMatchObject([{ ref: "ev1", etag: "7", start: BOOKING.starts_at }]); expect(sender).not.toHaveBeenCalled(); await act(async () => { await load("ada", true); });
  expect(asked.slice(before).every(([, i]) => !i?.body || !/drop|delete/.test(String(i.body)))).toBe(true); expect(screen.getByText("Gus Lee")).toBeTruthy(); expect(screen.queryByText(/not in your calendar|not cancelled yet/)).toBeNull();
});

describe("a calendar that counted as busy and isn't there any more", () => {
  const home = { connection: "b", calendar: "fam", provider: "google", email: "home@people.example", name: "Family" };
  it("is named, with what counts without it; only saving leaves it out, and nothing that isn't named", async () => {
    db.tables.booking_links = [{ ...LINK, trouble: "gone", busy: [{ connection: "a", calendar: "Work" }, home, { connection: "a", calendar: "Hidden" }] }]; await open(); expect(screen.getByText(/isn’t connected to Kanbo any more. Connect it again/)).toBeTruthy();
    fireEvent.click(screen.getByText("Say hello")); expect(screen.getByRole("note").textContent).toBe("Family (home@people.example) counted as busy, and isn’t connected to Kanbo any more. Nobody can book with this link until you connect it again in Settings, or save it here to go on without it. Then Work counts as busy.");
    press("Save"); await waitFor(() => expect(sent()).toHaveLength(1)); expect(sent()[0].body.busy).toEqual([{ connection: "a", calendar: "Work" }, { connection: "a", calendar: "Hidden" }]);
  });
  it("turning the link on says nothing of it, and the server's answer stays in the list", async () => {
    db.tables.booking_links = [{ ...LINK, is_on: false, trouble: "gone", busy: [home] }]; await open(); press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Turn it on" }));
    await waitFor(() => expect(sent()).toHaveLength(1)); expect(sent()[0].body).toEqual({ is_on: true }); expect(await screen.findByText(/An account this link looks in/)).toBeTruthy();
  });
  it("is the same one when its account came back under another id", async () => {
    db.tables.booking_links = [{ ...LINK, busy: [{ ...home, calendar: "Team", email: "ADA@people.example" }] }]; await open(); fireEvent.click(screen.getByText("Say hello")); expect(screen.queryByRole("note")).toBeNull();
    press("More"); expect((screen.getByLabelText("Team") as HTMLInputElement).checked).toBe(true); press("Save"); await waitFor(() => expect(sent()).toHaveLength(1)); expect(sent()[0].body.busy).toMatchObject([{ connection: "a", calendar: "Team" }]);
  });
  it("one that can't be seen in its account is pointed out where it's unticked", async () => {
    db.tables.booking_links = [{ ...LINK, trouble: "calendar", busy: [{ connection: "a", calendar: "Team", name: "Team", missing: true }] }]; await open(); fireEvent.click(screen.getByText("Say hello"));
    expect(screen.getByRole("note").textContent).toMatch(/^Kanbo can’t see Team any more/); fireEvent.click(screen.getByLabelText(/^Team/)); expect(screen.queryByRole("note")).toBeNull();
    press("Save"); await waitFor(() => expect(sent()).toHaveLength(1)); expect(sent()[0].body.busy).toEqual([]);
  });
});

describe("what's been filled in", () => {
  const name = () => (screen.getByLabelText(/^Name/) as HTMLInputElement).value, call = (v: string) => fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: v } });
  it("is asked about before something else takes its place: the other kind, the same kind, or another link", async () => {
    await open(); press("Share times"); call("Plans"); act(() => draw({ day: "2027-01-06", minute: 600, length: 60 }));
    press("Booking link"); expect(screen.getByText("Leave without saving?")).toBeTruthy(); expect(name()).toBe("Plans"); press("Stay"); expect(screen.queryByText("Leave without saving?")).toBeNull(); expect(drawn).toHaveLength(1);
    press("Share times"); expect(screen.getByText("Leave without saving?")).toBeTruthy(); press("Stay");
    fireEvent.click(screen.getByText("Say hello")); press("Leave"); expect(name()).toBe("Say hello"); expect(drawn).toBeNull();
    press("Booking link"); expect(name()).toBe("Meeting"); expect(screen.queryByText("Leave without saving?")).toBeNull();   // (nothing was changed in that one)
  });
  it("only drawn times count too, and the open link pressed again changes nothing", async () => {
    await open(); press("Share times"); act(() => draw({ day: "2027-01-06", minute: 600, length: 60 })); press("Booking link"); expect(screen.getByText("Leave without saving?")).toBeTruthy(); press("Leave"); expect(screen.getByRole("heading", { name: "Booking link", level: 2 })).toBeTruthy();
    fireEvent.click(screen.getByText("Say hello")); call("Hello you"); fireEvent.click(screen.getByText("Say hello")); expect(screen.queryByText("Leave without saving?")).toBeNull(); expect(name()).toBe("Hello you");
  });
  it("is there again after another page of Kanbo, its times as moments, and never for somebody else", async () => {
    const at = (me: string, zone = "Europe/London") => render(<ToastProvider><Page accounts={[account()]} me={me} zone={zone} /></ToastProvider>);
    await open(); press("Share times"); call("Plans"); act(() => draw({ day: "2027-01-06", minute: 600, length: 60 })); cleanup();
    at("ada", "Europe/Paris"); expect(name()).toBe("Plans"); expect(drawn).toEqual([{ day: "2027-01-06", minute: 660, length: 60 }]); press("Booking link"); expect(screen.getByText("Leave without saving?")).toBeTruthy(); press("Stay"); cleanup();
    const seen: unknown[] = []; renderHook(() => { seen.push(useDesk("ben").open); }); expect(seen.every((x) => x === null)).toBe(true); cleanup();   // (not for a moment)
    at("ben"); expect(screen.queryByLabelText(/^Name/)).toBeNull(); await act(async () => { await load("ben", true); }); cleanup(); at("ada"); expect(screen.queryByLabelText(/^Name/)).toBeNull();
  });
  it("is saved also when the page was left while it was on its way", async () => {
    await open(); press("Booking link"); call("Plans"); press("Make the link"); cleanup(); await act(async () => { await Promise.resolve(); });
    render(<ToastProvider><Page accounts={[account()]} /></ToastProvider>); expect(await screen.findByText("Ready to send")).toBeTruthy(); expect(sent()).toHaveLength(1);
  });
  it("after “Ready to send”, another one is a new one at once", async () => {
    await open(); press("Share times"); act(() => draw({ day: "2027-01-06", minute: 600, length: 60 })); press("Make the link"); await screen.findByText("Ready to send");
    press("Share times"); expect(screen.queryByText("Ready to send")).toBeNull(); expect(name()).toBe("Meeting"); expect(drawn).toEqual([]); act(() => openDesk(null));
  });
});

describe("with the page closing", () => {
  it("a link whose Undo is still showing is deleted, in the one way that outlives the page", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); await open(); press("More for Say hello"); fireEvent.click(screen.getByRole("menuitem", { name: "Delete" })); await act(async () => { await Promise.resolve(); }); const before = asked.length;
    try { act(() => { window.dispatchEvent(new Event("pagehide")); }); expect(asked.slice(before)).toEqual([["https://x.supabase.co/rest/v1/booking_links?id=eq.l1", expect.objectContaining({ method: "DELETE", keepalive: true, headers: expect.objectContaining({ Authorization: "Bearer me" }) })]]); expect(sent()).toEqual([]); } finally { await act(async () => { window.dispatchEvent(new Event("pageshow")); }); vi.unstubAllEnvs(); }
  });
});
it("an address is written to as it is, whatever signs it has", async () => {
  db.tables.bookings = [{ ...BOOKING, guest_email: "gus?cc=x&body=y@people.example" }]; await open(); press("The booking of Gus Lee"); expect(screen.getByRole("link", { name: /^gus/ }).getAttribute("href")).toBe("mailto:gus%3Fcc%3Dx%26body%3Dy@people.example");
});
it("a booking that can't be found, or whose guest wants to cancel, says so", async () => {
  db.tables.bookings = [{ ...BOOKING, unseen: true }, { ...BOOKING, id: "b2", guest_name: "Mia Hart", wants_out: "wants" }]; await open(); expect(screen.getByText(/not in your calendar/)).toBeTruthy(); expect(screen.getByText(/wants to cancel/)).toBeTruthy();
  press("The booking of Mia Hart"); expect(screen.getByText(/Kanbo couldn’t change your calendar. Delete it there/)).toBeTruthy();
});

describe("making one", () => {
  it("“Add a time” on days nobody has looked at yet adds none, and says so; and the months it asks for are let go at the end", async () => {
    let there: string[] = []; const also = vi.fn(), data = { accounts: [account()], allowWriting, events: [], also, looked: (m: string) => there.includes(m) } as unknown as CalendarData;
    await open([account()], { data }); press("Share times"); press("Add a time"); expect(drawn).toEqual([]); expect(screen.getByText(/^Kanbo hasn't looked at your next days yet/)).toBeTruthy(); await waitFor(() => expect(also.mock.calls).toEqual([[["2027-01"]]]));
    there = ["2027-01"]; act(() => draw({ day: "2027-02-11", minute: 600, length: 60 })); await waitFor(() => expect(also).toHaveBeenLastCalledWith(["2027-02"])); expect(screen.getByText("Kanbo hasn't looked at that day")).toBeTruthy(); there = ["2027-01", "2027-02"]; press("Add a time"); expect(drawn).toHaveLength(2); expect(screen.queryByText("Kanbo hasn't looked at that day")).toBeNull();
    act(() => draw({ day: "2099-02-11", minute: 600, length: 60 })); press("Add a time"); expect(drawn![3].day).toBe("2027-02-11"); press("Cancel"); press("Leave"); expect(also).toHaveBeenLastCalledWith([]);
  });
  it("share times: drawn on the calendar or typed here, taken away with the ×, and saved as moments", async () => {
    await open(); press("Share times");
    act(() => draw({ day: "2027-01-06", minute: 600, length: 60 })); act(() => draw({ day: "2027-01-05", minute: 840, length: 30 }));
    press("Add a time"); expect(drawn).toHaveLength(3); press("Take away Tue 5 Jan"); expect(drawn).toHaveLength(2);
    fireEvent.change(screen.getAllByLabelText("Wed 6 Jan, to")[0], { target: { value: "12:00" } });
    press("Make the link"); expect(await screen.findByText("Ready to send")).toBeTruthy();
    expect(sent()[0]).toMatchObject({ does: "insert", table: "booking_links", body: { kind: "once", code: "", one_use: true, connection_id: "a", calendar_id: "Work", lengths: [30], offers: expect.arrayContaining([{ start: "2027-01-06T10:00:00.000Z", end: "2027-01-06T12:00:00.000Z" }]) } });
    expect(sent()[0].body).not.toHaveProperty("user_id"); expect(sent()[0].body).not.toHaveProperty("trouble"); expect(sent()[0].body).not.toHaveProperty("trouble_at");
    expect((screen.getByLabelText("The link") as HTMLInputElement).value).toMatch(/\/book\/abc123$/); expect(drawn).toBeNull();
    press("Done"); expect(screen.queryByText("Ready to send")).toBeNull();
  });
  it("a weekly one: more than one stretch a day, and the same for the rest of the week", async () => {
    await open(); press("Booking link"); press("Other hours on Monday as well");
    fireEvent.change(screen.getAllByLabelText("Monday, to")[0], { target: { value: "12:00" } }); press(/Mon’s hours, Monday to Friday/); fireEvent.click(screen.getByLabelText("Fri"));
    press("1 hour"); press("More"); fireEvent.click(screen.getByLabelText("Team")); fireEvent.change(screen.getByLabelText("The end of its address"), { target: { value: "Ada’s chat" } });
    press("Make the link"); await screen.findByText("Ready to send"); const b = sent()[0].body as Row & { hours: Record<string, unknown> };
    expect(Object.keys(b.hours)).toEqual(["1", "2", "3", "4"]); expect(b.hours["3"]).toEqual([[540, 720], [1080, 1200]]);
    expect(b).toMatchObject({ kind: "weekly", lengths: [30, 60], code: "adas-chat", busy: [{ connection: "a", calendar: "Work" }] });
  });
  it("says what's missing where it's missing, and sends nothing", async () => {
    await open(); press("Share times"); press("Make the link"); expect(screen.getByRole("alert").textContent).toBe("Add at least one time."); expect(sent()).toEqual([]);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: " " } }); press("Make the link"); expect(screen.getByRole("alert").textContent).toMatch(/Give it a name/);
  });
  it("a refusal is said in words, and what was made is still there", async () => {
    await open(); press("Booking link"); db.error = { code: "23505", message: "duplicate key" }; press("Make the link");
    expect((await screen.findByRole("alert")).textContent).toBe("That address is taken. Try another one.");
    db.error = { code: "KB068", message: "Booking links open once we’ve approved your account." }; press("Make the link"); await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/once we’ve approved/));
  });
  it("the zone of the times can be seen and changed: the moments stay, and so does a stretch over midnight", async () => {
    await open(); press("Share times"); act(() => draw({ day: "2027-01-06", minute: 600, length: 60 }));
    const z = screen.getByLabelText("Times are in") as HTMLSelectElement; expect(z.value).toBe("Europe/London"); expect(screen.queryByText(/calendar beside this/)).toBeNull();
    fireEvent.change(z, { target: { value: "America/New_York" } }); expect((screen.getByLabelText("Wed 6 Jan, from") as HTMLInputElement).value).toBe("05:00"); expect(screen.getByText(/calendar beside this is in London time/)).toBeTruthy();
    fireEvent.change(z, { target: { value: "Pacific/Auckland" } }); expect((screen.getByLabelText("Wed 6 Jan, from") as HTMLInputElement).value).toBe("23:00"); expect((screen.getByLabelText("Wed 6 Jan, to") as HTMLInputElement).value).toBe("00:00");
    fireEvent.change(screen.getByLabelText("Wed 6 Jan, from"), { target: { value: "23:30" } }); expect(drawn).toEqual([{ day: "2027-01-06", minute: 630, length: 30 }]);
    fireEvent.change(z, { target: { value: "Asia/Tokyo" } }); act(() => draw({ day: "2027-01-06", minute: 870, length: 60 }));
    expect((screen.getByLabelText("Wed 6 Jan, to", { selector: "li:nth-child(2) input" }) as HTMLInputElement).value).toBe("00:30"); expect(screen.getByText("the day after")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Wed 6 Jan, to", { selector: "li:nth-child(2) input" }), { target: { value: "01:00" } }); expect(drawn?.[1]).toEqual({ day: "2027-01-06", minute: 870, length: 90 });
    press("Make the link"); await screen.findByText("Ready to send"); expect(sent()[0].body).toMatchObject({ zone: "Asia/Tokyo", offers: [{ start: "2027-01-06T10:30:00.000Z", end: "2027-01-06T11:00:00.000Z" }, { start: "2027-01-06T14:30:00.000Z", end: "2027-01-06T16:00:00.000Z" }] });
    expect(document.querySelector(".kdesk-text")?.textContent).toMatch(/\(Tokyo time\)\s+Wed 6 Jan: 19:30 to 20:00, 23:30 to 01:00/);
  });
  it("changing one sends its changes; leaving with changes asks", async () => {
    await open(); fireEvent.click(screen.getByText("Say hello"));
    const desk = screen.getByRole("complementary", { name: "Change this link" });
    fireEvent.change(within(desk).getByLabelText(/^Name/), { target: { value: "Hello again" } });
    fireEvent.click(within(desk).getByRole("button", { name: "Close" })); expect(screen.getByText("Leave without saving?")).toBeTruthy(); press("Stay");
    press("Save"); await waitFor(() => expect(screen.getByText("Hello again")).toBeTruthy());
    expect(sent()[0]).toMatchObject({ does: "update", id: "l1", body: { title: "Hello again", busy: LINK.busy } }); expect(sent()[0].body).not.toHaveProperty("kind");
  });
});
