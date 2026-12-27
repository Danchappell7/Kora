/* ============================================================
   KANBO CRM demo — what the `crm` function does on the server, done
   here so it can be seen working: email that "sends" to the outbox,
   sequences that move along, workflows that run block by block, and
   AI that answers from the demo's own records. Nothing leaves this
   browser, and the AI says it's a demo.
   ============================================================ */
import { matches } from "../../../supabase/functions/_shared/crm/filter";
import { afterSend, enrollSkip, SEND_LIMITS } from "../../../supabase/functions/_shared/crm/sequence";
import { commsFrom } from "../../../supabase/functions/_shared/crm/strength";
import { renderTokens, renderTokensHtml, senderVars, type EntryRef, type RecordRef, type TokenCtx } from "../../../supabase/functions/_shared/crm/tokens";
import type {
  AskContext, Attribute, CallTemplate, Comms, CommsPoint, CrmCall, CrmEntry, CrmRecord, Enrollment, FilterGroup, Id, Interaction, NameValue, OutboxItem, Strength, Value, Values, Workflow, WorkflowRun,
} from "../../../supabase/functions/_shared/crm/types";
import { entryRef, fifthNote, newRun, nextRun, recordRef, runGraph, triggerMatches, WorkflowError, type RunPorts, type Schedule } from "../../../supabase/functions/_shared/crm/workflow";
import { CrmError, type AskReply, type LiveEvent, type OutgoingEmail } from "./backend";
import { DemoDb, type DemoEvent } from "./demoDb";
import { demoPick, newId, type Space } from "./demoState";
import { demoProjects } from "./demoWave3";
import { textBlocks } from "./noteText";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_DEPTH = 5;
const refId = (v: unknown): Id | null => (v && typeof v === "object" && "$record" in v ? String((v as RecordRef).$record) : null);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : []);
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + Math.round(n) * 86_400_000).toISOString().slice(0, 10);
export const money = (n: number, currency: string): string => new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

export class DemoAutomation {
  private queue: DemoEvent[] = [];
  /** the run whose step is being done, and which run did what's queued */
  private doing: Id | null = null;
  private doneBy = new WeakMap<DemoEvent, Id>();
  private busy: Promise<void> | null = null;

  constructor(readonly db: DemoDb, private s: Space, private emit: (e: LiveEvent) => void, private opts: { sendDelayMs: number; replies: boolean }) {}

  /** how far ahead of the clock tick() is looking */
  private ahead = 0;
  private now() { return new Date(this.db.clock().getTime() + this.ahead); }
  private iso(ms = 0) { return new Date(this.now().getTime() + ms).toISOString(); }
  tokenCtx(): TokenCtx { return { ...this.db.ctx(), members: this.s.members, entry: (id) => this.s.entries.get(id) }; }
  changed(what: "automation" | "interactions", recordIds: Id[] = []): void {
    this.emit(what === "automation" ? { type: "automation" } : { type: "record_side", recordIds, what: "interactions" });
  }

  /* ============================== email ============================== */
  private emailsOf(r: CrmRecord): string[] { return this.db.attrsOf({ objectId: r.objectId }).filter((a) => a.type === "email").flatMap((a) => list(r.values[a.id])); }
  peopleAt(addresses: string[]): CrmRecord[] {
    const want = new Set(addresses.map((a) => a.toLowerCase()));
    return [...this.s.records.values()].filter((r) => this.emailsOf(r).some((e) => want.has(e)));
  }
  private blocked(address: string): boolean { const a = address.toLowerCase(); return this.s.settings.blockList.some((b) => a === b || a.endsWith(`@${b}`)); }

  queueEmail(m: OutgoingEmail, kind: OutboxItem["kind"], enrollmentId: Id | null = null): OutboxItem {
    const box = this.s.mailboxes.get(m.mailboxId);
    // a sequence may go from a teammate's, where they let you
    if (!box) throw new CrmError("CRM_NOT_FOUND", "That mailbox isn't in the CRM any more.");
    if (box.userId !== this.s.me.id && !(kind === "sequence" && box.senders?.includes(this.s.me.id))) throw new CrmError("CRM_FORBIDDEN", "Choose one of your own mailboxes to send from.");
    if (!box.enabled) throw new CrmError("CRM_INVALID", `${box.address} is switched off for the CRM. Turn it on in Settings, then send again.`);
    const to = m.to.map((x) => x.trim()).filter(Boolean);
    if (!to.length) throw new CrmError("CRM_INVALID", "Add someone to send it to.");
    for (const a of [...to, ...(m.cc ?? []), ...(m.bcc ?? [])]) {
      if (!EMAIL.test(a)) throw new CrmError("CRM_INVALID", `“${a}” isn't an email address.`);
      if (this.blocked(a)) throw new CrmError("CRM_INVALID", `${a} is on your blocklist, so Kanbo won't email it.`);
    }
    if (kind !== "single") for (const a of to) if (this.s.unsubscribes.has(a.toLowerCase())) throw new CrmError("CRM_INVALID", `${a} has unsubscribed.`);
    const today = this.iso(-86_400_000);
    if ([...this.s.outbox.values()].filter((o) => o.mailboxId === box.id && o.status === "sent" && (o.sentAt ?? "") > today).length >= SEND_LIMITS.perDay) throw new CrmError("CRM_LIMIT", `${box.address} has sent ${SEND_LIMITS.perDay} emails today, the most it can. Try again tomorrow.`);
    const record = m.recordId ? this.s.records.get(m.recordId) : undefined;
    const scope = { ctx: this.tokenCtx(), row: record ? { record, entry: null } : null, vars: senderVars(this.s.me) }, fill = (text: string) => renderTokens(text, scope).text;
    const item: OutboxItem = {
      id: newId(), workspaceId: this.s.ws, userId: this.s.me.id, mailboxId: box.id, kind, to, cc: m.cc ?? [], bcc: m.bcc ?? [], subject: fill(m.subject), body: fill(m.body),
      recordId: m.recordId ?? null, enrollmentId, threadId: m.threadId ?? null, status: "queued", sendAt: m.sendAt ?? this.iso(Math.max(0, Math.min(60_000, m.holdMs ?? 0))), sentAt: null, error: null, createdAt: this.db.stamp(),
      ...(m.html ? { html: renderTokensHtml(m.html, scope).html } : {}), ...(m.signatureId !== undefined ? { signatureId: m.signatureId } : {}), ...(m.attachments?.length ? { attachments: m.attachments } : {}), ...(m.fromAddress ? { fromAddress: m.fromAddress } : {}),
    };
    this.s.outbox.set(item.id, item);
    this.changed("automation");
    return item;
  }

  private send(item: OutboxItem, at: Date): void {
    const threadId = item.threadId ?? `demo-${item.id}`;
    const sentAt = at.toISOString();
    // its words are kept only until it goes
    const { html: _html, attachments: files, ...kept } = item;
    this.s.outbox.set(item.id, { ...kept, body: "", status: "sent", sentAt, threadId });
    for (const f of files ?? []) this.s.blobs.delete(f.id);
    const box = this.s.mailboxes.get(item.mailboxId)!;
    const people = this.peopleAt([...item.to, ...item.cc]);
    this.logEmail({ direction: "out", at: sentAt, title: item.subject, threadId, box: box.id, people, participants: [{ email: box.address, name: this.s.me.name, role: "from" }, ...item.to.map((email) => ({ email, name: people.find((p) => this.emailsOf(p).includes(email.toLowerCase()))?.name ?? "", role: "to" as const }))], text: item.body });
  }
  private logEmail(q: { direction: "in" | "out"; at: string; title: string; threadId: string; box: Id; people: CrmRecord[]; participants: Interaction["participants"]; text: string }): void {
    const id = newId(), recordIds = this.withCompanies(q.people);
    this.s.interactions.set(id, {
      id, workspaceId: this.s.ws, kind: "email", direction: q.direction, at: q.at, endsAt: null, title: q.title, body: null, outcome: null, userId: this.s.me.id,
      share: this.s.mailboxes.get(q.box)?.share ?? "metadata", threadId: q.threadId, mailboxId: q.box, participants: q.participants, recordIds, createdAt: this.db.stamp(),
    });
    this.s.threads.set(id, [{ from: q.direction === "out" ? "us" : "them", text: q.text, hoursAfter: 0 }]);
    this.refreshComms(recordIds);
    this.changed("interactions", recordIds);
  }
  /** People, and the companies they work at. */
  private withCompanies(people: CrmRecord[]): Id[] {
    const ids = new Set<Id>();
    for (const p of people) { ids.add(p.id); const a = this.db.bySlug(p.objectId, "company"); if (a) list(p.values[a.id]).forEach((x) => ids.add(x)); }
    return [...ids];
  }
  /** First, last and next contact, and how strong the connection is. */
  refreshComms(recordIds: Id[]): void {
    const now = this.now();
    for (const id of new Set(recordIds)) {
      const r = this.s.records.get(id);
      if (r) this.db.writeQuiet(id, { comms: demoComms([...this.s.interactions.values()].filter((i) => i.recordIds.includes(id)), now) });
    }
  }

  /* ============================== sequences ============================== */
  enroll(sequenceId: Id, recordIds: Id[], mailboxId: Id): { enrolled: Enrollment[]; skipped: { recordId: Id; reason: string }[] } {
    const q = this.s.sequences.get(sequenceId);
    if (!q) throw new CrmError("CRM_NOT_FOUND", "That sequence isn't there any more.");
    if (!q.published) throw new CrmError("CRM_INVALID", `Publish ${q.name} before enrolling anyone.`);
    if (!q.enabled) throw new CrmError("CRM_INVALID", `${q.name} is paused. Turn it on, then enrol people.`);
    const box = this.s.mailboxes.get(mailboxId);
    if (!recordIds.length) throw new CrmError("CRM_INVALID", "Choose some people first.");
    if (!box) throw new CrmError("CRM_NOT_FOUND", "That mailbox isn't in the CRM any more.");
    if (box.userId !== this.s.me.id && !box.senders?.includes(this.s.me.id)) throw new CrmError("CRM_FORBIDDEN", "Choose one of your own mailboxes to send from, or a teammate's that they've shared with you.");
    const enrolled: Enrollment[] = [], skipped: { recordId: Id; reason: string }[] = [];
    const team = new Set(this.s.members.map((m) => m.email.toLowerCase()));
    for (const recordId of [...new Set(recordIds)]) {
      const r = this.s.records.get(recordId), email = r ? this.emailsOf(r)[0] ?? null : null;
      const mine = [...this.s.enrollments.values()].filter((e) => e.email === email || e.recordId === recordId);
      const reason = enrollSkip({
        email, teammate: !!email && team.has(email), unsubscribed: !!email && this.s.unsubscribes.has(email), blocked: !!email && this.blocked(email),
        bounced: mine.some((e) => e.status === "bounced"), active: mine.some((e) => e.sequenceId === sequenceId && (e.status === "active" || e.status === "paused")),
      });
      if (reason) { skipped.push({ recordId, reason }); continue; }
      const e: Enrollment = {
        id: newId(), workspaceId: this.s.ws, sequenceId, recordId, email: email!, userId: this.s.me.id, mailboxId, status: "active", step: 0,
        // the demo doesn't wait for the sending window to show the first email go
        nextAt: this.iso(enrolled.length * 1500), version: q.published.version, threadId: null, createdAt: this.db.stamp(), endedAt: null, error: null,
      };
      this.s.enrollments.set(e.id, e); enrolled.push(e);
    }
    this.changed("automation");
    return { enrolled, skipped };
  }

  private stepEnrollment(e: Enrollment, at: Date): void {
    const q = this.s.sequences.get(e.sequenceId);
    const p = q?.published;
    if (!q || !p || !q.enabled) return;
    const step = p.steps[e.step];
    if (!e.mailboxId) return;
    if (!step) { this.s.enrollments.set(e.id, { ...e, status: "finished", nextAt: null, endedAt: at.toISOString() }); return; }
    if (this.s.unsubscribes.has(e.email)) { this.s.enrollments.set(e.id, { ...e, status: "unsubscribed", nextAt: null, endedAt: at.toISOString() }); return; }
    const threadId = step.reply && e.threadId ? e.threadId : `demo-seq-${e.id}-${e.step}`;
    try {
      const item = this.queueEmail({ mailboxId: e.mailboxId, to: [e.email], subject: step.subject || `Re: ${p.steps[0]!.subject}`, body: `${step.body}\n\n${this.s.settings.unsubscribeText}`, ...(step.html ? { html: step.html } : {}), recordId: e.recordId, threadId }, "sequence", e.id);
      this.send(item, at);
      this.s.enrollments.set(e.id, { ...e, ...afterSend(e, p.steps, p.settings, at), threadId });
    } catch (x) {
      this.s.enrollments.set(e.id, { ...e, status: "failed", nextAt: null, endedAt: at.toISOString(), error: x instanceof CrmError ? x.message : "The email couldn't be sent." });
    }
  }
  /** One in three answers a while after an email: replying takes them out of the sequence, always. */
  private pretendReplies(at: Date): void {
    for (const e of this.s.enrollments.values()) {
      if (e.status !== "active" || e.step === 0 || demoPick(`${e.id}:${e.recordId}`, 3) !== 0) continue;
      const last = [...this.s.outbox.values()].filter((o) => o.enrollmentId === e.id && o.sentAt).sort((a, b) => (a.sentAt! < b.sentAt! ? 1 : -1))[0];
      if (!last || at.getTime() - Date.parse(last.sentAt!) < 20_000 || Date.parse(last.sentAt!) < at.getTime() - 3_600_000) continue;
      const person = this.s.records.get(e.recordId), box = e.mailboxId ? this.s.mailboxes.get(e.mailboxId) : undefined;
      if (!person || !box) continue;
      this.logEmail({ direction: "in", at: at.toISOString(), title: `Re: ${last.subject}`, threadId: last.threadId ?? `demo-${last.id}`, box: box.id, people: [person], participants: [{ email: e.email, name: person.name, role: "from" }, { email: box.address, name: this.s.me.name, role: "to" }], text: "Thanks for getting in touch. Could you send over some times next week?" });
      this.s.enrollments.set(e.id, { ...e, status: "replied", nextAt: null, endedAt: at.toISOString() });
      this.db.notice({ userId: e.userId, kind: "sequence", title: `${person.name} replied`, body: `They've left ${this.s.sequences.get(e.sequenceId)?.name ?? "the sequence"}.`, link: this.db.link(person), actor: null });
    }
  }

  /* ============================== workflows ============================== */
  happened(e: DemoEvent): void { if (e.depth > MAX_DEPTH) return; this.queue.push(e); if (this.doing) this.doneBy.set(e, this.doing); }
  /** The fifth in a row starts nothing more, and says so. */
  private stopHere(id: Id | undefined, next: Workflow): void {
    const r = id ? this.s.runs.get(id) : undefined;
    if (r && !r.note) { this.s.runs.set(r.id, { ...r, note: fifthNote(next.id === r.workflowId ? null : `"${next.name}"`) }); this.changed("automation"); }
  }

  private triggersFor(e: DemoEvent): { w: Workflow; trigger: Record<string, unknown> }[] {
    const out: { w: Workflow; trigger: Record<string, unknown> }[] = [];
    const at = this.iso(), member = "actor" in e ? this.s.members.find((m) => m.id === e.actor) : undefined;
    const base = { at, actor: member ? { id: member.id, name: member.name, email: member.email } : null, depth: e.depth };
    const text = (a: Attribute | undefined, v: unknown) => { const one = (x: unknown) => a?.config.options?.find((o) => o.id === x)?.title ?? (typeof x === "object" && x && "full" in x ? (x as NameValue).full : String(x)); return v == null ? null : Array.isArray(v) ? v.map(one).join(", ") : typeof v === "string" || typeof v === "object" ? one(v) : v; };
    for (const w of this.s.workflows.values()) {
      const t = w.published?.trigger;
      if (!w.enabled || !t || t.type !== e.type) continue;
      const c = t.config;
      if ("recordIds" in e) {
        for (const id of e.recordIds) { const r = this.s.records.get(id); if (r && (!c.objectId || c.objectId === r.objectId) && (!c.kindId || c.kindId === e.data.kindId)) out.push({ w, trigger: { ...base, ...e.data, record: recordRef(r) } }); }
      } else if ("entry" in e) {
        if (c.listId !== e.entry.listId || (c.attributeId && c.attributeId !== e.attributeId)) continue;
        const a = this.s.attributes.get(e.attributeId ?? "");
        out.push({ w, trigger: { ...base, entry: entryRef(e.entry, e.record.name), record: recordRef(e.record), ...(e.attributeId ? { old: text(a, e.old), new: text(a, e.new), oldValue: e.old ?? null, newValue: e.new ?? null } : {}) } });
      } else if ("record" in e) {
        if (c.objectId !== e.record.objectId || (e.type === "value_changed" && c.attributeId !== e.attributeId)) continue;
        const a = e.type === "value_changed" ? this.s.attributes.get(e.attributeId) : undefined;
        out.push({ w, trigger: { ...base, record: recordRef(e.record), ...(e.type === "value_changed" ? { old: text(a, e.old), new: text(a, e.new), oldValue: e.old, newValue: e.new } : {}) } });
      }
    }
    return out;
  }

  private read: RunPorts["read"] = async (fn) => fn(this.tokenCtx());

  async start(w: Workflow, trigger: Record<string, unknown>): Promise<WorkflowRun> {
    const run = newRun({ id: newId(), workspaceId: this.s.ws, workflowId: w.id, version: w.version, trigger, now: this.iso() });
    this.s.runs.set(run.id, run);
    this.changed("automation");
    return this.go(run, w);
  }
  /** Carry on a run on the version it started with, if that's still known. */
  async carryOn(run: WorkflowRun, w: Workflow, graph = w.published): Promise<WorkflowRun> { return graph ? this.go(run, { ...w, published: graph }) : run; }
  private async go(run: WorkflowRun, w: Workflow): Promise<WorkflowRun> {
    const depth = Number(run.trigger.depth ?? 0) + 1;
    const ports: RunPorts = {
      now: () => this.now(), read: this.read,
      save: async (r) => { if (this.s.runs.get(r.id)?.status === "cancelled") return false; this.s.runs.set(r.id, structuredClone(r)); if (!r.waitingFor) this.closeQuestion(r.id, "expired"); this.changed("automation"); return true; },
      perform: async (b, c, meta) => { this.db.depth = depth; this.doing = run.id; try { return { output: b.type === "approval" ? this.question(b.id, c, meta, w) : await this.perform(b.type, c) }; } catch (e) { if (e instanceof CrmError) throw new WorkflowError(e.message); throw e; } finally { this.db.depth = 0; this.doing = null; } },
    };
    return runGraph(run, w.published!, ports);
  }

  /** A question for up to ten people: the first answer counts. */
  private question(blockId: Id, c: Record<string, unknown>, meta: { runId: Id }, w: Workflow): Record<string, unknown> {
    const s = this.s, askedIds = [...new Set(list(c.askIds))].filter((id) => s.members.some((m) => m.id === id && m.role !== "guest")).slice(0, 10), question = String(c.question ?? "").trim().slice(0, 500);
    if (!askedIds.length) throw new WorkflowError("There's nobody to ask. Choose who can answer.");
    for (const userId of askedIds) this.db.notice({
      userId, kind: "workflow", title: question.slice(0, 300), body: `From the workflow "${w.name}". Choose an answer to let it carry on.`, link: w.createdBy === userId || !w.access || this.db.level({ access: w.access }, s.members.find((m) => m.id === userId)) ? `/crm/workflows/${w.id}/runs?run=${meta.runId}` : "/crm", actor: null,
      action: { kind: "approval", runId: meta.runId, blockId, question, choices: c.choices as { id: string; label: string }[], state: "open" },
    });
    return { askedIds };
  }
  /** Answered, or nobody can answer it any more (none came in time, or the run was stopped): its notices stop offering the choices. */
  closeQuestion(runId: Id, how: { by: Id; choice: string } | "expired" | "cancelled"): void {
    for (const n of [...this.s.notices.values()]) if (n.action?.kind === "approval" && n.action.runId === runId && n.action.state === "open") this.s.notices.set(n.id, { ...n, action: { ...n.action, ...(typeof how === "string" ? { state: how } : { ...how, state: "answered" as const }) } });
  }

  private async perform(type: string, c: Record<string, unknown>): Promise<Record<string, unknown>> {
    const db = this.db, s = this.s, me = s.me.id;
    const need = (v: unknown = c.record): CrmRecord => { const r = s.records.get(refId(v) ?? ""); if (!r) throw new WorkflowError("There's no record for this step."); return r; };
    const rows = (objectId: Id) => [...s.records.values()].filter((r) => r.objectId === objectId).map((record) => ({ record, entry: null as CrmEntry | null }));
    const cap = (n: unknown) => Math.max(1, Math.min(250, Number(n ?? 25) || 25));
    switch (type) {
      case "create_record": return { record: recordRef(db.saveRecords(String(c.objectId), [{ values: c.values as Values }], "workflow", me).saved[0]!) };
      case "update_record": {
        const r = need(), values = { ...(c.values as Values) };
        if (c.mode === "add" || c.mode === "remove") for (const [k, v] of Object.entries(values)) if (s.attributes.get(k)?.multi) { const has = list(r.values[k]); values[k] = c.mode === "add" ? [...new Set([...has, ...list(v)])] : has.filter((x) => !list(v).includes(x)); }
        return { record: recordRef(db.saveRecords(r.objectId, [{ id: r.id, values }], "workflow", me).saved[0]!) };
      }
      case "upsert_record": {
        const got = db.upsert(String(c.objectId), String(c.matchId), "both", [{ values: c.values as Values }], "workflow")[0]!;
        if (!got.id) throw new WorkflowError(got.error ?? "That record couldn't be saved.");
        return { record: recordRef(s.records.get(got.id)!), created: got.outcome === "created" };
      }
      case "find_records": { const ctx = db.ctx(), all = rows(String(c.objectId)).filter((r) => matches(r, c.filter as FilterGroup | null, ctx)), found = all.slice(0, cap(c.limit)).map((r) => recordRef(r.record)); return { records: found, first: found[0] ?? null, count: found.length, total: all.length }; }
      case "add_to_list": {
        const r = need(), had = [...s.entries.values()].find((e) => e.listId === c.listId && e.recordId === r.id);
        if (had && c.once !== false) return { entry: entryRef(had, r.name), added: false };
        return { entry: entryRef(db.saveEntries(String(c.listId), [{ recordId: r.id, values: (c.values ?? {}) as Values }], "workflow", me)[0]!, r.name), added: true };
      }
      case "update_entry": {
        const ref = c.record as EntryRef | RecordRef | null, e = ref && "$entry" in ref ? s.entries.get(ref.$entry) : [...s.entries.values()].find((x) => x.listId === c.listId && x.recordId === refId(ref));
        if (!e) throw new WorkflowError("That record isn't in the list.");
        return { entry: entryRef(db.saveEntries(e.listId, [{ id: e.id, values: c.values as Values }], "workflow", me)[0]!) };
      }
      case "remove_from_list": { const r = need(), mine = [...s.entries.values()].filter((e) => e.listId === c.listId && e.recordId === r.id); db.deleteEntries(mine.map((e) => e.id)); return { count: mine.length }; }
      case "find_entries": { const found = [...s.entries.values()].filter((e) => e.listId === c.listId).flatMap((entry) => { const record = s.records.get(entry.recordId); return record && matches({ record, entry }, c.filter as FilterGroup | null, db.ctx()) ? [entryRef(entry, record.name)] : []; }).slice(0, cap(c.limit)); return { entries: found, first: found[0] ?? null, count: found.length }; }
      case "create_task": {
        const rid = refId(c.record), from = c.dueFrom as { attributeId?: Id; days?: number } | null | undefined, held = from?.attributeId && rid ? s.records.get(rid)?.values[from.attributeId] : undefined;
        const projectId = String(c.projectId ?? "") || "p-crm";
        if (projectId !== "p-crm" && !demoProjects(s).some((p) => p.id === projectId)) throw new WorkflowError("The project for this task isn't there any more.");
        const due = typeof held === "string" ? addDays(held.slice(0, 10), Number(from!.days ?? 0)) : c.dueDays === null || c.dueDays === undefined ? null : addDays(this.now().toLocaleDateString("en-CA"), Number(c.dueDays));
        // one each: a task belongs to one person
        const people = list(c.assignee).slice(0, 20), made = (people.length ? people : [null]).map((assigneeId) => {
          const id = newId();
          s.tasks.set(id, { id, title: String(c.title), done: false, dueDate: due, assigneeId, createdBy: me, createdAt: db.stamp(), completedAt: null, projectId, recordIds: rid ? [rid] : [] });
          if (assigneeId) db.notice({ userId: assigneeId, kind: "assigned", title: `New task: ${String(c.title)}`, link: `/crm/tasks/${id}`, actor: null });
          return id;
        });
        this.emit({ type: "record_side", recordIds: rid ? [rid] : [], what: "tasks" });
        return { task: made[0]!, title: String(c.title), due };
      }
      case "find_tasks": {
        const rid = refId(c.recordId) ?? (typeof c.recordId === "string" && c.recordId ? c.recordId : null), who = list(c.assigneeId)[0], today = db.today(), week = addDays(today, 7);
        const due = (d: string | null) => !c.due || (c.due === "none" ? !d : !!d && (c.due === "overdue" ? d < today : c.due === "today" ? d === today : d >= today && d <= week));
        const all = [...s.tasks.values()].filter((t) => t.done === (c.done === true) && (!rid || t.recordIds.includes(rid)) && (!who || t.assigneeId === who) && due(t.dueDate));
        return { tasks: all.slice(0, Math.max(1, Math.min(100, Number(c.limit ?? 25) || 25))).map((t) => ({ id: t.id, title: t.title, due: t.dueDate, assignee: t.assigneeId })), count: all.length };
      }
      case "update_task": {
        const t = s.tasks.get(String(c.taskId ?? ""));
        if (!t) throw new WorkflowError("That task isn't there any more.");
        const done = typeof c.done === "boolean" ? c.done : t.done;
        s.tasks.set(t.id, { ...t, ...(c.title ? { title: String(c.title) } : {}), ...(c.dueDate ? { dueDate: String(c.dueDate).slice(0, 10) } : {}), ...(list(c.assigneeId)[0] ? { assigneeId: list(c.assigneeId)[0]! } : {}), done, completedAt: done ? t.completedAt ?? db.today() : null });
        this.emit({ type: "record_side", recordIds: t.recordIds, what: "tasks" });
        return { task: t.id };
      }
      case "email_team": {
        const to = list(c.userIds).filter((u) => s.members.some((m) => m.id === u && m.role !== "guest")).slice(0, 20);
        if (!to.length) throw new WorkflowError("Choose who to email.");
        for (const userId of to) db.notice({ userId, kind: "workflow", title: String(c.subject ?? ""), body: String(c.body ?? "").slice(0, 200), actor: null });
        return { sent: to.length };
      }
      case "web_research": {
        const r = s.records.get(refId(c.recordId) ?? refId(c.record) ?? String(c.recordId ?? ""));
        if (!s.settings.aiWeb) throw new WorkflowError("Web research is off. An admin can turn it on in Settings.");
        return { text: `This is an example answer${r ? ` about ${r.name}` : ""}. The demo doesn't look anything up.`, sources: [{ title: "Example source", url: "https://example.com" }] };
      }
      case "complete_task": {
        const rid = refId(c.record), hit = [...s.tasks.values()].filter((t) => !t.done && (c.which === "record" ? !!rid && t.recordIds.includes(rid) : t.id === c.task));
        hit.forEach((t) => s.tasks.set(t.id, { ...t, done: true, completedAt: db.today() }));
        if (hit.length) this.emit({ type: "record_side", recordIds: hit.flatMap((t) => t.recordIds), what: "tasks" });
        return { count: hit.length };
      }
      case "create_note": {
        const r = need(), id = newId(), text = String(c.body ?? ""), at = db.stamp();
        s.notes.set(id, { id, workspaceId: s.ws, recordId: r.id, linkedIds: [], title: String(c.title), body: textBlocks(text), text, pinned: false, interactionId: null, createdBy: me, createdAt: at, updatedAt: at });
        this.emit({ type: "record_side", recordIds: [r.id], what: "notes" });
        return { note: id };
      }
      case "log_activity": { const r = need(); return { activity: this.logActivity({ kind: c.kind === "call" ? "call" : "other", at: this.iso(), title: String(c.title), body: String(c.body ?? ""), outcome: c.outcome ? String(c.outcome) : null, recordIds: [r.id] }).id }; }
      case "notify": case "celebrate": {
        const to = list(c.to).length ? list(c.to) : type === "celebrate" ? s.members.filter((m) => m.role !== "guest").map((m) => m.id) : [], r = s.records.get(refId(c.record) ?? "");
        for (const userId of to) db.notice({ userId, kind: "workflow", title: String(c.title ?? c.message ?? ""), body: String(c.body ?? ""), link: `${r ? db.link(r) : "/crm"}${type === "celebrate" ? "?celebrate=1" : ""}`, actor: null });
        return { count: to.length };
      }
      case "send_email": { const item = this.queueEmail({ mailboxId: String(c.mailboxId), to: list(c.to).flatMap((x) => x.split(/[,;]\s*/)), cc: c.cc ? String(c.cc).split(/[,;]\s*/) : [], subject: String(c.subject), body: String(c.body), recordId: refId(c.record) }, "single"); return { email: item.id, to: item.to.join(", ") }; }
      case "enroll": { const r = need(), got = this.enroll(String(c.sequenceId), [r.id], String(c.mailboxId)); return { enrolled: got.enrolled.length > 0, reason: got.skipped[0]?.reason ?? "" }; }
      case "exit_sequence": { const r = need(), hit = [...s.enrollments.values()].filter((e) => e.recordId === r.id && (e.status === "active" || e.status === "paused") && (!c.sequenceId || e.sequenceId === c.sequenceId)); hit.forEach((e) => s.enrollments.set(e.id, { ...e, status: "exited", nextAt: null, endedAt: this.iso() })); return { count: hit.length }; }
      case "ai_prompt": { const r = s.records.get(refId(c.record) ?? ""); const text = r ? this.describe(r) : "This is an example answer from the demo."; return c.output === "number" ? { text: "42", value: 42 } : c.output === "boolean" ? { text: "Yes", value: true } : { text, value: text }; }
      case "ai_classify": { const labels = (Array.isArray(c.labels) ? c.labels : []).map((l) => (typeof l === "string" ? l : String((l as { title?: string }).title ?? (l as { label?: string }).label ?? ""))).filter(Boolean), input = String(c.input ?? "").toLowerCase(); const label = labels.find((l) => input.includes(l.toLowerCase())) ?? labels[demoPick(input, Math.max(1, labels.length))] ?? ""; return { label, reason: "Picked by the demo from the words in the text." }; }
      case "ai_summarize": { const r = s.records.get(refId(c.record) ?? ""); return { text: r ? this.summary(r) : String(c.text ?? "").split(/(?<=[.!?])\s/).slice(0, 2).join(" ") }; }
      case "enrich": { const r = need(), done = this.enrich([r.id]).done > 0; return { record: recordRef(s.records.get(r.id)!), found: done }; }
      case "round_robin": {
        const between = list(c.members), key = between.join(","), turn = s.turns.get(key) ?? 0, user = between[turn % Math.max(1, between.length)];
        if (!user) throw new WorkflowError("Choose who takes turns.");
        s.turns.set(key, turn + 1);
        return { user, name: db.memberName(user) };
      }
      case "http_request": return { status: 200, json: { ok: true, demo: true }, body: "{\"ok\":true,\"demo\":true}" };
      case "slack_message": return {};
      default: throw new WorkflowError("The demo can't run this step.");
    }
  }

  /** Runs whatever is waiting: events that start workflows, runs whose wait is over, emails due, sequence steps due. */
  async work(until = this.now()): Promise<void> {
    if (this.busy) await this.busy;
    this.busy = this.doWork(until).finally(() => { this.busy = null; });
    await this.busy;
  }
  private async doWork(until: Date): Promise<void> {
    // looking ahead (tests, "what would happen tomorrow"): what runs is dated then, not now
    this.ahead = Math.max(0, until.getTime() - this.db.clock().getTime());
    try {
      await this.runSchedules(until);
      for (let round = 0; round < 20; round++) {
        for (let guard = 0; this.queue.length && guard < 500; guard++) {
          const e = this.queue.shift()!;
          for (const { w, trigger } of this.triggersFor(e)) if (await triggerMatches(w.published!, trigger, this.read)) { if (e.depth < MAX_DEPTH) await this.start(w, trigger); else this.stopHere(this.doneBy.get(e), w); }
        }
        for (const run of [...this.s.runs.values()]) if (run.status === "waiting" && run.resumeAt && Date.parse(run.resumeAt) <= until.getTime()) {
          const w = this.s.workflows.get(run.workflowId);
          if (w?.published && w.enabled) await this.go(run, w);
        }
        let moved = false;
        for (const e of [...this.s.enrollments.values()]) if (e.status === "active" && e.nextAt && Date.parse(e.nextAt) <= until.getTime()) { this.stepEnrollment(e, this.now()); moved = true; }
        for (const o of [...this.s.outbox.values()]) {
          if (o.status === "queued" && Date.parse(o.sendAt) + this.opts.sendDelayMs <= until.getTime()) { this.send(o, this.now()); moved = true; }
        }
        if (moved) this.changed("automation");
        if (!this.queue.length) break; // nothing that happened sets anything else off
      }
      if (this.opts.replies) this.pretendReplies(this.now());
    } finally { this.ahead = 0; }
  }
  /** Workflows that start by the clock. */
  private seenTo = 0;
  private async runSchedules(until: Date): Promise<void> {
    const from = this.seenTo || this.db.clock().getTime() - 1000;
    this.seenTo = Math.max(this.seenTo, until.getTime());
    for (const w of [...this.s.workflows.values()]) {
      const t = w.published?.trigger;
      if (!w.enabled || t?.type !== "schedule") continue;
      const c = t.config as unknown as Schedule, at = nextRun(c, c.timezone ?? "Europe/London", new Date(Math.max(from, Date.parse(w.updatedAt))));
      if (at && at <= until) await this.start(w, { type: "schedule", at: at.toISOString(), scheduledFor: at.toISOString(), actor: null, depth: 0 });
    }
  }

  /* ============================== activity ============================== */
  logActivity(a: { kind: "call" | "meeting" | "other"; at: string; title: string; body: string; outcome: string | null; recordIds: Id[] }, more: Partial<Interaction> = {}): Interaction {
    if (!a.title.trim()) throw new CrmError("CRM_REQUIRED", "Give it a title.");
    a.recordIds.forEach((id) => this.db.record(id, 2));
    const id = newId(), recordIds = [...new Set([...a.recordIds, ...this.withCompanies(a.recordIds.map((x) => this.s.records.get(x)!).filter(Boolean))])];
    const i: Interaction = { id, workspaceId: this.s.ws, kind: a.kind, direction: null, at: a.at, endsAt: null, title: a.title.trim(), body: a.body || null, outcome: a.outcome, userId: this.s.me.id, share: "full", threadId: null, mailboxId: null, participants: [], recordIds, createdAt: this.db.stamp() };
    Object.assign(i, more);
    this.s.interactions.set(id, i);
    this.refreshComms(recordIds);
    this.changed("interactions", recordIds);
    if (a.kind === "call") this.db.event({ type: "call_logged", recordIds: a.recordIds, data: { title: i.title, outcome: a.outcome, text: a.body }, actor: this.s.me.id, depth: this.db.depth });
    else this.db.event({ type: "activity_logged", recordIds: a.recordIds, data: { title: i.title, text: a.body, kindId: i.kindId ?? null, values: i.kindValues ?? {}, interactionId: i.id }, actor: this.s.me.id, depth: this.db.depth });
    return i;
  }

  /* ============================== AI, from the demo's own records ============================== */
  private get(r: CrmRecord, slug: string): Value | null { const a = this.db.bySlug(r.objectId, slug); return a ? r.values[a.id] ?? null : null; }
  private titles(r: CrmRecord, slug: string): string { const a = this.db.bySlug(r.objectId, slug); return list(a && r.values[a.id]).map((x) => a!.config.options?.find((o) => o.id === x)?.title ?? x).join(", "); }
  private linked(r: CrmRecord, slug: string): CrmRecord[] { return list(this.get(r, slug)).map((id) => this.s.records.get(id)).filter((x): x is CrmRecord => !!x); }
  private stageOf(d: CrmRecord) { const a = this.db.bySlug(d.objectId, "stage"); return a?.config.options?.find((o) => o.id === d.values[a.id]); }

  private describe(r: CrmRecord): string {
    const slug = this.s.objects.get(r.objectId)?.slug;
    if (slug === "companies") { const text = this.get(r, "description"); return typeof text === "string" ? text : `${r.name} is a ${(this.titles(r, "categories") || "growing").toLowerCase()} business.`; }
    if (slug === "people") { const c = this.linked(r, "company")[0]; return `${r.name}${this.get(r, "job_title") ? ` is ${String(this.get(r, "job_title"))}` : ""}${c ? ` at ${c.name}` : ""}.`; }
    return `${r.name || "This record"} has ${Object.keys(r.values).length} details filled in.`;
  }
  summary(r: CrmRecord): string {
    const slug = this.s.objects.get(r.objectId)?.slug, cur = this.s.settings.currency, out: string[] = [this.describe(r)];
    const when = (p: CommsPoint | undefined) => p && new Date(p.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
    if (slug === "companies" || slug === "people") {
      const deals = this.linked(r, "associated_deals"), open = deals.filter((d) => this.stageOf(d)?.outcome === "open"), won = deals.filter((d) => this.stageOf(d)?.outcome === "won");
      const total = (ds: CrmRecord[]) => ds.reduce((n, d) => n + (Number(this.get(d, "value")) || 0), 0);
      if (open.length) out.push(`${open.length === 1 ? `One deal is open (${open[0]!.name}, ${money(total(open), cur)}, ${this.stageOf(open[0]!)!.title.toLowerCase()})` : `${open.length} deals are open, worth ${money(total(open), cur)}`}.`);
      if (won.length) out.push(`${won.length === 1 ? "One deal has" : `${won.length} deals have`} been won, worth ${money(total(won), cur)}.`);
      if (!deals.length) out.push("There are no deals yet.");
    } else if (slug === "deals") {
      const st = this.stageOf(r), c = this.linked(r, "associated_company")[0];
      if (st) out[0] = `${r.name}${c ? ` with ${c.name}` : ""} is at ${st.title}${this.get(r, "value") ? `, worth ${money(Number(this.get(r, "value")), cur)}` : ""}.`;
      if (this.get(r, "close_date")) out.push(`It's expected to close on ${new Date(`${String(this.get(r, "close_date"))}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.`);
    }
    const last = when(r.comms?.last), next = when(r.comms?.next), who = r.comms?.last?.userId ? this.db.memberName(r.comms.last.userId) : null;
    if (last) out.push(`Last contact was on ${last}${who ? `, with ${who}` : ""}.`);
    if (next) out.push(`The next meeting is on ${next}.`);
    const note = [...this.s.notes.values()].filter((n) => n.recordId === r.id).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
    if (note?.text) out.push(`Latest note: ${note.text.split("\n")[0]!.slice(0, 160)}`);
    return `${out.join(" ")}\n\nDemo summary, put together from this record rather than written by AI.`;
  }

  enrich(ids: Id[]): { done: number; skipped: number } {
    let done = 0, skipped = 0;
    for (const id of ids) {
      const r = this.db.record(id, 2), values: Values = {};
      for (const a of this.db.attrsOf({ objectId: r.objectId })) {
        if (!a.config.enrich || a.archived || r.values[a.id] != null) continue;
        const pick = <T,>(xs: T[]) => xs[demoPick(`${r.name}:${a.slug}`, xs.length)]!, handle = r.name.toLowerCase().replace(/[^a-z0-9]+/g, "");
        const v = { description: `${r.name} is a ${this.titles(r, "categories").toLowerCase() || "specialist"} business based in the UK (example text from the demo).`, categories: [pick((a.config.options ?? []).map((o) => o.id))], primary_location: { city: pick(["London", "Manchester", "Bristol", "Leeds", "Edinburgh"]), country: "GB" }, linkedin: `https://linkedin.example/${handle}`, employee_range: pick((a.config.options ?? []).map((o) => o.id)), foundation_date: `${pick([2009, 2012, 2015, 2018, 2020])}-01-01`, job_title: pick(["Marketing Director", "Head of Operations", "Founder"]) }[a.config.enrich as string];
        if (v !== undefined && !(Array.isArray(v) && v[0] === undefined)) values[a.id] = v as Value;
      }
      if (!Object.keys(values).length) { skipped++; continue; }
      this.db.saveRecords(r.objectId, [{ id, values }], "enrichment"); done++;
    }
    return { done, skipped };
  }

  aiValue(a: Attribute, r: CrmRecord): Value | null {
    const options = a.config.options ?? [];
    if (a.type === "select" && options.length) { const words = JSON.stringify(r.values).toLowerCase(); const o = options.find((x) => words.includes(x.title.toLowerCase())) ?? options[demoPick(`${r.id}:${a.id}`, options.length)]!; return a.multi ? [o.id] : o.id; }
    if (a.type === "number") return 1 + demoPick(`${r.id}:${a.id}`, 10);
    if (a.type === "checkbox") return demoPick(`${r.id}:${a.id}`, 2) === 0;
    return a.type === "text" ? this.describe(r) : null;
  }

  draftEmail(q: { recordId?: Id; instruction: string; subject?: string; body?: string }): { subject: string; body: string } {
    const r = q.recordId ? this.s.records.get(q.recordId) : undefined, name = r && this.get(r, "name"), first = name && typeof name === "object" && "first" in name ? name.first : "there";
    const ask = q.instruction.trim().replace(/[.\s]+$/, "") || "following up on our last conversation";
    if (q.body?.trim() && /short|brief|trim/i.test(ask)) return { subject: q.subject || "Quick follow up", body: q.body.split(/(?<=[.!?])\s+/).slice(0, 3).join(" ") };
    const company = r ? this.linked(r, "company")[0]?.name ?? "" : "";
    return {
      subject: q.subject?.trim() || (company ? `A quick word about ${company}` : "A quick word"),
      body: `Hi ${first},\n\nI hope the week's going well. I wanted to get in touch about ${ask.charAt(0).toLowerCase()}${ask.slice(1)}.\n\nWould a short call later this week suit you? I'm free on Thursday morning or any time on Friday.\n\nBest wishes,\n${this.s.me.name.split(" ")[0]}\n\n(Example draft from the demo.)`,
    };
  }
  summarizeCall(c: CrmCall, template?: CallTemplate): Pick<CrmCall, "summary" | "actions"> {
    const lines = c.transcript.split(/\n+/).map((l) => l.replace(/^\s*(\[?\d+:\d+\]?)?\s*[^:]{1,40}:\s*/, "").trim()).filter(Boolean);
    const actions = lines.filter((l) => /\b(I'll|we'll|I will|we will|send|by (monday|tuesday|wednesday|thursday|friday))\b/i.test(l)).slice(0, 4);
    return { summary: lines.length ? `${lines.slice(0, 2).join(" ").slice(0, 400)}\n\nExample summary from the demo${template ? `, written with “${template.name}”` : ""}.` : "There's no transcript to summarise yet.", actions };
  }

  ask(messages: { role: "user" | "assistant"; text: string }[], context: AskContext | null = null): AskReply {
    if (!messages.length || messages[messages.length - 1]!.role !== "user" || !messages[messages.length - 1]!.text.trim()) throw new CrmError("CRM_INVALID", "Ask a question first.");
    const s = this.s, cur = s.settings.currency, q = (messages.filter((m) => m.role === "user").pop()?.text ?? "").trim(), lower = q.toLowerCase();
    const of = (slug: string) => { const o = [...s.objects.values()].find((x) => x.slug === slug); return o ? [...s.records.values()].filter((r) => r.objectId === o.id) : []; };
    const deals = of("deals"), worth = (d: CrmRecord) => Number(this.get(d, "value")) || 0, tail = "\n\nThis is the demo, so I'm answering from the example records rather than thinking it through.";
    const line = (d: CrmRecord) => `• ${d.name}: ${money(worth(d), cur)}, ${this.stageOf(d)?.title ?? "no stage"}, ${this.db.memberName(String(this.get(d, "owner") ?? ""))}`;
    const reply = (text: string, records: CrmRecord[] = [], actions: AskReply["actions"] = []): AskReply => ({ text: text + tail, records: records.map((r) => r.id), actions });
    // what they named, or what they have open: "this", "them", or nothing at all said about who
    const open_ = context?.recordId ? s.records.get(context.recordId) : undefined, readable = (r: CrmRecord | undefined) => (r && this.db.level(s.objects.get(r.objectId)) > 0 ? r : undefined);
    const named = [...s.records.values()].filter((r) => r.name.length > 3 && lower.includes(r.name.toLowerCase()) && readable(r)).sort((a, b) => b.name.length - a.name.length)[0]
      ?? (/\b(this|them|they|their|him|her|it|here)\b|summar/.test(lower) ? readable(open_) : undefined);
    if (/\b(plan|today)\b.*\b(day|today|meetings?)\b|\bmy day\b/.test(lower)) {
      const today = this.db.today(), due = [...s.tasks.values()].filter((t) => !t.done && t.assigneeId === s.me.id && t.dueDate && t.dueDate <= today), met = [...s.interactions.values()].filter((i) => i.kind === "meeting" && i.userId === s.me.id && i.at.slice(0, 10) === today).sort((a, b) => (a.at < b.at ? -1 : 1));
      return reply([
        met.length ? `Today's meetings:\n${met.slice(0, 5).map((i) => `• [${i.title ?? "Meeting"}](/crm/emails?open=${i.id})`).join("\n")}` : "You have no meetings today.",
        due.length ? `Due by today:\n${due.slice(0, 5).map((t) => `• [${t.title}](/crm/tasks/${t.id})`).join("\n")}` : "No tasks are due.",
      ].join("\n\n"), []);
    }
    if (/\b(look up|research|news|search the web|online)\b/.test(lower) && s.settings.aiWeb) return { ...reply(`This is an example of an answer from the web${named ? ` about ${named.name}` : ""}. The demo doesn't look anything up.`, named ? [named] : []), sources: [{ title: "Example source", url: "https://example.com" }] };
    if (named && /\b(note|meeting|said|discuss|agreed|last)\w*/.test(lower)) {
      const note = [...s.notes.values()].filter((n) => n.recordId === named.id).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0], met = [...s.interactions.values()].filter((i) => i.kind === "meeting" && i.recordIds.includes(named.id) && i.at <= this.iso()).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
      if (note || met) return reply([note ? `The latest note on ${named.name} is [${note.title || "Untitled note"}](/crm/notes/${note.id}): ${note.text.split("\n")[0]!.slice(0, 160)}` : "", met ? `The last meeting was [${met.title ?? "Meeting"}](/crm/emails?open=${met.id}).` : ""].filter(Boolean).join("\n\n"), [named]);
    }
    if (/\b(add|create|make|new|set)\b.*\btasks?\b|\bremind\b|^\s*task\b/.test(lower)) {
      const title = named ? `Follow up with ${named.name}` : q.replace(/^.*?(task|remind me)( to)?:?\s*/i, "") || "Follow up", due = new Date(this.now().getTime() + 86_400_000).toLocaleDateString("en-CA");
      return reply(`I can add that task for tomorrow. Have a look, then press the button to create it.`, named ? [named] : [], [{ kind: "create_task", title, dueDate: due, assigneeId: s.me.id, recordIds: named ? [named.id] : [], label: `Create the task “${title}”` }]);
    }
    if (/email|write|draft/.test(lower)) {
      const d = this.draftEmail({ recordId: named?.id, instruction: "our next steps" });
      return reply(`Here's a draft${named ? ` to ${named.name}` : ""}. Nothing is sent until you send it.`, named ? [named] : [], [{ kind: "draft_email", recordId: named?.id ?? null, ...d, label: "Open the draft" }]);
    }
    if (named) return reply(this.summary(named).split("\n\n")[0]!, [named, ...this.linked(named, "associated_deals"), ...this.linked(named, "company")].slice(0, 6));
    if (/won|win rate|closed/.test(lower)) { const won = deals.filter((d) => this.stageOf(d)?.outcome === "won"), lost = deals.filter((d) => this.stageOf(d)?.outcome === "lost"); return reply(`${won.length} deals are won, worth ${money(won.reduce((n, d) => n + worth(d), 0), cur)}, and ${lost.length} are lost. That's a win rate of ${Math.round((100 * won.length) / Math.max(1, won.length + lost.length))}%.`, won.sort((a, b) => worth(b) - worth(a)).slice(0, 5)); }
    if (/quiet|stale|follow|spoken|contact/.test(lower)) {
      const old = of("companies").filter((c) => c.comms?.last && this.linked(c, "associated_deals").some((d) => this.stageOf(d)?.outcome === "open")).sort((a, b) => (a.comms!.last!.at < b.comms!.last!.at ? -1 : 1)).slice(0, 5);
      return reply(old.length ? `These companies have an open deal and have gone longest without contact:\n${old.map((c) => `• ${c.name}: last contact ${new Date(c.comms!.last!.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`).join("\n")}` : "Everyone with an open deal has been spoken to.", old, old[0] ? [{ kind: "create_task", title: `Get back in touch with ${old[0].name}`, dueDate: this.db.today(), assigneeId: s.me.id, recordIds: [old[0].id], label: `Remind me to contact ${old[0].name}` }] : []);
    }
    const open = deals.filter((d) => this.stageOf(d)?.outcome === "open").sort((a, b) => worth(b) - worth(a));
    if (/deal|pipeline|biggest|largest|top|close|forecast/.test(lower)) return reply(open.length ? `${open.length} deals are open, worth ${money(open.reduce((n, d) => n + worth(d), 0), cur)}. The biggest:\n${open.slice(0, 5).map(line).join("\n")}` : "There are no open deals.", open.slice(0, 5));
    return reply(`Here's where things stand: ${of("companies").length} companies, ${of("people").length} people and ${open.length} open deals worth ${money(open.reduce((n, d) => n + worth(d), 0), cur)}. Try “What are our biggest open deals?”, “Who have we gone quiet on?” or the name of a company.`, open.slice(0, 3));
  }
}

/** A record's contact summary. The shared sums do it; the strength is filled in here only if they leave it out. */
export function demoComms(items: Interaction[], now: Date): Comms | null {
  if (!items.length) return null;
  const c = commsFrom(items, now);
  if (Object.keys(c).length) return c;
  const at = now.toISOString(), sorted = [...items].sort((a, b) => (a.at < b.at ? -1 : 1));
  const point = (i: Interaction | undefined): CommsPoint | undefined => i && { at: i.at, userId: i.userId, kind: i.kind };
  const past = (k?: Interaction["kind"]) => sorted.filter((i) => i.at <= at && (!k || i.kind === k)), next = sorted.filter((i) => i.at > at);
  const all: Comms = { first: point(past()[0]), last: point(past().slice(-1)[0]), next: point(next[0]), firstEmail: point(past("email")[0]), lastEmail: point(past("email").slice(-1)[0]), firstMeeting: point(past("meeting")[0]), lastMeeting: point(past("meeting").slice(-1)[0]), nextMeeting: point(next.find((i) => i.kind === "meeting")) };
  const recent = past().filter((i) => now.getTime() - Date.parse(i.at) < 90 * 86_400_000).length;
  all.strength = Math.min(5, past().length ? 1 + Math.floor(recent / 2) : 0) as Strength;
  const by = new Map<Id, number>();
  for (const i of past()) if (i.userId) by.set(i.userId, (by.get(i.userId) ?? 0) + 1);
  const top = [...by].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (top) all.strongest = top;
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Comms;
}
