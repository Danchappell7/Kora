/* ============================================================
   KANBO — the task panel's email cards (0060).                    [email]
   "Made from an email" (kind original) and one conversation: its
   subject, who's in it, and its messages oldest first — sent ones with
   their status, replies (with a badge when Kanbo couldn't confirm the
   sender), and held ones collapsed until someone who can comment adds
   or deletes them. Text only: Kanbo never renders email HTML.
   ============================================================ */
import { useState, type ReactNode } from "react";
import { Button, Icon, Pill } from "../primitives";
import type { Attachment } from "../../data/types";
import type { EmailConversation, HeldReason, SkipReason, TaskEmail } from "../../lib/emailContract";

export const HELD_WHY: Record<HeldReason, string> = {
  stranger: "It's from someone who isn't in this conversation.",
  failed_checks: "It failed the sender checks, so it may not be from who it says.",
  unconfirmed: "Kanbo couldn't confirm who sent it.",
  looks_automated: "It looks like an automatic or bulk email.",
  no_access: "It's from someone in Kanbo who can't see this task.",
};
const SKIP_WHY: Record<SkipReason, string> = {
  too_big: "too big", too_many: "too many files", blocked: "file type not allowed", logo: "logo",
  failed: "couldn't be copied", unconfirmed: "sender not confirmed", budget: "daily limit reached",
};

export const emailWhen = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const who = (m: Pick<TaskEmail, "from_name" | "from_address">) => m.from_name?.trim() || m.from_address || "Someone";

export type FileRef = Pick<Attachment, "id" | "name" | "url">;

/** The text, six lines until "Show all". */
function EmailBody({ text, truncated }: { text: string | null; truncated?: boolean }) {
  const [all, setAll] = useState(false);
  if (!text) return null;
  const long = text.split("\n").length > 6 || text.length > 420;
  return (
    <div className="ktem-text-wrap">
      <p className="ktem-text" data-clamp={long && !all ? true : undefined}>{text}</p>
      {truncated && (all || !long) && <p className="ktem-quiet">The email was longer: the rest was cut.</p>}
      {long && <button type="button" className="ktd-act ktem-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Show less" : "Show all"}</button>}
    </div>
  );
}

/** The files an email brought, and the ones it didn't. */
function EmailFiles({ m, files }: { m: TaskEmail; files: FileRef[] }) {
  const mine = m.attachment_ids.map((id) => files.find((f) => f.id === id)).filter((f): f is FileRef => !!f);
  const skipped = m.skipped_attachments.filter((s) => s.reason !== "logo");
  if (!mine.length && !skipped.length && !m.attachments_pending) return null;
  return (
    <div className="ktem-files">
      {mine.map((f) => (
        <a key={f.id} className="ktem-file" href={f.url} target="_blank" rel="noreferrer" title={`${f.name}, from ${m.from_address ?? "the email"}`}>
          <Icon name="folder" size={12} sw={1.75} /><span className="ktem-file-name">{f.name}</span>
          <span className="ktem-quiet">from {m.from_address ?? "the email"}</span>
        </a>
      ))}
      {m.attachments_pending && <span className="ktem-quiet" role="status">Attachments on their way…</span>}
      {skipped.length > 0 && (
        <p className="ktem-quiet">Not added: {skipped.map((s) => `${s.name} (${SKIP_WHY[s.reason] ?? "not added"})`).join(", ")}.</p>
      )}
    </div>
  );
}

const Unconfirmed = () => <Pill tone="warn" icon="alert" title="Kanbo couldn't confirm this email came from the address it shows">Couldn't confirm the sender</Pill>;

/** "Made from an email": the email a task was made from. */
export function OriginalCard({ m, files }: { m: TaskEmail; files: FileRef[] }) {
  return (
    <article className="ktem-card" data-kind="original" aria-label="Made from an email">
      <header className="ktem-card-head">
        <Icon name="mail" size={14} sw={1.75} />
        <span className="ktem-card-title">Made from an email</span>
        {m.verified === false && <Unconfirmed />}
      </header>
      <dl className="ktem-meta">
        <dt>From</dt><dd>{m.from_name ? <>{m.from_name} <span className="ktem-quiet">{m.from_address}</span></> : m.from_address}</dd>
        {m.to_addresses.length > 0 && <><dt>To</dt><dd>{m.to_addresses.join(", ")}</dd></>}
        <dt>Date</dt><dd>{emailWhen(m.created_at)}</dd>
        {m.subject && <><dt>Subject</dt><dd>{m.subject}</dd></>}
      </dl>
      <EmailBody text={m.body_text} truncated={m.body_truncated} />
      <EmailFiles m={m} files={files} />
    </article>
  );
}

export interface ConversationActions {
  canDecideHeld: boolean;
  canSend: boolean;
  canDelete: (m: TaskEmail) => boolean;
  canRetry: (m: TaskEmail) => boolean;
  busy: string | null;
  onReply: () => void;
  onAccept: (m: TaskEmail) => void;
  onDropHeld: (m: TaskEmail) => void;
  onDelete: (m: TaskEmail) => void;
  onRetry: (m: TaskEmail) => void;
}

const STATUS_CHIP: Partial<Record<TaskEmail["status"], ReactNode>> = {
  sending: <Pill tone="neutral" icon="clock">Sending</Pill>,
  sent: <Pill tone="ok" icon="check">Sent</Pill>,
  failed: <Pill tone="signal" icon="alert">Not sent</Pill>,
  bounced: <Pill tone="signal" icon="alert">Not delivered</Pill>,
};

/** One message in a conversation. */
function Message({ m, act, files }: { m: TaskEmail; act: ConversationActions; files: FileRef[] }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const busy = act.busy === m.id;
  const del = act.canDelete(m) && (
    <button type="button" className="ktd-act" data-tone="danger" aria-expanded={confirm} onClick={() => setConfirm(true)}>Delete</button>
  );
  const confirmBox = confirm && (
    <div className="ktem-confirm" role="group" aria-label="Delete this email"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setConfirm(false); } }}>
      <p className="ktem-confirm-text">Delete this email and its attachments from the task?</p>
      <div className="ktem-confirm-acts">
        <Button size="sm" variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
        <Button size="sm" variant="danger" loading={busy} onClick={() => act.onDelete(m)}>Delete</Button>
      </div>
    </div>
  );

  if (m.kind === "inbound" && m.status === "held") {
    const from = m.from_address || "someone";
    return (
      <li className="ktem-msg" data-held="true">
        <div className="ktem-msg-head">
          <Icon name="hourglass" size={14} sw={1.75} />
          <span className="ktem-msg-who">Waiting: email from <b>{from}</b></span>
          <span className="ktem-when">{emailWhen(m.created_at)}</span>
        </div>
        <p className="ktem-quiet">{m.held_reason ? HELD_WHY[m.held_reason] : "It's waiting for someone to check it."} It isn't part of the conversation until someone adds it.</p>
        {open && <EmailBody text={m.body_text} truncated={m.body_truncated} />}
        <div className="ktem-msg-acts">
          <button type="button" className="ktd-act" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Show"}</button>
          {act.canDecideHeld && <>
            <button type="button" className="ktd-act" disabled={busy} onClick={() => act.onAccept(m)}>Add to conversation</button>
            <button type="button" className="ktd-act" data-tone="danger" disabled={busy} onClick={() => act.onDropHeld(m)}>Delete</button>
          </>}
        </div>
      </li>
    );
  }

  const out = m.kind === "outbound";
  const recips = [m.to_addresses.join(", "), m.cc_addresses.length ? `cc ${m.cc_addresses.join(", ")}` : ""].filter(Boolean).join(" · ");
  return (
    <li className="ktem-msg" data-out={out || undefined}>
      <div className="ktem-msg-head">
        <Icon name={out ? "send" : "mail"} size={14} sw={1.75} />
        <span className="ktem-msg-who">
          {out
            ? <><b>{who(m)}</b> via Kanbo <span aria-hidden="true">→</span><span className="sr-only">to</span> {recips}</>
            : <><b>{who(m)}</b>{m.from_name && m.from_address && <span className="ktem-quiet"> {m.from_address}</span>}</>}
        </span>
        <span className="ktem-when">{emailWhen(m.sent_at ?? m.created_at)}</span>
      </div>
      {(out || m.verified === false) && (
        <div className="ktem-msg-marks">
          {out && STATUS_CHIP[m.status]}
          {!out && m.verified === false && <Unconfirmed />}
        </div>
      )}
      <EmailBody text={m.body_text} truncated={m.body_truncated} />
      {!out && <EmailFiles m={m} files={files} />}
      {(act.canRetry(m) || del) && (
        <div className="ktem-msg-acts">
          {act.canRetry(m) && <Button size="sm" variant="secondary" icon="refresh" loading={busy} onClick={() => act.onRetry(m)}>Retry</Button>}
          {del}
        </div>
      )}
      {confirmBox}
    </li>
  );
}

/** One conversation with people outside Kanbo. */
export function ConversationCard({ conv, messages, files, act }: { conv: EmailConversation; messages: TaskEmail[]; files: FileRef[]; act: ConversationActions }) {
  const people = [...new Set(conv.participants)];
  const joined = conv.auto_participants.filter((a) => !people.includes(a));
  const list = messages.filter((m) => m.conversation_id === conv.id && (m.kind === "outbound" || m.kind === "inbound"));
  return (
    <article className="ktem-card" data-kind="conversation" aria-label={`Email conversation: ${conv.subject}`}>
      <header className="ktem-card-head">
        <Icon name="mail" size={14} sw={1.75} />
        <span className="ktem-card-title">{conv.subject || "(no subject)"}</span>
      </header>
      {(people.length > 0 || joined.length > 0) && (
        <ul className="ktem-people" aria-label="People in this conversation">
          {people.map((a) => <li key={a} className="ktem-person">{a}</li>)}
          {joined.map((a) => <li key={a} className="ktem-person" data-auto="true">{a}<span className="ktem-flag">joined by cc</span></li>)}
        </ul>
      )}
      <ol className="ktem-msgs">
        {list.map((m) => <Message key={m.id} m={m} act={act} files={files} />)}
      </ol>
      {act.canSend && (
        <div className="ktem-conv-acts">
          <Button size="sm" variant="ghost" icon="send" onClick={act.onReply}>Reply</Button>
        </div>
      )}
    </article>
  );
}
