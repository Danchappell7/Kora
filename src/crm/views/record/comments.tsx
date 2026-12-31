/* ============================================================
   KANBO CRM: talking about a record. Threads with replies, @mentions
   (they're told), reactions, resolve and reopen, edit, delete with
   undo. What's half-written stays while you look around.
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { CrmComment, CrmEntry, CrmRecord, Id, Member } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmojiPicker, EmptyState, Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import { resolveMentions } from "../../../components/taskDetailHelpers";
import { filterMembers } from "../../../lib/docBlocks";
import { useCrm } from "../../data/store";
import { MemberChip, Menu, RelTime, Skeleton } from "../../kit";
import { poke, useAround, useDeleteWithUndo, useQuickSave, useWithoutGone } from "./around";
import { Fail, isSend, MOD_ENTER } from "./bits";
import { plural } from "./dates";
import { canRead, listNames } from "./notes";
import { mentionAt } from "./quickAdd";
import { useToast } from "../../../components/Toast";
import { Folded } from "../../../components/safety/Folded";
import { useReport } from "../../shell/useReport";

const QUICK = ["👍", "🎉", "❤️", "👀"];
const draftKey = (me: Id, slot: string) => `kanbo-crm-comment:${me}:${slot}`;
const readDraftText = (k: string) => { try { return sessionStorage.getItem(k) ?? ""; } catch { return ""; } };
const keepDraftText = (k: string, v: string) => { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch { /* blocked */ } };
/** Where half-written words about a record are kept: its own box, and each reply's. */
const draftKeys = (me: Id, recordId: Id): string[] => { const own = draftKey(me, recordId); try { return Object.keys(sessionStorage).filter((k) => k === own || k.startsWith(`${own}:`)); } catch { return []; } };
/** What was being said about a record, and hasn't been sent. */
export const halfWritten = (me: Id, recordId: Id): string[] => draftKeys(me, recordId).map((k) => readDraftText(k).trim()).filter(Boolean);
/** This record was merged into another while it was open: what's half-written about it goes along. */
export function useDraftsFollow(recordId: Id): void {
  const me = useCrm().me.id, was = useRef(recordId);
  if (was.current === recordId) return;
  const from = draftKey(me, was.current), to = draftKey(me, recordId);
  for (const k of draftKeys(me, was.current)) { const next = to + k.slice(from.length); if (!readDraftText(next)) { keepDraftText(next, readDraftText(k)); keepDraftText(k, ""); } }
  was.current = recordId;
}

/** Words with the people in them picked out. Plain text otherwise: links open, nothing else is markup. */
export function CommentText({ body, mentions }: { body: string; mentions: Id[] }) {
  const crm = useCrm();
  const parts = useMemo(() => {
    const names = mentions.map((id) => crm.member(id)?.name).filter((n): n is string => !!n).sort((a, b) => b.length - a.length);
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(${[...names.map((n) => `@${esc(n)}(?![\\p{L}\\p{N}])`), "https?://[^\\s<>\"]+[^\\s<>\".,;:!?)\\]]"].join("|")})`, "giu");
    return body.split(re);
  }, [body, mentions, crm]);
  return <p className="kcr-words">{parts.map((p, i): ReactNode => (i % 2 === 0 || !p ? p : p.startsWith("@") ? <span key={i} className="kcr-at">{p}</span> : <a key={i} href={p} target="_blank" rel="noopener noreferrer nofollow">{p.replace(/^https?:\/\/(www\.)?/, "")}</a>))}</p>;
}

/** The box: grows as you type, "@" for people, ⌘Enter sends. */
export function CommentBox({ slot, initial = "", placeholder, action, onSend, onCancel, autoFocus, on }: {
  /** where a half-written comment is kept; none for an edit */ slot?: string; initial?: string; placeholder: string; action: string;
  onSend(body: string, mentions: Id[]): void | Promise<unknown>; onCancel?(): void; autoFocus?: boolean; /** the record it's about */ on?: Pick<CrmRecord, "objectId">;
}) {
  const crm = useCrm();
  const key = slot ? draftKey(crm.me.id, slot) : null;
  const [text, setText] = useState(() => initial || (key ? readDraftText(key) : ""));
  const [at, setAt] = useState<{ from: number; query: string; active: number } | null>(null);
  const picked = useRef<Member[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const people = useMemo(() => crm.members.filter((m) => m.role !== "guest"), [crm.members]);
  const found = at ? filterMembers(people, at.query, 6) : [];
  // somebody mentioned who can't open what it's about isn't told: better said now than wondered about
  const object = on && crm.object(on.objectId);
  const untold = object && text.includes("@") ? resolveMentions(text, picked.current, people).flatMap((x) => { const m = crm.member(x); return m && x !== crm.me.id && !canRead(object.access, m) ? [m.name.split(/\s+/)[0]!] : []; }) : [];
  const sent = useRef(false);
  const fit = useCallback(() => { const t = ref.current; if (t && t.clientWidth) { t.style.height = "auto"; t.style.height = `${Math.min(t.scrollHeight, 280)}px`; } }, []);
  useLayoutEffect(fit, [fit, text]);
  // the lines break somewhere else at another width (a panel dragged, a phone turned, a page still being laid out)
  useEffect(() => {
    const t = ref.current;
    if (!t || typeof ResizeObserver === "undefined") return;
    let was = 0;
    const ro = new ResizeObserver(() => { if (t.clientWidth !== was) { was = t.clientWidth; fit(); } });
    ro.observe(t);
    return () => ro.disconnect();
  }, [fit]);
  useEffect(() => { if (autoFocus) { const t = ref.current; t?.focus(); t?.setSelectionRange(t.value.length, t.value.length); } }, [autoFocus]);
  // where the cursor goes once new words are drawn: before the next letter typed, not a moment after, or the first few land the wrong way round
  const caretTo = useRef<number | null>(null);
  useLayoutEffect(() => { const n = caretTo.current; if (n === null) return; caretTo.current = null; ref.current?.focus(); ref.current?.setSelectionRange(n, n); });
  const change = (v: string) => { setText(v); if (key) keepDraftText(key, v); };
  const look = () => {
    const t = ref.current;
    const m = t && t.selectionStart === t.selectionEnd ? mentionAt(t.value, t.selectionStart) : null;
    setAt((was) => (m ? { ...m, active: was?.query === m.query ? was.active : 0 } : null));
  };
  const pick = (m: Member) => {
    if (!at) return;
    picked.current.push(m);
    const before = text.slice(0, at.from), after = text.slice(at.from + 1 + at.query.length);
    caretTo.current = before.length + m.name.length + 2;
    change(`${before}@${m.name} ${after.replace(/^ /, "")}`);
    setAt(null);
  };
  const send = () => {
    const body = text.trim();
    if (!body || sent.current) return;
    sent.current = true;
    const mentions = resolveMentions(body, picked.current, people);
    change("");
    picked.current = [];
    void Promise.resolve(onSend(body, mentions)).then(
      // it wasn't saved: the words go back in the box (unless something new is in it)
      (ok) => { if (ok === undefined) setText((t) => { if (t) return t; if (key) keepDraftText(key, body); return body; }); },
      () => setText((t) => t || body),
    ).finally(() => { sent.current = false; });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (at && found.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt({ ...at, active: (at.active + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length }); return; }
      if ((e.key === "Enter" && !isSend(e)) || e.key === "Tab") { e.preventDefault(); pick(found[at.active]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAt(null); return; }
    }
    if (isSend(e)) { e.preventDefault(); send(); }
    else if (e.key === "Escape" && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };
  return (
    <div className="kcr-box">
      <textarea ref={ref} className="kcr-box-in" data-focus-ring="none" rows={1} value={text} placeholder={placeholder} aria-label={placeholder} maxLength={10000}
        aria-controls={at && found.length ? `${id}-who` : undefined} aria-activedescendant={at && found.length ? `${id}-${at.active}` : undefined} aria-autocomplete="list"
        onChange={(e) => { change(e.target.value); look(); }} onKeyUp={(e) => { if (/^(Arrow|Home|End)/.test(e.key)) look(); }} onClick={look} onBlur={() => window.setTimeout(() => setAt(null), 120)} onKeyDown={onKeyDown} />
      {at && found.length > 0 && (
        <div className="kcr-at-list" id={`${id}-who`} role="listbox" aria-label="People to mention">
          {found.map((m, i) => (
            <div key={m.id} id={`${id}-${i}`} role="option" aria-selected={i === at.active} className="kcr-at-opt" onMouseDown={(e) => { e.preventDefault(); pick(m); }} onPointerMove={() => { if (at.active !== i) setAt({ ...at, active: i }); }}><MemberChip id={m.id} /></div>
          ))}
        </div>
      )}
      <div className="kcr-box-foot">
        <IconButton icon="user" size="sm" label="Mention someone" onClick={() => {
          const t = ref.current; if (!t) return;
          const p = t.selectionStart, gap = p && !/\s/.test(text[p - 1]) ? " @" : "@";
          caretTo.current = p + gap.length;
          change(text.slice(0, p) + gap + text.slice(p));
          setAt({ from: p + gap.length - 1, query: "", active: 0 });
        }} />
        <span className="kcr-grow" />
        {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}
        <Button size="sm" variant={text.trim() ? "primary" : "secondary"} disabled={!text.trim()} kbd={text.trim() ? MOD_ENTER : undefined} onClick={send}>{action}</Button>
      </div>
      {object && untold.length > 0 && <p className="kcr-quiet kcr-shutout kcr-untold" role="status"><Icon name="lock" size={12} sw={2} />{listNames(untold)} can't see {object.plural.toLowerCase()}, so won't be told.</p>}
    </div>
  );
}

function One({ c, on, reply, found, canWrite, onEdit, onDelete, onReact, onReply, onResolve }: {
  c: CrmComment; /** the list it was said on */ on?: string; reply?: boolean; found?: boolean; canWrite: boolean; onEdit(body: string, mentions: Id[]): Promise<unknown>; onDelete(): void; onReact(emoji: string): void; onReply?(): void; onResolve?(): void;
}) {
  const crm = useCrm();
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const more = useRef<HTMLButtonElement>(null), add = useRef<HTMLButtonElement>(null);
  const mine = c.createdBy === crm.me.id;
  const report = useReport();
  const reactions = Object.entries(c.reactions).filter(([, ids]) => ids.length);
  const items = [
    ...(mine ? [{ id: "edit", label: "Edit", icon: "pen", onSelect: () => setEditing(c.body) }] : []),
    { id: "copy", label: "Copy the words", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(c.body); } },
    ...(report && !mine ? [{ id: "report", label: "Report", icon: "flag", divider: true, onSelect: () => report("crm_comment", c.id, { by: c.createdBy, text: c.body }) }] : []),
    ...(mine || crm.isAdmin ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, divider: mine || !report, onSelect: onDelete }] : []),
  ];
  return (
    <div className="kcr-comment" data-reply={reply || undefined} data-focus={found || undefined} id={`comment-${c.id}`}>
      <div className="kcr-comment-head">
        <MemberChip id={c.createdBy} size={20} />
        <RelTime iso={c.createdAt} className="kcr-when" />
        {c.editedAt && <span className="kcr-when">edited</span>}
        <span className="kcr-grow" />
        {editing === null && (
          <span className="kcr-comment-acts">
            {canWrite && <IconButton ref={add} icon="plus" size="sm" label="React" aria-haspopup="dialog" aria-expanded={emoji} onClick={() => setEmoji(true)} />}
            {onReply && canWrite && <IconButton icon="reply" size="sm" label="Reply" onClick={onReply} />}
            {onResolve && canWrite && <IconButton icon={c.resolvedAt ? "undo" : "check"} size="sm" label={c.resolvedAt ? "Reopen" : "Resolve"} onClick={onResolve} />}
            <IconButton ref={more} icon="more" size="sm" label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
          </span>
        )}
      </div>
      {editing !== null
        ? <CommentBox initial={editing} placeholder="Edit your comment" action="Save" autoFocus onCancel={() => setEditing(null)} onSend={(b, m) => {
          setEditing(null);
          // not saved: the box comes back with the words still in it
          return b === c.body ? Promise.resolve(c) : onEdit(b, m).then((ok) => { if (ok === undefined) setEditing(b); return ok; });
        }} />
        : <Folded by={c.createdBy} what="Comment"><CommentText body={c.body} mentions={c.mentions} /></Folded>}
      {on && <p className="kcr-when kcr-comment-on">In {on}</p>}
      {reactions.length > 0 && (
        <div className="kcr-reactions">
          {reactions.map(([e, ids]) => {
            const names = ids.map((i) => (i === crm.me.id ? "You" : crm.member(i)?.name ?? "Someone")).join(", ");
            return <button key={e} type="button" className="kcr-react" aria-pressed={ids.includes(crm.me.id)} disabled={!canWrite} title={names} aria-label={`${e} ${ids.length}, ${names}`} onClick={() => onReact(e)}><span aria-hidden="true">{e}</span><span className="kcr-num">{ids.length}</span></button>;
          })}
        </div>
      )}
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} items={items} align="end" label="Comment" />
      <Popover anchorRef={add} open={emoji} onClose={() => setEmoji(false)} role="dialog" label="React" align="end">
        <div className="kcr-quick">{QUICK.map((e) => <button key={e} type="button" aria-label={`React with ${e}`} onClick={() => { onReact(e); setEmoji(false); }}>{e}</button>)}</div>
        <EmojiPicker onPick={(e) => { onReact(e); setEmoji(false); }} />
      </Popover>
    </div>
  );
}

/** A record's comments, or only those on one of its places in a list. */
export function useComments(recordId: Id, entryId?: Id | null) {
  const side = useAround<CrmComment[]>("comments", recordId, (b) => (entryId ? b.entryComments(entryId) : b.comments(recordId)), entryId ? `entry:${entryId}` : "");
  const list = useWithoutGone(side.data);
  return { side, list };
}

/** Write a comment, wherever the box is. Resolves undefined when it didn't save. */
export function useAddComment(recordId: Id, side: ReturnType<typeof useComments>["side"]) {
  const crm = useCrm();
  const save = useQuickSave();
  return (body: string, mentions: Id[], threadId: Id | null = null, entryId: Id | null = null) => {
    const temp: CrmComment = { id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, workspaceId: crm.workspaceId, recordId, entryId, threadId, body, mentions, reactions: {}, resolvedAt: null, createdBy: crm.me.id, createdAt: new Date().toISOString(), editedAt: null };
    return save(side, (l) => [...l, temp], () => crm.backend.saveComment({ recordId, entryId, threadId, body, mentions }), (l, saved) => [...l.filter((x) => x.id !== temp.id && x.id !== saved.id), saved]);
  };
}

/** Which list each comment made on a list was made on: entry id → the list's name. */
export function useListNames(recordId: Id, list: CrmComment[] | undefined): Map<Id, string> {
  const crm = useCrm();
  const some = !!list?.some((c) => c.entryId);
  const side = useAround<CrmEntry[]>("entries", some ? recordId : null, (b) => (some ? b.entriesOfRecord(recordId) : Promise.resolve([])), "for-comments");
  return useMemo(() => new Map((side.data ?? []).flatMap((e) => { const l = crm.list(e.listId); return l ? [[e.id, l.name] as const] : []; })), [side.data, crm]);
}

/** `entryId`: only what's been said about it on that list, and new ones are said there too. */
export function Comments({ record, entryId, canWrite, focusId }: { record: CrmRecord; entryId?: Id | null; canWrite: boolean; focusId?: Id | null }) {
  const crm = useCrm();
  const toast = useToast();
  useDraftsFollow(record.id);
  const { side, list } = useComments(record.id, entryId);
  const lists = useListNames(record.id, entryId ? undefined : list);
  const save = useQuickSave();
  const remove = useDeleteWithUndo();
  const add = useAddComment(record.id, side);
  const [replyTo, setReplyTo] = useState<Id | null>(null);
  const [showDone, setShowDone] = useState(false);
  const threads = useMemo(() => {
    const byTime = [...(list ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const heads = byTime.filter((c) => !c.threadId);
    // (a reply whose first comment has gone goes with it)
    return heads.map((head) => ({ head, replies: byTime.filter((c) => c.threadId === head.id) }));
  }, [list]);
  const open = threads.filter((t) => !t.head.resolvedAt), done = threads.filter((t) => t.head.resolvedAt);
  useEffect(() => {
    if (!focusId || !list) return;
    const t = threads.find((x) => x.head.id === focusId || x.replies.some((r) => r.id === focusId));
    if (t?.head.resolvedAt) setShowDone(true);
    requestAnimationFrame(() => document.getElementById(`comment-${focusId}`)?.scrollIntoView?.({ block: "center" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, !!list]);

  const patch = (c: CrmComment, p: Partial<CrmComment>) =>
    save(side, (l) => l.map((x) => (x.id === c.id ? { ...x, ...p } : x)), () => crm.backend.saveComment({ id: c.id, ...p }), (l, s) => l.map((x) => (x.id === c.id ? s : x)));
  const react = (c: CrmComment, e: string) => {
    const had = c.reactions[e] ?? [];
    const ids = had.includes(crm.me.id) ? had.filter((i) => i !== crm.me.id) : [...had, crm.me.id];
    const reactions = { ...c.reactions, [e]: ids };
    if (!ids.length) delete reactions[e];
    void patch(c, { reactions });
  };
  const resolve = (c: CrmComment) => {
    const to = c.resolvedAt ? null : new Date().toISOString();
    void patch(c, { resolvedAt: to });
    if (to) toast.action("Thread resolved", "Undo", () => { void patch({ ...c, resolvedAt: to }, { resolvedAt: null }); }, { key: `resolve-${c.id}` });
  };
  const drop = (c: CrmComment, replies: number) => remove({
    id: c.id, message: replies ? `Comment and ${plural(replies, "reply", "replies")} deleted` : "Comment deleted",
    commit: () => crm.backend.deleteComment(c.id), left: ["comment", c.id], done: () => poke("comments", [record.id]),
  });

  if (side.state === "error" && !list) return <Fail what="Comments" message={side.error} onRetry={side.reload} />;
  if (!list) return <Skeleton rows={3} kind="text" label="Loading comments" />;
  const thread = ({ head, replies }: typeof threads[number]) => (
    <li key={head.id} className="kcr-thread" data-resolved={!!head.resolvedAt || undefined}>
      <One c={head} on={head.entryId ? lists.get(head.entryId) : undefined} found={focusId === head.id} canWrite={canWrite} onEdit={(body, mentions) => patch(head, { body, mentions, editedAt: new Date().toISOString() })} onDelete={() => drop(head, replies.length)} onReact={(e) => react(head, e)} onReply={() => setReplyTo(head.id)} onResolve={() => resolve(head)} />
      {replies.map((r) => <One key={r.id} c={r} reply found={focusId === r.id} canWrite={canWrite} onEdit={(body, mentions) => patch(r, { body, mentions, editedAt: new Date().toISOString() })} onDelete={() => drop(r, 0)} onReact={(e) => react(r, e)} />)}
      {replyTo === head.id
        ? <div className="kcr-replybox"><CommentBox on={record} slot={`${record.id}:${head.id}`} placeholder="Reply" action="Reply" autoFocus onCancel={() => setReplyTo(null)} onSend={async (b, m) => { const ok = await add(b, m, head.id, head.entryId ?? entryId ?? null); if (ok) setReplyTo(null); return ok; }} /></div>
        : canWrite && replies.length > 0 && !head.resolvedAt && <button type="button" className="kcr-textbtn kcr-replylink" onClick={() => setReplyTo(head.id)}>Reply</button>}
    </li>
  );
  return (
    <section className="kcr-comments" aria-label="Comments">
      {canWrite && <CommentBox on={record} slot={entryId ? `entry:${entryId}` : record.id} placeholder={`Comment on ${record.name || "this record"}`} action="Comment" onSend={(b, m) => add(b, m, null, entryId ?? null)} />}
      {threads.length === 0 && <EmptyState size="sm" title="No comments yet" body={canWrite ? "Write one above. Type @ to bring a teammate in." : "Comments from your team show here."} />}
      {/* newest thread first; inside a thread, in the order they were said */}
      <ul className="kcr-threads">{[...open].reverse().map(thread)}</ul>
      {done.length > 0 && (
        <>
          <button type="button" className="kcr-fold" aria-expanded={showDone} onClick={() => setShowDone((s) => !s)}><Icon name={showDone ? "chevronDown" : "chevronRight"} size={14} sw={2} />{plural(done.length, "resolved thread")}</button>
          {showDone && <ul className="kcr-threads">{[...done].reverse().map(thread)}</ul>}
        </>
      )}
    </section>
  );
}
