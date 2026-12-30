// ============================================================
// KANBO CRM — Campaigns: what every step on the server is given: the
// database, the clock, the network and the settings. The function's
// index.ts makes the real ones; tests pass pretend ones. Nothing here
// reads the environment itself.
// ============================================================
import { rationed as rationedCrm, WORK, type Deps as CrmDeps } from "../crm/server.ts";
import type { Sb } from "../crm/serverDb.ts";
import { renderEmail, sendEmail, type Layout } from "../email.ts";
import { hit, KEY_PREFIX } from "../limits.ts";
import type { CanvaEnv } from "./canva.ts";
import { sesApi, type Mailer, type SesEnv } from "./ses.ts";
import type { Uuid } from "./types.ts";

export interface CampaignEnv {
  /** where the app is: "https://www.kanbo.co.uk" */ appUrl: string;
  /** null: no key yet, so nothing is sent */ ses: SesEnv | null;
  /** where links in emails go, without https://. Null: nothing real can be sent */ linkHost: string | null;
  /** Kanbo's own email, as its reminders use it */ mail: { key: string; from: string };
  /** who hears that Amazon has stopped us, besides Kanbo's admins */ adminEmails: string;
  /** the `campaign-events` function's own address */ eventsUrl: string;
  /** null: Canva doesn't know Kanbo yet, so nobody can connect theirs. Everything else works without it */ canva: CanvaEnv | null;
}
export type DnsType = "CNAME" | "MX" | "TXT";
export interface CampaignDeps {
  /** the service role's connection */ admin: Sb;
  now(): Date;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  /** carry on after the answer has gone */ background(work: Promise<unknown>): void;
  /** codes and numbers only: never an address, a name or a key */ warn(what: string, detail?: string): void;
  /** what the world's DNS says there: [] for nothing, null when it can't be told. An MX as "10 host" */ dns(name: string, type: DnsType): Promise<string[] | null>;
  env: CampaignEnv;
  /** tests say what time it is; live, the database knows */ clock?(): string;
  spent?(): boolean;
  spend?(units: number): void;
}
/** The time, for a function of ours that takes it. */
export const when = (d: Pick<CampaignDeps, "clock">): { p_now?: string } => (d.clock ? { p_now: d.clock() } : {});
/** The same, with a limit on its work: see crm/server.ts. Deadlines made with its by() pass when it's used up. */
export function rationed(d: CampaignDeps, most = WORK): CampaignDeps {
  const r = rationedCrm({ ...d, net: {} } as unknown as CrmDeps, most);
  return { ...d, admin: r.admin, fetch: r.fetch, spent: r.spent, spend: r.spend, dns: (name, type) => { r.spend?.(3); return d.dns(name, type); } };
}
const mailers = new WeakMap<CampaignDeps, Mailer>();
/** The one place that says who carries the emails. Null while there's no key. The same one for the whole of a request, because it keeps to their pace. */
export function mailer(d: CampaignDeps): Mailer | null {
  if (!d.env.ses) return null;
  let m = mailers.get(d);
  if (!m) mailers.set(d, m = sesApi(d.env.ses, d.fetch, { now: d.now, sleep: d.sleep }));
  return m;
}

/** Kanbo's own email, to a few people of ours. False when it couldn't go: nothing hangs on it. */
export async function kanboEmail(d: CampaignDeps, to: string[], subject: string, l: Layout): Promise<boolean> {
  if (!to.length || !d.env.mail.key) return false;
  // (sendEmail puts what the answer says in the log, and that can have somebody's address in it)
  const quiet = (async (...a: Parameters<typeof fetch>) => { const r = await d.fetch(...a); if (r.ok) return r; await r.body?.cancel().catch(() => {}); return new Response(null, { status: r.status }); }) as typeof fetch;
  let ok = true;
  for (const one of to) ok = (await sendEmail({ resendKey: d.env.mail.key, from: d.env.mail.from }, { to: one, subject, ...renderEmail(l) }, quiet)).ok && ok;      // each their own, so nobody sees the others
  return ok;
}

// ---------- what a person is told, and what the log is ----------
export type Code = "CRM_FORBIDDEN" | "CRM_NOT_FOUND" | "CRM_INVALID" | "CRM_REQUIRED" | "CRM_UNIQUE" | "CRM_RULE" | "CRM_READONLY" | "CRM_LIMIT" | "CRM_CONFLICT" | "NOT_READY" | "UNAUTHORIZED" | "UNAVAILABLE" | "UNKNOWN";
export class Fail extends Error {
  /** the database's own code, "no answer" when it gave none: for the log, and for whether to ask again */ why?: string;
  constructor(readonly code: Code, message: string) { super(message); this.name = "CampaignFail"; }
}
export const invalid = (m: string): Fail => new Fail("CRM_INVALID", m);
export const forbidden = (m = "You can’t do that here. Ask an owner or admin."): Fail => new Fail("CRM_FORBIDDEN", m);
export const notFound = (m = "That isn’t here any more."): Fail => new Fail("CRM_NOT_FOUND", m);
export const unavailable = (m: string): Fail => new Fail("UNAVAILABLE", m);
export const NO_AMAZON = "Kanbo can’t send campaigns yet: its sending service isn’t connected.";
/** For the log: codes only, never anyone's words. */
export const nameOf = (e: unknown): string => (e instanceof Fail ? (e.why ? `${e.code}, ${e.why}` : e.code) : e instanceof Error ? e.name : "?");

type DbError = { code?: string; message?: string } | null | undefined;
const STATUS: Record<Code, number> = { CRM_FORBIDDEN: 403, CRM_NOT_FOUND: 404, CRM_INVALID: 400, CRM_REQUIRED: 400, CRM_UNIQUE: 409, CRM_RULE: 400, CRM_READONLY: 400, CRM_LIMIT: 429, CRM_CONFLICT: 409, NOT_READY: 503, UNAUTHORIZED: 401, UNAVAILABLE: 503, UNKNOWN: 500 };
const PLAIN: Partial<Record<Code, string>> = { CRM_FORBIDDEN: "You can’t do that here. Ask an owner or admin.", CRM_NOT_FOUND: "That isn’t here any more.", CRM_INVALID: "One of those values doesn’t fit.", CRM_REQUIRED: "Something’s missing.", CRM_UNIQUE: "That’s here already.", CRM_RULE: "That can’t be done.", CRM_READONLY: "That can’t be changed.", CRM_LIMIT: "That’s over the limit.", CRM_CONFLICT: "Somebody else has changed this since you opened it." };
/** A database error → Fail. Its own sentence is kept when it wrote one for people. */
export function dbFail(e: DbError): Fail {
  const said = /^(CRM_[A-Z_]+)\s*:?\s*([\s\S]*)$/.exec(String(e?.message ?? ""));
  if (said && said[1] in PLAIN) return new Fail(said[1] as Code, /\s/.test(said[2].trim()) ? said[2].trim() : PLAIN[said[1] as Code]!);
  if (e?.code === "42P01" || e?.code === "42883" || e?.code === "PGRST202" || e?.code === "PGRST205") return new Fail("NOT_READY", "Campaigns isn’t set up yet. Run Kanbo’s database update 0063 first.");
  if (e?.code === "42501") return forbidden();
  const fail = new Fail("UNKNOWN", "Something went wrong on Kanbo’s side. Try again in a moment.");
  fail.why = /^\w{1,30}$/.test(e?.code ?? "") ? e!.code! : "no answer";
  return fail;
}
type Said<T> = { data: T | null; error: DbError };
/** Ask the database; throws Fail. */
export async function ask<T>(q: PromiseLike<Said<T>>): Promise<T | null> {
  const { data, error } = await q;
  if (error) throw dbFail(error);
  return data;
}
/** The same, again and again for a quarter of a minute while no answer comes: only for what may be asked twice. */
export async function askAgain<T>(d: Pick<CampaignDeps, "sleep">, q: () => PromiseLike<Said<T>>): Promise<T | null> {
  for (let i = 0; ; i++) {
    try { return await ask(q()); } catch (e) {
      if (i >= 5 || !(e instanceof Fail) || !/^(no answer|08\w{3}|40\w{3}|53\w{3}|57\w{3}|55P03|PGRST00[0-3])$/.test(e.why ?? "")) throw e;
      await d.sleep(500 * 2 ** i);
    }
  }
}
/** What's answered when something went wrong. `surprise`: nobody meant it to, so it's worth a line in the log. */
export function problem(e: unknown): { status: number; body: { error: Code; message: string }; surprise: boolean } {
  if (e instanceof Fail) return { status: STATUS[e.code], body: { error: e.code, message: e.message }, surprise: e.code === "UNKNOWN" };
  return { status: 500, body: { error: "UNKNOWN", message: "Something went wrong on Kanbo’s side. Try again in a moment." }, surprise: true };
}

// ---------- so often, and so much ----------
/** How often something may be done in so many seconds, and what's said past that. */
export interface Often { most: number; seconds: number; words(minutes: string): string }
/** One more of `what` ("change:<workspace>"); throws when that's one too many. */
export async function atMost(d: Pick<CampaignDeps, "admin" | "now">, what: string, { most, seconds, words }: Often): Promise<void> {
  const go = await hit(d.admin, `${KEY_PREFIX}mkt-${what}`, { max: most, windowSec: seconds, now: d.now().getTime() }), n = Math.ceil(go.retryAfter / 60);
  if (!go.allowed) throw new Fail("CRM_LIMIT", words(n === 1 ? "a minute" : `${n} minutes`));
}
/** The body as text; null when it's too big, whatever its header says. */
export async function text(from: { headers: Headers; body: ReadableStream<Uint8Array> | null }, most: number): Promise<string | null> {
  if (Number(from.headers.get("content-length") ?? 0) > most) return null;
  const reader = from.body?.getReader(), read = new TextDecoder();
  if (!reader) return "";
  let all = "", n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return all + read.decode();
    if ((n += value.byteLength) > most) { await reader.cancel().catch(() => {}); return null; }
    all += read.decode(value, { stream: true });
  }
}

// ---------- the worker's one row ----------
export interface Worker { token: string | null; lease_until: string | null; wait_until: string | null; wait_why: string | null; ticked_at: string | null; last_event_at: string | null; told_at: string | null; amazon: unknown; link_key: string; events_key: string }
export async function worker(d: Pick<CampaignDeps, "admin">): Promise<Worker> {
  const w = await ask<Worker>(d.admin.from("mkt_worker").select("token, lease_until, wait_until, wait_why, ticked_at, last_event_at, told_at, amazon, link_key, events_key").eq("id", 1).maybeSingle());
  if (!w?.link_key) throw new Fail("NOT_READY", "Campaigns isn’t set up yet. Run Kanbo’s database update 0063 first.");
  return w;
}
/** A line in the workspace's own log: who did what. Never why something didn't work. */
export async function noted(d: Pick<CampaignDeps, "admin" | "warn">, ws: Uuid, by: Uuid, what: string, about: { contact_id?: number; campaign_id?: number; detail?: Record<string, string | number> }): Promise<void> {
  try { await ask(d.admin.from("mkt_log").insert({ workspace_id: ws, by, what, ...about })); } catch (e) { d.warn("campaigns: a line for the log", nameOf(e)); }
}
export const isUuid = (v: unknown): v is Uuid => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
/** ours are whole numbers from 1; people's go past what an integer holds */
export const isNumber = (v: unknown, most = 2_147_483_647): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= most;
