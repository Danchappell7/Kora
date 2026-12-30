/* ============================================================
   KANBO CRM — Campaigns: small things the list, the editor and the last
   step share. No React.
   ============================================================ */
import { emptyField, mergeText } from "../../../../supabase/functions/_shared/campaigns/fields";
import type { AudiencePick, Brand, CampaignPatch, CampaignRow, CampaignSetup, CampaignStatus, ContactField, ContactSource, Content, Picked, SendingDomain } from "../../../../supabase/functions/_shared/campaigns/types";
import { pickWords, rulesProblem, ruleWords } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { Crm } from "../../contracts";
import { CrmError, type CrmBackend } from "../../data/backend";
import { wallClock } from "../../kit/dates";

export const TONE: Record<CampaignStatus, "neutral" | "accent" | "ok" | "warn"> = { draft: "neutral", scheduled: "accent", sending: "accent", paused: "warn", sent: "ok", cancelled: "neutral" };

/** What somebody writes in the editor: everything a save can change. */
export type Work = Required<Pick<CampaignPatch, "name" | "brandId" | "subject" | "preview" | "design" | "html" | "audience" | "most">>;
export const workOf = ({ name, brandId, subject, preview, design, html, audience, most }: Work): Work => ({ name, brandId, subject, preview, design, html, audience, most });
export const contentOf = ({ subject, preview, design, html }: Content): Content => ({ subject, preview, design, html });
/** A subject as it's read by somebody whose name isn't known: "You're invited, friend", never the code for it. */
export const asRead = (words: string, own: readonly ContactField[] = []): string => mergeText(words, (f) => emptyField(f, own)).trim();
/** Alike whatever order the database gave their parts back in. */
export const same = (a: unknown, b: unknown): boolean => a === b || canon(a) === canon(b);
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => `${k}:${canon(x)}`).join(",")}}` : JSON.stringify(v) ?? "null";

/* ---------- asking ---------- */
/** How long anything may take: saving and the last step (the server tries the links first) · stopping it, and looking. */
export const ASK_MS = 60_000, QUICK_MS = 20_000;
/** A connection can hang without ever failing. After `ms` it's an answer that got lost: whether it worked has to be found out, and nobody waits for good. */
export const within = <T>(ms: number, asked: Promise<T>): Promise<T> => new Promise((yes, no) => {
  const t = window.setTimeout(() => no(new CrmError("OFFLINE", "No answer came back. Check your connection, then try again.")), ms);
  asked.then(yes, no).finally(() => window.clearTimeout(t));
});

/** How many the server gives at a time. */
export const PAGE = 50;
/** All there are, newest first: to find one among. */
export async function everyCampaign(b: Pick<CrmBackend, "mktCampaigns">, kind: "once" | "template"): Promise<CampaignRow[]> {
  const all: CampaignRow[] = [];
  for (;;) { const next = await b.mktCampaigns({ kind, before: all[all.length - 1]?.id ?? null }); all.push(...next); if (next.length < PAGE) return all; }
}

/** How many have had it, or may have. */
export const hadIt = ({ totals: t }: Pick<CampaignRow, "totals">): number => (t ? t.sent + t.sending + t.unsure : 0);

/* ---------- brands ---------- */
export const liveBrands = (setup: CampaignSetup): Brand[] => setup.brands.filter((b) => !b.archivedAt);
export const brandOf = (setup: CampaignSetup, id: number | null): Brand | null => setup.brands.find((b) => b.id === id) ?? null;
export const domainOf = (setup: CampaignSetup, brand: Brand | null): SendingDomain | null => setup.domains.find((d) => d.id === brand?.domainId) ?? null;
/** The one to begin with: the first whose domain can send. */
export const firstBrand = (setup: CampaignSetup): Brand | null => { const bs = liveBrands(setup); return bs.find((b) => b.fromEmail && domainOf(setup, b)?.state === "ready") ?? bs[0] ?? null; };

/* ---------- who may ---------- */
export const maySend = (setup: Pick<CampaignSetup, "can">): boolean => setup.can !== "write";
/** The people who can press Send here, for somebody who can't: "Amelia Hartley", "Amelia Hartley or Tom Nair", "Amelia Hartley, Tom Nair or 3 others". */
export function whoSends(crm: Pick<Crm, "members">, setup: Pick<CampaignSetup, "senders">): string {
  const who = crm.members.filter((m) => m.role === "owner" || m.role === "admin" || setup.senders.includes(m.id)).sort((a, b) => Number(setup.senders.includes(b.id)) - Number(setup.senders.includes(a.id)));
  const names = who.map((m) => m.name || m.email).filter(Boolean);
  if (!names.length) return "an owner or admin";
  if (names.length <= 3) return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} or ${names.length - 2} others`;
}

/* ---------- when ---------- */
const DAY = 86_400_000;
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
/** "today at 14:00", "tomorrow at 09:00", "Tue 5 Jan at 09:00" (the year when it isn't this one) */
export function whenWords(iso: string, tz: string, now = new Date()): string {
  const w = wallClock(iso, tz), t = wallClock(now, tz), days = Math.round((noon(w.day).getTime() - noon(t.day).getTime()) / DAY);
  return `${days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : dayWords(w.day, t.day)} at ${w.time}`;
}
const dayWords = (day: string, today: string): string => noon(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const }) }).replace(",", "");
/** the day in full even when it's today: for the last step, where nobody should have to work it out */
export function fullWhen(iso: string, tz: string, now = new Date()): string {
  const w = wallClock(iso, tz), t = wallClock(now, tz), said = whenWords(iso, tz, now);
  return /^(today|tomorrow)/.test(said) ? `${said}, ${dayWords(w.day, t.day)}` : said;
}
/** "Tue 5 Jan, 09:00": on a button nobody should have to work out which day "tomorrow" is */
export const exactWhen = (iso: string, tz: string, now = new Date()): string => { const w = wallClock(iso, tz); return `${dayWords(w.day, wallClock(now, tz).day)}, ${w.time}`; };
/** "22:50", or "09:00 on Wednesday" when it isn't today */
export const hourWords = (iso: string, tz: string, now = new Date()): string => { const w = wallClock(iso, tz); return w.day === wallClock(now, tz).day ? w.time : `${w.time} on ${noon(w.day).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })}`; };
/** A file whose lines aren't all in. */
export const halfIn = (s: ContactSource): boolean => s.kind === "file" && !s.offAt && s.rowsTotal !== null && s.rowsDone < s.rowsTotal;
/** It says who mustn't be written to: while it's half in nothing goes out, whichever brand it's for. */
export const stopsAll = (s: ContactSource): boolean => s.means === "said_no" || s.means === "never";
/** The file that's half in and holds up what's on its way: one of those, or (before it leaves) any that's for its brand. The database's mkt_half_in. */
export const heldBy = (setup: Pick<CampaignSetup, "sources">, brandId: number | null = null): ContactSource | undefined => setup.sources.filter((s) => halfIn(s) && (stopsAll(s) || (brandId !== null && (s.brandId ?? brandId) === brandId))).slice(-1)[0];
/** While it doesn't go out, when it does again: "after 22:50", "once sending starts again". null: it's going. (`stopped`: useSetup's. `brandId`: for one that hasn't left yet) */
export function goesOn(setup: Pick<CampaignSetup, "waitUntil" | "sources">, stopped: string | null, tz: string, now = new Date(), brandId: number | null = null): string | null {
  if (stopped) return stopped === "never" ? "once sending is switched on" : "once sending starts again";
  if (setup.waitUntil && Date.parse(setup.waitUntil) > now.getTime()) return `after ${hourWords(setup.waitUntil, tz, now)}`;
  const file = heldBy(setup, brandId); return file ? `once “${file.name}” is in, or taken back` : null;
}
/** Why nobody's go out until then, for whoever isn't Kanbo. (The codes are send.ts's, and Kanbo's own admin reads waitWords in lib/campaignsAdmin. It's been emailed about the ones that are its to put right.) */
export function waitReason(why: string | null): string {
  const code = (why ?? "").split(" ")[0]!;
  if (code === "NO_ANSWER") return "The sending service isn’t answering. It carries on by itself after that.";
  if (code === "ACCOUNT_DAILY_QUOTA_EXCEEDED") return "Kanbo has sent the most it may in one day. The rest go by themselves after that.";
  if (!code || /THROTTLED|TRANSIENT/.test(code)) return "The sending service has asked us to wait. It carries on by itself after that.";
  return "Kanbo has been told why, and is putting it right. What’s on its way carries on by itself, and nobody gets it twice.";
}
/** The server wants two minutes at least; three leaves time to press the button. */
export const tooSoon = (iso: string, now = new Date()): boolean => !(Date.parse(iso) > now.getTime() + 3 * 60_000);
/** "London time": times are the CRM's, and somebody abroad has to know whose */
export const zoneWords = (tz: string): string => `${(tz.split("/").pop() ?? tz).replace(/_/g, " ")} time`;
/** "2 minutes", "about 25 minutes", "about 2 hours", "about 1½ hours" */
export function howLong(minutes: number): string {
  if (minutes < 2) return "about a minute";
  if (minutes < 10) return `about ${Math.round(minutes)} minutes`;
  if (minutes < 55) return `about ${Math.round(minutes / 5) * 5} minutes`;
  const h = Math.round((minutes / 60) * 2) / 2;
  return h === 1 ? "about an hour" : `about ${String(h).replace(/^0\.5/, "½").replace(".5", "½")} hours`;
}
/** "1:42" */
export const clockWords = (ms: number): string => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/* ---------- names ---------- */
/** "Newsletter, 29 Dec". (The day an earlier one was made on goes: what's made from that is new today) */
export const newName = (what: string, tz: string, now = new Date()): string => `${what.replace(/, \d{1,2} [A-Z][a-z]{2,3}$/, "")}, ${noon(wallClock(now, tz).day).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;

/* ---------- what this person chose, and did, on this computer ---------- */
const store = <T,>(name: string) => {
  const key = (who: string) => `kanbo.crm.campaign-${name}.${who}`;
  return {
    get: (who: string): T | null => { try { return JSON.parse(localStorage.getItem(key(who)) ?? "null") as T | null; } catch { return null; } },
    set: (who: string, v: T | null) => { try { if (v === null) localStorage.removeItem(key(who)); else localStorage.setItem(key(who), JSON.stringify(v)); } catch { /* private mode: only this page remembers */ } },
  };
};
/** when they said it goes: it isn't part of the campaign until they've pressed the button */
export const whenKept = store<string>("when");
/** the email a test was last sent of */
export const testKept = store<string>("tested");
/** they pressed Send and hadn't had an answer yet */
export const pressKept = store<{ at: number; expected: number; sendAt: string | null }>("sending");
/** A few letters that stand for an email exactly as it is: another email has others. */
export function markOf(w: Pick<Work, "brandId" | "subject" | "preview" | "design" | "html">): string {
  const s = canon([w.brandId, w.subject, w.preview, w.design, w.html]);
  let a = 5381, b = 52711;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31) ^ c; }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${s.length.toString(36)}`;
}

/** Can who it's for be counted (and saved)? A rule that isn't finished never goes to the server. */
export const countable = (p: AudiencePick, setup: Pick<CampaignSetup, "fields">): boolean => p.include.length > 0 && [...p.include, ...p.exclude].every((x) => !("rules" in x) || !rulesProblem(x.rules, setup.fields));

/** Who it's for, in words. Rules are said, not counted: "Joined is in the last 30 days, but not Members". */
export function forWords(p: AudiencePick, setup: Pick<CampaignSetup, "fields" | "audiences">): string {
  const say = (x: Picked): Picked => ("rules" in x && !x.name ? { ...x, name: x.rules.items.map((r) => ruleWords(r, { fields: setup.fields })).join(x.rules.join === "or" ? ", or " : ", and ") } : x);
  return pickWords({ include: p.include.map(say), exclude: p.exclude.map(say).map((x) => ("rules" in x && x.name ? { ...x, name: x.name.replace(/^People who/, "people who") } : x)) }, { audiences: setup.audiences });
}

/** Going out, or about to: these come first, and are looked at again by themselves. */
export const isGoing = (c: Pick<CampaignRow, "status">): boolean => c.status === "scheduled" || c.status === "sending" || c.status === "paused";
