/* ============================================================
   KANBO — Email in Kanbo in the Inbox (0060).                     [email]
   The sentences for the five email kinds (task_title is always the
   task's own title, never an email's subject), and "Confirm your
   emailed reply": the held text (visible only to you) with Post and
   Discard (email_decide_reply). The card only mounts while the gate
   is on, so nothing is asked of the server otherwise.
   ============================================================ */
import { useEffect, useState, type ReactNode } from "react";
import { Button, Icon } from "../primitives";
import type { Activity, ActivityKind } from "../../data/types";
import { EMAIL_ACTIVITY_KINDS } from "../../lib/emailContract";
import { EmailError, EMAIL_COPY, decideHeldReply, loadTaskEmail } from "../../lib/emailInKanbo";
import "./emailInbox.css";

export const isEmailKind = (k: ActivityKind): boolean => (EMAIL_ACTIVITY_KINDS as readonly string[]).includes(k);

/** The Inbox line for an email item, or null for any other kind. */
export function emailSay(a: Pick<Activity, "kind" | "detail" | "meta" | "taskTitle">): ReactNode {
  const title = <strong>{a.taskTitle || "a task"}</strong>;
  const detail = a.detail?.trim() || "";
  switch (a.kind) {
    case "email": return <><strong>{detail || "Someone"}</strong> replied by email on {title}</>;
    case "email_held": return <>An email from <strong>{detail || "someone"}</strong> is waiting on {title}</>;
    case "email_reply_held": return <>Confirm your emailed reply on {title}</>;
    case "email_failed": {
      const to = <strong>{detail || "someone"}</strong>;
      return a.meta?.failure === "bounced" || a.meta?.failure === "complained"
        ? <>Your email to {to} about {title} couldn't be delivered.</>
        : <>Your email to {to} about {title} couldn't be sent. Open the task to retry.</>;
    }
    case "email_dropped": {
      const quoted = <>“{a.taskTitle || "a task"}”</>;
      switch (a.meta?.reason ?? (detail as NonNullable<Activity["meta"]>["reason"])) {
        case "not_your_address": return <>An email {a.meta?.from ? <>from <strong>{a.meta.from}</strong> </> : null}to your Kanbo address wasn't added: it isn't one of your addresses. Add it in Settings › Email.</>;
        case "unconfirmed": return <>An email to Kanbo wasn't added: Kanbo couldn't confirm it came from you.</>;
        case "cant_see_task": return <>Your reply to {quoted} wasn't added: you can't see that task any more.</>;
        case "cant_comment": return <>Your reply to {quoted} wasn't added: you can view that task but not comment on it.</>;
        case "old_address": return <>Someone emailed your old Kanbo address. It no longer works; your address is in Settings › Email.</>;
        case "too_many": return <>Some emails to Kanbo weren't added today: you reached the daily limit.</>;
        case "empty": return <>Your reply to {quoted} wasn't added: it had no new text.</>;
        case "place_unavailable": return <>An email went to Personal: you can't add tasks to your chosen project any more.</>;
        default: return <>An email to Kanbo wasn't added.</>;
      }
    }
    default: return null;
  }
}

type Held = { state: "loading" } | { state: "ready"; text: string } | { state: "gone" } | { state: "done"; posted: boolean } | { state: "error"; message: string };

/** "Confirm your emailed reply": the held text, Post or Discard. */
export function HeldReplyCard({ messageId, onDecided }: { messageId: string; onDecided?: (posted: boolean) => void }) {
  const [held, setHeld] = useState<Held>({ state: "loading" });
  const [busy, setBusy] = useState<"post" | "discard" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadTaskEmail(messageId).then(
      (row) => { if (live) setHeld(row && row.kind === "reply" && row.status === "held" ? { state: "ready", text: row.body_text ?? "" } : { state: "gone" }); },
      (e) => { if (live) setHeld({ state: "error", message: e instanceof EmailError ? e.message : EMAIL_COPY.failed }); },
    );
    return () => { live = false; };
  }, [messageId]);

  const decide = async (post: boolean) => {
    if (busy) return;
    setBusy(post ? "post" : "discard"); setProblem(null);
    try {
      const r = await decideHeldReply(messageId, post);
      setHeld({ state: "done", posted: r.status === "posted" });
      onDecided?.(r.status === "posted");
    } catch (e) {
      setProblem(e instanceof EmailError ? (e.code === "not authorized" && post ? "You can't comment on that task any more. You can still discard the reply." : e.message) : EMAIL_COPY.failed);
    } finally { setBusy(null); }
  };

  // the Inbox's own keys (J, K, E…) stay out of the card
  return (
    <div className="kemr" onKeyDown={(e) => e.stopPropagation()}>
      {held.state === "loading" && <span className="kskel kemr-skel" role="status"><span className="sr-only">Getting your reply…</span></span>}
      {held.state === "gone" && <p className="kemr-note">This reply has already been posted or discarded.</p>}
      {held.state === "error" && <p className="kemr-note" role="alert">{held.message}</p>}
      {held.state === "done" && (
        <p className="kemr-note" role="status"><Icon name="check" size={12} sw={2} />{held.posted ? "Posted as your comment." : "Discarded."}</p>
      )}
      {held.state === "ready" && (
        <>
          <p className="kemr-note">Kanbo couldn't confirm this email came from you, so it wasn't added yet.</p>
          <blockquote className="kemr-text">{held.text || "(no text)"}</blockquote>
          {problem && <p className="kemr-err" role="alert"><Icon name="alert" size={12} sw={2} />{problem}</p>}
          <div className="kemr-acts">
            <Button size="sm" variant="ghost" loading={busy === "discard"} disabled={!!busy} onClick={() => { void decide(false); }}>Discard</Button>
            <Button size="sm" variant="primary" loading={busy === "post"} disabled={!!busy} onClick={() => { void decide(true); }}>Post</Button>
          </div>
        </>
      )}
    </div>
  );
}
