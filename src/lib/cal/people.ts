/* ============================================================
   KANBO — Calendar: the people in an event (pure): who they are, what
   they've answered, and the names and addresses somebody types.
   ============================================================ */
import type { EventPerson, ExternalEvent } from "../../data/types";

export const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const isEmail = (s: string): boolean => s.length <= 254 && /^[^\s@<>(),;:"\\]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(s);

export interface Guest { email: string; name?: string; optional?: boolean }
/** "Ada Park <ada@…>, ben@…": the people in it, and what's left that isn't an address */
export function readPeople(text: string): { people: Guest[]; rest: string } {
  const people: Guest[] = [], add = (email: string, name?: string) => { const e = email.toLowerCase(); if (isEmail(e) && !people.some((p) => p.email === e)) people.push({ email: e, ...(name ? { name } : {}) }); };
  const rest = text.replace(/(?:"([^"<>]{1,120})"|([^<>,;"\n]{1,120}?))\s*<\s*([^<>\s]+)\s*>/g, (all, quoted, plain, email) => { if (!isEmail(email)) return all; add(email, (quoted ?? plain).trim()); return " "; })
    .split(/[\s,;]+/).filter((w) => { const s = w.replace(/^mailto:/i, ""); if (!isEmail(s)) return !!w; add(s); return false; }).join(" ");
  return { people, rest };
}

interface Known { id: string; name: string; email: string }
const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
export function findPeople<P extends Known>(q: string, all: P[], not: string[]): P[] {
  const want = plain(q.trim());
  return all.filter((p) => !not.some((e) => sameEmail(e, p.email)) && (!want || plain(p.name).startsWith(want) || plain(p.name).split(/\s+/).some((w) => w.startsWith(want)) || p.email.toLowerCase().startsWith(want))).slice(0, 8);
}
/** "lunch with Ada and Ben": the people it can only mean */
export function namedIn<P extends Known>(title: string, all: P[], not: string[]): P[] {
  const after = /\bwith\s+(.+)$/i.exec(title)?.[1]; if (!after) return [];
  return after.split(/\s*(?:,|&|\band\b)\s*/i).flatMap((who) => {
    const w = plain(who.trim()); if (w.length < 2) return [];
    const hits = all.filter((p) => { const n = plain(p.name); return n === w || n.split(/\s+/)[0] === w; });
    return hits.length === 1 && !not.some((e) => sameEmail(e, hits[0].email)) ? hits : [];
  });
}

/** A name typed and not picked: whoever it can only mean, by the whole of it or by one whole name of theirs. Null where that's nobody or several
 *  ("Ma", or "Ada" where there are two): an invitation isn't sent on a guess. */
export function onlyMeans<P extends Known>(typed: string, all: P[]): P[] | null {
  const out: P[] = [];
  for (const who of typed.split(/\s*(?:[,;&]|\band\b)\s*/i).filter((w) => w.trim())) {
    const w = plain(who.trim()), full = all.filter((p) => plain(p.name) === w || p.email.toLowerCase() === w), hits = full.length ? full : all.filter((p) => plain(p.name).split(/\s+/).includes(w));
    if (hits.length !== 1) return null;
    out.push(hits[0]);
  }
  return out;
}

const ORDER = { yes: 0, maybe: 1, asked: 2, no: 3 };
/** whoever asked first, then you, then by their answer */
export function peopleOf(e: Pick<ExternalEvent, "attendees">): EventPerson[] {
  const rank = (p: EventPerson) => (p.organizer ? -2 : p.self ? -1 : ORDER[p.rsvp ?? "asked"]);
  return (e.attendees ?? []).map((p) => (p.declined && !p.rsvp ? { ...p, rsvp: "no" as const } : p)).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}
/** "3 yes, 1 hasn't answered" ("" from a server that doesn't say) */
export function answersWords(people: EventPerson[]): string {
  const n = (r: EventPerson["rsvp"]) => people.filter((p) => p.rsvp === r).length, asked = n("asked");
  if (!people.some((p) => p.rsvp)) return "";
  return [n("yes") && `${n("yes")} yes`, n("maybe") && `${n("maybe")} maybe`, n("no") && `${n("no")} no`, asked && `${asked} ${asked === 1 ? "hasn't" : "haven't"} answered`].filter(Boolean).join(", ");
}
export const othersIn = (e: Pick<ExternalEvent, "attendees">): EventPerson[] => (e.attendees ?? []).filter((p) => !p.self);
export const nameOf = (p: { name?: string; email: string }): string => p.name?.trim() || p.email;
/** words as part of an address. (Half an emoji, left where something was cut, can't be one: encodeURIComponent would throw) */
export const inAddress = (s: string): string => encodeURIComponent(s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (x) => (x.length === 2 ? x : "")));
export const writeTo = (emails: string[], subject: string): string => `mailto:${emails.map((e) => inAddress(e).replace(/%40/g, "@")).join(",")}?subject=${inAddress(subject)}`;
/** nobody else made it: to a calendar of another account, where it's made again and taken away here, only one's own can go */
export const isYours = (e: ExternalEvent): boolean => { const o = e.attendees?.find((a) => a.organizer); return !o || !!o.self; };
/** why an event stays as it is, said to somebody who tries to move or delete it */
export function staysWords(e: ExternalEvent, o: { writes: boolean; mayAsk?: boolean; /** it's the one that's open, with that button in it */ open?: boolean; people?: { name: string; email?: string }[] }): string {
  const who = (e.attendees ?? []).find((a) => a.organizer), mate = who && o.people?.find((x) => sameEmail(x.email ?? "", who.email));
  return !o.writes ? `Kanbo only reads your calendars for now. To change this, open ${e.provider === "microsoft" ? "Outlook" : "Google Calendar"}.`
    : o.mayAsk ? `Kanbo can only read this account. ${o.open ? "Press “Let Kanbo change this calendar” first." : "Open the event to let Kanbo change it."}` : who && !who.self ? `Only ${mate?.name || nameOf(who)} can change this.` : "This calendar can only be read.";
}
