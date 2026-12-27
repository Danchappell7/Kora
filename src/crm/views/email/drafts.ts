/* ============================================================
   KANBO CRM — unsent drafts and the dock they sit in.
   A draft is kept on this device from the first keystroke until it is
   sent or thrown away, so a closed tab or a failed send loses nothing.
   The dock is one per page however many <Composer>s are mounted: the
   overlays may mount one per compose() or keep one and swap its props.
   ============================================================ */
import { useSyncExternalStore } from "react";
import type { Id, MailFile } from "../../../../supabase/functions/_shared/crm/types";
import { FILES_KEEP_MS } from "./files";
import type { Recipient } from "./lib";
import type { QuoteRef } from "./quote";

export interface Draft {
  id: string; key: string; scope: string;           // scope: workspace and person
  mailboxId: Id | null;
  /** each: one email per person in recordIds, tokens filled for each */
  mode: "one" | "each";
  to: Recipient[]; cc: Recipient[]; bcc: Recipient[];
  recordIds: Id[]; leftOut: Id[];
  subject: string; body: string; threadId: string | null;
  updatedAt: number;
  /** the body with its formatting; null or missing: plain text */
  html?: string | null;
  /** files already put where the server can find them, and when the first of them was */
  attachments?: MailFile[]; filesAt?: number;
  /** one of the mailbox's other addresses; missing: its own */
  fromAddress?: string | null;
  /** missing: the mailbox's usual one. "": none. */
  signatureId?: string;
  /** the earlier email that goes underneath. Only which one: its text is read from the mailbox. */
  quote?: QuoteRef | null;
  /** a forwarded email's files: the copy on this one, or "off" */
  forwarded?: Record<string, string>;
}
export interface ComposeQuery {
  recordIds?: Id[]; to?: string[]; cc?: string[]; subject?: string; body?: string; threadId?: string | null; mailboxId?: Id;
  bcc?: string[]; html?: string | null; attachments?: MailFile[]; fromAddress?: string | null; forward?: { interactionId: Id; messageId?: string };
}

const KEY = "kanbo-crm-drafts";
const KEEP = 200;
const read = (): Draft[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]") as unknown;
    return Array.isArray(v) ? v.filter((d): d is Draft => !!d && typeof d.id === "string" && typeof d.scope === "string" && Array.isArray(d.to) && Array.isArray(d.recordIds) && typeof d.body === "string") : [];
  } catch { return []; }
};
let all: Draft[] | null = null;
const listeners = new Set<() => void>();
const load = () => (all ??= read());
const emit = () => listeners.forEach((l) => l());
const write = (next: Draft[]) => {
  all = next.slice(0, KEEP);
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* full or private: the open windows still hold it */ }
  emit();
};
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === KEY) { all = null; emit(); } else if (e.key === AWAY) { away = null; emit(); } });

/** Anything worth keeping? (an opened and untouched window isn't). In an empty new email, every address in it was put there by hand. */
export const draftHasContent = (d: Pick<Draft, "subject" | "body" | "threadId"> & Partial<Pick<Draft, "key" | "to" | "cc" | "bcc" | "attachments" | "quote">>): boolean =>
  !!d.body.trim() || (d.quote?.kind === "forward" ? !!(d.to?.length || d.cc?.length || d.bcc?.length) : !!d.attachments?.length) || (d.quote?.kind !== "forward" && !d.threadId && !!d.subject.trim()) || (d.key === "new" && !!(d.to?.length || d.cc?.length || d.bcc?.length));
/** "Ann Lee <ann@acme.com>" or a bare address */
const recipient = (s: string): Recipient => { const m = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/.exec(s); return { email: (m ? m[2] : s).trim().toLowerCase(), name: m?.[1] ?? "", recordId: null }; };
export const getDraft = (id: string): Draft | undefined => load().find((d) => d.id === id);
export const saveDraft = (d: Draft): void => { write([{ ...d, updatedAt: Date.now() }, ...load().filter((x) => x.id !== d.id)]); };
export const dropDraft = (id: string): void => { if (load().some((d) => d.id === id)) write(load().filter((d) => d.id !== id)); };
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const EMPTY: Draft[] = [];
let memo: { from: Draft[]; scope: string; list: Draft[] } | null = null;
/** My unsent drafts in this workspace, latest first. */
export function useDrafts(scope: string): Draft[] {
  return useSyncExternalStore(subscribe, () => {
    const from = load();
    if (memo?.from !== from || memo.scope !== scope) memo = { from, scope, list: from.filter((d) => d.scope === scope && draftHasContent(d)) };
    return memo.list.length ? memo.list : EMPTY;
  }, () => EMPTY);
}

/* ---------------- the dock ---------------- */
export interface DockWindow { id: string /* the draft's id */; draft: Draft; /** a draft Kanbo found by itself, not one that was asked for */ restored: boolean; /** has been open before, so nobody is added to it */ resumed: boolean; owners: Set<object>; min: boolean; big: boolean; /** bumped to pull focus back */ nudge: number; error?: string }
interface Host { close(): void }
let windows: DockWindow[] = [];
const hosts = new Map<object, Host>();
const dockListeners = new Set<() => void>();
let snapshot: { windows: DockWindow[]; leader: object | null } = { windows, leader: null };
const dockEmit = () => { snapshot = { windows, leader: hosts.keys().next().value ?? null }; dockListeners.forEach((l) => l()); };
export const useDock = () => useSyncExternalStore((cb) => { dockListeners.add(cb); return () => { dockListeners.delete(cb); }; }, () => snapshot, () => snapshot);

export const queryKey = (q: ComposeQuery): string => {
  if (q.threadId) return `thread:${q.threadId}`;
  if (q.forward) return `forward:${q.forward.interactionId}:${q.forward.messageId ?? ""}`;
  const parts = [(q.recordIds ?? []).slice().sort().join(), (q.to ?? []).join(), (q.cc ?? []).join(), q.subject ?? "", q.body ?? "", ...(q.bcc?.length ? [q.bcc.join()] : []), ...(q.attachments?.length ? [q.attachments.map((a) => a.id).join()] : [])];
  return parts.some(Boolean) ? `q:${parts.join("|")}` : "";
};
const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `d${Date.now()}${Math.random().toString(36).slice(2)}`);
let resuming: string | null = null;
/** the email a reply answers: compose() has no word for it, so it's left here for the window that opens next */
let answering: { to: string; ref: QuoteRef; at: number } | null = null;
/** Files cleared from the server since: they leave the draft, and their names come back to be said. */
export const staleFiles = (d: Draft, now = Date.now()): string[] => (d.attachments?.length && d.filesAt && now - d.filesAt > FILES_KEEP_MS ? d.attachments.map((f) => f.name) : []);

export const dock = {
  /** a <Composer> arrived; the first one draws the windows for all of them */
  mount(host: object, h: Host) { hosts.set(host, h); dockEmit(); },
  unmount(host: object) {
    hosts.delete(host);
    dockEmit();
    // gone for good (not a remount in the same tick): the windows go, their drafts stay
    window.setTimeout(() => { if (!hosts.size && windows.length) { windows = []; dockEmit(); } }, 0);
  },
  /** call just before compose(): the window for that subject quotes this email */
  answer(subject: string, ref: QuoteRef) { answering = { to: subject, ref, at: Date.now() }; },
  open(host: object, q: ComposeQuery, base: { scope: string; mailboxId: Id | null }) {
    const key = queryKey(q);
    const quote: QuoteRef | null = q.forward ? { kind: "forward", interactionId: q.forward.interactionId, messageId: q.forward.messageId ?? "" } : answering && answering.to === q.subject && Date.now() - answering.at < 10_000 ? answering.ref : null;
    answering = null;
    const resume = resuming ? getDraft(resuming) : undefined;
    resuming = null;
    const there = windows.find((w) => (resume ? w.id === resume.id : !!key && w.draft.key === key && w.draft.scope === base.scope) || (w.owners.has(host) && w.draft.key === (key || "new") && !resume && !draftHasContent(w.draft)));
    if (there) { there.owners.add(host); windows = windows.map((w) => (w === there ? { ...w, min: false, nudge: w.nudge + 1 } : w)); dockEmit(); return; }
    const kept = resume ?? (key ? load().find((d) => d.key === key && d.scope === base.scope && draftHasContent(d)) : undefined);
    const recordIds = [...new Set(q.recordIds ?? [])];
    const draft: Draft = kept ?? {
      id: newId(), key: key || "new", scope: base.scope, mailboxId: q.mailboxId ?? base.mailboxId,
      mode: recordIds.length > 1 && !q.to?.length && !q.threadId ? "each" : "one",
      to: (q.to ?? []).map(recipient), cc: (q.cc ?? []).map(recipient), bcc: (q.bcc ?? []).map(recipient),
      recordIds, leftOut: [], subject: q.subject ?? "", body: q.body ?? "", threadId: q.threadId ?? null, updatedAt: Date.now(),
      ...(q.html ? { html: q.html } : {}), ...(q.attachments?.length ? { attachments: q.attachments, filesAt: Date.now() } : {}), ...(q.fromAddress ? { fromAddress: q.fromAddress } : {}), ...(quote ? { quote } : {}),
    };
    windows = [...windows, { id: draft.id, draft, restored: !!kept && !resume, resumed: !!kept, owners: new Set([host]), min: false, big: false, nudge: 0 }];
    dockEmit();
  },
  patch(id: string, p: Partial<Pick<DockWindow, "min" | "big" | "restored" | "error">>) { windows = windows.map((w) => (w.id === id ? { ...w, ...p } : w)); dockEmit(); },
  /** the text as it stands, so a window put back after a failed send or an Undo is as it was */
  keep(id: string, draft: Draft) { const w = windows.find((x) => x.id === id); if (w) w.draft = draft; },
  close(id: string) {
    const w = windows.find((x) => x.id === id);
    if (!w) return;
    windows = windows.filter((x) => x !== w);
    dockEmit();
    for (const o of w.owners) if (!windows.some((x) => x.owners.has(o))) hosts.get(o)?.close();
  },
  /** a sent or closed draft comes back (Undo, or the send failed) */
  reopen(draft: Draft, compose: (q: ComposeQuery) => void, error?: string) {
    saveDraft(draft);
    const host = hosts.keys().next().value;
    if (host && windows.length) {
      if (!windows.some((w) => w.id === draft.id)) windows = [...windows, { id: draft.id, draft, restored: false, resumed: true, owners: new Set([host]), min: false, big: false, nudge: 0, error }];
      else windows = windows.map((w) => (w.id === draft.id ? { ...w, min: false, error, nudge: w.nudge + 1 } : w));
      dockEmit();
      return;
    }
    resuming = draft.id;
    if (error) pendingErrors.set(draft.id, error);
    compose({ recordIds: draft.recordIds, to: draft.to.map((r) => r.email), subject: draft.subject || undefined, threadId: draft.threadId });
  },
  takeError(id: string): string | undefined { const e = pendingErrors.get(id); pendingErrors.delete(id); return e; },
  /** tests */
  reset() { windows = []; hosts.clear(); resuming = null; answering = null; pendingErrors.clear(); all = null; away = null; dockEmit(); },
};
const pendingErrors = new Map<string, string>();

/* ---------------- emails that failed and have been dealt with ---------------- */
const AWAY = "kanbo-crm-failed-seen";
let away: ReadonlySet<string> | null = null;
const readAway = (): ReadonlySet<string> => { if (!away) { try { away = new Set((JSON.parse(localStorage.getItem(AWAY) || "[]") as unknown[]).filter((x): x is string => typeof x === "string")); } catch { away = new Set(); } } return away; };
/** Off the "Didn't send" list on this device, or back on it. The email itself stays as it is on the server. */
export const putAway = (id: Id, on = true): void => {
  const next = new Set(readAway()); if (on) next.add(id); else next.delete(id);
  away = next;
  try { localStorage.setItem(AWAY, JSON.stringify([...next].slice(-500))); } catch { /* private mode */ }
  emit();
};
export const usePutAway = (): ReadonlySet<string> => useSyncExternalStore(subscribe, readAway, readAway);

/* ---------------- something was sent, cancelled or retried: open lists read again ---------------- */
const mailListeners = new Set<() => void>();
export const onMailChange = (cb: () => void) => { mailListeners.add(cb); return () => { mailListeners.delete(cb); }; };
export const mailChanged = () => mailListeners.forEach((l) => l());
