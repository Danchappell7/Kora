// ============================================================
// KANBO CRM — Campaigns: somebody's own Canva, and nothing of Canva
// anywhere else. Signing in there, what it lets us in with (mkt_canva),
// their designs, having one made into a file, and passing that file on.
//
// Everybody connects their own, in each workspace. We ask to look and for
// nothing more, so nothing here can change a thing in anybody's Canva.
//
// A refresh token works once, and brings the next one. So one request at a
// time renews (the lease), what it gets is kept before it's used, and a
// connection only ends when Canva itself says it has: an answer that never
// came says nothing.
//
// No token, code or address of theirs is ever in an answer or the log, but
// for what a page needs at once and never keeps: a small picture of a
// design, and the way to open it in Canva.
// ============================================================
import { base64Url, sign } from "../crm/server.ts";
import { fromBase64Url } from "../mailGmail.ts";
import { ask, askAgain, atMost, Fail, forbidden, invalid, isNumber, isUuid, nameOf, noted, notFound, text, unavailable, type CampaignDeps, type Code, type Often } from "./deps.ts";
import { cut, oneLine } from "./fields.ts";
import type { AdminLine, CanvaDesign, CanvaJob, CanvaState, IsoTime, Uuid } from "./types.ts";

/** `back`: where Canva sends people afterwards, to the letter as it stands in its Developer Portal. `only`: see canvaFor */
export interface CanvaEnv { id: string; secret: string; back: string; only?: string }
/** Who, and in which workspace. */
export interface Whose { ws: Uuid; userId: Uuid }
type Q = Record<string, unknown>;
const enc = new TextEncoder(), iso = (ms: number): IsoTime => new Date(ms).toISOString(), random = (bytes: number): string => base64Url(crypto.getRandomValues(new Uint8Array(bytes)));

const API = "https://api.canva.com/rest/v1", SIGN_IN = "https://www.canva.com/api/oauth/authorize";
/** (their list of every call names https://api.canva.com/auth for these first, and this as the old one. Each of their guides, and the sign-in that list describes itself, still has this) */
const OAUTH = `${API}/oauth`;
const SCOPES = "design:meta:read design:content:read profile:read";
const MINUTE = 60_000, /** a sign-in is good for */ GOOD_FOR = 10 * MINUTE;
/** An access token works for four hours. It's renewed this long before the end, so whoever comes while that's being done can go on with the old one. */
const SOON = 10 * MINUTE;
/** Longer than asking Canva and keeping what it says take, or two would renew at once. If whoever had it died, the next one waits this out. */
const LEASE = 25_000, WAIT = 30_000;
/** pages, pictures and files at a time */
const MANY = 30, BIGGEST = 20 * 1024 * 1024;

// Canva's own limits: 100 looks of a kind in a minute for one person, 500 files a day, and 5,000 a day for all of Kanbo together
const IN_A_FILE = "or download the design in Canva and bring in the file.";
const LOOKS: Often = { most: 120, seconds: 60, words: () => "That’s a lot at once. Wait a minute, then go on." };
const STARTS: Often = { most: 20, seconds: 600, words: (m) => `That’s a lot of tries in a few minutes. Try again in ${m}.` };
const FILES: Often = { most: 100, seconds: 600, words: (m) => `That’s a lot of files in a few minutes. Try again in ${m}.` };
const MAKES: Often = { most: 40, seconds: 600, words: (m) => `That’s a lot of designs in a few minutes. Try again in ${m}.` };
const HERE: Often = { most: 300, seconds: 86_400, words: () => `That’s 300 from Canva today, the most there are for a workspace. Try again tomorrow, ${IN_A_FILE}` };
const EVERYBODY: Often = { most: 4_500, seconds: 86_400, words: () => `Kanbo has had as much from Canva as it can in a day. Try again tomorrow, ${IN_A_FILE}` };

// ---------- what people are told ----------
const connect = (): Fail => invalid("Connect Canva first."), late = (): Fail => invalid("This link has expired. Connect Canva again."), gone = (): Fail => notFound("That file isn’t there any more. Try again.");
const away = (): Fail => unavailable("Canva isn’t answering just now. Try again in a minute."), lost = (): Fail => unavailable("Canva’s file didn’t arrive. Try again in a minute.");
/** What Canva calls it, and what it is to whoever's asking. Its own words are never passed on. */
const SAID: Record<string, [Code, string]> = {
  missing_scope: ["CRM_INVALID", connect().message],
  unauthorized_user: ["CRM_FORBIDDEN", "Canva doesn’t let this account connect. Ask whoever looks after your team’s Canva, or bring in a file from Canva instead."],
  permission_denied: ["CRM_FORBIDDEN", "Canva doesn’t let you have this design. Ask whoever made it to download it, then bring in the file."],
  license_required: ["CRM_RULE", "Something in this design has to be paid for. Buy it in Canva, or swap it for something else, then try again."],
  approval_required: ["CRM_RULE", "Your Canva team has to approve this design first. Ask for that in Canva, then try again."],
  design_not_found: ["CRM_NOT_FOUND", "That design isn’t in Canva any more."],
  internal_failure: ["UNAVAILABLE", `Canva couldn’t make this one. Try again in a few minutes, ${IN_A_FILE}`],
  bad_query_params: ["CRM_INVALID", "That list is too old to go on with. Look again from the top."],
};
const noSuchPage = (): Fail => invalid("That page isn’t in the design any more. Choose again.");
/** (what it calls like much else, and only its words tell apart) */
const ITS_WORDS: [RegExp, () => Fail][] = [
  [/of a design with/, noSuchPage],
  [/did not upload|no longer work/, () => new Fail("CRM_RULE", "A picture or video in this design is broken, or isn’t there any more. Put it in again in Canva, or take it out, then try again.")],
];
/** Until Canva has approved Kanbo it may turn away whoever isn't in our own team there. So long, the owner names whom it's offered to, by their email address (all in one line). For everybody else it isn't set up, and they bring in a file. */
export async function canvaFor(d: CampaignDeps, userId: Uuid): Promise<CampaignDeps> {
  const only = (d.env.canva?.only ?? "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
  if (!only.length) return d;
  const them = await ask<{ email: string | null }>(d.admin.from("profiles").select("email").eq("id", userId).maybeSingle());
  return only.includes(them?.email?.trim().toLowerCase() || "nobody") ? d : { ...d, env: { ...d.env, canva: null } };
}
const needed = (d: CampaignDeps): CanvaEnv => { if (!d.env.canva) throw new Fail("NOT_READY", "Canva can’t be connected yet. Bring in a file from Canva instead."); return d.env.canva; };

// ---------- asking Canva ----------
/** status 0: no answer, or none of Canva's. */
interface Said { status: number; body: Q }
const part = (x: unknown): Q => (x && typeof x === "object" && !Array.isArray(x) ? x as Q : {});
/** Its name for what's wrong, safe to keep: two of its pages call it two things. */
const codeOf = (s: Said): string => { const c = s.body.code ?? s.body.error; return typeof c === "string" && /^[a-z_]{1,40}$/.test(c) ? c : String(s.status); };
async function say(d: CampaignDeps, url: string, init: RequestInit, patience = 15_000): Promise<Said> {
  try {
    const r = await d.fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(patience) }), raw = await text(r, 2_000_000);
    let body: unknown = null;
    try { body = JSON.parse(raw ?? ""); } catch { /* somebody's error page */ }
    return body && typeof body === "object" ? { status: r.status, body: part(body) } : { status: r.ok ? 0 : r.status, body: {} };
  } catch { return { status: 0, body: {} }; }       // (what it threw can name the address)
}
/** A POST is asked once, whatever happens: codes and refresh tokens work once, and a second file counts too. Why a Blob, and a line of its own, is in ses.ts. */
const post = (authorization: string, type: string, body: string): RequestInit => ({ method: "POST", headers: { Authorization: authorization, "Content-Type": type, Connection: "close" }, body: new Blob([body]) });
/** About tokens, as Kanbo itself. */
const oauth = (d: CampaignDeps, env: CanvaEnv, what: "token" | "introspect" | "revoke", form: Record<string, string>): Promise<Said> =>
  say(d, `${OAUTH}/${what}`, post(`Basic ${btoa(String.fromCharCode(...enc.encode(`${env.id}:${env.secret}`)))}`, "application/x-www-form-urlencoded", new URLSearchParams(form).toString()), 10_000);
/** Why it didn't work, and what to do. `about`: the address it was asked at, none for a question about tokens. */
function refusal(d: CampaignDeps, s: Said, about = ""): Fail {
  const code = codeOf(s), words = String(s.body.message ?? "");
  if (s.status === 0 || s.status >= 500) return away();
  if (s.status === 429) return new Fail("CRM_LIMIT", /daily/i.test(words) ? `That’s as much as Canva makes in a day. Try again tomorrow, ${IN_A_FILE}` : "That’s a lot at once for Canva. Try again in a minute.");
  if (s.status === 401 && code !== "unauthorized_user") {
    if (about) return connect();
    d.warn("campaigns: Canva doesn't know Kanbo's keys", code);
    return unavailable("Kanbo’s own way in to Canva isn’t working, and we have to put that right. Bring in a file from Canva meanwhile.");
  }
  // (one that has run out, or that was made for the account they had connected before)
  if (about.startsWith("/exports/") && (s.status === 403 || s.status === 404)) return gone();
  const said: [Code, string] = Object.prototype.hasOwnProperty.call(SAID, code) ? SAID[code] : s.status === 404 ? SAID.design_not_found : ["UNKNOWN", `Canva wouldn’t do that. Try again, ${IN_A_FILE}`];
  const f = ITS_WORDS.find(([is]) => is.test(words))?.[1]() ?? new Fail(...said);
  f.why = code;
  return f;
}
/** As this person. When Canva turns their token away it's renewed, and asked once more. */
async function api(d: CampaignDeps, env: CanvaEnv, w: Whose, path: string, body?: Q): Promise<Q> {
  await atMost(d, `canva:${w.userId}`, LOOKS);
  let token = await tokenOf(d, env, w);
  for (let i = 0; ; i++) {
    const s = await say(d, `${API}${path}`, body ? post(`Bearer ${token}`, "application/json", JSON.stringify(body)) : { headers: { Authorization: `Bearer ${token}` } });
    if (s.status >= 200 && s.status < 300) return s.body;
    if (s.status !== 401 || i) throw refusal(d, s, path);
    token = await tokenOf(d, env, w, token);
  }
}

// ---------- what's kept, and how ----------
type Kind = "access" | "refresh" | "verifier";
/** The key is made from Canva's own secret, which the database hasn't got; and what it locks only opens for the person, the workspace and the use it was locked for. */
const keyOf = async (env: CanvaEnv): Promise<CryptoKey> => await crypto.subtle.importKey("raw", await sign(env.secret, "canva tokens", "1") as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
const whose = (w: Whose, kind: Kind): Uint8Array<ArrayBuffer> => enc.encode(`${w.ws} ${w.userId} ${kind}`);
async function lock(env: CanvaEnv, w: Whose, kind: Kind, words: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12)), shut = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: whose(w, kind) }, await keyOf(env), enc.encode(words))), all = new Uint8Array(12 + shut.length);
  all.set(iv); all.set(shut, 12);
  return base64Url(all);
}
/** Null when it isn't theirs, or Canva's secret has been changed since. */
async function unlock(env: CanvaEnv, w: Whose, kind: Kind, kept: string | null | undefined): Promise<string | null> {
  if (!kept) return null;
  try { const all = fromBase64Url(kept); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12), additionalData: whose(w, kind) }, await keyOf(env), all.slice(12))); } catch { return null; }
}
interface Row {
  workspace_id: Uuid; user_id: Uuid; state: string | null; verifier: string | null; asked_at: IsoTime | null;
  access_token: string | null; refresh_token: string | null; expires_at: IsoTime | null; canva_user: string | null; name: string | null; pair: Uuid;
}
const COLUMNS = "workspace_id, user_id, state, verifier, asked_at, access_token, refresh_token, expires_at, canva_user, name, pair";
const table = (d: CampaignDeps) => d.admin.from("mkt_canva");
// deno-lint-ignore no-explicit-any
const theirs = (q: any, w: Whose) => q.eq("workspace_id", w.ws).eq("user_id", w.userId);
const read = (d: CampaignDeps, w: Whose): Promise<Row | null> => ask<Row>(theirs(table(d).select(COLUMNS), w).maybeSingle());
/** A new pair of tokens, locked and ready to keep; null when that isn't what came. */
async function pairOf(d: CampaignDeps, env: CanvaEnv, w: Whose, s: Said) {
  const { access_token: token, refresh_token: refresh, expires_in } = s.body, now = d.now().getTime();
  if (s.status !== 200 || typeof token !== "string" || !token || typeof refresh !== "string" || !refresh) return null;
  return { token, keep: { access_token: await lock(env, w, "access", token), refresh_token: await lock(env, w, "refresh", refresh), expires_at: iso(now + (isNumber(expires_in, 86_400) ? expires_in : 3_600) * 1000), pair: crypto.randomUUID(), lease_until: null, updated_at: iso(now) } };
}
/** What lets us in as this person. Of all who come at one moment, one renews and the others wait for that. `refused`: the one Canva has just turned away. */
async function tokenOf(d: CampaignDeps, env: CanvaEnv, w: Whose, refused?: string): Promise<string> {
  for (const until = d.now().getTime() + WAIT; ;) {
    const row = await read(d, w), refresh = await unlock(env, w, "refresh", row?.refresh_token), now = d.now().getTime();
    if (!row || !refresh) throw connect();
    const left = Date.parse(row.expires_at ?? "") - now, had = left > 0 ? await unlock(env, w, "access", row.access_token) : null, token = had === refused ? null : had;
    if (token && left > SOON) return token;
    const lease = iso(now + LEASE), same = (patch: Q) => theirs(table(d).update(patch), w).eq("pair", row.pair);
    if (!(await ask<unknown[]>(same({ lease_until: lease }).or(`lease_until.is.null,lease_until.lt.${iso(now)}`).select("pair")))?.length) {
      if (token && left > MINUTE) return token;
      if (now >= until) throw unavailable("Canva is busy. Try again in a minute.");
      await d.sleep(500);
      continue;
    }
    const s = await oauth(d, env, "token", { grant_type: "refresh_token", refresh_token: refresh }), got = await pairOf(d, env, w, s);
    if (got) {
      if ((await askAgain<unknown[]>(d, () => same(got.keep).select("pair")))?.length) return got.token;
      // it was kept the first time, and only the answer got lost. Or they've connected again meanwhile
      if ((await read(d, w))?.refresh_token) continue;
      // or taken it away
      await letGo(d, w, { canva_user: row.canva_user, ...got.keep });
      throw connect();
    }
    if (codeOf(s) === "invalid_grant") {
      // Used before, or taken back. If it was one of us who used it, and whose lease ran out while they were still keeping the new pair, that's here in a moment; only when it isn't has Canva ended it
      for (let i = 0; i < 5 && (await read(d, w))?.pair === row.pair; i++) await d.sleep(1_000);
      if ((await ask<unknown[]>(same({ access_token: null, refresh_token: null, expires_at: null, lease_until: null, pair: crypto.randomUUID(), updated_at: iso(now) }).select("pair")))?.length) throw connect();
      continue;
    }
    // that says nothing about the connection. The old one may still do for a few minutes
    await ask(theirs(table(d).update({ lease_until: null }), w).eq("lease_until", lease)).catch(() => {});
    if (token) return token;
    throw refusal(d, s);
  }
}
/** Canva takes back what it let us in with. For Canva that's all of Kanbo with that account, so not while they have it connected elsewhere, or a colleague who shares it does. (Whose it is isn't always known. Then it may be the same as any other of theirs) Nothing waits for it to work. */
async function letGo(d: CampaignDeps, w: Whose, row: Pick<Row, "canva_user" | "refresh_token">): Promise<void> {
  try {
    const env = d.env.canva, token = env && await unlock(env, w, "refresh", row.refresh_token);
    if (!token) return;
    const on = () => table(d).select("workspace_id, user_id, canva_user").not("refresh_token", "is", null), other = (x: Row) => x.workspace_id !== w.ws || x.user_id !== w.userId;
    if ((await ask<Row[]>(on().eq("user_id", w.userId)))?.some((x) => other(x) && (!x.canva_user || !row.canva_user || x.canva_user === row.canva_user))) return;
    if (row.canva_user && (await ask<Row[]>(on().eq("canva_user", row.canva_user)))?.some(other)) return;
    const s = await oauth(d, env, "revoke", { token });
    if (s.status !== 200) d.warn("campaigns: Canva didn't take a connection back", codeOf(s));
  } catch (e) { d.warn("campaigns: Canva wasn't asked to take a connection back", nameOf(e)); }
}

// ---------- connecting ----------
export async function canvaState(d: CampaignDeps, w: Whose): Promise<CanvaState> {
  const env = d.env.canva, row = env && await read(d, w), connected = !!row && await unlock(env, w, "refresh", row.refresh_token) !== null;
  return { ready: !!env, connected, name: connected ? row.name : null };
}
const isState = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
/** Where they say yes. Asked again within a few minutes it's the same place: "Open Canva again" doesn't spoil the one that's open already. */
export async function canvaStart(d: CampaignDeps, w: Whose): Promise<{ url: string }> {
  const env = needed(d), now = d.now().getTime();
  await atMost(d, `canva-start:${w.userId}`, STARTS);
  const row = await read(d, w), open = row?.state && now - Date.parse(row.asked_at ?? "") < GOOD_FOR / 2 ? await unlock(env, w, "verifier", row.verifier) : null;
  const state = open ? row!.state! : random(32), verifier = open ?? random(64);
  if (!open) await ask(table(d).upsert({ workspace_id: w.ws, user_id: w.userId, state, verifier: await lock(env, w, "verifier", verifier), asked_at: iso(now), updated_at: iso(now) }, { onConflict: "workspace_id,user_id" }));
  const q = new URLSearchParams({ response_type: "code", client_id: env.id, redirect_uri: env.back, scope: SCOPES, state, code_challenge: await challengeOf(verifier), code_challenge_method: "S256" });
  return { url: `${SIGN_IN}?${q.toString().replace(/\+/g, "%20")}` };
}
/** What Canva gets to see of the verifier before it's shown the verifier itself (RFC 7636). */
export const challengeOf = async (verifier: string): Promise<string> => base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
/** The way back from Canva, for whoever has the address: it changes nothing. What it brought goes on to the app, where they're signed in, under names of our own: by its own, the app would take it for a way in to Kanbo. */
export async function canvaBack(d: CampaignDeps, q: URLSearchParams): Promise<Response> {
  const state = q.get("state"), code = q.get("code") ?? "";
  let row: Row | null = null;
  if (isState(state)) try { row = await ask<Row>(table(d).select(COLUMNS).eq("state", state).maybeSingle()); } catch (e) { d.warn("campaigns: back from Canva", nameOf(e)); }
  const good = row && code && code.length <= 5_000 && d.now().getTime() - Date.parse(row.asked_at ?? "") < GOOD_FOR, ws: Record<string, string> = row ? { ws: row.workspace_id } : {};
  const to = new URLSearchParams(good ? { canva: "finish", canva_state: state!, canva_code: code, ...ws } : { canva: "error", ...ws });
  return new Response(null, { status: 302, headers: { Location: `${d.env.appUrl}/crm/campaigns?${to}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
export async function canvaFinish(d: CampaignDeps, w: Whose, q: Q): Promise<CanvaState> {
  const env = needed(d), { state, code } = q;
  if (!isState(state) || typeof code !== "string" || !code || code.length > 5_000) throw late();
  const began = await ask<Row>(table(d).select(COLUMNS).eq("state", state).maybeSingle());
  // used up by whoever brings it first, right or wrong
  if (!began || !(await ask<unknown[]>(table(d).update({ state: null, verifier: null, asked_at: null }).eq("state", state).select("pair")))?.length) throw late();
  if (began.user_id !== w.userId) throw forbidden("This was started from a different Kanbo account. Connect again from your own account.");
  // (its lock opens only in the workspace they began it in)
  const verifier = d.now().getTime() - Date.parse(began.asked_at ?? "") < GOOD_FOR ? await unlock(env, w, "verifier", began.verifier) : null;
  if (!verifier) throw late();
  const s = await oauth(d, env, "token", { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: env.back }), got = await pairOf(d, env, w, s);
  if (!got) throw codeOf(s) === "invalid_grant" ? late() : refusal(d, s);
  const as = { headers: { Authorization: `Bearer ${got.token}` } }, [me, profile] = await Promise.all([say(d, `${API}/users/me`, as), say(d, `${API}/users/me/profile`, as)]);
  const canva_user = cut(oneLine(part(me.body.team_user).user_id), 100) || null, name = cut(oneLine(part(profile.body.profile).display_name), 100) || null, before = await read(d, w);
  await askAgain(d, () => table(d).upsert({ workspace_id: w.ws, user_id: w.userId, ...got.keep, canva_user, name }, { onConflict: "workspace_id,user_id" }));
  // (the same account again keeps what it has just been given: taking the old one back would take that too)
  if (before?.canva_user && canva_user && before.canva_user !== canva_user) await letGo(d, w, before);
  await noted(d, w.ws, w.userId, "connected Canva", {});
  return { ready: true, connected: true, name };
}
/** Canva forgets us, and we forget Canva whether it answers or not. Only ever whoever is asking, so it needs no more than that. */
export async function canvaLeave(d: CampaignDeps, userId: Uuid, ws: unknown): Promise<null> {
  if (!isUuid(ws)) throw invalid("Say which workspace.");
  const w = { ws: ws.toLowerCase(), userId }, row = await read(d, w);
  if (!row) return null;
  await letGo(d, w, row);
  const gone = (await ask<Row[]>(theirs(table(d).delete(), w).select(COLUMNS)))?.[0];
  if (gone && gone.pair !== row.pair) await letGo(d, w, gone);       // (renewed, or connected again, in the meantime)
  if (row.refresh_token) await noted(d, w.ws, userId, "disconnected Canva", {});
  return null;
}

// ---------- their designs ----------
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,50}$/.test(v);
/** An address Canva gave us that a page, or we, may go to. */
export function canvaHost(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 8_000) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && /(^|\.)canva\.com$/.test(u.hostname);
}
function designOf(x: unknown): CanvaDesign | null {
  const o = part(x), kinds = Array.isArray(o.design_types) ? o.design_types : [], look = part(o.thumbnail).url, at = typeof o.updated_at === "number" && o.updated_at > 0 && o.updated_at < 1e11 ? o.updated_at : 0;
  if (!isId(o.id)) return null;
  // (a guess, to choose by: what it can really be made into is asked when it's chosen)
  const kind = kinds.includes("email") ? "email" : kinds.length && kinds.every((k) => k === "doc" || k === "sheet") ? "no" : "picture";
  return { id: o.id, title: cut(oneLine(o.title), 200) || "Untitled design", kind, pages: isNumber(o.page_count) ? o.page_count : null, look: canvaHost(look) ? look : null, changedAt: iso(at * 1000) };
}
export async function canvaDesigns(d: CampaignDeps, w: Whose, q: Q): Promise<{ rows: CanvaDesign[]; next: string | null }> {
  const env = needed(d), find = oneLine(q.find).slice(0, 255), after = typeof q.after === "string" ? q.after.slice(0, 5_000) : "";
  const { items, continuation } = await api(d, env, w, `/designs?${new URLSearchParams({ ownership: "any", sort_by: find ? "relevance" : "modified_descending", limit: "50", ...(find ? { query: find } : {}), ...(after ? { continuation: after } : {}) })}`);
  return { rows: (Array.isArray(items) ? items : []).map(designOf).filter((x) => x !== null), next: typeof continuation === "string" && continuation ? continuation : null };
}
const designId = (v: unknown): string => { if (!isId(v)) throw invalid("Say which design."); return v; };
export async function canvaDesign(d: CampaignDeps, w: Whose, q: Q): Promise<CanvaDesign> {
  const env = needed(d), x = designOf((await api(d, env, w, `/designs/${designId(q.design)}`)).design);
  if (!x) throw away();
  return x;
}

// ---------- one of them as a file ----------
/** How it's asked for. wide: 1,200 px across, which fills an email on a sharp screen · plain: as large as it was made, for when that's refused (a free Canva doesn't enlarge much) · small: to choose a page by */
const MADE = {
  email: { type: "html_bundle" },
  wide: { type: "png", export_quality: "regular", width: 1200 },
  plain: { type: "png", export_quality: "regular" },
  small: { type: "jpg", export_quality: "regular", quality: 60, width: 320 },
};
/** The name the app has for it is all of this, so that whoever asks how it's going can have it made the other way. */
interface Job { how: keyof typeof MADE; id: string; design: string; pages: number[] }
const nameFor = (j: Job): string => [j.how, j.id, j.design, j.pages.join("-")].join(".");
async function jobOf(d: CampaignDeps, env: CanvaEnv, w: Whose, v: unknown): Promise<Job> {
  const m = typeof v === "string" ? /^(email|wide|plain|small)\.([\w-]{1,50})\.([\w-]{1,50})\.(\d{1,3}(?:-\d{1,3}){0,29})$/.exec(v) : null;
  if (m) return { how: m[1] as Job["how"], id: m[2], design: m[3], pages: m[4].split("-").map(Number) };
  await tokenOf(d, env, w);       // (somebody who isn't connected hears that first)
  throw gone();
}
/** Canva begins to make it. Each one counts, so no answer isn't asked again. */
async function make(d: CampaignDeps, env: CanvaEnv, w: Whose, how: Job["how"], design: string, pages: number[]): Promise<{ j: Job; job: Q }> {
  for (const [who, often] of [[w.userId, MAKES], [w.ws, HERE], ["all", EVERYBODY]] as const) await atMost(d, `canva-make:${who}`, often);
  let job: Q;
  try { job = part((await api(d, env, w, "/exports", { design_id: design, format: { ...MADE[how], pages } })).job); }
  catch (e) { if (how === "wide" && e instanceof Fail && (e.code === "UNKNOWN" || e.why === "license_required")) return await make(d, env, w, "plain", design, pages); throw e; }
  if (!isId(job.id)) throw away();
  return { j: { how, id: job.id, design, pages }, job };
}
const jobNow = async (d: CampaignDeps, env: CanvaEnv, w: Whose, j: Job): Promise<Q> => part((await api(d, env, w, `/exports/${j.id}`)).job);
/** What Canva can make of it goes by what it says about this design, whatever kind it's called. Null: no small pictures of its pages, and then there are still the numbers. */
async function begin(d: CampaignDeps, env: CanvaEnv, w: Whose, q: Q): Promise<{ j: Job; job: Q } | null> {
  const design = designId(q.design), small = q.small === true, asked = Array.isArray(q.pages) ? q.pages : [], pages = [...new Set<number>(asked)].sort((a, b) => a - b);
  const formats = part((await api(d, env, w, `/designs/${design}/export-formats`)).formats), can = (as: string): boolean => {
    const only = part(formats[as]).page_numbers;
    return !!formats[as] && !(Array.isArray(only) && pages.some((n) => !only.includes(n)));
  };
  if (!formats.html_bundle && !formats.png) throw invalid("Canva can’t turn this one into an email or a picture.");
  if (formats.html_bundle && !small && pages.length !== 1 && !can("png")) throw invalid("Choose one page. Each page is an email of its own.");
  if (!pages.length || !asked.every((n) => isNumber(n, 500))) throw noSuchPage();
  if (pages.length > MANY) throw invalid(`That’s more than ${MANY} pages. Choose up to ${MANY} at a time.`);
  if (small) return can("jpg") ? await make(d, env, w, "small", design, pages) : null;
  if (can("html_bundle") && pages.length === 1) return await make(d, env, w, "email", design, pages);
  if (can("png")) return await make(d, env, w, "wide", design, pages);
  throw noSuchPage();
}
/** Asked for, and waited for a little. Not ready by then: the app asks again, with `job`. */
export async function canvaExport(d: CampaignDeps, w: Whose, q: Q): Promise<CanvaJob> {
  const env = needed(d), until = d.now().getTime() + 8_000, noLooks: CanvaJob = { job: "", ready: true, kind: null, files: 0, looks: [] };
  let now: { j: Job; job: Q } | null;
  if (q.job === undefined) now = await begin(d, env, w, q);
  else { const j = await jobOf(d, env, w, q.job); now = { j, job: await jobNow(d, env, w, j) }; }
  for (let ms = 500; ; ms = Math.min(ms * 1.6, 3_000)) {
    if (!now) return noLooks;
    const { j, job } = now, kind = j.how === "email" ? "email" : "picture";
    if (job.status === "success") {
      // (one for each page, in their order)
      const files = Array.isArray(job.urls) ? job.urls : [];
      if (files.length !== j.pages.length) throw away();
      return { job: nameFor(j), ready: true, kind, files: files.length, ...(j.how === "small" ? { looks: files.every(canvaHost) ? files : [] } : {}) };
    }
    if (job.status === "failed") {
      const s: Said = { status: 200, body: part(job.error) };
      if (j.how === "small") return noLooks;
      if (j.how !== "wide" || !/^(license_required|internal_failure)$/.test(codeOf(s))) throw refusal(d, s);
      now = await make(d, env, w, "plain", j.design, j.pages);
      continue;
    }
    if (d.now().getTime() + ms > until) return { job: nameFor(j), ready: false, kind, files: 0 };
    await d.sleep(ms);
    now = { j, job: await jobNow(d, env, w, j) };
  }
}
/** Where a redirect goes on to; null when it doesn't say. */
const onwards = (to: string | null, from: string): string | null => { try { return to ? new URL(to, from).href : null; } catch { return null; } };
/** The file as it comes: never kept here, and counted on its way, because what it says about its size may not be so. Nobody's token goes along. */
export async function canvaFile(d: CampaignDeps, w: Whose, q: Q): Promise<Response> {
  const env = needed(d), j = await jobOf(d, env, w, q.job);
  await atMost(d, `canva-file:${w.userId}`, FILES);
  const { urls } = await jobNow(d, env, w, j), big = new Fail("CRM_LIMIT", "That design is over 20 MB. Make it smaller in Canva, then bring it in again.");
  let at: unknown = Array.isArray(urls) && (q.n === 0 || isNumber(q.n, MANY - 1)) ? urls[q.n] : null, r: Response;
  if (!at) throw gone();
  const stop = new AbortController(), forget = () => {}, late = setTimeout(() => stop.abort(), 20_000);
  try {
    for (let hops = 0; ; hops++) {
      if (!canvaHost(at) || hops > 3) { d.warn("campaigns: a file of Canva's is somewhere else", hostOf(at)); throw lost(); }
      r = await d.fetch(at, { redirect: "manual", signal: stop.signal });
      if (r.status < 300 || r.status > 399) break;
      await r.body?.cancel().catch(forget);
      at = onwards(r.headers.get("location"), at);
    }
    if (!r.ok || !r.body) throw lost();
    if (Number(r.headers.get("content-length") ?? 0) > BIGGEST) throw big;
  } catch (e) { stop.abort(); throw e instanceof Fail ? e : lost(); } finally { clearTimeout(late); }
  // (from here it may take its time, but not for ever)
  const over = setTimeout(() => stop.abort(), 100_000);
  let size = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({ transform(bytes, to) { if ((size += bytes.byteLength) > BIGGEST) to.error(big); else to.enqueue(bytes); }, flush() { clearTimeout(over); } });
  return new Response(r.body.pipeThrough(counted), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
const hostOf = (v: unknown): string => { try { return new URL(String(v)).hostname; } catch { return "nowhere"; } };

// ---------- for Kanbo's own admin ----------
/** Do Kanbo's keys work? Asked about a token that isn't one, so it needs nobody's Canva: with the right keys that's a plain "no". */
export async function canvaLine(d: CampaignDeps): Promise<AdminLine> {
  const what = "People can connect their Canva", env = d.env.canva;
  if (!env) return { ok: null, what, detail: "Not set up, and that’s fine: a file from Canva comes in without it." };
  const s = await oauth(d, env, "introspect", { token: "is-anybody-there" });
  // (elsewhere it says "Token couldn't be introspected" with the very code it has for a wrong secret. Whoever hears that has been let in)
  if (s.status === 200 || /introspected/.test(String(s.body.message))) return { ok: true, what, detail: env.only ? "Canva knows our keys. It’s only offered to the people named in CANVA_ONLY_FOR. Once Canva has approved Kanbo, delete that secret." : "Canva knows our keys. Until it has approved Kanbo, it may only let people from our own Canva team in." };
  if (s.status === 400 || s.status === 401) return { ok: false, what, detail: "Canva doesn’t know our keys. Make a new secret in its Developer Portal, and put it in Supabase’s secrets as CANVA_CLIENT_SECRET, next to CANVA_CLIENT_ID." };
  return { ok: null, what, detail: "Canva didn’t answer. Try again in a minute." };
}
