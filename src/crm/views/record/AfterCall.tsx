/* ============================================================
   KANBO CRM, in the phone app: back from ringing somebody. One small
   question, with how long they were away as the length, instead of the
   whole form of LogCall. What it saves is the same call.
   ============================================================ */
import { useRef, useState } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { forgetCall } from "../../../lib/rang";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { poke, sayError } from "./around";
import { OUTCOMES } from "./calls";

export interface AfterCallProps { recordId: Id; /** "Ana" */ name: string; at: number; minutes: number; onClose(): void }

export function AfterCall({ recordId, name, at, minutes, onClose }: AfterCallProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm();
  const [outcome, setOutcome] = useState<string | null>(OUTCOMES[0]!), [length, setLength] = useState(String(minutes)), [about, setAbout] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  // once the call itself is in, a second press only finishes what's left
  const logged = useRef<Id | null>(null);
  const title = `How did the call with ${name} go?`;
  const done = () => { forgetCall(at); onClose(); };
  const close = async () => { if (!busy && (!about.trim() || (await confirm({ title: "Discard this call?", body: "What you've written will be lost.", action: "Discard", danger: true, cancel: "Keep editing" })))) done(); };
  const save = async () => {
    if (busy) return;
    const mins = Number(length);
    if (length && (!mins || mins > 1440)) { setError("Give the length in minutes, like 25."); return; }
    setBusy(true); setError(null);
    const start = new Date(at).toISOString(), called = about.trim() || `Call with ${crm.peek(recordId)?.name || name}`, recordIds = [recordId];
    try {
      logged.current ??= (await crm.backend.logActivity({ kind: "call", at: start, endsAt: mins ? new Date(at + mins * 60_000).toISOString() : null, title: called, body: "", outcome, recordIds })).id;
      const call = await crm.backend.saveCall({ title: called, at: start, durationMin: mins || null, recordIds, interactionId: logged.current, transcript: "" });
      poke("calls", recordIds); poke("interactions", recordIds);
      toast.action("Call logged", "Open", () => go({ page: "calls", id: call.id }));
      done();
    } catch (e) { setBusy(false); setError(sayError(e)); }
  };
  return (
    <Sheet open onClose={() => void close()} label={title} title={title} width={460} footer={<><span className="kcr-grow" /><Button variant="ghost" disabled={busy} onClick={done}>Don't log it</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button></>}>
      <form className="kcr-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <span className="kcr-chips" role="group" aria-label="How it went">{OUTCOMES.map((o) => <button key={o} type="button" aria-pressed={outcome === o} onClick={() => setOutcome(outcome === o ? null : o)}>{o}</button>)}</span>
        <label className="kcr-inline-l kcr-about-l">About <input className="kfield" data-size="sm" inputMode="numeric" value={length} maxLength={4} aria-label="Length in minutes" onChange={(e) => setLength(e.target.value.replace(/\D/g, ""))} /> {length === "1" ? "minute" : "minutes"}</label>
        <label className="kcr-field"><span className="kcr-label">What was it about?</span><input className="kfield" value={about} maxLength={200} placeholder="Pricing for the spring launch" onChange={(e) => setAbout(e.target.value)} /></label>
        {error && <p className="kcr-err" role="alert"><Icon name="alert" size={14} sw={1.9} />{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default AfterCall;
