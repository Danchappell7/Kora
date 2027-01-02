// ============================================================
// KANBO — what Google and Outlook say about an event, as the Calendar page has
// it (ExternalEvent in src/data/types.ts): your answer and the guests', the
// place, the notes, the link to join, whether it may be changed here. Pure.
// What other people wrote is passed on as it is and cleaned where it's shown.
// ============================================================
import { googleAttendees, microsoftAttendees, type Attendee } from "./attendees.ts";
import type { ProviderKey } from "./calendars.ts";
import { webZone } from "./calZones.ts";

export type Answer = "yes" | "no" | "maybe" | "asked";
export type Person = Attendee & { rsvp?: Answer; optional?: true; self?: true; note?: string };
/** Everything about an event beyond its name and time. */
export interface Details {
  attendees: Person[];
  ref: string; series?: string; etag?: string; location?: string; description?: string; link?: string;
  join?: { url: string; name: string };
  mine?: Answer; tentative?: true; free?: true; privacy?: "public" | "private";
  kind?: "focus" | "away" | "birthday" | "place";
  canEdit: boolean; canInvite: boolean;
  reminders: number[] | null; tz?: string; ownColor?: true; color?: string;
  /** a day of a series that stands at another time than the series has for it */
  moved?: true;
}
// deno-lint-ignore no-explicit-any
export type Raw = Record<string, any>;
/** What's asked of the providers, and no more: a month of this is a page's wait. */
export const GOOGLE_EVENT = "id,etag,status,htmlLink,created,summary,description,location,colorId,organizer(email,displayName,self),start,end,recurringEventId,originalStartTime,transparency,visibility,iCalUID,attendees(email,displayName,organizer,resource,self,optional,responseStatus,comment),hangoutLink,conferenceData(entryPoints(entryPointType,uri),conferenceSolution(name)),guestsCanInviteOthers,guestsCanModify,locked,reminders,eventType";
export const GOOGLE_FIELDS = `nextPageToken,accessRole,items(${GOOGLE_EVENT})`;
export const GRAPH_SELECT = "id,iCalUId,subject,body,start,end,isAllDay,isCancelled,type,seriesMasterId,showAs,sensitivity,isOrganizer,organizer,responseStatus,attendees,location,webLink,isOnlineMeeting,onlineMeeting,onlineMeetingUrl,isReminderOn,reminderMinutesBeforeStart,originalStart,originalStartTimeZone";

/** The colours one event can have in Google (colorId 1 to 11), as Google Calendar shows them. */
export const GOOGLE_COLOURS = ["#7986cb", "#33b679", "#8e24aa", "#e67c73", "#f6bf26", "#f4511e", "#039be5", "#616161", "#3f51b5", "#0b8043", "#d50000"];
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
/** the nearest of them: its colorId */
export function googleColour(hex: string): string {
  const far = (c: string) => rgb(c).reduce((n, v, i) => n + (v - rgb(hex)[i]) ** 2, 0);
  return String(GOOGLE_COLOURS.reduce((best, c, i) => (far(c) < far(GOOGLE_COLOURS[best]) ? i : best), 0) + 1);
}

const s = (v: unknown, max = 500): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const page = (v: unknown): string | undefined => { const u = s(v, 2000); return u && /^https:\/\/[^\s"<>]+$/i.test(u) ? u : undefined; };
/** A very long note isn't sent with a month of events: opening the event asks for all of it. */
const NOTES = 4000;
const notes = (v: unknown, all: boolean) => { const t = typeof v === "string" && v.trim() ? v : undefined; return t && (all || t.length <= NOTES) ? t.slice(0, 50_000) : undefined; };

const SERVICES: [RegExp, string][] = [[/(^|\.)meet\.google\.com$/, "Google Meet"], [/(^|\.)teams\.(microsoft|live)\.com$/, "Microsoft Teams"], [/(^|\.)zoom(gov)?\.(us|com)$/, "Zoom"], [/(^|\.)webex\.com$/, "Webex"]];
const KNOWN = /^(meet\.google\.com|(?:[\w-]+\.)*zoom\.us|(?:[\w-]+\.)*zoomgov\.com|teams\.microsoft\.com|teams\.live\.com|(?:[\w-]+\.)*webex\.com)$/i;
/** (as the CRM's joinLink, which comes with the whole of the CRM) */
function joinLink(...from: unknown[]): string | null {
  for (const v of from) for (const raw of (typeof v === "string" ? v : "").slice(0, 5000).match(/https:\/\/[^\s<>"']+/gi) ?? []) {
    let u: URL;
    try { u = new URL(raw.replace(/[.,;)\]]+$/, "")); } catch { continue; }
    if (!u.username && !u.password && !u.port && KNOWN.test(u.hostname) && u.pathname.length > 1 && u.href.length <= 2000) return u.href;
  }
  return null;
}
/** The link to join by video, from the first of these that has one: only the services people know (joinLink), since an invitation can say anything. */
export function joinOf(...from: unknown[]): { url: string; name: string } | undefined {
  const url = joinLink(...from.map((v) => (typeof v === "string" ? v.replace(/&amp;/gi, "&") : v)));
  if (!url) return undefined;
  const host = new URL(url).hostname.toLowerCase();
  return { url, name: SERVICES.find(([re]) => re.test(host))?.[1] ?? "Video call" };
}

const ANSWERS: Record<string, Answer> = { accepted: "yes", declined: "no", tentative: "maybe", needsAction: "asked", organizer: "yes", tentativelyAccepted: "maybe", notResponded: "asked" };
const addr = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const withMore = (list: Attendee[], more: Map<string, Partial<Person>>): Person[] => list.map((a) => ({ ...a, ...more.get(a.email) }));
const some = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== false)) as T;

/** ctx.role: what this calendar lets the account do; ctx.writes: whether the account lets Kanbo; ctx.all: one event by itself, with the whole of its notes;
 *  ctx.main: it's in the account's main calendar. In somebody else's calendar "self" is them, so there only your own address is you. */
export interface Seen { writes: boolean; role?: string; email?: string; all?: boolean; main?: boolean }
const may = (c: Seen) => c.writes && (c.role === undefined || c.role === "owner" || c.role === "writer");

export function googleDetails(e: Raw, c: Seen): Details {
  const guests = (Array.isArray(e.attendees) ? e.attendees : []).filter((a: Raw) => a && a.resource !== true) as Raw[], mail = addr(c.email), you = (a: Raw | undefined) => (a?.self === true && !!c.main) || (!!mail && addr(a?.email) === mail), me = guests.find((a) => a.self === true && you(a));
  const more = new Map(guests.map((a) => [addr(a.email), some({ rsvp: ANSWERS[a.responseStatus], optional: a.optional === true || undefined, self: you(a) || undefined, note: s(a.comment) }) as Partial<Person>]));
  if (you(e.organizer)) more.set(addr(e.organizer.email), { ...more.get(addr(e.organizer.email)), self: true });
  const points = (Array.isArray(e.conferenceData?.entryPoints) ? e.conferenceData.entryPoints : []).filter((p: Raw) => p?.entryPointType === "video").map((p: Raw) => p.uri);
  // the calendar it's in made it (organizer.self), or whoever did lets its guests change it
  const own = !e.organizer || e.organizer.self === true, kept = e.locked === true || ["birthday", "workingLocation", "fromGmail"].includes(e.eventType);
  const canEdit = may(c) && !kept && (own || e.guestsCanModify === true), colour = GOOGLE_COLOURS[Number(e.colorId) - 1];
  const place = e.originalStartTime, moved = !!place && !!e.start && (place.date || e.start.date ? place.date !== e.start.date : Date.parse(place.dateTime) !== Date.parse(e.start.dateTime));
  return {
    ...some({
      series: s(e.recurringEventId, 1024), moved: moved || undefined, etag: s(e.etag, 200), location: s(e.location, 1000), description: notes(e.description, !!c.all), link: page(e.htmlLink),
      join: joinOf(e.hangoutLink, ...points, e.location, e.description),
      mine: own ? undefined : ANSWERS[me?.responseStatus], tentative: e.status === "tentative" ? true as const : undefined, free: e.transparency === "transparent" ? true as const : undefined,
      privacy: e.visibility === "public" ? "public" as const : e.visibility === "private" || e.visibility === "confidential" ? "private" as const : undefined,
      kind: ({ focusTime: "focus", outOfOffice: "away", birthday: "birthday", workingLocation: "place" } as Record<string, Details["kind"]>)[e.eventType],
      tz: webZone(e.start?.timeZone), ...(colour ? { ownColor: true as const, color: colour } : {}),
    }),
    attendees: withMore(googleAttendees(e), more), ref: String(e.id ?? ""), canEdit, canInvite: canEdit || (may(c) && !kept && !!me && e.guestsCanInviteOthers !== false),
    reminders: e.reminders?.useDefault === false ? [...new Set((Array.isArray(e.reminders.overrides) ? e.reminders.overrides : []).map((r: Raw) => Number(r?.minutes)).filter((n: number) => Number.isInteger(n) && n >= 0) as number[])].sort((a, b) => a - b) : null,
  };
}

/** What Outlook puts under the notes of an online meeting: how to join it, after a line of underscores. The meeting hangs on it (take it
 *  away and it's no longer one), so Kanbo shows the notes without it and writes them back with it. In any other event such a line is
 *  somebody's own, above a message they pasted: ownNotes knows. */
export function splitNotes(html: unknown): { notes: string; rest: string } {
  const all = typeof html === "string" ? html : "", line = all.search(/_{20,}/);
  if (line < 0) return { notes: all, rest: "" };
  const at = Math.max(all.lastIndexOf("<div", line), all.lastIndexOf("<p", line), 0) || line;
  return { notes: all.slice(0, at), rest: all.slice(at) };
}
/** Outlook's notes are a whole page: what's in it. Nothing but empty lines is nothing. */
function bare(html: string): string {
  const inside = html.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "").replace(/<!--[\s\S]*?-->/g, "").trim();
  return inside.replace(/<[^>]*>|&nbsp;|&#160;|[\s\u200b]/gi, "") || /<img\b/i.test(inside) ? inside : "";
}
export const ownNotes = (e: Raw) => (e.isOnlineMeeting === true ? splitNotes(e.body?.content) : { notes: typeof e.body?.content === "string" ? e.body.content as string : "", rest: "" });
/** An event's own notes, the whole of them. */
export function notesOf(p: ProviderKey, e: Raw): string {
  if (p === "google") return typeof e.description === "string" ? e.description : "";
  const { notes: own } = ownNotes(e); return e.body?.contentType === "text" ? own : bare(own);
}
export function microsoftDetails(e: Raw, c: Seen): Details {
  const own = e.isOrganizer !== false, mail = addr(c.email);
  const more = new Map(((Array.isArray(e.attendees) ? e.attendees : []) as Raw[]).map((a) => {
    const email = addr(a?.emailAddress?.address);
    // (only whoever made it is told who hasn't answered)
    return [email, some({ rsvp: ANSWERS[a?.status?.response] ?? (own && a?.status?.response === "none" ? "asked" as const : undefined), optional: a?.type === "optional" || undefined, self: (!!mail && email === mail) || undefined }) as Partial<Person>];
  }));
  const maker = addr(e.organizer?.emailAddress?.address);
  if (maker && ((own && !!c.main) || maker === mail)) more.set(maker, { ...more.get(maker), self: true });
  const canEdit = may(c) && own;
  const mine = own || !(c.main || (mail && more.has(mail))) ? undefined : ANSWERS[e.responseStatus?.response] ?? "asked";
  // (a whole day's own start is its midnight, and Graph doesn't say whose: within a day of it is the same day)
  const place = e.type === "exception" ? Date.parse(e.originalStart) : NaN, moved = Number.isFinite(place) && (e.isAllDay ? Math.abs(place - Date.parse(graphTime(e.start))) >= 86_400_000 : place !== Date.parse(graphTime(e.start)));
  return {
    ...some({
      series: s(e.seriesMasterId, 1024), moved: moved || undefined, etag: s(e["@odata.etag"], 200), location: s(e.location?.displayName, 1000),
      description: notes(notesOf("microsoft", e), !!c.all), link: page(e.webLink),
      join: joinOf(e.onlineMeeting?.joinUrl, e.onlineMeetingUrl, e.location?.displayName, e.body?.content), mine,
      tentative: e.showAs === "tentative" && mine !== "maybe" && mine !== "asked" ? true as const : undefined, free: e.showAs === "free" ? true as const : undefined,
      privacy: e.sensitivity === "private" || e.sensitivity === "confidential" ? "private" as const : undefined, kind: e.showAs === "oof" ? "away" as const : undefined, tz: webZone(e.originalStartTimeZone),
    }),
    attendees: withMore(microsoftAttendees(e), more), ref: String(e.id ?? ""), canEdit, canInvite: canEdit,
    reminders: e.isReminderOn === false ? [] : Number.isInteger(e.reminderMinutesBeforeStart) && e.isReminderOn === true ? [e.reminderMinutesBeforeStart] : null,
  };
}

/** Outlook's times, asked for in UTC, come without a zone ("2027-01-04T09:00:00.0000000"). A whole day's is its midnight, whatever the zone. */
export const graphTime = (t: unknown): string => { const v = (t as Raw | undefined)?.dateTime; return typeof v === "string" && v ? (/[zZ]$|[+-]\d\d:\d\d$/.test(v) ? v : `${v}Z`) : ""; };
export const startOf = (p: ProviderKey, e: Raw): { start: string; end: string; allDay: boolean } => p === "google"
  ? { start: e.start?.dateTime || e.start?.date || "", end: e.end?.dateTime || e.end?.date || "", allDay: !e.start?.dateTime }
  : { start: graphTime(e.start), end: graphTime(e.end), allDay: !!e.isAllDay };
export const details = (p: ProviderKey, e: Raw, c: Seen): Details => (p === "google" ? googleDetails : microsoftDetails)(e, c);
