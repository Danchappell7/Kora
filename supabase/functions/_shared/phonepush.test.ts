// @vitest-environment node
// Notices to phones: what Apple and Google are sent, what their answers mean,
// and that nobody's own words go through them. The tokens are checked with
// node:crypto, against keys made here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { apnsRequest, apnsToken, canReach, fcmRequest, fcmToken, forgetPhonePush, phoneWords, readApns, readFcm, sendersFromEnv, sendToPhone, type PhoneRow, type PushSenders } from "./phonepush.ts";
import { dueDigestPush, encodePushMessage, pushToUser, taskEventPush, TEST_PUSH, type PushMessage } from "./webpush.ts";
import { composeBundle, kudosPush, updatePostedPush } from "./notifyCompose.ts";
import { composeCrm } from "./notifyCrm.ts";

const TEAM = "ABCDE12345", KEY = "KEYID67890", U = "00000000-0000-4000-8000-0000000000a1", IOS = "ab".repeat(32);
const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k: { privateKey: KeyObject }) => k.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const b64 = (x: string) => Buffer.from(x).toString("base64");
const APPLE = `${KEY}.${b64(pem(ec))}`;
const ACCOUNT = JSON.stringify({ type: "service_account", project_id: "kanbo-app", client_email: "push@kanbo-app.iam.gserviceaccount.example", private_key: pem(rsa) });
const ids = { team: TEAM, bundle: "app.example" };
const env = (o: Record<string, string>) => (k: string) => o[k];
const all = (): PushSenders => sendersFromEnv(env({ APPLE_PUSH_KEY: APPLE, APPLE_PUSH_KEY_SANDBOX: APPLE, FCM_SERVICE_ACCOUNT: b64(ACCOUNT) }), ids)!;
const phone = (o: Partial<PhoneRow> = {}): PhoneRow => ({ id: "p1", platform: "ios", handle: IOS, handle_kind: "apns", handle_env: "production", details: true, seen_at: "2026-10-01T08:00:00Z", badge: 3, ...o });
const droid = (o: Partial<PhoneRow> = {}): PhoneRow => phone({ id: "p2", platform: "android", handle: "fid-1234567890", handle_kind: "fid", ...o });
const part = (token: string, i: number) => JSON.parse(Buffer.from(token.split(".")[i], "base64url").toString());
const signed = (token: string, key: { publicKey: KeyObject }, dsaEncoding?: "ieee-p1363") => {
  const [h, c, s] = token.split(".");
  return verify("sha256", Buffer.from(`${h}.${c}`), { key: key.publicKey, ...(dsaEncoding ? { dsaEncoding } : {}) }, Buffer.from(s, "base64url"));
};
const NOW = Date.UTC(2026, 9, 5, 8, 0);
type Ask = { url: string; headers: Record<string, string>; body: string };
/** Google's sign-in answers, and `answer` everything else; what was asked is kept. */
function net(answer: (a: Ask, n: number) => Response | Promise<Response>, token: () => Response = () => Response.json({ access_token: "ya29.x", expires_in: 3599 })) {
  const asked: Ask[] = []; let tokens = 0;
  const fetch = vi.fn(async (u: string | URL | Request, i?: RequestInit) => {
    const a = { url: String(u), headers: (i?.headers ?? {}) as Record<string, string>, body: String(i?.body ?? "") };
    if (a.url.startsWith("https://oauth2.")) { tokens++; return token(); }
    asked.push(a); return answer(a, asked.length);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked, tokens: () => tokens };
}
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { forgetPhonePush(); warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });
const said = () => warn.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");

describe("what's set up", () => {
  it("is off until a secret is there, one kind at a time", () => {
    expect(sendersFromEnv(env({}), ids)).toBeNull();
    expect(said()).toBe("");
    const google = sendersFromEnv(env({ FCM_SERVICE_ACCOUNT: ACCOUNT }), ids)!;   // (as it is, or as base64)
    expect(google).toMatchObject({ vapid: null, apns: null, fcm: { projectId: "kanbo-app" } });
    expect(canReach(droid(), google)).toBe(true); expect(canReach(phone(), google)).toBe(false);
    const apple = sendersFromEnv(env({ APPLE_PUSH_KEY: APPLE }), ids)!;
    expect(apple.apns).toMatchObject({ teamId: TEAM, topic: "app.example", production: { keyId: KEY }, sandbox: null });
    expect(canReach(phone(), apple)).toBe(true); expect(canReach(phone({ handle_env: "sandbox" }), apple)).toBe(false); expect(canReach(droid(), apple)).toBe(false);
  });
  it("an iPhone's needs our team too: until that's in the code, it says so and stays off", () => {
    expect(sendersFromEnv(env({ APPLE_PUSH_KEY: APPLE }), { ...ids, team: "" })).toBeNull();
    expect(said()).toContain("our team at Apple");
  });
  it("one that can't be read is off, and named; what's in it never is", () => {
    const bad = { APPLE_PUSH_KEY: b64(pem(ec)), APPLE_PUSH_KEY_SANDBOX: `${KEY}.${b64("not a key")}`, FCM_SERVICE_ACCOUNT: `{"project_id":"kanbo-app","private_key":"sssh` };
    expect(sendersFromEnv(env(bad), ids)).toBeNull();
    for (const name of Object.keys(bad)) expect(said()).toContain(name);
    for (const v of ["sssh", b64(pem(ec)).slice(0, 30), "not a key", b64("not a key")]) expect(said()).not.toContain(v);
  });
});

describe("tokens", () => {
  it("Apple's: signed with our key, used again for 40 minutes, never renewed twice in 20", async () => {
    const k = all().apns!.production!, t = await apnsToken(k, TEAM, NOW);
    expect(part(t, 0)).toEqual({ alg: "ES256", kid: KEY, typ: "JWT" });
    expect(part(t, 1)).toEqual({ iss: TEAM, iat: NOW / 1000 });
    expect(signed(t, ec, "ieee-p1363")).toBe(true);
    expect(await apnsToken(k, TEAM, NOW + 39 * 60_000)).toBe(t);
    expect(await apnsToken(k, TEAM, NOW + 19 * 60_000, true)).toBe(t);
    expect(await apnsToken(k, TEAM, NOW + 21 * 60_000, true)).not.toBe(t);
    forgetPhonePush(); await apnsToken(k, TEAM, NOW);
    expect(part(await apnsToken(k, TEAM, NOW + 41 * 60_000), 1).iat).toBe(NOW / 1000 + 41 * 60);
  });
  it("Google's: our signature for an access token, used until five minutes before it runs out", async () => {
    const k = all().fcm!; let form = "";
    const f = vi.fn(async (_u: unknown, i?: RequestInit) => { form = String(i?.body); return Response.json({ access_token: `t${f.mock.calls.length}`, expires_in: 3600 }); });
    const ask = (at: number) => fcmToken(k, f as unknown as typeof fetch, at);
    expect(await ask(NOW)).toBe("t1");
    const q = new URLSearchParams(form), t = q.get("assertion")!;
    expect(q.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(part(t, 1)).toEqual({ iss: k.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: NOW / 1000, exp: NOW / 1000 + 3600 });
    expect(signed(t, rsa)).toBe(true);
    expect(await ask(NOW + 54 * 60_000)).toBe("t1");
    expect(await ask(NOW + 56 * 60_000)).toBe("t2");
  });
});

describe("what goes out", () => {
  const talk = taskEventPush("comment", "Ana Lima", "Write the brief", "t-1", "c-9");
  it("to an iPhone: its address, our app, the words, the number on the icon, and what the buttons need", () => {
    const r = apnsRequest(phone(), U, talk, "app.example", { now: NOW, ttl: 600 });
    expect(r.url).toBe(`https://api.push.apple.com/3/device/${IOS}`);
    expect(r.headers).toEqual({ "apns-topic": "app.example", "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(NOW / 1000 + 600), "apns-collapse-id": "task-t-1" });
    expect(JSON.parse(r.body)).toEqual({
      aps: { alert: { title: "Ana Lima commented", body: "Write the brief" }, badge: 3, sound: "default", "thread-id": "task-t-1", category: "talk" },
      url: "/?task=t-1&comment=c-9", user: U, kind: "comment", task: "t-1", comment: "c-9",
    });
    expect(apnsRequest(phone({ handle_env: "sandbox" }), U, talk, "x").url).toContain("https://api.sandbox.push.apple.com/");
    // a task that's due may come through a Focus; nothing else may
    expect(JSON.parse(apnsRequest(phone(), U, { ...talk, kind: "due", buttons: "due" }, "x").body).aps).toMatchObject({ category: "due", "interruption-level": "time-sensitive" });
    expect(r.body).not.toContain("interruption-level");
    // Apple takes 64 bytes there, plain ones
    const long = apnsRequest(phone(), U, { ...talk, tag: `ü ${"x".repeat(90)}` }, "x").headers["apns-collapse-id"];
    expect(long).toBe("x".repeat(64));
  });
  it("to an Android phone: data only, so the app draws it", () => {
    const r = fcmRequest(droid(), U, talk, "kanbo-app", { ttl: 600 }), m = JSON.parse(r.body).message;
    expect(r.url).toBe("https://fcm.googleapis.com/v1/projects/kanbo-app/messages:send");
    expect(m).toEqual({
      fid: "fid-1234567890", android: { priority: "HIGH", ttl: "600s" },
      data: { title: "Ana Lima commented", body: "Write the brief", url: "/?task=t-1&comment=c-9", user: U, kind: "comment", task: "t-1", comment: "c-9", tag: "task-t-1", pile: "task-t-1", channel: "tasks", count: "3", buttons: "talk" },
    });
    expect(Object.values(m.data).every((v) => typeof v === "string")).toBe(true);   // (Google takes nothing else there)
    expect(JSON.parse(fcmRequest(droid({ handle_kind: "fcm" }), U, talk, "k").body).message).toMatchObject({ token: "fid-1234567890" });
    expect(JSON.parse(fcmRequest(droid({ badge: 0 }), U, talk, "k").body).message.data.count).toBe("1");
  });
  it("each kind has its own switch on Android, and its own pile", () => {
    const of = (m: PushMessage) => { const d = JSON.parse(fcmRequest(droid(), U, m, "k").body).message.data; return [d.channel, d.pile]; };
    expect(of(taskEventPush("mention", "Ana", "B", "t-1"))).toEqual(["people", "task-t-1"]);
    expect(of(taskEventPush("assigned", "Ana", "B", "t-1"))).toEqual(["tasks", "task-t-1"]);
    expect(of(kudosPush("Theo", "👏", "", "B", "t-1"))).toEqual(["people", "task-t-1"]);
    expect(of(dueDigestPush([{ title: "A", due_date: "2026-10-05" }], "2026-10-05"))).toEqual(["today", "due-2026-10-05"]);
    expect(of({ title: "x", body: "", url: "/crm/tasks?ws=w-1", tag: "crm-n1" })).toEqual(["crm", "crm-w-1"]);
  });
  it("fits into the 4 KB they take, whatever the alphabet", () => {
    const wide = { ...talk, title: "𝔘".repeat(400), body: "𝔘".repeat(900), url: `/p/${"y".repeat(480)}` };
    for (const b of [apnsRequest(phone(), U, wide, "x").body, fcmRequest(droid(), U, wide, "k").body]) { expect(Buffer.byteLength(b)).toBeLessThanOrEqual(4096); expect(() => JSON.parse(b)).not.toThrow(); }
  });
  it("only ever opens one of our own pages", () => {
    for (const url of ["https://evil.example/", "//evil.example", "javascript:alert(1)"]) expect(JSON.parse(apnsRequest(phone(), U, { ...talk, url }, "x").body).url).toBe("/");
  });
});

describe("what Apple and Google get to read", () => {
  const SECRET = "the salary is 40";
  const crm = composeCrm([{ id: "n1", workspaceId: "w-1", userId: U, kind: "mention", title: "Maya mentioned you", body: SECRET, link: "/crm/tasks", actor: "Maya", asks: false } as never], "").push!;
  const messages: [string, PushMessage][] = [
    ["kudos", kudosPush("Theo Vance", "👏", SECRET, "Launch deck", "t-1")],
    ["an update that asks", updatePostedPush({ actorName: "Sana", projectName: "Launch", projectId: "p-1", status: "on_track", summary: SECRET, ask: SECRET })],
    ["the CRM", crm],
  ];
  it.each(messages)("%s: never somebody's own words, though a browser (which gets it sealed) does", (_n, m) => {
    expect(new TextDecoder().decode(encodePushMessage(m))).toContain(SECRET);
    for (const b of [apnsRequest(phone(), U, m, "x").body, fcmRequest(droid(), U, m, "k").body]) expect(b).not.toContain(SECRET);
    expect(phoneWords(m, true).title).toBe(m.title);
    expect(phoneWords({ ...m, phoneTitle: "Something new in your CRM" }, true).title).toBe("Something new in your CRM");
  });
  it("a browser isn't sent the phones' extra parts", () => {
    expect(Object.keys(JSON.parse(new TextDecoder().decode(encodePushMessage(kudosPush("Theo", "👏", "Nice", "Deck", "t-1"))))).sort()).toEqual(["body", "kind", "tag", "title", "url"]);
  });
  it("several on one task: who and which task, and the same buttons as one", () => {
    const row = (kind: string, actor: string) => ({ kind, task_id: "t-1", title: "Launch deck", actor_name: actor, created_at: "2026-10-05T08:00:00Z", payload: { v: 1, line: "x", url: "/?task=t-1" } }) as never;
    expect(composeBundle([row("comment", "Sana"), row("comment", "Theo")], "").push).toMatchObject({ task: "t-1", buttons: "talk" });
    expect(composeBundle([row("assigned", "Sana"), row("status", "Theo")], "").push).toMatchObject({ task: "t-1", buttons: "given" });
  });
  it("no names or titles where that phone has them switched off", () => {
    const quiet = { details: false }, m = taskEventPush("mention", "Ana Lima", "Write the brief", "t-1");
    for (const b of [apnsRequest(phone(quiet), U, m, "x").body, fcmRequest(droid(quiet), U, m, "k").body]) { expect(b).not.toMatch(/Ana|brief/); expect(b).toContain("Something new in your Inbox"); }
    expect(phoneWords(dueDigestPush([{ title: "Pay Maya", due_date: "2026-10-05" }], "2026-10-05"), false)).toEqual({ title: "Kanbo", body: "Some of your tasks are due" });
    expect(phoneWords(crm, false).body).toBe("Something new in your CRM");
    expect(phoneWords(TEST_PUSH, false).title).toBe(TEST_PUSH.title);   // the test has nothing to hide
  });
});

describe("what they answer", () => {
  const g = (status: number, code?: string, message = "") => readFcm(status, JSON.stringify({ error: { code: status, message, status: "X", details: code ? [{ "@type": "…FcmError", errorCode: code }] : [] } }));
  it("Apple", () => {
    const a = (status: number, reason?: string, more = {}) => readApns(status, reason ? JSON.stringify({ reason, ...more }) : "");
    expect(a(200)).toEqual({ outcome: "sent", status: 200 });
    expect(a(410, "Unregistered", { timestamp: 1700000000000 })).toMatchObject({ outcome: "dead", since: 1700000000000 });
    expect(a(400, "BadDeviceToken").outcome).toBe("dead");
    for (const [s, r] of [[403, "InvalidProviderToken"], [403, "BadCertificateEnvironment"], [400, "DeviceTokenNotForTopic"], [400, "TopicDisallowed"]] as const) expect(a(s, r).outcome).toBe("settings");
    for (const [s, r] of [[429, "TooManyRequests"], [500, "InternalServerError"], [503, "ServiceUnavailable"]] as const) expect(a(s, r).outcome).toBe("later");
    for (const [s, r] of [[413, "PayloadTooLarge"], [400, "BadCollapseId"]] as const) expect(a(s, r).outcome).toBe("refused");
    expect(a(502).outcome).toBe("later");   // (no JSON at all)
  });
  it("Google: the wrong project isn't a dead phone", () => {
    expect(readFcm(200, "{}").outcome).toBe("sent");
    expect(g(404, "UNREGISTERED").outcome).toBe("dead");
    expect(g(400, "INVALID_ARGUMENT", "The registration token is not a valid FCM registration token").outcome).toBe("dead");
    expect(g(400, "INVALID_ARGUMENT", "Invalid value at 'message.data'").outcome).toBe("refused");
    for (const [s, c] of [[403, "SENDER_ID_MISMATCH"], [401, "THIRD_PARTY_AUTH_ERROR"], [403, undefined]] as const) expect(g(s, c).outcome).toBe("settings");
    for (const [s, c] of [[429, "QUOTA_EXCEEDED"], [503, "UNAVAILABLE"], [500, "INTERNAL"]] as const) expect(g(s, c).outcome).toBe("later");
  });
});

describe("sending to one phone", () => {
  it("each to its own, with its own token", async () => {
    const n = net(() => new Response("{}", { status: 200 }));
    expect(await sendToPhone(phone(), U, TEST_PUSH, all(), { fetch: n.fetch, now: NOW })).toMatchObject({ outcome: "sent" });
    expect(await sendToPhone(droid(), U, TEST_PUSH, all(), { fetch: n.fetch, now: NOW })).toMatchObject({ outcome: "sent" });
    expect(n.asked[0].headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(n.asked[1].headers.Authorization).toBe("Bearer ya29.x");
    expect(n.asked[0].url).not.toContain("googleapis"); expect(n.tokens()).toBe(1);
  });
  it("Apple says our token is too old: once more with a new one", async () => {
    await apnsToken(all().apns!.production!, TEAM, NOW - 30 * 60_000);
    const n = net((_a, i) => (i === 1 ? Response.json({ reason: "ExpiredProviderToken" }, { status: 403 }) : new Response("", { status: 200 })));
    expect((await sendToPhone(phone(), U, TEST_PUSH, all(), { fetch: n.fetch, now: NOW })).outcome).toBe("sent");
    expect(n.asked).toHaveLength(2); expect(n.asked[0].headers.authorization).not.toBe(n.asked[1].headers.authorization);
    const always = net(() => Response.json({ reason: "ExpiredProviderToken" }, { status: 403 }));
    expect((await sendToPhone(phone(), U, TEST_PUSH, all(), { fetch: always.fetch, now: NOW })).outcome).toBe("settings");
    expect(always.asked).toHaveLength(2);
  });
  it("no answer, no line, or Google's sign-in busy: later. Our account refused: settings, said once and without its name", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    for (const p of [phone(), droid()]) expect((await sendToPhone(p, U, TEST_PUSH, all(), { fetch: down })).outcome).toBe("later");
    const slow = ((_u: unknown, i: RequestInit) => new Promise((_r, no) => i.signal!.addEventListener("abort", () => no(new Error("aborted"))))) as unknown as typeof fetch;
    for (const p of [phone(), droid()]) expect((await sendToPhone(p, U, TEST_PUSH, all(), { fetch: slow, timeoutMs: 20 })).outcome).toBe("later");
    const ok = () => new Response("{}", { status: 200 });
    expect((await sendToPhone(droid(), U, TEST_PUSH, all(), { fetch: net(ok, () => new Response("busy", { status: 503 })).fetch })).outcome).toBe("later");
    const no = net(ok, () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    for (let i = 0; i < 2; i++) expect((await sendToPhone(droid(), U, TEST_PUSH, all(), { fetch: no.fetch })).outcome).toBe("settings");
    expect(no.asked).toHaveLength(0); expect(warn).toHaveBeenCalledTimes(1); expect(said()).not.toContain("gserviceaccount");
  });
  it("a kind that isn't set up is off, and nothing is asked", async () => {
    const n = net(() => new Response("", { status: 200 }));
    expect((await sendToPhone(phone(), U, TEST_PUSH, { ...all(), apns: null }, { fetch: n.fetch })).outcome).toBe("off");
    expect((await sendToPhone(droid(), U, TEST_PUSH, { ...all(), fcm: null }, { fetch: n.fetch })).outcome).toBe("off");
    expect(n.fetch).not.toHaveBeenCalled();
  });
});

/** push_subscriptions and app_devices, as far as pushToUser uses them. */
function rows(o: { phones?: PhoneRow[]; versions?: { id: string; app_version: string | null }[] | Error; browsers?: Record<string, unknown>[]; phoneError?: unknown; webError?: unknown }) {
  const changed: { id: unknown; handle: unknown; patch: Record<string, unknown> }[] = [], asked: string[] = [];
  const from = (t: string) => {
    const f: Record<string, unknown> = {}; let patch: Record<string, unknown> | null = null;
    const q = { select: () => q, order: () => q, limit: () => q, delete: () => q, update: (p: Record<string, unknown>) => { patch = p; return q; }, eq: (k: string, v: unknown) => { f[k] = v; return q; },
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => {
        asked.push(patch ? `change ${t}` : t);
        if (patch) changed.push({ id: f.id, handle: f.handle, patch });
        else if (t === "app_devices") return (o.versions instanceof Error ? Promise.reject(o.versions) : Promise.resolve({ data: o.versions ?? [], error: null })).then(ok, no);
        return Promise.resolve(patch ? { data: null, error: null } : { data: o.webError ? null : o.browsers ?? [], error: o.webError ?? null }).then(ok, no);
      } };
    return q;
  };
  return { changed, asked, db: { from, rpc: async (fn: string, a: Record<string, unknown>) => { asked.push(`${fn} ${a.p_user}`); return { data: o.phoneError ? null : o.phones ?? [], error: o.phoneError ?? null }; } } };
}

describe("to everything a person has (pushToUser)", () => {
  const only = (): PushSenders => ({ ...all(), vapid: null });
  it("every phone gets it, and what worked is noted", async () => {
    const d = rows({ phones: [phone(), droid()] }), n = net(() => new Response("{}", { status: 200 }));
    expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: n.fetch, now: NOW })).toEqual({ total: 2, sent: 2, failed: 0, pruned: 0 });
    expect(d.asked[0]).toBe(`app_devices_to_push ${U}`);
    expect(d.changed.map((c) => [c.id, c.patch])).toEqual(expect.arrayContaining([["p1", { push_ok_at: new Date(NOW).toISOString() }], ["p2", { push_ok_at: new Date(NOW).toISOString() }]]));
  });
  it("a dead address is emptied, only if it's still that one; the phone's row (and its key) stays", async () => {
    const d = rows({ phones: [phone()] }), n = net(() => Response.json({ reason: "Unregistered", timestamp: NOW }, { status: 410 }));
    expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: n.fetch, now: NOW })).toEqual({ total: 1, sent: 0, failed: 0, pruned: 1 });
    expect(d.changed).toEqual([{ id: "p1", handle: IOS, patch: { handle: null, handle_kind: null } }]);
  });
  it("…but not one the app has given us again since Apple gave it up", async () => {
    const d = rows({ phones: [phone({ seen_at: "2026-10-05T09:00:00Z" })] }), n = net(() => Response.json({ reason: "Unregistered", timestamp: NOW }, { status: 410 }));
    expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: n.fetch, now: NOW })).toMatchObject({ failed: 1, pruned: 0 });
    expect(d.changed).toEqual([]);
  });
  it("our keys are wrong, or they're busy: every phone stays", async () => {
    for (const r of [() => Response.json({ reason: "InvalidProviderToken" }, { status: 403 }), () => new Response("", { status: 503 })]) {
      const d = rows({ phones: [phone(), droid()] });
      expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: net(r).fetch, now: NOW })).toEqual({ total: 2, sent: 0, failed: 2, pruned: 0 });
      expect(d.changed).toEqual([]);
    }
  });
  it("one phone by its row, or one browser: nothing else", async () => {
    const d = rows({ phones: [phone(), droid()] }), n = net(() => new Response("{}", { status: 200 }));
    expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: n.fetch, device: "p2" })).toMatchObject({ total: 1, sent: 1 });
    expect(n.asked.map((a) => new URL(a.url).host)).toEqual(["fcm.googleapis.com"]);
    expect(await pushToUser(d.db, U, TEST_PUSH, only(), { fetch: n.fetch, endpoint: "https://fcm.googleapis.com/fcm/send/a" })).toMatchObject({ total: 0 });
  });
  it("asks once, for phones and browsers together, and only when there's one", async () => {
    const allow = vi.fn(async () => false), n = net(() => new Response("{}", { status: 200 }));
    expect(await pushToUser(rows({}).db, U, TEST_PUSH, only(), { fetch: n.fetch, allow })).toMatchObject({ total: 0 });
    expect(allow).not.toHaveBeenCalled();
    expect(await pushToUser(rows({ phones: [phone(), droid()] }).db, U, TEST_PUSH, only(), { fetch: n.fetch, allow })).toMatchObject({ total: 2, sent: 0, skipped: true });
    expect(allow).toHaveBeenCalledTimes(1); expect(n.fetch).not.toHaveBeenCalled();
  });
  it("before 0065 there are no phones; one that can't be read is tried again, unless something got through", async () => {
    const n = net(() => new Response("{}", { status: 200 })), go = (o: Parameters<typeof rows>[0]) => pushToUser(rows(o).db, U, TEST_PUSH, only(), { fetch: n.fetch });
    expect(await go({ phoneError: { code: "PGRST202", message: "Could not find the function public.app_devices_to_push(p_user) in the schema cache" } })).toEqual({ total: 0, sent: 0, failed: 0, pruned: 0 });
    expect(said()).toBe("");
    expect(await go({ phoneError: { code: "57014", message: "canceling statement due to statement timeout" } })).toEqual({ total: 0, sent: 0, failed: 0, pruned: 0, readFailed: true });
  });
  it("the newer buttons go only to an app that says it knows them; any other, and one that can't be asked about, gets the notice as it always was", async () => {
    const asksIt: PushMessage = { title: "Ana asked for your approval", body: "Order the sign", url: "/?task=t-1", tag: "approval-a", kind: "approval", task: "t-1", approval: { id: "a-1", asked: "f".repeat(32) } };
    const given = taskEventPush("assigned", "Ana", "Order the sign", "t-1"), crm: PushMessage = { title: "Ana mentioned you", body: "", url: "/crm/o/x/y/comments", tag: "crm-n", crm: "c-1" };
    const got = async (m: PushMessage, versions: Parameters<typeof rows>[0]["versions"], more: Partial<PhoneRow> = {}) => {
      const d = rows({ phones: [phone(more), droid(more)], versions }), n = net(() => new Response("{}", { status: 200 }));
      await pushToUser(d.db, U, m, only(), { fetch: n.fetch, now: NOW });
      const of = (host: string) => JSON.parse(n.asked.find((a) => a.url.includes(host))!.body); const apple = of("apple"), google = of("fcm").message.data;
      const { category } = apple.aps; expect(category).toBe(google.buttons); for (const k of ["approval", "asked", "crm"]) expect(apple[k]).toBe(google[k]);
      return [category, apple.approval, apple.asked, apple.crm, d.asked.filter((x) => x === "app_devices").length];
    };
    const both = (v: string | null) => ["p1", "p2"].map((id) => ({ id, app_version: v })), none = undefined;
    expect(await got(asksIt, both("1.1+press"))).toEqual(["approve", "a-1", "f".repeat(32), none, 1]);
    expect(await got(asksIt, both("1.1+press"), { details: false })).toEqual([none, none, none, none, 1]);   // (nobody approves what they can't see)
    expect(await got(given, both("1.1+press"))).toEqual(["today", none, none, none, 1]); expect(await got(crm, both("1.1+other+press"))).toEqual(["answer", none, none, "c-1", 1]);
    for (const v of [both("1.1"), both(null), both("1.1+pressing"), [], new Error("no answer")]) {
      expect(await got(asksIt, v)).toEqual([none, none, none, none, 1]); expect((await got(given, v))[0]).toBe("given"); expect((await got(crm, v)).slice(0, 4)).toEqual([none, none, none, none]);
    }
    expect((await got(taskEventPush("comment", "Ana", "B", "t-1"), both("1.1+press")))).toEqual(["talk", none, none, none, 0]);   // (a notice that has none of them costs nothing more)
    expect(new TextDecoder().decode(encodePushMessage({ ...asksIt, crm: "c-1" }))).not.toMatch(/a-1|c-1|fff/);                      // (a browser is never sent any of it)
  });
  it("with nothing for phones set up, nobody asks the database about them", async () => {
    const d = rows({ phones: [phone()] });
    expect(await pushToUser(d.db, U, TEST_PUSH, { vapid: null, apns: null, fcm: null }, {})).toMatchObject({ total: 0 });
    expect(d.asked).toEqual([]);
  });
});
