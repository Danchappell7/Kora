/* ============================================================
   KANBO CRM: one meeting, call or activity, opened from anywhere. When
   and where, a way to join, who's coming and what they've said, the
   records it's on (put right by hand, and it stays right), and its notes.
   What a teammate keeps to themselves says so, and can be asked for.
   ============================================================ */
import { useState } from "react";
import type { CrmCall, CrmNote, Id, Interaction, MeetingAnswer } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useNow, useSide } from "../../data/store";
import { AnyIcon, MemberChip, RecordChip, RelTime, Skeleton } from "../../kit";
import { go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { ActivityMenu, activityTitle, AskToSee, canEditActivity, isHidden, isProtected, KindValues, noteHome, PLAIN, useActivityActions, useActivityKinds, useWhose } from "./activity";
import { poke, sayError, useAround, useWithoutGone } from "./around";
import { Fail, LinkedRecords } from "./bits";
import { clock, dayAndTime, minutes, plural } from "./dates";
import { NoteRow } from "./notes";

export interface MeetingSheetProps { id: Id; onClose(): void }
const ANSWER: Record<MeetingAnswer, string> = { accepted: "Coming", declined: "Not coming", tentative: "Maybe", none: "No answer yet" };
/** once it's over: what they said beforehand, which is all a calendar knows */
const SAID: Record<MeetingAnswer, string> = { accepted: "Said yes", declined: "Said no", tentative: "Said maybe", none: "Didn't answer" };
const joinLink = (u: string | null | undefined): string | null => (u && /^https:\/\/[^\s<>"]+$/i.test(u) ? u : null);

/** "Tue 5 Jan, 14:00 to 15:00" · over midnight, both days */
export function whenWords(i: Pick<Interaction, "at" | "endsAt">, now: Date): string {
  const start = dayAndTime(i.at, now);
  if (!i.endsAt) return start;
  return new Date(i.at).toDateString() === new Date(i.endsAt).toDateString() ? `${start} to ${clock(i.endsAt)}` : `${start} to ${dayAndTime(i.endsAt, now)}`;
}

export function MeetingSheet({ id, onClose }: MeetingSheetProps): JSX.Element {
  const { data: i, state, error, reload } = useSide<Interaction>(`interaction:${id}`, (b) => b.interaction(id), { what: "interactions" });
  const crm = useCrm();
  const quiet = i && (isProtected(i, crm.me.id) || isHidden(i, crm.me.id));
  const heading = !i ? "Meeting" : quiet ? PLAIN[i.kind] : activityTitle(i, crm.me.id);
  return (
    <Sheet open onClose={onClose} label={heading} title={heading} width={560}>
      <div className="kcr-meet">
        {state === "error" && !i ? <Fail what={PLAIN.meeting} message={error} onRetry={reload} /> : !i ? <Skeleton rows={6} /> : <Body i={i} onClose={onClose} />}
      </div>
    </Sheet>
  );
}

function Body({ i, onClose }: { i: Interaction; onClose(): void }) {
  const crm = useCrm(), overlays = useOverlays(), now = useNow();
  const { edit } = useActivityActions();
  const kind = useActivityKinds().of(i);
  const mine = canEditActivity(i, crm), shut = isProtected(i, crm.me.id) || isHidden(i, crm.me.id);
  const owner = i.userId ? crm.member(i.userId) : undefined;
  const length = i.endsAt ? Math.round((Date.parse(i.endsAt) - Date.parse(i.at)) / 60000) : 0;
  // (one logged by hand has happened, however long it says it was)
  const over = Date.parse(i.mailboxId ? i.endsAt ?? i.at : i.at) <= now.getTime();
  const join = shut ? null : joinLink(i.joinUrl);
  const open = (rid: Id) => { const r = crm.peek(rid), o = r && crm.object(r.objectId); if (o) { onClose(); go({ page: "record", slug: o.slug, id: rid }); } };
  // a call has its own page, with its transcript and summary
  const calls = useAround<CrmCall[]>("calls", i.kind === "call" ? i.recordIds[0] ?? null : "none", (b) => (i.kind === "call" && i.recordIds[0] ? b.calls({ recordId: i.recordIds[0] }) : Promise.resolve([])), `sheet:${i.id}`);
  const call = calls.data?.find((c) => c.interactionId === i.id);
  return (
    <>
      <div className="kcr-meet-top">
        <p className="kcr-meet-when">{i.kind === "other" && kind ? <AnyIcon name={kind.icon} size={16} /> : <Icon name={i.kind === "email" ? "mail" : i.kind === "call" ? "phone" : "calendar"} size={16} sw={1.75} />}<span>{whenWords(i, now)}</span>{length > 0 && <span className="kcr-num kcr-quiet">{minutes(length)}</span>}</p>
        <span className="kcr-grow" />
        {join && !over && <a className="kbtn" data-variant="primary" data-size="sm" href={join} target="_blank" rel="noopener noreferrer">Join<span className="sr-only"> (opens in a new tab)</span></a>}
        {call && <Button size="sm" onClick={() => { onClose(); go({ page: "calls", id: call.id }); }}>Open call</Button>}
        {mine && <Button size="sm" icon="pen" onClick={() => edit(i)}>Edit</Button>}
        <ActivityMenu i={i} call={call} label="More" onDeleted={onClose} />
      </div>
      <AskToSee i={i} />
      <div className="kcr-meet-facts">
        {kind && i.title && kind.name !== i.title && <div className="kcr-prop"><span className="kcr-prop-l">Kind</span><span className="kcr-prop-v">{kind.name}</span></div>}
        {i.place && !shut && <div className="kcr-prop"><span className="kcr-prop-l">Where</span><span className="kcr-prop-v kcr-wrap">{i.place}</span></div>}
        {i.outcome && <div className="kcr-prop"><span className="kcr-prop-l">How it went</span><span className="kcr-prop-v">{i.outcome}</span></div>}
        {owner && <div className="kcr-prop"><span className="kcr-prop-l">{i.mailboxId ? "Calendar" : "Logged by"}</span><span className="kcr-prop-v"><MemberChip id={i.userId} size={16} /></span></div>}
        <KindValues i={i} kind={kind} stacked />
      </div>
      {i.body && <p className="kcr-words">{i.body}</p>}
      <People i={i} over={over} onOpen={open} />
      <Records i={i} onOpen={open} />
      <Notes i={i} shut={shut} onOpen={(n) => { onClose(); go({ page: "notes", id: n.id }); }} onWrite={() => overlays.newNote({ interactionId: i.id, ...noteHome(i), title: shut ? "" : i.title ?? "" })} />
      {!i.mailboxId && Date.parse(i.createdAt) <= now.getTime() && <p className="kcr-quiet">Logged <RelTime iso={i.createdAt} /></p>}
    </>
  );
}

/** Who's there. Someone with a record here, or on the team, is a link to them. */
function People({ i, over, onOpen }: { i: Interaction; over: boolean; onOpen(id: Id): void }) {
  const whose = useWhose(i.recordIds);
  if (!i.participants.length) return null;
  const said = i.participants.some((p) => p.response);
  const coming = i.participants.filter((p) => p.response === "accepted").length;
  // whoever called it first, then who's coming, who might, who hasn't said, who isn't
  const order: (MeetingAnswer | undefined)[] = ["accepted", "tentative", undefined, "none", "declined"];
  const list = [...i.participants].sort((a, b) => Number(b.role === "organizer") - Number(a.role === "organizer") || order.indexOf(a.response) - order.indexOf(b.response));
  return (
    <section aria-label="People">
      <h3 className="kcr-h">{over ? "Who was there" : "Who's coming"} <span className="kcr-num kcr-count">{said ? `${coming} of ${i.participants.length}` : i.participants.length}</span></h3>
      <ul className="kcr-people">
        {list.map((p, n) => {
          const member = whose.member(p.email), record = whose.record(p.email);
          return (
            <li key={p.email || n}>
              <span className="kcr-people-n">{member ? <MemberChip id={member.id} size={20} /> : record ? <RecordChip id={record.id} record={record} onOpen={onOpen} /> : <span title={p.email || undefined}>{p.name || p.email}</span>}</span>
              {(p.name || record) && p.email && !member && <span className="kcr-quiet kcr-people-e">{p.email}</span>}
              {p.role === "organizer" && <span className="kcr-quiet">Organiser</span>}
              {p.response && <span className="kcr-answer" data-a={p.response}>{(over ? SAID : ANSWER)[p.response]}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Records({ i, onOpen }: { i: Interaction; onOpen(id: Id): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [ids, setIds] = useState<Id[] | null>(null);
  const shown = ids ?? i.recordIds;
  const change = async (next: Id[]) => {
    const add = next.filter((x) => !shown.includes(x)), remove = shown.filter((x) => !next.includes(x));
    if (!add.length && !remove.length) return;
    // the last one off, on something that isn't yours, would take it out of reach
    if (!next.length && i.userId !== crm.me.id) { toast.error("Leave it on one record, or you won't be able to open it again."); return; }
    setIds(next);
    try { await crm.backend.linkInteraction(i.id, { add, remove }); poke("interactions", []); } catch (e) { toast.error(sayError(e)); } finally { setIds(null); }
  };
  return (
    <section aria-label="Records">
      <h3 className="kcr-h">Records <span className="kcr-num kcr-count">{shown.length}</span></h3>
      <LinkedRecords ids={shown} onChange={(n) => void change(n)} label="Records this is on" placeholder="Add a record" onOpen={onOpen} />
    </section>
  );
}

/** Every note written about it, whichever of its records it was written on. */
function Notes({ i, shut, onOpen, onWrite }: { i: Interaction; shut: boolean; onOpen(n: CrmNote): void; onWrite(): void }) {
  const side = useAround<CrmNote[]>("notes", null, (b) => b.notes({ interactionId: i.id }), `meeting:${i.id}`);
  const list = useWithoutGone(side.data);
  return (
    <section aria-label="Notes">
      <div className="kcr-tab-head"><h3 className="kcr-h">Notes</h3><span className="kcr-grow" /><Button size="sm" variant="ghost" icon="plus" aria-label={`Write a note about ${shut ? "this" : i.title ?? "this"}`} onClick={onWrite}>Write a note</Button></div>
      {side.state === "error" && !list ? <Fail what="Notes" message={side.error} onRetry={side.reload} />
        : !list ? <Skeleton rows={2} />
          : !list.length ? <p className="kcr-quiet">None yet. {i.kind === "meeting" ? "What was agreed is easiest to write down straight after." : "Write down what matters while it's fresh."}</p>
            : <ul className="kcr-notelist" aria-label={plural(list.length, "note")}>{list.map((n) => <NoteRow key={n.id} note={n} onOpen={() => onOpen(n)} />)}</ul>}
    </section>
  );
}
export default MeetingSheet;
