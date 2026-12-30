// @vitest-environment node
// The discovery documents, the hosting rules in vercel.json, and the things that
// have to stay the same in more than one file.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  authorizationServerMetadata, MCP_ISSUER, MCP_RESOURCE, PROTECTED_RESOURCE_METADATA_URL, protectedResourceMetadata,
} from "./metadata.ts";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
type OnHost = { type: string; value: string }[];
const vercel = JSON.parse(read("vercel.json")) as { redirects: { source: string; destination: string; permanent: boolean; has: OnHost; missing: OnHost }[]; rewrites: { source: string; destination: string }[]; headers: { source: string; headers: { key: string; value: string }[] }[] };
const FN = "https://htnchiljplrnjkwimgla.supabase.co/functions/v1/mcp";

describe("discovery documents", () => {
  const as = authorizationServerMetadata();
  const pr = protectedResourceMetadata();

  it("are what the research settled on", () => {
    expect(as.issuer).toBe("https://www.kanbo.co.uk");
    expect(pr.resource).toBe("https://www.kanbo.co.uk/mcp");
    expect(pr.authorization_servers).toEqual([as.issuer]);
    expect(as.scopes_supported).toEqual(["kanbo.read", "kanbo.write", "offline_access"]);
    expect(pr.scopes_supported).toEqual(["kanbo.read", "kanbo.write"]);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.authorization_response_iss_parameter_supported).toBe(true);
    expect(as.registration_endpoint).toBe("https://www.kanbo.co.uk/oauth/register");
    expect(as.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });

  it("match the static files the website serves, exactly", () => {
    expect(JSON.parse(read("public/oauth-metadata/protected-resource.json"))).toEqual(pr);
    expect(JSON.parse(read("public/oauth-metadata/authorization-server.json"))).toEqual(as);
  });

  it("never read a request: there's nothing here that could derive them from one", () => {
    const code = read("supabase/functions/_shared/mcp/metadata.ts").split("\n").filter((l) => !l.startsWith("//") && !l.trim().startsWith("/**")).join("\n");
    expect(code).not.toMatch(/\breq\b|request|headers|forwarded/i);
  });

  it("the migration's resource is the same address", () => {
    expect(read("supabase/migrations/0050_mcp_oauth.sql")).toContain(`select '${MCP_RESOURCE}'::text`);
  });
});

describe("vercel.json", () => {
  const indexOf = (source: string) => vercel.rewrites.findIndex((r) => r.source === source);
  const catchAll = vercel.rewrites.length - 1;

  it("the SPA catch-all is last, and leaves unknown /.well-known paths to 404", () => {
    expect(vercel.rewrites[catchAll].destination).toBe("/index.html");
    const re = new RegExp(`^${vercel.rewrites[catchAll].source}$`);
    expect(re.test("/today")).toBe(true);
    expect(re.test("/oauth/authorize")).toBe(true);
    expect(re.test("/.well-known/openid-configuration")).toBe(false);
    expect(re.test("/.well-known/anything")).toBe(false);
  });

  it("proxies /mcp and the OAuth endpoints to the function, ahead of the catch-all", () => {
    for (const [source, dest] of [
      ["/mcp", FN],
      ["/oauth/register", `${FN}/oauth/register`],
      ["/oauth/token", `${FN}/oauth/token`],
      ["/oauth/revoke", `${FN}/oauth/revoke`],
      ["/oauth/prepare", `${FN}/oauth/prepare`],
    ]) {
      const i = indexOf(source);
      expect(i, source).toBeGreaterThanOrEqual(0);
      expect(i, source).toBeLessThan(catchAll);
      expect(vercel.rewrites[i].destination).toBe(dest);
    }
  });

  it("serves discovery as static files through same-app rewrites, ahead of the catch-all", () => {
    for (const [source, dest] of [
      ["/.well-known/oauth-protected-resource/mcp", "/oauth-metadata/protected-resource.json"],
      ["/.well-known/oauth-protected-resource", "/oauth-metadata/protected-resource.json"],
      ["/.well-known/oauth-authorization-server", "/oauth-metadata/authorization-server.json"],
    ]) {
      const i = indexOf(source);
      expect(i, source).toBeGreaterThanOrEqual(0);
      expect(i, source).toBeLessThan(catchAll);
      expect(vercel.rewrites[i].destination).toBe(dest);
    }
    expect(indexOf("/.well-known/openid-configuration")).toBe(-1);
  });

  it("/oauth/authorize stays the app", () => {
    expect(indexOf("/oauth/authorize")).toBe(-1);
  });

  it("turns off rewrite caching on what's proxied, and lets browsers read discovery", () => {
    for (const source of ["/mcp", "/oauth/(register|token|revoke|prepare)"]) {
      const rule = vercel.headers.find((h) => h.source === source)!;
      expect(rule.headers, source).toContainEqual({ key: "x-vercel-enable-rewrite-caching", value: "0" });
    }
    const disc = vercel.headers.find((h) => h.source.startsWith("/.well-known"))!;
    expect(disc.headers).toContainEqual({ key: "Access-Control-Allow-Origin", value: "*" });
    expect(disc.headers.find((h) => h.key === "Content-Type")?.value).toMatch(/application\/json/);
  });

  it("keeps its security headers", () => {
    const all = vercel.headers.find((h) => h.source === "/(.*)")!;
    expect(all.headers.find((h) => h.key === "Content-Security-Policy")?.value).toContain("frame-ancestors 'none'");
    expect(all.headers.find((h) => h.key === "X-Frame-Options")?.value).toBe("DENY");
  });
});

describe("vercel.json: where the links in campaign emails lead (/e/)", () => {
  const TOKEN = "16-21i3v9-V5g446wgoMQ64DtmFXgM8kkV", EVENTS = "https://htnchiljplrnjkwimgla.supabase.co/functions/v1/campaign-events/", APP = "/index.html", HOME = "https://www.kanbo.co.uk";
  /** What Vercel does: redirects first, when the host fits, then the first rewrite. (Its own converter, 54.14.5, gives these same expressions.) */
  const fits = (source: string, path: string) => new RegExp(`^${source.replace(/:\w+(?=\()/g, "")}$`).exec(path);
  const lead = (host: string, path: string, locks: ("has" | "missing")[] = ["has", "missing"]) => {
    for (const r of vercel.redirects) {
      const is = (c: { value: string }) => new RegExp(c.value).test(host);
      if (fits(r.source, path) && (!locks.includes("has") || r.has.every(is)) && (!locks.includes("missing") || !r.missing.some(is))) return `away to ${r.destination}`;
    }
    const at = vercel.rewrites.find((r) => fits(r.source, path));
    return at ? at.destination.replace(/:path/, fits(at.source, path)![1] ?? "") : "404";
  };
  const OURS = ["www.kanbo.co.uk", "kanbo.co.uk", "kanbo-git-main-team.vercel.app", "kanbo-abc123.vercel.app", "localhost:3000", "localhost", "127.0.0.1:5190"], LINKS = ["links.example", "kanbo-links.example", "links.kanbo.co.uk", "www.kanbo.co.uk.evil.example", "xkanbo.co.uk", "vercel.app.example"];

  it("is the function on every host, so a link domain works the moment it's added, in the region the database is in", () => {
    for (const host of [...OURS, ...LINKS]) for (const path of [`o/${TOKEN}.gif`, `c/${TOKEN}/3`, `u/${TOKEN}`, `u/${TOKEN}/`, "who", "choose", "ping", "sns/abc"]) expect(lead(host, `/e/${path}`), `${host} ${path}`).toBe(`${EVENTS}${path}?forceFunctionRegion=eu-west-1`);
  });

  it("the app and everything else stay where they were on Kanbo's own hosts", () => {
    for (const host of OURS) {
      for (const path of ["/", "/today", "/unsubscribe", "/f/abc", "/email", "/events/1", "/e", "/ex/1"]) expect(lead(host, path), `${host}${path}`).toBe(APP);
      expect(lead(host, "/mcp")).toBe(FN);
    }
  });

  // one mistake here and the app sends everybody round in circles: two conditions, and either alone keeps it on the air
  it("nothing can send www or the bare domain away, even if one of the two conditions isn't understood", () => {
    for (const host of ["www.kanbo.co.uk", "kanbo.co.uk"]) for (const path of ["/", "/today", "/mcp", "/assets/a.js"]) for (const lock of ["has", "missing"] as const) expect(lead(host, path, [lock]), `${host}${path}`).not.toContain("away");
    for (const c of [...vercel.redirects[0].has, ...vercel.redirects[0].missing]) expect(c, "the whole host, however it's compared").toMatchObject({ type: "host", value: expect.stringMatching(/^\^.*\$$/) });
  });

  it("a domain that's only for links shows nothing but links: the rest is Kanbo's own site, for now and not for ever", () => {
    for (const host of LINKS) for (const path of ["/", "/today", "/unsubscribe", "/index.html", "/assets/a.js", "/mcp", "/e", "/email"]) expect(lead(host, path), `${host}${path}`).toBe(`away to ${HOME}`);
    expect(lead("links.example", "/.well-known/acme-challenge/x")).toBe("404");      // Vercel's own, for the certificate
    expect(vercel.redirects).toHaveLength(1);
    expect(vercel.redirects[0].permanent).toBe(false);
  });

  it("is never kept by Vercel: a press it answered itself would never be counted", () => {
    const rule = vercel.headers.find((h) => h.source === "/e/(.*)")!;
    expect(rule.headers).toContainEqual({ key: "x-vercel-enable-rewrite-caching", value: "0" });
  });

  it("has no file in its way: a file wins over a rewrite", () => {
    expect(existsSync(join(root, "public/e"))).toBe(false);
  });
});

describe("the service worker", () => {
  const sw = read("public/sw.js");
  const line = /test\(url\.pathname\)\) return;/;
  it("leaves the MCP paths alone, before anything is cached", () => {
    expect(sw).toMatch(line);
    expect(sw.indexOf("test(url.pathname)) return;")).toBeLessThan(sw.indexOf('req.mode === "navigate"'));
    const m = /if \((\/\^.*\/)\.test\(url\.pathname\)\) return;/.exec(sw);
    const re = new RegExp(m![1].slice(1, -1));
    for (const p of ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/oauth/revoke", "/oauth/prepare", "/oauth-metadata/authorization-server.json", "/e/u/abc", "/e/who"]) {
      expect(re.test(p), p).toBe(true);
    }
    for (const p of ["/oauth/authorize", "/today", "/mcpx", "/assets/index.js", "/email", "/ex/1", "/unsubscribe"]) expect(re.test(p), p).toBe(false);
  });
});

describe("addresses", () => {
  it("point at www, which the bare domain redirects to", () => {
    expect(MCP_ISSUER).toBe("https://www.kanbo.co.uk");
    expect(PROTECTED_RESOURCE_METADATA_URL).toBe("https://www.kanbo.co.uk/.well-known/oauth-protected-resource/mcp");
  });
});

describe("the live check in DEPLOYMENT.md", () => {
  const check = /grep -qE '([^']+)'/.exec(read("DEPLOYMENT.md"))![1];
  const re = new RegExp(check);
  it("matches the discovery documents", () => {
    expect(read("public/oauth-metadata/protected-resource.json")).toMatch(re);
    expect(read("public/oauth-metadata/authorization-server.json")).toMatch(re);
  });
  it("doesn't match the app's own page, which is what an address gets when it's not set up", () => {
    expect(read("index.html")).toContain("https://www.kanbo.co.uk");
    expect(read("index.html")).not.toMatch(re);
  });
  it("makes one real round trip, and the owner's guide says so", () => {
    expect(read("DEPLOYMENT.md")).toMatch(/oauth\/register" -H 'Content-Type: application\/json'/);
    expect(read("DEPLOYMENT.md")).toMatch(/register 201/);
  });
  it("runs steps 1 and 2 only from a folder with the new code, before asking for the token", () => {
    const step = read("DEPLOYMENT.md").split("### Step 16")[1].split("\n---")[0].split("\n### Step ")[0];
    const commands = step.split("\n").filter((l) => /read -s .*supabase (db query|functions deploy)/.test(l));
    expect(commands).toHaveLength(2);
    for (const c of commands) {
      for (const file of ["supabase/migrations/0050_mcp_oauth.sql", "supabase/functions/mcp/index.ts"]) {
        expect(c, file).toContain(`[ -f ${file} ]`);
        expect(read(file).length, file).toBeGreaterThan(0);
      }
      expect(c.indexOf("isn't in this folder yet")).toBeGreaterThan(-1);
      expect(c.indexOf("isn't in this folder yet")).toBeLessThan(c.indexOf("read -s"));
    }
    expect(step).toMatch(/new code isn't in that folder/);
  });
  it("says db.ts's other functions need deploying too", () => {
    const step = read("DEPLOYMENT.md").split("### Step 16")[1].split("\n### Step ")[0];
    for (const fn of ["mcp", "api", "webhook-dispatch", "notion", "slack-app"]) expect(step, fn).toContain(`supabase functions deploy ${fn}`);
    expect(step).not.toMatch(/No other function needs deploying/);
  });
});

describe("the PGlite harness", () => {
  it("opens transactions exactly as the live db.ts does", () => {
    const live = /WITH_USER_SQL =\s*("[^;]+);/.exec(read("supabase/functions/_shared/api/db.ts"))![1];
    const harness = /WITH_USER_SQL =\s*("[^;]+);/.exec(read("supabase/tests/pglite/harness.ts"))![1];
    expect(harness).toBe(live);
  });
});

describe("config.toml", () => {
  it("has the gateway's JWT check off for mcp: it checks its own bearers", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.mcp\]\nverify_jwt = false/);
  });
  it("and for both of Campaigns': mail apps and Amazon carry no JWT, and take a 401 for an answer", () => {
    for (const fn of ["campaigns", "campaign-events"]) expect(read("supabase/config.toml").split(`[functions.${fn}]\n`)[1], fn).toMatch(/^verify_jwt = false\n/);
  });
});

describe("0050", () => {
  const sql = read("supabase/migrations/0050_mcp_oauth.sql");
  it("is recorded, and needs only 0046", () => {
    expect(sql).toContain("insert into public.schema_migrations (version) values ('0050') on conflict (version) do nothing");
    expect(sql).toMatch(/version = '0046'/);
    expect(sql).not.toMatch(/version = '004[789]'/);
  });
  it("clears its own rate-limit rows, and what a stranger can store stays small", () => {
    expect(sql).toMatch(/delete from public\.rate_limits l where l\.ctid in/);
    expect(sql).toMatch(/x\.key like 'kanbo:mcp:%'/);
    expect(sql).toMatch(/not between 1 and 8/);
    expect(sql).toMatch(/length\(u\) > 512/);
  });
  it("doesn't touch anything from 0047, 0048 or 0049", () => {
    // ignore comments: the header says what it doesn't depend on
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    for (const name of ["search_all", "slack_", "approvals", "trash", "kudos", "saved_views", "audit_events", "project_docs"]) {
      expect(code, name).not.toContain(name);
    }
  });
});
