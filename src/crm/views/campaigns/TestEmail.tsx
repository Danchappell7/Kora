/* ============================================================
   KANBO CRM — Campaigns: a test, to yourself and up to nine others. It
   saves first, so what arrives is what's on the page, and then says who
   it went to and who it didn't, one by one.
   ============================================================ */
import { useEffect, useRef, useState } from "react";
import type { CampaignSetup, TestAnswer } from "../../../../supabase/functions/_shared/campaigns/types";
import { useCrm } from "../../data/store";
import { go } from "../../router";
import { errorText, type Recipient } from "../email/lib";
import { Notice, OnSend, RecipientField } from "../email/parts";
import { Button, Icon, Sheet } from "../email/ui";
import { ASK_MS, brandOf, contentOf, domainOf, markOf, testKept, within } from "./campaignModel";
import { useShownAs } from "./Preview";
import type { CampaignDraft } from "./useCampaign";

const MOST = 10;
/** Why a test can't go yet, or null. */
export function noTest(setup: CampaignSetup, brandId: number | null): string | null {
  const brand = brandOf(setup, brandId);
  if (!brand) return "Choose who it’s from first: a test comes from there too.";
  if (!brand.fromEmail) return `${brand.name} has no address to send from yet. ${setup.can === "admin" ? "Add one in Settings." : "An owner or admin adds one in Settings."}`;
  if (domainOf(setup, brand)?.state !== "ready") return `${brand.name}’s domain isn’t ready to send from yet. ${setup.can === "admin" ? "Settings says what’s left to do." : "An owner or admin finishes that in Settings."}`;
  return null;
}

export function TestEmail({ id, draft, setup, onClose }: { id: number; draft: CampaignDraft; setup: CampaignSetup; onClose(): void }) {
  const { backend, me } = useCrm(), field = useRef<HTMLInputElement>(null), send = useRef<HTMLButtonElement>(null);
  const [to, setTo] = useState<Recipient[]>(me.email ? [{ email: me.email.toLowerCase(), name: me.name, recordId: null }] : []);
  const brand = brandOf(setup, draft.work.brandId), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [done, setDone] = useState<TestAnswer | null>(null);
  const why = noTest(setup, draft.work.brandId), many = to.length > MOST;
  // (it goes as the preview shows it: somebody whose own test says "Hi there" thinks that the name doesn't work)
  const fills = /\{\{/.test(JSON.stringify(contentOf(draft.work))), { person, finding, shown } = useShownAs(brand?.id, !why && fills), [asked, setAsked] = useState(false);
  const run = async () => {
    if (busy || why || !to.length || many) return;
    if (finding) return setAsked(true);      // pressed before there's anybody to show it as: it goes when there is
    setBusy(true); setError(null); setDone(null);
    try {
      if (!(await draft.flush())) { setError(draft.clash ? `Somebody else changed ${draft.clash.words} while you were here. Choose which one to keep first. No test has been sent.` : "Your last changes didn’t save, so no test was sent. Try again."); return; }
      const mark = markOf(draft.work), got = await within(ASK_MS, backend.mktTest(id, to.map((r) => r.email), person?.id ?? null));
      setDone(got);
      if (got.sent.length) testKept.set(`${me.id}.${id}`, mark);      // so the last step can say when it has changed since
    } catch (e) { setError(errorText(e, "That test wasn’t sent. Try again.")); } finally { setBusy(false); }
  };
  useEffect(() => { if (asked && !finding) { setAsked(false); void run(); } }, [asked, finding]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open onClose={onClose} label="Send a test" title="Send a test" width={520} initialFocus={why ? undefined : send}
      footer={<><Button variant={done?.sent.length ? "secondary" : "ghost"} onClick={onClose}>{done?.sent.length ? "Done" : "Cancel"}</Button><Button ref={send} variant={done?.sent.length ? "ghost" : "primary"} loading={busy || asked} disabled={!!why || !to.length || many} onClick={() => void run()}>{done?.sent.length ? "Send it again" : "Send the test"}</Button></>}>
      <div className="kcm-form">
        <p className="kcm-say">The email as it is now, with “[Test]” in front of the subject. Look at it on your phone, and press the links.</p>
        {why ? <Notice tone="warn" action={brand && setup.can === "admin" && <Button size="sm" onClick={() => go({ page: "campaigns", tab: "settings", id: String(brand.id) })}>Open Settings</Button>}>{why}</Notice> : <OnSend run={() => void run()}><RecipientField label="To" value={to} onChange={(v) => { setTo(v); setDone(null); setError(null); }} inputRef={field} /></OnSend>}
        {shown}
        {many && <p className="kcm-bad" role="alert">Ten people at most. Take {to.length - MOST} out.</p>}
        {error && <Notice tone="error">{error}</Notice>}
        <div role="status" className="kcm-form">
          {done && !!done.sent.length && <p className="kcm-ok"><Icon name="check" size={14} sw={2} /><span>Sent to {listed(done.sent)}. It’s usually there within a minute. If it isn’t, look in spam.</span></p>}
          {done && !!done.refused.length && <ul className="kcm-refused">{done.refused.map((r) => <li key={r.to}><b>{r.to}</b> {r.why}</li>)}</ul>}
        </div>
      </div>
    </Sheet>
  );
}
const listed = (xs: string[]): string => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
