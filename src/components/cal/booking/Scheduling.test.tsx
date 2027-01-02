/* Booking links on the Calendar: the list, making one with times drawn on the page or typed, and what comes back from the server.
   Here the database and the function are pretend ones (0070 has its own tests, on a real database). */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalAccount, CalendarData, Spot } from "../../../lib/cal/types";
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
  return { supabase: { from, auth: { getSession: async () => ({ data: { session: { access_token: "me" } } }) } } };
});
const { forget, load } = await import("./desk");
const { Scheduling } = await import("../Scheduling");
const { BookingDesk } = await import("./BookingDesk");

const cal = (id: string, canWrite = true) => ({ key: `a|${id}`, connectionId: "a", calendarId: id, name: id, color: "#3f7fe0", provider: "google", accountEmail: "ada@people.example", primary: id === "Work", canWrite });
const account = (canWrite = true, mayAsk = false): CalAccount => ({ id: "a", provider: "google", email: "ada@people.example", calendars: [cal("Work", canWrite), cal("Team", canWrite)], canWrite, mayAsk });
const NOW = Date.parse("2027-01-04T12:00:00Z");
const LINK = { id: "l1", code: "ada-hello", kind: "weekly", title: "Say hello", note: "", is_on: true, zone: "Europe/London", lengths: [30], hours: { 1: [[540, 600]] }, offers: [], notice: 0, ahead: 60, gap_before: 0, gap_after: 0, day_max: null, busy: [{ connection: "gone", calendar: "x" }], connection_id: "a", calendar_id: "Work", place_kind: "none", place: "", question: "", question_must: false, until: null, one_use: false, trouble: null, created_at: "" };
const BOOKING = { id: "b1", link_id: "l1", state: "booked", title: "Say hello", starts_at: "2027-01-05T10:00:00Z", ends_at: "2027-01-05T10:30:00Z", guest_name: "Gus Lee", guest_email: "gus@people.example", note: "About the plans", question: "", answer: "", place: "", join_url: "", moved: 0 };
const allowWriting = vi.fn(async () => undefined), onGo = vi.fn();
let draw: (s: Spot) => void = () => undefined, drawn: Spot[] | null = null;
function Page({ accounts }: { accounts: CalAccount[] }) {
  const [offers, setOffers] = useState<Spot[] | null>(null); drawn = offers; draw = (s) => setOffers((o) => o && [...o, s]);
  const p = { data: { accounts, allowWriting } as unknown as CalendarData, prefs: { view: "month", defaultCal: null, twelve: false, folded: [] }, onPrefs: vi.fn(), zone: "Europe/London", today: "2027-01-04", now: NOW, me: "ada", onGo, offers, onOffers: setOffers, onOpenSettings: vi.fn() } as unknown as PanelProps;
  return <><Scheduling {...p} /><BookingDesk {...p} /></>;
}
const open = async (accounts = [account()]) => { render(<ToastProvider><Page accounts={accounts} /></ToastProvider>); await act(async () => { await load("ada", true); }); };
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
  it("one that can't have a video call says what to do", async () => { db.tables.booking_links = [{ ...LINK, trouble: "call" }]; await open(); expect(screen.getByText(/can’t make a video call/)).toBeTruthy(); });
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

describe("making one", () => {
  it("share times: drawn on the calendar or typed here, taken away with the ×, and saved as moments", async () => {
    await open(); press("Share times");
    act(() => draw({ day: "2027-01-06", minute: 600, length: 60 })); act(() => draw({ day: "2027-01-05", minute: 840, length: 30 }));
    press("Add a time"); expect(drawn).toHaveLength(3); press("Take away Tue 5 Jan"); expect(drawn).toHaveLength(2);
    fireEvent.change(screen.getAllByLabelText("Wed 6 Jan, to")[0], { target: { value: "12:00" } });
    press("Make the link"); expect(await screen.findByText("Ready to send")).toBeTruthy();
    expect(sent()[0]).toMatchObject({ does: "insert", table: "booking_links", body: { kind: "once", code: "", one_use: true, connection_id: "a", calendar_id: "Work", lengths: [30], offers: expect.arrayContaining([{ start: "2027-01-06T10:00:00.000Z", end: "2027-01-06T12:00:00.000Z" }]) } });
    expect(sent()[0].body).not.toHaveProperty("user_id"); expect(sent()[0].body).not.toHaveProperty("trouble");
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
