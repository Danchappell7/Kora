// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { by } from "../crm/server.ts";
import { ask, askAgain, atMost, dbFail, Fail, isNumber, isUuid, kanboEmail, mailer, nameOf, noted, problem, rationed, text, worker, type CampaignDeps } from "./deps.ts";

const deps = (o: Partial<CampaignDeps> = {}): CampaignDeps => ({
  admin: null as never, now: () => new Date(0), fetch: (async () => new Response("{}")) as typeof fetch, sleep: async () => {}, background: () => {}, warn: () => {}, dns: async () => [],
  env: { appUrl: "https://www.kanbo.test", ses: { region: "eu-west-2", accessKeyId: "AKIDTEST", secretAccessKey: "x" }, linkHost: null, mail: { key: "re_test", from: "Kanbo <hello@kanbo.test>" }, adminEmails: "", eventsUrl: "", canva: null }, ...o,
});
const no = { message: "TypeError: error sending request for url (https://db.example) ada@acme.example", code: "" };

describe("what the database says", () => {
  it("keeps the sentence it wrote for people, whatever the code", () => {
    for (const [code, status] of [["CRM_FORBIDDEN", 403], ["CRM_NOT_FOUND", 404], ["CRM_INVALID", 400], ["CRM_REQUIRED", 400], ["CRM_RULE", 400], ["CRM_READONLY", 400], ["CRM_UNIQUE", 409], ["CRM_CONFLICT", 409], ["CRM_LIMIT", 429]] as const) {
      const f = dbFail({ code: "P0001", message: `${code} That campaign isn’t here any more.` });
      expect(problem(f)).toEqual({ status, body: { error: code, message: "That campaign isn’t here any more." }, surprise: false });
      expect(dbFail({ message: code }).message).toMatch(/^[A-Z].*\.$/);                    // (no sentence: one of ours)
    }
  });
  it("and never its own words for anything else", () => {
    for (const e of [no, { code: "23505", message: "duplicate key value (email)=(ada@acme.example)" }, { code: "57014", message: "canceling statement" }, null, { code: "a b", message: "CRM_NEW_CODE ada@acme.example" }]) {
      const f = dbFail(e), p = problem(f);
      expect(p).toMatchObject({ status: 500, body: { error: "UNKNOWN" }, surprise: true }); expect(JSON.stringify([p, nameOf(f)])).not.toMatch(/ada@|db\.example/);
    }
    expect(nameOf(dbFail({ code: "57014" }))).toBe("UNKNOWN, 57014"); expect(nameOf(dbFail(no))).toBe("UNKNOWN, no answer"); expect(nameOf(new TypeError("ada@acme.example"))).toBe("TypeError"); expect(nameOf("ada@acme.example")).toBe("?");
    expect(problem(new Error("ada@acme.example"))).toMatchObject({ status: 500, surprise: true, body: { message: expect.not.stringContaining("ada@") } });
  });
  it("knows a database that Campaigns was never put in", async () => {
    for (const code of ["42P01", "42883", "PGRST202", "PGRST205"]) expect(problem(dbFail({ code, message: "relation" }))).toMatchObject({ status: 503, body: { error: "NOT_READY" } });
    expect(problem(dbFail({ code: "42501", message: "permission denied" })).status).toBe(403);
    const empty = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) };
    await expect(worker(deps({ admin: empty as never }))).rejects.toMatchObject({ code: "NOT_READY" });
  });
});

describe("asking the database again", () => {
  const says = (...all: { data?: unknown; error?: unknown }[]) => { let n = 0; const q = async () => { const x = all[Math.min(n++, all.length - 1)]; return { data: x.data ?? null, error: x.error ?? null } as never; }; return { q, asked: () => n }; };
  it("while there's no answer, for a while", async () => {
    for (const error of [no, { code: "08006", message: "" }, { code: "40P01", message: "" }, { code: "53300", message: "" }, { code: "57014", message: "" }, { code: "55P03", message: "" }, { code: "PGRST000", message: "" }]) {
      const s = says({ error }, { error }, { data: 7 }), slept: number[] = [];
      expect(await askAgain({ sleep: async (ms) => { slept.push(ms); } }, s.q)).toBe(7); expect([s.asked(), slept]).toEqual([3, [500, 1000]]);
    }
    const s = says({ error: no }); await expect(askAgain(deps(), s.q)).rejects.toMatchObject({ code: "UNKNOWN" }); expect(s.asked()).toBe(6);
  });
  it("but never after a no", async () => {
    for (const error of [{ message: "CRM_INVALID That’s not right." }, { code: "23505", message: "" }, { code: "42501", message: "" }]) { const s = says({ error }, { data: 7 }); await expect(askAgain(deps(), s.q)).rejects.toBeInstanceOf(Fail); expect(s.asked()).toBe(1); }
    const s = says({ error: no }, { data: 7 }); await expect(ask(s.q())).rejects.toBeInstanceOf(Fail); expect(s.asked()).toBe(1);
  });
});

describe("Kanbo's own email", () => {
  const layout = { heading: "Hello", paragraphs: ["News."], cta: { label: "Open", href: "https://www.kanbo.test" }, footnotes: [] } as never;
  it("goes to each by themselves", async () => {
    const got: { to: unknown }[] = [], d = deps({ fetch: (async (_u: string, i: { body: string }) => { got.push(JSON.parse(i.body)); return new Response("{}"); }) as never });
    expect(await kanboEmail(d, ["ann@acme.example", "bob@acme.example"], "Hello", layout)).toBe(true); expect(got.map((g) => String(g.to))).toEqual(["ann@acme.example", "bob@acme.example"]);
    expect(await kanboEmail(d, [], "Hello", layout)).toBe(false); expect(await kanboEmail({ ...d, env: { ...d.env, mail: { key: "", from: "" } } }, ["ann@acme.example"], "Hello", layout)).toBe(false); expect(got).toHaveLength(2);
  });
  it("says when it couldn't, and lets nobody's address into the log", async () => {
    const log = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")]; log.forEach((x) => x.mockImplementation(() => {}));
    try {
      let n = 0; const d = deps({ fetch: (async () => (n++ ? new Response("{}") : new Response(JSON.stringify({ message: "Can't send to ann@acme.example with re_test" }), { status: 422 }))) as never });
      expect(await kanboEmail(d, ["ann@acme.example", "bob@acme.example"], "Hello", layout)).toBe(false); expect(n).toBe(2);
      expect(JSON.stringify(log.map((x) => x.mock.calls))).not.toMatch(/ann@|re_test/);
    } finally { log.forEach((x) => x.mockRestore()); }
  });
});

describe("so often, and so much", () => {
  it("past what's allowed it says when there'll be room again, in minutes a person can read", async () => {
    /** the counter's row, as it stands: `ago` seconds old and full */
    const full = (ago: number) => ({ from: () => ({ upsert: () => ({ select: async () => ({ data: [], error: null }) }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { count: 3, last_at: new Date(-ago * 1000).toISOString() }, error: null }) }) }) }) }) as never;
    const often = { most: 3, seconds: 600, words: (m: string) => `That’s often. Try again in ${m}.` };
    for (const [ago, m] of [[0, "10 minutes"], [470, "3 minutes"], [540, "a minute"], [599, "a minute"]] as const) await expect(atMost(deps({ admin: full(ago) }), "canva:ann", often), m).rejects.toMatchObject({ code: "CRM_LIMIT", message: `That’s often. Try again in ${m}.` });
  });
  it("the first one goes through, counted under its own name", async () => {
    const keys: string[] = [], d = deps({ admin: { from: () => ({ upsert: (row: { key: string }) => { keys.push(row.key); return { select: async () => ({ data: [row], error: null }) }; } }) } as never });
    await atMost(d, "canva:ann", { most: 1, seconds: 60, words: String }); expect(keys).toEqual([expect.stringMatching(/mkt-canva:ann$/)]);
  });
  it("what's sent is counted while it's read: too big is nothing at all, whatever its header says, and it isn't read to its end", async () => {
    let read = 0, left = false; const endless = () => new ReadableStream<Uint8Array>({ pull(c) { read++; c.enqueue(new TextEncoder().encode("0123456789")); }, cancel() { left = true; } });
    expect(await text({ headers: new Headers({ "content-length": "5" }), body: endless() }, 45)).toBeNull(); expect([read <= 7, left]).toEqual([true, true]);
    expect(await text({ headers: new Headers({ "content-length": "46" }), body: endless() }, 45)).toBeNull();
    // (a letter cut in two between two parts is still that letter)
    const parts = [[0xc2], [0xa3, 0x35]]; expect(await text({ headers: new Headers(), body: new ReadableStream({ pull(c) { const p = parts.shift(); if (p) c.enqueue(new Uint8Array(p)); else c.close(); } }) }, 3)).toBe("£5"); expect(await text({ headers: new Headers(), body: null }, 3)).toBe("");
  });
});

it("a request stops when it's done its share of the work, whatever the time: Supabase ends a function after two seconds of it, in the middle of anything", async () => {
  const said = async () => ({ data: null, error: null }), r = rationed(deps({ admin: { from: () => ({ select: said }), rpc: said } as never }), 12), until = by(r, 60_000), is = () => [r.spent!(), r.now() >= until];
  await r.admin.rpc("x", {}); await r.fetch("https://a.example"); await r.dns("a.example", "TXT"); expect(is()).toEqual([false, false]);
  await r.admin.from("x").select("*"); r.spend!(4); expect(is()).toEqual([true, true]);
});
it("one request has one way to Amazon, so its pace is kept; another has its own; without a key there's none", () => {
  const d = deps({ admin: { from: () => null, rpc: () => null, storage: {} } as never }), r = rationed(d);
  expect(mailer(d)).toBe(mailer(d)); expect(mailer(r)).toBe(mailer(r)); expect(mailer(r)).not.toBe(mailer(d));
  expect(mailer(deps({ env: { ...d.env, ses: null } }))).toBeNull();
});
it("a line for the log that couldn't be written stops nothing, and says only the code", async () => {
  const said: string[] = [];
  await noted({ admin: { from: () => ({ insert: async () => ({ data: null, error: { code: "23503", message: "ada@acme.example" } }) }) } as never, warn: (...x) => { said.push(x.join(" ")); } }, "ws", "ann", "did it", {});
  expect(said).toEqual(["campaigns: a line for the log UNKNOWN, 23503"]);
});
it("knows a workspace's name and a number when it sees one", () => {
  expect(isUuid("8f14e45f-ceea-467f-a9ec-3b1f2c4d5e6f")).toBe(true); for (const x of ["", null, 7, "8f14e45f", "8f14e45f-ceea-467f-a9ec-3b1f2c4d5e6f'"]) expect(isUuid(x)).toBe(false);
  expect(isNumber(1)).toBe(true); for (const x of [0, -1, 1.5, NaN, Infinity, "1", null, 2 ** 31]) expect(isNumber(x)).toBe(false); expect(isNumber(2 ** 40, Number.MAX_SAFE_INTEGER)).toBe(true);
});
