// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bouncesFor, CONFIGURATION_SET, fromHeader, scrub, sesApi, signAws, TOO_BIG, type MailOut, type MailTo, type Said } from "./ses.ts";
import { TOPIC } from "./sns.ts";
import { CampaignsWorld, type Next } from "./testkit.ts";

const DOMAIN = "news.northwind.example", TENANT = "ws-0123456789ab";
const mail: MailOut = { from: `"Northwind Studio" <hello@${DOMAIN}>`, replyTo: "team@northwind.example", subject: "Two new classes, {{t0}}", html: "<p>Hi {{h0}}</p><img src=\"https://links.example/e/o/{{k}}.gif\">", text: "Hi {{t0}}", tenant: TENANT };
const person = (to: string, name = "Ada", contact = 7): MailTo => ({ to, values: { h0: name, t0: name, k: `1-${contact}-x` }, unsubscribe: `https://links.example/e/u/1-${contact}-x`, tags: { campaign: "1", contact: String(contact) } });
function setUp() {
  const w = new CampaignsWorld(); w.amazon.ready(DOMAIN, TENANT);
  return { w, a: w.amazon, api: sesApi(w.amazon.env, w.fetch, { now: () => new Date(w.time), sleep: async (ms) => { w.pass(ms); } }) };
}
const each = (x: unknown) => (x as { each: Said[] }).each, all = (x: unknown) => (x as { all: Said }).all;

describe("signing", () => {
  const key = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
  it("gives the signatures in Amazon's own published cases", async () => {
    const at = new Date("2015-08-30T12:36:00Z"), base = { host: "example.amazonaws.com", path: "/", region: "us-east-1", service: "service" };
    expect((await signAws({ ...base, method: "GET" }, key, at)).signature).toBe("5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
    expect((await signAws({ ...base, method: "POST", body: "Param1=value1", headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": "13", "x-amz-content-sha256": "9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e" } }, key, at)).signature).toBe("d3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b");
  });
  it("encodes a path twice, and puts the question's parts in", async () => {
    const at = new Date("2026-12-29T12:00:00Z"), base = { method: "GET", host: "email.eu-west-2.amazonaws.com", region: "eu-west-2", service: "ses" };
    expect((await signAws({ ...base, path: "/v2/email/account" }, key, at)).signature).toBe("0a80f83f5b87a9dab6ebd383b5dfbf8c6a4cae4f54486f7c333813e5bfef35ba");
    const r = await signAws({ ...base, path: "/v2/email/suppression/addresses/ada%40acme.example", query: { TenantName: "ws-1" } }, key, at);
    expect([r.signature, r.url]).toEqual(["272b78c417274502e11c8ba59e54a3aaff4ffc143a7b12286af5b26379c4892a", "https://email.eu-west-2.amazonaws.com/v2/email/suppression/addresses/ada%40acme.example?TenantName=ws-1"]);
  });
});

describe("one email to many", () => {
  it("each gets their own, with their own way out, and sees nobody else", async () => {
    const { a, api } = setUp();
    const nasty = `Ada "Bo" {{t0}} {{k}} </p><script>alert(1)</script> \\ ’é`;
    const out = await api.send(mail, [person("ada@acme.example", nasty, 7), person("bo@acme.example", "Bo", 8)]);
    expect(each(out).map((s) => s.verdict)).toEqual(["sent", "sent"]);
    // a name is what it is: nothing in it is filled in, and nothing of it is in anybody else's email
    expect(a.sent.map((m) => [m.to, m.subject, m.text, m.headers["List-Unsubscribe"], m.headers["List-Unsubscribe-Post"], m.tags, m.replyTo])).toEqual([
      ["ada@acme.example", `Two new classes, ${nasty}`, `Hi ${nasty}`, "<https://links.example/e/u/1-7-x>", "List-Unsubscribe=One-Click", { campaign: "1", contact: "7" }, "team@northwind.example"],
      ["bo@acme.example", "Two new classes, Bo", "Hi Bo", "<https://links.example/e/u/1-8-x>", "List-Unsubscribe=One-Click", { campaign: "1", contact: "8" }, "team@northwind.example"]]);
    expect(a.sent[1].html).toBe("<p>Hi Bo</p><img src=\"https://links.example/e/o/1-8-x.gif\">");
  });
  it("says what each refusal is about", async () => {
    const { a, api } = setUp();
    const says: Record<string, [string, number?]> = {
      SUCCESS: ["sent"], INVALID_PARAMETER: ["person"], FAILED: ["person"], MESSAGE_REJECTED: ["content"], TRANSIENT_FAILURE: ["later"], MAIL_FROM_DOMAIN_NOT_VERIFIED: ["setup"], CONFIGURATION_SET_NOT_FOUND: ["setup"], TEMPLATE_NOT_FOUND: ["setup"], INVALID_SENDING_POOL_NAME: ["setup"],
      ACCOUNT_THROTTLED: ["account", 1], ACCOUNT_DAILY_QUOTA_EXCEEDED: ["account", 30], ACCOUNT_SENDING_PAUSED: ["account", 5], ACCOUNT_SUSPENDED: ["account", 30], CONFIGURATION_SET_SENDING_PAUSED: ["account", 5],
      SOMETHING_NEW: ["unknown"],                                                    // it may have gone: never "sent", and never to be tried again
    };
    a.next.push(Object.keys(says));
    const got = each(await api.send(mail, Object.keys(says).map((_, i) => person(`p${i}@acme.example`))));
    expect(got.map((s) => [s.code, s.verdict, s.minutes])).toEqual(Object.entries(says).map(([k, [v, m]]) => [k, v, m]));
    expect(JSON.stringify(got)).not.toMatch(/acme|@/);
  });
  it.each<[string, Next, object]>([
    ["too fast, by its number", { status: 429, type: "TooManyRequestsException", message: "Maximum sending rate exceeded." }, { verdict: "account", code: "ACCOUNT_THROTTLED", minutes: 1 }],
    ["too fast, by its name", { status: 400, type: "ThrottlingException" }, { verdict: "account", code: "ACCOUNT_THROTTLED", minutes: 1 }],
    ["the day is used up", { status: 429, type: "TooManyRequestsException", message: "Daily message quota exceeded." }, { verdict: "account", code: "ACCOUNT_DAILY_QUOTA_EXCEEDED", minutes: 30 }],
    ["we're stopped", { status: 400, type: "AccountSuspendedException" }, { verdict: "account", code: "ACCOUNT_SUSPENDED", minutes: 30 }],
    ["paused", { status: 400, type: "SendingPausedException" }, { verdict: "account", code: "ACCOUNT_SENDING_PAUSED", minutes: 5 }],
    ["the key is wrong", { status: 403, type: "SignatureDoesNotMatch", message: "Credential=AKIAABCDEFGHIJKLMNOP/x" }, { verdict: "account", code: "SignatureDoesNotMatch", minutes: 10 }],
    ["something new", { status: 418, type: "TeapotException" }, { verdict: "account", code: "TeapotException", minutes: 10 }],
    ["the brand's domain", { status: 400, type: "MailFromDomainNotVerifiedException" }, { verdict: "setup", code: "MAIL_FROM_DOMAIN_NOT_VERIFIED" }],
    ["a set that isn't there", { status: 404, type: "NotFoundException" }, { verdict: "setup", code: "NOT_FOUND" }],
    ["what's in it", { status: 400, type: "BadRequestException", message: "Illegal address <ada@acme.example>" }, { verdict: "content", code: "BAD_REQUEST", words: "Illegal address <an address>" }],
    ["what's in it, by its other name", { status: 400, type: "MessageRejected" }, { verdict: "content", code: "MESSAGE_REJECTED" }],
    ["its size", { status: 413 }, { verdict: "content", code: TOO_BIG }],
  ])("a call refused whole went to nobody: %s", async (_n, next, want) => {
    const { a, api } = setUp(); a.next.push(next);
    expect(all(await api.send(mail, [person("ada@acme.example")]))).toMatchObject(want);
    expect(a.sent).toEqual([]);
  });
  it.each<[string, Next, string]>([["no answer, and it had gone", "vanish", "NO_ANSWER"], ["no answer", "lost", "NO_ANSWER"], ["one answer missing", "short", "SHORT_ANSWER"], ["somebody's error page", "page", "NO_ANSWER"],
    ["Amazon's own trouble", { status: 503, type: "ServiceUnavailable" }, "HTTP_503"], ["it took too long", { status: 408 }, "HTTP_408"]])("nobody can tell, and it says so: %s", async (_n, next, why) => {
    const { a, api } = setUp(); a.next.push(next);
    expect(await api.send(mail, [person("ada@acme.example"), person("bo@acme.example")])).toEqual({ unknown: why });
  });
  it("is asked once, on a line of its own, whatever the runtime would like to do when that line goes dead", async () => {
    const { w, a } = setUp(), asked: [string, any][] = [], now = () => new Date(w.time), sleep = async (ms: number) => { w.pass(ms); };
    const api = sesApi(a.env, (async (u: any, i: any) => { asked.push([String(u), i]); return await w.fetch(u, i); }) as typeof fetch, { now, sleep });
    a.next.push("vanish"); expect(await api.send(mail, [person("ada@acme.example")])).toEqual({ unknown: "NO_ANSWER" });
    await api.account(); await api.addDomain("other.northwind.example", TENANT);
    expect(asked).toHaveLength(3); expect(a.sent.map((m) => m.to)).toEqual(["ada@acme.example"]);
    for (const [, i] of asked) { expect([i.headers.connection, i.redirect]).toEqual(["close", "manual"]); if (i.method !== "GET" && i.method !== "DELETE") expect(i.body).toBeInstanceOf(Blob); }
    // what the runtime does with words: Deno 2.8 and 2.9 ask again by themselves, and she's sent it twice more
    const [u, i] = asked[0]; a.next.push("vanish"); await w.fetch(u, { ...i, body: await i.body.text() });
    expect(a.sent.map((m) => m.to)).toEqual(Array(3).fill("ada@acme.example"));
  });
  it("one that's bigger than Amazon takes isn't tried", async () => {
    const { a, api } = setUp();
    expect(all(await api.send({ ...mail, html: "x".repeat(960_000) }, [person("ada@acme.example")])).code).toBe(TOO_BIG);
    expect(a.calls).toEqual([]);
  });
  it("counts in bytes, as Amazon does", async () => {
    const { api } = setUp();
    expect(all(await api.send({ ...mail, html: "é".repeat(500_000) }, [person("ada@acme.example")])).code).toBe(TOO_BIG);
  });
});

describe("words", () => {
  it("have nobody in them, and no key", () => {
    for (const s of ["Email address is not verified. The following identities failed the check in region EU-WEST-2: ada@acme.example, Bo <bo.o'neil+x@acme.example>", "User: arn:aws:iam::111122223333:user/kanbo is not authorized", "The key AKIAABCDEFGHIJKLMNOP doesn't exist", "Illegal \"ada lovelace\"@acme.example", "Credential=AKIDEXAMPLE/20261229/eu-west-2/ses/aws4_request", "in account 111122223333", "expected 5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"]) {
      expect(scrub(s)).not.toMatch(/acme|lovelace|bo\.|neil|1111|AKI|arn:|5fa00/);
    }
    expect([scrub("Not sent to mary.o'brien@acme.example."), scrub("'ada@acme.example' is on it")]).toEqual(["Not sent to an address", "an address' is on it"]);
    expect(scrub("Local address contains control or whitespace")).toBe("Local address contains control or whitespace");
    expect(scrub("x".repeat(5000)).length).toBe(160);
  });
  it("a From name can't add a header or another sender", () => {
    expect(fromHeader("Northwind Studio", "hello@news.example")).toBe('"Northwind Studio" <hello@news.example>');
    expect(fromHeader('A "B" \\ <x@y.example>', "hello@news.example")).toBe('"A \\"B\\" \\\\ <x@y.example>" <hello@news.example>');
    expect(fromHeader("A\r\nBcc: ada@acme.example", "hello@news.example")).toBe('"A Bcc: ada@acme.example" <hello@news.example>');
    expect(fromHeader("Café Zoë", "hello@news.example")).toBe(`=?UTF-8?B?${Buffer.from("Café Zoë").toString("base64")}?= <hello@news.example>`);
    expect(fromHeader("  ", "hello@news.example")).toBe("hello@news.example");
  });
});

describe("the account", () => {
  it("says what it is", async () => {
    const { a, api } = setUp();
    expect(await api.account()).toEqual({ ok: true, data: { open: true, why: null, live: true, rate: 50, day: 100_000, used: 0, health: "healthy", plan: "NONE" } });
    a.account = { ...a.account, EnforcementStatus: "PROBATION", ProductionAccessEnabled: false, SendQuota: { Max24HourSend: -1, MaxSendRate: 1, SentLast24Hours: 3 } };
    expect(await api.account()).toMatchObject({ data: { open: true, live: false, day: null, rate: 1, used: 3, health: "watched" } });
    a.account = { ...a.account, EnforcementStatus: "SHUTDOWN" };
    expect(await api.account()).toMatchObject({ data: { open: false, why: "ACCOUNT_SUSPENDED", health: "stopped" } });
    a.account = { ...a.account, EnforcementStatus: "HEALTHY", SendingEnabled: false };
    expect(await api.account()).toMatchObject({ data: { open: false, why: "ACCOUNT_SENDING_PAUSED" } });
  });
  it("is asked at Amazon's pace, and again when it's busy", async () => {
    const { w, a, api } = setUp(), from = w.time;
    for (let i = 0; i < 5; i++) expect((await api.account()).ok).toBe(true);
    expect([a.calls.length, w.time - from >= 4000]).toEqual([5, true]);
    a.nextOther.push({ status: 503 }, "lost");
    expect((await api.account()).ok).toBe(true);
    a.nextOther.push({ status: 503 }, "lost", { status: 500 });
    expect(await api.account()).toMatchObject({ ok: false, status: 500 });
  });
  /** A clock where each sleeper wakes at their own time: in the pretend world they all wake at once. */
  function clockwork() {
    let t = Date.parse("2026-12-29T10:00:00Z"), over = false; const asleep: { at: number; wake(): void }[] = [];
    return { now: () => new Date(t), sleep: (ms: number) => new Promise<void>((wake) => { asleep.push({ at: t + ms, wake }); }),
      async run(work: Promise<unknown>): Promise<void> { const all = work.finally(() => { over = true; }); while (!over) { await new Promise((r) => setTimeout(r, 2)); const next = asleep.sort((a, b) => a.at - b.at).shift(); if (next) { t = next.at; next.wake(); } } await all; } };
  }
  it("asked for several things at once, still asks one a second", async () => {
    const c = clockwork(), left: number[] = [];
    const api = sesApi({ region: "eu-west-2", accessKeyId: "AKIDTEST", secretAccessKey: "x" }, (async (_u: string, i: { headers: Record<string, string> }) => { left.push(Number(i.headers["x-amz-date"].slice(9, 15))); return new Response("{}"); }) as never, c);
    await c.run(Promise.all([api.account(), api.setup(), api.account(), api.domain(DOMAIN), api.tenant(TENANT)]));
    expect([...left].sort()).toEqual([100000, 100001, 100002, 100003, 100004]);
  });
  it("waits for a gap while another of our functions is asking too, and doesn't wait for ever", async () => {
    const c = clockwork(), from = c.now().getTime(); let last = -Infinity, calls = 0, full = false;
    // Amazon as it is: one call a second for the whole account, whoever makes it
    const amazon = (async () => { calls++; const at = c.now().getTime(); if (full || at - last < 1000) return new Response("{}", { status: 429, headers: { "x-amzn-errortype": "TooManyRequestsException" } }); last = at; return new Response("{}"); }) as never;
    const one = () => sesApi({ region: "eu-west-2", accessKeyId: "AKIDTEST", secretAccessKey: "x" }, amazon, c), busy = one(), other = one(), got: boolean[] = [];
    await c.run(Promise.all([(async () => { for (let i = 0; i < 10; i++) got.push((await busy.domain(DOMAIN)).ok); })(), (async () => { await c.sleep(500); got.push((await other.account()).ok); })()]));
    expect(got).toEqual(Array(11).fill(true)); expect(c.now().getTime() - from).toBeLessThan(30_000);
    // when there's never a gap, that's no answer: not a no, and nothing for anybody to put right
    const d = clockwork(), began = d.now().getTime(); full = true; calls = 0; let said: unknown;
    await d.run((async () => { said = await sesApi({ region: "eu-west-2", accessKeyId: "AKIDTEST", secretAccessKey: "x" }, amazon, d).account(); })());
    expect(said).toMatchObject({ ok: false, status: 0, code: "TooManyRequestsException" }); expect(calls).toBeLessThan(25); expect(d.now().getTime() - began).toBeLessThan(18_000);
  });
  it("doesn't keep anybody waiting through three long silences", async () => {
    const w = new CampaignsWorld(); let asked = 0;
    const silent = sesApi(w.amazon.env, (async () => { asked++; w.pass(10_000); throw new DOMException("The signal timed out.", "TimeoutError"); }) as typeof fetch, { now: () => new Date(w.time), sleep: async (ms) => { w.pass(ms); } }), from = w.time;
    expect(await silent.account()).toMatchObject({ ok: false, status: 0 }); expect([asked, w.time - from]).toEqual([1, 10_000]);
  });
  it("knows whether what happens to an email comes back", async () => {
    const { a, api } = setUp();
    expect(await api.setup()).toEqual({ ok: true, data: { there: true, events: true } });
    a.set = { events: ["BOUNCE"] }; expect(await api.setup()).toMatchObject({ data: { there: true, events: false } });
    a.set = null; expect(await api.setup()).toMatchObject({ data: { there: false, events: false } });
  });
});

describe("a brand's domain", () => {
  it("from nothing to ready, and gone again", async () => {
    const { w, a, api } = setUp(), d = "mail.acme.example";
    const t = await api.tenant("ws-aaaaaaaaaaaa"); if (!t.ok) throw new Error(t.code);
    expect([a.tenants.get("ws-aaaaaaaaaaaa")!.scope, t.data.paused]).toEqual(["TENANT", false]);      // one customer's complaint mustn't stop another's email
    expect(await api.domain(d)).toMatchObject({ ok: false, code: "NOT_THERE" });
    const made = await api.addDomain(d), mine = { name: "ws-aaaaaaaaaaaa", id: t.data.id };
    expect(made).toMatchObject({ ok: true, data: { verified: false, signature: "waiting", bounces: "waiting", todo: ["bounces", "notices"] } });
    expect(await api.finishDomain(d, mine, ["bounces", "notices"])).toEqual({ ok: true, data: null });
    expect(await api.finishDomain(d, mine, ["bounces", "notices"])).toEqual({ ok: true, data: null });      // again is fine
    const seen = await api.domain(d);
    expect(seen).toMatchObject({ ok: true, data: { verified: false, signature: "waiting", bounces: "waiting", todo: [] } });
    expect(seen.ok && made.ok && seen.data.records).toEqual(made.ok && made.data.records);        // (so its records can be shown before the rest is done)
    if (!seen.ok) return;
    expect(seen.data.records.map((r) => `${r.type} ${r.name} ${r.priority ?? ""} ${r.value}`)).toEqual([
      ...[1, 2, 3].map((i) => `CNAME t${i}mailacmeexample._domainkey.${d}  t${i}mailacmeexample.dkim.eu-west-2.amazonses.com`), `MX bounce.${d} 10 feedback-smtp.eu-west-2.amazonses.com`, `TXT bounce.${d}  v=spf1 include:amazonses.com ~all`]);
    a.publish(d);
    expect(await api.domain(d)).toMatchObject({ data: { verified: true, signature: "ok", bounces: "ok" } });
    // and it sends, from here and as nobody else
    const from = { ...mail, from: `hello@${d}`, tenant: "ws-aaaaaaaaaaaa" };
    expect(each(await api.send(from, [person("ada@acme.example")]))[0].verdict).toBe("sent");
    expect(all(await api.send({ ...from, tenant: TENANT }, [person("ada@acme.example")])).verdict).toBe("content");
    expect(await api.removeDomain(d, { name: "ws-aaaaaaaaaaaa", id: t.data.id })).toEqual({ ok: true, data: null });
    expect(await api.removeDomain(d, { name: "ws-aaaaaaaaaaaa", id: t.data.id })).toEqual({ ok: true, data: null });
    expect(await api.domain(d)).toMatchObject({ ok: false, code: "NOT_THERE" });
    expect(w.warnings).toEqual([]);
  });
  it("it's made once, whatever becomes of the answer", async () => {
    const { a, api } = setUp(), d = "two.acme.example", posts = () => a.calls.filter((c) => c === "POST /v2/email/identities").length;
    a.nextOther.push("vanish");                                                       // made, and the answer never came
    const made = await api.addDomain(d);
    expect([made.ok && made.data.records.length, a.identities.has(d), posts()]).toEqual([5, true, 2]);
    expect(a.calls.at(-1)).toBe("GET /v2/email/identities/two.acme.example");         // (the second time it was there already, so it was read)
  });
  it.each<[string, boolean, string]>([["asked to look again, and its records stay as they are", false, "t1twoacmeexample"], ["made again when asking doesn't help", true, "t1twoacmeexamplev2"]])("after three days they stop looking for its records: %s", async (_, stubborn, token) => {
    const { w, a, api } = setUp(), d = "two.acme.example", t = await api.tenant(TENANT); if (!t.ok) throw new Error(t.code);
    const mine = { name: TENANT, id: t.data.id }; a.stubborn = stubborn;
    await api.addDomain(d); await api.finishDomain(d, mine, ["bounces", "notices"]);
    w.pass(73 * 3_600_000);
    expect(await api.domain(d)).toMatchObject({ data: { verified: false, signature: "failed", bounces: "failed", todo: ["bounces", "signature"] } });
    a.publish(d);                                                                     // on the fourth day: too late, by itself
    expect(await api.domain(d)).toMatchObject({ data: { verified: false, signature: "failed" } });
    expect(await api.finishDomain(d, mine, ["bounces", "signature"])).toEqual({ ok: true, data: null });
    const again = await api.domain(d);
    expect([again.ok && again.data.todo, again.ok && again.data.records[0].name, a.tenants.get(TENANT)!.resources.has(`arn:aws:ses:eu-west-2:111122223333:identity/${d}`)]).toEqual([[], `${token}._domainkey.${d}`, true]);
    a.publish(d);
    expect(await api.domain(d)).toMatchObject({ data: { verified: true, signature: "ok", bounces: "ok" } });
  });
  it("a workspace Amazon has stopped is told from an account it has stopped", async () => {
    const { a, api } = setUp();
    a.tenants.get(TENANT)!.status = "DISABLED";
    expect(await api.tenant(TENANT)).toMatchObject({ data: { paused: true } });
    expect(await api.account()).toMatchObject({ data: { open: true } });
  });
});

it("somebody who bounced is held back until they're let back, by the letter and for that workspace only", async () => {
  const { w, a, api } = setUp(), odd = "o'brien+a/b@acme.example", to = async (x: string) => { const n = a.sent.length; await api.send(mail, [person(x)]); return a.sent.length > n ? "sent" : "held back"; };
  a.bounces.set(odd, "dead"); await to(odd); a.bounces.clear(); expect(await to(odd)).toBe("held back");
  expect(await api.letBack(odd, "ws-aaaaaaaaaaaa")).toEqual({ ok: true, data: null }); expect(await to(odd)).toBe("held back");
  expect(await api.letBack(odd, TENANT)).toEqual({ ok: true, data: null }); expect(await to(odd)).toBe("sent");
  expect(await api.letBack(odd, TENANT)).toEqual({ ok: true, data: null });                  // (nobody by that address on it is fine)
  expect(a.calls.filter((c) => c.startsWith("DELETE"))).toEqual(Array(3).fill("DELETE /v2/email/suppression/addresses/o%27brien%2Ba%2Fb%40acme.example"));
  a.nextOther = [{ status: 403, type: "AccessDeniedException", message: `not for ${odd}` }]; expect(await api.letBack(odd, TENANT)).toEqual({ ok: false, status: 403, code: "AccessDeniedException", words: "not for an address" });      // (nobody in what comes back)
  expect(w.warnings).toEqual([]);
});

it("the address that always bounces, bounces", async () => {
  const { a, api } = setUp();
  await api.send(mail, [{ ...person(bouncesFor(42)), tags: { campaign: "42", contact: "0" } }]);
  expect(a.events).toEqual([{ to: "bounce+42@simulator.amazonses.com", campaign: 42, contact: 0, kind: "dead", detail: expect.any(String) }]);
});

describe("the set-up file, supabase/deploy/campaigns_amazon.yaml", () => {
  const file = readFileSync(new URL("../../../deploy/campaigns_amazon.yaml", import.meta.url), "utf8"), yaml = file.split("\n").filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+# .*$/, "")).join("\n");
  const list = (key: string) => (new RegExp(`${key}:\\n((?: +- \\S+\\n)+)`).exec(yaml)?.[1] ?? "").split("\n").map((l) => l.replace(/^ +- /, "")).filter(Boolean);
  /** What Amazon asks for before it does each thing (its own list of actions, for the second version of its email service). */
  const NEEDS: Record<string, string[]> = {
    "GET /v2/email/account": ["GetAccount"], "GET /v2/email/configuration-sets/*/event-destinations": ["GetConfigurationSetEventDestinations"],
    "POST /v2/email/outbound-bulk-emails": ["SendBulkEmail", "SendBulkTemplatedEmail", "ApplyTrackingConfigurationOverrides"],
    "POST /v2/email/identities": ["CreateEmailIdentity"], "GET /v2/email/identities/*": ["GetEmailIdentity"], "DELETE /v2/email/identities/*": ["DeleteEmailIdentity"],
    "PUT /v2/email/identities/*/mail-from": ["PutEmailIdentityMailFromAttributes"], "PUT /v2/email/identities/*/feedback": ["PutEmailIdentityFeedbackAttributes"], "PUT /v2/email/identities/*/dkim/signing": ["PutEmailIdentityDkimSigningAttributes"],
    "POST /v2/email/tenants": ["CreateTenant"], "POST /v2/email/tenants/get": ["GetTenant"], "POST /v2/email/tenants/resources": ["CreateTenantResourceAssociation"], "POST /v2/email/tenants/resources/delete": ["DeleteTenantResourceAssociation"],
    "DELETE /v2/email/suppression/addresses/*": ["DeleteSuppressedDestination"],
  };
  it("the key may do everything Kanbo asks for, and nothing it doesn't", async () => {
    const { a, api } = setUp(), d = "two.acme.example", t = await api.tenant("ws-aaaaaaaaaaaa"); if (!t.ok) throw new Error(t.code);
    const mine = { name: "ws-aaaaaaaaaaaa", id: t.data.id };
    await api.account(); await api.setup(); await api.addDomain(d); await api.finishDomain(d, mine, ["bounces", "notices", "signature"]); await api.domain(d); await api.send(mail, [person("ada@acme.example")]); await api.letBack("ada@acme.example", mine.name); await api.removeDomain(d, mine);
    const asked = new Set(a.calls.map((c) => c.replace(/(identities|configuration-sets|addresses)\/[^/]+/, "$1/*")));
    for (const c of asked) expect(NEEDS[c], c).toBeDefined();
    const may = new Set([...yaml.matchAll(/\bses:([A-Z]\w+)(?!\w*:)/g)].map((m) => m[1]).filter((x) => !/TrackingEnabled$/.test(x)));
    expect([...may].sort()).toEqual([...new Set([...asked].flatMap((c) => NEEDS[c]))].sort());
    // nothing by "everything that starts with", and only in this account
    expect(yaml).not.toMatch(/ses:\*|ses:\w+\*|Action: "?\*/); expect(yaml.match(/Resource: "\*"/g)).toHaveLength(2);              // the account's own state, and "leave the links alone": Amazon has no narrower way to say either
    expect(yaml).toMatch(/ses:OpenTrackingEnabled: DISABLED\n\s+ses:ClickTrackingEnabled: DISABLED/);
  });
  it("makes what Kanbo looks for, under the names it looks for", async () => {
    expect([yaml.match(/^      Name: (\S+)/m)?.[1], yaml.match(/TopicName: (\S+)/)?.[1]]).toEqual([CONFIGURATION_SET, TOPIC]);
    const { a, api } = setUp(); a.set = { events: list("MatchingEventTypes") }; expect(a.set.events).toHaveLength(4);
    expect(await api.setup()).toEqual({ ok: true, data: { there: true, events: true } });
  });
  it("keeps the key out of sight, under the names the function reads", () => {
    const fn = readFileSync(new URL("../../campaigns/index.ts", import.meta.url), "utf8");
    for (const k of ["SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY"]) { expect(yaml).toContain(`"${k}":"$`); expect(fn).toContain(`env("${k}")`); }
    const shown = yaml.slice(yaml.indexOf("\nOutputs:")); expect(shown).not.toMatch(/KanbosKey|SecretAccessKey|resolve:/); expect(yaml.match(/SecretAccessKey/g)).toHaveLength(1);
    expect(/[^\n\x20-\x7e]/.test(file)).toBe(false);                                     // Amazon turns anything else into question marks
  });
  it("takes the address the function gives, and no other kind", () => {
    const ok = new RegExp(/AllowedPattern: '([^']+)'/.exec(yaml)![1]), at = `https://ref.supabase.co/functions/v1/campaign-events/sns/${"0a".repeat(32)}`;
    expect(ok.test(at)).toBe(true); for (const no of ["", at.replace("https", "http"), `${at} `, ` ${at}`, at.slice(0, -50), at.replace("/sns/", "/o/"), `${at}\nx`, `${at}?x=1`]) expect(ok.test(no), no).toBe(false);
  });
});
