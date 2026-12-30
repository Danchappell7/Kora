/* ============================================================
   KANBO CRM demo — Campaigns, in memory: the calls of campaigns.ts
   under the same rules as 0063, with the email, the counts and the
   checks made by the code that makes the real ones (_shared/campaigns).
   Nothing leaves the page. Sending, opens, clicks and bounces are acted
   out by workCampaigns(), a little at a time where somebody can watch,
   or all that's due when a test calls tick().
   ============================================================ */
import { checkCampaign } from "../../../supabase/functions/_shared/campaigns/checks";
import { freezeEmail } from "../../../supabase/functions/_shared/campaigns/email";
import { choicesUrl, linkToken } from "../../../supabase/functions/_shared/campaigns/links";
import { matcher } from "../../../supabase/functions/_shared/campaigns/rules";
import {
  DEFAULT_THEME, type Audience, type AudiencePick, type Brand, type Campaign, type CampaignRow, type Can, type CheckAnswer, type ContactConsent, type ContactField, type ContactRow, type ContactSource, type ContactsShow, type ContactState,
  type CountAnswer, type DnsRecord, type FieldType, type Frozen, type ImportCounts, type ImportRow, type LeftOut, type Person, type Picked, type Problem, type Report, type ReportPerson, type ReportWhat, type Rules, type SendingDomain, type SendStatus, type Totals,
} from "../../../supabase/functions/_shared/campaigns/types";
import { num, people as howMany } from "../../../supabase/functions/_shared/campaigns/words";
import { validDay } from "../../../supabase/functions/_shared/crm/time";
import { isPublicDomain } from "../../../supabase/functions/_shared/crm/sync";
import type { Id, IsoTime, OptOut } from "../../../supabase/functions/_shared/crm/types";
import { fold, parseUrl } from "../../../supabase/functions/_shared/crm/values";
import { CrmError } from "./backend";
import { pictureKind } from "./campaignPicture";
import type { BrandPatch, Campaigns } from "./campaigns";
import type { DemoDb } from "./demoDb";
import { demoId, demoPick, newId, type Space } from "./demoState";
import { wave3State } from "./demoWave3";
import { SENDING_NOT_READY } from "./remoteCampaigns";

const REPORTED: ReportWhat[] = ["sent", "opened", "not_opened", "clicked", "not_clicked", "bounced", "unsubscribed", "complained", "failed", "unsure", "skipped"];
/** what only Kanbo can put right, so only Kanbo can let it go on (mkt_stop) */
const KANBOS = ["EVENTS_DOWN", "RENDER", "TENANT_PAUSED", "SETUP", "NOT_FOUND", "CONFIGURATION_SET_NOT_FOUND", "TEMPLATE_NOT_FOUND", "INVALID_SENDING_POOL_NAME"];
const FONTS: string[] = ["system", "arial", "helvetica", "verdana", "trebuchet", "georgia", "times"];
const DAY = 86_400_000, HOUR = 3_600_000, MINUTE = 60_000, LONG_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long" }), AT = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
export const CAMPAIGNS_OFF = "Campaigns isn’t switched on here.";
/** where the demo's emails would send a click first */
const LINKS = "links.northwind.example";

/* ------------------------------ what a workspace keeps ------------------------------ */
export interface DemoConsent { status: "subscribed" | "unsubscribed"; how: ContactConsent["how"]; agreedAt: IsoTime | null; at: IsoTime; sourceId: number | null }
export interface DemoContact extends Person { id: number; state: ContactState; noTracking: boolean; lastSentAt: IsoTime | null; lastOpenAt: IsoTime | null; lastClickAt: IsoTime | null; createdAt: IsoTime; sourceId: number | null; consents: Map<number, DemoConsent>; /** the same person's address now: nothing goes to this one */ movedTo?: number }
export interface Act { at: number; what: "open" | "click" | "no" | "dead" | "refused" | "complaint"; n?: number }
export interface DemoSend {
  contactId: number; turn: number; status: SendStatus; error: string | null; bounce: "dead" | "refused" | "soft" | "held" | null; opens: number; clicks: number;
  sentAt: IsoTime | null; openedAt: IsoTime | null; clickedAt: IsoTime | null; unsubscribedAt: IsoTime | null; bouncedAt: IsoTime | null; complainedAt: IsoTime | null;
  /** what this person is still going to do, soonest first */ next: Act[];
}
/** Figures of a bigger list than the people the demo has: they're added to what its own people did. */
export interface DemoBase { totals: Totals; hours: { opened: number; clicked: number }[]; links: { people: number; clicks: number }[]; out: Report["out"] }
export interface DemoCampaign { c: Omit<Campaign, "totals">; frozen: Frozen | null; links: { url: string; offAt: IsoTime | null }[]; sends: Map<number, DemoSend>; /** "contact:link" → times */ clicks: Map<string, number>; base: DemoBase | null }
export interface DemoLog { at: IsoTime; what: string; by: Id | null; contactId: number | null; brandId: number | null; campaignId: number | null }
export interface CampaignsState {
  oneCompany: boolean; writers: Id[]; senders: Id[]; allowance: number; stopsAt: number; tests: { day: string; n: number };
  domains: Map<number, SendingDomain & { perDay: number }>; brands: Map<number, Brand>; fields: ContactField[]; audiences: Map<number, Audience>; members: Map<number, Set<number>>;
  sources: Map<number, ContactSource & { secret?: string }>; contacts: Map<number, DemoContact>; byEmail: Map<string, number>; /** those whose address has changed since */ moved: Set<number>; campaigns: Map<number, DemoCampaign>; log: DemoLog[];
  /** the CRM's list of people not to email, as it was last looked at */ stops: Map<string, OptOut>;
  /** addresses of people who were forgotten, and who had said no */ noes: Set<string>;
  /** emails sent, by month ("2026-12") and by domain and day ("1:2026-12-29") */ sent: Map<string, number>;
  tickedAt: IsoTime | null; ids: Record<string, number>;
}
const empty = (): CampaignsState => ({
  oneCompany: true, writers: [], senders: [], allowance: 50_000, stopsAt: 60_000, tests: { day: "", n: 0 }, domains: new Map(), brands: new Map(), fields: [], audiences: new Map(), members: new Map(),
  sources: new Map(), contacts: new Map(), byEmail: new Map(), moved: new Set(), campaigns: new Map(), log: [], stops: new Map(), noes: new Set(), sent: new Map(), tickedAt: null, ids: {},
});
const states = new WeakMap<Space, CampaignsState>();
/** What Campaigns keeps for a demo workspace, for looking at (tests), and for the sample to fill. */
export function campaignsState(s: Space, fill?: (st: CampaignsState) => void): CampaignsState {
  let x = states.get(s);
  if (!x) { states.set(s, x = empty()); fill?.(x); }
  return x;
}
export const nextId = (st: CampaignsState, what: string): number => (st.ids[what] = (st.ids[what] ?? 0) + 1);

/* ------------------------------ small things ------------------------------ */
const iso = (ms: number): IsoTime => new Date(ms).toISOString();
const monthOf = (now: Date): string => now.toISOString().slice(0, 7);
const dayOf = (now: Date): string => now.toISOString().slice(0, 10);
const bump = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
const newestId = <T extends { id: number }>(xs: Iterable<T>): T[] => [...xs].sort((a, b) => b.id - a.id);
/** A door that's open, or a file that's half in. */
const live = (x: ContactSource): boolean => !x.offAt && (x.kind === "door" || x.rowsDone < (x.rowsTotal ?? 0));
const oldestId = <T extends { id: number }>(xs: Iterable<T>): T[] => [...xs].sort((a, b) => a.id - b.id);
/** The files that are half in and in a campaign's way: of people who mustn't be written to and, for a brand, any that's for it (mkt_half_in). */
const halfIn = (st: CampaignsState, brand?: number | null): ContactSource[] => oldestId(st.sources.values()).filter((x) => x.kind === "file" && live(x) && (x.means === "said_no" || x.means === "never" || (brand !== undefined && (x.brandId ?? brand) === brand)));
const FINISH = " hasn’t finished importing. Go on with it, or take it back, under Contacts first.";
const invalid = (m: string) => new CrmError("CRM_INVALID", m);
const missing = (m: string) => new CrmError("CRM_NOT_FOUND", m);
/** Is this moment after that one? Some have three digits and some six, and as text "…123Z" comes after "…123001Z". */
const after = (a: IsoTime, b: IsoTime): boolean => a.replace("Z", "") > b.replace("Z", "");
/** An address as the CRM keeps it (crm_email), else null. */
function address(raw: unknown): string | null {
  const e = String(raw ?? "").trim().replace(/^mailto:/i, "").toLowerCase(), [box, host = "", more] = e.split("@");
  if (more !== undefined || !box || box.length > 64 || !/^[^\s@"(),:;<>[\]\\]+$/.test(box) || /^\.|\.$|\.\./.test(box)) return null;
  const h = host.replace(/\.+$/, "");
  return h.length >= 3 && h.length <= 253 && /^([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+([a-z][a-z0-9-]{0,61}[a-z0-9]|xn--[a-z0-9-]+)$/.test(h) ? `${box}@${h}` : null;
}
/** One a campaign can go to (mkt_email): in plain characters, because Amazon refuses the rest, and not a made-up one. */
export function cleanAddress(raw: unknown): string | null {
  const e = address(raw);
  // eslint-disable-next-line no-control-regex
  return e && !/[^\x00-\x7f]/.test(e) && !e.endsWith("@placeholder.email") ? e : null;
}
/** Words on one line, as names are kept. */
const line = (t: unknown): string => String(t ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim();
const quote = (t: string): string => `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”`;
/** A column's value as it's kept (mkt_value). Nothing: there's nothing there, or it isn't one. */
export function keptValue(type: FieldType, raw: unknown): string | number | boolean | undefined {
  const t = ["string", "number", "boolean"].includes(typeof raw) ? String(raw).slice(0, 5000).trim() : "";
  if (!t) return undefined;
  if (type === "text") return t.slice(0, 500);
  if (type === "date") return validDay(t.slice(0, 10)) && ["", "T", " "].includes(t.slice(10, 11)) ? t.slice(0, 10) : undefined;
  if (type === "checkbox") return /^(true|yes|y|1|on)$/i.test(t) ? true : /^(false|no|n|0|off)$/i.test(t) ? false : undefined;
  const n = t.replace(/[,\s]/g, "");
  return /^-?\d{1,15}(\.\d+)?$/.test(n) ? Number(Number(n).toFixed(6)) : undefined;
}
const NO_TOTALS: Totals = { people: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, unsure: 0, opened: 0, clicked: 0, unsubscribed: 0, complained: 0, dead: 0, refused: 0, soft: 0, held: 0, opens: 0, clicks: 0 };
const rulesOf = (p: AudiencePick | undefined): Rules[] => (p ? [...p.include, ...p.exclude].flatMap((x) => ("rules" in x ? [x.rules] : [])) : []);
const audiencesOf = (p: AudiencePick | undefined): number[] => (p ? [...p.include, ...p.exclude].flatMap((x) => ("audience" in x ? [x.audience] : [])) : []);
const unfinished = (k: DemoCampaign) => ["draft", "scheduled", "sending", "paused"].includes(k.c.status);
/** Something in 0 to 1 that's always the same for the same thing. */
const luck = (...of: (string | number)[]): number => demoPick(of.join(":"), 100_000) / 100_000;

/** Reads the workspace: who's stopped, who's in, why somebody can't be written to. Shared by the calls and the work. */
function reader(s: Space, st: CampaignsState, now: () => Date) {
  /** what the CRM's list says of an address. (One that's there without a line of its own: since always) */
  const listed = (email: string): Pick<OptOut, "reason" | "at"> | null => (s.unsubscribes.has(email) ? wave3State(s).optOuts.get(email) ?? { reason: "link", at: "9999" } : null);
  /** they've said yes themselves since then, on the page every email links to */
  const back = (k: DemoConsent | undefined, at: IsoTime) => k?.status === "subscribed" && k.how === "page" && after(k.at, at);
  const stopped = (c: DemoContact) => { const u = listed(c.email); return !!u && u.reason !== "bounce" && ![...c.consents.values()].some((k) => back(k, u.at)); };
  const row = (c: DemoContact): ContactRow => ({
    id: c.id, email: c.email, firstName: c.firstName, lastName: c.lastName, attrs: { ...c.attrs }, state: c.movedTo ? "moved" : c.state === "ok" && listed(c.email)?.reason === "bounce" ? "bounced" : c.state,
    brands: Object.fromEntries([...c.consents].map(([b, k]) => [b, k.status])), stopped: stopped(c), noTracking: c.noTracking, lastSentAt: c.lastSentAt, lastOpenAt: c.lastOpenAt, lastClickAt: c.lastClickAt, createdAt: c.createdAt,
  });
  /** What they did with one: here, or at an address they had before, unless it came back from there. */
  const got = (campaign: number, contact: number) => {
    const sends = st.campaigns.get(campaign)?.sends, ids = new Set([contact]);
    for (const id of ids) for (const m of st.moved) if (st.contacts.get(m)?.movedTo === id) ids.add(m);
    const all = [...ids].flatMap((id) => sends?.get(id) ?? []).filter((x) => ["sending", "sent", "unsure"].includes(x.status) && (x.contactId === contact || !x.bouncedAt));
    return all.length ? { opened: all.some((x) => x.openedAt), clicked: all.some((x) => x.clickedAt), gone: all.every((x) => x.status !== "sent" || x.bouncedAt || x.unsubscribedAt) } : undefined;
  };
  /** The rules as one question about a person. Rules that can't be used say so in the database's words: they never quietly mean nobody, or everybody. */
  const fits = (r: Rules): ((c: DemoContact) => boolean) => {
    let q: (c: ContactRow) => boolean;
    try { q = matcher(r, { fields: st.fields, now: now(), here: (id) => st.campaigns.has(id), got }); } catch (e) { throw invalid((e as Error).message); }
    return (c) => q(row(c));
  };
  const one = (p: Picked): ((c: DemoContact) => boolean) => {
    if ("everyone" in p) return () => true;
    if ("rules" in p) return fits(p.rules);
    const a = st.audiences.get(p.audience);
    if (!a) throw missing("One of those audiences isn’t here any more.");
    if (a.kind === "rules") return fits(a.rules!);
    const m = st.members.get(a.id) ?? new Set<number>();
    return (c) => m.has(c.id);
  };
  const any = (ps: Picked[]) => { const fs = ps.map(one); return (c: DemoContact) => fs.some((f) => f(c)); };
  /** Why they can't be written to for a brand; "ok" when they can (mkt_why). `said`: going only by what they've said, not by whether their address works. */
  const why = (c: DemoContact, brand: number | null, said = false): LeftOut | "ok" => {
    if (!said && (c.movedTo || c.state !== "ok")) return c.movedTo ? "moved" : c.state as LeftOut;
    const u = listed(c.email), k = brand === null ? undefined : c.consents.get(brand);
    if (u && !back(k, u.at)) return u.reason === "bounce" ? "bounced" : "unsubscribed";
    return !k ? "never_agreed" : k.status === "subscribed" ? "ok" : "unsubscribed";
  };
  const turn = (c: DemoContact) => { const t = Math.max(Date.parse(c.lastOpenAt ?? "") || 0, Date.parse(c.lastClickAt ?? "") || 0), ago = now().getTime() - t; return !t ? 3 : ago < 30 * DAY ? 0 : ago < 90 * DAY ? 1 : 2; };
  /** Everybody it's for, whose turn it is, and why they can't be written to ("ok": they can). */
  const people = (p: AudiencePick, brand: number | null) => {
    const inside = any(p.include), out = any(p.exclude);
    return [...st.contacts.values()].filter((c) => inside(c) && !out(c)).map((c) => ({ c, turn: turn(c), why: why(c, brand) })).sort((a, b) => a.turn - b.turn || a.c.id - b.c.id);
  };
  const tally = (xs: { why: LeftOut | "ok" }[]) => { const n: Partial<Record<LeftOut | "ok", number>> = {}; for (const x of xs) n[x.why] = (n[x.why] ?? 0) + 1; return n; };
  return { listed, stopped, row, fits, people, tally, why };
}

/* ------------------------------ sending, acted out ------------------------------ */
/** What becomes of one email: most open within a day if they usually do, a few press something, one in ninety comes back. */
function fate(k: DemoCampaign, c: DemoContact, at: number): Act[] {
  const u = (what: string) => luck(k.c.id, c.id, what), seen = Date.parse(c.lastOpenAt ?? "") || 0;
  if (u("dead") < 0.011) return [{ at: at + 6_000 + u("late") * MINUTE, what: "dead" }];
  const keen = !seen ? 0.31 : at - seen < 90 * DAY ? 0.58 : 0.24, w = u("when"), out: Act[] = [];
  if (u("open") < keen) {
    const wait = w < 0.12 ? 15_000 + w * 20 * MINUTE : w < 0.42 ? 3 * MINUTE + (w - 0.12) * 190 * MINUTE : w < 0.82 ? HOUR + (w - 0.42) * 28 * HOUR : 12 * HOUR + (w - 0.82) * 260 * HOUR, t = at + wait;
    if (k.frozen?.opens !== false) { out.push({ at: t, what: "open" }); if (u("again") < 0.35) out.push({ at: t + 2 * HOUR + u("again") * 20 * HOUR, what: "open" }); }
    if (k.links.length && u("click") < 0.16) out.push({ at: t + 9_000 + u("read") * 2 * MINUTE, what: "click", n: 1 + (u("which") < 0.78 ? mainLink(k) : Math.floor(u("else") * k.links.length)) });
    if (u("no") < 0.007) out.push({ at: t + 40_000, what: "no" });
  }
  return out.sort((a, b) => a.at - b.at);
}
function sentTotals(k: DemoCampaign): Totals | null {
  if (!k.sends.size && !k.base) return null;
  const t: Totals = { ...NO_TOTALS, ...k.base?.totals };
  for (const x of k.sends.values()) {
    t.people++; t[x.status]++; t.opens += x.opens; t.clicks += x.clicks;
    if (x.openedAt) t.opened++; if (x.clickedAt) t.clicked++; if (x.unsubscribedAt) t.unsubscribed++; if (x.complainedAt) t.complained++; if (x.bounce) t[x.bounce]++;
  }
  return t;
}
/** Only these tell anybody that it was called spam, so that's reckoned among them (mkt_tells). */
const TELLS = /@(outlook|hotmail|live|msn|yahoo|aol)\.(com|[a-z]{2}|com?\.[a-z]{2})$/;
/** How many it has gone to so far. */
const taken = (k: DemoCampaign): number => { const t = sentTotals(k); return t ? t.sent + t.unsure + t.sending : 0; };
const later = (a: IsoTime | null, b: IsoTime): IsoTime => (a && after(a, b) ? a : b);
/** One thing a person did with one email, as Amazon and the links would tell us (0063, mkt_svc_event, _opened, _clicked and _unsubscribe). */
export function happens(s: Space, st: CampaignsState, k: DemoCampaign, x: DemoSend, a: Act): void {
  const c = st.contacts.get(x.contactId), at = iso(a.at), off = wave3State(s).optOuts, stop = (who: DemoContact, reason: "bounce" | "link") => { s.unsubscribes.add(who.email); off.set(who.email, { email: who.email, at, reason, by: null }); };
  if (c?.noTracking && (a.what === "open" || a.what === "click")) return;      // (they asked not to be counted)
  switch (a.what) {
    case "open": x.opens++; x.openedAt ??= at; if (c) c.lastOpenAt = later(c.lastOpenAt, at); return;
    case "click": {
      const key = `${x.contactId}:${a.n ?? 1}`;
      x.clicks++; x.clickedAt ??= at; k.clicks.set(key, (k.clicks.get(key) ?? 0) + 1); if (c) c.lastClickAt = later(c.lastClickAt, at);
      return;
    }
    case "no":
      x.unsubscribedAt ??= at;
      if (c) sayNo(st, c, st.oneCompany ? null : [k.c.brandId!], "one_click", at, { campaignId: k.c.id });
      return;
    case "complaint":
      if (x.complainedAt) return;
      x.complainedAt = at;
      // "this is spam" is a no to all of it, at every address they've had, and to the CRM's own emails
      if (c) { for (const y of same(st, c)) { if (y.state !== "blocked") y.state = "complained"; stop(y, "link"); } sayNo(st, c, null, "complaint", at, { campaignId: k.c.id }); }
      st.log.push({ at, what: "complained", by: null, contactId: x.contactId, brandId: null, campaignId: k.c.id });
      break;
    default:
      if (x.bouncedAt) return;
      x.bounce = a.what; x.bouncedAt = at; x.error = a.what === "dead" ? "550 5.1.1 The address isn’t there." : "550 5.7.1 Refused by their mail server.";
      if (a.what === "dead" && c) { if (c.state === "ok") c.state = "bounced"; if (!s.unsubscribes.has(c.email)) stop(c, "bounce"); }
  }
  // (only an admin can let it go on, once)
  if (k.c.status !== "sending" || k.c.letGo === 2) return;
  const { why } = trouble(st, k);
  if (why) Object.assign(k.c, { status: "paused", pausedWhy: why });
}
/** Too many come back, or call it spam: what one stops for by itself (mkt_svc_event and server.ts have the same numbers, and words.ts says them). */
function trouble(st: CampaignsState, k: DemoCampaign): { why: "COMPLAINTS" | "REFUSED" | "BOUNCES" | null; spam: number; refused: number; back: number } {
  const t = sentTotals(k) ?? NO_TOTALS, sent = taken(k), back = t.dead + t.refused, again = k.c.letGo > 0, big = k.base?.totals;
  const near = [...k.sends.values()].filter((y) => TELLS.test(st.contacts.get(y.contactId)?.email ?? "")), spam = (big?.complained ?? 0) + near.filter((y) => y.complainedAt).length;
  const among = (big ? big.sent + big.unsure + big.sending : 0) + near.filter((y) => ["sent", "unsure", "sending"].includes(y.status)).length;
  return { spam, refused: t.refused, back, why: spam >= (again ? 10 : 5) && spam > among * (again ? 0.003 : 0.001) ? "COMPLAINTS" : !again && t.refused >= 20 && t.refused > sent * 0.01 ? "REFUSED"
    : back >= (again ? 50 : 20) && back > sent * (again ? 0.05 : 0.02) ? (t.refused > t.dead ? "REFUSED" : "BOUNCES") : null };
}
/** Every address of this person's that we've had: one that changed points at the newer one (mkt_same). */
function same(st: CampaignsState, c: DemoContact): DemoContact[] {
  const ids = new Set([c.id]);
  for (const id of ids) { const to = st.contacts.get(id)?.movedTo; if (to) ids.add(to); for (const m of st.moved) if (st.contacts.get(m)?.movedTo === id) ids.add(m); }
  return [...ids].flatMap((id) => st.contacts.get(id) ?? []);
}
const brandsOf = (them: DemoContact[]): number[] => [...new Set(them.flatMap((x) => [...x.consents.keys()]))];
/** They've said no: to these brands (null: to every one, or with separate companies to each that they're with), whichever of their addresses it came from (mkt_no). Gives back the addresses it changed anything for: nothing does for somebody who had said it already. */
export function sayNo(st: CampaignsState, c: DemoContact, brands: number[] | null, how: DemoConsent["how"], at: IsoTime, o: { sourceId?: number | null; campaignId?: number; by?: Id | null } = {}): Set<DemoContact> {
  const them = same(st, c), changed = new Set<DemoContact>();
  for (const x of them) for (const b of brands ?? (st.oneCompany ? [...st.brands.keys()] : brandsOf(them))) {
    const had = x.consents.get(b);
    if (had?.status === "unsubscribed") continue;
    x.consents.set(b, { status: "unsubscribed", how, agreedAt: had?.agreedAt ?? null, at, sourceId: o.sourceId ?? null });
    // (a file of 20,000 noes is its own record: only what it changed is written down)
    if (had || (how !== "import" && how !== "door")) st.log.push({ at, what: "said no", by: o.by ?? null, contactId: x.id, brandId: b, campaignId: o.campaignId ?? null });
    changed.add(x);
  }
  return changed;
}
/** Their address has changed, says whoever brought them in: every no comes along, with their lists and what's known about them. A yes doesn't, and the old address stops (mkt_moved). */
function move(s: Space, st: CampaignsState, old: DemoContact, to: DemoContact, at: IsoTime): void {
  const them = [...new Set([...same(st, old), ...same(st, to)])], noes = new Map<number, DemoConsent>();
  delete to.movedTo; st.moved.delete(to.id); old.movedTo = to.id; st.moved.add(old.id);
  for (const x of them) for (const [b, k] of x.consents) if (k.status === "unsubscribed" && after(k.at, noes.get(b)?.at ?? "")) noes.set(b, k);
  for (const x of them) for (const [b, k] of noes) { const had = x.consents.get(b); if (!had || (had.status === "subscribed" && !(had.how === "page" && after(had.at, k.at)))) x.consents.set(b, { ...k, agreedAt: had?.agreedAt ?? null }); }
  // (blocked before complained: only one of the two is theirs to undo)
  const worst = them.map((x) => x.state).filter((x) => x === "blocked" || x === "complained").sort()[0];
  if (worst) for (const x of them) x.state = worst;
  const on = firstWord(them.flatMap((x) => (s.unsubscribes.has(x.email) ? [wave3State(s).optOuts.get(x.email)] : []))); if (on.length) list(s, st, { email: to.email, at: on[0]?.at ?? at, reason: on[0]?.reason ?? "link", by: null });
  for (const m of st.members.values()) if (m.delete(old.id)) m.add(to.id);
  Object.assign(to, { firstName: to.firstName || old.firstName, lastName: to.lastName || old.lastName, attrs: { ...old.attrs, ...to.attrs }, noTracking: to.noTracking || old.noTracking });
  if (old.lastOpenAt) to.lastOpenAt = later(to.lastOpenAt, old.lastOpenAt);
  if (old.lastClickAt) to.lastClickAt = later(to.lastClickAt, old.lastClickAt);
  // a campaign that's part way: their turn goes along to the new address, unless that has its own. And whoever has had it at one of theirs doesn't get it at another
  for (const { c, sends } of st.campaigns.values()) if (c.status === "sending" || c.status === "paused") {
    const turn = sends.get(old.id), had = them.some((x) => { const y = sends.get(x.id); return x !== to && !!y && ["sending", "sent", "unsure"].includes(y.status) && !y.bouncedAt; });
    if (turn?.status === "queued") { sends.delete(old.id); if (!sends.has(to.id)) sends.set(to.id, { ...turn, contactId: to.id }); }
    if (had && sends.get(to.id)?.status === "queued") sends.delete(to.id);
  }
  st.log.push({ at, what: "changed address", by: null, contactId: to.id, brandId: null, campaignId: null });
}
/** Gone, with every address they've had, and off the list of people not to email. The log's lines about them stay, and lose who they're about. */
function forget(s: Space, st: CampaignsState, c: DemoContact): void {
  const w = wave3State(s), them = same(st, c), off = (e: string) => s.unsubscribes.has(e) && w.optOuts.get(e)?.reason !== "bounce";
  const no = them.some((x) => x.state === "complained" || x.state === "blocked" || off(x.email) || [...x.consents.values()].some((k) => k.status === "unsubscribed"));
  for (const x of them) {
    if (no) st.noes.add(x.email);
    st.contacts.delete(x.id); st.byEmail.delete(x.email); st.moved.delete(x.id); st.stops.delete(x.email); w.forgotten.add(x.email); w.optOuts.delete(x.email); s.unsubscribes.delete(x.email);
    for (const m of st.members.values()) m.delete(x.id);
    for (const l of st.log) if (l.contactId === x.id) l.contactId = null;
  }
}
/** Whoever is on the CRM's list has said no to campaigns too: to every brand, but for those they've said yes to themselves since. */
function listedToo(st: CampaignsState, c: DemoContact, o: OptOut): void {
  const them = same(st, c), said = (b: number) => them.some((x) => { const k = x.consents.get(b); return k?.status === "subscribed" && k.how === "page" && after(k.at, o.at); });
  sayNo(st, c, (st.oneCompany ? [...st.brands.keys()] : brandsOf(them)).filter((b) => !said(b)), o.reason === "link" ? "page" : o.reason as "reply" | "hand", o.at, { by: o.by });
}
/** Of the times they went on the CRM's list (an address that failed isn't one): their own word first, because the hand's can be undone by an admin, and then the latest. */
const firstWord = (all: (OptOut | undefined)[]): (OptOut | undefined)[] => all.filter((o) => o?.reason !== "bounce").sort((a, b) => Number(a?.reason === "hand") - Number(b?.reason === "hand") || (after(a?.at ?? "9999", b?.at ?? "9999") ? -1 : 1));
/** Somebody goes on the CRM's list. They've said no to campaigns too, when they have another address, or had said yes themselves since they went on it (mkt_listed). */
function list(s: Space, st: CampaignsState, o: OptOut): void {
  const off = wave3State(s).optOuts, had = s.unsubscribes.has(o.email) ? off.get(o.email) ?? { reason: "link", at: "9999" } : undefined, c = st.contacts.get(st.byEmail.get(o.email) ?? 0);
  if (c && (same(st, c).length > 1 || (had && [...c.consents.values()].some((k) => k.status === "subscribed" && k.how === "page" && after(k.at, had.at))))) listedToo(st, c, o);
  if (had && had.reason !== "bounce") return;
  s.unsubscribes.add(o.email); off.set(o.email, o); st.stops.set(o.email, o);
}
/** What the CRM does to people who are here too, as 0063's triggers: whoever it forgets goes from here, whoever goes on its list gets nothing at their other addresses either, and whoever is taken off it keeps their no to campaigns. */
export function follow(s: Space, st: CampaignsState): void {
  const w = wave3State(s), here = (e: string) => st.contacts.get(st.byEmail.get(e) ?? 0);
  for (const e of w.forgotten) { const c = here(e); if (c) forget(s, st, c); }
  for (const [e, o] of st.stops) {
    const c = s.unsubscribes.has(e) ? undefined : here(e);
    if (o.reason === "bounce") { if (c?.state === "bounced") c.state = "ok"; }      // (one that had failed works after all: that was never a no)
    else if (c) listedToo(st, c, o);
  }
  for (const e of s.unsubscribes) {
    const o = w.optOuts.get(e), c = here(e);
    if (c && o && o.reason !== "bounce" && (st.stops.get(e)?.reason ?? "bounce") === "bounce" && same(st, c).length > 1) listedToo(st, c, o);
  }
  st.stops = new Map([...s.unsubscribes].map((e) => [e, w.optOuts.get(e) ?? st.stops.get(e) ?? { email: e, at: "9999", reason: "link", by: null }]));
}
/** What's kept of a campaign as it's scheduled, made by the code that makes the real one's: the email, its links, and who it's for. */
export function freeze(st: CampaignsState, k: DemoCampaign): void {
  const c = k.c, b = st.brands.get(c.brandId!)!;
  // (a rule audience is written out, so that changing it later can't change who this goes to)
  const written = (p: Picked): Picked => { const a = "audience" in p ? st.audiences.get(p.audience) : undefined; return a?.kind === "rules" ? { rules: a.rules!, name: a.name } : p; };
  const { frozen, links } = freezeEmail({ content: c, look: b, fields: st.fields, from: `${b.fromName || b.name} <${b.fromEmail}>`, replyTo: b.replyTo, linkHost: LINKS, opens: b.openTracking, utm: b.addUtm ? { source: "kanbo", medium: "email", campaign: c.name } : null });
  k.frozen = { ...frozen, audience: structuredClone({ include: c.audience.include.map(written), exclude: c.audience.exclude.map(written) }) };
  k.links = links.map((url) => ({ url, offAt: null }));
}
/** The link most people press: the first button's, or else the first there is. */
const mainLink = (k: DemoCampaign): number => { const b = (k.c.design?.blocks ?? []).flatMap((x) => (x.type === "columns" ? [...x.left, ...x.right] : [x])).find((x) => x.type === "button"); return Math.max(0, b?.type === "button" ? k.links.findIndex((l) => l.url.startsWith(b.url)) : 0); };
/** Everybody a campaign is for, written down as it starts: what mkt_svc_prepare does. */
export function startCampaign(s: Space, st: CampaignsState, k: DemoCampaign, now: Date): void {
  const read = reader(s, st, () => now), c = k.c;
  let all: ReturnType<typeof read.people>;
  try { all = read.people(k.frozen?.audience ?? c.audience, c.brandId); } catch { c.status = "paused"; c.pausedWhy = "AUDIENCE"; return; }
  const ok = all.filter((x) => x.why === "ok").slice(0, c.most ?? Infinity);
  c.counts = read.tally(all); c.startedAt = ok.length ? now.toISOString() : null;
  for (const x of ok) k.sends.set(x.c.id, { contactId: x.c.id, turn: x.turn, status: "queued", error: null, bounce: null, opens: 0, clicks: 0, sentAt: null, openedAt: null, clickedAt: null, unsubscribedAt: null, bouncedAt: null, complainedAt: null, next: [] });
  c.pausedWhy = !ok.length ? "NOBODY" : c.expected !== null && ok.length > c.expected * 1.2 + 500 ? "MORE_PEOPLE" : null;
  c.status = c.pausedWhy ? "paused" : "sending";
}
/** The next `most` of them, each looked at once more: whoever has said no since is left out. */
function sendSome(s: Space, st: CampaignsState, k: DemoCampaign, now: Date, most: number): number {
  const read = reader(s, st, () => now), month = monthOf(now), domain = st.brands.get(k.c.brandId ?? 0)?.domainId ?? 0, day = `${domain}:${dayOf(now)}`, at = now.toISOString();
  let n = 0;
  if (k.base?.totals.queued) {                    // the ones the demo has no names for go along with them
    const t = k.base.totals, some = Math.min(t.queued, most * 12);
    t.queued -= some; t.sent += some; t.opened += Math.round(some * 0.11); t.opens += Math.round(some * 0.13); t.dead += Math.round(some * 0.006); bump(st.sent, month, some); bump(st.sent, day, some);
  }
  for (const x of k.sends.values()) {
    if (n >= most) break;
    if (x.status !== "queued") continue;
    if ((st.sent.get(month) ?? 0) >= st.stopsAt) { k.c.status = "paused"; k.c.pausedWhy = "MONTHLY_CAP"; return n; }
    // no room today: the next day, at the hour it began, and two hours before it has to stop at the latest
    if ((st.sent.get(day) ?? 0) >= (st.domains.get(domain)?.perDay ?? 0)) { const t = now.getTime(); k.c.waitUntil = iso(Math.max(Math.min(t + DAY - ((t - (Date.parse(k.c.startedAt ?? "") || 0)) % DAY), Date.parse(k.c.stopAt ?? "") - 2 * HOUR || Infinity), Date.parse(`${dayOf(now)}T00:00:00Z`) + DAY)); return n; }
    const c = st.contacts.get(x.contactId), why = c ? read.why(c, k.c.brandId) : "gone";
    if (why !== "ok") { x.status = "skipped"; x.error = why; continue; }
    x.status = "sent"; x.sentAt = at; c!.lastSentAt = at; x.next = fate(k, c!, now.getTime());
    bump(st.sent, month, 1); bump(st.sent, day, 1); n++;
  }
  return n;
}
/** What the every-minute job does, and what happens to the emails meanwhile. `most`: how many go at once. */
export function workCampaigns(s: Space, now: Date, most = 5_000): void {
  const st = states.get(s);
  if (!st) return;
  const t = now.getTime(), at = now.toISOString();
  st.tickedAt = at; follow(s, st);
  for (const k of st.campaigns.values()) {
    const c = k.c;
    if (c.status === "scheduled" && c.sendAt && Date.parse(c.sendAt) <= t) {
      if (t > Date.parse(c.sendAt) + 2 * HOUR || (c.stopAt && Date.parse(c.stopAt) <= t)) { c.status = "paused"; c.pausedWhy = "LATE"; }
      else if (!halfIn(st, c.brandId).length) startCampaign(s, st, k, now);      // (those who've unsubscribed may be further down that file: it leaves once it's in)
    }
    const left = () => !!k.base?.totals.queued || [...k.sends.values()].some((x) => x.status === "queued");
    if ((c.status === "sending" || c.status === "paused") && c.startedAt && c.stopAt && Date.parse(c.stopAt) <= t && left()) {
      // (not one of them could go: that's for a person to look at, not a campaign that's been sent)
      if (!taken(k)) { if (c.status === "sending") { c.status = "paused"; c.pausedWhy = "LATE"; } continue; }
      for (const x of k.sends.values()) if (x.status === "queued") { x.status = "skipped"; x.error = "too_late"; }
      if (k.base) { k.base.totals.skipped += k.base.totals.queued; k.base.totals.queued = 0; }
    }
    if (c.status === "sending" && (!c.waitUntil || Date.parse(c.waitUntil) <= t) && !halfIn(st).length) { c.waitUntil = null; sendSome(s, st, k, now, most); }
    // what people do with it, up to now
    for (const x of k.sends.values()) while (x.next.length && x.next[0]!.at <= t) happens(s, st, k, x, x.next.shift()!);
    if (!left() && c.startedAt && (c.status === "sending" || (c.status === "paused" && c.stopAt && Date.parse(c.stopAt) <= t))) { c.status = "sent"; c.pausedWhy = null; c.finishedAt = at; }
  }
}


/* ------------------------------ DNS, as Amazon would ask for it ------------------------------ */
export function demoRecords(domain: string, state: (what: DnsRecord["what"], n: number) => DnsRecord["state"]): DnsRecord[] {
  const key = (n: number) => demoId(`${domain}:${n}`).replace(/-/g, "").slice(0, 32);
  return [
    ...[0, 1, 2].map((n): DnsRecord => ({ type: "CNAME", name: `${key(n)}._domainkey.${domain}`, value: `${key(n)}.dkim.amazonses.com`, what: "signature", state: state("signature", n) })),
    { type: "MX", name: `bounce.${domain}`, value: "feedback-smtp.eu-west-2.amazonses.com", priority: 10, what: "bounces", state: state("bounces", 0) },
    { type: "TXT", name: `bounce.${domain}`, value: "v=spf1 include:amazonses.com ~all", what: "bounces", state: state("bounces", 1) },
    { type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", what: "policy", state: state("policy", 0), optional: true },
  ];
}
const allFound = (d: SendingDomain) => d.records.every((r) => r.state === "found" || r.optional);

/* ------------------------------ the calls ------------------------------ */
export interface CampaignsParts {
  here(): { s: Space; db: DemoDb };
  /** what a workspace starts with */ fill(s: Space): ((st: CampaignsState) => void) | undefined;
  /** false: switched off · "write", "send": you're somebody who may only do that · undefined: by your role */ as(): false | Can | undefined;
  needFunctions(words: string): void;
  clock(): Date;
}
export const canCampaign = (s: Space, st: CampaignsState, as?: false | Can): Can | null =>
  as === false || s.me.role === "guest" ? null : as ? as : s.me.role === "owner" || s.me.role === "admin" ? "admin" : st.senders.includes(s.me.id) ? "send" : st.writers.includes(s.me.id) ? "write" : null;

export function demoCampaigns({ here, fill, as, needFunctions, clock }: CampaignsParts): Campaigns {
  const RANK: Record<Can, number> = { write: 1, send: 2, admin: 3 };
  const state = () => { const { s } = here(); return campaignsState(s, fill(s)); };
  /** as mkt_gate: is it on, is it open to them, and may they do this */
  const gate = (need: Can = "write") => {
    const { s, db } = here(), st = state(), can = canCampaign(s, st, as());
    follow(s, st);
    if (!can) throw new CrmError("CRM_FORBIDDEN", as() === false ? CAMPAIGNS_OFF : "Campaigns isn’t open to you in this workspace. Ask an owner or admin.");
    if (RANK[can] < RANK[need]) throw new CrmError("CRM_FORBIDDEN", need === "admin" ? "Only an owner or admin can do that." : "You can write campaigns here, but not send or export. Ask an owner or admin.");
    return { s, db, st, can, me: s.me.id, now: clock(), at: db.stamp(), read: reader(s, st, clock) };
  };
  /** The calls that need the server: it asks mkt_setup who somebody is, so whoever it isn't open to reads what that says. */
  const asked = (need: Can = "write") => { needFunctions(SENDING_NOT_READY); if (!canCampaign(here().s, state(), as())) throw new CrmError("CRM_FORBIDDEN", CAMPAIGNS_OFF); return gate(need); };
  const plain = <T,>(x: T): T => structuredClone(x);
  const words = (t: string | undefined, what: string, most: number): string => { const x = line(t); if (!x) throw new CrmError("CRM_REQUIRED", `Give the ${what} a name.`); if (x.length > most) throw invalid(`Keep the ${what}’s name under ${most} letters.`); return x; };
  const brandOf = (st: CampaignsState, id: number): Brand => { const b = st.brands.get(id); if (!b) throw missing("That brand isn’t here any more."); return b; };
  /** one that hasn't been put away */
  const openBrand = (st: CampaignsState, id: number): Brand => { const b = brandOf(st, id); if (b.archivedAt) throw missing("That brand isn’t here any more."); return b; };
  const note = (st: CampaignsState, what: string, at: IsoTime, by: Id, o: Partial<Pick<DemoLog, "contactId" | "brandId" | "campaignId">> = {}) => { st.log.push({ at, what, by, contactId: null, brandId: null, campaignId: null, ...o }); };
  /** Who a page of people shows (mkt_ask_sql): for one brand, or for any that hasn't been put away. */
  const shown = (st: CampaignsState, read: ReturnType<typeof reader>, show: ContactsShow, brand: number | null): ((c: DemoContact) => boolean) => {
    const open = [...st.brands.values()].filter((b) => !b.archivedAt).map((b) => b.id), said = (c: DemoContact, is: (status: string) => boolean) => open.some((b) => { const k = c.consents.get(b); return !!k && is(k.status); });
    switch (show) {
      case "all": return () => true;
      case "cant_reach": return (c) => !!c.movedTo || c.state !== "ok" || read.listed(c.email)?.reason === "bounce";
      case "can_get": return (c) => (brand ? [brand] : open).some((b) => read.why(c, b) === "ok");
      case "said_no": return (c) => (brand ? read.why(c, brand, true) === "unsubscribed" : read.stopped(c) || said(c, (x) => x === "unsubscribed"));
      case "never_said": return (c) => (brand ? read.why(c, brand, true) === "never_agreed" : !read.stopped(c) && !said(c, () => true));
      default: throw invalid("That can’t be shown.");
    }
  };
  const campaignOf = (st: CampaignsState, id: number): DemoCampaign => { const k = st.campaigns.get(id); if (!k) throw missing("That campaign isn’t here any more."); return k; };
  const contactOf = (st: CampaignsState, id: number): DemoContact => { const c = st.contacts.get(id); if (!c) throw missing("That person isn’t here any more."); return c; };
  /** the people who said no are in: a finished file of them, or an admin's word that there aren't any */
  const noesIn = (st: CampaignsState, b: Brand) => !!b.noneSaidNoAt || [...st.sources.values()].some((x) => x.kind === "file" && !x.offAt && x.rowsDone >= (x.rowsTotal ?? 0) && x.rowsDone > (x.counts.notAnAddressOrTwice ?? 0) && x.means === "said_no" && x.brandId === b.id);
  const brand = (st: CampaignsState, b: Brand): Brand => ({ ...b, noesIn: noesIn(st, b) });
  /** Who it was for as it started, by why, the bigger list's people too. */
  const counted = (k: DemoCampaign): Campaign["counts"] => {
    const n = { ...k.c.counts }, more: Campaign["counts"] = k.base ? { ok: k.base.totals.people, ...k.base.out } : {};
    for (const w of Object.keys(more) as (keyof typeof more)[]) n[w] = (n[w] ?? 0) + more[w]!;
    return n;
  };
  const campaign = (k: DemoCampaign): Campaign => ({ ...k.c, waitUntil: k.c.waitUntil && Date.parse(k.c.waitUntil) > clock().getTime() ? k.c.waitUntil : null, counts: counted(k), totals: sentTotals(k) });
  const rowOf = (k: DemoCampaign): CampaignRow => { const { id, kind, name, brandId, subject, status, sendAt, startedAt, finishedAt, pausedWhy, expected, createdBy, createdAt, updatedAt, audience } = k.c; return { id, kind, name, brandId, subject, status, sendAt, startedAt, finishedAt, pausedWhy, expected, totals: sentTotals(k), createdBy, createdAt, updatedAt, audience }; };
  /** how many are still to go in what's scheduled or part way (for one domain: in what's going out now) */
  const waiting = (st: CampaignsState, domain?: number) => [...st.campaigns.values()].reduce((n, k) => {
    if (domain === undefined ? !["scheduled", "sending", "paused"].includes(k.c.status) : k.c.status !== "sending" || st.brands.get(k.c.brandId ?? 0)?.domainId !== domain) return n;
    return n + (sentTotals(k)?.queued ?? Math.min(k.c.expected ?? 0, k.c.most ?? Infinity));
  }, 0);
  const domainOf = (d: SendingDomain & { perDay?: number }): SendingDomain => { const { perDay: _, ...x } = d; return x; };
  const count = (st: CampaignsState, read: ReturnType<typeof reader>, brandId: number, p: AudiencePick): CountAnswer => {
    const b = brandOf(st, brandId);
    const { ok = 0, ...out } = read.tally(read.people(p, brandId)), now = clock(), perDay = st.domains.get(b.domainId ?? 0)?.perDay ?? 0;
    // (what's left for THIS one: less what others are still going to send)
    return { get: ok, out, leftThisMonth: Math.max(0, st.stopsAt - (st.sent.get(monthOf(now)) ?? 0) - waiting(st)), leftToday: b.domainId ? Math.max(0, perDay - (st.sent.get(`${b.domainId}:${dayOf(now)}`) ?? 0) - waiting(st, b.domainId)) : 0 };
  };
  /** Who or what still needs a field, in words; null when nothing does. */
  const usedBy = (st: CampaignsState, key: string): string | null => {
    const has = (r: Rules | null) => !!r?.items.some((x) => x.field === key), a = oldestId(st.audiences.values()).find((x) => has(x.rules)), tag = new RegExp(`\\{\\{\\s*${key}\\s*(\\||\\}\\})`);
    if (a) return `the audience ${quote(a.name)}`;
    const k = [...st.campaigns.values()].sort((x, y) => x.c.id - y.c.id).find((x) => unfinished(x) && ([...rulesOf(x.c.audience), ...rulesOf(x.frozen?.audience)].some(has)
      || tag.test([x.c.subject, x.c.preview, x.c.html ?? "", JSON.stringify(x.c.design), ...(x.frozen?.slots ?? [])].join("\n"))));
    return k ? `the ${k.c.kind === "template" ? "template" : "campaign"} ${quote(k.c.name)}` : null;
  };
  /** The one way in (mkt_put), for a file, a list typed in, or somebody's no. What the rows mean is the source's. No row lifts a no, brings back somebody forgotten, or empties a cell. */
  const put = (src: Pick<ContactSource, "kind" | "means" | "brandId" | "audienceId" | "basis" | "dated"> & { id: number | null }, rows: ImportRow[], at: IsoTime, by: Id | null): ImportCounts => {
    const { s } = here(), st = state(), w = wave3State(s), now = clock(), how = src.kind === "file" ? "import" as const : src.kind, types = new Map(st.fields.map((f) => [f.key, f.type]));
    if (rows.length > 2000) throw new CrmError("CRM_LIMIT", "Send up to 2,000 rows at a time.");
    const when = (r: ImportRow) => { const t = validDay((r.at ?? "").slice(0, 10)) ? Date.parse(r.at!) : NaN; return Number.isNaN(t) ? (src.dated ? iso(Date.parse(src.dated)) : null) : iso(Math.min(t, now.getTime())); };
    // each address once, as its last row has it, and a no in any of them counts, and every address they had before
    const one = new Map<string, { row: ImportRow; no: boolean; was: string[] }>();
    for (const r of rows) {
      const e = cleanAddress(r.email), was = cleanAddress(r.was), had = e ? one.get(e) : undefined;
      if (e) one.set(e, { row: r, no: src.means === "said_no" || r.no === true || !!had?.no, was: [...new Set([...(had?.was ?? []), ...(was && was !== e ? [was] : [])])] });
    }
    // (whoever is on the CRM's list is on it at their newer address too, and at the one after that)
    const left = new Map([...one].filter(([email]) => !w.forgotten.has(email)));
    for (let more = true; more;) {
      more = false;
      for (const [email, { was }] of left) if (was.some((x) => s.unsubscribes.has(x) || st.noes.has(x))) {
        const on = firstWord(was.filter((x) => s.unsubscribes.has(x) || st.noes.has(x)).map((x) => w.optOuts.get(x))); left.delete(email); more = true;
        if (on.length) list(s, st, { email, at: on[0]?.at ?? at, reason: on[0]?.reason ?? "link", by: null });
      }
    }
    const n: ImportCounts = { added: 0, updated: 0, agreed: 0, saidNo: 0, forgotten: 0, notAnAddressOrTwice: rows.length - one.size }, them: { c: DemoContact; row: ImportRow; no: boolean; was: string[] }[] = [];
    const make = (email: string, x: Partial<DemoContact>) => { const c: DemoContact = { id: nextId(st, "contact"), email, firstName: "", lastName: "", attrs: {}, state: "ok", noTracking: false, lastSentAt: null, lastOpenAt: null, lastClickAt: null, createdAt: at, sourceId: src.id, consents: new Map(), ...x }; st.contacts.set(c.id, c); st.byEmail.set(email, c.id); return c; };
    for (const [email, { row: r, no, was }] of [...one].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let c = st.contacts.get(st.byEmail.get(email) ?? 0);
      const gone = w.forgotten.has(email);
      if (gone && (no || src.means === "never")) st.noes.add(email);
      // somebody forgotten isn't made again: not at that address, nor at the newer one we're given for it
      if (gone || (!c && was.some((x) => w.forgotten.has(x)))) { n.forgotten++; continue; }
      if (!c && src.means === "seen") continue;
      const first = line(r.first).slice(0, 100), last = line(r.last).slice(0, 100), attrs: DemoContact["attrs"] = {};
      for (const [k, v] of Object.entries(r.attrs ?? {})) { const kept = types.has(k) ? keptValue(types.get(k)!, v) : undefined; if (kept !== undefined) attrs[k] = kept; }
      if (c) { n.updated++; if (first) c.firstName = first; if (last) c.lastName = last; Object.assign(c.attrs, attrs); }
      else { n.added++; c = make(email, { firstName: first, lastName: last, attrs }); }
      if (src.means === "seen") { const t = when(r); if (t) c.lastClickAt = later(c.lastClickAt, t); }
      them.push({ c, row: r, no, was });
    }
    them.sort((a, b) => a.c.id - b.c.id);
    // (an address they had before that nobody here has heard of is kept with them: the list of who has unsubscribed may come after, and have them under that one. Not one that was forgotten)
    for (const { c, was } of them) for (const e of was) if (!st.byEmail.has(e) && !w.forgotten.has(e)) st.moved.add(make(e, { movedTo: c.id }).id);
    // (whatever else is wrong with it: a bounce, or a spam report, may be put right one day)
    if (src.means === "never") for (const { c } of them) for (const x of same(st, c)) x.state = "blocked";
    // (an address that changed, once: told every night, it would undo what they've since said themselves)
    for (const { c, was } of them) for (const old of was.flatMap((e) => st.contacts.get(st.byEmail.get(e) ?? 0) ?? []).sort((a, b) => a.id - b.id)) if (old.movedTo !== c.id) move(s, st, old, c, at);
    // the noes first, so that a yes never gets past one
    const noes = them.filter((x) => x.no), changed = new Set(noes.flatMap(({ c }) => [...sayNo(st, c, st.oneCompany || !src.brandId ? null : [src.brandId], how, at, { sourceId: src.id, by })]));
    n.saidNo = noes.filter(({ c }) => changed.has(c)).length;
    if (src.means === "people" && src.basis && src.brandId) for (const { c, row: r, no } of them) {
      if (no || c.movedTo || c.consents.has(src.brandId)) continue;
      // (one company: whoever has said no to one of its brands has said no to a new one too. When they come back to one of them, it's to that one)
      const said = st.oneCompany && [...c.consents.values()].some((k) => k.status === "unsubscribed");
      c.consents.set(src.brandId, { status: said ? "unsubscribed" : "subscribed", how, agreedAt: said ? null : when(r), at, sourceId: src.id });
      if (!said) n.agreed++;
    }
    if (src.audienceId && (src.means === "people" || src.means === "said_no")) for (const { c } of them) st.members.get(src.audienceId)?.add(c.id);
    return n;
  };
  /** What came of the last week's is held against the next one, in the server's words (lately in _shared/campaigns/server.ts). */
  const lately = (st: CampaignsState, now: number, can: Can): Pick<Problem, "level" | "message"> | null => {
    const ended = (k: DemoCampaign) => Date.parse(k.c.finishedAt ?? k.c.stopAt ?? ""), all = [...st.campaigns.values()].filter((k) => k.c.startedAt && k.c.letGo < 2 && (!k.c.finishedAt || ended(k) >= now - 7 * DAY)).map((k) => ({ k, ...trouble(st, k) })).filter((x) => x.why).sort((x, y) => ended(y.k) - ended(x.k)), last = all[0];
    let n = 0; const second = all.find((x) => (n += 1 + x.k.c.letGo) >= 2);
    if (second) { const until = ended(second.k) + 7 * DAY; return { level: "stop", message: `Too many of the last emails from here came back or were reported as spam, so nothing more can go until ${LONG_DAY.format(until).replace(",", "")} at ${AT.format(until)}. If that can’t wait, ask Kanbo to look at it.` }; }
    if (!last) return null;
    const of = num(taken(last.k)), what = last.why === "COMPLAINTS" ? `Too many people reported “${last.k.c.name}” as spam: ${num(last.spam)} so far.` : last.why === "REFUSED" ? `Mail services turned away too many emails of “${last.k.c.name}”: ${num(last.refused)} of ${of}.` : `Too many emails of “${last.k.c.name}” came back: ${num(last.back)} of ${of}.`;
    return can === "admin" ? { level: "warn", message: `${what} Find out ${last.why === "REFUSED" ? "why" : "where those people came from"} first: when it happens twice in a week, nothing more can go.` } : { level: "stop", message: `${what} An owner or admin has to send the next one.` };
  };
  const checked = (k: DemoCampaign): CheckAnswer => {
    const { st, read, now, can } = gate(), c = k.c, b = c.brandId ? st.brands.get(c.brandId) ?? null : null, dom = b?.domainId ? st.domains.get(b.domainId) ?? null : null;
    let got: CountAnswer | null = null; const more: Problem[] = [];
    if (b) try { got = count(st, read, b.id, c.audience); if (c.most !== null) got = { ...got, get: Math.min(got.get, c.most) }; } catch (e) { more.push({ level: "stop", part: "to", message: (e as Error).message }); }
    const own = checkCampaign({ campaign: c, brand: b && brand(st, b), domain: dom && domainOf(dom), fields: st.fields, count: got, now }), problems = [...own, ...(own.some((p) => p.level === "stop" && p.part === "to") ? [] : more)];
    // what only the server knows (lookOver in _shared/campaigns/server.ts), as it says it
    if (c.kind !== "once" || c.status !== "draft") problems.push({ level: "stop", part: "when", message: c.kind !== "once" ? "This is a template. Make a campaign from it, and send that." : "It’s already on its way." });
    const open = halfIn(st, c.brandId).pop();
    if (open) problems.push({ level: "stop", part: "setup", message: `“${open.name}”${FINISH}` });
    const held = lately(st, now.getTime(), can);
    if (held) problems.push({ ...held, part: "to" });
    const twin = b && c.subject.trim() ? [...st.campaigns.values()].map((x) => x.c).filter((x) => x.id !== c.id && x.kind === "once" && x.brandId === c.brandId && x.subject === c.subject && ["scheduled", "sending", "paused", "sent"].includes(x.status) && Date.parse(x.sendAt ?? "") >= now.getTime() - 7 * DAY).sort((x, y) => Date.parse(y.sendAt!) - Date.parse(x.sendAt!))[0] : null;
    if (twin) problems.push({ level: "warn", part: "subject", message: `“${twin.name}”, with the same subject, ${twin.status === "scheduled" ? "goes" : "went"} out on ${LONG_DAY.format(Date.parse(twin.sendAt!)).replace(",", "")}. If this is the same newsletter, people get it twice.` });
    const place = (p: Problem) => (p.level === "stop" ? 0 : 10) + ["from", "to", "subject", "design", "when", "setup"].indexOf(p.part), ready = got && dom?.state === "ready";
    return { problems: problems.sort((x, y) => place(x) - place(y)), count: got, minutes: got ? Math.max(1, Math.ceil(got.get / (14 * 60))) : null, days: !ready ? null : got!.leftToday < got!.get ? 1 + Math.ceil((got!.get - got!.leftToday) / Math.max(1, dom.perDay)) : 1 };
  };

  return {
    async mktSetup() {
      // (off, or not open to them: to somebody who can't use it that's the same)
      if (!canCampaign(here().s, state(), as())) throw new CrmError("CRM_FORBIDDEN", CAMPAIGNS_OFF);
      const { st, now, can } = gate();
      return plain({
        can, oneCompany: st.oneCompany, writers: st.writers, senders: st.senders, brands: oldestId(st.brands.values()).map((b) => brand(st, b)), domains: oldestId(st.domains.values()).map(domainOf), fields: st.fields,
        audiences: oldestId(st.audiences.values()).map((a) => ({ ...a, people: a.kind === "list" ? st.members.get(a.id)?.size ?? 0 : null })), sources: newestId([...newestId(st.sources.values())].sort((x, y) => Number(live(y)) - Number(live(x))).slice(0, 100)).map(({ secret: _, ...x }) => x),
        month: { sent: st.sent.get(monthOf(now)) ?? 0, allowance: st.allowance, stopsAt: st.stopsAt, waiting: waiting(st) }, contacts: st.contacts.size, tickedAt: st.tickedAt, waitUntil: null, waitWhy: null,
      });
    },

    /* ---------- setting it up ---------- */
    async mktSavePeople(p) {
      const { s, st, at, me } = gate("admin"), here_ = (ids: Id[]) => [...new Set(ids)].filter((id) => s.members.some((m) => m.id === id && m.role !== "guest"));
      st.senders = here_(p.senders); st.writers = here_(p.writers); st.oneCompany = p.oneCompany;
      note(st, "changed who may use it", at, me);
    },
    async mktSaveBrand(id, patch) {
      const { st, at, me } = gate("admin"), had = id === null ? null : brandOf(st, id), p = plain(patch);
      if (!had && st.brands.size >= 100) throw new CrmError("CRM_LIMIT", "That’s 100 brands, which is the most.");
      const fresh: Brand = { id: 0, name: "", domainId: null, fromName: "", fromEmail: null, replyTo: null, logoUrl: null, theme: DEFAULT_THEME, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null, addUtm: true, openTracking: true, noneSaidNoAt: null, noesIn: false, archivedAt: null, createdAt: at };
      const b: Brand = { ...(had ?? fresh) }, given = (t: string | null | undefined) => (t ?? "").trim() || null;
      if (p.name !== undefined || !had) b.name = words(p.name, "brand", 100);
      if (p.domainId !== undefined) b.domainId = p.domainId;
      if (p.fromName !== undefined) b.fromName = line(p.fromName);
      if (new TextEncoder().encode(b.fromName).length > 45) throw invalid("Keep the name it’s from under 45 letters: phones cut the rest off.");
      const host = st.domains.get(b.domainId ?? 0)?.domain, wrong = () => invalid(host ? `The address it’s from has to end in @${host}.` : "Choose the domain it’s sent from first.");
      if (b.domainId !== null && !host) throw missing("That domain isn’t here any more.");
      if (p.fromEmail !== undefined) { b.fromEmail = cleanAddress(p.fromEmail); if (given(p.fromEmail) && !b.fromEmail) throw wrong(); }
      if (b.fromEmail && b.fromEmail.split("@")[1] !== host) throw wrong();
      if (p.replyTo !== undefined) { b.replyTo = cleanAddress(p.replyTo); if (given(p.replyTo) && !b.replyTo) throw invalid(`${quote(given(p.replyTo)!)} isn’t an email address.`); }
      // (the demo has nowhere to put a picture, so one it was given is in the address itself)
      if (p.logoUrl !== undefined) { b.logoUrl = given(p.logoUrl); if (b.logoUrl && !/^(https?:\/\/|data:image\/)[^\s"'<>\\]+$/i.test(b.logoUrl)) throw invalid("That logo can’t be used. Upload it again."); }
      if (p.privacyUrl !== undefined) { b.privacyUrl = parseUrl(p.privacyUrl ?? ""); if (given(p.privacyUrl) && !b.privacyUrl) throw invalid(`${quote(given(p.privacyUrl)!)} isn’t a web address.`); }
      if (p.theme) {
        const x = { ...b.theme, ...p.theme };
        if (![x.accent, x.ink, x.back, x.paper].every((c) => /^#[0-9a-f]{6}$/i.test(c)) || ![x.font, x.headingFont].every((f) => FONTS.includes(f)) || !(Number.isInteger(x.corner) && x.corner >= 0 && x.corner < 1000)) throw invalid("One of those colours or fonts can’t be used. Choose it again.");
        b.theme = x;
      }
      for (const [key, most] of [["company", 200], ["companyNo", 50], ["registeredOffice", 500], ["postalAddress", 500]] as const) if (p[key] !== undefined) b[key] = p[key].trim().slice(0, most);
      if (p.addUtm !== undefined) b.addUtm = p.addUtm;
      if (p.openTracking !== undefined) b.openTracking = p.openTracking;
      if (p.noneSaidNo !== undefined) b.noneSaidNoAt = p.noneSaidNo ? b.noneSaidNoAt ?? at : null;
      if (p.archived !== undefined) b.archivedAt = p.archived ? b.archivedAt ?? at : null;
      // what's still to go out from it can't have it pulled from under it
      const busy = had ? [...st.campaigns.values()].find((k) => k.c.brandId === had.id && k.c.kind === "once" && ["scheduled", "sending", "paused"].includes(k.c.status)) : undefined;
      if (busy && had && ((b.archivedAt && !had.archivedAt) || (had.domainId !== null && b.domainId !== had.domainId))) throw invalid(`${quote(busy.c.name)} is still to go out from it. Wait until it has, or stop it first.`);
      if (busy && had?.noneSaidNoAt && !noesIn(st, b)) throw invalid(`${quote(busy.c.name)} is still to go out, and whoever has unsubscribed would get it. Stop it first, or take it back to a draft.`);
      if (!had) b.id = nextId(st, "brand");
      st.brands.set(b.id, b);
      if (p.noneSaidNo !== undefined) note(st, p.noneSaidNo ? "said nobody has said no" : "took back that nobody has said no", at, me, { brandId: b.id });
      return b.id;
    },
    async mktSaveField(f) {
      const { st } = gate(), label = words(f.label, "column", 80), had = st.fields.find((x) => x.key === f.key);
      if (had) { had.label = label; return had.key; }
      if (!["text", "number", "date", "checkbox"].includes(f.type)) throw invalid("Choose what kind of column it is.");
      if (st.fields.length >= 100) throw new CrmError("CRM_LIMIT", "That’s 100 columns, which is the most. Delete one you don’t need first.");
      const base = fold(label).replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 36) || "field";
      let key = f.key || base;
      if (!f.key) for (let n = 2; st.fields.some((x) => x.key === key) || ["email", "first_name", "last_name"].includes(key); n++) key = `${base}_${n}`;
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(key) || ["email", "first_name", "last_name"].includes(key)) throw invalid("That column’s name can’t be used.");
      st.fields.push({ key, label, type: f.type });
      return key;
    },
    async mktDeleteField(key) {
      const { st, at, me } = gate(), f = st.fields.find((x) => x.key === key), used = f && usedBy(st, key);
      if (!f) return;
      if (used) throw invalid(`${quote(f.label)} is used by ${used}. Change that first.`);
      st.fields = st.fields.filter((x) => x !== f);
      for (const c of st.contacts.values()) delete c.attrs[key];
      note(st, "deleted a column", at, me);
    },
    async mktAddDomain(domain) {
      // (as cleanDomain and addDomain in _shared/campaigns/domains.ts, which is the server's)
      const { st, at, me } = asked("admin"), d = domain.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^[^@/]*@/, "").replace(/^www\./, "").replace(/[/?#:].*$/, "").replace(/\.+$/, "");
      if (d.length > 200 || !cleanAddress(`a@${d}`) || d.includes("_") || /^(co|com|org|net|ac|gov|edu|ltd|plc|sch|nhs|police|mod|me|or|ne|go)\.[a-z]{2}$/.test(d)) throw invalid("That isn’t a domain. It looks like news.northwind.example.");
      if (isPublicDomain(d)) throw invalid(`Nobody can send newsletters from ${d}. Use your own website’s domain.`);
      if ([...st.domains.values()].some((x) => x.domain === d)) throw new CrmError("CRM_UNIQUE", `${d} is here already.`);
      if (st.domains.size >= 20) throw new CrmError("CRM_LIMIT", "That’s 20 domains, which is the most. Remove one you don’t use first.");
      note(st, "added a domain", at, me);
      const x = { id: nextId(st, "domain"), domain: d, state: "waiting" as const, records: demoRecords(d, () => "missing"), checkedAt: null, createdAt: at, perDay: 1_000 };
      st.domains.set(x.id, x);
      return plain(domainOf(x));
    },
    /** The first look finds most of them, the next finds the rest. */
    async mktCheckDomain(id) {
      const { st, at } = asked("admin"), d = st.domains.get(id);
      if (!d) throw missing("That domain isn’t here any more.");
      const left = d.records.filter((r) => r.state !== "found");
      for (const r of d.checkedAt ? left : left.slice(0, Math.ceil(left.length / 2))) { r.state = "found"; delete r.found; }
      d.checkedAt = at; if (allFound(d)) d.state = "ready";
      return plain(domainOf(d));
    },
    async mktRemoveDomain(id) {
      const { st, at, me } = asked("admin"), b = [...st.brands.values()].find((x) => x.domainId === id && !x.archivedAt);
      if (!st.domains.has(id)) throw missing("That domain isn’t here any more.");
      if (b) throw invalid(`${b.name} is sent from it. Give it another domain first.`);
      for (const x of st.brands.values()) if (x.domainId === id) { x.domainId = null; x.fromEmail = null; }
      st.domains.delete(id); note(st, "removed a domain", at, me);
    },

    /* ---------- people ---------- */
    async mktContacts(ask) {
      const { st, read } = gate(), q = [...new Set(fold((ask.find ?? "").slice(0, 200).trim()).split(/\s+/).filter(Boolean))].slice(0, 8), limit = Math.min(Math.max(ask.limit ?? 100, 1), 100);
      if (ask.brandId) brandOf(st, ask.brandId);
      const inside = ask.audience ? st.audiences.get(ask.audience) : null, fits = ask.rules ? read.fits(ask.rules) : () => true, members = inside?.kind === "list" ? st.members.get(inside.id) ?? new Set<number>() : null;
      if (ask.audience && !inside) throw missing("That audience isn’t here any more.");
      const ofRules = inside?.kind === "rules" ? read.fits(inside.rules!) : () => true, show = shown(st, read, ask.show ?? "all", ask.brandId ?? null);
      const all = newestId(st.contacts.values()).filter((c) => show(c) && (!members || members.has(c.id)) && ofRules(c) && fits(c) && q.every((w) => fold(`${c.email} ${c.firstName} ${c.lastName}`).includes(w)));
      const from = ask.after ? all.filter((c) => c.id < ask.after!) : all;
      return plain({ rows: from.slice(0, limit).map(read.row), total: ask.after ? null : all.length });
    },
    async mktContact(id) {
      const { st, read } = gate(), c = contactOf(st, id);
      const sends = [...st.campaigns.values()].flatMap((k) => { const x = k.sends.get(id); return x ? [{ k, x }] : []; }).sort((a, b) => b.k.c.id - a.k.c.id).slice(0, 50);
      return plain({
        contact: read.row(c),
        consents: [...c.consents].sort(([a], [b]) => a - b).map(([brandId, k]) => { const src = k.sourceId ? st.sources.get(k.sourceId) : undefined; return { brandId, status: k.status, how: k.how, agreedAt: k.agreedAt, at: k.at, source: src ? { id: src.id, name: src.name, basis: src.basis, told: src.told } : null }; }),
        lists: oldestId(st.audiences.values()).filter((a) => st.members.get(a.id)?.has(id)).map(({ id: i, name }) => ({ id: i, name })),
        campaigns: sends.map(({ k, x }) => ({ id: k.c.id, name: k.c.name, status: x.status, at: x.sentAt, openedAt: x.openedAt, clickedAt: x.clickedAt, unsubscribedAt: x.unsubscribedAt, bouncedAt: x.bouncedAt })),
        log: st.log.filter((l) => l.contactId === id).reverse().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 50).map(({ at, what, by, brandId }) => ({ at, what, by, brandId })),
      });
    },
    async mktSaveContact(id, patch) {
      const { st } = gate(), c = contactOf(st, id), attrs = { ...c.attrs }, takes = { number: "a number", date: "a day, like 2026-03-31", checkbox: "yes or no", text: "words" };
      for (const f of st.fields) {
        const raw = patch.attrs?.[f.key], v = keptValue(f.type, raw);
        if (raw === undefined) continue;
        if (v === undefined && String(raw ?? "").trim()) throw invalid(`${quote(f.label)} takes ${takes[f.type]}.`);
        if (v === undefined) delete attrs[f.key]; else attrs[f.key] = v;
      }
      c.attrs = attrs;
      if (patch.firstName !== undefined) c.firstName = line(patch.firstName).slice(0, 100);
      if (patch.lastName !== undefined) c.lastName = line(patch.lastName).slice(0, 100);
      if (patch.noTracking !== undefined) c.noTracking = patch.noTracking;
    },
    async mktSayNo(emails, brandId) {
      // (what isn't an address is left out, and the number that comes back says so)
      const { s, st, at, me } = gate(), good = [...new Set(emails.map(brandId === null ? address : cleanAddress))].filter(Boolean) as string[];
      if (emails.length > 1000) throw new CrmError("CRM_LIMIT", "Add up to 1,000 addresses at a time.");
      if (brandId !== null) brandOf(st, brandId);
      if (brandId === null) for (const email of good) list(s, st, { email, at, reason: "hand", by: me });
      put({ id: null, kind: "hand", means: "said_no", brandId, audienceId: null, basis: null, dated: null }, good.map((email) => ({ email })), at, me);
      return good.length;
    },
    async mktPreferencesLink(id) {
      const { st } = asked(); contactOf(st, id);
      return choicesUrl(typeof location === "undefined" ? "https://app.example" : location.origin, await linkToken("demo", 0, id));
    },
    async mktForget(id) {
      const { s, st, at, me } = gate("admin"), c = contactOf(st, id), theirs = new Set(same(st, c).map((x) => x.email)), people = [...s.objects.values()].find((o) => o.slug === "people"), mail = [...s.attributes.values()].filter((a) => a.objectId === people?.id && a.type === "email");
      const known = [...s.records.values()].find((r) => r.objectId === people?.id && mail.some((a) => [r.values[a.id] ?? []].flat().some((v) => theirs.has(String(v).toLowerCase()))));
      if (known) throw new CrmError("CRM_RULE", `They’re in the CRM too${known.name.trim() ? `, as ${quote(known.name)}` : ""}. Forget them there, and they’re forgotten here as well.`);
      forget(s, st, c);
      note(st, "forgot somebody", at, me);
    },
    async mktExportContacts(what, after) {
      const { st, read, at, me } = gate("send");
      if (what !== "all" && what !== "said_no") throw invalid("That can’t be downloaded.");
      const show = shown(st, read, what, null), all = newestId(st.contacts.values()).filter((c) => show(c) && !(what === "all" && c.movedTo) && (after === null || c.id < after));
      if (after === null) note(st, "downloaded people", at, me);
      return plain(all.slice(0, 5000).map(read.row));
    },

    /* ---------- bringing people in ---------- */
    async mktNewSource(x) {
      const { st, at, me, now } = gate(), name = words(x.name, x.kind === "file" ? "file" : "list", 200), told = (x.told ?? "").trim();
      if (x.brandId) openBrand(st, x.brandId); else if (x.means === "people" || x.means === "said_no") throw invalid("Choose the brand they’re for.");
      if (x.audienceId && st.audiences.get(x.audienceId)?.kind !== "list") throw missing("That list isn’t here any more.");
      if (x.dated && !(validDay(x.dated) && x.dated <= dayOf(new Date(now.getTime() + 14 * HOUR)))) throw invalid("Choose a day that has been.");
      if (told.length > 2000) throw invalid("Keep what they were told under 2,000 letters.");
      if (x.kind === "file" && !(Number.isInteger(x.rowsTotal) && x.rowsTotal! > 0 && x.rowsTotal! < 10_000_000)) throw invalid("There’s nobody in that file.");
      const id = nextId(st, "source");
      st.sources.set(id, { id, kind: x.kind, means: x.means, brandId: x.brandId, audienceId: x.audienceId ?? null, name, basis: x.means === "people" ? x.basis : null, told, dated: x.dated, rowsTotal: x.kind === "file" ? x.rowsTotal : null, rowsDone: 0, counts: {}, offAt: null, lastAt: null, createdBy: me, createdAt: at });
      return id;
    },
    async mktImport(sourceId, from, rows) {
      const { st, at, me } = gate(), src = st.sources.get(sourceId);
      if (!src || src.kind === "door" || src.offAt) throw missing("That import isn’t here any more.");
      if (src.kind === "file" && from !== src.rowsDone) return { goOnFrom: src.rowsDone };
      const n = put(src, rows, at, me);
      src.rowsDone += rows.length; src.lastAt = at;
      for (const k of Object.keys(n) as (keyof ImportCounts)[]) src.counts[k] = (src.counts[k] ?? 0) + n[k];
      return n;
    },
    async mktUndoSource(sourceId) {
      const src = state().sources.get(sourceId), mine = src?.kind === "file" && src.rowsDone < (src.rowsTotal ?? 0) && src.createdBy === here().s.me.id, { st, at, me } = gate(mine ? "write" : "admin");
      if (!src || src.offAt) throw missing("That import isn’t here any more.");
      src.offAt = at;
      let n = 0;
      for (const c of st.contacts.values()) for (const [b, k] of c.consents) if (k.sourceId === sourceId && k.status === "subscribed") { c.consents.delete(b); n++; }
      note(st, "took back an import", at, me, { brandId: src.brandId });
      return n;
    },
    async mktNewDoor(d) {
      const { st, at, me } = gate("admin"), name = words(d.name, "system", 200), told = (d.told ?? "").trim(), secret = `kmk_${newId().replace(/-/g, "")}${newId().replace(/-/g, "").slice(0, 8)}`;
      openBrand(st, d.brandId);
      if (!["consent", "soft_opt_in", "company"].includes(d.basis)) throw invalid("Say why these people may be written to.");
      if (told.length > 2000) throw invalid("Keep what they were told under 2,000 letters.");
      const id = nextId(st, "source");
      note(st, "let a system in", at, me, { brandId: d.brandId });
      st.sources.set(id, { id, kind: "door", means: "people", brandId: d.brandId, audienceId: null, name, basis: d.basis, told, dated: null, rowsTotal: null, rowsDone: 0, counts: {}, offAt: null, lastAt: null, createdBy: me, createdAt: at, secret });
      return { id, secret };
    },
    async mktCloseDoor(sourceId) {
      const { st, at, me } = gate("admin"), src = st.sources.get(sourceId);
      if (src?.kind !== "door") throw missing("That isn’t here any more.");
      src.offAt ??= at;
      note(st, "shut a system out", at, me);
    },

    /* ---------- audiences ---------- */
    async mktSaveAudience(a) {
      const { st, at, read } = gate(), had = a.id === undefined ? undefined : st.audiences.get(a.id);
      if (a.id !== undefined && !had) throw missing("That audience isn’t here any more.");
      if (!had && st.audiences.size >= 500) throw new CrmError("CRM_LIMIT", "That’s 500 audiences, which is the most. Delete one you don’t need first.");
      const name = words(a.name, "audience", 200), kind = had?.kind ?? a.kind;
      if (kind !== "list" && kind !== "rules") throw invalid("Choose a list, or rules.");
      if (kind === "rules") { if (!a.rules?.items?.length) throw invalid("Add at least one rule."); read.fits(a.rules); }
      const id = had?.id ?? nextId(st, "audience");
      st.audiences.set(id, { id, name, kind, rules: kind === "rules" ? { join: a.rules!.join, items: a.rules!.items.map(({ field, op, value }) => (value === undefined || value === null ? { field, op } : { field, op, value })) } : null, people: null, createdAt: had?.createdAt ?? at, updatedAt: at });
      if (kind === "list" && !st.members.has(id)) st.members.set(id, new Set());
      return id;
    },
    async mktDeleteAudience(id) {
      const { st, at, me } = gate(), a = st.audiences.get(id), k = [...st.campaigns.values()].sort((x, y) => x.c.id - y.c.id).find((x) => unfinished(x) && [...audiencesOf(x.c.audience), ...audiencesOf(x.frozen?.audience)].includes(id));
      if (!a) return;
      if (k) throw invalid(`${quote(a.name)} is used by the campaign ${quote(k.c.name)}. Change that first.`);
      st.audiences.delete(id); st.members.delete(id);
      note(st, "deleted an audience", at, me);
    },
    async mktChangeList(id, { add = [], addEmails = [], remove = [] }) {
      const { st, at } = gate(), a = st.audiences.get(id), m = st.members.get(id);
      if (add.length + addEmails.length + remove.length > 10_000) throw new CrmError("CRM_LIMIT", "Change up to 10,000 people at a time.");
      if (!a || a.kind !== "list" || !m) throw missing("That list isn’t here any more.");
      const unknown = addEmails.filter((e) => e.trim() && !st.byEmail.has(cleanAddress(e) ?? "")), before = m.size;
      // (an old address of somebody's: the one they have now goes in)
      for (const c of [...add, ...addEmails.flatMap((e) => st.byEmail.get(cleanAddress(e) ?? "") ?? [])]) { let x = st.contacts.get(c); while (x?.movedTo) x = st.contacts.get(x.movedTo); if (x) m.add(x.id); }
      const added = m.size - before;
      let removed = 0;
      for (const c of remove) if (m.delete(c)) removed++;
      if (added || removed) a.updatedAt = at;
      return { added, removed, unknown };
    },
    async mktCount(brandId, audience) { const { st, read } = gate(); return count(st, read, brandId, audience); },

    /* ---------- campaigns ---------- */
    async mktCampaigns(ask = {}) {
      const { st } = gate(), kind = ask.kind ?? "once";
      return plain([...st.campaigns.values()].filter((k) => k.c.kind === kind && (!ask.before || k.c.id < ask.before)).sort((a, b) => b.c.id - a.c.id).slice(0, 50).map(rowOf));
    },
    async mktCampaign(id) { const { st } = gate(); return plain(campaign(campaignOf(st, id))); },
    async mktSaveCampaign(id, patch, basedOn) {
      const { st, at, me, read } = gate(), { kind = "once", ...given } = patch, k = id === null ? null : campaignOf(st, id);
      const allowed = ["name", "brandId", "subject", "preview", "design", "html", "audience", "most"], set = plain(Object.fromEntries(Object.entries(given).filter(([x, v]) => v !== undefined && allowed.includes(x)))) as Partial<Campaign>;
      if (k && k.c.status !== "draft") throw invalid("It’s already on its way, so it can’t be changed.");
      if (k && basedOn !== null && basedOn !== k.c.updatedAt) throw new CrmError("CRM_CONFLICT", "Somebody else has changed this since you opened it.");
      if (!k && kind !== "once" && kind !== "template") throw invalid("That kind of campaign can’t be made here.");
      if (set.name !== undefined || !k) set.name = words(set.name, "campaign", 200);
      if (set.brandId) brandOf(st, set.brandId);
      for (const x of ["subject", "preview"] as const) if ((set[x] ?? "").length > 300) throw invalid(`Keep the ${x} under 300 letters.`);
      if (set.design && set.html === undefined) set.html = null;                  // one or the other
      if (set.html) set.design = null;
      if ((set.html ?? "").length > 1_000_000) throw invalid("That email is too big to keep. Take something out of it.");
      if (set.audience) { set.audience = { include: set.audience.include ?? [], exclude: set.audience.exclude ?? [] }; read.people(set.audience, null); }       // (a rule that isn't finished is said now, and not on the day)
      if (set.most !== undefined && set.most !== null && !(Number.isInteger(set.most) && set.most > 0 && set.most < 1e9)) throw invalid("“At most” has to be a whole number of people.");
      if (!k) {
        const n = nextId(st, "campaign");
        st.campaigns.set(n, { c: { ...blankCampaign(n, me, at), ...set, kind }, frozen: null, links: [], sends: new Map(), clicks: new Map(), base: null });
        return { id: n, updatedAt: at };
      }
      Object.assign(k.c, set, { updatedAt: at });
      return { id: k.c.id, updatedAt: at };
    },
    async mktCopyCampaign(id, kind) {
      const { st, at, me } = gate(), from = campaignOf(st, id).c, open = st.brands.get(from.brandId ?? 0);
      if (kind !== "once" && kind !== "template") throw invalid("That kind of campaign can’t be made here.");
      const n = nextId(st, "campaign");
      st.campaigns.set(n, { c: { ...blankCampaign(n, me, at), kind, name: (kind === "template" ? from.name : `${from.name} (copy)`).slice(0, 200), brandId: open && !open.archivedAt ? open.id : null, subject: from.subject, preview: from.preview, design: plain(from.design), html: from.html, audience: kind === "template" ? { include: [], exclude: [] } : plain(from.audience), most: kind === "template" ? null : from.most }, frozen: null, links: [], sends: new Map(), clicks: new Map(), base: null });
      return n;
    },
    async mktDeleteCampaign(id) {
      const { st } = gate(), k = campaignOf(st, id);
      if (k.c.status !== "draft") throw invalid("Only a draft or a template can be deleted. What was sent stays, with its report.");
      st.campaigns.delete(id);
    },
    async mktStop(id, act) {
      const { st, can, at, now, me } = gate("send"), k = campaignOf(st, id), c = k.c, why = c.pausedWhy, had = !!k.base || [...k.sends.values()].some((x) => ["sending", "sent", "unsure"].includes(x.status)), over = !!c.stopAt && Date.parse(c.stopAt) <= now.getTime();
      let what: string;
      if (act === "draft") {
        if ((c.status !== "scheduled" && c.status !== "paused") || had) throw invalid(c.status === "draft" ? "It’s a draft already." : c.status === "sent" || c.status === "cancelled" ? "It’s over, so it can’t go back to a draft. Make a copy of it." : "It has started, so it can’t go back to a draft. Pause it, or stop it for good.");
        Object.assign(c, { status: "draft", sendAt: null, stopAt: null, expected: null, pausedWhy: null, waitUntil: null, letGo: 0, startedAt: null, counts: {}, scheduledBy: null }); Object.assign(k, { frozen: null, links: [], sends: new Map(), clicks: new Map() });
        what = "took it back to a draft";
      } else if (act === "pause") {
        if (c.status !== "sending" && c.status !== "scheduled") throw invalid("It isn’t being sent.");
        c.status = "paused"; c.pausedWhy = null;
        what = "paused it";
      } else if (act === "go") {
        // who may carry on after which stop is words.ts's pausedWords
        if (c.status !== "paused") throw invalid("It isn’t paused.");
        const bad = !!why && ["BOUNCES", "REFUSED", "COMPLAINTS"].includes(why);
        if ((why && KANBOS.includes(why)) || (bad && c.letGo > 0)) throw new CrmError("CRM_FORBIDDEN", c.letGo > 0 ? "It has stopped for this twice, so only Kanbo can let it go on." : "Only Kanbo can let this one go on.");
        if (why && !["LATE", "AUDIENCE", "NOBODY", "MORE_PEOPLE", "MONTHLY_CAP"].includes(why) && can !== "admin") throw new CrmError("CRM_FORBIDDEN", "Only an owner or admin can carry on after it stopped by itself.");
        if (why === "MONTHLY_CAP" && st.stopsAt - (st.sent.get(monthOf(now)) ?? 0) <= 0) throw new CrmError("CRM_LIMIT", "This month’s emails are still used up. Ask Kanbo to raise the limit, or carry on when the next month begins.");
        if ((why === "DOMAIN" || why === "MAIL_FROM_DOMAIN_NOT_VERIFIED") && st.domains.get(st.brands.get(c.brandId ?? 0)?.domainId ?? 0)?.state !== "ready") throw invalid("Its sending domain isn’t working yet. Check it in Settings first.");
        if (over) throw invalid(`It was only to go out until a time that has passed. ${had ? "Make a copy for whoever hasn’t had it." : "Take it back to a draft, or make a copy, and choose again."}`);
        const half = halfIn(st, k.sends.size || k.base ? undefined : c.brandId)[0];      // (who gets it is written down? Then only a list of people who mustn't be written to is in its way)
        if (half) throw invalid(quote(half.name) + FINISH);
        if (!k.sends.size && !k.base) Object.assign(c, { status: "scheduled", sendAt: c.sendAt && Date.parse(c.sendAt) > now.getTime() ? c.sendAt : at, startedAt: null, counts: {} });
        else Object.assign(c, { status: "sending", startedAt: had ? c.startedAt : at, expected: why === "MORE_PEOPLE" ? k.sends.size : c.expected, letGo: bad ? 1 : c.letGo });
        c.pausedWhy = null;
        what = "carried on";
      } else if (act === "cancel") {
        if (!["scheduled", "sending", "paused"].includes(c.status)) throw invalid("There’s nothing left to stop.");
        for (const x of k.sends.values()) if (x.status === "queued") { x.status = "skipped"; x.error = "cancelled"; }
        if (k.base) { k.base.totals.skipped += k.base.totals.queued; k.base.totals.queued = 0; }
        c.status = "cancelled"; c.pausedWhy = null; c.finishedAt = at;
        what = "stopped it for good";
      } else throw invalid("That can’t be done with a campaign.");
      c.updatedAt = at;
      note(st, what, at, me, { campaignId: c.id, brandId: c.brandId });
      return c.status;
    },
    async mktCheck(id) { const { st } = asked(); return plain(checked(campaignOf(st, id))); },
    async mktSchedule({ id, basedOn, sendAt, stopAt, expected }) {
      const { st, me, at, now } = asked("send"), k = campaignOf(st, id), c = k.c;
      if (c.status !== "draft" || c.kind !== "once") throw invalid("It’s already on its way.");
      if (c.updatedAt !== basedOn) throw new CrmError("CRM_CONFLICT", "Somebody changed it while you were looking. Check it again.");
      const { problems, days, count: got } = checked(k), bad = problems.find((p) => p.level === "stop"), go = sendAt === null ? now.getTime() + 2 * MINUTE : Date.parse(sendAt), end = stopAt === null ? go + Math.max(1, days ?? 1) * DAY : Date.parse(stopAt);
      if (!(Number.isInteger(expected) && expected > 0)) throw invalid("Count who gets it first.");
      if (bad) throw invalid(bad.message);
      // (many more than they were shown: it would only stop by itself on the day)
      if (got!.get > expected * 1.2 + 500) throw new CrmError("CRM_CONFLICT", `It’s ${howMany(got!.get)} now, and you were shown ${num(expected)}. Look at who it’s for again.`);
      if (!(go >= now.getTime() + 110_000)) throw invalid("Pick a time that’s still to come.");
      if (go > now.getTime() + 366 * DAY) throw invalid("Pick a day within a year from now.");
      if (!(end > go)) throw invalid("When it has to stop comes before it starts. Pick a later time for that.");
      freeze(st, k);
      Object.assign(c, { status: "scheduled", sendAt: iso(go), stopAt: iso(end), expected, scheduledBy: me, updatedAt: at });
      note(st, "scheduled", at, me, { brandId: c.brandId, campaignId: id });
      return { sendAt: c.sendAt! };
    },
    async mktTest(id, to, as = null) {
      const { s, st, at, me, now, read } = asked(), c = campaignOf(st, id).c, b = c.brandId ? brandOf(st, c.brandId) : null, day = dayOf(now), given = [...new Set(to.map((x) => x.trim().slice(0, 320)).filter(Boolean))];
      if (!given.length) throw invalid("Say who gets the test.");
      if (given.length > 10) throw new CrmError("CRM_LIMIT", "Send a test to up to ten addresses.");
      if (!b?.fromEmail || b.archivedAt) throw invalid("Choose who it’s from first.");
      if (st.domains.get(b.domainId ?? 0)?.state !== "ready") throw invalid("Its domain isn’t ready yet. Finish that in Settings first.");
      if (as !== null) contactOf(st, as);
      const sent: string[] = [], refused = given.filter((x) => !cleanAddress(x)).map((x) => ({ to: x, why: "That isn’t an email address." }));
      for (const e of new Set(given.map(cleanAddress))) {
        if (!e) continue;
        const u = read.listed(e), them = st.contacts.get(st.byEmail.get(e) ?? 0), state = them && read.row(them).state, said = [...them?.consents.values() ?? []].some((k) => k.status === "unsubscribed");
        // (whoever makes these has often pressed Unsubscribe in one, to see that it works)
        const left = (them?.consents.get(b.id)?.status ?? (st.oneCompany && said ? "unsubscribed" : null)) === "unsubscribed" && !s.members.some((m) => m.role !== "guest" && m.email?.toLowerCase() === e);
        const why = (u && u.reason !== "bounce") || state === "complained" || state === "blocked" ? "They’ve unsubscribed from every email." : u || state === "bounced" ? "An earlier email to this address came back, so nothing is sent to it." : left ? "They’ve unsubscribed." : null;
        if (why) refused.push({ to: e, why }); else sent.push(e);
      }
      if (!sent.length) return { sent, refused };
      if (st.tests.day !== day) st.tests = { day, n: 0 };
      if ((st.sent.get(monthOf(now)) ?? 0) + sent.length > st.stopsAt) throw new CrmError("CRM_LIMIT", "This month’s emails are used up, and tests are counted too. Ask Kanbo to raise the limit.");
      if (st.tests.n + sent.length > 100) throw new CrmError("CRM_LIMIT", "That’s a hundred test emails today. Try again tomorrow.");
      st.tests.n += sent.length; bump(st.sent, monthOf(now), sent.length); note(st, "sent a test", at, me, { brandId: c.brandId, campaignId: id });
      return { sent, refused };
    },
    async mktPump() { const { s } = here(); state(); if (canCampaign(s, state(), as())) workCampaigns(s, clock(), 25); },
    async mktReport(id) {
      const { st, now } = gate(), k = campaignOf(st, id), start = Date.parse(k.c.startedAt ?? "") || 0, totals = sentTotals(k) ?? { ...NO_TOTALS };
      const n = start ? Math.max(1, Math.min(48, Math.ceil((now.getTime() - start) / HOUR))) : 0, hours = Array.from({ length: n }, (_, h) => ({ at: iso(start + h * HOUR), opened: k.base?.hours[h]?.opened ?? 0, clicked: k.base?.hours[h]?.clicked ?? 0 }));
      const at = (t: IsoTime | null, what: "opened" | "clicked") => { const h = t ? Math.floor((Date.parse(t) - start) / HOUR) : -1; if (hours[h]) hours[h]![what]++; };
      const { ok: _, ...before } = counted(k), out: Report["out"] = before, missed = k.base?.totals.skipped ?? 0;
      if (missed) out.unsubscribed = (out.unsubscribed ?? 0) + missed;                                     // (the bigger list's who weren't sent it after all: they'd said no by then)
      for (const x of k.sends.values()) { at(x.openedAt, "opened"); at(x.clickedAt, "clicked"); if (x.status === "skipped") { const w = (x.error ?? "gone") as keyof Report["out"]; out[w] = (out[w] ?? 0) + 1; } }
      const links = k.links.map((l, i) => { const mine = [...k.clicks].filter(([key]) => key.endsWith(`:${i + 1}`)); return { n: i + 1, url: l.url, people: (k.base?.links[i]?.people ?? 0) + mine.length, clicks: (k.base?.links[i]?.clicks ?? 0) + mine.reduce((a, [, t]) => a + t, 0), offAt: l.offAt }; });
      return plain({ campaign: campaign(k), totals, hours, links, out });
    },
    async mktReportPeople(id, what, after, limit = 100) {
      const { st, at, me } = gate(limit > 100 ? "send" : "write"), k = campaignOf(st, id), rows: ReportPerson[] = [];
      if (!REPORTED.includes(what)) throw invalid("That can’t be shown.");
      if (limit > 100 && after === null) note(st, "downloaded a report", at, me, { campaignId: id });
      for (const x of [...k.sends.values()].sort((a, b) => a.contactId - b.contactId)) {
        const h = did(k, x, what);
        if (!h || (after !== null && x.contactId <= after)) continue;
        const c = st.contacts.get(x.contactId);
        rows.push({ contactId: x.contactId, email: c?.email ?? null, firstName: c?.firstName ?? "", lastName: c?.lastName ?? "", ...h });
        if (rows.length >= Math.min(Math.max(limit, 1), 5000)) break;
      }
      return plain(rows);
    },
    /** kept in the page itself, since there's nowhere to put it */
    async mktUploadPicture(file, _name) {
      gate();
      const { mime } = await pictureKind(file);
      return new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^;,]*/, `data:${mime}`)); r.onerror = () => bad(new CrmError("UNKNOWN", "That picture couldn’t be read. Try choosing it again.")); r.readAsDataURL(file); });
    },
  };
}
/** Did this person do that with it? When, and what there is to say about it. */
function did(k: DemoCampaign, x: DemoSend, what: ReportWhat): Pick<ReportPerson, "at" | "detail"> | null {
  const quiet = x.status === "sent" && !x.bouncedAt && !x.unsubscribedAt, yes = (when: boolean, at: IsoTime | null, detail: string | null = null) => (when ? { at, detail } : null);
  switch (what) {
    case "sent": return yes(x.status === "sent", x.sentAt);
    case "opened": return yes(!!x.openedAt, x.openedAt);
    case "not_opened": return yes(quiet && !x.openedAt, x.sentAt);
    case "clicked": return yes(!!x.clickedAt, x.clickedAt, [...k.clicks.keys()].filter((c) => c.startsWith(`${x.contactId}:`)).map((c) => k.links[Number(c.split(":")[1]) - 1]?.url).filter(Boolean).join(" ") || null);
    case "not_clicked": return yes(quiet && !x.clickedAt, x.sentAt);
    case "bounced": return yes(!!x.bouncedAt, x.bouncedAt, x.error);
    case "unsubscribed": return yes(!!x.unsubscribedAt, x.unsubscribedAt);
    case "complained": return yes(!!x.complainedAt, x.complainedAt);
    default: return yes(x.status === what, x.sentAt, x.error);
  }
}
export function blankCampaign(id: number, by: Id | null, at: IsoTime): DemoCampaign["c"] {
  return { id, kind: "once", name: "", brandId: null, subject: "", preview: "", design: null, html: null, status: "draft", sendAt: null, startedAt: null, finishedAt: null, pausedWhy: null, expected: null, createdBy: by, createdAt: at, updatedAt: at, audience: { include: [], exclude: [] }, most: null, stopAt: null, waitUntil: null, letGo: 0, counts: {}, scheduledBy: null };
}
