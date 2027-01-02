/* ============================================================
   KANBO — Calendar: an event as its form has it, and what has to be
   sent when the form is different (pure). Times in the form are what a
   clock shows, in the form's zone; only what was changed is sent.
   ============================================================ */
import type { ExternalEvent } from "../../data/types";
import { addDays, DAY_MIN, dayAt, daysFrom, instantOf, minuteAt } from "./days";
import { eventDays } from "./blocks";
import { whenOf } from "./edit";
import { notesHtml, notesText } from "./html";
import { sameEmail, type Guest } from "./people";
import type { EventInput, Spot } from "./types";

export interface EventForm {
  title: string;
  allDay: boolean; day: string; minute: number; endDay: string; endMinute: number;
  /** the zone the clock above is in, and the one the event is kept in */
  zone: string; tz: string;
  repeat: string | null;
  people: Guest[]; meet: boolean; location: string;
  /** plain words */
  notes: string;
  free: boolean; privacy: "default" | "public" | "private";
  reminders: number[] | null; color: string | null;
}
/** the rule by itself. One with days added to it, or a second rule, stays whole: without them it would be another one (and the form has no fields for it) */
function bare(rule: string | null | undefined): string | null {
  const lines = (rule ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^DTSTART/i.test(l)), rules = lines.filter((l) => !/^EXDATE/i.test(l));
  return rules.length > 1 ? lines.join("\n") : rules[0]?.replace(/^RRULE:/i, "") || null;
}

export function formOf(e: ExternalEvent, zone: string): EventForm {
  const s = Date.parse(e.start), z = Date.parse(e.end), d = e.allDay ? eventDays(e) : { first: dayAt(s, zone), last: dayAt(z, zone) };
  return {
    title: e.title, allDay: e.allDay, day: d.first, endDay: d.last, minute: e.allDay ? 540 : minuteAt(s, zone), endMinute: e.allDay ? 600 : minuteAt(z, zone), zone, tz: e.tz ?? zone,
    repeat: bare(e.repeat), people: (e.attendees ?? []).map((p) => ({ email: p.email, ...(p.name ? { name: p.name } : {}), ...(p.optional ? { optional: true } : {}) })), meet: !!e.join, location: e.location ?? "", notes: notesText(e.description),
    free: !!e.free, privacy: e.privacy ?? "default", reminders: e.reminders ?? null, color: e.ownColor ? e.color ?? null : null,
  };
}
type Clock = Pick<EventForm, "allDay" | "day" | "minute" | "endDay" | "endMinute" | "zone" | "tz">;
export function whenOfForm(f: Clock): EventInput["when"] {
  if (f.allDay) return { day: f.day, endDay: f.endDay < f.day ? f.day : f.endDay };
  const start = instantOf(f.day, f.minute, f.zone);
  return { start: new Date(start).toISOString(), end: new Date(Math.max(start, instantOf(f.endDay, f.endMinute, f.zone))).toISOString(), tz: f.tz };
}
/** the start is moved, and the end with it */
export function formClock<F extends Clock>(f: F, to: { day?: string; minute?: number }): F {
  const day = to.day ?? f.day, minute = to.minute ?? f.minute, end = daysFrom(f.day, f.endDay) * DAY_MIN + f.endMinute - f.minute + minute;
  return f.allDay ? { ...f, day, endDay: addDays(day, daysFrom(f.day, f.endDay)), minute } : { ...f, day, minute, endDay: addDays(day, Math.floor(end / DAY_MIN)), endMinute: ((end % DAY_MIN) + DAY_MIN) % DAY_MIN };
}
export function moveEnd<F extends Clock>(f: F, to: { endDay?: string; endMinute?: number }): F {
  const next = { ...f, ...to };
  if (next.endDay < next.day) return { ...next, day: next.endDay, ...(!f.allDay && next.endMinute <= next.minute ? { minute: Math.max(0, next.endMinute - 30) } : {}) };
  // (the clock says earlier than the start: that's tomorrow's)
  return !f.allDay && next.endDay === next.day && next.endMinute < next.minute ? { ...next, endDay: addDays(next.day, 1) } : next;
}
/** the clock in another zone: the one the event is kept in shows the same moment; any other takes the time as it's written */
export function inZone<F extends Clock>(f: F, zone: string): F {
  if (f.allDay || zone === f.zone) return { ...f, zone, tz: zone };
  if (zone !== f.tz) return { ...f, zone, tz: zone };
  const s = instantOf(f.day, f.minute, f.zone), e = instantOf(f.endDay, f.endMinute, f.zone);
  return { ...f, zone, day: dayAt(s, zone), minute: minuteAt(s, zone), endDay: dayAt(e, zone), endMinute: minuteAt(e, zone) };
}
/** the day it's on, and the zone, by which it repeats: those it's kept in, whatever clock the form shows */
export function repeatsOn(f: Clock): { day: string; zone: string } {
  return f.allDay || f.zone === f.tz ? { day: f.day, zone: f.tz } : { day: dayAt(instantOf(f.day, f.minute, f.zone), f.tz), zone: f.tz };
}
const TIME: (keyof EventForm)[] = ["allDay", "day", "minute", "endDay", "endMinute", "zone", "tz"];
/** whoever was added or taken out in the form is, in the newer list as well; the others in that one stay */
function people(f: Guest[], was: Guest[], now: Guest[]): Guest[] {
  const at = (l: Guest[], g: Guest) => l.find((x) => sameEmail(x.email, g.email));
  const kept = now.filter((g) => at(f, g) || !at(was, g)).map((g) => { const mine = at(f, g), old = at(was, g); return mine && old && !!mine.optional !== !!old.optional ? mine : g; });
  return [...kept, ...f.filter((g) => !at(was, g) && !at(now, g))];
}
/** changed in the form, and by somebody else too, to something different: saving puts one in the other's place */
export function bothChanged(f: EventForm, was: EventForm, now: EventForm): (keyof EventInput)[] {
  const fields: [keyof EventInput, (keyof EventForm)[]][] = [["title", ["title"]], ["when", TIME], ["repeat", ["repeat"]], ["location", ["location"]], ["description", ["notes"]], ["meet", ["meet"]], ["free", ["free"]], ["privacy", ["privacy"]], ["reminders", ["reminders"]], ["color", ["color"]]];
  const differ = (a: EventForm, b: EventForm, ks: (keyof EventForm)[]) => ks.some((k) => !same(a[k], b[k]));
  return fields.filter(([, ks]) => differ(f, was, ks) && differ(now, was, ks) && differ(f, now, ks)).map(([k]) => k);
}
/** a newer copy of an event, while it's being changed: what wasn't touched is taken from it */
export function rebase(f: EventForm, was: EventForm, now: EventForm): EventForm {
  const out = { ...f, people: people(f.people, was.people, now.people) } as Record<keyof EventForm, unknown>;
  const keep = (ks: (keyof EventForm)[]) => { if (ks.every((k) => same(f[k], was[k]))) for (const k of ks) out[k] = now[k]; };
  keep(TIME); for (const k of Object.keys(f) as (keyof EventForm)[]) if (!TIME.includes(k) && k !== "people") keep([k]);
  return out as unknown as EventForm;
}
/** how long it is on the clock, in minutes */
export const clockLength = (f: Clock): number => daysFrom(f.day, f.endDay) * DAY_MIN + f.endMinute - f.minute;
/** where the grid draws it */
export function spotOf(f: Clock, zone: string): Spot {
  if (f.allDay) return { day: f.day, minute: null, length: 60, days: Math.max(1, daysFrom(f.day, f.endDay) + 1) };
  const start = instantOf(f.day, f.minute, f.zone), end = instantOf(f.endDay, f.endMinute, f.zone);
  return { day: dayAt(start, zone), minute: minuteAt(start, zone), length: Math.max(5, Math.round((end - start) / 60_000)) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** the form's time, with an end nobody touched as the event has it: an hour that comes twice in autumn can't be told from its clock */
function whenFrom(e: ExternalEvent, f: EventForm, was: EventForm): EventInput["when"] {
  const when = whenOfForm(f); if ("day" in when || e.allDay || f.zone !== was.zone) return when;
  const start = f.day === was.day && f.minute === was.minute ? Date.parse(e.start) : Date.parse(when.start), end = f.endDay === was.endDay && f.endMinute === was.endMinute ? Date.parse(e.end) : instantOf(f.endDay, f.endMinute, f.zone);
  return { start: new Date(start).toISOString(), end: new Date(Math.max(start, end)).toISOString(), tz: f.tz };
}
export function patchOf(e: ExternalEvent, f: EventForm, zone: string): Partial<EventInput> {
  const was = formOf(e, zone), out: Partial<EventInput> = {};
  if (f.title.trim() !== was.title.trim()) out.title = f.title.trim();
  if (!same(whenOfForm(f), whenOfForm(was))) out.when = whenFrom(e, f, was);
  if (f.repeat !== was.repeat) out.repeat = f.repeat;
  if (!same(f.people, was.people)) out.people = f.people;
  if (f.meet !== was.meet) out.meet = f.meet;
  if (f.location.trim() !== was.location.trim()) out.location = f.location.trim();
  if (f.notes.trim() !== was.notes.trim()) out.description = notesHtml(f.notes);
  if (f.free !== was.free) out.free = f.free;
  if (f.privacy !== was.privacy) out.privacy = f.privacy;
  if (!same(f.reminders, was.reminders)) out.reminders = f.reminders;
  if (f.color !== was.color) out.color = f.color;
  return out;
}
/** the fields of a change, as they were before it */
export function undoPatch(e: ExternalEvent, patch: Partial<EventInput>, zone: string): Partial<EventInput> {
  const was = formOf(e, zone), all: Record<keyof EventInput, unknown> = {
    title: e.title, when: whenOf(e, zone), location: e.location ?? "", description: e.description ?? "", people: was.people, meet: was.meet, repeat: was.repeat, free: was.free, privacy: was.privacy, reminders: was.reminders,
    kind: e.kind === "focus" || e.kind === "away" ? e.kind : "event", color: was.color,
  };
  return Object.fromEntries(Object.keys(patch).map((k) => [k, all[k as keyof EventInput]])) as Partial<EventInput>;
}
const SAID: Record<keyof EventInput, string> = { title: "the title", when: "the time", location: "the place", description: "the notes", people: "the people", meet: "the video call", repeat: "how it repeats", free: "busy or free", privacy: "who can see it", reminders: "the reminders", kind: "what it is", color: "the colour" };
/** these the guests never see: nobody is emailed about them, and nobody is asked */
const QUIET = new Set<keyof EventInput>(["color", "free", "privacy", "reminders", "kind"]);
export const guestsHear = (patch: Partial<EventInput>): boolean => (Object.keys(patch) as (keyof EventInput)[]).some((k) => !QUIET.has(k));
/** "the time and the people" */
export function changedIn(patch: Partial<EventInput>): string {
  const k = Object.keys(patch) as (keyof EventInput)[];
  return k.length > 2 ? `${k.length} things` : k.map((x) => SAID[x]).join(" and ");
}
