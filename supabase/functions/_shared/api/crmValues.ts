// ============================================================
// KANBO — public API v1: the CRM's values, in and out (0062).
//
// The database keeps a record's values under attribute IDS, with option ids,
// people's ids and linked records' ids inside. The API speaks SLUGS, with
// names beside the ids going out, and titles, email addresses or unique
// values (a domain, say) accepted coming in. This file is the translation:
//
//   valueOut / valuesOut   stored → JSON answer
//   valuesIn               JSON body → stored, or one plain error per field
//   attributeOut           an attribute, with the options it allows
//
// Everything that needs the database (people, other records) comes through
// the two small interfaces below. Pure: crmValues.test.ts runs it as it is.
// ============================================================
import { normalizeValue, isEmpty } from "../crm/values.ts";
import type { Attribute, AttrType, Comms, LocationValue, NameValue, Value } from "../crm/types.ts";
import { cleanText, isUuid, parseTimestamp, isRealDate, type FieldErrors } from "./validate.ts";

export type { Attribute };
export interface PersonRef { id: string; name: string | null; email: string | null }
export interface RecordRef { id: string; objectSlug: string | null; name: string | null }

/** The kinds Kanbo writes itself: they go out and never come in. */
export const READ_ONLY_TYPES: readonly AttrType[] = ["formula", "interaction", "strength"];
export const isReadOnly = (a: Pick<Attribute, "type">) => READ_ONLY_TYPES.includes(a.type);
/** Kinds that may hold several values when the attribute is `multi`. */
const LISTS: readonly AttrType[] = ["select", "user", "record", "email", "phone", "domain"];
export const isList = (a: Pick<Attribute, "type" | "multi">) => a.multi && LISTS.includes(a.type);

/** At most this many linked records per attribute: on one record, and on each record of a list. */
export const LINKS_ONE = 100;
export const LINKS_MANY = 20;

/* ------------------------------------------------------------ out */

export interface Names {
  person(id: string): PersonRef | undefined;
  record(id: string): RecordRef | undefined;
  /** a formula's result on the row being shown (undefined: it can't be worked out here) */
  formula?(a: Attribute): Value | null | undefined;
  /** the workspace's currency, for amounts with none of their own */
  currency?: string;
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : []);
export const personOut = (id: string | null | undefined, names: Names): PersonRef | null =>
  id ? names.person(id) ?? { id, name: null, email: null } : null;
const recordOut = (id: string, names: Names): RecordRef => names.record(id) ?? { id, objectSlug: null, name: null };
const optionOut = (a: Attribute, id: string) => ({ id, title: a.config.options?.find((o) => o.id === id)?.title ?? null });

/** What an attribute of this record says, for the answer. */
export function valueOut(a: Attribute, stored: unknown, comms: Comms | null, names: Names, cap = LINKS_ONE): unknown {
  if (a.type === "formula") return names.formula?.(a) ?? null;
  if (a.type === "interaction") {
    const p = a.config.comms ? (comms as Record<string, unknown> | null)?.[a.config.comms] as { at?: string; userId?: string | null; kind?: string } | undefined : undefined;
    return p?.at ? { at: p.at, kind: p.kind ?? "other", person: personOut(p.userId, names) } : null;
  }
  if (a.type === "strength") {
    if (a.config.comms === "strongest") return personOut(comms?.strongest, names);
    return comms?.strength ?? null;
  }
  const many = isList(a);
  if (isEmpty(stored)) return many ? [] : null;
  switch (a.type) {
    case "select": case "status": { const o = ids(stored).map((i) => optionOut(a, i)); return many ? o : o[0] ?? null; }
    case "user": { const o = ids(stored).map((i) => personOut(i, names)!); return many ? o : o[0] ?? null; }
    case "record": { const o = ids(stored).slice(0, cap).map((i) => recordOut(i, names)); return many ? o : o[0] ?? null; }
    case "email": case "phone": case "domain": { const o = ids(stored); return many ? o : o[0] ?? null; }
    case "name": { const n = stored as NameValue; return { first: n.first ?? "", last: n.last ?? "", full: n.full ?? "" }; }
    case "location": {
      const l = stored as LocationValue;
      return { line1: l.line1 ?? null, city: l.city ?? null, region: l.region ?? null, postcode: l.postcode ?? null, country: l.country ?? null };
    }
  }
  return stored;
}

/** { slug: value } for the attributes in use, and how many links there are where some were left out. */
export function valuesOut(attrs: Attribute[], stored: Record<string, unknown> | null, comms: Comms | null, names: Names, cap = LINKS_ONE) {
  const values: Record<string, unknown> = {}, moreLinks: Record<string, number> = {};
  for (const a of attrs) {
    if (a.archived) continue;
    const v = stored?.[a.id];
    values[a.slug] = valueOut(a, v, comms, names, cap);
    if (a.type === "record" && Array.isArray(v) && v.length > cap && isList(a)) moreLinks[a.slug] = v.length;
  }
  return { values, moreLinks: Object.keys(moreLinks).length ? moreLinks : null };
}

/** The people and records these values point at (as far as an answer shows them), to look up in one go. */
export function pointedAt(attrs: Attribute[], stored: Record<string, unknown> | null, comms: Comms | null, cap: number, people: Set<string>, records: Set<string>): void {
  for (const a of attrs) {
    if (a.archived) continue;
    if (a.type === "interaction" && a.config.comms) {
      const u = ((comms as Record<string, unknown> | null)?.[a.config.comms] as { userId?: string } | undefined)?.userId;
      if (u) people.add(u);
    } else if (a.type === "strength" && a.config.comms === "strongest" && comms?.strongest) people.add(comms.strongest);
    else if (a.type === "user") for (const i of ids(stored?.[a.id])) people.add(i);
    else if (a.type === "record") for (const i of ids(stored?.[a.id]).slice(0, cap)) records.add(i);
  }
}

/* ------------------------------------------------------------ attributes */

export function attributeOut(a: Attribute, objectSlug: (id: string) => string | undefined, currency: string) {
  const c = a.config;
  return {
    object: "crm_attribute" as const,
    id: a.id, slug: a.slug, title: a.title, description: a.description ?? "",
    type: a.type, multi: isList(a), required: a.required, unique: a.unique, readOnly: isReadOnly(a),
    options: a.type === "select" || a.type === "status"
      ? (c.options ?? []).filter((o) => !o.archived).map((o) => ({ id: o.id, title: o.title, ...(a.type === "status" ? { outcome: o.outcome ?? "open" } : {}) }))
      : null,
    objects: a.type === "record" ? (c.objects ?? []).map(objectSlug).filter((s): s is string => !!s) : null,
    currency: a.type === "currency" ? c.currency ?? currency : null,
    percent: a.type === "number" ? c.percent === true : null,
  };
}

/* ------------------------------------------------------------ in */

export interface Lookups {
  /** teammates by id, by email address, or "me" */
  person(ref: string): Promise<{ id: string } | null>;
  /** a record of one of these objects by id, or by a value of one of their unique attributes */
  record(ref: string, attr: Attribute): Promise<{ id: string } | { error: string }>;
}
export interface InOptions {
  /** the values the row has now, so `{ add, remove }` can work (an empty object when it's new); null: not allowed here */
  current: Record<string, unknown> | null;
  now?: Date; tz?: string;
}

const short = (v: unknown) => { const s = typeof v === "string" ? v : JSON.stringify(v) ?? String(v); return `"${s.length > 60 ? `${s.slice(0, 59)}…` : s}"`; };
export const optionTitles = (a: Attribute) => {
  const t = (a.config.options ?? []).filter((o) => !o.archived).map((o) => o.title);
  return t.length > 25 ? `${t.slice(0, 25).join(", ")} and ${t.length - 25} more` : t.join(", ");
};
/** What each kind takes, for errors and the docs. */
export const TAKES: Record<AttrType, string> = {
  text: "text", number: "a number", currency: "a number, like 1200.50", checkbox: "true or false", date: "a date, like \"2026-12-31\"",
  timestamp: "a time with its zone, like \"2026-12-31T09:00:00Z\"", rating: "a whole number from 1 to 5",
  select: "an option's title or id", status: "a stage's title or id",
  name: "a full name, or { first, last }", email: "an email address", phone: "a phone number, like \"+447700900123\"",
  domain: "a website domain, like \"acme.com\"", url: "a web address", location: "an address: { line1, city, region, postcode, country }",
  user: "a teammate's email address or id, or \"me\"", record: "a record's id, or a unique value such as its email address or domain",
  formula: "nothing: Kanbo works it out", interaction: "nothing: Kanbo works it out", strength: "nothing: Kanbo works it out",
};
/** Text as Postgres can keep it: no control characters, and no half of an emoji (JSON can carry both). */
export const plain = (s: string) => cleanText(s).replace(/\p{Surrogate}/gu, "\ufffd");
const DEEP = Symbol("deep"), MAX_NEST = 6;
/** A value with every text in it made plain; DEEP when it's nested further than any value is. */
function plainAll(v: unknown, left = MAX_NEST): unknown {
  if (typeof v === "string") return plain(v);
  if (!v || typeof v !== "object") return v;
  if (!left) return DEEP;
  if (Array.isArray(v)) { const l = v.map((x) => plainAll(x, left - 1)); return l.includes(DEEP) ? DEEP : l; }
  const l = Object.entries(v).map(([k, x]) => [k, plainAll(x, left - 1)] as const);
  return l.some(([, x]) => x === DEEP) ? DEEP : Object.fromEntries(l);
}

const PLACE = ["line1", "city", "region", "postcode", "country"];

/** `had`: what's in the attribute now. It may stay even if it couldn't be chosen today: somebody who has left, an archived option, a record this person can't see. */
async function oneIn(a: Attribute, raw: unknown, look: Lookups, o: InOptions, had: readonly string[]): Promise<{ v: unknown } | { error: string }> {
  const wrong = { error: `${a.title} takes ${TAKES[a.type]}. ${short(raw)} isn't one.` };
  const scalar = typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean";
  switch (a.type) {
    case "text": case "email": case "phone": case "domain": case "url":
      if (typeof raw !== "string" && !(a.type === "text" && scalar)) return wrong;
      break;
    case "number": case "currency": case "rating": if (typeof raw !== "number" && typeof raw !== "string") return wrong; break;
    case "checkbox": if (!scalar) return wrong; break;
    case "date":
      if (typeof raw !== "string") return wrong;
      if (isRealDate(raw.trim())) return { v: raw.trim() };
      return parseTimestamp(raw) ? { v: parseTimestamp(raw)!.slice(0, 10) } : wrong;
    case "timestamp": { const t = parseTimestamp(raw); return t ? { v: t } : wrong; }
    case "name":
      if (typeof raw === "object" && !Array.isArray(raw)) {
        const extra = Object.keys(raw as object).filter((k) => !["first", "last", "full"].includes(k));
        if (extra.length) return { error: `${a.title} has first, last and full, not ${extra.join(", ")}.` };
      } else if (typeof raw !== "string") return wrong;
      break;
    case "location":
      if (typeof raw === "object" && !Array.isArray(raw)) {
        const extra = Object.keys(raw as object).filter((k) => !PLACE.includes(k));
        if (extra.length) return { error: `${a.title} has ${PLACE.join(", ")}, not ${extra.join(", ")}.` };
      } else if (typeof raw !== "string") return wrong;
      break;
    case "select": case "status": {
      // what GET gave, { id, title }, may come straight back
      const ref = pick(raw, "id", "title");
      if (typeof ref !== "string") return wrong;
      if (had.includes(ref)) return { v: ref };
      const r = normalizeValue({ ...a, multi: false }, ref);
      if (r.ok && typeof r.value === "string") return { v: r.value };
      const t = optionTitles(a);
      return { error: `${short(ref)} isn't one of the ${a.type === "status" ? "stages" : "options"} for ${a.title}.${t ? ` Use one of: ${t}.` : " It has none yet."}` };
    }
    case "user": {
      const ref = pick(raw, "id", "email");
      if (typeof ref !== "string") return wrong;
      if (had.includes(ref.trim().toLowerCase())) return { v: ref.trim().toLowerCase() };
      const p = await look.person(ref.trim());
      return p ? { v: p.id } : { error: `Nobody in this workspace matches ${short(ref)}. Use a teammate's email address or id, or "me".` };
    }
    case "record": {
      const ref = pick(raw, "id");
      if (typeof ref !== "string" || !ref.trim()) return wrong;
      if (had.includes(ref.trim().toLowerCase())) return { v: ref.trim().toLowerCase() };
      const r = await look.record(ref.trim(), a);
      if ("id" in r) return { v: r.id };
      return isUuid(ref.trim()) || !/ nothing in /.test(r.error) ? r : { error: `${r.error} If it's new, create it first, or leave this out.` };
    }
  }
  const r = normalizeValue({ ...a, multi: false }, raw, { now: o.now, tz: o.tz });
  if (!r.ok && /\btoo (long|large)\b/.test(r.error)) return { error: r.error.replace(/’/g, "'") };
  if (!r.ok) return { error: `${a.title} takes ${TAKES[a.type]}. ${short(raw)} isn't ${a.type === "text" ? "that" : "one"}.` };
  return { v: r.value };
}
const pick = (raw: unknown, ...keys: string[]): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  for (const k of keys) if ((raw as Record<string, unknown>)[k]) return (raw as Record<string, unknown>)[k];
  return undefined;
};

/**
 * `{ slug: value }` from a request → `{ attribute id: stored value }`, with every problem named by field
 * (`values.stage`). null clears a value. An attribute that takes several is replaced by an array, or changed
 * with `{ "add": [...], "remove": [...] }`.
 */
export async function valuesIn(attrs: Attribute[], input: unknown, look: Lookups, o: InOptions, what = "record", at = "values"): Promise<{ values: Record<string, unknown>; fields: FieldErrors }> {
  const fields: FieldErrors = {}, values: Record<string, unknown> = {};
  if (input === undefined || input === null) return { values, fields };
  if (typeof input !== "object" || Array.isArray(input)) { fields[at] = "Send an object of attribute slugs and values."; return { values, fields }; }
  const live = attrs.filter((a) => !a.archived);
  for (const [key, sent] of Object.entries(input as Record<string, unknown>)) {
    const raw = plainAll(sent), a = live.find((x) => x.slug === key) ?? live.find((x) => x.id === key.toLowerCase()), f = `${at}.${key}`;
    if (!a) {
      const slugs = live.filter((x) => !isReadOnly(x)).map((x) => x.slug);
      fields[f] = `This ${what} has no attribute called ${short(key)}.${slugs.length ? ` It has: ${slugs.slice(0, 60).join(", ")}${slugs.length > 60 ? " and more" : ""}.` : ""}`;
      continue;
    }
    if (isReadOnly(a)) { fields[f] = `${a.title} is worked out by Kanbo, so it can't be set.`; continue; }
    if (a.id in values) { fields[f] = `${a.title} is here twice.`; continue; }
    if (raw === DEEP) { fields[f] = `${a.title} takes ${TAKES[a.type]}, and this is nested too deep to be one.`; continue; }
    const many = isList(a), had = ids(o.current?.[a.id]);
    const change = !Array.isArray(raw) && typeof raw === "object" && raw !== null && ("add" in raw || "remove" in raw) ? raw as { add?: unknown; remove?: unknown } : null;
    if (change) {
      if (!many) { fields[f] = `${a.title} takes one value, so send the value itself instead of add and remove.`; continue; }
      if (!o.current) { fields[f] = "add and remove work when you change something that's already there. Send the whole list here."; continue; }
      const extra = Object.keys(change).filter((k) => k !== "add" && k !== "remove");
      if (extra.length) { fields[f] = "Use only add and remove."; continue; }
      const got = await listIn(a, change.add ?? [], look, o, had), gone = await listIn(a, change.remove ?? [], look, o, had, true);
      if ("error" in got) { fields[f] = got.error; continue; }
      if ("error" in gone) { fields[f] = gone.error; continue; }
      const next = [...new Set([...had, ...got.v])].filter((x) => !gone.v.includes(x));
      values[a.id] = next.length ? next : null;
      continue;
    }
    if (isEmpty(raw)) { values[a.id] = null; continue; }
    if (Array.isArray(raw)) {
      if (!many && raw.length > 1) { fields[f] = `${a.title} takes one value, and this has ${raw.length}.`; continue; }
      if (!many) {
        const r = await oneIn(a, raw[0], look, o, had);
        if ("error" in r) fields[f] = r.error; else values[a.id] = a.type === "record" ? [r.v] : r.v;
        continue;
      }
    }
    if (many) {
      const r = await listIn(a, raw, look, o, had);
      if ("error" in r) fields[f] = r.error; else values[a.id] = r.v.length ? r.v : null;
      continue;
    }
    const r = await oneIn(a, raw, look, o, had);
    if ("error" in r) fields[f] = r.error; else values[a.id] = a.type === "record" ? [r.v] : r.v;
  }
  return { values, fields };
}

/** `gone`: values being taken off, which may be records or people that aren't there any more, by id. */
async function listIn(a: Attribute, raw: unknown, look: Lookups, o: InOptions, had: readonly string[], gone = false): Promise<{ v: string[] } | { error: string }> {
  const out: string[] = [], items = Array.isArray(raw) ? raw : [raw];
  if (items.length > 500) return { error: `Send up to 500 values for ${a.title} at a time.` };
  for (const x of items) {
    if (isEmpty(x)) continue;
    const id = pick(x, "id");
    if (gone && isUuid(id) && (a.type === "record" || a.type === "user")) { out.push(id.toLowerCase()); continue; }
    const r = await oneIn(a, x, look, o, had);
    if ("error" in r) return r;
    if (typeof r.v === "string" && !out.includes(r.v)) out.push(r.v);
  }
  return { v: out };
}
