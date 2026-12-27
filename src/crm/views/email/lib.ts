/* ============================================================
   KANBO CRM — email: the plain logic behind the screens (no React).
   Who can be emailed, what a token becomes for one person, how
   messages group into conversations, and what a send will do.
   ============================================================ */
import type { Attribute, CrmMailbox, CrmRecord, Id, Interaction, NameValue, OutboxItem, ShareLevel, Value } from "../../../../supabase/functions/_shared/crm/types";
import { SEND_LIMITS } from "../../../../supabase/functions/_shared/crm/sequence";
import type { Crm } from "../../contracts";

/* ---------- limits (the server keeps them; the screens explain them) ---------- */
export const MASS_MAX = SEND_LIMITS.massMax;
/** how long Undo is offered, and the head start the queue gets so an Undo at the last moment still works */
export const UNDO_MS = 10_000;
export const UNDO_HOLD_MS = 12_000;
export const PROTECTED_LINE = "This is with a protected address, so only its owner can open it.";
export const SETUP_LINE = "Email, AI and automations switch on once setup is finished.";

/* ---------- addresses ---------- */
export interface Recipient { email: string; name: string; recordId: Id | null }
const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
export const isEmail = (s: string): boolean => s.length <= 254 && EMAIL.test(s.trim());

/** "Ann Lee <ann@x.com>, bob@y.com; …" → recipients. Whatever isn't an address comes back in `rest`. */
export function parseRecipients(text: string): { found: Recipient[]; rest: string } {
  const found: Recipient[] = [], rest: string[] = [];
  for (const raw of text.split(/[,;\n\t]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(?:"?([^"<]*?)"?\s*)?<([^<>\s]+)>$/.exec(part);
    const email = (m ? m[2] : part).replace(/^mailto:/i, "").toLowerCase();
    if (isEmail(email)) found.push({ email, name: (m?.[1] ?? "").trim(), recordId: null });
    else {
      // "ann@x.com bob@y.com": addresses parted by spaces
      const words = part.split(/\s+/);
      if (words.length > 1 && words.every(isEmail)) words.forEach((w) => found.push({ email: w.toLowerCase(), name: "", recordId: null }));
      else rest.push(part);
    }
  }
  return { found, rest: rest.join(", ") };
}
export function mergeRecipients(have: Recipient[], more: Recipient[]): Recipient[] {
  const seen = new Set(have.map((r) => r.email));
  return [...have, ...more.filter((r) => !seen.has(r.email) && (seen.add(r.email), true))];
}

/* ---------- who a record can be emailed as ---------- */
type Model = Pick<Crm, "attrsOf" | "attr" | "object">;
export function emailAttr(crm: Model, objectId: Id): Attribute | undefined {
  const all = crm.attrsOf({ objectId }).filter((a) => a.type === "email" && !a.archived);
  return all.find((a) => a.slug === "email_addresses") ?? all.find((a) => a.slug === "primary_email") ?? all[0];
}
export function emailsOf(crm: Model, record: Pick<CrmRecord, "objectId" | "values">): string[] {
  const a = emailAttr(crm, record.objectId);
  const v = a ? record.values[a.id] : null;
  return Array.isArray(v) ? (v as string[]).filter(Boolean) : typeof v === "string" && v ? [v] : [];
}
/** A company or a deal has no address of its own: these are the people linked to it. */
export function linkedPeople(crm: Model, record: Pick<CrmRecord, "objectId" | "values">): Id[] {
  const out: Id[] = [];
  for (const a of crm.attrsOf({ objectId: record.objectId })) {
    if (a.type !== "record" || !(a.config.objects ?? []).some((o) => emailAttr(crm, o))) continue;
    for (const id of (record.values[a.id] as string[] | null | undefined) ?? []) if (!out.includes(id)) out.push(id);
  }
  return out;
}
export interface Target { record: CrmRecord; email: string | null; via: CrmRecord | null }
/** Records → the people to write to: people stand for themselves, other records for the people linked to them. */
export async function resolveTargets(crm: Model & Pick<Crm, "peek" | "backend">, ids: Id[]): Promise<Target[]> {
  const load = async (want: Id[]): Promise<CrmRecord[]> => {
    const here = want.map((id) => crm.peek(id)), missing = want.filter((_, i) => !here[i]);
    const got = new Map((missing.length ? await crm.backend.recordsById(missing) : []).map((r) => [r.id, r]));
    return want.map((id, i) => here[i] ?? got.get(id)).filter((r): r is CrmRecord => !!r);
  };
  const base = await load([...new Set(ids)]);
  const linkedOf = new Map(base.map((r) => [r.id, emailAttr(crm, r.objectId) ? [] : linkedPeople(crm, r)]));
  const linked = new Map((await load([...new Set([...linkedOf.values()].flat())])).map((r) => [r.id, r]));
  const out: Target[] = [], seen = new Set<Id>();
  const add = (record: CrmRecord, via: CrmRecord | null) => {
    if (seen.has(record.id)) return;
    seen.add(record.id);
    out.push({ record, via, email: emailsOf(crm, record)[0] ?? null });
  };
  for (const r of base) {
    const people = linkedOf.get(r.id)!.map((id) => linked.get(id)).filter((p): p is CrmRecord => !!p);
    if (people.length) people.forEach((p) => add(p, r)); else add(r, null);
  }
  return out;
}
export const firstName = (record: Pick<CrmRecord, "name" | "values"> | undefined, crm?: Model & { attrsOf: Crm["attrsOf"] }, objectId?: Id): string => {
  if (!record) return "";
  if (crm && objectId) {
    const a = crm.attrsOf({ objectId }).find((x) => x.type === "name");
    const v = a ? (record.values[a.id] as NameValue | null | undefined) : null;
    if (v?.first) return v.first;
  }
  return record.name.split(/\s+/)[0] ?? "";
};

/* ---------- conversations ---------- */
const RANK: Record<ShareLevel, number> = { metadata: 0, subject: 1, full: 2 };
/** What I may see of an email: everything in my own mailbox, else what its owner shares (more if they named me). */
export function shareFor(i: Pick<Interaction, "userId" | "share" | "mailboxId"> & Partial<Pick<Interaction, "protected" | "shareWith">>, me: Id, mailboxes: Pick<CrmMailbox, "id" | "shareWith">[]): ShareLevel {
  if (i.userId === me) return "full";
  if (i.protected) return "metadata"; // whatever else is shared
  if (i.shareWith?.includes(me)) return "full";
  if (i.mailboxId && mailboxes.some((m) => m.id === i.mailboxId && m.shareWith.includes(me))) return "full";
  return i.share;
}
export interface Conversation { key: string; latest: Interaction; items: Interaction[]; participants: { email: string; name: string }[]; recordIds: Id[]; at: string }
/** One line per conversation, newest first. The same email in two teammates' mailboxes shows once, through whoever lets you read more. */
export function conversations(list: Interaction[], canSee: (i: Interaction) => ShareLevel = (i) => i.share): Conversation[] {
  const by = new Map<string, Interaction[]>();
  for (const i of list) {
    const key = i.threadId ? `${i.mailboxId ?? i.userId ?? ""}:${i.threadId}` : i.id;
    const have = by.get(key);
    if (have) have.push(i); else by.set(key, [i]);
  }
  const all = [...by].map(([key, items]): Conversation => {
    items.sort((a, b) => b.at.localeCompare(a.at));
    const people = new Map<string, { email: string; name: string }>(), recordIds = new Set<Id>();
    for (const i of items) {
      for (const p of i.participants) { const e = p.email.toLowerCase(), had = people.get(e); if (!had || (!had.name && p.name)) people.set(e, { email: e, name: p.name }); }
      i.recordIds.forEach((r) => recordIds.add(r));
    }
    return { key, latest: items[0], items, participants: [...people.values()], recordIds: [...recordIds], at: items[0].at };
  }).sort((a, b) => b.at.localeCompare(a.at));
  // the same exchange seen from two mailboxes
  const out: Conversation[] = [];
  for (const c of all) {
    const who = c.participants.map((p) => p.email).sort().join();
    const twin = out.findIndex((o) => o.latest.userId !== c.latest.userId && Math.abs(Date.parse(o.at) - Date.parse(c.at)) < 120_000
      && o.participants.map((p) => p.email).sort().join() === who && (!o.latest.title || !c.latest.title || bareSubject(o.latest.title) === bareSubject(c.latest.title)));
    if (twin < 0) out.push(c);
    else if (RANK[canSee(c.latest)] > RANK[canSee(out[twin].latest)]) out[twin] = { ...c, recordIds: [...new Set([...c.recordIds, ...out[twin].recordIds])] };
  }
  return out;
}
export const bareSubject = (s: string): string => s.replace(/^\s*((re|fw|fwd|aw|sv)\s*:\s*)+/i, "").trim();
export const replySubject = (s: string | null | undefined): string => { const b = bareSubject(s ?? ""); return b ? `Re: ${b}` : "Re:"; };

/** Everyone but us, for a row: "Ann, Bob +2". `known`: the name the CRM has for an address that came without one. */
export function whoLine(c: Pick<Conversation, "participants">, mine: Set<string>, max = 2, known?: (email: string) => string | undefined): string {
  const others = c.participants.filter((p) => !mine.has(p.email.toLowerCase()));
  const show = (others.length ? others : c.participants).map((p) => p.name || known?.(p.email.toLowerCase()) || p.email.split("@")[0]);
  return show.length > max ? `${show.slice(0, max).join(", ")} +${show.length - max}` : show.join(", ") || "Unknown sender";
}

/* ---------- the outbox ---------- */
export const outboxState = (o: Pick<OutboxItem, "status" | "sendAt" | "kind">, now = Date.now()): { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "signal" } => {
  switch (o.status) {
    case "sent": return { label: "Sent", tone: "ok" };
    case "failed": return { label: "Didn't send", tone: "signal" };
    case "cancelled": return { label: "Cancelled", tone: "neutral" };
    case "sending": return { label: "Sending", tone: "accent" };
    default: return Date.parse(o.sendAt) - now > 60_000 ? { label: "Scheduled", tone: "accent" } : { label: "In the queue", tone: "accent" };
  }
};
/** Who may do what with an email that hasn't gone, as the server has it: whoever wrote it, the owner of the mailbox it goes from
    and admins can stop it. Only its writer sends it again; one from a sequence follows the sequence. */
export function mayWith(o: Pick<OutboxItem, "userId" | "mailboxId" | "kind" | "enrollmentId">, crm: Pick<Crm, "me" | "isAdmin" | "mailboxes">): { stop: boolean; again: boolean } {
  const mine = o.userId === crm.me.id, stop = mine || crm.isAdmin || crm.mailboxes.some((m) => m.id === o.mailboxId && m.userId === crm.me.id);
  return { stop, again: mine || (stop && o.kind === "sequence" && !!o.enrollmentId) };
}
/** How many this mailbox has sent in the last day, out of its limit. */
export function sentToday(items: OutboxItem[], mailboxId: Id, now = Date.now()): number {
  return items.filter((o) => o.mailboxId === mailboxId && o.status === "sent" && o.sentAt && now - Date.parse(o.sentAt) < 86_400_000).length;
}
/** How long n separate emails take at the mailbox's pace: "about 45 minutes". */
export function paceLine(n: number): string {
  const minutes = Math.max(0, n - 1) * Math.max(SEND_LIMITS.autoGapMin, 60 / SEND_LIMITS.perHour);
  if (minutes < 5) return "within a few minutes";
  if (minutes < 60) return `over about ${minutes} minutes`;
  const h = Math.round((minutes / 60) * 2) / 2;
  return `over about ${h === 1 ? "an hour" : `${String(h).replace(".5", "½")} hours`}`;
}

/* ---------- when to send ---------- */
export interface WhenPreset { id: string; label: string; at: Date }
/** Sensible times from now, in the person's own time zone: working hours, never in the past. */
export function sendPresets(now = new Date()): WhenPreset[] {
  const at = (days: number, h: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const out: WhenPreset[] = [];
  const weekday = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6;
  if (now.getHours() < 13 && weekday(now)) out.push({ id: "afternoon", label: "This afternoon", at: at(0, 14) });
  out.push({ id: "tomorrow", label: "Tomorrow morning", at: at(1, 9) });
  let d = 1;
  while (at(d, 9).getDay() !== 1) d++;
  if (d > 1) out.push({ id: "monday", label: "Monday morning", at: at(d, 9) });
  return out;
}
export const whenLabel = (iso: string | Date, now = new Date()): string => {
  const d = new Date(iso), time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  if (diff === 0) return `today, ${time}`;
  if (diff === 1) return `tomorrow, ${time}`;
  if (diff === -1) return `yesterday, ${time}`;
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${time}`;
};

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
export const errorText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);
export type { Value };
