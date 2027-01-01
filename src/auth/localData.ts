/* ============================================================
   KANBO — whose data is cached on this device?
   The offline snapshot (store.ts) holds a whole workspace and the
   offline queue (lib/offlineQueue.ts) holds edits that haven't synced.
   On a shared desk or laptop neither may leak into, or replay as,
   the next person who signs in.
   - claimLocalData(uid) runs whenever a session appears, before the
     app sees the user. If this tab's queue or the stored cache belongs
     to another account, their unsynced edits are parked under their id
     (restored when they sign back in, so nothing is lost) and their
     workspace snapshot and view state are dropped. It fails closed:
     the queue is emptied first, whatever storage does afterwards.
   - parkLocalData(uid) runs when a session ends without this tab
     signing out (signed out in another tab, or it expired).
   - clearLocalUserData() runs on an explicit sign-out.
   ============================================================ */
import { leaveFresh } from "../lib/backSteps";
import { clearCrmData } from "../lib/crmLocal";
import { forgetLastHere } from "../lib/whileAway";
import { offlineQueue, type QueuedMutation } from "../lib/offlineQueue";
import { reportError } from "../lib/monitoring";
import { forgetOnPhone, isNative } from "../lib/native";
import { NEEDS_PASSWORD_KEY } from "./authLinks";
import { forgetApple } from "./apple";
import { forgetClaim } from "./inviteClaim";

/** must match SNAP_KEY in data/store.ts */
export const SNAPSHOT_KEY = "kanbo-offline-snapshot";
/** must match KEY in lib/offlineQueue.ts */
export const QUEUE_KEY = "kanbo-offline-queue";
/** the account the stored snapshot, queue and view state belong to. Kept
 *  after sign-out, so the next sign-in (and other open tabs) can tell. */
export const OWNER_KEY = "kanbo-local-owner";
export const STASH_PREFIX = "kanbo-offline-stash-";
/** per-account view state that would mislead the next person on this device
 *  (another account's filters can hide your tasks; their "inbox seen" time
 *  can mark your notifications as read; their finished onboarding would
 *  skip yours; their per-browser task templates would move up into your
 *  template library — lib/templates adoptLocalTemplates; their saved project
 *  templates hold a project's name, task titles and notes, which may be a
 *  project the next person can't see). Kept across your own sign-out and
 *  sign-in. ("kanbo-filters" is the name before filters were kept per list.) */
export const PER_ACCOUNT_KEYS = ["kanbo-blocked", "kanbo-filters", "kanbo-inbox-seen", "kanbo-onboarded", "kanbo-templates", "kanbo-project-templates"];
/** the same, kept under one key per list or page: task-list filters are
 *  "kanbo-filters:<my | project id>" (lib/taskOps filtersKey) */
export const PER_ACCOUNT_PREFIXES = ["kanbo-filters:"];

/** In the phone app a yes to Kanbo's AI is a person's own (lib/agreements). In a browser the switch is the browser's. */
const THEIR_YES = ["kanbo-ai"];

/** Drop another account's snapshot and view state (exact keys, then every key under a per-account prefix). */
function dropTheirs(s: Storage | null): void {
  if (!s) return;
  try {
    [SNAPSHOT_KEY, ...PER_ACCOUNT_KEYS, ...(isNative() ? THEIR_YES : [])].forEach((k) => s.removeItem(k));
    const doomed: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && PER_ACCOUNT_PREFIXES.some((p) => k.startsWith(p))) doomed.push(k);
    }
    doomed.forEach((k) => s.removeItem(k));
  } catch { /* ignore */ }
}

/** The account whose edits this tab's in-memory queue holds. offlineQueue
 *  reads storage once per tab, so another tab changing OWNER_KEY doesn't
 *  change whose edits are sitting in this tab's memory. */
let tabOwner: string | null = null;

function storage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** Before owner tracking existed: infer the owner from the snapshot or a queued create. */
function inferOwner(s: Storage): string | null {
  try {
    const snap = JSON.parse(s.getItem(SNAPSHOT_KEY) || "null") as { uid?: string } | null;
    if (snap?.uid) return String(snap.uid);
  } catch { /* corrupt snapshot — ignore */ }
  for (const m of offlineQueue.all()) if (m.kind === "create" && m.userId) return m.userId;
  return null;
}

/** Set `ops` aside, each for whoever made it (`owner`: for those that don't say). */
function stash(s: Storage | null, owner: string, ops: QueuedMutation[]): void {
  for (const who of new Set(ops.map((m) => m.userId || owner))) stashFor(s, who, ops.filter((m) => (m.userId || owner) === who));
}
/** (deduplicated — two tabs can hold the same queued op) */
function stashFor(s: Storage | null, owner: string, ops: QueuedMutation[]): void {
  try {
    if (!s) throw new Error("storage unavailable");
    let prev: QueuedMutation[] = [];
    try { prev = JSON.parse(s.getItem(STASH_PREFIX + owner) || "[]") as QueuedMutation[]; } catch { /* corrupt — replace */ }
    const seen = new Set(prev.map((m) => m.id));
    s.setItem(STASH_PREFIX + owner, JSON.stringify([...prev, ...ops.filter((m) => !seen.has(m.id))]));
  } catch (e) {
    // storage full or blocked: these edits can't be kept — but they have
    // already left the queue, so they can never replay as someone else
    reportError(e, { op: "stash-offline-edits", count: ops.length });
  }
}

/** Back into `uid`'s own queue: they were parked under their id. (What somebody else made goes to theirs, whatever it was parked under.) */
function replay(ops: QueuedMutation[], uid: string) {
  stash(storage(), uid, ops.filter((m) => m.userId && m.userId !== uid));
  for (const m of ops) {
    if (m.userId && m.userId !== uid) continue;
    if (m.kind === "create") offlineQueue.enqueueCreate(m.task, uid, m.serverId);
    else if (m.kind === "update") offlineQueue.enqueueUpdate(m.taskId, m.patch, uid);
    else if (m.kind === "delete") offlineQueue.enqueueDelete(m.taskId, uid);
    else if (m.kind === "comment") offlineQueue.enqueueComment({ ...m.comment, taskId: m.taskId }, m.title, uid, m);
  }
}

/**
 * Make this device's offline data belong to `uid` before the app sees them.
 * Returns true when another account's data was in play on this page — the
 * caller should then reload, because the mounted app already read that
 * account's view state (filters, inbox-seen) into memory.
 */
export function claimLocalData(uid: string): boolean {
  if (!uid) return false;
  const s = storage();
  let storeOwner: string | null = null;
  try { storeOwner = s ? s.getItem(OWNER_KEY) ?? inferOwner(s) : null; } catch { storeOwner = null; }
  const pageOwner = tabOwner;
  const memOwner = pageOwner ?? storeOwner;
  tabOwner = uid;
  // what the CRM keeps in this tab goes with whoever was here; what it keeps on the device, once the device is someone else's
  if (memOwner && memOwner !== uid) clearCrmData("tab");
  if (storeOwner && storeOwner !== uid) { clearCrmData(); void forgetOnPhone(); }
  // (it was somebody else who was last here: theirs isn't what "Since yesterday" counts from)
  if ((memOwner && memOwner !== uid) || (storeOwner && storeOwner !== uid)) forgetLastHere();

  // 1. This tab's queue holds someone else's edits: take them out of the
  //    queue before anything else can fail, so they never replay as `uid`.
  //    (The store hears of a sign-in first and turns the queue to `uid`'s own:
  //    then there's nothing of theirs in it, and what's there is left alone.)
  const turned = offlineQueue.currentUser() === uid;
  if (memOwner && memOwner !== uid) {
    const theirs = turned ? [] : offlineQueue.all();
    // clearing persists an empty queue; if the stored queue is already
    // `uid`'s (another tab claimed first), put it back as it was
    let storedForUid: string | null = null;
    try { storedForUid = s && storeOwner === uid ? s.getItem(QUEUE_KEY) : null; } catch { /* ignore */ }
    if (!turned) offlineQueue.clear();
    if (storedForUid) { try { s?.setItem(QUEUE_KEY, storedForUid); } catch { /* ignore */ } }
    // 2. drop the other account's snapshot + view state first (frees space), then park their edits
    if (storeOwner !== uid) dropTheirs(s);
    stash(s, memOwner, theirs);
  } else if (storeOwner && storeOwner !== uid) {
    // the stored cache is someone else's even though this tab's queue isn't
    dropTheirs(s);
  }

  // 3. bring back anything of theirs parked earlier
  try {
    const parked = s?.getItem(STASH_PREFIX + uid);
    if (parked) {
      s?.removeItem(STASH_PREFIX + uid);
      replay(JSON.parse(parked) as QueuedMutation[], uid);
    }
  } catch { /* corrupt stash — nothing to restore */ }

  let owned = false;
  try { s?.setItem(OWNER_KEY, uid); owned = s?.getItem(OWNER_KEY) === uid; } catch { /* storage blocked */ }
  // Reload when this page already showed another account, or mounted with
  // another account's stored state — but only if the claim stuck, so a
  // blocked storage can never cause a reload loop.
  return (!!pageOwner && pageOwner !== uid) || (!!storeOwner && storeOwner !== uid && owned);
}

/** The session ended without this tab signing out (another tab signed out,
 *  or the session expired): set this tab's unsynced edits aside under that
 *  account — restored when they sign back in, never replayed as anyone else. */
export function parkLocalData(uid: string): void {
  forgetClaim(); // (the invitation they'd opened is for them to answer, not for whoever sits down next)
  const ops = offlineQueue.all();
  if (!ops.length) return;
  offlineQueue.clear();
  stash(storage(), uid, ops);
}

/** Throw away what `uid` never got to the server: in the queue, and set aside for
 *  their return (their own word, or an account that no longer exists). Named, as
 *  the store may have turned the queue away from them by now. */
export function discardUnsynced(uid: string): void {
  if (!offlineQueue.currentUser()) offlineQueue.clear(); // (what this tab holds for nobody)
  offlineQueue.clearFor(uid);
  try { storage()?.removeItem(STASH_PREFIX + uid); } catch { /* ignore */ }
}

/** Explicit sign-out: drop the workspace snapshot, and with `discard` that person's
 *  unsynced changes. Without it anything that still waits stays under their id, for
 *  their next sign-in here. The owner marker and view state stay, so the same person
 *  signing back in keeps their filters and unread badge, and claimLocalData clears
 *  them if someone else signs in. */
export function clearLocalUserData(discard?: string | null): void {
  if (discard) discardUnsynced(discard);
  offlineQueue.setUser(null);
  const s = storage();
  if (s) {
    try { [SNAPSHOT_KEY, QUEUE_KEY, "kanbo-agreed"].forEach((k) => s.removeItem(k)); } catch { /* ignore */ }
  }
  try { sessionStorage.removeItem(NEEDS_PASSWORD_KEY); } catch { /* ignore */ }
  forgetClaim();
  forgetApple();
  forgetLastHere();
}

/** supabase-js's persisted session keys (default `sb-<ref>-auth-token`, plus
 *  its PKCE verifier and split user copy) */
export function isAuthStorageKey(key: string, storageKey?: string | null): boolean {
  if (storageKey && (key === storageKey || key === `${storageKey}-code-verifier` || key === `${storageKey}-user`)) return true;
  return /^sb-.+-auth-token(-code-verifier|-user)?$/.test(key);
}

/** Remove the persisted session ourselves. supabase-js only does this when
 *  its /logout call succeeds; offline (or on an Auth 5xx) it keeps the
 *  session, and the next page load would sign the same person back in. */
export function forgetStoredSession(storageKey?: string | null): void {
  const s = storage();
  if (!s) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && isAuthStorageKey(k, storageKey)) doomed.push(k);
    }
    doomed.forEach((k) => s.removeItem(k));
  } catch { /* storage blocked — nothing persisted to forget */ }
}

/** Page navigation, behind an object so tests can stub it (jsdom can't navigate). */
export const pageNav = {
  /** a fresh page load: drops every in-memory cache of the previous account */
  reload(): void { try { leaveFresh(() => window.location.reload()); } catch { /* non-browser */ } },
  /** reload at the bare path (no stale query/hash) */
  restart(): void { try { leaveFresh(() => window.location.replace(window.location.pathname)); } catch { /* non-browser */ } },
};
