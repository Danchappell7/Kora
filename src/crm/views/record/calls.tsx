/* ============================================================
   KANBO CRM: meetings and calls. A meeting comes from the calendar; a
   call is logged here, with its transcript pasted or uploaded, a
   summary and action points by AI, and each point one click from a task.
   ============================================================ */
import { useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { CallTemplate, CrmCall, CrmNote, CrmRecord, Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { AiFlag, AiMark, Button, EmptyState, Icon, IconButton, Vellum } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useBackCloses } from "../../../lib/backCloses";
import { askReport, useSafety } from "../../../lib/safety";
import { aiOff, aiShown } from "../../data/backend";
import { emailHere } from "../email/mayConnect";
import { useCrm, useSide } from "../../data/store";
import { MemberChip, Menu, RecordChip, RelTime, Skeleton } from "../../kit";
import { go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { ShellContext } from "../../shell/ShellContext";
import { ActivityMenu, ActivityTitle, deleteLogged, Guests, noteHome } from "./activity";
import { justAfter, poke, sayError, toNowAndBack, useAround, useDeleteWithUndo, useGone, usePaged, useWithoutGone, type Paged } from "./around";
import { Fail, MoreBelow, relatedForComms, ShowMore } from "./bits";
import { byDay } from "./timelineModel";
import { clock, dayAndTime, dayHeading, minutes, plural, snippet } from "./dates";
import { NotePane, noteTitle, useNotes } from "./notes";
import { OpenToTeam } from "./tasks";
import { MAX_TRANSCRIPT, parseTranscript, TRANSCRIPT_TYPES, transcriptLines } from "./transcript";

export const OUTCOMES = ["Connected", "Left a voicemail", "No answer", "Busy", "Wrong number"];

/** A record's email, meetings and logged calls, newest first, a page at a time. All that's still to come is on the first one, however much there is. */
export function useInteractions(record: CrmRecord, kinds?: Interaction["kind"][], size = 50): Paged<Interaction> {
  const crm = useCrm();
  const ids = relatedForComms(crm, record);
  return usePaged<Interaction>("interactions", ids.length > 1 ? null : record.id, `${ids.join(",")}:${kinds?.join(",") ?? ""}`, size,
    (b, last, limit) => b.interactions({ recordIds: ids, kinds, before: last?.at, limit }), { open: (b, n) => toNowAndBack(b, { recordIds: ids, kinds }, n) });
}

/* ---------------- meetings ---------------- */
export function MeetingRow({ i, day, notes = [], onNote }: { i: Interaction; /** its day, when the heading above doesn't say it */ day?: string; notes?: CrmNote[]; /** open one, or (null) start one */ onNote?(id: Id | null): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const length = i.endsAt ? Math.round((Date.parse(i.endsAt) - Date.parse(i.at)) / 60000) : null;
  return (
    <li className="kcr-event">
      <span className="kcr-event-when kcr-num">{clock(i.at)}</span>
      <span className="kcr-event-main">
        <button type="button" className="kcr-event-t kcr-event-open" onClick={() => overlays.openMeeting(i.id)}><ActivityTitle i={i} /></button>
        <span className="kcr-event-s">
          {day && <span>{day}</span>}
          {length ? <span className="kcr-num">{minutes(length)}</span> : null}
          {i.place && <span className="kcr-event-place" title={i.place}>{i.place}</span>}
          <Guests i={i} />
          {i.mailboxId && i.userId && i.userId !== crm.me.id && <span>From {crm.member(i.userId)?.name ?? "a teammate"}'s calendar</span>}
        </span>
        {(notes.length > 0 || onNote) && (
          <span className="kcr-event-n">
            {notes.map((n) => <button key={n.id} type="button" className="kcr-textbtn" onClick={() => onNote?.(n.id)}><Icon name="notes" size={12} sw={1.9} />{noteTitle(n)}</button>)}
            {onNote && !notes.length && <button type="button" className="kcr-textbtn kcr-event-add" aria-label={`Write a note about ${i.title ?? "this meeting"}`} onClick={() => onNote(null)}><Icon name="plus" size={12} sw={2} />Add a note</button>}
          </span>
        )}
      </span>
      <ActivityMenu i={i} />
    </li>
  );
}

export function RecordMeetings({ record, canWrite, onOpenRecord }: { record: CrmRecord; canWrite?: boolean; onOpenRecord?(id: Id): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const list = useInteractions(record, ["meeting"]);
  const gone = useGone();
  const days = useMemo(() => byDay(list.items.filter((x) => !gone.has(x.id)).map((interaction) => ({ id: interaction.id, kind: "meeting" as const, at: interaction.at, who: interaction.userId, interaction })), new Date()), [list.items, gone]);
  // notes from a meeting sit under it, and open right here
  const { side, list: notes, put } = useNotes(record.id);
  const [writing, setWriting] = useState<{ key: number; meeting: Id; note: Id | null } | null>(null);
  useBackCloses(!!writing, () => setWriting(null));
  if (writing) {
    const note = writing.note ? side.data?.find((n) => n.id === writing.note) ?? null : null;
    const about = list.items.find((i) => i.id === writing.meeting);
    return <NotePane key={writing.key} note={note} recordId={record.id} linkedIds={about && noteHome(about, record.id).linkedIds} interactionId={writing.meeting} title={about?.title ?? ""} readOnly={!canWrite} autoFocus={!writing.note} onOpenRecord={onOpenRecord} onSaved={put} onDeleted={() => setWriting(null)}
      lead={<Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => setWriting(null)}>All meetings</Button>} />;
  }
  const row = (i: Interaction, day?: string) => {
    const about = (notes ?? []).filter((n) => n.interactionId === i.id);
    return <MeetingRow key={i.id} i={i} day={day} notes={about} onNote={canWrite || about.length ? (note) => setWriting({ key: Date.now(), meeting: i.id, note }) : undefined} />;
  };
  if (list.state === "error" && !list.items.length) return <Fail what="Meetings" message={list.error} onRetry={list.retry} />;
  if (list.state === "loading" && !list.items.length) return <Skeleton rows={4} />;
  const log = () => overlays.logActivity({ recordIds: [record.id], kind: "meeting" });
  if (!days.length && list.done) {
    const connect = crm.functions && emailHere(crm) && !crm.mailboxes.some((m) => m.userId === crm.me.id);
    return <EmptyState size="sm" art="calendar" title="No meetings yet" body={canWrite ? (connect ? "Meetings with these people show here once a calendar is connected. You can log one yourself too." : "Meetings from your team's calendars show here. Log one that wasn't in a calendar.") : "Meetings with these people show here."}
      action={canWrite || connect ? <span className="kcr-btns">{canWrite && <Button size="sm" variant={connect ? "secondary" : "primary"} icon="plus" onClick={log}>Log a meeting</Button>}{connect && <Button size="sm" onClick={() => go({ page: "settings", section: "email" })}>Connect email and calendar</Button>}</span> : undefined} />;
  }
  return (
    <section className="kcr-tab" aria-label="Meetings">
      {canWrite && <div className="kcr-tab-head"><span className="kcr-grow" /><Button size="sm" icon="plus" onClick={log}>Log a meeting</Button></div>}
      {days.map((d) => (
        <div key={d.day} className="kcr-day">
          <h3 className="kcr-day-h">{d.day === "upcoming" ? "Coming up" : dayHeading(d.day, new Date())}</h3>
          <ul className="kcr-events">
            {d.items.map((x) => (x.kind === "meeting" ? row(x.interaction, d.day === "upcoming" ? dayAndTime(x.at, new Date()).split(",")[0] : undefined) : null))}
          </ul>
        </div>
      ))}
      {!list.done && !list.error && <MoreBelow busy={list.busy} onMore={list.more} />}
      {list.error && <Fail what="Older meetings" message={list.error} onRetry={list.retry} />}
    </section>
  );
}

/* ---------------- calls ---------------- */
export function CallRow({ call: c, on, onOpen, showRecords }: { call: CrmCall; on?: boolean; onOpen(): void; showRecords?: Map<Id, CrmRecord> }) {
  const about = showRecords ? c.recordIds.map((r) => showRecords.get(r)?.name).filter(Boolean).join(", ") : "";
  return (
    <li>
      <button type="button" className="kcr-noterow" aria-current={on || undefined} onClick={onOpen}>
        <span className="kcr-noterow-t"><span>{c.title || "Call"}</span></span>
        <span className="kcr-noterow-p">{c.summary || snippet(c.notes ?? "", 160) || snippet(c.transcript, 160) || "Nothing written yet"}</span>
        <span className="kcr-noterow-m">{about && <span className="kcr-noterow-r">{about}</span>}<MemberChip id={c.createdBy} size={14} nameless={!!about} /><RelTime iso={c.at} />{c.durationMin ? <span className="kcr-num">{minutes(c.durationMin)}</span> : null}</span>
      </button>
    </li>
  );
}

/** Without the ones deleted a moment ago (from the timeline, one goes by its activity's id). */
export function useCallsLeft(calls: CrmCall[] | undefined): CrmCall[] | undefined {
  const gone = useGone(), kept = useWithoutGone(calls);
  return useMemo(() => (gone.size ? kept?.filter((c) => !c.interactionId || !gone.has(c.interactionId)) : kept), [kept, gone]);
}
export function useCalls(recordId: Id) {
  const side = useAround<CrmCall[]>("calls", recordId, (b) => b.calls({ recordId }));
  const live = useCallsLeft(side.data);
  return { side, list: useMemo(() => (live ? [...live].sort((a, b) => b.at.localeCompare(a.at)) : undefined), [live]) };
}
/** What the Calls page narrows to. The server does it, so it holds for the calls that aren't here too. */
export interface CallFilter { recordId?: Id; userId?: Id; since?: string; q?: string }
/** Everyone's calls, the latest first, a page at a time back to the very first one. */
export const useCallPages = (f: CallFilter): Paged<CrmCall> => usePaged<CrmCall>("calls", null, JSON.stringify(f), 100, (b, last, limit) => b.calls({ ...f, limit, ...(last ? { before: justAfter(last.at) } : {}) }));

/** Read a transcript file, or say why not. */
export async function readTranscript(file: File): Promise<{ text: string; durationMin: number | null }> {
  if (!TRANSCRIPT_TYPES.some((t) => file.name.toLowerCase().endsWith(t))) throw new Error("Choose a .txt, .vtt or .srt file.");
  if (file.size > 4 * 1024 * 1024) throw new Error("That file is too big for a transcript.");
  const parsed = parseTranscript(file.name, await file.text());
  if (!parsed.text) throw new Error("There are no words in that file.");
  if (parsed.text.length > MAX_TRANSCRIPT) throw new Error("That transcript is too long. Split it into two calls.");
  return parsed;
}

/** One call: what was agreed, who said what, and the points that need doing. */
export function CallDetail({ call: c, canWrite, onChange, onDeleted, lead, onOpenRecord }: { call: CrmCall; canWrite: boolean; onChange(c: CrmCall): void; onDeleted(): void; lead?: ReactNode; onOpenRecord?(id: Id): void }) {
  const crm = useCrm();
  const overlays = useOverlays(), shell = useContext(ShellContext), { on } = useSafety();
  const toast = useToast();
  const remove = useDeleteWithUndo();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState("");
  const [made, setMade] = useState<Record<number, "saving" | "done">>({});
  const [pasting, setPasting] = useState<string | null>(null);
  const more = useRef<HTMLButtonElement>(null), file = useRef<HTMLInputElement>(null);
  const lines = useMemo(() => transcriptLines(c.transcript), [c.transcript]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? lines.filter((l) => `${l.who ?? ""} ${l.text}`.toLowerCase().includes(needle)) : lines;
  const save = async (p: Partial<CrmCall>) => {
    onChange({ ...c, ...p });
    try { onChange(await crm.backend.saveCall({ id: c.id, ...p })); return true; } catch (e) { onChange(c); toast.error(sayError(e)); return false; }
  };
  /* which of the workspace's own ways to sum up a call; the plain one unless there's a choice */
  const templates = useSide<CallTemplate[]>("call-templates", (b) => b.callTemplates()).data ?? [];
  const [choosing, setChoosing] = useState(false), [writing, setWriting] = useState(false);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const followUp = async () => {
    setWriting(true);
    try { const f = await crm.backend.followUp(c.id); overlays.compose({ to: f.to, subject: f.subject, body: f.body, recordIds: c.recordIds }); } catch (e) { toast.error(sayError(e)); } finally { setWriting(false); }
  };
  const summarise = async (templateId?: Id) => {
    setBusy(true);
    try { onChange(await (templateId ? crm.backend.summarizeCall(c.id, templateId) : crm.backend.summarizeCall(c.id))); setMade({}); } catch (e) { toast.error(sayError(e)); } finally { setBusy(false); }
  };
  const task = async (i: number) => {
    setMade((m) => ({ ...m, [i]: "saving" }));
    try { await crm.backend.saveTask({ title: c.actions[i].slice(0, 200), assigneeId: crm.me.id, recordIds: c.recordIds }); setMade((m) => ({ ...m, [i]: "done" })); poke("tasks", c.recordIds); return true; }
    catch (e) { setMade((m) => { const n = { ...m }; delete n[i]; return n; }); toast.error(sayError(e)); return false; }
  };
  const edit = async () => { try { const i = await crm.backend.interaction(c.interactionId!); overlays.logActivity({ edit: i, recordIds: i.recordIds, kind: "call" }); } catch (e) { toast.error(sayError(e)); } };
  const all = async () => { let n = 0; for (let i = 0; i < c.actions.length; i++) if (!made[i] && await task(i)) n++; if (n) toast.success(`${plural(n, "task")} added`); };
  const left = c.actions.filter((_, i) => !made[i]).length;
  return (
    <article className="kcr-call" aria-label={c.title || "Call"}>
      <header className="kcr-note-head">{lead}<span className="kcr-grow" />{canWrite && <IconButton ref={more} icon="more" size="sm" label="More for this call" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />}</header>
      <input className="kcr-call-title" data-focus-ring="none" key={c.title} defaultValue={c.title} aria-label="Call title" placeholder="Call" readOnly={!canWrite} maxLength={200}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={(e) => { const t = e.target.value.trim(); if (canWrite && t !== c.title) void save({ title: t }); }} />
      <p className="kcr-meta">
        <span>{dayAndTime(c.at, new Date())}</span>{c.durationMin ? <span className="kcr-num">{minutes(c.durationMin)}</span> : null}<MemberChip id={c.createdBy} size={16} />
        {c.recordIds.map((r) => <RecordChip key={r} id={r} onOpen={onOpenRecord} />)}
      </p>

      {c.summary ? (
        <Vellum flag={false}>
          <div className="kcr-sum-h"><h3 className="kcr-h"><AiMark size={14} thinking={busy} /> {busy ? "Reading the transcript…" : "Summary"}</h3><span className="kcr-grow" />{!busy && <AiFlag text={[c.summary, ...c.actions].join("\n")} />}</div>
          <p className="kcr-words">{c.summary}</p>
          {canWrite && crm.ai && <p className="kcr-btns kcr-call-acts">
            <Button size="sm" icon="mail" loading={writing} onClick={() => void followUp()}>Write a follow-up</Button>
            {c.transcript && <Button ref={chooseRef} size="sm" variant="ghost" icon="refresh" iconRight={templates.length ? "chevronDown" : undefined} loading={busy} aria-haspopup={templates.length ? "menu" : undefined} aria-expanded={templates.length ? choosing : undefined} onClick={() => (templates.length ? setChoosing(true) : void summarise())}>Summarise again</Button>}
          </p>}
        </Vellum>
      ) : c.transcript && canWrite && aiShown(crm) ? (
        crm.ai
          ? <div className="kcr-hint"><AiMark size={14} thinking={busy} /><span>{busy ? "Reading the transcript…" : "Get a short summary and the action points."}</span><Button ref={chooseRef} size="sm" loading={busy} iconRight={templates.length ? "chevronDown" : undefined} aria-haspopup={templates.length ? "menu" : undefined} aria-expanded={templates.length ? choosing : undefined} onClick={() => (templates.length ? setChoosing(true) : void summarise())}>Summarise</Button></div>
          : <p className="kcr-hint" role="note"><AiMark size={14} /><span>{aiOff(crm)}</span></p>
      ) : null}

      <Menu anchorRef={chooseRef} open={choosing} onClose={() => setChoosing(false)} align="end" label="How to sum it up" items={[
        { id: "plain", label: "Summary and action points", icon: "sparkles", onSelect: () => void summarise() },
        ...templates.map((t, i) => ({ id: t.id, label: t.name, icon: "notes", divider: i === 0, onSelect: () => void summarise(t.id) })),
        ...(crm.isAdmin || crm.objects.some((o) => crm.level({ objectId: o.id }) >= 2) ? [{ id: "manage", label: "Change the templates", icon: "settings", divider: true, onSelect: () => go({ page: "settings", section: "templates" }) }] : []),
      ]} />

      {c.actions.length > 0 && (
        <section className="kcr-actions" aria-label="Action points">
          <div className="kcr-tab-head"><h3 className="kcr-h">Action points</h3><span className="kcr-grow" />{canWrite && left > 1 && <Button size="sm" variant="ghost" onClick={() => void all()}>Make tasks of them all</Button>}</div>
          <ul>
            {c.actions.map((a, i) => (
              <li key={i}><span>{a}</span>{canWrite && (made[i] === "done" ? <span className="kcr-made"><Icon name="check" size={14} sw={2} />In tasks</span> : <Button size="sm" loading={made[i] === "saving"} onClick={() => void task(i)}>Make a task</Button>)}</li>
            ))}
          </ul>
          {canWrite && left > 0 && <OpenToTeam ids={c.recordIds} />}
        </section>
      )}

      {/* what was typed when it was logged (the sample's own calls say the summary there too: once is enough) */}
      {c.notes?.trim() && c.notes.trim() !== c.summary.trim() && (
        <section aria-label="Notes">
          <div className="kcr-tab-head"><h3 className="kcr-h">Notes</h3><span className="kcr-grow" />{canWrite && c.interactionId && <Button size="sm" variant="ghost" icon="pen" onClick={() => void edit()}>Edit</Button>}</div>
          <p className="kcr-words">{c.notes}</p>
        </section>
      )}

      <section aria-label="Transcript">
        <div className="kcr-tab-head">
          <h3 className="kcr-h">Transcript</h3><span className="kcr-grow" />
          {lines.length > 6 && <input className="kfield" data-size="sm" data-variant="search" type="search" value={q} placeholder="Find in the transcript" aria-label="Find in the transcript" onChange={(e) => setQ(e.target.value)} />}
        </div>
        {lines.length === 0 ? (
          pasting !== null ? (
            <div className="kcr-paste">
              <textarea className="kfield" autoFocus rows={8} value={pasting} aria-label="Transcript" placeholder="Paste the transcript here" onChange={(e) => setPasting(e.target.value)} />
              <div className="kcr-tab-head"><span className="kcr-grow" /><Button size="sm" variant="ghost" onClick={() => setPasting(null)}>Cancel</Button><Button size="sm" variant="primary" disabled={!pasting.trim()} onClick={async () => { const p = parseTranscript("pasted.txt", pasting); if (await save({ transcript: p.text.slice(0, MAX_TRANSCRIPT), ...(p.durationMin && !c.durationMin ? { durationMin: p.durationMin } : {}) })) setPasting(null); }}>Save</Button></div>
            </div>
          ) : (
            <EmptyState size="sm" title="No transcript" body={canWrite ? "Paste one, or upload a .txt, .vtt or .srt file." : "Nobody has added one."} action={canWrite ? <span className="kcr-btns"><Button size="sm" onClick={() => setPasting("")}>Paste</Button><Button size="sm" icon="paperclip" onClick={() => file.current?.click()}>Upload</Button></span> : undefined} />
          )
        ) : shown.length === 0 ? <p className="kcr-quiet">Nothing in the transcript matches “{q.trim()}”.</p>
          : <ol className="kcr-lines" data-plain={!lines.some((l) => l.at) || undefined}>{shown.map((l, i) => <li key={i}><span className="kcr-num">{l.at}</span><p>{l.who && l.who !== shown[i - 1]?.who && <b>{l.who}</b>}{l.text}</p></li>)}</ol>}
        <input ref={file} type="file" hidden accept={TRANSCRIPT_TYPES.join(",")} aria-label="Upload a transcript" onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = "";
          if (f) readTranscript(f).then((p) => save({ transcript: p.text, ...(p.durationMin && !c.durationMin ? { durationMin: p.durationMin } : {}) }), (err: Error) => toast.error(err.message));
        }} />
      </section>
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} align="end" label="Call" items={[
        { id: "open", label: "Open on its own page", icon: "arrowUpRight", onSelect: () => go({ page: "calls", id: c.id }) },
        ...(crm.ai && (c.transcript || c.summary) ? [{ id: "follow", label: "Write a follow-up", icon: "mail", onSelect: () => void followUp() }] : []),
        ...(c.interactionId ? [{ id: "edit", label: "Edit", icon: "pen", onSelect: () => void edit() }, { id: "about", label: "Who it was with", icon: "users", onSelect: () => overlays.openMeeting(c.interactionId!) }] : []),
        ...(c.transcript ? [{ id: "copy", label: "Copy the transcript", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(c.transcript); } }, { id: "file", label: "Replace the transcript", icon: "paperclip", onSelect: () => file.current?.click() }] : []),
        // (a transcript is what people said: there's no kind of its own for it, so they say what's wrong)
        ...(on ? [{ id: "report", label: "Report call", icon: "flag" as const, divider: true, onSelect: () => askReport({ type: "other", workspaceId: crm.workspaceId, workspaceName: shell?.workspace.name, text: `A call: ${c.title}` }) }] : []),
        { id: "delete", label: "Delete call", icon: "trash", danger: true, divider: true, onSelect: () => { onDeleted(); remove({ id: c.id, message: "Call deleted", commit: () => deleteLogged(crm.backend, { activityId: c.interactionId, callId: c.id }), left: c.interactionId ? ["activity", c.interactionId] : ["call", c.id], done: () => { poke("calls", c.recordIds); poke("interactions", c.recordIds); } }); } },
      ]} />
    </article>
  );
}

export function RecordCalls({ record, canWrite, onOpenRecord, openId: first }: { record: CrmRecord; canWrite: boolean; onOpenRecord?(id: Id): void; /** the one to open first */ openId?: Id | null }) {
  const overlays = useOverlays();
  const { side, list } = useCalls(record.id);
  const [shown, setShown] = useState(80);
  const [openId, setOpenId] = useState<Id | null>(first ?? null);
  const open = openId ? list?.find((c) => c.id === openId) : undefined;
  useBackCloses(!!open, () => setOpenId(null));
  if (side.state === "error" && !list) return <Fail what="Calls" message={side.error} onRetry={side.reload} />;
  if (open) {
    return <CallDetail key={open.id} call={open} canWrite={canWrite} onOpenRecord={onOpenRecord} onDeleted={() => setOpenId(null)}
      onChange={(c) => side.set((l) => l?.map((x) => (x.id === c.id ? c : x)))} lead={<Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => setOpenId(null)}>All calls</Button>} />;
  }
  const log = () => overlays.logCall({ recordIds: [record.id] });
  return (
    <section className="kcr-tab" aria-label="Calls">
      {canWrite && !!list?.length && <div className="kcr-tab-head"><span className="kcr-grow" /><Button size="sm" icon="plus" onClick={log}>Log a call</Button></div>}
      {!list ? <Skeleton rows={3} kind="cards" />
        : list.length === 0 ? <EmptyState size="sm" title="No calls yet" body={canWrite ? "Log one with how it went, and add the transcript if you have it." : "Calls your team logs show here."} action={canWrite ? <Button size="sm" variant="primary" icon="plus" onClick={log}>Log a call</Button> : undefined} />
          : <ul className="kcr-notelist">{list.slice(0, shown).map((c) => <CallRow key={c.id} call={c} onOpen={() => setOpenId(c.id)} />)}</ul>}
      {list && <ShowMore what="Calls" rows={list.length} shown={shown} onShow={() => setShown(shown + 80)} />}
    </section>
  );
}
