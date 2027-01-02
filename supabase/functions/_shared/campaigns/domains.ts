// ============================================================
// KANBO CRM — Campaigns: the domains a brand's email comes from. Each is
// made with whoever carries our email, its records are shown for somebody
// to put in its DNS, and it's looked at until they're there. And once a
// day after that: a new web agency loses them, and email that isn't signed
// any more goes to spam.
//
// The danger here is somebody sending as a domain that isn't theirs. So a
// domain that's there already, and that we didn't make for this workspace,
// is refused: it may have been proved by somebody else.
// ============================================================
import { by, openFrom } from "../crm/server.ts";
import { loadMembers } from "../crm/serverDb.ts";
import { isPublicDomain, registrable } from "../crm/sync.ts";
import { ask, Fail, invalid, kanboEmail, mailer, nameOf, NO_AMAZON, noted, notFound, unavailable, type CampaignDeps, type DnsType } from "./deps.ts";
import type { DomainThere, Mailer } from "./ses.ts";
import type { DnsRecord, SendingDomain, Uuid } from "./types.ts";

interface Row { id: number; workspace_id: Uuid | null; domain: string; state: SendingDomain["state"]; made_at: string | null; records: DnsRecord[]; checked_at: string | null; created_at: string }
const COLUMNS = "id, workspace_id, domain, state, made_at, records, checked_at, created_at", MOST = 20;
const shown = (r: Row): SendingDomain => ({ id: r.id, domain: r.domain, state: r.state, records: r.records, checkedAt: r.checked_at, createdAt: r.created_at });

// ---------- what the world's DNS says ----------
const TYPES: Record<DnsType, number> = { CNAME: 5, MX: 15, TXT: 16 };
const bare = (host: string): string => host.trim().toLowerCase().replace(/\.+$/, "");
/** "\"v=DKIM1; \" \"p=…\"" → one line */
const words = (s: string): string => (/^\s*"/.test(s) ? [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1")).join("") : s).trim();
/** Two public services, over https. When the first has something, that's it; that there's nothing takes both of them. */
export const dnsOver = (fetchImpl: typeof fetch): CampaignDeps["dns"] => async (name, type) => {
  const from = async (at: string): Promise<string[] | null> => {
    try {
      const r = await fetchImpl(`${at}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(4_000) });
      const j = await r.json() as { Status?: number; Answer?: { type?: number; data?: string }[] };
      if (!r.ok || (j.Status !== 0 && j.Status !== 3)) return null;                   // (3: there's no such name)
      return (j.Answer ?? []).filter((a) => a.type === TYPES[type]).map((a) => (type === "TXT" ? words : bare)(String(a.data ?? "")));
    } catch { return null; }
  };
  const first = await from("https://cloudflare-dns.com/dns-query");
  if (first?.length) return first;
  const second = await from("https://dns.google/resolve");
  return second?.length ? second : first && second;
};

/** Without one, the big mail services turn away anybody who writes to 5,000 people or more. */
const policy = (domain: string): Omit<DnsRecord, "state"> => ({ type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", what: "policy", optional: true });
/** The TXTs at a name that are the same kind as this record: others there don't matter. */
const alike = (r: Pick<DnsRecord, "type" | "value">, there: string[]): string[] => { const kind = /^v=\w+/i.exec(r.value)?.[0].toLowerCase(); return r.type === "TXT" ? there.filter((x) => x.toLowerCase().startsWith(kind!)) : there; };
const plain = (s: string): string => s.toLowerCase().replace(/\s+|;\s*$/g, "");
/** Is it as we asked? A second MX or a second SPF spoils the first. */
const right = (r: Pick<DnsRecord, "type" | "value" | "what">, there: string[]): boolean => (r.type === "CNAME" ? there.includes(bare(r.value))
  : there.length === 1 && (r.type === "MX" ? there[0].split(/\s+/).pop() === bare(r.value) : r.what === "policy" ? plain(there[0]) === plain(r.value) : /\binclude:amazonses\.com\b/i.test(there[0])));
/** Each record we asked for, and what's there now. */
async function inDns(d: CampaignDeps, domain: string, wanted: Omit<DnsRecord, "state">[]): Promise<DnsRecord[]> {
  // the domain, and those it's a part of, up to the one they registered
  const labels = domain.split("."), zones = labels.slice(0, labels.length - registrable(domain).split(".").length + 1).map((_, i) => labels.slice(i).join("."));
  const one = async (r: Omit<DnsRecord, "state">): Promise<DnsRecord> => {
    const there = await d.dns(r.name, r.type);
    if (!there) return { ...r, state: "unknown" };
    const now = alike(r, there);
    if (now.length) return right(r, now) ? { ...r, state: "found" } : { ...r, state: "wrong", found: now.join(", ").slice(0, 300) };
    if (r.what === "policy") {
      // the policy of the domain it's part of counts for it too
      for (const z of zones.slice(1)) {
        const up = await d.dns(`_dmarc.${z}`, "TXT");
        if (!up) return { ...r, state: "unknown" };
        if (alike(r, up).length) return { ...r, state: "wrong", found: alike(r, up)[0].slice(0, 300) };
      }
      return { ...r, state: "missing" };
    }
    // the commonest mistake: their DNS adds the domain to the end of each name by itself, so it's in there twice
    for (const z of zones) if (right(r, alike(r, await d.dns(`${r.name}.${z}`, r.type) ?? []))) return { ...r, state: "wrong", found: `${r.name}.${z}` };
    return { ...r, state: "missing" };
  };
  return await Promise.all(wanted.map(one));
}

// ---------- where it stands ----------
/** Ready takes everything. Once it's been ready, only what makes its email go to spam stops it: a passing doubt at either end doesn't. */
function stateOf(was: Row["state"], there: DomainThere, records: DnsRecord[]): Row["state"] {
  const signs = records.filter((r) => r.what === "signature"), gone = signs.length > 0 && signs.every((r) => r.state === "missing" || r.state === "wrong");
  if (was === "waiting") return there.verified && there.signature === "ok" && there.bounces === "ok" ? "ready" : "waiting";
  if (was === "broken") return there.verified && there.signature === "ok" && !gone ? "ready" : "broken";
  return !there.verified || there.signature === "failed" || there.signature === "waiting" || gone ? "broken" : "ready";
}
/** What a person is told when it wouldn't. Its own word for why is for the log. */
function refused(d: CampaignDeps, r: { status: number; code: string }): Fail {
  d.warn("campaigns: a domain", r.code);
  return unavailable(r.status === 0 || r.status === 429 || r.status >= 500 ? "The sending service isn’t answering. Try again in a minute." : "The sending service refused that. Ask Kanbo to look at it.");
}
const taken = (): Fail => invalid("That domain, or one it’s part of, is already set up with Kanbo somewhere else. If it’s yours, ask Kanbo to look at it.");
const gone = (): Fail => notFound("That domain isn’t here any more.");
const post = (d: CampaignDeps): Mailer => { const m = mailer(d); if (!m) throw new Fail("NOT_READY", NO_AMAZON); return m; };
const drop = (d: CampaignDeps, id: number) => ask(d.admin.from("mkt_domains").delete().eq("id", id));

/** The workspace's own name there: a complaint about one customer's email mustn't stop another's. */
export async function tenantOf(d: CampaignDeps, m: Mailer, ws: Uuid): Promise<{ name: string; id: string }> {
  const read = async () => (await ask<{ tenant: string | null }>(d.admin.from("mkt_settings").select("tenant").eq("workspace_id", ws).maybeSingle()))?.tenant;
  let name = await read();
  if (!name) {
    await ask(d.admin.from("mkt_settings").update({ tenant: `ws-${crypto.randomUUID().replaceAll("-", "").slice(-12)}` }).eq("workspace_id", ws).is("tenant", null));
    name = await read();
  }
  if (!name) throw new Fail("CRM_FORBIDDEN", "Campaigns isn’t switched on here.");
  const t = await m.tenant(name);
  if (!t.ok) throw refused(d, t);
  return { name, id: t.data.id };
}
async function unmake(d: CampaignDeps, m: Mailer, row: Row): Promise<void> {
  const r = await m.removeDomain(row.domain, await tenantOf(d, m, row.workspace_id!));
  if (!r.ok) throw refused(d, r);
}

/** The first time its records are known here, nobody has been shown them yet. So when they're in its DNS all the same, they were put there for somebody who had it with Kanbo before (we can't
 *  count on a domain getting new ones), and whoever has typed its name hasn't proved a thing. Unless that was this same workspace. */
async function leftBehind(d: CampaignDeps, m: Mailer, row: Row, records: DnsRecord[]): Promise<void> {
  const signs = records.filter((r) => r.what === "signature");
  if (row.state !== "waiting" || row.records.length || !signs.length || signs.some((r) => r.state === "missing" || r.state === "wrong")) return;
  const had = (await ask<{ workspace_id: Uuid }[]>(d.admin.from("mkt_log").select("workspace_id").eq("what", "removed a domain").eq("detail->>domain", row.domain).order("id", { ascending: false }).limit(1)))?.[0];
  if (had?.workspace_id === row.workspace_id) return;
  await unmake(d, m, row); await drop(d, row.id);
  if (signs.some((r) => r.state === "unknown")) throw unavailable(`We couldn’t look up the DNS of ${row.domain} just now. Try again in a minute.`);
  throw invalid(`${row.domain} has Kanbo’s records in its DNS already, from somebody else’s time with us. If it’s yours, take out the three that point to ${signs[0].value.split(".").slice(1).join(".")}, wait an hour, then add it again.`);
}
/** Keep what was found. Whoever turned it from one state to another is the only one to say so. */
async function save(d: CampaignDeps, m: Mailer, row: Row, to: { records: DnsRecord[]; state: Row["state"] }): Promise<Row> {
  await leftBehind(d, m, row, to.records);
  const wrote = await ask<Row[]>(d.admin.from("mkt_domains").update({ ...to, checked_at: d.now().toISOString() }).eq("id", row.id).eq("state", row.state).select(COLUMNS));
  if (wrote?.length) { if (row.state === "ready" && to.state === "broken") await tell(d, wrote[0]); return wrote[0]; }
  const now = await ask<Row>(d.admin.from("mkt_domains").select(COLUMNS).eq("id", row.id).maybeSingle());
  if (now) return now;                                                    // somebody else looked in the same moment
  await unmake(d, m, row).catch((e) => d.warn("campaigns: a domain that was removed", nameOf(e)));      // (it was removed while we looked, and looking may have made it again)
  throw gone();
}
/** How it is there and in the DNS. What's still to do there is done on the way. */
async function look(d: CampaignDeps, m: Mailer, row: Row): Promise<Row> {
  const see = async (): Promise<DomainThere> => {
    const r = await m.domain(row.domain), had = !r.ok && r.code === "NOT_THERE" ? await m.addDomain(row.domain) : r;      // ours, and not there: it never arrived, or somebody tidied up
    if (!had.ok) throw refused(d, had);
    return had.data;
  };
  const finish = async (todo: DomainThere["todo"]) => { const r = await m.finishDomain(row.domain, await tenantOf(d, m, row.workspace_id!), todo); if (!r.ok) throw refused(d, r); };
  let there = await see();
  if (there.todo.length) { await finish(there.todo); there = await see(); }
  const records = await inDns(d, row.domain, [...there.records, policy(row.domain)]), state = stateOf(row.state, there, records);
  if (state === "ready" && row.state !== "ready") await finish([]);       // joined to this workspace for certain, before the first email
  return await save(d, m, row, { records, state });
}
/** Make it there, unless somebody else has. The rest of the setting up goes on after the answer: it's the records they're waiting for. */
async function begin(d: CampaignDeps, m: Mailer, row: Row): Promise<Row> {
  if (!row.made_at) {
    const there = await m.domain(row.domain);
    // (a colleague who's adding it too may have made it just now)
    if (there.ok ? !(await ask<Row>(d.admin.from("mkt_domains").select(COLUMNS).eq("id", row.id).maybeSingle()))?.made_at : there.code !== "NOT_THERE") {
      await ask(d.admin.from("mkt_domains").delete().eq("id", row.id).is("made_at", null));
      throw there.ok ? taken() : refused(d, there);
    }
    // written down first: if everything stops here, it must never look like a stranger's
    if (!there.ok) await ask(d.admin.from("mkt_domains").update({ made_at: d.now().toISOString() }).eq("id", row.id));
  }
  const made = await m.addDomain(row.domain);
  if (!made.ok) {
    if (made.status >= 400 && made.status < 500) { await drop(d, row.id); throw refused(d, made); }
    d.warn("campaigns: a domain", made.code);
    throw unavailable("It’s in your list, but the sending service didn’t answer. Press “Check again” there in a minute.");
  }
  const now = await save(d, m, row, { records: await inDns(d, row.domain, [...made.data.records, policy(row.domain)]), state: row.state });
  d.background(look(d, m, now).catch((e) => d.warn("campaigns: a domain wasn't finished", nameOf(e))));      // (whatever's left, the next look does)
  return now;
}

// ---------- what an admin asks for ----------
/** "https://www.News.Northwind.example/" → "news.northwind.example" */
export function cleanDomain(text: unknown): string {
  const t = String(text ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^[^@/]*@/, "").replace(/^www\./, "").replace(/[/?#:].*$/, "").replace(/\.+$/, "");
  // (nobody owns "co.uk", and whoever put it in would keep everybody else's out)
  if (t.length > 200 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(t) || /^(co|com|org|net|ac|gov|edu|ltd|plc|sch|nhs|police|mod|me|or|ne|go)\.[a-z]{2}$/.test(t)) throw invalid("That isn’t a domain. It looks like news.northwind.example.");
  if (isPublicDomain(t)) throw invalid(`Nobody can send newsletters from ${t}. Use your own website’s domain.`);
  return t;
}
async function everyDomain(d: CampaignDeps): Promise<Row[]> {
  const all: Row[] = [];
  for (let page: Row[] = [], n = 0; !n || page.length === 1000; n++) { page = await ask<Row[]>(d.admin.from("mkt_domains").select(COLUMNS).order("id").range(n * 1000, n * 1000 + 999)) ?? []; all.push(...page); }
  return all;
}
export async function addDomain(d: CampaignDeps, ws: Uuid, who: Uuid, text: unknown): Promise<SendingDomain> {
  const domain = cleanDomain(text), m = post(d), all = await everyDomain(d), same = all.find((x) => x.domain === domain), here = () => new Fail("CRM_UNIQUE", `${domain} is here already.`);
  if (same?.workspace_id === ws) { if (same.records.length) throw here(); return shown(await begin(d, m, same)); }      // the first try stopped half way
  if (all.some((x) => x.workspace_id && x.workspace_id !== ws && (x.domain === domain || x.domain.endsWith(`.${domain}`) || domain.endsWith(`.${x.domain}`)))) throw taken();
  if (all.filter((x) => x.workspace_id === ws).length >= MOST) throw new Fail("CRM_LIMIT", `That’s ${MOST} domains, which is the most. Remove one you don’t use first.`);
  if (same) await letGo(d, m, same);                                      // a workspace that has closed had it
  let row: Row | undefined;
  try { row = (await ask<Row[]>(d.admin.from("mkt_domains").insert({ workspace_id: ws, domain }).select(COLUMNS)))?.[0]; }
  catch (e) { if (e instanceof Fail && e.why === "23505") throw here(); throw e; }      // somebody added it in the same moment
  const now = await begin(d, m, row!);
  await noted(d, ws, who, "added a domain", { detail: { domain } });
  return shown(now);
}
async function mine(d: CampaignDeps, ws: Uuid, id: number): Promise<Row> {
  const row = await ask<Row>(d.admin.from("mkt_domains").select(COLUMNS).eq("id", id).eq("workspace_id", ws).maybeSingle());
  if (!row) throw gone();
  return row;
}
/** `fresh`: one that was looked at less than this many ms ago is as good. */
export async function checkDomain(d: CampaignDeps, ws: Uuid, id: number, fresh = 0): Promise<SendingDomain> {
  const row = await mine(d, ws, id);
  return shown(fresh && row.checked_at && d.now().getTime() - Date.parse(row.checked_at) < fresh ? row : await (row.made_at ? look : begin)(d, post(d), row));
}
/** There first, then here: the other way round, what's left there could never be added again. */
export async function removeDomain(d: CampaignDeps, ws: Uuid, who: Uuid, id: number): Promise<SendingDomain> {
  const row = await mine(d, ws, id), brands = await ask<{ id: number; name: string; archived_at: string | null }[]>(d.admin.from("mkt_brands").select("id, name, archived_at").eq("domain_id", id)) ?? [], using = brands.find((b) => !b.archived_at);
  if (using) throw invalid(`${using.name} is sent from it. Give it another domain first.`);
  const busy = brands.length ? await ask<{ name: string }[]>(d.admin.from("mkt_campaigns").select("name").in("brand_id", brands.map((b) => b.id)).in("status", ["scheduled", "sending", "paused"]).limit(1)) : [];
  if (busy?.length) throw invalid(`“${busy[0].name}” is still to go out from it. Stop it first.`);
  const m = row.made_at ? post(d) : null;
  if (m) await unmake(d, m, row);
  await ask(d.admin.from("mkt_brands").update({ domain_id: null, from_email: null }).eq("domain_id", id));
  await drop(d, id);
  // a page that was just looking at it may have made it again
  if (m) d.background((async () => { const r = await m.domain(row.domain); if (r.ok && !(await everyDomain(d)).some((x) => x.domain === row.domain)) await unmake(d, m, row); })().catch((e) => d.warn("campaigns: a domain that was removed", nameOf(e))));
  await noted(d, ws, who, "removed a domain", { detail: { domain: row.domain } });
  return shown(row);
}

// ---------- by itself ----------
/** The workspace closed. Once the owner has deleted it at Amazon too, anybody may add it. */
async function letGo(d: CampaignDeps, m: Mailer, row: Row): Promise<void> {
  const r = await m.domain(row.domain);
  if (r.ok) { await ask(d.admin.from("mkt_domains").update({ checked_at: d.now().toISOString() }).eq("id", row.id)); throw taken(); }
  if (r.code !== "NOT_THERE") throw refused(d, r);
  await drop(d, row.id);
}
/** It stopped by itself, and nothing on a page moves when that happens: so its owners and admins hear of it. */
async function tell(d: CampaignDeps, row: Row): Promise<void> {
  try {
    const team = (await loadMembers(d.admin, row.workspace_id!)).filter((p) => p.role === "owner" || p.role === "admin").map((p) => p.email);
    const ok = await kanboEmail(d, team, `Nothing is sent from ${row.domain} for now`, {
      heading: `Nothing is sent from ${row.domain} for now`,
      paragraphs: ["Something in its DNS has gone or changed, so mail services can’t tell any more that its email is really yours. Kanbo has stopped sending from it, before it’s treated as spam.", "Its records are in Settings, with what’s there now, and a message to pass on to whoever looks after your website. Campaigns from it are waiting, and go on by themselves once it’s back."],
      cta: { label: "See what’s missing", href: `${d.env.appUrl}/crm/campaigns/settings` },
    });
    if (!ok) d.warn("campaigns: a domain broke, and its team couldn't be told", String(row.id));
  } catch (e) { d.warn("campaigns: a domain broke, and its team couldn't be told", nameOf(e)); }
}
const HOUR = 3_600_000;
/** Those it's time for: ready once a day, broken and new ones each hour, and nobody waits for a record longer than a month. How many were looked at. */
export async function lookRound(d: CampaignDeps, ms = 20_000): Promise<number> {
  const m = mailer(d), until = by(d, ms), now = d.now().getTime(), ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
  if (!m) return 0;
  const open = await openFrom(d, "mkt_domains");                           // (a team whose CRM is closed: its domains wait)
  const due = async (states: string[], hours: number, days = 36_500) => await ask<Row[]>(d.admin.from(open).select(COLUMNS).in("state", states).gt("created_at", ago(24 * days)).or(`checked_at.is.null,checked_at.lt.${ago(hours)}`).order("checked_at", { nullsFirst: true }).limit(100)) ?? [];
  const waiting = (await due(["waiting"], 1, 30)).filter((r) => now - Date.parse(r.created_at) < 72 * HOUR || now - Date.parse(r.checked_at ?? "") > 24 * HOUR);
  let n = 0, no = 0;
  for (const row of [...await due(["broken"], 1), ...await due(["ready"], 24), ...waiting]) {
    if (d.now() >= until || no >= 3) break;
    if (row.workspace_id && !row.made_at) continue;                       // (somebody has to press "Check again" on that one: it may turn out not to be theirs)
    try { await (row.workspace_id ? look : letGo)(d, m, row); n++; }
    catch (e) { if (!(e instanceof Fail && /^CRM_/.test(e.code))) { no++; d.warn("campaigns: a domain wasn't looked at", `${row.id}, ${nameOf(e)}`); } }
  }
  return n;
}
/** A campaign's domain, just before it starts, when it wasn't looked at this hour. Never in its way: when nobody answers, it goes by what's known. */
export async function lookFirst(d: CampaignDeps, campaign: number): Promise<void> {
  try {
    const m = mailer(d), c = m && await ask<{ brand_id: number | null }>(d.admin.from("mkt_campaigns").select("brand_id").eq("id", campaign).maybeSingle());
    const b = c?.brand_id && await ask<{ domain_id: number | null }>(d.admin.from("mkt_brands").select("domain_id").eq("id", c.brand_id).maybeSingle());
    const row = b && b.domain_id && await ask<Row>(d.admin.from("mkt_domains").select(COLUMNS).eq("id", b.domain_id).maybeSingle());
    if (row && row.workspace_id && row.made_at && !(d.now().getTime() - Date.parse(row.checked_at ?? "") < HOUR)) await look(d, m!, row);
  } catch (e) { d.warn("campaigns: a domain wasn't looked at", nameOf(e)); }
}
