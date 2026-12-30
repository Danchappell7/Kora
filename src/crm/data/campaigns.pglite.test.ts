// @vitest-environment node
/* Campaigns against the real migration (0063 and everything before it), in a Postgres inside this test: the promises the demo keeps too, and
   every kind of rule asked of the database and of S/campaigns/rules.ts about the same awkward people.
   Runs where PGlite is (see supabase/tests/pglite/README.md) and is skipped where it isn't. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays, localDay } from "../../../supabase/functions/_shared/crm/time";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { fold } from "../../../supabase/functions/_shared/crm/values";
import { matcher, opsFor, ruleFields, type MatchWith } from "../../../supabase/functions/_shared/campaigns/rules";
import type { ContactRow, ImportRow, Rule, Rules } from "../../../supabase/functions/_shared/campaigns/types";
import { describeCampaigns, type CampaignHands, type CampaignSubject } from "./campaignsSuite";
import { havePglite, localDb, type LocalDb } from "./localPostgres";
import { remoteCampaigns } from "./remoteCampaigns";
import { createSupabaseBackend } from "./supabaseBackend";

const ready = await havePglite();
const text = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!ready)("the database of 0063", () => {
  let db: LocalDb, owner: Id;
  beforeAll(async () => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 })); db = await localDb(); owner = await db.person("Olive"); }, 120_000);
  afterAll(async () => { vi.unstubAllGlobals(); await db?.close(); });

  /** What only the server does, through the functions it does it with. */
  const handsOf = (ws: Id): CampaignHands => {
    const one = async <T,>(sql: string): Promise<T> => (await db.sql<{ x: T }>(`select ${sql} as x`))[0]!.x;
    let minutes = 1;
    return {
      on: async () => { await db.sql(`insert into public.mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap) values ('${ws}', true, 50000, 60000) on conflict (workspace_id) do update set enabled = true`); },
      off: async () => { await db.sql(`update public.mkt_settings set enabled = false where workspace_id = '${ws}'`); },
      domain: async (name) => (await db.sql<{ id: number }>(`insert into public.mkt_domains (workspace_id, domain, state, made_at, cap_floor) values ('${ws}', ${text(name)}, 'ready', now(), 100000) returning id`))[0]!.id,
      schedule: async (id, sendAt, expected) => {
        const frozen = { from: "Northwind <hello@news.northwind.example>", replyTo: null, subject: "Hello", html: "<p>Hi</p>", text: "Hi", slots: [], linkHost: "links.northwind.example", opens: true };
        await one(`public.mkt_svc_schedule(p_campaign => ${id}, p_by => '${owner}', p_based_on => (select updated_at from public.mkt_campaigns where id = ${id}), p_frozen => ${text(JSON.stringify(frozen))}::jsonb, p_links => '{https://northwind.example/a,https://northwind.example/b}'::text[], p_expected => ${expected}, p_send_at => '${sendAt}', p_stop_at => '${sendAt}'::timestamptz + interval '1 day')`);
      },
      leaves: async (id, most = Infinity) => {
        const token = crypto.randomUUID();
        // (what earlier tests left on its way isn't to take its turn)
        await db.sql(`update public.mkt_campaigns set send_at = case id when ${id} then now() else send_at end, wait_until = case id when ${id} then wait_until else now() + interval '1 year' end where id = ${id} or status = 'sending'`);
        await one(`public.mkt_svc_prepare(${id})`);
        expect(await one<boolean>(`public.mkt_svc_lease('${token}', 90)`)).toBe(true);
        for (let left = most; left > 0;) {
          const batch = crypto.randomUUID(), got = await one<{ mine?: boolean; done?: boolean; campaign: number; rows: { id: number }[] }>(`public.mkt_svc_claim('${token}', '${batch}', ${Math.min(left, 50)})`);
          if (!got.mine || got.done || !got.rows.length) break;
          await one(`public.mkt_svc_result(${got.campaign}, '${batch}', ${text(JSON.stringify(got.rows.map((r) => ({ id: r.id, status: "sent" }))))}::jsonb)`);
          left -= got.rows.length;
        }
        await one(`public.mkt_svc_lease('${token}', 0)`);
        if (most === Infinity) await one("public.mkt_svc_tick()");
      },
      did: async (id, contact, what, link = 1) => {
        const at = `now() + interval '${++minutes} minutes'`, by = `p_campaign => ${id}, p_contact => ${contact}, p_now => ${at}`;
        await one(what === "opened" ? `public.mkt_svc_opened(${by})` : what === "clicked" ? `public.mkt_svc_clicked(${by}, p_n => ${link}::smallint, p_count => true)` : what === "no" ? `public.mkt_svc_unsubscribe(${by}, p_scope => 'one_click')` : `public.mkt_svc_event(${by}, p_kind => '${what}', p_detail => 'said so')`);
      },
      bounced: async (email) => { await db.sql(`insert into public.crm_unsubscribes (workspace_id, email, reason) values ('${ws}', ${text(email)}, 'bounce')`); },
      // (then a moment: the CRM's own list says it was a millisecond earlier than it was, so that a long one can be read a page at a time, and a no in this same one would come before the yes)
      yes: async (contact, brand) => { await one(`public.mkt_svc_back(p_campaign => 0, p_contact => ${contact}, p_brand => ${brand}, p_now => clock_timestamp())`); await new Promise((r) => setTimeout(r, 5)); },
      log: async () => await db.sql<{ what: string; by: string | null }>(`select what, by from public.mkt_log where workspace_id = '${ws}' order by id`),
      seen: async (contact, x) => { for (const [col, v] of [["last_open_at", x.opened], ["last_click_at", x.clicked], ["created_at", x.added]] as const) if (v) await db.sql(`update public.mkt_contacts set ${col} = '${v}' where id = ${contact}`); },
    };
  };
  const make = async (): Promise<CampaignSubject> => {
    const mate = await db.person("Theo"), ws = await db.workspace(owner, { [mate]: "member" });
    return { backend: createSupabaseBackend(db.client(owner)), workspaceId: ws, mate, campaigns: handsOf(ws), forget: async (p) => { await db.sql(`select public.crm_forget('${ws}', '${p.id}', ${text(p.name)}, '${owner}')`); }, seenBy: async (user, read) => { const theirs = createSupabaseBackend(db.client(user)); await theirs.boot(ws); return read(theirs); } };
  };
  describeCampaigns("Supabase, against the migrations", make);

  it("answers everything as one value, so the API's thousand rows a reply can't cut a download short", async () => {
    expect(await db.sql(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mkt\\_%' and p.proretset and has_function_privilege('authenticated', p.oid, 'execute') and p.proname <> 'mkt_my_workspaces'`)).toEqual([]);
  });
  it("nothing of it is there for somebody who isn't signed in, and the server's own functions aren't there for anybody who is", async () => {
    const may = async (role: string, like: string) => (await db.sql<{ n: string }>(`select p.proname as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '${like}' and has_function_privilege('${role}', p.oid, 'execute')`)).map((r) => r.n);
    expect(await may("anon", "mkt\\_%")).toEqual([]);
    // what a person may call is what the app calls, and nothing that's only there to help it. (The last five: 0063's own policy, and the page Kanbo switches Campaigns on from)
    const calls = new Set(["mkt_my_workspaces", "mkt_admin_state", "mkt_admin_set", "mkt_admin_go", "mkt_admin_domain"]), noted = async (name: string) => { calls.add(name); return {}; };
    const app = remoteCampaigns({ db: { rpc: noted }, here: () => "x", read: (ask: () => unknown) => ask(), rpc: noted, call: async () => ({}) } as never);
    for (const call of Object.values(app)) await Promise.resolve().then(() => (call as (...a: unknown[]) => unknown)(1, {}, 2)).catch(() => 0);
    expect(calls.size).toBeGreaterThan(28);
    expect((await may("authenticated", "mkt\\_%")).sort()).toEqual([...calls].sort());
    // and of its tables, whether it's on here: nothing else can be read past those calls, and nothing written
    const tables = (what: string) => db.sql<{ t: string }>(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mkt\\_%' and has_table_privilege('authenticated', c.oid, '${what}') order by 1`).then((r) => r.map((x) => x.t));
    expect(await tables("select")).toEqual(["mkt_settings"]); expect(await tables("insert, update, delete, truncate")).toEqual([]);
  });

  /* ------------------------------ every rule, on both sides ------------------------------ */
  describe("rules about people", () => {
    const NAMES = ["", "Zoë", "ZOE", "zoe\u0308", "O’Brien", "O'Brien", "Åsa", "Øystein", "Łukasz", "Weiß", "WEISS", "Æon", "Œuvre", "Đorđe", "İpek", "ışık", "ﬁona", "Ａda", "Jean‑Luc", "100%", "a_b", "a\\b", "say \"hi\"", "Ñandú", "Ștefan", "Şule", "Nguyễn", "Nguye\u0302\u0303n", "Ελένη", "Юлия", "Ёлка", "王芳", "Ada 🌱", "ADA", "ada  marsh", "(ada)", "a|b", "null", "true", "0", "-", "ĳssel", "Ĳssel", "Ŀuc", "Þór", "ðor", "Ƶed", "K", "ﬀ", "½"];
    const today = localDay(new Date(), "Europe/London"), day = (n: number) => addDays(today, n);
    const DATES = [undefined, today, day(-1), day(1), day(-7), day(-8), day(-90), day(-91), day(30), day(31), "2024-02-29", "1999-12-31", "2099-01-01", "29/12/2026", "2026-13-45", "2026-02-30", `${today}T10:00:00Z`, "soon"];
    const NUMBERS = [undefined, 0, -3, 2.5, 12, 1_000_000, 0.1, 12.000001, "12", true, "lots", -0.5, 999_999_999_999_999];
    const YES = [undefined, true, false, "true", "yes", "false", 1];
    /** the letters crm_fold has in its table (0062), which mkt_fold goes by: these have to be the same letters to both sides */
    const KNOWN = "àáâãäåāçćčďèéêëēęěìíîïīłñńňòóôõöøōřśšșțťùúûüūůýÿžźż";
    /** texts the database reads another way than the app does, because of a letter that isn't in that table: what a rule finds in them can't be compared */
    const unlike = new Set<string>();
    let ws: Id, brand: number, sent: number, rows: ContactRow[], help: MatchWith, b: ReturnType<typeof createSupabaseBackend>;
    beforeAll(async () => {
      const s = await make(); ws = s.workspaceId; b = s.backend as typeof b;
      await s.campaigns.on(); await b.boot(ws);
      const domainId = await s.campaigns.domain("rules.northwind.example");
      brand = await b.mktSaveBrand(null, { name: "Northwind", domainId, fromEmail: "hello@rules.northwind.example" });
      for (const [label, type] of [["City", "text"], ["Visits", "number"], ["Joined", "date"], ["Member", "checkbox"]] as const) await b.mktSaveField({ key: "", label, type });
      const people = Array.from({ length: 400 }, (_, i): ImportRow => {
        const attrs = Object.fromEntries(Object.entries({ city: NAMES[(i * 7 + 3) % NAMES.length], visits: NUMBERS[(i * 5) % NUMBERS.length], joined: DATES[(i * 3) % DATES.length], member: YES[i % YES.length], unknown: "x" }).filter(([, v]) => v !== undefined)) as ImportRow["attrs"];
        return { email: `${"abcdefgh"[i % 8]}${i % 3 ? "_" : "."}person${i}@${i % 2 ? "acme" : "Northwind-Studio"}.example`, first: NAMES[i % NAMES.length], last: NAMES[(i * 11 + 5) % NAMES.length], attrs };
      });
      const src = await b.mktNewSource({ kind: "file", means: "people", brandId: brand, name: "Awkward.csv", basis: "consent", told: "", dated: "2026-01-05", rowsTotal: people.length });
      await b.mktImport(src, 0, people); await b.mktSaveBrand(brand, { noneSaidNo: true });
      // what they opened, clicked, and when they came: either side of a day's edge, and never
      const T = Date.now(), DAY = 86_400_000, WHEN = [null, 60_000, DAY - 60_000, DAY + 60_000, 30 * DAY - 60_000, 30 * DAY + 60_000, 90 * DAY - 60_000, 90 * DAY + 60_000, 999 * DAY - 60_000, 999 * DAY + 60_000];
      const ids = (await db.sql<{ id: number }>(`select id from public.mkt_contacts where workspace_id = '${ws}' order by id`)).map((r) => Number(r.id));
      const ago = (n: number | null | undefined) => (n == null ? undefined : new Date(T - n).toISOString());
      for (const [i, id] of ids.entries()) await s.campaigns.seen(id, { opened: ago(WHEN[i % WHEN.length]), clicked: ago(WHEN[(i * 3 + 1) % WHEN.length]), added: ago(WHEN[(i * 7) % WHEN.length] ?? 5000) });
      // one campaign to most of them, with everything that can happen to an email
      sent = (await b.mktSaveCampaign(null, { name: "To most", brandId: brand, subject: "Hi", html: "<p>Hi</p>", audience: { include: [{ rules: { join: "and", items: [{ field: "email", op: "not_contains", value: "a_" }] } }], exclude: [] } }, null)).id;
      await s.campaigns.schedule(sent, new Date(T + 200_000).toISOString(), 400);
      await s.campaigns.leaves(sent);
      const got = (await db.sql<{ id: number }>(`select contact_id as id from public.mkt_sends where campaign_id = ${sent} order by contact_id`)).map((r) => Number(r.id));
      expect(got.length).toBeGreaterThan(300);
      for (const [i, id] of got.entries()) { if (i % 3 === 0) await s.campaigns.did(sent, id, "opened"); if (i % 7 === 0) await s.campaigns.did(sent, id, "clicked"); if (i % 50 === 1) await s.campaigns.did(sent, id, "refused"); if (i % 29 === 2) await s.campaigns.did(sent, id, "no"); }
      await db.sql(`update public.mkt_sends set status = case contact_id % 5 when 0 then 'unsure' when 1 then 'failed' when 2 then 'skipped' when 3 then 'queued' else 'sending' end where campaign_id = ${sent} and contact_id in (${got.filter((_, i) => i % 13 === 5 && i % 3 && i % 7).join(", ")})`);
      for (const x of await db.sql<{ t: string; f: string }>(`select t, public.mkt_fold(public.mkt_trim(t)) as f from unnest(array[${[...new Set([...NAMES, ...VALUES.text])].map(text).join(", ")}]::text[]) t`)) if (x.f !== fold(x.t.trim())) unlike.add(x.t.trim());
      rows = await b.mktExportContacts("all", null);
      const sends = new Map((await db.sql<{ id: number; status: string; opened: boolean; clicked: boolean; gone: boolean }>(`select contact_id as id, status, opened_at is not null as opened, clicked_at is not null as clicked, status <> 'sent' or bounced_at is not null or unsubscribed_at is not null as gone from public.mkt_sends where campaign_id = ${sent}`)).map((r) => [Number(r.id), r]));
      help = { fields: (await b.mktSetup()).fields, now: new Date(), got: (c, id) => { const x = c === sent ? sends.get(id) : undefined; return x && ["sending", "sent", "unsure"].includes(x.status) ? { opened: x.opened, clicked: x.clicked, gone: x.gone } : undefined; } };
    }, 120_000);

    /** Who a rule finds here, by S/campaigns/rules.ts; or what it says when it can't be used. */
    const here = (rules: Rules): number[] | string => { try { return rows.filter(matcher(rules, help)).map((c) => c.id); } catch (e) { return (e as Error).message; } };
    /** and the same of the database, a page at a time */
    const asked = async (rules: Rules): Promise<number[] | string> => { try { return await pages(rules); } catch (e) { return (e as Error).message; } };
    const pages = async (rules: Rules): Promise<number[]> => { const out: number[] = []; for (let after: number | null = null; ;) { const p = await b.mktContacts({ rules, after }); out.push(...p.rows.map((r) => r.id)); if (p.rows.length < 100) return out; after = out[out.length - 1]!; } };
    const VALUES = {
      text: ["zoe", "ZOË", "ö", "o'brien", "o’brien", "oystein", "lukasz", "weiss", "weiß", "aeon", "æ", "oeuvre", "djordje", "dorde", "ipek", "isik", "fiona", "ﬁ", "ada", "Ａ", "jean-luc", "%", "_", "\\", "\"", "'", "nguyen", "Nguyễn", "ελενη", "Ελένη", "юлия", "елка", "ё", "王", "🌱", "(", "|", "null", "true", "0", "-", " ada ", "ada marsh", "ada  marsh", "ijssel", "luc", "thor", "þór", "stefan", "sule", "nandu", "1", "½", "k", "ff", "person1", "@acme.example", "NORTHWIND-studio", "a_"],
      number: ["0", "-3", "2.5", "12", "12.0", "1000000", "0.1", "-0", "12.000001", "999999999999999", "012", "-0.500000"],
      date: [today, day(-90), day(-91), day(30), day(31), "2024-02-29", "1999-12-31", "2099-01-01"],
      days: ["1", "2", "7", "8", "30", "31", "90", "91", "999"], yesno: ["true", "false"], campaign: [] as string[],
    };
    it("find the same people whichever side is asked: every comparison of every kind of field", async () => {
      VALUES.campaign = [String(sent)];
      expect(rows).toHaveLength(400);
      const wrong: unknown[] = []; let tried = 0, some = 0;
      const said = (f: string, c: ContactRow) => String((f === "email" ? c.email : f === "first_name" ? c.firstName : f === "last_name" ? c.lastName : c.attrs[f]) ?? "").trim();
      for (const f of ruleFields(help.fields)) for (const o of opsFor(f.type)) for (const value of o.value ? VALUES[o.value] : [undefined]) {
        if (f.type === "text" && value !== undefined && unlike.has(value.trim())) continue;
        const rule: Rule = value === undefined ? { field: f.key, op: o.op } : { field: f.key, op: o.op, value }, rules: Rules = { join: "and", items: [rule] };
        const app = here(rules), there = await asked(rules);
        tried++; if (typeof app !== "string" && app.length && app.length < rows.length) some++;
        const alike = (ids: number[]) => (f.type === "text" ? ids.filter((id) => !unlike.has(said(f.key, rows.find((r) => r.id === id)!))) : ids);
        if (typeof app === "string" || typeof there === "string") { if (app !== there) wrong.push({ ...rule, app: typeof app === "string" ? app : app.length, database: typeof there === "string" ? there : there.length }); continue; }
        if (alike(app).join() !== alike(there).join()) { const a = new Set(app), z = new Set(there), show = (id: number) => (f.key.startsWith("$") ? id : said(f.key, rows.find((r) => r.id === id)!)); wrong.push({ ...rule, onlyInTheApp: [...new Set(app.filter((x) => !z.has(x)).map(show))].slice(0, 8), onlyInTheDatabase: [...new Set(there.filter((x) => !a.has(x)).map(show))].slice(0, 8) }); }
      }
      expect(wrong).toEqual([]);
      expect(tried).toBeGreaterThan(300); expect(some).toBeGreaterThan(200);      // (most rules find some of them and not others, or this would prove little)
    }, 120_000);
    it("read the letters of ordinary names alike", () => {
      const plain = new RegExp(`^[\\x20-\\x7e${KNOWN}${KNOWN.toUpperCase().replace("Ÿ", "")}Ÿ’“”🌱]*$`, "u");
      expect([...unlike].filter((t) => plain.test(t))).toEqual([]);
    });
    it("and so do rules together, joined either way, and the count before sending", async () => {
      const pool: Rule[] = [{ field: "first_name", op: "contains", value: "da" }, { field: "city", op: "not_empty" }, { field: "visits", op: "gte", value: "1" }, { field: "joined", op: "not_within", value: "90" }, { field: "member", op: "is", value: "true" }, { field: "$opened", op: "within", value: "30" }, { field: "$campaign", op: "not_clicked", value: String(sent) }, { field: "last_name", op: "empty" }, { field: "$added", op: "not_within", value: "7" }, { field: "email", op: "contains", value: "acme" }];
      for (let i = 0; i < 60; i++) {
        const items = pool.filter((_, k) => (i * 37 + 11) >> (k % 7) & 1).slice(0, 5), rules: Rules = { join: i % 2 ? "or" : "and", items: items.length ? items : [pool[i % 10]!] };
        const app = here(rules), n = await b.mktCount(brand, { include: [{ rules }], exclude: [] });
        expect([rules, await asked(rules)]).toEqual([rules, app]);
        expect(n.get + Object.values(n.out).reduce((x, y) => x + y, 0)).toBe(app.length);
      }
    }, 60_000);
    it("refuse the same ones, in the same words, wherever they're used", async () => {
      const bad: [Rule, RegExp][] = [
        ...ruleFields(help.fields).flatMap((f) => opsFor(f.type).filter((o) => o.value).map((o): [Rule, RegExp] => [{ field: f.key, op: o.op }, /isn’t finished/])),
        ...["", " ", "0", "1000", "-1", "1.5", "x"].map((value): [Rule, RegExp] => [{ field: "$opened", op: "within", value }, /isn’t finished/]), ...["", "x", "1e5", "1,000", "--1", "1.1234567"].map((value): [Rule, RegExp] => [{ field: "visits", op: "gte", value }, /isn’t finished/]),
        ...["", "2026-02-30", "29/12/2026", "2026-1-1", "today"].map((value): [Rule, RegExp] => [{ field: "joined", op: "is", value }, /isn’t finished/]), ...["", "yes", "TRUE"].map((value): [Rule, RegExp] => [{ field: "member", op: "is", value }, /isn’t finished/]),
        [{ field: "first_name", op: "gte", value: "a" }, /isn’t finished/], [{ field: "visits", op: "contains", value: "1" }, /isn’t finished/], [{ field: "member", op: "empty" }, /isn’t finished/], [{ field: "$opened", op: "is", value: "3" }, /isn’t finished/], [{ field: "$campaign", op: "is", value: String(sent) }, /isn’t finished/], [{ field: "first_name", op: "matches" as never, value: "a" }, /isn’t finished/],
        [{ field: "town", op: "is", value: "x" }, /isn’t here any more/], [{ field: "$everything", op: "within", value: "3" }, /isn’t here any more/], [{ field: "c.email", op: "is", value: "x" }, /isn’t here any more/], [{ field: "email') or true --", op: "is", value: "x" }, /isn’t here any more/], [{ field: "", op: "is", value: "x" }, /isn’t here any more/],
      ];
      const wrong: unknown[] = [];
      for (const [rule, say] of bad) {
        const rules: Rules = { join: "and", items: [rule] };
        const app = (() => { try { matcher(rules, help); return "taken"; } catch (e) { return (e as Error).message; } })(), there = await b.mktCount(brand, { include: [{ everyone: true }], exclude: [{ rules }] }).then(() => "taken", (e: Error) => e.message);
        if (app !== there || !say.test(there)) wrong.push({ ...rule, app, there });
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  });
});
