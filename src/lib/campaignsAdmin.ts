/* ============================================================
   KANBO — Campaigns, from Kanbo's own side (/admin › Campaigns): which
   workspaces have it and how much they may send, whether what's behind
   it is set up, and the few things only Kanbo may do. The database and
   the `campaigns` function check is_admin() again at every call.
   Until 0063 or the function is there each answers "off", never an error.
   Demo: invented, and what's changed lasts until the page is reloaded.
   ============================================================ */
import type { AdminState, AdminStatus, AdminWorkspace } from "../../supabase/functions/_shared/campaigns/types";
import { WORKSPACES } from "../data/data";
import { notYet as closedToNew } from "./newPeople";
import { notYet } from "./rolloutApi";
import { errText } from "./rowUtils";
import { supabase } from "./supabase";

const offline = (): boolean => typeof navigator !== "undefined" && navigator.onLine === false;
const LOST = "Kanbo couldn’t be reached. Check your connection, then try again.";

/** What the database said, in its own words when it wrote some for people (crm_fail: "CRM_INVALID Say where…"). */
function said(e: unknown, otherwise: string): Error {
  const text = errText(e), own = /^CRM_[A-Z_]+ ([\s\S]+)$/.exec(text);
  return new Error(closedToNew(e) ?? (own ? own[1]! : offline() || /failed to fetch|load failed|networkerror/i.test(text) ? LOST : otherwise));
}
async function rpc<T>(name: string, args: object | undefined, otherwise: string): Promise<T> {
  let got: { data: unknown; error: unknown };
  try { got = await supabase!.rpc(name, args); } catch (e) { throw said(e, otherwise); }
  if (got.error) throw notYet(got.error) ? Object.assign(new Error("Campaigns’ database update isn’t in yet."), { off: true }) : said(got.error, otherwise);
  return got.data as T;
}

/* ------------------------------ the database ------------------------------ */
/** Every workspace, those with Campaigns on first, and when the every-minute job last ran. */
export async function campaignsState(): Promise<AdminState | "off"> {
  if (!supabase) return structuredClone(demo().state);
  try { return await rpc<AdminState>("mkt_admin_state", undefined, "That couldn’t be read. Try again in a moment."); }
  catch (e) { if ((e as { off?: true }).off) return "off"; throw e; }
}
export async function setCampaigns(workspaceId: string, to: { enabled: boolean; allowance: number; stopsAt: number }): Promise<void> {
  if (!supabase) return demo().set(workspaceId, to);
  await rpc("mkt_admin_set", { p_ws: workspaceId, p_enabled: to.enabled, p_allowance: to.allowance, p_hard_cap: to.stopsAt }, "It wasn’t saved. Try again.");
}
/** A campaign that stopped by itself goes on, and isn't stopped for bounces or spam reports again. */
export async function letItGoOn(campaignId: number): Promise<void> {
  if (!supabase) return demo().go(campaignId);
  await rpc("mkt_admin_go", { p_campaign: campaignId }, "It didn’t go on. Try again.");
}
/** How many a domain may always send in a day, however new it is. */
export async function setDomainFloor(domainId: number, floor: number): Promise<void> {
  if (!supabase) return demo().floor(domainId, floor);
  await rpc("mkt_admin_domain", { p_domain: domainId, p_floor: floor }, "It wasn’t saved. Try again.");
}
/** A domain whose workspace has closed, once it's been deleted at Amazon: from then on somebody else can set it up. */
export async function letGoOfDomain(domainId: number): Promise<void> {
  if (!supabase) return demo().letGo(domainId);
  await rpc("mkt_admin_domain", { p_domain: domainId, p_floor: null }, "It’s still on the list. Try again.");
}

/* ------------------------------ the function ------------------------------ */
const PING_MS = 10_000, TRY_MS = 170_000;
/** A plain GET first: one that isn't deployed fails a signed-in request as cross-origin (crm/data/remoteFunction.ts). */
async function deployed(): Promise<boolean> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(), PING_MS);
  try {
    const r = await fetch(`${(import.meta.env.VITE_SUPABASE_URL as string | undefined) || ""}/functions/v1/campaigns?action=ping`, { signal: late.signal });
    if (r.ok) return true;
    if (r.status === 404) return false;
  } catch { if (!late.signal.aborted && !offline()) return false; } finally { clearTimeout(timer); }
  throw new Error(offline() ? LOST : "The part that sends isn’t answering. Try again in a minute.");
}
async function ask(action: "status" | "try"): Promise<AdminStatus | "off"> {
  if (!(await deployed())) return "off";
  // (a try sends to Amazon's test address and waits to hear back)
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("No answer came back in three minutes. Press “Check again” to see where it is.")), TRY_MS); });
  try {
    const { data, error } = await Promise.race([supabase!.functions.invoke("campaigns", { body: { action } }), late]);
    if (!error) return (data as { result: AdminStatus }).result;
    const res = (error as { context?: unknown }).context, out = res instanceof Response ? await res.json().catch(() => null) as { message?: string } | null : null;
    throw new Error(out?.message || (res instanceof Response ? "That didn’t work. Try again in a moment." : LOST));
  } finally { clearTimeout(timer); }
}
/** Is everything set up? One line for each thing, with what to do about it. */
export async function campaignsStatus(): Promise<AdminStatus | "off"> { return supabase ? ask("status") : { ...DEMO_STATUS, lines: DEMO_STATUS.lines.map((l) => ({ ...l })) }; }
/** The same, after really sending a few to Amazon's test addresses and waiting for what comes back. */
export async function tryCampaigns(): Promise<AdminStatus | "off"> {
  if (supabase) return ask("try");
  await new Promise((r) => setTimeout(r, 900));
  return { ...DEMO_STATUS, lines: DEMO_STATUS.lines.map((l) => ({ ...l, ok: true, detail: l.ok === null ? "The test bounce came back in 4 seconds." : l.detail })) };
}

/* ------------------------------ words and sums ------------------------------ */
/** "50,000" as a number; null when it isn't a whole one. */
export function amount(text: string): number | null { const t = text.replace(/[,\s\u00a0]/g, ""); return /^\d{1,9}$/.test(t) ? Number(t) : null; }
/** Where the month could stop, for so many included: a fifth more, in thousands. */
export const stopFor = (allowance: number): number => Math.ceil(allowance * 1.2 / 1000) * 1000;

/** Why nobody's being sent to just now, and what to do (the codes are send.ts's). */
export function waitWords(why: string | null): string {
  switch ((why ?? "").split(" ")[0]) {
    case "ACCOUNT_SUSPENDED": return "Amazon has suspended sending from our account. Open the Amazon SES console, read what they’ve written under “Reputation metrics”, and answer them there.";
    case "ACCOUNT_SENDING_PAUSED": return "Sending is paused in our Amazon account. Open the Amazon SES console and switch it on under “Account dashboard”.";
    case "CONFIGURATION_SET_SENDING_PAUSED": return "The configuration set is paused at Amazon. Open the Amazon SES console, then “Configuration sets”, and switch it on.";
    case "ACCOUNT_DAILY_QUOTA_EXCEEDED": return "Today’s limit at Amazon is used up. The rest go as it comes free. To raise it, ask for a larger “Sending quota” under Service Quotas at Amazon.";
    case "SANDBOX": return "Amazon hasn’t approved us yet, so it only lets us write to test addresses. Ask for production access in the Amazon SES console.";
    case "NO_ANSWER": return "Amazon isn’t answering. It goes on by itself as soon as it does.";
    case "ACCOUNT_THROTTLED": case "TRANSIENT_FAILURE": return "Amazon asked us to slow down. It goes on by itself.";
    default: return why ? `Amazon refused our key, or something about our account there. If the key was changed, put the new one in Supabase’s secrets. The word for it: ${why}.` : "It goes on by itself.";
  }
}

/* ------------------------------ demo ------------------------------ */
const DEMO_STATUS: AdminStatus = {
  eventsUrl: "https://kanbo.example/functions/v1/campaign-events/sns/demo0000000000000000000000000000",
  lines: [
    { ok: true, what: "Amazon’s key works", detail: "London, pay as you go." },
    { ok: true, what: "Amazon lets us write to everybody", detail: "100,000 a day, 28 a second. 13,600 sent in the last 24 hours." },
    { ok: true, what: "What Kanbo needs at Amazon is there", detail: "“kanbo-campaigns”, with bounces, spam reports and refusals switched on." },
    { ok: true, what: "The address for links answers", detail: "links.kanbo.example" },
    { ok: null, what: "Amazon tells us what bounces", detail: "Not tried yet. Press “Try everything”." },
  ],
  canva: { ok: true, what: "People can connect their Canva", detail: "Canva knows our keys. Until it has approved Kanbo, it may only let people from our own Canva team in." },
};
interface Demo { state: AdminState; set(ws: string, to: { enabled: boolean; allowance: number; stopsAt: number }): void; go(id: number): void; floor(id: number, floor: number): void; letGo(id: number): void }
let made: Demo | null = null;
/** tests: the demo as it was at first */
export const resetDemoCampaigns = (): void => { made = null; };
function demo(): Demo {
  if (made) return made;
  const now = Date.now(), at = (ago: number) => new Date(now - ago).toISOString();
  const off = (w: { id?: string | null; name: string }): AdminWorkspace => ({ workspaceId: w.id!, name: w.name, enabled: false, allowance: 0, stopsAt: 0, sentThisMonth: 0, contacts: 0, domains: [], paused: [] });
  const all = WORKSPACES.filter((w) => w.id).map(off), first = all.find((w) => w.workspaceId === "ws-foundrise") ?? all[0];
  if (first) Object.assign(first, {
    enabled: true, allowance: 50_000, stopsAt: 60_000, sentThisMonth: 13_600, contacts: 12_418,
    domains: [
      { id: 1, domain: "news.northwind-studio.example", state: "ready", sentToday: 1_240, limitToday: 20_000, floor: 1_000, left: false },
      { id: 2, domain: "hello.northwind-clay.example", state: "waiting", sentToday: 0, limitToday: 1_000, floor: 1_000, left: false },
    ],
    paused: [{ id: 5, name: "We’ve missed you", why: "BOUNCES", people: 2_140, sent: 640, letGo: 1 }],
  } satisfies Partial<AdminWorkspace>);
  const closed: AdminWorkspace = { ...off({ id: null, name: "Closed" }), domains: [{ id: 3, domain: "news.old-boathouse.example", state: "ready", sentToday: 0, limitToday: 1_000, floor: 1_000, left: true }] };
  const state: AdminState = { workspaces: [...all.sort((a, b) => Number(b.enabled) - Number(a.enabled)), closed], tickedAt: at(25_000), lastEventAt: at(47 * 60_000), waitUntil: null, waitWhy: null };
  return made = {
    state,
    set(ws, to) { const w = state.workspaces.find((x) => x.workspaceId === ws); if (w) Object.assign(w, to); state.workspaces.sort((a, b) => Number(b.enabled) - Number(a.enabled)); },
    go(id) { for (const w of state.workspaces) w.paused = w.paused.filter((p) => p.id !== id); },
    floor(id, floor) { for (const w of state.workspaces) for (const d of w.domains) if (d.id === id) Object.assign(d, { floor, limitToday: Math.max(floor, d.limitToday) }); },
    letGo(id) { for (const w of state.workspaces) if (!w.workspaceId) w.domains = w.domains.filter((d) => d.id !== id); },
  };
}
