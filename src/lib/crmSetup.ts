/* ============================================================
   KANBO — what's still to do before the CRM works by itself, for
   Kanbo's own admin, who sets it up: which of DEPLOYMENT.md's steps
   hasn't been done, or didn't take. The CRM says so at the top of its
   pages, and /admin in its System status. Nobody else is told.
   Campaigns (0063) is only mentioned once a workspace has it on:
   until then nobody is waiting for it, and /admin › Campaigns says
   how far it is to whoever opens that.
   ============================================================ */
import type { AdminState } from "../../supabase/functions/_shared/campaigns/types";
import { supabase } from "./supabase";

/** The database update isn't in; the `crm` function doesn't answer; there's no every-minute job; or the function turns it away.
 *  Then Campaigns, for a workspace that has it: its function doesn't answer; its own every-minute job doesn't run. */
export type CrmLeft = "database" | "function" | "job" | "secret" | "campaigns" | "campaigns-job";

const GUIDE = "https://github.com/Danchappell7/Kora/blob/main/DEPLOYMENT.md", STEP_24 = `${GUIDE}#step-24-kanbo-crm-database-update-0062`;
/** (the heading in DEPLOYMENT.md has to read "### Step 25: Campaigns (database update 0063)") */
const STEP_25 = `${GUIDE}#step-25-campaigns-database-update-0063`;
/** In words that are true whatever the cause, with the step that puts it right: "…" + the step, a link + `again`. */
export const CRM_LEFT: Record<CrmLeft, { says: string; step: string; href: string; again?: boolean }> = {
  database: { says: "The CRM's database update hasn't been run.", step: "Step 24.2", href: STEP_24 },
  function: { says: "Email, AI and automations are off: the crm function isn't answering.", step: "Step 24.1", href: STEP_24 },
  job: { says: "The CRM only sends and syncs while someone has it open: its every-minute job isn't there.", step: "Step 24.2", href: STEP_24, again: true },
  secret: { says: "The CRM only sends and syncs while someone has it open: its every-minute job is turned away, because the two cron secrets differ.", step: "Step 5c", href: `${GUIDE}#step-5-schedule-the-daily-reminder-email`, again: true },
  campaigns: { says: "A workspace has Campaigns and can't send: the campaigns function isn't answering.", step: "Step 25", href: STEP_25 },
  "campaigns-job": { says: "A workspace has Campaigns, and what it sends only goes out while someone has it open: its every-minute job isn't running.", step: "Step 25", href: STEP_25, again: true },
};

const PING_MS = 10_000;
/** A plain GET: a function that isn't deployed fails a signed-in request as cross-origin (crm/data/remoteFunction.ts). */
async function answers(name: "crm" | "campaigns"): Promise<boolean> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(), PING_MS);
  try { return (await fetch(`${(import.meta.env.VITE_SUPABASE_URL as string | undefined) || ""}/functions/v1/${name}?action=ping`, { signal: late.signal })).ok; }
  catch { return false; } finally { clearTimeout(timer); }
}

/** It runs every minute. A quarter of an hour, because it's measured by this computer's clock. */
const JOB_LATE_MS = 15 * 60_000, LOOK_AGAIN_MS = 10 * 60_000;
let noCampaigns = 0;        // when its database wasn't in yet: System status asks every minute, and that isn't worth a 404 each time
/** What's left for Campaigns. Nothing at all while no workspace has it, its database isn't in, or it isn't Kanbo's admin who asks. */
async function campaignsLeft(): Promise<CrmLeft | null> {
  if (noCampaigns && Date.now() - noCampaigns < LOOK_AGAIN_MS) return null;
  const { data, error, status } = await supabase!.rpc("mkt_admin_state"), s = data as AdminState | null;
  noCampaigns = status === 404 ? Date.now() : 0;
  if (error || !s?.workspaces?.some((w) => w.enabled)) return null;
  if (!(await answers("campaigns"))) return navigator.onLine === false ? null : "campaigns";
  return !s.tickedAt || Date.now() - Date.parse(s.tickedAt) > JOB_LATE_MS ? "campaigns-job" : null;
}

/** What's left, the first of them in the order they're done. Null: nothing, or it can't be told just now (never a false alarm). */
export async function crmLeft(): Promise<CrmLeft | null> {
  if (!supabase) return null;
  try {
    const { status } = await supabase.from("crm_settings").select("workspace_id").limit(1);
    if (status !== 200) return status === 404 ? "database" : null;
    if (!(await answers("crm"))) return navigator.onLine === false ? null : "function";
    const { data, error } = await supabase.functions.invoke("crm", { body: { action: "clock" } });
    const said = (data as { result?: unknown } | null)?.result;
    return !error && (said === "job" || said === "secret") ? said : await campaignsLeft();
  } catch { return null; }
}
