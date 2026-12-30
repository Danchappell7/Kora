/* ============================================================
   KANBO CRM — Campaigns: somebody's own Canva. It opens in a tab of
   its own, on the press itself (a browser blocks one that comes later),
   and the page they were on carries on by itself when they're back.
   What Canva sends back in the address is taken off it before anything
   else looks at it.
   ============================================================ */
import { useEffect, useState } from "react";
import { useToast } from "../../../components/Toast";
import type { CanvaState } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { errorText } from "../email/lib";
import { useLooks } from "../email/parts";
import { ASK_MS, within } from "./campaignModel";
import { useAgain } from "./useSetup";

export const CANVA = "https://www.canva.com/";
/** Is this really a page of Canva's? Asked before anybody is sent there. */
export const atCanva = (to: string): boolean => { try { const u = new URL(to); return u.origin === new URL(CANVA).origin && !u.username && !u.password; } catch { return false; } };
/** Where a design is changed, for whoever may see it there: nothing has to be connected for that. (A demo leads nobody to the real Canva.) */
export const designAt = (id: string, demo: boolean): string => (demo ? "/crm-demo/canva.html" : `${CANVA}design/${encodeURIComponent(id)}/edit`);

/* ---------------- there ---------------- */
/** `kanbo-canva`: how it went in the tab that came back, for the tab that's waiting · `kanbo-canva-from`: where they set off, when it had to be in the same tab */
const NOTE = "kanbo-canva", FROM = "kanbo-canva-from";
/** Theirs: whether it's connected, and as whom. It's looked at again when the page is come back to, for as long as it isn't. */
export function useCanva() {
  const { backend, workspaceId: ws } = useCrm(), toast = useToast(), confirm = useConfirm();
  const { data, state, error: lost, reload, set } = useAgain<CanvaState>("mkt-canva", (b) => b.mktCanva());
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [since, setSince] = useState(0), [looks] = useLooks();
  const connected = !!data?.connected;
  useEffect(() => {
    if (!looks || connected) return;
    reload();
    try {
      const [where, at, words] = JSON.parse(localStorage.getItem(NOTE) ?? "[]") as [string?, number?, string?];
      if (since && where === ws && at! >= since && words) { setError(words); setSince(0); }
    } catch { /* blocked, or not ours */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looks]);
  return {
    /** undefined until it's known */ data, state, /** why it isn't known */ lost, reload, connected,
    busy, /** it didn't open, or it didn't go well there */ error, /** it's open in the other tab */ waiting: since > 0 && !connected,
    /** `here`: in this same tab, for somebody who's only here to connect it, and where they set off */
    async connect(here?: { from: string | null }): Promise<void> {
      if (busy) return;
      const tab = here || backend.kind === "demo" ? null : window.open("", "_blank"), at = Date.now(), from = here ? here.from : window.location.pathname + window.location.search;
      setBusy(true); setError(null);
      try {
        const to = await within(ASK_MS, backend.mktCanvaStart());
        if (to === null) { tab?.close(); reload(); }      // (a demo: there's nobody to ask, so it's connected already)
        else if (!atCanva(to)) throw new CrmError("UNKNOWN", "That address isn’t Canva’s, so nothing was opened. Try again.");
        else if (!tab) { try { if (from) sessionStorage.setItem(FROM, from); } catch { /* storage blocked: they come back to the list */ } window.location.assign(to); }
        else if (!tab.closed) { tab.opener = null; tab.location.href = to; setSince(at); }
      } catch (e) { tab?.close(); setError(errorText(e, "Canva didn’t open. Try again.")); }
      finally { setBusy(false); }
    },
    async leave(): Promise<void> {
      if (!(await confirm({ title: "Disconnect Canva?", body: "Kanbo won’t see your designs any more. What you’ve brought in stays as it is, and you can connect again at any time.", action: "Disconnect", danger: true }))) return;
      try { await within(ASK_MS, backend.mktCanvaLeave()); setSince(0); set((s) => s && { ...s, connected: false, name: null }); }
      catch (e) { toast.error(errorText(e, "Canva wasn’t disconnected. Try again.")); }
    },
  };
}

/* ---------------- and back ---------------- */
/** What Canva sent back. Both empty: it didn't go well there. */
export interface CanvaTrip { state: string; code: string }
let trip: CanvaTrip | null = null;
/** Back from Canva? What it put in the address goes at once (an error report carries the address), and is kept here until it's been used. */
export function canvaTrip(): CanvaTrip | null {
  const u = new URL(window.location.href), all = u.searchParams, how = all.get("canva");
  if (how) trip = { state: how === "finish" ? all.get("canva_state") ?? "" : "", code: how === "finish" ? all.get("canva_code") ?? "" : "" };
  const ours = [...all.keys()].filter((k) => /^canva(_|$)/.test(k));
  if (ours.length) { for (const k of ours) all.delete(k); window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash); }
  return trip;
}
export const tripOver = (): void => { trip = null; try { sessionStorage.removeItem(FROM); } catch { /* storage blocked */ } };
/** How it went, for the tab they set off from (`""`: well). It hears of it at once. */
export function noteTrip(ws: string, words: string): void { try { localStorage.setItem(NOTE, JSON.stringify([ws, Date.now(), words])); } catch { /* blocked: it looks for itself when it's come back to */ } }
/** Where they set off, when that was in this tab. */
export function setOffFrom(): string | null { try { const at = sessionStorage.getItem(FROM); return at?.startsWith("/crm") ? at : null; } catch { return null; } }
