// ============================================================
// KANBO CRM — the model every workspace starts with, in one place
// twice: SEED here (the demo) and crm_seed() in 0062 (the database).
// They can't drift, and the model has to hold together.
// ============================================================
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SEED, seedViewConfig, type SeedAttribute } from "./seed.ts";

const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/0062_crm.sql"), "utf8");
const inDatabase = (): unknown => {
  const part = sql.slice(sql.indexOf("-- crm_seed:begin"), sql.indexOf("-- crm_seed:end"));
  const m = /\$json\$([\s\S]*?)\$json\$/.exec(part);
  if (!m) throw new Error("no crm_seed() in 0062");
  return JSON.parse(m[1]!);
};
const bySlug = new Map(SEED.map((o) => [o.slug, o]));
const find = (path: string): SeedAttribute | undefined => { const [o, a] = path.split("."); return bySlug.get(o!)?.attributes.find((x) => x.slug === a); };

describe("the starting model", () => {
  it("is the same in the database (if not: node scripts/crm-seed-sql.mjs)", () => {
    expect(inDatabase()).toEqual(JSON.parse(JSON.stringify(SEED)));
  });

  it("has the five standard objects, People, Companies and Deals switched on", () => {
    expect(SEED.map((o) => o.slug)).toEqual(expect.arrayContaining(["people", "companies", "deals", "users", "workspaces"]));
    expect(SEED.filter((o) => o.enabled).map((o) => o.slug).sort()).toEqual(["companies", "deals", "people"]);
  });

  it("names things once, in slugs the database takes", () => {
    expect(new Set(SEED.map((o) => o.slug)).size).toBe(SEED.length);
    for (const o of SEED) {
      expect(o.slug).toMatch(/^[a-z0-9_]{1,64}$/);
      const slugs = o.attributes.map((a) => a.slug);
      expect(new Set(slugs).size, o.slug).toBe(slugs.length);
      for (const a of o.attributes) { expect(a.slug).toMatch(/^[a-z0-9_]{1,64}$/); expect(a.title.trim()).toBe(a.title); }
      expect(o.attributes.some((a) => a.slug === "name"), `${o.slug} has a name`).toBe(true);
    }
  });

  it("has relationships that point back at each other", () => {
    let pairs = 0;
    for (const o of SEED) for (const a of o.attributes) {
      if (a.type !== "record") continue;
      const objects = a.config?.objects ?? [];
      for (const s of objects) expect(bySlug.has(s), `${o.slug}.${a.slug} → ${s}`).toBe(true);
      if (!a.config?.inverse) continue;
      const back = find(a.config.inverse);
      expect(objects, `${o.slug}.${a.slug}`).toEqual([a.config.inverse.split(".")[0]]);
      expect(back?.type).toBe("record");
      expect(back?.config?.objects).toEqual([o.slug]);
      expect(back?.config?.inverse).toBe(`${o.slug}.${a.slug}`);
      pairs++;
    }
    expect(pairs).toBeGreaterThanOrEqual(6);
  });

  it("has options with their own ids", () => {
    for (const o of SEED) for (const a of o.attributes) {
      const ids = (a.config?.options ?? []).map((x) => x.id);
      expect(new Set(ids).size, `${o.slug}.${a.slug}`).toBe(ids.length);
      if (a.type === "select" || a.type === "status") for (const x of a.config?.options ?? []) expect(x.title.trim()).not.toBe("");
      if (a.unique) expect(["text", "number", "email", "phone", "domain", "url"]).toContain(a.type);
    }
  });

  it("opens on views whose every column, sort and filter is there", () => {
    for (const o of SEED) {
      expect(o.views.length, o.slug).toBeGreaterThan(0);
      for (const v of o.views) {
        const used: string[] = [];
        const c = seedViewConfig(v, (slug) => { used.push(slug); return `id-${slug}`; });
        for (const slug of used) expect(o.attributes.some((a) => a.slug === slug), `${o.slug} · ${v.name}: ${slug}`).toBe(true);
        expect(JSON.stringify(c)).not.toContain("undefined");
        if (v.kind === "board") { const by = c.groupBy?.attr.replace(/^id-/, ""); expect(["status", "select"]).toContain(o.attributes.find((a) => a.slug === by)?.type); }
      }
    }
  });
});
