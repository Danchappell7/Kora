/* ============================================================
   KANBO CRM — the outbox: what's waiting, what went, what didn't,
   and drafts kept on this device. Anything waiting can be stopped.
   ============================================================ */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CrmNotice, Id, OutboxItem } from "../../../../supabase/functions/_shared/crm/types";
import { SEND_LIMITS } from "../../../../supabase/functions/_shared/crm/sequence";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { RecordChip, Skeleton, useConfirm } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { dock, dropDraft, mailChanged, onMailChange, putAway, saveDraft, useDrafts, usePutAway, type Draft } from "./drafts";
import { errorText, mayWith, outboxState, plural, sentToday, whenLabel } from "./lib";
import { needsReconnect, Notice, sendingMailboxes, signatureFor } from "./parts";
import { htmlToText } from "./rich";
import { peopleObjectId, plainTokens, writingTokens } from "./tokens";
import { Button, EmptyState, Icon, IconButton, Meter, Pill, Segmented } from "./ui";

/** Outbox rows, kept fresh: after every change, and every so often while something is due. */
export function useOutbox(q: { mine?: boolean; recordId?: Id; limit?: number }) {
  const side = useSide<OutboxItem[]>(`outbox:${q.mine ? "mine" : "all"}:${q.recordId ?? ""}`, (b) => b.outbox(q), { what: "automation" });
  const { reload } = side;
  useEffect(() => onMailChange(reload), [reload]);
  const due = !!side.data?.some((o) => o.status === "sending" || (o.status === "queued" && Date.parse(o.sendAt) < Date.now() + 120_000));
  useEffect(() => { if (!due) return; const t = window.setInterval(() => { if (document.visibilityState === "visible") reload(); }, 15_000); return () => window.clearInterval(t); }, [due, reload]);
  return side;
}
export function useOutboxActions(side: ReturnType<typeof useOutbox>) {
  const crm = useCrm();
  const toast = useToast();
  const put = (ids: Id[], p: Partial<OutboxItem>) => side.set((d) => d?.map((o) => (ids.includes(o.id) ? { ...o, ...p } : o)));
  const cancel = async (items: OutboxItem[]) => {
    put(items.map((o) => o.id), { status: "cancelled" });
    const failed = (await Promise.allSettled(items.map((o) => crm.backend.cancelEmail(o.id)))).filter((r): r is PromiseRejectedResult => r.status === "rejected");
    mailChanged();
    if (failed.length) toast.error(errorText(failed[0].reason, `${plural(failed.length, "email")} had already gone.`));
    else toast.success(items.length === 1 ? "Stopped. That email won't go." : `Stopped. Those ${items.length} emails won't go.`);
  };
  const retry = async (o: OutboxItem) => {
    put([o.id], { status: "queued", error: null, sendAt: new Date().toISOString() });
    try { await crm.backend.retryEmail(o.id); toast.success("Trying again"); }
    catch (e) { toast.error(errorText(e, "That didn't go through. Try again.")); }
    mailChanged();
  };
  return { cancel, retry };
}

const KIND = { single: null, mass: "One each", sequence: "Sequence" } as const;
export function OutboxRow({ o, onCancel, onRetry, onEdit, onAway, hideRecord }: { o: OutboxItem; /** missing: it isn't theirs to stop */ onCancel?(): void; onRetry?(): void; onEdit?(): void; /** a failed one that's been dealt with leaves the list */ onAway?(): void; hideRecord?: boolean }) {
  const st = outboxState(o);
  const waiting = o.status === "queued";
  return (
    <li className="kce-out">
      <span className="kce-out-main">
        <span className="kce-out-to">{o.to.join(", ")}{o.cc.length > 0 && <span className="kce-quiet"> cc {o.cc.join(", ")}</span>}</span>
        <span className="kce-out-subject">{!!o.attachments?.length && <span className="kce-out-files" title={o.attachments.map((f) => f.name).join(", ")}><Icon name="paperclip" size={11} /><span className="sr-only">{plural(o.attachments.length, "file")}</span></span>}{o.subject || "(no subject)"}</span>
        {o.status === "failed" && o.error && <span className="kce-out-error">{o.error}{needsReconnect(o.error) && <> <a href="/mail" target="_blank" rel="noopener">Open Kanbo Mail</a></>}</span>}
      </span>
      {!hideRecord && o.recordId && <RecordChip id={o.recordId} size="sm" />}
      {KIND[o.kind] && <span className="kce-quiet">{KIND[o.kind]}</span>}
      <span className="kce-num kce-out-when">{o.status === "sent" ? whenLabel(o.sentAt ?? o.sendAt) : whenLabel(o.sendAt)}</span>
      <Pill tone={st.tone}>{st.label}</Pill>
      <span className="kce-out-acts">
        {waiting && onEdit && <IconButton size="sm" icon="pen" label="Stop it and edit" onClick={onEdit} />}
        {waiting && onCancel && <Button size="sm" onClick={onCancel}>Cancel</Button>}
        {o.status === "failed" && onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
        {o.status === "failed" && onEdit && <IconButton size="sm" icon="pen" label="Edit and send again" onClick={onEdit} />}
        {o.status === "failed" && onAway && <IconButton size="sm" icon="x" label="Take off this list" onClick={onAway} />}
      </span>
    </li>
  );
}

/** Why my automatic email isn't moving, when it isn't: Gmail won't take more for now, or the mailbox has lost its connection. */
export function HeldUp({ from }: { /** only what goes from these mailboxes */ from?: Set<Id> }) {
  const crm = useCrm();
  const items = useOutbox({ mine: true, limit: 300 }).data;
  const waiting = (items ?? []).filter((o) => o.kind !== "single" && o.status === "queued" && (!from || from.has(o.mailboxId)));
  const some = waiting.length > 0;
  const notices = useSide<CrmNotice[]>(some ? "email-held-up" : "email-held-up:none", (b) => (some ? b.notices({ limit: 100 }) : Promise.resolve([])), { what: "automation" });
  return <>{sendingMailboxes(crm).map((b) => {
    const due = waiting.filter((o) => o.mailboxId === b.id).map((o) => o.sendAt).sort()[0];
    if (!due) return null;
    if (needsReconnect(b.error)) return <Notice key={b.id} tone="warn">Emails from {b.address} are waiting: Kanbo lost its connection to it. <a href="/mail" target="_blank" rel="noopener">Connect it again in Kanbo Mail</a> and they carry on within the hour.</Notice>;
    // the notice its owner got when Gmail said no, until one has gone since
    const told = (notices.data ?? []).filter((n) => n.kind === "sequence" && n.link === "/crm/emails/outbox" && n.title.includes(b.address)).map((n) => n.createdAt).sort().pop();
    if (!told || Date.now() - Date.parse(told) > 86_400_000 || (items ?? []).some((o) => o.mailboxId === b.id && o.kind !== "single" && !!o.sentAt && Date.parse(o.sentAt) > Date.parse(told))) return null;
    return <Notice key={b.id} tone="warn">Gmail isn't accepting more email from {b.address} just now, so {plural(waiting.filter((o) => o.mailboxId === b.id).length, "email is", "emails are")} waiting. Kanbo tries again {Date.parse(due) > Date.now() + 60_000 ? whenLabel(due) : "in a moment"}, and they carry on by themselves.</Notice>;
  })}</>;
}

type Show = "waiting" | "failed" | "sent" | "drafts";
export function Outbox() {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const confirm = useConfirm();
  const [mine, setMine] = useState(true);
  const side = useOutbox({ mine, limit: 300 });
  const { cancel, retry } = useOutboxActions(side);
  const scope = `${crm.workspaceId}:${crm.me.id}`;
  const drafts = useDrafts(scope);
  const defs = useMemo(() => writingTokens(crm, peopleObjectId(crm)), [crm]);
  const away = usePutAway();
  const items = useMemo(() => side.data ?? [], [side.data]);
  const groups = useMemo(() => ({
    waiting: items.filter((o) => o.status === "queued" || o.status === "sending").sort((a, b) => a.sendAt.localeCompare(b.sendAt)),
    failed: items.filter((o) => o.status === "failed" && !away.has(o.id)).sort((a, b) => b.sendAt.localeCompare(a.sendAt)),
    sent: items.filter((o) => o.status === "sent" || o.status === "cancelled").sort((a, b) => (b.sentAt ?? b.sendAt).localeCompare(a.sentAt ?? a.sendAt)),
  }), [items, away]);
  const [picked, setPicked] = useState<Show | null>(null);
  const show: Show = picked ?? (groups.failed.length ? "failed" : groups.waiting.length || !drafts.length ? "waiting" : "drafts");

  const edit = useCallback(async (o: OutboxItem) => {
    if (o.status === "queued") { try { await crm.backend.cancelEmail(o.id); } catch (e) { toast.error(errorText(e, "That email had already gone.")); mailChanged(); return; } }
    mailChanged();
    // an answer went into the queue with its signature above the earlier email: it isn't signed a second time
    const box = crm.mailboxes.find((m) => m.id === o.mailboxId), sig = box ? signatureFor(box) : null, words = sig ? (sig.html ? htmlToText(sig.html) : sig.text).trim() : "", signed = !!words && o.body.includes(words);
    const addr = (xs: string[]) => xs.map((email) => ({ email, name: "", recordId: null }));
    const d: Draft = { id: `edit-${o.id}`, key: `edit:${o.id}`, scope, mailboxId: o.mailboxId, mode: "one", to: addr(o.to), cc: addr(o.cc), bcc: addr(o.bcc), recordIds: o.recordId ? [o.recordId] : [], leftOut: [], subject: o.subject, body: o.body, threadId: o.threadId, updatedAt: Date.now(),
      ...(o.html ? { html: o.html } : {}), ...(o.attachments?.length ? { attachments: o.attachments, filesAt: Date.parse(o.createdAt) || Date.now() } : {}), ...(o.fromAddress ? { fromAddress: o.fromAddress } : {}), ...(signed ? { signatureId: "" } : typeof o.signatureId === "string" ? { signatureId: o.signatureId } : {}) };
    if (o.status === "failed") putAway(o.id); // it's a draft again now
    dock.reopen(d, overlays.compose);
    // ... and off everyone's list, on every device
    if (o.status === "failed") crm.backend.cancelEmail(o.id).then(mailChanged, () => { /* it's off this device's list already */ });
  }, [crm.backend, crm.mailboxes, overlays.compose, scope, toast]);
  const cancelAll = async () => {
    const own = groups.waiting.filter((o) => o.status === "queued" && o.userId === crm.me.id);
    if (await confirm({ title: `Stop ${plural(own.length, "email")}?`, body: "None of them will go. People in a sequence stay where they are, and you can write to anyone again.", action: "Stop them", danger: true })) void cancel(own);
  };
  const boxes = sendingMailboxes(crm);
  const list = show === "drafts" ? [] : groups[show];

  return (
    <div className="kce-outbox">
      <div className="kce-bar">
        <Segmented<Show> ariaLabel="Show" value={show} onChange={setPicked} options={[
          { value: "waiting", label: `Waiting ${groups.waiting.length || ""}`.trim() }, { value: "failed", label: `Didn't send ${groups.failed.length || ""}`.trim() },
          { value: "sent", label: "Sent" }, { value: "drafts", label: `Drafts ${drafts.length || ""}`.trim() },
        ]} />
        {show !== "drafts" && <Segmented ariaLabel="Whose" value={mine ? "mine" : "all"} onChange={(v) => setMine(v === "mine")} options={[{ value: "mine", label: "Mine" }, { value: "all", label: "Everyone's" }]} />}
        <span className="kce-grow" />
        {show === "waiting" && groups.waiting.filter((o) => o.status === "queued" && o.userId === crm.me.id).length > 1 && <Button size="sm" variant="ghost" onClick={() => void cancelAll()}>Stop all mine</Button>}
      </div>
      {mine && boxes.length > 0 && show !== "drafts" && (
        <ul className="kce-limits">{boxes.map((b) => { const n = sentToday(items, b.id); return (
          <li key={b.id}><span>{b.address}</span><Meter value={n} max={SEND_LIMITS.perDay} width={96} tone={n >= SEND_LIMITS.perDay * 0.9 ? "warn" : "accent"} label={`${b.address}: ${n} of ${SEND_LIMITS.perDay} emails sent in the last day`} /><span className="kce-num">{n} of {SEND_LIMITS.perDay} today</span></li>); })}</ul>)}
      {show === "waiting" && <HeldUp />}
      {show === "drafts" ? (
        drafts.length ? <ul className="kce-outs">{drafts.map((d) => (
          <li key={d.id} className="kce-out">
            <button type="button" className="kce-out-main" onClick={() => dock.reopen(d, overlays.compose)}>
              <span className="kce-out-to">{d.mode === "each" ? `${plural(d.recordIds.length - d.leftOut.length, "person", "people")}, one each` : d.to.map((r) => r.name || r.email).join(", ") || "Nobody yet"}</span>
              <span className="kce-out-subject">{plainTokens(d.subject || d.body.trim().split("\n")[0].slice(0, 120), defs) || "No subject"}</span>
            </button>
            <span className="kce-num kce-out-when">{whenLabel(new Date(d.updatedAt))}</span>
            <span className="kce-out-acts"><Button size="sm" onClick={() => dock.reopen(d, overlays.compose)}>Carry on</Button>
              <IconButton size="sm" icon="trash" tone="danger" label="Throw this draft away" onClick={() => { dropDraft(d.id); toast.action("Draft thrown away", "Undo", () => saveDraft(d), {}); }} /></span>
          </li>))}</ul>
          : <EmptyState size="sm" title="No drafts" body="An email you start and don't send is kept here, on this device." action={<Button icon="pen" onClick={() => overlays.compose()}>Write an email</Button>} />
      ) : side.state === "loading" && !side.data ? <Skeleton rows={6} label="Loading the outbox" />
        : side.state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={side.reload}>Try again</Button>}>{side.error}</Notice>
          : list.length ? <ul className="kce-outs">{list.map((o) => <OutboxRow key={o.id} o={o} onCancel={mayWith(o, crm).stop ? () => void cancel([o]) : undefined} onRetry={mayWith(o, crm).again ? () => void retry(o) : undefined} onEdit={o.kind === "single" && o.userId === crm.me.id ? () => void edit(o) : undefined}
              onAway={!mayWith(o, crm).stop ? undefined : () => { putAway(o.id); toast.action("Off the list. That email wasn't sent.", "Undo", () => putAway(o.id, false), {}); }} />)}</ul>
            : <EmptyState size="sm" title={show === "waiting" ? "Nothing waiting to go" : show === "failed" ? "Everything has sent" : "Nothing sent yet"}
              body={show === "waiting" ? "Emails you schedule, and ones going out one at a time, wait here. You can stop any of them." : show === "failed" ? "If an email ever doesn't go, you'll find it here with the reason." : "What you and your team send from the CRM shows here."}
              action={show === "failed" ? undefined : <Button icon="pen" onClick={() => overlays.compose()}>Write an email</Button>} />}
    </div>
  );
}
