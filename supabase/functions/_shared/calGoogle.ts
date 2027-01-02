// ============================================================
// KANBO — adding, changing, answering and taking away events in Google
// Calendar (developers.google.com/workspace/calendar/api/v3/reference/events).
// calWrite.ts has the one way in for both providers.
// ============================================================
import { googleAttendees } from "./attendees.ts";
import type { Account } from "./calAccounts.ts";
import { after, askFirst, call, dayAfter, firstDay, halfway, isMain, none, notDone, notToCut, notTooMany, notYours, placed, shownAddress, stillThere, sure, unsure, wayBack, type Before, type Copy, type How, type OwnDays, type Wanted, type When, WriteError, wrong } from "./calEvent.ts";
import { addDays, localDay, localTime } from "./crm/time.ts";
import { daysInWords, parseRule, writeRule, type Rule } from "./calRepeat.ts";
import { aligned, alone, moves, planAll, planFollowing, type Plan, type Series, type Spot } from "./calSeries.ts";
import { GOOGLE_EVENT, googleColour, type Raw } from "./calRead.ts";

const WHO = "Google", BASE = "https://www.googleapis.com/calendar/v3/calendars";
const at = (cal: string, id?: string, more = "", q: Record<string, string> = {}) => {
  const u = new URL(`${BASE}/${encodeURIComponent(cal)}/events${id ? `/${encodeURIComponent(id)}` : ""}${more}`);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u;
};
/** who hears of it: Google asks each time */
const mail = (how: How) => ({ sendUpdates: how.tell ? "all" : "none" });
const match = (etag?: string): Record<string, string> => (etag ? { "If-Match": etag } : {});

export async function read(a: Account, cal: string, ref: string, how: How = {}): Promise<Raw> {
  const e = await call(WHO, { a, fetch: how.fetch, url: at(cal, ref) });
  if (e.status === "cancelled") throw new WriteError("gone", "That event isn't there any more.");
  if (how.etag && e.etag && e.etag !== how.etag) throw new WriteError("changed", "Somebody changed this event in the meantime. Look at it again before you change it.");
  return e;
}

/** A time as Google has it. In a change, the other way of saying it is taken away (null): a patch leaves what it doesn't name. */
function times(w: When, patch: boolean): Raw {
  if (w.allDay) { const no = patch ? { dateTime: null, timeZone: null } : {}; return { start: { date: w.day, ...no }, end: { date: dayAfter(w), ...no } }; }
  const no = patch ? { date: null } : {}, one = (ms: number) => ({ dateTime: new Date(ms).toISOString(), timeZone: w.tz, ...no });
  return { start: one(w.start), end: one(w.end) };
}
/** What both a new one and a change are made of. `was`: the event as it is, for the lists a change would write over. */
function fields(w: Wanted, was?: Raw): Raw {
  const b: Raw = {};
  if (w.title !== undefined) b.summary = w.title;
  if (w.location !== undefined) b.location = w.location;
  if (w.description !== undefined) b.description = w.description;
  if (w.free !== undefined) b.transparency = w.free ? "transparent" : "opaque";
  if (w.privacy !== undefined) b.visibility = w.privacy;
  if (w.color) b.colorId = googleColour(w.color); else if (w.color === null && was) b.colorId = null;
  if (w.reminders === null) { if (was) b.reminders = { useDefault: true, overrides: [] }; }
  else if (w.reminders) {
    // (one that comes by email goes on coming by email)
    const had = (Array.isArray(was?.reminders?.overrides) ? was!.reminders.overrides : []) as Raw[];
    b.reminders = { useDefault: false, overrides: w.reminders.flatMap((minutes) => { const same = had.filter((r) => r?.minutes === minutes); return same.length ? same : [{ method: "popup", minutes }]; }) };
  }
  if (w.people) {
    const had = (Array.isArray(was?.attendees) ? was!.attendees : []) as Raw[], by = new Map(had.map((p) => [String(p?.email ?? "").toLowerCase(), p])), want = new Set(w.people.map((p) => p.email));
    notTooMany(googleAttendees(was ?? {}, Infinity).length, "Google Calendar");
    // (the form lists whoever made it among the people; asked as a guest, they'd be one who hasn't answered)
    const maker = String(was?.organizer?.email ?? "").toLowerCase(), people = w.people.filter((p) => p.email !== maker || by.has(maker));
    b.attendees = [
      // neither you nor whoever made it can be left off, nor a room, which isn't shown
      ...had.filter((p) => (p.resource || p.self || p.organizer || !shownAddress(p.email)) && !want.has(String(p.email ?? "").toLowerCase())),
      ...people.map((p) => { const { optional: _o, ...same } = by.get(p.email) ?? { email: p.email, ...(p.name ? { displayName: p.name } : {}) }; return { ...same, ...(p.optional ? { optional: true } : {}) }; }),
    ];
  }
  return b;
}
/** What a change can touch, and so what an Undo of one can write back. */
export const TOUCHED = ["summary", "description", "location", "start", "end", "recurrence", "conferenceData", "reminders", "transparency", "visibility", "colorId"] as const;
const NOTHING: Raw = { summary: "", description: "", location: "", recurrence: [], reminders: { useDefault: true }, transparency: "opaque", visibility: "default" };
/** …as it is now, of the fields that go into `body`. (The other way of saying a time is taken away again.) */
const before = (e: Raw, body: Raw): Raw => Object.fromEntries(TOUCHED.filter((k) => k in body).map((k) => [k, k === "start" || k === "end" ? { date: null, dateTime: null, timeZone: null, ...e[k] } : e[k] ?? (k === "conferenceData" && e.hangoutLink ? meeting(newId()) : NOTHING[k] ?? null)]));
/** What each of those fields says, in words that are the same however Google puts it: a time by the moment and its zone, a rule by its days,
 *  people by their addresses. Everything here is in Google's own words on both sides: its answer to a change, and the event as it is later. */
function inWords(e: Raw): Record<string, string> {
  const w = whenOf(e), lines = linesOf(e), s = lines.length ? seriesOf(e) : null, conf = e.conferenceData;
  return {
    ...Object.fromEntries(["summary", "description", "location", "transparency", "visibility", "colorId"].map((k) => [k, String(e[k] ?? NOTHING[k] ?? "")])),
    start: w.allDay ? w.day : `${w.start} ${w.tz}`, end: w.allDay ? w.endDay : `${w.end}`,
    recurrence: !s ? "" : s.rule ? `${daysInWords(s.rule, firstDay(s.first))} without ${[...new Set(takenOut(lines, s.first))].sort()}` : lines.join("\n"),
    conferenceData: conf?.createRequest?.status?.statusCode === "pending" ? NEW : String(conf?.conferenceId ?? e.hangoutLink ?? ""),
    reminders: e.reminders?.useDefault === false ? ((e.reminders.overrides ?? []) as Raw[]).map((r) => `${r.minutes} ${r.method}`).sort().join() || "none" : "",
    people: ((e.attendees ?? []) as Raw[]).map((p) => `${String(p.email ?? p.id ?? "").toLowerCase()}${p.optional ? "?" : ""}`).sort().join(),
  };
}
const NEW = "a new one";
const meeting = (id: string) => ({ createRequest: { requestId: id, conferenceSolutionKey: { type: "hangoutsMeet" } } });
const newId = () => crypto.randomUUID().replace(/-/g, "");   // (letters a to v and digits: a UUID's are)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Google makes the Meet link a moment after the event. */
async function withLink(a: Account, cal: string, e: Raw, how: How): Promise<Raw> {
  for (let i = 0; i < 2 && e.conferenceData?.createRequest?.status?.statusCode === "pending"; i++) {
    await wait(600);
    try { e = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id)) }); } catch { break; }
  }
  return e;
}
/** After a change to a series: the one that's now at that time, which is what the page shows. */
export async function instanceAt(a: Account, cal: string, series: Raw, w: When, how: How): Promise<Raw> {
  const from = w.allDay ? Date.parse(w.day) : w.start;
  try {
    const d = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(series.id), "/instances", { timeMin: new Date(from + (w.allDay ? 43_200_000 : 0)).toISOString(), timeMax: new Date(from + (w.allDay ? 43_260_000 : 60_000)).toISOString(), maxResults: "1", fields: `items(${GOOGLE_EVENT})` }) });
    return d.items?.[0] ?? series;
  } catch { return series; }
}
/** A new event under an id of our own, or the page's: when Google's answer is lost on the way, asking again can't make a second one. And when
 *  none comes at all it's looked up, so what isn't made for certain is said to be (WriteError.maybe). */
async function insert(a: Account, cal: string, body: Raw, how: How): Promise<Raw> {
  let id = how.key ?? newId(), e: Raw | null = null, first: unknown;
  const q = { ...mail(how), ...(body.conferenceData ? { conferenceDataVersion: "1" } : {}), ...(body.attachments ? { supportsAttachments: "true" } : {}) };
  for (let asked = 0; !e; asked++) {
    try { e = await call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, undefined, "", q), body: { id, ...body } }); }
    catch (x) {
      const why = x instanceof WriteError ? x.reason : "", taken = why === "changed" && (asked > 0 || !!how.key);
      if (why === "unavailable" && !asked) { first = x; continue; }
      if (!taken && !asked) throw x;
      const there = await made(a, cal, id, how).catch(() => { throw after(first, unsure(WHO)); });
      // it's there already: only the answer was lost. Deleted since, it's wanted again, as another one
      if (there) { if (taken && !asked && how.had) return await how.had(there); e = there; }
      else if (taken && id === how.key) id = newId();
      else throw after(first, why === "unavailable" ? notDone(WHO) : x);
    }
  }
  return body.conferenceData?.createRequest ? withLink(a, cal, e, how) : e;
}
/** What was made under an id of the page's own, or null. */
export async function made(a: Account, cal: string, key: string, how: How): Promise<Raw | null> {
  try { return await call(WHO, { a, fetch: how.fetch, url: at(cal, key), silent: 8_000 }).then((e) => (e.status === "cancelled" ? null : e)); }
  catch (x) { if (x instanceof WriteError && x.reason === "gone") return null; throw x; }
}
const rules = (rule: Rule, w: When) => [`RRULE:${writeRule(rule, { allDay: w.allDay, tz: w.allDay ? "UTC" : w.tz })}`];

export async function create(a: Account, cal: string, w: Wanted & { when: When }, how: How, copy: Copy = {}): Promise<Raw> {
  const special = w.kind === "focus" || w.kind === "away" ? w.kind : null;
  if (special && !isMain(a, cal)) return wrong(`Google keeps ${special === "focus" ? "focus time" : "time away"} in an account's main calendar. Choose that one.`);
  const made = w.repeat ? aligned(w.repeat, w.when) : { when: w.when, rule: null };
  const e = await insert(a, cal, {
    ...copy.more, ...fields(w), ...times(made.when, false), ...(made.rule ? { recurrence: [...rules(made.rule, made.when), ...leaving(copy.gone ?? [], made.when)] } : {}), ...(w.meet ? { conferenceData: meeting(newId()) } : {}),
    // (Google can also turn down what overlaps it. Kanbo never answers for anybody.)
    ...(special === "focus" ? { eventType: "focusTime", transparency: "opaque", focusTimeProperties: { autoDeclineMode: "declineNone" } } : {}),
    ...(special === "away" ? { eventType: "outOfOffice", transparency: "opaque", outOfOfficeProperties: { autoDeclineMode: "declineNone" } } : {}),
  }, how);
  return made.rule ? instanceAt(a, cal, e, made.when, how) : e;
}

// ---------- series ----------
export function whenOf(e: Raw, tz = "UTC"): When {
  if (e.start?.date) return { allDay: true, day: e.start.date, endDay: addDays(String(e.end?.date ?? addDays(e.start.date, 1)), -1) };
  return { allDay: false, start: Date.parse(e.start?.dateTime), end: Date.parse(e.end?.dateTime), tz: e.start?.timeZone ?? tz };
}
const linesOf = (e: Raw): string[] => (Array.isArray(e.recurrence) ? e.recurrence.filter((l: unknown) => typeof l === "string") : []);
export function seriesOf(e: Raw): Series {
  const first = whenOf(e), lines = linesOf(e), rule = lines.filter((l) => /^RRULE/i.test(l)), tz = first.allDay ? "UTC" : first.tz;
  return { first, rule: rule.length === 1 && !lines.some((l) => /^(RDATE|EXRULE)/i.test(l)) ? parseRule(rule[0], tz, first.allDay ? undefined : localTime(first.start, tz)) : null };
}
/** the days a series' own lines take out of it */
function takenOut(lines: string[], first: When): string[] {
  const tz = first.allDay ? "UTC" : first.tz, all: string[] = [];
  for (const l of lines) {
    const m = /^EXDATE([^:]*):(.+)$/i.exec(l); if (!m) continue;
    for (const v of m[2].split(",")) { const d = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/.exec(v.trim()); if (d) all.push(d[7] ? localDay(Date.parse(`${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}Z`), tz) : `${d[1]}-${d[2]}-${d[3]}`); }
  }
  return all;
}
/** …and the line that takes them out, at its hours */
function leaving(days: string[], now: When): string[] {
  const out = days.map((d) => d.replace(/-/g, ""));
  if (!out.length) return [];
  return [now.allDay ? `EXDATE;VALUE=DATE:${out.join()}` : `EXDATE;TZID=${now.tz}:${out.map((d) => `${d}T${localTime(now.start, now.tz).replace(":", "")}00`).join()}`];
}
const until = (lines: string[], first: When, day: string) => leaving(takenOut(lines, first).filter((d) => d < day), first);
const OWN = "summary,description,location,colorId,transparency,visibility,hangoutLink,reminders,attendees(email),attachments(fileUrl)";
/** What somebody can have said about one day alone, to hold against its series. */
const wordsOf = (e: Raw) => JSON.stringify([
  e.summary ?? "", e.description ?? "", e.location ?? "", e.colorId ?? "", e.transparency ?? "opaque", e.visibility ?? "default", e.hangoutLink ?? "",
  e.reminders?.useDefault === false ? ((e.reminders.overrides ?? []) as Raw[]).map((r) => `${r.minutes} ${r.method}`).sort() : "",
  ((e.attendees ?? []) as Raw[]).map((p) => String(p.email ?? "").toLowerCase()).sort(), ((e.attachments ?? []) as Raw[]).map((f) => f.fileUrl).sort(),
]);
/** Google keeps a day that was deleted by itself as a cancelled event, and the series' own lines don't say so: a new series made of them
 *  alone would have that day again. (All of its days are asked for, since one may have been moved to long before its own.) */
export async function ownDays(a: Account, cal: string, e: Raw, s: Series, from: string, how: How): Promise<OwnDays> {
  const gone = takenOut(linesOf(e), s.first), tz = s.first.allDay ? "UTC" : s.first.tz, words = wordsOf(e), long = (w: When) => (w.allDay ? (Date.parse(w.endDay) - Date.parse(w.day)) / 86_400_000 : w.end - w.start);
  let page: unknown = "", changed = 0;
  // (a page is years of them, less with notes that come along each time)
  for (let i = 0; i < 4 && typeof page === "string"; i++) {
    const d: Raw = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id), "/instances", { showDeleted: "true", maxResults: String(e.description?.length > 1000 ? 500 : 2500), fields: `nextPageToken,items(status,originalStartTime,start,end,${OWN})`, ...(page ? { pageToken: page } : {}) }) });
    for (const x of (Array.isArray(d.items) ? d.items : []) as Raw[]) {
      const o = x.originalStartTime, day = o?.date ?? (o?.dateTime ? localDay(o.dateTime, tz) : null);
      if (!day || day < from) continue;
      if (x.status === "cancelled") { gone.push(day); continue; }
      const now = whenOf(x, tz), there = o.date ? now.allDay && now.day === o.date : !now.allDay && now.start === Date.parse(o.dateTime);
      if (!there || long(now) !== long(s.first) || wordsOf(x) !== words) changed++;
    }
    page = d.nextPageToken;
  }
  return { gone: [...new Set(gone)].filter((d) => d >= from).sort(), changed, all: typeof page !== "string" };
}
export const spotOf = (e: Raw, s: Series): Spot => {
  const when = whenOf(e, s.first.allDay ? "UTC" : s.first.tz), o = e.originalStartTime;
  return { when, day: o?.date ?? (o?.dateTime ? localDay(o.dateTime, s.first.allDay ? "UTC" : s.first.tz) : firstDay(when)) };
};
/** What a series' second half takes with it: everything that was said about it, and its call. */
const COPIED = ["summary", "description", "location", "colorId", "transparency", "visibility", "guestsCanInviteOthers", "guestsCanModify", "guestsCanSeeOtherGuests", "reminders", "conferenceData", "attachments", "extendedProperties", "source", "eventType", "focusTimeProperties", "outOfOfficeProperties"];
const copyOf = (e: Raw): Raw => Object.fromEntries(COPIED.filter((k) => e[k] !== undefined && e[k] !== null).map((k) => [k, e[k]]));

/** `ends`: a series is cut short, which the guests see for themselves in Google and have to be told elsewhere */
const patch = (a: Account, cal: string, e: Raw, body: Raw, how: How, meet?: boolean, ends = false) => call(WHO, {
  a, fetch: how.fetch, method: "PATCH", body, headers: match(e.etag), url: at(cal, String(e.id), "", { ...(ends && how.tell ? { sendUpdates: "externalOnly" } : mail(how)), ...(meet !== undefined ? { conferenceDataVersion: "1" } : {}) }),
});

const theirs = (series: Raw) => !!series.organizer && series.organizer.self !== true;

export async function change(a: Account, cal: string, ref: string, want: Wanted, how: How): Promise<Raw> {
  if (how.back) return takeBack(a, cal, ref, want, how, how.back);
  let w = want;
  const e = await read(a, cal, ref, how), which = how.which ?? "this", kind = ({ focusTime: "focus", outOfOffice: "away" } as Record<string, string>)[e.eventType] ?? "event";
  if (w.kind && w.kind !== kind) return wrong("Google can't turn an event into that. Make a new one and delete this.");
  if (kind !== "event" && (w.when?.allDay || w.people?.length)) return wrong(w.people?.length ? "Focus time and time away can't have guests." : "Focus time and time away need a start and an end.");
  const call_ = (was: Raw) => (w.meet === undefined || w.meet === !!(was.hangoutLink || was.conferenceData) ? {} : { conferenceData: w.meet ? meeting(newId()) : null });
  if (which === "this" || !e.recurringEventId) {
    if (e.recurringEventId && w.repeat !== undefined) return wrong("How it repeats can only be changed for all of them, or for this one and the ones after.");
    // one by itself, or a series named by its own id: its first one stands for it
    const s = e.recurrence ? seriesOf(e) : null;
    w = placed(w, s?.first ?? whenOf(e));
    return whole(a, cal, e, s, { day: firstDay(s?.first ?? whenOf(e)), when: s?.first ?? whenOf(e) }, w, call_(e), how);
  }
  const series = await read(a, cal, e.recurringEventId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s);
  if (which === "following" && theirs(series)) return notToCut("change");
  w = placed(w, s.first);
  const split = which === "following" ? planFollowing(s, spot, w, "Google Calendar") : null;
  if (!split) return whole(a, cal, series, s, spot, w, call_(series), how);
  // The old series stops the day before; the rest becomes one of its own. The old one first, since that's the step that may be refused
  // (somebody changed it), and it's put back if the second can't be made.
  const old = linesOf(series), cut = [...rules(split.before, s.first), ...until(old, s.first, spot.day)];
  const { next } = split, sameTime = !w.when, body = copyOf(series), own = next.rule ? await ownDays(a, cal, series, s, spot.day, how) : null, gone = own?.gone ?? [];
  if (own) askFirst(own, how);
  const guests = (w.people ? fields({ people: w.people }, series).attendees as Raw[] : (series.attendees ?? []) as Raw[]).map(({ id: _i, self: _s, organizer: _o, ...p }) => (sameTime ? p : { ...p, responseStatus: _s || p.resource ? p.responseStatus : "needsAction" }));
  const changed = fields({ ...w, people: undefined }, series), conf = call_(series);
  if (w.color === null) delete body.colorId;
  for (const k of Object.keys(changed)) if (changed[k] === null) delete changed[k];
  if (conf.conferenceData === null) delete body.conferenceData;
  const trimmed = await patch(a, cal, series, { recurrence: cut }, how, undefined, true).catch(async (x) => {
    // no answer: if it was cut after all, it goes on, or the rest would be missing
    const now = x instanceof WriteError && x.reason === "unavailable" ? await read(a, cal, String(series.id), { fetch: how.fetch }).catch(() => null) : null;
    if (!now || seriesOf(now).rule?.until !== split.before.until) throw x;
    return now;
  });
  try {
    const made = await insert(a, cal, {
      ...body, ...changed, ...(conf.conferenceData ? conf : {}), ...times(next.when, false), ...(guests.length ? { attendees: guests } : {}),
      ...(next.rule ? { recurrence: [...rules(next.rule, next.when), ...leaving(next.out(gone), next.when)] } : {}),
    }, how);
    return next.rule ? instanceAt(a, cal, made, next.when, how) : made;
  } catch (x) {
    if (x instanceof WriteError && x.maybe) throw halfway(WHO);
    const back = await sure(() => patch(a, cal, trimmed, { recurrence: old }, how, undefined, true), async () => linesOf(await read(a, cal, String(series.id), { fetch: how.fetch })).join() === old.join());
    if (!back.done) throw new WriteError("unavailable", `Google stopped halfway: the ones from this day on ${back.done === null ? "may be" : "are"} gone from the series and couldn't be put back. Look at it in Google Calendar.`, undefined, true);
    throw x;
  }
}
/** A change to one event, or to all of a series (s): what comes of it is the one that was looked at. */
async function whole(a: Account, cal: string, e: Raw, s: Series | null, spot: Spot, w: Wanted, conf: Raw, how: How): Promise<Raw> {
  // what belongs to one day alone stays behind when the others go to another time: what was deleted goes along with them, the rest is asked about
  const plan = s ? planAll(s, spot, w, "Google Calendar") : w.repeat ? { ...alone(w.when ?? whenOf(e)), ...aligned(w.repeat, w.when ?? whenOf(e)) } : w.when ? alone(w.when) : null;
  const own = s && plan && moves(s, plan) ? await ownDays(a, cal, e, s, firstDay(s.first), how) : null; if (own) askFirst(own, how);
  const body = { ...fields(w, e), ...conf, ...planned(plan, e, s, own?.gone) }, put = before(e, body), made = await patch(a, cal, e, body, how, "conferenceData" in body || undefined);
  // (no way back where its days had something of their own, which went with the old time, or where there's no series any more)
  if (!(s && plan?.rule === null) && (!own || none(own))) how.wrote?.(wayBack(e.id, put, inWords(made), !!w.people));
  return !s ? (plan?.rule ? instanceAt(a, cal, made, plan.when, how) : withLink(a, cal, made, how)) : plan?.rule === null ? made : instanceAt(a, cal, made, plan && moves(s, plan) ? plan.here : spot.when, how);
}
/** A change taken back: what was there before it, where what the change left is still there, and with the version that was just read. */
async function takeBack(a: Account, cal: string, ref: string, w: Wanted, how: How, b: Before): Promise<Raw> {
  const e = await read(a, cal, b.id, { fetch: how.fetch }), s = e.recurrence ? seriesOf(e) : null, was = b.put.start ? seriesOf(b.put) : null, once = !linesOf(b.put).length;
  const own = s && was && (once || moves(s, { when: was.first, rule: was.rule ?? undefined })) ? await ownDays(a, cal, e, s, firstDay(s.first), how) : null;
  const now = inWords(e); if (b.left.conferenceData === NEW && now.conferenceData) now.conferenceData = NEW;   // (its link came after the answer did)
  stillThere(b, now, !!w.people, own);
  const made = await patch(a, cal, e, { ...fields({ people: w.people }, e), ...b.put }, how, "conferenceData" in b.put || undefined);
  if (was && !once) return instanceAt(a, cal, made, w.when ?? was.first, how);
  return s && !was && ref !== b.id ? read(a, cal, ref, { fetch: how.fetch }).catch(() => made) : withLink(a, cal, made, how);
}
/** the time and the rule of a change to all of a series. `gone`: every day that's left out of it, where its own lines don't say them all */
function planned(plan: Plan | null, e: Raw, s: Series | null, gone?: string[]): Raw {
  if (!plan) return {};
  const out = times(plan.when, true);
  if (plan.rule === null) return { ...out, ...(e.recurrence ? { recurrence: [] } : {}) };
  // a rule that can't be read stays word for word; the days left out of it are said at its hours, so they're written again
  if (!s) return plan.rule ? { ...out, recurrence: rules(plan.rule, plan.when) } : out;
  const lines = linesOf(e), rule = plan.rule ? rules(plan.rule, plan.when) : lines.filter((l) => !/^EXDATE/i.test(l));
  return { ...out, recurrence: [...rule, ...leaving(plan.out(gone ?? takenOut(lines, s.first)), plan.when)] };
}

export async function remove(a: Account, cal: string, ref: string, how: How): Promise<void> {
  const which = how.which ?? "this", drop = (id: string, etag?: string) => call(WHO, { a, fetch: how.fetch, method: "DELETE", url: at(cal, id, "", mail(how)), headers: match(etag) });
  try {
    if (which === "this") { await drop(ref, how.etag); return; }
    const e = await read(a, cal, ref, how);
    if (!e.recurringEventId) { await drop(ref, e.etag); return; }
    const series = await read(a, cal, e.recurringEventId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s);
    if (which === "following" && theirs(series)) return notToCut("delete");
    const split = which === "following" ? planFollowing(s, spot, {}, "Google Calendar") : null;
    if (!split) { await drop(String(series.id), series.etag); return; }
    await patch(a, cal, series, { recurrence: [...rules(split.before, s.first), ...until(linesOf(series), s.first, spot.day)] }, how);
  } catch (x) { if (how.there || !(x instanceof WriteError) || x.reason !== "gone") throw x; /* it's gone: that's what was wanted */ }
}

/** What was to be deleted isn't there under its name: is that because it was? Google keeps what was deleted, and says so. A series that was given
 *  another time calls its days something else, and what was put in another calendar isn't in this one: neither of them was deleted. */
export async function deleted(a: Account, cal: string, ref: string, how: How): Promise<boolean> {
  const was = async (id: string) => { try { return (await call(WHO, { a, fetch: how.fetch, url: at(cal, id, "", { fields: "status" }) })).status === "cancelled"; } catch (x) { if (x instanceof WriteError && x.reason === "gone") return false; throw x; } };
  const one = (how.which ?? "this") === "this", series = /^(.+)_\d{8}(?:T\d{6}Z)?$/.exec(ref)?.[1];
  return ((one || !series) && await was(ref)) || (!!series && await was(series));
}

const SAID = { yes: "accepted", no: "declined", maybe: "tentative" } as const;
export async function answer(a: Account, cal: string, ref: string, said: keyof typeof SAID, how: How): Promise<Raw> {
  const now = { fetch: how.fetch }, mine = (e: Raw) => (Array.isArray(e.attendees) ? e.attendees as Raw[] : []).find((p) => p.self === true);
  const one = await read(a, cal, ref, now), all = how.which === "all" && !!one.recurringEventId, e = all ? await read(a, cal, one.recurringEventId, now) : one, me = mine(e);   // (an answer stands whatever else changed: no version)
  if (!me) throw new WriteError("no", "Nobody has asked this calendar to answer that event.");
  if (!isMain(a, cal) && String(me.email ?? "").toLowerCase() !== a.email.toLowerCase()) return notYours();
  // only your own line is sent, and Google is told that's all it is: nobody else's answer can be written over
  const say = (id: string) => call(WHO, {
    a, fetch: how.fetch, method: "PATCH", url: at(cal, id, "", mail({ tell: how.tell !== false })),
    body: { attendeesOmitted: true, attendees: [{ email: me.email, responseStatus: SAID[said], ...(how.note !== undefined ? { comment: how.note } : {}) }] },
  });
  const out = await say(String(e.id));
  // (a day that was answered by itself before may keep that: the one that was pressed says the same as the others then)
  if (all && mine(one) && mine(one)!.responseStatus !== me.responseStatus) try { const own = mine(await read(a, cal, ref, now)); if (own && own.responseStatus !== SAID[said]) await say(ref); } catch { /* it's read again anyway */ }
  return out;
}

/** To another calendar of the same account. Google does this itself, and only with plain events and whole series. null: it can't, so it's copied. */
export async function move(a: Account, cal: string, ref: string, to: string, how: How): Promise<Raw | null> {
  const e = await read(a, cal, ref, how), one = e.recurringEventId ? (how.which === "all" ? e.recurringEventId : null) : ref;
  if (!one || (e.eventType && e.eventType !== "default")) return null;
  const made = await call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, one, "/move", { destination: to, ...mail(how) }) });
  return made.recurrence && e.recurringEventId ? instanceAt(a, to, made, whenOf(e), how) : made;
}

/** When they're busy: at most fifty calendars in one question. */
export async function busy(a: Account, who: string[], from: string, to: string, how: Pick<How, "fetch">): Promise<Map<string, { start: number; end: number }[] | null>> {
  const out = new Map<string, { start: number; end: number }[] | null>();
  for (let i = 0; i < who.length; i += 50) {
    const some = who.slice(i, i + 50);
    const d = await call(WHO, { a, fetch: how.fetch, method: "POST", url: "https://www.googleapis.com/calendar/v3/freeBusy", body: { timeMin: from, timeMax: to, timeZone: "UTC", items: some.map((id) => ({ id })) } });
    for (const id of some) {
      const c = d.calendars?.[id] ?? (id === "primary" ? d.calendars?.[a.email] : undefined) ?? Object.entries(d.calendars ?? {}).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] as Raw | undefined;
      out.set(id, !c || (Array.isArray(c.errors) && c.errors.length) ? null : ((Array.isArray(c.busy) ? c.busy : []) as Raw[]).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) })).filter((b) => b.end > b.start));
    }
  }
  return out;
}
