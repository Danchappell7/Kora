/* ============================================================
   KANBO — Calendar: the events the page has, and the changes on their
   way. What Google and Outlook last said is kept by month, and each
   change is laid over it: at once while it's being sent, with their own
   version of the event once it's done, and taken off when it's refused
   (so what was there is back, with whatever was changed after it). A
   month asked for before a change was made, and answered after, gets
   that change laid over it too, so a late answer undoes nothing.
   It outlives the page: going to Today and back shows what was there,
   and a deletion still has its few seconds.
   ============================================================ */
import type { CalendarConnection, CalendarWarning, EventAnswer, ExternalEvent } from "../../data/types";
import { CalendarError } from "../../data/store";
import { calendarKey, eventCalendarKey } from "../calendars";
import { isNative } from "../native";
import { reasonOf, said, type calApi, type Send } from "./api";
import { answering, changing, inCalendar, movingTo, newEvent, removing, type Change } from "./changes";
import { addDays, addMonths, dayAt, instantOf, monthOf } from "./days";
import { eventDays } from "./blocks";
import type { Cal, EventInput, Removal, SendHow } from "./types";

export type CalApi = typeof calApi;
/** how long a deletion can be taken back (a little longer than its message is up) */
export const UNDO_MS = 6_500;
/** a month is read again after this long, while somebody's looking; sooner when they come back to it */
export const OLD_MS = 5 * 60_000, AGAIN_MS = 20_000;
const KEEP = 18;
/** how long something new that may have been made keeps its id, for when it's asked for again */
const SAME_MS = 10 * 60_000;
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const readOnly = () => new CalendarError("Kanbo can only read your calendars for now.", 0, "reconnect");

interface Month { events: ExternalEvent[]; warnings: CalendarWarning[]; /** when it was asked for, in steps of `tick` */ begun: number; /** …and on the clock */ at: number }
interface Op { run: Change; /** done, at this tick: for months asked for before it */ settled?: number; put?: { gone: string[]; event: ExternalEvent | null } }
type Warn = (e: unknown) => void;

export class CalBook {
  private months = new Map<string, Month>(); private going = new Map<string, number>(); private ops: Op[] = [];
  private tick = 0; private age = 0; private reads = 0; private made = 0; private v = 0; private seen: { v: number; events: ExternalEvent[] } | null = null;
  private lines = new Map<string, Promise<unknown>>(); private wide = new Set<Promise<unknown>>(); private sending = new Set<Promise<unknown>>();
  /** deletions that can still be taken back: how each goes when the page closes, and how when it stays */
  private waiting = new Map<() => void, () => void>();
  /** new ones that may have been made though no answer came, by what was asked for */
  private unsure = new Map<string, { key: string; at: number }>();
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
        const kept = had && out.length ? this.shown(month, had).filter((e) => !ids.has(e.id) && out.some((w) => w.connectionId === e.connectionId && (!w.calendarId || w.calendarId === e.calendarId))) : [];
        this.months.set(month, { events: [...got.events, ...kept], warnings: got.warnings, begun, at: Date.now() });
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
  private real(id: string): string { for (let n = this.now.get(id); n; n = this.now.get(id)) id = n; return id; }
  /** an event as Google or Outlook last had it: what a change is sent with */
  private current(e: ExternalEvent): ExternalEvent {
    const id = this.real(e.id);
    for (const [month, m] of [...this.months].sort((a, b) => b[1].begun - a[1].begun)) { const x = this.shown(month, m).find((y) => y.id === id); if (x) return x; }
    return this.ops.find((o) => o.put?.event?.id === id)?.put?.event ?? { ...e, id };
  }
  private calOf = (e: ExternalEvent) => this.cals.get(eventCalendarKey(e)) ?? this.cals.get(calendarKey(e.connectionId ?? e.provider, "primary"));
  /** (the answer to a change doesn't say what its calendar is called, or its colour) */
  private named(e: ExternalEvent, was?: ExternalEvent): ExternalEvent {
    const c = this.calOf(e); if (c) return { ...inCalendar(e, c), calendarId: e.calendarId };
    return { ...e, calendarName: e.calendarName ?? was?.calendarName, color: e.color ?? (was?.ownColor ? undefined : was?.color) };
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
  /** One after the other for the same event, or the same series: each is sent with what the one before it was answered.
   *  `wide`: it's for more than one of them, so nothing is read while it's on its way, and everything straight after it. */
  private line<T>(e: ExternalEvent, wide: boolean, send: () => Promise<{ out: T; again: boolean }>): Promise<T> {
    const key = e.series ? `${e.connectionId}|${e.series}` : this.first.get(e.id) ?? e.id;
    const go = () => { const p = send(); if (wide) { this.wide.add(p); const off = () => { this.wide.delete(p); }; p.then(off, off); } return p; };
    const before = this.lines.get(key), sent = before ? before.then(go) : go();
    this.sending.add(sent); const off = () => { this.sending.delete(sent); }; sent.then(off, off);
    const line = sent.then(({ again }) => (again ? this.refresh() : undefined), () => undefined).then(() => { if (this.lines.get(key) === line) this.lines.delete(key); });
    this.lines.set(key, line);
    return sent.then((r) => r.out);
  }
  private check() { if (!this.writes) throw readOnly(); }

  async create(cal: Cal, input: EventInput, how?: SendHow): Promise<ExternalEvent> {
    this.check();
    const id = `new-${++this.made}`, e = newEvent(id, cal, input), o = this.lay((all) => [...all, e]);
    // asked for again because no answer came, it goes under the same id: then it can't be made twice
    const what = JSON.stringify([cal.key, input]), had = this.unsure.get(what), key = had && Date.now() - had.at < SAME_MS ? had.key : newKey(); this.unsure.delete(what);
    return this.line(e, false, async () => {
      try { const out = this.named(await this.api.create(cal, input, how, key), e); this.done(o, { gone: [id], event: out }); return { out, again: !!input.repeat }; }
      catch (x) { const no = this.refused(o, x); if (reasonOf(no) === "unavailable") this.unsure.set(what, { key, at: Date.now() }); throw no; }
    });
  }
  async change(e: ExternalEvent, patch: Partial<EventInput>, how?: SendHow): Promise<ExternalEvent> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => changing({ ...e, id: this.real(e.id) }, patch, how?.which, this.zone)(all), o = this.lay(run);
    return this.line(e, many, async () => {
      const was = this.current(e);
      try { const r = await this.api.change(was, patch, how), out = this.named(r.event, was); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out, again: many || r.series || patch.repeat !== undefined }; } catch (x) { throw this.refused(o, x); }
    });
  }
  async moveTo(e: ExternalEvent, to: Cal, how?: SendHow): Promise<ExternalEvent> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => movingTo({ ...e, id: this.real(e.id) }, to, how?.which)(all), o = this.lay(run);
    return this.line(e, many, async () => {
      const was = this.current(e);
      try { const r = await this.api.move(was, to, how), out = this.named(r.event, { ...was, calendarName: to.name, color: to.color }); this.done(o, { gone: [was.id], event: out }, many ? run : undefined); return { out, again: many || r.series }; } catch (x) { throw this.refused(o, x); }
    });
  }
  async answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, how?: SendHow & { note?: string }): Promise<void> {
    this.check();
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => answering({ ...e, id: this.real(e.id) }, a, how?.which)(all), o = this.lay(run);
    return this.line(e, many, async () => {
      const was = this.current(e);
      // (an answer for the whole series comes back as the series: the one on the page is the page's)
      try { const got = this.named(await this.api.answer(was, a, how), was); this.done(o, many ? undefined : { gone: [was.id], event: got }, many ? run : undefined); return { out: undefined, again: many }; } catch (x) { throw this.refused(o, x); }
    });
  }
  remove(e: ExternalEvent, how?: SendHow & { note?: string }): Removal {
    if (!this.writes) { const sent = Promise.reject(readOnly()); sent.catch(() => undefined); return { undo: () => false, sent }; }
    const many = !!e.series && !!how?.which && how.which !== "this", run: Change = (all) => removing({ ...e, id: this.real(e.id) }, how?.which)(all), o = this.lay(run);
    let open = true, ok!: () => void, no!: (x: unknown) => void, ready: Send | null = null;
    const sent = new Promise<void>((a, b) => { ok = a; no = b; }); sent.catch(() => undefined);
    // (looked up now: there's no time for it while the page is closing)
    void this.api.sender().then((s) => { ready = s; }, () => undefined);
    const close = () => { open = false; clearTimeout(timer); this.waiting.delete(leave); if (!this.waiting.size) this.listen(false); };
    const send = async (leaving: boolean) => {
      const was = this.current(e), s = ready ?? await this.api.sender();
      try { await s("delete", this.api.removal(was, how), leaving); this.done(o, { gone: [was.id], event: null }, many ? run : undefined); ok(); return { out: undefined, again: many }; } catch (x) { const w = this.refused(o, x); no(w); throw w; }
    };
    const now = () => { close(); this.line(e, many, () => send(false)).catch((x) => no(x)); }, timer = setTimeout(now, UNDO_MS);
    const leave = () => { if (!ready || !this.current(e).ref) return; close(); void send(true).catch(() => undefined); };
    this.waiting.set(leave, now); if (this.waiting.size === 1) this.listen(true);
    return { sent, undo: () => { if (!open) return false; close(); this.ops = this.ops.filter((x) => x !== o); this.emit(); ok(); return true; } };
  }
  /** the page is closing: what was still waiting to be deleted goes now */
  leave = () => { for (const f of [...this.waiting.keys()]) f(); };
  /** somebody is signing out: the same, and what's on its way is waited for (lib/cal/atSignOut) */
  finish = async (): Promise<void> => { for (const f of [...this.waiting.values()]) f(); await Promise.allSettled([...this.sending]); };
  // (a phone may close an app, or a tab, without another word once it's out of sight)
  private hidden = () => { if (document.visibilityState === "hidden" && (isNative() || window.matchMedia?.("(pointer: coarse)").matches)) this.leave(); };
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
