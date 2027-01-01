/* ============================================================
   KANBO — offline write-replay queue
   Persists task mutations made while offline (or that fail mid-flight
   because the connection dropped) and replays them, in order, on
   reconnect. Reads work offline via the bootstrap snapshot cache in
   store.ts; this module is the write half of "true offline support".

   Only task changes and comments on tasks are queued — they're ~95% of
   real offline activity. Everything else still requires a connection and surfaces
   an honest error rather than silently pretending to save. (What's put on a task
   whose own making still waits, its checklist and what it waits for, waits behind it.)

   Safety rules (shared office PCs, several tabs, flaky Wi-Fi):
   - Every op is stamped with the user who made it, and each user's ops
     live under their own key (kanbo-offline-queue:<uid>). The store only
     replays the signed-in user's ops, so one person's queued edits can
     never be written under someone else's account.
   - localStorage is the source of truth: the queue is re-read before
     every mutation and on the cross-tab 'storage' event, so two open tabs
     can't overwrite each other's queued edits.
   - Ops that keep failing are parked in a dead-letter list
     (kanbo-offline-deadletter:<uid>) rather than dropped, so nothing the
     user typed is silently thrown away.
   - A patch value of undefined means "clear this field" (unarchive, reopen,
     remove a due date). JSON drops undefined keys, so those keys are listed
     in `unset` on the stored op and put back when it's read.
   ============================================================ */
import type { Comment, Task } from "../data/types";
import { leftOf, mergeMoves, type Moves } from "./moves";

/** failedSince: when the op first failed to replay (cleared once it syncs). */
interface OpBase { id: string; ts: number; attempts?: number; failedSince?: number; userId: string }
/** Whoever the task was given to, and isn't told before it's theirs. */
export interface Tell { who: string[]; title: string }
/** The CRM's people and companies a repeating task's next one is about: those of `from`. */
export interface About { ws: string; from: string }
export interface ChecklistItem { id: string; title: string; done: boolean; position: number }
export type QueuedMutation =
  /** serverId: the row id this create is (or may already have been) written
   *  under. Set before the first send, so a lost response can be retried
   *  without creating a duplicate, and a later delete knows what to remove. */
  | (OpBase & { kind: "create"; task: Task; serverId?: string; tell?: Tell; about?: About })
  /** moves: what was done to its lists, to be done to the server's (the patch has them whole, as they were on the screen).
   *  next: it ticks off a repeating task, whose next one is made if the server still had it open ("open": it had, when this
   *  was first sent. If that answer is lost, the task is done the next time it's looked at). */
  | (OpBase & { kind: "update"; taskId: string; patch: Partial<Task>; moves?: Moves; tell?: Tell; next?: true | "open" })
  | (OpBase & { kind: "delete"; taskId: string })
  /** The comment's id is its row's, so sending it twice makes one. title: the task's, for the notice to the others.
   *  tried: a send was started, so it may be there whatever came back. gone: thrown away after that — its row has to go. */
  | (OpBase & { kind: "comment"; taskId: string; comment: Comment; title: string; tried?: boolean; gone?: boolean })
  /** A checklist item, under its row's own id, and a tick on one. */
  | (OpBase & { kind: "item"; taskId: string; item: ChecklistItem })
  | (OpBase & { kind: "tick"; taskId: string; itemId: string; done: boolean })
  /** taskId waits for dependsOn (on: false: no longer). */
  | (OpBase & { kind: "link"; taskId: string; dependsOn: string; on: boolean })
  /** taskId was ticked off, and its next one is still to be made. */
  | (OpBase & { kind: "next"; taskId: string });
type UpdateOp = Extract<QueuedMutation, { kind: "update" }>;
type CreateOp = Extract<QueuedMutation, { kind: "create" }>;
type CommentOp = Extract<QueuedMutation, { kind: "comment" }>;

/** retryable: it failed on something that may clear up (a gateway error or
 *  timeout), not on the data itself, so it's worth another try later. */
export interface DeadLetter { op: QueuedMutation; failedAt: number; error: string; retryable?: boolean }

const QUEUE_PREFIX = "kanbo-offline-queue:";
const DEAD_PREFIX = "kanbo-offline-deadletter:";
/** Pre-namespacing key (one shared queue for whoever was signed in). */
export const LEGACY_QUEUE_KEY = "kanbo-offline-queue";

/* localStorage can be missing or throw (private mode, blocked site data).
   Without it the queue still works in memory for the life of the tab. */
const storage: Storage | null = (() => {
  try {
    if (typeof localStorage === "undefined") return null;
    const k = "__kanbo_probe";
    localStorage.setItem(k, "1");
    localStorage.removeItem(k);
    return localStorage;
  } catch { return null; }
})();

let user: string | null = null;
let mem: QueuedMutation[] = [];
let dead: DeadLetter[] = [];
// true when the last write to storage failed (quota): memory holds ops that
// storage doesn't, so don't re-read over them until a write succeeds again.
let dirty = false;
const listeners = new Set<(n: number) => void>();
const deadListeners = new Set<(items: DeadLetter[]) => void>();

const opTaskId = (m: QueuedMutation) => (m.kind === "create" ? m.task.id : m.taskId);
const isOp = (x: unknown): x is QueuedMutation =>
  !!x && typeof x === "object" && typeof (x as QueuedMutation).id === "string" &&
  ["create", "update", "delete", "comment", "item", "tick", "link", "next"].includes((x as QueuedMutation).kind);
/** What has to be there before this op can go: the task it's about, the one it waits for, the parent. */
export const needs = (m: QueuedMutation): string[] =>
  [m.kind === "create" ? m.task.parentId : m.taskId, m.kind === "link" ? m.dependsOn : m.kind === "update" ? m.patch.parentId : undefined].filter((x): x is string => !!x);
/** Whoever this op gives the task to; undefined: it doesn't say. */
const givenTo = (m: QueuedMutation): string | null | undefined =>
  m.kind === "create" ? m.task.assigneeId ?? null : m.kind === "update" && "assigneeId" in m.patch ? m.patch.assigneeId ?? null : undefined;
/** An update with only these of its fields, and what hangs on them; null when none is left. */
function only(m: UpdateOp, patch: Record<string, unknown>, moves = m.moves): UpdateOp | null {
  if (!Object.keys(patch).length) return null;
  const { moves: _m, tell, next, ...op } = m, its = Object.fromEntries(Object.entries(moves ?? {}).filter(([f]) => f in patch)) as Moves;
  return { ...op, patch: patch as Partial<Task>, ...(Object.keys(its).length ? { moves: its } : {}), ...(tell && "assigneeId" in patch ? { tell } : {}), ...(next && patch.status === "done" ? { next } : {}) };
}
/** …without what a later change has set again. (Of a list, only what the later one did to it goes.) */
function outdated(m: UpdateOp, fields: string[], later?: Moves): UpdateOp | null {
  const patch: Record<string, unknown> = { ...m.patch }, moves = { ...m.moves } as Record<string, Moves[keyof Moves]>;
  for (const f of fields) {
    const left = leftOf(moves[f], (later as typeof moves | undefined)?.[f]);
    if (left) moves[f] = left; else { delete patch[f]; delete moves[f]; }
  }
  return only(m, patch, moves as Moves);
}

function readList<T>(key: string): T[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? (v as T[]) : [];
  } catch { return []; }
}
function writeList(key: string, list: unknown[]): boolean {
  if (!storage) return false;
  try {
    if (list.length) storage.setItem(key, JSON.stringify(list));
    else storage.removeItem(key);
    return true;
  } catch { return false; } // quota — keep the in-memory copy
}
/* Stored form of an op: an update's cleared fields (value undefined, which
   JSON would drop) are listed in `unset`. */
type StoredOp = QueuedMutation & { unset?: string[] };
function pack(m: QueuedMutation): StoredOp {
  const { unset: _old, ...op } = m as StoredOp;
  if (op.kind !== "update") return op;
  const cleared = Object.keys(op.patch).filter((k) => (op.patch as Record<string, unknown>)[k] === undefined);
  return cleared.length ? { ...op, unset: cleared } : op;
}
function unpack(m: StoredOp): QueuedMutation {
  const { unset, ...op } = m;
  if (op.kind !== "update" || !Array.isArray(unset) || !op.patch || typeof op.patch !== "object") return op;
  const patch: Record<string, unknown> = { ...op.patch };
  for (const k of unset) if (typeof k === "string" && !(k in patch)) patch[k] = undefined;
  return { ...op, patch: patch as Partial<Task> };
}
function readQueue(uid: string): QueuedMutation[] {
  return readList<StoredOp>(QUEUE_PREFIX + uid).filter((m) => isOp(m) && m.userId === uid).map(unpack);
}
function readDead(uid: string): DeadLetter[] {
  return readList<DeadLetter>(DEAD_PREFIX + uid).filter((d) => d && isOp(d.op)).map((d) => ({ ...d, op: unpack(d.op) }));
}
/** Same value for replay purposes: a cleared field is undefined in a fresh
 *  patch and may be null in one that came back from storage. */
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Pull the latest queue from storage (another tab may have changed it). */
function refresh() {
  if (!user || !storage || dirty) return;
  mem = readQueue(user);
}
function notify() { const n = mem.length; listeners.forEach((l) => l(n)); }
function notifyDead() { const d = dead.slice(); deadListeners.forEach((l) => l(d)); }
function persist() {
  if (user && storage) dirty = !writeList(QUEUE_PREFIX + user, mem.map(pack));
  notify();
}
function persistDead() {
  if (user && storage) writeList(DEAD_PREFIX + user, dead.map((d) => ({ ...d, op: pack(d.op) })));
  notifyDead();
}
/** A newer edit to a task makes the same fields in its parked updates stale:
 *  drop them, so retrying a parked change (by hand or automatically) can
 *  never put back a value the user has changed since. fields null: the task
 *  was deleted, so nothing parked for it still applies. */
function supersedeDead(taskId: string, fields: string[] | null, moves?: Moves) {
  if (user && storage) dead = readDead(user);
  if (!dead.length) return;
  let changed = false;
  dead = dead.flatMap((d) => {
    if (opTaskId(d.op) !== taskId) return [d];
    if (fields === null) { changed = true; return []; }
    if (d.op.kind !== "update") return [d];
    const { patch } = d.op;
    if (!fields.some((f) => f in patch)) return [d];
    changed = true;
    const op = outdated(d.op, fields, moves);
    return op ? [{ ...d, op }] : [];
  });
  if (changed) persistDead();
}
function newOpId() { return "q-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
/** Mutations are scoped to the user who made them. */
function scopeTo(userId?: string) {
  if (userId && userId !== user) offlineQueue.setUser(userId);
  refresh();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (!user) return;
    if ((e.key === null || e.key === QUEUE_PREFIX + user) && !dirty) { mem = readQueue(user); notify(); }
    if (e.key === null || e.key === DEAD_PREFIX + user) { dead = readDead(user); notifyDead(); }
  });
}

export const offlineQueue = {
  /** Scope the queue to the signed-in user (null when signed out). */
  setUser(uid: string | null) {
    if (uid === user) { refresh(); notify(); return; }
    user = uid;
    dirty = false;
    mem = uid ? readQueue(uid) : [];
    dead = uid ? readDead(uid) : [];
    notify();
    notifyDead();
  },
  currentUser(): string | null { return user; },

  size() { refresh(); return mem.length; },
  /** Copies, so an op being replayed can't change under the caller (a later
   *  edit collapsing into it must not alter what's recorded as sent). */
  all(): QueuedMutation[] { refresh(); return mem.map((m) => ({ ...m })); },
  /** True if a queued op touches this task — live writes must queue behind it
   *  so a stale queued value can't be replayed over a newer edit. */
  hasPending(taskId: string): boolean { refresh(); return mem.some((m) => opTaskId(m) === taskId); },
  /** True while the task's own making waits (parked: too, where asked): nothing that needs it can be sent before. */
  isUnmade(taskId: string | null | undefined, parked = false): boolean {
    if (!taskId) return false;
    refresh();
    const its = (m: QueuedMutation) => m.kind === "create" && m.task.id === taskId;
    return mem.some(its) || (parked && dead.some((d) => its(d.op)));
  },
  /** True while one of these waits: what's done to it next waits behind it. */
  waits(match: (m: QueuedMutation) => boolean): boolean { refresh(); return mem.some(match); },

  /** Subscribe to queue-length changes (for the sync indicator). Returns an unsubscribe. */
  subscribe(fn: (n: number) => void): () => void {
    listeners.add(fn);
    refresh();
    fn(mem.length);
    return () => { listeners.delete(fn); };
  },

  enqueueCreate(task: Task, userId: string, serverId?: string) {
    scopeTo(userId);
    mem.push({ id: newOpId(), ts: Date.now(), kind: "create", task, userId: userId || user || "", ...(serverId ? { serverId } : {}) });
    persist();
  },

  /** Queue many creates with one storage write (an import that lost its
   *  connection). mayExist: each row may already have reached the server
   *  under its own id. */
  enqueueCreates(tasks: Task[], userId: string, mayExist = false) {
    if (!tasks.length) return;
    scopeTo(userId);
    const who = userId || user || "";
    const ts = Date.now();
    for (const task of tasks) mem.push({ id: newOpId(), ts, kind: "create", task, userId: who, ...(mayExist ? { serverId: task.id } : {}) });
    persist();
  },

  enqueueUpdate(taskId: string, patch: Partial<Task>, userId?: string, { moves, next }: { moves?: Moves; next?: true } = {}) {
    scopeTo(userId);
    const who = userId || user || "";
    supersedeDead(taskId, Object.keys(patch), moves);
    // not ticked off after all: no next one
    if ("status" in patch && patch.status !== "done") {
      mem = mem.filter((m) => m.kind !== "next" || m.taskId !== taskId);
      mem.forEach((m) => { if (m.kind === "update" && m.taskId === taskId) delete m.next; });
    }
    // collapse consecutive updates to the same task that haven't synced yet —
    // keeps the queue small and replays the latest intent. (A collapse into an
    // op that's mid-replay is safe: ack() only clears the fields it sent, and
    // a failed replay splits off what it didn't send.) Never collapse into an
    // op that has already failed: if the server keeps refusing it, this good
    // edit would be refused — and parked — along with it.
    const last = mem[mem.length - 1];
    if (last && last.kind === "update" && last.taskId === taskId && last.userId === who && !last.attempts) {
      const both = mergeMoves(last.patch, last.moves, patch, moves);
      last.patch = { ...last.patch, ...patch };
      if (both) last.moves = both; else delete last.moves;
      if (last.tell && "assigneeId" in patch && !last.tell.who.includes(patch.assigneeId ?? "")) delete last.tell;
      if (next) last.next ??= true;
      persist();
      return;
    }
    mem.push({ id: newOpId(), ts: Date.now(), kind: "update", taskId, patch, userId: who, ...(moves ? { moves } : {}), ...(next ? { next } : {}) });
    persist();
  },

  /** Something for a task that isn't made yet: behind it. */
  enqueueItem(taskId: string, item: ChecklistItem, userId: string) { scopeTo(userId); mem.push({ id: newOpId(), ts: Date.now(), kind: "item", taskId, item, userId: userId || user || "" }); persist(); },
  enqueueTick(taskId: string, itemId: string, done: boolean, userId: string) { scopeTo(userId); mem.push({ id: newOpId(), ts: Date.now(), kind: "tick", taskId, itemId, done, userId: userId || user || "" }); persist(); },
  enqueueLink(taskId: string, dependsOn: string, on: boolean, userId: string) { scopeTo(userId); mem.push({ id: newOpId(), ts: Date.now(), kind: "link", taskId, dependsOn, on, userId: userId || user || "" }); persist(); },

  /** The task was given to somebody, and that change waits: they're told once it has landed. True: seen to (also when it's been
   *  undone since, or its task deleted: then nobody is told). False: nothing that says whose it is waits. */
  tellLater(taskId: string, tell: Tell): boolean {
    refresh();
    for (const m of [...mem].reverse()) {
      if (opTaskId(m) !== taskId) continue;
      if (m.kind === "delete") return true;
      const to = givenTo(m);
      if (to === undefined || (m.kind !== "create" && m.kind !== "update")) continue;
      if (tell.who.includes(to ?? "")) { m.tell = tell; persist(); }
      return true;
    }
    return false;
  },
  /** An op has landed: whoever is to be told now, and by this alone (asked before its ack). Nobody, when it's somebody
   *  else's again by what still waits, or to be deleted. */
  toTell(id: string, sent?: Partial<Task>): Tell | null {
    refresh();
    const at = mem.findIndex((x) => x.id === id), m = mem[at];
    if (!m || (m.kind !== "create" && m.kind !== "update") || !m.tell) return null;
    if (m.kind === "update" && !(sent && "assigneeId" in sent && m.tell.who.includes(sent.assigneeId ?? ""))) return null;
    const { tell } = m, after = mem.slice(at + 1).filter((x) => opTaskId(x) === opTaskId(m));
    delete m.tell;
    persist();
    return after.some((x) => x.kind === "delete" || (givenTo(x) !== undefined && !tell.who.includes(givenTo(x) ?? ""))) ? null : tell;
  },
  sawOpen(id: string) {
    refresh();
    const m = mem.find((x) => x.id === id);
    if (m && m.kind === "update" && m.next === true) { m.next = "open"; persist(); }
  },
  /** What a task that waits to be made is about in the CRM: carried over once it's there. False: it isn't waiting. */
  aboutLater(taskId: string, about: About): boolean {
    refresh();
    const m = mem.find((x): x is CreateOp => x.kind === "create" && x.task.id === taskId);
    if (m) { m.about = about; persist(); }
    return !!m;
  },
  /** The next one of a repeating task is made: its tasks take the place of the note that it was to be, at one stroke, so
   *  that it's neither made twice nor forgotten. */
  swapNext(id: string, made: { rows: Task[]; items: ChecklistItem[]; about?: About }) {
    refresh();
    const at = mem.findIndex((x) => x.id === id), m = mem[at];
    if (!m) return;
    const base = () => ({ id: newOpId(), ts: Date.now(), userId: m.userId }), first = made.rows[0];
    mem.splice(at, 1,
      ...made.rows.map((task, i): QueuedMutation => ({ ...base(), kind: "create", task, ...(i === 0 && made.about ? { about: made.about } : {}) })),
      ...(first ? made.items.map((item): QueuedMutation => ({ ...base(), kind: "item", taskId: first.id, item })) : []));
    persist();
  },

  enqueueComment(comment: Comment, title: string, userId: string, was: { tried?: boolean; gone?: boolean } = {}) {
    scopeTo(userId);
    mem.push({ id: newOpId(), ts: Date.now(), kind: "comment", taskId: comment.taskId, comment, title, userId: userId || user || "", ...(was.tried ? { tried: true } : {}), ...(was.gone ? { gone: true } : {}) });
    persist();
  },
  /** A comment is about to be sent: from here on it may be on the server. */
  markTried(id: string) {
    refresh();
    const m = mem.find((x) => x.id === id);
    if (m && m.kind === "comment" && !m.tried) { m.tried = true; persist(); }
  },
  /** A waiting comment is thrown away, in the queue or parked. If it may have arrived, its row is to go too: as an op of
   *  its own, so that a send still in the air is followed by it. Returns whether there was one. */
  dropComment(commentId: string): boolean {
    refresh();
    if (user && storage) dead = readDead(user);
    const its = (m: QueuedMutation): m is CommentOp => m.kind === "comment" && !m.gone && m.comment.id === commentId;
    const gone = (m: CommentOp): CommentOp => { const { attempts: _a, failedSince: _f, ...op } = m; return { ...op, id: newOpId(), ts: Date.now(), gone: true }; };
    const parked = dead.filter((d) => its(d.op));
    if (!parked.length && !mem.some(its)) return false;
    // (a parked one was turned down, so it isn't there; one parked because nothing sensible ever came back may be)
    const unsure = parked.flatMap((d) => (d.retryable && its(d.op) ? [gone(d.op)] : []));
    if (parked.length) { dead = dead.filter((d) => !its(d.op)); persistDead(); }
    mem = [...mem.flatMap((m): QueuedMutation[] => (!its(m) ? [m] : m.tried ? [gone(m)] : [])), ...unsure];
    persist();
    return true;
  },

  enqueueDelete(taskId: string, userId?: string) {
    scopeTo(userId);
    const who = userId || user || "";
    supersedeDead(taskId, null);
    // a delete supersedes any queued create/update/comment for a task created offline.
    // If its create was never sent, just drop its ops. If it may already have
    // reached the server (a send was attempted), still delete that row.
    const create = mem.find((m): m is CreateOp => m.kind === "create" && m.task.id === taskId);
    // (and with it its sub-tasks that were never made, and what hangs on those: the database takes the rest along)
    const gone = new Set([taskId]);
    for (const m of mem) if (m.kind === "create" && m.task.parentId && gone.has(m.task.parentId)) gone.add(m.task.id);
    mem = mem.filter((m) => m.kind === "delete" || (!gone.has(opTaskId(m)) && !(m.kind === "link" && gone.has(m.dependsOn))));
    if (!create) mem.push({ id: newOpId(), ts: Date.now(), kind: "delete", taskId, userId: who });
    else if (create.serverId || create.attempts) mem.push({ id: newOpId(), ts: Date.now(), kind: "delete", taskId: create.serverId ?? taskId, userId: who });
    persist();
  },

  remove(id: string) { refresh(); mem = mem.filter((m) => m.id !== id); persist(); },

  /** An op replayed successfully. For an update, only the fields that were
   *  sent are cleared, so an edit collapsed into it mid-flight still syncs.
   *  Returns false if the op had already gone (e.g. its task was deleted
   *  while the request was in flight). wasOpen: the server still had the task
   *  open when this ticked it off, so its next one is to be made (op `next`). */
  ack(id: string, sentPatch?: Partial<Task>, wasOpen = false): boolean {
    refresh();
    const m = mem.find((x) => x.id === id);
    if (!m) return false;
    if (m.kind === "update" && m.next && sentPatch?.status === "done") {
      delete m.next;
      if (wasOpen) mem.splice(mem.indexOf(m) + 1, 0, { id: newOpId(), ts: Date.now(), kind: "next", taskId: m.taskId, userId: m.userId });
    }
    if (m.kind === "update" && sentPatch) {
      const rest: Record<string, unknown> = { ...m.patch };
      for (const k of Object.keys(sentPatch)) {
        if (k in rest && sameValue(rest[k], (sentPatch as Record<string, unknown>)[k])) delete rest[k];
      }
      const left = only(m, rest);
      if (left) { delete left.failedSince; mem[mem.indexOf(m)] = { ...left, attempts: 0 }; persist(); return true; }
    }
    mem = mem.filter((x) => x.id !== id);
    persist();
    return true;
  },

  /** Record a failed replay attempt; returns the new attempt count so the
   *  caller can dead-letter an op only after it has failed several times
   *  (a transient 500 shouldn't park a user's task on the first miss). */
  bumpAttempts(id: string): number {
    refresh();
    const m = mem.find((x) => x.id === id);
    if (!m) return 0;
    m.attempts = (m.attempts ?? 0) + 1;
    m.failedSince ??= Date.now();
    persist();
    return m.attempts;
  },

  /** An update failed to replay. Edits collapsed into it while the request
   *  was in flight weren't part of what failed: move them to their own op,
   *  straight after it, so they sync on their own once it's resolved instead
   *  of being refused (and parked) with it. Returns false when nothing that
   *  failed is left in the op (every field was edited again meanwhile), so
   *  the failure shouldn't count against it. */
  splitUnsent(id: string, sentPatch: Partial<Task>): boolean {
    refresh();
    const idx = mem.findIndex((x) => x.id === id);
    const m = mem[idx];
    if (!m || m.kind !== "update") return true;
    const sent = sentPatch as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m.patch)) {
      if (k in sent && sameValue(v, sent[k])) kept[k] = v; else extra[k] = v;
    }
    if (!Object.keys(kept).length) return false;
    if (!Object.keys(extra).length) return true;
    const { attempts: _a, failedSince: _f, ...fresh } = only(m, extra)!;
    mem.splice(idx, 1, only(m, kept)!, { ...fresh, id: newOpId(), ts: Date.now() });
    persist();
    return true;
  },

  /** Pin the row id a queued create will be written under (before sending). */
  setServerId(id: string, serverId: string) {
    refresh();
    const m = mem.find((x) => x.id === id);
    if (m && m.kind === "create") { m.serverId = serverId; persist(); }
  },

  /** A queued create synced under a different id — rewrite later ops. */
  remapId(clientId: string, serverId: string) {
    if (clientId === serverId) return;
    refresh();
    mem.forEach((m) => {
      if (m.kind !== "create") { if (m.taskId === clientId) m.taskId = serverId; }
      else if (m.task.id === clientId) m.task = { ...m.task, id: serverId };
      if (m.kind === "create" && m.task.parentId === clientId) m.task = { ...m.task, parentId: serverId };
      if (m.kind === "update" && m.patch.parentId === clientId) m.patch = { ...m.patch, parentId: serverId };
      if (m.kind === "link" && m.dependsOn === clientId) m.dependsOn = serverId;
    });
    persist();
  },

  /** Park an op that keeps failing (and, for a create, the later ops that
   *  need its task, which can't apply without it) instead of dropping it. */
  deadLetter(id: string, error: string, retryable = false) {
    refresh();
    const idx = mem.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const m = mem[idx];
    const unmade = new Set(m.kind === "create" ? [m.task.id] : []);
    const moving = m.kind === "create"
      ? mem.filter((x, i) => {
        if (i === idx) return true;
        if (i < idx || !needs(x).some((t) => unmade.has(t))) return false;
        if (x.kind === "create") unmade.add(x.task.id);
        return true;
      })
      : [m];
    const ids = new Set(moving.map((x) => x.id));
    // an update's fields that later queued edits to the same task set again
    // are already stale; if the task is deleted later on, none of it applies
    let park: QueuedMutation[] = moving;
    if (m.kind === "update") {
      const later = mem.slice(idx + 1).filter((x) => opTaskId(x) === m.taskId);
      let left: UpdateOp | null = later.some((x) => x.kind === "delete") ? null : m;
      for (const x of later) if (left && x.kind === "update") left = outdated(left, Object.keys(x.patch), x.moves);
      park = left ? [left] : [];
    }
    mem = mem.filter((x) => !ids.has(x.id));
    persist();
    if (!park.length) return;
    if (user && storage) dead = readDead(user);
    const failedAt = Date.now();
    dead = [...dead, ...park.map((op) => ({ op, failedAt, error, ...(retryable ? { retryable } : {}) }))];
    persistDead();
  },

  /** The user changed these fields of a task (fields null: deleted it) —
   *  anything parked for them is out of date. */
  supersede(taskId: string, fields: string[] | null, moves?: Moves) { supersedeDead(taskId, fields, moves); },

  /** Changes that couldn't be synced after several attempts. */
  deadLetters(): DeadLetter[] { return dead.slice(); },
  subscribeDeadLetters(fn: (items: DeadLetter[]) => void): () => void {
    deadListeners.add(fn);
    fn(dead.slice());
    return () => { deadListeners.delete(fn); };
  },
  /** Put parked changes back in the queue for another try (all when no ids). */
  retryDeadLetters(opIds?: string[]): number {
    refresh();
    if (user && storage) dead = readDead(user);
    const pick = new Set(opIds ?? dead.map((d) => d.op.id));
    const back = dead.filter((d) => pick.has(d.op.id));
    if (!back.length) return 0;
    dead = dead.filter((d) => !pick.has(d.op.id));
    mem = [...mem, ...back.map((d) => { const op = { ...d.op, attempts: 0 }; delete op.failedSince; return op; })];
    persist();
    persistDead();
    return back.length;
  },
  /** Throw parked changes away for good (all when no ids). */
  discardDeadLetters(opIds?: string[]): number {
    if (user && storage) dead = readDead(user);
    const before = dead.length;
    dead = opIds ? dead.filter((d) => !opIds.includes(d.op.id)) : [];
    persistDead();
    return before - dead.length;
  },

  /** What was set aside when a sign-in ran out comes back as it was, in its order (auth/localData). */
  putBack(stored: QueuedMutation, userId: string) {
    if (!isOp(stored)) return;
    scopeTo(userId);
    const { attempts: _a, failedSince: _f, ...op } = unpack(stored);
    mem.push({ ...op, id: newOpId(), ts: Date.now(), userId });
    persist();
  },
  /** As it's written down (a field that was cleared would be lost in JSON). */
  packed: (m: QueuedMutation): QueuedMutation => pack(m),

  /** One-off upgrade from the old shared queue. Creates keep the user they
   *  were stamped with; updates/deletes (never stamped) go to ownerHint —
   *  the user the offline snapshot belongs to, i.e. who was last signed in —
   *  or to the only user who queued creates. Anything with no clear owner is
   *  discarded rather than replayed under the wrong account. */
  migrateLegacy(ownerHint: string | null): { moved: number; discarded: number } {
    if (!storage) return { moved: 0, discarded: 0 };
    let raw: string | null = null;
    try { raw = storage.getItem(LEGACY_QUEUE_KEY); } catch { return { moved: 0, discarded: 0 }; }
    if (raw === null) return { moved: 0, discarded: 0 };
    let ops: unknown[] = [];
    try { const v = JSON.parse(raw); if (Array.isArray(v)) ops = v; } catch { /* corrupt — discard */ }
    const legacy = ops.filter(isOp) as (QueuedMutation & { userId?: string })[];
    const creators = [...new Set(legacy.filter((m) => m.kind === "create" && m.userId).map((m) => m.userId as string))];
    const fallback = ownerHint ?? (creators.length === 1 ? creators[0] : null);
    const buckets = new Map<string, QueuedMutation[]>();
    let discarded = ops.length - legacy.length;
    for (const m of legacy) {
      const who = (m.kind === "create" && m.userId) ? m.userId : fallback;
      if (!who) { discarded++; continue; }
      const list = buckets.get(who) ?? [];
      list.push({ ...m, userId: who } as QueuedMutation);
      buckets.set(who, list);
    }
    let moved = 0;
    for (const [who, list] of buckets) {
      if (!writeList(QUEUE_PREFIX + who, [...readQueue(who), ...list].map(pack))) { discarded += list.length; continue; }
      moved += list.length;
    }
    try { storage.removeItem(LEGACY_QUEUE_KEY); } catch { /* ignore */ }
    if (user && buckets.has(user) && !dirty) { mem = readQueue(user); notify(); }
    return { moved, discarded };
  },

  /** Remove everything stored for a user (e.g. after account deletion). */
  purgeUser(uid: string) {
    if (storage) {
      try { storage.removeItem(QUEUE_PREFIX + uid); storage.removeItem(DEAD_PREFIX + uid); } catch { /* ignore */ }
    }
    if (uid === user) { mem = []; dead = []; dirty = false; notify(); notifyDead(); }
  },

  /** Empty the current user's queue. */
  clear() { mem = []; dirty = false; persist(); },
  /** Empty somebody's queue, signed in or not (they chose to throw it away as they signed out). What's parked stays. */
  clearFor(uid: string) {
    if (uid === user) { this.clear(); return; }
    if (storage) { try { storage.removeItem(QUEUE_PREFIX + uid); } catch { /* ignore */ } }
  },
};
