import { afterEach, describe, expect, it, vi } from "vitest";
import { book, bookUrl, cityOf, keepKey, keptKey, zoneChoices, newKey, patience, calendarFile, googleCalendarUrl, hoursOf, lengthWords, loadBooked, loadTimes, type Booked } from "./booking";
import { applyPublicTheme, bookingFromPath } from "./publicPage";

const B: Booked = { title: "Hello; again, all", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T10:30:00.000Z", state: "booked", cancelledBy: null, name: "Gus", placeKind: "place", place: "1 High Street, Leeds", join: "", owner: { name: "Ada", photo: null } };
const S = { start: Date.parse("2027-01-04T00:00:00Z"), end: Date.parse("2027-02-01T00:00:00Z") };
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("a booking link's address", () => {
  it("is read from the path, and from nothing else", () => {
    expect(bookingFromPath("/book/Ada-Hello/")).toEqual({ code: "ada-hello" });
    expect(bookingFromPath("/booking/abc123")).toEqual({ token: "abc123" });
    for (const p of ["/book", "/book/", "/booking/", "/book/a/b", "/books/a", "/book/a%2Fb", "/xbook/a", ""]) expect(bookingFromPath(p), p).toBeNull();
    expect(typeof applyPublicTheme).toBe("function");
    expect(bookUrl("ada")).toMatch(/\/book\/ada$/);
  });
});

describe("in words", () => {
  it("a time and a length", () => {
    expect(hoursOf(Date.parse(B.start), Date.parse(B.end), "Europe/Paris")).toBe("11:00 to 11:30");
    expect(hoursOf(Date.parse(B.start), Date.parse(B.end), "America/New_York", true)).toBe("5 AM to 5:30 AM");
    expect([15, 60, 90, 120, 61].map(lengthWords)).toEqual(["15 minutes", "1 hour", "1 hour 30 minutes", "2 hours", "1 hour 1 minute"]);
  });
  it("a zone by its city; only UTC and its other names are UTC", () => {
    expect(["Europe/London", "America/New_York", "UTC", "GMT", "Etc/UTC", "Etc/GMT", "Etc/GMT+5", "Etc/GMT-10"].map(cityOf)).toEqual(["London", "New York", "UTC", "UTC", "UTC", "UTC", "UTC−5", "UTC+10"]);
    expect(zoneChoices(false, "Etc/GMT+5").find((z) => z.id === "Etc/GMT+5")?.label).toMatch(/^UTC−5 \(/);
  });
  it("a file any calendar reads: its own marks kept apart, no line too long", () => {
    const f = calendarFile({ ...B, place: "é".repeat(60) + ", x" }, "https://www.kanbo.co.uk/booking/" + "t".repeat(32));
    expect(f).toContain("DTSTART:20270104T100000Z\r\n"); expect(f).toContain("SUMMARY:Hello\\; again\\, all with Ada\r\n");
    for (const l of f.split("\r\n")) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(f.replace(/\r\n /g, "")).toContain(`LOCATION:${"é".repeat(60)}\\, x\r\n`);
    expect(new URL(googleCalendarUrl(B, "https://x.example")).searchParams.get("dates")).toBe("20270104T100000Z/20270104T103000Z");
  });
});

describe("asking the server", () => {
  it("a key of one's own, that nobody guesses", () => { const all = Array.from({ length: 200 }, newKey); expect(new Set(all).size).toBe(200); for (const k of all) expect(k).toMatch(/^[a-z0-9]{32}$/); });
  const answer = (status: number, body: unknown) => { const f = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify(body), { status })); vi.stubGlobal("fetch", f); vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); return f; };
  it("a link's code goes in the address; a guest's own goes in the body, never in an address anybody logs", async () => {
    const f = answer(200, { page: {}, times: [], length: 30 });
    expect(await loadTimes("ada", S, 30)).toMatchObject({ ok: true, times: [] });
    expect(f.mock.calls[0][0]).toContain("/functions/v1/book?code=ada&from=2027-01-04T00%3A00%3A00.000Z");
    await loadBooked("secret", S);
    expect(f.mock.calls[1][0]).toBe("https://x.supabase.co/functions/v1/book");
    expect(JSON.parse(String(f.mock.calls[1][1]?.body))).toMatchObject({ action: "see", token: "secret" });
    expect(f.mock.calls[1][1]).toMatchObject({ credentials: "omit" });
  });
  it("the key of a booking without an answer is kept in this tab, by link, and never for the preview", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); const k = newKey(); keepKey("ada", k); keepKey("demo", k); expect([keptKey("ada"), keptKey("ben"), keptKey("demo")]).toEqual([k, null, null]); keepKey("ada", null); expect(keptKey("ada")).toBeNull();
  });
  it("says what the server said, and something of its own when it said nothing", async () => {
    Object.assign(patience, { pause: 1, slow: 20, quick: 10 });
    const g = { name: "x", email: "x", note: "", answer: "", website: "" };
    answer(400, { reason: "invalid", error: "Look again.", fields: { email: "No." } }); expect(await book("ada", B.start, 30, "UTC", g)).toEqual({ ok: false, reason: "invalid", message: "Look again.", fields: { email: "No." } });
    answer(503, { reason: "unavailable" }); expect(await book("ada", B.start, 30, "UTC", g)).toMatchObject({ reason: "unavailable", message: "We couldn’t reach the calendar just now. Try again in a minute." });
    answer(502, "<html>"); expect(await book("ada", B.start, 30, "UTC", g)).toMatchObject({ reason: "unavailable", message: expect.stringContaining("can’t say whether that went through") });
    answer(409, { reason: "toString" }); expect(await book("ada", B.start, 30, "UTC", g)).toMatchObject({ reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("x"); })); expect(await loadTimes("ada", S)).toMatchObject({ reason: "unavailable" });
  });
});
