/* ============================================================
   KANBO — Calendar: an event by its words, for the command menu. What
   Kanbo has already (the months the Calendar has read, and Today's) is
   looked through at once; after a short pause the calendars themselves
   are asked, a year back and ahead (the `calendar` function's "find").
   Answers are kept in memory only, for as long as the page is open:
   until an event changes, or somebody signs out.
   ============================================================ */
import { useEffect, useMemo, useState } from "react";
import type { CalendarConnection, ExternalEvent } from "../../data/types";
import { fewRepeats, isOver, startsAt } from "../../../supabase/functions/_shared/calFew.ts";
import { CALENDAR_CHANGED, calendarKey, eventColour, shownCalendar } from "../calendars";
import { foldText, searchTerms } from "../searchQuery";
import { calApi } from "./api";
import { forgetAtSignOut } from "./atSignOut";
import { eventDays } from "./blocks";
import { clock, dayAt, instantOf, minuteAt } from "./days";
import { nameOf, othersIn } from "./people";
import { homeZone, type CalPrefs } from "./prefs";
import { dayWords } from "./words";

/** how long after the last letter the calendars are asked */
export const ASK_MS = 350;
/** what the function takes (calSearch.ts) */
const SHORTEST = 2, LONGEST = 80;

/* ---- what's known ---- */
interface Answer { events: ExternalEvent[]; more: boolean; /** some calendars didn't answer */ part: boolean }
let answers = new Map<string, Answer>(), going = new Map<string, Promise<void>>(), age = 0, whose = "";
/** the calendar function is one from before this: it isn't asked again */
let deaf = false;
let calendarHas: () => ExternalEvent[] = () => [];
/** useCalendar says what it has read (that page is fetched by itself, and may not be here) */
export const lookIn = (f: () => ExternalEvent[]): void => { calendarHas = f; };
const heard = new Set<() => void>();
export function forgetFound(): void { answers = new Map(); going = new Map(); age++; heard.forEach((f) => f()); }
/** for tests: as after a reload */
export const forgetAll = (): void => { forgetFound(); deaf = false; whose = ""; calendarHas = () => []; };
forgetAtSignOut(forgetFound);
if (typeof window !== "undefined") window.addEventListener(CALENDAR_CHANGED, forgetFound);

const keyOf = (text: string) => foldText(text.trim().replace(/\s+/g, " "));
/** Are the calendars asked for this? Not a letter, not an essay, and not a question for Kanbo. */
const worthAsking = (text: string) => { const t = text.trim(); return t.length >= SHORTEST && t.length <= LONGEST && !t.endsWith("?"); };
function ask(text: string, zone: string): Promise<void> {
  const k = keyOf(text), had = going.get(k); if (had) return had;
  const then = age, its = (async () => {
    try {
      const got = await calApi.find(text.trim(), dayAt(Date.now(), zone));
      if (then !== age) return;
      if (!got) deaf = true; else answers.set(k, { events: got.events, more: got.more, part: got.warnings.some((w) => !w.cut) });
    } finally { if (then === age) { going.delete(k); heard.forEach((f) => f()); } }
  })();
  going.set(k, its); return its;
}

/* ---- which events say the words ---- */
type Names = ReadonlyMap<string, string>;
/** Every word, in the title, the place, or the names and addresses of the others in it. (Your own name is in all your meetings, and says nothing.)
 *  null: no. `who`: the one somebody seems to mean, where the title and the place don't say it */
export function saysWords(e: ExternalEvent, terms: string[], names: Names): { who?: string } | null {
  const here = foldText(`${e.title}\n${e.location ?? ""}`), left = terms.filter((t) => !here.includes(t));
  if (!left.length) return {};
  const people = othersIn(e).map((p) => ({ name: p.name?.trim() || names.get(p.email.toLowerCase()) || nameOf(p), says: foldText(`${p.name ?? ""}\n${names.get(p.email.toLowerCase()) ?? ""}\n${p.email}`) }));
  return left.every((t) => people.some((p) => p.says.includes(t))) ? { who: people.find((p) => left.some((t) => p.says.includes(t)))!.name } : null;
}
/** found by the calendar because of your own name, and nothing else */
const onlyYou = (e: ExternalEvent, terms: string[]) => { const mine = foldText((e.attendees ?? []).filter((p) => p.self).map((p) => `${p.name ?? ""} ${p.email}`).join("\n")); return !!mine && terms.every((t) => mine.includes(t)); };

export interface FoundEvent { e: ExternalEvent; /** it's still to come, or on now */ ahead: boolean; who?: string; /** you've said no to it */ no?: true; color: string }
export interface Seen { connections: CalendarConnection[]; hidden: ReadonlySet<string>; colors: Record<string, string>; names: Names; now: number; /** whole days are dates there */ zone: string }

/** All of it together: what says the words in `known`, and what the calendars said. Each once, without the calendars that are hidden here; those
 *  to come first, the soonest first, then those that have been, the latest first. */
export function foundIn(known: ExternalEvent[], said: ExternalEvent[], terms: string[], s: Seen): FoundEvent[] {
  const ids = new Set(s.connections.map((c) => c.id)), chosen = new Map(s.connections.flatMap((c) => (c.selectedCalendars ?? []).map((x) => [calendarKey(c.id, x.id), x.color] as const)));
  const today = dayAt(s.now, s.zone), at = (e: ExternalEvent) => (e.allDay ? instantOf(e.start.slice(0, 10), 0, s.zone) : startsAt(e));
  const out = new Map<string, FoundEvent>(), same = new Set<string>();
  const take = (e: ExternalEvent, asked: boolean) => {
    // (one that's in two accounts can come under another id from there: the same name at the same time is the same one)
    const twin = `${e.title}|${e.start}|${e.end}`; if (out.has(e.id) || same.has(twin) || (e.connectionId && !ids.has(e.connectionId))) return;
    const key = shownCalendar(e, s.hidden), says = saysWords(e, terms, s.names); if (!key || (!says && (!asked || onlyYou(e, terms)))) return;
    same.add(twin); out.set(e.id, { e, ahead: !isOver(e, s.now, today), ...says, ...(e.mine === "no" ? { no: true as const } : {}), color: e.ownColor ? eventColour(e) : s.colors[key] ?? chosen.get(key) ?? eventColour(e) });
  };
  for (const e of known) take(e, false); for (const e of said) take(e, true);
  const few = new Set(fewRepeats([...out.values()].map((f) => f.e), s.now, today));
  return [...out.values()].filter((f) => few.has(f.e)).sort((a, b) => +b.ahead - +a.ahead || (a.ahead ? 1 : -1) * (at(a.e) - at(b.e)));
}

/** "Today, 14:00" · "Tue 12 Jan 2026, 14:00" · "Tue 12 Jan, whole day" */
export function foundWhen(e: ExternalEvent, zone: string, today: string, twelve: boolean): string {
  if (e.allDay) { const d = eventDays(e); return d.first === d.last ? `${dayWords(d.first, today)}, whole day` : `${dayWords(d.first, today)} to ${dayWords(d.last, today)}`; }
  const at = Date.parse(e.start); return `${dayWords(dayAt(at, zone), today)}, ${clock(minuteAt(at, zone), twelve)}`;
}

export interface Finding {
  rows: FoundEvent[];
  /** the calendars have more than they sent */
  more: boolean;
  /** they're being asked, or will be in a moment */
  asking: boolean;
  /** nobody answered; or some of the calendars didn't */
  trouble: "silent" | "part" | null;
  /** where it was looked for: in all of it; only in what's here already, as the function can't look; or null, when that can't be said (yet) */
  reach: "all" | "here" | null;
}
const NOTHING: Finding = { rows: [], more: false, asking: false, trouble: null, reach: null };
/** The events for what's typed. `loaded`: what Today has read. Without a calendar there's nothing to look in, and nobody is asked. */
export function useFindEvents({ text, active, loaded, connections, me, names, hidden, colors }: { text: string; active: boolean; loaded: ExternalEvent[]; connections: CalendarConnection[]; me: string; names: Names; hidden: ReadonlySet<string>; colors: CalPrefs["colors"] }): Finding {
  const [v, setV] = useState(0), [silent, setSilent] = useState<string | null>(null);
  useEffect(() => { const f = () => setV((n) => n + 1); heard.add(f); return () => { heard.delete(f); }; }, []);
  // (somebody else, other accounts, or other calendars chosen in them: what was found isn't an answer to them)
  const who = `${me}|${connections.map((c) => `${c.id}:${c.selectedCalendars?.map((x) => x.id).join() ?? ""}`).join("|")}`;
  const on = active && connections.length > 0, terms = useMemo(() => (on ? searchTerms(text) : []), [on, text]), k = keyOf(text), wanted = on && terms.length > 0 && worthAsking(text) && !deaf && !answers.has(k);
  useEffect(() => { if (on && whose !== who) { const had = whose; whose = who; if (had) forgetFound(); } }, [on, who]);
  useEffect(() => {
    if (!wanted) return;
    let here = true; setSilent(null);
    const t = setTimeout(() => { ask(text, homeZone(me)).catch(() => { if (here) setSilent(k); }); }, ASK_MS);
    return () => { here = false; clearTimeout(t); };
  }, [wanted, k]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    if (!terms.length) return NOTHING;
    const mine = answers.get(k), before = [...answers].filter(([x]) => x !== k).flatMap(([, a]) => a.events);
    return {
      rows: foundIn([...calendarHas(), ...loaded, ...before], mine?.events ?? [], terms, { connections, hidden, colors, names, now: Date.now(), zone: homeZone(me) }),
      more: mine?.more ?? false, asking: wanted && silent !== k, trouble: silent === k ? "silent" : mine?.part ? "part" : null, reach: deaf ? "here" : mine && !mine.part ? "all" : null,
    };
  }, [terms, k, v, loaded, connections, hidden, colors, names, wanted, silent]); // eslint-disable-line react-hooks/exhaustive-deps
}
