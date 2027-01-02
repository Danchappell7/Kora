/* ============================================================
   KANBO — what's in the demo's calendars to begin with: a believable
   month around today, the same every time.
   ============================================================ */
import { addDays, weekStartOf } from "../lib/cal/days";
import type { DemoEvent } from "./demoBook";
import { DEMO_CAL, DEMO_CAL_ACCOUNT_IDS, DEMO_DAY_CALENDARS, type DemoCalKey } from "./demoCalendars";
import type { CalEvent, EventAnswer, EventPerson, ExternalEvent } from "./types";

const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const ME: Record<"work" | "home", string> = { work: "daniel@foundrise.example", home: "daniel.okai@outlook.com" };
const TEAM = ["maya@foundrise.example", "theo@foundrise.example", "sana@foundrise.example"];
const accountOf = (k: DemoCalKey): "work" | "home" => (k === "home" || k === "family" || k === "birthdays" ? "home" : "work");
const minute = (hhmm: string) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const MEET = { url: "https://meet.google.com/abc-defg-hij", name: "Google Meet" };
const ANSWERS: EventAnswer[] = ["yes", "yes", "maybe", "asked"];

/** Who's in a meeting of yours: some of the demo team, always the same ones for a title, and now and then three guests. A "1:1" is with one of them. */
function ours(title: string, me: string): EventPerson[] {
  const one = /^1:1 with (\w+)/.exec(title)?.[1].toLowerCase(), who = one && TEAM.find((t) => t.startsWith(one));
  if (who) return [{ email: me, name: "", organizer: true, self: true, rsvp: "yes" }, { email: who, name: "", rsvp: "yes" }];
  let h = 0; for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return [{ email: me, name: "", organizer: true, self: true, rsvp: "yes" }, ...TEAM.slice(0, h % 4).map((email, i): EventPerson => ({ email, name: "", rsvp: ANSWERS[(h + i) % 4] })),
    ...(h % 3 === 0 ? [1, 2, 3].map((n): EventPerson => ({ email: `guest${n}@partner.example`, name: `Guest ${n}`, rsvp: "yes" })) : [])];
}
/** Somebody else's meeting that you've been asked to, and what you've said. */
const asked = (host: string, name: string, mine: EventAnswer): Partial<ExternalEvent> => ({
  mine, canInvite: false, attendees: [{ email: host, name, organizer: true, rsvp: "yes" }, { email: ME.work, name: "", self: true, rsvp: mine, ...(mine === "no" ? { declined: true as const } : {}) }, { email: TEAM[0], name: "", rsvp: "yes" }],
});

/** The weekly rhythm: calendar, title, days, start and end (on the clock). */
const WEEKLY: { cal: DemoCalKey; title: string; on: string; from: string; to: string; more?: Partial<ExternalEvent> }[] = [
  { cal: "home", title: "Gym", on: "MO,WE", from: "07:00", to: "08:00", more: { attendees: [] } },
  { cal: "work", title: "Team standup", on: "MO,TU,WE,TH,FR", from: "09:00", to: "09:30", more: { join: MEET, description: "<p>What’s done, what’s next, what’s in the way.</p>" } },
  { cal: "launch", title: "Launch sync", on: "TU,TH", from: "11:00", to: "11:30", more: { join: MEET } },
  { cal: "work", title: "Design review", on: "WE", from: "13:00", to: "14:00", more: { location: "Studio 2", description: "<p>Bring one thing that isn’t finished.</p>" } },
  { cal: "launch", title: "Launch readiness review", on: "MO", from: "14:00", to: "15:00" },
  { cal: "interviews", title: "Interview: product designer", on: "TH", from: "15:00", to: "16:00", more: { location: "Studio 1" } },
  { cal: "work", title: "1:1 with Maya", on: "FR", from: "16:30", to: "17:00" },
  { cal: "home", title: "Dinner with Sam", on: "FR", from: "19:30", to: "22:00", more: { attendees: [] } },
  { cal: "family", title: "Swimming lessons", on: "SA", from: "10:00", to: "11:00", more: { attendees: [], location: "Leisure centre" } },
  { cal: "family", title: "Lunch at Mum's", on: "SU", from: "13:00", to: "15:30", more: { attendees: [] } },
];
/** In this week and the next, whichever day it is today (1 = Monday): the ones that want an answer, a morning kept free, and two at once. */
const WEEK: { cal: DemoCalKey; title: string; on: number; from: string; to: string; more: Partial<ExternalEvent> }[] = [
  { cal: "work", title: "Northwind Studio: campaign ideas", on: 2, from: "14:00", to: "15:00", more: { ...asked("ada@people.example", "Ada", "asked"), join: MEET, description: "<p>Three routes to look at, and a decision on the <b>first</b> one.</p>" } },
  { cal: "work", title: "Focus time", on: 4, from: "09:30", to: "11:30", more: { kind: "focus", attendees: [] } },
  { cal: "work", title: "Portfolio review", on: 3, from: "13:30", to: "14:30", more: asked(TEAM[2], "", "maybe") },
  { cal: "work", title: "Gantry Works demo", on: 1, from: "11:30", to: "12:15", more: asked("ada@people.example", "Ada", "no") },
  { cal: "work", title: "Budget check-in", on: 5, from: "11:00", to: "11:45", more: asked(TEAM[1], "", "yes") },
];
/** All-day, a set number of days from today. */
const ALL_DAY: { offset: number; cal: DemoCalKey; title: string }[] = [
  { offset: 9, cal: "birthdays", title: "Maya's birthday" },
  { offset: 11, cal: "family", title: "School inset day" },
  { offset: 23, cal: "birthdays", title: "Sam's birthday" },
];
/** Google's UK holidays calendar (fixed dates, month first). */
const HOLIDAYS: Record<string, string> = { "01-01": "New Year's Day", "02-14": "Valentine's Day", "10-31": "Halloween", "11-05": "Guy Fawkes Night", "11-11": "Remembrance Day", "12-25": "Christmas Day", "12-26": "Boxing Day" };

/** Everything in the demo's calendars. Today's timed meetings are exactly `todayEvents` (the demo day on Today), so Calendar and Today
 *  agree; the other days follow the rhythm above. */
export function demoEvents(today: string, todayEvents: CalEvent[]): DemoEvent[] {
  const out: DemoEvent[] = [], monday = weekStartOf(today), long = addDays(monday, -52 * 7);
  const put = (key: DemoCalKey, id: string, title: string, day: string, from: number | null, length: number, rest: Partial<DemoEvent> = {}) =>
    out.push({ id, connection: DEMO_CAL_ACCOUNT_IDS[accountOf(key)], calendar: DEMO_CAL[key].id, title, day, minute: from, length, more: from === null ? {} : { attendees: ours(title, ME[accountOf(key)]) }, ...rest });
  for (const e of todayEvents) {
    const k = e.kind === "meeting" ? DEMO_DAY_CALENDARS[e.id] : undefined; if (!k) continue;
    const w = WEEKLY.find((x) => x.title === e.title);
    put(k, `today-${e.id}`, e.title, today, e.start, e.end - e.start, { more: { attendees: ours(e.title, ME[accountOf(k)]), ...w?.more } });
  }
  for (const w of WEEKLY) {
    const first = addDays(long, CODES.indexOf(w.on.slice(0, 2)) + 6 - 7 * +(CODES.indexOf(w.on.slice(0, 2)) > 0));
    put(w.cal, slug(w.title), w.title, first, minute(w.from), minute(w.to) - minute(w.from), { rule: `FREQ=WEEKLY;BYDAY=${w.on}`, not: [today], more: { attendees: ours(w.title, ME[accountOf(w.cal)]), ...w.more } });
  }
  for (const week of [0, 7]) for (const w of WEEK) {
    const day = addDays(monday, w.on - 1 + week);
    if (day !== today) put(w.cal, `${slug(w.title)}-${day}`, w.title, day, minute(w.from), minute(w.to) - minute(w.from), { more: w.more });
  }
  // (the same two as in "Booked with you": booking/desk.ts)
  for (const [on, from, name, email] of [[1, 600, "Gus Lee", "gus@people.example"], [4, 870, "Mia Hart", "mia@people.example"]] as const)
    put("work", `booked-${slug(name)}`, `A first chat: ${name}`, addDays(today, on), from, 30, { more: { attendees: [{ email: ME.work, name: "", organizer: true, self: true, rsvp: "yes" }, { email, name, rsvp: "yes" }], join: MEET } });
  put("launch", "maker-fair", "Maker Fair, Leeds", addDays(monday, 1), null, 3, { more: { location: "Leeds", description: "<p>Our stand is by the east door.</p>" } });
  for (const a of ALL_DAY) put(a.cal, `${slug(a.title)}`, a.title, addDays(today, a.offset), null, 1, { more: { free: true } });
  for (const [md, title] of Object.entries(HOLIDAYS)) put("holidays", slug(title), title, `${+today.slice(0, 4) - 2}-${md}`, null, 1, { rule: "FREQ=YEARLY", more: { free: true } });
  return out;
}
