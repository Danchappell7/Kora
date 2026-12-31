// ============================================================
// KANBO: the secret in an invitation's link (0066 invite_claims). Whoever opens
// the link while signed in can join with that account, whatever its address.
// The link has the token; the database only ever gets its digest.
// Pure module (WebCrypto only): inviteClaim.test.ts.
// ============================================================
import { b64urlEncode } from "./webpush.ts";

/** 32 random bytes as 43 characters, and their SHA-256 in hex (what claim_invite works out for itself). */
export async function newClaim(): Promise<{ token: string; hash: string }> {
  const token = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return { token, hash: Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") };
}

/** The same link with the token on it. Without one, exactly the link it was. */
export const withClaim = (link: string, token: string | null): string =>
  token ? `${link}${link.includes("?") ? "&" : "/?"}claim=${token}` : link;
