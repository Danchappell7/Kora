// @vitest-environment node
/* Finding one event of Kanbo's own again: what Google and Outlook answer, as their public references say, for one that's there, that was put
   in another calendar, that was deleted, and that was asked for when no answer came. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "./calAccounts.ts";
import { refused } from "./calEvent.ts";
import { findNew, lookUp } from "./calFind.ts";
import { idIn } from "./calGraph.ts";
import { busyTimes, createEvent, removeEvent, WriteError } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";

type Call = { method: string; path: string; q: Record<string, string>; prefer: string; body: Raw };
const G: Account = { connectionId: "c1", userId: "u1", provider: "google", email: "ada@people.example", token: "t", writes: true };
const M: Account = { ...G, connectionId: "c2", provider: "microsoft", lasting: true };
let calls: Call[], answer: (c: Call) => Raw | number | "lost";
const how = { fetch: (async (url: string | URL, init: RequestInit = {}) => {
  const u = new URL(String(url)), c: Call = { method: init.method ?? "GET", path: decodeURIComponent(u.pathname), q: Object.fromEntries(u.searchParams), prefer: (init.headers as Record<string, string>).Prefer ?? "", body: init.body ? JSON.parse(String(init.body)) : {} };
  calls.push(c); const r = answer(c);
  if (r === "lost") throw new TypeError("network");
  return typeof r === "number" ? (r === 204 ? new Response(null, { status: 204 }) : Response.json({ error: { code: "x", message: "x" } }, { status: r })) : Response.json(r);
}) as typeof fetch };
const why = async (p: Promise<unknown>) => { try { await p; return "fine"; } catch (e) { return `${(e as WriteError).reason}${(e as WriteError).silent ? ", silent" : ""}`; } };
// (a request that forgot its pretend answer goes nowhere)
vi.stubGlobal("fetch", () => { throw new Error("a real request"); });
beforeEach(() => { calls = []; });

describe("in Google", () => {
  const whole = { id: "ev", status: "confirmed", summary: "Hello", start: { dateTime: "2027-07-05T08:00:00Z" }, end: { dateTime: "2027-07-05T08:30:00Z" } };
  /** what each calendar has; the list has them all */
  const has = (by: Record<string, Raw | number>) => { answer = (c) => (c.path.endsWith("/calendarList") ? { items: [{ id: "ada@people.example", primary: true }, ...Object.keys(by).filter((k) => k !== "primary").map((id) => ({ id }))] } : by[/calendars\/([^/]+)\/events/.exec(c.path)![1]] ?? 404); };
  const at = (calendar: string) => ({ calendar, at: { ref: "ev", start: "2027-07-05T08:00:00Z" } });
  it("where it was, and no more is asked", async () => { has({ work: whole }); expect(await lookUp(G, "ev", ["work", "home"], how)).toMatchObject(at("work")); expect(calls).toHaveLength(1); });
  it("put in another calendar: the cancelled one it leaves behind isn't a deletion, also when Kanbo never heard of the other", async () => {
    has({ work: { id: "ev", status: "cancelled" }, home: whole }); expect(await lookUp(G, "ev", ["work", "home"], how)).toMatchObject(at("home")); expect(await lookUp(G, "ev", ["work"], how)).toMatchObject(at("home"));
    has({ work: { ...whole, status: "cancelled" }, team: whole }); expect(await lookUp(G, "ev", ["work"], how)).toMatchObject(at("team"));
  });
  it("deleted only when Google says so; not found, or only its id left, says nothing", async () => {
    has({ work: { ...whole, status: "cancelled" }, home: 404 }); expect(await lookUp(G, "ev", ["work"], how)).toBe("deleted");
    has({ work: { id: "ev", status: "cancelled" } }); expect(await lookUp(G, "ev", ["work"], how)).toBe("unseen");
    has({ work: 404 }); expect(await lookUp(G, "ev", ["work"], how)).toBe("unseen"); has({ work: 410 }); expect(await lookUp(G, "ev", ["work"], how)).toBe("unseen");
  });
  it("and when one of them doesn't answer, nothing is said at all", async () => {
    has({ work: { ...whole, status: "cancelled" }, home: 503 }); expect(await why(lookUp(G, "ev", ["work"], how))).toBe("unavailable");
    const to = answer; answer = (c) => (c.path.endsWith("/calendarList") ? 403 : to(c)); expect(await why(lookUp(G, "ev", ["work"], how))).toBe("no");
  });
  it("a calendar that refuses to show what's in it hasn't got it; the one it was in last, refusing, says nothing", async () => {
    has({ work: { ...whole, status: "cancelled" }, family: 403 }); expect(await lookUp(G, "ev", ["work", "family"], how)).toBe("deleted"); expect(await lookUp(G, "ev", ["work"], how)).toBe("deleted");
    has({ work: 404, family: 403, team: whole }); expect(await lookUp(G, "ev", ["work", "family"], how)).toMatchObject(at("team"));
    has({ work: 403, team: whole }); expect(await why(lookUp(G, "ev", ["work", "team"], how))).toBe("no");
    for (const s of [401, 429, 503]) { has({ work: { ...whole, status: "cancelled" }, family: s }); expect(await why(lookUp(G, "ev", ["work", "family"], how)), String(s)).not.toBe("fine"); }
  });
  it("one that's to be taken away and isn't there is said to be gone, where that's asked for; else it's as good as done", async () => {
    for (const [a, s] of [[G, 404], [G, 410], [M, 404]] as const) { answer = () => s; expect(await why(removeEvent(a, "work", "ev", { ...how, tell: true }))).toBe("fine"); expect(await why(removeEvent(a, "work", "ev", { ...how, tell: true, there: true }))).toBe("gone"); }
  });
  it("one that was asked for, by the id it was given", async () => {
    has({ work: whole }); expect(await findNew(G, "work", "ev", 0, how)).toMatchObject({ ref: "ev" }); expect(calls[0].path).toBe("/calendar/v3/calendars/work/events/ev");
    has({ work: { id: "ev", status: "cancelled" } }); expect(await findNew(G, "work", "ev", 0, how)).toBeNull(); has({}); expect(await findNew(G, "work", "ev", 0, how)).toBeNull();
    answer = () => 500; expect(await why(findNew(G, "work", "ev", 0, how))).toBe("unavailable"); answer = () => "lost"; expect(await why(findNew(G, "work", "ev", 0, how))).toBe("unavailable, silent");
  });
});

describe("in Outlook", () => {
  const e = { id: "AAk=", subject: "Hello", start: { dateTime: "2027-07-05T08:00:00", timeZone: "UTC" }, end: { dateTime: "2027-07-05T08:30:00", timeZone: "UTC" } };
  /** the event, found by its id from the mailbox; the calendars it's in */
  const has = (ev: Raw | number, ...cals: string[]) => { answer = (c) => {
    const cal = /\/calendars\/([^/]+)/.exec(c.path)?.[1] ?? "primary";
    if (c.path.endsWith("/calendarView")) return { value: cals.includes(cal) ? [{ id: e.id }] : [{ id: "AAK=" }] };
    if (c.path.endsWith("/me/calendars")) return { value: [{ id: "main", isDefaultCalendar: true }, { id: "home" }, { id: "team" }] };
    return /\/events\//.test(c.path) ? ev : { id: cal };
  }; };
  it("every request asks for ids that last, with whatever else it prefers", async () => {
    has(e, "primary"); await lookUp(M, "AAk=", ["primary"], how); expect(calls.every((c) => /IdType="ImmutableId"$/.test(c.prefer))).toBe(true); expect(calls[0].prefer).toBe('outlook.timezone="UTC", IdType="ImmutableId"');
    calls = []; await createEvent(M, "primary", { title: "Hello", when: { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "UTC" } }, { ...how, tell: true, key: "k" }).catch(() => {}); answer = (c) => (c.method === "DELETE" ? 204 : e); await removeEvent(M, "primary", "AAk=", { ...how, tell: false });
    expect(calls.map((c) => c.method)).toContain("DELETE"); expect(calls.filter((c) => !c.prefer.includes("ImmutableId"))).toEqual([]);
    calls = []; await lookUp({ ...M, lasting: undefined }, "AAk=", ["primary"], how); expect(calls.some((c) => c.prefer.includes("IdType"))).toBe(false);   // (the calendar page's own are as they were)
  });
  it("in the calendar it's in now, known or not", async () => {
    for (const [cal, known] of [["primary", ["primary"]], ["home", ["primary", "home"]], ["team", ["primary"]], ["team", ["home"]]] as const) { has(e, cal); expect(await lookUp(M, "AAk=", [...known], how)).toMatchObject({ calendar: cal, at: { ref: "AAk=", start: "2027-07-05T08:00:00Z" } }); }
  });
  it("gone from a mailbox that answers is deleted; a calendar that isn't there says nothing", async () => {
    has(404); expect(await lookUp(M, "AAk=", ["primary"], how)).toBe("deleted");
    answer = () => 404; expect(await lookUp(M, "AAk=", ["home"], how)).toBe("unseen"); answer = () => 503; expect(await why(lookUp(M, "AAk=", ["primary"], how))).toBe("unavailable");
  });
  it("there by its id and in none of the calendars is nowhere, which isn't deleted yet; but only when all of them were looked at, and whole", async () => {
    has(e); expect(await lookUp(M, "AAk=", ["primary"], how)).toBe("nowhere"); expect(await lookUp(M, "AAk=", ["home", "team"], how)).toBe("nowhere");
    const to = answer, but = (part: RegExp, r: Raw | number) => { answer = (c) => (part.test(c.path) ? r : to(c)); };
    but(/calendars\/team\/calendarView$/, { value: Array.from({ length: 250 }, (_, i) => ({ id: `x${i}` })) }); expect(await lookUp(M, "AAk=", ["primary"], how)).toBe("unseen");
    but(/\/me\/calendars$/, { value: Array.from({ length: 60 }, (_, i) => ({ id: `c${i}` })) }); expect(await lookUp(M, "AAk=", ["primary"], how)).toBe("unseen");
    but(/calendars\/team\/calendarView$/, 503); expect(await why(lookUp(M, "AAk=", ["primary"], how))).toBe("unavailable");
    // (one that refuses hasn't got it, unless it was in there last)
    but(/calendars\/team\//, 403); expect(await lookUp(M, "AAk=", ["primary", "team"], how)).toBe("nowhere"); expect(await why(lookUp(M, "AAk=", ["team"], how))).toBe("no");
  });
  it("put at another time between the questions about it: it isn't nowhere, it's where it is now; also one day of a series", async () => {
    const put = (x: Raw, h: string) => ({ ...x, start: { dateTime: `2027-07-05T${h}:00:00`, timeZone: "UTC" }, end: { dateTime: `2027-07-05T${h}:30:00`, timeZone: "UTC" } }); let now = "08";
    answer = (c) => {
      const cal = /\/calendars\/([^/]+)/.exec(c.path)?.[1] ?? "primary";
      if (c.path.endsWith("/me/calendars")) return { value: [{ id: "main", isDefaultCalendar: true }, { id: "home" }] };
      if (!c.path.endsWith("/calendarView")) return /\/events\//.test(c.path) ? put(e, now) : { id: cal };
      // (its owner moves it just before the first of these is asked)
      now = "10"; return { value: cal === "home" && c.q.startDateTime.includes("T10:") ? [{ id: e.id }] : [] };
    };
    expect(await lookUp(M, "AAk=", ["primary"], how)).toMatchObject({ calendar: "home", at: { start: "2027-07-05T10:00:00Z" } });
    // (gone by then: that's what's said)
    now = "08"; const to = answer; let asked = 0; answer = (c) => (/\/events\//.test(c.path) && ++asked > 1 ? 404 : c.path.endsWith("/calendarView") ? { value: [] } : to(c)); expect(await lookUp(M, "AAk=", ["primary"], how)).toBe("deleted");
  });
  it("one that was asked for, by the transaction's id among the newest; further down than that it can't be told", async () => {
    const many = (made: string) => Array.from({ length: 50 }, (_, i) => ({ ...e, id: `x${i}`, createdDateTime: made })), since = Date.parse("2027-07-01T10:00:00Z");
    answer = () => ({ value: [{ ...e, id: "x" }, { ...e, transactionId: idIn("primary", "k") }] }); expect(await findNew(M, "primary", "k", since, how)).toMatchObject({ ref: "AAk=" }); expect(calls[0].q).toMatchObject({ $orderby: "createdDateTime desc" });
    answer = () => ({ value: many("2027-06-01T10:00:00Z") }); expect(await findNew(M, "primary", "k", since, how)).toBeNull();
    answer = () => ({ value: many("2027-07-01T10:00:30Z") }); expect(await why(findNew(M, "primary", "k", since, how))).toBe("unavailable");
  });
  it("what an event is sent under is what it's found by, in Google and in Outlook: else a booking whose answer got lost would be given away", async () => {
    const when = { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "UTC" };
    for (const [a, cal] of [[G, "primary"], [M, "primary"], [M, "team"]] as const) {
      let sent: Record<string, unknown> | null = null; answer = (c) => { if (c.method === "POST") { sent = c.body as Record<string, unknown>; return "lost"; } return "lost"; };
      await createEvent(a, cal, { title: "x", when }, { ...how, tell: true, key: "k" }).catch(() => {}); expect(sent, a.provider).not.toBeNull();
      const made = { ...e, ...sent!, id: a.provider === "google" ? String(sent!.id) : "AAk=", start: a.provider === "google" ? { dateTime: when.start } : e.start, end: a.provider === "google" ? { dateTime: when.end } : e.end };
      answer = (c) => (a.provider === "google" ? (c.path.endsWith(`/${made.id}`) ? made : 404) : { value: [made] }); expect(await findNew(a, cal, "k", Date.parse("2027-07-01T10:00:00Z"), how), `${a.provider} ${cal}`).toMatchObject({ ref: made.id });
    }
  });
  it("one calendar of the account that was deleted is shown as that one, and not as the whole account", async () => {
    answer = (c) => (/calendars\/gone/.test(c.path) ? 404 : { value: [] });
    expect((await busyTimes(M, ["primary", "gone"], "2027-07-05T00:00:00Z", "2027-07-06T00:00:00Z", { ...how, tz: "UTC" })).map((b) => [b.id, b.shown])).toEqual([["primary", true], ["gone", false]]);
  });
});

describe("one that was made to repeat is the one day it was booked for", () => {
  const Z = "Europe/London", day = (at: string, first = false) => ({ ...how, day: { at, zone: Z, first } }), MON = "2027-07-05T08:00:00Z", TUE = "2027-07-06T08:00:00Z";
  describe("in Google", () => {
    const g = (at: string, by = 0) => ({ dateTime: new Date(Date.parse(at) + by).toISOString(), timeZone: Z }), HALF = 1_800_000;
    const series = (first = MON, more: Raw = {}) => ({ id: "ev", status: "confirmed", summary: "Hello", start: g(first), end: g(first, HALF), recurrence: ["RRULE:FREQ=DAILY"], ...more });
    /** its day that began at `was` at first; `now`: where it is, or null when it was deleted (only what Google promises of such a one) */
    const one = (was: string, now: string | null = was) => ({ id: `ev_${was.slice(0, 10)}`, originalStartTime: g(was), ...(now ? { status: "confirmed", start: g(now), end: g(now, HALF) } : { status: "cancelled" }) });
    /** byOne: what it says when it's asked for one day by itself */
    const has = (e: Raw | number, days: Raw[], byOne: "knows" | number | "not" = "knows") => { answer = (c) => {
      if (c.path.endsWith("/calendarList")) return { items: [{ id: "ada@people.example", primary: true }] };
      if (!c.path.endsWith("/instances")) return e;
      expect(c.q.showDeleted).toBe("true");
      return !c.q.originalStart ? { items: days } : byOne === "knows" ? { items: days.filter((d) => Date.parse(d.originalStartTime.dateTime) === Date.parse(c.q.originalStart)) } : byOne === "not" ? { items: [days[0]] } : byOne;
    }; };
    it("there, under the series' id, and where it is when it was moved alone; asked for by itself, or found among all of them", async () => {
      for (const byOne of ["knows", 400, "not"] as const) {
        has(series(), [one(MON), one(TUE)], byOne); expect(await lookUp(G, "ev", ["work"], day(TUE)), String(byOne)).toEqual({ calendar: "work", series: new Date(TUE).toISOString(), first: false, at: { ref: "ev", start: new Date(TUE).toISOString(), end: "2027-07-06T08:30:00.000Z", allDay: false } });
        has(series(), [one(MON), one(TUE, "2027-07-09T10:00:00Z")], byOne); expect(await lookUp(G, "ev", ["work"], day(TUE)), String(byOne)).toMatchObject({ series: "2027-07-06T08:00:00.000Z", at: { start: "2027-07-09T10:00:00.000Z" } });
      }
    });
    it("that day deleted alone is deleted, and so is all of it; another day deleted isn't", async () => {
      has(series(), [one(MON), one(TUE, null)]); expect(await lookUp(G, "ev", ["work"], day(TUE))).toBe("deleted"); expect(await lookUp(G, "ev", ["work"], day(MON))).toMatchObject({ series: "2027-07-05T08:00:00.000Z", first: true });
      has(series(MON, { recurrence: ["RRULE:FREQ=DAILY", "EXDATE;TZID=Europe/London:20270706T090000"] }), [one(MON)]); expect(await lookUp(G, "ev", ["work"], day(TUE))).toBe("deleted");
      has({ ...series(), status: "cancelled" }, [one(MON)]); expect(await lookUp(G, "ev", ["work"], day(MON))).toBe("deleted");
    });
    it("at another hour for all of them it's still that day", async () => { const at = "2027-07-06T13:00:00Z"; has(series("2027-07-05T13:00:00Z"), [one("2027-07-05T13:00:00Z"), one(at)]); expect(await lookUp(G, "ev", ["work"], day(TUE))).toMatchObject({ series: "2027-07-06T13:00:00.000Z", at: { start: "2027-07-06T13:00:00.000Z" } }); });
    it("moved and made to repeat at once, or all of it put later or earlier: the first day is its first day", async () => {
      const wed = "2027-07-07T10:00:00Z", thu = "2027-07-08T10:00:00Z"; has(series(wed), [one(wed), one(thu)]); expect(await lookUp(G, "ev", ["work"], day(MON, true))).toMatchObject({ at: { start: "2027-07-07T10:00:00.000Z" } }); // (to an earlier day, as well)
      expect(await lookUp(G, "ev", ["work"], day("2027-07-30T08:00:00Z", true))).toMatchObject({ at: { start: "2027-07-07T10:00:00.000Z" }, first: true });
      // (another day than the first isn't the first one now; and a first one that was deleted is)
      for (const d of [MON, "2027-07-30T08:00:00Z"]) expect(await lookUp(G, "ev", ["work"], day(d))).toBe("unseen");
      has(series(wed), [one(wed, null), one(thu)]); expect(await lookUp(G, "ev", ["work"], day(MON, true))).toBe("deleted");
    });
    it("a day that the series doesn't have, and that nobody deleted, can't be found; and an answer that's missing says nothing", async () => {
      has(series(), [one(MON)]); expect(await lookUp(G, "ev", ["work"], day(TUE))).toBe("unseen");
      has(series(), []); const to = answer; answer = (c) => (c.path.endsWith("/instances") && !c.q.originalStart ? 503 : to(c)); expect(await why(lookUp(G, "ev", ["work"], day(TUE)))).toBe("unavailable");
    });
    it("one that doesn't repeat is as it was, and is asked for once", async () => { has({ ...series(), recurrence: undefined }, []); expect(await lookUp(G, "ev", ["work"], day(MON))).not.toHaveProperty("series"); expect(calls).toHaveLength(1); });
  });
  describe("in Outlook", () => {
    const t = (at: string, by = 0) => ({ dateTime: new Date(Date.parse(at) + by).toISOString().slice(0, 19), timeZone: "UTC" }), one = (at: string, more: Raw = {}) => ({ id: `d${at.slice(0, 10)}`, type: "occurrence", seriesMasterId: "AAk=", start: t(at), end: t(at, 1_800_000), originalStartTimeZone: Z, ...more });
    const OID = (d: string) => `OID.AAk=.${d}`;
    /** gone: days taken out; changed: days moved alone; cal: the calendar it's in */
    const has = (first: string, days: Raw[], o: { gone?: string[]; changed?: Raw[]; cal?: string; shows?: Raw[] } = {}) => { answer = (c) => {
      const cal = /\/calendars\/([^/]+)/.exec(c.path)?.[1] ?? "primary", within = (x: Raw) => { const s = Date.parse(`${x.start.dateTime}Z`), e = Date.parse(`${x.end.dateTime}Z`); return e > Date.parse(c.q.startDateTime) && s < Date.parse(c.q.endDateTime); };
      if (c.path.endsWith("/calendarView")) return { value: cal === (o.cal ?? "primary") ? (o.shows ?? [...days, ...(o.changed ?? [])]).filter(within).map(({ id, seriesMasterId }) => ({ id, seriesMasterId })) : [] };
      if (c.path.endsWith("/instances")) return { value: days.filter(within) };
      if (c.path.endsWith("/me/calendars")) return { value: [{ id: "main", isDefaultCalendar: true }, { id: "home" }] };
      if (!/\/events\//.test(c.path)) return { id: cal };
      return c.q.$expand ? { id: "AAk=", cancelledOccurrences: (o.gone ?? []).map(OID), exceptionOccurrences: o.changed ?? [] } : { id: "AAk=", type: "seriesMaster", subject: "Hello", start: t(first), end: t(first, 1_800_000), originalStartTimeZone: Z, recurrence: { pattern: { type: "daily", interval: 1 }, range: { type: "noEnd", startDate: first.slice(0, 10) } } };
    }; };
    it("there, in the calendar it's in, and where it is when it was moved alone", async () => {
      for (const cal of ["primary", "home"]) { has(MON, [one(MON), one(TUE)], { cal }); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toEqual({ calendar: cal, series: "2027-07-06T08:00:00.000Z", first: false, at: { ref: "AAk=", start: "2027-07-06T08:00:00Z", end: "2027-07-06T08:30:00Z", allDay: false } }); }
      const moved = one("2027-07-09T10:00:00Z", { type: "exception", occurrenceId: OID("2027-07-06"), originalStart: "2027-07-06T08:00:00Z" }); has(MON, [one(MON), moved], { changed: [moved] });
      expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toMatchObject({ series: "2027-07-06T08:00:00.000Z", at: { start: "2027-07-09T10:00:00Z" } });
      // (another day that was moved onto this one isn't it)
      const onto = one(TUE, { type: "exception", occurrenceId: OID("2027-07-08"), originalStart: "2027-07-08T08:00:00Z" }); has(MON, [one(MON), onto], { gone: ["2027-07-06"], changed: [onto] }); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toBe("deleted");
    });
    it("that day deleted alone is deleted; another day isn't; a day it doesn't have can't be found", async () => {
      has(MON, [one(MON)], { gone: ["2027-07-06"] }); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toBe("deleted"); expect(await lookUp(M, "AAk=", ["primary"], day(MON))).toMatchObject({ at: { start: "2027-07-05T08:00:00Z" } });
      has(MON, [one(MON)]); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toBe("unseen");
    });
    it("the first day, put later or earlier with all of it, or on the first look: its first day; another one isn't; and in no calendar is nowhere, also for a series", async () => {
      const wed = "2027-07-07T10:00:00Z"; has(wed, [one(wed)]); expect(await lookUp(M, "AAk=", ["primary"], day(MON, true))).toMatchObject({ at: { start: "2027-07-07T10:00:00Z" }, first: true }); expect(await lookUp(M, "AAk=", ["primary"], day("2027-07-30T08:00:00Z", true))).toMatchObject({ at: { start: "2027-07-07T10:00:00Z" }, first: true });
      for (const d of [MON, "2027-07-30T08:00:00Z"]) expect(await lookUp(M, "AAk=", ["primary"], day(d))).toBe("unseen"); has(wed, [], { gone: ["2027-07-07"] }); expect(await lookUp(M, "AAk=", ["primary"], day(MON, true))).toBe("deleted");
      has(MON, [one(MON), one(TUE)], { shows: [] }); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toBe("nowhere"); has(MON, [one(MON)], { shows: [] }); expect(await lookUp(M, "AAk=", ["primary"], day(TUE))).toBe("nowhere");
    });
  });
});

it("what isn't a refusal: too many at once, and used up for now, mean later; a real one stays one", () => {
  const google = (reason: string, message: string) => refused(403, `${message} ${reason}`, "Google").reason;
  expect(["User Rate Limit Exceeded|userRateLimitExceeded", "Rate Limit Exceeded|rateLimitExceeded", "Calendar usage limits exceeded.|quotaExceeded", "Daily Limit Exceeded|dailyLimitExceeded"].map((x) => { const [m, r] = x.split("|"); return google(r, m); })).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"]);
  expect([google("forbiddenForNonOrganizer", "Forbidden"), google("forbidden", "Forbidden"), google("requiredAccessLevel", "You need to have writer access to this calendar.")]).toEqual(["no", "no", "no"]);
});

it("an event asked for twice, and the first got no answer: that one may still come", async () => {
  const make = (a: Account) => why(createEvent(a, "primary", { title: "x", when: { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "UTC" } }, { ...how, tell: true, key: "k" }));
  for (const a of [G, M]) { let n = 0; answer = () => (n++ ? 503 : "lost"); expect(await make(a)).toBe("unavailable, silent"); answer = () => 503; expect(await make(a)).toBe("unavailable"); }
  // (looked for and not there yet: it may be on its way all the same)
  for (const a of [G, M]) for (const second of [503, 403]) { let n = 0; answer = (c) => (c.method === "POST" ? (n++ ? second : "lost") : a === G ? 404 : { value: [] }); expect(await make(a), `${a.provider} ${second}`).toMatch(/, silent$/); }
});
