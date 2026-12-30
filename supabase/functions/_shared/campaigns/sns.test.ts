// Amazon's messages, and other people's: the address they come to is public,
// and a forged one could stop a campaign or unsubscribe a whole list.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountOf, bounceKind, eventOf, signedText, snsDoor, spkiFromPem, TOPIC, type SnsDeps } from "./sns";
import setUp from "../../../deploy/campaigns_amazon.yaml?raw";

const NOW = Date.parse("2026-12-29T10:00:00Z"), REGION = "eu-west-2", ACCOUNT = "111122223333", ARN = `arn:aws:sns:${REGION}:${ACCOUNT}:${TOPIC}`;
let address = 0;
/** each its own, so that a key kept from one test can't help another */
const certificate = () => `https://sns.${REGION}.amazonaws.com/SimpleNotificationService-${(++address).toString(16).padStart(32, "0")}.pem`;

// ---------- a certificate, written out by hand: Web Crypto makes keys, not certificates
const der = (tag: number, ...parts: (Uint8Array | number[])[]): Uint8Array => {
  const body = Uint8Array.from(parts.flatMap((p) => [...p])), n = body.length;
  return Uint8Array.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]), ...body]);
};
const name = (cn: string) => der(0x30, der(0x31, der(0x30, der(0x06, [0x55, 0x04, 0x03]), der(0x0c, new TextEncoder().encode(cn)))));
const SHA256_RSA = der(0x30, der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), der(0x05));
async function pem(key: CryptoKeyPair, version = true): Promise<string> {
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey)), when = (s: string) => der(0x17, new TextEncoder().encode(s));
  const inside = der(0x30, version ? der(0xa0, der(0x02, [2])) : [], der(0x02, Array.from({ length: 16 }, (_, i) => i + 1)), SHA256_RSA, name("Amazon RSA 2048 M01"), der(0x30, when("260101000000Z"), when("270101000000Z")), name("sns.amazonaws.com"), spki);
  const all = der(0x30, inside, SHA256_RSA, der(0x03, [0], new Uint8Array(256)));
  return `-----BEGIN CERTIFICATE-----\n${btoa(String.fromCharCode(...all)).replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`;
}
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const pair = (hash: string) => crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
let one: CryptoKeyPair, two: CryptoKeyPair, stranger: CryptoKeyPair, onePem: string, twoPem: string;
beforeAll(async () => { [one, two, stranger] = await Promise.all([pair("SHA-1"), pair("SHA-256"), pair("SHA-256")]); [onePem, twoPem] = await Promise.all([pem(one), pem(two)]); });

/** As Amazon would sign it. */
async function signed(m: Record<string, string>, key = two): Promise<Record<string, string>> {
  const all: Record<string, string> = { MessageId: "m-1", TopicArn: ARN, Timestamp: "2026-12-29T09:59:58.000Z", SignatureVersion: key === one ? "1" : "2", SigningCertURL: certificate(), UnsubscribeURL: "https://sns.example/", ...m };
  const s = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(signedText(all))));
  return { ...all, Signature: btoa(String.fromCharCode(...s)) };
}
const event = (over: Any = {}) => ({
  eventType: "Bounce", mail: { destination: ["ada@acme.example"], tags: { campaign: ["42"], contact: ["7"], "ses:configuration-set": ["kanbo-campaigns"] } },
  bounce: { bounceType: "Permanent", bounceSubType: "NoEmail", bouncedRecipients: [{ emailAddress: "ada@acme.example", status: "5.1.1", diagnosticCode: "smtp; 550 5.1.1 <ada@acme.example>: user unknown" }] }, ...over,
});
const notice = (ev: unknown, key?: CryptoKeyPair, more: Record<string, string> = {}) => signed({ Type: "Notification", Message: typeof ev === "string" ? ev : JSON.stringify(ev), ...more }, key);

function world(over: Partial<SnsDeps> = {}) {
  const w = {
    asked: [] as string[], told: [] as Any[], log: [] as string[],
    answer: (url: string): Response => (url.endsWith(".pem") ? new Response(twoPem) : new Response("<ConfirmSubscriptionResponse/>")),
    deps: null as unknown as SnsDeps,
    send: (m: unknown) => snsDoor(typeof m === "string" ? m : JSON.stringify(m), w.deps),
  };
  w.deps = {
    region: REGION, account: ACCOUNT, now: () => NOW,
    fetch: (async (url: Any, init: Any) => { expect(init.redirect).toBe("error"); w.asked.push(String(url)); return w.answer(String(url)); }) as typeof fetch,
    event: async (e) => { w.told.push(e); }, warn: (what, detail) => w.log.push(`${what} ${detail ?? ""}`), ...over,
  };
  return w;
}
afterEach(() => vi.restoreAllMocks());

describe("a message that is Amazon's", () => {
  it("is believed, whichever way it's signed, with a subject or without", async () => {
    for (const key of [one, two]) for (const more of [{}, { Subject: "Amazon SES Email Event Notification" }] as Record<string, string>[]) {
      const w = world(); w.answer = () => new Response(key === one ? onePem : twoPem);
      expect(await w.send(await notice(event(), key, more))).toEqual({ status: 200, say: "Done." });
      expect(w.told).toEqual([{ campaign: 42, contact: 7, kind: "dead", detail: "NoEmail 5.1.1 smtp; 550 5.1.1 <(address)>: user unknown" }]);
      expect(w.log).toEqual([]);
    }
  });

  it("asks for each certificate once, however many messages come", async () => {
    const w = world(), m = await notice(event());
    await Promise.all(Array.from({ length: 30 }, () => w.send(m)));
    expect(w.asked).toEqual([m.SigningCertURL]);
    expect(w.told).toHaveLength(30);
  });

  it("comes again when the certificate can't be fetched, or the database is away: that failure isn't kept", async () => {
    const w = world(), m = await notice(event());
    w.answer = () => new Response("busy", { status: 503 });
    await expect(w.send(m)).rejects.toThrow("503");
    w.answer = () => { throw new TypeError("connection reset"); };
    await expect(w.send(m)).rejects.toThrow("reset");
    w.answer = () => new Response(twoPem);
    expect((await w.send(m)).status).toBe(200);
    const away = world({ event: async () => { throw new Error("HTTP 503"); } });
    await expect(away.send(await notice(event()))).rejects.toThrow("HTTP 503");
  });

  it("needn't be about an email: Amazon's hello in plain words, or an event we didn't ask for, does nothing", async () => {
    const w = world();
    for (const said of ["Successfully validated SNS topic for Amazon SES event publishing.", "null", "[]", "7", "{}", ...["Delivery", "Send", "Open", "Click", "DeliveryDelay", "Subscription"].map((eventType) => JSON.stringify(event({ eventType })))]) expect((await w.send(await notice(said))).status, said).toBe(200);
    expect(w.told).toEqual([]);
  });
});

describe("a message that isn't", () => {
  const refused = async (m: unknown, over: Partial<SnsDeps> = {}) => {
    const w = world(over);
    expect(await w.send(m)).toEqual({ status: 403, say: "No." });
    expect(w.told).toEqual([]);
    return w;
  };

  it("is refused once a single word of it has been changed", async () => {
    const m = await notice(event(), two, { Subject: "x" });
    for (const [k, v] of Object.entries({ Message: JSON.stringify(event({ eventType: "Complaint" })), MessageId: "m-2", Subject: "y", Timestamp: "2026-12-29T09:59:59.000Z", Signature: btoa("x".repeat(256)) })) await refused({ ...m, [k]: v });
    const { Subject: _gone, ...without } = m;
    await refused(without);
    await refused({ ...m, SignatureVersion: "1" });                 // the same signature, read the weaker way
  });

  it("is refused when somebody else signed it, even with the right certificate's address on it", async () => {
    await refused(await notice(event(), stranger));
  });

  it("is refused for any topic but ours: another name, another account, another region, and it isn't even looked into", async () => {
    for (const arn of [`arn:aws:sns:${REGION}:${ACCOUNT}:another`, `arn:aws:sns:${REGION}:999999999999:${TOPIC}`, `arn:aws:sns:us-east-1:${ACCOUNT}:${TOPIC}`, `${ARN}:0a1b2c3d`, `x${ARN}`, "", TOPIC]) {
      const w = await refused(await notice(event(), two, { TopicArn: arn }));
      expect(w.asked).toEqual([]);
    }
    // the whole name set by hand: that one and no other
    const set = `arn:aws:sns:${REGION}:${ACCOUNT}:by-hand`;
    await refused(await notice(event()), { topicArn: set });
    expect((await world({ topicArn: set }).send(await notice(event(), two, { TopicArn: set }))).status).toBe(200);
    // no sending key yet, as when the topic is being connected: its name and region have to do
    expect((await world({ account: null }).send(await notice(event()))).status).toBe(200);
  });

  it("is refused, and nothing fetched, when the certificate lives anywhere else", async () => {
    const m = await notice(event()), file = m.SigningCertURL.slice(m.SigningCertURL.lastIndexOf("/"));
    for (const at of [`https://evil.example${file}`, `http://sns.${REGION}.amazonaws.com${file}`, `https://sns.${REGION}.amazonaws.com.evil.example${file}`, `https://sns.${REGION}.amazonaws.com@evil.example${file}`, `https://sns.${REGION}.amazonaws.com:8443${file}`, `https://sns.us-east-1.amazonaws.com${file}`,
      `https://evil.example/?https://sns.${REGION}.amazonaws.com${file}`, `https://sns.${REGION}.amazonaws.com/bucket/..${file}`, `https://sns.${REGION}.amazonaws.com${file}?x`, `https://sns.${REGION}.amazonaws.com/mine.pem`, `https://snsX${REGION}.amazonaws.com${file}`, `https://sns.${REGION}.amazonaws.com${file}\n`, "", "nonsense"]) {
      const w = await refused({ ...m, SigningCertURL: at });
      expect(w.asked, at).toEqual([]);
    }
  });

  it("is refused when it's an old one played again", async () => {
    for (const Timestamp of ["2026-12-28T09:59:00.000Z", "2026-12-30T10:01:00.000Z", "yesterday"]) await refused(await notice(event(), two, { Timestamp }));
  });

  it("is refused when it isn't a message at all", async () => {
    for (const raw of ["", "{", "null", "[]", "7", '"x"', JSON.stringify({ Type: "constructor" }), JSON.stringify({ ...(await notice(event())), Message: { a: 1 } }), JSON.stringify({ ...(await notice(event())), Signature: "%%%" })]) await refused(raw);
  });
});

describe("connecting it", () => {
  const hello = (more: Record<string, string> = {}) => signed({ Type: "SubscriptionConfirmation", Message: "You have chosen to subscribe", Token: "2336412f37", SubscribeURL: "https://evil.example/?Action=ConfirmSubscription", ...more });

  it("confirms our own topic at Amazon's own address, never at the one in the message", async () => {
    const w = world(), m = await hello();
    expect((await w.send(m)).status).toBe(200);
    expect(w.asked).toEqual([m.SigningCertURL, `https://sns.${REGION}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(ARN)}&Token=2336412f37`]);
    expect(w.told).toEqual([]);
  });

  // the file that makes the topic makes the sending key too: when Amazon asks "is this you?", Kanbo hasn't been given that yet
  it("is the topic that the set-up file makes, and answers before there's a sending key", async () => {
    const w = world({ account: accountOf("") });
    expect((await w.send(await hello())).status).toBe(200);
    expect(w.asked.filter((u) => u.includes("ConfirmSubscription"))).toHaveLength(1);
    expect(setUp).toMatch(new RegExp(`^ +TopicName: ${TOPIC}( |$)`, "m"));
    expect(setUp).toMatch(/^ +RawMessageDelivery: false( |$)/m);     // raw, there'd be no signature, and nothing would be believed
    // and it takes the address that /admin shows for it
    const takes = new RegExp(/AllowedPattern: '(.*campaign-events.*)'/.exec(setUp)![1]);
    expect(`https://abcdefghijklmnopqrst.supabase.co/functions/v1/campaign-events/sns/${"0a".repeat(32)}`).toMatch(takes);
  });

  it("never confirms anybody else's, nor a forged one", async () => {
    for (const m of [await hello({ TopicArn: `arn:aws:sns:${REGION}:999999999999:${TOPIC}` }), { ...(await hello()), Token: "another" }]) {
      const w = world();
      expect((await w.send(m)).status).toBe(403);
      expect(w.asked.filter((u) => u.includes("ConfirmSubscription"))).toEqual([]);
    }
  });

  it("asks to be asked again when Amazon doesn't take the answer", async () => {
    const w = world(); w.answer = (url) => (url.endsWith(".pem") ? new Response(twoPem) : new Response("", { status: 500 }));
    await expect(w.send(await hello())).rejects.toThrow("500");
  });

  it("says so when it's been switched off: from then on no bounce arrives", async () => {
    const w = world();
    expect((await w.send(await signed({ Type: "UnsubscribeConfirmation", Message: "You have chosen to deactivate", Token: "t", SubscribeURL: "https://x.example" }))).status).toBe(200);
    expect(w.log[0]).toContain("switched off");
    expect(w.asked).toHaveLength(1);
  });
});

describe("what an event means", () => {
  it.each([
    ["Permanent", "General", "", "", "dead"], ["Permanent", "NoEmail", "5.1.1", "", "dead"], ["Permanent", "Suppressed", "", "", "dead"],
    ["Permanent", "General", "5.7.1", "", "refused"], ["Permanent", "General", "", "smtp; 550 5.7.515 Access denied, sending domain", "refused"], ["Permanent", "NoEmail", "5.7.1", "", "dead"], ["Permanent", "General", "", "smtp; 550 15.7.10 x", "dead"],
    ["Permanent", "OnAccountSuppressionList", "", "", "held"], ["Permanent", "OnTenantSuppressionList", "", "", "held"], ["Permanent", "EmailValidationSuppressed", "", "", "held"],
    ["Transient", "AutoReply", "", "", "arrived"], ["Transient", "General", "", "", "soft"], ["Transient", "MailboxFull", "4.2.2", "", "soft"], ["Transient", "ContentRejected", "5.7.1", "", "soft"], ["Undetermined", "Undetermined", "", "", "soft"], ["", "", "", "", "soft"],
  ])("a bounce %s/%s %s %s is %s", (type, sub, status, diag, is) => { expect(bounceKind(type, sub, status, diag)).toBe(is); });

  const complaint = (over: Any = {}) => event({ eventType: "Complaint", bounce: undefined, complaint: { complainedRecipients: [{ emailAddress: "ada@acme.example" }], complaintSubType: null, complaintFeedbackType: "abuse", ...over } });
  it("a spam report is a no; \"this isn't spam\" and a report about signing aren't", () => {
    expect(eventOf(complaint())).toEqual({ campaign: 42, contact: 7, kind: "complaint", detail: "abuse" });
    for (const complaintFeedbackType of [null, undefined, "fraud", "other", "virus"]) expect(eventOf(complaint({ complaintFeedbackType }))?.kind).toBe("complaint");
    for (const complaintFeedbackType of ["not-spam", "auth-failure"]) expect(eventOf(complaint({ complaintFeedbackType }))).toBeNull();
    expect(eventOf(complaint({ complaintSubType: "OnAccountSuppressionList" }))?.kind).toBe("held");
  });

  it("out of office arrived; a virus and a missing word are told as they are", () => {
    expect(eventOf(event({ bounce: { bounceType: "Transient", bounceSubType: "AutoReply" } }))).toBeNull();
    expect(eventOf(event({ eventType: "Reject", reject: { reason: "Bad content" } }))).toMatchObject({ kind: "reject", detail: "Bad content" });
    expect(eventOf(event({ eventType: "Rendering Failure", failure: { errorMessage: "Attribute 't0' is not present in the rendering data." } }))).toMatchObject({ kind: "render", detail: "Attribute 't0' is not present in the rendering data." });
  });

  it("goes by our own tags, never by the address, and by nothing when they're not there", () => {
    const other = event(); other.bounce.bouncedRecipients[0].emailAddress = "somebody@else.example"; other.mail.destination = ["somebody@else.example"];
    expect(eventOf(other)).toMatchObject({ campaign: 42, contact: 7 });
    expect(eventOf(event({ mail: { tags: { campaign: "42", contact: "7" } } }))).toMatchObject({ campaign: 42, contact: 7 });      // not campaign 4
    for (const tags of [undefined, {}, { campaign: ["42"] }, { contact: ["7"] }, { campaign: ["x"], contact: ["7"] }, { campaign: ["42"], contact: ["-7"] }, { campaign: ["42"], contact: ["9".repeat(17)] }]) expect(eventOf(event({ mail: { destination: ["ada@acme.example"], tags } })), JSON.stringify(tags)).toBeNull();
  });

  it("counts the bounce we send ourselves, but not a test email's: that would say this door works when nobody has tried it", () => {
    const mail = (to: string, campaign = "42") => ({ destination: [to], tags: { campaign: [campaign], contact: ["0"] } });
    expect(eventOf(event({ mail: mail("bounce+42@simulator.amazonses.com") }))).toMatchObject({ campaign: 42, contact: 0, kind: "dead" });
    expect(eventOf(event({ mail: mail("bounce@simulator.amazonses.com", "0") }))).toMatchObject({ campaign: 0, contact: 0 });
    expect(eventOf(event({ mail: mail("ada@acme.example") }))).toBeNull();
    expect(eventOf(event({ mail: mail("x@simulator.amazonses.com.evil.example") }))).toBeNull();
  });

  it("keeps the mail server's reason without the address: it stays when the person has been forgotten", () => {
    const said = (diagnosticCode: string) => eventOf(event({ bounce: { bounceType: "Permanent", bounceSubType: "NoEmail", bouncedRecipients: [{ diagnosticCode }] } }))!.detail;
    for (const code of ["550 5.1.1 <ada@acme.example>: Recipient address rejected", "550 ada@acme.example... User unknown", "554 RCPT TO:<ada.lovelace+news@mail.acme.example> failed", "550 'ada@acme.example' is gone", "550 to=ada@acme.example,relay", "550 No such user (ada@acme.example)", "550 [ada@acme.example]", "550 5.1.1 <ada.o'neil@acme.example> User unknown"]) {
      expect(said(code)).not.toMatch(/ada|neil|acme|@/);
      expect(said(code)).toContain("(address)");
    }
    expect(said("x".repeat(500)).length).toBe(200);
  });
});

describe("whose key it is", () => {
  it("reads the account from the key's id", () => {
    expect(accountOf("ASIAQNZGKIQY56JQ7WML")).toBe("029608264753");         // from the article that first showed how it's written
    for (const old of ["AKIAIOSFODNN7EXAMPLE", "AKIAJOSFODNN7EXAMPLE", "", "AKIA", "AKIDTEST", "ASIAQNZGKIQY56JQ7WM1", "ASIAQNZGKIQY56JQ7WMLX"]) expect(accountOf(old), old).toBeNull();
  });
});

it("finds the key inside a certificate, with a version in front or without", async () => {
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", two.publicKey));
  for (const version of [true, false]) expect(spkiFromPem(await pem(two, version))).toEqual(spki);
  expect(() => spkiFromPem("-----BEGIN CERTIFICATE-----\nMAA=\n-----END CERTIFICATE-----")).toThrow();
});
