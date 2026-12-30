/* ============================================================
   KANBO CRM — Campaigns: back from Canva, in the tab it opened in.
   It's finished here, once, and the page they set off from is told how
   it went, so nobody has to find their way back.
   ============================================================ */
import { useEffect, useState } from "react";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { errorText } from "../email/lib";
import { Button, EmptyState } from "../email/ui";
import { ASK_MS, within } from "./campaignModel";
import { noteTrip, setOffFrom, tripOver, useCanva, type CanvaTrip } from "./useCanva";

/** (a code works once: drawn twice, it's still asked once) */
const asked = new Map<string, Promise<unknown>>();

export function CanvaBack({ trip, onDone }: { trip: CanvaTrip; onDone(): void }): JSX.Element {
  const { backend, workspaceId: ws } = useCrm(), canva = useCanva(), [from] = useState(setOffFrom);
  const [how, setHow] = useState<{ well: boolean; words: string; /** no answer came: the same question can be asked again */ lost?: boolean } | null>(null), [goes, setGoes] = useState(0);
  useEffect(() => {
    let here = true;
    const end = (h: NonNullable<typeof how>) => { tripOver(); noteTrip(ws, h.well ? "" : h.words); if (here) setHow(h); };
    if (!asked.has(trip.state)) asked.set(trip.state, trip.code ? within(ASK_MS, backend.mktCanvaFinish(trip.state, trip.code)) : Promise.reject(new CrmError("CRM_INVALID", "It was cancelled at Canva, or it took too long. Nothing was connected.")));
    const well = () => end({ well: true, words: from ? "You can choose from your designs now." : "You can close this tab. The page you came from carries on by itself." });
    asked.get(trip.state)!.then(well, async (e) => {
      const lost = e instanceof CrmError && e.code === "OFFLINE";
      // (asked again, after an answer that was lost: the first time may have connected it, and a code works once)
      if (goes && !lost && await within(ASK_MS, backend.mktCanva()).then((s) => s.connected, () => false)) return well();
      end({ well: false, words: errorText(e, "Something went wrong on the way back from Canva. Try again."), lost });
    });
    return () => { here = false; };
  }, [backend, ws, trip, from, goes]);

  if (!how) return <div role="status"><EmptyState art="layers" title="Connecting your Canva…" body="This takes a moment." /></div>;
  if (how.well) return (
    <div role="status"><EmptyState art="layers" title="Canva is connected" body={how.words}
      action={<Button variant="primary" onClick={() => (from ? window.location.assign(from) : onDone())}>{from ? "Back to where you were" : "Go to Campaigns"}</Button>} /></div>
  );
  return (
    <div role="alert"><EmptyState art="layers" title="Canva isn’t connected" body={canva.error ?? how.words} action={<>
      <Button variant="primary" loading={canva.busy} onClick={() => { if (how.lost) { asked.delete(trip.state); setHow(null); setGoes((n) => n + 1); } else void canva.connect({ from }); }}>Try again</Button>
      <Button variant="ghost" onClick={onDone}>Go to Campaigns</Button>
    </>} /></div>
  );
}
