// ============================================================
// KANBO CRM — Campaigns: what the app asks the function for, the door for
// other systems, what Kanbo's own admin sees, and who's let in to which
// (`front`: index.ts is only what it needs from Supabase). What the clock
// does each minute is in send.ts.
//
// Who may do what is the database's to say, each time: mkt_setup answers as
// the person who's asking, and nobody gets more done here than that. A
// campaign, a person or a domain is always looked up with its workspace, so
// guessing a number reaches nobody else's.
//
// Whatever `schedule` refuses before it gives the order has a code that means
// nothing was sent (CRM_…, NOT_READY). Only when the order itself gets no
// answer can't anybody tell: another code, and the page finds out for itself.
// ============================================================
import { WORK } from "../crm/server.ts";
import { loadMembers, type Sb } from "../crm/serverDb.ts";
import { esc, isEmail } from "../email.ts";
import { hit, KEY_PREFIX } from "../limits.ts";
import { constantTimeEqual } from "../slackAppVerify.ts";
import { canvaBack, canvaDesign, canvaDesigns, canvaExport, canvaFile, canvaFinish, canvaFor, canvaLeave, canvaLine, canvaStart, canvaState, type Whose } from "./canva.ts";
import { checkCampaign } from "./checks.ts";
import { ask, atMost, Fail, forbidden, invalid, isNumber, isUuid, kanboEmail, mailer, nameOf, NO_AMAZON, noted, notFound, problem, rationed, text, unavailable, when, worker, type CampaignDeps, type Often, type Worker } from "./deps.ts";
import { addDomain, checkDomain, removeDomain } from "./domains.ts";
import { freezeEmail, untracked } from "./email.ts";
import { cut, sound } from "./fields.ts";
import { choicesUrl, linkToken } from "./links.ts";
import { accountNow, addressed, keepOf, keysIn, MOST, pump, RUN_MS, setupNow, SHARE, tick, TIME_ZONE, younger, type Kept } from "./send.ts";
import { bouncesFor, CONFIGURATION_SET, fromHeader, TOO_BIG, type Account, type Mailer, type MailTo, type Reply, type Said } from "./ses.ts";
import type { AdminLine, AdminStatus, Brand, Campaign, CampaignSetup, Can, CheckAnswer, ContactDetail, CountAnswer, IsoTime, Person, Problem, SendingDomain, TestAnswer, Uuid } from "./types.ts";
import { num, people } from "./words.ts";

export interface Who { userId: Uuid; /** the database, as this person */ db: Sb }
interface Caller extends Who { ws: Uuid; setup: CampaignSetup }
type Q = Record<string, unknown>;
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Past this many people in a day, a workspace's owners and admins hear of it: it may be somebody with a stolen login. */
const TELL_ABOVE = 1_000;

// ---------- who's asking ----------
const RANK: Can[] = ["write", "send", "admin"];
async function enter(d: CampaignDeps, who: Who, ws: unknown, need: Can): Promise<Caller> {
  if (!isUuid(ws)) throw invalid("Say which workspace.");
  const setup = await ask<CampaignSetup>(who.db.rpc("mkt_setup", { p_ws: ws }));
  if (!setup || RANK.indexOf(setup.can) < RANK.indexOf(need)) throw forbidden(need === "admin" ? "Only an owner or admin can do that." : "You can write campaigns here, but not send or export. Ask an owner or admin.");
  return { ...who, ws, setup };
}
async function kanbosOwn(d: CampaignDeps, userId: Uuid): Promise<void> {
  const p = await ask<{ is_admin: boolean | null; suspended: boolean | null }>(d.admin.from("profiles").select("is_admin, suspended").eq("id", userId).maybeSingle());
  if (!p?.is_admin || p.suspended) throw forbidden("That’s for Kanbo’s own admin.");
}
const campaignOf = async (c: Caller, id: unknown): Promise<Campaign> => {
  if (!isNumber(id)) throw invalid("Say which campaign.");
  return (await ask<Campaign>(c.db.rpc("mkt_campaign", { p_ws: c.ws, p_id: id })))!;
};

// ---------- words ----------
const inLondon = (ms: number, o: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, ...o }).format(ms).replace(",", "");
/** "Tuesday 29 December", "10:02" */
const dayOf = (ms: number): string => inLondon(ms, { weekday: "long", day: "numeric", month: "long" }), timeOf = (ms: number): string => inLondon(ms, { hour: "2-digit", minute: "2-digit" });
const PARTS: Problem["part"][] = ["from", "to", "subject", "design", "when", "setup"];
/** What stops it first, then what's worth a look, each as the checklist goes. */
const inOrder = (all: Problem[]): Problem[] => { const place = (p: Problem) => (p.level === "stop" ? 0 : 10) + PARTS.indexOf(p.part); return [...all].sort((a, b) => place(a) - place(b)); };

// ---------- could anything be sent at all? ----------
/** They're away, or busy: that isn't a no. */
const away = (r: { status: number }): boolean => r.status === 0 || r.status === 429 || r.status >= 500;
/** What stops everybody's, in a customer's words; and how the account is, when they say. Neither: they aren't answering, and then it goes by what's known. */
async function service(d: CampaignDeps, w: Worker): Promise<{ stop: string | null; account: Account | null }> {
  const post = mailer(d), stop = (words: string) => ({ stop: words, account: null }), refused = (r: { code: string }) => { d.warn("campaigns: Amazon turned us away", r.code); return stop("Kanbo’s sending service isn’t letting us in. Kanbo has to put that right before anything can go."); };
  if (!post) return stop(NO_AMAZON);
  // when they don't answer, nobody has to wait for that a second time within the minute; and not at all while the sender is waiting for them too
  const { away: silent, at } = (w.amazon ?? {}) as Kept;
  if ((/^NO_ANSWER/.test(w.wait_why ?? "") && Date.parse(w.wait_until ?? "") > d.now().getTime()) || (silent && younger(d, silent, MINUTE) && !(Date.parse(at ?? "") > Date.parse(silent)))) return { stop: null, account: null };
  const a = await accountNow(d, post, w);
  if (!a.ok) { if (!away(a)) return refused(a); await keepOf(d, w, { away: d.now().toISOString() }); return { stop: null, account: null }; }
  if (!a.data.live) return stop("Kanbo can’t send campaigns yet: its sending service still has to approve us.");
  if (!a.data.open || a.data.rate <= 0) return stop("Kanbo’s sending service has stopped everything for now. Kanbo has to settle that with them before anything can go.");
  const s = await setupNow(d, post, w);
  if (!s.ok && !away(s)) return refused(s);
  if (s.ok && !(s.data.there && s.data.events)) return stop("Kanbo can’t send campaigns yet: part of its own set-up for sending is missing. Ask Kanbo to look at it.");
  return { stop: null, account: a.data };
}

/** "https://Links.Kanbo.example/" → "links.kanbo.example" */
export const hostOf = (s: unknown): string | null => { const h = String(s ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""); return /^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(h) ? h : null; };
/** Where the links in its emails go: a domain's own address for them, or Kanbo's. Null: there isn't one, so nothing real can be sent. */
async function linkHost(d: CampaignDeps, ws: Uuid, domain: number | null | undefined): Promise<string | null> {
  const own = domain ? await ask<{ link_host: string | null }>(d.admin.from("mkt_domains").select("link_host").eq("id", domain).eq("workspace_id", ws).maybeSingle()) : null;
  return hostOf(own?.link_host) ?? hostOf(d.env.linkHost);
}
/** Once more when the first try gets nothing: a function that nobody has used for a while takes a moment to wake. */
async function knock(d: CampaignDeps, url: string, init: RequestInit, good: (said: string) => boolean): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    if (i) await d.sleep(1_000);
    try { const r = await d.fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(8_000) }), said = await r.text(); if (r.status === 200 && good(said)) return true; } catch { /* below */ }
  }
  return false;
}
/** Is it Kanbo's own door that answers there, and not a website that has a page for everything? */
const answers = (d: CampaignDeps, host: string): Promise<boolean> => knock(d, `https://${host}/e/ping`, {}, (said) => said.trim() === "Kanbo");
/** Does a mail app's own "Unsubscribe" get through? It's a POST that may be asked nothing and sent nowhere else, and it has to work for years. */
const unsubscribes = async (d: CampaignDeps, host: string, key: string, campaign: number): Promise<boolean> =>
  await knock(d, `https://${host}/e/u/${await linkToken(key, campaign, 0)}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }, () => true);

// ---------- is it ready to go? ----------
const TEMPLATE = "This is a template. Make a campaign from it, and send that.";
/** Minutes from the first email to the last: a run has 110 seconds or 5,000 emails, and the next one starts on the minute. */
export function minutesFor(get: number, rate: number): number {
  const r = rate * SHARE, run = Math.min(RUN_MS / 1000, MOST / r);
  return Math.max(1, Math.ceil(get / (r * run / Math.ceil(run / 60)) - 1e-9));
}
/** On how many days it goes. A domain may send half as much again each day (mkt_cap: `cap` is today's), and the whole account has its own limit. */
export function daysFor(get: number, today: number, cap: number, day: number): number {
  let left = get - Math.max(0, today), n = 1;
  for (let c = cap; left > 0 && n < 60; n++) { c = Math.floor(c * 1.5); left -= Math.min(c, day); }
  return n;
}
interface Went { name: string; taken: number; reporting: number; dead: number; refused: number; complaints: number; let_go: number; stop_at: IsoTime; finished_at: IsoTime | null }
/** What one stops for by itself: the lines of mkt_svc_event. */
function stopsFor(x: Pick<Went, "taken" | "reporting" | "dead" | "refused" | "complaints" | "let_go">): "COMPLAINTS" | "REFUSED" | "BOUNCES" | null {
  const again = x.let_go > 0, bad = x.dead + x.refused;
  if (x.complaints >= (again ? 10 : 5) && x.complaints > x.reporting * (again ? 0.003 : 0.001)) return "COMPLAINTS";
  if (!again && x.refused >= 20 && x.refused > x.taken * 0.01) return "REFUSED";
  return bad >= (again ? 50 : 20) && bad > x.taken * (again ? 0.05 : 0.02) ? (x.refused > x.dead ? "REFUSED" : "BOUNCES") : null;
}
/** After the first such stop an owner or admin may let it go on, after the second only Kanbo. A copy, or the next one, would be a way round that for whoever may send; and one that was all out
 *  before its bounces were in never stopped at all. So what the last week's did is held against the next. */
async function lately(d: CampaignDeps, c: Caller): Promise<{ level: Problem["level"]; message: string } | null> {
  const ended = (x: Went) => Date.parse(x.finished_at ?? x.stop_at), all = ((await ask<Went[]>(d.admin.from("mkt_campaigns").select("name, taken, reporting, dead, refused, complaints, let_go, stop_at, finished_at").eq("workspace_id", c.ws).lt("let_go", 2)
    .not("started_at", "is", null).or(`finished_at.is.null,finished_at.gte.${new Date(d.now().getTime() - 7 * DAY).toISOString()}`))) ?? []).filter(stopsFor).sort((a, b) => ended(b) - ended(a));
  let n = 0; const last = all[0], second = all.find((x) => (n += 1 + x.let_go) >= 2);
  if (second) { const until = ended(second) + 7 * DAY; return { level: "stop", message: `Too many of the last emails from here came back or were reported as spam, so nothing more can go until ${dayOf(until)} at ${timeOf(until)}. If that can’t wait, ask Kanbo to look at it.` }; }
  if (!last) return null;
  const { name, taken, dead, refused, complaints } = last, why = stopsFor(last), what = why === "COMPLAINTS" ? `Too many people reported “${name}” as spam: ${num(complaints)} so far.`
    : why === "REFUSED" ? `Mail services turned away too many emails of “${name}”: ${num(refused)} of ${num(taken)}.` : `Too many emails of “${name}” came back: ${num(dead + refused)} of ${num(taken)}.`;
  return c.setup.can === "admin" ? { level: "warn", message: `${what} Find out ${why === "REFUSED" ? "why" : "where those people came from"} first: when it happens twice in a week, nothing more can go.` } : { level: "stop", message: `${what} An owner or admin has to send the next one.` };
}
interface Looked { campaign: Campaign; brand: Brand | null; domain: SendingDomain | null; host: string | null; key: string; answer: CheckAnswer }
/** The page's own list (checks.ts), and what only the server can know. `fresh`: how old what's known of its domain may be. */
async function lookOver(d: CampaignDeps, c: Caller, id: unknown, fresh = HOUR): Promise<Looked> {
  const campaign = await campaignOf(c, id), { setup, ws } = c, now = d.now().getTime(), w = await worker(d), brand = setup.brands.find((b) => b.id === campaign.brandId) ?? null, known = setup.domains.find((x) => x.id === brand?.domainId) ?? null;
  const more: Problem[] = [], say = (level: Problem["level"], part: Problem["part"], message: string) => { more.push({ level, part, message }); };
  let uncounted: string | null = null;
  const counted = async (): Promise<CountAnswer | null> => {
    if (!brand) return null;
    try { const n = await ask<CountAnswer>(c.db.rpc("mkt_count", { p_ws: ws, p_brand: brand.id, p_audience: campaign.audience })); return n && { ...n, get: Math.min(n.get, campaign.most ?? Infinity) }; }
    catch (e) { if (!(e instanceof Fail) || !/^CRM_(INVALID|NOT_FOUND|RULE|LIMIT)$/.test(e.code)) throw e; uncounted = e.message; return null; }
  };
  const asked = async () => {
    const s = await service(d, w);
    if (!known || !s.account) return { ...s, domain: known };
    // (one that isn't ready is what they're waiting for)
    try { return { ...s, domain: await checkDomain(d, ws, known.id, known.state === "ready" ? fresh : Math.min(fresh, MINUTE)) }; }
    catch (e) { if (!(e instanceof Fail)) throw e; return { ...s, domain: e.code === "CRM_NOT_FOUND" ? null : known }; }
  };
  const linked = async () => { const host = await linkHost(d, ws, brand?.domainId); return { host, works: host ? await answers(d, host) : false }; };
  const twin = async () => (!brand || !campaign.subject.trim() ? null : (await ask<{ name: string; status: string; send_at: string }[]>(d.admin.from("mkt_campaigns").select("name, status, send_at").eq("workspace_id", ws).eq("brand_id", brand.id).eq("subject", campaign.subject)
    .eq("kind", "once").neq("id", campaign.id).in("status", ["scheduled", "sending", "paused", "sent"]).gte("send_at", new Date(now - 7 * DAY).toISOString()).order("send_at", { ascending: false }).limit(1)))?.[0] ?? null);
  const [count, { stop, account, domain }, { host, works }, same, held] = await Promise.all([counted(), asked(), linked(), twin(), lately(d, c)]);

  if (campaign.kind !== "once") say("stop", "when", TEMPLATE);
  else if (campaign.status !== "draft") say("stop", "when", "It’s already on its way.");
  // (one line for what's Kanbo's own to put right: nobody here can do anything about the rest of it)
  const ours = stop ?? (!setup.tickedAt ? "Sending isn’t switched on yet, so nothing would leave. Ask Kanbo to finish setting it up."
    : !host ? "Kanbo can’t send campaigns yet: there’s no address for the links in them. Ask Kanbo to add one."
    : !works ? "The address that links in your emails go to isn’t answering, so nobody could open them, or unsubscribe. Try again in a minute. If it goes on, tell Kanbo." : null);
  if (ours) say("stop", "setup", ours);
  else if (!account) say("warn", "setup", "The sending service isn’t answering just now, so we can’t say how long this takes. It goes as soon as it answers.");
  else if (now - Date.parse(setup.tickedAt!) > 5 * MINUTE) say("warn", "setup", "The job that sends every minute has stopped, so this may leave late. Tell Kanbo.");
  // (the same as mkt_svc_schedule asks)
  const open = setup.sources.find((x) => x.kind === "file" && !x.offAt && x.rowsDone < (x.rowsTotal ?? 0) && (x.brandId === null || x.brandId === brand?.id || x.means === "said_no" || x.means === "never"));
  if (open) say("stop", "setup", `“${open.name}” hasn’t finished importing. Go on with it, or take it back, under Contacts first.`);
  if (held) say(held.level, "to", held.message);
  if (same) say("warn", "subject", `“${same.name}”, with the same subject, ${same.status === "scheduled" ? "goes" : "went"} out on ${dayOf(Date.parse(same.send_at))}. If this is the same newsletter, people get it twice.`);

  let days: number | null = null;
  if (count && domain?.state === "ready") {
    const day = account?.day ?? Infinity, today = Math.min(count.leftToday, day - (account?.used ?? 0));
    if (count.get <= today) days = 1; else {
      const cap = await ask<number>(d.admin.rpc("mkt_cap", { p_domain: domain.id, p_day: d.now().toISOString().slice(0, 10) })) ?? 0;
      if (cap < 1) say("stop", "setup", `Nothing can be sent from ${domain.domain} for now. Ask Kanbo to look at it.`); else days = daysFor(count.get, today, cap, day);
    }
  }
  const own = checkCampaign({ campaign, brand, domain, fields: setup.fields, count, now: new Date(now) });
  // (what's wrong with an audience, the page's own list says in its own words)
  if (uncounted && !own.some((p) => p.level === "stop" && p.part === "to")) say("stop", "to", uncounted);
  return { campaign, brand, domain, host, key: w.link_key, answer: { problems: inOrder([...own, ...more]), count, minutes: count && account ? minutesFor(count.get, account.rate) : null, days } };
}

// ---------- off it goes ----------
interface Order { p_campaign: number; p_by: Uuid; p_based_on: IsoTime; p_frozen: object; p_links: string[]; p_expected: number; p_send_at: IsoTime; p_stop_at: IsoTime }
/** Everything that has to be right before the order's given. Nothing has happened when it throws. */
async function order(d: CampaignDeps, c: Caller, q: Q): Promise<{ order: Order; name: string; brand: Brand; get: number }> {
  const conflict = (m: string) => new Fail("CRM_CONFLICT", m), first = await campaignOf(c, q.id);
  if (first.kind !== "once") throw invalid(TEMPLATE);
  if (first.status !== "draft") throw invalid("It’s already on its way.");
  const changed = () => conflict("Somebody changed it while you were looking. Check it again.");
  // (to the millisecond here; the database looks at the rest)
  if (typeof q.basedOn !== "string" || Date.parse(q.basedOn) !== Date.parse(first.updatedAt)) throw changed();
  if (!isNumber(q.expected)) throw invalid("Count who gets it first.");
  const { campaign, brand, host, key, answer: { problems, count, days } } = await lookOver(d, c, q.id, 10 * MINUTE), bad = problems.find((p) => p.level === "stop");
  if (campaign.updatedAt !== first.updatedAt) throw changed();
  if (bad) throw invalid(bad.message);
  if (!brand?.fromEmail || !host || !count) throw invalid("Choose who it’s from, and who gets it, first.");
  // (more than this, and it would only stop by itself on the day: MORE_PEOPLE)
  if (count.get > q.expected * 1.2 + 500) throw conflict(`It’s ${people(count.get)} now, and you were shown ${num(q.expected)}. Look at who it’s for again.`);
  if (!(await unsubscribes(d, host, key, campaign.id))) throw invalid("A mail app’s own “Unsubscribe” button wouldn’t work in this email, and it has to. Ask Kanbo to look at the address its links go to.");

  const { frozen, links } = freezeEmail({ content: campaign, look: brand, fields: c.setup.fields, from: fromHeader(brand.fromName || brand.name, brand.fromEmail), replyTo: brand.replyTo, linkHost: host, opens: brand.openTracking, utm: brand.addUtm ? { source: "kanbo", medium: "email", campaign: campaign.name } : null });
  // an email with a {{key}} that nobody fills is taken by Amazon, and never sent
  if (!(await addressed(d, frozen, keysIn(frozen), key, campaign.id, 0, { email: "ada@acme.example", firstName: "", lastName: "", attrs: {} }))) throw invalid("This email can’t be put together, and that’s for Kanbo to put right. Tell Kanbo which campaign it is.");
  const now = d.now().getTime(), time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN), sendAt = q.sendAt == null ? now + 2 * MINUTE : time(q.sendAt), stopAt = q.stopAt == null ? sendAt + Math.max(1, days ?? 1) * DAY : time(q.stopAt);
  if (!(sendAt >= now + 110_000)) throw invalid("Pick a time that’s still to come.");
  if (sendAt > now + 366 * DAY) throw invalid("Pick a day within a year from now.");
  if (!(stopAt > sendAt)) throw invalid("When it has to stop comes before it starts. Pick a later time for that.");
  return { order: { p_campaign: campaign.id, p_by: c.userId, p_based_on: q.basedOn, p_frozen: frozen, p_links: links, p_expected: q.expected, p_send_at: new Date(sendAt).toISOString(), p_stop_at: new Date(stopAt).toISOString() }, name: campaign.name, brand, get: count.get };
}
async function schedule(d: CampaignDeps, c: Caller, q: Q): Promise<{ sendAt: IsoTime }> {
  const nothing = (e: unknown): Fail => {
    if (e instanceof Fail && /^(CRM_|NOT_READY)/.test(e.code)) return e;
    d.warn("campaigns: one couldn't be scheduled", nameOf(e));
    return new Fail("NOT_READY", "Something went wrong on Kanbo’s side. Try again in a minute.");
  };
  const o = await order(d, c, q).catch((e) => { throw nothing(e); }), { p_campaign: id, p_send_at: sendAt } = o.order;
  try { await ask(d.admin.rpc("mkt_svc_schedule", { ...o.order, ...when(d) })); } catch (e) {
    // No answer isn't a no; and "already on its way" can be about this very order, because a runtime may ask again by itself when a line goes dead. So look what's there. Any other no: the database has undone all of it.
    const dark = e instanceof Fail && /^(no answer|08\w{3}|PGRST00\d)$/.test(e.why ?? "");
    if (!dark && !(e instanceof Fail && e.code === "CRM_INVALID")) throw nothing(e);
    const now = await ask<{ status: string; scheduled_by: Uuid | null; send_at: string | null }>(d.admin.from("mkt_campaigns").select("status, scheduled_by, send_at").eq("id", id).maybeSingle()).catch(() => null);
    if (now?.status !== "scheduled" || now.scheduled_by !== c.userId || Date.parse(now.send_at ?? "") !== Date.parse(sendAt)) throw e;
  }
  d.background(tellTeam(d, c, id, o.name, o.brand.name, o.get, Date.parse(sendAt)));
  return { sendAt };
}
/** Every owner and admin, whoever scheduled it too: when it wasn't them, this is how they find out. For one that's big, and for the one that makes it so many in a day. */
async function tellTeam(d: CampaignDeps, c: Caller, id: number, name: string, brand: string, n: number, at: number): Promise<void> {
  try {
    const others = await ask<{ detail: { people?: number } }[]>(d.admin.from("mkt_log").select("detail").eq("workspace_id", c.ws).eq("what", "scheduled").neq("campaign_id", id).gte("at", new Date(d.now().getTime() - DAY).toISOString())) ?? [], before = others.reduce((a, x) => a + (x.detail.people ?? 0), 0);
    if (n <= TELL_ABOVE && (before > TELL_ABOVE || before + n <= TELL_ABOVE)) return;
    const team = await loadMembers(d.admin, c.ws), by = team.find((m) => m.id === c.userId)?.name || "Somebody", title = `“${name}” goes to ${people(n)} on ${dayOf(at)} at ${timeOf(at)}`;
    const ok = await kanboEmail(d, team.filter((m) => (m.role === "owner" || m.role === "admin") && isEmail(m.email)).map((m) => m.email), title, {
      heading: title, paragraphs: [`${esc(by)} has just scheduled it, for ${esc(brand)}. That’s London time.${n <= TELL_ABOVE ? ` That makes ${people(before + n)} in a day, in ${others.length + 1} campaigns.` : ""}`, "If you expected it, there’s nothing to do. If you didn’t, open it and stop it: whoever hasn’t had it by then never will."],
      cta: { label: "Open the campaign", href: `${d.env.appUrl}/crm/campaigns/${id}` }, footnotes: [`You get this because you’re an owner or admin of this workspace in Kanbo, and more than ${num(TELL_ABOVE)} people are written to in a day.`],
    });
    if (!ok) d.warn("campaigns: a workspace's admins couldn't be told", String(id));
  } catch (e) { d.warn("campaigns: a workspace's admins couldn't be told", `${id}, ${nameOf(e)}`); }
}

// ---------- a test ----------
/** What the tester is told when it wouldn't go. `all`: it isn't about one address. */
function testSaid(s: Pick<Said, "verdict" | "code">, domain: string): { all: boolean; why: string } {
  if (s.code === TOO_BIG) return { all: true, why: "It’s too big to send. Make it shorter, or put its pictures on the web." };
  if (s.code === "MAIL_FROM_DOMAIN_NOT_VERIFIED") return { all: true, why: `${domain} has stopped working. Settings shows which of its DNS records has gone or changed.` };
  if (s.verdict === "setup") return { all: true, why: "Part of Kanbo’s own set-up for sending is missing. Ask Kanbo to look at it." };
  if (s.verdict === "account") return { all: true, why: "The sending service isn’t taking anything just now. Try again in a few minutes." };
  return { all: false, why: s.verdict === "content" ? "The sending service won’t send it as it is. Look at its links and pictures." : s.verdict === "person" ? "The sending service can’t send to this address." : s.verdict === "later" ? "That didn’t go through. Try again in a minute." : "We can’t tell whether this one went. Look in the inbox before you try again." };
}
async function test(d: CampaignDeps, c: Caller, q: Q): Promise<TestAnswer> {
  const campaign = await campaignOf(c, q.id), { setup, ws } = c, brand = setup.brands.find((b) => b.id === campaign.brandId), domain = setup.domains.find((x) => x.id === brand?.domainId);
  const given = [...new Set((Array.isArray(q.to) ? q.to : [q.to]).filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 320)).filter(Boolean))];
  if (!given.length) throw invalid("Say who gets the test.");
  if (given.length > 10) throw new Fail("CRM_LIMIT", "Send a test to up to ten addresses.");
  if (!brand?.fromEmail || brand.archivedAt) throw invalid("Choose who it’s from first.");
  if (domain?.state !== "ready") throw invalid("Its domain isn’t ready yet. Finish that in Settings first.");
  // the database's own rule for what an address is
  const kept = await Promise.all(given.map((x) => ask<string>(d.admin.rpc("mkt_email", { p: x })))), good = [...new Set(kept.filter((x) => x !== null))], refused: TestAnswer["refused"] = given.filter((_, i) => !kept[i]).map((to) => ({ to, why: "That isn’t an email address." }));
  const [w, host, tenant, them, noes, as] = await Promise.all([
    worker(d), linkHost(d, ws, domain.id), ask<{ tenant: string | null }>(d.admin.from("mkt_settings").select("tenant").eq("workspace_id", ws).maybeSingle()).then((s) => s?.tenant),
    ask<{ id: number; email: string; first_name: string; last_name: string; attrs: Person["attrs"]; state: string }[]>(d.admin.from("mkt_contacts").select("id, email, first_name, last_name, attrs, state").eq("workspace_id", ws).in("email", good)),
    ask<{ email: string; reason: string | null }[]>(d.admin.from("crm_unsubscribes").select("email, reason").eq("workspace_id", ws).in("email", good)),
    isNumber(q.as, Number.MAX_SAFE_INTEGER) ? ask<ContactDetail>(c.db.rpc("mkt_contact", { p_ws: ws, p_id: q.as })).then((x) => x!.contact) : null,
  ]);
  const said = them?.length ? await ask<{ contact_id: number; brand_id: number; status: string }[]>(d.admin.from("mkt_consents").select("contact_id, brand_id, status").in("contact_id", them.map((x) => x.id))) ?? [] : [];
  /** from this brand; or for one company from any of them, when they've said nothing of this one */
  const left = (id: number): boolean => { const all = said.filter((x) => x.contact_id === id); return (all.find((x) => x.brand_id === brand.id)?.status ?? (setup.oneCompany && all.some((x) => x.status === "unsubscribed") ? "unsubscribed" : "")) === "unsubscribed"; };
  // (whoever makes these has often pressed Unsubscribe in one, to see that it works)
  const own = them?.some((x) => left(x.id)) ? (await loadMembers(d.admin, ws)).filter((m) => m.role !== "guest").map((m) => m.email) : [];
  const to = good.filter((email) => {
    const no = noes?.find((x) => x.email === email), one = them?.find((x) => x.email === email), state = one?.state, bounced = state === "bounced" || /^bounced?$/.test(no?.reason ?? "");
    const why = (no && !/^bounced?$/.test(no.reason ?? "")) || state === "complained" || state === "blocked" ? "They’ve unsubscribed from every email." : bounced ? "An earlier email to this address came back, so nothing is sent to it." : one && left(one.id) && !own.includes(email) ? "They’ve unsubscribed." : null;
    if (why) refused.push({ to: email, why });
    return !why;
  });
  if (!to.length) return { sent: [], refused };
  const post = mailer(d), { stop } = await service(d, w);
  if (stop || !post) throw new Fail("NOT_READY", stop ?? NO_AMAZON);
  if (!tenant) throw new Fail("NOT_READY", "Part of Kanbo’s own set-up for sending is missing. Ask Kanbo to look at it.");

  // its links go straight to their pages: only a campaign that's been scheduled has a list of them to count by
  const f = freezeEmail({ content: campaign, look: brand, fields: setup.fields, from: fromHeader(brand.fromName || brand.name, brand.fromEmail), replyTo: brand.replyTo, linkHost: host ?? new URL(d.env.appUrl).host, opens: false, utm: null }), frozen = untracked(f.frozen, f.links), keys = keysIn(frozen);
  const ready = await Promise.all(to.map(async (email): Promise<MailTo | null> => {
    const row = them?.find((x) => x.email === email), one = await addressed(d, frozen, keys, w.link_key, campaign.id, 0, as ?? { email, firstName: row?.first_name ?? "", lastName: row?.last_name ?? "", attrs: row?.attrs ?? {} });
    return one && { ...one, to: email };
  }));
  if (ready.some((x) => !x)) throw invalid("This email can’t be put together, and that’s for Kanbo to put right. Tell Kanbo which campaign it is.");
  // counted before it goes, and only once there's something to send
  const { month } = setup;
  if (!(await ask<boolean>(d.admin.rpc("mkt_svc_test", { p_ws: ws, p_count: to.length, ...when(d) })))) throw new Fail("CRM_LIMIT", month.sent + to.length > month.stopsAt ? "This month’s emails are used up, and tests are counted too. Ask Kanbo to raise the limit." : "That’s a hundred test emails today. Try again tomorrow.");
  const a = await post.send({ from: frozen.from, replyTo: frozen.replyTo, subject: `[Test] ${frozen.subject}`, html: frozen.html, text: frozen.text, tenant }, ready as MailTo[]);
  await noted(d, ws, c.userId, "sent a test", { campaign_id: campaign.id, detail: { people: to.length } });
  if ("unknown" in a) { d.warn("campaigns: a test, and no answer", a.unknown); throw unavailable("The sending service didn’t answer, so we can’t tell whether it went. Look in the inbox before you try again."); }
  const each = "all" in a ? to.map(() => a.all) : a.each, sent = to.filter((_, i) => each[i].verdict === "sent"), no = each.find((s) => s.verdict !== "sent");
  if (no) d.warn("campaigns: a test was refused", no.code);
  if (no && !sent.length) { const said = testSaid(no, domain.domain); if (said.all) throw invalid(said.why); }
  to.forEach((email, i) => { if (each[i].verdict !== "sent") refused.push({ to: email, why: testSaid(each[i], domain.domain).why }); });
  return { sent, refused };
}

// ---------- what the app can ask for ----------
/** For somebody on the phone who wants to choose what they get: their own page, as if they'd pressed the link in an email. */
async function preferencesLink(d: CampaignDeps, c: Caller, q: Q): Promise<{ url: string }> {
  const id = q.contactId;
  if (!isNumber(id, Number.MAX_SAFE_INTEGER)) throw invalid("Say who it’s for.");
  if (!(await ask(d.admin.from("mkt_contacts").select("id").eq("id", id).eq("workspace_id", c.ws).maybeSingle()))) throw notFound("That person isn’t here any more.");
  const url = choicesUrl(d.env.appUrl, await linkToken((await worker(d)).link_key, 0, id));
  await noted(d, c.ws, c.userId, "got the link to their choices", { contact_id: id });      // (whoever has it can choose for them)
  return { url };
}
const domainId = (q: Q): number => { if (!isNumber(q.id)) throw invalid("Say which domain."); return q.id; };
/** How often a whole workspace may. Looking at a domain, and changing one, take from the one call a second that everybody's sending shares; and whoever has the link to somebody's
 *  choices can say yes for them, so it's for the few who ring up. */
const LOOKS: Often = { most: 150, seconds: 600, words: (m) => `That’s a lot of looks in a few minutes, and a change to the DNS can take an hour to show. Try again in ${m}.` };
const CHANGES: Often = { most: 20, seconds: 600, words: (m) => `That’s a lot of changes in a few minutes. Try again in ${m}.` };
const LINKS: Often = { most: 30, seconds: 86_400, words: () => "That’s 30 of these links today, the most there are in a day. The same page opens from the bottom of every email they’ve had." };
const ACTIONS: Record<string, { need: Can; often?: [string, Often]; run(d: CampaignDeps, c: Caller, q: Q): Promise<unknown> }> = {
  check: { need: "write", run: async (d, c, q) => (await lookOver(d, c, q.id)).answer },
  test: { need: "write", run: test },
  preferences_link: { need: "write", often: ["link", LINKS], run: preferencesLink },
  schedule: { need: "send", run: schedule },
  domain_add: { need: "admin", often: ["change", CHANGES], run: (d, c, q) => addDomain(d, c.ws, c.userId, q.domain) },
  domain_check: { need: "admin", often: ["look", LOOKS], run: (d, c, q) => checkDomain(d, c.ws, domainId(q), 10_000) },
  domain_remove: { need: "admin", often: ["change", CHANGES], run: (d, c, q) => removeDomain(d, c.ws, c.userId, domainId(q)) },
};
/** Somebody's own Canva: nobody else's is ever reached, so all that's asked first is whether they may write here. */
const CANVA: Record<string, (d: CampaignDeps, w: Whose, q: Q) => Promise<unknown>> = { canva: canvaState, canva_start: canvaStart, canva_finish: canvaFinish, canva_designs: canvaDesigns, canva_design: canvaDesign, canva_export: canvaExport, canva_file: canvaFile };
/** The workspace, when they may write in it. For what's asked every few seconds: it doesn't read everything mkt_setup does. */
async function mayWrite(who: Who, ws: unknown): Promise<Uuid> {
  if (!isUuid(ws)) throw invalid("Say which workspace.");
  const open = await ask<unknown[]>(who.db.rpc("mkt_my_workspaces"));
  if (!open?.some((x) => (x && typeof x === "object" ? Object.values(x)[0] : x) === ws)) throw forbidden("Campaigns isn’t switched on here.");
  return ws;
}
export async function act(all: CampaignDeps, who: Who, q: Q): Promise<unknown> {
  const name = String(q.action ?? ""), d = rationed(all, 1.5 * WORK);
  if (name === "status" || name === "try") { await kanbosOwn(d, who.userId); return await status(d, name === "try"); }
  if (name === "pump") { await mayWrite(who, q.workspaceId); all.background(pump(all)); return null; }
  if (name === "canva_leave") return await canvaLeave(d, who.userId, q.workspaceId);      // (somebody who may not write here any more can still take their own away)
  if (Object.prototype.hasOwnProperty.call(CANVA, name)) { const w = { ws: await mayWrite(who, q.workspaceId), userId: who.userId }; return await CANVA[name](await canvaFor(d, w.userId), w, q); }
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) throw invalid("Kanbo doesn’t know that action.");
  const { need, often, run } = ACTIONS[name], c = await enter(d, who, q.workspaceId, need);
  if (often) await atMost(d, `${often[0]}:${c.ws}`, often[1]);
  return await run(d, c, q);
}

// ---------- for Kanbo's own admin ----------
const REGIONS: Record<string, string> = { "eu-west-2": "London", "eu-west-1": "Ireland" };
const PLANS: Record<string, string> = { NONE: "pay as you go", ESSENTIALS: "on the Essentials plan. That’s about half as much again as paying as you go: cancel it on the SES console’s “Pricing plan” page", PRO: "on the Pro plan", ENTERPRISE: "on the Enterprise plan" };
const HEARD = "Amazon tells us what bounces";
/** Is everything there? A line for each thing, with what to do when it isn't. `trying`: also send Amazon's test address one, and wait for its bounce. Canva's stands apart: nothing that's sent needs it. */
async function status(d: CampaignDeps, trying: boolean): Promise<AdminStatus> {
  const canva = canvaLine(d);
  const began = d.now().getTime(), w = await worker(d), post = mailer(d), lines: AdminLine[] = [], line = (ok: boolean | null, what: string, detail: string) => { lines.push({ ok, what, detail }); };
  const a: Reply<Account> | null = post && await accountNow(d, post, w, 0), s = a?.ok ? await setupNow(d, post!, w, 0) : null, unknown = "Not known until the key works.", busy = "Amazon didn’t answer. Try again in a minute.";
  const no = (r: { code: string }) => `Amazon turned it away (${r.code}). If the key was changed or deleted, put the new one in Supabase’s secrets, as SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY.`;
  if (!a) line(false, "Amazon’s key works", "There’s no key yet. The set-up file makes one, and it goes in Supabase’s secrets, as SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY.");
  else if (!a.ok) line(away(a) ? null : false, "Amazon’s key works", away(a) ? busy : no(a));
  else line(true, "Amazon’s key works", `${REGIONS[d.env.ses!.region] ?? d.env.ses!.region}${a.data.plan ? `, ${PLANS[a.data.plan] ?? a.data.plan}` : ""}.`);

  const may = "Amazon lets us write to everybody";
  if (!a?.ok) line(null, may, unknown); else {
    const { live, open, why, health, day, rate, used } = a.data, much = `${day === null ? "As many as we like" : `${num(day)} a day`}, ${num(Math.floor(rate))} a second. ${num(used)} sent in the last 24 hours.`;
    if (!live) line(false, may, "Not yet: our account is still in Amazon’s sandbox, which only takes test addresses. Ask for production access in the SES console, on the “Get set up” page.");
    else if (!open) line(false, may, why === "ACCOUNT_SUSPENDED" ? "Amazon has stopped our account. Open the SES console, read what they’ve written under “Reputation metrics”, and answer them there." : "Sending is paused in our account. Open the SES console, and switch it on under “Account dashboard”.");
    else if (health !== "healthy") line(false, may, `It still sends, but Amazon is looking into our account. Open the SES console, read what they’ve written under “Reputation metrics”, and answer them there. ${much}`);
    else line(rate > 0, may, much);
  }

  const parts = "What Kanbo needs at Amazon is there";
  if (!s) line(null, parts, a?.ok === false && !away(a) || !a ? unknown : busy); else if (!s.ok) line(away(s) ? null : false, parts, away(s) ? busy : no(s));
  else if (!s.data.there) line(false, parts, `“${CONFIGURATION_SET}” isn’t there. Run the set-up file, campaigns_amazon.yaml, in ${REGIONS[d.env.ses!.region] ?? d.env.ses!.region}.`);
  else line(s.data.events, parts, s.data.events ? `“${CONFIGURATION_SET}”, with bounces, spam reports and refusals switched on.` : `“${CONFIGURATION_SET}” is there, but doesn’t pass on every bounce, spam report and refusal. Run the set-up file again.`);

  const links = "The address for links answers", host = hostOf(d.env.linkHost);
  if (!host) line(false, links, "There isn’t one yet. Add a domain for links to Kanbo’s project in Vercel, then put its name in Supabase’s secrets, as CAMPAIGN_LINK_HOST.");
  else if (!(await answers(d, host))) line(false, links, `${host} doesn’t. Is it in Kanbo’s project in Vercel, with its DNS record, and is campaign-events deployed?`);
  else if (!(await unsubscribes(d, host, w.link_key, 0))) line(false, links, `${host} does, but a mail app’s own “Unsubscribe” button doesn’t get through. In Vercel’s Firewall, switch Attack Mode and Bot Protection off, or let /e/ past them.`);
  else line(true, links, host);

  const heard = w.last_event_at ? Date.parse(w.last_event_at) : null, all = a?.ok && a.data.open && s?.ok && s.data.there && s.data.events;
  if (trying && post && all) lines.push(await bounceComes(d, post, w, began + 2 * MINUTE));
  else if (trying) line(null, HEARD, "Not tried: something above has to be put right first.");
  else if (heard === null) line(null, HEARD, "Not tried yet. Press “Try everything”.");
  else line(d.now().getTime() - heard < 30 * DAY ? true : null, HEARD, `The last we heard was on ${dayOf(heard)} at ${timeOf(heard)}.${d.now().getTime() - heard < 30 * DAY ? "" : " Press “Try everything”."}`);
  // whatever nobody was being sent to for is over
  if (trying && lines.every((l) => l.ok) && Date.parse((await worker(d)).wait_until ?? "") > d.now().getTime()) { await ask(d.admin.rpc("mkt_svc_wait", { p_until: null, p_why: null })); line(true, "Sending goes on", "It was waiting, and everything works again."); }
  return { lines, eventsUrl: `${d.env.eventsUrl}/sns/${w.events_key}`, canva: await canva };
}
/** One to an address of Amazon's that always bounces, which costs our good name nothing, and then wait until its bounce is here (the answer has to be back in two and a half minutes, or nobody gets it). */
async function bounceComes(d: CampaignDeps, post: Mailer, w: Worker, until: number): Promise<AdminLine> {
  const line = (ok: boolean | null, detail: string): AdminLine => ({ ok, what: HEARD, detail });
  const from = (await ask<{ domain: string; workspace_id: Uuid }[]>(d.admin.from("mkt_domains").select("domain, workspace_id").eq("state", "ready").not("workspace_id", "is", null).order("checked_at", { ascending: false }).limit(1)))?.[0];
  const tenant = from && (await ask<{ tenant: string | null }>(d.admin.from("mkt_settings").select("tenant").eq("workspace_id", from.workspace_id).maybeSingle()))?.tenant;
  if (!from || !tenant) return line(null, "It needs one brand’s domain that’s ready, because a test has to come from somewhere. Add one under Campaigns, Settings, then press this again.");
  const token = await linkToken(w.link_key, 0, 0), at = d.now().getTime();
  const r = await post.send({ from: fromHeader("Kanbo", `test@${from.domain}`), replyTo: null, subject: "A test bounce", html: "<p>A test bounce</p>", text: "A test bounce", tenant }, [{ to: bouncesFor(0), values: {}, unsubscribe: `${d.env.appUrl}/unsubscribe?m=${token}`, tags: { campaign: "0", contact: "0" } }]);
  const bad = "unknown" in r ? { verdict: "unknown", code: r.unknown } : "all" in r ? r.all : r.each[0].verdict === "sent" ? null : r.each[0];
  if (bad) return line(bad.verdict === "unknown" ? null : false, bad.verdict === "unknown" ? "Amazon didn’t answer when we sent the test. Try again in a minute." : `Amazon wouldn’t send the test from ${from.domain} (${bad.code}).`);
  while (d.now().getTime() < Math.min(until, at + 90_000)) {
    await d.sleep(2_000);
    const now = (await worker(d)).last_event_at;
    if (now && now !== w.last_event_at) { const took = Math.max(1, Math.round((d.now().getTime() - at) / 1000)); return line(true, `The test bounce came back in ${took === 1 ? "a second" : `${took} seconds`}.`); }
  }
  return line(false, `The test bounce hasn’t come back in ${Math.round((d.now().getTime() - at) / 1000)} seconds, so nobody would be stopped when real ones do. In Amazon’s SNS, the subscription of “kanbo-campaigns-events” should say Confirmed. If it doesn’t, deploy campaign-events with --no-verify-jwt, then make the subscription again.`);
}

// ---------- another system brings people ----------
export interface DoorSaid { status: number; body: Record<string, unknown>; headers?: Record<string, string> }
const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const SAYS = ["email", "first", "last", "at", "no", "was", "attrs"];
const isRow = (x: unknown): x is Q => !!x && typeof x === "object" && !Array.isArray(x);
/** However their system writes it. In doubt it's a no: one that isn't understood would be a yes. */
const isNo = (v: unknown): boolean => (typeof v === "string" ? !/^\s*(false|no|n|off|0)?\s*$/i.test(v) : typeof v === "object" ? v !== null && Object.keys(v).length > 0 : !!v);
/** Only words, numbers and ticks, and no text the database can't take: whatever's wrong with one row, it stops nobody else's. */
function plainRow(x: unknown): Q {
  const r = isRow(x) ? x : {}, plain = (o: unknown): Q => Object.fromEntries(Object.entries(isRow(o) ? o : {}).filter(([, v]) => /^(?:string|number|boolean)$/.test(typeof v)).map(([k, v]) => [sound(k), typeof v === "string" ? sound(v) : v]));
  return { ...plain(r), no: isNo(r.no), attrs: plain(r.attrs) };
}
/** Nobody new comes in while it's switched off, or through a brand that's archived. Null: it's open, so it was the day's limit. */
async function shut(d: CampaignDeps, ws: Uuid, brand: number): Promise<string | null> {
  const [s, b] = await Promise.all([ask<{ enabled: boolean }>(d.admin.from("mkt_settings").select("enabled").eq("workspace_id", ws).maybeSingle()), ask<{ archived_at: IsoTime | null }>(d.admin.from("mkt_brands").select("archived_at").eq("id", brand).maybeSingle())]);
  const why = !s?.enabled ? "Campaigns is switched off in this workspace" : b?.archived_at ? "The brand this key is for has been archived" : null;
  return why && `${why}, so nobody new was taken. Whoever has unsubscribed was.`;
}
/** Their key, then up to 1,000 people. Sending the same again changes nothing. `read`: the body, null when it's too big; not even looked at without a key that works. */
export async function door(d: CampaignDeps, authorization: string | null, read: () => Promise<string | null>): Promise<DoorSaid> {
  const no: DoorSaid = { status: 401, body: { error: "UNAUTHORIZED", message: "That key isn’t one of Kanbo’s, or it has been turned off. Send it as “Authorization: Bearer” and the key." } };
  const big: DoorSaid = { status: 413, body: { error: "TOO_BIG", message: "Send up to 1,000 people at a time, and at most 1 MB." } };
  const later = (status: 429 | 503, message: string, seconds: number): DoorSaid => ({ status, body: { error: status === 429 ? "LIMIT" : "UNAVAILABLE", message }, headers: { "Retry-After": String(Math.max(1, Math.ceil(seconds))) } });
  const key = /^Bearer\s+(kmk_[0-9a-f]{40})\s*$/i.exec(authorization ?? "")?.[1];
  if (!key) return no;
  const hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key.toLowerCase())));
  try {
    const them = await ask<{ id: number; workspace_id: Uuid; brand_id: number }>(d.admin.from("mkt_sources").select("id, workspace_id, brand_id").eq("secret_hash", hash).eq("kind", "door").is("off_at", null).maybeSingle());
    if (!them) return no;
    const go = await hit(d.admin, `${KEY_PREFIX}mkt-door:${them.id}`, { max: 60, windowSec: 60, now: d.now().getTime() });
    if (!go.allowed) return later(429, "That’s more than 60 times in a minute. Wait a moment, then go on.", go.retryAfter);
    const raw = await read();
    if (raw === null) return big;
    let q: { contacts?: unknown } | null = null;
    try { q = JSON.parse(raw); } catch { /* below */ }
    if (!q || typeof q !== "object" || !Array.isArray(q.contacts)) return { status: 400, body: { error: "INVALID", message: "Send JSON like this: {\"contacts\": [{\"email\": \"ada@acme.example\", \"first\": \"Ada\"}]}." } };
    if (q.contacts.length > 1_000) return big;
    // (a word we don't know may be their way of saying no)
    const odd = q.contacts.flatMap((x) => (isRow(x) ? Object.keys(x) : [])).find((k) => !SAYS.includes(k));
    if (odd !== undefined) return { status: 400, body: { error: "INVALID", message: `Kanbo doesn’t know “${cut(sound(odd), 40)}”, so nobody was taken. Each person can have email, first, last, at, no, was and attrs.` } };
    const not = q.contacts.length ? await ask<number>(d.admin.rpc("mkt_svc_door", { p_secret_hash: hash, p_rows: q.contacts.map(plainRow), ...when(d) })) : 0;
    const now = d.now().getTime(), why = not === null ? await shut(d, them.workspace_id, them.brand_id) : null;
    if (why) return { status: 403, body: { error: "OFF", message: why } };
    if (not === null) return later(429, "Not all of these were taken: at most 2,000 new people a day can come this way, and there’s room for 500,000 in all. Send the same again tomorrow. Nobody is added twice.", (Math.ceil((now + 1) / DAY) * DAY - now) / 1000 + 60);
    return { status: 200, body: { received: q.contacts.length, not_addresses: not } };
  } catch (e) {
    if (e instanceof Fail && e.code === "CRM_FORBIDDEN") return no;
    if (e instanceof Fail && e.code === "CRM_LIMIT") return later(429, e.message, DAY / 1000);
    d.warn("campaigns: a system couldn't bring people", nameOf(e));
    return later(503, "Kanbo couldn’t take these just now. Send the same again in a minute. Nobody is added twice.", 60);
  }
}

// ---------- who's let in ----------
export interface Front { deps: CampaignDeps; /** what the clock has to bring; empty lets nobody in */ cronSecret: string; /** who's signed in with this, and the database as they see it */ person(authorization: string): Promise<Who | null> }
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
export function front(f: Front): (req: Request) => Promise<Response> {
  const d = f.deps, plain = (b: unknown, status: number, more: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...more } }), json = (b: unknown, status = 200) => plain(b, status, CORS);
  return async (req) => {
    const url = new URL(req.url), action = url.searchParams.get("action");
    try {
      if (action === "in") {
        // no word to browsers here, not even to say no: a key that's in a web page is everybody's
        if (req.method !== "POST") return plain({ error: "METHOD", message: "Send the people with POST." }, 405, { Allow: "POST" });
        const said = await door(d, req.headers.get("authorization"), () => text(req, 1_000_000));
        return plain(said.body, said.status, said.headers);
      }
      if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
      if (action === "ping") return json({ ok: true });
      if (action === "tick") {
        if (req.method !== "POST" || !f.cronSecret || !constantTimeEqual(req.headers.get("x-cron-secret") ?? "", f.cronSecret)) return json({ error: "UNAUTHORIZED", message: "Not allowed." }, 401);
        d.background(tick(d));
        return json({ ok: true }, 202);
      }
      // Canva sends people's browsers back here, and they bring nothing that says who they are
      if (req.method === "GET" && d.env.canva && url.pathname.endsWith("/callback")) return await canvaBack(d, url.searchParams);
      if (req.method !== "POST") return json({ error: "METHOD", message: "Not found." }, 404);
      const authorization = req.headers.get("authorization") ?? "", who = authorization ? await f.person(authorization) : null;
      if (!who) return json({ error: "UNAUTHORIZED", message: "You’ve been signed out. Reload the page and sign in again." }, 401);
      let q: unknown = null;
      try { q = JSON.parse(await text(req, 100_000) ?? ""); } catch { /* below */ }
      if (!q || typeof q !== "object" || Array.isArray(q)) throw invalid("That request couldn’t be read.");
      const said = await act(d, who, q as Q);
      if (!(said instanceof Response)) return json({ ok: true, result: said ?? null });
      for (const [k, v] of Object.entries(CORS)) said.headers.set(k, v);      // (a file, on its way through)
      return said;
    } catch (e) {
      const p = problem(e);
      // (where it happened, and what kind of thing: never its words, which can have somebody's address in them)
      if (p.surprise) d.warn("campaigns: failed", e instanceof Fail ? nameOf(e) : e instanceof Error ? `${e.name} at ${/\bat\s+(?:async\s+)?([\w.$<>]{1,60})/.exec(e.stack ?? "")?.[1] ?? "?"}` : "?");
      return json(p.body, p.status);
    }
  };
}
