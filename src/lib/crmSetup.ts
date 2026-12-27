/* ============================================================
   KANBO — what's still to do before the CRM works by itself, for
   Kanbo's own admin, who sets it up: which of DEPLOYMENT.md's steps
   hasn't been done, or didn't take. The CRM says so at the top of its
   pages, and /admin in its System status. Nobody else is told.
   ============================================================ */
import { supabase } from "./supabase";

/** The database update isn't in; the `crm` function doesn't answer; there's no every-minute job; or the function turns it away. */
export type CrmLeft = "database" | "function" | "job" | "secret";

const GUIDE = "https://github.com/Danchappell7/Kora/blob/main/DEPLOYMENT.md", STEP_24 = `${GUIDE}#step-24-kanbo-crm-database-update-0062`;
/** In words that are true whatever the cause, with the step that puts it right: "…" + the step, a link + `again`. */
export const CRM_LEFT: Record<CrmLeft, { says: string; step: string; href: string; again?: boolean }> = {
  database: { says: "The CRM's database update hasn't been run.", step: "Step 24.2", href: STEP_24 },
  function: { says: "Email, AI and automations are off: the crm function isn't answering.", step: "Step 24.1", href: STEP_24 },
  job: { says: "The CRM only sends and syncs while someone has it open: its every-minute job isn't there.", step: "Step 24.2", href: STEP_24, again: true },
  secret: { says: "The CRM only sends and syncs while someone has it open: its every-minute job is turned away, because the two cron secrets differ.", step: "Step 5c", href: `${GUIDE}#step-5-schedule-the-daily-reminder-email`, again: true },
};

const PING_MS = 10_000;
/** A plain GET: a function that isn't deployed fails a signed-in request as cross-origin (crm/data/remoteFunction.ts). */
async function answers(): Promise<boolean> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(), PING_MS);
  try { return (await fetch(`${(import.meta.env.VITE_SUPABASE_URL as string | undefined) || ""}/functions/v1/crm?action=ping`, { signal: late.signal })).ok; }
  catch { return false; } finally { clearTimeout(timer); }
}

/** What's left, the first of them in the order they're done. Null: nothing, or it can't be told just now (never a false alarm). */
export async function crmLeft(): Promise<CrmLeft | null> {
  if (!supabase) return null;
  try {
    const { status } = await supabase.from("crm_settings").select("workspace_id").limit(1);
    if (status !== 200) return status === 404 ? "database" : null;
    if (!(await answers())) return navigator.onLine === false ? null : "function";
    const { data, error } = await supabase.functions.invoke("crm", { body: { action: "clock" } });
    const said = (data as { result?: unknown } | null)?.result;
    return !error && (said === "job" || said === "secret") ? said : null;
  } catch { return null; }
}
