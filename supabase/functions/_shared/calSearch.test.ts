// @vitest-environment node
/* Which events are an answer to somebody's words, and how many of them (calSearch.ts). */
import { describe, expect, it } from "vitest";
import { fewRepeats, isOver, nearest } from "./calFew";
import { askOf, EACH, findIn, GRAPH_FIND, saysIt, stretches } from "./calSearch";

const NOW = Date.parse("2027-01-05T12:00:00Z"), DAY = 86_400_000;
const on = (days: number, title = "Team lunch", series?: string) => ({ id: `${title}|${days}`, title, start: new Date(NOW + days * DAY).toISOString(), end: new Date(NOW + days * DAY + 3_600_000).toISOString(), ...(series ? { series } : {}) });
const days = (l: { start: string }[]) => l.map((e) => Math.round((Date.parse(e.start) - NOW) / DAY));

describe("what's asked", () => {
  it("two letters to eighty, without the spaces round them", () => {
    expect(askOf({ q: "  team\n  lunch " }, NOW)?.q).toBe("team lunch");
    for (const q of ["", " a ", "x".repeat(81), 12, null, undefined, { q: "lunch" }]) expect(askOf({ q }, NOW)).toBeNull();
    expect(askOf({ q: "x".repeat(80) }, NOW)).not.toBeNull();
  });
  it("somebody's own date, when it can be one", () => {
    expect(askOf({ q: "lunch", today: "2027-01-05" }, NOW)?.today).toBe("2027-01-05"); expect(askOf({ q: "lunch", today: "2027-01-06" }, NOW)?.today).toBe("2027-01-06");
    for (const today of [undefined, "", 5, "2027-01-03", "2027-01-08", "2027-1-5", "2027-02-31", "today"]) expect(askOf({ q: "lunch", today }, NOW)?.today).toBeUndefined();
  });
  it("thirteen months either way, when nothing is said, when more is asked, and when it makes no sense", () => {
    const all = { from: Date.parse("2025-12-05T12:00:00Z"), to: Date.parse("2028-02-05T12:00:00Z") };
    for (const b of [{}, { from: "1999-01-01", to: "2050-01-01" }, { from: "soon", to: 12 }, { from: "2027-03-01", to: "2027-02-01" }]) expect(askOf({ q: "lunch", ...b }, NOW)).toMatchObject(all);
    expect(askOf({ q: "lunch", from: "2027-01-01T00:00:00Z", to: "2027-02-01T00:00:00Z" }, NOW)).toMatchObject({ from: Date.parse("2027-01-01"), to: Date.parse("2027-02-01") });
  });
});

describe("the words in one of Outlook's events", () => {
  const e = { subject: "Café plans", location: { displayName: "Studio 3" }, bodyPreview: "Bring the samples", organizer: { emailAddress: { name: "Ada Moss", address: "ada@people.example" } }, attendees: [{ emailAddress: { name: "Zoë Hart", address: "zoe@people.example" } }] };
  it("every word, wherever it stands: the title, the place, the notes, who's in it", () => {
    for (const q of ["cafe", "CAFÉ PLANS", "plans studio", "samples", "ada", "zoe hart", "zoe@people.example", "\"cafe plans\""]) expect(saysIt(e, q), q).toBe(true);
    for (const q of ["lunch", "cafe lunch"]) expect(saysIt(e, q), q).toBe(false);
    expect(saysIt({}, "lunch")).toBe(false); expect(saysIt({ attendees: [null] }, "lunch")).toBe(false);
  });
  it("the whole of the notes isn't asked for, a year of them", () => { expect(GRAPH_FIND.split(",")).toContain("bodyPreview"); expect(GRAPH_FIND.split(",")).not.toContain("body"); });
});

describe("how many", () => {
  it("of a repeating event the last that has been and the next two; one with a name of its own besides", () => {
    const weekly = [-21, -14, -7, 1, 8, 15, 22].map((d) => on(d, "Stand-up", "s1"));
    expect(days(fewRepeats([...weekly, on(3, "Lunch"), on(29, "Stand-up at the lake", "s1")], NOW))).toEqual([-7, 1, 8, 3, 29]);
  });
  it("one that's on now isn't over", () => { expect(days(fewRepeats([on(-7, "A", "s"), on(-0.01, "A", "s"), on(7, "A", "s"), on(14, "A", "s")], NOW))).toEqual([-7, -0, 7]); });
  it("a whole day is over by its date: today's where that's known, else once it's over everywhere", () => {
    const e = { id: "a", title: "Inventory", start: "2027-01-05", end: "2027-01-06", allDay: true }, at = (iso: string) => Date.parse(iso);
    expect(isOver(e, at("2027-01-06T04:00:00Z"), "2027-01-05")).toBe(false); expect(isOver(e, at("2027-01-05T13:00:00Z"), "2027-01-06")).toBe(true); expect(isOver({ ...e, end: "2027-01-05" }, NOW, "2027-01-05")).toBe(false);
    expect(isOver(e, at("2027-01-06T11:59:00Z"))).toBe(false); expect(isOver(e, at("2027-01-06T12:00:00Z"))).toBe(true); expect(isOver({ ...e, end: "2027-01-06T00:00:00.0000000Z" }, at("2027-01-06T11:59:00Z"))).toBe(false);
  });
  it("the nearest, in order of time, and that there were more", () => {
    expect(nearest([on(1), on(40), on(-2), on(-300)], 2, NOW)).toMatchObject({ more: true, list: [on(-2), on(1)] });
    expect(nearest([on(1), on(-2)], 2, NOW)).toMatchObject({ more: false, list: [on(-2), on(1)] });
  });
});

describe("one calendar", () => {
  const ask = askOf({ q: "lunch" }, NOW)!;
  it("the nearest stretches first, and the whole span between them", () => {
    const s = stretches(ask).sort((a, b) => a[0] - b[0]);
    expect([s[0][0], s[s.length - 1][1]]).toEqual([ask.from, ask.to]); for (let i = 1; i < s.length; i++) expect(s[i][0]).toBe(s[i - 1][1]);
    expect(stretches(ask)[0][1]).toBe(NOW); expect(stretches(ask)).toHaveLength(3); expect(Math.round((NOW - stretches(ask)[0][0]) / DAY)).toBe(92);
    expect(stretches(askOf({ q: "lunch", from: "2027-02-01", to: "2027-03-01" }, NOW)!)).toHaveLength(1);
  });
  it("no more than twenty-five, and what's on now only once", async () => {
    const got = await findIn(ask, async () => ({ events: [on(-0.01), ...Array.from({ length: 30 }, (_, i) => on(i + 1))], cut: false }));
    expect(got.events).toHaveLength(EACH); expect(new Set(got.events.map((e) => e.id)).size).toBe(EACH); expect(got).toMatchObject({ more: true, cut: false });
  });
  it("what was read stays when the next stretch can't be had; without the first there's nothing", async () => {
    let n = 0; const got = await findIn(ask, async () => { if (n++) throw new Error("no"); return { events: [on(-2)], cut: false }; });
    expect(got).toMatchObject({ cut: true, more: true }); expect(days(got.events)).toEqual([-2]);
    await expect(findIn(ask, async () => { throw new Error("no"); })).rejects.toThrow("no");
  });
});
