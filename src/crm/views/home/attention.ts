/* KANBO CRM — which open deals want a look: longer in their stage than its target, or nobody has been in touch. */
import type { AttrOption, Attribute, Row } from "../../../../supabase/functions/_shared/crm/types";

export const QUIET_DAYS = 14;
const DAY = 86_400_000;
export interface Attention { row: Row; stage: AttrOption; kind: "stage" | "quiet"; days: number; target: number }

/** Whole days since; nothing known is no days at all. */
export const quietFor = (iso: string | null, now: Date): number => (iso ? Math.floor((now.getTime() - Date.parse(iso)) / DAY) : 0);

/** `since` and `touched` answer null while they don't know: a deal is never listed on a guess. */
export function needsAttention(rows: Row[], stage: Attribute | undefined, q: { since(row: Row): string | null; touched(row: Row): string | null; now: Date }): Attention[] {
  const options = new Map((stage?.config?.options ?? []).map((o) => [o.id, o]));
  const daysAgo = (iso: string | null) => quietFor(iso, q.now);
  const out: Attention[] = [];
  for (const row of rows) {
    const v = stage ? row.record.values[stage.id] : null;
    const option = typeof v === "string" ? options.get(v) : undefined;
    if (!option || option.outcome === "won" || option.outcome === "lost") continue;
    const target = option.targetDays ?? 0;
    const inStage = target > 0 ? daysAgo(q.since(row)) : 0;
    if (target > 0 && inStage > target) { out.push({ row, stage: option, kind: "stage", days: inStage, target }); continue; }
    const quiet = daysAgo(q.touched(row));
    if (quiet >= QUIET_DAYS) out.push({ row, stage: option, kind: "quiet", days: quiet, target: QUIET_DAYS });
  }
  // the furthest past its mark first
  return out.sort((a, b) => b.days / b.target - a.days / a.target || a.row.record.name.localeCompare(b.row.record.name));
}

export const latest = (...isos: (string | null | undefined)[]): string | null => isos.reduce<string | null>((a, b) => (b && (!a || b > a) ? b : a), null);
