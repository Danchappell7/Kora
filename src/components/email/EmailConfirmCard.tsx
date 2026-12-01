/* ============================================================
   KANBO — "Confirm this address" (0060, ?email_confirm=<token>).  [email]
   The link Kanbo emails to an extra address you send from. App shows
   this only while email is on; confirming calls email_confirm_sender,
   which matches the token against your own unverified address.
   ============================================================ */
import { useRef, useState } from "react";
import { Button, Icon, Sheet } from "../primitives";
import { EmailError, EMAIL_COPY, confirmEmailSender } from "../../lib/emailInKanbo";

export function EmailConfirmCard({ token, onDone, onOpenSettings }: { token: string; onDone: () => void; onOpenSettings?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const confirm = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try {
      const r = await confirmEmailSender(token);
      setDone(r.address || "Your address");
    } catch (e) { setProblem(e instanceof EmailError ? e.message : EMAIL_COPY.failed); }
    finally { setBusy(false); }
  };

  const footer = done ? (
    <>
      {onOpenSettings && <Button variant="ghost" onClick={() => { onDone(); onOpenSettings(); }}>Open Settings › Email</Button>}
      <Button variant="primary" onClick={onDone}>Done</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onDone} disabled={busy}>Cancel</Button>
      <Button ref={confirmRef} variant="primary" loading={busy} onClick={() => { void confirm(); }}>Confirm address</Button>
    </>
  );

  return (
    <Sheet open onClose={onDone} label="Confirm this address" title={done ? "Address confirmed" : "Confirm this address"} width={440} footer={footer} initialFocus={confirmRef}>
      {done ? (
        <p role="status" style={{ margin: 0, display: "flex", gap: 8, alignItems: "flex-start" }}>
          <Icon name="check" size={16} sw={2} />
          <span>{done} is now one of your addresses. Emails you forward from it to your Kanbo address become tasks.</span>
        </p>
      ) : (
        <>
          <p style={{ margin: 0 }}>Add this address to your Kanbo account? Emails you forward from it to your Kanbo address will become tasks.</p>
          {problem && <p role="alert" style={{ margin: "12px 0 0", display: "flex", gap: 6, alignItems: "flex-start", color: "var(--signal, var(--prio-urgent))" }}><Icon name="alert" size={14} sw={2} />{problem}</p>}
        </>
      )}
    </Sheet>
  );
}
