/* ============================================================
   KANBO — Calendar: the events the page has, and the changes on their
   way. What Google and Outlook last said is kept by month, and each
   change is laid over it: at once while it's being sent, with their own
   version of the event once it's done, and taken off when it's refused
   (so what was there is back, with whatever was changed after it). A
   month asked for before a change was made, and answered after, gets
   that change laid over it too, so a late answer undoes nothing.
   It outlives the page: going to Today and back shows what was there,
   and a deletion waits for as long as its Undo is offered.
   ============================================================ */
import type { CalendarConnection, CalendarWarning, EventAnswer, ExternalEvent } from "../../data/types";
import { CalendarError } from "../../data/store";
import { pageGoing } from "../pageGoing";
import { calendarKey, eventCalendarKey } from "../calendars";
import { came, online, reasonOf, said, unsent, type calApi, type Send, type Where } from "./api";
import { answering, changing, inCalendar, movingTo, newEvent, removing, type Change } from "./changes";
import { addDays, addMonths, dayAt, instantOf, monthOf } from "./days";
import { calendarOf, eventDays } from "./blocks";
import { sameEmail } from "./people";
import type { Cal, Changed, EventInput, Removal, SendHow } from "./types";

export type CalApi = typeof calApi;
/** a month is read again after this long, while somebody's looking; sooner when they come back to it */
export const OLD_MS = 5 * 60_000, AGAIN_MS = 20_000;
const KEEP = 18;
/** how long something new that may have been made keeps its id, for when the same is asked for again from elsewhere */
const SAME_MS = 10 * 60_000;
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const changed = () => new CalendarError("The others changed in the meantime, and Kanbo can't tell which one this is now. Look at them and try again.", 409, "changed");
/** It may be in another account by now than when this was written (an older message's Undo): the address you have in the first one is nobody's guest there */
const asThere = (p: Partial<EventInput>, from: ExternalEvent, now: ExternalEvent): Partial<EventInput> => (p.people && from.connectionId !== now.connectionId ? { ...p, people: p.people.filter((g) => !from.attendees?.some((a) => a.self && sameEmail(a.email, g.email))) } : p);
const readOnly = () => new CalendarError("Kanbo can only read your calendars for now.", 0, "reconnect");

interface Month {
  events: ExternalEvent[]; warnings: CalendarWarning[]; /** when it was asked for, in steps of `tick` */ begun: number; /** …and on the clock */ at: number;
  /** the calendars that couldn't be read then, and have what was there before: when they were read last */
  last?: Map<string, number>;
}
/** the calendars a reading couldn't reach: one by itself, or all of an account */
const silentIn = (warnings: CalendarWarning[]) => { const out = warnings.filter((w) => !w.cut); return (key: string): boolean => out.some((w) => (w.calendarId ? key === calendarKey(w.connectionId, w.calendarId) : key.startsWith(`${w.connectionId}|`))); };
/** when its calendar was last read for that month (0: not once) */
const readAt = (m: Month | undefined, e: ExternalEvent): number => { if (!m) return 0; const key = eventCalendarKey(e); return silentIn(m.warnings)(key) ? m.last?.get(key) ?? 0 : m.begun; };
interface Op { run: Change; /** done, at this tick: for months asked for before it */ settled?: number; put?: { gone: string[]; event: ExternalEvent | null } }
/** something new that may have been made though no answer came: its id, and in what words and calendars it was asked for */
interface Unsure { key: string; at: number; sent: Map<string, Where> }
type Warn = (e: unknown) => void;

export class CalBook {
  private months = new Map<string, Month>(); private going = new Map<string, number>(); private ops: Op[] = [];
  private tick = 0; private age = 0; private reads = 0; private made = 0; private v = 0; private seen: { v: number; events: ExternalEvent[] } | null = null;
  private lines = new Map<string, Promise<unknown>>(); private wide = new Set<Promise<unknown>>(); private sending = new Set<Promise<unknown>>();
  /** what's on its way for an event, or a series, at this moment */
  private out = new Map<string, Promise<unknown>>();
  /** deletions that can still be taken back, each by what sends it */
  private waiting = new Map<() => void, ExternalEvent>();
  /** by what was asked for, and by the form it was asked for with */
  private unsure = new Map<string, Unsure>();
  /** A series that was changed as a whole, and when (in `tick`s): its days may have other ids since. `into`: the series they may be in by now, since it
   *  was cut in two or went to another calendar, and so on from there. `is`: what all of it is called now that it was in another calendar.
   *  `cut`: it's in two by now, and only for a day that's found can anybody say in which */
  private turned = new Map<string, { at: number; into: string[]; is?: string; cut?: true }>();
  /** An event's newer id: one being made gets its own, and one in another calendar another. It's for what the page had before that: once the old id has
   *  been read again it's an event of its own (a series moved by its own step: Wednesday's id is Wednesday's, whoever had it before) */
  private now = new Map<string, { id: string; at: number }>(); private first = new Map<string, string>();
  private subs = new Set<() => void>(); private zone = "UTC"; private who = ""; private wanted: string[] = []; private beside: string[] = []; private connections: CalendarConnection[] = [];
  cals = new Map<string, Cal>(); writes = false;
  constructor(private api: CalApi, private tell: () => void = () => undefined, private warn: Warn = () => undefined) {}

  /* ---- who's looking, and at what ---- */
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  version = () => this.v;
  private emit() { this.v++; for (const f of [...this.subs]) f(); }
  get syncing() { return this.reads > 0; }
  has = (month: string) => this.months.has(month);
  get warnings(): CalendarWarning[] { return [...new Map([...this.months.values()].sort((a, b) => a.begun - b.begun).flatMap((m) => m.warnings).map((w) => [`${w.connectionId}|${w.calendarId ?? ""}`, w])).values()]; }

  /** the accounts as they are now. Other calendars or permissions: what's here stays up while it's read again */
  open(zone: string, connections: CalendarConnection[]) {
    const who = connections.map((c) => `${c.id}:${c.canWrite}:${c.selectedCalendars?.map((x) => x.id).join() ?? "main"}`).join("|"), same = this.connections.some((c) => connections.some((x) => x.id === c.id));
    this.connections = connections;
    if (zone === this.zone && who === this.who) return;
    if (zone !== this.zone || !same) { this.age++; this.months.clear(); this.ops = this.ops.filter((o) => !o.settled); }
    else for (const m of this.months.values()) m.at = -Infinity;
    this.zone = zone; this.who = who; this.going.clear(); this.emit();
  }
  want(months: string[]) { this.wanted = months; this.renew(OLD_MS); }
  /** months that aren't in view, for as long as somebody asks about them (the days of times that are being offered) */
  also(months: string[]) { this.beside = months; this.renew(OLD_MS); }
  private get all() { return [...new Set([...this.wanted, ...this.beside])]; }
  /** what's on in a month is known: it was read, and by more than no account at all */
  looked = (month: string): boolean => { const m = this.months.get(month), none = (id: string) => m!.warnings.some((w) => w.connectionId === id && !w.calendarId && !w.cut); return !this.connections.length || (!!m && !this.connections.every((c) => none(c.id))); };
  /** reads the months being looked at again, where they're older than this */
  renew(older: number) { if (this.connections.length) for (const m of this.all) { const had = this.months.get(m); if (!this.going.has(m) && (!had || Date.now() - had.at >= older)) void this.load(m); } }
  async refresh() { for (const m of this.months.values()) m.at = -Infinity; if (this.connections.length) await Promise.all(this.all.map((m) => this.load(m))); }

  private async load(month: string) {
    const age = this.age, mine = ++this.made; this.going.set(month, mine); this.reads++; this.emit();
    // (a whole series on its way: read now, its days could be half of each)
    while (this.wide.size) await Promise.allSettled([...this.wide]);
    const begun = ++this.tick, first = `${month}-01`; this.begun.add(begun);
    try {
      const got = await this.api.read(new Date(instantOf(first, 0, this.zone)).toISOString(), new Date(instantOf(addMonths(first, 1), 0, this.zone)).toISOString());
      const had = this.months.get(month);
      if (age === this.age && !(had && had.begun > begun)) {
        // a calendar that couldn't be read this time keeps what it had
        const silent = silentIn(got.warnings), ids = new Set(got.events.map((e) => e.id));
        const before = had && got.warnings.some((w) => !w.cut) ? this.shown(month, had) : [], known = new Map(before.map((e) => [e.id, e]));
        // (one that's in several calendars comes once: now perhaps from another of them, and that isn't a second one)
        const twin = (e: ExternalEvent) => !!e.also && got.events.some((x) => !known.has(x.id) && x.start === e.start && x.title === e.title && e.also!.includes(eventCalendarKey(x)));
        const kept = before.filter((e) => !ids.has(e.id) && silent(eventCalendarKey(e)) && !twin(e));
        const events = got.events.map((e) => { const more = known.get(e.id)?.also?.filter((k) => silent(k) && !e.also?.includes(k)); return more?.length ? { ...e, also: [...(e.also ?? []), ...more] } : e; });
        this.months.set(month, { events: [...events, ...kept], warnings: got.warnings, begun, at: Date.now(), ...(kept.length ? { last: new Map(kept.map((e) => [eventCalendarKey(e), readAt(had, e)])) } : {}) });
        for (const id of ids) if (this.now.get(id)?.at! < begun) this.now.delete(id);
        if (this.months.size > KEEP) for (const m of [...this.months.keys()].filter((x) => !this.all.includes(x)).slice(0, this.months.size - KEEP)) this.months.delete(m);
      }
    } catch (e) {
      this.warn(e);
      if (age === this.age && !this.months.has(month)) this.months.set(month, { events: [], begun, at: -Infinity, warnings: this.connections.map((c) => ({ connectionId: c.id, provider: c.provider, accountEmail: c.accountEmail, reason: "unavailable" as const })) });
    } finally {
      this.reads--; this.begun.delete(begun); if (this.going.get(month) === mine) this.going.delete(month);
      this.tidy(); this.emit();
    }
  }
  /** the readings under way */
  private begun = new Set<number>();
  /** a change that every month was read after, with every calendar, is in all of them */
  private tidy() { const from = [...[...this.months.values()].flatMap((m) => [m.begun, ...(m.last?.values() ?? [])]), ...this.begun]; this.ops = this.ops.filter((o) => !o.settled || from.some((b) => b < o.settled!)); }

  /* ---- what there is ---- */
  private shown(month: string, m: Month): ExternalEvent[] {
    let all = m.events;
    for (const o of this.ops) if (o.settled && m.begun < o.settled) {
      all = o.run(all);
      if (o.put) {
        const { gone, event } = o.put, had = all.some((e) => gone.includes(e.id) || e.id === event?.id);
        // (the day that had the new id before, as the series moved by its own step: it stays in sight under the one that's free now, until it's read)
        all = all.flatMap((e) => (gone.includes(e.id) ? [] : e.id !== event?.id ? [e] : e.series && Date.parse(e.start) !== Date.parse(event.start) ? [{ ...e, id: gone[0] }] : []));
        if (event && (had || this.touches(event, month))) all = [...all, event];
      }
    }
    return all;
  }
  private touches(e: ExternalEvent, month: string): boolean {
    const d = e.allDay ? eventDays(e) : { first: dayAt(Date.parse(e.start), this.zone), last: dayAt(Date.parse(e.end), this.zone) };
    return monthOf(addDays(d.first, -1)) <= month && monthOf(addDays(d.last, 1)) >= month;
  }
  /** A day of a series that was changed as a whole after this month was read, and it stands in another month now that was read since: that one says
   *  itself what's there, under the ids they have by now */
  private toldBy(m: Month, e: ExternalEvent): boolean { const at = e.series && this.turned.get(e.series)?.at; return !!at && readAt(m, e) <= at && readAt(this.months.get(monthOf(this.dayOf(e))), e) > at; }
  get events(): ExternalEvent[] {
    if (this.seen?.v === this.v) return this.seen.events;
    const ids = new Set(this.connections.map((c) => c.id)), all = new Map<string, ExternalEvent>();
    for (const [month, m] of [...this.months].sort((a, b) => a[1].begun - b[1].begun)) for (const e of this.shown(month, m)) if (!this.toldBy(m, e)) all.set(e.id, e);
    let events = [...all.values()];
    for (const o of this.ops) if (!o.settled) events = o.run(events);
    events = events.filter((e) => ids.has(e.connectionId ?? e.provider));
    this.seen = { v: this.v, events };
    return events;
  }
  private dayOf = (e: ExternalEvent): string => (e.allDay ? e.start.slice(0, 10) : dayAt(Date.parse(e.start), this.zone));
  /** One of these, as it is by now. In a series that was changed as a whole an id alone settles nothing, since it may be another day's by now: it's the
   *  one that's at the same time, by its id first. Only then by what its id became, or by the same id on the same day (it stood at a time of its own). */
  private among(all: ExternalEvent[], e: ExternalEvent, notes = true): ExternalEvent | undefined {
    const turned = e.series && this.turned.get(e.series), it = all.find((x) => x.id === e.id), same = (x: ExternalEvent) => x.allDay === e.allDay && Date.parse(x.start) === Date.parse(e.start), by = () => { const id = this.real(e.id); return id === e.id ? undefined : all.find((x) => x.id === id); };
    if (!turned) return by() ?? it;
    return (it && same(it) ? it : all.find((x) => x.series && (x.series === e.series || turned.into.includes(x.series)) && x.connectionId === e.connectionId && x.calendarId === e.calendarId && same(x))) ?? (notes ? by() : undefined) ?? (it && this.dayOf(it) === this.dayOf(e) ? it : undefined);
  }
  /** What a change is laid over: the event under the id it has there (none: then it shows on no other, as where it's for a series it isn't in any more).
   *  A month from before the series was changed has its days under the ids they had then, so what an id became says nothing about those */
  private asIn = (all: ExternalEvent[], e: ExternalEvent, many = false): ExternalEvent => { const it = this.among(all, e, false); return { ...e, id: many && it && !it.series ? "" : it?.id ?? (e.series && this.turned.has(e.series) ? "" : this.real(e.id)) }; };
  private real(id: string): string { for (let n = this.now.get(id); n; n = this.now.get(id)) id = n.id; return id; }
  /** An event as Google or Outlook last had it: what a change is sent with. Of a series that was changed as a whole only what was read since counts, and
   *  what came with an answer: under an id from before, a change would be for another day. undefined: nobody can tell which one it is now */
  private find(e: ExternalEvent): ExternalEvent | undefined { return this.among(this.known(e), e) ?? (e.series && this.turned.has(e.series) ? undefined : { ...e, id: this.real(e.id) }); }
  /** what counts for it: all that was read, and answered. In a series that was changed as a whole only what was since */
  private known(e: ExternalEvent): ExternalEvent[] {
    const from = (e.series && this.turned.get(e.series)?.at) || 0, read = [...this.months].filter(([, m]) => m.begun > from).sort((a, b) => b[1].begun - a[1].begun).flatMap(([month, m]) => this.shown(month, m).filter((x) => readAt(m, x) > from));
    return [...read, ...this.ops.flatMap((o) => (o.put?.event && o.settled! > from ? [o.put.event] : [])).reverse()];
  }
  private current(e: ExternalEvent): ExternalEvent {
    const it = this.find(e); if (it) return it;
    // (it couldn't be read since: nobody changed it, and there's another try)
    throw this.unread(e) ? said(null) : changed();
  }
  /** The one that's sent for a change. For more than one of a series that's one of them still: the day itself may be gone since, or be by itself by now
   *  (it was in another calendar for a while). `any`: each of them will do then. Otherwise nobody can tell what was meant for the others */
  private one(e: ExternalEvent, how: SendHow | undefined, any: boolean): ExternalEvent {
    if (!e.series || !how?.which || how.which === "this") return this.current(e);
    const all = this.known(e), t = this.turned.get(e.series), its = t?.is ?? e.series, it = this.among(all, e); if (it?.series) return it;
    // (from a month that wasn't read nobody can say that it's gone. And where its series was cut in two since, another one may be of the other half)
    const gone = !!it || readAt(this.months.get(monthOf(this.dayOf(e))), e) > (t?.at ?? 0), other = gone && !t?.cut ? all.find((x) => x.series === its && x.connectionId === e.connectionId && x.calendarId === e.calendarId) : undefined;
    if (any && how.which === "all") { if (other) return other; /* (its id is the series' own) */ if (e.whole && its === e.series) return e; }
    const now = this.current(e); if ((other || t?.cut) && !now.series) throw changed(); return now;
  }
  /** the month this one is in, where its series was changed as a whole since that was read */
  private unread(e: ExternalEvent): string | undefined { const at = e.series && this.turned.get(e.series)?.at, month = monthOf(this.dayOf(e)); return at && !this.find(e) && !(readAt(this.months.get(month), e) > at) ? month : undefined; }
  /** (the answer to a change doesn't say what its calendar is called, or its colour. And one that's the series itself belongs to it) */
  private named(got: ExternalEvent, was?: ExternalEvent): ExternalEvent {
    const e = got.whole ? { ...got, series: got.ref } : got;
    const c = calendarOf(e, this.cals), also = was?.also ? { also: was.also } : {}; if (c) return { ...inCalendar(e, c), calendarId: e.calendarId, ...also };
    return { ...e, ...also, calendarName: e.calendarName ?? was?.calendarName, color: e.color ?? (was?.ownColor ? undefined : was?.color) };
  }

  /* ---- changes ---- */
  private lay(run: Change): Op { const o: Op = { run }; this.ops.push(o); this.emit(); return o; }
  private done(o: Op, put: Op["put"], rest: Change = (x) => x) {
    // (the series itself is never shown as one of its days: done to that one alone, it would be done to all of them)
    if (put?.event?.whole) put = { ...put, event: null };
    o.settled = ++this.tick; o.put = put; o.run = rest;
    this.ops = [...this.ops.filter((x) => x !== o), o];   // (the newest answer is laid on last)
    const id = put?.event?.id; if (id) this.now.delete(id);   // (moved and moved back: it has its old id again)
    if (id) for (const g of put!.gone) if (g !== id) { this.now.set(g, { id, at: o.settled }); this.first.set(id, this.first.get(g) ?? g); }
    this.tidy(); this.emit(); this.tell();
  }
  private refused(o: Op, e: unknown): Error {
    this.ops = this.ops.filter((x) => x !== o); this.emit();
    // (no answer: it may have been done all the same)
    const x = came(e), why = reasonOf(x); if (why === "changed" || why === "gone" || why === "unavailable") void this.refresh();
    return x;
  }
  private lineOf(e: ExternalEvent): string { const t = e.series && this.turned.get(e.series); return e.series ? (t && (this.find(e)?.series || t.is)) || e.series : this.first.get(e.id) ?? e.id; }
  /** One after the other for the same event, or the same series: each is sent with what the one before it was answered.
   *  `wide`: it's for more than one of them, so nothing is read while it's on its way, and everything straight after it. */
  private line<T>(e: ExternalEvent, wide: boolean, send: () => Promise<{ out: T; again: boolean }>): Promise<T> {
    const key = this.lineOf(e);
    const go = (): Promise<{ out: T; again: boolean }> => { const first = this.unread(e); return first ? this.load(first).then(start) : start(); };
    const start = () => { const p = send(); if (wide) { this.wide.add(p); const off = () => { this.wide.delete(p); }; p.then(off, off); } return p; };
    const before = this.lines.get(key), sent = before ? before.then(go) : go();
    this.sending.add(sent); this.out.set(key, sent); const off = () => { this.sending.delete(sent); if (this.out.get(key) === sent) this.out.delete(key); }; sent.then(off, off);
    const line = sent.then(({ again }) => (again ? this.refresh() : undefined), () => undefined).then(() => { if (this.lines.get(key) === line) this.lines.delete(key); });
    this.lines.set(key, line);
    return sent.then((r) => r.out);
  }
  private check() { if (!this.writes) throw readOnly(); }
  /** Something for more than one of a series is next: a deletion of any of them that could still be taken back goes first. Afterwards its
   *  day has another id, or is in another series, and nobody could find it there. */
  private settle(e: ExternalEvent) { const same = (x: ExternalEvent) => x.connectionId === e.connectionId && !!x.series && (x.series === e.series || this.turned.get(x.series)?.into.includes(e.series!)); for (const [now, x] of [...this.waiting]) if (same(x)) now(); }
  /** out: null when no answer came, and it may have been done all the same */
  private turn(was: ExternalEvent, out: ExternalEvent | null, moved = false) {
    const s = was.series, at = ++this.tick, to = out?.series !== s ? out?.series : undefined; if (!s) return; if (!this.turned.has(s)) this.turned.set(s, { at, into: [] });
    // (and for whoever still has one of a series it came out of)
    for (const [id, t] of this.turned) if (id === s || t.into.includes(s)) { t.at = at; if (to) { t.into.push(to); if (!moved) t.cut = true; else if (id === s || t.is === s) t.is = to; } }
  }
  /** refused, or there was no answer: then it may be done, or half done. (Where nothing was sent the days are what they were) */
  private failed(o: Op, e: ExternalEvent, many: boolean, x: unknown): Error { const no = came(x); if (many && reasonOf(no) === "unavailable" && !unsent(no)) this.turn(e, null); return this.refused(o, x); }

  /** form: the id of what's being filled in. Sent again with it after no answer, in whatever words, it's the same event */
  async create(cal: Cal, input: EventInput, how?: SendHow, form?: string): Promise<ExternalEvent> {
    this.check();
    const id = `new-${++this.made}`, e = newEvent(id, cal, input), o = this.lay((all) => [...all, e]);
    // asked for again because no answer came, it goes under the same id: then it can't be made twice
    const what = JSON.stringify([cal.key, input]), same = this.unsure.get(what), it: Unsure = (form && this.unsure.get(form)) || (same && Date.now() - same.at < SAME_MS ? same : { key: form ?? newKey(), at: 0, sent: new Map() });
    this.forget(it); this.unsure.delete(what);
    // (and where it may be in other words, those are put right: by itself the same id would only say that it's there)
    const tried = [...it.sent.keys()].some((w) => w !== what) ? [...new Map([...it.sent.values()].map((c) => [c.key, c])).values()].slice(-8) : undefined;
    return this.line(e, false, async () => {
      try { const out = this.named(await this.api.create(cal, input, how, it.key, tried), e); this.done(o, out.whole ? { gone: [], event: e } : { gone: [id], event: out }); return { out, again: !!input.repeat || !!tried }; }
      catch (x) {
        const no = this.refused(o, x); if (reasonOf(no) === "unavailable") { it.sent.set(what, cal); it.at = Date.now(); }
        if (it.sent.size) for (const k of [...it.sent.keys(), ...(form ? [form] : [])]) this.unsure.set(k, it);
        throw no;
      }
    });
  }
  private forget(it: Unsure) { for (const [k, u] of [...this.unsure]) if (u === it) this.unsure.delete(k); }
  /** Something new whose answer never came: is it there after all? null: nothing was sent for that form that could be.
   *  (Found, its id is still kept for a while: gone on with in other words, it's put right and not made twice.)
   *  to: the calendars it was sent to, as the form kept them. The page has been loaded again since, and they go along from here on. */
  madeFor(form: string, to: string[] = []): Promise<ExternalEvent | null> | null {
    if (to.length && !this.unsure.has(form)) this.unsure.set(form, { key: form, at: Date.now(), sent: new Map(to.map((key) => { const cut = key.indexOf("|"); return [`${form} ${key}`, { key, connectionId: key.slice(0, cut), calendarId: key.slice(cut + 1) }]; })) });
    const it = this.unsure.get(form); if (!it?.sent.size) return null;
    return this.api.made(it.key, [...new Map([...it.sent.values()].map((c) => [c.key, c])).values()].slice(-8)).then((got) => { if (got) void this.refresh(); return got && this.named(got); });
  }
  async change(e: ExternalEvent, patch: Partial<EventInput>, how?: SendHow): Promise<Changed> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", seen = many ? this.events : undefined, run: Change = (all) => changing(this.asIn(all, e, many), patch, how?.which, this.zone, seen)(all); if (many) this.settle(e); const o = this.lay(run);
    return this.line(e, many, async () => {
      let was = e;
      try {
        was = this.one(e, how, !!how?.back || (!patch.when && patch.repeat === undefined));
        // (an Undo goes into the event, or the series, as it's called now: in another calendar for a while, it came back under another id)
        const r = await this.api.change(was, asThere(patch, e, was), how?.back ? { ...how, back: { ...how.back, id: (many ? was.series : undefined) ?? was.ref } } : how), out = this.named(r.event, was); if (many) this.turn(was, out); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out: r.before ? { ...out, before: r.before } : out, again: many || r.series || patch.repeat !== undefined };
      } catch (x) { throw this.failed(o, was, many, x); }
    });
  }
  async moveTo(e: ExternalEvent, to: Cal, how?: SendHow): Promise<ExternalEvent> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => movingTo(this.asIn(all, e, many), to, how?.which)(all); if (many) this.settle(e); const o = this.lay(run);
    return this.line(e, many, async () => {
      let was = e;
      try { was = this.one(e, how, true); const r = await this.api.move(was, to, how), out = this.named(r.event, { ...was, also: undefined, calendarName: to.name, color: to.color }); if (many) this.turn(was, out, how?.which === "all"); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out, again: many || r.series }; } catch (x) { throw this.failed(o, was, many, x); }
    });
  }
  async answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, how?: SendHow & { note?: string }): Promise<void> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => answering(this.asIn(all, e, many), a, how?.which)(all), o = this.lay(run);
    return this.line(e, many, async () => {
      // (an answer for the whole series comes back as the series: the one on the page is the page's)
      try { const was = this.one(e, how, true), got = this.named(await this.api.answer(was, a, how), was); this.done(o, many ? undefined : { gone: [was.id], event: got }, many ? run : undefined); return { out: undefined, again: many }; } catch (x) { throw this.refused(o, x); }
    });
  }
  remove(e: ExternalEvent, how?: SendHow & { note?: string }): Removal {
    if (!this.writes) { const sent = Promise.reject(readOnly()); sent.catch(() => undefined); return { undo: () => false, now: () => undefined, sent }; }
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => removing(this.asIn(all, e, many), how?.which)(all); if (many) this.settle(e); const o = this.lay(run);
    let open = true, ok!: () => void, no!: (x: unknown) => void, ready: Send | null = null;
    const sent = new Promise<void>((a, b) => { ok = a; no = b; }); sent.catch(() => undefined);
    // (looked up now: there's no time for it while the page is closing)
    void this.api.sender().then((s) => { ready = s; }, () => undefined);
    const close = () => { open = false; this.waiting.delete(now); if (!this.waiting.size) this.listen(false); };
    const send = async (leaving: boolean, alone = false) => {
      // (alone: a change of it is still on its way, so its version is another one by then, and the page won't be there to hear that it was refused)
      try { const was = this.one(e, how, true), s = ready ?? await this.api.sender(); if (!leaving) online(); await s("delete", this.api.removal(alone ? { ...was, etag: undefined } : was, how), leaving); this.done(o, { gone: [was.id], event: null }, many ? run : undefined); ok(); return { out: undefined, again: many }; } catch (x) { const w = this.refused(o, x); no(w); throw w; }
    };
    const now = () => {
      if (!open) return; close(); const key = this.lineOf(e);
      const goes = (pageGoing() || document.visibilityState === "hidden") && ready && this.find(e)?.ref;
      (goes && this.lines.has(key) ? send(true, this.out.has(key)) : this.line(e, many, () => send(!!goes))).catch((x) => no(x));
    };
    this.waiting.set(now, e); if (this.waiting.size === 1) this.listen(true);
    return { sent, now, undo: () => { if (!open) return false; close(); this.ops = this.ops.filter((x) => x !== o); this.emit(); ok(); return true; } };
  }
  /** the page is closing: what was still waiting to be deleted goes now */
  leave = () => { for (const now of [...this.waiting.keys()]) now(); };
  /** somebody is signing out: the same, and what's on its way is waited for (lib/cal/atSignOut) */
  finish = async (): Promise<void> => { this.leave(); await Promise.allSettled([...this.sending]); };
  // (out of sight a page may be closed without another word, and nobody is looking at the Undo)
  private hidden = () => { if (document.visibilityState === "hidden") this.leave(); };
  private listen(on: boolean) {
    if (on) { window.addEventListener("pagehide", this.leave); document.addEventListener("visibilitychange", this.hidden); }
    else { window.removeEventListener("pagehide", this.leave); document.removeEventListener("visibilitychange", this.hidden); }
  }

  /** everything about one event, and the page has it from then on */
  async details(e: ExternalEvent): Promise<ExternalEvent> {
    const was = this.find(e);
    // (under its old id it may be another day by now: it's gone, as far as anybody can say)
    if (!was) { const no = this.unread(e) ? said(null) : new CalendarError("That event isn't there any more.", 404, "gone"); void this.refresh(); throw no; }
    if (!this.writes || !was.ref) return e;
    const begun = ++this.tick, age = this.age;
    try {
      const out = this.named(await this.api.one(was), was), newer = this.ops.some((o) => (o.settled ?? Infinity) > begun && (!o.put || o.put.gone.includes(out.id) || o.put.event?.id === out.id)) || [...this.months.values()].some((m) => m.begun > begun);
      if (age === this.age && !newer) { this.ops.push({ run: (x) => x, settled: ++this.tick, put: { gone: [was.id], event: out } }); this.emit(); }
      return out;
    } catch (x) { if (reasonOf(x) === "gone") void this.refresh(); throw said(x); }
  }
}
