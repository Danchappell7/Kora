/* ============================================================
   KANBO CRM, in the phone app: back from ringing somebody. One small
   question, with how long they were away as the length, instead of the
   whole form of LogCall. What it saves is the same call.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { callToAsk, forgetCall, onRang } from "../../../lib/rang";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { loggedAlready, pageOfCall, poke, sayError } from "./around";
import { OUTCOMES } from "./calls";

export interface AfterCallProps { recordId: Id; /** "Ana" */ name: string; at: number; minutes: number; onClose(): void }

export function AfterCall({ recordId, name, at, minutes, onClose }: AfterCallProps): JSX.Element {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm();
  const [outcome, setOutcome] = useState<string | null>(null), [length, setLength] = useState(String(minutes)), [about, setAbout] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  // once the call itself is in (and as what), a second press only finishes what's left
  const logged = useRef<{ id: Id; as: string } | null>(null), unsure = useRef(false);
  // they looked at their notes during the call and went back to it: it's as long as that, unless they've said how long it was
  const said = useRef(false), ws = crm.workspaceId;
  useEffect(() => onRang(() => { const now = callToAsk(ws); if (now?.at === at && !said.current) setLength(String(now.minutes)); }), [ws, at]);
  const title = `How did the call with ${name} go?`;
  const done = () => { forgetCall(at); onClose(); };
  const close = async () => { if (!busy && (!about.trim() || (await confirm({ title: "Discard this call?", body: "What you've written will be lost.", action: "Discard", danger: true, cancel: "Keep editing" })))) done(); };
  const save = async () => {
    if (busy) return;
    if (!outcome) { setError("Choose how it went."); return; }
    const mins = Number(length);
    if (length && (!mins || mins > 1440)) { setError("Give the length in minutes, like 25."); return; }
    setBusy(true); setError(null);
    const start = new Date(at).toISOString(), called = about.trim() || `Call with ${crm.peek(recordId)?.name || name}`, recordIds = [recordId];
    try {
      const is = { title: called, endsAt: mins ? new Date(at + mins * 60_000).toISOString() : null, outcome }, as = JSON.stringify(is);
      if (!logged.current) {
        const before = await loggedAlready(crm, recordId, "call", start);
        if (before) unsure.current = true;
        logged.current = before ? { id: before.id, as: JSON.stringify({ title: before.title, endsAt: before.endsAt && new Date(before.endsAt).toISOString(), outcome: before.outcome }) }
          : { id: (await crm.backend.logActivity({ kind: "call", at: start, body: "", recordIds, ...is })).id, as };
      }
      if (logged.current.as !== as) { await crm.backend.updateActivity(logged.current.id, is); logged.current.as = as; }
      const page = unsure.current ? await pageOfCall(crm, recordId, logged.current.id) : undefined;
      unsure.current = true;      // (from here an answer may get lost again)
      const call = await crm.backend.saveCall({ ...(page ? { id: page } : { transcript: "" }), title: called, at: start, durationMin: mins || null, recordIds, interactionId: logged.current.id });
      poke("calls", recordIds); poke("interactions", recordIds);
      toast.action("Call logged", "Open", () => go({ page: "calls", id: call.id }));
      done();
    } catch (e) { setBusy(false); setError(sayError(e)); }
  };
  return (
    <Sheet open onClose={() => void close()} label={title} title={title} width={460} footer={<><span className="kcr-grow" /><Button variant="ghost" disabled={busy} onClick={done}>Don't log it</Button><Button variant="primary" loading={busy} disabled={!outcome} onClick={() => void save()}>Save</Button></>}>
      <form className="kcr-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <span className="kcr-chips" role="group" aria-label="How it went">{OUTCOMES.map((o) => <button key={o} type="button" aria-pressed={outcome === o} onClick={() => { setOutcome(outcome === o ? null : o); setError(null); }}>{o}</button>)}</span>
        <label className="kcr-inline-l kcr-about-l">About <input className="kfield" data-size="sm" inputMode="numeric" value={length} maxLength={4} aria-label="Length in minutes" onChange={(e) => { said.current = true; setLength(e.target.value.replace(/\D/g, "")); }} /> {length === "1" ? "minute" : "minutes"}</label>
        <label className="kcr-field"><span className="kcr-label">What was it about?</span><input className="kfield" value={about} maxLength={200} placeholder="Pricing for the spring launch" onChange={(e) => setAbout(e.target.value)} /></label>
        {error && <p className="kcr-err" role="alert"><Icon name="alert" size={14} sw={1.9} />{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}
export default AfterCall;
