// @vitest-environment node
/* KANBO CRM — whether Campaigns is on is marked on the CRM's settings (0063, mkt_trg_mark), so a page asks about it only where it is, and hears at once when that changes. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { havePglite, localDb, type LocalDb } from "./localPostgres";
import { createSupabaseBackend } from "./supabaseBackend";
import undo from "../../../supabase/rollback/0063_campaigns_undo.sql?raw";

describe.skipIf(!(await havePglite()))("Campaigns' mark on the CRM's settings", () => {
  let db: LocalDb, owner: string, mate: string, ws: string;
  beforeAll(async () => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 })); db = await localDb(); owner = await db.person("Olive"); mate = await db.person("Theo"); ws = await db.workspace(owner, { [mate]: "member" }); }, 120_000);
  afterAll(async () => { vi.unstubAllGlobals(); await db?.close(); });
  const page = (who: string) => createSupabaseBackend(db.client(who)), asks = () => db.log.filter((l) => l === "select mkt_settings").length;
  const mark = async (w = ws) => (await db.sql<{ campaigns: boolean }>(`select campaigns from public.crm_settings where workspace_id = '${w}'`))[0]?.campaigns;
  const on = (w = ws, enabled = true) => db.sql(`insert into public.mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap) values ('${w}', ${enabled}, 50000, 60000) on conflict (workspace_id) do update set enabled = excluded.enabled`);

  it("nobody asks where it's off; every open page hears that it's on, who may use it, and that it's off again", async () => {
    const b = page(owner), t = page(mate), heard: string[] = [];
    expect((await b.boot(ws)).campaigns).toBe(false); expect((await t.boot(ws)).campaigns).toBe(false); expect(asks()).toBe(0);
    const off = b.subscribe(ws, (e) => { heard.push(e.type); }); await new Promise((r) => setTimeout(r, 50)); heard.length = 0;
    await on(); await vi.waitFor(() => expect(heard).toContain("schema"));
    expect((await b.boot(ws)).campaigns).toBe(true); expect((await t.boot(ws)).campaigns).toBe(false); expect(asks()).toBe(2);
    heard.length = 0; await db.sql(`update public.mkt_settings set writers = '{${mate}}' where workspace_id = '${ws}'`); await vi.waitFor(() => expect(heard).toContain("schema"));
    expect((await t.boot(ws)).campaigns).toBe(true);
    heard.length = 0; await on(ws, false); await vi.waitFor(() => expect(heard).toContain("schema"));
    expect(await mark()).toBe(false); expect((await b.boot(ws)).campaigns).toBe(false); off();
  });
  it("isn't anybody's to write by hand", async () => {
    await page(owner).boot(ws);
    const r = await db.client(owner).from("crm_settings").update({ campaigns: true, currency: "EUR" }).eq("workspace_id", ws).select("campaigns,currency");
    expect(r).toMatchObject({ error: null, data: [{ campaigns: false, currency: "EUR" }] });
  });
  it("is there for a workspace that opens its CRM only after it was switched on", async () => {
    const later = await db.workspace(owner); await on(later); expect(await mark(later)).toBeUndefined();
    expect((await page(owner).boot(later)).campaigns).toBe(true); expect(await mark(later)).toBe(true);
  });
  it("goes with the undo, and the CRM opens as it did", async () => {
    await on(); await db.pg.exec(undo);
    expect(await db.sql("select 1 from information_schema.columns where table_schema = 'public' and table_name = 'crm_settings' and column_name = 'campaigns'")).toEqual([]);
    expect(await db.sql("select 1 from pg_trigger where tgname = 'mkt_mark'")).toEqual([]);
    const b = page(owner); expect((await b.boot(ws)).campaigns).toBe(false); expect(await b.saveSettings({ currency: "GBP" })).toMatchObject({ currency: "GBP" });
  });
});
