/* ============================================================
   KANBO CRM — Campaigns: what every page of it needs first (brands,
   domains, fields, audiences, what this person may do), read once and
   shared. "Not here yet" and "not open to you" are answers, not errors:
   the page has something to say about each.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import type { CampaignRow, CampaignSetup } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError, type CrmBackend } from "../../data/backend";
import { useSide } from "../../data/store";
import { everyCampaign } from "./campaignModel";

export const SETUP_KEY = "mkt-setup";
export type NoSetup = "NOT_READY" | "CRM_FORBIDDEN";
type Read = { setup: CampaignSetup; at: number } | { no: NoSetup };

export function useSetup() {
  const s = useSide<Read>(SETUP_KEY, (b) => b.mktSetup().then(
    (setup): Read => ({ setup, at: Date.now() }),
    (e): Read => { const code = e instanceof CrmError ? e.code : null; if (code === "NOT_READY" || code === "CRM_FORBIDDEN") return { no: code }; throw e; },
  ));
  const d = s.data;
  return { data: d && "setup" in d ? d.setup : undefined, no: d && "no" in d ? d.no : null, /** when it was read, by this computer's clock */ readAt: d && "setup" in d ? d.at : 0, state: s.state, error: s.error, reload: s.reload };
}

/** What was here already is shown at once, and looked at again behind it. */
export function useAgain<T>(key: string, load: (b: CrmBackend) => Promise<T>) {
  const side = useSide<T>(key, load), { reload } = side, kept = useRef(side.data !== undefined);
  useEffect(() => { if (kept.current) reload(); }, [reload]);
  return side;
}
/** Your own templates. (The list asks for them too, so they're in their place when "New campaign" opens.) */
export const useTemplates = () => useAgain<CampaignRow[]>("mkt-templates", (b) => everyCampaign(b, "template"));

const LATE_MS = 5 * 60_000, LOOK_MS = 60_000;
/** Since when nothing has gone out: the every-minute job hasn't run for five minutes. ("never": it never has. null: all's well.)
 *  This computer's clock may simply be wrong, so while it looks stopped it's looked at again each minute: as long as the job's own time keeps moving on between two looks, it isn't. */
export function useStopped(setup: CampaignSetup | undefined, readAt: number, reload: () => void): string | null {
  const ticked = setup ? setup.tickedAt ?? "never" : null;
  const late = ticked !== null && (ticked === "never" || readAt - Date.parse(ticked) > LATE_MS);
  const last = useRef<{ ticked: string | null; readAt: number }>({ ticked: null, readAt: 0 }), [ran, setRan] = useState(0);
  useEffect(() => {
    const was = last.current;
    if (was.ticked && was.ticked !== "never" && ticked !== was.ticked && readAt - was.readAt < 2.5 * LOOK_MS) setRan(readAt);
    last.current = { ticked, readAt };
  }, [ticked, readAt]);
  useEffect(() => {
    if (!late) return;
    const t = window.setTimeout(() => { if (document.visibilityState !== "hidden") reload(); }, LOOK_MS);
    return () => window.clearTimeout(t);
  }, [late, readAt, reload]);
  // everybody's waiting until a time: once it's over it's looked at again, because it may have been made longer
  const wait = setup?.waitUntil ? Date.parse(setup.waitUntil) : 0;
  useEffect(() => {
    const ms = wait - Date.now();
    if (!(ms > 0)) return;
    const t = window.setTimeout(reload, Math.min(ms, 2 ** 30) + 3_000);
    return () => window.clearTimeout(t);
  }, [wait, reload]);
  return late && (ticked === "never" || readAt - ran > LATE_MS) ? ticked : null;
}
