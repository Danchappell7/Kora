/* ============================================================
   KANBO CRM — adding people to a sequence: pick it and the mailbox,
   see who will be left out and why, read each person's emails and the
   days they'd go, then add them.
   ============================================================ */
import { useId, useMemo, useRef, useState } from "react";
import type { Enrollment, Id } from "../../../../supabase/functions/_shared/crm/types";
import { enrollSkip, previewSchedule } from "../../../../supabase/functions/_shared/crm/sequence";
import { senderVars } from "../../../../supabase/functions/_shared/crm/tokens";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { RecordAvatar, RecordPicker, Skeleton } from "../../kit";
import { go } from "../../router";
import { footerLine } from "../email/Composer";
import { mailChanged } from "../email/drafts";
import { errorText, paceLine, plural, whenLabel } from "../email/lib";
import { ConnectMailbox } from "../email/connect";
import { EmailPreview, Notice, OnSend, PersonStepper, sendingMailboxes, SetupNotice, signatureFor, useTargets } from "../email/parts";
import { missingTokens, peopleObjectId, tokenLabel, useTokenScope, writingTokens } from "../email/tokens";
import { Button, EmptyState, Icon, IconButton, Pill, Sheet } from "../email/ui";
import { onList, stateOf, subjectOf } from "./model";
import "../email/email.css";
import "./sequences.css";

export interface EnrollDialogProps { recordIds: Id[]; sequenceId?: Id; onClose(): void }
const NONE: Enrollment[] = [];
const PART = 200;
export function EnrollDialog({ recordIds, sequenceId, onClose }: EnrollDialogProps): JSX.Element {
  const crm = useCrm();
  const toast = useToast();
  const uid = useId();
  const [ids, setIds] = useState<Id[]>(recordIds);
  const [seqId, setSeqId] = useState<Id | null>(sequenceId ?? null);
  const [boxId, setBoxId] = useState<Id | null>(null);
  const [left, setLeft] = useState<Set<Id>>(new Set());
  const [person, setPerson] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ added: number; skipped: { recordId: Id; reason: string }[] } | null>(null);
  const adder = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(recordIds.length === 0);

  const ready = crm.sequences.filter((s) => stateOf(s) === "live");
  const others = crm.sequences.filter((s) => stateOf(s) !== "live");
  const seq = crm.sequences.find((s) => s.id === seqId) ?? (ready.length === 1 ? ready[0] : undefined);
  const live = seq?.published ?? null;
  // yours, then any a teammate lets you send sequences from
  const mine = sendingMailboxes(crm), lent = crm.mailboxes.filter((m) => m.enabled && m.userId !== crm.me.id && m.senders?.includes(crm.me.id));
  const boxes = [...mine, ...lent];
  const box = boxes.find((b) => b.id === boxId) ?? boxes[0];
  const owner = box && box.userId !== crm.me.id ? crm.member(box.userId) : undefined, called = owner?.name.split(" ")[0];
  const { targets, state, error: loadError, retry } = useTargets(ids);
  const inIt = useSide<Enrollment[]>(`enrolments:${seq?.id ?? "none"}`, (b) => (seq ? b.enrollments({ sequenceId: seq.id }) : Promise.resolve(NONE)), { what: "automation" });

  // the same checks the server makes, as far as this page can know them (it also knows who has unsubscribed)
  const people = useMemo(() => {
    const on = new Set((inIt.data ?? NONE).filter((e) => e.status === "active" || e.status === "paused").map((e) => e.recordId));
    const bounced = new Set((inIt.data ?? NONE).filter((e) => e.status === "bounced").map((e) => e.email.toLowerCase())), gone = new Set((inIt.data ?? NONE).filter((e) => e.status === "unsubscribed").map((e) => e.email.toLowerCase()));
    const team = new Set(crm.members.map((m) => m.email.toLowerCase())), seen = new Set<string>();
    return targets.map((t) => {
      const email = t.email?.toLowerCase() ?? null;
      let skip = enrollSkip({ email, unsubscribed: !!email && gone.has(email), bounced: !!email && bounced.has(email), active: on.has(t.record.id), teammate: !!email && team.has(email), blocked: !!email && onList(email, crm.settings.blockList) });
      if (!skip && email && seen.has(email)) skip = "Same address as someone above";
      if (email) seen.add(email);
      return { ...t, skip };
    });
  }, [targets, inIt.data, crm.members, crm.settings.blockList]);
  const cant = people.filter((p) => p.skip);
  const going = people.filter((p) => !p.skip && !left.has(p.record.id));
  const at = Math.min(person, Math.max(0, going.length - 1)), who = going[at]?.record;
  const steps = live?.steps ?? [];
  const records = useMemo(() => going.map((p) => p.record), [people, left]); // eslint-disable-line react-hooks/exhaustive-deps
  const texts = useMemo(() => steps.map((s, i) => `${subjectOf(steps, i)}\n${s.body}`), [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const { scope: mineScope } = useTokenScope(records, texts);
  // it's from whoever's mailbox it is: their name is what "your first name" fills in with
  const scope = useMemo(() => (owner ? (r: Parameters<typeof mineScope>[0]) => ({ ...mineScope(r), vars: senderVars(owner) }) : mineScope), [mineScope, owner]);
  const labels = useMemo(() => writingTokens(crm, records[0]?.objectId ?? peopleObjectId(crm)), [crm, records]);
  const gaps = useMemo(() => new Map(records.map((r) => [r.id, missingTokens(texts, scope(r))])), [records, texts, scope]);
  const withGaps = records.filter((r) => gaps.get(r.id)!.length);
  const when = useMemo(() => (live ? previewSchedule(live.steps, live.settings, new Date()) : []), [live]);
  const footer = footerLine(crm.settings);
  const objectId = peopleObjectId(crm);

  const add = async () => {
    if (!seq || !box || !going.length) return;
    setBusy(true); setError(null);
    try {
      // a long list goes in parts: the server takes so many at a time
      const all = going.map((p) => p.record.id), res: Awaited<ReturnType<typeof crm.backend.enroll>> = { enrolled: [], skipped: [] };
      for (let i = 0; i < all.length; i += PART) {
        try { const r = await crm.backend.enroll(seq.id, all.slice(i, i + PART), box.id); res.enrolled.push(...r.enrolled); res.skipped.push(...r.skipped); }
        catch (e) {
          if (!i) throw e;
          mailChanged(); inIt.reload();
          throw new Error(`${plural(res.enrolled.length, "person was", "people were")} added, then it stopped: ${errorText(e, "the rest didn't go in.")} Add the rest again and nobody is added twice.`);
        }
      }
      mailChanged();
      const skipped = [...res.skipped, ...people.filter((p) => p.skip).map((p) => ({ recordId: p.record.id, reason: p.skip! }))];
      if (!skipped.length) { toast.action(`${plural(res.enrolled.length, "person", "people")} added to “${seq.name}”`, "See them", () => go({ page: "sequences", id: seq.id, tab: "people" })); onClose(); return; }
      setDone({ added: res.enrolled.length, skipped });
    } catch (e) { setError(errorText(e, "Nobody was added. Try again.")); }
    finally { setBusy(false); }
  };

  if (done) return (
    <Sheet open onClose={onClose} label="Added" title={done.added ? `${plural(done.added, "person", "people")} added` : "Nobody was added"} width={480}
      footer={<><Button variant="ghost" onClick={() => { onClose(); go({ page: "sequences", id: seq!.id, tab: "people" }); }}>See the sequence</Button><Button variant="primary" data-autofocus="" onClick={onClose}>Done</Button></>}>
      <p className="kce-hint">Left out:</p>
      <ul className="kce-review-list">{done.skipped.map((s) => { const t = targets.find((x) => x.record.id === s.recordId); return <li key={s.recordId}>{t && <RecordAvatar record={t.record} size={20} />}<span className="kce-people-name">{t?.record.name ?? "Someone"}</span><span className="kce-grow" /><span className="kce-quiet">{s.reason}</span></li>; })}</ul>
    </Sheet>
  );

  const addPeople = objectId && (
    <>
      <Button ref={adder} size="sm" variant="ghost" icon="plus" aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(!adding)}>{ids.length ? "Add more people" : "Choose people"}</Button>
      <RecordPicker objectIds={[objectId]} multi value={ids} onChange={setIds} anchorRef={adder} open={adding} onClose={() => setAdding(false)} />
    </>);
  const may = crm.functions && !!live && !!seq?.enabled && !!box && going.length > 0;
  return (
    <OnSend run={may && !busy && !adding ? () => void add() : undefined}><Sheet open onClose={() => !busy && onClose()} label="Add to a sequence" title={seq && sequenceId ? `Add people to “${seq.name}”` : "Add to a sequence"} width={920}
      footer={<>
        {error && <p className="kce-field-error" role="alert">{error}</p>}
        {!error && going.length > 1 && live && <span className="kce-quiet kce-sq-pace">First emails go {paceLine(going.length)}, inside sending hours.</span>}
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!may} onClick={() => void add()}>{going.length ? `Add ${plural(going.length, "person", "people")}` : "Add people"}</Button></>}>
      {!crm.functions ? <SetupNotice /> : !boxes.length ? <ConnectMailbox compact onDone={(m) => setBoxId(m.id)} />
        : !ready.length && !sequenceId ? <EmptyState size="sm" title="No sequence is live yet" body={others.length ? "Publish one of yours first, then add people to it." : "Write one first. There are starters to begin from."} action={<Button variant="primary" onClick={() => { onClose(); go({ page: "sequences" }); }}>Go to Sequences</Button>} />
          : (
            <div className="kce-sq-enroll">
              <div className="kce-sq-who">
                <div className="kce-sq-choose">
                  {!sequenceId && <label className="kce-field"><span>Sequence</span><select className="kfield" data-autofocus={recordIds.length ? "" : undefined} value={seq?.id ?? ""} onChange={(e) => { setSeqId(e.target.value); setPerson(0); }}>
                    {!seq && <option value="">Choose one</option>}{ready.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}{others.map((s) => <option key={s.id} value={s.id} disabled>{s.name} ({s.published ? "paused" : "not published"})</option>)}</select></label>}
                  <label className="kce-field"><span>Send from</span><select className="kfield" value={box?.id} onChange={(e) => setBoxId(e.target.value)}>{lent.length ? <>
                    {mine.length > 0 && <optgroup label="Your mailboxes">{mine.map((b) => <option key={b.id} value={b.id}>{b.address}</option>)}</optgroup>}
                    <optgroup label="Send as a teammate">{lent.map((b) => <option key={b.id} value={b.id}>{crm.member(b.userId)?.name ?? "A teammate"} ({b.address})</option>)}</optgroup></>
                    : mine.map((b) => <option key={b.id} value={b.id}>{b.address}</option>)}</select></label>
                </div>
                {owner && <Notice>These go from {called}'s mailbox, signed by {called}, and replies come back to {called}. You'll hear when someone answers.</Notice>}
                {seq && !seq.enabled && <Notice tone="warn">{seq.published ? "This sequence is paused. Start it again to add people." : "Publish this sequence before adding people."}</Notice>}
                {state === "loading" && !targets.length ? <Skeleton rows={Math.min(6, ids.length || 1)} label="Finding their addresses" /> : state === "error" ? <Notice tone="error" action={<Button size="sm" onClick={retry}>Try again</Button>}>{loadError}</Notice> : (
                  <>{cant.length > 0 && <p className="kce-hint" role="status"><b>{plural(cant.length, "person", "people")}</b> can't be added. The reason is beside each one.</p>}
                  <ul className="kce-review-list" aria-label="People">
                    {[...cant, ...people.filter((p) => !p.skip)].map((p) => {
                      const off = left.has(p.record.id), gap = gaps.get(p.record.id) ?? [];
                      return (
                        <li key={p.record.id} data-off={p.skip || off ? "" : undefined}>
                          <RecordAvatar record={p.record} size={20} />
                          <button type="button" className="kce-sq-person" disabled={!!p.skip || off} aria-current={who?.id === p.record.id || undefined} onClick={() => setPerson(going.findIndex((g) => g.record.id === p.record.id))}><b>{p.record.name}</b><span className="kce-quiet">{p.email ?? ""}{p.via ? `${p.email ? " · " : ""}${p.via.name}` : ""}</span></button>
                          {p.skip ? <Pill tone="neutral">{p.skip}</Pill> : !off && gap.length > 0 && <Pill tone="warn" title={gap.map((g) => tokenLabel(g, labels)).join(", ")}>{tokenLabel(gap[0], labels)} empty</Pill>}
                          {!p.skip && <IconButton size="sm" icon={off ? "undo" : "x"} label={off ? `Put ${p.record.name} back` : `Leave out ${p.record.name}`} onClick={() => setLeft((s) => { const n = new Set(s); if (!n.delete(p.record.id)) n.add(p.record.id); return n; })} />}
                        </li>);
                    })}
                  </ul></>)}
                {!people.length && state !== "loading" && <p className="kce-hint">Nobody chosen yet.</p>}
                <div className="kce-sq-under">{addPeople}{withGaps.length > 0 && withGaps.length < going.length && <Button size="sm" variant="ghost" onClick={() => setLeft((s) => new Set([...s, ...withGaps.map((r) => r.id)]))}>Leave out {plural(withGaps.length, "person", "people")} with gaps</Button>}</div>
                <p className="kce-hint">Only add people who expect to hear from you. Anyone who has unsubscribed is left out for you.</p>
              </div>
              <div className="kce-sq-see" aria-labelledby={`${uid}-see`}>
                <h3 id={`${uid}-see`} className="sr-only">What they'll get</h3>
                {!live ? <p className="kce-hint">Choose a sequence to see its emails.</p> : <>
                  <PersonStepper people={records} index={at} onIndex={setPerson} label="As" />
                  <ol>{steps.map((s, i) => (
                    <li key={s.id}><p className="kce-sq-when"><Icon name="clock" size={12} sw={1.75} />Email {i + 1}, {i === 0 ? "" : "about "}{whenLabel(when[i])}</p>
                      <EmailPreview subject={subjectOf(steps, i)} body={s.body} html={s.html} from={box?.address} scope={scope(who)} to={going[at]?.email ?? "Nobody yet"} signature={box ? signatureFor(box) : null} footer={footer} /></li>))}</ol></>}
              </div>
            </div>)}
    </Sheet></OnSend>
  );
}
export default EnrollDialog;
