/* ============================================================
   KANBO CRM — which attribute each column of a file belongs to, from
   its name first and what it holds second. Knows how Attio, HubSpot,
   Pipedrive and Kanbo itself name their columns.
   ============================================================ */
import type { Attribute, AttrType, CrmObject, Id } from "../../../../supabase/functions/_shared/crm/types";
import { IMPORTABLE, pieces, readValue, type ColumnPlan, type FileTable, type ImportEnv, type Part, type Scope, type Target } from "./engine";
import { allIn, tallyOf } from "./amounts";
import { dateOrder, detectType, isNothing, marksOf, readNumber } from "./read";

export const words = (t: string) => t.toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}%]+/gu, " ").trim();

export const OLD_ID = /(?:^| )(?:id|ids|guid|key)$/;
/** "Old ID", "Record ID", "HubSpot company ID": an attribute that's for them, whatever else ends in "ID". */
const RECORDS_ID = /^(?:(?:old|original|previous|former|legacy|external|source|imported|crm|attio|hubspot|pipedrive|salesforce|zoho|airtable|notion|folk|close|copper|affinity|streak|monday|capsule|insightly|freshsales) )+(?:(?:record|company|contact|person|deal|account|organi[sz]ation) )?(?:ids?|ref(?:erence)?|guid|key)$|^(?:record )?(?:ids?|guid|uuid)$/;
const oldIdRank = (a: Attribute): number => (a.archived || (a.type !== "text" && a.type !== "number" && a.type !== "url") ? 0 : RECORDS_ID.test(words(a.title)) ? 2 : OLD_ID.test(words(a.title)) || /\b(?:old|external|source) (?:id|ref)/.test(words(a.title)) ? 1 : 0);
/** The attribute that holds the IDs records had where they came from ("HubSpot ID"). `sure`: never a VAT ID. */
export const oldIdOf = (attrs: readonly Attribute[], sure = false): Attribute | undefined => attrs.reduce<Attribute | undefined>((best, a) => (oldIdRank(a) > (best ? oldIdRank(best) : sure ? 1 : 0) ? a : best), undefined);
export const OLD_ID_TITLE = "Old ID";
/** Said beside a column of them; the page offers to keep them. */
export const IDS_ELSEWHERE = "These IDs are from where the file came from. Keep them, and this file can come in again without making doubles, and notes and tasks can find their records.";

/* ---------------------------------------------------------------- headers */

export interface Header { /** the name itself, in plain lower-case words */ h: string; /** "Company > Domains": what it's a part of */ of: string | null; /** as written, without what every column repeats */ text: string }
const PREFIX = /^([\p{L} ]{3,24}?) [-–:] (?=\S)/u;
/** Pipedrive writes "Person - Name", "Person - Phone - Work": the word every column starts with says nothing. */
export function readHeaders(headers: readonly string[]): Header[] {
  const firsts = headers.map((x) => PREFIX.exec(x)?.[1].toLowerCase() ?? null);
  const common = firsts.find((f) => f && headers.length > 1 && firsts.filter((x) => x === f).length >= headers.length * 0.6) ?? null;
  return headers.map((raw, i) => {
    let text = common && firsts[i] === common ? raw.replace(PREFIX, "") : raw;
    text = text.trim();
    const cut = text.split(/\s*[>›]\s*/);
    return cut.length > 1 ? { h: words(cut[cut.length - 1]), of: words(cut.slice(0, -1).join(" ")), text } : { h: words(text), of: null, text };
  });
}

/** Common names for the attributes Kanbo starts with. */
const ALSO: Record<string, string[]> = {
  primary_email: ["email", "email address"],
  job_title: ["title", "job", "role", "position", "job role"],
  company: ["organisation", "organization", "account", "account name", "employer", "business", "company name", "organisation name", "organization name", "associated company", "primary company", "primary associated company", "current company"],
  domains: ["domain", "website", "web site", "site", "company domain", "company website", "company domain name", "website url", "web", "company url", "homepage", "url"],
  description: ["about", "bio", "summary", "company description", "about us"],
  primary_location: ["location", "address", "based in", "hq", "headquarters", "full address", "postal address"],
  linkedin: ["linkedin url", "linkedin profile", "linkedin profile url", "linkedin page", "person linkedin url", "company linkedin url", "linkedin company page", "linkedin bio"],
  twitter: ["twitter", "x", "twitter url", "twitter handle", "twitter username"], facebook: ["facebook url", "facebook page", "facebook company page"], instagram: ["instagram url", "instagram handle"],
  employee_range: ["employees", "size", "company size", "headcount", "number of employees", "staff", "employee count"],
  estimated_arr: ["revenue", "annual revenue", "turnover", "arr", "estimated arr", "estimated revenue"], funding_raised: ["funding", "total funding", "raised", "funding raised usd", "total money raised"],
  foundation_date: ["founded", "year founded", "founded on", "established"], categories: ["industry", "category", "sector", "tags"],
  owner: ["account owner", "contact owner", "company owner", "deal owner", "lead owner", "assigned to", "rep", "sales rep", "assignee", "record owner", "relationship owner"],
  stage: ["status", "deal stage", "pipeline stage", "phase"], value: ["amount", "deal value", "deal amount", "price", "worth", "total", "opportunity amount"],
  close_date: ["closing date", "expected close date", "closes", "expected close", "close"],
  associated_company: ["company", "company name", "account", "account name", "organisation", "organization", "client", "customer"], associated_people: ["contact", "contacts", "contact name", "person", "people", "associated contact", "associated contacts", "contact person", "primary contact", "participants"],
  associated_deals: ["deals", "associated deal"], team: ["people", "contacts", "associated contacts"],
};
const NAME_PARTS: Record<string, Part> = {
  "first name": "first", firstname: "first", "given name": "first", forename: "first", first: "first",
  "last name": "last", lastname: "last", surname: "last", "family name": "last", last: "last",
  "full name": "full", "contact name": "full", "display name": "full", record: "full",
};
const PLACE_PARTS: Record<string, Part> = {
  street: "line1", "street address": "line1", "address line 1": "line1", "address 1": "line1", "line 1": "line1", city: "city", town: "city", "city town": "city", locality: "city",
  region: "region", state: "region", county: "region", province: "region", "state region": "region", "state county": "region", postcode: "postcode", "post code": "postcode", zip: "postcode", "zip code": "postcode", "postal code": "postcode", "zip postal code": "postcode",
  country: "country", "country region": "country", "country code": "country",
};
/** "Work email", "Email 2", "Email - Home": more columns for the same attribute, which holds several. */
const SEVERAL: Partial<Record<AttrType, RegExp>> = {
  email: /^(?:(?:work|home|personal|private|business|other|secondary|primary|main|additional|alternative|alternate|second|contact) )?e ?mails?(?: address(?:es)?)?(?: (?:work|home|personal|private|business|other|\d))?$|^mail$/,
  phone: /^(?:(?:work|home|personal|mobile|business|office|direct|main|other|secondary|primary|company|additional|cell|contact) )?(?:(?:tele)?phones?|mobile|cell|tel|(?<=contact )number)(?: phone)?(?: numbers?)?(?: (?:work|home|mobile|office|main|other|\d))?$/,
};

/* ------------------------------------------- columns nobody needs to place */

/** What other systems work out for themselves, as Kanbo does from email and calendar. */
const OWN_SUMS = /^(?:(?:last )?(?:modified|updated?)(?: at| by| date| time)|(?:last|next|latest|recent) activity(?: date| at)?|(?:first|last|next|latest) (?:calendar |email |contact |meeting )?(?:interaction|email|meeting)(?: at| by| date| when)?|last contacted|connection strength(?: legacy)?|strongest connection(?: user)?|number of (?:times contacted|.*activities|sales activities|form submissions|associated .*)|(?:open|won|lost|closed|total|done) (?:deals|activities)(?: count)?|activities(?: to do| done)?|email messages count)$/;
/** Who made it. Here that's whoever brings it in. */
const MADE_BY = /^(?:(?:record |person |deal |organi[sz]ation |company |contact |entry )?created by|creator|added to (?:the )?list by)$/;
/** The day it was first made, or put in a list. Kanbo's own says when it came in here, so the old one is kept beside it. */
const MADE_AT = /^(?:(?:record |person |deal |organi[sz]ation |company |contact |account )?created(?: at| date| on| time)?|creat(?:e|ion) date|date created|add time)$/, ADDED_AT = /^(?:(?:entry )?added(?: to (?:the )?list)?(?: at| on| date)|date added(?: to (?:the )?list)?|entry created(?: at)?)$/;
export const FIRST_MADE = "First created", FIRST_ADDED = "First added";
/** What the other system fetched or counted, which nothing here would keep right. */
const THEIR_PICTURE = /^(?:logo|avatar)(?: url)?$/, THEIR_COUNT = /^(?:twitter|x|linkedin|facebook|instagram) follower(?:s| count)$/;
/** A list's own export: each row is a place in it, and one record can have several. */
const PLACE_ID = /^(?:list )?entry id$/;

export const fromList = (headers: readonly string[]): boolean => headers.some((h) => PLACE_ID.test(words(h)) || /^added to (?:the )?list(?: at| by| on)?$/.test(words(h)));
/** Words a list's own columns go by. What's the record's own is called "Deal stage", "Deal owner" or "Job title" there. */
const LISTS_WORDS = new Set(["role", "position", "title", "status", "stage", "phase", "owner", "assignee", "assigned to", "value", "amount", "total", "price", "size", "tags", "category", "summary", "close date"]);
const STAGE = /^(?:(?:deal|pipeline|list|current) )?(?:stage|status|phase)$/;
const LINK_ID = /^(?:.+ )?(?:id|ids|guid|uuid)$/;
/** "Company > Record ID", which an export puts beside the names of linked records */
const BESIDE = /^record ids?$/;
/** Why a column is left out without anyone being asked, or null. */
function leftOut(h: Header, env: ImportEnv): string | null {
  const derived = [...env.attrs, ...env.listAttrs].some((a) => !IMPORTABLE.has(a.type) && words(a.title) === h.h);
  if (!h.of && (derived || OWN_SUMS.test(h.h))) return /interaction|email|meeting|connection|contacted/.test(h.h) ? "Kanbo works this out for itself, from your email and calendar." : "Kanbo works this out for itself.";
  if (!h.of && MADE_BY.test(h.h)) return "Kanbo keeps this itself. Here it's whoever brings them in.";
  if (!h.of && THEIR_PICTURE.test(h.h)) return "A link to a picture where the file came from. It may stop working once you leave there.";
  if (!h.of && THEIR_COUNT.test(h.h)) return "It was counted where the file came from. Nothing here would keep it up to date.";
  if (!h.of && PLACE_ID.test(h.h)) return "An ID for a place in a list, where the file came from. It means nothing here.";
  if (h.of ? BESIDE.test(h.h) : LINK_ID.test(h.h) && !env.attrs.some((a) => words(a.title) === h.h)) return "An ID from where the file came from. It means nothing here.";
  if (h.of && /^(?:latitude|longitude|line [234]|street address 2|address line 2)$/.test(h.h)) return "Not something Kanbo keeps about a place.";
  return null;
}

/* --------------------------------------------------------------- guessing */

/** Could a column holding `found` fill an attribute of `type`? */
function fits(type: AttrType, found: AttrType): boolean {
  if (type === found) return true;
  switch (type) {
    case "text": case "name": case "location": case "record": case "select": case "status": return true;
    case "user": return found === "text" || found === "select" || found === "email";
    case "number": case "currency": case "rating": return found === "number" || found === "currency";
    case "checkbox": return found === "number";
    case "date": return found === "timestamp" || found === "number";
    case "timestamp": return found === "date";
    case "url": return found === "domain" || found === "text" || found === "select";
    case "domain": return found === "url" || found === "email";
    case "phone": return found === "number" || found === "text";
    default: return false;
  }
}

/** What a list of people says about where each one works, without saying "company". */
const COMPANY_FACTS = /^(?:industry|(?:no of |number of )?employees|employee count|headcount|company size|annual revenue|(?:total )?funding|total money raised|founded|year founded)$/;
const one = (w: string) => (w === "people" ? "person" : w.replace(/ies$/, "y").replace(/([^s])s$/, "$1"));
/** What a relationship is called at the front of a column: "Company size", "Contact phone". */
const aboutWords = (a: Attribute, singular: string): string[] => [...new Set([words(a.title), words(singular), ...(a.system ? (ALSO[a.slug] ?? []).slice(0, 2) : [])].flatMap((w) => [w, one(w)]))].filter(Boolean);

export const sampleOf = (t: FileTable, col: number, max = 500): string[] => {
  const out: string[] = [];
  for (const r of t.rows) { const v = (r[col] ?? "").trim(); if (v && !isNothing(v)) { out.push(v); if (out.length >= max) break; } }
  return out;
};

export interface GuessMore {
  /** a column called Record ID holds IDs of records that are here (undefined: nobody has looked) */
  idsAreOurs?: boolean;
  /** ...and so do the ones beside linked records, "Company > Record ID" */
  linkIdsAreOurs?: boolean;
  /** links worth leaving out: attribute → why */
  leaveLinks?: ReadonlyMap<Id, string>;
}
/** Attributes of a linked record that can be filled from here: what it's called and known by says which one it is, so those link instead. */
export const goesThrough = (a: Attribute): boolean => !a.archived && !a.unique && IMPORTABLE.has(a.type) && a.type !== "record" && a.type !== "name" && a.slug !== "name";
const nameOf = (attrs: Attribute[]) => attrs.find((a) => a.slug === "name") ?? attrs.find((a) => a.type === "name");
interface Fit { score: number; target: Target }

/** The best attribute for each column. One column fills an attribute (or a part of one), except emails, phones and websites, which take several. */
export function guessColumns(table: FileTable, env: ImportEnv, more: GuessMore = {}): ColumnPlan[] {
  const samples = table.headers.map((_, i) => sampleOf(table, i));
  const found = samples.map((s) => detectType(s));
  const heads = readHeaders(table.headers);
  const singular = words(env.object.singular);
  const names = heads.some((x) => x.h === "name" || x.h === `${singular} name` || x.h === "full name" || (NAME_PARTS[x.h] ?? "full") !== "full");
  const why = heads.map((x, i) => leftOut(x, env) ?? (x.h === "problem" && i === heads.length - 1 && samples[i].every((v) => /: |^[A-Z].* /.test(v)) ? "Kanbo's own notes on what to fix." : null));
  const elsewhere = env.attrs.filter((a) => a.type === "record" && !a.archived).flatMap((a) => { const o = env.objectOf(a.config.objects?.[0] ?? ""); return o && o.id !== env.object.id ? [`${words(o.singular)} `] : []; });
  const all: { col: number; key: string; fit: Fit }[] = [];
  // a list's own file from somewhere else: what isn't about the record is about its place in the list
  const listed = !!env.listId && !more.idsAreOurs && fromList(table.headers), mayMake = (scope: Scope) => (env.levelOf?.(scope === "list" ? { listId: env.listId! } : { objectId: env.object.id }) ?? 3) >= 3;

  heads.forEach(({ h, of }, col) => {
    const type = found[col].type, empty = !samples[col].length;
    const add = (score: number, target: Target, key: string) => all.push({ col, key, fit: { score, target } });
    // when it was first made, or put in the list: kept as a date of its own, since Kanbo's says when it came in here
    if (!of && listed && PLACE_ID.test(h)) {
      const old = oldIdOf(env.listAttrs, true);
      if (old) add(1, { kind: "attr", scope: "list", attr: old.id }, old.id); else if (mayMake("list")) add(1, { kind: "new", scope: "list", title: OLD_ID_TITLE, type: "text", multi: false }, "$place");
      return;
    }
    const first: Scope | null = of ? null : MADE_AT.test(h) ? "object" : ADDED_AT.test(h) && fromList(table.headers) ? "list" : null;
    if (first === "list" && !listed) why[col] ??= more.idsAreOurs ? "Kanbo keeps this itself." : "The day it was put in a list. To keep it, import this file into a list.";
    else if (first && (more.idsAreOurs || empty)) why[col] ??= "Kanbo keeps this itself.";
    else if (first && (type === "date" || type === "timestamp")) {
      const title = first === "list" ? FIRST_ADDED : FIRST_MADE, kept = (first === "list" ? env.listAttrs : env.attrs).find((a) => !a.archived && (a.type === "date" || a.type === "timestamp") && words(a.title) === words(title));
      if (kept) add(0.99, { kind: "attr", scope: first, attr: kept.id }, kept.id);
      else if (mayMake(first)) add(0.99, { kind: "new", scope: first, title, type: "date", multi: false }, `$${title}`);
      else why[col] ??= "Kanbo's own says when it came in here. Only an admin can add an attribute to keep the old date in.";
    }
    if ((h === "record id" || h === "kanbo id") && !of) {
      if (more.idsAreOurs !== false) { add(1, { kind: "id" }, "$id"); return; }
      // kept without asking: they're what a file is known again by, and what its notes and tasks point at
      const old = oldIdOf(env.attrs, true), may = (env.levelOf?.({ objectId: env.object.id }) ?? 3) >= 3;
      if (old) add(1, { kind: "attr", scope: "object", attr: old.id }, old.id); else if (may) add(1, { kind: "new", scope: "object", title: OLD_ID_TITLE, type: "text", multi: false }, "$old"); else why[col] = "An ID from where the file came from. Only an admin can add an attribute to keep it in.";
      return;
    }
    if (!of && (h === "id" || h === `${singular} id`) && !env.attrs.some((a) => !a.archived && words(a.title) === h)) { const old = oldIdOf(env.attrs, true); if (old) add(0.9, { kind: "attr", scope: "object", attr: old.id }, old.id); else why[col] = IDS_ELSEWHERE; return; }
    const called = (a: Attribute, x: string) => !!x && (x === words(a.title) || x === words(a.slug) ? 1 : a.system && ALSO[a.slug]?.includes(x) ? 0.92 : 0);
    const consider = (a: Attribute, scope: Scope) => {
      if (a.archived || !IMPORTABLE.has(a.type)) return;
      if (listed && scope === "object" && !of && LISTS_WORDS.has(h)) return;
      const title = words(a.title);
      if (a.type === "record" && scope === "object") through(a);
      if (of) {                                              // "Primary location > Locality", "Company > Domains"
        const mine = called(a, of);
        if (!mine) return;
        if (a.type === "location" && PLACE_PARTS[h]) add(0.93, { kind: "attr", scope, attr: a.id, part: PLACE_PARTS[h] }, `${a.id}/${PLACE_PARTS[h]}`);
        else if (a.type === "name" && NAME_PARTS[h]) add(0.93, { kind: "attr", scope, attr: a.id, part: NAME_PARTS[h] }, `${a.id}/${NAME_PARTS[h]}`);
        else if (a.type === "record" && BESIDE.test(h)) { const left = more.leaveLinks?.get(a.id); if (left) why[col] = left; else if (more.linkIdsAreOurs !== false && env.objectOf(a.config.objects?.[0] ?? "")) add(0.93, { kind: "link", scope, attr: a.id, by: "$record_id" }, `${a.id}/$record_id`); }
        else if (a.type === "record" && !more.leaveLinks?.has(a.id)) {
          const by = env.attrsOf(a.config.objects?.[0] ?? "").find((x) => !x.archived && x.unique && called(x, h));
          if (by) add(0.93, { kind: "link", scope, attr: a.id, by: by.id }, `${a.id}/${by.id}`);
          else if (h === "name" || h === "record") add(0.93, { kind: "link", scope, attr: a.id, by: "$name" }, `${a.id}/$name`);
        }
        return;
      }
      let score = Number(called(a, h));
      // a list usually has one set of stages, whatever they're called
      if (!score && a.type === "status" && !a.system && STAGE.test(h) && (scope === "list" ? env.listAttrs : env.attrs).filter((x) => x.type === "status" && !x.archived).length === 1) score = 0.8;
      if (scope === "object" && a.slug === "name") {
        if (!score && (h === singular || h === `${singular} name`)) score = 0.96;
        // "Record" is the display name in some exports; on a deal or a company, so is "Title"
        if (!score && (h === "record" || (a.type === "text" && (h === "title" || h === `${singular} title` || h === "display name")))) score = names && h === "title" ? 0.5 : 0.9;
      }
      let part: Part | undefined;
      if (a.type === "name") {
        part = NAME_PARTS[h] ?? (score ? "full" : undefined);
        if (NAME_PARTS[h]) score = h === "record" ? 0.9 : 0.95;
      }
      if (a.type === "location") {
        part = PLACE_PARTS[h] ?? (score ? "full" : undefined);
        if (PLACE_PARTS[h] && score < 0.9) score = 0.85;
      }
      const several = a.multi && !!SEVERAL[a.type]?.test(h) || (a.multi && a.type === "domain" && score > 0);
      if (several) score = Math.max(score, 0.92);
      if (!score && !LINK_ID.test(h) && h.length >= 4 && title.length >= 4 && (h.includes(title) || title.includes(h))) { score = 0.6; if (a.type === "name" || a.type === "location") part = "full"; }
      // a column of addresses belongs to the email attribute, whatever it's called
      if (!score && !empty && a.unique && type === a.type && (type === "email" || type === "domain")) score = 0.58;
      if (a.type === "record") {
        const left = more.leaveLinks?.get(a.id);
        const other = env.attrsOf(a.config.objects?.[0] ?? "");
        const obj = env.objectOf(a.config.objects?.[0] ?? "");
        if (!obj) return;
        const strong = other.find((x) => !x.archived && x.unique && x.type === type && (type === "email" || type === "domain"))
          ?? (type === "url" ? other.find((x) => x.unique && x.type === "domain") : undefined);
        // "Company website" beside "Company": the same relationship, found by its domain
        if (strong && (score || aboutWords(a, obj.singular).some((w) => h.startsWith(`${w} `)) || (type !== "email" && ALSO.domains.includes(h)))) { if (!left) add(Math.max(score, 0.8), { kind: "link", scope, attr: a.id, by: strong.id }, `${a.id}/${strong.id}`); return; }
        if (!strong && !score && h === `${words(obj.singular)} name`) score = 0.9;
        if (strong || !score) return;
        if (left) { if (score > 0.6) why[col] = left; return; }
        add(score, { kind: "link", scope, attr: a.id, by: "$name" }, `${a.id}/$name`);
        return;
      }
      // "Company LinkedIn" in a list of people isn't the person's own, even when there's no company to put it on
      if (!several && score < 1 && !part && elsewhere.some((w) => h.startsWith(w))) return;
      if (!score) return;
      // what's in the column has to suit; under the attribute's own name, a few bad cells don't rule it out
      if (!empty && !fits(a.type, type) && !(score >= 0.9 && mostlyReads(a, samples[col]))) score -= 0.5;
      // options that already exist are a strong sign
      if ((a.type === "select" || a.type === "status") && !empty) {
        const titles = new Set((a.config.options ?? []).map((o) => o.title.toLowerCase()));
        if (samples[col].slice(0, 50).some((v) => titles.has(v.toLowerCase()))) score += 0.04;
      }
      add(score + (scope === "list" ? 0.02 : 0), { kind: "attr", scope, attr: a.id, ...(part ? { part } : {}) }, part ? `${a.id}/${part}` : several ? `${a.id}#${col}` : a.id);
    };
    /** "Company industry", "Company > Employee range": a value of the record this one links to */
    const through = (a: Attribute) => {
      const obj = env.objectOf(a.config.objects?.[0] ?? "");
      if (!obj || a.archived || more.leaveLinks?.has(a.id) || (env.levelOf?.({ objectId: obj.id }) ?? 3) < 2) return;
      const about = aboutWords(a, obj.singular), full = of ? `${of} ${h}` : h, lead = about.filter((w) => full.startsWith(`${w} `)).sort((x, y) => y.length - x.length)[0];
      const rest = lead ? full.slice(lead.length + 1) : obj.slug === "companies" && !of && COMPANY_FACTS.test(h) ? h : null;
      if (!rest) return;
      const part = NAME_PARTS[rest];
      if (lead && (part === "first" || part === "last") && nameOf(env.attrsOf(obj.id))?.type === "name") { add(0.94, { kind: "link", scope: "object", attr: a.id, by: "$name", part }, `${a.id}/$name/${part}`); return; }
      for (const x of env.attrsOf(obj.id)) {
        if (!goesThrough(x)) continue;
        const place = x.type === "location" ? PLACE_PARTS[rest] ?? PLACE_PARTS[rest.replace(`${words(x.title)} `, "")] : undefined;
        const fit = called(x, rest) || (place ? 0.9 : 0) || (x.multi && SEVERAL[x.type]?.test(rest) ? 0.9 : 0);
        if (!fit) continue;
        const suits = empty || fits(x.type, type) || (fit >= 0.9 && mostlyReads(x, samples[col]));
        add((lead ? 0.93 + fit / 1000 : 0.7) - (suits ? 0 : 0.5), { kind: "through", via: a.id, attr: x.id, ...(x.type === "location" ? { part: place ?? "full" } : {}) }, `${a.id}>${x.id}${place ? `/${place}` : ""}${x.multi ? `#${col}` : ""}`);
      }
    };
    env.listAttrs.forEach((a) => consider(a, "list"));
    env.attrs.forEach((a) => consider(a, "object"));
  });

  function mostlyReads(a: Attribute, sample: string[]): boolean {
    if (a.type === "select" || a.type === "status" || a.type === "record") return false;
    const some = sample.slice(0, 50), how = readingOf(some);
    return some.filter((t) => pieces(a, t).every((p) => !("error" in readValue(a, p, how, env)))).length * 2 >= some.length;
  }

  const taken = new Map<number, Target>(), used = new Set<string>(), adrift = new Set<Id>();
  all.sort((x, y) => y.fit.score - x.fit.score || x.col - y.col);
  const place = () => { taken.clear(); used.clear(); for (const c of all) {
    if (c.fit.target.kind === "through" && adrift.has(c.fit.target.via)) continue;
    if (c.fit.score < 0.55 || taken.has(c.col) || used.has(c.key) || (why[c.col] && c.fit.score < 0.9)) continue;
    taken.set(c.col, c.fit.target);
    used.add(c.key); used.add(c.key.split("#")[0]);
  } };
  place();
  // a company's size says nothing on a row that doesn't say which company
  for (const t of taken.values()) if (t.kind === "through" && ![...taken.values()].some((x) => x.kind === "link" && x.attr === t.via)) adrift.add(t.via);
  if (adrift.size) place();
  // "Stage" and "Status" side by side: the second one says whether it was won
  const stage = env.attrs.find((a) => a.type === "status" && a.system && [...taken.values()].some((t) => t.kind === "attr" && t.attr === a.id));
  if (stage) heads.forEach(({ h }, col) => { if (!taken.has(col) && /^(?:deal )?status$/.test(h) && samples[col].length && samples[col].every((v) => /^(?:open|won|lost|deleted)$/i.test(v))) taken.set(col, { kind: "attr", scope: "object", attr: stage.id, part: "outcome" }); });
  // the rest of a list's own file is about each place in it, and is kept there
  const rest = (col: number): Target => {
    if (!listed || why[col] || !samples[col].length || !mayMake("list")) return { kind: "skip" };
    const made = suggestNew(table, col, "list");
    return STAGE.test(heads[col].h) && !env.listAttrs.some((a) => a.type === "status" && !a.archived) ? { ...made, type: "status", multi: false } : made;
  };
  return table.headers.map((_, col) => ({ target: taken.get(col) ?? rest(col), ...(taken.has(col) || !why[col] ? {} : { why: why[col]! }), ...readingOf(allIn(table, col)), ...(more.idsAreOurs ? { decimal: "." as const } : {}) }));
}

export function readingOf(sample: string[]): Pick<ColumnPlan, "order" | "orderSure" | "addOptions" | "share"> {
  const d = dateOrder(sample);
  return { order: d.order, orderSure: d.sure, addOptions: true, share: sharesOf(sample) === "share" };
}
/** Bare numbers for a percentage: "0.9, 0.2, 1" are shares (1 is all of it), "90, 20, 1" are percentages. Read as a column, since 1 alone could be either. */
export function sharesOf(sample: readonly string[]): "share" | "either" | "percent" {
  const marks = marksOf(sample.map((t) => [t, 1] as const)), bare = sample.filter((t) => !/%/.test(t)).map((t) => readNumber(t, null, marks)).filter((n): n is number => n !== null);
  if (bare.length < sample.length * 0.5 || !bare.length || bare.some((n) => Math.abs(n) > 1)) return "percent";
  return bare.some((n) => n % 1 !== 0) ? "share" : "either";
}

const PERCENT = /%|\b(?:per ?cent(?:age)?|probability|likelihood|chance)\b/;
const CHOICE = /\b(?:type|role|status|source|stage|priority|industry|sector|category|tier|plan|segment|label|lifecycle|channel|level|reason|pipeline|tags?)\b/;

/** What a new attribute for this column would be. */
export function suggestNew(table: FileTable, col: number, scope: Scope): Extract<Target, { kind: "new" }> {
  const sample = sampleOf(table, col), t = detectType(sample);
  const { h, text } = readHeaders(table.headers)[col];
  const title = text.replace(/[_\s]+/g, " ").trim() || `Column ${col + 1}`;
  let { type, multi } = t;
  const marks = marksOf(tallyOf(table, col)), numbers = sample.map((v) => readNumber(v, null, marks));
  const percent = type === "number" && (sample.filter((v) => /%\s*$/.test(v)).length >= sample.length * 0.5 || (PERCENT.test(h) && numbers.every((n) => n === null || (n >= 0 && n <= 100))));
  if (type === "number" && !percent && /\b(?:rating|stars?)\b/.test(h) && numbers.every((n) => n !== null && n >= 0 && n <= 5 && n % 1 === 0)) type = "rating";
  if (type === "text" && sample.length && CHOICE.test(h) && sample.every((v) => v.length <= 40) && new Set(sample.map((v) => v.toLowerCase())).size <= 40) { type = "select"; multi = sample.some((v) => /[;|]/.test(v)); }
  return { kind: "new", scope, title: title.charAt(0).toUpperCase() + title.slice(1), type, multi, ...(percent ? { percent: true } : {}) };
}


/** Does a file say who or what each row is, for this object? */
export const namesIts = (table: FileTable, env: ImportEnv): boolean => { const own = nameOf(env.attrs)?.id, by = new Set(env.attrs.filter((a) => a.id === own || a.unique).map((a) => a.id)); return guessColumns({ ...table, rows: table.rows.slice(0, 40) }, env).some((c) => c.target.kind === "attr" && by.has(c.target.attr)); };

/** Which object a file is full of, when nobody has said: its name, its columns, then how much of it finds a place. */
export function guessObject(table: FileTable, objects: readonly CrmObject[], envOf: (o: CrmObject) => ImportEnv): CrmObject | null {
  const short: FileTable = { ...table, rows: table.rows.slice(0, 40) };
  const says: [string, RegExp][] = [["companies", /compan|organi[sz]ation|accounts?\b/i], ["people", /contact|people|person|leads?\b/i], ["deals", /deals?\b|opportunit/i]];
  const firsts = table.headers.map((h) => PREFIX.exec(h)?.[1] ?? "").filter(Boolean);
  let best: CrmObject | null = null, top = 0;
  for (const o of objects) {
    const plans = guessColumns(short, envOf(o)), hits = plans.filter((p) => p.target.kind === "attr" || p.target.kind === "link").length;
    const say = says.find(([slug]) => slug === o.slug)?.[1] ?? new RegExp(`\\b(?:${[o.singular, o.plural].map((x) => x.replace(/[^\p{L}\p{N} ]/gu, ".")).join("|")})\\b`, "iu");
    let score = hits / Math.max(4, plans.length);
    if (say.test(table.name)) score += 0.6;
    if (firsts.length > table.headers.length / 2 && say.test(firsts[0])) score += 0.8;
    if (table.headers.some((h) => words(h) === `${words(o.singular)} name`)) score += 0.3;
    if (o.slug === "people" && table.headers.some((h) => (NAME_PARTS[words(h)] ?? "full") !== "full")) score += 0.5;
    if (score > top + 0.02) { top = score; best = o; }
  }
  return top >= 0.4 ? best : null;
}
