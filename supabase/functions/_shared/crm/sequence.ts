// ============================================================
// KANBO CRM — when a sequence's emails go, and how a person moves through
// it. Pure: the enrol dialog previews with the same rules the server sends by.
//
// A step's wait counts from the step before (the first from enrolling), in
// business days when the sequence says so, at about the same time of day,
// always inside the sending window in the sequence's own time zone.
// ============================================================
import { addDays, localDay, localTime, validDay, validZone, weekday, zonedTime } from "./time.ts";
import type { Enrollment, Sequence, SequenceSettings, SequenceStep } from "./types.ts";

/** Per mailbox. Automatic mail (mass and sequences) keeps AUTO_GAP_MIN between emails; mail a person writes doesn't wait for it. */
export const SEND_LIMITS = { perHour: 12, perDay: 200, autoGapMin: 5, massMax: 50 } as const;
export const DEFAULT_SEQUENCE_SETTINGS: SequenceSettings = { from: "09:00", to: "17:00", timezone: "Europe/London", businessDays: true, exitOnMeeting: true };
export const MAX_STEPS = 50;
export const MAX_DELAY_DAYS = 90;

export const isTimeZone = (tz: unknown): tz is string => typeof tz === "string" && !!tz && validZone(tz);

export interface ZonedParts { day: string; minutes: number; seconds: number; weekday: number /* 1 Monday … 7 Sunday */ }
/** An instant as the clock on the wall there. */
export function zonedParts(at: Date, tz: string): ZonedParts {
  const day = localDay(at, tz), [h, m] = localTime(at, tz).split(":").map(Number);
  return { day, minutes: h * 60 + m, seconds: at.getUTCSeconds(), weekday: weekdayOf(day) };
}
export const weekdayOf = (day: string): number => weekday(day) + 1;
export { addDays };
export const isBusinessDay = (day: string): boolean => weekdayOf(day) <= 5;
/** n working days later (0: the same day, or the next working day when it isn't one). */
export function addBusinessDays(day: string, n: number): string {
  let d = day;
  while (!isBusinessDay(d)) d = addDays(d, 1);
  for (let left = n; left > 0;) { d = addDays(d, 1); if (isBusinessDay(d)) left--; }
  return d;
}
/** "09:30" → 570; "24:00" (the end of a day) → 1440; null when it isn't a time. */
export function parseTime(t: unknown): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$|^(24):(00)$/.exec(typeof t === "string" ? t.trim() : "");
  return m ? Number(m[1] ?? m[3]) * 60 + Number(m[2] ?? m[4]) : null;
}
const pad = (n: number) => String(n).padStart(2, "0");
export const timeText = (minutes: number): string => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;

/** A wall-clock time in a zone → the instant. */
export const wallToUtc = (day: string, minutes: number, tz: string): Date => zonedTime(day, timeText(minutes), tz);

/** The first moment at or after `after` when the window is open. */
export function nextWindow(after: Date, s: SequenceSettings): Date {
  const from = parseTime(s.from) ?? 540, to = Math.max(from + 1, parseTime(s.to) ?? 1020);
  const p = zonedParts(after, s.timezone);
  const open = (d: string) => !s.businessDays || isBusinessDay(d);
  if (open(p.day)) {
    if (p.minutes < from) return wallToUtc(p.day, from, s.timezone);
    if (p.minutes < to) return after;
  }
  let d = addDays(p.day, 1);
  while (!open(d)) d = addDays(d, 1);
  return wallToUtc(d, from, s.timezone);
}

/** When a step goes: `delayDays` after `since`, inside the window, never before `now`. */
export function nextSendTime(since: Date, delayDays: number, s: SequenceSettings, now: Date = since): Date {
  const wait = Math.max(0, Math.min(MAX_DELAY_DAYS, Math.floor(delayDays) || 0));
  let at = since;
  if (wait > 0) {
    const p = zonedParts(since, s.timezone);
    const day = s.businessDays ? addBusinessDays(p.day, wait) : addDays(p.day, wait);
    at = wallToUtc(day, p.minutes, s.timezone);
  }
  return nextWindow(at < now ? now : at, s);
}

/** Every step's time if nobody replies: the enrol dialog's preview. */
export function previewSchedule(steps: SequenceStep[], s: SequenceSettings, start: Date): Date[] {
  const out: Date[] = [];
  let since = start;
  for (const st of steps) { since = nextSendTime(since, st.delayDays, s, start); out.push(since); }
  return out;
}

/** What the enrolment becomes once its current step's email has gone. */
export function afterSend(e: Pick<Enrollment, "step">, steps: SequenceStep[], s: SequenceSettings, sentAt: Date, now: Date = sentAt): Pick<Enrollment, "step" | "status" | "nextAt" | "endedAt"> {
  const step = e.step + 1;
  if (step >= steps.length) return { step, status: "finished", nextAt: null, endedAt: sentAt.toISOString() };
  return { step, status: "active", nextAt: nextSendTime(sentAt, steps[step].delayDays, s, now).toISOString(), endedAt: null };
}

// ---------- while someone's away ----------
/** The furthest off a return date is believed, and how long to wait when an automatic reply doesn't give one. */
export const AWAY_MAX_DAYS = 60, AWAY_DEFAULT_DAYS = 5;
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYS = "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const DATES = new RegExp([
  "\\b(\\d{4})-(\\d{2})-(\\d{2})\\b",
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s+(\\d{4})\\b)?`,
  `\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:\\d)(?:,?\\s+(\\d{4})\\b)?`,
  "\\b(\\d{1,2})[/.](\\d{1,2})(?:[/.](\\d{4}|\\d{2}))?\\b(?![/.]\\d)",
  // (not one beside a date, "Monday 5 January": the date says it)
  `\\b(?:next\\s+)?(${DAYS})\\b(?!,?\\s+(?:the\\s+)?(?:\\d|(?:${MONTH})\\b))`, "\\b(tomorrow)\\b",
].join("|"), "gi");
/** Words before a date that make it the day they're back, and ones that make it the day they left. */
const BACK = /\b(until|till|til|through|thru|back|returns?|returning|resum\w+|available again|up to|and|to|before|after)\b[^.!?\n]{0,40}$/i, LEFT = /\b(from|since|starting|as of|left)\b[^.!?\n]{0,12}$/i;
/** The date in an automatic reply when its writer is back: "until 5 January", "back on Monday", "returning 05/01". `day` is when it was
 *  written; dates without a year are the next ones, and day first. Null when it doesn't say, or says something over 60 days off. */
export function awayUntil(text: string, day: string): string | null {
  // what they're answering, quoted underneath, has dates of its own
  const said = text.replace(/\r\n?/g, "\n").split(/\n\s*(?:>|On [^\n]{5,200}\bwrote:|-{2,}\s*Original Message|_{10,}|From:\s)/i)[0].slice(0, 5000);
  const found: { day: string; back: boolean }[] = [];
  let since = 0;                                           // the words that go with a date start after the one before it
  for (const m of said.matchAll(DATES)) {
    const n = (i: number) => Number(m[i]);
    let out: string | null = null;
    const before = said.slice(Math.max(since, m.index - 60), m.index);
    since = m.index + m[0].length;
    const year = (y: string | undefined, month: number, d: number): string | null => {
      if (y) return realDay(y.length === 2 ? 2000 + Number(y) : Number(y), month, d);
      const here = Number(day.slice(0, 4)), at = realDay(here, month, d);
      return at && at >= addDays(day, -30) ? at : realDay(here + 1, month, d);
    };
    if (m[1]) out = realDay(n(1), n(2), n(3));
    else if (m[4]) out = year(m[6], monthOf(m[5]), n(4));
    else if (m[7]) out = year(m[9], monthOf(m[7]), n(8));
    else if (m[10]) { if (m[0] === "24/7") continue; out = n(11) > 12 && n(10) <= 12 ? year(m[12], n(10), n(11)) : year(m[12], n(11), n(10)); }
    else if (m[13]) { const want = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(m[13].slice(0, 3).toLowerCase()) + 1; out = addDays(day, ((want - weekdayOf(day) + 6) % 7) + 1); }
    else out = addDays(day, 1);
    if (out && out >= day && !LEFT.test(before)) found.push({ day: out, back: BACK.test(before) });
  }
  // a weekday beside a date ("Monday 5 January") is the same day said twice, so the furthest is the date
  const sure = found.filter((f) => f.back).map((f) => f.day), any = sure.length ? sure : found.map((f) => f.day);
  const last = any.sort().pop();
  return last && last <= addDays(day, AWAY_MAX_DAYS) ? last : null;
}
const monthOf = (s: string) => ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(s.slice(0, 3).toLowerCase()) + 1;
const realDay = (y: number, m: number, d: number): string | null => { const s = `${y}-${pad(m)}-${pad(d)}`; return validDay(s) ? s : null; };
/** When a sequence carries on with someone who's away until this day: the first sending time after it. */
export const backFrom = (until: string, s: SequenceSettings): Date => nextWindow(wallToUtc(addDays(until, 1), 0, s.timezone), s);
/** The most an email's text can hold (mailGmail.ts checkOutgoing). */
export const BODY_MAX = 200_000;

export type SequenceProblem = { stepId: string | null; field: "subject" | "body" | "delay" | "window" | "timezone" | "steps"; message: string };
/** What's in the way of publishing. [] when it's ready. */
export function validateSequence(steps: SequenceStep[], s: SequenceSettings): SequenceProblem[] {
  const out: SequenceProblem[] = [];
  if (!steps.length) out.push({ stepId: null, field: "steps", message: "Add a first email." });
  if (steps.length > MAX_STEPS) out.push({ stepId: null, field: "steps", message: `A sequence can have up to ${MAX_STEPS} emails.` });
  steps.forEach((st, i) => {
    if (!st.body.trim()) out.push({ stepId: st.id, field: "body", message: `Email ${i + 1} has no text.` });
    else if (st.body.length > BODY_MAX) out.push({ stepId: st.id, field: "body", message: `Email ${i + 1} is too long to send. Keep it under 200,000 characters.` });
    if (!st.subject.trim() && (i === 0 || !st.reply)) out.push({ stepId: st.id, field: "subject", message: `Email ${i + 1} needs a subject.` });
    if (!Number.isInteger(st.delayDays) || st.delayDays < 0 || st.delayDays > MAX_DELAY_DAYS) out.push({ stepId: st.id, field: "delay", message: `Email ${i + 1} can wait from 0 to ${MAX_DELAY_DAYS} days.` });
  });
  const from = parseTime(s.from), to = parseTime(s.to);
  if (from === null || to === null) out.push({ stepId: null, field: "window", message: "Choose when emails can go, like 09:00 to 17:00." });
  else if (to - from < 30) out.push({ stepId: null, field: "window", message: "The sending window needs at least 30 minutes, and must end after it starts." });
  if (!isTimeZone(s.timezone)) out.push({ stepId: null, field: "timezone", message: "Choose a time zone." });
  return out;
}

export interface StepProgress { stepId: string; waiting: number; sent: number; replied: number }
/** Results per step: who's waiting for it, who had it, and who replied after it was the last they had. */
export function stepProgress(sequence: Pick<Sequence, "published" | "steps">, enrollments: Pick<Enrollment, "status" | "step">[]): StepProgress[] {
  const steps = sequence.published?.steps ?? sequence.steps;
  return steps.map((st, i) => ({
    stepId: st.id,
    waiting: enrollments.filter((e) => (e.status === "active" || e.status === "paused") && e.step === i).length,
    sent: enrollments.filter((e) => e.step > i).length,
    replied: enrollments.filter((e) => e.status === "replied" && e.step === i + 1).length,
  }));
}

/** Why someone can't be enrolled, in the order it's checked; null when they can. */
export function enrollSkip(q: { email: string | null; unsubscribed: boolean; bounced: boolean; active: boolean; teammate: boolean; blocked: boolean }): string | null {
  if (!q.email) return "No email address";
  if (q.teammate) return "A teammate";
  if (q.unsubscribed) return "Unsubscribed";
  if (q.bounced) return "Their address bounced";
  if (q.blocked) return "On the blocklist";
  if (q.active) return "Already in this sequence";
  return null;
}
