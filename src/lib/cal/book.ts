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
import { reasonOf, said, type calApi, type Send, type Where } from "./api";
import { answering, changing, inCalendar, movingTo, newEvent, removing, type Change } from "./changes";
import { addDays, addMonths, dayAt, instantOf, monthOf } from "./days";
import { calendarOf, eventDays } from "./blocks";
import type { Cal, Changed, EventInput, Removal, SendHow } from "./types";

export type CalApi = typeof calApi;
/** a month is read again after this long, while somebody's looking; sooner when they come back to it */
export const OLD_MS = 5 * 60_000, AGAIN_MS = 20_000;
const KEEP = 18;
/** how long something new that may have been made keeps its id, for when the same is asked for again from elsewhere */
const SAME_MS = 10 * 60_000;
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const readOnly = () => new CalendarError("Kanbo can only read your calendars for now.", 0, "reconnect");

interface Month { events: ExternalEvent[]; warnings: CalendarWarning[]; /** when it was asked for, in steps of `tick` */ begun: number; /** …and on the clock */ at: number }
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
  /** a series that was changed as a whole: its days may have other ids since. The one that came back with the answer, and the series that one is in */
  private turned = new Map<string, { id: string; into?: string }>();
  /** an event's newer id: one being made gets its own, and one in another calendar another */
  private now = new Map<string, string>(); private first = new Map<string, string>();
  private subs = new Set<() => void>(); private zone = "UTC"; private who = ""; private wanted: string[] = []; private connections: CalendarConnection[] = [];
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
  /** reads the months being looked at again, where they're older than this */
  renew(older: number) { if (this.connections.length) for (const m of this.wanted) { const had = this.months.get(m); if (!this.going.has(m) && (!had || Date.now() - had.at >= older)) void this.load(m); } }
  async refresh() { for (const m of this.months.values()) m.at = -Infinity; if (this.connections.length) await Promise.all(this.wanted.map((m) => this.load(m))); }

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
        const out = got.warnings.filter((w) => !w.cut), ids = new Set(got.events.map((e) => e.id));
        const silent = (key: string) => out.some((w) => (w.calendarId ? key === calendarKey(w.connectionId, w.calendarId) : key.startsWith(`${w.connectionId}|`)));
        const before = had && out.length ? this.shown(month, had) : [], known = new Map(before.map((e) => [e.id, e]));
        // (one that's in several calendars comes once: now perhaps from another of them, and that isn't a second one)
        const twin = (e: ExternalEvent) => !!e.also && got.events.some((x) => !known.has(x.id) && x.start === e.start && x.title === e.title && e.also!.includes(eventCalendarKey(x)));
        const kept = before.filter((e) => !ids.has(e.id) && silent(eventCalendarKey(e)) && !twin(e));
        const events = got.events.map((e) => { const more = known.get(e.id)?.also?.filter((k) => silent(k) && !e.also?.includes(k)); return more?.length ? { ...e, also: [...(e.also ?? []), ...more] } : e; });
        this.months.set(month, { events: [...events, ...kept], warnings: got.warnings, begun, at: Date.now() });
        if (this.months.size > KEEP) for (const m of [...this.months.keys()].filter((x) => !this.wanted.includes(x)).slice(0, this.months.size - KEEP)) this.months.delete(m);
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
  /** a change that every month was read after is in all of them */
  private tidy() { const from = [...[...this.months.values()].map((m) => m.begun), ...this.begun]; this.ops = this.ops.filter((o) => !o.settled || from.some((b) => b < o.settled!)); }

  /* ---- what there is ---- */
  private shown(month: string, m: Month): ExternalEvent[] {
    let all = m.events;
    for (const o of this.ops) if (o.settled && m.begun < o.settled) {
      all = o.run(all);
      if (o.put) {
        const { gone, event } = o.put, had = all.some((e) => gone.includes(e.id) || e.id === event?.id);
        all = all.filter((e) => !gone.includes(e.id) && e.id !== event?.id);
        if (event && (had || this.touches(event, month))) all = [...all, event];
      }
    }
    return all;
  }
  private touches(e: ExternalEvent, month: string): boolean {
    const d = e.allDay ? eventDays(e) : { first: dayAt(Date.parse(e.start), this.zone), last: dayAt(Date.parse(e.end), this.zone) };
    return monthOf(addDays(d.first, -1)) <= month && monthOf(addDays(d.last, 1)) >= month;
  }
  get events(): ExternalEvent[] {
    if (this.seen?.v === this.v) return this.seen.events;
    const ids = new Set(this.connections.map((c) => c.id)), all = new Map<string, ExternalEvent>();
    for (const [month, m] of [...this.months].sort((a, b) => a[1].begun - b[1].begun)) for (const e of this.shown(month, m)) all.set(e.id, e);
    let events = [...all.values()];
    for (const o of this.ops) if (!o.settled) events = o.run(events);
    events = events.filter((e) => ids.has(e.connectionId ?? e.provider));
    this.seen = { v: this.v, events };
    return events;
  }
  /** One of these, as it is by now. A series changed as a whole gives its days other ids: then it's the one at the same time. */
  private among(all: ExternalEvent[], e: ExternalEvent): ExternalEvent | undefined {
    const id = this.real(e.id), it = all.find((x) => x.id === id), turned = e.series && this.turned.get(e.series);
    return it ?? (turned ? all.find((x) => x.series && (x.series === e.series || x.series === turned.into) && x.connectionId === e.connectionId && x.calendarId === e.calendarId && x.allDay === e.allDay && Date.parse(x.start) === Date.parse(e.start)) : undefined);
  }
  /** what a change is laid over: the event under the id it has there */
  private asIn = (all: ExternalEvent[], e: ExternalEvent): ExternalEvent => ({ ...e, id: this.among(all, e)?.id ?? this.real(e.id) });
  private real(id: string): string { for (let n = this.now.get(id); n; n = this.now.get(id)) id = n; return id; }
  /** an event as Google or Outlook last had it: what a change is sent with */
  private current(e: ExternalEvent, sending = false): ExternalEvent {
    const id = this.real(e.id);
    for (const [month, m] of [...this.months].sort((a, b) => b[1].begun - a[1].begun)) { const x = this.among(this.shown(month, m), e); if (x) return x; }
    const put = this.ops.find((x) => x.put?.event?.id === id)?.put?.event; if (put) return put;
    // (under an id from before, the calendar would say that it's gone, and a deletion would count as done while the day is still there)
    const turned = sending && e.series && this.turned.get(e.series); if (turned && turned.id !== id) throw new CalendarError("The others changed in the meantime, and Kanbo can't tell which one this is now. Look at them and try again.", 409, "changed");
    return { ...e, id };
  }
  /** (the answer to a change doesn't say what its calendar is called, or its colour) */
  private named(e: ExternalEvent, was?: ExternalEvent): ExternalEvent {
    const c = calendarOf(e, this.cals), also = was?.also ? { also: was.also } : {}; if (c) return { ...inCalendar(e, c), calendarId: e.calendarId, ...also };
    return { ...e, ...also, calendarName: e.calendarName ?? was?.calendarName, color: e.color ?? (was?.ownColor ? undefined : was?.color) };
  }

  /* ---- changes ---- */
  private lay(run: Change): Op { const o: Op = { run }; this.ops.push(o); this.emit(); return o; }
  private done(o: Op, put: Op["put"], rest: Change = (x) => x) {
    o.settled = ++this.tick; o.put = put; o.run = rest;
    this.ops = [...this.ops.filter((x) => x !== o), o];   // (the newest answer is laid on last)
    const id = put?.event?.id; if (id) this.now.delete(id);   // (moved and moved back: it has its old id again)
    if (id) for (const g of put!.gone) if (g !== id) { this.now.set(g, id); this.first.set(id, this.first.get(g) ?? g); }
    this.tidy(); this.emit(); this.tell();
  }
  private refused(o: Op, e: unknown): Error {
    this.ops = this.ops.filter((x) => x !== o); this.emit();
    // (no answer: it may have been done all the same)
    const x = said(e), why = reasonOf(x); if (why === "changed" || why === "gone" || why === "unavailable") void this.refresh();
    return x;
  }
  private lineOf(e: ExternalEvent): string { return e.series ? (this.turned.has(e.series) && this.current(e).series) || e.series : this.first.get(e.id) ?? e.id; }
  /** One after the other for the same event, or the same series: each is sent with what the one before it was answered.
   *  `wide`: it's for more than one of them, so nothing is read while it's on its way, and everything straight after it. */
  private line<T>(e: ExternalEvent, wide: boolean, send: () => Promise<{ out: T; again: boolean }>): Promise<T> {
    const key = this.lineOf(e);
    const go = () => { const p = send(); if (wide) { this.wide.add(p); const off = () => { this.wide.delete(p); }; p.then(off, off); } return p; };
    const before = this.lines.get(key), sent = before ? before.then(go) : go();
    this.sending.add(sent); this.out.set(key, sent); const off = () => { this.sending.delete(sent); if (this.out.get(key) === sent) this.out.delete(key); }; sent.then(off, off);
    const line = sent.then(({ again }) => (again ? this.refresh() : undefined), () => undefined).then(() => { if (this.lines.get(key) === line) this.lines.delete(key); });
    this.lines.set(key, line);
    return sent.then((r) => r.out);
  }
  private check() { if (!this.writes) throw readOnly(); }
  /** Something for more than one of a series is next: a deletion of any of them that could still be taken back goes first. Afterwards its
   *  day has another id, or is in another series, and nobody could find it there. */
  private settle(e: ExternalEvent) { const same = (x: ExternalEvent) => x.connectionId === e.connectionId && !!x.series && (x.series === e.series || this.turned.get(x.series)?.into === e.series); for (const [now, x] of [...this.waiting]) if (same(x)) now(); }
  /** out: null when no answer came, and it may have been done all the same */
  private turn(was: ExternalEvent, out: ExternalEvent | null) { if (was.series) this.turned.set(was.series, { ...this.turned.get(was.series), id: out?.id ?? "", ...(out?.series && out.series !== was.series ? { into: out.series } : {}) }); }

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
      try { const out = this.named(await this.api.create(cal, input, how, it.key, tried), e); this.done(o, { gone: [id], event: out }); return { out, again: !!input.repeat || !!tried }; }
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
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => changing(this.asIn(all, e), patch, how?.which, this.zone)(all); if (many) this.settle(e); const o = this.lay(run);
    return this.line(e, many, async () => {
      try { const was = this.current(e, true), r = await this.api.change(was, patch, how), out = this.named(r.event, was); if (many) this.turn(was, out); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out: r.before ? { ...out, before: r.before } : out, again: many || r.series || patch.repeat !== undefined }; } catch (x) { if (many && reasonOf(said(x)) === "unavailable") this.turn(e, null); throw this.refused(o, x); }
    });
  }
  async moveTo(e: ExternalEvent, to: Cal, how?: SendHow): Promise<ExternalEvent> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => movingTo(this.asIn(all, e), to, how?.which)(all); if (many) this.settle(e); const o = this.lay(run);
    return this.line(e, many, async () => {
      try { const was = this.current(e, true), r = await this.api.move(was, to, how), out = this.named(r.event, { ...was, also: undefined, calendarName: to.name, color: to.color }); if (many) this.turn(was, out); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out, again: many || r.series }; } catch (x) { if (many && reasonOf(said(x)) === "unavailable") this.turn(e, null); throw this.refused(o, x); }
    });
  }
  async answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, how?: SendHow & { note?: string }): Promise<void> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => answering(this.asIn(all, e), a, how?.which)(all), o = this.lay(run);
    return this.line(e, many, async () => {
      // (an answer for the whole series comes back as the series: the one on the page is the page's)
      try { const was = this.current(e, true), got = this.named(await this.api.answer(was, a, how), was); this.done(o, many ? undefined : { gone: [was.id], event: got }, many ? run : undefined); return { out: undefined, again: many }; } catch (x) { throw this.refused(o, x); }
    });
  }
  remove(e: ExternalEvent, how?: SendHow & { note?: string }): Removal {
    if (!this.writes) { const sent = Promise.reject(readOnly()); sent.catch(() => undefined); return { undo: () => false, now: () => undefined, sent }; }
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => removing(this.asIn(all, e), how?.which)(all); if (many) this.settle(e); const o = this.lay(run);
    let open = true, ok!: () => void, no!: (x: unknown) => void, ready: Send | null = null;
    const sent = new Promise<void>((a, b) => { ok = a; no = b; }); sent.catch(() => undefined);
    // (looked up now: there's no time for it while the page is closing)
    void this.api.sender().then((s) => { ready = s; }, () => undefined);
    const close = () => { open = false; this.waiting.delete(now); if (!this.waiting.size) this.listen(false); };
    const send = async (leaving: boolean, alone = false) => {
      // (alone: a change of it is still on its way, so its version is another one by then, and the page won't be there to hear that it was refused)
      try { const was = this.current(e, true), s = ready ?? await this.api.sender(); await s("delete", this.api.removal(alone ? { ...was, etag: undefined } : was, how), leaving); this.done(o, { gone: [was.id], event: null }, many ? run : undefined); ok(); return { out: undefined, again: many }; } catch (x) { const w = this.refused(o, x); no(w); throw w; }
    };
    const now = () => {
      if (!open) return; close(); const key = this.lineOf(e);
      const goes = (pageGoing() || document.visibilityState === "hidden") && ready && this.current(e).ref;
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
    const was = this.current(e); if (!this.writes || !was.ref) return e;
    const begun = ++this.tick, age = this.age;
    try {
      const out = this.named(await this.api.one(was), was), newer = this.ops.some((o) => (o.settled ?? Infinity) > begun && (!o.put || o.put.gone.includes(out.id) || o.put.event?.id === out.id)) || [...this.months.values()].some((m) => m.begun > begun);
      if (age === this.age && !newer) { this.ops.push({ run: (x) => x, settled: ++this.tick, put: { gone: [was.id], event: out } }); this.emit(); }
      return out;
    } catch (x) { if (reasonOf(x) === "gone") void this.refresh(); throw said(x); }
  }
}
