import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ error: null as { code: string } | null, status: 404, asked: 0, client: true, calls: [] as unknown[][], fail: false }));
vi.mock("./supabase", () => ({
  get supabase() {
    return h.client ? { from: () => ({ select: () => ({ limit: async () => { h.asked++; return { error: h.error, status: h.error ? h.status : 200 }; } }) }),
      rpc: async (...a: unknown[]) => { h.calls.push(a); if (h.fail) throw new Error("offline"); return { error: null }; } } : null;
  },
}));
import { carryCrmLinks, crmReady, crmThere } from "./crmReady";
import { clearCrmData, crmHeard } from "./crmLocal";

describe("whether the CRM is switched on", () => {
  beforeEach(() => { localStorage.clear(); h.error = null; h.status = 404; h.asked = 0; h.client = true; });

  it("is no until the database has it, and asks again next time", async () => {
    h.error = { code: "PGRST205" };
    expect(await crmReady()).toBe(false);
    h.error = null;
    expect(await crmReady()).toBe(true);
    expect(h.asked).toBe(2);
  });

  it("remembers a yes for the first paint, until someone signs out", async () => {
    expect(crmHeard()).toBeNull();
    await crmReady();
    expect(crmHeard()).toBe("on");
    clearCrmData();
    expect(crmHeard()).toBeNull();
  });

  it("is no again once it's been switched off, and stays yes while it can't be asked", async () => {
    await crmReady();
    h.error = { code: "" }; h.status = 0;                       // offline
    expect(await crmReady()).toBe(true);
    h.status = 500;
    expect(await crmReady()).toBe(true);
    h.error = { code: "PGRST205" }; h.status = 404;             // the undo has been run
    expect(await crmReady()).toBe(false);
    expect(crmHeard()).toBe("off");
    h.status = 500;
    expect(await crmReady()).toBe(false);
    h.error = null;                                             // and back on
    expect(await crmReady()).toBe(true);
    expect(crmHeard()).toBe("on");
  });

  it("answers what's read straight after from the same question, not another", async () => {
    const asking = crmReady();
    expect(await crmThere()).toBe(true);
    expect(await asking).toBe(true);
    expect(h.asked).toBe(1);
    h.error = { code: "PGRST205" };
    expect(await crmReady()).toBe(false);
    expect(await crmThere()).toBe(false);
    expect(h.asked).toBe(2);
  });

  it("is always yes in the demo", async () => { h.client = false; expect(await crmReady()).toBe(true); expect(h.asked).toBe(0); });
});

describe("a repeating task's next one, ticked off in Kanbo", () => {
  beforeEach(() => { h.calls = []; h.fail = false; h.client = true; });

  it("stays about the same people and deals, once it's saved", async () => {
    let saved!: (id: string) => void;
    const done = carryCrmLinks("ws", "old", new Promise((r) => { saved = r; }));
    expect(h.calls).toEqual([]);
    saved("new"); await done;
    expect(h.calls).toEqual([["crm_carry_links", { p_ws: "ws", p_from: "old", p_to: "new" }]]);
  });

  it("asks nothing for one that was never saved, and never complains", async () => {
    await carryCrmLinks("ws", "old", Promise.resolve(null));
    expect(h.calls).toEqual([]);
    h.fail = true;
    await expect(carryCrmLinks("ws", "old", Promise.resolve("new"))).resolves.toBeUndefined();
    await expect(carryCrmLinks("ws", "old", Promise.reject(new Error("not saved")))).resolves.toBeUndefined();
  });
});
