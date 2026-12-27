// ============================================================
// KANBO — what the CRM API's and connector's tests run on: the repo's real
// migrations in PGlite, and the API's own db.ts contract over it (as the
// person, with RLS, the key's workspace, and READ ONLY for GETs and read
// keys). Tests only; nothing here is deployed.
// ============================================================
import { freshDatabase, makeUser, migrationFiles, WITH_USER_SQL, type Pg } from "../../../tests/pglite/harness.ts";
import { crmDatabase, hasPglite } from "../crm/serverTestkit.ts";
import { handleApiRequest, type ApiDeps } from "./pipeline.ts";
import type { ApiPrincipal, Tx, UserDb } from "./types.ts";

export { crmDatabase, freshDatabase, hasPglite, makeUser, migrationFiles, type Pg };
/** The live database before the CRM's migration. */
export const oldDatabase = (): Promise<Pg> => freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0050"));

export const APP = "https://kanbo.test";
export const API = "https://api.test/functions/v1/api/v1";

/** The answer of every statement, and the statements themselves, for the tests that count them. */
export function userDb(pg: Pg, log?: string[]): UserDb & { service: Tx } {
  const tx = (t: Pick<Pg, "query">): Tx => ({
    query: async <T,>(text: string, params: readonly unknown[] = []) => { log?.push(text); return (await t.query<T>(text, params as unknown[])).rows; },
  });
  // db.ts's savepoint: what fails in it is undone, and the transaction carries on
  const inTx = (t: Pick<Pg, "query">): Tx => ({
    ...tx(t),
    savepoint: async (fn) => {
      await t.query("savepoint tk");
      try { const r = await fn(inTx(t)); await t.query("release savepoint tk"); return r; } catch (e) { await t.query("rollback to savepoint tk"); throw e; }
    },
  });
  return {
    service: tx(pg),
    withUser: (scope, fn) => pg.transaction(async (t) => {
      if (scope.readOnly) await t.query("set transaction read only");
      await t.query(WITH_USER_SQL, [JSON.stringify({ sub: scope.userId, role: "authenticated" }), scope.workspaceId ?? ""]);
      return await fn(inTx(t));
    }),
  };
}

// deno-lint-ignore no-explicit-any
export interface Answer { status: number; body: any; headers: Headers }
let keys = 0;
export const keyFor = (userId: string, o: { workspaceId?: string | null; access?: "read" | "write" } = {}): ApiPrincipal =>
  ({ keyId: `00000000-0000-4000-8000-${String(++keys).padStart(12, "0")}`, userId, workspaceId: o.workspaceId ?? null, access: o.access ?? "write" });

/** A caller of the API holding this key. */
export function caller(db: UserDb & { service: Tx }, principal: ApiPrincipal) {
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const deps: ApiDeps = { db, service: db.service, verify: () => Promise.reject(new Error("not used")), appUrl: APP, apiBase: API, principal, rate: { max: 100_000 }, log: (level, message, extra) => { if (level === "error") console.error(message, extra); } };
    const res = await handleApiRequest(new Request(API + path, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), deps);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };
}
export const query = (o: Record<string, unknown>) => `?${new URLSearchParams(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]))}`;
