// @vitest-environment node
// ============================================================
// KANBO CRM — Campaigns: who gets it, whatever happens and in whatever order. A workspace's day or two, made from a number: files that stop half way, another
// system's rows, people typed in, the CRM's own list, links in old emails, spam reports, addresses that change, somebody forgotten and imported again; campaigns
// made, paused, stopped, copied; rules and lists changed, a brand archived, all of it switched off and on; two clocks, a slow database, answers that get lost, and Amazon's bad days.
// Beside it, a memory of who said what and when, which knows nothing of how the database keeps any of that. Every email that leaves is held against it.
// STORMS=40 STORM_FROM=1000 makes others, and STORY=60 tells the last sixty things that happened before one goes wrong.
// ============================================================
import { afterAll, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { client } from "../crm/serverTestkit.ts";
import type { CampaignDeps } from "./deps.ts";
import { pump, tick } from "./send.ts";
import { campaignsDatabase, CampaignsWorld, studio, type Next } from "./testkit.ts";

type Any = any;
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, FRESH = 3 * SECOND, LATER = 1e15, EVERYONE = { everyone: true };

/** What was heard of an address. brands: which it's about. source: the import that said so; null: they did, on their own page.
 *  since: when we learned that it was about this address too, because somebody's address had changed. */
interface Fact { at: number; is: "yes" | "no" | "never" | "gone" | "dead" | "spam" | "listed" | "works"; brands?: number[]; source?: number | null; off?: number; since?: number; first?: Fact }
class Memory {
  facts = new Map<string, Fact[]>(); moves: { from: string; to: string; at: number; until: number }[] = []; here = new Set<string>(); undone = new Map<number, number>(); names = new Map<string, string>();
  constructor(readonly oneCompany: boolean) {}
  of = (a: string) => { let f = this.facts.get(a); if (!f) this.facts.set(a, f = []); return f; };
  /** Every address of the same person, as far as anybody knew at t. (ever: or at any time) */
  same(a: string, t = LATER, ever = false): string[] { const all = [a]; for (const x of all) for (const m of this.moves) if (ever || (m.at <= t && m.until > t)) for (const y of m.from === x ? [m.to] : m.to === x ? [m.from] : []) if (!all.includes(y)) all.push(y); return all; }
  /** Was it changed for another? */
  left(a: string, t = LATER): boolean { return this.moves.some((m) => m.at <= t && m.until > t && m.from === a); }
  /** One address points at one other: the last we were told. And whoever is back at an old one is there now. */
  move(from: string, to: string, at: number) {
    const them = [...new Set([...this.same(from), ...this.same(to)])], said = new Set(them.flatMap((a) => this.of(a)).filter((f) => ["no", "never", "spam"].includes(f.is) || (f.is === "yes" && f.source === null)).map((f) => f.first ?? f));
    for (const a of them) for (const f of said) if (!this.of(a).some((k) => k === f || k.first === f)) this.of(a).push({ ...f, since: at, first: f });
    for (const m of this.moves) if (m.from === from || m.from === to) m.until = Math.min(m.until, at); this.moves.push({ from, to, at, until: Infinity });
  }
  now(a: string): string { return this.same(a).find((x) => !this.left(x)) ?? a; }
  is(a: string, what: Fact["is"], t = LATER) { return this.of(a).some((f) => f.is === what && (f.since ?? f.at) <= t && !(f.off! <= t)); }
  about(a: string, t = LATER) { return this.same(a, t).flatMap((x) => this.of(x).filter((f) => (f.since ?? f.at) <= t).map((f) => ({ ...f, x }))); }
  tell(a: string) { return [...new Set(this.about(a).map((f) => `${f.x.split("@")[0]} ${new Date(f.at).toISOString().slice(5, 23)} ${f.is}${f.brands ? ` [${f.brands}]` : ""}${f.source === null ? " themselves" : ""}${f.off ? ` until ${new Date(f.off).toISOString().slice(5, 23)}` : ""}${f.since ? ` (heard ${new Date(f.since).toISOString().slice(5, 23)})` : ""}`))].join("; ") + this.moves.filter((v) => this.same(a).includes(v.to)).map((v) => `; ${v.from} → ${v.to} ${new Date(v.at).toISOString().slice(5, 23)}`).join(""); }
  /** The brands of separate companies that somebody has had to do with. */
  known(a: string): number[] { return [...new Set(this.about(a).filter((f) => (f.is === "yes" && !this.undone.has(f.source!)) || f.is === "no").flatMap((f) => f.brands ?? []))]; }
  /** When they last said yes themselves: to this brand, or to any. */
  own(a: string, t: number, brand?: number): number { return Math.max(-1, ...this.about(a, t).filter((f) => f.is === "yes" && f.source === null && (brand === undefined || f.brands!.includes(brand))).map((f) => f.at)); }
  /** Does a no to this brand still stand? */
  no(a: string, brand: number, t = LATER): boolean { const own = this.own(a, t, brand); return this.about(a, t).some((f) => f.is === "no" && f.brands!.includes(brand) && f.at >= own); }
  /** What's wrong with the address itself. */
  wrong(a: string, t = LATER): string | null {
    const all = this.about(a, t), any = this.own(a, t);
    if (all.some((f) => f.is === "never" || f.is === "gone")) return "never";
    if (all.some((f) => f.is === "spam" && f.at >= any)) return "spam";
    return all.some((f) => f.x === a && f.is === "dead" && f.at >= any && !all.some((w) => w.x === a && w.is === "works" && w.at >= f.at)) ? "dead" : null;
  }
  /** Why nothing may go to them from this brand, as of t. Null: it may. */
  why(a: string, brand: number, t = LATER): string | null {
    if (this.left(a, t)) return "changed";
    const all = this.about(a, t), own = this.own(a, t, brand), wrong = this.wrong(a, t);
    if (wrong === "never") return wrong;
    if (this.no(a, brand, t)) return "no";
    if (wrong) return wrong;
    if (all.some((f) => f.x === a && f.is === "listed" && !(f.off! <= t) && f.at >= own)) return "listed";
    return all.some((f) => f.x === a && f.is === "yes" && f.since === undefined && f.brands!.includes(brand) && !(this.undone.get(f.source!)! <= t)) ? null : "never agreed";
  }
}

interface Said { email: string; first?: string; no?: boolean; was?: string }
interface Source { id: number; kind: "file" | "door" | "hand"; means: "people" | "said_no" | "never" | "seen"; basis: boolean; brand: number | null; rest: Said[]; done: number; total: number; mine: boolean; since: number; off?: boolean }
/** closed: when somebody was told that it's stopped. not: only for whoever hasn't had this one. most: at most this many. */
interface Sent { id: number; brand: number; audience: (a: string) => boolean; closed: number | null; not: number | null; most: number; wrote: Map<number, string>; started?: number }

describe("whoever gets it", () => {
  let pg: Pg, used = 0;
  /** A database that goes by the storm's clock. Another after ten: PGlite runs out of room after some thousands of refusals. */
  const database = async () => {
    if (used++ % 10) return; await pg?.close(); pg = await campaignsDatabase("all");
    await pg.exec(`create function public.test_now() returns timestamptz language sql stable as $$ select current_setting('test.now')::timestamptz $$; select set_config('test.now', now()::text, false);
      do $$ declare f record; begin
        for f in select regexp_replace(case when p.prokind = 'f' then pg_get_functiondef(p.oid) end, '\\m(now|clock_timestamp)\\(\\)', 'public.test_now()', 'g') as sql from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^(mkt|crm)_' loop
          if f.sql ~ 'public\\.test_now' then execute f.sql; end if; end loop;
        for f in select format('alter table %s alter column %I set default public.test_now()', d.adrelid::regclass, a.attname) as sql from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
                  where d.adrelid::regclass::text ~ '^(mkt|crm)_' and pg_get_expr(d.adbin, d.adrelid) ~ '^(now|clock_timestamp)\\(\\)$' loop execute f.sql; end loop; end $$;`);
  };
  afterAll(async () => { await pg?.close(); });

  async function storm(seed: number) {
    let x = (seed * 2_654_435_761) >>> 0 || 1; const dice = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4_294_967_296; }, n = (most: number) => Math.floor(dice() * most), one = <T>(l: T[]): T => l[n(l.length)];
    const some = <T>(l: T[], most: number): T[] => { const from = [...l], out: T[] = []; for (let i = 1 + n(most); i > 0 && from.length; i--) out.push(from.splice(n(from.length), 1)[0]); return out; };
    const w = new CampaignsWorld("2026-12-30T16:00:00Z"), oneCompany = dice() < 0.6, s = await studio(pg, w, { oneCompany, floor: one([6, 12, 25, 100_000]), cap: one([15, 60, 100_000]) }), m = new Memory(oneCompany), story: string[] = [];
    const sources: Source[] = [], campaigns = new Map<number, Sent>(), had = new Map<number, { to: string; at: number }[]>(), lists = new Map<number, { who: Set<string> }>(), rules = new Map<number, string>(), archived = new Set<number>(), gone = new Set<string>(), away = new Set<string>(), tried = new Set<string>();
    let wrong: Error | null = null, checked = 0, off: number | null = null, second = 0, tests = 0; const caps = new Map<string, number>(), name = new Map<number, string>();
    const rows = async <T = Any>(sql: string, ...p: unknown[]) => { await pg.query("select set_config('test.now', $1, false)", [new Date(w.time).toISOString()]); return s.rows<T>(sql, ...p); }, iso = () => new Date(w.time).toISOString();
    /** Asks for something as somebody (null: the server), a moment after whatever came before. What came back, or the words they were refused with. Anything else is a fault. */
    const ask = async (who: string | null, fn: string, args: object): Promise<{ ok: boolean; got: Any }> => {
      look(); w.pass(1); await rows("select 1"); const r = await client(pg, who && s.people[who]).rpc(fn, args as Any);
      if (r.error && !/^CRM_[A-Z_]+ /.test(r.error.message)) throw new Error(`${fn} ${JSON.stringify(args)}: ${r.error.message}\n${story.slice(-12).join("\n")}`);
      story.push(`${iso().slice(5, 23)} ${who ?? "-"} ${fn} ${JSON.stringify(args)} → ${JSON.stringify(r.error?.message ?? r.data)}`.slice(0, process.env.STORY ? 9_999 : 300)); return { ok: !r.error, got: r.data };
    };
    const fail = (what: string): never => { throw wrong ??= new Error(`storm ${seed}: ${what}\n${story.slice(-Number(process.env.STORY ?? 30)).join("\n")}`); }, ws = { p_ws: s.ws };
    await rows("update profiles set is_admin = true where id = $1::uuid", s.people.cat);
    // (one worker and one clock for everybody: nothing of an earlier storm is left on its way)
    await rows("update mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused')"); await rows("update mkt_worker set token = null, lease_until = null, wait_until = null, last_campaign = 0, batches = '{}', amazon = null, told_at = null");
    const brands = [s.brand], brand = async (name: string) => { const r = await ask("ann", "mkt_save_brand", { ...ws, p_id: null, p: { name, domainId: s.domain, fromEmail: `${name.toLowerCase()}@${s.domainName}`, noneSaidNo: true } }); if (r.ok) brands.push(r.got); }; await brand("Acme");
    const addresses = Array.from({ length: 34 }, (_, i) => `p${i}@acme.example`);
    const all = () => [...m.here], who = () => (dice() < 0.85 && m.here.size ? one(all()) : one(addresses)), id = async (a: string) => (await rows("select id from mkt_contacts where workspace_id = $1::uuid and email = $2", s.ws, a))[0]?.id;

    // ---------- what's said, to the database and to the memory ----------
    const half = (noes: boolean, brand: number | null) => sources.filter((f) => f.kind === "file" && !f.off && f.done < f.total && (f.means === "said_no" || f.means === "never" || (!noes && (f.brand ?? brand) === brand)));
    // (a no that still stands isn't written down again: its time is that of the first)
    const no = (a: string, at: number, about: number[] = oneCompany ? [...brands] : m.known(a)) => { const news = about.filter((b) => !m.no(a, b)); if (news.length) m.of(a).push({ at, is: "no", brands: news }); };
    /** A yes that isn't their own word: it counts when nothing was said before. For one company, whoever's no to any of its brands still stands has said no to this one too, unless they've come back to this very one. */
    const yes = (a: string, f: Source, at: number) => {
      if (m.left(a) || m.why(a, f.brand!) === "no" || m.of(a).some((k) => (k.is === "yes" || k.is === "no") && k.since === undefined && k.brands!.includes(f.brand!) && !m.undone.has(k.source!))) return;
      if (oneCompany && m.own(a, LATER, f.brand!) < 0 && brands.some((b) => m.why(a, b) === "no")) no(a, at, [f.brand!]); else m.of(a).push({ at, is: "yes", brands: [f.brand!], source: f.id });
    };
    const put = async (f: Source, given: Said[], room = Infinity) => {
      const at = w.time, them = new Map<string, { email: string; first?: string; no: boolean; was: string[] }>(); for (const r of given) { const a = r.email.trim().toLowerCase().replace("mailto:", ""), k = them.get(a); them.set(a, { ...r, email: a, no: !!r.no || !!k?.no || f.means === "said_no", was: [...(k?.was ?? []), ...(r.was ? [r.was] : [])] }); }
      for (const [a, r] of them) if (gone.has(a) || (!m.here.has(a) && (r.was.some((x) => gone.has(x)) || f.means === "seen" || (!r.no && f.means !== "never" && room-- < 1)))) them.delete(a);
      for (const [a, r] of them) { m.here.add(a); if (r.first) m.names.set(a, r.first); if (f.means === "never") m.of(a).push({ at, is: "never" }); if (r.was.some((x) => gone.has(x) && away.has(x))) { no(a, at); m.of(a).push({ at, is: "listed" }); } }
      const order = new Map((await rows<{ email: string; id: string }>("select email, id from mkt_contacts where workspace_id = $1::uuid", s.ws)).map((r) => [r.email, Number(r.id)])); for (const [a, k] of order) name.set(k, a);
      for (const [a, was] of [...them].flatMap(([a, r]) => r.was.map((x) => [a, x] as const)).sort(([p, x], [q, y]) => order.get(p)! - order.get(q)! || order.get(x)! - order.get(y)!)) if ((m.here.has(was) || !gone.has(was)) && !m.moves.some((v) => v.from === was && v.to === a && v.until === Infinity)) {
        m.here.add(was); for (const l of lists.values()) if (l.who.delete(was)) l.who.add(a); if (!m.names.get(a) && m.names.get(was)) m.names.set(a, m.names.get(was)!); m.move(was, a, at); }
      // (on the CRM's list at one address, and later at another: the last of them counts, wherever they are now)
      const listed = (a: string) => Math.max(-1, ...m.of(a).filter((k) => k.is === "listed" && !k.off).map((k) => k.at));
      for (const r of them.values()) for (const was of r.was) if (listed(was) > listed(r.email)) m.of(r.email).push({ at: listed(was), is: "listed", since: at });
      for (const [a, r] of them) if (r.no) no(a, at, oneCompany || f.brand === null ? undefined : [f.brand]);
      if (f.means === "people" && f.basis) for (const [a, r] of them) if (!r.no) yes(a, f, at);
    };
    const spell = (a: string) => (dice() < 0.8 ? a : one([a.toUpperCase(), ` ${a} `, `mailto:${a}`])), row = (): Said => {
      if (dice() < 0.12 && m.here.size) { const was = dice() < 0.8 ? m.now(one(all())) : one(addresses), email = dice() < 0.75 ? was.replace(/(\.\d+)?@/, `.${++second}@`) : m.now(one(all())); if (email !== was) return { email: spell(email), was, first: dice() < 0.3 ? "Ada" : "" }; }
      return { email: spell(who()), first: one(["", "Ada", "Bo"]), no: dice() < 0.1 };
    };
    const file = async (means: Source["means"], given: Said[], by = one(["ann", "bob"])) => {
      const about = means === "never" && dice() < 0.5 ? null : one(brands), basis = means === "people" && dice() < 0.9, r = await ask(by, "mkt_new_source", { ...ws, p: { kind: "file", means, brandId: about, name: `${means}.csv`, basis: basis ? "consent" : null, told: "", dated: null, rowsTotal: given.length } });
      if (!r.ok) return; const f: Source = { id: r.got, kind: "file", means, basis, brand: about, rest: given, done: 0, total: given.length, mine: by === "bob", since: w.time }; sources.push(f); await more(f, dice() < 0.5 ? given.length : 1 + n(given.length));
    };
    const more = async (f: Source, k: number) => {
      const part = f.rest.slice(0, k); if (!part.length) return; const args = { ...ws, p_source: f.id, p_from: f.done, p_rows: part }, r = await ask("bob", "mkt_import", args); if (!r.ok) return;
      await put(f, part); f.rest = f.rest.slice(k); f.done += part.length; if (dice() < 0.2) expect((await ask("bob", "mkt_import", args)).got).toEqual({ goOnFrom: f.done });      // (the same piece again: the answer was lost)
    };

    // ---------- campaigns ----------
    /** Every email Amazon has taken since we last looked: might it go, as far as anybody knew three seconds before? */
    function look() {
      for (; checked < w.amazon.sent.length; checked++) {
        const e = w.amazon.sent[checked], c = campaigns.get(Number(e.tags.campaign)); if (e.to.endsWith("@simulator.amazonses.com") || !c) continue;
        const then = e.at - FRESH, why = m.why(e.to, c.brand, then), said = `campaign ${c.id} (brand ${c.brand}) went to ${e.to} at ${new Date(e.at).toISOString()}`;
        // (or at any moment since: a file that was in for two thousandths of a second, and they were on their way)
        if (why !== null && [e.at, ...m.of(e.to).map((f) => f.at).filter((t) => t > then && t < e.at)].every((t) => m.why(e.to, c.brand, t) !== null)) fail(`${said}: ${why}. ${m.tell(e.to)}`);
        for (const d of had.get(c.id) ?? []) if (d.to === e.to || (m.same(e.to, then).includes(d.to) && !m.is(d.to, "dead", e.at))) fail(`${said}, and to ${d.to} at ${new Date(d.at).toISOString()}`);
        if (c.not !== null) for (const d of had.get(c.not) ?? []) if (d.at < c.started! && m.same(e.to, c.started!).includes(d.to) && !m.is(d.to, "dead")) fail(`${said}, for whoever hadn't had ${c.not}: they had, at ${d.to}`);
        if (c.closed !== null && e.at > c.closed + FRESH) fail(`${said}, and it was stopped at ${new Date(c.closed).toISOString()}`);
        if (off !== null && e.at > off + FRESH) fail(`${said}, while Campaigns was off`);
        for (const f of half(true, null)) if (e.at > f.since + FRESH) fail(`${said}, while ${f.means}.csv (${f.id}) was half in`);
        had.set(c.id, [...(had.get(c.id) ?? []), { to: e.to, at: e.at }]);
      }
    }
    const frozen = { from: `"Northwind Studio" <hello@${s.domainName}>`, replyTo: "team@northwind.example", subject: "News", html: "<p>Hi {{h0}}</p><a href=\"https://links.kanbo.test/e/u/{{k}}\">Unsubscribe</a>", text: "Hi {{t0}}\n\nhttps://links.kanbo.test/e/u/{{k}}", slots: ["{{first_name|there}}"], linkHost: "links.kanbo.test", opens: true };
    const make = async (copy?: Sent) => {
      const b = copy?.brand ?? one(brands), k = copy ? 9 : n(5), list = one([...lists.keys()]), rule = one([...rules.keys()]), name = rules.get(rule)!, l = lists.get(list)!, most = dice() < 0.1 ? 1 + n(12) : null;
      const audience = copy ? { include: [{ rules: { join: "and", items: [{ field: "$campaign", op: "not_got", value: String(copy.id) }] } }], exclude: [] } : k === 0 && l ? { include: [{ audience: list }], exclude: [] } : k === 1 && l ? { include: [EVERYONE], exclude: [{ audience: list }] } : k === 2 && name ? { include: [{ audience: rule }], exclude: [] } : { include: [EVERYONE], exclude: [] };
      const r = copy ? await ask("bob", "mkt_copy_campaign", { ...ws, p_id: copy.id, p_kind: "once" }) : null, made = await ask("bob", "mkt_save_campaign", { ...ws, p_id: r?.got ?? null, p: { name: "News", subject: "News", brandId: b, audience, most }, p_based_on: null }); if (!made.ok) return;
      const is = copy ? () => true : k === 0 && l ? (a: string) => l.who.has(a) : k === 1 && l ? (a: string) => !l.who.has(a) : k === 2 && name ? (a: string) => m.names.get(a) === name : () => true;
      const count = await ask("sue", "mkt_count", { ...ws, p_brand: b, p_audience: audience }); if (!count.ok) return;
      const may = all().filter((a) => is(a) && m.why(a, b) === null); if (!copy && (count.got.get > may.length || count.got.get < may.filter((a) => !heard(a)).length)) fail(`the page says that ${count.got.get} of brand ${b} get it, and it's ${may.length}: ${may}`);
      w.pass(n(3 * MINUTE)); const from = w.time + 2 * MINUTE + n(HOUR), said = await ask(null, "mkt_svc_schedule", { p_campaign: made.got.id, p_by: s.people.sue, p_based_on: made.got.updatedAt, p_frozen: frozen, p_links: [], p_expected: count.got.get, p_send_at: new Date(from).toISOString(), p_stop_at: new Date(from + (1 + n(4)) * 24 * HOUR).toISOString(), p_now: iso() }); if (!said.ok) return;
      campaigns.set(made.got.id, { id: made.got.id, brand: b, closed: null, not: copy?.id ?? null, most: most ?? 1e9, wrote: new Map(), audience: is });
    };
    /** As they're written down: exactly those the memory says, or the reason is one we know of. */
    const written = async (c: Sent, counts: Record<string, number>) => {
      c.wrote = new Map((await rows<{ id: string; email: string }>("select k.id, k.email from mkt_sends s join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1", c.id)).map((r) => [Number(r.id), r.email])); c.started = w.time;
      const got = new Set(c.wrote.values()), all_ = Object.values(counts).reduce((a, b) => a + b, 0); if (got.size !== Math.min(counts.ok ?? 0, c.most)) fail(`campaign ${c.id}: ${got.size} were written down, and it says ${JSON.stringify(counts)}`);
      const [f] = half(false, c.brand); if (f && f.since < w.time) fail(`campaign ${c.id} was made ready while ${f.means}.csv (${f.id}) was half in`);
      if (c.not === null) { for (const a of m.here) { const may = m.why(a, c.brand) === null && c.audience(a); if (may ? !got.has(a) && c.most === 1e9 && !heard(a) : got.has(a)) fail(`campaign ${c.id}, brand ${c.brand}: ${a} ${may ? "was left out" : `was written down (${m.why(a, c.brand)}, ${c.audience(a)})`}. ${m.tell(a)}`); }
        const them = all().filter(c.audience).length; if (them !== all_) fail(`campaign ${c.id} is for ${them}, and it says what becomes of ${all_}: ${JSON.stringify(counts)}`); }
    };
    /** Something they said at another address counts here too. A no always does. A yes of their own doesn't come along by itself (whoever tells us of a new address brings their own), so then the database may be the stricter of the two. */
    const heard = (a: string) => m.of(a).some((f) => f.since !== undefined);
    /** What the database would answer about everybody now, and what the memory does. */
    const agree = async () => {
      for (const r of await rows("select c.email, b.id as brand, mkt_why(c.moved_to, c.state, k.status, k.how, k.at, u.reason, u.at) as why from mkt_contacts c cross join mkt_brands b left join mkt_consents k on k.contact_id = c.id and k.brand_id = b.id left join crm_unsubscribes u on u.workspace_id = c.workspace_id and u.email = c.email where c.workspace_id = $1::uuid and b.workspace_id = $1::uuid", s.ws)) {
        const why = m.why(r.email, r.brand); if (why === null ? r.why !== "ok" && !heard(r.email) : r.why === "ok") fail(`${r.email}, brand ${r.brand}: the database says ${r.why}, and it's ${why}. ${m.tell(r.email)}${process.env.STORY ? `\nROWS ${JSON.stringify(await rows("select c.email, c.moved_to, c.state, k.brand_id, k.status, k.how, k.at, k.source_id from mkt_contacts c left join mkt_consents k on k.contact_id = c.id where c.workspace_id = $1::uuid and c.id = any (mkt_same(array[(select id from mkt_contacts where workspace_id = $1::uuid and email = $2)])) order by 1, 4", s.ws, r.email))}` : ""}`); }
    };

    // ---------- whatever can happen ----------
    const door = await ask("ann", "mkt_new_door", { ...ws, p_brand: s.brand, p_name: "Bookings", p_basis: "consent", p_told: "" }), hash = (await rows("select secret_hash from mkt_sources where id = $1", door.got.id))[0].secret_hash, doorway: Source = { id: door.got.id, kind: "door", means: "people", basis: true, brand: s.brand, rest: [], done: 0, total: 0, mine: false, since: 0 };
    const things: [number, () => Promise<unknown>][] = [
      [5, () => file("people", Array.from({ length: 2 + n(14) }, row))], [2, () => file("said_no", some(all(), 5).map((email) => ({ email: spell(email) })))], [1, () => file("never", some(all(), 2).map((email) => ({ email })))], [1, () => file("seen", some(all(), 6).map((email) => ({ email })))],
      [5, async () => { const f = one(half(false, one(brands))); if (f) await more(f, 1 + n(f.rest.length)); }],
      [2, async () => { const f = one(sources.filter((k) => !k.off)); if (!f) return; const r = await ask(f.mine && f.done < f.total ? "bob" : "ann", "mkt_undo_source", { ...ws, p_source: f.id }); if (r.ok) { f.off = true; m.undone.set(f.id, w.time); } }],
      [6, async () => { const given = Array.from({ length: 1 + n(6) }, row); if ((await ask(null, "mkt_svc_door", { p_secret_hash: hash, p_rows: given, p_now: iso() })).ok) await put(doorway, given, off === null && !archived.has(s.brand) ? Infinity : 0); }],
      [2, async () => { const b = one(brands), r = await ask("bob", "mkt_new_source", { ...ws, p: { kind: "hand", means: "people", brandId: b, name: "By hand", basis: "consent", told: "", dated: null } }); if (!r.ok) return; const f: Source = { ...doorway, id: r.got, kind: "hand", brand: b }, given = [row()]; if ((await ask("bob", "mkt_import", { ...ws, p_source: f.id, p_from: null, p_rows: given })).ok) { await put(f, given); sources.push(f); } }],
      [4, async () => { const b = dice() < 0.6 ? one(brands) : null, a = who(); if (!(await ask("bob", "mkt_say_no", { ...ws, p_emails: [spell(a)], p_brand: b })).ok || (gone.has(a) && b !== null)) return; if (b === null) listed([a]); if (!gone.has(a)) await put({ ...doorway, kind: "hand", means: "said_no", brand: b }, [{ email: a }]); }],
      [3, async () => { const a = who(); if ((await ask("ann", "crm_add_opt_outs", { ...ws, p_emails: [spell(a)] })).ok) listed([a]); }],
      [3, async () => { const a = one([...m.facts].filter(([, f]) => f.some((k) => (k.is === "listed" || k.is === "dead") && !k.off)).map(([k]) => k)); if (!a || !(await ask("ann", "crm_remove_opt_out", { ...ws, p_email: a })).ok) return;
        const l = m.of(a).find((f) => f.is === "listed" && !f.off); if (!l) { m.of(a).push({ at: w.time, is: "works" }); return; } l.off = w.time; if (m.here.has(a)) no(a, l.at); }],
      [6, async () => { const a = one(all()), k = a && await id(a); if (!k) return; const c = dice() < 0.8 ? one([...campaigns.values()].filter((c) => had.get(c.id)?.some((d) => d.to === a))) : undefined, scope = one(["brand", "one_click", "all"]), b = scope === "brand" && dice() < 0.4 ? one(brands) : null;
        if (!(await ask(null, "mkt_svc_unsubscribe", { p_campaign: c?.id ?? 0, p_contact: k, p_scope: scope, p_now: iso(), p_brand: b })).ok) return;
        if (scope === "all") { if (!oneCompany && c) no(a, w.time, [c.brand]); no(a, w.time); listed(m.same(a), true); } else no(a, w.time, b !== null ? [b] : !oneCompany && c ? [c.brand] : undefined); }],
      [4, async () => { const a = one(all().filter((k) => brands.some((b) => m.why(k, b) === "no"))) ?? one(all()), k = a && await id(a), b = one(brands); if (k && (await ask(null, "mkt_svc_back", { p_campaign: 0, p_contact: k, p_brand: b, p_now: iso() })).ok) m.of(m.now(a)).push({ at: w.time, is: "yes", brands: [b], source: null }); }],
      [2, async () => { const a = one(all()), k = a && await id(a); if (!k || !(await ask("ann", "mkt_forget", { ...ws, p_contact: k })).ok) return; const them = m.same(a), said = m.about(a).some((f) => f.is === "no" || f.is === "never" || f.is === "listed" || f.is === "spam"); for (const y of them) { m.of(y).push({ at: w.time, is: "gone" }); m.here.delete(y); gone.add(y); if (said) away.add(y); for (const l of lists.values()) l.who.delete(y); } }],
      [9, () => make()], [2, async () => { const c = one([...campaigns.values()]); if (c) await make(c); }],
      [7, async () => { const c = one([...campaigns.values()]), what = one(["pause", "pause", "go", "go", "go", "cancel", "draft"]); if (!c) return; const r = await ask(one(["ann", "sue"]), "mkt_stop", { ...ws, p_id: c.id, p_do: what }); if (r.ok) c.closed = what === "go" ? null : w.time; if (r.ok && what === "draft") campaigns.delete(c.id); }],
      [4, async () => { const c = one((await rows("select id from mkt_campaigns where workspace_id = $1::uuid and status = 'paused' and paused_why is not null order by id", s.ws))); if (c && (await ask("cat", "mkt_admin_go", { p_campaign: c.id })).ok) campaigns.get(c.id)!.closed = null; }],
      [3, async () => { const l = one([...lists.keys()]); if (!l) return; const a = who(), b = one([...lists.get(l)!.who]), r = await ask("bob", "mkt_audience_change", { ...ws, p_id: l, p_add: [], p_add_emails: [spell(a)], p_remove: b ? [Number(await id(b))] : [] }); if (r.ok) { if (m.here.has(a)) lists.get(l)!.who.add(m.now(a)); if (b) lists.get(l)!.who.delete(b); } }],
      [2, async () => { const r = one([...rules.keys()]), to = one(["Ada", "Bo"]); if ((await ask("bob", "mkt_save_audience", { ...ws, p_id: r, p_name: "Rules", p_kind: "rules", p_rules: { join: "and", items: [{ field: "first_name", op: "is", value: to }] } })).ok) rules.set(r, to); }],
      [1, async () => { const l = one([...lists.keys(), ...rules.keys()]); if (l && (await ask("bob", "mkt_delete_audience", { ...ws, p_id: l })).ok) { lists.delete(l); rules.delete(l); await audiences(); } }],
      [2, async () => { const b = one(brands), to = !archived.has(b); if ((await ask("ann", "mkt_save_brand", { ...ws, p_id: b, p: { archived: to } })).ok) { if (to) archived.add(b); else archived.delete(b); } }],
      [2, async () => { const to = off !== null; const [o] = await rows("select monthly_allowance as a, hard_cap as c from mkt_settings where workspace_id = $1::uuid", s.ws); if ((await ask("cat", "mkt_admin_set", { ...ws, p_enabled: to, p_allowance: o.a, p_hard_cap: o.c + (to ? 40 : 0) })).ok) off = to ? null : w.time; }],
      [1, async () => { const a = one(all()), k = a && await id(a); if (k) await ask("bob", "mkt_save_contact", { ...ws, p_id: k, p: { noTracking: dice() < 0.7 } }); }],
      [1, async () => { if (brands.length < 3) await brand("Later"); }], [1, async () => { const k = 1 + n(5); if ((await ask(null, "mkt_svc_test", { p_ws: s.ws, p_count: k, p_now: iso() })).got) tests += k; }],
    ], weight = things.reduce((a, [k]) => a + k, 0);
    // (the two clocks run side by side: what one of them does isn't cut in half by the other, or the memory would be behind the database)
    let last: Promise<unknown> = Promise.resolve(); const alone = <T>(go: () => Promise<T>): Promise<T> => { const mine = last.then(go); last = mine.catch(() => {}); return mine; };
    const anything = () => alone(async () => { let k = dice() * weight; for (const [much, go] of things) if ((k -= much) < 0) { await go(); return; } });
    // (separate companies: the CRM's list stops an address by itself. What a brand has heard is for when they're taken off it, unless it's about another address of theirs, or a yes they gave since)
    const listed = (them: string[], own = false) => { for (const a of them) { if (!own && m.here.has(a) && (oneCompany || m.same(a).length > 1 || m.of(a).some((f) => f.is === "yes" && f.source === null))) no(a, w.time); if (!m.is(a, "listed")) m.of(a).push({ at: w.time, is: "listed" }); } };
    const audiences = async () => {
      if (!lists.size) { const r = await ask("bob", "mkt_save_audience", { ...ws, p_id: null, p_name: "Regulars", p_kind: "list", p_rules: null }); if (r.ok) lists.set(r.got, { who: new Set() }); }
      if (!rules.size) { const r = await ask("bob", "mkt_save_audience", { ...ws, p_id: null, p_name: "Rules", p_kind: "rules", p_rules: { join: "and", items: [{ field: "first_name", op: "is", value: "Ada" }] } }); if (r.ok) rules.set(r.got, "Ada"); }
    };
    await audiences();

    // ---------- the two clocks, and a day at Amazon ----------
    let calm = false, deep = 0; const d = w.campaigns(pg), none = { data: null, error: { message: "TypeError: error sending request", code: "" } };
    const db: CampaignDeps = { ...d, admin: { from: d.admin.from.bind(d.admin), rpc: async (fn: string, args: Any) => {
      const bad = !calm && dice() < 0.05 ? one(["lost", "never"]) : null; if (bad === "never") return none; if (!calm && dice() < 0.05) { w.pass(n(25 * SECOND)); await anything(); } look(); await rows("select 1");
      const r = await (fn !== "mkt_svc_prepare" ? d.admin.rpc(fn, args) : alone(async () => {
        const got = await d.admin.rpc(fn, args), c = campaigns.get(args.p_campaign), g = got.data; if (g) story.push(`${iso().slice(5, 23)} prepare ${args.p_campaign} → ${JSON.stringify(g)}`); if (c && g?.counts && g.why !== "LATE" && g.why !== "AUDIENCE") await written(c, g.counts); return got; }));
      if (fn === "mkt_svc_claim") for (const p of r.data?.rows ?? []) tried.add(`${r.data.campaign} ${p.email}`); return bad ? none : r;
    } } as Any };
    const hear = async () => { for (const e of w.amazon.events.splice(0)) { if (!(await ask(null, "mkt_svc_event", { p_campaign: e.campaign, p_contact: e.contact, p_kind: e.kind, p_detail: e.detail, p_now: iso() })).ok || !e.contact || !m.here.has(e.to)) continue; if (e.kind === "dead" || e.kind === "held") m.of(e.to).push({ at: w.time, is: "dead" }); else { no(e.to, w.time); m.of(e.to).push({ at: w.time, is: "spam" }); listed(m.same(e.to), true); } } };
    for (let i = 0; i < 4; i++) w.amazon.bounces.set(one(addresses), i ? "complaint" : "dead");
    w.amazon.during = async () => {
      if (calm) return; if (deep++ < 2) { if (dice() < 0.5) await anything(); if (dice() < 0.1) w.pass(100 * SECOND * dice()); if (dice() < 0.15) await pump(db).catch(() => {}); } deep--;
      if (dice() < 0.12) w.amazon.next.unshift(one<Next>(["vanish", "lost", "short", { status: 500 }, { status: 429, type: "TooManyRequestsException" }, Array.from({ length: 50 }, () => one(["SUCCESS", "SUCCESS", "TRANSIENT_FAILURE", "ACCOUNT_THROTTLED"]))]));
    };
    await file("people", addresses.slice(0, 20).map((email) => ({ email, first: one(["Ada", "Bo"]) })), "ann"); for (const f of [...sources]) await more(f, 99);
    const go = async (ms: number) => {
      w.pass(ms); await Promise.all([tick(db, { most: 20 }).catch(() => {}), pump(db, { most: 20 }).catch(() => {})]); if (wrong) throw wrong; look(); if (calm || dice() < 0.7) await hear(); await agree();
      const [k] = await rows("select mkt_cap($1, $2::date) as most", s.domain, iso().slice(0, 10)); caps.set(iso().slice(0, 10), Math.max(k.most, caps.get(iso().slice(0, 10)) ?? 0));
    };
    for (let i = 0; i < 70; i++) { for (let k = n(4); k > 0; k--) { await anything(); await agree(); } await go(dice() < 0.9 ? n(12 * MINUTE) : n(9 * HOUR)); }

    // ---------- and then it all settles: what's half in is finished or taken back, everything's switched on, and whatever waits goes on, or is stopped for good ----------
    calm = true; w.amazon.next.length = 0;
    if (off !== null) { await ask("cat", "mkt_admin_set", { ...ws, p_enabled: true, p_allowance: 10, p_hard_cap: (await rows("select hard_cap as c from mkt_settings where workspace_id = $1::uuid", s.ws))[0].c }); off = null; }
    for (const b of [...archived]) { await ask("ann", "mkt_save_brand", { ...ws, p_id: b, p: { archived: false } }); archived.delete(b); }
    for (const f of sources.filter((k) => k.kind === "file" && !k.off && k.done < k.total)) if (dice() < 0.5) await more(f, 99); else if ((await ask("ann", "mkt_undo_source", { ...ws, p_source: f.id })).ok) { f.off = true; m.undone.set(f.id, w.time); }
    const open = () => rows<{ id: number; why: string | null; status: string }>("select id, status, paused_why as why from mkt_campaigns where workspace_id = $1::uuid and status in ('scheduled', 'sending', 'paused') order by id", s.ws);
    for (let i = 0; i < 60 && (await open()).length; i++) {
      for (const c of await open()) if (c.status === "paused") { if (i < 50) { if ((await ask("ann", "mkt_stop", { ...ws, p_id: c.id, p_do: "go" })).ok || (c.why && (await ask("cat", "mkt_admin_go", { p_campaign: c.id })).ok)) campaigns.get(c.id)!.closed = null; } else if ((await ask("sue", "mkt_stop", { ...ws, p_id: c.id, p_do: "cancel" })).ok) campaigns.get(c.id)!.closed = w.time; }
      await go(20 * MINUTE + (i % 3) * 2 * HOUR);
    }
    const left = await open(); if (left.length) fail(`they never end: ${JSON.stringify(left)}`);

    // ---------- and it has to add up ----------
    let took = 0, unsure = 0; const moved: string[] = [];
    for (const c of campaigns.values()) {
      const [k] = await rows("select status, started_at, stop_at, counts, mkt_numbers(id) as n from mkt_campaigns where id = $1", c.id), its = await rows("select s.contact_id as id, k.email, s.status, s.error, s.claimed_at, s.bounced_at from mkt_sends s left join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1", c.id), got = had.get(c.id) ?? [], t = k.n.totals;
      took += got.length; const about = (r: Any) => `campaign ${c.id}, ${r.email}: ${r.status}${r.error ? ` (${r.error})` : ""} at ${r.claimed_at}`;
      if (its.length !== t.people || t.sent + t.failed + t.unsure + t.skipped !== t.people || t.queued || t.sending) fail(`campaign ${c.id} doesn't add up: ${JSON.stringify(t)}`);
      for (const r of its) {
        r.email ??= name.get(Number(r.id)); const it = got.filter((d) => d.to === r.email).length;
        if (r.status === "unsure" || (r.status === "sent" && !it && w.amazon.held.includes(r.email))) unsure += 1 - it; else if ((r.status === "sent") !== (it === 1)) fail(`${about(r)}, and Amazon took ${it}. ${m.tell(r.email)}`);
        if (r.status !== "skipped") continue;
        const at = +new Date(r.claimed_at), slow = at + 25 * SECOND, true_ = r.error === "cancelled" ? k.status === "cancelled" : r.error === "too_late" ? w.time >= +new Date(k.stop_at) : r.error === "gone" ? gone.has(r.email) : [at, slow, ...m.of(r.email).map((f) => f.at).filter((t) => t > at && t < slow)].some((t) => m.why(r.email, c.brand, t) !== null) || heard(r.email); if (!true_) fail(`${about(r)}: that isn't so. ${m.tell(r.email)}`);
        // (their turn goes along to the newer address, but for whoever was on their way to Amazon just then, and came back)
        if (r.error === "moved" && m.left(r.email, at) && !m.wrong(r.email, at) && !tried.has(`${c.id} ${r.email}`) && !its.some((o) => o !== r && m.same(r.email, 0, true).includes(o.email ?? name.get(Number(o.id))))) moved.push(`${about(r)}: it never went to their newer address. ${m.tell(r.email)}`);
      }
      const rowed = new Set(its.map((r) => r.email)); for (const a of c.wrote.values()) if (!m.same(a, 0, true).some((x) => rowed.has(x))) fail(`campaign ${c.id} was for ${a} too, and nothing says what became of it. ${m.tell(a)}`);
      for (const d of got) if (!rowed.has(d.to)) fail(`campaign ${c.id} went to ${d.to}, and its report doesn't have them`);
    }
    const [u] = await rows("select coalesce(sum(u.sent), 0)::integer as sent, max(u.sent) as most, (select hard_cap from mkt_settings where workspace_id = $1::uuid) as cap from mkt_usage u where u.workspace_id = $1::uuid", s.ws), days = await rows("select day::text as day, sent from mkt_days where domain_id = $1", s.domain);
    if (u.sent !== took + tests + unsure) fail(`the month says ${u.sent}: ${took} were taken, ${unsure} may have been, and ${tests} were tests`); if (u.most > u.cap) fail(`the month went to ${u.most}, and its limit is ${u.cap}`);
    for (const d of days) if (d.sent > (caps.get(d.day) ?? 1e9)) fail(`${d.day} went to ${d.sent}, and it might have ${caps.get(d.day)}`); if (days.reduce((a, d) => a + d.sent, 0) !== took + unsure) fail(`the days say ${JSON.stringify(days)}: ${took} were taken and ${unsure} may have been`);
    if (moved.length) fail(moved.join("\n"));
    return { sent: took, unsure, tests, campaigns: campaigns.size, days: days.length };
  }

  it.each(Array.from({ length: Number(process.env.STORMS ?? 4) }, (_, i) => i + 1 + Number(process.env.STORM_FROM ?? 0)))("never somebody who said no, and nobody twice (%i)", async (seed) => {
    await database(); const out = await storm(seed); if (process.env.STORMS) console.log(seed, JSON.stringify(out));
  }, 60_000);
});
