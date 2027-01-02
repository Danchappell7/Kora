// ============================================================
// KANBO CRM server — the outbox: every email the CRM sends goes through it.
//
//   Claim, then send. A row is marked "sending" before Gmail is called and
//   "sent" after. If Kanbo is cut off in between, the row is looked up in the
//   mailbox's Sent folder by the id each email carries: found, it's marked
//   sent; not there, it goes again, after one more look (Gmail can be slow to
//   list what it has just sent). Nobody ever gets the same email twice.
//
//   Putting an email together can take minutes (its files, its conversation).
//   Right before it goes everything is asked again: is it still this worker's
//   to send, is it still wanted, may they still be written to?
//
//   Limits, per mailbox: 200 emails a day; automatic ones (sequences and mass
//   email) also 12 an hour, at least 5 minutes apart. An email over a limit
//   waits for its turn. A Gmail account in two workspaces has one set of limits.
//
//   Once an email has gone, or won't, its text and its files aren't kept
//   here: they're in the mailbox.
//
//   Someone who unsubscribed is never emailed from the CRM again. An address
//   that bounced gets no automatic email.
// ============================================================
import { checkOutgoing, isEmail, parseAddressesStrict, replySubject, type Addr } from "../mailGmail.ts";
import { crmMime, gmailClient, ProviderError, wellFormed, type AccountPorts, type GmailClient, type MailMeta, type OAuthAccount, type OutFile } from "./gmail.ts";
import { cleanMailHtml, escapeHtml, MAIL_HTML_MAX, mailHtmlText, splitQuote, splitQuoteHtml, textToMailHtml } from "./mailHtml.ts";
import { nextWindow, SEND_LIMITS } from "./sequence.ts";
import { CrmFail, forbidden, fromRow, invalid, loadMembers, many, nameOf, notice, one, run, stableId, toRow, wordChunks, type Sb } from "./serverDb.ts";
import { unsubscribeToken, within, type Deps } from "./server.ts";

import type { CrmMailbox, CrmSettings, Id, MailFile, OutboxItem, SequenceSettings } from "./types.ts";

/** `signatureId`: which of the mailbox's signatures; null: its usual one; "": none. */
export type OutboxRow = OutboxItem & { attempts: number; claimedAt: string | null; messageId: string | null; signatureId: string | null; protected: boolean };
/** What an email that has gone, or won't, leaves behind: who, when and the subject. */
export const CLEARED = { body: "", html: null, attachments: [] as MailFile[] };
export const RECONNECT = "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on.";
const LEFT = "The person sending this has left the workspace.";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const automatic = (k: OutboxItem["kind"]) => k !== "single";

// ---------- the mailbox ----------
export async function mailboxById(admin: Sb, id: Id | null): Promise<CrmMailbox | null> {
  return id === null ? null : await one<CrmMailbox>("crm_mailboxes", admin.from("crm_mailboxes").select("*").eq("id", id).maybeSingle());
}
type AccountRow = { id: Id; userId: Id; provider: string; accountEmail: string; accessToken: string; refreshToken: string | null; expiresAt: string | null; updatedAt: string };
/** A connected account and how to keep its token fresh. `table`: mail_accounts, or calendar_connections. `changedAt`: when it was last connected, or its token renewed. */
export async function connectedAccount(d: Deps, table: "mail_accounts" | "calendar_connections", id: Id, userId: Id): Promise<{ acc: OAuthAccount; ports: AccountPorts; provider: string; address: string; changedAt: string } | null> {
  const r = await one<AccountRow>(table, d.admin.from(table).select("id,user_id,provider,account_email,access_token,refresh_token,expires_at,updated_at").eq("id", id).eq("user_id", userId).maybeSingle());
  if (!r) return null;
  const google = r.provider === "google";
  const app = google ? d.env.google : d.env.microsoft;
  return {
    acc: { id: r.id, accessToken: r.accessToken, refreshToken: r.refreshToken, expiresAt: r.expiresAt }, provider: r.provider, address: r.accountEmail, changedAt: r.updatedAt,
    ports: {
      fetch: d.fetch, now: d.now, app: { ...app, tokenUrl: google ? "https://oauth2.googleapis.com/token" : "https://login.microsoftonline.com/common/oauth2/v2.0/token" },
      async save(accId, t) {
        const { error } = await d.admin.from(table).update({ access_token: t.accessToken, refresh_token: t.refreshToken, expires_at: t.expiresAt, updated_at: d.now().toISOString() }).eq("id", accId);
        if (error) d.warn("token not saved", error.code);
      },
    },
  };
}
export async function gmailOf(d: Deps, m: Pick<CrmMailbox, "mailAccountId" | "userId">): Promise<GmailClient> {
  const a = m.mailAccountId ? await connectedAccount(d, "mail_accounts", m.mailAccountId, m.userId) : null;
  if (!a) throw new ProviderError("reconnect", "not connected");
  return gmailClient(a.acc, a.ports);
}

// ---------- files waiting to go ----------
export const MAIL_BUCKET = "crm-mail";
type FileReply<T> = PromiseLike<{ data: T | null; error: { message?: string } | null }>;
/** The part of storage used here (supabase-js's own). */
export interface MailStore {
  download(path: string): FileReply<Blob>;
  list(prefix: string, o?: { limit?: number; offset?: number }): FileReply<{ name: string; id: string | null; created_at?: string | null }[]>;
  remove(paths: string[]): PromiseLike<{ error: { message?: string } | null }>;
}
export const mailStore = (d: Pick<Deps, "admin">): MailStore | null => (d.admin.storage?.from(MAIL_BUCKET) as unknown as MailStore | undefined) ?? null;
/** What an email may carry: files, all together, and one that goes to several people. */
export const FILES_MAX = 20, FILES_BYTES = 20 * 1024 * 1024, MASS_BYTES = 5 * 1024 * 1024;
const TURNED_AWAY = /\.(exe|bat|cmd|js|vbs|scr|msi|jar)\.?$/i;
/** The files someone put on an email, checked: theirs, waiting in their own folder, few and small enough, and of a kind mailboxes take. */
export function mailFiles(raw: unknown, ws: Id, userId: Id, most = FILES_BYTES): MailFile[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw invalid("Those files didn't arrive properly. Attach them again.");
  if (raw.length > FILES_MAX) throw new CrmFail("CRM_LIMIT", `An email can carry up to ${FILES_MAX} files.`);
  const mine = `${ws}/${userId}/`.toLowerCase();
  const out = raw.map((x: Partial<MailFile> | null): MailFile => {
    const path = String(x?.path ?? ""), rest = path.slice(mine.length), name = wellFormed(String(x?.name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200)) || "file";
    if (!path.toLowerCase().startsWith(mine) || !rest || rest.length > 400 || /[/\\]/.test(rest) || rest === "." || rest === "..") throw forbidden("One of those files isn't yours to send. Attach it again.");
    if (TURNED_AWAY.test(name) || TURNED_AWAY.test(rest)) throw invalid(`${name} is a kind of file mailboxes turn away. Put it in a zip or share a link instead.`);
    const size = Number(x?.size);
    if (!Number.isFinite(size) || size < 0) throw invalid(`${name} didn't arrive properly. Attach it again.`);
    return { id: String(x?.id ?? "").slice(0, 100), name, mime: String(x?.mime ?? "").slice(0, 150), size, path };
  });
  if (new Set(out.map((f) => f.path)).size < out.length) throw invalid("The same file is on there twice.");
  if (out.reduce((n, f) => n + f.size, 0) > most) throw new CrmFail("CRM_LIMIT", tooBig(most));
  return out;
}
const tooBig = (most: number) => `An email${most < FILES_BYTES ? " to several people" : ""} can carry ${most / 1024 / 1024} MB of files in all. Share a link instead.`;
/** The files themselves, their size checked again on what's really there. Throws a sentence for the outbox. */
async function readFiles(d: Deps, row: OutboxRow): Promise<OutFile[]> {
  const list = row.attachments ?? [], store = list.length ? mailStore(d) : null, most = row.kind === "single" ? FILES_BYTES : MASS_BYTES;
  const out: OutFile[] = [];
  let total = 0;
  for (const f of list) {
    if (!f.path.toLowerCase().startsWith(`${row.workspaceId}/${row.userId}/`.toLowerCase())) throw forbidden("One of its files isn't the sender's to send.");
    const { data, error } = store ? await store.download(f.path) : { data: null, error: { message: "no storage" } };
    if (!data) {
      if (error && !/not.?found|does not exist|404|no such/i.test(`${error.message ?? ""} ${(error as { status?: number; statusCode?: string }).statusCode ?? ""}`) && store) throw new ProviderError("unavailable", "storage");
      throw invalid(`${f.name} isn't there any more. Files are kept for a week: attach it to a new email.`);
    }
    total += data.size;
    if (total > most) throw invalid(tooBig(most));
    out.push({ name: f.name, mime: f.mime, bytes: new Uint8Array(await data.arrayBuffer()) });
  }
  return out;
}
/** Take these files out of storage, unless another email still needs them (one to several people shares its files). */
export async function dropFiles(d: Deps, from: Pick<OutboxItem, "id" | "workspaceId" | "userId" | "attachments">): Promise<void> {
  const store = from.attachments?.length ? mailStore(d) : null;
  if (!store) return;
  try {
    const gone: string[] = [];
    for (const f of from.attachments!) {
      const used = await run<unknown[]>(d.admin.from("crm_outbox").select("id").eq("workspace_id", from.workspaceId).eq("user_id", from.userId).neq("id", from.id).in("status", ["queued", "sending", "failed"]).contains("attachments", JSON.stringify([{ path: f.path }])).limit(1));
      if (!used?.length) gone.push(f.path);
    }
    if (gone.length) { const { error } = await store.remove(gone); if (error) d.warn("email files", "remove"); }
  } catch (e) { d.warn("email files", e instanceof Error ? e.name : undefined); }        // the weekly tidy finds them
}
/** Files nobody sent: a week old, and on no email that's still to go. */
export async function sweepFiles(d: Deps, deadline: Date): Promise<number> {
  const store = mailStore(d), old = d.now().getTime() - 7 * DAY;
  if (!store) return 0;
  const all = async (prefix: string) => {
    const out: { name: string; id: string | null; created_at?: string | null }[] = [];
    for (let offset = 0; offset < 5000 && d.now() < deadline; offset += 100) { const { data } = await store.list(prefix, { limit: 100, offset }); out.push(...data ?? []); if ((data ?? []).length < 100) break; }
    return out;
  };
  let n = 0;
  // (starting somewhere else each time, so everyone's are reached however long one workspace's take)
  const every = await all(""), first = Math.floor(Math.random() * every.length);
  for (const ws of [...every.slice(first), ...every.slice(0, first)]) for (const user of d.now() < deadline ? await all(ws.name) : []) {
    const folder = `${ws.name}/${user.name}`, stale = (await all(folder)).filter((f) => f.id && f.created_at && Date.parse(f.created_at) < old).map((f) => `${folder}/${f.name}`);
    if (!stale.length || d.now() >= deadline) continue;
    const waiting = await many<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("attachments").eq("workspace_id", ws.name).eq("user_id", user.name).in("status", ["queued", "sending"]).neq("attachments", "[]").limit(1000));
    const needed = new Set(waiting.flatMap((o) => (o.attachments ?? []).map((f) => f.path))), gone = stale.filter((p) => !needed.has(p));
    if (gone.length && !(await store.remove(gone)).error) n += gone.length;
  }
  return n;
}

// ---------- who may be written to ----------
/** An address that didn't accept an email (an older word for it is still read), rather than someone who asked for no more. */
export const isBounced = (reason: string | null): boolean => reason === "bounce" || reason === "bounced";
/** Addresses this workspace may not email: "unsubscribed" (never), "bounced" (nothing automatic). */
export async function blockedAddresses(admin: Sb, ws: Id, emails: string[]): Promise<Map<string, "unsubscribed" | "bounced">> {
  const out = new Map<string, "unsubscribed" | "bounced">();
  const all = [...new Set(emails.map((e) => e.toLowerCase()))];
  for (const part of wordChunks(all)) {
    const rows = await run<{ email: string; reason: string | null }[]>(admin.from("crm_unsubscribes").select("email,reason").eq("workspace_id", ws).in("email", part)) ?? [];
    for (const r of rows) out.set(r.email, isBounced(r.reason) ? "bounced" : "unsubscribed");
    // someone who opted out and was then forgotten: only a code of their address is left, and they still don't want email
    for (const r of await run<{ email: string; opted_out: boolean }[]>(admin.rpc("crm_svc_forgotten", { p_ws: ws, p_emails: part })) ?? []) if (r.opted_out) out.set(r.email, "unsubscribed");
  }
  return out;
}
export async function refuseReason(admin: Sb, ws: Id, emails: string[], kind: OutboxItem["kind"]): Promise<string | null> {
  for (const [email, why] of await blockedAddresses(admin, ws, emails)) {
    if (why === "unsubscribed") return `${email} unsubscribed from your team's emails, so Kanbo won't write to them.`;
    if (automatic(kind)) return `Email to ${email} bounced before, so nothing automatic is sent there.`;
  }
  return null;
}

// ---------- queueing ----------
export interface NewEmail {
  id?: Id; workspaceId: Id; userId: Id; mailboxId: Id; kind: OutboxItem["kind"];
  to: string[]; cc?: string[]; bcc?: string[]; subject: string; body: string;
  recordId?: Id | null; enrollmentId?: Id | null; threadId?: string | null; sendAt: Date;
  /** the same words with formatting, tokens filled in; cleaned again here */
  html?: string | null;
  /** checked by mailFiles() */
  attachments?: MailFile[];
  /** another address the mailbox may send from */
  fromAddress?: string | null; signatureId?: string | null;
}
/** Formatting that may be kept, or null when there's none or there's too much of it: the plain words go on their own then. */
export function mailHtml(raw: unknown): string | null {
  const html = typeof raw === "string" && raw.length <= MAIL_HTML_MAX * 2 ? cleanMailHtml(raw) : "";
  return html && new TextEncoder().encode(html).length <= MAIL_HTML_MAX ? html : null;
}
/** Clean addresses, or a sentence saying what's wrong. */
export function addressList(raw: unknown, what = "To"): string[] {
  const out: string[] = [];
  for (const x of Array.isArray(raw) ? raw : raw ? [raw] : []) {
    if (typeof x !== "string") throw invalid(`One of the addresses in ${what} doesn't look right.`);
    if (isEmail(x.trim())) { out.push(x.trim().toLowerCase()); continue; }
    const list = parseAddressesStrict(x);
    if (!list?.length) throw invalid(`"${x.trim().slice(0, 80)}" isn't an email address.`);
    out.push(...list.map((a) => a.email.toLowerCase()));
  }
  return [...new Set(out)];
}
/** Put emails in the outbox. An id that's there already is left as it is. */
export async function queueEmails(d: Deps, list: NewEmail[]): Promise<OutboxRow[]> {
  if (!list.length) return [];
  for (const m of list) {
    const problem = checkOutgoing({ from: { name: "", email: "" }, to: m.to.map(addr), cc: (m.cc ?? []).map(addr), bcc: (m.bcc ?? []).map(addr), subject: m.subject, text: m.body });
    if (problem) throw invalid(problem);
  }
  const rows = list.map((m) => ({ ...toRow("crm_outbox", {
    html: mailHtml(m.html), attachments: m.attachments ?? [], fromAddress: m.fromAddress ?? null, signatureId: m.signatureId ?? null,
    workspaceId: m.workspaceId, userId: m.userId, mailboxId: m.mailboxId, kind: m.kind, to: m.to, cc: m.cc ?? [], bcc: m.bcc ?? [],
    subject: wellFormed(m.subject.slice(0, 1000)), body: wellFormed(m.body), recordId: m.recordId ?? null, enrollmentId: m.enrollmentId ?? null, threadId: m.threadId ?? null, sendAt: m.sendAt.toISOString(),
  }), id: m.id ?? crypto.randomUUID() }));
  await run(d.admin.from("crm_outbox").upsert(rows, { onConflict: "id", ignoreDuplicates: true }));
  const got = await many<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").in("id", rows.map((r) => r.id)));
  return rows.map((r) => got.find((g) => g.id === r.id)).filter((x): x is OutboxRow => !!x);
}
/** The same email asked for again within a few minutes (pressed twice, or the answer got lost on the way) is the same email: each gets
 *  an id made from what it says and to whom. One that was cancelled, or didn't go, may be sent again. `when`: the time asked for, if any. */
export async function onceOnly(d: Deps, list: NewEmail[], when: string): Promise<NewEmail[]> {
  const now = Math.floor(d.now().getTime() / (5 * MIN)), out = new Map<NewEmail, Id>();
  for (let n = 0, left = list; left.length && n < 20; n++) {
    const ids = await Promise.all(left.map((m) => Promise.all([now, now - 1].map((at) => stableId("email", String(at), String(n), when, JSON.stringify([
      m.workspaceId, m.userId, m.mailboxId, m.kind, m.to, m.cc ?? [], m.bcc ?? [], m.subject, m.body, m.html ?? null, (m.attachments ?? []).map((f) => f.path), m.recordId ?? null, m.threadId ?? null, m.fromAddress ?? null, m.signatureId ?? null,
    ]))))));
    const had = new Map<Id, OutboxItem["status"]>(), all = ids.flat();
    for (let i = 0; i < all.length; i += 100) for (const r of await run<{ id: Id; status: OutboxItem["status"] }[]>(d.admin.from("crm_outbox").select("id,status").in("id", all.slice(i, i + 100))) ?? []) had.set(r.id, r.status);
    const again: NewEmail[] = [];
    left.forEach((m, i) => {
      const live = ids[i].find((id) => ["queued", "sending", "sent"].includes(had.get(id) ?? ""));
      if (live || !had.has(ids[i][0])) out.set(m, live ?? ids[i][0]); else again.push(m);
    });
    left = again;
  }
  return list.map((m) => ({ ...m, id: out.get(m) ?? crypto.randomUUID() }));
}
const addr = (email: string): Addr => ({ name: "", email });

// ---------- the text ----------
const plainSignature = (s: string) => (/<[a-z][\s\S]*>/i.test(s) ? mailHtmlText(s) : s).replace(/\n{3,}/g, "\n\n").trim();
/** The signature an email goes with, as words and with its formatting. */
export function signatureOf(m: Pick<CrmMailbox, "signature" | "signatures" | "defaultSignature">, id: string | null): { text: string; html: string } {
  if (id === "") return { text: "", html: "" };
  const all = m.signatures ?? [], named = (id ? all.find((s) => s.id === id) : undefined) ?? all.find((s) => s.id === m.defaultSignature);
  const html = named ? cleanMailHtml(named.html) : "";
  return html ? { text: mailHtmlText(html), html } : { text: plainSignature(m.signature), html: "" };
}
const SHAPED = /<(b|strong|i|em|u|a|ul|ol|blockquote)[\s>]/;
/** The formatted half of an email, or null when neither it nor its signature has any formatting to show. */
export function composeHtml(text: string, html: string | null, o: { signature: { text: string; html: string }; unsubscribe: { text: string; url: string; address: string } | null }): string | null {
  if (!html && !SHAPED.test(o.signature.html)) return null;
  const { own, quoted } = splitQuoteHtml(html ? cleanMailHtml(html) : textToMailHtml(text)), parts = [own];
  const signed = !!o.signature.text && mailHtmlText(own).endsWith(o.signature.text);
  if (o.signature.text && !signed) parts.push(o.signature.html || textToMailHtml(o.signature.text));
  // the email being answered goes under the signature, marked so that Gmail, Kanbo and the rest fold it away.
  // (One that's passed on says what it was, "Subject: …", and stays in full view)
  if (quoted) parts.push(/<br>Subject: /.test(quoted.slice(0, quoted.indexOf("</p>"))) ? quoted : `<div class="gmail_quote">${quoted}</div>`);
  if (o.unsubscribe) parts.push(`<p><a href="${escapeHtml(o.unsubscribe.url)}">${escapeHtml(o.unsubscribe.text.trim() || "Not interested? Unsubscribe")}</a>${o.unsubscribe.address.trim() ? `<br>${escapeHtml(o.unsubscribe.address.trim()).replace(/\r?\n/g, "<br>")}` : ""}</p>`);
  return parts.join("");
}
export function composeText(body: string, o: { signature: string; unsubscribe: { text: string; url: string; address: string } | null }): string {
  const { own, quoted } = splitQuote(body.replace(/\r\n/g, "\n").trimEnd()), parts = own.trim() || !quoted ? [own.trimEnd()] : [];
  const sig = plainSignature(o.signature);
  if (sig && !own.trimEnd().endsWith(sig)) parts.push(sig);
  if (quoted) parts.push(quoted);
  if (o.unsubscribe) parts.push([`${o.unsubscribe.text.trim() || "Not interested? Unsubscribe"}: ${o.unsubscribe.url}`, o.unsubscribe.address.trim()].filter(Boolean).join("\n"));
  return parts.join("\n\n");
}

// ---------- when a mailbox may send ----------
export interface SentStats { lastAuto: number | null; hour: number[]; day: number[] }
/** The first moment this email may go, given what the mailbox has sent. */
export function allowedAt(kind: OutboxItem["kind"], s: SentStats, now: Date): Date {
  const t = now.getTime();
  let at = t;
  const wait = (times: number[], span: number, max: number) => {
    const live = times.filter((x) => t - x < span).sort((a, b) => a - b);
    if (live.length >= max) at = Math.max(at, live[live.length - max] + span);
  };
  wait(s.day, DAY, SEND_LIMITS.perDay);
  if (automatic(kind)) {
    wait(s.hour, HOUR, SEND_LIMITS.perHour);
    if (s.lastAuto !== null) at = Math.max(at, s.lastAuto + SEND_LIMITS.autoGapMin * MIN);
  }
  return new Date(at);
}
/** This mailbox, and the same Gmail account wherever else it's in the CRM: Google counts them as one. */
async function sameGmail(admin: Sb, m: Pick<CrmMailbox, "id" | "address">): Promise<Id[]> {
  const rows = await run<{ id: Id }[]>(admin.from("crm_mailboxes").select("id").eq("address", m.address).limit(100)) ?? [];
  return [...new Set([m.id, ...rows.map((r) => r.id)])];
}
async function sentStats(admin: Sb, mailboxIds: Id[], now: Date, except: Id): Promise<SentStats> {
  const since = new Date(now.getTime() - DAY).toISOString();
  const rows = await run<{ id: Id; kind: OutboxItem["kind"]; status: string; sent_at: string | null; claimed_at: string | null }[]>(
    admin.from("crm_outbox").select("id,kind,status,sent_at,claimed_at").in("mailbox_id", mailboxIds).in("status", ["sent", "sending"]).gte("claimed_at", since).order("claimed_at", { ascending: false }).limit(400)) ?? [];
  const day: number[] = [], hour: number[] = [];
  let lastAuto: number | null = null;
  for (const r of rows) {
    if (r.id === except) continue;
    const t = Date.parse(r.sent_at ?? r.claimed_at ?? "");
    if (Number.isNaN(t)) continue;
    day.push(t);
    if (automatic(r.kind)) { hour.push(t); lastAuto = Math.max(lastAuto ?? 0, t); }
  }
  return { lastAuto, hour, day };
}

// ---------- sending ----------
/** how soon to look again whether a mailbox has been read since the team's CRM was opened again */
const UNREAD_MS = 5 * MIN;
export interface SendHooks {
  /** a sequence email went: move its person on */
  sequenceSent?(row: OutboxRow, sentAt: Date): Promise<void>;
  sequenceFailed?(row: OutboxRow, error: string): Promise<void>;
  /** the window a sequence's emails must keep to. "wait": the whole sequence is paused. "soon": its mailbox has to be read first. "paused": this person is.
   *  null: their enrolment has ended, so don't send it */
  sequenceSettings?(row: OutboxRow): Promise<SequenceSettings | "wait" | "soon" | "paused" | null>;
  /** have they answered since they were added? Then their sequence ends here. "away": only their mailbox has, so this one is written
   *  again when they're back. `thread`: the conversation being followed up */
  sequenceAnswered?(row: OutboxRow, client: GmailClient, thread: MailMeta[]): Promise<boolean | "away">;
  /** what the CRM calls the people it goes to, by address, as far as whoever is sending may see them */
  names?(row: OutboxRow): Promise<Map<string, string>>;
  /** file a sent message straight away, rather than at the next sync */
  sent?(mailbox: CrmMailbox, gmailId: string): Promise<void>;
}
const change = async (admin: Sb, id: Id, from: OutboxItem["status"], patch: Record<string, unknown>): Promise<OutboxRow | null> => {
  const rows = await run<Record<string, unknown>[]>(admin.from("crm_outbox").update(patch).eq("id", id).eq("status", from).select("*")) ?? [];
  return rows[0] ? fromRow<OutboxRow>("crm_outbox", rows[0]) : null;
};
/** Change an email this worker has claimed. Null when it isn't its any more: somebody else has picked it up since. */
const mine = async (admin: Sb, row: OutboxRow, patch: Record<string, unknown>): Promise<OutboxRow | null> => {
  const rows = await run<Record<string, unknown>[]>(admin.from("crm_outbox").update(patch).eq("id", row.id).eq("status", "sending").eq("claimed_at", row.claimedAt).select("*")) ?? [];
  return rows[0] ? fromRow<OutboxRow>("crm_outbox", rows[0]) : null;
};
const outboxRow = (admin: Sb, id: Id) => one<OutboxRow>("crm_outbox", admin.from("crm_outbox").select("*").eq("id", id).maybeSingle());

async function fail(d: Deps, row: OutboxRow, error: string, hooks: SendHooks): Promise<OutboxRow> {
  const got = await mine(d.admin, row, { status: "failed", error });
  if (!got) return await outboxRow(d.admin, row.id) ?? row;
  if (row.enrollmentId) await hooks.sequenceFailed?.(row, error);
  return got;
}
/** Not to be sent after all: its text and files go too. */
export async function cancelOne(d: Deps, row: OutboxRow, from: "queued" | "sending"): Promise<OutboxRow | null> {
  const patch = { status: "cancelled", ...CLEARED }, got = from === "sending" ? await mine(d.admin, row, patch) : await change(d.admin, row.id, from, patch);
  if (got) await dropFiles(d, row);
  return got;
}
async function done(d: Deps, row: OutboxRow, sent: { id: string; threadId: string }, at: Date, hooks: SendHooks, mailbox: CrmMailbox): Promise<OutboxRow> {
  // it went, whatever has been written on it meanwhile: nothing may send it again
  const [r] = await run<Record<string, unknown>[]>(d.admin.from("crm_outbox").update({ status: "sent", sent_at: at.toISOString(), error: null, ...CLEARED, message_id: sent.id, thread_id: sent.threadId || row.threadId }).eq("id", row.id).neq("status", "sent").select("*")) ?? [];
  const got = r ? fromRow<OutboxRow>("crm_outbox", r) : null;
  if (got) await dropFiles(d, row);
  const out = got ?? { ...row, status: "sent" as const, ...CLEARED, sentAt: at.toISOString(), threadId: sent.threadId || row.threadId };
  if (got && row.enrollmentId) await hooks.sequenceSent?.(out, at);
  if (sent.id) await hooks.sent?.(mailbox, sent.id).catch((e) => d.warn("sent email not filed yet", e instanceof Error ? e.name : undefined));
  return out;
}

/** Something of theirs needs connecting again. One notice a day for each address, whichever of their CRMs finds out, and however often; not about a mailbox they've paused. */
async function connectAgain(d: Deps, m: CrmMailbox, what: "mailbox" | "calendar", title: string, body: string): Promise<boolean> {
  if (!(await mailboxById(d.admin, m.id))?.enabled) return false;
  await notice(d.admin, m.workspaceId, [{ id: await stableId(`${what}-lapsed`, m.userId, m.address.toLowerCase(), d.now().toISOString().slice(0, 10)), userId: m.userId, kind: "sequence", title, body, link: "/crm/settings/email" }]);
  return true;
}
/** A mailbox needs connecting again. Its owner hears when it stops working, however that's found out: once, not at every try. `news`: it may have been marked without a word to them. */
export async function signInLost(d: Deps, m: CrmMailbox, news = false): Promise<void> {
  if (m.error === RECONNECT && !news) return;
  // (told before it's marked: cut off in between, the next try tells them)
  if (await connectAgain(d, m, "mailbox", `Kanbo lost its connection to ${m.address}`, "Until you connect it again, no email comes in and automatic ones wait. Any you scheduled for before then won't go: send those again. Later ones will go."))
    await run(d.admin.from("crm_mailboxes").update({ error: RECONNECT }).eq("id", m.id).eq("enabled", true));
}
/** The same for its calendar. The email carries on without it. */
export const calendarLost = (d: Deps, m: CrmMailbox) => connectAgain(d, m, "calendar", `Kanbo can't read the calendar for ${m.address}`, "Connect it again and your meetings carry on coming in. Until then new ones and changes don't.");
/** Google won't let Kanbo in until the person connects again. An email someone sent by hand says so; automatic ones wait. */
async function lapsed(d: Deps, row: OutboxRow, mailbox: CrmMailbox, hooks: SendHooks): Promise<OutboxRow> {
  if (!automatic(row.kind)) return await fail(d, row, RECONNECT, hooks);
  const now = d.now(), later = new Date(now.getTime() + HOUR).toISOString();
  await signInLost(d, mailbox);
  // everything else due from it waits too: one try an hour is enough
  await run(d.admin.from("crm_outbox").update({ send_at: later }).eq("mailbox_id", mailbox.id).eq("status", "queued").neq("kind", "single").lte("send_at", now.toISOString()));
  return await mine(d.admin, row, { status: "queued", claimed_at: null, attempts: Math.max(0, row.attempts - 1), send_at: later }) ?? row;
}

/** Gmail won't send any more from this mailbox for now (its own limit for the day): that's nobody's fault, so automatic email isn't
 *  given up on however long it lasts. Everything due from it waits an hour, and its owner hears once a day. */
async function fullUp(d: Deps, row: OutboxRow, mailbox: CrmMailbox, hooks: SendHooks): Promise<OutboxRow> {
  if (!automatic(row.kind)) return await later(d, row, hooks);
  const now = d.now(), next = new Date(now.getTime() + HOUR).toISOString();
  await run(d.admin.from("crm_outbox").update({ send_at: next }).eq("mailbox_id", mailbox.id).eq("status", "queued").neq("kind", "single").lte("send_at", next));
  await notice(d.admin, mailbox.workspaceId, [{
    id: await stableId("mailbox-full", mailbox.id, now.toISOString().slice(0, 10)), userId: mailbox.userId, kind: "sequence",
    title: `Emails from ${mailbox.address} are waiting`, body: "Gmail isn't accepting more email from this address just now. Kanbo tries again every hour, and they carry on by themselves.", link: "/crm/emails/outbox",
  }]);
  return await mine(d.admin, row, { status: "queued", claimed_at: null, attempts: Math.max(0, row.attempts - 1), send_at: next }) ?? row;
}

/** `turn`: this was the mailbox's automatic email for now, because it went, or because the mailbox has to wait. */
interface Attempt { row: OutboxRow | null; turn: boolean }
/** Send one queued email now, if its limits allow; otherwise move it to when they do. */
export const sendOne = async (d: Deps, id: Id, hooks: SendHooks = {}): Promise<OutboxRow | null> => (await attempt(d, id, hooks)).row;
/** An earlier try of this one, in the mailbox's Sent folder: by the id it carries. */
async function goneAlready(client: GmailClient, row: OutboxRow, now: Date): Promise<MailMeta | null> {
  const { ids } = await client.list(`in:sent to:${row.to[0]} after:${Math.floor((now.getTime() - 30 * DAY) / 1000)}`, null, 50);
  for (let i = 0; i < ids.length; i += 10) { const hit = (await Promise.all(ids.slice(i, i + 10).map((x) => client.meta(x)))).find((m) => m?.sentId === row.id); if (hit) return hit; }
  return null;
}
/** The last look before it's handed to Gmail. The email, still this worker's and good to go; or what became of it. */
async function lastLook(d: Deps, row: OutboxRow, hooks: SendHooks): Promise<{ go: OutboxRow } | { not: OutboxRow | null }> {
  if (row.kind === "sequence" && hooks.sequenceSettings) {
    const s = await hooks.sequenceSettings(row);
    if (s === null) return { not: await cancelOne(d, row, "sending") ?? row };
    if (s === "wait" || s === "soon") return { not: await mine(d.admin, row, { status: "queued", claimed_at: null, attempts: row.attempts - 1, send_at: new Date(d.now().getTime() + (s === "soon" ? UNREAD_MS : HOUR)).toISOString() }) ?? row };
    if (s === "paused") { await takeOut(d, row); return { not: null }; }
  }
  const refused = await refuseReason(d.admin, row.workspaceId, [...row.to, ...row.cc, ...row.bcc], row.kind);
  if (refused) return { not: await fail(d, row, refused, hooks) };
  if (!(await mailboxById(d.admin, row.mailboxId))?.enabled) return { not: await fail(d, row, OFF, hooks) };
  // sending may take a while: count it from now, so nobody takes it for one that was cut off. (A quick one keeps its place among the mailbox's others)
  const now = d.now(), slow = now.getTime() - Date.parse(row.claimedAt ?? "") > MIN;
  const go = await mine(d.admin, row, { claimed_at: slow ? now.toISOString() : row.claimedAt });
  return go ? { go } : { not: await outboxRow(d.admin, row.id) };
}
const OFF = "That mailbox isn't connected to the CRM any more.";
/** Out of the outbox altogether: carrying on writes it again. */
const takeOut = (d: Deps, row: OutboxRow) => run(d.admin.from("crm_outbox").delete().eq("id", row.id).eq("status", "sending").eq("claimed_at", row.claimedAt));
async function attempt(d: Deps, id: Id, hooks: SendHooks): Promise<Attempt> {
  const row = await outboxRow(d.admin, id);
  if (!row || row.status !== "queued") return { row, turn: false };
  const now = d.now();
  const move = async (to: Date) => await change(d.admin, id, "queued", { send_at: to.toISOString() }) ?? row;
  let window: SequenceSettings | null = null;
  if (row.kind === "sequence" && hooks.sequenceSettings) {
    const s = await hooks.sequenceSettings(row);
    if (s === null) return { row: await cancelOne(d, row, "queued") ?? row, turn: false };
    if (s === "wait" || s === "soon") return { row: await move(new Date(now.getTime() + (s === "soon" ? UNREAD_MS : HOUR))), turn: false };
    if (s === "paused") {                                                       // taken out: carrying on writes it again
      await run(d.admin.from("crm_outbox").delete().eq("id", id).eq("status", "queued"));
      return { row: null, turn: false };
    }
    window = s;
    const opens = nextWindow(now, s);
    if (opens > now) return { row: await move(opens), turn: false };
  }
  const mailbox = await mailboxById(d.admin, row.mailboxId);
  const gmail = mailbox ? await sameGmail(d.admin, mailbox) : [row.mailboxId];
  const at = allowedAt(row.kind, await sentStats(d.admin, gmail, now, row.id), now);
  if (at > now) return { row: await move(window ? nextWindow(at, window) : at), turn: true };

  let claimed = await change(d.admin, id, "queued", { status: "sending", claimed_at: now.toISOString(), attempts: row.attempts + 1, error: null });
  if (!claimed) return { row: await outboxRow(d.admin, id), turn: true };
  // two workers on one mailbox can both find it free: after claiming, the later claim steps back
  if (automatic(row.kind)) {
    const near = await run<{ id: Id; claimed_at: string }[]>(d.admin.from("crm_outbox").select("id,claimed_at").in("mailbox_id", gmail).eq("status", "sending").neq("kind", "single").neq("id", id)) ?? [];
    const own = Date.parse(claimed.claimedAt ?? "");
    if (near.some((o) => { const t = Date.parse(o.claimed_at); return now.getTime() - t < 10 * MIN && (t < own || (t === own && o.id < id)); })) {
      return { row: await mine(d.admin, claimed, { status: "queued", claimed_at: null, attempts: row.attempts, send_at: new Date(now.getTime() + SEND_LIMITS.autoGapMin * MIN).toISOString() }) ?? claimed, turn: true };
    }
  }

  // nothing goes out in the name, or from the mailbox, of someone who isn't on the team any more
  const team = await loadMembers(d.admin, row.workspaceId), sender = team.find((m) => m.id === row.userId && m.role !== "guest");
  if (!sender || (mailbox && !team.some((m) => m.id === mailbox.userId && m.role !== "guest"))) return { row: await fail(d, claimed, LEFT, hooks), turn: false };
  const refused = await refuseReason(d.admin, row.workspaceId, [...row.to, ...row.cc, ...row.bcc], row.kind);
  if (refused) return { row: await fail(d, claimed, refused, hooks), turn: false };
  if (!mailbox || !mailbox.enabled) return { row: await fail(d, claimed, OFF, hooks), turn: false };
  // a sequence may go from a teammate's mailbox, while they allow it (checked with its enrolment, above): nothing else does
  if (mailbox.userId !== row.userId && (row.kind !== "sequence" || !mailbox.senders?.includes(row.userId))) return { row: await fail(d, claimed, "This isn't the sender's own mailbox.", hooks), turn: false };
  const alias = row.fromAddress && row.fromAddress.toLowerCase() !== mailbox.address.toLowerCase() ? mailbox.sendAs?.find((a) => a.address === row.fromAddress!.toLowerCase()) ?? null : undefined;
  if (alias === null) return { row: await fail(d, claimed, `Google doesn't let ${mailbox.address} send as ${row.fromAddress} any more. Choose another address.`, hooks), turn: false };

  let client: GmailClient, raw: string, threadId: string | null = row.threadId;
  try {
    client = await gmailOf(d, mailbox);
    // tried before, or a step written a second time: it may have gone after all, and Gmail not have said so in time
    const before = row.attempts > 0 || row.kind === "sequence" ? await goneAlready(client, row, now) : null;
    if (before) return { row: await done(d, claimed, before, new Date(before.at), hooks, mailbox), turn: true };
    const settings = await one<CrmSettings>("crm_settings", d.admin.from("crm_settings").select("*").eq("workspace_id", row.workspaceId).maybeSingle());
    // it's in the name of whoever's mailbox it is: that's who gets the answer
    const owner = team.find((m) => m.id === mailbox.userId)!;
    const from = { name: alias?.name || owner.name, email: alias?.address ?? mailbox.address };
    const optOut = automatic(row.kind) && !row.body.includes(NO_OPT_OUT);
    const token = optOut && row.to[0] ? await unsubscribeToken(d, row.workspaceId, row.to[0]) : null;
    let inReplyTo: string | undefined, references: string | undefined, subject = row.subject;
    const t = threadId ? await client.thread(threadId) : null;
    // mailboxes are read every few minutes: they may have answered since
    const answered = row.kind === "sequence" ? await hooks.sequenceAnswered?.(row, client, t?.messages.map((m) => m.meta) ?? []) : false;
    if (answered === "away") { await takeOut(d, claimed); return { row: null, turn: false }; }
    if (answered) return { row: await cancelOne(d, claimed, "sending") ?? claimed, turn: false };
    if (threadId) {
      const last = t?.messages[t.messages.length - 1];
      if (last) {
        inReplyTo = last.messageId || undefined;
        references = [last.references, last.messageId].filter(Boolean).join(" ") || undefined;
        if (!subject.trim()) subject = replySubject(t!.messages[0].subject);
      } else threadId = null;                                                  // the conversation is in someone else's mailbox, or gone
    }
    if (row.enrollmentId && !threadId && !subject.trim()) {                    // a follow-up to a conversation that's gone keeps its subject
      const [before] = await many<OutboxRow>("crm_outbox", d.admin.from("crm_outbox").select("*").eq("enrollment_id", row.enrollmentId).eq("status", "sent").neq("subject", "").order("sent_at", { ascending: false }).limit(1));
      if (!before) return { row: await fail(d, claimed, "The conversation this email replies to isn't in Gmail any more, so it had no subject.", hooks), turn: false };
      subject = replySubject(before.subject);
    }
    // (an email isn't held up for want of a name)
    const names = await hooks.names?.(row).catch((e) => { d.warn("an email's names", e instanceof Error ? e.name : undefined); return undefined; });
    const called = (email: string): Addr => ({ name: names?.get(email.toLowerCase()) ?? "", email });
    const words = row.body.split(NO_OPT_OUT).join(""), signature = signatureOf(mailbox, row.signatureId);
    const unsubscribe = token ? { text: settings?.unsubscribeText ?? "", url: `${d.env.appUrl}/unsubscribe?t=${token}`, address: settings?.postalAddress ?? "" } : null;
    raw = crmMime({
      from, to: row.to.map(called), cc: row.cc.map(called), bcc: row.bcc.map(called), subject,
      text: composeText(words, { signature: signature.text, unsubscribe }), inReplyTo, references,
    }, { sentId: row.id, unsubscribeUrl: token ? `${d.env.functionUrl}?action=unsubscribe&t=${token}` : null, html: composeHtml(words, row.html ?? null, { signature, unsubscribe }), files: await readFiles(d, row) }, now);
  } catch (e) {
    if (e instanceof CrmFail && (e.code === "CRM_INVALID" || e.code === "CRM_FORBIDDEN")) return { row: await fail(d, claimed, e.message, hooks), turn: false };       // a file that's gone, or isn't theirs
    // nothing has been handed to Gmail yet
    if (e instanceof ProviderError && e.reason !== "reconnect") return { row: await later(d, claimed, hooks), turn: true };
    if (e instanceof ProviderError) return { row: await lapsed(d, claimed, mailbox, hooks), turn: true };
    throw e;
  }
  const last = await lastLook(d, claimed, hooks);
  if (!("go" in last)) return { row: last.not, turn: false };
  claimed = last.go;
  try {
    const sent = await client.send(raw, threadId);
    return { row: await done(d, claimed, sent, d.now(), hooks, mailbox), turn: true };
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    if (e.reason === "reconnect") return { row: await lapsed(d, claimed, mailbox, hooks), turn: true };
    if (e.status === 403) return { row: await later(d, claimed, hooks), turn: true };                    // too much asked of Google in one minute: there's more in the next
    if (e.status === 429) return { row: await fullUp(d, claimed, mailbox, hooks), turn: true };
    if (e.status >= 400 && e.status < 500) return { row: await fail(d, claimed, "Gmail didn't accept this email. Check the addresses and try again.", hooks), turn: true };
    d.warn("a send was cut off: it will be looked up", e.reason);
    return { row: claimed, turn: true };                                        // it may have gone: recoverSending finds out
  }
}
/** Ends an automatic email that shouldn't carry the unsubscribe line (a workflow's own choice). Characters nobody sees. */
export const NO_OPT_OUT = "\u2063\u2063\u2063";
/** What a person wrote, or a record says, without them: only a workflow leaves that line out. */
export const withOptOut = (words: string): string => words.replace(/\u2063+/g, "");

/** Google didn't answer: again shortly, then less and less often. Six tries for an email someone is waiting on; an automatic one
 *  outlasts a day of it, so one bad hour at Google doesn't end everyone's sequences. */
async function later(d: Deps, row: OutboxRow, hooks: SendHooks): Promise<OutboxRow> {
  if (row.attempts >= (automatic(row.kind) ? 30 : 6)) return await fail(d, row, "Gmail couldn't be reached after several tries. Try again later.", hooks);
  const at = new Date(d.now().getTime() + Math.min(60, 2 ** Math.min(6, row.attempts)) * MIN).toISOString();
  return await mine(d.admin, row, { status: "queued", claimed_at: null, send_at: at }) ?? row;
}

/** Emails left at "sending" (Kanbo was cut off, or Gmail never answered): find out from the Sent folder whether each went. */
export async function recoverSending(d: Deps, ws: Id | null, hooks: SendHooks = {}, deadline: Date | null = null): Promise<void> {
  const before = new Date(d.now().getTime() - 3 * MIN).toISOString();
  const q = within(d, ws, "crm_outbox", "id,mailbox_id").eq("status", "sending").lt("claimed_at", before).order("claimed_at").limit(500);
  // a mailbox that can't be read just now, or an email nobody can make sense of, never holds up anyone else's
  const down = new Set<Id>();
  for (const { id, mailbox_id } of await run<{ id: Id; mailbox_id: Id }[]>(q) ?? []) {
    if (deadline && d.now() >= deadline) return;
    if (down.has(mailbox_id)) continue;
    try {
      const row = await outboxRow(d.admin, id);
      if (row?.status !== "sending" || !row.claimedAt || Date.parse(row.claimedAt) >= Date.parse(before)) continue;
      if (!(await recoverOne(d, row, hooks))) down.add(mailbox_id);
    } catch (e) { d.warn("looking up a send", nameOf(e)); down.add(mailbox_id); }
  }
}
/** False when its mailbox can't be read just now. */
async function recoverOne(d: Deps, row: OutboxRow, hooks: SendHooks): Promise<boolean> {
  const mailbox = await mailboxById(d.admin, row.mailboxId);
  if (!mailbox) { await fail(d, row, OFF, hooks); return true; }
  try {
    const client = await gmailOf(d, mailbox);
    const since = Date.parse(row.claimedAt ?? row.sendAt) - 2 * MIN;
    const { ids } = await client.list(`in:sent after:${Math.floor(since / 1000)}`, null, 100);
    let hit: { id: string; threadId: string; at: string } | null = null;
    for (const id of ids) {
      const m = await client.meta(id);
      // by its own id; or, should a header ever be dropped, by who and what it was
      if (m && (m.sentId === row.id || (!m.sentId && m.subject === row.subject.trim() && row.to.length > 0 && m.to.some((a) => a.email.toLowerCase() === row.to[0])))) { hit = m; break; }
    }
    if (hit) await done(d, row, hit, new Date(hit.at), hooks, mailbox);
    else if (ids.length >= 100) await fail(d, row, "Kanbo couldn't tell whether this was sent. Look in your Sent folder before trying again.", hooks);
    else await later(d, row, hooks);
  } catch (e) {
    if (e instanceof ProviderError && e.reason === "reconnect") await fail(d, row, "Kanbo lost its connection to this mailbox while sending. Look in your Sent folder before trying again.", hooks);
    else if (e instanceof ProviderError) return false;
    else throw e;
  }
  return true;
}

/** Send what's due until the time's up: what people wrote themselves, then one automatic email from each mailbox. */
export async function pumpOutbox(d: Deps, ws: Id | null, deadline: Date, hooks: SendHooks = {}): Promise<number> {
  // (never more than half the time: what's due matters as much)
  await recoverSending(d, ws, hooks, new Date(d.now().getTime() + Math.max(0, deadline.getTime() - d.now().getTime()) / 2));
  type Due = { id: Id; mailbox_id: Id };
  const due = () => within(d, ws, "crm_outbox", "id,mailbox_id").eq("status", "queued").lte("send_at", d.now().toISOString());
  const over = () => d.now() >= deadline;
  const tried = new Set<Id>();
  let sent = 0;
  const go = async (id: Id): Promise<boolean> => {
    tried.add(id);
    try { const a = await attempt(d, id, hooks); if (a.row?.status === "sent") sent++; return a.turn; }
    catch (e) {
      d.warn("outbox", nameOf(e));
      await d.admin.from("crm_outbox").update({ send_at: new Date(d.now().getTime() + 10 * MIN).toISOString() }).eq("id", id).eq("status", "queued");      // out of the way of the ones behind it
      return false;
    }
  };
  for (;;) {
    const rows = (await run<Due[]>(due().eq("kind", "single").order("send_at").order("created_at").limit(200)) ?? []).filter((r) => !tried.has(r.id));
    if (!rows.length) break;
    for (const r of rows) { if (over()) return sent; await go(r.id); }
  }
  /** One automatic email from this mailbox, which is all the gap allows. Ones that can't go now make way for the next. */
  const turn = async (mailboxId: Id): Promise<boolean> => {
    for (;;) {
      const rows = (await run<Due[]>(due().neq("kind", "single").eq("mailbox_id", mailboxId).order("send_at").order("created_at").limit(50)) ?? []).filter((r) => !tried.has(r.id));
      if (!rows.length) return false;
      for (const r of rows) if (over() || await go(r.id)) return true;
    }
  };
  // once round the mailboxes with something due, starting anywhere: however long one's queue is, the others get their turn
  const start = crypto.randomUUID(), had = new Set<string>();
  let at: Id = start, round = false;
  while (!over()) {
    const q = due().neq("kind", "single").gt("mailbox_id", at);
    const [next] = await run<Due[]>((round ? q.lte("mailbox_id", start) : q).order("mailbox_id").limit(1)) ?? [];
    if (!next) { if (round) break; round = true; at = "00000000-0000-0000-0000-000000000000"; continue; }
    at = next.mailbox_id;
    const address = (await mailboxById(d.admin, at))?.address ?? at;
    if (!had.has(address) && await turn(at)) had.add(address);
  }
  return sent;
}
/** When each of several automatic emails will probably go, so the outbox can say. */
export const spread = (start: Date, count: number): Date[] => Array.from({ length: count }, (_, i) => new Date(start.getTime() + i * SEND_LIMITS.autoGapMin * MIN));
