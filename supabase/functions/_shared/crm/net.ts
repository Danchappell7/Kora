// ============================================================
// KANBO CRM — fetching addresses people typed (a workflow's web request, a
// company's own website) without ever reaching inside a network.
//
//   https only, to a real hostname · every address it resolves to must be
//   public (no private, loopback, link-local, CGNAT or cloud metadata
//   ranges) · the connection goes to exactly the address that was checked,
//   so a second DNS answer can't swap in another · redirects are followed
//   by hand, each one checked again, and drop the caller's own headers when
//   they leave the site · answers are capped in size and in time.
//
// Builds on the webhook dispatcher's checks (_shared/api/webhookDispatch.ts).
// Pure: DNS, sockets and fetch are passed in.
// ============================================================
import { checkDestination, isRuntimeUnsupported, networkMessage, DeliveryError, type Conn, type NetApi, type Resolver, type SendTarget } from "../api/webhookDispatch.ts";
import { decodeBytes } from "../mailGmail.ts";

export interface SafeNet {
  resolve: Resolver;
  /** raw sockets (Deno.connect + startTls); without them, fetch is used after the same checks */
  net: NetApi | null;
  fetch: typeof fetch;
  /** Kanbo's own hosts, never called */
  blockedHosts?: readonly string[];
}
export interface SafeRequest { method?: string; headers?: Record<string, string>; body?: string; maxBytes?: number; timeoutMs?: number; maxRedirects?: number }
export interface SafeResponse { status: number; headers: Record<string, string>; text: string; /** where it ended up */ url: string; truncated: boolean }

/** A refusal or failure in plain words. `retry`: the address was fine, the service wasn't. */
export class NetError extends Error {
  constructor(message: string, readonly retry = false) { super(message); this.name = "NetError"; }
}
export const NET_LIMITS = { bytes: 1_000_000, timeoutMs: 15_000, redirects: 4, requestBytes: 256_000 } as const;
export const NET_USER_AGENT = "Kanbo/1.0 (+https://www.kanbo.co.uk)";
const HEAD_LIMIT = 64 * 1024;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
/** headers the request sets itself, or that could be used to confuse a proxy */
const OWN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "expect", "keep-alive", "proxy-authorization", "proxy-connection", "accept-encoding"]);

export function cleanHeaders(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {}).slice(0, 40)) {
    const key = k.trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(key) || OWN_HEADERS.has(key.toLowerCase())) continue;
    out[key] = String(v ?? "").replace(/[^\t\x20-\x7e\x80-\xff]+/g, " ").trim().slice(0, 4000);
  }
  return out;
}

export async function safeFetch(url: string, req: SafeRequest, deps: SafeNet): Promise<SafeResponse> {
  let method = (req.method ?? "GET").toUpperCase();
  if (!METHODS.has(method)) throw new NetError("That method isn't allowed.");
  let body = method === "GET" || method === "HEAD" ? undefined : req.body;
  if (body && new TextEncoder().encode(body).length > NET_LIMITS.requestBytes) throw new NetError("That's too much to send at once.");
  let headers = cleanHeaders(req.headers);
  const maxBytes = req.maxBytes ?? NET_LIMITS.bytes;
  const deadline = Date.now() + (req.timeoutMs ?? NET_LIMITS.timeoutMs);
  let at = url.trim();
  for (let hop = 0; ; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new NetError("It took too long to answer.", true);
    const dest = await checkDestination(at.replace(/#.*$/, ""), deps.resolve, deps.blockedHosts ?? []);
    if (!dest.ok) throw new NetError(plain(dest.error), /look up/.test(dest.error));
    const target = { url: dest.url, host: dest.host, port: dest.port, path: dest.path };
    const res = await once(target, dest.addresses, method, headers, body, maxBytes, Math.max(500, left), deps);
    const to = res.headers.location;
    if (![301, 302, 303, 307, 308].includes(res.status) || !to) return { ...res, url: dest.url };
    if (hop >= (req.maxRedirects ?? NET_LIMITS.redirects)) throw new NetError("It redirects too many times.");
    let next: URL;
    try { next = new URL(to, dest.url); } catch { throw new NetError("It redirects to an address that can't be read."); }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) { method = "GET"; body = undefined; }
    if (next.origin !== new URL(dest.url).origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => /^(accept|accept-language|content-type|user-agent)$/i.test(k)));
    next.hash = "";
    at = next.toString();
  }
}
const plain = (m: string) => m.replace(/^Not sent: /, "").replace(/ Kanbo will try again\.$/, "").replace("Kanbo only sends to", "Kanbo only calls").replace("Kanbo doesn't send webhooks to its own servers.", "Kanbo doesn't call its own servers.").replace(/^./, (c) => c.toUpperCase());

let rawUnsupported = false;
async function once(t: Omit<SendTarget, "address">, addresses: string[], method: string, headers: Record<string, string>, body: string | undefined, maxBytes: number, timeoutMs: number, deps: SafeNet): Promise<Omit<SafeResponse, "url">> {
  if (deps.net && !rawUnsupported) {
    let last: unknown = null;
    for (const address of addresses.slice(0, 3)) {
      try { return await requestPinned(deps.net, { ...t, address }, method, headers, body, maxBytes, timeoutMs); }
      catch (e) {
        if (isRuntimeUnsupported(e)) { rawUnsupported = true; break; }
        last = e;
        if (!(e instanceof DeliveryError) || e.kind !== "connect") break;       // it may have reached them: never sent again to another address
      }
    }
    if (!rawUnsupported) throw new NetError(last instanceof DeliveryError ? last.message : networkMessage(last, t.host), true);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await deps.fetch(t.url, { method, headers: { "User-Agent": NET_USER_AGENT, ...headers }, body, redirect: "manual", signal: ac.signal });
    const h: Record<string, string> = {};
    res.headers.forEach((v, k) => { h[k.toLowerCase()] = v; });
    const { bytes, truncated } = await readCapped(res.body, maxBytes);
    return { status: res.status, headers: h, text: decodeBytes(bytes, charsetOf(h["content-type"])), truncated };
  } catch (e) {
    if (ac.signal.aborted) throw new NetError("It took too long to answer.", true);
    throw new NetError(networkMessage(e, t.host), true);
  } finally { clearTimeout(timer); }
}
const charsetOf = (type: string | undefined) => /charset="?([^";\s]+)/i.exec(type ?? "")?.[1] ?? "utf-8";

async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!stream) return { bytes: new Uint8Array(0), truncated: false };
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - size;
    if (value.length > room) { parts.push(value.subarray(0, room)); size = max; truncated = true; await reader.cancel().catch(() => {}); break; }
    parts.push(value); size += value.length;
  }
  return { bytes: join(parts, size), truncated };
}
function join(parts: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** One HTTP/1.1 request over TLS to one exact IP address, with SNI and certificate checks for the hostname. No redirects, no keep-alive. */
export async function requestPinned(net: NetApi, t: SendTarget, method: string, headers: Record<string, string>, body: string | undefined, maxBytes: number, timeoutMs: number): Promise<Omit<SafeResponse, "url">> {
  let conn: Conn | null = null;
  let over = false;
  const hangUp = () => { try { conn?.close(); } catch { /* already closed */ } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; hangUp(); reject(new DeliveryError(`No answer from ${t.host} in time.`, "timeout")); }, timeoutMs); });
  const stillOn = () => { if (over) { hangUp(); throw new DeliveryError("Timed out.", "timeout"); } };
  const work = (async () => {
    let tcp: Conn, tls: Conn;
    try { tcp = await net.connect({ hostname: t.address, port: t.port }); }
    catch (e) { if (isRuntimeUnsupported(e)) throw e; throw new DeliveryError(networkMessage(e, t.host), "connect"); }
    conn = tcp; stillOn();
    try { tls = await net.startTls(tcp, { hostname: t.host }); }
    catch (e) { if (isRuntimeUnsupported(e)) throw e; throw new DeliveryError(networkMessage(e, t.host), "tls"); }
    conn = tls; stillOn();
    const enc = new TextEncoder();
    const payload = body === undefined ? new Uint8Array(0) : enc.encode(body);
    const own: Record<string, string> = { "User-Agent": NET_USER_AGENT, Accept: "*/*", ...headers };
    const head = enc.encode([
      `${method} ${t.path || "/"} HTTP/1.1`,
      `Host: ${t.port === 443 ? t.host : `${t.host}:${t.port}`}`,
      ...Object.entries(own).map(([k, v]) => `${k}: ${v}`),
      "Accept-Encoding: identity",
      ...(body !== undefined || (method !== "GET" && method !== "HEAD") ? [`Content-Length: ${payload.length}`] : []),
      "Connection: close", "", "",
    ].join("\r\n"));
    try {
      for (const bytes of [head, payload]) for (let off = 0; off < bytes.length;) {
        const n = await tls.write(bytes.subarray(off));
        if (!n) throw new DeliveryError("The connection closed while sending.", "closed");
        off += n;
      }
      return await readResponse(tls, method, maxBytes);
    } catch (e) { throw e instanceof DeliveryError ? e : new DeliveryError(networkMessage(e, t.host), "network"); }
  })();
  work.catch(() => { /* reported through the race */ });
  try { return await Promise.race([work, timeout]); }
  finally { over = true; clearTimeout(timer); hangUp(); }
}

async function readResponse(conn: Conn, method: string, maxBytes: number): Promise<Omit<SafeResponse, "url">> {
  const chunk = new Uint8Array(16_384);
  let buf: Uint8Array = new Uint8Array(0);
  const more = async (): Promise<boolean> => {
    const n = await conn.read(chunk);
    if (!n) return false;
    buf = join([buf, chunk.slice(0, n)], buf.length + n);
    return true;
  };
  let status = 0;
  let h: Record<string, string> = {};
  for (;;) {
    const end = indexOfBytes(buf, [13, 10, 13, 10]);
    if (end < 0) {
      if (buf.length > HEAD_LIMIT) throw new DeliveryError("The answer's head was too long to read.", "protocol");
      if (!(await more())) throw new DeliveryError("The connection closed without an answer.", "closed");
      continue;
    }
    const lines = new TextDecoder("latin1").decode(buf.subarray(0, end)).split("\r\n");
    const m = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0]);
    if (!m) throw new DeliveryError("It didn't answer with HTTP.", "protocol");
    buf = buf.slice(end + 4);
    status = Number(m[1]);
    if (status >= 100 && status < 200) continue;
    h = {};
    for (const l of lines.slice(1)) { const i = l.indexOf(":"); if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(); h[k] = h[k] ? `${h[k]}, ${l.slice(i + 1).trim()}` : l.slice(i + 1).trim(); } }
    break;
  }
  if (method === "HEAD" || status === 204 || status === 304) return { status, headers: h, text: "", truncated: false };
  let bytes: Uint8Array, truncated = false;
  if (/chunked/i.test(h["transfer-encoding"] ?? "")) {
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      let eol: number;
      while ((eol = indexOfBytes(buf, [13, 10])) < 0) if (buf.length > 1024 || !(await more())) throw new DeliveryError("The connection closed mid-answer.", "closed");
      const n = parseInt(new TextDecoder().decode(buf.subarray(0, eol)).split(";")[0].trim(), 16);
      if (!Number.isFinite(n) || n < 0) throw new DeliveryError("The answer can't be read.", "protocol");
      buf = buf.slice(eol + 2);
      if (n === 0) break;
      const want = Math.min(n, maxBytes - size);
      while (buf.length < want) if (!(await more())) throw new DeliveryError("The connection closed mid-answer.", "closed");
      parts.push(buf.slice(0, want)); size += want;
      if (want < n) { truncated = true; break; }
      while (buf.length < n + 2) if (!(await more())) break;
      buf = buf.slice(n + 2);
      if (size >= maxBytes) { truncated = true; break; }
    }
    bytes = join(parts, size);
  } else {
    const length = /^\d+$/.test(h["content-length"] ?? "") ? Number(h["content-length"]) : null;
    const want = Math.min(length ?? Infinity, maxBytes);
    while (buf.length < want) {
      let ok: boolean;
      // some servers close without saying goodbye: with no length to wait for, what arrived is the answer
      try { ok = await more(); } catch (e) { if (length === null) ok = false; else throw e; }
      if (!ok) { if (length === null) break; throw new DeliveryError("The connection closed mid-answer.", "closed"); }
    }
    truncated = length !== null ? length > maxBytes : buf.length > maxBytes;
    bytes = buf.slice(0, Math.min(buf.length, want));
  }
  const encoding = (h["content-encoding"] ?? "").toLowerCase();
  if (encoding === "gzip" || encoding === "deflate") {
    try {
      const got = await readCapped(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream(encoding)) as ReadableStream<Uint8Array>, maxBytes);
      bytes = got.bytes; truncated ||= got.truncated;
    } catch { if (!truncated) throw new DeliveryError("The answer can't be read.", "protocol"); }
  } else if (encoding && encoding !== "identity") throw new DeliveryError("The answer came packed in a way Kanbo can't read.", "protocol");
  return { status, headers: h, text: decodeBytes(bytes, charsetOf(h["content-type"])), truncated };
}
function indexOfBytes(b: Uint8Array, find: number[]): number {
  outer: for (let i = b.indexOf(find[0]); i >= 0 && i + find.length <= b.length; i = b.indexOf(find[0], i + 1)) {
    for (let j = 1; j < find.length; j++) if (b[i + j] !== find[j]) continue outer;
    return i;
  }
  return -1;
}
