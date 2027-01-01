/* ============================================================
   KANBO — the secret in an invitation's link (?claim=…, 0066). Whoever
   opens the link can join with the account they're in, whatever its
   address. It's kept in this tab only, for an hour, through signing in
   (Google and Apple leave the page), and goes as they sign out.
   InviteQuestion asks with it.
   ============================================================ */
import { dropKept } from "../lib/whileAway";
import { withoutParams } from "./authLinks";

export const CLAIM_KEY = "kanbo-claim";
export const CLAIM_KEEP_MS = 60 * 60_000;
type Kept = { t: string; at: number };
/** where storage is blocked: for as long as the page stays */
let held: Kept | null = null;

/** Out of the address and kept. True when this page was opened with one. */
export function takeClaim(now = Date.now()): boolean {
  let t: string | null;
  try {
    t = new URL(window.location.href).searchParams.get("claim");
    if (t === null) return false;
    window.history.replaceState(window.history.state, "", withoutParams(window.location.href, ["claim"]));
  } catch { return false; }
  if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return false;
  held = { t, at: now };
  try { sessionStorage.setItem(CLAIM_KEY, JSON.stringify(held)); } catch { /* blocked */ }
  return true;
}

/** The one that waits for its question, if there is one. */
export function pendingClaim(now = Date.now()): string | null {
  let k = held;
  try { k ??= JSON.parse(sessionStorage.getItem(CLAIM_KEY) ?? "null") as Kept | null; } catch { /* blocked, or not ours */ }
  return k && typeof k.t === "string" && typeof k.at === "number" && now - k.at < CLAIM_KEEP_MS && k.at <= now + 60_000 ? k.t : null;
}

export function forgetClaim(): void {
  held = null;
  try { sessionStorage.removeItem(CLAIM_KEY); } catch { /* blocked */ }
  dropKept(CLAIM_KEY);
}
