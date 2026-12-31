/* ============================================================
   KANBO CRM: notes. One pane, used on a record, on the Notes page and
   in "New note": the title and words (NoteEditor, saved as you write),
   what the note is about, the meeting it came from, pin, templates.
   A new note is made with its first words, never before.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Access, CrmFile, CrmNote, CrmRecord, Id, Interaction, Member, NoteTemplate } from "../../../../supabase/functions/_shared/crm/types";
import type { DocBlock, DocSaveState } from "../../../data/types";
import { Button, EmptyState, Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import { useToast } from "../../../components/Toast";
import { useBackCloses } from "../../../lib/backCloses";
import { isBlockEmpty, newBlockId } from "../../../lib/docBlocks";
import { newUuid, NoteChanged } from "../../data/backend";
import { useCrm, useRecordNames, useSide } from "../../data/store";
import { MemberChip, Menu, RelTime, Skeleton, useConfirm, type MenuItem } from "../../kit";
import { go } from "../../router";
import { openTaskInKanbo } from "../../shell/leave";
import { activityTitle } from "./activity";
import { justAfter, poke, sayError, toNowAndBack, useAround, useDeleteWithUndo, usePaged, useWithoutGone, type Paged, type Side } from "./around";
import { Fail, LinkedRecords, Pin, ShowMore } from "./bits";
import { dayAndTime, snippet } from "./dates";
import { draftSlot, dropDraft, moveDraft, newSlot, sweepDrafts } from "./noteDrafts";
import { pictureOf, pictureProblem, toEditor } from "./noteBody";
import { NoteEditor, NoteLost, type NoteEditorHandle, type NoteSave } from "./NoteEditor";
import { useReport } from "../../shell/useReport";

/** as many as a list shows at a time */
const STEP = 80;
export const sortNotes = (l: CrmNote[]) => [...l].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
export const noteTitle = (n: Pick<CrmNote, "title" | "text">) => n.title.trim() || n.text.split("\n").find((l) => l.trim())?.trim().slice(0, 80) || "Untitled note";
export const notePreview = (n: Pick<CrmNote, "title" | "text">) => { const t = n.text.trim(); return snippet(n.title.trim() ? t : t.slice(noteTitle(n).length)); };
export const listNames = (l: string[]) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`);
/** Can they open records of this kind at all? */
export const canRead = (a: Access | undefined, m: Member) => m.role === "owner" || m.role === "admin" || !a || Math.max(a.workspace, a.members[m.id] ?? 0) >= 1;
/** A template holds words only: its pictures belong to the note they were put in. */
const withoutPictures = (b: DocBlock[]) => b.filter((x) => !pictureOf(toEditor([x])[0]));
const blank = (b: DocBlock[]) => b.every((x) => isBlockEmpty(x) && x.type !== "divider");

const SAVED: Record<DocSaveState, string> = { idle: "", saving: "Saving…", saved: "Saved", error: "Not saved", conflict: "Not saved", offline: "Offline. Kept on this device" };

export interface NotePaneProps {
  /** null: a new one */
  note: CrmNote | null;
  recordId: Id | null;
  /** a new one is about these too */ linkedIds?: Id[];
  /** a new one is about this meeting */ interactionId?: Id | null;
  /** a new one starts with this title */ title?: string;
  /** it was made, or changed: the list behind updates */
  onSaved?(n: CrmNote): void;
  onDeleted?(id: Id): void;
  autoFocus?: boolean;
  readOnly?: boolean;
  /** what goes before the buttons (a Back) */ lead?: ReactNode;
  onOpenRecord?(id: Id): void;
  /** has it got words that aren't saved? */ onPending?(p: boolean): void;
}

/** One made just now, as its record's list has it: somebody else may be writing in it already. */
function useLiveCopy(n: CrmNote | null): CrmNote | null {
  const r = n?.recordId;
  const side = useAround<CrmNote[]>("notes", r ?? "none", (b) => (r ? b.notes({ recordId: r }) : Promise.resolve([])));
  return (n && side.data?.find((x) => x.id === n.id)) || null;
}

export function NotePane({ note, recordId, linkedIds, interactionId = null, title = "", onSaved, onDeleted, autoFocus, readOnly, lead, onOpenRecord, onPending }: NotePaneProps) {
  const crm = useCrm();
  const report = useReport();
  const toast = useToast();
  const confirm = useConfirm();
  const remove = useDeleteWithUndo();
  const editor = useRef<NoteEditorHandle>(null);
  const [made, setMade] = useState<CrmNote | null>(note);
  const live = useLiveCopy(note ? null : made);
  // `lost`: one somebody deleted while it was open here. `next`: the id a new one gets, so that a save whose answer never came can't make two
  const idRef = useRef<Id | null>(note?.id ?? null), lost = useRef<Id | null>(null), next = useRef(newUuid());
  const current = [note, live, made].reduce<CrmNote | null>((a, b) => (b && b.id !== lost.current && (!a || b.updatedAt > a.updatedAt) ? b : a), null);
  const [editorKey] = useState(note?.id ?? "new"); // (the same editor from the first word on, whatever happens to the note)
  const [slot, setSlot] = useState(() => (note ? draftSlot(note.id, null) : newSlot(crm.me.id, recordId))); // (before it has an id)
  // links, pin and meeting: kept here until the note exists, then saved as they change
  const [meta, setMeta] = useState(() => ({ recordId: note?.recordId ?? recordId, linkedIds: note?.linkedIds ?? (linkedIds ?? []).filter((x) => x !== recordId), pinned: note?.pinned ?? false, interactionId: note?.interactionId ?? interactionId }));
  const metaRef = useRef(meta); metaRef.current = meta;
  const [state, setState] = useState<DocSaveState>("idle");
  const [more, setMore] = useState(false);
  const [naming, setNaming] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const cb = useRef({ onSaved, onPending }); cb.current = { onSaved, onPending };
  useEffect(sweepDrafts, []);

  const theirs = note ?? live;
  useEffect(() => { if (theirs) setMeta({ recordId: theirs.recordId, linkedIds: theirs.linkedIds, pinned: theirs.pinned, interactionId: theirs.interactionId }); }, [theirs]);

  const madeAt = useRef("");
  const keep = useCallback((n: CrmNote, tell = !idRef.current) => {
    idRef.current = n.id; madeAt.current = n.updatedAt; setMade(n); cb.current.onSaved?.(n);
    // (its own list already has it; the other records' lists only care when it's new or its links changed)
    if (tell) poke("notes", [...(n.recordId ? [n.recordId] : []), ...n.linkedIds]);
    return n;
  }, []);
  // a picture can need the note before its words do: whichever comes second waits, so there's only ever one note
  const making = useRef<Promise<CrmNote> | null>(null);
  const write = useCallback(async ({ basedOn, ...words }: Omit<NoteSave, "mentions">): Promise<CrmNote> => {
    const id = idRef.current, about = metaRef.current;
    if (id) return keep(await crm.backend.saveNote({ id, ...words, basedOn: basedOn || madeAt.current }));
    // pinned, or linked to something, while it was being made
    const settle = (n: CrmNote) => {
      const m = metaRef.current, of = (x: typeof m) => [x.pinned, x.recordId, x.interactionId, ...x.linkedIds].join();
      if (of(m) !== of(n)) crm.backend.saveNote({ id: n.id, ...m }).then((x) => keep(x, true), (e) => toast.error(sayError(e)));
      return keep(n);
    };
    try { return settle(await crm.backend.saveNote({ ...about, ...words, newId: next.current })); }
    catch (e) { if (e instanceof NoteChanged) settle(e.note); throw e; }
  }, [crm, keep, toast]);
  const save = useCallback(async ({ mentions: _told, ...words }: NoteSave) => {
    await making.current?.catch(() => undefined);
    try { return (await write(words)).updatedAt; }
    catch (e) {
      if ((e as { code?: string }).code !== "CRM_NOT_FOUND") throw e;
      const id = idRef.current, m = metaRef.current, ids = [...(m.recordId ? [m.recordId] : []), ...m.linkedIds];
      const put = (l: Id[]) => { const to = { ...metaRef.current, recordId: l[0] ?? null, linkedIds: l.slice(1) }; metaRef.current = to; setMeta(to); };
      // merged into another record: it's about that one now
      const into = await crm.backend.mergedInto(ids).catch((): Record<Id, Id> => ({})), about = [...new Set(ids.map((x) => into[x] ?? x))];
      if (ids.some((x) => into[x])) { put(about); if (!id) return (await write(words)).updatedAt; }
      const there = new Set((await crm.backend.recordsById(about).catch(() => null))?.map((r) => r.id) ?? about), left = about.filter((x) => there.has(x));
      if (!id && left.length === about.length) throw e;
      // nothing typed goes down with a record or a note that has gone: it's offered again wherever the next new note is begun
      const home = !recordId || left.includes(recordId) ? recordId : null;
      if (moveDraft(crm.me.id, id ?? slot, draftSlot(null, home), home ? null : recordId)) setSlot(draftSlot(null, home));
      throw new NoteLost(id ? "This note has been deleted, or you can't open it any more." : "A record this note is about has been deleted, or you can't open it any more.", id ? "Save it as a new note" : "Save it anyway",
        () => { put(left); if (id) { lost.current = id; idRef.current = null; next.current = newUuid(); setMade(null); } });
    }
  }, [crm, write, recordId, slot]);
  const change = async (p: Partial<typeof meta>) => {
    const before = meta;
    setMeta({ ...meta, ...p });
    if (!idRef.current) return;
    try { keep(await crm.backend.saveNote({ id: idRef.current, ...p }), "linkedIds" in p); }
    catch (e) { setMeta(before); toast.error(sayError(e)); }
  };
  const onState = useCallback((s: DocSaveState) => { setState(s); cb.current.onPending?.(s !== "saved" && s !== "idle"); }, []);

  const linked = [...(meta.recordId ? [meta.recordId] : []), ...meta.linkedIds.filter((i) => i !== meta.recordId)];
  const setLinked = (ids: Id[]) => void change({ recordId: ids[0] ?? null, linkedIds: ids.slice(1) });

  /* pictures: files on the note's record that belong to the note */
  const linkedRef = useRef(linked); linkedRef.current = linked;
  const files = useRef(new Map<Id, CrmFile>()), urls = useRef(new Map<Id, Promise<string | null>>());
  const pictures = useMemo(() => ({
    add: async (f: File): Promise<Id | null> => {
      const problem = pictureProblem(f), home = metaRef.current.recordId;
      if (problem) { toast.error(problem); return null; }
      if (!home) { toast.error("Link this note to a record first, then add the picture. It's kept with the record."); return null; }
      try {
        if (!idRef.current) await editor.current?.flush();
        if (!idRef.current) {
          making.current ??= write({ title: editor.current?.content().title ?? "", body: [], text: "", basedOn: "" });
          await making.current.finally(() => { making.current = null; });
        }
        const file = await crm.backend.uploadFile(home, f, idRef.current!);
        files.current.set(file.id, file);
        return file.id;
      } catch (e) { toast.error(sayError(e)); return null; }
    },
    url: (id: Id): Promise<string | null> => {
      const had = urls.current.get(id);
      if (had) return had;
      const ask = (async () => {
        // it's with the record it was added on, which may not be the first one any more
        for (const r of files.current.has(id) ? [] : linkedRef.current) for (const f of await crm.backend.files(r).catch(() => [])) files.current.set(f.id, f);
        const f = files.current.get(id);
        return f ? crm.backend.fileUrl(f) : null;
      })();
      urls.current.set(id, ask);
      // didn't work: the next try asks again
      ask.then((u) => { if (!u) urls.current.delete(id); }, () => urls.current.delete(id));
      return ask;
    },
  }), [crm, write, toast]);

  /* somebody mentioned who can't open what this is about never sees it: better said now than wondered about */
  const [people, setPeople] = useState<Id[]>([]);
  const about = useRecordNames(linked);
  const shutOut = people.filter((id) => {
    const m = crm.member(id);
    if (!m || id === crm.me.id) return false;
    const all = linked.map((r) => about.get(r)).filter((r): r is CrmRecord => !!r);
    return m.role === "guest" || (all.length > 0 && all.every((r) => !canRead(crm.object(r.objectId)?.access, m)));
  }).map((id) => crm.member(id)!.name.split(/\s+/)[0]);

  /* templates */
  const templates = useSide<NoteTemplate[]>("rec:note-templates", (b) => b.noteTemplates());
  const [picking, setPicking] = useState(false);
  const pickRef = useRef<HTMLButtonElement>(null);
  const use = (t: NoteTemplate) => {
    const now = editor.current?.content();
    const body = toEditor(t.body).map((b) => ({ ...b, id: newBlockId() })); // (used twice, it's two of each line)
    if (!now) return;
    editor.current?.replace(blank(now.blocks) ? { title: now.title.trim() ? undefined : t.title, body } : { body: [...now.blocks, ...body] });
  };
  const forget = async (t: NoteTemplate) => {
    if (!(await confirm({ title: `Delete the template “${t.name}”?`, body: "Notes made from it stay as they are.", action: "Delete template", danger: true }))) return;
    templates.set((l) => l?.filter((x) => x.id !== t.id));
    crm.backend.deleteNoteTemplate(t.id).catch((e) => { templates.reload(); toast.error(sayError(e)); });
  };
  const saveTemplate = async (name: string) => {
    const c = editor.current?.content();
    if (!c || !name.trim()) return;
    setNaming(false);
    try {
      const t = await crm.backend.saveNoteTemplate({ name: name.trim(), title: c.title, body: withoutPictures(c.blocks) });
      templates.set((l) => [...(l ?? []), t]);
      toast.success(`Saved as the template “${t.name}”`);
    } catch (e) { toast.error(sayError(e)); }
  };
  const items: MenuItem[] = [
    ...(current ? [{ id: "open", label: "Open on its own page", icon: "arrowUpRight", onSelect: () => go({ page: "notes", id: current.id }) }] : []),
    ...(readOnly ? [] : [{ id: "picture", label: "Add a picture", icon: "paperclip", disabled: !meta.recordId, hint: meta.recordId ? undefined : "link a record first", onSelect: () => editor.current?.choosePicture() },
    { id: "save", label: "Save as a template", icon: "copy", onSelect: () => setNaming(true) }]),
    ...(current && report && current.createdBy !== crm.me.id ? [{ id: "report", label: "Report note", icon: "flag", divider: true, onSelect: () => report("crm_note", current.id, { by: current.createdBy, text: [noteTitle(current), current.text].filter(Boolean).join("\n\n").slice(0, 4000) }) }] : []),
    ...(current && !readOnly ? [{ id: "delete", label: "Delete note", icon: "trash", danger: true, divider: true, onSelect: () => {
      onDeleted?.(current.id);
      remove({ id: current.id, message: "Note deleted", left: ["note", current.id], commit: async () => { await crm.backend.deleteNote(current.id); dropDraft(crm.me.id, draftSlot(current.id, null)); }, done: () => poke("notes", linked) });
    } }] : []),
  ];

  return (
    <article className="kcr-notepane" aria-label={current ? noteTitle(current) : "New note"}>
      <header className="kcr-note-head">
        {lead}
        <span className="kcr-saved" data-tone={state === "error" || state === "conflict" ? "bad" : undefined} role="status">{readOnly ? "" : SAVED[state] ?? ""}</span>
        <span className="kcr-grow" />
        {!readOnly && (
          <>
            <Button ref={pickRef} size="sm" variant="ghost" icon="notes" iconRight="chevronDown" aria-haspopup="menu" aria-expanded={picking} onClick={() => setPicking(true)}>Templates</Button>
            <Button size="sm" variant="ghost" aria-pressed={meta.pinned} title={meta.pinned ? "It stays at the top of the list" : "Keep it at the top of the list"} onClick={() => void change({ pinned: !meta.pinned })}>{meta.pinned ? "Pinned" : "Pin"}</Button>
          </>
        )}
        {(!readOnly || items.length > 1) && <IconButton ref={moreRef} icon="more" size="sm" label="More for this note" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(true)} />}
      </header>
      <div className="kcr-note-body">
        <NoteEditor ref={editor} key={editorKey} slot={idRef.current ?? slot} userId={crm.me.id} members={crm.members}
          title={current?.title ?? title} body={toEditor(current?.body)} updatedAt={current?.updatedAt ?? ""} readOnly={readOnly}
          autoFocus={autoFocus ? (title ? "body" : "title") : undefined} onSave={save} onState={onState} onPeople={setPeople} pictures={pictures}
          onMakeTask={async (title) => {
            try {
              const t = await crm.backend.saveTask({ title, recordIds: linked, assigneeId: crm.me.id });
              poke("tasks", linked);
              return t.id;
            } catch (e) { toast.error(sayError(e)); return null; }
          }}
          onOpenTask={openTaskInKanbo} />
      </div>
      {shutOut.length > 0 && !readOnly && <p className="kcr-quiet kcr-shutout" role="status"><Icon name="lock" size={12} sw={2} />{listNames(shutOut)} can't open {linked.length === 1 ? "this record" : "these records"}, so won't see this note or be told about it.</p>}
      <footer className="kcr-note-foot">
        <div className="kcr-prop"><span className="kcr-prop-l">About</span><LinkedRecords ids={linked} label="This note is about" onChange={setLinked} onOpen={onOpenRecord} readOnly={readOnly} /></div>
        <div className="kcr-prop"><span className="kcr-prop-l">Meeting</span><MeetingPicker recordIds={linked} value={meta.interactionId} onChange={(interactionId) => void change({ interactionId })} readOnly={readOnly} /></div>
        {current && <div className="kcr-prop"><span className="kcr-prop-l">{current.createdBy ? "Written by" : "Written"}</span><span className="kcr-meta"><MemberChip id={current.createdBy} size={16} /><RelTime iso={current.createdAt} mode="date" /></span></div>}
      </footer>
      <Popover anchorRef={pickRef} open={picking} onClose={() => setPicking(false)} role="dialog" label="Note templates" align="end" minWidth={260}>
        {templates.state === "error" ? <p className="kcr-poptext">Templates didn't load. <button type="button" className="kcr-textbtn" onClick={templates.reload}>Try again</button></p>
          : !templates.data ? <p className="kcr-poptext">Loading…</p>
            : templates.data.length === 0 ? <p className="kcr-poptext">No templates yet. Write a note the way you like it, then choose “Save as a template”.</p>
              : templates.data.map((t) => (
                <div key={t.id} className="kcr-tplrow">
                  <button type="button" className="kmenu-item" onClick={() => { use(t); setPicking(false); }}><Icon name="notes" size={16} sw={1.75} />{t.name}</button>
                  {(t.createdBy === crm.me.id || crm.isAdmin) && <IconButton icon="trash" size="sm" tone="danger" label={`Delete the template ${t.name}`} onClick={() => { setPicking(false); void forget(t); }} />}
                </div>
              ))}
      </Popover>
      <Menu anchorRef={moreRef} open={more} onClose={() => setMore(false)} items={items} align="end" label="Note" />
      <Popover anchorRef={moreRef} open={naming} onClose={() => setNaming(false)} role="dialog" label="Save as a template" align="end" minWidth={280}>
        <form className="kcr-popform" onSubmit={(e) => { e.preventDefault(); void saveTemplate(new FormData(e.currentTarget).get("name") as string); }}>
          <label className="kcr-label" htmlFor="kcr-tplname">Template name</label>
          <input id="kcr-tplname" name="name" className="kfield" autoFocus required maxLength={80} defaultValue={current ? noteTitle(current) : ""} placeholder="First call" />
          <Button type="submit" size="sm" variant="primary">Save template</Button>
        </form>
      </Popover>
    </article>
  );
}

/** The meeting a note came from: the nearest ones to now, either side. */
function MeetingPicker({ recordIds, value, onChange, readOnly }: { recordIds: Id[]; value: Id | null; onChange(id: Id | null): void; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const key = recordIds.join(",");
  const side = useAround<Interaction[]>("interactions", null, async (b) => (recordIds.length ? (await toNowAndBack(b, { recordIds, kinds: ["meeting", "call", "other"] }, 40)).items : []), `meet:${key}`);
  const now = Date.now();
  const list = useMemo(() => [...(side.data ?? [])].sort((a, b) => Math.abs(Date.parse(a.at) - now) - Math.abs(Date.parse(b.at) - now)).slice(0, 20), [side.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // (one from long ago is read by itself)
  const near = side.data?.find((i) => i.id === value), far = value && side.data && !near ? value : null;
  const alone = useAround<Interaction | null>("interactions", null, (b) => (far ? b.interaction(far) : Promise.resolve(null)), `one:${far ?? ""}`);
  const chosen = near ?? alone.data ?? undefined;
  const me = useCrm().me.id;
  const label = (i: Interaction) => `${activityTitle(i, me)}, ${dayAndTime(i.at, new Date())}`;
  if (readOnly) return <span className={chosen ? undefined : "kcr-none"}>{chosen ? label(chosen) : value ? "A meeting" : "None"}</span>;
  return (
    <>
      <button ref={ref} type="button" className="kcr-pick" data-empty={!value || undefined} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon name="calendar" size={14} sw={1.75} /><span>{chosen ? label(chosen) : value ? "A meeting" : "Choose a meeting"}</span>
      </button>
      <Menu anchorRef={ref} open={open} onClose={() => setOpen(false)} label="Meeting" width={320} items={[
        ...list.map((i) => ({ id: i.id, label: activityTitle(i, me), hint: dayAndTime(i.at, new Date()), checked: i.id === value, onSelect: () => onChange(i.id) })),
        ...(list.length ? [] : [{ id: "none", label: recordIds.length ? "No meetings with these records yet" : "Link a record first", disabled: true }]),
        ...(value ? [{ id: "clear", label: "No meeting", icon: "x", divider: true, onSelect: () => onChange(null) }] : []),
      ]} />
    </>
  );
}

/* ---------------- lists ---------------- */
export function NoteRow({ note: n, on, onOpen, showRecord, names }: { note: CrmNote; on?: boolean; onOpen(): void; showRecord?: boolean; names?: Map<Id, CrmRecord> }) {
  const about = showRecord && n.recordId ? names?.get(n.recordId)?.name : undefined;
  return (
    <li>
      <button type="button" className="kcr-noterow" aria-current={on || undefined} onClick={onOpen}>
        <span className="kcr-noterow-t">{n.pinned && <Pin />}<span>{noteTitle(n)}</span></span>
        <span className="kcr-noterow-p">{notePreview(n) || "No words yet"}</span>
        <span className="kcr-noterow-m">{about && <span className="kcr-noterow-r">{about}</span>}<MemberChip id={n.createdBy} size={14} nameless={!!about} /><RelTime iso={n.updatedAt} /></span>
      </button>
    </li>
  );
}

/** What the Notes page narrows to. The server does it, so it holds for the notes that aren't here too. */
export interface NoteFilter { userId?: Id; q?: string }
/** Everyone's notes, the latest changed first, a page at a time back to the very first one. */
export const useNotePages = (f: NoteFilter): Paged<CrmNote> => usePaged<CrmNote>("notes", null, JSON.stringify(f), 200,
  (b, last, limit) => b.notes({ ...f, limit, ...(last ? { before: justAfter(last.updatedAt) } : {}) }), { at: (n) => n.updatedAt });
/** Several lists as one: each note once, as it was last changed. */
export function onceEach(...lists: (CrmNote[] | undefined)[]): CrmNote[] {
  const by = new Map<Id, CrmNote>();
  for (const l of lists) for (const n of l ?? []) { const had = by.get(n.id); if (!had || n.updatedAt > had.updatedAt) by.set(n.id, n); }
  return [...by.values()];
}

/** Every note about one record. */
export function useNotes(recordId: Id): { side: Side<CrmNote[]>; list: CrmNote[] | undefined; put(n: CrmNote): void } {
  const side = useAround<CrmNote[]>("notes", recordId, (b) => b.notes({ recordId }));
  const live = useWithoutGone(side.data);
  const list = useMemo(() => (live ? sortNotes(live) : undefined), [live]);
  const set = side.set;
  const put = useCallback((n: CrmNote) => set((l) => (l ? [n, ...l.filter((x) => x.id !== n.id)] : l)), [set]);
  return { side, list, put };
}

export function RecordNotes({ record, canWrite, onOpenRecord, openId }: { record: CrmRecord; canWrite: boolean; onOpenRecord?(id: Id): void; /** the one to open first */ openId?: Id | null }) {
  const { side, list, put } = useNotes(record.id);
  const [shown, setShown] = useState(STEP);
  const [open, setOpen] = useState<{ key: number; id: Id | null } | null>(() => (openId ? { key: 0, id: openId } : null));
  const seen = useRef<Id | null>(null);
  const start = (id: Id | null) => setOpen({ key: Date.now(), id });
  useBackCloses(!!open, () => setOpen(null));
  if (side.state === "error" && !list) return <Fail what="Notes" message={side.error} onRetry={side.reload} />;
  if (open?.id && !list) return <Skeleton rows={4} kind="text" label="Loading the note" />;
  const note = open?.id ? side.data?.find((n) => n.id === open.id) ?? null : null;
  if (note) seen.current = note.id;
  // (one that was never here, from an old line in the timeline, shows the list; one being written stays, whatever happens to it elsewhere)
  if (open && (!open.id || note || seen.current === open.id)) {
    return (
      <NotePane key={open.key} note={note} recordId={record.id} readOnly={!canWrite} autoFocus={!open.id} onOpenRecord={onOpenRecord} onSaved={put} onDeleted={() => setOpen(null)}
        lead={<Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => setOpen(null)}>All notes</Button>} />
    );
  }
  return (
    <section className="kcr-tab" aria-label="Notes">
      {canWrite && !!list?.length && <div className="kcr-tab-head"><span className="kcr-grow" /><Button size="sm" icon="plus" onClick={() => start(null)}>New note</Button></div>}
      {!list ? <Skeleton rows={3} kind="cards" />
        : list.length === 0 ? <EmptyState size="sm" title="No notes yet" body={canWrite ? "Write down what was said while it's fresh." : "Your team's notes show here."} action={canWrite ? <Button size="sm" variant="primary" icon="plus" onClick={() => start(null)}>New note</Button> : undefined} />
          : <ul className="kcr-notelist">{list.slice(0, shown).map((n) => <NoteRow key={n.id} note={n} onOpen={() => start(n.id)} />)}</ul>}
      {list && <ShowMore what="Notes" rows={list.length} shown={shown} onShow={() => setShown(shown + STEP)} />}
    </section>
  );
}
