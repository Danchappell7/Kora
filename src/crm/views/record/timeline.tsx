/* ============================================================
   KANBO CRM: everything that has happened around a record, newest
   first, under day headings. timelineModel.ts decides what a line is;
   this file reads the sources, draws the lines and keeps the filter.
   ============================================================ */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Change, CrmCall, CrmFile, CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, StatusGlyph } from "../../../components/primitives";
import type { IconName } from "../../../data/types";
import { useCrm, useNow } from "../../data/store";
import { AnyIcon, MemberChip, Skeleton } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { useWho } from "../email/ConversationList";
import { ThreadView } from "../email/ThreadView";
import { conversations, shareFor } from "../email/lib";
import { ActivityMenu, ActivityTitle, canEditActivity, Guests, isHidden, isProtected, KindValues, useActivityKinds } from "./activity";
import { useAround, useGone, usePaged } from "./around";
import { Fail, MoreBelow, ShownValue } from "./bits";
import { useInteractions } from "./calls";
import { CommentBox, CommentText, useAddComment, useComments, useDraftsFollow, useListNames } from "./comments";
import { clock, dayAndTime, dayHeading, dayInSentence, dayOf, fileSize, minutes, plural } from "./dates";
import { notePreview, noteTitle, useNotes } from "./notes";
import { useRecordTasks } from "./tasks";
import { linkOf } from "./files";
import { buildTimeline, byDay, SOURCE_WORDS, TIMELINE_KINDS, type FoldedChange, type TimelineItem, type TimelineKind } from "./timelineModel";
import { Folded } from "../../../components/safety/Folded";
import { FORMER_MEMBER } from "../../../lib/formerMember";

const PAGE = 60;
const ICON: Record<TimelineKind, IconName> = { email: "mail", meeting: "calendar", call: "phone", activity: "check", note: "notes", task: "tasks", comment: "message", change: "pen", file: "paperclip" };

/** Where a line leads: the record page and the peek each answer in their own way. */
export interface TimelineLinks { tab(id: "notes" | "tasks" | "files" | "calls" | "emails", /** the note, task, file or call to open there */ item?: Id): void; comment(id: Id): void; record(id: Id): void }

export function useTimeline(record: CrmRecord, only: ReadonlySet<TimelineKind> | null, kindIds: ReadonlySet<Id> | null = null) {
  const changes = usePaged<Change>("changes", record.id, "", PAGE, (b, last, limit) => b.changes({ recordId: record.id, before: last?.id, limit }));
  const inter = useInteractions(record, undefined, PAGE);
  const notes = useNotes(record.id), tasks = useRecordTasks(record.id), comments = useComments(record.id);
  const calls = useAround<CrmCall[]>("calls", record.id, (b) => b.calls({ recordId: record.id }));
  const files = useAround<CrmFile[]>("files", record.id, (b) => b.files(record.id));
  const gone = useGone();
  const crm = useCrm();
  // what an archived attribute held is still history; a relationship that's on no page, because what it links to is switched off or isn't theirs to open, isn't
  const told = useCallback((id: Id) => {
    const a = crm.attr(id);
    return !a || a.archived || a.type !== "record" || crm.attrsOf(a.listId ? { listId: a.listId } : { objectId: a.objectId! }).includes(a);
  }, [crm]);
  const met = useMemo(() => (gone.size ? inter.items.filter((i) => !gone.has(i.id)) : inter.items), [inter.items, gone]);
  // (a call deleted from here takes its transcript with it)
  const said = useMemo(() => (calls.data ?? []).filter((c) => !gone.has(c.id) && !(c.interactionId && gone.has(c.interactionId))), [calls.data, gone]);
  const kept = useMemo(() => (files.data ?? []).filter((f) => !gone.has(f.id)), [files.data, gone]);
  const items = useMemo(() => buildTimeline({
    changes: changes.items, changesDone: changes.done, interactions: met, interactionsDone: inter.done,
    notes: notes.list ?? [], tasks: tasks.list ?? [], comments: comments.list ?? [], calls: said, files: kept,
  }, only, kindIds, told), [changes.items, changes.done, met, inter.done, notes.list, tasks.list, comments.list, said, kept, only, kindIds, told]);
  const wants = (...k: TimelineKind[]) => !only || only.size === 0 || k.some((x) => only.has(x));
  const wantChanges = wants("change"), wantInter = wants("email", "meeting", "call", "activity");
  const sides = [notes.side, tasks.side, comments.side, calls, files];
  const loading = (wantChanges && changes.state === "loading") || (wantInter && inter.state === "loading") || sides.some((s) => s.state === "loading" && !s.data);
  const error = changes.error ?? inter.error ?? sides.find((s) => s.state === "error")?.error ?? null;
  const more = useCallback(() => {
    // the source that stops first is the one holding the list back
    const end = (p: { items: { at: string }[] }) => (p.items.length ? Date.parse(p.items[p.items.length - 1].at) : 0);
    const a = wantChanges && !changes.done, b = wantInter && !inter.done;
    if (a && (!b || end(changes) >= end(inter))) changes.more();
    else if (b) inter.more();
  }, [changes, inter, wantChanges, wantInter]);
  const retry = () => { if (changes.error) changes.retry(); if (inter.error) inter.retry(); for (const s of sides) if (s.state === "error") s.reload(); };
  return { items, loading, error, busy: changes.busy || inter.busy, done: (!wantChanges || changes.done) && (!wantInter || inter.done), more, retry, comments };
}

/* ---------------- one line ---------------- */
function Who({ id, source }: { id: Id | null; source?: Change["source"] }) {
  const crm = useCrm();
  if (id) return <b>{id === crm.me.id ? "You" : crm.member(id)?.name ?? "Someone who left"}</b>;
  return <b>{source === "person" || source === "import" ? "Someone" : "Kanbo"}</b>;
}

function ValueLine({ v, record, onRecord, unnamed }: { v: FoldedChange; record: CrmRecord; onRecord(id: Id): void; /** the sentence above it has just said which detail */ unnamed?: boolean }) {
  const crm = useCrm();
  const attr = crm.attr(v.attributeId);
  if (!attr) return <span className="kcr-none">A detail that has since been deleted</span>;
  const had = v.old !== null && v.old !== undefined;
  return (
    <span className="kcr-change">
      {!unnamed && <span className="kcr-change-a">{attr.title}</span>}
      {had && <><ShownValue attr={attr} value={v.old} record={record} onOpenRecord={onRecord} /><Icon name="arrowRight" size={12} sw={2} /><span className="sr-only">became</span></>}
      <ShownValue attr={attr} value={v.new} record={record} onOpenRecord={onRecord} />
    </span>
  );
}

function ChangeLine({ item, record, links }: { item: Extract<TimelineItem, { kind: "change" }>; record: CrmRecord; links: TimelineLinks }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const list = item.listId ? crm.list(item.listId)?.name ?? "a list" : null;
  const how = SOURCE_WORDS[item.source] ? ` ${SOURCE_WORDS[item.source]}` : "";
  const n = item.values.length;
  const one = n === 1 ? crm.attr(item.values[0].attributeId) : undefined;
  const words: Record<Exclude<typeof item.what, "values">, string> = {
    created: `created this record${how}`, deleted: "deleted this record", restored: "restored this record", merged: "merged another record into this one",
    entry_added: `added it to ${list ?? "a list"}${how}`, entry_removed: `removed it from ${list ?? "a list"}${how}`,
  };
  const say = item.what === "values" ? (n === 1 ? `${item.values[0].old == null ? "set" : item.values[0].new == null ? "cleared" : "changed"} ${one?.title ?? "a detail"}${list ? ` in ${list}` : ""}${how}` : `changed ${n} details${list ? ` in ${list}` : ""}${how}`) : words[item.what];
  return (
    <>
      <p className="kcr-line"><Who id={item.who} source={item.source} /> {say}
        {(item.what !== "values" ? n > 0 : n > 1) && <button type="button" className="kcr-textbtn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide" : item.what === "values" ? "Show them" : `Show ${plural(n, "detail")}`}</button>}
      </p>
      {item.what === "values" && n === 1 && one && item.values[0].new != null && <ValueLine v={item.values[0]} record={record} onRecord={links.record} unnamed />}
      {open && <ul className="kcr-changes">{item.values.map((v) => <li key={`${v.entryId ?? ""}${v.attributeId}`}><ValueLine v={v} record={record} onRecord={links.record} /></li>)}</ul>}
    </>
  );
}

function EmailLine({ item }: { item: Extract<TimelineItem, { kind: "email" }> }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const latest = item.interactions[0], n = item.interactions.length;
  const level = shareFor(latest, crm.me.id, crm.mailboxes);
  const mine = useMemo(() => new Set(crm.mailboxes.map((m) => m.address.toLowerCase())), [crm.mailboxes]);
  const c = conversations(item.interactions, (i) => shareFor(i, crm.me.id, crm.mailboxes))[0];
  const { who } = useWho(c ?? latest, latest.userId, mine); // (sent to a bare address: the CRM knows whose it is)
  return (
    <>
      <button type="button" className="kcr-linebtn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="kcr-line-t">{isProtected(latest, crm.me.id) || level === "metadata" ? <ActivityTitle i={{ ...latest, title: null }} /> : latest.title || "No subject"}</span>
        <span className="kcr-line-s">{latest.direction === "out" ? "Sent to " : "From "}{c ? who : "someone"}{n > 1 ? ` · ${n} emails` : ""}</span>
      </button>
      {open && <div className="kcr-inline"><ThreadView interaction={latest} siblings={item.interactions} embedded /></div>}
    </>
  );
}

function Line({ item, record, links, on }: { item: TimelineItem; record: CrmRecord; links: TimelineLinks; /** the list a comment was made on */ on?: string }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const kinds = useActivityKinds();
  const now = new Date();
  switch (item.kind) {
    case "change": return <ChangeLine item={item} record={record} links={links} />;
    case "email": return <EmailLine item={item} />;
    case "meeting": {
      const i = item.interaction, len = i.endsAt ? Math.round((Date.parse(i.endsAt) - Date.parse(i.at)) / 60000) : 0, ahead = Date.parse(i.at) > now.getTime();
      return (
        <button type="button" className="kcr-linebtn" onClick={() => overlays.openMeeting(i.id)}>
          <span className="kcr-line-t"><ActivityTitle i={i} /></span>
          <span className="kcr-line-s">{ahead ? `${dayAndTime(i.at, now)} · ` : "Met with "}<Guests i={i} none="nobody listed" />{len > 0 ? ` · ${minutes(len)}` : ""}</span>
        </button>
      );
    }
    case "activity": {
      const i = item.interaction, kind = kinds.of(i);
      return (
        <button type="button" className="kcr-linebtn" onClick={() => overlays.openMeeting(i.id)}>
          <span className="kcr-line-t"><ActivityTitle i={i} /></span>
          {(i.place || (kind?.name ?? "Activity") !== i.title) && <span className="kcr-line-s">{[(kind?.name ?? "Activity") !== i.title && (kind?.name ?? "Activity"), i.place].filter(Boolean).join(" · ")}</span>}
          <KindValues i={i} kind={kind} />
          {i.body && <span className="kcr-line-p">{i.body}</span>}
        </button>
      );
    }
    case "call": {
      const i = item.interaction, c = item.call;
      return (
        <button type="button" className="kcr-linebtn" onClick={() => { if (!c && i) overlays.openMeeting(i.id); else links.tab("calls", c?.id); }}>
          <span className="kcr-line-t">{!c && i && isHidden(i, crm.me.id) ? <ActivityTitle i={i} /> : c?.title || i?.title || "Call"}</span>
          <span className="kcr-line-s">{[i?.outcome, c?.durationMin ? minutes(c.durationMin) : null, c?.transcript ? "transcript" : null].filter(Boolean).join(" · ") || "Logged"}</span>
          {(c?.summary || i?.body) && <span className="kcr-line-p">{c?.summary || i?.body}</span>}
        </button>
      );
    }
    case "note": return (
      <button type="button" className="kcr-linebtn" onClick={() => links.tab("notes", item.note.id)}>
        <span className="kcr-line-t">{noteTitle(item.note)}</span>
        {notePreview(item.note) && <span className="kcr-line-p">{notePreview(item.note)}</span>}
      </button>
    );
    case "task": return (
      <button type="button" className="kcr-linebtn" data-row="" onClick={() => links.tab("tasks", item.task.id)}>
        <StatusGlyph status={item.task.done ? "done" : "todo"} size={14} readOnly />
        <span className="kcr-line-t" data-done={item.task.done || undefined}>{item.task.title}</span>
        <span className="kcr-line-s">{item.task.dueDate && !item.task.done ? `Due ${dayInSentence(item.task.dueDate, now)}` : ""}{item.task.assigneeId ? ` · ${crm.member(item.task.assigneeId)?.name ?? ""}` : ""}</span>
      </button>
    );
    case "comment": return (
      <div className="kcr-line-b">
        <p className="kcr-line">{item.who ? <Who id={item.who} /> : <b>{FORMER_MEMBER}</b>} commented{on ? ` in ${on}` : ""}</p>
        <Folded by={item.who}><CommentText body={item.comment.body} mentions={item.comment.mentions} /></Folded>
        <button type="button" className="kcr-textbtn" onClick={() => links.comment(item.comment.id)}>{item.replies ? plural(item.replies, "reply", "replies") : "Reply"}{item.comment.resolvedAt ? ", resolved" : ""}</button>
      </div>
    );
    case "file": {
      const url = linkOf(item.file);
      return url
        ? <a className="kcr-linebtn" href={url} target="_blank" rel="noopener noreferrer"><span className="kcr-line-t">{item.file.name}</span><span className="kcr-line-s">Link added<span className="sr-only">, opens in a new tab</span></span></a>
        : <button type="button" className="kcr-linebtn" onClick={() => links.tab("files", item.file.id)}><span className="kcr-line-t">{item.file.name}</span><span className="kcr-line-s">File added · {fileSize(item.file.size)}</span></button>;
    }
  }
}

/** how much of what's booked ahead shows above what has happened, until the rest is asked for */
const AHEAD = 5;
export function TimelineList({ items, record, links, flat, reading }: { /** older ones are still coming: if everything here is still to come, there may be sooner */ reading?: boolean; items: TimelineItem[]; record: CrmRecord; links: TimelineLinks; /** no day headings: each line says its own day */ flat?: boolean }) {
  const now = useNow(), crm = useCrm(), kinds = useActivityKinds();
  const lists = useListNames(record.id, useMemo(() => items.flatMap((i) => (i.kind === "comment" ? [i.comment] : [])), [items]));
  const logged = (i: TimelineItem) => ((i.kind === "meeting" || i.kind === "call" || i.kind === "activity") && i.interaction && canEditActivity(i.interaction, crm) ? i.interaction : null);
  const li = (i: TimelineItem) => (
    <li key={i.id} className="kcr-item" data-kind={i.kind}>
      <span className="kcr-item-i" aria-hidden="true" title={i.kind === "activity" ? kinds.of(i.interaction)?.name : undefined}>{i.kind === "activity" && kinds.of(i.interaction) ? <AnyIcon name={kinds.of(i.interaction)!.icon} size={14} /> : i.kind === "file" && linkOf(i.file) ? <Icon name="link" size={14} sw={1.75} /> : <Icon name={ICON[i.kind]} size={14} sw={1.75} />}</span>
      <div className="kcr-item-b"><Line item={i} record={record} links={links} on={i.kind === "comment" && i.comment.entryId ? lists.get(i.comment.entryId) : undefined} /></div>
      {logged(i) && !flat && <ActivityMenu i={logged(i)!} call={i.kind === "call" ? i.call : undefined} />}
      {i.kind !== "change" && i.kind !== "comment" && i.who && <span className="kcr-item-w"><MemberChip id={i.who} nameless size={16} /></span>}
      <time className={flat ? "kcr-item-t kcr-when" : "kcr-item-t kcr-num"} dateTime={i.at} title={dayAndTime(i.at, now)}>{flat ? dayAndTime(i.at, now).split(",")[0] : clock(i.at)}</time>
    </li>
  );
  const [all, setAll] = useState(false);
  if (flat) return <ol className="kcr-timeline">{items.map(li)}</ol>;
  if (reading && items.length > 0 && Date.parse(items[items.length - 1].at) > now.getTime()) return <Skeleton rows={6} />;
  return (
    <>
      {byDay(items, now).map((d) => (
        <section key={d.day} className="kcr-day" aria-label={d.day === "upcoming" ? "Coming up" : dayHeading(d.day, now)}>
          <h3 className="kcr-day-h">{d.day === "upcoming" ? "Coming up" : dayHeading(d.day, now)}</h3>
          <ol className="kcr-timeline">{(d.day === "upcoming" && !all ? d.items.slice(0, AHEAD) : d.items).map(li)}</ol>
          {d.day === "upcoming" && d.items.length > AHEAD && <button type="button" className="kcr-textbtn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${d.items.length} booked ahead`}</button>}
        </section>
      ))}
    </>
  );
}

/* ---------------- the tab ---------------- */
const FILTER = "kanbo-crm-timeline";
const KINDS = "kanbo-crm-timeline-kinds";
const readKinds = (): Set<Id> => { try { const l = JSON.parse(localStorage.getItem(KINDS) ?? "[]") as unknown[]; return new Set(l.filter((x): x is string => typeof x === "string").slice(0, 50)); } catch { return new Set(); } };
const readFilter = (): Set<TimelineKind> => { try { const l = JSON.parse(localStorage.getItem(FILTER) ?? "[]") as string[]; return new Set(TIMELINE_KINDS.map((k) => k.kind).filter((k) => l.includes(k))); } catch { return new Set(); } };

export function Timeline({ record, canWrite, links }: { record: CrmRecord; canWrite: boolean; links: TimelineLinks }): JSX.Element {
  const [only, setOnly] = useState(readFilter);
  const { kinds } = useActivityKinds();
  const [kindIds, setKindIds] = useState(readKinds);
  // a kind deleted since it was picked doesn't hide everything
  const some = useMemo(() => new Set([...kindIds].filter((id) => kinds.some((k) => k.id === id))), [kindIds, kinds]);
  const t = useTimeline(record, only, some);
  useDraftsFollow(record.id);
  const add = useAddComment(record.id, t.comments.side);
  useEffect(() => { try { localStorage.setItem(FILTER, JSON.stringify([...only])); localStorage.setItem(KINDS, JSON.stringify([...kindIds])); } catch { /* blocked */ } }, [only, kindIds]);
  // the furthest ahead comes first: read on until something has happened, so that what's shown is what's next
  const unsure = !t.done && !t.error && t.items.length > 0 && Date.parse(t.items[t.items.length - 1].at) > Date.now(), { busy, more } = t;
  useEffect(() => { if (unsure && !busy) more(); }, [unsure, busy, more]);
  const flip = (k: TimelineKind) => { if (k === "activity" && only.has(k)) setKindIds(new Set()); setOnly((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; }); };
  const flipKind = (id: Id) => {
    const n = new Set(some); if (n.has(id)) n.delete(id); else n.add(id);
    setKindIds(n);
    setOnly((s) => { const o = new Set(s); if (n.size) o.add("activity"); else o.delete("activity"); return o; });
  };
  const everything = () => { setOnly(new Set()); setKindIds(new Set()); };
  const kindWords = [...some].map((id) => kinds.find((k) => k.id === id)!.name);
  const empty: ReactNode = only.size
    ? <EmptyState size="sm" title={`No ${[...only].flatMap((k) => (k === "activity" && kindWords.length ? kindWords : [TIMELINE_KINDS.find((x) => x.kind === k)!.label.toLowerCase()])).join(" or ")} yet`} action={<Button size="sm" onClick={everything}>Show everything</Button>} />
    : <EmptyState size="sm" title="Nothing has happened yet" body="Changes, email, meetings, notes and comments show here as they happen." />;
  return (
    <section className="kcr-tab" aria-label="Activity">
      {canWrite && <CommentBox on={record} slot={record.id} placeholder={`Comment on ${record.name || "this record"}`} action="Comment" onSend={(b, m) => add(b, m)} />}
      <div className="kcr-filter" role="group" aria-label="Show">
        <button type="button" aria-pressed={only.size === 0} onClick={everything}>Everything</button>
        {TIMELINE_KINDS.map((k) => <button key={k.kind} type="button" aria-pressed={only.has(k.kind) && !(k.kind === "activity" && some.size > 0)} onClick={() => flip(k.kind)}>{k.label}</button>)}
        {kinds.filter((k) => !k.archived || some.has(k.id)).map((k) => <button key={k.id} type="button" aria-pressed={some.has(k.id)} onClick={() => flipKind(k.id)}>{k.name}</button>)}
      </div>
      {t.error && !t.items.length ? <Fail what="Activity" message={t.error} onRetry={t.retry} />
        : t.loading && !t.items.length ? <Skeleton rows={6} />
          : t.items.length === 0 && t.done ? empty
            : <TimelineList items={t.items} record={record} links={links} reading={unsure} />}
      {t.error && t.items.length > 0 && <Fail what="Some of this" message={t.error} onRetry={t.retry} />}
      {!t.done && !t.error && !(t.loading && !t.items.length) && <MoreBelow busy={t.busy} onMore={t.more} />}
      {t.done && t.items.length > 8 && <p className="kcr-end">That's everything, back to {dayHeading(dayOf(t.items[t.items.length - 1].at).toISOString(), new Date())}</p>}
    </section>
  );
}
