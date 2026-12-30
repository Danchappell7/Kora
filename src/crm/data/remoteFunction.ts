/* ============================================================
   KANBO CRM — an edge function (`crm`, `campaigns`), from the app's
   side. As with Mail (lib/mail/mailApi.ts), a function that isn't
   deployed fails a signed-in request as cross-origin, so whether it's
   there is asked with a plain GET first.
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { CrmError } from "./backend";
import { timeZone } from "./engine";
import { cantReach, isCrmCode } from "./remoteRows";

export const NEEDS_SETUP = "Email, AI and automations switch on once setup is finished.";
/** How long "it isn't there" is believed before asking again. */
const ASK_AGAIN_MS = 5 * 60_000;
/** A function that hasn't said it's there by now is taken as not there, and asked again at the next look. */
const PING_MS = 10_000;

export class CrmFunction {
  private url: string;
  private there: Promise<boolean> | null = null;
  private askedAt = 0;
  private yes = false;       // it has answered, and that stays so until a reload
  /** Has it a key for AI? Taken as yes unless it says no: one from before it could say just doesn't mention it. */
  ai = true;

  /** `changed`: a key was added since it was last asked · `name`: which function · `notThere`: what to say while it isn't deployed */
  constructor(private client: SupabaseClient, private changed: () => void = () => {}, name = "crm", private notThere = NEEDS_SETUP) {
    this.url = `${(import.meta.env.VITE_SUPABASE_URL as string | undefined) || ""}/functions/v1/${name}`;
  }

  /** Is the function deployed? */
  ready(): Promise<boolean> {
    if (this.there && Date.now() - this.askedAt < ASK_AGAIN_MS) return this.there;
    const asked = this.ask();
    return this.there = this.yes ? Promise.resolve(true) : asked;
  }
  private ask(): Promise<boolean> {
    this.askedAt = Date.now();
    const late = new AbortController(), timer = setTimeout(() => late.abort(), PING_MS);
    return fetch(`${this.url}?action=ping`, { signal: late.signal }).then(
      async (r) => {
        if (!r.ok) { if (r.status !== 404 && !this.yes) this.there = null; return this.yes; }
        const said = await r.json().catch(() => null) as { ai?: unknown } | null, had = this.yes ? this.ai : null;
        this.yes = true; this.ai = said?.ai !== false;
        if (this.ai) this.askedAt = Infinity;       // (without a key it's asked again: one may be added)
        if (had === false && this.ai) this.changed();
        return true;
      },
      () => { if (!this.yes) this.there = null; return this.yes; },
    ).finally(() => clearTimeout(timer));
  }

  async call<T>(workspaceId: Id | null, action: string, args: object = {}): Promise<T> {
    if (!(await this.ready())) throw typeof navigator !== "undefined" && navigator.onLine === false ? cantReach() : new CrmError("NOT_READY", this.notThere);
    const { data } = await this.client.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.");
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: { apikey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || "", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...args, action, workspaceId, timeZone: timeZone() }),       // "today" is the day it is here
      });
    } catch { throw cantReach(); }
    let whole = true;
    const out = await res.json().catch(() => { whole = false; return {}; }) as { ok?: boolean; result?: unknown; error?: string; message?: string; detail?: { attributeId?: Id; recordId?: Id; row?: number } };
    // (half a yes isn't one: 50,000 people may have been sent something, or nobody)
    if (res.ok && !whole) throw new CrmError("UNKNOWN", "Only part of an answer came back, so we can’t say whether that worked. Look before you try again.");
    if (res.ok && !out.error) return ("result" in out ? out.result : out) as T;
    if (res.status === 404 && !out.message) throw new CrmError("NOT_READY", this.notThere);
    const message = out.message || (res.status === 429 ? "That's a lot at once. Wait a minute, then try again." : "That didn't work. Try again in a moment.");
    const code = isCrmCode(out.error) || out.error === "NOT_READY" ? out.error : out.error === "LIMIT" || res.status === 429 ? "CRM_LIMIT" : res.status === 401 ? "CRM_FORBIDDEN" : "UNKNOWN";
    throw new CrmError(code, message, out.detail);
  }
}
