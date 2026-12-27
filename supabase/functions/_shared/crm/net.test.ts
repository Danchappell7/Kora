// Addresses people typed: nothing inside a network, checked again at every redirect, capped in size.
import { describe, expect, it } from "vitest";
import type { Conn, NetApi } from "../api/webhookDispatch.ts";
import { cleanHeaders, NetError, safeFetch, type SafeNet } from "./net.ts";

const PUBLIC = "93.184.216.34";
type Site = { status?: number; headers?: Record<string, string>; body?: string };
function web(sites: Record<string, Site>, dns: Record<string, string[]> = {}) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const deps: SafeNet = {
    resolve: async (h) => dns[h] ?? [PUBLIC], net: null, blockedHosts: ["ref.supabase.co"],
    fetch: (async (u: string, init: RequestInit) => {
      calls.push({ url: String(u), method: String(init.method), headers: init.headers as Record<string, string>, body: init.body as string | undefined });
      const s = sites[String(u)];
      return s ? new Response(s.body ?? "", { status: s.status ?? 200, headers: s.headers }) : new Response("no", { status: 404 });
    }) as typeof fetch,
  };
  return { calls, deps };
}
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(NetError); return (e as Error).message; } return "it went"; };

describe("calling an address someone typed", () => {
  it("refuses anything that isn't https to a public address", async () => {
    const dns = { "a.test.com": ["10.1.2.3"], "b.test.com": ["169.254.169.254"], "c.test.com": ["127.0.0.1"], "d.test.com": [PUBLIC, "192.168.0.4"], "e.test.com": ["100.64.1.1"], "f.test.com": ["::1"], "g.test.com": ["fd00::1"], "h.test.com": ["::ffff:10.0.0.1"] };
    const { calls, deps } = web({}, dns);
    for (const u of ["http://example.com/", "ftp://example.com/", "https://localhost/", "https://127.0.0.1/", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://2130706433/", "https://0x7f.1/", "https://user:pass@example.com/", "https://ref.supabase.co/functions/v1/crm", "not a url", ...Object.keys(dns).map((h) => `https://${h}/`)]) {
      expect(await refusal(safeFetch(u, {}, deps)), u).not.toBe("it went");
    }
    expect(calls).toEqual([]);
  });
  it("checks each redirect afresh, and leaves secrets behind when it changes site", async () => {
    const { calls, deps } = web({
      "https://shop.com/a": { status: 302, headers: { location: "/b" } }, "https://shop.com/b": { status: 307, headers: { location: "https://other.com/c" } }, "https://other.com/c": { body: "there" },
      "https://shop.com/in": { status: 302, headers: { location: "https://inside.com/" } }, "https://shop.com/loop": { status: 302, headers: { location: "/loop" } }, "https://shop.com/down": { status: 302, headers: { location: "http://shop.com/x" } },
    }, { "inside.com": ["10.0.0.9"] });
    expect(await safeFetch("https://shop.com/a", { headers: { Authorization: "Bearer s", "X-Key": "k", Accept: "text/html" } }, deps)).toMatchObject({ status: 200, text: "there", url: "https://other.com/c" });
    expect(calls.map((c) => "Authorization" in c.headers || "X-Key" in c.headers)).toEqual([true, true, false]);
    for (const p of ["in", "loop", "down"]) expect(await refusal(safeFetch(`https://shop.com/${p}`, {}, deps)), p).not.toBe("it went");
    expect(calls.some((c) => c.url.includes("inside"))).toBe(false);
  });
  it("doesn't send a form twice after a redirect that means 'look over here'", async () => {
    const { calls, deps } = web({ "https://shop.com/f": { status: 303, headers: { location: "/done" } }, "https://shop.com/done": { body: "ok" } });
    await safeFetch("https://shop.com/f", { method: "POST", body: "x=1" }, deps);
    expect(calls.map((c) => [c.method, c.body])).toEqual([["POST", "x=1"], ["GET", undefined]]);
  });
  it("reads only so much", async () => {
    const { deps } = web({ "https://big.com/": { body: "x".repeat(5000) } });
    expect(await safeFetch("https://big.com/", { maxBytes: 1000 }, deps)).toMatchObject({ truncated: true, text: "x".repeat(1000) });
    expect(await refusal(safeFetch("https://big.com/", { method: "POST", body: "x".repeat(300_000) }, deps))).toMatch(/too much/);
    expect(await refusal(safeFetch("https://big.com/", { method: "CONNECT" }, deps))).toMatch(/method/);
  });
  it("keeps headers from being used to smuggle anything", () => {
    expect(cleanHeaders({ "X-A": "1\r\nX-Evil: 2", Host: "inside", "Content-Length": "0", "bad name": "x", "Transfer-Encoding": "chunked", Accept: "a" })).toEqual({ "X-A": "1 X-Evil: 2", Accept: "a" });
  });

  it("connects to the very address it checked, over TLS for the right name", async () => {
    const seen: { to: string[]; tls: string[]; sent: string } = { to: [], tls: [], sent: "" };
    const answer = new TextEncoder().encode("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"a\":\r\n2\r\n1}\r\n0\r\n\r\n");
    const conn = (): Conn => { let at = 0; return { async read(b: Uint8Array) { if (at >= answer.length) return null; const n = Math.min(7, answer.length - at, b.length); b.set(answer.subarray(at, at + n)); at += n; return n; }, async write(b: Uint8Array) { seen.sent += new TextDecoder().decode(b); return b.length; }, close() {} } as Conn; };
    const net: NetApi = { async connect(o) { seen.to.push(`${o.hostname}:${o.port}`); return conn(); }, async startTls(c, o) { seen.tls.push(o.hostname); return c; } };
    const r = await safeFetch("https://api.shop.com/v1?q=1", { headers: { "X-Key": "k" } }, { ...web({}).deps, net });
    expect(r).toMatchObject({ status: 200, text: '{"a":1}', truncated: false });
    expect(seen).toMatchObject({ to: [`${PUBLIC}:443`], tls: ["api.shop.com"] });
    expect(seen.sent).toMatch(/^GET \/v1\?q=1 HTTP\/1\.1\r\nHost: api\.shop\.com\r\n/);
  });
});
