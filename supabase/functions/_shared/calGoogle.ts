// ============================================================
// KANBO — adding, changing, answering and taking away events in Google
// Calendar (developers.google.com/workspace/calendar/api/v3/reference/events).
// calWrite.ts has the one way in for both providers.
// ============================================================
import { googleAttendees } from "./attendees.ts";
import type { Account } from "./calAccounts.ts";
import { call, dayAfter, firstDay, notTooMany, placed, shownAddress, type Copy, type How, type Wanted, type When, WriteError, wrong } from "./calEvent.ts";
import { addDays, localDay, localTime } from "./crm/time.ts";
import { parseRule, writeRule, type Rule } from "./calRepeat.ts";
import { aligned, planAll, planFollowing, type Plan, type Series, type Spot } from "./calSeries.ts";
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
    b.attendees = [
      // neither you nor whoever made it can be left off, nor a room, which isn't shown
      ...had.filter((p) => (p.resource || p.self || p.organizer || !shownAddress(p.email)) && !want.has(String(p.email ?? "").toLowerCase())),
      ...w.people.map((p) => { const { optional: _o, ...same } = by.get(p.email) ?? { email: p.email, ...(p.name ? { displayName: p.name } : {}) }; return { ...same, ...(p.optional ? { optional: true } : {}) }; }),
    ];
  }
  return b;
}
const meeting = (id: string) => ({ createRequest: { requestId: id, conferenceSolutionKey: { type: "hangoutsMeet" } } });
const newId = () => crypto.randomUUID().replace(/-/g, "");   // (letters a to v and digits: a UUID's are)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isMain = (a: Account, cal: string) => cal === "primary" || cal.toLowerCase() === a.email.toLowerCase();

/** Google makes the Meet link a moment after the event. */
async function withLink(a: Account, cal: string, e: Raw, how: How): Promise<Raw> {
  for (let i = 0; i < 2 && e.conferenceData?.createRequest?.status?.statusCode === "pending"; i++) {
    await wait(600);
    try { e = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id)) }); } catch { break; }
  }
  return e;
}
/** After a change to a series: the one that's now at that time, which is what the page shows. */
async function instanceAt(a: Account, cal: string, series: Raw, w: When, how: How): Promise<Raw> {
  const from = w.allDay ? Date.parse(w.day) : w.start;
  try {
    const d = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(series.id), "/instances", { timeMin: new Date(from + (w.allDay ? 43_200_000 : 0)).toISOString(), timeMax: new Date(from + (w.allDay ? 43_260_000 : 60_000)).toISOString(), maxResults: "1", fields: `items(${GOOGLE_EVENT})` }) });
    return d.items?.[0] ?? series;
  } catch { return series; }
}
/** A new event under an id of our own, or the page's: when Google's answer is lost on the way, asking again can't make a second one. */
async function insert(a: Account, cal: string, body: Raw, how: How): Promise<Raw> {
  let id = how.key ?? newId(), e: Raw | null = null;
  const q = { ...mail(how), ...(body.conferenceData ? { conferenceDataVersion: "1" } : {}), ...(body.attachments ? { supportsAttachments: "true" } : {}) };
  for (let asked = 0; !e; asked++) {
    try { e = await call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, undefined, "", q), body: { id, ...body } }); }
    catch (x) {
      const why = x instanceof WriteError ? x.reason : "";
      if (why === "unavailable" && !asked) continue;
      if (why !== "changed" || !(asked || how.key)) throw x;
      // it's there already: only the answer was lost. Deleted since, it's wanted again, as another one
      const there = await call(WHO, { a, fetch: how.fetch, url: at(cal, id) });
      if (there.status !== "cancelled") e = there; else if (id === how.key) id = newId(); else throw x;
    }
  }
  return body.conferenceData?.createRequest ? withLink(a, cal, e, how) : e;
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
const without = (lines: string[], first: When, now: When, keep: (day: string) => boolean, moved: (day: string) => string) => leaving(takenOut(lines, first).filter(keep).map(moved), now);
/** Every day that was taken out of a series, from one on. Google keeps one that was deleted by itself as a cancelled event, and the series'
 *  own lines don't say so: a new series made of them alone would have that day again. */
export async function goneDays(a: Account, cal: string, e: Raw, s: Series, from: string, how: How): Promise<string[]> {
  const out = takenOut(linesOf(e), s.first), tz = s.first.allDay ? "UTC" : s.first.tz;
  let page: unknown = "";
  // (a page is years of them)
  for (let i = 0; i < 4 && typeof page === "string"; i++) {
    const d: Raw = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id), "/instances", { showDeleted: "true", timeMin: `${addDays(from, -1)}T00:00:00Z`, maxResults: "2500", fields: "nextPageToken,items(status,originalStartTime)", ...(page ? { pageToken: page } : {}) }) });
    for (const x of (Array.isArray(d.items) ? d.items : []) as Raw[]) {
      const o = x.status === "cancelled" ? x.originalStartTime : null, day = o?.date ?? (o?.dateTime ? localDay(o.dateTime, tz) : null);
      if (day) out.push(day);
    }
    page = d.nextPageToken;
  }
  return [...new Set(out)].filter((d) => d >= from).sort();
}
const spotOf = (e: Raw, s: Series): Spot => {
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

export async function change(a: Account, cal: string, ref: string, want: Wanted, how: How): Promise<Raw> {
  let w = want;
  const e = await read(a, cal, ref, how), which = how.which ?? "this", kind = ({ focusTime: "focus", outOfOffice: "away" } as Record<string, string>)[e.eventType] ?? "event";
  if (w.kind && w.kind !== kind) return wrong("Google can't turn an event into that. Make a new one and delete this.");
  if (kind !== "event" && (w.when?.allDay || w.people?.length)) return wrong(w.people?.length ? "Focus time and time away can't have guests." : "Focus time and time away need a start and an end.");
  const call_ = (was: Raw) => (w.meet === undefined || w.meet === !!(was.hangoutLink || was.conferenceData) ? {} : { conferenceData: w.meet ? meeting(newId()) : null });
  if (which === "this" || !e.recurringEventId) {
    if (e.recurringEventId && w.repeat !== undefined) return wrong("How it repeats can only be changed for all of them, or for this one and the ones after.");
    const s = e.recurrence ? seriesOf(e) : null;
    w = placed(w, s?.first ?? whenOf(e));
    // one by itself, or a series named by its own id: its first one stands for it
    const plan: Plan | null = s ? planAll(s, { day: firstDay(s.first), when: s.first }, w, "Google Calendar") : w.repeat ? { ...aligned(w.repeat, w.when ?? whenOf(e)), moved: (d) => d } : w.when ? { when: w.when, rule: undefined, moved: (d) => d } : null;
    const conf = call_(e), made = await patch(a, cal, e, { ...fields(w, e), ...conf, ...planned(plan, e, s) }, how, "conferenceData" in conf || undefined);
    return plan?.rule ? instanceAt(a, cal, made, plan.when, how) : withLink(a, cal, made, how);
  }
  const series = await read(a, cal, e.recurringEventId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s);
  w = placed(w, s.first);
  const split = which === "following" ? planFollowing(s, spot, w, "Google Calendar") : null;
  if (!split) {
    const plan = planAll(s, spot, w, "Google Calendar"), conf = call_(series);
    const made = await patch(a, cal, series, { ...fields(w, series), ...conf, ...planned(plan, series, s) }, how, "conferenceData" in conf || undefined);
    const here: When = plan ? w.when ?? plan.when : spot.when;
    return plan?.rule === null ? made : instanceAt(a, cal, made, here, how);
  }
  // The old series stops the day before; the rest becomes one of its own. The old one first, since that's the step that may be refused
  // (somebody changed it), and it's put back if the second can't be made.
  const old = linesOf(series), cut = [...rules(split.before, s.first), ...without(old, s.first, s.first, (d) => d < spot.day, (d) => d)];
  const { next } = split, sameTime = !w.when, body = copyOf(series), gone = next.rule ? await goneDays(a, cal, series, s, spot.day, how) : [];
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
      ...(next.rule ? { recurrence: [...rules(next.rule, next.when), ...leaving(gone.map(next.moved), next.when)] } : {}),
    }, how);
    return next.rule ? instanceAt(a, cal, made, next.when, how) : made;
  } catch (x) {
    try { await patch(a, cal, trimmed, { recurrence: old }, how, undefined, true); }
    catch { throw new WriteError("unavailable", "Google stopped halfway: the ones from this day on are gone from the series and couldn't be put back. Look at it in Google Calendar."); }
    throw x;
  }
}
/** the time and the rule of a change to all of a series */
function planned(plan: Plan | null, e: Raw, s: Series | null): Raw {
  if (!plan) return {};
  const out = times(plan.when, true);
  if (plan.rule === null) return { ...out, ...(e.recurrence ? { recurrence: [] } : {}) };
  // a rule that can't be read stays word for word; the days left out of it are said at its hours, so they're written again
  if (!s) return plan.rule ? { ...out, recurrence: rules(plan.rule, plan.when) } : out;
  const lines = linesOf(e), rule = plan.rule ? rules(plan.rule, plan.when) : lines.filter((l) => !/^EXDATE/i.test(l));
  return { ...out, recurrence: [...rule, ...without(lines, s.first, plan.when, () => true, plan.moved)] };
}

export async function remove(a: Account, cal: string, ref: string, how: How): Promise<void> {
  const which = how.which ?? "this", drop = (id: string, etag?: string) => call(WHO, { a, fetch: how.fetch, method: "DELETE", url: at(cal, id, "", mail(how)), headers: match(etag) });
  try {
    if (which === "this") { await drop(ref, how.etag); return; }
    const e = await read(a, cal, ref, how);
    if (!e.recurringEventId) { await drop(ref, e.etag); return; }
    const series = await read(a, cal, e.recurringEventId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s), split = which === "following" ? planFollowing(s, spot, {}, "Google Calendar") : null;
    if (!split) { await drop(String(series.id), series.etag); return; }
    await patch(a, cal, series, { recurrence: [...rules(split.before, s.first), ...without(linesOf(series), s.first, s.first, (d) => d < spot.day, (d) => d)] }, how);
  } catch (x) { if (!(x instanceof WriteError) || x.reason !== "gone") throw x; /* it's gone: that's what was wanted */ }
}

const SAID = { yes: "accepted", no: "declined", maybe: "tentative" } as const;
export async function answer(a: Account, cal: string, ref: string, said: keyof typeof SAID, how: How): Promise<Raw> {
  let e = await read(a, cal, ref, { fetch: how.fetch });   // (an answer stands whatever else changed: no version)
  if (how.which === "all" && e.recurringEventId) e = await read(a, cal, e.recurringEventId, { fetch: how.fetch });
  const me = (Array.isArray(e.attendees) ? e.attendees as Raw[] : []).find((p) => p.self === true);
  if (!me) throw new WriteError("no", "Nobody has asked this calendar to answer that event.");
  // only your own line is sent, and Google is told that's all it is: nobody else's answer can be written over
  return await call(WHO, {
    a, fetch: how.fetch, method: "PATCH", url: at(cal, String(e.id), "", mail({ tell: how.tell !== false })),
    body: { attendeesOmitted: true, attendees: [{ email: me.email, responseStatus: SAID[said], ...(how.note !== undefined ? { comment: how.note } : {}) }] },
  });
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
