import { describe, expect, it } from "vitest";
import type { Cal } from "../../../lib/cal/types";
import { asText, codeFrom, daysWords, fresh, lineOf, offersOf, spotsOf, standing, whenOf, withBusy, withHome, wrongWith, type Booking, type Link } from "./links";

const Z = "Europe/London", NOW = Date.parse("2027-01-04T12:00:00Z");
const cal = (id: string, connectionId = "a"): Cal => ({ key: `${connectionId}|${id}`, connectionId, calendarId: id, name: id, color: "#123456", provider: "google", accountEmail: "ada@people.example", primary: id === "primary", canWrite: true });
const CALS = [cal("primary"), cal("team"), cal("primary", "b")];
const link = (more: Partial<Link> = {}): Link => ({ ...fresh("weekly", Z, CALS, CALS[0]), id: "l", code: "ada", trouble: null, created_at: "", ...more });
const OFFERS = offersOf([{ day: "2027-01-05", minute: 840, length: 60 }, { day: "2027-01-05", minute: 600, length: 60 }, { day: "2027-01-06", minute: 540, length: 30 }], Z);

describe("a booking link", () => {
  it("begins with what most people want, and every calendar counting as busy", () => {
    const w = fresh("weekly", Z, CALS, CALS[1]), o = fresh("once", Z, CALS, undefined);
    expect(wrongWith(w, NOW)).toBeNull(); expect(w.busy).toHaveLength(3); expect(w).toMatchObject({ connection_id: "a", calendar_id: "team", one_use: false });
    expect(o).toMatchObject({ one_use: true, notice: 0, hours: {} }); expect(wrongWith(o, NOW)?.at).toBe("times"); expect(wrongWith({ ...o, offers: OFFERS }, NOW)?.at).toBe("home");
  });
  it("the calendar it goes in always counts as busy", () => {
    const d = withBusy(withBusy(link(), CALS[1], false), CALS[2], false);
    expect(d.busy).toEqual([{ connection: "a", calendar: "primary" }]);
    expect(withHome(d, CALS[2]).busy).toHaveLength(2); expect(withBusy(d, CALS[0], true).busy).toHaveLength(1);
  });
  it("says the first thing that stands in the way", () => {
    const at = (m: Partial<Link>) => wrongWith(link(m), NOW)?.at ?? null;
    expect([at({ title: " " }), at({ lengths: [] }), at({ hours: { 1: [] } }), at({ hours: { 1: [[600, 540]] } }), at({ hours: { 1: [[540, 550]] } }), at({ place_kind: "place" }), at({ code: "a b" }), at({ code: "ab" }), at({ connection_id: null }), at({ until: "2027-01-03" }), at({ until: "2027-01-04" })])
      .toEqual(["title", "lengths", "hours", "hours", "hours", "place", "code", "code", "home", "until", null]);
    expect(at({ kind: "once", offers: OFFERS, lengths: [90] })).toBe("times"); expect(at({ kind: "once", offers: [{ start: "2027-01-03T10:00:00Z", end: "2027-01-03T11:00:00Z" }] })).toBe("times");
  });
  it("drawn times go there and back, in order, without what's over", () => {
    expect(OFFERS.map((o) => o.start)).toEqual(["2027-01-05T10:00:00.000Z", "2027-01-05T14:00:00.000Z", "2027-01-06T09:00:00.000Z"]);
    expect(spotsOf([...OFFERS, { start: "2027-01-01T10:00:00Z", end: "2027-01-01T11:00:00Z" }], Z, NOW)).toHaveLength(3);
    expect(spotsOf(OFFERS, "Europe/Paris", NOW)[0]).toEqual({ day: "2027-01-05", minute: 660, length: 60 });
  });
  it("an address from what's typed", () => { expect([codeFrom("Ada’s Café chat!"), codeFrom("  x"), codeFrom("a--b-")]).toEqual(["adas-cafe-chat-", "x", "a-b-"]); });
});

describe("in words", () => {
  it("its days", () => {
    const h = (...d: number[]) => daysWords(Object.fromEntries(d.map((x) => [x, [[540, 600]]])) as Link["hours"]);
    expect([h(1, 2, 3, 4, 5), h(2, 4), h(0, 6), h(1), h(0, 1, 2, 3, 4, 5, 6), h(1, 3, 5)]).toEqual(["Mon to Fri", "Tue and Thu", "Sat and Sun", "Mon", "every day", "Mon, Wed and Fri"]);
  });
  it("whether it takes bookings, and why not", () => {
    const b = { link_id: "l", state: "booked" } as Booking, s = (m: Partial<Link>, bs: Booking[] = []) => standing(link(m), bs, NOW);
    expect([s({}), s({ is_on: false }), s({ trouble: "calendar" }), s({ connection_id: null }), s({ one_use: true }, [b]), s({ one_use: true }, [{ ...b, state: "cancelled" }]), s({ until: "2027-01-03" }), s({ kind: "once", offers: OFFERS }), s({ kind: "once", offers: [] })])
      .toEqual(["on", "off", "trouble", "trouble", "used", "on", "over", "on", "over"]);
    // (a refused event: for an hour)
    for (const trouble of ["writing", "call"] as const) expect([s({ trouble, trouble_at: new Date(NOW - 3_500_000).toISOString() }), s({ trouble, trouble_at: new Date(NOW - 3_700_000).toISOString() }), s({ trouble })]).toEqual(["trouble", "on", "on"]);
    expect(s({ trouble: "gone", trouble_at: new Date(NOW - 3_700_000).toISOString() })).toBe("trouble");
    expect([lineOf(link(), "on"), lineOf(link({ kind: "once", offers: OFFERS, lengths: [30, 60] }), "off")]).toEqual(["Mon to Fri · 30 min", "Off · 3 times · 2 lengths"]);
  });
  it("as text for a message: the days and times, without what's gone or taken, and the link", () => {
    const t = asText(link({ kind: "once", offers: OFFERS }), false, NOW, [{ state: "booked", starts_at: "2027-01-05T14:30:00Z", ends_at: "2027-01-05T15:00:00Z" }]);
    expect(t).toMatch(/^Would any of these suit you, for 30 minutes\? \(London time\)\n\nTue 5 Jan: 10:00 to 11:00\nWed 6 Jan: 09:00 to 09:30\n\nChoose one here: https?:\/\/\S+\/book\/ada$/);
    expect(asText(link({ lengths: [15, 30, 60] }), false, NOW)).toMatch(/\(15 minutes, 30 minutes or 1 hour\)\.\nhttp/);
    expect([whenOf("2027-01-04T15:00:00Z", Z, "2027-01-04", false), whenOf("2027-01-05T15:00:00Z", Z, "2027-01-04", true), whenOf("2027-01-09T15:00:00Z", Z, "2027-01-04", false)]).toEqual(["Today, 15:00", "Tomorrow, 3 PM", "Sat 9 Jan, 15:00"]);
  });
});
