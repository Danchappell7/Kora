import { useRef, useState } from "react";
import { SafetyError, unblock } from "../../lib/safety";
import { reportError } from "../../lib/monitoring";
import { Button } from "../primitives";
import { useToast } from "../Toast";

/** Unblock someone, there and then: it's undone as easily by blocking them again. */
export function UnblockButton({ id, name }: { id: string; name: string }) {
  const toast = useToast(), [busy, setBusy] = useState(false), ref = useRef<HTMLButtonElement>(null);
  const go = async () => {
    setBusy(true);
    // this button goes with it: the keyboard carries on at what takes its place there, or in the window it's in
    const box = ref.current?.closest<HTMLElement>(".kprof-safe, .kset-group"), dialog = ref.current?.closest<HTMLElement>("[role=dialog]");
    const carryOn = () => { if (document.activeElement === document.body) (box?.querySelector<HTMLElement>('button[aria-label^="Unblock"]') ?? box?.querySelector<HTMLElement>("button") ?? dialog)?.focus({ preventScroll: true }); };
    try { await unblock(id); toast.success(`${name} is unblocked`); window.setTimeout(carryOn, 0); }
    catch (e) { if (!(e instanceof SafetyError)) reportError(e, { op: "unblock" }); toast.error(e instanceof SafetyError ? e.message : "That didn't work. Try again in a moment."); setBusy(false); }
  };
  return <Button ref={ref} size="sm" loading={busy} onClick={go} aria-label={`Unblock ${name}`}>Unblock</Button>;
}
