/* ============================================================
   KANBO CRM: words in a note that haven't reached the server. Kept in
   this browser from a moment after they're typed until the save lands,
   so a crash, a closed tab or a dead battery loses nothing. Keyed by
   person, so nobody else signing in here is offered them; anything
   older than a fortnight is swept away.
   ============================================================ */
import type { DocBlock } from "../../../data/types";
import { newBlockId } from "../../../lib/docBlocks";
import { parseDocBody } from "../../../lib/docs";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

const PREFIX = "kanbo-crm-note:";
const KEEP_MS = 14 * 86400000;
interface Said { title: string; body: DocBlock[] }
export interface NoteDraft extends Said {
  /** the note's updatedAt the words were typed on; "" for a new note */ base: string;
  /** what it said then: with it, these words can be put together with whatever has been saved since */ from: Said;
  /** the record it was being written on, when that has gone */ about?: Id;
  at: number;
}
const keyOf = (user: Id, slot: string) => `${PREFIX}${user}:${slot}`;
/** Where a note's words are kept: its id, or "new:<record>" before it has one. */
export const draftSlot = (noteId: Id | null, recordId: Id | null) => noteId ?? `new:${recordId ?? "none"}`;

function store(): Storage | null { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } }

export function keepDraft(user: Id, slot: string, d: Omit<NoteDraft, "at">): void {
  try { store()?.setItem(keyOf(user, slot), JSON.stringify({ ...d, at: Date.now() })); } catch { /* full or blocked: the save still goes */ }
}
const said = (x: Partial<Said> | undefined): Said => ({ title: typeof x?.title === "string" ? x.title : "", body: parseDocBody(x?.body) });
export function readDraft(user: Id, slot: string): NoteDraft | null {
  try {
    const raw = JSON.parse(store()?.getItem(keyOf(user, slot)) ?? "null") as Partial<NoteDraft> | null;
    if (!raw || !Array.isArray(raw.body) || typeof raw.at !== "number" || Date.now() - raw.at > KEEP_MS) return null;
    return { ...said(raw), base: typeof raw.base === "string" ? raw.base : "", from: said(raw.from), ...(typeof raw.about === "string" ? { about: raw.about } : {}), at: raw.at };
  } catch { return null; }
}
export function dropDraft(user: Id, slot: string): void { try { store()?.removeItem(keyOf(user, slot)); } catch { /* blocked */ } }
/** The notes with no id yet that are open here, by where their words are kept, and whether each has words still on their way. */
const begun = new Map<string, Set<() => boolean>>();
/** Say one is open. What comes back says it's closed, and all of it has been sent. */
export function noteBegun(user: Id, slot: string, pending: () => boolean): () => void {
  const k = keyOf(user, slot), l = begun.get(k) ?? new Set();
  begun.set(k, l.add(pending));
  return () => { l.delete(pending); if (!l.size && begun.get(k) === l) begun.delete(k); };
}
const busy = (user: Id, slot: string): boolean => [...(begun.get(keyOf(user, slot)) ?? [])].some((f) => f());

/* What this person has sent of their notes from this browser: a hash, never the words. Another of their tabs knows by it that a change was their own. */
const OWN = "kanbo-crm-note-own:", OWN_MOST = 80;
interface Sent { base: string; sig: string; at?: string }
const ownSent = (user: Id): Sent[] => { try { const l = JSON.parse(store()?.getItem(OWN + user) ?? "[]") as unknown; return Array.isArray(l) ? l.filter((x): x is Sent => !!x && typeof x.base === "string" && typeof x.sig === "string") : []; } catch { return []; } };
/** Said before a save goes, so that it's known by the time the other tab hears of it; and again with its `at` once it's kept. */
export function noteSent(user: Id, s: Sent): void {
  try { store()?.setItem(OWN + user, JSON.stringify([...ownSent(user).filter((x) => x.base !== s.base || x.sig !== s.sig), s].slice(-OWN_MOST))); } catch { /* full or blocked: it's only said less exactly */ }
}
/** Is everything between the copy of `base` and the one that's now `sig` this person's own? One save by anybody else in between, and it isn't. */
export function onlyOwn(user: Id, base: string, sig: string): boolean {
  if (!base) return false;
  const l = ownSent(user);
  let on = l.filter((x) => x.sig === sig);
  for (let i = 0; on.length && i < OWN_MOST; i++) {
    if (on.some((x) => x.base === base)) return true;
    const before = new Set(on.map((x) => x.base));
    on = l.filter((x) => !!x.at && before.has(x.at));
  }
  return false;
}

/** said when words were moved, so that a page showing what's left can look again */
export const DRAFT_MOVED = "kanbo:crm-draft";
/** Where these were kept can't be opened any more: the next new note over there gets all of them, after any that are waiting there already.
 *  False when there were some. */
export function moveDraft(user: Id, from: string, to: string, about?: Id | null): boolean {
  const d = from === to ? null : readDraft(user, from), there = d && readDraft(user, to);
  if (!d) return true;
  const head: DocBlock[] = there && d.title.trim() ? [{ id: newBlockId(), type: "p", spans: [{ text: d.title.trim() }] }] : [];
  const body = there ? [...there.body, ...head, ...d.body.map((b) => ({ ...b, id: newBlockId() }))] : d.body;
  keepDraft(user, to, { title: there ? there.title : d.title, body, base: "", from: { title: "", body: [] }, ...(about ? { about } : {}) });
  dropDraft(user, from);
  window.dispatchEvent(new Event(DRAFT_MOVED));
  return !there;
}
/** Where a new note's words are kept. Beside those of another begun in the same place, while they're still being saved: it would be given
 *  them too, and make a second note of them. Any left there that nobody is writing come back in. */
export function newSlot(user: Id, recordId: Id | null): string {
  const own = draftSlot(null, recordId);
  let at = own;
  while (busy(user, at)) at += "+";
  if (at === own) for (const left of [`${own}+`, `${own}++`]) if (!busy(user, left)) moveDraft(user, left, own);
  return at;
}
/** A note that was being written on this record when it went: its words, and where they're kept. */
export function draftLeft(user: Id, recordId: Id): { slot: string; draft: NoteDraft } | null {
  const own = draftSlot(null, recordId);
  for (const slot of [own, `${own}+`, draftSlot(null, null)]) {
    const draft = readDraft(user, slot);
    if (draft && (slot.startsWith(own) || draft.about === recordId)) return { slot, draft };
  }
  return null;
}

/** Sweep out anything nobody came back for. */
export function sweepDrafts(): void {
  const s = store();
  if (!s) return;
  try {
    for (let i = s.length - 1; i >= 0; i--) {
      const k = s.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const at = (JSON.parse(s.getItem(k) ?? "{}") as { at?: number }).at ?? 0;
      if (Date.now() - at > KEEP_MS) s.removeItem(k);
    }
  } catch { /* blocked */ }
}
