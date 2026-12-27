import { describe, expect, it } from "vitest";
import { LIST_TEMPLATES, templateAttributes, templateViews } from "./listTemplates";
import { SEED } from "./seed";
import { OPTION_COLORS } from "./types";

describe("list templates", () => {
  it("are ten, each on an object every workspace has, with stages and an end", () => {
    expect(LIST_TEMPLATES).toHaveLength(10);
    expect(new Set(LIST_TEMPLATES.map((t) => t.id)).size).toBe(10);
    for (const t of LIST_TEMPLATES) {
      expect(SEED.some((o) => o.slug === t.object), t.id).toBe(true);
      const status = t.attributes.find((a) => a.type === "status");
      const options = status?.config?.options ?? [];
      expect(options.length, t.id).toBeGreaterThanOrEqual(3);
      expect(options.some((o) => o.outcome === "won"), `${t.id} can be finished`).toBe(true);
      expect(new Set(options.map((o) => o.id)).size).toBe(options.length);
      expect(new Set(t.attributes.map((a) => a.slug)).size, `${t.id} slugs`).toBe(t.attributes.length);
      for (const a of t.attributes) for (const o of a.config?.options ?? []) expect(OPTION_COLORS).toContain(o.color);
    }
  });
  it("say it in plain words: no em dashes, no other product's name", () => {
    expect(JSON.stringify(LIST_TEMPLATES)).not.toMatch(/\u2014|attio|hubspot|salesforce|oops/i);
  });
  it("leave out a link to an object that isn't there, and keep money in the workspace's currency", () => {
    for (const t of LIST_TEMPLATES) {
      const none = templateAttributes(t, () => undefined, "EUR");
      expect(none.some((a) => a.type === "record")).toBe(false);
      for (const a of none) if (a.type === "currency") expect(a.config?.currency).toBe("EUR");
      const all = templateAttributes(t, (s) => `id-${s}`, "GBP");
      expect(all).toHaveLength(t.attributes.length);
      for (const a of all) if (a.type === "record") expect(a.config?.objects?.every((o) => o.startsWith("id-"))).toBe(true);
    }
  });
  it("make views that only point at attributes the list has", () => {
    for (const t of LIST_TEMPLATES) {
      const have = new Set(t.attributes.map((a) => a.slug));
      const views = templateViews(t, (slug) => (have.has(slug) ? `a:${slug}` : undefined));
      expect(views.length, t.id).toBeGreaterThan(0);
      expect(views.some((v) => v.kind === "board" && v.config.groupBy), `${t.id} has a board`).toBe(true);
      const refs = JSON.stringify(views).match(/"attr":"[^"]+"/g) ?? [];
      for (const r of refs) expect(r, t.id).toMatch(/"attr":"(\$|a:)/);
      expect(JSON.stringify(views)).not.toContain("undefined");
    }
  });
});
