// ============================================================
// KANBO CRM — Campaigns: what happens every minute. What's due is made
// ready, then emails go out, a batch at a time.
//
// What it promises, whatever breaks and whenever:
// - Nobody gets it twice. A person's row goes from `queued` to `sending`
//   once, in the database, before their email is handed over. It only goes
//   back when we were told it wasn't taken. When nobody can tell, it stays
//   as it is and is never tried again. The lease isn't what keeps this: it's
//   there so that one worker at a time keeps to the account's speed.
// - Somebody who has said no doesn't get it. That's looked at when they're
//   claimed, and an email goes within seconds of that or not at all.
// - Nobody is marked as failed for what's wrong with the account, the
//   domain or the email itself. When it could be either, the same email goes
//   to an address of Amazon's that always works, and that settles it.
// ============================================================
import { by, openFrom } from "../crm/server.ts";
import { loadMembers } from "../crm/serverDb.ts";
import { adminRecipients, esc, isEmail, type Layout } from "../email.ts";
import { ask, askAgain, kanboEmail, mailer, nameOf, rationed, when, worker, type CampaignDeps, type Worker } from "./deps.ts";
import { lookFirst, lookRound } from "./domains.ts";
import { untracked, valuesFor } from "./email.ts";
import { linkToken, unsubscribeUrl } from "./links.ts";
import { bouncesFor, TOO_BIG, type Account, type Mailer, type MailOut, type MailTo, type Reply, type Said } from "./ses.ts";
import type { Campaign, Frozen, PausedWhy, Person, Totals, Uuid } from "./types.ts";
import { pausedWords, people } from "./words.ts";

/** Supabase ends a function after 400 seconds; the next minute's goes on where this one stopped. */
export const RUN_MS = 110_000, MOST = 5_000;
const BATCH = 50, LEASE_S = 90, RENEW_MS = 30_000;
/** How long ago we may have looked at who has said no, when their email leaves. */
const FRESH_MS = 3_000;
/** This many refused in one call for the same reason, and nobody taken: that isn't about the people. */
const SAME = 10;
/** Of the speed Amazon allows. */
export const SHARE = 0.9;
/** Dates in an email are the brand's, and it's a British one. */
export const TIME_ZONE = "Europe/London";

interface Row { id: number; email: string; first: string | null; last: string | null; attrs: Person["attrs"] | null; no_tracking: boolean }
interface Claimed { mine: boolean; done?: boolean; campaign?: number; rows?: Row[]; canary?: boolean }
interface Told { id: number; status: "sent" | "failed" | "queued"; error?: string; again?: boolean }
/** What stops more than the people it happened to. */
type Trouble = { about: "campaign"; code: string } | { about: "account"; code: string; minutes: number } | { about: "unknown"; code: string };
interface Job {
  id: number; tenant: string; frozen: Frozen; mail: MailOut; /** for those who don't want to be counted: made when there's one */ plain: MailOut | null;
  /** every {{key}} in it */ keys: string[]; /** the test address has taken it, this run */ tried: boolean; /** how many go in one call: fewer after one is refused for what's in it */ limit: number;
}
/** `more`: it stopped because it had done its share, not because there was nobody left. */
export interface Ran { sent: number; calls: number; more: boolean }
/** What we keep of Amazon's answers in the worker's row, and what Kanbo's admins last heard of. `away`: when they last gave none to somebody looking at a page. */
export interface Kept { at?: string; account?: Account; set?: { at: string; there: boolean; events: boolean }; told?: string; away?: string }

const iso = (ms: number): string => new Date(ms).toISOString();
export const personOf = (r: Pick<Row, "email" | "first" | "last" | "attrs">): Person => ({ email: r.email, firstName: r.first ?? "", lastName: r.last ?? "", attrs: r.attrs ?? {} });
/** Every {{key}} an email has. One without a value is taken by Amazon, and never sent. */
export const keysIn = (f: Pick<Frozen, "subject" | "html" | "text">): string[] => [...new Set([f.subject, f.html, f.text].flatMap((s) => [...s.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1])))];
/** One person's email. Null when their details won't go in it. */
export async function addressed(d: Pick<CampaignDeps, "now">, f: Pick<Frozen, "slots" | "linkHost">, keys: string[], key: string, campaign: number, contact: number, who: Person): Promise<MailTo | null> {
  try {
    const k = await linkToken(key, campaign, contact), values = valuesFor(f, who, k, { now: d.now(), timeZone: TIME_ZONE });
    return keys.every((x) => typeof values[x] === "string") ? { to: who.email, values, unsubscribe: unsubscribeUrl(f.linkHost, k), tags: { campaign: String(campaign), contact: String(contact) } } : null;
  } catch { return null; }
}

/** Beside what's there by now: somebody else may have written since we read it. */
export async function keepOf(d: CampaignDeps, w: Pick<Worker, "amazon">, more: Kept): Promise<void> {
  w.amazon = { ...((await worker(d)).amazon ?? {}) as Kept, ...more };
  await ask(d.admin.from("mkt_worker").update({ amazon: w.amazon }).eq("id", 1));
}
export const younger = (d: CampaignDeps, at: string | undefined, ms: number): boolean => Math.abs(d.now().getTime() - Date.parse(at ?? "")) < ms;
/** How the account is. Their answer is kept for a minute, whoever asked. */
export async function accountNow(d: CampaignDeps, post: Mailer, w: Pick<Worker, "amazon">, age = 60_000): Promise<Reply<Account>> {
  const kept = (w.amazon ?? {}) as Kept;
  if (kept.account && younger(d, kept.at, age)) return { ok: true, data: kept.account };
  const r = await post.account();
  if (r.ok) await keepOf(d, w, { at: d.now().toISOString(), account: r.data });
  return r;
}
/** Is what the set-up file makes there? That's kept for an hour; that it isn't, for a minute: somebody may be putting it right. */
export async function setupNow(d: CampaignDeps, post: Mailer, w: Pick<Worker, "amazon">, age = 3_600_000): Promise<Reply<{ there: boolean; events: boolean }>> {
  const { set } = (w.amazon ?? {}) as Kept;
  if (set && younger(d, set.at, set.there && set.events ? age : Math.min(age, 60_000))) return { ok: true, data: set };
  const r = await post.setup();
  if (r.ok) await keepOf(d, w, { set: { at: d.now().toISOString(), ...r.data } });
  return r;
}

const trouble = (s: Said): Trouble | null => (s.verdict === "account" ? { about: "account", code: s.code, minutes: s.minutes ?? 5 } : s.verdict === "setup" ? { about: "campaign", code: s.code } : null);
const why = (s: Said): string => (s.words ? `${s.code}: ${s.words}` : s.code).slice(0, 200);

/** Send until there's nobody left, or this request has done its share. One worker at a time for the whole account. */
export async function sendRun(d: CampaignDeps, o: { ms?: number; most?: number } = {}): Promise<Ran> {
  const out: Ran = { sent: 0, calls: 0, more: false }, post = mailer(d), token = crypto.randomUUID(), time = () => d.now().getTime();
  // (nothing here does more when it's asked twice, so a lost answer is asked for again)
  const db = <T>(q: () => PromiseLike<{ data: T | null; error: { code?: string; message?: string } | null }>) => askAgain<T>(d, q);
  const hold = (seconds: number) => db<boolean>(() => d.admin.rpc("mkt_svc_lease", { p_token: token, p_seconds: seconds, ...when(d) }));
  if (!post || !(await hold(LEASE_S))) return out;                        // no key yet; or somebody else is at it, or we've been told to wait
  const until = by(d, o.ms ?? RUN_MS), jobs = new Map<number, Job | null>();
  let renew = time() + RENEW_MS, ours = true;
  const keep = async (): Promise<boolean> => { if (!ours || time() < renew) return ours; renew = time() + RENEW_MS; return ours = !!(await hold(LEASE_S)); };
  try {
    const w = await worker(d);
    /** no answer came last time: something that isn't a person goes first */
    let shaky = /^NO_ANSWER/.test(w.wait_why ?? ""), slow = 0, late = 0;
    const tell = async (campaign: number, batch: string, told: Told[]) => { if (told.length) await db(() => d.admin.rpc("mkt_svc_result", { p_campaign: campaign, p_batch: batch, p_rows: told, ...when(d) })); };
    const pause = async (campaign: number, code: string) => { await db(() => d.admin.from("mkt_campaigns").update({ status: "paused", paused_why: code }).eq("id", campaign).eq("status", "sending")); };
    const stop = (t: { code: string; minutes: number }) => stopped(d, t, w.wait_why);
    /** somebody got through: whatever was wrong is over */
    const calm = async () => { if (w.wait_why !== null) { w.wait_why = null; await db(() => d.admin.from("mkt_worker").update({ wait_why: null }).eq("id", 1).eq("token", token)); } };

    const said = await accountNow(d, post, w);
    if (!said.ok) { await stop(said.status === 0 || said.status >= 500 ? { code: "NO_ANSWER", minutes: 1 } : { code: said.code, minutes: 10 }); return out; }
    const account = said.data;
    if (!account.open || !account.live || account.rate <= 0) { await stop({ code: account.why ?? (account.live ? "ACCOUNT_SENDING_PAUSED" : "SANDBOX"), minutes: 30 }); return out; }
    /** a little under what they allow, and no call with more than a second's worth in it */
    let rate = account.rate * SHARE;
    const size = Math.max(1, Math.min(BATCH, Math.floor(account.rate)));

    async function load(id: number): Promise<Job | null> {
      const c = await db<{ workspace_id: Uuid; frozen: Frozen | null }>(() => d.admin.from("mkt_campaigns").select("workspace_id, frozen").eq("id", id).maybeSingle()), f = c?.frozen;
      const s = c && await db<{ tenant: string | null }>(() => d.admin.from("mkt_settings").select("tenant").eq("workspace_id", c.workspace_id).maybeSingle());
      if (!f?.html || !f.linkHost || !s?.tenant) return null;
      return { id, tenant: s.tenant, frozen: f, mail: { from: f.from, replyTo: f.replyTo, subject: f.subject, html: f.html, text: f.text, tenant: s.tenant }, plain: null, keys: keysIn(f), tried: false, limit: BATCH };
    }
    async function plainly(job: Job): Promise<MailOut> {
      if (job.plain) return job.plain;
      const links: string[] = [];
      for (const l of await db<{ n: number; url: string }[]>(() => d.admin.from("mkt_links").select("n, url").eq("campaign_id", job.id).is("off_at", null).order("n")) ?? []) links[l.n - 1] = l.url;
      const { html, text } = untracked(job.frozen, links);
      return job.plain = { ...job.mail, html, text };
    }
    /** The same email to an address of Amazon's that always works, and then bounces. Its bounce shows that what comes back does reach us; and whatever's wrong with the email itself shows here, before anybody is sent it. */
    async function tryOut(job: Job): Promise<Trouble | null> {
      const to = await addressed(d, job.frozen, job.keys, w.link_key, job.id, 0, { email: bouncesFor(job.id), firstName: "", lastName: "", attrs: {} });
      if (!to) return { about: "campaign", code: "RENDER" };
      const a = await post!.send(job.mail, [to]); out.calls++;
      if ("unknown" in a) return { about: "unknown", code: a.unknown };
      const s = "all" in a ? a.all : a.each[0];
      if (s.verdict === "sent") { job.tried = true; shaky = false; await calm(); return null; }
      return trouble(s) ?? (s.verdict === "later" ? { about: "account", code: s.code, minutes: 1 } : s.verdict === "unknown" ? { about: "unknown", code: s.code } : { about: "campaign", code: s.code === TOO_BIG ? TOO_BIG : "MESSAGE_REJECTED" });
    }
    /** Hand these over. What became of each is written down, except when nobody can tell: those stay as they are, and are never tried again. */
    async function deliver(job: Job, batch: string, rows: Row[], asked: number): Promise<Trouble | null> {
      const told: Told[] = [], back = (rs: Row[]) => { for (const r of rs) told.push({ id: r.id, status: "queued" }); };
      const pieces = (rs: Row[]): Row[][] => Array.from({ length: Math.ceil(rs.length / job.limit) }, (_, i) => rs.slice(i * job.limit, (i + 1) * job.limit));
      const parts = [...pieces(rows.filter((r) => !r.no_tracking)), ...pieces(rows.filter((r) => r.no_tracking))];
      let bad = null as Trouble | null, sure = false;
      /** nobody in that call got through: is it them? */
      const theirs = async (): Promise<boolean> => { if (!sure && !bad) { bad = await tryOut(job); sure = !bad; } return sure; };
      try {
        while (parts.length) {
          // (how long ago we looked comes last: whatever we ask for before it can take a while)
          const part = parts.shift()!, still = !bad && (await keep()), mail = still && part[0].no_tracking ? await plainly(job) : job.mail, old = time() - asked >= FRESH_MS;
          if (old && !bad) late++;
          if (!still || old) { back(part); continue; }
          const ready = await Promise.all(part.map((r) => addressed(d, job.frozen, job.keys, w.link_key, job.id, r.id, personOf(r))));
          const yes = part.filter((_, i) => ready[i]), no = part.filter((_, i) => !ready[i]), to = ready.filter((x) => x !== null);
          if (no.length >= SAME) bad = { about: "campaign", code: "RENDER" };
          if (no.length && (bad || (!yes.length && !(await theirs())))) { back(part); continue; }
          for (const r of no) told.push({ id: r.id, status: "failed", error: "RENDER" });
          if (!to.length) continue;
          const a = await post!.send(mail, to); out.calls++;
          if ("unknown" in a) { bad = { about: "unknown", code: a.unknown }; continue; }       // they may have it
          if ("all" in a) {
            const s = a.all;
            if (s.verdict !== "content") { back(yes); bad = trouble(s) ?? { about: "account", code: s.code, minutes: 5 }; }
            // one bad address can spoil a whole call: halve it until that one is alone
            else if (yes.length > 1) { job.limit = Math.ceil(yes.length / 2); parts.unshift(...pieces(yes)); }
            else if (s.code === TOO_BIG) { back(yes); bad = { about: "campaign", code: TOO_BIG }; }
            else if (await theirs()) told.push({ id: yes[0].id, status: "queued", error: why(s), again: true });
            else back(yes);
            continue;
          }
          const n = a.each.filter((s) => s.verdict === "sent").length, dark = a.each.filter((s) => s.verdict === "unknown"), first = a.each[0], stops = a.each.map(trouble).filter((t) => t !== null);
          out.sent += n;
          if (dark.length) d.warn("campaigns: an answer we don't know", dark[0].code);
          bad = stops.find((t) => t.about === "campaign") ?? stops[0] ?? (dark.length >= SAME || dark.length === a.each.length ? { about: "unknown", code: dark[0].code } : null);
          if (!bad && !n) {
            if (yes.length < SAME || !a.each.every((s) => s.code === first.code)) await theirs();
            else bad = first.verdict === "later" ? { about: "account", code: first.code, minutes: 1 } : { about: "campaign", code: first.verdict === "content" ? "MESSAGE_REJECTED" : first.code };
          }
          yes.forEach((r, i) => {
            const s = a.each[i];
            if (s.verdict === "sent") told.push({ id: r.id, status: "sent" });
            else if (s.verdict === "unknown") return;
            else if (trouble(s) || (!n && bad)) back([r]);
            // their address is wrong; or, for whatever else, three tries five minutes apart
            else if (s.verdict === "person" && (n || s.code === "INVALID_PARAMETER")) told.push({ id: r.id, status: "failed", error: why(s) });
            else told.push({ id: r.id, status: "queued", error: s.code, again: true });
          });
          if (n) { job.limit = Math.min(BATCH, job.limit * 2); late = 0; await calm(); }
        }
      } finally { await tell(job.id, batch, told); }
      return bad;
    }

    for (;;) {
      if (d.now() >= until || out.sent >= (o.most ?? MOST)) { out.more = true; break; }
      if (!(await keep())) break;
      const left = account.day === null ? Infinity : account.day - account.used - out.sent;
      if (left < 1) { await stop({ code: "ACCOUNT_DAILY_QUOTA_EXCEEDED", minutes: 30 }); break; }
      // the batch has its name before it's asked for: when the answer is lost, asking again gives the same people
      const batch = crypto.randomUUID(), asked = time();
      const got = await db<Claimed>(() => d.admin.rpc("mkt_svc_claim", { p_token: token, p_batch: batch, p_limit: Math.min(size, left), ...when(d) }));
      if (!got?.mine || got.done) break;
      const rows = got.rows ?? [], id = got.campaign!, began = time(), calls = out.calls;
      if (!rows.length) continue;                                         // everybody in that lot was left out: there may be more behind them
      if (!jobs.has(id)) jobs.set(id, await load(id));
      const job = jobs.get(id)!, giveBack = () => tell(id, batch, rows.map((r) => ({ id: r.id, status: "queued" })));
      let bad: Trouble | null = job ? null : { about: "campaign", code: "SETUP" };
      if (job && !job.tried && (got.canary || shaky)) bad = await tryOut(job);
      if (bad) await giveBack(); else bad = await deliver(job, batch, rows, asked);
      if (!bad) {
        if (late >= 5) { d.warn("campaigns: too slow to send safely", `${time() - asked} ms`); break; }
        const early = calls === out.calls ? 0 : began + rows.length / rate * 1000 - time();
        if (early > 0) await d.sleep(early);
      } else if (bad.about === "campaign") {
        d.warn("campaigns: one was stopped", `${id}, ${bad.code}`);
        await pause(id, bad.code);
        if (/^(CONFIGURATION_SET_NOT_FOUND|TEMPLATE_NOT_FOUND|INVALID_SENDING_POOL_NAME|NOT_FOUND|SETUP|RENDER)$/.test(bad.code)) await admins(d, bad.code === "RENDER" ? "RENDER" : "SETUP", bad.code);
      } else if (bad.about === "unknown") {
        d.warn("campaigns: no answer", bad.code);
        await stop({ code: "NO_ANSWER", minutes: 1 }); break;
      } else if (bad.code === "ACCOUNT_THROTTLED" && slow < 3) {
        rate /= 2; await d.sleep(1000 * 2 ** ++slow);                     // a little too fast: slower from here on
      } else {
        // one workspace that Amazon has stopped isn't everybody
        const t = bad.code === "ACCOUNT_SENDING_PAUSED" ? await post.tenant(job.tenant) : null;
        if (!t?.ok || !t.data.paused) { await stop(bad); break; }
        d.warn("campaigns: a workspace was stopped", job.tenant);
        await pause(id, "TENANT_PAUSED"); await admins(d, "TENANT_PAUSED", job.tenant);
      }
    }
  } finally { await hold(0).catch((e) => d.warn("campaigns: the lease", nameOf(e))); }
  return out;
}

// ---------- when Amazon says stop ----------
/** Nobody is sent to for a while, and Kanbo's own admins hear of it unless it's nothing. */
async function stopped(d: CampaignDeps, t: { code: string; minutes: number }, before: string | null): Promise<void> {
  // no answer: longer each time, because Amazon may be away for an hour
  const n = t.code === "NO_ANSWER" ? Number(/^NO_ANSWER (\d+)$/.exec(before ?? "")?.[1] ?? 0) + 1 : 0, minutes = n ? [1, 2, 5, 10, 15][Math.min(n, 5) - 1] : t.minutes;
  await askAgain(d, () => d.admin.rpc("mkt_svc_wait", { p_until: iso(d.now().getTime() + minutes * 60_000), p_why: n ? `NO_ANSWER ${n}` : t.code }));
  if (n ? n >= 3 : !/THROTTLED|TRANSIENT/.test(t.code)) await admins(d, t.code);
}
const WORDS: Record<string, [heading: string, what: string]> = {
  ACCOUNT_SUSPENDED: ["Amazon has stopped Kanbo’s campaigns", "Amazon has suspended sending from our account, most often because too many emails bounced or were reported as spam. Open the Amazon SES console, read what they’ve written under “Reputation metrics”, and answer them there."],
  ACCOUNT_SENDING_PAUSED: ["Sending is switched off at Amazon", "Sending is paused in our Amazon account. Open the Amazon SES console, and switch it on under “Account dashboard”."],
  CONFIGURATION_SET_SENDING_PAUSED: ["Sending is switched off at Amazon", "The configuration set “kanbo-campaigns” is paused. Open the Amazon SES console, then “Configuration sets”, and switch it on."],
  ACCOUNT_DAILY_QUOTA_EXCEEDED: ["Today’s limit at Amazon is used up", "We’ve sent as many emails as Amazon lets us in 24 hours. The rest go as the limit comes free. To raise it, open Service Quotas in the Amazon console and ask for a larger “Sending quota” for SES."],
  SANDBOX: ["Amazon hasn’t approved Kanbo yet", "Our Amazon account is still in its sandbox, which only lets it write to test addresses. Open the Amazon SES console and ask for production access."],
  NO_ANSWER: ["Amazon isn’t answering", "Kanbo has tried several times and got no answer. It goes on by itself as soon as Amazon does. Nobody is sent anything twice."],
  TENANT_PAUSED: ["Amazon has stopped one workspace’s campaigns", "Too many of its emails bounced or were reported as spam. Everybody else’s still go. Open the Amazon SES console, then “Tenants”, to see why."],
  SETUP: ["Something Kanbo set up at Amazon has gone", "A campaign was stopped because part of our set-up couldn’t be found. Open Kanbo’s admin page and press “Try everything” under Campaigns."],
  RENDER: ["A campaign’s emails couldn’t be put together", "A campaign was stopped because people’s details wouldn’t go into it. Nobody was sent half an email. It’s ours to put right, in the code."],
  EVENTS_DOWN: ["We can’t see what’s bouncing", "A campaign has stopped after its first 1,000 people, because nothing has come back from Amazon about any of them. Open Kanbo’s admin page and press “Try everything” under Campaigns: it says what’s missing."],
  TWICE: ["A campaign has stopped for the second time", "Too many of its emails came back, or were reported as spam. An admin there let it go on after the first time, and only you can after the second. Ask them where these people came from before you do: it won’t stop for this again."],
};
/** One email when it starts, and not the same one again for twelve hours. */
async function admins(d: CampaignDeps, code: string, about = ""): Promise<void> {
  try {
    const w = await worker(d), kept = (w.amazon ?? {}) as Kept, now = d.now().getTime(), what = about ? `${code} ${about}` : code;
    if (kept.told === what && w.told_at && Date.parse(w.told_at) > now - 12 * 3_600_000) return;
    await askAgain(d, () => d.admin.from("mkt_worker").update({ told_at: iso(now), amazon: { ...kept, told: what } }).eq("id", 1));
    const [heading, words] = WORDS[code] ?? ["Campaigns can’t be sent", "Amazon refused Kanbo’s key, or something about our account there. If the key was changed, put the new one in Supabase’s secrets."];
    // (one that was stopped stays so until somebody here lets it go on; when it's all of them, they go on by themselves)
    const then = /^(TENANT_PAUSED|SETUP|RENDER|EVENTS_DOWN|TWICE)$/.test(code) ? "Nobody has been left out. Once it’s put right, let the campaign go on from Kanbo’s admin page, under Campaigns: it carries on from where it stopped."
      : "Campaigns that were going out are waiting. Nobody has been left out: they go on from where they stopped.";
    const l: Layout = { heading, paragraphs: [esc(words), then], cta: { label: "Open Kanbo’s admin page", href: `${d.env.appUrl}/admin#campaigns` }, footnotes: [esc(`The word for it: ${about || code}.`)] };
    if (!(await kanboEmail(d, await adminRecipients(d.admin, d.env.adminEmails), heading, l))) d.warn("campaigns: Kanbo's admins couldn't be told", code);
  } catch (e) { d.warn("campaigns: Kanbo's admins couldn't be told", nameOf(e)); }
}

// ---------- when one stops by itself ----------
interface Stopped { id: number; workspace: Uuid; name: string; why: PausedWhy; letGo: Campaign["letGo"]; expected: number | null; totals: Totals | null; by: Uuid | null }
/** Nobody is looking at its page when that happens. So whoever scheduled it hears of it, and the owners and admins; and Kanbo's own, when it's theirs to put right and they haven't heard yet. */
async function tellStopped(d: CampaignDeps): Promise<void> {
  for (const c of await ask<Stopped[]>(d.admin.rpc("mkt_svc_stopped", {})) ?? []) try {
    const p = pausedWords(c.why, c), t = c.totals, had = t ? t.sent + t.sending + t.unsure : 0, heading = `“${c.name}” has stopped`;
    const who = { send: "Whoever may send here can do that on its page.", admin: "An owner or admin can do that on its page.", kanbo: `Only Kanbo can do that${/been told/.test(p.body) ? "" : ", and has been told"}.` }[p.needs];
    const team = (await loadMembers(d.admin, c.workspace)).filter((m) => (m.id === c.by || m.role === "owner" || m.role === "admin") && isEmail(m.email)).map((m) => m.email);
    const ok = await kanboEmail(d, team, heading, {
      heading, paragraphs: [`<b>${esc(p.title)}.</b> ${esc(p.body)}`, `${had ? `${people(had)} ${had === 1 ? "has" : "have"} it already, and nobody gets it twice. Nobody else` : "Nobody has it yet, and nobody"} gets it until somebody lets it carry on. ${who}`],
      cta: { label: "Open the campaign", href: `${d.env.appUrl}/crm/campaigns/${c.id}` }, footnotes: ["You get this because you scheduled it, or because you’re an owner or admin of this workspace in Kanbo."],
    });
    if (!ok) d.warn("campaigns: one stopped, and its people couldn't be told", String(c.id));
    const twice = /^(BOUNCES|REFUSED|COMPLAINTS)$/.test(c.why);
    if (p.needs === "kanbo" && (twice || /^(EVENTS_DOWN|RENDER)$/.test(c.why))) await admins(d, twice ? "TWICE" : c.why, c.why === "RENDER" ? c.why : `${c.why}, campaign ${c.id}`);
  } catch (e) { d.warn("campaigns: one stopped, and its people couldn't be told", `${c.id}, ${nameOf(e)}`); }
}

// ---------- when somebody may be written to again ----------
/** Amazon keeps its own list of who bounced or reported spam, and sends them nothing more. So when they've said yes again, or an admin says that their address works after all, Amazon is asked to let them back. A few each minute: it takes a second for each. */
async function letBack(d: CampaignDeps): Promise<void> {
  const post = mailer(d), them = post ? await ask<{ id: number; email: string; workspace_id: Uuid }[]>(d.admin.from("mkt_contacts").select("id, email, workspace_id").eq("let_back", true).order("id").limit(5)) ?? [] : [];
  if (!post || !them.length) return;
  const names = new Map((await ask<{ workspace_id: Uuid; tenant: string | null }[]>(d.admin.from("mkt_settings").select("workspace_id, tenant").in("workspace_id", [...new Set(them.map((c) => c.workspace_id))])) ?? []).map((s) => [s.workspace_id, s.tenant]));
  for (const c of them) {
    const tenant = names.get(c.workspace_id), r = tenant ? await post.letBack(c.email, tenant) : null;      // (no name there: nothing was ever sent)
    if (r && !r.ok) {
      d.warn("campaigns: Amazon wouldn't let somebody back", r.code);
      if (r.status !== 400) return;                                       // it isn't about this one, so it's asked again in a minute
    }
    await ask(d.admin.from("mkt_contacts").update({ let_back: false }).eq("id", c.id).eq("email", c.email));
  }
}

// ---------- every minute ----------
/** Everybody in the campaigns that are due, written down at one moment. How many are on their way now. */
export async function prepare(d: CampaignDeps, due: number[]): Promise<number> {
  let n = 0;
  for (const id of due) {
    await lookFirst(d, id);
    try { const r = await ask<{ status: string }>(d.admin.rpc("mkt_svc_prepare", { p_campaign: id, ...when(d) })); if (r?.status === "sending") n++; }
    catch (e) { d.warn("campaigns: one couldn't be made ready", `${id}, ${nameOf(e)}`); }
  }
  return n;
}
/** What the clock asks for each minute. */
export async function tick(all: CampaignDeps, o: { ms?: number; most?: number } = {}): Promise<{ prepared: number; sent: number; more: boolean }> {
  const d = rationed(all), at = d.now(), look = () => askAgain<{ due: number[]; open: boolean }>(d, () => d.admin.rpc("mkt_svc_tick", when(d)));
  const quietly = async (what: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { d.warn(`campaigns: ${what}`, nameOf(e)); } };
  const first = await look();
  await quietly("who may be written to again", () => letBack(d));         // (before anything goes, so that they're in it)
  const prepared = await prepare(d, (first?.due ?? []).slice(0, 20));
  const ran = first?.open || prepared ? await sendRun(d, o) : { sent: 0, more: false };
  if (ran.sent && !ran.more) await look();                                // (one that's finished says so at once)
  // (clearing up what's older than two years is the clock's own: mkt_svc_clock_tick)
  await quietly("those that stopped", () => tellStopped(d));
  if (at.getUTCMinutes() % 5 === 0) await quietly("the domains", () => lookRound(d));
  return { prepared, sent: ran.sent, more: ran.more };
}
/** The same while somebody watches, between two of the clock's minutes. It never says that the clock has been: when that stops, the pages have to show it. */
export async function pump(all: CampaignDeps, o: { ms?: number; most?: number } = {}): Promise<Ran> {
  const d = rationed(all), due = await ask<{ id: number }[]>(d.admin.from(await openFrom(d, "mkt_campaigns")).select("id").eq("status", "scheduled").lte("send_at", d.now().toISOString()).order("send_at").limit(20));
  await prepare(d, (due ?? []).map((c) => c.id));
  return await sendRun(d, o);
}
