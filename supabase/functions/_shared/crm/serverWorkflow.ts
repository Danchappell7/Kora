// ============================================================
// KANBO CRM server — workflows: what happened becomes a run, a run is carried
// out by the interpreter in workflow.ts, and this file does what its blocks
// ask for.
//
//   crm_events (written by the database), a schedule's time, a webhook, or a
//   person pressing Run  →  crm_workflow_runs  →  runGraph
//
// A run's id is made from what started it, so handling the same event twice
// starts one run. The graph is kept with the run: one that waits a week
// finishes with the steps it started with. Runs write as Kanbo, one level
// deeper than what set them off; the database stops at five.
//
// It works for whoever published it: what they can't open, it can't read, what
// they can't change, it can't either, and when they leave it's switched off.
// Publishing checks that too, but a graph can name things in ways only a run
// sees (a link followed, a value from a webhook), and access changes later.
// ============================================================
import { closedFor, type Closed } from "../door.ts";
import { esc, isEmail, renderEmail } from "../email.ts";
import { hit } from "../limits.ts";
import { resendApi } from "../resendApi.ts";
import { classifySlackResponse, clip, escapeMrkdwn, isSlackWebhookUrl } from "../slack.ts";
import { AiError, classifyText, promptValue, summarizeText, recordSummary } from "./ai.ts";
import { filterRows } from "./filter.ts";
import { NetError, safeFetch } from "./net.ts";
import {
  allRows, chunks, CrmFail, eachPage, entriesOf, fromRows, inParts, invalid, isAdminOf, isId, levelOf, LiveCtx, loadModel, many, nameOf, notFound, notice, one, readDay, recordLink, run, stableId, unique, type Model, type Sb,
} from "./serverDb.ts";
import { aboutTeam, callerRecords, enrichOne, recordFacts, researchFor } from "./serverAi.ts";
import { addressList, mailboxById, NO_OPT_OUT, queueEmails, refuseReason, withOptOut } from "./serverSend.ts";
import { activeEnrollments, endEnrollment, enrollRecords, sequenceById } from "./serverSequences.ts";
import { aiFor, asKanbo, base64Url, everybodys, isOpen, levelOn, sha256Hex, sign, within, type Caller, type Deps } from "./server.ts";
import { wallToUtc } from "./sequence.ts";
import { addDays, addMove, localDay } from "./time.ts";
import { entryRef, plainText, recordRef, isEntryRef, type EntryRef, type RecordRef, type TokenCtx } from "./tokens.ts";
import type { ActivityKind, Attribute, BlockType, Change, CrmEntry, CrmRecord, CrmTask, FilterGroup, Id, Level, Row, Value, Values, Workflow, WorkflowBlock, WorkflowGraph, WorkflowRun } from "./types.ts";
import { formatValue, isEmpty } from "./values.ts";
import { answered, checkAnswers, fifthNote, newRun, nextRun, questionsOf, readJson, runGraph, triggerMatches, WorkflowError, type PerformMeta, type Schedule } from "./workflow.ts";

export const MAX_DEPTH = 5;
export const RUN_MAX = 250;
const MIN = 60_000, HOUR = 60 * MIN;
const CLAIM_MS = 10 * MIN;
const ZONE = "Europe/London";

type WorkflowRow = Workflow & { publishedBy: Id | null };
type RunRow = WorkflowRun & { depth: number; claimedAt: string | null; state: RunState };
/** `by`: whoever published it when this run started. `cuts`: times Kanbo stopped in the middle. `held`: waits for the AI to be there again, at one step. */
interface RunState { graph?: WorkflowGraph; by?: Id | null; cuts?: number; held?: { at: number; n: number } }
interface EventRow {
  id: number; workspaceId: Id; workflowId: Id; type: string; objectId: Id | null; listId: Id | null; recordId: Id | null; entryId: Id | null; attributeId: Id | null;
  payload: { old?: Value | null; new?: Value | null; attributes?: Id[]; noteId?: Id; taskId?: Id; title?: string; text?: string; outcome?: string; due?: string | null; kind?: string; kindId?: Id | null; values?: Record<string, Value | null> };
  actor: Id | null; source: string; depth: number; runId: Id | null; attempts: number; createdAt: string;
}
export type Models = (ws: Id) => Promise<Model>;
const workflowById = (d: Deps, id: Id) => one<WorkflowRow>("crm_workflows", d.admin.from("crm_workflows").select("*").eq("id", id).maybeSingle());

// ---------- who it works for ----------
const onTeam = (model: Model, id: Id | null | undefined): id is Id => !!id && model.members.some((m) => m.id === id && m.role !== "guest");
/** Whoever published this workflow. When they've left (or are suspended, or a guest now), it's switched off and the workspace's admins and its maker are told: null. */
async function publisherOf(d: Deps, model: Model, w: WorkflowRow): Promise<Id | null> {
  if (onTeam(model, w.publishedBy)) return w.publishedBy;
  await switchOff(d, model, w, "Whoever published it isn't on the team any more. To switch it back on, check it and publish it again.");
  return null;
}
async function switchOff(d: Deps, model: Model, w: WorkflowRow, body: string): Promise<void> {
  const off = await run<unknown[]>(d.admin.from("crm_workflows").update({ enabled: false }).eq("id", w.id).eq("version", w.version).eq("enabled", true).select("id")) ?? [];
  if (off.length) {
    const tell = model.members.filter((m) => m.role === "owner" || m.role === "admin" || (m.id === w.createdBy && m.role !== "guest"));
    await notice(d.admin, w.workspaceId, await Promise.all(tell.map(async (m) => ({
      id: await stableId("workflow-off", w.id, String(w.version), m.id), userId: m.id, kind: "workflow" as const, title: `"${w.name}" is switched off`, body, link: `/crm/workflows/${w.id}`,
    }))));
  }
}
/** What someone may do with a workflow: 0 nothing, it isn't there · 1 run it · 2 change it · 3 share and delete it. Whoever made it, and admins, always 3. */
const flowLevel = (model: Model, userId: Id, w: Pick<Workflow, "access" | "createdBy">): Level => (w.createdBy === userId && onTeam(model, userId) ? 3 : levelOf(model, userId, w.access ?? { workspace: 2, members: {} }));
async function callersFlow(d: Deps, c: Caller, id: unknown, need: 1 | 2): Promise<WorkflowRow> {
  const w = isId(id) ? await workflowById(d, id) : null, level = w && w.workspaceId === c.model.workspaceId ? flowLevel(c.model, c.userId, w) : 0;
  if (!w || level < 1) throw notFound("That workflow isn't there any more.");
  if (level < need) throw new CrmFail("CRM_FORBIDDEN", "You can see this workflow but not change it.");
  return w;
}
/** Once an hour: workflows nothing can start any more, because whoever published them has left or can't open what sets them off (the database
 *  doesn't even note what happened for those), are switched off and their admins told; and runs that finished over 30 days ago go. */
export async function tidyWorkflows(d: Deps, models: Models, deadline: Date): Promise<number> {
  if (!(await hit(d.admin as never, "crm-workflows-hourly", { windowSec: 3500, max: 1, now: d.now().getTime() })).allowed) return 0;
  await run(d.admin.rpc("crm_svc_tidy_runs", {}));
  let off = 0;
  for (const { id, workspace_id, gone } of await run<{ id: Id; workspace_id: Id; gone: boolean }[]>(d.admin.rpc("crm_svc_lost_workflows", { p_limit: 100 })) ?? []) {
    if (d.now() >= deadline) break;
    const w = await workflowById(d, id);
    if (!w?.enabled) continue;
    const model = await models(workspace_id);
    if (gone) await publisherOf(d, model, w);
    else await switchOff(d, model, w, "Whoever published it can't open what starts it any more. To switch it back on, ask someone who can to publish it.");
    off++;
  }
  return off;
}
const GONE = "Whoever published this workflow isn't on the team any more. Check it and publish it again.";

// ---------- taking turns ----------
const across = <T>(lines: T[][]): T[] => { const out: T[] = [], most = Math.max(0, ...lines.map((l) => l.length)); for (let i = 0; i < most; i++) for (const l of lines) if (i < l.length) out.push(l[i]); return out; };
const TURN = 25, LOOK = 100;
type Asked = ReturnType<Sb["from"]>;
/** What's due, a few from each workspace in turn, so one workspace's import never holds up another's. Each of `asks` is one kind of due thing, oldest first. */
async function dueInTurn<T extends { workspace_id: Id }>(ws: Id | null, asks: ((only: (q: Asked) => Asked) => Asked)[]): Promise<T[]> {
  const found = new Map<Id, T[][]>();
  await Promise.all(asks.map(async (ask, kind) => {
    const seen: Id[] = [];
    for (;;) {
      const rows = await run<T[]>(ask((q) => (ws ? q.eq("workspace_id", ws) : seen.length ? q.not("workspace_id", "in", `(${seen.join(",")})`) : q)).limit(LOOK)) ?? [];
      for (const r of rows) {
        const kinds = found.get(r.workspace_id) ?? asks.map((): T[] => []);
        if (ws || kinds[kind].length < TURN) kinds[kind].push(r);
        found.set(r.workspace_id, kinds);
      }
      // a full page may be all one workspace's: look past the ones it showed
      if (ws || rows.length < LOOK || seen.length >= 60) return;       // (their ids go in the request's address, which can't be long)
      seen.push(...unique(rows.map((r) => r.workspace_id)));
    }
  }));
  return across([...found.values()].map(across));
}

// ---------- starting ----------
/** the parts of a run's row an app asks for */
const plainRun = (r: WorkflowRun): WorkflowRun => ({
  id: r.id, workspaceId: r.workspaceId, workflowId: r.workflowId, version: r.version, status: r.status, trigger: r.trigger, steps: r.steps ?? [], resumeAt: r.resumeAt, startedAt: r.startedAt,
  finishedAt: r.finishedAt, error: r.error, retryOf: r.retryOf ?? null, waitingFor: r.waitingFor ?? null, note: r.note ?? null,
});
interface Start { id: Id; trigger: Record<string, unknown>; depth: number }
/** Several at once; those that have started already stay as they are. How many were new. */
async function startAll(d: Deps, all: (Start & { w: WorkflowRow })[]): Promise<number> {
  if (!all.length) return 0;
  const made = await run<{ id: Id }[]>(d.admin.from("crm_workflow_runs").upsert(all.map(({ w, ...q }) => {
    const r = newRun({ id: q.id, workspaceId: w.workspaceId, workflowId: w.id, version: w.version, trigger: q.trigger, now: d.now().toISOString() });
    return {
      id: r.id, workspace_id: r.workspaceId, workflow_id: r.workflowId, version: r.version, status: "queued", trigger: r.trigger, steps: [], started_at: r.startedAt,
      depth: q.depth, state: { graph: w.published!, by: w.publishedBy } satisfies RunState,
    };
  }), { onConflict: "id", ignoreDuplicates: true }).select("id")) ?? [];
  return made.length;
}
const start = async (d: Deps, w: WorkflowRow, q: Start): Promise<boolean> => await startAll(d, [{ ...q, w }]) > 0;
const actorOf = (model: Model, id: Id | null) => { const m = model.members.find((x) => x.id === id); return { id, name: m?.name ?? "Kanbo", email: m?.email ?? "" }; };
/** A value as a trigger gives it: words for the message, `newValue` for "changes to". */
const words = (attr: Attribute | undefined, v: Value | null | undefined, ctx: TokenCtx): unknown => {
  if (v === null || v === undefined || !attr) return v ?? null;
  if (attr.type === "record") return (Array.isArray(v) ? v as string[] : []).map((id) => ctx.record(id)?.name).filter(Boolean).join(", ");
  return typeof v === "number" || typeof v === "boolean" ? v : formatValue(attr, v, ctx);
};

/** Which of these came to nothing: a value somebody changed and has put straight back by now (an Undo, a slip: time.ts addMove), and the putting back.
 *  But when the change had started its workflow by then, that has told somebody already (a message, another service): the putting back starts it too.
 *  And when it's then done again at once, a workflow that's only about where it went ("changes to Won"), and had done all of its part before it was put
 *  back, has nothing more to say: it would only send the same email twice. */
async function cameToNothing(d: Deps, events: EventRow[], flow: (id: Id) => Promise<WorkflowRow | null>): Promise<Set<number>> {
  const moves = events.filter((e) => e.source === "person" && e.recordId && e.attributeId && ("old" in e.payload || "new" in e.payload)), none = new Set<number>();
  if (!moves.length) return none;
  const changes = await allRows<Change>("crm_changes", () => d.admin.from("crm_changes").select("id,record_id,entry_id,attribute_id,old_value,new_value,at").in("record_id", unique(moves.map((e) => e.recordId!)))
    .in("attribute_id", unique(moves.map((e) => e.attributeId!))).eq("source", "person").order("id", { ascending: true }));
  const key = (x: Pick<Change, "recordId" | "entryId" | "attributeId"> | EventRow) => `${x.entryId ?? x.recordId}|${x.attributeId}`, same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const all = new Map<string, Change[]>(), left = new Map<string, Change[]>(), undid = new Map<Change, Change>(), back: { e: EventRow; was: Change; again?: { own: Change; undo: Change } }[] = [];
  for (const c of changes) {
    const k = key(c); if (!all.has(k)) { all.set(k, []); left.set(k, []); }
    const past = left.get(k)!, last = past[past.length - 1], n = past.length;
    all.get(k)!.push(c); addMove(past, c);
    if (last && past.length < n) undid.set(c, last);
  }
  for (const e of moves) {
    // its own change is written a moment after it's begun. (Where a value holds several, a change keeps only what came and what went.)
    const p = e.payload, several = Array.isArray(p.new ?? p.old), k = key(e);
    const own = all.get(k)?.find((c) => Date.parse(c.at) >= Date.parse(e.createdAt) && (several || (same(c.old, p.old) && same(c.new, p.new))));
    if (own && !left.get(k)!.includes(own)) { none.add(e.id); if (undid.has(own)) back.push({ e, was: undid.get(own)! }); }
    else if (own && !several) {
      const undo = all.get(k)![all.get(k)!.indexOf(own) - 1], was = undo && undid.get(undo), to = (await flow(e.workflowId))?.published?.trigger.config.to;
      if (was && same(was.old, own.old) && same(was.new, own.new) && Array.isArray(to) && to.includes(own.new) && !to.includes(own.old)) back.push({ e, was, again: { own, undo } });
    }
  }
  if (!back.length) return none;
  const since = new Date(Math.min(...back.map((x) => Date.parse(x.was.at))) - MIN).toISOString();          // (two clocks: the database's, and this one's)
  const runs = await allRows<Pick<WorkflowRun, "workflowId" | "version" | "trigger" | "status" | "finishedAt">>("crm_workflow_runs", () => d.admin.from("crm_workflow_runs").select("id,workflow_id,version,trigger,status,finished_at").in("workflow_id", unique(back.map((x) => x.e.workflowId))).gte("started_at", since).order("id", { ascending: true }));
  for (const { e, was, again } of back) {
    const told = runs.filter(({ workflowId, trigger: t }) => {
      const on = (e.entryId ? (t.entry as EntryRef | undefined)?.$entry : (t.record as RecordRef | undefined)?.$record) === (e.entryId ?? e.recordId);
      return workflowId === e.workflowId && on && t.attributeId === e.attributeId && Date.parse(String(t.at)) <= Date.parse(was.at) && same(t.oldValue, was.old) && same(t.newValue, was.new);
    });
    if (!again) { if (told.length) none.delete(e.id); continue; }
    // the last run of it as it's published now, and the move it told of
    const version = (await flow(e.workflowId))?.version, ran = told.filter((r) => r.status === "done" && r.version === version && r.finishedAt && Date.parse(r.finishedAt) <= Date.parse(again.undo.at)).sort((a, b) => Date.parse(String(a.trigger.at)) - Date.parse(String(b.trigger.at))).pop();
    const moves = all.get(key(e))!, first = ran && moves.find((c) => Date.parse(c.at) >= Date.parse(String(ran.trigger.at)) && same(c.old, was.old) && same(c.new, was.new));
    if (!first || Date.parse(again.own.at) - Date.parse(first.at) > 2 * MIN) continue;
    // (anything else about it changed since, its value say, and that's news)
    const since = await run<{ id: number }[]>(d.admin.from("crm_changes").select("id").eq("record_id", e.recordId!).neq("source", "workflow").gt("id", first.id).order("id").limit(100)) ?? [];
    if (since.every((c) => moves.some((m) => m.id === c.id))) none.add(e.id);
  }
  return none;
}

/** Turn what's happened into runs, until there's nothing left or the time's up. */
export async function pumpEvents(d: Deps, ws: Id | null, models: Models, deadline: Date): Promise<number> {
  const stale = new Date(d.now().getTime() - 5 * MIN).toISOString();
  const free = `claimed_at.is.null,claimed_at.lt.${stale}`;
  const flows = new Map<Id, Promise<WorkflowRow | null>>();
  const flow = (id: Id) => { let w = flows.get(id); if (!w) flows.set(id, w = workflowById(d, id)); return w; };
  const fifths = new Set<Id>();          // runs that have said they were stopped
  let started = 0;
  while (d.now() < deadline) {
    const found = await dueInTurn<{ id: number; workspace_id: Id }>(ws, [(only) => only(everybodys(d, "crm_events").select("id,workspace_id").or(free)).order("id")]);
    let taken = 0;
    // a workspace's few side by side, so they share one look at its records. Who's first is chance: with more than one minute's work about, it's a
    // different workspace each time
    const lines = new Map<Id, typeof found>();
    for (const e of found) lines.set(e.workspace_id, [...lines.get(e.workspace_id) ?? [], e]);
    const few = ws ? LOOK : Math.max(5, Math.min(TURN, Math.floor(LOOK / Math.max(1, lines.size))));
    const turns = [...lines.values()].map((l) => ({ l, at: Math.random() })).sort((a, b) => a.at - b.at).flatMap(({ l }) => l.slice(0, few));
    for (const part of chunks(turns, TURN)) {
      if (d.now() >= deadline) return started;
      const claimed = await many<EventRow>("crm_events", d.admin.from("crm_events").update({ claimed_at: d.now().toISOString() }).in("id", part.map((e) => e.id)).or(free).select("*"));
      taken += claimed.length;
      const over: number[] = [], views = new Map<string, LiveCtx>();         // one look at the records for the whole part
      const wrong = async (e: EventRow, err: unknown) => {
        d.warn("workflow event", err instanceof CrmFail ? err.code : err instanceof Error ? err.name : undefined);
        if (e.attempts >= 2) over.push(e.id);
        else await run(d.admin.from("crm_events").update({ attempts: e.attempts + 1 }).eq("id", e.id));
      };
      // the records they're about, all in one go. (One that can't be fetched says so in its own turn, below.)
      try {
        const need = new Map<LiveCtx, Id[]>();
        for (const e of claimed) { const w = e.recordId ? await flow(e.workflowId) : null, c = w?.enabled ? await viewOf(d, w, models, views) : null; if (c) need.set(c, [...need.get(c) ?? [], e.recordId!]); }
        await Promise.all([...need].map(([c, ids]) => c.loadRecords(ids)));
      } catch { /* see above */ }
      const nothing = await cameToNothing(d, claimed, flow).catch(() => new Set<number>());          // (can't tell: they start, as they would have)
      const ready: (Start & { w: WorkflowRow; e: EventRow })[] = [];
      await inParts(claimed.sort((a, b) => a.id - b.id), 1, async ([e]) => {
        try {
          const w = await flow(e.workflowId), q = w?.enabled && w.published && !nothing.has(e.id) ? await fromEvent(d, w, e, models, views, fifths) : null;
          if (q) ready.push({ ...q, w: w!, e }); else over.push(e.id);
        } catch (err) { await wrong(e, err); }
      }, 5);
      // all together; one by one when that doesn't work, so that one that can't be kept doesn't take the rest with it
      const each = ready.sort((a, b) => a.e.id - b.e.id).map(({ e, ...q }) => ({ e, q }));
      try { started += await startAll(d, each.map((x) => x.q)); over.push(...each.map((x) => x.e.id)); }
      catch { for (const { e, q } of each) try { started += await startAll(d, [q]); over.push(e.id); } catch (err) { await wrong(e, err); } }
      // (cut off before this, they're gone through again, and a run's id keeps each from starting twice)
      if (over.length) await run(d.admin.from("crm_events").delete().in("id", over));
    }
    if (!taken) break;
  }
  return started;
}
/** What a workflow's publisher sees, shared by all of theirs in this part; null when they've left. */
async function viewOf(d: Deps, w: WorkflowRow, models: Models, views: Map<string, LiveCtx>): Promise<LiveCtx | null> {
  const model = await models(w.workspaceId), by = await publisherOf(d, model, w);
  if (!by) { w.enabled = false; return null; }
  const key = `${w.workspaceId}:${by}`;
  let ctx = views.get(key);
  if (!ctx) views.set(key, ctx = new LiveCtx(d.admin, model, by, d.now()));
  return ctx;
}
/** The run an event starts, or null when it starts none. */
async function fromEvent(d: Deps, w: WorkflowRow, e: EventRow, models: Models, views: Map<string, LiveCtx>, fifths: Set<Id>): Promise<Start | null> {
  const depth = e.depth + 1;
  if (depth > MAX_DEPTH && (!e.runId || fifths.has(e.runId))) return null;
  // what its publisher can't open doesn't start it: the note's or the call's own words would be kept with the run
  const model = await models(e.workspaceId), ctx = await viewOf(d, w, models, views);
  if (!ctx) return null;
  if ((e.objectId && !ctx.canRead(e.objectId)) || (e.listId && !ctx.canReadList(e.listId))) return null;
  const attr = model.attributes.find((a) => a.id === (e.attributeId ?? (e.type === "entry_updated" ? e.payload.attributes?.[0] : null)));
  const got = await ctx.read((c) => {
    const record = e.recordId ? c.record(e.recordId) : undefined, entry = e.entryId ? c.entry?.(e.entryId) : undefined;
    return { record, entry, old: words(attr, e.payload.old, c), new: words(attr, e.payload.new, c) };
  });
  // an activity's own kind: its name, and its values with the words of a choice in place of its ID
  const kind = isId(e.payload.kindId) ? await one<ActivityKind>("crm_activity_kinds", d.admin.from("crm_activity_kinds").select("*").eq("workspace_id", e.workspaceId).eq("id", e.payload.kindId).maybeSingle()) : null;
  const values = Object.fromEntries((kind?.attributes ?? []).flatMap((a) => { const v = e.payload.values?.[a.id]; return v === null || v === undefined ? [] : [[a.id, a.type === "select" ? a.options?.find((x) => x.id === v)?.title ?? v : v]]; }));
  if (e.recordId && !got.record) return null;                       // deleted before we got here
  if (e.entryId && !got.entry) return null;
  const p = e.payload;
  const trigger: Record<string, unknown> = {
    type: e.type, at: e.createdAt, actor: actorOf(model, e.actor),
    ...(got.record ? { record: recordRef(got.record) } : {}), ...(got.entry ? { entry: entryRef(got.entry, got.record?.name) } : {}),
    ...("old" in p || "new" in p ? { old: got.old, new: got.new, oldValue: p.old ?? null, newValue: p.new ?? null, ...(attr ? { attributeId: attr.id } : {}) } : {}),
    ...(e.type === "activity_logged" ? { kind: kind?.name ?? (p.kind === "meeting" ? "Meeting" : "Activity"), activity: { kindId: p.kindId ?? null, values } } : {}),
    ...(p.title !== undefined ? { title: p.title } : {}), ...(p.text !== undefined ? { text: clip(p.text ?? "", 20_000) } : {}),
    ...(p.outcome !== undefined ? { outcome: p.outcome } : {}), ...(p.due !== undefined ? { due: p.due } : {}),
  };
  if (!(await triggerMatches(w.published!, trigger, (fn) => ctx.read(fn)))) return null;
  if (depth > MAX_DEPTH) { fifths.add(e.runId!); await stopHere(d, model, e.runId!, w); return null; }
  return { id: await stableId("workflow-event", w.id, String(e.id)), trigger, depth };
}
/** A run that was the fifth in a row would have started another workflow. It doesn't, so that they can't set each other off for ever; and that's
 *  said, on the run and to whoever published it. */
async function stopHere(d: Deps, model: Model, id: Id, next: WorkflowRow): Promise<void> {
  const r = await one<RunRow>("crm_workflow_runs", d.admin.from("crm_workflow_runs").select("*").eq("id", id).is("note", null).maybeSingle()), w = r ? await workflowById(d, r.workflowId) : null;
  if (!r || !w) return;
  // (its name is only for those it's shared with, and a run may be read by others)
  const note = fifthNote(w.id === next.id ? null : (next.access?.workspace ?? 2) >= 1 ? `"${next.name}"` : "another workflow");
  if (!(await run<unknown[]>(d.admin.from("crm_workflow_runs").update({ note }).eq("id", id).is("note", null).select("id")))?.length) return;
  const by = onTeam(model, r.state?.by) ? r.state.by! : await publisherOf(d, model, w);
  if (by) await alarm(d, w, id, by, "workflow-fifth", `"${w.name}" stopped after ${MAX_DEPTH} in a row`, note);
}

/** Schedules whose time has come. A time missed by more than a quarter of an hour is left. */
export async function pumpSchedules(d: Deps, ws: Id | null, models: Models, deadline: Date): Promise<number> {
  const PAGE = 500, now = d.now();
  let started = 0;
  for (let last: Id | null = null; d.now() < deadline;) {
    let q = within(d, ws, "crm_workflows", "id,workspace_id,updated_at,published->trigger->config").eq("enabled", true).eq("published->trigger->>type", "schedule").order("id").limit(PAGE);
    if (last) q = q.gt("id", last);
    const page: { id: Id; workspace_id: Id; updated_at: string; config: Schedule | null }[] = await run(q) ?? [];
    const due: { run: Id; flow: Id; at: string }[] = [];
    for (const w of page) {
      const c = (w.config ?? {}) as Schedule, back = c.every === "hour" ? 55 * MIN : 3 * HOUR;          // late is better than not at all, when the clock has been away; never so far back that it comes round twice
      const at = nextRun(c, c.timezone ?? ZONE, new Date(Math.max(now.getTime() - back, Date.parse(w.updated_at) - MIN)));
      if (at && at <= now) due.push({ run: await stableId("workflow-schedule", w.id, at.toISOString()), flow: w.id, at: at.toISOString() });
    }
    // most of what's due was started a minute ago: that's asked first, and only what's new is fetched whole
    const isNew: typeof due = [];
    for (const part of chunks(due, 100)) {
      const had = new Set((await run<{ id: Id }[]>(d.admin.from("crm_workflow_runs").select("id").in("id", part.map((x) => x.run))) ?? []).map((x) => x.id));
      isNew.push(...part.filter((x) => !had.has(x.run)));
    }
    for (const fresh of chunks(isNew, 25)) {
      if (d.now() >= deadline) return started;
      const flows = new Map((await many<WorkflowRow>("crm_workflows", d.admin.from("crm_workflows").select("*").eq("enabled", true).in("id", fresh.map((x) => x.flow)))).map((w) => [w.id, w]));
      // those whose publisher has gone are switched off instead. (All asked at once; loading each workspace would be ten times the work.)
      const publishers = unique([...flows.values()].flatMap((w) => w.publishedBy ?? [])), here = new Set((await run<{ workspace_id: Id; user_id: Id; role: string }[]>(d.admin.from("workspace_members").select("workspace_id,user_id,role").eq("status", "active").in("user_id", publishers)) ?? []).filter((m) => m.role !== "guest").map((m) => `${m.workspace_id}:${m.user_id}`));
      for (const w of flows.values()) if (!here.has(`${w.workspaceId}:${w.publishedBy}`) && !(await publisherOf(d, await models(w.workspaceId), w))) flows.delete(w.id);
      started += await startAll(d, fresh.flatMap(({ run: id, flow, at }) => { const w = flows.get(flow); return w?.published?.trigger.type === "schedule" ? [{ w, id, trigger: { type: "schedule", at, scheduledFor: at }, depth: 1 }] : []; }));
    }
    if (page.length < PAGE) break;
    last = page[page.length - 1].id;
  }
  return started;
}

/** Someone presses Run: on records, on list entries, or on nothing. */
export async function runByHand(d: Deps, c: Caller, id: unknown, on: { recordIds?: unknown; entryIds?: unknown; answers?: unknown }): Promise<{ started: number }> {
  const w = await callersFlow(d, c, id, 1);
  if (!w.published) throw invalid("Publish this workflow first.");
  if (!w.enabled) throw invalid("This workflow is paused. Switch it on first.");
  if (!(await publisherOf(d, c.model, w))) throw invalid(GONE);
  const type = w.published.trigger.type, config = w.published.trigger.config as { objectId?: Id; listId?: Id };
  const questions = questionsOf(w.published), said = checkAnswers(questions, on.answers, c.model.members.filter((m) => m.role !== "guest"));
  if (!said.ok) throw invalid(said.error);
  const base = { type, at: d.now().toISOString(), actor: actorOf(c.model, c.userId), ...(questions.length ? { answers: said.answers } : {}) };
  const triggers: Record<string, unknown>[] = [];
  // a workflow writes as Kanbo, so running it on a record takes the right to change that record
  const mayRun = (records: CrmRecord[]) => { if (records.some((r) => levelOn(c, r.objectId) < 2)) throw new CrmFail("CRM_FORBIDDEN", "You can see these records but not change them, so you can't run a workflow on them."); };
  const entryIds = unique((Array.isArray(on.entryIds) ? on.entryIds : []).filter(isId)), recordIds = unique((Array.isArray(on.recordIds) ? on.recordIds : []).filter(isId));
  if (entryIds.length + recordIds.length > RUN_MAX) throw new CrmFail("CRM_LIMIT", `Run it on up to ${RUN_MAX} at a time.`);
  if (entryIds.length) {
    const entries = (await Promise.all(chunks(entryIds, 100).map((p) => many<CrmEntry>("crm_entries", c.db.from("crm_entries").select("*").eq("workspace_id", c.model.workspaceId).in("id", p))))).flat();
    if (config.listId && entries.some((e) => e.listId !== config.listId)) throw invalid("This workflow is for another list.");
    // as for records, below: it takes the right to change both the list and what's in it
    for (const id of unique(entries.map((e) => e.listId))) if (levelOf(c.model, c.userId, c.model.lists.find((l) => l.id === id)?.access) < 2) throw new CrmFail("CRM_FORBIDDEN", "You can see this list but not change it, so you can't run a workflow on it.");
    const records = new Map((await callerRecords(c, entries.map((e) => e.recordId), RUN_MAX)).map((r) => [r.id, r]));
    mayRun([...records.values()]);
    for (const e of entries) { const r = records.get(e.recordId); if (r) triggers.push({ ...base, record: recordRef(r), entry: entryRef(e, r.name) }); }
  } else if (recordIds.length) {
    const records = await callerRecords(c, recordIds, RUN_MAX);
    if (config.objectId && records.some((r) => r.objectId !== config.objectId)) throw invalid("This workflow is for another kind of record.");
    mayRun(records);
    for (const r of records) triggers.push({ ...base, record: recordRef(r) });
  } else if (["manual", "schedule", "webhook"].includes(type)) triggers.push(base);
  else throw invalid("Choose what to run it on.");
  if (!triggers.length) throw notFound("Those records aren't there any more.");
  let started = 0;
  for (const part of chunks(triggers, 25)) started += await startAll(d, part.map((trigger) => ({ w, id: crypto.randomUUID(), trigger, depth: 1 })));
  return { started };
}
const runById = async (d: Deps, c: Caller, id: unknown): Promise<RunRow> => {
  const r = isId(id) ? await one<RunRow>("crm_workflow_runs", d.admin.from("crm_workflow_runs").select("*").eq("id", id).maybeSingle()) : null;
  if (!r || r.workspaceId !== c.model.workspaceId) throw notFound("That run isn't there any more.");
  return r;
};
/** what a run is while it hasn't ended, and what stopping it writes: one being worked on sees it at its next save, and does no more */
const GOING = ["queued", "running", "waiting"], stopped = (d: Deps) => ({ status: "cancelled", finished_at: d.now().toISOString(), resume_at: null, waiting_for: null });
export async function cancelRun(d: Deps, c: Caller, id: unknown): Promise<void> {
  const r = await runById(d, c, id);
  await callersFlow(d, c, r.workflowId, 2);
  const [off] = await many<RunRow>("crm_workflow_runs", d.admin.from("crm_workflow_runs").update(stopped(d)).eq("id", r.id).in("status", GOING).select("*"));
  if (off && r.waitingFor) await closeQuestion(d, r.id, "cancelled");
}
/** Every run of a workflow that's still going, stopped at once, however many. With `count`, it only says how many there are. */
export async function cancelRuns(d: Deps, c: Caller, q: { id?: unknown; count?: unknown }): Promise<{ runs: number }> {
  const w = await callersFlow(d, c, q.id, 2), runs = () => d.admin.from("crm_workflow_runs");
  const howMany = async (x: PromiseLike<{ data: null; error: { message?: string } | null; count?: number | null }>) => { let n = 0; await run(x.then((r) => { n = r.count ?? 0; return r; })); return n; };
  if (q.count === true) return { runs: await howMany(runs().select("id", { count: "exact", head: true }).eq("workflow_id", w.id).in("status", GOING)) };
  const asking = await run<{ id: Id }[]>(runs().select("id").eq("workflow_id", w.id).eq("status", "waiting").not("waiting_for", "is", null).limit(1000)) ?? [];
  const n = await howMany(runs().update(stopped(d), { count: "exact" }).eq("workflow_id", w.id).in("status", GOING));
  await inParts(asking, 1, async ([r]) => { await closeQuestion(d, r.id, "cancelled"); });
  return { runs: n };
}
const RETRY_DAYS = 7;
/** Carry on from the step that failed: a new run, on the version the old one had, with what its finished steps found. It works for whoever publishes the workflow now. */
export async function retryRun(d: Deps, c: Caller, id: unknown): Promise<WorkflowRun> {
  const r = await runById(d, c, id), w = await callersFlow(d, c, r.workflowId, 2);
  // (what a run found is only for who may read it)
  if (!(await run<unknown[]>(c.db.from("crm_workflow_runs").select("id").eq("id", r.id).limit(1)))?.length) throw notFound("That run isn't there any more.");
  if (r.status !== "failed") throw invalid("Only a run that failed can be tried again.");
  if (Date.parse(r.finishedAt ?? r.startedAt) < d.now().getTime() - RETRY_DAYS * 24 * 60 * MIN) throw invalid("This run failed more than 7 days ago, so it can't be carried on. Start a new one.");
  if (r.trigger.body === "This was too long to keep.") throw invalid("What started this run was too long to keep, so it can't be carried on.");
  if (!w.enabled) throw invalid("This workflow is paused. Switch it on first.");
  const by = await publisherOf(d, c.model, w), graph = r.state?.graph;
  if (!by) throw invalid(GONE);
  if (!graph) throw invalid("This run can't be carried on. Start a new one.");
  const steps = [...(r.steps ?? [])], last = steps[steps.length - 1];
  if (last && !last.ok && !graph.blocks[last.blockId]?.continueOnError) steps.pop();
  const again: CrmFail = invalid("This run has been tried again already.");
  const { data, error } = await d.admin.from("crm_workflow_runs").insert({
    id: crypto.randomUUID(), workspace_id: r.workspaceId, workflow_id: r.workflowId, version: r.version, status: "queued", trigger: r.trigger, steps, started_at: d.now().toISOString(), depth: r.depth, retry_of: r.id,
    state: { graph, by } satisfies RunState,
  }).select("*");
  if (error?.code === "23505") throw again;
  return plainRun((await many<RunRow>("crm_workflow_runs", Promise.resolve({ data, error })))[0]);
}
/** Someone picks an answer to a question a run is waiting on. The first answer counts. */
export async function answerRun(d: Deps, c: Caller, q: { runId?: unknown; blockId?: unknown; choice?: unknown }): Promise<void> {
  const r = await runById(d, c, q.runId);
  // (whoever was asked may not be able to open the workflow itself; anyone else learns nothing)
  if (!r.waitingFor?.askedIds.includes(c.userId)) {
    const asked = await run<unknown[]>(d.admin.from("crm_notices").select("id").eq("workspace_id", r.workspaceId).eq("user_id", c.userId).eq("action->>kind", "approval").eq("action->>runId", r.id).limit(1));
    throw asked?.length ? invalid("This has already been answered, or it isn't waiting any more.") : notFound("That question isn't there any more.");
  }
  const next = answered(r, String(q.blockId ?? ""), String(q.choice ?? ""), { id: c.userId, name: c.member.name }, d.now());
  if ("why" in next) throw invalid(next.why);
  const won = await run<unknown[]>(d.admin.from("crm_workflow_runs").update({ steps: next.steps, waiting_for: null, resume_at: next.resumeAt }).eq("id", r.id).eq("status", "waiting").eq("waiting_for->>until", r.waitingFor.until ?? "").select("id"));
  if (!won?.length) throw invalid("This has already been answered, or it isn't waiting any more.");
  await closeQuestion(d, r.id, { by: c.userId, choice: String(q.choice) });
}
/** A run's question has its answer, or nobody can answer it any more: its notices stop offering the choices, and tell everyone who was asked who chose
 *  what, or that nobody did in time, or that the run was stopped. */
async function closeQuestion(d: Deps, runId: Id, how: { by: Id; choice: string } | "expired" | "cancelled"): Promise<void> {
  const rows = await run<{ id: Id; action: Record<string, unknown> }[]>(d.admin.from("crm_notices").select("id,action").eq("action->>kind", "approval").eq("action->>runId", runId).eq("action->>state", "open").limit(50)) ?? [];
  for (const n of rows) await run(d.admin.from("crm_notices").update({ action: { ...n.action, ...(typeof how === "string" ? { state: how } : { ...how, state: "answered" }) } }).eq("id", n.id));
}

// ---------- webhooks ----------
const hookSecret = async (d: Pick<Deps, "env">, workflowId: Id, at: string) => base64Url(await sign(d.env.signingKey, "hook", `${workflowId}:${Date.parse(at)}`));
/** The address a workflow listens on. Only a hash of its secret is stored; the secret itself is worked out again from the signing key. */
export async function webhookUrl(d: Deps, c: Caller, id: unknown, rotate: boolean): Promise<string> {
  const w = await callersFlow(d, c, id, 2);
  const address = (secret: string) => `${d.env.functionUrl}/hook/${secret}`;
  if (rotate && w.createdBy !== c.userId && !isAdminOf(c.model, c.userId)) throw new CrmFail("CRM_FORBIDDEN", "Only an admin or whoever made this workflow can change its address.");
  const row = await run<{ secret: string; created_at: string } | null>(d.admin.from("crm_hooks").select("secret,created_at").eq("workflow_id", w.id).maybeSingle());
  if (row && !rotate) {
    const secret = await hookSecret(d, w.id, row.created_at);
    if (await sha256Hex(secret) === row.secret) return address(secret);          // else the signing key changed: a new address
  }
  const at = d.now().toISOString(), secret = await hookSecret(d, w.id, at);
  await run(d.admin.from("crm_hooks").upsert({ workflow_id: w.id, workspace_id: w.workspaceId, secret: await sha256Hex(secret), created_at: at }, { onConflict: "workflow_id" }));
  return address(secret);
}
export const HOOK_BYTES = 256_000, HOOKS_A_DAY = 5_000;
/** Data arriving at a webhook address. */
export async function receiveHook(d: Deps, secret: string, q: { body: string; type: string; query: Record<string, string> }): Promise<{ status: number; message: string; workspaceId?: Id; /** seconds until there's room again */ retryAfter?: number }> {
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(secret)) return { status: 404, message: "There's no webhook at this address." };
  const row = await run<{ workflow_id: Id } | null>(d.admin.from("crm_hooks").select("workflow_id").eq("secret", await sha256Hex(secret)).maybeSingle());
  const w = row ? await workflowById(d, row.workflow_id) : null;
  if (!w) return { status: 404, message: "There's no webhook at this address." };
  const lim = await hit(d.admin as never, `crm-hook:${w.id}`, { windowSec: 60, max: 60, now: d.now().getTime() });
  if (!lim.allowed) return { status: 429, message: "Too many requests. This address takes 60 a minute.", retryAfter: lim.retryAfter };
  // (a team whose CRM is closed: nothing runs and nothing of it is kept, and whoever sends it is told)
  if (!(await isOpen(d, w.workspaceId))) return { status: 409, message: "This workflow isn't switched on." };
  const live = w.enabled && w.published?.trigger.type === "webhook";
  if (!live && w.draft?.trigger?.type !== "webhook") return { status: 409, message: "This workflow isn't switched on." };
  if (live && !(await publisherOf(d, await loadModel(d.admin, w.workspaceId), w))) return { status: 409, message: "This workflow isn't switched on." };
  const today = await hit(d.admin as never, `crm-hook-day:${w.id}`, { windowSec: 86_400, max: HOOKS_A_DAY, now: d.now().getTime() });
  if (!today.allowed) return { status: 429, message: `Too many requests. This address takes ${HOOKS_A_DAY.toLocaleString("en-GB")} a day.`, retryAfter: today.retryAfter };
  // none of it may pass for a link to a record: a form's fields and the address's own go through the same reader as JSON
  let body: unknown = null;
  if (/form-urlencoded/i.test(q.type)) body = readJson(JSON.stringify(Object.fromEntries(new URLSearchParams(q.body))));
  else if (q.body.trim()) { try { body = readJson(q.body); } catch { return { status: 400, message: "Send the data as JSON." }; } }
  const trigger = { type: "webhook", at: d.now().toISOString(), body, query: readJson(JSON.stringify(q.query)) };
  if (!live) {
    // still being built, or switched off: kept to set the steps up with (the last few), and nothing runs
    const at = d.now().toISOString(), runs = () => d.admin.from("crm_workflow_runs");
    await run(runs().insert({ id: crypto.randomUUID(), workspace_id: w.workspaceId, workflow_id: w.id, version: w.version, status: "stopped", trigger: { ...trigger, sample: true }, steps: [], started_at: at, finished_at: at, state: {}, depth: 1 }));
    const old = await run<{ id: Id }[]>(runs().select("id").eq("workflow_id", w.id).eq("trigger->>sample", "true").order("started_at", { ascending: false }).range(5, 60)) ?? [];
    if (old.length) await run(runs().delete().in("id", old.map((x) => x.id)));
    return { status: 202, message: "Received, to set the workflow up with. It isn't switched on, so nothing ran." };
  }
  await start(d, w, { id: crypto.randomUUID(), trigger, depth: 1 });
  return { status: 202, message: "Received.", workspaceId: w.workspaceId };
}

// ---------- running ----------
/** Carry out the runs that are due, until there are none or the time's up. */
export async function pumpRuns(d: Deps, ws: Id | null, models: Models, deadline: Date): Promise<number> {
  const runs = () => everybodys(d, "crm_workflow_runs").select("id,status,workspace_id");
  let ran = 0;
  const flows = new Map<Id, Promise<WorkflowRow | null>>(), flow = (id: Id) => { let w = flows.get(id); if (!w) flows.set(id, w = workflowById(d, id)); return w; };
  while (d.now() < deadline) {
    const now = d.now().toISOString(), stale = new Date(d.now().getTime() - CLAIM_MS).toISOString(), left = `claimed_at.is.null,claimed_at.lt.${stale}`;
    const due = await dueInTurn<{ id: Id; status: string; workspace_id: Id }>(ws, [
      (only) => only(runs().eq("status", "waiting").lte("resume_at", now)).order("resume_at"),
      (only) => only(runs().eq("status", "running").or(left)).order("started_at"),       // Kanbo stopped in the middle of these
      (only) => only(runs().eq("status", "queued")).order("started_at"),
    ]);
    let taken = 0;
    const worker = async () => {
      for (let r = due.shift(); r; r = due.shift()) {
        if (d.now() >= deadline) return;
        let q = d.admin.from("crm_workflow_runs").update({ status: "running", claimed_at: d.now().toISOString() }).eq("id", r.id).eq("status", r.status);
        if (r.status === "running") q = q.or(left);
        const [mine] = await many<RunRow>("crm_workflow_runs", q.select("*"));
        if (!mine) continue;
        taken++;
        try { await runOne(d, await models(mine.workspaceId), mine, deadline, r.status === "running", await flow(mine.workflowId)); ran++; }
        catch (e) { d.warn("workflow run", nameOf(e)); }       // it stays claimed, and is picked up again
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (!taken) break;
  }
  return ran;
}
const MAX_CUTS = 3, HOLD_MS = 5 * MIN, MAX_HOLDS = 5;
/** Looking through 50,000 records takes about a third of the work one request may do. So they're looked through one at a time, and a run whose
 *  turn comes when this request has done its share waits for the next one. */
const looking = new WeakMap<Deps, Promise<unknown>>();
async function inTurn<T>(d: Deps, look: () => Promise<T>): Promise<T> {
  const mine = (looking.get(d) ?? Promise.resolve()).then(() => { if (d.spent?.()) throw new WorkflowError("Kanbo is busy.", true, "share"); return look(); });
  looking.set(d, mine.catch(() => {}));
  return await mine;
}
const AI_BLOCKS = new Set<BlockType>(["ai_prompt", "ai_classify", "ai_summarize", "web_research"]);
const runLink = (w: Pick<Workflow, "id">, id: Id) => `/crm/workflows/${w.id}/runs?run=${id}`;
/** Something's wrong with a workflow: tell whoever published it, once an hour for each, so that a broken one doesn't fill anyone's notifications. */
async function alarm(d: Deps, w: WorkflowRow, id: Id, by: Id, what: string, title: string, body: string): Promise<void> {
  if (w.alertOnFailure === false || !(await hit(d.admin as never, `crm-workflow-failed:${w.id}`, { windowSec: 3600, max: 1, now: d.now().getTime() })).allowed) return;
  await notice(d.admin, w.workspaceId, [{ id: await stableId(what, id), userId: by, kind: "workflow", title, body, link: runLink(w, id) }]);
}
export async function runOne(d: Deps, model: Model, r: RunRow, deadline: Date, cutOff: boolean, w: WorkflowRow | null): Promise<WorkflowRun> {
  const graph = r.state?.graph ?? w?.published;
  const state: RunState = { ...r.state };
  let changed = false;
  const save = async (x: WorkflowRun, size = 0): Promise<boolean> => {
    d.spend?.(Math.floor(size / 25_000));
    const got = await run<unknown[]>(d.admin.from("crm_workflow_runs").update({
      status: x.status, steps: x.steps, resume_at: x.resumeAt, finished_at: x.finishedAt, error: x.error, waiting_for: x.waitingFor ?? null, claimed_at: x.status === "running" ? d.now().toISOString() : null, ...(changed ? { state } : {}),
    }).eq("id", x.id).eq("status", "running").select("id")) ?? [];
    changed = false;
    return got.length > 0;
  };
  const end = async (status: "stopped" | "failed", error: string): Promise<WorkflowRun> => {
    const x: WorkflowRun = { ...r, steps: r.steps ?? [], status, error, resumeAt: null, waitingFor: null, finishedAt: d.now().toISOString() };
    await save(x);
    if (r.waitingFor) await closeQuestion(d, r.id, "cancelled");
    return x;
  };
  if (!w || !graph) return await end("failed", "This workflow isn't there any more.");
  // whoever published it when it started; if they've left, whoever has published it since
  const by = onTeam(model, state.by) ? state.by : await publisherOf(d, model, w);
  if (!by) return await end("stopped", GONE);
  const tell = async (id: Id, title: string, body: string) => await notice(d.admin, w.workspaceId, [{ id, userId: by, kind: "workflow", title, body, link: runLink(w, r.id) }]);
  const failed = async (error: string | null) => await alarm(d, w, r.id, by, "workflow-failed", `"${w.name}" didn't finish`, error ?? "A step didn't work.");
  if (cutOff) {
    state.cuts = (state.cuts ?? 0) + 1; changed = true;
    if (state.cuts > MAX_CUTS) { const x = await end("failed", "Kanbo was cut off in the middle of this run several times, so it stopped. Try fewer records at once, or a shorter loop."); await failed(x.error); return x; }
    await run(d.admin.from("crm_workflow_runs").update({ state }).eq("id", r.id));
    changed = false;
  }
  const hands = performer(d, model, { by, depth: r.depth, run: r.id });
  const hold = async (b: WorkflowBlock, e: WorkflowError, at: number): Promise<Date | null> => {
    if (e.why === "share") return d.now();
    if (!AI_BLOCKS.has(b.type)) return null;
    if (e.why === "allowance") {
      const today = localDay(d.now(), ZONE);
      await tell(await stableId("workflow-allowance", w.id, today), `"${w.name}" is waiting for tomorrow`, "Today's AI allowance is used up. Its AI steps carry on after midnight.");
      return new Date(wallToUtc(addDays(today, 1), 2, ZONE).getTime() + Math.random() * 20 * MIN);
    }
    const n = state.held?.at === at ? state.held.n : 0;
    if (!e.retry || n >= MAX_HOLDS) return null;
    state.held = { at, n: n + 1 }; changed = true;
    return new Date(d.now().getTime() + HOLD_MS);
  };
  const done = await runGraph(plainRun(r), graph, { now: d.now, read: hands.read, perform: hands.perform, save, hold, wait: d.sleep }, { deadline });
  if (r.waitingFor && !done.waitingFor) await closeQuestion(d, r.id, "expired");          // (an answer takes the question off the run itself)
  if (done.status === "failed") await failed(done.error);
  return done;
}

/** What a web service means by its refusal, for whoever built the workflow. */
const REFUSED: Record<number, string> = {
  400: "it couldn't make sense of what was sent", 401: "the key may be wrong", 403: "the key may not be allowed to do this", 404: "there's nothing at this address", 405: "it doesn't take this method at this address",
  409: "it clashes with something it already has", 410: "there's nothing at this address any more", 413: "that's more than it takes at once", 415: "it doesn't take this kind of body", 422: "it didn't accept what was sent", 429: "it's had too many requests",
};
const asWorkflowError = (e: unknown): never => {
  if (e instanceof WorkflowError) throw e;
  if (e instanceof CrmFail && e.code !== "UNKNOWN") throw new WorkflowError(e.message);
  if (e instanceof AiError) throw new WorkflowError(e.message, e.reason === "unavailable", e.reason === "daily_limit" ? "allowance" : undefined);
  if (e instanceof NetError) throw new WorkflowError(e.message, e.retry);
  throw e;
};

/** Whose turn it is, counted from 1: a different number each time it's asked, however many ask at once. */
async function takeTurn(d: Deps, key: string): Promise<number> {
  const at = d.now().toISOString();
  for (let i = 0; i < 50; i++) {
    const row = await run<{ count: number } | null>(d.admin.from("rate_limits").select("count").eq("key", key).maybeSingle());
    if (!row) await run(d.admin.from("rate_limits").upsert({ key, count: 0, last_at: at }, { onConflict: "key", ignoreDuplicates: true }));
    const n = row?.count ?? 0;
    // only one of those that read the same number can move it on
    if ((await run<unknown[]>(d.admin.from("rate_limits").update({ count: n + 1, last_at: at }).eq("key", key).eq("count", n).select("key")))?.length) return n + 1;
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 20));
  }
  throw new WorkflowError("Too many runs took a turn at once. Run it again.");
}

/** What a workflow's blocks do, for one run. `by`: whoever published it. It reads what they can open, changes what they can change, uses their
 *  AI allowance and their mailbox, and makes tasks in their name. */
export function performer(d: Deps, model: Model, who: { by: Id; depth: number; run?: Id }) {
  const ws = model.workspaceId;
  let ctx = new LiveCtx(d.admin, model, who.by, d.now());
  const w = asKanbo(d, ws, null, who.depth, who.run);
  const read = <T>(fn: (c: TokenCtx) => T): Promise<T> => { ctx.now = d.now(); return ctx.read(fn); };
  /** one step counts once against the day, however many goes it takes */
  let paid: string | null = null;
  const aiOnce = (key: string) => { const ai = aiFor(d, who.by, 100_000); return { ...ai, about: aboutTeam(model), async spend() { if (paid !== key && !(await ai.spend())) return false; paid = key; return true; } }; };

  /** not while whoever published it came by themselves and isn't approved yet (0068) */
  const mayReach = async (what: Closed) => { const closed = await closedFor(d.admin, who.by, what); if (closed) throw new WorkflowError(closed); };

  const recordOf = async (v: unknown, what = "There's no record here."): Promise<CrmRecord> => {
    const ref = v as RecordRef | EntryRef | null;
    const r = ref ? await read((c) => c.record(ref.$record)) : undefined;
    if (!r) throw new WorkflowError(ref ? "That record isn't there any more." : what);
    return r;
  };
  /** a record it's about to change, or write on */
  const editable = async (v: unknown): Promise<CrmRecord> => { const r = await recordOf(v); objectOf(r.objectId, 2); return r; };
  const maybeRecord = async (v: unknown): Promise<CrmRecord | null> => (v ? (await read((c) => c.record((v as RecordRef).$record))) ?? null : null);
  const facts = async (v: unknown) => { const r = await maybeRecord(v); return r ? await recordFacts(d.admin, ctx, r, { shared: true, entryId: isEntryRef(v) && await read((c) => !!c.entry?.(v.$entry)) ? v.$entry : null }) : null; };
  // the publisher's own access, now: 1 to read, 2 to change
  const cannot = (what: string, need: number) => new WorkflowError(`Whoever published this can't ${need > 1 ? "change" : "see"} ${what}. Ask someone who can to publish it.`);
  const objectOf = (id: unknown, need: 1 | 2) => {
    const o = model.objects.find((x) => x.id === id);
    if (!o) throw new WorkflowError("That kind of record isn't there any more.");
    if (levelOf(model, who.by, o.access) < need) throw cannot(levelOf(model, who.by, o.access) ? o.plural : "that kind of record", need);
    return o;
  };
  const listOf = (id: unknown, need: 1 | 2) => {
    const l = model.lists.find((x) => x.id === id && !x.archived);
    if (!l) throw new WorkflowError("That list isn't there any more.");
    if (levelOf(model, who.by, l.access) < need || !ctx.canRead(l.objectId)) throw cannot(ctx.canReadList(l.id) ? l.name : "that list", need);
    return l;
  };
  const sequenceOf = async (id: unknown) => {
    const s = isId(id) ? await sequenceById(d, id) : null;
    if (!s || s.workspaceId !== ws) throw new WorkflowError("That sequence isn't there any more.");
    if (levelOf(model, who.by, s.access) < 2) throw cannot("that sequence", 2);
    return s;
  };
  const mailboxOf = async (id: unknown) => {
    const box = isId(id) ? await mailboxById(d.admin, id) : null;
    if (!box || box.workspaceId !== ws || !box.enabled || !box.mailAccountId) throw new WorkflowError("The mailbox this sends from isn't connected any more.");
    if (box.userId !== who.by) throw new WorkflowError("This sends from someone else's mailbox. Its owner has to publish the workflow, or choose your own.");
    return box;
  };
  const team = (ids: unknown) => (Array.isArray(ids) ? ids : []).flatMap((id) => model.members.filter((m) => m.id === id && m.role !== "guest"));
  const limit = (n: unknown) => Math.max(1, Math.min(RUN_MAX, Math.floor(Number(n ?? 25)) || 25));
  /** the entries a "record or entry" setting means in a list */
  const entriesFor = async (listId: Id, v: unknown): Promise<CrmEntry[]> => {
    const ref = v as RecordRef | EntryRef | null;
    if (!ref) throw new WorkflowError("There's no record here.");
    if (isEntryRef(ref)) { const e = await read((c) => c.entry?.(ref.$entry)); if (e?.listId === listId) return [e]; }
    return await many<CrmEntry>("crm_entries", d.admin.from("crm_entries").select("*").eq("workspace_id", ws).eq("list_id", listId).eq("record_id", ref.$record).order("created_at", { ascending: false }));
  };
  /** the rows of one page that fit. (What it looks at goes with the page: 50,000 records at once are more than there's room for.) */
  const fitting = async (rows: Row[], filter: unknown): Promise<Row[]> => {
    const seen = new LiveCtx(d.admin, model, who.by, d.now());
    for (const r of rows) { seen.put(r.record); if (r.entry) seen.putEntries(r.entry); }
    return await seen.read((c) => filterRows(rows, filter as FilterGroup | null, c));
  };

  /** a task whoever published this can see and change: asked in their own name, which changes nothing */
  const theirTask = async (id: unknown): Promise<string> => {
    const t = String(id ?? "").trim();
    if (!isId(t)) throw new WorkflowError("There's no task here.");
    await asKanbo(d, ws, who.by).saveTask({ id: t });
    return t;
  };

  const act = async (b: WorkflowBlock, c: Record<string, unknown>, meta: PerformMeta): Promise<Record<string, unknown>> => {
    switch (b.type) {
      // ---- records ----
      case "create_record": {
        const { saved } = await w.saveRecords(objectOf(c.objectId, 2).id, [{ id: await stableId("workflow-record", meta.key), create: true, values: (c.values ?? {}) as Values }], "workflow");
        if (!saved[0]) throw new WorkflowError("The record wasn't created.");
        return { record: recordRef(saved[0]) };
      }
      case "update_record": {
        const r = await editable(c.record);
        const values = { ...(c.values as Values) };
        if (!Object.keys(values).length) return { record: recordRef(r) };          // nothing was found to put in it
        for (const id of Object.keys(values)) {
          const attr = model.attributes.find((a) => a.id === id);
          if (!attr?.multi || c.mode === "replace" || !c.mode) continue;
          const had = asList(r.values[id]), given = asList(values[id]);
          const next = c.mode === "add" ? unique([...had, ...given]) : had.filter((x) => !given.includes(x));
          values[id] = next.length ? next : null;
        }
        const { saved } = await w.saveRecords(r.objectId, [{ id: r.id, values }], "workflow");
        return { record: recordRef(saved[0] ?? r) };
      }
      case "upsert_record": {
        const values = c.values as Values, match = String(c.matchId);
        const key = asList(values[match])[0] ?? (values[match] as string | number | null | undefined);
        if (isEmpty(key)) throw new WorkflowError("There's no value to match on.");
        const [got] = await w.upsertRecords(objectOf(c.objectId, 2).id, match, "both", [{ values, matchValue: String(key) }], "workflow");
        if (!got?.id) throw new WorkflowError(got?.error ?? "The record wasn't saved.");
        ctx.drop(got.id);
        return { record: recordRef(await recordOf({ $record: got.id })), created: got.outcome === "created" };
      }
      case "find_records": {
        const { id } = objectOf(c.objectId, 1), most = limit(c.limit), refs: RecordRef[] = [];
        let total = 0;
        await inTurn(d, () => eachPage<CrmRecord>("crm_records", () => d.admin.from("crm_records").select("*").eq("workspace_id", ws).eq("object_id", id).order("created_at", { ascending: false }).order("id"), async (rows) => {
          const fit = await fitting(rows.map((record) => ({ record, entry: null })), c.filter);
          total += fit.length;
          for (const r of fit) if (refs.length < most) refs.push(recordRef(r.record));
        }));
        return { records: refs, first: refs[0] ?? null, count: refs.length, total };
      }
      // ---- lists ----
      case "add_to_list": {
        const list = listOf(c.listId, 2), r = await recordOf(c.record);
        if (r.objectId !== list.objectId) throw new WorkflowError(`${list.name} doesn't take this kind of record.`);
        if (c.once !== false) { const [there] = await entriesFor(list.id, recordRef(r)); if (there) return { entry: entryRef(there, r.name), added: false }; }
        const [e] = await w.saveEntries(list.id, [{ id: await stableId("workflow-entry", meta.key), create: true, recordId: r.id, values: (c.values ?? {}) as Values }], "workflow");
        if (!e) throw new WorkflowError("It wasn't added to the list.");
        return { entry: entryRef(e, r.name), added: true };
      }
      case "update_entry": {
        const list = listOf(c.listId, 2), [e] = await entriesFor(list.id, c.record);
        if (!e) throw new WorkflowError(`It isn't in ${list.name}.`);
        const [saved] = await w.saveEntries(list.id, [{ id: e.id, values: c.values as Values }], "workflow");
        return { entry: entryRef(saved ?? e, (await maybeRecord({ $record: e.recordId }))?.name) };
      }
      case "remove_from_list": {
        const list = listOf(c.listId, 2), es = await entriesFor(list.id, c.record);
        if (es.length) await w.deleteEntries(list.id, es.map((e) => e.id));
        return { count: es.length };
      }
      case "find_entries": {
        const list = listOf(c.listId, 1), fit: { at: number; ref: EntryRef }[] = [];
        await inTurn(d, async () => {
          const entries = await entriesOf(d.admin, ws, list.id), by = new Map<Id, number[]>();
          entries.forEach((e, i) => { const at = by.get(e.recordId); if (at) at.push(i); else by.set(e.recordId, [i]); });
          const look = async (records: CrmRecord[]) => {
            const rows = records.flatMap((record) => (by.get(record.id) ?? []).map((i) => ({ record, entry: entries[i], at: i }))), at = new Map(rows.map((r) => [r.entry.id, r.at]));
            for (const r of await fitting(rows, c.filter)) fit.push({ at: at.get(r.entry!.id)!, ref: entryRef(r.entry!, r.record.name) });
          };
          const records = () => d.admin.from("crm_records").select("*").eq("workspace_id", ws).eq("object_id", list.objectId);
          // a short list asks for its own records; a long one goes through them all
          if (by.size <= 1000) for (const part of chunks([...by.keys()], 100)) await look(await many<CrmRecord>("crm_records", records().in("id", part)));
          else await eachPage<CrmRecord>("crm_records", () => records().order("id"), look);
        });
        const refs = fit.sort((a, b) => a.at - b.at).slice(0, limit(c.limit)).map((x) => x.ref);
        return { entries: refs, first: refs[0] ?? null, count: refs.length, total: fit.length };
      }
      // ---- tasks and notes ----
      case "create_task": {
        const title = String(c.title ?? "").trim();
        if (!title) throw new WorkflowError("The task has no title.");
        const r = await maybeRecord(c.record), days = c.dueDays as number | null, from = c.dueFrom as { attributeId?: string; days?: number } | null;
        let dueDate = days === null || days === undefined ? null : addDays(localDay(d.now(), ZONE), Math.round(days));
        if (from?.attributeId) {
          // a date on the record (or the list entry), so many days before or after; without one there, no date
          const attr = model.attributes.find((a) => a.id === from.attributeId && !a.archived);
          if (!attr || !["date", "timestamp"].includes(attr.type)) throw new WorkflowError("The date it counts from isn't there any more.");
          const at = c.record ? await read((x) => { const e = isEntryRef(c.record) ? x.entry?.(c.record.$entry) : undefined, rec = x.record((c.record as RecordRef).$record); return (attr.listId ? e?.values : rec?.values)?.[attr.id]; }) : null;
          dueDate = typeof at === "string" && at ? addDays(attr.type === "date" ? at.slice(0, 10) : localDay(at, ZONE), Math.max(-3650, Math.min(3650, Math.round(Number(from.days ?? 0)) || 0))) : null;
        }
        const people = team(c.assignee).slice(0, 20);
        const writes = asKanbo(d, ws, who.by, who.depth, who.run);
        const made = [];
        // (another project than the CRM's: the database asks whether whoever published this can still add tasks to it)
        for (const m of people.length ? people : [null]) made.push(await writes.saveTask({ title, dueDate, assigneeId: m?.id ?? null, recordIds: r ? [r.id] : [], ...(c.projectId ? { projectId: String(c.projectId) } : {}) }));
        // the database tells everyone it's given to except the person it's written as
        const own = made.find((t) => t.assigneeId === who.by);
        if (own) await notice(d.admin, ws, [{ id: await stableId("workflow-task", meta.key), userId: who.by, kind: "assigned", title: `New task: ${title}`, link: `/crm/tasks/${own.id}` }]);
        return { task: made[0].id, title, due: dueDate };
      }
      case "complete_task": {
        const writes = asKanbo(d, ws, who.by, who.depth, who.run);
        if (c.which === "record") {
          // every open one whoever published this can see, whichever project it's in; one they can't change isn't theirs to tick off
          const r = await recordOf(c.record), open = await run<{ id: Id }[]>(d.admin.rpc("crm_svc_tasks", { p_ws: ws, p_record: r.id, p_actor: who.by, p_depth: 0 })) ?? [];
          let count = 0;
          for (const t of open.slice(0, 200)) {
            try { await theirTask(t.id); } catch (e) { if (e instanceof CrmFail && ["CRM_FORBIDDEN", "CRM_NOT_FOUND"].includes(e.code)) continue; throw e; }
            await writes.saveTask({ id: t.id, done: true }); count++;
          }
          return { count };
        }
        const id = String(c.task ?? "").trim();
        if (!isId(id)) throw new WorkflowError("There's no task to complete.");
        await writes.saveTask({ id: await theirTask(id), done: true });
        return { count: 1 };
      }
      case "update_task": {
        const id = await theirTask(c.taskId), patch: { title?: string; dueDate?: string; assigneeId?: Id; done?: boolean } = {};
        const title = String(c.title ?? "").trim(), due = plainText(c.dueDate).trim(), [to] = team(c.assigneeId), done = String(c.done ?? "").toLowerCase();
        if (title) patch.title = title;
        if (due) {
          const day = readDay(due, d.now(), ZONE);
          if (!day) throw new WorkflowError(`"${due.slice(0, 60)}" isn't a date.`);
          patch.dueDate = day;
        }
        if ((c.assigneeId as unknown[] | null)?.length) { if (!to) throw new WorkflowError("Whoever it's for isn't on the team any more."); patch.assigneeId = to.id; }
        if (done === "yes" || done === "true") patch.done = true; else if (done === "no" || done === "false") patch.done = false;
        const t = await asKanbo(d, ws, who.by, who.depth, who.run).saveTask({ id, ...patch });
        return { task: t.id, title: t.title, due: t.dueDate };
      }
      case "find_tasks": {
        const on = c.recordId ? await recordOf(c.recordId) : null, [to] = team(c.assigneeId);
        if ((c.assigneeId as unknown[] | null)?.length && !to) throw new WorkflowError("Whoever they're for isn't on the team any more.");
        // as whoever published it: the database leaves out what they can't see
        const all = fromRows<CrmTask>("crm_tasks", await run<Record<string, unknown>[]>(d.admin.rpc("crm_svc_tasks", {
          p_ws: ws, p_record: on?.id ?? null, p_mine: false, p_done: c.done === true, p_assignee: to?.id ?? null, p_due: String(c.due ?? "") || null, p_actor: who.by, p_depth: 0,
        })) ?? []);
        const some = all.slice(0, Math.max(1, Math.min(100, Math.floor(Number(c.limit ?? 25)) || 25)));
        return { tasks: some.map((t) => ({ id: t.id, title: t.title, due: t.dueDate, done: t.done, assignee: t.assigneeId ? model.members.find((m) => m.id === t.assigneeId)?.name ?? "" : "" })), count: some.length };
      }
      case "create_note": {
        const r = await editable(c.record), text = String(c.body ?? "").trim(), id = await stableId("workflow-note", meta.key);
        await w.saveNote({
          id, recordId: r.id, title: String(c.title ?? "").trim().slice(0, 500), text: text.slice(0, 200_000),
          body: text.slice(0, 200_000).split("\n").slice(0, 2000).map((line, i) => ({ id: `b${id.replace(/-/g, "").slice(0, 6)}${i.toString(36).padStart(4, "0")}`, type: "p", spans: line ? [{ text: line }] : [] })),
        });
        return { note: id };
      }
      case "log_activity": {
        const r = await editable(c.record);
        const i = await w.logActivity({ kind: c.kind === "call" ? "call" : "other", at: d.now().toISOString(), title: String(c.title ?? ""), body: String(c.body ?? ""), outcome: String(c.outcome ?? "").trim() || null, recordIds: [r.id] });
        return { activity: i.id };
      }
      // ---- messages ----
      case "notify": case "celebrate": {
        const party = b.type === "celebrate";
        const people = party && !(c.to as unknown[]).length ? model.members.filter((m) => m.role !== "guest") : team(c.to);
        if (!people.length) throw new WorkflowError("There's nobody to tell. Choose who gets this.");
        const r = await maybeRecord(c.record), link = r ? recordLink(model, r) : "/crm";
        await notice(d.admin, ws, await Promise.all(people.map(async (m) => ({
          id: await stableId("workflow-notice", meta.key, m.id), userId: m.id, kind: "workflow" as const, title: String((party ? c.message : c.title) ?? "").trim() || "Good news", body: party ? "" : String(c.body ?? ""), link: party ? `${link}?celebrate=1` : link,
        }))));
        return { count: people.length };
      }
      case "email_team": {
        const people = team(c.userIds).filter((m) => isEmail(m.email)).slice(0, 20), subject = String(c.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 180), body = String(c.body ?? "").trim().slice(0, 20_000);
        if (!people.length) throw new WorkflowError("There's nobody to email. Choose who gets this.");
        if (!subject) throw new WorkflowError("The email has no subject.");
        await mayReach("send");
        if (!d.env.mail?.key) throw new WorkflowError("Kanbo's own email isn't set up here, so it can't write to the team.");
        if (!(await hit(d.admin as never, `crm-team-email:${ws}`, { windowSec: 86_400, max: TEAM_EMAILS_A_DAY, now: d.now().getTime() })).allowed) throw new WorkflowError(`Workflows have emailed the team ${TEAM_EMAILS_A_DAY} times today, which is as many as they may. Try again tomorrow.`);
        const mail = renderEmail({
          heading: subject, paragraphs: body.split(/\n{2,}/).filter((p) => p.trim()).map((p) => esc(p.trim()).replace(/\n/g, "<br>")), cta: { label: "Open Kanbo", href: `${d.env.appUrl}/crm` },
          footnotes: ["A workflow in your team's CRM sent this."],
        });
        const api = resendApi(d.env.mail.key, d.fetch as never);
        let sent = 0;
        for (const m of people) if ((await api.send({ from: d.env.mail.from, to: m.email, subject, html: mail.html, text: mail.text }, await stableId("workflow-team-email", meta.key, m.id))).ok) sent++;
        if (!sent) throw new WorkflowError("The email couldn't be sent. Try again in a while.");
        return { sent };
      }
      case "approval": {
        const people = team(c.askIds).slice(0, 10), choices = c.choices as { id: string; label: string }[], question = String(c.question ?? "").trim().slice(0, 500);
        if (!people.length) throw new WorkflowError("There's nobody to ask. Choose who can answer.");
        const flow = await workflowById(d, meta.workflowId);
        await notice(d.admin, ws, await Promise.all(people.map(async (m) => ({
          id: await stableId("workflow-question", meta.key, m.id), userId: m.id, kind: "workflow" as const, title: question.slice(0, 300), body: flow ? `From the workflow "${flow.name}". Choose an answer to let it carry on.` : "",
          // (only for who may open the workflow: its address says nothing, but it would lead nowhere)
          link: flow && flowLevel(model, m.id, flow) ? `/crm/workflows/${meta.workflowId}/runs?run=${meta.runId}` : "/crm",
          action: { kind: "approval" as const, runId: meta.runId, blockId: b.id, question, choices, state: "open" as const },
        }))));
        return { askedIds: people.map((m) => m.id) };
      }
      case "send_email": {
        const box = await mailboxOf(c.mailboxId);
        const to = addressList(String(c.to ?? "")), cc = String(c.cc ?? "").trim() ? addressList(String(c.cc), "Cc") : [];
        if (!to.length) throw new WorkflowError("There's no address to send to.");
        const refused = await refuseReason(d.admin, ws, [...to, ...cc], "mass");
        if (refused) throw new WorkflowError(refused);
        const r = await maybeRecord(c.record);
        const [row] = await queueEmails(d, [{
          id: await stableId("workflow-email", meta.key), workspaceId: ws, userId: box.userId, mailboxId: box.id, kind: "mass", to, cc, subject: String(c.subject ?? ""),
          body: `${withOptOut(String(c.body ?? ""))}${c.unsubscribe === true ? "" : NO_OPT_OUT}`, recordId: r?.id ?? null, sendAt: d.now(),
        }]);
        return { email: row?.id ?? null, to: to.join(", ") };
      }
      case "enroll": {
        const r = await recordOf(c.record), box = await mailboxOf(c.mailboxId), s = await sequenceOf(c.sequenceId);
        const got = await enrollRecords(d, model, { sequenceId: s.id, records: [r], mailbox: box, userId: box.userId });
        return { enrolled: got.enrolled.length > 0, reason: got.skipped[0]?.reason ?? "" };
      }
      case "exit_sequence": {
        const r = await recordOf(c.record), only = c.sequenceId ? await sequenceOf(c.sequenceId) : null, open = [];
        for (const e of await activeEnrollments(d, ws, { recordIds: [r.id] })) if (only ? e.sequenceId === only.id : levelOf(model, who.by, (await sequenceById(d, e.sequenceId))?.access) >= 2) open.push(e);
        for (const e of open) await endEnrollment(d, e, "exited");
        return { count: open.length };
      }
      case "slack_message": {
        const text = String(c.text ?? "").trim();
        if (!text) throw new WorkflowError("The message is empty.");
        const row = await run<{ slack_webhook_url: string | null } | null>(d.admin.from("workspace_integrations").select("slack_webhook_url").eq("workspace_id", ws).maybeSingle());
        const hook = String(row?.slack_webhook_url ?? "").trim();
        if (!isSlackWebhookUrl(hook)) throw new WorkflowError("Slack isn't connected to this workspace. An admin can connect it in Kanbo's settings.");
        let status: number, body: string;
        try {
          const res = await d.fetch(hook, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: clip(escapeMrkdwn(text), 3500) }), signal: AbortSignal.timeout(10_000) });
          status = res.status; body = (await res.text()).slice(0, 200);
        } catch { throw new WorkflowError("Slack didn't answer.", false); }       // (the error would carry the address, which is a secret)
        const said = classifySlackResponse(status, body);
        if (!said.ok) throw new WorkflowError(said.gone ? "Slack says that connection has ended. An admin can connect it again in Kanbo's settings." : "Slack didn't accept the message.");
        return {};
      }
      // ---- AI and enrichment ----
      case "ai_prompt": {
        const out = await promptValue({ prompt: String(c.prompt ?? ""), facts: await facts(c.record), output: c.output === "number" || c.output === "boolean" ? c.output : "text" }, aiOnce(meta.key));
        return { text: out.text, value: out.value };
      }
      case "ai_classify": {
        const labels = (Array.isArray(c.labels) ? c.labels : []).map((l) => ({ title: String((l as { title?: unknown })?.title ?? ""), description: String((l as { description?: unknown })?.description ?? "") })).filter((l) => l.title.trim());
        if (!labels.length) throw new WorkflowError("There are no labels to choose from.");
        return { ...await classifyText({ input: String(c.input ?? ""), labels, guidance: String(c.prompt ?? ""), facts: await facts(c.record) }, aiOnce(meta.key)) };
      }
      case "ai_summarize": {
        if (c.what === "text") { const text = String(c.text ?? "").trim(); if (!text) throw new WorkflowError("There's no text to summarise."); return { text: await summarizeText(text, aiOnce(meta.key)) }; }
        await recordOf(c.record);
        return { text: await recordSummary((await facts(c.record))!, aiOnce(meta.key)) };
      }
      case "web_research": {
        // the question as it was typed: nothing worked out from a record goes to the web
        const question = String(b.config.question ?? "");
        if (question.includes("{{")) throw new WorkflowError("Type the question itself. Values from a record or an earlier step aren't sent to the web.");
        const got = await researchFor(d, model, await recordOf(c.recordId), question, aiOnce(meta.key), (id) => ctx.canRead(id));
        if (!got.sources.length) return { text: "", sources: [], links: "" };
        return { text: got.text, sources: got.sources, links: got.sources.map((s) => s.url).join("\n") };
      }
      case "enrich": {
        const r = await editable(c.record);
        const saved = await enrichOne(d, model, r, w, aiOnce(meta.key), (id) => ctx.canRead(id));
        return { record: recordRef(saved ?? r), found: !!saved };
      }
      // ---- values and the outside world ----
      case "round_robin": {
        const people = team(c.members);
        if (!people.length) throw new WorkflowError("There's nobody to take a turn.");
        const m = people[(await takeTurn(d, `crm-turn:${meta.workflowId}:${b.id}`) - 1) % people.length];
        return { user: m.id, name: m.name };
      }
      case "http_request": {
        await mayReach("apps");
        const given = (Array.isArray(c.headers) ? c.headers : []) as { key?: unknown; value?: unknown; secret?: unknown }[];
        // values kept out of the workflow, each for the address it was typed for and no other
        const url = String(c.url ?? "").trim(), hidden = given.some((h) => h?.secret === true) ? await run<{ name: string; value: string; host: string }[]>(d.admin.from("crm_workflow_secrets").select("name,value,host").eq("workflow_id", meta.workflowId).eq("block", b.id)) ?? [] : [];
        const valueOf = (h: typeof given[number]): string => {
          if (h?.secret !== true) return plainText(h?.value);
          const name = plainText(h.key).trim(), kept = hidden.find((x) => x.name === name.toLowerCase() && !!x.host && x.host === hostOf(url));
          if (!kept) throw new WorkflowError(`The value of "${name}" isn't kept for this address. Type it again in the workflow.`);
          return kept.value;
        };
        const headers = Object.fromEntries(given.map((h) => [plainText(h?.key).trim(), valueOf(h)]).filter(([k]) => k));
        const body = String(c.body ?? "");
        const type = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
        const res = await safeFetch(url, { method: String(c.method ?? "GET"), headers: { ...(body && !type ? { "Content-Type": "application/json" } : {}), ...headers }, body: body || undefined }, d.net);
        let json: unknown = null;
        if (!res.truncated && res.text.length <= 200_000) try { json = readJson(res.text); } catch { /* not JSON */ }
        const said = { status: res.status, json, body: clip(res.text, 20_000) };
        // asking again helps when it's busy or broken; a refusal stays a refusal
        if (res.status >= 400) throw new WorkflowError(`The service answered with ${res.status}${REFUSED[res.status] ? `: ${REFUSED[res.status]}` : ""}.`, res.status === 408 || res.status === 429 || res.status >= 500, undefined, said);
        return said;
      }
      default: throw new WorkflowError("Kanbo doesn't know this step.");
    }
  };
  return {
    read,
    async perform(b: WorkflowBlock, config: Record<string, unknown>, meta: PerformMeta): Promise<{ output: Record<string, unknown> }> {
      try { return { output: await act(b, config, meta) }; }
      catch (e) { return asWorkflowError(e); }
      finally {
        // the next step reads what's there now, whoever changed it
        if (!READS.has(b.type)) { ctx = new LiveCtx(d.admin, model, who.by, d.now()); }
      }
    },
  };
}
const hostOf = (url: string): string => { try { const u = new URL(url); return u.protocol === "https:" ? u.host.toLowerCase() : ""; } catch { return ""; } };
const TEAM_EMAILS_A_DAY = 200;
const READS = new Set(["find_records", "find_entries", "find_tasks", "email_team", "approval", "web_research", "notify", "celebrate", "slack_message", "round_robin", "http_request", "ai_prompt", "ai_classify", "ai_summarize"]);
const asList = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);
