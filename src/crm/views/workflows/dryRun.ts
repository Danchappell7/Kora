/* ============================================================
   KANBO CRM — trying a workflow without doing anything. The server's own
   interpreter (runGraph) runs here in the browser against ports that read
   the real CRM but only pretend to change it: a "created" record exists
   for the rest of the test and nowhere else, waits pass at once, and
   nothing is saved or sent.
   ============================================================ */
import type { Attribute, CrmEntry, CrmRecord, Id, Row, Value, Values, WorkflowBlock, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { matches } from "../../../../supabase/functions/_shared/crm/filter";
import { formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import {
  answered, checkAnswers, questionsOf, entryRef, isEntryRef, isRecordRef, newRun, recordRef, resolveConfig, resolveTokens, runGraph, sendsJson, triggerMatches, WorkflowError, type EntryRef, type RecordRef, type RunPorts, type TokenCtx,
} from "../../../../supabase/functions/_shared/crm/workflow";
import type { Crm } from "../../contracts";
import { many, stepOff } from "./catalog";

const uid = (): string => globalThis.crypto?.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (Number(c) ^ (Math.random() * 16 >> (Number(c) / 4))).toString(16));

export type Read = RunPorts["read"];
export interface Reader { read: Read; /** what the test pretends: laid over what's really there */ overlay: Map<Id, CrmRecord>; entries: Map<Id, CrmEntry>; setNow(d: Date): void }

/** Reads anything a workflow's values mention, fetching records and entries as they're asked for. */
export function makeReader(crm: Crm): Reader {
  const overlay = new Map<Id, CrmRecord>(), got = new Map<Id, CrmRecord>(), entries = new Map<Id, CrmEntry>(), gone = new Set<Id>();
  let now: Date | null = null;
  const read: Read = async (fn) => {
    for (let round = 0; ; round++) {
      const base = crm.evalCtx(), want = new Set<Id>(), wantEntries = new Set<Id>();
      const ctx: TokenCtx = {
        ...base, now: now ?? base.now,
        record: (id) => { const r = overlay.get(id) ?? got.get(id) ?? base.record(id); if (!r && id && !gone.has(id)) want.add(id); return r; },
        entry: (id) => { const e = entries.get(id); if (!e && id && !gone.has(id)) wantEntries.add(id); return e; },
        members: crm.members,
      };
      let out: ReturnType<typeof fn> | undefined, err: unknown;
      try { out = fn(ctx); } catch (e) { err = e; }
      if ((!want.size && !wantEntries.size) || round >= 8) { if (err) throw err; return out as ReturnType<typeof fn>; }
      if (want.size) {
        const ids = [...want];
        for (const r of await crm.backend.recordsById(ids)) got.set(r.id, r);
        for (const id of ids) if (!got.has(id)) gone.add(id);
      }
      for (const id of wantEntries) gone.add(id);                 // entries come with loadEntries: one that isn't there is gone
    }
  };
  return { read, overlay, entries, setNow: (d) => { now = d; } };
}

export interface DryRun { run: WorkflowRun; /** by step: what it would have done */ notes: Map<number, string>; reader: Reader; /** would this have started it? */ starts: boolean }

const nameAttr = (crm: Crm, objectId: Id) => crm.attributes.find((a) => a.objectId === objectId && a.slug === "name");
const display = (crm: Crm, r: CrmRecord): string => {
  const a = nameAttr(crm, r.objectId), v = a && r.values[a.id];
  if (!a) return r.name;
  return typeof v === "string" ? v : v && typeof v === "object" && "full" in v ? v.full : r.name;
};
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dueFits = (d: string | null, due: unknown, now: Date): boolean => {
  const today = now.toLocaleDateString("en-CA");
  return !due || due === "any" || (due === "none" ? !d : !!d && (due === "overdue" ? d < today : due === "today" ? d === today : d >= today && d <= addDays(today, 7)));
};
const q = (s: unknown) => `“${String(s ?? "").trim() || "no title"}”`;
const list = (xs: string[]) => (xs.length < 2 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** What a web request would send, on one line (the step's own panel has all of it), and first of all whether it's JSON when it should be. */
export function requestLine(c: Record<string, unknown>): string {
  const method = String(c.method ?? "GET"), body = method === "GET" ? "" : String(c.body ?? "").trim(), line = body.replace(/\s*\n\s*/g, " ");
  let valid = true;
  if (body && sendsJson(c.headers)) try { JSON.parse(body); } catch { valid = false; }
  return `${valid ? "" : "This body isn't valid JSON, so the service may refuse it. Look for a missing quote, comma or bracket. "}Would send ${method} to ${String(c.url ?? "")}${line ? ` with ${line.length > 240 ? `${line.slice(0, 240)}…` : line}` : ""}. Nothing was sent, so its answer is empty here.`;
}

export async function dryRun(input: { graph: WorkflowGraph; crm: Crm; workflowId: Id; trigger: Record<string, unknown>; entry?: CrmEntry | null; /** the record as the trigger would find it */ pretend?: CrmRecord | null; signal?: { cancelled: boolean }; /** what to answer where it asks someone, by step: a choice's id, or "timeout" */ replies?: Record<string, string>; /** is Slack connected? Null: not known */ slack?: boolean | null }): Promise<DryRun> {
  const { graph, crm } = input, { backend } = crm;
  const reader = makeReader(crm), notes = new Map<number, string>();
  let clock = new Date();
  reader.setNow(clock);
  if (input.entry) reader.entries.set(input.entry.id, input.entry);
  if (input.pretend) reader.overlay.set(input.pretend.id, input.pretend);

  const get = async (ref: unknown): Promise<CrmRecord> => {
    const id = isRecordRef(ref) || isEntryRef(ref) ? ref.$record : null;
    const r = id ? await reader.read((ctx) => ctx.record(id)) : undefined;
    if (!r) throw new WorkflowError("There's no record for this step to use.");
    return r;
  };
  const isAttr = (id: Id) => crm.attr(id);
  const said = async (values: Values): Promise<string> => reader.read((ctx) => list(Object.entries(values).map(([id, v]) => { const a = isAttr(id); return a ? `${a.title} to ${isEmpty(v) ? "nothing" : formatValue(a, v as Value, ctx) || "a new value"}` : ""; }).filter(Boolean)));
  const merge = (now: Values, patch: Values, mode: unknown): Values => {
    const out = { ...now };
    for (const [id, v] of Object.entries(patch)) {
      const a = isAttr(id), had = Array.isArray(now[id]) ? now[id] as string[] : [], more = Array.isArray(v) ? v : [];
      out[id] = a?.multi && mode === "add" ? [...new Set([...had, ...more])] : a?.multi && mode === "remove" ? had.filter((x) => !more.includes(x)) : v;
    }
    return out;
  };
  const pretend = (r: CrmRecord, values: Values): CrmRecord => { const next = { ...r, values, updatedAt: clock.toISOString() }; next.name = display(crm, next); reader.overlay.set(r.id, next); return next; };
  const checkRequired = (attrs: Attribute[], values: Values) => { for (const a of attrs) if (a.required && !a.archived && isEmpty(values[a.id]) && isEmpty(a.defaultValue as Value | null)) throw new WorkflowError(`${a.title} is required, and there's no value for it here.`); };
  /** a record that already has one of these unique values */
  const twin = async (objectId: Id, attrs: Attribute[], values: Values): Promise<{ record: CrmRecord; attr: Attribute } | null> => {
    for (const a of attrs) {
      const v = values[a.id];
      for (const one of Array.isArray(v) ? v : isEmpty(v) ? [] : [v]) {
        const has = (r: CrmRecord) => { const x = r.values[a.id]; return Array.isArray(x) ? x.includes(String(one)) : x === one; };
        const hit = [...reader.overlay.values()].find((r) => r.objectId === objectId && has(r)) ?? (await backend.search(String(one), { objectIds: [objectId], limit: 10 })).find(has);
        if (hit) return { record: hit, attr: a };
      }
    }
    return null;
  };
  const create = (objectId: Id, values: Values): CrmRecord => pretend({ id: uid(), workspaceId: crm.workspaceId, objectId, name: "", values: {}, comms: null, logoUrl: null, createdAt: clock.toISOString(), createdBy: crm.me.id, createdSource: "workflow", updatedAt: clock.toISOString() }, values);
  const entriesFor = async (ref: unknown, listId: Id): Promise<CrmEntry[]> => {
    if (isEntryRef(ref)) { const e = reader.entries.get(ref.$entry); if (e && e.listId === listId) return [e]; }
    const id = isRecordRef(ref) || isEntryRef(ref) ? ref.$record : "";
    const own = [...reader.entries.values()].filter((e) => e.recordId === id && e.listId === listId);
    if (own.length || !id || reader.overlay.get(id)?.createdSource === "workflow") return own;
    const real = (await backend.entriesOfRecord(id)).filter((e) => e.listId === listId);
    for (const e of real) reader.entries.set(e.id, e);
    return real;
  };
  const limited = (n: unknown) => Math.max(1, Math.min(250, Math.floor(Number(n)) || 25));

  const perform: RunPorts["perform"] = async (b, c, meta) => {
    const note = (t: string) => { notes.set(Number(meta.key.split(":").pop()), t); };
    const values = (c.values ?? {}) as Values, off = stepOff(b.type, crm, input.slack ?? null);
    if (off) throw new WorkflowError(off);
    switch (b.type) {
      case "create_record": {
        const o = crm.object(String(c.objectId)), attrs = crm.attrsOf({ objectId: String(c.objectId) });
        checkRequired(attrs, values);
        const same = await twin(String(c.objectId), attrs.filter((a) => a.unique), values);
        if (same) throw new WorkflowError(`${same.record.name || "Another record"} already has this ${same.attr.title.toLowerCase()}. Use “Create or update record” to update it instead.`);
        const r = create(String(c.objectId), values);
        note(r.name.trim() ? `Would create the ${o?.singular.toLowerCase() ?? "record"} ${q(r.name)}.` : `Would create a new ${o?.singular.toLowerCase() ?? "record"} with no name.`);
        return { output: { record: recordRef(r) } };
      }
      case "update_record": {
        const r = await get(c.record);
        const what = await said(values);
        note(what ? `Would change ${r.name || "the record"}: ${what}.` : "Nothing is set, so the record would stay as it is.");
        return { output: { record: recordRef(pretend(r, merge(r.values, values, c.mode))) } };
      }
      case "upsert_record": {
        const m = isAttr(String(c.matchId)), objectId = String(c.objectId);
        const hit = m ? await twin(objectId, [m], values) : null;
        if (!hit) checkRequired(crm.attrsOf({ objectId }), values);
        const r = hit ? pretend(hit.record, { ...hit.record.values, ...values }) : create(objectId, values);
        note(hit ? `Found ${r.name || "a match"}, and would update it.` : `Nothing matches, so it would create ${r.name.trim() ? q(r.name) : `a new ${crm.object(String(c.objectId))?.singular.toLowerCase() ?? "record"} with no name`}.`);
        return { output: { record: recordRef(r), created: !hit } };
      }
      case "find_records": {
        const all = await backend.records(String(c.objectId));
        const rows = all.map((r): Row => ({ record: reader.overlay.get(r.id) ?? r, entry: null }));
        const hits = await reader.read((ctx) => rows.filter((r) => matches(r, c.filter as never, ctx)));
        const refs = hits.slice(0, limited(c.limit)).map((r) => recordRef(r.record));
        note(`Found ${hits.length}${hits.length > refs.length ? `, and uses the first ${refs.length}` : ""}.`);
        return { output: { records: refs, first: refs[0] ?? null, count: refs.length, total: hits.length } };
      }
      case "find_entries": {
        const all = await backend.entries(String(c.listId)), records = new Map((await backend.recordsById([...new Set(all.map((e) => e.recordId))])).map((r) => [r.id, r]));
        for (const e of all) if (!reader.entries.has(e.id)) reader.entries.set(e.id, e);
        const rows = all.flatMap((e): Row[] => { const record = reader.overlay.get(e.recordId) ?? records.get(e.recordId); return record ? [{ record, entry: reader.entries.get(e.id) ?? e }] : []; });
        const hits = await reader.read((ctx) => rows.filter((r) => matches(r, c.filter as never, ctx)));
        const refs = hits.slice(0, limited(c.limit)).map((r) => entryRef(r.entry!, r.record.name));
        note(`Found ${hits.length}${hits.length > refs.length ? `, and uses the first ${refs.length}` : ""}.`);
        return { output: { entries: refs, first: refs[0] ?? null, count: refs.length, total: hits.length } };
      }
      case "add_to_list": {
        const l = crm.list(String(c.listId)), r = await get(c.record);
        const had = c.once === false ? [] : await entriesFor(c.record, String(c.listId));
        if (had.length) { note(`${r.name} is already in ${l?.name ?? "the list"}, so nothing would change.`); return { output: { entry: entryRef(had[0], r.name), added: false } }; }
        const e: CrmEntry = { id: uid(), workspaceId: crm.workspaceId, listId: String(c.listId), recordId: r.id, values, position: 0, createdAt: clock.toISOString(), createdBy: crm.me.id, updatedAt: clock.toISOString() };
        reader.entries.set(e.id, e);
        note(`Would add ${r.name || "the record"} to ${l?.name ?? "the list"}.`);
        return { output: { entry: entryRef(e, r.name), added: true } };
      }
      case "update_entry": {
        const [e] = await entriesFor(c.record, String(c.listId)), l = crm.list(String(c.listId));
        if (!e) throw new WorkflowError(`The record isn't in ${l?.name ?? "that list"}.`);
        const r = await get(c.record), next = { ...e, values: { ...e.values, ...values } };
        reader.entries.set(e.id, next);
        const what = await said(values);
        note(what ? `Would change ${r.name} in ${l?.name ?? "the list"}: ${what}.` : "Nothing is set, so the entry would stay as it is.");
        return { output: { entry: entryRef(next, r.name) } };
      }
      case "remove_from_list": {
        const had = await entriesFor(c.record, String(c.listId)), r = await get(c.record), l = crm.list(String(c.listId));
        note(had.length ? `Would take ${r.name} out of ${l?.name ?? "the list"}.` : `${r.name} isn't in ${l?.name ?? "the list"}, so nothing would change.`);
        return { output: { count: had.length } };
      }
      case "create_task": {
        const n = c.dueDays === null || c.dueDays === undefined ? null : Number(c.dueDays);
        const from = c.dueFrom as { attributeId?: string; days?: number } | null | undefined, about = from?.attributeId && c.record ? await get(c.record) : null, held = about?.values[from!.attributeId!];
        const d = typeof held === "string" ? addDays(held.slice(0, 10), Number(from!.days ?? 0)) : n === null ? null : new Date(clock.getTime() + n * 86_400_000).toISOString().slice(0, 10);
        const who = ((c.assignee as string[] | null) ?? []).map((x) => crm.member(x)?.name).filter(Boolean) as string[];
        const project = c.projectId ? (await backend.taskProjects()).find((p) => p.id === c.projectId) : null;
        if (c.projectId && !project) throw new WorkflowError("You can't add tasks to the project this goes in, or it isn't there any more.");
        note(`Would add the task ${q(c.title)}${project ? ` to ${project.name}` : ""}${who.length ? ` for ${who[0]}` : ""}${d ? `, due ${new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}` : ""}.`);
        return { output: { task: uid(), title: String(c.title ?? ""), due: d } };
      }
      case "find_tasks": {
        const about = c.recordId ? await get(isRecordRef(c.recordId) || isEntryRef(c.recordId) ? c.recordId : { $record: String(c.recordId) }) : null, who = [c.assigneeId].flat().filter(Boolean).map(String)[0], done = c.done === true;
        const all = (await backend.tasks({ ...(about ? { recordId: about.id } : {}), includeDone: done })).filter((t) => t.done === done && (!who || t.assigneeId === who) && dueFits(t.dueDate, c.due, clock));
        const some = all.slice(0, Math.max(1, Math.min(100, Math.floor(Number(c.limit)) || 25)));
        note(`Found ${all.length} ${all.length === 1 ? "task" : "tasks"}${all.length > some.length ? `, and uses the first ${some.length}` : ""}.`);
        return { output: { tasks: some.map((t) => ({ id: t.id, title: t.title, due: t.dueDate, assignee: t.assigneeId })), count: all.length } };
      }
      case "update_task": {
        if (!c.taskId) throw new WorkflowError("There's no task for this step to change.");
        const who = [c.assigneeId].flat().filter(Boolean).map((x) => crm.member(String(x))?.name ?? "someone")[0];
        const what = [c.title ? `call it ${q(c.title)}` : "", c.dueDate ? `make it due ${new Date(`${String(c.dueDate).slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}` : "", who ? `give it to ${who}` : "", c.done === "yes" ? "tick it off" : c.done === "no" ? "open it again" : ""].filter(Boolean);
        note(what.length ? `Would change the task: ${list(what)}.` : "Nothing is set, so the task would stay as it is.");
        return { output: { task: c.taskId, title: c.title ? String(c.title) : "", due: c.dueDate ? String(c.dueDate).slice(0, 10) : null } };
      }
      case "approval": { const to = (c.askIds as string[]) ?? []; if (!to.length) throw new WorkflowError("There's nobody to ask."); return { output: { askedIds: to } }; }
      case "email_team": { const to = (c.userIds as string[]) ?? []; if (!to.length) throw new WorkflowError("There's nobody to email."); note(`Would email ${list(to.map((x) => crm.member(x)?.name ?? "someone"))}: ${q(c.subject)}. Nothing was sent.`); return { output: { sent: to.length } }; }
      case "web_research": {
        const r = await get(isRecordRef(c.recordId) || isEntryRef(c.recordId) ? c.recordId : c.recordId ? { $record: String(c.recordId) } : c.record);
        note(`Would look on the web about ${r.name}: ${q(c.question)}. A test doesn't, so this is a stand-in for the answer.`);
        return { output: { text: "(What it found)", sources: [], links: "" } };
      }
      case "complete_task": {
        const n = c.which === "record" ? (await backend.tasks({ recordId: (await get(c.record)).id })).filter((t) => !t.done).length : 1;
        note(n ? `Would tick off ${n} ${n === 1 ? "task" : "tasks"}.` : "There are no open tasks to tick off.");
        return { output: { count: n } };
      }
      case "create_note": { const r = await get(c.record); note(`Would write the note ${q(c.title)} on ${r.name}.`); return { output: { note: uid() } }; }
      case "log_activity": { const r = await get(c.record); note(`Would log ${q(c.title)} on ${r.name}.`); return { output: { activity: uid() } }; }
      case "notify": { const to = (c.to as string[]) ?? []; if (!to.length) throw new WorkflowError("There's nobody to tell."); note(`Would notify ${list(to.map((x) => crm.member(x)?.name ?? "someone"))}: ${q(c.title)}.`); return { output: { count: to.length } }; }
      case "send_email": {
        const to = String(c.to ?? "").trim();
        if (!to) throw new WorkflowError("There's no email address to send to.");
        note(`Would email ${to}: ${q(c.subject)}. Nothing was sent.`);
        return { output: { email: uid(), to } };
      }
      case "enroll": { const r = await get(c.record); note(`Would start ${q(crm.sequences.find((s) => s.id === c.sequenceId)?.name)} for ${r.name}.`); return { output: { enrolled: true, reason: null } }; }
      case "exit_sequence": {
        const r = await get(c.record);
        const n = (await backend.enrollments({ recordId: r.id })).filter((e) => (e.status === "active" || e.status === "paused") && (!c.sequenceId || e.sequenceId === c.sequenceId)).length;
        note(n ? `Would take ${r.name} out of ${n} ${n === 1 ? "sequence" : "sequences"}.` : `${r.name} isn't in a sequence, so nothing would change.`);
        return { output: { count: n } };
      }
      case "slack_message": note(`Would post to Slack: ${q(c.text)}.`); return { output: {} };
      case "celebrate": note(`Would celebrate with ${((c.to as string[]) ?? []).length ? list(((c.to as string[]) ?? []).map((x) => crm.member(x)?.name ?? "someone")) : "the whole team"}: ${q(c.message)}.`); return { output: {} };
      case "ai_prompt": note("A test doesn't ask the AI, so this is a stand-in for its answer."); return { output: c.output === "number" ? { text: "1", value: 1 } : c.output === "boolean" ? { text: "Yes", value: true } : { text: "(The AI's answer)", value: "(The AI's answer)" } };
      case "ai_classify": { const l = ((c.labels as { title: string }[]) ?? [])[0]?.title ?? ""; note(`A test doesn't ask the AI. It carries on with your first label, ${q(l)}.`); return { output: { label: l, reason: "(The AI's reason)" } }; }
      case "ai_summarize": note("A test doesn't ask the AI, so this is a stand-in for its summary."); return { output: { text: "(The AI's summary)" } };
      case "enrich": { const r = await get(c.record); note(`Would look up ${r.name} and fill in what's empty.`); return { output: { record: recordRef(r), found: false } }; }
      case "round_robin": { const all = (c.members as string[]) ?? []; if (!all.length) throw new WorkflowError("There's nobody to take a turn."); note(`A test takes the first person, ${crm.member(all[0])?.name ?? "someone"}, and doesn't use up their turn.`); return { output: { user: all[0], name: crm.member(all[0])?.name ?? "" } }; }
      case "http_request": note(requestLine(c)); return { output: { status: 200, json: {}, body: "" } };
      default: return { output: {} };
    }
  };

  const starts = await triggerMatches(graph, input.trigger, reader.read).catch(() => true);
  let run = newRun({ id: uid(), workspaceId: crm.workspaceId, workflowId: input.workflowId, version: 0, trigger: input.trigger, now: clock.toISOString() });
  const ports: RunPorts = { now: () => clock, read: reader.read, perform, save: async () => !input.signal?.cancelled, wait: async () => {} };
  for (let i = 0; i < 100; i++) {
    run = await runGraph(run, graph, ports);
    if (run.status !== "waiting" || !run.resumeAt) break;
    if (run.waitingFor) {
      const { blockId, choices, askedIds } = run.waitingFor, want = input.replies?.[blockId], c = want === "timeout" ? undefined : choices.find((x) => x.id === want) ?? choices[0];
      const names = list(askedIds.map((x) => crm.member(x)?.name ?? "someone")), next = c ? answered(run, blockId, c.id, { id: askedIds[0], name: crm.member(askedIds[0])?.name ?? "" }, clock) : null;
      notes.set(run.steps.length - 1, c ? `Would ask ${names}. The test answers ${q(c.label)}.` : `Would ask ${names}. The test goes on as if nobody answered.`);
      if (next && !("why" in next)) { run = next; continue; }
    }
    clock = new Date(Math.max(clock.getTime(), Date.parse(run.resumeAt)) + 1);      // a wait passes at once
    reader.setNow(clock);
  }
  run.steps.forEach((s, i) => {
    const b: WorkflowBlock | undefined = graph.blocks[s.blockId];
    if (s.ok && (b?.type === "delay" || b?.type === "delay_until")) notes.set(i, `Would wait until ${new Date(String((s.output as { at?: string })?.at)).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. The test didn't.`);
  });
  return { run, notes, reader, starts };
}

/** The event a test starts with: the chosen record, as if this had just happened to it. */
export function testTrigger(graph: WorkflowGraph, crm: Crm, on: { record?: CrmRecord | null; entry?: CrmEntry | null; body?: unknown; query?: unknown; texts?: Record<string, string>; /** what the person running it would say */ answers?: Record<string, Value>; /** an activity's own details */ values?: Record<string, Value> }): { trigger: Record<string, unknown>; pretend: CrmRecord | null } {
  const { type, config } = graph.trigger;
  const at = new Date().toISOString();
  const trigger: Record<string, unknown> = { at };
  if (type !== "schedule" && type !== "webhook") trigger.actor = { id: crm.me.id, name: crm.me.name, email: crm.me.email };
  if (type === "webhook") return { trigger: { ...trigger, body: on.body ?? {}, query: on.query ?? {} }, pretend: null };
  let pretend: CrmRecord | null = null;
  if (on.record) trigger.record = recordRef(on.record);
  if (on.entry) trigger.entry = entryRef(on.entry, on.record?.name);
  if (type === "value_changed" || type === "entry_updated") {
    const a = crm.attr(String(config.attributeId ?? "")), to = many(config.to).map(String);
    if (a) {
      const holder = a.listId ? on.entry : on.record, had = holder?.values[a.id] ?? null;
      const fits = !to.length || (Array.isArray(had) ? had : [had]).some((x) => to.includes(String(x)));
      const now: Value | null = fits ? had as Value | null : a.multi ? [to[0]!] : to[0]!;       // it waits for "Won": test it as if it had just become Won
      if (!fits && !a.listId && on.record) pretend = { ...on.record, values: { ...on.record.values, [a.id]: now } };
      const words = (v: Value | null) => (isEmpty(v) ? "" : formatValue(a, v, crm.evalCtx()));
      Object.assign(trigger, { new: words(now), newValue: now, old: fits ? "" : words(had as Value | null), oldValue: fits ? null : had });
    }
  }
  // kept as the server keeps them: an option by its words, a teammate by name
  if (type === "manual") { const got = checkAnswers(questionsOf(graph).map((x) => ({ ...x, required: false })), on.answers ?? {}, crm.members); trigger.answers = got.ok ? got.answers : {}; }
  if (type === "activity_logged") trigger.activity = { kindId: config.kindId ?? null, values: on.values ?? {} };
  for (const [k, v] of Object.entries(on.texts ?? {})) if (v.trim()) trigger[k] = v;
  return { trigger, pretend };
}

/** What a step was given: its settings with the values it had at the time, worked out from the run itself. */
export function stepInput(graph: WorkflowGraph, run: WorkflowRun, index: number, read: Read): Promise<Record<string, unknown>> {
  const s = run.steps[index], b = graph.blocks[s?.blockId];
  if (!b) return Promise.resolve({});
  const steps: Record<string, unknown> = {};
  for (const x of run.steps.slice(0, index)) steps[x.blockId] = x.ok ? x.output ?? {} : { ...(x.output as object | undefined), error: x.error };
  const scope = (ctx: TokenCtx) => ({ ctx, vars: { trigger: run.trigger, steps, run: { id: run.id, started_at: run.startedAt }, answers: run.trigger.answers ?? {}, activity: run.trigger.activity ?? {} } });
  return read((ctx) => {
    try { return resolveConfig(b, scope(ctx)); } catch (e) {
      // a value the attribute wouldn't take is often why it failed: show it as it was, not nothing
      const values = b.config.values;
      if (!values) throw e;
      return { ...resolveConfig({ ...b, config: { ...b.config, values: {} } }, scope(ctx)), values: resolveTokens(values, scope(ctx)) };
    }
  });
}
export type { EntryRef, RecordRef };
