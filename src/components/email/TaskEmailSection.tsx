/* ============================================================
   KANBO — the task panel's Email section (0060, Email in Kanbo).  [email]
   TaskDetail mounts it only while the gate is on. On open it asks the
   server what you may do here (email_task_rights) and reads the
   thread (task_emails, email_conversations); any error and the section
   isn't shown. Hidden when you can't read the thread, or when there's
   nothing yet and you can't send (a business's owner still gets the
   one-line "it's off for this business" hint).
   Live: realtime INSERT/UPDATE for this task; deletions are removed
   locally after your own calls, and the thread reloads when the window
   comes back. Reports the comments that came by email (onViaEmail).
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, Icon } from "../primitives";
import { useOptionalToast } from "../rituals/shared";
import {
  EmailError, EMAIL_COPY, decideHeldEmail, deleteTaskEmail, fetchEmailAttachments, getTaskEmailRights, loadTaskEmails,
  newRequestId, replyPrefill, sendTaskEmail, subscribeTaskEmails, viaEmailCommentIds, type TaskEmailThread,
} from "../../lib/emailInKanbo";
import type { EmailField, TaskEmail, TaskEmailRights } from "../../lib/emailContract";
import { EmailComposer, type EmailDraft } from "./EmailComposer";
import { ConversationCard, OriginalCard, type ConversationActions, type FileRef } from "./EmailThread";
import "./taskEmail.css";

export interface TaskEmailSectionProps {
  taskId: string;
  currentUserId: string;
  /** the task's files (attachment chips are labelled from these) */
  files?: FileRef[];
  /** the ids of comments that came by email ("via email") */
  onViaEmail?: (commentIds: Set<string>) => void;
  /** "Switch it on in Settings › Email" (a business's owner, when it's off there) */
  onOpenEmailSettings?: () => void;
}

type Compose = { conversationId: string | null; to: string[]; cc: string[]; offered: string[]; subject?: string; requestId: string };

const upsert = <T extends { id: string }>(xs: T[], row: T): T[] => {
  const i = xs.findIndex((x) => x.id === row.id);
  if (i < 0) return [...xs, row].sort((a, b) => String((a as { created_at?: string }).created_at ?? "").localeCompare(String((b as { created_at?: string }).created_at ?? "")));
  const next = xs.slice(); next[i] = row; return next;
};
const msgOf = (e: unknown) => (e instanceof EmailError ? e.message : EMAIL_COPY.failed);

export function TaskEmailSection({ taskId, currentUserId, files = [], onViaEmail, onOpenEmailSettings }: TaskEmailSectionProps) {
  const toast = useOptionalToast();
  const uid = "ktem" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [rights, setRights] = useState<TaskEmailRights | null>(null);
  const [thread, setThread] = useState<TaskEmailThread | null>(null);
  const [failed, setFailed] = useState(false);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<EmailField, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const alive = useRef(true);
  const viaRef = useRef(onViaEmail);
  viaRef.current = onViaEmail;

  const reload = useCallback(async (quiet = false) => {
    try {
      const t = await loadTaskEmails(taskId);
      if (alive.current) setThread(t);
    } catch { if (alive.current && !quiet) setFailed(true); }
  }, [taskId]);

  useEffect(() => {
    alive.current = true;
    setRights(null); setThread(null); setFailed(false); setCompose(null); setProblem(null);
    let off = () => {};
    let live = true;
    void getTaskEmailRights(taskId).then((r) => {
      if (!live) return;
      setRights(r);
      if (!r.canRead) return;
      void reload();
      off = subscribeTaskEmails(taskId, (ch) => {
        if (!live) return;
        setThread((t) => t && (ch.table === "task_emails"
          ? { ...t, messages: upsert(t.messages, ch.row) }
          : { ...t, conversations: upsert(t.conversations, ch.row) }));
      });
    });
    // deletions by others can't be filtered by task: catch up when the window comes back
    const back = () => { if (document.visibilityState !== "hidden") void reload(true); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      live = false;
      alive.current = false;
      off();
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [taskId, reload]);

  const messages = thread?.messages;
  useEffect(() => { if (messages) viaRef.current?.(viaEmailCommentIds(messages)); }, [messages]);

  const originals = useMemo(() => (messages ?? []).filter((m) => m.kind === "original"), [messages]);
  const conversations = useMemo(() => [...(thread?.conversations ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)), [thread]);

  if (!rights || !rights.canRead || failed || !thread) return null;
  const empty = !originals.length && !conversations.length;
  const ownerHint = rights.sendBlock === "business_off" && rights.isBusinessOwner;
  if (empty && !rights.canSend && !ownerHint && !compose) return null;

  const say = (msg: string, kind: "success" | "error" = "success") => {
    if (kind === "error") setProblem(msg);
    if (toast) { if (kind === "error") toast.error(msg); else toast.success(msg); }
  };
  const act = async (id: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(id); setProblem(null);
    try { await fn(); } catch (e) { if (alive.current) say(msgOf(e), "error"); }
    finally { if (alive.current) setBusy(null); }
  };
  const drop = (id: string) => setThread((t) => t && { ...t, messages: t.messages.filter((m) => m.id !== id) });
  const patch = (id: string, p: Partial<TaskEmail>) => setThread((t) => t && { ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, ...p } : m)) });

  const actions = (convSubject: string, convId: string): ConversationActions => ({
    canDecideHeld: rights.canDecideHeld,
    canSend: rights.canSend,
    busy,
    canDelete: (m) => m.kind !== "reply" && m.status !== "sending" && m.status !== "held"
      && (rights.canDeleteAny || (m.kind === "outbound" && m.sender_user_id === currentUserId)),
    canRetry: (m) => rights.canSend && m.kind === "outbound" && m.status === "failed" && m.sender_user_id === currentUserId && !!m.request_id,
    onReply: () => {
      const pre = replyPrefill(convId, thread.messages);
      const conv = thread.conversations.find((c) => c.id === convId);
      setSendError(null); setFieldErrors({});
      setCompose({ conversationId: convId, to: pre.to, cc: pre.cc, offered: conv?.auto_participants ?? [], subject: convSubject, requestId: newRequestId() });
    },
    onAccept: (m) => act(m.id, async () => {
      const r = await decideHeldEmail(m.id, true);
      patch(m.id, { status: "shown", held_reason: null, attachments_pending: r.attachmentsPending });
      if (r.attachmentsPending) void fetchEmailAttachments(m.id);
      say("Added to the conversation");
    }),
    onDropHeld: (m) => act(m.id, async () => { await decideHeldEmail(m.id, false); drop(m.id); say("Email deleted"); }),
    onDelete: (m) => act(m.id, async () => { await deleteTaskEmail(m.id); drop(m.id); say("Email deleted"); }),
    onRetry: (m) => act(m.id, async () => {
      patch(m.id, { status: "sending" });
      try {
        await sendTaskEmail({ taskId, conversationId: m.conversation_id, to: m.to_addresses, cc: m.cc_addresses,
          subject: m.subject ?? convSubject, body: m.body_text ?? "", requestId: m.request_id! });
        patch(m.id, { status: "sent" });
        say("Email sent");
      } catch (e) {
        patch(m.id, { status: "failed" });
        // the server checks the stored people again: someone may have left, lost the task or complained since
        const why = e instanceof EmailError && e.code === "invalid" ? e.fields.to ?? e.fields.cc : undefined;
        if (why) throw new EmailError("invalid", `${why.replace(/[.]$/, "")}. Write the email again without them.`, e instanceof EmailError ? e.fields : {});
        throw e;
      }
      finally { void reload(true); }
    }),
  });

  const send = async (d: EmailDraft) => {
    if (!compose || sending) return;
    setSending(true); setSendError(null); setFieldErrors({});
    try {
      await sendTaskEmail({ taskId, conversationId: compose.conversationId, to: d.to, cc: d.cc,
        subject: compose.conversationId ? null : d.subject, body: d.body, requestId: compose.requestId });
      if (!alive.current) return;
      setCompose(null);
      say("Email sent");
      void reload(true);
    } catch (e) {
      if (!alive.current) return;
      const err = e instanceof EmailError ? e : null;
      if (err?.code === "send_failed") {
        // the row is there as "failed": Retry it from the thread (same request, same content)
        setCompose(null);
        say(err.message, "error");
        void reload(true);
      } else if (err && Object.keys(err.fields).length) setFieldErrors(err.fields);
      else setSendError(msgOf(e));
    } finally { if (alive.current) setSending(false); }
  };

  const startNew = () => { setSendError(null); setFieldErrors({}); setCompose({ conversationId: null, to: [], cc: [], offered: [], requestId: newRequestId() }); };
  const count = originals.length + conversations.length;
  const composer = compose && (
    <EmailComposer key={compose.requestId} mode={compose.conversationId ? "reply" : "new"} subject={compose.subject}
      initialTo={compose.to} initialCc={compose.cc} offered={compose.offered} sending={sending}
      fieldErrors={fieldErrors} error={sendError} onSend={(d) => { void send(d); }} onCancel={() => setCompose(null)} />
  );

  return (
    <section className="ktd-sec ktem" aria-labelledby={`${uid}-h`}>
      <div className="ksection">
        <h3 className="ksection-title" id={`${uid}-h`}>Email{count > 0 && <span className="ksection-count">{count}</span>}</h3>
        {rights.canSend && !compose && (
          <div className="ksection-action">
            <Button variant="ghost" size="sm" icon="plus" onClick={startNew} style={{ color: "var(--ink-2)" }}>Email someone</Button>
          </div>
        )}
      </div>
      {compose && !compose.conversationId && composer}
      {originals.map((m) => <OriginalCard key={m.id} m={m} files={files} />)}
      {conversations.map((c) => (
        <div key={c.id} className="ktem-conv-wrap">
          <ConversationCard conv={c} messages={thread.messages} files={files} act={actions(c.subject, c.id)} />
          {compose?.conversationId === c.id && composer}
        </div>
      ))}
      {rights.sendBlock === "business_off" && (
        <p className="ktem-quiet ktem-off">
          <Icon name="lock" size={12} sw={1.75} />
          <span>Emailing people outside Kanbo is off for this business.
            {rights.isBusinessOwner && <> {onOpenEmailSettings
              ? <button type="button" className="ktem-link" onClick={onOpenEmailSettings}>Switch it on in Settings › Email</button>
              : "Switch it on in Settings › Email."}</>}
          </span>
        </p>
      )}
      {problem && !toast && <p className="ktem-err" role="alert"><Icon name="alert" size={14} sw={2} />{problem}</p>}
    </section>
  );
}
