/* Is the CRM switched on in this Kanbo (has its database update been run)? Kanbo shows its way in only while it is, so
   nobody meets a page saying it isn't there; Kanbo's own admin always sees it. The last answer is remembered (crmLocal.ts)
   for the first paint, and asked again behind it every time: it can be switched off (DEPLOYMENT.md, Step 24). */
import { crmHeard, noteCrm } from "./crmLocal";

let last: Promise<boolean> | null = null;
/** The answer just given (asked now, if nobody has): for what Kanbo reads of the CRM straight after (crmInKanbo.ts). */
export const crmThere = (): Promise<boolean> => last ?? crmReady();
export function crmReady(): Promise<boolean> {
  const asked = last = ask();
  asked.catch(() => { if (last === asked) last = null; });
  return asked;
}
async function ask(): Promise<boolean> {
  const { supabase } = await import("./supabase");
  if (!supabase) return true; // the demo has it
  // one id at most comes back, under this person's own access. (Not `head: true`: a missing table then answers "not found"
  // with nothing said, which supabase-js takes for a yes.)
  const { error, status } = await supabase.from("crm_settings").select("workspace_id").limit(1);
  if (!error && status === 200) { noteCrm("on"); return true; }
  if (status !== 404) return crmHeard() === "on"; // offline, or a bad moment: as it was, and asked again next time
  if (crmHeard()) noteCrm("off");
  return false;
}

/** A repeating task ticked off in Kanbo makes its next one here, in the app: this keeps the new one about the same
 *  people, companies and deals. `created` is the new task's id once it's saved. Nothing to say if it can't be done:
 *  the task itself is fine. */
export async function carryCrmLinks(workspaceId: string, from: string, created: Promise<string | null>): Promise<void> {
  try {
    const to = await created;
    const { supabase } = await import("./supabase");
    if (to && supabase) await supabase.rpc("crm_carry_links", { p_ws: workspaceId, p_from: from, p_to: to });
  } catch { /* fine */ }
}
