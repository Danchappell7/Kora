// ============================================================
// KANBO CRM server — what every handler is given: the database, the clock,
// the network and the settings. index.ts makes the real ones; tests pass
// fakes. Nothing here reads the environment itself.
// ============================================================
import { closedFor } from "../door.ts";
import { countAiCall, dayIn } from "../limits.ts";
import { AiError, type AiPorts } from "./ai.ts";
import type { SafeNet } from "./net.ts";
import { CrmFail, forbidden, levelOf, loadModel, writer, type Model, type Sb, type Writer } from "./serverDb.ts";
import type { CrmObject, CrmRecord, Id, Level, Member } from "./types.ts";

export interface Env {
  /** where the app is: "https://www.kanbo.co.uk" */
  appUrl: string;
  /** where this function is: "https://….supabase.co/functions/v1/crm" */
  functionUrl: string;
  google: { clientId: string; clientSecret: string };
  microsoft: { clientId: string; clientSecret: string };
  /** Kanbo's own email, as its reminders use it. Without it, \"Email the team\" says it isn't set up. */
  mail?: { key: string; from: string };
  ai: { key: string; model: string; dailyLimit: number };
  /** signs unsubscribe links and webhook addresses */
  signingKey: string;
  /** what the every-minute job has to show at the door */
  cronSecret?: string;
}
export interface Deps {
  /** the service role's connection: Kanbo's own work */
  admin: Sb;
  now(): Date;
  fetch: typeof fetch;
  net: SafeNet;
  env: Env;
  /** wait a moment (tests don't) */
  sleep(ms: number): Promise<void>;
  /** carry on after the answer has gone */
  background(work: Promise<unknown>): void;
  warn(what: string, detail?: string): void;
  /** has this request done as much as one may? See rationed(). */
  spent?(): boolean;
  /** count work that isn't in what it asks of others */
  spend?(units: number): void;
  /** the CRM is the paid part: work on everybody's is only looked for among the teams whose CRM is open (0069, tick()) */
  openOnly?: boolean;
}

// ---------- teams whose CRM is closed ----------
/** 0069 may not be in yet: then every team has the CRM. Any other trouble is trouble: nothing is done for a team that may be closed. */
async function askPlan<T>(d: Pick<Deps, "admin">, fn: string, args: Record<string, unknown>, before: T): Promise<T> {
  const { data, error } = await d.admin.rpc(fn, args) as { data: T | null; error: { code?: string } | null };
  if (error && ["PGRST202", "42883"].includes(error.code ?? "")) return before;
  if (error || data === null) throw new CrmFail("UNAVAILABLE", "The CRM can't be reached just now. Try again in a moment.");
  return data;
}
export const isOpen = (d: Pick<Deps, "admin">, ws: Id): Promise<boolean> => askPlan(d, "crm_is_open", { p_ws: ws }, true);
/** Where everybody's due rows of this table are looked for: in the table, or where 0069 shows only the open teams'. */
export const openFrom = (d: Pick<Deps, "admin">, table: string): Promise<string> => askPlan(d, "paid_crm_from", { p_table: table }, table);
/** (the phone app says this too, so nothing in it about paying) */
export const NOT_ON = "The CRM isn't switched on for this workspace.";
/** Everybody's rows of a table, but never a closed team's: theirs wait where they are, as they are, and however many there are, nobody waits
 *  behind them. (Only to find what's due: 0069 keeps a place for the tables asked about like this, with the columns that takes.) */
export const everybodys = (d: Pick<Deps, "admin" | "openOnly">, table: "crm_outbox" | "crm_enrollments" | "crm_events" | "crm_workflow_runs" | "crm_workflows" | "crm_mailboxes" | "crm_mailbox_state" | "crm_records") =>
  d.admin.from(d.openOnly ? `paid_${table}` : table);
/** What's due in one workspace, or in all of them. */
export const within = (d: Pick<Deps, "admin" | "openOnly">, ws: Id | null, table: Parameters<typeof everybodys>[1], columns: string): ReturnType<Sb["from"]> =>
  ws ? d.admin.from(table).select(columns).eq("workspace_id", ws) : everybodys(d, table).select(columns);

// ---------- how much one request takes on ----------
/** Supabase stops a function after about 2 seconds of work (waiting doesn't count), and whatever it was in the middle of
 *  dies with it. The work is mostly questions to the database and to other services, so those are what's counted: 1,000
 *  is well under half of it on a slow day. What's over is left for the next request. */
export const WORK = 1_000;
/** what an answer from the outside costs beside one from the database, and how many rows of an answer cost as much again */
const OUTSIDE = 3, ROWS = 100;
/** The same, with a limit on its work: once `most` is used up, every deadline made with by() has passed, so each loop
 *  stops where it would have for want of time. One inside another counts towards both. */
export function rationed(d: Deps, most = WORK): Deps {
  let used = 0;
  // (what goes through the connections below is counted by whatever they're made of too, so each is told only its own)
  const here = (n: number) => { used += n; }, spend = (n: number) => { here(n); d.spend?.(n); };
  const watch = <Q extends object>(q: Q): Q => new Proxy(q, {
    get(t, k) {
      const v = Reflect.get(t, k, t);
      if (typeof v !== "function") return v;
      if (k === "then") return (ok: unknown, no: unknown) => (t as unknown as PromiseLike<{ data?: unknown }>).then((r) => { here(1 + (Array.isArray(r?.data) ? Math.floor(r.data.length / ROWS) : 0)); return r; }).then(ok as never, no as never);
      return (...a: unknown[]) => { const out = v.apply(t, a); return out && typeof out === "object" ? watch(out) : out; };
    },
  });
  const stored = <B extends object>(b: B): B => new Proxy(b, { get: (t, k) => { const v = Reflect.get(t, k, t); return typeof v === "function" ? (...a: unknown[]) => { here(OUTSIDE); return v.apply(t, a); } : v; } });
  const admin: Sb = { from: (table) => watch(d.admin.from(table)), rpc: (fn, args) => watch(d.admin.rpc(fn, args)), ...(d.admin.storage ? { storage: { from: (bucket: string) => stored(d.admin.storage!.from(bucket)) } } : {}) };
  return {
    ...d, admin, spend, spent: () => used >= most || !!d.spent?.(),
    fetch: ((...a: Parameters<typeof fetch>) => { here(OUTSIDE); return d.fetch(...a); }) as typeof fetch,
    net: { ...d.net, fetch: ((...a: Parameters<typeof fetch>) => { here(OUTSIDE); return d.net.fetch(...a); }) as typeof fetch },
  };
}
/** A moment that's also past as soon as the work allowed is done. */
class Until extends Date {
  constructor(at: number, private over: () => boolean) { super(at); }
  override getTime(): number { return this.over() ? 0 : super.getTime(); }
  override valueOf(): number { return this.getTime(); }
}
/** So many milliseconds from now, or when this request has done its share. */
export const by = (d: Pick<Deps, "now" | "spent">, ms: number): Date => { const at = d.now().getTime() + ms; return d.spent ? new Until(at, () => !!d.spent!()) : new Date(at); };
/** Who's asking, in which workspace, with their own connection (the database checks everything it reads). `tz`: the time zone their browser is in,
 *  when it said, so that "today" is the day it is where they are. */
export interface Caller { userId: Id; member: Member; db: Sb; model: Model; tz?: string }

export const model = (d: Deps, ws: Id): Promise<Model> => loadModel(d.admin, ws);
/** Write as the person who asked: the database checks their access. */
export const asCaller = (c: Caller): Writer => writer(c.db, c.model.workspaceId, null);
/** Write as Kanbo, for someone (or nobody): `depth` counts the workflows that led here, and `run` is the run of the last of them. */
export const asKanbo = (d: Deps, ws: Id, actor: Id | null, depth = 0, run?: Id): Writer => writer(d.admin, ws, { actor, depth, run });
/** The depth at which nothing that's written sets off a workflow (crm_emit, 0062: five deep, and no run that led there). For what happened while a
 *  team's CRM was closed, and is only found once it's open again. */
export const QUIET = 5;
/** Was this before the team's CRM was last opened again? Never, for one that has always been open. (No date: it may have been) */
export const beforeOpening = (model: Pick<Model, "settings">, at: string | null | undefined): boolean => !!model.settings.reopenedAt && !(Date.parse(at ?? "") >= Date.parse(model.settings.reopenedAt));

export const levelOn = (c: Caller, objectId: Id): Level => levelOf(c.model, c.userId, c.model.objects.find((o) => o.id === objectId)?.access);
export function mustRead(c: Caller, r: Pick<CrmRecord, "objectId"> | null | undefined): asserts r is CrmRecord {
  if (!r) throw new CrmFail("CRM_NOT_FOUND", "That record isn't here any more.");
  if (levelOn(c, r.objectId) < 1) throw new CrmFail("CRM_NOT_FOUND", "That record isn't here any more.");
}
export function mustWrite(c: Caller, objectId: Id): CrmObject {
  const o = c.model.objects.find((x) => x.id === objectId);
  if (!o || levelOn(c, objectId) < 1) throw new CrmFail("CRM_NOT_FOUND", "That record isn't here any more.");
  if (levelOn(c, objectId) < 2) throw forbidden(`You can see ${o.plural} but not change them.`);
  return o;
}

/** Supabase ends a request that hasn't answered after 150 seconds. */
export const ANSWER_MS = 140_000;
/** Claude, on this person's daily allowance (shared with the rest of Kanbo). `ms`: how long there is from now, all calls together. */
export function aiFor(d: Deps, userId: Id, ms = ANSWER_MS): AiPorts {
  const until = d.now().getTime() + ms;
  return {
    msLeft: () => until - d.now().getTime(),
    fetch: d.fetch, key: d.env.ai.key, model: d.env.ai.model,
    async spend() {
      // (somebody who came by themselves, until they're approved: 0068)
      const closed = await closedFor(d.admin, userId, "ai");
      if (closed) throw new AiError("closed", "", closed);
      return (await countAiCall(d.admin, userId, dayIn("Europe/London", d.now()), d.env.ai.dailyLimit)).allowed;
    },
  };
}

// ---------- signing ----------
const enc = new TextEncoder();
export const base64Url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64UrlText = (s: string): string => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
/** HMAC-SHA256 under a key made for one purpose, so a signature for one thing is no use for another. */
export async function sign(key: string, purpose: string, text: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", enc.encode(`kanbo-crm:${purpose}:${key}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
export async function sha256Hex(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The link that stops automatic email from this workspace to this address. It never runs out. */
export async function unsubscribeToken(d: Pick<Deps, "env">, ws: Id, email: string): Promise<string> {
  const body = base64Url(enc.encode(JSON.stringify([ws, email.toLowerCase()])));
  return `${body}.${base64Url((await sign(d.env.signingKey, "unsubscribe", body)).slice(0, 18))}`;
}
export async function readUnsubscribeToken(d: Pick<Deps, "env">, token: unknown): Promise<{ workspaceId: Id; email: string } | null> {
  const m = typeof token === "string" && token.length < 1000 ? /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{24})$/.exec(token.trim()) : null;
  if (!m) return null;
  const want = base64Url((await sign(d.env.signingKey, "unsubscribe", m[1])).slice(0, 18));
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  if (diff !== 0) return null;
  try { const [ws, email] = JSON.parse(fromBase64UrlText(m[1])) as [string, string]; return { workspaceId: ws, email }; } catch { return null; }
}
