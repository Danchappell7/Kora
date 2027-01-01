/* ============================================================
   KANBO — what stays when somebody deletes their account. The website
   says one of two things, and asks which is so:
   • before database update 0067: comments stay with the name on them;
   • since: what stays says "Former member", and a tick box takes the
     comments and files along.
   Only the answer of the function that does the deleting counts. No
   answer is the first of the two: it promises less.
   (No Supabase client in here: the public pages ask too.)
   ============================================================ */
import { useEffect, useState } from "react";
import { isSupabaseConfigured } from "./backend";

/** The tick box, word for word: the public pages name it. */
export const ALSO_MINE = "Also delete my comments and the files I added";

/** The tick couldn't be honoured, so the account is still there. */
export class ContentKept extends Error {
  constructor() { super("Your comments and files can’t be deleted right now, so nothing has been deleted. Try again in a few minutes, or untick the box to delete your account without them."); }
}
/** What `delete-account` says when that's why. */
export const isContentKept = (error: unknown): boolean => error === "content_unavailable" || error === "content_failed";

/** Whether names go and the box can be ticked. null: nobody could say. Never throws.
 *  NEVER send who's asking: a `delete-account` from before this looks at neither the method nor the address, and would
 *  delete the account of whoever the request is from. */
export async function loadLeaving(deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> {
  const url = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
  const get = deps.fetch ?? ((u: RequestInfo | URL, i?: RequestInit) => fetch(u, i));
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), deps.timeoutMs ?? 5000);
  try {
    const res = await get(`${url}/functions/v1/delete-account?action=about`, { signal: stop.signal, credentials: "omit" });
    if (!res.ok) return null;
    const says = await res.json() as { ok?: unknown; names?: unknown; content?: unknown } | null;
    return says?.ok === true ? says.names === true && says.content === true : null;
  } catch { return null; } finally { clearTimeout(t); }
}

/** What was answered, and when. (The demo has everything.) A page can stay open for days: after this long it's asked again. */
let known: boolean | null = isSupabaseConfigured ? null : true, at = 0, server = isSupabaseConfigured;
const GOOD_FOR_MS = 60_000;
let asking: Promise<void> | null = null;

/** True once what stays loses the name, and the box may be offered. False until that's certain. `now`: asked again when it
 *  changes, as when the panel that deletes is opened. Until there's another answer the last one stands. */
export function useNamesGo(ask = true, now: unknown = null): boolean {
  const [go, setGo] = useState(known === true);
  useEffect(() => {
    setGo(known === true);
    if (!ask || (known !== null && (!server || Date.now() - at < GOOD_FOR_MS))) return;
    let alive = true;
    // (one question at a time, however many are waiting; asked again by the next page that needs it when nobody answered)
    asking ??= loadLeaving().then((v) => { known = v; at = Date.now(); asking = null; });
    void asking.then(() => { if (alive) setGo(known === true); });
    return () => { alive = false; };
  }, [ask, now]);
  return go;
}

/** For tests: as if this had just been answered (null: not asked yet). */
export function resetLeaving(to: boolean | null, when = Date.now()): void { known = to; at = when; asking = null; server = true; }
