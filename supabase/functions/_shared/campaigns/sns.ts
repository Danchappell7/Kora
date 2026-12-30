/* ============================================================
   KANBO CRM — Campaigns: what Amazon tells us (dead addresses, spam
   reports, refusals), brought by its message service, SNS.
   Anybody can post to a public address, so a message counts only when all
   of this holds: it came to the secret address (the door checks that), it's
   about our own topic, the certificate it names lives at Amazon, that
   certificate's key signed every word of it, and it isn't an old one.
   SNS tries again only after a 5xx; a 4xx is the end of that message. So:
   503 when the database or the certificate can't be reached, 403 for what
   isn't ours, 200 for the rest, with what we don't need.
   ============================================================ */

/** The name the set-up file gives it (supabase/deploy/campaigns_amazon.yaml). */
export const TOPIC = "kanbo-campaigns-events";
const DAY = 86_400_000;

export type EventKind = "dead" | "refused" | "soft" | "held" | "complaint" | "reject" | "render";
export interface SnsDeps {
  /** where we send from: the topic is always in the same region */
  region: string;
  /** the topic's whole name, when somebody has set it; otherwise it's known by its region, its name and its account */
  topicArn?: string;
  /** the account our sending key belongs to; null when the key doesn't say */
  account?: string | null;
  fetch: typeof fetch;
  now(): number;
  /** mkt_svc_event; throws when the database doesn't answer */
  event(e: { campaign: number; contact: number; kind: EventKind; detail: string }): Promise<unknown>;
  /** a line for the log, never with an address in it */
  warn(what: string, detail?: string): void;
}

/** The account an access key belongs to: the 40 bits that follow the first one, in its base 32. Keys made before 2019 don't carry it. */
export function accountOf(keyId: string): string | null {
  const m = /^A[KS]IA([Q-Z2-7][A-Z2-7]{15})$/.exec(keyId.trim());
  if (!m) return null;
  let n = 0;
  for (const c of m[1].slice(0, 10)) n = n * 32 + "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);
  return String(Math.floor((n % 2 ** 49) / 512)).padStart(12, "0");
}

function ours(arn: string, d: SnsDeps): boolean {
  if (d.topicArn) return arn === d.topicArn;
  const m = /^arn:aws:sns:([a-z0-9-]+):(\d{12}):([\w-]+)$/.exec(arn);
  return !!m && m[1] === d.region && m[3] === TOPIC && (!d.account || m[2] === d.account);
}

const b64 = (s: string) => Uint8Array.from(atob(s.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
/** Amazon gives an X.509 certificate; Web Crypto wants only the public key inside it. */
export function spkiFromPem(pem: string): Uint8Array<ArrayBuffer> {
  const der = b64(pem.replace(/-----[^-]+-----/g, ""));
  const read = (at: number) => {
    let len = der[at + 1], head = 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + der[at + 2 + i]; head += n; }
    return { body: at + head, end: at + head + len };
  };
  let at = read(read(0).body).body;                 // certificate > tbsCertificate > its first field
  if (der[at] === 0xa0) at = read(at).end;          // version, when it's there
  for (let i = 0; i < 5; i++) at = read(at).end;    // serial, algorithm, issuer, validity, subject
  if (der[at] !== 0x30) throw new Error("No public key in that certificate.");
  return der.slice(at, read(at).end);
}

const CONFIRM = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
const SIGNED = new Map([["Notification", ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]], ["SubscriptionConfirmation", CONFIRM], ["UnsubscribeConfirmation", CONFIRM]]);
type Message = Record<string, string>;
/** The words Amazon signs, in its order. Only a Subject may be missing. */
export const signedText = (m: Message): string => (SIGNED.get(m.Type) ?? []).filter((k) => m[k] != null).map((k) => `${k}\n${m[k]}\n`).join("");

/** One key for each certificate address and hash: they change about once a year. */
const keys = new Map<string, Promise<CryptoKey>>();
async function keyAt(address: string, hash: string, d: SnsDeps): Promise<CryptoKey> {
  const id = `${hash} ${address}`;
  let k = keys.get(id);
  if (!k) {
    k = (async () => {
      const res = await d.fetch(address, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`The certificate answered ${res.status}.`); }
      return await crypto.subtle.importKey("spki", spkiFromPem(await res.text()), { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
    })();
    if (keys.size > 20) keys.clear();
    keys.set(id, k);
    k.catch(() => keys.delete(id));
  }
  return await k;
}

/** Why it isn't Amazon's, or null when it is. Throws when that can't be found out just now. */
async function wrong(m: Message, d: SnsDeps): Promise<string | null> {
  const fields = SIGNED.get(m.Type);
  if (!fields || fields.some((k) => typeof m[k] !== "string" && !(k === "Subject" && m[k] == null)) || typeof m.Signature !== "string" || typeof m.SigningCertURL !== "string") return "it isn’t one of Amazon’s";
  if (!ours(m.TopicArn, d)) return `another topic${/^arn:[\w:-]{1,200}$/.test(m.TopicArn) ? `: ${m.TopicArn}` : ""}`;
  // before it's fetched: whoever writes the message chooses this address
  if (!new RegExp(`^https://sns\\.${d.region}\\.amazonaws\\.com/SimpleNotificationService-[0-9a-f]+\\.pem$`).test(m.SigningCertURL)) return "a certificate from elsewhere";
  const hash = m.SignatureVersion === "1" ? "SHA-1" : m.SignatureVersion === "2" ? "SHA-256" : null;
  if (!hash) return "an unknown kind of signature";
  let signature: Uint8Array<ArrayBuffer>;
  try { signature = b64(m.Signature); } catch { return "a signature that doesn’t fit"; }
  const key = await keyAt(m.SigningCertURL, hash, d);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(signedText(m)))) return "a signature that doesn’t fit";
  // SNS gives up within the hour: a genuine message this old is somebody playing it again
  if (!(Math.abs(d.now() - Date.parse(m.Timestamp)) < DAY)) return "an old message";
  return null;
}

const HELD = new Set(["OnAccountSuppressionList", "OnTenantSuppressionList", "EmailValidationSuppressed"]);
/** What a bounce says about one address. "Refused" (5.7.x) is about us, not them: a brand's broken DNS brings thousands, and calling those people dead would destroy the list. */
export function bounceKind(type: string, sub: string, status = "", diag = ""): "arrived" | "held" | "soft" | "refused" | "dead" {
  if (type === "Transient") return sub === "AutoReply" ? "arrived" : "soft";
  if (type !== "Permanent") return "soft";
  if (HELD.has(sub)) return "held";                                    // never sent, so not a bounce
  if (sub === "General" && /\b5\.7\.\d+\b/.test(`${status} ${diag}`)) return "refused";
  return "dead";
}

// deno-lint-ignore no-explicit-any
type Any = any;
/** Mail servers answer in their own words, often with the address in them. The reason outlives the person, so the address goes. */
const reason = (...parts: unknown[]) => parts.filter((p) => typeof p === "string" && p).join(" ").replace(/[^\s<>()[\]",;:=]+@[^\s<>()[\]"',;:]+/g, "(address)").slice(0, 200);
const tag = (tags: Any, name: string): number | null => { const v = [tags?.[name]].flat()[0]; return typeof v === "string" && /^\d{1,16}$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null; };

/** What an SES event means for one person and campaign; null when it's nothing to us. By our own tags, never by the address: most mail companies hide it in a spam report, and Amazon then lists everybody it might be. */
export function eventOf(ev: Any): { campaign: number; contact: number; kind: EventKind; detail: string } | null {
  let kind: ReturnType<typeof bounceKind> | EventKind, detail: string;
  if (ev?.eventType === "Bounce") {
    const b = ev.bounce ?? {}, one = b.bouncedRecipients?.[0] ?? {};
    kind = bounceKind(String(b.bounceType), String(b.bounceSubType), String(one.status ?? ""), String(one.diagnosticCode ?? ""));
    detail = reason(b.bounceSubType, one.status, one.diagnosticCode);
  } else if (ev?.eventType === "Complaint") {
    const c = ev.complaint ?? {};
    if (c.complaintFeedbackType === "not-spam" || c.complaintFeedbackType === "auth-failure") return null;       // "this isn't spam", and a report about signing: neither is a person saying no
    kind = /^On\w+SuppressionList$/.test(String(c.complaintSubType ?? "")) ? "held" : "complaint";
    detail = reason(c.complaintSubType, c.complaintFeedbackType);
  } else if (ev?.eventType === "Reject") { kind = "reject"; detail = reason(ev.reject?.reason); }
  else if (ev?.eventType === "Rendering Failure") { kind = "render"; detail = reason(ev.failure?.errorMessage); }
  else return null;
  const campaign = tag(ev.mail?.tags, "campaign"), contact = tag(ev.mail?.tags, "contact");
  if (kind === "arrived" || campaign === null || contact === null) return null;
  // contact 0 is the bounce we send for ourselves to see that this door works. A test email has it too, and says nothing about that
  if (contact === 0 && !/@simulator\.amazonses\.com$/i.test(String(ev.mail?.destination?.[0] ?? ""))) return null;
  return { campaign, contact, kind, detail };
}

/** One message from SNS, already at the secret address. Throws when it should come again. */
export async function snsDoor(raw: string, d: SnsDeps): Promise<{ status: 200 | 403; say: string }> {
  let m: Message | null = null;
  try { m = JSON.parse(raw); } catch { /* below */ }
  const no = m && typeof m === "object" ? await wrong(m, d) : "it isn’t one of Amazon’s";
  if (!m || no) { d.warn("Amazon’s door refused a message", no ?? undefined); return { status: 403, say: "No." }; }
  if (m.Type === "SubscriptionConfirmation") {
    // our own address, not the one in the message
    const res = await d.fetch(`https://sns.${d.region}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(m.TopicArn)}&Token=${encodeURIComponent(m.Token)}`, { redirect: "error", signal: AbortSignal.timeout(8000) });
    await res.body?.cancel().catch(() => {});
    if (!res.ok) throw new Error(`The subscription wasn’t confirmed (${res.status}).`);
    d.warn("Amazon’s events are connected");
    return { status: 200, say: "Confirmed." };
  }
  if (m.Type === "UnsubscribeConfirmation") { d.warn("Amazon’s events have been switched off: no bounce or spam report will arrive until the subscription is made again"); return { status: 200, say: "Noted." }; }
  let ev: unknown = null;
  try { ev = JSON.parse(m.Message); } catch { /* Amazon says hello in plain words when the topic is connected */ }
  const e = eventOf(ev);
  if (!e) {
    if ((ev as Any)?.eventType === "Rendering Failure") d.warn("An email couldn’t be filled in, and Amazon didn’t say whose");
    return { status: 200, say: "Nothing to do." };
  }
  await d.event(e);
  return { status: 200, say: "Done." };
}
