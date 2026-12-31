import { useState } from "react";
import { SafetyError, unblock } from "../../lib/safety";
import { reportError } from "../../lib/monitoring";
import { Button } from "../primitives";
import { useToast } from "../Toast";

/** Unblock someone, there and then: it's undone as easily by blocking them again. */
export function UnblockButton({ id, name }: { id: string; name: string }) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await unblock(id); toast.success(`${name} is unblocked`); }
    catch (e) { if (!(e instanceof SafetyError)) reportError(e, { op: "unblock" }); toast.error(e instanceof SafetyError ? e.message : "That didn't work. Try again in a moment."); setBusy(false); }
  };
  return <Button size="sm" loading={busy} onClick={go} aria-label={`Unblock ${name}`}>Unblock</Button>;
}
