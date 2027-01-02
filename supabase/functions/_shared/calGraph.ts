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
import { call, clockOf, dayAfter, firstDay, notTooMany, placed, shownAddress, type Copy, type How, type Wanted, type When, WriteError, wrong } from "./calEvent.ts";
import { addDays, dayStart, localDay, zonedTime } from "./crm/time.ts";
import { fromGraph, toGraph, type Rule } from "./calRepeat.ts";
import { aligned, planAll, planFollowing, type Plan, type Series, type Spot } from "./calSeries.ts";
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
const SELECT = { $select: `${GRAPH_SELECT},originalStart,recurrence,hasAttachments,${KEPT}` };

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
    b.attendees = [
      ...had.filter((p) => (p.type === "resource" || !shownAddress(mail(p))) && !want.has(mail(p))).map(({ type, emailAddress }) => ({ type, emailAddress })),
      ...w.people.map((p) => ({ type: p.optional ? "optional" : "required", emailAddress: by.get(p.email)?.emailAddress ?? { address: p.email, ...(p.name ? { name: p.name } : {}) } })),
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
 *  say what it answers then: the event, or a refusal, and then it's looked up among the newest. */
async function insert(a: Account, cal: string, body: Raw, how: How): Promise<Raw> {
  const transactionId = how.key ?? crypto.randomUUID(), ask = { a, fetch: how.fetch, method: "POST", url: at(cal), headers: UTC, body: { transactionId, ...body } };
  for (let asked = 0; ; asked++) {
    try { return await call(WHO, ask); }
    catch (x) {
      const why = x instanceof WriteError ? x.reason : "";
      if (why === "unavailable" && !asked) continue;
      if (why !== "changed" || !(asked || how.key)) throw x;
      const d: Raw = await call(WHO, { a, fetch: how.fetch, headers: UTC, url: at(cal, undefined, "", { $select: `${SELECT.$select},transactionId`, $orderby: "createdDateTime desc", $top: "50" }) }).catch(() => ({}));
      const there = ((Array.isArray(d.value) ? d.value : []) as Raw[]).find((e) => e.transactionId === transactionId && !e.isCancelled);
      if (!there) throw new WriteError("unavailable", "That may be in your calendar already. Look at Outlook before you add it again.");
      return there;
    }
  }
}
const drop = (a: Account, cal: string, id: unknown, how: How) => call(WHO, { a, fetch: how.fetch, method: "DELETE", url: at(cal, String(id)) });

/** The days that were taken out of a series, from one on. Outlook names them only when one series is asked for, and by nothing else. */
export async function goneDays(a: Account, cal: string, e: Raw, _s: Series, from: string, how: How): Promise<string[]> {
  const d = await call(WHO, { a, fetch: how.fetch, url: at(cal, String(e.id), "", { $select: "cancelledOccurrences" }), headers: UTC });
  const all = ((Array.isArray(d.cancelledOccurrences) ? d.cancelledOccurrences : []) as unknown[]).map((x) => /\.(\d{4}-\d\d-\d\d)$/.exec(String(x))?.[1] ?? "");
  return [...new Set(all)].filter((day) => day && day >= from).sort();
}
const MOST = 40;
function notTooOften(gone: string[]) { if (gone.length > MOST) throw new WriteError("no", `More than ${MOST} days were taken out of this series, and Outlook only lets Kanbo do that one by one. Change it in its own calendar.`); }
/** A new series without some of its days: Outlook can't be told of them beforehand, so they're taken out of it one by one. All of it, or none. */
async function insertWithout(a: Account, cal: string, body: Raw, gone: string[], how: How): Promise<Raw> {
  notTooOften(gone);
  const made = await insert(a, cal, body, how); if (!gone.length) return made;
  try {
    const want = new Set(gone); let next: URL | null = at(cal, String(made.id), "/instances", { startDateTime: `${addDays(gone[0], -1)}T00:00:00Z`, endDateTime: `${addDays(gone[gone.length - 1], 2)}T00:00:00Z`, $select: "id,type,start,end,isAllDay,originalStartTimeZone", $top: "250" });
    const ids: string[] = [];
    for (let i = 0; next && i < 20; i++) {
      const d: Raw = await call(WHO, { a, fetch: how.fetch, url: next, headers: UTC }), more: unknown = d["@odata.nextLink"];
      for (const o of (Array.isArray(d.value) ? d.value : []) as Raw[]) if (want.has(firstDay(whenOf(o)))) ids.push(String(o.id));
      next = typeof more === "string" && more.startsWith("https://graph.microsoft.com/") ? new URL(more) : null;
    }
    for (const id of ids) await drop(a, cal, id, how);
    return made;
  } catch (x) { await drop(a, cal, made.id, how).catch(() => {}); throw x; }
}
const repeats = (rule: Rule, w: When): Raw => ({ recurrence: toGraph(rule, firstDay(w)) ?? wrong("Outlook can't make an event repeat like that.") });
async function instanceAt(a: Account, cal: string, series: Raw, w: When, how: How): Promise<Raw> {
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
function spotOf(e: Raw, s: Series): Spot {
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
  let w = want;
  const e = await read(a, cal, ref, how), which = how.which ?? "this";
  if (which === "this" || !e.seriesMasterId) {
    if (e.seriesMasterId && w.repeat !== undefined) return wrong("How it repeats can only be changed for all of them, or for this one and the ones after.");
    const s = e.recurrence ? seriesOf(e) : null;
    w = placed(w, s?.first ?? whenOf(e));
    const plan: Plan | null = s ? planAll(s, { day: firstDay(s.first), when: s.first }, w, "Outlook") : w.repeat ? { ...aligned(w.repeat, w.when ?? whenOf(e)), moved: (d) => d } : w.when ? { when: w.when, rule: undefined, moved: (d) => d } : null;
    const made = await patch(a, cal, e, { ...fields(w, e), ...planned(plan), ...await call_(a, cal, w, e, how) }, how);
    return plan?.rule ? instanceAt(a, cal, made, plan.when, how) : made;
  }
  const series = await read(a, cal, e.seriesMasterId, { fetch: how.fetch }), s = seriesOf(series), spot = spotOf(e, s);
  w = placed(w, s.first);
  const split = which === "following" ? planFollowing(s, spot, w, "Outlook") : null;
  if (!split) {
    const plan = planAll(s, spot, w, "Outlook"), made = await patch(a, cal, series, { ...fields(w, series), ...planned(plan), ...await call_(a, cal, w, series, how) }, how);
    return plan?.rule === null ? made : instanceAt(a, cal, made, plan ? w.when ?? plan.when : spot.when, how);
  }
  const { next } = split, kept = ownNotes(series), first = firstDay(s.first);
  // what can't be sent is found out before the old series is cut short
  const gone = next.rule ? (await goneDays(a, cal, series, s, spot.day, how)).map(next.moved) : []; notTooOften(gone);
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
    try { await patch(a, cal, series, { recurrence: series.recurrence }, how); }
    catch { throw new WriteError("unavailable", "Outlook stopped halfway: the ones from this day on are gone from the series and couldn't be put back. Look at it in Outlook."); }
    throw x;
  }
}

export async function remove(a: Account, cal: string, ref: string, how: How): Promise<void> {
  const which = how.which ?? "this";
  try {
    const e = await read(a, cal, ref, how);
    let gone = e;
    if (which !== "this" && e.seriesMasterId) {
      const series = await read(a, cal, e.seriesMasterId, { fetch: how.fetch }), s = seriesOf(series), split = which === "following" ? planFollowing(s, spotOf(e, s), {}, "Outlook") : null;
      if (split) { await patch(a, cal, series, { recurrence: toGraph(split.before, firstDay(s.first)) }, how); return; }
      gone = series;
    }
    // whoever made it can say why; the guests get that with the cancellation
    const say = !!how.note && gone.isOrganizer === true && Array.isArray(gone.attendees) && gone.attendees.length > 0;
    await call(WHO, { a, fetch: how.fetch, method: say ? "POST" : "DELETE", url: at(cal, String(gone.id), say ? "/cancel" : ""), ...(say ? { body: { comment: how.note } } : {}) });
  } catch (x) { if (!(x instanceof WriteError) || x.reason !== "gone") throw x; }
}

const SAID = { yes: "accept", no: "decline", maybe: "tentativelyAccept" } as const, AS = { yes: "accepted", no: "declined", maybe: "tentativelyAccepted" } as const;
export async function answer(a: Account, cal: string, ref: string, said: keyof typeof SAID, how: How): Promise<Raw> {
  let e = await read(a, cal, ref, { fetch: how.fetch });
  if (how.which === "all" && e.seriesMasterId) e = await read(a, cal, e.seriesMasterId, { fetch: how.fetch });
  if (e.isOrganizer === true) throw new WriteError("no", "Nobody has asked this calendar to answer that event.");
  await call(WHO, { a, fetch: how.fetch, method: "POST", url: at(cal, String(e.id), `/${SAID[said]}`), body: { comment: how.note ?? "", sendResponse: how.tell !== false } });
  return { ...e, responseStatus: { response: AS[said] } };   // (Outlook answers with nothing, and takes one you've declined off the calendar)
}

/** When somebody is busy. Your own calendars are read; anybody else's is asked for by address, which a personal account can't do. At most
 *  twenty in one question. */
export async function busy(a: Account, who: string[], from: string, to: string, how: Pick<How, "fetch"> & { tz?: string }): Promise<Map<string, { start: number; end: number; title?: string }[] | null>> {
  const out = new Map<string, { start: number; end: number; title?: string }[] | null>(), others: string[] = [], tz = how.tz ?? "UTC";
  const taken = (status: unknown) => ["busy", "tentative", "oof"].includes(String(status));
  for (const id of who) {
    if (id.includes("@") && id.toLowerCase() !== a.email.toLowerCase()) { others.push(id); continue; }
    const list: { start: number; end: number }[] = [];
    let next: URL | null = new URL(id === "primary" || id.includes("@") ? `${BASE}/calendarView` : `${place(id)}/calendarView`);
    for (const [k, v] of Object.entries({ startDateTime: from, endDateTime: to, $top: "250", $select: "start,end,isAllDay,isCancelled,showAs" })) next.searchParams.set(k, v);
    for (let i = 0; next; i++) {
      if (i === 20) throw new WriteError("unavailable", "That calendar has too much in it to read at once. Choose fewer days.");   // (half a list would look like free time)
      const d: Raw = await call(WHO, { a, fetch: how.fetch, url: next, headers: UTC });
      for (const e of (Array.isArray(d.value) ? d.value : []) as Raw[]) {
        if (e.isCancelled || !taken(e.showAs)) continue;
        const w = whenOf(e), t = w.allDay ? { start: dayStart(w.day, tz).getTime(), end: dayStart(dayAfter(w), tz).getTime() } : w;
        if (t.end > t.start) list.push({ start: t.start, end: t.end });
      }
      const more: unknown = d["@odata.nextLink"];
      next = typeof more === "string" && more.startsWith("https://graph.microsoft.com/") ? new URL(more) : null;
    }
    out.set(id, list);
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
