/* ============================================================
   KANBO CRM: writing a note. The same words, blocks and keys as a
   project doc (lib/docBlocks and docs/docDom do the thinking, docs.css
   the look): headings, lists, checklists, quotes, "/" for blocks, "@" for
   people, Markdown as you type, ⌘B/I/E/K, paste, ⌘Z.

   components/docs/DocEditor itself saves to project docs only, so this is
   the note's own surface over the same model, with docs/docSaver doing
   the autosave: two seconds after you stop, and when you leave. What
   hasn't been saved is kept in this browser (noteDrafts) and put back.

   Two people can write in it at once. Each save goes in only on the copy
   it was written on; when somebody else's got there first, theirs and
   these are put together (noteMerge) and saved again, so nobody's words
   are ever written over. Theirs show here as soon as they're saved.

   Two things a project doc doesn't have: a record, from "@", and a
   picture, pasted, dropped or chosen (noteBody says how they're kept).
   ============================================================ */
import {
  forwardRef, Fragment, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent, type CSSProperties, type KeyboardEvent,
} from "react";
import type { CrmRecord, Id, Member } from "../../../../supabase/functions/_shared/crm/types";
import type { DocBlock, DocBlockType, DocMark, DocSaveState, DocSpan, ProjectDoc } from "../../../data/types";
import { Button, Icon, Kbd } from "../../../components/primitives";
import { caretOnEdgeLine, caretRect, getSelectionOffsets, readSpans, renderSpans, setSelectionOffsets } from "../../../components/docs/docDom";
import { createDocSaver, type DocSaver } from "../../../components/docs/docSaver";
import {
  BLOCK_LABEL, blockPlainText, blockText, changeBlockType, cleanLinkInput, concatSpans, deleteRange, docKey, emptyBlock, ensureEditable, filterMembers,
  filterSlashCommands, hasMark, indentBlock, insertSpans, isBlockEmpty, isListType, linkAt, listNumber, markdownShortcut, mergeBlocks, newBlockId, setLink,
  sliceSpans, spansLength, spansText, splitBlock, toggleMark, withSpans, type SlashCommand,
} from "../../../lib/docBlocks";
import { markdownToBlocks } from "../../../lib/docs";
import { docSig, hashText, mapTextOffset } from "../../../lib/presence";
import { seenBottom } from "../../../lib/seen";
import { NoteChanged } from "../../data/backend";
import { A_RECORD } from "../../data/noteText";
import { useCrm, useRecordNames } from "../../data/store";
import { MemberChip, RecordChip } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import "../../../components/docs/docs.css";
import { dropDraft, keepDraft, noteBegun, noteSent, onlyOwn, readDraft } from "./noteDrafts";
import { useAnyObjects } from "./bits";
import { dayAndTime } from "./dates";
import { named, peopleIn, PICTURE_TYPES, pictureBlock, pictureOf, picturesAmong, recordMention, recordOf, recordsIn, toEditor, toStored, unnamed } from "./noteBody";
import { closedMark, plainFrom } from "./noteMarks";
import { mergeNote, type Merged } from "./noteMerge";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
const MOD = isMac ? "⌘" : "Ctrl";
const mod = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey;

/** `still`: put back after somebody else's change, without scrolling to it */
type Caret = { id: string; start: number; end?: number; still?: boolean };
type Content = { title: string; blocks: DocBlock[] };
/** `seen`: how many of the others' changes it already has */
type Snap = Content & { caret: Caret | null; seen: number };
/** somebody else's save: what the note said before it, and after */
type Step = { from: Content; to: Content; newId(from: string): string };
type MenuState = { kind: "slash" | "mention"; blockId: string; from: number; query: string; active: number };
type Bubble = { blockId: string; start: number; end: number; top: number; left: number; link: boolean };

/** A note's words as plain text (search, previews). */
export const noteText = (blocks: DocBlock[], nameOf?: (id: string) => string | undefined): string =>
  blocks.map((b) => (b.type === "divider" ? "" : blockPlainText(b, nameOf))).filter(Boolean).join("\n");

/** `basedOn`: the updatedAt of the copy these words were written on, "" for a new note */
export interface NoteSave { title: string; body: DocBlock[]; text: string; mentions: Id[]; basedOn: string }
/** It can't be saved where it was: the note, or what it's about, has gone. `again` sets it up to be kept somewhere else. */
export class NoteLost extends Error { constructor(message: string, readonly label: string, readonly again: () => void) { super(message); this.name = "CrmError"; } }
export interface NoteEditorProps {
  /** where unsaved words are kept (draftSlot) */
  slot: string;
  userId: Id;
  title: string; body: DocBlock[]; updatedAt: string;
  members: Member[];
  readOnly?: boolean;
  autoFocus?: "title" | "body";
  /** write it; resolves to the new updatedAt. Throws what the backend throws (NoteChanged: somebody else's words come in and it goes again). */
  onSave(n: NoteSave): Promise<string>;
  onState?(s: DocSaveState): void;
  /** make this line a task; null when it wasn't made */
  onMakeTask?(title: string): Promise<string | null>;
  onOpenTask?(id: Id): void;
  /** somebody is mentioned, or isn't any more */
  onPeople?(ids: Id[]): void;
  /** pictures can go in it. `add` keeps the file and gives back its id, or null when it couldn't (having said why). */
  pictures?: { add(f: File): Promise<Id | null>; url(id: Id): Promise<string | null> };
}
export interface NoteEditorHandle { flush(): Promise<void>; content(): Content; replace(c: { title?: string; body: DocBlock[] }): void; choosePicture(): void; readonly pending: boolean; focus(): void }
const PICTURE: SlashCommand = { id: "picture", label: "Picture", hint: "Or paste one, or drop it here", keywords: ["image", "photo", "screenshot", "img"] };
const NOTHING: DocBlock[] = [{ id: "b0", type: "p", spans: [] }]; // (the same id for everyone: two people starting on an empty note are in the same line)
const contentOf = (title: string, body: unknown): Content => { const b = toEditor(body); return { title, blocks: b.length ? ensureEditable(b) : NOTHING }; };
const bare = (c: Content): Content => ({ title: c.title, blocks: unnamed(c.blocks) });
const sigOf = (c: Content) => docSig(c.title, unnamed(c.blocks));
const pause = (ms: number) => new Promise<void>((r) => { window.setTimeout(r, ms); });
/** A new line's id for each line it comes from, the same however often it's asked. */
const remembering = () => { const ids = new Map<string, string>(); return (from: string) => { if (!ids.has(from)) ids.set(from, newBlockId()); return ids.get(from)!; }; };
/** What to say where both of us were writing in one line, by which line. */
interface Both { at: string; words: string }
const bothOf = (r: Merged, own: boolean): Both[] => [
  ...[...r.moved].map(([from, { to }]) => ({ at: to, words: from === "title" ? (own ? "You named this note in another tab too. That name is the title, this one is here." : "Someone else named this note too. Theirs is the title, yours is here.")
    : own ? "You were writing in the same line in another tab. Those words are above, these are here." : "Someone else was writing in the same line. Theirs is above, yours is here." })),
  ...r.shared.map((at) => ({ at, words: own ? "You changed this line in another tab too. Both changes are in it." : "Someone else changed this line too. Both changes are in it." })),
];
/** all that came in between was this same person, in another tab */
const ownChange = (userId: Id, base: string, now: Content) => onlyOwn(userId, base, hashText(sigOf(now)));
/** Where the caret goes when somebody else's words come in. Null: nowhere, nothing around it changed. */
function follow(c: Caret, was: Content, next: Content, r: Merged): Caret | null {
  const on = r.moved.get(c.id), a = was.blocks.find((b) => b.id === c.id), b = next.blocks.find((x) => x.id === (on?.to ?? c.id));
  const at = (f: (n: number) => number): Caret => ({ id: b?.id ?? c.id, start: f(c.start), end: f(c.end ?? c.start), still: true });
  if (on && b) { const cut = a ? blockText(a).length - blockText(b).length : on.cut; return at((n) => Math.max(0, n - cut)); }
  if (c.id === "title") return was.title === next.title ? null : at((n) => mapTextOffset(was.title, next.title, n));
  if (a && b) return JSON.stringify(a.spans ?? []) === JSON.stringify(b.spans ?? []) ? null : at((n) => mapTextOffset(blockText(a), blockText(b), n));
  // the line went: to the end of the one before it
  for (let i = was.blocks.findIndex((x) => x.id === c.id) - 1; i >= 0; i--) {
    const near = next.blocks.find((x) => x.id === was.blocks[i].id);
    if (near) return { id: near.id, start: isSolid(near) ? 0 : spansLength(near.spans), still: true };
  }
  return { id: next.blocks[0].id, start: 0, still: true };
}
/** Neither a rule nor a picture has words to put a caret in. */
const isSolid = (b: DocBlock | undefined) => !!b && (b.type === "divider" || !!pictureOf(b));

/** The saver speaks project docs' language: say our errors in it. */
function asDocError(e: unknown): Error {
  const code = (e as { code?: string })?.code;
  if (code === "OFFLINE" || (typeof navigator !== "undefined" && navigator.onLine === false)) return new TypeError("Failed to fetch");
  return new Error(code === "CRM_FORBIDDEN" || code === "CRM_READONLY" ? "not allowed" : "error");
}

export const NoteEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function NoteEditor(
  { slot, userId, title, body, updatedAt, members, readOnly = false, autoFocus, onSave, onState, onMakeTask, onOpenTask, onPeople, pictures }, ref,
) {
  const crm = useCrm();
  const [start] = useState(() => {
    const server = contentOf(title, body), kept = readOnly ? null : readDraft(userId, slot);
    if (!kept) return { content: server, server, restored: null as number | null, both: [] as Both[] };
    // words that never got there go back in, with whatever has been saved since
    const mine = { title: kept.title, blocks: ensureEditable(kept.body) }, r = kept.base === updatedAt ? null : mergeNote(contentOf(kept.from.title, kept.from.body), mine, bare(server));
    const content = r ? { title: r.title, blocks: r.blocks } : mine;
    return sigOf(content) === sigOf(server) ? { content: server, server, restored: null, both: [] } : { content, server, restored: kept.at, both: r ? bothOf(r, ownChange(userId, kept.base, server)) : [] };
  });
  const [content, setContent] = useState<Content>(start.content);
  const contentRef = useRef(content);
  const [restored, setRestored] = useState(start.restored);
  const [both, setBoth] = useState(start.both);
  const [failure, setFailure] = useState<{ text: string; lost?: NoteLost } | null>(null);
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef(menu); menuRef.current = menu;
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; up: boolean; room?: number } | null>(null);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [link, setLinkBox] = useState<{ blockId: string; start: number; end: number; value: string; top: number; left: number; error: boolean; existing: boolean } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const pendingCaret = useRef<Caret | null>(null);
  const lastCaret = useRef<Caret | null>(null);
  const composing = useRef(false);
  /** where the caret went on after a word its marks had formatted: what comes next there is plain */
  const plainAt = useRef<{ id: string; at: number } | null>(null);
  const history = useRef({ past: [] as Snap[], future: [] as Snap[], kind: "", block: "", at: 0 });
  const steps = useRef<Step[]>([]);
  const nameOf = useCallback((id: string) => (id.startsWith("crm") ? undefined : members.find((m) => m.id === id)?.name), [members]);
  const announce = useCallback((m: string) => setNotice((p) => (p === m ? `${m}\u00a0` : m)), []);

  /* ---- saving ---- */
  const cb = useRef({ onSave, onState, nameOf }); cb.current = { onSave, onState, nameOf };
  const slotRef = useRef(slot);
  /** what's kept, as far as we know: the copy the words here are written on, and which one that is */
  const server = useRef(bare(start.server)), base = useRef(updatedAt);
  /** what we've sent and not had an answer about, so a save that got there anyway isn't taken for somebody else's; and the last of them */
  const sent = useRef(new Set<string>()), sending = useRef("");
  const others = useRef<{ take(n: { title: string; body: unknown; updatedAt: string }, patient: boolean): boolean }>({ take: () => true });
  /** what's kept changed while something here was waiting: the saver looks again, whatever these words were compared with last */
  const turn = useRef(0);
  const send = async () => {
    for (let tries = 0; ; tries++) {
      const w = bare(contentRef.current);
      if (base.current && sigOf(w) === sigOf(server.current)) break;
      sending.current = sigOf(w);
      sent.current.add(`title ${w.title.trim()}`);
      for (const b of w.blocks) sent.current.add(`${b.id} ${hashText(docSig("", [b]))}`);
      const mine = { base: base.current, sig: hashText(sending.current) }; // (so another tab of theirs knows it for their own)
      noteSent(userId, mine);
      try {
        const at = await cb.current.onSave({ title: w.title, body: toStored(w.blocks), text: noteText(w.blocks, cb.current.nameOf), mentions: peopleIn(w.blocks), basedOn: base.current });
        noteSent(userId, { ...mine, at });
        if (at >= base.current) { base.current = at; server.current = w; sent.current.clear(); } // (somebody's later one may have come in already)
        break;
      } catch (e) {
        if (!(e instanceof NoteChanged) || tries > 8) throw e;
        for (let ms = 0; !others.current.take(e.note, ms < 3000); ms += 100) await pause(100);
      }
    }
    if (sigOf(contentRef.current) === sigOf(server.current)) dropDraft(userId, slotRef.current);
  };
  const saverRef = useRef<DocSaver | null>(null);
  if (!saverRef.current) {
    // the saver's idea of what the server holds is what it's first shown: show it the server's copy
    contentRef.current = start.server;
    saverRef.current = createDocSaver(updatedAt || "new", {
      docId: slot, projectId: "crm",
      draft: () => ({ title: `${turn.current} ${contentRef.current.title}`, body: unnamed(contentRef.current.blocks) }),
      save: async (d) => {
        try { await send(); return { status: "saved", doc: { id: slot, title: d.title, body: d.body, updatedAt: base.current } as ProjectDoc }; }
        catch (e) {
          setFailure((e as { name?: string })?.name === "CrmError" ? { text: (e as Error).message, ...(e instanceof NoteLost ? { lost: e } : {}) } : null);
          // (it goes somewhere new, all of it: nothing of it is kept there yet)
          if (e instanceof NoteLost) { server.current = { title: "", blocks: NOTHING }; base.current = ""; turn.current++; }
          throw asDocError(e);
        }
      },
      onState: (s) => { if (s === "saved") setFailure(null); cb.current.onState?.(s); },
      onSaved: () => {}, onConflict: () => {}, onGone: () => {},
      onError: () => setFailure((f) => f ?? { text: "Your last changes didn't save." }),
      forget: () => dropDraft(userId, slotRef.current),
    });
    contentRef.current = start.content;
  }
  const saver = saverRef.current;
  const keepTimer = useRef(0);
  const keepNow = useCallback(() => {
    window.clearTimeout(keepTimer.current); keepTimer.current = 0;
    const w = bare(contentRef.current), from = server.current;
    if (saver.dirty && sigOf(w) !== sigOf(from)) keepDraft(userId, slotRef.current, { title: w.title, body: w.blocks, base: base.current, from: { title: from.title, body: from.blocks } });
  }, [saver, userId]);
  // the note gets its id with its first save: words kept from here on go under it
  useEffect(() => { if (slotRef.current !== slot) { dropDraft(userId, slotRef.current); slotRef.current = slot; keepNow(); } }, [slot, userId, keepNow]);
  const touch = useCallback(() => {
    saver.touch();
    if (!keepTimer.current) keepTimer.current = window.setTimeout(keepNow, 250);
  }, [saver, keepNow]);
  useEffect(() => { if (start.restored != null) touch(); }, [start, touch]);
  // one with no id yet: while its words are on their way, the next one begun in the same place keeps its own beside them (newSlot)
  const saved = useRef<(() => void) | null>(null);
  useEffect(() => {
    saved.current?.();
    saved.current = slot.startsWith("new:") ? noteBegun(userId, slot, () => saver.saving || (saver.dirty && saver.state === "saving")) : null;
  }, [slot, userId, saver]);
  useEffect(() => {
    saver.revive();
    const away = () => { keepNow(); void saver.flush(); };
    const hide = () => { if (document.visibilityState === "hidden") away(); };
    window.addEventListener("pagehide", away);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", away);
      document.removeEventListener("visibilitychange", hide);
      keepNow();
      const done = saved.current;
      void saver.flush().finally(() => done?.());
      saver.dispose();
    };
  }, [saver, keepNow]);

  /* ---- the records and people in it ---- */
  const refs = useMemo(() => recordsIn(content.blocks), [content.blocks]);
  const seen = useRecordNames(refs);
  // a record is called what it's called now; one we can't open is only "a record", here as in what's kept
  const calledRef = useRef((_: Id): string | undefined => undefined);
  calledRef.current = (id) => { const r = seen.get(id); return r ? r.name || "No name" : undefined; };
  useEffect(() => {
    const next = named(contentRef.current.blocks, (id) => calledRef.current(id));
    // only how it looks: nothing to save
    if (next.some((b, i) => b !== contentRef.current.blocks[i])) { contentRef.current = { ...contentRef.current, blocks: next }; setContent(contentRef.current); }
  }, [seen]);
  const told = useMemo(() => peopleIn(content.blocks).join(","), [content.blocks]);
  const tell = useRef(onPeople); tell.current = onPeople;
  useEffect(() => { tell.current?.(told ? told.split(",") : []); }, [told]);
  const overlays = useOverlays();
  const openRecord = (id: Id) => overlays.peekRecord(id);

  /* ---- changing it ---- */
  const commit = useCallback((next: Content, o: { caret?: Caret | null; kind?: "type" | "title" | "edit"; block?: string } = {}) => {
    const h = history.current, prev = contentRef.current, now = Date.now(), kind = o.kind ?? "edit";
    const more = kind !== "edit" && h.kind === kind && h.block === (o.block ?? "") && now - h.at < 1200;
    if (!more) { h.past.push({ ...prev, caret: lastCaret.current, seen: steps.current.length }); if (h.past.length > 200) h.past.shift(); }
    h.future = []; h.kind = kind; h.block = o.block ?? ""; h.at = now;
    contentRef.current = next; setContent(next);
    if (o.caret) pendingCaret.current = o.caret;
    touch();
  }, [touch]);
  const setBlocks = (blocks: DocBlock[], o: { caret?: Caret | null; kind?: "type" | "edit"; block?: string } = {}) =>
    commit({ title: contentRef.current.title, blocks: blocks.length ? blocks : [emptyBlock()] }, o);
  const undoRedo = (dir: "undo" | "redo") => {
    const h = history.current, from = dir === "undo" ? h.past : h.future, to = dir === "undo" ? h.future : h.past;
    const popped = from.pop();
    if (!popped) { announce(dir === "undo" ? "Nothing to undo." : "Nothing to redo."); return; }
    to.push({ ...contentRef.current, caret: lastCaret.current, seen: steps.current.length });
    h.kind = "";
    // it only ever takes back what was done here: what the others have saved since goes on top of it
    let snap = popped;
    for (const x of steps.current.slice(popped.seen)) {
      const r = mergeNote(x.from, bare(snap), x.to, { newId: x.newId }), next = { title: r.title, blocks: r.blocks.length ? named(r.blocks, (id) => calledRef.current(id)) : NOTHING };
      snap = { ...next, seen: 0, caret: snap.caret && (follow(snap.caret, snap, next, r) ?? snap.caret) };
    }
    contentRef.current = { title: snap.title, blocks: snap.blocks }; setContent(contentRef.current);
    pendingCaret.current = snap.caret && snap.blocks.some((b) => b.id === snap.caret!.id) ? snap.caret : { id: snap.blocks[0].id, start: 0 };
    touch();
  };

  /* ---- the caret ---- */
  const register = useCallback((id: string, el: HTMLElement | null) => { if (el) els.current.set(id, el); else els.current.delete(id); }, []);
  const selIn = (id: string) => { const el = els.current.get(id); return el ? getSelectionOffsets(el) : null; };
  useLayoutEffect(() => {
    const c = pendingCaret.current;
    if (!c) return;
    pendingCaret.current = null;
    if (c.id === "title") { titleRef.current?.setSelectionRange(c.start, c.end ?? c.start); return; }
    const el = els.current.get(c.id);
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el.getAttribute("contenteditable") === "true") {
      const len = el.textContent?.length ?? 0;
      setSelectionOffsets(el, Math.min(c.start, len), Math.min(c.end ?? c.start, len));
    }
    lastCaret.current = c;
    if (!c.still) el.scrollIntoView?.({ block: "nearest" });
  });
  const focusBlock = (id: string, at: "start" | "end") => {
    const b = contentRef.current.blocks.find((x) => x.id === id);
    if (!b) return;
    pendingCaret.current = { id, start: at === "start" || isSolid(b) ? 0 : spansLength(b.spans) };
    setContent((c) => ({ ...c }));
  };
  /* ---- somebody else in it ---- */
  /** Where the caret is, if it's in the note: a line, or "title". */
  const caretNow = (): Caret | null => {
    const at = document.activeElement, t = titleRef.current;
    if (!at || !rootRef.current?.contains(at)) return null;
    if (at === t) return { id: "title", start: t.selectionStart ?? 0, end: t.selectionEnd ?? 0 };
    for (const [id, el] of els.current) if (el.contains(at)) { const s = getSelectionOffsets(el); return { id, start: s?.start ?? 0, end: s?.end ?? 0 }; }
    return null;
  };
  /** the lines we've been told about already */
  const toldOf = useRef(new Set<string>()), saidAt = useRef(-Infinity), later = useRef<Parameters<typeof others.current.take>[0] | null>(null);
  /** What's kept now, put together with what's here. The caret stays with its words, undo keeps to what was done here, and nothing
   *  is lost on either side. False (when `patient`): not yet, a character is half typed in a line it would change. */
  others.current.take = (n, patient) => {
    if (n.updatedAt <= base.current) return true;
    const was = contentRef.current, shown = contentOf(n.title, n.body), step: Step = { from: server.current, to: bare(shown), newId: remembering() };
    const calls = new Map(shown.blocks.flatMap((b) => (b.spans ?? []).flatMap((s) => { const r = recordOf(s.mention); return r && s.text !== A_RECORD ? [[r.id, s.text] as const] : []; })));
    const r = mergeNote(step.from, bare(was), step.to, { newId: step.newId, sent: (id, b) => sent.current.has(`${id} ${hashText(docSig("", [b]))}`), sentTitle: (t) => sent.current.has(`title ${t.trim()}`) });
    for (const b of was.blocks) for (const s of b.spans ?? []) { const x = recordOf(s.mention); if (x && !calls.has(x.id)) calls.set(x.id, s.text); }
    const next: Content = { title: r.title, blocks: r.blocks.length ? named(r.blocks, (id) => calledRef.current(id) ?? calls.get(id)) : NOTHING };
    const c = caretNow(), to = c && follow(c, was, next, r);
    if (patient && composing.current && to) return false;
    const clean = !saver.dirty && !saver.saving, own = ownChange(userId, base.current, step.to);
    server.current = step.to; base.current = n.updatedAt; sent.current.clear();
    if (sigOf(next) !== sigOf(was)) {
      const h = history.current;
      if (h.past.length || h.future.length) steps.current.push(step); else steps.current = [];
      if (steps.current.length > 100) { // (undo reaches back past the last sixty of theirs, not for ever)
        const cut = steps.current.length - 60, kept = (l: Snap[]) => l.filter((x) => x.seen >= cut).map((x) => ({ ...x, seen: x.seen - cut }));
        steps.current = steps.current.slice(cut); h.past = kept(h.past); h.future = kept(h.future);
      }
      const on = r.moved.get(h.block);
      if (on) h.block = on.to;
      contentRef.current = next; setContent(next);
      if (to) pendingCaret.current = to;
      const at = (x: { blockId: string; start: number; end: number }) => follow({ id: x.blockId, start: x.start, end: x.end }, was, next, r);
      setMenu((m) => (m && to && m.blockId === c?.id ? { ...m, blockId: to.id, from: Math.max(0, m.from + to.start - c.start) } : m));
      setBubble((b) => (b && at(b) ? null : b));
      setLinkBox((l) => { const f = l && at(l); return l && f ? { ...l, blockId: f.id, start: f.start, end: f.end ?? f.start } : l; });
      const news = bothOf(r, own).filter((x) => !toldOf.current.has(x.at));
      for (const x of news) toldOf.current.add(x.at);
      if (news.length) { setBoth((l) => [...l, ...news]); announce(news.length > 1 ? own ? `You changed ${news.length} of these lines in another tab too. Both are kept in each.` : `Someone else changed ${news.length} of the lines you were writing in. Both are kept in each.` : news[0].words); }
      else if (Date.now() - saidAt.current > 60_000) { saidAt.current = Date.now(); announce(own ? "You changed this note in another tab. Those words are in." : "Someone else changed this note. Their words are in."); }
    }
    if (clean) saver.adopt(n.updatedAt); else { if (sigOf(step.to) !== sending.current) turn.current++; keepNow(); }
    return true;
  };
  useEffect(() => { const n = { title, body, updatedAt }; if (!others.current.take(n, true)) later.current = n; }, [updatedAt, title, body]);
  useEffect(() => {
    if (!autoFocus || readOnly) return;
    if (autoFocus === "title") titleRef.current?.focus();
    else focusBlock(contentRef.current.blocks[0].id, "start");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- edits ---- */
  const blocks = content.blocks;
  const indexOf = (id: string) => contentRef.current.blocks.findIndex((b) => b.id === id);
  const swap = (i: number, ...items: DocBlock[]) => { const l = contentRef.current.blocks; return [...l.slice(0, i), ...items, ...l.slice(i + 1)]; };
  const closeMenu = () => { setMenu(null); setMenuPos(null); };

  const turnInto = (id: string, type: DocBlockType, at?: number) => {
    const i = indexOf(id), b = contentRef.current.blocks[i];
    if (!b) return;
    if (type === "divider") {
      const p = emptyBlock(), rule: DocBlock = { id: newBlockId(), type: "divider" };
      setBlocks(isBlockEmpty(b) ? swap(i, rule, p) : swap(i, b, rule, p), { caret: { id: p.id, start: 0 } });
    } else setBlocks(swap(i, changeBlockType(b, type)), { caret: { id, start: at ?? selIn(id)?.start ?? spansLength(b.spans) } });
  };
  const toggleChecked = (id: string) => {
    const i = indexOf(id), b = contentRef.current.blocks[i];
    if (b?.type === "todo" && !readOnly) setBlocks(swap(i, { ...b, checked: !b.checked }));
  };
  const applyMark = (id: string, mark: DocMark, range?: { start: number; end: number }) => {
    const i = indexOf(id), b = contentRef.current.blocks[i], s = range ?? selIn(id);
    if (!b || !s) return;
    let { start: a, end: z } = s;
    if (a === z) {
      const t = blockText(b), word = (c: string | undefined) => !!c && /[\p{L}\p{N}_'’-]/u.test(c);
      while (a > 0 && word(t[a - 1])) a--;
      while (z < t.length && word(t[z])) z++;
      if (a === z) return;
    }
    setBlocks(swap(i, withSpans(b, toggleMark(b.spans, a, z, mark))), { caret: { id, start: s.start, end: s.end } });
  };
  const place = (id: string, over = false) => {
    const root = rootRef.current, el = els.current.get(id);
    if (!root || !el) return null;
    const rr = root.getBoundingClientRect();
    if (over) {
      const r = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0).getBoundingClientRect?.() : null;
      const box = r && (r.width || r.height) ? r : el.getBoundingClientRect();
      return { top: box.top - rr.top, left: Math.max(120, Math.min(box.left - rr.left + box.width / 2, Math.max(120, rr.width - 120))), up: true };
    }
    const c = caretRect(el);
    if (!c) return { top: 28, left: 0, up: false };
    const below = seenBottom() - c.bottom, up = below < 300 && c.top > below;
    return { top: up ? c.top - rr.top - 6 : c.bottom - rr.top + 6, left: Math.max(0, Math.min(c.left - rr.left, rr.width - 280)), up, room: Math.max(120, (up ? c.top : below) - 14) }; // (320 at most, in docs.css)
  };
  const openLink = (id: string, range?: { start: number; end: number }) => {
    const b = contentRef.current.blocks[indexOf(id)];
    if (!b) return;
    const s = range ?? selIn(id) ?? { start: 0, end: 0 };
    const was = linkAt(b.spans, s.start === s.end ? s.start : s.start + 1);
    const r = s.start === s.end && was ? was : s;
    const p = place(id, true);
    setBubble(null);
    setLinkBox({ blockId: id, start: r.start, end: r.end, value: was?.href ?? "", top: p?.top ?? 0, left: p?.left ?? 0, error: false, existing: !!was });
  };
  const applyLink = (remove = false) => {
    if (!link) return;
    const i = indexOf(link.blockId), b = contentRef.current.blocks[i];
    if (!b) { setLinkBox(null); return; }
    const href = remove ? null : cleanLinkInput(link.value);
    if (!remove && !href) { setLinkBox({ ...link, error: true }); return; }
    if (href && link.start === link.end) {
      const text = href.replace(/^mailto:/i, "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
      setBlocks(swap(i, withSpans(b, insertSpans(b.spans, link.start, [{ text, href }]))), { caret: { id: b.id, start: link.start + text.length } });
    } else setBlocks(swap(i, withSpans(b, setLink(b.spans, link.start, link.end, href))), { caret: { id: b.id, start: link.end } });
    setLinkBox(null);
  };
  const makeTask = async (id: string) => {
    const b = contentRef.current.blocks[indexOf(id)];
    if (!b || !onMakeTask || making) return;
    if (b.taskId) { onOpenTask?.(b.taskId); return; }
    const words = blockPlainText(b, nameOf).trim();
    if (!words) { announce("Write something on the line first, then make it a task."); return; }
    setMaking(id);
    const taskId = await onMakeTask(words.slice(0, 200)).catch(() => null);
    setMaking(null);
    const i = indexOf(id);
    if (taskId && i >= 0) { setBlocks(swap(i, { ...contentRef.current.blocks[i], taskId })); announce(`Made the task “${words}”.`); }
  };

  /* ---- "/" and "@" ---- */
  const people = useMemo(() => [...members.filter((m) => m.id !== userId), ...members.filter((m) => m.id === userId)], [members, userId]);
  const commands = (q: string) => {
    const l = filterSlashCommands(q, { canMention: people.length > 0, canMakeTask: !!onMakeTask }), w = q.trim().toLowerCase();
    return pictures && (!w || [PICTURE.label.toLowerCase(), ...PICTURE.keywords].some((x) => x.startsWith(w))) ? [...l, PICTURE] : l;
  };
  const slash = menu?.kind === "slash" ? commands(menu.query) : [];
  const who = menu?.kind === "mention" ? filterMembers(people, menu.query, 6) : [];
  // people first, then the records that match
  const objects = useAnyObjects();
  const [found, setFound] = useState<{ q: string; list: CrmRecord[] }>({ q: "", list: [] });
  const wanted = menu?.kind === "mention" ? menu.query.trim() : "";
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const t = window.setTimeout(() => { crm.backend.search(wanted, { objectIds: objects, limit: 6 }).then((list) => { if (live) setFound({ q: wanted, list }); }, () => { if (live) setFound({ q: wanted, list: [] }); }); }, 140);
    return () => { live = false; window.clearTimeout(t); };
  }, [wanted, crm, objects]);
  const recs = wanted && found.q && (wanted.startsWith(found.q) || found.q.startsWith(wanted)) ? found.list : [];
  const count = menu?.kind === "slash" ? slash.length : who.length + recs.length;
  useLayoutEffect(() => { if (menu) setMenuPos(place(menu.blockId)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [menu?.blockId, menu?.from, menu?.kind]);
  const watchMenus = (id: string, b: DocBlock, typed: string | null) => {
    const s = selIn(id), m = menuRef.current;
    if (!s || s.start !== s.end) { if (m) closeMenu(); return; }
    const text = blockText(b), at = s.start;
    if (m && m.blockId === id) {
      const query = text.slice(m.from + 1, at);
      // (a record's name has spaces in it: only give up once the search has come back with nothing)
      const none = m.kind === "slash" ? !commands(query).length : !filterMembers(people, query).length && found.q === query.trim() && !found.list.length;
      if (at <= m.from || text[m.from] !== (m.kind === "slash" ? "/" : "@") || query.length > (m.kind === "slash" ? 32 : 60) || (none && /\s$/.test(query)) || /\s\s/.test(query)) { closeMenu(); return; }
      setMenu({ ...m, query, active: query === m.query ? m.active : 0 });
      return;
    }
    if (m) closeMenu();
    if ((typed === "/" || typed === "@") && text[at - 1] === typed && (at === 1 || /\s/.test(text[at - 2]))) {
      setMenu({ kind: typed === "/" ? "slash" : "mention", blockId: id, from: at - 1, query: "", active: 0 });
    }
  };
  const cutTrigger = () => {
    const m = menuRef.current!, i = indexOf(m.blockId), b = contentRef.current.blocks[i];
    const end = Math.max(selIn(m.blockId)?.start ?? 0, m.from + 1 + m.query.length);
    return { m, i, b, spans: deleteRange(b.spans, m.from, end) };
  };
  const pickSlash = (c: SlashCommand | undefined) => {
    if (!c || !menuRef.current) return;
    const { m, i, b, spans } = cutTrigger();
    const clean = withSpans(b, spans);
    closeMenu();
    contentRef.current = { ...contentRef.current, blocks: swap(i, clean) };
    if (c.type) turnInto(b.id, c.type, m.from);
    else if (c.id === PICTURE.id) { setBlocks(swap(i, clean), { caret: { id: b.id, start: m.from } }); beside.current = b.id; picker.current?.click(); }
    else if (c.action === "mention") {
      setBlocks(swap(i, withSpans(clean, insertSpans(spans, m.from, [{ text: "@" }]))), { caret: { id: b.id, start: m.from + 1 } });
      window.setTimeout(() => setMenu({ kind: "mention", blockId: b.id, from: m.from, query: "", active: 0 }), 0);
    } else { setBlocks(swap(i, clean), { caret: { id: b.id, start: m.from } }); void makeTask(b.id); }
  };
  const pickPerson = (p: Member | undefined) => { if (p) pickPiece(`@${p.name}`, p.id); };
  const pickRecord = (r: CrmRecord | undefined) => { const slug = r && crm.object(r.objectId)?.slug; if (r && slug) pickPiece(r.name || "No name", recordMention(slug, r.id)); };
  const pickNth = (n: number) => (n < who.length ? pickPerson(who[n]) : pickRecord(recs[n - who.length]));
  const pickPiece = (text: string, mention: string) => {
    if (!menuRef.current) return;
    const { m, i, b, spans } = cutTrigger();
    const gap = spansText(spans)[m.from] === " " ? [] : [{ text: " " }];
    closeMenu();
    setBlocks(swap(i, withSpans(b, insertSpans(spans, m.from, [{ text, mention }, ...gap]))), { caret: { id: b.id, start: m.from + text.length + 1 } });
  };

  /* ---- pictures ---- */
  const picker = useRef<HTMLInputElement>(null);
  const beside = useRef<string | null>(null); // the line the next one goes under
  const [adding, setAdding] = useState<{ key: string; after: string; name: string; src: string }[]>([]);
  const [over, setOver] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const addPictures = async (files: File[], after: string | null) => {
    if (!pictures || readOnly) return;
    let under = after ?? contentRef.current.blocks[contentRef.current.blocks.length - 1].id;
    for (const f of files) {
      const key = newBlockId(), src = typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : "";
      setAdding((l) => [...l, { key, after: under, name: f.name, src }]);
      const id = await pictures.add(f).catch(() => null);
      if (alive.current) setAdding((l) => l.filter((x) => x.key !== key));
      if (src) URL.revokeObjectURL(src);
      if (!id || !alive.current) continue;
      const list = contentRef.current.blocks, at = list.findIndex((b) => b.id === under), i = at < 0 ? list.length - 1 : at, pic = pictureBlock(newBlockId(), id, f.name);
      const next = list[i + 1], rest = next ? [] : [emptyBlock()];
      // an empty line gives way to it; there's always a line after it to carry on in
      setBlocks([...list.slice(0, isBlockEmpty(list[i]) && list[i].type === "p" ? i : i + 1), pic, ...rest, ...list.slice(i + 1)], { caret: { id: (next ?? rest[0]).id, start: 0 } });
      under = pic.id;
      announce(`${f.name || "The picture"} is in the note.`);
    }
  };
  const removeSolid = (id: string) => {
    const list = contentRef.current.blocks, i = list.findIndex((x) => x.id === id), rest = list.filter((x) => x.id !== id), near = rest[Math.max(0, i - 1)];
    setBlocks(rest, near ? { caret: { id: near.id, start: isSolid(near) ? 0 : spansLength(near.spans) } } : {});
  };
  /** The keys on a rule or a picture, which take the focus but have no caret. */
  const onSolidKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    const list = contentRef.current.blocks, i = list.findIndex((x) => x.id === id);
    if (readOnly || i < 0) return;
    if (mod(e) && e.key.toLowerCase() === "z") { e.preventDefault(); e.stopPropagation(); undoRedo(e.shiftKey ? "redo" : "undo"); }
    else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); removeSolid(id); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (i > 0) focusBlock(list[i - 1].id, "end"); else titleRef.current?.focus(); }
    else if (e.key === "ArrowDown" && list[i + 1]) { e.preventDefault(); focusBlock(list[i + 1].id, "start"); }
    else if (e.key === "Enter") { e.preventDefault(); const p = emptyBlock(); setBlocks([...list.slice(0, i + 1), p, ...list.slice(i + 1)], { caret: { id: p.id, start: 0 } }); }
  };

  /* ---- typing, keys, paste ---- */
  const onInput = (id: string, spans: DocSpan[], ev: InputEvent) => {
    const i = indexOf(id);
    if (i < 0) return;
    let nb = withSpans(contentRef.current.blocks[i], spans);
    const s = selIn(id), typed = ev?.data ?? null;
    if (s) lastCaret.current = { id, start: s.start, end: s.end };
    // right after a word that was just formatted by its marks: this isn't part of it
    const after = plainAt.current, grew = after?.id === id && !!s && !!typed && s.start === s.end && s.start - typed.length === after.at;
    if (!composing.current) plainAt.current = null;
    if (grew && !composing.current) nb = withSpans(nb, plainFrom(nb.spans, after.at, s.start));
    setBlocks(swap(i, nb), { kind: "type", block: id, ...(grew && !composing.current ? { caret: { id, start: s.start, still: true } } : {}) });
    if (composing.current) return;
    if (later.current) { const n = later.current; later.current = null; window.setTimeout(() => others.current.take(n, false), 0); }
    const marked = ev?.inputType === "insertText" && s && s.start === s.end && /[*_`]$/.test(typed ?? "") ? closedMark(nb.spans, s.start) : null;
    if (marked) {
      closeMenu();
      // (a step of its own: undo gives back what was typed)
      setBlocks(swap(i, withSpans(nb, marked.spans)), { caret: { id, start: marked.at, still: true } });
      plainAt.current = { id, at: marked.at };
      return;
    }
    if (ev?.inputType === "insertText" && s && s.start === s.end && (typed === " " || (typed === "-" && blockText(nb) === "---"))) {
      const sc = markdownShortcut(nb);
      if (sc && (sc.block.type === "divider" || s.start === sc.removed)) {
        closeMenu();
        if (sc.block.type === "divider") { const p = emptyBlock(); setBlocks(swap(i, sc.block, p), { caret: { id: p.id, start: 0 } }); }
        else setBlocks(swap(i, sc.block), { caret: { id, start: 0 } });
        return;
      }
    }
    watchMenus(id, nb, typed);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key.length > 1 ? e.key !== "Shift" : mod(e)) plainAt.current = null;
    const m = menuRef.current;
    if (m && m.blockId === id) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
      if (count && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setMenu({ ...m, active: (m.active + (e.key === "ArrowDown" ? 1 : -1) + count) % count }); return; }
      if (count && (e.key === "Enter" || e.key === "Tab")) { e.preventDefault(); if (m.kind === "slash") pickSlash(slash[Math.min(m.active, count - 1)]); else pickNth(Math.min(m.active, count - 1)); return; }
    }
    const list = contentRef.current.blocks, i = indexOf(id), b = list[i], el = els.current.get(id);
    if (!b || !el) return;
    const len = spansLength(b.spans), s = selIn(id);
    if (s) lastCaret.current = { id, start: s.start, end: s.end };
    if (mod(e) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "b" || k === "i" || k === "e") { e.preventDefault(); applyMark(id, k === "e" ? "code" : k); }
      else if (k === "k") { e.preventDefault(); e.stopPropagation(); openLink(id); }
      else if (k === "z") { e.preventDefault(); e.stopPropagation(); undoRedo(e.shiftKey ? "redo" : "undo"); }
      else if (k === "y" && !isMac) { e.preventDefault(); undoRedo("redo"); }
      else if (k === "s") { e.preventDefault(); void saver.flush(); }
      else if (e.key === "Enter" && s && recordAt(b, s.start)) { e.preventDefault(); e.stopPropagation(); openRecord(recordAt(b, s.start)!); }
      else if (e.key === "Enter" && b.type === "todo") { e.preventDefault(); e.stopPropagation(); toggleChecked(id); }
      else if (e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const to = i + (e.key === "ArrowUp" ? -1 : 1);
        if (to < 0 || to >= list.length) return;
        const rest = list.filter((x) => x.id !== id);
        setBlocks([...rest.slice(0, to), b, ...rest.slice(to)], { caret: s ? { id, start: s.start } : null });
      }
      return;
    }
    const at = s ?? { start: len, end: len };
    switch (e.key) {
      case "Enter": {
        e.preventDefault();
        const spans = at.end > at.start ? deleteRange(b.spans, at.start, at.end) : b.spans ?? [];
        const nb = withSpans(b, spans);
        if (e.shiftKey) { setBlocks(swap(i, withSpans(b, insertSpans(spans, at.start, [{ text: "\n" }]))), { caret: { id, start: at.start + 1 } }); return; }
        if (!spansText(spans) && (isListType(b.type) || b.type === "quote" || b.type === "callout")) {
          setBlocks(swap(i, isListType(b.type) && (b.indent ?? 0) > 0 ? indentBlock(nb, -1) : changeBlockType(nb, "p")), { caret: { id, start: 0 } });
          return;
        }
        const [l, r] = splitBlock(nb, at.start);
        setBlocks(swap(i, l, r), { caret: { id: l.id === b.id ? r.id : b.id, start: 0 } });
        return;
      }
      case "Backspace": {
        if (at.start !== 0 || at.end !== 0) return;
        if (b.type !== "p") { e.preventDefault(); setBlocks(swap(i, isListType(b.type) && (b.indent ?? 0) > 0 ? indentBlock(b, -1) : changeBlockType(b, "p")), { caret: { id, start: 0 } }); return; }
        const prev = list[i - 1];
        if (!prev) return;
        e.preventDefault();
        if (pictureOf(prev)) { if (isBlockEmpty(b)) setBlocks(list.filter((x) => x.id !== id), { caret: { id: prev.id, start: 0 } }); else focusBlock(prev.id, "end"); }
        else if (prev.type === "divider") setBlocks([...list.slice(0, i - 1), ...list.slice(i)], { caret: { id, start: 0 } });
        else setBlocks([...list.slice(0, i - 1), mergeBlocks(prev, b), ...list.slice(i + 1)], { caret: { id: prev.id, start: spansLength(prev.spans) } });
        return;
      }
      case "Delete": {
        const next = list[i + 1];
        if (!next || at.start !== len || at.end !== len) return;
        e.preventDefault();
        if (pictureOf(next)) { focusBlock(next.id, "start"); return; }
        setBlocks(next.type === "divider" ? [...list.slice(0, i + 1), ...list.slice(i + 2)] : [...list.slice(0, i), mergeBlocks(b, next), ...list.slice(i + 2)], { caret: { id, start: len } });
        return;
      }
      case "Tab":
        if (isListType(b.type)) { e.preventDefault(); setBlocks(swap(i, indentBlock(b, e.shiftKey ? -1 : 1)), { caret: { id, start: at.start, end: at.end } }); }
        return;
      case "ArrowUp": case "ArrowLeft":
        if (e.shiftKey || e.altKey || at.start !== at.end || !(e.key === "ArrowLeft" ? at.start === 0 : caretOnEdgeLine(el, "first", at.start, len))) return;
        e.preventDefault();
        if (i === 0) titleRef.current?.focus(); else focusBlock(list[i - 1].id, "end");
        return;
      case "ArrowDown": case "ArrowRight":
        if (e.shiftKey || e.altKey || at.start !== at.end || !list[i + 1] || !(e.key === "ArrowRight" ? at.start >= len : caretOnEdgeLine(el, "last", at.start, len))) return;
        e.preventDefault();
        focusBlock(list[i + 1].id, "start");
    }
  };
  /** The record beside the caret, if it's touching one. */
  const recordAt = (b: DocBlock, at: number): Id | null => {
    let p = 0;
    for (const s of b.spans ?? []) { const end = p + s.text.length, r = recordOf(s.mention); if (r && at >= p && at <= end) return r.id; p = end; }
    return null;
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>, id: string) => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text) { const l = picturesAmong(e.clipboardData?.files); if (l.length) void addPictures(l, id); return; }
    closeMenu();
    const i = indexOf(id), b = contentRef.current.blocks[i];
    const s = selIn(id) ?? { start: spansLength(b.spans), end: spansLength(b.spans) };
    const left = sliceSpans(b.spans, 0, s.start), right = sliceSpans(b.spans, s.end), empty = !spansText(left) && !spansText(right);
    const parsed = markdownToBlocks(text);
    if (parsed.length <= 1 && (parsed[0]?.type ?? "p") !== "divider" && !(empty && parsed[0] && parsed[0].type !== "p")) {
      const ins = parsed[0]?.spans ?? [{ text: text.replace(/\n+/g, " ") }];
      setBlocks(swap(i, withSpans(b, concatSpans(left, ins, right))), { caret: { id, start: s.start + spansLength(ins) } });
      return;
    }
    const out: DocBlock[] = empty ? [] : [withSpans(b, left)];
    out.push(...parsed);
    if (empty && out[0].type !== "divider") out[0] = { ...out[0], id: b.id };
    let last = out[out.length - 1];
    if (last.type === "divider") { last = emptyBlock(); out.push(last); }
    const caret = spansLength(last.spans);
    out[out.length - 1] = withSpans(last, concatSpans(last.spans, right));
    setBlocks(swap(i, ...out), { caret: { id: last.id, start: caret } });
  };

  /* ---- the bubble over a selection ---- */
  useEffect(() => {
    if (readOnly) return;
    let t = 0;
    const onSel = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        for (const [id, el] of els.current) {
          const s = getSelectionOffsets(el);
          if (!s) continue;
          lastCaret.current = { id, start: s.start, end: s.end };
          if (s.start === s.end || menuRef.current) break;
          const p = place(id, true), b = contentRef.current.blocks.find((x) => x.id === id);
          if (p && b) { setBubble({ blockId: id, start: s.start, end: s.end, top: p.top, left: p.left, link: !!linkAt(b.spans, s.start + 1) }); return; }
        }
        setBubble(null);
      }, 16);
    };
    document.addEventListener("selectionchange", onSel);
    return () => { window.clearTimeout(t); document.removeEventListener("selectionchange", onSel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  useLayoutEffect(() => { const t = titleRef.current; if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; } }, [content.title]);

  useImperativeHandle(ref, () => ({
    flush: () => saver.flush(),
    content: () => ({ title: contentRef.current.title, blocks: toStored(contentRef.current.blocks) }),
    replace: (c) => commit({ title: c.title ?? contentRef.current.title, blocks: ensureEditable(toEditor(c.body)) }),
    choosePicture: () => { beside.current = lastCaret.current?.id ?? null; picker.current?.click(); },
    get pending() { return saver.dirty || saver.saving; },
    focus: () => focusBlock(contentRef.current.blocks[contentRef.current.blocks.length - 1].id, "end"),
  }));

  // stable handlers, so a line doesn't re-render for its neighbours' typing
  const h = useRef({ onInput, onKeyDown, onPaste, openRecord }); h.current = { onInput, onKeyDown, onPaste, openRecord };
  const line = useMemo(() => ({
    input: (id: string, s: DocSpan[], e: InputEvent) => h.current.onInput(id, s, e),
    key: (e: KeyboardEvent<HTMLDivElement>, id: string) => h.current.onKeyDown(e, id),
    paste: (e: ClipboardEvent<HTMLDivElement>, id: string) => h.current.onPaste(e, id),
    open: (id: Id) => h.current.openRecord(id),
  }), []);

  // (moved, not merely under it: a menu that opens beneath a still pointer keeps its first choice)
  const point = (i: number) => setMenu((m) => (m && m.active !== i ? { ...m, active: i } : m));
  const menuId = `kcr-note-menu-${slot.replace(/[^\w-]/g, "")}`;
  const tabStop = focusId && blocks.some((b) => b.id === focusId) ? focusId : blocks[0]?.id;
  const blank = blocks.length === 1 && isBlockEmpty(blocks[0]) && blocks[0].type === "p";
  const active = menu && count ? `${menuId}-${Math.min(menu.active, count - 1)}` : undefined;

  const waiting = (id: string) => adding.filter((a) => a.after === id).map((a) => (
    <figure key={a.key} className="kcr-pic" data-busy="true" role="status" aria-label={`Adding ${a.name || "the picture"}`}>{a.src && <img src={a.src} alt="" />}<span className="kspin" aria-hidden="true" /></figure>
  ));

  return (
    <div ref={rootRef} className="kdoc-editor kcr-note" data-readonly={readOnly || undefined} data-over={over || undefined}
      onDragOverCapture={(e) => { if (pictures && !readOnly && e.dataTransfer.types.includes("Files")) { e.preventDefault(); if (!over) setOver(true); } }}
      onDragLeave={(e) => { if (!rootRef.current?.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDropCapture={(e) => {
        setOver(false);
        if (!pictures || readOnly || !e.dataTransfer.files.length) return;
        e.preventDefault(); e.stopPropagation();
        void addPictures([...e.dataTransfer.files], (e.target as HTMLElement).closest?.<HTMLElement>("[data-block]")?.dataset.block ?? null);
      }}
      onBlurCapture={(e) => {
        const to = e.relatedTarget as HTMLElement | null;
        if (to && (rootRef.current?.contains(to) || to.closest?.("[data-kpop], .ksheet-layer"))) return;
        closeMenu();
        void saver.flush();
      }}>
      {restored != null && (
        <div className="kdoc-banner" role="status">
          <Icon name="undo" size={16} sw={1.9} />
          <p>We put back words you typed {dayAndTime(new Date(restored).toISOString(), new Date()).toLowerCase()} that hadn't saved.</p>
          <span className="kdoc-banner-acts">
            <Button size="sm" variant="ghost" onClick={() => {
              // (they may be saved by now: they come back out, and what's been written since stays)
              const r = mergeNote(bare(start.content), bare(contentRef.current), bare(start.server));
              commit({ title: r.title, blocks: r.blocks.length ? named(r.blocks, (id) => calledRef.current(id)) : NOTHING }); setRestored(null); setBoth([]);
            }}>Discard them</Button>
            <Button size="sm" onClick={() => setRestored(null)}>Keep</Button>
          </span>
        </div>
      )}
      {failure && (
        <div className="kdoc-banner" data-tone="signal" role="alert">
          <Icon name="alert" size={16} sw={1.9} />
          <p><b>Not saved.</b> {failure.text} Your words are kept on this device.</p>
          <span className="kdoc-banner-acts"><Button size="sm" onClick={() => {
            failure.lost?.again();
            setFailure(null); saver.touch(); void saver.flush();
          }}>{failure.lost?.label ?? "Try again"}</Button></span>
        </div>
      )}

      <div className="kdoc-title-row">
        <textarea ref={titleRef} className="kdoc-title kcr-note-title" rows={1} value={content.title} placeholder="Untitled note" aria-label="Note title" maxLength={200} readOnly={readOnly}
          data-focus-ring="none"
          onChange={(e) => commit({ title: e.target.value.replace(/\n/g, " "), blocks: contentRef.current.blocks }, { kind: "title" })}
          onKeyDown={(e) => {
            if (mod(e) && e.key.toLowerCase() === "z") { e.preventDefault(); undoRedo(e.shiftKey ? "redo" : "undo"); }
            else if (e.key === "Enter" || (e.key === "ArrowDown" && e.currentTarget.selectionStart === e.currentTarget.value.length)) { e.preventDefault(); focusBlock(contentRef.current.blocks[0].id, "start"); }
          }} />
      </div>

      <div className="kdoc-blocks" role="group" aria-label="Note">
        {blocks.map((b, i) => <Fragment key={b.id}>{((): JSX.Element => {
          const common = { "data-block": b.id, "data-type": b.type, "data-indent": b.indent ?? 0, "data-focus": focusId === b.id || undefined };
          if (b.type === "divider") {
            return (
              <div key={b.id} {...common} className="kdoc-block kdoc-row">
                <div className="kdoc-divider" role="separator" aria-label="Divider" tabIndex={tabStop === b.id && !readOnly ? 0 : -1} ref={(el) => register(b.id, el)} onFocus={() => setFocusId(b.id)}
                  onKeyDown={(e) => onSolidKey(e, b.id)} />
                {waiting(b.id)}
              </div>
            );
          }
          const pic = pictureOf(b);
          if (pic) {
            return (
              <div key={b.id} {...common} className="kdoc-block kdoc-row">
                <Picture id={pic.id} name={pic.name} url={pictures?.url} tabbable={tabStop === b.id} register={(el) => register(b.id, el)} onFocus={() => setFocusId(b.id)} onKeyDown={(e) => onSolidKey(e, b.id)} onRemove={readOnly ? undefined : () => removeSolid(b.id)} />
                {waiting(b.id)}
              </div>
            );
          }
          return (
            <div key={b.id} {...common} className="kdoc-block kdoc-row" data-checked={b.type === "todo" ? !!b.checked : undefined}>
              {b.type === "bullet" && <span className="kdoc-marker" data-kind="bullet" aria-hidden="true" />}
              {b.type === "numbered" && <span className="kdoc-marker" data-kind="number" aria-hidden="true">{listNumber(blocks, i)}.</span>}
              {b.type === "todo" && (
                <button type="button" role="checkbox" aria-checked={!!b.checked} className="kdoc-marker kdoc-check" data-kind="check" data-checked={!!b.checked} disabled={readOnly}
                  aria-label={`Done: ${blockPlainText(b, nameOf) || "checklist item"}`} title={`Tick (${MOD}↵)`} onMouseDown={(e) => e.preventDefault()} onClick={() => toggleChecked(b.id)}>
                  {b.checked && <Icon name="check" size={12} sw={2.6} />}
                </button>
              )}
              {b.type === "callout" && <span className="kdoc-callout-icon" aria-hidden="true">{b.icon || "💡"}</span>}
              <Line block={b} editable={!readOnly} label={BLOCK_LABEL[b.type]} tabbable={tabStop === b.id} register={register} nameOf={nameOf} composing={composing}
                placeholder={i === 0 && blank ? "Start writing, or press / for headings, lists and more" : b.type === "p" ? (focusId === b.id ? "Type / for blocks, @ to mention" : "") : BLOCK_LABEL[b.type]}
                onInput={line.input} onKeyDown={line.key} onPaste={line.paste} onFocus={setFocusId} onOpen={line.open} />
              {b.taskId && (
                <button type="button" className="kdoc-task" contentEditable={false} disabled={!onOpenTask} onClick={() => onOpenTask?.(b.taskId!)}><Icon name="tasks" size={14} sw={1.75} />Task</button>
              )}
              {making === b.id && <span className="kdoc-task" data-status="making"><span className="kspin" aria-hidden="true" />Making task…</span>}
              {waiting(b.id)}
            </div>
          );
        })()}{both.filter((x) => x.at === b.id).map((x) => (
          <p key="both" className="kcr-both" role="note"><Icon name="users" size={14} sw={1.75} /><span>{x.words}</span><button type="button" className="kcr-textbtn" onClick={() => setBoth((l) => l.filter((y) => y !== x))}>OK</button></p>
        ))}</Fragment>)}
        {!readOnly && (
          <div className="kdoc-tail" aria-hidden="true" onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const last = contentRef.current.blocks[contentRef.current.blocks.length - 1];
              if (last.type === "p" && isBlockEmpty(last)) focusBlock(last.id, "start");
              else { const p = emptyBlock(); setBlocks([...contentRef.current.blocks, p], { caret: { id: p.id, start: 0 } }); }
            }} />
        )}
      </div>

      {menu && menuPos && count > 0 && (
        <div className="kdoc-pop" data-up={menuPos.up || undefined} style={{ top: menuPos.top, left: menuPos.left, maxHeight: menuPos.room && Math.min(320, menuPos.room) }} role="listbox" id={menuId}
          aria-label={menu.kind === "slash" ? "Blocks" : "People and records"} onMouseDown={(e) => e.preventDefault()}>
          {(menu.kind === "slash" || who.length > 0) && <div className="kmenu-label">{menu.kind === "slash" ? "Blocks" : "People"}</div>}
          {slash.map((c, i) => (
            <div key={c.id} id={`${menuId}-${i}`} role="option" aria-selected={i === menu.active} className="kdoc-opt" data-active={i === menu.active || undefined}
              onPointerMove={() => point(i)} onClick={() => pickSlash(c)}>
              <span className="kdoc-opt-main"><span className="kdoc-opt-label">{c.label}</span><span className="kdoc-opt-hint">{c.hint}</span></span>
              {c.shortcut && <Kbd>{c.shortcut}</Kbd>}
            </div>
          ))}
          {who.map((p, i) => (
            <div key={p.id} id={`${menuId}-${i}`} role="option" aria-selected={i === menu.active} className="kdoc-opt" data-active={i === menu.active || undefined}
              onPointerMove={() => point(i)} onClick={() => pickPerson(p)}>
              <MemberChip id={p.id} />
            </div>
          ))}
          {recs.length > 0 && <div className="kmenu-label">Records</div>}
          {recs.map((x, n) => {
            const i = who.length + n;
            return (
              <div key={x.id} id={`${menuId}-${i}`} role="option" aria-selected={i === menu.active} className="kdoc-opt" data-active={i === menu.active || undefined}
                onPointerMove={() => point(i)} onClick={() => pickRecord(x)}>
                <span className="kcr-inert"><RecordChip id={x.id} record={x} /></span><span className="kcr-at-kind">{crm.object(x.objectId)?.singular}</span>
              </div>
            );
          })}
        </div>
      )}
      <Active el={menu ? els.current.get(menu.blockId) ?? null : null} list={menu && count ? menuId : undefined} option={active} />
      {menu && <span className="sr-only" aria-live="polite">{count ? `${count} to choose from. Up and down to move, Enter to pick.` : "Nothing matches."}</span>}

      {bubble && !link && (
        <div className="kdoc-bubble" style={{ top: bubble.top, left: bubble.left } as CSSProperties} role="toolbar" aria-label="Format" onMouseDown={(e) => e.preventDefault()}>
          {(["b", "i", "code"] as DocMark[]).map((mk) => {
            const b = blocks.find((x) => x.id === bubble.blockId);
            const name = mk === "b" ? "Bold" : mk === "i" ? "Italic" : "Code", key = mk === "b" ? "B" : mk === "i" ? "I" : "E";
            return (
              <button key={mk} type="button" className="kdoc-bbtn" aria-pressed={!!b && hasMark(b.spans, bubble.start, bubble.end, mk)} aria-label={`${name} (${MOD}${key})`} title={`${name} · ${MOD}${key}`}
                onClick={() => applyMark(bubble.blockId, mk, bubble)}>{mk === "b" ? <b>B</b> : mk === "i" ? <i>I</i> : <code>{"</>"}</code>}</button>
            );
          })}
          <span className="kdoc-bsep" aria-hidden="true" />
          <button type="button" className="kdoc-bbtn" aria-label={`Link (${MOD}K)`} aria-pressed={bubble.link} title={`Link · ${MOD}K`} onClick={() => openLink(bubble.blockId, bubble)}><Icon name="link" size={14} sw={1.9} /></button>
          {onMakeTask && <button type="button" className="kdoc-bbtn" aria-label="Make a task from this line" title="Make a task from this line" onClick={() => void makeTask(bubble.blockId)}><Icon name="tasks" size={14} sw={1.9} /></button>}
        </div>
      )}
      {link && (
        <div className="kdoc-linkbox" style={{ top: link.top, left: Math.max(180, link.left) }} role="dialog" aria-label={link.existing ? "Edit link" : "Add a link"}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); pendingCaret.current = { id: link.blockId, start: link.start, end: link.end }; setLinkBox(null); } }}>
          <form onSubmit={(e) => { e.preventDefault(); applyLink(); }}>
            <input className="kfield" data-size="sm" autoFocus aria-label="Link address" value={link.value} placeholder="Paste or type a link" aria-invalid={link.error || undefined} aria-describedby={link.error ? "kcr-note-linkerr" : undefined}
              onChange={(e) => setLinkBox({ ...link, value: e.target.value, error: false })} />
            <Button type="submit" size="sm" variant="primary">{link.existing ? "Update" : "Link"}</Button>
            {link.existing && <Button size="sm" variant="ghost" onClick={() => applyLink(true)}>Remove</Button>}
          </form>
          {link.error && <p id="kcr-note-linkerr" className="kdoc-linkbox-err" role="alert">Use a web address (https://…) or an email address.</p>}
        </div>
      )}
      {pictures && !readOnly && <input ref={picker} type="file" hidden multiple accept={PICTURE_TYPES.join(",")} aria-label="Choose a picture" onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ""; void addPictures(l, beside.current); }} />}
      <p className="sr-only" role="status" aria-live="polite">{notice}</p>
    </div>
  );
});

/** One line of the note: its own editable box, repainted only when its words changed somewhere else. */
const Line = memo(function Line({ block, editable, label, placeholder, tabbable, register, nameOf, composing, onInput, onKeyDown, onPaste, onFocus, onOpen }: {
  block: DocBlock; editable: boolean; label: string; placeholder: string; tabbable: boolean;
  register(id: string, el: HTMLElement | null): void; nameOf(id: string): string | undefined; composing: { current: boolean };
  onInput(id: string, spans: DocSpan[], e: InputEvent): void; onKeyDown(e: KeyboardEvent<HTMLDivElement>, id: string): void; onPaste(e: ClipboardEvent<HTMLDivElement>, id: string): void; onFocus(id: string): void; onOpen(recordId: Id): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const painted = useRef<string | null>(null);
  const key = JSON.stringify(block.spans ?? []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (painted.current !== key) { renderSpans(el, block.spans, nameOf); dressRecords(el); painted.current = key; }
    el.dataset.empty = String(!spansText(block.spans));
  });
  useLayoutEffect(() => { register(block.id, ref.current); return () => register(block.id, null); }, [block.id, register]);
  const read = (el: HTMLElement) => { const spans = readSpans(el); painted.current = JSON.stringify(spans); el.dataset.empty = String(!spansText(spans)); return spans; };
  return (
    <div ref={ref} className="kdoc-text" contentEditable={editable} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} aria-readonly={!editable || undefined}
      data-placeholder={placeholder} data-focus-ring="none" spellCheck tabIndex={tabbable ? 0 : -1}
      onInput={(e) => onInput(block.id, read(e.currentTarget), e.nativeEvent as InputEvent)}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={(e) => { composing.current = false; onInput(block.id, read(e.currentTarget), new InputEvent("input", { data: e.data, inputType: "insertCompositionText" })); }}
      onKeyDown={(e) => { if (editable) onKeyDown(e, block.id); }} onPaste={(e) => { if (editable) onPaste(e, block.id); }}
      onFocus={() => onFocus(block.id)} onClick={(e) => { const r = recordOf((e.target as HTMLElement).closest?.<HTMLElement>("[data-mention]")?.dataset.mention); if (r) { e.preventDefault(); onOpen(r.id); } }} onDrop={(e) => e.preventDefault()} onDragOver={(e) => e.preventDefault()} />
  );
});

/** A record among the words looks like one, and says it opens. */
function dressRecords(el: HTMLElement) {
  el.querySelectorAll<HTMLElement>("[data-mention]").forEach((m) => {
    if (!recordOf(m.dataset.mention)) return;
    m.className = "kcr-ref"; m.setAttribute("role", "link"); m.title = `Open ${m.textContent ?? ""} (${MOD}↵ beside it)`;
  });
}

/** A picture in the note: its own line, focusable, with a cross to take it out. */
function Picture({ id, name, url, tabbable, register, onFocus, onKeyDown, onRemove }: {
  id: Id; name: string; url?: (id: Id) => Promise<string | null>; tabbable: boolean; register(el: HTMLElement | null): void; onFocus(): void; onKeyDown(e: KeyboardEvent<HTMLElement>): void; onRemove?(): void;
}) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [again, setAgain] = useState(0);
  const load = useRef(url); load.current = url;
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    (load.current?.(id) ?? Promise.resolve(null)).then((u) => { if (live) setSrc(u); }, () => { if (live) setSrc(null); });
    return () => { live = false; };
  }, [id, again]);
  return (
    <figure className="kcr-pic" tabIndex={tabbable ? 0 : -1} ref={register} aria-label={`Picture: ${name}`} onFocus={onFocus} onKeyDown={(e) => { if (e.target === e.currentTarget) onKeyDown(e); }}>
      {src === undefined ? <span className="kcr-pic-wait kck-sk" aria-label="Loading the picture" />
        : src ? <img src={src} alt={name} loading="lazy" onError={() => setSrc(null)} />
          : <span className="kcr-pic-none"><Icon name="alert" size={14} sw={1.9} /><span>“{name}” didn't load.</span><button type="button" className="kcr-textbtn" onClick={() => setAgain((n) => n + 1)}>Try again</button></span>}
      {onRemove && <button type="button" className="kcr-pic-x" aria-label={`Take ${name} out of the note`} title="Take it out" onClick={onRemove}><Icon name="x" size={14} sw={2} /></button>}
    </figure>
  );
}

/** Tells screen readers which menu option is highlighted while focus stays in the line. */
function Active({ el, list, option }: { el: HTMLElement | null; list?: string; option?: string }) {
  useLayoutEffect(() => {
    if (!el || !list || !option) return;
    el.setAttribute("aria-controls", list); el.setAttribute("aria-activedescendant", option); el.setAttribute("aria-expanded", "true");
    return () => { for (const a of ["aria-controls", "aria-activedescendant", "aria-expanded"]) el.removeAttribute(a); };
  }, [el, list, option]);
  return null;
}
