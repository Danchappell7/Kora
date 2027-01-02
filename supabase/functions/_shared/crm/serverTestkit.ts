// deno-lint-ignore-file no-explicit-any
// ============================================================
// KANBO CRM server — what its tests run on: the repo's real migrations in
// PGlite, behind a stand-in for supabase-js that asks the way PostgREST does
// (as the service role or as a signed-in person, 1,000 rows at most), and a
// pretend Google and Claude. Tests only; nothing here is deployed or live.
// ============================================================
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../../tests/pglite/harness.ts";
import type { Deps } from "./server.ts";
import type { Sb } from "./serverDb.ts";
import type { Attribute, Id } from "./types.ts";

export const hasPglite = existsSync(pglitePath());
/** The live database's migrations, plus Mail, the CRM and Campaigns, whose triggers sit on the CRM's own tables. */
export const crmDatabase = (): Promise<Pg> => freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050" || f.startsWith("0061") || f.startsWith("0062") || f.startsWith("0063")));

type Any = any;
const lit = (v: unknown): string => {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return `'{${v.map((x) => `"${String(x).replace(/(["\\])/g, "\\$1")}"`).join(",").replace(/'/g, "''")}}'`;
  if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
};
/** "comms->next->>at" → a JSON path; anything else a quoted column. */
const column = (c: string): string => { const [head, ...rest] = c.split(/(->>?)/); return `"${head}"${rest.map((x) => (x.startsWith("->") ? x : `'${x}'`)).join("")}`; };
const OPS: Record<string, string> = { eq: "=", neq: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };

class Query implements PromiseLike<{ data: Any; error: Any }> {
  private cols = "*"; private wheres: string[] = []; private orders: string[] = []; private max = 1000; private skip = 0;
  private write: { kind: "insert" | "update" | "delete" | "upsert"; rows?: Any[]; conflict?: string; ignore?: boolean } | null = null;
  private returning = false; private one: "single" | "maybe" | null = null; private counted = false; private head = false;
  /** what's asked, as supabase-js writes it in the request's address */
  private address = new URLSearchParams();
  constructor(private table: string, private go: (sql: string) => Promise<Any[]>) {}
  select(cols = "*", o: { count?: "exact"; head?: boolean } = {}) { this.cols = cols; this.address.set("select", cols); this.returning = true; this.counted ||= !!o.count; this.head = !!o.head; return this; }
  insert(r: Any) { this.write = { kind: "insert", rows: Array.isArray(r) ? r : [r] }; return this; }
  upsert(r: Any, o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) { this.write = { kind: "upsert", rows: Array.isArray(r) ? r : [r], conflict: o.onConflict, ignore: o.ignoreDuplicates }; return this; }
  update(r: Any, o: { count?: "exact" } = {}) { this.write = { kind: "update", rows: [r] }; this.counted = !!o.count; return this; }
  delete() { this.write = { kind: "delete" }; return this; }
  private cond(c: string, op: string, v: unknown) { this.address.append(c, `${op}.${v}`); this.wheres.push(`${column(c)} ${OPS[op]} ${lit(v)}`); return this; }
  // PostgREST takes eq(…, null) for the word "null", which matches nothing: is() is the one that finds it
  eq(c: string, v: unknown) { if (v === null || v === undefined) throw new Error(`eq(${c}, ${v}): use is()`); return this.cond(c, "eq", v); }
  neq(c: string, v: unknown) { return this.cond(c, "neq", v); }
  lt(c: string, v: unknown) { return this.cond(c, "lt", v); }
  lte(c: string, v: unknown) { return this.cond(c, "lte", v); }
  like(c: string, v: string) { this.wheres.push(`${column(c)} like ${lit(v)}`); return this; }
  ilike(c: string, v: string) { this.wheres.push(`${column(c)} ilike ${lit(v)}`); return this; }
  gt(c: string, v: unknown) { return this.cond(c, "gt", v); }
  gte(c: string, v: unknown) { return this.cond(c, "gte", v); }
  in(c: string, vs: unknown[]) { this.address.append(c, `in.(${vs.map((v) => (/[,()]/.test(String(v)) ? `"${v}"` : v)).join(",")})`); this.wheres.push(vs.length ? `${column(c)} in (${vs.map(lit).join(",")})` : "false"); return this; }
  is(c: string, v: null | boolean) { this.wheres.push(`${column(c)} is ${v}`); return this; }
  not(c: string, op: string, v: unknown) { this.address.append(c, `not.${op}.${v}`); if (op === "in") { this.wheres.push(`${column(c)} not in (${String(v).slice(1, -1).split(",").map(lit).join(",")})`); return this; } if (op !== "is") throw new Error(`not.${op}`); this.wheres.push(`${column(c)} is not ${v}`); return this; }
  contains(c: string, v: unknown) { this.wheres.push(`${column(c)} @> ${lit(v)}`); return this; }
  or(s: string) {
    this.address.append("or", `(${s})`);
    this.wheres.push(`(${s.split(",").map((p) => {
      const [c, op, ...rest] = p.split("."), v = rest.join(".");
      if (op === "is") return `${column(c)} is ${v}`;
      if (!OPS[op]) throw new Error(`or: ${p}`);
      return `${column(c)} ${OPS[op]} ${lit(v)}`;
    }).join(" or ")})`);
    return this;
  }
  order(c: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) { this.orders.push(`${column(c)} ${o.ascending === false ? "desc" : "asc"}${o.nullsFirst === undefined ? "" : o.nullsFirst ? " nulls first" : " nulls last"}`); return this; }
  limit(n: number) { this.max = Math.min(1000, n); return this; }
  range(a: number, b: number) { this.skip = a; this.max = Math.min(1000, b - a + 1); return this; }
  single() { this.one = "single"; return this; }
  maybeSingle() { this.one = "maybe"; return this; }
  private sql(): string {
    const t = `public."${this.table}"`, where = this.wheres.length ? ` where ${this.wheres.join(" and ")}` : "";
    const cols = this.cols === "*" ? "*" : this.cols.split(",").map((c) => { const p = c.trim(); return p.includes("->") ? `${column(p)} as "${p.split(/->>?/).pop()}"` : column(p); }).join(",");        // (a path is called by its last part)
    const w = this.write;
    if (!w) return `select ${cols} from ${t}${where}${this.orders.length ? ` order by ${this.orders.join(",")}` : ""} limit ${this.max} offset ${this.skip}`;
    const back = ` returning ${this.returning ? cols : "1 as ok"}`;
    if (w.kind === "delete") return `delete from ${t}${where}${back}`;
    const keys = [...new Set(w.rows!.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))], names = keys.map((k) => `"${k}"`).join(",");
    if (w.kind === "update") return `update ${t} set ${keys.length > 1 ? `(${names}) = (select ${names}` : `${names} = (select ${names}`} from jsonb_populate_record(null::${t}, ${lit(w.rows![0])}::jsonb))${where}${back}`;
    const json = `'${JSON.stringify(w.rows).replace(/'/g, "''")}'::jsonb`;
    const conflict = w.kind === "insert" ? "" : ` on conflict (${w.conflict}) do ${w.ignore ? "nothing" : `update set ${keys.map((k) => `"${k}" = excluded."${k}"`).join(",")}`}`;
    return `insert into ${t} (${names}) select ${names} from jsonb_populate_recordset(null::${t}, ${json})${conflict}${back}`;
  }
  private async run(): Promise<{ data: Any; error: Any; count?: number }> {
    // live, the answer to an address of 15,000 characters never arrives, however often it's asked for (one of 7,200 does): see wordChunks()
    if (this.address.toString().length > 7000) return { data: null, error: { message: "TypeError: error sending request", details: "", hint: "", code: "" } };
    try {
      if (this.counted) {
        // how many there are in all, or were changed, whatever a page holds
        const n = this.write ? (await this.go(this.sql())).length : Number((await this.go(`select count(*)::int as n from public."${this.table}"${this.wheres.length ? ` where ${this.wheres.join(" and ")}` : ""}`))[0].n);
        if (this.write || this.head) return { data: null, error: null, count: n };
        return { data: (await this.go(this.sql())).map(plain), error: null, count: n };
      }
      const rows = (await this.go(this.sql())).map(plain);
      if (this.write && !this.returning) return { data: null, error: null };
      if (!this.one) return { data: rows, error: null };
      if (rows.length === 1) return { data: rows[0], error: null };
      return rows.length === 0 && this.one === "maybe" ? { data: null, error: null } : { data: null, error: { code: "PGRST116", message: `${rows.length} rows` } };
    } catch (e) { return { data: null, error: pgError(e) }; }
  }
  then<A, B>(ok?: ((v: { data: Any; error: Any }) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null): Promise<A | B> { return this.run().then(ok, no) as Promise<A | B>; }
}
const pgError = (e: Any) => ({ code: e.code, message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
/** as JSON would bring it: dates are text, ints that Postgres calls bigint are numbers */
const plain = (r: Any): Any => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? (v.toISOString()) : typeof v === "bigint" ? Number(v) : v]));

/** supabase-js, as this file's tests need it. `as`: a person's id, or null for the service role. */
export function client(pg: Pg, as: Id | null): Sb & { calls: string[] } {
  const calls: string[] = [];
  const claims = JSON.stringify(as ? { sub: as, role: "authenticated" } : { role: "service_role" });
  const go = (sql: string) => {
    calls.push(sql);
    return pg.transaction(async (t) => {
      await t.query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)", [as ? "authenticated" : "service_role", claims]);
      return (await t.query<Any>(sql)).rows;
    });
  };
  return {
    calls,
    from: (table: string) => new Query(table, go),
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      try {
        const [f] = (await pg.query<{ names: string[]; types: string[]; set: boolean; ret: string }>("select proargnames as names, proargtypes::oid[]::regtype[]::text[] as types, proretset as set, prorettype::regtype::text as ret from pg_proc where pronamespace = 'public'::regnamespace and proname = $1", [fn])).rows;
        if (!f) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}` } };
        const unknown = Object.keys(args).filter((k) => !f.names.includes(k));
        if (unknown.length) return { data: null, error: { code: "PGRST202", message: `${fn} has no ${unknown.join(", ")}` } };
        const call = `public.${fn}(${Object.entries(args).map(([k, v]) => { const type = f.types[f.names.indexOf(k)]; return `${k} => ${v === null || v === undefined ? "null" : type === "jsonb" ? `'${JSON.stringify(v).replace(/'/g, "''")}'` : lit(v)}::${type}`; }).join(", ")})`;
        const rows = await go(f.set ? `select * from ${call}` : `select ${call} as v`);
        return { data: f.set ? rows.map(plain) : f.ret === "void" ? null : plain(rows[0]).v, error: null };
      } catch (e) { return { data: null, error: pgError(e) }; }
    },
  } as Any;
}

// ---------- a pretend Google ----------
export interface FakeMail { id: string; threadId: string; labels: string[]; at: number; headers: Record<string, string>; text: string; n: number }
let mails = 0;
const hex = (n: number) => `18f${n.toString(16).padStart(13, "0")}`;
export class FakeMailbox {
  mails: FakeMail[] = []; n = 100; events: Any[] = [];
  /** what the next calls to send do: a status to answer with, or "vanish" (sent, but the answer never arrives) */
  sendFails: (number | "vanish")[] = []; sends = 0;
  constructor(readonly address: string, readonly token: string) {}
  add(m: { from: string; to: string; cc?: string; subject?: string; at?: Date; messageId?: string; threadId?: string; labels?: string[]; headers?: Record<string, string>; text?: string }): FakeMail {
    const n = ++mails, id = hex(n);
    const out: FakeMail = {
      id, threadId: m.threadId ?? id, labels: m.labels ?? (m.from.includes(this.address) ? ["SENT"] : ["INBOX"]), at: (m.at ?? new Date()).getTime(), n: ++this.n, text: m.text ?? "The words of the email",
      headers: { From: m.from, To: m.to, ...(m.cc ? { Cc: m.cc } : {}), Subject: m.subject ?? "Hello", "Message-ID": m.messageId ?? `<${n}@mail.test>`, ...m.headers },
    };
    this.mails.push(out);
    return out;
  }
  private json(m: FakeMail, full: boolean) {
    const headers = Object.entries(m.headers).map(([name, value]) => ({ name, value }));
    return { id: m.id, threadId: m.threadId, labelIds: m.labels, internalDate: String(m.at), payload: full ? { mimeType: "text/plain", headers, body: { data: Buffer.from(m.text).toString("base64url"), size: m.text.length } } : { headers } };
  }
  answer(path: string, q: URLSearchParams, body: Any): { status: number; body: Any } {
    if (path === "/profile") return { status: 200, body: { emailAddress: this.address, historyId: String(this.n) } };
    if (path === "/messages") {
      const s = q.get("q") ?? "", after = Number(/after:(\d+)/.exec(s)?.[1] ?? 0) * 1000, who = [...s.matchAll(/[\w.+-]+@[\w.-]+|(?:from|to|cc):\(?([\w.-]+\.\w+)/g)].map((x) => x[0].replace(/^(from|to|cc):\(?/, "").toLowerCase());
      const hits = this.mails.filter((m) => m.at >= after && (!/in:sent/.test(s) || m.labels.includes("SENT")) && (!who.length || who.some((w) => `${m.headers.From} ${m.headers.To} ${m.headers.Cc ?? ""}`.toLowerCase().includes(w)))).sort((a, b) => b.at - a.at);
      const from = Number(q.get("pageToken") ?? 0), size = Number(q.get("maxResults") ?? 100);
      return { status: 200, body: { messages: hits.slice(from, from + size).map((m) => ({ id: m.id })), ...(hits.length > from + size ? { nextPageToken: String(from + size) } : {}) } };
    }
    if (path === "/history") return { status: 200, body: { history: this.mails.filter((m) => m.n > Number(q.get("startHistoryId"))).map((m) => ({ messagesAdded: [{ message: { id: m.id } }] })), historyId: String(this.n) } };
    if (path === "/messages/send") {
      this.sends++;
      const fails = this.sendFails.shift();
      if (typeof fails === "number") return { status: fails, body: { error: {} } };
      const raw = Buffer.from(body.raw, "base64url").toString(), [head, ...rest] = raw.split("\r\n\r\n");
      const headers = Object.fromEntries(head.replace(/\r\n[ \t]+/g, " ").split("\r\n").map((l: string) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
      const text = Buffer.from(rest.join("\r\n\r\n"), "base64").toString();
      const m = this.add({ from: headers.From, to: headers.To ?? "", cc: headers.Cc, subject: headers.Subject, labels: ["SENT"], threadId: body.threadId, headers, messageId: headers["Message-ID"] ?? undefined, text, at: new Date(now()) });
      if (fails === "vanish") return { status: 0, body: null };
      return { status: 200, body: { id: m.id, threadId: m.threadId } };
    }
    const one = /^\/(messages|threads)\/(\w+)$/.exec(path);
    if (one?.[1] === "messages") { const m = this.mails.find((x) => x.id === one[2]); return m ? { status: 200, body: this.json(m, false) } : { status: 404, body: {} }; }
    if (one) { const ms = this.mails.filter((x) => x.threadId === one[2]); return ms.length ? { status: 200, body: { id: one[2], messages: ms.map((m) => this.json(m, true)) } } : { status: 404, body: {} }; }
    return { status: 404, body: {} };
  }
}
let now = () => Date.now(), tokens = 0;
/** What Claude answers: words, calls to tools, or its blocks as they come (a web search's results, citations) */
export type Said = string | { tools: { name: string; input: Any }[] } | { content: Any[]; stop?: string; container?: { id: string } };

/** The world outside: Google by token, Claude by script, and any website given. */
export class World {
  time = Date.now();
  boxes = new Map<string, FakeMailbox>();
  /** Claude's next answers: text, tool calls, or a function of what it was sent */
  claude: (Said | ((body: Any) => Said))[] = [];
  asked: Any[] = [];
  sites: Record<string, { status?: number; type?: string; body: string }> = {};
  slack: Any[] = [];
  /** Kanbo's own emails, through Resend */
  emails: Any[] = [];
  /** files taken out of storage */
  removed: string[] = [];
  jobs: Promise<unknown>[] = [];
  /** waits, over when settle() is called */
  asleep: (() => void)[] = [];
  warnings: string[] = [];
  requests: string[] = [];
  constructor() { now = () => this.time; }
  pass(ms: number) { this.time += ms; }
  box(address: string): FakeMailbox { const b = new FakeMailbox(address, `token-${++tokens}`); this.boxes.set(b.token, b); return b; }
  fetch = (async (input: Any, init: Any = {}) => {
    const url = new URL(String(input)), sent = init.body?.text ? await init.body.text() : init.body, body = sent && typeof sent === "string" ? safeJson(sent) : null;
    const headers = new Headers(init.headers ?? {});
    this.requests.push(`${init.method ?? "GET"} ${url.origin}${url.pathname}`);
    const reply = (status: number, b: unknown, type = "application/json") => new Response(typeof b === "string" ? b : JSON.stringify(b), { status, headers: { "Content-Type": type } });
    if (url.hostname === "api.anthropic.com") {
      this.asked.push(body);
      const next = this.claude.shift();
      if (next === undefined) throw new Error("Claude wasn't expected to be asked");
      const said = typeof next === "function" ? next(body) : next;
      if (typeof said !== "string" && "content" in said) return reply(200, { id: "msg", type: "message", role: "assistant", model: body.model, content: said.content, stop_reason: said.stop ?? "end_turn", ...(said.container ? { container: said.container } : {}), usage: { input_tokens: 1, output_tokens: 1 } });
      const content = typeof said === "string" ? [{ type: "text", text: said }] : said.tools.map((t, i) => ({ type: "tool_use", id: `toolu_${this.asked.length}_${i}`, name: t.name, input: t.input }));
      return reply(200, { id: "msg", type: "message", role: "assistant", model: body.model, content, stop_reason: typeof said === "string" ? "end_turn" : "tool_use", usage: { input_tokens: 1, output_tokens: 1 } });
    }
    const box = this.boxes.get((headers.get("Authorization") ?? "").replace("Bearer ", ""));
    if (url.hostname === "gmail.googleapis.com") {
      if (!box) return reply(401, {});
      const out = box.answer(url.pathname.replace("/gmail/v1/users/me", ""), url.searchParams, body);
      if (out.status === 0) throw new TypeError("connection reset");
      return reply(out.status, out.body);
    }
    if (url.hostname === "www.googleapis.com") {
      if (!box) return reply(401, {});
      const from = Date.parse(url.searchParams.get("timeMin")!), to = Date.parse(url.searchParams.get("timeMax")!), since = url.searchParams.get("updatedMin");
      return reply(200, { items: box.events.filter((e) => { const t = Date.parse(e.start.dateTime); return t >= from && t <= to && (!since || Date.parse(e.updated ?? e.created) >= Date.parse(since)); }) });
    }
    if (url.hostname === "api.resend.com") {
      const key = headers.get("Idempotency-Key") ?? "";
      if (!this.emails.some((e) => e.key === key)) this.emails.push({ ...body, key });
      return reply(200, { id: "re_1" });
    }
    if (url.hostname === "hooks.slack.com") { this.slack.push(body); return reply(200, "ok", "text/plain"); }
    const site = this.sites[`${url.origin}${url.pathname}`] ?? this.sites[url.href];
    return site ? reply(site.status ?? 200, site.body, site.type ?? "text/html") : reply(404, "Not found", "text/plain");
  }) as typeof fetch;
  deps(pg: Pg): Deps {
    return {
      admin: Object.assign(client(pg, null), { storage: { from: (bucket: string) => ({ list: async () => ({ data: [], error: null }), remove: async (paths: string[]) => { this.removed.push(...paths.map((p) => `${bucket}/${p}`)); return { error: null }; } }) } }), now: () => new Date(this.time), fetch: this.fetch, sleep: (ms) => new Promise((wake) => { this.asleep.push(() => { this.time += ms; wake(); }); }),
      background: (work) => { this.jobs.push(work); }, warn: (what, detail) => { this.warnings.push(`${what}${detail ? ` (${detail})` : ""}`); },
      net: { resolve: async (host) => (host.endsWith(".internal") ? ["10.0.0.7"] : ["93.184.216.34"]), net: null, fetch: this.fetch, blockedHosts: ["ref.supabase.co"] },
      env: {
        appUrl: "https://www.kanbo.co.uk", functionUrl: "https://ref.supabase.co/functions/v1/crm", google: { clientId: "id", clientSecret: "secret" }, microsoft: { clientId: "", clientSecret: "" },
        mail: { key: "re_test", from: "Kanbo <hello@kanbo.test>" },
        ai: { key: "sk-test", model: "claude-sonnet-5-6", dailyLimit: 200 }, signingKey: "a-signing-key-for-tests-only-0123456789",
      },
    };
  }
  /** wait for everything started in the background */
  async settle(): Promise<void> {
    while (this.jobs.length) {
      let over = false;
      const all = Promise.all(this.jobs.splice(0)).finally(() => { over = true; });
      while (!over) { this.asleep.splice(0).forEach((wake) => wake()); await new Promise((r) => setTimeout(r, 1)); }
      await all;
    }
  }
}
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return s; } };

// ---------- a workspace ----------
export interface Team { ws: Id; people: Record<string, Id>; attrs: Attribute[]; attr(object: string, slug: string): Id; object(slug: string): Id }
let teams = 0;
/** A workspace with the CRM set up and these people in it: { ann: "owner", bob: "member" }. */
export async function team(pg: Pg, roles: Record<string, "owner" | "admin" | "member" | "guest">): Promise<Team> {
  const n = ++teams, people: Record<string, Id> = {};
  for (const name of Object.keys(roles)) {
    const id = people[name] = await makeUser(pg, `${name}@studio${n}.test`, name);
    await pg.query("update public.profiles set approved = true, suspended = false, first_name = $2, last_name = 'Test' where id = $1::uuid", [id, name[0].toUpperCase() + name.slice(1)]);
  }
  const owner = people[Object.entries(roles).find(([, r]) => r === "owner")![0]];
  const ws = (await pg.query<{ id: Id }>("insert into public.workspaces (name, owner_id) values ($1, $2::uuid) returning id::text as id", [`Studio ${n}`, owner])).rows[0].id;
  for (const [name, role] of Object.entries(roles)) {
    await pg.query("delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid", [ws, people[name]]);
    await pg.query("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, $3, $4, $5, 'active')", [ws, people[name], `${name}@studio${n}.test`, `${name[0].toUpperCase()}${name.slice(1)} Test`, role]);
  }
  const { error } = await client(pg, owner).rpc("crm_start", { p_ws: ws });
  if (error) throw new Error(error.message);
  const attrs = (await pg.query<Any>("select a.id::text as id, a.slug, a.type, a.object_id::text as \"objectId\", o.slug as object from public.crm_attributes a join public.crm_objects o on o.id = a.object_id where a.workspace_id = $1::uuid", [ws])).rows;
  return {
    ws, people, attrs,
    attr: (object, slug) => attrs.find((a: Any) => a.object === object && a.slug === slug)!.id,
    object: (slug) => attrs.find((a: Any) => a.object === slug)!.objectId,
  };
}
/** Connect someone's Gmail and calendar to Kanbo, the way Mail does. Returns the mail account's id. */
export async function connect(pg: Pg, userId: Id, box: FakeMailbox): Promise<Id> {
  const expires = new Date(Date.now() + 400 * 86_400_000).toISOString();
  await pg.query("insert into public.calendar_connections (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', $4)", [userId, box.address, box.token, expires]);
  return (await pg.query<{ id: Id }>("insert into public.mail_accounts (user_id, provider, account_email, access_token, refresh_token, expires_at) values ($1::uuid, 'google', $2, $3, 'r', $4) returning id::text as id", [userId, box.address, box.token, expires])).rows[0].id;
}
