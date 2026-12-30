// ============================================================
// KANBO CRM — Campaigns: Amazon SES, and nothing of it anywhere else.
// Whoever carries the emails, the rest of Campaigns only knows `Mailer`:
// one email to many people and what became of each, how the account is,
// and a brand's domain. Another provider is another file with a `Mailer`.
//
// Nothing here throws. An answer that never came is given as `unknown`,
// because those emails may have gone: they must never be sent again.
// No address, key or account number is ever in what comes back as words.
//
// By hand and not with Amazon's own kit: that's 3 MB to load each minute.
// ============================================================
import type { DnsRecord } from "./types.ts";

export interface SesEnv { region: string; accessKeyId: string; secretAccessKey: string }

// ---------- what anybody who carries our email has to answer ----------
/** One email for many: {{h0}}, {{t0}}, {{k}} … are filled in for each of them. `tenant`: whose name it counts towards. */
export interface MailOut { from: string; replyTo: string | null; subject: string; html: string; text: string; tenant: string }
/** `values`: every {{key}} there is, always. `unsubscribe`: where a mail app's one click is sent. `tags`: come back with whatever happens to it. */
export interface MailTo { to: string; values: Record<string, string>; unsubscribe: string; tags: Record<string, string> }
/** sent · person: it can't go to this one · content: what's in it was refused · later: a passing fault · setup: the brand's domain, or
 *  what Kanbo set up · account: nobody's email goes for now · unknown: they don't say, so it may have gone */
export type Verdict = "sent" | "person" | "content" | "later" | "setup" | "account" | "unknown";
/** `code`: a name for it, safe to keep. `words`: their sentence, with nobody in it. `minutes`: how long to leave the whole account alone. */
export interface Said { verdict: Verdict; code: string; words: string; minutes?: number }
/** each: one for each person, in their order · all: the call itself was refused, so it went to nobody · unknown: it may have gone to any of them */
export type Answer = { each: Said[] } | { all: Said } | { unknown: string };
/** status 0: no answer. */
export type Reply<T> = { ok: true; data: T } | { ok: false; status: number; code: string; words: string };
export interface Account {
  /** nothing goes while it's false, and `why` */ open: boolean; why: string | null;
  /** may write to anybody (not in Amazon's sandbox) */ live: boolean;
  /** emails a second */ rate: number; /** in 24 hours; null: no limit */ day: number | null; /** in the last 24 hours */ used: number;
  /** watched: Amazon is looking into it, and it still sends */ health: "healthy" | "watched" | "stopped";
  /** what it's charged by; null when they don't say */ plan: string | null;
}
export type Look = "ok" | "waiting" | "failed" | "unclear";
/** What's still to do to a domain there. bounces: say where its bounces go · notices: nobody is to be emailed about each of them · signature: they've
 *  stopped looking for its records (they do, after three days), and have to be asked to look again */
export type Todo = "bounces" | "notices" | "signature";
export interface DomainThere {
  /** it may be sent from */ verified: boolean; signature: Look; bounces: Look;
  /** what the brand's DNS has to say */ records: Omit<DnsRecord, "state">[]; todo: Todo[];
}
export interface Mailer {
  send(mail: MailOut, people: MailTo[]): Promise<Answer>;
  account(): Promise<Reply<Account>>;
  /** what's needed before the first email: is it all there, and does what happens to each email come back? */
  setup(): Promise<Reply<{ there: boolean; events: boolean }>>;
  /** a workspace's own name there, made if it isn't there yet. `paused`: they've stopped just this one */
  tenant(name: string): Promise<Reply<{ paused: boolean; id: string }>>;
  /** Somebody who bounced, or reported an email as spam, is held back from then on: this workspace's emails may reach them again. Not held back is fine */
  letBack(address: string, tenant: string): Promise<Reply<null>>;
  /** NOT_THERE: nobody has made it */
  domain(domain: string): Promise<Reply<DomainThere>>;
  /** made, or read when it's there already: look first, if it matters who made it */
  addDomain(domain: string): Promise<Reply<DomainThere>>;
  /** the rest of the set-up, and joined to its workspace's name. Can be run again. Its records may have changed after "signature". */
  finishDomain(domain: string, tenant: { name: string; id: string }, todo: Todo[]): Promise<Reply<null>>;
  /** gone already is fine */
  removeDomain(domain: string, tenant: { name: string; id: string } | null): Promise<Reply<null>>;
}
/** What `send` answers when the email itself is bigger than they take: fewer at a time may fit. */
export const TOO_BIG = "TOO_BIG";
/** An address of theirs that never reaches anybody and always bounces: what's sent there shows that bounces come back to us. */
export const bouncesFor = (campaign: number): string => `bounce+${campaign}@simulator.amazonses.com`;

// ---------- signing (AWS Signature Version 4) ----------
export interface AwsRequest { method: string; host: string; /** as it goes on the wire, each part through enc() */ path: string; query?: Record<string, string>; headers?: Record<string, string>; body?: string; service: string; region: string }
const te = new TextEncoder();
const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string): Promise<string> => hex(await crypto.subtle.digest("SHA-256", te.encode(s)));
async function hmac(key: string | ArrayBuffer, text: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? te.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return await crypto.subtle.sign("HMAC", k, te.encode(text));
}
export const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);          // by code, never as people sort
export async function signAws(q: AwsRequest, keys: { accessKeyId: string; secretAccessKey: string }, now: Date): Promise<{ url: string; headers: Record<string, string>; signature: string }> {
  const at = now.toISOString().replace(/[-:]|\.\d{3}/g, ""), day = at.slice(0, 8), body = q.body ?? "";
  const all: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...q.headers, host: q.host, "x-amz-date": at })) all[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  const names = Object.keys(all).sort(), signed = names.join(";");
  const query = Object.entries(q.query ?? {}).map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1])).map(([k, v]) => `${k}=${v}`).join("&");
  // (the path is encoded a second time for signing, by every service but S3: "ada%40…" is signed as "ada%2540…")
  const canonical = [q.method, q.path.split("/").map(enc).join("/"), query, ...names.map((n) => `${n}:${all[n]}`), "", signed, await sha256(body)].join("\n");
  const scope = `${day}/${q.region}/${q.service}/aws4_request`;
  let key: string | ArrayBuffer = `AWS4${keys.secretAccessKey}`;
  for (const part of [day, q.region, q.service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, ["AWS4-HMAC-SHA256", at, scope, await sha256(canonical)].join("\n")));
  return {
    url: `https://${q.host}${q.path}${query ? `?${query}` : ""}`, signature,
    headers: { ...q.headers, "x-amz-date": at, authorization: `AWS4-HMAC-SHA256 Credential=${keys.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` },
  };
}

// ---------- reading what they say ----------
/** Their words without anybody in them: addresses, account numbers and keys are taken out. They're kept, and shown to people. */
export const scrub = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ")
  .replace(/\barn:aws[^\s"'<>,]*/gi, "…").replace(/\bA(?:KIA|SIA|IDA|ROA)[A-Z0-9]{6,}/g, "…").replace(/Credential=\S+/gi, "…")
  .replace(/"[^"]*"@[^\s"'<>(),;]+|[^\s"<>(),;:=]*@[^\s"'<>(),;]*/g, "an address").replace(/\b\d{12}\b/g, "…").replace(/\b[0-9a-f]{40,}\b/gi, "…").trim().slice(0, 160);
const code = (s: unknown): string => String(s ?? "").split(":")[0].split("#").pop()!.replace(/[^A-Za-z0-9_.]/g, "").slice(0, 60) || "UNKNOWN";

/** What's said of one person. */
const STATUS: Record<string, [Verdict, minutes?: number]> = {
  SUCCESS: ["sent"], INVALID_PARAMETER: ["person"], FAILED: ["person"], MESSAGE_REJECTED: ["content"], TRANSIENT_FAILURE: ["later"],
  MAIL_FROM_DOMAIN_NOT_VERIFIED: ["setup"], CONFIGURATION_SET_NOT_FOUND: ["setup"], TEMPLATE_NOT_FOUND: ["setup"], INVALID_SENDING_POOL_NAME: ["setup"],
  ACCOUNT_THROTTLED: ["account", 1], ACCOUNT_DAILY_QUOTA_EXCEEDED: ["account", 30], ACCOUNT_SENDING_PAUSED: ["account", 5], ACCOUNT_SUSPENDED: ["account", 30], CONFIGURATION_SET_SENDING_PAUSED: ["account", 5],
};
function ofOne(r: { Status?: unknown; Error?: unknown } | null): Said {
  const name = code(r?.Status), [verdict, minutes] = STATUS[name] ?? ["unknown"];
  return { verdict, code: name, words: scrub(r?.Error), ...(minutes ? { minutes } : {}) };
}
/** What a refused call was about: nothing was sent. One we've never seen is taken to be about the account, so nobody is marked as failed for it. */
function ofAll(status: number, name: string, words: string): Said {
  const as = (verdict: Verdict, c: string, minutes?: number): Said => ({ verdict, code: c, words, ...(minutes ? { minutes } : {}) });
  if (status === 429 || /^(TooManyRequests|Throttl|RequestThrottl|RequestLimitExceeded|LimitExceeded)/.test(name)) return /daily/i.test(words) ? as("account", "ACCOUNT_DAILY_QUOTA_EXCEEDED", 30) : as("account", "ACCOUNT_THROTTLED", 1);
  if (/^AccountSuspended/.test(name)) return as("account", "ACCOUNT_SUSPENDED", 30);
  if (/^SendingPaused/.test(name)) return as("account", "ACCOUNT_SENDING_PAUSED", 5);
  if (/^MailFromDomainNotVerified/.test(name)) return as("setup", "MAIL_FROM_DOMAIN_NOT_VERIFIED");
  if (/^NotFound/.test(name)) return as("setup", "NOT_FOUND");
  if (status === 413) return as("content", TOO_BIG);
  if (/^(BadRequest|MessageRejected|Validation|Serialization)/.test(name)) return as("content", name.replace(/Exception$/, "") === "MessageRejected" ? "MESSAGE_REJECTED" : "BAD_REQUEST");
  return as("account", name, 10);                                                    // the key, its rights, or something new
}
const LOOKS: Record<string, Look> = { SUCCESS: "ok", PENDING: "waiting", NOT_STARTED: "waiting", FAILED: "failed", TEMPORARY_FAILURE: "unclear" };

/** Made by supabase/deploy/campaigns_amazon.yaml, and named in the sending key's rights. */
export const CONFIGURATION_SET = "kanbo-campaigns";
/** One call holds 1 MB, headers and all. */
const MOST_BYTES = 950_000, TIMEOUT_MS = 30_000;
/** Everything but sending is one call a second for the whole account; and somebody may be waiting for it on a page. */
const PACE_MS = 1_100, OTHER_TIMEOUT_MS = 10_000, BUSY_MS = 15_000;

/** "Northwind Studio" <hello@news.northwind.example>, as a header may say it. A name that isn't plain ASCII goes as one encoded word, which holds 45 bytes: the database keeps names to that. */
export function fromHeader(name: string, address: string): string {
  // deno-lint-ignore no-control-regex
  const n = name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!n) return address;
  return /^[\x20-\x7e]*$/.test(n) ? `"${n.replace(/(["\\])/g, "\\$1")}" <${address}>` : `=?UTF-8?B?${btoa(String.fromCharCode(...te.encode(n)))}?= <${address}>`;
}

// deno-lint-ignore no-explicit-any
type Any = any;
type Raw = { ok: true; data: Any } | { ok: false; status: number; code: string; words: string };

/** Amazon SES in one region, with one key. `now` signs; `sleep` keeps to their pace. */
export function sesApi(env: SesEnv, fetchImpl: typeof fetch, o: { now?: () => Date; sleep?: (ms: number) => Promise<void> } = {}): Mailer {
  const now = o.now ?? (() => new Date()), sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const host = `email.${env.region}.amazonaws.com`;
  async function call(method: string, path: string, body?: string, patience = OTHER_TIMEOUT_MS, query?: Record<string, string>): Promise<Raw> {
    let res: Response, raw: string;
    try {
      const r = await signAws({ method, host, path, query, body, service: "ses", region: env.region, headers: body ? { "content-type": "application/json" } : {} }, env, now());
      // Asked once, whatever happens. When a line goes dead before the answer, some versions of Deno ask the same again by themselves, and Amazon may have sent the first lot: a Blob is read as it goes, so there's nothing left to ask again with. And a line of its own each time: one that Amazon has shut in the meantime looks just like an answer that never came.
      res = await fetchImpl(r.url, { method, headers: { ...r.headers, connection: "close" }, ...(body ? { body: new Blob([body]) } : {}), redirect: "manual", signal: AbortSignal.timeout(patience) });
      raw = await res.text();
    } catch { return { ok: false, status: 0, code: "NO_ANSWER", words: "" }; }        // (what it threw can name the address it was calling)
    let json: Any = null;
    try { json = raw ? JSON.parse(raw) : {}; } catch { /* somebody's error page */ }
    if (res.ok) return json && typeof json === "object" ? { ok: true, data: json } : { ok: false, status: 0, code: "NO_ANSWER", words: "" };
    return { ok: false, status: res.status, code: code(res.headers.get("x-amzn-errortype") ?? json?.__type ?? json?.code ?? `HTTP_${res.status}`), words: scrub(json?.message ?? json?.Message) };
  }
  // Each has its own second, however many are asked at once, and none of these does anything twice. Another of our functions may be asking too (setting up a domain takes 12 seconds), and
  // then they say it's too fast: nothing was done, so it waits for a gap, and only when there's none for a quarter of a minute is that no answer. A fault of theirs is tried twice more.
  let next = 0;
  async function slowly(method: string, path: string, body?: unknown, query?: Record<string, string>): Promise<Raw> {
    for (let faults = 0, began = 0; ; ) {
      const at = now().getTime(), mine = next > at + 60_000 ? at : Math.max(at, next);      // (a minute ahead: the clock was put back)
      next = mine + PACE_MS;
      if (mine > at) await sleep(mine - at);
      began ||= now().getTime();
      const r = await call(method, path, body === undefined ? undefined : JSON.stringify(body), undefined, query), took = now().getTime() - began;
      if (r.ok) return r;
      if (r.status === 429 || /^(TooManyRequests|Throttl)/.test(r.code)) {
        if (took > BUSY_MS) return { ...r, status: 0 };
        await sleep(700 + Math.random() * 600);                                     // (never the same: two that wait alike would stay in each other's way)
      } else {
        // (somebody may be waiting for this: after a silence as long as our patience, once is enough)
        if (faults >= 2 || took > 8_000 || !(r.status >= 500 || r.status === 0)) return r;
        await sleep(1_000 * 2 ** faults++);
      }
    }
  }
  const nothing = (r: Raw, ...fine: string[]): Reply<null> => (r.ok || fine.includes(r.code) ? { ok: true, data: null } : r);
  const identity = (domain: string): string => `/v2/email/identities/${enc(domain)}`;
  /** a resource's full name, from the full name of the tenant beside it: that's where the account's number is */
  const named = (tenantId: string, what: string): string => `${tenantId.split(":").slice(0, 5).join(":")}:${what}`;
  const parts = (domain: string): string[] => [`identity/${domain}`, `configuration-set/${CONFIGURATION_SET}`];
  function domainThere(domain: string, x: Any): DomainThere {
    const dkim = x.DkimAttributes ?? {}, from = x.MailFromAttributes ?? {}, bounce = `bounce.${domain}`, bounces = LOOKS[from.MailFromDomainStatus] ?? "waiting", signature = LOOKS[dkim.Status] ?? "waiting";
    return {
      verified: x.VerifiedForSendingStatus === true && dkim.SigningEnabled !== false, signature, bounces,
      records: [
        // (where they point differs by region and domain, so it's never written here)
        ...(dkim.SigningHostedZone ? (dkim.Tokens ?? []).map((t: string) => ({ type: "CNAME" as const, name: `${t}._domainkey.${domain}`, value: `${t}.${dkim.SigningHostedZone}`, what: "signature" as const })) : []),
        { type: "MX", name: bounce, value: `feedback-smtp.${env.region}.amazonses.com`, priority: 10, what: "bounces" },
        { type: "TXT", name: bounce, value: "v=spf1 include:amazonses.com ~all", what: "bounces" },
      ],
      todo: [...(from.MailFromDomain !== bounce || bounces === "failed" ? ["bounces" as const] : []), ...(x.FeedbackForwardingStatus !== false ? ["notices" as const] : []), ...(signature === "failed" ? ["signature" as const] : [])],
    };
  }
  async function read(domain: string): Promise<Reply<DomainThere>> {
    const r = await slowly("GET", identity(domain));
    return r.ok ? { ok: true, data: domainThere(domain, r.data) } : /^NotFound/.test(r.code) ? { ...r, code: "NOT_THERE" } : r;
  }
  async function make(domain: string): Promise<Reply<DomainThere>> {
    const r = await slowly("POST", "/v2/email/identities", { EmailIdentity: domain, DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" } });
    return r.ok ? { ok: true, data: domainThere(domain, r.data) } : r.code === "AlreadyExistsException" ? await read(domain) : r;
  }
  async function unmake(domain: string, tenant: { name: string; id: string } | null): Promise<Reply<null>> {
    // one that's joined to a tenant can't be deleted
    if (tenant) { const r = nothing(await slowly("POST", "/v2/email/tenants/resources/delete", { TenantName: tenant.name, ResourceArn: named(tenant.id, `identity/${domain}`) }), "NotFoundException"); if (!r.ok) return r; }
    return nothing(await slowly("DELETE", identity(domain)), "NotFoundException");
  }

  return {
    async send(mail, people) {
      const body = JSON.stringify({
        FromEmailAddress: mail.from, ...(mail.replyTo ? { ReplyToAddresses: [mail.replyTo] } : {}), ConfigurationSetName: CONFIGURATION_SET, TenantName: mail.tenant,
        // Kanbo counts opens and clicks itself, on its own address: Amazon must leave the links as they are
        ConfigurationOverrides: { Tracking: { OpenTrackingEnabled: "DISABLED", ClickTrackingEnabled: "DISABLED" } },
        DefaultContent: { Template: { TemplateContent: { Subject: mail.subject, Html: mail.html, Text: mail.text }, TemplateData: "{}", Headers: [{ Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" }] } },
        // one entry, one person: two in one would see each other
        BulkEmailEntries: people.map((p) => ({
          Destination: { ToAddresses: [p.to] }, ReplacementEmailContent: { ReplacementTemplate: { ReplacementTemplateData: JSON.stringify(p.values) } },
          ReplacementHeaders: [{ Name: "List-Unsubscribe", Value: `<${p.unsubscribe}>` }], ReplacementTags: Object.entries(p.tags).map(([Name, Value]) => ({ Name, Value })),
        })),
      });
      if (te.encode(body).length > MOST_BYTES) return { all: { verdict: "content", code: TOO_BIG, words: "" } };
      const r = await call("POST", "/v2/email/outbound-bulk-emails", body, TIMEOUT_MS);
      if (!r.ok) return r.status >= 400 && r.status < 500 && r.status !== 408 ? { all: ofAll(r.status, r.code, r.words) } : { unknown: r.status ? `HTTP_${r.status}` : r.code };
      const each = r.data.BulkEmailEntryResults;
      // (nothing says the answers come in our order when there aren't as many, so who got it can't be told)
      return Array.isArray(each) && each.length === people.length ? { each: each.map(ofOne) } : { unknown: "SHORT_ANSWER" };
    },
    async account() {
      const r = await slowly("GET", "/v2/email/account");
      if (!r.ok) return r;
      const a = r.data, q = a.SendQuota ?? {}, stopped = a.EnforcementStatus === "SHUTDOWN", day = Number(q.Max24HourSend ?? 0);
      return { ok: true, data: {
        open: !stopped && a.SendingEnabled !== false, why: stopped ? "ACCOUNT_SUSPENDED" : a.SendingEnabled === false ? "ACCOUNT_SENDING_PAUSED" : null,
        live: a.ProductionAccessEnabled === true, rate: Math.max(0, Number(q.MaxSendRate) || 0), day: day < 0 ? null : day, used: Math.round(Number(q.SentLast24Hours) || 0),
        health: stopped ? "stopped" : a.EnforcementStatus && a.EnforcementStatus !== "HEALTHY" ? "watched" : "healthy", plan: a.PricingAttributes?.CurrentPlan ? code(a.PricingAttributes.CurrentPlan) : null,
      } };
    },
    async setup() {
      const r = await slowly("GET", `/v2/email/configuration-sets/${CONFIGURATION_SET}/event-destinations`);
      if (!r.ok) return /^NotFound/.test(r.code) ? { ok: true, data: { there: false, events: false } } : r;
      const need = ["BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE"];
      return { ok: true, data: { there: true, events: (r.data.EventDestinations ?? []).some((e: Any) => e.Enabled && e.SnsDestination?.TopicArn && need.every((t) => (e.MatchingEventTypes ?? []).includes(t))) } };
    },
    async tenant(name) {
      const read = () => slowly("POST", "/v2/email/tenants/get", { TenantName: name });
      let r = await read();
      // its own list of those who bounced or complained: with the account's, one customer's complaint would stop everybody's email to that person
      if (!r.ok && /^NotFound/.test(r.code)) r = await slowly("POST", "/v2/email/tenants", { TenantName: name, SuppressionAttributes: { SuppressionScope: "TENANT", SuppressedReasons: ["BOUNCE", "COMPLAINT"] } });
      if (!r.ok && r.code === "AlreadyExistsException") r = await read();
      if (!r.ok) return r;
      const t = r.data.Tenant ?? r.data;
      return typeof t.TenantArn === "string" ? { ok: true, data: { id: t.TenantArn, paused: t.SendingStatus === "DISABLED" } } : { ok: false, status: 0, code: "NO_ANSWER", words: "" };
    },
    // (without the tenant's name it would be the whole account's list)
    letBack: async (address, tenant) => nothing(await slowly("DELETE", `/v2/email/suppression/addresses/${enc(address)}`, undefined, { TenantName: tenant }), "NotFoundException"),
    domain: read, addDomain: make, removeDomain: unmake,
    async finishDomain(domain, tenant, todo) {
      let r: Reply<unknown> = { ok: true, data: null }, left = todo;
      if (left.includes("signature")) {
        // this way the brand's records stay as they are. Amazon doesn't say that it always helps: if it didn't, the domain is made again
        const again = await slowly("PUT", `${identity(domain)}/dkim/signing`, { SigningAttributesOrigin: "AWS_SES" });
        if (again.ok && again.data.DkimStatus !== "FAILED") r = again;
        else if (again.ok || again.status === 400) { r = await unmake(domain, tenant); if (r.ok) r = await make(domain); left = ["bounces", "notices"]; }
        else return again;
      }
      // (USE_DEFAULT_VALUE: when that record goes missing one day, email still goes, signed by the brand all the same)
      if (r.ok && left.includes("bounces")) r = await slowly("PUT", `${identity(domain)}/mail-from`, { MailFromDomain: `bounce.${domain}`, BehaviorOnMxFailure: "USE_DEFAULT_VALUE" });
      for (const what of parts(domain)) if (r.ok) r = nothing(await slowly("POST", "/v2/email/tenants/resources", { TenantName: tenant.name, ResourceArn: named(tenant.id, what) }), "AlreadyExistsException");
      // on when it's made: every bounce of 50,000 emails would be emailed to the brand. Last of all, so that while this is still to do, all of it is
      if (r.ok && left.includes("notices")) r = await slowly("PUT", `${identity(domain)}/feedback`, { EmailForwardingEnabled: false });
      return r.ok ? { ok: true, data: null } : r;
    },
  };
}
