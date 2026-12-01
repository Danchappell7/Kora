/* ============================================================
   KANBO — Settings › Calendar & integrations › Mail accounts (0061).
   One row per connected mailbox: its address, whether its calendar is
   in Kanbo too (with "Add calendar" when it isn't), and Disconnect.
   "Add Gmail" asks Google which account, so several are easy.
   ============================================================ */
import { useCallback, useEffect, useState } from "react";
import { Button, Icon } from "../primitives";
import { SetGroup } from "../integrations/settingsBits";
import { mailApi, MailError, type MailAccount } from "../../lib/mail/mailApi";

export interface MailAccountsPanelProps {
  onConnect: (hint?: string) => void;
  /** addresses whose Google calendar is already in Kanbo */
  calendarEmails: string[];
  onAddCalendar?: (email: string) => void;
}

export function MailAccountsPanel({ onConnect, calendarEmails, onAddCalendar }: MailAccountsPanelProps) {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [error, setError] = useState<MailError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    mailApi.accounts().then((a) => { setAccounts(a); setError(null); }, (e) => { setAccounts([]); setError(e instanceof MailError ? e : new MailError("Couldn't load your mailboxes.")); });
  }, []);
  useEffect(load, [load]);
  // before Kanbo's mail update is installed there's nothing to show
  if (error?.reason === "not_deployed") return null;

  const disconnect = async (a: MailAccount) => {
    setBusy(a.id);
    try { await mailApi.disconnect(a.id); load(); }
    catch (e) { setError(e instanceof MailError ? e : new MailError("Couldn't disconnect that mailbox.")); }
    finally { setBusy(null); }
  };
  const hasCal = (email: string) => calendarEmails.some((c) => c.trim().toLowerCase() === email.toLowerCase());

  return (
    <SetGroup title="Mail accounts" action={mailApi.live ? <Button size="sm" variant="secondary" icon="plus" onClick={() => onConnect()}>Add Gmail</Button> : undefined}>
      {accounts === null && <div className="kset-row"><span className="kspin" aria-hidden="true" /><span className="kset-row-desc">Loading…</span></div>}
      {accounts?.length === 0 && !error && (
        <div className="kset-row">
          <span className="kset-row-icon"><Icon name="mail" size={16} sw={1.75} /></span>
          <div className="kset-row-text">
            <span className="kset-row-label">No mailboxes connected yet</span>
            <span className="kset-row-desc">Add Gmail to read and answer your email in Kanbo's Mail. You can add several. Outlook is next.</span>
          </div>
        </div>
      )}
      {error && <p className="kset-row-desc" role="alert">{error.message}</p>}
      {accounts?.map((a) => (
        <div key={a.id} className="kset-row">
          <span className="kset-row-icon"><Icon name="mail" size={16} sw={1.75} /></span>
          <div className="kset-row-text">
            <span className="kset-row-label">{a.accountEmail}</span>
            <span className="kset-row-desc">Gmail{hasCal(a.accountEmail) ? " · its calendar is in Kanbo too" : ""}</span>
          </div>
          {!hasCal(a.accountEmail) && onAddCalendar && mailApi.live && <Button size="sm" variant="ghost" icon="calendarPlus" onClick={() => onAddCalendar(a.accountEmail)}>Add calendar</Button>}
          {mailApi.live && <Button size="sm" variant="ghost" loading={busy === a.id} onClick={() => void disconnect(a)}>Disconnect</Button>}
        </div>
      ))}
    </SetGroup>
  );
}
