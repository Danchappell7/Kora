// deno-lint-ignore-file no-explicit-any
// ============================================================
// KANBO CRM — Campaigns: what the server's tests run on. The repo's real
// migrations in PGlite, and a pretend Amazon that's as strict as the real
// one: it checks each signature, fills the {{keys}} in itself, says SUCCESS
// to an email it then never delivers when one is missing, and answers one
// call a second to everything but sending. And a pretend Canva, where codes
// and refresh tokens work once. Tests only; never deployed.
// ============================================================
import { zip } from "../../../../src/crm/lib/xlsx.ts";
import { freshDatabase, migrationFiles, type Pg } from "../../../tests/pglite/harness.ts";
import { client, hasPglite, team, World, type Team } from "../crm/serverTestkit.ts";
import type { CanvaEnv } from "./canva.ts";
import type { CampaignDeps, CampaignEnv, DnsType } from "./deps.ts";
import { linkDoor } from "./linkDoor.ts";
import { CONFIGURATION_SET, signAws } from "./ses.ts";
import { signedText, TOPIC } from "./sns.ts";
import type { Frozen } from "./types.ts";

export { hasPglite };
/** "live": what the live database has, and Campaigns. "all": every migration there is. */
export const campaignsDatabase = (history: "live" | "all" = "live"): Promise<Pg> => freshDatabase(migrationFiles().filter((f) => history === "all" || f.slice(0, 4) <= "0050" || /^006[1-3]/.test(f)));

/** An email that reached somebody's inbox, as they'd see it. `at`: when the call it was in left us. */
export interface Got { to: string; from: string; replyTo: string | null; subject: string; html: string; text: string; headers: Record<string, string>; tags: Record<string, string>; tenant: string; id: string; at: number }
/** What Amazon would tell us of an email afterwards: mkt_svc_event's kinds. */
export interface Event { to: string; campaign: number; contact: number; kind: "dead" | "refused" | "soft" | "held" | "complaint" | "reject" | "render"; detail: string }
/** Records it looks for, since when, and what it last saw. After three days without them it stops looking, for good. */
interface Seen { since: number; is: "PENDING" | "SUCCESS" | "TEMPORARY_FAILURE" | "FAILED" }
interface Identity { tokens: string[]; mailFrom: string | null; forwarding: boolean; signature: Seen; bounces: Seen }
interface Tenant { arn: string; resources: Set<string>; status: "ENABLED" | "DISABLED"; scope: string }
/** What the next calls to send do instead of working: an error by name · "vanish": sent, but the answer never arrives · "lost": neither · "short": sent, but one
 *  answer is missing · "page": sent, and somebody's error page comes back · a list: a status for each person */
export type Next = { status: number; type?: string; message?: string } | "vanish" | "lost" | "short" | "page" | string[];

const ACCOUNT = "111122223333", ZONE = "dkim.eu-west-2.amazonses.com", KEY = { accessKeyId: "AKIDTEST", secretAccessKey: "a-secret-for-tests-only" };
/** What a request brings. (A pretend browser's Blob can't say so itself.) */
const words = async (b: any): Promise<string> => (b == null ? "" : typeof b === "string" ? b : b.text ? await b.text() : await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsText(b); }));

/** A pretend Amazon SES, in front of another fetch. */
export class FakeAmazon {
  /** what arrived */ sent: Got[] = [];
  /** accepted, and never delivered: a {{key}} had no value */ unrendered: { to: string; key: string }[] = [];
  /** accepted, and not delivered: they'd bounced or complained before */ held: string[] = [];
  /** what it would tell us, for CampaignsWorld.hear() */ events: Event[] = [];
  /** every call, "POST /v2/email/…" */ calls: string[] = [];
  /** each call to send: when, how many were in it, how big it was, whether it worked */ bulk: { at: number; n: number; bytes: number; ok: boolean }[] = [];
  account: any = { ProductionAccessEnabled: true, SendingEnabled: true, EnforcementStatus: "HEALTHY", SendQuota: { Max24HourSend: 100_000, MaxSendRate: 50, SentLast24Hours: 0 }, PricingAttributes: { CurrentPlan: "NONE" } };
  identities = new Map<string, Identity>(); tenants = new Map<string, Tenant>();
  /** the configuration set and where its events go; null: nobody has run the set-up file */ set: { events: string[] } | null = { events: ["BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE"] };
  /** the world's DNS: "CNAME a.example" → what's there */ dns = new Map<string, string[]>(); /** and nobody can look anything up */ noDns = false;
  next: Next[] = [];
  /** the same for calls that don't send; null: that one works */ nextOther: ({ status: number; type?: string; message?: string } | "vanish" | "lost" | null)[] = [];
  /** what it says of an address every time, in place of SUCCESS */ refuses = new Map<string, string>();
  /** a whole call with one of these in it is refused (400) */ poison = new Set<string>();
  /** what happens to an email after it was accepted */ bounces = new Map<string, Event["kind"]>();
  /** false: it hasn't looked at the DNS again since */ looking = true;
  /** a domain it has given up on can't be asked for again: only made again */ stubborn = false;
  /** gives a domain that's made again the same records as before (it doesn't say whether it does) */ sameRecords = false;
  /** while Amazon has the call: let time pass, start another worker, unsubscribe somebody */ during: (() => Promise<void> | void) | null = null;
  private suppressed = new Set<string>(); private lastOther = -Infinity; private made = new Map<string, number>();
  constructor(readonly clock: () => number, readonly region = "eu-west-2") {}
  get env() { return { region: this.region, ...KEY }; }

  /** A domain that's set up for this workspace's tenant, DNS and all, without the calls it takes. */
  ready(domain: string, tenant: string): void {
    this.identities.set(domain, { ...this.fresh(domain), mailFrom: `bounce.${domain}`, forwarding: false });
    this.tenant(tenant).resources.add(this.arn(`identity/${domain}`)).add(this.arn(`configuration-set/${CONFIGURATION_SET}`));
    this.publish(domain);
  }
  /** Do what the brand's web person is asked to: put its records in the DNS. */
  publish(domain: string): void {
    for (const t of this.identities.get(domain)!.tokens) this.dns.set(`CNAME ${t}._domainkey.${domain}`, [`${t}.${ZONE}`]);
    this.dns.set(`MX bounce.${domain}`, [`10 feedback-smtp.${this.region}.amazonses.com`]); this.dns.set(`TXT bounce.${domain}`, ["v=spf1 include:amazonses.com ~all"]);
  }
  /** Their new web agency forgot about these. */
  unpublish(domain: string): void { for (const k of [...this.dns.keys()]) if (k.endsWith(`.${domain}`) || k.endsWith(` ${domain}`)) this.dns.delete(k); }
  /** just made */
  private fresh(domain: string): Identity {
    const n = (this.made.get(domain) ?? 0) + 1; this.made.set(domain, n);
    return { tokens: [1, 2, 3].map((i) => `t${i}${domain.replace(/[^a-z0-9]/g, "")}${n > 1 && !this.sameRecords ? `v${n}` : ""}`), mailFrom: null, forwarding: true, signature: { since: this.clock(), is: "PENDING" }, bounces: { since: this.clock(), is: "PENDING" } };
  }
  private see(domain: string): Identity | undefined {
    const i = this.identities.get(domain); if (!i || !this.looking) return i;
    const look = (s: Seen, there: boolean) => {
      if (s.is === "FAILED") return;
      if (there) { s.is = "SUCCESS"; s.since = this.clock(); } else s.is = this.clock() - s.since > 72 * 3_600_000 ? "FAILED" : s.is === "PENDING" ? "PENDING" : "TEMPORARY_FAILURE";
    };
    const mx = this.dns.get(`MX ${i.mailFrom}`);
    look(i.signature, i.tokens.every((t) => this.dns.get(`CNAME ${t}._domainkey.${domain}`)?.includes(`${t}.${ZONE}`))); look(i.bounces, mx?.length === 1 && mx[0].endsWith("amazonses.com"));
    return i;
  }
  private arn = (what: string) => `arn:aws:ses:${this.region}:${ACCOUNT}:${what}`;
  private tenant(name: string): Tenant { let t = this.tenants.get(name); if (!t) { t = { arn: this.arn(`tenant/${name}/tn-${name}`), resources: new Set(), status: "ENABLED", scope: "TENANT" }; this.tenants.set(name, t); } return t; }
  private verified = (domain: string): boolean => this.see(domain)?.signature.is === "SUCCESS";

  /** As the worst of the runtimes brings it. Deno 2.8 and 2.9, when a line goes dead: whatever can be read twice is asked again, though it may have been heard. */
  wrap = (rest: typeof fetch): typeof fetch => (async (input: any, init: any = {}) => {
    if (!new URL(String(input)).hostname.endsWith("amazonaws.com")) return await rest(input, init);
    try { return await this.hears(input, init); } catch (e) { if (typeof init.body !== "string") throw e; return await this.hears(input, init); }
  }) as typeof fetch;
  private async hears(input: any, init: any): Promise<Response> {
    const url = new URL(String(input)), method = init.method ?? "GET", said = await words(init.body);
    const reply = (status: number, b: unknown = {}, type = "", message = "") => new Response(typeof b === "string" ? b : JSON.stringify(message ? { message } : b), { status, headers: { "Content-Type": "application/json", ...(type ? { "x-amzn-errortype": `${type}:http://internal.amazon.com/` } : {}) } });
    if (url.hostname !== `email.${this.region}.amazonaws.com`) return reply(404);
    this.calls.push(`${method} ${url.pathname}`);
    // signed by our key, for exactly these bytes, now
    const h = init.headers ?? {}, at = String(h["x-amz-date"] ?? "").replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z");
    if (!at || Math.abs(Date.parse(at) - this.clock()) > 15 * 60_000) return reply(403, {}, "RequestExpired", "Request has expired.");
    const { authorization: _a, "x-amz-date": _d, connection: _c, ...given } = h;
    const want = await signAws({ method, host: url.hostname, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: given, body: said, service: "ses", region: this.region }, KEY, new Date(at));
    if (h.authorization !== want.headers.authorization) return reply(403, {}, "SignatureDoesNotMatch", `The request signature we calculated does not match. Credential=${KEY.accessKeyId}/20261229 for arn:aws:iam::${ACCOUNT}:user/kanbo-campaigns`);
    const body = said ? JSON.parse(said) : null;
    if (url.pathname === "/v2/email/outbound-bulk-emails") return await this.send(body, new TextEncoder().encode(said).length, reply);
    // everything else: one call a second, for the whole account
    const now = this.clock();
    if (now - this.lastOther < 1000) return reply(429, {}, "TooManyRequestsException", "Rate exceeded");
    this.lastOther = now;
    const next = this.nextOther.shift();
    if (next === "lost") throw new TypeError("connection reset by email.eu-west-2.amazonaws.com");
    if (next && typeof next === "object") return reply(next.status, {}, next.type, next.message);
    const out = this.other(method, url.pathname, body, reply, url.searchParams.get("TenantName"));
    if (next === "vanish") throw new TypeError("connection reset");
    return out;
  }

  private other(method: string, path: string, body: any, reply: (status: number, b?: unknown, type?: string, message?: string) => Response, tenant: string | null): Response {
    const at = `${method} ${path}`, none = () => reply(404, {}, "NotFoundException", "It does not exist.");
    if (at === "GET /v2/email/account") return reply(200, this.account);
    if (at === `GET /v2/email/configuration-sets/${CONFIGURATION_SET}/event-destinations`) return this.set ? reply(200, { EventDestinations: this.set.events.length ? [{ Name: "kanbo", Enabled: true, MatchingEventTypes: this.set.events, SnsDestination: { TopicArn: `arn:aws:sns:${this.region}:${ACCOUNT}:kanbo-campaigns-events` } }] : [] }) : none();
    if (at === "POST /v2/email/tenants") { if (this.tenants.has(body.TenantName)) return reply(400, {}, "AlreadyExistsException"); const t = this.tenant(body.TenantName); t.scope = body.SuppressionAttributes?.SuppressionScope ?? "ACCOUNT"; return reply(200, { TenantName: body.TenantName, TenantArn: t.arn, SendingStatus: t.status }); }
    if (at === "POST /v2/email/tenants/get") { const t = this.tenants.get(body.TenantName); return t ? reply(200, { Tenant: { TenantName: body.TenantName, TenantArn: t.arn, SendingStatus: t.status } }) : none(); }
    if (path.startsWith("/v2/email/tenants/resources")) {
      const t = this.tenants.get(body.TenantName), what = String(body.ResourceArn), name = what.split("identity/")[1];
      if (!t || !what.startsWith(this.arn("")) || (name && !this.identities.has(name))) return none();
      if (path.endsWith("/delete")) return t.resources.delete(what) ? reply(200) : none();
      if (t.resources.has(what)) return reply(400, {}, "AlreadyExistsException");
      t.resources.add(what); return reply(200, "");
    }
    const off = /^\/v2\/email\/suppression\/addresses\/([^/]+)$/.exec(path);
    // (by the letter, capitals and all; and with no name it's the account's own list, which has nobody on it)
    if (off && method === "DELETE") return tenant && this.suppressed.delete(`${tenant} ${decodeURIComponent(off[1])}`) ? reply(200, "") : none();
    if (at === "POST /v2/email/identities") {
      if (this.identities.has(body.EmailIdentity)) return reply(400, {}, "AlreadyExistsException");
      const i = this.fresh(body.EmailIdentity); this.identities.set(body.EmailIdentity, i);
      return reply(200, { IdentityType: "DOMAIN", VerifiedForSendingStatus: false, DkimAttributes: { SigningEnabled: true, Status: "NOT_STARTED", Tokens: i.tokens, SigningHostedZone: ZONE, SigningAttributesOrigin: "AWS_SES" } });
    }
    const m = /^\/v2\/email\/identities\/([^/]+)(\/mail-from|\/feedback|\/dkim\/signing)?$/.exec(path), domain = m ? decodeURIComponent(m[1]) : "", i = this.see(domain);
    if (!m || !i) return none();
    if (method === "PUT" && m[2] === "/mail-from") { i.mailFrom = body.MailFromDomain; i.bounces = { since: this.clock(), is: "PENDING" }; return reply(200, ""); }
    if (method === "PUT" && m[2] === "/dkim/signing") { if (!this.stubborn) i.signature = { since: this.clock(), is: "PENDING" }; return reply(200, { DkimStatus: i.signature.is, DkimTokens: i.tokens, SigningHostedZone: ZONE }); }
    if (method === "PUT" && m[2] === "/feedback") { i.forwarding = body.EmailForwardingEnabled; return reply(200, ""); }
    if (method === "DELETE") { if ([...this.tenants.values()].some((t) => t.resources.has(this.arn(`identity/${domain}`)))) return reply(400, {}, "BadRequestException", "The identity is associated with a tenant."); this.identities.delete(domain); return reply(200, ""); }
    return reply(200, {
      IdentityType: "DOMAIN", VerifiedForSendingStatus: i.signature.is === "SUCCESS", FeedbackForwardingStatus: i.forwarding, DkimAttributes: { SigningEnabled: true, Status: i.signature.is, Tokens: i.tokens, SigningHostedZone: ZONE, SigningAttributesOrigin: "AWS_SES" },
      MailFromAttributes: { MailFromDomain: i.mailFrom ?? "", BehaviorOnMxFailure: "USE_DEFAULT_VALUE", MailFromDomainStatus: i.bounces.is },
    });
  }

  private async send(body: any, bytes: number, reply: (status: number, b?: unknown, type?: string, message?: string) => Response): Promise<Response> {
    const entries: any[] = body.BulkEmailEntries ?? [], bad = (m: string) => reply(400, {}, "BadRequestException", m), n = entries.length, left = this.clock();
    await this.during?.();
    this.bulk.push({ at: this.clock(), n, bytes, ok: false });
    const next = this.next.shift();
    if (typeof next === "object" && !Array.isArray(next)) return reply(next.status, {}, next.type, next.message);
    if (next === "lost") throw new TypeError("connection reset by email.eu-west-2.amazonaws.com");
    if (bytes > 1_048_576) return reply(413, "too big");
    if (!n || n > 50) return bad("1 to 50 destinations.");
    const t = body.DefaultContent?.Template, c = t?.TemplateContent, tracking = body.ConfigurationOverrides?.Tracking;
    if (!c?.Subject || !c.Html || !c.Text || t.TemplateData === undefined) return bad("The template needs its content.");
    if (tracking?.OpenTrackingEnabled !== "DISABLED" || tracking?.ClickTrackingEnabled !== "DISABLED") return reply(403, {}, "AccessDeniedException", `User: arn:aws:iam::${ACCOUNT}:user/kanbo-campaigns is not authorized to perform: ses:ApplyTrackingConfigurationOverrides`);
    if ([body.FromEmailAddress, ...(body.ReplyToAddresses ?? []), ...entries.flatMap((e) => (e.ReplacementHeaders ?? []).map((x: any) => x.Value))].some((v) => !/^[\x20-\x7e]{1,995}$/.test(v))) return bad("Local address contains control or whitespace");
    for (const e of entries) {
      if (e.Destination?.ToAddresses?.length !== 1 || e.Destination.CcAddresses || e.Destination.BccAddresses) return bad("(ours: one person to an entry)");
      if ((e.ReplacementTags ?? []).some((x: any) => !/^[A-Za-z0-9_-]{1,256}$/.test(x.Name) || !/^[A-Za-z0-9_-]{1,256}$/.test(x.Value))) return bad("Invalid tag.");
      if (this.poison.has(e.Destination.ToAddresses[0])) return bad(`Invalid address <${e.Destination.ToAddresses[0]}>`);
    }
    const from = /<([^<>]+)>$/.exec(body.FromEmailAddress)?.[1] ?? body.FromEmailAddress, domain = from.split("@")[1], tenant = this.tenants.get(body.TenantName);
    if (!tenant) return reply(404, {}, "NotFoundException", "Tenant does not exist.");
    if (tenant.status === "DISABLED") return reply(400, {}, "SendingPausedException", "Sending is paused for this tenant.");
    if (this.identities.has(domain) && !(tenant.resources.has(this.arn(`identity/${domain}`)) && tenant.resources.has(this.arn(`configuration-set/${body.ConfigurationSetName}`)))) return bad("The identity is not associated with the tenant.");
    const q = this.account.SendQuota;
    const all = !this.set || body.ConfigurationSetName !== CONFIGURATION_SET ? "CONFIGURATION_SET_NOT_FOUND" : !this.verified(domain) ? "MAIL_FROM_DOMAIN_NOT_VERIFIED" : !this.account.SendingEnabled ? "ACCOUNT_SENDING_PAUSED" : this.account.EnforcementStatus === "SHUTDOWN" ? "ACCOUNT_SUSPENDED" : null;
    const headers = Object.fromEntries((t.Headers ?? []).map((x: any) => [x.Name, x.Value]));
    const results = entries.map((e, i) => {
      const to: string = e.Destination.ToAddresses[0], sim = to.endsWith("@simulator.amazonses.com");
      const status = all ?? this.refuses.get(to) ?? (Array.isArray(next) ? next[i] : undefined) ?? (q.Max24HourSend >= 0 && q.SentLast24Hours >= q.Max24HourSend ? "ACCOUNT_DAILY_QUOTA_EXCEEDED" : !this.account.ProductionAccessEnabled && !sim ? "MESSAGE_REJECTED" : !/^[\x21-\x7e]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(to) ? "INVALID_PARAMETER" : "SUCCESS");
      if (status !== "SUCCESS") return { Status: status, Error: `Not sent to ${to}.` };
      q.SentLast24Hours++;
      const tags: Record<string, string> = Object.fromEntries((e.ReplacementTags ?? []).map((x: any) => [x.Name, x.Value])), about = { to, campaign: Number(tags.campaign), contact: Number(tags.contact) }, id = `ses-${this.sent.length + this.unrendered.length + this.held.length + 1}`;
      const values = JSON.parse(e.ReplacementEmailContent.ReplacementTemplate.ReplacementTemplateData);
      let missing: string | null = null;
      // values go in as they are, and what's in them isn't looked at again
      const fill = (s: string) => s.replace(/\{\{([^{}]*)\}\}/g, (whole, k: string) => { if (typeof values[k] === "string") return values[k]; missing ??= k; return whole; });
      const mail = { subject: fill(c.Subject), html: fill(c.Html), text: fill(c.Text) };
      if (missing !== null) { this.unrendered.push({ to, key: missing }); this.events.push({ ...about, kind: "render", detail: `Attribute '${missing}' is not present in the rendering data.` }); return { Status: "SUCCESS", MessageId: id }; }
      if (this.suppressed.has(`${body.TenantName} ${to}`)) { this.held.push(to); this.events.push({ ...about, kind: "held", detail: "OnTenantSuppressionList" }); return { Status: "SUCCESS", MessageId: id }; }
      const then = sim ? "dead" : this.bounces.get(to);
      if (then) this.events.push({ ...about, kind: then, detail: "smtp; 550 5.1.1 user unknown" });
      if (then === "dead" || then === "complaint") this.suppressed.add(`${body.TenantName} ${to}`);
      this.sent.push({ to, from: body.FromEmailAddress, replyTo: body.ReplyToAddresses?.[0] ?? null, ...mail, headers: { ...headers, ...Object.fromEntries((e.ReplacementHeaders ?? []).map((x: any) => [x.Name, x.Value])) }, tags, tenant: body.TenantName, id, at: left });
      return { Status: "SUCCESS", MessageId: id };
    });
    if (next === "vanish") throw new TypeError("connection reset");
    if (next === "page") return new Response("<html>502</html>", { status: 200 });
    if (next === "short") results.pop();
    this.bulk.at(-1)!.ok = true;
    return reply(200, { BulkEmailEntryResults: results });
  }
}

/** A design in somebody's Canva. `types`: an "email" can be had as code and never as a picture, a "doc" as neither, anything else as a picture and never as code */
export interface Drawing { id: string; title: string; types: string[]; pages: number; /** when it was last changed */ at: number; /** as wide as it was made, in px */ wide: number; /** only these pages can be had as pictures */ only?: number[] }
/** What Canva does with the next call, instead of working: says no · "lost": it never got there · "vanish": it did, and the answer never came · "page": somebody's error page */
export type CanvaNext = { status: number; code: string; message?: string } | "lost" | "vanish" | "page";
const CANVA_ID = /^[A-Za-z0-9_-]{1,50}$/, CANVA_SCOPES = ["design:meta:read", "design:content:read", "profile:read"];
/** what may be said about each kind of file, besides its type */
const FORMATS: Record<string, string[]> = { png: ["width", "height", "lossless", "transparent_background", "as_single_image", "export_quality", "pages"], jpg: ["quality", "width", "height", "export_quality", "pages"], html_bundle: ["pages"], pdf: ["size", "export_quality", "pages"] };
const inUrl = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

/** A pretend Canva: the page where people say yes, its API, and where its files are. Everybody in it is of one team and sees the same designs. */
export class FakeCanva {
  readonly env: CanvaEnv = { id: "OC-test", secret: "canva-secret-for-tests-only", back: "https://ref.supabase.test/functions/v1/campaigns/callback" };
  /** every call, "POST /oauth/token refresh_token" */ calls: string[] = []; /** what each export was asked for as */ formats: any[] = []; /** where files were fetched from */ fetched: string[] = [];
  /** who's at the browser: an account of their own for each name */ who = "ada";
  /** the next call with this in it */ next: [at: string, does: CanvaNext][] = [];
  /** while it has a call: let time pass, let somebody else in */ during: ((call: string) => Promise<void> | void) | null = null;
  /** how long it takes to make a file */ slow = 1_200;
  /** it never makes this design, and says why */ fails = new Map<string, string>();
  /** a free account's designs aren't made much bigger than they are. How it says so isn't written anywhere */ free: "refused" | "failed" | "smaller" | null = null;
  /** what's fetched in place of a file */ file: ((url: URL) => Response) | null = null;
  designs: Drawing[];
  private codes = new Map<string, { user: string; challenge: string; until: number }>(); private refresh = new Map<string, string>(); private access = new Map<string, { user: string; until: number; over?: boolean }>();
  private jobs = new Map<string, { user: string; d: Drawing; f: any; pages: number[]; at: number; error?: string }>(); private n = 0;
  constructor(readonly clock: () => number) {
    const day = (n: number) => clock() - n * 86_400_000, one = (id: string, title: string, types: string[], pages: number, at: number, wide = 1080): Drawing => ({ id, title, types, pages, at: day(at), wide });
    this.designs = [one("DAFnews", "January news", ["email"], 1, 0.1, 600), one("DAFposter", "Open weekend poster", ["custom"], 3, 1), one("DAFtwo", "Welcome, in two emails", ["email"], 2, 2, 600), one("DAFdoc", "What to say on the phone", ["doc"], 1, 3), one("DAFslides", "Members’ evening", ["presentation"], 4, 4, 1920),
      ...Array.from({ length: 55 }, (_, i) => one(`DAFweek${i + 1}`, `Timetable, week ${i + 1}`, ["custom"], 1, 5 + i))];
  }

  /** They sign in there and say yes: where their browser is sent. */
  yes(url: string, who = this.who): string {
    const u = new URL(url), q = u.searchParams, bad = (what: string): never => { throw new Error(`Canva wouldn't have opened that: ${what}`); }, code = `canva-code-${++this.n}`;
    if (`${u.origin}${u.pathname}` !== "https://www.canva.com/api/oauth/authorize" || q.get("response_type") !== "code") bad("address");
    if (q.get("client_id") !== this.env.id || q.get("redirect_uri") !== this.env.back) bad("client or redirect_uri");
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") ?? "") || q.get("code_challenge_method") !== "S256" || !q.get("state")) bad("challenge or state");
    if (u.search.includes("+") || !q.get("scope") || q.get("scope")!.split(" ").some((s) => !CANVA_SCOPES.includes(s))) bad("scopes");
    this.codes.set(code, { user: who, challenge: q.get("code_challenge")!, until: this.clock() + 10 * 60_000 });
    return `${this.env.back}?${new URLSearchParams({ code, state: q.get("state")! })}`;
  }
  /** … or they press Cancel. */
  no(url: string): string { return `${this.env.back}?${new URLSearchParams({ error: "access_denied", error_description: "The user has denied access", state: new URL(url).searchParams.get("state")! })}`; }
  /** They take it back, in Canva's own settings. */
  forget(who = this.who): void { for (const [t, user] of this.refresh) if (user === who) this.refresh.delete(t); for (const a of this.access.values()) if (a.user === who) a.over = true; }
  /** Is Kanbo still let in as them? */
  knows(who = this.who): boolean { return [...this.refresh.values()].includes(who); }

  /** What can be read twice is asked twice when a line goes dead (see FakeAmazon). A redirect is followed for whoever doesn't say they'd rather do that themselves. */
  wrap = (rest: typeof fetch): typeof fetch => (async (input: any, init: any = {}) => {
    if (!/(^|\.)canva\.com$/.test(new URL(String(input)).hostname)) return await rest(input, init);
    let r: Response;
    try { r = await this.hears(input, init); } catch (e) { if (typeof init.body !== "string") throw e; r = await this.hears(input, init); }
    const to = r.headers.get("location");
    return to && init.redirect !== "manual" ? await this.wrap(rest)(to, init) : r;
  }) as typeof fetch;
  private async hears(input: any, init: any): Promise<Response> {
    const url = new URL(String(input)), h = new Headers(init.headers), said = await words(init.body), form = new URLSearchParams(said), path = url.pathname.replace("/rest/v1", ""), call = `${init.method ?? "GET"} ${path}${form.has("grant_type") ? ` ${form.get("grant_type")}` : ""}`;
    if (url.hostname === "export-download.canva.com") return await this.download(url, h);
    if (url.hostname !== "api.canva.com" || !url.pathname.startsWith("/rest/v1/")) return new Response("<html>Nothing here</html>", { status: 404 });
    this.calls.push(call);
    await this.during?.(call);
    const i = this.next.findIndex(([at]) => call.includes(at)), does = i < 0 ? null : this.next.splice(i, 1)[0][1];
    if (does === "lost") throw new TypeError(`connection reset by ${url.href}`);
    if (does === "page") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
    if (does && does !== "vanish") return this.nope(does.status, does.code, does.message);
    const out = path.startsWith("/oauth/") ? await this.tokens(path, h, form) : this.api(call, path, url.searchParams, h, said);
    if (does === "vanish") throw new TypeError(`connection reset by ${url.href}`);
    return out;
  }
  private yep = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  private nope = (status: number, code: string, message = "No.") => new Response(JSON.stringify({ code, message }), { status, headers: { "Content-Type": "application/json" } });

  private async tokens(path: string, h: Headers, q: URLSearchParams): Promise<Response> {
    if (!h.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return this.nope(400, "invalid_request", "Invalid request");
    if (h.get("authorization") !== `Basic ${btoa(`${this.env.id}:${this.env.secret}`)}`) return this.nope(401, "invalid_access_token", `Client secret is invalid for ${this.env.id}`);
    const token = q.get("token") ?? "", user = this.refresh.get(token) ?? this.access.get(token)?.user;
    if (path === "/oauth/introspect") return this.yep({ active: !!user });
    // (every token of theirs, and their yes)
    if (path === "/oauth/revoke") { if (!user) return this.nope(400, "bad_request_params", "Token is neither an access or refresh token"); this.forget(user); return this.yep({}); }
    let who: string | undefined;
    if (q.get("grant_type") === "authorization_code") {
      const c = this.codes.get(q.get("code") ?? ""), proof = q.get("code_verifier") ?? "";
      this.codes.delete(q.get("code") ?? "");
      if (c && c.until > this.clock() && q.get("redirect_uri") === this.env.back && /^[\w.~-]{43,128}$/.test(proof) && inUrl(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof)))) === c.challenge) who = c.user;
    } else if (q.get("grant_type") === "refresh_token") { who = this.refresh.get(q.get("refresh_token") ?? ""); this.refresh.delete(q.get("refresh_token") ?? ""); } else return this.nope(400, "unsupported_grant_type");
    if (!who) return this.nope(400, "invalid_grant", "Invalid refresh token");
    // (an access token of theirs is up to 4 KB)
    const n = ++this.n, access_token = `canva-access-${n}-`.padEnd(3_500, "x"), refresh_token = `canva-refresh-${n}`;
    this.access.set(access_token, { user: who, until: this.clock() + 14_400_000 }); this.refresh.set(refresh_token, who);
    return this.yep({ access_token, refresh_token, token_type: "Bearer", expires_in: 14_400, scope: CANVA_SCOPES.join(" ") });
  }

  private shape = (d: Drawing) => ({
    id: d.id, title: d.title, owner: { user_id: "u-owner", team_id: "t-northwind" }, design_types: d.types, page_count: d.pages, created_at: Math.floor(d.at / 1000) - 60, updated_at: Math.floor(d.at / 1000),
    thumbnail: { width: 595, height: 335, url: `https://document-export.canva.com/${d.id}/thumbnail/0001.png?X-Amz-Date=${this.clock()}` }, urls: { edit_url: `https://www.canva.com/api/design/${d.id}-${this.clock()}/edit`, view_url: `https://www.canva.com/api/design/${d.id}-${this.clock()}/view` },
  });
  private can = (d: Drawing): Record<string, { page_numbers?: number[] }> => { const p = d.only ? { page_numbers: d.only } : {}; return d.types.includes("email") ? { pdf: {}, html_bundle: {}, html_standalone: {} } : d.types.includes("doc") ? { pdf: {} } : { pdf: {}, png: p, jpg: p }; };
  private api(call: string, path: string, q: URLSearchParams, h: Headers, said: string): Response {
    const a = this.access.get((h.get("authorization") ?? "").replace(/^Bearer /, "")), id = path.split("/")[2] ?? "";
    if (!a || a.until <= this.clock()) return this.nope(401, "invalid_access_token", "Access token is invalid");
    if (a.over) return this.nope(401, "revoked_access_token", "Access token has been revoked");
    if (call === "GET /users/me") return this.yep({ team_user: { user_id: `u-${a.user}`, team_id: "t-northwind" } });
    if (call === "GET /users/me/profile") return this.yep({ profile: { display_name: `${a.user[0].toUpperCase()}${a.user.slice(1)} at Northwind` } });
    if (call === "GET /designs") {
      const { query = "", continuation, ownership = "any", sort_by = "relevance", limit = "25", ...other } = Object.fromEntries(q), at = Number(continuation?.split(" ")[0] ?? 0), n = Number(limit), same = `${query} ${sort_by}`;
      if (Object.keys(other).length || query.length > 255 || ownership !== "any" || !["relevance", "modified_descending"].includes(sort_by) || !(n >= 1 && n <= 100) || (continuation && continuation !== `${at} ${same}`)) return this.nope(400, "bad_query_params", "Invalid query");
      const all = this.designs.filter((d) => d.title.toLowerCase().includes(query.toLowerCase())).sort((x, y) => (sort_by === "relevance" ? 0 : y.at - x.at));
      return this.yep({ items: all.slice(at, at + n).map(this.shape), ...(all.length > at + n ? { continuation: `${at + n} ${same}` } : {}) });
    }
    if (call.startsWith("GET /exports/")) {
      const j = this.jobs.get(id);
      if (!j || this.clock() > j.at + this.slow + 86_400_000) return this.nope(404, "not_found", "export job result has expired");
      if (j.user !== a.user) return this.nope(403, "permission_denied", "Not allowed to access export job");
      return this.yep({ job: this.now(id) });
    }
    if (call === "POST /exports") return h.get("content-type") === "application/json" ? this.begin(a.user, JSON.parse(said)) : this.nope(400, "bad_request_body");
    if (!CANVA_ID.test(id)) return this.nope(400, "invalid_request", `${id} does not match expected format for designId`);
    const d = this.designs.find((x) => x.id === id);
    if (!d || !call.startsWith("GET /designs/")) return this.nope(404, "design_not_found", `Design with id '${id}' not found`);
    return this.yep(path.endsWith("/export-formats") ? { formats: this.can(d) } : { design: this.shape(d) });
  }
  private begin(user: string, { design_id, format: f, ...other }: any): Response {
    const bad = (m: string) => this.nope(400, "bad_request_body", m), d = this.designs.find((x) => x.id === design_id), known = FORMATS[f?.type];
    if (Object.keys(other).length || !known || Object.keys(f).some((k) => k !== "type" && !known.includes(k))) return bad("Unknown field");
    if (!d) return this.nope(404, "design_not_found", `Design with id '${design_id}' not found`);
    const can = this.can(d)[f.type], pages: number[] = f.pages ?? Array.from({ length: f.type === "html_bundle" ? 1 : d.pages }, (_, i) => i + 1), none = pages.filter((n) => n > d.pages);
    if (!can) return bad(`${f.type} export not supported for this design type`);
    if (!pages.length || pages.some((n) => !(Number.isInteger(n) && n > 0)) || (f.type === "html_bundle" && pages.length > 1)) return bad("Invalid pages");
    if (none.length) return bad(`Requested page(s) [${none.join(", ")}] of a design with ${d.pages} page(s)`);
    if (can.page_numbers && pages.some((n) => !can.page_numbers!.includes(n))) return bad(`${f.type} export not supported for requested page(s) [${pages.join(", ")}]`);
    if ((f.type === "jpg" && !(f.quality >= 1 && f.quality <= 100)) || (f.width !== undefined && !(f.width >= 40 && f.width <= 25_000)) || !["regular", "pro", undefined].includes(f.export_quality)) return bad("Invalid format");
    const large = f.width > d.wide * 1.125 ? this.free : null, id = `job-${++this.n}`;
    if (large === "refused") return bad("Requested dimensions exceed expected bounds");
    this.formats.push(f); this.jobs.set(id, { user, d, f, pages, at: this.clock(), error: this.fails.get(d.id) ?? (large === "failed" ? "license_required" : undefined) });
    return this.yep({ job: this.now(id) });
  }
  private now(id: string) {
    const j = this.jobs.get(id)!;
    if (this.clock() < j.at + this.slow) return { id, status: "in_progress" };
    return j.error ? { id, status: "failed", error: { code: j.error, message: "It didn't work." } } : { id, status: "success", urls: j.pages.map((n) => `https://export-download.canva.com/${id}/${n}?X-Amz-Signature=canva-address-${id}`) };
  }
  private async download(url: URL, h: Headers): Promise<Response> {
    const [, id, page] = url.pathname.split("/"), j = this.jobs.get(id);
    this.fetched.push(url.href);
    if (h.has("authorization")) return new Response("<Error>Only one auth mechanism allowed</Error>", { status: 400 });
    if (this.file) return this.file(url);
    if (!j || this.clock() > j.at + this.slow + 86_400_000 || !url.search.endsWith(`canva-address-${id}`)) return new Response("<Error>Request has expired</Error>", { status: 403 });
    const wide = Math.min(j.f.width ?? j.d.wide, this.free === "smaller" ? j.d.wide : Infinity), png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, wide >> 8, wide & 255, 0, 0, 2, 0, 8, 2, 0, 0, 0, Number(page)]);
    if (j.f.type !== "html_bundle") return new Response(png);
    const html = `<!DOCTYPE html><html><head><title>${j.d.title}</title></head><body><table role="presentation"><tr><td><h1>${j.d.title}, ${page}</h1><img src="images/morning.png" alt="Image" width="600"><a href="https://northwind.example/book">Book now</a></td></tr></table></body></html>`;
    return new Response(await zip([{ name: "images/morning.png", data: png }, { name: "email.html", data: html }, { name: "email.txt", data: `${j.d.title}, ${page}` }]) as BlobPart);
  }
}

/** Amazon's own words for each, for the parts we read. */
const WORDS: Record<Event["kind"], (detail: string) => object> = {
  dead: () => ({ eventType: "Bounce", bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ status: "5.1.1", diagnosticCode: "smtp; 550 5.1.1 user unknown" }] } }),
  refused: () => ({ eventType: "Bounce", bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ status: "5.7.26", diagnosticCode: "smtp; 550-5.7.26 This mail has been blocked because the sender is unauthenticated" }] } }),
  soft: () => ({ eventType: "Bounce", bounce: { bounceType: "Transient", bounceSubType: "MailboxFull", bouncedRecipients: [{ status: "4.2.2", diagnosticCode: "smtp; 452 4.2.2 mailbox full" }] } }),
  held: () => ({ eventType: "Bounce", bounce: { bounceType: "Permanent", bounceSubType: "OnTenantSuppressionList", bouncedRecipients: [{}] } }),
  complaint: () => ({ eventType: "Complaint", complaint: { complaintSubType: null, complaintFeedbackType: "abuse" } }),
  reject: () => ({ eventType: "Reject", reject: { reason: "Bad content" } }),
  render: (detail) => ({ eventType: "Rendering Failure", failure: { templateName: "", errorMessage: detail } }),
};
/** A key like the one Amazon's message service signs with, and the least certificate that holds it. */
let signer: Promise<{ key: CryptoKey; certificate: string }> | null = null;
const der = (tag: number, ...parts: ArrayLike<number>[]): number[] => { const all = parts.flatMap((p) => Array.from(p)); return [tag, 0x82, all.length >> 8, all.length & 255, ...all]; };
const base64 = (b: ArrayLike<number>) => btoa(String.fromCharCode(...Array.from(b)));
const newSigner = async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return { key: pair.privateKey, certificate: base64(der(0x30, der(0x30, der(2, [1]), der(0x30), der(0x30), der(0x30), der(0x30), new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))))) };
};
/** What Amazon's message service brings for each: signed, and from our own topic. */
export async function snsNotice(e: Event, at: number, n = 1): Promise<{ body: string; certificate: string }> {
  const { key, certificate } = await (signer ??= newSigner());
  const m: Record<string, string> = { Type: "Notification", MessageId: `m-${n}`, TopicArn: `arn:aws:sns:eu-west-2:${ACCOUNT}:${TOPIC}`, Timestamp: new Date(at).toISOString(), SignatureVersion: "2", SigningCertURL: `https://sns.eu-west-2.amazonaws.com/SimpleNotificationService-${"0a".repeat(16)}.pem`,
    Message: JSON.stringify({ ...WORDS[e.kind](e.detail), mail: { destination: [e.to], tags: { "ses:configuration-set": [CONFIGURATION_SET], campaign: [String(e.campaign)], contact: [String(e.contact)] } } }) };
  m.Signature = base64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signedText(m)))));
  return { body: JSON.stringify(m), certificate };
}

/** The CRM's pretend world, with Amazon and Canva in it, and Kanbo's own public door (linkDoor.ts, the real one) where links lead. Time only passes when it's told to, or when somebody sleeps. */
export class CampaignsWorld extends World {
  amazon = new FakeAmazon(() => this.time); canva: FakeCanva;
  /** Kanbo's own email is refused, by somebody who says to whom */ noKanboEmail = false;
  /** Where links lead: Kanbo's door · nobody's there · a website with a page for everything · everything's sent on to another address · a wall that only lets browsers past */
  links: "door" | "nobody" | "website" | "elsewhere" | "wall" = "door"; linkHosts = ["links.kanbo.test"];
  /** what it brings Amazon's notices with */ certificate = "";
  private door: ((req: Request) => Promise<Response>) | null = null;
  constructor(at = "2026-12-29T10:00:00Z") {
    super(); this.time = Date.parse(at);
    // (the CRM's world keeps one of those that bring no key; here each one counts)
    const rest = this.fetch, kanbo = (async (input: any, init: any = {}) => {
      const { hostname } = new URL(String(input));
      if (this.linkHosts.includes(hostname)) return await this.atLinks(String(input), init);
      if (hostname !== "api.resend.com") return await rest(input, init);
      if (this.noKanboEmail) return new Response(JSON.stringify({ message: `Can't send to ${JSON.parse(init.body).to}` }), { status: 422 });
      this.emails.push(JSON.parse(init.body)); return new Response('{"id":"re_1"}');
    }) as typeof fetch;
    this.canva = new FakeCanva(() => this.time);
    this.fetch = this.canva.wrap(this.amazon.wrap(kanbo));
  }
  /** Somebody presses a link, or a mail app its own button. */
  async atLinks(url: string, init: any = {}): Promise<Response> {
    const method = init.method ?? "GET";
    if (this.links === "nobody" || !this.door) throw new TypeError("connection refused by links.kanbo.test");
    if (this.links === "website") return new Response(method === "GET" ? "<!doctype html><title>Northwind</title>" : "", { status: method === "GET" ? 200 : 405 });
    if (this.links === "elsewhere") return init.redirect === "manual" ? new Response(null, { status: 308, headers: { Location: url.replace("links.", "www.") } }) : new Response("Kanbo");
    if (this.links === "wall" && method === "POST") return new Response("Checking your browser", { status: 403 });
    return await this.door(new Request(url, init));
  }
  campaigns(pg: Pg, env: Partial<CampaignEnv> = {}): CampaignDeps {
    const d = this.deps(pg), db = client(pg, null);
    this.door = linkDoor({
      appUrl: "https://www.kanbo.test", now: () => this.time, sleep: (ms) => { this.pass(ms); return Promise.resolve(); }, background: d.background, warn: (what, detail) => d.warn(`door: ${what}`, detail),
      keys: async () => { const { data } = await db.from("mkt_worker").select("link_key, events_key").eq("id", 1).maybeSingle(); return { link: data.link_key, events: data.events_key }; },
      rpc: async (fn, args) => { const { data, error } = await db.rpc(fn, args); if (error) throw new Error(`${fn}: ${error.code}`); return data; },
      sns: { region: this.amazon.region, account: ACCOUNT, fetch: (async () => new Response(this.certificate)) as typeof fetch },
    });
    return {
      admin: d.admin, now: d.now, clock: () => new Date(this.time).toISOString(), background: d.background, warn: d.warn, fetch: this.fetch, sleep: (ms) => { this.pass(ms); return Promise.resolve(); },
      dns: (name: string, type: DnsType) => Promise.resolve(this.amazon.noDns ? null : this.amazon.dns.get(`${type} ${name}`) ?? []),
      env: { appUrl: "https://www.kanbo.test", ses: this.amazon.env, linkHost: "links.kanbo.test", mail: { key: "re_test", from: "Kanbo <hello@kanbo.test>" }, adminEmails: "admin@kanbo.test", eventsUrl: "https://ref.supabase.test/functions/v1/campaign-events", canva: this.canva.env, ...env },
    };
  }
  /** Everything that has happened since, the whole way round: signed by Amazon, brought to Kanbo's own door. What the door answered. */
  async notices(pg: Pg): Promise<number[]> {
    const [{ events_key }] = (await pg.query<{ events_key: string }>("select events_key from mkt_worker")).rows, said: number[] = [];
    for (const [i, e] of this.amazon.events.splice(0).entries()) {
      const { body, certificate } = await snsNotice(e, this.time, i + 1); this.certificate = certificate;
      said.push((await this.door!(new Request(`https://ref.supabase.test/functions/v1/campaign-events/sns/${events_key}`, { method: "POST", headers: { "Content-Type": "text/plain; charset=UTF-8" }, body }))).status);
    }
    return said;
  }
  /** What that comes to, without the way there. */
  async hear(pg: Pg): Promise<number> {
    const all = this.amazon.events.splice(0);
    for (const e of all) { const r = await client(pg, null).rpc("mkt_svc_event", { p_campaign: e.campaign, p_contact: e.contact, p_kind: e.kind, p_detail: e.detail, p_now: new Date(this.time).toISOString() }); if (r.error) throw new Error(r.error.message); }
    return all.length;
  }
}

export interface Studio extends Team { brand: number; domain: number; domainName: string; tenant: string; rows<T = Record<string, any>>(sql: string, ...p: unknown[]): Promise<T[]>;
  /** People who agreed: how many, or who. Their ids. */ bring(who: number | { email: string; first?: string; last?: string; attrs?: object; no_tracking?: boolean }[]): Promise<number[]>;
  /** A campaign that's scheduled for now, with this email. */ campaign(o?: { frozen?: Partial<Frozen>; expected?: number; sendAt?: string; stopAt?: string; most?: number; audience?: object; links?: string[] }): Promise<number>;
  statuses(campaign: number): Promise<Record<string, number>>; row(campaign: number): Promise<Record<string, any>> }
let studios = 0;
/** A workspace with Campaigns on: Ann owns it, Bob writes, Sue sends, Cat and Gus (a guest) do neither. One brand, whose domain is ready here and at Amazon. */
export async function studio(pg: Pg, w: CampaignsWorld, o: { cap?: number; allowance?: number; floor?: number; ready?: boolean; oneCompany?: boolean } = {}): Promise<Studio> {
  const t = await team(pg, { ann: "owner", bob: "member", sue: "member", cat: "member", gus: "guest" }), n = ++studios, cap = o.cap ?? 600_000, tenant = `ws-${n.toString(16).padStart(12, "0")}`, domainName = `news${n}.northwind.example`;
  const rows = async <T = Record<string, any>>(sql: string, ...p: unknown[]) => (await pg.query<T>(sql, p)).rows;
  await rows("insert into mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap, one_company, writers, senders, tenant) values ($1::uuid, true, $2, $3, $4, array[$5::uuid], array[$6::uuid], $7)", t.ws, Math.min(o.allowance ?? cap, cap), cap, o.oneCompany ?? true, t.people.bob, t.people.sue, tenant);
  const [d] = await rows("insert into mkt_domains (workspace_id, domain, state, made_at, checked_at, cap_floor) values ($1::uuid, $2, $3, now(), $5, $4) returning id", t.ws, domainName, o.ready === false ? "waiting" : "ready", o.floor ?? 100_000, new Date(w.time).toISOString());
  const [b] = await rows("insert into mkt_brands (workspace_id, domain_id, name, from_name, from_email, company, company_no, registered_office, postal_address, none_said_no_at) values ($1::uuid, $2, 'Northwind Studio', 'Northwind Studio', $3, 'Northwind Studio Ltd', '01234567', '1 Mill Lane, Leeds', '1 Mill Lane, Leeds', now()) returning id", t.ws, d.id, `hello@${domainName}`);
  if (o.ready !== false) w.amazon.ready(domainName, tenant);
  let made = 0;
  return Object.assign(t, {
    brand: b.id as number, domain: d.id as number, domainName, tenant, rows,
    async bring(who: number | { email: string; first?: string; last?: string; attrs?: object; no_tracking?: boolean }[]) {
      const list = typeof who === "number" ? Array.from({ length: who }, () => { const i = made++; return { email: `p${i}@acme.example`, first: `P${i}` }; }) : who;
      const got = await rows<{ id: string }>("insert into mkt_contacts (workspace_id, email, first_name, last_name, attrs, no_tracking) select $1::uuid, x.email, coalesce(x.first, ''), coalesce(x.last, ''), coalesce(x.attrs, '{}'), coalesce(x.no_tracking, false) from jsonb_to_recordset($2::jsonb) as x(email text, first text, last text, attrs jsonb, no_tracking boolean) returning id", t.ws, JSON.stringify(list));
      await rows("insert into mkt_consents (contact_id, brand_id, status, how, agreed_at) select unnest($1::bigint[]), $2, 'subscribed', 'import', now()", `{${got.map((r) => r.id).join()}}`, b.id);
      return got.map((r) => Number(r.id));
    },
    async campaign(c: { frozen?: Partial<Frozen>; expected?: number; sendAt?: string; stopAt?: string; most?: number; audience?: object; links?: string[] } = {}) {
      const at = c.sendAt ?? new Date(w.time).toISOString();
      const frozen = { from: `"Northwind Studio" <hello@${domainName}>`, replyTo: "team@northwind.example", subject: "News for {{t0}}", html: "<p>Hi {{h0}}</p><a href=\"https://links.kanbo.test/e/u/{{k}}\">Unsubscribe</a><img src=\"https://links.kanbo.test/e/o/{{k}}.gif\">", text: "Hi {{t0}}\n\nhttps://links.kanbo.test/e/u/{{k}}", slots: ["{{first_name|there}}"], linkHost: "links.kanbo.test", opens: true, ...c.frozen, audience: c.audience ?? { include: [{ everyone: true }], exclude: [] } };
      const [{ n }] = await rows<{ n: number }>("select count(*)::int as n from mkt_contacts where workspace_id = $1::uuid", t.ws);
      const id = (await rows<{ id: number }>("insert into mkt_campaigns (workspace_id, brand_id, name, status, frozen, send_at, stop_at, expected, most, scheduled_by) values ($1::uuid, $2, 'News', 'scheduled', $3::jsonb, $4::timestamptz, $5::timestamptz, $6, $7, $8::uuid) returning id", t.ws, b.id, JSON.stringify(frozen), at, c.stopAt ?? new Date(Date.parse(at) + 86_400_000).toISOString(), c.expected ?? n, c.most ?? null, t.people.ann))[0].id;
      for (const [i, url] of (c.links ?? []).entries()) await rows("insert into mkt_links (campaign_id, n, url) values ($1, $2, $3)", id, i + 1, url);
      return id;
    },
    statuses: async (c: number) => Object.fromEntries((await rows("select status, count(*)::int as n from mkt_sends where campaign_id = $1 group by 1 order by 1", c)).map((r) => [r.status, r.n])),
    row: async (c: number) => (await rows("select * from mkt_campaigns where id = $1", c))[0],
  });
}
