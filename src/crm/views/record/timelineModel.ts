/* ============================================================
   KANBO CRM: one record's timeline, from everything that has happened
   around it. Pure. Changes, email, meetings, calls, notes, tasks,
   comments and files become one list, newest first; runs of small
   changes fold into one line ("Daniel changed 4 details"), and an
   email conversation is one line however long it runs.

   Two sources come in pages (changes and interactions). Until a page
   further back has loaded, nothing older than the oldest thing loaded
   from it is shown, so the list never has holes that fill in later.
   ============================================================ */
import type { Change, CrmCall, CrmComment, CrmFile, CrmNote, CrmTask, Id, Interaction, IsoTime, Source } from "../../../../supabase/functions/_shared/crm/types";
import { dayOf, isoDay } from "./dates";

export type TimelineKind = "email" | "meeting" | "call" | "activity" | "note" | "task" | "comment" | "change" | "file";
export const TIMELINE_KINDS: { kind: TimelineKind; label: string }[] = [
  { kind: "email", label: "Emails" }, { kind: "meeting", label: "Meetings" }, { kind: "call", label: "Calls" }, { kind: "activity", label: "Other activity" },
  { kind: "note", label: "Notes" }, { kind: "task", label: "Tasks" }, { kind: "comment", label: "Comments" },
  { kind: "file", label: "Files" }, { kind: "change", label: "Changes" },
];

interface Base { id: string; at: IsoTime; who: Id | null }
/** One attribute's journey through a run of changes: where it started and where it ended up. */
export interface FoldedChange { attributeId: Id; listId: Id | null; entryId: Id | null; old: Change["old"]; new: Change["new"]; at: IsoTime; times: number }
export type TimelineItem =
  | (Base & { kind: "change"; what: "values" | Exclude<Change["kind"], "value">; source: Source; listId: Id | null; values: FoldedChange[]; from: IsoTime })
  | (Base & { kind: "email"; interactions: Interaction[] })
  | (Base & { kind: "meeting"; interaction: Interaction })
  | (Base & { kind: "activity"; interaction: Interaction })
  | (Base & { kind: "call"; interaction: Interaction | null; call: CrmCall | null })
  | (Base & { kind: "note"; note: CrmNote })
  | (Base & { kind: "task"; task: CrmTask })
  | (Base & { kind: "comment"; comment: CrmComment; replies: number })
  | (Base & { kind: "file"; file: CrmFile });

export interface TimelineSources {
  changes: Change[]; changesDone: boolean;
  interactions: Interaction[]; interactionsDone: boolean;
  notes: CrmNote[]; calls: CrmCall[]; tasks: CrmTask[]; comments: CrmComment[]; files: CrmFile[];
}

/** changes this close together, by the same hand, are one act */
const RUN_MS = 30 * 60 * 1000;
/** values set within this long of the record being made came with it */
const BIRTH_MS = 10 * 1000;

const ms = (iso: string) => new Date(iso).getTime();
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Oldest first in → one entry per attribute, first old and last new; what ended where it began goes. */
export function foldValues(changes: Change[]): FoldedChange[] {
  const by = new Map<string, FoldedChange>();
  for (const c of [...changes].sort((a, b) => ms(a.at) - ms(b.at) || a.id - b.id)) {
    if (!c.attributeId) continue;
    const key = `${c.entryId ?? ""}:${c.attributeId}`;
    const f = by.get(key);
    if (f) { f.new = c.new; f.at = c.at; f.times++; }
    else by.set(key, { attributeId: c.attributeId, listId: c.listId, entryId: c.entryId, old: c.old, new: c.new, at: c.at, times: 1 });
  }
  return [...by.values()].filter((f) => !same(f.old, f.new));
}

/** The oldest moment the list may show: nothing older than what a half-loaded source has reached. */
export function floorOf(s: Pick<TimelineSources, "changes" | "changesDone" | "interactions" | "interactionsDone">): number {
  const oldest = (xs: { at: string }[]) => xs.reduce((m, x) => Math.min(m, ms(x.at)), Infinity);
  let floor = -Infinity;
  if (!s.changesDone) floor = Math.max(floor, s.changes.length ? oldest(s.changes) : Infinity);
  if (!s.interactionsDone) floor = Math.max(floor, s.interactions.length ? oldest(s.interactions) : Infinity);
  return floor;
}

type Loose = { at: number; seq: number; item: TimelineItem } | { at: number; seq: number; change: Change };

/** `kindIds`: only these of the workspace's own kinds of activity (none: all of them, and plain "other" ones). `told`: whether changes to an
 *  attribute are anybody's to read here (a relationship to something that's been switched off isn't). */
export function buildTimeline(s: TimelineSources, only: ReadonlySet<TimelineKind> | null = null, kindIds: ReadonlySet<Id> | null = null, told: (attributeId: Id) => boolean = () => true): TimelineItem[] {
  const want = (k: TimelineKind) => !only || only.size === 0 || only.has(k);
  const floor = floorOf({
    changes: s.changes, changesDone: s.changesDone || !want("change"),
    interactions: s.interactions, interactionsDone: s.interactionsDone || !(want("email") || want("meeting") || want("call") || want("activity")),
  });
  const loose: Loose[] = [];
  const add = (item: TimelineItem) => loose.push({ at: ms(item.at), seq: 0, item });

  if (want("change")) for (const c of s.changes) if (!c.attributeId || told(c.attributeId)) loose.push({ at: ms(c.at), seq: c.id, change: c });

  const callOf = new Map(s.calls.filter((c) => c.interactionId).map((c) => [c.interactionId!, c]));
  const threads = new Map<string, Extract<TimelineItem, { kind: "email" }>>();
  for (const i of [...s.interactions].sort((a, b) => ms(b.at) - ms(a.at))) {
    if (i.kind === "email") {
      if (!want("email")) continue;
      const open = i.threadId ? threads.get(i.threadId) : undefined;
      if (open) { open.interactions.push(i); continue; }
      const item: Extract<TimelineItem, { kind: "email" }> = { id: `e:${i.id}`, kind: "email", at: i.at, who: i.userId, interactions: [i] };
      if (i.threadId) threads.set(i.threadId, item);
      add(item);
    } else if (i.kind === "meeting") {
      if (want("meeting")) add({ id: `m:${i.id}`, kind: "meeting", at: i.at, who: i.userId, interaction: i });
    } else if (i.kind === "other") {
      if (want("activity") && (!kindIds?.size || (i.kindId && kindIds.has(i.kindId)))) add({ id: `a:${i.id}`, kind: "activity", at: i.at, who: i.userId, interaction: i });
    } else if (want("call")) {
      add({ id: `c:${i.id}`, kind: "call", at: i.at, who: i.userId, interaction: i, call: callOf.get(i.id) ?? null });
    }
  }
  const seen = new Set(s.interactions.map((i) => i.id));
  if (want("call")) for (const c of s.calls) if (!c.interactionId || !seen.has(c.interactionId)) add({ id: `c:${c.id}`, kind: "call", at: c.at, who: c.createdBy, interaction: null, call: c });
  if (want("note")) for (const n of s.notes) add({ id: `n:${n.id}`, kind: "note", at: n.createdAt, who: n.createdBy, note: n });
  if (want("task")) for (const t of s.tasks) add({ id: `t:${t.id}`, kind: "task", at: t.createdAt, who: t.createdBy, task: t });
  if (want("file")) for (const f of s.files) if (!f.noteId) add({ id: `f:${f.id}`, kind: "file", at: f.createdAt, who: f.createdBy, file: f });
  if (want("comment")) {
    const replies = new Map<Id, number>();
    for (const c of s.comments) if (c.threadId) replies.set(c.threadId, (replies.get(c.threadId) ?? 0) + 1);
    for (const c of s.comments) if (!c.threadId) add({ id: `k:${c.id}`, kind: "comment", at: c.createdAt, who: c.createdBy, comment: c, replies: replies.get(c.id) ?? 0 });
  }

  loose.sort((a, b) => b.at - a.at || b.seq - a.seq);
  return fold(loose.filter((x) => x.at >= floor));
}

/** Newest first in: fold neighbouring value changes by the same hand into one line. */
function fold(loose: Loose[]): TimelineItem[] {
  const out: TimelineItem[] = [];
  let run: Change[] = [];
  const flush = () => {
    if (!run.length) return;
    const last = run[0], first = run[run.length - 1];
    const values = foldValues(run);
    if (values.length) out.push({ id: `h:${last.id}`, kind: "change", what: "values", at: last.at, from: first.at, who: last.actor, source: last.source, listId: last.listId, values });
    run = [];
  };
  for (let i = 0; i < loose.length; i++) {
    const x = loose[i];
    if ("item" in x) { flush(); out.push(x.item); continue; }
    const c = x.change;
    if (c.kind === "value") {
      const prev = run[run.length - 1];
      if (prev && !(prev.actor === c.actor && prev.source === c.source && prev.entryId === c.entryId && ms(prev.at) - ms(c.at) <= RUN_MS && isoDay(dayOf(prev.at)) === isoDay(dayOf(c.at)))) flush();
      run.push(c);
      continue;
    }
    // what the record (or entry) started with belongs to its first line, not to a run of its own
    let born: Change[] = [];
    if (c.kind === "created" || c.kind === "entry_added") {
      const mine = (v: Change) => (c.kind === "created" ? !v.entryId : v.entryId === c.entryId) && v.actor === c.actor && Math.abs(ms(v.at) - ms(c.at)) <= BIRTH_MS;
      born = run.filter(mine);
      run = run.filter((v) => !mine(v));
      // (same moment, lower id: they sort after it)
      while (i + 1 < loose.length) {
        const n = loose[i + 1];
        if (!("change" in n) || n.change.kind !== "value" || !mine(n.change)) break;
        born.push(n.change); i++;
      }
    }
    flush();
    out.push({ id: `h:${c.id}`, kind: "change", what: c.kind as Exclude<Change["kind"], "value">, at: c.at, from: c.at, who: c.actor, source: c.source, listId: c.listId, values: foldValues(born) });
  }
  flush();
  return out;
}

export interface TimelineDay { day: string; items: TimelineItem[] }
/** Under day headers. What hasn't happened yet comes first, under "upcoming", soonest first. */
export function byDay(items: TimelineItem[], now: Date): TimelineDay[] {
  const out: TimelineDay[] = [];
  const ahead = items.filter((i) => ms(i.at) > now.getTime());
  if (ahead.length) out.push({ day: "upcoming", items: [...ahead].reverse() });
  for (const i of items) {
    if (ms(i.at) > now.getTime()) continue;
    const day = isoDay(dayOf(i.at));
    const last = out[out.length - 1];
    if (last?.day === day) last.items.push(i);
    else out.push({ day, items: [i] });
  }
  return out;
}

/** How something other than a person made a change: " with an import", " from email". Empty for a person. */
export const SOURCE_WORDS: Record<Source, string> = {
  person: "", import: "with an import", email: "from email", calendar: "from the calendar", workflow: "with a workflow", sequence: "with a sequence",
  enrichment: "from public information", ai: "with AI", api: "through the API", merge: "by merging", system: "", form: "with a form",
};
