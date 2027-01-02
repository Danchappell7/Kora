/* ============================================================
   KANBO — the demo's calendars, as a Google or an Outlook would keep
   them: single events and ones that repeat, which can be added, moved,
   changed, answered and deleted for as long as the page is open. It
   answers what the `calendar` function answers (src/lib/cal/api.ts
   asks). demoWeek.ts says what's in them to begin with.
   ============================================================ */
import { addDays, addMonths, dayAt, daysFrom, instantOf, localZone, minuteAt, monthOf, weekdayOf, weekStartOf } from "../lib/cal/days";
import { fewRepeats } from "../../supabase/functions/_shared/calFew.ts";
import { shownAs } from "../lib/cal/changes";
import type { EventInput, Which } from "../lib/cal/types";
import type { CalEvent, EventAnswer, ExtCalendar, ExternalEvent } from "./types";
import type { DemoCalendarAccount } from "./demoCalendars";
import { demoEvents } from "./demoWeek";

/** One event, or a series of them: on a day, from a minute (null: whole days, `length` of them). */
export interface DemoEvent {
  id: string; connection: string; calendar: string; title: string; day: string; minute: number | null; length: number;
  rule?: string | null; /** the days of its series it's not on */ not?: string[]; /** the series it was one of, and the day it was */ of?: { id: string; day: string };
  more: Partial<ExternalEvent>;
}
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const fields = (rule: string) => Object.fromEntries(rule.replace(/^RRULE:/i, "").split(";").map((p) => p.split("=") as [string, string]));
const text = (r: Record<string, string>) => Object.entries(r).map(([k, v]) => `${k}=${v}`).join(";");
const plain = (day: string) => day.replace(/-/g, "");

/** whether a series that began on `first` has one on this day (COUNT and UNTIL aside) */
function on(r: Record<string, string>, first: string, day: string): boolean {
  const n = Math.max(1, +(r.INTERVAL ?? 1)), by = r.BYDAY?.split(",") ?? [], code = CODES[weekdayOf(day)], months = (+day.slice(0, 4) - +first.slice(0, 4)) * 12 + +day.slice(5, 7) - +first.slice(5, 7);
  if (r.FREQ === "DAILY") return daysFrom(first, day) % n === 0 && (!by.length || by.includes(code));
  if (r.FREQ === "WEEKLY") return (by.length ? by.includes(code) : weekdayOf(day) === weekdayOf(first)) && (daysFrom(weekStartOf(first), weekStartOf(day)) / 7) % n === 0;
  const last = monthOf(addDays(day, 1)) !== monthOf(day), nth = Math.ceil(+day.slice(8) / 7), final = monthOf(addDays(day, 7)) !== monthOf(day);
  const same = by.length ? by.some((b) => { const k = +b.slice(0, -2) || +(r.BYSETPOS ?? 0); return b.slice(-2) === code && (!k || k === nth || (k === -1 && final)); })
    : r.BYMONTHDAY ? r.BYMONTHDAY.split(",").some((d) => +d === +day.slice(8) || (+d === -1 && last)) : day.slice(8) === first.slice(8);
  if (r.FREQ === "MONTHLY") return same && months % n === 0;
  return r.FREQ === "YEARLY" && same && months % (12 * n) === 0;
}
/** the days of a series (or the one day of an event) between two */
export function demoDays(e: Pick<DemoEvent, "day" | "rule">, from: string, to: string): string[] {
  if (!e.rule) return e.day >= from && e.day <= to ? [e.day] : [];
  const r = fields(e.rule), until = r.UNTIL ? `${r.UNTIL.slice(0, 4)}-${r.UNTIL.slice(4, 6)}-${r.UNTIL.slice(6, 8)}` : to, out: string[] = [];
  let left = +(r.COUNT ?? Infinity);
  for (let d = r.COUNT || from < e.day ? e.day : from; d <= to && d <= until && left > 0; d = addDays(d, 1)) if (on(r, e.day, d)) { left--; if (d >= from) out.push(d); }
  return out;
}

type Spot = Pick<DemoEvent, "day" | "minute" | "length">;
/** Everything a change can touch, side by side: for the Undo, which looks whether it's still as the change left it. */
const TIMES = ["day", "minute", "length", "rule", "not"];
const flat = (e: DemoEvent): Record<string, unknown> => ({ ...e.more, title: e.title, day: e.day, minute: e.minute, length: e.length, rule: e.rule ?? null, not: [...(e.not ?? [])].sort() });
const inWords = (k: string, v: unknown) => JSON.stringify((k === "attendees" ? ((v ?? []) as { email: string }[]).map((p) => p.email).sort() : v) ?? null);
interface Back { id: string; put: Record<string, unknown>; left: Record<string, string> }
export class DemoBook {
  private all: DemoEvent[] | null = null; private made = 0;
  constructor(private accounts: () => DemoCalendarAccount[], private today: Date, private todayEvents: CalEvent[], private zone = localZone()) {}
  private get events(): DemoEvent[] { return (this.all ??= demoEvents(dayAt(this.today.getTime(), this.zone), this.todayEvents)); }
  private calendar(connection: string, id: string): { account: DemoCalendarAccount; cal: ExtCalendar } | null {
    const account = this.accounts().find((a) => a.id === connection), cal = account?.calendars.find((c) => c.id === id || (id === "primary" && c.primary));
    return account && cal ? { account, cal } : null;
  }
  private asEvent(e: DemoEvent, day: string): ExternalEvent | null {
    const at = this.calendar(e.connection, e.calendar); if (!at) return null;
    const { account, cal } = at, ref = e.rule ? `${e.id}_${day}` : e.id, may = account.canWrite && cal.canWrite !== false, mine = !e.more.mine;
    const time = e.minute === null ? { start: day, end: addDays(day, e.length), allDay: true } : { start: new Date(instantOf(day, e.minute, this.zone)).toISOString(), end: new Date(instantOf(day, e.minute, this.zone) + e.length * 60_000).toISOString(), allDay: false, tz: this.zone };
    const series = e.of && this.events.find((x) => x.id === e.of!.id), moved = !!series && (e.day !== e.of!.day || e.minute !== series.minute);
    return {
      id: `demo-${ref}`, title: e.title, ...time, provider: account.provider, connectionId: account.id, calendarId: cal.id, calendarName: cal.name, color: cal.color, attendees: [], reminders: null,
      canEdit: may && mine, canInvite: may, ...e.more, ref, ...(e.rule || e.of ? { series: e.of?.id ?? e.id } : {}), ...(moved ? { moved: true as const } : {}),
    };
  }
  /** every calendar that's shown, between two instants */
  read(fromISO: string, toISO: string): ExternalEvent[] {
    const from = Date.parse(fromISO), to = Date.parse(toISO); if (!(to > from)) return [];
    const first = dayAt(from, this.zone), last = dayAt(to - 1, this.zone), out: ExternalEvent[] = [];
    for (const e of this.events) {
      const a = this.accounts().find((x) => x.id === e.connection), cal = a?.calendars.find((c) => c.id === e.calendar);
      if (!a || !cal || !(a.selected === null ? cal.primary : a.selected.includes(cal.id))) continue;
      for (const day of demoDays(e, addDays(first, -(e.minute === null ? e.length : 1)), last)) {
        if (e.not?.includes(day)) continue;
        const x = this.asEvent(e, day)!;
        if (x.allDay ? x.end > first : Date.parse(x.end) > from && Date.parse(x.start) < to) out.push(x);
      }
    }
    return out.sort((a, b) => a.start.localeCompare(b.start));
  }

  /** the ones that say every word, a year back and ahead: as Google looks, in who's in them and the notes too */
  private look(q: string): ExternalEvent[] {
    const now = this.today.getTime(), year = 395 * 86_400_000, words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const says = (e: ExternalEvent) => { const all = [e.title, e.location, e.description, ...(e.attendees ?? []).flatMap((a) => [a.name, a.email])].join("\n").toLowerCase(); return words.every((w) => all.includes(w)); };
    return fewRepeats(this.read(new Date(now - year).toISOString(), new Date(now + year).toISOString()).filter(says), now, dayAt(now, localZone())).slice(0, 60);
  }

  /* ---- what's done to them ---- */
  private find(ref: string): { e: DemoEvent; day: string } {
    const one = this.events.find((x) => x.id === ref); if (one) return { e: one, day: one.day };
    const cut = ref.lastIndexOf("_"), e = this.events.find((x) => x.id === ref.slice(0, cut)), day = ref.slice(cut + 1);
    if (!e || e.not?.includes(day)) throw Object.assign(new Error("That event isn't in the calendar any more."), { reason: "gone" });
    return { e, day };
  }
  private add(e: DemoEvent): DemoEvent { this.all = [...this.events, e]; return e; }
  private drop(f: (e: DemoEvent) => boolean) { this.all = this.events.filter((e) => !f(e)); }
  private clock(w: EventInput["when"]): Spot {
    if ("day" in w) return { day: w.day, minute: null, length: daysFrom(w.day, w.endDay) + 1 };
    const s = Date.parse(w.start); return { day: dayAt(s, this.zone), minute: minuteAt(s, this.zone), length: Math.round((Date.parse(w.end) - s) / 60_000) };
  }
  /** the one a change is for: a day of a series becomes its own event, and "the ones after it too" a series of its own */
  private pick(ref: string, which: Which): { e: DemoEvent; day: string } {
    const { e, day } = this.find(ref), series = e.rule ? e : e.of && which !== "this" ? this.events.find((x) => x.id === e.of!.id) : undefined;
    if (!series) return { e, day };
    const on = e.rule ? day : e.of!.day;
    if (which === "all" || (which === "following" && on <= series.day)) return { e: series, day: on };
    if (which === "this") {
      series.not = [...(series.not ?? []), day];
      return { e: this.add({ ...series, id: `${series.id}_${day}`, day, rule: null, not: undefined, of: { id: series.id, day }, more: { ...series.more } }), day };
    }
    const r = fields(series.rule!), before = r.COUNT ? demoDays(series, series.day, addDays(on, -1)).length : 0, { UNTIL: _u, COUNT: _c, ...base } = r;
    const next = this.add({ ...series, id: `demo${++this.made}`, day: on, rule: text({ ...base, ...(r.UNTIL ? { UNTIL: r.UNTIL } : {}), ...(r.COUNT ? { COUNT: String(+r.COUNT - before) } : {}) }), not: this.without(series, on), more: { ...series.more } });
    series.rule = text({ ...base, UNTIL: plain(addDays(on, -1)) });
    this.drop((x) => x.of?.id === series.id && x.of.day >= on);
    return { e: next, day: on };
  }
  /** days of a series that are events of their own by now */
  private own = (series: DemoEvent, from = "") => this.events.filter((x) => x.of?.id === series.id && x.of.day >= from);
  /** the days it's still not on once it's made anew: those go back into it */
  private without(series: DemoEvent, from = ""): string[] | undefined { const back = this.own(series, from).map((x) => x.of!.day); return series.not?.filter((d) => d >= from && !back.includes(d)); }
  /** where the series goes: as far as the chosen day does, from where that one stood */
  private asFar(was: { e: DemoEvent; day: string }, to: Spot, which: Which): Spot {
    const series = which === "this" ? undefined : this.events.find((x) => x.id === was.e.of?.id); if (!series) return to;
    const day = addDays(was.e.of!.day, daysFrom(was.e.day, to.day)); if (to.minute === null || was.e.minute === null || series.minute === null) return { ...to, day };
    const at = series.minute + to.minute - was.e.minute, long = series.length + to.length - was.e.length, on = Math.floor(at / 1440);
    return { day: addDays(day, on), minute: at - on * 1440, length: long > 0 ? long : series.length };
  }
  /** (as the server: made anew, or at another time, a series loses what was changed on some of its days, so it's asked first) */
  private sure(action: string, b: Record<string, unknown>, which: Which, was: { e: DemoEvent; day: string }, to?: Spot) {
    const series = was.e.rule ? was.e : this.events.find((x) => x.id === was.e.of?.id), on = was.e.of?.day ?? was.day; if (!series || which === "this" || b.anyway === true) return;
    const cut = which === "following" && on > series.day, rule = (b.event as Partial<EventInput> | undefined)?.repeat, anew = action === "move" ? (b.to as { connection: string }).connection !== series.connection : action === "change" && rule !== null && (cut || this.goes(series, on, rule, to));
    const n = anew ? this.own(series, cut ? on : "").length : 0;
    if (n) throw Object.assign(new Error(`${n} day${n === 1 ? "" : "s"} of this series ${n === 1 ? "was changed by itself. If you go on, it goes" : "were changed by themselves. If you go on, they go"} back to the series' own time and words.`), { reason: "changed_days" });
  }
  private goes(series: DemoEvent, on: string, rule?: string | null, to?: Spot): boolean { return (!!to && (to.day !== on || to.minute !== series.minute)) || (!!rule && rule !== series.rule); }
  private put(e: DemoEvent, day: string, patch: Partial<EventInput>, to = patch.when && this.clock(patch.when)) {
    if (e.rule && (to || patch.repeat)) this.carry(e, day, to?.day ?? day, patch.repeat);
    else if (to) e.day = to.day;
    if (to) { e.minute = to.minute; e.length = to.length; day = to.day; }
    if (patch.title !== undefined) e.title = patch.title || "(no title)";
    if (patch.repeat !== undefined) { e.rule = patch.repeat; if (!patch.repeat) e.day = day; }
    const { title: _t, when: _w, repeat: _r, ...rest } = patch, x = shownAs({ attendees: [], ...e.more } as unknown as ExternalEvent, rest);
    if (rest.meet && !x.join) x.join = { url: "https://meet.google.com/abc-defg-hij", name: "Google Meet" };
    if (rest.people?.length && !x.attendees?.some((p) => p.organizer)) { const me = this.calendar(e.connection, e.calendar)!.account.accountEmail; x.attendees = [{ email: me, name: "", organizer: true, self: true, rsvp: "yes" }, ...(x.attendees ?? []).filter((p) => p.email !== me)]; }
    e.more = x;
    return day;
  }
  /** All of a series goes with one of its days, or by another rule, and the days it's not on with it: as the server has it (calSeries.ts). */
  private carry(e: DemoEvent, from: string, to: string, chosen?: string | null) {
    const old = { day: e.day, rule: e.rule }, r = fields(e.rule!), by = daysFrom(from, to), was = CODES[weekdayOf(from)], now = CODES[weekdayOf(to)], codes = r.BYDAY?.split(",") ?? [], monthly = /^(MONTH|YEAR)LY$/;
    // (on several days a week only the one that was moved goes to another, as Google and Outlook are told)
    const few = codes.length > 1 && codes.includes(was), nth = String(Math.ceil(+to.slice(8) / 7));
    if (by && codes.length) r.BYDAY = [...new Set(codes.map((c) => (c === was ? now : c.endsWith(was) ? `${nth === "5" ? "-1" : nth}${now}` : c)))].join(); else if (by && monthly.test(r.FREQ)) r.BYMONTHDAY = String(+to.slice(8));
    const next = chosen ? fields(chosen) : r, { COUNT: _c, UNTIL: _u, INTERVAL: _i, ...each } = next, months = (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + +to.slice(5, 7) - +from.slice(5, 7);
    const inMonth = (d: string) => { const m = addMonths(`${d.slice(0, 8)}01`, months); return demoDays({ day: m, rule: text(each) }, m, addDays(addMonths(m, 1), -1))[0]; };
    const goes = (d: string) => (!by && !chosen ? d : monthly.test(next.FREQ) && next.FREQ === fields(old.rule!).FREQ ? inMonth(d) : chosen || (few && CODES[weekdayOf(d)] !== was) ? d : addDays(d, by));
    const not = e.not ?? [], there = new Set([to, ...(not.length ? demoDays(old, old.day, addDays([...not].sort().pop()!, 7)) : []).filter((d) => !not.includes(d)).map(goes)]);
    e.not = [...new Set(not.map(goes))].filter((d) => d && !there.has(d));
    if (chosen) { e.day = addDays(e.day, by); return; }
    if (r.UNTIL) r.UNTIL = plain(demoDays(old, old.day, `${r.UNTIL.slice(0, 4)}-${r.UNTIL.slice(4, 6)}-${r.UNTIL.slice(6, 8)}`).map(goes).sort().pop() ?? to);
    e.day = demoDays(old, old.day, addDays(old.day, 6)).map(goes).sort()[0] ?? e.day; e.rule = text(r);
  }
  /** A change taken back, where it's all still as the change left it. */
  private takeBack(b: Back, ref: string, patch: Partial<EventInput>): Record<string, unknown> {
    const e = this.events.find((x) => x.id === b.id), now = e && flat(e), timed = TIMES.some((k) => k in b.left);
    if (!e || Object.keys(b.left).some((k) => b.left[k] !== inWords(k, now![k])) || (timed && (this.own(e).length || e.not?.length))) throw Object.assign(new Error("It has been changed since, so Kanbo left it as it is."), { reason: "changed" });
    const day = patch.when ? this.clock(patch.when).day : this.find(ref).day, more: Record<string, unknown> = { ...e.more };
    for (const k of Object.keys(b.left)) {
      const v = b.put[k];
      if (k === "title" || TIMES.includes(k)) Object.assign(e, { [k]: v });
      // (somebody's answer since then stays)
      else if (k === "attendees") more[k] = (v as ExternalEvent["attendees"])?.map((p) => e.more.attendees?.find((x) => x.email === p.email) ?? p); else if (v === undefined) delete more[k]; else more[k] = v;
    }
    e.more = more;
    return { event: this.answerFor(e, day), series: timed || !!e.rule };
  }
  private answerFor(e: DemoEvent, day: string): ExternalEvent {
    const d = e.rule && !demoDays(e, day, day).length ? demoDays(e, e.day, addDays(e.day, 400))[0] ?? e.day : e.rule ? day : e.day;
    return this.asEvent(e, d)!;
  }
  act(action: string, b: Record<string, unknown>): Record<string, unknown> {
    const which = (b.which ?? "this") as Which, ref = String(b.ref ?? "");
    const into = (connection: unknown, calendar: unknown) => {
      const at = this.calendar(String(connection), String(calendar)); if (!at) throw new Error("That calendar isn't here any more. Choose another.");
      if (!at.account.canWrite || at.cal.canWrite === false) throw new Error("That calendar can only be read.");
      return { connection: at.account.id, calendar: at.cal.id };
    };
    if (action === "find") return { events: this.look(String(b.q ?? "")), warnings: [] };
    if (action === "busy") return { people: (b.emails as string[]).map((email) => this.busy(email, Date.parse(String(b.from)), Date.parse(String(b.to)))) };
    if (action === "made") return { event: null };   // (everything asked of the demo is answered)
    if (action === "create") {
      const input = b.event as EventInput, e = this.add({ id: `demo${++this.made}`, ...into(b.connection, b.calendar), title: input.title || "(no title)", ...this.clock(input.when), rule: input.repeat ?? null, more: {} });
      this.put(e, e.day, { ...input, when: undefined });
      return { event: this.answerFor(e, e.day) };
    }
    const was = this.find(ref);
    if (action === "answer" && which === "following") throw new Error("Answer this one, or all of them.");
    if (action === "event") { const s = was.e.of ? this.events.find((x) => x.id === was.e.of!.id) : was.e; return { event: { ...this.asEvent(was.e, was.day)!, repeat: s?.rule ?? null } }; }
    into(was.e.connection, was.e.calendar);
    if ((action === "delete" || action === "change") && which === "following" && was.e.more.mine) throw new Error(`Only whoever made this meeting can ${action === "delete" ? "end" : "change"} it from a day on. ${action === "delete" ? "Delete" : "Change"} this one, or all of them.`);
    const patch = (b.event ?? {}) as Partial<EventInput>;
    if (action === "change" && b.back) return this.takeBack(b.back as Back, ref, patch);
    const to = patch.when && this.asFar(was, this.clock(patch.when), which);
    this.sure(action, b, which, was, to);
    const e = this.pick(ref, which), cut = which === "following" && e.e !== was.e && e.e.id !== was.e.of?.id;
    if (action === "delete") { this.drop((x) => x === e.e || (which !== "this" && x.of?.id === e.e.id)); return { ok: true }; }
    if (action === "answer") {
      const a = b.answer as Exclude<EventAnswer, "asked">;
      e.e.more = { ...e.e.more, mine: a, attendees: e.e.more.attendees?.map((p) => { const { declined: _d, ...rest } = p; return p.self ? { ...rest, rsvp: a, ...(a === "no" ? { declined: true as const } : {}) } : p; }) };
      return { ok: true, event: this.answerFor(e.e, e.day) };
    }
    const series = which !== "this" || !!e.e.rule;
    if (action === "move") { const to = b.to as { connection: string; calendar: string }, at = into(to.connection, to.calendar);
      // (to another account it's made anew; in the same one its changed days go along)
      if (which !== "this") { if (at.connection === e.e.connection) this.own(e.e).forEach((x) => Object.assign(x, at)); else { e.e.not = this.without(e.e); this.drop((x) => x.of?.id === e.e.id); } }
      Object.assign(e.e, at); return { event: this.answerFor(e.e, e.day), series }; }
    const moves = which !== "this" && !!e.e.rule && (patch.repeat === null || this.goes(e.e, e.day, patch.repeat, to)), whole = !e.e.rule || !(this.own(e.e).length || e.e.not?.length);
    if (moves && patch.repeat !== null) { e.e.not = this.without(e.e); this.drop((x) => x.of?.id === e.e.id); }
    const was0 = flat(e.e), day = this.put(e.e, e.day, patch, to), now = flat(e.e), changed = [...new Set([...Object.keys(was0), ...Object.keys(now)])].filter((k) => inWords(k, was0[k]) !== inWords(k, now[k]));
    // (for the Undo: what was there, and what the change left. A series that moves and had days of its own can't be taken back, nor one that was cut or doesn't repeat any more)
    const before = cut || (moves && (!whole || patch.repeat === null)) ? undefined : { id: e.e.id, put: Object.fromEntries(changed.map((k) => [k, was0[k]])), left: Object.fromEntries(changed.map((k) => [k, inWords(k, now[k])])) };
    return { event: this.answerFor(e.e, day), series: series || !!e.e.rule, ...(before ? { before } : {}) };
  }
  /** Two of the team let their times be seen: the meetings they're in, and some of their own. Nobody else's calendar is shared. */
  private busy(email: string, from: number, to: number) {
    const own: Record<string, [number, number, number][]> = {   // (weekday, from, to)
      "maya@foundrise.example": [[1, 600, 690], [2, 840, 960], [3, 570, 630], [4, 780, 840], [5, 600, 720]],
      "theo@foundrise.example": [[1, 660, 720], [2, 570, 660], [3, 900, 990], [4, 540, 600], [5, 840, 900]],
    };
    const mine = own[email]; if (!mine) return { email, shown: false, busy: [] };
    const busy: { start: number; end: number }[] = this.read(new Date(from).toISOString(), new Date(to).toISOString()).filter((e) => !e.allDay && e.attendees?.some((a) => a.email === email && !a.declined)).map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end) }));
    for (let d = dayAt(from, this.zone); d <= dayAt(to - 1, this.zone); d = addDays(d, 1)) for (const [w, s, z] of mine) if (w === weekdayOf(d)) busy.push({ start: instantOf(d, s, this.zone), end: instantOf(d, z, this.zone) });
    return { email, shown: true, busy: busy.filter((x) => x.end > from && x.start < to).sort((a, b) => a.start - b.start) };
  }
}

/** The demo accounts' events in [startISO, endISO), from the calendars each account shows. */
export const demoCalendarEvents = (startISO: string, endISO: string, accounts: DemoCalendarAccount[], today: Date, todayEvents: CalEvent[]): ExternalEvent[] => new DemoBook(() => accounts, today, todayEvents).read(startISO, endISO);
