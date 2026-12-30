/* ============================================================
   KANBO CRM — Campaigns: the public door. Every link in every email we've
   ever sent leads here, for years: opens, clicks, unsubscribing, the two
   calls of the preferences page, and what Amazon tells us (sns.ts).
   What it promises:
   - a GET or a HEAD never changes what anybody gets: mail scanners open
     every link. Unsubscribing takes a POST, or a press on the page;
   - a mail app's one-click POST (RFC 8058) gets a 200 only once the no is
     saved, and never a redirect. When the database is away it's told so, and
     we go on trying;
   - a link only leads where the campaign's own list of links says, and a
     changed one leads nowhere;
   - it says nothing about anybody without their token, and then only what
     the page shows;
   - no cookies, and nothing is ever kept by a cache on the way.
   Supabase turns HTML from here into plain text: the pages are the app's,
   and what's said here is plain words.
   ============================================================ */
import { constantTimeEqual } from "../slackAppVerify.ts";
import { choicesUrl, readLinkToken } from "./links.ts";
import { snsDoor, type SnsDeps } from "./sns.ts";

export interface DoorDeps {
  /** the app: "https://www.kanbo.co.uk" */
  appUrl: string;
  /** link_key and events_key, from mkt_worker */
  keys(): Promise<{ link: string; events: string }>;
  /** one database function, with the service key; throws when it doesn't answer */
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>;
  /** goes on once we've answered; whatever it throws has been said already */
  background(work: Promise<unknown>): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** a line for the log: never an address, a name or a token */
  warn(what: string, detail?: string): void;
  sns: Omit<SnsDeps, "event" | "warn" | "now">;
}

const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="), (c) => c.charCodeAt(0));
// private and no-store on every answer: a redirect kept by a cache is a click nobody counts, or somebody else's
const ALWAYS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
// the page can call from any address: the token is the only key there is, and there are no cookies to borrow
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400" };
const say = (text: string, status: number, more: Record<string, string> = {}) => new Response(text, { status, headers: { ...ALWAYS, "Content-Type": "text/plain; charset=utf-8", ...more } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...ALWAYS, ...CORS, "Content-Type": "application/json" } });
const go = (to: string) => new Response(null, { status: 302, headers: { ...ALWAYS, Location: to } });

type Asked = { kind: "o" | "u" | "sns"; id: string } | { kind: "c"; id: string; n: number } | { kind: "who" | "choose" | "ping" };
/** What's asked, wherever it stands in the path: how much comes before it depends on the rewrite, and a mail app that finds links in plain text can leave a ")" or a ">" behind it. */
export function asked(pathname: string): Asked | null {
  let path = pathname;
  try { path = decodeURIComponent(pathname); } catch { /* as it came */ }
  const m = /\/(?:(o|u|sns)\/([\w-]{0,200})|c\/([\w-]{0,200})\/(\d{1,4})(?!\w)|(who|choose|ping)\/?$)/.exec(path);
  if (!m) return null;
  return m[1] ? { kind: m[1] as "o", id: m[2] } : m[4] ? { kind: "c", id: m[3], n: Number(m[4]) } : { kind: m[5] as "who" };
}

/** Fit for a browser to be sent to; null for anything else, whatever the database holds. */
function target(to: unknown): string | null {
  try {
    const u = new URL(String(to));
    return /^(https?|mailto|tel):$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

/** The body as text; null when it's bigger than it has any reason to be. */
async function text(req: Request, most: number): Promise<string | null> {
  const reader = req.body?.getReader(), read = new TextDecoder();
  if (!reader) return "";
  let all = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return all + read.decode();
    if ((size += value.byteLength) > most) { await reader.cancel().catch(() => {}); return null; }
    all += read.decode(value, { stream: true });
  }
}
const LATE = Symbol("late");
const nameOf = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : "unknown").slice(0, 120);
const id = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

export function linkDoor(d: DoorDeps): (req: Request) => Promise<Response> {
  /** Once for each kind of trouble a minute: a line for every email would drown the rest. */
  const said = new Map<string, number>();
  const warn = (what: string, detail?: string) => {
    if (d.now() - (said.get(what) ?? -Infinity) < 60_000) return;
    said.set(what, d.now());
    d.warn(what, detail);
  };
  const later = (work: Promise<unknown>) => d.background(work.catch((e) => warn("Something was lost after we answered", nameOf(e))));

  let kept: ReturnType<DoorDeps["keys"]> | null = null;
  const keys = () => kept ??= d.keys().then((k) => { if (!k?.link || !k.events) throw new Error("There are no keys yet."); return k; }).catch((e) => { kept = null; throw e; });
  /** null: not one of our links. What can't be one isn't worth asking the database for the key */
  const whose = async (token: string) => /^\w+-\w+-[\w-]{23,24}$/.test(token) ? await readLinkToken((await keys()).link, token) : null;
  /** Tries, waiting as long as `waits` says before each. */
  async function tries<T>(work: () => Promise<T>, waits: number[]): Promise<T> {
    for (let i = 0; ; i++) {
      if (waits[i]) await d.sleep(waits[i]);
      try { return await work(); } catch (e) { if (i >= waits.length - 1) throw e; }
    }
  }

  async function opened(token: string): Promise<void> {
    const w = await whose(token);
    if (w?.campaign && w.contact) await d.rpc("mkt_svc_opened", { p_campaign: w.campaign, p_contact: w.contact });
  }

  /** Where links led when we last asked. A slow database mustn't keep somebody who pressed a link waiting, nor one that's away send them nowhere. */
  const led = new Map<string, string>();
  async function clicked(token: string, n: number, p_count: boolean): Promise<Response> {
    try {
      const w = await tries(() => whose(token), [0, 400]);
      if (!w) return say("This link doesn’t work. It may have been cut short: go back to the email and press it there.", 404);
      const link = `${w.campaign}/${n}`, before = led.get(link);
      const asking = tries(() => d.rpc("mkt_svc_clicked", { p_campaign: w.campaign, p_contact: w.contact, p_n: n, p_count }), before ? [0, 1000, 5000, 20_000] : [0, 400]).then((found) => {
        // however late it comes: a link that Kanbo has stopped must lead nowhere from then on
        const to = target(found);
        if (!to) led.delete(link); else { if (led.size > 5000) led.clear(); led.set(link, to); }
        return to;
      });
      const to = before ? await Promise.race([asking.catch(() => LATE), d.sleep(1500).then(() => LATE)]) : await asking;
      if (to === LATE && before) { later(asking); return go(before); }
      return to && typeof to === "string" ? go(to) : say("This link has stopped working.", 410);
    } catch (e) {
      warn("A click couldn’t be looked up", nameOf(e));
      // the browser comes back by itself, and not everybody's at once
      return say("This link can’t be opened just now. We’ll try again in a few seconds: leave this page open.", 503, { "Retry-After": "10", Refresh: String(5 + Math.floor(Math.random() * 10)) });
    }
  }

  /** A mail app's own unsubscribe button. It may never ask twice, so a no we couldn't save isn't let go. */
  async function oneClick(token: string): Promise<Response> {
    const save = async (): Promise<Response> => {
      const w = await whose(token);
      if (!w) return say("This link doesn’t work. It may have been cut short.", 400);
      if (!w.contact) return say("This was a test email, so nothing has changed.", 200);
      await d.rpc("mkt_svc_unsubscribe", { p_campaign: w.campaign, p_contact: w.contact, p_scope: "one_click" });
      return say("Done. You won’t get these emails any more.", 200);
    };
    try { return await tries(save, [0, 500]); } catch (e) {
      warn("An unsubscribe couldn’t be saved, and is being tried again", nameOf(e));
      // numbers only, as the link has them: enough to put it right by hand
      const [campaign, contact] = token.split("-").map((x) => parseInt(x, 36));
      d.background(tries(save, [4000, 10_000, 30_000, 60_000]).catch(() => d.warn("AN UNSUBSCRIBE WAS NEVER SAVED", `campaign ${campaign}, contact ${contact}`)));
      return say("That couldn’t be saved just now. Please try again in a minute.", 503, { "Retry-After": "60" });
    }
  }

  /** The page's two calls: who the link is for, and what they choose. The answer to a choice is how things stand after it. */
  async function page(req: Request, kind: "who" | "choose"): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...ALWAYS, ...CORS } });
    if (req.method !== "POST") return json({ error: "METHOD" }, 405);
    let q: Record<string, unknown> | null = null;
    try { q = JSON.parse(await text(req, 2000) ?? ""); } catch { /* below */ }
    if (typeof q?.m !== "string") return json({ error: "BAD_LINK" }, 400);
    const { do: choice } = q, brand = id(q.brand);
    if (kind === "choose" && (!["brand", "all", "back"].includes(choice as string) || (q.brand != null && !brand))) return json({ error: "BAD_CHOICE" }, 400);
    try {
      const w = await whose(q.m);
      if (!w) return json({ error: "BAD_LINK" }, 400);
      const them = { p_campaign: w.campaign, p_contact: w.contact }, who = () => tries(() => d.rpc("mkt_svc_who", them), [0, 300]);
      if (kind === "who") return json({ ok: true, who: await who() ?? null });
      if (w.contact) {
        if (brand) {
          // only one that they've been shown: with separate companies, somebody who tried the numbers one by one would learn who else there is
          const now = await who() as { brands?: { id: number }[] } | null;
          if (!now) return json({ ok: true, who: null });
          if (!now.brands?.some((b) => b.id === brand)) return json({ error: "BAD_CHOICE" }, 400);
        }
        if (choice === "back") await d.rpc("mkt_svc_back", { ...them, p_brand: brand });
        else await d.rpc("mkt_svc_unsubscribe", { ...them, p_scope: choice === "all" ? "all" : "brand", p_brand: brand });
      }
      // it's saved: not being able to look again doesn't make it untrue
      return json({ ok: true, who: await who().catch(() => undefined) });
    } catch (e) {
      warn(kind === "who" ? "The preferences page couldn’t be filled in" : "A choice couldn’t be saved", nameOf(e));
      return json({ error: "UNAVAILABLE" }, 503);
    }
  }

  async function amazon(req: Request, key: string): Promise<Response> {
    if (!constantTimeEqual((await keys()).events, key)) { warn("Amazon’s door was tried with the wrong key"); return say("No.", 403); }
    const raw = await text(req, 1_000_000);
    if (raw === null) return say("Too big.", 413);
    const out = await snsDoor(raw, { ...d.sns, now: d.now, warn, event: (e) => tries(() => d.rpc("mkt_svc_event", { p_campaign: e.campaign, p_contact: e.contact, p_kind: e.kind, p_detail: e.detail }), [0, 500]) });
    return say(out.say, out.status);
  }

  return async (req) => {
    const at = asked(new URL(req.url).pathname), look = req.method === "GET" || req.method === "HEAD";
    try {
      if (at?.kind === "who" || at?.kind === "choose") return await page(req, at.kind);
      if (at?.kind === "ping" && look) return say("Kanbo", 200);
      if (at?.kind === "o" && look) {
        // the picture whatever happens: a broken one shows in the email
        if (req.method === "GET") later(opened(at.id));
        return new Response(req.method === "GET" ? GIF : null, { headers: { ...ALWAYS, "Content-Type": "image/gif", "Content-Length": String(GIF.length) } });
      }
      if (at?.kind === "c" && look) return await clicked(at.id, at.n, req.method === "GET");
      if (at?.kind === "u" && look) return go(choicesUrl(d.appUrl, at.id));        // the page asks first, and says so when the link's no good
      if (at?.kind === "u" && req.method === "POST") return await oneClick(at.id);
      if (at?.kind === "sns" && req.method === "POST") return await amazon(req, at.id);
      return say("There’s nothing here.", at ? 405 : 404);
    } catch (e) {
      warn("The door couldn’t answer", nameOf(e));
      return say("Please try again in a moment.", 503, { "Retry-After": "10" });
    } finally {
      if (req.body && !req.bodyUsed) await req.body.cancel().catch(() => {});
    }
  };
}
