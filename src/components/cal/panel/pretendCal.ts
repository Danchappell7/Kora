/* Calendars that aren't there, for tests (and for looking at the page): they can be read and written, and remember what they were asked.
   Everybody and everything in them is made up. */
import { useMemo, useRef, useState } from "react";
import { CalendarError } from "../../../data/store";
import type { ExternalEvent } from "../../../data/types";
import { addDays, dayAt, instantOf, weekStartOf } from "../../../lib/cal/days";
import type { Cal, CalAccount, CalendarData, EventInput, SendHow } from "../../../lib/cal/types";

const cal = (connectionId: string, calendarId: string, name: string, color: string, o: Partial<Cal> = {}): Cal => ({ key: `${connectionId}|${calendarId}`, connectionId, calendarId, name, color, provider: "google", accountEmail: "robin@people.example", primary: calendarId === "primary", canWrite: true, ...o });
export const accounts = (): CalAccount[] => [
  { id: "g1", provider: "google", email: "robin@people.example", canWrite: true, mayAsk: false, calendars: [cal("g1", "primary", "Robin Hale", "#4285f4"), cal("g1", "studio", "Northwind Studio", "#0b8043"), cal("g1", "hols", "Bank holidays", "#8e24aa", { canWrite: false })] },
  { id: "m1", provider: "microsoft", email: "robin@northwind.example", canWrite: true, mayAsk: false, calendars: [cal("m1", "primary", "Work", "#f4511e", { provider: "microsoft", accountEmail: "robin@northwind.example" })] },
  { id: "g2", provider: "google", email: "family@people.example", canWrite: false, mayAsk: true, calendars: [cal("g2", "primary", "Family", "#e67c73", { accountEmail: "family@people.example", canWrite: false })] },
];
const ada = { email: "ada@people.example", name: "Ada Park" }, ben = { email: "ben@people.example", name: "Ben Osei" }, me = { email: "robin@people.example", name: "Robin Hale", self: true as const };
export const event = (o: Partial<ExternalEvent> = {}): ExternalEvent => ({ id: "g1:e1", title: "Budget review", start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z", allDay: false, provider: "google", connectionId: "g1", calendarId: "primary", etag: "1", canEdit: true, canInvite: true, ...o }) as ExternalEvent;

/** a week with something on every day of it */
export function week(today: string, zone: string): ExternalEvent[] {
  const mon = weekStartOf(today, 1), out: ExternalEvent[] = [];
  const at = (n: number, day: number, from: number, len: number, title: string, o: Partial<ExternalEvent> = {}) => { const s = instantOf(addDays(mon, day), from, zone); out.push(event({ id: `g1:w${n}`, title, start: new Date(s).toISOString(), end: new Date(s + len * 60_000).toISOString(), ...o })); };
  const meet = { url: "https://meet.example/abc-defg-hij", name: "Google Meet" }, work = { provider: "microsoft" as const, connectionId: "m1", calendarId: "primary" };
  for (let d = 0; d < 5; d++) at(d, d, 555, 15, "Standup", { series: "s1", join: meet, attendees: [{ ...me, organizer: true }, { ...ada, rsvp: "yes" }, { ...ben, rsvp: "asked" }] });
  at(10, 0, 600, 60, "Budget review", { location: "Room 2, Gantry Works", join: meet, mine: "asked", canEdit: false, link: "https://calendar.example/e/10", description: "<p>Please read the <b>draft plan</b> first: <a href=\"https://plans.example/draft\">plans.example/draft</a></p><ul><li>What changed since autumn</li><li>Where we go over</li></ul>", attendees: [{ ...ada, organizer: true, rsvp: "yes" }, { ...me, rsvp: "asked" }, { ...ben, rsvp: "maybe", note: "Might be ten minutes late" }] });
  at(11, 1, 780, 60, "Lunch with Ada", { location: "12 Mill Lane", free: true }); at(12, 1, 870, 90, "Gantry Works: kick-off", { ...work, attendees: [{ ...me, organizer: true }, { email: "sam@gantry.example", name: "Sam Reed", rsvp: "yes" }] });
  at(13, 2, 600, 120, "Focus: the launch page", { kind: "focus", ownColor: true, color: "#7986cb" }); at(14, 2, 840, 45, "Ada and Robin", { series: "s2", repeat: "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE", join: meet, attendees: [{ ...me, organizer: true }, { ...ada, rsvp: "yes" }] });
  at(15, 3, 660, 60, "Design review", { calendarId: "studio" }); at(16, 3, 690, 60, "Call with the printers", { ...work }); at(17, 3, 900, 60, "Interview", { privacy: "private" });
  at(18, 4, 600, 60, "Week in review", { calendarId: "studio", join: meet, attendees: [{ ...me, organizer: true }, { ...ada, rsvp: "yes" }, { ...ben, rsvp: "no" }] }); at(19, 4, 960, 60, "Drinks", { mine: "maybe", tentative: true, canEdit: false, attendees: [{ ...ben, organizer: true }, { ...me, rsvp: "maybe" }] });
  at(20, 5, 570, 90, "Swimming", { connectionId: "g2", canEdit: false });
  out.push(event({ id: "g1:d1", title: "Ada away", allDay: true, start: addDays(mon, 1), end: addDays(mon, 4), calendarId: "studio" }), event({ id: "g1:d2", title: "Bank holiday", allDay: true, start: addDays(mon, 4), end: addDays(mon, 5), calendarId: "hols", canEdit: false }));
  return out;
}

export interface Asked { what: string; of?: ExternalEvent; patch?: Partial<EventInput>; how?: SendHow & { note?: string }; to?: string; key?: string }
/** refuse: words, and the next change is refused with them (and for that reason) */
export function usePretend(first: ExternalEvent[], o: { accounts?: CalAccount[]; writes?: boolean; asked?: Asked[]; refuse?: { now?: string; reason?: string } } = {}): CalendarData {
  const [events, setEvents] = useState(first), log = useRef(o); log.current = o; const n = useRef(0);
  return useMemo((): CalendarData => {
    const note = (a: Asked) => { log.current.asked?.push(a); const no = log.current.refuse?.now; if (no) { log.current.refuse!.now = undefined; throw log.current.refuse!.reason ? new CalendarError(no, 409, log.current.refuse!.reason) : new Error(no); } };
    const wearing = (e: ExternalEvent, p: Partial<EventInput>): ExternalEvent => ({
      ...e, ...(p.title !== undefined ? { title: p.title } : {}), ...(p.location !== undefined ? { location: p.location } : {}), ...(p.description !== undefined ? { description: p.description } : {}), ...(p.free !== undefined ? { free: p.free } : {}), ...(p.privacy ? { privacy: p.privacy } : {}), ...(p.reminders !== undefined ? { reminders: p.reminders ?? undefined } : {}),
      ...(p.repeat !== undefined ? { repeat: p.repeat ?? undefined, series: p.repeat ? e.series ?? "new" : undefined } : {}), ...(p.color !== undefined ? { color: p.color ?? undefined, ownColor: !!p.color } : {}), ...(p.meet ? { join: { url: "https://meet.example/new", name: "Google Meet" } } : p.meet === false ? { join: undefined } : {}),
      ...(p.people ? { attendees: p.people.map((x) => e.attendees?.find((a) => a.email === x.email) ?? { email: x.email, name: x.name ?? "", rsvp: "asked" as const }) } : {}),
      ...(p.when ? ("day" in p.when ? { allDay: true, start: p.when.day, end: addDays(p.when.endDay, 1) } : { allDay: false, start: p.when.start, end: p.when.end, tz: p.when.tz }) : {}), etag: String(++n.current + 100),
    }) as ExternalEvent;
    const change = async (e: ExternalEvent, patch: Partial<EventInput>, how?: SendHow) => { note({ what: "change", of: e, patch, how }); const next = wearing(e, patch); setEvents((all) => all.map((x) => (x.id === e.id ? next : x)));
      // (cut from a day on, or not repeating any more: there's no way back)
      return how?.which === "following" || (e.series && patch.repeat === null) ? next : { ...next, before: { id: e.id, put: {}, left: {} } }; };
    return {
      accounts: o.accounts ?? accounts(), events, loading: false, syncing: false, warnings: [], writes: o.writes !== false, refresh: async () => undefined, change,
      create: async (key, e, how, form) => { note({ what: "create", patch: e, how, to: key, key: form }); const [connectionId, calendarId] = key.split("|"); const made = wearing(event({ id: `g1:new${++n.current}`, title: "", connectionId, calendarId, provider: connectionId === "m1" ? "microsoft" : "google" }), e); setEvents((all) => [...all, made]); return made; },
      moveTo: async (e, key, how) => { note({ what: "moveTo", of: e, to: key, how }); const [connectionId, calendarId] = key.split("|"); const next = { ...e, id: `${e.id}-moved`, connectionId, calendarId } as ExternalEvent; setEvents((all) => all.map((x) => (x.id === e.id ? next : x))); return next; },
      remove: (e, how) => { let sent: Promise<void>; try { note({ what: "remove", of: e, how }); sent = Promise.resolve(); } catch (x) { return { undo: () => undefined, now: () => undefined, sent: Promise.reject(x) }; } setEvents((all) => all.filter((x) => x.id !== e.id)); return { undo: () => { log.current.asked?.push({ what: "undo", of: e }); setEvents((all) => [...all, e]); }, now: () => { log.current.asked?.push({ what: "gone", of: e }); }, sent }; },
      made: () => null,
      answer: async (e, a, how) => { note({ what: "answer", of: e, how, to: a }); setEvents((all) => all.map((x) => (x.id === e.id ? { ...x, mine: a, attendees: x.attendees?.map((p) => (p.self ? { ...p, rsvp: a } : p)) } : x))); },
      details: async (e) => ({ ...e, ...(e.series ? { repeat: e.repeat ?? "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" } : {}) }),
      busy: async (emails, from, to) => emails.map((email) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push({ start: instantOf(d, 620 + (email.length % 5) * 30, "UTC"), end: instantOf(d, 700 + (email.length % 5) * 30, "UTC") }); return { email, shown: !email.startsWith("ben"), busy: email.startsWith("ben") ? [] : out }; }),
      allowWriting: async (id) => { note({ what: "allow", to: id }); },
    };
  }, [events, o.accounts, o.writes]);
}
export const todayIn = (zone: string) => dayAt(Date.now(), zone);
