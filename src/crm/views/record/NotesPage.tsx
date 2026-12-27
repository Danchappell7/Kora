/* ============================================================
   KANBO CRM: everyone's notes. A list with search beside the note you're
   reading or writing; on a phone, one then the other. /crm/notes(/<id>)
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmNote, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, Segmented } from "../../../components/primitives";
import { useBackCloses } from "../../../lib/backCloses";
import type { CrmRoute } from "../../contracts";
import { useCrm, useRecordNames } from "../../data/store";
import { CrmPage, Skeleton } from "../../kit";
import { go } from "../../router";
import { aboutNamed, useAround, useSettled, useWithoutGone } from "./around";
import { Fail, ShowMore, useRoom } from "./bits";
import { useNewest } from "./newest";
import { NotePane, NoteRow, noteTitle, onceEach, sortNotes, useNotePages } from "./notes";
import { openRecordPage } from "./view";

export interface NotesPageProps { route: Extract<CrmRoute, { page: "notes" }> }
const STEP = 80;

export function NotesPage({ route }: NotesPageProps): JSX.Element {
  const crm = useCrm();
  const [q, setQ] = useState("");
  const [who, setWho] = useState<"all" | "mine">("all");
  const [shown, setShown] = useState(STEP);
  // a new note keeps its editor when its first save gives it an address
  const [fresh, setFresh] = useState<{ key: number; id: Id | null } | null>(null);
  // (a ref too: the address changes at once, before the state does, and in between the editor must not be let go)
  const freshId = useRef<Id | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const wide = useRoom(root, 760);
  // all of them, a page at a time; the pinned ones are on top however long ago they were written
  const pages = useNotePages({});
  const pinned = useAround<CrmNote[]>("notes", null, (b) => b.notes({ pinned: true, limit: 1000 }), "pinned");
  const here = useWithoutGone(useMemo(() => (pages.live ? onceEach(pages.items, pinned.data) : undefined), [pages.live, pages.items, pinned.data]));
  const list = useMemo(() => here && sortNotes(here), [here]);
  // The words, and "mine", are looked for among those at once, and a moment later on the server among all there are. (A note needn't
  // say who it's about, so the ones on a record of that name count too.)
  const by = who === "mine" ? crm.me.id : undefined, words = q.trim(), asked = useSettled(words), settled = asked === words;
  const deep = useNotePages(useMemo(() => ({ ...(by ? { userId: by } : {}), ...(asked ? { q: asked } : {}) }), [by, asked]));
  const about = useAround<CrmNote[]>("notes", null, (b) => aboutNamed(b, asked, (recordId) => b.notes({ recordId, ...(by ? { userId: by } : {}) })), `about:${asked}:${by ?? ""}`);
  const further = useWithoutGone(useMemo(() => onceEach(deep.items, about.data), [deep.items, about.data]));
  const known = useRecordNames(useMemo(() => [...new Set((list ?? []).slice(0, 300).flatMap((n) => (n.recordId ? [n.recordId] : [])))], [list]));
  const found = useMemo(() => {
    const said = words.toLowerCase().split(/\s+/).filter(Boolean);
    const now = (list ?? []).filter((n) => (!by || n.createdBy === by) && said.every((w) => `${n.title}\n${n.text}\n${n.recordId ? known.get(n.recordId)?.name ?? "" : ""}`.toLowerCase().includes(w)));
    return (by || words) && settled ? sortNotes(onceEach(now, further)) : now;
  }, [list, further, words, by, settled, known]);
  const names = useRecordNames(useMemo(() => [...new Set(found.slice(0, shown).flatMap((n) => (n.recordId ? [n.recordId] : [])))], [found, shown]));
  // nothing is said to be missing until everywhere has been looked
  const narrowed = !!by || !!words;
  const looking = narrowed && (!settled || (!deep.live && deep.state !== "error") || (!about.data && about.state !== "error"));
  const failed = narrowed && settled ? (!deep.live && deep.error) || (!about.data && about.error) || null : null;
  const writing = fresh && (!route.id || route.id === fresh.id || route.id === freshId.current);
  // beside the list on a wide screen, the newest one is open from the start
  const newest = useNewest(list && found, (n) => n.updatedAt, (n) => n.createdBy === crm.me.id, wide && !writing && !route.id);
  // The one an address names opens however old it is. The first page is as it is this minute; for any other the server has the last word
  // on what it says and whether it's there, and the copy that's here does until it answers.
  const last = useRef<CrmNote | null>(null), unsaved = useRef(false);
  const id = writing ? undefined : route.id, near = id ? pages.live?.find((n) => n.id === id) : undefined;
  const one = useAround<CrmNote[]>("notes", null, (b) => (id && !near ? b.notes({ ids: [id] }) : Promise.resolve([])), `one:${near ? "" : id ?? ""}`);
  const copies = [...pages.items, ...(pinned.data ?? []), ...deep.items, ...(about.data ?? [])];
  const there: CrmNote | undefined = !id ? newest : near ?? (one.data ? one.data[0] : copies.find((n) => n.id === id) ?? (last.current?.id === id ? last.current : undefined));
  // one somebody else deleted stays open while there are words in it that aren't saved: they're offered a new home from there
  const lost = id ? !there : !!pages.live && !copies.some((n) => n.id === last.current?.id);
  const held = !writing && unsaved.current && last.current && (!id || id === last.current.id) && lost ? last.current : undefined;
  const open = held ?? there;
  if (open?.id !== last.current?.id) unsaved.current = false;
  last.current = open ?? null;
  // which note is on show. A save can land after they've gone on, to another note or another page: it doesn't bring them back
  const on = writing ? `new:${fresh.key}` : open?.id ?? "", shows = useRef<string | null>(null);
  useEffect(() => { shows.current = on; return () => { shows.current = null; }; }, [on]);
  const put = (n: CrmNote) => { pages.put(n, true); deep.put(n); for (const x of [pinned, about, one]) x.set((l) => l?.map((y) => (y.id === n.id ? n : y))); };
  const start = () => { freshId.current = null; setFresh({ key: Date.now(), id: null }); if (route.id) go({ page: "notes" }); };
  const back = () => { freshId.current = null; setFresh(null); go({ page: "notes" }, { replace: !!writing }); };
  useBackCloses(!wide && !!writing, back);   // on a phone a new note takes the list's place, before it has an address of its own
  const showList = wide || (!writing && !route.id), showNote = wide || !!writing || !!route.id;
  const canWrite = !crm.objects.length || crm.objects.some((o) => crm.level({ objectId: o.id }) >= 2);
  const lead = wide ? undefined : <Button size="sm" variant="ghost" icon="arrowLeft" onClick={back}>All notes</Button>;
  const pane = writing
    ? <NotePane key={fresh.key} note={pages.items.find((n) => n.id === fresh.id) ?? null} recordId={null} autoFocus lead={lead} onOpenRecord={(id) => openRecordPage(crm, id)} onDeleted={back}
      onSaved={(n) => { put(n); if (fresh.id !== n.id && shows.current === on) { freshId.current = n.id; setFresh({ ...fresh, id: n.id }); go({ page: "notes", id: n.id }, { replace: true }); } }} />
    : open ? <NotePane key={open.id} note={open} recordId={open.recordId} lead={lead} readOnly={!canWrite} onOpenRecord={(id) => openRecordPage(crm, id)} onDeleted={back} onPending={(p) => { unsaved.current = p; }}
      onSaved={(n) => { put(n); if (n.id !== open.id && shows.current === on) go({ page: "notes", id: n.id }, { replace: true }); }} />
      : id && one.state === "error" && !one.data ? <Fail what="This note" message={one.error} onRetry={one.reload} />
        : id && one.data ? <EmptyState size="sm" title="This note isn't here" body="It may have been deleted, or it's about a record you can't see." action={<Button size="sm" onClick={back}>All notes</Button>} />
          : id || (pages.state === "loading" && !list) ? <Skeleton rows={5} kind="text" />
            : <EmptyState title="Pick a note to read it" body="Or start a new one. It saves as you write." action={canWrite ? <Button variant="primary" icon="plus" onClick={start}>New note</Button> : undefined} />;
  return (
    <CrmPage title="Notes" icon={<Icon name="notes" size={18} sw={1.75} />} fill actions={canWrite ? <Button variant="primary" icon="plus" onClick={start}>New note</Button> : undefined}>
      <div ref={root} className="kcr-split" data-wide={wide || undefined}>
        {showList && (
          <section className="kcr-split-l" aria-label="All notes">
            <div className="kcr-split-h">
              <input className="kfield" data-size="sm" data-variant="search" type="search" value={q} placeholder="Search notes" aria-label="Search notes" onChange={(e) => { setQ(e.target.value); setShown(STEP); }} />
              <Segmented ariaLabel="Whose notes" value={who} onChange={(v) => { setWho(v); setShown(STEP); }} options={[{ value: "all", label: "All" }, { value: "mine", label: "Mine" }]} />
            </div>
            {pages.state === "error" && !list ? <Fail what="Notes" message={pages.error} onRetry={pages.reload} />
              : !list || (looking && !found.length) ? <Skeleton rows={looking ? 3 : 6} kind="cards" />
                : found.length === 0 && !failed ? <EmptyState size="sm" title={words ? `No notes match “${words}”` : who === "mine" ? "You haven't written any yet" : "No notes yet"} body={words ? undefined : "Write down what was said while it's fresh."} />
                  : found.length > 0 && <ul className="kcr-notelist">{found.slice(0, shown).map((n) => <NoteRow key={n.id} note={n} names={names} showRecord on={n.id === (writing ? fresh.id : open?.id)} onOpen={() => { freshId.current = null; setFresh(null); go({ page: "notes", id: n.id }); }} />)}</ul>}
            {failed ? <Fail what="Older notes" message={failed} onRetry={() => { if (!deep.live) deep.reload(); if (!about.data) about.reload(); }} />
              : list && (!looking ? <ShowMore what="Older notes" rows={found.length} shown={shown} pages={narrowed ? deep : pages} onShow={() => setShown(shown + STEP)} />
                : found.length > 0 && <Skeleton rows={1} kind="cards" label="Looking through older notes" />)}
          </section>
        )}
        {showNote && <section className="kcr-split-r" aria-label={open ? noteTitle(open) : "Note"}>{pane}</section>}
      </div>
    </CrmPage>
  );
}
export default NotesPage;
