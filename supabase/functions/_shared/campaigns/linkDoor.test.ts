// The door every email leads to: what mail apps, scanners, forgers and a
// database that's away do to it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkToken } from "./links";
import { asked, linkDoor, type DoorDeps } from "./linkDoor";

const KEY = "a".repeat(64), EVENTS = "e".repeat(64), APP = "https://www.kanbo.co.uk", AT = "https://ref.supabase.co/campaign-events";
type Args = Record<string, unknown>;
const WHO = { test: false, email: "a•••@acme.example", brands: [{ id: 1, name: "Northwind Studio", on: true }, { id: 3, name: "Northwind Clay", on: true }] };
let token: string, test: string, own: string;       // Ada's in campaign 42 · a test email's · Ada's own preferences link
const now = () => Date.now();

/** Signatures are worked out for real, off to the side, and on a busy computer that takes a while: the pretend clock waits for them. */
let signing = 0;
const settled = async () => { for (let quiet = 0; quiet < 5; quiet = signing ? 0 : quiet + 1) await new Promise((r) => setImmediate(r)); };
function watchSigning() {
  for (const what of ["sign", "importKey"] as const) {
    const real = (crypto.subtle[what] as (...a: unknown[]) => Promise<unknown>).bind(crypto.subtle);
    vi.spyOn(crypto.subtle, what).mockImplementation((async (...a: unknown[]) => { signing++; try { return await real(...a); } finally { signing--; } }) as never);
  }
}

function world() {
  const w = {
    calls: [] as { fn: string; args: Args }[], log: [] as string[], after: [] as Promise<unknown>[], keyReads: 0,
    keys: async () => ({ link: KEY, events: EVENTS }),
    /** what the database says, or throws */
    db: async (fn: string, _args: Args): Promise<unknown> => (fn === "mkt_svc_clicked" ? "https://northwind.example/sale?a=1#top" : fn === "mkt_svc_who" ? WHO : null),
    door: null as unknown as (req: Request) => Promise<Response>,
    ask: (path: string, init: RequestInit = {}) => w.door(new Request(path.startsWith("http") ? path : AT + path, init)),
    did: (fn: string) => w.calls.filter((c) => c.fn === fn).map((c) => c.args),
    /** time passes, in steps */
    pass: async (ms: number) => {
      const step = Math.max(50, ms / 100);
      for (let gone = 0; ; gone += step) { await settled(); if (gone >= ms) return; await vi.advanceTimersByTimeAsync(Math.min(step, ms - gone)); }
    },
  };
  const d: DoorDeps = {
    appUrl: APP, now, keys: () => { w.keyReads++; return w.keys(); },
    rpc: async (fn, args) => { w.calls.push({ fn, args }); return await w.db(fn, args); },
    background: (work) => { w.after.push(work); }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    warn: (what, detail) => w.log.push(`${what} ${detail ?? ""}`), sns: { region: "eu-west-2", fetch: (() => { throw new Error("not in these tests"); }) as unknown as typeof fetch },
  };
  w.door = linkDoor(d);
  return w;
}
const away = async (): Promise<never> => { throw new Error("HTTP 503"); };
const never = () => new Promise<never>(() => {});
/** The answer, with as much time as it takes. */
const patient = async (w: ReturnType<typeof world>, r: Promise<Response>, ms = 20_000) => { await w.pass(ms); return await r; };

beforeEach(async () => { watchSigning(); vi.useFakeTimers({ now: Date.parse("2026-12-29T10:00:00Z"), toFake: ["setTimeout", "clearTimeout", "Date"] }); [token, test, own] = [await linkToken(KEY, 42, 7), await linkToken(KEY, 42, 0), await linkToken(KEY, 0, 7)]; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("which door", () => {
  it("goes by the end of the path, whatever the rewrite put in front, and forgives what a mail app leaves on it", () => {
    for (const front of ["", "/campaign-events", "/functions/v1/campaign-events", "/e"]) {
      expect(asked(`${front}/o/${token}.gif`)).toEqual({ kind: "o", id: token });
      expect(asked(`${front}/c/${token}/3`)).toEqual({ kind: "c", id: token, n: 3 });
      expect(asked(`${front}/u/${token}`)).toEqual({ kind: "u", id: token });
      expect(asked(`${front}/sns/${EVENTS}`)).toEqual({ kind: "sns", id: EVENTS });
      for (const word of ["who", "choose", "ping"]) expect(asked(`${front}/${word}`)).toEqual({ kind: word });
    }
    for (const tail of ["/", ".", ")", ">", "%3E", "%29.", ",", "%E2%80%9D", "%0A"]) {
      expect(asked(`/e/u/${token}${tail}`), tail).toEqual({ kind: "u", id: token });
      expect(asked(`/e/c/${token}/12${tail}`), tail).toEqual({ kind: "c", id: token, n: 12 });
    }
  });
  it("is none of them for anything else, and never a different link", () => {
    for (const path of ["/", "/campaign-events", "/e/", "/e/x/abc", `/e/c/${token}`, `/e/c/${token}/`, `/e/c/${token}/x`, `/e/c/${token}/12345`, `/e/c/${token}/1a`, "/e/whoami", "/e/who/else", "/e/%", "/e/%ff"]) expect(asked(path), path).toBeNull();
  });
});

describe("opening", () => {
  it("always gets the picture, and counts afterwards", async () => {
    const w = world(), res = await w.ask(`/o/${token}.gif`);
    expect([res.status, res.headers.get("content-type"), (await res.arrayBuffer()).byteLength]).toEqual([200, "image/gif", 43]);
    await w.pass(0);
    expect(w.calls).toEqual([{ fn: "mkt_svc_opened", args: { p_campaign: 42, p_contact: 7 } }]);
  });
  it("gets it with a broken link too, or with the database away, and nobody is counted", async () => {
    const w = world();
    for (const bad of [`${token}x`, "nonsense", "", test, own]) {
      const res = await w.ask(`/o/${bad}.gif`);
      expect([res.status, res.headers.get("content-type")]).toEqual([200, "image/gif"]);
    }
    const off = world(); off.keys = away;
    expect((await off.ask(`/o/${token}.gif`)).status).toBe(200);
    await w.pass(1000);
    expect([...w.calls, ...off.calls]).toEqual([]);
  });
  it("counts nobody for a HEAD: that's a program looking at the size", async () => {
    const w = world(), res = await w.ask(`/o/${token}.gif`, { method: "HEAD" });
    expect([res.status, res.headers.get("content-type"), res.headers.get("content-length"), await res.text()]).toEqual([200, "image/gif", "43", ""]);
    await w.pass(1000);
    expect(w.calls).toEqual([]);
  });
  it("doesn't wait for a database that hangs", async () => {
    const w = world(); w.db = never;
    expect((await w.ask(`/o/${token}.gif`)).status).toBe(200);
  });
});

describe("pressing a link", () => {
  it("leads where the campaign's own list says", async () => {
    const w = world(), res = await w.ask(`/c/${token}/3`);
    expect([res.status, res.headers.get("location")]).toEqual([302, "https://northwind.example/sale?a=1#top"]);
    expect(w.calls).toEqual([{ fn: "mkt_svc_clicked", args: { p_campaign: 42, p_contact: 7, p_n: 3, p_count: true } }]);
  });
  it("only looks, for a HEAD: that's a link checker", async () => {
    const w = world(), res = await w.ask(`/c/${token}/3`, { method: "HEAD" });
    expect([res.status, res.headers.get("location"), await res.text()]).toEqual([302, "https://northwind.example/sale?a=1#top", ""]);
    expect(w.did("mkt_svc_clicked")).toEqual([expect.objectContaining({ p_count: false })]);
  });
  it("can't be made to lead anywhere else", async () => {
    const w = world();
    for (const extra of ["?url=https://evil.example", "?to=//evil.example", "#https://evil.example", "/https://evil.example", "/..//evil.example"]) {
      const res = await w.ask(`/c/${token}/3${extra}`, { headers: { "X-Forwarded-Host": "evil.example", Host: "evil.example" } });
      expect(res.headers.get("location") ?? "", extra).not.toContain("evil");
    }
    for (const held of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "file:///etc/passwd", "//evil.example", "/relative", "", " ", "https://", "x\r\nSet-Cookie: a=b", { url: "https://evil.example" }, 7, null, undefined]) {
      w.db = async () => held;
      const res = await w.ask(`/c/${token}/9`);
      expect([res.status, res.headers.get("location"), res.headers.get("set-cookie")], String(held)).toEqual([410, null, null]);
    }
  });
  it("keeps a real address whole, and makes a strange one safe", async () => {
    const w = world();
    for (const [held, to] of [["https://northwind.example/caf\u00e9?q=\u00a35", "https://northwind.example/caf%C3%A9?q=%C2%A35"], ["https://m\u00fcller.example/", "https://xn--mller-kva.example/"], ["mailto:hello@northwind.example?subject=Hi", "mailto:hello@northwind.example?subject=Hi"], ["tel:+442079460000", "tel:+442079460000"], ["https://northwind.example/a\r\nSet-Cookie: a=b", "https://northwind.example/aSet-Cookie:%20a=b"]]) {
      w.db = async () => held;
      const res = await w.ask(`/c/${token}/1`);
      expect([res.status, res.headers.get("location")]).toEqual([302, to]);
    }
  });
  it("leads nowhere with a changed, cut or foreign token, and the database isn't asked", async () => {
    const w = world(), foreign = await linkToken("another key", 42, 7), swapped = `16-8${token.slice(4)}`;
    for (const bad of [token.slice(0, -1), `${token}a`, token.toLowerCase(), foreign, swapped, "x"]) {
      const res = await w.ask(`/c/${bad}/3`);
      expect([res.status, res.headers.get("location")], bad).toEqual([404, null]);
      expect(await res.text()).toContain("cut short");
    }
    expect(w.calls).toEqual([]);
  });

  describe("with the database away", () => {
    it("has the browser come back by itself, and still counts the press when it does", async () => {
      const w = world(), db = w.db; w.db = away;
      const res = await patient(w, w.ask(`/c/${token}/3`));
      expect([res.status, res.headers.get("location"), res.headers.get("retry-after")]).toEqual([503, null, "10"]);
      expect(Number(res.headers.get("refresh"))).toBeGreaterThanOrEqual(5);
      expect(await res.text()).toContain("try again");
      expect(w.calls).toHaveLength(2);
      w.db = db;
      expect((await w.ask(`/c/${token}/3`)).status).toBe(302);
    });
    it("gets over a single hiccup without anybody noticing", async () => {
      const w = world(), db = w.db; let first = true;
      w.db = async (fn, args) => { if (first) { first = false; throw new Error("HTTP 503"); } return await db(fn, args); };
      expect((await patient(w, w.ask(`/c/${token}/3`), 500)).status).toBe(302);
    });
    it("still knows where a link led a moment ago, for anybody who got it, and counts them later", async () => {
      const w = world(), db = w.db, other = await linkToken(KEY, 42, 8);
      await w.ask(`/c/${token}/3`);
      for (const gone of [away, never]) {
        w.db = gone; w.calls.length = 0;
        const started = Date.now(), answer = w.ask(`/c/${other}/3`);
        await w.pass(1500);
        const res = await answer;
        expect([res.status, res.headers.get("location")]).toEqual([302, "https://northwind.example/sale?a=1#top"]);
        expect(Date.now() - started).toBe(1500);
      }
      w.db = away; w.calls.length = 0;
      void w.ask(`/c/${other}/3`); await w.pass(1500);
      w.db = db; await w.pass(30_000);
      expect(w.did("mkt_svc_clicked").at(-1)).toEqual({ p_campaign: 42, p_contact: 8, p_n: 3, p_count: true });
      // a link it hasn't seen, or the same number in another campaign, isn't guessed at
      w.db = away;
      expect((await patient(w, w.ask(`/c/${other}/4`))).status).toBe(503);
      expect((await patient(w, w.ask(`/c/${await linkToken(KEY, 43, 7)}/3`))).status).toBe(503);
    });
    it("forgets a link that has been stopped", async () => {
      const w = world(); await w.ask(`/c/${token}/3`);
      w.db = async () => null;
      expect((await w.ask(`/c/${token}/3`)).status).toBe(410);
      w.db = away;
      expect((await patient(w, w.ask(`/c/${token}/3`))).status).toBe(503);
    });
    it("and one that a slow database says is stopped, after we've sent somebody on: nobody else follows", async () => {
      const w = world(); await w.ask(`/c/${token}/3`);
      w.db = async () => { await new Promise((r) => setTimeout(r, 4000)); return null; };
      const late = w.ask(`/c/${token}/3`); await w.pass(1500);
      expect((await late).status).toBe(302);
      await w.pass(3000);
      expect((await patient(w, w.ask(`/c/${token}/3`))).status).toBe(410);
    });
  });
});

describe("unsubscribing", () => {
  it("does nothing when a scanner looks: a GET or a HEAD only leads to the page", async () => {
    const w = world(); w.keys = away;                        // it doesn't even need the database
    for (const t of [token, test, own, "broken"]) for (const method of ["GET", "HEAD"]) {
      const res = await w.ask(`/u/${t}?List-Unsubscribe=One-Click`, { method });
      expect([res.status, res.headers.get("location")]).toEqual([302, `${APP}/unsubscribe?m=${t}`]);
    }
    await w.pass(200_000);
    expect([w.calls, w.keyReads]).toEqual([[], 0]);
  });
  it("can't be made to lead anywhere but the page", async () => {
    const w = world();
    for (const bad of ["x&to=https://evil.example", "x%26m%3Dy", "x%0D%0ASet-Cookie:a=b", "%2F%2Fevil.example", "https://evil.example"]) {
      const res = await w.ask(`/u/${bad}`);
      if (res.status === 302) expect(res.headers.get("location")).toMatch(/^https:\/\/www\.kanbo\.co\.uk\/unsubscribe\?m=[\w-]*$/); else expect(res.status).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
  it("takes a mail app's one click, whatever it sends with it, and answers only once it's saved", async () => {
    const form = new FormData(); form.set("List-Unsubscribe", "One-Click");
    for (const body of ["List-Unsubscribe=One-Click", new URLSearchParams({ "List-Unsubscribe": "One-Click" }), form, undefined, "", "{}", "x".repeat(3_000_000)]) {
      const w = world(); let saved = false, answered = false;
      w.db = async () => { await new Promise((r) => setTimeout(r, 1000)); saved = true; return null; };
      const res = w.ask(`/u/${token}`, { method: "POST", body }).then((r) => { answered = true; return r; });
      await w.pass(900); expect([saved, answered]).toEqual([false, false]);
      await w.pass(200);
      const r = await res;
      expect([r.status, r.headers.get("location"), r.headers.get("set-cookie"), saved]).toEqual([200, null, null, true]);
      expect(w.calls).toEqual([{ fn: "mkt_svc_unsubscribe", args: { p_campaign: 42, p_contact: 7, p_scope: "one_click" } }]);
    }
  });
  it("says no to a token that isn't ours, and changes nothing for a test email", async () => {
    const w = world();
    for (const bad of [token.slice(0, -1), await linkToken("another key", 42, 7), "x"]) expect((await w.ask(`/u/${bad}`, { method: "POST" })).status).toBe(400);
    const res = await w.ask(`/u/${test}`, { method: "POST" });
    expect([res.status, res.headers.get("location")]).toEqual([200, null]);           // what's tried before a campaign may be scheduled
    expect(w.calls).toEqual([]);
  });
  it("tells a mail app when it couldn't be saved, and goes on trying: it may never ask again", async () => {
    const w = world(), db = w.db; w.db = away;
    const res = await patient(w, w.ask(`/u/${token}`, { method: "POST" }), 600);
    expect([res.status, res.headers.get("location"), res.headers.get("retry-after")]).toEqual([503, null, "60"]);
    await w.pass(5000);
    w.db = db; const before = w.calls.length; await w.pass(10_000);
    expect(w.calls.slice(before)).toEqual([{ fn: "mkt_svc_unsubscribe", args: { p_campaign: 42, p_contact: 7, p_scope: "one_click" } }]);
    await w.pass(200_000);
    expect(w.calls).toHaveLength(before + 1);                                          // saved once, then it stops
    expect(w.log.join()).not.toContain("NEVER");
  });
  it("shouts, with the two numbers and nothing else, when it was never saved", async () => {
    const w = world(); w.keys = away;
    expect((await patient(w, w.ask(`/u/${token}`, { method: "POST" }), 600)).status).toBe(503);
    await w.pass(200_000);
    expect(w.log).toContain("AN UNSUBSCRIBE WAS NEVER SAVED campaign 42, contact 7");
    expect(w.log.join()).not.toContain(token.slice(-24));
  });
});

describe("the page's two calls", () => {
  const post = (w: ReturnType<typeof world>, path: string, q: unknown, init: RequestInit = {}) => w.ask(path, { method: "POST", body: typeof q === "string" ? q : JSON.stringify(q), ...init });

  it("says who a link is for only to somebody who has the whole link", async () => {
    const w = world(), res = await post(w, "/who", { m: token });
    expect([res.status, await res.json()]).toEqual([200, { ok: true, who: WHO }]);
    expect(w.calls).toEqual([{ fn: "mkt_svc_who", args: { p_campaign: 42, p_contact: 7 } }]);
    w.calls.length = 0;
    for (const q of [{ m: token.slice(0, -1) }, { m: await linkToken("another key", 42, 7) }, { m: `16-8${token.slice(4)}` }, { m: "" }, { m: null }, { m: { x: 1 } }, {}, [], "", "{", "null", '"x"', { m: token, pad: "x".repeat(3000) }]) {
      const no = await post(w, "/who", q);
      expect([no.status, await no.json()], JSON.stringify(q).slice(0, 60)).toEqual([400, { error: "BAD_LINK" }]);
    }
    expect(w.calls).toEqual([]);
  });
  it("answers null for somebody who's gone", async () => {
    const w = world(); w.db = async () => null;
    expect(await (await post(w, "/who", { m: token })).json()).toEqual({ ok: true, who: null });
  });
  it("saves a choice, then says how things stand", async () => {
    const w = world(), who = { fn: "mkt_svc_who", args: { p_campaign: 42, p_contact: 7 } };
    for (const [q, fn, args] of [
      [{ do: "brand" }, "mkt_svc_unsubscribe", { p_scope: "brand", p_brand: null }], [{ do: "brand", brand: 3 }, "mkt_svc_unsubscribe", { p_scope: "brand", p_brand: 3 }],
      [{ do: "all" }, "mkt_svc_unsubscribe", { p_scope: "all", p_brand: null }], [{ do: "back", brand: 3 }, "mkt_svc_back", { p_brand: 3 }],
    ] as [Args, string, Args][]) {
      w.calls.length = 0;
      expect(await (await post(w, "/choose", { m: token, ...q })).json()).toEqual({ ok: true, who: WHO });
      expect(w.calls).toEqual([...(q.brand ? [who] : []), { fn, args: { p_campaign: 42, p_contact: 7, ...args } }, who]);
    }
  });
  it("only takes a brand they've been shown: trying every number tells nobody who else there is", async () => {
    const w = world();
    for (const choice of ["brand", "back"]) for (const brand of [2, 4, 99]) {
      const res = await post(w, "/choose", { m: token, do: choice, brand });
      expect([res.status, await res.json()]).toEqual([400, { error: "BAD_CHOICE" }]);
    }
    expect(new Set(w.calls.map((c) => c.fn))).toEqual(new Set(["mkt_svc_who"]));
    w.db = async () => null;
    expect(await (await post(w, "/choose", { m: token, do: "back", brand: 3 })).json()).toEqual({ ok: true, who: null });
  });
  it("changes nothing for a test email, and nothing it wasn't clearly asked for", async () => {
    const w = world();
    for (const choice of ["brand", "all", "back"]) expect((await post(w, "/choose", { m: test, do: choice, brand: 1 })).status).toBe(200);
    expect(w.calls.map((c) => c.fn)).toEqual(["mkt_svc_who", "mkt_svc_who", "mkt_svc_who"]);
    w.calls.length = 0;
    for (const q of [{}, { do: "" }, { do: "ALL" }, { do: "constructor" }, { do: ["all"] }, { do: "brand", brand: 0 }, { do: "brand", brand: -1 }, { do: "brand", brand: "3" }, { do: "back", brand: 1.5 }, { do: "back", brand: { x: 1 } }]) expect((await post(w, "/choose", { m: token, ...q })).status, JSON.stringify(q)).toBe(400);
    expect(w.calls).toEqual([]);
  });
  it("needs a POST: a link or a picture somewhere can't choose for anybody", async () => {
    const w = world();
    for (const method of ["GET", "HEAD", "PUT", "DELETE"]) expect((await w.ask(`/choose?m=${token}&do=all`, { method })).status).toBe(405);
    expect(w.calls).toEqual([]);
  });
  it("lets the app's page ask from its own address, without cookies", async () => {
    const res = await world().ask("/choose", { method: "OPTIONS", headers: { Origin: APP, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
    expect([res.status, res.headers.get("access-control-allow-origin"), res.headers.get("access-control-allow-headers"), res.headers.get("access-control-allow-credentials")]).toEqual([204, "*", "content-type", null]);
  });
  it("says so when it couldn't be saved, and doesn't take back what was", async () => {
    const w = world(); w.db = away;
    const no = await patient(w, post(w, "/choose", { m: token, do: "brand" }));
    expect([no.status, await no.json()]).toEqual([503, { error: "UNAVAILABLE" }]);
    w.db = async (fn) => (fn === "mkt_svc_who" ? await away() : null);
    const yes = await patient(w, post(w, "/choose", { m: token, do: "brand" }));
    expect([yes.status, await yes.json()]).toEqual([200, { ok: true }]);
  });
});

describe("Amazon's side", () => {
  it("is shut without the key in the address, before anything is read", async () => {
    const w = world();
    for (const key of ["", "x", EVENTS.slice(1), `${EVENTS}e`, EVENTS.toUpperCase(), KEY]) expect((await w.ask(`/sns/${key}`, { method: "POST", body: "{}" })).status, key.slice(0, 8)).toBe(403);
    expect((await w.ask(`/sns/${EVENTS}`)).status).toBe(405);
    expect(w.calls).toEqual([]);
  });
  it("answers 403 for what isn't Amazon's, and 503 when we couldn't even look: only that comes again", async () => {
    const w = world();
    expect((await w.ask(`/sns/${EVENTS}`, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await w.ask(`/sns/${EVENTS}`, { method: "POST", body: "x".repeat(1_000_001) })).status).toBe(413);
    const down = world(); down.keys = away;
    expect((await down.ask(`/sns/${EVENTS}`, { method: "POST", body: "{}" })).status).toBe(503);
  });
});

describe("whatever's asked", () => {
  it("is never kept by a cache, sets no cookie, and is plain words or a picture", async () => {
    const w = world(), all: Response[] = [];
    const everything = async () => { for (const [path, init] of [[`/o/${token}.gif`], ["/o/x.gif"], [`/c/${token}/3`], ["/c/x/3"], [`/u/${token}`], [`/u/${token}`, { method: "POST" }], ["/u/x", { method: "POST" }], ["/ping"], ["/ping", { method: "HEAD" }], ["/who", { method: "POST", body: JSON.stringify({ m: token }) }], ["/who", { method: "OPTIONS" }], ["/choose", { method: "POST", body: "" }], ["/sns/x", { method: "POST" }], ["/nothing"], [`/c/${token}/3`, { method: "DELETE" }]] as [string, RequestInit?][]) all.push(await patient(w, w.ask(path, init), 2000)); };
    await everything(); w.db = away; await everything(); w.keys = away; await everything();
    for (const res of all) {
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(res.headers.get("content-type") ?? "").not.toContain("html");
      expect(res.status).not.toBe(500);
    }
    expect(all).toHaveLength(45);
  });
  it("answers a ping, for the check before a campaign goes", async () => {
    const res = await world().ask("/ping");
    expect([res.status, await res.text()]).toEqual([200, "Kanbo"]);
  });
  it("reads the keys once, and again only after a failure", async () => {
    const w = world();
    await Promise.all(Array.from({ length: 20 }, () => w.ask(`/c/${token}/3`)));
    expect(w.keyReads).toBe(1);
    const late = world(), keys = late.keys; late.keys = away;
    expect((await patient(late, late.ask(`/c/${token}/3`))).status).toBe(503);
    late.keys = keys;
    expect((await late.ask(`/c/${token}/3`)).status).toBe(302);
    // a table without its row, or half made, isn't a key: every link would be called a bad one
    for (const half of [{ link: "", events: EVENTS }, { link: KEY, events: "" }, undefined]) { const h = world(); h.keys = async () => half as never; expect((await patient(h, h.ask(`/u/${token}`, { method: "POST" }), 600)).status).toBe(503); }
  });
  it("writes a few lines about a bad hour, not one for every email, and never a token or an address", async () => {
    const w = world(); w.db = async () => { throw new Error("HTTP 503"); };
    for (let i = 0; i < 200; i++) { void w.ask(`/c/${token}/3`); void w.ask(`/o/${token}.gif`); void w.ask("/choose", { method: "POST", body: JSON.stringify({ m: token, do: "all" }) }); }
    await w.pass(30_000);
    expect(w.log.length).toBeLessThan(6);
    for (const line of w.log) { expect(line).not.toContain(token.slice(-24)); expect(line).not.toContain("@"); }
  });
});
