/* What the phone app brings to the CRM: "Scan a card" from Kanbo's icon (lib/cards.ts), and the return from ringing somebody (lib/rang.ts). */
import { useEffect, useRef } from "react";
import { cardWaits, onScanAsked } from "../../lib/cards";
import { callToAsk, forgetCall, onRang } from "../../lib/rang";
import { useCrm } from "../data/store";
import { useOverlays } from "./overlays";

export function FromPhone() {
  const crm = useCrm(), overlays = useOverlays(), latest = useRef({ crm, overlays }); latest.current = { crm, overlays };
  const asking = useRef(0);
  useEffect(() => {
    let scans = 0;
    const stop = onScanAsked(() => { scans++; latest.current.overlays.scanCard(); });
    // (one that was scanned while the phone had shut Kanbo; they may be after another one already)
    if (!scans) void cardWaits().then((there) => { if (there && !scans) latest.current.overlays.scanCard(true); });
    return stop;
  }, []);
  const ws = crm.workspaceId;
  useEffect(() => {
    const look = () => {
      const call = callToAsk(ws);
      if (!call || asking.current === call.at) return;
      asking.current = call.at;
      const { crm } = latest.current, here = crm.peek(call.id);
      // (no answer isn't a no: without a connection it's asked all the same, and saving says what's wrong)
      (here ? Promise.resolve([here]) : crm.backend.recordsById([call.id]).catch(() => null)).then((found) => {
        const record = found?.[0];
        if (found && (!record || crm.level({ objectId: record.objectId }) < 2)) { forgetCall(call.at); return; }
        latest.current.overlays.askAboutCall({ recordId: record?.id ?? call.id, name: call.name, at: call.at, minutes: call.minutes });
      });
    };
    look();
    return onRang(look);
  }, [ws]);
  return null;
}
