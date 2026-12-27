import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";

// what the real database answers, through the real client: the table missing, there, and a server having a bad moment
const h = vi.hoisted(() => ({ answer: "missing" as "missing" | "there" | "down", asked: [] as string[] }));
vi.mock("./supabase", () => ({
  supabase: createClient("https://db.example", "anon", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
      const head = init?.method === "HEAD", say = (status: number, body: unknown) => new Response(head ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      h.asked.push(init?.method ?? "GET");
      return h.answer === "there" ? say(200, []) : h.answer === "down" ? say(500, { message: "no" }) : say(404, { code: "PGRST205", message: "Could not find the table 'public.crm_settings' in the schema cache" });
    } },
  }),
}));
import { crmReady } from "./crmReady";

beforeEach(() => { localStorage.clear(); h.asked = []; });

it("is no while the table is missing, and nothing's remembered; yes once it's there", async () => {
  h.answer = "missing"; expect(await crmReady()).toBe(false); expect(localStorage.getItem("kanbo-crm-on")).toBeNull();
  h.answer = "down"; expect(await crmReady()).toBe(false); expect(localStorage.getItem("kanbo-crm-on")).toBeNull();
  h.answer = "there"; expect(await crmReady()).toBe(true); expect(await crmReady()).toBe(true);
  expect(h.asked.length).toBeGreaterThan(2);
});
