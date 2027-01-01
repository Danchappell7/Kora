/* ============================================================
   KANBO CRM — an edge function (`crm`, `campaigns`), from the app's
   side. As with Mail (lib/mail/mailApi.ts), a function that isn't
   deployed fails a signed-in request as cross-origin, so whether it's
   there is asked with a plain GET first.
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { aiRefused, fromPhoneAi } from "../../lib/agreements";
import { isNative } from "../../lib/native";
import { CrmError } from "./backend";
import { timeZone } from "./engine";
import { cantReach, isCrmCode, offline } from "./remoteRows";

export const NEEDS_SETUP = "Email, AI and automations switch on once setup is finished.";
interface Said { ok?: boolean; result?: unknown; error?: string; message?: string; detail?: { attributeId?: Id; recordId?: Id; row?: number; why?: string } }
/** How long "it isn't there" is believed before asking again. */
const ASK_AGAIN_MS = 5 * 60_000;
/** A function that hasn't said it's there by now is taken as not there, and asked again at the next look. */
const PING_MS = 10_000;

export class CrmFunction {
  private url: string;
  /** the one that asks an AI hears when it's the phone app that asks: it wants that person's yes first (lib/agreements) */
  private says: boolean;
  private there: Promise<boolean> | null = null;
  private askedAt = 0;
  private yes = false;       // it has answered, and that stays so until a reload
  /** Has it a key for AI? Taken as yes unless it says no: one from before it could say just doesn't mention it. */
  ai = true;

  /** `changed`: a key was added since it was last asked · `name`: which function · `notThere`: what to say while it isn't deployed */
  constructor(private client: SupabaseClient, private changed: () => void = () => {}, name = "crm", private notThere = NEEDS_SETUP) {
    this.says = name === "crm";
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

  /** Asked as whoever's signed in. */
  private async send(workspaceId: Id | null, action: string, args: object): Promise<Response> {
    if (!(await this.ready())) throw typeof navigator !== "undefined" && navigator.onLine === false ? cantReach() : new CrmError("NOT_READY", this.notThere);
    const { data } = await this.client.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.");
    const phone = this.says && isNative() ? await fromPhoneAi() : {};
    try {
      return await fetch(this.url, {
        method: "POST",
        headers: { apikey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || "", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...args, action, workspaceId, timeZone: timeZone(), ...phone }),       // "today" is the day it is here
      });
    } catch { throw cantReach(); }
  }
  /** Why it said no, in words that can be shown. */
  private no(res: Response, out: Said): CrmError {
    if (res.status === 404 && !out.message) return new CrmError("NOT_READY", this.notThere);
    if (out.detail?.why === "ai_consent") aiRefused();
    const message = out.message || (res.status === 429 ? "That's a lot at once. Wait a minute, then try again." : "That didn't work. Try again in a moment.");
    const code = isCrmCode(out.error) || out.error === "NOT_READY" ? out.error : out.error === "LIMIT" || res.status === 429 ? "CRM_LIMIT" : res.status === 401 ? "CRM_FORBIDDEN" : "UNKNOWN";
    return new CrmError(code, message, out.detail);
  }

  async call<T>(workspaceId: Id | null, action: string, args: object = {}): Promise<T> {
    const res = await this.send(workspaceId, action, args);
    let whole = true;
    const out = await res.json().catch(() => { whole = false; return {}; }) as Said;
    // (half a yes isn't one: 50,000 people may have been sent something, or nobody)
    if (res.ok && !whole) throw new CrmError("UNKNOWN", "Only part of an answer came back, so we can’t say whether that worked. Look before you try again.");
    if (res.ok && !out.error) return ("result" in out ? out.result : out) as T;
    throw this.no(res, out);
  }
  /** What answers with a file: the file, all of it. `half`: what's said when it breaks off on the way. */
  async file(workspaceId: Id | null, action: string, args: object, half: string): Promise<Blob> {
    const res = await this.send(workspaceId, action, args);
    if (!res.ok) throw this.no(res, await res.json().catch(() => ({})) as Said);
    try { return await res.blob(); } catch { throw offline() ? cantReach() : new CrmError("UNKNOWN", half); }
  }
}
