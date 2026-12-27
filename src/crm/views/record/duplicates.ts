/* ============================================================
   KANBO CRM: is this one here already? Pure. The same email address,
   website or phone number is a sure sign; a name that's the same once
   "Ltd", accents and punctuation are gone, or a letter or two out, is
   a likely one.
   ============================================================ */
import type { Attribute, CrmRecord, Id, NameValue, Value, Values } from "../../../../supabase/functions/_shared/crm/types";

const SUFFIX = /\b(ltd|limited|inc|incorporated|llc|llp|plc|gmbh|corp|corporation|co|company|group|holdings|the|sa|bv|ag|pty)\b/g;
/** "The Acme Company, Ltd." → "acme" (never to nothing: "The Group" keeps its words) */
export function bareName(s: string): string {
  const base = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const cut = base.replace(SUFFIX, " ").replace(/\s+/g, " ").trim();
  return cut || base;
}

/** Edits between two strings, giving up past `max`. */
export function distance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** The same name, or so close that it's worth a look. */
export function closeName(a: string, b: string): "same" | "close" | null {
  const x = bareName(a), y = bareName(b);
  if (!x || !y) return null;
  if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return "same";
  const n = Math.min(x.length, y.length);
  if (n < 5) return null;
  return distance(x, y, n >= 10 ? 2 : 1) <= (n >= 10 ? 2 : 1) ? "close" : null;
}

const strings = (v: Value | null | undefined): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v : [];
const isKey = (a: Attribute) => a.type === "email" || a.type === "domain" || a.type === "phone" || (a.unique && a.type === "text");
const SURE: Partial<Record<Attribute["type"], string>> = { email: "Same email address", domain: "Same website", phone: "Same phone number" };

/** The name being typed, as one string. */
export function typedName(values: Values, attrs: Attribute[]): string {
  const a = attrs.find((x) => x.type === "name") ?? attrs.find((x) => x.slug === "name");
  const v = a ? values[a.id] : null;
  if (!v) return "";
  return typeof v === "string" ? v : (v as NameValue).full ?? "";
}

/** What to ask the server's search for: each address or website, then the name. */
export function duplicateQueries(values: Values, attrs: Attribute[]): string[] {
  const keys = attrs.filter(isKey).flatMap((a) => strings(values[a.id]));
  const name = typedName(values, attrs).trim();
  const words = bareName(name);
  // (the start of the name too, so "Foundrize" still finds Foundrise)
  return [...new Set([...keys, ...(words.length >= 3 ? [name] : []), ...(words.length >= 5 ? [words.slice(0, 4).trim()] : [])])].slice(0, 6);
}

/** Merged away in this window: whoever did it has been told already. */
export const mergedHere = new Set<Id>();

export interface Likely { record: CrmRecord; why: string; sure: boolean }
/** The records among `found` that look like the one being made, surest first. */
export function likelyDuplicates(values: Values, attrs: Attribute[], found: CrmRecord[], except: Id[] = []): Likely[] {
  const name = typedName(values, attrs);
  const out = new Map<Id, Likely>();
  for (const record of found) {
    if (out.has(record.id) || except.includes(record.id)) continue;
    const hit = attrs.filter(isKey).find((a) => {
      const theirs = new Set(strings(record.values[a.id]).map((s) => s.toLowerCase()));
      return strings(values[a.id]).some((s) => theirs.has(s.toLowerCase()));
    });
    if (hit) { out.set(record.id, { record, why: SURE[hit.type] ?? `Same ${hit.title.toLowerCase()}`, sure: true }); continue; }
    const c = name ? closeName(name, record.name) : null;
    if (c) out.set(record.id, { record, why: c === "same" ? "Same name" : "Very similar name", sure: false });
  }
  return [...out.values()].sort((a, b) => Number(b.sure) - Number(a.sure)).slice(0, 4);
}
