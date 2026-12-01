// ============================================================
// KANBO — Resend's webhook signatures (Svix). Pure: WebCrypto only.
//
// Signed content `${svix-id}.${svix-timestamp}.${rawBody}`, HMAC-SHA256 with the
// secret after "whsec_" (base64), base64. svix-signature is a space-separated
// list of "v1,<sig>": any one may match (key rotation). Compared in constant
// time; the timestamp must be within 5 minutes either way. The raw body only:
// never re-serialised JSON.
// ============================================================
import { constantTimeEqual } from "../slackAppVerify.ts";

export const SVIX_TOLERANCE_SEC = 5 * 60;
export type SvixResult = { ok: true } | { ok: false; reason: "no_secret" | "missing" | "stale" | "bad_signature" };

const enc = new TextEncoder();

function fromBase64(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
function toBase64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/** The v1 signature Svix would send for this message (base64). */
export async function svixSignature(secret: string, id: string, timestamp: string, rawBody: string): Promise<string | null> {
  const key = fromBase64(String(secret ?? "").replace(/^whsec_/, ""));
  if (!key || !key.length) return null;
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${id}.${timestamp}.${rawBody}`))));
}

type HeaderSource = Headers | Record<string, string | null | undefined>;
function header(h: HeaderSource, name: string): string {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name) ?? "";
  const rec = h as Record<string, string | null | undefined>;
  const k = Object.keys(rec).find((x) => x.toLowerCase() === name);
  return k ? String(rec[k] ?? "") : "";
}

export async function verifySvix(rawBody: string, headers: HeaderSource, secret: string, nowMs: number): Promise<SvixResult> {
  if (!secret || !String(secret).trim()) return { ok: false, reason: "no_secret" };
  const id = header(headers, "svix-id") || header(headers, "webhook-id");
  const ts = header(headers, "svix-timestamp") || header(headers, "webhook-timestamp");
  const sigs = header(headers, "svix-signature") || header(headers, "webhook-signature");
  if (!id || !ts || !sigs) return { ok: false, reason: "missing" };
  if (!/^\d{1,12}$/.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > SVIX_TOLERANCE_SEC) return { ok: false, reason: "stale" };
  const want = await svixSignature(secret, id, ts, rawBody);
  if (!want) return { ok: false, reason: "no_secret" };
  let match = false;
  for (const part of sigs.split(" ")) {
    const [v, sig] = part.split(",", 2);
    if (v === "v1" && sig && constantTimeEqual(sig, want)) match = true;   // (every one is compared: no early exit)
  }
  return match ? { ok: true } : { ok: false, reason: "bad_signature" };
}
