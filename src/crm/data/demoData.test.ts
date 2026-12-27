/* The demo workspace: enough of everything, nothing real, and consistent with its own rules. */
import { describe, expect, it } from "vitest";
import { createDemoBackend } from "./demoBackend";
import { DemoDb } from "./demoDb";

const load = () => { const b = createDemoBackend({ quiet: true }); const boot = b.bootSync("ws-foundrise"); return { b, boot, s: b.space }; };

describe("the demo workspace", () => {
  it("has a year of a small agency's work in it", () => {
    const { boot, s } = load();
    const count = (slug: string) => { const o = boot.objects.find((x) => x.slug === slug)!; return [...s.records.values()].filter((r) => r.objectId === o.id).length; };
    expect(count("companies")).toBe(60);
    expect(count("people")).toBeGreaterThanOrEqual(130);
    expect(count("deals")).toBe(45);
    expect(boot.lists).toHaveLength(3);
    expect(boot.dashboards).toHaveLength(2);
    expect(boot.sequences).toHaveLength(2);
    expect(boot.workflows).toHaveLength(3);
    expect(s.interactions.size).toBeGreaterThan(150);
    expect(s.notes.size && s.comments.size && s.tasks.size && s.calls.size && s.files.size).toBeTruthy();
    expect(boot.unread).toBe(2);
  });

  it("uses only .example addresses and domains outside the team", () => {
    const { s } = load();
    const team = new Set(s.members.map((m) => m.email));
    for (const [text] of JSON.stringify([...s.records.values(), ...s.interactions.values(), ...s.outbox.values()]).matchAll(/[a-z0-9.-]+@[a-z0-9.-]+/gi)) if (!team.has(text)) expect(text).toMatch(/\.example$/);
    for (const r of s.records.values()) for (const v of Object.values(r.values).flat()) if (typeof v === "string" && /^https?:/.test(v)) expect(v).toMatch(/^https:\/\/[a-z]+\.example\//);
  });

  it("keeps the rules the database keeps: every value fits, links go both ways, nothing required is missing", () => {
    const { s } = load();
    const db = new DemoDb(s, () => {}, () => {}, () => new Date());
    for (const r of s.records.values()) {
      for (const a of db.attrsOf({ objectId: r.objectId })) {
        const v = r.values[a.id];
        if (a.required) expect(v, `${r.name} ${a.title}`).toBeTruthy();
        if (v == null) continue;
        expect(db.canon(a, v), `${r.name} ${a.title}`).toEqual(v);
        if (a.type === "record" && a.config.inverse) for (const far of v as string[]) expect(s.records.get(far)!.values[a.config.inverse], `${r.name} ${a.title}`).toContain(r.id);
      }
    }
    for (const e of s.entries.values()) for (const a of db.attrsOf({ listId: e.listId })) if (e.values[a.id] != null) expect(db.canon(a, e.values[a.id])).toEqual(e.values[a.id]);
  });

  it("every deal's history ends where the deal is, and moves forward in time", () => {
    const { boot, s } = load();
    const stage = boot.attributes.find((a) => a.slug === "stage" && a.objectId)!;
    for (const r of s.records.values()) {
      if (r.objectId !== stage.objectId) continue;
      const steps = s.changes.filter((c) => c.recordId === r.id && c.attributeId === stage.id);
      expect(steps.length).toBeGreaterThan(0);
      expect(steps[steps.length - 1]!.new).toBe(r.values[stage.id]);
      steps.reduce((prev, c) => { expect(c.old).toBe(prev?.new ?? null); if (prev) expect(c.at > prev.at).toBe(true); return c; }, null as (typeof steps)[number] | null);
      expect(steps.every((c) => Date.parse(c.at) <= Date.now())).toBe(true);
    }
  });

  it("gives the same record the same id after a reload", () => {
    expect(load().b.recordByName("Castleford Homes").id).toBe(load().b.recordByName("Castleford Homes").id);
  });
});
