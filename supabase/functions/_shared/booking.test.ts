// When somebody is free: zones, the clocks going forward and back, whole days, time kept free around, notice, how far
// ahead, full days. And what a guest may send.
import { describe, expect, it } from "vitest";
import { checkGuest, cleanReason, daysOn, eventText, freeTimes, inReach, isCode, isEmail, isToken, joined, noLinks, pageOf, plainName, rangeOf, roomIn, without, type LinkRow, type Span, type When } from "./booking.ts";

const iso = (s: string) => Date.parse(s);
const W: When = { kind: "weekly", zone: "Europe/London", hours: { 1: [[540, 720], [780, 840]], 2: [[540, 600]] }, offers: [], notice: 0, ahead: 365, gap_before: 0, gap_after: 0, day_max: null, until: null };
const NOW = iso("2027-01-01T12:00:00Z");
// Monday 4 January 2027
const MON: Span = { start: iso("2027-01-04T00:00:00Z"), end: iso("2027-01-05T00:00:00Z") };
const at = (w: Partial<When>, length: number, r: Span, busy: [string, string][] = [], more: { now?: number; taken?: string[] } = {}) =>
  freeTimes({ ...W, ...w }, length, r.start, r.end, more.now ?? NOW, { busy: busy.map(([a, b]) => ({ start: iso(a), end: iso(b) })), taken: (more.taken ?? []).map(iso) }).map((t) => new Date(t).toISOString().slice(0, 16).replace("2027-01-04T", ""));

describe("free times", () => {
  it("every week: its days and hours, more than one stretch a day, and nothing that wouldn't fit", () => {
    expect(at({}, 60, MON)).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00", "13:00"]);
    expect(at({}, 180, MON)).toEqual(["09:00"]);
    expect(at({}, 200, MON)).toEqual([]);
    expect(at({}, 15, { ...MON, start: iso("2027-01-04T13:00:00Z") })).toEqual(["13:00", "13:15", "13:30", "13:45"]);
    expect(at({}, 30, { start: iso("2027-01-06T00:00:00Z"), end: iso("2027-01-10T00:00:00Z") })).toEqual([]);
  });
  it("busy is busy, to the minute; what only touches isn't", () => {
    expect(at({}, 60, MON, [["2027-01-04T10:00:00Z", "2027-01-04T10:30:00Z"]])).toEqual(["09:00", "10:30", "11:00", "13:00"]);
    expect(at({}, 60, MON, [["2027-01-04T09:59:00Z", "2027-01-04T10:00:00Z"]])).toEqual(["10:00", "10:30", "11:00", "13:00"]);
    expect(at({}, 60, MON, [["2027-01-03T00:00:00Z", "2027-01-06T00:00:00Z"]])).toEqual([]);
    // (in any order, one inside another)
    expect(at({}, 60, MON, [["2027-01-04T11:00:00Z", "2027-01-04T14:00:00Z"], ["2027-01-04T08:00:00Z", "2027-01-04T10:00:00Z"], ["2027-01-04T08:30:00Z", "2027-01-04T09:00:00Z"]])).toEqual(["10:00"]);
  });
  it("a whole-day event takes the day where its calendar is, and no other", () => {
    expect(at({}, 60, { start: MON.start, end: iso("2027-01-06T00:00:00Z") }, [["2027-01-04T00:00:00Z", "2027-01-05T00:00:00Z"]])).toEqual(["2027-01-05T09:00"]);
  });
  it("time kept free before and after, around what's in the calendar", () => {
    const busy: [string, string][] = [["2027-01-04T10:00:00Z", "2027-01-04T10:30:00Z"]];
    expect(at({ gap_before: 30 }, 30, MON, busy)).toEqual(["09:00", "09:30", "11:00", "11:30", "13:00", "13:30"]);
    expect(at({ gap_after: 30 }, 30, MON, busy)).toEqual(["09:00", "10:30", "11:00", "11:30", "13:00", "13:30"]);
  });
  it("not too soon, not too far ahead, not after the last day, and the day is the owner's", () => {
    expect(at({ notice: 60 }, 60, MON, [], { now: iso("2027-01-04T09:45:00Z") })).toEqual(["11:00", "13:00"]);
    expect(at({ ahead: 2 }, 60, MON)).toEqual([]);
    expect(at({ ahead: 3 }, 180, MON)).toEqual(["09:00"]);
    expect(at({ until: "2027-01-03" }, 60, MON)).toEqual([]);
    expect(at({ until: "2027-01-04" }, 180, MON)).toEqual(["09:00"]);
    // 08:30 on the 4th in Auckland is the evening of the 3rd in London
    expect(at({ zone: "Pacific/Auckland", hours: { 1: [[510, 570]] }, until: "2027-01-04" }, 60, { start: iso("2027-01-03T00:00:00Z"), end: MON.end })).toEqual(["2027-01-03T19:30"]);
  });
  it("a full day is full, and only that day", () => {
    const two = { start: MON.start, end: iso("2027-01-06T00:00:00Z") };
    expect(at({ day_max: 1 }, 60, two, [], { taken: ["2027-01-04T09:00:00Z"] })).toEqual(["2027-01-05T09:00"]);
    expect(at({ day_max: 2 }, 180, two, [], { taken: ["2027-01-04T13:00:00Z"] })).toEqual(["09:00"]);
  });
  it("only what begins in the stretch that was asked for", () => {
    expect(at({}, 30, { start: iso("2027-01-04T10:00:00Z"), end: iso("2027-01-04T11:00:00Z") })).toEqual(["10:00", "10:30"]);
    expect(at({}, 30, { start: iso("2027-01-04T10:10:00Z"), end: iso("2027-01-04T10:11:00Z") })).toEqual([]);
  });
  it("the day the clocks go forward has an hour less, the day they go back one more, and no time twice", () => {
    const night = { 0: [[0, 240]] as [number, number][] };
    // London, 28 March 2027: 00:00 to 04:00 on the clock is three hours
    const spring = at({ hours: night }, 60, { start: iso("2027-03-28T00:00:00Z"), end: iso("2027-03-29T00:00:00Z") });
    expect(spring).toEqual(["2027-03-28T00:00", "2027-03-28T00:30", "2027-03-28T01:00", "2027-03-28T01:30", "2027-03-28T02:00"]);
    // 31 October 2027: five
    const autumn = at({ hours: night }, 60, { start: iso("2027-10-30T23:00:00Z"), end: iso("2027-11-01T00:00:00Z") });
    expect(autumn).toHaveLength(9); expect(new Set(autumn).size).toBe(9);
    // nine o'clock stays nine o'clock in New York
    expect(at({ zone: "America/New_York", hours: { 1: [[540, 600]] } }, 60, { start: iso("2027-03-08T00:00:00Z"), end: iso("2027-03-16T00:00:00Z") })).toEqual(["2027-03-08T14:00", "2027-03-15T13:00"]);
  });
  it("a stretch up to midnight, and one that begins at it", () => {
    expect(at({ hours: { 0: [[1380, 1440]], 1: [[0, 60]] } }, 60, { start: iso("2027-01-03T00:00:00Z"), end: MON.end })).toEqual(["2027-01-03T23:00", "2027-01-03T23:30", "00:00"]);
  });
  it("a time that's offered is offered as well when only that moment is asked about, whatever the length and the hours", () => {
    const round = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [[0, 1440]]])) as When["hours"], month = { start: iso("2027-03-10T00:00:00Z"), end: iso("2027-04-10T00:00:00Z") };
    const offers = [{ start: "2027-03-12T10:00:00Z", end: "2027-03-12T10:30:00Z" }, { start: "2027-03-12T10:30:00Z", end: "2027-03-12T12:00:00Z" }];
    for (const w of [{ hours: round }, { hours: round, zone: "America/New_York" }, { hours: { 5: [[540, 1440]], 6: [[0, 600]] } as When["hours"] }, { kind: "once" as const, offers }]) for (const length of [25, 20, 7, 30, 45, 90]) {
      const all = freeTimes({ ...W, ...w }, length, month.start, month.end, NOW, { busy: [], taken: [] });
      expect(all.length).toBeGreaterThan(0);
      for (const t of all.filter((_, i) => i % 23 === 0 || i < 9)) expect(freeTimes({ ...W, ...w }, length, t, t + 1, NOW, { busy: [], taken: [] }), `${length} ${new Date(t).toISOString()}`).toEqual([t]);
    }
  });
  it("round the clock the last one of a day runs into the next, and the next day begins anew at midnight", () => {
    expect(at({ hours: { 0: [[1380, 1440]], 1: [[0, 60]] } }, 25, { start: iso("2027-01-03T00:00:00Z"), end: MON.end })).toEqual(["2027-01-03T23:00", "2027-01-03T23:25", "2027-01-03T23:50", "00:00", "00:25"]);
  });
  it("once: the times somebody drew, joined where they touch", () => {
    const offers = [{ start: "2027-01-04T10:00:00Z", end: "2027-01-04T10:30:00Z" }, { start: "2027-01-04T10:30:00Z", end: "2027-01-04T11:00:00Z" }, { start: "2027-01-04T15:00:00Z", end: "2027-01-04T15:20:00Z" }];
    expect(at({ kind: "once", offers, hours: W.hours }, 60, MON)).toEqual(["10:00"]);
    expect(at({ kind: "once", offers, hours: {} }, 20, MON)).toEqual(["10:00", "10:20", "10:40", "15:00"]);
  });
});

describe("the days a page can show", () => {
  it("from the first that isn't too soon to the last there is", () => {
    expect(daysOn({ ...W, notice: 24 * 60, ahead: 10 }, NOW)).toEqual({ first: "2027-01-02", last: "2027-01-11" });
    expect(daysOn({ ...W, until: "2027-01-05" }, NOW).last).toBe("2027-01-05");
    const offers = [{ start: "2027-02-04T10:00:00Z", end: "2027-02-04T11:00:00Z" }, { start: "2026-12-04T10:00:00Z", end: "2026-12-04T11:00:00Z" }, { start: "2027-03-01T23:00:00Z", end: "2027-03-02T00:00:00Z" }];
    expect(daysOn({ ...W, kind: "once", offers }, NOW)).toEqual({ first: "2027-02-04", last: "2027-03-01" });
    expect(inReach({ ...W, ahead: 10 }, { start: iso("2027-02-01T00:00:00Z"), end: iso("2027-03-01T00:00:00Z") }, NOW)).toBe(false);
    expect(inReach(W, MON, NOW)).toBe(true);
  });
  it("what's asked for is at most 45 days, and nothing odd", () => {
    const r = rangeOf("2027-01-04T00:00:00Z", "2028-01-04T00:00:00Z", NOW)!;
    expect((r.end - r.start) / 86_400_000).toBe(45);
    expect(rangeOf("2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z", NOW)).toBeNull();
    for (const [a, b] of [["x", "y"], [null, null], ["2027-01-05", "2027-01-04"], [1, 2]]) expect(rangeOf(a, b, NOW)).toBeNull();
  });
  it("a stranger is told nothing but what's free: no hours, calendars, or how it's set up", () => {
    const l = { ...W, id: "1", user_id: "u", code: "c", title: "Hello", note: "", lengths: [30], busy: [{ connection: "c", calendar: "x" }], connection_id: "c", calendar_id: "x", place_kind: "none", place: "", question: "", question_must: false, one_use: false, trouble: null, state: "ok", owner: { name: "Ada", photo: null } } as LinkRow;
    expect(Object.keys(pageOf(l, NOW)).sort()).toEqual(["first", "last", "lengths", "note", "owner", "place", "placeKind", "question", "questionMust", "title", "zone"]);
  });
});

it("stretches: joined, and one cut out of another", () => {
  expect(joined([{ start: 5, end: 9 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 6, end: 7 }, { start: 8, end: 8 }])).toEqual([{ start: 1, end: 4 }, { start: 5, end: 9 }]);
  expect(without([{ start: 0, end: 10 }, { start: 20, end: 30 }], { start: 4, end: 6 })).toEqual([{ start: 0, end: 4 }, { start: 6, end: 10 }, { start: 20, end: 30 }]);
  expect(without([{ start: 4, end: 6 }], { start: 4, end: 6 })).toEqual([]);
});

describe("what a guest sends", () => {
  const L = { question: "", question_must: false, zone: "Europe/London" };
  const ok = { name: " Gus  Lee ", email: "gus@people.example", note: "Hi\r\nthere", zone: "Europe/Paris" };
  it("is tidied", () => {
    expect(checkGuest({ ...ok, name: "Gus\nBcc: x", answer: "not asked", zone: "Mars/Base" }, L)).toEqual({ ok: true, guest: { name: "Gus Bcc: x", email: "gus@people.example", note: "Hi\nthere", answer: "", zone: "Europe/London" } });
  });
  it("what's too long is cut between characters, and never through an emoji", () => {
    const whole = (s: string) => !/\p{Cs}/u.test(s);
    // (80 signs as typed; the space that keeps "J.Smith" from being an address makes it one more)
    const name = `J.Smith ${"x".repeat(70)}😀`, g = checkGuest({ name, email: "gus@people.example" }, { question: "", question_must: false, zone: "UTC" }); expect(name).toHaveLength(80); expect(g.ok).toBe(true);
    expect(plainName(name)).toBe(`J. Smith ${"x".repeat(70)}`); expect(whole(eventText({ title: "Hello", note: "", question: "" }, { name, email: "", note: "", answer: "", zone: "" }, "x").title)).toBe(true);
    const family = "👨‍👩‍👧"; expect(cleanReason("x".repeat(498) + family)).toBe("x".repeat(498)); expect(cleanReason("x".repeat(492) + family)).toBe("x".repeat(492) + family); expect(cleanReason("x".repeat(499) + "😀")).toBe("x".repeat(499));
  });
  it("is refused field by field", () => {
    const no = (x: object, l: object = {}) => { const r = checkGuest({ ...ok, ...x }, { ...L, ...l }); return r.ok ? [] : Object.keys(r.errors); };
    expect(no({ name: " ", email: "" })).toEqual(["name", "email"]);
    for (const name of ["x".repeat(81), "Win at www.prizes.example", "Ada http://x.y", "prizes.com/now", "<b>Ada</b>"]) expect(no({ name }), name).toEqual(["name"]);
    for (const name of ["J. Smith", "Anne-Marie O’Neil", "李小龙", "J.R. Hartley"]) expect(no({ name }), name).toEqual([]);
    for (const email of ["ada", "ada@", "@x.example", "a b@x.example", "a@x", "a@x..y", "a@x.example,b@x.example", "a@x.example\nBcc: b@x.example", "<a@x.example>", `${"a".repeat(65)}@x.example`]) expect(no({ email }), email).toEqual(["email"]);
    for (const email of ["a+b@x.example", "o'neil@sub.x.example"]) expect(isEmail(email), email).toBe(true);
    expect(no({ note: "x".repeat(1001) })).toEqual(["note"]);
    expect(no({}, { question: "Your company?", question_must: true })).toEqual(["answer"]);
    expect(no({ name: 5, email: {}, note: [] })).toEqual(["name", "email"]);
  });
  it("its links stay out of the invitation, which goes to an address nobody has checked", () => {
    expect(noLinks("see https://x.example/a?b and www.y.example, also z.com/p.")).toBe("see (link) and (link) also (link)");
    const t = eventText({ title: "Hello", note: "See you.", question: "Which shop?" }, { name: "Gus", email: "g@x.example", note: "Look: http://bad.example <b>now</b>", answer: "The one in Leeds", zone: "UTC" }, "https://www.kanbo.co.uk/booking/abc");
    expect(t.title).toBe("Hello: Gus");
    expect(t.description).toBe("See you.\n\nFrom Gus:\nLook: (link) bnow/b\n\nWhich shop?\nThe one in Leeds\n\nNeed another time, or can’t make it?\nhttps://www.kanbo.co.uk/booking/abc");
  });
  it("an address is one whatever it ends in and however its dots are written; words, hours and shortened names aren't", () => {
    for (const x of ["evil.tech/win", "evil.page", "evil.store/a", "evil.in", "evil.es", "EVIL.LIVE", "evil.co", "login.evil.support/a", "evil\u3002com", "evil\uff0etech", "ev\u200bil.te\u200bch", "pay@evil.tech", "(evil.tech)", "10.0.0.1/x", "évil.tech", "evil.xn--p1ai", "evil.Page/x", "hxxp://evil", "evil.tech:8080"]) expect(noLinks(`go to ${x} now`), x).toBe("go to (link) now");
    for (const x of ["at 10.30", "9.30/10.30", "3.5 hours", "e.g. Leeds", "the U.S.A. one", "and/or", "J.R. Hartley", "he/him", "Ph.D", "你好。我想谈谈", "p.m./a.m."]) expect(noLinks(x), x).toBe(x);
    // (a full stop without its space is put right: then no mail program makes a link of it either)
    expect(noLinks("Thanks.See you")).toBe("Thanks. See you"); expect(noLinks("evil.Page")).toBe("evil. Page");
    const t0 = performance.now(); for (const c of ["a.", "a", ".", "@", "a/", "1."]) noLinks(c.repeat(1000 / c.length)); expect(performance.now() - t0).toBeLessThan(500);
  });
  it("nor by the signs Google reads in an event's notes, however often they're wrapped", () => {
    for (const x of ["evil&#46;tech/win", "evil&#x2E;tech/win", "evil&#0046tech/win", "evil&amp;#46;tech/win", "evil&amp;amp;#46;tech/win", "ev&#8203;il.tech/win"]) expect(noLinks(`go to ${x} now`), x).toBe("go to (link) now");
    for (const x of ["evil&period;tech", "&lt;a href&equals;x&gt;", "evil&amp;period;tech"]) { expect(noLinks(x), x).not.toMatch(/&(?:#|[a-z0-9]+;)/i); expect(plainName(x), x).not.toMatch(/&(?:#|[a-z0-9]+;)/i); }
    for (const x of ["Lee & Sons", "Q&A", "R&D; then lunch", "AT&T"]) expect(noLinks(x).replace("& ", "&"), x).toBe(x.replace("& ", "&"));
    expect(plainName("evil&#46;com")).toBe("evil. com"); expect(plainName("Gus Lee")).toBe("Gus Lee");
  });
  it("a name may have dots, and she/her; in the title it can't be a link", () => {
    const name = (n: string) => { const r = checkGuest({ ...ok, name: n }, L); return r.ok ? r.guest.name : Object.keys(r.errors).join(); };
    for (const n of ["Anna M.de Vries", "J.Co", "Node.io", "Ada (she/her)", "St.John", "Ph.D. Lee"]) expect(name(n)).toBe(n);
    for (const n of ["Claim it at evil.live/win", "pay@evil.tech", "www.evil.live"]) expect(name(n), n).toBe("name");
    const title = (n: string) => eventText({ title: "Hello", note: "", question: "" }, { name: n, email: "", note: "", answer: "", zone: "UTC" }, "x").title;
    expect([title("evil.live"), title("Anna M.de Vries")]).toEqual(["Hello: evil. live", "Hello: Anna M. de Vries"]);
  });
  it("letters nobody can see make no name, and none that turn the text round get through", () => {
    const name = (n: string) => { const r = checkGuest({ ...ok, name: n }, L); return r.ok ? r.guest.name : Object.keys(r.errors).join(); };
    for (const n of ["\u200b\u200b", "\u2800", "\u3164", "\u200d", "\u202e", "\u00ad \ufeff", "\ud800"]) expect(name(n), JSON.stringify(n)).toBe("name");
    expect([name("Gus\u202e eeL"), name("G\u200bus"), name("Gus \ud800")]).toEqual(["Gus eeL", "Gus", "Gus"]);
    // (some scripts need the joiner)
    expect(name("علی\u200cرضا")).toBe("علی\u200cرضا");
    const r = checkGuest({ ...ok, note: "\u202eabc 👩\u200d💻 \ud800", email: "g\u200bus@people.example" }, L);
    expect(r.ok && [r.guest.note, r.guest.email]).toEqual(["abc 👩\u200d💻", "gus@people.example"]);
  });
  it("its addresses", () => {
    expect([isToken("a".repeat(32)), isToken("a".repeat(31)), isToken("A".repeat(32)), isToken(null)]).toEqual([true, false, false, false]);
    expect([isCode("ada-hello"), isCode("ab"), isCode("a/b"), isCode("x".repeat(41))]).toEqual([true, false, false, false]);
    expect(cleanReason("x".repeat(600))).toHaveLength(500);
  });
});
it("how many fit in a week of a link, which is what one network's share is taken of", () => {
  const week = [Date.parse("2027-01-04T00:00:00Z"), Date.parse("2027-01-11T00:00:00Z")] as const, l = { kind: "weekly", zone: "Europe/London", hours: { 1: [[540, 720]], 3: [[540, 600]] }, offers: [], day_max: null } as unknown as When;
  expect([roomIn(l, 30, ...week), roomIn(l, 60, ...week), roomIn({ ...l, day_max: 1 }, 30, ...week)]).toEqual([8, 4, 2]);
});
