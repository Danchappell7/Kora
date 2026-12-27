/* KANBO CRM — what's happened lately, for Home: emails, meetings that have been, calls, notes, deals that moved and
   records people added, as one newest-first list. What an import or the first email sync made is left out: hundreds of
   those would bury everything else. */
import { addMove } from "../../../../supabase/functions/_shared/crm/time";
import type { Change, CrmNote, Id, Interaction, Source } from "../../../../supabase/functions/_shared/crm/types";

export interface Happening {
  key: string; at: string; recordId: Id | null; by: Id | null;
  kind: "email" | "meeting" | "call" | "other" | "note" | "stage" | "created";
  /** an email's direction; a note's id; the stage's option id */
  direction?: "in" | "out" | null; noteId?: Id; stageId?: string;
  title: string | null;
  /** who it was with, and every record it's on: one of those may know whose an address is */
  people?: { name: string; email: string }[]; recordIds?: Id[];
}
const BY_HAND = new Set<Source>(["person", "workflow", "form", "ai", "api"]);

export function happenings(q: { interactions: Interaction[]; notes: CrmNote[]; changes: Change[]; stageAttr: Id | null; now: Date; ours: ReadonlySet<string> }, limit: number): Happening[] {
  const out: Happening[] = [];
  const threads = new Set<string>();
  for (const i of [...q.interactions].sort((a, b) => b.at.localeCompare(a.at))) {
    if (Date.parse(i.endsAt ?? i.at) > q.now.getTime()) continue;            // still to come: that's under Next meetings
    if (i.title === null && i.kind !== "call") continue;                     // "Private email", over and over, tells nobody anything
    // a conversation once, at its newest email
    if (i.kind === "email" && i.threadId) { if (threads.has(i.threadId)) continue; threads.add(i.threadId); }
    out.push({
      key: `i:${i.id}`, at: i.at, recordId: i.recordIds[0] ?? null, by: i.userId, kind: i.kind, direction: i.direction, title: i.title,
      people: i.participants.filter((p) => !q.ours.has(p.email.toLowerCase())), recordIds: i.recordIds,
    });
  }
  for (const n of q.notes) out.push({ key: `n:${n.id}`, at: n.createdAt, recordId: n.recordId, by: n.createdBy, kind: "note", noteId: n.id, title: n.title.trim() || n.text.trim().slice(0, 80) || null });
  const byHand = q.changes.filter((c) => !c.entryId && BY_HAND.has(c.source)).sort((a, b) => b.id - a.id), moves = new Map<Id, Change[]>();
  for (const c of byHand) if (c.kind === "created") out.push({ key: `c:${c.id}`, at: c.at, recordId: c.recordId, by: c.actor, kind: "created", title: null });
  // a deal dragged about: where it ended up, once, and not at all if it went straight back. Its first stage came with it, so that isn't a move
  for (const c of byHand.reverse()) if (c.kind === "value" && c.attributeId === q.stageAttr && c.old !== null && typeof c.new === "string") { const past = moves.get(c.recordId) ?? []; addMove(past, c); moves.set(c.recordId, past); }
  for (const past of moves.values()) { const c = past[past.length - 1]; if (c) out.push({ key: `c:${c.id}`, at: c.at, recordId: c.recordId, by: c.actor, kind: "stage", stageId: c.new as string, title: null }); }
  out.sort((a, b) => b.at.localeCompare(a.at));
  // a full inbox would push everything else off: emails take at most half, while there's anything else from the last fortnight
  const since = new Date(q.now.getTime() - 14 * 86_400_000).toISOString(), others = out.filter((x) => x.kind !== "email" && x.at >= since).length;
  let room = Math.max(Math.ceil(limit / 2), limit - others);
  return out.filter((x) => x.kind !== "email" || room-- > 0).slice(0, limit);
}
