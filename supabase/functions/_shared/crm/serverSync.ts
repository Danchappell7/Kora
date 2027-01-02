// ============================================================
// KANBO CRM server — keeping a mailbox and its calendar in step with the CRM.
//
// The first sync looks back 12 months, in small steps that carry on wherever
// the last one stopped: the calendar, then the emails the person sent (which
// says who they deal with), then everything with those people. After that only
// what's new is read, from Gmail's own history.
//
// Only who, when and the subject are read, and stored only for messages with
// someone who has a record here. Interactions are kept once however many
// teammates have them, by Message-ID or iCalUID.
// ============================================================
import { mapLimit } from "../calendars.ts";
import type { Addr } from "../mailGmail.ts";
import { misnamed, nameOfHost } from "./enrich.ts";
import { gmailClient, paced, providerCall, ProviderError, type GmailClient, type MailMeta } from "./gmail.ts";
import {
  allRows, attrOf, chunks, CrmFail, fromRow, inParts, many, nameOf, notice, objectBySlug, recordsWith, refused, run, stableId, toRow, unique, wordChunks, type Model,
} from "./serverDb.ts";
import { calendarLost, connectedAccount, isBounced, mailboxById, RECONNECT, signInLost } from "./serverSend.ts";
import { activeEnrollments, endAndTell, isAnswer, sequenceById, waitWhileAway } from "./serverSequences.ts";
import { asKanbo, beforeOpening, everybodys, QUIET, within, type Deps } from "./server.ts";
import { commsFrom } from "./strength.ts";
import { whoIsWho, type Who } from "./serverDirectory.ts";
import { AWAY_DEFAULT_DAYS, awayUntil } from "./sequence.ts";
import {
  classify, domainOf, eventKey, gmailSearch, googleEvent, isPublicDomain, isRealReply, lessShared, listed, microsoftEvent, nameFor, readEmail, readMeeting, registrable,
  type CalEvent, type Fact,
} from "./sync.ts";
import { addDays, localDay } from "./time.ts";
import type { Comms, CrmMailbox, CrmRecord, Id, Interaction, NameValue, ShareLevel, Values } from "./types.ts";

const MIN = 60_000, DAY = 86_400_000;
export const BACK_DAYS = 365, AHEAD_DAYS = 92;
const PAGE = 100;
const LEASE_MS = 3 * MIN;

/** Where a mailbox's sync has got to (crm_mailbox_state.state). */
export interface SyncState {
  /** the start of the window, fixed when the first sync begins */
  from?: string;
  phase?: "calendar" | "sent" | "all" | "live";
  page?: string | null;
  historyId?: string;
  /** when that was where Gmail's history had got to: everything before it has been read */
  asOf?: string;
  /** people and companies made after this are looked up in the mailbox */
  checkedAt?: string;
  /** when the look back over everything finished: people it made itself needn't be looked up */
  lookedBackAt?: string;
  catchUp?: string[];
  /** some of those, part-way through: a page's token only works with the search it was made for */
  lookUp?: { who: string[]; from: string; page: string | null; pages: number };
  /** there was more to read than time: its next turn is in a minute, not in four */
  more?: boolean;
  calendar?: {
    /** which calendar this is about: another one is read from the start */
    id?: Id; updatedFrom?: string; sweptAt?: string;
    /** when it was last let go of, because it needs connecting again: until it has been, it's as good as not there. Then it carries on from where it had got to */
    lostAt?: string;
    /** since when the calendar itself has been saying no */
    refusedAt?: string;
    /** a first pass that's part-way: a page's token only works with the dates it was made for */
    pass?: { from: string; to: string; page: string };
  };
  /** records whose first and last contact need working out again */
  dirty?: Id[];
  failures?: number; retryAt?: string;
  /** when Google last said its sign-in had run out: until Google answers, or it's connected again */
  lostAt?: string;
  /** other addresses its owner has sent from */
  aliases?: string[];
  /** when Google was last asked which addresses it may send from */
  sendAsAt?: string;
  /** its owner has heard that sequences wait for it (the mailbox's unreadSince at the time) */
  waitTold?: string;
  /** automatic replies that have been dealt with */
  away?: string[];
  /** older email being brought in: from `from` back to `to`, newest first */
  older?: { to: string; from: string; page: string | null };
  /** how far back email has been read, when that's further than the first look back */
  reached?: string;
  /** the daily pass that lets connections fade */
  faded?: { day: string; after: Id | null };
}

interface Job extends Who { d: Deps; model: Model; mailbox: CrmMailbox; state: SyncState; deadline: Date; me: { userId: Id; address: string }; dirty: Set<Id> }

// ---------- the lease and the state ----------
async function lease(d: Deps, id: Id): Promise<SyncState | null> {
  const now = d.now(), until = new Date(now.getTime() + LEASE_MS).toISOString();
  await run(d.admin.from("crm_mailbox_state").upsert({ mailbox_id: id }, { onConflict: "mailbox_id", ignoreDuplicates: true }));
  const rows = await run<{ state: SyncState | null }[]>(d.admin.from("crm_mailbox_state").update({ lease_until: until, updated_at: now.toISOString() })
    .eq("mailbox_id", id).or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`).select("state")) ?? [];
  return rows.length ? rows[0].state ?? {} : null;
}
async function keep(j: Job, patch: Partial<Pick<CrmMailbox, "progress" | "error" | "lastSyncAt" | "enabled" | "calendarId" | "unreadSince">> = {}, release = false): Promise<void> {
  const now = j.d.now();
  j.state.dirty = [...j.dirty].slice(0, 5000); j.state.more = j.state.phase !== "live" || !!j.state.catchUp?.length;
  await run(j.d.admin.from("crm_mailbox_state").update({ state: j.state, lease_until: release ? null : new Date(now.getTime() + LEASE_MS).toISOString(), updated_at: now.toISOString() }).eq("mailbox_id", j.mailbox.id));
  if (!Object.keys(patch).length) return;
  Object.assign(j.mailbox, patch);
  await run(j.d.admin.from("crm_mailboxes").update(toRow("crm_mailboxes", patch)).eq("id", j.mailbox.id));
}

/** How long to leave a mailbox alone after a sync. */
export const SYNC_EVERY_MS = 4 * MIN;
/** Bring a mailbox up to date, as far as the time allows. Someone else already at it: nothing to do. */
export async function syncMailbox(d: Deps, model: Model, mailbox: CrmMailbox, deadline: Date): Promise<CrmMailbox> {
  if (!mailbox.enabled) return mailbox;
  const state = await lease(d, mailbox.id);
  if (!state) return mailbox;
  const j: Job = { d, model, mailbox, state, deadline, ...await whoIsWho(d.admin, model, mailbox), me: { userId: mailbox.userId, address: mailbox.address }, dirty: new Set(state.dirty ?? []) };
  let error: string | null = null, complete = true, left = false;
  const known = !!state.lostAt;                             // its sign-in had gone before this run, and its owner has been told
  const allWell = () => { state.failures = 0; delete state.retryAt; delete state.lostAt; };
  try {
    if (!model.members.some((m) => m.id === mailbox.userId && m.role !== "guest")) { left = true; throw new CrmFail("CRM_FORBIDDEN", "This person has left the workspace, so their mailbox isn't read any more."); }
    const account = await accountFor(d, mailbox);
    if (!account) throw new ProviderError("reconnect", "not connected");
    if (state.lostAt && Date.parse(account.changedAt) > Date.parse(state.lostAt)) allWell();                // connected again since: a new start
    const client = paced(gmailClient(account.acc, account.ports), d, deadline);
    await otherAddresses(j, client);
    state.from ??= new Date(d.now().getTime() - BACK_DAYS * DAY).toISOString();
    if (!state.phase || state.phase === "calendar") {
      if (!state.historyId) { await hereNow(j, client); state.phase = "calendar"; await keep(j, { progress: 1, error: null }); }
      if (await meetings(j)) { state.phase = "sent"; state.page = null; await keep(j, { progress: 8 }); }
    } else if (state.phase !== "live" && !state.calendar?.sweptAt) await meetings(j);                       // connected since: its meetings don't wait for all of the email
    // nor does what has come in since the first read began
    if (state.phase === "sent" || state.phase === "all") complete = await whatsNew(j, client);
    if (state.phase === "sent" && await lookBack(j, client, "in:sent ", [8, 35])) { state.phase = "all"; state.page = null; state.checkedAt = d.now().toISOString(); await keep(j, { progress: 35 }); }
    if (state.phase === "all" && await lookBack(j, client, "", [35, 99])) { state.phase = "live"; state.page = null; state.lookedBackAt = d.now().toISOString(); await keep(j, { progress: 100 }); }
    if (state.phase === "live") {
      complete = await whatsNew(j, client);
      if (d.now() < deadline) await meetings(j);             // (first: looking up older email takes all the time there is, for as long as there's any left)
      if (d.now() < deadline) await catchUp(j, client);
      if (d.now() < deadline) await older(j, client);
    }
    allWell();
  } catch (e) {
    complete = false;
    if (e instanceof ProviderError && e.reason === "reconnect") { state.lostAt = d.now().toISOString(); await signInLost(d, mailbox, !known); }
    if (state.lostAt) error = RECONNECT;                      // (Google only having a moment doesn't mean it's back)
    if (e instanceof ProviderError) {
      state.failures = (state.failures ?? 0) + 1;
      // Google says slow down, or is having a moment: back off, up to an hour
      state.retryAt = new Date(d.now().getTime() + Math.min(60, 2 ** Math.min(6, state.failures)) * MIN).toISOString();
    } else if (e instanceof CrmFail && e.code !== "UNKNOWN") error = e.message;
    else { d.warn("sync", nameOf(e)); state.failures = (state.failures ?? 0) + 1; state.retryAt = new Date(d.now().getTime() + Math.min(60, 2 ** Math.min(6, state.failures)) * MIN).toISOString(); }
  }
  try { await flush(j); } catch (e) { d.warn("comms", e instanceof Error ? e.name : undefined); }
  // someone who has left: switched off, so it isn't tried again every few minutes. (Checked up to when it asked what's new: the rest of the time went on older email)
  const caughtUp = !!mailbox.unreadSince && !left && await readSince(j, complete).catch((e) => { d.warn("read since", nameOf(e)); return false; });
  await keep(j, { error, ...(left ? { enabled: false } : {}), ...(complete ? { lastSyncAt: state.asOf } : {}), ...(caughtUp ? { unreadSince: null } : {}) }, true);
  return j.mailbox;
}
/** The team's CRM was opened again, and steps of sequences wait until this mailbox and its calendar have been read since: have they? After an hour,
 *  its owner hears what they're waiting for. */
async function readSince(j: Job, complete: boolean): Promise<boolean> {
  const { d, mailbox, state } = j, since = Date.parse(mailbox.unreadSince!), read = (at?: string) => Date.parse(at ?? "") >= since;
  const mail = complete && state.phase === "live" && read(state.asOf);
  // (one that needs connecting again is still there: it's waited for. None at all isn't)
  const meets = read(state.calendar?.updatedFrom) || !(await findCalendar(d, mailbox.userId, mailbox.address));
  if (mail && meets) return true;
  if (state.waitTold === mailbox.unreadSince || d.now().getTime() - since < 60 * MIN) return false;
  const waits = await run<unknown[]>(d.admin.from("crm_enrollments").select("id").eq("mailbox_id", mailbox.id).eq("status", "active").limit(1));
  if (!waits?.length) return false;
  const lost = mail ? state.calendar?.lostAt : state.lostAt, what = mail ? "calendar" : "mailbox";
  await notice(d.admin, mailbox.workspaceId, [{ id: await stableId("read-first", mailbox.id, mailbox.unreadSince!), userId: mailbox.userId, kind: "sequence", title: "Your sequences are waiting",
    body: `Your CRM is open again, and Kanbo first looks for answers and meetings from while it was closed. It hasn’t been able to read the ${what} for ${mailbox.address} yet. ${lost ? `Connect it again${mail ? ", or disconnect it in Settings," : ""} and they go on.` : "They go on as soon as it has."}`, link: "/crm/settings/email" }]);
  state.waitTold = mailbox.unreadSince!;
  return false;
}

/** The Gmail this mailbox reads. Disconnected and connected again in Mail, it's a new account under the same address. */
export async function accountFor(d: Deps, m: CrmMailbox) {
  const known = m.mailAccountId ? await connectedAccount(d, "mail_accounts", m.mailAccountId, m.userId) : null;
  if (known) return known;
  const rows = await run<{ id: Id; account_email: string | null }[]>(d.admin.from("mail_accounts").select("id,account_email").eq("user_id", m.userId).eq("provider", "google")) ?? [];
  const id = rows.find((r) => (r.account_email ?? "").trim().toLowerCase() === m.address.toLowerCase())?.id;
  if (!id) return null;
  m.mailAccountId = id;
  await run(d.admin.from("crm_mailboxes").update({ mail_account_id: id }).eq("id", m.id));
  return await connectedAccount(d, "mail_accounts", id, m.userId);
}
/** Google won't take a page's token any more. */
const staleToken = (e: unknown) => e instanceof ProviderError && e.status === 400;

// ---------- the addresses a mailbox writes from ----------
/** Google's list of the addresses this mailbox may send from, kept on it: read again after a day, or `now`. Throws when Google won't say. */
export async function readSendAs(d: Deps, m: CrmMailbox, client: GmailClient, fresh = false): Promise<{ address: string; name: string }[]> {
  type Kept = { address: string; name: string; at?: string };
  const have = (m.sendAs ?? []) as Kept[];
  if (fresh || !have.length || !(d.now().getTime() - Date.parse(have[0].at ?? "") < DAY)) {
    const at = d.now().toISOString(), list = await client.sendAs();
    m.sendAs = (list.some((a) => a.address === m.address.toLowerCase()) ? list : [{ address: m.address.toLowerCase(), name: "" }, ...list]).map((a): Kept => ({ ...a, at }));
    await run(d.admin.from("crm_mailboxes").update({ send_as: m.sendAs }).eq("id", m.id));
  }
  return (m.sendAs as Kept[]).map(({ address, name }) => ({ address, name }));
}
/** Once a day, in the sync: a teammate copied in under another address of theirs is still a teammate. */
async function otherAddresses(j: Job, client: GmailClient): Promise<void> {
  if (j.state.sendAsAt && j.d.now().getTime() - Date.parse(j.state.sendAsAt) < DAY) return;
  j.state.sendAsAt = j.d.now().toISOString();
  try { await readSendAs(j.d, j.mailbox, client); } catch (e) { if (!(e instanceof ProviderError)) throw e; return; }      // (connected without that permission: what they send still says)
  for (const a of j.mailbox.sendAs ?? []) if (!j.dir.members.has(a.address)) j.dir.members.set(a.address, j.me.userId);
}
/** What Gmail says its owner sent came from an address of theirs, whichever it was: so is anything else from it. */
function learnAliases(j: Job, metas: MailMeta[]): void {
  for (const m of metas) {
    const from = m.sent && !m.draft ? m.from?.email.trim().toLowerCase() : null;
    if (!from || j.dir.members.has(from)) continue;
    j.dir.members.set(from, j.me.userId);
    if ((j.state.aliases ??= []).length < 50) j.state.aliases.push(from);
  }
}
const addressesIn = (metas: MailMeta[]) => metas.flatMap((m) => [m.from?.email, m.replyTo?.email, ...m.to.map((a) => a.email), ...m.cc.map((a) => a.email)]);

// ---------- email ----------
async function read(client: GmailClient, ids: string[]): Promise<MailMeta[]> {
  const got = await mapLimit(ids, 5, (id) => client.meta(id));
  const bad = got.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (bad) throw bad.reason;                               // all or nothing: a page that half arrived is read again
  return got.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
}
/** Pages back through the window, newest first. True when it reaches the start. */
async function lookBack(j: Job, client: GmailClient, search: string, [low, high]: [number, number]): Promise<boolean> {
  const from = new Date(j.state.from!), span = Math.max(1, j.d.now().getTime() - from.getTime());
  let kept = !!j.state.page;                               // a page's token from an earlier run
  while (j.d.now() < j.deadline) {
    let got: { ids: string[]; next: string | null };
    try { got = await client.list(search + gmailSearch(from), j.state.page ?? null, 25); }                  // (a few at a time: one that's refused or cut off is read again)
    catch (e) { if (!kept || !staleToken(e)) throw e; kept = false; j.state.page = null; continue; }      // too old: from the top again
    kept = false;
    const metas = await read(client, got.ids);
    await messages(j, metas, client);                       // replies and bounces count, however they're come across
    if (!got.next) return true;
    j.state.page = got.next; j.state.failures = 0;
    const oldest = Math.min(...metas.map((m) => Date.parse(m.at)), j.d.now().getTime());
    await keep(j, { progress: Math.max(j.mailbox.progress, Math.min(high, Math.round(low + (high - low) * (1 - (oldest - from.getTime()) / span)))) });
  }
  return false;
}
/** From here on, Gmail's history says what's new. */
async function hereNow(j: Job, client: GmailClient): Promise<void> { j.state.historyId = (await client.profile()).historyId; j.state.asOf = j.d.now().toISOString(); }
/** Everything since last time, by Gmail's history; when that's too long ago for it to remember, by date. True when it's all been read. */
async function whatsNew(j: Job, client: GmailClient): Promise<boolean> {
  const since = j.state.historyId!, began = j.d.now().toISOString();
  let page: string | null = null;
  while (j.d.now() < j.deadline) {
    const h = await client.history(since, page);
    delete j.state.lostAt;                                  // it answers: the sign-in works
    if (!h) {
      if (j.state.phase !== "live") return false;           // the look back that's under way finishes first: then by date, from when it began
      const from = j.state.asOf ?? j.mailbox.lastSyncAt ?? j.state.from!;
      await hereNow(j, client);
      Object.assign(j.state, { phase: "all", page: null, from: new Date(Date.parse(from) - 2 * DAY).toISOString() });
      await keep(j);
      return false;
    }
    for (const part of chunks(h.ids, PAGE)) await messages(j, await read(client, part), client);
    if (j.state.phase === "live") j.state.failures = 0;     // (during the first read, one of its pages that keeps failing is still tried less and less often)
    if (!h.next) { Object.assign(j.state, { historyId: h.historyId, asOf: began }); await keep(j); return true; }
    page = h.next;
    if (h.last) { j.state.historyId = h.last; await keep(j); }                                            // cut off here, the next run carries on from this page
  }
  return false;
}
/** New messages: file them, and let replies and bounces end sequences. */
async function messages(j: Job, metas: MailMeta[], client: GmailClient): Promise<void> {
  await fileEmails(j, metas, j.model.settings.recordCreation);
  await signals(j, metas, client);
}
async function fileEmails(j: Job, metas: MailMeta[], creation: Model["settings"]["recordCreation"]): Promise<void> {
  learnAliases(j, metas);
  await j.meet(addressesIn(metas));
  await file(j, metas.map((m) => readEmail(m, j.me, j.dir, creation)).filter((f): f is Fact => !!f), "email");
}
/** File one message straight after sending it. */
export async function fileMessage(d: Deps, model: Model, mailbox: CrmMailbox, client: GmailClient, id: string): Promise<void> {
  const j: Job = { d, model, mailbox, state: {}, deadline: d.now(), ...await whoIsWho(d.admin, model, mailbox), me: { userId: mailbox.userId, address: mailbox.address }, dirty: new Set() };
  const m = await client.meta(id);
  if (!m) return;
  await fileEmails(j, [m], model.settings.recordCreation);
  if (j.dirty.size) await recomputeComms(d, model, [...j.dirty]);
}

async function signals(j: Job, metas: MailMeta[], client: GmailClient): Promise<void> {
  await awayReplies(j, metas, client);
  const { d, model } = j;
  const failed = metas.filter((m) => m.bounceOf);
  const replies = metas.filter((m) => isRealReply(m, j.dir));
  if (!failed.length && !replies.length) return;
  const open = await activeEnrollments(d, model.workspaceId, {
    emails: [...replies.map((m) => m.from!.email), ...failed.flatMap((m) => m.bounceOf!)], threadIds: [...replies, ...failed].map((m) => m.threadId), mailboxId: j.mailbox.id,
  });
  for (const m of failed) {
    // an address that failed: from the notice itself, else whoever that conversation was with
    // (one that's marked already has been dealt with: a look back can come across its notice again)
    const sent = (await many<{ id: Id; to: string[]; error: string | null }>("crm_outbox", d.admin.from("crm_outbox").select("id,to_addrs,error").eq("mailbox_id", j.mailbox.id).eq("thread_id", m.threadId).eq("status", "sent"))).filter((x) => !x.error);
    const ours = new Set(sent.flatMap((x) => x.to));
    const gone = unique([...m.bounceOf!.filter((e) => ours.has(e)), ...(m.bounceOf!.length || ours.size !== 1 ? [] : [...ours])]);
    if (!gone.length) continue;
    await run(d.admin.from("crm_unsubscribes").upsert(gone.map((email) => ({ workspace_id: model.workspaceId, email, reason: "bounce", at: m.at })), { onConflict: "workspace_id,email", ignoreDuplicates: true }));
    await run(d.admin.from("crm_outbox").update({ error: "This bounced: the address didn't accept it." }).in("id", sent.filter((x) => x.to.some((e) => gone.includes(e))).map((x) => x.id)));
    await endAndTell(d, model, open.filter((e) => gone.includes(e.email)), "bounced");
  }
  for (const m of replies) {
    await endAndTell(d, model, open.filter((e) => isAnswer(m, e, j.mailbox.id)), "replied");
  }
  // someone whose address had bounced has written since: it works again
  const alive = new Map<string, number>();
  for (const m of replies) { const e = m.from!.email.toLowerCase(); alive.set(e, Math.max(alive.get(e) ?? 0, Date.parse(m.at))); }
  for (const part of wordChunks([...alive.keys()])) {
    const bounced = (await run<{ email: string; at: string; reason: string | null }[]>(d.admin.from("crm_unsubscribes").select("email,at,reason").eq("workspace_id", model.workspaceId).in("email", part)) ?? []).filter((b) => isBounced(b.reason));
    const back = bounced.filter((b) => alive.get(b.email)! > Date.parse(b.at)).map((b) => b.email);
    if (back.length) await run(d.admin.from("crm_unsubscribes").delete().eq("workspace_id", model.workspaceId).in("reason", ["bounce", "bounced"]).in("email", back));
  }
}
/** An automatic reply says they're away: their sequences wait until they're back. Each is read once, for the date in it, and not kept. */
async function awayReplies(j: Job, metas: MailMeta[], client: GmailClient): Promise<void> {
  const { d, model } = j, had = new Set(j.state.away ?? []);
  // (whatever Gmail calls spam or a draft was never an answer)
  const list = metas.filter((m) => m.autoReply && !m.sent && !m.draft && !m.junk && !m.bounceOf && m.from && !j.dir.members.has(m.from.email.toLowerCase()) && !had.has(m.id));
  if (!list.length) return;
  const open = (await activeEnrollments(d, model.workspaceId, { emails: list.map((m) => m.from!.email) })).filter((e) => e.status === "active");
  for (const m of list) {
    const theirs = open.filter((e) => e.email === m.from!.email.toLowerCase() && Date.parse(m.at) > Date.parse(e.createdAt));
    if (!theirs.length) continue;
    const words = await client.words(m.id), day = localDay(m.at, "Europe/London");
    await waitWhileAway(d, theirs, awayUntil(`${m.subject}.\n${words ?? ""}`, day) ?? addDays(day, AWAY_DEFAULT_DAYS));
    j.state.away = [...had.add(m.id)].slice(-200);
  }
}
/** Older email its owner asked for, 500 at a time: filed like the rest, but too old to say anything about a sequence. */
const OLDER_PART = 500;
async function older(j: Job, client: GmailClient): Promise<void> {
  const { mailbox, state, d } = j;
  const back = mailbox.olderTo ? `${mailbox.olderTo.slice(0, 10)}T00:00:00.000Z` : null;
  const reached = state.reached ?? new Date(Date.parse((mailbox as CrmMailbox & { createdAt: string }).createdAt) - BACK_DAYS * DAY).toISOString();
  if (!back || back >= reached) { if (mailbox.progress < 100) await keep(j, { progress: 100 }); return; }
  if (state.older?.to !== back) state.older = { to: back, from: new Date(Date.parse(reached) + 2 * DAY).toISOString(), page: null };
  const o = state.older, span = Math.max(1, Date.parse(o.from) - Date.parse(o.to));
  let kept = !!o.page;
  for (let n = 0; n < OLDER_PART && d.now() < j.deadline;) {
    let got: { ids: string[]; next: string | null };
    try { got = await client.list(gmailSearch(new Date(o.to), [], new Date(o.from)), o.page, PAGE); }
    catch (e) { if (!kept || !staleToken(e)) throw e; kept = false; o.page = null; continue; }
    kept = false;
    const metas = await read(client, got.ids);
    await fileEmails(j, metas, j.model.settings.recordCreation);
    n += got.ids.length; state.failures = 0;
    if (!got.next) { state.reached = back; delete state.older; await keep(j, { progress: 100 }); return; }
    o.page = got.next;
    const oldest = Math.min(Date.parse(o.from), ...metas.map((m) => Date.parse(m.at)));
    await keep(j, { progress: Math.max(1, Math.min(99, Math.round(100 * (Date.parse(o.from) - oldest) / span))) });
    if (!got.ids.length) n++;
  }
}

/** The start of everything this mailbox has brought in: a year, or further when its owner asked for older email. */
const farBack = (d: Deps, state: SyncState): string => new Date(Math.min(d.now().getTime() - BACK_DAYS * DAY, Date.parse(state.reached ?? "") || Infinity)).toISOString();
/** People and companies added since last time: find their emails from before. */
async function catchUp(j: Job, client: GmailClient): Promise<void> {
  const { d, model, state } = j;
  const people = objectBySlug(model, "people"), companies = objectBySlug(model, "companies");
  const email = people && attrOf(model, people.id, "email", "email_addresses"), domain = companies && attrOf(model, companies.id, "domain", "domains");
  const since = state.checkedAt ?? state.lookedBackAt ?? d.now().toISOString(), now = d.now().toISOString();
  const found: string[] = [], added = new Set<string>();
  for (const a of [email, domain]) {
    if (!a) continue;
    // (however many there are: whoever is passed over now isn't looked up later)
    const rows = await allRows<{ new: unknown; at: string; source: string; actor: Id | null }>("crm_changes", () => d.admin.from("crm_changes").select("new_value,at,source,actor")
      .eq("workspace_id", model.workspaceId).eq("attribute_id", a.id).gt("at", since).order("at").order("id"));
    for (const r of rows) {
      // where everyone who writes gets a record, the look back that made them read their emails too. (Elsewhere it knew them all before it began: anyone
      // made meanwhile came with a new email, and it may have gone past their older ones)
      if (model.settings.recordCreation === "all" && state.lookedBackAt && r.at <= state.lookedBackAt && r.source === "email" && r.actor === j.me.userId) continue;
      for (const v of Array.isArray(r.new) ? r.new : [r.new]) if (typeof v === "string" && v) { found.push(v.toLowerCase()); if (r.source !== "email" && r.source !== "calendar") added.add(v.toLowerCase()); }
    }
  }
  if (domain) await nameRight(j, await recordsWith(d.admin, model.workspaceId, domain, found.filter((x) => !x.includes("@")).slice(0, 1000)), "email");
  // (each person next to their company: one search finds the email of both, and it's read once)
  const queue = unique([...(state.catchUp ?? []), ...found.filter((x) => !(x.includes("@") ? false : isPublicDomain(x)))]).sort((a, b) => domainOf(a).localeCompare(domainOf(b)));
  state.checkedAt = now;
  // an import: one more look back over everything costs less than hundreds of searches. (Not for people a mailbox met, however many: it would also
  // bring back anyone who has been deleted since)
  if (added.size > 300) {
    Object.assign(state, { phase: "all", page: null, catchUp: [], lookUp: undefined, from: farBack(d, state) });
    await keep(j);
    return;
  }
  state.catchUp = queue;
  let kept = !!state.lookUp?.page;                         // a page's token from an earlier run
  while (state.catchUp.length && d.now() < j.deadline) {
    const at: NonNullable<SyncState["lookUp"]> = state.lookUp ??= { who: state.catchUp.slice(0, 8), from: farBack(d, state), page: null, pages: 0 };
    let got: { ids: string[]; next: string | null };
    try { got = await client.list(gmailSearch(new Date(at.from), at.who), at.page, PAGE); }
    catch (e) { if (!kept || !staleToken(e)) throw e; kept = false; delete state.lookUp; continue; }
    kept = false;
    await fileEmails(j, await read(client, got.ids), "none");
    if (got.next && ++at.pages < 10) at.page = got.next;
    else { state.catchUp = state.catchUp.filter((x) => !at.who.includes(x)); delete state.lookUp; }
    state.failures = 0;
    await keep(j);                                          // a long one keeps hold of the mailbox, and carries on from here if it's cut off
  }
  if (!state.catchUp.length) await keep(j);
}

// ---------- calendar ----------
const GOOGLE_FIELDS = "nextPageToken,items(id,iCalUID,recurringEventId,originalStartTime,status,visibility,start,end,summary,created,eventType,hangoutLink,conferenceData(entryPoints(entryPointType,uri)),location,organizer(email,displayName,self),attendees(email,displayName,organizer,self,resource,responseStatus))";
const GRAPH = "https://graph.microsoft.com/v1.0";
/** One pass over the calendar's window (or, once that's done, over what's changed). True when it's complete. */
async function calendar(j: Job): Promise<boolean> {
  const { d, mailbox, state } = j, now = d.now();
  const conn = await calendarFor(d, mailbox);
  if (!conn) return true;
  if (state.calendar?.id !== conn.acc.id) state.calendar = { id: conn.acc.id };
  // a calendar that's never been read gets the whole window, whenever it was connected
  const cal = state.calendar, first = state.phase === "calendar" || !cal.sweptAt;
  const sweep = first || !cal.sweptAt || now.getTime() - Date.parse(cal.sweptAt) > DAY / 2;
  const google = conn.provider === "google";
  if (!first && !google && !sweep && !mailbox.unreadSince && cal.updatedFrom && now.getTime() - Date.parse(cal.updatedFrom) < 15 * MIN) return true;      // Outlook has no "changed since": a look every quarter of an hour
  // (one that hasn't been read for longer than that: from when it was)
  const window = () => ({ from: new Date(Math.min(now.getTime() - (first || (google && !sweep) ? BACK_DAYS : 7) * DAY, Date.parse(cal.updatedFrom ?? "") || Infinity)), to: new Date(now.getTime() + AHEAD_DAYS * DAY), page: null as string | null });
  const saved = first && cal.pass ? { from: new Date(cal.pass.from), to: new Date(cal.pass.to), page: cal.pass.page } : null;
  let kept = !!saved, { from, to, page } = saved ?? window();
  const seen = new Set<string>();
  // the first time it's read since the team's CRM was opened again: what was arranged before then is from while it was closed
  const late = beforeOpening(j.model, cal.updatedFrom);
  for (;;) {
    let events: (CalEvent | null)[], next: string | null;
    try {
      if (google) {
        const r = await providerCall(conn.acc, conn.ports, "https://www.googleapis.com/calendar/v3/calendars/primary/events", { query: {
          singleEvents: "true", showDeleted: "true", maxResults: "250", timeMin: from.toISOString(), timeMax: to.toISOString(), fields: GOOGLE_FIELDS, pageToken: page ?? undefined,
          updatedMin: sweep || !cal.updatedFrom ? undefined : new Date(Date.parse(cal.updatedFrom) - 10 * MIN).toISOString(),
        } });
        events = ((r.items ?? []) as Record<string, unknown>[]).map(googleEvent); next = typeof r.nextPageToken === "string" ? r.nextPageToken : null;
      } else {
        const r = page?.startsWith(`${GRAPH}/`) ? await providerCall(conn.acc, conn.ports, page, { headers: PREFER }) : await providerCall(conn.acc, conn.ports, `${GRAPH}/me/calendar/calendarView`, { headers: PREFER, query: {
          startDateTime: from.toISOString(), endDateTime: to.toISOString(), $top: "200", $select: "id,iCalUId,subject,start,end,isAllDay,isCancelled,createdDateTime,type,sensitivity,attendees,organizer,responseStatus,location,onlineMeeting,onlineMeetingUrl",
        } });
        events = ((r.value ?? []) as Record<string, unknown>[]).map(microsoftEvent);
        const link = r["@odata.nextLink"];
        next = typeof link === "string" && link.startsWith(`${GRAPH}/`) ? link : null;
      }
    } catch (e) {
      if (kept && staleToken(e)) { kept = false; delete cal.pass; ({ from, to, page } = window()); continue; }      // too old: from the top again
      if (e instanceof ProviderError && e.reason === "reconnect") {
        // the sign-in works and it's the calendar that says no: that can pass, so it's given ten minutes
        if (e.status && now.getTime() - Date.parse(cal.refusedAt ??= now.toISOString()) < 10 * MIN) { d.warn("calendar", e.reason); return true; }
        // its sign-in has run out, or the calendar was never allowed: let go of it, so the pages offer to connect it again. Its owner hears, unless it hasn't worked since the last time
        if (!cal.lostAt || (cal.updatedFrom ?? "") > cal.lostAt) await calendarLost(d, mailbox);
        // (it may have been connected again during this very run: a token that was only renewed in it isn't that)
        state.calendar = { ...cal, refusedAt: undefined, lostAt: (e.status ? d.now() : now).toISOString() }; await keep(j, { calendarId: null }); return true;
      }
      // one that can't be read just now doesn't stop the email: say nothing, try next time
      if (e instanceof ProviderError && state.phase === "calendar" && e.reason !== "unavailable" && e.reason !== "timeout") return true;
      if (e instanceof ProviderError && state.phase !== "calendar") { d.warn("calendar", e.reason); return true; }
      throw e;
    }
    kept = false; delete cal.refusedAt;
    const list = events.filter((e): e is CalEvent => !!e);
    for (const e of list) seen.add(eventKey(e));
    await j.meet(list.flatMap((e) => e.attendees.map((a) => a.email)));
    const facts = list.map((e) => ({ e, f: readMeeting(e, j.me, j.dir, j.model.settings.recordCreation) }));
    const made = late ? new Map(facts.flatMap((x) => (x.f ? [[x.f.key, x.e.createdAt] as const] : []))) : null;
    const fresh = await file(j, facts.flatMap((x) => (x.f ? [x.f] : [])), "calendar", made ? (f) => beforeOpening(j.model, made.get(f.key)) : undefined);
    await dropMeetings(j, facts.filter((x) => !x.f).map((x) => eventKey(x.e)));
    await booked(j, facts.flatMap((x) => (x.f && fresh.has(x.f.key) ? [{ fact: x.f, at: x.e.createdAt }] : [])), late);
    if (!next) break;
    page = next;
    if (first) { cal.pass = { from: from.toISOString(), to: to.toISOString(), page: next }; state.failures = 0; await keep(j, state.phase === "calendar" ? { progress: Math.min(7, j.mailbox.progress + 1) } : {}); }
    if (d.now() >= j.deadline) return false;
  }
  if (sweep && !first) {                                   // what was deleted, or moved out of sight, isn't listed: what's no longer there is gone
    // (a day in from each end, where an all-day event's time zone could put it on either side)
    const stored = await allRows<{ externalId: string }>("crm_interactions", () => d.admin.from("crm_interactions").select("external_id").eq("workspace_id", j.model.workspaceId).eq("mailbox_id", mailbox.id).eq("kind", "meeting")
      .gte("at", new Date(from.getTime() + DAY).toISOString()).lte("at", new Date(to.getTime() - DAY).toISOString()).order("id"));
    await dropMeetings(j, stored.map((x) => x.externalId).filter((k) => k && !seen.has(k)));
  }
  delete cal.pass;
  cal.updatedFrom = now.toISOString();
  if (sweep) cal.sweptAt = now.toISOString();
  return true;
}
/** The same, but a meeting that can't be kept, whatever the reason, doesn't stop the email: it's tried again at the next turn. */
const meetings = (j: Job): Promise<boolean> => calendar(j).catch((e) => {
  if (e instanceof ProviderError) throw e;                  // (Google having a moment as the first read begins: that waits)
  j.d.warn("calendar", nameOf(e));
  return true;
});
const PREFER = { Prefer: 'outlook.timezone="UTC"' };
/** The calendar connected under the same address: remembered on the mailbox, found again when it's connected later. */
export async function calendarFor(d: Deps, m: CrmMailbox) {
  const known = m.calendarId ? await connectedAccount(d, "calendar_connections", m.calendarId, m.userId) : null;
  if (known) return known;
  const kept = await run<{ state: SyncState } | null>(d.admin.from("crm_mailbox_state").select("state").eq("mailbox_id", m.id).maybeSingle());
  const id = await findCalendar(d, m.userId, m.address, kept?.state?.calendar?.lostAt);
  if (id !== (m.calendarId ?? null)) { m.calendarId = id; await run(d.admin.from("crm_mailboxes").update({ calendar_id: id }).eq("id", m.id)); }
  return id ? await connectedAccount(d, "calendar_connections", id, m.userId) : null;
}
/** `lostAt`: it was let go of then, so only one that has been connected since will do. (Nor will one whose calendar box was left unticked) */
export async function findCalendar(d: Deps, userId: Id, address: string, lostAt?: string): Promise<Id | null> {
  const rows = await run<{ id: Id; account_email: string | null; scope: string | null; updated_at: string }[]>(d.admin.from("calendar_connections").select("id,account_email,scope,updated_at").eq("user_id", userId)) ?? [];
  return rows.find((r) => (r.account_email ?? "").toLowerCase() === address.toLowerCase() && /calendar/i.test(r.scope || "calendar") && !(lostAt && Date.parse(r.updated_at) <= Date.parse(lostAt)))?.id ?? null;
}
/** Meetings that were cancelled, declined, or no longer have anyone from outside. */
async function dropMeetings(j: Job, keys: string[]): Promise<void> {
  for (const part of wordChunks(unique(keys))) {
    const rows = await many<{ id: Id; participants: Interaction["participants"] }>("crm_interactions", j.d.admin.from("crm_interactions").select("id,participants").eq("workspace_id", j.model.workspaceId).eq("user_id", j.me.userId).in("external_id", part));
    if (!rows.length) continue;
    for (const r of await links(j, rows.map((x) => x.id))) j.dirty.add(r.recordId);
    await run(j.d.admin.from("crm_interactions").delete().in("id", rows.map((r) => r.id)));
  }
}
/** Someone in a sequence has a new meeting in the calendar: that's an answer too. */
async function booked(j: Job, fresh: { fact: Fact; at: string | null }[], late: boolean): Promise<void> {
  // (booked while the team's CRM was closed, it may have been and gone by now)
  const soon = fresh.filter((x) => late || Date.parse(x.fact.at) > j.d.now().getTime() - DAY);
  if (!soon.length) return;
  const open = await activeEnrollments(j.d, j.model.workspaceId, { emails: soon.flatMap((x) => x.fact.people.map((p) => p.email)) });
  const leave = [];
  for (const e of open) {
    if (!soon.some((x) => x.fact.people.some((p) => p.email === e.email) && Date.parse(x.at ?? x.fact.at) > Date.parse(e.createdAt))) continue;
    if ((await sequenceById(j.d, e.sequenceId))?.published?.settings.exitOnMeeting !== false) leave.push(e);
  }
  await endAndTell(j.d, j.model, leave, "meeting");
}

// ---------- filing ----------
const links = (j: Job, ids: Id[]) => many<{ interactionId: Id; recordId: Id }>("crm_interaction_records", j.d.admin.from("crm_interaction_records").select("interaction_id,record_id").in("interaction_id", ids).eq("removed", false).limit(1000));
const texts = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");

/** Who these people are here: their person's record, and the company's. New people are made when they're wanted. */
async function recordsFor(j: Job, facts: Fact[], source: "email" | "calendar", depth: number): Promise<Map<string, Id[]>> {
  const { d, model } = j;
  const out = new Map<string, Id[]>();
  const people = objectBySlug(model, "people"), companies = objectBySlug(model, "companies");
  const email = people && attrOf(model, people.id, "email", "email_addresses");
  const domain = companies && attrOf(model, companies.id, "domain", "domains");
  const everyone = unique(facts.flatMap((f) => f.people.map((p) => p.email)));
  if (!everyone.length) return out;
  const known = email ? await recordsWith(d.admin, model.workspaceId, email, everyone) : new Map<string, CrmRecord>();
  // the fullest name anyone gives for an address: often only their own emails, or an invitation, have it
  const called = new Map<string, NameValue>();
  for (const f of facts) for (const a of f.people) {
    const n = a.name ? nameFor(a) : null, have = called.get(a.email);
    if (n?.last && (!have || n.full.length > have.full.length)) called.set(a.email, n);
  }

  if (people && people.enabled && email) {
    const wanted = new Map<string, Addr>();
    for (const f of facts) for (const a of f.wanted) if (!known.has(a.email) && (!wanted.get(a.email)?.name || (a.name && a.name.length > wanted.get(a.email)!.name.length))) wanted.set(a.email, a);
    const name = model.attributes.find((a) => a.objectId === people.id && a.slug === "name" && !a.archived);
    const owner = asKanbo(d, model.workspaceId, j.me.userId, depth);
    for (const part of chunks([...wanted.values()], 100)) {
      const rows = part.map((a) => {
        const values: Values = { [email.id]: email.multi ? [a.email] : a.email };
        const n = called.get(a.email) ?? nameFor(a);
        if (name) values[name.id] = name.type === "name" ? n : n.full;
        return { values };
      });
      const made = await owner.upsertRecords(people.id, email.id, "create", rows, source);
      const ids = made.flatMap((m) => (m.id ? [m.id] : []));
      const recs = new Map((await many<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").in("id", ids))).map((r) => [r.id, r]));
      for (const m of made) { const r = m.id ? recs.get(m.id) : undefined; if (r && part[m.row]) known.set(part[m.row].email, r); }
      const failed = made.filter((m) => m.outcome === "failed");
      if (failed.length) d.warn("people not made", String(failed.length));
    }
    // somebody first met through a bare address was named after it ("Lee"): now it's known, they get their name, unless a person has given them one since
    const renamed = new Map<Id, NameValue>();
    for (const [e, n] of called) { const r = known.get(e); if (r && r.name !== n.full && r.name === nameFor({ name: "", email: e }).full) renamed.set(r.id, n); }
    if (name) for (const part of chunks([...renamed], 100)) {
      try {
        const { saved } = await owner.saveRecords(people.id, part.map(([id, n]) => ({ id, values: { [name.id]: name.type === "name" ? n : n.full } })), source);
        for (const r of saved) for (const [e, k] of known) if (k.id === r.id) known.set(e, r);
      } catch (e) { d.warn("people not renamed", nameOf(e)); }
    }
  }
  const company = people && model.attributes.find((a) => a.objectId === people.id && a.slug === "company" && a.type === "record");
  const hosts = new Map<string, string[]>();
  for (const e of everyone) { const h = domainOf(e); if (!isPublicDomain(h)) hosts.set(e, unique([h, registrable(h)])); }
  const byDomain = domain && hosts.size ? await recordsWith(d.admin, model.workspaceId, domain, [...hosts.values()].flat()) : new Map<string, CrmRecord>();
  await nameRight(j, byDomain, source, depth);
  for (const e of everyone) {
    const person = known.get(e);
    const at = company && person ? texts(person.values[company.id]) : [];
    const firm = at.length ? null : hosts.get(e)?.map((h) => byDomain.get(h)).find(Boolean);
    out.set(e, unique([...(person ? [person.id] : []), ...at, ...(firm ? [firm.id] : [])]));
  }
  return out;
}

/** Companies the database named after the ending of their address ("Edu", for blue-river.edu.sg) get their own name. */
async function nameRight(j: Job, byDomain: Map<string, CrmRecord>, source: "email" | "calendar", depth = 0): Promise<void> {
  const { d, model } = j, companies = objectBySlug(model, "companies"), name = companies && model.attributes.find((a) => a.objectId === companies.id && a.slug === "name" && a.type === "text" && !a.archived);
  const rows = new Map([...byDomain].filter(([host, r]) => misnamed(r.name, host)).map(([host, r]) => [r.id, nameOfHost(host)]));
  if (!name || !rows.size) return;
  try { await asKanbo(d, model.workspaceId, j.me.userId, depth).saveRecords(companies!.id, [...rows].map(([id, n]) => ({ id, values: { [name.id]: n } })), source); }
  catch (e) { d.warn("companies not renamed", nameOf(e)); }
}

/** Store interactions, once each across the team, on the records they're about. Returns the keys that were new.
 *  One the database won't take, whatever's in it, is left out and never stops the rest: they're halved until it's on its own.
 *  (When it takes none of a good many, it isn't something in them: that's for the next turn)
 *  What's from before the team's CRM was opened again is filed first, and sets nothing off: `old` says which, and for email it's the date on it. */
async function file(j: Job, all: Fact[], source: "email" | "calendar", old = (f: Fact) => source === "email" && beforeOpening(j.model, f.at)): Promise<Set<string>> {
  const fresh = new Set<string>(), facts = [...new Map(all.map((f) => [f.key, f])).values()];
  let out = 0, why: unknown;
  const some = async (part: Fact[], depth: number): Promise<void> => {
    try { return await store(j, part, source, fresh, depth); }
    catch (e) {
      if (!refused(e)) throw e;
      if (part.length === 1) { why = e; if (++out >= 8 && out === facts.length) throw e; return; }
      await some(part.slice(0, part.length >> 1), depth); await some(part.slice(part.length >> 1), depth);
    }
  };
  const before = facts.filter(old), since = before.length ? facts.filter((f) => !before.includes(f)) : facts;
  if (before.length) await some(before, QUIET);
  if (since.length) await some(since, 0);
  if (out) j.d.warn(source === "email" ? "emails left out" : "meetings left out", `${out}, ${nameOf(why)}`);
  return fresh;
}
async function store(j: Job, facts: Fact[], source: "email" | "calendar", fresh: Set<string>, depth: number): Promise<void> {
  const { d, model, mailbox } = j;
  const who = await recordsFor(j, facts, source, depth);
  const about = (f: Fact) => unique(f.people.flatMap((p) => who.get(p.email) ?? []));
  const keep = facts.filter((f) => about(f).length > 0);            // nobody here knows them: nothing is stored
  for (const part of chunks(keep, 100)) {
    const rows = part.map((f) => toRow("crm_interactions", {
      workspaceId: model.workspaceId, kind: f.kind, direction: f.direction, at: f.at, endsAt: f.endsAt, title: f.title, userId: f.userId, protected: f.protected, joinUrl: f.joinUrl ?? null, place: f.place ?? null,
      share: f.userId === mailbox.userId && !f.protected ? mailbox.share : "metadata", threadId: f.threadId, mailboxId: mailbox.id, participants: f.participants, externalId: f.key,
    }));
    const inserted = await run<{ id: Id; external_id: string }[]>(d.admin.from("crm_interactions").upsert(rows, { onConflict: "workspace_id,external_id", ignoreDuplicates: true }).select("id,external_id")) ?? [];
    const ids = new Map(inserted.map((r) => [r.external_id, r.id]));
    for (const k of ids.keys()) fresh.add(k);
    const have = part.filter((f) => !ids.has(f.key));
    for (const keys of wordChunks(have.map((f) => f.key))) {
      const stored = await many<Interaction & { externalId: string }>("crm_interactions", d.admin.from("crm_interactions").select("*").eq("workspace_id", model.workspaceId).in("external_id", keys));
      for (const s of stored) {
        ids.set(s.externalId, s.id);
        const f = part.find((x) => x.key === s.externalId)!;
        await refresh(j, s, f);
      }
    }
    const pairs = part.flatMap((f) => { const id = ids.get(f.key); return id ? about(f).map((r) => ({ interaction_id: id, record_id: r })) : []; });
    for (const p of chunks(pairs, 500)) {
      const { error } = await d.admin.from("crm_interaction_records").upsert(p, { onConflict: "interaction_id,record_id", ignoreDuplicates: true });
      // a record deleted this very moment: file the others one by one
      if (error) for (const one of p) await d.admin.from("crm_interaction_records").upsert(one, { onConflict: "interaction_id,record_id", ignoreDuplicates: true });
    }
    for (const p of pairs) j.dirty.add(p.record_id);
  }
  if (j.dirty.size > 400) await flush(j);
}
/** One that's stored already: a meeting that moved, or an email whose sender's own mailbox has now been read. */
async function refresh(j: Job, s: Interaction, f: Fact): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (s.kind === "meeting" && s.userId === j.me.userId) {
    if (Date.parse(s.at) !== Date.parse(f.at)) patch.at = f.at;
    if (Date.parse(s.endsAt ?? "") !== Date.parse(f.endsAt ?? "")) patch.endsAt = f.endsAt;
    if (s.title !== f.title) patch.title = f.title;
    if (stable(s.participants) !== stable(f.participants)) patch.participants = f.participants;
    if ((s.joinUrl ?? null) !== (f.joinUrl ?? null)) patch.joinUrl = f.joinUrl ?? null;
    if ((s.place ?? null) !== (f.place ?? null)) patch.place = f.place ?? null;
  } else if (s.kind === "email" && f.userId === j.me.userId && f.direction === "out" && s.mailboxId && s.mailboxId !== j.mailbox.id && s.userId !== null) {
    // it's the sender's email: theirs to share, no more widely than either of them does. (In another mailbox of theirs already, it stays as they left it)
    const own = s.userId === j.me.userId;
    if (!own || (await mailboxById(j.d.admin, s.mailboxId))?.userId !== j.me.userId) Object.assign(patch, { userId: j.me.userId, mailboxId: j.mailbox.id, threadId: f.threadId, direction: "out", share: own ? j.mailbox.share : lessShared(s.share, j.mailbox.share), ...(own ? {} : { shareWith: [] }) });
  } else if (s.userId === null) {
    // whoever had it has gone, and what they shared with them: it's shared no more widely than this mailbox is
    Object.assign(patch, { userId: f.userId, mailboxId: j.mailbox.id, threadId: f.threadId, share: f.userId === j.me.userId ? lessShared(s.share, j.mailbox.share) : "metadata", shareWith: [] });
  }
  // from a mailbox of theirs that was taken out, and is back: the way to its text is too
  if (s.userId === j.me.userId && !s.mailboxId) Object.assign(patch, { mailboxId: j.mailbox.id, threadId: f.threadId, share: j.mailbox.share, ...(s.protected ? {} : { title: f.title }) });
  // with a protected address, however it was filed before: nobody sees more than who and when
  if (f.protected && !s.protected) Object.assign(patch, { protected: true, share: "metadata", title: null, joinUrl: null, place: null });
  else if (patch.share && (f.protected || s.protected)) patch.share = "metadata";
  if (Object.keys(patch).length) await run(j.d.admin.from("crm_interactions").update(toRow("crm_interactions", patch)).eq("id", s.id));
}

/** Take out what this mailbox has filed already with people its owner now keeps out: whatever it wouldn't file today. What stays, stays without them. */
export async function removeBlocked(d: Deps, model: Model, mailbox: CrmMailbox): Promise<Id[]> {
  const list = mailbox.blockList ?? [];
  if (!list.length) return [];
  const { dir } = await whoIsWho(d.admin, model, mailbox), touched = new Set<Id>();
  const rows = await allRows<{ id: Id; kind: string; direction: string | null; participants: Interaction["participants"] }>("crm_interactions", () => d.admin.from("crm_interactions").select("id,kind,direction,participants").eq("workspace_id", model.workspaceId).eq("mailbox_id", mailbox.id).order("id"));
  const with_ = rows.filter((r) => r.participants.some((p) => listed(list, p.email)));
  const others = (r: typeof rows[number]) => r.participants.filter((p) => !listed(list, p.email));
  const left = (r: typeof rows[number]) => others(r).filter((p) => classify(p.email, dir) === "outside").length;
  const stays = with_.filter((r) => left(r) > (r.kind === "email" && r.direction === "in" ? 1 : 0)), goes = with_.filter((r) => !stays.includes(r));
  await inParts(goes.map((r) => r.id), 100, async (part) => {
    for (const l of await allRows<{ recordId: Id }>("crm_interaction_records", () => d.admin.from("crm_interaction_records").select("record_id").in("interaction_id", part).order("interaction_id").order("record_id"))) touched.add(l.recordId);
    await run(d.admin.from("crm_interactions").delete().in("id", part));
  });
  const people = objectBySlug(model, "people"), email = people && attrOf(model, people.id, "email", "email_addresses");
  const known = email ? await recordsWith(d.admin, model.workspaceId, email, unique(stays.flatMap((r) => r.participants.map((p) => p.email.toLowerCase()).filter((e) => listed(list, e))))) : new Map<string, CrmRecord>();
  await inParts(stays, 1, async ([r]) => {
    const theirs = unique(r.participants.flatMap((p) => { const x = listed(list, p.email) ? known.get(p.email.toLowerCase()) : null; return x ? [x.id] : []; }));
    await run(d.admin.from("crm_interactions").update({ participants: others(r) }).eq("id", r.id));
    if (theirs.length) await run(d.admin.from("crm_interaction_records").delete().eq("interaction_id", r.id).eq("by_hand", false).in("record_id", theirs));
    for (const id of theirs) touched.add(id);
  });
  return [...touched];
}

// ---------- first, last and next contact ----------
async function flush(j: Job): Promise<void> {
  const ids = [...j.dirty];
  for (const part of chunks(ids, 100)) { await recomputeComms(j.d, j.model, part); for (const id of part) j.dirty.delete(id); }
}
/** Work out these records' contact dates and connection strength again, from their interactions. */
export async function recomputeComms(d: Deps, model: Pick<Model, "workspaceId">, recordIds: Id[]): Promise<void> {
  for (const part of chunks(unique(recordIds), 50)) {
    const pairs = await allRows<{ recordId: Id; interactionId: Id }>("crm_interaction_records", () => d.admin.from("crm_interaction_records").select("record_id,interaction_id").in("record_id", part).eq("removed", false).order("record_id").order("interaction_id"));
    const facts = new Map<Id, Interaction>();
    for (const ids of chunks(unique(pairs.map((p) => p.interactionId)), 100)) {
      for (const i of await many<Interaction>("crm_interactions", d.admin.from("crm_interactions").select("id,workspace_id,kind,direction,at,ends_at,user_id,participants").in("id", ids))) facts.set(i.id, i);
    }
    const now = await many<{ id: Id; comms: Comms | null }>("crm_records", d.admin.from("crm_records").select("id,comms").eq("workspace_id", model.workspaceId).in("id", part));
    const rows: { recordId: Id; comms: Comms | null }[] = [];
    for (const r of now) {
      const mine = pairs.filter((p) => p.recordId === r.id).map((p) => facts.get(p.interactionId)).filter((x): x is Interaction => !!x);
      const next = mine.length ? commsFrom(mine, d.now()) : null;
      if (stable(next) !== stable(r.comms)) rows.push({ recordId: r.id, comms: next });
    }
    if (rows.length) await run(d.admin.rpc("crm_svc_set_comms", { p_ws: model.workspaceId, p_rows: rows }));
  }
}
const stable = (v: unknown): string => JSON.stringify(v ?? null, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** Meetings that have now happened: "next" becomes "last". In one workspace, or all of them. */
export async function passTime(d: Deps, ws: Id | null): Promise<void> {
  const rows = await run<{ id: Id; workspace_id: Id }[]>(within(d, ws, "crm_records", "id,workspace_id").lt("comms->next->>at", d.now().toISOString()).limit(200)) ?? [];
  for (const id of unique(rows.map((r) => r.workspace_id))) await recomputeComms(d, { workspaceId: id }, rows.filter((r) => r.workspace_id === id).map((r) => r.id));
}
/** Read a mailbox's whole window again: something that was filed from another mailbox has been deleted. */
export async function lookBackAgain(d: Deps, mailboxId: Id): Promise<boolean> {
  const state = await lease(d, mailboxId);
  if (!state) return false;
  const next: SyncState = state.phase ? { ...state, phase: "calendar", page: null, from: farBack(d, state) } : state;
  await run(d.admin.from("crm_mailbox_state").update({ state: next, lease_until: null }).eq("mailbox_id", mailboxId));
  return true;
}
/** Once a day, connections nobody has kept up fade a little: 200 records at a time. Kept on the workspace's first mailbox. */
export async function fadeConnections(d: Deps, model: Model, mailboxId: Id): Promise<void> {
  const state = (await run<{ state: SyncState } | null>(d.admin.from("crm_mailbox_state").select("state").eq("mailbox_id", mailboxId).maybeSingle()))?.state;
  if (!state || state.phase !== "live") return;
  const day = d.now().toISOString().slice(0, 10);
  const at = state.faded?.day === day ? state.faded : { day, after: "00000000-0000-0000-0000-000000000000" };
  if (at.after === null) return;
  const rows = await run<{ id: Id }[]>(d.admin.from("crm_records").select("id").eq("workspace_id", model.workspaceId).not("comms", "is", null).gt("id", at.after).order("id").limit(200)) ?? [];
  const mine = await lease(d, mailboxId);
  if (!mine) return;                                       // it's being synced: next time
  await recomputeComms(d, model, rows.map((r) => r.id));
  await run(d.admin.from("crm_mailbox_state").update({ state: { ...mine, faded: { day, after: rows.length < 200 ? null : rows[rows.length - 1].id } }, lease_until: null }).eq("mailbox_id", mailboxId));
}

/** The mailboxes whose turn it is: never read, not for a few minutes, or with more to read. Whoever was last tried longest ago goes first,
 *  so ones that keep failing never hold up the rest. */
export async function dueMailboxes(d: Deps, ws: Id | null, limit = 20): Promise<CrmMailbox[]> {
  const now = d.now(), stale = new Date(now.getTime() - SYNC_EVERY_MS).toISOString();
  const more = await run<{ mailbox_id: Id }[]>(everybodys(d, "crm_mailbox_state").select("mailbox_id").eq("state->>more", "true").order("updated_at", { ascending: false }).limit(100)) ?? [];
  const due = await allRows<{ id: Id; workspaceId: Id }>("crm_mailboxes", () => within(d, ws, "crm_mailboxes", "id,workspace_id").eq("enabled", true).or(`last_sync_at.is.null,last_sync_at.lt.${stale},progress.lt.100${more.map((s) => `,id.eq.${s.mailbox_id}`).join("")}`).order("id"));
  const tried = new Map<Id, number>(), waiting = new Map<Id, string | null>();
  for (const part of chunks(due.map((b) => b.id), 100)) {
    for (const s of await run<{ mailbox_id: Id; updated_at: string }[]>(d.admin.from("crm_mailbox_state").select("mailbox_id,updated_at").in("mailbox_id", part)) ?? []) tried.set(s.mailbox_id, Date.parse(s.updated_at));
    for (const s of await run<{ mailbox_id: Id; lostAt: string | null }[]>(d.admin.from("crm_mailbox_state").select("mailbox_id,state->>lostAt").in("mailbox_id", part).gt("state->>retryAt", now.toISOString())) ?? []) waiting.set(s.mailbox_id, s.lostAt);
  }
  // disconnected in Mail or its sign-in ran out, and connected again since: the reason to wait has gone
  for (const part of chunks([...waiting.keys()], 100)) {
    const held = await run<{ id: Id; user_id: Id; address: string; mail_account_id: Id | null }[]>(d.admin.from("crm_mailboxes").select("id,user_id,address,mail_account_id").in("id", part)) ?? [];
    const back = await run<{ user_id: Id; account_email: string | null; updated_at: string }[]>(d.admin.from("mail_accounts").select("user_id,account_email,updated_at").eq("provider", "google").in("user_id", unique(held.map((m) => m.user_id)))) ?? [];
    for (const m of held) if (back.some((a) => a.user_id === m.user_id && (a.account_email ?? "").trim().toLowerCase() === m.address.toLowerCase() && (!m.mail_account_id || Date.parse(a.updated_at) > Date.parse(waiting.get(m.id) ?? "")))) waiting.delete(m.id);
  }
  const next = due.map((b) => b.id).filter((id) => !waiting.has(id)).sort((a, b) => (tried.get(a) ?? 0) - (tried.get(b) ?? 0)).slice(0, limit);
  if (!next.length) return [];
  const boxes = new Map((await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").select("*").in("id", next))).map((b) => [b.id, b]));
  return next.map((id) => boxes.get(id)).filter((b): b is CrmMailbox => !!b);
}
export type { ShareLevel };
export const rowOfInteraction = (r: Record<string, unknown>) => fromRow<Interaction>("crm_interactions", r);
