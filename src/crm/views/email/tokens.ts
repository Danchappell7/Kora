/* ============================================================
   KANBO CRM — {{tokens}} on screen: the same rules the server sends
   with (_shared/crm/tokens.ts), split into parts so a preview can show
   what was filled in, what fell back and what is still missing.
   ============================================================ */
import { useMemo } from "react";
import type { CrmRecord, Id, Row } from "../../../../supabase/functions/_shared/crm/types";
import { listTokens, lookup, renderTokens, senderVars, splitPath, type TokenScope } from "../../../../supabase/functions/_shared/crm/tokens";
import type { Crm } from "../../contracts";
import { useCrm, useRecordNames } from "../../data/store";
import { tokensFor } from "../../kit";

export type { TokenScope };
export { listTokens, renderTokens };
const TOKEN = /\{\{\s*([^{}|]+?)\s*(?:\|([^{}]*))?\}\}/g;

export interface Part { kind: "text" | "filled" | "fallback" | "missing"; text: string; path?: string }
/** A text in parts: plain, filled from the record, filled from the token's own fallback, or missing. */
export function fillParts(text: string, scope: TokenScope): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    at = m.index! + m[0].length;
    const path = m[1].trim(), found = lookup(path, scope)?.text.trim();
    out.push(found ? { kind: "filled", text: found, path } : m[2]?.trim() ? { kind: "fallback", text: m[2].trim(), path } : { kind: "missing", text: "", path });
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}
/** Tokens in these texts that have no value for this record and no fallback. */
export function missingTokens(texts: string[], scope: TokenScope): string[] {
  const out: string[] = [];
  for (const t of texts) for (const p of renderTokens(t, scope).missing) if (!out.includes(p)) out.push(p);
  return out;
}
/** Gives every {{path}} that has no words of its own these ones: {{first_name}} → {{first_name|there}}. */
export function withFallback(text: string, path: string, words: string): string {
  const w = words.replace(/[{}|\n]/g, " ").replace(/\s+/g, " ").trim();
  return w ? text.replace(TOKEN, (all, p: string, had?: string) => (p.trim() === path && !had?.trim() ? `{{${path}|${w}}}` : all)) : text;
}
/** A line with its tokens as [First name], for a title or a sentence. */
export const plainTokens = (text: string, defs: { token: string; label: string }[] = []): string => text.replace(TOKEN, (_all, path: string) => `[${tokenLabel(path.trim(), defs)}]`);
/** "company.name" → "Company › Name", or the kit's own label for it. */
export function tokenLabel(path: string, defs: { token: string; label: string }[] = []): string {
  const hit = defs.find((d) => d.token === path || d.token.split("|")[0] === path);
  if (hit) return hit.label;
  return splitPath(path).map((s) => { const w = s.replace(/_/g, " "); return w.charAt(0).toUpperCase() + w.slice(1); }).join(" › ");
}

export function scopeFor(crm: Crm, record: CrmRecord | null | undefined): TokenScope {
  const row: Row | null = record ? { record, entry: null } : null;
  return { ctx: { ...crm.evalCtx(), members: crm.members }, row, vars: senderVars(crm.me) };
}

/** Which linked records the tokens in `texts` read through, so they can be loaded before anything is called missing. */
export function linkedByTokens(crm: Pick<Crm, "attrsOf">, records: CrmRecord[], texts: string[]): Id[] {
  const heads = new Set(texts.flatMap((t) => listTokens(t).map((k) => splitPath(k.path)).filter((p) => p.length > 1).map((p) => (p[0] === "record" ? p[1] : p[0]))));
  if (!heads.size) return [];
  const out = new Set<Id>();
  for (const r of records) for (const a of crm.attrsOf({ objectId: r.objectId })) {
    if (a.type !== "record" || !heads.has(a.slug)) continue;
    for (const id of (r.values[a.id] as Id[] | null | undefined) ?? []) out.add(id);
  }
  return [...out];
}
/** scope(record) with everything its tokens reach loaded and live. */
export function useTokenScope(records: CrmRecord[], texts: string[]): { scope(r: CrmRecord | null | undefined): TokenScope; ready: boolean } {
  const crm = useCrm();
  const joined = texts.join("\n");
  const first = useMemo(() => linkedByTokens(crm, records, [joined]), [crm, records, joined]);
  const one = useRecordNames(first);
  return useMemo(() => ({ scope: (r) => scopeFor(crm, r), ready: first.every((id) => one.has(id)) }), [crm, first, one]);
}

const sender = [
  { token: "sender.first_name", label: "Your first name", group: "You" },
  { token: "sender.name", label: "Your full name", group: "You" },
  { token: "sender.email", label: "Your email", group: "You" },
];
/** The tokens a person can pick while writing to this kind of record, with the sender's own at the end. */
export function writingTokens(crm: Crm, objectId: Id | undefined) {
  const theirs = objectId ? tokensFor(crm, objectId) : [];
  return [...theirs, ...sender.filter((s) => !theirs.some((t) => t.token === s.token))];
}
/** The kind of record email is written to: People, unless this workspace renamed or removed it. */
export function peopleObjectId(crm: Pick<Crm, "object" | "objects" | "attrsOf">): Id | undefined {
  const people = crm.object("people");
  if (people?.enabled) return people.id;
  return crm.objects.find((o) => o.enabled && crm.attrsOf({ objectId: o.id }).some((a) => a.type === "email"))?.id ?? people?.id;
}
