/* ============================================================
   KANBO CRM — when two things are the same one: by the IDs records had
   where they came from, by the domain somebody writes from, and by a
   company's name with or without its "Ltd".
   ============================================================ */
import type { Attribute, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { domainOf, isPublicDomain } from "../../../../supabase/functions/_shared/crm/sync";
import { fold } from "../../../../supabase/functions/_shared/crm/values";

/** The IDs a record had where it came from. It has several once rows of a file, or two records, have become one: "a1b2; c3d4". */
export const oldIds = (v: Value | null | undefined): string[] => (typeof v === "string" || typeof v === "number" ? String(v).split(/\s*[;,|\n]\s*/).filter(Boolean) : []);
export const joinIds = (...all: (Value | null | undefined)[]): string => [...new Set(all.flatMap(oldIds))].join("; ");
/** An ID nothing else could have by chance. "12" is somebody else in the next file: it only counts beside a name or an address that agrees. */
export const unmistakable = (id: string): boolean => id.length >= 10;

const list = (v: Value | null | undefined): string[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [String(v)]);
/** The domains a record answers to: a company's own, and the ones its people write from. Never a mail provider's. */
export const hostsOf = (values: Values, attrs: readonly Attribute[]): string[] =>
  attrs.flatMap((a) => (a.type === "domain" ? list(values[a.id]) : a.type === "email" ? list(values[a.id]).map(domainOf) : [])).filter((h) => h && !isPublicDomain(h));
/** "eu.acme.co.uk" → itself, then "acme.co.uk", then "co.uk": the ones it's part of, down to two words. */
export const above = (host: string): string[] => { const p = host.split("."); return p.slice(0, -1).map((_, i) => p.slice(i).join(".")); };
export const sameSite = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

const LEGAL = /\s+(?:inc|incorporated|ltd|limited|llc|plc|gmbh|co|corp|corporation|company|llp|lp|sa|sas|sarl|ag|bv|nv|ab|as|oy|srl|spa|pty|pte)$/;
/** "Acme Ltd.", "The ACME Company" and "acme" are one name. */
export function plainName(name: string): string {
  let t = fold(name).replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^the /, "");
  for (let was = ""; was !== t;) { was = t; t = t.replace(LEGAL, ""); }
  return t;
}
