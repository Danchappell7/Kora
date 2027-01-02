/* ============================================================
   KANBO — a yes or no that only Kanbo's server knows, for pages
   anybody can open. So it's asked without saying who is asking, and
   without a Supabase client. Asked once for everybody who needs it,
   kept for a minute, and no until there's a certain yes.
   ============================================================ */
import { useEffect, useState } from "react";
import { isSupabaseConfigured } from "./backend";

/** What a function says of itself (`<function>?action=about`). null: nobody could say. Never throws. */
export async function askAbout(fn: string, yes: (says: Record<string, unknown>) => boolean, deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> {
  const url = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
  const get = deps.fetch ?? ((u: RequestInfo | URL, i?: RequestInit) => fetch(u, i));
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), deps.timeoutMs ?? 5000);
  try {
    const res = await get(`${url}/functions/v1/${fn}?action=about`, { signal: stop.signal, credentials: "omit" });
    if (!res.ok) return null;
    const says = await res.json() as Record<string, unknown> | null;
    return says?.ok === true ? yes(says) : null;
  } catch { return null; } finally { clearTimeout(t); }
}

const GOOD_FOR_MS = 60_000;
export function openQuestion(load: () => Promise<boolean | null>) {
  /** What was answered, and when. (The demo has everything.) A page can stay open for days: after a minute it's asked again. */
  let known: boolean | null = isSupabaseConfigured ? null : true, at = 0, server = isSupabaseConfigured, asking: Promise<void> | null = null;
  /** True once it's certain. `now`: asked again when it changes, as when the panel that needs it is opened. Until there's another answer the last one stands. */
  function useAnswer(ask = true, now: unknown = null): boolean {
    const [go, setGo] = useState(known === true);
    useEffect(() => {
      setGo(known === true);
      if (!ask || (known !== null && (!server || Date.now() - at < GOOD_FOR_MS))) return;
      let alive = true;
      // (one question at a time, however many are waiting; asked again by the next page that needs it when nobody answered)
      asking ??= load().then((v) => { known = v; at = Date.now(); asking = null; });
      void asking.then(() => { if (alive) setGo(known === true); });
      return () => { alive = false; };
    }, [ask, now]);
    return go;
  }
  /** For tests: as if this had just been answered (null: not asked yet). */
  const reset = (to: boolean | null, when = Date.now()): void => { known = to; at = when; asking = null; server = true; };
  return { useAnswer, reset };
}
