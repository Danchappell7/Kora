import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// what the database answers, through the real client
const h = vi.hoisted(() => ({ people: [] as { id: string; workspace_id: string }[], mine: [] as string[], status: 200, asked: [] as string[] }));
vi.mock("./supabase", () => ({
  supabase: createClient("https://db.example", "anon", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url: RequestInfo | URL) => {
      h.asked.push(decodeURIComponent(String(url)));
      const say = (body: unknown) => new Response(JSON.stringify(h.status === 200 ? body : { message: "no" }), { status: h.status, headers: { "content-type": "application/json" } });
      return say(String(url).includes("/rpc/") ? h.mine : h.people);
    } },
  }),
}));
import { crmToAddTo, handOver, takeHanded } from "./crmHandover";
import { clearCrmData } from "./crmLocal";

beforeEach(() => { sessionStorage.clear(); vi.useRealTimers(); Object.assign(h, { people: [], mine: [], status: 200, asked: [] }); });

describe("someone handed over from an email", () => {
  it("is taken once, in this tab, and never put in the address", () => {
    const here = window.location.href;
    handOver({ name: "Maya Okafor", email: " Maya@HarbourLane.example " });
    expect(window.location.href).toBe(here);
    expect(takeHanded()).toEqual({ name: "Maya Okafor", email: "maya@harbourlane.example" });
    expect(takeHanded()).toBeNull();
  });
  it("is forgotten by signing out, and after a while", () => {
    handOver({ name: "Maya", email: "maya@harbourlane.example" });
    clearCrmData();
    expect(takeHanded()).toBeNull();
    vi.useFakeTimers();
    handOver({ name: "Maya", email: "maya@harbourlane.example" });
    vi.advanceTimersByTime(6 * 60_000);
    expect(takeHanded()).toBeNull();
  });
  it("anything else kept under that name is nobody", () => {
    for (const x of ["{", "null", "[]", '{"email":"nope"}']) { sessionStorage.setItem("kanbo-crm-handed", x); expect(takeHanded()).toBeNull(); }
  });
});

describe("whose CRM they go in", () => {
  beforeEach(() => { h.people = [{ id: "p1", workspace_id: "w1" }, { id: "p2", workspace_id: "w2" }, { id: "p3", workspace_id: "w3" }]; h.mine = ["p2", "p3", "a-deals-object"]; });
  it("the workspace they're in, where they may add people; else the first of theirs where they may", async () => {
    expect(await crmToAddTo("w3", ["w1", "w2", "w3"])).toBe("w3");
    expect(await crmToAddTo("w1", ["w1", "w2", "w3"])).toBe("w2");
    expect(await crmToAddTo(null, ["w1", "w2", "w3"])).toBe("w2");
    expect(h.asked.some((u) => u.includes("/crm_objects?select=id,workspace_id&slug=eq.people&enabled=eq.true"))).toBe(true);
  });
  it("nowhere, when People is only theirs to look at, there's no CRM yet, or the database can't say", async () => {
    h.mine = []; expect(await crmToAddTo("w1", ["w1", "w2"])).toBeNull();
    h.mine = ["p1"]; h.people = []; expect(await crmToAddTo("w1", ["w1"])).toBeNull();
    h.status = 404; expect(await crmToAddTo("w1", ["w1"])).toBeNull();
  });
  it("asks for none of the CRM's own tables until the database has said there's a CRM", async () => {
    vi.resetModules(); h.status = 404;
    const fresh = await import("./crmHandover");
    expect(await fresh.crmToAddTo("w1", ["w1"])).toBeNull();
    expect(h.asked.some((u) => /crm_objects|crm_writable_objects/.test(u))).toBe(false);
  });
});
