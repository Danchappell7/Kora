/* KANBO CRM — a record's Emails tab: what's going out, the sequences they're in, and every conversation. */
import { useMemo, useState } from "react";
import type { CrmRecord, Enrollment, Id } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { useCrm, useRecord, useSide } from "../../data/store";
import { Skeleton } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { awayTill } from "../sequences/model";
import { ConversationRow, useConversations } from "./ConversationList";
import { dock, mailChanged, putAway, useDrafts, usePutAway } from "./drafts";
import { emailAttr, emailsOf, errorText, mayWith, whenLabel } from "./lib";
import { OutboxRow, useOutbox, useOutboxActions } from "./Outbox";
import { relatedForComms } from "../record/bits";
import { ConnectMailbox } from "./connect";
import { myMailboxes, Notice, SyncStatus } from "./parts";
import { ThreadView } from "./ThreadView";
import { peopleObjectId, plainTokens, writingTokens } from "./tokens";
import { Button, EmptyState, Icon } from "./ui";
import "./email.css";

/** The record itself when the page has it, else its id. */
export type RecordEmailsProps = { record: CrmRecord; recordId?: Id } | { recordId: Id; record?: undefined };
const NONE: Id[] = [];
export function RecordEmails(props: RecordEmailsProps): JSX.Element {
  const recordId = props.record?.id ?? props.recordId!;
  const crm = useCrm();
  const overlays = useOverlays();
  const { record: loaded } = useRecord(recordId);
  const record = loaded ?? props.record;
  // a deal has no address of its own: its email is with the people and the company it's linked to
  const ids = useMemo(() => (record ? relatedForComms(crm, record) : NONE), [crm, record]);
  const key = ids.join(",");
  const from = useMemo(() => key.split(",").filter(Boolean), [key]);
  const { list, state, error, retry, hasMore, loadMore, moreState, moreError } = useConversations(from, !from.length);
  const outbox = useOutbox({ recordId, limit: 50 });
  const { cancel, retry: again } = useOutboxActions(outbox);
  const away = usePutAway();
  const waiting = (outbox.data ?? []).filter((o) => o.status === "queued" || o.status === "sending" || (o.status === "failed" && !away.has(o.id))).sort((a, b) => a.sendAt.localeCompare(b.sendAt));
  const drafts = useDrafts(`${crm.workspaceId}:${crm.me.id}`).filter((d) => d.recordIds.includes(recordId) || [...d.to, ...d.cc].some((r) => r.recordId === recordId));
  const defs = useMemo(() => writingTokens(crm, peopleObjectId(crm)), [crm]);
  const [open, setOpen] = useState<string | null>(null);
  const isPerson = !!record && !!emailAttr(crm, record.objectId);
  const others = from.length > 1;
  const noAddress = isPerson && !emailsOf(crm, record).length;
  return (
    <div className="kce-rec">
      <div className="kce-bar"><span className="kce-grow" />
        {isPerson && <Button size="sm" variant="ghost" icon="send" onClick={() => overlays.enroll([recordId])}>Add to a sequence</Button>}
        <Button size="sm" variant="primary" icon="pen" onClick={() => overlays.compose({ recordIds: [recordId] })}>Write</Button></div>
      <SyncStatus />
      {isPerson && <InSequences recordId={recordId} />}
      {drafts.length > 0 && <section aria-label="Not sent yet"><h3 className="kce-day">Not sent yet</h3><ul className="kce-outs">{drafts.map((d) => (
        <li key={d.id} className="kce-out">
          <button type="button" className="kce-out-main" onClick={() => dock.reopen(d, overlays.compose)}><span className="kce-out-to">{plainTokens(d.subject, defs) || "No subject"}</span><span className="kce-out-subject">{plainTokens(d.body.trim().split("\n")[0].slice(0, 120), defs) || "Nothing written yet"}</span></button>
          <span className="kce-num kce-out-when">{whenLabel(new Date(d.updatedAt))}</span>
          <span className="kce-out-acts"><Button size="sm" onClick={() => dock.reopen(d, overlays.compose)}>Carry on</Button></span>
        </li>))}</ul></section>}
      {waiting.length > 0 && <section aria-label="Going out"><h3 className="kce-day">Going out</h3><ul className="kce-outs">{waiting.map((o) => { const may = mayWith(o, crm); return <OutboxRow key={o.id} o={o} hideRecord onCancel={may.stop ? () => void cancel([o]) : undefined} onRetry={may.again ? () => void again(o) : undefined} onAway={may.stop ? () => putAway(o.id) : undefined} />; })}</ul></section>}
      {state === "loading" && !list.length ? <Skeleton rows={5} label="Loading emails" />
        : state === "error" && !list.length ? <Notice tone="error" action={<Button size="sm" onClick={retry}>Try again</Button>}>{error}</Notice>
          : !list.length ? (!myMailboxes(crm).length ? <ConnectMailbox compact />
            : <EmptyState size="sm" art="inbox" title={record ? `No emails with ${record.name}${isPerson ? "" : " or its people"} yet` : "No emails yet"} body={noAddress ? "Add an email address and Kanbo finds your conversations with them." : isPerson ? "When you or a teammate write to each other, it shows here." : "When you or a teammate email someone linked to it, it shows here."} action={noAddress ? undefined : <Button icon="pen" onClick={() => overlays.compose({ recordIds: [recordId] })}>New email</Button>} />)
            : <div className="kce-reclist">{list.map((c) => (
              <div key={c.key} className="kce-recitem">
                <ConversationRow c={c} within={recordId} via={others} open={open === c.key} onOpen={() => setOpen(open === c.key ? null : c.key)} />
                {open === c.key && <ThreadView interaction={c.latest} siblings={c.items} embedded />}
              </div>))}
              {hasMore && <div className="kce-more"><Button size="sm" loading={moreState === "busy"} onClick={() => void loadMore()}>Load older email</Button>{moreState === "error" && <p className="kce-field-error" role="alert">{moreError}</p>}</div>}
            </div>}
    </div>
  );
}
export default RecordEmails;

function InSequences({ recordId }: { recordId: Id }) {
  const crm = useCrm();
  const toast = useToast();
  const side = useSide<Enrollment[]>(`enrolments:record:${recordId}`, (b) => b.enrollments({ recordId }), { what: "automation" });
  const live = (side.data ?? []).filter((e) => e.status === "active" || e.status === "paused");
  if (!live.length) return null;
  const move = async (e: Enrollment, to: "active" | "paused" | "exited") => {
    side.set((d) => d?.map((x) => (x.id === e.id ? { ...x, status: to, ...(to === "active" ? { awayUntil: null, error: null } : {}) } : x)));
    try { const n = await crm.backend.updateEnrollment(e.id, to); side.set((d) => d?.map((x) => (x.id === n.id ? n : x))); mailChanged(); }
    catch (err) { side.reload(); toast.error(errorText(err, "That didn't save. Try again.")); }
  };
  return (
    <ul className="kce-inseq">{live.map((e) => {
      const s = crm.sequences.find((x) => x.id === e.sequenceId), steps = (s?.published?.steps ?? s?.steps ?? []).length, away = awayTill(e);
      return (
        <li key={e.id}><Icon name="send" size={13} sw={1.75} />
          <span>In <CrmLink to={{ page: "sequences", id: e.sequenceId, tab: "people" }} className="kce-link">{s?.name ?? "a sequence"}</CrmLink>, email {Math.min(e.step + 1, Math.max(steps, 1))} of {steps || 1}{e.status === "paused" ? `, paused${e.error ? `: ${e.error}` : ""}` : away ? `, waits: away until ${away}` : e.nextAt ? ` goes ${whenLabel(e.nextAt)}` : ""}</span>
          <span className="kce-grow" />
          {away && <Button size="sm" variant="ghost" onClick={() => void move(e, "active")}>Send anyway</Button>}
          <Button size="sm" variant="ghost" onClick={() => void move(e, e.status === "paused" ? "active" : "paused")}>{e.status === "paused" ? "Carry on" : "Pause"}</Button>
          <Button size="sm" variant="ghost" onClick={() => void move(e, "exited")}>Take out</Button>
        </li>);
    })}</ul>
  );
}
