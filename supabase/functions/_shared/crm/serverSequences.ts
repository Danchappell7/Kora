// ============================================================
// KANBO CRM server — sequences: enrolling people, sending each step when it's
// due, and stopping when someone replies, books a meeting, bounces or opts out.
//
// A step's email goes through the outbox under an id made from the enrolment
// and the step, so however often this runs there's only ever one of it.
//
// Nobody can change what goes out of a colleague's mailbox by publishing a new
// version: the people that colleague added wait until they've agreed to it.
// ============================================================
import { whoIsWho } from "./serverDirectory.ts";
import { attrOf, chunks, CrmFail, forbidden, invalid, isAdminOf, isId, levelOf, LiveCtx, loadModel, many, notFound, notice, objectBySlug, one, recordLink, run, stableId, toRow, unique, wordChunks, type Model } from "./serverDb.ts";
import { blockedAddresses, CLEARED, mailboxById, queueEmails, withOptOut, type OutboxRow, type SendHooks } from "./serverSend.ts";
import { within, type Caller, type Deps } from "./server.ts";
import type { MailMeta } from "./gmail.ts";
import { afterSend, AWAY_DEFAULT_DAYS, awayUntil, backFrom, enrollSkip, nextSendTime, nextWindow } from "./sequence.ts";
import { classify, isRealReply } from "./sync.ts";
import { addDays, localDay } from "./time.ts";
import { renderTokens, renderTokensHtml, senderVars } from "./tokens.ts";
import type { CrmMailbox, CrmRecord, Enrollment, Id, Sequence, SequenceSettings, SequenceStep } from "./types.ts";


export const ENROLL_MAX = 500;
const live = ["active", "paused"];

const enrollmentById = (d: Deps, id: Id) => one<Enrollment>("crm_enrollments", d.admin.from("crm_enrollments").select("*").eq("id", id).maybeSingle());
export const sequenceById = (d: Deps, id: Id) => one<Sequence>("crm_sequences", d.admin.from("crm_sequences").select("*").eq("id", id).maybeSingle());

/** An enrolment's version is the one its sender has agreed to: the one it started with, or one they published or carried on
 *  with since (crm_publish_sequence keeps this). Another isn't sent in their name until they say so. */
const agreed = (e: Pick<Enrollment, "version">, s: Sequence): boolean => s.published?.version === e.version;
const CHANGED = "A teammate changed this sequence after they were added. Look it over, then carry on with the new version.";

/** May this person send a sequence from this mailbox? It's theirs, or its owner lets them. */
export const mayUse = (m: Pick<CrmMailbox, "userId" | "senders">, userId: Id): boolean => m.userId === userId || !!m.senders?.includes(userId);
const notYours = (model: Pick<Model, "members">, m: Pick<CrmMailbox, "userId">) => { const n = model.members.find((x) => x.id === m.userId)?.name.split(/\s+/)[0]; return n ? `${n}'s mailbox isn't shared with you any more.` : "That mailbox isn't shared with you any more."; };

/** A message that answers someone's sequence: from their address, or in its conversation, since they were added. */
export const isAnswer = (m: MailMeta, e: Enrollment, mailboxId: Id): boolean =>
  (m.from?.email.toLowerCase() === e.email || (!!e.threadId && e.threadId === m.threadId && e.mailboxId === mailboxId)) && Date.parse(m.at) > Date.parse(e.createdAt);

/** The address a person is written to: their first. */
export function emailOf(model: Model, r: CrmRecord): string | null {
  const a = attrOf(model, r.objectId, "email", "email_addresses");
  const v = a ? r.values[a.id] : null;
  const first = Array.isArray(v) ? v[0] : v;
  return typeof first === "string" && first ? first.toLowerCase() : null;
}

/** Enrol people. `by` is whose name it's in; their mailbox sends. */
export async function enrollRecords(d: Deps, model: Model, q: { sequenceId: Id; records: CrmRecord[]; mailbox: CrmMailbox; userId: Id }): Promise<{ enrolled: Enrollment[]; skipped: { recordId: Id; reason: string }[] }> {
  const s = await sequenceById(d, q.sequenceId);
  if (!s || s.workspaceId !== model.workspaceId) throw notFound("That sequence isn't there any more.");
  if (!s.published || !s.published.steps.length) throw invalid("Publish this sequence before enrolling anyone.");
  if (!s.enabled) throw invalid("This sequence is switched off. Switch it on first.");
  if (!q.mailbox.enabled || !q.mailbox.mailAccountId) throw invalid("Choose a mailbox that's connected.");
  const published = s.published;
  const now = d.now();
  const emails = new Map(q.records.map((r) => [r.id, emailOf(model, r)]));
  if (!mayUse(q.mailbox, q.userId)) throw forbidden(notYours(model, q.mailbox));
  const [stopped, who, current] = await Promise.all([
    blockedAddresses(d.admin, model.workspaceId, [...emails.values()].filter((e): e is string => !!e)),
    whoIsWho(d.admin, model),
    Promise.all(chunks(q.records.map((r) => r.id), 100).map((ids) => many<Enrollment>("crm_enrollments", d.admin.from("crm_enrollments").select("*").eq("sequence_id", s.id).in("record_id", ids).in("status", live)))).then((x) => x.flat()),
  ]);
  await who.meet([...emails.values()]);
  const dir = who.dir;
  const skipped: { recordId: Id; reason: string }[] = [], rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const r of q.records) {
    const email = emails.get(r.id) ?? null;
    const kind = email ? classify(email, dir) : null;
    const reason = enrollSkip({
      email, unsubscribed: !!email && stopped.get(email) === "unsubscribed", bounced: !!email && stopped.get(email) === "bounced",
      active: current.some((e) => e.recordId === r.id) || (!!email && seen.has(email)), teammate: kind === "teammate" || kind === "internal", blocked: kind === "blocked",
    });
    if (reason) { skipped.push({ recordId: r.id, reason }); continue; }
    seen.add(email!);
    rows.push(toRow("crm_enrollments", {
      id: crypto.randomUUID(), workspaceId: model.workspaceId, sequenceId: s.id, recordId: r.id, email, userId: q.userId, mailboxId: q.mailbox.id,
      status: "active", step: 0, nextAt: nextSendTime(now, published.steps[0].delayDays, published.settings, now).toISOString(), version: published.version,
    }));
  }
  const enrolled: Enrollment[] = [];
  for (const row of rows) {
    // one at a time: a person someone else enrolled a moment ago is skipped, not an error for everyone
    const { data, error } = await d.admin.from("crm_enrollments").insert(row).select("*").single();
    if (error) { if (error.code === "23505") skipped.push({ recordId: String(row.record_id), reason: "Already in this sequence" }); else { d.warn("enrol", error.code); skipped.push({ recordId: String(row.record_id), reason: "Couldn't be added. Try again" }); } continue; }
    enrolled.push(...await many<Enrollment>("crm_enrollments", Promise.resolve({ data: [data as Record<string, unknown>], error: null })));
  }
  return { enrolled, skipped };
}

/** The enrol action: the person picks people, and a mailbox of theirs or one a teammate lets them send from. */
export async function enroll(d: Deps, c: Caller, sequenceId: Id, records: CrmRecord[], mailbox: CrmMailbox) {
  const s = await sequenceById(d, sequenceId);
  if (!s || s.workspaceId !== c.model.workspaceId) throw notFound("That sequence isn't there any more.");
  if (levelOf(c.model, c.userId, s.access) < 2) throw forbidden("You can see this sequence but not add people to it.");
  if (records.length > ENROLL_MAX) throw new CrmFail("CRM_LIMIT", `Enrol up to ${ENROLL_MAX} people at a time.`);
  const people = objectBySlug(c.model, "people");
  if (records.some((r) => r.objectId !== people?.id && !attrOf(c.model, r.objectId, "email"))) throw invalid("Only people can be in a sequence.");
  return await enrollRecords(d, c.model, { sequenceId, records, mailbox, userId: c.userId });
}

// ---------- ending ----------
export type Ending = "replied" | "meeting" | "unsubscribed" | "bounced" | "exited" | "failed" | "finished";
/** Stop an enrolment and anything of its waiting to go. False when it had ended already. */
export async function endEnrollment(d: Deps, e: Pick<Enrollment, "id">, status: Ending, error: string | null = null): Promise<boolean> {
  const at = d.now().toISOString();
  const rows = await run<unknown[]>(d.admin.from("crm_enrollments").update({ status, ended_at: at, next_at: null, error }).eq("id", e.id).in("status", live).select("id")) ?? [];
  await run(d.admin.from("crm_outbox").update({ status: "cancelled", ...CLEARED }).eq("enrollment_id", e.id).eq("status", "queued"));
  return rows.length > 0;
}
const WHY: Partial<Record<Ending, (who: string) => string>> = {
  replied: (w) => `${w} replied`, meeting: (w) => `${w} booked a meeting`, bounced: (w) => `Email to ${w} bounced`, unsubscribed: (w) => `${w} unsubscribed`,
};
/** Stop these enrolments and tell whoever enrolled each person. */
export async function endAndTell(d: Deps, model: Model, list: Enrollment[], status: Ending): Promise<number> {
  let n = 0;
  for (const e of list) {
    if (!(await endEnrollment(d, e, status, status === "bounced" ? "The address bounced." : null))) continue;
    n++;
    const [r, s] = await Promise.all([one<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").eq("id", e.recordId).maybeSingle()), sequenceById(d, e.sequenceId)]);
    const who = r?.name || e.email;
    await notice(d.admin, model.workspaceId, [{ id: await stableId("enrolment-ended", e.id), userId: e.userId, kind: "sequence", title: WHY[status]?.(who) ?? `${who} left a sequence`, body: s ? `"${s.name}" stopped for them.` : "", link: r ? recordLink(model, r) : "/crm" }]);
  }
  return n;
}
/** People in a sequence now, by address, by record or by conversation. */
export async function activeEnrollments(d: Deps, ws: Id, by: { emails?: string[]; recordIds?: Id[]; threadIds?: string[]; mailboxId?: Id }): Promise<Enrollment[]> {
  const out = new Map<Id, Enrollment>();
  const add = async (col: string, values: string[], mailboxId?: Id) => {
    for (const part of wordChunks(unique(values))) {
      let q = d.admin.from("crm_enrollments").select("*").eq("workspace_id", ws).in("status", live).in(col, part);
      if (mailboxId) q = q.eq("mailbox_id", mailboxId);
      for (const e of await many<Enrollment>("crm_enrollments", q)) out.set(e.id, e);
    }
  };
  await add("email", (by.emails ?? []).map((e) => e.toLowerCase()));
  await add("record_id", by.recordIds ?? []);
  // a conversation's id only means something in the mailbox it came from
  if (by.mailboxId) await add("thread_id", by.threadIds ?? [], by.mailboxId);
  return [...out.values()];
}

/** Pause, carry on, or stop one, by hand. */
export async function changeEnrollment(d: Deps, c: Caller, id: unknown, to: unknown): Promise<Enrollment> {
  const e = isId(id) ? await enrollmentById(d, id) : null;
  if (!e || e.workspaceId !== c.model.workspaceId) throw notFound("That person isn't in the sequence any more.");
  const [s, box] = await Promise.all([sequenceById(d, e.sequenceId), mailboxById(d.admin, e.mailboxId)]);
  // (whoever's mailbox it goes from can always stop it)
  if (!s || (e.userId !== c.userId && !(box?.userId === c.userId && to !== "active") && levelOf(c.model, c.userId, s.access) < 2 && !isAdminOf(c.model, c.userId))) throw forbidden("You can see this sequence but not change who's in it.");
  if (to === "exited") {
    if (live.includes(e.status)) await endEnrollment(d, e, "exited");
  } else if (to === "paused") {
    if (e.status !== "active") throw invalid("Only someone who's active can be paused.");
    await run(d.admin.from("crm_enrollments").update({ status: "paused", next_at: null }).eq("id", e.id).eq("status", "active"));
    // taken out, not cancelled: carrying on writes this step again, with what the record says by then
    await run(d.admin.from("crm_outbox").delete().eq("enrollment_id", e.id).eq("status", "queued"));
  } else if (to === "active") {
    const away = e.status === "active" && !!e.awayUntil;       // waiting for them to be back: "Send anyway"
    if (e.status === "active" && !away) return e;
    if (!away && e.status !== "paused" && e.status !== "failed") throw invalid("They've already finished this sequence.");
    if (!s.published || !s.enabled) throw invalid("This sequence is switched off. Switch it on first.");
    const stop = (await blockedAddresses(d.admin, e.workspaceId, [e.email])).get(e.email);
    if (stop) throw invalid(stop === "bounced" ? "Their address bounced. Correct it first, then enrol them again." : "They unsubscribed, so they can't carry on.");
    if (!box) throw invalid(`${BOX_GONE} Enrol them again from another one.`);
    if (!mayUse(box, e.userId)) throw forbidden(e.userId === c.userId ? notYours(c.model, box) : "Its mailbox isn't shared with the person sending this any more.");
    const plan = s.published, now = d.now();
    if (!agreed(e, s) && e.userId !== c.userId) throw forbidden("This sequence has changed since they were added. Only the person it's sent by can carry on with the new version.");
    // a pause doesn't cut the wait short; after something went wrong, the email that didn't go is due now
    const [last] = e.status !== "failed" ? await many<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").eq("enrollment_id", e.id).eq("status", "sent").order("sent_at", { ascending: false }).limit(1)) : [];
    const next = e.status !== "failed" ? nextSendTime(new Date(last?.sentAt ?? e.createdAt), plan.steps[e.step]?.delayDays ?? 0, plan.settings, now) : nextWindow(now, plan.settings);
    const patch = { status: "active", error: null, ended_at: null, away_until: null, next_at: next.toISOString(), version: plan.version };
    // (still waiting: with nothing of theirs on its way already)
    const { error } = await (away ? d.admin.from("crm_enrollments").update(patch).eq("id", e.id).eq("status", "active").not("next_at", "is", null) : d.admin.from("crm_enrollments").update(patch).eq("id", e.id).in("status", ["paused", "failed"]));
    if (error?.code === "23505") throw invalid("They're already in this sequence.");
    if (error) throw new CrmFail("UNKNOWN", "Something went wrong. Try again.");
    await run(d.admin.from("crm_outbox").delete().eq("enrollment_id", e.id).in("status", e.status === "failed" ? ["failed", "cancelled"] : ["failed"]));
  } else throw invalid("Choose pause, carry on or stop.");
  return (await enrollmentById(d, e.id))!;
}

/** Someone's automatic reply says they're away until this day: nothing goes to them before the first sending time after it. */
export async function waitWhileAway(d: Deps, list: Enrollment[], until: string): Promise<void> {
  for (const e of list) {
    const s = await sequenceById(d, e.sequenceId);
    if (!s?.published || s.published.settings.pauseWhenAway === false) continue;
    if (localDay(d.now(), s.published.settings.timezone) > until || (e.awayUntil ?? "").slice(0, 10) >= until) continue;      // they're back already
    // the next email may be in the outbox: taken out, it's written again when they're back. One that's going now goes
    const out = await run<unknown[]>(d.admin.from("crm_outbox").delete().eq("enrollment_id", e.id).eq("status", "queued").select("id")) ?? [];
    const back = backFrom(until, s.published.settings).toISOString();
    const patch = { away_until: until, ...(e.nextAt || out.length ? { next_at: e.nextAt && Date.parse(e.nextAt) > Date.parse(back) ? e.nextAt : back } : {}) };
    await run(d.admin.from("crm_enrollments").update(patch).eq("id", e.id).eq("status", "active").eq("step", e.step));
  }
}

// ---------- the steps ----------
/** A step's email is known by the step's own id, not its number, which changes when steps are added or moved. */
const stepKey = (e: Pick<Enrollment, "id">, id: string) => stableId("sequence-step", e.id, id);
const stepId = (e: Pick<Enrollment, "id" | "step">, s: Sequence | null) => stepKey(e, s?.published?.steps[e.step]?.id ?? String(e.step));
const BOX_GONE = "The mailbox this was sent from isn't in the CRM any more.";
const NEEDS = (missing: string[]) => `${missing.length === 1 ? `${missing[0]} is` : `${missing.join(", ")} are`} missing on their record. Fill it in, then carry on.`;

export interface SequenceCache { model(ws: Id): Promise<Model>; sequence(id: Id): Promise<Sequence | null> }
/** Reads each workspace's model and each sequence once per pump. */
export function sequenceCache(d: Deps, known?: Model): SequenceCache {
  const models = new Map<Id, Promise<Model>>(known ? [[known.workspaceId, Promise.resolve(known)]] : []), seqs = new Map<Id, Promise<Sequence | null>>();
  return {
    model(ws) { let m = models.get(ws); if (!m) models.set(ws, m = loadModel(d.admin, ws)); return m; },
    sequence(id) { let s = seqs.get(id); if (!s) seqs.set(id, s = sequenceById(d, id)); return s; },
  };
}

/** Put a due step's email in the outbox. */
async function queueStep(d: Deps, cache: SequenceCache, e: Enrollment): Promise<void> {
  let s = await cache.sequence(e.sequenceId);
  if (s && !agreed(e, s)) s = await sequenceById(d, e.sequenceId);      // published since this pump began
  if (!s?.published || !s.enabled) {      // switched off: look again in an hour, so switching it back on carries on
    await run(d.admin.from("crm_enrollments").update({ next_at: new Date(d.now().getTime() + 3_600_000).toISOString() }).eq("id", e.id).eq("status", "active"));
    return;
  }
  if (!agreed(e, s)) {
    await run(d.admin.from("crm_enrollments").update({ status: "paused", next_at: null, error: CHANGED }).eq("id", e.id).eq("status", "active"));
    await notice(d.admin, e.workspaceId, [{ id: await stableId("sequence-changed", s.id, e.userId, String(s.published.version)), userId: e.userId, kind: "sequence", title: `"${s.name}" has changed`, body: "A teammate published a new version, so the people you added are paused. Look it over, then carry on.", link: `/crm/sequences/${s.id}/people` }]);
    return;
  }
  const step: SequenceStep | undefined = s.published.steps[e.step];
  if (!step) { await endEnrollment(d, e, "finished"); return; }
  // it has gone already: nothing to write, so nothing that's missing for it can stop them
  const went = await one<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").eq("id", await stepId(e, s)).eq("status", "sent").maybeSingle());
  if (went) { await advance(d, s, e, new Date(went.sentAt ?? d.now()), went.threadId); return; }
  if (e.awayUntil && s.published.settings.pauseWhenAway !== false && localDay(d.now(), s.published.settings.timezone) <= e.awayUntil.slice(0, 10)) {
    await run(d.admin.from("crm_enrollments").update({ next_at: backFrom(e.awayUntil.slice(0, 10), s.published.settings).toISOString() }).eq("id", e.id).eq("status", "active"));
    return;
  }
  const model = await cache.model(e.workspaceId);
  const box = await mailboxById(d.admin, e.mailboxId);
  if (!box) { await endEnrollment(d, e, "failed", BOX_GONE); return; }
  // it's from whoever's mailbox it is, whoever added them: the name on it, and the one it's signed with
  const team = (id: Id) => model.members.find((m) => m.id === id && m.role !== "guest"), sender = team(box.userId);
  if (!sender || !team(e.userId)) { await endEnrollment(d, e, "failed", "The person sending this has left the workspace."); return; }
  if (!mayUse(box, e.userId)) { await stopSending(d, model, box, e); return; }
  // read as the person sending: an email can't carry what they can't see
  const ctx = new LiveCtx(d.admin, model, e.userId, d.now(), s.published.settings.timezone);
  await ctx.loadRecords([e.recordId]);
  const record = ctx.record(e.recordId);
  if (!record) { await endEnrollment(d, e, "failed", "The person sending this can't see their record any more."); return; }
  const stop = (await blockedAddresses(d.admin, e.workspaceId, [e.email])).get(e.email);
  if (stop) { await endAndTell(d, model, [e], stop); return; }
  const reply = step.reply && !!e.threadId;
  const out = await ctx.read((c) => {
    const scope = { ctx: c, row: { record: c.record(e.recordId) ?? record, entry: null }, vars: senderVars({ name: sender.name, email: sender.email }) };
    return { subject: renderTokens(step.subject, scope), body: renderTokens(step.body, scope), html: step.html ? renderTokensHtml(step.html, scope) : null };
  });
  const missing = unique([...(reply ? [] : out.subject.missing), ...out.body.missing, ...out.html?.missing ?? []]);
  if (missing.length) {
    await endEnrollment(d, e, "failed", NEEDS(missing));
    await notice(d.admin, e.workspaceId, [{ id: await stableId("step-missing", e.id, String(e.step)), userId: e.userId, kind: "sequence", title: `"${s.name}" stopped for ${record.name || e.email}`, body: NEEDS(missing), link: recordLink(model, record) }]);
    return;
  }
  await queueEmails(d, [{
    id: await stepId(e, s), workspaceId: e.workspaceId, userId: e.userId, mailboxId: box.id, kind: "sequence", to: [e.email],
    subject: reply ? "" : out.subject.text, body: withOptOut(out.body.text), html: out.html?.html || null, recordId: e.recordId, enrollmentId: e.id, threadId: reply ? e.threadId : null, sendAt: d.now(),
  }]);
  // null: its email is on its way; sending it sets the next time
  await run(d.admin.from("crm_enrollments").update({ next_at: null }).eq("id", e.id).eq("status", "active").eq("step", e.step));
}

/** The mailbox's owner has taken the sender off its list: what's waiting stays waiting, and they're told why. */
async function stopSending(d: Deps, model: Model, box: CrmMailbox, e: Enrollment): Promise<void> {
  const why = notYours(model, box);
  await run(d.admin.from("crm_enrollments").update({ status: "paused", next_at: null, error: why }).eq("id", e.id).eq("status", "active"));
  await notice(d.admin, e.workspaceId, [{ id: await stableId("sender-removed", box.id, e.userId, e.sequenceId, d.now().toISOString().slice(0, 10)), userId: e.userId, kind: "sequence", title: "A sequence of yours is paused", body: `${why} The people you added are paused.`, link: `/crm/sequences/${e.sequenceId}/people` }]);
}

/** On from an email that has gone. The steps may have been put in another order since they were added: what they've had
 *  already is stepped over, and the wait is from the last email that really went to the next that hasn't. */
async function advance(d: Deps, s: Sequence | null, e: Enrollment, sentAt: Date, threadId: string | null): Promise<void> {
  if (!s?.published) return;
  const { steps, settings } = s.published, now = d.now();
  const had = new Map((await many<Pick<OutboxRow, "id" | "sentAt" | "threadId">>("crm_outbox", d.admin.from("crm_outbox").select("id,sent_at,thread_id").eq("enrollment_id", e.id).eq("status", "sent"))).map((r) => [r.id, r]));
  let at = e.step;
  while (at + 1 < steps.length) {
    const before = had.get(await stepKey(e, steps[at + 1].id));
    if (!before) break;
    threadId = before.threadId ?? threadId; at++;
  }
  const last = Math.max(sentAt.getTime(), ...[...had.values()].map((r) => Date.parse(r.sentAt ?? "") || 0));
  const next = afterSend({ step: at }, steps, settings, new Date(last), now);
  // they've written back that they're away, while this one was going: the next keeps to that
  const away = e.awayUntil && localDay(now, settings.timezone) <= e.awayUntil.slice(0, 10) ? e.awayUntil.slice(0, 10) : null;
  if (away && next.nextAt) { const back = backFrom(away, settings).toISOString(); if (back > next.nextAt) next.nextAt = back; }
  if (e.status === "paused" && next.status === "active") Object.assign(next, { status: "paused", nextAt: null });      // it had gone before they pressed pause
  await run(d.admin.from("crm_enrollments").update({ step: next.step, status: next.status, next_at: next.nextAt, ended_at: next.endedAt, thread_id: threadId ?? e.threadId, away_until: next.status === "finished" ? null : away, error: null }).eq("id", e.id).eq("step", e.step).in("status", ["active", "failed", "paused"]));
}

/** What the outbox asks and tells about sequence emails. */
export function sequenceHooks(d: Deps, cache: SequenceCache): SendHooks {
  return {
    async sequenceSettings(row) {
      // the enrolment goes with a deleted sequence: its emails are left behind with nobody's name on them
      const e = row.enrollmentId ? await enrollmentById(d, row.enrollmentId) : null;
      if (!e || !live.includes(e.status)) return null;
      if (e.status === "paused") return "paused";
      const box = await mailboxById(d.admin, row.mailboxId);
      if (box && !mayUse(box, e.userId)) { await stopSending(d, await cache.model(e.workspaceId), box, e); return "paused"; }
      // the team's CRM was opened again, and this mailbox or its calendar hasn't been read since: whoever has answered or booked meanwhile isn't out yet.
      // (readSince() in serverSync.ts says when it has, and tells its owner when it can't be. One that's switched off says so itself)
      if (box?.enabled && box.unreadSince) return "soon";
      const s = await sequenceById(d, e.sequenceId);             // as it is this moment: someone may just have paused it
      if (!s?.published) return null;
      return s.enabled ? s.published.settings : "wait";
    },
    async sequenceAnswered(row, client, thread) {
      const e = row.enrollmentId ? await enrollmentById(d, row.enrollmentId) : null;
      if (!e) return false;
      const { ids } = await client.list(`from:${e.email} after:${Math.floor(Date.parse(e.createdAt) / 1000)}`, null, 20);
      const wrote = (await Promise.all(ids.map((id) => client.meta(id)))).filter((m): m is MailMeta => !!m);
      if (!thread.length && !wrote.length) return false;
      const model = await cache.model(e.workspaceId);
      // our last one to them came back: another would too, and they haven't answered anything
      const back = thread.find((m) => m.bounceOf && Date.parse(m.at) > Date.parse(e.createdAt) && (m.bounceOf.includes(e.email) || !m.bounceOf.length));
      if (back) {
        await run(d.admin.from("crm_unsubscribes").upsert({ workspace_id: e.workspaceId, email: e.email, reason: "bounce", at: back.at }, { onConflict: "workspace_id,email", ignoreDuplicates: true }));
        await endAndTell(d, model, [e], "bounced");
        return true;
      }
      const { dir } = await whoIsWho(d.admin, model);
      if ([...thread, ...wrote].some((m) => isRealReply(m, dir) && isAnswer(m, e, row.mailboxId))) { await endAndTell(d, model, [e], "replied"); return true; }
      // their mailbox has just said they're away, and the sync hasn't come across it yet. (What it has seen, it has dealt with: "Send anyway" stays)
      const read = Date.parse((await mailboxById(d.admin, row.mailboxId))?.lastSyncAt ?? "") || Date.parse(e.createdAt);
      const auto = wrote.filter((m) => m.autoReply && !m.sent && !m.draft && !m.junk && !m.bounceOf && Date.parse(m.at) > Math.max(read - 60_000, Date.parse(e.createdAt))).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
      if (!auto) return false;
      const day = localDay(auto.at, "Europe/London");
      await waitWhileAway(d, [e], awayUntil(`${auto.subject}.\n${await client.words(auto.id) ?? ""}`, day) ?? addDays(day, AWAY_DEFAULT_DAYS));
      return (await enrollmentById(d, e.id))?.awayUntil && (await sequenceById(d, e.sequenceId))?.published?.settings.pauseWhenAway !== false ? "away" : false;
    },
    async sequenceSent(row: OutboxRow, sentAt: Date) {
      // (as it is now: someone may have published a new version while this was going)
      const e = row.enrollmentId ? await enrollmentById(d, row.enrollmentId) : null, s = e && await sequenceById(d, e.sequenceId);
      if (e && row.id === await stepId(e, s)) await advance(d, s, e, sentAt, row.threadId);
    },
    async sequenceFailed(row: OutboxRow, error: string) {
      const e = row.enrollmentId ? await enrollmentById(d, row.enrollmentId) : null;
      if (!e || !(await endEnrollment(d, e, "failed", error))) return;
      const model = await cache.model(e.workspaceId);
      const r = await one<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").eq("id", e.recordId).maybeSingle());
      await notice(d.admin, e.workspaceId, [{ id: await stableId("step-failed", row.id, String(row.attempts)), userId: e.userId, kind: "sequence", title: `An email to ${r?.name || e.email} didn't go`, body: error, link: r ? recordLink(model, r) : "/crm/emails/outbox" }]);
    },
  };
}

/** Queue every step that's due, and put right any that were cut off halfway. */
export async function pumpSequences(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<number> {
  const active = () => within(d, ws, "crm_enrollments", "*").eq("status", "active");
  const due = await many<Enrollment>("crm_enrollments", active().lte("next_at", d.now().toISOString()).order("next_at").limit(100));
  let n = 0;
  for (const e of due) {
    if (d.now() >= deadline) return n;
    try { await queueStep(d, cache, e); n++; }
    catch (err) {
      d.warn("sequence step", err instanceof CrmFail ? err.code : err instanceof Error ? err.name : undefined);
      // out of the way of everyone behind it, whatever's wrong; one that can never be written ends, and says why
      try {
        if (err instanceof CrmFail && err.code === "CRM_INVALID") {
          if (await endEnrollment(d, e, "failed", err.message)) await notice(d.admin, e.workspaceId, [{ id: await stableId("step-unwritten", e.sequenceId, e.userId, String(e.step), d.now().toISOString().slice(0, 10)), userId: e.userId, kind: "sequence", title: "A sequence email couldn't be written", body: `${err.message} It stopped for the people it was for.`, link: `/crm/sequences/${e.sequenceId}/people` }]);
        } else await run(d.admin.from("crm_enrollments").update({ next_at: new Date(d.now().getTime() + 10 * 60_000).toISOString() }).eq("id", e.id).eq("status", "active"));
      } catch (again) { d.warn("sequence step", again instanceof CrmFail ? again.code : "not moved on"); }
    }
  }
  // "on its way" with nothing on its way: the email went (or was never queued) and Kanbo was cut off before saying so
  // (most of these are only waiting their turn: starting anywhere, everyone is looked at sooner or later)
  const some = (from: "gte" | "lt", id: Id, most: number) => many<Enrollment>("crm_enrollments", active().is("next_at", null)[from]("id", id).order("id").limit(most));
  const start = crypto.randomUUID(), waiting = await some("gte", start, 100);
  if (waiting.length < 100) waiting.push(...await some("lt", start, 100 - waiting.length));
  for (const e of waiting) {
    if (d.now() >= deadline) break;
    try { await putRight(d, e); }
    catch (err) { d.warn("sequence step", err instanceof CrmFail ? err.code : err instanceof Error ? err.name : undefined); }
  }
  return n;
}
async function putRight(d: Deps, e: Enrollment): Promise<void> {
  const s = await sequenceById(d, e.sequenceId);
  const row = await one<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").eq("id", await stepId(e, s)).maybeSingle());
  if (!row) await run(d.admin.from("crm_enrollments").update({ next_at: d.now().toISOString() }).eq("id", e.id).eq("status", "active").is("next_at", null));
  else if (row.status === "sent") await advance(d, s, e, new Date(row.sentAt ?? d.now()), row.threadId);
  else if (row.status === "failed") await endEnrollment(d, e, "failed", row.error);
  else if (row.status === "cancelled") await endEnrollment(d, e, "exited");
}
