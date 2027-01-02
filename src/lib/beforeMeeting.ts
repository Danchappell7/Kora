/* ============================================================
   KANBO — before a meeting, the phone says so, with a button to join
   it. Only in the phone app.

   The phone plans these itself (MeetingPlugin.swift, Meeting.java), so
   they come with Kanbo shut and without a connection. It knows what was
   in the calendars when Kanbo last read them: that's kept here, and the
   phone is told afresh each time it's read, when they come back to
   Kanbo, and when they change what they want of it in Settings.

   On, ten minutes before, for somebody who has said yes to Kanbo's
   notices and has a calendar in it; or by itself, chosen in Settings.
   Nobody is asked for anything until they choose it there.
   ============================================================ */
import { isNative, phone, platform } from "./native";
import { calendarsRead } from "./soon";
import { chooseMeet, isLeaving, meetChosen, MEETINGS, PHONE_KEPT, phoneHere, phonePush, type MeetChoice, type PhoneState } from "./phoneNotices";
import type { CalendarRead, ExternalEvent } from "../data/types";

/** Minutes before; 0 is never. */
export const LEADS = [0, 5, 10, 15];
/** An iPhone keeps 64 notices that are to come, and the focus timer and "In 1 Hour" need theirs. */
export const MOST = 40;
/** …and it's told of no more than a week: one that's lost, or that Kanbo isn't opened on any more, shouldn't go on saying what their meetings are called. */
const WEEK = 7 * 86_400_000;
const USUAL = 10, MIN = 60_000, DAYS = 31 * 86_400_000, STALE = 5 * MIN, SETTLE = 5000;

export interface Meeting { id: string; starts: number; ends: number; title: string; join?: string; /** the account and the calendar it's in */ from: string }
/** As the phone is told: when it says it, when the meeting is. Without a title it says "A meeting". */
export interface MeetStep { id: string; at: number; starts: number; ends: number; title: string; join?: string }
/** `read`: when the calendars were last read, 0 for not yet (or nobody wanted it). `set`: the phone has some of these. */
interface Kept { read: number; set: boolean; all: Meeting[] }

/** The ones to be told of, soonest first: with a time of their own, not over, not declined, each once however many calendars it's in. */
export function meetingsIn(events: ExternalEvent[], now: number): Meeting[] {
  const all: Meeting[] = [];
  for (const e of events) {
    const starts = Date.parse(e.start), ends = Date.parse(e.end);
    if (e.allDay || e.remind === false || !(ends > now) || !(starts > 0)) continue;
    const title = e.title.trim();
    // (moved, it's another one: what was planned for the old time goes)
    all.push({ id: `${e.id}@${starts}`, starts, ends, title: title === "(no title)" ? "" : title, ...(e.joinUrl ? { join: e.joinUrl } : {}), from: `${e.connectionId ?? ""}/${e.calendarId ?? ""}` });
  }
  return once(all);
}
/** One meeting in two calendars that don't know they're the same: the time, the name, and no two different links. */
export const sameMeeting = (a: Meeting, b: Meeting): boolean => a.starts === b.starts && a.title.toLowerCase() === b.title.toLowerCase() && (!a.join || !b.join || a.join === b.join);
function once(all: Meeting[]): Meeting[] {
  const out: Meeting[] = [];
  for (const m of [...all].sort((a, b) => a.starts - b.starts)) {
    const at = out.findIndex((o) => sameMeeting(o, m));
    if (at < 0) out.push(m); else if (!out[at].join && m.join) out[at] = m;
  }
  return out;
}
/** What the phone is told. Those whose moment has gone are among them while they last: what it has said of them
 *  may stay in its list, and one it was late with isn't lost. */
export const stepsFor = (all: Meeting[], min: number, names: boolean, now: number): MeetStep[] => {
  const steps = all.filter((m) => m.ends > now).map(({ from: _, title, ...m }) => ({ ...m, at: m.starts - min * MIN, title: names ? title : "" })), coming = steps.filter((s) => s.at > now && s.at <= now + WEEK).slice(0, MOST);
  return [...steps.filter((s) => s.at <= now), ...coming];
};
/** How long before, as they've chosen it, or as it is for somebody who has Kanbo's notices on. */
export const leadOf = (c: MeetChoice | null, on: boolean): number => (on ? c?.min ?? USUAL : c?.own ? c.min : 0);

let owner: string | null = null, last = 0, line: Promise<unknown> = Promise.resolve(), reading = false, soon: ReturnType<typeof setTimeout> | undefined;

const keptOf = (uid: string): Kept | null => { try { const k = JSON.parse(localStorage.getItem(MEETINGS + uid) ?? "null") as Kept | null; return Array.isArray(k?.all) ? k : null; } catch { return null; } };
const keep = (uid: string, k: Kept | null): void => { try { if (k) localStorage.setItem(MEETINGS + uid, JSON.stringify(k)); else localStorage.removeItem(MEETINGS + uid); } catch { /* full, or blocked: then the phone keeps what it has */ } };
const mine = (uid: string): boolean => owner === uid && !isLeaving();

/** The calendars have been read, for this person. null: they have none any more. What a calendar that couldn't be read had in it before still counts. */
export function meetingsRead(uid: string | null, got: CalendarRead | null): void {
  if (!isNative()) { calendarsRead(uid, got); return; }   // (the website's own way)
  if (!uid || !mine(uid)) return;
  const was = keptOf(uid);
  if (!got) { if (was) { keep(uid, null); if (was.set) inLine(() => phone("Meeting", "clear")); } return; }
  // (one that was read only so far is no such calendar: what comes next is what's read first)
  const missed = (m: Meeting) => got.warnings.some((w) => !w.cut && (w.calendarId ? m.from === `${w.connectionId}/${w.calendarId}` : m.from.startsWith(`${w.connectionId}/`)));
  // (more than the phone is told: some are planned only once others are over)
  const all = once([...meetingsIn(got.events, Date.now()), ...(was?.all ?? []).filter((m) => m.ends > Date.now() && missed(m))]).slice(0, 2 * MOST);
  keep(uid, { read: Date.now(), set: was?.set ?? false, all });
  tell();
}

/** One after the other, and only the newest counts. */
function inLine(go: () => Promise<unknown>): void { const turn = ++last; line = line.then(() => (turn === last ? go() : null)).catch(() => {}); }
/** The phone is told what to say and when, from what's known here. Nobody is asked for it. */
function tell(): void {
  inLine(async () => {
    const uid = owner;
    if (!uid || !keptOf(uid)) return;
    const turn = last, here = await phoneHere(uid), min = here.allowed === "on" ? leadOf(meetChosen(uid), here.on) : 0, k = keptOf(uid);
    if (turn !== last || !k || !mine(uid)) return;
    // (nobody wants it: then it isn't kept here either what their meetings are called)
    if (!min) { if (k.set || k.all.length || k.read) keep(uid, { read: 0, set: false, all: [] }); if (k.set) await phone("Meeting", "clear"); return; }
    if (!k.read) { void readAgain(); return; }
    keep(uid, { ...k, set: true });
    await phone("Meeting", "set", { steps: stepsFor(k.all, min, here.details, Date.now()) });
  });
}

/** Read from here when nobody else has: they're back after a while, in the CRM perhaps, or have only now chosen to be told. */
async function readAgain(): Promise<void> {
  const uid = owner;
  if (!uid || reading || !mine(uid)) return;
  reading = true;
  let read = true; const missed = () => { read = false; };
  try {
    const { store } = await import("../data/store"), now = Date.now(), at = (ms: number) => new Date(ms).toISOString();
    const some = (await store.listCalendarConnections(missed)).length > 0;
    const got = read && some ? await store.loadExternalEvents(at(now), at(now + DAYS), missed) : null;
    if (read) meetingsRead(uid, got);
  } catch { /* the next time they're here */ } finally { reading = false; }
}

/** While somebody is signed in. Returns the end of it. */
export function keepMeetings(uid: string | null): () => void {
  owner = uid;
  if (!uid || !isNative()) return () => { if (owner === uid) owner = null; };
  const go = () => {
    if (document.visibilityState === "hidden") return;
    tell();
    // (a moment later: Kanbo may just be reading them itself)
    clearTimeout(soon);
    soon = setTimeout(() => { const k = keptOf(uid); if (k?.read && Date.now() - k.read > STALE && document.visibilityState !== "hidden") void readAgain(); }, SETTLE);
  };
  go();
  window.addEventListener(PHONE_KEPT, tell);
  document.addEventListener("visibilitychange", go);
  window.addEventListener("online", go);
  return () => { window.removeEventListener(PHONE_KEPT, tell); document.removeEventListener("visibilitychange", go); window.removeEventListener("online", go); clearTimeout(soon); if (owner === uid) owner = null; };
}

/* ---------------- its row in Settings › Notifications ---------------- */

/** `on`: the phone's own switch for this kind is (Android has one for each). `exact`: it may come on time, which Android leaves to the person. */
export interface MeetRow { choice: MeetChoice | null; allowed: PhoneState["allowed"]; on: boolean; exact: boolean }
/** null: no calendar in Kanbo, as far as this phone knows, or it's not the app. */
export async function meetRow(): Promise<MeetRow | null> {
  const uid = owner;
  if (!uid || !isNative() || !keptOf(uid)) return null;
  const { allowed } = await phoneHere(uid), may = platform() === "android" ? await phone("Meeting", "may").catch(() => null) : null;
  return { choice: meetChosen(uid), allowed, on: may?.on !== false, exact: may?.exact !== false };
}
/** Android's own page where they say that Kanbo may be on time. (A phone without one: what it has about Kanbo's notices.) */
export const onTime = (): void => { phone("Meeting", "exact").catch(() => phonePush.openSettings()); };
/** Chosen there. The phone asks them, if it never has; after a no nothing is kept. Answers what the phone said. `on`: the rest of Kanbo's notices are. */
export async function setMeet(min: number, on: boolean): Promise<PhoneState["allowed"]> {
  const uid = owner;
  if (!uid) return "off";
  let { allowed } = await phoneHere(uid);
  if (min && allowed === "ask") { const a = await phone("Kanbo", "notices", { ask: true }).catch(() => null); allowed = a?.state === "on" || a?.state === "ask" ? a.state : "off"; }
  if (!mine(uid) || (min && allowed !== "on")) return allowed;
  chooseMeet(uid, { min, own: !on && min > 0 });
  window.dispatchEvent(new Event(PHONE_KEPT));
  return allowed;
}

export function __resetMeetingsForTests(): void { owner = null; last = 0; line = Promise.resolve(); reading = false; clearTimeout(soon); }
