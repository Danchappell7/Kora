/* ============================================================
   KANBO CRM — bringing a mailbox in: Gmail, connected at Google, then
   what teammates see of it and who is kept out of it, both settled
   before the first email is read. In a file of its own, so a page that
   only says how a mailbox is getting on doesn't carry it.
   ============================================================ */
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { isNative } from "../../../lib/native";
import type { CrmMailbox, Id, ShareLevel } from "../../../../supabase/functions/_shared/crm/types";
import { useCrm, useSide } from "../../data/store";
import { ShellContext } from "../../shell/ShellContext";
import { AddressList, KEEP_OUT, KEEP_OUT_SAYS, notAddresses, readAddresses } from "../settings/AddressList";
import { offerCalendar } from "./calendarTrip";
import { errorText } from "./lib";
import { ASK_FIRST, mayConnect } from "./mayConnect";
import { cameBackWith, endTrip, firstReadBegun, howItWent, myMailboxes, Notice, settingOff, SetupNotice, SharePicker, trip, tripOver, useGmail, useLooks } from "./parts";
import "./email.css";

let connecting = 0; // ways to add a mailbox on the page already
const elsewhere = () => connecting > 0 || !!document.querySelector('[aria-modal="true"]');
/** Back from Google with a mailbox the CRM hasn't got yet: offers it there and then, on whichever page they're looking at. The shell has the only one. */
export function NewMailbox(): JSX.Element | null {
  const crm = useCrm(), ws = crm.workspaceId;
  const [looks] = useLooks(); // it's asked each time the page is come back to: it may have been open since before Google was done
  const [shown, setShown] = useState(false);
  const used = myMailboxes(crm).map((m) => m.mailAccountId).join(","), [before] = useState(used);
  useEffect(() => {
    // (done in another tab, which ends the trip: left open, it would go on to offer the next mailbox along)
    if (shown) { if (tripOver(ws)) setShown(false); return; }
    if (!crm.functions || !settingOff(ws) || elsewhere()) return;
    // brought back a moment ago with nothing to add: it went wrong, or it's a mailbox that's here already. Said once, not wherever they go next, or in the next tab they open
    const went = looks ? undefined : howItWent("mail", ws, 60_000);
    if (went?.said || (went?.id && before.split(",").includes(String(went.id)))) { setShown(true); return; }
    let live = true;
    crm.backend.mailAccounts().then((all) => { if (live && !elsewhere() && cameBackWith(all.filter((a) => !used.split(",").includes(a.id)), ws)) setShown(true); }, () => { /* asked again next time the page is looked at */ });
    return () => { live = false; };
  }, [looks, shown, used, before, ws, crm.backend, crm.functions]);
  if (!shown) return null;
  const close = () => { endTrip(ws); setShown(false); };
  return <Sheet open onClose={close} label="Finish connecting your email" title="Finish connecting your email" width={520}><ConnectMailbox compact onDone={close} /></Sheet>;
}

export function ConnectMailbox({ onDone, compact, only }: { onDone?(m: CrmMailbox): void; compact?: boolean; /** in the middle of something else: its calendar isn't asked about */ only?: boolean }) {
  const crm = useCrm(), ws = crm.workspaceId;
  const toast = useToast();
  const uid = useId();
  // said by name: somebody with several workspaces has a CRM in each, and the card looks the same in them all
  const place = useContext(ShellContext)?.workspace.name, theCrm = place ? `${place}'s CRM` : "the CRM";
  const accounts = useSide("crm-mail-accounts", (b) => (crm.functions ? b.mailAccounts() : Promise.resolve([])));
  const may = mayConnect(crm, accounts.data);
  const used = new Set(myMailboxes(crm).map((m) => m.mailAccountId));
  const free = (accounts.data ?? []).filter((a) => !used.has(a.id));
  const [picked, setPicked] = useState<Id | null>(null);
  const [share, setShare] = useState<ShareLevel>("subject");
  // who's kept out goes with the mailbox as it's saved, before anything is read; so does what's typed and not added yet
  const [keep, setKeep] = useState<string[]>([]), typed = useRef(""), keepOut = useRef<HTMLDivElement>(null);
  const gmail = useGmail();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // (the newest unless they say: an older one's sign-in may have run out)
  const account = free.find((a) => a.id === picked) ?? free[free.length - 1];
  // the one they've just been to Google for is the one they want: picked for them as it arrives, and theirs to change after
  const arrived = cameBackWith(free, ws)?.id;
  const [choosing, setChoosing] = useState(false);
  useEffect(() => { if (arrived) { setPicked(arrived); setChoosing(false); setError(null); } }, [arrived]);
  const here = arrived || busy ? undefined : cameBackWith(accounts.data ?? [], ws); // or it's one this CRM has already
  // the page looks much as it did when they left, so it says that worked, and what's left to press
  const nearly = !!account && account.id === arrived && !choosing;
  const toGoogle = (address?: string) => void gmail.open(address, (accounts.data ?? []).map((a) => a.id));
  // back from connecting Gmail in another tab, or another window
  const { reload } = accounts, { waiting } = gmail;
  const on = !!trip(ws), noted = useRef(false); if (on) noted.current = true;
  const away = waiting && (on || !noted.current) && !arrived && !here && !gmail.error; // still at Google, as far as anyone knows: another tab ends the trip as it finishes the job
  useEffect(() => { connecting++; return () => { connecting--; }; }, []);
  const { model } = crm.act;
  useEffect(() => {
    // another tab may have finished the job, this one or the one Google came back to, so look at what the CRM has as well as what's connected
    const on = () => { if (document.visibilityState !== "visible") return; reload(); if (waiting || (noted.current && tripOver(ws))) void model(async () => undefined).catch(() => undefined); };
    document.addEventListener("visibilitychange", on); window.addEventListener("focus", on);
    return () => { document.removeEventListener("visibilitychange", on); window.removeEventListener("focus", on); };
  }, [reload, waiting, model, ws]);

  const start = async () => {
    if (!account) return;
    const { good, bad } = readAddresses(typed.current), blockList = [...new Set([...keep, ...good])];
    if (bad.length) { setError(`${notAddresses(bad)} Put it right or clear it, then carry on.`); keepOut.current?.querySelector("input")?.focus(); return; }
    setBusy(true); setError(null);
    try {
      const m = await crm.act.model(async (b) => { const made = await b.saveMailbox({ mailAccountId: account.id, share, enabled: true, ...(blockList.length ? { blockList } : {}) }); firstReadBegun(made); return made; });
      endTrip(ws);
      // (true before the first read has finished and after: the page itself says how far it's got, often before this has gone)
      toast.success(`${m.address} is in ${theCrm}. The people you've been in touch with come in by themselves${blockList.length ? ", leaving out who you listed" : ""}.`);
      onDone?.(m);
      if (!only && !m.calendarId) offerCalendar(m.id);
    } catch (e) { setError(errorText(e, "That mailbox didn't connect. Try again.")); }
    finally { setBusy(false); }
  };

  const already = here && <Notice>{here.address} is connected, and in {theCrm} already. To add another mailbox, choose a different account at Google.</Notice>;
  return (
    <section className="kce-connect" data-compact={compact || undefined} aria-labelledby={`${uid}-t`}>
      <span className="kce-connect-ic" aria-hidden="true"><Icon name="mail" size={18} sw={1.75} /></span>
      <h2 id={`${uid}-t`}>{nearly ? `${account.address} is connected` : free.length || accounts.state !== "ready" ? `Bring your email into ${theCrm}` : `Connect your email to ${theCrm}`}</h2>
      {nearly ? <p role="status"><b>One step left.</b> Choose what teammates see, then press <b>Use this mailbox</b>. Its people and conversations come into {theCrm} from then on.</p> : <p>Every conversation then sits with the person, company and deal it belongs to, and you can write to them from here. Its calendar can come too, so meetings show beside them. Kanbo keeps who and when. What an email says stays in your mailbox and is read only when someone you allow opens it.</p>}
      {!crm.functions ? <SetupNotice />
        : accounts.state === "loading" && !accounts.data ? <p className="kce-quiet" role="status"><span className="kspin" aria-hidden="true" /> Looking for your mailboxes…</p>
          : accounts.state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={accounts.reload}>Try again</Button>}>{accounts.error}</Notice>
            : !free.length ? (
              <>
                {!may && <Notice>{ASK_FIRST}</Notice>}
                {gmail.error && <Notice tone="error">{gmail.error}</Notice>}{already}
                {away ? <p className="kce-quiet" role="status">Google is open in another tab. Choose your account there and this page carries on by itself.{!may && " If Google says access is blocked, your address hasn't been added yet."}</p>
                  : may && <p className="kce-quiet">Google opens {isNative() ? "over this page" : "in a new tab"} and asks you to choose an account. This page stays as it is.</p>}
                <div className="kce-connect-acts">
                  <Button variant={may ? "primary" : "ghost"} icon="mail" loading={gmail.busy} onClick={() => toGoogle()}>{away ? "Open Google again" : may ? "Connect Gmail" : "Already added? Connect Gmail"}</Button>
                  {away && <Button variant="ghost" icon="refresh" loading={accounts.state === "loading"} onClick={accounts.reload}>I've done that</Button>}
                </div>
              </>
            ) : (
              <>
                {nearly ? <button type="button" className="kce-link" onClick={() => setChoosing(true)}>Use a different mailbox</button> : <>{free.length > 1
                  ? <label className="kce-field"><span>Mailbox</span><select className="kfield" value={account!.id} onChange={(e) => setPicked(e.target.value)}>{free.map((a) => <option key={a.id} value={a.id}>{a.address}</option>)}</select></label>
                  : <p className="kce-connect-addr">{account!.address}</p>}
                <Button size="sm" icon="plus" loading={gmail.busy} onClick={() => toGoogle()}>{away ? "Open Google again" : "Connect a different Gmail"}</Button></>}
                {gmail.error && !nearly && <Notice tone="error">{gmail.error}</Notice>}{already}
                {away && <p className="kce-quiet" role="status">Google is open in another tab. Choose the account you want there and it shows here by itself. If Google says access is blocked, Kanbo's admin has to add that address at Google first.</p>}
                <SharePicker value={share} onChange={setShare} />
                <p>{crm.settings.recordCreation === "none" ? "That goes for everyone in the CRM you've been in touch with in the last 12 months, and from now on." : <>That goes for everyone you've been in touch with in the last 12 months, <b>family and friends too</b>, and from now on. Keep anyone private out before you start.</>} You can change what teammates see at any time, for all your email or for one conversation.</p>
                <div ref={keepOut} className="kcx-field" role="group" aria-label={KEEP_OUT.label}>
                  <span className="kcx-label">{KEEP_OUT.label} <span className="kcx-optional">(optional)</span></span>
                  <p className="kcx-hint">{KEEP_OUT_SAYS}</p>
                  <AddressList {...KEEP_OUT} value={keep} disabled={false} onTyping={(t) => { typed.current = t; setError(null); }} onChange={(v) => { setKeep(v); return Promise.resolve(true); }} />
                </div>
                {error && <Notice tone="error" action={account && /^Google wants/.test(error) && <Button size="sm" loading={gmail.busy} onClick={() => toGoogle(account.address)}>Sign in again</Button>}>{error}</Notice>}
                <div className="kce-connect-acts kce-connect-go"><Button variant="primary" loading={busy} onClick={() => void start()}>Use this mailbox</Button></div>
              </>
            )}
    </section>
  );
}

/** Says a mailbox is needed, and connects one from there without leaving the page. */
export function NeedMailbox({ children, onLater, onDone }: { children: ReactNode; onLater?(): void; onDone?(m: CrmMailbox): void }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Notice action={<Button size="sm" variant={mayConnect(crm) ? "primary" : "secondary"} onClick={() => setOpen(true)}>Connect</Button>}>{children}{onLater && <> <button type="button" className="kce-link" onClick={onLater}>Not now</button></>}</Notice>
      {open && <Sheet open onClose={() => setOpen(false)} label="Connect a mailbox" title="Connect a mailbox" width={520}><ConnectMailbox compact only onDone={(m) => { setOpen(false); onDone?.(m); }} /></Sheet>}
    </>
  );
}
