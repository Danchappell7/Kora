/* ============================================================
   KANBO CRM tests — a stand-in for supabase-js over a Postgres that
   lives in this process (PGlite, with the repo's own migrations in it).
   It asks what PostgREST would ask, as the signed-in person, so row
   level security, grants, triggers and the functions of 0062 (crm_*)
   and 0063 (mkt_*) are the real ones. Nothing here can reach a real database.
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Id } from "../../../supabase/functions/_shared/crm/types";

type Row = Record<string, unknown>;
export interface Pg { query<T = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>; exec(sql: string): Promise<unknown>; close(): Promise<void> }
interface Harness {
  pglitePath(): string; migrationFiles(): string[]; freshDatabase(files: string[]): Promise<Pg>;
  asPerson<T = Row>(pg: Pg, userId: string, sql: string, params?: unknown[]): Promise<T[]>; makeUser(pg: Pg, email: string, first?: string): Promise<string>;
}
type Reply = { data: unknown; error: { code?: string; message: string; details?: string | null } | null; count?: number | null; status: number };
type Handler = { event: string; table: string; filter?: string; run: (p: unknown) => void };

const load = (path: string): Promise<unknown> => import(/* @vite-ignore */ path);
const harness = async () => (await load("/supabase/tests/pglite/harness.ts")) as Harness;
/** Is PGlite on this machine? (It isn't a dependency of the app: see supabase/tests/pglite/README.md.) */
export async function havePglite(): Promise<boolean> {
  try { const fs = (await load("node:fs")) as { existsSync(p: string): boolean }; return fs.existsSync(`${(await harness()).pglitePath()}/dist/index.js`); } catch { return false; }
}

const lit = (v: unknown): string => (v === null || v === undefined ? "null" : `'${(typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`);
const arr = (xs: unknown[]): string => `'{${xs.map((x) => `"${String(x).replace(/(["\\])/g, "\\$1")}"`).join(",").replace(/'/g, "''")}}'`;
const col = (c: string): string => { if (!/^[a-z_]+$/.test(c)) throw new Error(`Not a column: ${c}`); return `"${c}"`; };

export interface LocalDb {
  /** a client signed in as this person */ client(userId: Id): SupabaseClient;
  person(name: string): Promise<Id>;
  workspace(owner: Id, members?: Record<Id, "admin" | "member" | "guest">): Promise<Id>;
  /** straight to the database, past everyone's permissions; `silent`: realtime misses it */ sql<T = Row>(sql: string, silent?: boolean): Promise<T[]>;
  /** requests made, newest last: "select crm_records", "rpc crm_save_records" */ log: string[];
  /** the next requests like this one ("rpc crm_save_records") are done, but their answer never arrives */ loseAnswer(what: string, times?: number): void;
  /** cut the live connection, or say it's back */ connection(status: "CHANNEL_ERROR" | "SUBSCRIBED" | "CLOSED"): void;
  /** the Postgres itself, for a test kit that has its own way of asking */ pg: Pg;
  close(): Promise<void>;
}

export async function localDb(): Promise<LocalDb> {
  const h = await harness();
  const pg = await h.freshDatabase(h.migrationFiles());
  const channels = new Set<{ handlers: Handler[]; status?: (s: string) => void }>();
  const log: string[] = [];
  const lost = new Map<string, number>();

  // what realtime would send: every column of a new row, and only the id of a deleted one
  await pg.exec(`
    create schema rt; create table rt.log (n bigserial primary key, tbl text, event text, new jsonb, old jsonb);
    create function rt.note() returns trigger language plpgsql security definer set search_path = '' as $$ begin
      insert into rt.log (tbl, event, new, old) values (tg_table_name, tg_op, case when tg_op <> 'DELETE' then to_jsonb(new) end, case when tg_op = 'DELETE' then jsonb_strip_nulls(jsonb_build_object('id', to_jsonb(old) -> 'id')) end); return null; end $$;
    do $$ declare t text; begin
      for t in select tablename from pg_publication_tables where pubname = 'supabase_realtime' and (tablename like 'crm\\_%' or tablename in ('tasks', 'workspace_members')) loop
        execute format('create trigger zz_rt after insert or update or delete on public.%I for each row execute function rt.note()', t);
      end loop; end $$;`);
  const deliver = async () => {
    const { rows } = await pg.query<{ tbl: string; event: string; new: Row | null; old: Row | null }>(`with d as (delete from rt.log returning *) select * from d order by n`);
    if (!rows.length) return;
    setTimeout(() => {
      for (const r of rows) for (const c of channels) for (const x of c.handlers) {
        const [, k, v] = /^(\w+)=eq\.(.+)$/.exec(x.filter ?? "") ?? [];
        if (x.table === r.tbl && x.event === r.event && (!k || String((r.new ?? {})[k]) === v)) x.run({ eventType: r.event, table: r.tbl, new: r.new ?? {}, old: r.old ?? {}, errors: null });
      }
    }, 0);
  };

  const ask = async (as: Id, what: string, sql: string, status = 200): Promise<Reply> => {
    log.push(what);
    const gone = (): Reply | null => { const n = lost.get(what) ?? 0; if (!n) return null; lost.set(what, n - 1); return { data: null, error: { message: "TypeError: Failed to fetch", code: "" }, status: 0 }; };
    try {
      const [row] = await h.asPerson<{ j: string | null; n?: number }>(pg, as, sql);
      await deliver();
      return gone() ?? { data: row?.j == null ? null : JSON.parse(row.j), error: null, count: row?.n ?? null, status };
    } catch (e) {
      const x = e as { code?: string; message: string; detail?: string };
      return gone() ?? { data: null, error: { code: x.code, message: x.message, details: x.detail ?? null }, status: x.code === "42501" ? 403 : 400 };
    }
  };

  class Query implements PromiseLike<Reply> {
    private verb: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    private cols = ""; private body: Row = {}; private clash = ""; private where: string[] = []; private by: string[] = []; private window = ""; private one: "" | "single" | "maybe" = ""; private counted = false;
    constructor(private as: Id, private table: string) { col(table); }
    select(cols: string, o: { count?: string; head?: boolean } = {}) { this.cols = cols === "*" ? cols : cols.split(",").map((c) => col(c.trim())).join(", "); this.counted = !!o.head; return this; }
    insert(b: Row) { this.verb = "insert"; this.body = b; return this; }
    update(b: Row) { this.verb = "update"; this.body = b; return this; }
    upsert(b: Row, o: { onConflict: string }) { this.verb = "upsert"; this.body = b; this.clash = o.onConflict.split(",").map(col).join(", "); return this; }
    delete() { this.verb = "delete"; return this; }
    private when(sql: string) { this.where.push(sql); return this; }
    eq(c: string, v: unknown) { return this.when(`t.${col(c)} = ${lit(v)}`); }
    neq(c: string, v: unknown) { return this.when(`t.${col(c)} <> ${lit(v)}`); }
    gt(c: string, v: unknown) { return this.when(`t.${col(c)} > ${lit(v)}`); }
    gte(c: string, v: unknown) { return this.when(`t.${col(c)} >= ${lit(v)}`); }
    lt(c: string, v: unknown) { return this.when(`t.${col(c)} < ${lit(v)}`); }
    is(c: string, _v: null) { return this.when(`t.${col(c)} is null`); }
    not(c: string, op: "is", _v: null) { if (op !== "is") throw new Error(`not(${op})`); return this.when(`t.${col(c)} is not null`); }
    ilike(c: string, v: string) { return this.when(`t.${col(c)} ilike ${lit(v)}`); }
    in(c: string, vs: unknown[]) { return this.when(vs.length ? `t.${col(c)} in (${vs.map(lit).join(", ")})` : "false"); }
    contains(c: string, vs: unknown[]) { return this.when(`t.${col(c)} @> ${arr(vs)}`); }
    /** "a.eq.b,c.cs.{d},e.ilike.\"%f, g%\"": commas inside braces or quotes don't part anything */
    or(q: string) {
      const parts = q.match(/(?:[^,{"]|\{[^}]*\}|"(?:[^"\\]|\\.)*")+/g) ?? [], sql = { eq: "=", cs: "@>", ilike: "ilike" } as const;
      return this.when(`(${parts.map((x) => {
        const m = /^(\w+)\.(eq|cs|ilike)\.([\s\S]+)$/.exec(x); if (!m) throw new Error(`or(${q})`);
        const v = m[3]!.startsWith('"') ? m[3]!.slice(1, -1).replace(/\\(.)/gs, "$1") : m[3]!;
        return `t.${col(m[1]!)} ${sql[m[2] as keyof typeof sql]} ${lit(v)}`;
      }).join(" or ")})`);
    }
    order(c: string, o: { ascending?: boolean } = {}) { this.by.push(`t.${col(c)} ${o.ascending === false ? "desc nulls first" : "asc nulls last"}`); return this; }
    limit(n: number) { this.window = ` limit ${Math.min(n, 1000)}`; return this; }
    range(a: number, b: number) { this.window = ` limit ${b - a + 1} offset ${a}`; return this; }
    single() { this.one = "single"; return this; }
    maybeSingle() { this.one = "maybe"; return this; }
    private sql(): string {
      const t = `public.${col(this.table)}`, where = this.where.length ? ` where ${this.where.join(" and ")}` : "", back = this.cols.split(", ").filter(Boolean).map((c) => `t.${c}`).join(", ") || "1 as done";
      if (this.counted) return `select '[]'::text as j, count(*)::int as n from ${t} t${where}`;
      const names = Object.keys(this.body).map(col), given = `json_populate_record(null::${t}, ${lit(this.body)}::json) x`;
      const inner = {
        select: `select ${back} from ${t} t${where}${this.by.length ? ` order by ${this.by.join(", ")}` : ""}${this.window || " limit 1000"}`,
        insert: `insert into ${t} as t (${names.join(", ")}) select ${names.map((n) => `x.${n}`).join(", ")} from ${given} returning ${back}`,
        upsert: `insert into ${t} as t (${names.join(", ")}) select ${names.map((n) => `x.${n}`).join(", ")} from ${given} on conflict (${this.clash}) do update set ${names.map((n) => `${n} = excluded.${n}`).join(", ")} returning ${back}`,
        update: `update ${t} t set ${names.map((n) => `${n} = x.${n}`).join(", ")} from ${given}${where} returning ${back}`,
        delete: `delete from ${t} t${where} returning ${back}`,
      }[this.verb];
      return `with r as (${inner}) select coalesce(json_agg(r), '[]')::text as j from r`;
    }
    then<A = Reply, B = never>(ok?: ((r: Reply) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
      return ask(this.as, `${this.verb} ${this.table}`, this.sql()).then((r): Reply => {
        if (r.error || !this.one) return r;
        const rows = r.data as Row[];
        if (rows.length === 1 || this.one === "maybe") return { ...r, data: rows[0] ?? null };
        return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }, status: 406 };
      }).then(ok, bad);
    }
  }

  const functions = new Map<string, { names: string[]; types: string[]; needed: number; set: boolean }>();
  for (const f of (await pg.query<{ name: string; names: string[] | null; types: string[]; defaults: number; set: boolean }>(`
    select p.proname as name, p.proargnames as names, p.pronargdefaults::int as defaults, p.proretset as set,
      (select coalesce(array_agg(format_type(u.t, null) order by u.n), '{}') from unnest(p.proargtypes) with ordinality u(t, n)) as types
    from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'crm\\_%' or p.proname like 'mkt\\_%')`)).rows) functions.set(f.name, { names: f.names ?? [], types: f.types, needed: f.types.length - f.defaults, set: f.set });
  const rpc = (as: Id, name: string, args: Row = {}): Promise<Reply> => {
    const f = functions.get(name), given = Object.keys(args).filter((k) => args[k] !== undefined), names = f?.names.slice(0, f.types.length) ?? [];
    if (!f || given.some((k) => !names.includes(k)) || names.slice(0, f.needed).some((k) => !given.includes(k))) {
      return Promise.resolve({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}(${given.join(", ")}) in the schema cache` }, status: 404 });
    }
    const call = `public.${name}(${given.map((k) => { const type = f.types[names.indexOf(k)]!, v = args[k]; return `${k} => ${v === null ? "null" : type.endsWith("[]") ? arr(v as unknown[]) : lit(type === "jsonb" ? JSON.stringify(v) : v)}::${type}`; }).join(", ")})`;
    return ask(as, `rpc ${name}`, f.set ? `select coalesce(json_agg(t), '[]')::text as j from ${call} t` : `select to_json(${call})::text as j`);
  };

  const client = (userId: Id): SupabaseClient => {
    const fake = {
      auth: { getSession: async () => ({ data: { session: { access_token: userId, user: { id: userId } } }, error: null }) },
      from: (t: string) => new Query(userId, t),
      rpc: (name: string, args?: Row) => rpc(userId, name, args),
      channel: () => {
        const c: { handlers: Handler[]; status?: (s: string) => void } = { handlers: [] };
        const ch = {
          on: (_k: string, f: { event: string; table: string; filter?: string }, run: (p: unknown) => void) => { c.handlers.push({ ...f, run }); return ch; },
          subscribe: (cb?: (s: string) => void) => { c.status = cb; channels.add(c); setTimeout(() => cb?.("SUBSCRIBED"), 0); return ch; },
          drop: () => channels.delete(c),
        };
        return ch;
      },
      removeChannel: async (ch: { drop(): void }) => { ch.drop(); return "ok"; },
      storage: {
        from: (bucket: string) => ({
          // (as the real one does it: whoever may only add one never gets it back, and a second by that name is refused)
          upload: async (path: string) => {
            const there = await pg.query(`select 1 from storage.objects where bucket_id = ${lit(bucket)} and name = ${lit(path)}`), { error } = there.rows.length ? { error: { message: "The resource already exists" } } : await ask(userId, "upload", `insert into storage.objects (bucket_id, name) values (${lit(bucket)}, ${lit(path)})`);
            return { data: error ? null : { path }, error };
          },
          remove: async (paths: string[]) => { const r = await ask(userId, "remove", `with r as (delete from storage.objects where bucket_id = ${lit(bucket)} and name in (${paths.map(lit).join(", ")}) returning name) select coalesce(json_agg(r), '[]')::text as j from r`); return { data: r.data, error: r.error }; },
          createSignedUrl: async (path: string) => { const r = await ask(userId, "sign", `select json_agg(name)::text as j from storage.objects where bucket_id = ${lit(bucket)} and name = ${lit(path)}`); return r.data ? { data: { signedUrl: `https://files.example/${path}` }, error: null } : { data: null, error: { message: "Object not found" } }; },
          getPublicUrl: (path: string) => ({ data: { publicUrl: `https://files.example/public/${bucket}/${path}` } }),
        }),
      },
    };
    return fake as unknown as SupabaseClient;
  };

  let made = 0;
  return {
    client, log, pg,
    async person(name) {
      const id = await h.makeUser(pg, `${name.toLowerCase()}.${++made}@people.example`, name);
      await pg.query(`update public.profiles set approved = true, suspended = false where id = '${id}'`);
      return id;
    },
    async workspace(owner, members = {}) {
      const ws = (await pg.query<{ id: string }>(`insert into public.workspaces (name, owner_id) values ('Test ${++made}', '${owner}') returning id::text as id`)).rows[0]!.id;
      for (const [id, role] of Object.entries({ [owner]: "owner", ...members })) {
        await pg.query(`delete from public.workspace_members where workspace_id = '${ws}' and user_id = '${id}'`);
        await pg.query(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select '${ws}', p.id, p.email, p.first_name, '${role}', 'active' from public.profiles p where p.id = '${id}'`);
      }
      return ws;
    },
    async sql<T = Row>(q: string, silent = false) { const { rows } = await pg.query<T>(q); if (silent) await pg.exec("delete from rt.log"); else await deliver(); return rows; },
    loseAnswer(what, times = 1) { lost.set(what, times); },
    connection(status) { for (const c of [...channels]) c.status?.(status); },
    close: () => pg.close(),
  };
}
