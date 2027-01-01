/* ============================================================
   KANBO — the windows for "Report" and "Block" (lib/safety), the same
   in Kanbo and in the CRM. Root shows them; anything opens them with
   askReport() or askBlock().
   ============================================================ */
import { useEffect, useId, useRef, useState } from "react";
import { askBlock, block, endAsk, reaches, REASONS, report, SafetyError, useSafety, type Reason, type ReportTarget, type Reported, type SafetyAsk } from "../../lib/safety";
import { reportError } from "../../lib/monitoring";
import { inHand } from "../../lib/native";
import { WORKSPACES } from "../../data/data";
import { Button, Icon, Sheet } from "../primitives";
import { useToast } from "../Toast";
import "./safety.css";

const TITLE: Record<Reported, string> = {
  person: "Report this person", task: "Report this task", comment: "Report this comment", file: "Report this file", project: "Report this project", doc: "Report this document",
  update: "Report this update", update_comment: "Report this comment", crm_record: "Report this record", crm_note: "Report this note", crm_comment: "Report this comment",
  crm_file: "Report this file", ai_answer: "Report what the AI wrote", other: "Report something",
};
const firstOf = (name?: string): string => name?.trim().split(/\s+/)[0] ?? "";
const said = (e: unknown): string => {
  if (e instanceof SafetyError) return e.message;
  reportError(e, { op: "safety" });
  return "That didn't work. Try again in a moment.";
};

/** `me`: what you made yourself is nobody else's, whatever others have written in it since. */
export function SafetyWindow({ ask, me = null }: { ask: SafetyAsk | null; me?: string | null }) {
  const [last, setLast] = useState(ask);          // (still there while it fades out)
  if (ask && ask !== last) setLast(ask);
  const a = ask ?? last;
  if (!a) return null;
  return a.kind === "report" ? <Report key={a.n} open={!!ask} target={me && a.target.userId === me ? { ...a.target, userId: null, name: undefined } : a.target} /> : <Block key={a.n} n={a.n} open={!!ask} id={a.id} name={a.name} />;
}

function Report({ open, target: t }: { open: boolean; target: ReportTarget }) {
  const { blocked } = useSafety();
  const id = useId(), noteRef = useRef<HTMLTextAreaElement>(null), firstRef = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState<Reason | null>(null);
  const [note, setNote] = useState("");
  const [onlyKanbo, setOnlyKanbo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<{ team: number } | null>(null);
  const first = t.userId ? firstOf(t.name) : "";          // ("Former member" is nobody to tell, or to block)
  const [theirs, setTheirs] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    if (t.userId) void reaches(t.userId).then((r) => { if (live) setTheirs(r); }, () => { /* then nothing is promised */ });
    return () => { live = false; };
  }, [t.userId]);
  const team = !!t.workspaceId && !onlyKanbo;
  const where = t.workspaceName?.trim() || WORKSPACES.find((w) => !!w.id && w.id === t.workspaceId)?.name || "This workspace";
  const quoted = !!t.text?.trim() && t.type !== "person", it = quoted ? "this report and the words above" : "this report";
  const mustSay = t.type === "other" || reason === "other";
  const send = async () => {
    if (busy) return;
    if (!reason) { setError("Choose what's wrong first."); firstRef.current?.focus(); return; }
    if (mustSay && !note.trim()) { setError("Say in a few words what's wrong."); noteRef.current?.focus(); return; }
    setBusy(true); setError("");
    try { setSent(await report(t, { reason, note, onlyKanbo })); } catch (e) { setError(said(e)); }
    setBusy(false);
  };

  /** never more than is so: somebody who looks after Kanbo itself does see it, and it isn't promised before it's known */
  const told = (also = "") => (!first || theirs === null ? "" : theirs ? ` ${first} looks after Kanbo, so they see it too.` : ` ${first} isn't told${also}.`);

  if (sent) {
    const offer = t.userId && first && !blocked.has(t.userId) ? { id: t.userId, name: t.name! } : null;
    return (
      <Sheet open={open} onClose={endAsk} label="Report sent" title="Thank you" width={440}
        footer={<>{offer && <Button onClick={() => askBlock(offer.id, offer.name)}>Block {first}</Button>}<Button variant="primary" onClick={endAsk} data-autofocus="">Done</Button></>}>
        <p className="ksafe-p" role="status">{sent.team ? `${where}'s owner and admins have your report now, and so does Kanbo's team.` : "Kanbo's team has your report now."}{told()}</p>
        {offer && <p className="ksafe-p">Don't want to hear from {first}? Blocking stops their comments and mentions reaching you.</p>}
      </Sheet>
    );
  }
  return (
    <Sheet open={open} onClose={endAsk} label={TITLE[t.type]} title={t.type === "person" && t.name ? `Report ${t.name}` : TITLE[t.type]} width={480}
      footer={<><Button variant="ghost" onClick={endAsk}>Cancel</Button><Button variant="primary" loading={busy} onClick={send}>Send report</Button></>}>
      {quoted && (
        <figure className="ksafe-quote">{t.name && <figcaption>{t.name}</figcaption>}<blockquote>{t.text!.trim().replace(/\n\s*\n+/g, "\n")}</blockquote></figure>
      )}
      <fieldset className="ksafe-set" aria-describedby={error ? `${id}-e` : undefined}>
        <legend>What's wrong?</legend>
        {REASONS.map((r, i) => (
          <label key={r.id} className="ksafe-opt">
            <input ref={i ? undefined : firstRef} type="radio" name={`${id}-why`} value={r.id} checked={reason === r.id} onChange={() => { setReason(r.id); setError(""); }} />
            <span>{r.label}</span>
          </label>
        ))}
      </fieldset>
      {reason === "threat" && <p className="ksafe-now"><Icon name="alert" size={16} sw={1.75} /><span>If someone is in danger now, call your local emergency number first.</span></p>}
      <label className="ksafe-label" htmlFor={`${id}-n`}>{mustSay ? "What happened?" : "Anything else we should know? (optional)"}</label>
      <textarea ref={noteRef} id={`${id}-n`} className="ksafe-note" rows={3} maxLength={2000} value={note} onChange={(e) => { setNote(e.target.value); setError(""); }} />
      {t.workspaceId && (
        <label className="ksafe-opt" data-check="">
          <input type="checkbox" checked={onlyKanbo} onChange={(e) => setOnlyKanbo(e.target.checked)} />
          <span>Send it to Kanbo only<small>For when it's about someone who runs the workspace.</small></span>
        </label>
      )}
      {error ? <p id={`${id}-e`} className="ksafe-err" role="alert">{error}</p>
        : <p className="ksafe-who">{team ? `${where}'s owner and admins and Kanbo's team see ${it}, with your name on it.` : `Only Kanbo's team sees ${it}, with your name on it.`}{told(team ? ", even if they're one of them" : "")}</p>}
    </Sheet>
  );
}

function Block({ open, n, id, name }: { open: boolean; n: number; id: string; name: string }) {
  const toast = useToast(), first = firstOf(name) || "them";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try { await block(id); toast.success(`${first} is blocked`); endAsk(n); } catch (e) { setError(said(e)); setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={endAsk} label={`Block ${name}`} title={`Block ${name}?`} width={440}
      footer={<><Button variant="ghost" onClick={endAsk}>Cancel</Button><Button variant="danger" loading={busy} onClick={go}>Block {first}</Button></>}>
      <p className="ksafe-p">{`From now on their comments, mentions and kudos don't reach you: not in your Inbox, by email or on your ${inHand()}. Where you work on the same thing, their comments are folded away.`}</p>
      <p className="ksafe-p">Tasks they assign to you and approvals they ask you for still arrive, as that's work you share.</p>
      <p className="ksafe-p">{first === "them" ? "They aren't" : `${first} isn't`} told. You can undo this in Settings, under Account.</p>
      {error && <p className="ksafe-err" role="alert">{error}</p>}
    </Sheet>
  );
}
