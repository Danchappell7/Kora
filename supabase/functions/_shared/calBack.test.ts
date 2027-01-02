// @vitest-environment node
/* A change taken back, and a whole series that goes with one of its days, against a pretend Google and Outlook that work out a series' days by
   themselves: nothing of calRepeat.ts is used to say what should be there. */
import { describe, expect, it } from "vitest";
import type { Account } from "./calAccounts.ts";
import { changeRaw, WriteError, type How } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";
import { zonedTime } from "./crm/time.ts";

const G: Account = { connectionId: "c1", userId: "u1", provider: "google", email: "ada@people.example", token: "tg", writes: true }, M: Account = { ...G, connectionId: "c2", provider: "microsoft", token: "tm" };
const L = "Europe/London", CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"], NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/* ---- a rule's days, looked for one day after the other ---- */
const num = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000, day = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10), plus = (d: string, n: number) => day(num(d) + n), wd = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay(), dom = (d: string) => +d.slice(8), month = (d: string) => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1, length = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate();
function daysOf(rule: string, start: string, last: string): string[] {
  const p = Object.fromEntries(rule.replace(/^RRULE:/, "").split(";").map((x) => x.split("="))) as Record<string, string>, every = +(p.INTERVAL ?? 1), out: string[] = [], until = p.UNTIL ? `${p.UNTIL.slice(0, 4)}-${p.UNTIL.slice(4, 6)}-${p.UNTIL.slice(6, 8)}` : "9999";
  const week = (d: string) => Math.floor((num(d) - num(start) + ((wd(start) + 6) % 7)) / 7), on = (p.BYDAY ?? "").split(",").filter(Boolean);
  const inMonth = (d: string) => (p.BYMONTHDAY ? p.BYMONTHDAY.split(",").some((n) => (+n > 0 ? dom(d) === +n : dom(d) === length(d) + +n + 1)) : on.length ? on.some((x) => { const nth = +x.slice(0, -2); return CODES[wd(d)] === x.slice(-2) && (nth > 0 ? Math.ceil(dom(d) / 7) === nth : dom(d) + 7 > length(d)); }) : dom(d) === dom(start));
  for (let d = start; d <= last && d <= until && out.length < +(p.COUNT ?? 1e6); d = plus(d, 1)) {
    if (p.FREQ === "DAILY" ? (num(d) - num(start)) % every === 0 : p.FREQ === "WEEKLY" ? week(d) % every === 0 && (on.length ? on.includes(CODES[wd(d)]) : wd(d) === wd(start))
      : p.FREQ === "MONTHLY" ? (month(d) - month(start)) % every === 0 && inMonth(d) : (+d.slice(0, 4) - +start.slice(0, 4)) % every === 0 && +d.slice(5, 7) === +(p.BYMONTH ?? start.slice(5, 7)) && inMonth(d)) out.push(d);
  }
  return out;
}
/** Outlook's way of saying one, as a rule */
function saidBy(r: Raw): string {
  const { pattern: p, range: e } = r, codes = (p.daysOfWeek ?? []).map((d: string) => CODES[NAMES.indexOf(d)]), nth = ({ first: 1, second: 2, third: 3, fourth: 4, last: -1 } as Record<string, number>)[p.index];
  return [`FREQ=${p.type === "daily" ? "DAILY" : p.type === "weekly" ? "WEEKLY" : /Monthly/.test(p.type) ? "MONTHLY" : "YEARLY"}`, `INTERVAL=${p.interval}`, /Yearly/.test(p.type) && `BYMONTH=${p.month}`, /absolute/.test(p.type) && `BYMONTHDAY=${p.dayOfMonth === 31 ? -1 : p.dayOfMonth}`, codes.length && `BYDAY=${codes.map((c: string) => (p.type === "weekly" ? c : `${nth}${c}`)).join()}`,
    e.type === "endDate" && `UNTIL=${e.endDate.replace(/-/g, "")}`, e.type === "numbered" && `COUNT=${e.numberOfOccurrences}`].filter(Boolean).join(";");
}
const toOutlook = (rule: string, start: string): Raw => {
  const p = Object.fromEntries(rule.split(";").map((x) => x.split("="))) as Record<string, string>, on = (p.BYDAY ?? "").split(",").filter(Boolean), nth = on.length ? +on[0].slice(0, -2) : 0, kind = p.FREQ === "MONTHLY" ? "Monthly" : "Yearly";
  const pattern = { interval: +(p.INTERVAL ?? 1), firstDayOfWeek: "monday", ...(on.length ? { daysOfWeek: on.map((x) => NAMES[CODES.indexOf(x.slice(-2))]) } : {}), ...(p.BYMONTH ? { month: +p.BYMONTH } : {}), ...(p.FREQ === "DAILY" ? { type: "daily" } : p.FREQ === "WEEKLY" ? { type: "weekly" } : nth ? { type: `relative${kind}`, index: nth < 0 ? "last" : ["first", "second", "third", "fourth"][nth - 1] } : { type: `absolute${kind}`, dayOfMonth: p.BYMONTHDAY === "-1" ? 31 : +p.BYMONTHDAY }) };
  return { pattern, range: { startDate: start, ...(p.COUNT ? { type: "numbered", numberOfOccurrences: +p.COUNT } : p.UNTIL ? { type: "endDate", endDate: `${p.UNTIL.slice(0, 4)}-${p.UNTIL.slice(4, 6)}-${p.UNTIL.slice(6, 8)}` } : { type: "noEnd" }) } };
};

/* ---- the two of them ---- */
type One = Raw & { id: string };
const at9 = (d: string, h = "09:00") => zonedTime(d, h, L).toISOString();
/** What's in a calendar. A series' days come from its rule; `off`: those that were deleted by themselves, `own`: what one of them has of its
 *  own. Both go, as with the providers, when the series gets another time or another rule. */
class Calendar {
  off = new Set<string>(); own = new Map<string, Raw>(); calls: { m: string; path: string; q: URLSearchParams; body: Raw; match?: string }[] = []; v = 1;
  between?: (m: string, path: string) => void;
  constructor(public g: boolean, public all: Record<string, One>) { for (const e of Object.values(all)) this.mark(e); }
  get account() { return this.g ? G : M; }
  get s() { return this.all.S; }
  mark(e: One) { e[this.g ? "etag" : "@odata.etag"] = `"${++this.v}"`; }
  start(e = this.s) { return this.g ? new Date(e.start.dateTime).toLocaleDateString("en-CA", { timeZone: L }) : new Date(`${e.start.dateTime}Z`).toLocaleDateString("en-CA", { timeZone: L }); }
  rule() { return this.g ? String(this.s.recurrence.find((l: string) => /^RRULE/.test(l))) : saidBy(this.s.recurrence); }
  out() { const line = this.g ? (this.s.recurrence as string[]).filter((l) => /^EXDATE/.test(l)).flatMap((l) => l.slice(l.indexOf(":") + 1).split(",")).map((v) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`) : []; return new Set([...this.off, ...line]); }
  /** the days it's on */
  days(last: string) { const out = this.out(); return daysOf(this.rule(), this.start(), last).filter((d) => !out.has(d)); }
  one(d: string): One {
    const { recurrence: _r, ...s } = this.s, ms = (x: Raw) => Date.parse(this.g ? x.dateTime : `${x.dateTime}Z`), from = new Date(ms(s.start)).toLocaleTimeString("en-GB", { timeZone: L, hour: "2-digit", minute: "2-digit" }), a = at9(d, from), z = new Date(Date.parse(a) + ms(s.end) - ms(s.start)).toISOString();
    return this.g ? { ...s, start: { dateTime: a, timeZone: L }, end: { dateTime: z, timeZone: L }, originalStartTime: { dateTime: a }, recurringEventId: "S", ...this.own.get(d), id: `S_${d}` }
      : { ...s, type: this.own.has(d) ? "exception" : "occurrence", start: { dateTime: a.slice(0, 19) }, end: { dateTime: z.slice(0, 19) }, originalStart: a, occurrenceId: `OID.S.${d}`, seriesMasterId: "S", ...this.own.get(d), id: `S_${d}` };
  }
  fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url)), m = init.method ?? "GET", x = /\/events\/([^/]+)(\/instances)?$/.exec(decodeURIComponent(u.pathname)), h = (init.headers ?? {}) as Record<string, string>, body = init.body ? JSON.parse(String(init.body)) as Raw : {}, no = (status: number) => Response.json({ error: { message: "no" } }, { status });
    this.between?.(m, u.pathname); this.calls.push({ m, path: x?.[1] ?? "", q: u.searchParams, body, match: h["If-Match"] });
    if (!x) return no(404);
    const d = /^S_(.+)$/.exec(x[1])?.[1], to = plus((u.searchParams.get("timeMax") ?? u.searchParams.get("endDateTime") ?? MON).slice(0, 10), 1), e = d ? (this.days(d).includes(d) ? this.one(d) : null) : this.all[x[1]] ?? null;
    if (x[2] && this.g) {
      if (u.searchParams.get("showDeleted")) return Response.json({ items: [...this.days("2028-12-31").map((y) => this.one(y)), ...[...this.off].map((y) => ({ status: "cancelled", originalStartTime: this.one(y).originalStartTime }))] });
      return Response.json({ items: this.days(to).map((y) => this.one(y)).filter((o) => o.start.dateTime < u.searchParams.get("timeMax")! && o.end.dateTime > u.searchParams.get("timeMin")!) });
    }
    if (x[2]) return Response.json({ value: this.days(to).map((y) => this.one(y)).filter((o) => `${o.start.dateTime}Z` < u.searchParams.get("endDateTime")! && `${o.end.dateTime}Z` > u.searchParams.get("startDateTime")!) });
    if (!e) return no(404);
    if (m === "GET") return Response.json(u.searchParams.get("$expand") ? { ...e, cancelledOccurrences: [...this.off].map((y) => `OID.S.${y}`), exceptionOccurrences: [...this.own.keys()].map((y) => this.one(y)) } : e);
    if (m === "DELETE") { if (d) this.off.add(d); else delete this.all[x[1]]; return new Response(null, { status: 204 }); }
    if (h["If-Match"] && h["If-Match"] !== e.etag) return no(412);
    const clean = (now: Raw, more: Raw) => { const o: Raw = { ...now }; for (const [k, v] of Object.entries(more)) { if (v === null || (k === "recurrence" && Array.isArray(v) && !v.length)) delete o[k]; else if (this.g && (k === "start" || k === "end")) o[k] = Object.fromEntries(Object.entries({ ...now[k], ...v }).filter(([, y]) => y !== null)); else if (!this.g && (k === "start" || k === "end") && v.timeZone !== "UTC") { o[k] = { dateTime: at9(v.dateTime.slice(0, 10), v.dateTime.slice(11, 16)).slice(0, 19), timeZone: "UTC" }; if (k === "start") o.originalStartTimeZone = v.timeZone; } else o[k] = v; } return o; };
    if (d) { this.own.set(d, { ...clean({ ...this.one(d) }, body) }); return Response.json(this.one(d)); }
    const was = JSON.stringify([e.start, this.g ? (e.recurrence ?? []).filter((l: string) => /^RRULE/.test(l)) : e.recurrence]), now = clean(e, body) as One; this.all[x[1]] = now; this.mark(now);
    if (x[1] === "S" && JSON.stringify([now.start, this.g ? (now.recurrence ?? []).filter((l: string) => /^RRULE/.test(l)) : now.recurrence]) !== was) { this.off.clear(); this.own.clear(); }
    return Response.json(now);
  }) as typeof fetch;
  /** a change, and its way back (null: there's none) */
  async change(ref: string, patch: Raw, which: How["which"] = "this", more: How = {}) { let before: How["back"] | null = null; const made = await changeRaw(this.account, "primary", ref, patch, { fetch: this.fetch, tell: true, which, wrote: (b) => { before = JSON.parse(JSON.stringify(b)); }, ...more }); return { made, before: before as How["back"] | null }; }
  wrote() { return this.calls.filter((c) => c.m !== "GET").map((c) => `${c.m} ${c.path}`); }
}
const why = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(WriteError); return `${(e as WriteError).reason}: ${(e as Error).message}`; } return "fine"; };
const gPeople = (...l: [string, string][]) => [{ email: "ada@people.example", self: true, organizer: true, responseStatus: "accepted" }, ...l.map(([email, responseStatus]) => ({ email, responseStatus }))], mPeople = (...l: [string, string][]) => l.map(([address, response]) => ({ type: "required", status: { response }, emailAddress: { address } }));
const KIT: [string, string] = ["kit@gantry.example", "needsAction"];
function calendar(g: boolean, rule: string, start: string, more: Raw = {}) {
  const time = (d: string, h: string) => (g ? { dateTime: at9(d, h), timeZone: L } : { dateTime: at9(d, h).slice(0, 19), timeZone: "UTC" }), base = { start: time(start, "09:00"), end: time(start, "10:00"), ...(g ? { summary: "Plan", location: "Room 1", organizer: { self: true, email: "ada@people.example" }, attendees: gPeople(KIT) } : { subject: "Plan", location: { displayName: "Room 1" }, body: { contentType: "html", content: "<p>Notes</p>" }, originalStartTimeZone: "GMT Standard Time", isAllDay: false, isOrganizer: true, organizer: { emailAddress: { address: "ada@people.example" } }, attendees: mPeople(KIT) }), ...more };
  return new Calendar(g, { S: { id: "S", ...base, recurrence: g ? [`RRULE:${rule}`] : toOutlook(rule, start), ...(g ? {} : { type: "seriesMaster" }) }, ev: { id: "ev", ...structuredClone(base) } });
}
const when = (d: string, from = "09:00", to = "10:00") => ({ when: { start: at9(d, from), end: at9(d, to), tz: L } });
const SINCE = /^changed: .*changed since, so Kanbo left it as it is\.$/, WEEKLY = "FREQ=WEEKLY;BYDAY=MO", MON = "2027-02-01";

describe("a change taken back", () => {
  it("writes nothing where one of its own fields was changed since, in Google and in Outlook", async () => {
    for (const g of [true, false]) {
      const people = { people: [{ email: KIT[0] }, { email: "sol@gantry.example" }] }, word = (k: string, v: string) => (c: Calendar) => { c.all.ev[k] = g || k === "subject" || k === "showAs" ? v : k === "body" ? { contentType: "html", content: v } : { displayName: v }; };
      for (const [patch, back, since] of [
        [{ location: "Room 2" }, { location: "Room 1" }, word("location", "Room 9")], [{ title: "New" }, { title: "Plan" }, word(g ? "summary" : "subject", "Theirs")], [{ description: "a" }, { description: "" }, word(g ? "description" : "body", "b")],
        [when("2027-02-02"), when(MON), (c: Calendar) => { c.all.ev.start = { ...c.all.ev.start, dateTime: g ? at9("2027-02-03") : at9("2027-02-03").slice(0, 19) }; }], [when("2027-02-02"), when(MON), (c: Calendar) => { const e = c.all.ev; if (g) e.start = { ...e.start, timeZone: "Europe/Paris" }; else e.originalStartTimeZone = "Romance Standard Time"; }],
        [when("2027-02-02"), when(MON), (c: Calendar) => { c.all.ev.recurrence = g ? ["RRULE:FREQ=DAILY;COUNT=3"] : toOutlook("FREQ=DAILY;COUNT=3", "2027-02-02"); }],
        [people, { people: [{ email: KIT[0] }] }, (c: Calendar) => { c.all.ev.attendees = g ? gPeople(KIT, ["sol@gantry.example", "needsAction"], ["max@gantry.example", "needsAction"]) : mPeople(KIT, ["sol@gantry.example", "none"], ["max@gantry.example", "none"]); }], [{ free: true }, { free: false }, word(g ? "transparency" : "showAs", g ? "opaque" : "tentative")],
      ] as [Raw, Raw, (c: Calendar) => void][]) {
        const c = calendar(g, WEEKLY, MON), { before } = await c.change("ev", patch); expect(before, JSON.stringify(patch)).toBeTruthy(); since(c); c.mark(c.all.ev); c.calls.length = 0; const was = structuredClone(c.all.ev);
        expect(await why(c.change("ev", back, "this", { back: before! })), `${g} ${JSON.stringify(patch)}`).toMatch(SINCE); expect(c.wrote()).toEqual([]); expect(c.all.ev).toEqual(was);
      }
    }
  });
  it("…and otherwise with the version just read: a guest's answer, or other words of it, don't stand in the way and stay", async () => {
    for (const g of [true, false]) {
      const c = calendar(g, WEEKLY, MON), { before, made } = await c.change("ev", { ...when("2027-02-02"), people: [{ email: KIT[0] }, { email: "sol@gantry.example" }] });
      c.all.ev.attendees = g ? gPeople(["kit@gantry.example", "accepted"], ["sol@gantry.example", "declined"]) : mPeople(["kit@gantry.example", "accepted"], ["sol@gantry.example", "declined"]); c.all.ev[g ? "description" : "sensitivity"] = "private"; c.mark(c.all.ev); const now = c.all.ev[g ? "etag" : "@odata.etag"]; c.calls.length = 0;
      expect(await why(c.change("ev", { ...when(MON), people: [{ email: KIT[0] }] }, "this", { back: before!, etag: made.etag ?? made["@odata.etag"] }))).toBe("fine");
      expect(c.start(c.all.ev)).toBe(MON); expect(c.all.ev[g ? "description" : "sensitivity"]).toBe("private"); expect((c.all.ev.attendees as Raw[]).map((p) => p.email ?? p.emailAddress.address).filter((e) => e !== "ada@people.example")).toEqual([KIT[0]]);
      if (g) { expect(c.calls.find((x) => x.m === "PATCH")!.match).toBe(now); expect((c.all.ev.attendees as Raw[]).find((p) => p.email === KIT[0])!.responseStatus).toBe("accepted"); }
    }
    // (somebody slips in between the reading and the writing: Google refuses by itself)
    const c = calendar(true, WEEKLY, MON), { before } = await c.change("ev", { title: "New" }); c.between = (m) => { if (m === "PATCH") c.mark(c.all.ev); };
    expect(await why(c.change("ev", { title: "Plan" }, "this", { back: before! }))).toMatch(/^changed/); expect(c.all.ev.summary).toBe("New");
  });
  it("one day of a series, and the series after it was cut short", async () => {
    for (const g of [true, false]) {
      const c = calendar(g, WEEKLY, MON), { before } = await c.change("S_2027-02-08", { title: "New" }); c.own.set("2027-02-08", { ...c.own.get("2027-02-08"), [g ? "summary" : "subject"]: "Theirs" }); expect(await why(c.change("S_2027-02-08", { title: "Plan" }, "this", { back: before! }))).toMatch(SINCE);
      // (all of them half an hour later; then somebody ends the series in March: to write the old rule back would bring April's again)
      const d = calendar(g, WEEKLY, MON), moved = await d.change("S_2027-02-08", when("2027-02-08", "09:30", "10:30"), "all"); d.s.recurrence = g ? [`RRULE:${WEEKLY};UNTIL=20270301T235959Z`] : toOutlook(`${WEEKLY};UNTIL=20270301`, MON); d.mark(d.s); d.calls.length = 0;
      expect(await why(d.change(String(moved.made.id), when("2027-02-08"), "all", { back: moved.before! }))).toMatch(SINCE); expect(d.wrote()).toEqual([]); expect(d.days("2027-12-31")).toHaveLength(5);
    }
  });
  it("a whole series whose days move: only when it had none of its own, then or since", async () => {
    for (const g of [true, false]) for (const patch of [when("2027-02-08", "09:30", "10:30"), when("2027-02-09"), { repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO" }]) {
      const back = { ...("repeat" in patch ? { repeat: WEEKLY } : when("2027-02-08")) };
      for (const [name, touch] of [["deleted", (c: Calendar, d: string) => c.off.add(d)], ["changed", (c: Calendar, d: string) => c.own.set(d, g ? { summary: "Alone" } : { subject: "Alone" })]] as const) {
        const c = calendar(g, WEEKLY, MON); touch(c, "2027-02-22"); const had = await c.change("S_2027-02-08", patch, "all", { anyway: true }); expect(had.before, `${g} ${name} ${JSON.stringify(patch)}`).toBeNull();
        const d = calendar(g, WEEKLY, MON), { made, before } = await d.change("S_2027-02-08", patch, "all"); expect(before).toBeTruthy(); const a = d.days("2027-12-31")[3]; touch(d, a); d.calls.length = 0;
        expect(await why(d.change(String(made.id), back, "all", { back: before!, anyway: true })), `${g} ${name} since`).toMatch(SINCE); expect(d.wrote()).toEqual([]);
      }
      const c = calendar(g, WEEKLY, MON), was = [structuredClone(c.s.start), c.days("2028-12-31")], { made, before } = await c.change("S_2027-02-08", patch, "all"); expect(c.days("2028-12-31").join() + c.s.start.dateTime).not.toBe(was[1].toString() + was[0].dateTime);
      expect(await why(c.change(String(made.id), back, "all", { back: before! }))).toBe("fine"); expect([c.s.start.dateTime.replace(".000Z", ""), c.days("2028-12-31")]).toEqual([was[0].dateTime.replace(".000Z", ""), was[1]]);
    }
  });
  it("the same where an event began to repeat: not when one of its days has been changed since; and “doesn't repeat” has no way back", async () => {
    for (const g of [true, false]) {
      const c = calendar(g, WEEKLY, MON); c.all = { S: c.all.ev }; c.s.id = "S"; const { before } = await c.change("S", { repeat: "FREQ=DAILY" }); expect(before).toBeTruthy(); const then = structuredClone(c.s);
      c.off.add("2027-02-04"); expect(await why(c.change("S", { repeat: null }, "all", { back: before! }))).toMatch(SINCE); expect(c.s).toEqual(then);
      c.off.clear(); expect(await why(c.change("S", { repeat: null }, "all", { back: before! }))).toBe("fine"); expect(c.s.recurrence).toBeUndefined();
      expect((await calendar(g, WEEKLY, MON).change("S_2027-02-08", { repeat: null }, "all")).before).toBeNull();
    }
  });
  it("words alone keep their way back, whatever its days have of their own; those stay", async () => {
    for (const g of [true, false]) {
      const c = calendar(g, WEEKLY, MON); c.off.add("2027-02-15"); c.own.set("2027-02-22", g ? { summary: "Alone" } : { subject: "Alone" });
      const { made, before } = await c.change("S_2027-02-08", { title: "New", location: "Room 2" }, "all"); expect(before).toBeTruthy(); c.off.add("2027-03-01");
      expect(await why(c.change(String(made.id), { title: "Plan", location: "Room 1" }, "all", { back: before! }))).toBe("fine"); expect(c.s[g ? "summary" : "subject"]).toBe("Plan"); expect(c.off).toEqual(new Set(["2027-02-15", "2027-03-01"])); expect(c.own.size).toBe(1);
    }
  });
  it("a whole series made longer in summer: Google's own days stay and don't stand in the way, Outlook's would go", async () => {
    for (const g of [true, false]) {
      const longer = when("2027-07-12", "09:00", "11:00"), back = when("2027-07-12"), c = calendar(g, WEEKLY, "2027-07-05"); if (g) c.own.set("2027-07-19", { summary: "Alone" });
      const { made, before } = await c.change("S_2027-07-12", longer, "all"); expect(before).toBeTruthy(); expect(await why(c.change(String(made.id), back, "all", { back: before! }))).toBe("fine");
      const now = await c.change(String(made.id), { title: "Plan" }); expect(Date.parse(now.made.end.dateTime) - Date.parse(now.made.start.dateTime)).toBe(3_600_000); expect(c.days("2027-08-01")).toEqual(["2027-07-05", "2027-07-12", "2027-07-19", "2027-07-26"]); if (g) expect(c.own.get("2027-07-19")).toEqual({ summary: "Alone" });
      c.own.set("2027-07-19", { subject: "Alone" }); if (!g) expect((await c.change("S_2027-07-26", when("2027-07-26", "09:00", "11:00"), "all", { anyway: true })).before).toBeNull();
    }
  });
  it("an event without a length goes back too, and one whose call Outlook can't take off again says so at once", async () => {
    const c = calendar(true, WEEKLY, MON); c.all.ev.end = c.all.ev.start; const { before } = await c.change("ev", when("2027-02-02")); expect(await why(c.change("ev", when(MON, "09:00", "09:00"), "this", { back: before! }))).toBe("fine"); expect(c.start(c.all.ev)).toBe(MON);
    const m = calendar(false, WEEKLY, MON), plain = m.fetch; m.fetch = (async (u: string | URL, i?: RequestInit) => (/\/calendar\?/.test(String(u)) ? Response.json({ defaultOnlineMeetingProvider: "teamsForBusiness" }) : plain(u, i))) as typeof fetch; expect((await m.change("ev", { meet: true, title: "New" })).before).toBeNull();
  });
});

describe("somebody else's series, from one day on", () => {
  it("isn't changed by one of its guests; one day of it, and all of it, can be", async () => {
    for (const g of [true, false]) {
      const theirs = g ? { organizer: { email: "sol@gantry.example" }, guestsCanModify: true } : { isOrganizer: false, organizer: { emailAddress: { address: "sol@gantry.example" } } }, c = calendar(g, WEEKLY, MON, theirs);
      for (const patch of [{ title: "New" }, when("2027-02-16"), { repeat: null }]) expect(await why(c.change("S_2027-02-15", patch, "following"))).toBe("no: Only whoever made this meeting can change it from a day on. Change this one, or all of them."); expect(c.wrote()).toEqual([]);
      expect(await why(c.change("S_2027-02-15", { title: "New" }))).toBe("fine"); expect(await why(c.change("S_2027-02-15", { title: "New" }, "all"))).toBe("fine");
    }
  });
});

describe("all of them go with one: a deleted day goes where its place in the row goes", () => {
  /** the days after one of them was carried `by` days on, and what was written */
  async function carried(g: boolean, rule: string, start: string, off: string[], spot: string, by: number) {
    const c = calendar(g, rule, start); off.forEach((d) => c.off.add(d)); const said = await why(c.change(`S_${spot}`, when(plus(spot, by)), "all")); return { c, said };
  }
  it("monthly and yearly ones, each in its own month, in Google and in Outlook", async () => {
    for (const g of [true, false]) {
      let { c } = await carried(g, "FREQ=MONTHLY;BYDAY=2FR", "2027-03-12", ["2027-05-14"], "2027-03-12", 1); expect(c.days("2027-08-31")).toEqual(["2027-03-13", "2027-04-10", "2027-06-12", "2027-07-10", "2027-08-14"]);
      ({ c } = await carried(g, "FREQ=MONTHLY;BYDAY=1MO", "2027-03-01", ["2027-05-03"], "2027-03-01", -1)); expect(c.days("2027-07-31")).toEqual(["2027-02-28", "2027-03-28", "2027-05-23", "2027-06-27", "2027-07-25"]);
      ({ c } = await carried(g, "FREQ=YEARLY;BYMONTH=3;BYDAY=2FR", "2027-03-12", ["2028-03-10"], "2027-03-12", 1)); expect(c.days("2030-12-31")).toEqual(["2027-03-13", "2029-03-10", "2030-03-09"]);
      // (a month that doesn't have the day is no reason to take it out of the next)
      ({ c } = await carried(g, "FREQ=MONTHLY;BYMONTHDAY=28", "2027-01-28", ["2027-02-28", "2027-05-28"], "2027-01-28", 1)); expect(c.days("2027-08-31")).toEqual(["2027-01-29", "2027-03-29", "2027-04-29", "2027-06-29", "2027-07-29", "2027-08-29"]);
    }
  });
  it("also by a rule that was chosen", async () => {
    for (const g of [true, false]) for (const [rule, left] of [["FREQ=MONTHLY;BYDAY=3SU", ["2027-02-21", "2027-03-21", "2027-05-16", "2027-06-20"]], ["FREQ=MONTHLY;BYMONTHDAY=-1", ["2027-02-28", "2027-03-31", "2027-05-31", "2027-06-30"]], ["FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=21", ["2027-02-21", "2027-06-21"]]] as const) {
      const c = calendar(g, "FREQ=MONTHLY;BYMONTHDAY=21", "2027-02-21"); c.off.add("2027-04-21"); expect(await why(c.change("S_2027-02-21", { repeat: rule }, "all"))).toBe("fine"); expect(c.days("2027-06-30"), rule).toEqual(left);
    }
  });
  it("the one that was carried is there, also on a day that was left out; so is any other that lands on one", async () => {
    for (const g of [true, false]) {
      // (every weekday, Thursday the 11th deleted; Friday the 12th goes to the Thursday, and all the Fridays with it)
      let { c } = await carried(g, "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", MON, ["2027-02-11"], "2027-02-12", -1); expect(c.days("2027-02-19")).toEqual(["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-15", "2027-02-16", "2027-02-17", "2027-02-18"]);
      // (a Friday that was deleted lands on a Thursday that wasn't)
      ({ c } = await carried(g, "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", MON, ["2027-02-12"], "2027-02-05", -1)); expect(c.days("2027-02-12")).toContain("2027-02-11");
    }
  });
  it("whatever the rule, where it ends and what was deleted: the old days, each moved as its place in the row says", async () => {
    let seed = 20270102; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); }, pick = <T>(l: readonly T[]) => l[rnd(l.length)];
    let done = 0, refused = 0;
    for (let i = 0; i < 400; i++) {
      const g = i % 2 === 0, start = plus("2027-02-01", rnd(40)), w = wd(start), several = [...new Set([w, rnd(7), rnd(7)])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => CODES[d]), nth = pick([Math.min(4, Math.ceil(dom(start) / 7)), ...(dom(start) + 7 > length(start) ? [-1] : [])]);
      const kind = pick(["FREQ=DAILY", "FREQ=DAILY;INTERVAL=3", `FREQ=WEEKLY;BYDAY=${CODES[w]}`, `FREQ=WEEKLY;INTERVAL=2;BYDAY=${CODES[w]}`, `FREQ=WEEKLY;BYDAY=${several}`, `FREQ=WEEKLY;INTERVAL=2;BYDAY=${several}`, `FREQ=MONTHLY;BYMONTHDAY=${dom(start)}`, `FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=${dom(start)}`, `FREQ=MONTHLY;BYDAY=${nth}${CODES[w]}`, `FREQ=YEARLY;BYMONTH=${+start.slice(5, 7)};BYMONTHDAY=${dom(start)}`, `FREQ=YEARLY;BYMONTH=${+start.slice(5, 7)};BYDAY=${nth}${CODES[w]}`]);
      const long = /DAILY/.test(kind) ? 40 : /WEEKLY/.test(kind) ? 90 : /MONTHLY/.test(kind) ? 400 : 1500, rule = kind + pick(["", "", `;COUNT=${4 + rnd(9)}`, `;UNTIL=${plus(start, long + rnd(30)).replace(/-/g, "")}${g ? "T225959Z" : ""}`]);
      if (/MONTHDAY/.test(kind) && dom(start) > 28) continue;   // (months that don't have the day: above)
      const far = plus(start, long * 2 + 90), old = daysOf(rule, start, far); if (old.length < 3) continue;
      const off = [...new Set([pick(old), pick(old), pick(old)])].slice(0, 1 + rnd(3)), left = old.filter((d) => !off.includes(d)); if (!left.length) continue;
      const spot = pick(left.slice(0, 8)), by = pick([1, -1, 2, -2, 3, -4, 7, 10, -6]), to = plus(spot, by), id = `${i} ${g ? "Google" : "Outlook"} ${rule} from ${start} without ${off}, ${spot} to ${to}`;
      if (/BYMONTHDAY/.test(kind) && dom(to) > 28) continue;
      const { c, said } = await carried(g, rule, start, off, spot, by);
      if (said !== "fine") { expect(said, id).toMatch(/^wrong: The others can't go with it/); expect(kind, id).toMatch(/WEEKLY.*BYDAY=\w\w,/); expect(c.wrote()).toEqual([]); refused++; continue; }
      const now = daysOf(c.rule(), c.start(), plus(far, 60)), shift = month(to) - month(spot);
      const goes = (d: string) => (/MONTHLY|YEARLY/.test(kind) ? now[old.indexOf(d)] : kind.includes(",") ? (wd(d) === wd(spot) ? plus(d, by) : d) : plus(d, by));
      expect(goes(spot), id).toBe(to); if (shift || /MONTHLY|YEARLY/.test(kind)) for (const d of /MONTHLY|YEARLY/.test(kind) ? old : []) expect(month(goes(d)) - month(d), id).toBe(shift);
      const end = /COUNT|UNTIL/.test(rule) ? "9999" : plus(far, -40), want = [...new Set(left.map(goes))].filter((d) => d < end).sort(), there = c.days(plus(far, 60)).filter((d) => d < end);
      expect(there, id).toEqual(want); expect(there, id).toContain(to); done++;
    }
    expect(done).toBeGreaterThan(250); expect(refused).toBeLessThan(done / 4);
  });
});
