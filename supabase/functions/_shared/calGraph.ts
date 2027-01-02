// ============================================================
// KANBO — adding, changing, answering and taking away events in Outlook
// (Microsoft Graph, learn.microsoft.com/graph/api/resources/event).
// calWrite.ts has the one way in for both providers. What's different here:
// Outlook always tells the guests; nothing says that it heeds a version
// (If-Match), so the event is read just before and compared by us; an event
// can't be moved to another calendar; an online meeting stays one.
// ============================================================
import { microsoftAttendees } from "./attendees.ts";
import type { Account } from "./calAccounts.ts";
import { shortHash } from "./calendars.ts";
import { after, askFirst, away, call, clockOf, dayAfter, firstDay, halfway, isMain, none, notDone, notToCut, notTooMany, notYours, placed, shownAddress, stillThere, sure, unsure, wayBack, type Before, type Copy, type How, type OwnDays, type Wanted, type When, WriteError, wrong } from "./calEvent.ts";
import { addDays, dayStart, localDay, zonedTime } from "./crm/time.ts";
import { daysInWords, fromGraph, toGraph, type Rule } from "./calRepeat.ts";
import { aligned, alone, moves, onDay, planAll, planFollowing, type Plan, type Series, type Spot } from "./calSeries.ts";
import { GRAPH_SELECT, graphTime, ownNotes, splitNotes, type Raw } from "./calRead.ts";
import { graphZone, webZone } from "./calZones.ts";

const WHO = "Outlook", BASE = "https://graph.microsoft.com/v1.0/me", UTC = { Prefer: 'outlook.timezone="UTC"' };
const place = (cal: string) => (cal === "primary" ? BASE : `${BASE}/calendars/${encodeURIComponent(cal)}`);
const at = (cal: string, id?: string, more = "", q: Record<string, string> = {}) => {
  const u = new URL(`${place(cal)}/events${id ? `/${encodeURIComponent(id)}` : ""}${more}`);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u;
};
/** What the page isn't shown, and a copy has to have too: above all whether the guests see each other. */
const KEPT = ["hideAttendees", "categories", "importance", "allowNewTimeProposals", "responseRequested"];
export const keptOf = (e: Raw): Raw => Object.fromEntries(KEPT.filter((k) => e[k] !== undefined && e[k] !== null).map((k) => [k, e[k]]));
const SELECT = { $select: `${GRAPH_SELECT},recurrence,hasAttachments,${KEPT}` };

export async function read(a: Account, cal: string, ref: string, how: How = {}): Promise<Raw> {
  const e = await call(WHO, { a, fetch: how.fetch, url: at(cal, ref, "", SELECT), headers: UTC });
  if (e.isCancelled) throw new WriteError("gone", "That event isn't there any more.");
  if (how.etag && e["@odata.etag"] && e["@odata.etag"] !== how.etag) throw new WriteError("changed", "Somebody changed this event in the meantime. Look at it again before you change it.");
  return e;
}

/** A time as Outlook takes it: the clock where it is, and the zone by a name it knows. */
function times(w: When, repeats: boolean): Raw {
  if (w.allDay) return { isAllDay: true, start: { dateTime: `${w.day}T00:00:00`, timeZone: "UTC" }, end: { dateTime: `${dayAfter(w)}T00:00:00`, timeZone: "UTC" } };
  const named = graphZone(w.tz, w.start);
  if (!named && repeats) return wrong("Outlook doesn't know that time zone, so the event can't repeat in it. Choose another one.");
  // (the night the clocks go back an hour comes twice, and a clock alone means the first of them)
  const back = (ms: number) => { const c = clockOf(ms, w.tz); return zonedTime(c.day, c.time, w.tz).getTime() === ms - ms % 60_000; };
  const zone = named && (repeats || (back(w.start) && back(w.end))) ? named : "UTC", tz = zone === "UTC" ? "UTC" : w.tz;
  const one = (ms: number) => { const c = clockOf(ms, tz); return { dateTime: `${c.day}T${c.time}:00`, timeZone: zone }; };
  return { isAllDay: false, start: one(w.start), end: one(w.end) };
}
const html = (text: string) => ({ contentType: /<[a-z!/][^>]*>/i.test(text) ? "html" : "text", content: text });
function fields(w: Wanted, was?: Raw): Raw {
  const b: Raw = {};
  if (w.color) return wrong("Outlook has no colours for single events that Kanbo can set.");
  if (w.title !== undefined) b.subject = w.title;
  if (w.location !== undefined) b.location = { displayName: w.location };
  if (w.description !== undefined) {
    b.body = html(w.description);
    if (was?.isOnlineMeeting) {
      // (the meeting hangs on what Outlook wrote under the notes: it goes back with them)
      const { rest } = splitNotes(was.body?.content);
      if (!rest) throw new WriteError("no", "Outlook keeps this meeting's call in its notes, and Kanbo can't tell them apart. Change the notes in Outlook.");
      const safe = b.body.contentType === "html" ? w.description : w.description.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
      b.body = { contentType: "html", content: `<html><body><div>${safe}</div>${/<\/body>/i.test(rest) ? rest : `${rest}</body></html>`}` };
    }
  }
  if (w.free !== undefined) b.showAs = w.free ? "free" : "busy";
  if (w.kind !== undefined && !w.free) b.showAs = w.kind === "away" ? "oof" : "busy";
  if (w.privacy !== undefined) b.sensitivity = w.privacy === "private" ? "private" : "normal";
  if (w.reminders === null) { if (was) b.isReminderOn = true; }
  else if (w.reminders) {
    if (w.reminders.length > 1) return wrong("Outlook has one reminder for each event.");
    b.isReminderOn = w.reminders.length === 1;
    if (w.reminders.length) b.reminderMinutesBeforeStart = w.reminders[0];
  }
  if (w.people) {
    const had = (Array.isArray(was?.attendees) ? was!.attendees : []) as Raw[], mail = (p: Raw) => String(p?.emailAddress?.address ?? "").toLowerCase(), by = new Map(had.map((p) => [mail(p), p])), want = new Set(w.people.map((p) => p.email));
    notTooMany(microsoftAttendees(was ?? {}, Infinity).length, "Outlook");
    // (the form lists whoever made it among the people, and nobody is a guest of their own meeting)
    const maker = mail(was?.organizer), people = w.people.filter((p) => p.email !== maker || by.has(maker));
    b.attendees = [
      ...had.filter((p) => (p.type === "resource" || !shownAddress(mail(p))) && !want.has(mail(p))).map(({ type, emailAddress }) => ({ type, emailAddress })),
      ...people.map((p) => ({ type: p.optional ? "optional" : "required", emailAddress: by.get(p.email)?.emailAddress ?? { address: p.email, ...(p.name ? { name: p.name } : {}) } })),
    ];
  }
  return b;
}
/** The account's own kind of call. A personal one may have none. */
async function online(a: Account, cal: string, how: How): Promise<Raw> {
  const c = await call(WHO, { a, fetch: how.fetch, url: `${cal === "primary" ? `${BASE}/calendar` : place(cal)}?$select=allowedOnlineMeetingProviders,defaultOnlineMeetingProvider` });
  const all = (Array.isArray(c.allowedOnlineMeetingProviders) ? c.allowedOnlineMeetingProviders : []) as string[], known = (p: unknown) => typeof p === "string" && !!p && p !== "unknown";
  const use = known(c.defaultOnlineMeetingProvider) ? c.defaultOnlineMeetingProvider : all.find(known);
  return use ? { isOnlineMeeting: true, onlineMeetingProvider: use } : wrong("This Outlook account can't make a video call. Put a link in the place instead.");
}
/** The same transactionId (the page's own, where it has one): asking again when the answer was lost can't make a second one. Outlook doesn't
 *  say what it answers then: the event, or a refusal, and then it's looked up among the newest. So it is when no answer comes at all: what
 *  isn't made for certain is said to be (WriteError.maybe). */
async function insert(a: Account, cal: string, body: Raw, how: How): Promise<Raw> {
  const transactionId = how.key ? idIn(cal, how.key) : crypto.randomUUID(), ask = { a, fetch: how.fetch, method: "POST", url: at(cal), headers: UTC, body: { transactionId, ...body } }; let first: unknown;
  for (let asked = 0; ; asked++) {
    try { return await call(WHO, ask); }
    catch (x) {
      const why = x instanceof WriteError ? x.reason : "", taken = why === "changed" && (asked > 0 || !!how.key);
      if (why === "unavailable" && !asked) { first = x; continue; }
      if (!taken && !asked) throw x;
      const there = await byId(a, cal, transactionId, how).catch(() => { throw after(first, unsure(WHO)); });
      if (there) return taken && !asked && how.had ? how.had(there) : there;
      // (Outlook says it has it, and it isn't among the newest: it may well be there)
      if (taken) throw Object.assign(unsure(WHO), { silent: true as const });
      throw after(first, why === "unavailable" ? notDone(WHO) : x);
    }
  }
}
/** The page's id, in one calendar: Outlook may know an id in all of them, and something taken out of one has to go into another. */
export const idIn = (cal: string, key: string) => `${key}-${shortHash(cal)}`;
/** What was made under an id of the page's own, or null. */
export const made = (a: Account, cal: string, key: string, how: How): Promise<Raw | null> => byId(a, cal, idIn(cal, key), how);
async function byId(a: Account, cal: string, key: string, how: How): Promise<Raw | null> {
  const d = await call(WHO, { a, fetch: how.fetch, headers: UTC, silent: 8_000, url: at(cal, undefined, "", { $select: `${SELECT.$select},transactionId`, $orderby: "createdDateTime desc", $top: "50" }) });
  return ((Array.isArray(d.value) ? d.value : []) as Raw[]).find((e) => e.transactionId === key && !e.isCancelled) ?? null;
}
const drop = (a: Account, cal: string, id: unknown, how: How) => call(WHO, { a, fetch: how.fetch, method: "DELETE", url: at(cal, String(id)) });
const takeOut = (a: Account, cal: string, id: unknown, how: How) => away(() => drop(a, cal, id, how), () => read(a, cal, String(id), { fetch: how.fetch }));

const OWN = "subject,body,location,showAs,sensitivity,isAllDay,isReminderOn,reminderMinutesBeforeStart,attendees";
/** What somebody can have said about one day alone, to hold against its series. */
const wordsOf = (e: Raw) => JSON.stringify([...OWN.split(",").slice(0, -1).map((k) => (k === "body" ? e.body?.content : k === "location" ? e.location?.displayName : e[k]) ?? null), ((e.attendees ?? []) as Raw[]).map((p) => String(p?.emailAddress?.address ?? "").toLowerCase()).sort()]);
/** Outlook names them only when one series is asked for: those taken out by their day, the changed ones as events. One whose day, hours or
 *  words don't come along counts as changed. */
export async function ownDays(a: Account, cal: string, e: Raw, s: Series, from: string, how: How): Promise<OwnDays> {
  const d = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id), "", { $select: `cancelledOccurrences,exceptionOccurrences,occurrenceId,start,end,originalStartTimeZone,${OWN}`, $expand: "exceptionOccurrences" }), headers: UTC });
  const dayOf = (x: unknown) => /\.(\d{4}-\d\d-\d\d)$/.exec(String(x))?.[1] ?? "", all = ((Array.isArray(d.cancelledOccurrences) ? d.cancelledOccurrences : []) as unknown[]).map(dayOf), known = Array.isArray(d.exceptionOccurrences), words = wordsOf(d);
  const changed = ((known ? d.exceptionOccurrences : []) as Raw[]).filter((x) => {
    const day = dayOf(x.occurrenceId); if (day && day < from) return false;
    const now = x.start && x.end && day ? whenOf(x) : null;
    return !now || wordsOf(x) !== words || JSON.stringify(now.allDay ? [now.day, now.endDay] : [now.start, now.end]) !== JSON.stringify(((w) => (w.allDay ? [w.day, w.endDay] : [w.start, w.end]))(onDay(s.first, day)));
  }).length;
  return { gone: [...new Set(all)].filter((day) => day && day >= from).sort(), changed, all: known && !d["exceptionOccurrences@odata.nextLink"] };
}
const MOST = 40;
function notTooOften(gone: string[]) { if (gone.length > MOST) throw new WriteError("no", `More than ${MOST} days were taken out of this series, and Outlook only lets Kanbo do that one by one. Change it in its own calendar.`); }
/** A new series without some of its days: Outlook can't be told of them beforehand, so they're taken out of it one by one. All of it, or none. */
async function insertWithout(a: Account, cal: string, body: Raw, gone: string[], how: How): Promise<Raw> {
  notTooOften(gone);
  const made = await insert(a, cal, body, how); if (!gone.length) return made;
  try { await takeDaysOut(a, cal, made.id, gone, how); return made; }
  catch (x) {
    if (!(await takeOut(a, cal, made.id, how)).done) throw new WriteError("unavailable", "Outlook stopped halfway: the new series may be in your calendar, with days in it that were deleted. Look at Outlook before you try again.", undefined, true);
    throw x instanceof WriteError && x.reason === "unavailable" ? notDone(WHO) : x;
  }
}
/** Those of a series' days that are there, taken out of it. (`gone` in order) */
async function takeDaysOut(a: Account, cal: string, series: unknown, gone: string[], how: How): Promise<void> {
  const want = new Set(gone); let next: URL | null = at(cal, String(series), "/instances", { startDateTime: `${addDays(gone[0], -1)}T00:00:00Z`, endDateTime: `${addDays(gone[gone.length - 1], 2)}T00:00:00Z`, $select: "id,type,start,end,isAllDay,originalStartTimeZone", $top: "250" });
  const ids: string[] = [];
  for (let i = 0; next && i < 20; i++) {
    const d: Raw = await call(WHO, { a, fetch: how.fetch, url: next, headers: UTC }), more: unknown = d["@odata.nextLink"];
    for (const o of (Array.isArray(d.value) ? d.value : []) as Raw[]) if (want.has(firstDay(whenOf(o)))) ids.push(String(o.id));
    next = typeof more === "string" && more.startsWith("https://graph.microsoft.com/") ? new URL(more) : null;
  }
  for (const id of ids) { const out = await takeOut(a, cal, id, how); if (!out.done) throw out.why; }
}
const repeats = (rule: Rule, w: When): Raw => ({ recurrence: toGraph(rule, firstDay(w)) ?? wrong("Outlook can't make an event repeat like that.") });
export async function instanceAt(a: Account, cal: string, series: Raw, w: When, how: How): Promise<Raw> {
  const from = w.allDay ? Date.parse(w.day) + 43_200_000 : w.start;
  try {
    const d = await call(WHO, { a, fetch: how.fetch, headers: UTC, url: at(cal, String(series.id), "/instances", { startDateTime: new Date(from).toISOString(), endDateTime: new Date(from + 60_000).toISOString(), ...SELECT }) });
    return d.value?.[0] ?? series;
  } catch { return series; }
}

export async function create(a: Account, cal: string, w: Wanted & { when: When }, how: How, copy: Copy = {}): Promise<Raw> {
  const made = w.repeat ? aligned(w.repeat, w.when) : { when: w.when, rule: null };
  const body = { ...copy.more, ...fields(w), ...times(made.when, !!made.rule), ...(made.rule ? repeats(made.rule, made.when) : {}) };
  const e = await insertWithout(a, cal, { ...body, ...(w.meet ? await online(a, cal, how) : {}) }, made.rule ? copy.gone ?? [] : [], how);
  return made.rule ? instanceAt(a, cal, e, made.when, how) : e;
}

// ---------- series ----------
export function whenOf(e: Raw): When {
  const s = graphTime(e.start), t = graphTime(e.end);
  if (e.isAllDay) return { allDay: true, day: s.slice(0, 10), endDay: addDays(t.slice(0, 10), -1) };
  return { allDay: false, start: Date.parse(s), end: Date.parse(t), tz: webZone(e.originalStartTimeZone) ?? "UTC" };
}
export const seriesOf = (e: Raw): Series => ({ first: whenOf(e), rule: fromGraph(e.recurrence)?.rule ?? null });
export function spotOf(e: Raw, s: Series): Spot {
  const when = whenOf(e), o = typeof e.originalStart === "string" ? e.originalStart : "";
  // (only one that was moved by itself has another day than the one it's on)
  const day = e.type === "exception" && o ? localDay(o, s.first.allDay ? webZone(e.originalStartTimeZone) ?? "UTC" : s.first.tz) : firstDay(when);
  return { when, day };
}
const patch = (a: Account, cal: string, e: Raw, body: Raw, how: How) => call(WHO, { a, fetch: how.fetch, method: "PATCH", url: at(cal, String(e.id)), headers: UTC, body });
function planned(plan: Plan | null): Raw {
  if (!plan) return {};
  return { ...times(plan.when, !!plan.rule), ...(plan.rule === null ? { recurrence: null } : plan.rule ? repeats(plan.rule, plan.when) : {}) };
}
async function call_(a: Account, cal: string, w: Wanted, was: Raw, how: How): Promise<Raw> {
  if (w.meet === undefined || w.meet === !!was.isOnlineMeeting) return {};
  return w.meet ? online(a, cal, how) : wrong("Outlook can't take a video call off a meeting again. Make a new one without it.");
}

export async function change(a: Account, cal: string, ref: string, want: Wanted, how: How): Promise<Raw> {
  if (how.back) return takeBack(a, cal, ref, want, how, how.back);
  let w = want;
  const e = await read(a, cal, ref, how), which = how.which ?? "this";
  if (which === "this" || !e.seriesMasterId) {
    if (e.seriesMasterId && w.repeat !== undefined) return wrong("How it repeats can only be changed for all of them, or for this one and the ones after.");
    const s = e.recurrence ? seriesOf(e) : null;
    w = placed(w, s?.first ?? whenOf(e));
    return whole(a, cal, e, s, { day: firstDay(s?.first ?? whenOf(e)), when: s?.first ?? whenOf(e) }, w, how);
  }
  const series = await read(a, cal, e.seriesMasterId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s);
  if (which === "following" && series.isOrganizer === false) return notToCut("change");
  w = placed(w, s.first);
  const split = which === "following" ? planFollowing(s, spot, w, "Outlook") : null;
  if (!split) return whole(a, cal, series, s, spot, w, how);
  const { next } = split, kept = ownNotes(series), first = firstDay(s.first);
  // what can't be sent is found out before the old series is cut short
  const own: OwnDays | null = next.rule ? await ownDays(a, cal, series, s, spot.day, how) : null, gone = next.out(own?.gone ?? []); notTooOften(gone);
  if (own) askFirst(own, how);
  const changed = fields({ ...w, description: undefined, meet: undefined, people: undefined }, series), call2 = w.meet ?? !!series.isOnlineMeeting ? await online(a, cal, how) : {};
  const people = w.people ? fields({ people: w.people }, series).attendees : ((Array.isArray(series.attendees) ? series.attendees : []) as Raw[]).map(({ type, emailAddress }) => ({ type, emailAddress }));
  const body = {
    ...keptOf(series), subject: series.subject, location: { displayName: series.location?.displayName ?? "" }, showAs: series.showAs, sensitivity: series.sensitivity, isReminderOn: series.isReminderOn, reminderMinutesBeforeStart: series.reminderMinutesBeforeStart,
    body: w.description !== undefined ? html(w.description) : { contentType: series.body?.contentType ?? "html", content: kept.rest ? `${kept.notes}</body></html>` : kept.notes },
    ...changed, ...times(next.when, !!next.rule), ...(next.rule ? repeats(next.rule, next.when) : {}), ...(people.length ? { attendees: people } : {}), ...call2,
  };
  await patch(a, cal, series, { recurrence: toGraph(split.before, first) }, how).catch(async (x) => {
    // no answer: if it was cut after all, it goes on, or the rest would be missing
    const now = x instanceof WriteError && x.reason === "unavailable" ? await read(a, cal, String(series.id), { fetch: how.fetch }).catch(() => null) : null;
    if (!now || seriesOf(now).rule?.until !== split.before.until) throw x;
  });
  try {
    const made = await insertWithout(a, cal, body, gone, how);
    return next.rule ? instanceAt(a, cal, made, next.when, how) : made;
  } catch (x) {
    if (x instanceof WriteError && x.maybe) throw halfway(WHO);
    const back = await sure(() => patch(a, cal, series, { recurrence: series.recurrence }, how), async () => seriesOf(await read(a, cal, String(series.id), { fetch: how.fetch })).rule?.until === s.rule?.until);
    if (!back.done) throw new WriteError("unavailable", `Outlook stopped halfway: the ones from this day on ${back.done === null ? "may be" : "are"} gone from the series and couldn't be put back. Look at it in Outlook.`, undefined, true);
    throw x;
  }
}

/** A change to one event, or to all of a series (s): what comes of it is the one that was looked at.
 *  What becomes of the days that are exceptions isn't on Graph's pages. Microsoft's rules for calendars say that another pattern takes them all
 *  with it (MS-OXOCAL 3.1.4.7.3.5, MS-ASCAL 2.2.2.37), and Outlook itself warns of it for another time, shorter or longer too. So the changed
 *  ones are asked about first, and the deleted ones that came back are taken out again. */
async function whole(a: Account, cal: string, e: Raw, s: Series | null, spot: Spot, w: Wanted, how: How): Promise<Raw> {
  const call2 = await call_(a, cal, w, e, how), plan = s ? planAll(s, spot, w, "Outlook") : w.repeat ? { ...alone(w.when ?? whenOf(e)), ...aligned(w.repeat, w.when ?? whenOf(e)) } : w.when ? alone(w.when) : null;
  // (longer or shorter counts here too)
  const long = (x: When) => (x.allDay ? `${x.day}/${x.endDay}` : x.end - x.start), own = s && plan && plan.rule !== null && (moves(s, plan) || long(s.first) !== long(plan.when)) ? await ownDays(a, cal, e, s, firstDay(s.first), how) : null, gone = own ? plan!.out(own.gone) : []; if (own) askFirst(own, how); notTooOften(gone);
  const body = { ...fields(w, e), ...planned(plan), ...call2 }, put = before(e, body, s), made = await patch(a, cal, e, body, how);
  if (gone.length) await takeDaysOut(a, cal, e.id, gone, how).catch(() => { throw new WriteError("unavailable", "It was changed, but Outlook stopped answering before the days that were deleted from it were all taken out again. Look at it in Outlook."); });
  // (no way back where its days had something of their own, which went with the old time, where there's no series any more, or a call that stays)
  if (!(s && plan?.rule === null) && (!own || none(own)) && !call2.isOnlineMeeting) how.wrote?.(wayBack(e.id, put, inWords(made), !!w.people));
  return !s ? (plan?.rule ? instanceAt(a, cal, made, plan.when, how) : made) : plan?.rule === null ? made : instanceAt(a, cal, made, plan && moves(s, plan) ? plan.here : spot.when, how);
}
/** A change taken back: what was there before it, where what the change left is still there. (Outlook heeds no version, so that's looked at just
 *  before.) */
async function takeBack(a: Account, cal: string, ref: string, w: Wanted, how: How, b: Before): Promise<Raw> {
  const e = await read(a, cal, b.id, { fetch: how.fetch }), s = e.recurrence ? seriesOf(e) : null, timed = "start" in b.put;
  stillThere(b, inWords(e), !!w.people, s && timed ? await ownDays(a, cal, e, s, firstDay(s.first), how) : null);
  const made = await patch(a, cal, e, { ...fields({ people: w.people }, e), ...b.put }, how);
  if (timed && made.recurrence) return instanceAt(a, cal, made, w.when ?? whenOf(made), how);
  return s && !timed && ref !== b.id ? read(a, cal, ref, { fetch: how.fetch }).catch(() => made) : made;
}
/** What a change can touch, and so what an Undo of one can write back: as it is now, of the fields that go into `body`. */
export const TOUCHED = ["subject", "body", "location", "start", "end", "isAllDay", "recurrence", "showAs", "sensitivity", "isReminderOn", "reminderMinutesBeforeStart"] as const;
function before(e: Raw, body: Raw, s: Series | null): Raw {
  const has = (k: string) => k in body, at = e.location ?? {};
  return {
    ...(has("subject") ? { subject: e.subject ?? "" } : {}), ...(has("body") ? { body: { contentType: e.body?.contentType ?? "html", content: e.body?.content ?? "" } } : {}),
    ...(has("location") ? { location: { displayName: at.displayName ?? "", ...Object.fromEntries(["address", "coordinates", "locationEmailAddress", "locationUri"].filter((k) => at[k]).map((k) => [k, at[k]])) } } : {}),
    ...(has("start") ? { ...times(s?.first ?? whenOf(e), !!s), ...(has("recurrence") || s ? { recurrence: e.recurrence ?? null } : {}) } : {}),
    ...(has("showAs") ? { showAs: e.showAs ?? "busy" } : {}), ...(has("sensitivity") ? { sensitivity: e.sensitivity ?? "normal" } : {}),
    ...(has("isReminderOn") ? { isReminderOn: e.isReminderOn !== false, ...(Number.isInteger(e.reminderMinutesBeforeStart) ? { reminderMinutesBeforeStart: e.reminderMinutesBeforeStart } : {}) } : {}),
  };
}
/** What each of those fields says, in words that are the same however Outlook puts it: a time by the moment and its zone, a rule by its days,
 *  people by their addresses, notes without the spaces between the lines. */
function inWords(e: Raw): Record<string, string> {
  const w = whenOf(e), r = fromGraph(e.recurrence), people = (Array.isArray(e.attendees) ? e.attendees : []) as Raw[];
  return {
    subject: e.subject ?? "", body: String(e.body?.content ?? "").replace(/\s+/g, " ").trim(), location: e.location?.displayName ?? "", isAllDay: String(!!e.isAllDay),
    start: w.allDay ? w.day : `${w.start} ${w.tz}`, end: w.allDay ? w.endDay : `${w.end}`, recurrence: !e.recurrence ? "" : r ? daysInWords(r.rule, r.start) : JSON.stringify(e.recurrence),
    showAs: e.showAs ?? "busy", sensitivity: e.sensitivity ?? "normal", isReminderOn: String(e.isReminderOn !== false), reminderMinutesBeforeStart: String(e.reminderMinutesBeforeStart ?? ""),
    people: people.map((p) => `${String(p?.emailAddress?.address ?? "").toLowerCase()} ${p?.type ?? "required"}`).sort().join(),
  };
}

/** (as calGoogle.ts. Outlook puts what's deleted in another folder, where it's called something else: so it says the same of what was deleted and
 *  of what was put elsewhere, and being gone has to do) */
export const deleted = (): Promise<boolean> => Promise.resolve(true);
export async function remove(a: Account, cal: string, ref: string, how: How): Promise<void> {
  const which = how.which ?? "this";
  try {
    const e = await read(a, cal, ref, how);
    let gone = e;
    if (which !== "this" && e.seriesMasterId) {
      const series = await read(a, cal, e.seriesMasterId, { fetch: how.fetch }), s = seriesOf(series); if (which === "following" && series.isOrganizer === false) return notToCut("delete");
      const split = which === "following" ? planFollowing(s, spotOf(e, s), {}, "Outlook") : null;
      if (split) { await patch(a, cal, series, { recurrence: toGraph(split.before, firstDay(s.first)) }, how); return; }
      gone = series;
    }
    // whoever made it can say why; the guests get that with the cancellation. Somebody who was asked says it by declining
    const say = !!how.note && gone.isOrganizer === true && Array.isArray(gone.attendees) && gone.attendees.length > 0;
    if (how.note && gone.isOrganizer === false && yours(a, cal, gone)) await call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, String(gone.id), "/decline"), body: { comment: how.note, sendResponse: true } });
    await call(WHO, { a, fetch: how.fetch, method: say ? "POST" : "DELETE", url: at(cal, String(gone.id), say ? "/cancel" : ""), ...(say ? { body: { comment: how.note } } : {}) });
  } catch (x) { if (how.there || !(x instanceof WriteError) || x.reason !== "gone") throw x; }
}

/** An invitation in your own main calendar, or one that names your address. */
const yours = (a: Account, cal: string, e: Raw) => isMain(a, cal) || (!!a.email && ((Array.isArray(e.attendees) ? e.attendees : []) as Raw[]).some((p) => String(p?.emailAddress?.address ?? "").toLowerCase() === a.email.toLowerCase()));
const SAID = { yes: "accept", no: "decline", maybe: "tentativelyAccept" } as const, AS = { yes: "accepted", no: "declined", maybe: "tentativelyAccepted" } as const;
export async function answer(a: Account, cal: string, ref: string, said: keyof typeof SAID, how: How): Promise<Raw> {
  const now = { fetch: how.fetch }, one = await read(a, cal, ref, now), all = how.which === "all" && !!one.seriesMasterId, e = all ? await read(a, cal, one.seriesMasterId, now) : one;
  if (e.isOrganizer === true) throw new WriteError("no", "Nobody has asked this calendar to answer that event.");
  if (!yours(a, cal, e)) return notYours();
  const say = (id: string) => call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, id, `/${SAID[said]}`), body: { comment: how.note ?? "", sendResponse: how.tell !== false } }), has = (x: Raw) => x.responseStatus?.response;
  await say(String(e.id));
  // (a day that was answered by itself before may keep that: the one that was pressed says the same as the others then)
  if (all && has(one) !== has(e)) try { if (has(await read(a, cal, ref, now)) !== AS[said]) await say(ref); } catch { /* it's read again anyway */ }
  return { ...e, responseStatus: { response: AS[said] } };   // (Outlook answers with nothing, and takes one you've declined off the calendar)
}

/** When somebody is busy. Your own calendars are read; anybody else's is asked for by address, which a personal account can't do. At most
 *  twenty in one question. */
export async function busy(a: Account, who: string[], from: string, to: string, how: Pick<How, "fetch"> & { tz?: string }): Promise<Map<string, { start: number; end: number; title?: string }[] | null>> {
  const out = new Map<string, { start: number; end: number; title?: string }[] | null>(), others: string[] = [], tz = how.tz ?? "UTC";
  const taken = (status: unknown) => ["busy", "tentative", "oof"].includes(String(status));
  for (const id of who) {
    if (id.includes("@") && id.toLowerCase() !== a.email.toLowerCase()) { others.push(id); continue; }
    const list: { start: number; end: number }[] = []; let missing = false;
    let next: URL | null = new URL(id === "primary" || id.includes("@") ? `${BASE}/calendarView` : `${place(id)}/calendarView`);
    for (const [k, v] of Object.entries({ startDateTime: from, endDateTime: to, $top: "250", $select: "start,end,isAllDay,isCancelled,showAs" })) next.searchParams.set(k, v);
    for (let i = 0; next; i++) {
      if (i === 20) throw new WriteError("unavailable", "That calendar has too much in it to read at once. Choose fewer days.");   // (half a list would look like free time)
      const d: Raw | null = await call(WHO, { a, fetch: how.fetch, url: next, headers: UTC }).catch((x) => { if (x instanceof WriteError && x.reason === "gone" && !id.includes("@") && id !== "primary") return null; throw x; });
      if (!d) { missing = true; break; }   // (that one calendar has been deleted: the account is fine)
      for (const e of (Array.isArray(d.value) ? d.value : []) as Raw[]) {
        if (e.isCancelled || !taken(e.showAs)) continue;
        const w = whenOf(e), t = w.allDay ? { start: dayStart(w.day, tz).getTime(), end: dayStart(dayAfter(w), tz).getTime() } : w;
        if (t.end > t.start) list.push({ start: t.start, end: t.end });
      }
      const more: unknown = d["@odata.nextLink"];
      next = typeof more === "string" && more.startsWith("https://graph.microsoft.com/") ? new URL(more) : null;
    }
    out.set(id, missing ? null : list);
  }
  for (let i = 0; i < others.length; i += 20) {
    const some = others.slice(i, i + 20);
    let d: Raw;
    try {
      d = await call(WHO, { a, fetch: how.fetch, method: "POST", url: `${BASE}/calendar/getSchedule`, headers: UTC, body: {
        schedules: some, startTime: { dateTime: from.slice(0, 19), timeZone: "UTC" }, endTime: { dateTime: to.slice(0, 19), timeZone: "UTC" }, availabilityViewInterval: 30 } });
    } catch (x) {
      // not allowed (a personal account): their calendars aren't shown, which is an answer
      if (!(x instanceof WriteError) || x.reason === "unavailable") throw x;
      for (const id of some) out.set(id, null);
      continue;
    }
    for (const id of some) {
      const c = ((Array.isArray(d.value) ? d.value : []) as Raw[]).find((v) => String(v?.scheduleId ?? "").toLowerCase() === id.toLowerCase());
      out.set(id, !c || c.error ? null : ((Array.isArray(c.scheduleItems) ? c.scheduleItems : []) as Raw[]).filter((x) => taken(x.status))
        .map((x) => ({ start: Date.parse(graphTime(x.start)), end: Date.parse(graphTime(x.end)), ...(typeof x.subject === "string" && x.subject && !x.isPrivate ? { title: x.subject.slice(0, 200) } : {}) })).filter((b) => b.end > b.start));
    }
  }
  return out;
}
