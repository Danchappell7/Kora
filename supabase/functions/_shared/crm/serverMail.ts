// ============================================================
// KANBO CRM server — the actions about email: mailboxes, reading and sharing
// an email, sending, and enrolling in a sequence. serverActions.ts adds these
// to the rest; the caller has been checked before any of them runs, and what
// they may do is decided again in each one. (The email lane's file.)
// ============================================================
import { AiError } from "./ai.ts";
import { ProviderError } from "./gmail.ts";
import {
  allRows, attrOf, chunks, CrmFail, forbidden, inParts, invalid, isAdminOf, isId, levelOf, LiveCtx, many, notFound, notice, objectBySlug, one, recordLink, recordsWith, run, stableId, toRow, unique,
} from "./serverDb.ts";
import { callerRecord, callerRecords } from "./serverAi.ts";
import { cleanMailHtml, mailHtmlText, splitQuote, splitQuoteHtml, textToMailHtml } from "./mailHtml.ts";
import { addressList, blockedAddresses, CLEARED, gmailOf, mailboxById, mailFiles, MASS_BYTES, onceOnly, pumpOutbox, queueEmails, refuseReason, sendOne, spread, sweepFiles, withOptOut, type OutboxRow, type SendHooks } from "./serverSend.ts";
import { changeEnrollment, emailOf, ENROLL_MAX, enroll, mayUse, pumpSequences, sequenceCache, sequenceHooks, type SequenceCache } from "./serverSequences.ts";
import { accountFor, BACK_DAYS, calendarFor, dueMailboxes, fadeConnections, fileMessage, findCalendar, lookBackAgain, passTime, readSendAs, recomputeComms, removeBlocked, syncMailbox } from "./serverSync.ts";
import { by, type Caller, type Deps } from "./server.ts";
import { SEND_LIMITS } from "./sequence.ts";
import { listed } from "./sync.ts";
import { addDays, validDay } from "./time.ts";
import { renderTokens, renderTokensHtml, senderVars } from "./tokens.ts";
import type { CrmMailbox, CrmRecord, Id, Interaction, MailSignature, OutboxItem, ShareLevel } from "./types.ts";

export type Q = Record<string, unknown>;
export type Handler = (d: Deps, c: Caller, q: Q) => Promise<unknown>;
const MIN = 60_000, SEC = 1000;
const SHARES: ShareLevel[] = ["metadata", "subject", "full"];

const toItem = (r: OutboxRow): OutboxItem => { const { attempts: _a, claimedAt: _c, messageId: _m, protected: _p, ...item } = r; return item; };
export const cacheFor = (d: Deps, c?: Caller): SequenceCache => sequenceCache(d, c?.model);
/** What a sent email sets off: its sequence moves on, and it's on the timeline straight away. */
export const hooksFor = (d: Deps, cache: SequenceCache): SendHooks => ({
  ...sequenceHooks(d, cache),
  async names(row) {
    const model = await cache.model(row.workspaceId), all = unique([...row.to, ...row.cc, ...row.bcc].map((e) => e.toLowerCase())), out = new Map<string, string>();
    for (const m of model.members) if (m.role !== "guest" && all.includes(m.email)) out.set(m.email, m.name);
    const people = objectBySlug(model, "people"), email = people && levelOf(model, row.userId, people.access) > 0 ? attrOf(model, people.id, "email", "email_addresses") : undefined;
    // (a record somebody only ever knew by an address is called by it: that isn't a name)
    if (email) for (const [address, r] of await recordsWith(d.admin, row.workspaceId, email, all)) if (r.name.trim() && !r.name.includes("@")) out.set(address.toLowerCase(), r.name);
    return out;
  },
  async sent(mailbox, id) { await fileMessage(d, await cache.model(mailbox.workspaceId), mailbox, await gmailOf(d, mailbox), id); },
});
async function ownMailbox(d: Deps, c: Caller, id: unknown): Promise<CrmMailbox> {
  const m = isId(id) ? await mailboxById(d.admin, id) : null;
  if (!m || m.workspaceId !== c.model.workspaceId) throw notFound("That mailbox isn't in the CRM any more.");
  if (m.userId !== c.userId) throw forbidden("You can only use your own mailbox.");
  return m;
}
/** `lent`: a teammate's will do, if they've said this person may send from it (sequences only). */
async function sendingMailbox(d: Deps, c: Caller, id: unknown, lent = false): Promise<CrmMailbox> {
  if (!id) throw invalid("Choose which mailbox to send from.");
  const box = lent && isId(id) ? await mailboxById(d.admin, id) : null;
  const m = box && box.workspaceId === c.model.workspaceId && box.userId !== c.userId && mayUse(box, c.userId) && c.model.members.some((x) => x.id === box.userId && x.role !== "guest") ? box : await ownMailbox(d, c, id);
  if (!m.enabled) throw invalid(`${m.address} is paused in the CRM. Switch it back on to send from it.`);
  // (disconnected and connected again in Mail: it's found again here, without waiting for the next sync)
  if (!m.mailAccountId && !(await accountFor(d, m))) throw new CrmFail("RECONNECT", `Kanbo lost its connection to ${m.address}. Connect it again in Mail, then carry on.`);
  return m;
}
/** An email or meeting the caller can see on some record of theirs, or that's their own. */
async function interaction(d: Deps, c: Caller, id: unknown): Promise<{ i: Interaction; records: CrmRecord[] }> {
  const gone = () => notFound("That email isn't here any more.");
  const i = isId(id) ? await one<Interaction>("crm_interactions", d.admin.from("crm_interactions").select("*").eq("workspace_id", c.model.workspaceId).eq("id", id).maybeSingle()) : null;
  if (!i) throw gone();
  const ids = (await run<{ record_id: Id }[]>(d.admin.from("crm_interaction_records").select("record_id").eq("interaction_id", i.id).eq("removed", false).limit(100)) ?? []).map((r) => r.record_id);
  const records = ids.length ? await callerRecords(c, ids, 100) : [];
  if (!records.length && i.userId !== c.userId) throw gone();
  return { i, records };
}
/** When an email should go: the time asked for, now, or after a short hold for Undo (counted here: the asker's clock may be wrong). */
function when(d: Deps, q: Q): Date {
  const v = q.sendAt, hold = Number(q.holdMs);
  if (q.holdMs !== undefined && q.holdMs !== null && Number.isFinite(hold)) return by(d, Math.max(0, Math.min(MIN, hold)));
  if (v === undefined || v === null || v === "") return d.now();
  const t = Date.parse(String(v));
  if (Number.isNaN(t)) throw invalid("Choose when to send it.");
  if (t > d.now().getTime() + 366 * 24 * 60 * MIN) throw invalid("Choose a time within the next year.");
  return new Date(Math.max(t, d.now().getTime()));
}
const asked = (q: Q) => `${q.sendAt ?? ""}|${q.holdMs ?? ""}`;
/** Send it when its short hold is over, without waiting for the next minute's tick. */
function soon(d: Deps, c: Caller, row: OutboxRow): void {
  const wait = Date.parse(row.sendAt) - d.now().getTime();
  if (row.status !== "queued" || wait > 90 * SEC) return;
  d.background((async () => { if (wait > 0) await d.sleep(wait + 50); await sendOne(d, row.id, hooksFor(d, cacheFor(d, c))); })());
}

// ---------- mailboxes ----------
const SIGNATURE = 20_000;
/** An address or a domain, as people type it ("@acme.com", "https://acme.com"), tidied; "" when it's neither. */
const keepOut = (v: unknown): string => {
  const x = String(v ?? "").trim().toLowerCase().replace(/^\*?[@.]/, "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "");
  return x.length <= 320 && /^([^\s@,;<>"]+@)?[a-z0-9\u00a1-\uffff](?:[a-z0-9\u00a1-\uffff.-]*)\.[a-z0-9\u00a1-\uffff-]{2,}$/.test(x) ? x : "";
};
const teammates = (c: Caller, v: unknown): Id[] => unique((Array.isArray(v) ? v : []).filter((id): id is Id => c.model.members.some((m) => m.id === id && m.role !== "guest") && id !== c.userId));
function signaturesFrom(v: unknown): MailSignature[] {
  if (!Array.isArray(v)) throw invalid("Those signatures didn't arrive properly. Try again.");
  if (v.length > 10) throw new CrmFail("CRM_LIMIT", "A mailbox can have up to 10 signatures.");
  const out = v.map((x: Partial<MailSignature> | null, i): MailSignature => {
    const raw = String(x?.html ?? "");
    if (raw.length > SIGNATURE) throw invalid("That signature is too long.");
    const html = cleanMailHtml(raw);
    if (html.length > SIGNATURE) throw invalid("That signature is too long.");
    return { id: String(x?.id ?? "").trim().slice(0, 100) || crypto.randomUUID(), name: String(x?.name ?? "").trim().slice(0, 100) || `Signature ${i + 1}`, html };
  });
  if (new Set(out.map((s) => s.id)).size < out.length) throw invalid("Two of those signatures are the same one.");
  return out;
}
/** What these settings become. `signature` is always the usual one's words, for anything that only reads those. */
function mailboxPatch(c: Caller, q: Q, old: CrmMailbox | null): Partial<CrmMailbox> {
  const patch: Partial<CrmMailbox> = {};
  if (q.share !== undefined) { if (!SHARES.includes(q.share as ShareLevel)) throw invalid("Choose what teammates can see."); patch.share = q.share as ShareLevel; }
  if (q.shareWith !== undefined) patch.shareWith = teammates(c, q.shareWith);
  if (q.senders !== undefined) { patch.senders = teammates(c, q.senders); if (patch.senders.length > 50) throw new CrmFail("CRM_LIMIT", "Up to 50 people can send from a mailbox."); }
  if (q.blockList !== undefined) {
    const list = (Array.isArray(q.blockList) ? q.blockList : []).filter((x) => String(x ?? "").trim()), bad = list.find((x) => !keepOut(x));
    if (bad !== undefined) throw invalid(`"${String(bad).trim().slice(0, 80)}" isn't an address or a domain.`);
    patch.blockList = unique(list.map(keepOut)).sort();
    if (patch.blockList.length > 500) throw new CrmFail("CRM_LIMIT", "You can keep out up to 500 addresses and domains.");
  }
  if (q.enabled !== undefined) patch.enabled = q.enabled === true;
  if (q.signature !== undefined && String(q.signature).length > SIGNATURE) throw invalid("That signature is too long.");
  if (q.signatures !== undefined) patch.signatures = signaturesFrom(q.signatures);
  const all = patch.signatures ?? old?.signatures ?? [];
  if (q.defaultSignature !== undefined) {
    const id = q.defaultSignature === null || q.defaultSignature === "" ? null : String(q.defaultSignature);
    if (id && !all.some((s) => s.id === id)) throw invalid("That signature isn't there any more.");
    patch.defaultSignature = id;
  } else if (patch.signatures && old?.defaultSignature && !all.some((s) => s.id === old.defaultSignature)) patch.defaultSignature = null;
  const usual = all.find((s) => s.id === (patch.defaultSignature !== undefined ? patch.defaultSignature : old?.defaultSignature));
  if (patch.signatures || patch.defaultSignature !== undefined) patch.signature = usual ? mailHtmlText(usual.html).slice(0, SIGNATURE) : "";
  else if (q.signature !== undefined) {
    patch.signature = String(q.signature);
    if (usual) patch.signatures = all.map((s) => (s.id === usual.id ? { ...s, html: textToMailHtml(patch.signature!) } : s));
  }
  return patch;
}
async function saveMailbox(d: Deps, c: Caller, q: Q): Promise<CrmMailbox> {
  const old = q.id ? await ownMailbox(d, c, q.id) : null;
  const patch = mailboxPatch(c, q, old);

  let box = old;
  if (!old || (isId(q.mailAccountId) && q.mailAccountId !== old.mailAccountId)) {
    const account = isId(q.mailAccountId) ? await one<{ id: Id; provider: string; accountEmail: string }>("mail_accounts", d.admin.from("mail_accounts").select("id,provider,account_email").eq("id", q.mailAccountId).eq("user_id", c.userId).maybeSingle()) : null;
    if (!account) throw notFound("That mailbox isn't connected to Kanbo Mail any more. Connect it there first.");
    if (account.provider !== "google") throw invalid("The CRM can only read Gmail and Google Workspace mailboxes for now.");
    const address = account.accountEmail.toLowerCase();
    if (old && old.address.toLowerCase() !== address) throw invalid(`That's a different mailbox. Connect ${old.address} again, or add ${address} on its own.`);
    // one whose sign-in has run out is found out now, not after they've been told it's in. (Google having a moment stops nobody)
    try { await (await gmailOf(d, { mailAccountId: account.id, userId: c.userId })).profile(); }
    catch (e) { if (!(e instanceof ProviderError)) throw e; if (e.reason === "reconnect") throw new CrmFail("RECONNECT", `Google wants you to sign in to ${address} again first.`); }
    // the same address again (it was reconnected in Mail): the mailbox it was before
    box ??= (await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").select("*").eq("workspace_id", c.model.workspaceId).eq("user_id", c.userId))).find((m) => m.address.toLowerCase() === address) ?? null;
    // (a calendar this mailbox had to let go of isn't found again until it has been connected again)
    const calendarId = box ? (await calendarFor(d, box))?.acc.id ?? null : await findCalendar(d, c.userId, address);
    Object.assign(patch, { mailAccountId: account.id, calendarId, error: null });
    if (!box) {
      const made = await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").upsert({ ...toRow("crm_mailboxes", { share: "metadata", ...patch, workspaceId: c.model.workspaceId, userId: c.userId, address }), id: await stableId("crm-mailbox", c.model.workspaceId, c.userId, address) }, { onConflict: "id" }).select("*"));
      if (!made[0]) throw new CrmFail("UNKNOWN", "That mailbox wasn't added. Try again.");
      if (made[0].enabled) d.background(syncMailbox(d, c.model, { ...made[0] }, by(d, 100 * SEC)));
      return made[0];
    }
  }
  if (Object.keys(patch).length) [box] = await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").update(toRow("crm_mailboxes", patch)).eq("id", box!.id).select("*"));
  if (!box) throw notFound("That mailbox isn't in the CRM any more.");
  // emails that had the mailbox's own setting follow it; ones shared (or kept back) one by one stay as they were left
  if (old && patch.share && patch.share !== old.share) await run(d.admin.from("crm_interactions").update({ share: patch.share }).eq("workspace_id", c.model.workspaceId).eq("mailbox_id", old.id).eq("user_id", c.userId).eq("share", old.share).eq("protected", false));
  if (old?.enabled && patch.enabled === false) {
    const sending = (await many<{ id: Id }>("crm_enrollments", d.admin.from("crm_enrollments").update({ status: "paused", next_at: null }).eq("mailbox_id", old.id).eq("status", "active").select("id"))).map((e) => e.id);
    for (const part of chunks(sending, 100)) await run(d.admin.from("crm_outbox").delete().in("enrollment_id", part).eq("status", "queued"));
  }
  if (q.removeFiled === true && box.blockList?.length) {
    const touched = await removeBlocked(d, c.model, box);
    // a teammate may have had some of the same email: that's theirs to keep, and their mailbox puts it back
    const others = touched.length ? await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").select("*").eq("workspace_id", c.model.workspaceId).eq("enabled", true).neq("id", box.id)) : [];
    if (touched.length) d.background((async () => {
      await recomputeComms(d, c.model, touched);
      for (const o of others) for (let i = 0; i < 20 && !(await lookBackAgain(d, o.id)); i++) await d.sleep(5 * SEC);
    })());
  }
  if (box.enabled && (patch.mailAccountId || (patch.enabled && !old?.enabled))) d.background(syncMailbox(d, c.model, { ...box }, by(d, 100 * SEC)));
  return box;
}
async function removeMailbox(d: Deps, c: Caller, q: Q): Promise<null> {
  const m = isId(q.id) ? await mailboxById(d.admin, q.id) : null;
  if (!m || m.workspaceId !== c.model.workspaceId) return null;                // gone already
  if (m.userId !== c.userId && !isAdminOf(c.model, c.userId)) throw forbidden("Only its owner or a workspace admin can take a mailbox out.");
  await run(d.admin.from("crm_mailboxes").update({ enabled: false }).eq("id", m.id));       // nothing new is read or sent from here on
  if (q.deleteHistory) {
    const ids = (await allRows<{ id: Id }>("crm_interactions", () => d.admin.from("crm_interactions").select("id").eq("workspace_id", c.model.workspaceId).eq("mailbox_id", m.id).order("id"))).map((r) => r.id);
    const touched = new Set<Id>();
    await inParts(ids, 100, async (part) => {
      for (const l of await allRows<{ recordId: Id }>("crm_interaction_records", () => d.admin.from("crm_interaction_records").select("record_id").in("interaction_id", part).order("interaction_id").order("record_id"))) touched.add(l.recordId);
      await run(d.admin.from("crm_interactions").delete().in("id", part));
    });
    // a teammate may have some of the same conversations: their mailboxes put those back
    const others = ids.length ? await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").select("*").eq("workspace_id", c.model.workspaceId).eq("enabled", true).neq("id", m.id)) : [];
    d.background((async () => {
      await recomputeComms(d, c.model, [...touched]);
      for (const o of others) for (let i = 0; i < 20 && !(await lookBackAgain(d, o.id)); i++) await d.sleep(5 * SEC);
    })());
  } else {
    // who and when stay; the way back to the text goes
    await run(d.admin.from("crm_interactions").update({ title: null, share: "metadata", share_with: [], join_url: null, place: null, mailbox_id: null, thread_id: null }).eq("workspace_id", c.model.workspaceId).eq("mailbox_id", m.id));
  }
  // whoever's part-way through a sequence it sends stops there. Who had it, who replied and the rest of its results stay
  await run(d.admin.from("crm_enrollments").update({ status: "exited", ended_at: d.now().toISOString(), next_at: null }).eq("mailbox_id", m.id).in("status", ["active", "paused"]));
  await run(d.admin.from("crm_mailboxes").delete().eq("id", m.id));
  return null;
}

// ---------- reading an email ----------
/** Every address the caller writes from. */
async function addressesOf(d: Deps, c: Caller): Promise<Set<string>> {
  const [boxes, accounts] = await Promise.all([
    run<{ address: string }[]>(d.admin.from("crm_mailboxes").select("address").eq("workspace_id", c.model.workspaceId).eq("user_id", c.userId)),
    run<{ account_email: string }[]>(d.admin.from("mail_accounts").select("account_email").eq("user_id", c.userId)),
  ]);
  return new Set([c.member.email, ...(boxes ?? []).map((b) => b.address), ...(accounts ?? []).map((a) => a.account_email)].filter(Boolean).map((a) => a.toLowerCase()));
}
const bare = (id: string) => id.trim().replace(/^<|>$/g, "").toLowerCase();
const PROTECTED = "This is with a protected address, so only its owner can open it.";
/** A conversation in the mailbox it came from, down to the messages this person may read. */
async function readable(d: Deps, c: Caller, id: unknown) {
  const { i } = await interaction(d, c, id);
  if (i.kind !== "email") throw invalid("Only emails can be opened.");
  const owner = c.model.members.find((m) => m.id === i.userId)?.name ?? "Its owner";
  const box = i.mailboxId ? await mailboxById(d.admin, i.mailboxId) : null;
  // the mailbox's owner reads all of it; whoever wrote (or got) one of its emails doesn't, when the mailbox is a colleague's
  const mine = box?.userId === c.userId, took = i.userId === c.userId, trusted = !!box?.shareWith.includes(c.userId);
  if (i.protected && !mine && !took) throw forbidden(PROTECTED);
  if (!mine && !took && !trusted && i.share !== "full" && !i.shareWith?.includes(c.userId)) throw forbidden(`${owner} hasn't shared this email's text. You can ask them to.`);
  if (!box?.mailAccountId || !i.threadId) throw notFound("The mailbox this came from isn't in the CRM any more, so its text can't be opened.");
  const client = await gmailOf(d, box), t = await client.thread(i.threadId);
  if (!t) throw notFound("This conversation isn't in the mailbox any more.");
  // someone else reads only the messages that are shared: not one the owner kept back, nor a side chat among colleagues
  let messages = t.messages;
  if (!mine) {
    const rows = await run<{ external_id: string | null; share: ShareLevel; share_with: Id[] | null; protected: boolean }[]>(d.admin.from("crm_interactions").select("external_id,share,share_with,protected").eq("workspace_id", c.model.workspaceId).eq("mailbox_id", box.id).eq("thread_id", i.threadId)) ?? [];
    const row = new Map(rows.map((x) => [x.external_id, x])), keyOf = (m: { id: string; messageId: string }) => `m:${m.messageId ? bare(m.messageId) : `${box.address.toLowerCase()}:${m.id}`}`;
    const me = took ? await addressesOf(d, c) : new Set<string>();
    const may = (m: typeof messages[number], people: string[]): boolean => {
      const r = row.get(keyOf(m));
      // one message with a protected address in a conversation that's otherwise shared stays its owner's
      if (r?.protected || people.some((a) => listed(c.model.settings.protectedList ?? [], a))) return false;
      return trusted || r?.share === "full" || !!r?.share_with?.includes(c.userId);
    };
    // whom its owner keeps out is nobody else's business: not what they wrote, nor that they were copied in
    const keptOut = [...box.blockList ?? [], ...c.model.settings.blockList ?? []], kept = (a: { email: string } | null) => !!a && listed(keptOut, a.email);
    messages = messages.flatMap((m) => {
      const people = [m.from, ...m.to, ...m.cc].flatMap((a) => (a ? [a.email.toLowerCase()] : []));
      if (people.some((a) => me.has(a))) return [m];
      if (kept(m.from) || (!row.has(keyOf(m)) && [...m.to, ...m.cc].some(kept)) || !may(m, people)) return [];
      return [{ ...m, to: m.to.filter((a) => !kept(a)), cc: m.cc.filter((a) => !kept(a)) }];
    });
  }
  if (!messages.length) throw notFound("This email isn't in the mailbox any more.");
  return { client, messages };
}
/** A file someone received, or sent, with an email they may read. Fetched from the mailbox each time and never kept. */
async function attachment(d: Deps, c: Caller, q: Q): Promise<{ name: string; mime: string; data: string }> {
  const { client, messages } = await readable(d, c, q.interactionId);
  const gone = () => notFound("That file isn't in the mailbox any more.");
  const m = messages.find((x) => x.id === q.messageId);
  if (!m || typeof q.attachmentId !== "string") throw gone();
  const got = await client.attachment(m.id, q.attachmentId);
  if (!got?.data) throw gone();
  // (Gmail names the same file differently each time it's asked, so its size says which one it is)
  const f = m.attachments.find((a) => a.id === q.attachmentId) ?? m.attachments.find((a) => a.size === got.size) ?? (m.attachments.length === 1 ? m.attachments[0] : undefined);
  if (!f) throw gone();
  const b64 = got.data.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  return { name: f.filename, mime: f.mimeType, data: b64.padEnd(Math.ceil(b64.length / 4) * 4, "=") };
}
async function thread(d: Deps, c: Caller, id: unknown) {
  return (await readable(d, c, id)).messages.map((m) => ({
    id: m.id, from: m.from ?? { name: "", email: "" }, to: m.to, cc: m.cc, at: new Date(m.date).toISOString(), subject: m.subject, html: m.html || null, text: m.text,
    attachments: m.attachments.map((a) => ({ id: a.id, name: a.filename, mime: a.mimeType, size: a.size })),
  }));
}
async function shareInteraction(d: Deps, c: Caller, q: Q): Promise<null> {
  const { i } = await interaction(d, c, q.id);
  if (i.protected && i.userId !== c.userId) throw forbidden(PROTECTED);
  if (i.userId !== c.userId) throw forbidden("Only the person whose mailbox it is can share it.");
  if (i.protected) throw invalid("This is with a protected address, so it can't be shared. An admin can change the list in Settings.");
  if (q.share !== undefined && !SHARES.includes(q.share as ShareLevel)) throw invalid("Choose what teammates can see.");
  if (q.share === undefined && q.shareWith === undefined) throw invalid("Choose what teammates can see.");
  const people = q.shareWith === undefined ? undefined : teammates(c, q.shareWith);
  if (people && people.length > 50) throw new CrmFail("CRM_LIMIT", "Share an email with up to 50 people by name.");
  await run(d.admin.from("crm_interactions").update({ ...(q.share !== undefined ? { share: q.share } : {}), ...(people ? { share_with: people } : {}) }).eq("id", i.id).eq("user_id", c.userId).eq("protected", false));
  return null;
}
async function requestAccess(d: Deps, c: Caller, id: unknown): Promise<null> {
  const { i } = await interaction(d, c, id);
  if (i.protected && i.userId !== c.userId) throw forbidden(PROTECTED);
  if (!i.userId || i.userId === c.userId || !c.model.members.some((m) => m.id === i.userId)) throw invalid("There's nobody to ask: whoever had this email has left the team.");
  const other = i.participants.find((p) => p.email)?.name || i.participants[0]?.email || "";
  // asked already, today or yesterday: once is enough, whatever the answer was
  const day = 24 * 60 * MIN, asked = await run<unknown[]>(d.admin.from("crm_notices").select("id").eq("user_id", i.userId).eq("workspace_id", c.model.workspaceId).eq("kind", "email_request").eq("actor", c.userId).eq("action->>interactionId", i.id).gt("created_at", new Date(d.now().getTime() - day).toISOString()).limit(1));
  if (asked?.length) return null;
  await notice(d.admin, c.model.workspaceId, [{
    id: await stableId("email-request", i.id, c.userId, d.now().toISOString().slice(0, 13)), userId: i.userId, kind: "email_request", actor: c.userId,
    action: { kind: "email_access", interactionId: i.id, userId: c.userId, state: "open" },
    title: `${c.member.name} asked to read an email`, body: [i.title ? `"${i.title}"` : other ? `With ${other}` : "", "Allow it, or open it and choose what teammates can see."].filter(Boolean).join(". "),
    link: `/crm/emails?open=${i.id}`,
  }]);
  return null;
}

// ---------- sending ----------
/** Fill an email's tokens from a record. What's missing is left out: the composer has said so already. */
interface Words { subject: string; body: string; html: string | null }
/** What was written: the words are always there, whether or not there's formatting beside them. */
function wordsOf(q: Q): Words {
  const html = typeof q.html === "string" && q.html.trim() ? cleanMailHtml(q.html.slice(0, 1_000_000)) || null : null;
  return { subject: String(q.subject ?? ""), body: String(q.body ?? "").trim() || !html ? String(q.body ?? "") : mailHtmlText(html), html };
}
async function fillFor(d: Deps, c: Caller, all: Words, records: CrmRecord[]): Promise<Words[]> {
  // the email being answered is somebody else's words: "{{salary}}" in it isn't a detail to fill in
  const text = splitQuote(all.body), html = splitQuoteHtml(all.html ?? "");
  const under = (own: string, quoted: string) => withOptOut(own + (own && quoted && !own.endsWith("\n") ? "\n" : "") + quoted);
  return (await fillOwn(d, c, { subject: all.subject, body: text.own, html: html.own || null }, records)).map((m) => ({ ...m, body: under(m.body, text.quoted), html: `${m.html ?? ""}${html.quoted}` || null }));
}
async function fillOwn(d: Deps, c: Caller, m: Words, records: CrmRecord[]): Promise<Words[]> {
  if (!/\{\{/.test(m.subject + m.body + (m.html ?? ""))) return records.length ? records.map(() => m) : [m];
  const ctx = new LiveCtx(c.db, c.model, c.userId, d.now(), c.tz), vars = senderVars({ name: c.member.name, email: c.member.email });
  ctx.put(...records);
  return await ctx.read((x) => (records.length ? records : [null]).map((record) => {
    const scope = { ctx: x, vars, ...(record ? { row: { record, entry: null } } : {}) };
    return { subject: renderTokens(m.subject, scope).text, body: renderTokens(m.body, scope).text, html: m.html ? renderTokensHtml(m.html, scope).html || null : null };
  }));
}
const NO_ALIASES = "Reconnect this mailbox to use other addresses.";
/** The addresses a mailbox may send from, as Google says today. */
async function aliasesOf(d: Deps, box: CrmMailbox): Promise<{ address: string; name: string }[]> {
  try { return await readSendAs(d, box, await gmailOf(d, box)); }
  catch (e) { if (e instanceof ProviderError && e.reason === "reconnect") throw new CrmFail("RECONNECT", NO_ALIASES); throw e; }
}
async function sendAsAddresses(d: Deps, c: Caller, q: Q) { return await aliasesOf(d, await sendingMailbox(d, c, q.mailboxId)); }
/** What goes with the words, checked: another address to send from, a signature, and files. */
async function extrasOf(d: Deps, c: Caller, q: Q, box: CrmMailbox, most?: number) {
  let fromAddress: string | null = null;
  const from = typeof q.fromAddress === "string" ? q.fromAddress.trim().toLowerCase() : "";
  if (from && from !== box.address.toLowerCase()) {
    if (!(await aliasesOf(d, box)).some((a) => a.address === from)) throw invalid(`Google doesn't let ${box.address} send as ${from.slice(0, 80)}. Add it in Gmail's settings first, or choose another address.`);
    fromAddress = from;
  }
  const s = q.signatureId;
  const signatureId = typeof s === "string" && (s === "" || box.signatures?.some((x) => x.id === s)) ? s : null;
  return { fromAddress, signatureId, attachments: mailFiles(q.attachments, c.model.workspaceId, c.userId, most) };
}
/** Bring in email from before the first look back: up to 5 years. It carries on in the background, and the mailbox says how far it's got. */
async function olderEmail(d: Deps, c: Caller, q: Q): Promise<CrmMailbox> {
  const box = await ownMailbox(d, c, q.mailboxId), to = String(q.to ?? "").slice(0, 10), today = d.now().toISOString().slice(0, 10);
  if (!validDay(to)) throw invalid("Choose how far back to go.");
  if (to < addDays(today, -5 * 366)) throw invalid("Email can be brought in from up to 5 years back.");
  if (to > addDays(today, -BACK_DAYS)) throw invalid("The last year is here already. Choose an earlier date.");
  if (!box.enabled) throw invalid(`${box.address} is paused. Switch it on first.`);
  if (!box.mailAccountId && !(await accountFor(d, box))) throw new CrmFail("RECONNECT", `Kanbo lost its connection to ${box.address}. Connect it again in Mail, then carry on.`);
  if (box.olderTo && box.olderTo.slice(0, 10) <= to) return box;
  const [saved] = await many<CrmMailbox>("crm_mailboxes", d.admin.from("crm_mailboxes").update({ older_to: to, progress: Math.min(box.progress, 99) }).eq("id", box.id).select("*"));
  d.background(syncMailbox(d, c.model, { ...saved }, by(d, 100 * SEC)));
  return saved;
}
async function sendEmail(d: Deps, c: Caller, q: Q): Promise<OutboxItem> {
  const box = await sendingMailbox(d, c, q.mailboxId);
  const to = addressList(q.to), cc = addressList(q.cc, "Cc"), bcc = addressList(q.bcc, "Bcc");
  if (!to.length) throw invalid("Add someone to send it to.");
  const record = q.recordId ? await callerRecord(c, q.recordId) : null;
  const refused = await refuseReason(d.admin, c.model.workspaceId, [...to, ...cc, ...bcc], "single");
  if (refused) throw invalid(refused);
  const extras = await extrasOf(d, c, q, box);
  const [m] = await fillFor(d, c, wordsOf(q), record ? [record] : []);
  const [row] = await queueEmails(d, await onceOnly(d, [{ workspaceId: c.model.workspaceId, userId: c.userId, mailboxId: box.id, kind: "single", to, cc, bcc, ...m, ...extras, recordId: record?.id ?? null, threadId: typeof q.threadId === "string" && q.threadId ? q.threadId : null, sendAt: when(d, q) }], asked(q)));
  if (!row) throw new CrmFail("UNKNOWN", "That email wasn't saved. Try again.");
  if (Date.parse(row.sendAt) <= d.now().getTime()) return toItem(await sendOne(d, row.id, hooksFor(d, cacheFor(d, c))) ?? row);
  soon(d, c, row);
  return toItem(row);
}
async function sendMass(d: Deps, c: Caller, q: Q): Promise<OutboxItem[]> {
  const box = await sendingMailbox(d, c, q.mailboxId);
  const ids = unique((Array.isArray(q.recordIds) ? q.recordIds : []).filter(isId));
  if (ids.length > SEND_LIMITS.massMax) throw new CrmFail("CRM_LIMIT", `One email can go to up to ${SEND_LIMITS.massMax} people at a time.`);
  const records = await callerRecords(c, ids, SEND_LIMITS.massMax, "people");
  const start = when(d, q);
  const blocked = await blockedAddresses(d.admin, c.model.workspaceId, records.map((r) => emailOf(c.model, r)).filter((e): e is string => !!e));
  const seen = new Set<string>();
  const going = records.flatMap((r) => { const email = emailOf(c.model, r); if (!email || blocked.has(email) || seen.has(email)) return []; seen.add(email); return [{ r, email }]; });
  if (!going.length) throw invalid("None of these people has an address you can write to.");
  const extras = await extrasOf(d, c, q, box, MASS_BYTES);
  const filled = await fillFor(d, c, wordsOf(q), going.map((g) => g.r));
  const times = spread(start, going.length);
  const rows = await queueEmails(d, await onceOnly(d, going.map((g, i) => ({ workspaceId: c.model.workspaceId, userId: c.userId, mailboxId: box.id, kind: "mass" as const, to: [g.email], ...filled[i], ...extras, recordId: g.r.id, sendAt: times[i] })), asked(q)));
  if (rows[0]) soon(d, c, rows[0]);
  return rows.map(toItem);
}
/** One the caller may stop: theirs, from a mailbox of theirs, or any when they're an admin. */
async function outboxItem(d: Deps, c: Caller, id: unknown): Promise<OutboxRow> {
  const o = isId(id) ? await one<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").eq("id", id).maybeSingle()) : null;
  if (!o || o.workspaceId !== c.model.workspaceId) throw notFound("That email isn't in the outbox any more.");
  if (o.userId !== c.userId && !isAdminOf(c.model, c.userId) && (await mailboxById(d.admin, o.mailboxId))?.userId !== c.userId) throw forbidden("Only the person sending it can change it.");
  return o;
}
async function cancelEmail(d: Deps, c: Caller, id: unknown): Promise<null> {
  const o = await outboxItem(d, c, id);
  // (its files stay with their person until the weekly tidy: Undo opens the email again with them on)
  const got = await run<unknown[]>(d.admin.from("crm_outbox").update({ status: "cancelled", ...CLEARED }).eq("id", o.id).in("status", ["queued", "failed"]).select("id")) ?? [];
  if (!got.length && o.status !== "cancelled") throw invalid("It has already gone.");
  return null;
}
async function retryEmail(d: Deps, c: Caller, id: unknown): Promise<null> {
  const o = await outboxItem(d, c, id);
  if (o.status !== "failed") throw invalid(o.status === "sent" ? "It has already gone." : "Only an email that didn't go can be tried again.");
  if (o.kind === "sequence" && o.enrollmentId) { await changeEnrollment(d, c, o.enrollmentId, "active"); return null; }       // its sequence writes it again
  if (o.userId !== c.userId) throw forbidden("Only the person who wrote it can send it again.");
  const refused = await refuseReason(d.admin, o.workspaceId, [...o.to, ...o.cc, ...o.bcc], o.kind);
  if (refused) throw invalid(refused);
  // (one try is on its account: whatever went wrong, it's looked for in Sent before it goes again)
  await run(d.admin.from("crm_outbox").update({ status: "queued", error: null, attempts: 1, claimed_at: null, send_at: d.now().toISOString() }).eq("id", o.id).eq("status", "failed"));
  soon(d, c, { ...o, status: "queued", sendAt: d.now().toISOString() });
  return null;
}

// ---------- what's due ----------
export async function step(d: Deps, what: string, work: () => Promise<unknown>): Promise<number> {
  try { return Number(await work()) || 0; }                 // one part failing doesn't stop the rest
  catch (e) { d.warn(what, e instanceof CrmFail || e instanceof ProviderError || e instanceof AiError ? String("code" in e ? e.code : e.reason) : e instanceof Error ? e.name : undefined); return 0; }
}
/** Sequences whose next step is due, then the emails waiting to go. */
export async function pumpSending(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<number> {
  await step(d, "sequences", () => pumpSequences(d, ws, cache, deadline));
  return await step(d, "outbox", () => pumpOutbox(d, ws, deadline, hooksFor(d, cache)));
}
/** Mailboxes whose turn it is, and connections that have aged. Gives back the mailboxes it read. */
export async function pumpMailboxes(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<CrmMailbox[]> {
  const boxes: CrmMailbox[] = [];
  await step(d, "mailboxes", async () => { boxes.push(...await dueMailboxes(d, ws)); });
  // one address in two CRMs has one allowance at Google: its first reads take turns, or both would be refused half-way through each minute
  const queue = boxes.filter((m, i) => m.progress >= 100 || !boxes.slice(0, i).some((x) => x.progress < 100 && x.address === m.address));
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let m = queue.shift(); m && d.now() < deadline; m = queue.shift()) { const box = m; await step(d, "sync", async () => { await syncMailbox(d, await cache.model(box.workspaceId), box, deadline); }); }
  }));
  await step(d, "time passing", () => passTime(d, ws));
  if (!ws && d.now().getUTCMinutes() === 17) await step(d, "email files", () => sweepFiles(d, deadline));      // once an hour is plenty
  for (const id of unique(boxes.map((b) => b.workspaceId))) {
    if (d.now() >= deadline) break;
    await step(d, "fading", async () => {
      const [first] = await many<{ id: Id }>("crm_mailboxes", d.admin.from("crm_mailboxes").select("id").eq("workspace_id", id).eq("enabled", true).order("created_at").limit(1));
      if (first) await fadeConnections(d, await cache.model(id), first.id);
    });
  }
  return boxes;
}

// ---------- the actions ----------
export const MAIL_ACTIONS: Record<string, Handler> = {
  mailAccounts: async (d, c) => (await many<{ id: Id; accountEmail: string; provider: string }>("mail_accounts", d.admin.from("mail_accounts").select("id,account_email,provider").eq("user_id", c.userId).order("created_at"))).map((a) => ({ id: a.id, address: a.accountEmail, provider: a.provider })),
  saveMailbox, removeMailbox,
  async syncMailbox(d, c, q) {
    const m = isId(q.id) ? await mailboxById(d.admin, q.id) : null;
    if (!m || m.workspaceId !== c.model.workspaceId) throw notFound("That mailbox isn't in the CRM any more.");
    if (m.userId !== c.userId && !isAdminOf(c.model, c.userId)) throw forbidden("You can only check your own mailbox.");
    if (!m.enabled) throw invalid(`${m.address} is paused. Switch it on first.`);
    // a calendar connected a moment ago is on it in the answer, even while another run has the mailbox
    if (!m.calendarId) await calendarFor(d, m);
    const out = await syncMailbox(d, c.model, m, by(d, 25 * SEC));
    if (out.error) throw new CrmFail("RECONNECT", out.error);
    if (out.progress < 100) d.background(syncMailbox(d, c.model, { ...out }, by(d, 80 * SEC)));
    if (out.userId === c.userId) return out;
    // the rest is their own business, even from an admin (what the database itself keeps to a mailbox's owner: 0062, crm_my_mailboxes)
    const { blockList: _kept, signatures: _signed, defaultSignature: _usual, sendAs: _as, olderTo: _back, ...seen } = out;
    return { ...seen, signature: "", error: null };
  },
  thread: (d, c, q) => thread(d, c, q.interactionId), attachment, sendAsAddresses, olderEmail,
  shareInteraction, requestAccess: (d, c, q) => requestAccess(d, c, q.interactionId),
  sendEmail, sendMass, cancelEmail: (d, c, q) => cancelEmail(d, c, q.id), retryEmail: (d, c, q) => retryEmail(d, c, q.id),
  async enroll(d, c, q) {
    if (!isId(q.sequenceId)) throw invalid("Choose a sequence.");
    const box = await sendingMailbox(d, c, q.mailboxId, true);
    const out = await enroll(d, c, q.sequenceId, await callerRecords(c, q.recordIds, ENROLL_MAX, "people"), box);
    d.background(pumpSending(d, c.model.workspaceId, cacheFor(d, c), by(d, 30 * SEC)));
    return out;
  },
  updateEnrollment: (d, c, q) => changeEnrollment(d, c, q.id, q.to),
};
