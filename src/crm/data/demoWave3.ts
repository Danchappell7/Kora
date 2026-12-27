/* ============================================================
   KANBO CRM demo — the last wave's calls (wave3.ts), in memory. Simple
   but true to the real rules, so a screen built on them behaves the
   same against the database. What they keep sits beside the Space.
   ============================================================ */
import type {
  CrmCall, Access, ActivityAsk, ActivityCount, ActivityHit, ActivityKind, ActivityPick, Attribute, CallTemplate, Change, CrmChat, CrmFile, CrmImport, CrmNote, CrmNotice, CrmPrompt, DuplicatePair, Id, Interaction, Level, NamedPlace, OptOut, OwnedCount, TaskProject, Value, Values, Workflow, WorkflowBlock, WorkflowGraph, WorkflowVersion,
} from "../../../supabase/functions/_shared/crm/types";
import { CrmError, type CrmBackend, type LiveEvent, type UpsertResult } from "./backend";
import type { DemoAutomation } from "./demoAutomation";
import type { DemoDb } from "./demoDb";
import { PUBLIC_DOMAINS } from "./demoDb";
import { bucketStart, localDay, type Bucket } from "../../../supabase/functions/_shared/crm/time";
import { answered } from "../../../supabase/functions/_shared/crm/workflow";
import { unname } from "../../../supabase/functions/_shared/crm/values";
import { newId, type Space } from "./demoState";
import { bareName } from "../views/record/duplicates";
import { namedIn, renameIn } from "./named";
import { textBlocks } from "./noteText";
import type { Wave3 } from "./wave3";
import { PROJECTS } from "../../data/data";

export interface Wave3State {
  chats: Map<Id, CrmChat>; /** whose chat it is */ chatOf: Map<Id, Id>; prompts: Map<Id, CrmPrompt>; /** each person's own */ profiles: Map<Id, string>; kinds: Map<Id, ActivityKind>; callTemplates: Map<Id, CallTemplate>;
  imports: Map<Id, CrmImport>; notDuplicates: Set<string>; versions: Map<Id, WorkflowVersion[]>; optOuts: Map<string, OptOut>; made: Map<Id, Id>; researched: number; forgotten: Set<string>;
}
const states = new WeakMap<Space, Wave3State>();
/** What the last wave keeps for a demo workspace (tests may look). */
/** Something an import made: written down, and counted on the import. */
export function addedBy(s: Space, importId: Id, id: Id, what: string): void {
  const st = wave3State(s), i = st.imports.get(importId);
  st.made.set(id, importId);
  if (i) st.imports.set(importId, { ...i, made: { ...i.made, [what]: (i.made?.[what] ?? 0) + 1 } });
}
export function wave3State(s: Space): Wave3State {
  let x = states.get(s);
  if (!x) {
    x = { chats: new Map(), chatOf: new Map(), prompts: new Map(), profiles: new Map(), kinds: new Map(), callTemplates: new Map(), imports: new Map(), notDuplicates: new Set(), versions: new Map(), optOuts: new Map(), made: new Map(), researched: 0, forgotten: new Set() };
    states.set(s, x);
  }
  return x;
}

/** Kanbo's own sample projects in this workspace: where a workflow can put a task instead of the CRM's. */
export const demoProjects = (s: Space): TaskProject[] => PROJECTS.filter((p) => p.workspaceId === s.ws && !p.archivedAt).map(({ id, name, emoji }) => ({ id, name, emoji })).sort((a, b) => a.name.localeCompare(b.name));

interface Parts {
  here(): { s: Space; db: DemoDb; auto: DemoAutomation };
  emit(e: LiveEvent): void;
  needFunctions(): void;
  /** as the viewer may see it */
  shown(i: Interaction): Interaction;
  visible(ids: Iterable<Id>): Id[];
  /** a note with the records in it called by name, as far as the viewer may know */
  called(n: CrmNote): CrmNote;
}
const pair = (a: Id, b: Id) => [a, b].sort().join(":");
const LINK = /^https:\/\/[^\s<>"]+$/i, EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const newestFirst = <T,>(xs: Iterable<T>, by: (x: T) => string): T[] => [...xs].reverse().sort((a, b) => (by(a) < by(b) ? 1 : by(a) > by(b) ? -1 : 0));
const need = <T,>(x: T | undefined, what: string): T => { if (!x) throw new CrmError("CRM_NOT_FOUND", `That ${what} isn't there any more.`); return x; };
const named = (t: string | undefined, what: string): string => { const x = (t ?? "").trim(); if (!x) throw new CrmError("CRM_REQUIRED", `Give the ${what} a name.`); return x.slice(0, 120); };

const picked = (list: Interaction[], q: ActivityPick & { zone: string }, now: Date): Interaction[] => list.filter((i) => {
  const day = localDay(i.at, q.zone);
  return Date.parse(i.at) < now.getTime() && (!q.from || day >= q.from) && (!q.to || day <= q.to) && (!q.users || q.users.includes(i.userId ?? "")) && (!q.kinds || q.kinds.includes(i.kind)) && (!q.directions || q.directions.includes(i.direction ?? ""));
});
/** What crm_activity_counts answers, for these. */
export function countActivity(list: Interaction[], q: ActivityAsk & { zone: string }, now: Date): ActivityCount[] {
  const out = new Map<string, ActivityCount>(), part = q.by.find((b): b is Bucket => b !== "user" && b !== "kind" && b !== "direction");
  for (const i of picked(list, q, now)) {
    const c = { day: part ? bucketStart(i.at, part, q.zone) : null, userId: q.by.includes("user") ? i.userId : null, kind: q.by.includes("kind") ? i.kind : null, direction: q.by.includes("direction") ? i.direction : null }, k = JSON.stringify(c), had = out.get(k);
    if (had) had.n++; else out.set(k, { ...c, n: 1 });
  }
  return [...out.values()];
}

/** What the viewer may do with a workflow: without its own access everyone changes it; whoever made it looks after it. */
export function workflowLevel(s: Space, db: DemoDb, w: Workflow): Level {
  if (s.me.role === "guest") return 0;
  return w.createdBy === s.me.id ? 3 : db.level({ access: w.access ?? { workspace: 2, members: {} } });
}

/** With a protected address: who and when only, for everyone but its owner. */
export function isProtected(s: Space, i: Interaction): boolean {
  if (i.kind !== "email" && i.kind !== "meeting") return false;
  return !!i.protected || i.participants.some((p) => { const a = p.email.toLowerCase(); return s.settings.protectedList.some((x) => a === x.toLowerCase() || a.endsWith(`@${x.toLowerCase()}`)); });
}

/** Every published version, the last hundred: publishWorkflow writes one. */
export function keepVersion(s: Space, w: Workflow, by: Id | null): void {
  if (!w.published) return;
  const x = wave3State(s), kept = (x.versions.get(w.id) ?? []).filter((v) => v.version !== w.version);
  x.versions.set(w.id, [...kept, { workflowId: w.id, version: w.version, graph: structuredClone(w.published), publishedBy: by, publishedAt: w.updatedAt, note: "" }].slice(-100));
}

export function demoWave3({ here, emit, needFunctions, shown, visible, called }: Parts): Wave3 {
  const st = () => wave3State(here().s);
  const side = (recordIds: Id[], what: "notes" | "tasks" | "files" | "interactions") => emit({ type: "record_side", recordIds, what });
  const owner = () => here().s.me.id;
  const seen = (i: Interaction): Interaction => { const v = shown(i), ids = visible(i.recordIds); if (!ids.length && i.userId !== owner()) throw new CrmError("CRM_NOT_FOUND", "That isn't there any more, or isn't shared with you."); return v; };
  const logged = (id: Id): Interaction => {
    const { s, db } = here(), i = need(s.interactions.get(id), "activity");
    if (i.mailboxId || i.threadId) throw new CrmError("CRM_READONLY", "This came from a mailbox or calendar, so it's changed there.");
    if (i.userId !== s.me.id) db.admin("change what someone else logged");
    return i;
  };
  /** a workflow this person may read (1), change (2) or look after (3) */
  const flow = (id: Id, level: 1 | 2 | 3) => {
    const { s, db } = here(), w = s.workflows.get(id), mine = w ? workflowLevel(s, db, w) : 0;
    if (!w || !mine) throw new CrmError("CRM_NOT_FOUND", "That workflow isn't there any more, or isn't shared with you.");
    if (mine < level) throw new CrmError("CRM_FORBIDDEN", "You can see this workflow but not change it.");
    return w;
  };
  /** The import these rows are part of: yours, of this kind, and not over. */
  const under = (id: Id, kind: CrmImport["kind"]) => {
    const i = st().imports.get(id);
    if (!i || i.kind !== kind || i.createdBy !== owner()) throw new CrmError("CRM_NOT_FOUND", "That import isn't there any more.");
    if (i.status === "done" || i.status === "undone") throw new CrmError("CRM_INVALID", "This import is over. Start a new one.");
    if (i.status === "draft") st().imports.set(id, { ...i, status: "running" });
  };
  /** What undoing an import takes: what it made that nobody has done anything with since. The rest stays. */
  const undoable = (id: Id) => {
    const { s, db } = here(), i = need(st().imports.get(id), "import"), mine = (m: Map<Id, unknown>) => [...m.keys()].filter((k) => st().made.get(k) === id);
    if (i.createdBy !== s.me.id && !admin()) throw new CrmError("CRM_NOT_FOUND", "That import isn't here any more.");
    const all = { records: mine(s.records), notes: mine(s.notes), tasks: mine(s.tasks) }, here_ = all.records.length + all.notes.length + all.tasks.length;
    if (i.status === "undone") return { i, records: [], notes: [], tasks: [], removed: 0, kept: here_ };
    if (i.status === "draft") throw new CrmError("CRM_INVALID", "This import hasn't added anything yet.");
    if (Date.parse(i.finishedAt ?? i.createdAt) < db.clock().getTime() - 90 * 86_400_000) throw new CrmError("CRM_INVALID", "An import can be undone for 90 days, and this one is older.");
    // a later import's change counts too, but not a link it gave that has gone again
    const done = i.finishedAt ?? db.stamp(), gone = (c: Change) => c.kind === "value" && !c.entryId && s.attributes.get(c.attributeId ?? "")?.type === "record" && !(c.attributeId! in (s.records.get(c.recordId)?.values ?? {}));
    const used = new Set<Id>(s.changes.filter((c) => c.actor && c.source !== "system" && c.kind !== "created" && (c.source !== "import" || (c.at > done && !gone(c)))).map((c) => c.recordId));
    for (const n of s.notes.values()) if (st().made.get(n.id) !== id) for (const r of [n.recordId, ...n.linkedIds]) if (r) used.add(r);
    for (const t of [...s.tasks.values(), ...s.calls.values()]) if (st().made.get(t.id) !== id) for (const r of t.recordIds) used.add(r);
    for (const x of [...s.comments.values(), ...s.files.values(), ...s.enrollments.values()]) used.add(x.recordId);
    // a note goes too, unless it's been written in since
    const records = all.records.filter((x) => !used.has(x)), notes = all.notes.filter((x) => s.notes.get(x)!.updatedAt <= done), { tasks } = all, removed = records.length + notes.length + tasks.length;
    return { i, records, notes, tasks, removed, kept: here_ - removed };
  };
  /** The day and the person something had where it came from. Only an admin may put it in someone else's name. */
  const before = (r: { at?: string | null; authorId?: Id | null }) => {
    const { s, db } = here(), now = db.stamp(), admin = s.me.role === "owner" || s.me.role === "admin";
    if (r.authorId && r.authorId !== s.me.id && !s.members.some((m) => m.id === r.authorId)) throw new CrmError("CRM_INVALID", "That person isn't on the team.");
    if (r.at && !(Date.parse(r.at) <= Date.parse(now) + 60_000)) throw new CrmError("CRM_INVALID", Number.isNaN(Date.parse(r.at)) ? "The date can't be read. Write it like 2026-04-03." : "The date is in the future.");
    return { at: r.at || now, by: admin && r.authorId ? r.authorId : s.me.id };
  };
  const admin = () => { const r = here().s.me.role; return r === "owner" || r === "admin"; };
  /** the same words for one that's gone and one that isn't theirs, as the database has them */
  const lost = (what: string) => new CrmError("CRM_NOT_FOUND", `That ${what} isn't there any more, or you can't change it.`);
  const cant = (what: string) => new CrmError("CRM_FORBIDDEN", `You can't delete this ${what}. Ask whoever made it, or a workspace admin.`);
  const myChat = (id: Id): CrmChat => { const c = st().chats.get(id); if (!c || (st().chatOf.get(id) ?? owner()) !== owner()) throw new CrmError("CRM_NOT_FOUND", "That chat isn't there any more."); return c; };
  const inbox = (email: string) => email.trim().toLowerCase();

  const api: Wave3 = {
    /* ---------- notices ---------- */
    async markNoticesUnread(ids) { const { s } = here(); for (const id of ids) { const n = s.notices.get(id); if (n?.userId === s.me.id) s.notices.set(id, { ...n, readAt: null }); } },
    async deleteNotices(ids) { const { s } = here(); for (const n of [...s.notices.values()]) if (n.userId === s.me.id && (ids === "read" ? n.readAt : ids.includes(n.id))) s.notices.delete(n.id); },
    async answerNotice(n, answer) {
      const { s, db } = here(), old = need(s.notices.get(n.id), "notification"), a = old.action;
      if (old.userId !== s.me.id) throw new CrmError("CRM_NOT_FOUND", "That notification isn't there any more.");
      if (!a) throw new CrmError("CRM_INVALID", "There's nothing to answer here.");
      if (a.state !== "open") return old;
      let action = a;
      if (a.kind === "email_access") {
        const allow = answer === "allow", i = need(s.interactions.get(a.interactionId), "email");
        if (allow && isProtected(s, i)) throw new CrmError("CRM_FORBIDDEN", "This is with a protected address, so only its owner can open it.");
        if (allow && !s.members.some((m) => m.id === a.userId && m.role !== "guest")) throw new CrmError("CRM_INVALID", "They aren't on the team any more.");
        if (allow) s.interactions.set(i.id, { ...i, shareWith: [...new Set([...(i.shareWith ?? []), a.userId])] });
        action = { ...a, state: allow ? "allowed" : "declined", by: s.me.id, choice: allow ? "allow" : "decline" };
        if (allow) db.notice({ userId: a.userId, kind: "shared", title: `${s.me.name} shared an email with you`, link: `/crm/emails?open=${i.id}` });
        side(i.recordIds, "interactions");
      } else { await api.answerRun(a.runId, a.blockId, answer); action = { ...a, state: "answered", by: s.me.id, choice: answer }; }
      const out: CrmNotice = { ...old, action, readAt: old.readAt ?? db.stamp() };
      s.notices.set(out.id, out);
      return out;
    },

    /* ---------- activity ---------- */
    async interaction(id) { return seen(need(here().s.interactions.get(id), "activity")); },
    async updateActivity(id, patch) {
      const i = logged(id), { s, auto } = here();
      if (patch.title !== undefined && !(patch.title ?? "").trim()) throw new CrmError("CRM_REQUIRED", "Give it a title.");
      const given = Object.fromEntries((["at", "endsAt", "title", "body", "outcome", "place", "kindValues"] as const).flatMap((k) => (patch[k] === undefined ? [] : [[k, patch[k]]])));
      const out = { ...i, ...given } as Interaction, length = i.endsAt ? Date.parse(i.endsAt) - Date.parse(i.at) : null;
      if (patch.title) out.title = patch.title.trim();
      if (patch.at && patch.endsAt === undefined && length !== null) out.endsAt = new Date(Date.parse(patch.at) + length).toISOString(); // moved, not made longer
      if (out.endsAt && Date.parse(out.endsAt) < Date.parse(out.at)) throw new CrmError("CRM_INVALID", "It has to end after it starts.");
      for (const k of ["body", "outcome", "place"] as const) if (k in given) out[k] = (patch[k] ?? "").trim() || null;
      const kind = i.kindId ? st().kinds.get(i.kindId) : undefined;
      if (patch.kindValues) out.kindValues = kind ? kindValues(kind, patch.kindValues) : {};
      if (patch.participantIds) out.participants = teamPeople(s, patch.participantIds);
      for (const c of s.calls.values()) if (c.interactionId === id) s.calls.set(c.id, { ...c, title: out.title ?? c.title, at: out.at, ...(patch.endsAt ? { durationMin: Math.round((Date.parse(patch.endsAt) - Date.parse(out.at)) / 60_000) } : {}) });
      s.interactions.set(id, out); auto.refreshComms(out.recordIds); side(out.recordIds, "interactions");
      return out;
    },
    async deleteActivity(id) { const i = logged(id), { s, auto } = here(); s.interactions.delete(id); for (const c of [...s.calls.values()]) if (c.interactionId === id) s.calls.delete(c.id); auto.refreshComms(i.recordIds); side(i.recordIds, "interactions"); },
    async linkInteraction(id, { add = [], remove = [] }) {
      const { s, db, auto } = here(), i = need(s.interactions.get(id), "activity");
      seen(i);
      for (const r of [...add, ...remove]) db.record(r, 2);
      const ids = [...new Set([...i.recordIds, ...add])].filter((x) => !remove.includes(x));
      if (ids.length > 200) throw new CrmError("CRM_LIMIT", "One email or meeting can sit on up to 200 records.");
      const out = { ...i, recordIds: ids, manualIds: [...new Set([...(i.manualIds ?? []), ...add])].filter((x) => !remove.includes(x)) };
      s.interactions.set(id, out);
      const all = [...new Set([...i.recordIds, ...ids])];
      auto.refreshComms(all); side(all, "interactions");
      return seen(out);
    },
    async searchActivity(q, o = {}) {
      const { s } = here(), words = q.trim().toLowerCase().split(/\s+/).filter(Boolean), out: ActivityHit[] = [];
      if (!words.length) return [];
      const want = (w: ActivityHit["what"]) => !o.what?.length || o.what.includes(w);
      const take = (what: ActivityHit["what"], id: Id, title: string, text: string, at: string, userId: Id | null, about: Id[], loose = false) => {
        if (!want(what)) return;
        const ids = visible(about), all = `${title} ${text}`.toLowerCase();
        if ((!ids.length && !(loose && !about.length)) || (o.recordId && !ids.includes(o.recordId)) || !words.every((w) => all.includes(w))) return;
        const at0 = Math.max(0, text.toLowerCase().indexOf(words[0]!) - 40);
        out.push({ what, id, title, snippet: text.slice(at0, at0 + 160).trim(), at, userId, recordIds: ids });
      };
      for (const n of s.notes.values()) take("note", n.id, n.title || "Untitled note", called(n).text, n.updatedAt, n.createdBy, [n.recordId, ...n.linkedIds].filter((x): x is Id => !!x), true);
      for (const c of s.comments.values()) if (!c.entryId || here().db.level(s.lists.get(s.entries.get(c.entryId)?.listId ?? ""))) take("comment", c.id, "Comment", c.body, c.createdAt, c.createdBy, [c.recordId]);
      for (const t of s.tasks.values()) take("task", t.id, t.title, "", t.createdAt, t.assigneeId, t.recordIds, true);
      for (const c of s.calls.values()) take("call", c.id, c.title, `${noted(s, c).notes} ${c.summary} ${c.transcript}`, c.at, c.createdBy, c.recordIds);
      for (const i of s.interactions.values()) { const v = shown(i); if (i.kind === "call" && [...s.calls.values()].some((c) => c.interactionId === i.id)) continue; else if (v.title) take(i.kind === "email" || i.kind === "meeting" ? i.kind : "activity", i.id, v.title, i.kind === "email" || i.kind === "meeting" ? "" : i.body ?? "", i.at, i.userId, i.recordIds); }
      return newestFirst(out, (h) => h.at).slice(0, Math.min(o.limit ?? 20, 50));
    },
    async activityCounts(q) { const { s, db } = here(); return countActivity([...s.interactions.values()].filter((i) => visible(i.recordIds).length), q, db.clock()); },
    async activityRecords(q) {
      const { s, db } = here(), last = new Map<Id, string>();
      for (const i of picked([...s.interactions.values()], q, db.clock())) for (const r of visible(i.recordIds)) if (!(last.get(r)! >= i.at)) last.set(r, i.at);
      return [...last].sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0] < b[0] ? -1 : 1)).slice(0, 5000).map(([r]) => r);
    },
    async commentCounts(of) {
      const { s, db } = here(), out: Record<Id, number> = {};
      if ("listId" in of) db.list(of.listId); else db.object(of.objectId);
      for (const c of s.comments.values()) {
        if (c.resolvedAt || (c.entryId && !db.level(s.lists.get(s.entries.get(c.entryId)?.listId ?? "")))) continue;
        const key = "listId" in of ? (c.entryId && s.entries.get(c.entryId)?.listId === of.listId ? c.entryId : null) : s.records.get(c.recordId)?.objectId === of.objectId ? c.recordId : null;
        if (key) out[key] = (out[key] ?? 0) + 1;
      }
      return out;
    },
    async entryComments(entryId) { const { s, db } = here(), e = s.entries.get(entryId); return !e || !db.level(s.lists.get(e.listId)) ? [] : [...s.comments.values()].filter((c) => c.entryId === entryId).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); },
    async activityKinds() { return [...st().kinds.values()].sort((a, b) => a.position - b.position); },
    async saveActivityKind(k) {
      const { s, db } = here(), x = st();
      db.admin("change the kinds of activity");
      const old = k.id ? x.kinds.get(k.id) : undefined;
      if (!old && x.kinds.size >= 30) throw new CrmError("CRM_LIMIT", "You can have up to 30 kinds of activity.");
      if ((k.attributes?.length ?? 0) > 10) throw new CrmError("CRM_LIMIT", "A kind of activity can have up to ten fields.");
      const row: ActivityKind = { ...(old ?? { id: k.id ?? newId(), workspaceId: s.ws, name: "", icon: "activity", color: "grey", attributes: [], position: x.kinds.size, archived: false }), ...k, id: old?.id ?? k.id ?? newId(), workspaceId: s.ws };
      row.name = named(row.name, "kind of activity");
      if ([...x.kinds.values()].some((o) => o.id !== row.id && o.name.toLowerCase() === row.name.toLowerCase())) throw new CrmError("CRM_UNIQUE", `There's already a kind called ${row.name}.`);
      x.kinds.set(row.id, row);
      return row;
    },
    async taskProjects() { return demoProjects(here().s); },
    async deleteActivityKind(id) {
      const { s, db } = here(), k = need(st().kinds.get(id), "kind of activity");
      db.admin("change the kinds of activity");
      if ([...s.interactions.values()].some((i) => i.kindId === id)) st().kinds.set(id, { ...k, archived: true }); else st().kinds.delete(id);
    },

    /* ---------- files ---------- */
    async renameFile(id, name) { const { s, db } = here(), f = s.files.get(id), on = f && s.records.get(f.recordId); if (!f || !on || db.level(s.objects.get(on.objectId)) < 2) throw lost("file"); const out = { ...f, name: named(name, "file") }; s.files.set(id, out); side([f.recordId], "files"); return out; },
    async addFileLink(recordId, { name, url }) {
      const { s, db } = here(), at = url.trim();
      db.record(recordId, 2);
      if (!LINK.test(at) || at.length > 2000) throw new CrmError("CRM_INVALID", "Paste a full web address, starting with https://");
      const f: CrmFile = { id: newId(), workspaceId: s.ws, recordId, name: name.trim() || new URL(at).hostname, path: "", mime: "text/uri-list", size: 0, url: at, createdBy: s.me.id, createdAt: db.stamp() };
      s.files.set(f.id, f); side([recordId], "files");
      return f;
    },

    /* ---------- email ---------- */
    async uploadAttachment(file) {
      const { s } = here(), id = newId();
      if (file.size > 20 * 1024 * 1024) throw new CrmError("CRM_LIMIT", `${file.name} is over 20 MB, the most an email can carry.`);
      s.blobs.set(id, file);
      return { id, name: file.name, mime: file.type || "application/octet-stream", size: file.size, path: `${s.ws}/${s.me.id}/${id}` };
    },
    async attachmentUrl({ interactionId, attachmentId }) {
      needFunctions();
      if (shown(need(here().s.interactions.get(interactionId), "email")).share !== "full") throw new CrmError("CRM_FORBIDDEN", "Its owner hasn't shared this email in full.");
      return URL.createObjectURL(here().s.blobs.get(attachmentId) ?? new Blob(["Example attachment from the demo."], { type: "text/plain" }));
    },
    async sendAsAddresses(mailboxId) { needFunctions(); const { s } = here(), b = need(s.mailboxes.get(mailboxId), "mailbox"); return [{ address: b.address, name: s.me.name }, { address: `hello@${b.address.split("@")[1]}`, name: s.me.name }]; },
    async olderEmail(mailboxId, to) { needFunctions(); const { s } = here(), b = need(s.mailboxes.get(mailboxId), "mailbox"); if (b.userId !== s.me.id) throw new CrmError("CRM_FORBIDDEN", "Only its owner can do that."); s.mailboxes.set(mailboxId, { ...b, olderTo: to }); emit({ type: "schema" }); },
    async optOuts(q = {}) {
      const { s } = here(), kept = st().optOuts;
      for (const e of s.unsubscribes) if (!kept.has(e)) kept.set(e, { email: e, at: here().db.stamp(), reason: "link", by: null });
      for (const e of [...kept.keys()]) if (!s.unsubscribes.has(e)) kept.delete(e);
      const all = newestFirst(kept.values(), (o) => o.at).filter((o) => (!q.q || o.email.includes(inbox(q.q))) && (!q.before || o.at < q.before)), most = Math.min(Math.max(q.limit ?? 100, 1), 500);
      // 500 at most, but never half of the ones added at the same moment: `before` would step over the rest
      const last = all[most - 1]?.at;
      return all.filter((o, i) => i < most || o.at === last);
    },
    async addOptOuts(emails) {
      const { s, db } = here(), good = [...new Set(emails.map(inbox).filter(Boolean))], bad = good.find((e) => !EMAIL.test(e));
      if (bad) throw new CrmError("CRM_INVALID", `“${bad}” isn't an email address.`);
      if (good.length > 1000) throw new CrmError("CRM_LIMIT", "Add up to 1,000 at a time.");
      let added = 0;
      const at = db.stamp();
      for (const e of good) if (!s.unsubscribes.has(e)) { s.unsubscribes.add(e); st().optOuts.set(e, { email: e, at, reason: "hand", by: s.me.id }); added++; }
      for (const e of [...s.enrollments.values()]) if (good.includes(e.email.toLowerCase()) && (e.status === "active" || e.status === "paused")) s.enrollments.set(e.id, { ...e, status: "unsubscribed", nextAt: null, endedAt: db.stamp() });
      emit({ type: "automation" });
      return { added };
    },
    async removeOptOut(email) { const { s, db } = here(); db.admin("let someone be emailed again"); if (s.unsubscribes.has(inbox(email)) && (st().optOuts.get(inbox(email))?.reason ?? "link") === "link") throw new CrmError("CRM_FORBIDDEN", "They asked not to be emailed, so only they can change that."); s.unsubscribes.delete(inbox(email)); st().optOuts.delete(inbox(email)); },

    /* ---------- Ask ---------- */
    async chats() { return newestFirst([...st().chats.values()].filter((c) => (st().chatOf.get(c.id) ?? owner()) === owner()), (c) => c.updatedAt).slice(0, 100).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })); },
    async chat(id) { return structuredClone(myChat(id)); },
    async saveChat(c) {
      const { s, db } = here(), at = db.stamp(), old = c.id ? myChat(c.id) : undefined;
      const row: CrmChat = { ...(old ?? { id: c.id ?? newId(), workspaceId: s.ws, title: "", turns: [], context: null, createdAt: at, updatedAt: at }), ...structuredClone(c), updatedAt: at } as CrmChat;
      row.title = (row.title || row.turns.find((t) => t.role === "user")?.text || "New chat").replace(/\s+/g, " ").trim().slice(0, 80);
      row.turns = row.turns.slice(-200);
      st().chats.set(row.id, row); st().chatOf.set(row.id, s.me.id);
      return structuredClone(row);
    },
    async deleteChat(id) { if ((st().chatOf.get(id) ?? owner()) === owner()) st().chats.delete(id); },
    async prompts() { const me = owner(); return [...st().prompts.values()].filter((p) => p.shared || p.createdBy === me).sort((a, b) => a.title.localeCompare(b.title)); },
    async savePrompt(p) {
      const { s, db } = here(), old = p.id ? st().prompts.get(p.id) : undefined;
      if (p.id && (!old || (old.createdBy !== s.me.id && !(old.shared && admin())))) throw lost("prompt");
      const row: CrmPrompt = { ...(old ?? { id: p.id ?? newId(), workspaceId: s.ws, title: "", text: "", shared: false, createdBy: s.me.id, updatedAt: "" }), ...p, updatedAt: db.stamp() } as CrmPrompt;
      row.title = named(row.title, "prompt");
      if (!row.text.trim()) throw new CrmError("CRM_REQUIRED", "Write what to ask.");
      st().prompts.set(row.id, row);
      return row;
    },
    async deletePrompt(id) { const p = st().prompts.get(id); if (!p || (p.createdBy !== owner() && !p.shared)) return; if (p.createdBy !== owner() && !admin()) throw cant("prompt"); st().prompts.delete(id); },
    async aiProfile() { return st().profiles.get(owner()) ?? ""; },
    async saveAiProfile(text) { if (text.length > 2000) throw new CrmError("CRM_LIMIT", "Keep it to 2,000 characters."); st().profiles.set(owner(), text.trim()); },

    /* ---------- workflows ---------- */
    async draftWorkflow({ description, current }) {
      needFunctions();
      const text = description.trim(), { s } = here();
      if (!text) throw new CrmError("CRM_REQUIRED", "Say what should happen, and when.");
      const short = text.length <= 60 ? text : text.slice(0, 61).replace(/\s+\S*$/, "");
      if (current && Object.keys(current.blocks).length) {
        // the demo can't think it through, but the change shows: a last step with what was asked for
        const graph = structuredClone(current), id = `step${Date.now().toString(36)}`, next = (b: WorkflowBlock) => Object.entries(b.next).filter(([, to]) => !to);
        let at = graph.first ? graph.blocks[graph.first] : undefined;
        for (let n = 0; at && n < 200; n++) { const to = Object.values(at.next).find(Boolean); if (!to || !graph.blocks[to]) break; at = graph.blocks[to]; }
        graph.blocks[id] = { id, type: "create_task", title: "Create a task", config: { title: text.slice(0, 200), assignee: [s.me.id], dueDays: 1 }, next: { next: null } };
        const open = at && next(at)[0]; if (at && open) at.next[open[0]] = id; else if (!graph.first) graph.first = id;
        return { name: short, graph, notes: ["The demo added one step for this at the end. The real thing changes the steps you have."] };
      }
      const object = [...s.objects.values()].find((o) => o.enabled && text.toLowerCase().includes(o.singular.toLowerCase())) ?? [...s.objects.values()][0]!;
      const block: WorkflowBlock = { id: "step1", type: "create_task", title: "Create a task", config: { title: text.slice(0, 200), assignee: [s.me.id], dueDays: 1 }, next: { next: null } };
      const graph: WorkflowGraph = { trigger: { type: "record_created", config: { objectId: object.id } }, first: "step1", blocks: { step1: block } };
      return { name: short, graph, notes: [`Starts when a ${object.singular.toLowerCase()} is created. Check who the task goes to.`] };
    },
    async workflowVersions(id) {
      const w = here().s.workflows.get(id);
      if (!w || !workflowLevel(here().s, here().db, w)) return [];
      if (w.published && !st().versions.get(id)?.some((v) => v.version === w.version)) keepVersion(here().s, w, w.createdBy);
      return structuredClone(st().versions.get(id) ?? []).sort((a, b) => b.version - a.version);
    },
    async restoreVersion(id, version) {
      const { s, db } = here(), w = flow(id, 2), v = need((await api.workflowVersions(id)).find((x) => x.version === version), "version");
      const out = { ...w, draft: structuredClone(v.graph), updatedAt: db.stamp() };
      s.workflows.set(id, out); emit({ type: "schema" });
      return out;
    },
    async retryRun(id) {
      needFunctions();
      const { s, db, auto } = here(), r = need(s.runs.get(id), "run"), w = flow(r.workflowId, 2);
      if (r.status !== "failed") throw new CrmError("CRM_INVALID", "Only a run that failed can be tried again.");
      if (Date.parse(r.startedAt) < db.clock().getTime() - 7 * 86_400_000) throw new CrmError("CRM_INVALID", "That was over a week ago. Run the workflow again instead.");
      if ([...s.runs.values()].some((x) => x.retryOf === id)) throw new CrmError("CRM_INVALID", "That run has been tried again already.");
      const graph = st().versions.get(w.id)?.find((v) => v.version === r.version)?.graph ?? w.published;
      const out = { ...r, id: newId(), status: "running" as const, steps: r.steps.filter((x) => x.ok), error: null, finishedAt: null, startedAt: db.stamp(), retryOf: r.id };
      s.runs.set(out.id, out); emit({ type: "automation" });
      if (graph) void auto.carryOn(structuredClone(out), w, graph);
      return out;
    },
    async answerRun(runId, blockId, choice) {
      needFunctions();
      const { s, db, auto } = here(), r = s.runs.get(runId), asked = [...s.notices.values()].some((n) => n.userId === s.me.id && n.action?.kind === "approval" && n.action.runId === runId);
      // whoever was asked may not be able to open the workflow; anyone else learns nothing
      if (!r || (!r.waitingFor?.askedIds.includes(s.me.id) && !asked)) throw new CrmError("CRM_NOT_FOUND", "That question isn't there any more.");
      const next = answered(r, blockId, choice, { id: s.me.id, name: s.me.name }, db.clock());
      if ("why" in next) throw new CrmError("CRM_INVALID", next.why);
      s.runs.set(runId, next); auto.closeQuestion(runId, { by: s.me.id, choice });
      emit({ type: "automation" });
      const w = s.workflows.get(r.workflowId), graph = w && (st().versions.get(w.id)?.find((v) => v.version === r.version)?.graph ?? w.published);
      if (w && graph) void auto.carryOn(structuredClone(next), w, graph);
    },

    /* ---------- calls ---------- */
    async callTemplates() { return [...st().callTemplates.values()].sort((a, b) => a.position - b.position); },
    async saveCallTemplate(t) {
      const { s, db } = here(), old = t.id ? st().callTemplates.get(t.id) : undefined;
      if (t.id && (!old || (old.createdBy !== s.me.id && !admin()))) throw lost("template");
      const row = { ...(old ?? { id: t.id ?? newId(), workspaceId: s.ws, name: "", prompt: "", position: st().callTemplates.size, createdBy: s.me.id, updatedAt: "" }), ...t, updatedAt: db.stamp() } as CallTemplate;
      row.name = named(row.name, "template"); st().callTemplates.set(row.id, row);
      return row;
    },
    async deleteCallTemplate(id) { const t = st().callTemplates.get(id); if (t && t.createdBy !== owner() && !admin()) throw cant("template"); st().callTemplates.delete(id); },
    async followUp(callId) {
      needFunctions();
      const { s } = here(), c = need(s.calls.get(callId), "call"), to = new Set<string>();
      for (const id of visible(c.recordIds)) { const r = s.records.get(id)!; for (const a of s.attributes.values()) if (a.objectId === r.objectId && a.type === "email") { const e = (r.values[a.id] as string[] | undefined)?.[0]; if (e) to.add(e); } }
      return { to: [...to], subject: `Following up: ${c.title}`, body: `Thanks for your time.\n\n${c.summary || "Here's what we agreed."}${c.actions.length ? `\n\nNext:\n${c.actions.map((x) => `- ${x}`).join("\n")}` : ""}` };
    },

    /* ---------- imports ---------- */
    async imports() { return newestFirst([...st().imports.values()].filter((i) => i.createdBy === owner() || (i.status !== "draft" && admin())), (i) => i.createdAt); },
    async saveImport(i) {
      const { s, db } = here(), old = i.id ? st().imports.get(i.id) : undefined, steps = ["draft", "running", "done"];
      if (i.id && old?.createdBy !== s.me.id) throw new CrmError("CRM_NOT_FOUND", "That import isn't here any more.");
      if (!old && i.objectId) db.object(i.objectId, 2);
      if (old?.status === "undone") throw new CrmError("CRM_INVALID", "What this import added has been deleted. Start a new one.");
      if (old && i.status && steps.indexOf(i.status) < steps.indexOf(old.status)) throw new CrmError("CRM_INVALID", "This import has already started.");
      const row = { ...(old ?? { id: i.id ?? newId(), workspaceId: s.ws, kind: "records", name: "Import", objectId: null, listId: null, status: "draft", plan: {}, counts: { rows: 0, created: 0, updated: 0, skipped: 0, failed: 0 }, createdBy: s.me.id, createdAt: db.stamp(), finishedAt: null, undoneAt: null }), ...i } as CrmImport;
      if (row.status === "done" && !row.finishedAt) row.finishedAt = db.stamp();
      st().imports.set(row.id, row);
      return structuredClone(row);
    },
    async deleteImport(id) { const i = st().imports.get(id); if (!i || i.createdBy !== owner()) throw new CrmError("CRM_NOT_FOUND", "That import isn't here any more."); if (i.status !== "draft") throw new CrmError("CRM_INVALID", "Only a draft can be deleted."); st().imports.delete(id); },
    async undoImport(id) {
      const { s, db } = here(), { i, records, notes, tasks, removed, kept } = undoable(id);
      if (i.status === "undone") return { removed, kept };
      if (records.length) db.deleteRecords(records);
      notes.forEach((x) => s.notes.delete(x)); tasks.forEach((x) => s.tasks.delete(x));
      st().imports.set(id, { ...i, status: "undone", undoneAt: db.stamp() });
      return { removed, kept };
    },
    async wouldUndo(id) {
      const { s, db } = here(), { records, removed, kept } = undoable(id), go = new Set(records), links = [...s.attributes.values()].filter((a) => a.type === "record"), linked = new Map<Id, number>();
      const to = (x: { values: Values }, on: (a: Attribute) => boolean) => links.some((a) => on(a) && Array.isArray(x.values[a.id]) && (x.values[a.id] as Id[]).some((y) => go.has(y)));
      for (const r of go.size ? s.records.values() : []) if (!go.has(r.id) && db.level(s.objects.get(r.objectId)) && to(r, (a) => a.objectId === r.objectId)) linked.set(r.objectId, (linked.get(r.objectId) ?? 0) + 1);
      const entries = go.size ? [...s.entries.values()].filter((e) => !go.has(e.recordId) && db.level(s.lists.get(e.listId)) && to(e, (a) => a.listId === e.listId)).length : 0;
      return { removed, kept, linked: [...linked].map(([objectId, count]) => ({ objectId, count })).sort((a, b) => b.count - a.count), entries, activity: 0 }; // (the sample keeps an email nobody's in)
    },
    async importNotes(importId, rows) {
      const { s, db } = here();
      under(importId, "notes");
      if (rows.length > 200) throw new CrmError("CRM_LIMIT", "Send up to 200 rows at a time.");
      const out = rows.map((r, row): UpsertResult => {
        try {
          db.record(r.recordId, 2);
          if (!r.title.trim() && !r.text.trim()) throw new CrmError("CRM_REQUIRED", "This note is empty.");
          const id = newId(), { at, by } = before(r);
          s.notes.set(id, { id, workspaceId: s.ws, recordId: r.recordId, linkedIds: [], title: r.title.slice(0, 300), body: textBlocks(r.text), text: r.text, pinned: false, interactionId: null, createdBy: by, createdAt: at, updatedAt: at });
          addedBy(s, importId, id, "notes");
          return { row, id, outcome: "created" };
        } catch (e) { return { row, id: null, outcome: "failed", error: (e as Error).message }; }
      });
      side(rows.map((r) => r.recordId), "notes");
      return out;
    },
    async importTasks(importId, rows) {
      const { s, db } = here();
      under(importId, "tasks");
      if (rows.length > 200) throw new CrmError("CRM_LIMIT", "Send up to 200 rows at a time.");
      const out = rows.map((r, row): UpsertResult => {
        try {
          if (!r.title.trim()) throw new CrmError("CRM_REQUIRED", "Give the task a name.");
          r.recordIds.forEach((x) => db.record(x, 2));
          const id = newId(), { at, by } = before(r);
          s.tasks.set(id, { id, title: r.title.trim(), done: !!r.done, dueDate: r.dueDate ?? null, assigneeId: r.assigneeId ?? s.me.id, createdBy: by, createdAt: at, completedAt: r.done ? at.slice(0, 10) : null, projectId: "p-crm", recordIds: r.recordIds });
          addedBy(s, importId, id, "tasks");
          return { row, id, outcome: "created" };
        } catch (e) { return { row, id: null, outcome: "failed", error: (e as Error).message }; }
      });
      side(rows.flatMap((r) => r.recordIds), "tasks");
      return out;
    },

    /* ---------- duplicates ---------- */
    async duplicates({ objectId, recordId, limit }) {
      const { s, db } = here(), by = new Map<string, Id[]>(), out: DuplicatePair[] = [], done = new Set<string>(), names = new Map<string, string>();
      db.object(objectId);
      for (const r of s.records.values()) {
        if (r.objectId !== objectId) continue;
        const keys = r.name.trim() ? [`name:${bareName(r.name).replace(/ /g, "") || r.name.trim().toLowerCase()}`] : [];
        if (keys.length && !names.has(keys[0]!)) names.set(keys[0]!, r.name.trim());
        for (const a of s.attributes.values()) if (a.objectId === objectId && (a.type === "email" || a.type === "domain" || a.type === "phone")) { const v = r.values[a.id]; for (const x of Array.isArray(v) ? v : typeof v === "string" ? [v] : []) if (a.type !== "domain" || !PUBLIC_DOMAINS.has(x)) keys.push(`${a.type}:${x}`); }
        for (const k of new Set(keys)) by.set(k, [...(by.get(k) ?? []), r.id]);
      }
      for (const [k, ids] of [...by].sort(([a], [b]) => Number(a.startsWith("name:")) - Number(b.startsWith("name:")))) for (let i = 1; i < ids.length; i++) {
        const [a, b] = [ids[0]!, ids[i]!], p = pair(a, b);
        if (done.has(p) || st().notDuplicates.has(p) || (recordId && a !== recordId && b !== recordId)) continue;
        done.add(p); out.push({ a, b, why: k.slice(0, k.indexOf(":")) as DuplicatePair["why"], value: names.get(k) ?? k.slice(k.indexOf(":") + 1) });
      }
      return out.slice(0, limit ?? 100);
    },
    async notDuplicates(a, b) { const { db } = here(); db.record(a, 2); db.record(b, 2); st().notDuplicates.add(pair(a, b)); },
    async mergedInto(ids) { const { s } = here(); return Object.fromEntries(ids.flatMap((id) => { const kept = s.merged.get(id); return kept && visible([kept]).length ? [[id, kept] as const] : []; })); },

    /* ---------- admins ---------- */
    async ownedBy(userId) {
      const { s, db } = here();
      db.admin("see what someone looks after");
      const users = new Set([...s.attributes.values()].filter((a) => a.type === "user").map((a) => a.id));
      const has = (v: Record<Id, Value | null | undefined>) => Object.entries(v).some(([k, x]) => users.has(k) && (x === userId || (Array.isArray(x) && x.includes(userId))));
      const n = (xs: Iterable<{ createdBy: Id | null }>) => [...xs].filter((x) => x.createdBy === userId).length;
      return ([
        { what: "records", count: [...s.records.values()].filter((r) => has(r.values)).length }, { what: "entries", count: [...s.entries.values()].filter((e) => has(e.values)).length },
        { what: "tasks", count: [...s.tasks.values()].filter((t) => t.assigneeId === userId && !t.done).length }, { what: "workflows", count: n(s.workflows.values()) }, { what: "sequences", count: n(s.sequences.values()) },
        { what: "enrollments", count: [...s.enrollments.values()].filter((e) => e.userId === userId && e.status === "active").length }, { what: "lists", count: n(s.lists.values()) }, { what: "dashboards", count: n(s.dashboards.values()) },
        { what: "names", count: placesNaming(s, userId).length, places: placesNaming(s, userId) },
      ] as OwnedCount[]).map((x) => ({ ...x }));
    },
    async handOver(from, to, what) {
      const { s, db } = here();
      db.admin("hand over someone's work");
      if (from === to || !s.members.some((m) => m.id === to && m.role !== "guest")) throw new CrmError("CRM_INVALID", "Choose a teammate to hand over to.");
      let moved = 0;
      const users = new Set([...s.attributes.values()].filter((a) => a.type === "user").map((a) => a.id));
      const swap = (v: Record<Id, Value | null | undefined>) => Object.fromEntries(Object.entries(v).filter(([k, x]) => users.has(k) && (x === from || (Array.isArray(x) && x.includes(from)))).map(([k, x]) => [k, Array.isArray(x) ? [...new Set(x.map((y) => (y === from ? to : y)))] : to]));
      if (what.includes("records")) for (const r of [...s.records.values()]) { const values = swap(r.values); if (Object.keys(values).length) { db.saveRecords(r.objectId, [{ id: r.id, values }], "system"); moved++; } }
      if (what.includes("entries")) for (const e of [...s.entries.values()]) { const values = swap(e.values); if (Object.keys(values).length) { db.saveEntries(e.listId, [{ id: e.id, values }], "system"); moved++; } }
      if (what.includes("tasks")) for (const t of [...s.tasks.values()]) if (t.assigneeId === from && !t.done) { s.tasks.set(t.id, { ...t, assigneeId: to }); moved++; }
      for (const [k, m] of [["workflows", s.workflows], ["sequences", s.sequences], ["lists", s.lists], ["dashboards", s.dashboards]] as [typeof what[number], Map<Id, { createdBy: Id | null }>][])
        if (what.includes(k)) for (const [id, x] of m) if (x.createdBy === from) {
          const { [from]: theirs, ...members } = (x as { access?: Access }).access?.members ?? {}, access = (x as { access?: Access }).access;
          m.set(id, { ...x, createdBy: to, ...(access && theirs ? { access: { ...access, members: { ...members, [to]: Math.max(theirs, members[to] ?? 0) } } } : {}), ...(k === "workflows" ? { enabled: false } : {}) } as typeof x); moved++;
        }
      if (what.includes("enrollments")) for (const e of [...s.enrollments.values()]) if (e.userId === from && e.status === "active") { s.enrollments.set(e.id, { ...e, status: "paused" }); moved++; }
      if (what.includes("names")) for (const p of placesNaming(s, from)) {
        const w = s.workflows.get(p.id), a = s.attributes.get(p.id), v = s.views.get(p.id), r = s.rules.get(p.id), rep = s.reports.get(p.id);
        if (w) {
          s.workflows.set(w.id, { ...w, draft: renameIn(w.draft, from, to), published: renameIn(w.published, from, to), updatedAt: db.stamp() });
          st().versions.set(w.id, (st().versions.get(w.id) ?? []).map((x) => (x.version === w.version ? { ...x, graph: renameIn(x.graph, from, to) } : x)));
        }
        if (a) s.attributes.set(a.id, { ...a, defaultValue: renameIn(a.defaultValue, from, to) });
        if (v) s.views.set(v.id, { ...v, config: { ...v.config, filter: renameIn(v.config.filter, from, to) } });
        if (r) s.rules.set(r.id, { ...r, when: renameIn(r.when, from, to), values: renameIn(r.values, from, to) });
        if (rep) s.reports.set(rep.id, { ...rep, config: { ...rep.config, filter: renameIn(rep.config.filter, from, to) } });
        moved++;
      }
      if (moved && to !== s.me.id) db.notice({ userId: to, kind: "assigned", title: `${s.me.name} handed you ${s.members.find((m) => m.id === from)?.name ?? "someone"}'s work`, link: "/crm" });
      emit({ type: "schema" }); emit({ type: "automation" });
      return { moved, left: 0 };
    },
    async forgottenAmong(emails) {
      if (emails.length > 500) throw new CrmError("CRM_LIMIT", "Check up to 500 addresses at a time.");
      const { s, db } = here(), people = [...s.objects.values()].find((o) => o.slug === "people");
      return db.level(people) < 2 ? [] : [...new Set(emails.map((e) => e.trim().toLowerCase()))].filter((e) => st().forgotten.has(e)).sort();
    },
    async forgetPerson(recordId, typed) {
      here().db.admin("forget someone completely");
      const { s, db } = here(), r = db.record(recordId, 3);
      if (s.objects.get(r.objectId)?.slug !== "people") throw new CrmError("CRM_INVALID", "Only a person can be forgotten.");
      if (typed.trim().toLowerCase() !== r.name.trim().toLowerCase()) throw new CrmError("CRM_INVALID", `Type ${r.name} exactly to confirm.`);
      const drop = <T,>(m: Map<Id, T>, is: (x: T) => boolean) => { let n = 0; for (const [k, x] of [...m]) if (is(x)) { m.delete(k); n++; } return n; };
      const theirs = new Set<string>(), team = new Set(s.members.map((m) => m.email.toLowerCase()));
      for (const a of s.attributes.values()) if (a.objectId === r.objectId && a.type === "email") for (const e of [r.values[a.id] ?? []].flat()) theirs.add(String(e).toLowerCase());
      // what they're the only outside person on goes; the rest stays without them
      const alone = (i: Interaction) => i.recordIds.includes(recordId) && i.participants.every((p) => team.has(p.email.toLowerCase()) || theirs.has(p.email.toLowerCase())) && !i.recordIds.some((x) => x !== recordId && s.records.get(x)?.objectId === r.objectId);
      const emails = drop(s.interactions, alone);
      for (const [k, i] of s.interactions) if (i.participants.some((p) => theirs.has(p.email.toLowerCase()))) s.interactions.set(k, { ...i, participants: i.participants.filter((p) => !theirs.has(p.email.toLowerCase())) });
      drop(s.comments, (c) => c.recordId === recordId); drop(s.calls, (c) => c.recordIds.length === 1 && c.recordIds[0] === recordId); drop(s.outbox, (o) => o.recordId === recordId || o.to.some((x) => theirs.has(x.toLowerCase())));
      drop(s.enrollments, (e) => e.recordId === recordId); drop(s.notices, (n) => n.link.includes(recordId)); s.summaries.delete(recordId);
      // what Kanbo wrote of them goes too: summaries of what they were linked to, on something with or named in, their name in titles and calls, and chats
      const named = (t: string | null | undefined) => !!t && unname(t, [r.name]) !== t, links = (v: unknown) => Array.isArray(v) && v.includes(recordId);
      const near = new Set([...Object.values(r.values).flat().map(String), ...[...s.interactions.values()].filter((i) => i.recordIds.includes(recordId)).flatMap((i) => i.recordIds), ...[...s.records.values()].filter((x) => Object.values(x.values).some(links)).map((x) => x.id)]);
      for (const [k, x] of [...s.summaries]) if (near.has(k) || named(x.text)) s.summaries.delete(k);
      for (const [k, i] of s.interactions) if (named(i.title)) s.interactions.set(k, { ...i, title: unname(i.title!, [r.name]) });
      for (const [k, c] of s.calls) if (c.recordIds.includes(recordId)) s.calls.set(k, { ...c, title: unname(c.title, [r.name]), transcript: unname(c.transcript, [r.name]), summary: unname(c.summary, [r.name]), actions: c.actions.map((x) => unname(x, [r.name])) });
      drop(st().chats, (c) => JSON.stringify(c).includes(recordId) || named(JSON.stringify(c.turns)));
      const notes = drop(s.notes, (n) => n.recordId === recordId), files = [...s.files.values()].filter((f) => f.recordId === recordId && f.path).length;
      drop(s.files, (f) => f.recordId === recordId);
      for (const e of theirs) st().forgotten.add(e);
      db.deleteRecords([recordId]);
      s.changes = s.changes.filter((c) => c.recordId !== recordId);   // not even the line that says it was deleted
      return { emails, notes, files };
    },

    /* ---------- web research ---------- */
    async research({ recordId, question, attributeIds }) {
      needFunctions();
      const { s, db } = here(), r = db.record(recordId), x = st(), most = s.settings.aiWebDaily ?? 50;
      if (!s.settings.aiWeb) throw new CrmError("CRM_FORBIDDEN", "Web research is off. An admin can turn it on in Settings, under Data.");
      if (x.researched >= most) throw new CrmError("CRM_LIMIT", "That's all of today's web research. It starts again tomorrow.");
      x.researched++;
      // something to look at in the first two details asked about that a made-up answer can fit
      const values: Record<Id, Value> = {};
      for (const id of attributeIds ?? []) {
        const a = s.attributes.get(id), key = a?.config.enrich ?? a?.slug;
        if (!a || a.objectId !== r.objectId || a.multi || Object.keys(values).length === 2) continue;
        const v: Value | null = a.type === "text" ? (key === "description" ? `${r.name} is a specialist business based in the UK (example text from the demo).` : `Example ${a.title.toLowerCase()}`) : a.type === "url" ? `https://example.com/${r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : a.type === "date" ? "2015-01-01" : a.type === "location" ? { city: "Bristol", country: "GB" } : a.type === "number" ? 42 : a.type === "select" ? a.config.options?.find((o) => !o.archived)?.id ?? null : null;
        if (v !== null) values[id] = v;
      }
      return { text: `${question?.trim() ? `${question.trim()} ` : ""}This is an example answer about ${r.name}. The demo doesn't look anything up.`, sources: [{ title: "Example source", url: "https://example.com" }], values, left: most - x.researched };
    },
  };
  return api;
}

/** Where somebody is named in how things are set up. (Somebody else's own view is their business.) */
function placesNaming(s: Space, who: Id): NamedPlace[] {
  const out: NamedPlace[] = [], by = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const add = (kind: NamedPlace["kind"], xs: { id: Id; name: string; of?: Id | null }[]) => { for (const x of xs.sort(by)) out.push({ kind, id: x.id, name: x.name, of: x.of ?? null }); };
  add("workflow", [...s.workflows.values()].filter((w) => namedIn(w.draft, who) || namedIn(w.published, who)).map((w) => ({ id: w.id, name: w.name })));
  add("default", [...s.attributes.values()].filter((a) => a.type === "user" && namedIn(a.defaultValue, who)).map((a) => ({ id: a.id, name: a.title, of: a.objectId ?? a.listId })));
  add("rule", [...s.rules.values()].filter((r) => namedIn(r.values, who) || namedIn(r.when, who)).map((r) => ({ id: r.id, name: r.name, of: r.objectId })));
  add("view", [...s.views.values()].filter((v) => (!v.personal || v.createdBy === s.me.id) && namedIn(v.config.filter, who)).map((v) => ({ id: v.id, name: v.name, of: v.objectId ?? v.listId })));
  add("report", [...s.reports.values()].filter((r) => namedIn(r.config.filter, who)).map((r) => ({ id: r.id, name: r.name, of: r.dashboardId })));
  return out;
}

/** A kind's own details, as they're kept: filled in where they have to be, and each of its type. */
function kindValues(kind: ActivityKind, given: Record<string, Value>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const a of kind.attributes) {
    const raw = given[a.id], v = typeof raw === "string" ? raw.trim() : raw;
    if (v === undefined || v === null || v === "") { if (a.required) throw new CrmError("CRM_REQUIRED", `${a.title} is required.`); continue; }
    const fits: Value | null = a.type === "number" ? (typeof v === "number" ? v : typeof v === "string" && Number.isFinite(Number(v)) ? Number(v) : null) : a.type === "checkbox" ? (typeof v === "boolean" ? v : null)
      : a.type === "date" ? (/^\d{4}-\d{2}-\d{2}/.test(String(v)) && !Number.isNaN(Date.parse(String(v).slice(0, 10))) ? String(v).slice(0, 10) : null) : a.type === "select" ? (a.options?.some((o) => o.id === v) ? v : null)
      : a.type === "url" ? (/^(https?:\/\/)?[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(String(v)) ? String(v) : null) : typeof v === "string" || typeof v === "number" ? String(v).slice(0, 5000) : null;
    if (fits === null) throw new CrmError("CRM_INVALID", `Check ${a.title}: that value doesn't fit.`);
    out[a.id] = fits;
  }
  return out;
}

/** A call with what was typed when it was logged: its activity's own words. */
export const noted = (s: Space, c: CrmCall): CrmCall => ({ ...c, notes: (c.interactionId ? s.interactions.get(c.interactionId)?.body : c.notes) ?? "" });

/** logActivity with the last wave's extras: a meeting that wasn't in a calendar, or a kind of the workspace's own. */
export function demoLog(s: Space, auto: DemoAutomation, a: Parameters<CrmBackend["logActivity"]>[0]): Interaction {
  const kind = a.kind === "other" && a.kindId ? wave3State(s).kinds.get(a.kindId) : undefined;
  if (a.kind === "other" && a.kindId && (!kind || kind.archived)) throw new CrmError("CRM_NOT_FOUND", "That kind of activity isn't there any more.");
  const values = kind ? kindValues(kind, a.kindValues ?? {}) : {};
  if (a.endsAt && Date.parse(a.endsAt) < Date.parse(a.at)) throw new CrmError("CRM_INVALID", "It has to end after it starts.");
  if (!a.recordIds.length) throw new CrmError("CRM_INVALID", "Choose who or what this is about.");
  return auto.logActivity(a, { endsAt: a.endsAt ?? null, place: a.place?.trim() || null, kindId: kind?.id ?? null, kindValues: values, protected: false, manualIds: [...new Set(a.recordIds)], participants: teamPeople(s, a.participantIds ?? []) });
}
/** The teammates who were there, by name. */
function teamPeople(s: Space, ids: Id[]): Interaction["participants"] {
  const who = [...new Set(ids)].map((id) => s.members.find((m) => m.id === id && m.role !== "guest"));
  if (who.length > 20) throw new CrmError("CRM_LIMIT", "Add up to 20 teammates.");
  return who.map((m) => { if (!m) throw new CrmError("CRM_INVALID", "Choose teammates in this workspace."); return { email: m.email.toLowerCase(), name: m.name }; }).sort((a, b) => a.name.localeCompare(b.name));
}
