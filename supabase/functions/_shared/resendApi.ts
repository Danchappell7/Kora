// ============================================================
// KANBO — the few Resend calls email in Kanbo makes, with the reply team's key.
// fetch and the key are injected; nothing here throws. Pure.
// ============================================================
export const RESEND_API = "https://api.resend.com";

export type ResendResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ResendApi {
  getReceived(id: string): Promise<ResendResult<Record<string, unknown>>>;
  listReceivedAttachments(id: string): Promise<ResendResult<Record<string, unknown>>>;
  send(payload: Record<string, unknown>, idempotencyKey?: string): Promise<ResendResult<{ id?: string }>>;
  download(url: string, maxBytes: number): Promise<ResendResult<Uint8Array>>;
}

export function resendApi(key: string, f: Fetch = fetch, timeoutMs = 10_000): ResendApi {
  async function call<T>(path: string, init: RequestInit = {}): Promise<ResendResult<T>> {
    if (!key) return { ok: false, status: 0, error: "no key" };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await f(`${RESEND_API}${path}`, {
        ...init, signal: ac.signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers as Record<string, string> ?? {}) },
      });
      const txt = await r.text().catch(() => "");
      if (!r.ok) return { ok: false, status: r.status, error: txt.slice(0, 300) };
      try { return { ok: true, status: r.status, data: (txt ? JSON.parse(txt) : {}) as T }; } catch { return { ok: false, status: r.status, error: "bad json" }; }
    } catch (e) {
      return { ok: false, status: 0, error: String((e as Error)?.message ?? e).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }
  const id = (s: string) => encodeURIComponent(String(s ?? ""));
  return {
    getReceived: (rid) => call(`/emails/receiving/${id(rid)}?html_format=cid`),
    listReceivedAttachments: (rid) => call(`/emails/receiving/${id(rid)}/attachments`),
    send: (payload, idem) => call(`/emails`, { method: "POST", body: JSON.stringify(payload), headers: idem ? { "Idempotency-Key": idem } : {} }),
    async download(url, maxBytes) {
      if (!/^https:\/\//i.test(String(url ?? ""))) return { ok: false, status: 0, error: "bad url" };
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs * 3);
      try {
        const r = await f(url, { signal: ac.signal });
        if (!r.ok || !r.body) return { ok: false, status: r.status, error: "download failed" };
        const len = Number(r.headers.get("content-length") ?? "0");
        if (len > maxBytes) { ac.abort(); return { ok: false, status: r.status, error: "too_big" }; }
        const reader = r.body.getReader();
        const parts: Uint8Array[] = [];
        let n = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          n += value.length;
          if (n > maxBytes) { ac.abort(); return { ok: false, status: r.status, error: "too_big" }; }
          parts.push(value);
        }
        const out = new Uint8Array(n);
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return { ok: true, status: r.status, data: out };
      } catch (e) {
        return { ok: false, status: 0, error: String((e as Error)?.message ?? e).slice(0, 300) };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
