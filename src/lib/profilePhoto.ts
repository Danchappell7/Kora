/* ============================================================
   KANBO — the app's side of the `profile-photo` function: which ways to
   get your photo are on offer, and copying it from Google or LinkedIn.
   A Kanbo without the function says nothing is on offer (upload still
   works: that's the app's own storage).
   ============================================================ */
import { isNative } from "./native";
import { supabase } from "./supabase";

const FN = (import.meta.env.VITE_SUPABASE_URL || "") + "/functions/v1/profile-photo";

async function call(qs: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!supabase) throw new Error("Sign in to Kanbo to add your photo.");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Not signed in.");
  const headers: Record<string, string> = { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || "", Authorization: `Bearer ${token}` };
  const res = await fetch(`${FN}${qs}`, body ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers });
  const out = await res.json().catch(() => ({})) as { error?: string };
  if (!res.ok) throw new Error(out.error || "That didn't work. Try another way.");
  return out as Record<string, unknown>;
}

/** Only an https address in Kanbo's own storage counts as a photo we set. */
const ownPhoto = (v: unknown): string => {
  const s = typeof v === "string" ? v : "";
  return /^https:\/\/[^/]+\/storage\/v1\/object\/public\/avatars\//.test(s) ? s : "";
};

/** Is Mail-style "not installed" just a 404 from the platform? Then nothing's on offer. */
let installed: Promise<boolean> | null = null;
function fnInstalled(): Promise<boolean> {
  return installed ??= fetch(`${FN}?action=ping`).then((r) => r.status !== 404, () => true);
}

export const photoApi = {
  async options(): Promise<{ google: boolean; linkedin: boolean }> {
    if (!supabase || !(await fnInstalled())) return { google: false, linkedin: false };
    try {
      const b = await call("?action=options");
      return { google: b.google === true, linkedin: b.linkedin === true };
    } catch { return { google: false, linkedin: false }; }
  },
  /** copy the Google sign-in's photo; returns your new photo's address */
  async useGoogle(): Promise<string> {
    const url = ownPhoto((await call("", { action: "google" })).avatarUrl);
    if (!url) throw new Error("Couldn't bring your Google photo across. Upload one instead.");
    return url;
  },
  /** LinkedIn's sign-in page (it comes back to Kanbo as ?photo=finish…) */
  async linkedinUrl(): Promise<string> {
    const u = (await call(isNative() ? "?action=linkedin&from=phone" : "?action=linkedin")).url;
    if (typeof u !== "string" || !u.startsWith("https://www.linkedin.com/oauth/")) throw new Error("Couldn't start LinkedIn. Upload a photo instead.");
    return u;
  },
  async finishLinkedin(state: string, code: string): Promise<string> {
    const url = ownPhoto((await call("", { action: "finish", state, code })).avatarUrl);
    if (!url) throw new Error("Couldn't bring your LinkedIn photo across. Upload one instead.");
    return url;
  },
};

/** "Later": not asked again for a day (a brand-new account isn't offered Later). */
const LATER_KEY = "kanbo-photo-later";
export function photoSnoozed(userId: string, now = Date.now()): boolean {
  try { const t = Number(localStorage.getItem(`${LATER_KEY}:${userId}`) || 0); return now - t < 86_400_000; } catch { return false; }
}
export function snoozePhoto(userId: string, now = Date.now()): void {
  try { localStorage.setItem(`${LATER_KEY}:${userId}`, String(now)); } catch { /* private mode */ }
}
/** made in the last two days */
export const isNewAccount = (createdAt: string | undefined, now = Date.now()): boolean => {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(t) && now - t < 2 * 86_400_000;
};
