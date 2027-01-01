// ============================================================
// KANBO: what's left to do once somebody has deleted their account (0067).
//
// The database takes their name off what stays and queues the files nobody
// can reach any more. That leaves three things for the server: give Google's
// permission back, take the queued files out of storage, and finish the CRM's
// emails where there are many. delete-account does them when it has answered,
// and daily-reminders does what's left every morning. None of it can change
// what became of the deletion, and nothing here logs a token, a name, an
// address or a file.
//
// Pure module (no Deno globals, `fetch` handed in): leaving.functions.test.ts.
// ============================================================

/** The slice of a supabase-js service-role client used here. */
export interface LeavingDb {
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: { message?: string } | null }> } };
}
const word = (e: unknown) => (e as { code?: string } | null)?.code || (e as Error | null)?.name || "error";

/** Is 0067 in, so that names go and the tick can be honoured? No answer is no. */
export async function leavingReady(db: Pick<LeavingDb, "from">): Promise<boolean> {
  try { return !(await db.from("account_leaving").select("user_id").limit(1)).error; } catch { return false; }
}

// ---------- Google ----------
/** One Google account they connected, and what ends Kanbo's permission there: any one of its tokens. */
export interface GoogleGrant { address: string; tokens: string[] }
const GOOGLE_TABLES = ["mail_accounts", "calendar_connections"] as const;
const REVOKE = "https://oauth2.googleapis.com/revoke";

/** Read before the account goes: the tokens go with it. Never throws. */
export async function googleGrants(db: Pick<LeavingDb, "from">, userId: string): Promise<GoogleGrant[]> {
  const all = new Map<string, GoogleGrant>();
  for (const table of GOOGLE_TABLES) {
    try {
      const { data } = await db.from(table).select("account_email,access_token,refresh_token").eq("user_id", userId).eq("provider", "google");
      for (const r of (data ?? []) as { account_email: string | null; access_token: string | null; refresh_token: string | null }[]) {
        const address = (r.account_email ?? "").trim().toLowerCase(), key = address || `?${all.size}`, g = all.get(key) ?? { address, tokens: [] };
        // (the one that lasts first; the other only counts while it's fresh)
        g.tokens = [...new Set([...(r.refresh_token ? [r.refresh_token] : []), ...g.tokens, ...(r.access_token ? [r.access_token] : [])])];
        all.set(key, g);
      }
    } catch (e) { console.warn(`[leaving] ${table}: ${word(e)}`); }
  }
  return [...all.values()];
}

/** Does somebody else's Kanbo still use this Google account? Google ends it for everybody at once. */
async function stillUsed(db: Pick<LeavingDb, "from">, address: string): Promise<boolean> {
  if (!address) return false;
  for (const table of GOOGLE_TABLES) {
    const { data, error } = await db.from(table).select("account_email").eq("provider", "google").ilike("account_email", address.replace(/[\\%_]/g, "\\$&")).limit(1);
    if (error && !/^(42P01|PGRST205)$/.test(error.code ?? "")) throw error;
    if (data?.length) return true;
  }
  return false;
}

/** After the account has gone: one call for each Google account, or a second when the first token wasn't good any more. Never throws. */
export async function giveBackGoogle(db: Pick<LeavingDb, "from">, grants: GoogleGrant[], f: typeof fetch = fetch): Promise<void> {
  await Promise.all(grants.map(async (g) => {
    try {
      if (await stillUsed(db, g.address)) return;
      for (const token of g.tokens) {
        const res = await f(REVOKE, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(4000), headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString() });
        if (res.ok) return;
        if (res.status !== 400) { console.warn(`[leaving] Google: HTTP ${res.status}`); return; }
      }
    } catch (e) { console.warn(`[leaving] Google: ${word(e)}`); }
  }));
}

// ---------- stored files, and names in the CRM's emails ----------
/** Takes queued files out of storage, up to `most` of them, for as long as `until` hasn't come. Without 0067 nothing. Never throws. */
export async function emptyStorage(db: LeavingDb, until: number, most = 500): Promise<{ removed: number; failed: number }> {
  const out = { removed: 0, failed: 0 };
  let given = 0;
  try {
    for (let asked = 0; asked < most && Date.now() < until; asked += 100) {
      const { data, error } = await db.rpc("storage_cleanup_next", { p_limit: Math.min(100, most - asked) });
      if (error) { if (!/^(42883|PGRST202)$/.test(error.code ?? "")) console.warn(`[leaving] files: ${word(error)}`); break; }
      const rows = (data ?? []) as { bucket: string; path: string }[];
      if (!rows.length) break;
      for (const bucket of new Set(rows.map((r) => r.bucket))) {
        const paths = rows.filter((r) => r.bucket === bucket).map((r) => r.path);
        const remove = (some: string[]) => Promise.resolve(db.storage.from(bucket).remove(some)).then((r) => (r.error ? "storage said no" : null), word);
        const done = async (some: string[], failed: string | null) => {
          const { data: n } = await db.rpc("storage_cleanup_done", { p_bucket: bucket, p_paths: some, p_error: failed });
          if (typeof n === "number") given = n;
          out[failed ? "failed" : "removed"] += some.length;
        };
        const failed = await remove(paths);
        if (!failed || paths.length === 1) { await done(paths, failed); continue; }
        // (one that storage won't take mustn't keep the others here: each by itself)
        const gone: string[] = [];
        for (const path of paths) {
          const why = Date.now() < until ? await remove([path]) : "no time left";
          if (why) await done([path], why); else gone.push(path);
        }
        if (gone.length) await done(gone, null);
      }
    }
  } catch (e) { console.warn(`[leaving] files: ${word(e)}`); }
  if (out.failed) console.warn(`[leaving] ${out.failed} stored files couldn't be removed. They're tried again tomorrow.`);
  if (given) console.error(`[leaving] ${given} stored files couldn't be removed in ten tries and won't be tried again: see last_error in public.storage_cleanup.`);
  return out;
}

/** The CRM's emails and meetings, a part at a time. Never throws. */
export async function finishNames(db: Pick<LeavingDb, "rpc">, until: number): Promise<void> {
  try {
    while (Date.now() < until) {
      const { data, error } = await db.rpc("leaving_names_next", {});
      if (error) { if (!/^(42883|PGRST202)$/.test(error.code ?? "")) console.warn(`[leaving] names: ${word(error)}`); return; }
      if (data !== true) return;
    }
  } catch (e) { console.warn(`[leaving] names: ${word(e)}`); }
}

/** Reports that were dealt with a year ago. Never throws. */
export async function oldReports(db: Pick<LeavingDb, "rpc">): Promise<void> {
  try {
    const { error } = await db.rpc("leaving_reports", {});
    if (error && !/^(42883|PGRST202)$/.test(error.code ?? "")) console.warn(`[leaving] reports: ${word(error)}`);
  } catch (e) { console.warn(`[leaving] reports: ${word(e)}`); }
}

/** What's left over, for at most this long. Never throws. */
export async function tidyAfterLeaving(db: LeavingDb, ms = 20_000, most = 500): Promise<void> {
  const until = Date.now() + ms;
  await finishNames(db, until - ms / 2);
  await emptyStorage(db, until, most);
}
