// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, freshDatabase, migrationFiles, migrationSql, type Pg } from "../../../tests/pglite/harness.ts";
// @ts-ignore
import { verifySelect } from "../../../../scripts/bundle-migrations.mjs";
import { client, team } from "../crm/serverTestkit.ts";
let pg: Pg;
beforeAll(async () => { pg = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || /^006[123]/.test(f))); }, 120_000);
afterAll(async () => { await pg?.close(); });
beforeEach(async () => { await pg.query("update mkt_campaigns set status = 'cancelled' where status in ('sending', 'scheduled', 'paused')"); await pg.query("update mkt_worker set token = null, lease_until = null, wait_until = null"); });
const rows = async (sql: string, ...p: unknown[]) => (await pg.query<Record<string, any>>(sql, p)).rows;
let made = 0;
// tomorrow at ten: what a person asks for (a count, "carry on") goes by the real clock, so the days here have to lie beside it
const T0 = new Date(Date.now() + 86_400_000).setUTCHours(10, 0, 0, 0), at = (min: number) => new Date(T0 + min * 60_000).toISOString();
async function studio(o: { people?: number; brands?: number; cap?: number; floor?: number; oneCompany?: boolean } = {}) {
  const t = await team(pg, { ann: "owner", bob: "member", cat: "member", gus: "guest" }), n = ++made, kanbo = client(pg, null), as = (who: string) => client(pg, t.people[who]);
  const cap = o.cap ?? 600000;
  await rows("insert into mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap, one_company, senders, writers) values ($1::uuid, true, $2, $2, $3, '{}', $4::uuid[])", t.ws, cap, o.oneCompany ?? true, `{${t.people.bob}}`);
  const brands: { id: number; domain: number }[] = [];
  for (let i = 0; i < (o.brands ?? 1); i++) {
    const [d] = await rows("insert into mkt_domains (workspace_id, domain, state, made_at, cap_floor) values ($1::uuid, $2, 'ready', now(), $3) returning id", t.ws, `news${n}-${i}.northwind.example`, o.floor ?? 100000);
    const [b] = await rows("insert into mkt_brands (workspace_id, domain_id, name, from_email, none_said_no_at) values ($1::uuid, $2, $3, 'hello@northwind.example', now()) returning id", t.ws, d.id, `Brand ${i}`);
    brands.push({ id: b.id, domain: d.id });
  }
  const source = async (x: object = {}) => { const s = { kind: "file", means: "people", name: "people.csv", basis: "consent", brand_id: brands[0].id, dated: "2026-01-05", rows: 1000000, ...x } as any;
    return (await rows("insert into mkt_sources (workspace_id, brand_id, kind, means, name, basis, dated, secret_hash, rows_total) values ($1::uuid, $2, $3, $4, $5, $6, $7::date, $8, $9) returning id", t.ws, s.brand_id, s.kind, s.means, s.name, s.basis, s.dated, s.kind === "door" ? `h${Math.random()}` : null, s.kind === "file" ? s.rows : null))[0].id as number; };
  const done = () => rows("update mkt_sources set rows_total = rows_done where workspace_id = $1::uuid and kind = 'file'", t.ws);
  const bring = async (src: number, ...people: object[]) => { const r = await as("ann").rpc("mkt_import", { p_ws: t.ws, p_source: src, p_from: (await rows("select rows_done from mkt_sources where id = $1", src))[0]?.rows_done ?? 0, p_rows: people }); if (r.error) throw new Error(r.error.message); return r.data; };
  const main = await source();
  if (o.people) for (let i = 0; i < o.people; i += 2000) await bring(main, ...Array.from({ length: Math.min(2000, o.people - i) }, (_, k) => ({ email: `p${i + k}@acme.example`, first: `P${i + k}` })));
  const campaign = async (x: { audience?: object; brand?: number; send?: number; stop?: number; expected?: number | null; kind?: string } = {}) => (await done(),      // (nothing's scheduled while a file is still coming in)
    (await rows("insert into mkt_campaigns (workspace_id, brand_id, name, kind, status, frozen, send_at, stop_at, expected) values ($1::uuid, $2, 'News', $3, 'scheduled', $4::jsonb, $5::timestamptz, $6::timestamptz, $7) returning id", t.ws, x.brand ?? brands[0].id, x.kind ?? "once",
      JSON.stringify({ html: "<p>Hi</p>", audience: x.audience ?? { include: [{ everyone: true }] } }), at(x.send ?? 0), at(x.stop ?? 24 * 60), x.expected === undefined ? o.people ?? 0 : x.expected))[0].id as number);
  const door = async (src: number, ...people: object[]) => (await rows("select mkt_put(s, $2::jsonb) as got from mkt_sources s where s.id = $1", src, JSON.stringify(people)))[0].got;
  return { t, kanbo, as, brands, source, bring, main, campaign, done, door };
}
const svc = async (fn: string, args: object) => { const r = await client(pg, null).rpc(fn, args as any); if (r.error) throw new Error(`${fn}: ${r.error.message}`); return r.data as any; };
const statuses = async (c: number) => Object.fromEntries((await rows("select status, count(*)::int as n from mkt_sends where campaign_id = $1 group by 1", c)).map((r) => [r.status, r.n]));
const row = async (c: number) => (await rows("select * from mkt_campaigns where id = $1", c))[0];
/** what the worker does, against a pretend Amazon that says yes */
async function work(min: number, o: { most?: number; canaryBack?: boolean; answer?: (id: number, email: string) => any } = {}) {
  const token = crypto.randomUUID(), out: { id: number; email: string; c: number }[] = []; let time = min;
  if (!(await svc("mkt_svc_lease", { p_token: token, p_seconds: 90, p_now: at(time) }))) return out;
  for (let i = 0; i < (o.most ?? 10000); i++) {
    const batch = crypto.randomUUID(), got = await svc("mkt_svc_claim", { p_token: token, p_batch: batch, p_limit: 50, p_now: at(time) });
    if (!got.mine || got.done) break;
    if (!got.rows.length) continue;
    if (got.canary && o.canaryBack !== false) await svc("mkt_svc_event", { p_campaign: got.campaign, p_contact: 0, p_kind: "dead", p_detail: "", p_now: at(time) });
    out.push(...got.rows.map((r: any) => ({ id: r.id, email: r.email, c: got.campaign })));
    await svc("mkt_svc_result", { p_campaign: got.campaign, p_batch: batch, p_now: at(time), p_rows: got.rows.map((r: any) => o.answer?.(r.id, r.email) ?? { id: r.id, status: "sent" }) });
  }
  await svc("mkt_svc_lease", { p_token: token, p_seconds: 0, p_now: at(time) });
  return out;
}

describe("a no", () => {
  it("is kept for somebody we don't have yet, and no file, door or hand takes it away", async () => {
    const s = await studio({ brands: 2 }), no = await s.source({ means: "said_no", basis: null, name: "said no.csv" });
    expect(await s.bring(no, { email: "Ada@acme.example" })).toMatchObject({ added: 1, saidNo: 1, agreed: 0 });
    expect(await s.bring(s.main, { email: "ada@acme.example", at: new Date().toISOString() }, { email: "bo@acme.example" })).toMatchObject({ added: 1, updated: 1, agreed: 1 });
    expect(await rows("select c.email, k.brand_id = $2 as first, k.status from mkt_consents k join mkt_contacts c on c.id = k.contact_id where c.workspace_id = $1::uuid order by 1, 2 desc", s.t.ws, s.brands[0].id)).toEqual([
      { email: "ada@acme.example", first: true, status: "unsubscribed" }, { email: "ada@acme.example", first: false, status: "unsubscribed" }, { email: "bo@acme.example", first: true, status: "subscribed" }]);
    // one company or several
    const two = await studio({ brands: 2, oneCompany: false }), no2 = await two.source({ means: "said_no", basis: null });
    await two.bring(no2, { email: "ada@acme.example" });
    expect((await rows("select count(*)::int as n from mkt_consents k join mkt_contacts c on c.id = k.contact_id where c.workspace_id = $1::uuid", two.t.ws))[0].n).toBe(1);
  });
  it("one row of a file can carry it, whichever comes last; blanks erase nothing; bad addresses never get in", async () => {
    const s = await studio(); await rows("insert into mkt_fields (workspace_id, key, label, type) values ($1::uuid, 'city', 'City', 'text'), ($1::uuid, 'plan', 'Plan', 'text')", s.t.ws);
    expect(await s.bring(s.main, { email: "ada@acme.example", first: "Ada", attrs: { city: "Leeds" } }, { email: "ada@acme.example", first: "", no: true, attrs: { city: "" } }, { email: "josé@acme.example" }, { email: "x@placeholder.email" }, { email: "nope" })).toEqual({ added: 1, updated: 0, saidNo: 1, agreed: 0, forgotten: 0, notAnAddressOrTwice: 4 });
    const ada = async () => (await rows("select first_name, attrs from mkt_contacts where workspace_id = $1::uuid", s.t.ws))[0];
    expect(await ada()).toEqual({ first_name: "", attrs: {} });                                              // (of two rows about one person, the last is what's known)
    await s.bring(s.main, { email: "ada@acme.example", first: "Ada", attrs: { city: "Leeds", nothing_we_know: "x" } });
    await s.bring(s.main, { email: "ada@acme.example", first: "", attrs: { city: null, plan: "gold" } });
    expect(await ada()).toEqual({ first_name: "Ada", attrs: { city: "Leeds", plan: "gold" } });
  });
  it("not sure how they agreed: nobody is subscribed, and nobody gets it", async () => {
    const s = await studio(), unsure = await s.source({ basis: null });
    expect(await s.bring(unsure, { email: "ada@acme.example" })).toMatchObject({ added: 1, agreed: 0 });
    expect((await s.as("bob").rpc("mkt_count", { p_ws: s.t.ws, p_brand: s.brands[0].id, p_audience: { include: [{ everyone: true }] } })).data).toMatchObject({ get: 0, out: { never_agreed: 1 } });
  });
  it("counts while it's going out, for every brand of one company, and twice is fine", async () => {
    const s = await studio({ people: 120, brands: 2 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const first = await work(1, { most: 1 });
    expect(first.length).toBe(50);
    const waiting = (await rows("select contact_id from mkt_sends where campaign_id = $1 and status = 'queued' limit 2", c)).map((r) => r.contact_id);
    for (const id of [waiting[0], waiting[0]]) await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: id, p_scope: "one_click", p_now: at(1) });
    await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: waiting[1], p_scope: "all", p_now: at(1) });
    await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: 999999999, p_scope: "one_click", p_now: at(1) });
    const rest = await work(2);
    expect([rest.length, rest.some((r) => waiting.includes(r.id)), await statuses(c)]).toEqual([68, false, { sent: 118, skipped: 2 }]);
    expect((await rows("select count(*)::int as n from mkt_consents where contact_id = $1 and status = 'unsubscribed'", waiting[0]))[0].n).toBe(2);
    expect(await rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid", s.t.ws)).toHaveLength(1);
    expect((await rows("select count(*)::int as n from mkt_log where what = 'said no' and contact_id = $1", waiting[0]))[0].n).toBe(2);       // one a brand, once
  });
  it("another workspace's link can't touch somebody", async () => {
    const a = await studio({ people: 1 }), b = await studio({ people: 1 }), c = await a.campaign();
    const [{ id }] = await rows("select id from mkt_contacts where workspace_id = $1::uuid", b.t.ws);
    await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: id, p_scope: "all", p_now: at(0) });
    expect((await rows("select status from mkt_consents where contact_id = $1", id))[0].status).toBe("subscribed");
  });
});

describe("sending", () => {
  it("asks again with the same batch and gets the same people; a late or repeated answer changes nothing", async () => {
    const s = await studio({ people: 120 }), c = await s.campaign(), token = crypto.randomUUID(), batch = crypto.randomUUID();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    await svc("mkt_svc_lease", { p_token: token, p_seconds: 90, p_now: at(0) });
    const claim = (b: string) => svc("mkt_svc_claim", { p_token: token, p_batch: b, p_limit: 50, p_now: at(0) });
    const one = await claim(batch), again = await claim(batch), other = await claim(crypto.randomUUID()), ids = (x: any) => x.rows.map((r: any) => r.id).join();
    expect([ids(one) === ids(again), ids(one) === ids(other), one.rows.length, (await row(c)).taken]).toEqual([true, false, 50, 100]);
    const said = one.rows.map((r: any) => ({ id: r.id, status: "sent" })), tell = () => svc("mkt_svc_result", { p_campaign: c, p_batch: batch, p_now: at(1), p_rows: said });
    expect(await svc("mkt_svc_result", { p_campaign: c, p_batch: crypto.randomUUID(), p_now: at(1), p_rows: said })).toBe(0);                    // (somebody else's batch)
    expect(await svc("mkt_svc_result", { p_campaign: c, p_batch: batch, p_now: at(1), p_rows: said.map((r: any) => ({ ...r, status: "perhaps" })) })).toBe(0); expect(await statuses(c)).toMatchObject({ sending: 100 });
    expect([await tell(), await tell()]).toEqual([50, 0]);
    expect(await svc("mkt_svc_result", { p_campaign: c, p_batch: crypto.randomUUID(), p_now: at(1), p_rows: said })).toBe(0);
    // that same question, turning up only now: whoever it took then has it, and it takes nobody else
    expect([await claim(batch), (await row(c)).taken, await statuses(c)]).toEqual([{ mine: true, done: false, campaign: c, rows: [], skipped: 0, canary: false }, 100, { queued: 20, sending: 50, sent: 50 }]);
    // the other batch is never answered for
    await svc("mkt_svc_tick", { p_now: at(12) });
    expect(await statuses(c)).toMatchObject({ sent: 50, unsure: expect.any(Number) });
    const [{ contact_id: lost }] = await rows("select contact_id from mkt_sends where campaign_id = $1 and status = 'unsure' limit 1", c);
    await svc("mkt_svc_opened", { p_campaign: c, p_contact: lost, p_now: at(13) });
    expect((await rows("select status from mkt_sends where campaign_id = $1 and contact_id = $2", c, lost))[0].status).toBe("sent");
    expect((await rows("select sent from mkt_usage where workspace_id = $1::uuid", s.t.ws))[0].sent).toBe((await row(c)).taken);
  });
  it("two campaigns for the same people: once each; and got counts the unsure", async () => {
    const s = await studio({ people: 60 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    await work(1, { most: 1 });
    await rows("update mkt_sends set status = 'unsure' where campaign_id = $1 and status = 'queued'", c);
    const n = async (op: string) => (await s.as("bob").rpc("mkt_count", { p_ws: s.t.ws, p_brand: s.brands[0].id, p_audience: { include: [{ rules: { join: "and", items: [{ field: "$campaign", op, value: String(c) }] } }] } })).data.get;
    expect([await n("got"), await n("not_got"), await n("not_clicked")]).toEqual([60, 0, 50]);
    const [{ contact_id: id }] = await rows("select contact_id from mkt_sends where campaign_id = $1 and status = 'sent' limit 1", c); await svc("mkt_svc_event", { p_campaign: c, p_contact: id, p_kind: "refused", p_detail: "", p_now: at(2) });
    expect(await n("not_clicked")).toBe(49);
  });
  it("one worker at a time: nobody gets a batch without the lease, and one who let it run out can't take it from the next", async () => {
    const s = await studio({ people: 120 }), c = await s.campaign(), [a, b] = [crypto.randomUUID(), crypto.randomUUID()]; await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const lease = (p_token: string, p_seconds: number, min: number) => svc("mkt_svc_lease", { p_token, p_seconds, p_now: at(min) }), claim = async (p_token: string, min: number) => { const r = await svc("mkt_svc_claim", { p_token, p_batch: crypto.randomUUID(), p_limit: 50, p_now: at(min) }); return r.mine ? r.rows.length : "not mine"; };
    expect([await lease(a, 60, 0), await lease(b, 60, 0.5), await claim(b, 0.5), await claim(a, 0.5)]).toEqual([true, false, "not mine", 50]);
    expect([await claim(a, 1.5), await lease(b, 60, 1.5), await lease(a, 0, 1.6), await lease(a, 60, 1.6), await claim(a, 1.6), await claim(b, 1.6)]).toEqual(["not mine", true, false, false, "not mine", 50]);
    expect([await lease(b, 0, 1.7), await claim(b, 1.7), await lease(a, 60, 1.7)]).toEqual([true, "not mine", true]);
  });
  it("whoever wasn't sent it counts towards nothing; slowed down is tried again five minutes later, three times in all", async () => {
    const s = await studio({ people: 50 }), c = await s.campaign(); await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const used = async () => [(await rows("select sent from mkt_usage where workspace_id = $1::uuid", s.t.ws))[0].sent, (await rows("select sent from mkt_days where domain_id = $1", s.brands[0].domain))[0].sent, (await row(c)).taken];
    let no = 0, slow = 0; const first = await work(1, { answer: (id) => (no < 10 ? (no++, { id, status: "failed", error: "MessageRejected" }) : slow < 10 ? (slow++, { id, status: "queued", error: "TooManyRequests", again: true }) : { id, status: "sent" }) });
    expect([first.length, await used(), await statuses(c)]).toEqual([50, [30, 30, 30], { failed: 10, queued: 10, sent: 30 }]);
    const again = (min: number) => work(min, { answer: (id) => ({ id, status: "queued", again: true }) }); expect([(await again(5)).length, (await again(6)).length, (await again(12)).length, (await again(18)).length]).toEqual([0, 10, 10, 0]);
    expect([await used(), await statuses(c)]).toEqual([[30, 30, 30], { failed: 20, sent: 30 }]);
  });
  it("keeps what a mail service says about an address, and never the address", async () => {
    for (const [said, kept] of [["550 5.1.1 <mary.o'brien@acme.example> gone", "550 5.1.1 <…> gone"], ["to=ada@acme.example, no", "…, no"], ["quota", "quota"]]) expect((await rows("select mkt_said($1) as x", said))[0].x).toBe(kept);
  });
  it("nobody to send it to waits for a person", async () => {
    const s = await studio({ people: 3 }), [{ id: list }] = await rows("insert into mkt_audiences (workspace_id, name, kind) values ($1::uuid, 'VIP', 'list') returning id", s.t.ws), c = await s.campaign({ audience: { include: [{ audience: list }] } });
    expect(await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) })).toMatchObject({ status: "paused", why: "NOBODY" });
  });
  it("rules with nothing in them are an error, everyone has to be said, and so is an audience that's gone", async () => {
    const s = await studio({ people: 3 }), count = (a: object) => s.as("bob").rpc("mkt_count", { p_ws: s.t.ws, p_brand: s.brands[0].id, p_audience: a });
    expect((await count({ include: [{ rules: { join: "and", items: [] } }] })).error?.message).toMatch(/can’t be read/);
    expect((await count({})).data.get).toBe(0); expect((await count({ include: [], exclude: [] })).data.get).toBe(0);
    expect((await count({ include: [{ everyone: true }] })).data.get).toBe(3);
    expect((await count({ include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [{ field: "first_name", op: "is", value: "p1" }] } }] })).data.get).toBe(2);
    expect((await count({ include: [{ everyone: true }], exclude: [{ audience: 99999 }] })).error?.message).toMatch(/isn’t here any more/);
  });
  it("in two audiences, imported while it's prepared: one row a person", async () => {
    const s = await studio({ people: 30 });
    const [{ id: list }] = await rows("insert into mkt_audiences (workspace_id, name, kind) values ($1::uuid, 'VIP', 'list') returning id", s.t.ws);
    await rows("insert into mkt_audience_members select $1, id from mkt_contacts where workspace_id = $2::uuid limit 10", list, s.t.ws);
    const c = await s.campaign({ audience: { include: [{ audience: list }, { everyone: true }, { audience: list }] } });
    expect((await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) })).counts).toEqual({ ok: 30 });
    expect(await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) })).toBeNull();
  });
  it("the month stops where it's told to, to the email", async () => {
    const s = await studio({ people: 130, cap: 120 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    expect([(await work(1)).length, (await row(c)).status, (await row(c)).paused_why]).toEqual([120, "paused", "MONTHLY_CAP"]);
  });
  it("a new domain: 1,000, then 1,500 the next day at the same hour, most engaged first", async () => {
    const s = await studio({ people: 4000, floor: 1000 }), c = await s.campaign({ stop: 60 * 24 * 9 });
    await rows("update mkt_contacts set last_click_at = now() where workspace_id = $1::uuid and first_name in ('P3999', 'P3998')", s.t.ws);
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const day1 = await work(1);
    expect([day1.length, day1.slice(0, 2).map((r) => r.email).sort()]).toEqual([1000, ["p3998@acme.example", "p3999@acme.example"]]);
    expect((await work(60 * 15)).length).toBe(0);                          // 01:00 the next day
    expect((await row(c)).wait_until.toISOString()).toBe(at(60 * 24));
    expect((await work(60 * 24 + 1)).length).toBe(1500);
    expect((await work(60 * 48 + 1)).length).toBe(1500);                   // (what's left of 4,000; the cap was 2,250)
  });
  it("no second thousand until a bounce has come back", async () => {
    const s = await studio({ people: 1200 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    await rows("update mkt_consents set status = 'unsubscribed' where contact_id in (select id from mkt_contacts where workspace_id = $1::uuid and first_name in ('P3', 'P60', 'P61'))", s.t.ws);
    expect((await work(1, { canaryBack: false })).length).toBe(1000);                 // to the email, whoever was left out on the way
    await svc("mkt_svc_tick", { p_now: at(20) }); expect((await row(c)).status).toBe("sending");
    await svc("mkt_svc_tick", { p_now: at(40) }); expect(await row(c)).toMatchObject({ status: "paused", paused_why: "EVENTS_DOWN" });
  });
  it("2% bounces pause it, once each however often Amazon says so; carrying on gives it until 5%", async () => {
    const s = await studio({ people: 1000 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const gone = await work(1, { most: 18 });                              // 900
    const bounce = (i: number, kind = "dead") => svc("mkt_svc_event", { p_campaign: c, p_contact: gone[i].id, p_kind: kind, p_detail: "550", p_now: at(2) });
    for (let i = 0; i < 19; i++) { await bounce(i); await bounce(i); }
    expect(await row(c)).toMatchObject({ dead: 19, status: "sending" });
    await bounce(19); expect(await row(c)).toMatchObject({ dead: 20, status: "paused", paused_why: "BOUNCES" });
    expect((await rows("select healthy from mkt_days where domain_id = $1", s.brands[0].domain))[0].healthy).toBe(false);
    await rows("update mkt_campaigns set status = 'sending', let_go = 1, paused_why = null where id = $1", c);
    for (let i = 20; i < 49; i++) await bounce(i);
    expect((await row(c)).status).toBe("sending");
    await bounce(49); await bounce(50); expect((await row(c)).status).toBe("paused");
    expect((await rows("select count(*)::int as n from mkt_contacts where workspace_id = $1::uuid and state = 'bounced'", s.t.ws))[0].n).toBe(51);
    // Outlook refusing us isn't about the people
    const s2 = await studio({ people: 1000 }), c2 = await s2.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c2, p_now: at(0) }); const g2 = await work(1, { most: 18 });
    for (let i = 0; i < 20; i++) await svc("mkt_svc_event", { p_campaign: c2, p_contact: g2[i].id, p_kind: "refused", p_detail: "550 5.7.515", p_now: at(2) });
    expect(await row(c2)).toMatchObject({ status: "paused", paused_why: "REFUSED" });
    expect((await rows("select count(*)::int as n from mkt_contacts where workspace_id = $1::uuid and state <> 'ok'", s2.t.ws))[0].n).toBe(0);
  });
  it("five people at Outlook and Yahoo pressing spam pause it; Gmail never tells us, so it isn't in the sum; whoever complained hears from nobody again", async () => {
    const s = await studio({ brands: 2 }); await s.bring(s.main, ...Array.from({ length: 300 }, (_, i) => ({ email: `c${i}@${["outlook.com", "yahoo.co.uk", "gmail.com"][i % 3]}` })));
    const c = await s.campaign({ expected: 300 }); await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    const got = await work(1), at_ = (d: string) => got.filter((r) => r.email.endsWith(d)), spam = (r: { id: number }) => svc("mkt_svc_event", { p_campaign: c, p_contact: r.id, p_kind: "complaint", p_detail: "abuse", p_now: at(2) });
    for (const r of [...at_("gmail.com").slice(0, 6), ...at_("outlook.com").slice(0, 2), ...at_("yahoo.co.uk").slice(0, 2)]) await spam(r);
    await rows("update mkt_campaigns set status = 'sending' where id = $1", c); expect(await row(c)).toMatchObject({ reporting: 200, complaints: 4, paused_why: null });
    await spam(at_("outlook.com")[2]); expect(await row(c)).toMatchObject({ complaints: 5, status: "paused", paused_why: "COMPLAINTS" });
    const [x] = await rows("select k.state, (select reason from crm_unsubscribes u where u.workspace_id = k.workspace_id and u.email = k.email) as reason, (select count(*)::int from mkt_consents n where n.contact_id = k.id and n.status = 'subscribed') as yes from mkt_contacts k where k.id = $1", at_("gmail.com")[0].id);
    expect(x).toEqual({ state: "complained", reason: "unsubscribed", yes: 0 });
  });
  it("too late is too late: hours late waits for a person, and past its end the rest never goes", async () => {
    const s = await studio({ people: 200 }), late = await s.campaign(), c = await s.campaign({ stop: 60 });
    expect(await svc("mkt_svc_prepare", { p_campaign: late, p_now: at(200) })).toEqual({ status: "paused", why: "LATE", counts: {} });
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) }); await work(1, { most: 2 });
    expect((await work(60)).length).toBe(0);                               // (the minute it's over, before anybody has tidied up)
    await svc("mkt_svc_tick", { p_now: at(61) });
    expect([(await work(62)).length, await statuses(c), (await row(c)).status]).toEqual([0, { sent: 100, skipped: 100 }, "sent"]);
  });
  it("far more people than they were told waits for a person", async () => {
    const s = await studio({ people: 1000 }), c = await s.campaign({ expected: 100 });
    expect(await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) })).toMatchObject({ status: "paused", why: "MORE_PEOPLE" });
    expect((await work(1)).length).toBe(0);
  });
  it("a refusal that comes back late reopens a finished campaign", async () => {
    const s = await studio({ people: 50 }), c = await s.campaign(), token = crypto.randomUUID(), batch = crypto.randomUUID();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) }); await svc("mkt_svc_lease", { p_token: token, p_seconds: 90, p_now: at(0) });
    const got = await svc("mkt_svc_claim", { p_token: token, p_batch: batch, p_limit: 50, p_now: at(0) });
    await svc("mkt_svc_tick", { p_now: at(11) }); expect((await row(c)).status).toBe("sent");
    await svc("mkt_svc_result", { p_campaign: c, p_batch: batch, p_now: at(11.1), p_rows: got.rows.map((r: any) => ({ id: r.id, status: "queued" })) });
    expect([await statuses(c), (await row(c)).status, (await row(c)).taken]).toEqual([{ queued: 50 }, "sending", 0]);
    expect((await work(12)).length).toBe(50);
  });
  it("switched off, archived or its domain broken: nothing more goes", async () => {
    const s = await studio({ people: 200 }), c = await s.campaign();
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) });
    for (const [off, on] of [["update mkt_settings set enabled = false where workspace_id = $1::uuid", "update mkt_settings set enabled = true where workspace_id = $1::uuid"], ["update mkt_domains set state = 'broken' where workspace_id = $1::uuid", "update mkt_domains set state = 'ready' where workspace_id = $1::uuid"], ["update mkt_brands set archived_at = now() where workspace_id = $1::uuid", "update mkt_brands set archived_at = null where workspace_id = $1::uuid"]]) {
      await rows(off, s.t.ws); expect((await work(1, { most: 1 })).length).toBe(0); await rows(on, s.t.ws);
    }
    expect((await work(2)).length).toBe(200);
  });
});

describe("who may", () => {
  it("a member nobody named sees nothing; a writer counts but can't send; nobody reads anything from the tables but whether it's on", async () => {
    const s = await studio({ people: 2 }), ask = (who: string) => s.as(who).rpc("mkt_count", { p_ws: s.t.ws, p_brand: s.brands[0].id, p_audience: { include: [{ everyone: true }] } });
    expect([(await ask("ann")).data?.get, (await ask("bob")).data?.get, (await ask("cat")).error?.code, (await ask("gus")).error?.code]).toEqual([2, 2, "42501", "42501"]);
    const on = async (who: string) => (await s.as(who).from("mkt_settings").select("enabled")).data;
    expect([await on("cat"), await on("gus"), await on("bob"), await on("ann")]).toEqual([[], [], [{ enabled: true }], [{ enabled: true }]]);
    const tables = (await rows("select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\\_%'")).map((r) => r.t as string); expect(tables).toHaveLength(18);
    for (const t of tables.filter((x) => x !== "mkt_settings")) expect([t, (await s.as("ann").from(t).select("*")).error?.code]).toEqual([t, "42501"]);
    expect((await rows("select bool_or(has_table_privilege(r, 'public.' || t, 'insert,update,delete,truncate')) as may from unnest($1::text[]) t, unnest('{anon,authenticated}'::text[]) r", tables))[0].may).toBe(false);
    const [c] = await rows("insert into mkt_campaigns (workspace_id, brand_id, name) values ($1::uuid, $2, 'News') returning id, updated_at::text", s.t.ws, s.brands[0].id);
    const go = (who: string, based = c.updated_at, min = 5) => client(pg, null).rpc("mkt_svc_schedule", { p_campaign: c.id, p_by: s.t.people[who], p_based_on: based, p_frozen: { audience: { include: [{ everyone: true }] } }, p_links: ["https://northwind.example/a"], p_send_at: at(min), p_stop_at: at(500), p_expected: 2, p_now: at(0) });
    expect((await go("ann")).error?.message).toMatch(/“people.csv” hasn’t finished importing\. Go on with it, or take it back, under Contacts first\./); await s.done();
    expect([(await go("bob")).error?.code, (await go("ann", new Date(0))).error?.message]).toEqual(["42501", "CRM_CONFLICT Somebody changed it while you were looking. Check it again."]);
    expect((await go("ann", c.updated_at, 1)).error?.message).toMatch(/still to come/);                      // two minutes to change your mind
    await rows("update mkt_domains set state = 'waiting' where workspace_id = $1::uuid", s.t.ws); expect((await go("ann")).error?.code).toBe("42501"); await rows("update mkt_domains set state = 'ready' where workspace_id = $1::uuid", s.t.ws);
    expect((await go("ann")).error).toBeNull();
    expect((await go("ann")).error?.message).toMatch(/already on its way/);
    expect((await s.as("ann").rpc("mkt_svc_claim", { p_token: crypto.randomUUID(), p_batch: crypto.randomUUID(), p_limit: 50, p_now: at(0) })).error?.code).toBe("42501");
  });
});

it("only Kanbo's own admin turns it on, and never without saying where the month stops", async () => {
  const t = await team(pg, { ann: "owner", kim: "member" }), set = (who: string, cap: number) => client(pg, t.people[who]).rpc("mkt_admin_set", { p_ws: t.ws, p_enabled: true, p_allowance: 100, p_hard_cap: cap });
  await rows("update profiles set is_admin = true where id = $1::uuid", t.people.kim);
  expect([(await set("ann", 200)).error?.code, (await set("kim", 0)).error?.message, (await set("kim", 50)).error !== null, (await set("kim", 200)).error]).toEqual(["42501", expect.stringMatching(/where the month stops/), true, null]);
  const [one] = await rows("select tenant from mkt_settings where workspace_id = $1::uuid", t.ws); await set("kim", 300);
  expect(await rows("select tenant, enabled, hard_cap from mkt_settings where workspace_id = $1::uuid", t.ws)).toEqual([{ tenant: one.tenant, enabled: true, hard_cap: 300 }]);
  await rows("update profiles set is_admin = false where id = $1::uuid", t.people.kim);
});

it("one click is every brand of one company, and only that brand of several", async () => {
  for (const [oneCompany, left] of [[true, 0], [false, 1]] as const) {
    const s = await studio({ people: 1, brands: 2, oneCompany }), c = await s.campaign(), [{ id }] = await rows("select id from mkt_contacts where workspace_id = $1::uuid", s.t.ws);
    await rows("insert into mkt_consents (contact_id, brand_id, status, how) values ($1, $2, 'subscribed', 'hand')", id, s.brands[1].id);
    await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: id, p_scope: "one_click", p_now: at(0) });
    expect((await rows("select count(*)::int as n from mkt_consents where contact_id = $1 and status = 'subscribed'", id))[0].n).toBe(left);
  }
});

describe("clicks", () => {
  it("go to our own list only; a scanner's don't make anybody engaged", async () => {
    const s = await studio({ people: 2 }), c = await s.campaign();
    for (let n = 1; n <= 4; n++) await rows("insert into mkt_links values ($1, $2, $3)", c, n, `https://northwind.example/${n}`);
    await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) }); const [a, b] = await work(1);
    const click = (id: number, n: number, sec: number) => svc("mkt_svc_clicked", { p_campaign: c, p_contact: id, p_n: n, p_count: true, p_now: at(1 + sec / 60) });
    expect([await click(a.id, 1, 5), await click(a.id, 9, 5), await click(0, 2, 5)]).toEqual(["https://northwind.example/1", null, "https://northwind.example/2"]);
    expect((await rows("select clicks, clicked_at from mkt_sends where contact_id = $1", a.id))[0]).toEqual({ clicks: 0, clicked_at: null });
    await click(b.id, 1, 60); await click(b.id, 1, 90);
    expect((await rows("select clicks from mkt_sends where contact_id = $1", b.id))[0].clicks).toBe(2);
    await rows("update mkt_links set off_at = now() where campaign_id = $1 and n = 1", c); expect(await click(b.id, 1, 120)).toBeNull();
  });
});

it("0062's own checks stay true beside it, and forgetting reaches it", async () => {
  const keys = () => rows("select link_key, events_key from mkt_worker"), before = await keys(); expect(before[0].link_key).toMatch(/^[0-9a-f]{64}$/);
  await svc("mkt_svc_wait", { p_until: at(60), p_why: "Amazon paused us" }); expect(await svc("mkt_svc_lease", { p_token: crypto.randomUUID(), p_seconds: 90, p_now: at(0) })).toBe(false); await svc("mkt_svc_wait", { p_until: null, p_why: null });
  for (const f of ["0062_crm.sql", "0063_campaigns.sql"]) await applyFile(pg, f);
  expect(await keys()).toEqual(before);                                    // run again: the links in people's inboxes still work
  expect(Object.entries((await rows(verifySelect(migrationSql("0062_crm.sql"), "0062_crm.sql")))[0]).filter(([, ok]) => ok !== true)).toEqual([]);
  const s = await studio({ people: 3 }), c = await s.campaign();
  await svc("mkt_svc_prepare", { p_campaign: c, p_now: at(0) }); await work(1);
  const [{ id }] = await rows("select id from mkt_contacts where workspace_id = $1::uuid and email = 'p1@acme.example'", s.t.ws);
  await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: id, p_scope: "brand", p_now: at(2) });
  await rows("insert into crm_forget_keys (workspace_id, secret) values ($1::uuid, repeat('k', 40)) on conflict do nothing", s.t.ws);
  await rows("insert into crm_forgotten (workspace_id, code) values ($1::uuid, crm_forget_code($1::uuid, 'p1@acme.example'))", s.t.ws);
  expect([(await rows("select opt_out from crm_forgotten where workspace_id = $1::uuid", s.t.ws))[0].opt_out, await s.bring(s.main, { email: "p1@acme.example" }), await statuses(c)]).toEqual(["link", expect.objectContaining({ added: 0, forgotten: 1 }), { sent: 3 }]);
  await svc("mkt_svc_unsubscribe", { p_campaign: c, p_contact: id, p_scope: "one_click", p_now: at(3) });                 // their old link still answers
}, 60_000);

describe("before anything goes", () => {
  const ready = async (s: Awaited<ReturnType<typeof studio>>, audience: object, x: { most?: number; kind?: string } = {}) => {
    const [c] = await rows("insert into mkt_campaigns (workspace_id, brand_id, name, audience, most, kind) values ($1::uuid, $2, 'News', $3::jsonb, $4, $5) returning id, updated_at::text", s.t.ws, s.brands[0].id, JSON.stringify(audience), x.most ?? null, x.kind ?? "once");
    const go = () => client(pg, null).rpc("mkt_svc_schedule", { p_campaign: c.id, p_by: s.t.people.ann, p_based_on: c.updated_at, p_frozen: { subject: "Hi" }, p_links: [], p_expected: 100000, p_send_at: x.kind ? null : at(5), p_stop_at: x.kind ? null : at(500), p_now: at(0) });
    return { id: c.id as number, go };
  };
  it("half a file of people who said no stops everything; going on from where it was finishes it", async () => {
    const s = await studio({ people: 3 }); await s.done();
    const no = await s.source({ means: "said_no", basis: null, rows: 2 }), put = (from: number, email: string) => s.as("ann").rpc("mkt_import", { p_ws: s.t.ws, p_source: no, p_from: from, p_rows: [{ email }] });
    await put(0, "p0@acme.example");
    const c = await ready(s, { include: [{ everyone: true }] });
    expect((await c.go()).error?.message).toMatch(/“people.csv” hasn’t finished importing/);
    expect((await put(0, "p0@acme.example")).data).toEqual({ goOnFrom: 1 });
    await put(1, "p1@acme.example");
    expect((await c.go()).error).toBeNull();
    expect((await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(5) })).counts).toEqual({ ok: 1, unsubscribed: 2 });
  });
  it("a brand that never gave us its no's can't send until an admin says there are none", async () => {
    const s = await studio({ people: 1 }); await s.done(); await rows("update mkt_brands set none_said_no_at = null where workspace_id = $1::uuid", s.t.ws);
    const c = await ready(s, { include: [{ everyone: true }] });
    expect((await c.go()).error?.message).toMatch(/Import the list of who has unsubscribed from this brand first, or say in Settings that nobody has/);
    await rows("update mkt_brands set none_said_no_at = now() where workspace_id = $1::uuid", s.t.ws); expect((await c.go()).error).toBeNull();
  });
  it("a list of people never to write to says nothing of who has unsubscribed, so it opens no brand", async () => {
    const s = await studio({ people: 2, brands: 2 }); await s.done(); await rows("update mkt_brands set none_said_no_at = null where workspace_id = $1::uuid", s.t.ws);
    const open = async () => (await rows("select mkt_noes_in(id) as x from mkt_brands where workspace_id = $1::uuid order by id", s.t.ws)).map((r) => r.x), c = await ready(s, { include: [{ everyone: true }] });
    await s.bring(await s.source({ means: "never", basis: null, brand_id: null, rows: 1 }), { email: "rival@acme.example" }); expect(await open()).toEqual([false, false]); expect((await c.go()).error?.message).toMatch(/Import the list of who has unsubscribed/);
    await s.bring(await s.source({ means: "said_no", basis: null, rows: 1 }), { email: "p0@acme.example" }); expect(await open()).toEqual([true, false]); expect((await c.go()).error).toBeNull();
  });
  it("rules changed after it's scheduled change nothing; a list that's gone makes it wait", async () => {
    const s = await studio({ people: 10 }); await s.done(); await rows("update mkt_contacts set last_name = case when first_name < 'P5' then 'Leeds' else 'York' end where workspace_id = $1::uuid", s.t.ws);
    const rule = (city: string) => JSON.stringify({ join: "and", items: [{ field: "last_name", op: "is", value: city }] });
    const [a] = await rows("insert into mkt_audiences (workspace_id, name, kind, rules) values ($1::uuid, 'Leeds', 'rules', $2::jsonb) returning id", s.t.ws, rule("Leeds")), [l] = await rows("insert into mkt_audiences (workspace_id, name, kind) values ($1::uuid, 'VIP', 'list') returning id", s.t.ws);
    const one = await ready(s, { include: [{ audience: a.id }] }), two = await ready(s, { include: [{ everyone: true }], exclude: [{ audience: l.id }] });
    expect([(await one.go()).error, (await two.go()).error]).toEqual([null, null]);
    await rows("update mkt_audiences set rules = $2::jsonb where id = $1", a.id, rule("York")); await rows("delete from mkt_audiences where id = $1", l.id);
    await svc("mkt_svc_prepare", { p_campaign: one.id, p_now: at(5) });
    expect((await rows("select distinct c.last_name from mkt_sends s join mkt_contacts c on c.id = s.contact_id where s.campaign_id = $1", one.id))).toEqual([{ last_name: "Leeds" }]);
    expect(await svc("mkt_svc_prepare", { p_campaign: two.id, p_now: at(5) })).toMatchObject({ status: "paused", why: "AUDIENCE" });
    expect(await statuses(two.id)).toEqual({});
  });
  it("at most so many, the most engaged of them", async () => {
    const s = await studio({ people: 50 }); await s.done(); await rows("update mkt_contacts set last_open_at = now() where workspace_id = $1::uuid and first_name in ('P40', 'P41', 'P42')", s.t.ws);
    const c = await ready(s, { include: [{ everyone: true }] }, { most: 3 }); await c.go(); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(5) });
    expect((await work(6)).map((r) => r.email).sort()).toEqual(["p40@acme.example", "p41@acme.example", "p42@acme.example"]);
  });
  it("one welcome each, for whoever has just agreed by the door; none for a file, none after a no", async () => {
    const s = await studio(), w = await ready(s, {}, { kind: "welcome" }); await s.done(); expect((await w.go()).error).toBeNull();
    const door = await s.source({ kind: "door", name: "booking system" });
    await s.bring(await s.source({ rows: 1 }), { email: "old@acme.example" });
    await s.door(door, { email: "ada@acme.example" }, { email: "old@acme.example" }, { email: "no@acme.example", no: true }); await s.door(door, { email: "ada@acme.example" }, { email: "no@acme.example" });
    expect((await work(1)).map((r) => r.email)).toEqual(["ada@acme.example"]);
    await s.door(door, { email: "bo@acme.example" }); const [{ id }] = await rows("select id from mkt_contacts where workspace_id = $1::uuid and email = 'bo@acme.example'", s.t.ws);
    await svc("mkt_svc_unsubscribe", { p_campaign: w.id, p_contact: id, p_scope: "one_click", p_now: at(2) });
    await svc("mkt_svc_tick", { p_now: at(60 * 24 * 30) });
    expect([await work(3), await statuses(w.id), (await row(w.id)).status]).toEqual([[], { sent: 1, skipped: 1 }, "sending"]);
  });
  it("another system makes 2,000 new people a day at most, and brings every no however many that is", async () => {
    const s = await studio(), key = "a".repeat(64), id = await s.source({ kind: "door" }), mail = (i: number) => ({ email: `n${i}@acme.example` }), here = async () => (await rows("select count(*)::int as n, count(*) filter (where exists (select 1 from mkt_consents k where k.contact_id = c.id and k.status = 'unsubscribed'))::int as no from mkt_contacts c where workspace_id = $1::uuid", s.t.ws))[0];
    await rows("update mkt_sources set secret_hash = $2 where id = $1", id, key); const put = (day: number, ...p: object[]) => svc("mkt_svc_door", { p_secret_hash: key, p_rows: p, p_now: at(day * 24 * 60) });
    for (let i = 0; i < 4; i++) expect(await put(0, ...Array.from({ length: 499 }, (_, k) => mail(i * 499 + k)))).toBe(0);                      // 1,996
    expect(await put(0, ...Array.from({ length: 499 }, (_, k) => mail(k)), mail(2000), mail(2001))).toBe(0); expect(await here()).toEqual({ n: 1998, no: 0 });       // (whoever was here already isn't new)
    expect(await put(0, mail(3000), mail(3001), mail(3002), { ...mail(3003), no: true }, { ...mail(1), no: true })).toBeNull(); expect(await here()).toEqual({ n: 2001, no: 2 });       // null: not all of them were taken
    expect(await put(1, mail(3002))).toBe(0); expect(await here()).toEqual({ n: 2002, no: 2 });
  });
  it("taking an import back takes its yeses and leaves every no; a changed address brings its no along; another workspace's import can't be used", async () => {
    const s = await studio(), wrong = await s.source({ rows: 3 }); await s.bring(wrong, { email: "ada@acme.example" }, { email: "bo@acme.example" }, { email: "cy@acme.example", no: true });
    expect((await s.as("bob").rpc("mkt_undo_source", { p_ws: s.t.ws, p_source: wrong })).error?.code).toBe("42501");
    expect((await s.as("ann").rpc("mkt_undo_source", { p_ws: s.t.ws, p_source: wrong })).data).toBe(2);
    expect((await rows("select status from mkt_consents k join mkt_contacts c on c.id = k.contact_id where c.workspace_id = $1::uuid", s.t.ws))).toEqual([{ status: "unsubscribed" }]);
    await s.door(await s.source({ kind: "door" }), { email: "cy.new@acme.example", was: "cy@acme.example", at: "2024-02-02" });
    expect(await rows("select c.email, c.moved_to is not null as moved, k.status from mkt_contacts c left join mkt_consents k on k.contact_id = c.id where c.workspace_id = $1::uuid and c.email like 'cy%' order by 1", s.t.ws)).toEqual([{ email: "cy.new@acme.example", moved: false, status: "unsubscribed" }, { email: "cy@acme.example", moved: true, status: "unsubscribed" }]);
    const other = await studio(); expect((await other.as("ann").rpc("mkt_import", { p_ws: other.t.ws, p_source: s.main, p_from: 0, p_rows: [{ email: "x@acme.example" }] })).error?.message).toMatch(/isn’t here any more/);
  });
});

describe("while it's on its way", () => {
  const mail = (...n: number[]) => n.map((i) => ({ email: `a${String(i).padStart(3, "0")}@acme.example` })), upTo = (n: number, from = 0) => Array.from({ length: n - from }, (_, i) => from + i), crowd = async (n: number, o: Parameters<typeof studio>[0] = {}) => { const s = await studio(o); await s.bring(s.main, ...mail(...upTo(n))); return s; };
  const prepare = (c: number, min: number) => svc("mkt_svc_prepare", { p_campaign: c, p_now: at(min) }), go = (s: Awaited<ReturnType<typeof studio>>, c: number) => s.as("ann").rpc("mkt_stop", { p_ws: s.t.ws, p_id: c, p_do: "go" });
  it("a list of people who mustn't be written to is still coming in: nothing leaves and nothing goes on until all of it is in, or it's taken back", async () => {
    const s = await crowd(200, { brands: 2 }), c = await s.campaign({ expected: 200 }), late = await s.campaign();
    const no = await s.source({ means: "said_no", basis: null, rows: 2, name: "Gone.csv" }); await s.bring(no, ...mail(0));
    expect([await prepare(c, 0), (await row(c)).status, await prepare(late, 121)]).toEqual([null, "scheduled", { status: "paused", why: "LATE", counts: {} }]);        // (two hours, and then somebody has to look)
    await s.bring(no, ...mail(1)); expect((await prepare(c, 1)).counts).toEqual({ ok: 198, unsubscribed: 2 }); expect((await work(1, { most: 1 })).length).toBe(50);
    // begun while it's going out, for whichever brand it is
    const never = await s.source({ means: "never", basis: null, brand_id: null, rows: 2 }); await s.bring(never, ...mail(100)); expect((await work(2)).length).toBe(0); await s.bring(never, ...mail(101)); expect((await work(3, { most: 1 })).length).toBe(48);
    const other = await s.source({ means: "said_no", basis: null, brand_id: s.brands[1].id, rows: 3, name: "Other.csv" }); await s.bring(other, ...mail(150)); expect((await work(4)).length).toBe(0);
    // nor does anybody get it going again meanwhile
    await rows("update mkt_campaigns set status = 'paused' where id = $1", c); expect((await go(s, c)).error?.message).toBe("CRM_INVALID “Other.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first.");
    await s.as("ann").rpc("mkt_undo_source", { p_ws: s.t.ws, p_source: other }); expect((await go(s, c)).data).toBe("sending");
    const rest = await work(5); expect([rest.length, rest.filter((r) => [0, 1, 100, 101, 150].some((i) => r.email === mail(i)[0].email)), await statuses(c)]).toEqual([97, [], { sent: 195, skipped: 3 }]);
  });
  it("a file of people to add holds up what's about to leave for its brand, and nothing that has left", async () => {
    const s = await crowd(100, { brands: 2 }), c = await s.campaign(), next = await s.campaign(), other = await s.campaign({ brand: s.brands[1].id }); await prepare(c, 0); await s.source({ rows: 5, name: "More.csv" });
    expect([await prepare(next, 1), (await prepare(other, 1)).status, (await work(1, { most: 1 })).length]).toEqual([null, "paused", 50]);                       // (nobody has agreed to the other one)
    await rows("update mkt_campaigns set status = 'paused' where id = any ($1::int[])", `{${c},${next}}`);
    expect([(await go(s, c)).data, (await go(s, next)).error?.message]).toEqual(["sending", "CRM_INVALID “More.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first."]); expect((await work(2)).length).toBe(50);
  });
  it("what the day has no room for goes before it has to stop, and not as it stops", async () => {
    const s = await studio({ people: 900, floor: 1000 }), one = await s.campaign(), two = await s.campaign(); await prepare(one, 0); await prepare(two, 0);
    expect((await work(1)).length).toBe(1000); for (const c of [one, two]) expect(await row(c)).toMatchObject({ taken: 500, wait_until: new Date(at(22 * 60)) });
    expect([(await work(22 * 60 - 1)).length, (await work(22 * 60)).length]).toEqual([0, 800]); await svc("mkt_svc_tick", { p_now: at(24 * 60) }); for (const c of [one, two]) expect([await statuses(c), (await row(c)).status]).toEqual([{ sent: 900 }, "sent"]);
  });
  it("somebody whose address changes while it goes out has it once, at the address they have now", async () => {
    const s = await crowd(120), c = await s.campaign({ expected: 120 }), door = await s.source({ kind: "door" }), moved = (from: number, to: string | number) => s.door(door, { email: typeof to === "number" ? mail(to)[0].email : `${to}@acme.example`, was: mail(from)[0].email }); await prepare(c, 0);
    const first = await work(1, { most: 1 }), had = first.map((r) => r.email); expect(had).toEqual(mail(...upTo(50)).map((m) => m.email));
    await svc("mkt_svc_event", { p_campaign: c, p_contact: first[4].id, p_kind: "dead", p_detail: "", p_now: at(1) });
    await moved(0, 100); await moved(101, "new"); await moved(102, 1); await moved(103, 104); await moved(2, "newer"); await moved(3, 105); await moved(105, 3); await moved(4, 106); await moved(107, "newest"); await s.door(door, { email: "newest.yet@acme.example", was: "newest@acme.example" });
    // (0, 2 and 3 have had it. 1 had it before 102 became 1. What went to 4 bounced)
    const rest = (await work(2)).map((r) => r.email).sort(), still = upTo(120, 50).filter((i) => ![100, 101, 102, 103, 105, 107].includes(i)); expect(rest).toEqual([...mail(...still).map((m) => m.email), "new@acme.example", "newest.yet@acme.example"].sort());
    expect(await statuses(c)).toEqual({ sent: 50 + rest.length }); await svc("mkt_svc_tick", { p_now: at(3) }); expect((await row(c)).status).toBe("sent");
    // and whoever has had it at the address before isn't somebody who hasn't
    const ask = async (op: string) => (await s.as("bob").rpc("mkt_count", { p_ws: s.t.ws, p_brand: s.brands[0].id, p_audience: { include: [{ rules: { join: "and", items: [{ field: "$campaign", op, value: String(c) }] } }] } })).data.get;
    expect([await ask("got"), await ask("not_got")]).toEqual([115, 0]); await s.door(door, { email: "again@acme.example", was: mail(100)[0].email }); expect([await ask("got"), await ask("not_got")]).toEqual([115, 0]);         // (0's third)
    await s.bring(s.main, { email: "later@acme.example" }); expect(await ask("not_got")).toBe(1);
  });
  it("let go on by Kanbo after anything but bounces and spam reports, it still stops for those", async () => {
    const s = await studio({ people: 1000 }), c = await s.campaign(), { boss } = (await team(pg, { boss: "owner" })).people; await rows("update profiles set is_admin = true where id = $1::uuid", boss); await prepare(c, 0); const gone = await work(1, { most: 18 });
    const kanbo = async (why: string) => { await rows("update mkt_campaigns set status = 'paused', paused_why = $2 where id = $1", c, why); expect((await client(pg, boss).rpc("mkt_admin_go", { p_campaign: c })).error).toBeNull(); return (await row(c)).let_go; }, bounce = (i: number) => svc("mkt_svc_event", { p_campaign: c, p_contact: gone[i].id, p_kind: "dead", p_detail: "550", p_now: at(2) });
    expect(await kanbo("SETUP")).toBe(0); for (let i = 0; i < 20; i++) await bounce(i); expect(await row(c)).toMatchObject({ status: "paused", paused_why: "BOUNCES" });
    expect([await kanbo("BOUNCES"), await kanbo("RENDER")]).toEqual([2, 2]); for (let i = 20; i < 200; i++) await bounce(i); expect((await row(c)).status).toBe("sending");
  });
  it("a file with no address in it isn't the list of who has unsubscribed", async () => {
    const s = await studio(); await rows("update mkt_brands set none_said_no_at = null where workspace_id = $1::uuid", s.t.ws); const in_ = async () => (await rows("select mkt_noes_in($1) as x", s.brands[0].id))[0].x;
    await s.bring(await s.source({ means: "said_no", basis: null, rows: 2 }), { email: "nope" }, { email: "" }); expect(await in_()).toBe(false);
    await s.bring(await s.source({ means: "said_no", basis: null, rows: 2 }), ...mail(0, 0)); expect(await in_()).toBe(true);
  });
  it("test emails come out of the month too, to the email, and one that's refused counts towards nothing", async () => {
    const s = await studio({ cap: 10 }), test = (n: number) => svc("mkt_svc_test", { p_ws: s.t.ws, p_count: n, p_now: at(0) }), used = async () => (await rows("select o.tests, u.sent from mkt_settings o join mkt_usage u using (workspace_id) where workspace_id = $1::uuid", s.t.ws))[0];
    expect([await test(11), await test(9), await test(2), await used(), await test(1), await test(1), await used()]).toEqual([false, true, false, { tests: 9, sent: 9 }, true, false, { tests: 10, sent: 10 }]);
  });
});

it.each([["live", false], ["all", true]])("runs on %s, twice, and again after 0062", async (_n, all) => {
  const pg = await freshDatabase(migrationFiles().filter((f) => all || f.slice(0, 4) <= "0050" || /^006[123]/.test(f)));
  for (const f of ["0063_campaigns.sql", "0062_crm.sql", "0063_campaigns.sql"]) await applyFile(pg, f);
  const [r] = (await pg.query<any>("select (select count(*)::int from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\\_%') as tables, (select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\\_%') as functions")).rows;
  console.log(_n, r);
  await pg.close();
  expect(r.tables).toBeGreaterThan(10);
}, 200_000);
