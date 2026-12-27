/* ============================================================
   KANBO CRM KIT: {{tokens}} in a text being written: where they are, what
   they're called, and the words to use when there's nothing to put there.
   ============================================================ */
import type { TokenDef } from "./types";

export const TOKEN = /\{\{\s*([^{}|]+?)\s*(\|[^{}]*)?\}\}/g;
export interface Part { text: string; token?: string; /** what it says when there's no value */ fallback?: string }
export function tokenParts(text: string): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) { if (m.index > at) out.push({ text: text.slice(at, m.index) }); out.push({ text: m[0], token: m[1], ...(m[2]?.slice(1).trim() ? { fallback: m[2].slice(1).trim() } : {}) }); at = m.index + m[0].length; }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Short names the engine answers to as well (_shared/crm/tokens.ts): {{email}} is the first of someone's addresses, {{company.domain}} their company's. */
const SHORT = new Set(["first_name", "last_name", "full_name", "name", "email", "phone", "domain", "id", "record_id", "url", "created_at", "updated_at"]);
/** Would this token find something, going by the list? Said to be wrong only when it surely is. */
export function tokenTest(tokens: { token: string }[]): (path: string) => boolean {
  const known = new Set(tokens.map((t) => t.token)), heads = new Set<string>();
  let bare = false;
  for (const t of known) { if (!t.includes(".")) bare = true; for (let i = t.indexOf("."); i > 0; i = t.indexOf(".", i + 1)) heads.add(t.slice(0, i)); }
  return (path) => {
    if (known.has(path)) return true;
    const at = path.lastIndexOf(".");
    if (SHORT.has(path.slice(at + 1)) && (at < 0 ? bare : heads.has(path.slice(0, at)) || known.has(path.slice(0, at)))) return true;
    // further into something the list names without saying what's in it (a step's record)
    for (let i = path.indexOf("."); i > 0; i = path.indexOf(".", i + 1)) { const p = path.slice(0, i); if (known.has(p) && !heads.has(p)) return true; }
    return false;
  };
}
export const braces = (t: string) => `{{${t}}}`;
/** "company.name" as people read it: the list's own label, else its words. */
export function tokenWords(path: string, tokens: TokenDef[]): string {
  const hit = tokens.find((t) => t.token === path);
  return hit?.label ?? path.split(".").map((s) => { const w = s.replace(/_/g, " ").trim(); return w.charAt(0).toUpperCase() + w.slice(1); }).join(" › ");
}
/** The token with these words for when there's no value, or without any. */
export function withWords(path: string, words: string | null | undefined): string {
  const w = (words ?? "").replace(/[{}|\n]/g, " ").replace(/\s+/g, " ").trim();
  return `{{${path}${w ? `|${w}` : ""}}}`;
}
