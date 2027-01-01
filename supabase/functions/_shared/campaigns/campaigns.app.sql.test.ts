// @vitest-environment node
// What the app may ask of Campaigns' database, who may, and exactly what comes back; a no against every way back in; and what's left when somebody, or a whole
// workspace, has gone. On live's migrations and on all of them. (How one send goes is campaigns.sql.test.ts's, and what the pages make of it campaignsSuite.ts's.)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, freshDatabase, migrationFiles, migrationSql, type Pg } from "../../../tests/pglite/harness.ts";
// @ts-ignore -- a plain Node script
import { bundle, verifySelect } from "../../../../scripts/bundle-migrations.mjs";
import { client, team, type Team } from "../crm/serverTestkit.ts";
import { fold } from "../crm/values.ts";
import { pausedWords } from "./words.ts";

type Any = any;
type Row = Record<string, Any>;
const LIVE = (f: string) => f.slice(0, 4) <= "0050" || /^006[123]/.test(f);
const repo = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
const NOW = Date.now(), at = (min: number) => new Date(NOW + min * 60_000).toISOString(), DAY = 24 * 60;
/** a value inside a statement */
const q = (v: unknown): string => (v === null ? "null" : typeof v === "number" ? String(v) : `'${(typeof v === "string" ? v : JSON.stringify(v)).replace(/'/g, "''")}'`);
const EVERYONE = { include: [{ everyone: true }], exclude: [] };

// ---------- an answer against types.ts itself: a key too many or too few, the wrong kind of thing, a word that isn't one of those it may be ----------
const FILE = fileURLToPath(new URL("./types.ts", import.meta.url)), program = ts.createProgram([FILE], { strict: true, noEmit: true, target: ts.ScriptTarget.ES2020 }), checker = program.getTypeChecker();
const typeOf = (name: string): ts.Type => checker.getDeclaredTypeOfSymbol(checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(FILE)!)!).find((s) => s.name === name)!);
/** What may be null, and which of the two has been seen so far. */
const nulls = new Map<string, Set<boolean>>();
function wrong(v: unknown, t: ts.Type, path: string): string[] {
  const not = (what: string) => [`${path}: ${JSON.stringify(v)?.slice(0, 80)} isn't ${what}`], F = ts.TypeFlags;
  if (t.isUnion()) { const each = t.types.map((x) => wrong(v, x, path)); return each.some((x) => !x.length) ? [] : each.sort((a, b) => b.length - a.length)[0]; }
  if (t.flags & F.Null) return v === null ? [] : not("null");
  if (t.flags & F.Undefined) return v === undefined ? [] : not("missing");
  if (t.isStringLiteral() || t.isNumberLiteral()) return v === t.value ? [] : not(JSON.stringify(t.value));
  if (t.flags & F.BooleanLiteral) return String(v) === checker.typeToString(t) && typeof v === "boolean" ? [] : not(checker.typeToString(t));
  if (t.flags & F.Number) return typeof v === "number" ? [] : not("a number");
  if (t.flags & F.String || t.isIntersection()) return typeof v === "string" ? [] : not("words");                          // (an intersection: PausedWhy's "or any other")
  if (checker.isArrayType(t)) { const of = checker.getTypeArguments(t as ts.TypeReference)[0]; return Array.isArray(v) ? v.flatMap((x, i) => wrong(x, of, `${path}[${i}]`)) : not("a list"); }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return not("an object");
  const any = t.getStringIndexType(), props = checker.getPropertiesOfType(t), out: string[] = [];
  for (const p of props) {
    const type = checker.getTypeOfSymbol(p), name = (t.aliasSymbol ?? t.getSymbol())?.name ?? "__type", key = `${name === "__type" ? path.replace(/\[\d+\]/g, "") : name}.${p.name}`, said = (p.valueDeclaration as ts.PropertySignature | undefined)?.type?.getText() ?? "";
    if (!(p.name in v)) { if (!(p.flags & ts.SymbolFlags.Optional)) out.push(`${path}.${p.name}: missing`); continue; }
    const x = (v as Row)[p.name];
    if (type.isUnion() && type.types.some((y) => y.flags & F.Null)) nulls.set(key, (nulls.get(key) ?? new Set()).add(x === null));
    out.push(...wrong(x, type, `${path}.${p.name}`));
    if (/\bIsoTime\b/.test(said) && typeof x === "string" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(x)) out.push(`${path}.${p.name}: ${x} isn't a time`);
  }
  for (const k of Object.keys(v)) if (!props.some((p) => p.name === k)) out.push(...(any ? wrong((v as Row)[k], any, `${path}.${k}`) : [`${path}.${k}: nobody asked for that`]));
  return out;
}
const fits = (v: unknown, type: string, list = false) => { expect(list ? (v as unknown[]).flatMap((x, i) => wrong(x, typeOf(type), `${type}[${i}]`)) : wrong(v, typeOf(type), type)).toEqual([]); return v as Any; };

describe.each([["live’s migrations", LIVE], ["all of them", () => true]])("on %s", (_name, use) => {
  let pg: Pg;
  beforeAll(async () => { pg = await freshDatabase(migrationFiles().filter(use)); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  // (one clock and one worker for everybody: what an earlier test left on its way isn't to take its turn)
  beforeEach(async () => { await rows("update mkt_campaigns set status = 'cancelled' where status in ('sending', 'scheduled', 'paused')"); await rows("update mkt_worker set token = null, lease_until = null, wait_until = null"); });

  const rows = async (sql: string, ...p: unknown[]) => (await pg.query<Row>(sql, p)).rows;
  const one = async (sql: string, ...p: unknown[]) => Object.values((await rows(sql, ...p))[0] ?? {})[0] as Any;
  const svc = async (fn: string, args: object = {}) => { const r = await client(pg, null).rpc(fn, args as Any); if (r.error) throw new Error(`${fn}: ${r.error.message}`); return r.data as Any; };
  /** As somebody (null: nobody who's signed in; SERVER: an edge function), and undone again: "yes", or what they were told. */
  const SERVER = "server", asked = async (who: string | null, sql: string, first = ""): Promise<string> => {
    class Undone extends Error {}
    let said = "yes";
    await pg.transaction(async (t) => {
      if (first) await t.exec(first);
      const role = who === SERVER ? "service_role" : who ? "authenticated" : "anon";
      await t.query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)", [role, JSON.stringify(who && who !== SERVER ? { sub: who, role } : { role })]);
      await t.query(sql).catch((e: Error) => { said = /^permission denied for (function|table)/.test(e.message) ? "shut" : e.message; });
      throw new Undone();
    }).catch((e) => { if (!(e instanceof Undone)) throw e; });
    return said;
  };

  let made = 0;
  type Studio = Awaited<ReturnType<typeof studio>>;
  /** Ann owns it, Kim's an admin, Sue may send, Wes may write, Max is a member and Gus a guest. (Somebody put Gus down for both: that opens nothing.) */
  async function studio(o: { brands?: number; cap?: number; floor?: number; oneCompany?: boolean } = {}) {
    const t: Team = await team(pg, { ann: "owner", kim: "admin", sue: "member", wes: "member", max: "member", gus: "guest" }), ws = t.ws, n = ++made, them = (...x: string[]) => `{${x.map((w) => t.people[w]).join(",")}}`;
    await rows("insert into mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap, one_company, senders, writers, tenant) values ($1::uuid, true, $2, $2, $3, $4::uuid[], $5::uuid[], $6)", ws, o.cap ?? 600_000, o.oneCompany ?? true, them("sue", "gus"), them("wes", "gus"), `ws-${n}`);
    const brands: { id: number; domain: number }[] = [];
    const addBrand = async (i = brands.length) => {
      const domain = await one("insert into mkt_domains (workspace_id, domain, state, made_at, cap_floor) values ($1::uuid, $2, 'ready', now(), $3) returning id", ws, `news${n}-${i}.northwind.example`, o.floor ?? 100_000);
      brands.push({ domain, id: await one("insert into mkt_brands (workspace_id, domain_id, name, from_email, none_said_no_at) values ($1::uuid, $2, $3, $4, now()) returning id", ws, domain, `Brand ${i + 1}`, `hello@news${n}-${i}.northwind.example`) });
    };
    for (let i = 0; i < (o.brands ?? 1); i++) await addBrand();
    const say = async (who: string, fn: string, args: object = {}) => { const r = await client(pg, t.people[who]).rpc(fn, { p_ws: ws, ...args }); if (r.error) throw new Error(`${fn}: ${r.error.message}`); return r.data as Any; };
    const refused = async (who: string, fn: string, args: object = {}) => { const r = await client(pg, t.people[who]).rpc(fn, { p_ws: ws, ...args }); expect(r.error, `${fn} by ${who}`).toBeTruthy(); return r.error.message as string; };
    /** a whole file, from the first row to the last */
    const file = async (people: object[], x: object = {}) => {
      const id = await say("ann", "mkt_new_source", { p: { kind: "file", means: "people", brandId: brands[0]?.id ?? null, name: "People.csv", basis: "consent", told: "Ticked the box.", dated: "2026-01-05", rowsTotal: people.length, ...x } }); let got: Any;
      for (let i = 0; i < people.length; i += 2000) got = await say("ann", "mkt_import", { p_source: id, p_from: i, p_rows: people.slice(i, i + 2000) });
      return { id: id as number, got };
    };
    let key = "";
    const door = async (people: object[]) => { key ||= (await say("ann", "mkt_new_door", { p_brand: brands[0].id, p_name: "Bookings", p_basis: "consent", p_told: "" })).secret; return await svc("mkt_svc_door", { p_secret_hash: createHash("sha256").update(key).digest("hex"), p_rows: people }); };
    const idOf = (email: string): Promise<number> => one("select id from mkt_contacts where workspace_id = $1::uuid and email = $2", ws, email);
    const draft = async (x: object = {}) => (await say("wes", "mkt_save_campaign", { p_id: null, p: { name: "News", brandId: brands[0]?.id ?? null, subject: "Hello", audience: EVERYONE, ...x }, p_based_on: null })) as { id: number; updatedAt: string };
    const schedule = (c: { id: number; updatedAt: string }, x: object = {}) => svc("mkt_svc_schedule", { p_campaign: c.id, p_by: t.people.ann, p_based_on: c.updatedAt, p_frozen: { from: "Northwind <hello@northwind.example>", replyTo: null, subject: "Hello", html: "<p>Hi</p>", text: "Hi", slots: [], linkHost: "links.northwind.example", opens: true },
      p_links: ["https://northwind.example/a", "https://northwind.example/b"], p_expected: 100_000, p_send_at: at(2), p_stop_at: at(3 * DAY), p_now: at(0), ...x });
    /** written, scheduled and sent, all the way: who got it */
    const send = async (audience: object = EVERYONE, brand = brands[0].id) => { const c = await draft({ audience, brandId: brand }); await schedule(c); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(2) }); return { id: c.id, got: (await work(3)).map((r) => r.email).sort() }; };
    return { t, ws, brands, addBrand, say, refused, file, door, idOf, draft, schedule, send, as: (who: string) => t.people[who] };
  }
  /** what the function does each minute, with an Amazon that takes everything */
  async function work(min: number, o: { batches?: number; now?: (min: number) => string } = {}) {
    const token = crypto.randomUUID(), out: { id: number; email: string }[] = [], time = (o.now ?? at)(min);
    expect(await svc("mkt_svc_lease", { p_token: token, p_seconds: 90, p_now: time })).toBe(true);
    for (let i = 0; i < (o.batches ?? 1e6); i++) {
      const batch = crypto.randomUUID(), got = await svc("mkt_svc_claim", { p_token: token, p_batch: batch, p_limit: 50, p_now: time });
      if (got.done) break;
      if (got.canary) await svc("mkt_svc_event", { p_campaign: got.campaign, p_contact: 0, p_kind: "dead", p_detail: "", p_now: time });
      if (got.rows.length) await svc("mkt_svc_result", { p_campaign: got.campaign, p_batch: batch, p_now: time, p_rows: got.rows.map((r: Any) => ({ id: r.id, status: "sent" })) });
      out.push(...got.rows);
    }
    await svc("mkt_svc_lease", { p_token: token, p_seconds: 0, p_now: time });
    return out;
  }

  // ---------- who may ----------
  /** A workspace with one of everything, and every function the app may call: what somebody has to be, and a call that works. */
  async function whole(s: Studio) {
    const w = q(s.ws), b = s.brands[0].id;
    await s.say("ann", "mkt_save_field", { p_key: "city", p_label: "City", p_type: "text" });
    await s.file([{ email: "ada@acme.example", first: "Ada", attrs: { city: "Leeds" } }, { email: "bo@acme.example" }]);
    const ada = await s.idOf("ada@acme.example"), half = await s.say("ann", "mkt_new_source", { p: { kind: "file", means: "people", brandId: b, name: "Half.csv", basis: "consent", told: "", dated: null, rowsTotal: 10 } });
    const door = (await s.say("ann", "mkt_new_door", { p_brand: b, p_name: "Bookings", p_basis: "consent", p_told: "" })).id, list = await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "VIP", p_kind: "list", p_rules: null });
    const sent = (await one("insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, started_at) values ($1::uuid, $2, 'Sent', 'sending', '{}', now()) returning id", s.ws, b)) as number;
    await rows("insert into mkt_sends (campaign_id, contact_id, status, sent_at) values ($1, $2, 'sent', now())", sent, ada);
    const stopped = await one("insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, paused_why) values ($1::uuid, $2, 'Stopped', 'paused', '{}', 'BOUNCES') returning id", s.ws, b), { id: draft, updatedAt } = await s.draft(); await rows("insert into mkt_sends (campaign_id, contact_id) values ($1, $2)", stopped, ada);
    const calls: Record<string, ["write" | "send" | "admin", string]> = {
      mkt_setup: ["write", `mkt_setup(${w})`], mkt_contacts_page: ["write", `mkt_contacts_page(${w}, '{}')`], mkt_contact: ["write", `mkt_contact(${w}, ${ada})`], mkt_count: ["write", `mkt_count(${w}, ${b}, ${q(EVERYONE)})`],
      mkt_save_contact: ["write", `mkt_save_contact(${w}, ${ada}, '{"firstName": "Ada"}')`], mkt_say_no: ["write", `mkt_say_no(${w}, '{ada@acme.example}', ${b})`],
      mkt_new_source: ["write", `mkt_new_source(${w}, '{"kind": "hand", "means": "people", "brandId": ${b}, "name": "By hand", "basis": "consent"}')`], mkt_import: ["write", `mkt_import(${w}, ${half}, 0, '[{"email": "cy@acme.example"}]')`],
      mkt_save_field: ["write", `mkt_save_field(${w}, 'plan', 'Plan', 'text')`], mkt_delete_field: ["write", `mkt_delete_field(${w}, 'city')`],
      mkt_save_audience: ["write", `mkt_save_audience(${w}, ${list}, 'VIPs', 'list', null)`], mkt_delete_audience: ["write", `mkt_delete_audience(${w}, ${list})`], mkt_audience_change: ["write", `mkt_audience_change(${w}, ${list}, '{${ada}}', null, null)`],
      mkt_campaigns_page: ["write", `mkt_campaigns_page(${w}, null, 'once')`], mkt_campaign: ["write", `mkt_campaign(${w}, ${draft})`], mkt_save_campaign: ["write", `mkt_save_campaign(${w}, ${draft}, '{"subject": "Hi"}', ${q(updatedAt)})`],
      mkt_copy_campaign: ["write", `mkt_copy_campaign(${w}, ${draft}, 'template')`], mkt_delete_campaign: ["write", `mkt_delete_campaign(${w}, ${draft})`], mkt_report: ["write", `mkt_report(${w}, ${sent})`], mkt_report_people: ["write", `mkt_report_people(${w}, ${sent}, 'sent', null, 100)`],
      mkt_export_contacts: ["send", `mkt_export_contacts(${w}, 'all', null)`], mkt_stop: ["send", `mkt_stop(${w}, ${sent}, 'pause')`], "mkt_report_people (to take away)": ["send", `mkt_report_people(${w}, ${sent}, 'sent', null, 101)`],
      mkt_save_people: ["admin", `mkt_save_people(${w}, '{}', '{}', true)`], mkt_save_brand: ["admin", `mkt_save_brand(${w}, ${b}, '{"name": "Northwind"}')`], mkt_undo_source: ["admin", `mkt_undo_source(${w}, ${half})`],
      mkt_new_door: ["admin", `mkt_new_door(${w}, ${b}, 'Till', 'consent', '')`], mkt_door_off: ["admin", `mkt_door_off(${w}, ${door})`], mkt_forget: ["admin", `mkt_forget(${w}, ${ada})`], "mkt_stop (when it stopped by itself)": ["admin", `mkt_stop(${w}, ${stopped}, 'go')`],
    };
    return { calls, ada, half, door, list, sent, stopped, draft, updatedAt };
  }

  it("each thing is for whoever may do it and for nobody else, whoever asks and however", async () => {
    const s = await studio(), next = await studio(), { calls } = await whole(s), RANK = ["write", "send", "admin"], on = `update mkt_settings set enabled = false where workspace_id = ${q(s.ws)}`;
    // (somebody new to the list has to say who it's for here)
    const open = (await rows("select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\\_%' and has_function_privilege('authenticated', p.oid, 'execute') order by 1")).map((r) => r.proname);
    expect(open.filter((f) => f !== "mkt_my_workspaces" && !/^mkt_admin_/.test(f))).toEqual([...new Set(Object.keys(calls).map((c) => c.split(" ")[0]))].sort());
    const who: [string, string | null, number, string?][] = [["a guest", s.as("gus"), 0], ["a member nobody named", s.as("max"), 0], ["a writer", s.as("wes"), 1], ["a sender", s.as("sue"), 2], ["an admin", s.as("kim"), 3], ["the owner", s.as("ann"), 3],
      ["the owner of another workspace", next.as("ann"), 0], ["a sender who's suspended", s.as("sue"), 0, `update profiles set suspended = true where id = ${q(s.as("sue"))}`], ["a sender who has left", s.as("sue"), 0, `delete from workspace_members where workspace_id = ${q(s.ws)} and user_id = ${q(s.as("sue"))}`],
      ["the owner, once it's switched off", s.as("ann"), 0, on], ["nobody", null, -1]];
    const got: Row = {}, want: Row = {};
    for (const [name, id, rank, first] of who) for (const [call, [need, sql]] of Object.entries(calls)) {
      const said = await asked(id, `select ${sql}`, first);
      got[`${name}: ${call}`] = said.replace(/^CRM_FORBIDDEN .*/, "no"); want[`${name}: ${call}`] = rank < 0 ? "shut" : rank > RANK.indexOf(need) ? "yes" : "no";
    }
    expect(got).toEqual(want);
    // which workspaces it's on in, for each of them
    const mine = async (u: string) => (await client(pg, u).rpc("mkt_my_workspaces")).data;
    expect([await mine(s.as("wes")), await mine(s.as("max")), await mine(s.as("gus"))]).toEqual([[{ mkt_my_workspaces: s.ws }], [], []]);
    expect((await client(pg, s.as("wes")).from("mkt_settings").select("workspace_id")).data).toEqual([{ workspace_id: s.ws }]); expect((await client(pg, s.as("max")).from("mkt_settings").select("workspace_id")).data).toEqual([]);
    // the one who's asked knows what to do about it, and nobody else is told whether it's on there
    expect([await s.refused("wes", "mkt_stop", { p_id: 1, p_do: "go" }), await s.refused("sue", "mkt_forget", { p_contact: 1 }), await s.refused("max", "mkt_contacts_page", { p_ask: {} })]).toEqual(["CRM_FORBIDDEN You can write campaigns here, but not send or export. Ask an owner or admin.", "CRM_FORBIDDEN Only an owner or admin can do that.", "CRM_FORBIDDEN Campaigns isn’t open to you in this workspace. Ask an owner or admin."]);
    const there = await asked(next.as("ann"), `select ${calls.mkt_contacts_page[1]}`); expect(await asked(next.as("ann"), `select ${calls.mkt_contacts_page[1]}`, on)).toBe(there);
  }, 60_000);

  it("Kanbo's own admin switches it on, and doesn't see anybody's people", async () => {
    const s = await studio(), { calls, stopped } = await whole(s), [boss] = Object.values((await team(pg, { tess: "owner" })).people);
    const own = [`mkt_admin_state()`, `mkt_admin_set(${q(s.ws)}, true, 10, 20)`, `mkt_admin_go(${stopped})`, `mkt_admin_domain(${s.brands[0].domain}, 2000)`], admin = `update profiles set is_admin = true where id = ${q(boss)}`;
    for (const sql of own) expect([await asked(boss, `select ${sql}`, admin), await asked(s.as("ann"), `select ${sql}`), await asked(null, `select ${sql}`)], sql).toEqual(["yes", "CRM_FORBIDDEN That’s for Kanbo’s own admin.", "shut"]);
    for (const [name, [, sql]] of Object.entries(calls)) expect(await asked(boss, `select ${sql}`, admin), name).toMatch(/^CRM_FORBIDDEN/);
  });

  it("what's the server's is nobody else's, and no table is read or written but for whether it's on", async () => {
    const s = await studio(), { sent, ada } = await whole(s);
    const shut = (await rows("select p.oid::regprocedure::text as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\\_%' and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')")).map((r) => r.sig as string);
    expect(shut.filter((f) => f.startsWith("mkt_svc_")).length).toBeGreaterThan(15);
    // (and none of them can be made to call somebody else's function by the same name)
    expect(await rows("select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'mkt\\_%' and prosecdef and not coalesce(proconfig @> '{search_path=public}', false)")).toEqual([]);
    for (const sql of [`mkt_svc_unsubscribe(${sent}, ${ada}, 'all')`, `mkt_svc_back(${sent}, ${ada}, ${s.brands[0].id})`, `mkt_svc_who(${sent}, ${ada})`, `mkt_svc_tick()`, `mkt_people(${q(s.ws)}, '{${ada}}')`, `mkt_no(${q(s.ws)}, '{${ada}}', null, 'page')`]) expect([await asked(s.as("ann"), `select ${sql}`), await asked(null, `select ${sql}`)], sql).toEqual(["shut", "shut"]);
    for (const { t } of await rows("select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\\_%'")) {
      expect([await asked(s.as("ann"), `select 1 from ${t}`), await asked(null, `select 1 from ${t}`), await asked(s.as("ann"), `delete from ${t}`), await asked(null, `delete from ${t}`)], t).toEqual([t === "mkt_settings" ? "yes" : "shut", "shut", "shut", "shut"]);
    }
  });

  /** Everything a workspace has, as one line that changes when any of it does. */
  const all = (ws: string) => one(`select md5(string_agg(x, '|' order by x)) from (select 's' || t::text as x from mkt_settings t where workspace_id = $1::uuid union all select 'd' || t::text from mkt_domains t where workspace_id = $1::uuid union all select 'b' || t::text from mkt_brands t where workspace_id = $1::uuid
    union all select 'f' || t::text from mkt_fields t where workspace_id = $1::uuid union all select 'a' || t::text from mkt_audiences t where workspace_id = $1::uuid union all select 'o' || t::text from mkt_sources t where workspace_id = $1::uuid union all select 'c' || t::text from mkt_campaigns t where workspace_id = $1::uuid
    union all select 'p' || t::text from mkt_contacts t where workspace_id = $1::uuid union all select 'l' || t::text from mkt_log t where workspace_id = $1::uuid union all select 'k' || t::text from mkt_consents t join mkt_contacts c on c.id = t.contact_id where c.workspace_id = $1::uuid
    union all select 'm' || t::text from mkt_audience_members t join mkt_audiences a on a.id = t.audience_id where a.workspace_id = $1::uuid union all select 'e' || t::text from mkt_sends t join mkt_campaigns c on c.id = t.campaign_id where c.workspace_id = $1::uuid
    union all select 'u' || t::text from crm_unsubscribes t where workspace_id = $1::uuid union all select 'g' || t::text from crm_forgotten t where workspace_id = $1::uuid) z`, ws);
  it("two admins at one moment: each changes their own part of who may use it, and the log says what they changed", async () => {
    const s = await studio(), who = async () => (({ writers, senders, oneCompany }) => ({ writers: writers.sort(), senders: senders.sort(), oneCompany }))(await s.say("wes", "mkt_setup")), save = (by: string, x: object) => s.say(by, "mkt_save_people", { p_writers: null, p_senders: null, p_one_company: null, ...x }), [sue, wes, max] = ["sue", "wes", "max"].map(s.as);
    await save("ann", { p_writers: [wes, max] }); await save("kim", { p_one_company: false }); expect(await who()).toEqual({ writers: [wes, max].sort(), senders: [sue], oneCompany: false });
    await save("ann", { p_senders: [] }); expect(await who()).toEqual({ writers: [wes, max].sort(), senders: [], oneCompany: false });
    expect((await rows("select detail from mkt_log where workspace_id = $1::uuid and what = 'changed who may use it' order by id", s.ws)).map((r) => r.detail)).toEqual([{ writers: [wes, max] }, { oneCompany: false }, { senders: [] }]);
  });
  it("that nobody has unsubscribed is written down when it's said and when it's taken back, and not when nothing changed", async () => {
    const s = await studio(), b = s.brands[0].id, say = (noneSaidNo: boolean) => s.say("ann", "mkt_save_brand", { p_id: b, p: { noneSaidNo, name: "Northwind" } }); for (const x of [true, false, false, true, true]) await say(x);
    expect((await rows("select what from mkt_log where workspace_id = $1::uuid order by id", s.ws)).map((r) => r.what)).toEqual(["took back that nobody has said no", "said nobody has said no"]);
  });
  it("somebody says after all that people have unsubscribed: nothing goes until their list is in, so what's on its way has to be stopped first", async () => {
    const s = await studio({ brands: 2 }), [one_, two] = s.brands.map((b) => b.id), took = (brand: number) => s.say("ann", "mkt_save_brand", { p_id: brand, p: { noneSaidNo: false } }), told = (brand: number) => s.refused("ann", "mkt_save_brand", { p_id: brand, p: { name: "Northwind", noneSaidNo: false } });
    await s.file([{ email: "ada@acme.example" }, { email: "left@acme.example" }]); let c = await s.draft(); await s.schedule(c); const why = "CRM_INVALID “News” is still to go out, and whoever has unsubscribed would get it. Stop it first, or take it back to a draft.";
    expect(await told(one_)).toBe(why); await took(two); expect(await rows("select name, none_said_no_at is null as took from mkt_brands where workspace_id = $1::uuid order by id", s.ws)).toEqual([{ name: "Brand 1", took: false }, { name: "Brand 2", took: true }]);
    // taken back to a draft it may be said, and then it's the draft that can't go
    await s.say("ann", "mkt_stop", { p_id: c.id, p_do: "draft" }); await took(one_); c = { id: c.id, updatedAt: await one("select to_json(updated_at) #>> '{}' from mkt_campaigns where id = $1", c.id) }; await expect(s.schedule(c)).rejects.toThrow("Import the list of who has unsubscribed from this brand first");
    // with their list in there's nothing to wait for
    await s.say("ann", "mkt_save_brand", { p_id: one_, p: { noneSaidNo: true } }); await s.schedule(c); await s.file([{ email: "left@acme.example" }], { means: "said_no", basis: null }); await took(one_); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(2) }); expect((await work(3)).map((r) => r.email)).toEqual(["ada@acme.example"]);
  });
  it("Kanbo's admin sees how many a stopped one was sent to, whether anybody has looked at its report or not", async () => {
    const s = await studio(), { boss } = (await team(pg, { boss: "owner" })).people; await rows("update profiles set is_admin = true where id = $1::uuid", boss); await s.file(Array.from({ length: 120 }, (_, i) => ({ email: `p${i}@acme.example` })));
    const c = await s.draft(); await s.schedule(c); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(2) }); await work(3, { batches: 2 }); await rows("update mkt_campaigns set status = 'paused', paused_why = 'BOUNCES' where id = $1", c.id);
    expect((await client(pg, boss).rpc("mkt_admin_state")).data.workspaces.find((w: Any) => w.workspaceId === s.ws).paused).toEqual([{ id: c.id, name: "News", why: "BOUNCES", people: 120, sent: 100, letGo: 0 }]);
  });
  it("another workspace's numbers reach nothing of theirs, wherever one can be given", async () => {
    const s = await studio(), next = await studio(), mine = await whole(s), b = s.brands[0].id, th = await whole(next), B = next.brands[0].id, before = await all(next.ws);
    const ann = (fn: string, args: object) => client(pg, s.as("ann")).rpc(fn, { p_ws: s.ws, ...args }).then((r: Any) => r.error?.message ?? r.data), gone = /^CRM_NOT_FOUND /;
    const src = { kind: "hand", means: "people", brandId: b, name: "By hand", basis: "consent" }, pick = (audience: number, side = "include") => ({ include: [], exclude: [], [side]: [{ audience }] }), rule = { join: "and", items: [{ field: "$campaign", op: "got", value: String(th.sent) }] };
    for (const [fn, args] of [
      ["mkt_contacts_page", { p_ask: { brandId: B, show: "can_get" } }], ["mkt_contacts_page", { p_ask: { audience: th.list } }], ["mkt_contact", { p_id: th.ada }], ["mkt_save_contact", { p_id: th.ada, p: { firstName: "Eve" } }], ["mkt_forget", { p_contact: th.ada }], ["mkt_say_no", { p_emails: ["ada@acme.example"], p_brand: B }],
      ["mkt_new_source", { p: { ...src, brandId: B } }], ["mkt_new_source", { p: { ...src, audienceId: th.list } }], ["mkt_import", { p_source: th.half, p_from: 0, p_rows: [{ email: "eve@acme.example" }] }], ["mkt_undo_source", { p_source: th.half }], ["mkt_new_door", { p_brand: B, p_name: "Till", p_basis: "consent", p_told: "" }], ["mkt_door_off", { p_source: th.door }],
      ["mkt_save_brand", { p_id: B, p: { name: "Mine" } }], ["mkt_save_brand", { p_id: b, p: { domainId: next.brands[0].domain } }], ["mkt_save_audience", { p_id: th.list, p_name: "Mine", p_kind: "list", p_rules: null }], ["mkt_audience_change", { p_id: th.list, p_add: [mine.ada], p_add_emails: null, p_remove: [th.ada] }],
      ["mkt_count", { p_brand: B, p_audience: EVERYONE }], ["mkt_count", { p_brand: b, p_audience: pick(th.list) }], ["mkt_count", { p_brand: b, p_audience: { ...EVERYONE, exclude: [{ audience: th.list }] } }], ["mkt_campaign", { p_id: th.draft }], ["mkt_save_campaign", { p_id: th.draft, p: { subject: "Mine" }, p_based_on: null }],
      ["mkt_save_campaign", { p_id: mine.draft, p: { brandId: B }, p_based_on: null }], ["mkt_save_campaign", { p_id: mine.draft, p: { audience: pick(th.list, "exclude") }, p_based_on: null }], ["mkt_copy_campaign", { p_id: th.draft, p_kind: "once" }], ["mkt_delete_campaign", { p_id: th.draft }], ["mkt_stop", { p_id: th.sent, p_do: "cancel" }], ["mkt_report", { p_id: th.sent }], ["mkt_report_people", { p_id: th.sent, p_what: "sent", p_after: null, p_limit: 100 }],
    ] as [string, object][]) expect(await ann(fn, args), `${fn} ${JSON.stringify(args)}`).toMatch(gone);
    // whose campaign a rule is about, and people put on a list by number
    expect(await ann("mkt_count", { p_brand: b, p_audience: { include: [{ rules: rule }], exclude: [] } })).toBe("CRM_INVALID A rule is about something that isn’t here any more.");
    expect(await ann("mkt_audience_change", { p_id: mine.list, p_add: [th.ada], p_add_emails: null, p_remove: null })).toEqual({ added: 0, removed: 0, unknown: [] });
    await ann("mkt_delete_audience", { p_id: th.list }); await ann("mkt_say_no", { p_emails: ["ada@acme.example"], p_brand: null });
    expect(await all(next.ws)).toBe(before);
  });

  it("whatever can't be done is refused in words, one too many of anything included", async () => {
    const s = await studio(), { ada, half, list, sent, stopped, draft, updatedAt } = await whole(s), w = q(s.ws), b = s.brands[0].id, d = s.brands[0].domain, [boss] = Object.values((await team(pg, { tess: "owner" })).people);
    const wes = s.as("wes"), sue = s.as("sue"), kim = s.as("kim"), admin = `update profiles set is_admin = true where id = ${q(boss)};`, now = (more: string) => `now() + interval '${more}'`, none = 999_999_999;
    const stop = (why: string, more = "") => `update mkt_campaigns set paused_why = ${q(why)}${more} where id = ${stopped};`, past = ", stop_at = now() - interval '1 minute'", had = `update mkt_sends set status = 'sent' where campaign_id = ${stopped};`, nobody = `delete from mkt_sends where campaign_id = ${stopped};`;
    const many = (n: number, item: string) => `jsonb_build_object('include', (select jsonb_agg(${item}) from generate_series(1, ${n})))`, plan = (expected: string, from: string, to: string) => `mkt_svc_schedule(${draft}, ${q(s.as("ann"))}, ${q(updatedAt)}, '{}', '{}', ${expected}, ${from}, ${to})`;
    const source = (x: object) => `mkt_new_source(${w}, ${q({ kind: "file", means: "people", brandId: b, name: "People.csv", basis: "consent", rowsTotal: 1, ...x })})`;
    const told: [who: string, call: string, words: string, first?: string][] = [
      [wes, `mkt_contacts_page(${w}, '{}')`, "CRM_FORBIDDEN Campaigns isn’t switched on here.", `update mkt_settings set enabled = false where workspace_id = ${w}`],
      [wes, `mkt_count(${w}, ${b}, '{"include": {}}')`, "CRM_INVALID That audience can’t be read."], [wes, `mkt_count(${w}, ${b}, '{"include": [{"everyone": 1}]}')`, "CRM_INVALID That audience can’t be read."],
      [wes, `mkt_count(${w}, ${b}, ${many(50, `'{"everyone": true}'::jsonb`)})`, "yes"], [wes, `mkt_count(${w}, ${b}, ${many(51, `'{"everyone": true}'::jsonb`)})`, "CRM_INVALID That audience can’t be read."],
      [wes, source({ kind: "door" }), "CRM_INVALID That import can’t be read. Start it again."], [wes, source({ means: "all" }), "CRM_INVALID That import can’t be read. Start it again."], [wes, source({ basis: "because" }), "CRM_INVALID That import can’t be read. Start it again."],
      [wes, `mkt_import(${w}, ${half}, 0, '{"email": "cy@acme.example"}')`, "CRM_INVALID Those rows can’t be read."], [wes, `mkt_import(${w}, ${half}, 0, null)`, "CRM_INVALID Those rows can’t be read."],
      [wes, `mkt_save_field(${w}, 'more', 'More', 'text')`, "CRM_LIMIT That’s 100 columns, which is the most. Delete one you don’t need first.", `insert into mkt_fields (workspace_id, key, label, type) select ${w}, 'c' || i, 'C', 'text' from generate_series(1, 99) i`],
      [wes, `mkt_save_field(${w}, 'more', repeat('x', 81), 'text')`, "CRM_INVALID Keep the column’s name under 80 letters."], [wes, `mkt_save_audience(${w}, null, repeat('x', 200), 'list', null)`, "yes"], [wes, `mkt_save_audience(${w}, null, repeat('x', 201), 'list', null)`, "CRM_INVALID Keep the audience’s name under 200 letters."],
      [wes, `mkt_save_audience(${w}, null, 'More', 'list', null)`, "CRM_LIMIT That’s 500 audiences, which is the most. Delete one you don’t need first.", `insert into mkt_audiences (workspace_id, name, kind) select ${w}, 'A', 'list' from generate_series(1, 499)`],
      [wes, `mkt_audience_change(${w}, ${list}, array_fill(${ada}::bigint, '{9999}'), '{ada@acme.example}', null)`, "yes"], [wes, `mkt_audience_change(${w}, ${list}, array_fill(${ada}::bigint, '{9999}'), '{ada@acme.example}', '{${ada}}')`, "CRM_LIMIT Change up to 10,000 people at a time."],
      [wes, `mkt_save_campaign(${w}, ${draft}, jsonb_build_object('html', repeat('x', 1000000)), null)`, "yes"], ...["html', repeat('x', 1000001)", "design', jsonb_build_object('words', repeat('x', 1000000))"].map((x): [string, string, string] => [wes, `mkt_save_campaign(${w}, ${draft}, jsonb_build_object('${x}), null)`, "CRM_INVALID That email is too big to keep. Take something out of it."]),
      [wes, `mkt_save_campaign(${w}, ${draft}, jsonb_build_object('audience', ${many(50, `jsonb_build_object('rules', jsonb_build_object('join', 'or', 'items', (select jsonb_agg(jsonb_build_object('field', 'email', 'op', 'contains', 'value', repeat('x', 200))) from generate_series(1, 8))))`)}), null)`, "CRM_INVALID That’s too many people picked one way and another. Make an audience of them first."],
      [wes, `mkt_copy_campaign(${w}, ${draft}, 'welcome')`, "CRM_INVALID That kind of campaign can’t be made here."], [sue, `mkt_stop(${w}, ${sent}, 'again')`, "CRM_INVALID That can’t be done with a campaign."], [sue, `mkt_stop(${w}, ${sent}, null)`, "CRM_INVALID That can’t be done with a campaign."],
      [kim, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_INVALID Its sending domain isn’t working yet. Check it in Settings first.", `${stop("DOMAIN")} update mkt_domains set state = 'broken' where id = ${d}`], [kim, `mkt_stop(${w}, ${stopped}, 'go')`, "yes", stop("DOMAIN")],
      [sue, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_INVALID It was only to go out until a time that has passed. Take it back to a draft, or make a copy, and choose again.", stop("LATE", past)], [sue, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_INVALID It was only to go out until a time that has passed. Make a copy for whoever hasn’t had it.", stop("MONTHLY_CAP", past) + had],
      [kim, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_INVALID “Half.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first.", stop("LATE") + nobody], [kim, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_FORBIDDEN Only Kanbo can let this one go on.", stop("EVENTS_DOWN")], [kim, `mkt_stop(${w}, ${stopped}, 'go')`, "CRM_FORBIDDEN It has stopped for this twice, so only Kanbo can let it go on.", stop("BOUNCES", ", let_go = 1")],
      [kim, `mkt_save_brand(${w}, null, '{"name": "More"}')`, "CRM_LIMIT That’s 100 brands, which is the most.", `insert into mkt_brands (workspace_id, name) select ${w}, 'B' from generate_series(1, 99)`], [kim, `mkt_new_door(${w}, ${b}, 'Till', 'consent', repeat('x', 2001))`, "CRM_INVALID Keep what they were told under 2,000 letters."],
      [boss, `mkt_admin_set(gen_random_uuid(), true, 1, 2)`, "CRM_NOT_FOUND That workspace isn’t here any more."], ...["null, 1, 2", "true, null, 2", "true, 1, null", "true, -1, 2", "true, 1, 100000001"].map((x): [string, string, string] => [boss, `mkt_admin_set(${w}, ${x})`, "CRM_INVALID Say how many emails a month it has, and where the month stops."]),
      [boss, `mkt_admin_set(${w}, true, 0, 0)`, "CRM_INVALID Say where the month stops: it’s your Amazon bill."], [boss, `mkt_admin_set(${w}, false, 0, 0)`, "yes"], [boss, `mkt_admin_set(${w}, true, 10, 9)`, "CRM_INVALID The month can’t stop before what’s included has been sent."],
      ...[sent, none].map((x): [string, string, string] => [boss, `mkt_admin_go(${x})`, "CRM_INVALID It isn’t stopped any more."]), [boss, `mkt_admin_go(${stopped})`, "CRM_INVALID It isn’t stopped any more.", `update mkt_campaigns set paused_why = null where id = ${stopped};`],
      [boss, `mkt_admin_go(${stopped})`, "CRM_INVALID It was only to go out until a time that has passed, so it can’t go on. They can make a copy.", stop("BOUNCES", past)], [boss, `mkt_admin_domain(${none}, 5)`, "CRM_NOT_FOUND That domain isn’t here any more."],
      ...[-1, 10_000_001].map((x): [string, string, string] => [boss, `mkt_admin_domain(${d}, ${x})`, "CRM_INVALID Give a number of emails a day."]), [boss, `mkt_admin_domain(${d}, null)`, "CRM_INVALID A workspace still has that domain. It’s taken away in its own Settings."],
      [SERVER, `mkt_svc_door('nobody’s', '[{"email": "cy@acme.example"}]')`, "CRM_FORBIDDEN That key isn’t one of Kanbo’s, or it has been turned off."], [SERVER, `mkt_svc_unsubscribe(0, ${ada}, 'brand', now(), ${none})`, "CRM_NOT_FOUND That brand isn’t here any more."], [SERVER, `mkt_svc_back(0, ${ada}, ${none})`, "CRM_NOT_FOUND That brand isn’t here any more."],
      [SERVER, plan("null", now("5 minutes"), now("1 day")), "CRM_INVALID Count who gets it first."], [SERVER, plan("5", now("5 minutes"), now("4 minutes")), "CRM_INVALID Pick a time that’s still to come."], [SERVER, plan("5", now("5 minutes"), "null"), "CRM_INVALID Pick a time that’s still to come."],
    ];
    const got: string[] = [], want: string[] = [];
    for (const [who, call, words, first = ""] of told) { got.push(`${call}: ${await asked(who, `select ${call}`, (who === boss ? admin : "") + first)}`); want.push(`${call}: ${words}`); }
    expect(got).toEqual(want);
  });

  it("whoever the page says can let one go on, can, and nobody else", async () => {
    const s = await studio(), { stopped } = await whole(s), said: Row = {}, does: Row = {}, go = (who: string, why: string | null, letGo: number) => asked(s.as(who), `select mkt_stop(${q(s.ws)}, ${stopped}, 'go')`, `update mkt_campaigns set paused_why = ${q(why)}, let_go = ${letGo} where id = ${stopped}`);
    for (const why of [null, "LATE", "AUDIENCE", "NOBODY", "MORE_PEOPLE", "MONTHLY_CAP", "EVENTS_DOWN", "BOUNCES", "REFUSED", "COMPLAINTS", "RENDER", "DOMAIN", "MAIL_FROM_DOMAIN_NOT_VERIFIED", "MESSAGE_REJECTED", "TOO_BIG", "INVALID_PARAMETER", "FAILED", "TENANT_PAUSED", "SETUP", "NOT_FOUND", "CONFIGURATION_SET_NOT_FOUND", "TEMPLATE_NOT_FOUND", "INVALID_SENDING_POOL_NAME", "SOMETHING_NEW"]) for (const letGo of [0, 1] as const) {
      const needs = pausedWords(why, { totals: null, expected: 1, letGo }).needs, key = `${why}, ${letGo}`; said[key] = { sue: needs === "send", kim: needs !== "kanbo" };
      const [sue, kim] = [await go("sue", why, letGo), await go("kim", why, letGo)]; does[key] = { sue: sue === "yes", kim: kim === "yes" }; for (const x of [sue, kim]) expect(x).toMatch(/^yes$|^CRM_FORBIDDEN /);
    }
    expect(does).toEqual(said);
  });

  it("nothing anybody types is ever a piece of a query", async () => {
    const s = await studio(), { list } = await whole(s), b = s.brands[0].id, evil = ["' or true --", "\\' or 1=1; drop table mkt_contacts; --", "%", "_", "$1", "$2", "{{x}}", "a\\", "'||(select link_key from mkt_worker)||'", "💥", "\u0001"];
    for (const x of evil) {
      const rules = (field: string, op: string) => ({ include: [{ rules: { join: "and", items: [{ field, op, value: x }] } }], exclude: [] });
      for (const op of ["is", "contains"]) for (const field of ["city", "email"]) expect((await s.say("wes", "mkt_count", { p_brand: b, p_audience: rules(field, op) })).get, `${field} ${op} ${x}`).toBe(0);
      expect((await s.say("wes", "mkt_contacts_page", { p_ask: { find: x } })).total, x).toBe(0);
      for (const sql of [{ p_audience: rules(x, "is") }, { p_audience: { include: [{ rules: { join: x, items: [{ field: "city", op: "is", value: "Leeds" }] } }], exclude: [] } }, { p_audience: rules("city", x) }, { p_audience: { include: [{ audience: x }], exclude: [] } }]) expect(await s.refused("wes", "mkt_count", { p_brand: b, ...sql }), x).toMatch(/^CRM_INVALID /);
      expect(await s.refused("ann", "mkt_report_people", { p_id: await one("select max(id) from mkt_campaigns where workspace_id = $1::uuid and status = 'sending'", s.ws), p_what: x, p_after: null, p_limit: 10 })).toBe("CRM_INVALID That can’t be shown.");
      expect(await s.refused("ann", "mkt_contacts_page", { p_ask: { show: x } })).toBe("CRM_INVALID That can’t be shown."); expect(await s.refused("ann", "mkt_export_contacts", { p_what: x, p_after: null })).toBe("CRM_INVALID That can’t be downloaded.");
      await s.say("wes", "mkt_delete_field", { p_key: x }); await s.say("wes", "mkt_save_audience", { p_id: list, p_name: x === "\u0001" ? "x" : x, p_kind: "list", p_rules: null });
    }
    expect((await s.say("wes", "mkt_contacts_page", { p_ask: {} })).total).toBe(2);
  });

  // ---------- a no ----------
  interface Them { id: number; email: string }
  const each = async (them: Them[], fn: string, args: (p: Them) => object) => { for (const p of them) await svc(fn, args(p)); };
  const NO: Record<string, (s: Studio, them: Them[], had: number) => Promise<unknown>> = {
    "a file of people who said no": (s, them) => s.file(them.map(({ email }) => ({ email })), { means: "said_no", basis: null }),
    "a row that says so, in any file": (s, them) => s.file(them.flatMap(({ email }) => [{ email, no: true }, { email: email.toUpperCase() }])),      // (twice in it, and only the first says so)
    "another system": (s, them) => s.door(them.map(({ email }) => ({ email, no: true }))),
    "somebody here, for one brand": (s, them) => s.say("wes", "mkt_say_no", { p_emails: them.map((p) => p.email), p_brand: s.brands[0].id }),
    "somebody here, for everything": (s, them) => s.say("wes", "mkt_say_no", { p_emails: them.map((p) => p.email.toUpperCase()), p_brand: null }),
    "their mail app's own button": (_s, them, had) => each(them, "mkt_svc_unsubscribe", (p) => ({ p_campaign: had, p_contact: p.id, p_scope: "one_click" })),
    "the page": (_s, them, had) => each(them, "mkt_svc_unsubscribe", (p) => ({ p_campaign: had, p_contact: p.id, p_scope: "brand" })),
    "the page, for everything": (_s, them, had) => each(them, "mkt_svc_unsubscribe", (p) => ({ p_campaign: had, p_contact: p.id, p_scope: "all" })),
    "their own link to it, that came in no email": (_s, them) => each(them, "mkt_svc_unsubscribe", (p) => ({ p_campaign: 0, p_contact: p.id, p_scope: "brand" })),
    "a spam report": (_s, them, had) => each(them, "mkt_svc_event", (p) => ({ p_campaign: had, p_contact: p.id, p_kind: "complaint", p_detail: "" })),
    "the CRM's own list": (s, them) => svc("crm_svc_add_opt_outs", { p_ws: s.ws, p_emails: them.map((p) => p.email), p_actor: null, p_depth: 0 }),
    "a file of people never to write to": (s, them) => s.file(them.map(({ email }) => ({ email })), { means: "never", basis: null, brandId: null }),
  };
  const yes = (email: string, x: object = {}) => ({ email, first: "Ada", at: at(0), ...x }), moved = (email: string) => `new.${email}`, forget = async (s: Studio, email: string) => s.say("ann", "mkt_forget", { p_contact: await s.idOf(email) });
  /** Every door there is, and the address they have once they're through it. */
  const BACK: Record<string, (s: Studio, email: string) => Promise<unknown>> = {
    "nothing at all": async () => null,
    "a newer file": (s, e) => s.file([yes(e)]),
    "the same file three times": async (s, e) => { for (let i = 0; i < 3; i++) await s.file([yes(e)], { dated: null }); },
    "another system": (s, e) => s.door([yes(e)]),
    "by hand": async (s, e) => s.say("wes", "mkt_import", { p_source: await s.say("wes", "mkt_new_source", { p: { kind: "hand", means: "people", brandId: s.brands[0].id, name: "By hand", basis: "consent", told: "Asked at the desk." } }), p_from: 0, p_rows: [yes(e)] }),
    "a list": async (s, e) => { const list = await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "VIP", p_kind: "list", p_rules: null }); await s.say("wes", "mkt_audience_change", { p_id: list, p_add: null, p_add_emails: [e], p_remove: null }); await s.file([yes(e)], { audienceId: list }); },
    "a new address, in a file": (s, e) => s.file([yes(moved(e), { was: e })]),
    "a new address we had already": async (s, e) => { await s.file([yes(moved(e))]); await s.file([yes(moved(e), { was: e })]); },
    "a new address, from another system": (s, e) => s.door([yes(moved(e), { was: e })]),
    "a new address, and back to the old one": async (s, e) => { await s.file([yes(moved(e), { was: e })]); await s.file([yes(e, { was: moved(e) })]); },
    "a new address twice over": async (s, e) => { await s.file([yes(moved(e), { was: e })]); await s.door([yes(moved(moved(e)), { was: moved(e) })]); },
    "forgotten, and a file after that": async (s, e) => { await forget(s, e); await s.file([yes(e)]); await s.door([yes(e)]); },
    "forgotten, added to the CRM again, and a file after that": async (s, e) => { await forget(s, e); await rows("select crm_unforget($1::uuid, array[$2])", s.ws, e); await s.file([yes(e)]); },
    "forgotten, and a file with a newer address, and then without the old one": async (s, e) => { await forget(s, e); await s.file([yes(moved(e), { was: e })]); await s.file([yes(moved(e))]); },
    "a new address, and forgotten there": async (s, e) => { await s.file([yes(moved(e), { was: e })]); await forget(s, moved(e)); for (const x of [e, moved(e)]) { await rows("select crm_unforget($1::uuid, array[$2])", s.ws, x); await s.file([yes(x)]); } },
    "off the CRM's list, and a file after that": async (s, e) => { await rows("delete from crm_unsubscribes where workspace_id = $1::uuid and email = $2", s.ws, e); await s.file([yes(e)]); },      // (what crm_remove_opt_out does, where it may)
  };
  /** Said to everybody who writes from here, even when each brand is a company of its own. */
  const TO_ALL = ["somebody here, for everything", "the page, for everything", "their own link to it, that came in no email", "a spam report", "the CRM's own list", "a file of people never to write to"];
  describe("somebody who has said no", () => {
    it.each(Object.keys(NO).flatMap((how) => [[how, "one company", true], [how, "separate companies", false]] as [string, string, boolean][]))("by %s (%s): nothing here brings them back", async (how, _c, oneCompany) => {
      const s = await studio({ brands: 2, oneCompany }), next = await studio(), doors = Object.keys(BACK), mail = (i: number) => `p${i}@acme.example`, them: Them[] = [], all_ = TO_ALL.includes(how);
      const everybody = [...doors.map((_, i) => ({ email: mail(i) })), { email: "yes@acme.example" }, { email: "mover@acme.example" }], still = ["mover.new@acme.example", "yes@acme.example"], here = async () => (await rows("select email from mkt_contacts where workspace_id = $1::uuid", s.ws)).map((r) => yes(r.email));
      await s.file(everybody); await s.file(everybody, { brandId: s.brands[1].id }); await next.file(everybody);
      const had = await s.send(), got = async (brand: number, to: object = EVERYONE) => (await s.send(to, s.brands[brand].id)).got.map((e) => doors[Number(/^p(\d+)@/.exec(e)?.[1])] ?? e); expect(had.got).toHaveLength(everybody.length);
      for (let i = 0; i < doors.length; i++) them.push({ id: await s.idOf(mail(i)), email: mail(i) });
      await NO[how](s, them, had.id); await s.file([yes("mover.new@acme.example", { was: "mover@acme.example" })]);
      for (let i = 0; i < doors.length; i++) await BACK[doors[i]](s, mail(i));
      await s.say("wes", "mkt_audience_change", { p_id: await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "Everybody", p_kind: "list", p_rules: null }), p_add: (await rows("select id from mkt_contacts where workspace_id = $1::uuid", s.ws)).map((r) => r.id), p_add_emails: null, p_remove: null });
      // the brand they said it to, to everybody and to everybody on a list
      expect((await s.say("wes", "mkt_count", { p_brand: s.brands[0].id, p_audience: EVERYONE })).get).toBe(2); expect(await got(0)).toEqual(still);
      expect(await got(0, { include: (await rows("select id from mkt_audiences where workspace_id = $1::uuid", s.ws)).map((r) => ({ audience: r.id })), exclude: [] })).toEqual(still);
      // another that they'd agreed to as well, and one that wasn't there yet: for one company it's no to those too
      await s.file(await here(), { brandId: s.brands[1].id }); await s.addBrand(); await s.file(await here(), { brandId: s.brands[2].id });
      const other = [await got(1), await got(2)]; if (oneCompany) expect(other).toEqual([still, still]); else { expect([other[0].length > 2, other[0].includes(doors[0])]).toEqual([!all_, !all_]); expect(other[1].includes(doors[0])).toBe(!all_ || how === "their own link to it, that came in no email"); }      // (every company there was)
      // the wrong files, all of them taken back and brought in again
      for (const { id } of await rows("select id from mkt_sources where workspace_id = $1::uuid and kind <> 'door' and off_at is null", s.ws)) await s.say("ann", "mkt_undo_source", { p_source: id });
      expect(await got(0)).toEqual([]); await s.file([...everybody, ...everybody.map(({ email }) => ({ email: moved(email) }))].map(({ email }) => yes(email))); await s.file(await here(), { brandId: s.brands[1].id });
      const known = doors.flatMap((d, i) => (/newe?r? address/.test(d) ? [d, moved(mail(i))] : [d])); expect(known.length).toBeGreaterThan(doors.length + 5); expect((await got(0)).filter((e) => known.includes(e))).toEqual([]);
      // they can, themselves, and that's to the brand they say it to. (Whoever's company said "never" can't.) An admin who then takes them off the CRM's list says yes to nothing for them
      const back = how === "a file of people never to write to" ? [] : [doors[0]]; await svc("mkt_svc_back", { p_campaign: had.id, p_contact: them[0].id, p_brand: null, p_now: at(5) });
      for (let i = 0; i < 2; i++) { expect((await got(0)).filter((e) => e === doors[0])).toEqual(back); expect((await got(1)).includes(doors[0])).toBe(!oneCompany && !all_); await rows("delete from crm_unsubscribes where workspace_id = $1::uuid and email = $2", s.ws, mail(0)); }
      // and next door, where the same people said nothing, nothing has changed
      expect((await next.send()).got).toHaveLength(everybody.length);
    }, 60_000);

    it.each([["one company", true], ["separate companies", false]] as [string, boolean][])("a no for an address nobody here has yet counts when they come (%s)", async (_c, oneCompany) => {
      const s = await studio({ oneCompany }), ways = Object.keys(NO).filter((how) => !/page|link|button|spam/.test(how)), mail = (i: number) => `early${i}@acme.example`; expect(ways).toHaveLength(7);
      for (let i = 0; i < ways.length; i++) await NO[ways[i]](s, [{ id: 0, email: mail(i) }], 0);
      await s.file([...ways.map((_, i) => yes(mail(i))), yes("yes@acme.example")]); await s.door(ways.map((_, i) => yes(mail(i)))); expect((await s.send()).got).toEqual(["yes@acme.example"]);
    });
    it("their address changed before anybody here had heard of the old one: a no that comes later in that one's name is theirs, and a file that still has it brings nobody back", async () => {
      const s = await studio({ brands: 2 }), ways = Object.keys(NO).filter((how) => !/page|link|button|spam/.test(how)), mail = (i: number) => `then${i}@acme.example`;
      await s.door(ways.map((_, i) => yes(moved(mail(i)), { was: mail(i) }))); await s.door([yes("late@acme.example", { was: "early@acme.example" }), yes("later@acme.example", { was: "late@acme.example" })]); for (let i = 0; i < ways.length; i++) await NO[ways[i]](s, [{ id: 0, email: mail(i) }], 0);
      for (const b of s.brands) await s.file([...ways.map((_, i) => yes(mail(i))), yes("early@acme.example"), yes("yes@acme.example")], { brandId: b.id }); expect([(await s.send()).got, (await s.send(EVERYONE, s.brands[1].id)).got]).toEqual([["later@acme.example", "yes@acme.example"], ["yes@acme.example"]]);
      // (an address somebody asked us to forget isn't written down again)
      await s.say("ann", "mkt_forget", { p_contact: await s.idOf("yes@acme.example") }); await s.door([yes("later@acme.example", { was: "yes@acme.example" })]); expect(await rows("select 1 from mkt_contacts where workspace_id = $1::uuid and email = 'yes@acme.example'", s.ws)).toEqual([]);
    });
    it("“never” stays when a bounce is put right, and when they've another address that only said it was spam", async () => {
      const s = await studio(), mail = ["bounced@acme.example", "new@acme.example", "old@acme.example", "yes@acme.example"]; await s.file(mail.map((e) => yes(e))); const had = await s.send(), [a, b] = [await s.idOf(mail[0]), await s.idOf(mail[1])];
      await svc("mkt_svc_event", { p_campaign: had.id, p_contact: a, p_kind: "dead", p_detail: "" }); await svc("mkt_svc_event", { p_campaign: had.id, p_contact: b, p_kind: "complaint", p_detail: "" });
      await s.file([{ email: mail[0] }, { email: mail[2] }], { means: "never", basis: null, brandId: null }); await s.file([yes(mail[1], { was: mail[2] })]);
      await rows("delete from crm_unsubscribes where workspace_id = $1::uuid", s.ws); for (const p of [a, b]) await svc("mkt_svc_back", { p_campaign: had.id, p_contact: p, p_brand: null, p_now: at(5) });
      expect((await s.send()).got).toEqual(["yes@acme.example"]);
    });
    it("whoever goes on the CRM's list has said no here at every address they've had, and again after a yes of their own", async () => {
      const s = await studio({ brands: 2 }), crm = (...e: string[]) => s.say("ann", "crm_add_opt_outs", { p_emails: e }), here = async (e: string) => (await rows("select k.status, k.how from mkt_contacts c join mkt_consents k on k.contact_id = c.id where c.workspace_id = $1::uuid and c.email = $2 order by k.brand_id", s.ws, e)).map((k) => `${k.status} ${k.how}`);
      await s.file(["old", "both", "back", "yes"].map((n) => yes(`${n}@acme.example`))); await s.file([yes("new@acme.example", { was: "old@acme.example" }), yes("newer@acme.example", { was: "both@acme.example" })]);
      const back = await s.idOf("back@acme.example"), again = (min: number) => svc("mkt_svc_back", { p_campaign: 0, p_contact: back, p_brand: s.brands[0].id, p_now: new Date(Date.now() + min * 60_000).toISOString() });   // (from now, not from when this file began: it can take longer than a minute)
      await crm("back@acme.example"); await again(-1); expect((await s.send()).got).toEqual(["back@acme.example", "new@acme.example", "newer@acme.example", "yes@acme.example"].slice(1)); await again(1); expect((await s.send()).got).toEqual(["back@acme.example", "new@acme.example", "newer@acme.example", "yes@acme.example"]);
      // at the address they had before; by an answer to one of the CRM's own emails; and somebody who was on the list already
      await crm("old@acme.example"); await svc("crm_svc_add_opt_outs", { p_ws: s.ws, p_emails: ["both@acme.example"], p_actor: null, p_depth: 0 }); await rows("update mkt_consents set at = now() - interval '1 second' where contact_id = $1 and how = 'page'", back); await rows("update crm_unsubscribes set at = now() - interval '1 minute' where workspace_id = $1::uuid and email = 'back@acme.example'", s.ws); await crm("back@acme.example");
      expect((await s.send()).got).toEqual(["yes@acme.example"]); expect(await here("new@acme.example")).toEqual(["unsubscribed hand", "unsubscribed hand"]); expect((await rows("select by, what, brand_id from mkt_log where contact_id = $1 order by brand_id", back)).filter((l) => l.what === "said no").map((l) => [l.by, l.brand_id])).toEqual(s.brands.map((b) => [s.as("ann"), b.id]));
      // it stays a no when an admin takes them off that list, and only they can come back
      await s.say("ann", "crm_remove_opt_out", { p_email: "back@acme.example" }); expect((await s.send()).got).toEqual(["yes@acme.example"]); await again(1); expect((await s.send()).got).toEqual(["back@acme.example", "yes@acme.example"]);
      // (an address that failed is nobody's no)
      await rows("insert into crm_unsubscribes (workspace_id, email, reason) values ($1::uuid, 'back@acme.example', 'bounce')", s.ws); expect(await here("back@acme.example")).toEqual(["subscribed page", "unsubscribed hand"]);
    });
    it("two people here turn out to be one, in the same piece of a file: a no from either is theirs", async () => {
      const s = await studio(), one = (to: string, ...from: string[]) => from.map((n) => yes(`${to}@acme.example`, { was: `${n}@acme.example` })); await s.file(["a1", "a2", "b1", "b2", "c1", "c2", "yes"].map((n) => yes(`${n}@acme.example`)));
      await s.say("wes", "mkt_say_no", { p_emails: ["a1@acme.example"], p_brand: s.brands[0].id }); await s.say("ann", "crm_add_opt_outs", { p_emails: ["b1@acme.example", "b2@acme.example"] }); await rows("update crm_unsubscribes set reason = 'link', at = at - interval '1 day' where workspace_id = $1::uuid and email = 'b1@acme.example'", s.ws);
      await forget(s, "c1@acme.example"); expect((await s.file([...one("a", "a1", "a2"), ...one("b", "b1", "b2"), ...one("c", "c1", "c2")])).got).toMatchObject({ added: 2, forgotten: 1, notAnAddressOrTwice: 3 });
      expect([(await s.send()).got, await rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid order by email collate \"C\"", s.ws)]).toEqual([["c2@acme.example", "yes@acme.example"], [["b1", "link"], ["b2", "hand"], ["b", "link"]].map(([n, reason]) => ({ email: `${n}@acme.example`, reason }))]);
    });
    it("a yes of theirs counts when it came after the last of their noes, whichever address that was at: on the CRM's list at one before it, and at another after it", async () => {
      const s = await studio(), listed = (n: string, reason: string, min: number) => rows("insert into crm_unsubscribes (workspace_id, email, reason, at) values ($1::uuid, $2, $3, $4::timestamptz)", s.ws, `${n}@acme.example`, reason, at(min));
      for (const [n, last] of [["ada", 3], ["bo", 1.5]] as const) for (const how of ["door", "file"] as const) {
        const now = `${n}.${how}`, was = [`${now}.a`, `${now}.b`]; await s.file([now, ...was].map((x) => yes(`${x}@acme.example`))); const id = await s.idOf(`${now}@acme.example`);
        await listed(was[0], "link", 1); await svc("mkt_svc_unsubscribe", { p_campaign: 0, p_contact: id, p_scope: "brand", p_now: at(0) }); await svc("mkt_svc_back", { p_campaign: 0, p_contact: id, p_brand: s.brands[0].id, p_now: at(2) }); await listed(was[1], "hand", last);
        await s[how](was.map((x) => yes(`${now}@acme.example`, { was: `${x}@acme.example` })));
      }
      expect((await s.send()).got).toEqual(["bo.door@acme.example", "bo.file@acme.example"]);
    });
    it("on the CRM's list at the address they had before: a file that says yes for their newer one comes too late", async () => {
      const s = await studio(); await s.file([yes("old@acme.example"), yes("yes@acme.example")]); await s.file([{ email: "new@acme.example", was: "old@acme.example" }], { basis: null });
      await s.say("ann", "crm_add_opt_outs", { p_emails: ["old@acme.example"] }); await s.file([yes("new@acme.example")]); expect((await s.send()).got).toEqual(["yes@acme.example"]);
      // changed twice, all in one file; and when it's the newer one that's on the list, and another system knows of a third
      const now = (to: string, from: string) => yes(`${to}@acme.example`, { was: `${from}@acme.example` }); await s.file(["a1", "b1", "b2"].map((n) => yes(`${n}@acme.example`))); await s.say("ann", "crm_add_opt_outs", { p_emails: ["a1@acme.example", "b2@acme.example"] });
      await s.file([now("a2", "a1"), now("a3", "a2"), now("b2", "b1")]); await s.file([now("b3", "b1")]); expect((await s.send()).got).toEqual(["yes@acme.example"]);
    });
    it("one company: whoever unsubscribed from all of it and came back to one brand isn't on the next brand that's made", async () => {
      const s = await studio({ brands: 2 }), both = [yes("ada@acme.example"), yes("bo@acme.example")]; await s.file(both); const had = await s.send(), ada = await s.idOf("ada@acme.example");
      await svc("mkt_svc_unsubscribe", { p_campaign: had.id, p_contact: ada, p_scope: "one_click", p_now: at(4) }); await svc("mkt_svc_back", { p_campaign: had.id, p_contact: ada, p_brand: null, p_now: at(5) });
      await s.addBrand(); await s.file(both, { brandId: s.brands[2].id }); expect([(await s.send()).got, (await s.send(EVERYONE, s.brands[2].id)).got]).toEqual([["ada@acme.example", "bo@acme.example"], ["bo@acme.example"]]);
    });
    it("a no to everything never tells somebody which other companies there are", async () => {
      const s = await studio({ brands: 3, oneCompany: false }), mail = ["hand", "crm", "spam", "page"].map((n) => `${n}@acme.example`); await s.file(mail.map((e) => yes(e))); await s.file(mail.map((e) => yes(e)), { brandId: s.brands[1].id }); const had = await s.send();
      await s.say("wes", "mkt_say_no", { p_emails: [mail[0]], p_brand: null }); await s.say("ann", "crm_add_opt_outs", { p_emails: [mail[1]] }); for (const e of mail.slice(0, 2)) await s.say("ann", "crm_remove_opt_out", { p_email: e });
      await svc("mkt_svc_event", { p_campaign: had.id, p_contact: await s.idOf(mail[2]), p_kind: "complaint", p_detail: "" }); await svc("mkt_svc_unsubscribe", { p_campaign: had.id, p_contact: await s.idOf(mail[3]), p_scope: "all", p_now: at(4) });
      for (const e of mail) expect([e, (await svc("mkt_svc_who", { p_campaign: had.id, p_contact: await s.idOf(e) })).brands.map((b: Any) => [b.id, b.on])]).toEqual([e, s.brands.slice(0, 2).map((b) => [b.id, false])]);
      expect([(await s.send()).got, (await s.send(EVERYONE, s.brands[1].id)).got]).toEqual([[], []]);
      // and what's written down says which email it was about
      expect((await rows("select distinct c.email, l.campaign_id from mkt_log l join mkt_contacts c on c.id = l.contact_id where l.workspace_id = $1::uuid and l.what = 'said no' and l.campaign_id is not null order by 1", s.ws))).toEqual([mail[3], mail[2]].map((email) => ({ email, campaign_id: had.id })));
    });
    it("several unsubscribed from everything at once: with separate companies, each from those they know, and nobody learns of another", async () => {
      const s = await studio({ brands: 2, oneCompany: false }), [one, two] = s.brands.map((b) => b.id), file = { kind: "file", means: "said_no", basis: null, brandId: one };
      await s.file([{ email: "ada@acme.example" }, { email: "bo@acme.example" }]); await s.file([{ email: "bo@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }], { brandId: two });
      await s.say("wes", "mkt_say_no", { p_emails: ["ada@acme.example", "bo.new@acme.example", "cy@acme.example"], p_brand: null });
      const knows = async (who: string) => (await svc("mkt_svc_who", { p_campaign: 0, p_contact: await s.idOf(`${who}@acme.example`) })).brands.map((b: Any) => [b.id, b.on]);
      expect([await knows("ada"), await knows("bo"), await knows("bo.new"), await knows("cy")]).toEqual([[[one, false]], [[one, false], [two, false]], [[one, false], [two, false]], []]); await s.file([{ email: "dee@acme.example" }], file); expect(await knows("dee")).toEqual([[one, false]]);
    });
    it("on the CRM's list, and their address changed twice in one file, whichever way round it's written: still on it at the newest", async () => {
      const s = await studio({ brands: 2 }), listed = async () => (await rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid order by 1", s.ws)).map((r) => `${r.email.split("@")[0]} ${r.reason}`);
      for (const [n, turn] of [["flo", 1], ["gil", -1]] as [string, number][]) {
        await s.say("ann", "crm_add_opt_outs", { p_emails: [`${n}@acme.example`] }); const file = [{ email: `${n}.b@acme.example`, was: `${n}@acme.example` }, { email: `${n}.c@acme.example`, was: `${n}.b@acme.example` }]; await s.file(turn > 0 ? file : file.reverse()); await s.file([{ email: `${n}.c@acme.example` }], { brandId: s.brands[1].id });
        for (const b of s.brands) expect((await s.say("wes", "mkt_count", { p_brand: b.id, p_audience: EVERYONE })).get, `${n} ${b.id}`).toBe(0);
        expect(await listed()).toContain(`${n}.c hand`);
      }
    });
    it("a no to everything reaches the CRM's list for an address a campaign can't go to, too", async () => {
      const s = await studio(); expect([await s.say("wes", "mkt_say_no", { p_emails: ["José@acme.example", "nope"], p_brand: s.brands[0].id }), await s.say("wes", "mkt_say_no", { p_emails: ["José@acme.example", "nope"], p_brand: null })]).toEqual([0, 1]);
      expect([await rows("select email, reason, by from crm_unsubscribes where workspace_id = $1::uuid", s.ws), await rows("select 1 from mkt_contacts where workspace_id = $1::uuid", s.ws)]).toEqual([[{ email: "josé@acme.example", reason: "hand", by: s.as("wes") }], []]);
    });
    it("a no given at the very moment it goes: whoever hasn't been taken yet never gets it", async () => {
      const s = await studio(); await s.file(Array.from({ length: 120 }, (_, i) => ({ email: `p${i}@acme.example` })));
      const c = await s.draft(); await s.schedule(c); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(2) }); const first = await work(3, { batches: 1 });
      await s.say("wes", "mkt_say_no", { p_emails: Array.from({ length: 120 }, (_, i) => `p${i}@acme.example`), p_brand: s.brands[0].id });
      expect([first.length, (await work(4)).length, (await s.say("wes", "mkt_report", { p_id: c.id })).out]).toEqual([50, 0, { unsubscribed: 70 }]);
    });
  });

  it("a file that got stuck can be taken back by whoever began it; one that's all in, or somebody else's, only by an admin", async () => {
    const s = await studio(), begin = (who: string) => s.say(who, "mkt_new_source", { p: { kind: "file", means: "people", brandId: s.brands[0].id, name: "Half.csv", basis: "consent", told: "", dated: null, rowsTotal: 2 } }), put = (who: string, id: number, from: number, e: string) => s.say(who, "mkt_import", { p_source: id, p_from: from, p_rows: [{ email: e }] });
    const [mine, theirs, whole_] = [await begin("wes"), await begin("sue"), await begin("wes")]; for (const [who, id] of [["wes", mine], ["sue", theirs], ["wes", whole_]] as [string, number][]) await put(who, id, 0, `${who}${id}@acme.example`); await put("wes", whole_, 1, "all@acme.example");
    expect([await s.refused("wes", "mkt_undo_source", { p_source: theirs }), await s.refused("wes", "mkt_undo_source", { p_source: whole_ })]).toEqual(Array(2).fill("CRM_FORBIDDEN Only an owner or admin can do that."));
    expect([await s.say("wes", "mkt_undo_source", { p_source: mine }), await s.say("ann", "mkt_undo_source", { p_source: theirs }), (await s.send()).got]).toEqual([1, 1, ["all@acme.example", `wes${whole_}@acme.example`]]); expect(await s.refused("wes", "mkt_undo_source", { p_source: mine })).toBe("CRM_NOT_FOUND That import isn’t here any more.");
  });
  it("saving a draft moves its time on, even when nothing in it is new", async () => {
    const s = await studio(), c = await s.draft(), now = () => s.say("wes", "mkt_campaign", { p_id: c.id }), one = await now(), same = await s.say("wes", "mkt_save_campaign", { p_id: c.id, p: { subject: one.subject }, p_based_on: one.updatedAt }), two = await now();
    expect([Date.parse(same.updatedAt) >= Date.parse(one.updatedAt), same.updatedAt === one.updatedAt, two.updatedAt]).toEqual([true, false, same.updatedAt]); expect({ ...two, updatedAt: one.updatedAt }).toEqual(one);         // (that's how the page finds out whether what it asked for, and never heard about, was done)
  });

  // ---------- exactly what comes back ----------
  it("every answer is what types.ts says, to the key, with something in it and with nothing", async () => {
    nulls.clear();
    const s = await studio({ brands: 1, floor: 100 }), b = s.brands[0].id, wes = (fn: string, args: object = {}) => s.say("wes", fn, args), [boss] = Object.values((await team(pg, { tess: "owner" })).people); await rows("update profiles set is_admin = true where id = $1::uuid", boss);
    const page = async (min = 0) => { fits(await wes("mkt_setup"), "CampaignSetup"); fits((await client(pg, boss).rpc("mkt_admin_state")).data, "AdminState"); fits(await wes("mkt_campaigns_page", { p_before: null, p_kind: "once" }), "CampaignRow", true); return min; };
    await page();
    await s.say("ann", "mkt_save_brand", { p_id: b, p: { logoUrl: "https://northwind.example/logo.png", theme: { accent: "#112233", corner: 0 }, company: "Northwind Ltd", companyNo: "0123", registeredOffice: "1 High Street", postalAddress: "1 High Street", privacyUrl: "northwind.example/privacy", replyTo: "ada@northwind.example" } });
    const empty = await s.say("ann", "mkt_save_brand", { p_id: null, p: { name: "New" } }); await s.say("ann", "mkt_save_brand", { p_id: empty, p: { archived: true } });
    await rows("insert into mkt_domains (workspace_id, domain, records, checked_at) values ($1::uuid, $2, '[{\"type\": \"MX\", \"name\": \"bounce\", \"value\": \"feedback.example\", \"priority\": 10, \"what\": \"bounces\", \"state\": \"wrong\", \"found\": \"mx.example\", \"optional\": true}]', now())", s.ws, `more${made}.northwind.example`);
    for (const [k, l, t] of [["city", "City", "text"], ["visits", "Visits", "number"], ["joined", "Joined", "date"], ["member", "Member", "checkbox"]]) await wes("mkt_save_field", { p_key: k, p_label: l, p_type: t });
    const list = await wes("mkt_save_audience", { p_id: null, p_name: "VIP", p_kind: "list", p_rules: null }); await wes("mkt_save_audience", { p_id: null, p_name: "Leeds", p_kind: "rules", p_rules: { join: "or", items: [{ field: "city", op: "is", value: "Leeds" }, { field: "city", op: "empty" }] } });
    const people = ["ada", "bo", "cy", "di", "ed", "flo", "gil"], mail = (n: string) => `${n}@acme.example`;
    const src = await s.file([{ email: mail("ada"), first: "Ada", last: "Marsh", attrs: { city: "Leeds", visits: 3, joined: "2026-01-02", member: true }, at: "2026-01-02" }, ...people.slice(1).map((n) => ({ email: mail(n) })), { email: "nope" }], { audienceId: list });
    fits(src.got, "ImportCounts"); fits(await s.say("ann", "mkt_import", { p_source: await s.say("ann", "mkt_new_source", { p: { kind: "file", means: "never", brandId: null, name: "Never.csv", basis: null, told: "", dated: null, rowsTotal: 5 } }), p_from: 3, p_rows: [] }), "ImportAnswer");
    const id = Object.fromEntries(await Promise.all(people.map(async (n) => [n, await s.idOf(mail(n))]))) as Record<string, number>;
    await wes("mkt_import", { p_source: await wes("mkt_new_source", { p: { kind: "hand", means: "people", brandId: b, name: "By hand", basis: null, told: "" } }), p_from: 0, p_rows: [{ email: "new@acme.example" }] });
    const door = await s.say("ann", "mkt_new_door", { p_brand: b, p_name: "Bookings", p_basis: "company", p_told: "" }); expect(Object.keys(door).sort()).toEqual(["id", "secret"]); expect(door.secret).toMatch(/^kmk_[0-9a-f]{40}$/); await s.say("ann", "mkt_door_off", { p_source: door.id });
    expect(await wes("mkt_audience_change", { p_id: list, p_add: [], p_add_emails: ["Who@acme.example"], p_remove: [id.bo] })).toEqual({ added: 0, removed: 1, unknown: ["Who@acme.example"] });
    // drafts: with nothing in it, with a design, and with HTML
    const bare = await wes("mkt_save_campaign", { p_id: null, p: { name: "Nothing yet" }, p_based_on: null }); expect(Object.keys(bare).sort()).toEqual(["id", "updatedAt"]); fits(await wes("mkt_campaign", { p_id: bare.id }), "Campaign"); fits(await wes("mkt_report", { p_id: bare.id }), "Report");
    const design = { v: 1, blocks: [{ id: "a", type: "heading", text: "Hello", size: "l" }, { id: "b", type: "columns", split: "half", left: [{ id: "c", type: "text", html: "<p>Hi</p>" }], right: [] }] };
    const c = await s.draft({ design, most: 1000, preview: "Come in", audience: { include: [{ everyone: true }, { rules: { join: "and", items: [{ field: "visits", op: "gte", value: "1" }] }, name: "Regulars" }], exclude: [{ audience: await wes("mkt_save_audience", { p_id: null, p_name: "Not them", p_kind: "list", p_rules: null }) }] } }); fits(await wes("mkt_campaign", { p_id: c.id }), "Campaign");
    // sent: opened, clicked, back again, and a no
    await rows("update mkt_sources set rows_total = greatest(rows_done, 1), rows_done = greatest(rows_done, 1) where workspace_id = $1::uuid and kind = 'file'", s.ws); await rows("update mkt_worker set ticked_at = null, last_event_at = null");
    await page(); await s.schedule(c); await page(); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(2) }); await work(3); const did = { p_campaign: c.id, p_now: at(9) };
    await svc("mkt_svc_opened", { ...did, p_contact: id.ada }); await svc("mkt_svc_clicked", { ...did, p_contact: id.ada, p_n: 1, p_count: true }); await svc("mkt_svc_event", { ...did, p_contact: id.bo, p_kind: "dead", p_detail: "550 no bo@acme.example here" }); await svc("mkt_svc_event", { ...did, p_contact: id.cy, p_kind: "complaint", p_detail: "" });
    await svc("mkt_svc_unsubscribe", { ...did, p_contact: id.di, p_scope: "all" }); await svc("mkt_svc_unsubscribe", { ...did, p_contact: id.ed, p_scope: "one_click" }); await rows("update mkt_links set off_at = now() where campaign_id = $1 and n = 2", c.id); await svc("mkt_svc_tick", { p_now: at(10) });
    const count = fits(await wes("mkt_count", { p_brand: b, p_audience: EVERYONE }), "CountAnswer"); expect(count).toEqual({ get: 3, out: { bounced: 1, complained: 1, unsubscribed: 2, never_agreed: 1 }, leftThisMonth: 600_000 - (NOW_MONTH() === NOW_MONTH(3) ? 7 : 0), leftToday: expect.any(Number) });
    const report = fits(await wes("mkt_report", { p_id: c.id }), "Report"); expect(report.totals).toMatchObject({ people: 7, sent: 7, opened: 1, clicked: 1, dead: 1, complained: 1, unsubscribed: 2 }); expect(report.links.map((l: Any) => [l.people, l.clicks, l.offAt === null])).toEqual([[1, 1, true], [0, 0, false]]);
    for (const what of ["sent", "opened", "not_opened", "clicked", "not_clicked", "bounced", "unsubscribed", "complained", "failed", "unsure", "skipped"]) fits(await wes("mkt_report_people", { p_id: c.id, p_what: what, p_after: null, p_limit: 100 }), "ReportPerson", true);
    expect(await wes("mkt_report_people", { p_id: c.id, p_what: "bounced", p_after: null, p_limit: 100 })).toEqual([{ contactId: id.bo, email: mail("bo"), firstName: "", lastName: "", at: expect.any(String), detail: "550 no … here" }]);
    const all_ = fits(await wes("mkt_contacts_page", { p_ask: {} }), "ContactsPage"); fits(await wes("mkt_contacts_page", { p_ask: { after: all_.rows[3].id } }), "ContactsPage"); fits(await s.say("sue", "mkt_export_contacts", { p_what: "all", p_after: null }), "ContactRow", true);
    for (const p of all_.rows) fits(await wes("mkt_contact", { p_id: p.id }), "ContactDetail");
    // one that stops by itself, with today's limit used up; and nobody's sent to for a while
    await s.file(Array.from({ length: 150 }, (_, i) => ({ email: `p${i}@acme.example` }))); await rows("update mkt_worker set wait_until = now() + interval '1 hour', wait_why = 'Amazon asked us to slow down.', last_event_at = now()");
    const two = await s.draft({ html: "<p>Hi</p>" }); await s.schedule(two); await svc("mkt_svc_prepare", { p_campaign: two.id, p_now: at(2) }); await page(); await rows("update mkt_worker set wait_until = null"); await work(4);
    expect(fits(await wes("mkt_campaign", { p_id: two.id }), "Campaign").waitUntil).toEqual(expect.any(String)); await rows("update mkt_campaigns set status = 'paused', paused_why = 'BOUNCES' where id = $1", two.id); await page(); fits(await wes("mkt_campaign", { p_id: two.id }), "Campaign"); fits(await wes("mkt_contact", { p_id: await one("select max(contact_id) from mkt_sends where campaign_id = $1 and status = 'queued'", two.id) }), "ContactDetail");
    // stopped for good. (The report says how many were still to come, which types.ts hasn't got a word for)
    await s.say("ann", "mkt_stop", { p_id: two.id, p_do: "cancel" }); const { cancelled, ...out } = (await wes("mkt_report", { p_id: two.id })).out; expect(cancelled).toBeGreaterThan(20); fits({ ...(await wes("mkt_report", { p_id: two.id })), out }, "Report"); fits(await wes("mkt_report_people", { p_id: two.id, p_what: "skipped", p_after: null, p_limit: 100 }), "ReportPerson", true);
    await wes("mkt_save_contact", { p_id: id.gil, p: { lastName: "Gray" } }); await s.file([{ email: mail("gil") }], { means: "said_no", basis: null }); fits(await wes("mkt_contact", { p_id: id.gil }), "ContactDetail");
    await wes("mkt_import", { p_source: await wes("mkt_new_source", { p: { kind: "hand", means: "people", brandId: b, name: "By hand", basis: "consent", told: "" } }), p_from: 0, p_rows: [{ email: "ada.new@acme.example", was: mail("ada") }] }); fits(await wes("mkt_contact", { p_id: id.ada }), "ContactDetail");
    await s.say("ann", "mkt_forget", { p_contact: id.flo }); fits(await wes("mkt_report_people", { p_id: c.id, p_what: "sent", p_after: null, p_limit: 100 }), "ReportPerson", true); await rows("update mkt_domains set workspace_id = null where domain = $1", `more${made}.northwind.example`);
    // whoever wrote it all has deleted their account: it stays, and it's nobody's
    await rows("delete from auth.users where id = $1::uuid", s.as("wes")); fits(await s.say("ann", "mkt_setup"), "CampaignSetup"); for (const x of [c.id, two.id]) fits(await s.say("ann", "mkt_campaign", { p_id: x }), "Campaign"); fits(await s.say("ann", "mkt_campaigns_page", { p_before: null, p_kind: "once" }), "CampaignRow", true); fits((await client(pg, boss).rpc("mkt_admin_state")).data, "AdminState");
    // everything that may be null has been, and has had something in it
    expect([...nulls].filter(([, seen]) => seen.size < 2).map(([k, seen]) => `${k} was ${seen.has(true) ? "always" : "never"} null`)).toEqual([]);
  }, 60_000);
  /** 2026-12, so many minutes from now */
  const NOW_MONTH = (min = 0) => at(min).slice(0, 7);

  // ---------- thousands ----------
  it("pages of thousands who all came at one moment: each of them once, in order, and none left out", async () => {
    const s = await studio(), many = (n: number, x = "c") => rows("insert into mkt_contacts (workspace_id, email) select $1::uuid, $2 || g || '@acme.example' from generate_series(1, $3::int) g", s.ws, x, n); await many(4_321);
    /** page after page, each from the last row of the one before, until one is empty */
    const pages = async (most: number, next: (after: number | null) => Promise<Any[]>, id = "id") => { const out: number[][] = []; for (let after: number | null = null; ;) { const p = await next(after); if (!p.length) return out; expect(p.length).toBeLessThanOrEqual(most); expect(out.push(p.map((r) => r[id])), "pages that never end").toBeLessThan(200); after = p[p.length - 1][id]; } };
    const totals: unknown[] = [], seen = (await pages(100, async (after) => { const p = await s.say("wes", "mkt_contacts_page", { p_ask: { after, limit: 5000 } }); totals.push(p.total); return p.rows; })).flat();
    expect([seen.length, new Set(seen).size, seen.every((x, i) => !i || x < seen[i - 1]), totals.slice(0, 3)]).toEqual([4_321, 4_321, true, [4_321, null, null]]);
    // somebody who comes while they're turning pages moves nothing
    const [a, b] = [await s.say("wes", "mkt_contacts_page", { p_ask: { after: seen[99] } }), (await many(5, "d"), await s.say("wes", "mkt_contacts_page", { p_ask: { after: seen[99] } }))]; expect(b).toEqual(a);
    await many(8_000, "e");
    const pieces = await pages(5000, (after) => s.say("sue", "mkt_export_contacts", { p_what: "all", p_after: after })); expect([pieces.map((p) => p.length), new Set(pieces.flat()).size]).toEqual([[5000, 5000, 2326], 12_326]);
    const c = await one("insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, started_at) values ($1::uuid, $2, 'Big', 'sending', '{}', now()) returning id", s.ws, s.brands[0].id); await rows("insert into mkt_sends (campaign_id, contact_id, status, sent_at) select $1::int, id, 'sent', now() from mkt_contacts where workspace_id = $2::uuid", c, s.ws);
    const got = (await pages(5000, (after) => s.say("sue", "mkt_report_people", { p_id: c, p_what: "not_opened", p_after: after, p_limit: 1e9 }), "contactId")).flat(); expect([got.length, new Set(got).size]).toEqual([12_326, 12_326]);
    await rows("insert into mkt_campaigns (workspace_id, name) select $1::uuid, 'C' || g from generate_series(1, 129) g", s.ws);
    const ids = (await pages(50, (after) => s.say("wes", "mkt_campaigns_page", { p_before: after, p_kind: "once" }))).flat(); expect([ids.length, new Set(ids).size, ids.every((x, i) => !i || x < ids[i - 1])]).toEqual([130, 130, true]);
  }, 60_000);

  // ---------- writing at the same time ----------
  it("two saves of the same draft: the second is told, nothing of it is kept, and no two saves have the same moment", async () => {
    const s = await studio(), a = await s.draft(), save = (who: string, p: object, p_based_on: string | null) => client(pg, s.as(who)).rpc("mkt_save_campaign", { p_ws: s.ws, p_id: a.id, p, p_based_on });
    const read = (await s.say("wes", "mkt_campaign", { p_id: a.id })).updatedAt; expect(read).toBe(a.updatedAt);
    const [first, second] = [await save("wes", { subject: "Wes’s" }, read), await save("sue", { subject: "Sue’s", name: "Sue’s" }, read)];
    expect([first.error, second.error.message]).toEqual([null, "CRM_CONFLICT Somebody else has changed this since you opened it."]); expect(await s.say("wes", "mkt_campaign", { p_id: a.id })).toMatchObject({ subject: "Wes’s", name: "News", updatedAt: first.data.updatedAt });
    // within one statement's moment too, and to the microsecond
    const [{ x, y }] = await rows("select mkt_x.x, mkt_y.y from (select 1) o cross join lateral (select set_config('request.jwt.claims', $1, false)) c cross join lateral (select mkt_save_campaign($2::uuid, $3, '{\"subject\": \"1\"}', null) ->> 'updatedAt' as x) mkt_x cross join lateral (select mkt_save_campaign($2::uuid, $3, '{\"subject\": \"2\"}', null) ->> 'updatedAt' as y) mkt_y", JSON.stringify({ sub: s.as("wes"), role: "authenticated" }), s.ws, a.id);
    await rows("select set_config('request.jwt.claims', '', false)"); expect(x < y).toBe(true); expect((await save("sue", { subject: "3" }, x)).error.message).toMatch(/^CRM_CONFLICT/); expect((await save("sue", { subject: "3" }, y)).error).toBeNull();
    // whoever schedules it says what they were looking at too
    await s.file([{ email: "ada@acme.example" }]); await expect(s.schedule({ id: a.id, updatedAt: y })).rejects.toThrow(/CRM_CONFLICT Somebody changed it while you were looking/);
    const now = (await s.say("wes", "mkt_campaign", { p_id: a.id })).updatedAt; await s.schedule({ id: a.id, updatedAt: now }); await expect(s.schedule({ id: a.id, updatedAt: now })).rejects.toThrow(/CRM_INVALID It’s already on its way/);
    expect((await save("wes", { subject: "Too late" }, null)).error.message).toBe("CRM_INVALID It’s already on its way, so it can’t be changed.");
  });

  it("a column that anything goes by can't be deleted, wherever it's written; one that nothing does goes from everybody", async () => {
    const s = await studio(); for (const [k, l] of [["city", "City"], ["city_name", "City’s name"]]) await s.say("wes", "mkt_save_field", { p_key: k, p_label: l, p_type: "text" });
    await s.file([{ email: "ada@acme.example", attrs: { city: "Leeds", city_name: "Leeds" } }]); const rule = { join: "and", items: [{ field: "city", op: "is", value: "Leeds" }] }, del = async () => (await client(pg, s.as("wes")).rpc("mkt_delete_field", { p_ws: s.ws, p_key: "city" })).error?.message ?? "gone";
    const c = await s.draft({ name: "April", audience: { include: [], exclude: [] }, subject: "", html: "<p>City: {{city_name|Leeds}} city</p>" }), put = (p: object, id = c.id) => s.say("wes", "mkt_save_campaign", { p_id: id, p, p_based_on: null }), said = (what: string) => `CRM_INVALID “City” is used by ${what}. Change that first.`;
    for (const [p, back] of [[{ subject: "Hello {{ city | there }}" }, { subject: "" }], [{ preview: "In {{city}}" }, { preview: "" }], [{ html: "<p>{{city|you}}</p>" }, { html: "<p>{{city_name}}</p>" }], [{ design: { v: 1, blocks: [{ id: "a", type: "heading", text: "{{city}}", size: "l" }] } }, { design: null, html: null }],
      [{ audience: { include: [{ everyone: true }], exclude: [{ rules: rule }] } }, { audience: EVERYONE }], [{ audience: { include: [{ rules: rule, name: "Leeds" }], exclude: [] } }, { audience: EVERYONE }]] as [object, object][]) { await put(p); expect(await del(), JSON.stringify(p)).toBe(said("the campaign “April”")); await put(back); }
    const template = await s.say("wes", "mkt_save_campaign", { p_id: null, p: { kind: "template", name: "Spring", subject: "{{city}}" }, p_based_on: null }); expect(await del()).toBe(said("the template “Spring”")); await s.say("wes", "mkt_delete_campaign", { p_id: template.id });
    // an audience's rules; and what a scheduled one was frozen with, though both have changed since
    const a = await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "Leeds", p_kind: "rules", p_rules: rule }), free = (id: number) => s.say("wes", "mkt_save_audience", { p_id: id, p_name: "Leeds", p_kind: "rules", p_rules: { join: "and", items: [{ field: "email", op: "not_empty" }] } }); expect(await del()).toBe(said("the audience “Leeds”"));
    const two = await s.draft({ name: "May", audience: { include: [{ audience: a }], exclude: [] } }); await s.schedule(two); await free(a); expect(await del()).toBe(said("the campaign “May”")); await s.say("sue", "mkt_stop", { p_id: two.id, p_do: "cancel" });
    const three = await s.draft({ name: "June" }); await s.schedule(three, { p_frozen: { html: "<p>{{h0}}</p>", slots: ["{{city|there}}"] } }); expect(await del()).toBe(said("the campaign “June”")); await s.say("sue", "mkt_stop", { p_id: three.id, p_do: "cancel" });
    await put({ html: "<p>City: {{ city_name | Leeds }}, {{citys}}, {{first_name|city}}, city</p>" }); expect(await del()).toBe("gone"); expect(await rows("select attrs from mkt_contacts where workspace_id = $1::uuid", s.ws)).toEqual([{ attrs: { city_name: "Leeds" } }]);
    // and an audience: a draft that has it on either side, and one that's going to it
    const list = await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "VIP", p_kind: "list", p_rules: null }), drop = (id: number) => client(pg, s.as("wes")).rpc("mkt_delete_audience", { p_ws: s.ws, p_id: id }).then((r: Any) => r.error?.message ?? "gone");
    for (const side of ["include", "exclude"]) { await put({ audience: { include: [], exclude: [], [side]: [{ audience: list }] } }); expect(await drop(list)).toBe("CRM_INVALID “VIP” is used by the campaign “April”. Change that first."); }
    await s.schedule({ id: c.id, updatedAt: (await s.say("wes", "mkt_campaign", { p_id: c.id })).updatedAt }); expect(await drop(list)).toMatch(/^CRM_INVALID “VIP” is used by the campaign “April”/); await s.say("sue", "mkt_stop", { p_id: c.id, p_do: "cancel" }); expect(await drop(list)).toBe("gone");
  });

  // ---------- gone ----------
  it.each(["from here", "from the CRM"])("somebody forgotten %s leaves no trace but the numbers, and that they'd said no", async (where) => {
    const s = await studio(), mail = "zelda.quince@acme.example", list = await s.say("wes", "mkt_save_audience", { p_id: null, p_name: "VIP", p_kind: "list", p_rules: null });
    await s.file([{ email: "zelda@old.example", first: "Zelda", last: "Quince" }, { email: "bo@acme.example" }], { audienceId: list }); const c = await s.send(); const old = await s.idOf("zelda@old.example");
    await svc("mkt_svc_opened", { p_campaign: c.id, p_contact: old, p_now: at(9) }); await svc("mkt_svc_clicked", { p_campaign: c.id, p_contact: old, p_n: 1, p_count: true, p_now: at(9) }); await svc("mkt_svc_event", { p_campaign: c.id, p_contact: old, p_kind: "soft", p_detail: "452 <zelda@old.example>: mailbox full for zelda@old.example", p_now: at(9) });
    await s.door([{ email: mail, was: "zelda@old.example" }]); await s.say("wes", "mkt_say_no", { p_emails: [mail], p_brand: s.brands[0].id }); await svc("mkt_svc_unsubscribe", { p_campaign: c.id, p_contact: old, p_scope: "all", p_now: at(9) }); await s.say("wes", "mkt_audience_change", { p_id: list, p_add: null, p_add_emails: [mail], p_remove: null });
    /** every table there is with any of this in a row of it */
    const traces = async () => { const out: string[] = []; for (const { t } of await rows("select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname ~ '^(mkt|crm)_'")) if (await one(`select exists (select 1 from public.${t} x where x::text ~* 'zelda|quince')`)) out.push(t); return out.sort(); };
    expect(await traces()).toEqual(["crm_unsubscribes", "mkt_contacts"]); const numbers = (await s.say("wes", "mkt_report", { p_id: c.id })).totals;
    if (where === "from here") await s.say("ann", "mkt_forget", { p_contact: await s.idOf(mail) }); else {
      const id = (await rows("insert into crm_records (workspace_id, object_id, name, \"values\") values ($1::uuid, $2::uuid, 'Zelda Quince', $3::jsonb) returning id::text as id", s.ws, s.t.object("people"), JSON.stringify({ [s.t.attr("people", "name")]: { first: "Zelda", last: "Quince", full: "Zelda Quince" }, [s.t.attr("people", "email_addresses")]: [mail] })))[0].id;
      expect(await s.refused("ann", "mkt_forget", { p_contact: old })).toBe("CRM_RULE They’re in the CRM too, as “Zelda Quince”. Forget them there, and they’re forgotten here as well.");
      await svc("crm_forget", { p_ws: s.ws, p_record: id, p_typed: "Zelda Quince", p_actor: s.as("ann") }); }
    expect(await traces()).toEqual([]); expect(await one("select count(*)::int from mkt_contacts where workspace_id = $1::uuid", s.ws)).toBe(1);
    expect((await s.say("wes", "mkt_report", { p_id: c.id })).totals).toEqual(numbers); expect(await rows("select count(*)::int as n, count(*) filter (where opt_out is not null)::int as no from crm_forgotten where workspace_id = $1::uuid", s.ws)).toEqual([{ n: 2, no: 2 }]);
    // somebody who'd said no to nothing isn't made again either, there or at a newer address that comes with the old one, and there's no no with them
    await s.file([{ email: "yara@acme.example" }]); await s.say("ann", "mkt_forget", { p_contact: await s.idOf("yara@acme.example") }); expect((await s.file([yes("yara@acme.example"), yes("yara@new.example", { was: "yara@acme.example" })])).got).toMatchObject({ added: 0, forgotten: 2 }); expect(await one("select count(*)::int from crm_forgotten where workspace_id = $1::uuid and opt_out is null", s.ws)).toBe(1);
    // neither address comes back by a file; and the link in the email they still have is answered
    expect((await s.file([{ email: mail }, { email: "zelda@old.example" }])).got).toMatchObject({ added: 0, forgotten: 2 }); expect(await svc("mkt_svc_who", { p_campaign: c.id, p_contact: old })).toBeNull(); await svc("mkt_svc_unsubscribe", { p_campaign: c.id, p_contact: old, p_scope: "one_click" }); expect(await traces()).toEqual([]);
  });

  it("the month stops where Kanbo's admin said, tests and all, and goes on when it's raised or the next one begins", async () => {
    const s = await studio({ cap: 60 }), [boss] = Object.values((await team(pg, { tess: "owner" })).people); await rows("update profiles set is_admin = true where id = $1::uuid", boss);
    await s.file(Array.from({ length: 100 }, (_, i) => ({ email: `p${i}@acme.example` }))); const month = async () => (await s.say("wes", "mkt_setup")).month, test = (n: number, now = at(0)) => svc("mkt_svc_test", { p_ws: s.ws, p_count: n, p_now: now });
    // (all of it at this very moment, so that a month that ends while this runs doesn't matter)
    const c = await s.draft(), now = () => at(0), go = () => s.say("sue", "mkt_stop", { p_id: c.id, p_do: "go" }); await s.schedule(c, { p_now: at(-3), p_send_at: at(-1), p_expected: 100 });
    expect(await test(10)).toBe(true); expect(await month()).toEqual({ sent: 10, allowance: 60, stopsAt: 60, waiting: 100 }); expect((await s.say("wes", "mkt_count", { p_brand: s.brands[0].id, p_audience: EVERYONE })).leftThisMonth).toBe(0);
    await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: at(0) }); expect((await work(0, { now })).length).toBe(50); expect(await s.say("wes", "mkt_campaign", { p_id: c.id })).toMatchObject({ status: "paused", pausedWhy: "MONTHLY_CAP", totals: { sent: 50, queued: 50 } });
    expect([await test(1), (await month()).sent, await s.refused("sue", "mkt_stop", { p_id: c.id, p_do: "go" })]).toEqual([false, 60, "CRM_LIMIT This month’s emails are still used up. Ask Kanbo to raise the limit, or carry on when the next month begins."]);
    expect((await client(pg, boss).rpc("mkt_admin_set", { p_ws: s.ws, p_enabled: true, p_allowance: 60, p_hard_cap: 70 })).error).toBeNull(); expect(await go()).toBe("sending"); expect((await work(0, { now })).length).toBe(10); expect((await month()).sent).toBe(70);
    // the next month has a number of its own
    await rows("update mkt_campaigns set status = 'sending', paused_why = null where id = $1", c.id); const next = new Date(Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth() + 1, 1)).toISOString(); await rows("update mkt_campaigns set stop_at = $2::timestamptz + interval '1 day' where id = $1", c.id, next);
    expect((await work(0, { now: () => next })).length).toBe(40); expect(await rows("select sent from mkt_usage where workspace_id = $1::uuid order by month", s.ws)).toEqual([{ sent: 70 }, { sent: 40 }]);
    // a hundred tests a day; not one more, however they're asked for
    const roomy = await studio(), many = (n: number, day = 0) => svc("mkt_svc_test", { p_ws: roomy.ws, p_count: n, p_now: at(day * DAY) }); expect([await many(60), await many(41), await many(40), await many(1), await many(0), await many(-5), await many(100, 1), await many(1, 1)]).toEqual([true, false, true, false, false, false, true, false]);
    await rows("update mkt_settings set enabled = false where workspace_id = $1::uuid", roomy.ws); expect(await many(1, 2)).toBe(false);
  });

  it.each(["its owner", "Kanbo's admin"])("a workspace closed by %s takes everybody with it, and its domain isn't anybody's until Kanbo lets go of it", async (who) => {
    const s = await studio(), next = await studio(), [boss] = Object.values((await team(pg, { tess: "owner" })).people); await rows("update profiles set is_admin = true where id = $1::uuid", boss);
    await s.file(Array.from({ length: 60 }, (_, i) => ({ email: `p${i}@acme.example` }))); await next.file([{ email: "p1@acme.example" }]); const c = await s.send(), p = await s.idOf("p1@acme.example"); await whole(s); const kept = await all(next.ws), name = await one("select domain from mkt_domains where id = $1", s.brands[0].domain);
    await svc("mkt_svc_clicked", { p_campaign: c.id, p_contact: p, p_n: 1, p_count: true, p_now: at(9) }); await svc("mkt_svc_unsubscribe", { p_campaign: c.id, p_contact: p, p_scope: "all", p_now: at(9) });
    expect((await client(pg, who === "its owner" ? s.as("ann") : boss).rpc(who === "its owner" ? "delete_workspace" : "admin_close_workspace", { p_ws: s.ws })).error).toBeNull();
    for (const t of ["settings", "brands", "fields", "audiences", "sources", "campaigns", "contacts", "usage", "log"]) expect(await one(`select count(*)::int from mkt_${t} where workspace_id = $1::uuid`, s.ws), t).toBe(0);
    for (const t of ["sends", "links", "clicks"]) expect(await one(`select count(*)::int from mkt_${t} where campaign_id = $1`, c.id), t).toBe(0); expect(await one("select count(*)::int from mkt_consents where contact_id = $1", p)).toBe(0); expect(await all(next.ws)).toBe(kept);
    // the links in people's inboxes: no error, nobody there
    expect([await svc("mkt_svc_who", { p_campaign: c.id, p_contact: p }), await svc("mkt_svc_clicked", { p_campaign: c.id, p_contact: p, p_n: 1, p_count: true })]).toEqual([null, null]); for (const scope of ["one_click", "all"]) await svc("mkt_svc_unsubscribe", { p_campaign: c.id, p_contact: p, p_scope: scope }); await svc("mkt_svc_opened", { p_campaign: c.id, p_contact: p }); await svc("mkt_svc_event", { p_campaign: c.id, p_contact: p, p_kind: "complaint", p_detail: "" });
    const same = () => rows("insert into mkt_domains (workspace_id, domain) values ($1::uuid, $2) returning id", next.ws, name); await expect(same()).rejects.toThrow(/duplicate key/);
    const closed = (await client(pg, boss).rpc("mkt_admin_state")).data.workspaces.at(-1); expect(fits(closed, "AdminWorkspace")).toMatchObject({ workspaceId: null, name: "Closed", domains: expect.arrayContaining([expect.objectContaining({ id: s.brands[0].domain, left: true })]) });
    const let_ = (id: number) => client(pg, boss).rpc("mkt_admin_domain", { p_domain: id, p_floor: null }).then((r: Any) => r.error?.message ?? "gone"); expect([await let_(next.brands[0].domain), await let_(s.brands[0].domain)]).toEqual(["CRM_INVALID A workspace still has that domain. It’s taken away in its own Settings.", "gone"]); expect(await same()).toHaveLength(1);
  });

  it("there's an end to how many people it holds: past it nobody new comes in, a no always does for somebody who's here, and nobody is dropped without a word", async () => {
    const def = await one("select pg_get_functiondef('mkt_put(mkt_sources,jsonb,integer)'::regprocedure)"), s = await studio(), count = () => one("select count(*)::int from mkt_contacts where workspace_id = $1::uuid", s.ws), said = async (who: string) => (await rows("select k.status from mkt_consents k where k.contact_id = $1", await s.idOf(`${who}@acme.example`) ?? 0))[0]?.status;
    const no = (...who: string[]) => who.map((x) => ({ email: `${x}@acme.example`, no: true })), many = (n: number, x: string) => Array.from({ length: n }, (_, i) => `${x}${i}`); await s.file(many(30, "p").map((x) => ({ email: `${x}@acme.example` })));
    expect([def.split("500000").length, def.split("1000000").length]).toEqual([3, 2]); await pg.exec(def.replace("1000000", "60").replaceAll("500000", "30"));
    // another system: whoever's new isn't taken, and it's told so (null); a no is, of somebody who's here and of somebody who isn't
    expect([await s.door([{ email: "new@acme.example" }, ...no("p3", "gone")]), await count(), await said("p3"), await said("gone")]).toEqual([null, 31, "unsubscribed", "unsubscribed"]); expect([await s.door(no("p4")), await s.door([{ email: "p5@acme.example", first: "Pam", was: "p5.old@acme.example" }]), await count()]).toEqual([0, 0, 31]);
    // a file says so out loud, and nothing of that piece is in; people who are here can be brought again
    const file = await s.say("wes", "mkt_new_source", { p: { kind: "file", means: "people", brandId: s.brands[0].id, name: "More.csv", basis: "consent", rowsTotal: 2 } });
    expect(await s.refused("wes", "mkt_import", { p_source: file, p_from: 0, p_rows: [{ email: "p1@acme.example" }, { email: "new@acme.example" }] })).toBe("CRM_LIMIT There’s room for 500,000 people here, and that many are in. Ask Kanbo if you need more."); expect((await s.say("wes", "mkt_import", { p_source: file, p_from: 0, p_rows: [{ email: "p1@acme.example" }, { email: "p2@acme.example" }] })).updated).toBe(2);
    // and past the end of the noes of people nobody here has: those who are here, still
    await s.door(no(...many(40, "n"))); expect(await count()).toBe(71); expect([await s.door(no("p6", "more")), await said("p6"), await count()]).toEqual([null, "unsubscribed", 71]); expect(await s.say("wes", "mkt_say_no", { p_emails: ["p7@acme.example"], p_brand: s.brands[0].id })).toBe(1); expect(await said("p7")).toBe("unsubscribed");
    expect(await s.refused("wes", "mkt_say_no", { p_emails: ["more@acme.example"], p_brand: s.brands[0].id })).toMatch(/^CRM_LIMIT/); await pg.exec(def);
  });
  it("their own page: on and off as often as anybody would, and a script that presses it all night is stopped at a yes, never at a no", async () => {
    const s = await studio(), b = s.brands[0].id; await s.file([{ email: "ada@acme.example" }]); const p = await s.idOf("ada@acme.example"), back = () => client(pg, null).rpc("mkt_svc_back", { p_campaign: 0, p_contact: p, p_brand: b }).then((r: Any) => r.error?.message ?? "yes"), no = () => svc("mkt_svc_unsubscribe", { p_campaign: 0, p_contact: p, p_scope: "brand", p_brand: b });
    const said: string[] = []; for (let i = 0; i < 22; i++) { await no(); said.push(await back()); } await no(); expect(said).toEqual([...Array(20).fill("yes"), ...Array(2).fill("CRM_LIMIT That’s enough changes for a day.")]);
    expect(await one("select status from mkt_consents where contact_id = $1", p)).toBe("unsubscribed"); await rows("update mkt_log set at = at - interval '1 day' where contact_id = $1", p); expect(await back()).toBe("yes");
  });

  // ---------- the clock's own ----------
  const night = (hour: number) => new Date(new Date(NOW + DAY * 60_000).setUTCHours(hour, 10)).toISOString();
  it("begun just before midnight: when the new day's limit is used up it waits for the next midnight, not for an hour that's still today", async () => {
    const s = await studio({ floor: 1000 }); await rows("insert into mkt_contacts (workspace_id, email) select $1::uuid, 'p' || g || '@acme.example' from generate_series(1, 5000) g", s.ws); await rows("insert into mkt_consents (contact_id, brand_id, status, how) select id, $2, 'subscribed', 'import' from mkt_contacts where workspace_id = $1::uuid", s.ws, s.brands[0].id);
    const now = (min: number) => new Date(Date.parse("2031-03-04T23:58:00Z") + min * 60_000).toISOString(), c = await s.draft(); await s.schedule(c, { p_now: now(-5), p_send_at: now(0), p_stop_at: now(9 * DAY) }); await svc("mkt_svc_prepare", { p_campaign: c.id, p_now: now(0) });
    const wait = async () => (await one("select wait_until from mkt_campaigns where id = $1", c.id))?.toISOString(); expect([(await work(1, { now, batches: 18 })).length, (await work(3, { now })).length, await wait()]).toEqual([900, 1350, "2031-03-06T00:00:00.000Z"]);
    expect([(await work(23 * 60, { now })).length, (await work(DAY + 3, { now })).length, await wait()]).toEqual([0, 2025, "2031-03-07T00:00:00.000Z"]);
    // one that begins in the morning goes on in the morning, not in the middle of the night
    const day = (min: number) => new Date(Date.parse("2031-05-01T09:30:00Z") + min * 60_000).toISOString(), two = await s.draft(); await rows("update mkt_campaigns set status = 'cancelled' where id = $1", c.id); await s.schedule(two, { p_now: day(-5), p_send_at: day(0), p_stop_at: day(9 * DAY) }); await svc("mkt_svc_prepare", { p_campaign: two.id, p_now: day(0) });
    const goes = [(await work(20, { now: day })).length, (await one("select wait_until from mkt_campaigns where id = $1", two.id)).toISOString(), (await work(DAY - 1, { now: day })).length, (await work(DAY, { now: day })).length]; expect(goes).toEqual([goes[0], "2031-05-02T09:30:00.000Z", 0, 5000 - goes[0]]); expect(goes[0]).toBeGreaterThan(2000);
  });

  it("two years on: who got it goes, by itself, 5,000 a minute at night, what it came to stays, and a rule can't take that for nobody", async () => {
    const s = await studio(), b = s.brands[0].id; await rows("insert into mkt_contacts (workspace_id, email) select $1::uuid, 'p' || g || '@acme.example' from generate_series(1, 7000) g", s.ws);
    const old = (days: number) => one("insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, started_at, finished_at, expected) values ($1::uuid, $2, 'Old', 'sent', '{}', now() - $3::interval, now() - $3::interval, 7000) returning id", s.ws, b, `${days} days`) as Promise<number>, c = await old(740), newer = await old(700);
    for (const id of [c, newer]) { await rows("insert into mkt_links values ($1, 1, 'https://northwind.example')", id); await rows("insert into mkt_sends (campaign_id, contact_id, status, sent_at, opened_at, opens, clicked_at, clicks) select $1::int, id, 'sent', now() - interval '740 days', now() - interval '740 days', 1, case when id % 7 = 0 then now() - interval '739 days' end, (id % 7 = 0)::int from mkt_contacts where workspace_id = $2::uuid", id, s.ws); }
    await rows("insert into mkt_clicks select campaign_id, contact_id, 1, clicked_at from mkt_sends where campaign_id = $1 and clicked_at is not null", c); await rows("update mkt_campaigns set totals = null where workspace_id = $1::uuid", s.ws);
    // (nobody has looked at its report for a while: what it came to is counted before they go)
    const left: number[] = []; for (const hour of [2, 3, 3, 3, 4]) { await svc("mkt_svc_clock_tick", { p_now: night(hour) }); left.push(await one("select count(*)::int from mkt_sends where campaign_id = $1", c)); } expect(left).toEqual([7000, 2000, 0, 0, 0]); const r = await s.say("wes", "mkt_report", { p_id: c }); expect(r).toMatchObject({ totals: { people: 7000, opened: 7000, clicked: 1000 }, links: [{ n: 1, people: 1000, clicks: 1000 }] }); expect(r.hours.map((h: Any, i: number) => [i, h.opened, h.clicked]).filter((h: number[]) => h[1] + h[2])).toEqual([[0, 7000, 0], [24, 0, 1000]]);
    expect(await rows("select (select count(*)::int from mkt_sends where campaign_id = $1) as sends, (select count(*)::int from mkt_clicks where campaign_id = $1) as clicks", c)).toEqual([{ sends: 0, clicks: 0 }]); expect(await s.say("wes", "mkt_report_people", { p_id: c, p_what: "sent", p_after: null, p_limit: 100 })).toEqual([]); expect((await s.say("wes", "mkt_report", { p_id: newer })).totals.people).toBe(7000);
    for (const op of ["got", "not_got", "not_opened"]) expect(await s.refused("wes", "mkt_count", { p_brand: b, p_audience: { include: [{ rules: { join: "and", items: [{ field: "$campaign", op, value: String(c) }] } }], exclude: [] } })).toBe("CRM_INVALID A rule is about something that isn’t here any more.");
  });

  it("somebody's Canva goes when they do, and a sign-in there that nobody finished within a day", async () => {
    const s = await studio(), other = await studio(), put = (who: string, ws: string, state: string | null, hours: number, token: string | null) => rows("insert into mkt_canva (workspace_id, user_id, state, verifier, asked_at, refresh_token, updated_at) values ($1::uuid, $2::uuid, $3, $3, case when $3::text is null then null else now() - $4 * interval '1 hour' end, $5, now() - $4 * interval '1 hour')", ws, s.as(who), state, hours, token);
    await put("ann", s.ws, `${s.ws} old`, 25, "hers"); await put("wes", s.ws, `${s.ws} now`, 2, null); await put("sue", s.ws, `${s.ws} never`, 25, null); await put("max", s.ws, null, 25, null); await put("ann", other.ws, null, 1, "she isn't in that one");
    const left = () => rows("select user_id, workspace_id, state, verifier, asked_at is not null as asked, refresh_token from mkt_canva where workspace_id = any ($1::uuid[]) order by refresh_token nulls last", `{${s.ws},${other.ws}}`), hers = { user_id: s.as("ann"), workspace_id: s.ws, state: null, verifier: null, asked: false, refresh_token: "hers" };
    await svc("mkt_svc_clean"); expect(await left()).toEqual([hers, { user_id: s.as("wes"), workspace_id: s.ws, state: `${s.ws} now`, verifier: `${s.ws} now`, asked: true, refresh_token: null }]);
    await rows("update workspace_members set status = 'invited' where user_id = $1::uuid", s.as("wes")); await svc("mkt_svc_clean"); expect(await left()).toEqual([hers]); await rows("delete from workspaces where id = $1::uuid", s.ws); expect(await left()).toEqual([]);
  });

  it("the job of every minute asks for nothing until somebody has Campaigns on, and then for one thing, with its secret", async () => {
    const was = await one("select pg_get_functiondef('net.http_post(text,jsonb,jsonb,integer)'::regprocedure)"); await pg.exec("create table net.asked (url text, headers jsonb, body jsonb); create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns bigint language sql as $f$ insert into net.asked values (url, headers, body) returning 1::bigint $f$; insert into vault.secrets (name, secret) values ('kanbo_cron_secret', 'the secret') on conflict do nothing");
    await studio(); const on = (await rows("update mkt_settings set enabled = false where enabled returning workspace_id")).map((r) => r.workspace_id); await rows("update mkt_worker set ticked_at = null"); await svc("mkt_svc_clock_tick"); expect(await rows("select * from net.asked")).toEqual([]);
    expect(await one("select ticked_at is not null from mkt_worker")).toBe(true);      // (nothing's asked for, and /admin can still tell that it runs)
    await rows("update mkt_settings set enabled = true where workspace_id = any ($1::uuid[])", `{${on.join(",")}}`); await svc("mkt_svc_clock_tick");
    expect(await rows("select * from net.asked")).toEqual([{ url: expect.stringMatching(/\/functions\/v1\/campaigns\?action=tick$/), headers: { "Content-Type": "application/json", "x-cron-secret": "the secret" }, body: {} }]);
    // (clearing up at night doesn't stand in its way when that can't be done, nor when it took too long and was cancelled)
    const clean = await one("select pg_get_functiondef('mkt_svc_clean(timestamptz)'::regprocedure)"), broken = (code: string) => pg.exec(`create or replace function mkt_svc_clean(p_now timestamptz default now()) returns integer language plpgsql as $f$ begin raise exception 'no' using errcode = '${code}'; end $f$`);
    for (const code of ["P0001", "57014"]) { await broken(code); await svc("mkt_svc_clock_tick", { p_now: night(3) }); } expect(await one("select count(*)::int from net.asked")).toBe(3); await pg.exec(`${clean}; ${was}; drop table net.asked`);
  });

  // ---------- pictures ----------
  it("a picture goes in its own workspace's folder, by whoever may write there, and nobody lists, changes or takes one", async () => {
    const s = await studio(), next = await studio(), id = crypto.randomUUID(), add = (who: string | null, name: string, bucket = "campaign-images") => asked(who, `insert into storage.objects (bucket_id, name) values (${q(bucket)}, ${q(name)})`), no = /^new row violates row-level security|^shut$|^permission denied/;
    for (const who of ["ann", "sue", "wes"]) for (const x of ["png", "jpg", "gif"]) expect(await add(s.as(who), `${s.ws}/${id}.${x}`)).toBe("yes");
    for (const [who, name] of [[s.as("max"), `${s.ws}/${id}.png`], [s.as("gus"), `${s.ws}/${id}.png`], [next.as("ann"), `${s.ws}/${id}.png`], [null, `${s.ws}/${id}.png`], [s.as("wes"), `${next.ws}/${id}.png`], [s.as("wes"), `${id}.png`], [s.as("wes"), `${s.ws}/../${next.ws}/${id}.png`], [s.as("wes"), `${s.ws}/${id}.svg`], [s.as("wes"), `${s.ws}/logo.png`], [s.as("wes"), `${s.ws}/${id}.png.html`]] as [string | null, string][]) expect(await add(who, name), name).toMatch(no);
    await rows("insert into storage.objects (bucket_id, name) values ('campaign-images', $1)", `${s.ws}/${id}.png`); const there = async (who: string) => (await pg.transaction(async (t) => { await t.query("select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: who, role: "authenticated" })]);
      return [(await t.query("select name from storage.objects where bucket_id = 'campaign-images'")).rows.length, (await t.query("update storage.objects set name = 'x' where bucket_id = 'campaign-images' returning 1")).rows.length, (await t.query("delete from storage.objects where bucket_id = 'campaign-images' returning 1")).rows.length]; }));
    expect(await there(s.as("ann"))).toEqual([0, 0, 0]); expect(await rows("select public, file_size_limit::int as most, allowed_mime_types as kinds from storage.buckets where id = 'campaign-images'")).toEqual([{ public: true, most: 5_242_880, kinds: ["image/png", "image/jpeg", "image/gif"] }]);
  });

  // ---------- letters ----------
  it("reads letters as the pages do, every one there is, and is written into the query instead of called", async () => {
    // (which small letter goes with a circled Ⓐ is each server's own business)
    const chr = (r: Row) => String.fromCharCode(r.g), all = await rows("select g, lower(chr(g)) as low, mkt_fold(chr(g)) as f, mkt_fold('A' || chr(g) || 'z') as w from generate_series(1, 65535) g where g not between 55296 and 57343"), theirs = all.filter((r) => r.low === chr(r).toLowerCase());
    expect(all.length - theirs.length).toBeLessThan(50); expect(theirs.filter((r) => r.f !== fold(chr(r)) || r.w !== fold(`A${chr(r)}z`)).map(chr)).toEqual([]); expect(await rows("select mkt_fold(null) as a, mkt_fold('') as b, mkt_fold('Straße, Łódź, Ærø, Ệ') as c")).toEqual([{ a: "", b: "", c: "strasse, lodz, aero, e" }]);
    const spaces = Array.from({ length: 65_535 }, (_, i) => String.fromCharCode(i + 1)).filter((c) => c.trim() === ""), odd = spaces.filter((c) => c.charCodeAt(0) !== 0xb); expect(await one("select count(*)::int from unnest($1::text[]) x where mkt_trim(x || 'a b' || x) <> 'a b'", `{${odd.map((c) => `"${c}"`).join(",")}}`)).toBe(0);
    const s = await studio(); expect(await s.say("ann", "mkt_save_field", { p_key: null, p_label: "Größe", p_type: "text" })).toBe("grosse");
    const sql = await one("select mkt_people_sql($1::uuid, $2::jsonb)", s.ws, JSON.stringify({ include: [{ rules: { join: "and", items: [{ field: "first_name", op: "is", value: "Ada" }] } }] })), plan = (await rows(`explain verbose ${sql.replaceAll("$1", q(s.ws)).replaceAll("$2", String(s.brands[0].id))}`)).map((r) => r["QUERY PLAN"]).join("\n"); expect(plan).toMatch(/translate/); expect(plan).not.toMatch(/mkt_(fold|trim|why)/);
  });
  it("an accent written after its letter, as some files have it, is that letter all the same: found, picked, and kept in one piece", async () => {
    const s = await studio(), two = (x: string) => x.normalize("NFD"), rule = (field: string, op: string, value: string) => ({ include: [{ rules: { join: "and", items: [{ field, op, value }] } }], exclude: [] });
    await s.say("ann", "mkt_save_field", { p_key: "city", p_label: "City", p_type: "text" });
    await s.file([{ email: "zoe@acme.example", first: two("Zoë"), last: two("Müller"), attrs: { city: two("Zürich") } }, { email: "bo@acme.example", first: "Bo", last: "Muller", attrs: { city: "Zurich" } }]);
    expect(await rows("select first_name, last_name, attrs from mkt_contacts where id = $1", await s.idOf("zoe@acme.example"))).toEqual([{ first_name: "Zoë", last_name: "Müller", attrs: { city: "Zürich" } }]);
    for (const [field, op, value, n] of [["city", "is", "Zürich", 2], ["city", "is", two("ZÜRICH"), 2], ["city", "is_not", "zurich", 0], ["last_name", "contains", two("üll"), 2], ["first_name", "is", "zoe", 1]] as [string, string, string, number][]) expect((await s.say("wes", "mkt_count", { p_brand: s.brands[0].id, p_audience: rule(field, op, value) })).get, `${field} ${op} ${value}`).toBe(n);
    for (const find of ["muller", "Müller", two("müller")]) expect((await s.say("wes", "mkt_contacts_page", { p_ask: { find } })).rows.length, find).toBe(2);
    await s.say("wes", "mkt_save_contact", { p_id: await s.idOf("bo@acme.example"), p: { firstName: two("José"), lastName: two("Núñez"), attrs: { city: two("Málaga") } } });
    expect(await rows("select first_name, last_name, attrs from mkt_contacts where id = $1", await s.idOf("bo@acme.example"))).toEqual([{ first_name: "José", last_name: "Núñez", attrs: { city: "Málaga" } }]);
  });

  it("a day is one from the year 1000 on, as on the pages: a file's is left out, somebody typing it is told, and no rule goes by it", async () => {
    const s = await studio(); await s.say("ann", "mkt_save_field", { p_key: "joined", p_label: "Joined", p_type: "date" });
    await s.file([{ email: "ada@acme.example", at: "0001-01-01T00:00:00", attrs: { joined: "0001-01-01T00:00:00" } }, { email: "bo@acme.example", at: "2024-05-01", attrs: { joined: "1000-01-01" } }], { dated: null });      // (how some systems write "never")
    expect(await rows("select c.email, c.attrs ->> 'joined' as day, (k.agreed_at at time zone 'UTC')::date::text as agreed from mkt_contacts c join mkt_consents k on k.contact_id = c.id where c.workspace_id = $1::uuid order by 1", s.ws)).toEqual([{ email: "ada@acme.example", day: null, agreed: null }, { email: "bo@acme.example", day: "1000-01-01", agreed: "2024-05-01" }]);
    expect(await s.refused("wes", "mkt_save_contact", { p_id: await s.idOf("ada@acme.example"), p: { attrs: { joined: "0999-12-31" } } })).toBe("CRM_INVALID “Joined” takes a day, like 2026-03-31.");
    expect(await s.refused("wes", "mkt_count", { p_brand: s.brands[0].id, p_audience: { include: [{ rules: { join: "and", items: [{ field: "joined", op: "gte", value: "0999-12-31" }] } }], exclude: [] } })).toBe("CRM_INVALID One of the rules isn’t finished.");
  });

  // ---------- the files an owner runs ----------
  it("VERIFY says yes to each thing, and no as soon as that thing isn't so", async () => {
    const verify = verifySelect(migrationSql("0063_campaigns.sql"), "0063_campaigns.sql"), bad = async (sabotage: string) => { let out: string[] = []; await pg.transaction(async (t) => { await t.exec(sabotage); out = Object.entries((await t.query<Row>(verify)).rows[0]).filter(([, ok]) => ok !== true).map(([k]) => k); throw new Error("undone"); }).catch((e) => { if (e.message !== "undone") throw e; }); return out; };
    expect(await bad("select 1")).toEqual([]);
    for (const [what, sql] of [["recorded", "delete from schema_migrations where version = '0063'"], ["rls_on_every_table", "alter table mkt_sends disable row level security"], ["tables_closed", "grant select on mkt_contacts to authenticated"], ["tables_closed", "grant insert on mkt_settings to authenticated"], ["tables_closed", "grant select on mkt_settings to anon"],
      ["functions_closed", "grant execute on function mkt_svc_tick(timestamptz) to authenticated"], ["functions_closed", "grant execute on function mkt_setup(uuid) to anon"], ["functions_closed", "alter function mkt_setup(uuid) reset search_path"], ["the_crm_reaches_it", "alter table crm_forgotten disable trigger mkt_forgotten"], ["the_crm_reaches_it", "drop trigger mkt_let_back on crm_unsubscribes"], ["the_crm_reaches_it", "drop trigger mkt_listed on crm_unsubscribes"], ["the_crm_reaches_it", "alter table mkt_settings disable trigger mkt_mark"], ["the_crm_reaches_it", "drop trigger mkt_mark on crm_settings"],
      ["its_keys_are_made", "delete from mkt_worker"], ["pictures", "update storage.buckets set public = false where id = 'campaign-images'"], ["pictures", "drop policy \"campaign images add\" on storage.objects"]]) expect(await bad(sql), sql).toEqual([what]);
  });

  it("the every-minute job is there once however often it's pasted, and not at all without its secret", async () => {
    const sql = repo("supabase/schedules/campaigns.sql"), check = verifySelect(sql, "campaigns.sql"), jobs = () => rows("select schedule, command from cron.job where jobname = 'kanbo-campaigns'"), ok = async () => Object.values((await rows(check))[0]);
    // (what the harness's stand-in for pg_cron hasn't got)
    await pg.exec("alter table cron.job add column if not exists active boolean default true; create or replace function cron.unschedule(p_id bigint) returns boolean language sql as $f$ delete from cron.job where jobid = p_id returning true $f$; delete from vault.secrets where name = 'kanbo_cron_secret'");
    await pg.exec(sql); expect([await jobs(), await ok()]).toEqual([[], [false]]); await rows("insert into vault.secrets (name, secret) values ('kanbo_cron_secret', 's')");
    for (let i = 0; i < 2; i++) { await pg.exec(sql); expect([await jobs(), await ok()]).toEqual([[{ schedule: "* * * * *", command: "select public.mkt_svc_clock_tick()" }], [true]]); } await one("select count(*) from cron.unschedule('kanbo-campaigns')");
  });
});

it("the owner's one paste, sent as one request to the database as it is today: a failure changes nothing, and twice leaves nothing that isn't true", async () => {
  const pg = await freshDatabase(migrationFiles().filter((f) => LIVE(f) && f < "0063")), paste: string = bundle("0063", "0063");
  const there = async () => (await pg.query<Row>("select (select count(*)::int from pg_class where relname like 'mkt\\_%') as tables, (select count(*)::int from pg_proc where proname like 'mkt\\_%') as functions, (select count(*)::int from pg_trigger where tgname like 'mkt\\_%') as triggers, (select count(*)::int from storage.buckets where id = 'campaign-images') as buckets")).rows[0];
  try {
    await expect(pg.exec(`${paste}\nselect 1 / 0;`)).rejects.toThrow(/division by zero/); expect(await there()).toEqual({ tables: 0, functions: 0, triggers: 0, buckets: 0 });
    for (let i = 0; i < 2; i++) expect((await pg.exec(paste) as Any[]).at(-1).rows).toEqual([{ "0063": true, "not true": "none" }]);
    expect(await there()).toMatchObject({ functions: 89, triggers: 5, buckets: 1 });
  } finally { await pg.close(); }
}, 120_000);

describe("taking it out again", () => {
  const undo = (n: string) => repo(`supabase/rollback/${n}`);
  it.each([["live’s migrations", LIVE], ["all of them", () => true]])("on %s: nothing of it is left, the CRM is as it was, and it can be put back", async (_n, use) => {
    const pg = await freshDatabase(migrationFiles().filter(use)), one = async (sql: string) => Object.values((await pg.query<Row>(sql)).rows[0] ?? {})[0] as Any;
    const left = () => pg.query<Row>(`select 'table ' || relname as x from pg_class where relnamespace = 'public'::regnamespace and relname like 'mkt\\_%' union all select 'function ' || proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'mkt\\_%' union all select 'trigger ' || tgname from pg_trigger where tgname like 'mkt\\_%'
      union all select 'rule ' || policyname from pg_policies where policyname like 'campaign%' or policyname like 'mkt%' union all select 'bucket ' || id from storage.buckets where id = 'campaign-images' union all select 'column ' || attname from pg_attribute where attrelid = to_regclass('public.crm_settings') and attname = 'campaigns' union all select 'version' from public.schema_migrations where version = '0063' union all select 'job' from cron.job where jobname = 'kanbo-campaigns'
      union all select 'a minute for ' || proname from pg_proc where proname in ('delete_workspace', 'admin_close_workspace', 'admin_delete_user') and proconfig::text like '%statement_timeout%' order by 1`).then((r) => r.rows.map((x) => x.x));
    const crmStill = async () => Object.entries((await pg.query<Row>(verifySelect(migrationSql("0062_crm.sql"), "0062_crm.sql"))).rows[0]).filter(([, ok]) => ok !== true);
    try {
      const t = await team(pg, { ann: "owner" }); await pg.exec(`insert into mkt_settings (workspace_id, enabled, hard_cap) values ('${t.ws}', true, 10); insert into mkt_contacts (workspace_id, email) values ('${t.ws}', 'ada@acme.example'); insert into storage.objects (bucket_id, name) values ('campaign-images', 'x'); select cron.schedule('kanbo-campaigns', '* * * * *', 'select 1')`);
      const here = await left(); expect(here.length).toBeGreaterThan(100); expect(here.filter((x) => x.startsWith("a minute for")).length).toBe(3);
      await pg.exec(undo("0063_campaigns_undo.sql")); expect(await left()).toEqual(["bucket campaign-images"]);                          // (it has a picture in it: SQL can't take that out)
      expect(await crmStill()).toEqual([]); await pg.exec("insert into crm_unsubscribes (workspace_id, email) select id, 'ada@acme.example' from workspaces; delete from crm_unsubscribes; delete from storage.objects");
      await pg.exec(undo("0063_campaigns_undo.sql")); expect(await left()).toEqual([]);                                              // twice is fine
      await applyFile(pg, "0063_campaigns.sql"); expect(Object.values((await pg.query<Row>(verifySelect(migrationSql("0063_campaigns.sql"), "0063_campaigns.sql"))).rows[0]).every((x) => x === true)).toBe(true);
      await pg.exec(undo("0063_campaigns_undo.sql")); await pg.exec(undo("0062_crm_undo.sql")); expect([await left(), await one("select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relname like 'crm\\_%'")]).toEqual([[], 0]);
      // the CRM's taken out first, by somebody in a hurry: this still goes
      await applyFile(pg, "0062_crm.sql"); await applyFile(pg, "0063_campaigns.sql"); await pg.exec(undo("0062_crm_undo.sql")); await pg.exec(undo("0063_campaigns_undo.sql")); expect(await left()).toEqual([]);
    } finally { await pg.close(); }
  }, 120_000);
});
