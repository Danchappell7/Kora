/* A booking link's page: choosing a time, what's said when it's wrong, taken or over, and a booking's own page. The server is a
   pretend one here (handler.test.ts runs the real one). */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patience } from "../../lib/booking";
import BookPage from "./BookPage";

const TIMES = ["2027-01-05T10:00:00.000Z", "2027-01-05T10:30:00.000Z", "2027-01-07T14:00:00.000Z"];
const PAGE = { title: "Say hello", note: "A quick word.", lengths: [30, 60], zone: "Europe/London", placeKind: "place", place: "1 High Street", question: "Which shop?", questionMust: true, owner: { name: "Ada", photo: null }, first: "2027-01-02", last: "2027-02-20" };
const BOOKED = { title: "Say hello", start: TIMES[0], end: TIMES[1], state: "booked", cancelledBy: null, name: "Gus", placeKind: "place", place: "1 High Street", join: "", owner: { name: "Ada", photo: null } };
type Ask = { query: URLSearchParams | null; body: Record<string, unknown> | null };
let asked: Ask[], answer: (a: Ask) => [number, unknown];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T12:00:00Z") });
  vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co");
  asked = []; Object.assign(patience, { pause: 1, slow: 60, quick: 30 });
  answer = (a) => (a.query ? [200, { page: PAGE, length: 30, times: a.query.get("from")!.startsWith("2027-01") || a.query.get("from")!.startsWith("2026-12") ? TIMES : [] }] : [200, { token: "t".repeat(32), booked: BOOKED }]);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { const a: Ask = { query: url.includes("?") ? new URL(url).searchParams : null, body: init?.body ? JSON.parse(String(init.body)) : null }; asked.push(a); const [status, body] = answer(a); return new Response(JSON.stringify(body), { status }); }));
  window.history.replaceState(null, "", "/book/ada");
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });
const zone = (z: string) => fireEvent.change(document.querySelector("select")!, { target: { value: z } });
const times = () => [...document.querySelectorAll(".kbook-time")].map((x) => x.textContent);
const type = (name: string, value: string) => fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value } });
const open = async () => { render(<BookPage at={{ code: "ada" }} />); await screen.findByRole("heading", { name: "Say hello" }); await waitFor(() => expect(times().length).toBeGreaterThan(0)); };
const fillIn = () => { type("name", "Gus"); type("email", "gus@people.example"); type("answer", "Leeds"); };

describe("choosing a time", () => {
  it("shows whose it is, the days with times and the times of the first; nothing for search engines", async () => {
    await open();
    expect(screen.getByText("Ada")).toBeTruthy(); expect(screen.getByText("1 High Street")).toBeTruthy(); expect(screen.getByText("A quick word.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tuesday 5 January", pressed: true })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Wednesday 6 January, nothing free" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toContain("noindex");
    expect(document.title).toBe("Say hello · Kanbo");
  });
  it("in the visitor's own zone, which they can change: a time can fall on another day", async () => {
    await open();
    await waitFor(() => expect(document.querySelectorAll("option").length).toBeGreaterThan(10));
    zone("Pacific/Auckland");
    // ten in the morning in London is eleven at night in Auckland; half past ten is half past eleven, two in the afternoon the day after
    await waitFor(() => expect(times().map((t) => t!.replace(/ [AP]M/, ""))).toEqual(expect.arrayContaining([expect.stringMatching(/^(23|11)(:00)?$/)])));
    expect(screen.getByRole("button", { name: "Friday 8 January" })).toBeTruthy();
    zone("Europe/Paris");
    await waitFor(() => expect(times()[0]).toMatch(/^11/));
  });
  it("arrow keys go to the next day that has times", async () => {
    await open();
    const day = screen.getByRole("button", { name: "Tuesday 5 January" });
    fireEvent.keyDown(day, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Thursday 7 January");
    expect(times()).toHaveLength(1);
  });
  it("another length asks again; another month too, and an empty one says so with a way on", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "1 hour" }));
    await waitFor(() => expect(asked[asked.length - 1]?.query?.get("length")).toBe("60"));
    await waitFor(() => expect(times().length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "The month after" }));
    expect(await screen.findByText(/Nothing is free in February/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "The month after" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("opens at the first month that has anything", async () => {
    answer = (a) => [200, { page: { ...PAGE, last: "2027-04-01" }, length: 30, times: a.query!.get("from")!.startsWith("2027-02-28") || a.query!.get("from")!.startsWith("2027-03") ? ["2027-03-09T10:00:00.000Z"] : [] }];
    render(<BookPage at={{ code: "ada" }} />);
    expect(await screen.findByRole("button", { name: "Tuesday 9 March" })).toBeTruthy();
    expect(screen.getByText("March 2027")).toBeTruthy();
  });
});

describe("the turn of the month, far away", () => {
  // the first of March at seven in the morning in Auckland is the 28th of February in the evening in London, and the 28th at noon in Honolulu
  const at = (from: string, to: string, slot: string, page: object) => { answer = (a) => { const q = a.query!, s = Date.parse(q.get("from")!), e = Date.parse(q.get("to")!), t = Date.parse(slot); return [200, { page: { ...PAGE, first: from, last: to, ...page }, length: 30, times: t >= s && t < e ? [slot] : [] }]; }; };
  it("the only time is in the month before the link's own first one", async () => {
    at("2027-03-01", "2027-03-01", "2027-02-28T18:00:00.000Z", { zone: "Pacific/Auckland" }); render(<BookPage at={{ code: "ada" }} />);
    expect(await screen.findByRole("button", { name: "Sunday 28 February" })).toBeTruthy(); expect(times()).toHaveLength(1);
    // (that day goes on here into the first of March)
    for (const name of ["The month after", "The month before"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled, name).toBe(name === "The month before");
  });
  it("…or in the one after its last", async () => {
    at("2027-01-02", "2027-01-31", "2027-02-01T03:00:00.000Z", { zone: "America/New_York" }); render(<BookPage at={{ code: "ada" }} />);
    expect(await screen.findByRole("button", { name: "Monday 1 February" })).toBeTruthy(); expect(times()).toHaveLength(1);
  });
});

describe("booking it", () => {
  it("the heading is where they are, so it's read out", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn(); fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    const h = await screen.findByRole("heading", { name: "You’re booked" }); await waitFor(() => expect(document.activeElement).toBe(h));
  });
  it("no answer: asked again with the same key, until it's said; the address is the one the invitation went to", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn();
    const before = answer; let n = 0; answer = (a) => { if (a.query) return before(a); if (++n === 1) throw new TypeError("lost"); if (n === 2) return [409, { reason: "busy", error: "Your booking is still being made." }]; return [200, { token: a.body!.key, email: "first@people.example", booked: BOOKED }]; };
    fireEvent.click(screen.getByRole("button", { name: "Book it" })); expect(await screen.findByText(/on its way to first@people.example/)).toBeTruthy();
    const keys = asked.filter((a) => a.body?.action === "book").map((a) => a.body!.key); expect(keys).toHaveLength(3); expect(new Set(keys).size).toBe(1); expect(keys[0]).toMatch(/^[a-z0-9]{32}$/); expect(window.location.pathname).toBe(`/booking/${keys[0]}`);
  });
  it("none at all: it says that it doesn't know, and that again is safe; offline it says that at once", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn();
    answer = () => { throw new TypeError("lost"); }; fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/can’t say whether that went through.*nothing is done twice/);
    const n = asked.length, line = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/offline|connection/i)); expect(asked.length).toBe(n + 1); line.mockRestore();
    expect(new Set(asked.filter((a) => a.body).map((a) => a.body!.key)).size).toBe(1);
  });
  it("it may have worked: that's said plainly, and the same page opened again finds out, with the same key", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn(); const before = answer;
    answer = (a) => (a.query ? before(a) : [503, { reason: "unsure", error: "This may have worked. Don’t book again yet." }]); fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/may have worked/); expect(asked.filter((a) => a.body)).toHaveLength(1); const key = asked.find((a) => a.body)!.body!.key;
    cleanup(); render(<BookPage at={{ code: "ada" }} />); expect(await screen.findByRole("heading", { name: "Your booking may have worked" })).toBeTruthy(); expect(times()).toHaveLength(0); expect(asked[asked.length - 1].body).toMatchObject({ action: "see", token: key });
    answer = (a) => (a.query ? before(a) : [200, { booked: BOOKED, page: null }]); fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "You’re booked" })).toBeTruthy(); expect(window.location.pathname).toBe(`/booking/${key}`);
    // (it's known now: the link opened once more is for another one)
    cleanup(); answer = before; await open();
  });
  it("…and when it turns out it didn't, a time can be chosen, with a new key", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn(); const before = answer; answer = () => { throw new TypeError("lost"); }; fireEvent.click(screen.getByRole("button", { name: "Book it" })); await screen.findByRole("alert");
    const key = asked.find((a) => a.body)!.body!.key; cleanup(); answer = (a) => (a.body?.action === "see" ? [404, { reason: "not_found" }] : before(a)); await open();
    fireEvent.click(document.querySelector(".kbook-time")!); fillIn(); fireEvent.click(screen.getByRole("button", { name: "Book it" })); await screen.findByRole("heading", { name: "You’re booked" });
    expect(asked.filter((a) => a.body?.action === "book").pop()!.body!.key).not.toBe(key);
  });
  it("sends what's written, then shows it's booked at an address of their own", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn();
    fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    expect(await screen.findByRole("heading", { name: "You’re booked" })).toBeTruthy();
    expect(asked.find((a) => a.body?.action === "book")?.body).toMatchObject({ code: "ada", start: TIMES[0], length: 30, name: "Gus", email: "gus@people.example", answer: "Leeds", website: "" });
    expect(screen.getByText(/on its way to gus@people.example/)).toBeTruthy();
    expect(screen.getByText("Tuesday 5 January 2027")).toBeTruthy();
    expect(window.location.pathname).toBe(`/booking/${"t".repeat(32)}`);
  });
  it("what's wrong is said at the field, and the first one is where they are", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!);
    answer = () => [400, { reason: "invalid", error: "x", fields: { email: "That doesn’t look like an email address." } }];
    type("email", "x"); fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    const said = await screen.findByText("That doesn’t look like an email address."), field = document.querySelector('[name="email"]')!;
    expect(field.getAttribute("aria-describedby")).toBe(said.id);
    await waitFor(() => expect(document.activeElement).toBe(field));
  });
  it("taken in the meantime: back to the times, with what they wrote kept", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn();
    const before = answer; answer = (a) => (a.body ? [409, { reason: "taken", error: "Somebody else has just taken that time. Choose another one." }] : before(a));
    fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("just taken that time");
    await waitFor(() => expect(times().length).toBeGreaterThan(0)); fireEvent.click(document.querySelector(".kbook-time")!);
    expect((document.querySelector('[name="name"]') as HTMLInputElement).value).toBe("Gus");
  });
  it("trouble at the server keeps them where they are, to try again", async () => {
    await open(); fireEvent.click(document.querySelector(".kbook-time")!); fillIn();
    answer = () => [503, { reason: "unavailable" }]; fireEvent.click(screen.getByRole("button", { name: "Book it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("couldn’t reach the calendar"); expect(screen.getByRole("button", { name: "Book it" })).toBeTruthy();
  });
});

describe("a link that doesn't work", () => {
  it.each([["not_found", 404, "This link doesn’t lead anywhere"], ["off", 410, "Not taking bookings right now"], ["ended", 410, "These times are over"], ["used", 410, "This link has been used"]])("%s: one plain sentence", async (reason, status, title) => {
    answer = () => [status as number, { reason }]; render(<BookPage at={{ code: "ada" }} />);
    expect(await screen.findByRole("heading", { name: title as string })).toBeTruthy(); expect(screen.queryByRole("button")).toBeNull();
  });
  it("one that can't be reached can be tried again", async () => {
    const before = answer; answer = () => [503, {}]; render(<BookPage at={{ code: "ada" }} />);
    const again = await screen.findByRole("button", { name: "Try again" }); answer = before; fireEvent.click(again);
    expect(await screen.findByRole("heading", { name: "Say hello" })).toBeTruthy();
  });
});

describe("a booking's own page", () => {
  const own = (more: object = {}, page: object | null = { ...PAGE, lengths: [30] }) => { answer = (a) => [200, a.body!.action === "see" ? { booked: { ...BOOKED, ...more }, page, times: TIMES } : { booked: a.body!.action === "move" ? { ...BOOKED, start: a.body!.start, end: TIMES[2] } : { ...BOOKED, state: "cancelled", cancelledBy: "guest" } }]; render(<BookPage at={{ token: "t".repeat(32) }} />); };
  const last = () => asked.filter((a) => a.body?.action !== "see").pop()?.body;
  it("moves it, and never offers the time it has", async () => {
    own(); fireEvent.click(await screen.findByRole("button", { name: "Change the time" }));
    await waitFor(() => expect(times()).toHaveLength(1));
    fireEvent.click(document.querySelector(".kbook-time")!); fireEvent.click(screen.getByRole("button", { name: "Move it" }));
    expect(await screen.findByRole("heading", { name: "It’s moved" })).toBeTruthy();
    expect(last()).toMatchObject({ action: "move", start: TIMES[1] });
  });
  it("cancels it with a reason, after asking", async () => {
    own(); fireEvent.click(await screen.findByRole("button", { name: "Cancel it" }));
    expect(last()).toBeUndefined();
    fireEvent.change(screen.getByLabelText(/Why/), { target: { value: " Ill " } }); fireEvent.click(screen.getByRole("button", { name: "Cancel the meeting" }));
    expect(await screen.findByRole("heading", { name: "This meeting is cancelled" })).toBeTruthy(); expect(last()).toMatchObject({ action: "cancel", reason: "Ill" });
    expect(screen.queryByRole("button", { name: "Change the time" })).toBeNull();
  });
  it("one that's begun can't be changed; one whose link is off can still be cancelled", async () => {
    own({ start: "2027-01-02T11:00:00.000Z", end: "2027-01-02T12:30:00.000Z" }, null); expect(await screen.findByText(/has begun already/)).toBeTruthy(); expect(screen.queryByRole("button")).toBeNull(); cleanup();
    own({}, null); await screen.findByRole("button", { name: "Cancel it" }); await waitFor(() => expect(screen.queryByRole("button", { name: "Change the time" })).toBeNull());
  });
  it("a move or a cancellation nobody answered is asked for again too", async () => {
    own(); fireEvent.click(await screen.findByRole("button", { name: "Cancel it" })); const before = answer; let n = 0;
    answer = (a) => { if (a.body!.action === "cancel" && !n++) throw new TypeError("lost"); return before(a); };
    fireEvent.click(screen.getByRole("button", { name: "Cancel the meeting" })); expect(await screen.findByRole("heading", { name: "This meeting is cancelled" })).toBeTruthy(); expect(n).toBe(2);
  });
  it("one that can't be found says so, and what can't be cancelled here says what to do", async () => {
    own({ unseen: true }, null); expect(await screen.findByText(/can’t find this meeting in Ada’s calendar.*check with Ada/)).toBeTruthy();
    const before = answer; answer = (a) => (a.body!.action === "cancel" ? [409, { reason: "cant", error: "We’ve told Ada that you want to." }] : before(a));
    fireEvent.click(screen.getByRole("button", { name: "Cancel it" })); fireEvent.click(screen.getByRole("button", { name: "Cancel the meeting" })); expect((await screen.findByRole("alert")).textContent).toBe("We’ve told Ada that you want to."); expect(asked.filter((a) => a.body?.action === "cancel")).toHaveLength(1);
  });
  it("one that isn't out of the calendar yet isn't said to be cancelled: what was asked for, what they can do, and trying again", async () => {
    own(); fireEvent.click(await screen.findByRole("button", { name: "Cancel it" })); const before = answer; answer = (a) => (a.body!.action === "cancel" ? [503, { reason: "later", error: "It’s still on. We’ve told Ada.", booked: { ...BOOKED, leaving: "guest" } }] : before(a));
    fireEvent.click(screen.getByRole("button", { name: "Cancel the meeting" })); expect((await screen.findByRole("alert")).textContent).toBe("It’s still on. We’ve told Ada."); expect(screen.getByRole("heading", { name: "Not cancelled yet" })).toBeTruthy(); expect(asked.filter((a) => a.body?.action === "cancel")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Change the time" })).toBeNull(); expect(screen.queryByRole("button", { name: "Google Calendar" })).toBeNull();
    answer = before; fireEvent.click(screen.getByRole("button", { name: "Try again now" })); expect(await screen.findByRole("heading", { name: "This meeting is cancelled" })).toBeTruthy(); cleanup();
    own({ leaving: "guest" }, null); expect(await screen.findByText(/^You asked to cancel this, and Ada’s calendar hasn’t said that it’s gone, so it’s still on\. We’ll try again/)).toBeTruthy(); expect(screen.getByRole("heading", { name: "Not cancelled yet" })).toBeTruthy();
  });
  it("they can keep it after all while it's their own wish; then it's as it was", async () => {
    own({ leaving: "guest" }, null); const keep = await screen.findByRole("button", { name: "Keep the meeting" });
    answer = (a) => [200, { booked: BOOKED, page: { ...PAGE, lengths: [30] }, ...(a.body!.action === "see" ? { times: TIMES } : {}) }]; fireEvent.click(keep);
    expect(await screen.findByRole("heading", { name: "It’s on as planned" })).toBeTruthy(); expect(last()).toEqual({ action: "keep", token: "t".repeat(32) }); expect(await screen.findByRole("button", { name: "Change the time" })).toBeEnabled(); expect(screen.getByRole("button", { name: "Cancel it" })).toBeTruthy();
  });
  it("…and when it was too late, it says that it's cancelled, by them", async () => {
    own({ leaving: "guest" }, null); const keep = await screen.findByRole("button", { name: "Keep the meeting" });
    answer = (a) => (a.body!.action === "keep" ? [409, { reason: "cancelled", error: "It’s been cancelled already." }] : [503, { reason: "unavailable", error: "x" }]); fireEvent.click(keep);
    expect(await screen.findByRole("heading", { name: "This meeting is cancelled" })).toBeTruthy(); expect(screen.getByText(/You cancelled it\./)).toBeTruthy(); expect(screen.queryByRole("button", { name: "Keep the meeting" })).toBeNull();
  });
  it("the other side's wish is theirs: it says whose it is, and there's nothing to keep or to try here", async () => {
    own({ leaving: "owner" }, null); expect(await screen.findByText(/^Ada asked to cancel this, and their calendar hasn’t said that it’s gone, so it’s still on\. Check with Ada/)).toBeTruthy();
    expect(screen.queryByText(/You asked/)).toBeNull(); expect(screen.queryByRole("button", { name: "Keep the meeting" })).toBeNull(); expect(screen.queryByRole("button", { name: "Try again now" })).toBeNull(); expect(screen.getByRole("button", { name: "Look again" })).toBeTruthy();
  });
  it("both wish it: it says so, each can take back their own, and it's cancelled by both", async () => {
    for (const both of [{ leaving: "both" }, { leaving: "owner", wants: true }]) { own(both, null); expect(await screen.findByText(/^You and Ada both asked to cancel this, and Ada’s calendar hasn’t said that it’s gone, so it’s still on\. We’ll try again/)).toBeTruthy(); expect(screen.queryByText(/Ada asked to cancel this|^You asked to cancel/)).toBeNull(); expect(screen.getByRole("button", { name: "Try again now" })).toBeTruthy(); cleanup(); }
    own({ leaving: "both" }, null); const keep = await screen.findByRole("button", { name: "Keep the meeting" }); answer = () => [200, { booked: { ...BOOKED, leaving: "owner" }, page: null, times: [] }]; fireEvent.click(keep);
    expect(await screen.findByText(/^Ada asked to cancel this, and their calendar/)).toBeTruthy(); expect(screen.getByRole("heading", { name: "Not cancelled yet" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Keep the meeting" })).toBeNull(); cleanup();
    own({ state: "cancelled", cancelledBy: "both", reason: "Away" }, null); expect(await screen.findByText(/^You and Ada both cancelled it\. They wrote: “Away” To meet after all/)).toBeTruthy();
  });
  it("a move while it's being cancelled says why, and then shows how it is, with what can be done", async () => {
    own(); fireEvent.click(await screen.findByRole("button", { name: "Change the time" })); await waitFor(() => expect(document.querySelector(".kbook-time")).toBeTruthy()); fireEvent.click(document.querySelector(".kbook-time")!);
    answer = (a) => (a.body!.action === "move" ? [409, { reason: "cant", error: "You’ve asked to cancel this meeting, so it can’t be moved.", booked: { ...BOOKED, leaving: "guest" } }] : [503, { reason: "unavailable", error: "x" }]); fireEvent.click(await screen.findByRole("button", { name: "Move it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("You’ve asked to cancel this meeting, so it can’t be moved."); expect(screen.getByRole("heading", { name: "Not cancelled yet" })).toBeTruthy(); expect(screen.getByRole("button", { name: "Keep the meeting" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Change the time" })).toBeNull();
  });
  it("one that repeats now: nothing of it is moved or cancelled here, its owner is told of the wish, and they can answer for themselves", async () => {
    own({ series: true }); expect(await screen.findByText(/^This has become a repeating meeting, so it can’t be moved or cancelled here\. You can answer for yourself in your own calendar/)).toBeTruthy();
    for (const name of ["Change the time", "Cancel it", "Cancel the meeting", "Google Calendar"]) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tell Ada you can’t make it" })); fireEvent.change(screen.getByLabelText(/Why/), { target: { value: "Ill" } });
    answer = (a) => (a.body!.action === "cancel" ? [409, { reason: "cant", error: "We’ve told Ada." }] : [200, { booked: { ...BOOKED, series: true, wants: true }, page: null, times: [] }]); fireEvent.click(screen.getByRole("button", { name: "Pass it on" }));
    expect((await screen.findByRole("alert")).textContent).toBe("We’ve told Ada."); expect(last()).toMatchObject({ action: "cancel", reason: "Ill" }); expect(await screen.findByRole("button", { name: "Keep the meeting" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Try again now" })).toBeNull(); cleanup();
    own({ series: true, wants: true }, null); expect(await screen.findByText(/We’ve told Ada that you want to cancel\. You can answer for yourself/)).toBeTruthy(); expect(screen.getByRole("heading", { name: "Not cancelled yet" })).toBeTruthy(); expect(screen.getByRole("button", { name: "Keep the meeting" })).toBeTruthy();
  });
  it("a wish that was passed on says so, and can be taken back or tried again", async () => {
    own({ wants: true }); expect(await screen.findByText(/^You asked to cancel this\. It couldn’t be done from here, so we’ve told Ada/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep the meeting" })).toBeTruthy(); expect(screen.getByRole("button", { name: "Try again now" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Cancel it" })).toBeNull();
  });
  it("cancelled by the other side says so", async () => { own({ state: "cancelled", cancelledBy: "owner", reason: "I’m away" }, null); expect(await screen.findByText(/Ada cancelled it: “I’m away”/)).toBeTruthy(); });
});
it("the preview works without any server", async () => {
  vi.stubEnv("VITE_SUPABASE_URL", ""); render(<BookPage at={{ code: "demo" }} />);
  expect(await screen.findByText("A first chat")).toBeTruthy(); expect(screen.getByText("Preview.")).toBeTruthy(); expect(asked).toEqual([]);
  await act(async () => {});
});
