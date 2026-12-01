/* ============================================================
   KANBO — the task panel's email composer (0060).                 [email]
   To and Cc as chips, Subject (a new conversation only), and the text.
   Plain text only. Checked here as the server checks it (1–10
   recipients, ADDR_RE, subject 1–200, text 1–10 000); the server's own
   answers (fields) show under the field they're about.
   ============================================================ */
import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { Button, Icon } from "../primitives";
import { EMAIL_LIMITS, validAddress, type EmailField } from "../../lib/emailContract";

export interface EmailDraft { to: string[]; cc: string[]; subject: string; body: string }

export interface EmailComposerProps {
  /** a new conversation (asks for a subject) or a reply in one */
  mode: "new" | "reply";
  /** the conversation's subject, for a reply ("Re: …" is added by Kanbo) */
  subject?: string;
  initialTo?: string[];
  initialCc?: string[];
  /** people who joined by cc: offered, never prefilled */
  offered?: string[];
  sending?: boolean;
  /** the server's answer: per field, or one sentence */
  fieldErrors?: Partial<Record<EmailField, string>>;
  error?: string | null;
  onSend: (draft: EmailDraft) => void;
  onCancel: () => void;
}

const SPLIT_RE = /[\s,;]+/;
const lc = (s: string) => s.trim().toLowerCase().replace(/^<|>$/g, "");

/** "Ann <ann@x.com>, bo@y.com; cy@z.com" → the addresses in it */
export function splitAddresses(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/<([^<>\s]+)>/g)) out.push(lc(m[1]));
  const rest = text.replace(/[^,;<>]*<[^<>]*>/g, " ");
  for (const part of rest.split(SPLIT_RE)) if (part.trim()) out.push(lc(part));
  return out;
}

function ChipField({ id, label, chips, onChange, offered = [], error, disabled, describedBy }: {
  id: string; label: string; chips: string[]; onChange: (next: string[]) => void; offered?: string[];
  error?: string; disabled?: boolean; describedBy?: string;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const add = (raw: string) => {
    const next = [...chips];
    for (const a of splitAddresses(raw)) if (a && !next.includes(a)) next.push(a);
    if (next.length !== chips.length) onChange(next);
  };
  const commit = () => { if (text.trim()) { add(text); setText(""); } };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === "Enter" || e.key === "," || e.key === ";" || e.key === "Tab") && text.trim()) {
      if (e.key !== "Tab") e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && !text && chips.length) onChange(chips.slice(0, -1));
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const t = e.clipboardData.getData("text");
    if (SPLIT_RE.test(t.trim()) || t.includes("<")) { e.preventDefault(); add(text + " " + t); setText(""); }
  };
  const errId = `${id}-err`;
  const extra = offered.filter((a) => !chips.includes(a));
  return (
    <div className="ktem-field">
      <label className="ktem-label" htmlFor={id}>{label}</label>
      <div className="ktem-chips" data-invalid={error ? true : undefined} onClick={() => inputRef.current?.focus()}>
        {chips.map((a) => (
          <span key={a} className="ktem-chip" data-bad={!validAddress(a) || undefined}>
            <span className="ktem-chip-text">{a}</span>
            <button type="button" className="ktem-chip-x" aria-label={`Remove ${a}`} disabled={disabled}
              onClick={(e) => { e.stopPropagation(); onChange(chips.filter((x) => x !== a)); }}>
              <Icon name="x" size={12} sw={2} />
            </button>
          </span>
        ))}
        <input ref={inputRef} id={id} className="ktem-chip-input" type="email" inputMode="email" autoComplete="off" spellCheck={false}
          multiple value={text} disabled={disabled} aria-invalid={error ? true : undefined}
          aria-describedby={[error ? errId : "", describedBy ?? ""].filter(Boolean).join(" ") || undefined}
          placeholder={chips.length ? "" : "name@example.com"}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;]\s*$/.test(v) || /\s$/.test(v)) { add(v); setText(""); } else setText(v);
          }}
          onKeyDown={onKey} onPaste={onPaste} onBlur={commit} />
      </div>
      {extra.length > 0 && (
        <div className="ktem-offer" aria-label={`Also in this conversation (${label})`}>
          {extra.map((a) => (
            <button key={a} type="button" className="ktem-offer-chip" disabled={disabled} onClick={() => onChange([...chips, a])}
              aria-label={`Add ${a} (joined by cc)`}>
              <Icon name="plus" size={12} sw={2} />{a}<span className="ktem-flag">joined by cc</span>
            </button>
          ))}
        </div>
      )}
      {error && <p id={errId} className="ktem-ferr" role="alert"><Icon name="alert" size={12} sw={2} />{error}</p>}
    </div>
  );
}

/** What's wrong with a draft, per field (empty = fine). */
export function checkDraft(d: EmailDraft, mode: "new" | "reply"): Partial<Record<EmailField, string>> {
  const out: Partial<Record<EmailField, string>> = {};
  const bad = [...d.to, ...d.cc].find((a) => !validAddress(a));
  if (!d.to.length) out.to = "Add at least one address.";
  else if (bad && d.to.includes(bad)) out.to = `${bad} isn't an email address Kanbo can send to.`;
  if (!out.to && bad && d.cc.includes(bad)) out.cc = `${bad} isn't an email address Kanbo can send to.`;
  if (d.to.length + d.cc.length > EMAIL_LIMITS.recipients) out.cc = `Up to ${EMAIL_LIMITS.recipients} people in all.`;
  if (mode === "new") {
    const s = d.subject.trim();
    if (!s) out.subject = "Add a subject.";
    else if (s.length > EMAIL_LIMITS.subject) out.subject = `Keep the subject under ${EMAIL_LIMITS.subject} characters.`;
  }
  const b = d.body.trim();
  if (!b) out.body = "Write something to send.";
  else if (b.length > EMAIL_LIMITS.body) out.body = `That's too long: up to ${EMAIL_LIMITS.body.toLocaleString("en-GB")} characters.`;
  return out;
}

export function EmailComposer({ mode, subject, initialTo = [], initialCc = [], offered = [], sending, fieldErrors = {}, error, onSend, onCancel }: EmailComposerProps) {
  const ids = "ktem" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [to, setTo] = useState<string[]>(initialTo);
  const [cc, setCc] = useState<string[]>(initialCc);
  const [subj, setSubj] = useState("");
  const [body, setBody] = useState("");
  const [tried, setTried] = useState(false);
  const firstRef = useRef<HTMLElement | null>(null);
  const [local, setLocal] = useState<Partial<Record<EmailField, string>>>({});

  useEffect(() => {
    // a reply starts in the text; a new email in To
    const el = document.getElementById(mode === "reply" && initialTo.length ? `${ids}-body` : `${ids}-to`);
    el?.focus();
    firstRef.current = el;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draft = (): EmailDraft => {
    // text still in a chip field counts (as if Enter had been pressed)
    const pending = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
    const plus = (xs: string[], t: string) => [...new Set([...xs, ...splitAddresses(t)])];
    return { to: plus(to, pending(`${ids}-to`)), cc: plus(cc, pending(`${ids}-cc`)), subject: subj, body };
  };
  const send = () => {
    const d = draft();
    setTo(d.to); setCc(d.cc);
    const problems = checkDraft(d, mode);
    setTried(true);
    setLocal(problems);
    if (Object.keys(problems).length) {
      const first = (["to", "cc", "subject", "body"] as const).find((k) => problems[k]);
      if (first) document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    onSend({ ...d, subject: d.subject.trim(), body: d.body });
  };
  const errs = { ...(tried ? local : {}), ...fieldErrors };
  const noteId = `${ids}-note`;

  return (
    <form className="ktem-compose" aria-label={mode === "new" ? "Email someone" : `Reply: ${subject ?? ""}`} noValidate
      onSubmit={(e) => { e.preventDefault(); send(); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!sending) onCancel(); }
        else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
      }}>
      {mode === "reply" && subject && <p className="ktem-compose-re">Re: {subject}</p>}
      <ChipField id={`${ids}-to`} label="To" chips={to} onChange={(x) => { setTo(x); setLocal((l) => ({ ...l, to: undefined })); }}
        error={errs.to} disabled={sending} offered={mode === "reply" ? offered : []} />
      <ChipField id={`${ids}-cc`} label="Cc" chips={cc} onChange={(x) => { setCc(x); setLocal((l) => ({ ...l, cc: undefined })); }}
        error={errs.cc} disabled={sending} />
      {mode === "new" && (
        <div className="ktem-field">
          <label className="ktem-label" htmlFor={`${ids}-subject`}>Subject</label>
          <input id={`${ids}-subject`} className="ktem-subject" type="text" maxLength={EMAIL_LIMITS.subject + 20} value={subj} disabled={sending}
            aria-invalid={errs.subject ? true : undefined} aria-describedby={errs.subject ? `${ids}-subject-err` : undefined}
            onChange={(e) => { setSubj(e.target.value); setLocal((l) => ({ ...l, subject: undefined })); }} />
          {errs.subject && <p id={`${ids}-subject-err`} className="ktem-ferr" role="alert"><Icon name="alert" size={12} sw={2} />{errs.subject}</p>}
        </div>
      )}
      <div className="ktem-field">
        <label className="ktem-label sr-only" htmlFor={`${ids}-body`}>Message</label>
        <textarea id={`${ids}-body`} className="ktd-textarea ktem-body-input" rows={5} value={body} disabled={sending} placeholder="Write your email…"
          aria-invalid={errs.body ? true : undefined} aria-describedby={[errs.body ? `${ids}-body-err` : "", noteId].filter(Boolean).join(" ")}
          onChange={(e) => { setBody(e.target.value); setLocal((l) => ({ ...l, body: undefined })); }} />
        {errs.body && <p id={`${ids}-body-err`} className="ktem-ferr" role="alert"><Icon name="alert" size={12} sw={2} />{errs.body}</p>}
      </div>
      <p id={noteId} className="ktem-note">Sent from you via Kanbo. Replies come back to this task, and everyone who can see this task can read them.</p>
      {error && <p className="ktem-err" role="alert"><Icon name="alert" size={14} sw={2} />{error}</p>}
      <div className="ktem-compose-acts">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={sending}>Cancel</Button>
        <Button type="submit" size="sm" variant="primary" icon="send" kbd="⌘↵" loading={sending}>Send</Button>
      </div>
    </form>
  );
}
