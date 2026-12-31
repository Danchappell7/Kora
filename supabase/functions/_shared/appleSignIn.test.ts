// @vitest-environment node
// The server's part of Sign in with Apple, without Apple: what it's asked, what its answers mean, and that no code
// or token is ever written to a log. The key is made here, and thrown away.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";
import { APP_IDS } from "./appIds.ts";
import { appleClientSecret, appleKeysFromEnv, appleSubs, checkAppleKey, endAppleSignIns, exchangeAppleCode, retryAppleOrphans, revokeApple, type AppleGrant } from "./appleSignIn.ts";
import { forgetPhonePush } from "./phonepush.ts";

const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const SECRET = `KEYID67890.${Buffer.from(ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString()).toString("base64")}`;
const ids = { team: "ABCDE12345", bundle: "app.example", services: "web.example", front: "app.example://open" };
const env = (v?: string) => (k: string) => (k === "APPLE_SIGNIN_KEY" ? v : undefined);
const keys = () => appleKeysFromEnv(env(SECRET), ids)!;
const part = (token: string, i: number) => JSON.parse(Buffer.from(token.split(".")[i], "base64url").toString());
const idToken = (c: object) => `e30.${Buffer.from(JSON.stringify({ iss: "https://appleid.apple.com", aud: "web.example", sub: "001.ada", ...c })).toString("base64url")}.c2ln`;
type Ask = { url: string; form: Record<string, string> };
function apple(answer: (a: Ask) => Response | Promise<Response>) {
  const asked: Ask[] = [];
  const f = vi.fn(async (u: string | URL | Request, i?: RequestInit) => { const a = { url: String(u), form: Object.fromEntries(new URLSearchParams(String(i?.body))) }; asked.push(a); return answer(a); }) as unknown as typeof fetch;
  return { f, asked };
}
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { forgetPhonePush(); warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });
const said = () => JSON.stringify(warn.mock.calls);

describe("what's set up", () => {
  it("is off without the secret or without our team, and a secret that can't be read says so without saying what it is", () => {
    expect(appleKeysFromEnv(env(), ids)).toBeNull();
    expect(appleKeysFromEnv(env(SECRET), { ...ids, team: "" })).toBeNull();
    expect(said()).toBe("[]");
    expect(appleKeysFromEnv(env("KEYID67890.c2VjcmV0"), ids)).toBeNull();
    expect(said()).toContain("APPLE_SIGNIN_KEY can't be read"); expect(said()).not.toContain("c2VjcmV0"); expect(said()).not.toContain("iPhones");
    expect(keys()).toMatchObject({ teamId: "ABCDE12345", bundle: "app.example", services: "web.example", key: { keyId: "KEYID67890" } });
  });
  it("our own ids are the ones the website and the app are made with", () => {
    expect(APP_IDS).toMatchObject({ bundle: "uk.co.kanbo.app", services: "uk.co.kanbo.web", front: "uk.co.kanbo.app://open" });
  });
});

describe("does Apple take the key?", () => {
  it("a code that can't be one is refused for being that when the key is right, and the key is refused first when it isn't", async () => {
    const asked: string[][] = [];
    const says = (status: number, o: unknown) => (async (u: string, i: RequestInit) => { const f = new URLSearchParams(String(i.body)); asked.push([u, f.get("client_id")!, f.get("grant_type")!, String(!!f.get("client_secret"))]); return Response.json(o, { status }); }) as unknown as typeof fetch;
    expect(await checkAppleKey(keys(), "uk.co.kanbo.web", says(400, { error: "invalid_grant" }))).toBe("right");
    expect(await checkAppleKey(keys(), "uk.co.kanbo.app", says(400, { error: "invalid_client" }))).toBe("wrong");
    expect(asked).toEqual(["uk.co.kanbo.web", "uk.co.kanbo.app"].map((id) => ["https://appleid.apple.com/auth/token", id, "authorization_code", "true"]));
    for (const f of [says(503, {}), says(200, "x"), (async () => { throw new Error("offline"); }) as unknown as typeof fetch, (async () => new Response("<html>")) as unknown as typeof fetch])
      expect(await checkAppleKey(keys(), "uk.co.kanbo.web", f)).toBe("no answer");
  });
});

describe("what Apple calls our client secret", () => {
  it("is signed with our key, for one of our ids, and good for five minutes", async () => {
    const t = await appleClientSecret(keys(), "web.example", Date.UTC(2026, 9, 5)), at = Date.UTC(2026, 9, 5) / 1000, [h, c, s] = t.split(".");
    expect(part(t, 0)).toEqual({ alg: "ES256", kid: "KEYID67890", typ: "JWT" });
    expect(part(t, 1)).toEqual({ iss: "ABCDE12345", iat: at, exp: at + 300, aud: "https://appleid.apple.com", sub: "web.example" });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });
});

describe("a code", () => {
  it("is exchanged at Apple; the address people came back to goes with the website's only", async () => {
    const a = apple(({ form }) => Response.json({ id_token: idToken({ aud: form.client_id }), refresh_token: "r.secret" }));
    expect(await exchangeAppleCode(keys(), "web.example", "c.secret", "https://x.example/callback", a.f)).toEqual({ sub: "001.ada", refreshToken: "r.secret" });
    expect(await exchangeAppleCode(keys(), "app.example", "c.secret", null, a.f)).toEqual({ sub: "001.ada", refreshToken: "r.secret" });
    expect(a.asked.map((x) => x.url)).toEqual(Array(2).fill("https://appleid.apple.com/auth/token"));
    expect(a.asked[0].form).toMatchObject({ grant_type: "authorization_code", code: "c.secret", client_id: "web.example", redirect_uri: "https://x.example/callback" });
    expect(part(a.asked[0].form.client_secret, 1).sub).toBe("web.example");
    expect(a.asked[1].form).not.toHaveProperty("redirect_uri"); expect(part(a.asked[1].form.client_secret, 1).sub).toBe("app.example");
  });
  it("gives nothing, and never fails, when Apple refuses it, says something odd or can't be reached; the log has no secret in it", async () => {
    const odd: Array<() => Response | Promise<Response>> = [
      () => Response.json({ error: "invalid_grant", error_description: "c.secret" }, { status: 400 }), () => new Response("<html>"), () => Response.json(null),
      () => Response.json({ id_token: idToken({}) }), () => Response.json({ id_token: "x", refresh_token: "r.secret" }), () => Promise.reject(new Error("c.secret")),
      () => Response.json({ id_token: idToken({ aud: "other.example" }), refresh_token: "r.secret" }), () => Response.json({ id_token: idToken({ iss: "https://other.example" }), refresh_token: "r.secret" }),
      () => Response.json({ id_token: idToken({ sub: "" }), refresh_token: "r.secret" }),
    ];
    for (const o of odd) expect(await exchangeAppleCode(keys(), "web.example", "c.secret", null, apple(o).f)).toBeNull();
    expect(said()).toContain("HTTP 400 invalid_grant"); expect(said()).not.toContain(".secret"); expect(said()).not.toContain("001.ada");
  });
});

describe("ending a sign-in", () => {
  const grant = (sub: string, client_id = "web.example"): AppleGrant => ({ sub, client_id, refresh_token: `r.${sub}` });
  /** apple_grants, as far as this needs it. */
  function table(rows: AppleGrant[], orphans: AppleGrant[] | Error = []) {
    const db = {
      rows,
      from: () => {
        let gone = false; const is: Array<(r: AppleGrant) => boolean> = [];
        const q: Record<string, unknown> = {
          select: () => q, delete: () => { gone = true; return q; },
          in: (c: keyof AppleGrant, v: string[]) => { is.push((r) => v.includes(r[c])); return q; }, eq: (c: keyof AppleGrant, v: string) => { is.push((r) => r[c] === v); return q; },
          then: (ok: (v: unknown) => unknown) => { const hits = db.rows.filter((r) => is.every((f) => f(r))); if (gone) db.rows = db.rows.filter((r) => !hits.includes(r)); return Promise.resolve({ data: gone ? null : hits, error: null }).then(ok); },
        };
        return q;
      },
      rpc: vi.fn(async () => (orphans instanceof Error ? { data: null, error: orphans } : { data: orphans, error: null })),
    };
    return db;
  }

  it("tells Apple, for the id that person signed in with", async () => {
    const a = apple(() => new Response(null, { status: 200 }));
    expect(await revokeApple(keys(), grant("001.ada", "app.example"), a.f)).toBe(true);
    expect(a.asked[0]).toMatchObject({ url: "https://appleid.apple.com/auth/revoke", form: { client_id: "app.example", token: "r.001.ada", token_type_hint: "refresh_token" } });
    expect(part(a.asked[0].form.client_secret, 1).sub).toBe("app.example");
    expect(await revokeApple(keys(), grant("001.ada"), apple(() => Response.json({ error: "invalid_client" }, { status: 400 })).f)).toBe(false);
    expect(await revokeApple(keys(), grant("001.ada"), apple(() => Promise.reject(new Error("r.001.ada"))).f)).toBe(false);
    expect(said()).toContain("invalid_client"); expect(said()).not.toContain("001.ada");
  });

  it("after an account is deleted: theirs only, and what didn't work stays for another day", async () => {
    const db = table([grant("001.ada"), grant("001.ada", "app.example"), grant("001.tom")]);
    const a = apple(({ form }) => new Response(null, { status: form.client_id === "app.example" ? 503 : 200 }));
    await endAppleSignIns(db, keys(), ["001.ada"], a.f);
    expect(a.asked).toHaveLength(2);
    expect(db.rows).toEqual([grant("001.ada", "app.example"), grant("001.tom")]);
    await endAppleSignIns(db, keys(), [], a.f); await endAppleSignIns(db, null, ["001.tom"], a.f);
    expect(a.asked).toHaveLength(2);
    await endAppleSignIns({ from: () => { throw new Error("no table"); } }, keys(), ["001.tom"], a.f);     // (nothing thrown)
  });

  it("once a day the ones nobody signs in with; without 0066, or the key, nothing at all", async () => {
    const db = table([grant("001.gone"), grant("001.ada")], [grant("001.gone")]), a = apple(() => new Response(null));
    await retryAppleOrphans(db, keys(), a.f);
    expect(db.rpc).toHaveBeenCalledWith("apple_orphans", { p_limit: 20 }); expect(db.rows).toEqual([grant("001.ada")]);
    const none = table([], new Error("Could not find the function"));
    await retryAppleOrphans(none, keys(), a.f); await retryAppleOrphans(none, null, a.f);
    expect(none.rpc).toHaveBeenCalledTimes(1); expect(a.asked).toHaveLength(1); expect(said()).toBe("[]");
  });

  it("whose Apple ids: off the account's own sign-ins, never another provider's", () => {
    expect(appleSubs({ identities: [{ provider: "google", identity_data: { sub: "g1" } }, { provider: "apple", identity_data: { sub: "001.ada" } }, { provider: "apple", identity_data: null }] })).toEqual(["001.ada"]);
    expect(appleSubs({})).toEqual([]);
  });
});
