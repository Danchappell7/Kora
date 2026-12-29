// ============================================================
// KANBO CRM — filling a record's empty details from the company's own public
// website. No paid data, no logins: the home page and a few pages it links to
// (about, contact, team), read through net.ts's checks.
//
// What a site states outright (its description, social links, logo, address,
// founding date) is taken from its own tags without AI. AI, when it's set up,
// only reads the page's words for what's left, and may answer "not said".
// Nothing already filled in is ever changed.
// ============================================================
import { aiJson, AiError, answerValue, clip, data, DATA_RULE, tidy, type AiPorts } from "./ai.ts";
import { NetError, safeFetch, type SafeNet } from "./net.ts";
import { registrable } from "./sync.ts";
import type { Attribute, EnrichField, Value, Values } from "./types.ts";
import { isEmpty, normalizeValue, parseLocation, type NormalizeCtx } from "./values.ts";

// ---------- reading a page ----------
export interface SitePage {
  url: string; title: string; siteName: string; description: string;
  icons: { href: string; size: number; kind: "touch" | "icon" }[];
  social: Partial<Record<"linkedin" | "twitter" | "facebook" | "instagram", string>>;
  org: { name?: string; description?: string; logo?: string; founded?: string; address?: { line1?: string; city?: string; region?: string; postcode?: string; country?: string } };
  links: { href: string; text: string }[];
  text: string;
}
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", ndash: "-", mdash: ", ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", eacute: "é", pound: "£", euro: "€" };
export const unescapeHtml = (s: string): string => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
  const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
});
const squash = (s: string) => unescapeHtml(s).replace(/\s+/g, " ").trim();
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = unescapeHtml(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}
const absolute = (href: string, base: string): string => { try { const u = new URL(href, base); if (u.protocol === "http:") u.protocol = "https:"; return u.protocol === "https:" ? u.toString() : ""; } catch { return ""; } };

const SOCIAL: [keyof SitePage["social"], RegExp][] = [
  ["linkedin", /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/(company|school|showcase|in)\/[^/?#]+/i],
  ["twitter", /^https:\/\/(www\.|mobile\.)?(twitter|x)\.com\/(?!share|intent|home|search|hashtag|i\/)[A-Za-z0-9_]{1,30}(?=$|[/?#])/i],
  ["facebook", /^https:\/\/((www|m|en-gb)\.)?facebook\.com\/(?!sharer|share|dialog|tr\b|plugins|login|policy|help)[^?#]+/i],
  ["instagram", /^https:\/\/(www\.)?instagram\.com\/(?!p\/|reel\/|explore|accounts)[A-Za-z0-9_.]+/i],
];
/** The first profile link of each network that isn't a share button. */
export function socialLinks(hrefs: readonly string[]): SitePage["social"] {
  const out: SitePage["social"] = {};
  for (const h of hrefs) for (const [key, re] of SOCIAL) { if (out[key]) continue; const m = re.exec(h.replace(/^http:/, "https:")); if (m) out[key] = m[0].replace(/\/+$/, ""); }
  return out;
}

export function readPage(html: string, url: string): SitePage {
  const src = html.slice(0, 1_500_000);
  const head = /<head[\s>][\s\S]*?<\/head>/i.exec(src)?.[0] ?? src.slice(0, 200_000);
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) { const a = attrsOf(m[0]); const k = (a.property ?? a.name ?? "").toLowerCase(); if (k && a.content && !meta[k]) meta[k] = squash(a.content); }
  const icons: SitePage["icons"] = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrsOf(m[0]), rel = (a.rel ?? "").toLowerCase();
    if (!a.href || a.href.startsWith("data:")) continue;
    if (/apple-touch-icon/.test(rel)) icons.push({ href: absolute(a.href, url), size: Number(/(\d+)x/i.exec(a.sizes ?? "")?.[1]) || 180, kind: "touch" });
    else if (/(^|\s)icon(\s|$)/.test(rel)) icons.push({ href: absolute(a.href, url), size: /svg/i.test(a.type ?? a.href) ? 512 : Number(/(\d+)x/i.exec(a.sizes ?? "")?.[1]) || 16, kind: "icon" });
  }
  const org: SitePage["org"] = {}, same: string[] = [];
  for (const m of src.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { gatherOrg(JSON.parse(m[1].trim()), org, same, url); } catch { /* broken markup: skip it */ } }
  const links: SitePage["links"] = [];
  for (const m of src.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) { const href = absolute(attrsOf(m[1]).href ?? "", url); if (href && links.length < 1500) links.push({ href, text: squash(m[2].replace(/<[^>]+>/g, " ")).slice(0, 200) }); }
  const text = squash(src
    .replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|iframe|head|select)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|section|tr|td|footer|header|article)>|<br\s*\/?>/gi, " . ").replace(/<[^>]+>/g, " ")).replace(/(\s*\.\s*){2,}/g, ". ");
  return {
    url, title: squash(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? ""), siteName: meta["og:site_name"] ?? meta["application-name"] ?? "",
    description: meta.description ?? meta["og:description"] ?? meta["twitter:description"] ?? "",
    icons: icons.filter((i) => i.href), social: { ...socialLinks(links.map((l) => l.href)), ...socialLinks(same) }, org, links, text: text.slice(0, 40_000),
  };
}
const ORG = /(Organization|Corporation|LocalBusiness|Store|Restaurant|HealthClub|ExerciseGym|SportsActivityLocation|ProfessionalService|MedicalBusiness|Hotel|EducationalOrganization|NGO|Brand)$/;
function gatherOrg(node: unknown, org: SitePage["org"], same: string[], base: string, depth = 0): void {
  if (depth > 6 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const x of node.slice(0, 50)) gatherOrg(x, org, same, base, depth + 1); return; }
  const n = node as Record<string, unknown>;
  const types = (Array.isArray(n["@type"]) ? n["@type"] : [n["@type"]]).map(String);
  if (types.some((t) => ORG.test(t))) {
    const str = (v: unknown) => (typeof v === "string" ? squash(v) : "");
    org.name ??= str(n.name) || undefined;
    org.description ??= str(n.description) || undefined;
    const logo = typeof n.logo === "string" ? n.logo : str((n.logo as { url?: unknown } | undefined)?.url);
    if (logo) org.logo ??= absolute(logo, base) || undefined;
    const born = /^(\d{4})(-\d{2}-\d{2})?/.exec(str(n.foundingDate));
    if (born) org.founded ??= born[2] ? born[0] : `${born[1]}-01-01`;
    const a = (Array.isArray(n.address) ? n.address[0] : n.address) as Record<string, unknown> | undefined;
    if (a && typeof a === "object" && !org.address) {
      const country = typeof a.addressCountry === "string" ? a.addressCountry : str((a.addressCountry as { name?: unknown } | undefined)?.name);
      const got = { line1: str(a.streetAddress), city: str(a.addressLocality), region: str(a.addressRegion), postcode: str(a.postalCode), country };
      if (got.city || got.country) org.address = Object.fromEntries(Object.entries(got).filter(([, v]) => v));
    }
    for (const s of Array.isArray(n.sameAs) ? n.sameAs : [n.sameAs]) if (typeof s === "string") same.push(s);
  }
  for (const k of ["@graph", "publisher", "mainEntity", "about", "parentOrganization", "itemListElement"]) if (n[k] && k !== "parentOrganization") gatherOrg(n[k], org, same, base, depth + 1);
}

/** Pages on the same site most likely to say who they are, best first. */
export function usefulLinks(p: SitePage, want: "company" | "person"): string[] {
  const home = registrable(new URL(p.url).hostname);
  const score = (l: { href: string; text: string }): number => {
    const path = new URL(l.href).pathname.toLowerCase(), t = l.text.toLowerCase();
    const hit = (re: RegExp) => (re.test(path) ? 2 : 0) + (re.test(t) ? 1 : 0);
    const team = hit(/\b(team|people|leadership|management|our-team|meet)\b/), about = hit(/\b(about|about-us|company|who-we-are|our-story|story)\b/), contact = hit(/\b(contact|contact-us|locations?|find-us|visit)\b/);
    return want === "person" ? team * 3 + about : about * 3 + contact * 2 + team;
  };
  const seen = new Set<string>([new URL(p.url).pathname]);
  return p.links.filter((l) => registrable(new URL(l.href).hostname) === home && !/\.(pdf|jpe?g|png|zip|docx?)$/i.test(new URL(l.href).pathname))
    .map((l) => ({ l, s: score(l) - new URL(l.href).pathname.split("/").length * 0.1 })).filter((x) => x.s > 0.5).sort((a, b) => b.s - a.s)
    .flatMap(({ l }) => { const u = new URL(l.href); u.hash = ""; u.search = ""; if (seen.has(u.pathname)) return []; seen.add(u.pathname); return [u.toString()]; });
}

// ---------- reading a site ----------
export interface EnrichPorts { net: SafeNet; ai: AiPorts | null }
/** A company's home page and up to `extra` more. Null when there's no site to read. */
export async function readSite(domain: string, net: SafeNet, want: "company" | "person" = "company", extra = 2): Promise<SitePage[] | null> {
  const get = async (url: string): Promise<SitePage | null> => {
    try {
      const r = await safeFetch(url, { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-GB,en;q=0.8" }, maxBytes: 1_500_000, timeoutMs: 10_000 }, net);
      if (r.status !== 200 || !/html/i.test(r.headers["content-type"] ?? "text/html")) return null;
      return readPage(r.text, r.url);
    } catch (e) { if (e instanceof NetError) return null; throw e; }
  };
  const home = await get(`https://${domain}/`) ?? (domain.startsWith("www.") ? null : await get(`https://www.${domain}/`));
  if (!home) return null;
  const more = await Promise.all(usefulLinks(home, want).slice(0, extra).map(get));
  return [home, ...more.filter((p): p is SitePage => !!p)];
}

/** The best square picture the site gives itself, checked to be a picture. */
export async function findLogo(pages: SitePage[], net: SafeNet): Promise<string | null> {
  const home = pages[0];
  if (!home) return null;
  const touch = home.icons.filter((i) => i.kind === "touch").sort((a, b) => b.size - a.size), rest = home.icons.filter((i) => i.kind === "icon" && i.size >= 48).sort((a, b) => b.size - a.size);
  const tries = [...touch, ...rest].map((i) => i.href);
  tries.push(new URL("/apple-touch-icon.png", home.url).toString(), ...pages.flatMap((p) => (p.org.logo ? [p.org.logo] : [])), ...home.icons.filter((i) => i.kind === "icon" && i.size < 48).map((i) => i.href), new URL("/favicon.ico", home.url).toString());
  for (const url of [...new Set(tries)].slice(0, 5)) {
    try {
      const r = await safeFetch(url, { maxBytes: 2_000, timeoutMs: 5_000 }, net);
      if (r.status === 200 && /^image\//i.test(r.headers["content-type"] ?? "") && r.text.length > 50) return r.url.length <= 1000 ? r.url : null;
    } catch { /* the next one */ }
  }
  return null;
}

export type Found = Partial<Record<EnrichField, unknown>>;
const flat = (x: string) => x.normalize("NFKD").toLowerCase().replace(/[&+]/g, "and").replace(/[^a-z0-9]/g, "");
/** The ways an address may write a name: "Oak & Ash" is oakandash.com, and "Harbour & Vale" is harbourvale.co.uk. */
const squashed = (name: string): string[] => [flat(name), flat(name.replace(/\s*[&+]\s*|\s+and\s+/gi, ""))].filter((x) => x.length > 1);
const labelOf = (domain: string) => flat(registrable(domain).split(".")[0]);
/** "Acme | Gyms in London" → "Acme" */
const nameFromTitle = (p: SitePage, domain: string): string => {
  const label = labelOf(domain);
  const parts = p.title.split(/\s+[|\-–·:»]\s+|\s*\|\s*/).map((x) => x.trim()).filter(Boolean);
  return parts.find((x) => squashed(x).some((f) => label.startsWith(f) || f.startsWith(label))) ?? "";
};
/** What a company is called when only an email address is known: "mail.blue-river.co.uk" → "Blue River" */
export function nameOfHost(host: string): string {
  return registrable(host).split(".")[0].replace(/-/g, " ").replace(/[a-z0-9]+/gi, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}
/** The database says the same (crm_name_of_host in 0062), except that it doesn't know every ending: at blue-river.edu.sg it takes the name to be "Edu". */
export function misnamed(name: string, host: string): boolean {
  const [, ...ending] = registrable(host).split(".");
  return ending.length > 1 && name === nameOfHost(ending[0]);
}
/** The name a site gives itself, when it plainly belongs to this address: "Wong Architects" for wongarchitects.com, "British Airways" for ba.com.
 *  Null for a slogan, somebody else's name, or a page that's for sale. */
export function betterName(stated: unknown, domain: string): string | null {
  if (typeof stated !== "string") return null;
  const label = labelOf(domain);
  const fits = (x: string) => {
    const initials = squashed(x.split(/\s+/).map((w) => w[0]).join(" "));
    return x.length <= 60 && (initials.includes(label) || squashed(x).some((n) => n.startsWith(label) || label.startsWith(n) || (n.length > 3 && label.includes(n))));
  };
  const name = [...stated.split(/\s+[|\-–·:»]\s+|\s*\|\s*/), stated].map((x) => x.trim()).find(fits);
  return !name ? null : name === name.toLowerCase() ? name.replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : name;
}
/** What a site says outright, without AI. */
export function statedFacts(pages: SitePage[], domain: string): Found {
  const first = <T>(pick: (p: SitePage) => T | undefined | "" | null): T | undefined => { for (const p of pages) { const v = pick(p); if (v) return v; } return undefined; };
  const social = (k: keyof SitePage["social"]) => first((p) => p.social[k]);
  const found: Found = {
    name: first((p) => p.org.name) ?? (pages[0]?.siteName || nameFromTitle(pages[0], domain) || undefined),
    description: first((p) => p.org.description) ?? (pages[0]?.description || undefined),
    primary_location: first((p) => p.org.address), foundation_date: first((p) => p.org.founded),
    linkedin: social("linkedin"), twitter: social("twitter"), facebook: social("facebook"), instagram: social("instagram"),
  };
  if (typeof found.name === "string" && (found.name.length > 80 || /^(home|welcome|index)$/i.test(found.name))) delete found.name;
  if (typeof found.description === "string") found.description = clip(tidy(found.description), 600);
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined && v !== ""));
}

const nullable = { type: ["string", "null"] };
const ASK: Partial<Record<EnrichField, string>> = {
  description: "one or two plain sentences on what the company does and for whom", primary_location: 'its main office or site as "City, Country"', employee_range: "how many people work there, only if the pages say", categories: "the options that fit what it does",
  foundation_date: "the year or date it was founded", job_title: "this person's job title there", name: "the company's everyday name",
};
/** What's left to work out from the pages' words. */
export async function readWithAi(pages: SitePage[], want: { field: EnrichField; attr: Attribute }[], person: string | null, ai: AiPorts, ctx: NormalizeCtx = {}): Promise<Map<string, Value>> {
  const out = new Map<string, Value>();
  const asked = want.filter((w) => ASK[w.field]).slice(0, 12);
  if (!asked.length) return out;
  const shape = (a: Attribute): Record<string, unknown> => {
    const titles = (a.config.options ?? []).filter((o) => !o.archived).map((o) => o.title);
    if (a.type === "select" || a.type === "status") return a.multi ? { type: "array", items: { type: "string", enum: titles.length ? titles : ["NONE"] } } : { type: "string", enum: [...titles, "NONE"] };
    return nullable;
  };
  const properties = Object.fromEntries(asked.map((w) => [w.field, shape(w.attr)]));
  const got = await aiJson({
    system: `You read a company's own website and fill in what it states ${person ? "about one person who works there" : "about itself"}. ${DATA_RULE}\nPlain British English, no marketing language, no em dashes. Answer null, NONE or an empty list for anything the pages don't clearly say: a gap is better than a guess.`,
    messages: [{ role: "user", content: [
      person ? `The person: ${JSON.stringify(person)}` : "", `Find: ${JSON.stringify(Object.fromEntries(asked.map((w) => [w.field, person && w.field === "description" ? "one sentence on who this person is at the company" : ASK[w.field]])))}`,
      ...pages.map((p) => data(`page ${p.url.replace(/[^\w]+/g, " ").slice(0, 80)}`, { url: p.url, title: p.title, description: p.description, text: clip(p.text, 14_000) })),
    ].filter(Boolean).join("\n") }],
    maxTokens: 2500, effort: "low", schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
  }, ai);
  for (const w of asked) { const v = storedValue(w.attr, w.field, got[w.field], ctx); if (v !== null) out.set(w.attr.id, v); }
  return out;
}
/** A found value in the attribute's own form; null when it doesn't fit. */
export function storedValue(attr: Attribute, field: EnrichField, raw: unknown, ctx: NormalizeCtx = {}): Value | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (attr.type === "location") {
    if (typeof raw === "string") { const l = parseLocation(raw); return l && (l.city || l.country) ? l : null; }
    const n = normalizeValue(attr, raw, ctx);
    return n.ok && !isEmpty(n.value) ? n.value : null;
  }
  if (field === "foundation_date" && typeof raw === "string") {
    const y = /\b(1[5-9]\d\d|20\d\d)(-\d\d-\d\d)?\b/.exec(raw);
    if (!y || Number(y[1]) > (ctx.now ?? new Date()).getUTCFullYear()) return null;
    return answerValue(attr, y[2] ? y[0] : attr.type === "date" ? `${y[1]}-01-01` : y[1], ctx);
  }
  return answerValue(attr, raw, ctx);
}

export interface Enriched { values: Values; logoUrl: string | null }
/** Everything new a site says for this record: only for attributes set to fill themselves, and only where they're empty. */
export async function enrichRecord(q: { domain: string; person: string | null; attributes: Attribute[]; current: Values; hasLogo: boolean; ctx?: NormalizeCtx }, p: EnrichPorts): Promise<Enriched | null> {
  const want = q.attributes.filter((a) => a.config.enrich && !a.archived && isEmpty(q.current[a.id])).map((attr) => ({ field: attr.config.enrich as EnrichField, attr }));
  const needLogo = !q.hasLogo && !q.person;
  if (!want.length && !needLogo) return { values: {}, logoUrl: null };
  const pages = await readSite(q.domain, p.net, q.person ? "person" : "company", 3);
  if (!pages) return null;
  const values: Values = {};
  if (q.person) {
    // only a page that names them can say anything about them
    const names = q.person.toLowerCase();
    const about = pages.filter((x) => x.text.toLowerCase().includes(names));
    if (about.length && p.ai) await fill(about, want.filter((w) => w.field === "job_title" || w.field === "description"));
    return { values, logoUrl: null };
  }
  const stated = statedFacts(pages, q.domain);
  for (const w of want) { const v = storedValue(w.attr, w.field, stated[w.field], q.ctx); if (v !== null) values[w.attr.id] = v; }
  if (p.ai) await fill(pages, want.filter((w) => values[w.attr.id] === undefined && w.field !== "name"));
  return { values, logoUrl: needLogo ? await findLogo(pages, p.net) : null };

  async function fill(from: SitePage[], left: typeof want) {
    // without AI (not set up, today's allowance spent) what the site states still counts
    try { for (const [id, v] of await readWithAi(from, left, q.person, p.ai!, q.ctx)) values[id] = v; }
    catch (e) { if (!(e instanceof AiError)) throw e; }
  }
}
